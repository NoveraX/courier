import type { ProxySSEDefaults } from "./proxy/sse";
import type { ProxyWSDefaults } from "./proxy/ws";
import type { StreamLoads } from "./types";

/**
 * How a proxy client's page loads its streams and channels: each kind's
 * client with the first one of its kind. The client refuses what a call
 * cannot be opened with — a proxy path that cannot be resolved, variables
 * that cannot be sent, a transport of the call's own — as it opens it.
 *
 * @param source - The source's name, as the server's adapters serve it
 * @param defaults - What the SSE factory and the WS channel factory are made with
 * @returns How each kind is loaded
 * @example
 * ```ts
 * const sse = lazySSEFactory(proxyStreamLoads("api", { sse: {}, ws: { proxyPath } }).sse);
 * ```
 */
export function proxyStreamLoads(
  source: string,
  defaults: { sse: ProxySSEDefaults; ws: ProxyWSDefaults },
): StreamLoads {
  return {
    sse: async () => (await import("./proxy/sse")).createProxySSEFactory(source, defaults.sse),
    wsChannel: async () =>
      (await import("./proxy/ws")).createProxyWSChannelFactory(source, defaults.ws),
  };
}
