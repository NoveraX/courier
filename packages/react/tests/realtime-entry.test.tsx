/**
 * @vitest-environment jsdom
 */

/**
 * How the realtime hooks of `@noverax/courier-react/realtime` reach a group:
 * by the link its caller puts on it. Handed anything else — the caller
 * itself, or `undefined` for a group the caller does not hold — they refuse
 * at once, where the component renders, rather than open a stream no
 * endpoint is served under. A caller's groups share one way of opening
 * streams and channels, so its channels share their sockets and a hook is
 * handed the same functions on each render.
 */
import { isConfigurationError } from "@noverax/courier";
import { courier, defineApi, defineGroup } from "@noverax/courier/define";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createQueryCaller } from "../src/create-query-caller";
import { useChannel, useSubscription } from "../src/realtime";
import { streamsOf } from "../src/realtime/streams-of";

const { stream, channel } = courier();

const api = defineApi({
  name: "api",
  baseURL: "https://example.com",
  groups: {
    prices: defineGroup({
      prefix: "/prices",
      endpoints: { ticks: stream.get("ticks").response<number>() },
    }),
    chat: defineGroup({
      prefix: "/chat",
      endpoints: { room: channel.connect("room").send<string>().response<string>() },
    }),
  },
});

/* A hook as JavaScript calls it, past the types that refuse what is not a group. */
type Untyped = (group: unknown, method: string) => unknown;

/* The code of the configuration error a call throws, or what else it threw. */
function refusalOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return isConfigurationError(error) ? error.code : error;
  }
  return undefined;
}

describe("a realtime hook handed what is not a group of a caller", () => {
  const q = createQueryCaller(api);

  it.each([
    ["the caller itself", q],
    ["undefined", undefined],
    ["null", null],
    ["a plain object", {}],
  ])("refuses %s with GROUP_INVALID", (_, group) => {
    expect(refusalOf(() => streamsOf(group))).toBe("GROUP_INVALID");
  });

  it("refuses where the component renders", () => {
    /* React reports the error a render throws on the console too. */
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(refusalOf(() => renderHook(() => (useSubscription as Untyped)(q, "ticks")))).toBe(
        "GROUP_INVALID",
      );
      expect(refusalOf(() => renderHook(() => (useChannel as Untyped)(undefined, "room")))).toBe(
        "GROUP_INVALID",
      );
    } finally {
      logged.mockRestore();
    }
  });
});

describe("a caller's groups, as the realtime hooks open them", () => {
  it("name the group and share one way of opening streams and channels", () => {
    const q = createQueryCaller(api);
    const prices = streamsOf(q.prices);
    const chat = streamsOf(q.chat);

    expect([prices.group, chat.group]).toEqual(["prices", "chat"]);
    expect([chat.subscribe === prices.subscribe, chat.channel === prices.channel]).toEqual([
      true,
      true,
    ]);
  });

  it("keep another caller's apart", () => {
    const one = streamsOf(createQueryCaller(api).chat);
    const other = streamsOf(createQueryCaller(api).chat);

    expect([one.subscribe === other.subscribe, one.channel === other.channel]).toEqual([
      false,
      false,
    ]);
  });
});
