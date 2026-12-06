import { assertNoProxyTransport } from "../proxy-caller/assert-no-transport";
import { resolveProxyPath } from "../proxy-caller/resolve-path";
import { buildProxySSEUrl } from "../realtime/sse-address";
import type { StreamingFactories } from "./compose-backend";
import { lazySSEFactory, lazyWSChannelFactory } from "./lazy-streams";
import type { ProxySSEDefaults } from "./proxy/sse";
import type { ProxyWSDefaults } from "./proxy/ws";
import type { StreamPrepare } from "./types";

/**
 * The stream and channel factories of a proxy client. Their client code is
 * loaded on the first stream or channel, so an application that opens none
 * does not carry it; a proxy path that cannot be resolved, variables that
 * cannot be sent, or a transport the server's own decides, still refuse the
 * call where it is made.
 *
 * @param source - The source's name, as the server's adapters serve it
 * @param defaults - What the SSE factory and the WS factories are made with
 * @returns The SSE, WS channel and WS push factories
 * @example
 * ```ts
 * const streaming = proxyStreamingFactories("api", { sse: { proxyPath }, ws: { proxyPath } });
 * const feed = streaming.sse("chat", "feed", { room: "lobby" }, {});
 * ```
 */
export function proxyStreamingFactories(
  source: string,
  defaults: { sse: ProxySSEDefaults; ws: ProxyWSDefaults },
): Required<StreamingFactories> {
  const { sse, ws } = defaults;
  const stream: StreamPrepare = (group, method, variables, options) => {
    assertNoProxyTransport(options);
    buildProxySSEUrl(
      resolveProxyPath("sse", sse.proxyPath, sse.origin),
      source,
      group,
      method,
      variables,
    );
    return options;
  };
  const channel: StreamPrepare = (_group, _method, _variables, options) => {
    assertNoProxyTransport(options);
    resolveProxyPath("ws", ws.proxyPath, ws.origin);
    return options;
  };
  return {
    sse: lazySSEFactory(
      async () => (await import("./proxy/sse")).createProxySSEFactory(source, sse),
      stream,
    ),
    wsChannel: lazyWSChannelFactory(
      async () => (await import("./proxy/ws")).createProxyWSChannelFactory(source, ws),
      channel,
    ),
    wsPush: lazySSEFactory(
      async () => (await import("./proxy/ws")).createProxyWSPushFactory(source, ws),
      channel,
    ),
  };
}
