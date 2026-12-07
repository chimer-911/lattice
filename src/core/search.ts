import type { CanonicalEvent, CityGazetteerEntry, CountryMeta, PowerPlantTuple } from '../types/domain';
import { haversineKm } from './geo';
import { parseCoordinatePair, resolveCountry, searchCountriesAndTerritories } from './locations';
import { getEpistemicBadge } from './model';

export type SearchCategory =
  | 'Clarification'
  | 'Suggested Answer'
  | 'Places'
  | 'Events'
  | 'Infrastructure & Ports'
  | 'Domains & Network'
  | 'Workspaces';

export type SearchAction =
  | { kind: 'country'; country: CountryMeta }
  | { kind: 'city'; city: CityGazetteerEntry }
  | { kind: 'coord'; lat: number; lon: number; label: string; iso2?: string }
  | { kind: 'chokepoint'; portid: string }
  | { kind: 'event'; eventId: string }
  | { kind: 'compare'; iso2s: string[] }
  | { kind: 'domain'; domain: string }
  | { kind: 'cameras'; iso2?: string; query?: string }
  | { kind: 'events_filter'; category?: string; place?: { lat: number; lon: number; label: string } }
  | { kind: 'route'; hash: string };

export interface RankedSearchHit {
  id: string;
  category: SearchCategory;
  title: string;
  matchReason: string;
  badgeLabel: string;
  badgeTone: 'accent' | 'sage' | 'ochre' | 'vermilion' | 'violet' | 'muted';
  score: number;
  action: SearchAction;
}

export interface GeocodeCandidate {
  name: string;
  lat: number;
  lon: number;
  type?: string;
  countryCode?: string;
}

export interface SearchIndexInput {
  countriesMeta: Record<string, CountryMeta>;
  cities: CityGazetteerEntry[];
  chokepoints: Array<{ portid: string; name: string; country: string; lat: number; lon: number }>;
  powerPlants: PowerPlantTuple[];
  events: CanonicalEvent[];
  remotePlaces?: GeocodeCandidate[];
}

const DOMAIN_CMD_RE = /^(?:(?:check|trace|dns|asn|lookup|route|routing(?:\s+for)?)\s+)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,12})$/i;

function extractComparisonCountries(raw: string, countriesMeta: Record<string, CountryMeta>): CountryMeta[] {
  const cleaned = raw
    .replace(/\b(inflation|gdp|economy|trade|power|compare|between|vs\.?|versus|and|with|in|of|growth|prices?)\b/gi, '|')
    .split(/[,&|/;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  const resolved: CountryMeta[] = [];
  const seen = new Set<string>();
  for (const token of cleaned) {
    const m = resolveCountry(countriesMeta, token);
    if (m && !seen.has(m.iso2)) {
      seen.add(m.iso2);
      resolved.push(m);
    } else {
      // Handle multi-word phrases containing two words when not separator-split
      for (const word of token.split(/\s+/)) {
        if (word.length < 2) continue;
        const mw = resolveCountry(countriesMeta, word);
        if (mw && !seen.has(mw.iso2)) {
          seen.add(mw.iso2);
          resolved.push(mw);
        }
      }
    }
  }
  return resolved.slice(0, 4);
}

function extractPlacePhrase(
  raw: string,
  countriesMeta: Record<string, CountryMeta>,
  cities: CityGazetteerEntry[],
): { country?: CountryMeta; city?: CityGazetteerEntry; label?: string } {
  const prepMatch = raw.match(/\b(?:in|near|around|for|over|at)\s+([a-z0-9\s.'-]{2,60})$/i);
  const candidate = (prepMatch?.[1] || raw).trim();
  if (!candidate) return {};

  const low = candidate.toLowerCase();
  const cityHit = cities.find((c) => c.name.toLowerCase() === low || low.includes(c.name.toLowerCase()));
  const countryHit = resolveCountry(countriesMeta, candidate);
  if (cityHit) return { city: cityHit, country: countriesMeta[cityHit.iso2], label: `${cityHit.name}, ${cityHit.country}` };
  if (countryHit) return { country: countryHit, label: countryHit.name };
  return { label: candidate };
}

export function resolveNaturalLanguageQuestions(
  query: string,
  input: Pick<SearchIndexInput, 'countriesMeta' | 'cities'>,
): RankedSearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const low = q.toLowerCase();
  const hits: RankedSearchHit[] = [];

  // 1. Domain / DNS / Routing question ("check cloudflare.com", "chatgpt.com")
  const domMatch = q.match(DOMAIN_CMD_RE);
  if (domMatch) {
    const domain = domMatch[1].toLowerCase();
    hits.push({
      id: `nl-domain-${domain}`,
      category: 'Domains & Network',
      title: `Inspect DNS, IPs & ASN routing for ${domain}`,
      matchReason: 'Matched domain routing query',
      badgeLabel: 'Network trace',
      badgeTone: 'accent',
      score: 140,
      action: { kind: 'domain', domain },
    });
  }

  // 2. Cross-country / economic / inflation comparison ("inflation in Japan vs Germany", "compare BR and DE")
  if (/\b(compare|vs\.?|versus|inflation|gdp|economy)\b/i.test(low)) {
    const matched = extractComparisonCountries(q, input.countriesMeta);
    if (matched.length >= 2) {
      hits.push({
        id: `nl-cmp-${matched.map((m) => m.iso2).join('-')}`,
        category: 'Suggested Answer',
        title: `Compare economies & indicators: ${matched.map((m) => m.name).join(' vs ')}`,
        matchReason: 'Matched multi-country comparison question',
        badgeLabel: 'Compare',
        badgeTone: 'sage',
        score: 145,
        action: { kind: 'compare', iso2s: matched.map((m) => m.iso2) },
      });
    } else if (matched.length === 1 && /\b(inflation|gdp|economy)\b/i.test(low)) {
      const m = matched[0];
      hits.push({
        id: `nl-econ-${m.iso2}`,
        category: 'Suggested Answer',
        title: `View economic & baseline profile for ${m.name}`,
        matchReason: 'Matched country macro question',
        badgeLabel: 'Place baseline',
        badgeTone: 'sage',
        score: 132,
        action: { kind: 'country', country: m },
      });
    }
  }

  // 3. Public camera queries ("traffic cameras in London", "cameras Norway", "cctv Tokyo")
  if (/\b(cam|cams|camera|cameras|cctv|webcam|traffic cam)\b/i.test(low)) {
    const place = extractPlacePhrase(
      q.replace(/\b(live|public|traffic|weather|highway|cctv|webcams?|cameras?|cams?|show|find)\b/gi, ' ').trim(),
      input.countriesMeta,
      input.cities,
    );
    const iso2 = place.country?.iso2;
    const filterTerm = place.city ? place.city.name : (!place.country && place.label ? place.label : undefined);
    const label = place.label || 'All open agencies';
    hits.push({
      id: `nl-cams-${iso2 || filterTerm || 'all'}`,
      category: 'Suggested Answer',
      title: `Open public agency cameras${label !== 'All open agencies' ? ` in ${label}` : ''}`,
      matchReason: 'Matched public camera question',
      badgeLabel: 'Public cameras',
      badgeTone: 'accent',
      score: 138,
      action: { kind: 'cameras', iso2, query: filterTerm },
    });
  }

  // 4. Hazard queries ("quakes near Peru", "wildfires in Indonesia", "disasters")
  const hazMatch = low.match(/\b(quake|quakes|earthquake|earthquakes|seismic|wildfire|wildfires|fires?|disaster|disasters|flood|floods|cyclone|storm|spacewx|solar storm)\b/i);
  if (hazMatch) {
    const kw = hazMatch[1];
    const cat = /quake|seismic/.test(kw)
      ? 'seismic'
      : /fire/.test(kw)
        ? 'wildfire'
        : /space|solar/.test(kw)
          ? 'spacewx'
          : 'disaster';
    const place = extractPlacePhrase(q, input.countriesMeta, input.cities);
    hits.push({
      id: `nl-haz-${cat}`,
      category: 'Suggested Answer',
      title: `Check active ${cat} observations${place.label ? ` near ${place.label}` : ''}`,
      matchReason: `Matched ${cat} hazard query`,
      badgeLabel: 'Events & Alerts',
      badgeTone: 'ochre',
      score: 134,
      action: {
        kind: 'events_filter',
        category: cat,
        place: place.country
          ? { lat: place.country.lat, lon: place.country.lon, label: place.country.name }
          : place.city
            ? { lat: place.city.lat, lon: place.city.lon, label: place.city.name }
            : undefined,
      },
    });
  }

  // 5. Flights / Maritime / Satellites / Weather intent hints
  if (/\b(flights?|airspace|aircraft|planes?|shipping|ships?|ports?|vessels?)\b/i.test(low)) {
    hits.push({
      id: 'nl-transport',
      category: 'Suggested Answer',
      title: 'Open aviation radar, METAR weather & maritime traffic',
      matchReason: 'Matched transport & airspace query',
      badgeLabel: 'Transport',
      badgeTone: 'accent',
      score: 120,
      action: { kind: 'route', hash: '#/transport' },
    });
  } else if (/\b(satellite|satellites|iss|starlink|sentinel|imagery|solar)\b/i.test(low)) {
    hits.push({
      id: 'nl-space',
      category: 'Suggested Answer',
      title: 'Open overhead satellites, space weather & Sentinel-2 imagery',
      matchReason: 'Matched space & imagery query',
      badgeLabel: 'Space',
      badgeTone: 'violet',
      score: 120,
      action: { kind: 'route', hash: '#/space' },
    });
  }

  return hits;
}

/** Deduplicates nearby provider duplicates (<20 km) and flags geographic ambiguity (>35 km apart). */
export function clusterPlaceCandidates(candidates: GeocodeCandidate[]): {
  deduped: GeocodeCandidate[];
  ambiguous: boolean;
} {
  const deduped: GeocodeCandidate[] = [];
  for (const cand of candidates) {
    if (!Number.isFinite(cand.lat) || !Number.isFinite(cand.lon) || !cand.name.trim()) continue;
    const existing = deduped.find((d) => haversineKm(d.lat, d.lon, cand.lat, cand.lon) < 20);
    if (!existing) {
      deduped.push(cand);
    } else if (cand.name.length > existing.name.length && cand.countryCode) {
      // Keep the cleaner/richer display name
      existing.name = cand.name;
      existing.countryCode = existing.countryCode || cand.countryCode;
    }
  }

  let distinctFarPairs = false;
  if (deduped.length >= 2) {
    for (let i = 1; i < deduped.length; i++) {
      if (haversineKm(deduped[0].lat, deduped[0].lon, deduped[i].lat, deduped[i].lon) > 35) {
        distinctFarPairs = true;
        break;
      }
    }
  }
  return { deduped, ambiguous: distinctFarPairs };
}

export function buildRankedSearchResults(query: string, input: SearchIndexInput): RankedSearchHit[] {
  const q = query.trim();
  const low = q.toLowerCase();
  const results: RankedSearchHit[] = [];

  if (!q) {
    results.push(
      { id: 'ws-events', category: 'Workspaces', title: 'Events & Active Alerts', matchReason: 'Earthquakes, fires, disaster notices, and media reports', badgeLabel: 'Events', badgeTone: 'ochre', score: 90, action: { kind: 'route', hash: '#/events' } },
      { id: 'ws-compare', category: 'Workspaces', title: 'Compare Countries & Economies', matchReason: 'GDP, CPI inflation, power fuel mix, and FX comparison', badgeLabel: 'Compare', badgeTone: 'sage', score: 89, action: { kind: 'route', hash: '#/compare' } },
      { id: 'ws-network', category: 'Workspaces', title: 'Network Health & Domain Routing', matchReason: 'Global DNS trace, BGP ASNs, outages, and advisories', badgeLabel: 'Network', badgeTone: 'accent', score: 88, action: { kind: 'route', hash: '#/network' } },
      { id: 'ws-cameras', category: 'Workspaces', title: 'Public Agency Cameras', matchReason: 'Highway, transit, and civic webcams with source status', badgeLabel: 'Cameras', badgeTone: 'accent', score: 87, action: { kind: 'route', hash: '#/cameras' } },
      { id: 'ws-transport', category: 'Workspaces', title: 'Transport, Airspace & Maritime', matchReason: 'ADS-B tracks, Baltic AIS, METAR airport weather', badgeLabel: 'Transport', badgeTone: 'accent', score: 86, action: { kind: 'route', hash: '#/transport' } },
      { id: 'ws-space', category: 'Workspaces', title: 'Satellites & Earth Imagery', matchReason: 'Orbital tracks, solar weather & Sentinel-2 scenes', badgeLabel: 'Space', badgeTone: 'violet', score: 85, action: { kind: 'route', hash: '#/space' } },
      { id: 'ws-sources', category: 'Workspaces', title: 'Data Sources & Coverage Limits', matchReason: 'All 19 providers, licenses, and regional gaps', badgeLabel: 'Sources', badgeTone: 'muted', score: 84, action: { kind: 'route', hash: '#/sources' } },
    );
    return results;
  }

  // 1. Direct coordinates
  const coord = parseCoordinatePair(q);
  if (coord) {
    results.push({
      id: `coord-${coord.lat}-${coord.lon}`,
      category: 'Places',
      title: `Inspect location ${coord.lat.toFixed(4)}°, ${coord.lon.toFixed(4)}°`,
      matchReason: 'Parsed geographic coordinates',
      badgeLabel: 'Coordinates',
      badgeTone: 'accent',
      score: 150,
      action: { kind: 'coord', lat: coord.lat, lon: coord.lon, label: `${coord.lat.toFixed(2)}°, ${coord.lon.toFixed(2)}°` },
    });
  }

  // 2. Natural-language question routing & domains
  results.push(...resolveNaturalLanguageQuestions(q, input));

  // 3. Countries & territories (~249 ISO entries with aliases & capitals)
  const matchedCountries = searchCountriesAndTerritories(input.countriesMeta, q).slice(0, 6);
  matchedCountries.forEach((m, idx) => {
    const exactIso = m.iso2.toLowerCase() === low || m.iso3.toLowerCase() === low;
    const capMatch = m.capital && m.capital.toLowerCase().includes(low);
    const matchReason = exactIso
      ? `Matched country code (${m.iso2})`
      : capMatch
        ? `Capital of ${m.name} (${m.capital})`
        : `${m.region || 'Global'} territory`;
    results.push({
      id: `cnt-${m.iso2}`,
      category: 'Places',
      title: m.capital ? `${m.name} (${m.capital})` : m.name,
      matchReason,
      badgeLabel: m.iso2,
      badgeTone: 'sage',
      score: (exactIso || m.name.toLowerCase() === low ? 128 : 108) - idx * 3,
      action: { kind: 'country', country: m },
    });
  });

  // 4. Exact / multi-location local cities (detects same-name cities in distinct countries!)
  const cityMatches = input.cities
    .filter((c) => c.name.toLowerCase().includes(low))
    .slice(0, 10);
  const exactNamedCities = cityMatches.filter((c) => c.name.toLowerCase() === low);

  if (exactNamedCities.length >= 2) {
    exactNamedCities.forEach((c, idx) => {
      results.push({
        id: `clarify-city-${c.name}-${c.iso2}-${idx}`,
        category: 'Clarification',
        title: `${c.name}, ${c.country}`,
        matchReason: `Multiple cities share the name "${c.name}" · Pop ${(c.pop / 1e6).toFixed(2)}M`,
        badgeLabel: c.iso2,
        badgeTone: 'ochre',
        score: 136 - idx,
        action: { kind: 'city', city: c },
      });
    });
  } else {
    cityMatches.slice(0, 6).forEach((c, idx) => {
      results.push({
        id: `city-${c.name}-${c.iso2}`,
        category: 'Places',
        title: `${c.name}, ${c.country}`,
        matchReason: `City · Population ${(c.pop / 1e6).toFixed(2)}M`,
        badgeLabel: c.iso2,
        badgeTone: 'accent',
        score: (c.name.toLowerCase() === low ? 124 : 98) - idx * 2,
        action: { kind: 'city', city: c },
      });
    });
  }

  // 5. Remote geocoded POIs & ambiguity disambiguation
  if (input.remotePlaces?.length) {
    const { deduped, ambiguous } = clusterPlaceCandidates(input.remotePlaces);
    const localCoords = cityMatches.map((c) => ({ lat: c.lat, lon: c.lon }));
    const freshRemote = deduped.filter(
      (rp) => !localCoords.some((lc) => haversineKm(lc.lat, lc.lon, rp.lat, rp.lon) < 20),
    );
    const totalDistinct = exactNamedCities.length + freshRemote.length >= 2 && (ambiguous || exactNamedCities.length >= 1);
    if (totalDistinct && exactNamedCities.length === 1) {
      const onlyLocal = exactNamedCities[0];
      const targetId = `city-${onlyLocal.name}-${onlyLocal.iso2}`;
      const existingHit = results.find((r) => r.id === targetId);
      if (existingHit) {
        existingHit.category = 'Clarification';
        existingHit.badgeTone = 'ochre';
        existingHit.score = 136;
        existingHit.matchReason = `City in ${onlyLocal.country} · Pop ${(onlyLocal.pop / 1e6).toFixed(2)}M`;
      }
    }

    freshRemote.slice(0, 6).forEach((rp, idx) => {
      results.push({
        id: `geo-${idx}-${rp.lat.toFixed(3)}-${rp.lon.toFixed(3)}`,
        category: totalDistinct ? 'Clarification' : 'Places',
        title: rp.name.slice(0, 82),
        matchReason: totalDistinct
          ? `Multiple locations found — ${rp.type || 'place'}${rp.countryCode ? ` (${rp.countryCode})` : ''}`
          : `Geocoded ${rp.type || 'location'}${rp.countryCode ? ` · ${rp.countryCode}` : ''}`,
        badgeLabel: rp.countryCode || String(rp.type || 'Place').slice(0, 12),
        badgeTone: totalDistinct ? 'ochre' : 'accent',
        score: (totalDistinct ? 131 : 94) - idx * 2,
        action: {
          kind: 'coord',
          lat: rp.lat,
          lon: rp.lon,
          label: rp.name.split(',')[0].trim() || rp.name,
          iso2: rp.countryCode,
        },
      });
    });
  }

  // 6. Shipping chokepoints (with geographic aliases)
  const CORRIDOR_ALIAS: Record<string, string[]> = {
    'red sea': ['suez', 'bab el-mandeb', 'bab el mandeb'],
    'persian gulf': ['hormuz'],
    'black sea': ['bosporus', 'kerch'],
    'south china': ['malacca', 'taiwan'],
  };
  const corridorTerms = [low, ...(CORRIDOR_ALIAS[low] || [])];
  for (const cp of input.chokepoints) {
    const hay = `${cp.name} ${cp.country}`.toLowerCase();
    if (corridorTerms.some((t) => hay.includes(t))) {
      results.push({
        id: `cp-${cp.portid}`,
        category: 'Infrastructure & Ports',
        title: cp.country ? `${cp.name} (${cp.country})` : cp.name,
        matchReason: 'Maritime chokepoint (IMF PortWatch)',
        badgeLabel: 'Chokepoint',
        badgeTone: 'ochre',
        score: 96,
        action: { kind: 'chokepoint', portid: cp.portid },
      });
    }
  }

  // 7. WRI Power plants
  let plantCount = 0;
  for (const p of input.powerPlants) {
    if (p[0].toLowerCase().includes(low) || p[2].toLowerCase() === low) {
      results.push({
        id: `plant-${p[0]}-${p[4]}`,
        category: 'Infrastructure & Ports',
        title: `${p[0]} (${p[2]} · ${Math.round(p[3]).toLocaleString()} MW)`,
        matchReason: `Power generation facility · Historical WRI inventory`,
        badgeLabel: p[1],
        badgeTone: 'violet',
        score: 82 - plantCount,
        action: { kind: 'coord', lat: p[4], lon: p[5], label: `${p[0]} (${p[2]})` },
      });
      if (++plantCount >= 4) break;
    }
  }

  // 8. Active events & alerts
  let evCount = 0;
  for (const ev of input.events) {
    if (ev.title.toLowerCase().includes(low) || ev.regionLabel.toLowerCase().includes(low) || ev.category.includes(low)) {
      const badge = getEpistemicBadge(ev.epistemicKind);
      results.push({
        id: `ev-${ev.id}`,
        category: 'Events',
        title: ev.title,
        matchReason: `${badge.label} · ${ev.regionLabel}`,
        badgeLabel: ev.category,
        badgeTone: badge.tone,
        score: 102 - evCount,
        action: { kind: 'event', eventId: ev.id },
      });
      if (++evCount >= 5) break;
    }
  }

  // 9. Workspace routes matching text
  const workspaceLinks: Array<{ hash: string; title: string; keywords: string; desc: string; badge: string }> = [
    { hash: '#/events', title: 'Events & Active Alerts Monitor', keywords: 'events alerts quakes fires disasters hazards', desc: 'Open active observations and media reporting filter', badge: 'Events' },
    { hash: '#/compare', title: 'Compare Countries & Economies', keywords: 'compare economy gdp inflation trade markets fx brent', desc: 'Side-by-side national and commodity view', badge: 'Compare' },
    { hash: '#/transport', title: 'Transport, Aviation & Maritime', keywords: 'flights aircraft airspace metar weather ships ais buoys cables', desc: 'Live air tracks, ports & sea weather', badge: 'Transport' },
    { hash: '#/space', title: 'Satellites, Launches & Imagery', keywords: 'space satellites orbit iss sentinel stac solar aurora', desc: 'Overpasses, space weather & Sentinel-2 scenes', badge: 'Space' },
    { hash: '#/network', title: 'Network Health & Domain Routing', keywords: 'network dns domain asn bgp ioda outages cisa arxiv', desc: 'DNS/ASN lookup, outage charts & advisories', badge: 'Network' },
    { hash: '#/cameras', title: 'Public Agency Cameras Directory', keywords: 'cameras cctv webcams traffic video agency', desc: 'Open traffic & municipal cameras by country', badge: 'Cameras' },
    { hash: '#/monitor', title: 'Monitor, Briefs & Field Tools', keywords: 'monitor saved briefs notes rf solar shadow wadati', desc: 'Saved briefs & technical verification calculators', badge: 'Monitor' },
    { hash: '#/sources', title: 'Data Sources & Coverage Limits', keywords: 'sources registry licensing coverage gaps cache storage', desc: 'All documented providers, licenses & regional gaps', badge: 'Sources' },
  ];
  for (const w of workspaceLinks) {
    if (w.keywords.includes(low) || w.title.toLowerCase().includes(low)) {
      results.push({
        id: `ws-${w.hash}`,
        category: 'Workspaces',
        title: w.title,
        matchReason: w.desc,
        badgeLabel: w.badge,
        badgeTone: 'accent',
        score: 78,
        action: { kind: 'route', hash: w.hash },
      });
    }
  }

  return results.sort((a, b) => b.score - a.score);
}
