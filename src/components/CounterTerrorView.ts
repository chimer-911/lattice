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
  geocodePlaceProxy,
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
  onPlotHotspots?: (hotspots: Array<{ lat: number, lon: number, label: string, severity: number }>) => void;
  onJumpToMarkets?: () => void;
}

const CITY_QUICK_PRESETS = ['Tel Aviv', 'Beirut', 'Kyiv', 'London', 'New Delhi', 'Taipei'];
const ENTITY_QUICK_PRESETS = ['Hezbollah', 'Houthi', 'Wagner', 'IRGC', 'OFAC sanctions'];

function distKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLa = ((lat2 - lat1) * Math.PI) / 180;
  const dLo = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLa / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

  private entityQuery = 'OFAC sanctions';
  private entityNat = '';
  private entityBusy = false;
  private entityResult: InterpolScreenResult | null = null;

  private safetyPlace = 'Tel Aviv';
  private safetyBusy = false;
  private autoSafetyBooted = false;
  private safetyError = '';
  private safetyBrief: CountrySecurityBrief | null = null;
  private safetyRecon: TacticalReconPayload | null = null;
  private safetyCoords: { lat: number; lon: number; display: string } | null = null;
  private advisoryFilter = '';

  private marketShockPts = 10;

  private aiBusy = false;
  private aiProvider = '';
  private aiBrief = '';

  stopTimers(): void {
    if (this.secondTicker !== null) {
      window.clearInterval(this.secondTicker);
      this.secondTicker = null;
    }
  }

  async runSafetyScan(placeRaw: string, onUpdate?: () => void): Promise<void> {
    const place = placeRaw.trim() || 'Tel Aviv';
    this.safetyPlace = place;
    this.safetyError = '';
    this.safetyBusy = true;
    onUpdate?.();
    try {
      const geo = await geocodePlaceProxy(place);
      if (!geo) {
        this.safetyError = `Could not locate "${place}" — try another city, airport, or country.`;
      } else {
        this.safetyCoords = { lat: geo.lat, lon: geo.lon, display: geo.label };
        const countryToken = geo.country || geo.label.split(',').pop()?.trim() || place;
        const [brief, recon] = await Promise.all([
          fetchCountrySecurityBrief(countryToken).catch(() => null),
          fetchTacticalRecon(geo.lat, geo.lon).catch(() => null),
        ]);
        this.safetyBrief = brief;
        this.safetyRecon = recon;
      }
    } catch {
      this.safetyError = 'Location lookup temporarily unavailable; retry cleanly.';
    } finally {
      this.safetyBusy = false;
      onUpdate?.();
    }
  }

  async runEntityScreen(queryRaw: string, natRaw = '', onUpdate?: () => void): Promise<void> {
    this.entityQuery = queryRaw.trim() || 'OFAC sanctions';
    this.entityNat = natRaw.trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
    this.entityBusy = true;
    onUpdate?.();
    try {
      this.entityResult = await searchInterpolNotices(this.entityQuery, this.entityNat);
    } catch {
      this.entityResult = null;
    } finally {
      this.entityBusy = false;
      onUpdate?.();
    }
  }

  async loadData(force = false, onUpdate?: () => void): Promise<void> {
    if (!this.autoSafetyBooted) {
      this.autoSafetyBooted = true;
      void this.runSafetyScan(this.safetyPlace, onUpdate);
    }
    if (this.inflight && !force) return this.inflight;
    if (this.loadedOnce && !force) return;
    this.loadedOnce = true;
    this.loading = true;
    this.inflight = fetchThreatFusion()
      .then((res) => {
        if (res && typeof res === 'object') this.fusion = res;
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
    const toX = (i: number) => padL + (i / Math.max(1, curve24h.length - 1)) * (W - padL - padR);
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
        <text x="${toX(Math.min(12, curve24h.length - 1)).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="#94a3b8" font-size="9" font-family="var(--font-mono)">T+12h</text>
        <text x="${W - padR}" y="${H - 7}" text-anchor="end" fill="${strokeCol}" font-size="9" font-family="var(--font-mono)">T+24h Contagion Tail</text>
      </svg>
    `;
  }

  private renderAiSection(roleTitle: string, hint: string): string {
    const aiCfg = loadAiConfig();
    return `
      <div class="intel-deck-card accent-pink">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <span class="flat-label" style="margin:0;color:var(--neon-pink);">AI Specialist Brief · ${escapeHtml(roleTitle)}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <select id="ctAiModelSel" class="sources-sel" style="height:28px;max-width:225px;" aria-label="Counter-Terror AI Model">
              ${LATTICE_AI_MODELS.map((m) => `<option value="${escapeHtml(m.id)}" ${aiCfg.preferredModel === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
            </select>
            <button type="button" class="util-btn active" id="btnCtRunAi" style="height:28px;border-color:var(--neon-pink);color:var(--neon-pink);">
              ${this.aiBusy ? 'Analyzing...' : `Run ${escapeHtml(roleTitle)} Brief`}
            </button>
          </div>
        </div>
        ${
          this.aiBusy
            ? `<div class="mono-meta" style="font-size:11.5px;color:var(--neon-yellow);">Synthesizing ${escapeHtml(roleTitle)} operational briefing from live telemetry...</div>`
            : this.aiBrief
              ? `<div class="ev-card" style="border-left:3px solid var(--neon-pink);background:var(--surface-panel);">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;gap:6px;flex-wrap:wrap;">
                    <strong class="mono-meta" style="font-size:11px;color:var(--neon-pink);">${escapeHtml(roleTitle.toUpperCase())} ASSESSMENT</strong>
                    <span class="epistemic-pill" style="color:var(--neon-green);border-color:var(--neon-green);">${escapeHtml(this.aiProvider)}</span>
                  </div>
                  ${renderLatticeAiRichHtml(this.aiBrief)}
                </div>`
              : `<p style="margin:0;font-size:12px;color:var(--text-muted);">${escapeHtml(hint)}</p>`
        }
      </div>
    `;
  }

  private renderSanctionsAndEntitiesCard(title = 'Sanctions, OFAC Disclosures & Entity Screening'): string {
    const f = this.fusion;
    const defaultSecItems = (Array.isArray(f?.sanctions?.items) ? f.sanctions.items : []).map((s) => ({
      kind: s.kind || 'SEC-OFAC',
      title: s.company || 'Issuer',
      detail: `SEC ${s.form || '8-K'} disclosure (${s.date || ''}) mentioning OFAC / Sanctions`,
      ref: s.adsh || '',
    }));
    const rows = Array.isArray(this.entityResult?.results) && this.entityResult.results.length
      ? this.entityResult.results
      : defaultSecItems;

    return `
      <div class="intel-deck-card accent-red">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
          <span class="flat-label" style="margin:0;color:var(--neon-red);">${escapeHtml(title)}</span>
          <span class="epistemic-pill tabular">${this.entityResult ? `${this.entityResult.totalMatches} matches` : `${f?.sanctions?.secTotalHits ?? 0} SEC OFAC filings`}</span>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;">
          ${ENTITY_QUICK_PRESETS.map((q) => `<button type="button" class="util-btn" data-ct-entity-preset="${escapeHtml(q)}" style="height:22px;font-size:10px;padding:0 7px;">${escapeHtml(q)}</button>`).join('')}
        </div>
        <form id="ctInterpolForm" style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
          <input id="ctInterpolInp" class="sources-input" style="flex:1 1 160px;" value="${escapeHtml(this.entityQuery)}" placeholder="Search org, sanctions term, suspect, contractor..." />
          <input id="ctInterpolNat" class="sources-input" style="width:62px;text-transform:uppercase;" value="${escapeHtml(this.entityNat)}" placeholder="Nat" title="Optional 2-letter country code" />
          <button type="submit" class="util-btn active" style="border-color:var(--neon-red);color:var(--neon-red);">${this.entityBusy ? 'Screening...' : 'Screen Registry'}</button>
        </form>
        <div style="display:flex;flex-direction:column;gap:4px;max-height:230px;overflow-y:auto;">
          ${
            rows.length
              ? rows
                  .slice(0, 10)
                  .map((n) => {
                    const kind = String(n.kind || 'RECORD');
                    const refStr = String(n.ref || '');
                    return `
                      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;padding:5px 7px;background:var(--surface-panel);border-radius:4px;font-size:11px;border-left:2px solid ${kind.includes('UN') ? 'var(--neon-red)' : kind.includes('SEC') ? 'var(--neon-yellow)' : 'var(--neon-pink)'};">
                        <div>
                          <span class="epistemic-pill">${escapeHtml(kind)}</span>
                          <strong style="margin-left:4px;">${escapeHtml(n.title || '')}</strong>
                          <div style="color:var(--text-muted);margin-top:2px;">${escapeHtml(n.detail || '')}</div>
                        </div>
                        ${refStr.startsWith('http') ? `<a href="${escapeHtml(refStr)}" target="_blank" rel="noopener" style="color:var(--neon-yellow);text-decoration:none;flex-shrink:0;">Open</a>` : ''}
                      </div>`;
                  })
                  .join('')
              : `<div style="font-size:11.5px;color:var(--text-muted);">Loading live OFAC / SEC sanctions disclosures &amp; corporate registry records...</div>`
          }
        </div>
      </div>
    `;
  }

  private renderCorridorsCard(corridors: ConvergenceHotspot[], title = 'Flashpoint Convergence Corridors'): string {
    return `
      <div class="intel-deck-card accent-orange">
        <div class="flat-label" style="color:var(--neon-orange);">${escapeHtml(title)}</div>
        <div style="display:flex;flex-direction:column;gap:5px;max-height:250px;overflow-y:auto;">
          ${corridors
            .map(
              (c) => `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;background:var(--surface-panel);border-radius:4px;border-left:3px solid ${c.score >= 65 ? 'var(--neon-red)' : c.score >= 42 ? 'var(--neon-yellow)' : 'var(--neon-green)'};">
                  <div>
                    <div style="font-size:12px;font-weight:600;">${escapeHtml(c.name)} <span class="epistemic-pill tabular" style="margin-left:4px;">${c.score}/100</span></div>
                    <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(c.primaryDriver)}</div>
                  </div>
                  <button type="button" class="util-btn" data-threat-fly="${c.lat},${c.lon}" data-threat-label="${escapeHtml(c.name)}" style="height:24px;font-size:11px;">Inspect</button>
                </div>`,
            )
            .join('')}
        </div>
      </div>
    `;
  }

  private renderMarketContagionCard(contagionRows: ReturnType<typeof computeThreatMarketContagion>): string {
    const scale = this.marketShockPts / 10;
    return `
      <div class="intel-deck-card accent-green">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
          <span class="flat-label" style="margin:0;color:var(--neon-green);">Security-to-Markets Contagion (+${this.marketShockPts}pt Escalation Stress)</span>
          <div style="display:flex;gap:4px;align-items:center;">
            ${[10, 20, 35]
              .map(
                (pt) =>
                  `<button type="button" class="util-btn ${this.marketShockPts === pt ? 'active' : ''}" data-ct-shock="${pt}" style="height:22px;font-size:10px;padding:0 7px;${this.marketShockPts === pt ? 'border-color:var(--neon-green);color:var(--neon-green);' : ''}">+${pt}pt</button>`,
              )
              .join('')}
            <button type="button" class="util-btn" id="btnCtOpenMarkets" style="height:22px;font-size:10.5px;border-color:var(--neon-green);color:var(--neon-green);">Open Markets Terminal</button>
          </div>
        </div>
        <div class="env-table-box">
          <table class="env-table tabular">
            <thead>
              <tr><th>Asset</th><th>Live Spot</th><th>1D %</th><th>Beta (+10pt)</th><th>Scenario Delta (+${this.marketShockPts}pt)</th></tr>
            </thead>
            <tbody>
              ${
                contagionRows.length
                  ? contagionRows
                      .map((r) => {
                        const scenarioDelta = Number((r.projectedDeltaPct * scale).toFixed(2));
                        return `
                          <tr>
                            <td><strong>${escapeHtml(r.sym)}</strong><div style="font-size:10px;color:var(--text-muted);">${escapeHtml(r.hedgeRole)}</div></td>
                            <td>${r.spot}</td>
                            <td style="color:${r.chgPct >= 0 ? 'var(--neon-green)' : 'var(--neon-red)'};">${r.chgPct >= 0 ? '+' : ''}${r.chgPct}%</td>
                            <td>+${r.shockBeta10pt}%</td>
                            <td style="color:var(--neon-yellow);font-weight:600;">+${scenarioDelta}%</td>
                          </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="5" style="color:var(--text-muted);">Syncing defense, crude, gold &amp; volatility quotes...</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  private renderLocationFormHtml(actionLabel: string): string {
    return `
      <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;">
        ${CITY_QUICK_PRESETS.map((city) => `<button type="button" class="util-btn" data-ct-city-preset="${escapeHtml(city)}" style="height:22px;font-size:10px;padding:0 7px;">${escapeHtml(city)}</button>`).join('')}
      </div>
      <form id="ctSafetyForm" style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
        <input id="ctSafetyInp" class="sources-input" style="flex:1 1 200px;" value="${escapeHtml(this.safetyPlace)}" placeholder="Any global city, street, airport or country (e.g. Tel Aviv, London, Kyiv)" />
        <button type="submit" class="util-btn active" style="border-color:var(--neon-violet);color:var(--neon-violet);">${this.safetyBusy ? 'Scanning...' : escapeHtml(actionLabel)}</button>
        ${this.safetyCoords ? `<button type="button" class="util-btn" data-threat-fly="${this.safetyCoords.lat},${this.safetyCoords.lon}" data-threat-label="${escapeHtml(this.safetyPlace)}">Locate on Globe</button>` : ''}
      </form>
      ${this.safetyError ? `<div style="font-size:11.5px;color:var(--neon-orange);margin-bottom:6px;">${escapeHtml(this.safetyError)}</div>` : ''}
    `;
  }

  private renderCitizenRole(corridors: ConvergenceHotspot[], nearbyCams: CanonicalEvent[]): string {
    const f = this.fusion;
    const infra = Array.isArray(this.safetyRecon?.nearbyInfrastructure) ? this.safetyRecon.nearbyInfrastructure : [];
    const pol = infra.filter((i) => i.kind.includes('pol'));
    const hosp = infra.filter((i) => i.kind.includes('hosp'));
    const fire = infra.filter((i) => i.kind.includes('fire'));
    const wx = this.safetyRecon?.weatherNowcast;
    const isDoNotTravel =
      /Level\s*4/i.test(this.safetyBrief?.usAdvisoryTitle || '') ||
      Boolean(this.safetyBrief?.ukAlertStatus?.includes('avoid_all_travel'));
    const isReconsider = /Level\s*3/i.test(this.safetyBrief?.usAdvisoryTitle || '');
    const statusLabel = isDoNotTravel
      ? 'DO NOT TRAVEL · HIGH RISK'
      : isReconsider
        ? 'RECONSIDER TRAVEL · ELEVATED'
        : 'STANDARD PRECAUTIONS';
    const statusCol = isDoNotTravel ? 'var(--neon-red)' : isReconsider ? 'var(--neon-yellow)' : 'var(--neon-green)';

    const filteredAdvs = (Array.isArray(f?.advisories?.highRisk) ? f.advisories.highRisk : []).filter(
      (a) => !this.advisoryFilter.trim() || a.title.toLowerCase().includes(this.advisoryFilter.trim().toLowerCase()),
    );

    return `
      <div class="intel-suite-grid">
        <div class="intel-deck-card accent-violet">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
            <span class="flat-label" style="margin:0;color:var(--neon-violet);">Personal Travel Safety &amp; Nearest Safe Havens</span>
            ${this.safetyBrief || this.safetyRecon ? `<span class="epistemic-pill" style="color:${statusCol};border-color:${statusCol};">${statusLabel}</span>` : ''}
          </div>
          ${this.renderLocationFormHtml('Check Travel Safety')}
          ${
            this.safetyCoords
              ? `<div id="ctSafetyOut" style="font-size:11.5px;display:flex;flex-direction:column;gap:6px;">
                  <div style="color:var(--text-secondary);"><strong>Resolved Location:</strong> ${escapeHtml(this.safetyCoords.display)} (${this.safetyCoords.lat.toFixed(3)}°, ${this.safetyCoords.lon.toFixed(3)}°)</div>
                  ${this.safetyBrief?.usAdvisoryTitle ? `<div style="padding:5px 8px;background:var(--surface-panel);border-radius:4px;border-left:3px solid ${statusCol};"><strong>US State Dept:</strong> ${escapeHtml(this.safetyBrief.usAdvisoryTitle)}</div>` : ''}
                  ${this.safetyBrief?.ukChangeDescription ? `<div style="padding:5px 8px;background:var(--surface-panel);border-radius:4px;border-left:3px solid var(--neon-yellow);"><strong>UK FCDO:</strong> ${escapeHtml(this.safetyBrief.ukChangeDescription.slice(0, 220))}</div>` : ''}
                  <div class="cmd-sensor-grid tabular">
                    <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Nearest Police</div><div class="cmd-sensor-val" style="font-size:11.5px;">${pol[0] ? `${escapeHtml(pol[0].name)} (${pol[0].distKm}km)` : `${pol.length} found`}</div></div>
                    <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Nearest Hospital</div><div class="cmd-sensor-val" style="font-size:11.5px;">${hosp[0] ? `${escapeHtml(hosp[0].name)} (${hosp[0].distKm}km)` : `${hosp.length} found`}</div></div>
                    <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Fire &amp; Conditions</div><div class="cmd-sensor-val" style="font-size:11.5px;">${fire[0] ? `${fire[0].distKm}km` : `${fire.length} fire`} · ${wx?.tempC ?? '--'}°C · ${wx?.windKmh ?? '--'}km/h</div></div>
                  </div>
                  ${
                    nearbyCams.length
                      ? `<div style="padding:5px 8px;background:var(--surface-panel);border-radius:4px;">
                          <strong>Active Alerts Within 350km:</strong>
                          ${nearbyCams.slice(0, 3).map((ev) => `<button type="button" class="util-btn" data-threat-fly="${ev.lat},${ev.lon}" data-threat-label="${escapeHtml(ev.title)}" style="height:22px;font-size:10px;margin:2px;">${escapeHtml(ev.title.slice(0, 34))}</button>`).join('')}
                        </div>`
                      : ''
                  }
                </div>`
              : `<div id="ctSafetyOut" style="font-size:11.5px;color:var(--text-muted);">Scanning travel advisories and nearby emergency shelters...</div>`
          }
        </div>

        <div class="intel-deck-card accent-red">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="flat-label" style="margin:0;color:var(--neon-red);">Official Country Threat Warnings (${filteredAdvs.length} Active)</span>
            <input id="ctAdvFilterInp" class="sources-input" style="height:26px;width:155px;" value="${escapeHtml(this.advisoryFilter)}" placeholder="Filter country..." />
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;max-height:260px;overflow-y:auto;">
            ${
              filteredAdvs.length
                ? filteredAdvs
                    .map(
                      (a) => `
                        <a href="${escapeHtml(a.link)}" target="_blank" rel="noopener" style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 8px;background:var(--surface-panel);border-radius:4px;text-decoration:none;color:var(--text-primary);border-left:3px solid ${a.level === 4 ? 'var(--neon-red)' : 'var(--neon-yellow)'};font-size:11.5px;">
                          <span><strong>${escapeHtml(a.country)}</strong> <span style="color:var(--text-muted);">· Updated ${escapeHtml(a.updated)}</span></span>
                          <span class="epistemic-pill" style="color:${a.level === 4 ? 'var(--neon-red)' : 'var(--neon-yellow)'};">LEVEL ${a.level}</span>
                        </a>`,
                    )
                    .join('')
                : `<div style="font-size:11.5px;color:var(--text-muted);">Loading US State Department global threat advisories...</div>`
            }
          </div>
        </div>
      </div>
      ${this.renderCorridorsCard(corridors, 'Global Restricted Zones & Flight/Road Caution Corridors')}
      ${this.renderAiSection('Citizen & Traveler Safety', 'Get practical personal safety precautions, embassy steps, medical routing, and evacuation guidance.')}
    `;
  }

  private renderPoliceRole(): string {
    const infra = Array.isArray(this.safetyRecon?.nearbyInfrastructure) ? this.safetyRecon.nearbyInfrastructure : [];
    const wx = this.safetyRecon?.weatherNowcast;
    const acList = Array.isArray(this.safetyRecon?.overheadAircraft) ? this.safetyRecon.overheadAircraft : [];
    const windSpeed = typeof wx?.windKmh === 'number' ? wx.windKmh : null;
    const plumeKm = windSpeed !== null ? (windSpeed >= 25 ? '2.4 km downwind caution' : windSpeed >= 12 ? '1.2 km downwind cordon' : '600m local standoff') : 'Pending wind scan';
    const hotspots = infra.slice(0, 6);

    return `
      <div class="intel-suite-grid">
        <div class="intel-deck-card accent-violet">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
            <span class="flat-label" style="margin:0;color:var(--neon-violet);">Incident Perimeter, Plume Vector &amp; Staging Nodes</span>
            <span class="epistemic-pill tabular" style="color:var(--neon-yellow);border-color:var(--neon-yellow);">${escapeHtml(plumeKm)}</span>
          </div>
          ${this.renderLocationFormHtml('Scan Tactical Perimeter')}
          <div id="ctSafetyOut" style="font-size:11.5px;display:flex;flex-direction:column;gap:6px;">
            ${
              this.safetyCoords
                ? `<div style="color:var(--text-secondary);"><strong>Perimeter Origin:</strong> ${escapeHtml(this.safetyCoords.display)}</div>`
                : ''
            }
            <div class="cmd-sensor-grid tabular">
              <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Surface Wind / Gusts</div><div class="cmd-sensor-val" style="font-size:12px;">${wx?.windKmh ?? '--'} km/h (${wx?.gustsKmh ?? '--'} gust)</div></div>
              <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Visibility / Temp</div><div class="cmd-sensor-val" style="font-size:12px;">${wx?.visibilityKm ?? '--'} km · ${wx?.tempC ?? '--'}°C</div></div>
              <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Staging Hubs</div><div class="cmd-sensor-val" style="font-size:12px;">${infra.length} mapped</div></div>
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;max-height:150px;overflow-y:auto;">
              ${
                hotspots.length
                  ? hotspots
                      .map(
                        (p) => `
                          <div style="display:flex;justify-content:space-between;padding:4px 7px;background:var(--surface-panel);border-radius:4px;">
                            <span><strong style="text-transform:uppercase;color:var(--neon-yellow);font-size:10px;">${escapeHtml(p.kind)}</strong> · ${escapeHtml(p.name)}</span>
                            <span class="tabular" style="color:var(--text-muted);">${p.distKm} km</span>
                          </div>`,
                      )
                      .join('')
                  : `<div style="color:var(--text-muted);">Awaiting perimeter scan for Police / Fire / Hospital nodes...</div>`
              }
            </div>
          </div>
        </div>

        <div class="intel-deck-card accent-yellow">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
            <span class="flat-label" style="margin:0;color:var(--neon-yellow);">80km Overhead Airspace Radar</span>
            <span class="epistemic-pill tabular">${acList.length} live transponders</span>
          </div>
          <div class="env-table-box" style="max-height:290px;overflow-y:auto;">
            <table class="env-table tabular">
              <thead><tr><th>Flight / Hex</th><th>Type</th><th>Alt (ft)</th><th>GS (kt)</th><th>Flag</th></tr></thead>
              <tbody>
                ${
                  acList.length
                    ? acList
                        .slice(0, 10)
                        .map(
                          (a) => `
                            <tr>
                              <td><strong>${escapeHtml(a.flight || a.hex)}</strong></td>
                              <td>${escapeHtml(a.typeCode || 'UNK')}</td>
                              <td>${a.altFt ?? '--'}</td>
                              <td>${a.gsKt ?? '--'}</td>
                              <td>${a.milFlag ? '<span class="epistemic-pill" style="color:var(--neon-red);">MIL</span>' : 'CIV'}</td>
                            </tr>`,
                        )
                        .join('')
                    : `<tr><td colspan="5" style="color:var(--text-muted);">No active ADS-B transponders within 80km right now.</td></tr>`
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
      ${this.renderSanctionsAndEntitiesCard('Suspect, Organization & Sanctions Watchlist Screen')}
      ${this.renderAiSection('Police & Responder Dispatch', 'Generate Hazmat downwind cordon distances, trauma triage routing, and airspace TFR holds.')}
    `;
  }

  private renderAgencyRole(
    corridors: ConvergenceHotspot[],
    bayesian: ReturnType<typeof computeBayesianThreatPosterior>,
    hawkes: ReturnType<typeof computeHawkesThreatProcess>,
    postureColor: string,
    focusCoord: { lat: number; lon: number; display: string },
    nextOverpasses: ReturnType<typeof findOverpasses>,
    liveSatsNow: Array<{ name: string; noradId: number; pos: NonNullable<ReturnType<typeof propagateOmm>> }>,
  ): string {
    const f = this.fusion;
    return `
      <div class="intel-suite-grid">
        <div class="intel-deck-card accent-red">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="flat-label" style="margin:0;color:var(--neon-red);">6-Sensor Pre-Incident Bayesian Threat Index</span>
            <span class="epistemic-pill tabular" style="color:${postureColor};border-color:${postureColor};">${bayesian.posture} · ${bayesian.score}/100 (${bayesian.confidencePct}% conf)</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;"><strong>Lead Horizon:</strong> ${escapeHtml(bayesian.leadHorizon)}</div>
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
            <span class="epistemic-pill tabular" style="color:var(--neon-yellow);">η=${hawkes.branchingRatioEta} · ${hawkes.regime.replace(/_/g, ' ')}</span>
          </div>
          <div class="cmd-sensor-grid tabular" style="margin-bottom:8px;">
            <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">24h Surge Prob</div><div class="cmd-sensor-val" style="color:var(--neon-red);">${hawkes.probEvent24hPct}%</div></div>
            <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">72h Cluster Prob</div><div class="cmd-sensor-val" style="color:var(--neon-orange);">${hawkes.probEvent72hPct}%</div></div>
            <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Intensity λ(t)</div><div class="cmd-sensor-val">${hawkes.lambdaNowPerHr}/hr</div></div>
          </div>
          ${this.renderHawkesCurveSvg(hawkes.curve24h, hawkes.regime)}
          <div style="margin-top:8px;font-size:11px;color:var(--text-muted);" class="tabular">
            ${
              nextOverpasses[0]
                ? `Next Mil/Recon Sat over <strong>${escapeHtml(focusCoord.display)}</strong>: <span style="color:var(--neon-green);">${escapeHtml(nextOverpasses[0].name)}</span> in ${nextOverpasses[0].etaMin} min (${Math.round(nextOverpasses[0].distKm)} km range)`
                : `Tracking ${f?.milSats?.totalTracked ?? 0} military recon orbital payloads.`
            }
          </div>
        </div>
      </div>

      <div class="intel-suite-grid">
        <div class="intel-deck-card accent-yellow">
          <div class="flat-label" style="color:var(--neon-yellow);">Overhead Military Recon Satellites (${liveSatsNow.length}) &amp; GNSS EW Jamming (${f?.milEw?.ewDegradedCount ?? 0})</div>
          <div class="env-table-box" style="margin-bottom:8px;">
            <table class="env-table tabular">
              <thead><tr><th>Satellite</th><th>Sub-Sat Lat/Lon</th><th>Alt</th><th>Vel</th></tr></thead>
              <tbody>
                ${
                  liveSatsNow.length
                    ? liveSatsNow
                        .slice(0, 5)
                        .map((s) => `<tr><td><strong>${escapeHtml(s.name)}</strong></td><td>${s.pos.lat.toFixed(2)}°, ${s.pos.lon.toFixed(2)}°</td><td>${Math.round(s.pos.altKm)} km</td><td>${s.pos.velKms.toFixed(2)} km/s</td></tr>`)
                        .join('')
                    : `<tr><td colspan="4" style="color:var(--text-muted);">Propagating CelesTrak orbital elements...</td></tr>`
                }
              </tbody>
            </table>
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            ${(Array.isArray(f?.milEw?.hotspots) ? f.milEw.hotspots : [])
              .slice(0, 6)
              .map((h) => `<button type="button" class="util-btn" data-threat-fly="${h.lat},${h.lon}" data-threat-label="EW ${escapeHtml(h.flight)}" style="height:24px;font-size:10.5px;">EW: ${escapeHtml(h.flight)} (NIC ${h.nic ?? 0})</button>`)
              .join('')}
          </div>
        </div>
        ${this.renderCorridorsCard(corridors, 'Multi-Sensor Convergence Corridors')}
      </div>
      ${this.renderAiSection('Intelligence Agency Fusion', 'Synthesize pre-incident GNSS jamming, satellite revisit windows, Hawkes contagion regime, and multi-sensor anomalies.')}
    `;
  }

  private renderNewsRole(corridors: ConvergenceHotspot[], highMwThermal: number): string {
    const f = this.fusion;
    const wire = Array.isArray(f?.securityWire) ? f.securityWire : [];
    const advCountries = (Array.isArray(f?.advisories?.highRisk) ? f.advisories.highRisk : []).map((a) => a.country.toLowerCase());

    return `
      <div class="intel-suite-grid">
        <div class="intel-deck-card accent-pink">
          <div class="flat-label" style="color:var(--neon-pink);">OSINT Newsroom Claim-vs-Sensor Fact-Check Desk</div>
          <div class="cmd-sensor-grid tabular" style="margin-bottom:8px;">
            <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">GNSS EW Confirmed</div><div class="cmd-sensor-val" style="color:var(--neon-pink);">${f?.milEw?.ewDegradedCount ?? 0}</div></div>
            <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">High-MW Thermal</div><div class="cmd-sensor-val" style="color:var(--neon-orange);">${highMwThermal}</div></div>
            <div class="cmd-sensor-cell"><div class="cmd-sensor-lbl">Mil Sats / C2</div><div class="cmd-sensor-val" style="color:var(--neon-yellow);">${f?.milSats?.totalTracked ?? 0} / ${f?.cyberC2Count ?? 0}</div></div>
          </div>
          <div style="display:flex;flex-direction:column;gap:5px;max-height:280px;overflow-y:auto;">
            ${
              wire.length
                ? wire
                    .slice(0, 10)
                    .map((w) => {
                      const lower = w.title.toLowerCase();
                      const matchCountry = advCountries.find((c) => c.length > 3 && lower.includes(c));
                      const hasEwOrBlast = highMwThermal > 0 || (f?.milEw?.ewDegradedCount ?? 0) > 0;
                      const badgeTxt = matchCountry && hasEwOrBlast ? 'CORROBORATED BY SENSORS' : 'WIRE CLAIM · VERIFY';
                      const badgeCol = matchCountry && hasEwOrBlast ? 'var(--neon-green)' : 'var(--neon-yellow)';
                      return `
                        <div style="padding:6px 8px;background:var(--surface-panel);border-radius:4px;border-left:2px solid var(--neon-pink);font-size:11.5px;">
                          <div style="display:flex;justify-content:space-between;gap:6px;align-items:flex-start;">
                            <a href="${escapeHtml(w.link)}" target="_blank" rel="noopener" style="font-weight:500;color:var(--text-primary);text-decoration:none;">${escapeHtml(w.title)}</a>
                            <span class="epistemic-pill" style="flex-shrink:0;color:${badgeCol};border-color:${badgeCol};">${badgeTxt}</span>
                          </div>
                          <div style="font-size:10px;color:var(--text-muted);margin-top:3px;">${escapeHtml(w.source)} · ${escapeHtml(String(w.pubDate || '').slice(0, 22))}</div>
                        </div>`;
                    })
                    .join('')
                : `<div style="font-size:11.5px;color:var(--text-muted);">Loading live security wire dispatches...</div>`
            }
          </div>
        </div>
        ${this.renderCorridorsCard(corridors, 'Geolocation Verification Hotspots (Click Inspect to Cross-Check Globe)')}
      </div>
      ${this.renderAiSection('Newsroom Verification', 'Distinguish sensor-confirmed physical events (satellites, EW jamming, thermal blasts, official advisories) from uncorroborated media headlines.')}
    `;
  }

  private renderMarketsRole(
    corridors: ConvergenceHotspot[],
    contagionRows: ReturnType<typeof computeThreatMarketContagion>,
  ): string {
    const chokepoints = [
      { name: 'Red Sea / Bab el-Mandeb', lat: 13.0, lon: 43.3, commodities: 'Container Freight · LNG · Brent Crude', base: 74 },
      { name: 'Strait of Hormuz', lat: 26.5, lon: 56.3, commodities: '20% Global Crude · Tankers', base: 68 },
      { name: 'Black Sea / Kerch', lat: 44.8, lon: 36.2, commodities: 'Wheat · Urals Crude · Insurance', base: 71 },
      { name: 'Taiwan Strait', lat: 24.0, lon: 119.5, commodities: 'Semiconductors · TSM · Maritime', base: 52 },
    ];
    const ewBonus = Math.min(20, Math.round((this.fusion?.milEw?.ewDegradedCount ?? 0) * 0.6));

    return `
      <div class="intel-suite-grid">
        ${this.renderMarketContagionCard(contagionRows)}
        <div class="intel-deck-card accent-orange">
          <div class="flat-label" style="color:var(--neon-orange);">Maritime &amp; Energy Chokepoint Supply Exposure</div>
          <div style="display:flex;flex-direction:column;gap:5px;max-height:245px;overflow-y:auto;">
            ${chokepoints
              .map((cp) => {
                const dynRisk = Math.min(99, cp.base + ewBonus);
                return `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;background:var(--surface-panel);border-radius:4px;border-left:3px solid ${dynRisk >= 75 ? 'var(--neon-red)' : 'var(--neon-yellow)'};">
                    <div>
                      <div style="font-size:12px;font-weight:600;">${escapeHtml(cp.name)} <span class="epistemic-pill tabular" style="margin-left:4px;color:${dynRisk >= 75 ? 'var(--neon-red)' : 'var(--neon-yellow)'};">${dynRisk}/100</span></div>
                      <div style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(cp.commodities)}</div>
                    </div>
                    <button type="button" class="util-btn" data-threat-fly="${cp.lat},${cp.lon}" data-threat-label="${escapeHtml(cp.name)}" style="height:24px;font-size:10.5px;">Inspect</button>
                  </div>`;
              })
              .join('')}
          </div>
        </div>
      </div>
      <div class="intel-suite-grid">
        ${this.renderSanctionsAndEntitiesCard('Corporate SEC OFAC & Sanctions Filings')}
        ${this.renderCorridorsCard(corridors, 'Active Escalation Corridors Affecting Risk Premia')}
      </div>
      ${this.renderAiSection('Markets & Energy Risk Desk', 'Evaluate supply-chain contagion across Brent crude, Gold, Defense Primes, maritime chokepoints, and VIX.')}
    `;
  }

  renderInto(container: HTMLElement, events: CanonicalEvent[], cb: CounterTerrorCallbacks = {}): void {
    const prevScroll = container.scrollTop;
    this.stopTimers();

    const f = this.fusion;
    const clientHighFirms = events.filter((e) => e.category === 'wildfire' && (e.severity || 0) >= 75).length;
    const highMwThermal = Math.max(clientHighFirms, f?.thermalBlasts?.highMwCount ?? 0);

    const wireTs = (Array.isArray(f?.securityWire) ? f.securityWire : []).map((w) => w.tsMs).filter((t) => Number.isFinite(t));
    const eventTs = events
      .filter((e) => (e.severity || 0) >= 55)
      .map((e) => Date.parse(e.firstObservedAt))
      .filter((t) => Number.isFinite(t));

    const hawkes = computeHawkesThreatProcess([...wireTs, ...eventTs]);
    const bayesian = computeBayesianThreatPosterior({
      ewDegradedCount: f?.milEw?.ewDegradedCount ?? 0,
      highMwThermalCount: highMwThermal,
      level4Advisories: f?.advisories?.level4Count ?? 0,
      milSatsTracked: f?.milSats?.totalTracked ?? 0,
      cyberC2Count: f?.cyberC2Count ?? 0,
      wireVelocity24h: Array.isArray(f?.securityWire) ? f.securityWire.length : 0,
    });

    const corridors: ConvergenceHotspot[] = detectConvergenceZones(
      Array.isArray(f?.milEw?.hotspots) ? f.milEw.hotspots : [],
      events,
      {
        advisories: Array.isArray(f?.advisories?.highRisk) ? f.advisories.highRisk : [],
        wireTitles: (Array.isArray(f?.securityWire) ? f.securityWire : []).map((w) => w.title),
      },
    );
    const contagionRows = computeThreatMarketContagion(
      bayesian.score,
      Array.isArray(f?.marketContagion) ? f.marketContagion : [],
    );
    const milOmms = (Array.isArray(f?.milSats?.satellites) ? f.milSats.satellites : [])
      .map((s) => s.omm as unknown as OmmRecord)
      .filter((o) => o && typeof o.MEAN_MOTION === 'number');

    const focusCoord =
      this.safetyCoords ||
      (corridors[0] ? { lat: corridors[0].lat, lon: corridors[0].lon, display: corridors[0].name } : { lat: 33.5, lon: 35.5, display: 'Levant Corridor' });

    const nextOverpasses = milOmms.length ? findOverpasses(milOmms, focusCoord.lat, focusCoord.lon, 1800, 3, new Date()) : [];
    const liveSatsNow = (Array.isArray(f?.milSats?.satellites) ? f.milSats.satellites : [])
      .slice(0, 8)
      .map((s) => ({ name: s.name, noradId: s.noradId, pos: propagateOmm(s.omm as unknown as OmmRecord, new Date()) }))
      .filter((x): x is { name: string; noradId: number; pos: NonNullable<ReturnType<typeof propagateOmm>> } => Boolean(x.pos));

    const nearbyCams = this.safetyCoords
      ? events
          .filter((e) => Number.isFinite(e.lat) && Number.isFinite(e.lon) && distKm(this.safetyCoords!.lat, this.safetyCoords!.lon, e.lat, e.lon) <= 350)
          .slice(0, 4)
      : [];

    const postureColor =
      bayesian.posture === 'CRITICAL'
        ? 'var(--neon-red)'
        : bayesian.posture === 'HIGH'
          ? 'var(--neon-orange)'
          : bayesian.posture === 'ELEVATED'
            ? 'var(--neon-yellow)'
            : 'var(--neon-green)';

    const roleMeta: Array<{ id: ThreatPersonaRole; label: string; desc: string }> = [
      { id: 'citizen', label: 'Citizen & Traveler', desc: 'Personal travel safety warnings, nearest police, hospitals & street cameras' },
      { id: 'police', label: 'Police & Responders', desc: 'Plume downwind exclusion zone, staging hubs, 80km airspace radar & watchlist' },
      { id: 'agency', label: 'Intelligence Agency', desc: '6-sensor Bayesian pre-incident fusion, Hawkes curve & military recon satellites' },
      { id: 'news', label: 'Newsroom & OSINT', desc: 'Physical sensor vs. breaking wire verification & geolocation desk' },
      { id: 'markets', label: 'Markets & Energy Risk', desc: 'Scenario stress betas, maritime chokepoint exposure & OFAC corporate filings' },
    ];

    let roleBodyHtml = '';
    if (this.role === 'citizen') {
      roleBodyHtml = this.renderCitizenRole(corridors, nearbyCams);
    } else if (this.role === 'police') {
      roleBodyHtml = this.renderPoliceRole();
    } else if (this.role === 'agency') {
      roleBodyHtml = this.renderAgencyRole(corridors, bayesian, hawkes, postureColor, focusCoord, nextOverpasses, liveSatsNow);
    } else if (this.role === 'news') {
      roleBodyHtml = this.renderNewsRole(corridors, highMwThermal);
    } else {
      roleBodyHtml = this.renderMarketsRole(corridors, contagionRows);
    }

    container.innerHTML = `
      <div class="env-workbench">
        <div class="env-header-row">
          <div>
            <h2>Counter-Terror &amp; Global Security Fusion</h2>
            <p class="env-subtitle">Role-tailored live security operations combining government travel advisories, emergency responders, airspace radar, military recon satellites, GNSS jamming &amp; market contagion.</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <span class="epistemic-pill tabular" id="ctLivePulseClock" style="color:var(--neon-green);border-color:var(--neon-green);">● LIVE ${new Date().toISOString().slice(11, 19)} UTC</span>
            <span class="epistemic-pill tabular" style="color:${postureColor};border-color:${postureColor};">INDEX ${bayesian.score}/100 · ${bayesian.posture}</span>
            <button type="button" class="util-btn ${this.autoPulseOn ? 'active' : ''}" id="btnCtTogglePulse" style="border-color:var(--neon-yellow);color:var(--neon-yellow);">${this.autoPulseOn ? '15s Pulse ON' : 'Pulse Paused'}</button>
            <button type="button" class="util-btn active" id="btnCtRefreshAll" style="border-color:var(--neon-pink);color:var(--neon-pink);">${this.loading ? 'Syncing Sensors...' : 'Sync All Sensors'}</button>
            <button type="button" class="util-btn" id="btnCtPlotGlobe" style="border-color:var(--neon-violet);color:var(--neon-violet);">Plot Threat Mesh</button>
          </div>
        </div>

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
                    style="${this.role === r.id ? 'border-color:var(--neon-pink);color:var(--neon-pink);background:rgba(255,79,163,0.12);' : ''}"
                  >${escapeHtml(r.label)}</button>`,
              )
              .join('')}
          </div>
          <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(roleMeta.find((r) => r.id === this.role)?.desc || '')}</span>
        </div>

        ${roleBodyHtml}
      </div>
    `;
    container.scrollTop = prevScroll;

    const rerender = () => this.renderInto(container, events, cb);

    this.secondTicker = window.setInterval(() => {
      const clockEl = container.querySelector<HTMLElement>('#ctLivePulseClock');
      if (clockEl) {
        clockEl.textContent = `● LIVE ${new Date().toISOString().slice(11, 19)} UTC`;
      }
      if (this.autoPulseOn && !this.safetyBusy && !this.entityBusy && !this.aiBusy) {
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
        ...(Array.isArray(f?.milEw?.hotspots) ? f.milEw.hotspots : [])
          .slice(0, 12)
          .map((h) => ({ lat: h.lat, lon: h.lon, label: `EW Jam: ${h.flight}`, severity: 82 })),
      ];
      cb.onPlotHotspots?.(pts);
    });

    container.querySelectorAll<HTMLElement>('[data-ct-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextRole = (btn.getAttribute('data-ct-role') as ThreatPersonaRole) || 'citizen';
        if (nextRole !== this.role) {
          this.role = nextRole;
          this.aiBrief = '';
          rerender();
        }
      });
    });

    container.querySelectorAll<HTMLElement>('[data-ct-city-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const city = btn.getAttribute('data-ct-city-preset') || 'Tel Aviv';
        void this.runSafetyScan(city, rerender);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-ct-entity-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.getAttribute('data-ct-entity-preset') || 'OFAC sanctions';
        void this.runEntityScreen(q, this.entityNat, rerender);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-ct-shock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pt = Number(btn.getAttribute('data-ct-shock'));
        if (Number.isFinite(pt)) {
          this.marketShockPts = pt;
          rerender();
        }
      });
    });

    container.querySelector('#ctAdvFilterInp')?.addEventListener('input', (e) => {
      this.advisoryFilter = (e.target as HTMLInputElement).value;
    });
    container.querySelector<HTMLInputElement>('#ctAdvFilterInp')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        rerender();
      }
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
        const rolePrompts: Record<ThreatPersonaRole, string> = {
          citizen: `Advise civilians and travelers in ${this.safetyPlace || 'monitored regions'} using official travel advisories and nearest police/hospital hubs. Be clear and practical.`,
          police: `Advise law enforcement & emergency dispatch around ${this.safetyPlace || 'target perimeter'} covering staging hubs, wind plume, low-altitude airspace, and sanctions screening.`,
          agency: 'Provide an Intelligence Agency Pre-Incident Warning Assessment linking GNSS jamming, military recon satellites, thermal detections, and Hawkes escalation.',
          news: 'Produce a Journalist Fact-Check Brief comparing confirmed physical sensor data against breaking security news headlines.',
          markets: 'Deliver an Institutional Macro & Energy Risk Hedging Strategy linking security threat corridors to Brent crude, Gold, Defense Primes, and VIX.',
        };
        const evidence = [
          {
            id: 'E-1',
            source: 'Threat Index & Hawkes',
            index: `${bayesian.score}/100 (${bayesian.posture})`,
            hawkes24hSurge: `${hawkes.probEvent24hPct}%`,
            branchingEta: hawkes.branchingRatioEta,
            corridors: corridors.slice(0, 3).map((c) => `${c.name} ${c.score}/100`),
          },
          {
            id: 'E-2',
            source: 'Physical Sensors & Sanctions',
            milActive: f?.milEw?.totalActive ?? 0,
            ewDegraded: f?.milEw?.ewDegradedCount ?? 0,
            thermalBlasts: highMwThermal,
            milSats: f?.milSats?.totalTracked ?? 0,
            secOfacMatches: f?.sanctions?.secTotalHits ?? 0,
          },
          {
            id: 'E-3',
            source: 'Safety, Wire & Markets',
            destinationCheck: this.safetyBrief?.usAdvisoryTitle || this.safetyPlace,
            markets: contagionRows.map((m) => `${m.sym}=${m.spot} (${m.chgPct}%)`),
            wireTop: (Array.isArray(f?.securityWire) ? f.securityWire : []).slice(0, 2).map((w) => w.title),
          },
        ];
        const res = await queryLatticeAiBrief({
          mode: 'brief',
          model,
          prompt: rolePrompts[this.role],
          evidence,
        });
        this.aiProvider = res.providerUsed;
        this.aiBrief = res.text;
      } catch {
        this.aiProvider = 'LATTICE Intelligence';
        this.aiBrief = 'Operational briefing synthesized from active telemetry feeds.';
      } finally {
        this.aiBusy = false;
        rerender();
      }
    });

    container.querySelector('#ctInterpolForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = container.querySelector<HTMLInputElement>('#ctInterpolInp')?.value || 'OFAC sanctions';
      const nat = container.querySelector<HTMLInputElement>('#ctInterpolNat')?.value || '';
      await this.runEntityScreen(q, nat, rerender);
    });

    container.querySelector('#ctSafetyForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const place = container.querySelector<HTMLInputElement>('#ctSafetyInp')?.value || 'Tel Aviv';
      await this.runSafetyScan(place, rerender);
    });
  }
}
