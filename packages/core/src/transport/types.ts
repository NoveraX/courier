import type { Subscription, WSChannel } from "../realtime/subscription-types";

/**
 * Uniform shape for HTTP transport primitives.
 * Both direct (executeRequest) and proxy (createUntypedProxyCallerFn) modes implement this.
 *
 * @param group - endpoint group name (empty string for flat endpoints)
 * @param method - method name within the group
 * @param variables - request variables (query params, body, etc.)
 * @param options - per-call options (timeout, headers, signal, etc.)
 * @param raw - if true, return raw HttpResponse instead of unwrapped data
 */
export type HTTPExecutor = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
  raw: boolean,
) => Promise<unknown>;

/**
 * Uniform shape for SSE transport primitives.
 * Returns synchronously (subscription is async iterable).
 */
export type SSEFactory = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
) => Subscription<unknown>;

/**
 * Uniform shape for **bidirectional** WS channel primitives.
 *
 * Used for endpoints declared with a `receive` schema (a send slot).
 * The returned channel exposes both `send()` and incoming `data` events.
 *
 * Kept separate from {@link WSPushFactory} so callers don't need a runtime
 * boolean flag to discriminate the return type — the type is known at the
 * call site through the factory choice.
 */
export type WSChannelFactory = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
) => WSChannel<unknown, unknown>;

/**
 * Uniform shape for **server-push** WS primitives.
 *
 * Used for endpoints declared without a `receive` schema (no send slot).
 * The returned subscription is read as every kind is — server pushes
 * events to the client over a WebSocket transport.
 */
export type WSPushFactory = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
) => Subscription<unknown>;

/**
 * What a call is refused for before anything is loaded or opened — an
 * endpoint this process serves, a path parameter left empty, an option the
 * call may not set — so it throws where the call is made; or, for a call it
 * lets through, the options its client opens it with.
 */
export type StreamPrepare = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
) => Record<string, unknown>;

/**
 * How a page loads the streams and channels it opens: each kind's client
 * code with its first one, and with it what refuses or prepares a call, so a
 * page that opens none carries none of it. A call is refused as it is opened,
 * once that code has loaded, where a caller's own stream factories refuse it
 * as it is made.
 */
export interface StreamLoads {
  readonly sse: () => Promise<SSEFactory>;
  readonly wsChannel: () => Promise<WSChannelFactory>;
}
