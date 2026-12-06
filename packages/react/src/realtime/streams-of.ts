import { ConfigurationError } from "@noverax/courier/client";
import {
  lazySSEFactory,
  lazyWSChannelFactory,
  type StreamLoads,
} from "@noverax/courier/internal-client";

import { GROUP_LINK, type GroupLink } from "../group-link";
import type { ChannelFn } from "../hooks/use-channel";
import type { SubscribeFn } from "../hooks/use-subscription";

/** How a caller's streams and channels are opened, as the realtime hooks open them. */
interface Opens {
  readonly subscribe: SubscribeFn;
  readonly channel: ChannelFn;
}

/** A group, as the realtime hooks reach it, and how its caller opens streams and channels. */
export interface GroupStreams extends GroupLink, Opens {}

/* One pair for each caller, made with its first stream or channel: its
   channels share their sockets, and a hook is handed the same functions from
   one render to the next. */
const opened = new WeakMap<StreamLoads, Opens>();

/**
 * The group a realtime hook was handed, and how its caller opens streams and
 * channels.
 *
 * @param group - A group of a query caller: `q.prices`
 * @returns What the hook opens the group's streams and channels with
 * @throws ConfigurationError `GROUP_INVALID` when handed anything but a group of a query caller
 * @example
 * ```ts
 * const { subscribe, group: path } = streamsOf(q.prices);
 * ```
 */
export function streamsOf(group: unknown): GroupStreams {
  const link = (group as { readonly [GROUP_LINK]?: GroupLink } | null | undefined)?.[GROUP_LINK];
  if (!link) {
    throw new ConfigurationError(
      "GROUP_INVALID",
      "[courier] A realtime hook takes a group of a query caller, such as q.prices",
    );
  }
  const { streams } = link;
  let opens = opened.get(streams);
  if (!opens) {
    opens = {
      subscribe: lazySSEFactory(streams.sse),
      channel: lazyWSChannelFactory(streams.wsChannel),
    };
    opened.set(streams, opens);
  }
  return { ...link, ...opens };
}
