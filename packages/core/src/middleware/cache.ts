import { studioHooksHere } from "../capabilities/studio-hooks";
import { HTTPError } from "../errors/http-error";
import { createLogger } from "../logger";
import type { CacheInvalidateReason } from "../studio/hooks-proxy-cache";
import { answersOf, type CallAnswers } from "../utils/call-answers";
import { isCacheable, isStorable } from "./cache-answer";
import { bodyOf } from "./cache-body";
import { aim, clearStore, type Flight, land, takeOff } from "./cache-clear";
import { fetchingMiss, type MissesInFlight, waitForMiss } from "./cache-in-flight";
import { bodyFor, forget, keptRecord } from "./cache-kept";
import { cacheKey, credentialHeaders } from "./cache-key";
import { cacheSettingsOf } from "./cache-options";
import { answerFor, type CacheRecord, recordOf } from "./cache-record";
import { nameOf, sentAsKeyed, sentWith, warnSessionInPublic } from "./cache-said";
import { aged, failureName, isGone, mayStandIn } from "./cache-stale";
import { deleteFrom, readFrom, writeTo } from "./cache-store";
import type { CacheMiddleware, CacheOptions } from "./cache-types";
import type { MiddlewareContext, MiddlewareResponse, NextFn } from "./types";

const log = createLogger("Middleware");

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
 * Its `clear` deletes what its store keeps: every record, a partition's, or
 * those a test picks by what their key names — what a sign-out deletes —
 * and a call under way, from its start, keeps nothing it brings back for a
 * record cleared and gives nothing it read of one.
 *
 * @param options - Partitioning, lifetime and store for the cache
 * @returns The middleware, to place on a source or an endpoint, with `clear`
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
 *
 * // One partition per user, deleted as they sign out
 * const personal = cacheMiddleware({ scope: () => account.id ?? "guest" });
 * await personal.clear(signingOut.id);
 * ```
 */
export function cacheMiddleware(options: CacheOptions): CacheMiddleware {
  const { scope, ttl, staleIfError, storage } = cacheSettingsOf(options);
  const inFlight: MissesInFlight = new Map();
  /* The calls this cache stands in for: once a call, though a retry runs the cache again. */
  const standing = new WeakSet<CallAnswers>();

  // Wraps because it may short-circuit (cache hit) or store (post-fetch)
  const handler: CacheMiddleware["handler"] = async (ctx, next) => {
    if (!isCacheable(ctx)) return next();
    if (scope === "public" && ctx.carriesSession) {
      warnSessionInPublic(ctx);
      return next();
    }
    /* Watched from its start, before its key is known: a clear that runs while the call is under
       way — a sign-out — leaves it nothing it read of the record to give and nothing to keep. */
    const flight = takeOff(storage);
    try {
      return await serve(ctx, next, flight);
    } finally {
      land(storage, flight);
    }
  };
  return { name: "cache", phase: "wrap", handler, clear: (which) => clearStore(storage, which) };

  /* A call the cache answers from its record or another call's miss, or sends on to keep its answer. */
  async function serve(
    ctx: MiddlewareContext,
    next: NextFn,
    flight: Flight,
  ): Promise<MiddlewareResponse> {
    const key = await cacheKey(ctx, scope);
    if (key === undefined) return next();
    aim(flight, key);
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
      /* What was read of a record cleared since is no answer: the call goes on to the API. */
      if (typeof hit === "object" && !flight.cleared) return given(served, hit, kept, false);
      if (hit === "unreadable") await forget(storage, key, "unreadable");
    }

    /* A miss another call is fetching already is that call's answer, as a hit would be. Looking
       for one and recording this call's own happen with nothing awaited between them. */
    const pending = inFlight.get(key);
    const shared = pending && (await waitForMiss(pending, ctx.signal));
    const sharedAnswer = shared && (await answerFor(shared, answers));
    if (shared && typeof sharedAnswer === "object" && !flight.cleared)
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
        (response) => keep(served, flight, response),
        (failure: unknown) => gone(served, failure instanceof HTTPError ? failure.status : 0),
      )
      .catch((error: unknown) => void log.debug("A cache could not keep an answer", error));
    if (pending === undefined) fetchingMiss(inFlight, key, stored);
    const record = await stored;
    const response = await answered;
    if (record) studioHooksHere().onCacheStore?.({ requestId, key, ttl, timestamp: Date.now() });

    return response;
  }

  /* The record kept of an answer, once the store kept it; nothing for one it may not keep. */
  async function keep(
    served: Served,
    flight: Flight,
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
    if (flight.cleared) return undefined;
    const record = recordOf(response, kept, Date.now(), ttl + staleIfError);
    if (!(await writeTo(storage, key, record))) return undefined;
    /* Cleared as it was written: the clear may have listed the store before the record was in it. */
    return flight.cleared ? void (await deleteFrom(storage, key)) : record;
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
    /* A record cleared as it is read is the user's who signed out: no stand-in for anyone. */
    const flight = takeOff(storage, key);
    const record = await keptRecord(storage, key);
    const fresh = record && Date.now() - record.storedAt < ttl + staleIfError;
    const answer = fresh ? await answerFor(record, answers) : undefined;
    land(storage, flight);
    if (answer === "unreadable") await forget(storage, key, "unreadable");
    if (typeof answer !== "object" || record === undefined || flight.cleared) return undefined;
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
