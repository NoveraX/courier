import { CourierError } from "../errors/courier-error";
import type { PlatformFetch } from "../http-client/source-transport";
import { createLogger } from "../logger";
import { deviceFiles, sentWhole } from "./device-files";
import { unrepeatable } from "./unrepeatable";

const log = createLogger("Caller");
let told = false;

/**
 * A request whose progress reporting did not load — a deployment took its
 * chunk away, a policy kept it out. Progress betters a request and never
 * decides it: an upload goes as any body does, and a download uncounted,
 * said once a process or a page. A React Native form the app's fetch would
 * not send whole goes no other way, and is refused, once: a file on the
 * device named by its `uri` alone under expo/fetch, an expo-file-system
 * `File` under React Native's own fetch.
 *
 * @param cause - Why the progress reporting did not load
 * @param body - The request's body, when what did not load was its sending
 * @param send - The fetch the request goes with in its place
 * @returns Nothing, which a download takes as no counter, and is read uncounted
 * @throws CourierError `MODULE_NOT_LOADED`, which no retry repeats, for such a form
 * @example
 * ```ts
 * withoutProgress(cause, body, fetch);
 * ```
 */
export function withoutProgress(cause: unknown, body?: unknown, send?: PlatformFetch): undefined {
  const files = deviceFiles(body);
  if (files !== undefined && send !== undefined && !sentWhole(files, send)) {
    throw unrepeatable(
      new CourierError("[courier] the code that sends a device's file did not load", {
        code: "MODULE_NOT_LOADED",
        cause,
      }),
    );
  }
  if (told) return;
  told = true;
  log.warn("progress reporting did not load", cause);
}
