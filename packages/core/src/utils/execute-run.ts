import type { SchemaMetadata } from "../define/endpoint-schema";
import { HTTPError } from "../errors";
import type { Context } from "../http-client/types";
import { composeMiddleware } from "../middleware/index";
import type { Middleware, MiddlewareContext } from "../middleware/types";
import type { CallSession } from "../session/call-session";
import { keepAnswerCookies } from "./answer-cookies";
import { anySignal } from "./any-signal";
import { applyCacheHeaders } from "./cache-headers";
import { answerOrStandIn, lendAnswers } from "./call-answers";
import { handleExecuteError } from "./execute-error";
import { executeInner, type InnerExecuteDeps } from "./execute-inner";
import { buildResponse } from "./execute-response";
import type { StudioContext, TimingState } from "./execute-studio";
import { validateVariables } from "./execute-validation";
import { ownField } from "./own-field";
import { readAnswer } from "./read-answer";

/** A call ready to run: its endpoint, its middleware and how to answer it. */
export interface PreparedCall {
  /** What the endpoint runs with, less what the middleware may still change. */
  inner: Omit<InnerExecuteDeps, "middlewareHeaders" | "variables" | "answers">;
  middlewareCtx: MiddlewareContext;
  middlewares: Middleware[];
  schema: SchemaMetadata | undefined;
  studio: StudioContext;
  timing: TimingState;
  context: Context | undefined;
  /** What the user's session and `forward` gave the call, when they gave it anything */
  session?: CallSession | undefined;
  /** The cookies the answer that handed out the call's token set, for a `Response` of its own */
  primed?: readonly string[] | undefined;
  answer: { rawData: boolean; stream: boolean; namedHeaders: string[] | undefined };
}

/**
 * Run a call: validate its variables, pass it through its middleware to the
 * endpoint, and build its answer, or the answer its failure gets.
 *
 * Middleware runs around the endpoint, so the headers and variables it
 * leaves on the context are the ones the endpoint is called with.
 *
 * @param call - The call, prepared by `executeRequest`
 * @returns The answer: a `Response` for the proxy, the data or the whole
 *   response for a direct caller
 *
 * @example
 * ```ts
 * return runCall({ inner, middlewareCtx, middlewares, schema, studio, timing, context, answer });
 * ```
 */
export async function runCall(call: PreparedCall): Promise<unknown> {
  const { middlewareCtx: ctx, middlewares, schema, studio, timing, context } = call;
  try {
    if (schema?.variables) {
      const result = await validateVariables(schema.variables, ctx.variables, studio);
      ctx.variables = result.validated;
      timing.tVarValidation = result.duration;
    }

    /* Lent to the middleware that keep answers: a cache reads one it kept as the endpoint reads
       what it fetched. */
    const answers = lendAnswers(ctx, {
      read: async (answer) => (await readAnswer(call.inner, answer)).response,
      standIns: [],
    });
    /* Sent with the signal the middleware leave: a retry policy's deadline narrows it for the
       attempts it wraps, and the call's own signal holds whatever they left. */
    const execute = async () => {
      const innerResult = await executeInner({
        ...call.inner,
        answers,
        baseOptions: withSignal(call.inner.baseOptions, ctx.signal),
        middlewareHeaders: ctx.headers,
        variables: ctx.variables,
      });
      timing.tRespValidation = innerResult.tRespValidation;
      return innerResult.response;
    };

    const mt0 = studio.hasStudio ? performance.now() : 0;
    /* An upstream's error answer reaches here thrown; one a middleware gave in the endpoint's
       place — a refusal, a maintenance 503 — fails the call the same way, so a direct caller's
       promise rejects as a proxy caller's does, and Studio shows the refusal as a failure. Once
       the whole chain has failed, its retries among it, a cache's older answer may stand in. */
    const result = await answerOrStandIn(
      middlewares.length ? composeMiddleware(middlewares)(ctx, execute) : execute(),
      answers,
      ctx.signal,
    );
    const tMiddlewareTotal = studio.hasStudio && middlewares.length ? performance.now() - mt0 : 0;

    if (studio.hasStudio) {
      studio.report?.requestEnd(studio, result, ctx.headers, timing, tMiddlewareTotal, context);
    }

    const relayed = [
      ...(call.primed ?? []),
      ...(await keepAnswerCookies(call.session, result.headers)),
    ];
    const response = withCookies(
      buildResponse(context, {
        headers: result.headers,
        status: result.status,
        data: result.data,
        ...call.answer,
      }),
      relayed,
    );

    if (context?.proxyMethod && response instanceof Response && studio.hasStudio) {
      studio.report?.timingHeaders(response, studio.requestId, timing.t0);
    }
    if (context?.proxyMethod === "GET" && schema?.cache && response instanceof Response) {
      applyCacheHeaders(response, schema, ctx.headers, ctx.request);
    }

    return response;
  } catch (error) {
    /* An error answer sets cookies as a success does: a sign-in refused
       clears the session it names, and a renewal can ride on a 401. */
    const upstream = error instanceof HTTPError ? error.headers : undefined;
    const relayed = [...(call.primed ?? []), ...(await keepAnswerCookies(call.session, upstream))];
    return withCookies(
      handleExecuteError(error, {
        requestId: studio.requestId,
        dt: studio.dt,
        report: studio.report,
        context,
        rawData: call.answer.rawData,
        namedHeaders: call.answer.namedHeaders,
        timing,
        middlewareCount: middlewares.length,
        signal: ownField(call.inner.baseOptions, "signal") ?? undefined,
        variables: ctx.variables,
      }),
      relayed,
    );
  }
}

function withSignal<TOptions extends { signal?: AbortSignal | null | undefined }>(
  options: TOptions,
  signal: AbortSignal | undefined,
): TOptions {
  const own = ownField(options, "signal") ?? undefined;
  if (signal === undefined || signal === own) return options;
  return { ...options, signal: own ? anySignal([own, signal]) : signal };
}

function withCookies(answer: unknown, cookies: readonly string[]): unknown {
  if (answer instanceof Response)
    for (const cookie of cookies) answer.headers.append("set-cookie", cookie);
  return answer;
}
