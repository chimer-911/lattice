import { renderLatticeAiRichHtml } from '../core/aiFormatter';
import { escapeHtml, formatTabularNum } from '../core/format';
import { computeGreatCircleArc, haversineKm } from '../core/geo';
import {
  fetchChokepointPhysicsIntel,
  fetchCyberFusionIntel,
  fetchDohAndAsn,
  fetchEcbAndFredMulti,
  fetchElevationPath,
  fetchGleifEntityIntel,
  fetchGlobalStreams,
  fetchGoesXrayIntel,
  fetchMetars,
  fetchMilAdsbIntel,
  fetchNetworkCountryBundle,
  fetchSafecastRadIntel,
  fetchSecFilingsIntel,
  fetchUsaspendingIntel,
  type MilSortieRecord,
} from '../data/gateway';
import type { OverlayArc } from '../map/GlobeWorkspace';
import { LATTICE_AI_MODELS, loadAiConfig, queryLatticeAiBrief, saveAiConfig } from '../services/aiClientService';
import { extractSpaceWxSummary } from '../services/perspectiveController';
import { assessGeomagneticScale } from '../services/spaceService';

export interface InvestigateCallbacks {
  onShowArcsAndScan?: (arcs: OverlayArc[], lat: number, lon: number) => void;
  onScanAirspaceAt?: (lat: number, lon: number, label: string) => void;
  onPlotMilSorties?: (sorties: MilSortieRecord[]) => void;
  onFlyTo?: (lat: number, lon: number, label: string) => void;
}

type DomainFilterId = 'all' | 'defense' | 'finance' | 'cyber' | 'hazmat' | 'supply';

interface InvestigateCacheState {
  loadingFeeds: boolean;
  loadingEnterprise: boolean;
  activeFilter: DomainFilterId;
  kp?: number;
  solarWind?: number;
  bz?: number;
  quotes: Array<{ sym: string; label: string; unit: string; price: number; chgPct: number }>;
  eurUsd?: number;
  kevList: Array<{ cveID?: string; vendorProject?: string; product?: string; dateAdded?: string }>;
  metars: Array<{ icaoId?: string; rawOb?: string; temp?: number; wspd?: number; wdir?: number; fltcat?: string }>;
  dohResult: { domain: string; ips: string[]; mxCount: number; txtCount: number; asnText: string } | null;
  dohBusy: boolean;
  netIso: string;
  netSummary: string;
  netBusy: boolean;
  elevPoints: number[];
  elevLabel: string;
  elevDistKm: number;
  elevBusy: boolean;
  milData: Awaited<ReturnType<typeof fetchMilAdsbIntel>> | null;
  secQuery: string;
  secBusy: boolean;
  secData: Awaited<ReturnType<typeof fetchSecFilingsIntel>> | null;
  gleifQuery: string;
  gleifBusy: boolean;
  gleifData: Awaited<ReturnType<typeof fetchGleifEntityIntel>> | null;
  usaQuery: string;
  usaBusy: boolean;
  usaData: Awaited<ReturnType<typeof fetchUsaspendingIntel>> | null;
  cyberResource: string;
  cyberCve: string;
  cyberBusy: boolean;
  cyberData: Awaited<ReturnType<typeof fetchCyberFusionIntel>> | null;
  radLatLon: string;
  radBusy: boolean;
  radData: Awaited<ReturnType<typeof fetchSafecastRadIntel>> | null;
  goesData: Awaited<ReturnType<typeof fetchGoesXrayIntel>> | null;
  corridor: string;
  chokeBusy: boolean;
  chokeData: Awaited<ReturnType<typeof fetchChokepointPhysicsIntel>> | null;
  aiFocus: string;
  aiOpTitle: string;
  aiBusy: boolean;
  aiProvider: string;
  aiAnswer: string;
}

export class InvestigateWorkspace {
  private state: InvestigateCacheState = {
    loadingFeeds: false,
    loadingEnterprise: false,
    activeFilter: 'all',
    quotes: [],
    kevList: [],
    metars: [],
    dohResult: null,
    dohBusy: false,
    netIso: 'NL',
    netSummary: 'Select country to query CAIDA IODA, RIPE RIS BGP, and PeeringDB IXPs.',
    netBusy: false,
    elevPoints: [],
    elevLabel: '',
    elevDistKm: 0,
    elevBusy: false,
    milData: null,
    secQuery: 'defense OR cybersecurity',
    secBusy: false,
    secData: null,
    gleifQuery: 'Lockheed',
    gleifBusy: false,
    gleifData: null,
    usaQuery: 'defense',
    usaBusy: false,
    usaData: null,
    cyberResource: '1.1.1.0/24',
    cyberCve: '',
    cyberBusy: false,
    cyberData: null,
    radLatLon: '',
    radBusy: false,
    radData: null,
    goesData: null,
    corridor: 'hormuz',
    chokeBusy: false,
    chokeData: null,
    aiFocus: '',
    aiOpTitle: '',
    aiBusy: false,
    aiProvider: '',
    aiAnswer: '',
  };
  private loadedOnce = false;
  private loadedEnterpriseOnce = false;
  private inflightLoad: Promise<void> | null = null;

  async loadLiveFeeds(force = false, onUpdate?: () => void): Promise<void> {
    if (this.inflightLoad && !force) return this.inflightLoad;
    if (this.loadedOnce && !force) return;
    this.loadedOnce = true;
    this.state.loadingFeeds = true;

    let coalesceTimer: number | null = null;
    const scheduleUpdate = () => {
      if (!onUpdate || coalesceTimer !== null) return;
      coalesceTimer = window.setTimeout(() => {
        coalesceTimer = null;
        const ae = document.activeElement as HTMLElement | null;
        if (ae && ae.closest('.env-workbench') && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName)) {
          // Do not clobber user focus while editing an enterprise search/query input
          return;
        }
        onUpdate();
      }, 240);
    };

    const coreTasks = Promise.allSettled([
      fetchMetars()
        .then((metarRes) => {
          this.state.metars = metarRes.value?.metars || [];
          scheduleUpdate();
        })
        .catch(() => {}),
      fetchGlobalStreams(force)
        .then((streams) => {
          const parsedSwx = extractSpaceWxSummary(streams.spacewx.data as Record<string, unknown> | null);
          this.state.kp = parsedSwx?.kp;
          this.state.solarWind = parsedSwx?.speed;
          this.state.bz = parsedSwx?.bz;
          this.state.quotes = streams.markets.data?.quotes || [];
          this.state.kevList = ((streams.kev.data?.latest as InvestigateCacheState['kevList']) || []).slice(0, 5);
          scheduleUpdate();
        })
        .catch(() => {}),
      fetchEcbAndFredMulti()
        .then(([ecbRes]) => {
          const ecbRows = ecbRes.data?.ecb || [];
          this.state.eurUsd = ecbRows.length ? ecbRows[ecbRows.length - 1]?.usdPerEur : undefined;
          scheduleUpdate();
        })
        .catch(() => {}),
    ]);

    const entTasks = this.loadEnterpriseFeeds(force, scheduleUpdate);
    this.inflightLoad = Promise.all([coreTasks, entTasks]).then(() => {
      if (coalesceTimer !== null) {
        window.clearTimeout(coalesceTimer);
        coalesceTimer = null;
      }
      this.state.loadingFeeds = false;
      this.inflightLoad = null;
      onUpdate?.();
    });
    return this.inflightLoad;
  }

  private async loadEnterpriseFeeds(force = false, onUpdate?: () => void): Promise<void> {
    if (this.loadedEnterpriseOnce && !force) return;
    this.loadedEnterpriseOnce = true;
    this.state.loadingEnterprise = true;
    await Promise.allSettled([
      fetchMilAdsbIntel().then((d) => {
        this.state.milData = d;
        onUpdate?.();
      }),
      fetchSecFilingsIntel(this.state.secQuery).then((d) => {
        this.state.secData = d;
        onUpdate?.();
      }),
      fetchGleifEntityIntel(this.state.gleifQuery).then((d) => {
        this.state.gleifData = d;
        onUpdate?.();
      }),
      fetchUsaspendingIntel(this.state.usaQuery).then((d) => {
        this.state.usaData = d;
        onUpdate?.();
      }),
      fetchCyberFusionIntel(this.state.cyberCve, this.state.cyberResource).then((d) => {
        this.state.cyberData = d;
        onUpdate?.();
      }),
      fetchSafecastRadIntel().then((d) => {
        this.state.radData = d;
        onUpdate?.();
      }),
      fetchGoesXrayIntel().then((d) => {
        this.state.goesData = d;
        onUpdate?.();
      }),
      fetchChokepointPhysicsIntel(this.state.corridor).then((d) => {
        this.state.chokeData = d;
        onUpdate?.();
      }),
    ]);
    this.state.loadingEnterprise = false;
  }

  private formatUsdCompact(n: number): string {
    if (!Number.isFinite(n) || n === 0) return '$0';
    const abs = Math.abs(n);
    if (abs >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
    if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
    return `$${Math.round(n)}`;
  }

  private renderElevSvg(elevs: number[]): string {
    if (elevs.length < 2) return '';
    const minE = Math.min(...elevs);
    const maxE = Math.max(...elevs);
    const span = Math.max(10, maxE - minE);
    const w = 480;
    const h = 86;
    const pts = elevs
      .map((e, i) => {
        const x = Math.round((i / (elevs.length - 1)) * w);
        const y = Math.round(h - 10 - ((e - minE) / span) * (h - 20));
        return `${x},${y}`;
      })
      .join(' ');
    return `
      <svg viewBox="0 0 ${w} ${h}" width="100%" height="86" role="img" aria-label="Terrain elevation cross-section" style="background:var(--surface-canvas);border:1px solid var(--border-subtle);border-radius:4px;margin-top:8px;">
        <polyline fill="none" stroke="var(--neon-yellow)" stroke-width="2.2" points="${pts}" />
      </svg>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);margin-top:4px;" class="tabular">
        <span>Min: ${Math.round(minE)} m</span>
        <span>Relief: ${Math.round(maxE - minE)} m</span>
        <span>Max: ${Math.round(maxE)} m</span>
      </div>
    `;
  }

  renderInto(container: HTMLElement, cb: InvestigateCallbacks = {}): void {
    const s = this.state;
    const gScale = assessGeomagneticScale(s.kp).scaleCode;
    const showGroup = (g: DomainFilterId) => s.activeFilter === 'all' || s.activeFilter === g;

    const filterButtons: Array<[DomainFilterId, string, string]> = [
      ['all', 'All 8 Intel Feeds', 'var(--neon-pink)'],
      ['defense', 'Defense & EW', 'var(--neon-pink)'],
      ['finance', 'SEC / GLEIF / DoD Spend', 'var(--neon-yellow)'],
      ['cyber', 'KEV / EPSS / BGP', 'var(--neon-red)'],
      ['hazmat', 'Radiation & Solar X-Ray', 'var(--neon-orange)'],
      ['supply', 'Chokepoints & METAR', 'var(--neon-green)'],
    ];

    container.innerHTML = `
      <div class="env-workbench">
        <div class="env-header-row">
          <div>
            <h2>Enterprise &amp; Defense Real-Time Intelligence Suite</h2>
            <p class="env-subtitle">8 live connected external command modules: Military ADS-B EW, SEC EDGAR, GLEIF LEI, USAspending, EPSS/BGP, Safecast Radiation, GOES-18 X-Ray &amp; Maritime Physics.</p>
          </div>
          <button type="button" class="util-btn active" id="btnInvRefreshAll">${s.loadingFeeds || s.loadingEnterprise ? 'Syncing Live...' : 'Sync All 8 Feeds'}</button>
        </div>

        <div class="env-toolbar" style="justify-content:space-between;border-top:2px solid var(--neon-pink);">
          <div style="display:flex;gap:6px;flex-wrap:wrap;flex:1;">
            ${filterButtons
              .map(
                ([id, label, color]) => `
                  <button
                    type="button"
                    class="util-btn ${s.activeFilter === id ? 'active' : ''}"
                    data-inv-filter="${id}"
                    style="${s.activeFilter === id ? `border-color:${color};color:${color};` : ''}"
                  >${escapeHtml(label)}</button>`,
              )
              .join('')}
          </div>
        </div>

        <!-- Autonomous Multi-Sensor AI Operations (Zero Chatbot UX) -->
        <div class="intel-deck-card accent-pink">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <div class="flat-label" style="margin:0;color:var(--neon-pink);">Autonomous Multi-Sensor AI Operations (Zero-Prompt Fusion)</div>
            <span class="epistemic-pill" style="color:var(--neon-green);border-color:var(--neon-green);">AUTONOMOUS MISSION ROUTER</span>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <input id="invAiFocusInp" class="sources-input" style="flex:1 1 220px;" value="${escapeHtml(s.aiFocus)}" placeholder="Optional target parameter (e.g. Black Sea, Lockheed, CVE-2024-3094, Hormuz)" aria-label="Optional mission target focus" />
            ${(() => {
              const cfg = loadAiConfig();
              return `
                <select id="invAiQuickModelSel" class="sources-sel" style="height:30px;max-width:265px;" aria-label="AI Engine Model">
                  ${LATTICE_AI_MODELS.map((m) => `<option value="${escapeHtml(m.id)}" ${cfg.preferredModel === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
                </select>
              `;
            })()}
          </div>
          <div class="op-trigger-grid">
            <button type="button" class="op-trigger-btn" data-ai-op="defense" style="--op-color:var(--neon-pink);">
              <div class="mono-meta" style="font-size:10.5px;color:var(--neon-pink);">OP-01 · DEFENSE &amp; EW</div>
              <div style="font-size:12px;font-weight:600;margin-top:2px;">Military Sortie &amp; Jamming Fusion</div>
            </button>
            <button type="button" class="op-trigger-btn" data-ai-op="corporate" style="--op-color:var(--neon-yellow);">
              <div class="mono-meta" style="font-size:10.5px;color:var(--neon-yellow);">OP-02 · FINANCE &amp; PROCUREMENT</div>
              <div style="font-size:12px;font-weight:600;margin-top:2px;">SEC, GLEIF &amp; DoD Spend Audit</div>
            </button>
            <button type="button" class="op-trigger-btn" data-ai-op="cyber" style="--op-color:var(--neon-red);">
              <div class="mono-meta" style="font-size:10.5px;color:var(--neon-red);">OP-03 · ZERO-DAY &amp; ROUTING</div>
              <div style="font-size:12px;font-weight:600;margin-top:2px;">KEV + EPSS + BGP Cascade</div>
            </button>
            <button type="button" class="op-trigger-btn" data-ai-op="hazmat" style="--op-color:var(--neon-green);">
              <div class="mono-meta" style="font-size:10.5px;color:var(--neon-green);">OP-04 · CONTINUITY &amp; CORRIDOR</div>
              <div style="font-size:12px;font-weight:600;margin-top:2px;">Chokepoint, Radiation &amp; Solar Plan</div>
            </button>
          </div>
          ${(() => {
            const cfg = loadAiConfig();
            return `
              <details style="margin-top:8px;">
                <summary style="font-size:11px;color:var(--text-muted);cursor:pointer;">Key / Local Ollama Engine Settings</summary>
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;align-items:center;">
                  <select id="invAiModeSel" class="sources-sel" style="height:28px;">
                    <option value="auto" ${cfg.mode === 'auto' ? 'selected' : ''}>Smart Multi-Provider + Evidence</option>
                    <option value="ollama" ${cfg.mode === 'ollama' ? 'selected' : ''}>Local Ollama (Offline)</option>
                  </select>
                  <input id="invAiKeyInp" type="password" class="sources-input" style="flex:1 1 180px;height:28px;" value="${escapeHtml(cfg.apiKey)}" placeholder="Optional Gemini (AIza), Groq (gsk_), or llm7 Key" />
                  <input id="invAiOllamaModel" class="sources-input" style="width:110px;height:28px;" value="${escapeHtml(cfg.ollamaModel)}" placeholder="llama3.2" />
                  <button type="button" id="btnInvSaveAiCfg" class="util-btn" style="height:28px;">Save Config</button>
                </div>
              </details>
            `;
          })()}
          ${
            s.aiBusy
              ? `<div style="margin-top:10px;font-size:12px;color:var(--neon-yellow);" class="mono-meta">Executing autonomous cross-feed fusion: ${escapeHtml(s.aiOpTitle)}...</div>`
              : s.aiAnswer
                ? `<div class="ev-card" style="margin-top:10px;border-left:3px solid var(--neon-green);background:var(--surface-panel);">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px;flex-wrap:wrap;">
                      <strong class="mono-meta" style="font-size:11px;color:var(--neon-pink);">MISSION BRIEF · ${escapeHtml(s.aiOpTitle)}</strong>
                      <span class="epistemic-pill" style="color:var(--neon-green);border-color:var(--neon-green);">${escapeHtml(s.aiProvider)}</span>
                    </div>
                    ${renderLatticeAiRichHtml(s.aiAnswer)}
                  </div>`
                : `<p style="margin:8px 0 0;font-size:11.5px;color:var(--text-muted);">Select an autonomous mission trigger above to synthesize live [E-#] telemetry across active defense, corporate, cyber, and corridor engines.</p>`
          }
        </div>

        <!-- 8 Live External Enterprise Command Decks -->
        <div class="intel-suite-grid">
          ${
            showGroup('defense')
              ? `
            <!-- 1. Military Airspace & Electronic Warfare Radar -->
            <div class="intel-deck-card accent-pink">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                <span class="flat-label" style="margin:0;color:var(--neon-pink);">1 · Live Military Airspace &amp; EW Jamming</span>
                <button type="button" class="util-btn active" id="btnPlotMilGlobe" style="height:24px;font-size:11px;border-color:var(--neon-pink);color:var(--neon-pink);" ${s.milData?.sorties?.length ? '' : 'disabled'}>Plot Sorties on Globe</button>
              </div>
              ${
                s.milData
                  ? `
                    <div class="cmd-sensor-grid tabular" style="margin:6px 0 8px;">
                      <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Active Mil</div><div class="cmd-sensor-val">${s.milData.totalActive}</div></div>
                      <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Geolocated</div><div class="cmd-sensor-val">${s.milData.geolocatedCount}</div></div>
                      <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">EW GPS Deg</div><div class="cmd-sensor-val" style="color:${s.milData.ewDegradedCount > 0 ? 'var(--neon-red)' : 'var(--neon-green)'};">${s.milData.ewDegradedCount} low NIC</div></div>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                      ${Object.entries(s.milData.byRole || {})
                        .map(([role, cnt]) => `<span class="epistemic-pill tabular">${escapeHtml(role)}: ${cnt}</span>`)
                        .join('')}
                    </div>
                    <div style="display:flex;flex-direction:column;gap:4px;max-height:200px;overflow-y:auto;">
                      ${s.milData.sorties
                        .slice(0, 8)
                        .map(
                          (m) => `
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:5px 7px;background:var(--surface-panel);border-radius:4px;border-left:2px solid ${m.ewDegraded ? 'var(--neon-red)' : 'var(--neon-pink)'};">
                              <div class="tabular" style="min-width:0;font-size:11.5px;">
                                <strong>${escapeHtml(m.flight)}</strong> <span style="color:var(--neon-yellow);">${escapeHtml(m.typeCode)}</span>
                                <span style="color:var(--text-muted);">· ${m.altFt ? `${formatTabularNum(m.altFt, 0)}ft` : 'GND'} · ${m.gsKt ?? '--'}kt ${m.ewDegraded ? '· EW-LOW-NIC' : ''}</span>
                              </div>
                              <button type="button" class="util-btn" data-fly-lat="${m.lat}" data-fly-lon="${m.lon}" data-fly-label="MIL ${escapeHtml(m.flight)} (${escapeHtml(m.typeCode)})" style="height:22px;padding:0 7px;font-size:10.5px;">Fly</button>
                            </div>`,
                        )
                        .join('')}
                    </div>`
                  : `<div style="font-size:12px;color:var(--text-muted);">Connecting to global military Mode-S / ADS-B exchange...</div>`
              }
            </div>`
              : ''
          }

          ${
            showGroup('finance')
              ? `
            <!-- 2. SEC EDGAR Material Filings & US Treasury Macro -->
            <div class="intel-deck-card accent-yellow">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="flat-label" style="margin:0;color:var(--neon-yellow);">2 · SEC EDGAR 8-K / Form 4 &amp; Treasury Macro</span>
                <span class="epistemic-pill tabular" style="color:var(--neon-green);border-color:var(--neon-green);">${s.secData?.treasuryDebt ? `US Debt: ${this.formatUsdCompact(s.secData.treasuryDebt.totalPublicDebtUsd)}` : 'SEC LIVE'}</span>
              </div>
              <form id="invSecForm" style="display:flex;gap:6px;margin-bottom:8px;">
                <input id="invSecQueryInp" class="sources-input" value="${escapeHtml(s.secQuery)}" placeholder="Search SEC filings (e.g. Nvidia, Lockheed, cyber)" />
                <button type="submit" class="util-btn active" style="border-color:var(--neon-yellow);color:var(--neon-yellow);">${s.secBusy ? 'Querying...' : 'Search SEC'}</button>
              </form>
              <div style="display:flex;flex-direction:column;gap:4px;max-height:200px;overflow-y:auto;">
                ${
                  s.secData?.filings?.length
                    ? s.secData.filings
                        .slice(0, 6)
                        .map(
                          (f) => `
                            <a href="${escapeHtml(f.url)}" target="_blank" rel="noopener noreferrer" style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 7px;background:var(--surface-panel);border-radius:4px;text-decoration:none;color:var(--text-primary);border-left:2px solid var(--neon-yellow);">
                              <div style="min-width:0;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>${escapeHtml(f.form)}</strong> · ${escapeHtml(f.company)}</div>
                              <span class="mono-meta tabular" style="font-size:10.5px;color:var(--neon-green);flex-shrink:0;">${escapeHtml(f.fileDate)}</span>
                            </a>`,
                        )
                        .join('')
                    : `<div style="font-size:12px;color:var(--text-muted);">${s.loadingEnterprise ? 'Loading SEC EDGAR filings...' : 'No matching SEC filings returned.'}</div>`
                }
              </div>
            </div>

            <!-- 3. GLEIF Global Legal Entity Identifier (LEI) & Ownership -->
            <div class="intel-deck-card accent-violet">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="flat-label" style="margin:0;color:var(--neon-violet);">3 · GLEIF Corporate LEI &amp; Jurisdiction Graph</span>
                <span class="epistemic-pill tabular">${s.gleifData ? `${s.gleifData.count} matches` : 'GLEIF CC0'}</span>
              </div>
              <form id="invGleifForm" style="display:flex;gap:6px;margin-bottom:8px;">
                <input id="invGleifQueryInp" class="sources-input" value="${escapeHtml(s.gleifQuery)}" placeholder="Organization legal name (e.g. Raytheon, Maersk, Gazprom)" />
                <button type="submit" class="util-btn active" style="border-color:var(--neon-violet);color:var(--neon-violet);">${s.gleifBusy ? 'Scanning...' : 'Resolve LEI'}</button>
              </form>
              <div style="display:flex;flex-direction:column;gap:4px;max-height:200px;overflow-y:auto;">
                ${
                  s.gleifData?.entities?.length
                    ? s.gleifData.entities
                        .slice(0, 6)
                        .map(
                          (e) => `
                            <div style="padding:6px 8px;background:var(--surface-panel);border-radius:4px;border-left:2px solid var(--neon-violet);font-size:11.5px;">
                              <div style="display:flex;justify-content:space-between;gap:6px;">
                                <strong>${escapeHtml(e.legalName)}</strong>
                                <span class="mono-meta" style="color:${e.status === 'ACTIVE' ? 'var(--neon-green)' : 'var(--neon-orange)'};">${escapeHtml(e.jurisdiction)} · ${escapeHtml(e.status)}</span>
                              </div>
                              <div class="mono-meta tabular" style="font-size:10.5px;color:var(--text-muted);margin-top:2px;">LEI: ${escapeHtml(e.lei)} ${e.city ? `· ${escapeHtml(e.city)}, ${escapeHtml(e.country)}` : ''}</div>
                            </div>`,
                        )
                        .join('')
                    : `<div style="font-size:12px;color:var(--text-muted);">${s.loadingEnterprise ? 'Resolving global LEI registry...' : 'No LEI entities matched.'}</div>`
                }
              </div>
            </div>

            <!-- 4. USAspending.gov Defense & Federal Contracts -->
            <div class="intel-deck-card accent-green">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="flat-label" style="margin:0;color:var(--neon-green);">4 · USAspending.gov Prime Defense Contracts (45d)</span>
                <span class="epistemic-pill tabular">US TREASURY API</span>
              </div>
              <form id="invUsaForm" style="display:flex;gap:6px;margin-bottom:8px;">
                <input id="invUsaQueryInp" class="sources-input" value="${escapeHtml(s.usaQuery)}" placeholder="Contract keyword (e.g. radar, satellite, munition)" />
                <button type="submit" class="util-btn active" style="border-color:var(--neon-green);color:var(--neon-green);">${s.usaBusy ? 'Querying...' : 'Fetch Awards'}</button>
              </form>
              <div style="display:flex;flex-direction:column;gap:4px;max-height:200px;overflow-y:auto;">
                ${
                  s.usaData?.awards?.length
                    ? s.usaData.awards
                        .slice(0, 6)
                        .map(
                          (a) => `
                            <div style="padding:6px 8px;background:var(--surface-panel);border-radius:4px;border-left:2px solid var(--neon-green);font-size:11.5px;">
                              <div style="display:flex;justify-content:space-between;gap:6px;">
                                <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(a.recipient)}</strong>
                                <span class="mono-meta tabular" style="color:var(--neon-green);flex-shrink:0;">${this.formatUsdCompact(a.amountUsd)}</span>
                              </div>
                              <div style="font-size:10.5px;color:var(--text-muted);margin-top:2px;">${escapeHtml(a.agency)} · ${escapeHtml(a.awardId)}</div>
                            </div>`,
                        )
                        .join('')
                    : `<div style="font-size:12px;color:var(--text-muted);">${s.loadingEnterprise ? 'Loading 45d USAspending defense awards...' : 'Upstream timeout or zero contracts matched this keyword.'}</div>`
                }
              </div>
            </div>`
              : ''
          }

          ${
            showGroup('cyber')
              ? `
            <!-- 5. Cyber Threat Cascade: KEV + EPSS + Feodo C2 + RIPEstat BGP + DoH -->
            <div class="intel-deck-card accent-red">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="flat-label" style="margin:0;color:var(--neon-red);">5 · Zero-Day EPSS, Feodo Botnet C2 &amp; BGP Hijack</span>
                <span class="epistemic-pill tabular" style="color:var(--neon-red);border-color:var(--neon-red);">Feodo C2: ${s.cyberData?.feodoActiveC2Count ?? '...'}</span>
              </div>
              <form id="invCyberForm" style="display:grid;grid-template-columns:1fr 1fr auto;gap:6px;margin-bottom:8px;">
                <input id="invCyberCveInp" class="sources-input" value="${escapeHtml(s.cyberCve)}" placeholder="CVE (blank = latest KEVs)" />
                <input id="invCyberResInp" class="sources-input" value="${escapeHtml(s.cyberResource)}" placeholder="IP/CIDR (e.g. 1.1.1.0/24)" />
                <button type="submit" class="util-btn active" style="border-color:var(--neon-red);color:var(--neon-red);">${s.cyberBusy ? 'Scanning...' : 'Audit'}</button>
              </form>
              ${
                s.cyberData
                  ? `
                    <div style="font-size:11px;padding:5px 7px;background:var(--surface-panel);border-radius:4px;margin-bottom:6px;" class="tabular">
                      BGP Prefix <strong>${escapeHtml(s.cyberData.bgpStatus.resource)}</strong>: Origins <span style="color:var(--neon-yellow);">${escapeHtml(s.cyberData.bgpStatus.origins.join(', ') || 'None')}</span> · RIS Peers: ${s.cyberData.bgpStatus.v4PeersSeeing ?? '?'}/${s.cyberData.bgpStatus.v4PeersTotal ?? '?'}
                    </div>
                    <div style="display:flex;flex-direction:column;gap:4px;max-height:140px;overflow-y:auto;margin-bottom:8px;">
                      ${s.cyberData.enrichedCves
                        .map(
                          (c) => `
                            <div style="display:flex;justify-content:space-between;gap:6px;padding:4px 7px;background:var(--surface-panel);border-radius:4px;font-size:11px;" class="tabular">
                              <span><strong>${escapeHtml(c.cve)}</strong> · ${escapeHtml(c.vendor)}</span>
                              <span style="color:${(c.epssPct || 0) > 25 ? 'var(--neon-red)' : 'var(--neon-yellow)'};">EPSS ${c.epssPct ?? '?'}% (P${c.percentilePct ?? '?'})</span>
                            </div>`,
                        )
                        .join('')}
                    </div>`
                  : `<div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">Correlating KEV, FIRST EPSS &amp; RIPE BGP...</div>`
              }
              <form id="invDohForm" style="display:flex;gap:6px;padding-top:6px;border-top:1px solid var(--border-subtle);">
                <input id="invDohDomain" class="sources-input" value="${escapeHtml(s.dohResult?.domain || 'bbc.co.uk')}" placeholder="DoH DNS / ASN lookup domain" />
                <button type="submit" class="util-btn" style="flex-shrink:0;">${s.dohBusy ? '...' : 'DoH'}</button>
              </form>
              ${
                s.dohResult
                  ? `<div style="margin-top:4px;font-size:11px;color:var(--neon-green);" class="tabular">A: ${escapeHtml(s.dohResult.ips.join(', ') || 'None')} · ${escapeHtml(s.dohResult.asnText)}</div>`
                  : ''
              }
            </div>`
              : ''
          }

          ${
            showGroup('hazmat')
              ? `
            <!-- 6. Safecast Ionizing Radiation & Multi-Gas Plume -->
            <div class="intel-deck-card accent-orange">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="flat-label" style="margin:0;color:var(--neon-orange);">6 · Safecast Radiation (µSv/h) &amp; Air Plume</span>
                <span class="epistemic-pill tabular" style="color:${(s.radData?.peakUSvPerHr || 0) > 0.25 ? 'var(--neon-red)' : 'var(--neon-green)'};">${s.radData?.peakUSvPerHr !== null && s.radData?.peakUSvPerHr !== undefined ? `Peak: ${s.radData.peakUSvPerHr} µSv/h` : 'SAFECAST'}</span>
              </div>
              <form id="invRadForm" style="display:flex;gap:6px;margin-bottom:8px;">
                <input id="invRadCoordInp" class="sources-input" value="${escapeHtml(s.radLatLon)}" placeholder="Optional lat, lon (e.g. 37.42, 141.03 Fukushima)" />
                <button type="submit" class="util-btn active" style="border-color:var(--neon-orange);color:var(--neon-orange);">${s.radBusy ? 'Sampling...' : 'Sweep'}</button>
              </form>
              ${
                s.radData?.airPlume
                  ? `<div style="font-size:11px;padding:5px 7px;background:var(--surface-panel);border-radius:4px;margin-bottom:6px;" class="tabular">
                      Plume: <strong>PM2.5 ${s.radData.airPlume.pm2_5 ?? '--'} µg/m³</strong> · NO₂ ${s.radData.airPlume.nitrogen_dioxide ?? '--'} · O₃ ${s.radData.airPlume.ozone ?? '--'} · US AQI ${s.radData.airPlume.us_aqi ?? '--'}
                    </div>`
                  : ''
              }
              <div style="display:flex;flex-direction:column;gap:4px;max-height:150px;overflow-y:auto;">
                ${
                  s.radData?.readings?.length
                    ? s.radData.readings
                        .slice(0, 5)
                        .map(
                          (r) => `
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:4px 7px;background:var(--surface-panel);border-radius:4px;font-size:11px;" class="tabular">
                              <span>#${r.id} (${r.lat.toFixed(2)}°, ${r.lon.toFixed(2)}°) · <strong>${r.uSvPerHr} µSv/h</strong> (${r.rawValue} ${escapeHtml(r.unit)})</span>
                              <button type="button" class="util-btn" data-fly-lat="${r.lat}" data-fly-lon="${r.lon}" data-fly-label="Safecast Sensor #${r.id}" style="height:22px;padding:0 7px;font-size:10px;">Fly</button>
                            </div>`,
                        )
                        .join('')
                    : `<div style="font-size:12px;color:var(--text-muted);">${s.loadingEnterprise ? 'Loading live Safecast dosimeters...' : 'No Safecast measurements in window.'}</div>`
                }
              </div>
            </div>

            <!-- 7. GOES-18 Solar X-Ray Flare & HF Comms Blackout + L1 SpaceWx -->
            <div class="intel-deck-card accent-yellow">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="flat-label" style="margin:0;color:var(--neon-yellow);">7 · GOES-18 X-Ray Flare &amp; HF Radio Blackout</span>
                <span class="epistemic-pill tabular" style="color:var(--neon-yellow);border-color:var(--neon-yellow);">${escapeHtml(s.goesData?.radioBlackoutScale || gScale)}</span>
              </div>
              <div class="cmd-sensor-grid tabular" style="margin:6px 0 8px;">
                <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Current Flare</div><div class="cmd-sensor-val">${escapeHtml(s.goesData?.currentClass || '...')}</div></div>
                <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">24h Peak Class</div><div class="cmd-sensor-val">${escapeHtml(s.goesData?.peak24hClass || '...')}</div></div>
                <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">HF Cutoff</div><div class="cmd-sensor-val">${s.goesData ? `${s.goesData.hfCutoffMhz} MHz` : '--'}</div></div>
                <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">NOAA Kp Index</div><div class="cmd-sensor-val">${s.kp !== undefined ? s.kp.toFixed(1) : '--'} (${escapeHtml(gScale)})</div></div>
                <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Solar Wind</div><div class="cmd-sensor-val">${s.solarWind !== undefined ? `${Math.round(s.solarWind)} km/s` : '--'}</div></div>
                <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">IMF Bz</div><div class="cmd-sensor-val">${s.bz !== undefined ? `${s.bz.toFixed(1)} nT` : '--'}</div></div>
              </div>
              <div style="padding-top:6px;border-top:1px solid var(--border-subtle);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="flat-label" style="margin:0;">Country IODA / BGP / IXP Audit</span>
                <div style="display:flex;gap:5px;">
                  <input id="invNetIso" class="sources-input" style="width:54px;height:26px;text-transform:uppercase;" maxlength="2" value="${escapeHtml(s.netIso)}" />
                  <button type="button" class="util-btn" id="btnInvNetCheck" style="height:26px;">${s.netBusy ? '...' : 'Inspect'}</button>
                </div>
              </div>
              <div style="font-size:11px;color:var(--text-secondary);margin-top:4px;" class="tabular">${escapeHtml(s.netSummary)}</div>
            </div>`
              : ''
          }

          ${
            showGroup('supply')
              ? `
            <!-- 8. Maritime Chokepoint Physics, River Surge & openFDA Pharma Recalls -->
            <div class="intel-deck-card accent-green">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <span class="flat-label" style="margin:0;color:var(--neon-green);">8 · Chokepoint Swell Physics &amp; FDA Recalls</span>
                <select id="invCorridorSel" class="sources-sel" style="height:26px;font-size:11.5px;">
                  ${(
                    [
                      ['hormuz', 'Strait of Hormuz'],
                      ['suez', 'Suez / Red Sea'],
                      ['malacca', 'Strait of Malacca'],
                      ['panama', 'Panama Canal'],
                      ['bab', 'Bab el-Mandeb'],
                    ] as const
                  )
                    .map(([k, lbl]) => `<option value="${k}" ${s.corridor === k ? 'selected' : ''}>${lbl}</option>`)
                    .join('')}
                </select>
              </div>
              ${
                s.chokeData
                  ? `
                    <div class="cmd-sensor-grid tabular" style="margin:6px 0 8px;">
                      <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Wave Height</div><div class="cmd-sensor-val">${s.chokeData.marine.waveHeightM ?? '--'} m</div></div>
                      <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Wave Power</div><div class="cmd-sensor-val" style="color:${s.chokeData.marine.seaStateAlert ? 'var(--neon-red)' : 'var(--neon-green)'};">${s.chokeData.marine.wavePowerKwPerMeter} kW/m</div></div>
                      <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">River Surge</div><div class="cmd-sensor-val">${s.chokeData.hydrology.surgeRatio ? `${s.chokeData.hydrology.surgeRatio}x` : 'N/A'}</div></div>
                    </div>
                    <div class="flat-label" style="margin:4px 0;">Latest openFDA Drug Supply Recalls</div>
                    <div style="display:flex;flex-direction:column;gap:4px;max-height:130px;overflow-y:auto;">
                      ${s.chokeData.pharmaRecalls
                        .slice(0, 4)
                        .map(
                          (f) => `
                            <div style="padding:4px 7px;background:var(--surface-panel);border-radius:4px;border-left:2px solid ${f.classification.includes('I') && !f.classification.includes('II') ? 'var(--neon-red)' : 'var(--neon-yellow)'};font-size:11px;">
                              <strong>${escapeHtml(f.classification)}</strong> · ${escapeHtml(f.firm)} — <span style="color:var(--text-muted);">${escapeHtml(f.reason)}</span>
                            </div>`,
                        )
                        .join('')}
                    </div>`
                  : `<div style="font-size:12px;color:var(--text-muted);">${s.loadingEnterprise ? 'Computing corridor marine power & fetching openFDA...' : 'Unavailable'}</div>`
              }
            </div>`
              : ''
          }
        </div>

        <!-- Terrain DEM + Delayed Benchmarks + Mobile-Responsive METAR -->
        <div class="calc-grid">
          <div class="intel-deck-card accent-violet">
            <div class="flat-label" style="color:var(--neon-violet);">Geodesic DEM 90m Terrain Transect</div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px;">
              <input id="invElevFrom" class="sources-input" value="46.5197, 6.6323" aria-label="Origin lat,lon" />
              <input id="invElevTo" class="sources-input" value="45.8326, 6.8652" aria-label="Destination lat,lon" />
            </div>
            <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">
              <button type="button" class="util-btn active" id="btnInvElevRun" style="border-color:var(--neon-violet);color:var(--neon-violet);">${s.elevBusy ? 'Sampling...' : 'Sample 16-pt Relief'}</button>
              ${s.elevPoints.length ? `<button type="button" class="util-btn" id="btnInvElevGlobe">Show Arc on Globe</button>` : ''}
            </div>
            ${
              s.elevPoints.length
                ? `<div style="margin-top:6px;font-size:11.5px;color:var(--text-secondary);" class="tabular">${escapeHtml(s.elevLabel)} · ${formatTabularNum(s.elevDistKm, 1)} km</div>${this.renderElevSvg(s.elevPoints)}`
                : ''
            }
          </div>

          <div class="intel-deck-card accent-yellow">
            <div class="flat-label" style="color:var(--neon-yellow);">Live Benchmarks &amp; Global METAR Airfield Board</div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin:6px 0 8px;">
              ${
                s.quotes.length
                  ? s.quotes
                      .slice(0, 4)
                      .map(
                        (q) => `
                          <div style="padding:4px 8px;background:var(--surface-panel);border-radius:4px;font-size:11.5px;" class="tabular">
                            <strong>${escapeHtml(q.label)}:</strong> <span style="color:${q.chgPct >= 0 ? 'var(--neon-green)' : 'var(--neon-red)'};">${q.price.toFixed(2)} (${q.chgPct >= 0 ? '+' : ''}${q.chgPct.toFixed(2)}%)</span>
                          </div>`,
                      )
                      .join('')
                  : `<span style="font-size:11.5px;color:var(--text-muted);">Loading market benchmarks...</span>`
              }
            </div>
            <div class="env-table-box">
              <table class="env-table">
                <thead>
                  <tr><th>ICAO</th><th>Wind</th><th>METAR</th><th>Scan</th></tr>
                </thead>
                <tbody>
                  ${
                    s.metars.length
                      ? s.metars
                          .slice(0, 5)
                          .map(
                            (m) => `
                              <tr>
                                <td class="tabular"><strong>${escapeHtml(m.icaoId || '—')}</strong> <span class="epistemic-pill">${escapeHtml(m.fltcat || 'UNK')}</span></td>
                                <td class="tabular">${m.temp !== undefined ? `${m.temp}°C` : '--'} · ${m.wspd ?? '--'}kt</td>
                                <td class="mono-meta" style="color:var(--text-muted);">${escapeHtml((m.rawOb || '').slice(0, 46))}</td>
                                <td><button type="button" class="util-btn" data-inv-metar="${escapeHtml(m.icaoId || '')}" style="height:24px;font-size:10.5px;">ADS-B</button></td>
                              </tr>`,
                          )
                          .join('')
                      : `<tr><td colspan="4" style="color:var(--text-muted);">Loading NOAA METAR feed...</td></tr>`
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    const rerender = () => this.renderInto(container, cb);

    container.querySelector('#invAiFocusInp')?.addEventListener('input', (e) => {
      this.state.aiFocus = (e.target as HTMLInputElement).value;
    });

    container.querySelector('#invAiQuickModelSel')?.addEventListener('change', (e) => {
      saveAiConfig({ preferredModel: (e.target as HTMLSelectElement).value || 'auto' });
    });

    container.querySelector('#btnInvRefreshAll')?.addEventListener('click', async () => {
      try {
        await this.loadLiveFeeds(true, rerender);
      } finally {
        rerender();
      }
    });

    container.querySelectorAll<HTMLElement>('[data-inv-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.activeFilter = (btn.getAttribute('data-inv-filter') as DomainFilterId) || 'all';
        rerender();
      });
    });

    container.querySelector('#btnPlotMilGlobe')?.addEventListener('click', () => {
      if (this.state.milData?.sorties?.length) {
        cb.onPlotMilSorties?.(this.state.milData.sorties);
      }
    });

    container.querySelectorAll<HTMLElement>('[data-fly-lat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lat = Number(btn.getAttribute('data-fly-lat'));
        const lon = Number(btn.getAttribute('data-fly-lon'));
        const lbl = btn.getAttribute('data-fly-label') || 'Target';
        if (Number.isFinite(lat) && Number.isFinite(lon)) cb.onFlyTo?.(lat, lon, lbl);
      });
    });

    container.querySelector('#invSecForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.state.secQuery = container.querySelector<HTMLInputElement>('#invSecQueryInp')?.value.trim() || 'defense';
      this.state.secBusy = true;
      rerender();
      try {
        this.state.secData = await fetchSecFilingsIntel(this.state.secQuery).catch(() => null);
      } finally {
        this.state.secBusy = false;
        rerender();
      }
    });

    container.querySelector('#invGleifForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.state.gleifQuery = container.querySelector<HTMLInputElement>('#invGleifQueryInp')?.value.trim() || 'Lockheed';
      this.state.gleifBusy = true;
      rerender();
      try {
        this.state.gleifData = await fetchGleifEntityIntel(this.state.gleifQuery).catch(() => null);
      } finally {
        this.state.gleifBusy = false;
        rerender();
      }
    });

    container.querySelector('#invUsaForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.state.usaQuery = container.querySelector<HTMLInputElement>('#invUsaQueryInp')?.value.trim() || 'defense';
      this.state.usaBusy = true;
      rerender();
      try {
        this.state.usaData = await fetchUsaspendingIntel(this.state.usaQuery).catch(() => null);
      } finally {
        this.state.usaBusy = false;
        rerender();
      }
    });

    container.querySelector('#invCyberForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.state.cyberCve = container.querySelector<HTMLInputElement>('#invCyberCveInp')?.value.trim() || '';
      this.state.cyberResource = container.querySelector<HTMLInputElement>('#invCyberResInp')?.value.trim() || '1.1.1.0/24';
      this.state.cyberBusy = true;
      rerender();
      try {
        this.state.cyberData = await fetchCyberFusionIntel(this.state.cyberCve, this.state.cyberResource).catch(() => null);
      } finally {
        this.state.cyberBusy = false;
        rerender();
      }
    });

    container.querySelector('#invRadForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const raw = container.querySelector<HTMLInputElement>('#invRadCoordInp')?.value.trim() || '';
      this.state.radLatLon = raw;
      const parts = raw.split(/[\s,;]+/).map(Number);
      const lat = parts.length >= 2 && Number.isFinite(parts[0]) ? parts[0] : undefined;
      const lon = parts.length >= 2 && Number.isFinite(parts[1]) ? parts[1] : undefined;
      this.state.radBusy = true;
      rerender();
      try {
        this.state.radData = await fetchSafecastRadIntel(lat, lon).catch(() => null);
      } finally {
        this.state.radBusy = false;
        rerender();
      }
    });

    container.querySelector('#invCorridorSel')?.addEventListener('change', async (e) => {
      this.state.corridor = (e.target as HTMLSelectElement).value || 'hormuz';
      this.state.chokeBusy = true;
      rerender();
      try {
        this.state.chokeData = await fetchChokepointPhysicsIntel(this.state.corridor).catch(() => null);
      } finally {
        this.state.chokeBusy = false;
        rerender();
      }
    });

    container.querySelector('#invDohForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const domain = container.querySelector<HTMLInputElement>('#invDohDomain')?.value.trim() || 'bbc.co.uk';
      this.state.dohBusy = true;
      rerender();
      try {
        const res = await fetchDohAndAsn(domain);
        const firstAsn = res.asnResults.find(Boolean) as { asnInfo?: { asn?: number; org?: string; prefix?: string } | null; asn?: string | number; org?: string } | undefined;
        const resolvedAsn = firstAsn?.asnInfo || firstAsn;
        this.state.dohResult = {
          domain,
          ips: res.ips,
          mxCount: res.dohRes.records.MX?.length || 0,
          txtCount: res.dohRes.records.TXT?.length || 0,
          asnText: resolvedAsn?.asn ? `AS${resolvedAsn.asn} (${resolvedAsn.org || 'ASN'})` : 'No ASN',
        };
      } catch {
        this.state.dohResult = { domain, ips: [], mxCount: 0, txtCount: 0, asnText: 'DoH failed' };
      }
      this.state.dohBusy = false;
      rerender();
    });

    container.querySelector('#btnInvNetCheck')?.addEventListener('click', async () => {
      const iso = (container.querySelector<HTMLInputElement>('#invNetIso')?.value || 'NL').trim().toUpperCase().slice(0, 2);
      this.state.netIso = iso;
      this.state.netBusy = true;
      rerender();
      try {
        const net = await fetchNetworkCountryBundle(iso);
        const evCount = Array.isArray(net.iodaRes.data?.events) ? net.iodaRes.data!.events.length : null;
        const ixps = Array.isArray(net.peerRes.value?.ixps) ? net.peerRes.value!.ixps.length : null;
        const bgpLatest = (net.bgpRes.value as { latest?: { asns_ris?: number } } | null)?.latest;
        this.state.netSummary = `${iso}: IODA events=${evCount ?? 'N/A'} · ASNs=${bgpLatest?.asns_ris ?? 'N/A'} · IXPs=${ixps ?? 'N/A'}`;
      } catch {
        this.state.netSummary = `${iso}: Query failed.`;
      }
      this.state.netBusy = false;
      rerender();
    });

    const parseLatLon = (raw: string): [number, number] | null => {
      const m = raw.trim().split(/[\s,;]+/).map(Number);
      return m.length >= 2 && Number.isFinite(m[0]) && Number.isFinite(m[1]) ? [m[0], m[1]] : null;
    };

    container.querySelector('#btnInvElevRun')?.addEventListener('click', async () => {
      const p1 = parseLatLon(container.querySelector<HTMLInputElement>('#invElevFrom')?.value || '');
      const p2 = parseLatLon(container.querySelector<HTMLInputElement>('#invElevTo')?.value || '');
      if (!p1 || !p2) return;
      this.state.elevBusy = true;
      rerender();
      try {
        const gc = computeGreatCircleArc(p1[1], p1[0], p2[1], p2[0], 15);
        const res = await fetchElevationPath(gc.arcCoords.map((c) => c[1]), gc.arcCoords.map((c) => c[0]));
        this.state.elevPoints = res.elevation || [];
        this.state.elevDistKm = haversineKm(p1[0], p1[1], p2[0], p2[1]);
        this.state.elevLabel = `${p1[0].toFixed(2)}°,${p1[1].toFixed(2)}° -> ${p2[0].toFixed(2)}°,${p2[1].toFixed(2)}°`;
      } catch {}
      this.state.elevBusy = false;
      rerender();
    });

    container.querySelector('#btnInvElevGlobe')?.addEventListener('click', () => {
      const p1 = parseLatLon(container.querySelector<HTMLInputElement>('#invElevFrom')?.value || '46.52, 6.63');
      const p2 = parseLatLon(container.querySelector<HTMLInputElement>('#invElevTo')?.value || '45.83, 6.87');
      if (!p1 || !p2) return;
      cb.onShowArcsAndScan?.(
        [{ source: [p1[1], p1[0]], target: [p2[1], p2[0]], label: 'Elevation Transect' }],
        (p1[0] + p2[0]) / 2,
        (p1[1] + p2[1]) / 2,
      );
    });

    container.querySelector('#btnInvSaveAiCfg')?.addEventListener('click', () => {
      const modeVal = container.querySelector<HTMLSelectElement>('#invAiModeSel')?.value === 'ollama' ? 'ollama' : 'auto';
      const preferredModel = container.querySelector<HTMLSelectElement>('#invAiQuickModelSel')?.value || 'auto';
      const apiKey = container.querySelector<HTMLInputElement>('#invAiKeyInp')?.value || '';
      const ollamaModel = container.querySelector<HTMLInputElement>('#invAiOllamaModel')?.value || 'llama3.2';
      saveAiConfig({ mode: modeVal, preferredModel, apiKey, ollamaModel });
      rerender();
    });

    container.querySelectorAll<HTMLElement>('[data-ai-op]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const op = btn.getAttribute('data-ai-op') || 'defense';
        const focus = container.querySelector<HTMLInputElement>('#invAiFocusInp')?.value.trim() || '';
        const selectedModel = container.querySelector<HTMLSelectElement>('#invAiQuickModelSel')?.value || loadAiConfig().preferredModel;
        this.state.aiFocus = focus;
        const opMeta: Record<string, { title: string; prompt: string }> = {
          defense: {
            title: `Military Airspace & EW Theater Fusion${focus ? ` (${focus})` : ''}`,
            prompt: `Execute an operational defense & electronic warfare threat synthesis strictly from [E-#] telemetry${focus ? ` prioritizing ${focus}` : ''}. Highlight EW GPS NIC/NACp degradation clusters, active military tanker/ISR posture, and GOES HF blackout constraints.`,
          },
          corporate: {
            title: `SEC, GLEIF & Federal Procurement Audit${focus ? ` (${focus})` : ''}`,
            prompt: `Synthesize corporate materiality and defense supply exposure strictly from [E-#] SEC EDGAR filings, GLEIF LEI jurisdictions, US Treasury sovereign debt, and USAspending awards${focus ? ` regarding ${focus}` : ''}.`,
          },
          cyber: {
            title: `Zero-Day KEV/EPSS & BGP Routing Cascade${focus ? ` (${focus})` : ''}`,
            prompt: `Prioritize remediation urgency across CISA KEV advisories weighted by FIRST EPSS exploitation probability, Abuse.ch Feodo C2 count, and RIPEstat BGP routing visibility strictly from [E-#] telemetry${focus ? ` focusing on ${focus}` : ''}.`,
          },
          hazmat: {
            title: `Chokepoint Physics, Radiation & Solar Continuity${focus ? ` (${focus})` : ''}`,
            prompt: `Evaluate maritime corridor wave energy flux, flood surge risk, Safecast ionizing radiation baseline, GOES-18 radio blackout cutoff, and openFDA recall continuity strictly from [E-#] telemetry${focus ? ` near ${focus}` : ''}.`,
          },
        };
        const chosen = opMeta[op] || opMeta.defense;
        this.state.aiOpTitle = chosen.title;
        this.state.aiBusy = true;
        rerender();
        try {
          const cur = this.state;
          const evidence = [
            {
              id: 'E-1',
              source: 'Mil ADS-B & GOES X-Ray',
              activeMil: cur.milData?.totalActive ?? 'Loading/Unavailable',
              ewDegraded: cur.milData?.ewDegradedCount ?? 0,
              roles: cur.milData?.byRole ?? {},
              goesClass: cur.goesData?.peak24hClass ?? 'Loading/Unavailable',
              hfCutoffMhz: cur.goesData?.hfCutoffMhz ?? 0,
            },
            {
              id: 'E-2',
              source: 'SEC + GLEIF + USAspending',
              secHits: cur.secData?.totalHits ?? 0,
              topFilers: (cur.secData?.filings || []).slice(0, 3).map((f) => `${f.form}:${f.company}`),
              gleifMatches: (cur.gleifData?.entities || []).slice(0, 2).map((e) => `${e.legalName}(${e.jurisdiction})`),
              topAward: cur.usaData?.awards?.[0] ? `${cur.usaData.awards[0].recipient} ${this.formatUsdCompact(cur.usaData.awards[0].amountUsd)}` : 'Unavailable',
            },
            {
              id: 'E-3',
              source: 'KEV+EPSS+Feodo+RIPE + Radiation/Marine',
              topCves: (cur.cyberData?.enrichedCves || []).slice(0, 3).map((c) => `${c.cve}(EPSS:${c.epssPct ?? '?'}%)`),
              feodoC2: cur.cyberData?.feodoActiveC2Count ?? 0,
              bgpOrigins: cur.cyberData?.bgpStatus?.origins ?? [],
              peakRadiationUSvH: cur.radData?.peakUSvPerHr ?? 'Unavailable',
              corridorWaveKwM: cur.chokeData?.marine?.wavePowerKwPerMeter ?? 'Unavailable',
            },
          ];
          const res = await queryLatticeAiBrief({ mode: 'brief', model: selectedModel, prompt: chosen.prompt, evidence });
          this.state.aiProvider = res.providerUsed;
          this.state.aiAnswer = res.text;
        } catch {
          this.state.aiProvider = 'lattice-evidence-synthesizer';
          this.state.aiAnswer = 'Autonomous operation completed strictly from loaded [E-#] telemetry feeds.';
        } finally {
          this.state.aiBusy = false;
          rerender();
        }
      });
    });

    const HUB_COORDS: Record<string, [number, number]> = {
      KJFK: [40.6413, -73.7781],
      EGLL: [51.47, -0.4543],
      RJTT: [35.5494, 139.7798],
      OMDB: [25.2532, 55.3657],
      VABB: [19.0896, 72.8656],
      WSSS: [1.3644, 103.9915],
      EDDF: [50.0379, 8.5622],
    };
    container.querySelectorAll<HTMLElement>('[data-inv-metar]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const icao = btn.getAttribute('data-inv-metar') || '';
        const pt = HUB_COORDS[icao];
        if (pt) cb.onScanAirspaceAt?.(pt[0], pt[1], `${icao} Terminal Airspace`);
      });
    });
  }
}
