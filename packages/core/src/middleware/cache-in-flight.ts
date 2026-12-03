import { cancellation } from "../utils/cancellation";
import { ONCE } from "../utils/own-options";
import type { CacheRecord } from "./cache-record";

/** The misses being fetched, by cache key: the record each will keep, or nothing. */
export type MissesInFlight = Map<string, Promise<CacheRecord | undefined>>;

/**
 * Wait for a miss another call is fetching: a burst on an empty or expired
 * entry reaches the API once rather than once per call. A call that stops
 * waiting leaves at once; one whose fetcher failed, or brought back an
 * answer the cache does not keep, gets nothing and makes its own call.
 *
 * @param pending - The record the fetching call will keep
 * @param signal - Fires when this call stops waiting
 * @returns The record the fetching call kept, or `undefined`
 * @example
 * ```ts
 * const pending = inFlight.get(key);
 * const shared = pending && (await waitForMiss(pending, ctx.signal));
 * ```
 */
export function waitForMiss(
  pending: Promise<CacheRecord | undefined>,
  signal: AbortSignal | undefined,
): Promise<CacheRecord | undefined> {
  return untilStopped(pending, signal);
}

/**
 * Record a miss being fetched, for the calls that miss the same key until
 * it settles, and forget it once it has.
 *
 * @param inFlight - The misses being fetched
 * @param key - The cache key
 * @param stored - Settles with the record the cache kept of the answer, or nothing
 * @returns Nothing
 * @example
 * ```ts
 * fetchingMiss(inFlight, key, kept);
 * ```
 */
export function fetchingMiss(
  inFlight: MissesInFlight,
  key: string,
  stored: Promise<CacheRecord | undefined>,
): void {
  const shared = stored.catch(() => undefined);
  inFlight.set(key, shared);
  void shared.finally(() => {
    if (inFlight.get(key) === shared) inFlight.delete(key);
  });
}

function untilStopped<TValue>(
  promise: Promise<TValue>,
  signal: AbortSignal | undefined,
): Promise<TValue> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(cancellation(signal));
  return new Promise<TValue>((resolve, reject) => {
    const stop = () => reject(cancellation(signal));
    signal.addEventListener("abort", stop, ONCE);
    promise.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(error);
      },
    );
  });
}
