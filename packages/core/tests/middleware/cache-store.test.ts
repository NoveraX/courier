/**
 * Where a cache keeps its records: a store that answers later, as one on
 * disk does, holding records JSON writes and reads back whole, under keys
 * anyone can read. A store that fails fails no call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type CacheRecord,
  type CacheStore,
  cacheMiddleware,
  memoryCacheStore,
} from "../../src/middleware/index";
import type {
  MiddlewareContext,
  MiddlewareResponse,
  WrapHandler,
} from "../../src/middleware/types";

function contextFor(variables?: unknown): MiddlewareContext {
  return {
    source: "books",
    group: "shelf",
    method: "page",
    variables,
    headers: new Headers(),
    kind: "query",
  };
}

/** An API answering each call with its count, and the headers a page of books comes with. */
function counting() {
  let calls = 0;
  return {
    next: (): Promise<MiddlewareResponse> => {
      calls += 1;
      return Promise.resolve({
        status: 200,
        data: { page: calls, titles: ["Moby-Dick"] },
        headers: new Headers({ "content-type": "application/json", etag: `"v${calls}"` }),
      });
    },
    get calls() {
      return calls;
    },
  };
}

/** A store keeping its records as text, answering each call a turn later, as AsyncStorage does. */
function textStore() {
  const text = new Map<string, string>();
  const later = <TValue>(value: TValue) =>
    new Promise<TValue>((resolve) => setTimeout(() => resolve(value), 1));
  const store: CacheStore = {
    get: async (key) => {
      const value = text.get(key);
      return later(value === undefined ? undefined : (JSON.parse(value) as CacheRecord));
    },
    set: async (key, record) => {
      text.set(key, JSON.stringify(record));
      await later(undefined);
    },
    delete: async (key) => {
      text.delete(key);
      await later(undefined);
    },
    keys: async () => later([...text.keys()]),
  };
  return { ...store, text };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a cache whose store answers later", () => {
  it("answers from it", async () => {
    const handler = cacheMiddleware({ scope: "public", storage: textStore() })
      .handler as WrapHandler;
    const api = counting();

    await handler(contextFor(), api.next);
    const second = await handler(contextFor(), api.next);

    expect(second.data).toEqual({ page: 1, titles: ["Moby-Dick"] });
    expect(api.calls).toBe(1);
  });

  it("gives back the answer's headers, which the store kept as text", async () => {
    const handler = cacheMiddleware({ scope: "public", storage: textStore() })
      .handler as WrapHandler;
    const api = counting();

    await handler(contextFor(), api.next);
    const second = await handler(contextFor(), api.next);

    expect(second.headers.get("etag")).toBe('"v1"');
    expect(second.headers.get("content-type")).toBe("application/json");
  });
});

describe("a cache's record", () => {
  it("is what JSON writes and reads back whole, its body the data as JSON text", async () => {
    const storage = textStore();
    const handler = cacheMiddleware({ scope: "public", ttl: 30_000, storage })
      .handler as WrapHandler;
    const before = Date.now();

    await handler(contextFor(), counting().next);

    const [text] = [...storage.text.values()];
    const record = JSON.parse(text ?? "null") as CacheRecord;
    expect(record).toEqual({
      status: 200,
      headers: [
        ["content-type", "application/json"],
        ["etag", '"v1"'],
      ],
      /* A chain run by hand has no endpoint the answer came from: it is kept as it was given. */
      body: '{"page":1,"titles":["Moby-Dick"]}',
      given: true,
      storedAt: expect.any(Number),
      expiresAt: record.storedAt + 30_000,
    });
    expect(record.storedAt).toBeGreaterThanOrEqual(before);
  });

  it("is kept under its partition, its endpoint and its variables, as JSON reads them back", async () => {
    const storage = textStore();
    const handler = cacheMiddleware({ scope: "public", storage }).handler as WrapHandler;

    await handler(contextFor({ shelf: 7, page: 2 }), counting().next);

    const [key] = [...storage.text.keys()];
    expect(JSON.parse(key ?? "null")).toEqual([
      "public",
      "books",
      "shelf",
      "page",
      { page: 2, shelf: 7 },
    ]);
  });

  it("is found whatever order the variables' fields were written in", async () => {
    const handler = cacheMiddleware({ scope: "public" }).handler as WrapHandler;
    const api = counting();

    await handler(contextFor({ shelf: 7, filter: { lang: "en", age: 9 } }), api.next);
    await handler(contextFor({ filter: { age: 9, lang: "en" }, shelf: 7 }), api.next);

    expect(api.calls).toBe(1);
  });

  it("is a record the store may delete once it expires, which no call answers with", async () => {
    vi.useFakeTimers();
    try {
      const storage = new Map<string, CacheRecord>();
      const handler = cacheMiddleware({ scope: "public", ttl: 1_000, storage })
        .handler as WrapHandler;
      const api = counting();

      await handler(contextFor(), api.next);
      vi.advanceTimersByTime(1_000);
      const second = await handler(contextFor(), api.next);

      expect(second.data).toEqual({ page: 2, titles: ["Moby-Dick"] });
      expect([...storage.values()].map((record) => JSON.parse(record.body))).toEqual([
        { page: 2, titles: ["Moby-Dick"] },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a record of the endpoint's answer as it came", () => {
  it("is left for the calls that read it, when a chain run by hand finds it", async () => {
    const now = Date.now();
    const storage = new Map<string, CacheRecord>([
      [
        JSON.stringify(["public", "books", "shelf", "page", null]),
        { status: 200, headers: [], body: '{"page":0}', storedAt: now, expiresAt: now + 60_000 },
      ],
    ]);
    const dropped = vi.spyOn(storage, "delete");
    const handler = cacheMiddleware({ scope: "public", storage }).handler as WrapHandler;
    const api = counting();

    const answer = await handler(contextFor(), api.next);

    expect(answer.data).toEqual({ page: 1, titles: ["Moby-Dick"] });
    expect(dropped).not.toHaveBeenCalled();
  });
});

describe("a record past this cache's ttl", () => {
  it("is left in a store another cache keeps it longer in, and the call goes to the API", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    try {
      const storage = new Map<string, CacheRecord>();
      const dropped = vi.spyOn(storage, "delete");
      const keeping = cacheMiddleware({ scope: "public", ttl: 60_000, storage })
        .handler as WrapHandler;
      const reading = cacheMiddleware({ scope: "public", ttl: 1_000, storage })
        .handler as WrapHandler;
      const api = counting();

      await keeping(contextFor(), api.next);
      vi.setSystemTime(5_000);
      const answer = await reading(contextFor(), api.next);

      expect(answer.data).toEqual({ page: 2, titles: ["Moby-Dick"] });
      expect(dropped).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a call whose variables JSON cannot write faithfully", () => {
  it.each([
    ["a Blob, which JSON writes as {}", { cover: new Blob(["front"]) }],
    ["a Map, which JSON writes as {}", { shelves: new Map([["top", 1]]) }],
    ["bytes, which JSON writes field by field", { digest: new Uint8Array([1, 2]) }],
  ])("is not cached: %s", async (_name, variables) => {
    const handler = cacheMiddleware({ scope: "public" }).handler as WrapHandler;
    const api = counting();

    await handler(contextFor(variables), api.next);
    await handler(contextFor(variables), api.next);

    expect(api.calls).toBe(2);
  });

  it("is answered rather than failed when it holds a BigInt, which JSON cannot write", async () => {
    const handler = cacheMiddleware({ scope: "public" }).handler as WrapHandler;

    const answer = await handler(contextFor({ id: 10n }), counting().next);

    expect(answer.status).toBe(200);
  });
});

describe("a cache whose store fails", () => {
  it("answers every call from the API, and says so once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing: CacheStore = {
      get: () => Promise.reject(new Error("disk unavailable")),
      set: () => Promise.reject(new Error("disk full")),
      delete: () => Promise.reject(new Error("disk unavailable")),
      keys: () => Promise.reject(new Error("disk unavailable")),
    };
    const handler = cacheMiddleware({ scope: "public", storage: failing }).handler as WrapHandler;
    const api = counting();

    const answers = [await handler(contextFor(), api.next), await handler(contextFor(), api.next)];

    expect(answers.map((answer) => answer.data)).toEqual([
      { page: 1, titles: ["Moby-Dick"] },
      { page: 2, titles: ["Moby-Dick"] },
    ]);
    const said = warn.mock.calls.map((call) => String(call[1]));
    expect(said.filter((line) => line.includes("could not read"))).toHaveLength(1);
    expect(said.filter((line) => line.includes("could not write"))).toHaveLength(1);
  });

  it("takes a record it cannot read for none, and deletes it", async () => {
    /* What 0.9.1 wrote: the answer as it stood, with a Headers JSON had turned into {}. */
    const storage = textStore();
    const handler = cacheMiddleware({ scope: "public", storage }).handler as WrapHandler;
    await handler(contextFor(), counting().next);
    const [key] = [...storage.text.keys()];
    if (key === undefined) throw new Error("nothing was kept");
    storage.text.set(
      key,
      JSON.stringify({ data: { status: 200, headers: {}, data: [] }, expiry: Date.now() + 60_000 }),
    );
    const api = counting();

    const answer = await handler(contextFor(), api.next);

    expect(answer.data).toEqual({ page: 1, titles: ["Moby-Dick"] });
    expect(api.calls).toBe(1);
    expect(JSON.parse(storage.text.get(key) ?? "null")).toMatchObject({ status: 200 });
  });
});

describe("the options a cache is made with", () => {
  it.each([
    ["no scope", {}, /needs a scope/],
    ["a scope of another name", { scope: "user" }, /scope cannot be user/],
    ["a negative ttl", { scope: "public", ttl: -1 }, /ttl cannot be -1/],
    [
      "an endless ttl",
      { scope: "public", ttl: Number.POSITIVE_INFINITY },
      /ttl cannot be Infinity/,
    ],
    [
      "a store with no keys",
      { scope: "public", storage: { get() {}, set() {}, delete() {} } },
      /storage/,
    ],
    [
      "maxEntries, which is the memory store's",
      { scope: "public", maxEntries: 10 },
      /memoryCacheStore\(\{ maxEntries \}\)/,
    ],
    ["an option it does not have", { scope: "public", ttlMs: 10 }, /has no option "ttlMs"/],
  ])("refuse %s", (_name, options, message) => {
    expect(() => cacheMiddleware(options as never)).toThrow(
      expect.objectContaining({
        code: "CACHE_OPTIONS_INVALID",
        message: expect.stringMatching(message),
      }),
    );
  });
});

describe("memoryCacheStore", () => {
  const recordOf = (body: string): CacheRecord => ({
    status: 200,
    headers: [],
    body,
    storedAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  });

  it("drops the record read longest ago once it holds maxEntries", async () => {
    const store = memoryCacheStore({ maxEntries: 2 });
    store.set("a", recordOf("a"));
    store.set("b", recordOf("b"));
    store.get("a");
    store.set("c", recordOf("c"));

    expect([...(await store.keys())].sort()).toEqual(["a", "c"]);
    expect(store.size).toBe(2);
  });

  it("gives no record past its expiresAt, and drops it", () => {
    const store = memoryCacheStore();
    store.set("a", { ...recordOf("a"), expiresAt: Date.now() - 1 });

    expect(store.get("a")).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it("refuses a bound that is no whole number from 1", () => {
    expect(() => memoryCacheStore({ maxEntries: 0 })).toThrow(
      expect.objectContaining({ code: "CACHE_OPTIONS_INVALID" }),
    );
  });
});
