/**
 * Connection leases in Redis: granted up to a scope's limit, then the
 * oldest given up for a new one or the new one refused, one decision at a
 * time however many replicas ask together; a lease not renewed lapses, one
 * renewed stays, one released frees its place, and one Redis lacks is put
 * back as it is renewed, as having joined when its connection did; and
 * handlers counting their users' connections in it evict across replicas.
 *
 * Set REDIS_URL; the suite is skipped when none answers.
 */
import { createWSHandler, type WSHandler } from "@noverax/courier";
import { defineApi } from "@noverax/courier/define";
import type { PubSubAdapter, WebSocketLike } from "@noverax/courier/realtime";
import { afterEach, describe, expect, it } from "vitest";

import { createRedisConnectionLeases } from "../src/redis-connection-leases";
import { createRedisPubSub } from "../src/redis-pubsub";
import { REDIS_URL, redisAnswers, redisClients } from "./helpers/redis-clients";
import { type RedisRelay, startRelay } from "./helpers/redis-relay";

const available = await redisAnswers();
const redis = redisClients();
const adapters: PubSubAdapter[] = [];
const handlers: WSHandler[] = [];
const relays: RedisRelay[] = [];

afterEach(async () => {
  await Promise.all(handlers.splice(0).map((handler) => handler.destroy({ timeoutMs: 200 })));
  await Promise.all(adapters.splice(0).map((adapter) => adapter.disconnect({ timeoutMs: 500 })));
  await redis.end();
  for (const relay of relays.splice(0)) await relay.close();
});

const evictOldest = { max: 2, onExceed: "evict-oldest" } as const;
const reject = { max: 2, onExceed: "reject" } as const;
/* Two milliseconds on, so leases taken one after another joined at different
   moments of Redis's clock: the oldest is told by its time, not by its id. */
const aMomentLater = () => new Promise((resolve) => setTimeout(resolve, 2));

function store(ttlMs?: number) {
  return createRedisConnectionLeases({
    redis: redis.client(),
    prefix: redis.prefix,
    ...(ttlMs === undefined ? {} : { ttlMs }),
  });
}

describe.skipIf(!available)("createRedisConnectionLeases", { timeout: 20_000 }, () => {
  it("grants leases up to the limit, then gives up the oldest for each new one", async () => {
    const leases = store();

    expect(await leases.acquire("key:a", "c1", evictOldest)).toEqual({ admitted: true, evict: [] });
    await aMomentLater();
    expect(await leases.acquire("key:a", "c2", evictOldest)).toEqual({ admitted: true, evict: [] });
    await aMomentLater();
    expect(await leases.acquire("key:a", "c3", evictOldest)).toEqual({
      admitted: true,
      evict: ["c1"],
    });
    expect(await leases.acquire("key:b", "c4", evictOldest)).toEqual({ admitted: true, evict: [] });
  });

  it("refuses a new lease over the limit when the rule says to, and takes one it holds again", async () => {
    const leases = store();
    await leases.acquire("key:a", "c1", reject);
    await leases.acquire("key:a", "c2", reject);

    expect(await leases.acquire("key:a", "c3", reject)).toEqual({ admitted: false });
    expect(await leases.acquire("key:a", "c2", reject)).toEqual({ admitted: true, evict: [] });
  });

  it("decides one at a time: of replicas asking for the last place together, one gets it", async () => {
    const replicas = Array.from({ length: 6 }, () => store());

    const grants = await Promise.all(
      replicas.map((leases, i) =>
        leases.acquire("key:last", `c${i}`, { max: 1, onExceed: "reject" }),
      ),
    );

    expect(grants.filter((grant) => grant.admitted)).toHaveLength(1);
  });

  it("lets a lease lapse unless it is renewed, and keeps one that is", async () => {
    const leases = store(2_000);
    const kept = { scope: "key:a", lease: "kept", heldMs: 0 };
    await leases.acquire("key:a", "kept", reject);
    await leases.acquire("key:a", "lapsing", reject);
    expect(await leases.acquire("key:a", "new", reject)).toEqual({ admitted: false });

    /* Asked until "lapsing" is out of time on Redis's clock, however late a
       busy machine asks, and "kept" renewed each time before. */
    await expect
      .poll(
        async () => {
          await leases.renew([kept]);
          return leases.acquire("key:a", "new", reject);
        },
        { timeout: 10_000, interval: 200 },
      )
      .toEqual({ admitted: true, evict: [] });
    await leases.renew([kept]);

    expect(await leases.acquire("key:a", "newer", reject)).toEqual({ admitted: false });
  });

  it("frees a place once a lease is released", async () => {
    const leases = store();
    await leases.acquire("key:a", "c1", reject);
    await leases.acquire("key:a", "c2", reject);

    await leases.release("key:a", "c1");

    expect(await leases.acquire("key:a", "c3", reject)).toEqual({ admitted: true, evict: [] });
  });

  it("puts back a lease it lacks as it is renewed, as having joined when its connection did", async () => {
    const leases = store();
    await leases.acquire("key:a", "lost", evictOldest);
    await redis.client().del(`${redis.prefix}key:a`);

    await leases.renew([
      { scope: "key:a", lease: "never taken", heldMs: 1_000 },
      { scope: "key:a", lease: "lost", heldMs: 60_000 },
    ]);

    expect(await leases.acquire("key:a", "new", evictOldest)).toEqual({
      admitted: true,
      evict: ["lost"],
    });
    expect(await leases.acquire("key:a", "newer", evictOldest)).toEqual({
      admitted: true,
      evict: ["never taken"],
    });
  });
});

/** A replica counting its users' connections in Redis, on a pub/sub adapter of its own. */
function replica(): WSHandler {
  const pubsub = createRedisPubSub({
    publisher: redis.client(),
    subscriber: redis.client(),
    prefix: redis.prefix,
  });
  adapters.push(pubsub);
  const handler = createWSHandler({
    pubsub,
    heartbeatIntervalMs: 60_000,
    sources: { api: defineApi({ baseURL: "https://upstream.example", endpoints: {} }) },
    onConnect: ({ auth }) => ({ userId: auth?.userId }),
    maxConnectionsPerKey: { key: (meta) => meta.userId as string | undefined, max: 2 },
    connectionLeases: store(),
  });
  handlers.push(handler);
  return handler;
}

/** A client of `userId`, with how it was closed once it is. */
async function connect(handler: WSHandler, userId: string) {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    closed: undefined as number | undefined,
    send: () => undefined,
    close(code?: number) {
      socket.closed ??= code;
      socket.readyState = 3;
      queueMicrotask(() => {
        for (const listener of listeners.get("close") ?? []) listener({ code: code ?? 1005 });
      });
    },
    addEventListener(type: string, listener: (event: never) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener as (event: unknown) => void]);
    },
  };
  const before = new Set(handler.connections.list().map((c) => c.connectionId));
  handler.handleSocket(
    socket as WebSocketLike,
    new Request("http://localhost/api/ws"),
    "203.0.113.9",
  );
  const auth = JSON.stringify({ type: "auth", v: 2, id: "a0", payload: { auth: { userId } } });
  for (const listener of listeners.get("message") ?? []) listener({ data: auth });
  await expect
    .poll(() => handler.connections.list().some((c) => !before.has(c.connectionId)), {
      timeout: 5_000,
    })
    .toBe(true);
  return socket;
}

describe.skipIf(!available)(
  "replicas counting their users' connections in Redis",
  { timeout: 20_000 },
  () => {
    it("close a user's oldest connection held by another replica, for a new one", async () => {
      const a = replica();
      const b = replica();
      await expect.poll(() => adapters.every((p) => p.stats().channels.confirmed >= 1)).toBe(true);
      const onA = await connect(a, "u1");
      await aMomentLater();
      const onB = await connect(b, "u1");
      await aMomentLater();

      const newest = await connect(b, "u1");

      await expect.poll(() => onA.closed, { timeout: 5_000 }).toBe(4409);
      expect([onB.closed, newest.closed]).toEqual([undefined, undefined]);
    });

    it("let a connection in, by the replica's own count, while Redis cannot be reached", async () => {
      const outage = await startRelay(new URL(REDIS_URL));
      relays.push(outage);
      outage.set("down");
      const handler = createWSHandler({
        heartbeatIntervalMs: 60_000,
        sources: { api: defineApi({ baseURL: "https://upstream.example", endpoints: {} }) },
        onConnect: ({ auth }) => ({ userId: auth?.userId }),
        maxConnectionsPerKey: { key: (meta) => meta.userId as string | undefined, max: 1 },
        connectionLeases: createRedisConnectionLeases({
          redis: redis.client(outage),
          prefix: redis.prefix,
        }),
      });
      handlers.push(handler);

      const first = await connect(handler, "u1");
      const second = await connect(handler, "u1");

      expect(first.closed).toBe(4409);
      expect(second.closed).toBeUndefined();
    });
  },
);
