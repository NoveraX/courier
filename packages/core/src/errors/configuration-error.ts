import { CourierError } from "./courier-error";

/**
 * Discriminator string for configuration errors. New codes must be added here
 * (and only here) so the union stays exhaustive across `instanceof` callers.
 */
export type ConfigurationErrorCode =
  /** A WebSocket endpoint was invoked but `proxyPath.ws` was not configured. */
  | "WS_PATH_NOT_CONFIGURED"
  /** A realtime connection's `backoff` names a delay that is not a finite number of ms from 0, or a factor below 1. */
  | "INVALID_BACKOFF"
  /** A realtime connection's `messageQueue` names a limit that is not a whole number from 0, or an unknown `overflow`. */
  | "INVALID_MESSAGE_QUEUE"
  /** A WebSocket connection's `fallback.after` is not a whole number of ms from 1 and under the 15 s a socket has to open. */
  | "INVALID_FALLBACK"
  /** A subscription was asked to tell an event it does not have: it has `data`, `error`, `status`, `open` and `close`. */
  | "UNKNOWN_EVENT"
  /** A relative `proxyPath` value was given but no origin is available (SSR without explicit origin injection). */
  | "PROXY_PATH_NO_ORIGIN"
  /** A `proxyPath` value is malformed (empty string, protocol-relative `//host`, wrong scheme, etc.). */
  | "PROXY_PATH_INVALID"
  /**
   * A proxy call set an option only the server may decide — `prefixUrl`,
   * which would choose where the server's own request goes.
   */
  | "PROXY_OPTION_NOT_ALLOWED"
  /**
   * A proxy call's variables were a raw body — a Blob, bytes, a stream or
   * URLSearchParams. The proxy carries variables as JSON or as FormData, and
   * the server decides what the upstream request looks like.
   */
  | "PROXY_BODY_NOT_SUPPORTED"
  /**
   * A stream endpoint sent an event whose name starts with `courier:` —
   * reserved for the events that tell the client how the stream ended.
   */
  | "RESERVED_SSE_EVENT"
  /**
   * Studio Playground proxy mode tried to open a real network connection
   * from the user-app process, but `appOrigin` was not configured. Set it
   * via `courier.config.ts.runtime.appOrigin` or the `COURIER_APP_URL` /
   * `APP_URL` environment variables. Without an origin, relative
   * `proxyPath` values cannot be resolved into absolute URLs.
   */
  | "APP_ORIGIN_NOT_CONFIGURED"
  /**
   * Node runtime older than v21 lacks the global `WebSocket` constructor that
   * Studio Playground proxy mode WS executor relies on. Surface this loudly
   * instead of producing a `ReferenceError` deep inside the connection loop.
   */
  | "NODE_WEBSOCKET_UNAVAILABLE"
  /**
   * A framework adapter handler (`courierHandler`, `apiRoute`, …) was invoked
   * before any sources had been registered. Indicates the user forgot to
   * `await attachRuntime()` in their instrumentation entry point — the
   * adapter reads sources lazily from the core global registry and has
   * nothing to resolve against.
   */
  | "SOURCES_NOT_REGISTERED"
  /**
   * `registerSources` was handed something that is not a dictionary of
   * sources. Registering it would leave every later `requireSources()` call
   * answering with a value no adapter can address, far from the mistake.
   */
  | "SOURCES_NOT_A_RECORD"
  /**
   * A source was registered under a key other than the name its author gave
   * `defineApi`. The server resolves a call by the key, and a page's routes
   * name the source by it, so every call by the other name would be refused.
   */
  | "SOURCE_KEY_MISMATCH"
  /**
   * Something read the request body before the proxy route did — almost
   * always a body-parsing middleware mounted across the whole application.
   * The stream is gone by then, and the platform's own error says only that
   * it is "disturbed or locked".
   */
  | "REQUEST_BODY_ALREADY_READ"
  /**
   * A WebSocket route handler was called as an ordinary HTTP handler — the
   * framework's WebSocket plugin, such as `@fastify/websocket`, is not
   * registered, so no socket was ever opened.
   */
  | "WEBSOCKET_PLUGIN_MISSING"
  /**
   * An endpoint's wire closure recorded no call, so its method and path could
   * not be determined. The closure must address the endpoint exactly once,
   * for example `(http, vars) => http.get(":id", vars)`.
   */
  | "ENDPOINT_NO_WIRE_CALL"
  /**
   * An endpoint's wire closure called a method the wire does not have, so it
   * addresses no verb: `http.fetch("x")` where `http.get("x")` was meant.
   */
  | "ENDPOINT_UNKNOWN_WIRE_METHOD"
  /**
   * An endpoint's wire closure called the wire more than once. It describes
   * one request, and a second call would send one its shape leaves out.
   */
  | "ENDPOINT_EXTRA_WIRE_CALL"
  /**
   * An endpoint's or a group's path writes a fragment: what follows `#` never
   * reaches the server, so a read's query written after it was dropped too.
   * A `#` the path sends is written `%23`.
   */
  | "PATH_FRAGMENT"
  /**
   * A builder slot was filled twice. Slots replace rather than merge, so a
   * second call is a mistake rather than a refinement and is reported at the
   * definition site instead of silently discarding one of the two values.
   */
  | "SLOT_ALREADY_SET"
  | "CACHE_ON_WRITE"
  /**
   * `.cancelPrevious()` was named on an endpoint that writes. A write a
   * newer call cancelled has usually been applied by the server, while its
   * caller is told it failed.
   */
  | "CANCEL_PREVIOUS_ON_WRITE"
  /**
   * A channel named `.topic()` and was then addressed with `.connect()` or
   * `.via()`. The server that serves it decides its topics, so the key would
   * be kept and never read.
   */
  | "TOPIC_ON_REMOTE_CHANNEL"
  /**
   * A channel's `.response()` schema validated asynchronously. `ctx.send` and
   * `ctx.broadcast` check what they send as they send it, in order, so the
   * schema has to answer synchronously.
   */
  | "ASYNC_RESPONSE_SCHEMA"
  /**
   * A direct caller — `createCaller`, `createQueryCaller` — was asked to open
   * a stream or channel this process serves with `.implement()`. Its
   * `baseURL` is the upstream's, where nothing serves it; it is reached
   * through a proxy caller and the server that serves it.
   */
  | "DIRECT_CALL_TO_SERVED_ENDPOINT"
  /**
   * An endpoint was named `options` in a group or among a source's own
   * endpoints, where that name holds the group's or the source's settings;
   * or an endpoint or a group was named `raw` or `with`, which a client
   * answers with its own accessors; or an endpoint was named `__proto__`,
   * the name every object gives its prototype, where it would be lost.
   */
  | "RESERVED_ENDPOINT_NAME"
  /**
   * A group or an endpoint was named with a dot, which separates the groups
   * of a path — `billing.invoices.list` — so the name would be read as two.
   */
  | "DOTTED_NAME"
  /**
   * A call's variables hold a value no request carries, named by where it
   * sits: a `Set` or a `Map`, which JSON writes as `{}`; a file in a request
   * that sends its variables in its address; a file deeper than a field of
   * the variables or an item of a list there, which a form sends as JSON; a
   * stream inside a record; binary data in a list. Through the proxy, where
   * the page cannot tell a request that sends its variables in its address,
   * the server answers such a call 400 with this code and the message.
   */
  | "VARIABLE_NOT_ENCODABLE"
  /** A client built from routes was asked for an endpoint they do not name, which the proxy refuses. */
  | "ENDPOINT_NOT_IN_ROUTES"
  /**
   * A page read `routes` from `@noverax/courier/routes`, but no bundler
   * plugin built the routes into the bundle: the module there is the one the
   * package ships, which holds none.
   */
  | "ROUTES_NOT_BUILT"
  /**
   * A page's proxy client was handed something other than the routes of one
   * API — `undefined` for a source the routes do not hold, say.
   */
  | "ROUTES_INVALID"
  /**
   * A realtime hook of `@noverax/courier-react/realtime` was handed something
   * other than a group of a query caller — the caller itself, say, or
   * `undefined` for a group the caller does not hold.
   */
  | "GROUP_INVALID"
  /** An endpoint declared as a stream or a channel was called by a client with no transport for it. */
  | "STREAM_TRANSPORT_NOT_CONFIGURED"
  /**
   * A stream's or a channel's implementation returned what its transport
   * cannot read. An SSE stream's and a WS push's return what they yield, as
   * an async generator function does, and an SSE stream yields events,
   * `{ data }`; a channel's returns its handlers, `{ onMessage }`.
   */
  | "STREAM_IMPLEMENTATION_INVALID"
  /**
   * A pub/sub adapter was given a bound it cannot keep — a queue limit that
   * is no number, or less than it can hold.
   */
  | "PUBSUB_OPTIONS_INVALID"
  /**
   * A WebSocket handler's `cluster.secret` is shorter than 32 bytes, or no
   * string, or the runtime has no Web Crypto to sign with it.
   */
  | "CLUSTER_SECRET_INVALID"
  /**
   * A WebSocket handler reads who each connection's user is, `identity`,
   * and shares topics with other replicas, `pubsub`, with no
   * `cluster.secret` to key its users' topics by alike on every replica.
   */
  | "IDENTITY_SECRET_REQUIRED"
  /**
   * A connection's user was asked of a WebSocket handler with no `identity`
   * to read it: a channel's `.topic()` read `connection.identity`, or
   * `connections.topicOf()` was given an identity.
   */
  | "IDENTITY_NOT_CONFIGURED"
  /**
   * A WebSocket handler's `maxConnectionsPerKey` has no key function, a
   * `max` that is no whole number of 1 or more, an `onExceed` of neither
   * kind, or sits on a handler with no `onConnect` to read keys from; or its
   * `connectionLeases` keeps a lease under a second, or has a `timeoutMs`
   * that is no whole number of 1 or more.
   */
  | "CONNECTION_LIMIT_INVALID"
  /**
   * A WebSocket handler's heartbeat or `maxMessageSize`, or a mock's
   * heartbeat — what it tells each client as it lets the socket in — is
   * one no client keeps: a wait or a size that is no whole number of 1 or
   * more, or an interval and a timeout longer together than a timer waits.
   */
  | "WS_OPTIONS_INVALID"
  /** `.reads()` was named on an endpoint addressed with a verb that changes what it addresses. */
  | "READS_ON_CHANGING_VERB"
  /**
   * A call's `.via()` closure called a verb of another kind than its endpoint
   * has: a writing verb on an endpoint its verb made a read, a reading verb
   * on one its verb made a write, or `.put()`, `.patch()` or `.del()` on one
   * `.reads()` declared a read. The endpoint is defined from one branch of
   * its closure, and every call keeps to what that branch said, or to what
   * `.reads()` or `.writes()` named.
   */
  | "ENDPOINT_VERB_KIND"
  /**
   * `.agent()` was given what cannot describe a tool: no description, an
   * access other than `read`, `write` or `destructive`, an option it does
   * not have, or a name a client cannot take.
   */
  | "AGENT_OPTIONS_INVALID"
  /**
   * An endpoint that writes was offered to agents as a read, which a client
   * would let an agent call without asking; a read over POST says so with
   * `.reads()` first.
   */
  | "AGENT_READ_ON_WRITE"
  /** Two endpoints were offered to agents under one tool name. */
  | "AGENT_TOOL_NAME_TAKEN"
  /**
   * The config's `agents` policy holds what it cannot decide by: an `offer`,
   * `access` or `confirm` it does not know, a key it does not have, or a
   * pattern that names no endpoint's call.
   */
  | "AGENT_POLICY_INVALID"
  /**
   * An MCP handler was created without what it cannot work without — an
   * `authorize` deciding who may call the application's tools — or with an
   * option it does not have.
   */
  | "AGENT_HANDLER_INVALID"
  /** A webhook's secret reads as nothing when a delivery comes, so no delivery can be checked. */
  | "WEBHOOK_SECRET_MISSING"
  /** A Standard Webhooks secret is not `whsec_` and base64, so no signature could ever match. */
  | "WEBHOOK_SECRET_INVALID"
  /** `defineWebhook` was given no name, no signature or no schema for the body. */
  | "WEBHOOK_OPTIONS_INVALID"
  /** An endpoint's `idempotencyKey` is not `header:<name>`. */
  | "INVALID_IDEMPOTENCY_KEY"
  /** An `allowedOrigins` entry is not an origin a browser can send, or admits every sandboxed page. */
  | "INVALID_ALLOWED_ORIGIN"
  /**
   * A request's address is a path, such as a `baseURL` of `/api`, in a
   * runtime with no page to resolve it against — React Native, Node.
   */
  | "URL_NOT_ABSOLUTE"
  /**
   * An API's `session` cannot work as written: an option it does not have, a
   * cookie name no browser keeps, a header no request carries, or no
   * credential named at all.
   */
  | "SESSION_OPTIONS_INVALID"
  /**
   * An API keeps a `session` and is reached over plain HTTP across the public
   * internet, where the session could be read on the way; `allowHttp` sends
   * it anyway.
   */
  | "SESSION_INSECURE_TRANSPORT"
  /**
   * A call that takes an API's `session` would send a request to another
   * origin than the API's — an endpoint whose path is an absolute URL, or a
   * `.via()` closure, names another host — where the session must not go.
   */
  | "SESSION_OTHER_ORIGIN"
  /**
   * A call names the request it serves in its context — `req`, `headers` or
   * `incoming` — where nothing reads one: only a server's caller does, or a
   * caller in a process whose server registered a request context.
   */
  | "SERVER_CAPABILITY_MISSING"
  /**
   * An API keeps a `session`, and its header list — or an endpoint's — names
   * `cookie` or `set-cookie`, which would carry every cookie past it.
   */
  | "SESSION_HEADER_CONFLICT"
  /** An API's `forward` cannot work as written: an option it does not have, or a header it may not carry. */
  | "FORWARD_OPTIONS_INVALID"
  /** An API's `allowedHeaders`, or an endpoint's `.headers()`, is no list of header names, the data a server reads: a `Set`, say. */
  | "HEADER_LIST_INVALID"
  /** A `cancelPrevious` given to an API, a group, a client or a call, or carried by routes, is neither `true` nor `false`. */
  | "CANCEL_PREVIOUS_INVALID"
  /** An endpoint's `.defaults()` is no object of data a request can carry. */
  | "DEFAULTS_INVALID"
  /** The proxy's `rateLimit` cannot work as written: a budget that is not a positive count over a positive window, or a key or a store that is not one. */
  | "RATE_LIMIT_INVALID"
  /** A handler's options for request bodies cannot work as written: an upload mode it does not have, a count or a wait that is not a whole positive number, an upload folder that names none. */
  | "BODY_OPTIONS_INVALID"
  /**
   * A framework adapter was asked to serve requests with their session at
   * hand, and the framework serves them some way the adapter cannot wrap.
   */
  | "REQUEST_CONTEXT_UNSUPPORTED"
  /**
   * A source's own transport cannot be used: its `fetch` or `webSocket` is
   * not a function, or its `fetch` answered with something other than a
   * `Response` — what has no numeric status, no headers to read or no text.
   */
  | "SOURCE_TRANSPORT_INVALID"
  /**
   * An `allowedHosts` entry names no host a request can be addressed to: a
   * URL with its scheme, path or user, an empty entry, or a wildcard
   * anywhere but in front of a name.
   */
  | "INVALID_ALLOWED_HOST"
  /**
   * A deployment setting given as a function or read from the environment
   * cannot be used: the function threw or returned something other than a
   * list, the variable is set and names nothing, or the setting is larger
   * than it may be.
   */
  | "RUNTIME_SETTING_FAILED"
  /**
   * An answer the platform hides: a request sent with `mode: "no-cors"`, or
   * a redirect a browser was told not to follow, gets one whose status
   * reads 0 and whose body reads empty, which say nothing of the server's.
   */
  | "RESPONSE_OPAQUE"
  /**
   * A call that reads its answer as it comes, with `stream: true`, or a
   * stream of server-sent events, went with a fetch that hands an answer over
   * only once all of it has arrived, as React Native's own does, the
   * whatwg-fetch polyfill: refused before anything is sent where its fetch is
   * that one, and once answered where its fetch is one of the app's own that
   * sends with that one — a stream, whatever the answer says.
   */
  | "RESPONSE_STREAM_UNAVAILABLE"
  /**
   * A call kept within its request's origin, with `withinOrigin`, went where
   * React Native's networking follows every redirect itself: refused before
   * it is sent with React Native's own `fetch`, or with a form naming a file
   * on the device by its `uri` alone, which only its XMLHttpRequest sends,
   * and once a `fetch` of the app's own brought its answer from another
   * origin.
   */
  | "WITHIN_ORIGIN_UNAVAILABLE"
  /**
   * A React Native form was to go a way that would not send it whole, and
   * was refused before it was sent: React Native's own `fetch` drops a
   * `Blob` from a form, and an expo-file-system `File` it is handed as it
   * is, and `expo/fetch` refuses a file named by its `uri` alone — React
   * Native's `{ uri, name, type }` — which only React Native's
   * XMLHttpRequest sends, and which neither a call that reads its answer as
   * it comes nor a form holding a `Blob` as well goes through.
   */
  | "FORM_PART_UNSUPPORTED"
  /**
   * A retry policy cannot work as written: an option it does not have, a
   * limit past what it takes, a wait that is not a number of milliseconds,
   * or a `retryOn` that names what no failure is — the 0 that once stood
   * for a request that got no answer among them.
   */
  | "RETRY_OPTIONS_INVALID"
  /**
   * A cache cannot work as written: no scope, an option it does not have —
   * `maxEntries` among them, which bounds a store in memory — a lifetime
   * that is no finite number of milliseconds, or a store without `get`,
   * `set`, `delete` and `keys`.
   */
  | "CACHE_OPTIONS_INVALID"
  /**
   * A header value Courier was given to send — a call's, an API's, a
   * token's — holds what no request can carry once its ends are trimmed as
   * `fetch` trims them: a control character other than a tab, a line break
   * inside it among them, or a character past U+00FF. The platform's own
   * refusal can repeat the value, often a credential, and its dispatcher's
   * is a network failure no retry mends, so this one names the header alone.
   */
  | "HEADER_VALUE_INVALID"
  /**
   * `authMiddleware` was given what it cannot work with: a header name that
   * is no token, a scheme with a character no scheme has, an option it does
   * not have, or no `getToken`.
   */
  | "AUTH_OPTIONS_INVALID";

/**
 * Thrown when courier is misconfigured at the boundary between user code and
 * the runtime — e.g. an endpoint requires a transport whose proxy path is
 * missing, or a relative path was given in an environment with no origin.
 *
 * The `code` field is the stable discriminator; the `message` is a
 * human-readable explanation that may include remediation hints.
 */
export class ConfigurationError extends CourierError<ConfigurationErrorCode> {
  /**
   * @param code - What is misconfigured
   * @param message - What is wrong, and how to put it right
   * @param options - What was thrown that made the configuration fail, when something was
   */
  constructor(code: ConfigurationErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, { code, cause: options?.cause });
    this.name = "ConfigurationError";
  }
}
