// apps/server/src/modules/shared/data/source.ts
//
// What every shared data source uses: a short in-memory cache and the DataSourceResult wrapper.
// The cache is per server instance and only absorbs repeat reads (a page opened twice, a model
// run right after the page load); it is not a store. A failed read is never cached.

import type { DataSourceKey, DataSourceResult } from '@argos/types';

const MAX_ENTRIES = 500;

interface Entry {
  expiresAt: number;
  value: Promise<DataSourceResult<unknown>>;
}

const cache = new Map<string, Entry>();

/**
 * Reads through the cache: a hit returns the stored result (with its original fetchedAt), a
 * miss calls `load` once even when several callers ask at the same time.
 */
export function liveSource<T>(
  source: DataSourceKey,
  key: string,
  ttlMs: number,
  load: () => Promise<T>,
): Promise<DataSourceResult<T>> {
  const cacheKey = `${source}:${key}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.value as Promise<DataSourceResult<T>>;

  const value = load().then((data) => ({ source, freshness: 'live' as const, fetchedAt: new Date().toISOString(), data }));
  value.catch(() => cache.delete(cacheKey));
  if (cache.size >= MAX_ENTRIES) {
    for (const [k, entry] of cache) if (entry.expiresAt <= Date.now()) cache.delete(k);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  }
  cache.set(cacheKey, { expiresAt: Date.now() + ttlMs, value });
  return value;
}
