import { createLogger } from "../../logger";
import { describeFailure, type StreamFailure } from "../../realtime/describe-failure";
import type { WSSocketContext } from "../ws-context";
import { closeSubscriptionEntry, holdSubscription } from "../ws-dispatch-helpers";
import { sendSubscriptionEnd } from "../ws-subscription-end";
import type { SubscriptionOpening, WSSubscriptionEntry } from "../ws-types";
import { enter, type Join, type JoinedSubscription, joinOf, leave } from "./channel-join";
import { reportHandlerFailure } from "./report-handler-failure";

const log = createLogger("WS");

/**
 * Start a bidirectional channel subscription (server ↔ client).
 * Creates the channel handlers via factory, registers subscription with onMessage,
 * then awaits onJoin. If onJoin throws, the subscription is rolled back.
 *
 * `onLeave` runs once for each `onJoin` called — one that threw, or is
 * still running, too. A subscription ended while it opens — the client left
 * it, or subscribed to the topic again, while what it missed was read or
 * `onJoin` ran — is done with: one ended before it joined runs neither,
 * what an `onJoin` it outlived sends or refuses is said to no one, the
 * refusal logged, and nothing it does reaches the subscription that took
 * its place.
 *
 * Told to start over — its topic's sequence broke, or a frame of it was
 * dropped for a slow reader — the subscription leaves and joins again: the
 * join's `ctx.signal` fires and its `onLeave` runs, then `onJoin` runs on
 * handlers the channel's implementation makes anew, with `ctx.recovered`
 * false, so what it sends follows the client's `resync`. One told so
 * before it joins — while what it missed is read — joins after, as one
 * that resumed nothing: `ctx.recovered` false, and its client answered
 * `recovered: false`. One told so while its first `onJoin` runs joins
 * again once that has settled; told so again while it joins again, once
 * more after, however many times. A message the client sends meanwhile
 * waits for the join that follows.
 *
 * Error handling:
 * - Factory init throws → rethrown, no subscription registered
 * - onJoin throws → this subscription let go of, error rethrown so the outer
 *   `handleSubscribe` catch can close Studio's record of it and send the
 *   single error message to the client.
 * - onJoin, or the factory, throws as it joins again → the subscription
 *   ends with the error
 * - onMessage throws → error sent to client for this topic; the channel goes on
 * - onLeave throws → logged, does not block cleanup
 * - ctx.send / ctx.broadcast of a value the response schema refuses → thrown
 *   where it was called, and nothing is sent
 *
 * @param ctx - Per-connection socket context
 * @param topic - Qualified topic string (e.g. 'api.chat.room#{"room":"a"}')
 * @param endpoint - Channel endpoint function (ChannelHandlers factory)
 * @param variables - Validated subscription variables
 * @param opening - Its subscribe's id, the response schema everything it
 *   sends is held to, what it was authorized as, Studio's record of it, and
 *   what sends it what it missed
 * @returns Whether the subscription is still open once it has joined: false
 *   when it was ended meanwhile — the client left it or subscribed again, or
 *   the channel closed it in `onJoin` — and has nothing more to say
 */
export async function startChannel(
  ctx: WSSocketContext,
  topic: string,
  endpoint: unknown,
  variables: unknown,
  opening: SubscriptionOpening = {},
): Promise<boolean> {
  const { subscribeId, authorized, record, resume = () => false, resynced } = opening;
  /* Fires once the subscription is over: left, made again, its connection closed, or closed. */
  const over = new AbortController();
  let recovered = false;
  /* Its first onJoin has settled: a restart asked for while it ran waits for that. */
  let opened = false;
  /* A restart is asked for: the join running now, if any, is followed by another. */
  let asked = false;
  let rejoining: Promise<void> | undefined;

  /* The subscription ends: the client is told why, Studio's record closes, and it is let go of. */
  const end = (failure?: StreamFailure): void => {
    over.abort();
    sendSubscriptionEnd(ctx, topic, subscribeId, failure);
    closeSubscriptionEntry(ctx, record, failure ? "error" : "complete");
    void ctx.topicManager.release(ctx.connectionId, entry);
  };
  const subscription: JoinedSubscription = { ctx, topic, endpoint, variables, opening, end };

  let current: Join;
  try {
    current = joinOf(subscription, () => recovered);
  } catch (error) {
    // Thrown on so the subscribe flow refuses the subscription once.
    log.warn("Channel handler init failed", error);
    throw error;
  }

  /* Leave, and join again on handlers made anew. */
  const rejoin = async (): Promise<void> => {
    asked = false;
    await leave(current);
    if (over.signal.aborted) return;
    let next: Join;
    try {
      next = joinOf(subscription, () => false);
    } catch (error) {
      log.warn("Channel handler init failed", error);
      end(describeFailure(error, "Subscription failed"));
      return;
    }
    current = next;
    try {
      await enter(subscription, next);
    } catch (error) {
      if (!next.ended.signal.aborted) end(describeFailure(error, "Subscription failed"));
    }
  };

  /* One join again at a time, and another after it while one was asked for meanwhile. */
  const rejoinWhileAsked = (): void => {
    rejoining = rejoin()
      .catch((error: unknown) => log.warn("Channel failed to join again", error))
      .finally(() => {
        rejoining = undefined;
        if (asked && !over.signal.aborted) rejoinWhileAsked();
      });
  };

  const entry: WSSubscriptionEntry = {
    topic,
    authorized,
    record,
    cleanup: async () => {
      over.abort();
      await leave(current);
    },
    onMessage: async (payload) => {
      /* Sent while it joins again, a message waits for that, as one sent while it first joins does. */
      while (rejoining !== undefined) await rejoining;
      if (over.signal.aborted) return;
      const join = current;
      try {
        await join.handlers.onMessage(join.ctx, payload);
      } catch (error) {
        reportHandlerFailure(ctx, topic, error, {
          refusal: "message refused",
          fault: "onMessage failed",
        });
        ctx.sendMessage({ type: "error", topic, error: describeFailure(error, "Handler error") });
      }
    },
    get begun() {
      return current.joined;
    },
    restart: () => {
      if (over.signal.aborted) return;
      /* Not joined yet, it joins after the `resync`, as one that resumed nothing. */
      if (!current.joined) {
        recovered = false;
        resynced?.();
        return;
      }
      asked = true;
      if (opened && rejoining === undefined) rejoinWhileAsked();
    },
  };
  holdSubscription(ctx, entry);

  /* Registered first, then sent what it missed once the adapter has taken the topic: a live
     event that comes meanwhile follows it. */
  recovered = await resume();
  /* Ended while that was read, it never joins, and so has nothing to leave. */
  if (over.signal.aborted) return false;

  try {
    await enter(subscription, current);
  } catch (error) {
    if (over.signal.aborted) return false;
    await ctx.topicManager.release(ctx.connectionId, entry);
    // Rethrow so handleSubscribe's outer catch closes Studio's record and
    // sends the error to the client. Sending here as well would duplicate
    // the error frame.
    throw error;
  }
  opened = true;
  if (asked && !over.signal.aborted) rejoinWhileAsked();
  return !over.signal.aborted;
}
