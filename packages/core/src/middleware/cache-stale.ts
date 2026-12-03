import { HTTPError, NetworkError, TimeoutError } from "../errors";
import type { MiddlewareResponse } from "./types";

/* The statuses RFC 5861's stale-if-error names. */
const STANDS_IN_FOR = new Set([500, 502, 503, 504]);

/**
 * Whether an older answer may stand in for a call that failed so: the API
 * gave no answer, none at all or none in time, or a 500, 502, 503 or 504,
 * the statuses RFC 5861's `stale-if-error` names, or a success whose body
 * could not be read, which a gateway answers 502. What the caller is to
 * mend, a resource the API says is gone and an answer the schema refuses
 * are the caller's to see.
 *
 * @param failure - What the call failed with
 * @returns Whether an older answer may stand in
 * @example
 * ```ts
 * mayStandIn(new HTTPError({ status: 503, headers: new Headers(), data: null })); // → true
 * ```
 */
export function mayStandIn(failure: unknown): boolean {
  if (failure instanceof NetworkError || failure instanceof TimeoutError) return true;
  if (!(failure instanceof HTTPError)) return false;
  return STANDS_IN_FOR.has(failure.status) || (failure.status >= 200 && failure.status <= 299);
}

/**
 * What a call failed with, as the log names it.
 *
 * @param failure - A failure an older answer may stand in for
 * @returns Its name
 * @example
 * ```ts
 * failureName(new TimeoutError({ timeout: 200 })); // → "no answer in time"
 * ```
 */
export function failureName(failure: unknown): string {
  if (failure instanceof HTTPError) {
    return failure.status >= 300 ? `HTTP ${failure.status}` : "a body that could not be read";
  }
  return failure instanceof TimeoutError ? "no answer in time" : "no answer";
}

/**
 * Whether an answer says the resource is gone, a 404 or a 410: what was
 * kept of it is no answer to stand in with.
 *
 * @param status - The answer's status
 * @returns Whether the resource is gone
 * @example
 * ```ts
 * isGone(410); // → true
 * ```
 */
export function isGone(status: number): boolean {
  return status === 404 || status === 410;
}

/**
 * An answer given from a record, its `Age` header the seconds since the API
 * gave it, past any age it came with, as RFC 9111 has a cache say.
 *
 * @param answer - The answer, its headers its own
 * @param storedAt - When the API gave it, in milliseconds since the epoch
 * @returns The answer
 * @example
 * ```ts
 * aged(answer, record.storedAt).headers.get("age"); // → "90"
 * ```
 */
export function aged(answer: MiddlewareResponse, storedAt: number): MiddlewareResponse {
  const came = Number(answer.headers.get("age") ?? 0);
  const resident = Math.max(0, Math.floor((Date.now() - storedAt) / 1000));
  answer.headers.set("age", String((Number.isSafeInteger(came) && came > 0 ? came : 0) + resident));
  return answer;
}
