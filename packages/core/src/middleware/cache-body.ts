import { createLogger } from "../logger";
import { isPlainRecord } from "../utils/is-plain-record";

const log = createLogger("Middleware");

/**
 * An answer's data as a cache keeps it — its JSON text, marked `given` for
 * data a middleware gave in the endpoint's place — or what in it JSON would
 * not write back as it is.
 */
export type KeptBody =
  | { readonly body: string; readonly given?: true | undefined }
  | { readonly refused: string };

/* Thrown from inside JSON.stringify, naming what JSON would write as another value. */
class Unfaithful {
  constructor(readonly what: string) {}
}

/**
 * The JSON text of an answer's data, when `JSON.parse` reads it back as it
 * is: objects, lists, strings, finite numbers, booleans and `null`; a
 * field set to `undefined` is left out, as JSON leaves it. Anything else —
 * a `Date`, which JSON writes as text, a `Blob` or a `Map`, written `{}`, a
 * class's instance, written as a plain object, `NaN`, a `BigInt` — is named
 * instead: such an answer is not kept.
 *
 * @param data - The answer's data
 * @returns Its JSON text, or what JSON would not keep whole
 * @example
 * ```ts
 * bodyOf({ title: "Moby-Dick" }); // → { body: '{"title":"Moby-Dick"}' }
 * bodyOf({ published: new Date() }); // → { refused: "Date" }
 * ```
 */
export function bodyOf(data: unknown): KeptBody {
  try {
    const body = JSON.stringify(data, faithfully);
    return body === undefined ? { refused: "undefined" } : { body };
  } catch (error) {
    if (error instanceof Unfaithful) return { refused: error.what };
    /* A structure that refers to itself, a getter that threw. */
    log.debug("Answer not cached: JSON cannot write its data", error);
    return { refused: "a value JSON cannot write" };
  }
}

/**
 * Whether a value is what `bodyOf` made.
 *
 * @param value - What a call noted of an answer
 * @returns Whether it is a kept body
 * @example
 * ```ts
 * isKeptBody(bodyOf(null)); // → true
 * ```
 */
export function isKeptBody(value: unknown): value is KeptBody {
  if (typeof value !== "object" || value === null) return false;
  const { body, refused } = value as { body?: unknown; refused?: unknown };
  return typeof body === "string" || typeof refused === "string";
}

/* Each value as its holder holds it, before a toJSON of its own — a Date's — made it another. */
function faithfully(this: unknown, key: string, value: unknown): unknown {
  const holder = this as Record<string, unknown>;
  const original = holder[key];
  if (typeof original === "string" || typeof original === "boolean") return value;
  if (typeof original === "number") {
    if (Number.isFinite(original)) return value;
    throw new Unfaithful(String(original));
  }
  if (original === undefined && !Array.isArray(holder)) return value;
  if (original === null) return value;
  if ((Array.isArray(original) || isPlainRecord(original)) && value === original) return value;
  throw new Unfaithful(kindOf(original));
}

function kindOf(value: unknown): string {
  if (value === undefined) return "undefined in a list";
  if (typeof value !== "object" || value === null) return typeof value;
  const named: unknown = (value as { constructor?: { name?: unknown } }).constructor?.name;
  if (typeof named === "string" && named !== "") return named;
  return Object.prototype.toString.call(value).slice(8, -1);
}
