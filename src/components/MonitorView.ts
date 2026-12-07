import { escapeHtml } from '../core/format';
import { summarizeActiveWatches } from '../services/monitorService';
import {
  buildVideoWatchEvidenceJson,
  loadVideoIncidents,
  loadWatchedVideoFeeds,
  saveWatchedVideoFeeds,
  sweepWatchedVideoFeeds,
  type WatchedVideoFeed,
} from '../services/videoWatchlistService';
import type { CanonicalEvent, CountryMeta, WatchRule } from '../types/domain';

const WATCH_STORAGE_KEY = 'lattice_watch_rules';

export class MonitorWorkspace {
  private rules: WatchRule[] = [];

  constructor() {
    this.rules = this.loadRules();
  }

  private loadRules(): WatchRule[] {
    try {
      const raw = JSON.parse(localStorage.getItem(WATCH_STORAGE_KEY) || '[]') as WatchRule[];
      if (Array.isArray(raw) && raw.length) return raw;
    } catch {}
    return [
      {
        id: 'watch-seismic-5',
        name: 'Significant global seismicity (M5.0+)',
        countryIso2: 'ALL',
        category: 'seismic',
        minSeverity: 50,
        keyword: '',
        cadence: '15m',
        paused: false,
        createdAt: new Date().toISOString(),
        lastEvaluatedAt: null,
      },
    ];
  }

  private persist(): void {
    try {
      localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(this.rules));
    } catch {}
  }

  getAlertCount(events: CanonicalEvent[]): number {
    return summarizeActiveWatches(this.rules, events, []).deduplicatedMatches.length + loadVideoIncidents().length;
  }

  private sweepingVideos = false;
  private videoActionNote = '';

  renderInto(
    container: HTMLElement,
    metaRecord: Record<string, CountryMeta>,
    events: CanonicalEvent[],
    onInspectEvent: (ev: CanonicalEvent) => void,
    onInspectWatchedFeed?: (feed: WatchedVideoFeed) => void,
  ): void {
    const summary = summarizeActiveWatches(this.rules, events, []);
    const watchedFeeds = loadWatchedVideoFeeds();
    const videoIncidents = loadVideoIncidents();
    const allCountries = Object.values(metaRecord)
      .filter((m) => m.name)
      .sort((a, b) => a.name.localeCompare(b.name));

    container.innerHTML = `
      <div class="env-panel-wrap">
        <div class="env-header-row">
          <div>
            <h2 style="margin:0;font-size:17px;font-weight:600;">Geographic Monitoring &amp; Watch Rules</h2>
            <p style="margin:3px 0 0;font-size:12.5px;color:var(--text-muted);">
              ${summary.activeCount} active rule(s), ${summary.pausedCount} paused &middot; Evaluated strictly against loaded observation feeds (paused rules perform zero polling).
            </p>
          </div>
        </div>

        <form class="env-toolbar" id="monitorCreateForm">
          <input type="text" id="monRuleLabel" class="sources-search-inp" placeholder="Watch title (e.g. Aegean seismic activity)" required style="max-width:250px;" />
          <select id="monRuleIso" class="sources-sel" aria-label="Jurisdiction scope">
            <option value="ALL">Global scope</option>
            ${allCountries.map((c) => `<option value="${escapeHtml(c.iso2)}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select id="monRuleCat" class="sources-sel" aria-label="Category">
            <option value="all">All supported hazard classes</option>
            <option value="seismic">Seismic (USGS / EMSC)</option>
            <option value="disaster">Official disasters (GDACS / EONET)</option>
            <option value="wildfire">Thermal anomalies (FIRMS)</option>
          </select>
          <input type="number" id="monRuleMinSev" class="sources-sel" value="40" min="0" max="100" style="width:82px;" title="Minimum severity (0-100)" />
          <button type="submit" class="util-btn">Add Watch</button>
        </form>

        <div class="env-table-box" style="margin-bottom:16px;">
          <table class="sources-table">
            <thead>
              <tr>
                <th>Watch Rule</th>
                <th>Scope</th>
                <th>Threshold</th>
                <th>Matches</th>
                <th>Control</th>
              </tr>
            </thead>
            <tbody>
              ${this.rules
                .map((r) => {
                  const hits = summary.perRule.get(r.id) || [];
                  return `
                    <tr>
                      <td>
                        <div style="font-weight:500;color:var(--text-primary);">${escapeHtml(r.name)}</div>
                        <div style="font-size:11px;color:var(--text-muted);">Category: ${escapeHtml(r.category)}</div>
                      </td>
                      <td class="mono-meta">${escapeHtml(r.countryIso2 || 'ALL')}</td>
                      <td class="mono-meta tabular">Severity &ge; ${r.minSeverity}</td>
                      <td class="tabular">${r.paused ? 'Paused' : `${hits.length} matched`}</td>
                      <td>
                        <div style="display:flex;gap:6px;">
                          <button type="button" class="util-btn" data-mon-toggle="${escapeHtml(r.id)}">${r.paused ? 'Resume' : 'Mute'}</button>
                          <button type="button" class="util-btn" data-mon-del="${escapeHtml(r.id)}">Remove</button>
                        </div>
                      </td>
                    </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="flat-label">Triggered Alerts (${summary.deduplicatedMatches.length})</div>
        ${
          summary.deduplicatedMatches.length
            ? summary.deduplicatedMatches
                .slice(0, 20)
                .map(
                  (m, idx) => `
                    <div class="ev-card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                      <div>
                        <div style="font-weight:500;color:var(--text-primary);">${escapeHtml(m.title)}</div>
                        <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
                          Reason: ${escapeHtml(m.detail)} &middot; ${escapeHtml(m.observedAt.replace('T', ' ').slice(0, 16))} UTC
                        </div>
                      </div>
                      ${m.event ? `<button type="button" class="util-btn" data-mon-jump="${idx}">Inspect on Globe</button>` : ''}
                    </div>`,
                )
                .join('')
            : `<div class="cmd-empty">No loaded records currently exceed active watch thresholds.</div>`
        }

        <div style="margin-top:20px;border-top:1px solid var(--border-subtle);padding-top:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <div>
              <div class="flat-label" style="margin:0;">Stage 6 Watchlist Live Video Streams (${watchedFeeds.length})</div>
              <div style="font-size:11.5px;color:var(--text-muted);">Tracks motion spikes, contrast drops, stream availability &amp; regional hazards (&le;250km).</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="util-btn active" id="btnSweepWatchedVideos" ${!watchedFeeds.length || this.sweepingVideos ? 'disabled' : ''}>
                ${this.sweepingVideos ? 'Verifying feeds...' : 'Verify Pinned Feeds'}
              </button>
              <button type="button" class="util-btn" id="btnExportVideoWatch" ${!watchedFeeds.length && !videoIncidents.length ? 'disabled' : ''}>
                Export Watch JSON
              </button>
            </div>
          </div>
          ${this.videoActionNote ? `<div style="font-size:11.5px;color:var(--neon-cyan);margin-bottom:8px;">${escapeHtml(this.videoActionNote)}</div>` : ''}
          ${
            watchedFeeds.length
              ? `<div class="env-table-box" style="margin-bottom:12px;">
                  <table class="sources-table">
                    <thead>
                      <tr>
                        <th>Pinned Live Feed</th>
                        <th>Policy</th>
                        <th>Manifest Health</th>
                        <th>Thresholds</th>
                        <th>Controls</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${watchedFeeds
                        .map(
                          (f) => `
                            <tr>
                              <td>
                                <div style="font-weight:500;color:var(--text-primary);">${escapeHtml(f.label)}</div>
                                <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(f.countryName)} &middot; ${escapeHtml(f.operator)}</div>
                              </td>
                              <td><span class="epistemic-pill">${f.authorizedAnalysis ? 'AI Authorized' : 'Display Only'}</span></td>
                              <td class="mono-meta tabular">${escapeHtml(f.lastHealth || 'UNPROBED')}${f.lastLatencyMs ? ` (${f.lastLatencyMs}ms)` : ''}</td>
                              <td class="mono-meta tabular">Motion &ge;${f.motionThresholdPct}% &middot; &sigma;&le;${f.minContrastStd}</td>
                              <td>
                                <div style="display:flex;gap:5px;flex-wrap:wrap;">
                                  <button type="button" class="util-btn" data-wv-open="${escapeHtml(f.sourceId)}">Inspect</button>
                                  <button type="button" class="util-btn" data-wv-toggle="${escapeHtml(f.sourceId)}">${f.paused ? 'Resume' : 'Mute'}</button>
                                  <button type="button" class="util-btn" data-wv-del="${escapeHtml(f.sourceId)}">Remove</button>
                                </div>
                              </td>
                            </tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>`
              : `<div class="cmd-empty" style="margin-bottom:12px;">No live video feeds pinned yet. Open any HLS feed on the globe and click <strong>Watch Feed</strong>.</div>`
          }

          <div class="flat-label">Detected Video &amp; Hazard Incidents (${videoIncidents.length})</div>
          ${
            videoIncidents.length
              ? videoIncidents
                  .slice(0, 15)
                  .map(
                    (inc) => `
                      <div class="ev-card" style="margin-bottom:6px;border-left:2px solid ${inc.kind === 'motion_spike' ? 'var(--neon-cyan)' : inc.kind === 'stream_outage' ? 'var(--tone-alert)' : 'var(--tone-amber)'};">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:3px;">
                          <span class="epistemic-pill">${escapeHtml(inc.kind.replace(/_/g, ' ').toUpperCase())}</span>
                          <span class="tabular" style="font-size:11px;color:var(--text-muted);">${escapeHtml(inc.observedAt.replace('T', ' ').slice(0, 19))} UTC</span>
                        </div>
                        <div style="font-weight:500;color:var(--text-primary);font-size:12.5px;">${escapeHtml(inc.title)}</div>
                        <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${escapeHtml(inc.detail)}</div>
                      </div>`,
                  )
                  .join('')
              : `<div class="cmd-empty">No video motion spikes, contrast drops, or stream outages detected yet.</div>`
          }
        </div>
      </div>
    `;

    container.querySelector('#monitorCreateForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = container.querySelector<HTMLInputElement>('#monRuleLabel')?.value.trim() || 'Region Watch';
      const countryIso2 = container.querySelector<HTMLSelectElement>('#monRuleIso')?.value || 'ALL';
      const category = (container.querySelector<HTMLSelectElement>('#monRuleCat')?.value || 'all') as WatchRule['category'];
      const minSeverity = Number(container.querySelector<HTMLInputElement>('#monRuleMinSev')?.value || 40);
      this.rules.unshift({
        id: `watch-${Date.now()}`,
        name,
        countryIso2,
        category,
        minSeverity: Number.isFinite(minSeverity) ? minSeverity : 40,
        keyword: '',
        cadence: '15m',
        paused: false,
        createdAt: new Date().toISOString(),
        lastEvaluatedAt: null,
      });
      this.persist();
      this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);
    });

    container.querySelectorAll<HTMLElement>('[data-mon-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-mon-toggle');
        this.rules = this.rules.map((r) => (r.id === id ? { ...r, paused: !r.paused } : r));
        this.persist();
        this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mon-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-mon-del');
        this.rules = this.rules.filter((r) => r.id !== id);
        this.persist();
        this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mon-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-mon-jump'));
        const ev = summary.deduplicatedMatches[idx]?.event;
        if (ev) onInspectEvent(ev);
      });
    });

    container.querySelector('#btnSweepWatchedVideos')?.addEventListener('click', async () => {
      this.sweepingVideos = true;
      this.videoActionNote = '';
      this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);
      const res = await sweepWatchedVideoFeeds(events);
      this.sweepingVideos = false;
      this.videoActionNote = `Verified ${res.feeds.filter((f) => !f.paused).length} pinned feed(s); ${res.incidents.length} total watch incident(s) logged.`;
      this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);
    });

    container.querySelector('#btnExportVideoWatch')?.addEventListener('click', async () => {
      const jsonStr = buildVideoWatchEvidenceJson();
      try {
        await navigator.clipboard.writeText(jsonStr);
        this.videoActionNote = 'Exported Watchlist evidence JSON to clipboard.';
      } catch {
        this.videoActionNote = `Prepared Watchlist JSON (${jsonStr.length} bytes).`;
      }
      this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);
    });

    container.querySelectorAll<HTMLElement>('[data-wv-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-wv-open');
        const found = loadWatchedVideoFeeds().find((f) => f.sourceId === sid);
        if (found) onInspectWatchedFeed?.(found);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-wv-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-wv-toggle');
        const next = loadWatchedVideoFeeds().map((f) => (f.sourceId === sid ? { ...f, paused: !f.paused } : f));
        saveWatchedVideoFeeds(next);
        this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-wv-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-wv-del');
        const next = loadWatchedVideoFeeds().filter((f) => f.sourceId !== sid);
        saveWatchedVideoFeeds(next);
        this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);
      });
    });
  }
}
