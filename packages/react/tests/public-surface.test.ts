/**
 * What each entry offers. The package entry: the callers, whose groups hold
 * their query and mutation hooks, and no realtime hook, so a page that opens
 * no stream carries none of their code. `@noverax/courier-react/realtime`:
 * the hooks that take a group of a caller — `useChannel(q.chat, "room")` —
 * and the one that follows a connection's status, not the untyped hooks they
 * run on, which take an internal factory first; exported beside them, the
 * two would describe the same options twice and drift.
 */
import { describe, expect, it } from "vitest";
import * as react from "../src/index";
import * as realtime from "../src/realtime";

const REALTIME_HOOKS = ["useChannel", "useComputedQuery", "useConnectionStatus", "useSubscription"];

describe("the package entry", () => {
  it("offers the callers", () => {
    const names = Object.keys(react);

    expect(names).toContain("createQueryCaller");
    expect(names).toContain("createProxyQueryCaller");
  });

  it("leaves the realtime hooks to their own entry", () => {
    const names = Object.keys(react);

    expect(REALTIME_HOOKS.filter((name) => names.includes(name))).toEqual([]);
  });
});

describe("the realtime entry", () => {
  it("offers the hooks that take a group of a caller, and the connection's status", () => {
    expect(Object.keys(realtime).sort()).toEqual(REALTIME_HOOKS);
  });
});
