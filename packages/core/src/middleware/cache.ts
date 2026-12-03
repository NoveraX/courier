import { studioHooksHere } from "../capabilities/studio-hooks";
import { createLogger } from "../logger";
import { answersOf, keptFor } from "../utils/call-answers";
import { isStorable } from "./cache-answer";
import { bodyOf, isKeptBody, type KeptBody } from "./cache-body";
import { fetchingMiss, type MissesInFlight, waitForMiss } from "./cache-in-flight";
import { cacheKey, credentialHeaders } from "./cache-key";
import { cacheSettingsOf } from "./cache-options";
import { answerFor, type CacheRecord, isCacheRecord, recordOf } from "./cache-record";
import { type CacheStore, deleteFrom, readFrom, writeTo } from "./cache-store";
import { defineMiddleware } from "./define";
import type { Middleware, MiddlewareContext, MiddlewareResponse } from "./types";

const log = createLogger("Middleware");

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
 *    narrowed to what the allowlist forwards upstream.
 */
export type CacheScope = "public" | "session" | ((ctx: MiddlewareContext) => string);

export interface CacheOptions {
  /** How responses are partitioned between callers. */
  scope: CacheScope;
  /** How long an answer is kept and given, in milliseconds (default: 60000) */
  ttl?: number | undefined;
  /**
   * Where the records are kept, each method answering at once or with a
   * promise: a store on disk, a `Map` (default: `memoryCacheStore()`, of
   * this middleware alone, holding 1000 records)
   */
  storage?: CacheStore | undefined;
}

/**
 * Cache successful reads for a while.
 *
 * Each answer is kept as a record JSON writes and reads back whole — its
 * status, its headers and its body, the endpoint's answer as it came, as
 * JSON text — in the store given, which may answer later, as a store on
 * disk does. Each hit reads the body again through the endpoint's schema
 * and `.map()` stages, so every caller gets data of its own, of the type the
 * endpoint gives: a `Date` the schema makes is a `Date` again, after a
 * restart too, and a newer version reads what an older one kept with its own
 * schema. A record the schema refuses is deleted, and the call goes on to the
 * API. An answer JSON does not keep whole — bytes, a `Blob`, a `Date` a
 * middleware after the cache put in — is not cached, and the log says so
 * once.
 *
 * @param options - Partitioning, lifetime and store for the cache
 * @returns The middleware, to place on a source or an endpoint
 * @throws {ConfigurationError} `CACHE_OPTIONS_INVALID`, for options it cannot work with
 *
 * @example
 * ```ts
 * // A response every caller may see
 * cacheMiddleware({ scope: "public", ttl: 30_000 });
 *
 * // One partition per caller
 * cacheMiddleware({
 *   scope: (ctx) => ctx.request?.headers.get("authorization") ?? "anonymous",
 * });
 *
 * // One partition per user's session
 * cacheMiddleware({ scope: "session", ttl: 10_000 });
 * ```
 */
export function cacheMiddleware(options: CacheOptions): Middleware {
  const { scope, ttl, storage } = cacheSettingsOf(options);
  const inFlight: MissesInFlight = new Map();

  // Wraps because it may short-circuit (cache hit) or store (post-fetch)
  return defineMiddleware("cache", "wrap", async (ctx, next) => {
    if (!isCacheable(ctx)) return next();
    if (scope === "public" && ctx.carriesSession) {
      warnSessionInPublic(ctx);
      return next();
    }
    const key = await cacheKey(ctx, scope);
    if (key === undefined) return next();
    const dt = studioHooksHere();
    /* The request Studio shows, so a hit marks the request it served. */
    const requestId = ctx._requestId ?? `${ctx.source}:${ctx.group ?? ""}:${ctx.method}`;
    /* With no session of the API's, a "session" partition is named by the
       credentials at the cache's place in the chain; those the call is sent
       with are compared once it is answered. */
    const keyedBy =
      scope === "session" && ctx.sessionPartition === undefined
        ? credentialHeaders(ctx)
        : undefined;
    /* How the endpoint reads an answer, and what its own came as: none for a chain run by hand. */
    const answers = answersOf(ctx);

    /* Fresh for this cache's ttl, counted from when the answer came: a store another cache
       shares may hold it longer. */
    const kept = await keptRecord(storage, key);
    if (kept && Date.now() - kept.storedAt < ttl) {
      const hit = await answerFor(kept, answers);
      if (typeof hit === "object") {
        dt.onCacheHit?.({ requestId, key, age: Date.now() - kept.storedAt, timestamp: Date.now() });
        return hit;
      }
      if (hit === "unreadable") await forget(storage, key, "unreadable");
    }

    /* A miss another call is fetching already is that call's answer, as a hit would be. Looking
       for one and recording this call's own happen with nothing awaited between them. */
    const pending = inFlight.get(key);
    const shared = pending && (await waitForMiss(pending, ctx.signal));
    const sharedAnswer = shared && (await answerFor(shared, answers));
    if (shared && typeof sharedAnswer === "object") {
      dt.onCacheHit?.({ requestId, key, age: Date.now() - shared.storedAt, timestamp: Date.now() });
      return sharedAnswer;
    }

    dt.onCacheMiss?.({ requestId, key, timestamp: Date.now() });

    if (answers) answers.keep = bodyOf;
    const answered = next();
    const stored = answered.then((response) => keep(response, ctx, key, keyedBy));
    /* A failed call is answered by its rejection below; what it would have stored is nothing. */
    void stored.catch(() => undefined);
    if (pending === undefined) fetchingMiss(inFlight, key, stored);
    const response = await answered;
    if (await stored) dt.onCacheStore?.({ requestId, key, ttl, timestamp: Date.now() });

    return response;
  });

  /* The record kept of an answer, once the store kept it; nothing for one it may not keep. */
  async function keep(
    response: MiddlewareResponse,
    ctx: MiddlewareContext,
    key: string,
    keyedBy: string | undefined,
  ): Promise<CacheRecord | undefined> {
    if (!isStorable(response) || !sentAsKeyed(ctx, keyedBy)) return undefined;
    /* The endpoint's answer as it came; one a middleware further in gave, as it was given. */
    const came = keptFor(response);
    const kept = isKeptBody(came) ? came : givenBody(response.data);
    if ("refused" in kept) {
      warnUnfaithful(ctx, kept.refused, isKeptBody(came));
      return undefined;
    }
    const record = recordOf(response, kept, Date.now(), ttl);
    return (await writeTo(storage, key, record)) ? record : undefined;
  }
}

/* Data a middleware gave in the endpoint's place, kept as the caller got it. */
function givenBody(data: unknown): KeptBody {
  const kept = bodyOf(data);
  return "body" in kept ? { body: kept.body, given: true } : kept;
}

/* The record a store keeps under a key while it holds: one past its expiresAt, or of no shape a
   record has — what an older version wrote — is deleted, and none. */
async function keptRecord(storage: CacheStore, key: string): Promise<CacheRecord | undefined> {
  const kept = await readFrom(storage, key);
  if (kept === undefined) return undefined;
  if (isCacheRecord(kept) && kept.expiresAt > Date.now()) return kept;
  await forget(storage, key, isCacheRecord(kept) ? undefined : "unreadable");
  return undefined;
}

/* Delete a record, telling Studio why when it is more than its time that ran out. */
async function forget(
  storage: CacheStore,
  key: string,
  reason: "unreadable" | undefined,
): Promise<void> {
  await deleteFrom(storage, key);
  if (reason) studioHooksHere().onCacheInvalidate?.({ key, reason, timestamp: Date.now() });
}

/** A call whose answer could be shared with a later identical one. */
function isCacheable(ctx: MiddlewareContext): boolean {
  /* A stream or a channel runs its chain as it opens, for the headers its middleware add: it has
     no answer to keep, and one given from the store would leave out the middleware after it. */
  if (ctx.transport !== undefined && ctx.transport !== "http") return false;
  /* A call that reads its answer as it comes asks for the body unread, which no record is. */
  if (ctx.stream) return false;
  if (ctx.kind === "mutation") return false;
  /* A request the session makes is made for the cookies its answer sets. */
  if (ctx.purpose !== undefined) return false;
  return true;
}

/* Whether the call was sent with the credentials its partition is named by.
   One a middleware further in gave others — the user's token, added after
   the cache — would be kept where every caller without credentials at the
   cache's place finds it, so it is not kept. */
function sentAsKeyed(ctx: MiddlewareContext, keyedBy: string | undefined): boolean {
  if (keyedBy === undefined || credentialHeaders(ctx) === keyedBy) return true;
  warnOnce(
    ctx,
    "credentials added",
    (name) =>
      `${name}'s answers are not cached: the call's credentials were set after its cache with scope "session" made its key. Place cacheMiddleware after the middleware that adds them, such as authMiddleware`,
  );
  return false;
}

function warnUnfaithful(ctx: MiddlewareContext, what: string, fromEndpoint: boolean): void {
  warnOnce(ctx, "unfaithful", (name) =>
    fromEndpoint
      ? `${name}'s answers are not cached: the endpoint answers with a value JSON does not keep whole (${what}), and a cache keeps what JSON writes and reads back as it is`
      : `${name}'s answers are not cached: a middleware after its cache answers with data JSON does not keep whole (${what}). Place cacheMiddleware after the middleware that changes the answer, so it keeps the endpoint's own`,
  );
}

function warnSessionInPublic(ctx: MiddlewareContext): void {
  warnOnce(
    ctx,
    "session in public",
    (name) =>
      `${name} carries the user's session, so its answer is not shared through a public cache. Give the endpoint { session: false } if it answers everyone alike, or cache it with scope "session"`,
  );
}

const warned = new Set<string>();

/* Said once an endpoint and reason: every call to it would say it again. */
function warnOnce(ctx: MiddlewareContext, reason: string, message: (name: string) => string): void {
  const name = [ctx.source, ctx.group, ctx.method].filter(Boolean).join(".");
  const said = `${reason}\u0000${name}`;
  if (warned.has(said)) return;
  warned.add(said);
  log.warn(message(name));
}
