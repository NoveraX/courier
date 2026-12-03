import { HTTPError, isRequestFailure } from "../errors";
import type { Context } from "../http-client/types";
import { ValidationError } from "../validation";
import { isCancellation } from "./abort";
import { cancellation } from "./cancellation";
import type { FailureReport } from "./execute-studio";
import { failureAnswer } from "./failure-answer";
import { answersWithResponse } from "./response-answer";

export type ErrorHandlerCtx = FailureReport & {
  rawData: boolean;
  /** Header names the endpoint and its source carry across the proxy. */
  namedHeaders?: readonly string[] | undefined;
  /** The call's variables: an upload being sent on as it arrives tells a slow client from a slow upstream. */
  variables?: unknown;
};

/**
 * Answer a call that failed. A direct caller's call fails with its failure
 * as it happened, Studio told of it; the proxy's, and a server caller's
 * that asked for a `Response`, are answered with the status a page reads,
 * which only a server's module builds.
 *
 * @param error - What the call failed with
 * @param ctx - The call's report, context and answer options
 * @returns The answer a server gives the failure
 * @throws The failure, a cancellation as an `AbortError`, where the call fails as it happened
 * @example
 * ```ts
 * return handleExecuteError(error, { requestId, dt, context, rawData: false });
 * ```
 */
export function handleExecuteError(error: unknown, ctx: ErrorHandlerCtx): unknown {
  const cancelled = isCancellation(error) || ctx.signal?.aborted === true;
  if (!failsAsItHappened(error, ctx.context, cancelled)) return failureAnswer(error, ctx);
  ctx.report?.requestError(error, ctx, error instanceof HTTPError ? error.status : undefined);
  /* What the schema refused is the call's own failure, its caller gone or not. */
  throw cancelled && !(error instanceof ValidationError) ? cancellation(ctx.signal, error) : error;
}

/* A direct caller gets its failure as it happened: a cancellation as an
   AbortError, the reason it gave its cause, a request that got no answer or ran out of time as such,
   with its cause, the upstream's own answer — a 2xx whose body would not
   parse keeps its 200 — or what its own middleware threw — not a 502 from
   a gateway that is not there, nor an HTTP 500 with no cause. A caller
   that asked for a Response is answered with one, unless it cancelled; an
   answer the schema refused is answered with one whenever it asked. */
function failsAsItHappened(
  error: unknown,
  context: Context | undefined,
  cancelled: boolean,
): boolean {
  const withResponse = answersWithResponse(context);
  if (error instanceof ValidationError) return !withResponse;
  const fromWire = context?.proxyMethod !== undefined;
  return !fromWire && (!withResponse || cancelled || isRequestFailure(error));
}
