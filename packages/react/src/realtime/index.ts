/**
 * `@noverax/courier-react/realtime` — the hooks that open a group's streams
 * and channels, and the one that follows a connection's status.
 *
 * They take a group of a query caller — `useSubscription(q.prices, "ticks")`
 * — and have an entry of their own: the query caller and its query and
 * mutation hooks carry none of their code, so a page that opens no stream
 * carries none of it, nor the code that opens streams.
 */

export type {
  ConnectionStatusResult,
  ConnectionStatusSource,
  StatusEventSource,
} from "../hooks/use-connection-status";
export { useConnectionStatus } from "../hooks/use-connection-status";
export type { CourierComputedQueryOptions } from "../types-options";
export type {
  ChannelError,
  ChannelResult,
  CourierChannelOptions,
  CourierSubscriptionOptions,
  SubscriptionResult,
} from "../types-realtime";
export { useChannel, useComputedQuery, useSubscription } from "./hooks";
