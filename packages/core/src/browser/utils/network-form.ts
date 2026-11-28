/**
 * A body as a page's XMLHttpRequest sends it whole: as it is, as a page's
 * reads every part of a form itself. Only a React Native app's form names
 * a file on the device, and the app's bundler builds for the
 * `react-native` condition and takes the server's module, which copies
 * such a file as React Native's networking reads it; a bundler that builds
 * for the browser takes this one.
 *
 * @param body - What XMLHttpRequest is to send
 * @returns The body
 * @example
 * ```ts
 * xhr.send(networkForm(body));
 * ```
 */
export function networkForm<TBody>(body: TBody): TBody {
  return body;
}
