import type { CountryMeta, VerifiedCameraRecord } from '../types/domain';

export type LiveStreamProtocol = 'hls' | 'dash';

export type LivePlaybackHealth =
  | 'LIVE'
  | 'CONNECTING'
  | 'BUFFERING'
  | 'RECONNECTING'
  | 'OFFLINE'
  | 'ACCESS RESTRICTED'
  | 'PROVIDER ERROR'
  | 'UNAVAILABLE';

export type LiveAuthorizationType =
  | 'public_open_government'
  | 'public_civic_broadcast'
  | 'partner_authorized'
  | 'restricted_internal';

export type PermittedProcessingUsage =
  | 'display_only'
  | 'display_and_frame_analysis'
  | 'authorized_incident_review';

export interface LiveVideoSource {
  sourceId: string;
  providerName: string;
  continent: string;
  countryCode: string;
  countryName: string;
  administrativeRegion: string;
  city: string;
  district: string;
  locationName: string;
  latitude: number;
  longitude: number;
  streamProtocol: LiveStreamProtocol;
  playbackEndpoint: string;
  providerWebsite: string;
  authorizationType: LiveAuthorizationType;
  permittedDisplayUsage: string;
  permittedProcessingUsage: PermittedProcessingUsage;
  privacyClassification: 'public_non_identifying' | 'public_civic_plaza' | 'restricted';
  lastVerifiedAt: string;
  playbackHealth: LivePlaybackHealth;
  latencyMs: number | null;
  availability: 'verified_working' | 'temporarily_unavailable' | 'access_restricted';
  supportedCapabilities: Array<'adaptive_hls' | 'frame_capture' | 'scene_summary' | 'change_detection'>;
  attribution: string;
  expiryInformation: string;
  category: string;
  purposeNote: string;
}

export interface GeoVideoHierarchyNode {
  world: 'Earth';
  continents: Array<{
    name: string;
    feedCount: number;
    countries: Array<{
      countryCode: string;
      countryName: string;
      feedCount: number;
      regions: Array<{
        name: string;
        feedCount: number;
        cities: Array<{
          name: string;
          feedCount: number;
          locations: LiveVideoSource[];
        }>;
      }>;
    }>;
  }>;
}

export const NO_LIVE_VIDEO_MESSAGE = 'No verified live video source currently available.';

export function liveSourceToCameraRecord(s: LiveVideoSource): VerifiedCameraRecord {
  return {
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
  };
}

function mapRegionToContinent(region: string, subregion: string): string {
  const r = `${region} ${subregion}`.toLowerCase();
  if (r.includes('north america') || r.includes('central america') || r.includes('caribbean')) return 'North America';
  if (r.includes('south america') || r.includes('latin america')) return 'South America';
  if (r.includes('europe')) return 'Europe';
  if (r.includes('africa')) return 'Africa';
  if (r.includes('oceania') || r.includes('australia') || r.includes('polynesia')) return 'Oceania';
  if (r.includes('asia') || r.includes('middle east')) return 'Asia';
  return region || 'Global';
}

function inferDistrictAndCity(raw: VerifiedCameraRecord): { adminRegion: string; city: string; district: string } {
  const reg = (raw.region || raw.countryName || 'General').trim();
  const parts = raw.label.split(/[:|\-–/]/).map((s) => s.trim()).filter(Boolean);
  const district = parts.length > 1 ? parts[parts.length - 1] : raw.label;
  return {
    adminRegion: reg,
    city: reg,
    district,
  };
}

/**
 * Strictly filters raw camera records into qualifying Stage 1 LiveVideoSource objects.
 * Excludes static JPG images, MJPEG snapshots, broken URLs, and unverified feeds.
 */
export function toQualifiedLiveVideoSources(
  rawRecords: VerifiedCameraRecord[],
  metaByIso2: Record<string, CountryMeta> = {},
): LiveVideoSource[] {
  const results: LiveVideoSource[] = [];
  for (const raw of rawRecords) {
    // Enforce strict rule: static JPGs, MJPEGs, broken streams, and non-HLS/DASH stills never qualify as Live Video.
    if (raw.format !== 'hls') continue;
    if (raw.status !== 'verified_working') continue;
    if (!raw.streamUrl || !/^https?:\/\//i.test(raw.streamUrl)) continue;
    if (!Number.isFinite(raw.lat) || !Number.isFinite(raw.lon)) continue;

    const cc = (raw.countryIso2 || '').toUpperCase();
    const meta = metaByIso2[cc];
    const continent = meta ? mapRegionToContinent(meta.region, meta.subregion) : 'Global';
    const { adminRegion, city, district } = inferDistrictAndCity(raw);

    const isOpenGov = /gov|dot|vegvesen|fintraffic|tfl|hessen|nzta|lta|td\.gov|open/i.test(
      `${raw.operator} ${raw.licenseTerms}`,
    );

    results.push({
      sourceId: raw.id,
      providerName: raw.operator || 'Public Agency',
      continent,
      countryCode: cc,
      countryName: raw.countryName || meta?.name || cc,
      administrativeRegion: adminRegion,
      city,
      district,
      locationName: raw.label,
      latitude: raw.lat,
      longitude: raw.lon,
      streamProtocol: 'hls',
      playbackEndpoint:
        raw.accessMethod === 'proxied_media'
          ? `/api/cam?url=${encodeURIComponent(raw.streamUrl)}`
          : raw.streamUrl,
      providerWebsite: raw.officialSourceUrl || '',
      authorizationType: isOpenGov ? 'public_open_government' : 'public_civic_broadcast',
      permittedDisplayUsage: raw.licenseTerms || 'Public agency open display license',
      permittedProcessingUsage: isOpenGov ? 'display_and_frame_analysis' : 'display_only',
      privacyClassification: raw.category === 'City Plaza' ? 'public_civic_plaza' : 'public_non_identifying',
      lastVerifiedAt: raw.lastCheckedAt || '',
      playbackHealth: 'UNAVAILABLE', // Explicitly unverified client-side until active player receives real video frames
      latencyMs: null,
      availability: raw.status,
      supportedCapabilities: isOpenGov
        ? ['adaptive_hls', 'frame_capture', 'scene_summary', 'change_detection']
        : ['adaptive_hls'],
      attribution: `${raw.operator} — ${raw.officialSourceUrl}`,
      expiryInformation: 'Verified agency endpoint; subject to provider session rotation.',
      category: raw.category,
      purposeNote: raw.purposeNote,
    });
  }
  return results;
}

/**
 * Computes real country coverage directly from verified LiveVideoSource records (never manufactured).
 */
export function getCountryLiveVideoCoverage(
  iso2: string,
  countryName: string,
  sources: LiveVideoSource[],
): { hasCoverage: boolean; count: number; feeds: LiveVideoSource[]; message: string } {
  const cc = iso2.trim().toUpperCase();
  const matching = sources.filter((s) => s.countryCode === cc);
  if (!matching.length) {
    return {
      hasCoverage: false,
      count: 0,
      feeds: [],
      message: `${NO_LIVE_VIDEO_MESSAGE} (${countryName})`,
    };
  }
  return {
    hasCoverage: true,
    count: matching.length,
    feeds: matching,
    message: `${matching.length} verified HLS live video feed(s) in ${countryName}`,
  };
}

/**
 * Builds the standardized geographical hierarchy:
 * WORLD -> CONTINENT -> COUNTRY -> ADMINISTRATIVE REGION -> CITY -> DISTRICT -> AUTHORIZED VIDEO LOCATION
 */
export function buildGeoVideoHierarchy(sources: LiveVideoSource[]): GeoVideoHierarchyNode {
  const contMap = new Map<string, LiveVideoSource[]>();
  for (const s of sources) {
    const arr = contMap.get(s.continent) || [];
    arr.push(s);
    contMap.set(s.continent, arr);
  }

  const continents = Array.from(contMap.entries())
    .sort((a, b) => b[1].length - a[1].length)
    .map(([contName, contFeeds]) => {
      const ccMap = new Map<string, { name: string; feeds: LiveVideoSource[] }>();
      for (const f of contFeeds) {
        const entry = ccMap.get(f.countryCode) || { name: f.countryName, feeds: [] };
        entry.feeds.push(f);
        ccMap.set(f.countryCode, entry);
      }

      const countries = Array.from(ccMap.entries())
        .sort((a, b) => a[1].name.localeCompare(b[1].name))
        .map(([countryCode, cEntry]) => {
          const regMap = new Map<string, LiveVideoSource[]>();
          for (const f of cEntry.feeds) {
            const arr = regMap.get(f.administrativeRegion) || [];
            arr.push(f);
            regMap.set(f.administrativeRegion, arr);
          }

          const regions = Array.from(regMap.entries())
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([regName, regFeeds]) => {
              const cityMap = new Map<string, LiveVideoSource[]>();
              for (const f of regFeeds) {
                const arr = cityMap.get(f.city) || [];
                arr.push(f);
                cityMap.set(f.city, arr);
              }
              const cities = Array.from(cityMap.entries())
                .sort((a, b) => a[0].localeCompare(b[0]))
                .map(([cityName, cityFeeds]) => ({
                  name: cityName,
                  feedCount: cityFeeds.length,
                  locations: cityFeeds.sort((a, b) => a.locationName.localeCompare(b.locationName)),
                }));

              return { name: regName, feedCount: regFeeds.length, cities };
            });

          return {
            countryCode,
            countryName: cEntry.name,
            feedCount: cEntry.feeds.length,
            regions,
          };
        });

      return { name: contName, feedCount: contFeeds.length, countries };
    });

  return { world: 'Earth', continents };
}
