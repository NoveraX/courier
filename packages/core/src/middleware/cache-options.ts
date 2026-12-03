import { ConfigurationError } from "../errors/configuration-error";
import type { CacheOptions, CacheScope } from "./cache";
import { type CacheStore, isCacheStore, memoryCacheStore } from "./cache-store";

/** A cache's options, checked, with what it takes where none was given. */
export interface CacheSettings {
  readonly scope: CacheScope;
  readonly ttl: number;
  readonly storage: CacheStore;
}

const DEFAULT_TTL_MS = 60_000;

const NEEDS_SCOPE = `A cache needs a scope: "public", "session" or a function naming the caller`;

/* A number of milliseconds a record keeps: an endless one would be written as null, then lost. */
const isLifetime = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/* What each option may be. */
const CHECKS: Readonly<Record<keyof CacheOptions, (value: unknown) => boolean>> = {
  scope: (value) => value === "public" || value === "session" || typeof value === "function",
  ttl: isLifetime,
  storage: isCacheStore,
};

/**
 * Refuse a cache that cannot work as written as it is made, where
 * `cacheMiddleware` is called: no scope, an option it does not have, a
 * lifetime that is no finite number of milliseconds, or a store without
 * the methods a store has.
 *
 * @param options - The cache's options
 * @returns Them, checked, with the defaults where none was given
 * @throws {ConfigurationError} `CACHE_OPTIONS_INVALID`, naming what is wrong
 * @example
 * ```ts
 * const { scope, ttl, storage } = cacheSettingsOf({ scope: "public" });
 * ```
 */
export function cacheSettingsOf(options: CacheOptions): CacheSettings {
  if (typeof options !== "object" || options === null) throw invalid(NEEDS_SCOPE);
  const entries: [string, unknown][] = Object.entries(options);
  for (const [key, value] of entries) {
    if (value === undefined) continue;
    /* Its own keys alone: a "toString" in the options is no option, whatever an object inherits. */
    const check = Object.hasOwn(CHECKS, key) ? CHECKS[key as keyof CacheOptions] : undefined;
    if (check?.(value)) continue;
    throw invalid(refusal(key, value, check !== undefined));
  }
  if (options.scope === undefined) throw invalid(NEEDS_SCOPE);
  return {
    scope: options.scope,
    ttl: options.ttl ?? DEFAULT_TTL_MS,
    storage: options.storage ?? memoryCacheStore(),
  };
}

function refusal(key: string, value: unknown, known: boolean): string {
  if (key === "storage") {
    return "A cache's storage needs get, set, delete and keys, each of which may return a promise";
  }
  if (known) return `A cache's ${key} cannot be ${String(value)}`;
  return key === "maxEntries"
    ? "maxEntries bounds a store in memory: give the cache storage: memoryCacheStore({ maxEntries })"
    : `A cache has no option "${key}"`;
}

function invalid(message: string): ConfigurationError {
  return new ConfigurationError("CACHE_OPTIONS_INVALID", message);
}
