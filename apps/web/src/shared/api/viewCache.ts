/**
 * Lightweight session-scoped in-memory stale-while-revalidate cache.
 * Eliminates skeleton flashes when switching back to visited workspace pages
 * while always refreshing fresh data in the background.
 */

interface CacheEntry<T> {
  data: T;
  updatedAt: number;
}

const store = new Map<string, CacheEntry<unknown>>();
const MAX_ENTRIES = 60;

function makeKey(owner: string, key: string): string {
  return `${owner}::${key}`;
}

export function readViewCache<T>(owner: string, key: string, maxAgeMs = 5 * 60 * 1000): T | undefined {
  const full = makeKey(owner, key);
  const entry = store.get(full);
  if (!entry) return undefined;
  if (Date.now() - entry.updatedAt > maxAgeMs) {
    store.delete(full);
    return undefined;
  }
  return entry.data as T;
}

/**
 * Checks whether a cached entry is still within its fresh window (default 25s).
 * Never deletes stale entries so stale-while-revalidate reads can still render immediately.
 */
export function isViewCacheFresh(owner: string, key: string, freshMs = 25_000): boolean {
  const full = makeKey(owner, key);
  const entry = store.get(full);
  if (!entry) return false;
  return Date.now() - entry.updatedAt <= freshMs;
}

export function writeViewCache<T>(owner: string, key: string, data: T): void {
  const full = makeKey(owner, key);
  if (store.has(full)) store.delete(full);
  store.set(full, { data, updatedAt: Date.now() });
  if (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
}

export function invalidateViewCache(owner?: string, prefix?: string): void {
  if (!owner) {
    store.clear();
    return;
  }
  const needle = prefix ? makeKey(owner, prefix) : `${owner}::`;
  for (const key of store.keys()) {
    if (key.startsWith(needle)) {
      store.delete(key);
    }
  }
}
