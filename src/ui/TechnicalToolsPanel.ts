import { computeGreatCircleRfLink, solvePhotogrammetryGsd, solveWadatiSeismicDistance } from '../core/analytics';
import { computeGreatCircleArc } from '../core/geo';
import { getAnchorCoordinates } from '../core/locations';
import { buildInvestigationGraph } from '../core/ontology';
import { computeSolarPosition, solveShadowInverseCandidates, type ShadowInverseMatch } from '../core/solar';
import { escapeHtml } from './HomeView';
import { RelationshipGraphCanvas } from './RelationshipGraphCanvas';
import { drawRfTerrainProfileCanvas, drawSolarShadowRoseCanvas } from './TelemetryCanvases';
import type { AppState } from '../state/store';
import type { OntologyNode } from '../types/domain';

export interface TechnicalToolsCallbacks {
  onSelectGraphNode: (node: OntologyNode) => void;
  onStartPickRf: (which: 'a' | 'b') => void;
  onComputeRfProfile: (freqGhz: number, hTxM: number, hRxM: number) => Promise<void>;
}

export class TechnicalToolsPanel {
  private callbacks: TechnicalToolsCallbacks;
  private isOpen = false;
  private shadowDate = new Date().toISOString().slice(0, 10);
  private shadowTimeUtc = new Date().toISOString().slice(11, 16);
  private invShadowAz = 322;
  private invRatioLH = 1.45;
  private invMatches: ShadowInverseMatch[] = [];
  private wadatiDt = 18.5;
  private gsdAltM = 4500;
  private gsdFocalMm = 80;
  private gsdMeasuredPx = 42;
  private rfFreqGhz = 2.4;
  private rfTxM = 45;
  private rfRxM = 35;
  private graphCanvas: RelationshipGraphCanvas;

  constructor(callbacks: TechnicalToolsCallbacks) {
    this.callbacks = callbacks;
    this.graphCanvas = new RelationshipGraphCanvas(
      (n) => this.callbacks.onSelectGraphNode(n),
      (hov) => {
        const el = document.querySelector('#pageGraphHover');
        if (el) {
          el.textContent = hov
            ? `${hov.title} — ${hov.subtitle}${hov.lat != null ? ` · (${hov.lat.toFixed(2)}, ${hov.lon?.toFixed(2)})` : ''}`
            : 'Click any node to center the map on its coordinates or open source evidence.';
        }
      },
    );
  }

  setOpen(open: boolean): void {
    this.isOpen = open;
  }

  getIsOpen(): boolean {
    return this.isOpen;
  }

  render(
    container: HTMLElement,
    state: AppState,
    graph: ReturnType<typeof buildInvestigationGraph>,
  ): void {
    const parsedDt = new Date(`${this.shadowDate}T${this.shadowTimeUtc || '12:00'}:00Z`);
    const sunDate = Number.isFinite(parsedDt.getTime()) ? parsedDt : new Date();
    const ontCoords = getAnchorCoordinates(state.anchor);
    const sunPos = computeSolarPosition(sunDate, ontCoords.lat ?? 0, ontCoords.lon ?? 0);
    const wadati = solveWadatiSeismicDistance({ tsMinusTpSec: this.wadatiDt });
    const gsd = solvePhotogrammetryGsd({
      altitudeM: this.gsdAltM,
      focalLengthMm: this.gsdFocalMm,
      measuredPx: this.gsdMeasuredPx,
    });
    const rfRes = computeGreatCircleRfLink({
      distanceKm: state.rfPoints.distanceKm || 120,
      freqGhz: this.rfFreqGhz,
      elevationsM: state.rfPoints.elevationsM,
      hTxM: this.rfTxM,
      hRxM: this.rfRxM,
    });

    const rfBearing =
      state.rfPoints.a && state.rfPoints.b
        ? computeGreatCircleArc(state.rfPoints.a.lat, state.rfPoints.a.lon, state.rfPoints.b.lat, state.rfPoints.b.lon).bearingDeg
        : null;

    container.innerHTML = `
      <details id="technicalToolsPanel" class="section-card tech-tools-drawer" ${this.isOpen ? 'open' : ''}>
        <summary id="technicalToolsSummary" class="tech-tools-summary">
          <div>
            <div style="font-size:1.08rem;font-weight:600;color:var(--ink);">Technical tools (optional physics &amp; verification calculators)</div>
            <div class="hr-sub">Solar shadow chronometry, terrain RF line-of-sight (Open-Meteo DEM), Wadati seismic distance, optical GSD scale, and entity graph</div>
          </div>
          <span class="pill-btn" style="flex-shrink:0;">${this.isOpen ? 'Collapse tools' : 'Expand tools'}</span>
        </summary>

        <div id="technicalToolsBody" style="margin-top:14px;display:grid;gap:14px;">
          <div class="tech-tools-grid">
            <section class="kv-box" style="display:grid;gap:10px;align-content:start;">
              <div>
                <h3 style="font-size:1rem;margin-bottom:2px;">Sun shadow time estimator (NOAA solar geometry)</h3>
                <p class="hr-sub" style="font-size:12px;">Assumes flat vertical pole on WGS-84 datum near active location (${(ontCoords.lat ?? 0).toFixed(2)}&deg;, ${(ontCoords.lon ?? 0).toFixed(2)}&deg;); atmospheric refraction degrades accuracy below 2&deg; sun elevation.</p>
              </div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;align-items:end;">
                <div>
                  <label for="solDateInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">UTC Date</label>
                  <input id="solDateInp" type="date" class="ui-inp" style="width:100%;min-height:40px;" value="${escapeHtml(this.shadowDate)}" />
                </div>
                <div>
                  <label for="solTimeInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">UTC Time</label>
                  <input id="solTimeInp" type="time" class="ui-inp" style="width:100%;min-height:40px;" value="${escapeHtml(this.shadowTimeUtc)}" />
                </div>
                <div>
                  <label for="solAzInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">Shadow azimuth (&deg;)</label>
                  <input id="solAzInp" type="number" class="ui-inp" style="width:100%;min-height:40px;" value="${this.invShadowAz}" />
                </div>
                <div>
                  <label for="solLhInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">Length / Height ratio</label>
                  <input id="solLhInp" type="number" step="0.1" min="0.05" class="ui-inp" style="width:100%;min-height:40px;" value="${this.invRatioLH}" />
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="hr-sub" style="font-size:12px;">Sun El: <strong>${sunPos.elevationDeg}&deg;</strong> &middot; Az: <strong>${sunPos.sunAzimuthDeg}&deg;</strong></span>
                <button type="button" id="solInvBtn" class="pill-btn active">Solve capture time</button>
              </div>
              <canvas id="pageSolarCanvas" style="width:100%;height:220px;display:block;border-radius:8px;border:1px solid var(--hairline);"></canvas>
              ${
                this.invMatches.length
                  ? `<div class="hair-list">${this.invMatches
                      .slice(0, 4)
                      .map((m) => `<div class="hair-row"><div class="hr-title">${escapeHtml(m.isoUtc.slice(0, 16))}Z</div><div class="hr-sub">Sun El ${m.elevationDeg}&deg; &middot; Azimuth error ${m.azErrorDeg}&deg;</div></div>`)
                      .join('')}</div>`
                  : '<div class="gap-callout">Enter a shadow azimuth and L/H ratio to solve candidate UTC times on that date.</div>'
              }
            </section>

            <section class="kv-box" style="display:grid;gap:10px;align-content:start;">
              <div>
                <h3 style="font-size:1rem;margin-bottom:2px;">Terrain RF line-of-sight (Open-Meteo DEM + 4/3 Earth)</h3>
                <p class="hr-sub" style="font-size:12px;">Samples 14 elevation points from Open-Meteo DEM and evaluates free-space loss (FSPL) and 1st Fresnel zone (F1) clearance under k=4/3 refractivity.</p>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" id="rfPickA" class="pill-btn">${state.rfPoints.a ? `A: ${state.rfPoints.a.lat.toFixed(2)}, ${state.rfPoints.a.lon.toFixed(2)}` : 'Pick A on map'}</button>
                <button type="button" id="rfPickB" class="pill-btn">${state.rfPoints.b ? `B: ${state.rfPoints.b.lat.toFixed(2)}, ${state.rfPoints.b.lon.toFixed(2)}` : 'Pick B on map'}</button>
                <button type="button" id="rfComputeBtn" class="pill-btn active">Check terrain LOS</button>
              </div>
              <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;">
                <div>
                  <label for="rfFreqInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">Freq (GHz)</label>
                  <input id="rfFreqInp" type="number" step="0.1" min="0.1" class="ui-inp" style="width:100%;min-height:40px;" value="${this.rfFreqGhz}" />
                </div>
                <div>
                  <label for="rfTxInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">TX mast (m)</label>
                  <input id="rfTxInp" type="number" min="1" class="ui-inp" style="width:100%;min-height:40px;" value="${this.rfTxM}" />
                </div>
                <div>
                  <label for="rfRxInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">RX mast (m)</label>
                  <input id="rfRxInp" type="number" min="1" class="ui-inp" style="width:100%;min-height:40px;" value="${this.rfRxM}" />
                </div>
              </div>
              ${
                state.rfPoints.error
                  ? `<div class="degraded-banner" id="rfDemErrorNotice">${escapeHtml(state.rfPoints.error)}</div>`
                  : ''
              }
              <canvas id="pageRfCanvas" style="width:100%;height:200px;display:block;border-radius:8px;border:1px solid var(--hairline);"></canvas>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;">
                <div>
                  <span class="hr-sub" style="display:block;font-size:11.5px;">Distance / Bearing</span>
                  <strong>${state.rfPoints.a && state.rfPoints.b ? `${rfRes.distanceKm} km · ${rfBearing ?? '--'}°` : 'Pick Points A & B'}</strong>
                </div>
                <div>
                  <span class="hr-sub" style="display:block;font-size:11.5px;">Path loss @ ${this.rfFreqGhz} GHz</span>
                  <strong>${rfRes.fsplDb} dB · F1 ${rfRes.maxFresnelM} m</strong>
                </div>
                <div>
                  <span class="hr-sub" style="display:block;font-size:11.5px;">Line-of-sight</span>
                  <strong style="color:${state.rfPoints.error ? 'var(--ochre)' : rfRes.losClear ? 'var(--sage)' : 'var(--vermilion)'};">
                    ${state.rfPoints.error ? 'DEM unavailable' : `${rfRes.radioHorizonKm} km · ${rfRes.losClear ? 'Clear' : 'Obstructed'}`}
                  </strong>
                </div>
              </div>
            </section>
          </div>

          <div class="tech-tools-grid">
            <section class="kv-box" style="display:grid;gap:8px;">
              <h3 style="font-size:1rem;margin-bottom:2px;">Wadati P/S seismic distance estimator</h3>
              <p class="hr-sub" style="font-size:12px;">Formula: D = (T<sub>s</sub> &minus; T<sub>p</sub>) &times; (V<sub>p</sub>&middot;V<sub>s</sub>) / (V<sub>p</sub> &minus; V<sub>s</sub>) using nominal uniform crust velocities (V<sub>p</sub>=6.1 km/s, V<sub>s</sub>=3.55 km/s).</p>
              <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
                <div>
                  <label for="pageWadatiDt" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">S minus P arrival lag (s)</label>
                  <input id="pageWadatiDt" type="number" step="0.5" min="0.5" class="ui-inp" style="width:120px;min-height:40px;" value="${this.wadatiDt}" />
                </div>
                <div>
                  <span class="hr-sub" style="display:block;font-size:11.5px;">Estimated hypocentral distance</span>
                  <strong id="wadatiResultVal" style="font-size:1.05rem;">${wadati.hypocentralDistKm} km</strong>
                </div>
              </div>
            </section>

            <section class="kv-box" style="display:grid;gap:8px;">
              <h3 style="font-size:1rem;margin-bottom:2px;">Optical Ground Sample Distance (GSD) scale calculator</h3>
              <p class="hr-sub" style="font-size:12px;">Nadir sensor model assuming 36 mm width / 4000 px (9 &mu;m pixel pitch): GSD = (altitude &times; 36 mm / 4000 px) / focal length.</p>
              <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;">
                <div>
                  <label for="gsdAltInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">Altitude (m)</label>
                  <input id="gsdAltInp" type="number" min="10" class="ui-inp" style="width:100%;min-height:40px;" value="${this.gsdAltM}" />
                </div>
                <div>
                  <label for="gsdFocalInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">Focal (mm)</label>
                  <input id="gsdFocalInp" type="number" min="1" class="ui-inp" style="width:100%;min-height:40px;" value="${this.gsdFocalMm}" />
                </div>
                <div>
                  <label for="gsdPxInp" class="hr-sub" style="display:block;font-size:11.5px;margin-bottom:3px;">Target span (px)</label>
                  <input id="gsdPxInp" type="number" min="1" class="ui-inp" style="width:100%;min-height:40px;" value="${this.gsdMeasuredPx}" />
                </div>
              </div>
              <div style="font-size:13px;" id="gsdResultVal">Scale: <strong>${gsd.gsdCm} cm/px</strong> &middot; Ground object length: <strong>${gsd.targetSizeM} m</strong></div>
            </section>
          </div>

          <section class="kv-box" style="display:grid;gap:8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 style="font-size:1rem;">Connected entities &amp; evidence map (${graph.nodes.length} items &middot; ${graph.edges.length} links)</h3>
              <span class="hr-sub" style="font-size:12px;" id="pageGraphHover">Click any node to center the map on its coordinates or open source evidence.</span>
            </div>
            <canvas id="pageOntoCanvas" style="width:100%;min-height:320px;display:block;border-radius:8px;border:1px solid var(--hairline);"></canvas>
          </section>
        </div>
      </details>
    `;

    const detailsEl = container.querySelector('#technicalToolsPanel') as HTMLDetailsElement | null;
    if (detailsEl) {
      detailsEl.addEventListener('toggle', () => {
        this.isOpen = detailsEl.open;
        const badge = detailsEl.querySelector('#technicalToolsSummary .pill-btn');
        if (badge) badge.textContent = this.isOpen ? 'Collapse tools' : 'Expand tools';
        if (this.isOpen) {
          this.mountCanvases(container, graph, sunPos, state, rfRes.distanceKm, rfRes.losClear);
        }
      });
    }

    if (this.isOpen) {
      this.mountCanvases(container, graph, sunPos, state, rfRes.distanceKm, rfRes.losClear);
    }

    this.bindInputs(container, state, graph);
  }

  private mountCanvases(
    container: HTMLElement,
    graph: ReturnType<typeof buildInvestigationGraph>,
    sunPos: ReturnType<typeof computeSolarPosition>,
    state: AppState,
    distanceKm: number,
    losClear: boolean,
  ): void {
    const og = container.querySelector('#pageOntoCanvas') as HTMLCanvasElement | null;
    if (og) requestAnimationFrame(() => this.graphCanvas.attach(og, graph.nodes, graph.edges));
    const sc = container.querySelector('#pageSolarCanvas') as HTMLCanvasElement | null;
    if (sc) requestAnimationFrame(() => drawSolarShadowRoseCanvas(sc, sunPos, this.invMatches));
    const rf = container.querySelector('#pageRfCanvas') as HTMLCanvasElement | null;
    if (rf) requestAnimationFrame(() => drawRfTerrainProfileCanvas(rf, state.rfPoints.elevationsM, distanceKm, losClear));
  }

  private bindInputs(
    container: HTMLElement,
    state: AppState,
    graph: ReturnType<typeof buildInvestigationGraph>,
  ): void {
    const reRender = () => this.render(container, state, graph);

    container.querySelector('#solDateInp')?.addEventListener('change', (e) => {
      this.shadowDate = (e.target as HTMLInputElement).value;
      reRender();
    });
    container.querySelector('#solTimeInp')?.addEventListener('change', (e) => {
      this.shadowTimeUtc = (e.target as HTMLInputElement).value;
      reRender();
    });
    container.querySelector('#solInvBtn')?.addEventListener('click', () => {
      const ontCoords = getAnchorCoordinates(state.anchor);
      this.invShadowAz = Number((container.querySelector('#solAzInp') as HTMLInputElement)?.value || 322);
      this.invRatioLH = Number((container.querySelector('#solLhInp') as HTMLInputElement)?.value || 1.45);
      this.invMatches = solveShadowInverseCandidates({
        dateUtcYmd: this.shadowDate,
        latDeg: ontCoords.lat ?? 0,
        lonDeg: ontCoords.lon ?? 0,
        observedShadowAzDeg: this.invShadowAz,
        observedRatioLH: this.invRatioLH,
      });
      reRender();
    });
    container.querySelector('#pageWadatiDt')?.addEventListener('change', (e) => {
      this.wadatiDt = Math.max(0.1, Number((e.target as HTMLInputElement).value || 18.5));
      reRender();
    });
    container.querySelector('#rfFreqInp')?.addEventListener('change', (e) => {
      this.rfFreqGhz = Math.max(0.1, Number((e.target as HTMLInputElement).value || 2.4));
    });
    container.querySelector('#rfTxInp')?.addEventListener('change', (e) => {
      this.rfTxM = Math.max(1, Number((e.target as HTMLInputElement).value || 45));
    });
    container.querySelector('#rfRxInp')?.addEventListener('change', (e) => {
      this.rfRxM = Math.max(1, Number((e.target as HTMLInputElement).value || 35));
    });
    container.querySelector('#gsdAltInp')?.addEventListener('change', (e) => {
      this.gsdAltM = Math.max(10, Number((e.target as HTMLInputElement).value || 4500));
      reRender();
    });
    container.querySelector('#gsdFocalInp')?.addEventListener('change', (e) => {
      this.gsdFocalMm = Math.max(1, Number((e.target as HTMLInputElement).value || 80));
      reRender();
    });
    container.querySelector('#gsdPxInp')?.addEventListener('change', (e) => {
      this.gsdMeasuredPx = Math.max(1, Number((e.target as HTMLInputElement).value || 42));
      reRender();
    });
    container.querySelector('#rfPickA')?.addEventListener('click', () => this.callbacks.onStartPickRf('a'));
    container.querySelector('#rfPickB')?.addEventListener('click', () => this.callbacks.onStartPickRf('b'));
    container.querySelector('#rfComputeBtn')?.addEventListener('click', () => {
      this.rfFreqGhz = Math.max(0.1, Number((container.querySelector('#rfFreqInp') as HTMLInputElement)?.value || this.rfFreqGhz));
      this.rfTxM = Math.max(1, Number((container.querySelector('#rfTxInp') as HTMLInputElement)?.value || this.rfTxM));
      this.rfRxM = Math.max(1, Number((container.querySelector('#rfRxInp') as HTMLInputElement)?.value || this.rfRxM));
      void this.callbacks.onComputeRfProfile(this.rfFreqGhz, this.rfTxM, this.rfRxM);
    });
  }
}
