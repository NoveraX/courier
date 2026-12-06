/**
 * How a page loads the streams and channels a client opens: each kind's
 * client with the first one of its kind, and with it what refuses or
 * prepares a call, run as the call opens, before anything is sent — so a
 * page that opens none carries none of it. A refusal is a stream's failure
 * as itself, and the cause of the ConnectionError a channel's error event
 * tells, its code kept.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineApi } from "../src/define/api";
import { courier } from "../src/define/courier";
import { defineGroup } from "../src/define/group";
import { ConfigurationError } from "../src/errors/configuration-error";
import {
  ConnectionError,
  type RealtimeError,
  RealtimeValidationError,
} from "../src/realtime/errors";
import type { Subscription } from "../src/realtime/subscription-types";
import { directStreamLoads } from "../src/transport/direct-stream-loads";
import { lazySSEFactory, lazyWSChannelFactory } from "../src/transport/lazy-streams";
import { proxyStreamLoads } from "../src/transport/proxy-stream-loads";

const { stream } = courier();
let server: Server | undefined;
const seen: { url: string; headers: IncomingHttpHeaders }[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  seen.length = 0;
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/* Another server's stream: one event, then its end. */
async function upstream(): Promise<string> {
  server = createServer((request, response) => {
    seen.push({ url: request.url ?? "", headers: request.headers });
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"n":1}\n\nevent: courier:complete\ndata: \n\n');
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function apiAt(baseURL: string) {
  return defineApi({
    name: "api",
    baseURL,
    headers: { Authorization: "Bearer k1" },
    groups: {
      chat: defineGroup({
        prefix: "chat",
        endpoints: {
          stream: stream.variables<{ id: string }>().response<unknown>().get(":id/stream"),
          ticks: stream.response<number>().implement(async function* () {
            yield { data: 1 };
          }),
        },
      }),
    },
  });
}

/* A stream's events, read to its end, or what it failed with. */
async function readAll(subscription: Subscription<unknown>): Promise<unknown> {
  const data: unknown[] = [];
  try {
    for await (const event of subscription) data.push(event.data);
  } catch (error) {
    return error;
  }
  return data;
}

describe("a direct client's page, its streams loaded with the first one", () => {
  it("opens a stream of another server with the source's headers", async () => {
    const sse = lazySSEFactory(directStreamLoads(apiAt(await upstream()), {}).sse);

    expect(await readAll(sse("chat", "stream", { id: "c1" }, {}))).toEqual([{ n: 1 }]);
    expect(seen[0]?.url).toBe("/chat/c1/stream");
    expect(seen[0]?.headers.authorization).toBe("Bearer k1");
  });

  it("refuses a path parameter that would reach another route as it opens, and sends nothing", async () => {
    const sse = lazySSEFactory(directStreamLoads(apiAt(await upstream()), {}).sse);

    const failure = await readAll(sse("chat", "stream", { id: ".." }, {}));

    expect(failure).toBeInstanceOf(RealtimeValidationError);
    expect(seen).toEqual([]);
  });

  it("refuses an endpoint this process serves as it opens, and dials nothing", async () => {
    const sse = lazySSEFactory(directStreamLoads(apiAt(await upstream()), {}).sse);

    const failure = await readAll(sse("chat", "ticks", undefined, {}));

    expect(failure).toBeInstanceOf(ConfigurationError);
    expect(failure).toMatchObject({ code: "DIRECT_CALL_TO_SERVED_ENDPOINT" });
    expect(seen).toEqual([]);
  });
});

describe("a direct client's stream, prepared as it opens", () => {
  it("carries the session a page keeps: the bearer it reads now", async () => {
    vi.stubGlobal("document", { cookie: "access_token=t1" });
    const feed = defineApi({
      name: "feed",
      baseURL: await upstream(),
      session: { cookies: ["sid"], bearer: "access_token" },
      endpoints: { live: stream.response<unknown>().get("live") },
    });
    const sse = lazySSEFactory(directStreamLoads(feed, {}).sse);

    expect(await readAll(sse("", "live", undefined, {}))).toEqual([{ n: 1 }]);
    expect(seen[0]?.headers.authorization).toBe("Bearer t1");
  });
});

describe("a proxy client's page, its streams loaded with the first one", () => {
  it("fails a stream whose proxy path is not one with that refusal", async () => {
    const sse = lazySSEFactory(
      proxyStreamLoads("api", { sse: { proxyPath: { sse: "sse" } }, ws: {} }).sse,
    );

    const failure = await readAll(sse("chat", "feed", undefined, {}));

    expect(failure).toMatchObject({ code: "PROXY_PATH_INVALID" });
  });

  it("tells a channel with no WebSocket proxy path that refusal, as the cause of its error", async () => {
    const open = lazyWSChannelFactory(proxyStreamLoads("api", { sse: {}, ws: {} }).wsChannel);
    const errors: RealtimeError[] = [];

    const room = open("chat", "room", undefined, {});
    room.on("error", (error) => errors.push(error));

    await expect.poll(() => errors.length).toBe(1);
    expect(errors[0]).toBeInstanceOf(ConnectionError);
    expect(errors[0]?.cause).toMatchObject({ code: "WS_PATH_NOT_CONFIGURED" });
    expect(room.status).toBe("disconnected");
  });
});
