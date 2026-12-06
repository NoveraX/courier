import type { OpenInfo, SSEEvent, Subscription } from "@noverax/courier/realtime";
import type { QueryKey, UseQueryResult } from "@tanstack/react-query";
import { hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
/* A namespace import, not named hooks: the package entry is reachable from
   Server Components, and Next.js refuses to build a server module that names
   a client-only hook such as useState among its imports. */
import * as React from "react";

import { retryUnlessCancelled } from "../retry-unless-cancelled";
import type { CourierComputedQueryOptions } from "../types-options";
import type { LiveOptions, LiveState, LiveTell } from "./live-types";
import { readStream, toError } from "./read-stream";
import { useLatest } from "./use-latest";
import { useLive } from "./use-live";
import type { SubscribeFn } from "./use-subscription";

/** A group hook's options, as `useComputedQuery` takes them untyped. */
export type UseComputedQueryOptions<TQueryData, TStreamData> = CourierComputedQueryOptions<
  TQueryData,
  TStreamData,
  unknown
>;

/** Stream events held until the query they merge into has data. */
interface HeldEvents<TStreamData> {
  queryHash: string;
  events: SSEEvent<TStreamData>[];
}

/** The stream's options, as the query hands them on: each event goes into the query. */
interface StreamOptions<TStreamData> extends LiveOptions<Error> {
  readonly onData: (event: SSEEvent<TStreamData>) => void;
}

/**
 * Combines a standard HTTP query with an SSE subscription that auto-updates
 * the query cache on each event via the provided mapper function.
 *
 * The stream opens together with the query, so its first events can come
 * before the query's first answer. Those are held and merged, in order, into
 * that answer before it is cached: merged into nothing, they would have made
 * the query succeed with the stream's events alone, and then been overwritten.
 * So are those that come while the query is fetched again: merged into what
 * the cache holds, they would be replaced by the answer. An event that comes
 * while the query is fetched may be in its answer already, so the mapper
 * should replace what an event names rather than add it again.
 *
 * A stream that reconnects without resuming may have missed events, which
 * the server cannot vouch for: the query is fetched again — unless
 * `refetchOnStreamReconnect` is false — and what the stream sent before is
 * in that answer, so it is not merged into it. An answer asked for before
 * the stream reconnected is asked for again. A stream that fails, is refused
 * or cannot be opened leaves the query as it is, and says so through
 * `onStreamError`.
 *
 * @param queryFn - Executes the HTTP endpoint; aborts when the signal does
 * @param subscribeFn - Factory that creates a Subscription
 * @param queryKey - Cache key for react-query
 * @param groupName - API group name
 * @param options - Query + subscription + mapper configuration
 * @returns Standard UseQueryResult with live-updating data
 *
 * @example
 * useComputedQuery(getAll, subscribeFn, ["api", "users", "getAll"], "users", {
 *   subscriptionMethod: "stream",
 *   mapper: (users, { data: user }) => [...(users ?? []).filter(({ id }) => id !== user.id), user],
 * })
 */
export function useComputedQuery<TQueryData, TStreamData>(
  queryFn: (variables: unknown, signal: AbortSignal) => Promise<TQueryData>,
  subscribeFn: SubscribeFn,
  queryKey: QueryKey,
  groupName: string,
  options: UseComputedQueryOptions<TQueryData, TStreamData>,
): UseQueryResult<TQueryData, Error> {
  const { variables, enabled = true, staleTime, refetchOnStreamReconnect = true } = options;
  const queryClient = useQueryClient();
  const queryHash = hashKey(queryKey);
  const held = React.useRef<HeldEvents<TStreamData> | null>(null);
  /* The events held for this query's key: those held for another are dropped,
     here rather than as it renders, which React may throw away. */
  const heldHere = () => {
    if (held.current?.queryHash !== queryHash) held.current = { queryHash, events: [] };
    return held.current;
  };

  const mapperRef = useLatest(options.mapper);
  /* How many times the stream reconnected without resuming: an answer asked
     for before the last of them may lack what the stream missed. */
  const reconnects = React.useRef(0);
  /** The events held for this query's key, handed over once: none is left held. */
  const take = () => heldHere().events.splice(0);
  /** `data` with each event merged into it, in order. */
  const mergeInto = <TData extends TQueryData | undefined>(
    data: TData,
    events: SSEEvent<TStreamData>[],
  ) => events.reduce<TData | TQueryData>((merged, event) => mapperRef.current(merged, event), data);

  const queryResult = useQuery<TQueryData, Error>({
    queryKey,
    queryFn: async ({ signal }) => {
      let asked: number;
      let answer: TQueryData;
      do {
        asked = reconnects.current;
        answer = await queryFn(variables, signal);
        /* Cancelled meanwhile, its answer reaches no one: the events wait for the fetch that follows. */
        if (signal.aborted) return answer;
      } while (asked !== reconnects.current);
      return mergeInto(answer, take());
    },
    enabled,
    ...(staleTime !== undefined && { staleTime }),
    retry: retryUnlessCancelled(queryClient, queryKey, undefined, options.requestOptions?.signal),
  });

  /* What is held goes into the query once it has an answer and is not being
     fetched: before its first answer, and while it is fetched, it waits to be
     merged into the answer. An event held while the query was fetched but
     merged into no answer — it came after the answer did but before it was
     cached, or the fetch failed or was cancelled — goes in once the fetch is
     over, as the component renders it. */
  const settle = () => {
    if (heldHere().events.length === 0) return;
    const state = queryClient.getQueryState(queryKey);
    if (state?.data === undefined || state.fetchStatus === "fetching") return;
    const events = take();
    queryClient.setQueryData<TQueryData>(queryKey, (current) => mergeInto(current, events));
  };

  /* Every event goes into the query: none is kept beside it, so each renders the component once. */
  useLive(
    subscribeFn,
    groupName,
    options.subscriptionMethod,
    {
      variables: options.subscriptionVariables ?? variables,
      enabled,
      onError: options.onStreamError,
      onStatusChange: options.onStreamStatusChange,
      onOpen: ({ first, resumed }: OpenInfo) => {
        if (first || resumed || !refetchOnStreamReconnect) return;
        reconnects.current += 1;
        void queryClient.invalidateQueries({ queryKey, exact: true });
        /* Fetched now, the answer holds what the stream sent before: merged into it, that would count twice. */
        if (queryClient.getQueryState(queryKey)?.fetchStatus !== "idle") take();
      },
      onData: (event: SSEEvent<TStreamData>) => {
        heldHere().events.push(event);
        settle();
      },
    },
    emptyStream,
    passEvents<TStreamData>,
    toError,
  );

  React.useEffect(settle);

  return queryResult;
}

/* The stream's events are the query's: the hook holds nothing of it but what every hook does. */
function emptyStream(base: LiveState<Error>): LiveState<Error> {
  return base;
}

/* Each event handed to the query's own `onData`, and nothing else held of it. */
function passEvents<TStreamData>(
  stream: Subscription<unknown>,
  tell: LiveTell<LiveState<Error>, Error, StreamOptions<TStreamData>>,
): () => void {
  return readStream<TStreamData, LiveState<Error>, StreamOptions<TStreamData>>(
    stream,
    tell,
    (event) => tell.options()?.onData(event),
  );
}
