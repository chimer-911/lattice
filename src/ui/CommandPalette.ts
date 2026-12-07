import type { CanonicalEvent, CityGazetteerEntry, CountryMeta, PowerPlantTuple } from '../types/domain';
import {
  buildRankedSearchResults,
  type GeocodeCandidate,
  type RankedSearchHit,
  type SearchAction,
  type SearchCategory,
} from '../core/search';
import { parseCoordinatePair } from '../core/locations';

export interface CommandPaletteDeps {
  getCountries: () => CountryMeta[];
  getCities: () => CityGazetteerEntry[];
  getChokepoints: () => Array<{ portid: string; name: string; country: string; lat: number; lon: number }>;
  getPlants: () => PowerPlantTuple[];
  getEvents: () => CanonicalEvent[];
  onSelectCountry: (m: CountryMeta) => void;
  onSelectCity: (c: CityGazetteerEntry) => void;
  onSelectChokepoint: (cp: { portid: string; name: string; country: string; lat: number; lon: number }) => void;
  onSelectEvent: (ev: CanonicalEvent) => void;
  onSelectCoord: (lat: number, lon: number, label: string, iso2?: string) => void;
  onOpenCompare: () => void;
  onOpenCompareCountries: (iso2s: string[]) => void;
  onTraceDomain: (domain: string) => void;
  onOpenCamerasFiltered: (iso2?: string, query?: string) => void;
  onFilterEventsCategory: (category?: string, place?: { lat: number; lon: number; label: string }) => void;
  onNavigateRoute: (hash: string) => void;
}

const CATEGORY_ORDER: SearchCategory[] = [
  'Clarification',
  'Suggested Answer',
  'Places',
  'Infrastructure & Ports',
  'Events',
  'Domains & Network',
  'Workspaces',
];

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class CommandPalette {
  private backdrop: HTMLElement;
  private input: HTMLInputElement;
  private listEl: HTMLElement;
  private closeBtn: HTMLButtonElement | null;
  private deps: CommandPaletteDeps;
  private hits: RankedSearchHit[] = [];
  private orderedHits: RankedSearchHit[] = [];
  private remotePlaces: GeocodeCandidate[] = [];
  private selectedIdx = 0;
  private nomTimer: ReturnType<typeof setTimeout> | null = null;
  private geoAbort: AbortController | null = null;
  private geoStatus: 'idle' | 'loading' | 'degraded' | 'done' = 'idle';
  private geoErrorNote = '';

  constructor(backdrop: HTMLElement, input: HTMLInputElement, listEl: HTMLElement, deps: CommandPaletteDeps) {
    this.backdrop = backdrop;
    this.input = input;
    this.listEl = listEl;
    this.closeBtn = backdrop.querySelector('#btnCloseCmd') as HTMLButtonElement | null;
    this.deps = deps;

    this.input.addEventListener('input', () => this.search(false));
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.orderedHits.length) {
          this.selectedIdx = Math.min(this.orderedHits.length - 1, this.selectedIdx + 1);
          this.renderItems();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.orderedHits.length) {
          this.selectedIdx = Math.max(0, this.selectedIdx - 1);
          this.renderItems();
        }
      } else if (e.key === 'Enter' && this.orderedHits[this.selectedIdx]) {
        e.preventDefault();
        this.execute(this.orderedHits[this.selectedIdx]);
      } else if (e.key === 'Escape') {
        this.close();
      }
    });

    this.closeBtn?.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });
  }

  open(initialQuery = ''): void {
    this.backdrop.classList.remove('hidden');
    this.input.value = initialQuery;
    this.selectedIdx = 0;
    this.search(false);
    this.input.focus();
  }

  close(): void {
    if (this.nomTimer) {
      clearTimeout(this.nomTimer);
      this.nomTimer = null;
    }
    this.geoAbort?.abort();
    this.geoAbort = null;
    this.geoStatus = 'idle';
    this.geoErrorNote = '';
    this.backdrop.classList.add('hidden');
  }

  private countriesMap(): Record<string, CountryMeta> {
    const out: Record<string, CountryMeta> = {};
    for (const c of this.deps.getCountries()) {
      out[c.iso2] = c;
    }
    return out;
  }

  private runLocalIndex(q: string): RankedSearchHit[] {
    return buildRankedSearchResults(q, {
      countriesMeta: this.countriesMap(),
      cities: this.deps.getCities(),
      chokepoints: this.deps.getChokepoints(),
      powerPlants: this.deps.getPlants(),
      events: this.deps.getEvents(),
      remotePlaces: this.remotePlaces,
    }).slice(0, 18);
  }

  private search(forceRemoteRetry = false): void {
    if (this.nomTimer) {
      clearTimeout(this.nomTimer);
      this.nomTimer = null;
    }
    this.geoAbort?.abort();
    this.geoAbort = null;

    const q = this.input.value.trim();
    if (!forceRemoteRetry) {
      this.remotePlaces = [];
      this.geoStatus = 'idle';
      this.geoErrorNote = '';
    }

    this.hits = this.runLocalIndex(q);
    this.selectedIdx = 0;
    this.renderItems();

    if (!q || q.length < 3 || parseCoordinatePair(q)) return;

    const isQuestionOrDomainOnly = this.hits.some(
      (h) =>
        h.action.kind === 'compare' ||
        h.action.kind === 'cameras' ||
        h.action.kind === 'events_filter' ||
        h.action.kind === 'domain',
    );
    if (isQuestionOrDomainOnly && !forceRemoteRetry) return;

    const low = q.toLowerCase();
    const exactCountry = this.deps.getCountries().some(
      (m) => m.name.toLowerCase() === low || m.iso2.toLowerCase() === low || m.iso3.toLowerCase() === low,
    );
    if (exactCountry && !forceRemoteRetry) return;

    const placeCount = this.hits.filter((h) => h.category === 'Places' || h.category === 'Clarification').length;
    const exactCityMatch = this.deps.getCities().some((c) => c.name.toLowerCase() === low);

    // Fetch remote geocoder when query has few local place matches OR when an exact city name might exist in other countries
    if (forceRemoteRetry || placeCount < 4 || exactCityMatch) {
      const delay = forceRemoteRetry ? 0 : 240;
      this.nomTimer = setTimeout(() => {
        void this.fetchRemotePlaces(q);
      }, delay);
    }
  }

  private async fetchRemotePlaces(q: string): Promise<void> {
    this.geoAbort?.abort();
    const ctrl = new AbortController();
    this.geoAbort = ctrl;
    this.geoStatus = 'loading';
    this.geoErrorNote = '';
    this.renderItems();

    let timedOut = false;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 7000);
    try {
      const r = await fetch(`/api/v1/nominatim?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
      if (ctrl.signal.aborted || this.input.value.trim() !== q) return;
      if (!r.ok) {
        this.geoStatus = 'degraded';
        this.geoErrorNote = `HTTP ${r.status}`;
        this.renderItems();
        return;
      }
      const j = (await r.json()) as {
        places?: GeocodeCandidate[];
        degraded?: boolean;
        reason?: string;
      };
      if (ctrl.signal.aborted || this.input.value.trim() !== q) return;

      const places = Array.isArray(j.places) ? j.places : [];
      this.remotePlaces = places;
      if (j.degraded && places.length === 0) {
        this.geoStatus = 'degraded';
        this.geoErrorNote = j.reason || 'Geocoding service temporarily unavailable';
      } else {
        this.geoStatus = 'done';
      }

      this.hits = this.runLocalIndex(q);
      this.selectedIdx = Math.min(this.selectedIdx, Math.max(0, this.hits.length - 1));
      this.renderItems();
    } catch (err) {
      if (!timedOut && ctrl.signal.aborted) return;
      if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
        if (this.input.value.trim() === q && !this.backdrop.classList.contains('hidden')) {
          this.geoStatus = 'degraded';
          this.geoErrorNote = 'Lookup timed out';
          this.renderItems();
        }
        return;
      }
      this.geoStatus = 'degraded';
      this.geoErrorNote = err instanceof Error ? err.message : 'Network error';
      this.renderItems();
    } finally {
      clearTimeout(timeoutTimer);
    }
  }

  private execute(hit: RankedSearchHit): void {
    this.close();
    this.dispatchAction(hit.action);
  }

  private dispatchAction(action: SearchAction): void {
    switch (action.kind) {
      case 'country':
        this.deps.onSelectCountry(action.country);
        break;
      case 'city':
        this.deps.onSelectCity(action.city);
        break;
      case 'coord':
        this.deps.onSelectCoord(action.lat, action.lon, action.label, action.iso2);
        break;
      case 'chokepoint': {
        const cp = this.deps.getChokepoints().find((c) => c.portid === action.portid);
        if (cp) this.deps.onSelectChokepoint(cp);
        break;
      }
      case 'event': {
        const ev = this.deps.getEvents().find((e) => e.id === action.eventId);
        if (ev) this.deps.onSelectEvent(ev);
        break;
      }
      case 'compare':
        this.deps.onOpenCompareCountries(action.iso2s);
        break;
      case 'domain':
        this.deps.onTraceDomain(action.domain);
        break;
      case 'cameras':
        this.deps.onOpenCamerasFiltered(action.iso2, action.query);
        break;
      case 'events_filter':
        this.deps.onFilterEventsCategory(action.category, action.place);
        break;
      case 'route':
        if (action.hash === '#/compare') this.deps.onOpenCompare();
        else this.deps.onNavigateRoute(action.hash);
        break;
    }
  }

  private renderItems(): void {
    const q = this.input.value.trim();
    const sections: string[] = [];
    const ordered: RankedSearchHit[] = [];

    for (const category of CATEGORY_ORDER) {
      const catHits = this.hits.filter((h) => h.category === category);
      if (!catHits.length) continue;

      sections.push(
        `<div class="cmd-section-hd ${category === 'Clarification' ? 'is-clarify' : ''}">${escapeHtml(category)}</div>`,
      );
      if (category === 'Clarification') {
        sections.push(
          `<div class="cmd-clarify-banner">Multiple places match "${escapeHtml(q)}". Pick the exact region you meant:</div>`,
        );
      }

      for (const hit of catHits) {
        const idx = ordered.length;
        ordered.push(hit);
        const selClass = idx === this.selectedIdx ? ' selected' : '';
        sections.push(`
          <button type="button" class="cmd-item${selClass}" data-cidx="${idx}">
            <span class="cmd-item-main">
              <span class="cmd-item-title">${escapeHtml(hit.title)}</span>
              <span class="cmd-reason">${escapeHtml(hit.matchReason)}</span>
            </span>
            <span class="cmd-badge ${hit.badgeTone}">${escapeHtml(hit.badgeLabel)}</span>
          </button>
        `);
      }
    }

    this.orderedHits = ordered;

    if (this.geoStatus === 'loading') {
      sections.push(`<div class="cmd-status-note"><span>Checking OpenStreetMap / Photon place index...</span></div>`);
    } else if (this.geoStatus === 'degraded') {
      sections.push(`
        <div class="cmd-status-note">
          <span>Place lookup unavailable (${escapeHtml(this.geoErrorNote || 'network limit')}). Local index results remain active.</span>
          <button type="button" class="pill-btn" id="btnRetryGeocode">Retry place lookup</button>
        </div>
      `);
    } else if (!ordered.length && q) {
      sections.push(`
        <div class="cmd-status-note">
          <span>No matching places, events, ports, or questions for "${escapeHtml(q)}". Try a country name, city, domain (e.g. <span class="code-id">cloudflare.com</span>), or coordinates.</span>
          <button type="button" class="pill-btn" id="btnRetryGeocode">Lookup place online</button>
        </div>
      `);
    }

    this.listEl.innerHTML = sections.join('');

    this.listEl.querySelectorAll<HTMLElement>('.cmd-item').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.cidx);
        const hit = this.orderedHits[idx];
        if (hit) this.execute(hit);
      });
    });

    this.listEl.querySelector('#btnRetryGeocode')?.addEventListener('click', () => {
      this.search(true);
    });
  }
}
