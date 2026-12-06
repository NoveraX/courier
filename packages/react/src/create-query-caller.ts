import type { CallerDefaults } from "@noverax/courier/client";
import type { DefinedApi } from "@noverax/courier/define";
import { getSourceName } from "@noverax/courier/define";
import {
  createClientRoot,
  createDirectHTTPExecutor,
  directStreamLoads,
  shapeOfSource,
} from "@noverax/courier/internal-client";

import { createGroupHooks } from "./group-hooks";
import { groupNodes } from "./group-nodes";
import type { QueryCallerClient } from "./types";

/**
 * Defaults for direct-mode `createQueryCaller`.
 *
 * Identical to core `CallerDefaults` — no proxy-specific fields (no `proxyPath`,
 * no `credentials`). Direct mode connects straight to the backend defined by
 * `api.options.baseURL`.
 */
export type QueryCallerDefaults = CallerDefaults;

/**
 * Create a direct-mode query client with dot-notation access to react-query hooks per API group.
 *
 * Direct mode connects straight to the backend defined by `api.options.baseURL`
 * — no server-side proxy adapter required. Use for SPAs, React Native, internal
 * tools, or any context where you ship the API definition to the client.
 *
 * For proxy mode (browser → server adapter → backend), use `createProxyQueryCaller(apiRoutes)` instead.
 *
 * @param api - The API definition created with `defineApi()`
 * @param defaults - Caller configuration (timeout, headers, context, error handlers)
 *
 * @example
 * ```ts
 * import { createQueryCaller } from "@noverax/courier-react";
 * import { api } from "@/shared/api";
 *
 * export const q = createQueryCaller(api, { timeout: 10_000 });
 *
 * // In components:
 * const { data } = q.users.useQuery("getAll");
 * const { data } = q.users.useQuery("getById", { variables: { id: 1 } });
 * const mutation = q.users.useMutation("create");
 *
 * // A stream and a channel, through the hooks of `@noverax/courier-react/realtime`:
 * const { data, status } = useSubscription(q.notifications, "feed");
 * const { send, lastMessage } = useChannel(q.chat, "room", { variables: { roomId: "1" } });
 *
 * // SSR prefetch:
 * await q.users.prefetchQuery(queryClient, "getAll");
 * ```
 */
export function createQueryCaller<TApi extends DefinedApi>(
  api: TApi,
  defaults?: QueryCallerDefaults,
): QueryCallerClient<TApi> {
  const sourceName = getSourceName(api) ?? "_";
  const httpExecutor = createDirectHTTPExecutor(api, defaults);
  /* How its streams and channels are loaded: the realtime hooks, imported
     from `@noverax/courier-react/realtime`, open them in a component's
     effect, never while a server renders, and load their client code with
     the first one, what refuses a call and finds its session among it; a
     page that opens none carries neither. */
  const streams = directStreamLoads(api, {
    headers: defaults?.headers,
    ws: defaults?.ws,
    context: defaults?.context,
  });

  const shape = shapeOfSource(api);
  return createClientRoot(
    shape,
    groupNodes((group) => createGroupHooks(sourceName, group, httpExecutor, streams), shape),
  ) as QueryCallerClient<TApi>;
}
