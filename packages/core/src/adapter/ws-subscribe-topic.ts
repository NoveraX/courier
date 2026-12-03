import type { TopicKeyReader } from "../define/options";
import { createLogger } from "../logger";
import { describeFailure } from "../realtime/describe-failure";
import { RealtimeError } from "../realtime/errors";
import { servedTopic } from "../realtime/ws/served-topic";
import { unqualifyTopic } from "../realtime/ws/topic-key";
import type { WSMessage } from "../realtime/ws/ws-protocol";
import { endpointName } from "./endpoint-name";
import type { WSSocketContext } from "./ws-context";
import { topicConnectionOf } from "./ws-identity-key";
import { sendSubscriptionEnd } from "./ws-subscription-end";

const log = createLogger("WS");

/** The endpoint a subscription resolved to, as its topic is made of it. */
export interface TopicEndpoint {
  readonly source: string;
  readonly group?: string | undefined;
  readonly method: string;
  /** Reads the key subscribers share a topic by, when the channel has one */
  readonly topicKey?: TopicKeyReader | undefined;
}

/**
 * The topic the server subscribes a connection under: the endpoint of the
 * topic the client asked for, qualified from the validated variables and
 * the channel's topic key, which reads the connection's user from it. A key
 * that throws ends the subscription: a `RealtimeError` it throws — the
 * `AuthError` of a connection of no one asking for a personal channel — is
 * a refusal, told to the client as it is and logged as every refusal is;
 * anything else is the server's fault, logged with what was thrown.
 *
 * @param ctx - Per-connection socket context
 * @param msg - The client's subscribe message
 * @param topic - The topic the client asked for
 * @param variables - The variables as the schema produced them
 * @param endpoint - The endpoint the topic names, with its topic key
 * @returns The topic, or nothing when the subscription was ended
 *
 * @example
 * const subscribed = subscriptionTopic(ctx, msg, msg.topic, variables, resolved);
 * if (subscribed === undefined) return;
 */
export function subscriptionTopic(
  ctx: WSSocketContext,
  msg: WSMessage,
  topic: string,
  variables: unknown,
  endpoint: TopicEndpoint,
): string | undefined {
  try {
    const { baseTopic } = unqualifyTopic(topic);
    return servedTopic(baseTopic, variables, endpoint.topicKey, topicConnectionOf(ctx));
  } catch (error) {
    const failure = describeFailure(error, "Subscription failed");
    if (error instanceof RealtimeError) {
      const fields = { conn: ctx.connectionId, endpoint: endpointName(endpoint) };
      ctx.refusals.warn({ event: "subscription refused", code: failure.code, fields }, error);
    } else log.warn("Channel topic key failed", error);
    sendSubscriptionEnd(ctx, topic, msg.id, failure);
    return undefined;
  }
}
