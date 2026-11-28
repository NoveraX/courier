/**
 * An error told by what it is, whichever realm made it: Node's fetch, its
 * AbortSignal and structuredClone make theirs of the main context's `Error`
 * where a test file runs in a context of its own, as Jest runs every one,
 * and a context made with `node:vm` makes its own. Where the engine has no
 * `Error.isError`, as Node 22, an error is told by its tag, with the name
 * and the message an error holds; a kind by its name, and an
 * AggregateError by the list of errors it holds too.
 */
import { type AddressInfo, createServer } from "node:net";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import { isAggregateError, isError, isTypeError } from "../../src/utils/is-error";

/* A port a server has just let go of: a connection there is refused. */
async function freedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function fetchFailure(): Promise<unknown> {
  return fetch(`http://127.0.0.1:${await freedPort()}`).then(
    () => {
      throw new Error("it did not fail");
    },
    (error: unknown) => error,
  );
}

/* Run as an engine without `Error.isError` runs it, as Node 22 does. */
function withoutIsError<T>(run: () => T): T {
  const own = Object.getOwnPropertyDescriptor(Error, "isError");
  Reflect.deleteProperty(Error, "isError");
  try {
    return run();
  } finally {
    if (own) Object.defineProperty(Error, "isError", own);
  }
}

const ERRORS: [string, () => unknown][] = [
  ["fetch's TypeError", () => fetchFailure()],
  ["the system's error under it", async () => Reflect.get(Object(await fetchFailure()), "cause")],
  ["an AbortSignal's DOMException", () => AbortSignal.abort().reason],
  [
    "structuredClone's DataCloneError",
    () => {
      try {
        return structuredClone(() => 1);
      } catch (error) {
        return error;
      }
    },
  ],
  [
    "an AggregateError of another context",
    () => runInNewContext("new AggregateError([new Error('a')], 'both')"),
  ],
];

describe("isError", () => {
  it.each(ERRORS)("tells %s for an error", async (_kind, made) => {
    expect(isError(await made())).toBe(true);
  });

  it.each(ERRORS)(
    "tells %s for an error by its tag, where the engine has no Error.isError",
    async (_kind, made) => {
      const error = await made();

      expect(withoutIsError(() => isError(error))).toBe(true);
    },
  );

  it("tells a record that only looks like one for none", () => {
    expect(isError({ name: "TypeError", message: "fetch failed" })).toBe(false);
  });

  it("tells a value that names itself an error by its tag, with no name or message, for none", () => {
    const named = [
      { [Symbol.toStringTag]: "Error" },
      { [Symbol.toStringTag]: "DOMException", name: "AbortError" },
      { [Symbol.toStringTag]: "Error", name: "TypeError", message: 404 },
    ];

    expect(withoutIsError(() => named.map((value) => isError(value)))).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe("isTypeError and isAggregateError", () => {
  it("tell a native error's kind by its name, whichever context made it", () => {
    const aggregate: unknown = runInNewContext("new AggregateError([new Error('a')], 'both')");
    const type: unknown = runInNewContext("new TypeError('t')");

    expect(isAggregateError(aggregate)).toBe(true);
    expect(isTypeError(type)).toBe(true);
    expect(isAggregateError(type)).toBe(false);
  });

  it("tell an AggregateError by the list of errors it holds too", () => {
    const named = Object.assign(new Error("both refused"), { name: "AggregateError" });

    expect(isAggregateError(named)).toBe(false);
  });
});
