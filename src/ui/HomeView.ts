import type { AppState } from '../state/store';
import type { CanonicalEvent, CityGazetteerEntry, CountryMeta, LensId } from '../types/domain';
import { formatLocalAndUtc, getEpistemicBadge, normalizeEpistemicKind } from '../core/model';
import { parseCoordinatePair, resolveCountry } from '../core/locations';
import { haversineKm } from '../core/geo';
import { filterEventsByTimeWindow } from '../core/analytics';
import { resolveNaturalLanguageQuestions } from '../core/search';
import { mountCountrySelector } from './CountrySelector';

export interface HomeFocusArea {
  kind: 'country' | 'coord';
  iso2?: string;
  lat: number;
  lon: number;
  label: string;
}

const HOME_FOCUS_STORAGE_KEY = 'reticle_home_focus_v1';

export function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function loadHomeFocus(): HomeFocusArea | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(HOME_FOCUS_STORAGE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as Partial<HomeFocusArea>;
    if (
      (j.kind === 'country' || j.kind === 'coord') &&
      typeof j.label === 'string' &&
      Number.isFinite(j.lat) &&
      Number.isFinite(j.lon)
    ) {
      return {
        kind: j.kind,
        iso2: typeof j.iso2 === 'string' ? j.iso2 : undefined,
        lat: Number(j.lat),
        lon: Number(j.lon),
        label: j.label,
      };
    }
  } catch {}
  return null;
}

export function saveHomeFocus(focus: HomeFocusArea | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!focus) localStorage.removeItem(HOME_FOCUS_STORAGE_KEY);
    else localStorage.setItem(HOME_FOCUS_STORAGE_KEY, JSON.stringify(focus));
  } catch {}
}

export type HomeQueryAction =
  | { type: 'coord'; lat: number; lon: number; label: string }
  | { type: 'domain'; domain: string }
  | { type: 'compare'; iso2s: string[] }
  | { type: 'cameras'; iso2?: string; query?: string }
  | { type: 'events_filter'; category?: string; place?: { lat: number; lon: number; label: string } }
  | { type: 'country'; country: CountryMeta }
  | { type: 'city'; city: CityGazetteerEntry }
  | { type: 'search'; query: string };

export function resolveHomeSearchIntent(
  rawQuery: string,
  countriesMeta: Record<string, CountryMeta>,
  cities: CityGazetteerEntry[],
): HomeQueryAction {
  const q = rawQuery.trim();
  if (!q) return { type: 'search', query: '' };

  const coords = parseCoordinatePair(q);
  if (coords) {
    return {
      type: 'coord',
      lat: coords.lat,
      lon: coords.lon,
      label: `${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)}`,
    };
  }

  // Handle explicit domains and natural-language analytical questions ("inflation in Japan vs Germany", "traffic cameras in London", "quakes near Peru")
  const nlHits = resolveNaturalLanguageQuestions(q, { countriesMeta, cities });
  const domainHit = nlHits.find((h) => h.action.kind === 'domain');
  if (domainHit && domainHit.action.kind === 'domain') {
    return { type: 'domain', domain: domainHit.action.domain };
  }
  const cmpHit = nlHits.find((h) => h.action.kind === 'compare');
  if (cmpHit && cmpHit.action.kind === 'compare') {
    return { type: 'compare', iso2s: cmpHit.action.iso2s };
  }
  const camHit = nlHits.find((h) => h.action.kind === 'cameras');
  if (camHit && camHit.action.kind === 'cameras') {
    return { type: 'cameras', iso2: camHit.action.iso2, query: camHit.action.query };
  }
  const hazHit = nlHits.find((h) => h.action.kind === 'events_filter');
  if (hazHit && hazHit.action.kind === 'events_filter') {
    return { type: 'events_filter', category: hazHit.action.category, place: hazHit.action.place };
  }

  const matchedCountry = resolveCountry(countriesMeta, q);
  if (matchedCountry && q.toLowerCase() === matchedCountry.name.toLowerCase()) {
    return { type: 'country', country: matchedCountry };
  }
  if (/^[a-z]{2,3}$/i.test(q) && matchedCountry) {
    return { type: 'country', country: matchedCountry };
  }

  const low = q.toLowerCase();
  const exactCities = cities.filter((c) => c.name.toLowerCase() === low);
  if (exactCities.length === 1) {
    const city = exactCities[0];
    const isPrimaryCapital = countriesMeta[city.iso2]?.capital?.toLowerCase() === low;
    if (isPrimaryCapital || city.pop >= 5_000_000) {
      return { type: 'city', city };
    }
    // Potentially ambiguous cities (e.g. "Alexandria" Egypt vs US) open disambiguation instead of guessing blindly
    return { type: 'search', query: q };
  }
  if (exactCities.length > 1) {
    return { type: 'search', query: q };
  }
  if (matchedCountry) return { type: 'country', country: matchedCountry };

  return { type: 'search', query: q };
}

export interface HomeViewCallbacks {
  onOpenSearch: (initialQuery?: string) => void;
  onNavigate: (hash: string) => void;
  onSelectCountry: (meta: CountryMeta) => void;
  onSelectCoord: (lat: number, lon: number, label: string, iso2?: string) => void;
  onTraceDomain: (domain: string) => void;
  onOpenCamerasFiltered: (iso2?: string, query?: string) => void;
  onFilterEventsCategory: (category?: string, place?: { lat: number; lon: number; label: string }) => void;
  onSelectEvent: (ev: CanonicalEvent) => void;
  onSetLens: (id: LensId) => void;
  onToggleMap: () => void;
  onRetryFeeds: () => void;
  onComparePreset: (iso2s: string[]) => void;
}

const QUESTION_CARDS: Array<{
  title: string;
  question: string;
  detail: string;
  href: string;
  action?: 'search';
}> = [
  {
    title: 'Understand a country, city, or port',
    question: 'What is the baseline & current weather or grid context there?',
    detail: 'Weather trends, power infrastructure, macro indicators, nearby cities, and local press across ~249 territories.',
    href: '#/place',
    action: 'search',
  },
  {
    title: 'Check active hazards & alerts',
    question: 'Are any earthquakes, wildfires, disasters, or storms underway?',
    detail: 'Agency sensor alerts (USGS, EMSC, NASA FIRMS, UN GDACS, NOAA) strictly separated from media reporting.',
    href: '#/events',
  },
  {
    title: 'Compare countries & economies',
    question: 'How do two or more economies, price trends & power mixes compare?',
    detail: 'World Bank macro history, fuel generation shares, exchange rates, commodity benchmarks, and maritime chokepoints.',
    href: '#/compare',
  },
  {
    title: 'Inspect shipping & aviation traffic',
    question: 'What flights, port traffic, METAR weather, or sea buoys are reporting?',
    detail: 'Regional ADS-B civil aircraft, Baltic AIS vessel traffic, airport METARs, NOAA buoys, and subsea cables.',
    href: '#/transport',
  },
  {
    title: 'Test a domain or inspect national routing',
    question: 'How does a website route traffic or is a country experiencing outages?',
    detail: 'Global DNS & ASN trace, IODA 72-hour outage monitor, PeeringDB exchange hubs, and CISA advisories.',
    href: '#/network',
  },
  {
    title: 'Browse official public cameras',
    question: 'What live highway or weather cameras are published by public agencies?',
    detail: 'Opt-in directory of official transportation and civic portals with transparent operational status and coverage limits.',
    href: '#/cameras',
  },
  {
    title: 'Track satellites & imagery',
    question: 'Which satellites pass overhead or what recent Sentinel-2 imagery exists?',
    detail: 'Live SGP4 orbital tracks, NOAA space weather, upcoming launches, and cloud-filtered Earth observation scenes.',
    href: '#/space',
  },
  {
    title: 'Saved briefs & source limits',
    question: 'Where did a claim come from and what is currently working?',
    detail: 'Review saved situation notes alongside live upstream status, licenses, update cadences, and coverage boundaries.',
    href: '#/sources',
  },
];

export class HomeView {
  private focusArea: HomeFocusArea | null = loadHomeFocus();
  private geoNotice = '';
  private lastMapOpen = false;
  private boundaryOpen = false;
  private readonly cb: HomeViewCallbacks;
  private lensPresets: Array<{ id: LensId; label: string }> = [
    { id: 'overview', label: 'Global Overview' },
    { id: 'events', label: 'Events & Crises' },
    { id: 'economy', label: 'Economy & Trade' },
    { id: 'mobility', label: 'Mobility & Oceans' },
    { id: 'infrastructure', label: 'Energy & Infra' },
    { id: 'climate', label: 'Climate & Hazards' },
    { id: 'space', label: 'Space & Earth Obs' },
    { id: 'technology', label: 'Telecom & Tech' },
  ];

  constructor(cb: HomeViewCallbacks) {
    this.cb = cb;
  }

  render(container: HTMLElement, state: AppState, opts: { mapOpen: boolean }): void {
    this.lastMapOpen = opts.mapOpen;
    const filtered = filterEventsByTimeWindow(state.events, state.timeWindowHours, state.cursorUtcMs);
    const verifiedObs = filtered.filter((ev) => {
      const k = normalizeEpistemicKind(ev.epistemicKind);
      return k === 'direct_observation' || k === 'official_update';
    });
    const mediaEvents = filtered.filter((ev) => normalizeEpistemicKind(ev.epistemicKind) === 'reported_by_media');

    const localNearbyCount =
      this.focusArea != null
        ? filtered.filter((ev) => haversineKm(this.focusArea!.lat, this.focusArea!.lon, ev.lat, ev.lon) <= 550).length
        : 0;

    container.innerHTML = `
      <div class="home-hero calm-hero">
        <div class="hero-copy-block">
          <h1 class="home-hero-title">Check places, hazards, infrastructure, and public feeds in one place</h1>
          <p class="home-hero-sub">
            Look up any country, city, shipping port, earthquake, or internet domain using transparent public records. No account is required, and interactive maps open only when you choose to load them.
          </p>
        </div>

        <form class="home-search-form" id="homeSearchForm" role="search" aria-label="Ask or search places, domains, or events">
          <input
            type="search"
            id="homeSearchInp"
            class="home-search-input"
            autocomplete="off"
            placeholder="Type a country, city, coordinate (35.67, 139.77), or domain (cloudflare.com)..."
          />
          <button type="submit" class="top-btn primary home-search-btn">Search</button>
          <button type="button" class="top-btn" id="btnHomeBrowseAll" title="Open full command & topic search (/)">Browse all</button>
        </form>

        <div class="home-quick-examples" aria-label="Quick examples">
          <span class="muted-text">Try:</span>
          <button type="button" class="example-pill" data-ex-country="JP">Japan briefing</button>
          <button type="button" class="example-pill" data-ex-domain="cloudflare.com">Trace cloudflare.com</button>
          <button type="button" class="example-pill" data-ex-compare="US,DE,BR">Compare US, Germany &amp; Brazil</button>
          <a href="#/cameras" class="example-pill">Official public cameras</a>
          <button type="button" class="example-pill" id="btnHomeShowMap">${opts.mapOpen ? 'Hide map' : 'Show interactive map'}</button>
        </div>

        <details class="boundary-details" ${this.boundaryOpen ? 'open' : ''}>
          <summary class="boundary-summary">What RETICLE checks vs. what it does not claim</summary>
          <div class="boundary-grid">
            <div>
              <strong>Checks open public records</strong>
              <ul>
                <li>Geological &amp; emergency agencies (USGS, EMSC, NASA FIRMS, UN GDACS, NOAA)</li>
                <li>Published macro/trade series (World Bank, UN Comtrade, IMF PortWatch)</li>
                <li>DNS/BGP routing &amp; public agency highway cameras where openly published</li>
              </ul>
            </div>
            <div>
              <strong>Does not claim or fabricate</strong>
              <ul>
                <li>No private cameras, paywalled commercial feeds, or scraped YouTube filler</li>
                <li>Media headlines are labeled <em>Reported by media</em> — never mixed into sensor facts</li>
                <li>Geographic proximity between events does not establish cause and effect</li>
              </ul>
            </div>
          </div>
        </details>
      </div>

      <section class="digest-card focus-area-card" aria-label="Optional starting area">
        <div class="digest-head">
          <div>
            <h2 style="margin:0;">Your starting area (optional)</h2>
            <p class="muted-text" style="margin:4px 0 0;">
              Set a preferred country or coordinates locally in your browser. RETICLE never requests GPS automatically or assumes your country.
            </p>
          </div>
          <div class="focus-actions">
            <div id="homeFocusSelectorMount"></div>
            <button type="button" class="top-btn" id="btnHomeUseGps">Use device location</button>
            ${this.focusArea ? '<button type="button" class="top-btn" id="btnHomeClearFocus">Clear</button>' : ''}
          </div>
        </div>
        ${this.geoNotice ? `<div class="gap-callout">${escapeHtml(this.geoNotice)}</div>` : ''}
        ${
          this.focusArea
            ? `<div class="focus-active-banner">
                <div>
                  <strong>${escapeHtml(this.focusArea.label)}</strong>
                  <span class="muted-text"> · ${this.focusArea.lat.toFixed(2)}°, ${this.focusArea.lon.toFixed(2)}° · ${localNearbyCount} active digest item(s) within 550 km</span>
                </div>
                <button type="button" class="top-btn primary" id="btnOpenSavedFocus">Open area briefing &rarr;</button>
              </div>`
            : ''
        }
      </section>

      <section aria-label="Start by what you need">
        <div class="section-heading-row">
          <h2 class="section-h2">Choose what you want to do</h2>
          <a href="#/sources" class="link-btn">View all data sources &amp; limits &rarr;</a>
        </div>
        <div class="home-routes-grid" id="homeRoutesGrid">
          ${QUESTION_CARDS.map(
            (card) => `
            <a href="${escapeHtml(card.href)}" class="route-card" data-home-card="${escapeHtml(card.action || 'route')}">
              <span class="route-card-question">${card.question}</span>
              <span class="route-card-title">${card.title}</span>
              <span class="route-card-desc">${card.detail}</span>
            </a>`,
          ).join('')}
        </div>
      </section>

      <div class="home-digest-grid">
        <section class="digest-card" aria-label="Verified global observations">
          <div class="digest-head">
            <div>
              <h2>Verified agency &amp; sensor observations</h2>
              <p class="muted-text" style="margin:2px 0 0;">Direct physical sensor measurements and official emergency advisories.</p>
            </div>
            <a href="#/events" class="link-btn">All events &rarr;</a>
          </div>
          <div class="digest-list" id="whisperEventsList">
            ${
              verifiedObs.length
                ? verifiedObs
                    .slice(0, 5)
                    .map((ev) => renderEventDigestRow(ev))
                    .join('')
                : `<div class="gap-callout">
                    Live observation feeds are empty or still connecting right now. You can inspect any country, compare economic series, trace domains, or
                    <button type="button" class="link-btn" id="btnHomeRetryFeeds">retry live feeds</button> or <a href="#/sources" style="color:var(--accent);">check source status</a>.
                  </div>`
            }
          </div>
          <div>
            <button type="button" class="link-btn" id="btnOpenGraphFromExplore">Inspect relationship view for top event &rarr;</button>
          </div>
        </section>

        <section class="digest-card" aria-label="Media reports and map presets">
          <div class="digest-head">
            <div>
              <h2>Reported by media</h2>
              <p class="muted-text" style="margin:2px 0 0;">Press clusters kept separate from sensor data; treat as uncorroborated alone.</p>
            </div>
            <a href="#/events" class="link-btn">Filter media &rarr;</a>
          </div>
          <div class="digest-list">
            ${
              mediaEvents.length
                ? mediaEvents
                    .slice(0, 4)
                    .map((ev) => renderEventDigestRow(ev))
                    .join('')
                : '<div class="gap-callout">No active media clusters in the current window.</div>'
            }
          </div>
          <details class="map-presets-details">
            <summary class="boundary-summary">Map overlay presets (when interactive map is open)</summary>
            <div class="lens-pills" id="lensList" style="padding-top:8px;">
              ${this.lensPresets
                .map(
                  (l) => `
                <button type="button" class="rail-btn ${state.activeLens === l.id ? 'active' : ''}" data-lens="${l.id}">
                  <span class="rail-label">${l.label}</span>
                </button>`,
                )
                .join('')}
            </div>
          </details>
        </section>
      </div>
    `;

    this.wire(container, state);
  }

  private wire(container: HTMLElement, state: AppState): void {
    const form = container.querySelector('#homeSearchForm') as HTMLFormElement | null;
    const inp = container.querySelector('#homeSearchInp') as HTMLInputElement | null;
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = inp?.value.trim() || '';
      const intent = resolveHomeSearchIntent(q, state.countriesMeta, state.cities);
      if (intent.type === 'coord') {
        this.cb.onSelectCoord(intent.lat, intent.lon, intent.label);
      } else if (intent.type === 'domain') {
        this.cb.onTraceDomain(intent.domain);
      } else if (intent.type === 'compare') {
        this.cb.onComparePreset(intent.iso2s);
      } else if (intent.type === 'cameras') {
        this.cb.onOpenCamerasFiltered(intent.iso2, intent.query);
      } else if (intent.type === 'events_filter') {
        this.cb.onFilterEventsCategory(intent.category, intent.place);
      } else if (intent.type === 'country') {
        this.cb.onSelectCountry(intent.country);
      } else if (intent.type === 'city') {
        this.cb.onSelectCoord(intent.city.lat, intent.city.lon, `${intent.city.name}, ${intent.city.country}`, intent.city.iso2);
      } else {
        this.cb.onOpenSearch(intent.query);
      }
    });

    container.querySelector('.boundary-details')?.addEventListener('toggle', (e) => {
      this.boundaryOpen = (e.currentTarget as HTMLDetailsElement).open;
    });

    container.querySelector('#btnHomeBrowseAll')?.addEventListener('click', () => this.cb.onOpenSearch(inp?.value.trim() || ''));
    container.querySelector('#btnHomeShowMap')?.addEventListener('click', () => this.cb.onToggleMap());
    container.querySelector('#btnHomeRetryFeeds')?.addEventListener('click', () => this.cb.onRetryFeeds());

    container.querySelectorAll<HTMLElement>('[data-ex-country]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const meta = state.countriesMeta[btn.dataset.exCountry || ''];
        if (meta) this.cb.onSelectCountry(meta);
        else this.cb.onNavigate(`#/place/country/${btn.dataset.exCountry}`);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-ex-domain]').forEach((btn) => {
      btn.addEventListener('click', () => this.cb.onTraceDomain(btn.dataset.exDomain || 'cloudflare.com'));
    });

    container.querySelectorAll<HTMLElement>('[data-ex-compare]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const list = (btn.dataset.exCompare || 'US,DE,BR').split(',').filter(Boolean);
        this.cb.onComparePreset(list);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-home-card="search"]').forEach((link) => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        this.cb.onOpenSearch('');
      });
    });

    const csMount = container.querySelector('#homeFocusSelectorMount') as HTMLElement | null;
    if (csMount) {
      mountCountrySelector(csMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: this.focusArea?.iso2 || null,
        allowGlobal: true,
        globalLabel: 'Choose starting country or territory...',
        onSelect: (meta) => {
          this.geoNotice = '';
          if (!meta) {
            this.focusArea = null;
            saveHomeFocus(null);
          } else {
            this.focusArea = {
              kind: 'country',
              iso2: meta.iso2,
              lat: meta.lat || 0,
              lon: meta.lon || 0,
              label: `${meta.name} (${meta.iso2})`,
            };
            saveHomeFocus(this.focusArea);
          }
          this.render(container, state, { mapOpen: this.lastMapOpen });
        },
      });
    }

    container.querySelector('#btnHomeUseGps')?.addEventListener('click', () => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        this.geoNotice = 'Browser location API is unavailable in this environment. You can still select any country or city manually.';
        this.render(container, state, { mapOpen: this.lastMapOpen });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.geoNotice = '';
          this.focusArea = {
            kind: 'coord',
            lat: Number(pos.coords.latitude.toFixed(4)),
            lon: Number(pos.coords.longitude.toFixed(4)),
            label: 'Near your device location',
          };
          saveHomeFocus(this.focusArea);
          this.render(container, state, { mapOpen: this.lastMapOpen });
        },
        () => {
          this.geoNotice = 'Location permission was declined or unavailable. No location was stored.';
          this.render(container, state, { mapOpen: this.lastMapOpen });
        },
        { timeout: 6000, maximumAge: 600_000 },
      );
    });

    container.querySelector('#btnHomeClearFocus')?.addEventListener('click', () => {
      this.focusArea = null;
      this.geoNotice = '';
      saveHomeFocus(null);
      this.render(container, state, { mapOpen: this.lastMapOpen });
    });

    container.querySelector('#btnOpenSavedFocus')?.addEventListener('click', () => {
      if (!this.focusArea) return;
      if (this.focusArea.kind === 'country' && this.focusArea.iso2 && state.countriesMeta[this.focusArea.iso2]) {
        this.cb.onSelectCountry(state.countriesMeta[this.focusArea.iso2]);
      } else {
        this.cb.onSelectCoord(this.focusArea.lat, this.focusArea.lon, this.focusArea.label);
      }
    });

    container.querySelectorAll<HTMLElement>('.whisper-row[data-evid]').forEach((row) => {
      row.addEventListener('click', () => {
        const ev = state.events.find((x) => x.id === row.dataset.evid);
        if (ev) this.cb.onSelectEvent(ev);
      });
    });

    container.querySelector('#btnOpenGraphFromExplore')?.addEventListener('click', () => {
      const lead = state.events[0];
      if (lead) this.cb.onSelectEvent(lead);
      else this.cb.onNavigate('#/events');
    });

    container.querySelectorAll<HTMLElement>('#lensList .rail-btn').forEach((b) => {
      b.addEventListener('click', () => this.cb.onSetLens(b.dataset.lens as LensId));
    });
  }
}

function renderEventDigestRow(ev: CanonicalEvent): string {
  const badge = getEpistemicBadge(ev.epistemicKind);
  const ts = formatLocalAndUtc(ev.lastUpdatedAt);
  return `
    <div class="whisper-row" data-evid="${escapeHtml(ev.id)}">
      <div class="wr-top">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(ev.title)}</span>
        <span class="tag ${badge.tone}">${badge.label}</span>
      </div>
      <div class="wr-sub">${escapeHtml(ev.regionLabel)} &middot; Confidence: ${ev.confidence} &middot; ${ts.combined}</div>
    </div>
  `;
}
