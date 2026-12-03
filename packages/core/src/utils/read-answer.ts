import type { SchemaMetadata } from "../define/endpoint-schema";
import type { MiddlewareResponse } from "../middleware/types";
import { type ValidationTimingCtx, validateResponse } from "./execute-validation";

/* Studio is told of no check: an answer read again is a cache's hit, which Studio is told of. */
const UNTOLD: ValidationTimingCtx = { hasStudio: false, requestId: "", dt: {} };

/**
 * An answer read as its endpoint reads what it fetched: the schema checks
 * its data, then each stage `.map()` named turns it, in turn. A streamed
 * answer is the upstream's bytes, not yet a value, and goes as it came.
 *
 * @param reading - The endpoint's schema and stages, and whether the call streams
 * @param answer - The answer as it came
 * @param studio - Where the check is timed and told of; nowhere when left out
 * @returns The answer read, and how long the schema took
 * @throws {ValidationError} When the schema refuses the data
 * @example
 * ```ts
 * const { response } = await readAnswer({ schema, stream: false }, answer);
 * ```
 */
export async function readAnswer(
  reading: { readonly schema: SchemaMetadata | undefined; readonly stream: boolean },
  answer: MiddlewareResponse,
  studio: ValidationTimingCtx = UNTOLD,
): Promise<{ response: MiddlewareResponse; tRespValidation: number }> {
  const { status, headers } = answer;
  let data = answer.data;
  let tRespValidation = 0;
  if (!reading.stream && reading.schema?.response) {
    const result = await validateResponse(reading.schema.response, data, studio);
    data = result.validated;
    tRespValidation = result.duration;
  }
  if (!reading.stream) {
    for (const stage of reading.schema?.map ?? []) data = await stage(data, { status, headers });
  }
  return { response: { status, data, headers }, tRespValidation };
}
