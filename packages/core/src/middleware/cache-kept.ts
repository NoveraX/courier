import { studioHooksHere } from "../capabilities/studio-hooks";
import type { CacheInvalidateReason } from "../studio/hooks-proxy-cache";
import { keptFor } from "../utils/call-answers";
import { bodyOf, isKeptBody } from "./cache-body";
import { type CacheRecord, isCacheRecord } from "./cache-record";
import { warnUnfaithful } from "./cache-said";
import { type CacheStore, deleteFrom, readFrom } from "./cache-store";
import type { MiddlewareContext, MiddlewareResponse } from "./types";

/**
 * The record a store keeps under a key while it holds: one past its
 * `expiresAt`, or of no shape a record has — what an older version wrote —
 * is deleted, and none.
 *
 * @param storage - The store
 * @param key - The record's key
 * @returns The record, or `undefined`
 * @example
 * ```ts
 * const kept = await keptRecord(storage, key);
 * ```
 */
export async function keptRecord(
  storage: CacheStore,
  key: string,
): Promise<CacheRecord | undefined> {
  const kept = await readFrom(storage, key);
  if (kept === undefined) return undefined;
  if (isCacheRecord(kept) && kept.expiresAt > Date.now()) return kept;
  await forget(storage, key, isCacheRecord(kept) ? undefined : "unreadable");
  return undefined;
}

/**
 * Delete a record, telling Studio why when more than its time ran out.
 *
 * @param storage - The store
 * @param key - The record's key
 * @param reason - Why, or `undefined` for a record past its time
 * @example
 * ```ts
 * await forget(storage, key, "gone");
 * ```
 */
export async function forget(
  storage: CacheStore,
  key: string,
  reason: CacheInvalidateReason | undefined,
): Promise<void> {
  await deleteFrom(storage, key);
  if (reason) studioHooksHere().onCacheInvalidate?.({ key, reason, timestamp: Date.now() });
}

/**
 * The body a cache keeps of an answer: the endpoint's as it came, or one a
 * middleware further in gave, as it was given. None for one JSON does not
 * keep whole, said once an endpoint.
 *
 * @param response - The answer, a success
 * @param ctx - The call
 * @returns The body, marked `given` for a middleware's, or `undefined`
 * @example
 * ```ts
 * const kept = bodyFor(response, ctx);
 * ```
 */
export function bodyFor(
  response: MiddlewareResponse,
  ctx: MiddlewareContext,
): { readonly body: string; readonly given?: true | undefined } | undefined {
  const came = keptFor(response);
  if (isKeptBody(came) && "body" in came) return came;
  const kept = isKeptBody(came) ? came : bodyOf(response.data);
  if ("refused" in kept) {
    warnUnfaithful(ctx, kept.refused, isKeptBody(came));
    return undefined;
  }
  return { body: kept.body, given: true };
}
