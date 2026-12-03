import { isReadableStream } from "../utils/is-readable-stream";
import type { MiddlewareContext, MiddlewareResponse } from "./types";

/**
 * Whether a call's answer could be shared with a later identical one: a
 * read over HTTP whose caller takes the answer whole.
 *
 * @param ctx - The call's context
 * @returns Whether the cache may answer it, and keep its answer
 * @example
 * ```ts
 * if (!isCacheable(ctx)) return next();
 * ```
 */
export function isCacheable(ctx: MiddlewareContext): boolean {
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

/**
 * Whether an answer can be replayed without belonging to whoever earned it:
 * a success, with no cookie set for one caller, and no stream, which its
 * first reader spends.
 *
 * @param response - The answer
 * @returns Whether the cache may keep it
 * @example
 * ```ts
 * isStorable({ status: 200, headers: new Headers(), data: { id: 1 } }); // → true
 * ```
 */
export function isStorable(response: MiddlewareResponse): boolean {
  if (response.status < 200 || response.status >= 300) return false;
  /* Set-Cookie makes a response the property of one caller by construction. */
  if (response.headers?.has("set-cookie")) return false;
  /* A stream is consumed by its first reader; the second would get nothing. */
  if (isStream(response.data)) return false;
  return true;
}

function isStream(data: unknown): boolean {
  return (
    isReadableStream(data) ||
    (typeof data === "object" && data !== null && Symbol.asyncIterator in data)
  );
}
