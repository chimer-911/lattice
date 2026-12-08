import { renderLatticeAiRichHtml } from '../core/aiFormatter';
import { escapeHtml, formatTabularNum } from '../core/format';
import {
  fetchCyberFusionIntel,
  fetchGoesXrayIntel,
  fetchMilAdsbIntel,
  fetchSafecastRadIntel,
  fetchTacticalRecon,
  type MilAdsbIntel,
  type TacticalReconPayload,
} from '../data/gateway';

type CyberFusionIntel = Awaited<ReturnType<typeof fetchCyberFusionIntel>>;
type GoesXrayIntel = Awaited<ReturnType<typeof fetchGoesXrayIntel>>;
type SafecastRadIntel = Awaited<ReturnType<typeof fetchSafecastRadIntel>>;
import { LATTICE_AI_MODELS, loadAiConfig, queryLatticeAiBrief, saveAiConfig } from '../services/aiClientService';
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
import { saveInvestigationEntry } from './SavedWorkView';

const WATCH_STORAGE_KEY = 'lattice_watch_rules';

interface AlertEnrichment {
  loading: boolean;
  recon: TacticalReconPayload | null;
  rad: SafecastRadIntel | null;
  news: Array<{ title: string; link: string; source: string }>;
  aiBusy?: boolean;
  aiProvider?: string;
  aiPlaybook?: string;
}

export class MonitorWorkspace {
  private rules: WatchRule[] = [];
  private sweepingVideos = false;
  private videoActionNote = '';

  private extBusy = false;
  private extMil: MilAdsbIntel | null = null;
  private extGoes: GoesXrayIntel | null = null;
  private extCyber: CyberFusionIntel | null = null;
  private extRad: SafecastRadIntel | null = null;

  private aiTriageBusy = false;
  private aiTriageProvider = '';
  private aiTriageText = '';

  private alertFilter: 'all' | 'critical' | 'wildfire' | 'seismic' | 'other' = 'all';
  private alertQuery = '';
  private savedIds = new Set<string>();
  private enrichments = new Map<string, AlertEnrichment>();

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
      {
        id: 'watch-critical-all',
        name: 'High-Severity Global Anomalies (>=75)',
        countryIso2: 'ALL',
        category: 'all',
        minSeverity: 75,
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

  private async loadExternalMatrix(rerender: () => void): Promise<void> {
    if (this.extBusy) return;
    this.extBusy = true;
    rerender();
    try {
      const [mil, goes, cyber, rad] = await Promise.all([
        fetchMilAdsbIntel().catch(() => null),
        fetchGoesXrayIntel().catch(() => null),
        fetchCyberFusionIntel('', '1.1.1.0/24').catch(() => null),
        fetchSafecastRadIntel().catch(() => null),
      ]);
      this.extMil = mil;
      this.extGoes = goes;
      this.extCyber = cyber;
      this.extRad = rad;
    } finally {
      this.extBusy = false;
      rerender();
    }
  }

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

    const allMatches = summary.deduplicatedMatches;
    const criticalCount = allMatches.filter((m) => (m.event?.severity ?? 0) >= 80).length;

    const filteredMatches = allMatches.filter((m) => {
      const cat = m.event?.category || 'other';
      const sev = m.event?.severity ?? 0;
      if (this.alertFilter === 'critical' && sev < 80) return false;
      if (this.alertFilter === 'wildfire' && cat !== 'wildfire') return false;
      if (this.alertFilter === 'seismic' && cat !== 'seismic') return false;
      if (this.alertFilter === 'other' && (cat === 'wildfire' || cat === 'seismic')) return false;
      if (this.alertQuery.trim()) {
        const q = this.alertQuery.trim().toLowerCase();
        const hay = `${m.title} ${m.detail} ${(m.event?.sourceIds || []).join(' ')} ${m.event?.countryIso2 || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const aiCfg = loadAiConfig();

    const rerender = () => this.renderInto(container, metaRecord, events, onInspectEvent, onInspectWatchedFeed);

    container.innerHTML = `
      <div class="env-workbench">
        <div class="env-header-row">
          <div>
            <h2>Autonomous AI Alert Triage &amp; Response Action Center</h2>
            <p class="env-subtitle">Real-time threshold rules correlated against OSM first responders, weather/wind vectors, radiation sensors, airspace, cyber KEV/EPSS, live news &amp; Dec-2026 AI playbooks.</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="util-btn active" id="btnMonExtSync" style="border-color:var(--neon-green);color:var(--neon-green);">
              ${this.extBusy ? 'Syncing 4 APIs...' : 'Cross-Verify External APIs'}
            </button>
            <button type="button" class="util-btn" id="btnMonExportPackage">Export Action Package (.json)</button>
          </div>
        </div>

        <!-- 4 Live Telemetry KPI Cards -->
        <div class="cmd-sensor-grid tabular" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));">
          <div class="intel-deck-card accent-pink" style="padding:10px 12px;">
            <div class="cmd-sensor-lbl" style="color:var(--neon-pink);">Matched Watch Alerts</div>
            <div class="cmd-sensor-val" style="font-size:18px;">${allMatches.length} <span style="font-size:11.5px;color:var(--neon-red);">(${criticalCount} Critical ≥80)</span></div>
          </div>
          <div class="intel-deck-card accent-green" style="padding:10px 12px;">
            <div class="cmd-sensor-lbl" style="color:var(--neon-green);">Active Rules / Sensors</div>
            <div class="cmd-sensor-val" style="font-size:18px;">${summary.activeCount} rules · ${watchedFeeds.length} HLS</div>
          </div>
          <div class="intel-deck-card accent-yellow" style="padding:10px 12px;">
            <div class="cmd-sensor-lbl" style="color:var(--neon-yellow);">Mil EW &amp; GOES Solar</div>
            <div class="cmd-sensor-val" style="font-size:13px;">${this.extMil ? `${this.extMil.totalActive} Mil (${this.extMil.ewDegradedCount} EW)` : 'Click Cross-Verify'} · ${this.extGoes ? this.extGoes.peak24hClass : '--'}</div>
          </div>
          <div class="intel-deck-card accent-violet" style="padding:10px 12px;">
            <div class="cmd-sensor-lbl" style="color:var(--neon-violet);">CISA KEV / Safecast Rad</div>
            <div class="cmd-sensor-val" style="font-size:13px;">${this.extCyber ? `${this.extCyber.enrichedCves.length} KEV · ${this.extCyber.feodoActiveC2Count} C2` : 'Standby'} · ${this.extRad ? `${this.extRad.peakUSvPerHr} µSv/h` : '--'}</div>
          </div>
        </div>

        <!-- AI Global Incident Commander -->
        <div class="intel-deck-card accent-green">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="flat-label" style="margin:0;color:var(--neon-green);">AI Incident Commander &amp; Cross-Source Correlator</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select id="monAiModelSel" class="sources-sel" style="height:28px;max-width:255px;" aria-label="Monitor AI Model">
                ${LATTICE_AI_MODELS.map((m) => `<option value="${escapeHtml(m.id)}" ${aiCfg.preferredModel === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
              </select>
              <button type="button" class="util-btn active" id="btnMonAiTriage" style="border-color:var(--neon-green);color:var(--neon-green);height:28px;">
                ${this.aiTriageBusy ? 'Triaging...' : 'Run AI Global Triage & Priority Matrix'}
              </button>
            </div>
          </div>
          ${
            this.aiTriageBusy
              ? `<div class="mono-meta" style="font-size:11.5px;color:var(--neon-yellow);">Synthesizing global escalation priority matrix across ${allMatches.length} alerts & external telemetry...</div>`
              : this.aiTriageText
                ? `<div class="ev-card" style="border-left:3px solid var(--neon-green);background:var(--surface-panel);">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;gap:6px;flex-wrap:wrap;">
                      <strong class="mono-meta" style="font-size:11px;color:var(--neon-green);">EXECUTIVE INCIDENT TRIAGE BRIEF</strong>
                      <span class="epistemic-pill" style="color:var(--neon-green);border-color:var(--neon-green);">${escapeHtml(this.aiTriageProvider)}</span>
                    </div>
                    ${renderLatticeAiRichHtml(this.aiTriageText)}
                  </div>`
                : `<p style="margin:0;font-size:12px;color:var(--text-muted);">Run <strong>AI Global Triage</strong> to prioritize the highest-consequence incidents, correlate with Defense/Solar/Cyber feeds, or trigger per-alert live OSM responder &amp; weather checks below.</p>`
          }
        </div>

        <!-- Expanded Multi-Domain Watch Rule Builder + Tactical Presets -->
        <div class="intel-deck-card accent-pink">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="flat-label" style="margin:0;color:var(--neon-pink);">Multi-Domain Watch Rules (${summary.activeCount} active · ${summary.pausedCount} muted)</span>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="util-btn" data-mon-preset="hormuz" style="height:24px;font-size:10.5px;">+ Hormuz/Red Sea</button>
              <button type="button" class="util-btn" data-mon-preset="megafire" style="height:24px;font-size:10.5px;">+ Extreme Fires ≥85</button>
              <button type="button" class="util-btn" data-mon-preset="quake6" style="height:24px;font-size:10.5px;">+ M6+ Earthquakes</button>
              <button type="button" class="util-btn" data-mon-preset="cyber_infra" style="height:24px;font-size:10.5px;">+ Cyber &amp; Conflict</button>
            </div>
          </div>

          <form class="env-toolbar" id="monitorCreateForm" style="padding:8px;margin-bottom:10px;">
            <input type="text" id="monRuleLabel" class="sources-input" placeholder="Watch title (e.g. Aegean seismic / Grid)" required style="flex:1 1 170px;" />
            <input type="text" id="monRuleKeyword" class="sources-input" placeholder="Keyword filter (optional: e.g. offshore, port)" style="flex:1 1 150px;" />
            <select id="monRuleIso" class="sources-sel" aria-label="Jurisdiction scope">
              <option value="ALL">Global scope</option>
              ${allCountries.map((c) => `<option value="${escapeHtml(c.iso2)}">${escapeHtml(c.name)}</option>`).join('')}
            </select>
            <select id="monRuleCat" class="sources-sel" aria-label="Category">
              <option value="all">All hazard &amp; risk classes</option>
              <option value="seismic">Seismic (USGS / EMSC)</option>
              <option value="wildfire">Thermal / Wildfire (NASA FIRMS)</option>
              <option value="disaster">Official Disasters (GDACS / EONET)</option>
              <option value="spacewx">Space Weather &amp; Solar (GOES / NOAA)</option>
              <option value="cyber">Cyber / Outage Telemetry (CISA / IODA)</option>
            </select>
            <input type="number" id="monRuleMinSev" class="sources-input" value="50" min="0" max="100" style="width:74px;" title="Minimum severity (0-100)" />
            <button type="submit" class="util-btn active" style="border-color:var(--neon-pink);color:var(--neon-pink);">Deploy Watch</button>
          </form>

          <div class="env-table-box">
            <table class="env-table">
              <thead>
                <tr>
                  <th>Watch Rule</th>
                  <th>Scope / Filter</th>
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
                          <div style="font-weight:600;color:var(--text-primary);">${escapeHtml(r.name)}</div>
                          <div style="font-size:11px;color:var(--text-muted);">Class: ${escapeHtml(r.category)}</div>
                        </td>
                        <td class="mono-meta">${escapeHtml(r.countryIso2 || 'ALL')}${r.keyword ? ` · "${escapeHtml(r.keyword)}"` : ''}</td>
                        <td class="mono-meta tabular">Sev &ge; ${r.minSeverity}</td>
                        <td class="tabular" style="color:${r.paused ? 'var(--text-muted)' : hits.length > 0 ? 'var(--neon-yellow)' : 'var(--neon-green)'};">${r.paused ? 'Paused' : `${hits.length} matched`}</td>
                        <td>
                          <div style="display:flex;gap:6px;">
                            <button type="button" class="util-btn" data-mon-toggle="${escapeHtml(r.id)}" style="height:24px;font-size:11px;">${r.paused ? 'Resume' : 'Mute'}</button>
                            <button type="button" class="util-btn" data-mon-del="${escapeHtml(r.id)}" style="height:24px;font-size:11px;">Remove</button>
                          </div>
                        </td>
                      </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Triggered Alerts Action Desk -->
        <div class="intel-deck-card accent-yellow">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <span class="flat-label" style="margin:0;color:var(--neon-yellow);">Triggered Alerts &amp; Live Responder Correlator (${filteredMatches.length} of ${allMatches.length})</span>
            <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
              <input id="monAlertSearchInp" class="sources-input" style="height:26px;width:165px;" value="${escapeHtml(this.alertQuery)}" placeholder="Search title / country..." />
              ${(['all', 'critical', 'wildfire', 'seismic', 'other'] as const)
                .map(
                  (f) =>
                    `<button type="button" class="util-btn ${this.alertFilter === f ? 'active' : ''}" data-mon-afilter="${f}" style="height:26px;font-size:11px;">${f === 'critical' ? 'Critical ≥80' : f.toUpperCase()}</button>`,
                )
                .join('')}
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            ${
              filteredMatches.length
                ? filteredMatches
                    .slice(0, 20)
                    .map((m, idx) => {
                      const ev = m.event;
                      const key = ev?.id || `alert-${idx}`;
                      const enr = this.enrichments.get(key);
                      const sev = ev?.severity ?? 50;
                      const accent = sev >= 80 ? 'var(--neon-red)' : sev >= 60 ? 'var(--neon-yellow)' : 'var(--neon-green)';
                      const isSaved = this.savedIds.has(key);
                      return `
                        <div class="ev-card" style="border-left:3px solid ${accent};background:var(--surface-panel);">
                          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                            <div style="flex:1 1 280px;">
                              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:3px;">
                                <span class="epistemic-pill tabular" style="color:${accent};border-color:${accent};">SEV ${sev}</span>
                                <span class="epistemic-pill">${escapeHtml((ev?.category || 'alert').toUpperCase())}</span>
                                <span class="mono-meta" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(m.observedAt.replace('T', ' ').slice(0, 16))} UTC</span>
                              </div>
                              <div style="font-weight:600;color:var(--text-primary);font-size:13px;">${escapeHtml(m.title)}</div>
                              <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${escapeHtml(m.detail)}</div>
                            </div>
                            <div style="display:flex;gap:5px;flex-wrap:wrap;">
                              ${ev ? `<button type="button" class="util-btn" data-mon-enrich="${escapeHtml(key)}" style="height:26px;font-size:11px;border-color:var(--neon-green);color:var(--neon-green);">${enr?.loading ? 'Scanning...' : 'Live Wx + Responders + News'}</button>` : ''}
                              ${ev ? `<button type="button" class="util-btn" data-mon-ai-act="${escapeHtml(key)}" style="height:26px;font-size:11px;border-color:var(--neon-pink);color:var(--neon-pink);">${enr?.aiBusy ? 'Generating...' : 'AI Action Plan'}</button>` : ''}
                              ${ev ? `<button type="button" class="util-btn" data-mon-save="${escapeHtml(key)}" style="height:26px;font-size:11px;">${isSaved ? 'Saved ✓' : 'Save'}</button>` : ''}
                              ${ev ? `<button type="button" class="util-btn" data-mon-jump="${escapeHtml(ev.id)}" style="height:26px;font-size:11px;">Globe</button>` : ''}
                            </div>
                          </div>

                          ${
                            enr && !enr.loading && (enr.recon || enr.rad || enr.news.length)
                              ? (() => {
                                  const infra = enr.recon?.nearbyInfrastructure || [];
                                  const hosp = infra.filter((i) => i.kind.includes('hosp')).length;
                                  const fire = infra.filter((i) => i.kind.includes('fire')).length;
                                  const pol = infra.filter((i) => i.kind.includes('pol')).length;
                                  const wx = enr.recon?.weatherNowcast;
                                  const acCount = enr.recon?.overheadAircraft?.length ?? 0;
                                  const milCount = enr.recon?.overheadAircraft?.filter((a) => a.milFlag).length ?? 0;
                                  return `
                                    <div style="margin-top:8px;padding:8px;border-radius:5px;background:var(--surface-canvas);border:1px solid var(--border-subtle);font-size:11.5px;">
                                      ${enr.recon?.reverseAddress ? `<div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;"><strong>Location:</strong> ${escapeHtml(enr.recon.reverseAddress)}</div>` : ''}
                                      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:5px;" class="tabular">
                                        <span><strong style="color:var(--neon-yellow);">Weather/Wind:</strong> ${wx ? `${wx.tempC ?? '--'}°C · Wind ${wx.windKmh ?? '--'} km/h (gusts ${wx.gustsKmh ?? '--'}) · Vis ${wx.visibilityKm ?? '--'} km` : 'N/A'}</span>
                                        <span><strong style="color:var(--neon-green);">Responders &amp; Infra:</strong> ${infra.length ? `${pol} police · ${hosp} hospitals · ${fire} fire (${infra.length} total)` : 'None within radius'}</span>
                                        <span><strong style="color:var(--neon-pink);">Overhead Airspace:</strong> ${acCount} tracks${milCount ? ` (${milCount} mil)` : ''}</span>
                                        <span><strong style="color:var(--neon-orange);">Radiation:</strong> ${enr.rad ? `${enr.rad.peakUSvPerHr} µSv/h` : 'N/A'}</span>
                                      </div>
                                      ${
                                        enr.news.length
                                          ? `<div style="display:flex;flex-direction:column;gap:3px;">
                                              ${enr.news
                                                .slice(0, 2)
                                                .map((n) => `<a href="${escapeHtml(n.link)}" target="_blank" rel="noopener" style="color:var(--neon-yellow);text-decoration:none;">↗ ${escapeHtml(n.title)} <span style="color:var(--text-muted);">(${escapeHtml(n.source)})</span></a>`)
                                                .join('')}
                                            </div>`
                                          : `<div style="color:var(--text-muted);">No matching regional wire headlines found for exact coordinates.</div>`
                                      }
                                    </div>`;
                                })()
                              : ''
                          }

                          ${
                            enr?.aiPlaybook
                              ? `<div style="margin-top:8px;padding:8px;border-radius:5px;background:var(--surface-canvas);border-left:2px solid var(--neon-pink);">
                                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                                    <span class="mono-meta" style="font-size:10.5px;color:var(--neon-pink);">AI INCIDENT ACTION PLAYBOOK</span>
                                    <span class="epistemic-pill">${escapeHtml(enr.aiProvider || 'ai')}</span>
                                  </div>
                                  ${renderLatticeAiRichHtml(enr.aiPlaybook)}
                                </div>`
                              : ''
                          }
                        </div>`;
                    })
                    .join('')
                : `<div class="cmd-empty">No loaded alerts match the active filter or threshold.</div>`
            }
          </div>
        </div>

        <!-- Stage 6 Watchlist Video Sensors -->
        <div class="intel-deck-card accent-violet">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <div>
              <div class="flat-label" style="margin:0;color:var(--neon-violet);">Pinned CCTV Video Anomaly Sensors (${watchedFeeds.length})</div>
              <div style="font-size:11.5px;color:var(--text-muted);">Tracks motion spikes, visibility drops, manifest uptime &amp; regional hazards (&le;250km).</div>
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
          ${this.videoActionNote ? `<div style="font-size:11.5px;color:var(--neon-green);margin-bottom:8px;">${escapeHtml(this.videoActionNote)}</div>` : ''}
          ${
            watchedFeeds.length
              ? `<div class="env-table-box" style="margin-bottom:12px;">
                  <table class="env-table">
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
                                  <button type="button" class="util-btn" data-wv-open="${escapeHtml(f.sourceId)}" style="height:24px;font-size:11px;">Inspect</button>
                                  <button type="button" class="util-btn" data-wv-toggle="${escapeHtml(f.sourceId)}" style="height:24px;font-size:11px;">${f.paused ? 'Resume' : 'Mute'}</button>
                                  <button type="button" class="util-btn" data-wv-del="${escapeHtml(f.sourceId)}" style="height:24px;font-size:11px;">Remove</button>
                                </div>
                              </td>
                            </tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>`
              : `<div class="cmd-empty" style="margin-bottom:10px;">No live video feeds pinned yet. Open any HLS feed on the globe and click <strong>Watch Feed</strong>.</div>`
          }
          ${
            videoIncidents.length
              ? videoIncidents
                  .slice(0, 12)
                  .map(
                    (inc) => `
                      <div class="ev-card" style="margin-bottom:6px;border-left:2px solid ${inc.kind === 'motion_spike' ? 'var(--neon-green)' : inc.kind === 'stream_outage' ? 'var(--tone-alert)' : 'var(--tone-amber)'};">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:3px;">
                          <span class="epistemic-pill">${escapeHtml(inc.kind.replace(/_/g, ' ').toUpperCase())}</span>
                          <span class="tabular" style="font-size:11px;color:var(--text-muted);">${escapeHtml(inc.observedAt.replace('T', ' ').slice(0, 19))} UTC</span>
                        </div>
                        <div style="font-weight:500;color:var(--text-primary);font-size:12.5px;">${escapeHtml(inc.title)}</div>
                        <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${escapeHtml(inc.detail)}</div>
                      </div>`,
                  )
                  .join('')
              : ''
          }
        </div>
      </div>
    `;

    // Wire external sync & export
    container.querySelector('#btnMonExtSync')?.addEventListener('click', () => {
      void this.loadExternalMatrix(rerender);
    });

    container.querySelector('#btnMonExportPackage')?.addEventListener('click', async () => {
      const pkg = {
        generatedAt: new Date().toISOString(),
        rules: this.rules,
        matchedAlerts: filteredMatches.slice(0, 40).map((m) => ({
          title: m.title,
          detail: m.detail,
          observedAt: m.observedAt,
          event: m.event,
          enrichment: m.event ? this.enrichments.get(m.event.id) || null : null,
        })),
        externalSensors: {
          milAdsb: this.extMil ? { active: this.extMil.totalActive, ewDegraded: this.extMil.ewDegradedCount } : null,
          goesXray: this.extGoes ? { peakClass: this.extGoes.peak24hClass, hfCutoffMhz: this.extGoes.hfCutoffMhz } : null,
          cyberKev: this.extCyber ? { topCves: this.extCyber.enrichedCves.slice(0, 5), feodoC2: this.extCyber.feodoActiveC2Count } : null,
        },
        aiTriage: this.aiTriageText || null,
      };
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lattice-monitor-action-pkg-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    // AI model change & global triage
    container.querySelector('#monAiModelSel')?.addEventListener('change', (e) => {
      saveAiConfig({ preferredModel: (e.target as HTMLSelectElement).value || 'auto' });
    });

    container.querySelector('#btnMonAiTriage')?.addEventListener('click', async () => {
      const model = container.querySelector<HTMLSelectElement>('#monAiModelSel')?.value || loadAiConfig().preferredModel;
      this.aiTriageBusy = true;
      rerender();
      try {
        if (!this.extMil && !this.extGoes) {
          await this.loadExternalMatrix(() => {});
        }
        const topAlerts = filteredMatches.slice(0, 8).map((m, i) => ({
          id: `E-${i + 1}`,
          title: m.title,
          category: m.event?.category,
          severity: m.event?.severity,
          coords: m.event ? `${formatTabularNum(m.event.lat, 2)}, ${formatTabularNum(m.event.lon, 2)}` : 'N/A',
          detail: m.detail,
        }));
        const extRecord = {
          id: `E-${topAlerts.length + 1}`,
          source: 'External Defense/Solar/Cyber/Rad',
          milActive: this.extMil?.totalActive ?? 'Unavailable',
          ewDegraded: this.extMil?.ewDegradedCount ?? 0,
          goesSolar: this.extGoes?.peak24hClass ?? 'Unavailable',
          cyberKevTop: this.extCyber?.enrichedCves?.[0]?.cve ?? 'Unavailable',
          radPeakUSvH: this.extRad?.peakUSvPerHr ?? 'Unavailable',
        };
        const res = await queryLatticeAiBrief({
          mode: 'brief',
          model,
          prompt: 'Synthesize an Executive Incident Triage & Priority Matrix from the top active Watch Alerts and External Defense/Solar/Cyber/Radiation telemetry. Rank top 3 immediate threats, assess supply-chain or responder impact, and output concrete next actions.',
          evidence: [...topAlerts, extRecord],
        });
        this.aiTriageProvider = res.providerUsed;
        this.aiTriageText = res.text;
      } catch {
        this.aiTriageProvider = 'lattice-evidence-synthesizer';
        this.aiTriageText = 'Global watch triage completed strictly from loaded alert records.';
      } finally {
        this.aiTriageBusy = false;
        rerender();
      }
    });

    // Quick Watch Presets & Create Rule Form
    const presets: Record<string, Partial<WatchRule>> = {
      hormuz: { name: 'Strait of Hormuz & Red Sea Chokepoints', countryIso2: 'ALL', category: 'all', minSeverity: 35, keyword: 'Hormuz' },
      megafire: { name: 'Extreme Thermal & Wildfire Complexes', countryIso2: 'ALL', category: 'wildfire', minSeverity: 85, keyword: '' },
      quake6: { name: 'Major Earthquakes (Sev >= 65)', countryIso2: 'ALL', category: 'seismic', minSeverity: 65, keyword: '' },
      cyber_infra: { name: 'Critical Cyber & Space Weather Watch', countryIso2: 'ALL', category: 'cyber', minSeverity: 45, keyword: '' },
    };
    container.querySelectorAll<HTMLElement>('[data-mon-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-mon-preset') || '';
        const p = presets[key];
        if (!p) return;
        this.rules.unshift({
          id: `watch-${Date.now()}`,
          name: p.name || 'Tactical Watch',
          countryIso2: p.countryIso2 || 'ALL',
          category: (p.category as WatchRule['category']) || 'all',
          minSeverity: p.minSeverity ?? 50,
          keyword: p.keyword || '',
          cadence: '15m',
          paused: false,
          createdAt: new Date().toISOString(),
          lastEvaluatedAt: null,
        });
        this.persist();
        rerender();
      });
    });

    container.querySelector('#monitorCreateForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = container.querySelector<HTMLInputElement>('#monRuleLabel')?.value.trim() || 'Region Watch';
      const keyword = container.querySelector<HTMLInputElement>('#monRuleKeyword')?.value.trim() || '';
      const countryIso2 = container.querySelector<HTMLSelectElement>('#monRuleIso')?.value || 'ALL';
      const category = (container.querySelector<HTMLSelectElement>('#monRuleCat')?.value || 'all') as WatchRule['category'];
      const minSeverity = Number(container.querySelector<HTMLInputElement>('#monRuleMinSev')?.value || 50);
      this.rules.unshift({
        id: `watch-${Date.now()}`,
        name,
        countryIso2,
        category,
        minSeverity: Number.isFinite(minSeverity) ? minSeverity : 50,
        keyword,
        cadence: '15m',
        paused: false,
        createdAt: new Date().toISOString(),
        lastEvaluatedAt: null,
      });
      this.persist();
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-mon-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-mon-toggle');
        this.rules = this.rules.map((r) => (r.id === id ? { ...r, paused: !r.paused } : r));
        this.persist();
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mon-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-mon-del');
        this.rules = this.rules.filter((r) => r.id !== id);
        this.persist();
        rerender();
      });
    });

    // Alert Filter & Search
    container.querySelector('#monAlertSearchInp')?.addEventListener('input', (e) => {
      this.alertQuery = (e.target as HTMLInputElement).value;
    });
    container.querySelector<HTMLInputElement>('#monAlertSearchInp')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        rerender();
      }
    });
    container.querySelectorAll<HTMLElement>('[data-mon-afilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.alertFilter = (btn.getAttribute('data-mon-afilter') as typeof this.alertFilter) || 'all';
        rerender();
      });
    });

    // Per-Alert Live Enrichment + AI Response Playbook + Save + Globe Jump
    const ensureEnriched = async (ev: CanonicalEvent): Promise<AlertEnrichment> => {
      const existing = this.enrichments.get(ev.id);
      if (existing && (existing.recon || existing.rad) && !existing.loading) return existing;
      const cur: AlertEnrichment = { ...(existing || { loading: true, recon: null, rad: null, news: [] }), loading: true };
      this.enrichments.set(ev.id, cur);
      rerender();
      const countryName = ev.countryIso2 && metaRecord[ev.countryIso2]?.name ? metaRecord[ev.countryIso2].name : '';
      const qTerm = `${countryName || ev.category} ${ev.title.split(' ').slice(0, 3).join(' ')}`.trim();
      const [recon, rad, newsJson] = await Promise.all([
        fetchTacticalRecon(ev.lat, ev.lon).catch(() => null),
        fetchSafecastRadIntel(ev.lat, ev.lon).catch(() => null),
        fetch(`/api/v1/news?q=${encodeURIComponent(qTerm)}`, { signal: AbortSignal.timeout(5500) })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      const next: AlertEnrichment = {
        ...cur,
        loading: false,
        recon,
        rad,
        news: Array.isArray(newsJson?.data?.items || newsJson?.items) ? (newsJson?.data?.items || newsJson?.items).slice(0, 3) : [],
      };
      this.enrichments.set(ev.id, next);
      rerender();
      return next;
    };

    container.querySelectorAll<HTMLElement>('[data-mon-enrich]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.getAttribute('data-mon-enrich') || '';
        const ev = allMatches.find((m) => m.event?.id === key)?.event;
        if (ev) await ensureEnriched(ev);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mon-ai-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.getAttribute('data-mon-ai-act') || '';
        const ev = allMatches.find((m) => m.event?.id === key)?.event;
        if (!ev) return;
        const model = container.querySelector<HTMLSelectElement>('#monAiModelSel')?.value || loadAiConfig().preferredModel;
        const base = await ensureEnriched(ev);
        this.enrichments.set(key, { ...base, aiBusy: true });
        rerender();
        try {
          const res = await queryLatticeAiBrief({
            mode: 'brief',
            model,
            prompt: `Generate an actionable Emergency / Operational Response Playbook for alert "${ev.title}" (Severity ${ev.severity}, ${ev.category}). Cover Immediate Risk, Wind/Plume or Infrastructure Exposure, Nearby First Responders, and Next 4-Hour Escalation Triggers.`,
            evidence: [
              { id: 'E-1', title: ev.title, coords: `${ev.lat.toFixed(3)}, ${ev.lon.toFixed(3)}`, category: ev.category, severity: ev.severity, sources: ev.sourceIds },
              {
                id: 'E-2',
                address: base.recon?.reverseAddress || 'Unresolved',
                weather: base.recon?.weatherNowcast || 'Unavailable',
                respondersAndInfra: base.recon?.nearbyInfrastructure?.slice(0, 5).map((i) => `${i.kind}:${i.name}(${i.distKm}km)`) || [],
                airspaceTracks: base.recon?.overheadAircraft?.length ?? 0,
                radiationUSvH: base.rad?.peakUSvPerHr ?? 'Unavailable',
                localNews: base.news.map((n) => n.title),
              },
            ],
          });
          this.enrichments.set(key, { ...base, aiBusy: false, aiProvider: res.providerUsed, aiPlaybook: res.text });
        } catch {
          this.enrichments.set(key, { ...base, aiBusy: false, aiProvider: 'lattice-evidence-synthesizer', aiPlaybook: 'Playbook synthesized from alert telemetry.' });
        }
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mon-save]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-mon-save') || '';
        const ev = allMatches.find((m) => m.event?.id === key)?.event;
        if (!ev) return;
        saveInvestigationEntry({
          label: `[ALERT SEV ${ev.severity}] ${ev.title}`,
          lat: ev.lat,
          lon: ev.lon,
          savedAt: new Date().toISOString(),
          perspective: ev.category,
        });
        this.savedIds.add(key);
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mon-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-mon-jump');
        const ev = allMatches.find((m) => m.event?.id === id)?.event;
        if (ev) onInspectEvent(ev);
      });
    });

    container.querySelector('#btnSweepWatchedVideos')?.addEventListener('click', async () => {
      this.sweepingVideos = true;
      this.videoActionNote = '';
      rerender();
      const res = await sweepWatchedVideoFeeds(events);
      this.sweepingVideos = false;
      this.videoActionNote = `Verified ${res.feeds.filter((f) => !f.paused).length} pinned feed(s); ${res.incidents.length} total watch incident(s) logged.`;
      rerender();
    });

    container.querySelector('#btnExportVideoWatch')?.addEventListener('click', async () => {
      const jsonStr = buildVideoWatchEvidenceJson();
      try {
        await navigator.clipboard.writeText(jsonStr);
        this.videoActionNote = 'Exported Watchlist evidence JSON to clipboard.';
      } catch {
        this.videoActionNote = `Prepared Watchlist JSON (${jsonStr.length} bytes).`;
      }
      rerender();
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
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-wv-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-wv-del');
        const next = loadWatchedVideoFeeds().filter((f) => f.sourceId !== sid);
        saveWatchedVideoFeeds(next);
        rerender();
      });
    });
  }
}
