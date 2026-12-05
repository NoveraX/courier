import { createLogger } from "../logger";
import type { WebSocketLike } from "../realtime/adapters";
import { WS_SERVER_LIMITS } from "./ws-server-limits";
import type { WSSubscriptionEntry } from "./ws-types";

const log = createLogger("WS");

/** What a slow reader lost of its subscriptions, made good once it has caught up. */
export interface DropRepair {
  /** An event of this subscription was dropped for a slow reader */
  dropped(entry: WSSubscriptionEntry): void;
  /**
   * Make good what was lost, if the socket's buffer is under the limit
   * again: called before each frame is sent, so the `resync` goes first.
   *
   * @param topic - The topic of the frame about to be sent, if any
   * @returns Whether that topic's subscription was told `resync` just now:
   *   an event of it is of the run that came before, and reaches no one
   */
  check(topic?: string): boolean;
}

/**
 * Make good the events a slow reader lost. A subscription an event of was
 * dropped holds what may be stale, and the client cannot tell for an event
 * no topic's sequence numbers — a push's value, a channel's `send`, a
 * relayed frame. Once the socket's buffer is under the limit again — found
 * as the next frame is sent, or by a check every `DRAIN_CHECK_MS` while
 * nothing is — each such subscription is repaired: the client is told
 * `resync` and the subscription runs anew, so what its handler sends as it
 * starts follows. One lost again meanwhile is repaired again once the
 * buffer has drained again; the socket closing forgets them all.
 *
 * @param ws - The socket
 * @param maxBufferedAmount - The buffer's limit, over which events are dropped
 * @param repair - Tells a subscription's client `resync` and runs it anew;
 *   returns whether it did, the subscription still held
 * @returns The repair
 * @example
 * ```ts
 * const repairs = createDropRepair(ws, 1_048_576, resyncAndRestart);
 * repairs.dropped(entry);
 * ```
 */
export function createDropRepair(
  ws: WebSocketLike,
  maxBufferedAmount: number,
  repair: (entry: WSSubscriptionEntry) => boolean,
): DropRepair {
  const lost = new Set<WSSubscriptionEntry>();
  let watch: ReturnType<typeof setInterval> | undefined;
  /* A frame the repair sends goes out as any other, not after another repair. */
  let repairing = false;

  const stop = (): void => {
    if (watch === undefined) return;
    clearInterval(watch);
    watch = undefined;
  };

  const check = (topic?: string): boolean => {
    if (lost.size === 0 || repairing) return false;
    if (ws.readyState !== 1) {
      lost.clear();
      stop();
      return false;
    }
    if (ws.bufferedAmount > maxBufferedAmount) return false;
    stop();
    const entries = [...lost];
    lost.clear();
    let ran = false;
    repairing = true;
    try {
      for (const entry of entries) {
        try {
          if (repair(entry) && entry.topic === topic) ran = true;
        } catch (error) {
          log.warn("Failed to make good what a slow reader lost", error);
        }
      }
    } finally {
      repairing = false;
    }
    return ran;
  };

  return {
    dropped(entry) {
      lost.add(entry);
      if (watch !== undefined) return;
      watch = setInterval(() => check(), WS_SERVER_LIMITS.DRAIN_CHECK_MS);
      /* A Node process is not kept running for it. */
      (watch as { unref?: () => void }).unref?.();
    },
    check,
  };
}
