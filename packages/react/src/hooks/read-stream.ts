import { isError } from "@noverax/courier/internal-client";
import type { SSEEvent, Subscription } from "@noverax/courier/realtime";

import type { LiveTell } from "./live-types";

/**
 * Read a stream by iterating it, each event handed to `receive` while the
 * hook holds it, and what it ended with reported as it came: a listener
 * hears the failure as a `RealtimeError`, and one that is not — the
 * `ConfigurationError` of a fetch that cannot stream — would lose its code.
 * Its loop ends with each of its lives.
 *
 * @param stream - The stream, as it opens
 * @param tell - What the hook reads it with
 * @param receive - Called with every event, in order
 * @returns Reads it again: once its server ended it and it opened anew
 * @example
 * ```ts
 * const again = readStream(sub, tell, (event) => tell.options()?.onData?.(event));
 * ```
 */
export function readStream<TData, TState, TOptions>(
  stream: Subscription<unknown>,
  tell: LiveTell<TState, Error, TOptions>,
  receive: (event: SSEEvent<TData>) => void,
): () => void {
  /* What a loop over a life before the last says is no longer the stream's. */
  let life = 0;
  const read = (): void => {
    const mine = ++life;
    void (async () => {
      try {
        for await (const event of stream) {
          if (mine === life && tell.holds()) receive(event as SSEEvent<TData>);
        }
      } catch (error) {
        if (mine === life) tell.fail(toError(error));
      }
    })();
  };
  read();
  return read;
}

/**
 * Whatever was thrown, as an `Error`.
 *
 * @param error - A thrown value
 * @returns The value if it is an `Error`, else an `Error` carrying its text
 * @example
 * toError("boom").message; // "boom"
 */
export function toError(error: unknown): Error {
  return isError(error) ? error : new Error(String(error));
}
