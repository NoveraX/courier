import type { ConnectionStatus, Subscription } from "@noverax/courier/realtime";
/* A namespace import, not named hooks: the package entry is reachable from
   Server Components, and Next.js refuses to build a server module that names
   a client-only hook such as useState among its imports. */
import * as React from "react";

import type { Live, LiveOptions, LiveReader, LiveState, LiveTell } from "./live-types";
import { streamKeyOf } from "./stream-key";
import { useLatest } from "./use-latest";

/**
 * The life every realtime hook gives the stream or channel it opens — a
 * channel being a stream that is sent on as well.
 *
 * Its key names it: another group, method or variables open another, and
 * what the hook holds starts over, `connecting`, in the render that asks for
 * it, so nothing of the one before — its status least of all — is ever shown
 * as the new one's. A disabled one reads `disconnected`. It opens a
 * microtask after its effect runs: React's StrictMode mounts, cleans up and
 * mounts again at once, and opens one, not two. One that cannot be opened at
 * all is reported as the error, and reads `disconnected`. Connected again,
 * it clears the error. Its handlers are those the component last rendered,
 * read as it speaks: a new one applies without opening it again.
 *
 * @param open - Opens it: the caller's stream or channel factory, with no options of the call's own
 * @param group - API group name
 * @param method - Endpoint method name
 * @param options - The hook's options: `variables` and `enabled` name what it opens
 * @param empty - What the hook holds of one before it says anything, from what every hook holds
 * @param read - Reads it as it opens; one function for every render
 * @param failure - What kept it from opening, as the hook reports it
 * @returns What the hook holds, its status, and what it opened
 * @example
 * ```ts
 * const { state, status } = useLive(subscribe, "live", "ticks", options, emptyStream, readEvents, toError);
 * ```
 */
export function useLive<
  TLive extends Subscription<unknown>,
  TState extends LiveState<TError>,
  TError extends Error,
  TOptions extends LiveOptions<TError>,
>(
  open: (
    group: string,
    method: string,
    variables: unknown,
    options: Record<string, unknown>,
  ) => TLive,
  group: string,
  method: string,
  options: TOptions | undefined,
  empty: (base: LiveState<TError>) => TState,
  read: LiveReader<TLive, TState, TError, TOptions>,
  failure: (error: unknown) => TError,
): Live<TLive, TState> {
  const enabled = options?.enabled ?? true;
  const { key, variablesKey } = streamKeyOf(group, method, options?.variables);
  const fresh = (): TState => empty({ key, status: "connecting", error: undefined });
  const [kept, keep] = React.useState(fresh);
  const state = kept.key === key ? kept : fresh();
  if (state !== kept) keep(state);
  const latest = useLatest(options);
  const held = React.useRef<TLive | null>(null);
  const waiting = React.useRef<unknown[] | null>(null);
  /** Reads it anew: a loop over it ends with each of its lives. */
  const again = React.useRef<(() => void) | undefined>(undefined);

  const close = React.useCallback(() => {
    waiting.current = null;
    held.current?.close();
    held.current = null;
    again.current = undefined;
  }, []);

  const reconnect = React.useCallback(() => {
    const live = held.current;
    if (!live) return;
    /* One its server ended opens again, and a loop over it is read again: it was over. */
    const ended = live.status === "disconnected";
    keep((prev) => (prev.error === undefined ? prev : { ...prev, error: undefined }));
    live.reconnect();
    if (ended) again.current?.();
  }, []);

  React.useEffect(() => {
    if (!enabled) return;
    const variables = variablesKey ? (JSON.parse(variablesKey) as unknown) : undefined;
    const room: unknown[] = [];
    waiting.current = room;
    let holds = true;
    let live: TLive | null = null;
    const stops: (() => void)[] = [];

    const update = (change: (prev: TState) => TState) => {
      if (holds) keep((prev) => (prev.key === key ? change(prev) : prev));
    };
    const fail = (error: TError) => {
      if (!holds) return;
      update((prev) => ({ ...prev, error }));
      latest.current?.onError?.(error);
    };
    const report = (status: ConnectionStatus) => {
      update((prev) => ({
        ...prev,
        status,
        error: status === "connected" ? undefined : prev.error,
      }));
      latest.current?.onStatusChange?.(status);
    };

    queueMicrotask(() => {
      if (!holds) return;
      let opened: TLive;
      try {
        opened = open(group, method, variables, {});
      } catch (error) {
        waiting.current = null;
        fail(failure(error));
        report("disconnected");
        return;
      }
      live = opened;
      held.current = opened;
      waiting.current = null;
      /* It is already opening by the time it is returned, and says only what
         changes after: where it stands is read. */
      report(opened.status);
      const listen: LiveTell<TState, TError, TOptions>["listen"] = (event, listener) => {
        stops.push(opened.on(event, listener));
      };
      listen("status", report);
      listen("open", (info) => latest.current?.onOpen?.(info));
      again.current = read(opened, {
        listen,
        update,
        fail,
        holds: () => holds,
        options: () => latest.current,
        waited: room,
      });
    });

    return () => {
      holds = false;
      for (const stop of stops) stop();
      live?.close();
      if (waiting.current === room) waiting.current = null;
      if (held.current === live) {
        held.current = null;
        again.current = undefined;
      }
      /* Opened again, it is `connecting` until it says otherwise. */
      keep((prev) =>
        prev.key !== key || prev.status === "connecting" ? prev : { ...prev, status: "connecting" },
      );
    };
  }, [enabled, group, method, key, variablesKey, open, read, failure, latest]);

  return {
    state,
    status: enabled ? state.status : "disconnected",
    held,
    waiting,
    close,
    reconnect,
  };
}
