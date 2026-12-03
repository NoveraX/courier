import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { AgentAccess, AgentOptions } from "../agent/types";
import type { Middleware } from "../middleware/types";
import type {
  ChannelHandlers,
  SSEContext,
  SSEEvent,
  TopicConnection,
  TopicKey,
  WSPushHandler,
} from "../realtime/types";
import type { ChannelEndpoint, HttpEndpoint, StreamEndpoint } from "./call-shapes";
import type { ExposeArgs, ExposeMark, ExposeMarkFor } from "./marker";
import type {
  CacheArg,
  CancelPreviousArgs,
  ChannelEndpointOptions,
  HttpEndpointOptions,
  RetryOptions,
  StreamEndpointOptions,
} from "./options";
import type { CheckedPath, PathParamNames, VariablesForPath, WithPathParams } from "./path-params";
import type { ChannelProbe, HttpProbe, StreamProbe, WireCall } from "./probe";

/** Generator serving a stream from the defining process. */
export type StreamHandler<TResponse, TVariables> = (
  context: SSEContext<TVariables>,
) => AsyncGenerator<SSEEvent<TResponse>, void, unknown>;

/**
 * Implementation serving a channel the caller can send on.
 *
 * It receives the variables the subscription carried and returns a handler for
 * each direction.
 */
export type ChannelDuplexHandler<TResponse, TVariables, TSend> = (
  variables: TVariables,
) => ChannelHandlers<TSend, TResponse, TVariables>;

/** Implementation serving a channel that only pushes. */
export type ChannelPushHandler<TResponse, TVariables> = WSPushHandler<TResponse, TVariables>;

/**
 * The implementation a channel takes, decided by whether it can be sent on.
 *
 * `TSend` is `never` until `.send()` names what the caller may send, so the
 * two shapes never have to be told apart from the handler itself.
 */
export type ChannelImplementation<TResponse, TVariables, TSend> = [TSend] extends [never]
  ? ChannelPushHandler<TResponse, TVariables>
  : ChannelDuplexHandler<TResponse, TVariables, TSend>;

/**
 * Methods every builder carries that do not move its types.
 *
 * They return `this`, so they cost nothing to instantiate and may appear in
 * any order, including on a shared base that several endpoints extend.
 */
export interface NeutralMethods<TSelf> {
  /** Append middleware, running after anything inherited from the base. */
  use(...middleware: Middleware[]): TSelf;
  /**
   * Headers this endpoint carries across the proxy: forwarded from the caller
   * to the upstream, and passed back from the upstream's answer to the
   * caller — a `Location`, a `Link`, an `X-Total-Count`. Cookies cross only
   * where named: `cookie` sends the caller's cookies up, `set-cookie` passes
   * the upstream's back. The body's own description (`Content-Type`,
   * `Content-Length`, `Content-Encoding`) is never taken from this list.
   *
   * @example
   * ```ts
   * login: endpoint.post("login").headers(["set-cookie"]),
   * me: endpoint.get("me").headers(["cookie"]),
   * ```
   */
  headers(names: readonly string[]): TSelf;
  timeout(ms: number): TSelf;
  /**
   * Retry policy; an endpoint that writes is retried when it declares an
   * `idempotencyKey`, or with `mutations: true`.
   */
  retry(options: RetryOptions): TSelf;
  /** Arbitrary values for tooling; ignored by the runtime. */
  meta(values: Record<string, unknown>): TSelf;
}

/**
 * An HTTP endpoint that has not yet said where it is.
 *
 * It offers the verbs and nothing that describes an answer, because until a
 * verb has been named there is no telling whether the endpoint has one. Naming
 * a verb moves the chain to its addressed half, where the rest is described.
 *
 * `.variables()` is the one exception, and only for `.via()`: a closure has to
 * know what it will be handed.
 *
 * A path's `:name` parameters are taken from the variables. Declared before
 * the path, the variables must name each of them; left undeclared, the
 * variables are the parameters, each one required.
 *
 * @example
 * ```ts
 * endpoint.get("users/:id"); // variables: { id: string | number }
 * endpoint.variables<{ id: string }>().get("users/:id");
 * // @ts-expect-error — the variables do not name :id
 * endpoint.variables<{ slug: string }>().get("users/:id");
 * ```
 */
export interface HttpBuilder<TVariables, TVariablesOut, TExpose extends ExposeMark = ExposeMark>
  extends NeutralMethods<HttpBuilder<TVariables, TVariablesOut, TExpose>> {
  /**
   * What the caller passes, for a closure that has to work it into the call.
   *
   * A schema may accept less than it produces — a field it defaults, a value
   * it coerces — so the caller satisfies its input while the endpoint receives
   * its output.
   */
  variables<TIn, TOut = TIn>(schema?: StandardSchemaV1<TIn, TOut>): HttpBuilder<TIn, TOut, TExpose>;

  /** Read it. */
  get<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: HttpEndpointOptions,
  ): HttpAddressedAt<TVariables, TVariablesOut, TPath, "query", TExpose>;
  /** Read its headers alone. */
  head<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: HttpEndpointOptions,
  ): HttpAddressedAt<TVariables, TVariablesOut, TPath, "query", TExpose>;
  /** Ask what it allows. */
  options<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: HttpEndpointOptions,
  ): HttpAddressedAt<TVariables, TVariablesOut, TPath, "query", TExpose>;
  /**
   * Ask it a question too long or too structured for an address: HTTP QUERY,
   * which sends the variables as a body and reads like GET — retried, cached
   * and served to the query hooks as a read.
   */
  query<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: HttpEndpointOptions,
  ): HttpAddressedAt<TVariables, TVariablesOut, TPath, "query", TExpose>;
  /** Create it. */
  post<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: HttpEndpointOptions,
  ): HttpAddressedAt<TVariables, TVariablesOut, TPath, "mutation", TExpose>;
  /** Replace it. */
  put<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: HttpEndpointOptions,
  ): HttpAddressedAt<TVariables, TVariablesOut, TPath, "mutation", TExpose>;
  /** Change part of it. */
  patch<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: HttpEndpointOptions,
  ): HttpAddressedAt<TVariables, TVariablesOut, TPath, "mutation", TExpose>;
  /** Remove it. */
  del<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: HttpEndpointOptions,
  ): HttpAddressedAt<TVariables, TVariablesOut, TPath, "mutation", TExpose>;

  /**
   * Address it with a closure, for a path or a body the variables have to be
   * worked into.
   *
   * The verb the closure calls says whether the endpoint reads or writes, as
   * a verb named on the chain does. A closure that calls a reading verb on
   * one path and a writing verb on another — or whose type does not say
   * which it calls — names the endpoint's kind with `.reads()` or
   * `.writes()`, and is no endpoint until it does. Every call keeps to the
   * kind: a closure that reads when it is defined cannot write on a call.
   *
   * The closure runs once as the endpoint is defined, with stand-ins for the
   * variables, to learn its method and path; then on every call and on every
   * attempt a retry makes, with the call's own variables and a client that
   * sends the request. It describes the request and nothing more: a counter
   * it bumps, a line it logs or a token it fetches runs each of those times,
   * which is a middleware's work.
   *
   * @example
   * ```ts
   * endpoint.variables<{ year: number }>().via((http, { year }) => http.get(http.path`reports/${year}`)); // a read
   * endpoint
   *   .variables<{ q: string; long: boolean }>()
   *   .via((http, v) => (v.long ? http.post("search", v) : http.get("search", v)))
   *   .reads();
   * ```
   */
  via<TCall extends WireCall>(
    probe: HttpProbe<TVariablesOut, TCall>,
    options?: HttpEndpointOptions,
  ): ViaAddressed<TCall, TVariables, TVariablesOut, TExpose>;
  /**
   * Let a browser call the endpoint through the application's proxy — or,
   * with `false`, refuse it there whatever its group or API says. An
   * endpoint that says neither is open as the nearest group that says is,
   * then as its API is. Server code calling the API itself is not affected.
   * The mark is kept in the endpoint's type, so the routes a page's client
   * is typed from name the endpoint exactly when the proxy serves it.
   *
   * @example
   * ```ts
   * search: endpoint.get("search").expose(),
   * payouts: endpoint.post("payouts").expose(false),
   * ```
   */
  expose<const TOpen extends ExposeArgs = []>(
    ...open: TOpen
  ): HttpBuilder<TVariables, TVariablesOut, ExposeMarkFor<TOpen>>;
}

/**
 * An HTTP endpoint that has said where it is.
 *
 * It is a finished endpoint and a builder at once: every consumer may read it
 * as it stands, and naming a schema or an option returns another one.
 */
export interface HttpAddressed<
  TResponse,
  TVariables,
  TVariablesOut,
  TKind extends "query" | "mutation",
  TParams extends string = never,
  TExpose extends ExposeMark = ExposeMark,
  TMapped extends boolean = false,
> extends HttpEndpoint<TResponse, TVariables, TKind, TVariablesOut, TExpose>,
    NeutralMethods<
      HttpAddressed<TResponse, TVariables, TVariablesOut, TKind, TParams, TExpose, TMapped>
    > {
  /**
   * The answer as the upstream sends it, checked by the schema when one is
   * given. Named before `.map()`, which maps what it checked.
   */
  response<T>(
    ...schema: TMapped extends true
      ? [refused: ResponseAfterMap]
      : [schema?: StandardSchemaV1<unknown, T>]
  ): HttpAddressed<T, TVariables, TVariablesOut, TKind, TParams, TExpose>;
  /**
   * Map the answer, once its schema has checked it, to what the call
   * resolves to — unwrap an envelope, read a header beside the data, build
   * the caller's own type. Several stages run in the order they are named,
   * each on what the one before gave, and the call is typed with what the
   * last gives. They run where the call is made: on the server for a
   * browser's call through the proxy, which sends the page what they gave
   * as JSON, so the page's call is typed with what JSON gives back of it —
   * a `Date` as its string — as `Proxied` says.
   *
   * A stage may be asynchronous, and what it throws fails the call as it is
   * thrown — an `HTTPError` that carries the answer turns an envelope that
   * says it failed into a failed call. A streamed answer is its reader's,
   * so no stage runs on it. OpenAPI, the mocks and Studio describe the
   * answer the upstream sends, as the schema does.
   *
   * @example
   * ```ts
   * endpoint
   *   .get(":id")
   *   .response(Envelope(User))
   *   .map((envelope, answer) => {
   *     if (envelope.success) return envelope.data;
   *     throw new HTTPError({ ...answer, data: envelope });
   *   });
   * ```
   */
  map<TOut>(
    stage: AnswerMap<TResponse, TOut>,
  ): HttpAddressed<Awaited<TOut>, TVariables, TVariablesOut, TKind, TParams, TExpose, true>;
  /**
   * What the caller passes. Each of the path's `:name` parameters is taken
   * from it, so variables that leave one out are refused here.
   */
  variables<TIn, TOut = TIn>(
    ...schema: WithPathParams<TParams, TIn, [schema?: StandardSchemaV1<TIn, TOut>]>
  ): HttpAddressed<TResponse, TIn, TOut, TKind, TParams, TExpose, TMapped>;
  /**
   * What the endpoint sends for variables a call leaves out — a page size, a
   * grouping the API asks for — so a call may leave them out. The call's own
   * value wins. They are filled in where the call is made, on the server for
   * a browser's call through the proxy, before the variables are validated,
   * and Studio, the OpenAPI document and an agent's tool show them.
   *
   * @example
   * ```ts
   * endpoint
   *   .get("news")
   *   .variables<{ group: string; groupBy: "year" | "month" }>()
   *   .defaults({ groupBy: "year" });
   * // news({ group: "press" }) sends groupBy=year
   * ```
   */
  defaults<const TDefaults extends DefaultsOf<TVariables>>(
    values: TDefaults & Record<Exclude<keyof TDefaults, keyof TVariables>, never>,
  ): HttpAddressed<
    TResponse,
    WithDefaults<TVariables, TDefaults>,
    TVariablesOut,
    TKind,
    TParams,
    TExpose,
    TMapped
  >;
  /**
   * How long the answer keeps.
   *
   * Offered on a read alone: its argument is `never` once the verb writes, so
   * caching a write fails where it was written.
   */
  cache(
    config: CacheArg<TKind>,
  ): HttpAddressed<TResponse, TVariables, TVariablesOut, TKind, TParams, TExpose, TMapped>;
  /**
   * Let a newer call of this read cancel its call still in flight — a
   * search as the user types, where only the last answer matters — whatever
   * variables each was called with; the older call rejects with an
   * `AbortError` of code `SUPERSEDED`. With `false`, every call completes whatever
   * the endpoint's groups, the client or the API say. A call's own
   * `.with({ cancelPrevious })` decides over it. It runs where one user is:
   * in a browser or an app.
   *
   * Offered on a read alone: a write a newer call cancelled has usually been
   * applied by the server while its caller is told it failed, so marking one
   * fails where it was written. A read sent as a POST says so with
   * `.reads()` first.
   *
   * @example
   * ```ts
   * search: endpoint.get("users/search").variables<{ q: string }>().cancelPrevious(),
   * list: endpoint.get("users").variables<{ page: number }>().cancelPrevious(false),
   * ```
   */
  cancelPrevious(
    ...cancel: CancelPreviousArgs<TKind>
  ): HttpAddressed<TResponse, TVariables, TVariablesOut, TKind, TParams, TExpose, TMapped>;
  /**
   * Declare a write-shaped call to be a read.
   *
   * Some APIs answer a search or a report over POST. Saying so makes the
   * endpoint a query: it may be cached, the query hooks accept it, and the
   * proxy will serve it over GET. An endpoint addressed with `.put()`,
   * `.patch()` or `.del()` changes what it addresses and is refused with
   * `READS_ON_CHANGING_VERB`, and a call that has a declared read's closure
   * call one of them is refused with `ENDPOINT_VERB_KIND`.
   */
  reads(): HttpAddressed<TResponse, TVariables, TVariablesOut, "query", TParams, TExpose, TMapped>;
  /**
   * Declare a read-shaped call to be a write.
   *
   * A GET that changes something — an unsubscribe link, a trigger, a token
   * it spends — is otherwise retried, cached and shared as a read is.
   * Declared a write, it is sent once per call, its answer is never kept,
   * the mutation hooks take it and the proxy carries it as a POST; the
   * upstream still gets the verb it was addressed with.
   *
   * @example
   * ```ts
   * unsubscribe: endpoint.get("unsubscribe").variables<{ token: string }>().writes(),
   * ```
   */
  writes(): HttpAddressed<
    TResponse,
    TVariables,
    TVariablesOut,
    "mutation",
    TParams,
    TExpose,
    TMapped
  >;
  /**
   * Offer the endpoint to AI agents, as a tool of the application's MCP
   * server — or, with `false`, keep it from every agent whatever the
   * project's `agents` policy offers. An endpoint that names neither is
   * offered only when that policy offers it.
   *
   * The description is what the model reads to decide when to call the tool.
   * `access` says what a call does: an endpoint that writes cannot be offered
   * as a read — a read over POST says so with `.reads()` first — and a
   * `destructive` one runs only once a person has confirmed the call. The
   * agent's call goes through the endpoint's middleware, its schemas and
   * Studio as the application's own calls do, with `ctx.agent` set.
   *
   * @example
   * ```ts
   * endpoint
   *   .del("orders/:id")
   *   .agent({ description: "Cancel an order that has not shipped", access: "destructive" });
   * endpoint.post("payouts").agent(false);
   * ```
   */
  agent(
    options:
      | AgentOptions<TKind extends "query" ? AgentAccess : Exclude<AgentAccess, "read">>
      | false,
  ): HttpAddressed<TResponse, TVariables, TVariablesOut, TKind, TParams, TExpose, TMapped>;
  /**
   * Let a browser call the endpoint through the application's proxy — or,
   * with `false`, refuse it there whatever its group or API says. An
   * endpoint that says neither is open as the nearest group that says is,
   * then as its API is. Server code calling the API itself is not affected.
   * The mark is kept in the endpoint's type, so the routes a page's client
   * is typed from name the endpoint exactly when the proxy serves it.
   *
   * @example
   * ```ts
   * search: endpoint.get("search").expose(),
   * payouts: endpoint.post("payouts").expose(false),
   * ```
   */
  expose<const TOpen extends ExposeArgs = []>(
    ...open: TOpen
  ): HttpAddressed<
    TResponse,
    TVariables,
    TVariablesOut,
    TKind,
    TParams,
    ExposeMarkFor<TOpen>,
    TMapped
  >;
}

/** What a `.map()` stage is told of the answer besides its data. */
export interface AnswerHead {
  /** The answer's status. */
  readonly status: number;
  /** The answer's headers. */
  readonly headers: Headers;
}

/**
 * A `.map()` stage: what it maps the answer's data to, once the schema
 * before it checked the data and every stage before it ran.
 */
export type AnswerMap<TData, TOut> = (data: TData, answer: AnswerHead) => TOut | Promise<TOut>;

/** What a type error names when `.response()` follows `.map()`. */
export interface ResponseAfterMap {
  readonly ".response() describes the answer before .map() maps it: name it first": true;
}

/* The kind a closure's call carries: that of each verb it may call. */
type KindOfCall<TCall> = TCall extends WireCall<infer TKind> ? TKind : never;

/**
 * What `.via()` gives for a closure that returns `TCall`: the endpoint, of
 * the kind its verb says — or, for a closure that may call a reading verb
 * and a writing one, or whose type does not say which, an endpoint that has
 * yet to name its kind.
 */
export type ViaAddressed<
  TCall extends WireCall,
  TVariables,
  TVariablesOut,
  TExpose extends ExposeMark,
> = 0 extends 1 & TCall
  ? HttpKindUnnamed<TVariables, TVariablesOut, TExpose>
  : [TCall] extends [never]
    ? HttpKindUnnamed<TVariables, TVariablesOut, TExpose>
    : [KindOfCall<TCall>] extends ["query"]
      ? HttpAddressed<void, TVariables, TVariablesOut, "query", never, TExpose>
      : [KindOfCall<TCall>] extends ["mutation"]
        ? HttpAddressed<void, TVariables, TVariablesOut, "mutation", never, TExpose>
        : HttpKindUnnamed<TVariables, TVariablesOut, TExpose>;

/**
 * A `.via()` endpoint whose closure may call a reading verb on one path and
 * a writing verb on another, or whose type does not say which it calls. It
 * is no endpoint until `.reads()` or `.writes()` names its kind: placed in
 * a group as it is, its `kind` says why it does not fit.
 */
export interface HttpKindUnnamed<TVariables, TVariablesOut, TExpose extends ExposeMark = ExposeMark>
  extends Omit<HttpEndpoint<void, TVariables, "mutation", TVariablesOut, TExpose>, "kind"> {
  readonly kind: "a .via() closure that calls a reading verb and a writing one names its kind with .reads() or .writes()";
  /** A read, whichever verb a call takes — never `.put()`, `.patch()` or `.del()`. */
  reads(): HttpAddressed<void, TVariables, TVariablesOut, "query", never, TExpose>;
  /** A write, whichever verb a call takes. */
  writes(): HttpAddressed<void, TVariables, TVariablesOut, "mutation", never, TExpose>;
}

/** The variables `.defaults()` may fill in: any of those a call passes. */
type DefaultsOf<TVariables> = TVariables extends object
  ? { [K in keyof TVariables]?: TVariables[K] }
  : never;

/**
 * The variables a call passes once `.defaults()` fills some in: those it
 * fills in become optional, the rest stay as they were — written as one
 * object, as an editor shows it.
 */
type WithDefaults<TVariables, TDefaults> = {
  [K in keyof TVariables as K extends keyof TDefaults ? never : K]: TVariables[K];
} & { [K in keyof TVariables & keyof TDefaults]?: TVariables[K] } extends infer TMerged
  ? { [K in keyof TMerged]: TMerged[K] }
  : never;

/** What naming a verb and a path gives: the endpoint, with its path's parameters. */
export type HttpAddressedAt<
  TVariables,
  TVariablesOut,
  TPath extends string,
  TKind extends "query" | "mutation",
  TExpose extends ExposeMark = ExposeMark,
> = HttpAddressed<
  void,
  VariablesForPath<TVariables, TPath>,
  VariablesForPath<TVariablesOut, TPath>,
  TKind,
  PathParamNames<TPath>,
  TExpose
>;

/** Builder for an endpoint delivering server-sent events. */
export interface StreamBuilder<
  TResponse,
  TVariables,
  TVariablesOut,
  TExpose extends ExposeMark = ExposeMark,
> extends NeutralMethods<StreamBuilder<TResponse, TVariables, TVariablesOut, TExpose>> {
  response<T>(
    schema?: StandardSchemaV1<unknown, T>,
  ): StreamBuilder<T, TVariables, TVariablesOut, TExpose>;
  variables<TIn, TOut = TIn>(
    schema?: StandardSchemaV1<TIn, TOut>,
  ): StreamBuilder<TResponse, TIn, TOut, TExpose>;
  /** Where the stream is, when another process serves it; see `HttpBuilder` for its path's parameters. */
  get<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: StreamEndpointOptions,
  ): StreamAddressed<
    TResponse,
    VariablesForPath<TVariables, TPath>,
    VariablesForPath<TVariablesOut, TPath>,
    PathParamNames<TPath>,
    TExpose
  >;
  /**
   * Address it with a closure, for a path the variables have to be worked into.
   *
   * The closure runs once as the stream is defined, with stand-ins for the
   * variables, to learn its path; then each time a subscription opens, with
   * its variables. The subscription keeps that address across its reconnects.
   */
  via(
    probe: StreamProbe<TVariablesOut>,
    options?: StreamEndpointOptions,
  ): StreamAddressed<TResponse, TVariables, TVariablesOut, never, TExpose>;
  /**
   * Serve this stream from the process that defines it.
   *
   * Finishes the chain the same way `via` does, but carries the generator
   * producing the events instead of the address of a remote stream.
   *
   * The stream closes when its client leaves, when it is disconnected and
   * when the server shuts down, without waiting for the generator. A
   * generator waiting on an event that may never come should release what it
   * holds when `ctx.signal` fires; otherwise its `finally` runs only the next
   * time it yields.
   *
   * @example
   * ```ts
   * stream.response<Tick>().implement(async function* (ctx) {
   *   const feed = subscribe();
   *   ctx.signal.addEventListener("abort", () => feed.close());
   *   for await (const tick of feed) yield { data: tick };
   * });
   * ```
   */
  implement(
    handler: StreamHandler<TResponse, TVariablesOut>,
    options?: StreamEndpointOptions,
  ): StreamEndpoint<TResponse, TVariables, TVariablesOut, TExpose>;
  /**
   * Let a browser call the endpoint through the application's proxy — or,
   * with `false`, refuse it there whatever its group or API says. An
   * endpoint that says neither is open as the nearest group that says is,
   * then as its API is. Server code calling the API itself is not affected.
   * The mark is kept in the endpoint's type, so the routes a page's client
   * is typed from name the endpoint exactly when the proxy serves it.
   *
   * @example
   * ```ts
   * ticks: stream.response<Tick>().expose().get("ticks"),
   * ```
   */
  expose<const TOpen extends ExposeArgs = []>(
    ...open: TOpen
  ): StreamBuilder<TResponse, TVariables, TVariablesOut, ExposeMarkFor<TOpen>>;
}

/**
 * Builder for a bidirectional endpoint over a socket.
 *
 * Leaving `.send()` unused keeps `TSend` as `never`, which makes the resulting
 * channel receive-only without needing a separate kind.
 */
export interface ChannelBuilder<
  TResponse,
  TVariables,
  TVariablesOut,
  TSend,
  TExpose extends ExposeMark = ExposeMark,
> extends NeutralMethods<ChannelBuilder<TResponse, TVariables, TVariablesOut, TSend, TExpose>> {
  /** What the caller receives on the channel. */
  response<T>(
    schema?: StandardSchemaV1<unknown, T>,
  ): ChannelBuilder<T, TVariables, TVariablesOut, TSend, TExpose>;
  variables<TIn, TOut = TIn>(
    schema?: StandardSchemaV1<TIn, TOut>,
  ): ChannelBuilder<TResponse, TIn, TOut, TSend, TExpose>;
  /** What the caller may send on the channel. */
  send<T>(
    schema?: StandardSchemaV1<unknown, T>,
  ): ChannelBuilder<TResponse, TVariables, TVariablesOut, T, TExpose>;
  /**
   * What the channel's subscribers share a topic by, when it is not all of
   * their variables.
   *
   * Subscribers whose key is equal are on one topic, so
   * `ctx.broadcast(ctx.topic, …)` reaches every one of them, while each
   * keeps its own variables in `ctx.variables`. Without a key, every
   * distinct set of variables is a topic of its own. The key is read from
   * the variables as the schema produced them, and from the connection the
   * subscriber subscribes on: `connection.identity`, a key of its user that
   * the server derives from what the handler's `identity` read, makes a
   * topic of the user's own, whatever the client sends.
   *
   * On one connection, subscriptions whose key is equal are one
   * subscription: the newer subscribe replaces the older, whose `onLeave`
   * runs. It applies to a channel this process serves, so it is named
   * before `.implement()`.
   *
   * @param key - Reads the topic key from a subscriber's variables and its connection
   * @returns The builder, keyed
   *
   * @example
   * ```ts
   * channel
   *   .variables(z.object({ room: z.string(), nick: z.string() }))
   *   .topic((v) => ({ room: v.room }))
   *   .implement((v) => ({
   *     onMessage: (ctx, m) => ctx.broadcast(ctx.topic, { from: v.nick, text: m.text }),
   *   }));
   *
   * // Each user's own notifications, on every connection of theirs, sent to
   * // the topic `connections.topicOf("api.account.inbox", { identity })` names
   * channel
   *   .response(notice)
   *   .topic((_, connection) => connection.identity)
   *   .implement(async function* (ctx) {
   *     await new Promise((ended) => ctx.signal.addEventListener("abort", ended));
   *   });
   * ```
   */
  topic(
    key: (variables: TVariablesOut, connection: TopicConnection) => TopicKey,
  ): ChannelBuilder<TResponse, TVariables, TVariablesOut, TSend, TExpose>;
  /** Where the channel is, when another process serves it; see `HttpBuilder` for its path's parameters. */
  connect<TPath extends string = "">(
    path?: CheckedPath<TPath, TVariables>,
    options?: ChannelEndpointOptions,
  ): ChannelAddressed<
    TResponse,
    VariablesForPath<TVariables, TPath>,
    VariablesForPath<TVariablesOut, TPath>,
    TSend,
    PathParamNames<TPath>,
    TExpose
  >;
  /**
   * Address it with a closure, for a path the variables have to be worked into.
   *
   * The closure runs once as the channel is defined, with stand-ins for the
   * variables, to learn its path; then each time a subscription opens, with
   * its variables. The subscription keeps that address across its reconnects.
   */
  via(
    probe: ChannelProbe<TVariablesOut>,
    options?: ChannelEndpointOptions,
  ): ChannelAddressed<TResponse, TVariables, TVariablesOut, TSend, never, TExpose>;
  /**
   * Serve this channel from the process that defines it.
   *
   * Which implementation it takes follows from `.send()`: a channel nothing
   * can send on is served by the generator producing what it pushes, and one
   * that accepts messages is served by a handler for each direction.
   *
   * The two are selected by a conditional type rather than offered as a union
   * or as overloads. Both of those leave an inline handler without a
   * contextual type, which would silently widen every one of its parameters
   * to `any`.
   */
  implement(
    handler: ChannelImplementation<TResponse, TVariablesOut, TSend>,
    options?: ChannelEndpointOptions,
  ): ChannelEndpoint<TResponse, TVariables, TSend, TVariablesOut, TExpose>;
  /**
   * Let a browser call the endpoint through the application's proxy — or,
   * with `false`, refuse it there whatever its group or API says. An
   * endpoint that says neither is open as the nearest group that says is,
   * then as its API is. Server code calling the API itself is not affected.
   * The mark is kept in the endpoint's type, so the routes a page's client
   * is typed from name the endpoint exactly when the proxy serves it.
   *
   * @example
   * ```ts
   * chat: channel.response<Message>().send<Message>().expose().connect("chat"),
   * ```
   */
  expose<const TOpen extends ExposeArgs = []>(
    ...open: TOpen
  ): ChannelBuilder<TResponse, TVariables, TVariablesOut, TSend, ExposeMarkFor<TOpen>>;
}

/** A stream that has said where it is, and may still be refined. */
export interface StreamAddressed<
  TResponse,
  TVariables,
  TVariablesOut,
  TParams extends string = never,
  TExpose extends ExposeMark = ExposeMark,
> extends StreamEndpoint<TResponse, TVariables, TVariablesOut, TExpose>,
    NeutralMethods<StreamAddressed<TResponse, TVariables, TVariablesOut, TParams, TExpose>> {
  response<T>(
    schema?: StandardSchemaV1<unknown, T>,
  ): StreamAddressed<T, TVariables, TVariablesOut, TParams, TExpose>;
  /** What the caller passes; it names each of the path's `:name` parameters. */
  variables<TIn, TOut = TIn>(
    ...schema: WithPathParams<TParams, TIn, [schema?: StandardSchemaV1<TIn, TOut>]>
  ): StreamAddressed<TResponse, TIn, TOut, TParams, TExpose>;
  /**
   * Let a browser call the endpoint through the application's proxy — or,
   * with `false`, refuse it there whatever its group or API says. An
   * endpoint that says neither is open as the nearest group that says is,
   * then as its API is. Server code calling the API itself is not affected.
   * The mark is kept in the endpoint's type, so the routes a page's client
   * is typed from name the endpoint exactly when the proxy serves it.
   *
   * @example
   * ```ts
   * ticks: stream.get("ticks").response<Tick>().expose(),
   * ```
   */
  expose<const TOpen extends ExposeArgs = []>(
    ...open: TOpen
  ): StreamAddressed<TResponse, TVariables, TVariablesOut, TParams, ExposeMarkFor<TOpen>>;
}

/** A channel that has said where it is, and may still be refined. */
export interface ChannelAddressed<
  TResponse,
  TVariables,
  TVariablesOut,
  TSend,
  TParams extends string = never,
  TExpose extends ExposeMark = ExposeMark,
> extends ChannelEndpoint<TResponse, TVariables, TSend, TVariablesOut, TExpose>,
    NeutralMethods<
      ChannelAddressed<TResponse, TVariables, TVariablesOut, TSend, TParams, TExpose>
    > {
  response<T>(
    schema?: StandardSchemaV1<unknown, T>,
  ): ChannelAddressed<T, TVariables, TVariablesOut, TSend, TParams, TExpose>;
  /** What the caller passes; it names each of the path's `:name` parameters. */
  variables<TIn, TOut = TIn>(
    ...schema: WithPathParams<TParams, TIn, [schema?: StandardSchemaV1<TIn, TOut>]>
  ): ChannelAddressed<TResponse, TIn, TOut, TSend, TParams, TExpose>;
  send<T>(
    schema?: StandardSchemaV1<unknown, T>,
  ): ChannelAddressed<TResponse, TVariables, TVariablesOut, T, TParams, TExpose>;
  /**
   * Let a browser call the endpoint through the application's proxy — or,
   * with `false`, refuse it there whatever its group or API says. An
   * endpoint that says neither is open as the nearest group that says is,
   * then as its API is. Server code calling the API itself is not affected.
   * The mark is kept in the endpoint's type, so the routes a page's client
   * is typed from name the endpoint exactly when the proxy serves it.
   *
   * @example
   * ```ts
   * chat: channel.connect("chat").response<Message>().send<Message>().expose(),
   * ```
   */
  expose<const TOpen extends ExposeArgs = []>(
    ...open: TOpen
  ): ChannelAddressed<TResponse, TVariables, TVariablesOut, TSend, TParams, ExposeMarkFor<TOpen>>;
}

/** Configuration shared by every endpoint built from a base. */
export interface CourierBaseConfig {
  middleware?: readonly Middleware[] | undefined;
  allowedHeaders?: readonly string[] | undefined;
  timeout?: number | undefined;
  retry?: RetryOptions | undefined;
  meta?: Record<string, unknown> | undefined;
}

/**
 * The four builder heads plus the means to derive a narrower base.
 *
 * An HTTP endpoint is finished by its verb, which is what says whether it reads
 * or writes; a stream and a channel are their own kinds, because their
 * transport is what sets them apart rather than a verb.
 */
export interface Courier {
  /**
   * An endpoint reached over HTTP. The verb that finishes the chain decides
   * whether it reads or writes.
   */
  readonly endpoint: HttpBuilder<void, void, undefined>;
  /** A one-way stream of server-sent events. */
  readonly stream: StreamBuilder<void, void, void, undefined>;
  /** A socket the caller can also send on. */
  readonly channel: ChannelBuilder<void, void, void, never, undefined>;
  /**
   * Derive a base from this one.
   *
   * Middleware and header lists are concatenated with this base's first;
   * every other value is replaced.
   */
  extend(config: CourierBaseConfig): Courier;
}
