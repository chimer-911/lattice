import type { AppState } from '../state/store';
import type { CanonicalEvent, CountryMeta, OntologyNode } from '../types/domain';
import { buildInvestigationGraph, assembleCitedBrief } from '../core/ontology';
import { formatLocalAndUtc, getEpistemicBadge, partitionEvidenceByVerification } from '../core/model';
import {
  assessTerritoryCoverage,
  formatDistance,
  formatTemperature,
  formatWindSpeed,
  getAnchorCoordinates,
} from '../core/locations';
import { computeTopocentricPass } from '../core/orbital';
import { haversineKm } from '../core/geo';
import { solveWadatiSeismicDistance } from '../core/analytics';
import { escapeHtml } from './HomeView';
import { mountCountrySelector } from './CountrySelector';
import { RelationshipGraphCanvas } from './RelationshipGraphCanvas';
import { renderSvgLineChart } from './Charts';

export interface StudioCallbacks {
  onSelectGraphNode: (node: OntologyNode) => void;
  onSelectCountry: (meta: CountryMeta) => void;
  onSelectEvent: (ev: CanonicalEvent) => void;
  onCompareCountry: (iso2: string) => void;
  onToggleUnits: () => void;
  onFlyTo: (lat: number, lon: number, zoom?: number) => void;
  onLoadLazyCameras: (iso2: string) => Promise<void>;
  onSearchStac: (
    lat: number,
    lon: number,
  ) => Promise<Array<{ id: string; date: string; cloud: number; thumb?: string }>>;
  onRunDnsRecon: (
    target: string,
  ) => Promise<{ ips: string[]; asn?: { asn: number; org: string } | null; ixps: Array<{ name: string; netCount: number }> }>;
  onSynthesizeAiBrief: (prompt: string, apiKey?: string) => Promise<{ provider: string; text: string }>;
  onLoadAirspace: (lat: number, lon: number) => Promise<void>;
  onLoadChokepointTs: (portid: string) => Promise<void>;
  onOpenBriefTab?: () => void;
}

function sanitizeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export class PlaceView {
  private callbacks: StudioCallbacks;
  private graphCanvas: RelationshipGraphCanvas;
  private stacCache = new Map<string, Array<{ id: string; date: string; cloud: number; thumb?: string }>>();
  private activeAiBrief = '';
  private activeAiProvider = 'Source-grounded assembler';
  private activeWadatiDt = 18.5;
  private activeCamIdx = 0;

  constructor(callbacks: StudioCallbacks) {
    this.callbacks = callbacks;
    this.graphCanvas = new RelationshipGraphCanvas(
      (n) => this.callbacks.onSelectGraphNode(n),
      (hov) => {
        const el = document.querySelector('#studioGraphHoverDetail');
        if (el) {
          el.textContent = hov
            ? `${hov.title} — ${hov.subtitle}${hov.lat != null ? ` (${hov.lat.toFixed(2)}, ${hov.lon?.toFixed(2)})` : ''}`
            : 'Select any item in the relationship map to inspect its source record or center the interactive map.';
        }
      },
    );
  }

  renderHeader(
    state: AppState,
    els: { kicker: HTMLElement; title: HTMLElement; sub: HTMLElement },
    mapOpen = false,
  ): void {
    const ev = state.selectedEvent;
    const anc = state.anchor;
    const coords = getAnchorCoordinates(anc);
    const mapBtn = document.getElementById('btnPlaceShowMap') as HTMLButtonElement | null;

    if (ev) {
      const badge = getEpistemicBadge(ev.epistemicKind);
      els.kicker.textContent = `${ev.category} · ${badge.label}`;
      els.title.textContent = ev.title;
      els.sub.textContent = `${ev.regionLabel} · ${ev.lat.toFixed(2)}°, ${ev.lon.toFixed(2)}° · ${formatLocalAndUtc(ev.lastUpdatedAt).combined}`;
      if (mapBtn) {
        mapBtn.disabled = false;
        mapBtn.textContent = mapOpen ? 'Hide map' : 'View on map';
      }
    } else {
      els.kicker.textContent = coords.hasCoords
        ? `Place briefing · ${coords.lat!.toFixed(2)}°, ${coords.lon!.toFixed(2)}°`
        : 'Global overview · No coordinates selected';
      els.title.textContent = anc.name;
      els.sub.textContent = anc.subtitle || 'Multi-source place baseline and current observations';
      if (mapBtn) {
        if (coords.hasCoords) {
          mapBtn.disabled = false;
          mapBtn.textContent = mapOpen ? 'Hide map' : 'View on map';
        } else {
          mapBtn.disabled = true;
          mapBtn.textContent = 'No map center';
        }
      }
    }
  }

  renderBody(state: AppState, bodyEl: HTMLElement, opts: { mapOpen?: boolean } = {}): void {
    const ctx = {
      cities: state.cities,
      powerPlants: state.powerPlants,
      cables: (state.cableGeo?.features as Array<{ name?: string }>) || [],
      chokepoints: state.chokepoints,
      events: state.events,
      evidenceMap: state.evidenceMap,
      tracks: state.aircraft,
      macro: state.countryDossier.macro as {
        gdp?: { year: string; usdB: number } | null;
        comtrade?: { period: string; exportsUsdB: number; importsUsdB: number } | null;
      } | null,
      marketBrent: state.markets?.quotes?.find((q) => q.sym === 'BZ=F') || null,
      countriesMeta: state.countriesMeta,
    };

    const graph = buildInvestigationGraph({ event: state.selectedEvent, anchor: state.anchor }, ctx);

    if (state.inspectorTab === 'graph') {
      bodyEl.innerHTML = `
        <div class="section-label">Connected entities &amp; source relationships</div>
        <canvas id="studioOntoCanvas" class="onto-canvas"></canvas>
        <div id="studioGraphHoverDetail" class="gap-callout">Select any item in the relationship map to inspect its source record or center the interactive map.</div>
      `;
      const cvs = bodyEl.querySelector('#studioOntoCanvas') as HTMLCanvasElement | null;
      if (cvs) {
        requestAnimationFrame(() => this.graphCanvas.attach(cvs, graph.nodes, graph.edges));
      }
      return;
    }

    if (state.inspectorTab === 'chronology') {
      this.renderChronology(state, bodyEl, graph.citedEvidence);
      return;
    }

    if (state.inspectorTab === 'brief') {
      this.renderBriefTab(state, bodyEl, graph);
      return;
    }

    this.renderOverviewTab(state, bodyEl, graph, Boolean(opts.mapOpen));
  }

  private renderOverviewTab(
    state: AppState,
    bodyEl: HTMLElement,
    graph: ReturnType<typeof buildInvestigationGraph>,
    mapOpen: boolean,
  ): void {
    const ev = state.selectedEvent;
    const anc = state.anchor;
    const ancCoords = getAnchorCoordinates(anc);
    const hasCoords = Boolean(ev) || ancCoords.hasCoords;
    const lat = ev?.lat ?? ancCoords.lat ?? 0;
    const lon = ev?.lon ?? ancCoords.lon ?? 0;

    const iso2 = anc.iso2 || graph.nearbyCities[0]?.iso2 || '';
    const iso3 = anc.iso3 || (iso2 ? state.countriesMeta[iso2]?.iso3 : '');
    const countryMeta = iso2 ? state.countriesMeta[iso2] : undefined;
    const territoryCov = anc.kind === 'country' && countryMeta ? assessTerritoryCoverage(countryMeta) : null;
    const countryName = countryMeta?.name || anc.name;
    const ppMix = iso3 ? state.powerByCountry[iso3] : undefined;

    const m = state.countryDossier.macro as {
      population?: { year: string; value: number } | null;
      gdp?: { year: string; usdB: number } | null;
      cpiPct?: { year: string; value: number } | null;
      comtrade?: { period: string; exportsUsdB: number; importsUsdB: number } | null;
    } | null;

    const wx = state.countryDossier.weather as {
      weather?: { temperature_2m?: number; wind_speed_10m?: number };
      air?: { us_aqi?: number };
    } | null;
    const clim = state.countryDossier.climate as {
      mean30dC?: number;
      anomalyC?: number;
      precipSumMm?: number;
      seriesC?: number[];
    } | null;

    const searchRadiusKm = ev ? Math.max(ev.radiusKm, 250) : anc.kind === 'country' ? 650 : 350;
    const nearbyEvents = hasCoords
      ? state.events
          .filter((item) => haversineKm(lat, lon, item.lat, item.lon) <= searchRadiusKm)
          .sort((a, b) => Date.parse(b.lastUpdatedAt) - Date.parse(a.lastUpdatedAt))
      : [];

    const verifiedEvents = nearbyEvents.filter((item) => item.epistemicKind !== 'reported_by_media');
    const mediaEvents = nearbyEvents.filter((item) => item.epistemicKind === 'reported_by_media');
    const isLoadingDossier = Boolean(state.countryDossier.loading);
    const parts: string[] = [];

    // 0. Place Toolbar: switch any country/territory, change units, quick Compare link
    parts.push(`
      <div class="place-toolbar">
        <div class="place-switcher-wrap" id="placeCountrySelectorMount"></div>
        <div class="place-tool-actions">
          <button type="button" class="pill-btn" id="btnPlaceToggleUnits" title="Switch metric / imperial units">
            ${state.unitSystem === 'imperial' ? 'Units: °F / mi' : 'Units: °C / km'}
          </button>
          ${
            iso2
              ? `<button type="button" class="pill-btn" id="btnPlaceCompareCountry">Compare ${escapeHtml(iso2)}</button>`
              : ''
          }
        </div>
      </div>
    `);

    if (mapOpen && hasCoords) {
      parts.push(`
        <div class="place-map-legend" role="region" aria-label="Map marker legend">
          <span class="legend-title">Active map focus: ${escapeHtml(anc.name)} (${lat.toFixed(2)}°, ${lon.toFixed(2)}°)</span>
          <span class="legend-pills">
            <span class="legend-dot-item"><span class="l-dot ev"></span> Verified events</span>
            <span class="legend-dot-item"><span class="l-dot infra"></span> Power grid &amp; ports</span>
            <span class="legend-dot-item"><span class="l-dot mob"></span> Air / regional AIS</span>
          </span>
        </div>
      `);
    }

    if (territoryCov?.coverageNote) {
      parts.push(
        `<div class="gap-callout"><strong>Territory coverage notice:</strong> ${escapeHtml(territoryCov.coverageNote)}</div>`,
      );
    }

    if (state.countryDossier.iodaStale) {
      parts.push(
        `<div class="degraded-banner">CAIDA IODA outage monitor timed out — showing cached snapshot if available while other sections remain live.</div>`,
      );
    }

    // 1. Plain-language summary card
    const quickFacts: string[] = [];
    if (ev) {
      quickFacts.push(`${ev.category} event (${ev.confidence} confidence) near ${ev.regionLabel}`);
    }
    if (wx?.weather?.temperature_2m != null) {
      const aqiPart = wx.air?.us_aqi != null ? `, US AQI ${wx.air.us_aqi}` : '';
      quickFacts.push(`Current conditions: ${formatTemperature(wx.weather.temperature_2m, state.unitSystem)}${aqiPart}`);
    }
    if (clim?.anomalyC != null) {
      const deltaC = clim.anomalyC;
      const deltaText =
        state.unitSystem === 'imperial'
          ? `${deltaC >= 0 ? '+' : ''}${(deltaC * 1.8).toFixed(1)}°F`
          : `${deltaC >= 0 ? '+' : ''}${deltaC}°C`;
      quickFacts.push(`5-day vs. 30-day average: ${deltaText}`);
    }
    if (verifiedEvents.length) {
      quickFacts.push(`${verifiedEvents.length} verified alert${verifiedEvents.length === 1 ? '' : 's'} within ${formatDistance(searchRadiusKm, state.unitSystem)}`);
    }
    if (graph.nearbyPlants.length) {
      quickFacts.push(`${graph.nearbyPlants.length} cataloged power plants within ${formatDistance(300, state.unitSystem)}`);
    }
    if (m?.gdp?.usdB != null) {
      quickFacts.push(`${countryName} GDP $${m.gdp.usdB.toLocaleString()}B (${m.gdp.year})`);
    }

    const noLocationNotice =
      anc.kind === 'global'
        ? 'No specific country, city, or coordinate is selected yet. Use the switcher above or Search to inspect any territory worldwide.'
        : hasCoords
          ? isLoadingDossier
            ? 'Loading weather, climate baseline, national accounts, and local feeds...'
            : 'Partial summary shown below based on available public datasets.'
          : 'This territory has limited coordinate and live telemetry coverage; historical country metadata is shown below where published.';

    parts.push(`
      <section class="place-card place-summary-card">
        <div class="place-card-head">
          <div>
            <span class="place-card-kicker">Plain-language overview</span>
            <h2 class="place-card-title">At a glance</h2>
          </div>
          <button type="button" class="pill-btn" id="btnAutoBriefOverview">Evidence &amp; brief &rarr;</button>
        </div>
        <p class="place-summary-copy">${escapeHtml(quickFacts.length ? `${quickFacts.join(' · ')}.` : noLocationNotice)}</p>
      </section>
    `);

    // 2. If active event selected OR chokepoint selected, render dedicated focus block
    if (ev) {
      const evBadge = getEpistemicBadge(ev.epistemicKind);
      const metricEntries = Object.entries(ev.metrics);
      parts.push(`
        <section class="place-card">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">Selected observation</span>
              <h2 class="place-card-title">${escapeHtml(ev.title)}</h2>
            </div>
            <span class="tag ${evBadge.tone}">${escapeHtml(evBadge.label)}</span>
          </div>
          <div class="metric-pair">
            <div>
              <div class="mp-lbl">Source basis &amp; confidence</div>
              <div class="mp-val" style="color:${ev.confidence === 'high' ? 'var(--sage)' : 'var(--ochre)'};">
                ${ev.confidence === 'high' ? 'High confidence' : ev.confidence === 'medium' ? 'Moderate confidence' : 'Low confidence'}
              </div>
              <div class="mp-sub">${escapeHtml(evBadge.shortDescription)}</div>
            </div>
            <div>
              <div class="mp-lbl">Measured intensity / scope</div>
              <div class="mp-val">${escapeHtml(String(metricEntries[0]?.[1] ?? formatDistance(ev.radiusKm, state.unitSystem)))}</div>
              <div class="mp-sub">${escapeHtml(metricEntries.map(([k, v]) => `${k}: ${v}`).join(' · '))}</div>
            </div>
          </div>
          <div class="gap-callout" style="margin-top:8px;">
            <strong>Recorded uncertainties:</strong> ${escapeHtml(ev.uncertainties.join(' '))}
          </div>
          ${
            ev.category === 'seismic'
              ? (() => {
                  const w = solveWadatiSeismicDistance({ tsMinusTpSec: this.activeWadatiDt });
                  return `
                <details class="place-subdetails" style="margin-top:8px;">
                  <summary>Seismic P/S wave arrival estimator (optional calculation)</summary>
                  <div class="place-tool-row">
                    <label for="wadatiInput">Ts - Tp (seconds):</label>
                    <input id="wadatiInput" class="ui-inp" type="number" step="0.5" value="${this.activeWadatiDt}" style="width:90px;" />
                    <span>Estimated distance: <strong>${formatDistance(w.hypocentralDistKm, state.unitSystem)}</strong> (P arrival ${w.pArrivalSec}s)</span>
                  </div>
                </details>`;
                })()
              : ''
          }
        </section>
      `);
    } else if (anc.kind === 'chokepoint') {
      const cpSeries = state.chokepointSeries;
      const recent7 = cpSeries.slice(-7);
      const base23 = cpSeries.slice(0, Math.max(1, cpSeries.length - 7));
      const avg7 = recent7.length ? recent7.reduce((s, r) => s + r.nTotal, 0) / recent7.length : null;
      const avgBase = base23.length ? base23.reduce((s, r) => s + r.nTotal, 0) / base23.length : null;
      const deltaPct = avg7 && avgBase ? Number((((avg7 - avgBase) / avgBase) * 100).toFixed(1)) : null;
      const brent = state.markets?.quotes?.find((q) => q.sym === 'BZ=F');
      parts.push(`
        <section class="place-card">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">Maritime chokepoint · IMF PortWatch (weekly delayed)</span>
              <h2 class="place-card-title">Daily vessel transit &amp; oil benchmark</h2>
            </div>
            <span class="tag ${getEpistemicBadge('delayed_aggregate').tone}">${escapeHtml(getEpistemicBadge('delayed_aggregate').label)}</span>
          </div>
          <div class="metric-pair">
            <div>
              <div class="mp-lbl">PortWatch 7d vs. 30d delta</div>
              <div class="mp-val" style="color:${deltaPct != null && deltaPct < -10 ? 'var(--ochre)' : 'var(--ink)'};">
                ${deltaPct != null ? `${deltaPct >= 0 ? '+' : ''}${deltaPct}%` : 'Syncing...'}
              </div>
              <div class="mp-sub">Avg ${avg7 ? Math.round(avg7) : '—'} vessels/day · Weekly reporting lag</div>
            </div>
            <div>
              <div class="mp-lbl">Brent Crude (delayed EOD)</div>
              <div class="mp-val">${brent?.price != null ? `$${brent.price}` : 'Unavailable'}</div>
              <div class="mp-sub">${brent ? `${brent.chgPct >= 0 ? '+' : ''}${brent.chgPct}% · Yahoo Finance` : 'Market quote unavailable'}</div>
            </div>
          </div>
          <div style="margin-top:10px;">
            ${
              cpSeries.length >= 2
                ? renderSvgLineChart({
                    series: [
                      { label: 'Total vessel calls', values: cpSeries.map((r) => r.nTotal), color: '#f5a524' },
                      { label: 'Tankers', values: cpSeries.map((r) => r.nTanker), color: '#7c9cf5' },
                    ],
                    labels: cpSeries.map((r) => r.date),
                    height: 132,
                  })
                : '<div class="gap-callout">Fetching IMF PortWatch daily transit series...</div>'
            }
          </div>
          <div class="gap-callout" style="margin-top:8px;">
            <strong>Limitation:</strong> PortWatch publishes delayed historical port-call counts. Global real-time satellite AIS requires commercial licensing and is excluded.
          </div>
        </section>
      `);
    }

    // 3. Current Conditions & 30-Day Trend (Weather / AQI / ERA5 Reanalysis)
    const wxMissing = wx?.weather?.temperature_2m == null;
    const wxBadge = !hasCoords
      ? getEpistemicBadge('unavailable')
      : isLoadingDossier
        ? { label: 'Loading', tone: 'muted' }
        : wxMissing
          ? getEpistemicBadge('unavailable')
          : getEpistemicBadge('model_estimate');

    parts.push(`
      <section class="place-card">
        <div class="place-card-head">
          <div>
            <span class="place-card-kicker">Open-Meteo Weather &amp; ERA5 30-day reanalysis</span>
            <h2 class="place-card-title">Conditions &amp; 30-day baseline</h2>
          </div>
          <span class="tag ${wxBadge.tone}">${escapeHtml(wxBadge.label)}</span>
        </div>
        ${
          !hasCoords
            ? `<div class="gap-callout">Weather and ERA5 trend charts require valid geographic coordinates for this place.</div>`
            : isLoadingDossier && wxMissing
              ? `<div class="gap-callout">Loading local temperature, wind, air quality, and 30-day historical baseline...</div>`
              : wxMissing
                ? `<div class="gap-callout">${escapeHtml(state.countryDossier.weatherReason || 'Weather and climate reanalysis temporarily unavailable from Open-Meteo.')}</div>`
                : `
          <div class="metric-pair">
            <div>
              <div class="mp-lbl">Current weather &amp; wind</div>
              <div class="mp-val">${formatTemperature(wx!.weather!.temperature_2m!, state.unitSystem)}</div>
              <div class="mp-sub">Wind ${formatWindSpeed(wx?.weather?.wind_speed_10m, state.unitSystem)} · US AQI ${wx?.air?.us_aqi ?? 'Unavailable'}</div>
            </div>
            <div>
              <div class="mp-lbl">30-day ERA5 baseline &amp; delta</div>
              <div class="mp-val">${clim?.mean30dC != null ? formatTemperature(clim.mean30dC, state.unitSystem) : 'Unavailable'}</div>
              <div class="mp-sub">${
                clim?.anomalyC != null
                  ? `5d anomaly: ${state.unitSystem === 'imperial' ? `${clim.anomalyC >= 0 ? '+' : ''}${(clim.anomalyC * 1.8).toFixed(1)}°F` : `${clim.anomalyC >= 0 ? '+' : ''}${clim.anomalyC}°C`}`
                  : 'Baseline anomaly unavailable'
              }${clim?.precipSumMm != null ? ` · 30d rain ${clim.precipSumMm} mm` : ''}</div>
            </div>
          </div>
          ${
            clim?.seriesC?.length && clim.seriesC.length >= 2
              ? `<div style="margin-top:10px;">${renderSvgLineChart({
                  series: [
                    {
                      label: `Daily mean temp (${state.unitSystem === 'imperial' ? '°F' : '°C'})`,
                      values:
                        state.unitSystem === 'imperial'
                          ? clim.seriesC.map((c) => Number(((c * 9) / 5 + 32).toFixed(1)))
                          : clim.seriesC,
                      color: '#38bdf8',
                    },
                  ],
                  unit: state.unitSystem === 'imperial' ? '°F' : '°C',
                  height: 120,
                })}</div>`
              : ''
          }
        `
        }
      </section>
    `);

    // 4. Active Verified Events Nearby (Strict separation: Verified Sensors/Official vs Media)
    parts.push(`
      <section class="place-card">
        <div class="place-card-head">
          <div>
            <span class="place-card-kicker">Radius: ${formatDistance(searchRadiusKm, state.unitSystem)} · ${Math.round(state.timeWindowHours / 24)}-day window</span>
            <h2 class="place-card-title">Active hazards &amp; alerts nearby</h2>
          </div>
          <a href="#/events" class="pill-btn">All events &rarr;</a>
        </div>
        ${
          !hasCoords
            ? `<div class="gap-callout">Select a country or city with coordinates to check nearby seismic, wildfire, or disaster observations.</div>`
            : verifiedEvents.length
              ? `<div class="hair-list">
                ${verifiedEvents
                  .slice(0, 6)
                  .map((item) => {
                    const badge = getEpistemicBadge(item.epistemicKind);
                    const dist = haversineKm(lat, lon, item.lat, item.lon);
                    return `
                  <div class="hair-row clickable" data-evid="${escapeHtml(item.id)}">
                    <div>
                      <div class="hr-title">${escapeHtml(item.title)}</div>
                      <div class="hr-sub">${escapeHtml(item.regionLabel)} · ${formatDistance(dist, state.unitSystem)} away · ${escapeHtml(formatLocalAndUtc(item.lastUpdatedAt).combined)}</div>
                    </div>
                    <span class="tag ${badge.tone}">${escapeHtml(badge.label)}</span>
                  </div>`;
                  })
                  .join('')}
              </div>`
              : `<div class="gap-callout">No agency-verified seismic, wildfire, or disaster alerts recorded within ${formatDistance(searchRadiusKm, state.unitSystem)} right now.</div>`
        }
        ${
          mediaEvents.length
            ? `<div style="margin-top:10px;">
                <div class="section-label">Media-reported disruptions nearby (unverified single/syndicated articles)</div>
                <div class="hair-list">
                  ${mediaEvents
                    .slice(0, 3)
                    .map(
                      (item) => `
                    <div class="hair-row clickable" data-evid="${escapeHtml(item.id)}">
                      <div>
                        <div class="hr-title">${escapeHtml(item.title)}</div>
                        <div class="hr-sub">${escapeHtml(item.regionLabel)} · ${escapeHtml(formatLocalAndUtc(item.lastUpdatedAt).combined)}</div>
                      </div>
                      <span class="tag ${getEpistemicBadge('reported_by_media').tone}">${escapeHtml(getEpistemicBadge('reported_by_media').label)}</span>
                    </div>`,
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
      </section>
    `);

    // 5. Country Economic Baseline, Trade & Internet Health (Historical + Telemetry separated)
    if (anc.kind !== 'chokepoint') {
      const brent = state.markets?.quotes?.find((q) => q.sym === 'BZ=F');
      const gdpMissing = m?.gdp?.usdB == null;
      const comtradeMissing = m?.comtrade?.exportsUsdB == null;
      const macroReason = state.countryDossier.macroReason || 'Not published in World Bank / Comtrade feed';
      const iodaMissing = Boolean(!isLoadingDossier && (state.countryDossier.iodaStale || state.countryDossier.ioda?.degraded || !state.countryDossier.ioda));
      const iodaEv = !isLoadingDossier && !iodaMissing ? (state.countryDossier.ioda?.events?.length ?? 0) : null;
      const asns = (state.countryDossier.bgp as { asns_ris?: number } | null)?.asns_ris;
      const ixpMissing = Boolean(!isLoadingDossier && state.countryDossier.ixpUnavailable);
      const ixpText = isLoadingDossier
        ? 'Loading peering hubs...'
        : ixpMissing
          ? `Peering hubs unavailable (${state.countryDossier.ixpReason || 'PeeringDB offline/rate-limited'})`
          : `${state.countryDossier.ixps.length} peering hubs indexed`;
      const netBadge = isLoadingDossier
        ? { label: 'Loading', tone: 'muted' }
        : iodaMissing
          ? getEpistemicBadge('unavailable')
          : getEpistemicBadge('direct_observation');

      parts.push(`
        <section class="place-card">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">Country baseline: ${escapeHtml(countryName)} · World Bank &amp; UN Comtrade</span>
              <h2 class="place-card-title">Economy, trade &amp; connectivity</h2>
            </div>
            <span class="tag ${getEpistemicBadge('historical_data').tone}">${escapeHtml(getEpistemicBadge('historical_data').label)}</span>
          </div>
          <div class="metric-pair">
            <div>
              <div class="mp-lbl">National GDP (${escapeHtml(m?.gdp?.year || '—')})</div>
              <div class="mp-val">${!gdpMissing ? `$${m!.gdp!.usdB.toLocaleString()}B` : 'Unavailable'}</div>
              <div class="mp-sub">${
                gdpMissing
                  ? escapeHtml(macroReason)
                  : `CPI ${m?.cpiPct?.value != null ? `${m.cpiPct.value}%` : 'Unavailable'} · Pop ${m?.population?.value ? `${(m.population.value / 1e6).toFixed(1)}M` : 'Unavailable'}`
              }</div>
            </div>
            <div>
              <div class="mp-lbl">Merchandise trade (${escapeHtml(m?.comtrade?.period || '2023')})</div>
              <div class="mp-val">${!comtradeMissing ? `Exp $${m!.comtrade!.exportsUsdB}B` : 'Unavailable'}</div>
              <div class="mp-sub">${
                m?.comtrade?.importsUsdB != null
                  ? `Imp $${m.comtrade.importsUsdB}B · Partner: World`
                  : brent?.price != null
                    ? `Global Brent EOD: $${brent.price}`
                    : 'Comtrade partner flow unpublished'
              }</div>
            </div>
          </div>
          <div class="hair-list" style="margin-top:10px;">
            <div class="hair-row">
              <div>
                <div class="hr-title">National Internet &amp; Peering Status${iso2 ? ` (${escapeHtml(iso2)})` : ''}</div>
                <div class="hr-sub">${
                  isLoadingDossier
                    ? 'Loading 72-hour CAIDA IODA alerts, RIPE RIS ASNs, and PeeringDB hubs...'
                    : `${iodaMissing ? `Outage signal unavailable (${escapeHtml(state.countryDossier.iodaReason || 'IODA unreachable')})` : `${iodaEv} IODA outage alerts (72h)`} · ${asns != null ? `${asns.toLocaleString()} BGP networks (ASNs)` : 'ASN count unavailable'} · ${escapeHtml(ixpText)}`
                }</div>
              </div>
              <span class="tag ${iodaEv && iodaEv > 0 ? 'vermilion' : netBadge.tone}">${iodaEv && iodaEv > 0 ? 'Alert' : escapeHtml(netBadge.label)}</span>
            </div>
          </div>
        </section>
      `);
    }

    // 6. Proximate Power Plants & Populated Cities
    const localPlantsMw = graph.nearbyPlants.reduce((s, p) => s + p.mw, 0);
    if (graph.nearbyCities.length || graph.nearbyPlants.length || ppMix) {
      parts.push(`
        <section class="place-card">
          <div class="place-card-head">
            <div>
              <span class="place-card-kicker">WRI Global Power Plant DB &amp; GeoNames gazetteer</span>
              <h2 class="place-card-title">Nearby power infrastructure &amp; cities</h2>
            </div>
            <span class="tag ${getEpistemicBadge('historical_data').tone}">${escapeHtml(getEpistemicBadge('historical_data').label)}</span>
          </div>
          <p class="place-subcopy">
            ${graph.nearbyPlants.length} nearby power stations (${localPlantsMw.toLocaleString()} MW total capacity)${
              ppMix ? ` · ${escapeHtml(countryName)} WRI catalog total: ${(ppMix.totalMw / 1000).toFixed(1)} GW across ${ppMix.count} facilities.` : '.'
            }
          </p>
          <div class="hair-list">
            ${graph.nearbyCities
              .slice(0, 4)
              .map(
                (c) => `
              <div class="hair-row clickable" data-flylat="${c.lat}" data-flylon="${c.lon}" data-flyz="9">
                <div>
                  <div class="hr-title">${escapeHtml(c.name)}, ${escapeHtml(c.country)}</div>
                  <div class="hr-sub">Population ${(c.pop / 1e6).toFixed(2)}M · ${formatDistance(c.distKm, state.unitSystem)} away</div>
                </div>
                <span class="tag muted">City</span>
              </div>`,
              )
              .join('')}
            ${graph.nearbyPlants
              .slice(0, 4)
              .map(
                (p) => `
              <div class="hair-row clickable" data-flylat="${p.lat}" data-flylon="${p.lon}" data-flyz="12">
                <div>
                  <div class="hr-title">${escapeHtml(p.name)}</div>
                  <div class="hr-sub">${escapeHtml(p.fuel)} · ${Math.round(p.mw).toLocaleString()} MW · ${formatDistance(p.distKm, state.unitSystem)} away</div>
                </div>
                <span class="tag accent">Power plant</span>
              </div>`,
              )
              .join('')}
          </div>
        </section>
      `);
    }

    // 7. On-Demand Imagery, Airspace & Overpasses
    const stacKey = hasCoords ? `${lat.toFixed(1)},${lon.toFixed(1)}` : 'global';
    const stacScenes = hasCoords ? this.stacCache.get(stacKey) : undefined;
    const overheadSats = hasCoords
      ? state.satOmms
          .slice(0, 40)
          .map((o) => computeTopocentricPass(o, lat, lon, new Date()))
          .filter((p): p is NonNullable<typeof p> => Boolean(p && p.elevationDeg > 0))
          .slice(0, 3)
      : [];

    parts.push(`
      <section class="place-card">
        <div class="place-card-head">
          <div>
            <span class="place-card-kicker">Opt-in on-demand queries</span>
            <h2 class="place-card-title">Live airspace, imagery &amp; local cameras</h2>
          </div>
        </div>
        <div class="place-actions-bar">
          <button type="button" class="pill-btn" id="btnScanAir" ${!hasCoords ? 'disabled' : ''}>Scan flights nearby (ADS-B 160 nm)</button>
          <button type="button" class="pill-btn" id="btnLoadStac" ${!hasCoords ? 'disabled' : ''}>Fetch Sentinel-2 imagery</button>
          ${iso2 ? `<button type="button" class="pill-btn" id="btnLoadLazyCams">Check local public cameras (${escapeHtml(iso2)})</button>` : ''}
        </div>
        ${
          overheadSats.length
            ? `<div class="place-subcopy" style="margin-top:8px;"><strong>Estimated orbital passes (CelesTrak J2 model):</strong> ${escapeHtml(
                overheadSats.map((s) => `${s.name} (El ${s.elevationDeg}°)`).join(' · '),
              )}</div>`
            : ''
        }
        ${
          stacScenes
            ? stacScenes.length
              ? `<div class="stac-grid">${stacScenes
                  .slice(0, 2)
                  .map(
                    (s) => `
                  <div class="stac-card">
                    ${s.thumb ? `<img src="${escapeHtml(sanitizeExternalUrl(s.thumb) || '')}" alt="Sentinel-2 preview ${escapeHtml(s.id)}" />` : ''}
                    <div class="stac-meta">
                      <strong>${escapeHtml(s.date)}</strong> · Cloud ${s.cloud}%<br/>
                      <span>ESA Copernicus Open · 10m nominal RGB preview</span>
                    </div>
                  </div>`,
                  )
                  .join('')}</div>`
              : `<div class="gap-callout" style="margin-top:8px;">No recent cloudless Sentinel-2 L2A scenes returned by Element84 STAC for this bounding box.</div>`
            : ''
        }
        ${state.lazyCamerasLoaded && state.layers.cams ? this.renderLazyCameraBox(state, iso2) : ''}
      </section>
    `);

    // 8. Regional Press Reporting (Explicitly Marked Unverified Media)
    const newsScope = anc.kind === 'city' ? anc.name.split(',')[0] : countryName;
    parts.push(`
      <section class="place-card">
        <div class="place-card-head">
          <div>
            <span class="place-card-kicker">Google News RSS · Headline aggregation</span>
            <h2 class="place-card-title">Press reporting (${escapeHtml(newsScope)})</h2>
          </div>
          <span class="tag ${getEpistemicBadge('reported_by_media').tone}">${escapeHtml(getEpistemicBadge('reported_by_media').label)}</span>
        </div>
        ${
          state.countryDossier.news.length
            ? `<div class="hair-list">
              ${state.countryDossier.news
                .slice(0, 5)
                .map((n) => {
                  const safeLink = sanitizeExternalUrl(n.link);
                  return `
                  <div class="hair-row">
                    <div>
                      <div class="hr-title">${escapeHtml(n.title)}</div>
                      <div class="hr-sub">${escapeHtml(n.source || 'News RSS')} · ${escapeHtml(
                        formatLocalAndUtc(n.pubDate).valid ? formatLocalAndUtc(n.pubDate).combined : (n.pubDate || '').slice(5, 22),
                      )} ${safeLink ? `· <a href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">Open article</a>` : ''}</div>
                    </div>
                    <span class="tag ${getEpistemicBadge('reported_by_media').tone}">${escapeHtml(getEpistemicBadge('reported_by_media').label)}</span>
                  </div>`;
                })
                .join('')}
            </div>`
            : `<div class="gap-callout">No public RSS headlines matching "${escapeHtml(newsScope)}" returned right now.</div>`
        }
      </section>
    `);

    // 9. Sources & Limitations Footer
    const partitioned = partitionEvidenceByVerification(graph.citedEvidence);
    parts.push(`
      <section class="place-card place-limitations-card">
        <details class="boundary-details">
          <summary>Sources, verification split &amp; limitations for ${escapeHtml(anc.name)}</summary>
          <div class="boundary-grid">
            <div>
              <strong>What underpins this briefing</strong>
              <ul>
                <li>${partitioned.verified.length} verified agency/measurement records &amp; ${partitioned.mediaAndUnverified.length} unverified media records.</li>
                <li>Weather &amp; 30-day climate via Open-Meteo ERA5 (model reanalysis, not airport METAR sensor stations).</li>
                <li>National GDP &amp; power plants come from historical World Bank &amp; WRI snapshots and may lag current conditions.</li>
              </ul>
            </div>
            <div>
              <strong>Review providers &amp; licenses</strong>
              <p class="place-subcopy">Check full update cadences, regional gaps, and licensing across all documented data providers.</p>
              <a href="#/sources" class="pill-btn">Open Data Sources &amp; Limits &rarr;</a>
            </div>
          </div>
        </details>
      </section>
    `);

    bodyEl.innerHTML = parts.join('');
    this.wireBodyListeners(state, bodyEl, lat, lon, iso2, stacKey);
    void this.attachLazyHlsIfNeeded(bodyEl);
  }

  private renderLazyCameraBox(state: AppState, iso2: string): string {
    const ancCoords = getAnchorCoordinates(state.anchor);
    const baseLat = state.selectedEvent?.lat ?? ancCoords.lat;
    const baseLon = state.selectedEvent?.lon ?? ancCoords.lon;
    const allCountryCams = state.lazyCameras.filter(
      (c) => c.countryIso2 === iso2 && c.status === 'verified_working',
    );
    const cams =
      state.anchor.kind === 'city' && baseLat != null && baseLon != null
        ? allCountryCams.filter((c) => haversineKm(baseLat, baseLon, c.lat, c.lon) <= 180)
        : allCountryCams;
    if (!cams.length) {
      return `<div class="gap-callout" style="margin-top:8px;"><strong>Public camera coverage boundary:</strong> No verified working public feeds indexed ${
        state.anchor.kind === 'city' ? `near ${escapeHtml(state.anchor.name)}` : `for ${escapeHtml(iso2 || 'this territory')}`
      }. Browse the <a href="#/cameras" style="color:var(--accent);">Audited Public Cameras</a> view for agency terms and coverage status.</div>`;
    }
    const pri: Record<string, number> = { mp4: 0, hls: 1, mjpeg: 2, jpg: 3 };
    cams.sort((a, b) => (pri[a.format] ?? 9) - (pri[b.format] ?? 9));
    const idx = this.activeCamIdx % cams.length;
    const cam = cams[idx];
    const kind = cam.format;
    const proxied = cam.corsPlayable && cam.accessMethod === 'direct_https'
      ? cam.streamUrl
      : `/api/cam?url=${encodeURIComponent(cam.streamUrl)}`;

    let media = `<img src="${escapeHtml(proxied)}${proxied.includes('?') ? '&' : '?'}_t=${Date.now()}" alt="${escapeHtml(cam.label)}" />`;
    if (kind === 'hls' || kind === 'mp4') {
      media = `<video src="${escapeHtml(proxied)}" autoplay muted playsinline loop controls></video>`;
    }
    const portalSafe = sanitizeExternalUrl(cam.officialSourceUrl);

    return `
      <div style="margin-top:10px;border-top:1px solid var(--hairline);padding-top:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;flex-wrap:wrap;">
          <span style="font-size:12px;color:var(--ink-2);">Camera ${idx + 1} of ${cams.length} · ${escapeHtml(cam.operator)}</span>
          <button type="button" class="pill-btn" id="btnNextCam">Next feed &rsaquo;</button>
        </div>
        <div class="cam-frame-box" data-camkind="${escapeHtml(kind)}" data-camurl="${escapeHtml(proxied)}">${media}</div>
        <div class="hr-sub" style="margin-top:4px;">${escapeHtml(cam.label)} · ${escapeHtml(cam.region)}${portalSafe ? ` · <a href="${escapeHtml(portalSafe)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">Official portal &#8599;</a>` : ''}</div>
      </div>
    `;
  }

  private async attachLazyHlsIfNeeded(bodyEl: HTMLElement): Promise<void> {
    const box = bodyEl.querySelector('.cam-frame-box') as HTMLElement | null;
    if (!box || box.dataset.camkind !== 'hls') return;
    const vid = box.querySelector('video') as HTMLVideoElement | null;
    const url = box.dataset.camurl;
    if (!vid || !url) return;
    try {
      const mod = await import('hls.js');
      const Hls = mod.default;
      if (Hls && Hls.isSupported()) {
        const hls = new Hls({ enableWorker: true, lowLatencyMode: true });
        hls.loadSource(url);
        hls.attachMedia(vid);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          vid.play().catch(() => {});
        });
      }
    } catch {}
  }

  private renderChronology(
    state: AppState,
    bodyEl: HTMLElement,
    citedEvidence: Array<import('../types/domain').EvidenceRecord>,
  ): void {
    const ancCoords = getAnchorCoordinates(state.anchor);
    const lat = state.selectedEvent?.lat ?? ancCoords.lat;
    const lon = state.selectedEvent?.lon ?? ancCoords.lon;
    const nearbyEvents =
      lat != null && lon != null
        ? state.events
            .filter((e) => haversineKm(lat, lon, e.lat, e.lon) <= 1200)
            .sort((a, b) => Date.parse(b.lastUpdatedAt) - Date.parse(a.lastUpdatedAt))
            .slice(0, 12)
        : [];

    const clim = state.countryDossier.climate as { seriesC?: number[]; mean30dC?: number; anomalyC?: number } | null;

    bodyEl.innerHTML = `
      <div class="section-label">30-day climate trend &amp; regional timeline (${formatDistance(1200, state.unitSystem)} scope)</div>
      ${
        clim?.seriesC?.length
          ? renderSvgLineChart({
              series: [
                {
                  label: `30-day ERA5 daily mean (${state.unitSystem === 'imperial' ? '°F' : '°C'})`,
                  values:
                    state.unitSystem === 'imperial'
                      ? clim.seriesC.map((c) => Number(((c * 9) / 5 + 32).toFixed(1)))
                      : clim.seriesC,
                  color: '#a78bfa',
                },
              ],
              unit: state.unitSystem === 'imperial' ? '°F' : '°C',
              height: 128,
            })
          : '<div class="gap-callout">30-day ERA5 series unavailable or not yet loaded for this location.</div>'
      }
      <div class="hair-list">
        ${
          nearbyEvents.length
            ? nearbyEvents
                .map((e) => {
                  const b = getEpistemicBadge(e.epistemicKind);
                  return `
            <div class="hair-row clickable" data-flylat="${e.lat}" data-flylon="${e.lon}" data-flyz="6">
              <div>
                <div style="font-size:11.5px;color:var(--accent);">${escapeHtml(formatLocalAndUtc(e.lastUpdatedAt).combined)} · ${escapeHtml(b.label)}</div>
                <div class="hr-title">${escapeHtml(e.title)}</div>
                <div class="hr-sub">${escapeHtml(e.regionLabel)} · Confidence: ${escapeHtml(e.confidence)}</div>
              </div>
              <span class="tag ${b.tone}">${escapeHtml(b.label)}</span>
            </div>`;
                })
                .join('')
            : `<div class="gap-callout">No dated cluster events recorded within ${formatDistance(1200, state.unitSystem)} during active ${state.timeWindowHours}h filter.</div>`
        }
      </div>
      ${
        citedEvidence.length
          ? `<div><div class="section-label">Underlying record timestamps</div><div class="hair-list">${citedEvidence
              .map(
                (ev) =>
                  `<div class="hair-row"><div><div class="hr-title">[${escapeHtml(ev.id)}] ${escapeHtml(ev.sourceName)}</div><div class="hr-sub">${escapeHtml(ev.summary)} (${escapeHtml(formatLocalAndUtc(ev.observedAt).utc)})</div></div><span class="tag">${escapeHtml(ev.freshness)}</span></div>`,
              )
              .join('')}</div></div>`
          : ''
      }
    `;

    bodyEl.querySelectorAll('.hair-row.clickable').forEach((row) => {
      row.addEventListener('click', () => {
        const el = row as HTMLElement;
        this.callbacks.onFlyTo(Number(el.dataset.flylat), Number(el.dataset.flylon), Number(el.dataset.flyz || 6));
      });
    });
  }

  private renderBriefTab(
    state: AppState,
    bodyEl: HTMLElement,
    graph: ReturnType<typeof buildInvestigationGraph>,
  ): void {
    const m = state.countryDossier.macro as {
      gdp?: { year: string; usdB: number } | null;
      comtrade?: { period: string; exportsUsdB: number; importsUsdB: number } | null;
    } | null;
    const clim = state.countryDossier.climate as { mean30dC?: number; anomalyC?: number } | null;

    const gaps = [
      'Real-time global satellite AIS requires commercial licensing; Digitraffic AIS covers Baltic waters only and IMF PortWatch reports on a weekly lag.',
      'Public camera directories cover only jurisdictions publishing open transportation/weather agency portals.',
    ];
    if (state.countryDossier.iodaStale) {
      gaps.push('CAIDA IODA live outage stream exceeded timeout; cached snapshot displayed where available.');
    }

    const offlineBrief = assembleCitedBrief({
      title: state.selectedEvent?.title || state.anchor.name,
      anchor: state.anchor,
      events: state.events.slice(0, 8),
      evidence: graph.citedEvidence,
      macroSummary: m?.gdp
        ? `${state.anchor.name} World Bank GDP $${m.gdp.usdB}B (${m.gdp.year}); UN Comtrade 2023 Exports $${m.comtrade?.exportsUsdB ?? '--'}B / Imports $${m.comtrade?.importsUsdB ?? '--'}B.`
        : undefined,
      climateSummary:
        clim?.anomalyC != null
          ? `Open-Meteo ERA5 30d rolling mean ${clim.mean30dC}°C (recent 5d delta ${clim.anomalyC >= 0 ? '+' : ''}${clim.anomalyC}°C).`
          : undefined,
      gaps,
    });

    const displayed = this.activeAiBrief || offlineBrief;

    bodyEl.innerHTML = `
      <div>
        <div class="section-label">Source-cited situation brief (${escapeHtml(this.activeAiProvider)})</div>
        <div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
          <input id="briefPromptInp" class="ui-inp" style="flex:1;min-width:220px;" value="Summarize verified events, conditions, economic baseline, and key gaps." />
          <button type="button" id="btnRunBrief" class="top-btn primary">Generate brief</button>
        </div>
        <pre class="brief-box" id="briefOutBox">${escapeHtml(displayed)}</pre>
      </div>
      <div>
        <div class="section-label">Supporting source records (${graph.citedEvidence.length})</div>
        <div class="hair-list">
          ${graph.citedEvidence
            .map((ev) => {
              const b = getEpistemicBadge(ev.epistemicKind);
              const safeUrl = sanitizeExternalUrl(ev.url);
              return `
            <div class="hair-row">
              <div>
                <div class="hr-title">[${escapeHtml(ev.id)}] ${escapeHtml(ev.sourceName)}</div>
                <div class="hr-sub">${escapeHtml(ev.summary)} · ${escapeHtml(formatLocalAndUtc(ev.observedAt).utc)}${safeUrl ? ` · <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">Source</a>` : ''}</div>
              </div>
              <span class="tag ${b.tone}">${escapeHtml(b.label)}</span>
            </div>`;
            })
            .join('') || '<div class="gap-callout">Select a place or event with active records to inspect direct citations.</div>'}
        </div>
      </div>
      <div>
        <div class="section-label">Notes (saved locally in your browser)</div>
        <textarea id="studioNotesArea" class="ui-textarea" rows="3" placeholder="Record notes, verification questions, or open gaps...">${escapeHtml(state.analystNotes)}</textarea>
      </div>
    `;

    bodyEl.querySelector('#btnRunBrief')?.addEventListener('click', async () => {
      const q = (bodyEl.querySelector('#briefPromptInp') as HTMLInputElement).value;
      const out = bodyEl.querySelector('#briefOutBox') as HTMLElement;
      out.textContent = 'Generating cited summary from retrieved records...';
      const res = await this.callbacks.onSynthesizeAiBrief(q, '');
      this.activeAiProvider = res.provider;
      this.activeAiBrief = res.text;
      out.textContent = res.text;
    });

    bodyEl.querySelector('#studioNotesArea')?.addEventListener('input', (e) => {
      const val = (e.target as HTMLTextAreaElement).value;
      state.analystNotes = val;
      try {
        localStorage.setItem('reticle_notes', val);
      } catch {}
    });
  }

  private wireBodyListeners(
    state: AppState,
    bodyEl: HTMLElement,
    lat: number,
    lon: number,
    iso2: string,
    stacKey: string,
  ): void {
    const csMount = bodyEl.querySelector('#placeCountrySelectorMount') as HTMLElement | null;
    if (csMount) {
      mountCountrySelector(csMount, {
        countriesMeta: state.countriesMeta,
        selectedIso2: state.anchor.kind === 'country' ? state.anchor.iso2 || null : null,
        placeholder: 'Switch country or territory (~249)...',
        allowGlobal: false,
        onSelect: (meta) => {
          if (meta) this.callbacks.onSelectCountry(meta);
        },
      });
    }

    bodyEl.querySelector('#btnPlaceToggleUnits')?.addEventListener('click', () => {
      this.callbacks.onToggleUnits();
    });

    bodyEl.querySelector('#btnPlaceCompareCountry')?.addEventListener('click', () => {
      if (iso2) this.callbacks.onCompareCountry(iso2);
    });

    bodyEl.querySelectorAll<HTMLElement>('.hair-row.clickable[data-evid]').forEach((row) => {
      row.addEventListener('click', () => {
        const match = state.events.find((x) => x.id === row.dataset.evid);
        if (match) this.callbacks.onSelectEvent(match);
      });
    });

    bodyEl.querySelectorAll<HTMLElement>('.hair-row.clickable[data-flylat]').forEach((row) => {
      row.addEventListener('click', () => {
        this.callbacks.onFlyTo(Number(row.dataset.flylat), Number(row.dataset.flylon), Number(row.dataset.flyz || 9));
      });
    });

    bodyEl.querySelector('#wadatiInput')?.addEventListener('change', (e) => {
      this.activeWadatiDt = Number((e.target as HTMLInputElement).value || 18.5);
      this.renderBody(state, bodyEl);
    });

    bodyEl.querySelector('#btnScanAir')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = 'Scanning ADS-B...';
      await this.callbacks.onLoadAirspace(lat, lon);
      this.renderBody(state, bodyEl);
    });

    bodyEl.querySelector('#btnLoadStac')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = 'Querying Sentinel-2 STAC...';
      const scenes = await this.callbacks.onSearchStac(lat, lon);
      this.stacCache.set(stacKey, scenes);
      this.renderBody(state, bodyEl);
    });

    bodyEl.querySelector('#btnLoadLazyCams')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = 'Loading local catalog...';
      await this.callbacks.onLoadLazyCameras(iso2);
      this.renderBody(state, bodyEl);
    });

    bodyEl.querySelector('#btnAutoBriefOverview')?.addEventListener('click', () => {
      this.callbacks.onOpenBriefTab?.();
    });

    bodyEl.querySelector('#btnNextCam')?.addEventListener('click', () => {
      this.activeCamIdx++;
      this.renderBody(state, bodyEl);
    });
  }
}
