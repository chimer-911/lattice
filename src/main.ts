import './styles/obsidia.css';
import './styles/shell.css';
import { store } from './state/store';
import { sourceRegistry } from './registry/sources';
import {
  abortCountryRequests,
  abortScopeRequests,
  fetchAirspaceAround,
  fetchArxivTopic,
  fetchBalticAis,
  fetchChokepointSeries,
  fetchCompareCountryBundle,
  fetchCountryIntelBundle,
  fetchDohAndAsn,
  fetchEcbAndFredMulti,
  fetchElevationPath,
  fetchGlobalStreams,
  fetchLaunches,
  fetchMetars,
  fetchNetworkCountryBundle,
  fetchSatellitesGroup,
  fetchSignalsBundle,
  fetchStacFootprints,
  loadSourceRegistryFromServer,
} from './data/gateway';
import {
  INVESTIGATIONS_STORE,
  clearCachedKvStore,
  getCacheStats,
  idbDelete,
  idbGetAll,
  idbPut,
  loadBriefFeedback,
  loadWatchRules,
  saveBriefFeedback,
  saveWatchRules,
} from './data/cache';
import { computeGreatCircleArc, type DecodedCountry } from './core/geo';
import { assessTerritoryCoverage, getAnchorCoordinates } from './core/locations';
import { computeSolarTerminatorPolygon } from './core/solar';
import {
  normalizeGlobalEvents,
  type RawEonetItem,
  type RawFireItem,
  type RawGdacsItem,
  type RawGdeltItem,
  type RawQuakeItem,
  type RawSpaceWxPayload,
} from './core/events';
import { normalizeAircraftTrack, detectGnssIntegrityZones, type RawAdsbAircraft } from './core/mobility';
import { propagateOmm, type OmmRecord } from './core/orbital';
import { computeGreatCircleRfLink, filterEventsByTimeWindow, type CountryAnalyticalBundle } from './core/analytics';
import { assembleCitedBrief, buildInvestigationGraph } from './core/ontology';
import { getEpistemicBadge } from './core/model';
import type { GlobeWorkspace, OverlayArc } from './map/GlobeWorkspace';
import { CommandPalette } from './ui/CommandPalette';
import { PlaceView } from './ui/PlaceView';
import { HomeView } from './ui/HomeView';
import { renderSourceRegistryHtml } from './ui/SourceRegistryDrawer';
import { SourcesView } from './ui/SourcesView';
import { evaluateThresholds, renderInvestigationsHtml } from './ui/InvestigationsDrawer';
import { CamerasView } from './ui/CamerasView';
import { WorkspacePages } from './ui/WorkspacePages';
import {
  HashRouter,
  PRIMARY_DESTINATIONS,
  buildPlaceChokepointHash,
  buildPlaceCoordHash,
  buildPlaceCountryHash,
  parseHashRoute,
  routeForTab,
  type ParsedRoute,
} from './ui/Router';
import type {
  BasemapMode,
  CameraRegistryDocument,
  CanonicalEvent,
  CityGazetteerEntry,
  CountryMeta,
  LensId,
  OntologyNode,
  PowerPlantTuple,
  SavedInvestigation,
  SpatialAnchor,
  TopTabId,
} from './types/domain';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const LENSES: Array<{ id: LensId; label: string }> = [
  { id: 'overview', label: 'Global Overview' },
  { id: 'events', label: 'Events & Crises' },
  { id: 'economy', label: 'Economy & Trade' },
  { id: 'mobility', label: 'Mobility & Oceans' },
  { id: 'infrastructure', label: 'Energy & Infra' },
  { id: 'climate', label: 'Climate & Hazards' },
  { id: 'space', label: 'Space & Earth Obs' },
  { id: 'technology', label: 'Telecom & Tech' },
];

const compareBundles = new Map<string, CountryAnalyticalBundle>();
let timelinePlayTimer: ReturnType<typeof setInterval> | null = null;
let addCompareMode = false;

let globe: GlobeWorkspace | null = null;
let mapInitPromise: Promise<GlobeWorkspace> | null = null;
let mapOpen = false;
let pendingFly: { lat: number; lon: number; zoom: number; pitch: number } | null = null;
let pendingCountryHighlight: string | null = null;
let pendingOverlay: { proximityCenter: { lat: number; lon: number; radiusKm: number } | null; arcs: OverlayArc[] } = {
  proximityCenter: null,
  arcs: [],
};

let activeRoute: ParsedRoute = parseHashRoute(typeof window !== 'undefined' ? window.location.hash : '#/');
let bootBaselineResolve: () => void = () => {};
const bootBaselineReady = new Promise<void>((resolve) => {
  bootBaselineResolve = resolve;
});

function syncGlobe(fn: (g: GlobeWorkspace) => void): void {
  if (globe) fn(globe);
}

async function ensureMapMounted(): Promise<GlobeWorkspace> {
  if (globe) return globe;
  if (mapInitPromise) return mapInitPromise;

  mapInitPromise = (async () => {
    const loadingEl = $('mapLoadingNote');
    loadingEl.classList.remove('hidden');

    await bootBaselineReady;

    const [{ GlobeWorkspace }, { decodeWorldTopology }] = await Promise.all([
      import('./map/GlobeWorkspace'),
      import('./core/geo'),
    ]);

    if (!store.countries.length) {
      const topo = await fetch('/data/world_topology.json').then((r) => r.json());
      store.countries = decodeWorldTopology(topo);
    }

    const instance = new GlobeWorkspace($('globeCanvas'), {
      onHover: (txt) => {
        $('coordReadout').textContent = txt.slice(0, 56);
      },
      onCameraMove: ({ altKm, lat, lon }) => {
        $('coordReadout').textContent = `ALT ${altKm} km · ${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
      },
      onSelectCountry: (_c: DecodedCountry, meta: CountryMeta | undefined, lat: number, lon: number) => {
        if (meta) {
          if (addCompareMode) {
            addCompareMode = false;
            addCountryToCompare(meta);
            return;
          }
          void navigateToCountry(meta);
        } else {
          navigateToCoordinate(lat, lon, 'Selected Territory');
        }
      },
      onSelectEvent: (ev: CanonicalEvent) => navigateToEvent(ev),
      onSelectChokepoint: (cp) => void navigateToChokepoint(cp),
      onSelectPlant: (p: PowerPlantTuple) => {
        navigateToCoordinate(p[4], p[5], `${p[0]} (${p[2]} · ${p[3]} MW)`, p[1]);
        void openMapAndFlyTo(p[4], p[5], 11.5, 48);
      },
      onPickCoordinate: (lat: number, lon: number) => {
        const mode = store.rfPoints.picking;
        if (!mode) return;
        if (mode === 'a') {
          store.rfPoints.a = { lat, lon, label: `Point A (${lat.toFixed(2)}, ${lon.toFixed(2)})` };
          store.rfPoints.picking = 'b';
          $('coordReadout').textContent = 'RF Point A set — click destination Point B on Earth';
          return;
        }
        store.rfPoints.b = { lat, lon, label: `Point B (${lat.toFixed(2)}, ${lon.toFixed(2)})` };
        store.rfPoints.picking = null;
        instance.setPickCoordinateMode(false);
        void computeAndShowRfProfile(2.4, 45, 35);
        router.navigate('#/monitor');
      },
      onFpsSample: (fps) => {
        store.perfMetrics.fps = fps;
      },
    });

    globe = instance;
    instance.setCountries(store.countries, store.countriesMeta);
    instance.updateState({
      layers: { ...store.layers },
      data: {
        plants: store.powerPlants,
        events: filterEventsByTimeWindow(store.events, store.timeWindowHours, store.cursorUtcMs),
        chokepoints: store.chokepoints,
        buoys: store.buoys,
        cableGeo: store.cableGeo,
        flights: store.aircraft,
        sats: store.satPositions,
        terminatorRing: computeSolarTerminatorPolygon(new Date()).ring,
        proximityCenter: pendingOverlay.proximityCenter,
        arcs: pendingOverlay.arcs,
      },
    });
    if (store.projection !== 'globe') instance.setProjection(store.projection);
    if (store.basemap !== 'sat') instance.setBasemap(store.basemap);
    if (store.terrainEnabled) instance.setTerrain(true);
    if (pendingCountryHighlight) instance.highlightCountry(pendingCountryHighlight);
    if (pendingFly) {
      instance.flyTo(pendingFly.lat, pendingFly.lon, pendingFly.zoom, pendingFly.pitch);
      pendingFly = null;
    }

    loadingEl.classList.add('hidden');
    applyTimelineScrubber(store.radarIdx);
    return instance;
  })();

  return mapInitPromise;
}

async function setMapOpen(open: boolean): Promise<void> {
  mapOpen = open;
  $('workspaceMain').classList.toggle('map-open', open);
  $('spatialStage').classList.toggle('hidden', !open);
  const toggleBtn = $('btnToggleMap');
  toggleBtn.classList.toggle('active', open);
  toggleBtn.setAttribute('aria-expanded', String(open));
  toggleBtn.textContent = open ? 'Hide map' : 'Show map';
  renderHomeIfVisible();
  if (activeRoute.kind === 'place') renderStudio();
  else if (activeRoute.kind === 'events') workspacePages.render($('workspacePage'), 'events', store, compareBundles);
  else if (activeRoute.kind === 'transport') workspacePages.render($('workspacePage'), 'mobility', store, compareBundles);
  else if (activeRoute.kind === 'space') workspacePages.render($('workspacePage'), 'space', store, compareBundles);

  if (open) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const instance = await ensureMapMounted();
    instance.setPerfActive(true);
    instance.resize();
  } else {
    syncGlobe((g) => g.setPerfActive(false));
  }
}

async function openMapAndFlyTo(lat: number, lon: number, zoom = 6, pitch = 36): Promise<void> {
  pendingFly = { lat, lon, zoom, pitch };
  await setMapOpen(true);
  if (globe && pendingFly) {
    globe.flyTo(pendingFly.lat, pendingFly.lon, pendingFly.zoom, pendingFly.pitch);
    pendingFly = null;
  }
}

const studio = new PlaceView({
  onSelectGraphNode: (node: OntologyNode) => {
    if (node.event) {
      navigateToEvent(node.event);
      return;
    }
    if (node.anchor?.kind === 'country' && node.anchor.iso2 && store.countriesMeta[node.anchor.iso2]) {
      void navigateToCountry(store.countriesMeta[node.anchor.iso2]);
      return;
    }
    if (node.lat != null && node.lon != null) {
      if (mapOpen) syncGlobe((g) => g.flyTo(node.lat!, node.lon!, 6.2, 35));
      else pendingFly = { lat: node.lat, lon: node.lon, zoom: 6.2, pitch: 35 };
    }
    if (node.evidence) {
      store.inspectorTab = 'brief';
      renderStudio();
    }
  },
  onSelectCountry: (meta) => void navigateToCountry(meta),
  onSelectEvent: (ev) => navigateToEvent(ev),
  onCompareCountry: (iso2) => {
    const others = store.compareIso2s.filter((c) => c !== iso2).slice(0, 2);
    store.compareIso2s = [iso2, ...others];
    router.navigate('#/compare');
  },
  onToggleUnits: () => {
    store.unitSystem = store.unitSystem === 'metric' ? 'imperial' : 'metric';
    if (activeRoute.kind === 'place') renderStudio();
  },
  onFlyTo: (lat, lon, z = 8) => {
    void openMapAndFlyTo(lat, lon, z, 36);
  },
  onLoadLazyCameras: async (iso2) => {
    store.layers.cams = true;
    await ensureLazyCamerasLoaded();
    renderStudio();
    void iso2;
  },
  onSearchStac: async (lat, lon) => {
    try {
      const r = await fetch(`/api/v1/stac?lat=${lat}&lon=${lon}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return [];
      const j = await r.json();
      return (j.features || []).map(
        (f: { id: string; properties?: { datetime?: string; 'eo:cloud_cover'?: number }; assets?: { thumbnail?: { href?: string } } }) => ({
          id: f.id,
          date: (f.properties?.datetime || '').slice(0, 10),
          cloud: Math.round(f.properties?.['eo:cloud_cover'] ?? 0),
          thumb: f.assets?.thumbnail?.href,
        }),
      );
    } catch {
      return [];
    }
  },
  onRunDnsRecon: async (target) => {
    try {
      const r = await fetch(`/api/v1/asn?target=${encodeURIComponent(target)}`);
      const j = await r.json();
      return { ips: j.ips || [], asn: j.asnInfo || null, ixps: [] };
    } catch {
      return { ips: [], asn: null, ixps: [] };
    }
  },
  onLoadAirspace: async (lat, lon) => {
    const res = await fetchAirspaceAround(lat, lon, 160);
    if (res.data?.aircraft) {
      store.aircraft = (res.data.aircraft as RawAdsbAircraft[]).map(normalizeAircraftTrack);
      store.ewZones = detectGnssIntegrityZones(store.aircraft);
      store.layers.flights = true;
      syncGlobe((g) => g.updateState({ layers: { flights: true }, data: { flights: store.aircraft } }));
    }
  },
  onLoadChokepointTs: async (portid) => {
    const res = await fetchChokepointSeries(portid);
    if (res.value?.series) {
      store.chokepointSeries = res.value.series;
      renderStudio();
    }
  },
  onSynthesizeAiBrief: synthesizeBriefSmart,
  onOpenBriefTab: () => {
    store.inspectorTab = 'brief';
    renderStudio();
    setTimeout(() => {
      document.querySelector<HTMLButtonElement>('#btnRunBrief')?.click();
    }, 30);
  },
});

async function synthesizeBriefSmart(
  prompt: string,
  userKey = '',
): Promise<{
  provider: string;
  text: string;
  attempts?: Array<{ provider: string; status: string }>;
  degraded?: boolean;
  reason?: string;
}> {
  const ctx = buildOntologyCtx();
  const graph = buildInvestigationGraph({ event: store.selectedEvent, anchor: store.anchor }, ctx);
  const evList = graph.citedEvidence.length
    ? graph.citedEvidence.slice(0, 6)
    : Array.from(store.evidenceMap.values()).slice(0, 5);
  try {
    const r = await fetch('/api/v1/brief', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(userKey?.trim() ? { 'X-Provider-Key': userKey.trim() } : {}),
      },
      body: JSON.stringify({
        prompt,
        evidence: evList.map((e) => ({
          id: e.id,
          source: e.sourceName,
          kind: getEpistemicBadge(e.epistemicKind).label,
          observedAt: e.observedAt,
          summary: e.summary,
        })),
      }),
      signal: AbortSignal.timeout(24000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (j?.data?.text) {
      return {
        provider: `${j.data.providerUsed}${j.data.keyless ? ' (Keyless Dec 2026)' : ''}`,
        text: j.data.text,
        attempts: j.data.attempts || [],
        degraded: false,
      };
    }
    const reason = 'Remote AI providers unavailable or rate-limited; assembled strictly sourced deterministic brief instead.';
    const fallback = assembleCitedBrief({
      title: store.selectedEvent?.title || store.anchor.name,
      anchor: store.anchor,
      events: store.events.slice(0, 8),
      evidence: evList,
      gaps: [reason],
    });
    return { provider: 'Sourced Deterministic Fallback', text: fallback, attempts: j?.data?.attempts || [], degraded: true, reason };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Request failed';
    const reason = `AI endpoint failed or timed out (${msg}); assembled strictly sourced deterministic brief from verified local records.`;
    const fallback = assembleCitedBrief({
      title: store.selectedEvent?.title || store.anchor.name,
      anchor: store.anchor,
      events: store.events.slice(0, 8),
      evidence: evList,
      gaps: [reason],
    });
    return { provider: 'Sourced Deterministic Fallback', text: fallback, degraded: true, reason };
  }
}

let camLoadPromise: Promise<void> | null = null;

async function ensureLazyCamerasLoaded(): Promise<void> {
  store.layers.cams = true;
  if (store.lazyCamerasLoaded && store.lazyCameras.length > 0) return;
  if (camLoadPromise) return camLoadPromise;

  camLoadPromise = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch('/data/cameras_verified.json', { signal: AbortSignal.timeout(25000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const doc = (await r.json()) as CameraRegistryDocument;
        const cams = doc.cameras || [];
        if (cams.length > 0) {
          store.lazyCameras = cams;
          store.cameraStats = {
            total: doc.summary?.totalRetained || cams.length,
            purgedYoutubeCount: doc.summary?.purgedYoutubeCount || 0,
            purgedUnverifiedCommunityCount: doc.summary?.purgedUnverifiedCommunityCount || 0,
            countryCounts: doc.summary?.countryCounts || {},
            statusCounts: doc.summary?.statusCounts || {},
          };
          store.lazyCamerasLoaded = true;
          sourceRegistry.recordHealth({
            sourceId: 'optional_public_cams',
            status: 'ok',
            lastUpdatedAt: doc.generatedAt || new Date().toISOString(),
            latencyMs: 0,
            recordCount: cams.length,
          });
          return;
        }
      } catch {}
    }
    if (!store.lazyCameras.length) store.lazyCamerasLoaded = false;
  })().finally(() => {
    camLoadPromise = null;
  });

  return camLoadPromise;
}

async function computeAndShowRfProfile(freqGhz: number, hTxM: number, hRxM: number): Promise<void> {
  const a = store.rfPoints.a;
  const b = store.rfPoints.b;
  if (!a || !b) return;
  const { distanceKm, bearingDeg, arcCoords } = computeGreatCircleArc(a.lat, a.lon, b.lat, b.lon, 14);
  try {
    const res = await fetchElevationPath(
      arcCoords.map((c) => c[1]),
      arcCoords.map((c) => c[0]),
    );
    if (!res.elevation?.length) {
      throw new Error('Open-Meteo DEM returned no elevation samples');
    }
    const elevs = res.elevation;
    const link = computeGreatCircleRfLink({ distanceKm, freqGhz, elevationsM: elevs, hTxM, hRxM });
    store.rfPoints.elevationsM = elevs;
    store.rfPoints.distanceKm = distanceKm;
    store.rfPoints.bearingDeg = bearingDeg;
    store.rfPoints.losClear = link.losClear;
    store.rfPoints.fsplDb = link.fsplDb;
    store.rfPoints.maxFresnelM = link.maxFresnelM;
    store.rfPoints.error = undefined;
  } catch (err) {
    store.rfPoints.elevationsM = [];
    store.rfPoints.distanceKm = distanceKm;
    store.rfPoints.bearingDeg = bearingDeg;
    store.rfPoints.losClear = false;
    store.rfPoints.error = `Open-Meteo DEM elevation service offline or failed (${err instanceof Error ? err.message : 'network error'}). Terrain obstruction check cannot be verified.`;
  }
  const arcs: OverlayArc[] = [{ source: [a.lon, a.lat], target: [b.lon, b.lat], label: `RF ${distanceKm} km` }];
  pendingOverlay = { ...pendingOverlay, arcs };
  syncGlobe((g) => g.updateState({ data: { arcs } }));
  if (activeRoute.kind === 'monitor') {
    workspacePages.render($('workspacePage'), 'ontology', store, compareBundles);
  }
}

const cctvPage = new CamerasView({
  onEnsureCamerasLoaded: () => ensureLazyCamerasLoaded(),
  onFlyToCamera: (lat, lon, label) => {
    navigateToCoordinate(lat, lon, label);
    void openMapAndFlyTo(lat, lon, 12.5, 48);
  },
  onOpenPlace: (iso2, lat, lon, label) => {
    const meta = store.countriesMeta[iso2.toUpperCase()];
    if (lat != null && lon != null && label) {
      navigateToCoordinate(lat, lon, label, iso2);
    } else if (meta) {
      void navigateToCountry(meta);
    }
  },
  onOpenEvents: () => router.navigate('#/events'),
});

const workspacePages = new WorkspacePages({
  onSelectEvent: (ev) => navigateToEvent(ev),
  isMapOpen: () => mapOpen,
  onToggleEventMap: (ev) => {
    if (mapOpen) {
      void setMapOpen(false);
    } else {
      void openMapAndFlyTo(ev.lat, ev.lon, 5.2, 32).then(() => {
        if (activeRoute.kind === 'events') workspacePages.render($('workspacePage'), 'events', store, compareBundles);
      });
    }
  },
  onSelectGraphNode: (node) => {
    if (node.event) {
      navigateToEvent(node.event);
    } else if (node.lat != null && node.lon != null) {
      navigateToCoordinate(node.lat, node.lon, node.title, node.iso2);
      if (mapOpen) syncGlobe((g) => g.flyTo(node.lat!, node.lon!, 6.2, 35));
    }
  },
  onFlyTo: (lat, lon, z = 6) => {
    void openMapAndFlyTo(lat, lon, z, 36);
  },
  onSelectPortId: async (portid) => {
    store.selectedPortId = portid;
    const res = await fetchChokepointSeries(portid);
    store.chokepointSeries = res.value?.series || [];
    if (activeRoute.kind === 'compare') {
      workspacePages.render($('workspacePage'), 'economy', store, compareBundles);
    }
  },
  onAddCompareCountry: () => {
    addCompareMode = true;
    palette.open();
  },
  onAddCountryDirect: (meta) => addCountryToCompare(meta),
  onComparePreset: (iso2s) => {
    store.compareIso2s = iso2s.slice(0, 6);
    if (activeRoute.kind === 'compare') {
      workspacePages.render($('workspacePage'), 'economy', store, compareBundles);
    }
    void hydrateCompareBundles();
  },
  onOpenChokepointPlace: (portid) => {
    const cp = store.chokepoints.find((c) => c.portid === portid);
    if (cp) void navigateToChokepoint(cp);
  },
  onRemoveCompareCountry: (iso2) => {
    if (store.compareIso2s.length > 1) {
      store.compareIso2s = store.compareIso2s.filter((x) => x !== iso2);
      if (activeRoute.kind === 'compare') {
        workspacePages.render($('workspacePage'), 'economy', store, compareBundles);
      }
    }
  },
  onScanAirspace: async (lat, lon, icao) => {
    const ids = icao ? `KJFK,EGLL,RJTT,OMDB,VABB,WSSS,EDDF,${icao}` : undefined;
    const [res, met] = await Promise.all([
      fetchAirspaceAround(lat, lon, 160),
      ids ? fetchMetars(ids) : Promise.resolve(null),
    ]);
    const acs = ((res.data?.aircraft as RawAdsbAircraft[]) || [])
      .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon))
      .map(normalizeAircraftTrack);
    store.aircraft = acs;
    store.ewZones = detectGnssIntegrityZones(acs);
    if (met?.value?.metars?.length) store.metars = met.value.metars;
    workspacePages.markMobilityScanned(`${lat.toFixed(1)},${lon.toFixed(1)}`);
    syncGlobe((g) => g.updateState({ layers: { flights: true }, data: { flights: acs } }));
    if (activeRoute.kind === 'transport') {
      workspacePages.render($('workspacePage'), 'mobility', store, compareBundles);
    }
  },
  onRefreshMobility: async (icao) => {
    const ids = icao ? `KJFK,EGLL,RJTT,OMDB,VABB,WSSS,EDDF,${icao}` : undefined;
    const [met, ais] = await Promise.all([fetchMetars(ids), fetchBalticAis()]);
    store.metars = met.value?.metars || [];
    store.balticAis = (ais.data?.features as typeof store.balticAis) || [];
    if (activeRoute.kind === 'transport') {
      workspacePages.render($('workspacePage'), 'mobility', store, compareBundles);
    }
  },
  onToggleTransportMap: (lat, lon) => {
    if (mapOpen) {
      void setMapOpen(false);
    } else {
      void openMapAndFlyTo(lat, lon, 6.2, 32).then(() => {
        if (activeRoute.kind === 'transport') workspacePages.render($('workspacePage'), 'mobility', store, compareBundles);
      });
    }
  },
  onSelectTransportCenter: (target) => {
    if (mapOpen) syncGlobe((g) => g.flyTo(target.lat, target.lon, 6.2, 32));
  },
  onSwitchSatGroup: async (group) => {
    store.satGroup = group;
    const res = await fetchSatellitesGroup(group, 45);
    store.satOmms = (res.value?.satellites as OmmRecord[]) || [];
    store.satPositions = store.satOmms
      .map((o) => propagateOmm(o, new Date()))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    syncGlobe((g) => g.updateState({ layers: { sats: true }, data: { sats: store.satPositions } }));
    if (activeRoute.kind === 'space') {
      workspacePages.render($('workspacePage'), 'space', store, compareBundles);
    }
  },
  onSearchStac: async (lat, lon) => {
    const res = await fetchStacFootprints(lat, lon);
    store.stacItems = res.value?.items || [];
    if (activeRoute.kind === 'space') {
      workspacePages.render($('workspacePage'), 'space', store, compareBundles);
    }
  },
  onRefreshSpace: async () => {
    const [satRes, lRes] = await Promise.all([fetchSatellitesGroup(store.satGroup, 45), fetchLaunches()]);
    store.satOmms = (satRes.value?.satellites as OmmRecord[]) || [];
    store.satPositions = store.satOmms
      .map((o) => propagateOmm(o, new Date()))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    store.launches = (lRes.value?.launches as typeof store.launches) || [];
    if (activeRoute.kind === 'space') {
      workspacePages.render($('workspacePage'), 'space', store, compareBundles);
    }
  },
  onToggleSpaceMap: (lat, lon) => {
    if (mapOpen) {
      void setMapOpen(false);
    } else {
      store.layers.sats = true;
      void openMapAndFlyTo(lat, lon, 3.8, 25).then(() => {
        syncGlobe((g) => g.updateState({ layers: { sats: true }, data: { sats: store.satPositions } }));
        if (activeRoute.kind === 'space') workspacePages.render($('workspacePage'), 'space', store, compareBundles);
      });
    }
  },
  onRunDohRecon: async (domain) => {
    const { dohRes, ips, asnResults } = await fetchDohAndAsn(domain);
    const asnLabels = asnResults
      .filter((x): x is Record<string, unknown> => Boolean(x))
      .map((r) => {
        const info = (r.asnInfo || r) as { asn?: string | number; org?: string; asOrg?: string };
        return info.asn ? `AS${info.asn} ${info.org || info.asOrg || ''}`.trim() : '';
      })
      .filter(Boolean);
    return {
      ips,
      asnLabels,
      txt: (dohRes.records?.TXT || []).map((x) => x.data),
      mx: (dohRes.records?.MX || []).map((x) => x.data),
    };
  },
  onSelectNetworkCountry: async (iso2) => {
    abortScopeRequests('network_country');
    store.networkCountryIso2 = iso2;
    if (!iso2) {
      store.networkDossier = { iso2: null, loading: false, ioda: null, bgp: null, ixps: [], ixpUnavailable: false };
      if (activeRoute.kind === 'network') workspacePages.render($('workspacePage'), 'signals', store, compareBundles);
      return;
    }
    store.networkDossier = {
      iso2,
      loading: true,
      ioda: null,
      bgp: null,
      ixps: [],
      ixpUnavailable: false,
    };
    if (activeRoute.kind === 'network') workspacePages.render($('workspacePage'), 'signals', store, compareBundles);

    const res = await fetchNetworkCountryBundle(iso2);
    if (res.cancelled || store.networkCountryIso2 !== iso2) return;

    const peerFailed = Boolean(!res.peerRes.value || res.peerRes.stale || res.peerRes.value?.degraded);
    store.networkDossier = {
      iso2,
      loading: false,
      ioda: res.iodaRes.data,
      iodaReason: res.iodaRes.error || res.iodaRes.data?.reason || undefined,
      bgp: (res.bgpRes.value as { latest?: Record<string, unknown> } | null)?.latest || null,
      ixps: !res.peerRes.value?.degraded
        ? (((res.peerRes.value as { ixps?: unknown[] } | null)?.ixps as typeof store.networkDossier.ixps) || [])
        : [],
      ixpUnavailable: peerFailed,
      ixpReason: res.peerRes.error || res.peerRes.value?.reason || undefined,
    };
    if (activeRoute.kind === 'network') workspacePages.render($('workspacePage'), 'signals', store, compareBundles);
  },
  onSearchArxiv: async (topic) => {
    store.arxivTopic = topic;
    const res = await fetchArxivTopic(topic);
    store.arxivPapers = res.value?.papers || [];
    if (activeRoute.kind === 'network') {
      workspacePages.render($('workspacePage'), 'signals', store, compareBundles);
    }
  },
  onRefreshSignals: async () => {
    const [{ c2Res, rwRes }, arRes] = await Promise.all([fetchSignalsBundle(), fetchArxivTopic(store.arxivTopic)]);
    store.c2List = (c2Res.value?.c2 as typeof store.c2List) || [];
    store.ransomware = (rwRes.value?.victims as typeof store.ransomware) || [];
    store.arxivPapers = arRes.value?.papers || [];
    if (activeRoute.kind === 'network') {
      workspacePages.render($('workspacePage'), 'signals', store, compareBundles);
    }
  },
  onStartPickRf: (which) => {
    store.rfPoints.picking = which;
    void setMapOpen(true).then((_) => {
      syncGlobe((g) => g.setPickCoordinateMode(true));
      $('coordReadout').textContent = `Click on the map to place RF Point ${which.toUpperCase()}`;
    });
  },
  onComputeRfProfile: computeAndShowRfProfile,
  onSynthesizeBrief: synthesizeBriefSmart,
  onSubmitBriefFeedback: async (entry) => {
    store.briefFeedback = [entry, ...store.briefFeedback];
    await saveBriefFeedback(store.briefFeedback);
  },
  onSaveWatchRules: async (rules) => {
    await saveWatchRules(rules);
    updateHealthBanner();
  },
  onRefreshMonitorFeeds: () => syncTelemetryTick(true),
  onUpdateNotes: (notes) => {
    store.analystNotes = notes;
    try {
      localStorage.setItem('reticle_notes', notes);
    } catch {}
  },
  onSwitchTab: (tab) => router.navigate(routeForTab(tab).hash),
});

function setBasemapMode(bm: BasemapMode): void {
  store.basemap = bm;
  syncGlobe((g) => g.setBasemap(bm));
  document.querySelectorAll<HTMLElement>('.seg-btn[data-basemap]').forEach((b) => {
    b.classList.toggle('active', b.dataset.basemap === bm);
  });
  const noticeEl = $('liveSatNotice');
  if (bm === 'livesat') {
    noticeEl.classList.remove('hidden');
    noticeEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:6px;">
        <strong>LIVE GEOSTATIONARY + LEO DOWNLINK</strong>
        <button type="button" id="btnLiveSatStac" class="top-btn primary" style="height:28px;font-size:12px;padding:0 10px;">Scan 10m Sentinel-2 &rarr;</button>
      </div>
      <div style="display:grid;grid-template-columns:64px 64px 1fr;gap:8px;align-items:center;">
        <img src="https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_Band13_Clean_Infrared/default/default/GoogleMapsCompatible_Level6/2/1/1.png" alt="GOES-East Disk Preview" style="width:64px;height:64px;border-radius:6px;object-fit:cover;border:1px solid var(--hairline);background:#04060a;" />
        <img src="https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Himawari_AHI_Band13_Clean_Infrared/default/default/GoogleMapsCompatible_Level6/2/1/3.png" alt="Himawari-9 Asia Disk" style="width:64px;height:64px;border-radius:6px;object-fit:cover;border:1px solid var(--hairline);background:#04060a;" />
        <div style="font-size:12px;line-height:1.4;">
          NOAA GOES-East/West &amp; JMA Himawari-9 ABI Clean IR (~10m cadence via NASA GIBS) + VIIRS + 5m RainViewer Radar.<br/>
          <span class="muted-text">Civil satellites do not stream live street video; open Space &amp; Imagery for Sentinel-2 scenes or Public Cameras for ground feeds.</span>
        </div>
      </div>
    `;
    noticeEl.querySelector('#btnLiveSatStac')?.addEventListener('click', async () => {
      const ancCoords = getAnchorCoordinates(store.anchor);
      const c = globe ? globe.getCenter() : { lat: ancCoords.lat ?? 0, lon: ancCoords.lon ?? 0 };
      const res = await fetchStacFootprints(c.lat, c.lon);
      store.stacItems = res.value?.items || [];
      router.navigate('#/space');
    });
  } else if (bm === 'night') {
    noticeEl.classList.remove('hidden');
    noticeEl.textContent = 'Night radiance mode: Esri Dark Gray Canvas, NASA VIIRS nighttime city lights, and live solar twilight terminator.';
  } else {
    noticeEl.classList.add('hidden');
  }
  renderLayersSheet();
}

let lastAutoAirKey = '';
let lastAutoStacKey = '';

function hydrateWorkspaceTab(tab: TopTabId): void {
  const pageEl = $('workspacePage');
  store.activeTab = tab;
  if (tab === 'earth') {
    cctvPage.destroy();
    pageEl.innerHTML = '';
    return;
  }
  if (tab === 'cctv') {
    void cctvPage.render(pageEl, store);
    return;
  }
  cctvPage.destroy();
  workspacePages.render(pageEl, tab, store, compareBundles);

  if (tab === 'events') {
    void workspacePages.ensureAutoBrief(pageEl, store);
  } else if (tab === 'economy') {
    void hydrateCompareBundles();
    if (!store.chokepointSeries.length && store.selectedPortId) {
      void fetchChokepointSeries(store.selectedPortId).then((res) => {
        store.chokepointSeries = res.value?.series || [];
        if (activeRoute.kind === 'compare') workspacePages.render(pageEl, 'economy', store, compareBundles);
      });
    }
  } else if (tab === 'mobility') {
    if (!store.metars.length) {
      void fetchMetars().then((met) => {
        store.metars = met.value?.metars || [];
        if (activeRoute.kind === 'transport') workspacePages.render(pageEl, 'mobility', store, compareBundles);
      });
    }
    if (!store.balticAis.length) {
      void fetchBalticAis().then((ais) => {
        store.balticAis = (ais.data?.features as typeof store.balticAis) || [];
        if (activeRoute.kind === 'transport') workspacePages.render(pageEl, 'mobility', store, compareBundles);
      });
    }
    const ancCoords = getAnchorCoordinates(store.anchor);
    if (ancCoords.hasCoords) {
      const aLat = ancCoords.lat!;
      const aLon = ancCoords.lon!;
      const airKey = `${aLat.toFixed(1)},${aLon.toFixed(1)}`;
      if (!store.aircraft.length || lastAutoAirKey !== airKey) {
        lastAutoAirKey = airKey;
        void fetchAirspaceAround(aLat, aLon, 160)
          .then((res) => {
            const acs = ((res.data?.aircraft as RawAdsbAircraft[]) || [])
              .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon))
              .map(normalizeAircraftTrack);
            store.aircraft = acs;
            store.ewZones = detectGnssIntegrityZones(acs);
            syncGlobe((g) => g.updateState({ layers: { flights: true }, data: { flights: acs } }));
          })
          .finally(() => {
            workspacePages.markMobilityScanned(airKey);
            if (activeRoute.kind === 'transport') workspacePages.render(pageEl, 'mobility', store, compareBundles);
          });
      }
    }
  } else if (tab === 'space') {
    if (!store.satOmms.length) {
      void fetchSatellitesGroup(store.satGroup, 45).then((satRes) => {
        store.satOmms = (satRes.value?.satellites as OmmRecord[]) || [];
        store.satPositions = store.satOmms
          .map((o) => propagateOmm(o, new Date()))
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        syncGlobe((g) => g.updateState({ layers: { sats: true }, data: { sats: store.satPositions } }));
        if (activeRoute.kind === 'space') workspacePages.render(pageEl, 'space', store, compareBundles);
      });
    }
    if (!store.launches.length) {
      void fetchLaunches().then((lRes) => {
        store.launches = (lRes.value?.launches as typeof store.launches) || [];
        if (activeRoute.kind === 'space') workspacePages.render(pageEl, 'space', store, compareBundles);
      });
    }
    const ancCoords = getAnchorCoordinates(store.anchor);
    if (ancCoords.hasCoords) {
      const sLat = ancCoords.lat!;
      const sLon = ancCoords.lon!;
      const stacKey = `${sLat.toFixed(1)},${sLon.toFixed(1)}`;
      if (!store.stacItems.length || lastAutoStacKey !== stacKey) {
        lastAutoStacKey = stacKey;
        void fetchStacFootprints(sLat, sLon).then((res) => {
          store.stacItems = res.value?.items || [];
          if (activeRoute.kind === 'space') workspacePages.render(pageEl, 'space', store, compareBundles);
        });
      }
    }
  } else if (tab === 'signals') {
    if (!store.c2List.length || !store.ransomware.length) {
      void fetchSignalsBundle().then(({ c2Res, rwRes }) => {
        store.c2List = (c2Res.value?.c2 as typeof store.c2List) || [];
        store.ransomware = (rwRes.value?.victims as typeof store.ransomware) || [];
        if (activeRoute.kind === 'network') workspacePages.render(pageEl, 'signals', store, compareBundles);
      });
    }
    if (!workspacePages.hasDohResult()) {
      void workspacePages.runDefaultDoh(pageEl, store);
    }
  } else if (tab === 'ontology') {
    void workspacePages.ensureAutoBrief(pageEl, store);
  }
}

let cachedKvSummary: { memoryEntries: number; persistedEntries: number } = { memoryEntries: 0, persistedEntries: 0 };
const sourcesView = new SourcesView();

function renderSourcesInlineBodyOnly(): void {
  const pageEl = $('workspacePage');
  sourcesView.render(pageEl, store.capabilities, cachedKvSummary, {
    onRetryAll: () => void syncTelemetryTick(true),
    onClearCache: async () => {
      await clearCachedKvStore();
      cachedKvSummary = await getCacheStats();
      if (activeRoute.kind === 'sources') renderSourcesInlineBodyOnly();
      else updateHealthBanner();
    },
  });
}

function refreshCacheSummaryAsync(): void {
  void getCacheStats().then((stats) => {
    cachedKvSummary = stats;
    if (activeRoute.kind === 'sources') {
      renderSourcesInlineBodyOnly();
    }
    if (!$('sourcesBackdrop').classList.contains('hidden')) {
      const bodyEl = $('sourcesBody');
      bodyEl.innerHTML = renderSourceRegistryHtml(store.capabilities, cachedKvSummary);
      bindSourcesControls(bodyEl);
    }
  });
}

function bindSourcesControls(container: HTMLElement): void {
  container.querySelector('#btnRetryAllSources')?.addEventListener('click', () => {
    void syncTelemetryTick(true);
  });
  container.querySelector('#btnClearLocalCache')?.addEventListener('click', async () => {
    await clearCachedKvStore();
    cachedKvSummary = await getCacheStats();
    if (activeRoute.kind === 'sources') renderSourcesInlineBodyOnly();
    else updateHealthBanner();
  });
}

function renderSourcesInlinePage(): void {
  renderSourcesInlineBodyOnly();
  refreshCacheSummaryAsync();
}

async function syncTelemetryTick(fullRefresh = false): Promise<void> {
  if ((mapOpen || activeRoute.kind === 'space') && store.layers.sats && store.satOmms.length) {
    store.satPositions = store.satOmms
      .map((o) => propagateOmm(o, new Date()))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    syncGlobe((g) => g.updateState({ data: { sats: store.satPositions, terminatorRing: computeSolarTerminatorPolygon(new Date()).ring } }));
  }
  if ((mapOpen || activeRoute.kind === 'transport') && store.layers.flights) {
    const coords = getAnchorCoordinates(store.anchor);
    if (coords.hasCoords) {
      const res = await fetchAirspaceAround(coords.lat!, coords.lon!, 160);
      if (res.data?.aircraft) {
        const acs = (res.data.aircraft as RawAdsbAircraft[])
          .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon))
          .map(normalizeAircraftTrack);
        store.aircraft = acs;
        store.ewZones = detectGnssIntegrityZones(acs);
        syncGlobe((g) => g.updateState({ data: { flights: acs } }));
      }
    }
  }
  if (fullRefresh) {
    const streams = await fetchGlobalStreams(true);
    const norm = normalizeGlobalEvents({
      usgs: streams.quakes.data?.usgs as RawQuakeItem[],
      emsc: streams.quakes.data?.emsc as RawQuakeItem[],
      fires: streams.firms.data?.fires as RawFireItem[],
      gdacs: streams.gdacs.data?.events as RawGdacsItem[],
      eonet: streams.eonet.data?.events as RawEonetItem[],
      gdelt: streams.gdelt.data?.events as RawGdeltItem[],
      spacewx: streams.spacewx.data as RawSpaceWxPayload | null,
    });
    store.events = norm.events;
    store.evidenceMap = norm.evidence;
    if (streams.spacewx.data) store.spacewx = streams.spacewx.data;
    if (streams.markets.data) store.markets = streams.markets.data as typeof store.markets;
    if (streams.rainviewer.data) {
      store.rainviewer = {
        host: streams.rainviewer.data.host || 'https://tilecache.rainviewer.com',
        past: streams.rainviewer.data.past || [],
      };
    }
    syncGlobe((g) => g.updateState({ data: { events: filterEventsByTimeWindow(store.events, store.timeWindowHours, store.cursorUtcMs) } }));
    renderSignalsWhisper();
    updateHealthBanner();
  }
  if (activeRoute.kind === 'sources') {
    renderSourcesInlinePage();
  } else if (activeRoute.kind !== 'home' && activeRoute.kind !== 'place' && activeRoute.kind !== 'cameras') {
    workspacePages.render($('workspacePage'), activeRoute.tab, store, compareBundles);
  }
}

const palette = new CommandPalette($('cmdBackdrop'), $<HTMLInputElement>('cmdInput'), $('cmdResults'), {
  getCountries: () => Object.values(store.countriesMeta),
  getCities: () => store.cities,
  getChokepoints: () => store.chokepoints,
  getPlants: () => store.powerPlants,
  getEvents: () => store.events,
  onSelectCountry: (m) => {
    if (addCompareMode) {
      addCompareMode = false;
      addCountryToCompare(m);
    } else {
      void navigateToCountry(m);
    }
  },
  onSelectCity: (c: CityGazetteerEntry) => {
    navigateToCoordinate(c.lat, c.lon, `${c.name}, ${c.country}`, c.iso2);
    if (mapOpen) syncGlobe((g) => g.flyTo(c.lat, c.lon, 9.5, 42));
  },
  onSelectChokepoint: (cp) => {
    void navigateToChokepoint(cp);
  },
  onSelectEvent: (ev) => navigateToEvent(ev),
  onSelectCoord: (lat, lon, label, iso2) => {
    navigateToCoordinate(lat, lon, label, iso2);
    if (mapOpen) syncGlobe((g) => g.flyTo(lat, lon, 11.5, 45));
  },
  onOpenCompare: () => router.navigate('#/compare'),
  onOpenCompareCountries: (iso2s) => {
    store.compareIso2s = iso2s;
    router.navigate('#/compare');
  },
  onTraceDomain: (domain) => {
    router.navigate('#/network');
    void workspacePages.traceDomainNow($('workspacePage'), store, domain);
  },
  onOpenCamerasFiltered: (iso2, query) => {
    cctvPage.setSearchFilter(iso2, query);
    router.navigate('#/cameras');
  },
  onFilterEventsCategory: (category, place) => {
    workspacePages.setEventCategoryFilter(category || 'all');
    if (place) {
      store.anchor = { id: 'search-place', kind: 'coordinate', name: place.label, lat: place.lat, lon: place.lon };
    }
    router.navigate('#/events');
  },
  onNavigateRoute: (hash) => router.navigate(hash),
});

function buildOntologyCtx() {
  return {
    cities: store.cities,
    powerPlants: store.powerPlants,
    cables: (store.cableGeo?.features as Array<{ name?: string }>) || [],
    chokepoints: store.chokepoints,
    events: store.events,
    evidenceMap: store.evidenceMap,
    tracks: store.aircraft,
    macro: store.countryDossier.macro as {
      gdp?: { year: string; usdB: number } | null;
      comtrade?: { period: string; exportsUsdB: number; importsUsdB: number } | null;
    } | null,
    marketBrent: store.markets?.quotes?.find((q) => q.sym === 'BZ=F') || null,
    countriesMeta: store.countriesMeta,
  };
}

function updateBreadcrumb(): void {
  const segs: Array<{ label: string; onClick: () => void }> = [
    { label: 'Home', onClick: () => router.navigate('#/') },
  ];

  if (activeRoute.kind === 'place') {
    const title = store.selectedEvent?.regionLabel || store.anchor.name || activeRoute.title;
    segs.push({ label: 'Place briefing', onClick: () => {} });
    segs.push({ label: title, onClick: () => {} });
  } else if (activeRoute.kind === 'home') {
    if (store.activeLens !== 'overview') {
      const lensName = LENSES.find((l) => l.id === store.activeLens)?.label || store.activeLens;
      segs.push({ label: lensName, onClick: () => {} });
    } else {
      segs.push({ label: 'Explore', onClick: () => {} });
    }
  } else {
    segs.push({ label: activeRoute.title, onClick: () => {} });
  }

  $('crumbTrail').innerHTML = segs
    .map(
      (s, i) =>
        `<button type="button" class="crumb-seg ${i === segs.length - 1 ? 'current' : ''}" data-cseg="${i}">${s.label}</button>${i < segs.length - 1 ? '<span class="crumb-sep">&rsaquo;</span>' : ''}`,
    )
    .join('');

  $('crumbTrail').querySelectorAll('.crumb-seg').forEach((el) => {
    el.addEventListener('click', () => segs[Number((el as HTMLElement).dataset.cseg)]?.onClick());
  });
}

function renderNavigationMenus(): void {
  $('topicsMenu').innerHTML = PRIMARY_DESTINATIONS.map(
    (d) => `
      <a href="${d.hash}" class="topic-menu-item ${activeRoute.kind === d.kind ? 'active' : ''}">
        <span class="topic-menu-title">${d.label}</span>
        <span class="topic-menu-sub">${d.summary}</span>
      </a>`,
  ).join('');

  $('mobileDrawerNav').innerHTML = PRIMARY_DESTINATIONS.map(
    (d) => `
      <a href="${d.hash}" class="mobile-nav-link ${activeRoute.kind === d.kind ? 'active' : ''}">
        <span class="topic-menu-title">${d.label}</span>
        <span class="topic-menu-sub">${d.summary}</span>
      </a>`,
  ).join('');
}

const homeView = new HomeView({
  onOpenSearch: (initialQuery = '') => {
    addCompareMode = false;
    palette.open(initialQuery);
  },
  onNavigate: (hash) => router.navigate(hash),
  onSelectCountry: (meta) => void navigateToCountry(meta),
  onSelectCoord: (lat, lon, label, iso2) => navigateToCoordinate(lat, lon, label, iso2),
  onTraceDomain: (domain) => {
    router.navigate('#/network');
    void workspacePages.traceDomainNow($('workspacePage'), store, domain);
  },
  onOpenCamerasFiltered: (iso2, query) => {
    cctvPage.setSearchFilter(iso2, query);
    router.navigate('#/cameras');
  },
  onFilterEventsCategory: (category, place) => {
    workspacePages.setEventCategoryFilter(category || 'all');
    if (place) {
      store.anchor = { id: 'search-place', kind: 'coordinate', name: place.label, lat: place.lat, lon: place.lon };
    }
    router.navigate('#/events');
  },
  onSelectEvent: (ev) => navigateToEvent(ev),
  onSetLens: (id) => void setLens(id),
  onToggleMap: () => void setMapOpen(!mapOpen),
  onRetryFeeds: () => void syncTelemetryTick(true),
  onComparePreset: (iso2s) => {
    store.compareIso2s = iso2s;
    router.navigate('#/compare');
  },
});

function renderHomeIfVisible(): void {
  const pane = document.getElementById('homeExplorePane');
  if (pane && activeRoute.kind === 'home') {
    homeView.render(pane, store, { mapOpen });
  }
}

function setMenusOpen(opts: { topics?: boolean; mobile?: boolean }): void {
  if (opts.topics !== undefined) {
    $('topicsMenu').classList.toggle('hidden', !opts.topics);
    $('btnTopicsMenu').setAttribute('aria-expanded', String(opts.topics));
  }
  if (opts.mobile !== undefined) {
    $('mobileDrawer').classList.toggle('hidden', !opts.mobile);
    $('btnMobileMenu').setAttribute('aria-expanded', String(opts.mobile));
  }
}

function renderLenses(): void {
  renderHomeIfVisible();
}

async function setLens(id: LensId): Promise<void> {
  store.activeLens = id;
  renderLenses();
  updateBreadcrumb();

  const patch = {
    events: id === 'overview' || id === 'events' || id === 'climate',
    chokepoints: id === 'overview' || id === 'economy' || id === 'mobility',
    cables: id === 'overview' || id === 'infrastructure' || id === 'technology' || id === 'mobility',
    plants: id === 'infrastructure' || id === 'economy',
    buoys: id === 'mobility' || id === 'climate',
    ais: id === 'mobility',
    flights: id === 'mobility',
    sats: id === 'space',
    radar: id === 'overview' || id === 'climate',
  };
  Object.assign(store.layers, patch);
  renderLayersSheet();
  syncGlobe((g) => g.updateState({ layers: patch }));
  applyTimelineScrubber(store.radarIdx);

  if (id === 'mobility') {
    const ancCoords = getAnchorCoordinates(store.anchor);
    const center = globe ? globe.getCenter() : { lat: ancCoords.lat ?? 0, lon: ancCoords.lon ?? 0 };
    const [airRes, aisRes] = await Promise.all([
      globe || ancCoords.hasCoords ? fetchAirspaceAround(center.lat, center.lon, 160) : Promise.resolve({ data: null }),
      fetchBalticAis(),
    ]);
    if (airRes.data?.aircraft) {
      store.aircraft = (airRes.data.aircraft as RawAdsbAircraft[]).map(normalizeAircraftTrack);
      store.ewZones = detectGnssIntegrityZones(store.aircraft);
    }
    if (aisRes.data?.features) {
      store.balticAis = aisRes.data.features as typeof store.balticAis;
    }
    syncGlobe((g) => g.updateState({ data: { flights: store.aircraft, ais: store.balticAis } }));
  } else if (id === 'space' && !store.satOmms.length) {
    try {
      const r = await fetch('/api/v1/satellites?group=stations&limit=120');
      const j = await r.json();
      store.satOmms = (j.satellites || []) as OmmRecord[];
      const now = new Date();
      store.satPositions = store.satOmms.map((o) => propagateOmm(o, now)).filter((x): x is NonNullable<typeof x> => Boolean(x));
      syncGlobe((g) => g.updateState({ data: { sats: store.satPositions } }));
    } catch {}
  } else if (id === 'economy') {
    router.navigate('#/compare');
  }
}

function renderSignalsWhisper(): void {
  renderHomeIfVisible();
}

function updateSpatialArcs(lat: number, lon: number, radiusKm: number): void {
  const ctx = buildOntologyCtx();
  const g = buildInvestigationGraph({ event: store.selectedEvent, anchor: store.anchor }, ctx);
  const arcs: OverlayArc[] = [
    ...g.nearbyCities.slice(0, 3).map((c) => ({ source: [lon, lat] as [number, number], target: [c.lon, c.lat] as [number, number], label: c.name })),
    ...g.nearbyPlants.slice(0, 3).map((p) => ({ source: [lon, lat] as [number, number], target: [p.lon, p.lat] as [number, number], label: p.name })),
  ];
  pendingOverlay = {
    proximityCenter: { lat, lon, radiusKm },
    arcs,
  };
  syncGlobe((gl) => gl.updateState({ data: { proximityCenter: pendingOverlay.proximityCenter, arcs } }));
}

async function hydrateActiveAnchorDossier(expectedId: string, lat: number, lon: number, explicitIso2?: string, hintLabel = ''): Promise<void> {
  let meta = explicitIso2 ? store.countriesMeta[explicitIso2] : undefined;
  if (!meta && hintLabel) {
    const low = hintLabel.toLowerCase();
    meta = Object.values(store.countriesMeta).find((m) => low.includes(m.name.toLowerCase()));
  }
  if (!meta) {
    const nearest = store.cities
      .map((c) => ({ c, d: Math.hypot(c.lat - lat, c.lon - lon) }))
      .sort((a, b) => a.d - b.d)[0];
    if (nearest && nearest.d < 8 && store.countriesMeta[nearest.c.iso2]) {
      meta = store.countriesMeta[nearest.c.iso2];
    }
  }
  const bundleTarget: CountryMeta = meta
    ? { ...meta, lat, lon }
    : {
        iso2: 'XX',
        iso3: 'XXX',
        numCode: '000',
        name: hintLabel || 'Oceanic / Offshore Zone',
        region: 'Global',
        subregion: '',
        capital: '',
        lat,
        lon,
        incomeLevel: '',
      };

  const cleanPlace = hintLabel.split(',')[0].trim();
  const localNewsQuery =
    store.anchor.kind === 'city' && cleanPlace && meta && cleanPlace.toLowerCase() !== meta.name.toLowerCase()
      ? `${cleanPlace} ${meta.name}`
      : undefined;

  store.countryDossier = {
    macro: null,
    weather: null,
    climate: null,
    ioda: null,
    iodaStale: false,
    bgp: null,
    ixps: [],
    ixpUnavailable: false,
    news: [],
    loading: true,
  };
  renderStudio();

  const res = await fetchCountryIntelBundle(bundleTarget, localNewsQuery);
  if (res.cancelled || store.anchor.id !== expectedId) return;

  const peerFailed = Boolean(!res.peerRes.value || res.peerRes.stale || res.peerRes.value?.degraded);
  store.countryDossier = {
    macro: meta ? res.macroRes.data : null,
    macroReason: res.macroRes.error || undefined,
    weather: res.weatherRes.data,
    weatherReason: res.weatherRes.error || undefined,
    climate: res.climateRes.data,
    ioda: meta ? res.iodaRes.data : null,
    iodaStale: Boolean(res.iodaRes.stale || res.iodaRes.data?.degraded || !res.iodaRes.data),
    iodaReason: res.iodaRes.error || res.iodaRes.data?.reason || undefined,
    bgp: meta ? ((res.bgpRes.value as { latest?: Record<string, unknown> } | null)?.latest || null) : null,
    ixps: meta && !res.peerRes.value?.degraded ? (((res.peerRes.value as { ixps?: unknown[] } | null)?.ixps as typeof store.countryDossier.ixps) || []) : [],
    ixpUnavailable: Boolean(meta && peerFailed),
    ixpReason: res.peerRes.error || res.peerRes.value?.reason || undefined,
    news: res.newsRes.data?.items || [],
    loading: false,
  };
  if (meta && !store.anchor.iso2) store.anchor.iso2 = meta.iso2;
  renderStudio();
}

function activateEventState(ev: CanonicalEvent): void {
  store.selectedEvent = ev;
  const ancId = ev.id;
  store.anchor = {
    id: ancId,
    kind: 'coordinate',
    name: ev.regionLabel,
    iso2: ev.countryIso2,
    lat: ev.lat,
    lon: ev.lon,
    subtitle: `Canonical ${ev.category} cluster`,
  };
  const targetZoom = ev.category === 'spacewx' ? 3.2 : 6.0;
  pendingFly = { lat: ev.lat, lon: ev.lon, zoom: targetZoom, pitch: 34 };
  syncGlobe((g) => g.flyTo(ev.lat, ev.lon, targetZoom, 34));
  updateSpatialArcs(ev.lat, ev.lon, ev.radiusKm);
  updateBreadcrumb();
  renderStudio();
  void hydrateActiveAnchorDossier(ancId, ev.lat, ev.lon, ev.countryIso2, ev.regionLabel);
}

function navigateToEvent(ev: CanonicalEvent): void {
  activateEventState(ev);
  router.navigate(buildPlaceCoordHash(ev.lat, ev.lon, ev.regionLabel));
}

async function activateCountryState(meta: CountryMeta): Promise<void> {
  store.selectedEvent = null;
  const cov = assessTerritoryCoverage(meta);
  const hasCoords = cov.hasCoordinates;
  const ancId = `country-${meta.iso2}`;
  store.anchor = {
    id: ancId,
    kind: 'country',
    name: meta.name,
    iso2: meta.iso2,
    iso3: meta.iso3,
    numCode: meta.numCode,
    lat: hasCoords ? meta.lat : null,
    lon: hasCoords ? meta.lon : null,
    subtitle: `${meta.region} · Capital: ${meta.capital || 'Unpublished'} · ${meta.incomeLevel || 'Status unlisted'}`,
  };
  pendingCountryHighlight = meta.numCode;
  syncGlobe((g) => g.highlightCountry(meta.numCode));
  if (hasCoords) {
    const z = meta.iso2 === 'US' ? 3.6 : 4.8;
    pendingFly = { lat: meta.lat, lon: meta.lon, zoom: z, pitch: 28 };
    syncGlobe((g) => g.flyTo(meta.lat, meta.lon, z, 28));
    updateSpatialArcs(meta.lat, meta.lon, 320);
  }
  updateBreadcrumb();
  renderStudio();
  await hydrateActiveAnchorDossier(ancId, hasCoords ? meta.lat : 0, hasCoords ? meta.lon : 0, meta.iso2, meta.name);
}

async function navigateToCountry(meta: CountryMeta): Promise<void> {
  router.navigate(buildPlaceCountryHash(meta.iso2));
  await activateCountryState(meta);
}

async function activateChokepointState(cp: { portid: string; name: string; country: string; lat: number; lon: number }): Promise<void> {
  store.selectedEvent = null;
  store.chokepointSeries = [];
  store.anchor = {
    id: `cp-${cp.portid}`,
    kind: 'chokepoint',
    name: cp.name,
    lat: cp.lat,
    lon: cp.lon,
    subtitle: `IMF PortWatch Maritime Chokepoint · ${cp.country}`,
  };
  pendingFly = { lat: cp.lat, lon: cp.lon, zoom: 5.6, pitch: 35 };
  syncGlobe((g) => g.flyTo(cp.lat, cp.lon, 5.6, 35));
  updateSpatialArcs(cp.lat, cp.lon, 250);
  updateBreadcrumb();
  renderStudio();

  const tsRes = await fetchChokepointSeries(cp.portid);
  if (tsRes.value?.series && store.anchor.id === `cp-${cp.portid}`) {
    store.chokepointSeries = tsRes.value.series;
    renderStudio();
  }
}

async function navigateToChokepoint(cp: { portid: string; name: string; country: string; lat: number; lon: number }): Promise<void> {
  router.navigate(buildPlaceChokepointHash(cp.portid, cp.name));
  await activateChokepointState(cp);
}

function activateCoordinateState(lat: number, lon: number, label: string, iso2?: string): void {
  store.selectedEvent = null;
  const ancId = `pt-${lat.toFixed(2)}-${lon.toFixed(2)}`;
  const anchor: SpatialAnchor = { id: ancId, kind: 'city', name: label, iso2, lat, lon };
  store.anchor = anchor;
  pendingFly = { lat, lon, zoom: 8.5, pitch: 38 };
  updateSpatialArcs(lat, lon, 160);
  updateBreadcrumb();
  renderStudio();
  void hydrateActiveAnchorDossier(ancId, lat, lon, iso2, label);
}

function navigateToCoordinate(lat: number, lon: number, label: string, iso2?: string): void {
  activateCoordinateState(lat, lon, label, iso2);
  router.navigate(buildPlaceCoordHash(lat, lon, label));
}

function renderStudio(): void {
  document.querySelectorAll('.st-tab').forEach((b) => {
    b.classList.toggle('active', (b as HTMLElement).dataset.st === store.inspectorTab);
  });
  studio.renderHeader(store, { kicker: $('studioKicker'), title: $('studioTitle'), sub: $('studioSubtitle') }, mapOpen);
  studio.renderBody(store, $('studioBody'), { mapOpen });
}

async function hydrateCompareBundles(): Promise<void> {
  await bootBaselineReady;
  await Promise.all(
    store.compareIso2s.slice(0, 6).map(async (iso) => {
      const existing = compareBundles.get(iso);
      if (existing && existing.macro?.gdp && existing.bgpAsns != null) return;
      const meta = store.countriesMeta[iso];
      if (!meta) return;
      const res = await fetchCompareCountryBundle(meta);
      const peerVal = res.peerRes.value as { ixps?: unknown[]; degraded?: boolean } | null;
      compareBundles.set(iso, {
        meta,
        macro: res.macroRes.data as CountryAnalyticalBundle['macro'],
        powerMix: store.powerByCountry[meta.iso3] || null,
        bgpAsns: (res.bgpRes.value as { latest?: { asns_ris?: number } } | null)?.latest?.asns_ris ?? null,
        ixpCount: peerVal && !peerVal.degraded && Array.isArray(peerVal.ixps) ? peerVal.ixps.length : null,
      });
      if (activeRoute.kind === 'compare') {
        workspacePages.render($('workspacePage'), 'economy', store, compareBundles);
      }
    }),
  );
  if (!store.ecbFx.length || !store.fredMacro.length) {
    const [ecbRes, fredRes] = await fetchEcbAndFredMulti();
    if (ecbRes.data?.ecb?.length) store.ecbFx = ecbRes.data.ecb;
    if (fredRes.value?.series?.length) store.fredMacro = fredRes.value.series;
    if (!store.ecbFx.length) {
      await fetch('/api/v1/ecb')
        .then((r) => r.json())
        .then((j) => {
          store.ecbFx = j.rates || [];
        })
        .catch(() => {});
    }
    if (activeRoute.kind === 'compare') {
      workspacePages.render($('workspacePage'), 'economy', store, compareBundles);
    }
  }
}

function addCountryToCompare(meta: CountryMeta): void {
  if (!store.compareIso2s.includes(meta.iso2)) {
    store.compareIso2s = [...store.compareIso2s.slice(-5), meta.iso2];
  }
  if (activeRoute.kind === 'compare') {
    workspacePages.render($('workspacePage'), 'economy', store, compareBundles);
  }
  void hydrateCompareBundles();
}

function renderLayersSheet(): void {
  const sheet = $('layersSheet');
  const layerToggles: Array<[keyof typeof store.layers, string]> = [
    ['events', 'Clustered Global Events (USGS/FIRMS/GDACS/GDELT)'],
    ['chokepoints', 'IMF PortWatch Chokepoints (28)'],
    ['cables', 'TeleGeography Subsea Cables (714)'],
    ['plants', 'WRI Power Plants (2,600 Sample)'],
    ['radar', 'RainViewer Precipitation Radar'],
    ['terminator', 'Solar Twilight Terminator'],
    ['buoys', 'NOAA NDBC Ocean Weather Buoys'],
    ['ais', 'Digitraffic AIS (Baltic Sea Only)'],
    ['flights', 'Civil ADS-B Airspace Tracks'],
    ['sats', 'CelesTrak SGP4 Satellites'],
  ];

  sheet.innerHTML = `
    <div class="ls-group-lbl">Map Visual Mode</div>
    <div class="ls-bm-grid">
      ${[
        ['normal', 'Normal (Labels)'],
        ['night', 'Night (VIIRS)'],
        ['sat', 'Satellite z20'],
        ['terrain', '3D Terrain'],
        ['livesat', 'Live Geo Sat'],
      ]
        .map(([k, lbl]) => `<button type="button" class="bm-opt ${store.basemap === k ? 'active' : ''}" data-bm="${k}">${lbl}</button>`)
        .join('')}
    </div>
    <div class="ls-group-lbl">Spatial Overlays</div>
    ${layerToggles
      .map(
        ([k, lbl]) => `
      <label class="ls-row">
        <span>${lbl}</span>
        <input type="checkbox" data-lyr="${k}" ${store.layers[k] ? 'checked' : ''} />
      </label>`,
      )
      .join('')}
  `;

  sheet.querySelectorAll('.bm-opt').forEach((b) => {
    b.addEventListener('click', () => {
      setBasemapMode((b as HTMLElement).dataset.bm as BasemapMode);
    });
  });

  sheet.querySelectorAll('input[data-lyr]').forEach((inp) => {
    inp.addEventListener('change', (e) => {
      const el = e.target as HTMLInputElement;
      const k = el.dataset.lyr as keyof typeof store.layers;
      store.layers[k] = el.checked;
      syncGlobe((g) => g.updateState({ layers: { [k]: el.checked } }));
      if (k === 'radar') applyTimelineScrubber(store.radarIdx);
      if (el.checked && k === 'flights' && !store.aircraft.length) void setLens('mobility');
      if (el.checked && k === 'sats' && !store.satOmms.length) void setLens('space');
    });
  });
}

function applyTimelineScrubber(stepIdx: number): void {
  store.radarIdx = stepIdx;
  ($('timelineRange') as HTMLInputElement).value = String(stepIdx);
  const ratio = stepIdx / 24;
  const minCutoff = Date.now() - Math.round((1 - ratio) * store.timeWindowHours * 3600000);
  store.cursorUtcMs = minCutoff;

  const visibleEvents = filterEventsByTimeWindow(store.events, store.timeWindowHours, store.cursorUtcMs);
  syncGlobe((g) => g.updateState({ data: { events: visibleEvents } }));
  renderSignalsWhisper();

  const frames = store.rainviewer?.past || [];
  if (frames.length && store.layers.radar && store.rainviewer?.host) {
    const fIdx = Math.min(frames.length - 1, Math.round(ratio * (frames.length - 1)));
    const f = frames[fIdx];
    const url = `${store.rainviewer.host}${f.path}/256/{z}/{x}/{y}/4/1_1.png`;
    syncGlobe((g) => g.setRadarFrame(url, true));
    const frameTime = new Date(f.time * 1000).toISOString().slice(11, 16) + ' UTC';
    $('timelineReadout').textContent = stepIdx >= 24 ? `Live radar ${frameTime}` : `Radar ${frameTime} · ${store.timeWindowHours}h`;
  } else {
    syncGlobe((g) => g.setRadarFrame(null, false));
    const hrsAgo = Math.round((1 - ratio) * store.timeWindowHours);
    $('timelineReadout').textContent = hrsAgo === 0 ? `Live · ${store.timeWindowHours / 24}d window` : `T-${hrsAgo}h cursor`;
  }
}

function toggleTheme(): void {
  store.theme = store.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', store.theme);
  try {
    localStorage.setItem('reticle_theme', store.theme);
  } catch {}
  $('btnTheme').textContent = store.theme === 'dark' ? 'Light' : 'Dark';
  if (store.inspectorTab === 'graph' && activeRoute.kind === 'place') renderStudio();
}

function toggleTerrain(): void {
  store.terrainEnabled = !store.terrainEnabled;
  syncGlobe((g) => g.setTerrain(store.terrainEnabled));
  $('btnTerrain').classList.toggle('active', store.terrainEnabled);
}

async function refreshSavedInvestigations(): Promise<void> {
  store.savedInvestigations = await idbGetAll<SavedInvestigation>(INVESTIGATIONS_STORE);
  const body = $('savedBody');
  body.innerHTML = renderInvestigationsHtml(store);

  body.querySelector('#btnSaveCurrentInv')?.addEventListener('click', async () => {
    const ancCoords = getAnchorCoordinates(store.anchor);
    const cam = globe ? globe.getCenter() : { lat: ancCoords.lat ?? 0, lon: ancCoords.lon ?? 0, zoom: 2.2 };
    const inv: SavedInvestigation = {
      id: `inv-${Date.now()}`,
      title: store.selectedEvent?.title || store.anchor.name,
      notes: store.analystNotes,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      camera: { lat: cam.lat, lon: cam.lon, zoom: cam.zoom, pitch: 28, bearing: 0, projection: store.projection },
      activeLens: store.activeLens,
      timeWindowHours: store.timeWindowHours,
      anchor: store.anchor,
      selectedEventId: store.selectedEvent?.id,
      compareIso2s: [...store.compareIso2s],
      pinnedEvidenceIds: Array.from(store.evidenceMap.keys()).slice(0, 8),
    };
    await idbPut(INVESTIGATIONS_STORE, inv);
    await refreshSavedInvestigations();
  });

  body.querySelectorAll('[data-restore-inv]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inv = store.savedInvestigations.find((x) => x.id === (btn as HTMLElement).dataset.restoreInv);
      if (!inv) return;
      $('savedBackdrop').classList.add('hidden');
      store.timeWindowHours = inv.timeWindowHours;
      store.projection = inv.camera.projection;
      syncGlobe((g) => {
        g.setProjection(inv.camera.projection);
        g.flyTo(inv.camera.lat, inv.camera.lon, inv.camera.zoom, inv.camera.pitch);
      });
      pendingFly = { lat: inv.camera.lat, lon: inv.camera.lon, zoom: inv.camera.zoom, pitch: inv.camera.pitch };
      if (inv.notes) store.analystNotes = inv.notes;
      const evMatch = inv.selectedEventId ? store.events.find((e) => e.id === inv.selectedEventId) : null;
      if (evMatch) {
        navigateToEvent(evMatch);
      } else if (inv.anchor?.kind === 'country' && inv.anchor.iso2 && store.countriesMeta[inv.anchor.iso2]) {
        void navigateToCountry(store.countriesMeta[inv.anchor.iso2]);
      } else if (inv.anchor && inv.anchor.lat != null && inv.anchor.lon != null) {
        navigateToCoordinate(inv.anchor.lat, inv.anchor.lon, inv.anchor.name, inv.anchor.iso2);
      } else {
        router.navigate('#/');
      }
    });
  });

  body.querySelectorAll('[data-delete-inv]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await idbDelete(INVESTIGATIONS_STORE, (btn as HTMLElement).dataset.deleteInv!);
      await refreshSavedInvestigations();
    });
  });
}

function updateHealthBanner(): void {
  const counts = sourceRegistry.getSummaryCounts();
  const dot = $('healthDot');
  dot.className = 'status-dot' + (counts.unavailable > 0 ? ' down' : counts.stale > 0 ? ' stale' : '');
  const alerts = evaluateThresholds(store).length;
  $('healthSummary').textContent = `${counts.ok}/${counts.total} sources ok${alerts ? ` · ${alerts} alerts` : ''}`;
  if (!$('sourcesBackdrop').classList.contains('hidden')) {
    const bodyEl = $('sourcesBody');
    bodyEl.innerHTML = renderSourceRegistryHtml(store.capabilities, cachedKvSummary);
    bindSourcesControls(bodyEl);
  }
  if (activeRoute.kind === 'sources') {
    renderSourcesInlineBodyOnly();
  }
}

function applyRoute(route: ParsedRoute, opts: { fromHistory: boolean; restoreScrollY: number }): void {
  if (activeRoute.kind === 'place' && route.kind !== 'place') {
    abortCountryRequests();
  }
  activeRoute = route;
  store.activeTab = route.tab;
  document.title =
    route.kind === 'home'
      ? 'RETICLE — Global Context, Hazards, Infrastructure & Public Data'
      : `${route.title} — RETICLE`;

  setMenusOpen({ topics: false, mobile: false });
  renderNavigationMenus();

  $('homeExplorePane').classList.toggle('hidden', route.kind !== 'home');
  $('contextStudio').classList.toggle('hidden', route.kind !== 'place');
  $('workspacePage').classList.toggle('hidden', route.kind === 'home' || route.kind === 'place');

  if (route.kind === 'home') {
    store.mode = 'explore';
    cctvPage.destroy();
    renderSignalsWhisper();
    renderLenses();
  } else if (route.kind === 'place') {
    store.mode = 'investigate';
    cctvPage.destroy();
    if (route.placeKind === 'country' && route.iso2) {
      const targetIso = route.iso2;
      void bootBaselineReady.then(() => {
        const meta = store.countriesMeta[targetIso];
        if (meta && activeRoute.kind === 'place' && store.anchor.id !== `country-${meta.iso2}`) {
          void activateCountryState(meta);
        } else {
          renderStudio();
        }
      });
    } else if (route.placeKind === 'loc' && route.lat != null && route.lon != null) {
      const expectedId = `pt-${route.lat.toFixed(2)}-${route.lon.toFixed(2)}`;
      if (store.anchor.id !== expectedId) {
        void bootBaselineReady.then(() => {
          activateCoordinateState(route.lat!, route.lon!, route.label || `${route.lat!.toFixed(2)}, ${route.lon!.toFixed(2)}`);
        });
      } else {
        renderStudio();
      }
    } else if (route.placeKind === 'chokepoint' && route.portId) {
      const portId = route.portId;
      void bootBaselineReady.then(() => {
        const cp = store.chokepoints.find((x) => x.portid === portId);
        if (cp && store.anchor.id !== `cp-${portId}`) {
          void activateChokepointState(cp);
        } else {
          renderStudio();
        }
      });
    } else {
      renderStudio();
    }
  } else if (route.kind === 'sources') {
    store.mode = 'explore';
    cctvPage.destroy();
    renderSourcesInlinePage();
  } else {
    store.mode = route.kind === 'compare' ? 'comparative' : 'explore';
    hydrateWorkspaceTab(route.tab);
  }

  updateBreadcrumb();

  const targetScrollY = opts.fromHistory ? opts.restoreScrollY : 0;
  requestAnimationFrame(() => {
    window.scrollTo(0, targetScrollY);
  });
}

const router = new HashRouter({
  onRoute: (route, opts) => applyRoute(route, opts),
});

function wireEvents(): void {
  // Delegated hash link interception so normal clicks record scroll + history cleanly while middle-click works natively
  document.addEventListener('click', (e) => {
    const anchor = (e.target as HTMLElement).closest('a[href^="#/"]') as HTMLAnchorElement | null;
    if (anchor && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
      e.preventDefault();
      router.navigate(anchor.getAttribute('href') || '#/');
      return;
    }

    if (!(e.target as HTMLElement).closest('.topics-wrap')) {
      setMenusOpen({ topics: false });
    }
    if (!(e.target as HTMLElement).closest('.popover-wrap')) {
      $('layersSheet').classList.add('hidden');
    }
  });

  $('btnOmnibar').addEventListener('click', () => {
    addCompareMode = false;
    palette.open();
  });

  $('btnToggleMap').addEventListener('click', () => {
    void setMapOpen(!mapOpen);
  });
  $('btnCloseMap').addEventListener('click', () => {
    void setMapOpen(false);
  });
  $('btnPlaceShowMap').addEventListener('click', () => {
    if (mapOpen) {
      void setMapOpen(false);
      return;
    }
    const coords = getAnchorCoordinates(store.anchor);
    if (coords.hasCoords) {
      void openMapAndFlyTo(coords.lat!, coords.lon!, store.anchor.kind === 'country' ? 4.8 : 8.5, 36);
    }
  });

  $('btnTopicsMenu').addEventListener('click', () => {
    const isHidden = $('topicsMenu').classList.contains('hidden');
    setMenusOpen({ topics: isHidden });
  });
  $('btnMobileMenu').addEventListener('click', () => {
    const isHidden = $('mobileDrawer').classList.contains('hidden');
    setMenusOpen({ mobile: isHidden });
  });
  $('btnMobileSaved').addEventListener('click', async () => {
    setMenusOpen({ mobile: false });
    await refreshSavedInvestigations();
    $('savedBackdrop').classList.remove('hidden');
  });
  $('btnMobileTheme').addEventListener('click', () => {
    toggleTheme();
    setMenusOpen({ mobile: false });
  });

  $('btnAutoSync').addEventListener('click', () => {
    store.autoSyncPaused = !store.autoSyncPaused;
    $('btnAutoSync').classList.toggle('paused', store.autoSyncPaused);
    $('autoSyncText').textContent = store.autoSyncPaused ? 'Paused' : `· ${store.nextTickSec}s`;
  });

  $('btnQuickRfPick').addEventListener('click', () => {
    store.rfPoints.picking = 'a';
    void setMapOpen(true).then(() => {
      syncGlobe((g) => g.setPickCoordinateMode(true));
      $('coordReadout').textContent = 'RF Geodesic Tool: click start Point A on map';
    });
  });

  $('btnCloseSources').addEventListener('click', () => $('sourcesBackdrop').classList.add('hidden'));
  $('sourcesBackdrop').addEventListener('click', (e) => {
    if (e.target === $('sourcesBackdrop')) $('sourcesBackdrop').classList.add('hidden');
  });

  $('btnSavedInv').addEventListener('click', async () => {
    await refreshSavedInvestigations();
    $('savedBackdrop').classList.remove('hidden');
  });
  $('btnCloseSaved').addEventListener('click', () => $('savedBackdrop').classList.add('hidden'));
  $('savedBackdrop').addEventListener('click', (e) => {
    if (e.target === $('savedBackdrop')) $('savedBackdrop').classList.add('hidden');
  });

  $('btnTheme').addEventListener('click', toggleTheme);
  $('btnCloseStudio').addEventListener('click', () => router.navigate('#/'));
  $('btnPinInvestigation').addEventListener('click', async () => {
    await refreshSavedInvestigations();
    $('savedBackdrop').classList.remove('hidden');
  });

  document.querySelectorAll('.st-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.inspectorTab = (btn as HTMLElement).dataset.st as typeof store.inspectorTab;
      renderStudio();
    });
  });

  document.querySelectorAll<HTMLElement>('.seg-btn[data-basemap]').forEach((b) => {
    b.addEventListener('click', () => setBasemapMode(b.dataset.basemap as BasemapMode));
  });
  $('btnLayers').addEventListener('click', () => $('layersSheet').classList.toggle('hidden'));
  $('btnProjection').addEventListener('click', () => {
    store.projection = store.projection === 'globe' ? 'mercator' : 'globe';
    syncGlobe((g) => g.setProjection(store.projection));
    $('btnProjection').textContent = store.projection === 'globe' ? 'Globe' : 'Flat Map';
  });
  $('btnTerrain').addEventListener('click', toggleTerrain);

  $('btnOsmQuery').addEventListener('click', async () => {
    const ancCoords = getAnchorCoordinates(store.anchor);
    const c = globe ? globe.getCenter() : { lat: ancCoords.lat ?? 0, lon: ancCoords.lon ?? 0 };
    if (!globe && !ancCoords.hasCoords) {
      $('coordReadout').textContent = 'Pan the map or select a place first';
      return;
    }
    const r = await fetch(`/api/v1/overpass?south=${c.lat - 0.3}&west=${c.lon - 0.3}&north=${c.lat + 0.3}&east=${c.lon + 0.3}`);
    const j = await r.json();
    if (j.degraded) {
      $('coordReadout').textContent = 'OSM Overpass unavailable (mirror timeout)';
      return;
    }
    syncGlobe((g) => g.updateState({ data: { infraNodes: j.nodes || [] } }));
    $('coordReadout').textContent = `Mapped ${j.count || 0} OSM civil assets`;
  });

  $('btnPlayTimeline').addEventListener('click', () => {
    store.radarPlaying = !store.radarPlaying;
    $('btnPlayTimeline').innerHTML = store.radarPlaying ? '&#10074;&#10074;' : '&#9654;';
    if (timelinePlayTimer) {
      clearInterval(timelinePlayTimer);
      timelinePlayTimer = null;
    }
    if (store.radarPlaying) {
      if (store.radarIdx >= 24) store.radarIdx = 0;
      timelinePlayTimer = setInterval(() => {
        applyTimelineScrubber((store.radarIdx + 1) % 25);
      }, 950);
    }
  });

  ($('timelineRange') as HTMLInputElement).addEventListener('input', (e) => {
    applyTimelineScrubber(Number((e.target as HTMLInputElement).value));
  });

  document.querySelectorAll('.win-btn').forEach((b) => {
    b.addEventListener('click', () => {
      store.timeWindowHours = Number((b as HTMLElement).dataset.hours || 168);
      document.querySelectorAll('.win-btn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      applyTimelineScrubber(store.radarIdx);
    });
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      palette.open();
      return;
    }
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    if (e.key === '/') {
      e.preventDefault();
      palette.open();
    } else if (e.key.toLowerCase() === 'l' && mapOpen) {
      $('layersSheet').classList.toggle('hidden');
    } else if (e.key.toLowerCase() === 't') {
      toggleTheme();
    } else if (e.key === 'Escape') {
      palette.close();
      $('sourcesBackdrop').classList.add('hidden');
      $('savedBackdrop').classList.add('hidden');
      $('layersSheet').classList.add('hidden');
      setMenusOpen({ topics: false, mobile: false });
    }
  });
}

async function boot(): Promise<void> {
  const t0 = performance.now();
  document.documentElement.setAttribute('data-theme', store.theme);
  $('btnTheme').textContent = store.theme === 'dark' ? 'Light' : 'Dark';

  const tickClock = () => {
    $('utcClock').textContent = new Date().toISOString().slice(11, 16) + ' UTC';
  };
  tickClock();
  setInterval(tickClock, 15000);

  sourceRegistry.subscribe(updateHealthBanner);
  if (typeof window !== 'undefined' && window.innerWidth <= 768) {
    store.layers.cables = false;
  }

  renderNavigationMenus();
  renderLenses();
  renderLayersSheet();
  wireEvents();

  const initialRoute = router.start();
  applyRoute(initialRoute, { fromHistory: false, restoreScrollY: 0 });

  const [caps, meta, cities, plants, savedRules, savedFeedback] = await Promise.all([
    loadSourceRegistryFromServer(),
    fetch('/data/countries_meta.json').then((r) => r.json()),
    fetch('/data/cities_gazetteer.json').then((r) => r.json()),
    fetch('/data/power_plants.json').then((r) => r.json()),
    loadWatchRules<import('./types/domain').WatchRule>(),
    loadBriefFeedback<import('./types/domain').BriefFeedbackEntry>(),
  ]);

  store.capabilities = caps;
  store.countriesMeta = meta;
  store.cities = cities;
  store.powerPlants = plants.rows || [];
  store.powerByCountry = plants.byCountryFuel || {};
  store.watchRules = savedRules;
  store.briefFeedback = savedFeedback;

  // Unblock deep links (#/place/country/..., search, etc.) immediately without waiting on remote streams
  bootBaselineResolve();
  renderHomeIfVisible();
  if (activeRoute.kind === 'monitor') hydrateWorkspaceTab('ontology');

  const applyPartialEvents = (p: {
    usgs?: unknown[];
    emsc?: unknown[];
    fires?: unknown[];
    gdacs?: unknown[];
    eonet?: unknown[];
    gdelt?: unknown[];
    spacewx?: Record<string, unknown> | null;
  }) => {
    const partialNorm = normalizeGlobalEvents({
      usgs: p.usgs as RawQuakeItem[],
      emsc: p.emsc as RawQuakeItem[],
      fires: p.fires as RawFireItem[],
      gdacs: p.gdacs as RawGdacsItem[],
      eonet: p.eonet as RawEonetItem[],
      gdelt: p.gdelt as RawGdeltItem[],
      spacewx: p.spacewx as RawSpaceWxPayload | null,
    });
    store.events = partialNorm.events;
    store.evidenceMap = partialNorm.evidence;
    if (activeRoute.kind === 'events') workspacePages.render($('workspacePage'), 'events', store, compareBundles);
    else if (activeRoute.kind === 'monitor' && !$('workspacePage').contains(document.activeElement)) {
      workspacePages.render($('workspacePage'), 'ontology', store, compareBundles);
    }
    else if (activeRoute.kind === 'home') renderHomeIfVisible();
    else if (activeRoute.kind === 'place') renderStudio();
  };

  const streams = await fetchGlobalStreams(false, undefined, applyPartialEvents);
  const norm = normalizeGlobalEvents({
    usgs: streams.quakes.data?.usgs as RawQuakeItem[],
    emsc: streams.quakes.data?.emsc as RawQuakeItem[],
    fires: streams.firms.data?.fires as RawFireItem[],
    gdacs: streams.gdacs.data?.events as RawGdacsItem[],
    eonet: streams.eonet.data?.events as RawEonetItem[],
    gdelt: streams.gdelt.data?.events as RawGdeltItem[],
    spacewx: streams.spacewx.data as RawSpaceWxPayload | null,
  });

  store.events = norm.events;
  store.evidenceMap = norm.evidence;
  store.spacewx = streams.spacewx.data as Record<string, unknown> | null;
  store.rainviewer = streams.rainviewer.data
    ? { host: streams.rainviewer.data.host || 'https://tilecache.rainviewer.com', past: streams.rainviewer.data.past || [] }
    : null;
  store.buoys = (streams.buoys.data?.buoys as typeof store.buoys) || [];
  store.chokepoints = (streams.portwatch.data?.chokepoints as typeof store.chokepoints) || [];
  store.cableGeo = streams.cables.data as typeof store.cableGeo;
  store.markets = (streams.markets.data as typeof store.markets) || {
    quotes: [],
    fredBrent: [],
    degraded: true,
    rateLimited: streams.markets.error?.includes('429') || false,
    reason: streams.markets.error || 'Market quotes temporarily unavailable',
  };
  store.kevs = (streams.kev.data?.latest as typeof store.kevs) || [];
  store.arxivPapers = (streams.arxiv.data?.papers as typeof store.arxivPapers) || [];

  syncGlobe((g) => {
    g.updateState({
      data: {
        plants: store.powerPlants,
        events: filterEventsByTimeWindow(store.events, store.timeWindowHours, store.cursorUtcMs),
        chokepoints: store.chokepoints,
        buoys: store.buoys,
        cableGeo: store.cableGeo,
        terminatorRing: computeSolarTerminatorPolygon(new Date()).ring,
      },
    });
  });

  applyTimelineScrubber(24);
  renderSignalsWhisper();
  updateHealthBanner();

  if (activeRoute.kind === 'sources') {
    renderSourcesInlinePage();
  } else if (activeRoute.kind !== 'home' && activeRoute.kind !== 'place') {
    hydrateWorkspaceTab(activeRoute.tab);
  }

  store.perfMetrics.bootMs = Math.round(performance.now() - t0);

  let tickCycle = 0;
  setInterval(() => {
    if (store.autoSyncPaused) return;
    if ((mapOpen || activeRoute.kind === 'transport') && store.layers.flights && store.aircraft.length && tickCycle % 2 === 0) {
      const dtHrs = 2 / 3600;
      store.aircraft = store.aircraft.map((a) => {
        const km = a.speedKt * 1.852 * dtHrs;
        const rad = (a.heading * Math.PI) / 180;
        const dLat = (km * Math.cos(rad)) / 111.32;
        const dLon = (km * Math.sin(rad)) / (111.32 * Math.max(0.2, Math.cos((a.lat * Math.PI) / 180)));
        return { ...a, lat: Number((a.lat + dLat).toFixed(4)), lon: Number((a.lon + dLon).toFixed(4)) };
      });
      if (mapOpen) syncGlobe((g) => g.updateState({ data: { flights: store.aircraft } }));
    }
    store.nextTickSec--;
    if (store.nextTickSec <= 0) {
      store.nextTickSec = 30;
      tickCycle++;
      void syncTelemetryTick(tickCycle % 3 === 0);
    }
    $('autoSyncText').textContent = `· ${store.nextTickSec}s`;
  }, 1000);
}

void boot();
