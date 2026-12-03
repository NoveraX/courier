import { studioHooksHere } from "../capabilities/studio-hooks";
import { HTTPError } from "../errors";
import type { Context } from "../http-client/types";
import { ownFields } from "./own";
import { responseAnswer } from "./response-answer";

export type InternalResponse = {
  status: number;
  headers: Headers;
  rawData: boolean;
  stream?: boolean;
  data?: unknown;
  throw?: unknown;
  /** Header names the endpoint and its source carry across the proxy. */
  namedHeaders?: readonly string[] | undefined;
};

/**
 * The answer a call gives its caller: the `Response` a server answers
 * with where the call's context asks for one — the proxy's, a server
 * caller's — and otherwise the data, or with `.raw` the response around
 * it, a streamed answer's being its body unread. A failure's answer is
 * thrown, unless it goes back as a `Response`.
 *
 * @param context - The call's context
 * @param answer - The answer the call built
 * @returns What the caller is answered with
 * @throws The answer's failure, where it is not answered with a `Response`
 * @example
 * ```ts
 * return buildResponse(context, { status: 200, headers, data, rawData: false });
 * ```
 */
export const buildResponse = (context: Context | undefined, answer: InternalResponse): unknown => {
  /* The answer as the call built it: its own fields alone. */
  const response = ownFields(answer);
  /* Only a server answers with a Response: a page's bundle builds none. */
  const sent = responseAnswer(context, response);
  if (sent) return sent;

  if (response.throw) {
    throw response.throw;
  }

  /* The allowlist keeps what an upstream sends away from a browser on the
     other side of the proxy. A direct caller is not on the other side — it
     made the request — and filtering its `.raw` took away the pagination
     headers, the content type and the cookies it was reading. A streamed
     answer is its body unread, or with `.raw` the response around it — the
     same two shapes the proxy client resolves to. */
  /* A success may carry `undefined` — a response parser or an
     after-middleware can produce it — and is a success all the same, not an
     "Unknown error". */
  return response.rawData
    ? { status: response.status, headers: response.headers, data: response.data }
    : response.data;
};

/**
 * Answer a call refused before it runs — a name that resolves to nothing,
 * options a proxy client may not set, an endpoint no mark opens to a page.
 *
 * A call Studio was told of — by the proxy on arrival, or by the call
 * itself as it started — is ended here with `request:error`, or it would
 * show as pending for good.
 *
 * @param context - The call's context
 * @param status - The refusal's status
 * @param message - Why the call was refused
 * @param requestId - The id the call told Studio it started under; the proxy's, when it announced the call, otherwise
 * @returns The refusal: a Response for a proxied call; thrown otherwise
 *
 * @example
 * ```ts
 * return buildErrorResponse(context, 400, "[api][users][nope]: method not found");
 * ```
 */
export const buildErrorResponse = (
  context: Context | undefined,
  status: number,
  message: string,
  requestId?: string,
): unknown => {
  const announced = requestId ?? context?.studioRequestId;
  if (announced !== undefined) {
    studioHooksHere().onRequestError?.({
      id: announced,
      error: { type: "http", status, message },
      timestamp: Date.now(),
    });
  }
  const result = {
    status,
    headers: new Headers(),
    data: { success: false, message },
  };

  return buildResponse(context, {
    ...result,
    throw: new HTTPError(result),
    rawData: false,
  });
};
