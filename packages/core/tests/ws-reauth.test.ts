import { afterEach, describe, expect, it, vi } from "vitest";
import type { WSSocketContext } from "../src/adapter/ws-context";
import { handleReauth } from "../src/adapter/ws-reauth";
import type { InternalConnectionRegistry } from "../src/adapter/ws-registry-types";
import { createSession } from "../src/adapter/ws-session";
import { createRefusalLog } from "../src/logger/refusal-log";
import { createMemoryPubSub } from "../src/realtime/memory-pubsub";
import { createWSConnection } from "../src/realtime/ws/ws-connection";
import type { WSCredentials } from "../src/realtime/ws/ws-credentials";
import type { WSMessage } from "../src/realtime/ws/ws-protocol";
import type { WSConnection } from "../src/realtime/ws/ws-types";
import { createFakeSocket, type FakeSocket } from "./helpers/fake-socket";
import { type ServedWS, serveWS, settle, stopWS } from "./helpers/ws-server";

const HANDSHAKE = new Request("http://app.example.com/api/ws", {
  headers: { cookie: "sid=a1", origin: "http://app.example.com" },
});

function createMockCtx(overrides: Partial<WSSocketContext> = {}): {
  ctx: WSSocketContext;
  sent: WSMessage[];
  socket: FakeSocket;
} {
  const sent: WSMessage[] = [];
  const socket = createFakeSocket();
  const session = createSession(socket);
  session.admit({ type: "auth_ok", id: "a0", v: 2, connectionId: "conn-1" });
  const ctx = {
    connectionId: "conn-1",
    meta: { userId: "user-1" },
    handshake: HANDSHAKE,
    request: HANDSHAKE,
    sendMessage: (msg: WSMessage) => sent.push(msg),
    onReauth: undefined,
    registry: { updateMeta: vi.fn(), getEntry: vi.fn(() => undefined) },
    refusals: createRefusalLog("WS"),
    session,
    middlewareTimeoutMs: 30_000,
    subscribing: new Map(),
    reauthing: Promise.resolve(),
    clientIP: "203.0.113.7",
    ...overrides,
  } as unknown as WSSocketContext;

  return { ctx, sent, socket };
}

describe("handleReauth", () => {
  it("closes the connection at once when no onReauth can check credentials, and leaves meta alone", async () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx, sent, socket } = createMockCtx();
    await handleReauth(ctx, { type: "auth", id: "1", payload: { auth: { token: "new-jwt" } } });

    expect(ctx.meta).toEqual({ userId: "user-1" });
    expect(sent).toEqual([]);
    expect(socket.closed).toMatchObject({
      code: 4401,
      reason: "Credentials cannot be renewed on this connection",
    });
    expect(output.mock.calls.some((call) => String(call[1]).includes("no onReauth"))).toBe(true);
    output.mockRestore();
  });

  it("calls onReauth with the handshake and the frame, and keeps what it returns", async () => {
    const onReauth = vi.fn().mockResolvedValue({ userId: "user-1", role: "admin" });
    const updateMeta = vi.fn();
    const { ctx, socket } = createMockCtx({
      onReauth,
      readIdentity: (meta) => meta.userId as string,
      identity: "user-1",
      registry: {
        updateMeta,
        getEntry: vi.fn(() => undefined),
      } as unknown as InternalConnectionRegistry,
    });

    await handleReauth(ctx, {
      type: "auth",
      id: "2",
      payload: { headers: { authorization: "Bearer fresh-jwt" }, auth: { tenant: "t1" } },
    });

    const info = onReauth.mock.calls[0]![0];
    expect(info.connectionId).toBe("conn-1");
    expect(info.auth).toEqual({ tenant: "t1" });
    expect(info.request.headers.get("authorization")).toBe("Bearer fresh-jwt");
    expect(info.request.headers.get("cookie")).toBe("sid=a1");
    expect(ctx.request.headers.get("authorization")).toBe("Bearer fresh-jwt");
    expect(updateMeta).toHaveBeenCalledWith("conn-1", expect.objectContaining({ role: "admin" }));
    expect(socket.sent.at(-1)).toEqual({ type: "auth_ok", id: "2", v: 2, connectionId: "conn-1" });
  });

  it("takes no cookie, origin or forwarding header from the frame", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const onReauth = vi.fn().mockResolvedValue({});
    const { ctx } = createMockCtx({ onReauth });

    await handleReauth(ctx, {
      type: "auth",
      payload: {
        headers: {
          cookie: "sid=mallory",
          origin: "http://evil.example",
          "x-forwarded-for": "1.2.3.4",
        },
      },
    });

    const request: Request = onReauth.mock.calls[0]![0].request;
    expect(request.headers.get("cookie")).toBe("sid=a1");
    expect(request.headers.get("origin")).toBe("http://app.example.com");
    expect(request.headers.has("x-forwarded-for")).toBe(false);
  });

  it("bails out without mutating meta when ctx.closed flips during onReauth", async () => {
    let ctxRef!: WSSocketContext;
    const onReauth = vi.fn(async () => {
      (ctxRef as { closed: boolean }).closed = true;
      return { userId: "user-2", role: "admin" };
    });
    const updateMeta = vi.fn();
    const { ctx, sent } = createMockCtx({
      onReauth,
      registry: { updateMeta } as unknown as InternalConnectionRegistry,
    });
    ctxRef = ctx;

    await handleReauth(ctx, { type: "auth", id: "x", payload: { auth: { token: "fresh" } } });

    expect(updateMeta).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
    expect((ctx.meta as Record<string, unknown>).role).toBeUndefined();
  });

  it("bails out without sendMessage when ctx.closed flips and handler throws", async () => {
    let ctxRef!: WSSocketContext;
    const onReauth = vi.fn(async () => {
      (ctxRef as { closed: boolean }).closed = true;
      throw new Error("expired");
    });
    const { ctx, sent } = createMockCtx({ onReauth });
    ctxRef = ctx;

    await handleReauth(ctx, { type: "auth", id: "x", payload: { auth: { token: "bad" } } });

    expect(sent).toHaveLength(0);
  });

  it("closes with 4401 at once, and does not update meta, when onReauth throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const onReauth = vi.fn().mockRejectedValue(new Error("expired"));
    const updateMeta = vi.fn();
    const { ctx, sent, socket } = createMockCtx({
      onReauth,
      registry: { updateMeta } as unknown as InternalConnectionRegistry,
    });

    await handleReauth(ctx, { type: "auth", id: "3", payload: { auth: { token: "bad-jwt" } } });

    expect(sent).toEqual([]);
    expect(socket.closed).toMatchObject({ code: 4401, reason: "Credentials rejected" });
    expect(updateMeta).not.toHaveBeenCalled();
  });

  it("closes with 4205 when the credentials name another user, and takes nothing of them", async () => {
    const onReauth = vi.fn().mockResolvedValue({ userId: "user-2" });
    const updateMeta = vi.fn();
    const { ctx, sent, socket } = createMockCtx({
      onReauth,
      readIdentity: (meta) => meta.userId as string,
      identity: "user-1",
      registry: { updateMeta } as unknown as InternalConnectionRegistry,
    });

    await handleReauth(ctx, {
      type: "auth",
      id: "6",
      payload: { headers: { authorization: "Bearer someone-else" } },
    });

    expect(socket.sent.at(-1)).toEqual({
      type: "disconnect",
      code: 4205,
      reason: "Signed in as another user",
    });
    expect(socket.closed).toMatchObject({ code: 4205, reason: "Signed in as another user" });
    expect(ctx.meta).toEqual({ userId: "user-1" });
    expect(ctx.request.headers.has("authorization")).toBe(false);
    expect(updateMeta).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it.each([
    ["signs out", { userId: "user-1" }, "user-1", {}],
    ["signs in", {}, undefined, { userId: "user-1" }],
  ] as const)(
    "closes with 4205 when a user %s on the connection",
    async (_, meta, identity, next) => {
      const { ctx, socket } = createMockCtx({
        meta: { ...meta },
        onReauth: vi.fn().mockResolvedValue(next),
        readIdentity: (fields) => fields.userId as string | undefined,
        identity,
      });

      await handleReauth(ctx, { type: "auth", id: "7", payload: { auth: { token: "t" } } });

      expect(socket.closed).toMatchObject({ code: 4205 });
      expect(ctx.meta).toEqual(meta);
    },
  );

  it("keeps the connection of a user whose identity is a number read again as the same", async () => {
    const { ctx, socket } = createMockCtx({
      meta: { userId: 42 },
      onReauth: vi.fn().mockResolvedValue({ userId: 42, scope: "write" }),
      readIdentity: (meta) => meta.userId as number,
      identity: "42",
    });

    await handleReauth(ctx, { type: "auth", id: "8", payload: { auth: { token: "t" } } });

    expect(socket.closed).toBeUndefined();
    expect(ctx.meta).toEqual({ userId: 42, scope: "write" });
  });

  it("closes on any change to the metadata without identity, saying once how to keep the user's", async () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onReauth = vi.fn().mockResolvedValue({ userId: "user-1", role: "admin" });
    const first = createMockCtx({ onReauth });
    const second = createMockCtx({ onReauth });

    await handleReauth(first.ctx, { type: "auth", id: "9", payload: { auth: { token: "t" } } });
    await handleReauth(second.ctx, { type: "auth", id: "9", payload: { auth: { token: "t" } } });

    expect(first.socket.closed).toMatchObject({ code: 4205 });
    expect(second.socket.closed).toMatchObject({ code: 4205 });
    const told = output.mock.calls.filter((call) => String(call[1]).includes("identity"));
    expect(told).toHaveLength(1);
    expect(String(told[0]![1])).toContain("identity: (meta) => meta.userId");
    output.mockRestore();
  });

  it("keeps the connection without identity when the metadata is the same, field for field", async () => {
    const { ctx, socket } = createMockCtx({
      onReauth: vi.fn().mockResolvedValue({ userId: "user-1" }),
    });

    await handleReauth(ctx, { type: "auth", id: "10", payload: { auth: { token: "t" } } });

    expect(socket.closed).toBeUndefined();
    expect(socket.sent.at(-1)).toMatchObject({ type: "auth_ok", id: "10" });
  });

  it("closes with 1011, logging why, when identity cannot read who the renewed metadata names", async () => {
    const output = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, socket } = createMockCtx({
      onReauth: vi.fn().mockResolvedValue({ userId: { id: 1 } }),
      readIdentity: (meta) => meta.userId as string,
      identity: "user-1",
    });

    await handleReauth(ctx, { type: "auth", id: "11", payload: { auth: { token: "t" } } });

    expect(socket.closed).toMatchObject({ code: 1011 });
    expect(ctx.meta).toEqual({ userId: "user-1" });
    expect(
      output.mock.calls.some((call) => String(call[1]).includes("identity could not read")),
    ).toBe(true);
    output.mockRestore();
  });

  it("answers a payload no client sends with 4400", async () => {
    const { ctx, sent } = createMockCtx();
    await handleReauth(ctx, { type: "auth", id: "4", payload: "a-bare-token" });
    await handleReauth(ctx, { type: "auth", id: "5", payload: { headers: { authorization: 1 } } });

    expect(sent.map((m) => m.error?.code)).toEqual([4400, 4400]);
  });
});

describe("asking a connection for its credentials again", () => {
  it("is connections.requireAuth alone: the package has no other way to it", async () => {
    const courier = await import("../src/index");

    expect("sendAuthRequired" in courier).toBe(false);
  });
});

/* A user renewing their token: one user, whom `identity` reads, holding a token that changes. */
const ADA = {
  onConnect: ({ auth }: { auth: { token?: unknown } | undefined }) => ({
    user: "ada",
    token: auth?.token,
  }),
  identity: (meta: Record<string, unknown>) => meta.user as string,
};

describe("credentials the server asks a connected client for again", () => {
  let served: ServedWS | undefined;
  let client: WSConnection | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    client?.close();
    client = undefined;
    await stopWS(served);
    served = undefined;
  });

  async function connect(credentials?: () => WSCredentials): Promise<string> {
    client = createWSConnection({ url: served!.url, credentials });
    await new Promise<void>((resolve) => {
      const stop = client!.onStatusChange((status) => {
        if (status !== "connected") return;
        stop();
        resolve();
      });
    });
    await expect.poll(() => served?.handler.connections.count).toBe(1);
    return served!.handler.connections.list()[0]!.connectionId;
  }

  it("keeps the connection open once the client has sent ones the server accepts", async () => {
    const seen: unknown[] = [];
    served = await serveWS(
      {},
      {
        ...ADA,
        onReauth: ({ auth }) => {
          seen.push(auth);
          return { user: "ada", token: auth?.token };
        },
      },
    );
    let issued = 0;
    const connectionId = await connect(() => ({ frame: { auth: { token: `t${++issued}` } } }));

    void served.handler.connections.requireAuth(connectionId, { timeoutMs: 200 });
    await settle(400);

    expect(seen).toEqual([{ token: "t2" }]);
    expect(client?.status).toBe("connected");
    expect(served.handler.connections.get(connectionId)?.meta).toEqual({
      user: "ada",
      token: "t2",
    });
  });

  it("are sent anew when the server asks while the client renews them of itself", async () => {
    const seen: unknown[] = [];
    served = await serveWS(
      {},
      {
        ...ADA,
        onReauth: async ({ auth }) => {
          seen.push(auth);
          if (seen.length === 1) await settle(100);
          return { user: "ada", token: auth?.token };
        },
      },
    );
    let issued = 0;
    const connectionId = await connect(() => ({ frame: { auth: { token: `t${++issued}` } } }));

    client?.authenticate();
    await expect.poll(() => seen).toHaveLength(1);
    void served.handler.connections.requireAuth(connectionId, { timeoutMs: 400 });
    await settle(600);

    expect(seen).toEqual([{ token: "t2" }, { token: "t3" }]);
    expect(client?.status).toBe("connected");
    expect(served.handler.connections.get(connectionId)?.meta).toEqual({
      user: "ada",
      token: "t3",
    });
  });

  it("closes the connection when no credentials come in time", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    served = await serveWS({}, { onReauth: ({ auth }) => ({ user: auth?.token }) });
    const connectionId = await connect();

    void served.handler.connections.requireAuth(connectionId, { timeoutMs: 100 });

    await expect
      .poll(() => [served?.handler.connections.count, client?.status], { timeout: 2000 })
      .toEqual([0, "disconnected"]);
  });

  it("closes the connection as soon as the credentials come, when no onReauth can accept them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    served = await serveWS({}, {});
    const connectionId = await connect(() => ({ frame: { auth: { token: "any" } } }));

    void served.handler.connections.requireAuth(connectionId, { timeoutMs: 150 });

    await expect
      .poll(() => [served?.handler.connections.count, client?.status], { timeout: 2000 })
      .toEqual([0, "disconnected"]);
  });

  it("is asked for through the registry of a handler with a pub/sub adapter", async () => {
    const pubsub = createMemoryPubSub("replica");
    await pubsub.connect();
    /* Replicas that read who a connection is key each user's topics alike under their secret. */
    const cluster = { secret: "0123456789abcdef0123456789abcdef" };
    served = await serveWS(
      {},
      { ...ADA, pubsub, cluster, onReauth: ({ auth }) => ({ user: "ada", token: auth?.token }) },
    );
    let issued = 0;
    const connectionId = await connect(() => ({ frame: { auth: { token: `t${++issued}` } } }));

    void served.handler.connections.requireAuth(connectionId, { timeoutMs: 200 });
    await settle(400);

    expect(served.handler.connections.get(connectionId)?.meta).toEqual({
      user: "ada",
      token: "t2",
    });
  });
});
