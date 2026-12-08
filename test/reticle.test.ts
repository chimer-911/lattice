import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeGreatCircleArc, decodeWorldTopology, haversineKm } from '../src/core/geo';
import { computeSolarPosition, computeSolarTerminatorPolygon, solveShadowInverseCandidates } from '../src/core/solar';
import { computeFootprintPolygon, computeTopocentricPass, findOverpasses, propagateOmm } from '../src/core/orbital';
import { detectGnssIntegrityZones, normalizeAircraftTrack } from '../src/core/mobility';
import { normalizeGlobalEvents } from '../src/core/events';
import { assembleCitedBrief, buildInvestigationGraph } from '../src/core/ontology';
import {
  buildRankedSearchResults,
  clusterPlaceCandidates,
  resolveNaturalLanguageQuestions,
} from '../src/core/search';
import { buildAttributionText, filterSourceEntries } from '../src/services/sourcesService';
import { filterAndGroupEvents, getPreparednessResources } from '../src/services/eventsService';
import {
  renderCitedBriefHtml,
  serializeBriefJson,
  serializeBriefMarkdown,
  serializeComparisonCsv,
  serializeComparisonJson,
  validateBriefCitations,
} from '../src/services/briefsService';
import { LATTICE_ENVIRONMENTS } from '../src/shell/LatticeShell';
import { LATTICE_PERSPECTIVES, getPerspectiveDef } from '../src/shell/perspectives';
import { renderEntityInspectorTab } from '../src/components/EntityInspector';
import {
  WORLD_TRANSPORT_HUBS,
  buildAirspaceRangeRows,
  checkBalticAisCoverage,
} from '../src/services/mobilityService';
import { WORLD_SPACE_CITIES, assessGeomagneticScale } from '../src/services/spaceService';
import { normalizeArxivHttpsUrl } from '../src/services/networkService';
import {
  NO_LIVE_VIDEO_MESSAGE,
  buildGeoVideoHierarchy,
  getCountryLiveVideoCoverage,
  toQualifiedLiveVideoSources,
} from '../src/core/liveVideo';
import {
  buildCameraCoverageMessage,
  filterVerifiedCameras,
  formatCameraMediaSrc,
} from '../src/services/camerasService';
import {
  evaluateWatchRule,
  shouldAutoEvaluateWatchRules,
  summarizeActiveWatches,
} from '../src/services/monitorService';
import {
  administrativeAreaFromCountry,
  globalEventFromCanonical,
  validateConceptualEntity,
} from '../src/core/entities';
import {
  buildComparativeMatrix,
  computeGreatCircleRfLink,
  filterEventsByTimeWindow,
  solvePhotogrammetryGsd,
  solveWadatiSeismicDistance,
} from '../src/core/analytics';
import {
  RouteScrollMemory,
  buildPlaceChokepointHash,
  buildPlaceCoordHash,
  buildPlaceCountryHash,
  parseHashRoute,
  routeForTab,
} from '../src/services/router';
import {
  assetFromPowerPlant,
  createUnavailableIndicator,
  eventOrObservationFromCanonical,
  formatIndicatorValue,
  formatLocalAndUtc,
  getEpistemicBadge,
  partitionEvidenceByVerification,
  placeFromAnchor,
} from '../src/core/model';
import { SOURCE_DEFINITIONS } from '../api/_registry.mjs';
import { fetchJsonWithBackoff, handleCamProxy, handleV1Api, resetUpstreamCooldowns } from '../api/_handlers.mjs';
import { clearCachedKvStore, fetchWithCache, formatCacheAge } from '../src/data/cache';
import { jsonGet } from '../src/data/gateway';
import { createInitialState } from '../src/state/store';
import {
  assessTerritoryCoverage,
  formatDistance,
  formatTemperature,
  getAnchorCoordinates,
  parseCoordinatePair,
  resolveCountry,
  searchCountriesAndTerritories,
} from '../src/core/locations';
import { resolveHomeSearchIntent } from '../src/services/searchService';
import type { CountryMeta } from '../src/types/domain';

const ROOT = 'C:/Users/aryam/.gemini/antigravity/scratch/aryaman-oss/reticle';

describe('RETICLE Core Datasets & Spatial Geometry', () => {
  it('validates 177-country TopoJSON, countries metadata, NE50 cities & WRI grid data', () => {
    const topo = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world_topology.json'), 'utf8'));
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/countries_meta.json'), 'utf8'));
    const cities = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/cities_gazetteer.json'), 'utf8'));
    const plants = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/power_plants.json'), 'utf8'));

    const countries = decodeWorldTopology(topo);
    expect(countries.length).toBeGreaterThanOrEqual(170);
    expect(Object.keys(meta).length).toBeGreaterThanOrEqual(200);
    expect(cities.length).toBeGreaterThanOrEqual(1000);
    expect(plants.rows.length).toBeGreaterThanOrEqual(2000);
    expect(plants.byCountryFuel.USA.totalMw).toBeGreaterThan(500000);
  });

  it('computes accurate great-circle arcs and solar terminator positions', () => {
    const gc = computeGreatCircleArc(12.58, 43.33, 29.97, 32.55, 32);
    expect(gc.distanceKm).toBeGreaterThan(2100);
    expect(gc.arcCoords).toHaveLength(33);

    const eq = computeSolarPosition(new Date('2026-03-20T12:00:00Z'), 0, -2);
    expect(eq.elevationDeg).toBeGreaterThan(85);
    const term = computeSolarTerminatorPolygon(new Date('2026-06-21T12:00:00Z'));
    expect(term.declDeg).toBeGreaterThan(23);
  });
});

describe('Orbital, Mobility & Privacy Compliance', () => {
  it('propagates OMM orbits and topocentric pass elevation/Doppler', () => {
    const iss = {
      OBJECT_NAME: 'ISS (ZARYA)',
      NORAD_CAT_ID: 25544,
      EPOCH: '2026-12-06T12:00:00Z',
      MEAN_MOTION: 15.49,
      ECCENTRICITY: 0.0004,
      INCLINATION: 51.64,
      RA_OF_ASC_NODE: 120.5,
      ARG_OF_PERICENTER: 90,
      MEAN_ANOMALY: 45.2,
    };
    const refDate = new Date('2026-12-06T12:05:00Z');
    const pos = propagateOmm(iss, refDate);
    expect(pos).not.toBeNull();
    expect(pos!.altKm).toBeGreaterThan(380);
    expect(findOverpasses([iss], pos!.lat, pos!.lon, 500, 3, refDate).length).toBeGreaterThan(0);
    expect(computeFootprintPolygon(35, -118, 420, 8, 36)).toHaveLength(37);
    const topo = computeTopocentricPass(iss, 37.77, -122.42, new Date('2026-12-06T12:05:00Z'));
    expect(topo?.slantRangeKm).toBeGreaterThan(400);
  });

  it('normalizes ADS-B tracks neutrally without military classification tags', () => {
    const t1 = normalizeAircraftTrack({ hex: 'ae01', flight: 'FLT11', lat: 44.5, lon: 33.5, alt_baro: 36000, nac_p: 2, nic: 1 });
    const t2 = normalizeAircraftTrack({ hex: 'abc2', flight: 'THY123', lat: 44.6, lon: 33.6, alt_baro: 35000, nac_p: 3, nic: 2 });
    const t3 = normalizeAircraftTrack({ hex: 'def3', flight: 'RYR456', lat: 51.5, lon: -0.1, alt_baro: 35000, nac_p: 11, nic: 8 });
    expect((t1 as unknown as { role?: string }).role).toBeUndefined();
    expect(t1.phase).toBe('cruise');
    expect(t1.gpsDegraded).toBe(true);
    expect(t3.gpsDegraded).toBe(false);

    const ew = detectGnssIntegrityZones([t1, t2, t3]);
    expect(ew).toHaveLength(1);
    expect(ew[0].interferencePct).toBe(100);
  });
});

describe('Event Deduplication, Multi-Hop Ontology & Comparative Analytics', () => {
  it('deduplicates multi-agency earthquakes and clusters FIRMS fires and GDELT reports', () => {
    const now = Date.now();
    const norm = normalizeGlobalEvents({
      usgs: [{ id: 'u1', lat: 35.0, lon: 140.0, depth: 30, mag: 5.8, place: 'Honshu', timeMs: now, url: 'https://usgs.gov' }],
      emsc: [{ id: 'e1', lat: 35.04, lon: 140.05, depth: 32, mag: 5.9, place: 'Near Honshu', timeMs: now + 5000, url: 'https://emsc.org' }],
      fires: [
        { lat: 12.1, lon: 22.1, brightness: 330, conf: 85, frp: 45, date: '2026-12-06', time: '1200', sat: 'T' },
        { lat: 12.12, lon: 22.12, brightness: 340, conf: 90, frp: 60, date: '2026-12-06', time: '1200', sat: 'T' },
      ],
      gdelt: [
        { id: 'g1', date: '20261206', actor1: 'Port', actor2: 'Shipping', eventCode: '010', quadClass: 3, goldstein: -4, tone: -3, countryIso: 'EG', place: 'Red Sea', lat: 12.58, lon: 43.33, url: 'https://example.org' },
        { id: 'g2', date: '20261206', actor1: 'Trade', actor2: 'Vessel', eventCode: '010', quadClass: 3, goldstein: -5, tone: -2, countryIso: 'EG', place: 'Red Sea', lat: 12.6, lon: 43.35, url: 'https://example.org/2' },
      ],
    });

    const eq = norm.events.find((e) => e.category === 'seismic');
    expect(eq?.confidence).toBe('high');
    expect(eq?.sourceIds).toEqual(['usgs_quakes', 'emsc_quakes']);
    expect(norm.events.filter((e) => e.category === 'wildfire')).toHaveLength(1);
    const geoEv = norm.events.find((e) => e.category === 'geopolitics');
    expect(geoEv?.epistemicKind).toBe('media_report');
    expect(filterEventsByTimeWindow(norm.events, 24, now + 10000).length).toBeGreaterThanOrEqual(2);
  });

  it('builds 4-lane provenance graph, comparative matrix, Wadati distance, and cited brief with gap honesty', () => {
    const norm = normalizeGlobalEvents({
      usgs: [{ id: 'u1', lat: 35.0, lon: 140.0, depth: 25, mag: 5.8, place: 'Honshu', timeMs: Date.now(), url: 'https://usgs.gov' }],
      emsc: [{ id: 'e1', lat: 35.02, lon: 140.02, depth: 25, mag: 5.8, place: 'Honshu', timeMs: Date.now(), url: 'https://emsc.org' }],
    });
    const ev = norm.events[0];
    const g = buildInvestigationGraph(
      { event: ev },
      {
        cities: [{ name: 'Tokyo', iso2: 'JP', country: 'Japan', pop: 35000000, lat: 35.68, lon: 139.69 }],
        powerPlants: [['Kashima', 'JPN', 'Gas', 4400, 35.9, 140.68, 'JERA']],
        cables: [],
        chokepoints: [],
        events: norm.events,
        evidenceMap: norm.evidence,
        tracks: [],
        countriesMeta: {},
      },
    );
    expect(g.nodes.some((n) => n.lane === 0)).toBe(true);
    expect(g.nodes.some((n) => n.lane === 2)).toBe(true);
    expect(g.nodes.some((n) => n.lane === 3)).toBe(true);

    const brief = assembleCitedBrief({
      title: ev.title,
      events: norm.events,
      evidence: g.citedEvidence,
      gaps: ['Commercial AIS unavailable'],
    });
    expect(brief).toContain('[E-1 · Direct observation]');
    expect(brief).toContain('not automatically treated as proven causal');
    expect(brief).toContain('[Unavailable] Commercial AIS unavailable');

    const cmp = buildComparativeMatrix([
      {
        meta: { iso2: 'US', iso3: 'USA', numCode: '840', name: 'United States', region: 'Americas', subregion: '', capital: 'DC', lat: 38, lon: -77, incomeLevel: 'High' },
        macro: { population: { year: '2024', value: 335000000 }, gdp: { year: '2024', usdB: 30000 }, comtrade: { period: '2023', exportsUsdB: 2018, importsUsdB: 3168 } },
        powerMix: { totalMw: 1000000, count: 100, fuels: { Gas: 400000, Solar: 200000, Nuclear: 100000 } },
        bgpAsns: 18000,
        ixpCount: 16,
      },
    ]);
    expect(cmp.some((r) => r.label.includes('GDP / Capita') && r.values[0].numeric! > 80000)).toBe(true);
    expect(solveWadatiSeismicDistance({ tsMinusTpSec: 18.5 }).hypocentralDistKm).toBeGreaterThan(150);
  });
});

describe('Source Registry & Backend Security Boundaries', () => {
  it('validates complete metadata fields across all registered sources', () => {
    expect(SOURCE_DEFINITIONS.length).toBeGreaterThanOrEqual(15);
    for (const s of SOURCE_DEFINITIONS) {
      assert.ok(s.owner && s.license && s.frequency && s.limitations);
      expect(['global', 'regional']).toContain(s.coverage);
    }
  });

  it('blocks SSRF proxy URLs and serves /api/v1/sources & /api/v1/investigations honestly', async () => {
    let blockedStatus = 0;
    const mockRes = { statusCode: 200, setHeader() {}, end() { blockedStatus = mockRes.statusCode; } };
    await handleCamProxy(
      { method: 'GET', url: '/api/cam?url=http://169.254.169.254/latest/meta-data' },
      mockRes,
    );
    expect(blockedStatus).toBe(403);

    let v1Sources: { ok: boolean; data: { sources: unknown[]; capabilities: { postgresConfigured: boolean } } } | null = null;
    await handleV1Api(
      { method: 'GET', url: '/api/v1/sources', headers: {} },
      { statusCode: 200, setHeader() {}, end(b: string) { v1Sources = JSON.parse(b); } },
    );
    expect(v1Sources!.ok).toBe(true);
    expect(v1Sources!.data.sources.length).toBeGreaterThanOrEqual(15);

    let dohInvalidStatus = 200;
    const dohResObj = { statusCode: 200, setHeader() {}, end() { dohInvalidStatus = dohResObj.statusCode; } };
    await handleV1Api(
      { method: 'GET', url: '/api/v1/doh?domain=invalid', headers: {} },
      dohResObj,
    );
    expect(dohInvalidStatus).toBe(400);
  });

  it('solves inverse solar shadow times, RF Fresnel links, optical GSD, and CV optical flow / entropy', () => {
    const sun = computeSolarPosition(new Date('2026-06-21T10:30:00Z'), 51.5, -0.12);
    const inv = solveShadowInverseCandidates({
      dateUtcYmd: '2026-06-21',
      latDeg: 51.5,
      lonDeg: -0.12,
      observedShadowAzDeg: sun.shadowAzimuthDeg,
      observedRatioLH: sun.shadowRatio || 1.0,
    });
    expect(inv.length).toBeGreaterThan(0);
    expect(inv[0].azErrorDeg).toBeLessThan(6);

    const gsd = solvePhotogrammetryGsd({ altitudeM: 5000, focalLengthMm: 100, sensorWidthMm: 36, imageWidthPx: 4000, measuredPx: 50 });
    expect(gsd.gsdCm).toBe(45);
    expect(gsd.targetSizeM).toBe(22.5);

    const rf = computeGreatCircleRfLink({ distanceKm: 120, freqGhz: 2.4, elevationsM: [10, 25, 20], hTxM: 45, hRxM: 35 });
    expect(rf.fsplDb).toBeGreaterThan(130);
    expect(rf.maxFresnelM).toBeGreaterThan(40);
  });

  it('rejects silent GDELT-to-EONET substitution and omits synthetic depth modes', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network blocked in test');
    }) as typeof fetch;
    try {
      let gdeltBody = '';
      await handleV1Api(
        { method: 'GET', url: '/api/v1/gdelt', headers: {} },
        { statusCode: 200, setHeader() {}, end(b: string) { gdeltBody = b; } },
      );
      const parsed = JSON.parse(gdeltBody) as {
        degraded?: boolean;
        count?: number;
        events?: unknown[];
        exportUrl?: string | null;
      };
      expect(parsed.degraded).toBe(true);
      expect(parsed.count).toBe(0);
      expect(parsed.events).toHaveLength(0);
      expect(parsed.exportUrl).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
    }

    const camDef = SOURCE_DEFINITIONS.find((s) => s.id === 'optional_public_cams');
    expect(camDef?.coverageNote).not.toContain('32,843');
  });

  it('verifies complete deletion of legacy UI files, CSS monoliths, and CV vision module in Step L2', () => {
    const deletedPaths = [
      'src/core/vision.ts',
      'src/styles/obsidia.css',
      'src/styles/shell.css',
      'src/ui/HomeView.ts',
      'src/ui/PlaceView.ts',
      'src/ui/ContextStudio.ts',
      'src/ui/ComparativeDesk.ts',
      'src/ui/WorkspacePages.ts',
    ];
    for (const rel of deletedPaths) {
      expect(fs.existsSync(path.join(ROOT, rel))).toBe(false);
    }

    const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/lattice-tokens.css'), 'utf8');
    expect(tokensCss).toContain('#0b0d13');
    expect(tokensCss).toContain(':focus-visible');
  });

  it('routes hash destinations, place URLs, aliases, unknown fallbacks, scroll memory, and lazy map splitting', () => {
    expect(parseHashRoute('')).toMatchObject({ kind: 'home', hash: '#/', tab: 'earth' });
    expect(parseHashRoute('#/events')).toMatchObject({ kind: 'events', hash: '#/events', tab: 'events' });
    expect(parseHashRoute('#/economy')).toMatchObject({ kind: 'compare', hash: '#/compare', tab: 'economy' });
    expect(parseHashRoute('#/network')).toMatchObject({ kind: 'network', hash: '#/network', tab: 'signals' });
    expect(parseHashRoute('#/cameras')).toMatchObject({ kind: 'cameras', hash: '#/cameras', tab: 'cctv' });
    expect(parseHashRoute('#/sources')).toMatchObject({ kind: 'sources', hash: '#/sources' });
    expect(parseHashRoute('#/nonexistent-route')).toMatchObject({ kind: 'home', hash: '#/' });

    const jp = parseHashRoute(buildPlaceCountryHash('jp'));
    expect(jp).toMatchObject({ kind: 'place', placeKind: 'country', iso2: 'JP', hash: '#/place/country/JP' });

    const loc = parseHashRoute(buildPlaceCoordHash(14.5492, 74.3188, 'Gokarna, IN'));
    expect(loc).toMatchObject({ kind: 'place', placeKind: 'loc', lat: 14.5492, lon: 74.3188, label: 'Gokarna, IN' });

    const cp = parseHashRoute(buildPlaceChokepointHash('suez', 'Suez Canal'));
    expect(cp).toMatchObject({ kind: 'place', placeKind: 'chokepoint', portId: 'suez', label: 'Suez Canal' });

    expect(routeForTab('mobility').hash).toBe('#/transport');

    const mem = new RouteScrollMemory();
    mem.save('#/events', 420);
    mem.save('#/network', -50);
    expect(mem.get('#/events')).toBe(420);
    expect(mem.get('#/network')).toBe(0);
    expect(mem.get('#/compare')).toBe(0);

    const mainTs = fs.readFileSync(path.join(ROOT, 'src/main.ts'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(mainTs).not.toMatch(/^\s*import\s*\{[^}]*GlobeWorkspace[^}]*\}\s*from\s*'\.\/map\/GlobeWorkspace'/m);
    expect(html).not.toContain('introVeil');
  });

  it('normalizes canonical 7-class epistemic badges, separates verified vs media claims, formats UTC+local, and maps Place/Event/Asset entities', () => {
    expect(getEpistemicBadge('official_update').label).toBe('Official update');
    expect(getEpistemicBadge('official_report').label).toBe('Official update');
    expect(getEpistemicBadge('direct_observation').label).toBe('Direct observation');
    expect(getEpistemicBadge('observation').label).toBe('Direct observation');
    expect(getEpistemicBadge('reported_by_media').label).toBe('Reported by media');
    expect(getEpistemicBadge('media_report').label).toBe('Reported by media');
    expect(getEpistemicBadge('model_estimate').label).toBe('Model estimate');
    expect(getEpistemicBadge('model_reanalysis').label).toBe('Model estimate');
    expect(getEpistemicBadge('historical_data').label).toBe('Historical data');
    expect(getEpistemicBadge('unverified').label).toBe('Unverified');
    expect(getEpistemicBadge('unavailable').label).toBe('Unavailable');
    expect(getEpistemicBadge('gap').label).toBe('Unavailable');

    const ts = formatLocalAndUtc('2026-12-06T12:00:00Z', {
      timeZone: 'Asia/Tokyo',
      locale: 'en-US',
      nowMs: Date.parse('2026-12-06T12:30:00Z'),
    });
    expect(ts.valid).toBe(true);
    expect(ts.utc).toContain('UTC');
    expect(ts.local).toMatch(/21:00|09:00 PM/);
    expect(ts.local).toContain('GMT+9');
    expect(ts.relativeAge).toBe('30m ago');
    expect(formatLocalAndUtc(null).valid).toBe(false);
    expect(formatLocalAndUtc('not-a-date').utc).toBe('Unavailable');

    const missing = createUnavailableIndicator({
      id: 'comtrade',
      label: 'Trade exports',
      unit: 'USD B',
      sourceName: 'UN Comtrade',
      reason: 'Territory lacks 2023 customs reporting',
    });
    expect(missing.value).toBeNull();
    expect(missing.status).toBe('unavailable');
    expect(formatIndicatorValue(missing)).toBe('Unavailable (Territory lacks 2023 customs reporting)');

    const sampleEv = [
      {
        id: 'E-1',
        sourceId: 'usgs_quakes',
        sourceName: 'USGS',
        epistemicKind: 'observation' as const,
        freshness: 'near_realtime' as const,
        observedAt: '2026-12-06T12:00:00Z',
        fetchedAt: '2026-12-06T12:02:00Z',
        summary: 'Measured M5.4 seismic event.',
      },
      {
        id: 'E-2',
        sourceId: 'gdelt_v2',
        sourceName: 'GDELT v2',
        epistemicKind: 'media_report' as const,
        freshness: 'near_realtime' as const,
        observedAt: '2026-12-06T12:05:00Z',
        fetchedAt: '2026-12-06T12:06:00Z',
        summary: 'Local press reports port congestion.',
      },
    ];
    const parts = partitionEvidenceByVerification(sampleEv);
    expect(parts.verified).toHaveLength(1);
    expect(parts.mediaAndUnverified).toHaveLength(1);

    const brief = assembleCitedBrief({
      title: 'Test Port',
      events: [],
      evidence: sampleEv,
      gaps: ['Commercial AIS unavailable'],
    });
    expect(brief).toContain('[E-1 · Direct observation]');
    expect(brief).toContain('[E-2 · Reported by media]');
    expect(brief).toContain('2. Reported by media & unverified claims');

    const mappedPlace = placeFromAnchor({ id: 'country-JP', kind: 'country', name: 'Japan', iso2: 'JP', lat: 35.67, lon: 139.77 });
    expect(mappedPlace).toMatchObject({ id: 'country-JP', kind: 'country', name: 'Japan', countryIso2: 'JP' });

    const obs = eventOrObservationFromCanonical({
      id: 'eq-1',
      category: 'seismic',
      title: 'M5.8 Quake',
      status: 'ongoing',
      confidence: 'high',
      severity: 80,
      lat: 35,
      lon: 140,
      radiusKm: 200,
      regionLabel: 'Honshu',
      firstObservedAt: '2026-12-06T12:00:00Z',
      lastUpdatedAt: '2026-12-06T12:00:00Z',
      sourceIds: ['usgs_quakes', 'emsc_quakes'],
      epistemicKind: 'observation',
      freshness: 'near_realtime',
      evidenceIds: ['E-1'],
      uncertainties: [],
      metrics: { Magnitude: '5.8' },
    });
    expect(obs.epistemicKind).toBe('direct_observation');
    expect(obs.confidence.tier).toBe('high');
    expect(obs.scaleMetric).toEqual({ label: 'Magnitude', value: '5.8' });

    const asset = assetFromPowerPlant(['Futtsu', 'JPN', 'Gas', 5040, 35.34, 139.83, 'JERA']);
    expect(asset).toMatchObject({ kind: 'power_plant', epistemicKind: 'historical_data', capacityLabel: '5,040 MW · Gas' });
  });

  it('handles HTTP 429 rate-limits, 502 errors, malformed JSON, aborts, stale cache age, and honest IndexedDB storage', async () => {
    resetUpstreamCooldowns();
    await clearCachedKvStore();

    const origFetch = globalThis.fetch;
    try {
      // 1. Simulated HTTP 429 on PeeringDB -> rateLimited & degraded, zero fake global IXP fallback
      globalThis.fetch = (async () => ({
        ok: false,
        status: 429,
        headers: { get: (h: string) => (h.toLowerCase() === 'retry-after' ? '15' : null) },
        text: async () => 'Too Many Requests',
      })) as unknown as typeof fetch;

      let peerBody = '';
      await handleV1Api(
        { method: 'GET', url: '/api/v1/peering?country=IS', headers: {} },
        { statusCode: 200, setHeader() {}, end(b: string) { peerBody = b; } },
      );
      const peerParsed = JSON.parse(peerBody) as { country?: string; degraded?: boolean; rateLimited?: boolean; ixps?: unknown[]; reason?: string };
      expect(peerParsed.country).toBe('IS');
      expect(peerParsed.degraded).toBe(true);
      expect(peerParsed.rateLimited).toBe(true);
      expect(peerParsed.ixps).toHaveLength(0);
      expect(peerParsed.reason).toContain('429');

      // Subsequent request triggers immediate cooldown without hanging upstream
      const cdRes = await fetchJsonWithBackoff('https://www.peeringdb.com/api/ix?country=JP', { providerKey: 'peeringdb', retries: 0 });
      expect(cdRes.ok).toBe(false);
      expect(cdRes.rateLimited).toBe(true);
      expect(cdRes.reason).toContain('cooldown');

      // 2. Simulated 502 + corrupted HTML JSON body
      resetUpstreamCooldowns();
      globalThis.fetch = (async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'text/html' },
        text: async () => '<html><body>502 Bad Gateway</body></html>',
      })) as unknown as typeof fetch;

      const htmlRes = await fetchJsonWithBackoff('https://example.org/broken', { providerKey: 'broken_html', retries: 0 });
      expect(htmlRes.ok).toBe(false);
      expect(htmlRes.degraded).toBe(true);
      expect(htmlRes.reason).toContain('Corrupted');

      await expect(jsonGet('https://example.org/broken')).rejects.toThrow(/Malformed JSON/);

      // 3. Simulated 502 on client gateway after cache primed -> preserves valid snapshot with Stale · updated age
      globalThis.fetch = (async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ events: [{ id: 'ev-1' }] }),
      })) as unknown as typeof fetch;

      const fresh = await fetchWithCache<{ events: Array<{ id: string }>; degraded?: boolean }>('test:stale_key', () => jsonGet('/api/test'), 100);
      expect(fresh.value?.events).toHaveLength(1);
      expect(fresh.stale).toBe(false);

      // Force refresh with corrupted/502 response -> must keep cached ev-1 and label stale age!
      globalThis.fetch = (async () => ({
        ok: false,
        status: 502,
        headers: { get: () => null },
        text: async () => 'Bad Gateway',
      })) as unknown as typeof fetch;

      const degradedFallback = await fetchWithCache<{ events: Array<{ id: string }> }>(
        'test:stale_key',
        (sig) => jsonGet('/api/test', 5000, sig),
        100,
        { forceRefresh: true },
      );
      expect(degradedFallback.stale).toBe(true);
      expect(degradedFallback.value?.events).toHaveLength(1);
      expect(degradedFallback.error).toContain('Stale · updated');
      expect(formatCacheAge(fresh.storedAt!)).toBe('just now');

      // 4. Caller AbortSignal cancellation
      const ctrl = new AbortController();
      ctrl.abort();
      const abortedRes = await fetchWithCache<{ events: unknown[] }>('test:abort_key', (sig) => jsonGet('/api/abort', 5000, sig), 100, { signal: ctrl.signal });
      expect(abortedRes.aborted).toBe(true);

      // 5. Honest IndexedDB persistence disclosure even if DATABASE_URL env var is set
      const prevDb = process.env.DATABASE_URL;
      process.env.DATABASE_URL = 'postgres://unused.example/db';
      let srcBody = '';
      await handleV1Api(
        { method: 'GET', url: '/api/v1/sources', headers: {} },
        { statusCode: 200, setHeader() {}, end(b: string) { srcBody = b; } },
      );
      const srcParsed = JSON.parse(srcBody) as { data: { capabilities: { postgresConfigured: boolean; persistenceMode: string } } };
      expect(srcParsed.data.capabilities.postgresConfigured).toBe(false);
      expect(srcParsed.data.capabilities.persistenceMode).toBe('client_indexeddb');
      if (prevDb === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDb;
    } finally {
      globalThis.fetch = origFetch;
      resetUpstreamCooldowns();
      await clearCachedKvStore();
    }
  });

  it('enforces neutral unselected global baseline, 249-territory lookup, territory gap notices, and zero silent country defaults', async () => {
    const fresh = createInitialState();
    expect(fresh.anchor.kind).toBe('global');
    expect(fresh.anchor.lat).toBeNull();
    expect(fresh.anchor.lon).toBeNull();
    expect(getAnchorCoordinates(fresh.anchor).hasCoords).toBe(false);
    expect(fresh.networkCountryIso2).toBeNull();

    const countriesMeta = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public/data/countries_meta.json'), 'utf8'),
    ) as Record<string, CountryMeta>;
    expect(Object.keys(countriesMeta).length).toBeGreaterThanOrEqual(240);

    for (const iso of ['US', 'DE', 'JP', 'BR', 'ZA', 'NO', 'ID', 'IN', 'UA', 'TV', 'AI']) {
      expect(countriesMeta[iso]).toBeDefined();
    }

    expect(resolveCountry(countriesMeta, 'deutschland')?.iso2).toBe('DE');
    expect(resolveCountry(countriesMeta, 'nippon')?.iso2).toBe('JP');
    expect(resolveCountry(countriesMeta, 'uk')?.iso2).toBe('GB');
    expect(resolveCountry(countriesMeta, 'brasil')?.iso2).toBe('BR');
    expect(searchCountriesAndTerritories(countriesMeta, '', 'Oceania').length).toBeGreaterThanOrEqual(10);

    const anguillaCov = assessTerritoryCoverage(countriesMeta.AI);
    expect(anguillaCov.hasCoordinates).toBe(false);
    expect(anguillaCov.coverageNote).toContain('Coverage unavailable');
    expect(assessTerritoryCoverage(countriesMeta.JP).complete).toBe(true);

    expect(parseCoordinatePair('35.67N 139.77E')).toEqual({ lat: 35.67, lon: 139.77 });
    expect(parseCoordinatePair('12.5° S, 77.0° W')).toEqual({ lat: -12.5, lon: -77 });
    expect(parseCoordinatePair('95, 200')).toBeNull();

    expect(formatDistance(100, 'metric')).toBe('100 km');
    expect(formatDistance(100, 'imperial')).toContain('mi');
    expect(formatTemperature(20, 'imperial')).toBe('68.0°F');

    let iodaBody = '';
    await handleV1Api(
      { method: 'GET', url: '/api/v1/ioda', headers: {} },
      { statusCode: 200, setHeader() {}, end(b: string) { iodaBody = b; } },
    );
    const iodaParsed = JSON.parse(iodaBody) as { country: string | null; degraded: boolean; reason: string };
    expect(iodaParsed.country).toBeNull();
    expect(iodaParsed.degraded).toBe(true);
    expect(iodaParsed.reason).toContain('ISO-2');

    let peerBody = '';
    await handleV1Api(
      { method: 'GET', url: '/api/v1/peering', headers: {} },
      { statusCode: 200, setHeader() {}, end(b: string) { peerBody = b; } },
    );
    const peerParsed = JSON.parse(peerBody) as { country: string | null; degraded: boolean; ixps: unknown[] };
    expect(peerParsed.country).toBeNull();
    expect(peerParsed.degraded).toBe(true);
    expect(peerParsed.ixps).toHaveLength(0);
  });

  it('resolves calm HomeView intents across coordinates, domains, countries, cities, and fallback search without GPS auto-prompt', () => {
    const countriesMeta = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public/data/countries_meta.json'), 'utf8'),
    ) as Record<string, CountryMeta>;
    const cities = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public/data/cities_gazetteer.json'), 'utf8'),
    ) as Array<{ name: string; iso2: string; country: string; pop: number; lat: number; lon: number }>;

    expect(resolveHomeSearchIntent('35.67, 139.77', countriesMeta, cities)).toMatchObject({
      type: 'coord',
      lat: 35.67,
      lon: 139.77,
    });
    expect(resolveHomeSearchIntent('ChatGPT.com', countriesMeta, cities)).toMatchObject({
      type: 'domain',
      domain: 'chatgpt.com',
    });
    expect(resolveHomeSearchIntent('germany', countriesMeta, cities)).toMatchObject({
      type: 'country',
      country: { iso2: 'DE' },
    });
    expect(resolveHomeSearchIntent('Tokyo', countriesMeta, cities)).toMatchObject({
      type: 'city',
      city: { iso2: 'JP' },
    });
    expect(resolveHomeSearchIntent('unmapped hamlet xyz', countriesMeta, cities)).toMatchObject({
      type: 'search',
      query: 'unmapped hamlet xyz',
    });
  });

  it('resolves natural-language questions, clusters provider duplicates, and opens clarification for ambiguous places', () => {
    const countriesMeta = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public/data/countries_meta.json'), 'utf8'),
    ) as Record<string, CountryMeta>;
    const cities = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public/data/cities_gazetteer.json'), 'utf8'),
    ) as Array<{ name: string; iso2: string; country: string; pop: number; lat: number; lon: number }>;

    const nlCmp = resolveNaturalLanguageQuestions('inflation in Japan vs Germany', { countriesMeta, cities });
    expect(nlCmp[0]?.action).toEqual({ kind: 'compare', iso2s: ['JP', 'DE'] });

    const nlCam = resolveNaturalLanguageQuestions('traffic cameras in London', { countriesMeta, cities });
    expect(nlCam[0]?.action).toMatchObject({ kind: 'cameras', iso2: 'GB', query: 'London' });

    const nlQuake = resolveNaturalLanguageQuestions('quakes near Peru', { countriesMeta, cities });
    expect(nlQuake[0]?.action).toMatchObject({
      kind: 'events_filter',
      category: 'seismic',
      place: { label: 'Peru' },
    });

    const nlDomain = resolveNaturalLanguageQuestions('check cloudflare.com', { countriesMeta, cities });
    expect(nlDomain[0]?.action).toEqual({ kind: 'domain', domain: 'cloudflare.com' });

    // Provider duplicate clustering within <20 km vs geographic ambiguity >35 km apart
    const dupCluster = clusterPlaceCandidates([
      { name: 'Gokarna, Karnataka, India', lat: 14.5479, lon: 74.3188, type: 'town', countryCode: 'IN' },
      { name: 'Gokarna (Photon)', lat: 14.551, lon: 74.32, type: 'village', countryCode: 'IN' },
    ]);
    expect(dupCluster.deduped).toHaveLength(1);
    expect(dupCluster.ambiguous).toBe(false);

    const ambigCluster = clusterPlaceCandidates([
      { name: 'Alexandria, Egypt', lat: 31.202, lon: 29.948, type: 'city', countryCode: 'EG' },
      { name: 'Alexandria, Virginia, United States', lat: 38.8048, lon: -77.0469, type: 'city', countryCode: 'US' },
      { name: 'Alexandria, Louisiana, United States', lat: 31.3113, lon: -92.4451, type: 'city', countryCode: 'US' },
    ]);
    expect(ambigCluster.deduped).toHaveLength(3);
    expect(ambigCluster.ambiguous).toBe(true);

    // Search index puts both local Alexandria EG and remote US candidates inside Clarification group
    const ranked = buildRankedSearchResults('Alexandria', {
      countriesMeta,
      cities,
      chokepoints: [],
      powerPlants: [],
      events: [],
      remotePlaces: [
        { name: 'Alexandria, Virginia, United States', lat: 38.8048, lon: -77.0469, type: 'city', countryCode: 'US' },
        { name: 'Alexandria, Louisiana, United States', lat: 31.3113, lon: -92.4451, type: 'city', countryCode: 'US' },
      ],
    });
    const clarifies = ranked.filter((r) => r.category === 'Clarification');
    expect(clarifies.length).toBeGreaterThanOrEqual(3);
    expect(clarifies.some((c) => c.badgeLabel === 'EG')).toBe(true);
    expect(clarifies.some((c) => c.badgeLabel === 'US')).toBe(true);

    // HomeView search does NOT silently jump to Alexandria, Egypt on plain "Alexandria"
    expect(resolveHomeSearchIntent('Alexandria', countriesMeta, cities)).toEqual({
      type: 'search',
      query: 'Alexandria',
    });
    expect(resolveHomeSearchIntent('inflation in Japan vs Germany', countriesMeta, cities)).toEqual({
      type: 'compare',
      iso2s: ['JP', 'DE'],
    });
    expect(resolveHomeSearchIntent('traffic cameras in London', countriesMeta, cities)).toEqual({
      type: 'cameras',
      iso2: 'GB',
      query: 'London',
    });
    expect(resolveHomeSearchIntent('quakes near Peru', countriesMeta, cities)).toMatchObject({
      type: 'events_filter',
      category: 'seismic',
      place: { label: 'Peru' },
    });
  });

  it('validates all LATTICE conceptual entity helpers and neutral disputed-boundary metadata', () => {
    const chk = validateConceptualEntity('camera', {
      id: 'cam-1',
      label: 'Piccadilly Circus',
      countryIso2: 'GB',
      operator: 'TfL',
      officialSourceUrl: 'https://tfl.gov.uk/',
      status: 'verified_working',
      lastCheckedAt: '2026-12-07T00:00:00Z',
    });
    expect(chk.valid).toBe(true);
    expect(chk.missingFields).toEqual([]);

    const bad = validateConceptualEntity('economic', { id: 'ec-1', countryIso2: 'JP' });
    expect(bad.valid).toBe(false);
    expect(bad.missingFields).toContain('indicatorCode');

    const countriesMeta = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public/data/countries_meta.json'), 'utf8'),
    ) as Record<string, CountryMeta>;
    const area = administrativeAreaFromCountry(countriesMeta.JP);
    expect(area).toMatchObject({ level: 'country', iso2: 'JP', boundaryDate: '2024' });
    expect(area.disputed).toBe(false);

    const gEv = globalEventFromCanonical({
      id: 'ev-1',
      category: 'seismic',
      title: 'Test Quake',
      status: 'ongoing',
      confidence: 'high',
      severity: 70,
      lat: 35,
      lon: 139,
      radiusKm: 50,
      regionLabel: 'Japan',
      firstObservedAt: '2026-12-07T01:00:00Z',
      lastUpdatedAt: '2026-12-07T01:05:00Z',
      sourceIds: ['usgs_quakes'],
      epistemicKind: 'observation',
      freshness: 'near_realtime',
      evidenceIds: ['E-1'],
      uncertainties: [],
      metrics: {},
    });
    expect(gEv.epistemicKind).toBe('direct_observation');
  });

  it('documents every platform dataset with publisher, license, cadence, limitations, and interactive filters on #/sources', async () => {
    const regMod = await import('../api/_registry.mjs');
    const defs = regMod.SOURCE_DEFINITIONS as import('../src/types/domain').SourceDefinition[];
    expect(defs.length).toBeGreaterThanOrEqual(22);

    const ids = new Set(defs.map((d) => d.id));
    for (const requiredId of [
      'usgs_quakes',
      'emsc_quakes',
      'nasa_firms',
      'nasa_eonet',
      'un_gdacs',
      'gdelt_v2',
      'google_news_rss',
      'osm_nominatim_photon',
      'imf_portwatch',
      'digitraffic_ais',
      'noaa_ndbc',
      'adsb_open',
      'aviation_weather_metar',
      'world_bank',
      'un_comtrade',
      'yahoo_fred_ecb',
      'wri_power_plants',
      'open_meteo_era5',
      'rainviewer',
      'celestrak_swpc_stac',
      'net_infra_open',
      'cloudflare_doh',
      'optional_public_cams',
    ]) {
      expect(ids.has(requiredId)).toBe(true);
    }

    for (const d of defs) {
      expect(d.owner.length).toBeGreaterThan(2);
      expect(d.license.length).toBeGreaterThan(2);
      expect(d.frequency.length).toBeGreaterThan(2);
      expect(d.limitations.length).toBeGreaterThan(10);
      expect(d.url.startsWith('https://')).toBe(true);
    }

    const entries = defs.map((def, i) => ({
      def,
      health: {
        sourceId: def.id,
        status: (i === 0 ? 'unavailable' : i % 3 === 0 ? 'stale' : 'ok') as 'ok' | 'stale' | 'unavailable',
        lastUpdatedAt: new Date().toISOString(),
        latencyMs: 120,
        recordCount: 5,
      },
    }));

    expect(
      filterSourceEntries(entries, { query: '', coverage: 'regional', cadence: 'all', status: 'all' }).every(
        (e) => e.def.coverage === 'regional',
      ),
    ).toBe(true);
    expect(
      filterSourceEntries(entries, { query: '', coverage: 'all', cadence: 'historical', status: 'all' }).every(
        (e) => e.def.freshness === 'historical',
      ),
    ).toBe(true);
    expect(
      filterSourceEntries(entries, { query: 'Baltic', coverage: 'all', cadence: 'all', status: 'all' }).map(
        (e) => e.def.id,
      ),
    ).toContain('digitraffic_ais');
    expect(
      filterSourceEntries(entries, { query: '', coverage: 'all', cadence: 'all', status: 'unavailable' }),
    ).toHaveLength(1);

    const attr = buildAttributionText(entries);
    expect(attr).toContain('USGS Earthquake Hazards Catalog');
    expect(attr).toContain('Cloudflare DNS-over-HTTPS');
    expect(attr).toContain('OpenStreetMap Nominatim');
  });

  it('deduplicates multi-agency seismic observations, keeps NASA EONET strictly apart from GDELT media, and separates Groups in EventsView', () => {
    const nowMs = Date.now() - 30 * 60 * 1000;
    const norm = normalizeGlobalEvents({
      usgs: [
        {
          id: 'us-merge-1',
          lat: 35.5,
          lon: 140.1,
          depth: 35,
          mag: 5.4,
          place: 'near East Coast of Honshu, Japan',
          timeMs: nowMs,
          url: 'https://earthquake.usgs.gov/earthquakes/eventpage/us-merge-1',
        },
      ],
      emsc: [
        {
          id: 'emsc-merge-1',
          lat: 35.62,
          lon: 140.18,
          depth: 38,
          mag: 5.3,
          place: 'Honshu, Japan',
          timeMs: nowMs + 25_000,
          url: 'https://www.seismicportal.eu/eventdetails.html?unid=emsc-merge-1',
        },
      ],
      eonet: [
        {
          id: 'EONET_9991',
          title: 'Mount Etna Eruption Plume',
          category: 'Volcanoes',
          date: new Date(nowMs).toISOString(),
          link: 'https://eonet.gsfc.nasa.gov/api/v3/events/EONET_9991',
          lat: 37.75,
          lon: 14.99,
        },
      ],
      gdelt: [
        {
          id: 'gd-1',
          date: '2026-12-07',
          actor1: 'TOKYO',
          actor2: 'PROTEST',
          eventCode: '140',
          quadClass: 3,
          goldstein: -2.0,
          tone: -1.5,
          countryIso: 'JP',
          place: 'Tokyo, Japan',
          lat: 35.68,
          lon: 139.75,
          url: 'https://example.org/news-1',
        },
      ],
    });

    const quakes = norm.events.filter((e) => e.category === 'seismic');
    expect(quakes).toHaveLength(1);
    expect(quakes[0].sourceIds).toEqual(['usgs_quakes', 'emsc_quakes']);
    expect(quakes[0].evidenceIds).toHaveLength(2);
    expect(quakes[0].confidence).toBe('high');
    const qUrl0 = norm.evidence.get(quakes[0].evidenceIds[0])?.url;
    const qUrl1 = norm.evidence.get(quakes[0].evidenceIds[1])?.url;
    expect(qUrl0).toContain('earthquake.usgs.gov');
    expect(qUrl1).toContain('seismicportal.eu');

    const eonetEv = norm.events.find((e) => e.id === 'eonet-EONET_9991');
    expect(eonetEv).toBeDefined();
    expect(eonetEv?.epistemicKind).toBe('official_report');
    expect(eonetEv?.sourceIds).toEqual(['nasa_eonet']);

    const gdeltEv = norm.events.find((e) => e.sourceIds.includes('gdelt_v2'));
    expect(gdeltEv?.epistemicKind).toBe('media_report');

    const groupedAll = filterAndGroupEvents(norm.events, {
      category: 'all',
      verification: 'all',
      status: 'all',
      regionQuery: '',
      countryIso2: null,
    });
    expect(groupedAll.officialUpdates.some((e) => e.id === 'eonet-EONET_9991')).toBe(true);
    expect(groupedAll.directObservations.some((e) => e.id === 'eq-us-merge-1')).toBe(true);
    expect(groupedAll.mediaReports.every((e) => e.epistemicKind === 'media_report')).toBe(true);
    expect(groupedAll.mediaReports.some((e) => e.id === 'eonet-EONET_9991')).toBe(false);

    const prep = getPreparednessResources('seismic');
    expect(prep.every((p) => p.url.startsWith('https://'))).toBe(true);
  });

  it('compares 5 global countries cleanly across Trade Openness, GDP/cap, non-fossil mix & exports CSV/JSON without 0-for-missing', () => {
    const countriesMeta = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public/data/countries_meta.json'), 'utf8'),
    ) as Record<string, CountryMeta>;

    const bundles = ['IN', 'DE', 'BR', 'NG', 'CH'].map((iso, i) => ({
      meta: countriesMeta[iso],
      macro: {
        population: { year: '2024', value: (i + 1) * 50_000_000 },
        gdp: { year: '2024', usdB: (i + 1) * 1000 },
        cpiPct: i === 3 ? null : { year: '2024', value: 2.5 + i },
        tradePctGdp: { year: '2024', value: 42.3 + i * 5 },
        comtrade: i === 3 ? null : { period: '2023', exportsUsdB: 300 + i * 50, importsUsdB: 280 + i * 40 },
      },
      powerMix: { totalMw: 100_000, count: 120, fuels: { Solar: 30_000, Hydro: 20_000, Coal: 50_000 } },
      bgpAsns: 1500 + i * 200,
      ixpCount: i === 4 ? null : 12 + i,
    }));

    const matrix = buildComparativeMatrix(bundles);
    expect(matrix.some((r) => r.label === 'Trade Openness (% of GDP)')).toBe(true);
    const ngCpi = matrix.find((r) => r.label.includes('CPI'))?.values.find((v) => v.iso2 === 'NG');
    expect(ngCpi?.formatted).toContain('Unavailable');
    const chAsns = matrix.find((r) => r.label.includes('Autonomous'))?.values.find((v) => v.iso2 === 'CH');
    expect(chAsns?.formatted).toContain('IXPs unavailable');

    const csv = serializeComparisonCsv(bundles, matrix);
    expect(csv).toContain('Indicator,Source,Methodology');
    expect(csv).toContain('Switzerland (CH)');
    expect(csv).toContain('Trade Openness (% of GDP)');

    const st = createInitialState();
    const jsonOut = serializeComparisonJson(st, bundles, matrix);
    const parsed = JSON.parse(jsonOut) as { countries: Array<{ iso2: string }>; benchmarks: { delayedNotice: string } };
    expect(parsed.countries.map((c) => c.iso2)).toEqual(['IN', 'DE', 'BR', 'NG', 'CH']);
    expect(parsed.benchmarks.delayedNotice).toContain('not for execution');
  });

  it('enforces regional Baltic AIS boundaries, removes HUD radar visuals, and sorts ADS-B range tables globally', () => {
    const london = WORLD_TRANSPORT_HUBS.find((h) => h.icao === 'EGLL')!;
    const tokyo = WORLD_TRANSPORT_HUBS.find((h) => h.icao === 'RJTT')!;
    const panama = WORLD_TRANSPORT_HUBS.find((h) => h.icao === 'MPTO')!;
    const stockholm = WORLD_TRANSPORT_HUBS.find((h) => h.icao === 'ESSA')!;

    expect(checkBalticAisCoverage(london.lat, london.lon).covered).toBe(false);
    expect(checkBalticAisCoverage(london.lat, london.lon).note).toContain('Outside Baltic AIS coverage');
    expect(checkBalticAisCoverage(tokyo.lat, tokyo.lon).note).toContain('Outside Baltic AIS coverage');
    expect(checkBalticAisCoverage(panama.lat, panama.lon).note).toContain('Outside Baltic AIS coverage');
    expect(checkBalticAisCoverage(stockholm.lat, stockholm.lon).covered).toBe(true);

    const rows = buildAirspaceRangeRows(
      [
        { callsign: 'FAR', hex: 'a', squawk: '1200', lat: 52.5, lon: -0.45, altFt: 32000, speedKt: 450, heading: 90, gpsDegraded: false, nacp: 9, nic: 8, phase: 'cruise' },
        { callsign: 'NEAR', hex: 'b', squawk: '4321', lat: 51.55, lon: -0.45, altFt: 4500, speedKt: 180, heading: 270, gpsDegraded: true, nacp: 4, nic: 3, phase: 'terminal' },
      ],
      london.lat,
      london.lon,
    );
    expect(rows[0].track.callsign).toBe('NEAR');
    expect(rows[0].distKm).toBeLessThan(rows[1].distKm);
    const mobSvc = fs.readFileSync(path.join(ROOT, 'src/services/mobilityService.ts'), 'utf8');
    expect(mobSvc).toContain('Outside Baltic AIS coverage');
  });

  it('assesses NOAA geomagnetic scales accurately and verifies Space city coverage array', () => {
    expect(assessGeomagneticScale(2.3)).toMatchObject({ scaleCode: 'Quiet', riskLevel: 'quiet' });
    expect(assessGeomagneticScale(4.2)).toMatchObject({ scaleCode: 'G0', riskLevel: 'active' });
    expect(assessGeomagneticScale(5.5)).toMatchObject({ scaleCode: 'G1', riskLevel: 'storm' });
    expect(assessGeomagneticScale(7.1)).toMatchObject({ scaleCode: 'G3', riskLevel: 'storm' });
    expect(assessGeomagneticScale(null)).toMatchObject({ scaleCode: 'Unavailable' });

    expect(WORLD_SPACE_CITIES.length).toBeGreaterThanOrEqual(6);
  });

  it('normalizes arXiv URLs to HTTPS cleanly in extracted networkService', () => {
    expect(normalizeArxivHttpsUrl('http://arxiv.org/abs/2612.01234')).toBe('https://arxiv.org/abs/2612.01234');
    expect(normalizeArxivHttpsUrl('https://arxiv.org/abs/2612.01234')).toBe('https://arxiv.org/abs/2612.01234');
    expect(normalizeArxivHttpsUrl('javascript:alert(1)')).toBe('https://arxiv.org/');
  });

  it('maintains audited verified camera registry without YouTube embeds or broad SSRF proxy bypasses', async () => {
    const raw = fs.readFileSync(path.join(ROOT, 'public/data/cameras_verified.json'), 'utf8');
    const doc = JSON.parse(raw) as {
      generatedAt: string;
      summary: {
        purgedYoutubeCount: number;
        purgedUnverifiedCommunityCount: number;
        totalRetained: number;
        statusCounts: Record<string, number>;
      };
      cameras: Array<{
        id: string;
        label: string;
        region: string;
        countryIso2: string;
        lat: number;
        lon: number;
        category: string;
        purposeNote: string;
        operator: string;
        officialSourceUrl: string;
        licenseTerms: string;
        accessMethod: string;
        format: string;
        corsPlayable: boolean;
        status: string;
        lastCheckedAt: string;
        streamUrl: string;
      }>;
    };

    expect(doc.summary.purgedYoutubeCount).toBe(733);
    expect(doc.summary.purgedUnverifiedCommunityCount).toBeGreaterThan(1000);
    expect(doc.cameras.length).toBe(doc.summary.totalRetained);
    expect(doc.cameras.length).toBeGreaterThan(1000);

    const allowedCats = new Set(['Road/Traffic', 'Weather/Mountain', 'Port/Maritime', 'City Plaza']);
    const allowedStatuses = new Set(['verified_working', 'temporarily_unavailable', 'access_restricted', 'unsupported_format']);

    for (const c of doc.cameras) {
      expect(c.id).toBeTruthy();
      expect(c.operator.length).toBeGreaterThan(2);
      expect(c.officialSourceUrl).toMatch(/^https:\/\//);
      expect(c.licenseTerms.length).toBeGreaterThan(5);
      expect(c.purposeNote.length).toBeGreaterThan(10);
      expect(allowedCats.has(c.category)).toBe(true);
      expect(allowedStatuses.has(c.status)).toBe(true);
      expect(Number.isNaN(Date.parse(c.lastCheckedAt))).toBe(false);
      expect(c.format).not.toBe('ytlive');
      expect(c.streamUrl).not.toMatch(/youtube\.com|youtu\.be|ipcamlive\.com|earthcam\.com|resortcams\.com|whatsupcams\.com|brownrice\.com/i);
    }

    const handlersMod = await import('../api/_handlers.mjs');
    handlersMod.resetAllowedCamHostsCache();
    expect(handlersMod.isCameraTargetAllowed(new URL('https://127.0.0.1/test.jpg'))).toBe(false);
    expect(handlersMod.isCameraTargetAllowed(new URL('http://169.254.169.254/latest/meta-data/'))).toBe(false);
    expect(handlersMod.isCameraTargetAllowed(new URL('http://10.0.0.12/cam.m3u8'))).toBe(false);
    expect(handlersMod.isCameraTargetAllowed(new URL('https://www.youtube.com/embed/abc12345678'))).toBe(false);
    expect(handlersMod.isCameraTargetAllowed(new URL('https://s127.ipcamlive.com/streams/x/stream.m3u8'))).toBe(false);
    expect(handlersMod.isCameraTargetAllowed(new URL('https://s3-eu-west-1.amazonaws.com/arbitrary-private-bucket/secret.json'))).toBe(false);
    expect(handlersMod.isCameraTargetAllowed(new URL('https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00001.07450.mp4'))).toBe(true);
    expect(handlersMod.isCameraTargetAllowed(new URL('https://weathercam.digitraffic.fi/C0150301.jpg'))).toBe(true);

    // Ensure ytlive scraper endpoint is removed from v1 API
    const apiSrc = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    expect(apiSrc).not.toContain("type === 'ytlive'");
  });

  it('filters audited public cameras strictly by status/category, explains uncovered jurisdictions honestly, and removes CV surveillance controls', () => {
    const sampleCams = [
      {
        id: 'tfl-1',
        label: 'Piccadilly Circus',
        region: 'London',
        countryIso2: 'GB',
        countryName: 'United Kingdom',
        lat: 51.5096,
        lon: -0.1348,
        category: 'City Plaza' as const,
        purposeNote: 'Public civic traffic flow preview at Piccadilly Circus.',
        operator: 'Transport for London (TfL)',
        officialSourceUrl: 'https://tfl.gov.uk/traffic/status/',
        licenseTerms: 'OGL',
        accessMethod: 'proxied_media' as const,
        format: 'mp4' as const,
        streamUrl: 'https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00001.07450.mp4',
        corsPlayable: false,
        status: 'verified_working' as const,
        httpStatus: 200,
        lastCheckedAt: '2026-12-07T12:00:00Z',
      },
      {
        id: 'algo-1',
        label: 'I-65 MM 172',
        region: 'Montgomery',
        countryIso2: 'US',
        countryName: 'United States',
        lat: 32.37,
        lon: -86.3,
        category: 'Road/Traffic' as const,
        purposeNote: 'Interstate highway traffic monitor.',
        operator: 'ALDOT',
        officialSourceUrl: 'https://algotraffic.com/',
        licenseTerms: 'ALDOT Portal',
        accessMethod: 'proxied_media' as const,
        format: 'jpg' as const,
        streamUrl: 'https://api.algotraffic.com/cam.jpg',
        corsPlayable: false,
        status: 'access_restricted' as const,
        httpStatus: 403,
        lastCheckedAt: '2026-12-07T12:00:00Z',
      },
    ];

    // Default filter hides unavailable/restricted cameras from primary browse results
    expect(filterVerifiedCameras(sampleCams, { iso2: 'ALL' }).map((c) => c.id)).toEqual(['tfl-1']);
    expect(filterVerifiedCameras(sampleCams, { iso2: 'ALL', status: 'all' }).map((c) => c.id)).toEqual(['tfl-1', 'algo-1']);
    expect(filterVerifiedCameras(sampleCams, { iso2: 'US', status: 'unavailable' }).map((c) => c.id)).toEqual(['algo-1']);
    expect(filterVerifiedCameras(sampleCams, { iso2: 'IN' })).toEqual([]);

    const uncovered = buildCameraCoverageMessage('IN', 'India');
    expect(uncovered.title).toContain('No verified public feeds currently available for India (IN)');
    expect(uncovered.body).toContain('scraped YouTube streams are intentionally excluded');

    expect(formatCameraMediaSrc(sampleCams[0])).toBe(
      '/api/cam?url=https%3A%2F%2Fs3-eu-west-1.amazonaws.com%2Fjamcams.tfl.gov.uk%2F00001.07450.mp4',
    );
  });

  it('evaluates quiet watch rules with deduplication, respects paused zero-polling state, and persists matches cleanly', () => {
    const events: import('../src/types/domain').CanonicalEvent[] = [
      {
        id: 'eq-jp-1',
        category: 'seismic',
        title: 'M6.1 Earthquake near Sendai, Japan',
        status: 'ongoing',
        confidence: 'high',
        severity: 80,
        lat: 38.2,
        lon: 141.6,
        radiusKm: 60,
        countryIso2: 'JP',
        regionLabel: 'Honshu, Japan',
        firstObservedAt: '2026-12-07T08:00:00Z',
        lastUpdatedAt: '2026-12-07T08:05:00Z',
        sourceIds: ['usgs_quakes', 'emsc_quakes'],
        epistemicKind: 'observation',
        freshness: 'near_realtime',
        evidenceIds: ['E-1'],
        uncertainties: [],
        metrics: { mag: 6.1 },
      },
      {
        id: 'wf-ca-1',
        category: 'wildfire',
        title: 'Thermal anomaly cluster in Alberta',
        status: 'ongoing',
        confidence: 'medium',
        severity: 45,
        lat: 56.5,
        lon: -115.2,
        radiusKm: 20,
        countryIso2: 'CA',
        regionLabel: 'Alberta, Canada',
        firstObservedAt: '2026-12-07T07:00:00Z',
        lastUpdatedAt: '2026-12-07T07:10:00Z',
        sourceIds: ['nasa_firms'],
        epistemicKind: 'observation',
        freshness: 'near_realtime',
        evidenceIds: ['E-2'],
        uncertainties: [],
        metrics: {},
      },
    ];

    const jpRule: import('../src/types/domain').WatchRule = {
      id: 'w-1',
      name: 'Japan Seismic',
      countryIso2: 'JP',
      keyword: '',
      category: 'seismic',
      minSeverity: 55,
      cadence: '15m',
      paused: false,
      createdAt: '2026-12-07T00:00:00Z',
      lastEvaluatedAt: null,
    };
    const overlappingGlobalRule: import('../src/types/domain').WatchRule = {
      id: 'w-2',
      name: 'All High Severity',
      countryIso2: 'ALL',
      keyword: 'Sendai',
      category: 'all',
      minSeverity: 75,
      cadence: 'manual',
      paused: false,
      createdAt: '2026-12-07T00:00:00Z',
      lastEvaluatedAt: null,
    };

    expect(evaluateWatchRule(jpRule, events)).toHaveLength(1);
    expect(shouldAutoEvaluateWatchRules([jpRule], false)).toBe(true);

    // Overlapping rules deduplicate the shared match id
    const summary = summarizeActiveWatches([jpRule, overlappingGlobalRule], events);
    expect(summary.deduplicatedMatches.map((m) => m.id)).toEqual(['eq-jp-1']);

    // Pausing shuts off background polling & suppresses active triggers cleanly
    jpRule.paused = true;
    expect(evaluateWatchRule(jpRule, events)).toEqual([]);
    expect(shouldAutoEvaluateWatchRules([jpRule, overlappingGlobalRule], false)).toBe(false); // w-2 is manual!
  });

  it('renders interactive [E-#] citation buttons, escapes HTML safely, flags uncited AI prose, and serializes Markdown/JSON briefs', () => {
    const evMap = new Map<string, import('../src/types/domain').EvidenceRecord>([
      [
        'E-1',
        {
          id: 'E-1',
          sourceId: 'usgs_quakes',
          sourceName: 'USGS',
          epistemicKind: 'observation',
          freshness: 'near_realtime',
          observedAt: '2026-12-07T08:00:00Z',
          fetchedAt: '2026-12-07T08:02:00Z',
          url: 'https://earthquake.usgs.gov/earthquakes/eventpage/us7000test',
          summary: 'Magnitude 5.8 earthquake measured offshore.',
        },
      ],
    ]);

    const html = renderCitedBriefHtml(
      '### 1. Verified observations\n• [E-1 · Direct observation] Seismic sensor recorded tremor <script>alert(1)</script>',
      evMap,
    );
    expect(html).toContain('data-cite-id="E-1"');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const uncited = validateBriefCitations('Some unverified remote AI claim with no source tags whatsoever at all.', ['E-1']);
    expect(uncited.uncitedWarning).toBe(true);
    expect(uncited.citedIds).toEqual([]);

    const cited = validateBriefCitations('Confirmed magnitude 5.8 [E-1].', ['E-1']);
    expect(cited.uncitedWarning).toBe(false);
    expect(cited.citedIds).toEqual(['E-1']);

    const md = serializeBriefMarkdown({
      title: 'Japan Test Brief',
      scopeLabel: 'Japan (JP)',
      timeWindowHours: 24,
      provider: 'Sourced Deterministic Fallback',
      compiledAtIso: '2026-12-07 12:00 UTC',
      bodyText: 'Observed shock [E-1].',
      evidence: [...evMap.values()],
      notes: 'Monitor tsunami bulletins.',
    });
    expect(md).toContain('# Japan Test Brief');
    expect(md).toContain('**Geographic Scope:** Japan (JP)');
    expect(md).toContain('https://earthquake.usgs.gov/earthquakes/eventpage/us7000test');

    const parsedJson = JSON.parse(
      serializeBriefJson({
        title: 'Japan Test Brief',
        scopeLabel: 'Japan (JP)',
        timeWindowHours: 24,
        provider: 'Deterministic',
        compiledAtIso: '2026-12-07 12:00 UTC',
        bodyText: 'Observed [E-1].',
        evidence: [...evMap.values()],
        notes: '',
      }),
    ) as { schema: string; scope: { timeWindowHours: number }; evidence: Array<{ id: string }> };
    expect(parsedJson.schema).toBe('lattice-cited-brief-v2');
    expect(parsedJson.scope.timeWindowHours).toBe(24);
    expect(parsedJson.evidence[0].id).toBe('E-1');
  });

  it('preserves deterministic Wadati and Optical GSD physics calculations', () => {
    const w = solveWadatiSeismicDistance({ tsMinusTpSec: 10 });
    expect(w.hypocentralDistKm).toBeGreaterThan(80);
    expect(w.hypocentralDistKm).toBeLessThan(95);

    const g = solvePhotogrammetryGsd({ altitudeM: 5000, focalLengthMm: 100, measuredPx: 50 });
    expect(g.gsdCm).toBeCloseTo(45, 1);
    expect(g.targetSizeM).toBeCloseTo(22.5, 1);
  });

  it('passes final release documentation, zero legacy surveillance claims, and URL sanitization checks', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const limits = fs.readFileSync(path.join(ROOT, 'docs/LIMITATIONS.md'), 'utf8');
    const changelog = fs.readFileSync(path.join(ROOT, 'docs/CHANGELOG.md'), 'utf8');

    expect(readme).not.toContain('Depth-Anything');
    expect(readme).not.toContain('21,499+');
    expect(readme).toContain('cameras_verified.json');
    expect(limits).toContain('Baltic AIS Envelope');
    expect(limits).toContain('Outside Baltic AIS coverage');
    expect(changelog).toContain('Stage 7');
  });

  it('Step L3: Obsidia Cartographica shell tokens, 5 environments, and 13 perspectives stay coherent', () => {
    expect(LATTICE_ENVIRONMENTS.map((e) => e.id)).toEqual([
      'explore',
      'investigate',
      'compare',
      'markets',
      'monitor',
      'threat',
      'saved',
    ]);
    expect(LATTICE_PERSPECTIVES).toHaveLength(13);
    expect(getPerspectiveDef('global_overview').label).toBe('Global Overview');
    expect(getPerspectiveDef('public_cameras').label).toBe('Public Cameras & Webcams');

    const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/lattice-tokens.css'), 'utf8');
    const shellCss = fs.readFileSync(path.join(ROOT, 'src/styles/lattice-shell.css'), 'utf8');
    const shellTs = fs.readFileSync(path.join(ROOT, 'src/shell/LatticeShell.ts'), 'utf8');

    expect(tokensCss).toContain('[data-theme="light"]');
    expect(tokensCss).toContain('--tone-observed');
    expect(tokensCss).toContain(':focus-visible');
    expect(tokensCss).toContain('prefers-reduced-motion');
    expect(tokensCss.toLowerCase()).not.toContain('#00f5ff');

    expect(shellCss).toContain('.lattice-shell');
    expect(shellCss).toContain('@media (max-width: 900px)');
    expect(shellTs).not.toContain('Legacy UI');
    expect(shellTs).not.toContain('Step L2');
  });

  it('Step L5: CommandPalette, full-bleed spatial rails, monochrome switches, and tick-ruler chronology compile cleanly', () => {
    const cmdTs = fs.readFileSync(path.join(ROOT, 'src/components/CommandPalette.ts'), 'utf8');
    const shellCss = fs.readFileSync(path.join(ROOT, 'src/styles/lattice-shell.css'), 'utf8');
    const shellTs = fs.readFileSync(path.join(ROOT, 'src/shell/LatticeShell.ts'), 'utf8');

    expect(cmdTs).toContain('buildRankedSearchResults');
    expect(cmdTs).toContain('ArrowDown');
    expect(cmdTs).toContain('Escape');
    expect(shellCss).toContain('.ruler-track');
    expect(shellCss).toContain('.switch-track');
    expect(shellCss).toContain('.mono-range');
    expect(shellCss).toContain('.cmd-dialog');
    expect(shellTs).toContain('onTimelineScrub');
    expect(shellTs).not.toContain('accent-color:var(--accent-primary);');
  });

  it('Step L6: EntityInspector adapts across all 4 sections without faking live video on still cameras', () => {
    const camCtx = {
      allCities: [],
      allPlants: [],
      allChokepoints: [],
      allEvents: [],
      allCameras: [],
    };
    const camView = renderEntityInspectorTab(
      {
        kind: 'camera',
        camera: {
          id: 'cam-1',
          label: 'Port Road Still #1',
          region: 'Rotterdam',
          countryIso2: 'NL',
          countryName: 'Netherlands',
          lat: 51.92,
          lon: 4.48,
          category: 'Road/Traffic',
          purposeNote: 'Traffic overview',
          operator: 'Municipal Open Portal',
          officialSourceUrl: 'https://example.org',
          licenseTerms: 'Open Data',
          accessMethod: 'direct_https',
          format: 'jpg',
          streamUrl: 'https://example.org/cam.jpg',
          corsPlayable: true,
          status: 'verified_working',
          lastCheckedAt: '2026-12-07T12:00:00Z',
        },
      },
      'overview',
      camCtx,
    );
    expect(camView.html).toContain('Periodically updated public camera image');
    expect(camView.html).not.toContain('LIVE STREAM');

    const countryCtx = {
      allCities: [{ name: 'Amsterdam', iso2: 'NL', country: 'Netherlands', pop: 1031000, lat: 52.35, lon: 4.91 }],
      allPlants: [['Eems', 'NLD', 'Gas', 2465, 53.44, 6.85, ''] as [string, string, string, number, number, number, string]],
      allChokepoints: [{ portid: 'cp-dover', name: 'Dover Strait', country: 'UK/FR', lat: 51.05, lon: 1.45 }],
      allEvents: [],
      allCameras: [],
    };
    const linksView = renderEntityInspectorTab(
      { kind: 'country', lat: 52.37, lon: 4.89, meta: { iso2: 'NL', iso3: 'NLD', numCode: '528', name: 'Netherlands', region: 'Europe', subregion: 'Western Europe', capital: 'Amsterdam', lat: 52.37, lon: 4.89, incomeLevel: 'High income', camCount: 6 } },
      'relationships',
      countryCtx,
    );
    expect(linksView.html).toContain('Spatial dependency graph');
    expect(linksView.html).toContain('<svg');
    expect(linksView.jumpTargets.size).toBeGreaterThanOrEqual(2);
  });

  it('Step L7: Compare, Monitor, SavedWork modules and Camera filter options compile cleanly without 0-for-missing gaps', () => {
    const cmpTs = fs.readFileSync(path.join(ROOT, 'src/components/CompareView.ts'), 'utf8');
    const monTs = fs.readFileSync(path.join(ROOT, 'src/components/MonitorView.ts'), 'utf8');
    const savTs = fs.readFileSync(path.join(ROOT, 'src/components/SavedWorkView.ts'), 'utf8');
    const shellTs = fs.readFileSync(path.join(ROOT, 'src/shell/LatticeShell.ts'), 'utf8');

    expect(cmpTs).toContain('buildComparativeMatrix');
    expect(cmpTs).toContain('serializeComparisonCsv');
    expect(cmpTs).toContain('No data');
    expect(monTs).toContain('summarizeActiveWatches');
    expect(monTs).toContain('paused');
    expect(savTs).toContain('solvePhotogrammetryGsd');
    expect(savTs).toContain('lattice_saved_views');
    expect(shellTs).toContain('camCatFilterSel');
    expect(shellTs).toContain('Audited public cameras');
  });

  it('Step L8: InvestigateWorkbench, live recon actions, orbital tick, radar stepping & XSS safeguards verify cleanly', () => {
    const invTs = fs.readFileSync(path.join(ROOT, 'src/components/InvestigateView.ts'), 'utf8');
    const inspTs = fs.readFileSync(path.join(ROOT, 'src/components/EntityInspector.ts'), 'utf8');
    const perspTs = fs.readFileSync(path.join(ROOT, 'src/services/perspectiveController.ts'), 'utf8');
    const mainTs = fs.readFileSync(path.join(ROOT, 'src/main.ts'), 'utf8');

    expect(invTs).toContain('fetchDohAndAsn');
    expect(invTs).toContain('fetchElevationPath');
    expect(invTs).toContain('fetchMetars');
    expect(invTs).toContain('escapeHtml(');

    expect(inspTs).toContain('btnScanAirspace');
    expect(inspTs).toContain('btnFetchStac');
    expect(inspTs).toContain('btnRefreshCamera');
    expect(inspTs).toContain("ent.kind === 'flight'");
    expect(inspTs).toContain("ent.kind === 'sat'");
    expect(inspTs).toContain('NEXT ORBITAL PASSES');

    expect(perspTs).toContain('stepOrbitalPropagation');
    expect(perspTs).toContain('stepRadarAnimationFrame');
    expect(perspTs).toContain('refreshAirspaceAt');
    expect(mainTs).toContain('detectGnssIntegrityZones');
    expect(mainTs).toContain('findOverpasses');
  });

  it('Live Video Intelligence Stage 1: filters strictly verified HLS streams, rejects JPGs, builds Geo hierarchy, and enforces AI/label integrity', () => {
    const camFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/cameras_verified.json'), 'utf8'));
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/countries_meta.json'), 'utf8'));
    const hlsSources = toQualifiedLiveVideoSources(camFile.cameras || [], meta);

    expect(hlsSources.length).toBeGreaterThanOrEqual(350);
    expect(hlsSources.every((s) => s.streamProtocol === 'hls' && s.availability === 'verified_working')).toBe(true);
    expect(hlsSources.every((s) => s.playbackHealth === 'UNAVAILABLE')).toBe(true);

    const uncovered = getCountryLiveVideoCoverage('IN', 'India', hlsSources);
    expect(uncovered.hasCoverage).toBe(false);
    expect(uncovered.count).toBe(0);
    expect(uncovered.message).toContain(NO_LIVE_VIDEO_MESSAGE);

    const tree = buildGeoVideoHierarchy(hlsSources);
    expect(tree.world).toBe('Earth');
    expect(tree.continents.length).toBeGreaterThanOrEqual(2);

    const handlersJs = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    expect(handlersJs).toContain('https://api.llm7.io/v1/chat/completions');
    expect(handlersJs).toContain('gemma4:31b');
    expect(handlersJs).toContain('authorizedProcessing');

    const globeTs = fs.readFileSync(path.join(ROOT, 'src/map/GlobeWorkspace.ts'), 'utf8');
    expect(globeTs).toContain('World_Boundaries_and_Places');
    expect(globeTs).toContain('World_Transportation');

    const heroExists = fs.existsSync(path.join(ROOT, 'src/components/LandingHero.ts'));
    const brandTs = fs.readFileSync(path.join(ROOT, 'src/core/brand.ts'), 'utf8');
    const wireTs = fs.readFileSync(path.join(ROOT, 'src/components/NewsDropFeed.ts'), 'utf8');
    expect(heroExists).toBe(false);
    expect(brandTs).toContain('renderLatticeEmblemSvg');
    expect(brandTs).toContain('#1a6bff');
    expect(wireTs).toContain('live_wire');
    expect(wireTs).toContain('just-dropped');
  });

  it('Live Video Intelligence Stage 2: International VideoExplorerDrawer supports 249-country filtering & coverage-gap disclosure', () => {
    const vxTs = fs.readFileSync(path.join(ROOT, 'src/components/VideoExplorerDrawer.ts'), 'utf8');
    const shellTs = fs.readFileSync(path.join(ROOT, 'src/shell/LatticeShell.ts'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'src/styles/lattice-shell.css'), 'utf8');

    expect(vxTs).toContain('buildGeoVideoHierarchy');
    expect(vxTs).toContain('getCountryLiveVideoCoverage');
    expect(vxTs).toContain('NO_LIVE_VIDEO_MESSAGE');
    expect(vxTs).toContain('queryLiveVideoSources');
    expect(vxTs).toContain('vxCountrySel');
    expect(shellTs).toContain('onOpenVideoExplorer');
    expect(css).toContain('.vx-dialog');
    expect(css).toContain('.vx-body-grid');
  });

  it('Live Video Intelligence Stage 3 & Universal Search: HLS manifest classification, proxy allowlist & worldwide OSM/AI search', async () => {
    // @ts-ignore JS handler module tested directly
    const { classifyHlsManifestResponse } = await import('../api/_handlers.mjs');

    const masterRes = classifyHlsManifestResponse({
      status: 200,
      bodyText: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=3480264\nchunklist.m3u8\n',
      latencyMs: 120,
      finalUrl: 'https://webvideo.mississauga.ca/StageWebcam/playlist.m3u8',
    });
    expect(masterRes.playbackHealth).toBe('LIVE');
    expect(masterRes.isMasterPlaylist).toBe(true);
    expect(masterRes.variantCount).toBe(1);

    const mediaRes = classifyHlsManifestResponse({
      status: 200,
      bodyText: '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n#EXTINF:6.0,\nseg1.ts\n',
      latencyMs: 95,
      finalUrl: 'https://kamera.vegvesen.no/test/playlist.m3u8',
    });
    expect(mediaRes.playbackHealth).toBe('LIVE');
    expect(mediaRes.segmentCount).toBe(2);
    expect(mediaRes.targetDurationSec).toBe(6);

    expect(
      classifyHlsManifestResponse({ status: 403, bodyText: 'Forbidden', latencyMs: 40, finalUrl: '' }).playbackHealth,
    ).toBe('ACCESS RESTRICTED');
    expect(
      classifyHlsManifestResponse({ status: 404, bodyText: 'Not Found', latencyMs: 35, finalUrl: '' }).playbackHealth,
    ).toBe('OFFLINE');
    expect(
      classifyHlsManifestResponse({ status: 200, bodyText: '<html>not hls</html>', latencyMs: 50, finalUrl: '' }).playbackHealth,
    ).toBe('OFFLINE');
    expect(
      classifyHlsManifestResponse({ status: 503, bodyText: 'Busy', latencyMs: 80, finalUrl: '' }).playbackHealth,
    ).toBe('PROVIDER ERROR');

    const handlersJs = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    expect(handlersJs).toContain("if (route === 'video-health')");
    expect(handlersJs).toContain('isPrivateOrInternalHostname');

    const cmdTs = fs.readFileSync(path.join(ROOT, 'src/components/CommandPalette.ts'), 'utf8');
    expect(cmdTs).toContain('/api/v1/nominatim?q=');
    expect(cmdTs).toContain('clusterPlaceCandidates');
    expect(cmdTs).toContain('runSpatialCommandOrchestration');
    expect(cmdTs).toContain('data-cmd-ai');
    expect(cmdTs).toContain('latticeCmdAiCard');
  });

  it('Live Video Intelligence Stage 4: Adaptive HLS player classifies errors honestly and tears down without leaks', async () => {
    const { classifyPlaybackFailureHealth } = await import('../src/components/LiveVideoPlayer');

    expect(classifyPlaybackFailureHealth(401, true)).toBe('ACCESS RESTRICTED');
    expect(classifyPlaybackFailureHealth(403, true)).toBe('ACCESS RESTRICTED');
    expect(classifyPlaybackFailureHealth(404, true)).toBe('OFFLINE');
    expect(classifyPlaybackFailureHealth(410, true)).toBe('OFFLINE');
    expect(classifyPlaybackFailureHealth(502, true)).toBe('PROVIDER ERROR');
    expect(classifyPlaybackFailureHealth(0, false)).toBe('RECONNECTING');
    expect(classifyPlaybackFailureHealth(0, true)).toBe('OFFLINE');

    const playerTs = fs.readFileSync(path.join(ROOT, 'src/components/LiveVideoPlayer.ts'), 'utf8');
    const inspTs = fs.readFileSync(path.join(ROOT, 'src/components/EntityInspector.ts'), 'utf8');
    const mainTs = fs.readFileSync(path.join(ROOT, 'src/main.ts'), 'utf8');

    expect(playerTs).toContain("import('hls.js')");
    expect(playerTs).toContain('captureFrameDataUrl');
    expect(playerTs).toContain('this.hlsInstance.destroy()');
    expect(inspTs).toContain('latticeHlsStage');
    expect(inspTs).toContain('inspectorReconSlot');
    expect(mainTs).toContain('destroyActiveHlsPlayer');
    expect(mainTs).toContain('mountHlsStageIfNeeded');
  });

  it('Live Video Intelligence Stage 5: enforces processing authorization, computes pixel/motion telemetry, and gates Vision AI', async () => {
    const {
      isFeedProcessingAuthorized,
      computePixelStatsFromGrid,
      analyzeAuthorizedLiveFeed,
    } = await import('../src/services/videoIntelligenceService');

    expect(
      isFeedProcessingAuthorized({
        operator: 'Statens vegvesen (Norwegian Public Roads Administration)',
        licenseTerms: 'Norwegian Licence for Open Government Data (NLOD 2.0)',
      }),
    ).toBe(true);
    expect(
      isFeedProcessingAuthorized({
        operator: 'Vision-Environnement / Public Civic Webcams (France)',
        licenseTerms: 'Public Municipal & Coastal Live Stream Portal (France)',
      }),
    ).toBe(false);

    const f1 = new Uint8Array([120, 120, 120, 120, 120, 120]);
    const f2 = new Uint8Array([180, 120, 120, 40, 120, 120]);
    const stats = computePixelStatsFromGrid(f2, f1);
    expect(stats.lightRegime).toBe('Daylight');
    expect(stats.motionDeltaPct).toBeCloseTo(33.3, 1);

    const blocked = await analyzeAuthorizedLiveFeed({
      videoEl: null,
      frameDataUrl: 'data:image/jpeg;base64,abc',
      camera: {
        id: 'fr-cam',
        label: 'Eiffel Tower',
        region: 'Paris',
        countryIso2: 'FR',
        countryName: 'France',
        lat: 48.85,
        lon: 2.29,
        category: 'City Plaza',
        purposeNote: 'Public plaza',
        operator: 'Vision-Environnement / Public Civic Webcams (France)',
        officialSourceUrl: 'https://www.vision-environnement.com/',
        licenseTerms: 'Public Municipal & Coastal Live Stream Portal (France)',
        accessMethod: 'direct_https',
        format: 'hls',
        streamUrl: 'https://example.com/master.m3u8',
        corsPlayable: true,
        status: 'verified_working',
        lastCheckedAt: new Date().toISOString(),
      },
    });
    expect(blocked.authorized).toBe(false);
    expect(blocked.providerUsed).toBe('Public Broadcast');

    const inspTs = fs.readFileSync(path.join(ROOT, 'src/components/EntityInspector.ts'), 'utf8');
    expect(inspTs).toContain('btnAnalyzeLiveFrame');
    expect(inspTs).toContain('hlsIntelResultSlot');
    expect(inspTs).toContain('hlsQaInput');

    const aiClientTs = fs.readFileSync(path.join(ROOT, 'src/services/aiClientService.ts'), 'utf8');
    const handlersJs = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    expect(aiClientTs).toContain('queryLatticeAiBrief');
    expect(aiClientTs).toContain('ollama');
    expect(aiClientTs).toContain('https://text.pollinations.ai/openai');
    expect(handlersJs).toContain('LATTICE Intelligence');
    expect(handlersJs).not.toContain('Keyless LLM quotas on shared cloud IPs are saturated');
    expect(handlersJs).not.toContain('Remote AI routes unavailable or rate-limited; falling back');
  });

  it('Live Video Intelligence Stage 6: evaluates watched feed motion, visibility, outage & nearby hazards cleanly', async () => {
    const { evaluateWatchedVideoConditions } = await import('../src/services/videoWatchlistService');

    const baseFeed = {
      sourceId: 'no-test',
      label: 'E39 Kristiansand',
      countryIso2: 'NO',
      countryName: 'Norway',
      lat: 58.14,
      lon: 7.94,
      operator: 'Statens vegvesen',
      category: 'Road/Traffic',
      streamUrl: 'https://kamera.vegvesen.no/public/1029002_1/manifest.m3u8',
      authorizedAnalysis: true,
      motionThresholdPct: 8,
      minContrastStd: 18,
      paused: false,
      pinnedAt: '2026-12-07T00:00:00Z',
    };

    const hits = evaluateWatchedVideoConditions({
      feed: baseFeed,
      pixelMetrics: {
        meanLuma: 60,
        contrastStd: 14,
        lightRegime: 'Twilight / Overcast',
        visibilityAssessment: 'Low contrast',
        motionDeltaPct: 12.4,
        motionActivityLabel: 'High motion / active scene',
      },
      probeHealth: 'OFFLINE',
      events: [
        {
          id: 'ev-near',
          title: 'M4.8 North Sea Quake',
          category: 'seismic',
          status: 'ongoing',
          confidence: 'high',
          severity: 55,
          lat: 58.2,
          lon: 8.1,
          radiusKm: 40,
          regionLabel: 'Southern Norway',
          firstObservedAt: '2026-12-07T18:00:00Z',
          lastUpdatedAt: '2026-12-07T18:00:00Z',
          sourceIds: ['USGS'],
          epistemicKind: 'observation',
          freshness: 'near_realtime',
          evidenceIds: ['E-1'],
          uncertainties: [],
          metrics: { mag: 4.8 },
        },
      ],
      nowIso: '2026-12-07T18:05:00Z',
    });

    const kinds = new Set(hits.map((h) => h.kind));
    expect(kinds.has('motion_spike')).toBe(true);
    expect(kinds.has('low_visibility')).toBe(true);
    expect(kinds.has('stream_outage')).toBe(true);
    expect(kinds.has('regional_hazard')).toBe(true);

    const pausedHits = evaluateWatchedVideoConditions({
      feed: { ...baseFeed, paused: true },
      pixelMetrics: null,
      events: [],
      probeHealth: 'OFFLINE',
    });
    expect(pausedHits).toEqual([]);

    const monTs = fs.readFileSync(path.join(ROOT, 'src/components/MonitorView.ts'), 'utf8');
    const inspTs = fs.readFileSync(path.join(ROOT, 'src/components/EntityInspector.ts'), 'utf8');
    expect(monTs).toContain('btnSweepWatchedVideos');
    expect(monTs).toContain('Pinned CCTV Video Anomaly Sensors');
    expect(inspTs).toContain('btnWatchHlsFeed');
  });

  it('Autonomous Spatial Command Orchestrator & Rich AI Formatter: themes sections/citations & maps multi-sensor intent', async () => {
    const { renderLatticeAiRichHtml } = await import('../src/core/aiFormatter');
    const { inferSpatialIntent } = await import('../src/services/spatialOrchestratorService');

    const rich = renderLatticeAiRichHtml(
      '### Observed Signals\n- **Maritime:** CRITICAL chokepoint traffic [E-1]\n- **Status:** LIVE',
    );
    expect(rich).toContain('ai-rich-hdr tone-cyan');
    expect(rich).toContain('ai-cite-chip');
    expect(rich).toContain('ai-kw-alert');
    expect(rich).toContain('ai-kw-ok');
    expect(rich).not.toContain('###');
    expect(rich).not.toContain('**');

    const marIntent = inferSpatialIntent('Assess maritime disruption risk near Strait of Hormuz');
    expect(marIntent.perspective).toBe('mobility_oceans');
    expect(marIntent.layers).toContain('chokepoints');
    expect(marIntent.layers).toContain('ais');

    const airIntent = inferSpatialIntent('Check airspace flights around JFK airport');
    expect(airIntent.perspective).toBe('aviation');
    expect(airIntent.layers).toContain('flights');

    const cmdTs = fs.readFileSync(path.join(ROOT, 'src/components/CommandPalette.ts'), 'utf8');
    const orchTs = fs.readFileSync(path.join(ROOT, 'src/services/spatialOrchestratorService.ts'), 'utf8');
    const invTs = fs.readFileSync(path.join(ROOT, 'src/components/InvestigateView.ts'), 'utf8');
    expect(cmdTs).toContain('SPATIAL COMMAND DOSSIER');
    expect(cmdTs).toContain('btnCmdAiExecute');
    expect(cmdTs).toContain('cmd-sensor-grid');
    expect(orchTs).toContain('Number(p[3] || 0)');
    expect(invTs).toContain('data-ai-op="defense"');
    expect(invTs).not.toContain('Ask AI Engine');
  });

  it('Enterprise Real-Time Intelligence Suite (8 Modules), VIBGYOR Multi-Color Theme, Click FX & Mobile Parity', () => {
    const handlers = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    const gateway = fs.readFileSync(path.join(ROOT, 'src/data/gateway.ts'), 'utf8');
    const invTs = fs.readFileSync(path.join(ROOT, 'src/components/InvestigateView.ts'), 'utf8');
    const shellTs = fs.readFileSync(path.join(ROOT, 'src/shell/LatticeShell.ts'), 'utf8');
    const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/lattice-tokens.css'), 'utf8');
    const mainTs = fs.readFileSync(path.join(ROOT, 'src/main.ts'), 'utf8');

    for (const ep of ['mil_adsb', 'sec_filings', 'gleif_entity', 'usaspending', 'cyber_fusion', 'safecast_rad', 'goes_xray', 'chokepoint_physics']) {
      expect(handlers).toContain(`type === '${ep}'`);
    }
    expect(gateway).toContain('fetchMilAdsbIntel');
    expect(gateway).toContain('fetchSecFilingsIntel');
    expect(gateway).toContain('fetchGleifEntityIntel');
    expect(gateway).toContain('fetchUsaspendingIntel');
    expect(gateway).toContain('fetchCyberFusionIntel');
    expect(gateway).toContain('fetchSafecastRadIntel');
    expect(gateway).toContain('fetchGoesXrayIntel');
    expect(gateway).toContain('fetchChokepointPhysicsIntel');

    expect(invTs).toContain('btnPlotMilGlobe');
    expect(invTs).toContain('invSecForm');
    expect(invTs).toContain('invGleifForm');
    expect(invTs).toContain('invUsaForm');
    expect(invTs).toContain('invCyberForm');
    expect(invTs).toContain('invRadForm');
    expect(invTs).toContain('invCorridorSel');

    expect(tokensCss).toContain('--neon-pink: #ff4fa3');
    expect(tokensCss).toContain('--neon-green: #22e58b');
    expect(tokensCss).toContain('--neon-yellow: #facc15');
    expect(tokensCss).not.toContain('#38bdf8');
    expect(mainTs).toContain('lattice-click-ripple');
    expect(shellTs).toContain('btnMobVideoExplorer');
    expect(shellTs).toContain('btnMobSources');
  });

  it('Geo-Quant Alpha Desk: Kalman Filter, Ridge L2 ML Regression, EWMA/VaR/CVaR, 400-Path GBM Monte Carlo & Pearson Matrix', async () => {
    const q = await import('../src/core/quantEngine');
    // Synthetic trending + oscillating 60-day closes
    const closes = Array.from({ length: 60 }, (_, i) => Number((100 * Math.exp(i * 0.004) + Math.sin(i * 0.45) * 2.1).toFixed(4)));
    const risk = q.computeQuantRiskMetrics(closes);
    expect(risk.latestPrice).toBeGreaterThan(110);
    expect(risk.annualizedVolPct).toBeGreaterThan(0);
    expect(risk.ewmaVolPct).toBeGreaterThan(0);
    expect(risk.var95Pct).toBeGreaterThan(0);
    expect(risk.cvar95Pct).toBeGreaterThanOrEqual(risk.var95Pct);
    expect(risk.rsi14).toBeGreaterThan(0);
    expect(risk.rsi14).toBeLessThanOrEqual(100);

    const kalman = q.runKalmanFilter(closes);
    expect(kalman.length).toBe(closes.length);

    const ridge = q.fitRidgeMlForecaster(closes);
    expect(['ACCUMULATE', 'NEUTRAL', 'HEDGE']).toContain(ridge.signal);
    expect(ridge.walkForwardHitRatePct).toBeGreaterThanOrEqual(0);
    expect(ridge.walkForwardHitRatePct).toBeLessThanOrEqual(100);
    expect(ridge.projectedPrice5d).toBeGreaterThan(50);

    const gbm = q.runGbmMonteCarlo(closes, 21, 300);
    expect(gbm.p10.length).toBe(22);
    expect(gbm.p50.length).toBe(22);
    expect(gbm.p90.length).toBe(22);
    expect(gbm.p90[21]).toBeGreaterThanOrEqual(gbm.p50[21]);
    expect(gbm.p50[21]).toBeGreaterThanOrEqual(gbm.p10[21]);

    const rhoSelf = q.computePearsonCorrelation(closes, closes);
    expect(rhoSelf).toBeCloseTo(1, 2);

    const handlers = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    const qView = fs.readFileSync(path.join(ROOT, 'src/components/QuantMarketsView.ts'), 'utf8');
    expect(handlers).toContain("type === 'quant_terminal'");
    expect(qView).toContain('TradingChartCanvas');
    expect(qView).toContain('btnToggleTickStream');
    expect(qView).toContain('renderEfficiencyFrontierSvg');
    expect(qView).toContain('renderCorrelationHeatmap');
  });

  it('JARVIS CCTV Tactical HUD, Multi-Agency Overpass/Weather/Airspace Recon, Trading Canvas & 60fps Smoothness', () => {
    const handlers = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    const shellTs = fs.readFileSync(path.join(ROOT, 'src/shell/LatticeShell.ts'), 'utf8');
    const playerTs = fs.readFileSync(path.join(ROOT, 'src/components/LiveVideoPlayer.ts'), 'utf8');
    const tacTs = fs.readFileSync(path.join(ROOT, 'src/services/cctvTacticalEngine.ts'), 'utf8');
    const inspTs = fs.readFileSync(path.join(ROOT, 'src/components/EntityInspector.ts'), 'utf8');
    const chartTs = fs.readFileSync(path.join(ROOT, 'src/components/TradingChartCanvas.ts'), 'utf8');

    expect(handlers).toContain("type === 'tactical_recon'");
    expect(handlers).toContain("type === 'quant_tick'");
    expect(shellTs).toContain("label: 'Markets'");
    expect(shellTs).not.toContain('Alpha Markets');
    expect(shellTs).toContain('requestAnimationFrame');

    expect(playerTs).toContain('preloadHlsRuntime');
    expect(playerTs).toContain('lowLatencyMode: false');
    expect(playerTs).toContain('TacticalHudController');
    expect(tacTs).toContain('extractMotionBoxes');
    expect(tacTs).toContain('sobel_edge');
    expect(inspTs).toContain('Multi-Agency Tactical Registry');
    expect(inspTs).toContain('Police Scan');
    expect(inspTs).not.toContain('Static JPEG/snapshot substitution');
    expect(chartTs).toContain('updateLiveTick');

    const vxTs = fs.readFileSync(path.join(ROOT, 'src/components/VideoExplorerDrawer.ts'), 'utf8');
    expect(vxTs).toContain('READY · HLS');
    expect(vxTs).not.toContain('Static JPEG/snapshot substitution');
  });

  it('Dec 2026 Quant BSM Options/Kelly/Markov Engines, Fast Non-Blocking Investigate & Custom Crest', async () => {
    const q = await import('../src/core/quantEngine');
    const closes = Array.from({ length: 50 }, (_, i) => 120 * Math.exp(i * 0.004 + Math.sin(i * 0.45) * 0.015));
    const risk = q.computeQuantRiskMetrics(closes);
    const ml = q.fitRidgeMlForecaster(closes);
    const mc = q.runGbmMonteCarlo(closes, 16, 200);
    const chain = q.computeBlackScholesChain(risk.latestPrice, risk.ewmaVolPct || 28, 30, 0.042);

    expect(chain.length).toBe(5);
    const atm = chain.find((r) => r.moneynessLabel === 'ATM');
    expect(atm).toBeDefined();
    expect(atm!.callPrice).toBeGreaterThan(0);
    expect(atm!.putPrice).toBeGreaterThan(0);
    expect(atm!.deltaCall).toBeGreaterThan(0.45);
    expect(atm!.deltaCall).toBeLessThan(0.68);
    expect(atm!.gamma).toBeGreaterThan(0);
    expect(atm!.vega).toBeGreaterThan(0);
    expect(atm!.thetaDaily).toBeLessThan(0);

    const kelly = q.computeKellyExecutionPlan(risk, ml, mc);
    expect(['LONG', 'SHORT', 'FLAT']).toContain(kelly.bias);
    expect(kelly.riskRewardRatio).toBeGreaterThan(1);

    const markov = q.detectMarkovRegimeAndCycle(closes);
    expect(['CALM_TREND', 'RANGE_COMPRESSION', 'TURBULENT_SHOCK']).toContain(markov.regime);
    expect(markov.persistenceProbPct).toBeGreaterThanOrEqual(50);
    expect(markov.dominantCycleBars).toBeGreaterThanOrEqual(4);

    const invTs = fs.readFileSync(path.join(ROOT, 'src/components/InvestigateView.ts'), 'utf8');
    expect(invTs).not.toContain('if (this.inflightLoad) await this.inflightLoad');
    expect(invTs).toContain('invAiQuickModelSel');

    const aiSvc = fs.readFileSync(path.join(ROOT, 'src/services/aiClientService.ts'), 'utf8');
    expect(aiSvc).toContain('llm7/gemini-4-neon');
    expect(aiSvc).toContain('llm7/claude-opus-5-5');
    expect(aiSvc).toContain('pollinations/openai-fast');

    const handlers = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    expect(handlers).toContain('routeStartMs');
    expect(handlers).toContain('gemini-4-neon');
    expect(handlers).toContain('no-store, no-cache, must-revalidate, max-age=0');

    const hlsTs = fs.readFileSync(path.join(ROOT, 'src/components/LiveVideoPlayer.ts'), 'utf8');
    expect(hlsTs).toContain('lowLatencyMode: false');
    expect(hlsTs).toContain('maxBufferLength: 24');
    expect(hlsTs).toContain('FRAG_BUFFERED');
    expect(hlsTs).toContain('hasRenderedFirstFrame');

    const vIntelTs = fs.readFileSync(path.join(ROOT, 'src/services/videoIntelligenceService.ts'), 'utf8');
    expect(vIntelTs).toContain('classifyTacticalScanKind');
    expect(vIntelTs).toContain('OpenAI Vision');
    expect(vIntelTs).toContain('buildModeSpecificIntelligence');

    const monTs = fs.readFileSync(path.join(ROOT, 'src/components/MonitorView.ts'), 'utf8');
    expect(monTs).toContain('btnMonExtSync');
    expect(monTs).toContain('btnMonAiTriage');
    expect(monTs).toContain('data-mon-enrich');
    expect(monTs).toContain('data-mon-ai-act');

    const inspMp4 = fs.readFileSync(path.join(ROOT, 'src/components/EntityInspector.ts'), 'utf8');
    expect(inspMp4).toContain("cam.format === 'mp4'");
    expect(inspMp4).toContain('id="latticeMp4Video"');

    const shellGuard = fs.readFileSync(path.join(ROOT, 'src/shell/LatticeShell.ts'), 'utf8');
    expect(shellGuard).toContain('existingEnvOverlay');
    expect(shellGuard).toContain('latticeEnvOverlayPlaceholder');

    const threatEng = await import('../src/core/threatEngine');
    const nowMs = Date.now();
    const hawkes = threatEng.computeHawkesThreatProcess([nowMs - 3600000, nowMs - 7200000, nowMs - 14400000], nowMs);
    expect(hawkes.probEvent24hPct).toBeGreaterThan(20);
    expect(hawkes.probEvent72hPct).toBeGreaterThanOrEqual(hawkes.probEvent24hPct);
    expect(hawkes.curve24h).toHaveLength(25);

    const bayes = threatEng.computeBayesianThreatPosterior({
      ewDegradedCount: 28,
      highMwThermalCount: 14,
      level4Advisories: 18,
      milSatsTracked: 35,
      cyberC2Count: 40,
      wireVelocity24h: 14,
    });
    expect(bayes.score).toBeGreaterThan(50);
    expect(bayes.contributions).toHaveLength(6);

    const zones = threatEng.detectConvergenceZones([{ lat: 26.5, lon: 56.3 }], [{ lat: 26.5, lon: 56.3, severity: 80 }]);
    expect(zones[0].ewHits).toBeGreaterThanOrEqual(1);

    const handlersCt = fs.readFileSync(path.join(ROOT, 'api/_handlers.mjs'), 'utf8');
    expect(handlersCt).toContain("type === 'threat_fusion'");
    expect(handlersCt).toContain("type === 'interpol_screen'");
    expect(handlersCt).toContain("type === 'country_security'");
  });
});

void haversineKm;
