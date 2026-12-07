import type { TopTabId } from '../types/domain';

export type RouteKind =
  | 'home'
  | 'place'
  | 'events'
  | 'compare'
  | 'transport'
  | 'space'
  | 'network'
  | 'cameras'
  | 'monitor'
  | 'sources';

export type PlaceRouteKind = 'country' | 'loc' | 'chokepoint' | 'current';

export interface ParsedRoute {
  kind: RouteKind;
  hash: string;
  title: string;
  tab: TopTabId;
  placeKind?: PlaceRouteKind;
  iso2?: string;
  lat?: number;
  lon?: number;
  portId?: string;
  label?: string;
}

export interface NavDestination {
  kind: RouteKind;
  hash: string;
  label: string;
  summary: string;
}

export const PRIMARY_DESTINATIONS: NavDestination[] = [
  {
    kind: 'home',
    hash: '#/',
    label: 'Explore',
    summary: 'Overview, global search, and active verified digest',
  },
  {
    kind: 'events',
    hash: '#/events',
    label: 'Events & Alerts',
    summary: 'Earthquakes, wildfires, disasters, and reported disruptions',
  },
  {
    kind: 'compare',
    hash: '#/compare',
    label: 'Compare Economies',
    summary: 'Cross-country GDP, CPI inflation, power mix, and trade corridors',
  },
  {
    kind: 'transport',
    hash: '#/transport',
    label: 'Transport & Weather',
    summary: 'Aviation tracks, maritime chokepoints, and METAR airport weather',
  },
  {
    kind: 'space',
    hash: '#/space',
    label: 'Space & Imagery',
    summary: 'Satellite passes, launch schedule, solar weather, and Sentinel-2 scenes',
  },
  {
    kind: 'network',
    hash: '#/network',
    label: 'Network & Cyber',
    summary: 'Domain DNS/ASN routing, regional outages, CISA KEVs, and preprints',
  },
  {
    kind: 'cameras',
    hash: '#/cameras',
    label: 'Public Cameras',
    summary: 'Official agency highway and transit feeds with transparent status',
  },
  {
    kind: 'monitor',
    hash: '#/monitor',
    label: 'Monitor & Briefs',
    summary: 'Saved places, cited situation notes, and research relationships',
  },
  {
    kind: 'sources',
    hash: '#/sources',
    label: 'Sources & Coverage',
    summary: 'Upstream data providers, update cadences, licenses, and regional gaps',
  },
];

const STATIC_ROUTE_META: Record<Exclude<RouteKind, 'place'>, { hash: string; title: string; tab: TopTabId }> = {
  home: { hash: '#/', title: 'Explore', tab: 'earth' },
  events: { hash: '#/events', title: 'Events & Alerts', tab: 'events' },
  compare: { hash: '#/compare', title: 'Compare Countries & Economies', tab: 'economy' },
  transport: { hash: '#/transport', title: 'Airspace, Maritime & Weather', tab: 'mobility' },
  space: { hash: '#/space', title: 'Satellites & Earth Imagery', tab: 'space' },
  network: { hash: '#/network', title: 'Network, Routing & Cyber', tab: 'signals' },
  cameras: { hash: '#/cameras', title: 'Public Cameras & Agencies', tab: 'cctv' },
  monitor: { hash: '#/monitor', title: 'Monitor & Saved Briefs', tab: 'ontology' },
  sources: { hash: '#/sources', title: 'Data Sources & Coverage', tab: 'earth' },
};

const ROUTE_ALIASES: Record<string, Exclude<RouteKind, 'place'>> = {
  '': 'home',
  earth: 'home',
  home: 'home',
  explore: 'home',
  events: 'events',
  hazards: 'events',
  compare: 'compare',
  economy: 'compare',
  transport: 'transport',
  mobility: 'transport',
  space: 'space',
  network: 'network',
  signals: 'network',
  cyber: 'network',
  cameras: 'cameras',
  cctv: 'cameras',
  monitor: 'monitor',
  ontology: 'monitor',
  briefs: 'monitor',
  sources: 'sources',
};

export function buildPlaceCountryHash(iso2: string): string {
  const clean = iso2.trim().toUpperCase();
  return clean ? `#/place/country/${encodeURIComponent(clean)}` : '#/place';
}

export function buildPlaceCoordHash(lat: number, lon: number, label?: string): string {
  const coords = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  return label?.trim()
    ? `#/place/loc/${coords}?label=${encodeURIComponent(label.trim())}`
    : `#/place/loc/${coords}`;
}

export function buildPlaceChokepointHash(portId: string, label?: string): string {
  const base = `#/place/chokepoint/${encodeURIComponent(portId.trim())}`;
  return label?.trim() ? `${base}?label=${encodeURIComponent(label.trim())}` : base;
}

export function parseHashRoute(rawHash: string): ParsedRoute {
  const withoutHash = (rawHash || '').replace(/^#/, '');
  const [rawPath, rawQuery = ''] = withoutHash.split('?');
  const parts = rawPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return { kind: 'home', ...STATIC_ROUTE_META.home };
  }

  const head = parts[0].toLowerCase();
  if (head === 'place') {
    const query = new URLSearchParams(rawQuery);
    const labelParam = query.get('label') || undefined;
    const sub = (parts[1] || '').toLowerCase();

    if (sub === 'country' && parts[2]) {
      const iso2 = decodeURIComponent(parts[2]).toUpperCase();
      return {
        kind: 'place',
        hash: `#/place/country/${encodeURIComponent(iso2)}`,
        title: `Country · ${iso2}`,
        tab: 'earth',
        placeKind: 'country',
        iso2,
        label: labelParam,
      };
    }

    if (sub === 'chokepoint' && parts[2]) {
      const portId = decodeURIComponent(parts[2]);
      return {
        kind: 'place',
        hash: buildPlaceChokepointHash(portId, labelParam),
        title: labelParam || `Port / Chokepoint · ${portId}`,
        tab: 'earth',
        placeKind: 'chokepoint',
        portId,
        label: labelParam,
      };
    }

    if (sub === 'loc' && parts[2]) {
      const [latStr, lonStr] = decodeURIComponent(parts[2]).split(',');
      const lat = Number(latStr);
      const lon = Number(lonStr);
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        return {
          kind: 'place',
          hash: buildPlaceCoordHash(lat, lon, labelParam),
          title: labelParam || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
          tab: 'earth',
          placeKind: 'loc',
          lat,
          lon,
          label: labelParam,
        };
      }
    }

    return {
      kind: 'place',
      hash: '#/place',
      title: 'Place Briefing',
      tab: 'earth',
      placeKind: 'current',
    };
  }

  const mapped = ROUTE_ALIASES[head];
  if (mapped) {
    return { kind: mapped, ...STATIC_ROUTE_META[mapped] };
  }

  // Fallback unknown hashes to Explore home calmly without throwing
  return { kind: 'home', ...STATIC_ROUTE_META.home };
}

export function routeForTab(tab: TopTabId): ParsedRoute {
  const hit = (Object.entries(STATIC_ROUTE_META) as Array<[Exclude<RouteKind, 'place'>, { hash: string; title: string; tab: TopTabId }]>)
    .find(([kind, meta]) => meta.tab === tab && kind !== 'sources');
  if (!hit) return { kind: 'home', ...STATIC_ROUTE_META.home };
  return { kind: hit[0], ...hit[1] };
}

/** In-memory per-route scroll store used across Back/Forward hash navigation. */
export class RouteScrollMemory {
  private positions = new Map<string, number>();

  save(hash: string, scrollY: number): void {
    const key = parseHashRoute(hash).hash;
    this.positions.set(key, Math.max(0, Math.round(scrollY)));
  }

  get(hash: string): number {
    const key = parseHashRoute(hash).hash;
    return this.positions.get(key) ?? 0;
  }

  has(hash: string): boolean {
    const key = parseHashRoute(hash).hash;
    return this.positions.has(key);
  }

  clear(): void {
    this.positions.clear();
  }
}

export interface HashRouterCallbacks {
  onRoute: (route: ParsedRoute, opts: { fromHistory: boolean; restoreScrollY: number }) => void;
}

export class HashRouter {
  private cb: HashRouterCallbacks;
  private scrollMemory = new RouteScrollMemory();
  private currentHash: string;
  private transitionLockUntil = 0;

  constructor(cb: HashRouterCallbacks) {
    this.cb = cb;
    this.currentHash = parseHashRoute(window.location.hash).hash;
  }

  start(): ParsedRoute {
    const initial = parseHashRoute(window.location.hash || '#/');
    this.currentHash = initial.hash;
    if (!window.location.hash || window.location.hash !== initial.hash) {
      try {
        window.history.replaceState(null, '', initial.hash);
      } catch {
        window.location.hash = initial.hash;
      }
    }

    window.addEventListener('hashchange', () => {
      const next = parseHashRoute(window.location.hash);
      if (next.hash === this.currentHash) return;
      // Browser Back / Forward triggered hashchange; restore previous scroll offset
      this.transitionLockUntil = Date.now() + 80;
      this.currentHash = next.hash;
      const restoreY = this.scrollMemory.get(next.hash);
      this.cb.onRoute(next, { fromHistory: true, restoreScrollY: restoreY });
    });

    window.addEventListener(
      'scroll',
      () => {
        if (Date.now() < this.transitionLockUntil) return;
        this.scrollMemory.save(this.currentHash, window.scrollY);
      },
      { passive: true },
    );

    return initial;
  }

  getCurrentRoute(): ParsedRoute {
    return parseHashRoute(this.currentHash);
  }

  navigate(hash: string, opts: { replace?: boolean; preserveScroll?: boolean } = {}): ParsedRoute {
    this.scrollMemory.save(this.currentHash, window.scrollY);
    const parsed = parseHashRoute(hash);
    if (parsed.hash === this.currentHash) {
      this.cb.onRoute(parsed, { fromHistory: false, restoreScrollY: opts.preserveScroll ? window.scrollY : 0 });
      return parsed;
    }

    this.transitionLockUntil = Date.now() + 80;
    this.currentHash = parsed.hash;
    if (opts.replace) {
      try {
        window.history.replaceState(null, '', parsed.hash);
      } catch {
        window.location.hash = parsed.hash;
      }
    } else {
      window.location.hash = parsed.hash;
    }

    const restoreY = opts.preserveScroll ? this.scrollMemory.get(parsed.hash) : 0;
    this.cb.onRoute(parsed, { fromHistory: false, restoreScrollY: restoreY });
    return parsed;
  }
}
