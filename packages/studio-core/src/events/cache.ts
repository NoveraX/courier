import type { StudioEvent } from "./types";

// ── Cache Events ──────────────────────────────────────────────────────────────

/** A call answered from the cache, `age` milliseconds after the API gave the answer. */
export interface CacheHitEvent extends StudioEvent {
  type: "cache:hit";
  requestId: string;
  key: string;
  age: number;
  /** Whether the answer stood in for one the API failed to give, as `staleIfError` lets it. */
  stale: boolean;
}

export interface CacheMissEvent extends StudioEvent {
  type: "cache:miss";
  requestId: string;
  key: string;
}

export interface CacheStoreEvent extends StudioEvent {
  type: "cache:store";
  requestId: string;
  key: string;
  ttl: number;
}

/** A record the cache deleted before its time ran out. */
export interface CacheInvalidateEvent extends StudioEvent {
  type: "cache:invalidate";
  key: string;
  /** Why: `"unreadable"`, `"gone"` — a 404 or a 410 — `"outdated"` or `"cleared"`. */
  reason: string;
}
