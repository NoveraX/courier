/**
 * Whether a part of a form names a file on the device by where it is: an
 * object, and no `Blob`, whose `uri` is text — React Native's
 * `{ uri, name, type }`, or an expo-file-system `File`, whose `uri`,
 * `name` and `type` are getters of its class's.
 *
 * @param part - A part of a form
 * @returns Whether it names a file on the device
 * @example
 * ```ts
 * namesDeviceFile({ uri: "file:///photo.jpg", name: "photo.jpg", type: "image/jpeg" }); // true
 * ```
 */
export function namesDeviceFile(part: object): boolean {
  return !isBlob(part) && typeof Reflect.get(part, "uri") === "string";
}

/**
 * Whether a part of a form hands its bytes over as expo/fetch reads them:
 * a `Blob`'s, or what its `bytes()` returns, as an expo-file-system
 * `File`'s does.
 *
 * @param part - A part of a form
 * @returns Whether its bytes can be read of it
 * @example
 * ```ts
 * handsBytesOver(new Blob(["hello"])); // true
 * ```
 */
export function handsBytesOver(part: object): boolean {
  return isBlob(part) || typeof Reflect.get(part, "bytes") === "function";
}

/**
 * Whether a part of a form holds its `uri` as its own: React Native's
 * `getParts()` copies a part's own properties alone, and its networking
 * reads a file on the device by the `uri` among them. An expo-file-system
 * `File`'s is its class's.
 *
 * @param part - A part of a form
 * @returns Whether its `uri` is its own, and copied
 * @example
 * ```ts
 * holdsOwnUri({ uri: "file:///photo.jpg" }); // true
 * ```
 */
export function holdsOwnUri(part: object): boolean {
  return Object.prototype.propertyIsEnumerable.call(part, "uri");
}

/**
 * Whether a part of a form names the type its file goes under: some text,
 * which React Native's `getParts()` reads of the part, and without which
 * Android sends no file on the device — it fails the call before sending
 * anything.
 *
 * @param part - A part of a form
 * @returns Whether it names a type
 * @example
 * ```ts
 * namesType({ uri: "file:///photo.jpg", type: "image/jpeg" }); // true
 * ```
 */
export function namesType(part: object): boolean {
  const type: unknown = Reflect.get(part, "type");
  return typeof type === "string" && type !== "";
}

function isBlob(value: object): boolean {
  return typeof Blob !== "undefined" && value instanceof Blob;
}
