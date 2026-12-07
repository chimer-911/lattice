interface CacheEnvelope<T> {
  key: string;
  value: T;
  storedAt: number;
  expiresAt: number;
}

const DB_NAME = 'reticle_obsidia_cache_v2';
const STORE_KV = 'kv_cache';
const STORE_INV = 'investigations';
const MAX_LRU = 180;

const lru = new Map<string, CacheEnvelope<unknown>>();
const inflight = new Map<string, Promise<unknown>>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_KV)) {
            db.createObjectStore(STORE_KV, { keyPath: 'key' });
          }
          if (!db.objectStoreNames.contains(STORE_INV)) {
            db.createObjectStore(STORE_INV, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

export async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbPut<T>(storeName: string, val: T): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(val);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearCachedKvStore(): Promise<void> {
  lru.clear();
  inflight.clear();
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getCacheStats(): Promise<{ memoryEntries: number; inflight: number; persistedEntries: number }> {
  const db = await openDb();
  let persistedEntries = 0;
  if (db) {
    persistedEntries = await new Promise<number>((resolve) => {
      try {
        const tx = db.transaction(STORE_KV, 'readonly');
        const req = tx.objectStore(STORE_KV).count();
        req.onsuccess = () => resolve(req.result || 0);
        req.onerror = () => resolve(0);
      } catch {
        resolve(0);
      }
    });
  }
  return { memoryEntries: lru.size, inflight: inflight.size, persistedEntries };
}

export function formatCacheAge(storedAt: number | null, nowMs = Date.now()): string {
  if (!storedAt || !Number.isFinite(storedAt)) return 'Unknown age';
  const diffSec = Math.max(0, Math.round((nowMs - storedAt) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return `${Math.round(diffHr / 24)}d ago`;
}

function lruSet<T>(key: string, env: CacheEnvelope<T>): void {
  if (lru.has(key)) lru.delete(key);
  lru.set(key, env);
  if (lru.size > MAX_LRU) {
    const oldest = lru.keys().next().value;
    if (oldest !== undefined) lru.delete(oldest);
  }
}

export interface FetchCachedResult<T> {
  value: T | null;
  fromCache: boolean;
  stale: boolean;
  aborted?: boolean;
  storedAt: number | null;
  latencyMs: number;
  error?: string;
}

export interface FetchCacheOptions<T> {
  forceRefresh?: boolean;
  signal?: AbortSignal;
  /** Return a human reason string if payload is degraded or malformed; preserves prior cached value instead of overwriting. */
  validate?: (val: T) => string | null;
}

/**
 * Single-flight deduplicated fetch with LRU memory + IndexedDB persistent cache,
 * caller AbortSignal cancellation, runtime response validation, and stale-cache fallback.
 */
export async function fetchWithCache<T>(
  key: string,
  fetcher: (signal?: AbortSignal) => Promise<T>,
  ttlMs: number,
  options: boolean | FetchCacheOptions<T> = false,
): Promise<FetchCachedResult<T>> {
  const opts: FetchCacheOptions<T> = typeof options === 'boolean' ? { forceRefresh: options } : options;
  const forceRefresh = Boolean(opts.forceRefresh);
  const signal = opts.signal;
  const now = Date.now();

  if (signal?.aborted) {
    const fallback = (lru.get(key) as CacheEnvelope<T> | undefined) ?? (await idbGet<CacheEnvelope<T>>(STORE_KV, key));
    return {
      value: fallback?.value ?? null,
      fromCache: Boolean(fallback),
      stale: Boolean(fallback),
      aborted: true,
      storedAt: fallback?.storedAt ?? null,
      latencyMs: 0,
      error: 'Request cancelled',
    };
  }

  if (!forceRefresh) {
    const memHit = lru.get(key) as CacheEnvelope<T> | undefined;
    if (memHit && memHit.expiresAt > now) {
      return { value: memHit.value, fromCache: true, stale: false, storedAt: memHit.storedAt, latencyMs: 0 };
    }
    const idbHit = await idbGet<CacheEnvelope<T>>(STORE_KV, key);
    if (idbHit && idbHit.expiresAt > now) {
      lruSet(key, idbHit);
      return { value: idbHit.value, fromCache: true, stale: false, storedAt: idbHit.storedAt, latencyMs: 0 };
    }
  }

  // Only share inflight promise when caller didn't supply a scoped signal that could abort independently
  if (!signal && inflight.has(key)) {
    return inflight.get(key) as Promise<FetchCachedResult<T>>;
  }

  const run = (async (): Promise<FetchCachedResult<T>> => {
    const t0 = performance.now();
    try {
      const fresh = await fetcher(signal);
      const invalidReason = opts.validate ? opts.validate(fresh) : null;
      if (invalidReason) {
        const fallback = (lru.get(key) as CacheEnvelope<T> | undefined) ?? (await idbGet<CacheEnvelope<T>>(STORE_KV, key));
        if (fallback) {
          return {
            value: fallback.value,
            fromCache: true,
            stale: true,
            storedAt: fallback.storedAt,
            latencyMs: Math.round(performance.now() - t0),
            error: `Stale · updated ${formatCacheAge(fallback.storedAt)} (${invalidReason})`,
          };
        }
        return {
          value: fresh,
          fromCache: false,
          stale: true,
          storedAt: null,
          latencyMs: Math.round(performance.now() - t0),
          error: invalidReason,
        };
      }

      const ts = Date.now();
      const env: CacheEnvelope<T> = { key, value: fresh, storedAt: ts, expiresAt: ts + ttlMs };
      lruSet(key, env);
      await idbPut(STORE_KV, env);
      return { value: fresh, fromCache: false, stale: false, storedAt: ts, latencyMs: Math.round(performance.now() - t0) };
    } catch (err) {
      const isAbort = Boolean(signal?.aborted) || (err instanceof Error && err.name === 'AbortError');
      const msg = isAbort ? 'Request cancelled' : err instanceof Error ? err.message : String(err);
      const fallback = (lru.get(key) as CacheEnvelope<T> | undefined) ?? (await idbGet<CacheEnvelope<T>>(STORE_KV, key));
      if (isAbort) {
        return {
          value: fallback?.value ?? null,
          fromCache: Boolean(fallback),
          stale: Boolean(fallback),
          aborted: true,
          storedAt: fallback?.storedAt ?? null,
          latencyMs: Math.round(performance.now() - t0),
          error: msg,
        };
      }
      if (fallback) {
        return {
          value: fallback.value,
          fromCache: true,
          stale: true,
          storedAt: fallback.storedAt,
          latencyMs: Math.round(performance.now() - t0),
          error: `Stale · updated ${formatCacheAge(fallback.storedAt)} (${msg})`,
        };
      }
      return {
        value: null,
        fromCache: false,
        stale: false,
        storedAt: null,
        latencyMs: Math.round(performance.now() - t0),
        error: msg,
      };
    } finally {
      if (!signal) inflight.delete(key);
    }
  })();

  if (!signal) inflight.set(key, run);
  return run;
}

export const INVESTIGATIONS_STORE = STORE_INV;
export function getMemoryCacheStats(): { entries: number; inflight: number } {
  return { entries: lru.size, inflight: inflight.size };
}

const WATCH_RULES_KEY = 'reticle_watch_rules_v1';

export async function loadWatchRules<T = unknown>(): Promise<T[]> {
  try {
    const idbHit = await idbGet<CacheEnvelope<T[]>>(STORE_KV, WATCH_RULES_KEY);
    if (idbHit && Array.isArray(idbHit.value)) {
      return idbHit.value;
    }
  } catch {}
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(WATCH_RULES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as T[];
      }
    }
  } catch {}
  return [];
}

export async function saveWatchRules<T = unknown>(rules: T[]): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WATCH_RULES_KEY, JSON.stringify(rules));
    }
  } catch {}
  await idbPut<CacheEnvelope<T[]>>(STORE_KV, {
    key: WATCH_RULES_KEY,
    value: rules,
    storedAt: Date.now(),
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
}

const BRIEF_FEEDBACK_KEY = 'reticle_brief_feedback_v1';

export async function loadBriefFeedback<T = unknown>(): Promise<T[]> {
  try {
    const idbHit = await idbGet<CacheEnvelope<T[]>>(STORE_KV, BRIEF_FEEDBACK_KEY);
    if (idbHit && Array.isArray(idbHit.value)) return idbHit.value;
  } catch {}
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(BRIEF_FEEDBACK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as T[];
      }
    }
  } catch {}
  return [];
}

export async function saveBriefFeedback<T = unknown>(entries: T[]): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BRIEF_FEEDBACK_KEY, JSON.stringify(entries));
    }
  } catch {}
  await idbPut<CacheEnvelope<T[]>>(STORE_KV, {
    key: BRIEF_FEEDBACK_KEY,
    value: entries,
    storedAt: Date.now(),
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
}
