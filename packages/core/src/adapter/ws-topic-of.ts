import type { SchemaMetadata } from "../define/endpoint-schema";
import type { TopicKeyReader } from "../define/options";
import type { Sources } from "../define/types";
import { servedTopic } from "../realtime/ws/served-topic";
import { unqualifyTopic } from "../realtime/ws/topic-key";
import { resolveEndpoint } from "../utils/execute-resolve";
import { validateSchema } from "../validation";
import { userOf } from "./ws-identity";
import { type IdentityKeyer, identityNotConfigured } from "./ws-identity-key";
import type { ConnectionRegistry } from "./ws-registry-types";
import { parseTopic } from "./ws-resolve";

/**
 * What names a topic of the channels a handler serves from outside any
 * connection, as `connections.topicOf()`: the channel found as a subscribe
 * finds it, its variables checked against its schema, and its `.topic()`
 * handed the key of the user given — made under the handler's own key, so
 * the topic is the one that user's connections subscribe on. A channel
 * keyed by its subscriber's user and given none, and a user given for a
 * channel that is keyed by none — whose topic other users share — are
 * refused rather than named.
 *
 * @param sourcesOf - The sources the handler serves, read as it is asked
 * @param keyOf - Makes a user's key, on a handler with `identity`
 * @returns `topicOf`
 * @example
 * ```ts
 * const topicOf = topicNamer(() => servedSources(config.sources), keyOf);
 * await connections.broadcastToTopic(await topicOf("api.account.inbox", { identity: 42 }), notice);
 * ```
 */
export function topicNamer(
  sourcesOf: () => Sources,
  keyOf: IdentityKeyer | undefined,
): ConnectionRegistry["topicOf"] {
  return async (baseTopic, options = {}) => {
    const named = `connections.topicOf("${baseTopic}")`;
    const channel = servedChannel(sourcesOf(), baseTopic, named);
    const variables = channel.schema.variables
      ? await validateSchema(
          channel.schema.variables as Parameters<typeof validateSchema>[0],
          options.variables ?? {},
          "variables",
        )
      : options.variables;
    const user = userOf(options.identity, `${named} was given`);
    if (user !== undefined && !keyOf) throw identityNotConfigured(`${named} was given an identity`);
    const key = user === undefined ? undefined : await keyOf?.(user);
    let read = false;
    const topic = servedTopic(baseTopic, variables, channel.topicKey, {
      get identity() {
        read = true;
        if (!keyOf) throw identityNotConfigured(`${named} read connection.identity`);
        if (key !== undefined) return key;
        throw new TypeError(
          `${named} names a channel keyed by its subscriber's user: give it the identity of the user whose topic it is`,
        );
      },
    });
    if (user !== undefined && !read) {
      throw new TypeError(
        `${named} was given an identity, but the channel's .topic() does not read connection.identity: its topic is every subscriber's that shares its key, not the user's`,
      );
    }
    return topic;
  };
}

/* The channel a base topic names, as a subscribe finds it: a function of a source the handler
   serves, carried over WebSocket, and run here rather than relayed to the server that runs it. */
function servedChannel(
  sources: Sources,
  baseTopic: string,
  named: string,
): { schema: SchemaMetadata; topicKey: TopicKeyReader | undefined } {
  if (unqualifyTopic(baseTopic).baseTopic !== baseTopic) {
    throw new TypeError(`${named} takes a channel's topic without a key: source.group.method`);
  }
  const { source, group, method } = parseTopic(baseTopic);
  const api = source !== undefined && Object.hasOwn(sources, source) ? sources[source] : undefined;
  const found = api && resolveEndpoint(api as Record<string, unknown>, group, method);
  if (typeof found?.endpoint !== "function" || found.schema?.transport !== "ws") {
    throw new TypeError(`${named} names no channel this handler serves`);
  }
  if (found.served !== true) {
    throw new TypeError(`${named} names a channel another server serves, whose topics are its own`);
  }
  return { schema: found.schema, topicKey: found.options?.topicKey };
}
