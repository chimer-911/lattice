import { escapeHtml } from '../core/format';
import { parseCoordinatePair } from '../core/locations';
import {
  buildRankedSearchResults,
  clusterPlaceCandidates,
  type GeocodeCandidate,
  type RankedSearchHit,
  type SearchIndexInput,
} from '../core/search';

export interface CommandPaletteCallbacks {
  onSelectHit: (hit: RankedSearchHit) => void;
  onClose?: () => void;
}

interface AiQueryResultState {
  loading: boolean;
  query: string;
  providerUsed?: string;
  text?: string;
  topPlace?: { label: string; lat: number; lon: number } | null;
}

export class CommandPalette {
  private overlayEl: HTMLElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private listEl: HTMLElement | null = null;
  private hits: RankedSearchHit[] = [];
  private remoteHits: RankedSearchHit[] = [];
  private remoteLoading = false;
  private lastRemoteQuery = '';
  private remoteTimer: number | null = null;
  private remoteAbort: AbortController | null = null;
  private aiAbort: AbortController | null = null;
  private aiState: AiQueryResultState | null = null;
  private activeIdx = 0;
  private indexInput: SearchIndexInput;
  private callbacks: CommandPaletteCallbacks;

  constructor(indexInput: SearchIndexInput, callbacks: CommandPaletteCallbacks) {
    this.indexInput = indexInput;
    this.callbacks = callbacks;
  }

  updateIndex(patch: Partial<SearchIndexInput>): void {
    this.indexInput = { ...this.indexInput, ...patch };
    if (this.isOpen()) {
      this.refreshResults(this.inputEl?.value || '');
    }
  }

  isOpen(): boolean {
    return Boolean(this.overlayEl && !this.overlayEl.hasAttribute('hidden'));
  }

  open(initialQuery = ''): void {
    if (!this.overlayEl) {
      this.createDom();
    }
    this.overlayEl!.removeAttribute('hidden');
    if (this.inputEl) {
      this.inputEl.value = initialQuery;
      this.inputEl.focus();
      this.inputEl.setSelectionRange(initialQuery.length, initialQuery.length);
    }
    this.refreshResults(initialQuery);
  }

  close(): void {
    if (!this.overlayEl) return;
    this.overlayEl.setAttribute('hidden', 'true');
    this.callbacks.onClose?.();
  }

  private createDom(): void {
    const el = document.createElement('div');
    el.className = 'cmd-backdrop';
    el.id = 'latticeCmdPalette';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Search LATTICE places, events, infrastructure, and coordinates');
    el.setAttribute('hidden', 'true');

    el.innerHTML = `
      <div class="cmd-dialog">
        <div class="cmd-input-row">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" style="color:var(--text-muted);flex-shrink:0;">
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.3" />
            <line x1="10.8" y1="10.8" x2="14" y2="14" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
          </svg>
          <input
            type="text"
            id="latticeCmdInput"
            class="cmd-input"
            placeholder="Search any country, street, landmark, coords, or ask AI..."
            autocomplete="off"
            spellcheck="false"
          />
          <kbd class="kbd-chip">ESC</kbd>
        </div>
        <div class="cmd-results" id="latticeCmdResults" role="listbox" aria-label="Search suggestions"></div>
        <div class="cmd-footer">
          <span style="color:var(--text-muted);font-size:11px;">Universal OSM/Photon geocoder + Dec 2026 keyless AI engine</span>
          <span class="cmd-shortcuts">
            <kbd class="kbd-chip">&uarr;&darr;</kbd>
            <kbd class="kbd-chip">&crarr;</kbd>
          </span>
        </div>
      </div>
    `;

    document.body.appendChild(el);
    this.overlayEl = el;
    this.inputEl = el.querySelector('#latticeCmdInput');
    this.listEl = el.querySelector('#latticeCmdResults');

    el.addEventListener('click', (e) => {
      if (e.target === el) this.close();
    });

    this.inputEl?.addEventListener('input', () => {
      this.refreshResults(this.inputEl?.value || '');
    });

    this.inputEl?.addEventListener('keydown', (e) => {
      const combinedHits = this.getCombinedHits();
      const totalItems = combinedHits.length + (this.hasAiAction() ? 1 : 0);
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (totalItems) {
          this.activeIdx = (this.activeIdx + 1) % totalItems;
          this.renderList();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (totalItems) {
          this.activeIdx = (this.activeIdx - 1 + totalItems) % totalItems;
          this.renderList();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const curQuery = this.inputEl?.value.trim() || '';
        if (this.hasAiAction() && this.activeIdx === combinedHits.length) {
          void this.triggerAiQuery(curQuery);
          return;
        }
        const selected = combinedHits[this.activeIdx];
        if (selected) {
          this.selectHit(selected);
        } else if (this.remoteLoading && curQuery.length >= 3) {
          if (this.remoteTimer !== null) {
            window.clearTimeout(this.remoteTimer);
            this.remoteTimer = null;
          }
          void this.fetchWorldwidePlaces(curQuery).then(() => {
            const fresh = this.getCombinedHits()[0];
            if (fresh) this.selectHit(fresh);
          });
        } else if (this.hasAiAction()) {
          void this.triggerAiQuery(curQuery);
        }
      }
    });
  }

  private hasAiAction(): boolean {
    return (this.inputEl?.value.trim().length || 0) >= 4;
  }

  private getCombinedHits(): RankedSearchHit[] {
    return [...this.hits, ...this.remoteHits];
  }

  private refreshResults(query: string): void {
    const trimmed = query.trim();
    this.aiState = null;
    if (this.remoteTimer !== null) {
      window.clearTimeout(this.remoteTimer);
      this.remoteTimer = null;
    }
    this.remoteAbort?.abort();
    this.remoteAbort = null;

    if (!trimmed) {
      this.hits = this.buildStarterSuggestions();
      this.remoteHits = [];
      this.remoteLoading = false;
      this.lastRemoteQuery = '';
      this.activeIdx = 0;
      this.renderList();
      return;
    }

    this.hits = buildRankedSearchResults(trimmed, this.indexInput).slice(0, 10);
    if (trimmed !== this.lastRemoteQuery) {
      this.remoteHits = [];
    }

    const isRawCoord = Boolean(parseCoordinatePair(trimmed));
    const isQuestionQuery =
      trimmed.endsWith('?') ||
      /^(why|what|how|when|where|who|which|explain|compare|summarize|tell me|analyze)\s+/i.test(trimmed) ||
      trimmed.split(/\s+/).length >= 6;
    if (!isRawCoord && !isQuestionQuery && trimmed.length >= 3) {
      this.remoteLoading = true;
      this.remoteTimer = window.setTimeout(() => {
        void this.fetchWorldwidePlaces(trimmed);
      }, 130);
    } else {
      this.remoteHits = [];
      this.remoteLoading = false;
    }

    this.activeIdx = 0;
    this.renderList();
  }

  private async fetchWorldwidePlaces(query: string): Promise<void> {
    const controller = new AbortController();
    this.remoteAbort = controller;
    this.lastRemoteQuery = query;
    try {
      const resp = await fetch(`/api/v1/nominatim?q=${encodeURIComponent(query)}`, {
        signal: controller.signal,
      });
      if (!resp.ok || controller.signal.aborted) return;
      const json = (await resp.json()) as {
        places?: GeocodeCandidate[];
        data?: { places?: GeocodeCandidate[] };
      };
      const rawPlaces = json.data?.places || json.places || [];
      const { deduped } = clusterPlaceCandidates(rawPlaces);
      const localPoints: Array<{ lat: number; lon: number }> = [];
      for (const h of this.hits) {
        if (h.action.kind === 'city') localPoints.push(h.action.city);
        else if (h.action.kind === 'country') localPoints.push(h.action.country);
        else if (h.action.kind === 'coord') localPoints.push(h.action);
      }
      const nextRemote: RankedSearchHit[] = [];
      deduped.slice(0, 6).forEach((p, idx) => {
        const dupLocal = localPoints.some(
          (lp) => Math.hypot(lp.lat - p.lat, lp.lon - p.lon) < 0.03,
        );
        if (dupLocal) return;
        nextRemote.push({
          id: `osm-place-${idx}-${p.lat.toFixed(3)}-${p.lon.toFixed(3)}`,
          category: 'Places',
          title: p.name,
          matchReason: `${p.type || 'place'} · ${p.lat.toFixed(4)}°, ${p.lon.toFixed(4)}°`,
          badgeLabel: p.countryCode || p.type || 'OSM',
          badgeTone: 'accent',
          score: 85 - idx,
          action: { kind: 'coord', label: p.name, lat: p.lat, lon: p.lon },
        });
      });
      if ((this.inputEl?.value.trim() || '') === query) {
        this.remoteHits = nextRemote;
        this.remoteLoading = false;
        this.renderList();
      }
    } catch {
      if (!controller.signal.aborted) {
        this.remoteLoading = false;
        this.renderList();
      }
    }
  }

  private async triggerAiQuery(query: string): Promise<void> {
    if (!query) return;
    this.aiAbort?.abort();
    const controller = new AbortController();
    this.aiAbort = controller;

    const combined = this.getCombinedHits();
    const firstPlaceHit = combined.find(
      (h) => h.action.kind === 'coord' || h.action.kind === 'city' || h.action.kind === 'country',
    );
    let topPlace: { label: string; lat: number; lon: number } | null = null;
    if (firstPlaceHit?.action.kind === 'coord') {
      topPlace = { label: firstPlaceHit.action.label, lat: firstPlaceHit.action.lat, lon: firstPlaceHit.action.lon };
    } else if (firstPlaceHit?.action.kind === 'city') {
      topPlace = { label: firstPlaceHit.action.city.name, lat: firstPlaceHit.action.city.lat, lon: firstPlaceHit.action.city.lon };
    } else if (firstPlaceHit?.action.kind === 'country') {
      topPlace = { label: firstPlaceHit.action.country.name, lat: firstPlaceHit.action.country.lat, lon: firstPlaceHit.action.country.lon };
    }

    this.aiState = { loading: true, query, topPlace };
    this.renderList();

    const tokens = query.toLowerCase().split(/\s+/).filter((t) => t.length >= 3);
    const matchingEvents = this.indexInput.events
      .filter((ev) => tokens.some((t) => ev.title.toLowerCase().includes(t) || ev.regionLabel.toLowerCase().includes(t)))
      .slice(0, 4);
    const evList = matchingEvents.length ? matchingEvents : this.indexInput.events.slice(0, 3);

    const evidence = [
      {
        id: 'E-1',
        query,
        catalogCounts: {
          countries: Object.keys(this.indexInput.countriesMeta).length,
          cities: this.indexInput.cities.length,
          chokepoints: this.indexInput.chokepoints.length,
          activeEvents: this.indexInput.events.length,
        },
      },
      {
        id: 'E-2',
        matchedLocations: combined.slice(0, 4).map((h) => h.title),
      },
      {
        id: 'E-3',
        recentGlobalEvents: evList.map((e) => `${e.category}: ${e.title} (${e.regionLabel})`),
      },
    ];

    try {
      const resp = await fetch('/api/v1/brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'qa',
          prompt: query,
          evidence,
        }),
        signal: controller.signal,
      });
      const json = (await resp.json()) as {
        providerUsed?: string;
        text?: string;
        reason?: string;
        data?: { providerUsed?: string; text?: string; reason?: string };
      };
      if (controller.signal.aborted) return;
      const p = json.data || json;
      this.aiState = {
        loading: false,
        query,
        providerUsed: p.providerUsed || 'keyless-router',
        text: p.text || p.reason || 'Remote AI engines did not return a synthesis for this query.',
        topPlace,
      };
      this.renderList();
    } catch {
      if (!controller.signal.aborted) {
        this.aiState = {
          loading: false,
          query,
          providerUsed: 'offline',
          text: 'Could not reach external keyless AI endpoints right now.',
          topPlace,
        };
        this.renderList();
      }
    }
  }

  private buildStarterSuggestions(): RankedSearchHit[] {
    const presets: RankedSearchHit[] = [];
    for (const cp of this.indexInput.chokepoints.slice(0, 3)) {
      presets.push({
        id: `starter-cp-${cp.portid}`,
        category: 'Infrastructure & Ports',
        title: cp.name,
        matchReason: `Maritime chokepoint · ${cp.country}`,
        badgeLabel: 'PortWatch',
        badgeTone: 'ochre',
        score: 90,
        action: { kind: 'chokepoint', portid: cp.portid },
      });
    }
    for (const ev of this.indexInput.events.slice(0, 3)) {
      presets.push({
        id: `starter-ev-${ev.id}`,
        category: 'Events',
        title: ev.title,
        matchReason: `${ev.regionLabel} · Active observation window`,
        badgeLabel: ev.category,
        badgeTone: 'vermilion',
        score: 88,
        action: { kind: 'event', eventId: ev.id },
      });
    }
    for (const c of this.indexInput.cities.slice(0, 3)) {
      presets.push({
        id: `starter-city-${c.name}`,
        category: 'Places',
        title: `${c.name}, ${c.country}`,
        matchReason: `Gazetteer coordinate · ${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}°`,
        badgeLabel: c.iso2,
        badgeTone: 'accent',
        score: 80,
        action: { kind: 'city', city: c },
      });
    }
    return presets;
  }

  private selectHit(hit: RankedSearchHit): void {
    this.close();
    this.callbacks.onSelectHit(hit);
  }

  private renderList(): void {
    if (!this.listEl) return;
    const combinedHits = this.getCombinedHits();
    const showAiRow = this.hasAiAction();
    const query = this.inputEl?.value.trim() || '';

    const htmlParts: string[] = [];

    if (this.aiState) {
      const cleanBody = this.aiState.text
        ? escapeHtml(this.aiState.text).replace(/\n+/g, '<br/>')
        : 'Synthesizing answer across keyless external AI models...';
      htmlParts.push(`
        <div class="cmd-ai-card" id="latticeCmdAiCard">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
            <span class="epistemic-pill" style="color:var(--neon-cyan);border-color:var(--neon-cyan);">EXTERNAL AI ENGINE</span>
            <span class="mono-meta" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(this.aiState.providerUsed || (this.aiState.loading ? 'routing...' : 'done'))}</span>
          </div>
          <div style="font-size:12px;line-height:1.5;color:var(--text-primary);">${cleanBody}</div>
          <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">
            ${this.aiState.topPlace ? `<button type="button" class="util-btn active" id="btnCmdAiJump" style="height:24px;font-size:11px;">Fly to ${escapeHtml(this.aiState.topPlace.label)}</button>` : ''}
            <button type="button" class="util-btn" id="btnCmdAiDismiss" style="height:24px;font-size:11px;">Dismiss</button>
          </div>
        </div>
      `);
    }

    if (this.remoteLoading) {
      htmlParts.push(`<div class="cmd-remote-status">Querying worldwide OpenStreetMap + Photon places for "${escapeHtml(query)}"...</div>`);
    }

    if (!combinedHits.length && !this.remoteLoading && !showAiRow) {
      htmlParts.push(`
        <div class="cmd-empty">
          No local entities match that query. Type 3+ characters to search worldwide places &amp; landmarks or ask the external AI engine.
        </div>
      `);
    }

    let lastCat = '';
    combinedHits.forEach((hit, idx) => {
      const catLabel = hit.id.startsWith('osm-place-') ? 'Worldwide Places (OSM / Photon)' : hit.category;
      if (catLabel !== lastCat) {
        lastCat = catLabel;
        htmlParts.push(`<div class="cmd-group-label">${escapeHtml(lastCat)}</div>`);
      }
      htmlParts.push(`
        <button
          type="button"
          class="cmd-item ${idx === this.activeIdx ? 'active' : ''}"
          role="option"
          aria-selected="${idx === this.activeIdx}"
          data-cmd-idx="${idx}"
        >
          <div class="cmd-item-main">
            <div class="cmd-item-title">${escapeHtml(hit.title)}</div>
            <div class="cmd-item-sub">${escapeHtml(hit.matchReason)}</div>
          </div>
          <span class="cmd-badge tone-${hit.badgeTone}">${escapeHtml(hit.badgeLabel)}</span>
        </button>
      `);
    });

    if (showAiRow) {
      const aiIdx = combinedHits.length;
      htmlParts.push(`<div class="cmd-group-label">External AI Engine</div>`);
      htmlParts.push(`
        <button
          type="button"
          class="cmd-item cmd-ai-row ${this.activeIdx === aiIdx ? 'active' : ''}"
          role="option"
          aria-selected="${this.activeIdx === aiIdx}"
          data-cmd-ai="1"
        >
          <div class="cmd-item-main">
            <div class="cmd-item-title">Ask LATTICE AI Engine: "${escapeHtml(query)}"</div>
            <div class="cmd-item-sub">Dec 2026 keyless external synthesis · grounded on places &amp; active observations</div>
          </div>
          <span class="cmd-badge tone-violet">AI ASK</span>
        </button>
      `);
    }

    this.listEl.innerHTML = htmlParts.join('');
    this.listEl.querySelectorAll<HTMLElement>('[data-cmd-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-cmd-idx'));
        if (combinedHits[i]) this.selectHit(combinedHits[i]);
      });
    });
    this.listEl.querySelector('[data-cmd-ai]')?.addEventListener('click', () => {
      void this.triggerAiQuery(query);
    });
    this.listEl.querySelector('#btnCmdAiJump')?.addEventListener('click', () => {
      const tp = this.aiState?.topPlace;
      if (!tp) return;
      this.selectHit({
        id: 'ai-jump-coord',
        category: 'Places',
        title: tp.label,
        matchReason: 'Location from AI search',
        badgeLabel: 'Coordinate',
        badgeTone: 'accent',
        score: 100,
        action: { kind: 'coord', label: tp.label, lat: tp.lat, lon: tp.lon },
      });
    });
    this.listEl.querySelector('#btnCmdAiDismiss')?.addEventListener('click', () => {
      this.aiState = null;
      this.renderList();
    });
  }
}
