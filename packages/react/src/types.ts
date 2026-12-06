/**
 * Public type entry point for Courier react-query integration.
 *
 * Defines `QueryGroupClient` (the dot-notation hook surface exposed per
 * API group) and `QueryCallerClient` (the top-level client keyed by group
 * name), and re-exports the option types of its hooks from sibling modules.
 */

import type { AnyEndpoint, DefinedApi, GroupsAt } from "@noverax/courier/define";
import type {
  InfiniteData,
  QueryClient,
  UseInfiniteQueryResult,
  UseMutationResult,
  UseQueryResult,
  UseSuspenseQueryResult,
} from "@tanstack/react-query";

import type { GroupNodeOf } from "./group-type";
import type { MethodsOfKind, MutationVariables, NoArguments, Res, Vars } from "./types-helpers";
import type {
  CourierInfiniteQueryOptions,
  CourierMutationOptions,
  CourierPrefetchOptions,
  CourierQueryOptions,
  CourierSuspenseQueryOptions,
} from "./types-options";

export type {
  GroupMethodKeys,
  MethodsOfKind,
  MutationVariables,
  WithVariables,
} from "./types-helpers";
export type {
  CourierInfiniteQueryOptions,
  CourierMutationOptions,
  CourierPrefetchOptions,
  CourierQueryOptions,
  CourierSuspenseQueryOptions,
} from "./types-options";

/**
 * Hooks and utilities exposed per API group.
 *
 * A query's or a mutation's error is typed `Error`, as TanStack Query types
 * it: an `HTTPError` for an error answer, a `NetworkError` for a call that
 * got none, a `TimeoutError` for one whose time ran out, a
 * `ValidationError` for variables or an answer that fail their schema, a
 * `ConfigurationError` for a client set up wrongly, the reason a call was
 * cancelled with through the caller's own signal, or what a `select` threw.
 * `isHTTPError`, `isNetworkError`, `isTimeoutError`, `isValidationError` and
 * `isConfigurationError` from `@noverax/courier` narrow it.
 *
 * Its streams and channels are opened by the hooks of
 * `@noverax/courier-react/realtime`, which take the group:
 * `useSubscription(q.prices, "ticks")`.
 */
export type QueryGroupClient<TGroup> = GroupNodeOf<TGroup> & {
  useQuery: <TMethod extends MethodsOfKind<TGroup, "query">, TData = Res<TGroup[TMethod]>>(
    method: TMethod,
    ...args: TGroup[TMethod] extends AnyEndpoint
      ? [Vars<TGroup[TMethod]>] extends [undefined | NoArguments]
        ? [options?: CourierQueryOptions<Res<TGroup[TMethod]>, Vars<TGroup[TMethod]>, TData>]
        : {} extends Vars<TGroup[TMethod]>
          ? [options?: CourierQueryOptions<Res<TGroup[TMethod]>, Vars<TGroup[TMethod]>, TData>]
          : [options: CourierQueryOptions<Res<TGroup[TMethod]>, Vars<TGroup[TMethod]>, TData>]
      : never
  ) => TGroup[TMethod] extends AnyEndpoint ? UseQueryResult<TData, Error> : never;

  useSuspenseQuery: <TMethod extends MethodsOfKind<TGroup, "query">, TData = Res<TGroup[TMethod]>>(
    method: TMethod,
    ...args: TGroup[TMethod] extends AnyEndpoint
      ? [Vars<TGroup[TMethod]>] extends [undefined | NoArguments]
        ? [
            options?: CourierSuspenseQueryOptions<
              Res<TGroup[TMethod]>,
              Vars<TGroup[TMethod]>,
              TData
            >,
          ]
        : {} extends Vars<TGroup[TMethod]>
          ? [
              options?: CourierSuspenseQueryOptions<
                Res<TGroup[TMethod]>,
                Vars<TGroup[TMethod]>,
                TData
              >,
            ]
          : [
              options: CourierSuspenseQueryOptions<
                Res<TGroup[TMethod]>,
                Vars<TGroup[TMethod]>,
                TData
              >,
            ]
      : never
  ) => TGroup[TMethod] extends AnyEndpoint ? UseSuspenseQueryResult<TData, Error> : never;

  useInfiniteQuery: <TMethod extends MethodsOfKind<TGroup, "query">, TPageParam>(
    method: TMethod,
    options: TGroup[TMethod] extends AnyEndpoint
      ? CourierInfiniteQueryOptions<Res<TGroup[TMethod]>, Vars<TGroup[TMethod]>, TPageParam>
      : never,
  ) => TGroup[TMethod] extends AnyEndpoint
    ? UseInfiniteQueryResult<InfiniteData<Res<TGroup[TMethod]>, TPageParam>, Error>
    : never;

  /* The options are not wrapped in a conditional type: behind one, the
     result of an `onMutate` that reads its variables was not inferred. */
  useMutation: <TMethod extends MethodsOfKind<TGroup, "mutation">, TOnMutateResult = unknown>(
    method: TMethod,
    options?: CourierMutationOptions<Res<TGroup[TMethod]>, Vars<TGroup[TMethod]>, TOnMutateResult>,
  ) => TGroup[TMethod] extends AnyEndpoint
    ? UseMutationResult<
        Res<TGroup[TMethod]>,
        Error,
        MutationVariables<Vars<TGroup[TMethod]>>,
        TOnMutateResult
      >
    : never;

  prefetchQuery: <TMethod extends MethodsOfKind<TGroup, "query">>(
    queryClient: QueryClient,
    method: TMethod,
    ...args: TGroup[TMethod] extends AnyEndpoint
      ? [Vars<TGroup[TMethod]>] extends [undefined | NoArguments]
        ? [options?: CourierPrefetchOptions<Vars<TGroup[TMethod]>>]
        : {} extends Vars<TGroup[TMethod]>
          ? [options?: CourierPrefetchOptions<Vars<TGroup[TMethod]>>]
          : [options: CourierPrefetchOptions<Vars<TGroup[TMethod]>>]
      : never
  ) => Promise<void>;
};

/**
 * A group's hooks, and the groups inside it with hooks of their own —
 * `q.billing.invoices.useQuery("list")`. A hook's name is the hook's: a
 * group inside named like one is reached through a client of the source.
 */
export type QueryGroupNode<TGroup> = QueryGroupClient<TGroup> & {
  [TKey in Exclude<keyof GroupsAt<TGroup>, keyof QueryGroupClient<TGroup>>]: QueryGroupNode<
    GroupsAt<TGroup>[TKey]
  >;
};

/** Top-level query client with group-based dot-notation access, groups inside groups included */
export type QueryCallerClient<TApi extends DefinedApi> = {
  [TKey in keyof TApi["options"]["groups"]]: QueryGroupNode<TApi["options"]["groups"][TKey]>;
};
