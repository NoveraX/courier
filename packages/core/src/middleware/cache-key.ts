import { createLogger } from "../logger";
import { isPlainRecord } from "../utils/is-plain-record";
import { sha256Hex } from "../utils/sha256-hex";
import type { CacheScope } from "./cache-types";
import type { MiddlewareContext } from "./types";

const log = createLogger("Middleware");

/* Thrown from inside JSON.stringify for a value it would write as another. */
const UNFAITHFUL = Symbol("unfaithful");

/**
 * The key a call's answer is kept under: a JSON array of the partition its
 * scope names, its source, its group, its method and its variables, each
 * object's fields in order, so a key reads back with `JSON.parse` and the
 * order the variables were written in names no other record:
 * `["public","books","shelf","page",{"page":2,"shelf":7}]`.
 *
 * Undefined for variables JSON would write as something else — a `Blob`, a
 * `Map` or bytes, written `{}` or field by field, so calls that differ
 * would share a record — or cannot write at all, a `BigInt`: such a call is
 * not cached.
 *
 * @param ctx - The call
 * @param scope - How answers are partitioned between callers
 * @returns The key, or `undefined`
 * @example
 * ```ts
 * const key = await cacheKey(ctx, "session");
 * ```
 */
export async function cacheKey(
  ctx: MiddlewareContext,
  scope: CacheScope,
): Promise<string | undefined> {
  const partition =
    scope === "public" ? "public" : scope === "session" ? await credentialsOf(ctx) : scope(ctx);
  try {
    return JSON.stringify(
      [partition, ctx.source, ctx.group ?? null, ctx.method, ctx.variables ?? null],
      inOrder,
    );
  } catch (error) {
    /* A key the cache cannot write fails no call: a structure that refers to itself, a toJSON that threw. */
    log.debug("A call is not cached: its variables have no JSON form of their own", error);
    return undefined;
  }
}

/* Each object's fields in order, and nothing JSON writes as another value: a list, a record or what
   its own toJSON gave, which JSON.stringify asked first. Defined, not assigned: a `__proto__` field
   stays a field. */
function inOrder(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") throw UNFAITHFUL;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  if (!isPlainRecord(value)) throw UNFAITHFUL;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((field) => [field, value[field]]),
  );
}

/* The credentials themselves would sit in the store's keys — a Redis keyspace,
   a log line — so a partition is named by their digest instead. In a browser
   or an app the session names the partition, the cookies being the
   platform's to send. */
async function credentialsOf(ctx: MiddlewareContext): Promise<string> {
  const material = ctx.sessionPartition ?? credentialHeaders(ctx);
  if (material === "") return "anonymous";
  return `session:${await sha256Hex(material)}`;
}

/**
 * The credentials a call carries in its headers, its `Cookie` and its
 * `Authorization` as they stand at this point of its chain, or `""` for
 * none: what a `"session"` partition is named by when the API keeps no
 * session of its own.
 *
 * @param ctx - The call
 * @returns The credentials, joined, or `""`
 * @example
 * ```ts
 * const sentWith = credentialHeaders(ctx);
 * ```
 */
export function credentialHeaders(ctx: MiddlewareContext): string {
  const cookie = ctx.headers.get("cookie") ?? "";
  const authorization = ctx.headers.get("authorization") ?? "";
  return cookie === "" && authorization === "" ? "" : `${cookie}\u0000${authorization}`;
}
