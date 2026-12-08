import { renderLatticeAiRichHtml } from '../core/aiFormatter';
import { escapeHtml, formatTabularNum } from '../core/format';
import { haversineKm, type DecodedCountry } from '../core/geo';
import type { TacticalReconPayload } from '../data/gateway';
import { getCountryLiveVideoCoverage, NO_LIVE_VIDEO_MESSAGE, type LiveVideoSource } from '../core/liveVideo';
import type { NormalizedAirTrack } from '../core/mobility';
import type { PropagatedSatellite } from '../core/orbital';
import { buildCameraCoverageMessage, formatCameraMediaSrc } from '../services/camerasService';
import { isFeedProcessingAuthorized, type LiveVideoIntelligenceResult } from '../services/videoIntelligenceService';
import type { LiveManifestProbeResult } from '../services/videoRegistryService';
import { isCameraWatched } from '../services/videoWatchlistService';
import type { InspectorSectionId } from '../shell/LatticeShell';
import type {
  CanonicalEvent,
  CityGazetteerEntry,
  CountryMeta,
  PowerPlantTuple,
  VerifiedCameraRecord,
} from '../types/domain';

export type SelectedLatticeEntity =
  | { kind: 'country'; country?: DecodedCountry; meta?: CountryMeta; lat: number; lon: number }
  | { kind: 'city'; city: CityGazetteerEntry & { capital?: boolean } }
  | { kind: 'chokepoint'; portid: string; name: string; country: string; lat: number; lon: number }
  | { kind: 'event'; event: CanonicalEvent }
  | { kind: 'plant'; plant: PowerPlantTuple }
  | { kind: 'camera'; camera: VerifiedCameraRecord }
  | { kind: 'flight'; flight: NormalizedAirTrack }
  | { kind: 'sat'; sat: PropagatedSatellite }
  | { kind: 'buoy'; buoy: { stn: string; lat: number; lon: number; waveM: number | null; seaTempC: number | null } }
  | { kind: 'ais'; ais: { mmsi?: number; geometry?: { coordinates: [number, number] }; properties?: { sog?: number } } }
  | { kind: 'coord'; label: string; lat: number; lon: number };

export interface LiveLocationTelemetry {
  loading?: boolean;
  weatherText?: string;
  aqiText?: string;
  elevationM?: number | null;
  overpasses?: Array<{ name: string; noradId: number; etaMin: number; distKm: number }>;
  airspaceLoading?: boolean;
  localFlights?: NormalizedAirTrack[];
  gnssDegradedCount?: number;
  stacLoading?: boolean;
  stacScenes?: Array<{ id?: string; datetime?: string; cloudCover?: number; preview?: string; mgrs?: string }>;
  newsItems?: Array<{ title: string; link: string; pubDate: string; source: string }>;
  hlsProbe?: {
    streamId?: string;
    loading: boolean;
    result?: LiveManifestProbeResult;
  };
  videoIntel?: {
    streamId?: string;
    loading: boolean;
    result?: LiveVideoIntelligenceResult;
  };
  tacticalRecon?: TacticalReconPayload | null;
}

export function renderLiveVideoIntelBody(
  authorized: boolean,
  loading: boolean,
  res?: LiveVideoIntelligenceResult,
): string {
  if (loading) {
    return `<div style="font-size:12px;color:var(--neon-cyan);">Sampling dual-frame motion signal &amp; querying Vision AI engine...</div>`;
  }
  if (!res) {
    return `<div style="font-size:11.5px;color:var(--text-muted);line-height:1.45;">
      ${authorized
        ? 'Run <strong>Analyze Live Frame</strong> or choose a tactical preset above to assess weather, congestion, visibility, and active motion.'
        : 'Live playback, tactical HUD optics, and multi-agency registry recon are active for this broadcast.'}
    </div>`;
  }
  const px = res.pixelMetrics;
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
      <span class="epistemic-pill" style="color:${res.authorized ? '#22e58b' : 'var(--neon-yellow)'};">
        ${escapeHtml(res.authorized ? 'VISUAL INTELLIGENCE' : 'LIVE BROADCAST')}
      </span>
      <span class="mono-meta" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(res.providerUsed)}</span>
    </div>
    <div style="font-size:12px;color:var(--text-primary);line-height:1.5;margin-bottom:6px;">
      ${renderLatticeAiRichHtml(res.summaryText)}
    </div>
    ${px ? `
      <div class="hls-intel-metrics tabular">
        <span>Light: <strong>${escapeHtml(px.lightRegime)}</strong> (${px.meanLuma}/255)</span>
        <span>Motion Δ: <strong>${px.motionDeltaPct !== null ? `${px.motionDeltaPct}%` : '--'}</strong></span>
        <span>Contrast σ=${px.contrastStd}</span>
      </div>
    ` : ''}
    <div style="font-size:11px;color:var(--text-muted);line-height:1.4;margin-top:4px;">
      ${escapeHtml(res.weatherCorrelation)} &middot; ${escapeHtml(res.limitationsNote)}
    </div>
  `;
}

export interface EntityContextData {
  powerByCountryFuel?: Record<string, { totalMw: number; count: number; fuels: Record<string, number> }>;
  allCities: CityGazetteerEntry[];
  allPlants: PowerPlantTuple[];
  allChokepoints: Array<{ portid: string; name: string; country: string; lat: number; lon: number }>;
  allEvents: CanonicalEvent[];
  allCameras: VerifiedCameraRecord[];
  asyncCountryDetail?: {
    loading: boolean;
    gdpPerCap?: string;
    inflation?: string;
    weatherSummary?: string;
    iodaEventsCount?: number | null;
    ixpCount?: number | null;
  };
  asyncPortSeries?: {
    loading: boolean;
    latestDate?: string;
    nTotal?: number;
    nCargo?: number;
    nTanker?: number;
  };
  liveTelemetry?: LiveLocationTelemetry;
  liveVideoSources?: LiveVideoSource[];
  aiBrief?: {
    loading?: boolean;
    providerUsed?: string;
    text?: string;
  };
}

export type RelatedJumpTarget =
  | { kind: 'city'; city: CityGazetteerEntry }
  | { kind: 'plant'; plant: PowerPlantTuple }
  | { kind: 'chokepoint'; cp: { portid: string; name: string; country: string; lat: number; lon: number } }
  | { kind: 'event'; event: CanonicalEvent };

function solarClockStr(lon: number): string {
  const hrs = Math.round(lon / 15);
  return `${new Date(Date.now() + hrs * 3_600_000).toISOString().slice(11, 16)} (UTC${hrs >= 0 ? `+${hrs}` : hrs})`;
}

export function getEntityLatLon(ent: SelectedLatticeEntity): { lat: number; lon: number; label: string; subtitle: string } {
  switch (ent.kind) {
    case 'country':
      return {
        lat: ent.meta?.lat || ent.country?.centroid[1] || ent.lat,
        lon: ent.meta?.lon || ent.country?.centroid[0] || ent.lon,
        label: ent.meta?.name || ent.country?.name || 'Territory',
        subtitle: `${ent.meta?.region || 'Territory'}${ent.meta?.subregion ? ` · ${ent.meta.subregion}` : ''}`,
      };
    case 'city':
      return { lat: ent.city.lat, lon: ent.city.lon, label: ent.city.name, subtitle: `${ent.city.country} (${ent.city.iso2})` };
    case 'chokepoint':
      return { lat: ent.lat, lon: ent.lon, label: ent.name, subtitle: `Maritime Chokepoint · ${ent.country}` };
    case 'event':
      return {
        lat: ent.event.lat,
        lon: ent.event.lon,
        label: ent.event.title,
        subtitle: `${ent.event.category.toUpperCase()} · Confidence: ${ent.event.confidence}`,
      };
    case 'plant':
      return { lat: ent.plant[4], lon: ent.plant[5], label: ent.plant[0], subtitle: `Power Facility · ${ent.plant[2]}` };
    case 'camera':
      return {
        lat: ent.camera.lat,
        lon: ent.camera.lon,
        label: ent.camera.label,
        subtitle: `${ent.camera.category} · ${ent.camera.countryName}`,
      };
    case 'flight':
      return {
        lat: ent.flight.lat,
        lon: ent.flight.lon,
        label: ent.flight.callsign,
        subtitle: `Civil ADS-B Aircraft · ${ent.flight.phase.toUpperCase()}`,
      };
    case 'sat':
      return {
        lat: ent.sat.lat,
        lon: ent.sat.lon,
        label: ent.sat.name,
        subtitle: `Orbital Craft · NORAD #${ent.sat.noradId}`,
      };
    case 'buoy':
      return {
        lat: ent.buoy.lat,
        lon: ent.buoy.lon,
        label: `NOAA Buoy #${ent.buoy.stn}`,
        subtitle: 'Moored Marine Meteorological Station',
      };
    case 'ais': {
      const coords = ent.ais.geometry?.coordinates || [0, 0];
      return {
        lat: coords[1],
        lon: coords[0],
        label: `AIS MMSI ${ent.ais.mmsi ?? 'Unknown'}`,
        subtitle: 'Baltic Regional Maritime Vessel',
      };
    }
    case 'coord':
      return { lat: ent.lat, lon: ent.lon, label: ent.label, subtitle: 'Point Spatial Anchor' };
  }
}

export function collectNearbyRelations(
  ent: SelectedLatticeEntity,
  ctx: EntityContextData,
): Array<{ id: string; relLabel: string; name: string; distanceKm: number; target: RelatedJumpTarget }> {
  const origin = getEntityLatLon(ent);
  const items: Array<{ id: string; relLabel: string; name: string; distanceKm: number; target: RelatedJumpTarget }> = [];

  ctx.allCities
    .map((c) => ({ c, d: haversineKm(origin.lat, origin.lon, c.lat, c.lon) }))
    .filter((x) => x.d > 2 && x.d <= 650)
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .forEach(({ c, d }, i) => {
      items.push({
        id: `rel-city-${i}`,
        relLabel: 'Urban hub',
        name: `${c.name} (${c.iso2})`,
        distanceKm: d,
        target: { kind: 'city', city: c },
      });
    });

  ctx.allChokepoints
    .map((cp) => ({ cp, d: haversineKm(origin.lat, origin.lon, cp.lat, cp.lon) }))
    .filter((x) => x.d > 1 && x.d <= 1500)
    .sort((a, b) => a.d - b.d)
    .slice(0, 2)
    .forEach(({ cp, d }, i) => {
      items.push({
        id: `rel-cp-${i}`,
        relLabel: 'Maritime corridor',
        name: cp.name,
        distanceKm: d,
        target: { kind: 'chokepoint', cp },
      });
    });

  ctx.allPlants
    .map((p) => ({ p, d: haversineKm(origin.lat, origin.lon, p[4], p[5]) }))
    .filter((x) => x.d > 1 && x.d <= 550)
    .sort((a, b) => b.p[3] - a.p[3])
    .slice(0, 2)
    .forEach(({ p, d }, i) => {
      items.push({
        id: `rel-plant-${i}`,
        relLabel: `${p[2]} generation`,
        name: `${p[0]} (${Math.round(p[3])} MW)`,
        distanceKm: d,
        target: { kind: 'plant', plant: p },
      });
    });

  ctx.allEvents
    .map((ev) => ({ ev, d: haversineKm(origin.lat, origin.lon, ev.lat, ev.lon) }))
    .filter((x) => x.d > 0.5 && x.d <= 900)
    .sort((a, b) => a.d - b.d)
    .slice(0, 2)
    .forEach(({ ev, d }, i) => {
      items.push({
        id: `rel-ev-${i}`,
        relLabel: `Recent ${ev.category}`,
        name: ev.title,
        distanceKm: d,
        target: { kind: 'event', event: ev },
      });
    });

  return items;
}

export function renderEntityInspectorTab(
  ent: SelectedLatticeEntity,
  tab: InspectorSectionId,
  ctx: EntityContextData,
): { html: string; jumpTargets: Map<string, RelatedJumpTarget>; briefMarkdown: string } {
  const origin = getEntityLatLon(ent);
  const relations = collectNearbyRelations(ent, ctx);
  const jumpTargets = new Map<string, RelatedJumpTarget>();
  relations.forEach((r) => jumpTargets.set(r.id, r.target));

  const nearbyEvents = ctx.allEvents
    .map((ev) => ({ ev, distKm: haversineKm(origin.lat, origin.lon, ev.lat, ev.lon) }))
    .filter((x) => x.distKm <= (ent.kind === 'country' ? 1400 : 550))
    .sort((a, b) => Date.parse(b.ev.firstObservedAt) - Date.parse(a.ev.firstObservedAt))
    .slice(0, 12);

  const briefMarkdown = buildBriefMarkdown(ent, origin.label, nearbyEvents.length, relations.length);

  if (tab === 'chronology') {
    const rowsHtml = nearbyEvents.length
      ? nearbyEvents
          .map(
            ({ ev, distKm }) => `
              <div class="chron-row">
                <div class="chron-meta">
                  <span class="tabular">${escapeHtml(ev.firstObservedAt.replace('T', ' ').slice(0, 16))} UTC</span>
                  <span class="epistemic-pill">${escapeHtml(ev.epistemicKind.replace('_', ' '))}</span>
                </div>
                <div style="font-size:12.5px;color:var(--text-primary);font-weight:500;">${escapeHtml(ev.title)}</div>
                <div style="font-size:11.5px;color:var(--text-muted);">${Math.round(distKm)} km away · Sources: ${escapeHtml(ev.sourceIds.join(', '))}</div>
              </div>`,
          )
          .join('')
      : `<p style="margin:0;color:var(--text-muted);font-size:12px;">No recorded temporal events within regional radius for the active window.</p>`;

    const newsItems = ctx.liveTelemetry?.newsItems || [];
    const newsHtml = newsItems.length
      ? `<div class="flat-section">
          <div class="flat-label">Regional media headlines (${newsItems.length})</div>
          ${newsItems
            .slice(0, 6)
            .map(
              (n) => `
                <div class="chron-row">
                  <div class="chron-meta">
                    <span class="tabular">${escapeHtml((n.pubDate || '').slice(0, 16))}</span>
                    <span class="epistemic-pill">Media report</span>
                  </div>
                  <a href="${escapeHtml(n.link)}" target="_blank" rel="noopener noreferrer" style="font-size:12px;color:var(--accent-primary);text-decoration:none;display:block;font-weight:500;">${escapeHtml(n.title)}</a>
                  <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(n.source || 'News RSS')}</div>
                </div>`,
            )
            .join('')}
        </div>`
      : '';

    return {
      html: `
        <div class="flat-section">
          <div class="flat-label">Nearby observation timeline (${nearbyEvents.length})</div>
          ${rowsHtml}
        </div>
        ${newsHtml}
      `,
      jumpTargets,
      briefMarkdown,
    };
  }

  if (tab === 'relationships') {
    const cx = 160;
    const cy = 96;
    const nodes = relations.slice(0, 6);
    const svgNodes = nodes
      .map((node, i) => {
        const angle = (i / Math.max(1, nodes.length)) * Math.PI * 2 - Math.PI / 2;
        const nx = Math.round(cx + Math.cos(angle) * 110);
        const ny = Math.round(cy + Math.sin(angle) * 66);
        const short = node.name.length > 18 ? `${node.name.slice(0, 16)}..` : node.name;
        return `
          <line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="rgba(255,79,163,0.48)" stroke-width="1.3" />
          <circle cx="${nx}" cy="${ny}" r="4.5" fill="#22e58b" stroke="#0b0d13" stroke-width="1" />
          <text x="${nx}" y="${ny + (ny > cy ? 13 : -9)}" text-anchor="middle" fill="#cbbfe0" font-size="9">${escapeHtml(short)}</text>
        `;
      })
      .join('');

    const html = `
      <div class="flat-section">
        <div class="flat-label">Spatial dependency graph (${nodes.length} links)</div>
        ${
          nodes.length
            ? `
              <div class="graph-svg-wrap">
                <svg viewBox="0 0 320 192" width="100%" height="176" role="img" aria-label="Spatial relationships diagram">
                  ${svgNodes}
                  <circle cx="${cx}" cy="${cy}" r="6.5" fill="#ff4fa3" stroke="#f6f4fb" stroke-width="1.5" />
                  <text x="${cx}" y="${cy + 16}" text-anchor="middle" fill="#edf1f7" font-size="10" font-weight="600">${escapeHtml(origin.label.slice(0, 22))}</text>
                </svg>
              </div>
              <div>
                ${relations
                  .map(
                    (r) => `
                      <button type="button" class="rel-btn-row" data-rel-jump="${r.id}">
                        <span>
                          <span style="display:block;font-weight:500;">${escapeHtml(r.name)}</span>
                          <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(r.relLabel)}</span>
                        </span>
                        <span class="mono-meta tabular" style="font-size:11px;color:var(--text-secondary);">${Math.round(r.distanceKm)} km &rarr;</span>
                      </button>`,
                  )
                  .join('')}
              </div>`
            : `<p style="margin:0;color:var(--text-muted);font-size:12px;">No nearby spatial infrastructure or corridors mapped within threshold radius.</p>`
        }
      </div>
    `;
    return { html, jumpTargets, briefMarkdown };
  }

  if (tab === 'evidence') {
    const provenanceItems: Array<{ id: string; name: string; kind: string; detail: string }> = [
      { id: 'E-1', name: 'Natural Earth 110m / 50m (2024)', kind: 'Reference Baseline', detail: `Coordinate anchor ${origin.lat.toFixed(3)}°, ${origin.lon.toFixed(3)}°` },
    ];
    if (ent.kind === 'country') {
      provenanceItems.push({ id: 'E-2', name: 'World Bank Open Data & WRI v1.3', kind: 'Delayed / Historical', detail: 'National GDP, inflation metrics, and mapped power capacity.' });
    }
    if (ent.kind === 'camera') {
      provenanceItems.push({
        id: 'E-2',
        name: ent.camera.operator,
        kind: ent.camera.format === 'jpg' ? 'Periodic Snapshot' : 'Public Stream',
        detail: `${ent.camera.licenseTerms} (Last checked ${ent.camera.lastCheckedAt || 'unknown'})`,
      });
    }
    if (nearbyEvents.length) {
      provenanceItems.push({
        id: `E-${provenanceItems.length + 1}`,
        name: nearbyEvents[0].ev.sourceIds.join(' / '),
        kind: 'Near-real-time Observation',
        detail: `${nearbyEvents.length} regional events within active temporal window.`,
      });
    }

    const html = `
      <div class="flat-section">
        <div class="flat-label">Source provenance (${provenanceItems.length})</div>
        ${provenanceItems
          .map(
            (ev) => `
              <div class="ev-card">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                  <strong class="mono-meta" style="color:var(--accent-primary);">[${ev.id}] ${escapeHtml(ev.name)}</strong>
                  <span class="epistemic-pill">${escapeHtml(ev.kind)}</span>
                </div>
                <div style="color:var(--text-secondary);font-size:12px;">${escapeHtml(ev.detail)}</div>
              </div>`,
          )
          .join('')}
      </div>
      <div class="flat-section">
        <div class="flat-label">Known coverage gaps &amp; actions</div>
        <p style="margin:0 0 10px;color:var(--text-muted);font-size:12px;">
          Static asset registries (WRI, Natural Earth) do not imply live operational status. Media or regional telemetry outside covered networks is explicitly omitted.
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="util-btn" id="btnRunAiBrief">${ctx.aiBrief?.loading ? 'Synthesizing...' : 'Run Autonomous Risk Synthesis'}</button>
          <button type="button" class="util-btn" id="btnCopyBriefMd">Copy Markdown Brief</button>
          <button type="button" class="util-btn" id="btnSaveEntityView">Save Investigation</button>
        </div>
        ${
          ctx.aiBrief?.text
            ? `<div class="ev-card" style="margin-top:10px;border-left:2px solid var(--neon-cyan);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                  <strong class="mono-meta" style="font-size:11px;color:var(--neon-cyan);">SITUATIONAL INTELLIGENCE BRIEF</strong>
                  <span class="epistemic-pill">${escapeHtml(ctx.aiBrief.providerUsed || 'LATTICE Intelligence')}</span>
                </div>
                ${renderLatticeAiRichHtml(ctx.aiBrief.text)}
              </div>`
            : ''
        }
        <div id="inspectorActionMsg" style="margin-top:6px;font-size:11.5px;color:var(--tone-observed);"></div>
      </div>
    `;
    return { html, jumpTargets, briefMarkdown };
  }

  const wrapWithRecon = (coreHtml: string, includeEarthRecon = true): { html: string; jumpTargets: Map<string, RelatedJumpTarget>; briefMarkdown: string } => ({
    html: `${coreHtml}${includeEarthRecon ? renderLiveSpatialReconSection(ctx.liveTelemetry, origin) : ''}`,
    jumpTargets,
    briefMarkdown,
  });

  // Default: Overview Tab per entity type
  if (ent.kind === 'country') {
    const m = ent.meta;
    const iso3 = m?.iso3 || '';
    const grid = iso3 && ctx.powerByCountryFuel ? ctx.powerByCountryFuel[iso3] : undefined;
    const fuelsList = grid
      ? Object.entries(grid.fuels)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([k, v]) => `${escapeHtml(k)} ${formatTabularNum(v, 0)} MW`)
          .join(' · ')
      : 'Data not available';
    const asyncD = ctx.asyncCountryDetail;
    const hlsCov = m && ctx.liveVideoSources ? getCountryLiveVideoCoverage(m.iso2, m.name, ctx.liveVideoSources) : null;
    const camMsg = hlsCov
      ? hlsCov.hasCoverage
        ? `${hlsCov.count} verified HLS live streams`
        : NO_LIVE_VIDEO_MESSAGE
      : m
        ? buildCameraCoverageMessage(m.iso2, m.name).title
        : NO_LIVE_VIDEO_MESSAGE;

    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label">Geographic identity</div>
          <table class="kv-table">
            <tbody>
              <tr><td>ISO / M49</td><td class="tabular">${escapeHtml(m?.iso2 || '—')} / ${escapeHtml(m?.iso3 || ent.country?.numId || '—')}</td></tr>
              <tr><td>Capital</td><td>${escapeHtml(m?.capital || 'Not listed')}</td></tr>
              <tr><td>Solar time (approx)</td><td class="tabular">${escapeHtml(solarClockStr(origin.lon))}</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${ent.lat.toFixed(2)}°, ${ent.lon.toFixed(2)}°</td></tr>
              <tr><td>Income group</td><td>${escapeHtml(m?.incomeLevel || 'Not classified')}</td></tr>
            </tbody>
          </table>
        </div>
        <div class="flat-section">
          <div class="flat-label">Current conditions &amp; indicators</div>
          <table class="kv-table">
            <tbody>
              <tr><td>Local weather (model/obs)</td><td>${escapeHtml(asyncD?.loading ? 'Loading...' : asyncD?.weatherSummary || 'Unavailable')}</td></tr>
              <tr><td>GDP per capita (WB)</td><td class="tabular">${escapeHtml(asyncD?.loading ? 'Loading...' : asyncD?.gdpPerCap || 'Unavailable')}</td></tr>
              <tr><td>CPI inflation (WB)</td><td class="tabular">${escapeHtml(asyncD?.loading ? 'Loading...' : asyncD?.inflation || 'Unavailable')}</td></tr>
              <tr><td>IODA network alerts</td><td class="tabular">${asyncD?.iodaEventsCount !== undefined && asyncD.iodaEventsCount !== null ? asyncD.iodaEventsCount : 'Unavailable'}</td></tr>
              <tr><td>Audited public cameras</td><td>${escapeHtml(camMsg)}</td></tr>
            </tbody>
          </table>
        </div>
        <div class="flat-section">
          <div class="flat-label">Power generation capacity (WRI v1.3)</div>
          <table class="kv-table">
            <tbody>
              <tr><td>Mapped plants</td><td class="tabular">${grid ? formatTabularNum(grid.count, 0) : '0'}</td></tr>
              <tr><td>Installed capacity</td><td class="tabular">${grid ? `${formatTabularNum(grid.totalMw, 0)} MW` : 'Unavailable'}</td></tr>
              <tr><td>Primary mix</td><td>${fuelsList}</td></tr>
            </tbody>
          </table>
        </div>
      `);
  }

  if (ent.kind === 'camera') {
    const cam = ent.camera;
    const isHls = cam.format === 'hls';
    const mediaUrl = formatCameraMediaSrc(cam);
    if (isHls) {
      const probe = ctx.liveTelemetry?.hlsProbe?.streamId === cam.id ? ctx.liveTelemetry.hlsProbe : undefined;
      const probeRes = probe?.result;
      const healthLabel = probe?.loading
        ? 'PROBING UPSTREAM .M3U8...'
        : probeRes
          ? `HEALTH: ${probeRes.playbackHealth}`
          : 'STREAM: ADAPTIVE HLS';
      const healthColor = probeRes
        ? probeRes.playbackHealth === 'LIVE'
          ? '#34d399'
          : probeRes.playbackHealth === 'ACCESS RESTRICTED'
            ? 'var(--tone-amber)'
            : 'var(--tone-alert)'
        : 'var(--neon-cyan)';
      return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label" style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <span>Live Adaptive Video Stream</span>
            <div style="display:flex;gap:5px;align-items:center;">
              <button type="button" class="util-btn ${isCameraWatched(cam.id) ? 'active' : ''}" id="btnWatchHlsFeed" style="height:22px;padding:0 8px;font-size:11px;">
                ${isCameraWatched(cam.id) ? 'Watching' : 'Watch Feed'}
              </button>
              <button type="button" class="util-btn" id="btnVerifyHlsHealth" ${probe?.loading ? 'disabled' : ''} style="height:22px;padding:0 9px;font-size:11px;">
                ${probe?.loading ? 'Checking...' : 'Check Stream'}
              </button>
            </div>
          </div>
          <div id="latticeHlsStage" data-hls-id="${escapeHtml(cam.id)}"></div>
          <div class="cam-frame-box" id="hlsProbeMetaBox" style="margin-top:8px;padding:10px 12px;border-left:2px solid ${healthColor};">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;gap:6px;flex-wrap:wrap;">
              <span class="epistemic-pill">LIVE STREAM</span>
              <span class="epistemic-pill" id="hlsHealthBadge" style="color:${healthColor};border-color:${healthColor};">${escapeHtml(healthLabel)}</span>
            </div>
            <div id="hlsProbeSummaryText" style="font-size:11.5px;color:var(--text-secondary);line-height:1.45;">
              ${probeRes
                ? `<strong>${escapeHtml(probeRes.reason)}</strong> · ${probeRes.isMasterPlaylist ? `${probeRes.variantCount} variant(s)` : `${probeRes.segmentCount} active segment(s)`} · ${probeRes.latencyMs}ms response.`
                : `Live public broadcast (${escapeHtml(cam.countryName)}). Real-time optical tracking &amp; tactical telemetry ready.`
              }
            </div>
          </div>
          ${(() => {
            const auth = isFeedProcessingAuthorized(cam);
            const vIntel = ctx.liveTelemetry?.videoIntel?.streamId === cam.id ? ctx.liveTelemetry.videoIntel : undefined;
            return `
              <div class="hls-intel-card" id="hlsIntelCard">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
                  <span class="flat-label" style="margin:0;">AI Vision &amp; Scene Analysis</span>
                  <button type="button" class="util-btn active" id="btnAnalyzeLiveFrame" ${!auth || vIntel?.loading ? 'disabled' : ''} style="height:23px;padding:0 9px;font-size:11px;">
                    ${!auth ? 'HUD View' : vIntel?.loading ? 'Analyzing...' : 'Analyze Live Frame'}
                  </button>
                </div>
                <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;">
                  <button type="button" class="util-btn" data-vintel-preset="Assess perimeter security, suspicious activity, crowd congregation, and emergency access." ${!auth || vIntel?.loading ? 'disabled' : ''} style="height:22px;padding:0 7px;font-size:10px;border-color:var(--neon-pink);color:var(--neon-pink);">Police Scan</button>
                  <button type="button" class="util-btn" data-vintel-preset="Evaluate precipitation, road surface wetness, fog/visibility range, and wind indicators." ${!auth || vIntel?.loading ? 'disabled' : ''} style="height:22px;padding:0 7px;font-size:10px;border-color:var(--neon-yellow);color:var(--neon-yellow);">Weather Check</button>
                  <button type="button" class="util-btn" data-vintel-preset="Classify vehicle density, lane congestion severity, heavy transport presence, and bottleneck risk." ${!auth || vIntel?.loading ? 'disabled' : ''} style="height:22px;padding:0 7px;font-size:10px;border-color:var(--neon-green);color:var(--neon-green);">Traffic Flow</button>
                </div>
                <div class="hls-qa-row">
                  <input
                    type="text"
                    id="hlsQaInput"
                    class="hls-qa-input"
                    placeholder="${auth ? 'Optional tactical focus parameter...' : 'Frame ops blocked on display-only broadcast'}"
                    ${!auth ? 'disabled' : ''}
                  />
                  <button type="button" class="util-btn" id="btnAskLiveFeed" ${!auth || vIntel?.loading ? 'disabled' : ''} style="height:26px;padding:0 9px;font-size:11px;border-color:var(--neon-yellow);color:var(--neon-yellow);">Run Audit</button>
                </div>
                <div id="hlsIntelResultSlot" style="margin-top:8px;">
                  ${renderLiveVideoIntelBody(auth, Boolean(vIntel?.loading), vIntel?.result)}
                </div>
              </div>
            `;
          })()}
          <table class="kv-table">
            <tbody>
              <tr><td>Provider</td><td>${escapeHtml(cam.operator)}</td></tr>
              <tr><td>Category</td><td>${escapeHtml(cam.category)}</td></tr>
              <tr><td>License &amp; terms</td><td>${escapeHtml(cam.licenseTerms)}</td></tr>
              <tr><td>Stream host</td><td class="tabular">${escapeHtml(new URL(cam.streamUrl).hostname)}</td></tr>
              <tr><td>Last check</td><td class="tabular" id="hlsLastAuditCell">${escapeHtml(((probeRes?.checkedAt || cam.lastCheckedAt || 'Active')).replace('T', ' ').slice(0, 19))} UTC</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${cam.lat.toFixed(4)}°, ${cam.lon.toFixed(4)}°</td></tr>
            </tbody>
          </table>
        </div>
      `);
    }
    if (cam.format === 'mp4') {
      const cleanStatus = cam.status === 'verified_working' ? 'Online' : cam.status === 'access_restricted' ? 'Restricted' : 'Offline';
      return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label" style="display:flex;justify-content:space-between;align-items:center;">
            <span>Live Video Clip Feed</span>
            <button type="button" class="util-btn" id="btnRefreshCamera" style="height:22px;padding:0 8px;font-size:11px;">Reload Clip</button>
          </div>
          <div class="cam-frame-box">
            <video
              id="latticeMp4Video"
              class="hls-video-el"
              src="${escapeHtml(mediaUrl)}"
              autoplay
              loop
              muted
              playsinline
              controls
              crossorigin="anonymous"
              style="width:100%;aspect-ratio:16/9;background:#05070a;border-radius:6px;display:block;"
              onerror="if(!this.dataset.triedDirect){this.dataset.triedDirect='1';this.src='${escapeHtml(cam.streamUrl)}';}else{this.style.display='none';this.nextElementSibling.removeAttribute('hidden');}"
            ></video>
            <div hidden style="padding:18px 12px;font-size:12px;color:var(--tone-alert);text-align:center;">
              Video clip stream temporarily unavailable from provider.
            </div>
            <div class="cam-honest-note">
              <span>Live looping MP4 traffic clip</span>
              <span class="tabular" id="camRefreshStamp">${escapeHtml(cleanStatus)}</span>
            </div>
          </div>
          <table class="kv-table">
            <tbody>
              <tr><td>Operator</td><td>${escapeHtml(cam.operator)}</td></tr>
              <tr><td>Category</td><td>${escapeHtml(cam.category)}</td></tr>
              <tr><td>License</td><td>${escapeHtml(cam.licenseTerms)}</td></tr>
              <tr><td>Last check</td><td class="tabular">${escapeHtml((cam.lastCheckedAt || 'Active').replace('T', ' ').slice(0, 16))} UTC</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${cam.lat.toFixed(4)}°, ${cam.lon.toFixed(4)}°</td></tr>
            </tbody>
          </table>
        </div>
      `);
    }
    const kindNote = cam.format === 'mjpeg' ? 'Live motion JPEG stream' : 'Periodically updated public camera image';
    const cleanStatus = cam.status === 'verified_working' ? 'Online' : cam.status === 'access_restricted' ? 'Restricted' : 'Offline';
    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label" style="display:flex;justify-content:space-between;align-items:center;">
            <span>Camera feed view</span>
            <button type="button" class="util-btn" id="btnRefreshCamera" style="height:22px;padding:0 8px;font-size:11px;">Refresh frame</button>
          </div>
          <div class="cam-frame-box">
            <img
              id="latticeCamPreviewImg"
              class="cam-frame-img"
              src="${escapeHtml(mediaUrl)}"
              alt="${escapeHtml(cam.label)}"
              onerror="this.style.display='none';this.nextElementSibling.removeAttribute('hidden');"
            />
            <div hidden style="padding:18px 12px;font-size:12px;color:var(--tone-alert);text-align:center;">
              Feed temporarily unreachable from provider.
            </div>
            <div class="cam-honest-note">
              <span>${escapeHtml(kindNote)}</span>
              <span class="tabular" id="camRefreshStamp">${escapeHtml(cleanStatus)}</span>
            </div>
          </div>
          <table class="kv-table">
            <tbody>
              <tr><td>Operator</td><td>${escapeHtml(cam.operator)}</td></tr>
              <tr><td>Category</td><td>${escapeHtml(cam.category)}</td></tr>
              <tr><td>License</td><td>${escapeHtml(cam.licenseTerms)}</td></tr>
              <tr><td>Last check</td><td class="tabular">${escapeHtml((cam.lastCheckedAt || 'Active').replace('T', ' ').slice(0, 16))} UTC</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${cam.lat.toFixed(4)}°, ${cam.lon.toFixed(4)}°</td></tr>
            </tbody>
          </table>
        </div>
      `);
  }

  if (ent.kind === 'chokepoint') {
    const pw = ctx.asyncPortSeries;
    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label">Maritime corridor identity</div>
          <table class="kv-table">
            <tbody>
              <tr><td>PortWatch ID</td><td class="tabular">${escapeHtml(ent.portid)}</td></tr>
              <tr><td>Jurisdiction</td><td>${escapeHtml(ent.country)}</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${ent.lat.toFixed(3)}°, ${ent.lon.toFixed(3)}°</td></tr>
              <tr><td>Latest transit date</td><td class="tabular">${escapeHtml(pw?.loading ? 'Loading...' : pw?.latestDate || 'Unavailable')}</td></tr>
              <tr><td>Reported vessels (total)</td><td class="tabular">${pw?.nTotal !== undefined ? formatTabularNum(pw.nTotal, 0) : 'Unavailable'}</td></tr>
              <tr><td>Cargo / Tanker split</td><td class="tabular">${pw?.nCargo !== undefined ? `${pw.nCargo} / ${pw.nTanker ?? '—'}` : 'Unavailable'}</td></tr>
            </tbody>
          </table>
        </div>
      `);
  }

  if (ent.kind === 'event') {
    const ev = ent.event;
    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label">Event details</div>
          <table class="kv-table">
            <tbody>
              <tr><td>Category</td><td>${escapeHtml(ev.category)}</td></tr>
              <tr><td>Epistemic status</td><td>${escapeHtml(ev.epistemicKind.replace('_', ' '))}</td></tr>
              <tr><td>First observed</td><td class="tabular">${escapeHtml(ev.firstObservedAt.replace('T', ' ').slice(0, 19))}</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${ev.lat.toFixed(3)}°, ${ev.lon.toFixed(3)}°</td></tr>
              <tr><td>Sources</td><td>${escapeHtml(ev.sourceIds.join(', '))}</td></tr>
            </tbody>
          </table>
          ${
            ev.uncertainties?.length
              ? `<p style="margin:8px 0 0;font-size:11.5px;color:var(--tone-media);">Uncertainty: ${escapeHtml(ev.uncertainties[0])}</p>`
              : ''
          }
        </div>
      `);
  }

  if (ent.kind === 'plant') {
    const p = ent.plant;
    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label">Generation asset (WRI v1.3)</div>
          <table class="kv-table">
            <tbody>
              <tr><td>Country code</td><td class="tabular">${escapeHtml(p[1])}</td></tr>
              <tr><td>Primary fuel</td><td>${escapeHtml(p[2])}</td></tr>
              <tr><td>Installed capacity</td><td class="tabular">${formatTabularNum(p[3], 1)} MW</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${p[4].toFixed(3)}°, ${p[5].toFixed(3)}°</td></tr>
            </tbody>
          </table>
        </div>
      `);
  }

  if (ent.kind === 'city') {
    const c = ent.city;
    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label">Urban settlement record</div>
          <table class="kv-table">
            <tbody>
              <tr><td>Country</td><td>${escapeHtml(c.country)} (${escapeHtml(c.iso2)})</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${c.lat.toFixed(3)}°, ${c.lon.toFixed(3)}°</td></tr>
              <tr><td>Solar time (approx)</td><td class="tabular">${escapeHtml(solarClockStr(c.lon))}</td></tr>
              <tr><td>Est. agglomeration pop.</td><td class="tabular">${c.pop ? formatTabularNum(c.pop, 0) : 'Unavailable'}</td></tr>
              <tr><td>Classification</td><td>${c.capital ? 'Primary national capital' : 'Major settlement'}</td></tr>
            </tbody>
          </table>
        </div>
      `);
  }

  if (ent.kind === 'flight') {
    const f = ent.flight;
    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label">Live ADS-B Transponder Track</div>
          <table class="kv-table">
            <tbody>
              <tr><td>Callsign / Hex</td><td class="tabular">${escapeHtml(f.callsign)} (${escapeHtml(f.hex.toUpperCase())})</td></tr>
              <tr><td>Altitude / Flight Level</td><td class="tabular">${formatTabularNum(f.altFt, 0)} ft (FL${Math.round(f.altFt / 100)})</td></tr>
              <tr><td>Groundspeed / Track</td><td class="tabular">${Math.round(f.speedKt)} kt · ${Math.round(f.heading)}°</td></tr>
              <tr><td>GNSS Integrity (NACp/NIC)</td><td class="tabular" style="color:${f.gpsDegraded ? 'var(--tone-alert)' : 'var(--tone-observed)'};">${f.gpsDegraded ? `DEGRADED (NACp ${f.nacp}, NIC ${f.nic})` : `Nominal (NACp ${f.nacp})`}</td></tr>
              ${f.squawk ? `<tr><td>Emergency Squawk</td><td class="tabular" style="color:var(--tone-alert);">${escapeHtml(f.squawk)}</td></tr>` : ''}
            </tbody>
          </table>
        </div>
      `);
  }

  if (ent.kind === 'sat') {
    const s = ent.sat;
    return wrapWithRecon(
      `
        <div class="flat-section">
          <div class="flat-label">Propagated Orbital State (J2 OMM)</div>
          <table class="kv-table">
            <tbody>
              <tr><td>NORAD Catalog ID</td><td class="tabular">${s.noradId}</td></tr>
              <tr><td>Sub-satellite point</td><td class="tabular">${s.lat.toFixed(3)}°, ${s.lon.toFixed(3)}°</td></tr>
              <tr><td>Orbital altitude</td><td class="tabular">${formatTabularNum(s.altKm, 1)} km</td></tr>
              <tr><td>Velocity</td><td class="tabular">${s.velKms.toFixed(2)} km/s</td></tr>
              <tr><td>Inclination</td><td class="tabular">${s.inclinationDeg.toFixed(2)}°</td></tr>
              <tr><td>Optical horizon radius</td><td class="tabular">${formatTabularNum(s.swathRadiusKm, 0)} km</td></tr>
            </tbody>
          </table>
          <p style="margin:8px 0 0;font-size:11.5px;color:var(--text-muted);">
            Keplerian J2 propagation computed client-side from latest CelesTrak GP/OMM elements.
          </p>
        </div>
      `,
      false,
    );
  }

  if (ent.kind === 'buoy') {
    const b = ent.buoy;
    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label">NOAA NDBC Marine Observation</div>
          <table class="kv-table">
            <tbody>
              <tr><td>Station ID</td><td class="tabular">#${escapeHtml(b.stn)}</td></tr>
              <tr><td>Significant wave height</td><td class="tabular">${b.waveM !== null ? `${b.waveM} m` : 'Unavailable'}</td></tr>
              <tr><td>Sea surface temp</td><td class="tabular">${b.seaTempC !== null ? `${b.seaTempC}°C` : 'Unavailable'}</td></tr>
              <tr><td>Coordinates</td><td class="tabular">${b.lat.toFixed(3)}°, ${b.lon.toFixed(3)}°</td></tr>
            </tbody>
          </table>
        </div>
      `);
  }

  if (ent.kind === 'ais') {
    const coords = ent.ais.geometry?.coordinates || [0, 0];
    return wrapWithRecon(`
        <div class="flat-section">
          <div class="flat-label">Fintraffic Baltic AIS Vessel</div>
          <table class="kv-table">
            <tbody>
              <tr><td>MMSI</td><td class="tabular">${ent.ais.mmsi ?? 'Unavailable'}</td></tr>
              <tr><td>Speed over ground</td><td class="tabular">${ent.ais.properties?.sog ?? 0} kn</td></tr>
              <tr><td>Position</td><td class="tabular">${coords[1].toFixed(4)}°, ${coords[0].toFixed(4)}°</td></tr>
            </tbody>
          </table>
        </div>
      `);
  }

  return wrapWithRecon(`
      <div class="flat-section">
        <div class="flat-label">Anchor location</div>
        <table class="kv-table">
          <tbody>
            <tr><td>Coordinates</td><td class="tabular">${origin.lat.toFixed(4)}°, ${origin.lon.toFixed(4)}°</td></tr>
            <tr><td>Solar time (approx)</td><td class="tabular">${escapeHtml(solarClockStr(origin.lon))}</td></tr>
            <tr><td>Nearby events</td><td class="tabular">${nearbyEvents.length}</td></tr>
          </tbody>
        </table>
      </div>
    `);
}

export function renderLiveSpatialReconSection(
  live: EntityContextData['liveTelemetry'],
  coords?: { lat: number; lon: number; label?: string },
): string {
  const flights = live?.localFlights || [];
  const stac = live?.stacScenes || [];
  const overpasses = live?.overpasses || [];
  const tr = live?.tacticalRecon;
  const lat = tr?.coords?.lat ?? coords?.lat;
  const lon = tr?.coords?.lon ?? coords?.lon;

  return `
    <div id="inspectorReconSlot">
    ${
      tr
        ? `<div class="flat-section" style="border-left:2px solid var(--neon-green);padding-left:10px;">
            <div class="flat-label" style="color:var(--neon-green);">Multi-Agency Tactical Registry &amp; Reverse Intel</div>
            ${
              tr.reverseAddress
                ? `<div style="font-size:11px;color:var(--text-primary);margin-bottom:6px;line-height:1.35;"><strong>Address:</strong> ${escapeHtml(tr.reverseAddress)}</div>`
                : ''
            }
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;font-size:10.5px;margin-bottom:6px;" class="tabular">
              <div style="background:var(--surface-panel);padding:5px 7px;border-radius:4px;">
                <span style="color:var(--neon-yellow);">METEO:</span> ${tr.weatherNowcast.tempC ?? '--'}°C · Vis ${tr.weatherNowcast.visibilityKm ?? '--'}km · Gust ${tr.weatherNowcast.gustsKmh ?? '--'}km/h
              </div>
              <div style="background:var(--surface-panel);padding:5px 7px;border-radius:4px;">
                <span style="color:var(--neon-pink);">PRECIP:</span> ${tr.weatherNowcast.precipMm ?? 0}mm (${tr.weatherNowcast.precipProbPct ?? '--'}%) · Cloud ${tr.weatherNowcast.cloudPct ?? '--'}%
              </div>
            </div>
            ${
              tr.nearbyInfrastructure.length
                ? `<div style="margin-bottom:6px;">
                    <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;margin-bottom:3px;">Emergency / Police / Power / Air (&le;12km OSM)</div>
                    <div style="display:flex;gap:4px;flex-wrap:wrap;">
                      ${tr.nearbyInfrastructure
                        .slice(0, 6)
                        .map(
                          (p) =>
                            `<span class="epistemic-pill tabular" style="font-size:10px;border-color:${p.kind === 'police' || p.kind === 'hospital' ? 'var(--neon-pink)' : 'var(--border-subtle)'};">${escapeHtml(p.kind.toUpperCase())}: ${escapeHtml(p.name.slice(0, 18))} (${p.distKm}km)</span>`,
                        )
                        .join('')}
                    </div>
                  </div>`
                : ''
            }
            ${
              tr.overheadAircraft.length
                ? `<div style="margin-bottom:6px;">
                    <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;margin-bottom:3px;">Overhead Airspace 45nm (${tr.overheadAircraft.length})</div>
                    ${tr.overheadAircraft
                      .slice(0, 3)
                      .map(
                        (a) =>
                          `<div style="display:flex;justify-content:space-between;font-size:10.5px;padding:2px 0;" class="tabular">
                            <span><strong>${escapeHtml(a.flight)}</strong> ${escapeHtml(a.typeCode)} ${a.milFlag ? '<span style="color:var(--neon-red);">[MIL]</span>' : ''}</span>
                            <span style="color:var(--text-muted);">${a.altFt ? `${a.altFt}ft` : 'GND'} · ${a.gsKt ?? '--'}kt</span>
                          </div>`,
                      )
                      .join('')}
                  </div>`
                : ''
            }
            ${
              tr.wikiLandmarks.length
                ? `<div style="margin-bottom:6px;font-size:10.5px;">
                    <span style="color:var(--text-muted);">Wiki Reverse:</span>
                    ${tr.wikiLandmarks
                      .slice(0, 2)
                      .map((w) => `<a href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--neon-yellow);margin-right:8px;">${escapeHtml(w.title)} (${w.distM}m)</a>`)
                      .join('')}
                  </div>`
                : ''
            }
            ${
              Number.isFinite(lat) && Number.isFinite(lon)
                ? `<div style="display:flex;gap:5px;flex-wrap:wrap;">
                    <a class="util-btn" style="height:22px;font-size:10px;padding:0 7px;text-decoration:none;display:inline-flex;align-items:center;" href="https://www.google.com/maps/@?api=1&amp;map_action=pano&amp;viewpoint=${lat},${lon}" target="_blank" rel="noopener noreferrer">Street View</a>
                    <a class="util-btn" style="height:22px;font-size:10px;padding:0 7px;text-decoration:none;display:inline-flex;align-items:center;" href="https://globe.adsbexchange.com/?lat=${lat}&amp;lon=${lon}&amp;zoom=10" target="_blank" rel="noopener noreferrer">ADS-B Exchange</a>
                    <a class="util-btn" style="height:22px;font-size:10px;padding:0 7px;text-decoration:none;display:inline-flex;align-items:center;" href="https://duckduckgo.com/?q=${encodeURIComponent(`${lat?.toFixed(4)} ${lon?.toFixed(4)} ${tr.addressParts?.city || coords?.label || ''}`)}" target="_blank" rel="noopener noreferrer">Web OSINT Search</a>
                  </div>`
                : ''
            }
          </div>`
        : ''
    }
    <div class="flat-section">
      <div class="flat-label">Live environment &amp; orbital windows</div>
      <table class="kv-table">
        <tbody>
          <tr><td>Weather (Open-Meteo)</td><td class="tabular">${escapeHtml(live?.loading ? 'Fetching...' : live?.weatherText || 'Unavailable')}</td></tr>
          <tr><td>Air Quality (CAMS)</td><td class="tabular">${escapeHtml(live?.loading ? 'Fetching...' : live?.aqiText || 'Unavailable')}</td></tr>
          <tr><td>Terrain elevation (DEM)</td><td class="tabular">${live?.elevationM !== undefined && live.elevationM !== null ? `${formatTabularNum(live.elevationM, 0)} m` : '—'}</td></tr>
        </tbody>
      </table>
      ${
        overpasses.length
          ? `<div style="margin-top:8px;font-size:11.5px;color:var(--text-secondary);">
              <strong style="font-size:11px;color:var(--text-muted);display:block;margin-bottom:4px;">NEXT ORBITAL PASSES (KEPLERIAN J2)</strong>
              ${overpasses
                .map(
                  (op) =>
                    `<div style="display:flex;justify-content:space-between;padding:2px 0;" class="tabular">
                      <span>${escapeHtml(op.name)}</span>
                      <span style="color:var(--text-muted);">${op.etaMin === 0 ? 'In view' : `+${op.etaMin}m`} · ${op.distKm} km</span>
                    </div>`,
                )
                .join('')}
            </div>`
          : ''
      }
    </div>

    <div class="flat-section">
      <div class="flat-label">On-demand live spatial sensors</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
        <button type="button" class="util-btn" id="btnScanAirspace">${live?.airspaceLoading ? 'Scanning ADS-B...' : 'Scan 150nm Airspace'}</button>
        <button type="button" class="util-btn" id="btnFetchStac">${live?.stacLoading ? 'Querying STAC...' : 'Sentinel-2 Scenes'}</button>
      </div>
      ${
        flights.length
          ? `<div style="margin-bottom:8px;font-size:11.5px;">
              <div style="color:var(--text-muted);margin-bottom:4px;" class="tabular">
                ${flights.length} aircraft detected · ${live?.gnssDegradedCount || 0} degraded GNSS
              </div>
              ${flights
                .slice(0, 5)
                .map(
                  (fl) => `
                    <div style="display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px solid var(--border-subtle);" class="tabular">
                      <span style="color:var(--text-primary);">${escapeHtml(fl.callsign)}</span>
                      <span style="color:var(--text-secondary);">FL${Math.round(fl.altFt / 100)} · ${Math.round(fl.speedKt)}kt</span>
                    </div>`,
                )
                .join('')}
            </div>`
          : ''
      }
      ${
        stac.length
          ? `<div>
              <div style="color:var(--text-muted);font-size:11px;margin-bottom:4px;">Latest Sentinel-2 optical captures:</div>
              ${stac
                .slice(0, 2)
                .map(
                  (sc) => `
                    <div class="ev-card" style="padding:8px;">
                      <div style="display:flex;justify-content:space-between;font-size:11.5px;" class="tabular">
                        <strong style="color:var(--text-primary);">${escapeHtml((sc.datetime || '').slice(0, 10))}</strong>
                        <span style="color:var(--text-muted);">Cloud ${sc.cloudCover ?? '--'}% · ${escapeHtml(sc.mgrs || '')}</span>
                      </div>
                      ${
                        sc.preview
                          ? `<img src="${escapeHtml(sc.preview)}" alt="Sentinel-2 preview" style="width:100%;max-height:110px;object-fit:cover;border-radius:3px;margin-top:6px;display:block;" onerror="this.style.display='none'" />`
                          : ''
                      }
                    </div>`,
                )
                .join('')}
            </div>`
          : ''
      }
    </div>
    </div>
  `;
}

function buildBriefMarkdown(
  ent: SelectedLatticeEntity,
  title: string,
  eventCount: number,
  relCount: number,
): string {
  const pos = getEntityLatLon(ent);
  return [
    `# LATTICE Brief — ${title}`,
    `- Coordinates: ${pos.lat.toFixed(3)}°, ${pos.lon.toFixed(3)}°`,
    `- Nearby temporal observations: ${eventCount}`,
    `- Spatial dependencies mapped: ${relCount}`,
    `- Generated at: ${new Date().toISOString()}`,
    '',
    '## Provenance',
    '[E-1] Natural Earth / World Bank / WRI / Audited Open Agencies',
  ].join('\n');
}
