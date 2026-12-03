import type { CacheKey } from "./cache-clear";
import type { CacheStore } from "./cache-store";
import type { MiddlewareContext, WrapMiddleware } from "./types";

/**
 * How responses are partitioned between callers.
 *
 * There is deliberately no default. A cache keyed only on the endpoint and its
 * variables hands one caller's authenticated response to the next one, and a
 * shape that does that by omission is the wrong shape.
 *
 *  - `"public"` — the response is the same whoever asks, so one copy serves
 *    everyone. Say this only when it is true. A call that carries the user's
 *    session — its API's `session` — is never answered from it.
 *  - `"session"` — one partition per set of credentials the call sends, its
 *    `Cookie` and `Authorization`, kept as their SHA-256 digest; calls that
 *    send none share one. Without the API's `session` they are read at the
 *    cache's place in the chain, so it goes after the middleware that adds
 *    them. Placed before, it sees none: it keeps no answer sent with others,
 *    but answers a signed-in user's call with what a guest's call fetched.
 *  - a function — returns the part of the key that identifies the caller.
 *    Read `ctx.request`, not `ctx.headers`: the latter has already been
 *    narrowed to what the allowlist forwards upstream. A partition that
 *    names the user, not their credentials, outlives a renewed token and a
 *    restart, and `clear` deletes it when the user signs out.
 */
export type CacheScope = "public" | "session" | ((ctx: MiddlewareContext) => string);

export interface CacheOptions {
  /** How responses are partitioned between callers. */
  scope: CacheScope;
  /**
   * How long an answer is given without asking the API, in milliseconds
   * (default: 60000). `0` asks the API on every call: the answer is kept for
   * `staleIfError` alone, which it then needs.
   */
  ttl?: number | undefined;
  /**
   * How long past its `ttl` an answer may stand in for one the API failed to
   * give, in milliseconds (default: 0, never) — RFC 5861's `stale-if-error`:
   * no answer, none in time, a 500, 502, 503 or 504, or a success whose body
   * could not be read, once the call's whole chain, its retries among it, has
   * failed. A record is kept for `ttl` and `staleIfError` together.
   */
  staleIfError?: number | undefined;
  /**
   * Where the records are kept, each method answering at once or with a
   * promise: a store on disk, a `Map` (default: `memoryCacheStore()`, of
   * this middleware alone, holding 1000 records)
   */
  storage?: CacheStore | undefined;
}

/**
 * A cache: the middleware, to place on a source or an endpoint, and the way
 * to delete what its store keeps.
 *
 * @example
 * ```ts
 * const cache: CacheMiddleware = cacheMiddleware({ scope: () => account.id ?? "guest" });
 * await cache.clear(signingOut.id); // the records of the user signing out
 * ```
 */
export interface CacheMiddleware extends WrapMiddleware {
  /**
   * Delete records the cache's store keeps: every one, with no argument; a
   * partition's, named as the scope names it; or those a test picks by what
   * their key names. A call under way, from its start, keeps nothing it
   * brings back for a record cleared and is answered with nothing it read of
   * one, and no failure after the clear is answered with one, so a sign-out
   * leaves no answer of the user's behind. A key no cache wrote is left
   * alone; a record another cache sharing the store kept is cleared too.
   *
   * @param which - A partition, or a test of a record's key
   * @returns Once each record is deleted
   * @throws What the store failed with, listing its keys or deleting one, for the application to try again
   */
  clear(which?: string | ((key: CacheKey) => boolean)): Promise<void>;
}
