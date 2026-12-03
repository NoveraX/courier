import { HTTPError } from "../errors/http-error";
import type { MiddlewareContext, MiddlewareResponse } from "../middleware/types";

/**
 * What a call lends the middleware that keep its answers, through its
 * context: how its endpoint reads an answer, and — once one of them asks,
 * before the endpoint is called — what the endpoint's answer was made into
 * as it came, before its schema read it. Courier's own, not exported.
 */
export interface CallAnswers {
  /**
   * Set by a middleware that keeps answers, before it calls the endpoint:
   * what the endpoint's answer is made into as it comes, before its schema
   * and its `.map()` stages read it — and may change what they read.
   */
  keep?: ((data: unknown) => unknown) | undefined;
  /** An answer as it came, read as the endpoint reads one: its schema, then each `.map()` stage. */
  read(answer: MiddlewareResponse): Promise<MiddlewareResponse>;
  /**
   * What the middleware that keep answers would stand in with, should the
   * call fail once its whole chain has: each is handed the failure, and
   * gives an older answer, or nothing for a failure none may stand in for.
   * Asked from the innermost out.
   */
  readonly standIns: StandIn[];
}

/** An older answer a middleware that keeps answers stands in with, for a failure it may stand in for. */
export type StandIn = (failure: unknown) => Promise<MiddlewareResponse | undefined>;

const lent = new WeakMap<MiddlewareContext, CallAnswers>();
const made = new WeakMap<MiddlewareResponse, unknown>();

/**
 * Lend a call's answers to the middleware it runs through.
 *
 * @param ctx - The call's context, which each of its middleware is handed
 * @param answers - What the call lends
 * @returns The answers lent
 * @example
 * ```ts
 * const answers = lendAnswers(ctx, { read: (answer) => readAnswer(endpoint, answer) });
 * ```
 */
export function lendAnswers(ctx: MiddlewareContext, answers: CallAnswers): CallAnswers {
  lent.set(ctx, answers);
  return answers;
}

/**
 * What a call lends its middleware.
 *
 * @param ctx - The call's context
 * @returns The answers, or `undefined` for a chain no call runs: one run by hand, as a test does
 * @example
 * ```ts
 * const answers = answersOf(ctx);
 * ```
 */
export function answersOf(ctx: MiddlewareContext): CallAnswers | undefined {
  return lent.get(ctx);
}

/**
 * Note what `keep` made of the endpoint's answer, by the answer it became.
 *
 * @param answer - The answer the endpoint gave, read
 * @param kept - What `keep` made of it as it came
 * @example
 * ```ts
 * noteKept(read.response, kept);
 * ```
 */
export function noteKept(answer: MiddlewareResponse, kept: unknown): void {
  made.set(answer, kept);
}

/**
 * What `keep` made of an answer as it came.
 *
 * @param answer - An answer a middleware got from further in
 * @returns What `keep` made of it, or `undefined` for an answer a middleware gave in the endpoint's place
 * @example
 * ```ts
 * const came = keptFor(response);
 * ```
 */
export function keptFor(answer: MiddlewareResponse): unknown {
  return made.get(answer);
}

/**
 * A call's answer once its whole chain has run, a success — an error answer
 * a middleware gave fails the call, as one the upstream gave does — or, when
 * the call failed, what a middleware that keeps answers stands in with,
 * asked from the innermost out. A stand-in that fails gives nothing, and a
 * call whose caller stopped waiting is given none.
 *
 * @param answering - The chain's answer, as it settles
 * @param answers - What the call lent its middleware
 * @param signal - Fires when the caller stops waiting
 * @returns The answer, or the one that stands in for it
 * @throws The call's failure, when nothing stands in for it
 * @example
 * ```ts
 * const result = await answerOrStandIn(composeMiddleware(chain)(ctx, execute), answers, ctx.signal);
 * ```
 */
export async function answerOrStandIn(
  answering: Promise<MiddlewareResponse>,
  answers: CallAnswers,
  signal: AbortSignal | undefined,
): Promise<MiddlewareResponse> {
  try {
    const answer = await answering;
    if (answer.status < 200 || answer.status > 299) throw new HTTPError(answer);
    return answer;
  } catch (failure) {
    if (signal?.aborted) throw failure;
    for (let at = answers.standIns.length - 1; at >= 0; at -= 1) {
      const standIn = await answers.standIns[at]?.(failure).catch(() => undefined);
      if (standIn) return standIn;
    }
    throw failure;
  }
}
