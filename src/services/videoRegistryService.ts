import {
  buildGeoVideoHierarchy,
  getCountryLiveVideoCoverage,
  toQualifiedLiveVideoSources,
  type GeoVideoHierarchyNode,
  type LiveVideoSource,
} from '../core/liveVideo';
import type { CountryMeta, VerifiedCameraRecord } from '../types/domain';

let cachedSources: LiveVideoSource[] | null = null;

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
