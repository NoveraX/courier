import type { HTTPExecutor, StreamLoads } from "@noverax/courier/internal-client";

import { createGroupCall } from "./group-call";
import { GROUP_LINK } from "./group-link";
import { createMutationHook } from "./mutation-hook";
import { createQueryHooks } from "./query-hooks";
import type { UntypedGroupHooks } from "./untyped-group-hooks";

/**
 * Build the query and mutation hooks of one API group over the caller's
 * transports, and the link its realtime hooks reach it by.
 *
 * @param source - Source name that starts every query key
 * @param groupName - API group the hooks belong to
 * @param httpExecutor - Direct or proxy HTTP executor
 * @param streams - How the caller's streams and channels are loaded
 * @returns The group's hooks, as they run; a query caller types them for its callers
 * @example
 * const users = createGroupHooks("api", "users", httpExecutor, streams);
 */
export function createGroupHooks(
  source: string,
  groupName: string,
  httpExecutor: HTTPExecutor,
  streams: StreamLoads,
): UntypedGroupHooks {
  const call = createGroupCall(groupName, httpExecutor);

  return {
    ...createQueryHooks(source, groupName, call),
    ...createMutationHook(call),
    [GROUP_LINK]: { source, group: groupName, call, streams },
  };
}
