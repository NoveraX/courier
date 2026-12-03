/**
 * `keyValueCacheStore` keeps a cache's records in a store of strings —
 * AsyncStorage, expo-sqlite's kv-store, `localStorage` — as JSON text under
 * a prefix, so the last answer outlives a restart; it lists its own keys,
 * leaving the store's others alone, and sweeps once what has expired.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createCaller } from "../../src/caller";
import { courier, defineApi } from "../../src/define/index";
import { type CacheStore, cacheMiddleware, keyValueCacheStore } from "../../src/middleware";
import { sendJson, startUpstream, type Upstream } from "../helpers/middleware-upstream";

const { endpoint } = courier();

const Book = z.object({ title: z.string(), published: z.coerce.date() });
const BOOK_KEY = JSON.stringify(["public", "library", null, "book", null]);

let upstream: Upstream | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await upstream?.close();
  upstream = undefined;
});

/** AsyncStorage's shape, over a map of strings: every method answers with a promise. */
function asyncStorage(items = new Map<string, string>()) {
  return {
    items,
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => void items.set(key, value),
    removeItem: async (key: string) => void items.delete(key),
    getAllKeys: async () => [...items.keys()],
  };
}

/** The Web Storage API's shape: it answers at once, and lists its keys by length and key. */
function webStorage(items = new Map<string, string>()) {
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
  };
}

/** An API that answers the book while `down` says it is up. */
async function library(down: () => boolean = () => false): Promise<Upstream> {
  upstream = await startUpstream((_req, res) =>
    down()
      ? sendJson(res, 503, { message: "down" })
      : sendJson(res, 200, { title: "Moby-Dick", published: "1851-10-18" }),
  );
  return upstream;
}

function client(url: string, storage: CacheStore) {
  const cache = cacheMiddleware({ scope: "public", ttl: 0, staleIfError: 60_000, storage });
  return {
    cache,
    caller: createCaller(
      defineApi({
        name: "library",
        baseURL: url,
        middleware: [cache],
        endpoints: { book: endpoint.get("book").response(Book) },
      }),
    ),
  };
}

describe("keyValueCacheStore", () => {
  it("keeps each record as JSON text under its prefix, read back after a restart", async () => {
    let down = false;
    const { url } = await library(() => down);
    const disk = asyncStorage();
    await client(url, keyValueCacheStore(disk)).caller.book();

    down = true;
    const restarted = client(url, keyValueCacheStore(disk));
    const read = await restarted.caller.book();

    expect([...disk.items.keys()]).toEqual([`courier-cache:${BOOK_KEY}`]);
    expect(JSON.parse(disk.items.get(`courier-cache:${BOOK_KEY}`) ?? "")).toMatchObject({
      status: 200,
      body: '{"title":"Moby-Dick","published":"1851-10-18"}',
    });
    expect(read).toEqual({ title: "Moby-Dick", published: new Date("1851-10-18") });
  });

  it.each([
    ["getAllKeys", asyncStorage],
    ["length and key", webStorage],
  ])(
    "lists its own keys by %s, and a clear leaves the store's others alone",
    async (_how, make) => {
      const { url } = await library();
      const disk = make(new Map([["theme", "dark"]]));
      const store = keyValueCacheStore(disk, { prefix: "books:" });
      const { cache, caller } = client(url, store);
      await caller.book();

      expect([...(await store.keys())]).toEqual([BOOK_KEY]);
      await cache.clear();
      expect([...disk.items]).toEqual([["theme", "dark"]]);
    },
  );

  it("gives back what is no record for the cache to delete", async () => {
    const { url, seen } = await library();
    const disk = asyncStorage(new Map([[`courier-cache:${BOOK_KEY}`, "{ not json"]]));

    await client(url, keyValueCacheStore(disk)).caller.book();

    expect(seen).toHaveLength(1);
    expect(JSON.parse(disk.items.get(`courier-cache:${BOOK_KEY}`) ?? "")).toMatchObject({
      status: 200,
    });
  });

  it("sweeps once, after its first write, the records past their time and what is no record", async () => {
    vi.useFakeTimers({ now: 100_000, toFake: ["Date"] });
    const { url } = await library();
    const record = (expiresAt: number) =>
      JSON.stringify({ status: 200, headers: [], body: "1", storedAt: 0, expiresAt });
    const key = (method: string) =>
      `courier-cache:${JSON.stringify(["public", "library", null, method, null])}`;
    const disk = asyncStorage(
      new Map([
        [key("old"), record(50_000)],
        [key("broken"), "{"],
        [key("fresh"), record(200_000)],
        ["courier-cache:not a cache key", "kept"],
        ["theme", "dark"],
      ]),
    );
    const store = keyValueCacheStore(disk);

    await client(url, store).caller.book();

    await vi.waitFor(() => expect(disk.items.has(key("old"))).toBe(false));
    expect([...disk.items.keys()].sort()).toEqual(
      [key("fresh"), key("book"), "courier-cache:not a cache key", "theme"].sort(),
    );
    expect(await store.sweep()).toBe(0);
  });

  it.each<[string, unknown]>([
    ["no store", undefined],
    [
      "a store without removeItem",
      { getItem: () => null, setItem: () => undefined, getAllKeys: () => [] },
    ],
    [
      "a store it cannot list",
      { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    ],
  ])("refuses %s as it is made", (_name, storage) => {
    expect(() => keyValueCacheStore(storage as never)).toThrow(
      expect.objectContaining({ code: "CACHE_OPTIONS_INVALID" }),
    );
  });
});
