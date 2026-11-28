import type { PlatformFetch } from "../../http-client/source-transport";
import type { DeviceFiles } from "../../utils/device-files";

/**
 * What a form holds of files on the device, as a page's bundle has it:
 * nothing. Only a React Native app's form holds one — a page's `FormData`
 * keeps such a value as the text `[object Object]` — and the app's bundler
 * builds for the `react-native` condition and takes the server's module,
 * which looks through the form; a bundler that builds for the browser
 * takes this one.
 *
 * @param _body - A request's body
 * @returns `undefined`
 * @example
 * ```ts
 * deviceFiles(new FormData()); // undefined
 * ```
 */
export function deviceFiles(_body: unknown): DeviceFiles | undefined {
  return undefined;
}

/**
 * Whether the fetch a form goes with sends it whole, as a page's bundle has
 * it: always, as a page's form holds no file on the device.
 *
 * @param _files - What the form holds
 * @param _send - The fetch it goes with
 * @returns `true`
 * @example
 * ```ts
 * sentWhole(files, fetch); // true
 * ```
 */
export function sentWhole(_files: DeviceFiles, _send: PlatformFetch): boolean {
  return true;
}

/**
 * Refuse a form the fetch it goes with would not send whole, as a page's
 * bundle has it: none, as a page's form holds no file on the device.
 *
 * @param _files - What the form holds
 * @param _send - The fetch it goes with
 * @returns Nothing
 * @example
 * ```ts
 * assertSentWhole(files, fetch);
 * ```
 */
export function assertSentWhole(_files: DeviceFiles, _send: PlatformFetch): void {}
