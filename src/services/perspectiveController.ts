import type { LatticePerspectiveId } from '../core/entities';
import { normalizeGlobalEvents, type RawEonetItem, type RawFireItem, type RawGdacsItem, type RawGdeltItem, type RawQuakeItem } from '../core/events';
import { normalizeAircraftTrack, type NormalizedAirTrack } from '../core/mobility';
import { propagateOmm, type OmmRecord, type PropagatedSatellite } from '../core/orbital';
import {
  fetchAirspaceAround,
  fetchBalticAis,
  fetchGlobalStreams,
  fetchMetars,
  fetchSatellitesGroup,
} from '../data/gateway';
import type { GlobeWorkspace } from '../map/GlobeWorkspace';
import { assessGeomagneticScale } from './spaceService';
import { loadLiveVideoRegistry } from './videoRegistryService';
import type { LiveVideoSource } from '../core/liveVideo';
import type { CanonicalEvent, CountryMeta, VerifiedCameraRecord } from '../types/domain';

export interface PerspectiveFeedCache {
  allEvents: CanonicalEvent[];
  cameras: VerifiedCameraRecord[];
  liveVideoSources: LiveVideoSource[];
  buoys: Array<{ stn: string; lat: number; lon: number; waveM: number | null; seaTempC: number | null }>;
  ais: Array<{ mmsi?: number; geometry?: { coordinates: [number, number] }; properties?: { sog?: number } }>;
  flights: NormalizedAirTrack[];
  satOmms: OmmRecord[];
  sats: PropagatedSatellite[];
  cableGeo: { type: string; features: unknown[] } | null;
  chokepoints: Array<{ portid: string; name: string; country: string; lat: number; lon: number }>;
  rainHost: string;
  rainFrames: Array<{ time: number; path: string }>;
  rainFrameIdx: number;
  spaceWxInfo: { kp?: number; speed?: number; bz?: number; scale?: string } | null;
  marketsInfo: Array<{ sym: string; label: string; price: number; chgPct: number }>;
  kevCount: number | null;
  metarsInfo: Array<{ icaoId?: string; rawOb?: string; temp?: number; wspd?: number; wdir?: number; fltcat?: string }>;
  loadedGlobals: boolean;
  loadedAis: boolean;
  loadedFlights: boolean;
  loadedSats: boolean;
  loadedCameras: boolean;
  loadedMetars: boolean;
}

export function stepOrbitalPropagation(cache: PerspectiveFeedCache, globe: GlobeWorkspace | null): void {
  if (!cache.satOmms.length) return;
  const now = new Date();
  cache.sats = cache.satOmms.map((omm) => propagateOmm(omm, now)).filter((x): x is PropagatedSatellite => Boolean(x));
  globe?.updateState({ data: { sats: cache.sats } });
}

export function stepRadarAnimationFrame(cache: PerspectiveFeedCache, globe: GlobeWorkspace | null): string | null {
  if (!cache.rainHost || !cache.rainFrames.length) return null;
  cache.rainFrameIdx = (cache.rainFrameIdx + 1) % cache.rainFrames.length;
  const frame = cache.rainFrames[cache.rainFrameIdx];
  globe?.setRadarFrame(`${cache.rainHost}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`, true);
  return new Date(frame.time * 1000).toISOString().slice(11, 16);
}

export async function loadSatelliteOmms(cache: PerspectiveFeedCache): Promise<OmmRecord[]> {
  if (cache.satOmms.length) return cache.satOmms;
  try {
    const satsRes = await fetchSatellitesGroup('stations', 36);
    const rawList = (satsRes.value?.satellites as OmmRecord[]) || [];
    cache.satOmms = rawList;
    const now = new Date();
    cache.sats = rawList.map((omm) => propagateOmm(omm, now)).filter((x): x is PropagatedSatellite => Boolean(x));
  } catch {}
  return cache.satOmms;
}

export async function refreshAirspaceAt(
  lat: number,
  lon: number,
  distNm: number,
  cache: PerspectiveFeedCache,
  globe: GlobeWorkspace | null,
): Promise<NormalizedAirTrack[]> {
  try {
    const adsb = await fetchAirspaceAround(lat, lon, distNm);
    const raw = (adsb.data?.aircraft as Array<Record<string, unknown>>) || [];
    cache.flights = raw.map((a) => normalizeAircraftTrack(a)).filter((x): x is NormalizedAirTrack => Boolean(x));
    globe?.updateState({ data: { flights: cache.flights } });
  } catch {}
  return cache.flights;
}

export function extractSpaceWxSummary(
  swx: Record<string, unknown> | null | undefined,
): { kp?: number; speed?: number; bz?: number; scale?: string } | null {
  if (!swx) return null;
  const kpArr = Array.isArray(swx.kp) ? swx.kp : [];
  const lastKp = kpArr.length ? kpArr[kpArr.length - 1] : null;
  const rawKp = Array.isArray(lastKp)
    ? Number(lastKp[1])
    : lastKp && typeof lastKp === 'object'
      ? Number((lastKp as { Kp?: number; kp?: number }).Kp ?? (lastKp as { kp?: number }).kp)
      : Number(swx.kpLatest);
  const kp = Number.isFinite(rawKp) ? rawKp : undefined;
  const wind = swx.wind as { proton_speed?: number } | null | undefined;
  const rawSpd = wind?.proton_speed ?? (swx.windSpeed as number | undefined);
  const mag = swx.mag as { bz_gsm?: number; bz?: number } | null | undefined;
  const rawBz = mag?.bz_gsm ?? mag?.bz ?? (swx.bz as number | undefined);
  return {
    kp,
    speed: typeof rawSpd === 'number' && Number.isFinite(rawSpd) ? Math.round(rawSpd) : undefined,
    bz: typeof rawBz === 'number' && Number.isFinite(rawBz) ? Number(rawBz.toFixed(1)) : undefined,
    scale: kp !== undefined ? assessGeomagneticScale(kp).scaleCode : undefined,
  };
}

export async function refreshGlobalLiveStreams(
  cache: PerspectiveFeedCache,
  perspId: LatticePerspectiveId,
  globe: GlobeWorkspace | null,
  force = false,
): Promise<void> {
  const bundle = await fetchGlobalStreams(force);
  const bundleEvents = normalizeGlobalEvents({
    usgs: (bundle.quakes.data?.usgs as RawQuakeItem[]) || [],
    emsc: (bundle.quakes.data?.emsc as RawQuakeItem[]) || [],
    fires: (bundle.firms.data?.fires as RawFireItem[]) || [],
    gdacs: (bundle.gdacs.data?.events as RawGdacsItem[]) || [],
    eonet: (bundle.eonet.data?.events as RawEonetItem[]) || [],
    gdelt: (bundle.gdelt.data?.events as RawGdeltItem[]) || [],
  }).events;

  if (bundleEvents.length) {
    const seen = new Set<string>();
    cache.allEvents = [...bundleEvents, ...cache.allEvents].filter((e) => {
      if (seen.has(e.id)) return false;
      seen.add(e.id);
      return true;
    });
  }
  if (Array.isArray(bundle.buoys.data?.buoys)) {
    cache.buoys = bundle.buoys.data!.buoys as PerspectiveFeedCache['buoys'];
  }
  if (bundle.cables.data && typeof bundle.cables.data === 'object') {
    cache.cableGeo = {
      type: bundle.cables.data.type || 'FeatureCollection',
      features: bundle.cables.data.features || [],
    };
  }
  if (Array.isArray(bundle.portwatch.data?.chokepoints) && bundle.portwatch.data!.chokepoints.length) {
    cache.chokepoints = bundle.portwatch.data!.chokepoints as PerspectiveFeedCache['chokepoints'];
  }
  const rv = bundle.rainviewer.data;
  if (rv?.host && rv.past?.length) {
    cache.rainHost = rv.host;
    cache.rainFrames = rv.past;
    cache.rainFrameIdx = rv.past.length - 1;
    if (perspId === 'climate_hazards') {
      const latest = rv.past[cache.rainFrameIdx];
      globe?.setRadarFrame(`${rv.host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`, true);
    }
  }
  cache.spaceWxInfo = extractSpaceWxSummary(bundle.spacewx.data as Record<string, unknown> | null) || cache.spaceWxInfo;
  const quotes = bundle.markets.data?.quotes;
  if (Array.isArray(quotes)) {
    cache.marketsInfo = quotes.slice(0, 4).map((q) => ({ sym: q.sym, label: q.label, price: q.price, chgPct: q.chgPct }));
  }
  if (Array.isArray(bundle.kev.data?.latest)) {
    cache.kevCount = bundle.kev.data!.latest.length;
  }

  globe?.updateState({
    data: {
      buoys: cache.buoys,
      cableGeo: cache.cableGeo,
      chokepoints: cache.chokepoints,
    },
  });
}

export function formatLiveHudNote(perspId: LatticePerspectiveId, cache: PerspectiveFeedCache): string {
  if (perspId === 'space_earth_obs' && cache.spaceWxInfo?.kp !== undefined) {
    return `Kp ${cache.spaceWxInfo.kp.toFixed(1)} (${cache.spaceWxInfo.scale || 'G0'}) · Solar wind ${cache.spaceWxInfo.speed ?? '--'} km/s · ${cache.sats.length} tracked objects`;
  }
  if (perspId === 'economy_trade' && cache.marketsInfo.length) {
    return cache.marketsInfo
      .slice(0, 3)
      .map((m) => `${m.label} ${m.price.toFixed(1)} (${m.chgPct >= 0 ? '+' : ''}${m.chgPct.toFixed(1)}%)`)
      .join(' · ');
  }
  if (perspId === 'aviation') {
    const metarBit = cache.metarsInfo.length ? ` · ${cache.metarsInfo[0].icaoId} ${cache.metarsInfo[0].fltcat || ''}` : '';
    return `${cache.flights.length} live ADS-B tracks near viewport${metarBit}`;
  }
  if (perspId === 'telecom_digital') {
    const cCount = Array.isArray(cache.cableGeo?.features) ? cache.cableGeo!.features.length : 0;
    return `${cCount} subsea segments${cache.kevCount !== null ? ` · ${cache.kevCount} CISA KEV recent` : ''}`;
  }
  if (perspId === 'public_cameras') {
    const hlsCount = cache.liveVideoSources.length;
    return hlsCount
      ? `${hlsCount} verified HLS live video sources · Static JPGs excluded`
      : 'Loading verified Stage 1 HLS registry...';
  }
  if (perspId === 'climate_hazards' && cache.rainFrames.length) {
    const t = new Date(cache.rainFrames[cache.rainFrameIdx].time * 1000).toISOString().slice(11, 16);
    return `RainViewer precipitation radar ${t} UTC (${cache.rainFrames.length} frames) · ${cache.buoys.length} buoys`;
  }
  return '';
}

export async function activatePerspectiveFeeds(
  perspId: LatticePerspectiveId,
  globe: GlobeWorkspace | null,
  cache: PerspectiveFeedCache,
  onEventsUpdated: () => void,
  onCamerasLoaded: (cams: VerifiedCameraRecord[]) => void,
  metaByIso2: Record<string, CountryMeta> = {},
): Promise<string> {
  globe?.updateState({
    layers: {
      events: perspId === 'global_overview' || perspId === 'events_crises' || perspId === 'climate_hazards' || perspId === 'geopolitics_news',
      chokepoints: perspId === 'global_overview' || perspId === 'economy_trade' || perspId === 'mobility_oceans' || perspId === 'industry_infra',
      plants: perspId === 'energy_grid' || perspId === 'industry_infra',
      cables: perspId === 'telecom_digital',
      buoys: perspId === 'mobility_oceans' || perspId === 'climate_hazards',
      ais: perspId === 'mobility_oceans',
      flights: perspId === 'aviation',
      sats: perspId === 'space_earth_obs',
      cameras: perspId === 'public_cameras',
      terminator: true,
    },
  });

  if (perspId !== 'climate_hazards') {
    globe?.setRadarFrame(null, false);
  } else if (cache.rainHost && cache.rainFrames.length) {
    const f = cache.rainFrames[cache.rainFrameIdx];
    globe?.setRadarFrame(`${cache.rainHost}${f.path}/256/{z}/{x}/{y}/2/1_1.png`, true);
  }

  if (
    !cache.loadedGlobals &&
    (perspId === 'events_crises' ||
      perspId === 'climate_hazards' ||
      perspId === 'mobility_oceans' ||
      perspId === 'telecom_digital' ||
      perspId === 'geopolitics_news' ||
      perspId === 'economy_trade' ||
      perspId === 'space_earth_obs')
  ) {
    cache.loadedGlobals = true;
    try {
      await refreshGlobalLiveStreams(cache, perspId, globe, false);
      onEventsUpdated();
    } catch {}
  }

  if (perspId === 'mobility_oceans' && !cache.loadedAis) {
    cache.loadedAis = true;
    try {
      const aisRes = await fetchBalticAis();
      cache.ais = (aisRes.data?.features as PerspectiveFeedCache['ais']) || [];
      globe?.updateState({ data: { ais: cache.ais } });
    } catch {}
  }

  if (perspId === 'aviation') {
    if (!cache.loadedFlights && globe) {
      cache.loadedFlights = true;
      const center = globe.getCenter();
      await refreshAirspaceAt(center.lat, center.lon, 250, cache, globe);
    }
    if (!cache.loadedMetars) {
      cache.loadedMetars = true;
      try {
        const mr = await fetchMetars();
        cache.metarsInfo = mr.value?.metars || [];
      } catch {}
    }
  }

  if (perspId === 'space_earth_obs' && !cache.loadedSats) {
    cache.loadedSats = true;
    await loadSatelliteOmms(cache);
    globe?.updateState({ data: { sats: cache.sats } });
  }

  if (perspId === 'public_cameras' && !cache.loadedCameras) {
    cache.loadedCameras = true;
    try {
      const hlsSources = await loadLiveVideoRegistry(metaByIso2);
      cache.liveVideoSources = hlsSources;
      // Only map strictly qualified HLS LiveVideoSource records to globe markers (zero JPG/MJPEG snapshots)
      cache.cameras = hlsSources.map((s) => ({
        id: s.sourceId,
        label: s.locationName,
        region: s.administrativeRegion,
        countryIso2: s.countryCode,
        countryName: s.countryName,
        lat: s.latitude,
        lon: s.longitude,
        category: (s.category as VerifiedCameraRecord['category']) || 'Road/Traffic',
        purposeNote: s.purposeNote,
        operator: s.providerName,
        officialSourceUrl: s.providerWebsite,
        licenseTerms: s.permittedDisplayUsage,
        accessMethod: s.playbackEndpoint.startsWith('/api/cam') ? 'proxied_media' : 'direct_https',
        format: 'hls',
        streamUrl: s.playbackEndpoint,
        corsPlayable: !s.playbackEndpoint.startsWith('/api/cam'),
        status: s.availability,
        lastCheckedAt: s.lastVerifiedAt,
      }));
      globe?.updateState({ data: { cameras: cache.cameras } });
      onCamerasLoaded(cache.cameras);
    } catch {}
  }

  return formatLiveHudNote(perspId, cache);
}
