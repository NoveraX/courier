/**
 * Who a connection's user is, end to end. Credentials renewed as another
 * user close the connection with 4205, and the client — over its socket or
 * over HTTP — connects again as that user, each subscription made anew; the
 * same user's renewed credentials keep it, its subscriptions untouched. An
 * `identity` that cannot read who a connection is closes it as the
 * server's fault, and a resume position counted on another topic than the
 * one the server names is not applied.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWSHandler } from "../src/adapter/handle-ws";
import type { WSHandler, WSHandlerConfig } from "../src/adapter/ws-types";
import { defineApi } from "../src/define/api";
import { courier } from "../src/define/courier";
import { defineGroup } from "../src/define/group";
import { qualifyTopic } from "../src/realtime/ws/topic-key";
import { createWSConnection } from "../src/realtime/ws/ws-connection";
import type { WSConnection, WSConnectionConfig } from "../src/realtime/ws/ws-types";
import { _resetSourcesForTests, registerSources } from "../src/server/sources";
import { authFrame, createFakeSocket, type FakeSocket } from "./helpers/fake-socket";
import { entryTo } from "./helpers/http-entry";
import { type SocketWay, socketsTo } from "./helpers/socket-pair";

const FEED = "api.live.feed";
const FAST = { initialMs: 5, maxMs: 5, jitter: false };
const { channel } = courier();
const api = defineApi({
  expose: true,
  name: "api",
  baseURL: "http://127.0.0.1:1",
  groups: {
    live: defineGroup({
      prefix: "live",
      endpoints: {
        feed: channel
          .send<string>()
          .response<string>()
          .implement(() => ({
            onJoin: (ctx) => ctx.send(`hello ${String(ctx.meta.userId)}`),
            onMessage: () => undefined,
          })),
        room: channel
          .variables<{ room: string; nick: string }>()
          .topic((v) => ({ room: v.room }))
          .send<string>()
          .response<string>()
          .implement(() => ({ onMessage: () => undefined })),
      },
    }),
  },
});

const handlers: WSHandler[] = [];
const connections: WSConnection[] = [];
let places = 0;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  registerSources({ api } as never);
});

afterEach(async () => {
  for (const connection of connections.splice(0)) connection.close();
  await Promise.all(handlers.splice(0).map((handler) => handler.destroy({ timeoutMs: 100 })));
  _resetSourcesForTests();
  vi.restoreAllMocks();
});

function serve(config: WSHandlerConfig): WSHandler {
  const handler = createWSHandler({ heartbeatIntervalMs: 60_000, ...config });
  handlers.push(handler);
  return handler;
}

/** A connection to its own path, subscribed to the feed, its WebSockets going through `way`. */
function connect(
  handler: WSHandler,
  way: SocketWay,
  credentials: WSConnectionConfig["credentials"],
): { connection: WSConnection; heard: string[] } {
  const { fetch } = entryTo([handler]);
  const connection = createWSConnection({
    url: `ws://identity-${++places}.localhost/api/ws`,
    socketFactory: socketsTo(handler, way).factory,
    fetch,
    fallback: { after: 5000 },
    backoff: FAST,
    credentials,
  });
  connections.push(connection);
  const heard: string[] = [];
  connection.subscribe(FEED, { data: (payload) => heard.push(String(payload)) });
  return { connection, heard };
}

describe("credentials renewed on an open connection", () => {
  it.each([
    ["its socket", "pass"],
    ["HTTP", "refuse"],
  ] as const)(
    "of another user close it with 4205, and the client connects again as that user over %s, its subscriptions made anew",
    async (_, way) => {
      const admitted: unknown[] = [];
      const left: unknown[] = [];
      const handler = serve({
        onConnect: ({ auth }) => {
          admitted.push(auth?.userId);
          return { userId: auth?.userId };
        },
        identity: (meta) => meta.userId as string,
        onReauth: ({ auth }) => ({ userId: auth?.userId }),
        onDisconnect: ({ meta, code }) => {
          left.push({ meta, code });
        },
      });
      let user = "ada";
      const { connection, heard } = connect(handler, way, () => ({
        frame: { auth: { userId: user } },
      }));
      await expect.poll(() => heard, { timeout: 3_000 }).toEqual(["hello ada"]);

      user = "bob";
      connection.authenticate();

      await expect.poll(() => heard, { timeout: 3_000 }).toEqual(["hello ada", "hello bob"]);
      expect(admitted).toEqual(["ada", "bob"]);
      expect(left).toEqual([{ meta: { userId: "ada" }, code: 4205 }]);
      expect(handler.connections.list().map((info) => info.meta)).toEqual([{ userId: "bob" }]);
      expect(connection.status).toBe("connected");
    },
  );

  it("of the same user keep it, its subscriptions untouched, holding the new metadata", async () => {
    const admitted: unknown[] = [];
    const handler = serve({
      onConnect: ({ auth }) => {
        admitted.push(auth?.token);
        return { userId: "ada", token: auth?.token };
      },
      identity: (meta) => meta.userId as string,
      onReauth: ({ auth }) => ({ userId: "ada", token: auth?.token }),
    });
    let issued = 0;
    const { connection, heard } = connect(handler, "pass", () => ({
      frame: { auth: { token: `t${++issued}` } },
    }));
    await expect.poll(() => heard, { timeout: 3_000 }).toEqual(["hello ada"]);

    connection.authenticate();

    await expect
      .poll(() => handler.connections.list().map((info) => info.meta))
      .toEqual([{ userId: "ada", token: "t2" }]);
    expect(admitted).toEqual(["t1"]);
    expect(heard).toEqual(["hello ada"]);
    expect(connection.status).toBe("connected");
  });

  it("that change the metadata on a handler without identity close it with 4205, and the client connects again", async () => {
    const admitted: unknown[] = [];
    const handler = serve({
      onConnect: ({ auth }) => {
        admitted.push(auth?.token);
        return { userId: "ada", token: auth?.token };
      },
      onReauth: ({ auth }) => ({ userId: "ada", token: auth?.token }),
    });
    let issued = 0;
    const { connection, heard } = connect(handler, "pass", () => ({
      frame: { auth: { token: `t${++issued}` } },
    }));
    await expect.poll(() => heard, { timeout: 3_000 }).toEqual(["hello ada"]);

    connection.authenticate();

    await expect.poll(() => admitted, { timeout: 3_000 }).toEqual(["t1", "t3"]);
    await expect.poll(() => heard).toEqual(["hello ada", "hello ada"]);
  });
});

describe("a connection whose user identity cannot read", () => {
  it.each([
    [
      "throws",
      () => {
        throw new Error("no user table");
      },
    ],
    ["returns an object", () => ({ id: "ada" }) as never],
  ])(
    "is closed with 1011 as it is admitted when identity %s, and onDisconnect hears of it",
    async (_, identity) => {
      const output = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const left: unknown[] = [];
      const handler = serve({
        onConnect: () => ({ userId: "ada" }),
        identity,
        onDisconnect: ({ code }) => {
          left.push(code);
        },
      });
      const socket = createFakeSocket();
      handler.handleSocket(socket, new Request("http://localhost/api/ws"), "203.0.113.7");
      socket.receive(authFrame());

      await expect.poll(() => left).toEqual([1011]);
      expect(socket.closed).toMatchObject({ code: 1011 });
      expect(socket.sent.some((frame) => frame.type === "auth_ok")).toBe(false);
      expect(handler.connections.count).toBe(0);
      expect(
        output.mock.calls.some((call) => String(call[1]).includes("identity could not read")),
      ).toBe(true);
    },
  );
});

describe("a resume position", () => {
  /* A socket admitted on a handler that keeps history, subscribed to the room `a` under `asked`. */
  async function subscribed(
    handler: WSHandler,
    asked: string,
    since?: { seq: number; epoch: string },
  ): Promise<FakeSocket> {
    const socket = createFakeSocket();
    handler.handleSocket(socket, new Request("http://localhost/api/ws"), "203.0.113.7");
    socket.receive(authFrame());
    socket.receive({
      type: "subscribe",
      id: "s1",
      topic: asked,
      payload: { room: "a", nick: "ann" },
      ...(since !== undefined && { since }),
    });
    await expect.poll(() => socket.sent.find((m) => m.type === "subscribed")).toBeDefined();
    return socket;
  }

  it("resumes the topic it was counted on, and nothing on another the server names", async () => {
    const handler = serve({ history: {} });
    const served = qualifyTopic("api.live.room", { room: "a" });
    const first = await subscribed(handler, served);
    const epoch = first.sent.find((m) => m.type === "subscribed")?.epoch;
    await handler.connections.broadcastToTopic(served, "one");
    await handler.connections.broadcastToTopic(served, "two");
    const since = { seq: 1, epoch: String(epoch) };

    const same = await subscribed(handler, served, since);
    const other = await subscribed(
      handler,
      qualifyTopic("api.live.room", { room: "a", nick: "ann" }),
      since,
    );

    expect(same.sent.filter((m) => m.type === "data").map((m) => m.payload)).toEqual(["two"]);
    expect(same.sent.find((m) => m.type === "subscribed")).toMatchObject({ recovered: true });
    expect(other.sent.find((m) => m.type === "renamed")).toMatchObject({ payload: served });
    expect(other.sent.filter((m) => m.type === "data")).toEqual([]);
    expect(other.sent.find((m) => m.type === "subscribed")).toMatchObject({
      topic: served,
      recovered: false,
    });
  });
});
