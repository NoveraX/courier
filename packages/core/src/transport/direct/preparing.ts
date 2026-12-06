import type { StreamPrepare } from "../types";

type Factory<TOpened> = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
) => TOpened;

/**
 * A factory that opens what its prepare lets through, with the options the
 * prepare gives, the prepare run as the call opens.
 *
 * @param create - Opens a stream or channel with the options it is given
 * @param prepare - Refuses a call, or gives the options it opens with
 * @returns The factory
 * @example
 * ```ts
 * const sse = preparing(createDirectSSEFactory(api), directStreamPrepares(api, undefined).stream);
 * ```
 */
export function preparing<TOpened>(
  create: Factory<TOpened>,
  prepare: StreamPrepare,
): Factory<TOpened> {
  return (group, method, variables, options) =>
    create(group, method, variables, prepare(group, method, variables, options));
}
