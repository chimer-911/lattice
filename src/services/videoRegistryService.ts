import {
  buildGeoVideoHierarchy,
  getCountryLiveVideoCoverage,
  toQualifiedLiveVideoSources,
  type GeoVideoHierarchyNode,
  type LivePlaybackHealth,
  type LiveVideoSource,
} from '../core/liveVideo';
import type { CountryMeta, VerifiedCameraRecord } from '../types/domain';

export interface LiveManifestProbeResult {
  playbackHealth: LivePlaybackHealth;
  httpStatus: number;
  latencyMs: number;
  checkedAt: string;
  finalUrl: string;
  isMasterPlaylist: boolean;
  variantCount: number;
  segmentCount: number;
  targetDurationSec: number | null;
  formatOk: boolean;
  proxyPlaylistUrl?: string;
  reason: string;
}

let cachedSources: LiveVideoSource[] | null = null;

/**
 * Stage 3: Probes a live video feed's upstream HLS (.m3u8) manifest via `/api/v1/video-health`.
 * Strictly classifies `LIVE`, `ACCESS RESTRICTED`, `OFFLINE`, or `PROVIDER ERROR` without faking status.
 */
export async function verifyLiveStreamManifest(
  source: { streamUrl?: string; playbackEndpoint?: string },
): Promise<LiveManifestProbeResult> {
  const checkedAt = new Date().toISOString();
  const targetUrl = source.playbackEndpoint || source.streamUrl || '';
  if (!targetUrl) {
    return {
      playbackHealth: 'UNAVAILABLE',
      httpStatus: 0,
      latencyMs: 0,
      checkedAt,
      finalUrl: '',
      isMasterPlaylist: false,
      variantCount: 0,
      segmentCount: 0,
      targetDurationSec: null,
      formatOk: false,
      reason: 'Stream endpoint URL is missing',
    };
  }
  try {
    const resp = await fetch(`/api/v1/video-health?url=${encodeURIComponent(targetUrl)}`);
    const json = (await resp.json()) as { data?: Partial<LiveManifestProbeResult> } & Partial<LiveManifestProbeResult>;
    const payload = json.data || json;
    if (payload && payload.playbackHealth) {
      return {
        playbackHealth: payload.playbackHealth,
        httpStatus: Number(payload.httpStatus ?? resp.status),
        latencyMs: Number(payload.latencyMs ?? 0),
        checkedAt: String(payload.checkedAt || checkedAt),
        finalUrl: String(payload.finalUrl || targetUrl),
        isMasterPlaylist: Boolean(payload.isMasterPlaylist),
        variantCount: Number(payload.variantCount ?? 0),
        segmentCount: Number(payload.segmentCount ?? 0),
        targetDurationSec: payload.targetDurationSec ?? null,
        formatOk: Boolean(payload.formatOk),
        proxyPlaylistUrl: payload.proxyPlaylistUrl,
        reason: String(payload.reason || 'Manifest check completed'),
      };
    }
    return {
      playbackHealth: resp.status === 403 ? 'ACCESS RESTRICTED' : 'PROVIDER ERROR',
      httpStatus: resp.status,
      latencyMs: 0,
      checkedAt,
      finalUrl: targetUrl,
      isMasterPlaylist: false,
      variantCount: 0,
      segmentCount: 0,
      targetDurationSec: null,
      formatOk: false,
      reason: `Unexpected manifest verification HTTP ${resp.status}`,
    };
  } catch {
    return {
      playbackHealth: 'OFFLINE',
      httpStatus: 0,
      latencyMs: 0,
      checkedAt,
      finalUrl: targetUrl,
      isMasterPlaylist: false,
      variantCount: 0,
      segmentCount: 0,
      targetDurationSec: null,
      formatOk: false,
      reason: 'Manifest probe failed or timed out before upstream response',
    };
  }
}

export async function loadLiveVideoRegistry(
  metaByIso2: Record<string, CountryMeta> = {},
  force = false,
): Promise<LiveVideoSource[]> {
  if (cachedSources && !force) return cachedSources;
  try {
    const res = await fetch('/data/cameras_verified.json', { cache: force ? 'no-cache' : 'default' });
    if (!res.ok) return cachedSources || [];
    const payload = (await res.json()) as { cameras?: VerifiedCameraRecord[] };
    cachedSources = toQualifiedLiveVideoSources(payload.cameras || [], metaByIso2);
    return cachedSources;
  } catch {
    return cachedSources || [];
  }
}

export function clearLiveVideoRegistryCache(): void {
  cachedSources = null;
}

export function queryLiveVideoSources(
  sources: LiveVideoSource[],
  filters: {
    countryCode?: string;
    category?: string;
    query?: string;
    processingAllowedOnly?: boolean;
  } = {},
): LiveVideoSource[] {
  const cc = (filters.countryCode || '').trim().toUpperCase();
  const cat = (filters.category || '').trim();
  const q = (filters.query || '').trim().toLowerCase();

  return sources.filter((s) => {
    if (cc && cc !== 'ALL' && s.countryCode !== cc) return false;
    if (cat && cat !== 'ALL' && s.category !== cat) return false;
    if (filters.processingAllowedOnly && s.permittedProcessingUsage === 'display_only') return false;
    if (q) {
      const hay = `${s.locationName} ${s.city} ${s.administrativeRegion} ${s.countryName} ${s.providerName} ${s.category}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function buildRegistrySummary(
  sources: LiveVideoSource[],
): {
  totalFeeds: number;
  countriesWithLiveVideo: number;
  providersCount: number;
  hierarchy: GeoVideoHierarchyNode;
  checkCountry: (iso2: string, name: string) => ReturnType<typeof getCountryLiveVideoCoverage>;
} {
  const countries = new Set(sources.map((s) => s.countryCode));
  const providers = new Set(sources.map((s) => s.providerName));
  return {
    totalFeeds: sources.length,
    countriesWithLiveVideo: countries.size,
    providersCount: providers.size,
    hierarchy: buildGeoVideoHierarchy(sources),
    checkCountry: (iso2: string, name: string) => getCountryLiveVideoCoverage(iso2, name, sources),
  };
}
