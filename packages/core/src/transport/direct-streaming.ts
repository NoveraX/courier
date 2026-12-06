import type { AnyDefinedApi } from "../define";
import type { RequestContext } from "../http-client/types";
import type { CallerWSOptions } from "../realtime/ws/ws-types";
import { ownFields } from "../utils/own";
import type { StreamingFactories } from "./compose-backend";
import { directStreamPrepares } from "./direct/stream-prepares";
import { lazySSEFactory, lazyWSChannelFactory } from "./lazy-streams";

/**
 * The stream and channel factories of a direct client. Their client code is
 * loaded on the first stream or channel, so an application that opens none
 * does not carry it; what refuses a call — an endpoint this process serves,
 * variables its path cannot be filled from, a transport of its own that
 * cannot send — still does so where it is made, and the user's session is
 * found for it there: on a server, the request being served is known only
 * until the call first waits.
 *
 * @param source - The API the client calls
 * @param defaults - The headers every stream sends, how channels' sockets behave, and the
 *   caller's context, which names the request whose session they carry
 * @returns The SSE, WS channel and WS push factories
 * @example
 * ```ts
 * const streaming = directStreamingFactories(api, { headers: { authorization } });
 * const feed = streaming.sse("chat", "feed", { room: "lobby" }, {});
 * ```
 */
export function directStreamingFactories(
  source: AnyDefinedApi,
  defaults: {
    headers?: Record<string, string> | undefined;
    ws?: CallerWSOptions | undefined;
    context?: RequestContext | undefined;
  },
): Required<StreamingFactories> {
  const { headers, ws, context } = ownFields(defaults);
  const { stream, channel } = directStreamPrepares(source, context);
  const sockets = { ws, headers };
  return {
    sse: lazySSEFactory(
      async () => (await import("./direct/sse")).createDirectSSEFactory(source, { headers }),
      stream,
    ),
    wsChannel: lazyWSChannelFactory(
      async () => (await import("./direct/ws")).createDirectWSChannelFactory(source, sockets),
      channel,
    ),
    wsPush: lazySSEFactory(
      async () => (await import("./direct/ws")).createDirectWSPushFactory(source, sockets),
      channel,
    ),
  };
}
