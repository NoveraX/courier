import type { Middleware, MiddlewareContext, RetryFailure } from "../middleware/types";
import type { TopicConnection } from "../realtime/types";
import type { EndpointSession } from "../session/types";
import type { AgentMark } from "./agent-mark";
import type { CacheConfig } from "./endpoint-schema";

/** How an endpoint reads against a collection, used by mocks and codegen. */
export type OperationKind =
  | "list"
  | "get"
  | "create"
  | "update"
  | "replace"
  | "upsert"
  | "delete"
  | "deleteAll"
  | "custom";

/** Sample data used when this endpoint is served by a generated mock. */
export interface MockOptions {
  example?: unknown;
  status?: number | undefined;
  delay?: number | undefined;
}

/** Options every endpoint accepts, whatever its kind. */
export interface CommonEndpointOptions {
  mock?: MockOptions | undefined;
  tags?: readonly string[] | undefined;
  /** Reason the endpoint is discouraged, surfaced by tooling. */
  deprecated?: string | undefined;
  /** Overrides the operation inferred from the wire shape. */
  operation?: OperationKind | undefined;
  /**
   * When false, the middleware of the base this endpoint was built from —
   * `courier({ middleware })` and every `extend()` — is not applied here. The
   * endpoint's own `.use()` still is, wherever in the chain it was named, and
   * so is the source's `defineApi({ middleware })`.
   */
  inherit?: boolean | undefined;
}

export interface HttpEndpointOptions extends CommonEndpointOptions {
  /** Where the idempotency key is read from, for example `header:idempotency-key`. */
  idempotencyKey?: string | undefined;
  /**
   * Keep a read's variables out of the address it is sent to, whatever its
   * `.cache()` says.
   *
   * Through the proxy a read that declares `.cache()` goes as GET, its
   * variables in the address, so a browser and a CDN can keep the answer —
   * and every access log on the way writes them down. A read whose variables
   * must not be written down, such as an email address or a search someone
   * typed, sets this and is sent as POST; the proxy refuses it over GET.
   */
  sensitiveVariables?: boolean | undefined;
  /**
   * How the endpoint takes its source's `session`: `false` for one that
   * answers every user alike, which then never reads the request being
   * served for it; `"unguarded"` for a write that may carry it whatever
   * request the application serves — one whose harm is nil when another
   * site sets it off, such as signing out.
   */
  session?: EndpointSession | undefined;
  /** `false` keeps the headers the source's `forward` names off this endpoint's calls. */
  forward?: false | undefined;
}

/**
 * Options a stream takes. How its client reconnects is not among them: a
 * browser caller never sees the definition, so the server steers it with the
 * `retry` field of its events instead.
 */
export type StreamEndpointOptions = CommonEndpointOptions;

/**
 * Options a channel takes. Heartbeat and reconnection are not among them:
 * they belong to the socket a caller shares between its channels, not to
 * one endpoint, and are set with the caller's `ws` option.
 */
export type ChannelEndpointOptions = CommonEndpointOptions;

/**
 * Every option any endpoint kind accepts.
 *
 * All kind-specific fields are optional, so an options object written for one
 * kind is assignable here and the runtime can flatten them uniformly.
 */
export interface AnyEndpointOptions
  extends HttpEndpointOptions,
    StreamEndpointOptions,
    ChannelEndpointOptions {}

/**
 * Argument accepted by `.cache()`.
 *
 * Resolves to `never` once the verb writes, so caching a write fails at the
 * call site that wrote it rather than somewhere downstream.
 */
export type CacheArg<TKind extends "query" | "mutation"> = TKind extends "query"
  ? CacheConfig
  : never;

/**
 * What `.cancelPrevious()` takes: on a read, whether a newer call cancels
 * the one in flight. Once the verb writes it takes nothing that could be
 * given, so marking a write fails at the call site that wrote it.
 */
export type CancelPreviousArgs<TKind extends "query" | "mutation"> = TKind extends "query"
  ? [cancel?: boolean]
  : [cancel: never];

/**
 * What `retryOn` lists: an answer's status, or a failure that had none —
 * `"network"`, a request that got no answer; `"timeout"`, one whose time ran
 * out.
 */
export type RetryTrigger = number | "network" | "timeout";

/**
 * A retry policy: on an endpoint, inherited from its base, or given to
 * `retryMiddleware` — one vocabulary for all three.
 *
 * Without `retryOn`, a request that got no answer and the answers 408, 425,
 * 429, 500, 502, 503 and 504 are retried — not one whose own time ran out.
 * The waits are random up to a doubling delay, no longer than `maxDelay`,
 * or what an answer's `Retry-After` asks. An endpoint that writes is sent
 * once, since a write whose answer was lost may already have been carried
 * out — unless it declares an `idempotencyKey`, whose one key on every
 * attempt lets the upstream apply it once, it certainly never left, or
 * `mutations` is set.
 *
 * @example
 * ```ts
 * endpoint.get("report").retry({ limit: 5, delay: 1_000, deadline: 30_000, retryOn: ["network", 503] });
 * ```
 */
export interface RetryOptions {
  /** How many times a failed attempt is made again (default: 3, at most 10) */
  limit?: number | undefined;
  /** The wait before the first retry, in ms (default: 300) */
  delay?: number | undefined;
  /** How the wait grows between retries (default: "exponential", doubling it) */
  backoff?: "fixed" | "exponential" | undefined;
  /** "full" waits a random time up to the wait, "none" the wait itself (default: "full") */
  jitter?: "full" | "none" | undefined;
  /** The longest one wait may be, in ms; an answer asking for longer is not retried (default: 20000) */
  maxDelay?: number | undefined;
  /** The most time the attempts and the waits between them may take, in ms (default: none) */
  deadline?: number | undefined;
  /**
   * Which failures deserve another attempt: answers' statuses, `"network"`
   * for a request that got no answer and `"timeout"` for one whose time ran
   * out, or a test of why the attempt failed (default: `"network"` but a
   * refused certificate and undici's own `headersTimeout` and `bodyTimeout`,
   * and 408, 425, 429, 500, 502, 503, 504).
   */
  retryOn?: readonly RetryTrigger[] | ((failure: RetryFailure) => boolean) | undefined;
  /**
   * Retry an endpoint that writes as well as one that reads (default: only
   * a write whose endpoint declares an `idempotencyKey`, which the upstream
   * applies once however many times it arrives, or one that never left;
   * `false` retries no write).
   */
  mutations?: boolean | undefined;
  /**
   * Told before each retry: the attempt it makes, the wait before it, and
   * why. A promise it returns is waited for, no longer than the call is:
   * the deadline or a cancellation ends the call while it is pending. One
   * that throws or rejects fails the call with its error.
   */
  onRetry?: ((retry: RetryEvent, ctx: MiddlewareContext) => unknown) | undefined;
  /** Where the jitter's randomness comes from: a number from 0 to 1, as `Math.random` gives (default) */
  random?: (() => number) | undefined;
}

/** A retry a policy is about to make. */
export interface RetryEvent {
  /** The attempt it makes: 2 for the first retry. */
  readonly attempt: number;
  /** How long it waits first, in ms. */
  readonly delay: number;
  /** Why the attempt before it failed. */
  readonly failure: RetryFailure;
}

/** Everything the runtime needs about an endpoint, flattened at definition. */
export interface ResolvedEndpointOptions {
  readonly middleware: readonly Middleware[];
  readonly allowedHeaders: readonly string[];
  readonly timeout?: number;
  readonly retry?: RetryOptions;
  readonly cache?: CacheConfig;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly mock?: MockOptions;
  readonly tags: readonly string[];
  readonly deprecated?: string;
  readonly operation?: OperationKind;
  readonly inherit: boolean;
  readonly idempotencyKey?: string;
  /** Sent through the proxy as POST, its variables kept out of the address. */
  readonly sensitiveVariables?: boolean;
  /** How it takes its source's session. */
  readonly session?: EndpointSession;
  /** `false` when it carries none of the headers its source forwards. */
  readonly forward?: false;
  /** Reads the key a served channel's subscribers share a topic by, from `.topic()`. */
  readonly topicKey?: TopicKeyReader;
  /**
   * How it is offered to agents, from `.agent()`, as a server reads it:
   * `agentOptionsOf` checks it. Absent, the project's policy decides;
   * `false`, no agent reaches it whatever the policy says.
   */
  readonly agent?: AgentMark;
  /** Whether a newer call cancels its call in flight, from `.cancelPrevious()`. */
  readonly cancelPrevious?: boolean;
}

/** Reads a topic key from a subscriber's validated variables and the connection it subscribes on. */
export type TopicKeyReader = (variables: unknown, connection: TopicConnection) => unknown;
