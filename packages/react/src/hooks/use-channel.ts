import {
  ConnectionError,
  createLogger,
  isConfigurationError,
  RealtimeError,
} from "@noverax/courier/client";
import type { WSChannel } from "@noverax/courier/realtime";
/* A namespace import, not named hooks: the package entry is reachable from
   Server Components, and Next.js refuses to build a server module that names
   a client-only hook such as useState among its imports. */
import * as React from "react";

import type { ChannelError, ChannelResult, CourierChannelOptions } from "../types-realtime";
import type { LiveState, LiveTell } from "./live-types";
import { useLive } from "./use-live";

const log = createLogger("React");

/** Messages kept while the channel is on its way: as many as its socket's queue keeps. */
const MAX_PENDING = 100;

/** A group hook's options, as `useChannel` takes them untyped. */
export type UseChannelOptions<TReceive> = CourierChannelOptions<TReceive, unknown>;

/** Opens a group's channel, as its caller's WS channel factory does */
export type ChannelFn = (
  group: string,
  method: string,
  variables: unknown,
  options: Record<string, unknown>,
) => WSChannel<unknown, unknown>;

/** What one channel has delivered. */
interface ChannelState<TReceive> extends LiveState<ChannelError> {
  readonly lastMessage: TReceive | undefined;
}

/**
 * Subscribe to a bidirectional WebSocket channel with automatic lifecycle management.
 *
 * A change of method or variables joins another channel, and `lastMessage`,
 * `error` and the status — `connecting` — start over with it in the same
 * render. Messages sent before the channel exists — from a mount effect, say —
 * wait for it and go out once it does, 100 at most; one past them, or sent
 * while no channel is on its way, is dropped with a warning, and `send`
 * answers `false`. `reconnect` joins the channel again at once — or anew,
 * once its server ended it — and clears `error`. A channel that cannot be
 * made at all — a path parameter left empty — reports why as `error` and
 * reads `disconnected`.
 *
 * @param channel - Factory that creates a WSChannel (injected by createGroupHooks)
 * @param group - API group name
 * @param method - Endpoint method name
 * @param options - Channel configuration
 * @returns Reactive channel state with send capability
 * @example
 * const { send, lastMessage } = useChannel(channelFn, "chat", "room", { variables: { room: "a" } });
 */
export function useChannel<TSend, TReceive>(
  channel: ChannelFn,
  group: string,
  method: string,
  options?: UseChannelOptions<TReceive>,
): ChannelResult<TSend, TReceive> {
  const { state, status, held, waiting, close, reconnect } = useLive(
    channel,
    group,
    method,
    options,
    emptyChannel<TReceive>,
    readChannel<TReceive>,
    openFailure,
  );

  const send = React.useCallback(
    (data: TSend): boolean => {
      if (held.current) return held.current.send(data);
      const pending = waiting.current;
      if (pending && pending.length < MAX_PENDING) {
        pending.push(data);
        return true;
      }
      log.warn(`useChannel("${group}.${method}") is not open; the message was dropped`);
      return false;
    },
    [group, method, held, waiting],
  );

  return { lastMessage: state.lastMessage, status, error: state.error, send, close, reconnect };
}

function emptyChannel<TReceive>(base: LiveState<ChannelError>): ChannelState<TReceive> {
  return { ...base, lastMessage: undefined };
}

/* Its messages and errors, heard as it speaks, its listeners kept on it as it
   opens anew; what was sent before it opened goes out once they listen. */
function readChannel<TReceive>(
  channel: WSChannel<unknown, unknown>,
  tell: LiveTell<ChannelState<TReceive>, ChannelError, UseChannelOptions<TReceive>>,
): undefined {
  tell.listen("data", (message) => {
    tell.update((prev) => ({ ...prev, lastMessage: message as TReceive }));
    tell.options()?.onData?.(message as TReceive);
  });
  /* The channel's own error event: a message the server refused, a handler
     that failed, or the channel ending with a reason. A refusal of its
     client as it opens — the ConfigurationError of a proxy without
     `proxyPath.ws`, say — is told as a ConnectionError it caused, and is the
     channel's error as it is. */
  tell.listen("error", (error) =>
    tell.fail(isConfigurationError(error.cause) ? error.cause : error),
  );
  for (const message of tell.waited) channel.send(message);
  return undefined;
}

/* What kept a channel from being made, as its error: one of Courier's as it is, anything else as the connection's. */
function openFailure(error: unknown): ChannelError {
  if (error instanceof RealtimeError || isConfigurationError(error)) return error;
  return new ConnectionError(String(error));
}
