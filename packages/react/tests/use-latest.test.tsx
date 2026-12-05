/**
 * @vitest-environment jsdom
 */

/**
 * What a hook's own callbacks read is what the component last committed:
 * kept up to date as each render commits, never written as it renders.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useLatest } from "../src/hooks/use-latest";

describe("the latest value", () => {
  it("is the one the last committed render had", () => {
    const { result, rerender } = renderHook(({ value }) => useLatest(value), {
      initialProps: { value: "first" },
    });

    rerender({ value: "second" });

    expect(result.current.current).toBe("second");
  });

  it("is held in the same ref on every render", () => {
    const { result, rerender } = renderHook(({ value }) => useLatest(value), {
      initialProps: { value: 1 },
    });
    const before = result.current;

    rerender({ value: 2 });

    expect(result.current).toBe(before);
  });
});
