/**
 * The arguments and answers of the realtime hooks, by the group and the
 * endpoint they are handed. Not re-exported from an entry.
 */
import type { AnyEndpoint } from "@noverax/courier/define";
import type { UseQueryResult } from "@tanstack/react-query";

import type { OptionsArgs, Res, Sent, Vars } from "../types-helpers";
import type { CourierComputedQueryOptions } from "../types-options";
import type {
  ChannelResult,
  CourierChannelOptions,
  CourierSubscriptionOptions,
  SubscriptionResult,
} from "../types-realtime";

/** What `useSubscription` takes after the stream's name. */
export type SubscriptionArgs<
  TGroup,
  TMethod extends keyof TGroup,
> = TGroup[TMethod] extends AnyEndpoint
  ? OptionsArgs<
      Vars<TGroup[TMethod]>,
      CourierSubscriptionOptions<Res<TGroup[TMethod]>, Vars<TGroup[TMethod]>>
    >
  : never;

/** What `useSubscription` answers for a stream. */
export type SubscriptionOf<
  TGroup,
  TMethod extends keyof TGroup,
> = TGroup[TMethod] extends AnyEndpoint ? SubscriptionResult<Res<TGroup[TMethod]>> : never;

/** What `useChannel` takes after the channel's name. */
export type ChannelArgs<TGroup, TMethod extends keyof TGroup> = TGroup[TMethod] extends AnyEndpoint
  ? OptionsArgs<
      Vars<TGroup[TMethod]>,
      CourierChannelOptions<Res<TGroup[TMethod]>, Vars<TGroup[TMethod]>>
    >
  : never;

/** What `useChannel` answers for a channel: what may be sent on it, and what it says. */
export type ChannelOf<TGroup, TMethod extends keyof TGroup> = TGroup[TMethod] extends AnyEndpoint
  ? ChannelResult<Sent<TGroup[TMethod]>, Res<TGroup[TMethod]>>
  : never;

/** What `useComputedQuery` takes: the query's options, the stream it merges in named among them. */
export type ComputedQueryOptionsOf<
  TGroup,
  TMethod extends keyof TGroup,
  TStream extends keyof TGroup & string,
> = TGroup[TMethod] extends AnyEndpoint
  ? CourierComputedQueryOptions<
      Res<TGroup[TMethod]>,
      Res<TGroup[TStream]>,
      Vars<TGroup[TMethod]>,
      TStream
    >
  : never;

/** What `useComputedQuery` answers: the query, kept up to date by the stream. */
export type ComputedQueryOf<
  TGroup,
  TMethod extends keyof TGroup,
> = TGroup[TMethod] extends AnyEndpoint ? UseQueryResult<Res<TGroup[TMethod]>, Error> : never;
