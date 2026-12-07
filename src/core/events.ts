import type { CanonicalEvent, EvidenceRecord } from '../types/domain';
import { haversineKm } from './geo';

export interface RawQuakeItem {
  id: string;
  lat: number;
  lon: number;
  depth: number;
  mag: number;
  place: string;
  timeMs: number;
  url: string;
}

export interface RawFireItem {
  lat: number;
  lon: number;
  brightness: number;
  conf: number;
  frp: number;
  date: string;
  time: string;
  sat: string;
}

export interface RawGdacsItem {
  title: string;
  level: string;
  country: string;
  type: string;
  fromDate?: string | null;
  lat: number;
  lon: number;
}

export interface RawEonetItem {
  id: string;
  title: string;
  category: string;
  date?: string | null;
  link?: string;
  lat: number;
  lon: number;
}

export interface RawGdeltItem {
  id: string;
  date: string;
  actor1: string;
  actor2: string;
  eventCode: string;
  quadClass: number;
  goldstein: number;
  tone: number;
  countryIso: string;
  place: string;
  lat: number;
  lon: number;
  url: string;
}

export interface RawSpaceWxPayload {
  wind?: { proton_speed?: number; time_tag?: string } | null;
  mag?: { bt?: number; bz_gsm?: number } | null;
  kp?: Array<Record<string, unknown> | unknown[]>;
  auroraHotspots?: Array<[number, number, number]>;
  cmes?: Array<{ id?: string; time?: string; speed?: number | null; note?: string }>;
}

export interface NormalizedEventBundle {
  events: CanonicalEvent[];
  evidence: Map<string, EvidenceRecord>;
}

export function normalizeGlobalEvents(input: {
  usgs?: RawQuakeItem[];
  emsc?: RawQuakeItem[];
  fires?: RawFireItem[];
  gdacs?: RawGdacsItem[];
  eonet?: RawEonetItem[];
  gdelt?: RawGdeltItem[];
  spacewx?: RawSpaceWxPayload | null;
  fetchedAt?: string;
}): NormalizedEventBundle {
  const fetchedAt = input.fetchedAt || new Date().toISOString();
  const evidence = new Map<string, EvidenceRecord>();
  const events: CanonicalEvent[] = [];

  const pushEv = (rec: Omit<EvidenceRecord, 'id'>): string => {
    const id = `E-${evidence.size + 1}`;
    evidence.set(id, { id, ...rec });
    return id;
  };

  // 1. Multi-Agency Earthquake Deduplication (USGS + EMSC within 45 km & 180 s)
  const usgs = input.usgs || [];
  const emsc = input.emsc || [];
  const quakeClusters: Array<{
    primary: RawQuakeItem;
    sources: Array<'USGS' | 'EMSC'>;
    urls: string[];
  }> = [];

  for (const u of usgs) {
    if (!Number.isFinite(u.lat) || !Number.isFinite(u.lon)) continue;
    quakeClusters.push({ primary: u, sources: ['USGS'], urls: [u.url] });
  }
  for (const e of emsc) {
    if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
    const match = quakeClusters.find((c) => {
      const dKm = haversineKm(c.primary.lat, c.primary.lon, e.lat, e.lon);
      const dtSec = Math.abs((c.primary.timeMs || 0) - (e.timeMs || 0)) / 1000;
      return dKm <= 45 && (dtSec <= 180 || !c.primary.timeMs || !e.timeMs);
    });
    if (match) {
      if (!match.sources.includes('EMSC')) match.sources.push('EMSC');
      if (e.url) match.urls.push(e.url);
    } else {
      quakeClusters.push({ primary: e, sources: ['EMSC'], urls: [e.url] });
    }
  }

  for (const qc of quakeClusters.slice(0, 50)) {
    const q = qc.primary;
    const obsIso = q.timeMs ? new Date(q.timeMs).toISOString() : fetchedAt;
    const evIds = qc.sources.map((src, idx) =>
      pushEv({
        sourceId: src === 'USGS' ? 'usgs_quakes' : 'emsc_quakes',
        sourceName: src,
        epistemicKind: 'observation',
        freshness: 'near_realtime',
        observedAt: obsIso,
        fetchedAt,
        url: qc.urls[idx] || q.url,
        summary: `${src} measured M${q.mag.toFixed(1)} seismic event near ${q.place} at ${Math.round(Math.abs(q.depth))} km depth.`,
        license: src === 'USGS' ? 'Public Domain' : 'CC BY 4.0',
      }),
    );
    const highConf = qc.sources.length >= 2;
    events.push({
      id: `eq-${q.id}`,
      category: 'seismic',
      title: `M${q.mag.toFixed(1)} Earthquake · ${q.place}`,
      status: Date.now() - q.timeMs < 6 * 3600000 ? 'ongoing' : 'historical',
      confidence: highConf ? 'high' : 'medium',
      severity: Math.min(100, Math.round(q.mag * 14)),
      lat: q.lat,
      lon: q.lon,
      radiusKm: Math.round(Math.max(40, q.mag * 35)),
      regionLabel: q.place,
      firstObservedAt: obsIso,
      lastUpdatedAt: obsIso,
      sourceIds: qc.sources.map((s) => (s === 'USGS' ? 'usgs_quakes' : 'emsc_quakes')),
      epistemicKind: 'observation',
      freshness: 'near_realtime',
      evidenceIds: evIds,
      uncertainties: highConf
        ? ['Impact radius is proximity-based heuristic until regional damage assessments arrive.']
        : ['Reported by single seismic agency; awaiting independent corroboration.'],
      metrics: {
        Magnitude: `M${q.mag.toFixed(1)}`,
        Depth: `${Math.round(Math.abs(q.depth))} km`,
        Agencies: qc.sources.join(' + '),
      },
    });
  }

  // 2. GDACS Multi-Hazard Alerts
  for (const g of (input.gdacs || []).slice(0, 30)) {
    const obsIso = g.fromDate ? new Date(g.fromDate).toISOString() : fetchedAt;
    const evId = pushEv({
      sourceId: 'un_gdacs',
      sourceName: 'UN/EC GDACS',
      epistemicKind: 'official_report',
      freshness: 'near_realtime',
      observedAt: obsIso,
      fetchedAt,
      url: 'https://www.gdacs.org/',
      summary: `GDACS ${g.level} alert (${g.type}): ${g.title} (${g.country || 'Cross-border'}).`,
    });
    events.push({
      id: `gdacs-${g.type}-${g.lat.toFixed(2)}-${g.lon.toFixed(2)}`,
      category: 'disaster',
      title: `${g.title} (${g.level} ${g.type})`,
      status: 'ongoing',
      confidence: 'high',
      severity: g.level === 'Red' ? 92 : 68,
      lat: g.lat,
      lon: g.lon,
      radiusKm: 180,
      regionLabel: g.country || g.title,
      firstObservedAt: obsIso,
      lastUpdatedAt: fetchedAt,
      sourceIds: ['un_gdacs'],
      epistemicKind: 'official_report',
      freshness: 'near_realtime',
      evidenceIds: [evId],
      uncertainties: ['UN/EC automated hazard impact estimate; local civil authorities govern final figures.'],
      metrics: { AlertLevel: g.level, HazardType: g.type, Region: g.country || 'Multi' },
    });
  }

  // 2b. NASA EONET Natural Events (curated official reports — strictly distinct from GDELT media)
  for (const eo of (input.eonet || []).slice(0, 25)) {
    if (!Number.isFinite(eo.lat) || !Number.isFinite(eo.lon)) continue;
    const obsIso = eo.date ? new Date(eo.date).toISOString() : fetchedAt;
    const isFire = /fire/i.test(eo.category || eo.title);
    const evId = pushEv({
      sourceId: 'nasa_eonet',
      sourceName: 'NASA EONET Earth Observatory',
      epistemicKind: 'official_report',
      freshness: 'periodic',
      observedAt: obsIso,
      fetchedAt,
      url: eo.link || 'https://eonet.gsfc.nasa.gov/',
      summary: `NASA EONET natural event (${eo.category}): ${eo.title}.`,
      license: 'NASA Open Data (Public Domain)',
    });
    events.push({
      id: `eonet-${eo.id || `${eo.lat.toFixed(2)}-${eo.lon.toFixed(2)}`}`,
      category: isFire ? 'wildfire' : 'disaster',
      title: eo.title,
      status: 'ongoing',
      confidence: 'high',
      severity: isFire ? 64 : 70,
      lat: eo.lat,
      lon: eo.lon,
      radiusKm: 120,
      regionLabel: eo.category || 'Natural Hazard',
      firstObservedAt: obsIso,
      lastUpdatedAt: fetchedAt,
      sourceIds: ['nasa_eonet'],
      epistemicKind: 'official_report',
      freshness: 'periodic',
      evidenceIds: [evId],
      uncertainties: ['NASA Earth Observatory natural event summary; check local civil protection authorities for active evacuation boundaries.'],
      metrics: { Source: 'NASA EONET', EventType: eo.category },
    });
  }

  // 3. Spatial Wildfire Complex Clustering (NASA FIRMS ~0.35 deg spatial bins)
  const fireBins = new Map<
    string,
    { latSum: number; lonSum: number; count: number; maxFrp: number; maxConf: number; latestDate: string }
  >();
  for (const f of input.fires || []) {
    if (!Number.isFinite(f.lat) || !Number.isFinite(f.lon)) continue;
    const bKey = `${Math.round(f.lat * 2.5)},${Math.round(f.lon * 2.5)}`;
    const cur = fireBins.get(bKey) || {
      latSum: 0,
      lonSum: 0,
      count: 0,
      maxFrp: 0,
      maxConf: 0,
      latestDate: f.date || '',
    };
    cur.latSum += f.lat;
    cur.lonSum += f.lon;
    cur.count++;
    cur.maxFrp = Math.max(cur.maxFrp, f.frp || 0);
    cur.maxConf = Math.max(cur.maxConf, f.conf || 0);
    fireBins.set(bKey, cur);
  }
  const topFireClusters = Array.from(fireBins.values())
    .sort((a, b) => b.maxFrp * b.count - a.maxFrp * a.count)
    .slice(0, 35);

  for (const fc of topFireClusters) {
    const cLat = Number((fc.latSum / fc.count).toFixed(3));
    const cLon = Number((fc.lonSum / fc.count).toFixed(3));
    const obsIso = fc.latestDate ? `${fc.latestDate}T12:00:00Z` : fetchedAt;
    const evId = pushEv({
      sourceId: 'nasa_firms',
      sourceName: 'NASA FIRMS MODIS C6.1',
      epistemicKind: 'observation',
      freshness: 'periodic',
      observedAt: obsIso,
      fetchedAt,
      url: 'https://firms.modaps.eosdis.nasa.gov/',
      summary: `${fc.count} MODIS thermal detections clustered near (${cLat}°, ${cLon}°); peak FRP ${fc.maxFrp.toFixed(1)} MW (max conf ${fc.maxConf}%).`,
    });
    events.push({
      id: `fire-${cLat}-${cLon}`,
      category: 'wildfire',
      title: `Thermal Fire Complex (${fc.count} detections · ${fc.maxFrp.toFixed(0)} MW)`,
      status: 'ongoing',
      confidence: fc.maxConf >= 80 ? 'high' : 'medium',
      severity: Math.min(88, Math.round(28 + Math.log10(fc.maxFrp + 1) * 22)),
      lat: cLat,
      lon: cLon,
      radiusKm: 45,
      regionLabel: `${cLat.toFixed(2)}°, ${cLon.toFixed(2)}°`,
      firstObservedAt: obsIso,
      lastUpdatedAt: obsIso,
      sourceIds: ['nasa_firms'],
      epistemicKind: 'observation',
      freshness: 'periodic',
      evidenceIds: [evId],
      uncertainties: [
        'MODIS thermal detections include agricultural burning, industrial flare heat, and wildfires; local weather & land-cover verification advised.',
      ],
      metrics: { Detections: fc.count, PeakFRP: `${fc.maxFrp.toFixed(1)} MW`, MaxConfidence: `${fc.maxConf}%` },
    });
  }

  // 4. Geopolitical / Regional Media Cluster Grouping (GDELT v2 grouped by ~0.7 deg cell)
  const gdeltBins = new Map<
    string,
    {
      latSum: number;
      lonSum: number;
      items: RawGdeltItem[];
      label: string;
      countryIso: string;
    }
  >();
  for (const g of input.gdelt || []) {
    if (!Number.isFinite(g.lat) || !Number.isFinite(g.lon)) continue;
    const k = `${Math.round(g.lat * 1.4)},${Math.round(g.lon * 1.4)}`;
    const cur = gdeltBins.get(k) || {
      latSum: 0,
      lonSum: 0,
      items: [],
      label: g.place || g.actor1 || 'Regional Report Cluster',
      countryIso: g.countryIso || '',
    };
    cur.latSum += g.lat;
    cur.lonSum += g.lon;
    cur.items.push(g);
    gdeltBins.set(k, cur);
  }
  const topGeoClusters = Array.from(gdeltBins.values())
    .sort((a, b) => b.items.length - a.items.length)
    .slice(0, 28);

  for (const gc of topGeoClusters) {
    const cLat = Number((gc.latSum / gc.items.length).toFixed(3));
    const cLon = Number((gc.lonSum / gc.items.length).toFixed(3));
    const meanGold = gc.items.reduce((s, x) => s + (x.goldstein || 0), 0) / gc.items.length;
    const firstUrl = gc.items.find((x) => x.url)?.url;
    const evId = pushEv({
      sourceId: 'gdelt_v2',
      sourceName: 'GDELT v2 15-min Batch',
      epistemicKind: 'media_report',
      freshness: 'periodic',
      observedAt: fetchedAt,
      fetchedAt,
      url: firstUrl,
      summary: `${gc.items.length} machine-coded GDELT reports clustered around ${gc.label} (mean Goldstein ${meanGold.toFixed(1)}).`,
    });
    events.push({
      id: `gdelt-${cLat}-${cLon}`,
      category: 'geopolitics',
      title: `${gc.label} (${gc.items.length} clustered reports)`,
      status: 'advisory',
      confidence: gc.items.length >= 4 ? 'medium' : 'low',
      severity: Math.min(82, Math.max(20, Math.round(45 - meanGold * 4 + gc.items.length * 2))),
      lat: cLat,
      lon: cLon,
      radiusKm: 90,
      countryIso2: gc.countryIso.slice(0, 2) || undefined,
      regionLabel: gc.label,
      firstObservedAt: fetchedAt,
      lastUpdatedAt: fetchedAt,
      sourceIds: ['gdelt_v2'],
      epistemicKind: 'media_report',
      freshness: 'periodic',
      evidenceIds: [evId],
      uncertainties: [
        'Machine-extracted CAMEO report cluster; reflects media attention volume rather than confirmed field casualties or causal outcomes.',
      ],
      metrics: { Reports: gc.items.length, MeanGoldstein: meanGold.toFixed(1) },
    });
  }

  // 5. Space Weather Geomagnetic Event (if elevated Kp >= 4.5 or solar wind >= 520 km/s)
  const sw = input.spacewx;
  if (sw) {
    const lastKp = Array.isArray(sw.kp) && sw.kp.length ? sw.kp[sw.kp.length - 1] : null;
    const kpVal = Number(
      Array.isArray(lastKp) ? lastKp[1] : (lastKp as Record<string, unknown> | null)?.Kp ?? 0,
    );
    const windSpd = Number(sw.wind?.proton_speed || 0);
    if (kpVal >= 4.0 || windSpd >= 520 || (sw.cmes?.length || 0) > 0) {
      const evId = pushEv({
        sourceId: 'celestrak_swpc_stac',
        sourceName: 'NOAA SWPC & NASA DONKI',
        epistemicKind: 'observation',
        freshness: 'live',
        observedAt: sw.wind?.time_tag || fetchedAt,
        fetchedAt,
        url: 'https://www.swpc.noaa.gov/',
        summary: `L1 solar wind ${Math.round(windSpd)} km/s, planetary Kp ${kpVal || '--'}, ${sw.cmes?.length || 0} recent CMEs logged by NASA DONKI.`,
      });
      events.push({
        id: 'swpc-geomagnetic-active',
        category: 'spacewx',
        title: `Space Weather State · Kp ${kpVal.toFixed(1)} · Wind ${Math.round(windSpd)} km/s`,
        status: kpVal >= 5 ? 'ongoing' : 'advisory',
        confidence: 'high',
        severity: Math.min(90, Math.round(kpVal * 11 + (windSpd > 600 ? 15 : 0))),
        lat: 64.5,
        lon: -20.0,
        radiusKm: 2400,
        regionLabel: 'High-Latitude Ionosphere / Arctic Corridors',
        firstObservedAt: fetchedAt,
        lastUpdatedAt: fetchedAt,
        sourceIds: ['celestrak_swpc_stac'],
        epistemicKind: 'observation',
        freshness: 'live',
        evidenceIds: [evId],
        uncertainties: ['Ionospheric GNSS scintillation varies locally across high-latitude tracks.'],
        metrics: { PlanetaryKp: kpVal.toFixed(1), SolarWind: `${Math.round(windSpd)} km/s`, RecentCMEs: sw.cmes?.length || 0 },
      });
    }
  }

  return {
    events: events.sort((a, b) => b.severity - a.severity),
    evidence,
  };
}
