import type { SSEEvent, Subscription } from "@noverax/courier/realtime";

import type { CourierSubscriptionOptions, SubscriptionResult } from "../types-realtime";
import type { LiveState, LiveTell } from "./live-types";
import { readStream, toError } from "./read-stream";
import { useLive } from "./use-live";

/** A group hook's options, as `useSubscription` takes them untyped. */
export type UseSubscriptionOptions<TData> = CourierSubscriptionOptions<TData, unknown>;

/** How many of a stream's latest events are kept when nothing else is said. */
const DEFAULT_MAX_EVENTS = 100;

/** Opens a group's stream, as its caller's SSE factory does */
export type SubscribeFn = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
) => Subscription<unknown>;

/** What one stream has delivered. */
interface StreamState<TData> extends LiveState<Error> {
  readonly data: TData | undefined;
  readonly events: SSEEvent<TData>[];
}

/**
 * Subscribe to a server-sent event stream with automatic lifecycle management.
 *
 * A change of method or variables opens another stream, and the result starts
 * over with it — no events, the optimistic data, no error, and `connecting` —
 * in the same render that asks for it, so nothing of the previous stream is
 * ever shown as the new one's. `events` keeps the latest `maxEvents`, 100 by
 * default: kept whole, a long-lived stream grew the list, and the copying of
 * it, without end. A stream that cannot be opened at all, such as one whose
 * proxy path is misconfigured, reports that through `error` and `onError`.
 * `reconnect` opens the stream's connection again at once — or the stream,
 * once its server ended it — and clears `error`.
 *
 * @param subscribe - Factory that creates a Subscription (injected by createGroupHooks)
 * @param group - API group name
 * @param method - Endpoint method name
 * @param options - Subscription configuration
 * @returns Reactive subscription state
 * @example
 * const { data, events, status } = useSubscription(subscribeFn, "live", "ticks", {
 *   variables: { n: 3 },
 * });
 */
export function useSubscription<TData>(
  subscribe: SubscribeFn,
  group: string,
  method: string,
  options?: UseSubscriptionOptions<TData>,
): SubscriptionResult<TData> {
  const optimisticData = options?.optimisticData;
  const { state, status, close, reconnect } = useLive(
    subscribe,
    group,
    method,
    options,
    (base): StreamState<TData> => ({ ...base, data: optimisticData, events: [] }),
    readEvents<TData>,
    toError,
  );
  const events = latestOf(state.events, maxEventsOf(options));
  return { data: state.data, events, status, error: state.error, close, reconnect };
}

/* Each event the stream's latest data, kept among its latest events, and handed to `onData`. */
function readEvents<TData>(
  stream: Subscription<unknown>,
  tell: LiveTell<StreamState<TData>, Error, UseSubscriptionOptions<TData>>,
): () => void {
  return readStream<TData, StreamState<TData>, UseSubscriptionOptions<TData>>(
    stream,
    tell,
    (event) => {
      /* Read here, not in the update, which React runs as it renders. */
      const max = maxEventsOf(tell.options());
      tell.update((prev) => ({
        ...prev,
        data: event.data,
        events: latestOf([...prev.events, event], max),
        error: undefined,
      }));
      tell.options()?.onData?.(event);
    },
  );
}

function maxEventsOf(options: { readonly maxEvents?: number | undefined } | undefined): number {
  return options?.maxEvents ?? DEFAULT_MAX_EVENTS;
}

/* The latest `max` of a stream's events: the same list when it holds no more. */
function latestOf<TData>(events: SSEEvent<TData>[], max: number): SSEEvent<TData>[] {
  if (events.length <= max) return events;
  return max > 0 ? events.slice(events.length - max) : [];
}
