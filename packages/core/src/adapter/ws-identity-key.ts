import { ConfigurationError } from "../errors/configuration-error";
import { AuthError } from "../realtime/errors";
import type { TopicConnection } from "../realtime/types";
import { hexOf } from "../utils/hex";
import { clusterSecretOf } from "./ws-cluster-secret";
import type { WSHandlerConfig } from "./ws-types";

/** Makes the key of a connection's user that a topic of theirs carries. */
export type IdentityKeyer = (identity: string) => Promise<string>;

/* What an identity's HMAC is taken over begins with this, so no other message the secret signs is one. */
const IDENTITY_CONTEXT = "courier:ws:identity:";
/* A key drawn for a handler alone: as long as SHA-256's block wants no more. */
const DRAWN_KEY_BYTES = 32;

const encoder = new TextEncoder();

/**
 * What keys a handler's users for the topics of their own: HMAC-SHA-256 of
 * who each is, in hex, never the user itself — under `cluster.secret`,
 * which every replica shares, or, for a handler no other replica shares
 * topics with, a key it draws as it is made. A handler with `pubsub` and
 * no secret is refused: its replicas would key one user apart, and a hash
 * under no key would let whoever guesses an id name that user's topic.
 *
 * @param config - The handler's options
 * @param factory - What made the handler, which the error names
 * @returns The keyer, or undefined for a handler without `identity`
 * @throws ConfigurationError `IDENTITY_SECRET_REQUIRED` for `identity` with `pubsub` and no
 *   `cluster.secret`, and `CLUSTER_SECRET_INVALID` for a secret no key can be
 * @example
 * ```ts
 * const keyOf = identityKeyerOf(config, "createWSHandler");
 * const key = await keyOf?.("user-42"); // 64 hex digits
 * ```
 */
export function identityKeyerOf(
  config: WSHandlerConfig,
  factory: string,
): IdentityKeyer | undefined {
  if (config.identity === undefined) return undefined;
  const secret = clusterSecretOf(config.cluster, factory);
  if (secret === undefined && config.pubsub !== undefined) {
    throw new ConfigurationError(
      "IDENTITY_SECRET_REQUIRED",
      `[courier] ${factory}({ identity, pubsub }) keys each user's topics by an HMAC of who they are, which every replica must make alike: give every replica the same cluster: { secret } of 32 bytes or more — \`openssl rand -hex 32\` makes one.`,
    );
  }
  const raw =
    secret === undefined
      ? crypto.getRandomValues(new Uint8Array(DRAWN_KEY_BYTES))
      : encoder.encode(secret);
  const key = crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return async (identity) =>
    hexOf(await crypto.subtle.sign("HMAC", await key, encoder.encode(IDENTITY_CONTEXT + identity)));
}

/**
 * A connection as a channel's `.topic()` reads it: its user's key, which a
 * connection of no one has none of — reading it ends the subscription with
 * an `AuthError` (4401), the code a client signs in again on — and which a
 * handler without `identity` cannot make.
 *
 * @param ctx - The connection: whether its handler reads who it is, and its user's key
 * @returns The connection, its key read when the topic's key reads it
 * @example
 * ```ts
 * servedTopic(base, variables, topicKey, topicConnectionOf(ctx));
 * ```
 */
export function topicConnectionOf(ctx: {
  readonly readIdentity: WSHandlerConfig["identity"];
  readonly identityKey: string | undefined;
}): TopicConnection {
  return {
    get identity() {
      if (!ctx.readIdentity)
        throw identityNotConfigured("A channel's .topic() read connection.identity");
      if (ctx.identityKey === undefined) {
        throw new AuthError("A personal channel needs a signed-in connection");
      }
      return ctx.identityKey;
    },
  };
}

/**
 * The error for a key of a user asked of a handler that reads no user.
 *
 * @param what - What asked for it
 * @returns The error
 * @example
 * ```ts
 * throw identityNotConfigured("connections.topicOf() was given an identity");
 * ```
 */
export function identityNotConfigured(what: string): ConfigurationError {
  return new ConfigurationError(
    "IDENTITY_NOT_CONFIGURED",
    `[courier] ${what}, but createWSHandler has no identity to read who a connection's user is: give it identity: (meta) => meta.userId.`,
  );
}
