import { createLogger } from "../logger";
import { credentialHeaders } from "./cache-key";
import type { MiddlewareContext } from "./types";

const log = createLogger("Middleware");

/**
 * The endpoint a call is to, as the log names it: `library.book`.
 *
 * @param ctx - The call
 * @returns Its source, group and method, joined by dots
 * @example
 * ```ts
 * nameOf({ source: "library", method: "book", headers: new Headers() }); // → "library.book"
 * ```
 */
export function nameOf(ctx: MiddlewareContext): string {
  return [ctx.source, ctx.group, ctx.method].filter(Boolean).join(".");
}

/**
 * Whether the call was sent with the credentials its partition is named by:
 * a `"session"` cache with no session of the API's names it by those at its
 * place in the chain, and a middleware further in may set others.
 *
 * @param ctx - The call, sent
 * @param keyedBy - The credentials the partition is named by, or `undefined` for a partition named otherwise
 * @returns Whether they are the ones it was sent with
 * @example
 * ```ts
 * sentWith(ctx, credentialHeaders(ctx)); // → true
 * ```
 */
export function sentWith(ctx: MiddlewareContext, keyedBy: string | undefined): boolean {
  return keyedBy === undefined || credentialHeaders(ctx) === keyedBy;
}

/**
 * Whether the call was sent with its partition's credentials, saying once
 * an endpoint when it was not: an answer to credentials a middleware
 * further in set — the user's token, added after the cache — would be kept
 * where every caller without credentials at the cache's place finds it.
 *
 * @param ctx - The call, sent
 * @param keyedBy - The credentials the partition is named by
 * @returns Whether its answer may be kept
 * @example
 * ```ts
 * if (!sentAsKeyed(ctx, keyedBy)) return undefined;
 * ```
 */
export function sentAsKeyed(ctx: MiddlewareContext, keyedBy: string | undefined): boolean {
  if (sentWith(ctx, keyedBy)) return true;
  warnOnce(
    ctx,
    "credentials added",
    (name) =>
      `${name}'s answers are not cached: the call's credentials were set after its cache with scope "session" made its key. Place cacheMiddleware after the middleware that adds them, such as authMiddleware`,
  );
  return false;
}

/**
 * Say once an endpoint that its answers are not kept, holding what JSON does
 * not keep whole.
 *
 * @param ctx - The call
 * @param what - What JSON would not keep whole
 * @param fromEndpoint - Whether the endpoint gave it, or a middleware after the cache
 * @example
 * ```ts
 * warnUnfaithful(ctx, "Blob", true);
 * ```
 */
export function warnUnfaithful(ctx: MiddlewareContext, what: string, fromEndpoint: boolean): void {
  warnOnce(ctx, "unfaithful", (name) =>
    fromEndpoint
      ? `${name}'s answers are not cached: the endpoint answers with a value JSON does not keep whole (${what}), and a cache keeps what JSON writes and reads back as it is`
      : `${name}'s answers are not cached: a middleware after its cache answers with data JSON does not keep whole (${what}). Place cacheMiddleware after the middleware that changes the answer, so it keeps the endpoint's own`,
  );
}

/**
 * Say once an endpoint that a public cache shares none of its answers, its
 * calls carrying the user's session.
 *
 * @param ctx - The call
 * @example
 * ```ts
 * warnSessionInPublic(ctx);
 * ```
 */
export function warnSessionInPublic(ctx: MiddlewareContext): void {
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
  const name = nameOf(ctx);
  const said = `${reason}\u0000${name}`;
  if (warned.has(said)) return;
  warned.add(said);
  log.warn(message(name));
}
