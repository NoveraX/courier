import { studioHooksHere } from "../capabilities/studio-hooks";
import type { CacheStore } from "./cache-store";

/**
 * What a record's key names, read back: the partition its cache's scope
 * gave, and the call whose answer it is.
 *
 * @example
 * ```ts
 * const key: CacheKey = { partition: "public", source: "books", group: "shelf", method: "page", variables: { page: 2 } };
 * ```
 */
export interface CacheKey {
  /** The partition: `"public"`, a `"session"` cache's digest, or what a scope function returned. */
  readonly partition: string;
  readonly source: string;
  readonly group: string | undefined;
  readonly method: string;
  /** The call's variables, as JSON read them back. */
  readonly variables: unknown;
}

/** Which records a clear deletes: every one, a partition's, or those a test picks by their key. */
export type CacheClearing = string | ((key: CacheKey) => boolean) | undefined;

/** A key watched for clears: a miss under way, or a stand-in reading its record. */
export interface Flight {
  readonly key: string;
  cleared: boolean;
}

/* What is under way in a store, whichever cache keeps records in it: the flights, which a clear
   marks, and the clears, which mark a flight that takes off while they run. */
interface UnderWay {
  readonly flights: Set<Flight>;
  readonly clearing: Set<(key: string) => boolean>;
}

const underWay = new WeakMap<CacheStore, UnderWay>();

/**
 * Watch a key for clears from now on: one that runs now, or starts before
 * `land`, and covers the key marks the flight cleared. A miss keeps nothing
 * once its flight is, and a stand-in gives nothing.
 *
 * @param storage - The store the key is in
 * @param key - The record's key
 * @returns The flight, for its `cleared` to be asked and `land` to end it
 * @example
 * ```ts
 * const flight = takeOff(storage, key);
 * ```
 */
export function takeOff(storage: CacheStore, key: string): Flight {
  const here = underWayIn(storage);
  const flight: Flight = { key, cleared: [...here.clearing].some((covers) => covers(key)) };
  here.flights.add(flight);
  return flight;
}

/**
 * Stop watching a key.
 *
 * @param storage - The store
 * @param flight - The flight
 * @example
 * ```ts
 * land(storage, flight);
 * ```
 */
export function land(storage: CacheStore, flight: Flight): void {
  underWay.get(storage)?.flights.delete(flight);
}

/**
 * Delete the records a store keeps that a clearing covers, Studio told of
 * each; the flights it covers are marked cleared. A key no cache wrote is
 * left alone.
 *
 * @param storage - The store
 * @param which - Every record, a partition's, or those a test picks
 * @returns Once each is deleted
 * @throws What the store failed with, listing or deleting
 * @example
 * ```ts
 * await clearStore(storage, "ann");
 * ```
 */
export async function clearStore(storage: CacheStore, which: CacheClearing): Promise<void> {
  const covers = (key: string): boolean => {
    const named = keyOf(key);
    if (named === undefined) return false;
    if (typeof which === "function") return which(named);
    return which === undefined || named.partition === which;
  };
  const here = underWayIn(storage);
  here.clearing.add(covers);
  try {
    for (const flight of here.flights) if (covers(flight.key)) flight.cleared = true;
    for (const key of await keysOf(storage)) {
      if (!covers(key)) continue;
      await storage.delete(key);
      studioHooksHere().onCacheInvalidate?.({ key, reason: "cleared", timestamp: Date.now() });
    }
  } finally {
    here.clearing.delete(covers);
  }
}

/**
 * A key read back, or `undefined` for one no cache wrote.
 *
 * @param key - A key a store lists
 * @returns What it names
 * @example
 * ```ts
 * keyOf('["public","books",null,"page",{"page":2}]')?.variables; // → { page: 2 }
 * ```
 */
export function keyOf(key: string): CacheKey | undefined {
  let parts: unknown;
  try {
    parts = JSON.parse(key);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parts) || parts.length !== 5) return undefined;
  const [partition, source, group, method, variables] = parts as unknown[];
  if (typeof partition !== "string" || typeof source !== "string") return undefined;
  if (typeof method !== "string" || (group !== null && typeof group !== "string")) return undefined;
  return {
    partition,
    source,
    group: group ?? undefined,
    method,
    variables: variables ?? undefined,
  };
}

/* Listed before any is deleted: a store's iterator may not hold while its keys change. */
async function keysOf(storage: CacheStore): Promise<string[]> {
  const keys = await storage.keys();
  const listed: string[] = [];
  for await (const key of keys) listed.push(key);
  return listed;
}

function underWayIn(storage: CacheStore): UnderWay {
  const here = underWay.get(storage) ?? { flights: new Set(), clearing: new Set() };
  underWay.set(storage, here);
  return here;
}
