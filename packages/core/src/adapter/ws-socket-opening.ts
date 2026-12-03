import type { RefusalLog } from "../logger/refusal-log";
import type { ConnectionLimiter } from "./ws-connection-limit";
import type { HandlerCounters } from "./ws-handler-stats";
import type { IdentityKeyer } from "./ws-identity-key";
import type { IPTracker } from "./ws-ip-tracker";
import type { LiveConnections } from "./ws-live-connections";
import type { PubSubBridge } from "./ws-pubsub-bridge";
import type { InternalConnectionRegistry } from "./ws-registry-types";
import type { ServerTopicManager } from "./ws-topics";
import type { WSHandlerConfig } from "./ws-types";

/** What a handler lets a socket in with. */
export interface SocketOpening {
  readonly config: WSHandlerConfig;
  readonly registry: InternalConnectionRegistry;
  readonly refusals: RefusalLog;
  readonly ipTracker: IPTracker;
  readonly bridge: PubSubBridge | undefined;
  readonly topicManager: ServerTopicManager;
  readonly live: LiveConnections;
  /** What the handler counts as its sockets close and their frames are dropped */
  readonly counters: HandlerCounters;
  /** The limit on the connections of one key, when the handler has one */
  readonly limiter: ConnectionLimiter | undefined;
  /** Close the connections a limit gave up for newer ones, wherever they are held */
  readonly evict: (connectionIds: readonly string[]) => void;
  /** Whether the handler is stopping, when a socket handed to it is closed at once */
  readonly stopping: () => boolean;
  /** Makes the key the topics of a connection's user carry, when the handler reads who it is */
  readonly keyOf: IdentityKeyer | undefined;
}
