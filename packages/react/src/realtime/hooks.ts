import type { UseQueryResult } from "@tanstack/react-query";

import type { GroupNodeOf } from "../group-type";
import { type UseChannelOptions, useChannel as useChannelOf } from "../hooks/use-channel";
import {
  type UseComputedQueryOptions,
  useComputedQuery as useComputedQueryOf,
} from "../hooks/use-computed-query";
import {
  type UseSubscriptionOptions,
  useSubscription as useSubscriptionOf,
} from "../hooks/use-subscription";
import { buildQueryKey } from "../query-key";
import type { MethodsOfKind } from "../types-helpers";
import type { ChannelResult, SubscriptionResult } from "../types-realtime";
import type {
  ChannelArgs,
  ChannelOf,
  ComputedQueryOf,
  ComputedQueryOptionsOf,
  SubscriptionArgs,
  SubscriptionOf,
} from "./hook-types";
import { streamsOf } from "./streams-of";

/**
 * Follow one of a group's streams for as long as the component is mounted.
 * Each event is `data`, the latest kept in `events`; its status and its
 * error say where it stands, and `reconnect` opens it again.
 *
 * @param group - A group of a query caller: `q.prices`
 * @param method - The stream's name
 * @param args - Its options: its variables, whether it is open, and what to call as it speaks
 * @returns Its latest event, the events it keeps, its status, its error, and `reconnect`
 * @throws ConfigurationError `GROUP_INVALID` when handed anything but a group of a query caller
 * @example
 * ```tsx
 * const { data, status } = useSubscription(q.prices, "ticks", { variables: { symbol } });
 * ```
 */
export function useSubscription<TGroup, TMethod extends MethodsOfKind<TGroup, "stream">>(
  group: GroupNodeOf<TGroup>,
  method: TMethod,
  ...args: SubscriptionArgs<TGroup, TMethod>
): SubscriptionOf<TGroup, TMethod>;
export function useSubscription(
  group: object,
  method: string,
  options?: UseSubscriptionOptions<unknown>,
): SubscriptionResult<unknown> {
  const { subscribe, group: path } = streamsOf(group);
  return useSubscriptionOf(subscribe, path, method, options);
}

/**
 * Join one of a group's channels for as long as the component is mounted:
 * `lastMessage` is what the server last said on it, and `send` speaks on it;
 * what is sent before it opens waits until it does.
 *
 * @param group - A group of a query caller: `q.chat`
 * @param method - The channel's name
 * @param args - Its options: its variables, whether it is open, and what to call as it speaks
 * @returns What it last said, `send`, its status, its error, `close` and `reconnect`
 * @throws ConfigurationError `GROUP_INVALID` when handed anything but a group of a query caller
 * @example
 * ```tsx
 * const { lastMessage, send } = useChannel(q.chat, "room", { variables: { room } });
 * ```
 */
export function useChannel<TGroup, TMethod extends MethodsOfKind<TGroup, "channel">>(
  group: GroupNodeOf<TGroup>,
  method: TMethod,
  ...args: ChannelArgs<TGroup, TMethod>
): ChannelOf<TGroup, TMethod>;
export function useChannel(
  group: object,
  method: string,
  options?: UseChannelOptions<unknown>,
): ChannelResult<unknown, unknown> {
  const { channel, group: path } = streamsOf(group);
  return useChannelOf(channel, path, method, options);
}

/**
 * Fetch one of a group's queries and merge a stream of the same group into
 * its cached answer, each event through `mapper`. Events that come while the
 * query is fetched wait for its answer and are merged into it; a stream that
 * reconnects without resuming fetches the query again.
 *
 * @param group - A group of a query caller: `q.orders`
 * @param method - The query's name
 * @param options - The query's options, the stream's name as `subscriptionMethod`, and `mapper`
 * @returns The query, kept up to date by the stream
 * @throws ConfigurationError `GROUP_INVALID` when handed anything but a group of a query caller
 * @example
 * ```tsx
 * const { data: orders } = useComputedQuery(q.orders, "list", {
 *   subscriptionMethod: "changes",
 *   mapper: (orders, { data: order }) => [...(orders ?? []).filter(({ id }) => id !== order.id), order],
 * });
 * ```
 */
export function useComputedQuery<
  TGroup,
  TMethod extends MethodsOfKind<TGroup, "query">,
  TStream extends MethodsOfKind<TGroup, "stream">,
>(
  group: GroupNodeOf<TGroup>,
  method: TMethod,
  options: ComputedQueryOptionsOf<TGroup, TMethod, TStream>,
): ComputedQueryOf<TGroup, TMethod>;
export function useComputedQuery(
  group: object,
  method: string,
  options: UseComputedQueryOptions<unknown, unknown>,
): UseQueryResult<unknown, Error> {
  const { source, group: path, call, subscribe } = streamsOf(group);
  return useComputedQueryOf(
    (variables, signal) => call.fetch(method, variables, options.requestOptions, signal),
    subscribe,
    buildQueryKey(source, path, method, options.variables),
    path,
    options,
  );
}
