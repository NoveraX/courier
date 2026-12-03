/**
 * A cache's `clear` deletes what its store keeps — every record, a
 * partition's, or those a test picks by what their key names — and no key a
 * cache did not write; a call under way when its record is cleared keeps
 * nothing it brings back, so a sign-out leaves no answer of the user's
 * behind, and no failure after it is answered with one. A store that fails
 * fails the clear, so the application may try again.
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

function library(url: string, cache: CacheMiddleware) {
  return createCaller(
    defineApi({
      name: "library",
      baseURL: url,
      middleware: [cache],
      endpoints: {
        book: endpoint.get("book").variables<{ id: number }>().response(Book),
        shelf: endpoint.get("shelf").response(Book),
      },
    }),
  );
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
