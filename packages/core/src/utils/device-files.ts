import { ConfigurationError } from "../errors/configuration-error";
import type { PlatformFetch } from "../http-client/source-transport";
import { answersWhole } from "./answers-whole";
import { handsBytesOver, holdsOwnUri, namesDeviceFile } from "./form-part";
import { isReactNative } from "./is-react-native";

/** What a React Native form holds, by which the ways it can go send it whole. */
export interface DeviceFiles {
  /**
   * A file on the device named by where it is — React Native's
   * `{ uri, name, type }`, or an expo-file-system `File` — which React
   * Native's networking reads from there.
   */
  readonly onDevice: boolean;
  /** One named by its `uri` alone, with no bytes to hand over, which expo/fetch refuses. */
  readonly uriOnly: boolean;
  /**
   * One whose part does not hold its `uri` as its own, as an
   * expo-file-system `File` does not, which React Native's networking,
   * handed the form as it is, leaves out of it.
   */
  readonly uriInherited: boolean;
  /** Bytes with no place on the device — a `Blob` — which React Native's networking drops from a form. */
  readonly inMemory: boolean;
}

const OWN_FETCH_BYTES =
  "React Native's own `fetch` sends a form through React Native's networking, which drops a `Blob` from a form: Android leaves it out of the request, iOS sends it empty. Send the file as React Native's `{ uri, name, type }`, which that networking reads from the device, or the form with `expo/fetch`, which reads a `Blob`.";

const OWN_FETCH_FILE =
  "React Native's own `fetch` sends a form through React Native's networking, which reads a file on the device by the `uri` its part holds as its own, and an expo-file-system `File` holds none: the form would go without it. Send the file as `{ uri: file.uri, name: file.name, type: file.type }`.";

const BESIDE_BYTES =
  "A form naming a file on the device by its `uri` alone — React Native's `{ uri, name, type }` — cannot be sent whole beside a `Blob`: React Native's XMLHttpRequest, which alone reads such a file, drops a `Blob` from a form, and `expo/fetch`, which reads a `Blob`, refuses such a file. Send the file as an expo-file-system `File`, which `expo/fetch` reads, or the `Blob` as a file on the device.";

const NOT_THROUGH_XHR =
  "A form naming a file on the device by its `uri` alone — React Native's `{ uri, name, type }` — goes only through React Native's XMLHttpRequest, and this call goes with `expo/fetch`, which refuses such a file, as a call that reads its answer as it comes, with `stream: true`, does. Send the file as an expo-file-system `File`, which `expo/fetch` reads, or the call without `stream: true`.";

/**
 * What a React Native form holds, by which the ways it can go send it
 * whole.
 *
 * A part names a file on the device by where it is — React Native's
 * `{ uri, name, type }`, or an expo-file-system `File`, whose `uri`, `name`
 * and `type` are getters of its class's — or holds bytes, as a `Blob` does
 * and an object whose `bytes()` hands them over, that `File` among them.
 * React Native's networking — its XMLHttpRequest, and React Native's own
 * fetch built on it — reads a file from where it is, by the `uri` its part
 * holds as its own, as `getParts()` copies a part's own properties alone,
 * and drops a `Blob` from a form: Android leaves it out of the request and
 * fails the call, iOS sends it empty. expo/fetch reads a part's bytes, and
 * refuses a file named by its `uri` alone. Expo's FormData lists its parts;
 * React Native's own lists none, and is told nothing of here.
 *
 * @param body - A request's body
 * @returns What the form holds, or `undefined` for anything but a React Native form that lists its parts
 * @example
 * ```ts
 * const form = new FormData();
 * form.append("photo", { uri: "file:///photo.jpg", name: "photo.jpg", type: "image/jpeg" });
 * deviceFiles(form)?.uriOnly; // true in a React Native app
 * ```
 */
export function deviceFiles(body: unknown): DeviceFiles | undefined {
  if (!isReactNative() || typeof FormData === "undefined" || !(body instanceof FormData)) {
    return undefined;
  }
  if (typeof body.entries !== "function") return undefined;
  let onDevice = false;
  let uriOnly = false;
  let uriInherited = false;
  let inMemory = false;
  for (const [, value] of body.entries()) {
    if (typeof value !== "object" || value === null) continue;
    if (namesDeviceFile(value)) {
      onDevice = true;
      uriOnly ||= !handsBytesOver(value);
      uriInherited ||= !holdsOwnUri(value);
    } else if (handsBytesOver(value)) inMemory = true;
  }
  return { onDevice, uriOnly, uriInherited, inMemory };
}

/**
 * Whether the fetch a React Native form goes with, rather than through
 * XMLHttpRequest, sends it whole: React Native's own, handed the form as it
 * is, drops a `Blob` and an expo-file-system `File`; the platform's other
 * fetch — expo/fetch, in an Expo app — refuses a file named by its `uri`
 * alone. A fetch of the app's own is taken to send what it is handed.
 *
 * @param files - What the form holds
 * @param send - The fetch it goes with
 * @returns Whether that fetch sends every part of it
 * @example
 * ```ts
 * if (files && !sentWhole(files, send)) throw refused();
 * ```
 */
export function sentWhole(files: DeviceFiles, send: PlatformFetch): boolean {
  return unsentBecause(files, send) === undefined;
}

/**
 * Refuse, before it is sent, a React Native form the fetch it goes with,
 * rather than XMLHttpRequest, would not send whole, saying why and what to
 * send instead.
 *
 * @param files - What the form holds
 * @param send - The fetch it goes with
 * @throws {ConfigurationError} `FORM_PART_UNSUPPORTED`, for a form that fetch would not send whole
 * @example
 * ```ts
 * if (files && !throughXhr) assertSentWhole(files, send);
 * ```
 */
export function assertSentWhole(files: DeviceFiles, send: PlatformFetch): void {
  const why = unsentBecause(files, send);
  if (why !== undefined) throw new ConfigurationError("FORM_PART_UNSUPPORTED", why);
}

/* Why that fetch would not send the form whole, or nothing where it would. */
function unsentBecause(files: DeviceFiles, send: PlatformFetch): string | undefined {
  if (answersWhole(send)) {
    if (files.inMemory) return OWN_FETCH_BYTES;
    return files.uriInherited ? OWN_FETCH_FILE : undefined;
  }
  if (send !== globalThis.fetch || !files.uriOnly) return undefined;
  return files.inMemory ? BESIDE_BYTES : NOT_THROUGH_XHR;
}
