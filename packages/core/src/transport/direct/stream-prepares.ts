import type { AnyDefinedApi } from "../../define";
import { assertTransportOptions } from "../../http-client/assert-transport-options";
import type { RequestContext } from "../../http-client/types";
import { serversCallInit } from "../../utils/server-call-marks";
import type { StreamPrepare } from "../types";
import { assertDirectlyReachable } from "./assert-reachable";
import { channelAddress } from "./channel-address";
import { streamRequest } from "./stream-request";
import { startStreamSession, withStreamCall } from "./stream-session";

type Refusal = (group: string, method: string, variables: unknown, options: unknown) => void;

/**
 * What a direct client's stream or channel is refused for, or opened with:
 * an endpoint this process serves, variables its path cannot be filled from,
 * or a transport of its own that cannot send, refuse it, and the user's
 * session is found for the call.
 *
 * @param source - The API the client calls
 * @param context - The caller's context, which names the request whose session the call carries
 * @returns The prepare of a stream, and that of a channel
 * @example
 * ```ts
 * const { stream } = directStreamPrepares(api, undefined);
 * const options = stream("chat", "feed", { room: "lobby" }, {});
 * ```
 */
export function directStreamPrepares(
  source: AnyDefinedApi,
  context: RequestContext | undefined,
): { readonly stream: StreamPrepare; readonly channel: StreamPrepare } {
  const streamRefused: Refusal = (group, method, variables, options) => {
    assertDirectlyReachable(source, group, method);
    streamRequest(source, options, group, method, variables);
  };
  const channelRefused: Refusal = (group, method, variables, options) => {
    assertDirectlyReachable(source, group, method);
    channelAddress(source, options, group, method, variables);
  };
  /* The source's options read once as the call is made: refused by them first, then the user's
     session found for them. */
  const opening =
    (check: Refusal): StreamPrepare =>
    (group, method, variables, options) => {
      const read = source.options;
      check(group, method, variables, read);
      assertTransportOptions(options, "call");
      return withStreamCall(
        options,
        read,
        startStreamSession(source, read, group, method, context),
        serversCallInit(context),
      );
    };
  return { stream: opening(streamRefused), channel: opening(channelRefused) };
}
