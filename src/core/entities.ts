/**
 * LATTICE Conceptual Domain Model — 21 Formal Spatial & Provenance Objects (Workstream 14)
 *
 * Separates identity from observations, raw records from normalized entities,
 * source facts from derived indicators, and AI interpretation from evidence.
 */

import type {
  CanonicalEpistemicKind,
  CanonicalEvent,
  CountryMeta,
  EvidenceRecord,
  FreshnessClass,
  SpatialAnchor,
  VerifiedCameraRecord,
} from '../types/domain';
import { normalizeEpistemicKind } from './model';

export type LatticeEnvironmentId =
  | 'explore'
  | 'investigate'
  | 'compare'
  | 'markets'
  | 'monitor'
  | 'threat'
  | 'saved';

export type LatticePerspectiveId =
  | 'global_overview'
  | 'events_crises'
  | 'economy_trade'
  | 'mobility_oceans'
  | 'aviation'
  | 'energy_grid'
  | 'telecom_digital'
  | 'space_earth_obs'
  | 'climate_hazards'
  | 'cities_urban'
  | 'industry_infra'
  | 'public_cameras'
  | 'geopolitics_news';

export interface AdministrativeArea {
  id: string;
  level: 'country' | 'admin1' | 'admin2' | 'disputed';
  name: string;
  iso2?: string;
  iso3?: string;
  parentAreaId?: string;
  boundarySource: string;
  boundaryDate: string;
  disputed?: boolean;
  disputeNote?: string;
}

export interface InfrastructureAsset {
  id: string;
  assetKind: 'power_plant' | 'substation' | 'cable_landing' | 'ixp' | 'port' | 'airport' | 'water' | 'industrial' | 'bridge_tunnel';
  name: string;
  lat: number | null;
  lon: number | null;
  countryIso2?: string;
  operator?: string;
  capacity?: string;
  accuracy: 'verified_record' | 'approximate_mapped' | 'derived_estimate';
  sourceId: string;
  observedDate?: string;
}

export interface TransportAsset {
  id: string;
  mode: 'aviation' | 'maritime' | 'rail' | 'road';
  identifier: string;
  label: string;
  countryIso2?: string;
  hubCode?: string;
  lat: number | null;
  lon: number | null;
}

export interface AircraftObservation {
  id: string;
  transportAssetId: string;
  callsign: string;
  lat: number;
  lon: number;
  altitudeFt: number | null;
  speedKt: number | null;
  headingDeg: number | null;
  nacp: number | null;
  observedAt: string;
  freshness: 'near_realtime' | 'historical';
  sourceId: string;
}

export interface VesselObservation {
  id: string;
  transportAssetId: string;
  mmsi: string;
  name?: string;
  vesselType?: string;
  lat: number;
  lon: number;
  sogKt: number | null;
  cogDeg: number | null;
  observedAt: string;
  coverageRegion: string;
  freshness: 'near_realtime' | 'historical';
  sourceId: string;
}

export interface GlobalEvent {
  id: string;
  category: CanonicalEvent['category'];
  title: string;
  lat: number;
  lon: number;
  radiusKm: number;
  countryIso2?: string;
  regionLabel: string;
  eventTime: string;
  ingestionTime: string;
  epistemicKind: CanonicalEpistemicKind;
  evidenceIds: string[];
  uncertainties: string[];
}

export interface EnvironmentalObservation {
  id: string;
  variable: 'temperature' | 'precipitation' | 'wind' | 'aqi' | 'sea_wave' | 'solar_kp' | 'cloud_cover';
  value: number | null;
  unit: string;
  lat: number;
  lon: number;
  observedAt: string;
  isForecastOrModel: boolean;
  sourceId: string;
}

export interface EconomicIndicator {
  id: string;
  countryIso2: string;
  indicatorCode: string;
  label: string;
  value: number | null;
  unit: string;
  reportingPeriod: string;
  freshness: 'delayed' | 'periodic' | 'historical';
  sourceId: string;
  unavailableReason?: string;
}

export interface NetworkAsset {
  id: string;
  kind: 'asn' | 'ixp' | 'submarine_cable' | 'domain_record';
  name: string;
  countryIso2?: string;
  identifiers: string[];
  lat: number | null;
  lon: number | null;
  relationshipType: 'physical_infrastructure' | 'logical_routing';
  sourceId: string;
}

export interface SatelliteObservation {
  id: string;
  sensor: 'sentinel2_stac' | 'celestrak_sgp4' | 'viirs_gibs';
  label: string;
  acquisitionTime: string;
  resolutionMeters?: number;
  cloudCoverPct?: number;
  isPredictedOrbit: boolean;
  previewUrl?: string | null;
  sourceId: string;
}

export type CameraEndpoint = VerifiedCameraRecord;

export interface SourceRecord {
  id: string;
  name: string;
  tier: 'open' | 'free_key' | 'free_tier' | 'regional' | 'delayed' | 'historical' | 'restricted';
  coverage: 'global' | 'regional';
  updateFrequency: string;
  license: string;
  attribution: string;
  docsUrl: string;
  corsRestricted: boolean;
  requiresServerProxy: boolean;
  knownGaps: string;
  lastTestedAt: string | null;
}

export interface Relationship {
  id: string;
  fromEntityId: string;
  toEntityId: string;
  relation: 'LOCATED_IN' | 'CORROBORATED_BY' | 'PROXIMATE_TO' | 'CONNECTED_TO' | 'DISRUPTS' | 'REPORTED_BY';
  directed: boolean;
  explanation: string;
  evidenceIds: string[];
}

export interface TimeSeriesPoint {
  timestampUtc: string;
  value: number | null;
}

export interface TimeSeries {
  id: string;
  entityId: string;
  metric: string;
  unit: string;
  cadence: string;
  sourceId: string;
  points: TimeSeriesPoint[];
}

export interface Alert {
  id: string;
  ruleId: string;
  title: string;
  reason: string;
  severity: 'low' | 'elevated' | 'high';
  triggeredAt: string;
  evidenceIds: string[];
  muted: boolean;
}

export interface SavedView {
  id: string;
  name: string;
  environment: LatticeEnvironmentId;
  perspective: LatticePerspectiveId;
  center: [number, number];
  zoom: number;
  timeWindowHours: number;
  anchor: SpatialAnchor;
  createdAt: string;
}

export interface Annotation {
  id: string;
  targetEntityId: string;
  targetKind: 'place' | 'event' | 'asset' | 'coordinate';
  authorNote: string;
  createdAt: string;
  updatedAt: string;
}

export interface Investigation {
  id: string;
  title: string;
  savedView: SavedView;
  selectedEntityIds: string[];
  evidenceIds: string[];
  annotations: Annotation[];
  createdAt: string;
  updatedAt: string;
}

export interface EntityValidationResult {
  valid: boolean;
  missingFields: string[];
  hasIncompleteData: boolean;
}

export function validateConceptualEntity(
  kind: 'event' | 'camera' | 'economic' | 'infrastructure' | 'evidence',
  record: Record<string, unknown>,
): EntityValidationResult {
  const requiredByKind: Record<string, string[]> = {
    event: ['id', 'title', 'lat', 'lon', 'epistemicKind'],
    camera: ['id', 'label', 'countryIso2', 'operator', 'officialSourceUrl', 'status', 'lastCheckedAt'],
    economic: ['id', 'countryIso2', 'indicatorCode', 'sourceId'],
    infrastructure: ['id', 'assetKind', 'name', 'sourceId'],
    evidence: ['id', 'sourceId', 'sourceName', 'epistemicKind', 'observedAt'],
  };

  const req = requiredByKind[kind] || [];
  const missingFields = req.filter((f) => record[f] == null || record[f] === '');
  const hasIncompleteData =
    record.value === null ||
    record.lat === null ||
    record.lon === null ||
    Boolean(record.unavailableReason);

  return {
    valid: missingFields.length === 0,
    missingFields,
    hasIncompleteData,
  };
}

export function administrativeAreaFromCountry(meta: CountryMeta): AdministrativeArea {
  return {
    id: `admin-${meta.iso2}`,
    level: 'country',
    name: meta.name,
    iso2: meta.iso2,
    iso3: meta.iso3,
    boundarySource: 'Natural Earth 110m Admin-0 / World Atlas TopoJSON',
    boundaryDate: '2024',
    disputed: meta.iso2 === 'PS' || meta.iso2 === 'TW' || meta.iso2 === 'EH' || meta.iso2 === 'XK',
    disputeNote:
      meta.iso2 === 'TW' || meta.iso2 === 'PS' || meta.iso2 === 'EH' || meta.iso2 === 'XK'
        ? 'International status or borders subject to regional dispute; rendered for neutral geographic reference.'
        : undefined,
  };
}

export function globalEventFromCanonical(ev: CanonicalEvent, fetchedAt?: string): GlobalEvent {
  return {
    id: ev.id,
    category: ev.category,
    title: ev.title,
    lat: ev.lat,
    lon: ev.lon,
    radiusKm: ev.radiusKm,
    countryIso2: ev.countryIso2,
    regionLabel: ev.regionLabel,
    eventTime: ev.firstObservedAt,
    ingestionTime: fetchedAt || ev.lastUpdatedAt,
    epistemicKind: normalizeEpistemicKind(ev.epistemicKind),
    evidenceIds: [...ev.evidenceIds],
    uncertainties: [...ev.uncertainties],
  };
}

export type { EvidenceRecord, FreshnessClass, SpatialAnchor };
