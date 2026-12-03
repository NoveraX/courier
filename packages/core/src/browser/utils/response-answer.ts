import type { Context } from "../../http-client/types";
import type { InternalResponse } from "../../utils/execute-response";

/**
 * Whether a call is answered with a web `Response`, as a page's bundle has
 * it: never. A page answers no call with one — the proxy's answers come
 * from its server, and a server's caller asks for one by a `res` only a
 * server's call holds — so a page's call resolves with its data, and
 * fails with its failure as it happened, whatever its context holds.
 *
 * @param _context - The call's context
 * @returns `false`
 * @example
 * ```ts
 * answersWithResponse({ res: new Response() }); // → false, on a page
 * ```
 */
export function answersWithResponse(_context: Context | undefined): boolean {
  return false;
}

/**
 * The `Response` a call is answered with, as a page's bundle has it: none,
 * as a page answers no call with one.
 *
 * @param _context - The call's context
 * @param _answer - The answer the call built
 * @returns `undefined`
 * @example
 * ```ts
 * const sent = responseAnswer(context, answer);
 * if (sent) return sent;
 * ```
 */
export function responseAnswer(
  _context: Context | undefined,
  _answer: InternalResponse,
): Response | undefined {
  return undefined;
}
