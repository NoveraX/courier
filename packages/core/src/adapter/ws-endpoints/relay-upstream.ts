/**
 * A relayed channel's subscription upstream: opened at the channel's address
 * on a socket the subscriptions relayed with the same headers share, and
 * watched for Studio while it is held.
 */

import type { WSChannel } from "../../realtime/subscription-types";
import { credentialsFor } from "../../realtime/ws/ws-credentials";
import type { WSConnectionConfig } from "../../realtime/ws/ws-types";
import type { ChannelAddress } from "../../transport/direct/channel-address";
import {
  socketTransportOf,
  transportOf,
  transportOwnerOf,
} from "../../transport/direct/source-transport";
import { streamStatusEvent } from "../../transport/instrument/stream-status";
import { watchConnection } from "../../transport/instrument/watch-connection";
import { lazyChannel } from "../../transport/lazy-streams";
import { sha256Hex } from "../../utils/sha256-hex";
import type { WSSocketContext } from "../ws-context";
import type { SubscriptionOpening } from "../ws-types";

/** One subscription upstream: its channel, and what watches it for Studio. */
export interface Upstream {
  readonly channel: WSChannel<unknown, unknown>;
  readonly unwatch: (() => void) | undefined;
  /** It was open: the upstream server runs its handler */
  opened: boolean;
  /** It was let go of: what it says after reaches no one */
  released: boolean;
}

/**
 * Subscribe upstream. The channel client loads with the first relayed
 * channel; Studio, when it watches the subscription, is told how the
 * upstream connection stands and why one ended.
 *
 * @param ctx - The client's socket
 * @param record - Studio's record of the subscription, when it watches
 * @param address - The channel's address upstream
 * @param variables - Its validated variables
 * @param options - How its socket is opened: {@link upstreamOptions}
 * @returns The subscription upstream, as it opens
 */
export function openUpstream(
  ctx: WSSocketContext,
  record: SubscriptionOpening["record"],
  address: ChannelAddress,
  variables: unknown,
  options: Promise<Partial<WSConnectionConfig>>,
): Upstream {
  const channel = lazyChannel(import("../../realtime/ws-channel-client"), ({ executeWSChannel }) =>
    executeWSChannel<unknown, unknown>(address.url, address.topic, variables, options),
  );
  const unwatch =
    record && ctx.dt.onStreamStatus
      ? watchConnection(channel, (status, reconnect) =>
          ctx.dt.onStreamStatus?.(streamStatusEvent(record.requestId, status, reconnect)),
        )
      : undefined;
  return { channel, unwatch, opened: false, released: false };
}

/**
 * Let go of it: Studio watches it no more, and its close is not the
 * subscription's end.
 *
 * @param upstream - The subscription upstream
 */
export function releaseUpstream(upstream: Upstream): void {
  upstream.released = true;
  upstream.unwatch?.();
  upstream.channel.close();
}

/**
 * An upstream socket opened with these headers on its handshake, shared by
 * the subscriptions relayed with the same: named by their digest, so the
 * credentials do not sit in the pool's keys. A group or source that carries
 * a transport of its own — a `WebSocket` class, a `dispatcher` — opens
 * sockets of its own too.
 *
 * @param api - The source the channel belongs to
 * @param group - The channel's group, empty for a source without groups
 * @param source - The source's options the subscription was opened with
 * @param sent - The headers the subscription is relayed with
 * @returns The socket's options: its share key, credentials and transport
 */
export async function upstreamOptions(
  api: object,
  group: string,
  source: unknown,
  sent: Record<string, string>,
): Promise<Partial<WSConnectionConfig>> {
  const shareKey = await sha256Hex(JSON.stringify(Object.entries(sent).sort()));
  const credentials = () => credentialsFor(sent, undefined);
  const resolved = transportOf(api, source, group);
  const transport = socketTransportOf(resolved);
  if (Object.keys(transport).length === 0) return { shareKey, credentials };
  const owner = `${transportOwnerOf(api)}${resolved.key && `:${resolved.key}`}`;
  return { ...transport, shareKey: `${shareKey}:${owner}`, credentials };
}
