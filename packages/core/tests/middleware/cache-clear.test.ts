/**
 * A cache's `clear` deletes what its store keeps — every record, a
 * partition's, or those a test picks by what their key names — and no key a
 * cache did not write; a call under way when its record is cleared — from
 * its start, before its key is known too — keeps nothing it brings back and
 * is answered with nothing it read of the record, so a sign-out leaves no
 * answer of the user's behind, and no failure after it is answered with one.
 * A store that fails fails the clear, so the application may try again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createCaller } from "../../src/caller";
import { courier, defineApi } from "../../src/define/index";
import { HTTPError } from "../../src/errors";
import {
  type CacheKey,
  type CacheMiddleware,
  type CacheRecord,
  type CacheStore,
  cacheMiddleware,
  type Middleware,
} from "../../src/middleware";
import { studioHooks } from "../../src/studio";
import { sendJson, startUpstream, type Upstream } from "../helpers/middleware-upstream";

const { endpoint } = courier();

const Book = z.object({ title: z.string() });

let upstream: Upstream | undefined;

afterEach(async () => {
  delete studioHooks.onCacheInvalidate;
  await upstream?.close();
  upstream = undefined;
});

/** An upstream answering a book, or a 503 once `failing` says so. */
async function books(failing: () => boolean = () => false): Promise<Upstream> {
  upstream = await startUpstream((req, res) =>
    failing()
      ? sendJson(res, 503, { message: "down" })
      : sendJson(res, 200, {
          title: `Book ${new URL(req.url ?? "", "http://x").searchParams.get("id")}`,
        }),
  );
  return upstream;
}

function library(url: string, cache: CacheMiddleware, before: Middleware[] = []) {
  return createCaller(
    defineApi({
      name: "library",
      baseURL: url,
      middleware: [...before, cache],
      endpoints: {
        book: endpoint.get("book").variables<{ id: number }>().response(Book),
        shelf: endpoint.get("shelf").response(Book),
      },
    }),
  );
}

/**
 * A store over a map whose reads, once `hold` is called, wait after reading
 * until `release`: a read that answers with what the map held before a clear
 * that ran in the meantime.
 */
function heldReads(map = new Map<string, CacheRecord>()) {
  let holding = false;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let read: () => void = () => undefined;
  const reading = new Promise<void>((resolve) => {
    read = resolve;
  });
  const storage: CacheStore = {
    get: async (key) => {
      const record = map.get(key);
      if (holding) {
        read();
        await released;
      }
      return record;
    },
    set: (key, record) => void map.set(key, record),
    delete: (key) => map.delete(key),
    keys: () => map.keys(),
  };
  const hold = () => {
    holding = true;
  };
  return { map, storage, reading, release, hold };
}

/** A middleware before the cache that runs `entered` once the cache has the call. */
function entering(entered: () => void, headers: Record<string, string> = {}): Middleware {
  return {
    name: "entering",
    phase: "wrap",
    handler: (ctx, next) => {
      for (const [name, value] of Object.entries(headers)) ctx.headers.set(name, value);
      const answered = next();
      entered();
      return answered;
    },
  };
}

describe("clear", () => {
  it("deletes every record its store keeps, and no key a cache did not write", async () => {
    const storage = new Map<string, unknown>([["settings", { theme: "dark" }]]);
    const { url } = await books();
    let user = "ann";
    const cache = cacheMiddleware({
      scope: () => user,
      storage: storage as Map<string, CacheRecord>,
    });
    const client = library(url, cache);
    await client.book({ id: 1 });
    user = "bob";
    await client.book({ id: 1 });

    await cache.clear();

    expect([...storage.keys()]).toEqual(["settings"]);
  });

  it("deletes a partition's records alone", async () => {
    const storage = new Map<string, CacheRecord>();
    const { url, seen } = await books();
    let user = "ann";
    const cache = cacheMiddleware({ scope: () => user, storage });
    const client = library(url, cache);
    await client.book({ id: 1 });
    user = "bob";
    await client.book({ id: 1 });

    await cache.clear("ann");
    await client.book({ id: 1 });
    user = "ann";
    await client.book({ id: 1 });

    expect([...storage.keys()].map((key) => JSON.parse(key)[0])).toEqual(["bob", "ann"]);
    expect(seen).toHaveLength(3);
  });

  it("deletes the records a test picks, by what their key names", async () => {
    const storage = new Map<string, CacheRecord>();
    const { url } = await books();
    const cache = cacheMiddleware({ scope: "public", storage });
    const client = library(url, cache);
    await client.book({ id: 1 });
    await client.book({ id: 2 });
    await client.shelf();
    const named: CacheKey[] = [];

    await cache.clear((key) => {
      named.push(key);
      return key.method === "book" && (key.variables as { id: number }).id === 1;
    });

    expect(named).toContainEqual({
      partition: "public",
      source: "library",
      group: undefined,
      method: "book",
      variables: { id: 1 },
    });
    expect(named).toContainEqual(
      expect.objectContaining({ method: "shelf", variables: undefined }),
    );
    expect([...storage.keys()].map((key) => JSON.parse(key)[3])).toEqual(["book", "shelf"]);
  });

  it.each([
    ["a promise of its keys", (map: Map<string, CacheRecord>) => Promise.resolve([...map.keys()])],
    [
      "its keys one by one, as they come",
      async function* (map: Map<string, CacheRecord>) {
        yield* map.keys();
      },
    ],
  ])("reads a store that answers with %s", async (_name, keysOf) => {
    const map = new Map<string, CacheRecord>();
    const storage: CacheStore = {
      get: async (key) => map.get(key),
      set: async (key, record) => void map.set(key, record),
      delete: async (key) => map.delete(key),
      keys: () => keysOf(map),
    };
    const { url } = await books();
    const cache = cacheMiddleware({ scope: "public", storage });
    await library(url, cache).book({ id: 1 });

    await cache.clear();

    expect(map.size).toBe(0);
  });

  it("keeps nothing a call under way brings back for a partition it cleared", async () => {
    const storage = new Map<string, CacheRecord>();
    let answer: () => void = () => undefined;
    const answering = new Promise<void>((resolve) => {
      answer = resolve;
    });
    upstream = await startUpstream((req, res) => {
      const id = new URL(req.url ?? "", "http://x").searchParams.get("id");
      void answering.then(() => sendJson(res, 200, { title: `Book ${id}` }));
    });
    const users = ["ann", "bob"];
    const cache = cacheMiddleware({ scope: () => users.shift() ?? "nobody", storage });
    const client = library(upstream.url, cache);
    const calls = [client.book({ id: 1 }), client.book({ id: 2 })];
    await vi.waitFor(() => expect(upstream?.seen).toHaveLength(2));

    await cache.clear("ann");
    answer();

    expect(await Promise.all(calls)).toEqual([{ title: "Book 1" }, { title: "Book 2" }]);
    expect([...storage.keys()].map((key) => JSON.parse(key)[0])).toEqual(["bob"]);
  });

  it("deletes the record a call under way was writing as it cleared", async () => {
    const map = new Map<string, CacheRecord>();
    let write: () => void = () => undefined;
    const writing = new Promise<void>((resolve) => {
      write = resolve;
    });
    let asked: () => void = () => undefined;
    const asking = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const storage: CacheStore = {
      get: (key) => map.get(key),
      set: async (key, record) => {
        asked();
        await writing;
        map.set(key, record);
      },
      delete: (key) => map.delete(key),
      keys: () => map.keys(),
    };
    const { url } = await books();
    const cache = cacheMiddleware({ scope: "public", storage });
    const call = library(url, cache).book({ id: 1 });
    await asking;

    await cache.clear();
    write();

    expect(await call).toEqual({ title: "Book 1" });
    expect(map.size).toBe(0);
  });

  it("answers a call under way with nothing it read of a record it deleted", async () => {
    const { map, storage, reading, release, hold } = heldReads();
    let answers = 0;
    upstream = await startUpstream((_req, res) => {
      answers += 1;
      sendJson(res, 200, { title: `Book 1, answer ${answers}` });
    });
    const cache = cacheMiddleware({ scope: "public", storage });
    const client = library(upstream.url, cache);
    await client.book({ id: 1 });
    hold();
    const call = client.book({ id: 1 });
    await reading;

    await cache.clear();
    release();

    expect(await call).toEqual({ title: "Book 1, answer 2" });
    expect(map.size).toBe(0);
  });

  it("keeps nothing a call brings back when it cleared as the call read its record", async () => {
    const { map, storage, reading, release, hold } = heldReads();
    const { url } = await books();
    const cache = cacheMiddleware({ scope: "public", storage });
    hold();
    const call = library(url, cache).book({ id: 1 });
    await reading;

    await cache.clear();
    release();

    expect(await call).toEqual({ title: "Book 1" });
    expect(map.size).toBe(0);
  });

  it("keeps nothing a call brings back when it cleared before the call's key was known", async () => {
    const storage = new Map<string, CacheRecord>();
    const { url } = await books();
    const cache = cacheMiddleware({ scope: "session", storage });
    let entered: () => void = () => undefined;
    const inCache = new Promise<void>((resolve) => {
      entered = resolve;
    });
    /* Signed in: the call's key waits for the digest of its credentials. */
    const signedIn = entering(entered, { authorization: "Bearer ann" });
    const call = library(url, cache, [signedIn]).book({ id: 1 });
    await inCache;

    await cache.clear();

    expect(await call).toEqual({ title: "Book 1" });
    expect(storage.size).toBe(0);
  });

  it("keeps nothing a call that waited for another's miss brings back", async () => {
    const storage = new Map<string, CacheRecord>();
    let answer: () => void = () => undefined;
    const answering = new Promise<void>((resolve) => {
      answer = resolve;
    });
    upstream = await startUpstream((_req, res) => {
      void answering.then(() => sendJson(res, 200, { title: "Book 1" }));
    });
    let entered = 0;
    const cache = cacheMiddleware({ scope: "public", storage });
    const counted = entering(() => {
      entered += 1;
    });
    const client = library(upstream.url, cache, [counted]);
    const first = client.book({ id: 1 });
    await vi.waitFor(() => expect(upstream?.seen).toHaveLength(1));
    const second = client.book({ id: 1 });
    await vi.waitFor(() => expect(entered).toBe(2));

    await cache.clear();
    answer();

    expect(await Promise.all([first, second])).toEqual([{ title: "Book 1" }, { title: "Book 1" }]);
    expect(upstream.seen).toHaveLength(2);
    expect(storage.size).toBe(0);
  });

  it("leaves nothing to stand in for a failure after it", async () => {
    let down = false;
    const { url } = await books(() => down);
    const cache = cacheMiddleware({ scope: "public", ttl: 0, staleIfError: 60_000 });
    const client = library(url, cache);
    await client.book({ id: 1 });

    await cache.clear();
    down = true;

    expect(await client.book({ id: 1 }).catch((error: unknown) => error)).toBeInstanceOf(HTTPError);
  });

  it("tells Studio of each record it deleted", async () => {
    const invalidated = vi.fn();
    studioHooks.onCacheInvalidate = invalidated;
    const storage = new Map<string, CacheRecord>();
    const { url } = await books();
    const cache = cacheMiddleware({ scope: "public", storage });
    await library(url, cache).book({ id: 1 });
    const [key] = storage.keys();

    await cache.clear();

    expect(invalidated).toHaveBeenCalledOnce();
    expect(invalidated).toHaveBeenCalledWith(expect.objectContaining({ key, reason: "cleared" }));
  });

  it.each([
    ["list its keys", { keys: () => Promise.reject(new Error("disk gone")) }],
    ["delete a record", { delete: () => Promise.reject(new Error("disk gone")) }],
  ])("fails when its store cannot %s, for the application to try again", async (_name, failing) => {
    const map = new Map<string, CacheRecord>();
    const { url } = await books();
    const cache = cacheMiddleware({
      scope: "public",
      storage: {
        get: (key) => map.get(key),
        set: (key, record) => map.set(key, record),
        delete: (key) => map.delete(key),
        keys: () => map.keys(),
        ...failing,
      },
    });
    await library(url, cache).book({ id: 1 });

    await expect(cache.clear()).rejects.toThrow("disk gone");
  });
});
