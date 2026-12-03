import { createLogger } from "../logger";
import { type CallAnswers, noteKept } from "../utils/call-answers";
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
 *   body: '{"title":"Moby-Dick","published":"1851-10-18"}',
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
  /**
   * Its data as JSON text: the endpoint's answer as it came, before its
   * schema, which each hit reads again through the endpoint's schema and
   * `.map()` stages.
   */
  readonly body: string;
  /**
   * `true` for an answer a middleware after the cache gave in the
   * endpoint's place: its body is the data as the caller got it, and a hit
   * gives it as it is.
   */
  readonly given?: true | undefined;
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
  const { status, headers, body, given, storedAt, expiresAt } = value as Partial<CacheRecord>;
  return (
    Number.isInteger(status) &&
    Number(status) >= 200 &&
    Number(status) <= 299 &&
    Array.isArray(headers) &&
    headers.every(isHeaderPair) &&
    typeof body === "string" &&
    (given === undefined || given === true) &&
    Number.isFinite(storedAt) &&
    Number.isFinite(expiresAt)
  );
}

/**
 * The record a cache keeps of an answer.
 *
 * @param response - The answer
 * @param kept - Its data as JSON text, marked `given` for data a middleware gave
 * @param storedAt - When it came
 * @param lifetime - How long a store keeps it, in milliseconds
 * @returns The record
 * @example
 * ```ts
 * const record = recordOf(response, { body: '{"id":1}' }, Date.now(), 60_000);
 * ```
 */
export function recordOf(
  response: MiddlewareResponse,
  kept: { readonly body: string; readonly given?: true | undefined },
  storedAt: number,
  lifetime: number,
): CacheRecord {
  return {
    status: response.status,
    headers: [...new Headers(response.headers)],
    body: kept.body,
    ...(kept.given && { given: true }),
    storedAt,
    expiresAt: storedAt + lifetime,
  };
}

/**
 * The answer a record gives a call, of its own: its body parsed afresh, and
 * read through the endpoint's schema and `.map()` stages — a body a
 * middleware gave, as it is. `"unreadable"` for a record no answer can be
 * made of: headers no `Headers` takes, a body that is no JSON — a store's
 * corruption — or one the endpoint's schema refuses now. `undefined` for a
 * body a chain no call runs cannot read, having no endpoint to read it with.
 *
 * @param record - The record
 * @param answers - What the call lends its middleware
 * @returns The answer, `"unreadable"` or `undefined`
 * @example
 * ```ts
 * const hit = await answerFor(record, answersOf(ctx));
 * ```
 */
export async function answerFor(
  record: CacheRecord,
  answers: CallAnswers | undefined,
): Promise<MiddlewareResponse | "unreadable" | undefined> {
  let answer: MiddlewareResponse;
  try {
    const headers = new Headers(record.headers as [string, string][]);
    answer = { status: record.status, headers, data: JSON.parse(record.body) };
  } catch (error) {
    log.debug("A kept answer could not be read", error);
    return "unreadable";
  }
  if (record.given) return answer;
  if (answers === undefined) return undefined;
  try {
    const read = await answers.read(answer);
    /* A cache further out keeps the body, as it would the endpoint's own answer. */
    noteKept(read, { body: record.body });
    return read;
  } catch (error) {
    log.debug("A kept answer is one its endpoint no longer reads", error);
    return "unreadable";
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
