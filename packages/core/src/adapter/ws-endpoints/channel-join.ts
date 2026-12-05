/**
 * One join of a channel subscription: the handlers the channel's
 * implementation makes for it, the context they are called with, and its
 * `onJoin` and `onLeave`. A subscription joins as it opens, and again each
 * time it is told to start over; each join has handlers and a context of its
 * own, whose `signal` fires as it is left.
 */

import { createLogger } from "../../logger";
import { checkResponseNow } from "../../realtime/check-response-now";
import type { StreamFailure } from "../../realtime/describe-failure";
import { channelHandlersOf } from "../../realtime/implementation";
import type { ChannelHandlers, WSChannelContext } from "../../realtime/types";
import { unqualifyTopic } from "../../realtime/ws/topic-key";
import { WS_CODE } from "../../realtime/ws/ws-codes";
import type { WSSocketContext } from "../ws-context";
import type { SubscriptionOpening } from "../ws-types";
import { emitChannelMessage } from "./emit-channel-message";
import { reportHandlerFailure } from "./report-handler-failure";

const log = createLogger("WS");

/** The subscription a join is of: the same for each of its joins */
export interface JoinedSubscription {
  /** Its connection */
  readonly ctx: WSSocketContext;
  /** Its qualified topic (e.g. 'api.chat.room#{"room":"a"}') */
  readonly topic: string;
  /** The channel endpoint function, which makes the handlers */
  readonly endpoint: unknown;
  /** Its validated variables */
  readonly variables: unknown;
  /** The response schema everything it sends is held to, and Studio's record of it */
  readonly opening: Pick<SubscriptionOpening, "responseSchema" | "record">;
  /** Ends it, the client told why: what a join's `ctx.close` does */
  readonly end: (failure?: StreamFailure) => void;
}

/** One join of a channel: the handlers made for it, its context, and what ends it. */
export interface Join {
  readonly handlers: ChannelHandlers;
  readonly ctx: WSChannelContext;
  readonly ended: AbortController;
  /** Its `onJoin` was called, so its `onLeave` follows */
  joined: boolean;
  /** Its `onLeave` was called */
  left: boolean;
}

/**
 * A join of the subscription, on handlers the channel's implementation makes
 * anew. What it sends once it is left reaches no one: the topic may be
 * another subscription's by then.
 *
 * @param subscription - What it is a join of
 * @param recovered - Whether what the subscription missed was sent, read as `ctx.recovered` is
 * @returns The join, its `onJoin` not yet called
 * @throws What the implementation's factory throws
 */
export function joinOf(subscription: JoinedSubscription, recovered: () => boolean): Join {
  const { ctx, topic, variables, end } = subscription;
  const { responseSchema, record } = subscription.opening;
  const baseTopic = unqualifyTopic(topic).baseTopic;
  const handlers = channelHandlersOf(subscription.endpoint, variables, baseTopic);
  const outbound = (data: unknown): unknown =>
    responseSchema ? checkResponseNow(responseSchema, data) : data;
  const ended = new AbortController();
  const channelCtx: WSChannelContext = {
    topic,
    variables,
    connectionId: ctx.connectionId,
    get meta() {
      return ctx.meta;
    },
    signal: ended.signal,
    get recovered() {
      return recovered();
    },
    send: (data) => {
      const payload = outbound(data);
      /* Ended, it reaches no one: the topic may be another subscription's by now. */
      if (ended.signal.aborted) return;
      ctx.sendMessage({ type: "data", topic, payload });
      emitChannelMessage(ctx, record, payload, "data");
    },
    broadcast: (t, data) => broadcastToTopic(ctx, t, outbound(data)),
    close: (code, reason) => {
      /* The subscription ends as well: an error frame alone would leave it
         running, and the client would only log "closed". */
      if (ended.signal.aborted) return;
      const failed = code !== undefined && code !== WS_CODE.NORMAL;
      end(failed ? { code, message: reason ?? "Channel closed" } : undefined);
    },
  };
  return { handlers, ctx: channelCtx, ended, joined: false, left: false };
}

/**
 * Join: its `onJoin` runs. One that throws is logged — as a refusal the
 * handler meant, or as a fault — and its error thrown on.
 *
 * @param subscription - What it is a join of
 * @param join - The join
 * @throws What `onJoin` threw
 */
export async function enter(subscription: JoinedSubscription, join: Join): Promise<void> {
  join.joined = true;
  try {
    await join.handlers.onJoin?.(join.ctx);
  } catch (error) {
    reportHandlerFailure(subscription.ctx, subscription.topic, error, {
      refusal: "subscription refused",
      fault: "onJoin failed",
    });
    throw error;
  }
}

/**
 * Leave: the join's `signal` fires, and its `onLeave` runs once for an
 * `onJoin` called — one that threw, or is still running, too. One that
 * throws is logged, and keeps nothing from going on.
 *
 * @param join - The join
 */
export async function leave(join: Join): Promise<void> {
  join.ended.abort();
  if (!join.joined || join.left) return;
  join.left = true;
  try {
    await join.handlers.onLeave?.(join.ctx);
  } catch (error) {
    log.warn("onLeave handler failed", error);
  }
}

/* To every subscriber of every replica but the sender, who is sent `skip`. */
function broadcastToTopic(ctx: WSSocketContext, topic: string, data: unknown): void {
  if (ctx.bridge) void ctx.bridge.publishEvent(topic, data, ctx.connectionId);
  else void ctx.registry.broadcastToTopic(topic, data, ctx.connectionId);
}
