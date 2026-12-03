/**
 * A call the cache answered reaches Studio marked stale when the answer
 * stood in for one the API failed to give, and fresh when not; a record the
 * cache deleted reaches it with the reason.
 */
import { studioHooks } from "@noverax/courier/internal-studio";
import { afterEach, describe, expect, it } from "vitest";

import { EventBus } from "../src/event-bus";
import type { AnyStudioEvent } from "../src/events";
import { wireCacheHooks } from "../src/runtime/hooks/http-cache";

afterEach(() => {
  studioHooks.onCacheHit = undefined;
  studioHooks.onCacheInvalidate = undefined;
});

function collect(): AnyStudioEvent[] {
  const bus = new EventBus();
  const events: AnyStudioEvent[] = [];
  bus.on((event) => {
    events.push(event);
  });
  wireCacheHooks(bus, "app");
  return events;
}

describe("a cache hit, as the runtime reports it", () => {
  it("is marked stale when it stood in for a failure, and fresh when not", () => {
    const events = collect();

    studioHooks.onCacheHit?.({
      requestId: "req_1",
      key: "k",
      age: 1_000,
      stale: false,
      timestamp: 1,
    });
    studioHooks.onCacheHit?.({
      requestId: "req_2",
      key: "k",
      age: 90_000,
      stale: true,
      timestamp: 2,
    });

    expect(events).toMatchObject([
      { type: "cache:hit", requestId: "req_1", age: 1_000, stale: false },
      { type: "cache:hit", requestId: "req_2", age: 90_000, stale: true },
    ]);
  });
});

describe("a record the cache deleted", () => {
  it.each(["unreadable", "gone", "outdated", "cleared"] as const)("names why: %s", (reason) => {
    const events = collect();

    studioHooks.onCacheInvalidate?.({ key: "k", reason, timestamp: 3 });

    expect(events).toMatchObject([{ type: "cache:invalidate", key: "k", reason }]);
  });
});
