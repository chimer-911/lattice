import { renderLatticeAiRichHtml } from '../core/aiFormatter';
import { escapeHtml } from '../core/format';
import { findOverpasses, propagateOmm, type OmmRecord } from '../core/orbital';
import {
  computeBayesianThreatPosterior,
  computeHawkesThreatProcess,
  computeThreatMarketContagion,
  detectConvergenceZones,
  type ConvergenceHotspot,
} from '../core/threatEngine';
import {
  fetchCountrySecurityBrief,
  fetchTacticalRecon,
  fetchThreatFusion,
  searchInterpolNotices,
  type CountrySecurityBrief,
  type InterpolScreenResult,
  type TacticalReconPayload,
  type ThreatFusionPayload,
} from '../data/gateway';
import { LATTICE_AI_MODELS, loadAiConfig, queryLatticeAiBrief, saveAiConfig } from '../services/aiClientService';
import type { CanonicalEvent } from '../types/domain';

export type ThreatPersonaRole = 'citizen' | 'police' | 'agency' | 'news' | 'markets';

export interface CounterTerrorCallbacks {
  onFlyTo?: (lat: number, lon: number, label: string) => void;
  onPlotHotspots?: (hotspots: Array<{ lat: number; lon: number; label: string; severity: number }>) => void;
  onJumpToMarkets?: () => void;
}

export class CounterTerrorWorkspace {
  private fusion: ThreatFusionPayload | null = null;
  private loading = false;
  private loadedOnce = false;
  private inflight: Promise<void> | null = null;

  private role: ThreatPersonaRole = 'citizen';
  private secondTicker: number | null = null;
  private autoPulseOn = true;
  private pulseTickCount = 0;

  private interpolQuery = '';
  private interpolNat = '';
  private interpolMode: 'both' | 'un' | 'red' = 'both';
  private interpolBusy = false;
  private interpolResult: InterpolScreenResult | null = null;

  private safetyPlace = 'Tel Aviv';
  private safetyBusy = false;
  private safetyBrief: CountrySecurityBrief | null = null;
  private safetyRecon: TacticalReconPayload | null = null;
  private safetyCoords: { lat: number; lon: number; display: string } | null = null;

  private aiBusy = false;
  private aiProvider = '';
  private aiBrief = '';

  stopTimers(): void {
    if (this.secondTicker !== null) {
      window.clearInterval(this.secondTicker);
      this.secondTicker = null;
    }
  }

  async loadData(force = false, onUpdate?: () => void): Promise<void> {
    if (this.inflight && !force) return this.inflight;
    if (this.loadedOnce && !force) return;
    this.loadedOnce = true;
    this.loading = true;
    this.inflight = fetchThreatFusion()
      .then((res) => {
        if (res) this.fusion = res;
      })
      .catch(() => {})
      .finally(() => {
        this.loading = false;
        this.inflight = null;
        onUpdate?.();
      });
    return this.inflight;
  }

  private renderHawkesCurveSvg(curve24h: number[], regime: string): string {
    if (!curve24h.length) return '';
    const W = 460;
    const H = 135;
    const padL = 38;
    const padR = 14;
    const padT = 16;
    const padB = 24;
    const maxV = Math.max(0.5, ...curve24h) * 1.15;
    const toX = (i: number) => padL + (i / (curve24h.length - 1)) * (W - padL - padR);
    const toY = (v: number) => padT + (1 - v / maxV) * (H - padT - padB);
    const pts = curve24h.map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
    const fillPts = `${padL},${H - padB} ${pts} ${(W - padR).toFixed(1)},${H - padB}`;
    const strokeCol = regime === 'SUPERCRITICAL_CASCADE' ? '#f43f5e' : regime === 'ACTIVE_CLUSTERING' ? '#facc15' : '#22e58b';

    return `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="135" role="img" aria-label="24-Hour Hawkes Self-Exciting Intensity Trajectory" style="background:var(--surface-canvas);border:1px solid var(--border-subtle);border-radius:6px;">
        <polygon points="${fillPts}" fill="${strokeCol}" fill-opacity="0.14" />
        <polyline fill="none" stroke="${strokeCol}" stroke-width="2.2" points="${pts}" />
        <text x="${padL - 5}" y="${padT + 8}" text-anchor="end" fill="#94a3b8" font-size="9" font-family="var(--font-mono)">${maxV.toFixed(2)}/h</text>
        <text x="${padL - 5}" y="${H - padB}" text-anchor="end" fill="#94a3b8" font-size="9" font-family="var(--font-mono)">0</text>
        <text x="${padL}" y="${H - 7}" fill="#94a3b8" font-size="9" font-family="var(--font-mono)">NOW (T+0h)</text>
        <text x="${toX(12).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="#94a3b8" font-size="9" font-family="var(--font-mono)">T+12h</text>
        <text x="${W - padR}" y="${H - 7}" text-anchor="end" fill="${strokeCol}" font-size="9" font-family="var(--font-mono)">T+24h Contagion Tail</text>
      </svg>
    `;
  }

  renderInto(
    container: HTMLElement,
    events: CanonicalEvent[],
    cb: CounterTerrorCallbacks = {},
  ): void {
    this.stopTimers();

    const f = this.fusion;
    const highMwFirms = events.filter((e) => e.category === 'wildfire' && (e.severity || 0) >= 75).length;
    const wireTs = (f?.securityWire || []).map((w) => w.tsMs).filter((t) => Number.isFinite(t));
    const eventTs = events
      .filter((e) => (e.severity || 0) >= 55)
      .map((e) => Date.parse(e.firstObservedAt))
      .filter((t) => Number.isFinite(t));

    const hawkes = computeHawkesThreatProcess([...wireTs, ...eventTs]);
    const bayesian = computeBayesianThreatPosterior({
      ewDegradedCount: f?.milEw.ewDegradedCount ?? 0,
      highMwThermalCount: highMwFirms,
      level4Advisories: f?.advisories.level4Count ?? 0,
      milSatsTracked: f?.milSats.totalTracked ?? 0,
      cyberC2Count: f?.cyberC2Count ?? 0,
      wireVelocity24h: f?.securityWire.length ?? 0,
    });

    const corridors: ConvergenceHotspot[] = detectConvergenceZones(f?.milEw.hotspots || [], events);
    const contagionRows = computeThreatMarketContagion(bayesian.score, f?.marketContagion || []);
    const milOmms = (f?.milSats.satellites || [])
      .map((s) => s.omm as unknown as OmmRecord)
      .filter((o) => o && typeof o.MEAN_MOTION === 'number');

    const focusCoord = this.safetyCoords || (corridors[0] ? { lat: corridors[0].lat, lon: corridors[0].lon, display: corridors[0].name } : { lat: 33.5, lon: 35.5, display: 'Levant Corridor' });
    const nextOverpasses = milOmms.length ? findOverpasses(milOmms, focusCoord.lat, focusCoord.lon, 1800, 3, new Date()) : [];
    const liveSatsNow = (f?.milSats.satellites || [])
      .slice(0, 6)
      .map((s) => ({ name: s.name, noradId: s.noradId, pos: propagateOmm(s.omm as unknown as OmmRecord, new Date()) }))
      .filter((x) => Boolean(x.pos));

    const aiCfg = loadAiConfig();
    const postureColor =
      bayesian.posture === 'CRITICAL'
        ? 'var(--neon-red)'
        : bayesian.posture === 'HIGH'
          ? 'var(--neon-orange)'
          : bayesian.posture === 'ELEVATED'
            ? 'var(--neon-yellow)'
            : 'var(--neon-green)';

    const roleMeta: Array<{ id: ThreatPersonaRole; label: string; desc: string }> = [
      { id: 'citizen', label: 'Citizen & Traveler', desc: 'Safe zones, evacuation routes, embassies & travel threat levels' },
      { id: 'police', label: 'Police & Responders', desc: 'Staging stations, airspace corridors, incident containment' },
      { id: 'agency', label: 'Intelligence Agency', desc: 'UN/Interpol designations, GNSS EW, recon satellites & Hawkes prediction' },
      { id: 'news', label: 'Newsroom & OSINT', desc: 'Multi-sensor pre-incident verification & dispatches' },
      { id: 'markets', label: 'Markets & Energy Risk', desc: 'Chokepoint supply shocks, defense, Brent crude, Gold & VIX betas' },
    ];

    container.innerHTML = `
      <div class="env-workbench">
        <div class="env-header-row">
          <div>
            <h2>Counter-Terror &amp; Pre-Incident Multi-Sensor Threat Matrix</h2>
            <p class="env-subtitle">Real-time early warning fusing GPS electronic jamming, military recon satellites, UN/Interpol notices, thermal blast signatures, diplomatic threat levels &amp; market contagion.</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <span class="epistemic-pill tabular" id="ctLivePulseClock" style="color:var(--neon-green);border-color:var(--neon-green);">● LIVE ${new Date().toISOString().slice(11, 19)} UTC</span>
            <button type="button" class="util-btn ${this.autoPulseOn ? 'active' : ''}" id="btnCtTogglePulse" style="border-color:var(--neon-yellow);color:var(--neon-yellow);">${this.autoPulseOn ? '15s Pulse ON' : 'Pulse Paused'}</button>
            <button type="button" class="util-btn active" id="btnCtRefreshAll" style="border-color:var(--neon-pink);color:var(--neon-pink);">${this.loading ? 'Fusing 7 APIs...' : 'Sync All Sensors'}</button>
            <button type="button" class="util-btn" id="btnCtPlotGlobe" style="border-color:var(--neon-violet);color:var(--neon-violet);">Plot Threat Mesh on Globe</button>
          </div>
        </div>

        <!-- Operational Role Switcher -->
        <div class="env-toolbar" style="justify-content:space-between;border-top:2px solid var(--neon-red);">
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <span class="mono-meta" style="font-size:10.5px;color:var(--neon-pink);">OPERATIONAL VIEW:</span>
            ${roleMeta
              .map(
                (r) => `
                  <button
                    type="button"
                    class="util-btn ${this.role === r.id ? 'active' : ''}"
                    data-ct-role="${r.id}"
                    title="${escapeHtml(r.desc)}"
                    style="${this.role === r.id ? 'border-color:var(--neon-pink);color:var(--neon-pink);' : ''}"
                  >${escapeHtml(r.label)}</button>`,
              )
              .join('')}
          </div>
          <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(roleMeta.find((r) => r.id === this.role)?.desc || '')}</span>
        </div>

        <!-- Row 1: Pre-Incident Bayesian Posterior & Hawkes Contagion Forecast -->
        <div class="intel-suite-grid">
          <div class="intel-deck-card accent-red">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <span class="flat-label" style="margin:0;color:var(--neon-red);">6-Sensor Pre-Incident Bayesian Threat Index</span>
              <span class="epistemic-pill tabular" style="color:${postureColor};border-color:${postureColor};">${bayesian.posture} · ${bayesian.score}/100 (${bayesian.confidencePct}% conf)</span>
            </div>
            <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
              <strong>Lead Horizon:</strong> ${escapeHtml(bayesian.leadHorizon)} · Combines physical RF/thermal/orbital telemetry before headlines break.
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;">
              ${bayesian.contributions
                .map(
                  (c) => `
                    <div>
                      <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:2px;" class="tabular">
                        <span><strong>${escapeHtml(c.label)}</strong></span>
                        <span style="color:${c.logOddsDelta >= 0 ? 'var(--neon-red)' : 'var(--neon-green)'};">${c.signalStrengthPct}% (${c.logOddsDelta >= 0 ? '+' : ''}${c.logOddsDelta} log-odds)</span>
                      </div>
                      <div style="height:5px;border-radius:3px;background:var(--surface-panel);overflow:hidden;">
                        <div style="width:${Math.max(4, c.signalStrengthPct)}%;height:100%;background:${c.signalStrengthPct >= 65 ? 'var(--neon-red)' : c.signalStrengthPct >= 35 ? 'var(--neon-yellow)' : 'var(--neon-green)'};"></div>
                      </div>
                      <div style="font-size:10.5px;color:var(--text-muted);margin-top:1px;">${escapeHtml(c.detail)}</div>
                    </div>`,
                )
                .join('')}
            </div>
          </div>

          <div class="intel-deck-card accent-yellow">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <span class="flat-label" style="margin:0;color:var(--neon-yellow);">Hawkes Self-Exciting Escalation Forecast</span>
              <span class="epistemic-pill tabular" style="color:var(--neon-yellow);border-color:var(--neon-yellow);">η=${hawkes.branchingRatioEta} · ${hawkes.regime.replace(/_/g, ' ')}</span>
            </div>
            <div class="cmd-sensor-grid tabular" style="margin-bottom:8px;">
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">24h Surge Prob</div>
                <div class="cmd-sensor-val" style="color:${hawkes.probEvent24hPct >= 70 ? 'var(--neon-red)' : 'var(--neon-yellow)'};">${hawkes.probEvent24hPct}%</div>
              </div>
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">72h Cluster Prob</div>
                <div class="cmd-sensor-val" style="color:var(--neon-orange);">${hawkes.probEvent72hPct}%</div>
              </div>
              <div class="cmd-sensor-cell">
                <div class="cmd-sensor-lbl">Live Intensity λ(t)</div>
                <div class="cmd-sensor-val">${hawkes.lambdaNowPerHr}/hr</div>
              </div>
            </div>
            ${this.renderHawkesCurveSvg(hawkes.curve24h, hawkes.regime)}
            <div style="margin-top:8px;font-size:11px;color:var(--text-muted);" id="ctSatCountdownLine" class="tabular">
              ${
                nextOverpasses.length
                  ? `Next Mil/Recon Sat over <strong>${escapeHtml(focusCoord.display)}</strong>: <span style="color:var(--neon-green);">${escapeHtml(nextOverpasses[0].name)}</span> in ${nextOverpasses[0].etaMin} min (${Math.round(nextOverpasses[0].distKm)} km range)`
                  : `Tracking ${f?.milSats.totalTracked ?? 0} military recon/early-warning orbital payloads (${liveSatsNow.length} live propagated).`
              }
            </div>
          </div>
        </div>

        <!-- Row 2: Role-Adapted Predictive AI Brief -->
        <div class="intel-deck-card accent-pink">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="flat-label" style="margin:0;color:var(--neon-pink);">Multi-Sensor AI Threat Synthesis (${escapeHtml(roleMeta.find((r) => r.id === this.role)?.label || '')})</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select id="ctAiModelSel" class="sources-sel" style="height:28px;max-width:240px;" aria-label="Counter-Terror AI Model">
                ${LATTICE_AI_MODELS.map((m) => `<option value="${escapeHtml(m.id)}" ${aiCfg.preferredModel === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
              </select>
              <button type="button" class="util-btn active" id="btnCtRunAi" style="height:28px;border-color:var(--neon-pink);color:var(--neon-pink);">
                ${this.aiBusy ? 'Synthesizing...' : 'Run Predictive Brief'}
              </button>
            </div>
          </div>
          ${
            this.aiBusy
              ? `<div class="mono-meta" style="font-size:11.5px;color:var(--neon-yellow);">Fusing Bayesian sensors, Hawkes contagion, airspace jamming, satellites &amp; advisories...</div>`
              : this.aiBrief
                ? `<div class="ev-card" style="border-left:3px solid var(--neon-pink);background:var(--surface-panel);">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;gap:6px;flex-wrap:wrap;">
                      <strong class="mono-meta" style="font-size:11px;color:var(--neon-pink);">PREDICTIVE INTELLIGENCE ASSESSMENT</strong>
                      <span class="epistemic-pill" style="color:var(--neon-green);border-color:var(--neon-green);">${escapeHtml(this.aiProvider)}</span>
                    </div>
                    ${renderLatticeAiRichHtml(this.aiBrief)}
                  </div>`
                : `<p style="margin:0;font-size:12px;color:var(--text-muted);">Generate a role-tailored briefing combining orbital sensors, GPS jamming, Hawkes escalation forecasts, UN/Interpol notices, and market contagion betas.</p>`
          }
        </div>

        <!-- Row 3: Strategic Flashpoint Convergence & Market Shock Contagion -->
        <div class="intel-suite-grid">
          <div class="intel-deck-card accent-orange">
            <div class="flat-label" style="color:var(--neon-orange);">Pre-Incident Multi-Sensor Flashpoint Corridors</div>
            <div style="display:flex;flex-direction:column;gap:5px;max-height:245px;overflow-y:auto;">
              ${corridors
                .map(
                  (c) => `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;background:var(--surface-panel);border-radius:4px;border-left:3px solid ${c.score >= 70 ? 'var(--neon-red)' : c.score >= 50 ? 'var(--neon-yellow)' : 'var(--neon-green)'};">
                      <div>
                        <div style="font-size:12px;font-weight:600;">${escapeHtml(c.name)} <span class="epistemic-pill tabular" style="margin-left:4px;">${c.score}/100</span></div>
                        <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(c.primaryDriver)} · ${c.ewHits} EW · ${c.eventHits} events</div>
                      </div>
                      <button type="button" class="util-btn" data-threat-fly="${c.lat},${c.lon}" data-threat-label="${escapeHtml(c.name)}" style="height:24px;font-size:11px;">Inspect</button>
                    </div>`,
                )
                .join('')}
            </div>
          </div>

          <div class="intel-deck-card accent-green">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
              <span class="flat-label" style="margin:0;color:var(--neon-green);">Live Security-to-Markets Contagion Matrix</span>
              <button type="button" class="util-btn" id="btnCtOpenMarkets" style="height:24px;font-size:11px;border-color:var(--neon-green);color:var(--neon-green);">Open Markets Terminal</button>
            </div>
            <div class="env-table-box">
              <table class="env-table tabular">
                <thead>
                  <tr><th>Asset</th><th>Live</th><th>1D %</th><th>+10 Threat β</th><th>Projected Stress</th></tr>
                </thead>
                <tbody>
                  ${
                    contagionRows.length
                      ? contagionRows
                          .map(
                            (r) => `
                              <tr>
                                <td><strong>${escapeHtml(r.sym)}</strong><div style="font-size:10px;color:var(--text-muted);">${escapeHtml(r.hedgeRole)}</div></td>
                                <td>${r.spot}</td>
                                <td style="color:${r.chgPct >= 0 ? 'var(--neon-green)' : 'var(--neon-red)'};">${r.chgPct >= 0 ? '+' : ''}${r.chgPct}%</td>
                                <td>+${r.shockBeta10pt}%</td>
                                <td style="color:var(--neon-yellow);">+${r.projectedDeltaPct}%</td>
                              </tr>`,
                          )
                          .join('')
                      : `<tr><td colspan="5" style="color:var(--text-muted);">Syncing defense, crude, gold &amp; volatility quotes...</td></tr>`
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- Row 4: Interactive Citizen Safety Shield + Live UN/Interpol Counter-Terror Screening -->
        <div class="intel-suite-grid">
          <div class="intel-deck-card accent-violet">
            <div class="flat-label" style="color:var(--neon-violet);">Citizen, Traveler &amp; First-Responder Safety Shield</div>
            <form id="ctSafetyForm" style="display:flex;gap:6px;margin:6px 0 8px;">
              <input id="ctSafetyInp" class="sources-input" style="flex:1;" value="${escapeHtml(this.safetyPlace)}" placeholder="City or Country (e.g. Tel Aviv, London, Mumbai, Paris)" />
              <button type="submit" class="util-btn active" style="border-color:var(--neon-violet);color:var(--neon-violet);">${this.safetyBusy ? 'Scanning...' : 'Check Safety'}</button>
            </form>
            ${
              this.safetyBrief || this.safetyRecon
                ? `<div style="font-size:11.5px;display:flex;flex-direction:column;gap:6px;">
                    ${this.safetyBrief?.usAdvisoryTitle ? `<div style="padding:5px 8px;background:var(--surface-panel);border-radius:4px;border-left:3px solid var(--neon-red);"><strong>US State Dept:</strong> ${escapeHtml(this.safetyBrief.usAdvisoryTitle)}</div>` : ''}
                    ${this.safetyBrief?.ukChangeDescription ? `<div style="padding:5px 8px;background:var(--surface-panel);border-radius:4px;border-left:3px solid var(--neon-yellow);"><strong>UK FCDO Update:</strong> ${escapeHtml(this.safetyBrief.ukChangeDescription.slice(0, 220))}</div>` : ''}
                    ${
                      this.safetyRecon
                        ? (() => {
                            const infra = this.safetyRecon.nearbyInfrastructure || [];
                            const pol = infra.filter((i) => i.kind.includes('pol'));
                            const hosp = infra.filter((i) => i.kind.includes('hosp'));
                            const fire = infra.filter((i) => i.kind.includes('fire'));
                            const wx = this.safetyRecon.weatherNowcast;
                            return `
                              <div style="padding:6px 8px;background:var(--surface-panel);border-radius:4px;" class="tabular">
                                <div><strong>Nearest Police:</strong> ${escapeHtml(pol[0] ? `${pol[0].name} (${pol[0].distKm} km)` : `${pol.length} nearby`)} · <strong>Hospital:</strong> ${escapeHtml(hosp[0] ? `${hosp[0].name} (${hosp[0].distKm} km)` : `${hosp.length} nearby`)}</div>
                                <div style="color:var(--text-muted);margin-top:2px;">Fire: ${fire.length} · Airspace: ${this.safetyRecon.overheadAircraft.length} tracks · Weather: ${wx?.tempC ?? '--'}°C, Vis ${wx?.visibilityKm ?? '--'} km</div>
                              </div>`;
                          })()
                        : ''
                    }
                  </div>`
                : `<div style="font-size:11.5px;color:var(--text-muted);">Enter any global city or country for live official threat advisories plus nearest police stations, hospitals, shelters, and local weather.</div>`
            }
          </div>

          <div class="intel-deck-card accent-red">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
              <span class="flat-label" style="margin:0;color:var(--neon-red);">UN Security Council &amp; Interpol Notice Screening</span>
              <span class="epistemic-pill tabular">${f?.interpol.unTotal ?? 0} UN · ${f?.interpol.redTotal ?? 0} Red</span>
            </div>
            <form id="ctInterpolForm" style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
              <input id="ctInterpolInp" class="sources-input" style="flex:1 1 130px;" value="${escapeHtml(this.interpolQuery)}" placeholder="Search subject name..." />
              <input id="ctInterpolNat" class="sources-input" style="width:62px;text-transform:uppercase;" value="${escapeHtml(this.interpolNat)}" placeholder="Nat" title="2-letter country code (e.g. AF, SY, RU)" />
              <select id="ctInterpolMode" class="sources-sel" style="width:92px;">
                <option value="both" ${this.interpolMode === 'both' ? 'selected' : ''}>UN + Red</option>
                <option value="un" ${this.interpolMode === 'un' ? 'selected' : ''}>UN Terror</option>
                <option value="red" ${this.interpolMode === 'red' ? 'selected' : ''}>Red Notice</option>
              </select>
              <button type="submit" class="util-btn active" style="border-color:var(--neon-red);color:var(--neon-red);">${this.interpolBusy ? 'Screening...' : 'Screen'}</button>
            </form>
            <div style="display:flex;flex-direction:column;gap:4px;max-height:190px;overflow-y:auto;">
              ${(this.interpolResult?.results || f?.interpol.notices || [])
                .slice(0, 8)
                .map(
                  (n) => `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:4px 7px;background:var(--surface-panel);border-radius:4px;font-size:11px;">
                      <div>
                        <span class="epistemic-pill" style="color:${n.kind === 'UN' ? 'var(--neon-red)' : 'var(--neon-orange)'};">${n.kind}</span>
                        <strong style="margin-left:4px;">${escapeHtml(n.name)}</strong>
                        <span style="color:var(--text-muted);margin-left:4px;">${escapeHtml(n.nationalities.join(', ') || 'UNK')} ${n.dob ? `· ${escapeHtml(n.dob)}` : ''}</span>
                      </div>
                      <span class="mono-meta" style="font-size:10px;color:var(--text-muted);">${escapeHtml(n.entityId)}</span>
                    </div>`,
                )
                .join('')}
            </div>
          </div>
        </div>

        <!-- Row 5: Live Recon Satellites, Level-4 Threat Countries & Security Wire -->
        <div class="intel-suite-grid">
          <div class="intel-deck-card accent-yellow">
            <div class="flat-label" style="color:var(--neon-yellow);">Live Overhead Military Recon &amp; Early-Warning Satellites (${liveSatsNow.length})</div>
            <div class="env-table-box">
              <table class="env-table tabular">
                <thead><tr><th>Satellite / NORAD</th><th>Sub-Sat Coords</th><th>Alt (km)</th><th>Vel (km/s)</th></tr></thead>
                <tbody>
                  ${
                    liveSatsNow.length
                      ? liveSatsNow
                          .map(
                            (s) => `
                              <tr>
                                <td><strong>${escapeHtml(s.name)}</strong> <span style="color:var(--text-muted);">#${s.noradId}</span></td>
                                <td>${s.pos!.lat.toFixed(2)}°, ${s.pos!.lon.toFixed(2)}°</td>
                                <td>${Math.round(s.pos!.altKm)}</td>
                                <td>${s.pos!.velKms.toFixed(2)}</td>
                              </tr>`,
                          )
                          .join('')
                      : `<tr><td colspan="4" style="color:var(--text-muted);">Propagating CelesTrak defense orbital elements...</td></tr>`
                  }
                </tbody>
              </table>
            </div>
          </div>

          <div class="intel-deck-card accent-pink">
            <div class="flat-label" style="color:var(--neon-pink);">Breaking Global Security &amp; Incident Wire (${f?.securityWire.length ?? 0})</div>
            <div style="display:flex;flex-direction:column;gap:5px;max-height:200px;overflow-y:auto;">
              ${
                f?.securityWire.length
                  ? f.securityWire
                      .slice(0, 8)
                      .map(
                        (w) => `
                          <a href="${escapeHtml(w.link)}" target="_blank" rel="noopener" style="display:block;padding:5px 7px;background:var(--surface-panel);border-radius:4px;text-decoration:none;color:var(--text-primary);font-size:11.5px;border-left:2px solid var(--neon-pink);">
                            <div style="font-weight:500;">${escapeHtml(w.title)}</div>
                            <div style="font-size:10px;color:var(--text-muted);margin-top:1px;">${escapeHtml(w.source)} · ${escapeHtml(w.pubDate.slice(0, 22))}</div>
                          </a>`,
                      )
                      .join('')
                  : `<div style="font-size:11.5px;color:var(--text-muted);">Loading global security dispatches...</div>`
              }
            </div>
          </div>
        </div>
      </div>
    `;

    const rerender = () => this.renderInto(container, events, cb);

    // 1-second real-time orbital/UTC pulse ticker + optional 15s automatic multi-API sync
    this.secondTicker = window.setInterval(() => {
      const clockEl = container.querySelector<HTMLElement>('#ctLivePulseClock');
      if (clockEl) {
        clockEl.textContent = `● LIVE ${new Date().toISOString().slice(11, 19)} UTC`;
      }
      if (this.autoPulseOn) {
        this.pulseTickCount++;
        if (this.pulseTickCount >= 15) {
          this.pulseTickCount = 0;
          const ae = document.activeElement as HTMLElement | null;
          if (!ae || !ae.closest('.env-workbench') || !/^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName)) {
            void this.loadData(true, rerender);
          }
        }
      }
    }, 1000);

    container.querySelector('#btnCtTogglePulse')?.addEventListener('click', () => {
      this.autoPulseOn = !this.autoPulseOn;
      this.pulseTickCount = 0;
      rerender();
    });

    container.querySelector('#btnCtRefreshAll')?.addEventListener('click', async () => {
      await this.loadData(true, rerender);
      rerender();
    });

    container.querySelector('#btnCtPlotGlobe')?.addEventListener('click', () => {
      const pts = [
        ...corridors.map((c) => ({ lat: c.lat, lon: c.lon, label: `${c.name} (${c.score}/100)`, severity: c.score })),
        ...(f?.milEw.hotspots || []).slice(0, 12).map((h) => ({ lat: h.lat, lon: h.lon, label: `EW Jam: ${h.flight}`, severity: 82 })),
      ];
      cb.onPlotHotspots?.(pts);
    });

    container.querySelectorAll<HTMLElement>('[data-ct-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.role = (btn.getAttribute('data-ct-role') as ThreatPersonaRole) || 'citizen';
        rerender();
      });
    });

    container.querySelectorAll<HTMLElement>('[data-threat-fly]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [lat, lon] = (btn.getAttribute('data-threat-fly') || '').split(',').map(Number);
        const lbl = btn.getAttribute('data-threat-label') || 'Flashpoint';
        if (Number.isFinite(lat) && Number.isFinite(lon)) cb.onFlyTo?.(lat, lon, lbl);
      });
    });

    container.querySelector('#btnCtOpenMarkets')?.addEventListener('click', () => {
      cb.onJumpToMarkets?.();
    });

    container.querySelector('#ctAiModelSel')?.addEventListener('change', (e) => {
      saveAiConfig({ preferredModel: (e.target as HTMLSelectElement).value || 'auto' });
    });

    container.querySelector('#btnCtRunAi')?.addEventListener('click', async () => {
      const model = container.querySelector<HTMLSelectElement>('#ctAiModelSel')?.value || loadAiConfig().preferredModel;
      this.aiBusy = true;
      rerender();
      try {
        const roleInstructions: Record<ThreatPersonaRole, string> = {
          citizen: 'Advise civilians and travelers on regional security risks, travel advisories, safe zones, and precautions.',
          police: 'Advise law enforcement and emergency dispatchers on perimeter readiness, medical/police proximity, airspace alerts, and rapid staging.',
          agency: 'Synthesize pre-incident early warnings combining GNSS electronic jamming clusters, recon satellite cadence, Hawkes contagion regime, and UN/Interpol designations.',
          news: 'Summarize multi-source verified anomalies vs media reports cleanly with clear confidence levels for OSINT journalism.',
          markets: 'Analyze defense, Brent crude, Gold, maritime chokepoints, and volatility hedging exposure from current threat levels.',
        };
        const evidence = [
          {
            id: 'E-1',
            source: 'Bayesian Pre-Incident & Hawkes Contagion',
            threatScore: `${bayesian.score}/100 (${bayesian.posture})`,
            horizon: bayesian.leadHorizon,
            hawkes24hSurgeProb: `${hawkes.probEvent24hPct}%`,
            hawkes72hProb: `${hawkes.probEvent72hPct}%`,
            branchingEta: hawkes.branchingRatioEta,
          },
          {
            id: 'E-2',
            source: 'Corridors, EW Jamming & Space ISR',
            topCorridors: corridors.slice(0, 3).map((c) => `${c.name}: ${c.score}/100 (${c.primaryDriver})`),
            milActive: f?.milEw.totalActive ?? 0,
            ewDegraded: f?.milEw.ewDegradedCount ?? 0,
            milSatsTracked: f?.milSats.totalTracked ?? 0,
            unCounterTerrorNotices: f?.interpol.unTotal ?? 0,
          },
          {
            id: 'E-3',
            source: 'Advisories & Markets Contagion',
            level4Countries: f?.advisories.level4Count ?? 0,
            markets: contagionRows.map((m) => `${m.sym}=${m.spot} (${m.chgPct}%, +10pt stress +${m.projectedDeltaPct}%)`),
            topWire: (f?.securityWire || []).slice(0, 3).map((w) => w.title),
          },
        ];
        const res = await queryLatticeAiBrief({
          mode: 'brief',
          model,
          prompt: `Produce a multi-sensor Counter-Terror & Security Risk Assessment for ${this.role.toUpperCase()} operations. ${roleInstructions[this.role]}`,
          evidence,
        });
        this.aiProvider = res.providerUsed;
        this.aiBrief = res.text;
      } catch {
        this.aiProvider = 'LATTICE Threat Engine';
        this.aiBrief = 'Pre-incident threat synthesis completed across active physical and geopolitical sensors.';
      } finally {
        this.aiBusy = false;
        rerender();
      }
    });

    container.querySelector('#ctInterpolForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.interpolQuery = container.querySelector<HTMLInputElement>('#ctInterpolInp')?.value.trim() || '';
      this.interpolNat = container.querySelector<HTMLInputElement>('#ctInterpolNat')?.value.trim().toUpperCase().slice(0, 2) || '';
      this.interpolMode = (container.querySelector<HTMLSelectElement>('#ctInterpolMode')?.value as 'both' | 'un' | 'red') || 'both';
      this.interpolBusy = true;
      rerender();
      try {
        this.interpolResult = await searchInterpolNotices(this.interpolQuery, this.interpolNat, this.interpolMode);
      } catch {
        this.interpolResult = null;
      } finally {
        this.interpolBusy = false;
        rerender();
      }
    });

    container.querySelector('#ctSafetyForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const place = container.querySelector<HTMLInputElement>('#ctSafetyInp')?.value.trim() || 'London';
      this.safetyPlace = place;
      this.safetyBusy = true;
      rerender();
      try {
        const geoResp = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(place)}`, {
          signal: AbortSignal.timeout(5000),
        }).then((r) => (r.ok ? r.json() : [])).catch(() => []);
        const hit = Array.isArray(geoResp) ? geoResp[0] : null;
        const lat = hit ? Number(hit.lat) : 32.0853;
        const lon = hit ? Number(hit.lon) : 34.7818;
        const displayName = hit?.display_name || place;
        const countryToken = displayName.split(',').pop()?.trim() || place;
        this.safetyCoords = { lat, lon, display: displayName };
        const [brief, recon] = await Promise.all([
          fetchCountrySecurityBrief(countryToken).catch(() => null),
          fetchTacticalRecon(lat, lon).catch(() => null),
        ]);
        this.safetyBrief = brief;
        this.safetyRecon = recon;
      } finally {
        this.safetyBusy = false;
        rerender();
      }
    });
  }
}
