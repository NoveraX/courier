import type { Context } from "../http-client/types";
import { answerInit } from "./answer-init";
import type { InternalResponse } from "./execute-response";
import { isReadableStream } from "./is-readable-stream";
import { filterResponseHeaders } from "./merge-headers";
import { setCookiesOf } from "./set-cookies";
import { toWireAnswer } from "./wire-answer";

/**
 * What every streamed proxy answer carries, whatever the upstream sent.
 *
 * A streamed body keeps the upstream's content type and is served from the
 * application's origin, so a proxy URL opened as a page rendered it there: an
 * HTML or SVG answer ran its script as the application, with the user's
 * cookies. The sandbox gives such a page an opaque origin and no scripts,
 * `default-src 'none'` lets it load nothing, and `nosniff` keeps a browser
 * from deciding that a body the upstream called text is HTML. A caller that
 * reads the stream through `fetch` sees no difference.
 */
const STREAMED_ANSWER_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "X-Content-Type-Options": "nosniff",
};

/**
 * Whether a call is answered with a web `Response`: the proxy's, which it
 * sends a page, or a server caller's that asked for one by the `res` of the
 * call's context. Only a server answers so; a page's bundle takes a
 * stand-in under which no call is.
 *
 * @param context - The call's context
 * @returns Whether the call's answer, and its failure's, is a `Response`
 * @example
 * ```ts
 * answersWithResponse({ res: new Response() }); // → true
 * ```
 */
export function answersWithResponse(context: Context | undefined): boolean {
  return context?.res instanceof Response;
}

/**
 * The `Response` a call is answered with, where it is answered with one:
 * the upstream's headers the endpoint and its source name, the cookies it
 * set where they name `set-cookie`, and the body — as it came for a
 * streamed answer, in the proxy's wire format otherwise.
 *
 * @param context - The call's context
 * @param answer - The answer the call built
 * @returns The `Response`; nothing for a call not answered with one, or a streamed answer whose body is no stream
 * @example
 * ```ts
 * const sent = responseAnswer(context, answer);
 * if (sent) return sent;
 * ```
 */
export function responseAnswer(
  context: Context | undefined,
  answer: InternalResponse,
): Response | undefined {
  if (!answersWithResponse(context)) return undefined;
  if (answer.stream) {
    if (!isReadableStream(answer.data)) return undefined;
    /* The upstream's own headers went straight to the browser here, so a
       streamed answer disclosed whatever the upstream attached to it. The
       body passes through unchanged, so its content type travels with it. */
    const headers = filterResponseHeaders(answer.headers, {
      streamed: true,
      named: answer.namedHeaders,
    });
    for (const [name, value] of Object.entries(STREAMED_ANSWER_HEADERS)) headers.set(name, value);
    return withUpstreamCookies(
      new Response(
        answer.data,
        answerInit(answer.status, withUpstreamLength(headers, answer.headers)),
      ),
      answer.headers,
      answer.namedHeaders,
    );
  }
  const sent = toWireAnswer(
    answer.status,
    filterResponseHeaders(answer.headers, { named: answer.namedHeaders }),
    answer.data,
    answer.rawData,
  );
  return withUpstreamCookies(sent, answer.headers, answer.namedHeaders);
}

/**
 * Pass on the cookies the upstream set, where the endpoint names `set-cookie`.
 *
 * Passed on for every endpoint, an upstream a source points at — a third
 * party's included — could set cookies on the application's own origin. The
 * header allowlist leaves `set-cookie` out, so that each cookie stays a
 * value of its own, and every answer appends them here; a streamed answer
 * once did not, and lost every cookie a sign-in set.
 */
function withUpstreamCookies(
  target: Response,
  upstream: Headers | undefined,
  named: readonly string[] | undefined,
): Response {
  if (!named?.some((name) => name.toLowerCase() === "set-cookie")) return target;
  for (const cookie of setCookiesOf(upstream)) target.headers.append("set-cookie", cookie);
  return target;
}

/**
 * Pass on the length of a body that goes through unchanged.
 *
 * Fetch has already decompressed an encoded body, so its declared length
 * counts bytes the browser never receives and is left out.
 */
function withUpstreamLength(target: Headers, upstream: Headers): Headers {
  const length = upstream.get("content-length");
  if (length !== null && !upstream.has("content-encoding")) target.set("content-length", length);
  return target;
}
