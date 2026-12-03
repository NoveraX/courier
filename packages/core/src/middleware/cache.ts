import { studioHooksHere } from "../capabilities/studio-hooks";
import { HTTPError } from "../errors/http-error";
import { createLogger } from "../logger";
import type { CacheInvalidateReason } from "../studio/hooks-proxy-cache";
import { answersOf, type CallAnswers } from "../utils/call-answers";
import { isStorable } from "./cache-answer";
import { bodyOf } from "./cache-body";
import { fetchingMiss, type MissesInFlight, waitForMiss } from "./cache-in-flight";
import { bodyFor, forget, keptRecord } from "./cache-kept";
import { cacheKey, credentialHeaders } from "./cache-key";
import { cacheSettingsOf } from "./cache-options";
import { answerFor, type CacheRecord, recordOf } from "./cache-record";
import { nameOf, sentAsKeyed, sentWith, warnSessionInPublic } from "./cache-said";
import { aged, failureName, isGone, mayStandIn } from "./cache-stale";
import { type CacheStore, readFrom, writeTo } from "./cache-store";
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

/* A call the cache serves, as what it keeps of the call and what stands in for it need it. */
interface Served {
  readonly ctx: MiddlewareContext;
  readonly key: string;
  /* The credentials a "session" partition is named by, with no session of the API's. */
  readonly keyedBy: string | undefined;
  /* The request Studio shows, so a hit marks the request it served. */
  readonly requestId: string;
  /* How the endpoint reads an answer, and what its own came as: none for a chain run by hand. */
  readonly answers: CallAnswers | undefined;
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
 * once. An answer the cache gives carries an `Age` header: the seconds since
 * the API gave it, as RFC 9111 has a cache say.
 *
 * With `staleIfError`, the last answer kept stands in for one the API failed
 * to give — no answer, none in time, a 500, 502, 503 or 504 — once the call's
 * whole chain, its retries among it, has failed, wherever in the chain the
 * cache sits: read through the schema as a hit is, Studio told it is stale
 * and the log told why. A 404 or a 410 deletes what was kept, as does a
 * success the cache cannot keep; any other failure is the caller's to see.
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
 *
 * // Fresh for 30 seconds; the last answer, for a day, while the API cannot give one
 * cacheMiddleware({ scope: "session", ttl: 30_000, staleIfError: 86_400_000 });
 * ```
 */
export function cacheMiddleware(options: CacheOptions): Middleware {
  const { scope, ttl, staleIfError, storage } = cacheSettingsOf(options);
  const inFlight: MissesInFlight = new Map();
  /* The calls this cache stands in for: once a call, though a retry runs the cache again. */
  const standing = new WeakSet<CallAnswers>();

  // Wraps because it may short-circuit (cache hit) or store (post-fetch)
  return defineMiddleware("cache", "wrap", async (ctx, next) => {
    if (!isCacheable(ctx)) return next();
    if (scope === "public" && ctx.carriesSession) {
      warnSessionInPublic(ctx);
      return next();
    }
    const key = await cacheKey(ctx, scope);
    if (key === undefined) return next();
    const answers = answersOf(ctx);
    const requestId = ctx._requestId ?? `${ctx.source}:${ctx.group ?? ""}:${ctx.method}`;
    /* With no session of the API's, a "session" partition is named by the credentials at the
       cache's place in the chain; those the call is sent with are compared once it is answered. */
    const keyedBy =
      scope === "session" && ctx.sessionPartition === undefined
        ? credentialHeaders(ctx)
        : undefined;
    const served: Served = { ctx, key, keyedBy, requestId, answers };

    /* Fresh for this cache's ttl, counted from when the answer came: a store another cache
       shares may hold it longer. */
    const kept = await keptRecord(storage, key);
    if (kept && Date.now() - kept.storedAt < ttl) {
      const hit = await answerFor(kept, answers);
      if (typeof hit === "object") return given(served, hit, kept, false);
      if (hit === "unreadable") await forget(storage, key, "unreadable");
    }

    /* A miss another call is fetching already is that call's answer, as a hit would be. Looking
       for one and recording this call's own happen with nothing awaited between them. */
    const pending = inFlight.get(key);
    const shared = pending && (await waitForMiss(pending, ctx.signal));
    const sharedAnswer = shared && (await answerFor(shared, answers));
    if (shared && typeof sharedAnswer === "object")
      return given(served, sharedAnswer, shared, false);

    studioHooksHere().onCacheMiss?.({ requestId, key, timestamp: Date.now() });

    if (answers) {
      answers.keep = bodyOf;
      if (staleIfError > 0 && !standing.has(answers)) {
        standing.add(answers);
        answers.standIns.push((failure) => standIn(served, failure));
      }
    }
    const answered = next();
    /* Never fails: a failed call is answered by its own failure, once what it changed is kept. */
    const stored = answered
      .then(
        (response) => keep(served, response),
        (failure: unknown) => gone(served, failure instanceof HTTPError ? failure.status : 0),
      )
      .catch((error: unknown) => void log.debug("A cache could not keep an answer", error));
    if (pending === undefined) fetchingMiss(inFlight, key, stored);
    const record = await stored;
    const response = await answered;
    if (record) studioHooksHere().onCacheStore?.({ requestId, key, ttl, timestamp: Date.now() });

    return response;
  });

  /* The record kept of an answer, once the store kept it; nothing for one it may not keep. */
  async function keep(
    served: Served,
    response: MiddlewareResponse,
  ): Promise<CacheRecord | undefined> {
    const { ctx, key, keyedBy } = served;
    /* An error answer a middleware further in gave, as one the API gave. */
    if (response.status < 200 || response.status > 299) return gone(served, response.status);
    if (!sentAsKeyed(ctx, keyedBy)) return undefined;
    const kept = isStorable(response) ? bodyFor(response, ctx) : undefined;
    /* The API answered since: what was kept is older than what the caller saw, and stands in for
       nothing after it. */
    if (kept === undefined) return forgetKept(key, "outdated");
    const record = recordOf(response, kept, Date.now(), ttl + staleIfError);
    return (await writeTo(storage, key, record)) ? record : undefined;
  }

  /* A resource the API says is gone: what was kept of it is no answer to stand in with. */
  async function gone(served: Served, status: number): Promise<undefined> {
    if (isGone(status) && sentWith(served.ctx, served.keyedBy)) {
      return forgetKept(served.key, "gone");
    }
    return undefined;
  }

  /* The kept answer, standing in for a call that failed so, while staleIfError lasts. */
  async function standIn(
    served: Served,
    failure: unknown,
  ): Promise<MiddlewareResponse | undefined> {
    const { ctx, key, keyedBy, answers } = served;
    if (!mayStandIn(failure) || !sentWith(ctx, keyedBy)) return undefined;
    const record = await keptRecord(storage, key);
    if (record === undefined || Date.now() - record.storedAt >= ttl + staleIfError)
      return undefined;
    const answer = await answerFor(record, answers);
    if (answer === "unreadable") await forget(storage, key, "unreadable");
    if (typeof answer !== "object") return undefined;
    const age = Math.floor((Date.now() - record.storedAt) / 1000);
    log.info(
      `${nameOf(ctx)} failed with ${failureName(failure)}; its cache answered with what the API gave ${age}s ago`,
    );
    return given(served, answer, record, true);
  }

  /* Delete what the store keeps under a key, Studio told why: nothing when it keeps nothing. */
  async function forgetKept(key: string, reason: CacheInvalidateReason): Promise<undefined> {
    if ((await readFrom(storage, key)) !== undefined) await forget(storage, key, reason);
    return undefined;
  }
}

/* An answer given from a record: Studio told of the hit, its age in an `Age` header. */
function given(
  served: Served,
  answer: MiddlewareResponse,
  record: CacheRecord,
  stale: boolean,
): MiddlewareResponse {
  const { requestId, key } = served;
  const age = Date.now() - record.storedAt;
  studioHooksHere().onCacheHit?.({ requestId, key, age, stale, timestamp: Date.now() });
  return aged(answer, record.storedAt);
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
