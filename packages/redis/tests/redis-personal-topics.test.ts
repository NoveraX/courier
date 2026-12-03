/**
 * A channel keyed by its subscriber's user, on replicas whose Redis adapters
 * keep the log: each of a user's connections, whichever replica holds it, is
 * on one topic, which `connections.topicOf()` names on a replica that holds
 * none of them; its events are numbered alike and resumed from the log on
 * another replica, never on another user's subscription; and the user's id
 * is in no channel Redis carries and no key it keeps.
 *
 * Set REDIS_URL; the suite is skipped when none answers.
 */
import { createHash, createHmac } from "node:crypto";
import { createWSHandler, type WSHandler } from "@noverax/courier";
import { courier, defineApi } from "@noverax/courier/define";
import type { PubSubAdapter, WebSocketLike } from "@noverax/courier/realtime";
import { afterEach, describe, expect, it } from "vitest";

import { createRedisPubSub } from "../src/redis-pubsub";
import { redisAnswers, redisClients } from "./helpers/redis-clients";

const SECRET = "0123456789abcdef0123456789abcdef";
/* Ids no key or channel name would hold by chance. */
const ADA = "user-ada-5e0c71";
const BOB = "user-bob-93d2aa";
const INBOX = "api.inbox";

const { channel } = courier();
const inbox = channel
  .response<string>()
  .topic((_, connection) => connection.identity)
  .implement(async function* (ctx) {
    await new Promise((ended) => ctx.signal.addEventListener("abort", ended));
  });
const api = defineApi({ expose: true, baseURL: "https://upstream.example", endpoints: { inbox } });

const available = await redisAnswers();
const redis = redisClients();
const adapters: PubSubAdapter[] = [];
const handlers: WSHandler[] = [];

afterEach(async () => {
  await Promise.all(handlers.splice(0).map((handler) => handler.destroy({ timeoutMs: 200 })));
  await Promise.all(adapters.splice(0).map((adapter) => adapter.disconnect({ timeoutMs: 500 })));
  await redis.end();
});

/** A replica: a handler that reads its connections' users, on an adapter with a log. */
function replica() {
  const pubsub = createRedisPubSub({
    publisher: redis.client(),
    subscriber: redis.client(),
    prefix: redis.prefix,
    log: {},
  });
  adapters.push(pubsub);
  const handler = createWSHandler({
    pubsub,
    cluster: { secret: SECRET },
    heartbeatIntervalMs: 60_000,
    sources: { api },
    onConnect: ({ auth }) => ({ userId: auth?.userId }),
    identity: (meta) => meta.userId as string | undefined,
  });
  handlers.push(handler);
  return { handler, pubsub };
}

type Frame = Record<string, unknown>;

function open(handler: WSHandler, user: string) {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    sent: [] as Frame[],
    send(data: string) {
      socket.sent.push(JSON.parse(data) as Frame);
    },
    close() {
      socket.readyState = 3;
    },
    addEventListener(type: string, listener: (event: never) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener as (event: unknown) => void]);
    },
    receive(frame: Frame) {
      for (const listener of listeners.get("message") ?? [])
        listener({ data: JSON.stringify(frame) });
    },
  };
  handler.handleSocket(
    socket as WebSocketLike,
    new Request("http://localhost/api/ws"),
    "203.0.113.9",
  );
  /* Its first frame is auth, as a Courier client's is, signed in as the user. */
  socket.receive({ type: "auth", v: 2, id: "a0", payload: { auth: { userId: user } } });
  return socket;
}

type Socket = ReturnType<typeof open>;

/** Subscribe as a client does: to the endpoint, or to the topic it was served on, with a position. */
async function subscribe(socket: Socket, asked = INBOX, since?: unknown): Promise<Frame> {
  socket.receive({ type: "subscribe", id: "s1", topic: asked, ...(since ? { since } : {}) });
  await expect.poll(() => socket.sent.find((m) => m.type === "subscribed")).toBeDefined();
  return socket.sent.find((m) => m.type === "subscribed") as Frame;
}

/* Every channel the replica asked for, confirmed by Redis: what is published from now on reaches it. */
async function hearing(pubsub: PubSubAdapter): Promise<void> {
  await expect
    .poll(() => {
      const { wanted, confirmed } = pubsub.stats().channels;
      return wanted > 0 && wanted === confirmed;
    })
    .toBe(true);
}

const eventsOf = (socket: Socket) =>
  socket.sent
    .filter((m) => m.type === "data" && m.seq !== undefined)
    .map((m) => [m.seq, m.payload]);

const keyOf = (user: string) =>
  createHmac("sha256", SECRET).update(`courier:ws:identity:${user}`).digest("hex");

describe.skipIf(!available)(
  "a user's own topic, on replicas whose Redis adapters keep the log",
  { timeout: 20_000 },
  () => {
    it("has each of the user's connections on every replica, reached from one that holds none", async () => {
      const [a, b, c] = [replica(), replica(), replica()];
      const [adaOnA, adaOnB, bobOnA] = [
        open(a.handler, ADA),
        open(b.handler, ADA),
        open(a.handler, BOB),
      ];
      const served = await subscribe(adaOnA);
      await subscribe(adaOnB);
      await subscribe(bobOnA);
      await Promise.all([hearing(a.pubsub), hearing(b.pubsub)]);

      const ada = await c.handler.connections.topicOf(INBOX, { identity: ADA });
      const bob = await c.handler.connections.topicOf(INBOX, { identity: BOB });
      for (const text of ["one", "two"]) await c.handler.connections.broadcastToTopic(ada, text);
      await c.handler.connections.broadcastToTopic(bob, "for bob");

      expect(ada).toBe(served.topic);
      expect(ada).toBe(`${INBOX}#"${keyOf(ADA)}"`);
      await expect.poll(() => eventsOf(bobOnA)).toEqual([[1, "for bob"]]);
      for (const socket of [adaOnA, adaOnB]) {
        await expect
          .poll(() => eventsOf(socket))
          .toEqual([
            [1, "one"],
            [2, "two"],
          ]);
      }
    });

    it("resumes the user's subscription from the log on another replica, and no one else's", async () => {
      const [a, b] = [replica(), replica()];
      const first = open(a.handler, ADA);
      const { topic, epoch } = await subscribe(first);
      await hearing(a.pubsub);
      for (const text of ["one", "two", "three"])
        await a.handler.connections.broadcastToTopic(String(topic), text);
      await expect.poll(() => eventsOf(first)).toHaveLength(3);

      const again = open(b.handler, ADA);
      const resumed = await subscribe(again, String(topic), { seq: 1, epoch });
      const bob = open(b.handler, BOB);
      const refused = await subscribe(bob, String(topic), { seq: 1, epoch });

      expect(resumed).toMatchObject({ topic, seq: 3, epoch, recovered: true });
      expect(eventsOf(again)).toEqual([
        [2, "two"],
        [3, "three"],
      ]);
      expect(refused.topic).toBe(`${INBOX}#"${keyOf(BOB)}"`);
      expect(refused).toMatchObject({ recovered: false });
      expect(eventsOf(bob)).toEqual([]);
    });

    it("keeps the user's id out of every channel Redis carries and every key it keeps", async () => {
      const a = replica();
      const socket = open(a.handler, ADA);
      const { topic } = await subscribe(socket);
      await hearing(a.pubsub);
      await a.handler.connections.broadcastToTopic(String(topic), "kept in the log");
      await expect.poll(() => eventsOf(socket)).toHaveLength(1);

      const reader = redis.client();
      const channels = (await reader.pubsub("CHANNELS", `${redis.prefix}*`)) as string[];
      const keys = await reader.keys(`${redis.prefix}*`);

      /* The channel is the topic, the user's key in it; the log's keys hold a digest of the topic. */
      expect(channels).toContain(`${redis.prefix}${INBOX}#"${keyOf(ADA)}"`);
      expect(
        keys.some((key) => key.includes(createHash("sha1").update(String(topic)).digest("hex"))),
      ).toBe(true);
      expect([...channels, ...keys].filter((name) => name.includes(ADA))).toEqual([]);
    });
  },
);
