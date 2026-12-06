import type { StandardSchemaV1 } from "@standard-schema/spec";

import type { Sources } from "../define/types";
import type {
  ConnectionLeaseStore,
  LeaseOverflow,
  PubSubAdapter,
  WebSocketLike,
} from "../realtime/adapters";
import type { WSAuthParams } from "../realtime/ws/ws-credentials";
import type { ConnectionMeta, ConnectResult } from "./connection-meta";
import type { HTTPTransportOptions } from "./http-transport/http-terms";
import type { AllowedHostsSetting, AllowedOriginsSetting } from "./runtime-policy";
import type { SubscriptionTracker } from "./ws-context";
import type { WSHandlerStats } from "./ws-handler-stats";
import type { ClientIPResolver } from "./ws-ip-tracker";
import type { ConnectionRegistry } from "./ws-registry-types";
import type { TopicHistoryOptions } from "./ws-topic-history";

/**
 * Configuration for the server-side WebSocket handler.
 *
 * Framework adapters call `createWSHandler()` with just the behavioral
 * options, and sources are read from the core global registry when each
 * connection opens.
 *
 * `TConnect` is what `onConnect` returns, which types the `meta` every other
 * hook receives; it is inferred from `onConnect` itself.
 */
export interface WSHandlerConfig<TConnect extends ConnectResult = ConnectResult> {
  /**
   * The sources this handler answers for. Left out, it answers for the
   * process-wide registry that `attachRuntime()` and `registerSources` fill.
   * A server handed its own sources passes them here, so another server or
   * a later `registerSources` in the same process cannot change what it
   * serves.
   */
  sources?: Sources | undefined;
  /** Optional pub/sub adapter for horizontal scaling (e.g. Redis) */
  pubsub?: PubSubAdapter | undefined;
  /** How the replicas sharing `pubsub` trust the commands they send each other */
  cluster?: ClusterOptions | undefined;
  /**
   * The HTTP transport, for a client whose network lets no WebSocket
   * through — a proxy, a firewall or a CDN that refuses the upgrade or holds
   * the socket's frames back: on unless `false`. Such a client falls back to
   * it on its own and keeps the same connection over `POST` requests to the
   * socket's path — a stream of the server's frames where its network passes
   * one, polls where it does not — admitted, limited, heard and closed as a
   * socket is. A client whose socket works sends it no request. `holdMs`
   * and `streamMs` set how long a poll is held and a stream runs.
   */
  http?: false | HTTPTransportOptions | undefined;
  /**
   * Keep each topic's recent events, so a subscription that comes back —
   * its client lost the connection — is sent what it missed instead of
   * starting over: `{}` for the defaults, 100 events a topic for a minute,
   * 8 MiB of frames in all, and the names of the topics held besides. Off
   * unless given: what is kept is memory.
   */
  history?: TopicHistoryOptions | undefined;
  /**
   * Heartbeat interval in ms (default 25000). It is told to each client
   * with `heartbeatTimeoutMs`, so both are whole numbers of 1 or more that
   * add up to 2147483647 at most — the longest a timer waits — or the
   * handler is refused as it is made.
   */
  heartbeatIntervalMs?: number | undefined;
  /** Pong timeout in ms (default 10000): a whole number of 1 or more, told to each client */
  heartbeatTimeoutMs?: number | undefined;
  /**
   * Bytes a socket's buffer may hold before a client that reads too slowly
   * loses a topic's events — `data` and `skip` — until it catches up
   * (default 1MB). What it is told of its subscriptions — a confirmation, an
   * end, a `resync`, a ping — is sent all the same, and a subscription that
   * resumes while an event is dropped is answered `recovered: false`. Once
   * the client has caught up, a subscription running when one of its events
   * was dropped is told `resync` and run anew: its channel joins again, its
   * generator runs again, its relay subscribes upstream again.
   */
  maxBufferedAmount?: number | undefined;
  /**
   * Origins of other pages that may open a socket, as `HandlerConfig`'s
   * `allowedOrigins` rules them — a list, a function read when the first
   * socket opens, or `COURIER_ALLOWED_ORIGINS`; none of them, the
   * application's own pages, and in development other local ports. A
   * refused origin is closed with 4403. While the setting cannot be read,
   * every socket is answered `auth_error` and closed with 1011, and the log
   * says why once.
   */
  allowedOrigins?: AllowedOriginsSetting | undefined;
  /**
   * The host names this server is reached by, as `HandlerConfig`'s
   * `allowedHosts` rules them — a list, a function read when the first
   * socket opens, or `COURIER_ALLOWED_HOSTS`. A socket opened on any other
   * host is closed with 4421. While the setting cannot be read, every
   * socket is answered `auth_error` and closed with 1011, and the log says
   * why once.
   */
  allowedHosts?: AllowedHostsSetting | undefined;
  /**
   * Max subscriptions per connection (default 100). Its subscribe,
   * unsubscribe and auth frames are counted apart from other messages, up to
   * twice this a second; one past that is refused with a 4429 error.
   */
  maxSubscriptionsPerConnection?: number | undefined;
  /**
   * Max inbound message size in bytes (default 65536 = 64KB): a whole
   * number of 1 or more, told to each client, or the handler is refused as
   * it is made.
   */
  maxMessageSize?: number | undefined;
  /**
   * How long a hook may take, in ms (default 30000): a subscription's
   * middleware and `authorize`, and `onConnect` and `onReauth`. A connection
   * whose `onConnect` has not settled by then is closed with 1011, which a
   * client retries; one whose `onReauth` has not, with 4401.
   */
  middlewareTimeoutMs?: number | undefined;
  /** Max inbound messages per second per connection — token bucket (default 100) */
  maxMessagesPerSecond?: number | undefined;
  /**
   * Max concurrent connections from a single IP address, an IPv6 address
   * counted by its /64 as the proxy's limit counts a caller (default 50)
   */
  maxConnectionsPerIP?: number | undefined;
  /**
   * A limit on the connections that share a key — one user's tabs and
   * devices, one address's — counted on every replica that shares
   * `connectionLeases`; a list of them, several at once. The key is read
   * once `onConnect` has admitted the connection, so the limit needs it.
   */
  maxConnectionsPerKey?:
    | ConnectionLimitRule<ConnectionMeta<TConnect>>
    | readonly ConnectionLimitRule<ConnectionMeta<TConnect>>[]
    | undefined;
  /**
   * Where `maxConnectionsPerKey` counts connections: this replica's memory
   * unless given, or a store every replica shares, so the limit counts the
   * key's connections wherever they are held —
   * `createRedisConnectionLeases()` from `@noverax/courier-redis`.
   */
  connectionLeases?: ConnectionLeaseStore | undefined;
  /**
   * Names the address a connection is counted against. A `Request` carries no
   * peer address, so without this the cap falls back to forwarding headers —
   * which the caller writes. Supply this wherever the runtime knows the real
   * address, and the cap becomes a guarantee instead of a default.
   */
  clientIp?: ClientIPResolver | undefined;
  /**
   * Per-subscription authorization — throw or return false to reject. It
   * runs before the subscription joins its topic or is sent anything, and
   * again for each subscription when `onReauth` changes the metadata of the
   * same user, so who may hold a subscription is checked here: `onJoin` and
   * a channel's generator run once it has joined.
   */
  authorize?:
    | ((info: {
        connectionId: string;
        meta: ConnectionMeta<TConnect>;
        source: string;
        group: string | undefined;
        method: string;
        topic: string;
        variables: unknown;
      }) => boolean | Promise<boolean>)
    | undefined;
  /**
   * Called once the client has said who it is, before its subscriptions:
   * `request` is the upgrade request, with the headers of the client's
   * `auth` frame a browser could not put on it — an `Authorization`, an API
   * key — and `auth` is the client's `ws.auth`. Return the connection's
   * metadata — an object — or nothing, or throw to refuse the connection: a
   * `RealtimeError` closes it with its own code and message (`ForbiddenError`
   * with 4403), anything else with 4401 "Connection rejected", what was
   * thrown logged on one line and never sent. What it returns types `meta` in
   * the hooks written after it.
   */
  onConnect?:
    | ((info: {
        connectionId: string;
        request: Request;
        auth: WSAuthParams | undefined;
      }) => TConnect)
    | undefined;
  /**
   * Who the connection's user is, read from its metadata: `(meta) =>
   * meta.userId`, a string or a number, or `undefined` for a connection of
   * no one. Read once `onConnect` has admitted it, and on each metadata
   * `onReauth` returns: another user — one signing in or out among them —
   * closes the connection with 4205, and its client connects again as that
   * user, every subscription made anew; the same user with other fields
   * stays connected, `authorize` run again for its subscriptions. Without
   * it, any change to the metadata closes the connection so. Anything else
   * it returns, or a throw, closes the connection with 1011, which the
   * client retries.
   *
   * A channel's `.topic()` reads the user as `connection.identity`, for a
   * topic of their own on every connection of theirs, which
   * `connections.topicOf()` names to send to: HMAC-SHA-256 of who they are,
   * in hex, never the user — under `cluster.secret`, or under a key the
   * handler draws as it is made when it has none. With a `pubsub`,
   * every replica must key a user alike: a handler with `identity` and no
   * `cluster.secret` is refused (`IDENTITY_SECRET_REQUIRED`).
   */
  identity?: ((meta: ConnectionMeta<TConnect>) => string | number | null | undefined) | undefined;
  /**
   * How long `onConnect` waits for the client's `auth` frame, the first a
   * Courier client sends (default 3000 ms). A client that sends none by
   * then, or sends another frame first, is admitted on its handshake alone.
   */
  authTimeoutMs?: number | undefined;
  /** Called after socket close + topic cleanup */
  onDisconnect?:
    | ((info: {
        connectionId: string;
        meta: ConnectionMeta<TConnect>;
        code: number;
      }) => void | Promise<void>)
    | undefined;
  /**
   * Called on connection-level error, with the Error the socket reported —
   * such as the RangeError of a frame over the size limit.
   */
  onError?:
    | ((info: { connectionId: string; meta: ConnectionMeta<TConnect>; error: Error }) => void)
    | undefined;
  /**
   * Called when an event is dropped for a client that reads too slowly: a
   * topic's, or a notice to every connection, which has no `topic`
   */
  onMessageDrop?:
    | ((info: { connectionId: string; topic: string | undefined; bufferedAmount: number }) => void)
    | undefined;
  /**
   * Events dropped in a row, its buffer never under `maxBufferedAmount`
   * between them, before a slow connection is closed with `1013` (default
   * 50, 0 = never)
   */
  maxConsecutiveDrops?: number | undefined;
  /**
   * Checks the credentials a client sends again on its open connection, as
   * `connections.requireAuth` asks it to — `request` and `auth` as `onConnect`
   * reads them, with the new frame's headers. Return the connection's new
   * metadata, which replaces the old whole — a field left out is gone — or
   * throw to refuse them. Refused credentials close the
   * connection at once with 4401 — and so do any sent again when this is not
   * set, as nothing could check them. A connection's are checked one at a
   * time, in the order they came. Taken, those sent after
   * `connections.requireAuth` asked lift the deadline it set; once ones sent
   * before are taken, the client is asked again. Metadata of another user,
   * as `identity` reads it — or any that differs from the old, a field
   * added, removed or not `Object.is` the one it had, on a handler without
   * `identity` — is not taken: the connection is closed with 4205, and its
   * client connects again as that user. The same user's that differs runs
   * `authorize` again for each of its subscriptions, and nothing else: one
   * it now refuses ends with 4403.
   */
  onReauth?:
    | ((info: {
        connectionId: string;
        meta: ConnectionMeta<TConnect>;
        request: Request;
        auth: WSAuthParams | undefined;
      }) => ConnectionMeta<TConnect> | Promise<ConnectionMeta<TConnect>>)
    | undefined;
  /** Per-message authorization — return false or throw to reject with 4403 */
  authorizeMessage?:
    | ((info: {
        connectionId: string;
        meta: ConnectionMeta<TConnect>;
        topic: string;
        payload: unknown;
      }) => boolean | Promise<boolean>)
    | undefined;
  /**
   * How long a client has to send its credentials again, once
   * `connections.requireAuth` asked for them without naming a deadline of its own,
   * before the connection is closed with 4401 (default 30000).
   */
  authRequiredTimeoutMs?: number | undefined;
}

/** A limit on the connections that share a key — one user's tabs and devices, one address's. */
export interface ConnectionLimitRule<TMeta = Record<string, unknown>> {
  /**
   * The key a connection counts against: from what `onConnect` returned —
   * `(meta) => meta.userId` — or the address the handler counts it against,
   * after `clientIp` and the proxies it trusts — `(_, { clientIp }) => clientIp`.
   * `undefined` puts the connection under no limit of this rule.
   */
  key: (meta: TMeta, connection: { readonly clientIp: string }) => string | undefined;
  /** Connections one key holds at most: a whole number, 1 or more */
  max: number;
  /**
   * Over the limit, the oldest of the key's connections are closed for the
   * new one (`"evict-oldest"`, the default), with 4409, which a Courier
   * client does not reconnect on, as it would replace the newer one in
   * turn; or the new one is refused (`"reject"`), with 4429 and a wait of
   * 10 seconds, after which a Courier client tries again, as a place may
   * free meanwhile.
   */
  onExceed?: LeaseOverflow | undefined;
}

/** How the replicas of one application trust the commands they send each other. */
export interface ClusterOptions {
  /**
   * A secret every replica shares, of 32 bytes or more, and no other
   * application or environment: each command one sends the others —
   * `connections.disconnect`, `connections.requireAuth`,
   * `sseConnections.disconnect` — is signed with it for the channel it
   * travels on, and one that is not, not with it, or not for that channel,
   * is refused. It also keys each user's own topics, when the handler has
   * `identity`, so that no topic carries who its user is.
   * Without it, whoever can publish on the adapter's channels can close any
   * connection: on a Redis anything else reaches, set it, and keep
   * publishing on the prefix's channels to the application with Redis ACLs.
   */
  secret?: string | undefined;
}

/** What a subscription was authorized as: its endpoint and the variables it was made with. */
export interface AuthorizedSubscription {
  readonly source: string;
  readonly group?: string | undefined;
  readonly method: string;
  readonly variables: unknown;
}

/** Active subscription entry tracked per connection */
export interface WSSubscriptionEntry {
  /** Topic string (e.g. "chat.messages") */
  topic: string;
  /** What it was authorized as, so `authorize` runs again for it once who the connection is changes */
  authorized?: AuthorizedSubscription | undefined;
  /** Studio's record of it, which what ends it closes */
  record?: SubscriptionTracker | undefined;
  /** Cleanup function — calls onLeave or cancels generator */
  cleanup: () => void | Promise<void>;
  /** Channel message handler — called on incoming "message" for this topic */
  onMessage?: (payload: unknown) => void | Promise<void>;
  /**
   * Whether its handler has begun: its channel's `onJoin` was called, its
   * generator runs, its relay's upstream subscription opened. What its client loses
   * before then its start accounts for — it answers `recovered: false`, and
   * its handler reads what stands after — and what it loses after, not.
   */
  readonly begun?: boolean | undefined;
  /**
   * Run its handler anew once it has begun, its client told `resync` first:
   * what it was sent may be incomplete — its topic's sequence broke, or a
   * frame of it was dropped for a slow reader. A channel leaves and joins
   * again on handlers made anew and a push runs its generator again, each
   * with `recovered` false; a relay subscribes upstream again. What it sends
   * as it starts follows the `resync`. One that has not begun begins after,
   * as one that resumed nothing: its handler reads `recovered` false, and it
   * answers `recovered: false`.
   */
  restart?: (() => void) | undefined;
}

/** What a subscription is opened with, besides its topic, its handler and its variables. */
export interface SubscriptionOpening {
  /** The id of the client's subscribe message, if any */
  readonly subscribeId?: string | undefined;
  /** The endpoint's response schema, which everything sent is held to */
  readonly responseSchema?: StandardSchemaV1 | undefined;
  /** What the subscription was authorized as */
  readonly authorized?: AuthorizedSubscription | undefined;
  /** Studio's record of it, which its entry holds and its own end closes */
  readonly record?: SubscriptionTracker | undefined;
  /**
   * Sends what the subscription missed, once it is registered and the
   * replicas' pub/sub adapter has taken its topic; whether it sent all of it
   */
  readonly resume?: (() => boolean | Promise<boolean>) | undefined;
  /**
   * Tells it that its client was told `resync` before its handler began:
   * what it missed may never have reached it, so it resumed nothing, and
   * `resume` says so from then on
   */
  readonly resynced?: (() => void) | undefined;
}

/** Server-side WS handler returned by createWSHandler */
export interface WSHandler {
  /**
   * Handle an upgraded WebSocket connection.
   *
   * `peerAddress` is the socket's remote address, for a runtime whose
   * request does not carry one. Without it, and without a proxy's
   * forwarding headers, every caller is counted against one address, and
   * `maxConnectionsPerIP` caps the whole server.
   *
   * @returns What closes this connection as `destroy()` closes it — its
   *   client told why and when to come back — for a host that ends the
   *   socket itself, without stopping the handler
   */
  handleSocket(ws: WebSocketLike, request: Request, peerAddress?: string): () => void;
  /**
   * Answer a request of the HTTP transport: a `POST` to the path the
   * handler's sockets are upgraded on, from a client whose network let no
   * socket through. Its connection is the handler's as a socket's is, held
   * to the same hosts, origins and limits. Without the transport —
   * `http: false` — every request is answered 404. On Node, give the
   * handler to `attachWebSocketUpgrade` as `httpTransport`, or to
   * `answerTransportRequest`: the same requests are answered there on
   * Node's own request and response, with no web objects made for them.
   *
   * `peerAddress` is as `handleSocket`'s.
   */
  handleHTTP(request: Request, peerAddress?: string): Promise<Response>;
  /** Registry of active connections with send/broadcast/disconnect API */
  readonly connections: ConnectionRegistry;
  /**
   * Stop: every connection is closed — a Courier client reconnects, to
   * another replica behind a load balancer — and waited for until
   * `timeoutMs` (default 5000), sockets handed to it from then on are closed
   * at once, and its pub/sub subscriptions are let go of. It settles within
   * the deadline whatever its clients and its pub/sub adapter do, and a
   * second call is the same stop. The adapter itself is yours to disconnect.
   */
  destroy(options?: { timeoutMs?: number | undefined }): Promise<void>;
  /** What the handler holds and has done: its connections, subscriptions, closes by code, dropped frames, its pub/sub adapter's own */
  stats(): WSHandlerStats;
}

/**
 * What a framework adapter hands back with its WebSocket handler's entry
 * point — `courierWSAttach`'s cleanup, `courierWSHandler`'s route handler —
 * so an application reaches the handler's connections, stops it, and reads
 * its stats as one on `createWSHandler` does.
 */
export interface WSHandlerDescriptor {
  /** The handler's connections; with a pub/sub adapter, broadcasts and commands reach every replica */
  readonly connections: ConnectionRegistry;
  /** Stop the handler within `timeoutMs` (default 5000), as `WSHandler.destroy` does */
  destroy(options?: { timeoutMs?: number | undefined }): Promise<void>;
  /** What the handler holds and has done */
  stats(): WSHandlerStats;
}
