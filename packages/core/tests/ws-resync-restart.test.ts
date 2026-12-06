/**
 * A subscription its client is told `resync` of runs anew on the server: a
 * channel leaves and joins again on handlers made anew, a push runs its
 * generator again, each with `ctx.recovered` false, so what it sends as it
 * starts — a snapshot — follows the `resync`. The pub/sub adapter coming
 * back from an outage tells every subscription so; a client that read too
 * slowly, once it has caught up, is told so of each subscription an event
 * of was dropped while it ran. One told so before it begins — while what
 * it missed is read from the log — begins after, as one that resumed
 * nothing, and its client is answered so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWSHandler } from "../src/adapter/handle-ws";
import type { WSHandler, WSHandlerConfig } from "../src/adapter/ws-types";
import { courier } from "../src/define/courier";
import type { Sources } from "../src/define/types";
import type {
  AdapterState,
  LoggedPosition,
  PubSubAdapter,
  TopicLog,
} from "../src/realtime/adapters";
import { ForbiddenError } from "../src/realtime/errors";
import { createMemoryBus, type MemoryBus } from "../src/realtime/memory-bus";
import type { WSContext } from "../src/realtime/types";
import { qualifyTopic } from "../src/realtime/ws/topic-key";
import type { WSMessage } from "../src/realtime/ws/ws-protocol";
import { _resetSourcesForTests, registerSources } from "../src/server/sources";
import { authFrame, createFakeSocket, type FakeSocket } from "./helpers/fake-socket";
import { hearing, slowReads } from "./helpers/log-adapters";

const LIMIT = 1_000;
const OVER = 10 * LIMIT;
const FEED = "api.live.feed";
const ROOM = qualifyTopic("api.live.room", { room: "a" });
const { channel } = courier();

/** One run of the feed's generator: what it read, and whether it was let go of. */
interface Run {
  readonly recovered: boolean;
  readonly signal: AbortSignal;
  released: boolean;
}

/** One join of the room: what it read, whether it left, and whether its `onJoin` is done. */
interface Join {
  readonly recovered: boolean;
  readonly signal: AbortSignal;
  left: boolean;
  settled: boolean;
}

const runs: Run[] = [];
const joins: Join[] = [];
let made = 0;
/* What a join or a run waits on before it sends its snapshot, as one reading a database does. */
let reading: Promise<void> | undefined;
/* Which handlers made, which join and which run fail, counted from 1. */
let failing: { make?: number; join?: number; run?: number } = {};
/* The values each run of the feed yields after its snapshot, as an upstream sends them. */
const upstream = new EventTarget();
const publish = (value: string): void => {
  upstream.dispatchEvent(new CustomEvent("value", { detail: value }));
};

async function* feedRun(ctx: WSContext): AsyncGenerator<string> {
  const run: Run = { recovered: ctx.recovered, signal: ctx.signal, released: false };
  runs.push(run);
  const n = runs.length;
  const values: string[] = [];
  let wake = (): void => undefined;
  const onValue = (event: Event): void => {
    values.push((event as CustomEvent<string>).detail);
    wake();
  };
  upstream.addEventListener("value", onValue);
  try {
    await reading;
    yield `snapshot ${n}`;
    while (!ctx.signal.aborted) {
      const value = values.shift();
      if (value !== undefined) {
        yield value;
        continue;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
        ctx.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  } finally {
    upstream.removeEventListener("value", onValue);
    run.released = true;
  }
}

const feed = channel.response<string>().implement(((ctx: WSContext) => {
  if (failing.run === runs.length + 1) throw new ForbiddenError(`Run ${runs.length + 1} refused`);
  return feedRun(ctx);
}) as never);

const room = channel
  .variables<{ room: string }>()
  .send<string>()
  .response<string>()
  .implement(() => {
    made++;
    if (failing.make === made) throw new ForbiddenError(`Handlers ${made} refused`);
    let mine: Join | undefined;
    let n = 0;
    return {
      onJoin: async (ctx) => {
        const join: Join = {
          recovered: ctx.recovered,
          signal: ctx.signal,
          left: false,
          settled: false,
        };
        mine = join;
        joins.push(join);
        n = joins.length;
        try {
          await reading;
          if (failing.join === n) throw new ForbiddenError(`Join ${n} refused`);
          ctx.send(`snapshot ${n}`);
        } finally {
          join.settled = true;
        }
      },
      onMessage: (ctx, message) => ctx.send(`${message} by join ${n}`),
      onLeave: () => {
        if (mine) mine.left = true;
      },
    };
  });

const handlers: WSHandler[] = [];

beforeEach(() => {
  runs.length = 0;
  joins.length = 0;
  made = 0;
  reading = undefined;
  failing = {};
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  registerSources({
    api: { options: { expose: true, groups: { live: { options: {}, room, feed } } } },
  } as Sources);
});

afterEach(async () => {
  await Promise.all(handlers.splice(0).map((handler) => handler.destroy({ timeoutMs: 100 })));
  _resetSourcesForTests();
  vi.restoreAllMocks();
});

/** A pub/sub adapter that goes away and comes back as `outage()` says: `of`, or one keeping no log. */
function flakyAdapter(of: PubSubAdapter = createMemoryBus().replica("replica")): {
  pubsub: PubSubAdapter;
  outage: () => void;
} {
  const listeners = new Set<(state: AdapterState) => void>();
  const pubsub: PubSubAdapter = {
    ...of,
    onStateChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const outage = (): void => {
    for (const listener of listeners) listener("degraded");
    for (const listener of listeners) listener("ready");
  };
  return { pubsub, outage };
}

function serve(config: WSHandlerConfig = {}): WSHandler {
  const handler = createWSHandler({
    heartbeatIntervalMs: 60_000,
    maxBufferedAmount: LIMIT,
    ...config,
  });
  handlers.push(handler);
  return handler;
}

async function open(handler: WSHandler): Promise<FakeSocket> {
  const socket = createFakeSocket();
  handler.handleSocket(socket, new Request("http://localhost/api/ws"), "203.0.113.7");
  socket.receive(authFrame());
  await expect.poll(() => socket.sent.some((m) => m.type === "auth_ok")).toBe(true);
  return socket;
}

function subscribe(socket: FakeSocket, topic: string, id: string, since?: unknown): void {
  socket.receive({
    type: "subscribe",
    id,
    topic,
    ...(topic === ROOM && { payload: { room: "a" } }),
    ...(since !== undefined && { since }),
  } as WSMessage);
}

async function confirmation(socket: FakeSocket, id: string): Promise<WSMessage> {
  await expect
    .poll(() => socket.sent.find((m) => m.type === "subscribed" && m.id === id))
    .toBeDefined();
  return socket.sent.find((m) => m.type === "subscribed" && m.id === id) as WSMessage;
}

const payloadsOf = (socket: FakeSocket) =>
  socket.sent.filter((m) => m.type === "data").map((m) => m.payload);

/** A topic's frames in order: each `data` as its payload, any other as its type. */
const framesOf = (socket: FakeSocket, topic: string) =>
  socket.sent.filter((m) => m.topic === topic).map((m) => (m.type === "data" ? m.payload : m.type));

/** What came of a topic from its `resync` on. */
const sinceResync = (socket: FakeSocket, topic: string) => {
  const frames = framesOf(socket, topic);
  return frames.slice(frames.indexOf("resync"));
};

const endOf = (socket: FakeSocket, topic: string) =>
  socket.sent.find((m) => m.type === "complete" && m.topic === topic);

describe("a push told resync", () => {
  it("runs its generator again, not recovered, after the resync, the run before let go of", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    subscribe(socket, FEED, "s1");
    await confirmation(socket, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);

    outage();

    await expect.poll(() => sinceResync(socket, FEED)).toEqual(["resync", "snapshot 2"]);
    expect(runs.map((run) => run.recovered)).toEqual([false, false]);
    expect(runs.map((run) => run.signal.aborted)).toEqual([true, false]);
    await expect.poll(() => runs[0]?.released).toBe(true);
  });

  it("ends with the error its implementation throws as it runs again", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    subscribe(socket, FEED, "s1");
    await confirmation(socket, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);
    failing = { run: 2 };

    outage();

    await expect
      .poll(() => endOf(socket, FEED))
      .toMatchObject({ id: "s1", error: { message: "Run 2 refused" } });
    expect(runs).toHaveLength(1);
    await expect.poll(() => runs[0]?.released).toBe(true);
  });
});

describe("a channel told resync", () => {
  it("leaves and joins again on handlers made anew, not recovered, after the resync", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    subscribe(socket, ROOM, "s1");
    await confirmation(socket, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);

    outage();

    await expect.poll(() => sinceResync(socket, ROOM)).toEqual(["resync", "snapshot 2"]);
    expect(made).toBe(2);
    expect(joins.map((join) => [join.recovered, join.left, join.signal.aborted])).toEqual([
      [false, true, true],
      [false, false, false],
    ]);
  });

  it("joins again once its first join has settled, when told while that runs", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    const read = Promise.withResolvers<void>();
    reading = read.promise;
    subscribe(socket, ROOM, "s1");
    await expect.poll(() => joins.length).toBe(1);

    outage();
    await expect.poll(() => framesOf(socket, ROOM)).toContain("resync");
    expect(joins).toHaveLength(1);
    read.resolve();

    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1", "snapshot 2"]);
    const frames = framesOf(socket, ROOM);
    expect(frames.indexOf("resync")).toBeLessThan(frames.indexOf("snapshot 1"));
    expect(frames).toContain("subscribed");
    expect(joins.map((join) => join.left)).toEqual([true, false]);
  });

  it("joins once more after it joins again, however often it is told meanwhile", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    subscribe(socket, ROOM, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);
    const read = Promise.withResolvers<void>();
    reading = read.promise;

    outage();
    await expect.poll(() => joins.length).toBe(2);
    outage();
    outage();
    read.resolve();

    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1", "snapshot 2", "snapshot 3"]);
    expect(framesOf(socket, ROOM).filter((frame) => frame === "resync")).toHaveLength(3);
    expect(joins.map((join) => join.left)).toEqual([true, true, false]);
    expect(made).toBe(3);
  });

  it("holds a message sent while it joins again for the join that follows", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    subscribe(socket, ROOM, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);
    const read = Promise.withResolvers<void>();
    reading = read.promise;
    outage();
    await expect.poll(() => joins.length).toBe(2);

    socket.receive({ type: "message", topic: ROOM, payload: "hello" } as WSMessage);
    read.resolve();

    await expect
      .poll(() => payloadsOf(socket))
      .toEqual(["snapshot 1", "snapshot 2", "hello by join 2"]);
  });

  it("leaves the join it is in once, and joins no more, when its client leaves meanwhile", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    subscribe(socket, ROOM, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);
    const read = Promise.withResolvers<void>();
    reading = read.promise;
    outage();
    await expect.poll(() => joins.length).toBe(2);

    socket.receive({ type: "unsubscribe", id: "u1", topic: ROOM } as WSMessage);
    await expect.poll(() => joins[1]?.left).toBe(true);
    read.resolve();

    await expect.poll(() => joins[1]?.settled).toBe(true);
    expect(payloadsOf(socket)).toEqual(["snapshot 1"]);
    expect(joins.map((join) => join.left)).toEqual([true, true]);
    expect(made).toBe(2);
  });

  it("ends with the error its join again throws, which it leaves too", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    subscribe(socket, ROOM, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);
    failing = { join: 2 };

    outage();

    await expect
      .poll(() => endOf(socket, ROOM))
      .toMatchObject({ id: "s1", error: { message: "Join 2 refused" } });
    await expect.poll(() => joins.map((join) => join.left)).toEqual([true, true]);
    expect(payloadsOf(socket)).toEqual(["snapshot 1"]);
  });

  it("ends with the error its implementation throws as it makes handlers again", async () => {
    const { pubsub, outage } = flakyAdapter();
    const socket = await open(serve({ pubsub }));
    subscribe(socket, ROOM, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);
    failing = { make: 2 };

    outage();

    await expect
      .poll(() => endOf(socket, ROOM))
      .toMatchObject({ id: "s1", error: { message: "Handlers 2 refused" } });
    expect(joins.map((join) => join.left)).toEqual([true]);
  });
});

describe("a client that read too slowly, once it has caught up", () => {
  it("is told resync of a push a value of which was dropped, which runs again", async () => {
    const handler = serve({ history: {} });
    const steady = await open(handler);
    subscribe(steady, FEED, "s1");
    const { epoch } = await confirmation(steady, "s1");
    const slow = await open(handler);
    subscribe(slow, FEED, "s2", { seq: 0, epoch });
    expect(await confirmation(slow, "s2")).toMatchObject({ recovered: true });
    await expect.poll(() => payloadsOf(slow)).toEqual(["snapshot 2"]);

    slow.bufferedAmount = OVER;
    publish("v1");
    await expect.poll(() => payloadsOf(steady)).toEqual(["snapshot 1", "v1"]);
    slow.bufferedAmount = 0;

    await expect.poll(() => sinceResync(slow, FEED)).toEqual(["resync", "snapshot 3"]);
    expect(runs.map((run) => run.recovered)).toEqual([false, true, false]);
    expect(runs.map((run) => run.signal.aborted)).toEqual([false, true, false]);
    expect(framesOf(steady, FEED)).not.toContain("resync");
  });

  it("is told resync before the next frame, and not sent the value of the run before", async () => {
    const socket = await open(serve());
    subscribe(socket, FEED, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);
    socket.bufferedAmount = OVER;
    publish("v1");
    await expect.poll(() => runs.length).toBe(1);
    await expect.poll(() => socket.sent.length).toBeGreaterThan(0);

    socket.bufferedAmount = 0;
    publish("v2");

    await expect.poll(() => sinceResync(socket, FEED)).toEqual(["resync", "snapshot 2"]);
    expect(payloadsOf(socket)).toEqual(["snapshot 1", "snapshot 2"]);
  });

  it("is told resync of a channel an event of which was dropped, which joins again", async () => {
    const handler = serve();
    const socket = await open(handler);
    subscribe(socket, ROOM, "s1");
    await expect.poll(() => payloadsOf(socket)).toEqual(["snapshot 1"]);

    socket.bufferedAmount = OVER;
    await handler.connections.broadcastToTopic(ROOM, "lost");
    socket.bufferedAmount = 0;

    await expect.poll(() => sinceResync(socket, ROOM)).toEqual(["resync", "snapshot 2"]);
    expect(socket.sent.find((m) => m.type === "resync")).toMatchObject({ seq: 1 });
    expect(joins.map((join) => join.left)).toEqual([true, false]);
  });

  it("is not told resync of an event dropped while the subscription opened", async () => {
    const handler = serve({ history: {} });
    const steady = await open(handler);
    subscribe(steady, FEED, "s1");
    const { epoch } = await confirmation(steady, "s1");
    await handler.connections.broadcastToTopic(FEED, "missed");

    const slow = await open(handler);
    const read = Promise.withResolvers<void>();
    reading = read.promise;
    slow.bufferedAmount = OVER;
    subscribe(slow, FEED, "s2", { seq: 0, epoch });
    await expect.poll(() => runs.length).toBe(2);
    slow.bufferedAmount = 0;
    read.resolve();
    expect(await confirmation(slow, "s2")).toMatchObject({ seq: 1, recovered: false });
    publish("v1");

    await expect.poll(() => payloadsOf(slow)).toEqual(["snapshot 2", "v1"]);
    expect(framesOf(slow, FEED)).not.toContain("resync");
    expect(runs).toHaveLength(2);
  });
});

describe("a subscription told resync while what it missed is read from the log", () => {
  /** Replica a of `bus`, where three events of `topic` were published since a client subscribed. */
  async function threePublished(bus: MemoryBus, topic: string) {
    const a = serve({ pubsub: bus.replica("a") });
    const first = await open(a);
    subscribe(first, topic, "s1");
    const { epoch } = await confirmation(first, "s1");
    for (const text of ["one", "two", "three"]) await a.connections.broadcastToTopic(topic, text);
    return { a, epoch };
  }

  /**
   * Subscribe on replica b from the first of three events published on
   * replica a, and while b reads the other two from the log, publish a
   * fourth, which b hears as the first of a sequence the log began anew —
   * as after it lost its events — so the subscription is told `resync`.
   */
  async function toldWhileRead(topic: string): Promise<{ again: FakeSocket; answer: WSMessage }> {
    const bus = createMemoryBus({ log: {} });
    const { a, epoch } = await threePublished(bus, topic);
    const renewals: LoggedPosition[] = [];
    const renewed = (logged: LoggedPosition): LoggedPosition => {
      const heard = { seq: logged.seq - 3, epoch: "renewed" };
      renewals.push(heard);
      return heard;
    };
    const slow = slowReads(hearing(bus.replica("b"), renewed));
    const again = await open(serve({ pubsub: slow.adapter }));

    subscribe(again, topic, "s2", { seq: 1, epoch });
    await expect.poll(() => slow.reads.count).toBe(1);
    await a.connections.broadcastToTopic(topic, "four");
    await expect.poll(() => renewals).toHaveLength(1);
    slow.release();

    return { again, answer: await confirmation(again, "s2") };
  }

  it("runs its push's generator after it, as one that resumed nothing, and answers so", async () => {
    const { again, answer } = await toldWhileRead(FEED);

    expect(answer).toMatchObject({ seq: 1, epoch: "renewed", recovered: false });
    expect(runs.map((run) => run.recovered)).toEqual([false, false]);
    expect(framesOf(again, FEED).slice(0, 4)).toEqual(["two", "three", "resync", "four"]);
    await expect.poll(() => sinceResync(again, FEED)).toContain("snapshot 2");
  });

  it("joins its channel after it, as one that resumed nothing, and answers so", async () => {
    const { again, answer } = await toldWhileRead(ROOM);

    expect(answer).toMatchObject({ seq: 1, epoch: "renewed", recovered: false });
    expect(joins.map((join) => join.recovered)).toEqual([false, false]);
    expect(framesOf(again, ROOM).slice(0, 4)).toEqual(["two", "three", "resync", "four"]);
    expect(sinceResync(again, ROOM)).toContain("snapshot 2");
  });

  it("is told nothing of a resync of what it is sent, and joins as one that resumed it", async () => {
    const bus = createMemoryBus({ log: {} });
    const { epoch } = await threePublished(bus, ROOM);
    const replica = bus.replica("b");
    const log = replica.log as TopicLog;
    let asked = 0;
    /* The log tells where the topic stands as b first follows it, and not as b catches up. */
    const position: TopicLog["position"] = (topic) =>
      ++asked === 1 ? log.position(topic) : Promise.reject(new Error("Log unreachable"));
    const { pubsub, outage } = flakyAdapter({ ...replica, log: { ...log, position } });
    const slow = slowReads(pubsub);
    const b = serve({ pubsub: slow.adapter });
    const steady = await open(b);
    subscribe(steady, ROOM, "s2");
    await confirmation(steady, "s2");
    const again = await open(b);

    subscribe(again, ROOM, "s3", { seq: 1, epoch });
    await expect.poll(() => slow.reads.count).toBe(1);
    outage();
    await expect.poll(() => payloadsOf(steady)).toEqual(["snapshot 2", "snapshot 3"]);
    slow.release();

    expect(await confirmation(again, "s3")).toMatchObject({ seq: 3, epoch, recovered: true });
    expect(framesOf(again, ROOM)).toEqual(["two", "three", "snapshot 4", "subscribed"]);
    expect(framesOf(steady, ROOM)).toContain("resync");
    expect(joins.map((join) => join.recovered)).toEqual([false, false, false, true]);
  });
});
