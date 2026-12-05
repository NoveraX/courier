/**
 * A subscription to a channel another server serves, relayed: this server
 * subscribes to it where the channel's definition says, as a direct caller
 * would, and passes each frame on — the upstream's data to the client, the
 * client's messages upstream, and how the upstream subscription ended.
 */

import { describeFailure } from "../../realtime/describe-failure";
import type { RealtimeError } from "../../realtime/errors";
import { isFinalError } from "../../realtime/final-errors";
import { WS_CODE } from "../../realtime/ws/ws-codes";
import { channelAddress } from "../../transport/direct/channel-address";
import { sourceHeadersOf } from "../../transport/direct/stream-request";
import { layerHeaders } from "../../utils/layer-headers";
import type { TransportOpened } from "../../utils/transport-middleware";
import type { WSSocketContext } from "../ws-context";
import { closeSubscriptionEntry, holdSubscription } from "../ws-dispatch-helpers";
import { resyncFrame } from "../ws-registry-broadcast";
import { sendTopicFrame } from "../ws-resume";
import { sendSubscriptionEnd } from "../ws-subscription-end";
import type { SubscriptionOpening, WSSubscriptionEntry } from "../ws-types";
import { emitChannelMessage } from "./emit-channel-message";
import { openUpstream, releaseUpstream, type Upstream, upstreamOptions } from "./relay-upstream";

/** What a client hears of a message the upstream had no room to take. */
const NOT_RELAYED = {
  code: WS_CODE.TOO_MANY,
  message: "Message not relayed: the upstream has no room for it",
};

/** The channel relayed: the source it belongs to, its group, and its name */
export interface RelayTarget {
  api: object;
  /** Empty for a source without groups */
  group: string;
  method: string;
}

/**
 * Relay a subscription to a channel another server serves.
 *
 * The upstream is opened at the source's address with the headers the
 * subscription is relayed with — of the source's options it was opened
 * with, those its session was found for, whatever is put in their place
 * since: the source's `headers`, then what the proxy sends on every call:
 * the request headers its policy lets through, the user's session and
 * `forward`, whatever the middleware set — as a relayed stream is — and
 * with the `WebSocket` class and connection options the channel's group or
 * its source names — the `dispatcher` that carries a client certificate or
 * a proxy, the group's over the source's. The subscriptions relayed with
 * the same headers share an upstream socket, as a direct caller's channels
 * do; two users' never share one, nor two sources' or two groups' that
 * carry transports of their own. An error the
 * upstream ends it with ends the client's, with the upstream's code; an
 * error about one message is passed on and the subscription goes on. The
 * client leaving lets go of the upstream subscription. Studio, when it
 * watches, is told how the upstream connection stands and why one ended.
 *
 * What the upstream could not vouch for — it reconnected without
 * recovering what it missed, or its server told it `resync` — the client
 * is told as `resync` too, and what the upstream's handler sends as it
 * starts over follows. Told to start over itself — a frame of it was
 * dropped for a slow reader, or its topic's sequence broke here — the
 * relay lets go of its upstream subscription and subscribes again, so the
 * upstream's handler runs anew; one the subscriptions relayed alike still
 * hold upstream is joined as it runs, and the client, told `resync`,
 * reads the state again.
 *
 * @param ctx - The client's socket
 * @param topic - The topic the client is subscribed under
 * @param target - The channel
 * @param variables - Its validated variables
 * @param opened - What the subscription's middleware and session produced, and the source's
 *   options it was opened with
 * @param opening - What the subscription was authorized as, and Studio's record of it
 * @example
 * ```ts
 * startRelay(ctx, 'api.chat.room#{"room":"r1"}', { api, group: "chat", method: "room" }, { room: "r1" }, opened);
 * ```
 */
export function startRelay(
  ctx: WSSocketContext,
  topic: string,
  target: RelayTarget,
  variables: unknown,
  opened: TransportOpened,
  opening: Pick<SubscriptionOpening, "authorized" | "record"> = {},
): void {
  const { authorized, record } = opening;
  const { api, group, method } = target;
  const address = channelAddress(api, opened.options, group, method, variables);
  const sent = layerHeaders(sourceHeadersOf(opened.options), opened.headers);
  const options = upstreamOptions(api, group, opened.options, sent);
  let ended = false;
  /* An error the upstream reports while it takes a message — one too large —
     reaches the client on its own, so the message's drop is not told twice. */
  let refusedWhileSending = false;
  let current: Upstream;

  const end = (error?: RealtimeError): void => {
    if (ended) return;
    ended = true;
    current.unwatch?.();
    sendSubscriptionEnd(
      ctx,
      topic,
      undefined,
      error && describeFailure(error, "Upstream subscription failed"),
    );
    closeSubscriptionEntry(ctx, record, error ? "error" : "complete");
    void ctx.topicManager.release(ctx.connectionId, entry);
  };

  const subscribe = (): Upstream => {
    const upstream = openUpstream(ctx, record, address, variables, options);
    const { channel } = upstream;
    const live = (): boolean => !ended && !upstream.released;
    channel.on("data", (payload) => {
      if (!live()) return;
      ctx.sendMessage({ type: "data", topic, payload });
      emitChannelMessage(ctx, record, payload, "data");
    });
    /* The upstream marks the error it ended its subscription on: that one the
       close carries, as the client's end; any other reaches the client as an
       error of its own. */
    channel.on("error", (error) => {
      if (!live()) return;
      refusedWhileSending = true;
      if (isFinalError(error)) return;
      ctx.sendMessage({ type: "error", topic, error: describeFailure(error, "Upstream error") });
    });
    channel.on("open", ({ first, resumed }) => {
      if (!live()) return;
      upstream.opened = true;
      if (first || resumed) return;
      const position = ctx.registry.positionOf(topic);
      sendTopicFrame(ctx, topic, position, resyncFrame(topic, position), "control");
    });
    channel.on("close", (info) => {
      if (live()) end(info.reason === "failed" ? info.error : undefined);
    });
    return upstream;
  };

  const entry: WSSubscriptionEntry = {
    topic,
    authorized,
    record,
    cleanup: async () => {
      ended = true;
      releaseUpstream(current);
    },
    onMessage: async (payload) => {
      refusedWhileSending = false;
      const { channel } = current;
      const kept = channel.send(payload);
      if (kept || refusedWhileSending || ended || channel.status === "disconnected") return;
      /* No room left to hold it while the upstream comes back or drains:
         dropped there, it was only warned of in this server's log. */
      ctx.sendMessage({ type: "error", topic, error: NOT_RELAYED });
    },
    get begun() {
      return current.opened;
    },
    restart: () => {
      if (ended || !current.opened) return;
      /* Let go of first: a channel opened beside it would join the subscription it holds, and
         the upstream's handler would not run anew. */
      releaseUpstream(current);
      current = subscribe();
    },
  };
  /* The subscription it takes the place of lets go of its upstream first, as it is ended at
     once; this one's is opened on the client once that has loaded, a step later at least. */
  current = subscribe();
  holdSubscription(ctx, entry);
}
