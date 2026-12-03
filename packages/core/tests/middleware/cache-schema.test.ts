/**
 * A cache keeps the endpoint's answer as the API sent it, as JSON text, and
 * reads it again through the endpoint's schema and `.map()` stages each time
 * it gives it: a store that keeps text keeps all an answer is, whatever the
 * schema makes of it, and a newer version reads what an older one kept with
 * its own schema. An answer a middleware gave in the endpoint's place is
 * kept as it was given; one JSON does not keep whole is not kept.
 */
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createCaller } from "../../src/caller";
import { defineApi } from "../../src/define/api";
import { courier } from "../../src/define/courier";
import {
  type CacheRecord,
  type CacheStore,
  cacheMiddleware,
  defineMiddleware,
} from "../../src/middleware/index";
import type { Middleware } from "../../src/middleware/types";
import { studioHooks } from "../../src/studio";
import { sendJson, startUpstream, type Upstream } from "../helpers/middleware-upstream";

const { endpoint } = courier();

const BOOK = { title: "Moby-Dick", pages: 635, published: "1851-10-18" };

/* The key a call to the library's book is kept under in a "public" cache. */
const BOOK_KEY = JSON.stringify(["public", "library", null, "book", null]);

let upstream: Upstream | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await upstream?.close();
  upstream = undefined;
});

/** A store keeping its records as text, as one on disk does. */
function textStore() {
  const text = new Map<string, string>();
  const store: CacheStore = {
    get: (key) => {
      const value = text.get(key);
      return value === undefined ? undefined : (JSON.parse(value) as CacheRecord);
    },
    set: (key, record) => text.set(key, JSON.stringify(record)),
    delete: (key) => text.delete(key),
    keys: () => text.keys(),
  };
  const records = () => [...text.values()].map((value) => JSON.parse(value) as CacheRecord);
  return { ...store, text, records, bodies: () => records().map(({ body }) => JSON.parse(body)) };
}

async function answering(...bodies: unknown[]): Promise<Upstream> {
  upstream = await startUpstream((_req, res, index) =>
    sendJson(res, 200, bodies[Math.min(index, bodies.length - 1)]),
  );
  return upstream;
}

/** The library's API as one version of the app defines it: its book read through `response`. */
function version<TBook>(
  url: string,
  response: StandardSchemaV1<unknown, TBook>,
  middleware: Middleware[],
) {
  return createCaller(
    defineApi({
      name: "library",
      baseURL: url,
      middleware,
      endpoints: { book: endpoint.get("book").response(response) },
    }),
  );
}

const Dated = z.object({
  title: z.string(),
  published: z.string().transform((day) => new Date(day)),
});

function warnings(): () => string[] {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  return () => warn.mock.calls.map((call) => String(call[1]));
}

describe("a cached answer", () => {
  it("is kept as the API sent it, as JSON text", async () => {
    const { url } = await answering(BOOK);
    const storage = textStore();
    const client = version(url, Dated, [cacheMiddleware({ scope: "public", storage })]);

    await client.book();

    expect(storage.records()).toEqual([expect.objectContaining({ body: JSON.stringify(BOOK) })]);
    expect(storage.records()[0]).not.toHaveProperty("given");
  });

  it("is given as the schema makes it, a Date among it, from a store that keeps text", async () => {
    const { url, seen } = await answering(BOOK);
    const client = version(url, Dated, [
      cacheMiddleware({ scope: "public", storage: textStore() }),
    ]);

    const first = await client.book();
    const second = await client.book();

    expect(second.published).toBeInstanceOf(Date);
    expect(second.published.toISOString()).toBe(first.published.toISOString());
    expect(seen).toHaveLength(1);
  });

  it("is read with the schema of the version that reads it", async () => {
    const { url, seen } = await answering(BOOK);
    const storage = textStore();
    const older = version(url, z.object({ title: z.string() }), [
      cacheMiddleware({ scope: "public", storage }),
    ]);
    const newer = version(url, z.object({ title: z.string(), pages: z.number() }), [
      cacheMiddleware({ scope: "public", storage }),
    ]);

    await older.book();
    const read = await newer.book();

    expect(read).toEqual({ title: "Moby-Dick", pages: 635 });
    expect(seen).toHaveLength(1);
  });

  it("is deleted once the schema refuses it, Studio told why, and the API asked again", async () => {
    const { url, seen } = await answering({ title: "Moby-Dick" }, BOOK);
    const storage = textStore();
    const invalidated = vi.fn();
    const saved = studioHooks.onCacheInvalidate;
    studioHooks.onCacheInvalidate = invalidated;
    try {
      const older = version(url, z.object({ title: z.string() }), [
        cacheMiddleware({ scope: "public", storage }),
      ]);
      const newer = version(url, z.object({ title: z.string(), pages: z.number() }), [
        cacheMiddleware({ scope: "public", storage }),
      ]);

      await older.book();
      const read = await newer.book();

      expect(read).toEqual({ title: "Moby-Dick", pages: 635 });
      expect(seen).toHaveLength(2);
      expect(storage.bodies()).toEqual([BOOK]);
      expect(invalidated).toHaveBeenCalledWith(
        expect.objectContaining({ key: BOOK_KEY, reason: "unreadable" }),
      );
    } finally {
      studioHooks.onCacheInvalidate = saved;
    }
  });

  it("goes through the endpoint's .map() stages each time it is given", async () => {
    const { url, seen } = await answering(BOOK);
    const heading = vi.fn((book: { title: string }) => ({ heading: book.title.toUpperCase() }));
    const client = createCaller(
      defineApi({
        name: "library",
        baseURL: url,
        middleware: [cacheMiddleware({ scope: "public" })],
        endpoints: {
          book: endpoint
            .get("book")
            .response(z.object({ title: z.string() }))
            .map(heading),
        },
      }),
    );

    await client.book();
    const second = await client.book();

    expect(second).toEqual({ heading: "MOBY-DICK" });
    expect(heading).toHaveBeenCalledTimes(2);
    expect(seen).toHaveLength(1);
  });

  it("is kept as it came by a cache on the source and one on the endpoint alike", async () => {
    const { url, seen } = await answering(BOOK);
    const outer = textStore();
    const inner = textStore();
    const client = createCaller(
      defineApi({
        name: "library",
        baseURL: url,
        middleware: [cacheMiddleware({ scope: "public", storage: outer })],
        endpoints: {
          book: endpoint
            .get("book")
            .use(cacheMiddleware({ scope: "public", storage: inner }))
            .response(Dated),
        },
      }),
    );

    await client.book();
    outer.text.clear();
    /* The cache further in gives it now, and the one further out keeps it as the API sent it. */
    const second = await client.book();

    expect(second.published).toBeInstanceOf(Date);
    expect(seen).toHaveLength(1);
    expect([...outer.records(), ...inner.records()]).toEqual([
      expect.objectContaining({ body: JSON.stringify(BOOK) }),
      expect.objectContaining({ body: JSON.stringify(BOOK) }),
    ]);
    expect(outer.records()[0]).not.toHaveProperty("given");
  });
});

describe("an answer a middleware gave in the endpoint's place", () => {
  it("is kept and given as it was given", async () => {
    const { url, seen } = await answering(BOOK);
    const storage = textStore();
    const shelved = defineMiddleware("shelved", "after", (_ctx, response) => ({
      ...response,
      data: { shelf: 7, ...Object(response.data) },
    }));
    const client = version(url, z.object({ title: z.string() }), [
      cacheMiddleware({ scope: "public", storage }),
      shelved,
    ]);

    await client.book();
    const second = await client.book();

    expect(second).toEqual({ shelf: 7, title: "Moby-Dick" });
    expect(storage.records()).toEqual([
      expect.objectContaining({ body: '{"shelf":7,"title":"Moby-Dick"}', given: true }),
    ]);
    expect(seen).toHaveLength(1);
  });
});

describe("an answer JSON does not keep whole", () => {
  it("is not kept when the endpoint gives it, and the log names the endpoint once", async () => {
    const said = warnings();
    upstream = await startUpstream((_req, res) => res.end("cover"));
    const client = createCaller(
      defineApi({
        name: "library",
        baseURL: upstream.url,
        responseType: "blob",
        middleware: [cacheMiddleware({ scope: "public" })],
        endpoints: { cover: endpoint.get("cover").response<Blob>() },
      }),
    );

    await client.cover();
    const second = await client.cover();

    expect(await second.text()).toBe("cover");
    expect(upstream.seen).toHaveLength(2);
    const named = said().filter((message) => message.includes("library.cover"));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("(Blob)");
  });

  it("is not kept when a middleware after the cache puts it in, and the log says where the cache goes", async () => {
    const said = warnings();
    const { url, seen } = await answering(BOOK);
    const checked = defineMiddleware("checked", "after", (_ctx, response) => ({
      ...response,
      data: { ...Object(response.data), checkedAt: new Date(0) },
    }));
    const client = version(url, z.object({ title: z.string() }), [
      cacheMiddleware({ scope: "public" }),
      checked,
    ]);

    await client.book();
    await client.book();

    expect(seen).toHaveLength(2);
    const named = said().filter((message) => message.includes("library.book"));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("(Date)");
    expect(named[0]).toContain("after the middleware that changes the answer");
  });
});

describe("a record whose body is no JSON", () => {
  it("is deleted, and the API asked again", async () => {
    const { url, seen } = await answering(BOOK);
    const storage = textStore();
    const now = Date.now();
    storage.text.set(
      BOOK_KEY,
      JSON.stringify({
        status: 200,
        headers: [],
        body: "{",
        storedAt: now,
        expiresAt: now + 60_000,
      }),
    );
    const client = version(url, Dated, [cacheMiddleware({ scope: "public", storage })]);

    const read = await client.book();

    expect(read.title).toBe("Moby-Dick");
    expect(seen).toHaveLength(1);
    expect(storage.bodies()).toEqual([BOOK]);
  });
});
