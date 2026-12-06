import type { AnyDefinedApi } from "../../define/types";
import type { RequestContext } from "../../http-client/types";
import type { WSChannelFactory } from "../types";
import { preparing } from "./preparing";
import { directStreamPrepares } from "./stream-prepares";
import { createDirectWSChannelFactory, type DirectWSDefaults } from "./ws";

/**
 * A direct WS channel factory that refuses or prepares each channel as it
 * opens it: an endpoint this process serves, variables its path cannot be
 * filled from, a transport of its own that cannot send, and the user's
 * session. What a page loads with its first channel, whose caller holds
 * none of it.
 *
 * @param source - The API the client calls
 * @param defaults - How channels' sockets behave, and the headers they send
 * @param context - The caller's context, which names the request whose session a channel carries
 * @returns The factory
 * @example
 * ```ts
 * const ws = await import("./prepared-ws").then((m) => m.createPreparedDirectWSChannelFactory(api, {}, undefined));
 * ```
 */
export function createPreparedDirectWSChannelFactory(
  source: AnyDefinedApi,
  defaults: DirectWSDefaults,
  context: RequestContext | undefined,
): WSChannelFactory {
  return preparing(
    createDirectWSChannelFactory(source, defaults),
    directStreamPrepares(source, context).channel,
  );
}
