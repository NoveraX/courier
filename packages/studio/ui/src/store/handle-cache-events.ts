import { optNum } from "./event-helpers";
import type { RequestEntry } from "./types";

type EventPayload = Record<string, unknown>;

/**
 * A request the cache middleware answered from a stored response, `age` ms
 * old: `stale` when it stood in for one the API failed to give.
 */
export function withCacheHit(r: RequestEntry, event: EventPayload): RequestEntry {
  const age = optNum(event.age);
  const cache = { hit: true, ...(age !== undefined && { age }) };
  return { ...r, cache: event.stale === true ? { ...cache, stale: true } : cache };
}

/** A request the cache middleware had no stored response for, so it was fetched. */
export function withCacheMiss(r: RequestEntry): RequestEntry {
  return { ...r, cache: { hit: false } };
}
