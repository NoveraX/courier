import { ConfigurationError } from "../errors/configuration-error";
import { createLogger } from "../logger";
import type { CacheRecord } from "./cache-record";

const log = createLogger("Middleware");

/**
 * Where a cache keeps its records.
 *
 * Each method may answer at once or with a promise, so a store on disk —
 * AsyncStorage, expo-sqlite's kv-store, a Redis client — serves as it
 * stands, and so does a `Map`. A store bounds what it holds: each record
 * says when it may be deleted (`expiresAt`), and one in memory drops the
 * records read longest ago, as `memoryCacheStore` does. A store that fails
 * fails no call: the cache goes on as though it held nothing, and says so
 * in the log.
 *
 * @example
 * ```ts
 * const storage: CacheStore = new Map<string, CacheRecord>();
 * ```
 */
export interface CacheStore {
  /** The record kept under a key, or `undefined`. */
  get(key: string): CacheRecord | undefined | PromiseLike<CacheRecord | undefined>;
  /** Keep a record under a key, in place of the one kept there. */
  set(key: string, record: CacheRecord): unknown;
  /** Delete the record kept under a key, if there is one. */
  delete(key: string): unknown;
  /** Every key a record is kept under. */
  keys(): Iterable<string> | AsyncIterable<string> | PromiseLike<Iterable<string>>;
}

/** How a store in memory is bounded. */
export interface MemoryCacheStoreOptions {
  /** How many records it holds before it drops the one read longest ago (default: 1000) */
  maxEntries?: number | undefined;
}

/** A store in memory: it answers at once, and says how many records it holds. */
export interface MemoryCacheStore extends CacheStore {
  get(key: string): CacheRecord | undefined;
  set(key: string, record: CacheRecord): void;
  delete(key: string): boolean;
  keys(): IterableIterator<string>;
  /** How many records it holds. */
  readonly size: number;
}

const DEFAULT_MAX_ENTRIES = 1000;

/**
 * A store in memory, of the process or the page: what a cache keeps when it
 * is given no store. Once it holds `maxEntries`, each record it keeps drops
 * the one read longest ago, so a key a client shapes cannot grow it for
 * ever; a record past its `expiresAt` is dropped as it is read.
 *
 * @param options - How many records it holds
 * @returns The store
 * @throws {ConfigurationError} `CACHE_OPTIONS_INVALID`, for a bound that is no whole number from 1
 * @example
 * ```ts
 * cacheMiddleware({ scope: "public", storage: memoryCacheStore({ maxEntries: 200 }) });
 * ```
 */
export function memoryCacheStore(options: MemoryCacheStoreOptions = {}): MemoryCacheStore {
  const { maxEntries = DEFAULT_MAX_ENTRIES } = options;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new ConfigurationError(
      "CACHE_OPTIONS_INVALID",
      `A store's maxEntries cannot be ${String(maxEntries)}: it is a whole number from 1`,
    );
  }
  const records = new Map<string, CacheRecord>();
  return {
    get(key) {
      const record = records.get(key);
      if (record === undefined) return undefined;
      /* Read, it goes last: the first is the one read longest ago. */
      records.delete(key);
      if (record.expiresAt <= Date.now()) return undefined;
      records.set(key, record);
      return record;
    },
    set(key, record) {
      records.delete(key);
      records.set(key, record);
      for (const oldest of records.keys()) {
        if (records.size <= maxEntries) break;
        records.delete(oldest);
      }
    },
    delete: (key) => records.delete(key),
    keys: () => records.keys(),
    get size() {
      return records.size;
    },
  };
}

/**
 * Whether a value has the methods a store needs.
 *
 * @param value - The store
 * @returns Whether it has `get`, `set`, `delete` and `keys`
 * @example
 * ```ts
 * isCacheStore(new Map()); // → true
 * ```
 */
export function isCacheStore(value: unknown): value is CacheStore {
  if (typeof value !== "object" || value === null) return false;
  const { get, set, delete: drop, keys } = value as Partial<CacheStore>;
  return [get, set, drop, keys].every((method) => typeof method === "function");
}

/**
 * What a store keeps under a key, or `undefined` once it failed to say.
 *
 * @param storage - The store
 * @param key - The key
 * @returns What it keeps there, unchecked
 * @example
 * ```ts
 * const kept = await readFrom(storage, key);
 * ```
 */
export async function readFrom(storage: CacheStore, key: string): Promise<unknown> {
  try {
    return await storage.get(key);
  } catch (error) {
    failed(storage, "read a record", error);
    return undefined;
  }
}

/**
 * Keep a record, waited for so the next call finds it; a store that fails
 * keeps nothing, and fails no call.
 *
 * @param storage - The store
 * @param key - The key
 * @param record - The record
 * @returns Whether the store kept it
 * @example
 * ```ts
 * if (await writeTo(storage, key, record)) dt.onCacheStore?.(stored);
 * ```
 */
export async function writeTo(
  storage: CacheStore,
  key: string,
  record: CacheRecord,
): Promise<boolean> {
  try {
    await storage.set(key, record);
    return true;
  } catch (error) {
    failed(storage, "write a record", error);
    return false;
  }
}

/**
 * Delete what a store keeps under a key; a store that fails keeps it, and
 * fails no call.
 *
 * @param storage - The store
 * @param key - The key
 * @returns Nothing
 * @example
 * ```ts
 * await deleteFrom(storage, key);
 * ```
 */
export async function deleteFrom(storage: CacheStore, key: string): Promise<void> {
  try {
    await storage.delete(key);
  } catch (error) {
    failed(storage, "delete a record", error);
  }
}

/* Each store's failures said so far, by what it failed to do: said once, then left to debug. */
const told = new WeakMap<CacheStore, Set<string>>();

function failed(storage: CacheStore, doing: string, error: unknown): void {
  const said = told.get(storage) ?? new Set<string>();
  told.set(storage, said);
  const message = `A cache's store could not ${doing}; the call went on without it`;
  if (said.has(doing)) {
    log.debug(message, error);
    return;
  }
  said.add(doing);
  log.warn(message, error);
}
