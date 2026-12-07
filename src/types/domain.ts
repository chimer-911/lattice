export type FreshnessClass =
  | 'live'
  | 'near_realtime'
  | 'delayed'
  | 'periodic'
  | 'historical'
  | 'model';

export type CanonicalEpistemicKind =
  | 'official_update'
  | 'direct_observation'
  | 'reported_by_media'
  | 'model_estimate'
  | 'historical_data'
  | 'unverified'
  | 'unavailable';

export type LegacyEpistemicKind =
  | 'observation'
  | 'official_report'
  | 'media_report'
  | 'model_reanalysis'
  | 'derived_calc'
  | 'gap';

export type EpistemicKind = CanonicalEpistemicKind | LegacyEpistemicKind;

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface ConfidenceAssessment {
  tier: ConfidenceLevel;
  basis: string;
  limitations: string[];
}

export interface Place {
  id: string;
  kind: 'country' | 'city' | 'region' | 'port' | 'coordinate';
  name: string;
  alternateNames?: string[];
  countryIso2?: string;
  countryName?: string;
  region?: string;
  lat: number | null;
  lon: number | null;
  coverageNote?: string;
}

export interface EventOrObservation {
  id: string;
  category: 'seismic' | 'wildfire' | 'disaster' | 'maritime' | 'geopolitics' | 'spacewx' | 'network';
  title: string;
  status: 'ongoing' | 'advisory' | 'reviewing' | 'historical';
  epistemicKind: CanonicalEpistemicKind;
  confidence: ConfidenceAssessment;
  scaleMetric?: { label: string; value: string };
  placeName: string;
  countryIso2?: string;
  lat: number;
  lon: number;
  radiusKm: number;
  firstObservedAt: string;
  lastUpdatedAt: string;
  sources: string[];
  evidenceIds: string[];
  uncertainties: string[];
}

export interface AssetOrSystem {
  id: string;
  kind: 'power_plant' | 'substation' | 'port' | 'airport' | 'cable' | 'camera' | 'network_node';
  name: string;
  owner?: string;
  status: 'active' | 'degraded' | 'unavailable' | 'historical';
  epistemicKind: CanonicalEpistemicKind;
  lat: number;
  lon: number;
  countryIso2?: string;
  capacityLabel?: string;
  updatedAt?: string;
}

export interface Organization {
  id: string;
  name: string;
  kind: 'agency' | 'utility' | 'registry' | 'asn_operator' | 'publisher';
  countryIso2?: string;
  websiteUrl?: string;
  license?: string;
}

export interface IndicatorSeries {
  id: string;
  label: string;
  unit: string;
  countryIso2?: string;
  periodLabel: string;
  value: number | null;
  previousValue?: number | null;
  status: 'available' | 'stale' | 'unavailable';
  unavailableReason?: string;
  epistemicKind: CanonicalEpistemicKind;
  sourceName: string;
  updatedAt: string | null;
  points: Array<{ label: string; value: number }>;
}

export interface SavedBrief {
  id: string;
  title: string;
  summaryText: string;
  notes: string;
  geographicScope: string;
  timeWindowLabel: string;
  createdAt: string;
  updatedAt: string;
  citedEvidenceIds: string[];
  unverifiedWarnings: string[];
  place?: Place;
}

export interface SourceDefinition {
  id: string;
  name: string;
  owner: string;
  coverage: 'global' | 'regional';
  coverageNote: string;
  frequency: string;
  freshness: FreshnessClass;
  epistemicKind: EpistemicKind;
  license: string;
  attribution: string;
  authRequired: boolean;
  rateLimit: string;
  url: string;
  limitations: string;
}

export interface SourceHealthState {
  sourceId: string;
  status: 'ok' | 'stale' | 'unavailable' | 'idle';
  lastUpdatedAt: string | null;
  latencyMs: number | null;
  recordCount: number | null;
  reason?: string;
}

export interface ApiMetaEnvelope {
  sourceId: string;
  owner?: string;
  license?: string;
  epistemicKind: EpistemicKind;
  freshness: FreshnessClass;
  fetchedAt: string;
  dataTimestamp?: string;
  cached?: boolean;
  degraded?: boolean;
  reason?: string;
}

export interface ApiResponseEnvelope<T> {
  ok: boolean;
  data: T;
  meta: ApiMetaEnvelope;
}

export type WorkspaceMode = 'explore' | 'investigate' | 'comparative';

export type TopTabId =
  | 'earth'
  | 'events'
  | 'economy'
  | 'mobility'
  | 'space'
  | 'signals'
  | 'cctv'
  | 'ontology';

export type BasemapMode = 'normal' | 'night' | 'sat' | 'terrain' | 'livesat';

export type VerifiedCameraCategory =
  | 'Road/Traffic'
  | 'Weather/Mountain'
  | 'Port/Maritime'
  | 'City Plaza';

export type VerifiedCameraStatus =
  | 'verified_working'
  | 'temporarily_unavailable'
  | 'access_restricted'
  | 'unsupported_format';

export interface VerifiedCameraRecord {
  id: string;
  label: string;
  region: string;
  countryIso2: string;
  countryName: string;
  lat: number;
  lon: number;
  category: VerifiedCameraCategory;
  purposeNote: string;
  operator: string;
  officialSourceUrl: string;
  licenseTerms: string;
  accessMethod: 'direct_https' | 'proxied_media' | 'portal_redirect';
  format: 'mp4' | 'hls' | 'mjpeg' | 'jpg';
  streamUrl: string;
  corsPlayable: boolean;
  status: VerifiedCameraStatus;
  httpStatus?: number | null;
  lastCheckedAt: string;
}

export interface CameraAgencySummary {
  operator: string;
  countryIso2: string;
  officialSourceUrl: string;
  licenseTerms: string;
  totalCameras: number;
  workingCameras: number;
}

export interface CameraRegistryDocument {
  generatedAt: string;
  schemaVersion: number;
  summary: {
    totalRawScanned: number;
    purgedYoutubeCount: number;
    purgedUnverifiedCommunityCount: number;
    totalRetained: number;
    probeSamplesChecked: number;
    countryCounts: Record<string, number>;
    statusCounts: Record<string, number>;
    categoryCounts: Record<string, number>;
  };
  agencies: CameraAgencySummary[];
  cameras: VerifiedCameraRecord[];
}

export interface CameraRecord {
  id: string;
  name: string;
  city: string;
  country: string;
  iso2: string;
  lat: number;
  lon: number;
  url: string;
  kind: 'hls' | 'mp4' | 'jpg' | 'mjpeg' | 'ytlive' | string;
  cat: string;
  agency: string;
}

export type CameraTuple = [
  id: string,
  name: string,
  city: string,
  country: string,
  iso2: string,
  lat: number,
  lon: number,
  url: string,
  kind: string,
  cat: string,
  agency: string,
];

export type LensId =
  | 'overview'
  | 'events'
  | 'economy'
  | 'mobility'
  | 'infrastructure'
  | 'climate'
  | 'space'
  | 'technology';

export interface SpatialAnchor {
  id: string;
  kind: 'global' | 'country' | 'city' | 'chokepoint' | 'facility' | 'coordinate' | 'airport' | 'buoy';
  name: string;
  iso2?: string;
  iso3?: string;
  numCode?: string;
  lat: number | null;
  lon: number | null;
  subtitle?: string;
  metadata?: Record<string, unknown>;
}

export interface CanonicalEvent {
  id: string;
  category: 'seismic' | 'wildfire' | 'disaster' | 'maritime' | 'geopolitics' | 'spacewx' | 'network';
  title: string;
  status: 'ongoing' | 'advisory' | 'easing' | 'historical';
  confidence: ConfidenceLevel;
  severity: number; // 0..100 normalized
  lat: number;
  lon: number;
  radiusKm: number;
  countryIso2?: string;
  regionLabel: string;
  firstObservedAt: string;
  lastUpdatedAt: string;
  sourceIds: string[];
  epistemicKind: EpistemicKind;
  freshness: FreshnessClass;
  evidenceIds: string[];
  uncertainties: string[];
  metrics: Record<string, string | number>;
}

export interface EvidenceRecord {
  id: string;
  sourceId: string;
  sourceName: string;
  epistemicKind: EpistemicKind;
  freshness: FreshnessClass;
  observedAt: string;
  fetchedAt: string;
  url?: string;
  summary: string;
  license?: string;
}

export interface OntologyEdge {
  from: string;
  to: string;
  relation:
    | 'LOCATED_IN'
    | 'CORROBORATED_BY'
    | 'PROXIMATE_TO'
    | 'DISRUPTS_CORRIDOR'
    | 'EXPOSED_TRADE'
    | 'AFFECTS_INFRA'
    | 'RESEARCH_TOPIC';
  label: string;
  evidenceId?: string;
}

export interface OntologyNode {
  id: string;
  lane: 0 | 1 | 2 | 3; // 0: Event/Focus, 1: Geography/Corridor, 2: Connected System, 3: Provenance Evidence
  kind: 'event' | 'region' | 'infra' | 'macro' | 'space' | 'telecom' | 'evidence' | 'research';
  title: string;
  subtitle: string;
  lat?: number;
  lon?: number;
  iso2?: string;
  statusColor: 'accent' | 'sage' | 'ochre' | 'vermilion' | 'violet' | 'muted';
  anchor?: SpatialAnchor;
  event?: CanonicalEvent;
  evidence?: EvidenceRecord;
}

export interface CountryMeta {
  iso2: string;
  iso3: string;
  numCode: string;
  name: string;
  region: string;
  subregion: string;
  capital: string;
  lat: number;
  lon: number;
  incomeLevel: string;
  camCount?: number;
}

export interface CityGazetteerEntry {
  name: string;
  iso2: string;
  country: string;
  pop: number;
  lat: number;
  lon: number;
}

export type PowerPlantTuple = [
  name: string,
  iso3: string,
  fuel: string,
  mw: number,
  lat: number,
  lon: number,
  owner: string,
];

export interface SavedInvestigation {
  id: string;
  title: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  camera: { lat: number; lon: number; zoom: number; pitch: number; bearing: number; projection: 'globe' | 'mercator' };
  activeLens: LensId;
  timeWindowHours: number;
  anchor?: SpatialAnchor;
  selectedEventId?: string;
  compareIso2s?: string[];
  pinnedEvidenceIds: string[];
}

export type WatchCadence = 'manual' | '15m' | 'hourly';

export interface WatchRule {
  id: string;
  name: string;
  countryIso2: string;
  keyword: string;
  category: 'all' | 'seismic' | 'disaster' | 'wildfire' | 'cyber' | 'spacewx';
  minSeverity: number;
  cadence: WatchCadence;
  paused: boolean;
  createdAt: string;
  lastEvaluatedAt: string | null;
}

export interface WatchRuleMatch {
  id: string;
  ruleId: string;
  title: string;
  detail: string;
  observedAt: string;
  epistemicKind: EpistemicKind;
  severity: number;
  event?: CanonicalEvent;
}

export interface BriefFeedbackEntry {
  id: string;
  createdAt: string;
  scope: string;
  provider: string;
  reason: string;
  comment: string;
  excerpt: string;
}
