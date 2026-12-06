import type { AnyDefinedApi } from "../../define/types";
import type { RequestContext } from "../../http-client/types";
import type { SSEFactory } from "../types";
import { preparing } from "./preparing";
import { createDirectSSEFactory, type DirectSSEDefaults } from "./sse";
import { directStreamPrepares } from "./stream-prepares";

/**
 * A direct SSE factory that refuses or prepares each stream as it opens it:
 * an endpoint this process serves, variables its path cannot be filled
 * from, a transport of its own that cannot send, and the user's session.
 * What a page loads with its first stream, whose caller holds none of it.
 *
 * @param source - The API the client calls
 * @param defaults - The headers every stream sends
 * @param context - The caller's context, which names the request whose session a stream carries
 * @returns The factory
 * @example
 * ```ts
 * const sse = await import("./prepared-sse").then((m) => m.createPreparedDirectSSEFactory(api, {}, undefined));
 * ```
 */
export function createPreparedDirectSSEFactory(
  source: AnyDefinedApi,
  defaults: DirectSSEDefaults,
  context: RequestContext | undefined,
): SSEFactory {
  return preparing(
    createDirectSSEFactory(source, defaults),
    directStreamPrepares(source, context).stream,
  );
}
