import type { CountryMeta, SpatialAnchor } from '../types/domain';

export type TerritoryRegion = 'All' | 'Africa' | 'Americas' | 'Asia' | 'Europe' | 'Oceania';
export type UnitSystem = 'metric' | 'imperial';

export const TERRITORY_REGIONS: TerritoryRegion[] = ['All', 'Africa', 'Americas', 'Asia', 'Europe', 'Oceania'];

/** Alternate English, native, and common short aliases mapped to canonical ISO-2 codes. */
const COUNTRY_ALIASES: Record<string, string[]> = {
  AE: ['uae', 'emirates'],
  AT: ['osterreich', 'österreich'],
  AU: ['oz'],
  BE: ['belgie', 'belgique'],
  BR: ['brasil'],
  CH: ['schweiz', 'suisse', 'svizzera'],
  CI: ['ivory coast', "cote d'ivoire"],
  CN: ['prc', 'china', 'zhongguo', '中国'],
  CZ: ['czechia', 'czech republic'],
  DE: ['deutschland', 'alemania'],
  DK: ['danmark'],
  EG: ['misr'],
  ES: ['espana', 'españa'],
  FI: ['suomi'],
  GB: ['uk', 'united kingdom', 'britain', 'great britain', 'england'],
  GR: ['hellas', 'ellada'],
  HK: ['hong kong sar'],
  ID: ['indonesien'],
  IN: ['bharat', 'hindustan'],
  IR: ['persia'],
  IS: ['island', 'ísland'],
  IT: ['italia'],
  JP: ['nippon', 'nihon', '日本'],
  KP: ['north korea', 'dprk'],
  KR: ['south korea', 'korea', 'rok', 'hanguk'],
  NL: ['holland', 'nederland'],
  NO: ['norge', 'noreg'],
  NZ: ['aotearoa'],
  PL: ['polska'],
  PT: ['lusitania'],
  RU: ['russia', 'russian federation', 'rossiya'],
  SA: ['ksa'],
  SE: ['sverige'],
  TR: ['turkiye', 'türkiye', 'turkey'],
  TW: ['taiwan', 'chinese taipei', 'roc'],
  UA: ['ukraina'],
  US: ['usa', 'america', 'united states of america', 'u.s.', 'u.s.a.'],
  VN: ['viet nam'],
  ZA: ['rsa'],
};

export interface TerritoryCoverageAssessment {
  complete: boolean;
  hasCoordinates: boolean;
  hasEconomicBaseline: boolean;
  hasCapital: boolean;
  coverageNote: string | null;
}

export function assessTerritoryCoverage(meta: CountryMeta | null | undefined): TerritoryCoverageAssessment {
  if (!meta) {
    return {
      complete: false,
      hasCoordinates: false,
      hasEconomicBaseline: false,
      hasCapital: false,
      coverageNote: 'Coverage unavailable: no territory metadata found for this selection.',
    };
  }
  const hasCoordinates = Number.isFinite(meta.lat) && Number.isFinite(meta.lon) && !(meta.lat === 0 && meta.lon === 0);
  const hasEconomicBaseline = Boolean(meta.incomeLevel && meta.incomeLevel.trim());
  const hasCapital = Boolean(meta.capital && meta.capital.trim());
  const gaps: string[] = [];
  if (!hasCoordinates) gaps.push('representative coordinates are unpublished');
  if (!hasEconomicBaseline) gaps.push('World Bank statistical series are limited or unlisted');
  return {
    complete: gaps.length === 0,
    hasCoordinates,
    hasEconomicBaseline,
    hasCapital,
    coverageNote: gaps.length
      ? `Coverage unavailable or limited for ${meta.name} (${meta.iso2}): ${gaps.join('; ')}.`
      : null,
  };
}

export function getAnchorCoordinates(anchor: SpatialAnchor | null | undefined): {
  hasCoords: boolean;
  lat: number | null;
  lon: number | null;
} {
  if (
    !anchor ||
    anchor.kind === 'global' ||
    anchor.lat == null ||
    anchor.lon == null ||
    !Number.isFinite(anchor.lat) ||
    !Number.isFinite(anchor.lon)
  ) {
    return { hasCoords: false, lat: null, lon: null };
  }
  return { hasCoords: true, lat: anchor.lat, lon: anchor.lon };
}

export function parseCoordinatePair(raw: string): { lat: number; lon: number } | null {
  const s = (raw || '').trim();
  if (!s) return null;

  // Match signed decimal or cardinal N/S/E/W forms like "14.55, 74.32" or "35.67N 139.77E"
  const m = s.match(
    /^([+-]?\d+(?:\.\d+)?)\s*(?:°\s*)?([NSns])?\s*[,\s;]+\s*([+-]?\d+(?:\.\d+)?)\s*(?:°\s*)?([EWew])?$/,
  );
  if (!m) return null;

  let lat = Number(m[1]);
  let lon = Number(m[3]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  if (m[2]?.toUpperCase() === 'S') lat = -Math.abs(lat);
  else if (m[2]?.toUpperCase() === 'N') lat = Math.abs(lat);

  if (m[4]?.toUpperCase() === 'W') lon = -Math.abs(lon);
  else if (m[4]?.toUpperCase() === 'E') lon = Math.abs(lon);

  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) };
}

function getSearchTerms(meta: CountryMeta): string[] {
  const aliases = COUNTRY_ALIASES[meta.iso2.toUpperCase()] || [];
  return [
    meta.name.toLowerCase(),
    meta.iso2.toLowerCase(),
    meta.iso3.toLowerCase(),
    ...(meta.capital ? [meta.capital.toLowerCase()] : []),
    ...aliases,
  ];
}

export function searchCountriesAndTerritories(
  countriesMeta: Record<string, CountryMeta>,
  query = '',
  regionFilter: TerritoryRegion = 'All',
): CountryMeta[] {
  const q = query.trim().toLowerCase();
  const list = Object.values(countriesMeta).filter((c) => {
    if (regionFilter !== 'All' && (c.region || '') !== regionFilter) return false;
    return true;
  });

  if (!q) {
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  const scored: Array<{ meta: CountryMeta; rank: number }> = [];
  for (const meta of list) {
    const terms = getSearchTerms(meta);
    let rank = 999;
    if (meta.iso2.toLowerCase() === q || meta.iso3.toLowerCase() === q) rank = 0;
    else if (terms.some((t) => t === q)) rank = 1;
    else if (terms.some((t) => t.startsWith(q))) rank = 2;
    else if (terms.some((t) => t.includes(q))) rank = 3;
    if (rank < 999) scored.push({ meta, rank });
  }

  return scored
    .sort((a, b) => a.rank - b.rank || a.meta.name.localeCompare(b.meta.name))
    .map((x) => x.meta);
}

export function resolveCountry(countriesMeta: Record<string, CountryMeta>, input: string): CountryMeta | null {
  const q = input.trim();
  if (!q) return null;
  const upper = q.toUpperCase();
  if (countriesMeta[upper]) return countriesMeta[upper];
  const matches = searchCountriesAndTerritories(countriesMeta, q);
  if (!matches.length) return null;
  const low = q.toLowerCase();
  const exact = matches.find((m) => getSearchTerms(m).includes(low));
  return exact || matches[0];
}

export function formatDistance(km: number | null | undefined, units: UnitSystem = 'metric'): string {
  if (km == null || !Number.isFinite(km)) return 'Unavailable';
  if (units === 'imperial') return `${(km * 0.621371).toFixed(1)} mi`;
  return km >= 100 ? `${Math.round(km).toLocaleString()} km` : `${km.toFixed(1)} km`;
}

export function formatTemperature(celsius: number | null | undefined, units: UnitSystem = 'metric'): string {
  if (celsius == null || !Number.isFinite(celsius)) return 'Unavailable';
  if (units === 'imperial') return `${((celsius * 9) / 5 + 32).toFixed(1)}°F`;
  return `${celsius.toFixed(1)}°C`;
}

export function formatWindSpeed(kmh: number | null | undefined, units: UnitSystem = 'metric'): string {
  if (kmh == null || !Number.isFinite(kmh)) return 'Unavailable';
  if (units === 'imperial') return `${(kmh * 0.621371).toFixed(0)} mph`;
  return `${Math.round(kmh)} km/h`;
}
