import { renderLatticeAiRichHtml } from '../core/aiFormatter';
import { escapeHtml } from '../core/format';
import type { LiveVideoSource } from '../core/liveVideo';
import { parseCoordinatePair } from '../core/locations';
import {
  buildRankedSearchResults,
  clusterPlaceCandidates,
  type GeocodeCandidate,
  type RankedSearchHit,
  type SearchIndexInput,
} from '../core/search';
import {
  runSpatialCommandOrchestration,
  type SpatialCommandDossier,
} from '../services/spatialOrchestratorService';

export interface CommandPaletteCallbacks {
  onSelectHit: (hit: RankedSearchHit) => void;
  onExecuteSpatialCommand?: (dossier: SpatialCommandDossier) => void;
  onInspectLiveVideo?: (source: LiveVideoSource) => void;
  onClose?: () => void;
}

interface AiQueryResultState {
  loading: boolean;
  query: string;
  dossier?: SpatialCommandDossier;
  errorText?: string;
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
  private liveVideoSources: LiveVideoSource[] = [];
  private callbacks: CommandPaletteCallbacks;

  constructor(indexInput: SearchIndexInput, callbacks: CommandPaletteCallbacks) {
    this.indexInput = indexInput;
    this.callbacks = callbacks;
  }

  updateVideoSources(sources: LiveVideoSource[]): void {
    this.liveVideoSources = sources;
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

    this.aiState = { loading: true, query };
    this.renderList();

    try {
      const dossier = await runSpatialCommandOrchestration({
        query,
        indexInput: this.indexInput,
        liveVideoSources: this.liveVideoSources,
        preMatchedPlace: topPlace,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      this.aiState = {
        loading: false,
        query,
        dossier,
      };
      this.renderList();
    } catch {
      if (!controller.signal.aborted) {
        this.aiState = {
          loading: false,
          query,
          errorText: 'Spatial orchestration sweep interrupted before completion.',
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
      const d = this.aiState.dossier;
      if (this.aiState.loading) {
        htmlParts.push(`
          <div class="cmd-ai-card" id="latticeCmdAiCard">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
              <span class="epistemic-pill" style="color:var(--neon-cyan);border-color:var(--neon-cyan);">SPATIAL COMMAND ORCHESTRATOR</span>
              <span class="mono-meta" style="font-size:10.5px;color:var(--text-muted);">executing multi-sensor sweep...</span>
            </div>
            <div style="font-size:12px;color:var(--neon-cyan);">Resolving coordinates, live weather, seismic radius, power grid MW, airspace tracks &amp; HLS feeds...</div>
          </div>
        `);
      } else if (d) {
        const riskColor =
          d.riskLevel === 'HIGH'
            ? '#f87171'
            : d.riskLevel === 'ELEVATED'
              ? '#fbbf24'
              : d.riskLevel === 'MODERATE'
                ? '#38bdf8'
                : '#34d399';
        const m = d.metrics;
        htmlParts.push(`
          <div class="cmd-ai-card" id="latticeCmdAiCard">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="epistemic-pill" style="color:var(--neon-cyan);border-color:var(--neon-cyan);">SPATIAL COMMAND DOSSIER</span>
                <span class="epistemic-pill tabular" style="color:${riskColor};border-color:${riskColor};">RISK: ${escapeHtml(d.riskLevel)} (${d.riskScore}/100)</span>
              </div>
              <span class="mono-meta" style="font-size:10px;color:var(--text-muted);">${escapeHtml(d.providerUsed)}</span>
            </div>
            <div class="cmd-sensor-grid tabular">
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">Surface Weather</div>
                <div class="cmd-sensor-val" title="${escapeHtml(m.weatherText)}">${escapeHtml(m.weatherText)}</div>
              </div>
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">Hazards &le;400km</div>
                <div class="cmd-sensor-val">${m.nearbyEventsCount} active${m.peakEvent ? ` (Sev ${m.peakEvent.severity})` : ''}</div>
              </div>
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">Grid &le;250km</div>
                <div class="cmd-sensor-val">${m.nearbyPlantsCount} plants · ${m.nearbyMw.toLocaleString()} MW</div>
              </div>
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">Airspace &le;120nm</div>
                <div class="cmd-sensor-val">${m.nearbyFlightsCount !== null ? `${m.nearbyFlightsCount} aircraft` : 'Unscanned'}</div>
              </div>
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">Chokepoint</div>
                <div class="cmd-sensor-val">${m.nearestChokepoint ? `${escapeHtml(m.nearestChokepoint.name)} (${m.nearestChokepoint.distKm}km)` : 'None nearby'}</div>
              </div>
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">Live HLS Video</div>
                <div class="cmd-sensor-val" style="color:${m.nearestHlsSource ? '#34d399' : 'var(--text-muted)'};">${m.nearestHlsSource ? `${escapeHtml(m.nearestHlsSource.locationName)} (${m.nearestHlsSource.distKm}km)` : 'No stream &le;350km'}</div>
              </div>
            </div>
            <div style="display:flex;gap:7px;margin:8px 0 6px;flex-wrap:wrap;">
              ${d.targetPlace ? `<button type="button" class="util-btn active" id="btnCmdAiExecute" style="height:25px;font-size:11px;">Deploy Layers &amp; Fly to ${escapeHtml(d.targetPlace.label.split(',')[0])}</button>` : ''}
              ${m.nearestHlsSource ? `<button type="button" class="util-btn" id="btnCmdAiLiveCam" style="height:25px;font-size:11px;border-color:#34d399;color:#34d399;">Play Live HLS Feed</button>` : ''}
              <button type="button" class="util-btn" id="btnCmdAiDismiss" style="height:25px;font-size:11px;">Dismiss</button>
            </div>
            ${renderLatticeAiRichHtml(d.briefText)}
          </div>
        `);
      } else {
        htmlParts.push(`
          <div class="cmd-ai-card" id="latticeCmdAiCard">
            <div style="font-size:12px;color:var(--tone-alert);">${escapeHtml(this.aiState.errorText || 'Spatial sweep unavailable.')}</div>
            <button type="button" class="util-btn" id="btnCmdAiDismiss" style="height:24px;font-size:11px;margin-top:6px;">Dismiss</button>
          </div>
        `);
      }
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
      htmlParts.push(`<div class="cmd-group-label">Autonomous Spatial Command</div>`);
      htmlParts.push(`
        <button
          type="button"
          class="cmd-item cmd-ai-row ${this.activeIdx === aiIdx ? 'active' : ''}"
          role="option"
          aria-selected="${this.activeIdx === aiIdx}"
          data-cmd-ai="1"
        >
          <div class="cmd-item-main">
            <div class="cmd-item-title">Execute LATTICE Spatial Command: "${escapeHtml(query)}"</div>
            <div class="cmd-item-sub">Multi-sensor sweep: weather, hazards, power MW, airspace, live HLS &amp; AI risk dossier</div>
          </div>
          <span class="cmd-badge tone-violet">SPATIAL CMD</span>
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
    this.listEl.querySelector('#btnCmdAiExecute')?.addEventListener('click', () => {
      const d = this.aiState?.dossier;
      if (!d) return;
      this.close();
      this.callbacks.onExecuteSpatialCommand?.(d);
    });
    this.listEl.querySelector('#btnCmdAiLiveCam')?.addEventListener('click', () => {
      const src = this.aiState?.dossier?.metrics?.nearestHlsSource;
      if (!src) return;
      this.close();
      this.callbacks.onInspectLiveVideo?.(src);
    });
    this.listEl.querySelector('#btnCmdAiDismiss')?.addEventListener('click', () => {
      this.aiState = null;
      this.renderList();
    });
  }
}
