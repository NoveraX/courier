import { isReadableStream } from "../utils/is-readable-stream";
import type { MiddlewareResponse } from "./types";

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
