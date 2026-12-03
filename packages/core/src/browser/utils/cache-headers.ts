import type { SchemaMetadata } from "../../define/endpoint-schema";

/**
 * Describe to caches how long a proxy's answer keeps, and to whom it
 * belongs, as a page's bundle has it: nothing to describe. Only the
 * proxy's server answers a page's call with a `Response` a shared cache
 * may keep, and a page answers none, so the answer's headers are left as
 * they are.
 *
 * @param _response - The answer
 * @param _schema - The endpoint's metadata, carrying its `.cache()` settings
 * @param _forwarded - The headers that went upstream with the call
 * @param _request - The request as it reached the proxy
 * @example
 * ```ts
 * applyCacheHeaders(response, schema, middlewareCtx.headers, request); // headers unchanged, on a page
 * ```
 */
export function applyCacheHeaders(
  _response: Response,
  _schema: SchemaMetadata,
  _forwarded?: Headers,
  _request?: Request,
): void {}
