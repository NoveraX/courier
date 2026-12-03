/**
 * Bytes in hexadecimal, two lowercase digits each: how a digest or a key
 * the server makes is written where text carries it — a topic, a token.
 *
 * @param bytes - The bytes, as Web Crypto gives them or as an array
 * @returns Their hexadecimal, two characters a byte
 * @example
 * ```ts
 * hexOf(new Uint8Array([0, 255])); // → "00ff"
 * ```
 */
export function hexOf(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
