/**
 * With `staleIfError`, an answer a cache kept stands in for one the API
 * failed to give — no answer, none in time, a 500, 502, 503 or 504, a
 * success whose body could not be read — once the call's whole chain, its
 * retries among them, has failed: read through the endpoint's schema, with
 * an `Age` header, Studio told it is stale and the log told why. Any other
 * failure is the caller's to see; a 404 or a 410 deletes what was kept.
 */
import type { ServerResponse } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createCaller } from "../../src/caller";
import { courier, defineApi } from "../../src/define/index";
import { HTTPError, NetworkError, TimeoutError } from "../../src/errors";
import {
  type CacheOptions,
  type CacheRecord,
  cacheMiddleware,
  defineMiddleware,
  retryMiddleware,
} from "../../src/middleware";
import type { Middleware } from "../../src/middleware/types";
import { studioHooks } from "../../src/studio";
import { sendJson, startUpstream, type Upstream } from "../helpers/middleware-upstream";

const { endpoint } = courier();

const BOOK = { title: "Moby-Dick", published: "1851-10-18" };
const Book = z.object({ title: z.string(), published: z.coerce.date() });

type Reply = (res: ServerResponse) => void;

const ok =
  (body: unknown = BOOK): Reply =>
  (res) =>
    sendJson(res, 200, body);
const status =
  (code: number): Reply =>
  (res) =>
    sendJson(res, code, { message: `status ${code}` });
/* The connection dropped before any answer. */
const dropped: Reply = (res) => res.socket?.destroy();
/* An answer that never comes. */
const silent: Reply = () => undefined;
/* A success whose body is no JSON. */
const garbled: Reply = (res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end("{");
};

let upstream: Upstream | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const key of ["onCacheHit", "onCacheInvalidate"] as const) delete studioHooks[key];
  await upstream?.close();
  upstream = undefined;
});

/** An upstream giving each request the next reply in turn, the last one ever after. */
async function replying(...replies: Reply[]): Promise<Upstream> {
  upstream = await startUpstream((_req, res, index) =>
    replies[Math.min(index, replies.length - 1)]?.(res),
  );
  return upstream;
}

function library(
  url: string,
  cache: Partial<CacheOptions> & { storage?: Map<string, CacheRecord> },
  options: { around?: Middleware[]; inner?: Middleware[] } = {},
) {
  return createCaller(
    defineApi({
      name: "library",
      baseURL: url,
      middleware: [
        ...(options.around ?? []),
        cacheMiddleware({ scope: "public", ...cache }),
        ...(options.inner ?? []),
      ],
      endpoints: { book: endpoint.get("book").timeout(200).response(Book) },
    }),
  );
}

async function failure(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => expect.unreachable("the call was answered"),
    (error: unknown) => error,
  );
}

describe("an answer kept while staleIfError lasts past its ttl", () => {
  it.each([
    ["no answer", dropped],
    ["no answer in time", silent],
    ["a 500", status(500)],
    ["a 502", status(502)],
    ["a 503", status(503)],
    ["a 504", status(504)],
    ["a success whose body could not be read", garbled],
  ])("stands in when the API gives %s", async (_name, failing) => {
    const { url, seen } = await replying(ok(), failing);
    const client = library(url, { ttl: 0, staleIfError: 60_000 });

    await client.book();
    const read = await client.book();

    expect(read).toEqual({ title: "Moby-Dick", published: new Date("1851-10-18") });
    expect(seen).toHaveLength(2);
  });

  it("stands in once the retries failed too, wherever the cache sits", async () => {
    const { url, seen } = await replying(ok(), status(503), status(503), status(503));
    const client = createCaller(
      defineApi({
        name: "library",
        baseURL: url,
        middleware: [retryMiddleware({ limit: 2, delay: 1, jitter: "none" })],
        endpoints: {
          book: endpoint
            .get("book")
            .use(cacheMiddleware({ scope: "public", ttl: 0, staleIfError: 60_000 }))
            .response(Book),
        },
      }),
    );

    await client.book();
    const read = await client.book();

    expect(read.title).toBe("Moby-Dick");
    expect(seen).toHaveLength(4);
  });

  it("gives way to the answer a retry gets", async () => {
    const { url } = await replying(ok(), status(503), ok({ ...BOOK, title: "Typee" }));
    const client = createCaller(
      defineApi({
        name: "library",
        baseURL: url,
        middleware: [retryMiddleware({ limit: 2, delay: 1, jitter: "none" })],
        endpoints: {
          book: endpoint
            .get("book")
            .use(cacheMiddleware({ scope: "public", ttl: 0, staleIfError: 60_000 }))
            .response(Book),
        },
      }),
    );

    await client.book();
    const read = await client.book();

    expect(read.title).toBe("Typee");
  });

  it("stands in for an error answer a middleware after the cache gives", async () => {
    let closed = false;
    const maintenance = defineMiddleware("maintenance", "wrap", async (_ctx, next) =>
      closed ? { status: 503, data: { message: "closed" }, headers: new Headers() } : next(),
    );
    const { url, seen } = await replying(ok());
    const client = library(url, { ttl: 0, staleIfError: 60_000 }, { inner: [maintenance] });

    await client.book();
    closed = true;
    const read = await client.book();

    expect(read.title).toBe("Moby-Dick");
    expect(seen).toHaveLength(1);
  });

  it("carries an Age header of the seconds since the API gave it, as a hit does", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    const { url } = await replying(ok(), status(503));
    const client = library(url, { ttl: 60_000, staleIfError: 600_000 });

    await client.book();
    vi.setSystemTime(30_000);
    const hit = await client.raw.book();
    vi.setSystemTime(90_500);
    const standIn = await client.raw.book();

    expect(hit.headers.get("age")).toBe("30");
    expect(standIn.headers.get("age")).toBe("90");
    expect(standIn.status).toBe(200);
  });

  it("is told to Studio as a stale hit, and the log says why it stood in", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const hit = vi.fn();
    studioHooks.onCacheHit = hit;
    const { url } = await replying(ok(), status(503));
    const client = library(url, { ttl: 0, staleIfError: 60_000 });

    await client.book();
    await client.book();

    expect(hit).toHaveBeenCalledWith(expect.objectContaining({ stale: true }));
    const said = info.mock.calls.map((call) => String(call[1]));
    expect(said.filter((line) => line.includes("library.book"))).toEqual([
      expect.stringContaining("HTTP 503"),
    ]);
  });

  it("stands in no longer than staleIfError past its ttl", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    const { url } = await replying(ok(), status(503));
    const client = library(url, { ttl: 1_000, staleIfError: 10_000 });

    await client.book();
    vi.setSystemTime(11_000);

    expect(await failure(client.book())).toBeInstanceOf(HTTPError);
  });
});

describe("a failure no older answer stands in for", () => {
  it.each([
    [400, true],
    [401, true],
    [403, true],
    [429, true],
    [404, false],
    [410, false],
  ])("is the caller's to see: %i, the record kept: %s", async (code, kept) => {
    const storage = new Map<string, CacheRecord>();
    const { url } = await replying(ok(), status(code));
    const client = library(url, { ttl: 0, staleIfError: 60_000, storage });

    await client.book();
    const error = await failure(client.book());

    expect(error).toBeInstanceOf(HTTPError);
    expect((error as HTTPError).status).toBe(code);
    expect(storage.size).toBe(kept ? 1 : 0);
  });

  it("is an answer the schema refuses", async () => {
    const { url } = await replying(ok(), ok({ title: 7 }));
    const client = library(url, { ttl: 0, staleIfError: 60_000 });

    await client.book();

    expect(await failure(client.book())).toMatchObject({ name: "ValidationError" });
  });

  it("is a call its caller stopped waiting for", async () => {
    const { url } = await replying(ok(), silent);
    const client = library(url, { ttl: 0, staleIfError: 60_000 });
    await client.book();
    const stop = new AbortController();

    const call = client.with({ signal: stop.signal }).book();
    setTimeout(() => stop.abort(), 20);

    expect(await failure(call)).toMatchObject({ name: "AbortError" });
  });

  it("is any failure, for a cache without staleIfError", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    const { url } = await replying(ok(), dropped);
    const client = library(url, { ttl: 1_000 });

    await client.book();
    vi.setSystemTime(1_000);

    expect(await failure(client.book())).toBeInstanceOf(NetworkError);
  });
});

describe("a success the cache cannot keep", () => {
  it("deletes what it kept before, which no failure stands in with after", async () => {
    const storage = new Map<string, CacheRecord>();
    const { url } = await replying(
      ok(),
      (res) => {
        res.writeHead(200, { "content-type": "application/json", "set-cookie": "seen=1" });
        res.end(JSON.stringify(BOOK));
      },
      status(503),
    );
    const client = library(url, { ttl: 0, staleIfError: 60_000, storage });

    await client.book();
    await client.book();

    expect(storage.size).toBe(0);
    expect(await failure(client.book())).toBeInstanceOf(HTTPError);
  });
});

describe("a cache with ttl 0", () => {
  it("asks the API on every call", async () => {
    const { url, seen } = await replying(ok());
    const client = library(url, { ttl: 0, staleIfError: 60_000 });

    await client.book();
    await client.book();

    expect(seen).toHaveLength(2);
  });

  it("is refused without staleIfError, as one giving nothing it keeps", () => {
    expect(() => cacheMiddleware({ scope: "public", ttl: 0 })).toThrow(
      expect.objectContaining({
        code: "CACHE_OPTIONS_INVALID",
        message: expect.stringContaining("staleIfError"),
      }),
    );
  });
});

describe("staleIfError", () => {
  it.each([-1, Number.POSITIVE_INFINITY, Number.NaN, "1d"])("refuses %s", (value) => {
    expect(() => cacheMiddleware({ scope: "public", staleIfError: value as number })).toThrow(
      expect.objectContaining({ code: "CACHE_OPTIONS_INVALID" }),
    );
  });

  it("keeps a record for ttl and staleIfError together", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    const storage = new Map<string, CacheRecord>();
    const { url } = await replying(ok());
    const client = library(url, { ttl: 1_000, staleIfError: 60_000, storage });

    await client.book();

    expect([...storage.values()].map((record) => record.expiresAt)).toEqual([61_000]);
  });
});

/* The classes the failures above surface as, named so a refactor that renames one fails here. */
it("names the failures it stands in for by their classes", () => {
  expect([NetworkError.name, TimeoutError.name, HTTPError.name]).toEqual([
    "NetworkError",
    "TimeoutError",
    "HTTPError",
  ]);
});
