import { createLogger } from "../logger";
import { cloneData } from "../utils/clone-data";
import { isError } from "../utils/is-error";
import type { MiddlewareResponse } from "./types";

const log = createLogger("Middleware");

/**
 * An answer a cache keeps, in a form JSON writes and reads back whole: a
 * store on disk keeps it as text, a store in memory as it is.
 *
 * @example
 * ```ts
 * const record: CacheRecord = {
 *   status: 200,
 *   headers: [["content-type", "application/json"]],
 *   body: { titles: ["Moby-Dick"] },
 *   storedAt: 1_764_748_800_000,
 *   expiresAt: 1_764_748_860_000,
 * };
 * ```
 */
export interface CacheRecord {
  /** The answer's status, a success. */
  readonly status: number;
  /** Its headers, as pairs of a name and a value. */
  readonly headers: readonly (readonly [name: string, value: string])[];
  /** Its body. */
  readonly body?: unknown;
  /** When it came, in milliseconds since the epoch: its age is counted from it. */
  readonly storedAt: number;
  /** When a store may delete it, in milliseconds since the epoch: no cache answers with it after. */
  readonly expiresAt: number;
}

/**
 * Whether a value a store gave back is a record a cache can answer with. A
 * store on disk may hold what an older version wrote, or anything else.
 *
 * @param value - What the store gave back
 * @returns Whether it is a record
 * @example
 * ```ts
 * isCacheRecord({ data: {}, expiry: 0 }); // → false, what 0.9 wrote
 * ```
 */
export function isCacheRecord(value: unknown): value is CacheRecord {
  if (typeof value !== "object" || value === null) return false;
  const { status, headers, storedAt, expiresAt } = value as Partial<CacheRecord>;
  return (
    Number.isInteger(status) &&
    Number(status) >= 200 &&
    Number(status) <= 299 &&
    Array.isArray(headers) &&
    headers.every(isHeaderPair) &&
    Number.isFinite(storedAt) &&
    Number.isFinite(expiresAt)
  );
}

/**
 * The record a cache keeps of an answer: a copy of its body, so a caller
 * editing what it got edits nothing kept. Undefined when the body holds
 * something the structured clone algorithm refuses, such as a function:
 * such an answer is not kept.
 *
 * @param response - The answer
 * @param storedAt - When it came
 * @param lifetime - How long a store keeps it, in milliseconds
 * @returns The record, or `undefined`
 * @example
 * ```ts
 * const record = recordOf(response, Date.now(), 60_000);
 * ```
 */
export function recordOf(
  response: MiddlewareResponse,
  storedAt: number,
  lifetime: number,
): CacheRecord | undefined {
  try {
    return {
      status: response.status,
      headers: [...new Headers(response.headers)],
      body: cloneData(response.data),
      storedAt,
      expiresAt: storedAt + lifetime,
    };
  } catch (error) {
    if (!(isError(error) && error.name === "DataCloneError")) throw error;
    log.debug("Answer not cached: its data holds a value that cannot be copied", error);
    return undefined;
  }
}

/**
 * An answer made of a record, of its own: a caller editing it edits nothing
 * kept. Undefined when the record holds headers no `Headers` takes or a body
 * that cannot be copied — what a store's own corruption leaves.
 *
 * @param record - The record
 * @returns The answer, or `undefined`
 * @example
 * ```ts
 * const answer = answerOf(record);
 * ```
 */
export function answerOf(record: CacheRecord): MiddlewareResponse | undefined {
  try {
    return {
      status: record.status,
      headers: new Headers(record.headers as [string, string][]),
      data: cloneData(record.body),
    };
  } catch (error) {
    log.debug("A kept answer could not be read", error);
    return undefined;
  }
}

function isHeaderPair(pair: unknown): boolean {
  return (
    Array.isArray(pair) &&
    pair.length === 2 &&
    typeof pair[0] === "string" &&
    typeof pair[1] === "string"
  );
}
