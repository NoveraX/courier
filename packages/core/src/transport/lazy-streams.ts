import { lazyChannel, lazySubscription } from "./lazy-subscription";
import type { SSEFactory, StreamPrepare, WSChannelFactory } from "./types";

/* The subscription and channel a lazy factory hands back, which a relay builds on too. */
export { lazyChannel, lazySubscription };

type Factory<TOpened> = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
) => TOpened;

/**
 * A stream factory whose client code is loaded on the first subscription.
 *
 * The browser's proxy client carried the whole SSE and WebSocket client in
 * every bundle, a third of it for an application that makes no stream call
 * at all. The subscription is handed back at once, as before: it reports
 * `connecting` and takes listeners while the client loads, then hands them
 * to the one that loaded.
 *
 * @param load - Loads the factory; called once, on the first subscription
 * @param prepare - Refuses a call at once, before anything loads, or gives the options it is opened with
 * @returns A factory with the loaded one's behaviour
 * @example
 * ```ts
 * const sse = lazySSEFactory(async () => (await import("./proxy/sse")).createProxySSEFactory("api"));
 * ```
 */
export function lazySSEFactory(
  load: () => Promise<SSEFactory>,
  prepare?: StreamPrepare,
): SSEFactory {
  return lazyFactory(load, lazySubscription, prepare);
}

/**
 * A channel factory whose client code is loaded on the first channel. A
 * message sent while it loads waits, as it waits for a socket to open.
 *
 * @param load - Loads the factory; called once, on the first channel
 * @param prepare - Refuses a call at once, before anything loads, or gives the options it is opened with
 * @returns A factory with the loaded one's behaviour
 * @example
 * ```ts
 * const ws = lazyWSChannelFactory(async () => (await import("./proxy/ws")).createProxyWSChannelFactory("api"));
 * ```
 */
export function lazyWSChannelFactory(
  load: () => Promise<WSChannelFactory>,
  prepare?: StreamPrepare,
): WSChannelFactory {
  return lazyFactory(load, lazyChannel, prepare);
}

/* The factory loaded once, on the first call; what it opens is handed back
   at once as `lazy` makes it. */
function lazyFactory<TOpened>(
  load: () => Promise<Factory<TOpened>>,
  lazy: (
    loading: Promise<Factory<TOpened>>,
    open: (create: Factory<TOpened>) => TOpened,
  ) => TOpened,
  prepare?: StreamPrepare,
): Factory<TOpened> {
  let loading: Promise<Factory<TOpened>> | undefined;
  return (group, method, variables, options) => {
    const opening = prepare ? prepare(group, method, variables, options) : options;
    loading ??= load();
    return lazy(loading, (create) => create(group, method, variables, opening));
  };
}
