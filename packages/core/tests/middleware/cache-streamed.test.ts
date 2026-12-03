/**
 * A call made `.with({ stream: true })` asks for the answer's body unread, a
 * stream its caller alone reads: a cache gives it no answer another call
 * kept, and keeps none of its own. Its middleware know it by `ctx.stream`.
 */
import { afterEach, describe, expect, it } from "vitest";

import { createCaller } from "../../src/caller";
import { courier, defineApi } from "../../src/define/index";
import { cacheMiddleware, defineMiddleware } from "../../src/middleware";
import type { MiddlewareContext } from "../../src/middleware/types";
import { sendJson, startUpstream, type Upstream } from "../helpers/middleware-upstream";

const { endpoint } = courier();

let upstream: Upstream | undefined;

afterEach(async () => {
  await upstream?.close();
  upstream = undefined;
});

async function shelf(...middleware: ReturnType<typeof defineMiddleware>[]) {
  upstream = await startUpstream((_req, res) => sendJson(res, 200, { titles: ["Moby-Dick"] }));
  return createCaller(
    defineApi({
      name: "library",
      baseURL: upstream.url,
      middleware: [cacheMiddleware({ scope: "public" }), ...middleware],
      endpoints: { shelf: endpoint.get("shelf").response<{ titles: string[] }>() },
    }),
  );
}

describe("a call that reads its answer as it comes", () => {
  it("gets the body unread, not the answer another call kept", async () => {
    const client = await shelf();

    await client.shelf();
    const body = await client.with({ stream: true }).shelf();

    expect(body).toBeInstanceOf(ReadableStream);
    expect(await new Response(body as unknown as ReadableStream).json()).toEqual({
      titles: ["Moby-Dick"],
    });
    expect(upstream?.seen).toHaveLength(2);
  });

  it("keeps nothing for the calls after it", async () => {
    const client = await shelf();

    const body = await client.with({ stream: true }).shelf();
    await new Response(body as unknown as ReadableStream).text();
    await client.shelf();

    expect(upstream?.seen).toHaveLength(2);
  });

  it("is told to its middleware by ctx.stream", async () => {
    const seen: MiddlewareContext["stream"][] = [];
    const client = await shelf(
      defineMiddleware("seeing", "before", (ctx) => void seen.push(ctx.stream)),
    );

    const body = await client.with({ stream: true }).shelf();
    await new Response(body as unknown as ReadableStream).text();
    await client.shelf();

    expect(seen).toEqual([true, undefined]);
  });
});
