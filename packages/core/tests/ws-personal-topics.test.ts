/**
 * A channel keyed by its subscriber's user, `.topic((_, connection) =>
 * connection.identity)`: each user's connections share one topic, on every
 * replica, named by an HMAC of who they are under the cluster's secret —
 * never the user, whatever the client asks for — and composed with the
 * variables as any key is. A connection of no one is refused with 4401, a
 * handler that reads no user fails the subscription as the server's fault,
 * and one with replicas but no secret is not made. The topic is a topic:
 * fanned out over the replicas' adapter, logged and resumed on any replica;
 * the client follows whoever it signs in as, over its socket or over HTTP.
 * Where no handler admits a connection, each subscription is a user of its own.
 */
import { createHmac } from "node:crypto";
import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWSHandler } from "../src/adapter/handle-ws";
import type { WSHandler, WSHandlerConfig } from "../src/adapter/ws-types";
import { courier } from "../src/define/courier";
import type { Sources } from "../src/define/types";
import type { PubSubAdapter } from "../src/realtime/adapters";
import { createMemoryBus } from "../src/realtime/memory-bus";
import { qualifyTopic } from "../src/realtime/ws/topic-key";
import { createWSConnection } from "../src/realtime/ws/ws-connection";
import type { WSMessage } from "../src/realtime/ws/ws-protocol";
import type { WSConnection } from "../src/realtime/ws/ws-types";
import { _resetSourcesForTests, registerSources } from "../src/server/sources";
import { executeDirectWSPush } from "../src/transport/in-process/ws-push";
import { authFrame, createFakeSocket, type FakeSocket } from "./helpers/fake-socket";
import { entryTo } from "./helpers/http-entry";
import { socketsTo } from "./helpers/socket-pair";

const SECRET = "0123456789abcdef0123456789abcdef";
const INBOX = "api.live.inbox";
const ROOM = "api.live.room";
const FAST = { initialMs: 5, maxMs: 5, jitter: false };

const started: { topic: string; user: unknown }[] = [];
const { channel } = courier();
/* Each user's notifications: nothing is sent as it joins; what the server publishes reaches it. */
const inbox = channel
  .response<string>()
  .topic((_, connection) => connection.identity)
  .implement(async function* (ctx) {
    started.push({ topic: ctx.topic, user: ctx.meta.userId });
    await new Promise((ended) => ctx.signal.addEventListener("abort", ended));
  });
/* Each user's drafts in a room: keyed by the room and the user together. */
const room = channel
  .variables<{ room: string }>()
  .topic((v, connection) => ({ room: v.room, user: connection.identity }))
  .send<string>()
  .response<string>()
  .implement(() => ({ onMessage: (ctx, text) => ctx.broadcast(ctx.topic, text) }));

const keyOf = (user: string) =>
  createHmac("sha256", SECRET).update(`courier:ws:identity:${user}`).digest("hex");
const inboxOf = (user: string) => qualifyTopic(INBOX, keyOf(user));

let warned: string[] = [];
const handlers: WSHandler[] = [];
const connections: WSConnection[] = [];
let places = 0;

beforeEach(() => {
  started.length = 0;
  warned = [];
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warned.push(format(...args));
  });
  vi.stubEnv("NO_COLOR", "1");
  registerSources({
    api: { options: { expose: true, groups: { live: { options: {}, inbox, room } } } },
  } as Sources);
});

afterEach(async () => {
  for (const connection of connections.splice(0)) connection.close();
  await Promise.all(handlers.splice(0).map((handler) => handler.destroy({ timeoutMs: 100 })));
  _resetSourcesForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function serve(config: WSHandlerConfig = {}): WSHandler {
  const handler = createWSHandler({
    heartbeatIntervalMs: 60_000,
    onConnect: ({ auth }) => ({ userId: auth?.userId }),
    identity: (meta) => meta.userId as string | undefined,
    cluster: { secret: SECRET },
    ...config,
  });
  handlers.push(handler);
  return handler;
}

function open(handler: WSHandler, user?: string): FakeSocket {
  const socket = createFakeSocket();
  handler.handleSocket(socket, new Request("http://localhost/api/ws"), "203.0.113.7");
  socket.receive(authFrame(user === undefined ? {} : { auth: { userId: user } }));
  return socket;
}

const answerOf = (socket: FakeSocket, id: string) =>
  socket.sent.find((m) => (m.type === "subscribed" || m.type === "complete") && m.id === id);

async function subscribe(
  socket: FakeSocket,
  topic: string,
  extra: Partial<WSMessage> = {},
  id = "s1",
): Promise<WSMessage> {
  socket.receive({ type: "subscribe", id, topic, ...extra } as WSMessage);
  await expect.poll(() => answerOf(socket, id)).toBeDefined();
  return answerOf(socket, id) as WSMessage;
}

const renamedOf = (socket: FakeSocket, id = "s1") =>
  socket.sent.find((m) => m.type === "renamed" && m.id === id)?.payload;
const dataOf = (socket: FakeSocket) =>
  socket.sent.filter((m) => m.type === "data").map((m) => m.payload);

/** A replica's adapter that writes down the name of each channel it subscribes or publishes to. */
function recording(pubsub: PubSubAdapter, carried: string[]): PubSubAdapter {
  return {
    ...pubsub,
    subscribe: (topic, handler) => {
      carried.push(topic);
      return pubsub.subscribe(topic, handler);
    },
    publish: (topic, message, options) => {
      carried.push(topic);
      return pubsub.publish(topic, message, options);
    },
  };
}

describe("a channel keyed by its subscriber's user", () => {
  it("puts each user's connections on one topic, named by their key, whatever the client asks", async () => {
    const handler = serve();
    const [ada, adaAgain, bob] = [
      open(handler, "user-ada"),
      open(handler, "user-ada"),
      open(handler, "user-bob"),
    ];
    await subscribe(ada, INBOX);
    await subscribe(adaAgain, inboxOf("user-bob"));
    await subscribe(bob, INBOX);

    expect([renamedOf(ada), renamedOf(adaAgain), renamedOf(bob)]).toEqual([
      inboxOf("user-ada"),
      inboxOf("user-ada"),
      inboxOf("user-bob"),
    ]);
    await handler.connections.broadcastToTopic(inboxOf("user-ada"), "for ada");
    await expect.poll(() => dataOf(ada)).toEqual(["for ada"]);
    await expect.poll(() => dataOf(adaAgain)).toEqual(["for ada"]);
    expect(dataOf(bob)).toEqual([]);
    expect(started.map((join) => join.topic).join()).not.toContain("user-");
  });

  it("composes the user with the variables, as any key is composed", async () => {
    const handler = serve();
    const [ada, adaAgain, bob] = [
      open(handler, "user-ada"),
      open(handler, "user-ada"),
      open(handler, "user-bob"),
    ];
    const asked = qualifyTopic(ROOM, { room: "r1" });
    for (const socket of [ada, adaAgain, bob])
      await subscribe(socket, asked, { payload: { room: "r1" } });

    expect(renamedOf(ada)).toBe(qualifyTopic(ROOM, { room: "r1", user: keyOf("user-ada") }));
    expect(renamedOf(bob)).toBe(qualifyTopic(ROOM, { room: "r1", user: keyOf("user-bob") }));
    ada.receive({ type: "message", topic: renamedOf(ada) as string, payload: "draft" });
    await expect.poll(() => dataOf(adaAgain)).toEqual(["draft"]);
    expect(dataOf(bob)).toEqual([]);
  });

  it("refuses a connection of no one with 4401, logged as a refusal, and keeps it open", async () => {
    const handler = serve();
    const nobody = open(handler);

    const answer = await subscribe(nobody, INBOX);

    expect(answer).toMatchObject({
      type: "complete",
      error: { code: 4401, message: "A personal channel needs a signed-in connection" },
    });
    await expect
      .poll(() =>
        warned.some((line) =>
          /subscription refused code=4401 .*endpoint=\[api\]\[live\]\[inbox\]/.test(line),
        ),
      )
      .toBe(true);
    expect(nobody.closed).toBeUndefined();
    expect(started).toEqual([]);
  });

  it("fails the subscription as the server's fault on a handler that reads no user, naming the fix", async () => {
    const handler = serve({ identity: undefined });
    const socket = open(handler, "user-ada");

    const answer = await subscribe(socket, INBOX);

    expect(answer).toMatchObject({
      type: "complete",
      error: { code: 5000, message: "Subscription failed" },
    });
    expect(
      warned.some(
        (line) =>
          line.includes("Channel topic key failed") &&
          line.includes("identity: (meta) => meta.userId"),
      ),
    ).toBe(true);
  });

  it("is not made on a handler with replicas and no secret to key its users alike", () => {
    expect(() => serve({ pubsub: createMemoryBus().replica("a"), cluster: undefined })).toThrow(
      expect.objectContaining({ code: "IDENTITY_SECRET_REQUIRED" }),
    );
  });
});

describe("a user's topic on replicas", () => {
  it("reaches each of the user's connections on every replica, the adapter never carrying who they are", async () => {
    const bus = createMemoryBus();
    const carried: string[] = [];
    const [a, b, c] = ["a", "b", "c"].map((name) =>
      serve({ pubsub: recording(bus.replica(name), carried) }),
    ) as [WSHandler, WSHandler, WSHandler];
    const [adaOnA, bobOnB, adaOnC] = [
      open(a, "user-ada"),
      open(b, "user-bob"),
      open(c, "user-ada"),
    ];
    for (const socket of [adaOnA, bobOnB, adaOnC]) await subscribe(socket, INBOX);

    await b.connections.broadcastToTopic(inboxOf("user-ada"), "for ada");

    await expect.poll(() => dataOf(adaOnA)).toEqual(["for ada"]);
    await expect.poll(() => dataOf(adaOnC)).toEqual(["for ada"]);
    expect(dataOf(bobOnB)).toEqual([]);
    expect(carried).toContain(inboxOf("user-ada"));
    expect(carried.filter((name) => name.includes("user-"))).toEqual([]);
  });

  it("resumes from the log on another replica, and not from a position on another user's topic", async () => {
    const bus = createMemoryBus({ log: {} });
    const [a, b] = ["a", "b"].map((name) => serve({ pubsub: bus.replica(name) })) as [
      WSHandler,
      WSHandler,
    ];
    const first = await subscribe(open(a, "user-ada"), INBOX);
    for (const text of ["one", "two", "three"])
      await a.connections.broadcastToTopic(inboxOf("user-ada"), text);
    const since = { seq: 1, epoch: first.epoch };

    const again = open(b, "user-ada");
    const resumed = await subscribe(again, inboxOf("user-ada"), { since } as Partial<WSMessage>);
    const other = open(b, "user-bob");
    const refused = await subscribe(other, inboxOf("user-ada"), { since } as Partial<WSMessage>);

    expect(resumed).toMatchObject({ recovered: true, seq: 3 });
    expect(dataOf(again)).toEqual(["two", "three"]);
    expect(refused).toMatchObject({ recovered: false });
    expect(renamedOf(other)).toBe(inboxOf("user-bob"));
    expect(dataOf(other)).toEqual([]);
  });
});

describe("a client on a user's topic", () => {
  it.each([
    ["its socket", "pass"],
    ["HTTP", "refuse"],
  ] as const)("follows whoever it signs in as, over %s", async (_, way) => {
    const handler = serve({ onReauth: ({ auth }) => ({ userId: auth?.userId }) });
    let user = "user-ada";
    const connection = createWSConnection({
      url: `ws://personal-${++places}.localhost/api/ws`,
      socketFactory: socketsTo(handler, way).factory,
      fetch: entryTo([handler]).fetch,
      fallback: { after: 5000 },
      backoff: FAST,
      credentials: () => ({ frame: { auth: { userId: user } } }),
    });
    connections.push(connection);
    const heard: string[] = [];
    connection.subscribe(INBOX, { data: (payload) => heard.push(String(payload)) });
    await expect
      .poll(() => started, { timeout: 3_000 })
      .toEqual([{ topic: inboxOf("user-ada"), user: "user-ada" }]);
    await handler.connections.broadcastToTopic(inboxOf("user-ada"), "for ada");
    await expect.poll(() => heard, { timeout: 3_000 }).toEqual(["for ada"]);

    user = "user-bob";
    connection.authenticate();
    await expect
      .poll(() => started.at(-1), { timeout: 3_000 })
      .toEqual({ topic: inboxOf("user-bob"), user: "user-bob" });
    await handler.connections.broadcastToTopic(inboxOf("user-ada"), "late for ada");
    await handler.connections.broadcastToTopic(inboxOf("user-bob"), "for bob");

    await expect.poll(() => heard, { timeout: 3_000 }).toEqual(["for ada", "for bob"]);
  });
});

describe("a channel keyed by the user, run where no handler admits a connection", () => {
  it("is a user of its own on each subscription, keyed as a server keys one", async () => {
    const whoami = channel
      .response<string>()
      .topic((_, connection) => connection.identity)
      .implement(async function* (ctx) {
        yield ctx.topic;
      });
    const sources = { api: { options: { groups: {} }, feed: whoami } } as unknown as Sources;
    const topicOfRun = async () => {
      for await (const event of await executeDirectWSPush(sources, {
        source: "api",
        method: "feed",
      }))
        return event.data;
      return undefined;
    };

    const [one, two] = [await topicOfRun(), await topicOfRun()];

    expect(one).toMatch(/^api\.feed#"[0-9a-f]{64}"$/);
    expect(two).toMatch(/^api\.feed#"[0-9a-f]{64}"$/);
    expect(two).not.toBe(one);
  });
});
