/**
 * Whether a value is an error, whichever realm made it. Where a test runs
 * in a context of its own, as Jest runs each file, what Node throws itself
 * — fetch's `TypeError`, the `DOMException` an `AbortSignal` gives as its
 * reason — is no instance of that context's `Error`, nor of a
 * `DOMException` a polyfill set as the global one, as jest-expo sets one.
 * `Error.isError` tells an error of any realm where the engine has it.
 * Where it has not, as in Node 22, an error is told by its tag, which any
 * object can set on itself: it is taken for one with the name and the
 * message an error holds, which every reader of an error reads as text.
 *
 * @param value - Anything
 * @returns Whether it is an `Error` or a `DOMException`
 * @example
 * ```ts
 * isError(runInNewContext("new TypeError('of another realm')")); // → true
 * isError({ name: "TypeError", message: "no" }); // → false
 * ```
 */
export function isError(value: unknown): value is Error {
  if (value instanceof Error) return true;
  if (typeof Error.isError === "function") return Error.isError(value);
  const tag = Object.prototype.toString.call(value);
  return (
    (tag === "[object Error]" || tag === "[object DOMException]") &&
    typeof (value as Error).name === "string" &&
    typeof (value as Error).message === "string"
  );
}

/**
 * Whether a value is a `TypeError`, whichever realm made it: told by its
 * name, as an error of another realm is no instance of this one's class.
 *
 * @param value - Anything
 * @returns Whether it is an error named `TypeError`
 * @example
 * ```ts
 * isTypeError(new TypeError("fetch failed")); // → true
 * ```
 */
export function isTypeError(value: unknown): value is TypeError {
  return isError(value) && value.name === "TypeError";
}

/**
 * Whether a value is an `AggregateError`, whichever realm made it: told by
 * its name, as an error of another realm is no instance of this one's
 * class, and by the list of errors it holds, which every reader of one goes
 * through — any error can be named `AggregateError`.
 *
 * @param value - Anything
 * @returns Whether it is an error named `AggregateError` that holds its errors
 * @example
 * ```ts
 * isAggregateError(new AggregateError([new Error("::1")], "refused")); // → true
 * isAggregateError(Object.assign(new Error("x"), { name: "AggregateError" })); // → false
 * ```
 */
export function isAggregateError(value: unknown): value is AggregateError {
  return (
    isError(value) &&
    value.name === "AggregateError" &&
    Array.isArray((value as AggregateError).errors)
  );
}
