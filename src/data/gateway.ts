import { fetchWithCache, formatCacheAge } from './cache';
import { sourceRegistry } from '../registry/sources';
import type { CountryMeta, SourceDefinition } from '../types/domain';

export class GatewayHttpError extends Error {
  readonly status: number;
  readonly rateLimited: boolean;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GatewayHttpError';
    this.status = status;
    this.rateLimited = status === 429;
  }
}

const activeScopeControllers = new Map<string, AbortController>();

export function abortScopeRequests(scope: string): void {
  const prev = activeScopeControllers.get(scope);
  if (prev) {
    prev.abort();
    activeScopeControllers.delete(scope);
  }
}

export function resetScopeSignal(scope: string): AbortSignal {
  abortScopeRequests(scope);
  const ctrl = new AbortController();
  activeScopeControllers.set(scope, ctrl);
  return ctrl.signal;
}

export function abortCountryRequests(): void {
  abortScopeRequests('country_dossier');
}

function createCombinedSignal(timeoutMs: number, externalSignal?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException('Request timed out', 'TimeoutError')), timeoutMs);
  const onExternalAbort = () => ctrl.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      ctrl.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export async function jsonGet<T>(url: string, timeoutMs = 14000, externalSignal?: AbortSignal): Promise<T> {
  const { signal, cleanup } = createCombinedSignal(timeoutMs, externalSignal);
  try {
    const r = await fetch(url, { signal });
    if (r.status === 429) {
      throw new GatewayHttpError('Rate limited (HTTP 429)', 429);
    }
    if (!r.ok) {
      throw new GatewayHttpError(`Upstream HTTP ${r.status}`, r.status);
    }
    const text = await r.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Malformed JSON payload from upstream');
    }
    if (parsed == null || typeof parsed !== 'object') {
      throw new Error('Unexpected non-object payload from upstream');
    }
    return parsed as T;
  } finally {
    cleanup();
  }
}

function defaultDegradedValidator<T>(val: T): string | null {
  if (!isPlainRecord(val) && !Array.isArray(val)) return 'Unexpected response format';
  if (isPlainRecord(val) && val.degraded === true) {
    return typeof val.reason === 'string' && val.reason.trim() ? val.reason : 'Upstream provider degraded';
  }
  return null;
}

export interface TrackedFetchResult<T> {
  data: T | null;
  stale: boolean;
  aborted?: boolean;
  storedAt: number | null;
  error?: string;
}

async function trackedFetch<T>(
  sourceId: string,
  cacheKey: string,
  url: string,
  ttlMs: number,
  countFn?: (d: T) => number | null,
  forceRefresh = false,
  signal?: AbortSignal,
  validate: (val: T) => string | null = defaultDegradedValidator,
): Promise<TrackedFetchResult<T>> {
  const res = await fetchWithCache<T>(
    cacheKey,
    (sig) => jsonGet<T>(url, 14000, sig),
    ttlMs,
    { forceRefresh, signal, validate },
  );

  if (res.aborted) {
    return { data: res.value, stale: res.stale, aborted: true, storedAt: res.storedAt, error: res.error };
  }

  const isDegradedFresh = Boolean(
    res.value && isPlainRecord(res.value) && (res.value as Record<string, unknown>).degraded === true && !res.fromCache,
  );
  const rawReason = res.value && isPlainRecord(res.value) ? (res.value as Record<string, unknown>).reason : undefined;

  if (res.value !== null && !isDegradedFresh) {
    const age = formatCacheAge(res.storedAt);
    sourceRegistry.recordHealth({
      sourceId,
      status: res.stale ? 'stale' : 'ok',
      lastUpdatedAt: new Date(res.storedAt || Date.now()).toISOString(),
      latencyMs: res.latencyMs,
      recordCount: countFn ? countFn(res.value) : 1,
      reason: res.stale ? res.error || `Stale · updated ${age}` : undefined,
    });
  } else {
    sourceRegistry.recordHealth({
      sourceId,
      status: 'unavailable',
      lastUpdatedAt: null,
      latencyMs: res.latencyMs,
      recordCount: null,
      reason: res.error || (typeof rawReason === 'string' ? rawReason : 'Upstream unavailable'),
    });
  }
  return { data: res.value, stale: res.stale, storedAt: res.storedAt, error: res.error };
}

export interface ServerCapabilities {
  postgresConfigured: boolean;
  persistenceMode?: string;
  persistenceNote?: string;
  aiProviders: { groqEnv: boolean; openrouterEnv: boolean; geminiEnv?: boolean };
}

export async function loadSourceRegistryFromServer(): Promise<ServerCapabilities> {
  try {
    const res = await jsonGet<{
      ok: boolean;
      data: { sources: SourceDefinition[]; capabilities: ServerCapabilities };
    }>('/api/v1/sources');
    if (Array.isArray(res?.data?.sources)) sourceRegistry.loadDefinitions(res.data.sources);
    return res?.data?.capabilities || {
      postgresConfigured: false,
      persistenceMode: 'client_indexeddb',
      aiProviders: { groqEnv: false, openrouterEnv: false },
    };
  } catch {
    return {
      postgresConfigured: false,
      persistenceMode: 'client_indexeddb',
      persistenceNote: 'Could not query /api/v1/sources; running offline/cached definitions.',
      aiProviders: { groqEnv: false, openrouterEnv: false },
    };
  }
}

export interface GlobalEventProgressPayload {
  usgs?: unknown[];
  emsc?: unknown[];
  fires?: unknown[];
  gdacs?: unknown[];
  eonet?: unknown[];
  gdelt?: unknown[];
  spacewx?: Record<string, unknown> | null;
}

export async function fetchGlobalStreams(
  force = false,
  externalSignal?: AbortSignal,
  onEventProgress?: (partial: GlobalEventProgressPayload) => void,
) {
  const sig = externalSignal || (force ? resetScopeSignal('global_streams') : undefined);
  const partial: GlobalEventProgressPayload = {};
  const bump = () => {
    onEventProgress?.({ ...partial });
  };

  const [quakes, firms, gdacs, eonet, gdelt, rainviewer, buoys, spacewx, cables, portwatch, markets, kev, arxiv] =
    await Promise.all([
      trackedFetch<{ usgs?: unknown[]; emsc?: unknown[]; degraded?: boolean; reason?: string }>(
        'usgs_quakes',
        'intel:quakes',
        '/api/v1/quakes',
        120_000,
        (d) => (d.usgs?.length || 0) + (d.emsc?.length || 0),
        force,
        sig,
      ).then((r) => {
        partial.usgs = r.data?.usgs || [];
        partial.emsc = r.data?.emsc || [];
        bump();
        return r;
      }),
      trackedFetch<{ fires?: unknown[]; degraded?: boolean; reason?: string }>(
        'nasa_firms',
        'intel:firms',
        '/api/v1/firms',
        300_000,
        (d) => d.fires?.length || 0,
        force,
        sig,
      ).then((r) => {
        partial.fires = r.data?.fires || [];
        bump();
        return r;
      }),
      trackedFetch<{ events?: unknown[]; degraded?: boolean; reason?: string }>(
        'un_gdacs',
        'intel:gdacs',
        '/api/v1/gdacs',
        300_000,
        (d) => d.events?.length || 0,
        force,
        sig,
      ).then((r) => {
        partial.gdacs = r.data?.events || [];
        bump();
        return r;
      }),
      trackedFetch<{ events?: unknown[]; degraded?: boolean; reason?: string }>(
        'nasa_eonet',
        'intel:eonet',
        '/api/v1/eonet',
        600_000,
        (d) => d.events?.length || 0,
        force,
        sig,
      ).then((r) => {
        partial.eonet = r.data?.events || [];
        bump();
        return r;
      }),
      trackedFetch<{ events?: unknown[]; degraded?: boolean; reason?: string }>(
        'gdelt_v2',
        'intel:gdelt',
        '/api/v1/gdelt',
        300_000,
        (d) => d.events?.length || 0,
        force,
        sig,
      ),
      trackedFetch<{ host?: string; past?: Array<{ time: number; path: string }>; degraded?: boolean; reason?: string }>(
        'rainviewer',
        'intel:rainviewer',
        '/api/v1/rainviewer',
        180_000,
        (d) => d.past?.length || 0,
        force,
        sig,
      ),
      trackedFetch<{ buoys?: unknown[]; degraded?: boolean; reason?: string }>(
        'noaa_ndbc',
        'intel:buoys',
        '/api/v1/buoys',
        300_000,
        (d) => d.buoys?.length || 0,
        force,
        sig,
      ),
      trackedFetch<Record<string, unknown>>(
        'celestrak_swpc_stac',
        'intel:spacewx',
        '/api/v1/spacewx',
        120_000,
        () => 1,
        force,
        sig,
      ),
      trackedFetch<{ type: string; features?: unknown[]; degraded?: boolean; reason?: string }>(
        'net_infra_open',
        'intel:cablegeo',
        '/api/v1/cablegeo',
        3_600_000,
        (d) => d.features?.length || 0,
        false,
        sig,
      ),
      trackedFetch<{ chokepoints?: unknown[]; degraded?: boolean; reason?: string }>(
        'imf_portwatch',
        'intel:portwatch',
        '/api/v1/portwatch',
        1_800_000,
        (d) => d.chokepoints?.length || 0,
        force,
        sig,
      ),
      trackedFetch<{
        quotes?: Array<{ sym: string; label: string; unit: string; price: number; chgPct: number; series: number[] }>;
        fredBrent?: Array<{ date: string; val: number }>;
        degraded?: boolean;
        reason?: string;
      }>(
        'yahoo_fred_ecb',
        'intel:markets',
        '/api/v1/markets',
        300_000,
        (d) => d.quotes?.length || 0,
        force,
        sig,
      ),
      trackedFetch<{ latest?: unknown[]; degraded?: boolean; reason?: string }>(
        'net_infra_open',
        'intel:kev',
        '/api/v1/kev',
        600_000,
        (d) => d.latest?.length || 0,
        force,
        sig,
      ),
      trackedFetch<{ papers?: unknown[]; degraded?: boolean; reason?: string }>(
        'net_infra_open',
        'intel:arxiv',
        '/api/v1/arxiv',
        600_000,
        (d) => d.papers?.length || 0,
        force,
        sig,
      ),
    ]);

  if (quakes.data?.emsc && !quakes.aborted) {
    sourceRegistry.recordHealth({
      sourceId: 'emsc_quakes',
      status: quakes.stale ? 'stale' : 'ok',
      lastUpdatedAt: new Date(quakes.storedAt || Date.now()).toISOString(),
      latencyMs: 0,
      recordCount: quakes.data.emsc.length,
      reason: quakes.stale ? quakes.error : undefined,
    });
  }

  return { quakes, firms, gdacs, eonet, gdelt, rainviewer, buoys, spacewx, cables, portwatch, markets, kev, arxiv };
}

export async function fetchCountryIntelBundle(c: CountryMeta, localNewsQuery?: string, externalSignal?: AbortSignal) {
  const scopeSig = externalSignal || resetScopeSignal('country_dossier');
  const hasCoords = Number.isFinite(c.lat) && Number.isFinite(c.lon) && !(c.lat === 0 && c.lon === 0);
  const lat = hasCoords ? c.lat : 0;
  const lon = hasCoords ? c.lon : 0;
  const nQuery = (localNewsQuery || c.name || '').trim() || c.iso2;
  const nKey = `news:${c.iso2}:${nQuery.toLowerCase().slice(0, 32)}`;
  const skippedWeather: TrackedFetchResult<Record<string, unknown>> = {
    data: null,
    stale: false,
    storedAt: null,
    error: 'Representative coordinates unpublished for this territory',
  };
  const [macroRes, weatherRes, climateRes, iodaRes, bgpRes, peerRes, newsRes] = await Promise.all([
    trackedFetch<Record<string, unknown>>(
      'world_bank',
      `macro:${c.iso2}`,
      `/api/v1/macro?country=${c.iso2}&num=${c.numCode || ''}`,
      1_800_000,
      undefined,
      false,
      scopeSig,
    ),
    hasCoords
      ? trackedFetch<Record<string, unknown>>(
          'open_meteo_era5',
          `wx:${lat.toFixed(1)},${lon.toFixed(1)}`,
          `/api/v1/weather?lat=${lat}&lon=${lon}`,
          180_000,
          undefined,
          false,
          scopeSig,
        )
      : Promise.resolve(skippedWeather),
    hasCoords
      ? trackedFetch<Record<string, unknown>>(
          'open_meteo_era5',
          `clim:${lat.toFixed(1)},${lon.toFixed(1)}`,
          `/api/v1/climate?lat=${lat}&lon=${lon}`,
          1_800_000,
          undefined,
          false,
          scopeSig,
        )
      : Promise.resolve(skippedWeather),
    trackedFetch<{ degraded?: boolean; reason?: string; events?: unknown[]; signals?: unknown[] }>(
      'net_infra_open',
      `ioda:${c.iso2}`,
      `/api/v1/ioda?country=${c.iso2}`,
      180_000,
      (d) => d.events?.length ?? null,
      false,
      scopeSig,
    ),
    fetchWithCache<Record<string, unknown>>(
      `bgp:${c.iso2}`,
      (sig) => jsonGet(`/api/v1/bgp?country=${c.iso2}`, 12000, sig),
      900_000,
      { signal: scopeSig, validate: defaultDegradedValidator },
    ),
    fetchWithCache<{ ixps?: unknown[]; degraded?: boolean; reason?: string }>(
      `peer:${c.iso2}`,
      (sig) => jsonGet(`/api/v1/peering?country=${c.iso2}`, 12000, sig),
      600_000,
      { signal: scopeSig, validate: defaultDegradedValidator },
    ),
    trackedFetch<{ items?: Array<{ title: string; link: string; pubDate: string; source: string }>; degraded?: boolean }>(
      'google_news_rss',
      nKey,
      `/api/v1/news?q=${encodeURIComponent(nQuery)}`,
      300_000,
      (d) => d.items?.length ?? null,
      false,
      scopeSig,
    ),
  ]);

  if ((macroRes.data as { comtrade?: unknown } | null)?.comtrade && !macroRes.aborted) {
    sourceRegistry.recordHealth({
      sourceId: 'un_comtrade',
      status: macroRes.stale ? 'stale' : 'ok',
      lastUpdatedAt: new Date(macroRes.storedAt || Date.now()).toISOString(),
      latencyMs: 0,
      recordCount: 1,
      reason: macroRes.stale ? macroRes.error : undefined,
    });
  }

  return {
    cancelled: scopeSig.aborted,
    macroRes,
    weatherRes,
    climateRes,
    iodaRes,
    bgpRes,
    peerRes,
    newsRes,
  };
}

/** Lean comparison loader for up to 6 parallel countries without resetting the Place dossier abort scope. */
export async function fetchCompareCountryBundle(c: CountryMeta, externalSignal?: AbortSignal) {
  const [macroRes, bgpRes, peerRes] = await Promise.all([
    trackedFetch<Record<string, unknown>>(
      'world_bank',
      `macro:${c.iso2}`,
      `/api/v1/macro?country=${c.iso2}&num=${c.numCode || ''}`,
      1_800_000,
      undefined,
      false,
      externalSignal,
    ),
    fetchWithCache<Record<string, unknown>>(
      `bgp:${c.iso2}`,
      (sig) => jsonGet(`/api/v1/bgp?country=${c.iso2}`, 12000, sig),
      900_000,
      { signal: externalSignal, validate: defaultDegradedValidator },
    ),
    fetchWithCache<{ ixps?: unknown[]; degraded?: boolean; reason?: string }>(
      `peer:${c.iso2}`,
      (sig) => jsonGet(`/api/v1/peering?country=${c.iso2}`, 12000, sig),
      600_000,
      { signal: externalSignal, validate: defaultDegradedValidator },
    ),
  ]);
  return { macroRes, bgpRes, peerRes };
}

export async function fetchNetworkCountryBundle(iso2: string) {
  const cc = iso2.trim().toUpperCase().slice(0, 2);
  const scopeSig = resetScopeSignal('network_country');
  const [iodaRes, bgpRes, peerRes] = await Promise.all([
    trackedFetch<{ degraded?: boolean; reason?: string; events?: unknown[]; signals?: unknown[] }>(
      'net_infra_open',
      `ioda:${cc}`,
      `/api/v1/ioda?country=${encodeURIComponent(cc)}`,
      180_000,
      (d) => d.events?.length ?? null,
      false,
      scopeSig,
    ),
    fetchWithCache<Record<string, unknown>>(
      `bgp:${cc}`,
      (sig) => jsonGet(`/api/v1/bgp?country=${encodeURIComponent(cc)}`, 12000, sig),
      900_000,
      { signal: scopeSig, validate: defaultDegradedValidator },
    ),
    fetchWithCache<{ ixps?: unknown[]; degraded?: boolean; reason?: string }>(
      `peer:${cc}`,
      (sig) => jsonGet(`/api/v1/peering?country=${encodeURIComponent(cc)}`, 12000, sig),
      600_000,
      { signal: scopeSig, validate: defaultDegradedValidator },
    ),
  ]);
  return { cancelled: scopeSig.aborted, iso2: cc, iodaRes, bgpRes, peerRes };
}

export async function fetchAirspaceAround(lat: number, lon: number, dist = 160, signal?: AbortSignal) {
  return trackedFetch<{ aircraft?: unknown[]; source?: string; degraded?: boolean; reason?: string }>(
    'adsb_open',
    `adsb:${lat.toFixed(1)},${lon.toFixed(1)}:${dist}`,
    `/api/v1/adsb?lat=${lat}&lon=${lon}&dist=${dist}`,
    25_000,
    (d) => d.aircraft?.length ?? null,
    false,
    signal,
  );
}

export async function fetchBalticAis(signal?: AbortSignal) {
  return trackedFetch<{ features?: unknown[]; region?: string; degraded?: boolean; reason?: string }>(
    'digitraffic_ais',
    'ais:baltic',
    '/api/v1/ais',
    45_000,
    (d) => d.features?.length ?? null,
    false,
    signal,
  );
}

export async function fetchChokepointSeries(portid: string, signal?: AbortSignal) {
  return fetchWithCache<{ series?: Array<{ date: string; nTotal: number; nCargo: number; nTanker: number; capacity: number }>; degraded?: boolean }>(
    `pw_ts:${portid}`,
    (sig) => jsonGet(`/api/v1/portwatch?portid=${encodeURIComponent(portid)}`, 14000, sig),
    1_800_000,
    { signal, validate: defaultDegradedValidator },
  );
}

export async function fetchMetars(ids = 'KJFK,EGLL,RJTT,OMDB,VABB,WSSS,EDDF', signal?: AbortSignal) {
  return fetchWithCache<{ metars?: Array<{ icaoId?: string; rawOb?: string; temp?: number; wspd?: number; wdir?: number; fltcat?: string }>; degraded?: boolean }>(
    `metars:${ids}`,
    (sig) => jsonGet(`/api/v1/metar?ids=${encodeURIComponent(ids)}`, 12000, sig),
    120_000,
    { signal, validate: defaultDegradedValidator },
  );
}

export async function fetchLaunches(signal?: AbortSignal) {
  return fetchWithCache<{ launches?: Array<Record<string, unknown>>; degraded?: boolean }>(
    'space:launches',
    async (sig) => {
      const j = await jsonGet<{ launches?: Array<Record<string, unknown>>; results?: Array<Record<string, unknown>>; degraded?: boolean }>(
        '/api/v1/launches',
        12000,
        sig,
      );
      const list = Array.isArray(j.launches) ? j.launches : Array.isArray(j.results) ? j.results : [];
      return { launches: list, degraded: Boolean(j.degraded) };
    },
    600_000,
    { signal, validate: defaultDegradedValidator },
  );
}

export async function fetchSatellitesGroup(group: 'stations' | 'visual' | 'resource' | 'active', limit = 40, signal?: AbortSignal) {
  return fetchWithCache<{ group?: string; total?: number; satellites?: unknown[]; degraded?: boolean }>(
    `sats:${group}`,
    (sig) => jsonGet(`/api/v1/satellites?group=${encodeURIComponent(group)}&limit=${limit}`, 14000, sig),
    300_000,
    { signal, validate: defaultDegradedValidator },
  );
}

export async function fetchStacFootprints(lat: number, lon: number, signal?: AbortSignal) {
  return fetchWithCache<{ items?: Array<{ id?: string; datetime?: string; cloudCover?: number; preview?: string; bbox?: number[]; mgrs?: string }>; degraded?: boolean }>(
    `stac:${lat.toFixed(2)},${lon.toFixed(2)}`,
    async (sig) => {
      const j = await jsonGet<{
        degraded?: boolean;
        items?: Array<{ id?: string; datetime?: string; cloudCover?: number; preview?: string; bbox?: number[]; mgrs?: string }>;
        features?: Array<{
          id?: string;
          bbox?: number[];
          properties?: { datetime?: string; 'eo:cloud_cover'?: number; 'grid:code'?: string };
          assets?: { thumbnail?: { href?: string } };
        }>;
      }>(`/api/v1/stac?lat=${lat}&lon=${lon}`, 14000, sig);
      if (Array.isArray(j?.items)) return j;
      const items = (j?.features || []).map((f) => ({
        id: f.id,
        datetime: f.properties?.datetime || '',
        cloudCover: Math.round(f.properties?.['eo:cloud_cover'] ?? 0),
        preview: f.assets?.thumbnail?.href,
        bbox: f.bbox,
        mgrs: f.properties?.['grid:code'] || '',
      }));
      return { items, degraded: j?.degraded };
    },
    600_000,
    { signal, validate: defaultDegradedValidator },
  );
}

export async function fetchSignalsBundle(signal?: AbortSignal) {
  const sig = signal || resetScopeSignal('signals_bundle');
  const [c2Res, rwRes] = await Promise.all([
    fetchWithCache<{ c2?: Array<Record<string, unknown>>; degraded?: boolean }>('sig:c2', (s) => jsonGet('/api/v1/c2', 12000, s), 300_000, { signal: sig, validate: defaultDegradedValidator }),
    fetchWithCache<{ victims?: Array<Record<string, unknown>>; degraded?: boolean }>('sig:rw', (s) => jsonGet('/api/v1/ransomware', 12000, s), 300_000, { signal: sig, validate: defaultDegradedValidator }),
  ]);
  return { c2Res, rwRes };
}

export async function fetchDohAndAsn(domain: string, externalSignal?: AbortSignal) {
  const sig = externalSignal || resetScopeSignal('doh_recon');
  type DohRecords = { A?: Array<{ data: string }>; MX?: Array<{ data: string }>; TXT?: Array<{ data: string }> };
  const rawDoh = await jsonGet<{ domain?: string; records?: DohRecords; data?: { domain?: string; records?: DohRecords } }>(
    `/api/v1/doh?domain=${encodeURIComponent(domain)}`,
    6000,
    sig,
  );
  const records = rawDoh?.data?.records || rawDoh?.records || {};
  const ips = (records.A || []).map((a) => a.data).filter((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x));
  const asnResults = await Promise.all(
    ips.slice(0, 4).map((ip) =>
      jsonGet<{ data?: Record<string, unknown>; asnInfo?: unknown } & Record<string, unknown>>(
        `/api/v1/asn?target=${encodeURIComponent(ip)}`,
        4500,
        sig,
      )
        .then((res) => res?.data || res)
        .catch(() => null),
    ),
  );
  return { dohRes: { domain, records }, ips, asnResults };
}

export async function fetchArxivTopic(q: string, signal?: AbortSignal) {
  return fetchWithCache<{ papers?: Array<{ title: string; published: string; link: string; category: string }>; degraded?: boolean }>(
    `arxiv:${q}`,
    (sig) => jsonGet(`/api/v1/arxiv?q=${encodeURIComponent(q)}`, 12000, sig),
    600_000,
    { signal, validate: defaultDegradedValidator },
  );
}

export async function fetchElevationPath(lats: number[], lons: number[], signal?: AbortSignal) {
  return jsonGet<{ elevation?: number[] }>(
    `/api/v1/elev?lats=${encodeURIComponent(lats.map((x) => x.toFixed(4)).join(','))}&lons=${encodeURIComponent(lons.map((x) => x.toFixed(4)).join(','))}`,
    10000,
    signal,
  );
}

export async function fetchEcbAndFredMulti(signal?: AbortSignal) {
  return Promise.all([
    trackedFetch<{ ecb?: Array<{ date: string; usdPerEur: number }>; degraded?: boolean }>('yahoo_fred_ecb', 'ecb:usd', '/api/v1/ecb', 3_600_000, undefined, false, signal),
    fetchWithCache<{ series?: Array<{ id: string; points: Array<{ date: string; val: number }> }>; degraded?: boolean }>(
      'fred:multi',
      (sig) => jsonGet('/api/v1/fred', 12000, sig),
      3_600_000,
      { signal, validate: defaultDegradedValidator },
    ),
  ]);
}

export interface MilSortieRecord {
  hex: string;
  flight: string;
  reg: string;
  typeCode: string;
  role: string;
  lat: number;
  lon: number;
  altFt: number | null;
  gsKt: number | null;
  track: number | null;
  squawk: string;
  nic: number | null;
  nacp: number | null;
  ewDegraded: boolean;
}

export interface MilAdsbIntel {
  source: string;
  totalActive: number;
  geolocatedCount: number;
  ewDegradedCount: number;
  byRole: Record<string, number>;
  ewZones: MilSortieRecord[];
  sorties: MilSortieRecord[];
  degraded?: boolean;
}

export async function fetchMilAdsbIntel(signal?: AbortSignal): Promise<MilAdsbIntel> {
  const res = await jsonGet<{ data?: MilAdsbIntel } & MilAdsbIntel>('/api/v1/mil_adsb', 10000, signal);
  return res?.data || res;
}

export async function fetchSecFilingsIntel(q: string, forms = '8-K,10-K,4', signal?: AbortSignal) {
  const res = await jsonGet<{ data?: Record<string, unknown> } & Record<string, unknown>>(
    `/api/v1/sec_filings?q=${encodeURIComponent(q)}&forms=${encodeURIComponent(forms)}`,
    10000,
    signal,
  );
  return (res?.data || res) as {
    query: string;
    totalHits: number;
    filings: Array<{ id: string; company: string; form: string; fileDate: string; items: string[]; url: string }>;
    treasuryDebt: { recordDate: string; totalPublicDebtUsd: number; debtHeldByPublicUsd: number } | null;
  };
}

export async function fetchGleifEntityIntel(q: string, signal?: AbortSignal) {
  const res = await jsonGet<{ data?: Record<string, unknown> } & Record<string, unknown>>(
    `/api/v1/gleif_entity?q=${encodeURIComponent(q)}`,
    9000,
    signal,
  );
  return (res?.data || res) as {
    query: string;
    count: number;
    entities: Array<{
      lei: string;
      legalName: string;
      jurisdiction: string;
      status: string;
      category: string;
      city: string;
      country: string;
      bic: string[];
      parentLink: string | null;
      ultimateParentLink: string | null;
    }>;
  };
}

export async function fetchUsaspendingIntel(q = 'defense', signal?: AbortSignal) {
  const res = await jsonGet<{ data?: Record<string, unknown> } & Record<string, unknown>>(
    `/api/v1/usaspending?q=${encodeURIComponent(q)}`,
    11000,
    signal,
  );
  return (res?.data || res) as {
    query: string;
    awards: Array<{ awardId: string; recipient: string; amountUsd: number; agency: string; description: string }>;
    degraded?: boolean;
  };
}

export async function fetchCyberFusionIntel(cve = '', resource = '1.1.1.0/24', signal?: AbortSignal) {
  const res = await jsonGet<{ data?: Record<string, unknown> } & Record<string, unknown>>(
    `/api/v1/cyber_fusion?cve=${encodeURIComponent(cve)}&resource=${encodeURIComponent(resource)}`,
    10000,
    signal,
  );
  return (res?.data || res) as {
    enrichedCves: Array<{ cve: string; vendor: string; product: string; ransomware: string; epssPct: number | null; percentilePct: number | null }>;
    feodoActiveC2Count: number;
    feodoSample: Array<{ ip: string; port: number; malware: string; country: string }>;
    bgpStatus: { resource: string; origins: string[]; v4PeersSeeing: number | null; v4PeersTotal: number | null; lessSpecifics: number };
  };
}

export async function fetchSafecastRadIntel(lat?: number, lon?: number, signal?: AbortSignal) {
  const qs = Number.isFinite(lat) && Number.isFinite(lon) ? `?lat=${lat}&lon=${lon}` : '';
  const res = await jsonGet<{ data?: Record<string, unknown> } & Record<string, unknown>>(`/api/v1/safecast_rad${qs}`, 9000, signal);
  return (res?.data || res) as {
    peakUSvPerHr: number | null;
    readingsCount: number;
    readings: Array<{ id: number; lat: number; lon: number; rawValue: number; unit: string; uSvPerHr: number; elevated: boolean; capturedAt: string }>;
    airPlume: { pm2_5?: number; pm10?: number; nitrogen_dioxide?: number; sulphur_dioxide?: number; ozone?: number; dust?: number; us_aqi?: number; uv_index?: number } | null;
  };
}

export async function fetchGoesXrayIntel(signal?: AbortSignal) {
  const res = await jsonGet<{ data?: Record<string, unknown> } & Record<string, unknown>>('/api/v1/goes_xray', 9000, signal);
  return (res?.data || res) as {
    satellite: number;
    currentClass: string;
    currentFlux: number | null;
    peak24hClass: string;
    peak24hTime: string | null;
    radioBlackoutScale: string;
    hfCutoffMhz: number;
    sampleCount: number;
  };
}

export async function fetchChokepointPhysicsIntel(corridor = 'hormuz', signal?: AbortSignal) {
  const res = await jsonGet<{ data?: Record<string, unknown> } & Record<string, unknown>>(
    `/api/v1/chokepoint_physics?corridor=${encodeURIComponent(corridor)}`,
    9000,
    signal,
  );
  return (res?.data || res) as {
    corridorName: string;
    marine: { waveHeightM: number | null; wavePeriodS: number | null; swellHeightM: number | null; waveDirDeg: number | null; wavePowerKwPerMeter: number; seaStateAlert: boolean };
    hydrology: { peakDischargeM3s: number | null; baselineMeanM3s: number | null; surgeRatio: number | null };
    pharmaRecalls: Array<{ recallNumber: string; classification: string; firm: string; product: string; reason: string; reportDate: string }>;
  };
}

export interface QuantAssetSeries {
  sym: string;
  name: string;
  sector: string;
  timeframe?: string;
  provider: string;
  dates: string[];
  opens?: number[];
  highs?: number[];
  lows?: number[];
  closes: number[];
  volumes: number[];
}

export interface QuantTerminalPayload {
  source: string;
  assets: QuantAssetSeries[];
  orderbookBtc: {
    pair: string;
    bids: Array<{ price: number; vol: number }>;
    asks: Array<{ price: number; vol: number }>;
    bidNotionalUsd: number;
    askNotionalUsd: number;
    imbalance: number;
  };
  sentiment: { value: number; label: string; history: number[] } | null;
  yieldCurve: { dgs10: { date: string; value: number } | null; t10y2y: { date: string; value: number } | null };
  fxRates: Record<string, number>;
}

export async function fetchQuantTerminalData(symbol = '', tf = '1D', signal?: AbortSignal): Promise<QuantTerminalPayload> {
  const qs = new URLSearchParams();
  if (symbol) qs.set('symbol', symbol);
  if (tf) qs.set('tf', tf);
  const res = await jsonGet<{ data?: QuantTerminalPayload } & QuantTerminalPayload>(
    `/api/v1/quant_terminal?${qs.toString()}`,
    12000,
    signal,
  );
  return res?.data || res;
}

export interface QuantTickPayload {
  symbol: string;
  price: number | null;
  prevClose: number | null;
  ts: string;
  orderbookBtc: QuantTerminalPayload['orderbookBtc'];
}

export async function fetchQuantTick(symbol: string, signal?: AbortSignal): Promise<QuantTickPayload> {
  const res = await jsonGet<{ data?: QuantTickPayload } & QuantTickPayload>(
    `/api/v1/quant_tick?symbol=${encodeURIComponent(symbol)}`,
    5000,
    signal,
  );
  return res?.data || res;
}

export interface TacticalReconPayload {
  source: string;
  coords: { lat: number; lon: number };
  reverseAddress: string | null;
  addressParts: Record<string, string> | null;
  weatherNowcast: {
    tempC: number | null;
    humidityPct: number | null;
    precipMm: number | null;
    cloudPct: number | null;
    visibilityKm: number | null;
    windKmh: number | null;
    gustsKmh: number | null;
    precipProbPct: number | null;
  };
  overheadAircraft: Array<{ hex: string; flight: string; typeCode: string; altFt: number | null; gsKt: number | null; milFlag: boolean }>;
  nearbyInfrastructure: Array<{ name: string; kind: string; distKm: number }>;
  wikiLandmarks: Array<{ title: string; distM: number; url: string }>;
}

export async function fetchTacticalRecon(lat: number, lon: number, signal?: AbortSignal): Promise<TacticalReconPayload> {
  const res = await jsonGet<{ data?: TacticalReconPayload } & TacticalReconPayload>(
    `/api/v1/tactical_recon?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`,
    8500,
    signal,
  );
  return res?.data || res;
}

export interface ThreatFusionPayload {
  source: string;
  fetchedAt: string;
  advisories: {
    level4Count: number;
    level3Count: number;
    highRisk: Array<{ country: string; level: number; title: string; updated: string; link: string }>;
  };
  sanctions: {
    secTotalHits: number;
    items: Array<{ kind: string; company: string; form: string; date: string; adsh: string }>;
  };
  thermalBlasts: {
    highMwCount: number;
    hotspots: Array<{ lat: number; lon: number; frp: number; conf: number }>;
  };
  milEw: {
    totalActive: number;
    ewDegradedCount: number;
    hotspots: Array<{ flight: string; type: string; lat: number; lon: number; nic: number | null; nacp: number | null }>;
  };
  milSats: {
    totalTracked: number;
    satellites: Array<{ name: string; noradId: number; inclinationDeg: number; meanMotion: number; omm: Record<string, unknown> }>;
  };
  securityWire: Array<{ title: string; link: string; pubDate: string; source: string; tsMs: number }>;
  cyberC2Count: number;
  kevTotal?: number;
  marketContagion: Array<{ sym: string; price: number; chgPct: number }>;
}

export async function fetchThreatFusion(signal?: AbortSignal): Promise<ThreatFusionPayload> {
  const res = await jsonGet<{ data?: ThreatFusionPayload } & ThreatFusionPayload>('/api/v1/threat_fusion', 10000, signal);
  return res?.data || res;
}

export interface EntityScreeningHit {
  kind: string;
  title: string;
  detail: string;
  ref: string;
}

export interface InterpolScreenResult {
  query: string;
  totalMatches: number;
  results: EntityScreeningHit[];
}

export async function searchInterpolNotices(q: string, nat = '', signal?: AbortSignal): Promise<InterpolScreenResult> {
  const qs = new URLSearchParams({ q, nat });
  const res = await jsonGet<{ data?: InterpolScreenResult } & InterpolScreenResult>(`/api/v1/interpol_screen?${qs.toString()}`, 8000, signal);
  return res?.data || res;
}

export async function geocodePlaceProxy(q: string, signal?: AbortSignal): Promise<{ label: string; lat: number; lon: number; country: string } | null> {
  interface RawPlace {
    name?: string;
    label?: string;
    lat: number;
    lon: number;
    country?: string;
    countryCode?: string;
  }
  const res = await jsonGet<{ data?: { places?: RawPlace[] }; places?: RawPlace[] }>(
    `/api/v1/nominatim?q=${encodeURIComponent(q)}`,
    7000,
    signal,
  );
  const places = res?.data?.places || res?.places || [];
  const p = places[0];
  if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null;
  const label = String(p.name || p.label || q).trim();
  const tailCountry = label.includes(',') ? label.split(',').pop()?.trim() || '' : '';
  return {
    label,
    lat: p.lat,
    lon: p.lon,
    country: String(p.country || p.countryCode || tailCountry || '').trim(),
  };
}

export interface CountrySecurityBrief {
  country: string;
  ukAlertStatus: string[];
  ukChangeDescription: string;
  ukUpdatedAt: string | null;
  usAdvisoryTitle: string | null;
  usAdvisoryLink: string | null;
  usAdvisoryUpdated: string | null;
}

export async function fetchCountrySecurityBrief(country: string, signal?: AbortSignal): Promise<CountrySecurityBrief> {
  const res = await jsonGet<{ data?: CountrySecurityBrief } & CountrySecurityBrief>(
    `/api/v1/country_security?country=${encodeURIComponent(country)}`,
    7500,
    signal,
  );
  return res?.data || res;
}
