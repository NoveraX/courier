import { ConfigurationError } from "../errors/configuration-error";
import { createLogger } from "../logger";
import { keyOf } from "./cache-clear";
import { type CacheRecord, isCacheRecord } from "./cache-record";
import type { CacheStore } from "./cache-store";

const log = createLogger("Middleware");

/**
 * A store of strings by key, as AsyncStorage, expo-sqlite's kv-store and
 * the Web Storage API's `localStorage` are: each method may answer at once
 * or with a promise. Its keys are listed by `getAllKeys`, or by `length`
 * and `key`.
 *
 * @example
 * ```ts
 * import Storage from "expo-sqlite/kv-store";
 * const storage: KeyValueStorage = Storage;
 * ```
 */
export interface KeyValueStorage {
  getItem(key: string): string | null | undefined | PromiseLike<string | null | undefined>;
  setItem(key: string, value: string): unknown;
  removeItem(key: string): unknown;
  /** Every key it holds, as AsyncStorage and expo-sqlite's kv-store list them. */
  getAllKeys?: (() => readonly string[] | PromiseLike<readonly string[]>) | undefined;
  /** How many keys it holds, as the Web Storage API says. */
  readonly length?: number | undefined;
  /** The key at an index, as the Web Storage API gives it. */
  key?: ((index: number) => string | null) | undefined;
}

/** Where in a key-value store a cache keeps its records. */
export interface KeyValueCacheStoreOptions {
  /** What each key the cache keeps starts with, so the store's others are left alone (default: `"courier-cache:"`) */
  prefix?: string | undefined;
}

/** A cache's store in a key-value store, which sweeps what has expired. */
export interface KeyValueCacheStore extends CacheStore {
  /** Every key a record is kept under, the prefix taken off. */
  keys(): Promise<string[]>;
  /**
   * Delete the records under the prefix that are past their time, and what
   * is no record: what no call reads again would stay for good. The store
   * sweeps once on its own, after its first write.
   *
   * @returns How many it deleted
   */
  sweep(): Promise<number>;
}

const DEFAULT_PREFIX = "courier-cache:";

/**
 * A cache's store in a store of strings — AsyncStorage, expo-sqlite's
 * kv-store, `localStorage` — so what a cache keeps outlives a restart. Each
 * record is kept as JSON text under the prefix and the cache's key; the
 * store's other keys are left alone, by `clear` too. A value that is no
 * record is given back for the cache to delete. Once, after its first
 * write, it sweeps the records past their time in the background, which
 * no call would read again.
 *
 * @param storage - The store of strings
 * @param options - The prefix of the keys the cache keeps
 * @returns The store, for a cache's `storage`
 * @throws {ConfigurationError} `CACHE_OPTIONS_INVALID`, for a store without `getItem`, `setItem`, `removeItem` and a way to list its keys
 * @example
 * ```ts
 * import Storage from "expo-sqlite/kv-store";
 *
 * cacheMiddleware({ scope: () => account.id ?? "guest", ttl: 0, staleIfError: 7 * 86_400_000, storage: keyValueCacheStore(Storage) });
 * ```
 */
export function keyValueCacheStore(
  storage: KeyValueStorage,
  options: KeyValueCacheStoreOptions = {},
): KeyValueCacheStore {
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  if (!isKeyValueStorage(storage) || typeof prefix !== "string") {
    throw new ConfigurationError(
      "CACHE_OPTIONS_INVALID",
      "A key-value store for a cache needs getItem, setItem and removeItem, getAllKeys or length and key to list its keys, and a prefix that is a string",
    );
  }
  let swept = false;

  const store: KeyValueCacheStore = {
    /* What the storage holds, for the cache to check: a value that is no record, it deletes. */
    async get(key) {
      const text = await storage.getItem(prefix + key);
      return text === null || text === undefined ? undefined : (parsed(text) as CacheRecord);
    },
    async set(key, record) {
      await storage.setItem(prefix + key, JSON.stringify(record));
      if (swept) return;
      swept = true;
      void store
        .sweep()
        .catch((error: unknown) =>
          log.debug("A key-value store could not sweep the records past their time", error),
        );
    },
    async delete(key) {
      await storage.removeItem(prefix + key);
    },
    async keys() {
      const listed = storage.getAllKeys ? await storage.getAllKeys() : byIndex(storage);
      return listed.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
    },
    async sweep() {
      let deleted = 0;
      for (const key of await store.keys()) {
        /* A key no cache wrote, under the prefix, is the application's. */
        if (keyOf(key) === undefined) continue;
        const text = await storage.getItem(prefix + key);
        if (text === null || text === undefined) continue;
        const kept = parsed(text);
        if (isCacheRecord(kept) && kept.expiresAt > Date.now()) continue;
        await storage.removeItem(prefix + key);
        deleted += 1;
      }
      return deleted;
    },
  };
  return store;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    /* No record: the cache deletes it as it reads it. */
    return text;
  }
}

/* The Web Storage API's keys, read whole before any is deleted, which would shift the rest. */
function byIndex(storage: KeyValueStorage): string[] {
  const keys: string[] = [];
  for (let at = 0; at < (storage.length ?? 0); at += 1) {
    const key = storage.key?.(at);
    if (typeof key === "string") keys.push(key);
  }
  return keys;
}

function isKeyValueStorage(value: unknown): value is KeyValueStorage {
  if (typeof value !== "object" || value === null) return false;
  const { getItem, setItem, removeItem, getAllKeys, length, key } = value as KeyValueStorage;
  const lists =
    typeof getAllKeys === "function" || (typeof length === "number" && typeof key === "function");
  return [getItem, setItem, removeItem].every((method) => typeof method === "function") && lists;
}
