import type { ErrorHandlerCtx } from "../../utils/execute-error";

/**
 * The answer a server gives a call that failed, as a page's bundle has it:
 * none. A page answers no call with a `Response`, so its call fails with
 * its failure as it happened, before this is asked; should anything ask,
 * the call fails with its failure all the same.
 *
 * @param error - What the call failed with
 * @param _ctx - The call's report, context and answer options
 * @returns Nothing: it throws
 * @throws The failure, as it came
 * @example
 * ```ts
 * if (!failsAsItHappened(error, ctx.context, cancelled)) return failureAnswer(error, ctx);
 * ```
 */
export function failureAnswer(error: unknown, _ctx: ErrorHandlerCtx): never {
  throw error;
}
