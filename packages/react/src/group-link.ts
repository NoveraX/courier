import type { StreamLoads } from "@noverax/courier/internal-client";

import type { GroupCall } from "./group-call";

/**
 * The key a group node keeps its link under: what the realtime hooks reach
 * the group by. A page imports those hooks from
 * `@noverax/courier-react/realtime` alone, so one that opens no stream
 * carries none of their code.
 */
export const GROUP_LINK: unique symbol = Symbol("courier.group");

/** What the realtime hooks reach a group by. */
export interface GroupLink {
  /** The source's name, which starts every query key */
  readonly source: string;
  /** The group's path */
  readonly group: string;
  /** The group's HTTP calls, which a computed query fetches its answer by */
  readonly call: GroupCall;
  /** How its caller's streams and channels are loaded, with the first one: one set for all of its groups */
  readonly streams: StreamLoads;
}
