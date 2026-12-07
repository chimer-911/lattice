import type { CityGazetteerEntry, CountryMeta } from '../types/domain';
import { parseCoordinatePair, resolveCountry } from '../core/locations';
import { resolveNaturalLanguageQuestions } from '../core/search';

export interface HomeFocusArea {
  kind: 'country' | 'coord';
  iso2?: string;
  lat: number;
  lon: number;
  label: string;
}

const HOME_FOCUS_STORAGE_KEY = 'reticle_home_focus_v1';

export function loadHomeFocus(): HomeFocusArea | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(HOME_FOCUS_STORAGE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as Partial<HomeFocusArea>;
    if (
      (j.kind === 'country' || j.kind === 'coord') &&
      typeof j.label === 'string' &&
      Number.isFinite(j.lat) &&
      Number.isFinite(j.lon)
    ) {
      return {
        kind: j.kind,
        iso2: typeof j.iso2 === 'string' ? j.iso2 : undefined,
        lat: Number(j.lat),
        lon: Number(j.lon),
        label: j.label,
      };
    }
  } catch {}
  return null;
}

export function saveHomeFocus(focus: HomeFocusArea | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!focus) localStorage.removeItem(HOME_FOCUS_STORAGE_KEY);
    else localStorage.setItem(HOME_FOCUS_STORAGE_KEY, JSON.stringify(focus));
  } catch {}
}

export type HomeQueryAction =
  | { type: 'coord'; lat: number; lon: number; label: string }
  | { type: 'domain'; domain: string }
  | { type: 'compare'; iso2s: string[] }
  | { type: 'cameras'; iso2?: string; query?: string }
  | { type: 'events_filter'; category?: string; place?: { lat: number; lon: number; label: string } }
  | { type: 'country'; country: CountryMeta }
  | { type: 'city'; city: CityGazetteerEntry }
  | { type: 'search'; query: string };

export function resolveHomeSearchIntent(
  rawQuery: string,
  countriesMeta: Record<string, CountryMeta>,
  cities: CityGazetteerEntry[],
): HomeQueryAction {
  const q = rawQuery.trim();
  if (!q) return { type: 'search', query: '' };

  const coords = parseCoordinatePair(q);
  if (coords) {
    return {
      type: 'coord',
      lat: coords.lat,
      lon: coords.lon,
      label: `${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)}`,
    };
  }

  const nlHits = resolveNaturalLanguageQuestions(q, { countriesMeta, cities });
  const domainHit = nlHits.find((h) => h.action.kind === 'domain');
  if (domainHit && domainHit.action.kind === 'domain') {
    return { type: 'domain', domain: domainHit.action.domain };
  }
  const cmpHit = nlHits.find((h) => h.action.kind === 'compare');
  if (cmpHit && cmpHit.action.kind === 'compare') {
    return { type: 'compare', iso2s: cmpHit.action.iso2s };
  }
  const camHit = nlHits.find((h) => h.action.kind === 'cameras');
  if (camHit && camHit.action.kind === 'cameras') {
    return { type: 'cameras', iso2: camHit.action.iso2, query: camHit.action.query };
  }
  const hazHit = nlHits.find((h) => h.action.kind === 'events_filter');
  if (hazHit && hazHit.action.kind === 'events_filter') {
    return { type: 'events_filter', category: hazHit.action.category, place: hazHit.action.place };
  }

  const matchedCountry = resolveCountry(countriesMeta, q);
  if (matchedCountry && q.toLowerCase() === matchedCountry.name.toLowerCase()) {
    return { type: 'country', country: matchedCountry };
  }
  if (/^[a-z]{2,3}$/i.test(q) && matchedCountry) {
    return { type: 'country', country: matchedCountry };
  }

  const low = q.toLowerCase();
  const exactCities = cities.filter((c) => c.name.toLowerCase() === low);
  if (exactCities.length === 1) {
    const city = exactCities[0];
    const isPrimaryCapital = countriesMeta[city.iso2]?.capital?.toLowerCase() === low;
    if (isPrimaryCapital || city.pop >= 5_000_000) {
      return { type: 'city', city };
    }
    return { type: 'search', query: q };
  }
  if (exactCities.length > 1) {
    return { type: 'search', query: q };
  }
  if (matchedCountry) return { type: 'country', country: matchedCountry };

  return { type: 'search', query: q };
}
