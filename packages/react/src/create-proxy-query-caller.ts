import type { ProxyCallerOptions } from "@noverax/courier/client";
import type { CourierRoutes, DefinedApi, RoutedApi, RouteShape } from "@noverax/courier/define";
import {
  assertRoutes,
  createClientRoot,
  createProxyHTTPExecutor,
  proxyDefaultsOf,
  proxyStreamLoads,
  shapeOfRoutes,
} from "@noverax/courier/internal-client";

import { createGroupHooks } from "./group-hooks";
import { groupNodes } from "./group-nodes";
import type { QueryCallerClient } from "./types";

/**
 * Create a page's React Query client of an API, which calls it through the
 * app's proxy routes: the routes module Courier writes from the endpoints
 * marked `.expose()` names which endpoints the page may call and how it
 * reaches each, and is typed from the API it was written from, so the hooks
 * offer those endpoints alone and the API's definition never enters the
 * bundle. For an app whose browser calls the API itself, without a proxy,
 * use `createQueryCaller(api)`.
 *
 * @param routes - The routes of the API, as the routes module exports them
 * @param options - Where the proxy is, how long to wait, the credentials and headers to send
 * @returns A client with each group's hooks under its name
 * @throws ConfigurationError `ROUTES_INVALID` when handed anything but the
 *   routes of one API
 * @example
 * ```ts
 * import { apiRoutes } from "./courier.routes";
 *
 * const q = createProxyQueryCaller(apiRoutes);
 *
 * // In components:
 * const { data } = q.users.useQuery("getAll");
 * const { data: user } = q.users.useQuery("getById", { variables: { id: 1 } });
 * const create = q.users.useMutation("create");
 *
 * // A group's hooks taken apart, and a stream's events through
 * // `useSubscription` from `@noverax/courier-react/realtime`:
 * const { useQuery } = q.users;
 * const { data: event, status } = useSubscription(q.notifications, "feed");
 *
 * // A server render's prefetch:
 * await q.users.prefetchQuery(queryClient, "getAll");
 * ```
 */
export function createProxyQueryCaller<
  TApi extends DefinedApi,
  TEndpoints extends Readonly<Record<string, RouteShape | undefined>>,
>(
  routes: CourierRoutes<TApi, TEndpoints>,
  options?: ProxyCallerOptions,
): QueryCallerClient<RoutedApi<TApi, TEndpoints>>;

export function createProxyQueryCaller(
  routes: CourierRoutes,
  options: ProxyCallerOptions = {},
): unknown {
  assertRoutes(routes, "createProxyQueryCaller");
  const { source } = routes;
  const httpExecutor = createProxyHTTPExecutor(source, proxyDefaultsOf(routes, options));
  /* How its streams and channels are loaded: the realtime hooks, imported
     from `@noverax/courier-react/realtime`, open them, and load their client
     code with the first one; a page that opens none carries neither. A
     missing `proxyPath.ws` is reported on the first `useChannel`. A socket
     carries the client's headers in its first frame, which the proxy reads
     as its handshake's: a browser WebSocket cannot send headers on its
     upgrade. */
  const streams = proxyStreamLoads(source, {
    sse: {
      proxyPath: options.proxyPath,
      headers: options.headers,
      credentials: options.credentials,
    },
    ws: { proxyPath: options.proxyPath, ws: options.ws, headers: options.headers },
  });

  /* A group named like a hook the runtime reads, such as `then`, is reached
     as the routes name it. */
  const shape = shapeOfRoutes(routes);
  return createClientRoot(
    shape,
    groupNodes((group) => createGroupHooks(source, group, httpExecutor, streams), shape),
  );
}
