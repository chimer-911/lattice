import { haversineKm } from '../core/geo';
import type { LiveVideoSource } from '../core/liveVideo';
import type { LatticePerspectiveId } from '../core/entities';
import type { SearchIndexInput } from '../core/search';
import type { CanonicalEvent } from '../types/domain';
import { queryLatticeAiBrief } from './aiClientService';

export interface SpatialCommandMetrics {
  weatherText: string;
  aqiText: string;
  elevationM: number | null;
  nearbyEventsCount: number;
  peakEvent: CanonicalEvent | null;
  nearbyPlantsCount: number;
  nearbyMw: number;
  nearbyFlightsCount: number | null;
  nearestChokepoint: { name: string; portid: string; distKm: number } | null;
  nearestHlsSource: (LiveVideoSource & { distKm: number }) | null;
  latestHeadline: string | null;
}

export interface SpatialCommandDossier {
  query: string;
  targetPlace: { label: string; lat: number; lon: number; countryCode?: string } | null;
  riskLevel: 'LOW' | 'MODERATE' | 'ELEVATED' | 'HIGH';
  riskScore: number;
  recommendedPerspective: LatticePerspectiveId;
  recommendedLayers: string[];
  metrics: SpatialCommandMetrics;
  providerUsed: string;
  briefText: string;
}

export function inferSpatialIntent(query: string): {
  perspective: LatticePerspectiveId;
  layers: string[];
} {
  const low = query.toLowerCase();
  const layers = new Set<string>(['cities', 'events']);
  let perspective: LatticePerspectiveId = 'global_overview';

  if (/\b(ship|shipping|maritime|vessel|port|strait|canal|chokepoint|tanker)\b/.test(low)) {
    perspective = 'mobility_oceans';
    layers.add('chokepoints');
    layers.add('ais');
    layers.add('buoys');
  } else if (/\b(flight|airspace|aircraft|airport|adsb|radar|aviation|plane)\b/.test(low)) {
    perspective = 'aviation';
    layers.add('flights');
  } else if (/\b(power|grid|plant|nuclear|coal|solar|hydro|energy|megawatt)\b/.test(low)) {
    perspective = 'energy_grid';
    layers.add('plants');
  } else if (/\b(cam|camera|video|live|hls|stream|traffic|plaza|harbor)\b/.test(low)) {
    perspective = 'public_cameras';
    layers.add('cameras');
  } else if (/\b(quake|earthquake|seismic|tsunami|volcano|wildfire|fire|disaster|storm|flood|hazard)\b/.test(low)) {
    perspective = 'events_crises';
    layers.add('events');
  } else if (/\b(cable|internet|outage|bgp|cyber|telecom|fiber)\b/.test(low)) {
    perspective = 'telecom_digital';
    layers.add('cables');
  } else {
    layers.add('chokepoints');
    layers.add('cameras');
    layers.add('plants');
  }

  return { perspective, layers: [...layers] };
}

function extractLocationCandidate(raw: string): string {
  const prep = raw.match(/\b(?:in|near|around|over|at|for|to|of|across)\s+([a-zA-Z0-9\s,.'-]{2,60}?)(?:\s+(?:vs|and|weather|quakes?|flights?|cameras?|risk|grid)\b|[?.!]|$)/i);
  if (prep?.[1]) return prep[1].trim();
  const stripped = raw
    .replace(/\b(assess|check|analyze|inspect|locate|find|show|compare|evaluate|risk|disruption|status|live|weather|traffic|cameras?|flights?|quakes?|power|grid|maritime|airspace|infrastructure|situation|report|around|near|in|the|for|and|why|what|is|are|how)\b/gi, ' ')
    .replace(/[?.!]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length >= 2 ? stripped : '';
}

export async function runSpatialCommandOrchestration(params: {
  query: string;
  indexInput: SearchIndexInput;
  liveVideoSources: LiveVideoSource[];
  preMatchedPlace?: { label: string; lat: number; lon: number } | null;
  signal?: AbortSignal;
}): Promise<SpatialCommandDossier> {
  const { query, indexInput, liveVideoSources, preMatchedPlace, signal } = params;
  const intent = inferSpatialIntent(query);

  // Step 1: Resolve spatial target (use local hit OR extract target and geocode live via ArcGIS+Photon+OSM)
  let targetPlace: SpatialCommandDossier['targetPlace'] = preMatchedPlace
    ? { ...preMatchedPlace }
    : null;

  if (!targetPlace) {
    const candidate = extractLocationCandidate(query);
    if (candidate) {
      const low = candidate.toLowerCase();
      const cp = indexInput.chokepoints.find((c) => c.name.toLowerCase().includes(low));
      if (cp) {
        targetPlace = { label: cp.name, lat: cp.lat, lon: cp.lon };
      } else {
        const city = indexInput.cities.find((c) => c.name.toLowerCase() === low);
        if (city) {
          targetPlace = { label: `${city.name}, ${city.country}`, lat: city.lat, lon: city.lon, countryCode: city.iso2 };
        } else {
          try {
            const gRes = await fetch(`/api/v1/nominatim?q=${encodeURIComponent(candidate)}`, { signal });
            if (gRes.ok) {
              const gj = (await gRes.json()) as {
                places?: Array<{ name: string; lat: number; lon: number; countryCode?: string }>;
                data?: { places?: Array<{ name: string; lat: number; lon: number; countryCode?: string }> };
              };
              const first = (gj.data?.places || gj.places || [])[0];
              if (first && Number.isFinite(first.lat) && Number.isFinite(first.lon)) {
                targetPlace = { label: first.name, lat: first.lat, lon: first.lon, countryCode: first.countryCode };
              }
            }
          } catch {}
        }
      }
    }
  }

  // Step 2: Parallel multi-sensor sweep around targetPlace
  const metrics: SpatialCommandMetrics = {
    weatherText: 'Unavailable',
    aqiText: 'Unavailable',
    elevationM: null,
    nearbyEventsCount: 0,
    peakEvent: null,
    nearbyPlantsCount: 0,
    nearbyMw: 0,
    nearbyFlightsCount: null,
    nearestChokepoint: null,
    nearestHlsSource: null,
    latestHeadline: null,
  };

  if (targetPlace) {
    const { lat, lon } = targetPlace;
    const nearbyEv = indexInput.events
      .filter((e) => haversineKm(lat, lon, e.lat, e.lon) <= 400)
      .sort((a, b) => b.severity - a.severity);
    metrics.nearbyEventsCount = nearbyEv.length;
    metrics.peakEvent = nearbyEv[0] || null;

    let plantCount = 0;
    let totalMw = 0;
    for (const p of indexInput.powerPlants) {
      if (haversineKm(lat, lon, p[4], p[5]) <= 250) {
        plantCount++;
        totalMw += Number(p[3] || 0);
      }
    }
    metrics.nearbyPlantsCount = plantCount;
    metrics.nearbyMw = Math.round(totalMw);

    const sortedCp = indexInput.chokepoints
      .map((cp) => ({ name: cp.name, portid: cp.portid, distKm: Math.round(haversineKm(lat, lon, cp.lat, cp.lon)) }))
      .sort((a, b) => a.distKm - b.distKm);
    if (sortedCp[0] && sortedCp[0].distKm <= 800) {
      metrics.nearestChokepoint = sortedCp[0];
    }

    const sortedHls = liveVideoSources
      .map((v) => ({ ...v, distKm: Math.round(haversineKm(lat, lon, v.latitude, v.longitude)) }))
      .sort((a, b) => a.distKm - b.distKm);
    if (sortedHls[0] && sortedHls[0].distKm <= 350) {
      metrics.nearestHlsSource = sortedHls[0];
    }

    const [wxR, elevR, adsbR, newsR] = await Promise.all([
      fetch(`/api/v1/weather?lat=${lat}&lon=${lon}`, { signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/elev?lats=${lat}&lons=${lon}`, { signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/adsb?lat=${lat}&lon=${lon}&dist=120`, { signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/news?q=${encodeURIComponent(targetPlace.label.split(',')[0])}`, { signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);

    const wx = wxR?.weather || wxR?.data?.weather;
    const air = wxR?.air || wxR?.data?.air;
    if (wx?.temperature_2m !== undefined) {
      metrics.weatherText = `${wx.temperature_2m}°C · Wind ${wx.wind_speed_10m ?? '--'} km/h · Cloud ${wx.cloud_cover ?? '--'}%`;
    }
    if (air?.us_aqi !== undefined) {
      metrics.aqiText = `US AQI ${air.us_aqi}`;
    }
    const elevArr = elevR?.elevation || elevR?.data?.elevation;
    if (Array.isArray(elevArr) && typeof elevArr[0] === 'number') {
      metrics.elevationM = Math.round(elevArr[0]);
    }
    const acList = adsbR?.aircraft || adsbR?.ac || adsbR?.data?.ac || adsbR?.data?.aircraft;
    if (Array.isArray(acList)) {
      metrics.nearbyFlightsCount = acList.length;
    }
    const newsItems = newsR?.items || newsR?.data?.items;
    if (Array.isArray(newsItems) && newsItems[0]?.title) {
      metrics.latestHeadline = String(newsItems[0].title).slice(0, 120);
    }
  } else {
    metrics.nearbyEventsCount = indexInput.events.length;
    metrics.peakEvent = indexInput.events.slice().sort((a, b) => b.severity - a.severity)[0] || null;
  }

  // Step 3: Risk score computation from live telemetry
  let riskScore = 18;
  if (metrics.peakEvent) riskScore += Math.min(45, Math.round(metrics.peakEvent.severity * 0.55));
  if (metrics.nearbyEventsCount >= 3) riskScore += 14;
  if (metrics.nearestChokepoint && metrics.nearestChokepoint.distKm < 120) riskScore += 12;
  riskScore = Math.min(100, riskScore);
  const riskLevel: SpatialCommandDossier['riskLevel'] =
    riskScore >= 72 ? 'HIGH' : riskScore >= 48 ? 'ELEVATED' : riskScore >= 28 ? 'MODERATE' : 'LOW';

  // Step 4: Grounded Executive Synthesis
  const evidence = [
    {
      id: 'E-1',
      commandQuery: query,
      anchor: targetPlace ? `${targetPlace.label} (${targetPlace.lat.toFixed(3)}°, ${targetPlace.lon.toFixed(3)}°)` : 'Global Scope',
      surfaceWeather: metrics.weatherText,
      airQuality: metrics.aqiText,
      elevationM: metrics.elevationM ?? 'Unavailable',
    },
    {
      id: 'E-2',
      hazardsWithin400km: metrics.nearbyEventsCount,
      peakHazard: metrics.peakEvent ? `${metrics.peakEvent.title} (Severity ${metrics.peakEvent.severity})` : 'None in window',
      gridExposure250km: `${metrics.nearbyPlantsCount} plants (${metrics.nearbyMw} MW)`,
    },
    {
      id: 'E-3',
      airspace120nm: metrics.nearbyFlightsCount !== null ? `${metrics.nearbyFlightsCount} active aircraft` : 'Unscanned',
      nearestChokepoint: metrics.nearestChokepoint ? `${metrics.nearestChokepoint.name} (${metrics.nearestChokepoint.distKm} km)` : 'None nearby',
      nearestLiveHlsFeed: metrics.nearestHlsSource ? `${metrics.nearestHlsSource.locationName} (${metrics.nearestHlsSource.distKm} km)` : 'No verified HLS feed within 350km',
    },
  ];
  if (metrics.latestHeadline) {
    evidence.push({ id: 'E-4', breakingNewsLead: metrics.latestHeadline } as unknown as (typeof evidence)[number]);
  }

  const aiRes = await queryLatticeAiBrief({
    mode: 'qa',
    prompt: `Perform an executive multi-domain spatial command assessment for: "${query}". Highlight concrete operational risks, infrastructure/maritime/hazard links, and recommended sensor focus using [E-#] tags.`,
    evidence,
    signal,
  });

  return {
    query,
    targetPlace,
    riskLevel,
    riskScore,
    recommendedPerspective: intent.perspective,
    recommendedLayers: intent.layers,
    metrics,
    providerUsed: aiRes.providerUsed,
    briefText: aiRes.text,
  };
}
