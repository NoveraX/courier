import { holdsOwnUri, namesDeviceFile, namesType } from "./form-part";
import { isReactNative } from "./is-react-native";

/**
 * A body as React Native's networking sends it whole: a form whose every
 * file on the device holds its `uri` as its own, among the properties
 * `getParts()` copies of a part, and names the type it goes under, which
 * Android sends no such file without. A part that does not — an
 * expo-file-system `File`, whose `uri` is its class's, or one that names no
 * type — is copied as React Native's `{ uri, name, type }`, under the type
 * the HTML standard sends a file of none under, `application/octet-stream`,
 * where it names none; iOS names the type of the file it reads all the
 * same. Any other body, and a form that needs nothing copied, goes as it is.
 *
 * @param body - What React Native's XMLHttpRequest is to send
 * @returns What it sends
 * @example
 * ```ts
 * xhr.send(networkForm(body));
 * ```
 */
export function networkForm<TBody>(body: TBody): TBody {
  if (!isReactNative() || typeof FormData === "undefined" || !(body instanceof FormData)) {
    return body;
  }
  if (typeof body.entries !== "function") return body;
  const entries = [...body.entries()];
  if (!entries.some(([, value]) => unsentAsItIs(value))) return body;
  const form = new FormData();
  for (const [name, value] of entries) {
    /* React Native's FormData takes a file on the device as such an object; the DOM's type knows none. */
    form.append(name, unsentAsItIs(value) ? (ownFile(value) as unknown as Blob) : value);
  }
  return form as typeof body;
}

/* A file on the device React Native's networking would not send as its part is. */
function unsentAsItIs(value: unknown): value is object {
  return (
    typeof value === "object" &&
    value !== null &&
    namesDeviceFile(value) &&
    !(holdsOwnUri(value) && namesType(value))
  );
}

/* A file on the device as React Native's `{ uri, name, type }`, read of what names it. */
function ownFile(file: object): { uri: string; name?: string; type: string } {
  const name: unknown = Reflect.get(file, "name");
  return {
    uri: String(Reflect.get(file, "uri")),
    ...(typeof name === "string" && { name }),
    type: namesType(file) ? String(Reflect.get(file, "type")) : "application/octet-stream",
  };
}
