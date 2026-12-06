/**
 * A replica's pub/sub adapter as a test has it go wrong: its subscriber
 * hearing only what a test lets through, as one whose connection dropped
 * would, or its log's reads waiting until the test lets them go on.
 */
import type { LoggedPosition, PubSubAdapter, TopicLog } from "../../src/realtime/adapters";

/**
 * A replica's adapter whose subscriber hears what `hear` lets through, as
 * one whose connection dropped would: each logged event at the position
 * `hear` gives it, or not at all where it gives none.
 *
 * @param pubsub - The replica's adapter
 * @param hear - Where the subscriber hears a logged event, if at all
 * @returns The adapter
 * @example
 * ```ts
 * const lossy = hearing(bus.replica("b"), (logged) => (logged.seq === 2 ? undefined : logged));
 * ```
 */
export function hearing(
  pubsub: PubSubAdapter,
  hear: (logged: LoggedPosition) => LoggedPosition | undefined,
): PubSubAdapter {
  return {
    ...pubsub,
    subscribe: (topic, handler) =>
      pubsub.subscribe(topic, (message, logged) => {
        const heard = logged && hear(logged);
        if (!logged || heard) handler(message, heard);
      }),
  };
}

/** A replica's adapter whose log's reads wait, how many it was asked for, and what lets them go on. */
export interface SlowReads {
  readonly adapter: PubSubAdapter;
  readonly reads: { count: number };
  /** Let every read go on, those asked for later too */
  readonly release: () => void;
}

/**
 * A replica's adapter whose log's reads wait for `release`, counting them.
 *
 * @param pubsub - The replica's adapter, which keeps a log
 * @returns The adapter, its reads, and what lets them go on
 * @example
 * ```ts
 * const slow = slowReads(bus.replica("b"));
 * await expect.poll(() => slow.reads.count).toBe(1);
 * slow.release();
 * ```
 */
export function slowReads(pubsub: PubSubAdapter): SlowReads {
  const log = pubsub.log as TopicLog;
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads = { count: 0 };
  const adapter: PubSubAdapter = {
    ...pubsub,
    log: {
      ...log,
      read: async (topic, from, upTo) => {
        reads.count++;
        await released;
        return log.read(topic, from, upTo);
      },
    },
  };
  return { adapter, reads, release: () => release() };
}
