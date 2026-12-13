// Computed data (standings, stats, leaders, schedules) kept in memory until the data it comes
// from changes. Each league has a version; a save bumps it on this instance and tells the other
// instances through the bus. Entries also expire after a while, in case a notice was missed.
import { bus } from '@/lib/live/bus';

type Entry = { v: string; at: number; value: unknown };
const MAX_ENTRIES = 2000;
const MAX_AGE_MS = 10 * 60_000;

interface Store {
  versions: Map<string, number>;
  entries: Map<string, Entry>;
  inflight: Map<string, Promise<unknown>>;
  wired: boolean;
}
const g = globalThis as unknown as { __hwCache?: Store };
const store: Store = g.__hwCache ?? (g.__hwCache = { versions: new Map(), entries: new Map(), inflight: new Map(), wired: false });

function wire() {
  if (store.wired) return;
  store.wired = true;
  bus.on('hw_cache', (msg: { scopes?: string[] }) => {
    for (const s of msg?.scopes || []) store.versions.set(s, (store.versions.get(s) || 0) + 1);
  });
  bus.on('reconnect', () => store.entries.clear());
}

export const scopes = {
  league: (id: number) => `league:${id}`,
  /** a league's final results: standings, stats, records */
  results: (leagueId: number) => `results:${leagueId}`,
  game: (id: number) => `game:${id}`,
  platform: () => 'platform',
};

function versionKey(deps: string[]) {
  return deps.map(d => `${d}@${store.versions.get(d) || 0}`).join('|');
}

/**
 * The cached value of fn for `key`, recomputed when one of `deps` changed (or after maxAgeMs).
 * Concurrent callers share one computation.
 */
export async function cached<T>(key: string, deps: string[], fn: () => Promise<T>, maxAgeMs = MAX_AGE_MS): Promise<T> {
  wire();
  const v = versionKey(deps);
  const hit = store.entries.get(key);
  if (hit && hit.v === v && Date.now() - hit.at < maxAgeMs) {
    store.entries.delete(key);
    store.entries.set(key, hit); // most recently used last
    return hit.value as T;
  }
  const flightKey = `${key}#${v}`;
  const running = store.inflight.get(flightKey);
  if (running) return running as Promise<T>;
  const p = fn().then(value => {
    store.entries.set(key, { v, at: Date.now(), value });
    if (store.entries.size > MAX_ENTRIES) {
      for (const k of store.entries.keys()) {
        store.entries.delete(k);
        if (store.entries.size <= MAX_ENTRIES * 0.8) break;
      }
    }
    return value;
  }).finally(() => store.inflight.delete(flightKey));
  store.inflight.set(flightKey, p);
  return p;
}

/** Data behind these scopes changed: drop what was computed from it, here and on every instance. */
export function invalidate(...changed: string[]): void {
  wire();
  if (!changed.length) return;
  for (const s of changed) store.versions.set(s, (store.versions.get(s) || 0) + 1);
  // the other instances learn it through the bus (this one counts it twice, which is harmless)
  bus.publish('hw_cache', { scopes: changed }).catch(() => {});
}

/** Everything about a league changed (an office save): its pages and its results. */
export function invalidateLeague(leagueId: number): void {
  invalidate(scopes.league(leagueId), scopes.results(leagueId));
}

export function clearAllCaches(): void {
  store.entries.clear();
}
