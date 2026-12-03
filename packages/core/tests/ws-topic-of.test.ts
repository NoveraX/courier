/**
 * `connections.topicOf()`: the topic a channel the handler serves has its
 * subscribers on, named from outside any connection — a user's own, keyed as
 * their connections are, on any replica, whether or not it holds one of
 * them; one keyed by the variables as the channel's schema makes them — so
 * that `broadcastToTopic` reaches those subscribers and no one else. A topic
 * it cannot name rightly is refused: one of no channel served here, a
 * user's channel given no user, a user given for a channel whose topic is
 * not the user's, variables the schema refuses, a user on a handler that
 * reads none.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createWSHandler } from "../src/adapter/handle-ws";
import type { WSHandler, WSHandlerConfig } from "../src/adapter/ws-types";
import { courier } from "../src/define/courier";
import type { Sources } from "../src/define/types";
import { createMemoryBus } from "../src/realtime/memory-bus";
import { qualifyTopic } from "../src/realtime/ws/topic-key";
import type { WSMessage } from "../src/realtime/ws/ws-protocol";
import { _resetSourcesForTests, registerSources } from "../src/server/sources";
import { ValidationError } from "../src/validation";
import { authFrame, createFakeSocket, type FakeSocket } from "./helpers/fake-socket";

const SECRET = "0123456789abcdef0123456789abcdef";
const INBOX = "api.live.inbox";
const ROOM = "api.live.room";
const NEWS = "api.live.news";

const { channel } = courier();
const waitForEnd = async function* (ctx: { signal: AbortSignal }) {
  await new Promise((ended) => ctx.signal.addEventListener("abort", ended));
};
const inbox = channel
  .response<string>()
  .topic((_, connection) => connection.identity)
  .implement(waitForEnd);
const room = channel
  .variables<{ room: string }>()
  .topic((v, connection) => ({ room: v.room, user: connection.identity }))
  .response<string>()
  .implement(waitForEnd);
/* Keyed by all of its variables, as the schema makes them: the language a subscriber leaves out is "en". */
const news = channel
  .variables(z.object({ desk: z.string(), lang: z.string().default("en") }))
  .response<string>()
  .implement(waitForEnd);
const remote = channel.connect("remote").response<string>();

const keyOf = (user: string) =>
  createHmac("sha256", SECRET).update(`courier:ws:identity:${user}`).digest("hex");

const handlers: WSHandler[] = [];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  registerSources({
    api: {
      options: { expose: true, groups: { live: { options: {}, inbox, room, news, remote } } },
    },
  } as unknown as Sources);
});

afterEach(async () => {
  await Promise.all(handlers.splice(0).map((handler) => handler.destroy({ timeoutMs: 100 })));
  _resetSourcesForTests();
  vi.restoreAllMocks();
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

function open(handler: WSHandler, user: string): FakeSocket {
  const socket = createFakeSocket();
  handler.handleSocket(socket, new Request("http://localhost/api/ws"), "203.0.113.7");
  socket.receive(authFrame({ auth: { userId: user } }));
  return socket;
}

async function subscribe(socket: FakeSocket, topic: string, payload?: unknown): Promise<string> {
  socket.receive({ type: "subscribe", id: "s1", topic, payload } as WSMessage);
  await expect
    .poll(() => socket.sent.find((m) => m.type === "subscribed" && m.id === "s1"))
    .toBeDefined();
  return String(socket.sent.find((m) => m.type === "subscribed")?.topic);
}

const dataOf = (socket: FakeSocket) =>
  socket.sent.filter((m) => m.type === "data").map((m) => m.payload);

describe("the topic connections.topicOf() names", () => {
  it("is the user's own, which their connections are on, and a broadcast to it reaches them alone", async () => {
    const handler = serve();
    const [ada, bob] = [open(handler, "user-ada"), open(handler, "user-bob")];
    const served = await subscribe(ada, INBOX);
    await subscribe(bob, INBOX);

    const topic = await handler.connections.topicOf(INBOX, { identity: "user-ada" });
    await handler.connections.broadcastToTopic(topic, "for ada");

    expect(topic).toBe(served);
    expect(topic).toBe(qualifyTopic(INBOX, keyOf("user-ada")));
    await expect.poll(() => dataOf(ada)).toEqual(["for ada"]);
    expect(dataOf(bob)).toEqual([]);
  });

  it("is keyed by the user and the variables together, and by a number as by its string", async () => {
    const handler = serve();
    const socket = open(handler, "42");
    const served = await subscribe(socket, qualifyTopic(ROOM, { room: "r1" }), { room: "r1" });

    const topic = await handler.connections.topicOf(ROOM, {
      identity: 42,
      variables: { room: "r1" },
    });

    expect(topic).toBe(served);
    expect(topic).toBe(qualifyTopic(ROOM, { room: "r1", user: keyOf("42") }));
  });

  it("is keyed by the variables as the channel's schema makes them, as its subscribers' are", async () => {
    const handler = serve();
    const served = await subscribe(open(handler, "user-ada"), qualifyTopic(NEWS, { desk: "a" }), {
      desk: "a",
    });

    const topic = await handler.connections.topicOf(NEWS, { variables: { desk: "a" } });

    expect(topic).toBe(served);
    expect(topic).toBe(qualifyTopic(NEWS, { desk: "a", lang: "en" }));
    expect(topic).not.toBe(qualifyTopic(NEWS, { desk: "a" }));
  });

  it("is named on a replica that holds none of the user's connections, and reaches them on every other", async () => {
    const bus = createMemoryBus();
    const [a, b, c] = ["a", "b", "c"].map((name) => serve({ pubsub: bus.replica(name) })) as [
      WSHandler,
      WSHandler,
      WSHandler,
    ];
    const [onA, onC] = [open(a, "user-ada"), open(c, "user-ada")];
    for (const socket of [onA, onC]) await subscribe(socket, INBOX);

    await b.connections.broadcastToTopic(
      await b.connections.topicOf(INBOX, { identity: "user-ada" }),
      "from b",
    );

    await expect.poll(() => dataOf(onA)).toEqual(["from b"]);
    await expect.poll(() => dataOf(onC)).toEqual(["from b"]);
  });
});

describe("a topic connections.topicOf() refuses to name", () => {
  it.each([
    ["a topic with its key", `${INBOX}#"x"`, {}, /without a key/],
    ["no channel served here", "api.live.nowhere", {}, /names no channel this handler serves/],
    ["no source served here", "elsewhere.live.inbox", {}, /names no channel/],
    ["a channel another server serves", "api.live.remote", {}, /another server serves/],
    ["a user's channel given no user", INBOX, {}, /give it the identity of the user/],
    [
      "a user given for a channel keyed by none",
      NEWS,
      { identity: "user-ada", variables: { desk: "a" } },
      /does not read connection\.identity/,
    ],
    ["a user that is no string or number", INBOX, { identity: {} }, /was given an object/],
  ] as const)("refuses %s with a TypeError", async (_, baseTopic, options, message) => {
    const handler = serve();

    await expect(
      handler.connections.topicOf(baseTopic, options as Record<string, unknown>),
    ).rejects.toThrow(
      expect.objectContaining({ name: "TypeError", message: expect.stringMatching(message) }),
    );
  });

  it("refuses variables the channel's schema refuses with its ValidationError", async () => {
    const handler = serve();

    await expect(
      handler.connections.topicOf(NEWS, { variables: { desk: 7 } }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it.each([
    ["given a user", { identity: "user-ada" }],
    ["asked for a user's channel", {}],
  ])("refuses a handler that reads no user, %s, naming the option", async (_, options) => {
    const handler = serve({ identity: undefined });

    await expect(handler.connections.topicOf(INBOX, options)).rejects.toThrow(
      expect.objectContaining({
        code: "IDENTITY_NOT_CONFIGURED",
        message: expect.stringContaining("identity: (meta) => meta.userId"),
      }),
    );
  });
});
