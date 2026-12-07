import type {
  BasemapMode,
  BriefFeedbackEntry,
  CanonicalEvent,
  CityGazetteerEntry,
  CountryMeta,
  EvidenceRecord,
  LensId,
  PowerPlantTuple,
  SavedInvestigation,
  SpatialAnchor,
  TopTabId,
  VerifiedCameraRecord,
  WatchRule,
  WorkspaceMode,
} from '../types/domain';
import type { DecodedCountry } from '../core/geo';
import type { NormalizedAirTrack, GnssIntegrityZone } from '../core/mobility';
import type { OmmRecord, PropagatedSatellite } from '../core/orbital';

export interface AppState {
  activeTab: TopTabId;
  mode: WorkspaceMode;
  activeLens: LensId;
  inspectorTab: 'overview' | 'chronology' | 'graph' | 'brief';
  projection: 'globe' | 'mercator';
  terrainEnabled: boolean;
  theme: 'dark' | 'light';
  basemap: BasemapMode;
  autoSyncPaused: boolean;
  nextTickSec: number;
  lastLiveSatSyncIso: string | null;
  satGroup: 'stations' | 'visual' | 'resource' | 'active';
  layers: {
    events: boolean;
    chokepoints: boolean;
    cables: boolean;
    plants: boolean;
    buoys: boolean;
    ais: boolean;
    flights: boolean;
    sats: boolean;
    radar: boolean;
    terminator: boolean;
    cams: boolean;
  };
  timeWindowHours: number; // 24 | 168 (7d) | 720 (30d)
  cursorUtcMs: number;
  radarIdx: number;
  radarPlaying: boolean;

  countries: DecodedCountry[];
  countriesMeta: Record<string, CountryMeta>;
  cities: CityGazetteerEntry[];
  powerPlants: PowerPlantTuple[];
  powerByCountry: Record<string, { totalMw: number; count: number; fuels: Record<string, number> }>;

  anchor: SpatialAnchor;
  selectedEvent: CanonicalEvent | null;
  compareIso2s: string[];

  events: CanonicalEvent[];
  evidenceMap: Map<string, EvidenceRecord>;
  rainviewer: { host: string; past: Array<{ time: number; path: string }> } | null;
  buoys: Array<{ stn: string; lat: number; lon: number; windMs: number | null; waveM: number | null; pressHpa: number | null; seaTempC: number | null }>;
  balticAis: Array<{ mmsi?: number; geometry?: { coordinates: [number, number] }; properties?: { sog?: number; cog?: number } }>;
  chokepoints: Array<{ portid: string; name: string; country: string; iso3: string; continent: string; lat: number; lon: number }>;
  chokepointSeries: Array<{ date: string; nTotal: number; nCargo: number; nTanker: number; capacity: number }>;
  selectedPortId: string;
  cableGeo: { type: string; features: unknown[] } | null;
  markets: {
    quotes: Array<{ sym: string; label: string; unit: string; price: number; chgPct: number; series: number[] }>;
    fredBrent: Array<{ date: string; val: number }>;
    degraded?: boolean;
    rateLimited?: boolean;
    reason?: string;
  } | null;
  fredMacro: Array<{ id: string; points: Array<{ date: string; val: number }> }>;
  ecbFx: Array<{ date: string; usdPerEur: number }>;
  spacewx: Record<string, unknown> | null;
  satOmms: OmmRecord[];
  satPositions: PropagatedSatellite[];
  launches: Array<{
    id?: string;
    name?: string;
    window_start?: string;
    net?: string;
    status?: { name?: string };
    pad?: { location?: { name?: string }; latitude?: string; longitude?: string };
    rocket?: { configuration?: { name?: string } };
  }>;
  stacItems: Array<{ id?: string; datetime?: string; cloudCover?: number; preview?: string; bbox?: number[]; mgrs?: string }>;
  aircraft: NormalizedAirTrack[];
  ewZones: GnssIntegrityZone[];
  metars: Array<{ icaoId?: string; rawOb?: string; temp?: number; wspd?: number; wdir?: number; fltcat?: string }>;
  kevs: Array<{ cveID: string; vendorProject: string; vulnerabilityName: string }>;
  c2List: Array<{ ip?: string; port?: number; malware?: string; country?: string; first_seen?: string }>;
  ransomware: Array<{ post_title?: string; victim?: string; group_name?: string; published?: string; discovered?: string; country?: string; activity?: string }>;
  arxivPapers: Array<{ title: string; published: string; link: string; category: string }>;
  arxivTopic: string;
  rfPoints: {
    picking: 'a' | 'b' | null;
    a: { lat: number; lon: number; label: string } | null;
    b: { lat: number; lon: number; label: string } | null;
    elevationsM: number[];
    distanceKm: number;
    bearingDeg: number;
    losClear: boolean;
    fsplDb: number;
    maxFresnelM: number;
    error?: string;
  };

  // Selected Country Active Telemetry
  countryDossier: {
    macro: Record<string, unknown> | null;
    macroReason?: string;
    weather: Record<string, unknown> | null;
    weatherReason?: string;
    climate: Record<string, unknown> | null;
    ioda: { degraded?: boolean; reason?: string; events?: unknown[]; signals?: unknown[] } | null;
    iodaStale: boolean;
    iodaReason?: string;
    bgp: Record<string, unknown> | null;
    ixps: Array<{ name: string; city: string; country: string; netCount: number }>;
    ixpUnavailable?: boolean;
    ixpReason?: string;
    news: Array<{ title: string; link: string; pubDate: string; source: string }>;
    loading?: boolean;
  };

  // Independent Global Network & Country Diagnostics State (never auto-pinned to India)
  unitSystem: 'metric' | 'imperial';
  networkCountryIso2: string | null;
  networkDossier: {
    iso2: string | null;
    loading: boolean;
    ioda: { degraded?: boolean; reason?: string; events?: unknown[]; signals?: unknown[] } | null;
    iodaReason?: string;
    bgp: Record<string, unknown> | null;
    ixps: Array<{ name: string; city: string; country: string; netCount: number }>;
    ixpUnavailable?: boolean;
    ixpReason?: string;
  };

  // Lazy Optional Verified Public Cameras (NEVER loaded at startup)
  lazyCamerasLoaded: boolean;
  lazyCameras: VerifiedCameraRecord[];
  cameraStats: {
    total: number;
    purgedYoutubeCount?: number;
    purgedUnverifiedCommunityCount?: number;
    countryCounts: Record<string, number>;
    statusCounts?: Record<string, number>;
  };

  // Persistence & Capabilities
  capabilities: { postgresConfigured: boolean; aiProviders: { geminiEnv?: boolean; groqEnv: boolean; openrouterEnv: boolean; keylessRouter?: string } };
  savedInvestigations: SavedInvestigation[];
  watchRules: WatchRule[];
  briefFeedback: BriefFeedbackEntry[];
  analystNotes: string;
  degradedNotices: Array<{ sourceId: string; message: string; staleAt?: string }>;
  perfMetrics: { bootMs: number; lastRenderMs: number; fps: number };
}

export function createInitialState(): AppState {
  return {
    activeTab: 'earth',
    mode: 'explore',
    activeLens: 'overview',
    inspectorTab: 'overview',
    projection: 'globe',
    terrainEnabled: false,
    theme: (typeof localStorage !== 'undefined' && (localStorage.getItem('reticle_theme') as 'dark' | 'light')) || 'dark',
    basemap: 'sat',
    autoSyncPaused: false,
    nextTickSec: 30,
    lastLiveSatSyncIso: null,
    satGroup: 'visual',
    layers: {
      events: true,
      chokepoints: true,
      cables: true,
      plants: false,
      buoys: false,
      ais: false,
      flights: false,
      sats: false,
      radar: true,
      terminator: true,
      cams: false, // Strict optional secondary layer
    },
    timeWindowHours: 168,
    cursorUtcMs: Date.now(),
    radarIdx: 12,
    radarPlaying: false,

    countries: [],
    countriesMeta: {},
    cities: [],
    powerPlants: [],
    powerByCountry: {},

    anchor: {
      id: 'global',
      kind: 'global',
      name: 'Worldwide (no place selected)',
      lat: null,
      lon: null,
      subtitle: 'Search or choose any country, city, or maritime corridor globally',
    },
    selectedEvent: null,
    compareIso2s: ['US', 'DE', 'JP'],

    events: [],
    evidenceMap: new Map(),
    rainviewer: null,
    buoys: [],
    balticAis: [],
    chokepoints: [],
    chokepointSeries: [],
    selectedPortId: 'chokepoint1',
    cableGeo: null,
    markets: null,
    fredMacro: [],
    ecbFx: [],
    spacewx: null,
    satOmms: [],
    satPositions: [],
    launches: [],
    stacItems: [],
    aircraft: [],
    ewZones: [],
    metars: [],
    kevs: [],
    c2List: [],
    ransomware: [],
    arxivPapers: [],
    arxivTopic: 'cat:cs.CR OR cat:physics.geo-ph',
    rfPoints: {
      picking: null,
      a: null,
      b: null,
      elevationsM: [],
      distanceKm: 0,
      bearingDeg: 0,
      losClear: true,
      fsplDb: 0,
      maxFresnelM: 0,
    },

    countryDossier: {
      macro: null,
      weather: null,
      climate: null,
      ioda: null,
      iodaStale: false,
      bgp: null,
      ixps: [],
      ixpUnavailable: false,
      news: [],
      loading: false,
    },

    unitSystem: 'metric',
    networkCountryIso2: null,
    networkDossier: {
      iso2: null,
      loading: false,
      ioda: null,
      bgp: null,
      ixps: [],
      ixpUnavailable: false,
    },

    lazyCamerasLoaded: false,
    lazyCameras: [],
    cameraStats: { total: 0, countryCounts: {} },

    capabilities: { postgresConfigured: false, aiProviders: { groqEnv: false, openrouterEnv: false, keylessRouter: 'pollinations' } },
    savedInvestigations: [],
    watchRules: [],
    briefFeedback: [],
    analystNotes: (typeof localStorage !== 'undefined' && localStorage.getItem('reticle_notes')) || '',
    degradedNotices: [],
    perfMetrics: { bootMs: 0, lastRenderMs: 0, fps: 0 },
  };
}

type Listener = (s: AppState) => void;
const listeners = new Set<Listener>();
export const store: AppState = createInitialState();

export function notifyStore(): void {
  for (const fn of listeners) fn(store);
}

export function subscribeStore(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
