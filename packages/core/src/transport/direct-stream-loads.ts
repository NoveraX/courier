import type { AnyDefinedApi } from "../define";
import type { RequestContext } from "../http-client/types";
import type { CallerWSOptions } from "../realtime/ws/ws-types";
import { ownFields } from "../utils/own";
import type { StreamLoads } from "./types";

/**
 * How a direct client's page loads its streams and channels: each kind's
 * client with the first one of its kind, and with it what refuses or prepares
 * a call — an endpoint this process serves, variables its path cannot be
 * filled from, a transport of its own that cannot send, and the user's
 * session — each run as a call opens, before anything is sent. For a page or
 * an app, whose streams no server's request waits on: a server's caller opens
 * them with `directStreamingFactories`, which finds the session where the call
 * is made.
 *
 * @param source - The API the client calls
 * @param defaults - The headers every stream sends, how channels' sockets behave, and the
 *   caller's context, which names the request whose session they carry
 * @returns How each kind is loaded
 * @example
 * ```ts
 * const sse = lazySSEFactory(directStreamLoads(api, { headers: { authorization } }).sse);
 * ```
 */
export function directStreamLoads(
  source: AnyDefinedApi,
  defaults: {
    headers?: Record<string, string> | undefined;
    ws?: CallerWSOptions | undefined;
    context?: RequestContext | undefined;
  },
): StreamLoads {
  const { headers, ws, context } = ownFields(defaults);
  return {
    sse: async () =>
      (await import("./direct/prepared-sse")).createPreparedDirectSSEFactory(
        source,
        { headers },
        context,
      ),
    wsChannel: async () =>
      (await import("./direct/prepared-ws")).createPreparedDirectWSChannelFactory(
        source,
        { ws, headers },
        context,
      ),
  };
}
