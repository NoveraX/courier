import { createLogger } from "../../logger";
import { checkResponse } from "../../realtime/check-response";
import { describeFailure } from "../../realtime/describe-failure";
import { eventsOf } from "../../realtime/implementation";
import type { WSContext } from "../../realtime/types";
import { unqualifyTopic } from "../../realtime/ws/topic-key";
import { abortableEvents } from "../../utils/abortable-events";
import type { WSSocketContext } from "../ws-context";
import { closeSubscriptionEntry, holdSubscription } from "../ws-dispatch-helpers";
import { sendSubscriptionEnd } from "../ws-subscription-end";
import type { SubscriptionOpening, WSSubscriptionEntry } from "../ws-types";
import { emitChannelMessage } from "./emit-channel-message";
import { reportHandlerFailure } from "./report-handler-failure";

const log = createLogger("WS");

/** One run of a push's generator: what ends it, and what it yields. */
interface Run {
  readonly ended: AbortController;
  readonly events: AsyncIterable<unknown>;
}

/**
 * Start a push-only async generator subscription (server → client).
 * Iterates the endpoint's async generator and sends each yielded value
 * as a data message to the client. Registers subscription in topicManager;
 * once its generator has finished, it lets go of that subscription alone,
 * not of one the client made to the same topic since.
 *
 * Told to start over — its topic's sequence broke, or a value of it was
 * dropped for a slow reader — the subscription closes its generator, whose
 * `ctx.signal` fires, and runs the endpoint's generator again with
 * `ctx.recovered` false: what it yields first, a snapshot, follows the
 * client's `resync`. One told so before its generator runs — while what it
 * missed is read — runs it after, as one that resumed nothing:
 * `ctx.recovered` false, and its client answered `recovered: false`.
 *
 * @param ctx - Per-connection socket context
 * @param topic - Qualified topic string (e.g. 'api.chat.feed#{"room":"a"}')
 * @param endpoint - Push endpoint function (async generator factory)
 * @param variables - Validated subscription variables
 * @param opening - Its subscribe's id, the response schema every value is
 *   held to, what it was authorized as, Studio's record of it, and what
 *   sends it what it missed
 * @returns Whether the subscription is still open: false when it was ended
 *   while what it missed was sent — the client left it, or subscribed again
 */
export async function startPush(
  ctx: WSSocketContext,
  topic: string,
  endpoint: unknown,
  variables: unknown,
  opening: SubscriptionOpening = {},
): Promise<boolean> {
  const {
    subscribeId,
    responseSchema,
    authorized,
    record,
    resume = () => false,
    resynced,
  } = opening;
  const baseTopic = unqualifyTopic(topic).baseTopic;
  /* Fires once the subscription is over: left, made again, its connection closed, or finished. */
  const over = new AbortController();
  let recovered = false;
  let begun = false;

  const runOf = (recoveredOf: () => boolean): Run => {
    const ended = new AbortController();
    const wsCtx: WSContext = {
      topic,
      variables,
      connectionId: ctx.connectionId,
      get meta() {
        return ctx.meta;
      },
      signal: ended.signal,
      get recovered() {
        return recoveredOf();
      },
    };
    return { ended, events: eventsOf(endpoint, wsCtx, baseTopic) };
  };

  let current: Run;
  try {
    current = runOf(() => recovered);
  } catch (error) {
    /* Thrown on so the subscribe flow refuses the subscription; answering
       here as well left the client told both "failed" and "subscribed". */
    log.warn("Push handler init failed", error);
    throw error;
  }

  /* The subscription ends with its generator: the client is told why, and Studio's record closes. */
  const finish = (error?: unknown): void => {
    over.abort();
    sendSubscriptionEnd(
      ctx,
      topic,
      subscribeId,
      error === undefined ? undefined : describeFailure(error, "Subscription failed"),
    );
    closeSubscriptionEntry(ctx, record, error === undefined ? "complete" : "error");
  };

  /* The wait ends when the run does, and the handler's signal fires, so a
     generator waiting on an event that never comes does not keep its timers
     and upstream subscriptions after the client left — a flag read after
     the next yield would never be read. */
  const iterate = async (run: Run): Promise<void> => {
    try {
      for await (const yielded of abortableEvents(run.events, run.ended.signal)) {
        const value = responseSchema ? await checkResponse(responseSchema, yielded) : yielded;
        if (run.ended.signal.aborted) return;
        ctx.sendMessage({ type: "data", topic, payload: value });
        emitChannelMessage(ctx, record, value, "data");
      }
      if (!run.ended.signal.aborted) finish();
    } catch (error) {
      reportHandlerFailure(ctx, topic, error, {
        refusal: "subscription ended",
        fault: "Push generator failed",
      });
      if (!run.ended.signal.aborted) finish(error);
    }
  };

  /* A run another took the place of lets go of nothing: the subscription goes on. */
  const go = (run: Run): void => {
    iterate(run)
      .catch((err: unknown) => log.warn("Push generator failed", err))
      .finally(() => {
        if (current === run) void ctx.topicManager.release(ctx.connectionId, entry);
      });
  };

  const entry: WSSubscriptionEntry = {
    topic,
    authorized,
    record,
    cleanup: () => {
      over.abort();
      current.ended.abort();
    },
    get begun() {
      return begun;
    },
    restart: () => {
      if (over.signal.aborted) return;
      /* Not begun yet, it begins after the `resync`, as one that resumed nothing. */
      if (!begun) {
        recovered = false;
        resynced?.();
        return;
      }
      current.ended.abort();
      let next: Run;
      try {
        next = runOf(() => false);
      } catch (error) {
        reportHandlerFailure(ctx, topic, error, {
          refusal: "subscription ended",
          fault: "Push handler init failed",
        });
        finish(error);
        void ctx.topicManager.release(ctx.connectionId, entry);
        return;
      }
      current = next;
      go(next);
    },
  };
  holdSubscription(ctx, entry);
  /* Registered first, then sent what it missed once the adapter has taken the topic: a live
     event that comes meanwhile follows it. */
  recovered = await resume();

  /* Ended meanwhile, its generator is closed before it runs. */
  begun = !over.signal.aborted;
  go(current);
  return !over.signal.aborted;
}
