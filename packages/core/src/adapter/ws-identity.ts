import { createLogger } from "../logger";
import type { WSSocketContext } from "./ws-context";
import type { WSHandlerConfig } from "./ws-types";

const log = createLogger("WS");

/** The handler's `identity`: who a connection's user is, read from its metadata. */
export type IdentityReader = NonNullable<WSHandlerConfig["identity"]>;

/* Each `onReauth` whose handler has no `identity` is told once that changed metadata closed a connection. */
const warnedFor = new WeakSet<object>();

/**
 * Who a connection's user is, as the handler's `identity` reads it from the
 * connection's metadata: a string, a finite number as its string, or
 * `undefined` for a connection of no one — `null` and an empty string say
 * so too, so that no two users without an id share what is one user's.
 * Anything else is a hook that does not keep to its contract.
 *
 * @param read - The handler's `identity`
 * @param meta - The connection's metadata
 * @returns The user, or `undefined` for no one
 * @throws TypeError for a value that names no user, and whatever `identity` throws
 * @example
 * ```ts
 * identityOf((meta) => meta.userId as number, { userId: 42 }); // → "42"
 * identityOf((meta) => meta.userId as string, {}); // → undefined
 * ```
 */
export function identityOf(
  read: IdentityReader,
  meta: Record<string, unknown>,
): string | undefined {
  const value: unknown = read(meta);
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw new TypeError(
    `identity returned ${describe(value)}; it returns the connection's user — a string or a finite number — or undefined for no one`,
  );
}

/**
 * Whether metadata `onReauth` returned is the connection's user still: the
 * same `identity`, on a handler that has one; on one that has none, the
 * same metadata, field for field, since nothing tells a user's other rights
 * from another user — which is said once for the handler, naming
 * `identity`.
 *
 * @param ctx - The connection, its metadata and its user those it holds now
 * @param next - The metadata `onReauth` returned
 * @returns Whether the connection may take it and stay open
 * @throws Whatever `identity` throws, or the `TypeError` of a value that names no user
 * @example
 * ```ts
 * if (!sameUser(ctx, next)) ctx.session.close({ kind: "identity-changed" });
 * ```
 */
export function sameUser(ctx: WSSocketContext, next: Record<string, unknown>): boolean {
  if (ctx.readIdentity) return identityOf(ctx.readIdentity, next) === ctx.identity;
  if (sameFields(ctx.meta, next)) return true;
  const told = ctx.onReauth;
  if (told && !warnedFor.has(told)) {
    warnedFor.add(told);
    log.warn(
      "onReauth changed a connection's metadata on a handler without identity, which tells another user from the same one with other fields: the connection was closed with 4205, and its client connects again. Give createWSHandler identity: (meta) => meta.userId to keep the connections whose user stays.",
    );
  }
  return false;
}

/**
 * Whether two metadata hold the same fields with the same values: one
 * added, removed or changed — not `Object.is` the one it was — makes them
 * differ.
 *
 * @param before - The metadata the connection holds
 * @param after - The metadata it is given
 * @returns Whether they are the same, field for field
 * @example
 * ```ts
 * sameFields({ userId: "u1" }, { userId: "u1" }); // → true
 * sameFields({ userId: "u1" }, { userId: "u1", role: "admin" }); // → false
 * ```
 */
export function sameFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean {
  const fields = Object.keys(before);
  if (fields.length !== Object.keys(after).length) return false;
  return fields.every(
    (field) => Object.hasOwn(after, field) && Object.is(before[field], after[field]),
  );
}

function describe(value: unknown): string {
  if (Array.isArray(value)) return "an array";
  if (typeof value === "number") return `the number ${value}`;
  return `a ${typeof value}`;
}
