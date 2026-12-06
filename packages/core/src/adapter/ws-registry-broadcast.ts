import { encodeMessage } from "../realtime/ws/ws-protocol";
import type { RegistryEntry } from "./ws-registry-types";
import { BATCH_SIZE, type TopicFanout, yieldTick } from "./ws-topic-fanout";
import type { TopicHistory } from "./ws-topic-history";
import type { TopicPosition, TopicSequences } from "./ws-topic-sequences";
import type { ServerTopicManager } from "./ws-topics";

/** What a broadcast reaches: the live connections, and who is subscribed to what. */
export interface BroadcastTargets {
  readonly entries: ReadonlyMap<string, RegistryEntry>;
  readonly topicManager: ServerTopicManager | undefined;
  /** What sends each topic's events to its subscribers, in the order of their numbers */
  readonly fanout: TopicFanout;
  /** The numbers of each topic's events */
  readonly sequences: TopicSequences;
  /** The events kept to resume subscriptions from, when the handler keeps history */
  readonly history: TopicHistory | undefined;
}

/** Counts the frames a broadcast has sent, yielding after every batch. */
interface Batch {
  sent: number;
}

async function deliver(
  entries: ReadonlyMap<string, RegistryEntry>,
  ids: readonly string[],
  encoded: string,
  exclude: string | undefined,
  batch: Batch,
  topic?: string,
): Promise<void> {
  for (const id of ids) {
    if (id !== exclude) entries.get(id)?.sendEncoded(encoded, topic);
    if (++batch.sent % BATCH_SIZE === 0) await yieldTick();
  }
}

/**
 * Send a data frame to every connection, one batch at a time: a notice,
 * which no topic's sequence numbers.
 *
 * @param targets - The connections
 * @param data - The payload
 * @param exclude - A connection left out
 * @returns Resolves once every connection was sent the frame
 *
 * @example
 * await broadcastToAll(targets, { notice: "maintenance at noon" });
 */
export async function broadcastToAll(
  targets: BroadcastTargets,
  data: unknown,
  exclude?: string,
): Promise<void> {
  const encoded = encodeMessage({ type: "data", payload: data });
  const snapshot = new Map(targets.entries);
  await deliver(snapshot, [...snapshot.keys()], encoded, exclude, { sent: 0 });
}

/**
 * Send an event of a topic to every connection subscribed to it: it takes
 * the next number of the topic's sequence, the same for every subscriber,
 * and the one left out, when it is a subscriber, is sent `skip` with it.
 *
 * @param targets - The connections, their subscriptions and the topics' sequences
 * @param topic - The qualified topic
 * @param data - The payload
 * @param exclude - A connection left out
 * @returns Resolves once every subscriber was sent the frame
 *
 * @example
 * await broadcastToTopic(targets, 'api.chat.room#{"room":"a"}', { text: "hi" });
 */
export async function broadcastToTopic(
  targets: BroadcastTargets,
  topic: string,
  data: unknown,
  exclude?: string,
): Promise<void> {
  const subscriberIds = targets.topicManager?.subscribers(topic);
  /* A topic held for a subscriber that left has its events numbered and kept all the same. */
  if (!subscriberIds?.size && !targets.sequences.has(topic)) return;
  const position = targets.sequences.next(topic);
  const encoded = encodeMessage({ type: "data", topic, payload: data, seq: position.seq });
  targets.history?.record(topic, position.seq, encoded);
  await deliverToTopic(targets, topic, position, encoded, exclude);
}

/**
 * Send a frame of a topic's sequence — an event, numbered — to every
 * subscriber the topic has now, as such, once the topic's events before it
 * were sent: one resuming holds it until what it missed is sent; the one
 * left out, when it is a subscriber, is sent `skip` with the number
 * instead, in its turn, so its count stays whole.
 *
 * @param targets - The connections and their subscriptions
 * @param topic - The qualified topic
 * @param position - The event's number, and the epoch of the sequence it belongs to
 * @param encoded - The event's frame
 * @param exclude - A connection left out
 * @returns Resolves once every subscriber was sent it
 * @example
 * ```ts
 * await deliverToTopic(targets, topic, { seq: 42, epoch: "k2m9x" }, frame, senderId);
 * ```
 */
export async function deliverToTopic(
  targets: BroadcastTargets,
  topic: string,
  position: TopicPosition,
  encoded: string,
  exclude: string | undefined,
): Promise<void> {
  const subscriberIds = targets.topicManager?.subscribers(topic);
  if (!subscriberIds?.size) return;
  await targets.fanout.deliver(topic, subscriberIds, position, encoded, exclude);
}

/**
 * Send a data frame on every qualified topic of an endpoint, each on its
 * own topic: a notice, which no topic's sequence numbers — the sender
 * cannot know the qualified topics other replicas hold.
 *
 * @param targets - The connections and their subscriptions
 * @param baseTopic - The endpoint's topic, e.g. `"api.chat.room"`
 * @param data - The payload
 * @param exclude - A connection left out
 * @returns Resolves once every subscriber of every qualified topic was sent the frame
 *
 * @example
 * await broadcastToBaseTopic(targets, "api.chat.room", { text: "to all rooms" });
 */
export async function broadcastToBaseTopic(
  targets: BroadcastTargets,
  baseTopic: string,
  data: unknown,
  exclude?: string,
): Promise<void> {
  const qualifiedTopics = targets.topicManager?.topicsByBase(baseTopic);
  if (!qualifiedTopics?.size) return;
  const batch: Batch = { sent: 0 };
  for (const topic of [...qualifiedTopics]) {
    const subscriberIds = targets.topicManager?.subscribers(topic);
    if (!subscriberIds?.size) continue;
    const encoded = encodeMessage({ type: "data", topic, payload: data });
    await deliver(targets.entries, [...subscriberIds], encoded, exclude, batch, topic);
  }
}

/**
 * Tell every subscription of every topic this replica counts that its
 * sequence may have missed events — the pub/sub adapter was away, and no
 * log keeps what it missed — letting go of the history kept of each, so
 * nothing from before is resumed; and run each anew.
 *
 * @param targets - The connections, their subscriptions and the topics' sequences
 * @example
 * ```ts
 * resyncEvery(targets);
 * ```
 */
export function resyncEvery(targets: BroadcastTargets): void {
  for (const topic of [...targets.sequences.topics()]) {
    targets.history?.drop(topic);
    resyncTopic(targets, topic, targets.sequences.position(topic));
  }
}

/**
 * Tell each subscription of a topic on this replica that the topic's
 * sequence goes on from `position` and that what it holds may be stale —
 * events before it never reached it — and run it anew: its channel leaves
 * and joins again, its generator runs again, its relay subscribes upstream
 * again, and what that sends as it starts, a snapshot, follows the
 * `resync`. One still opening begins after it, as one that resumed nothing;
 * one whose resumption sends what the `resync` is about is told nothing.
 *
 * @param targets - The connections and their subscriptions
 * @param topic - The qualified topic
 * @param position - Where its sequence goes on from
 * @example
 * ```ts
 * resyncTopic(targets, topic, { seq: 41, epoch: "k2m9x" });
 * ```
 */
export function resyncTopic(
  targets: BroadcastTargets,
  topic: string,
  position: TopicPosition,
): void {
  const frame = resyncFrame(topic, position);
  for (const id of [...(targets.topicManager?.subscribers(topic) ?? [])]) {
    const told = targets.entries.get(id)?.sendTopicEvent(topic, position, frame, "control");
    if (told) targets.topicManager?.get(id, topic)?.restart?.();
  }
}

/**
 * The `resync` of a topic whose sequence goes on from `position`.
 *
 * @param topic - The qualified topic
 * @param position - Where its sequence goes on from
 * @returns The frame, encoded
 * @example
 * ```ts
 * resyncFrame(topic, { seq: 41, epoch: "k2m9x" }); // '{"type":"resync",…}'
 * ```
 */
export function resyncFrame(topic: string, position: TopicPosition): string {
  return encodeMessage({ type: "resync", topic, ...position });
}
