import { holdsOwnUri, namesDeviceFile } from "./form-part";
import { isReactNative } from "./is-react-native";

/**
 * A body as React Native's networking sends it whole: a form whose every
 * file on the device holds its `uri`, `name` and `type` as its own, the
 * properties `getParts()` copies of a part. An expo-file-system `File` is
 * copied so, its type, where the device knows none, the one the HTML
 * standard sends a file of no type under, `application/octet-stream`:
 * Android sends no file without one. Any other body, and a form that needs
 * nothing copied, goes as it is.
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
  if (!entries.some(([, value]) => inheritsUri(value))) return body;
  const form = new FormData();
  for (const [name, value] of entries) {
    /* React Native's FormData takes a file on the device as such an object; the DOM's type knows none. */
    form.append(name, inheritsUri(value) ? (ownFile(value) as unknown as Blob) : value);
  }
  return form as typeof body;
}

/* A file on the device whose part holds no `uri` of its own, which `getParts()` would leave out. */
function inheritsUri(value: unknown): value is object {
  return (
    typeof value === "object" && value !== null && namesDeviceFile(value) && !holdsOwnUri(value)
  );
}

/* A file on the device as React Native's `{ uri, name, type }`, read of what names it. */
function ownFile(file: object): { uri: string; name?: string; type: string } {
  const name: unknown = Reflect.get(file, "name");
  const type: unknown = Reflect.get(file, "type");
  return {
    uri: String(Reflect.get(file, "uri")),
    ...(typeof name === "string" && { name }),
    type: typeof type === "string" && type !== "" ? type : "application/octet-stream",
  };
}
