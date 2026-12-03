/**
 * A `subscribe` on a channel socket, answered as a Courier server answers
 * it: the channel's mock found in the scenario it is made in, the variables
 * checked against the channel's schema, the topic keyed as its `.topic()`
 * reader says — `renamed` first when that is not the topic asked for —
 * `subscribed` once `onJoin` has run, and `complete` with the reason when
 * the subscription cannot go on.
 */

import { randomBytes } from "node:crypto";

import { logger } from "@noverax/courier";
import {
  describeFailure,
  type StreamFailure,
  WS_CODE,
  type WSMessage,
} from "@noverax/courier/internal";
import { unqualifyTopic } from "@noverax/courier/realtime";
import type { MockChannelFn } from "../../types";
import type { ChannelShape } from "../prefix-route-types";
import { checkAgainst } from "./check-schema";
import { findMappedEndpoint } from "./find-endpoint";
import { sendEnd, sendFrame } from "./frames";
import { parseProxyTopic, servedTopic } from "./proxy-topic";
import { type ChannelRequest, leaveSubscription, openSubscription } from "./subscription";
import type { ChannelRoute, ChannelSocket } from "./types";

/** The path a Courier proxy's WebSocket route is served at, which the mock stands in for */
export const PROXY_WS_PATH = "/api/ws";

interface ResolvedChannel {
  group: string;
  method: string;
  base: string;
  channelFn: MockChannelFn;
  shape: ChannelShape | undefined;
}

/**
 * Open the subscription a `subscribe` asks for. A message sent on its topic
 * while it opens waits for it.
 *
 * @param socket - The socket it arrived on
 * @param message - The `subscribe`
 * @example
 * ```ts
 * await handleSubscribe(socket, { type: "subscribe", id: "1", topic: "shop.chat.room", payload: { room: "r1" } });
 * ```
 */
export async function handleSubscribe(socket: ChannelSocket, message: WSMessage): Promise<void> {
  const topic = message.topic;
  if (!topic) {
    const id = message.id !== undefined ? { id: message.id } : {};
    sendFrame(socket.ws, {
      type: "error",
      ...id,
      error: { code: WS_CODE.BAD_REQUEST, message: "Missing topic" },
    });
    return;
  }
  const opening = subscribe(socket, message, topic);
  socket.opening.set(topic, opening);
  try {
    await opening;
  } finally {
    if (socket.opening.get(topic) === opening) socket.opening.delete(topic);
  }
}

async function subscribe(socket: ChannelSocket, message: WSMessage, topic: string): Promise<void> {
  const channel = resolveChannel(socket, topic);
  if (!("channelFn" in channel)) return sendEnd(socket.ws, topic, message.id, channel);
  const checked = await checkAgainst(channel.shape?.variables, message.payload);
  if ("issues" in checked) {
    const failure = {
      code: WS_CODE.VALIDATION_FAILED,
      message: "Invalid variables",
      issues: checked.issues,
    };
    return sendEnd(socket.ws, topic, message.id, failure);
  }
  const served = keyedTopic(socket, channel, checked.value);
  if (typeof served !== "string") return sendEnd(socket.ws, topic, message.id, served);
  if (socket.ws.readyState !== socket.ws.OPEN) return;
  const variables = withPathVariables(socket.route, checked.value);
  await join(socket, message, topic, { ...channel, topic: served, variables });
}

/* On a channel's own path the socket serves that channel, whatever its
   topic is called; on the proxy's route the topic names the channel. */
function resolveChannel(socket: ChannelSocket, topic: string): ResolvedChannel | StreamFailure {
  const route = socket.route ? ownChannel(socket.route, topic) : parseProxyTopic(topic);
  if (!route) return { code: WS_CODE.BAD_REQUEST, message: "Topic must include source name" };
  const state = socket.config.getScenarioState();
  const handler = socket.config.registry.get(route.group, route.method, state);
  if (handler?.transport !== "ws" || !handler.channelFn) {
    const name = route.group ? `${route.group}.${route.method}` : route.method;
    return {
      code: WS_CODE.NOT_FOUND,
      message: `No channel mock for "${name}" in state "${state}"`,
    };
  }
  const shape = findMappedEndpoint(socket.config.mappings, route.group, route.method)?.channel;
  return { ...route, channelFn: handler.channelFn, shape };
}

function ownChannel(route: ChannelRoute, topic: string) {
  return { group: route.group, method: route.method, base: unqualifyTopic(topic).baseTopic };
}

/* What the channel's own path carries, under what the subscription sent:
   the path's parameters reach the mock as they did before it sent them. */
function withPathVariables(route: ChannelRoute | undefined, variables: unknown): unknown {
  if (!route) return variables;
  if (variables === undefined) return { ...route.variables };
  if (typeof variables !== "object" || variables === null || Array.isArray(variables))
    return variables;
  return { ...route.variables, ...variables };
}

function keyedTopic(
  socket: ChannelSocket,
  channel: ResolvedChannel,
  variables: unknown,
): string | StreamFailure {
  try {
    return servedTopic(channel.base, variables, channel.shape?.topicKey, socket.connection);
  } catch (error) {
    return describeFailure(error, "Subscription failed");
  }
}

async function join(
  socket: ChannelSocket,
  message: WSMessage,
  asked: string,
  request: ChannelRequest,
): Promise<void> {
  const { ws, config } = socket;
  const previous = socket.subscriptions.get(request.topic);
  if (previous) await leaveSubscription(socket, request.topic, previous);
  await socket.leaving.get(request.topic);
  const id = message.id !== undefined ? { id: message.id } : {};
  if (request.topic !== asked)
    sendFrame(ws, { type: "renamed", ...id, topic: asked, payload: request.topic });
  const opened = openSubscription(socket, request);
  if (!("handlers" in opened)) return sendEnd(ws, request.topic, message.id, opened);
  socket.subscriptions.set(request.topic, opened);
  config.connections.register(request.topic, ws);
  config.history.push(opened.entry);
  const headers = Object.fromEntries(socket.headers);
  config.hooks?.onStart?.(
    opened.id,
    "GET",
    socket.path,
    request.group,
    request.method,
    request.variables,
    headers,
  );
  try {
    await opened.handlers.onJoin?.(opened.ctx);
  } catch (error) {
    logger.warn("MockWS", `onJoin threw (${opened.id})`, error);
    const failure = describeFailure(error, "Subscription failed");
    sendEnd(ws, request.topic, message.id, failure);
    return leaveSubscription(socket, request.topic, opened, failure);
  }
  if (!opened.left) sendFrame(ws, subscribedFrame(message, request.topic));
}

/* The mock numbers no event and keeps none: each topic stands at 0 in a sequence of its own, and a subscription that resumes is told it missed what it may have. */
const EPOCH = `mock-${randomBytes(6).toString("hex")}`;

function subscribedFrame(message: WSMessage, topic: string): WSMessage {
  return {
    type: "subscribed",
    ...(message.id !== undefined && { id: message.id }),
    topic,
    seq: 0,
    epoch: EPOCH,
    ...(message.since !== undefined && { recovered: false }),
  };
}
