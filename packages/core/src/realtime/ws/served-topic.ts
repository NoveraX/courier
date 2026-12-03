import type { TopicKeyReader } from "../../define/options";
import { hexOf } from "../../utils/hex";
import type { TopicConnection } from "../types";
import { qualifyTopic } from "./topic-key";

/**
 * The topic a served subscription is known by: its endpoint's base topic,
 * qualified by the channel's `.topic()` key of the validated variables and
 * the connection it is made on, or by all of the variables when the channel
 * names no key.
 *
 * @param baseTopic - The endpoint's topic, e.g. `"api.chat.room"`
 * @param variables - The subscriber's variables, as the schema produced them
 * @param topicKey - Reads the key subscribers share a topic by, when the channel has one
 * @param connection - The connection the subscription is made on, as the key reads it
 * @returns The qualified topic
 * @throws Whatever the key throws, and what reading `connection.identity` throws
 *
 * @example
 * servedTopic("api.chat.room", { room: "a", nick: "ann" }, (v) => ({ room: v.room }), connection);
 * // 'api.chat.room#{"room":"a"}'
 */
export function servedTopic(
  baseTopic: string,
  variables: unknown,
  topicKey: TopicKeyReader | undefined,
  connection: TopicConnection,
): string {
  return qualifyTopic(baseTopic, topicKey ? topicKey(variables, connection) : variables);
}

/* A digest's length in bytes: SHA-256's. */
const DIGEST_BYTES = 32;

/**
 * A connection where no handler admits one — a mock, a channel run in
 * process — as a topic's key reads it: a user of its own, whose identity is
 * drawn at random the first time it is read, so a channel keyed by the user
 * works there alone, and nothing else reaches it.
 *
 * @returns The connection
 * @example
 * ```ts
 * const topic = servedTopic(base, variables, topicKey, standInConnection());
 * ```
 */
export function standInConnection(): TopicConnection {
  let identity: string | undefined;
  return {
    get identity() {
      identity ??= hexOf(crypto.getRandomValues(new Uint8Array(DIGEST_BYTES)));
      return identity;
    },
  };
}
