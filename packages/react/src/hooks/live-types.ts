import type {
  ConnectionStatus,
  OpenInfo,
  SubscriptionEvent,
  SubscriptionEvents,
} from "@noverax/courier/realtime";

/** What a realtime hook holds of the stream or channel its key names. */
export interface LiveState<TError extends Error> {
  /** Names the stream or channel: another group, method or variables name another */
  readonly key: string;
  /** What it last said of itself: `connecting` until it says anything */
  readonly status: ConnectionStatus;
  /** What it failed with, or what kept it from opening; cleared once it is connected again */
  readonly error: TError | undefined;
}

/** The options every realtime hook takes. */
export interface LiveOptions<TError extends Error> {
  readonly variables?: unknown;
  readonly enabled?: boolean | undefined;
  readonly onError?: ((error: TError) => void) | undefined;
  readonly onStatusChange?: ((status: ConnectionStatus) => void) | undefined;
  readonly onOpen?: ((info: OpenInfo) => void) | undefined;
}

/** What a hook reads the stream or channel it opened with. */
export interface LiveTell<TState, TError extends Error, TOptions> {
  /** Listen to one of its events until the hook lets it go */
  readonly listen: <TEvent extends SubscriptionEvent>(
    event: TEvent,
    listener: SubscriptionEvents<unknown>[TEvent],
  ) => void;
  /** Change what the hook holds of it, while the hook holds it */
  readonly update: (change: (held: TState) => TState) => void;
  /** Report what it failed with, while the hook holds it: held as `error`, and handed to `onError` */
  readonly fail: (error: TError) => void;
  /** Whether the hook still holds it */
  readonly holds: () => boolean;
  /** The hook's options, as the component last rendered them */
  readonly options: () => TOptions | undefined;
  /** What was sent to it before it opened, oldest first: a channel sends it as it listens */
  readonly waited: readonly unknown[];
}

/**
 * How a hook reads the stream or channel it opened, as it opens: with
 * listeners, which stay on it, or by iterating it — and then how to read it
 * again, once its server ended it and `reconnect()` opens it anew.
 */
export type LiveReader<TLive, TState, TError extends Error, TOptions> = (
  live: TLive,
  tell: LiveTell<TState, TError, TOptions>,
) => (() => void) | undefined;

/** What every realtime hook builds on. */
export interface Live<TLive, TState> {
  /** What the hook holds of the stream or channel its key names */
  readonly state: TState;
  /** Its status as the hook shows it: `disconnected` while the hook is disabled */
  readonly status: ConnectionStatus;
  /** What it opened, once open; `null` before then, and once it let go of it */
  readonly held: { readonly current: TLive | null };
  /** What is sent while one is on its way waits here; `null` while none is */
  readonly waiting: { readonly current: unknown[] | null };
  readonly close: () => void;
  readonly reconnect: () => void;
}
