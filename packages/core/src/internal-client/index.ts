/**
 * `@noverax/courier/internal-client` — the pieces a client built on Courier
 * takes from it in a page.
 *
 * **Internal subpath.** Public consumers must NOT depend on this module — it
 * exists for `@noverax/courier-react`, whose hooks run in the browser.
 * `@noverax/courier/internal` holds the server's pieces too, and a bundler
 * that splits a page into chunks puts what a module the page imports imports
 * in a chunk the page loads at start, whether or not the page runs it: from
 * here, a page takes the client's pieces alone.
 *
 * Stability: tracked alongside `@noverax/courier-react` releases. No semver
 * guarantees for external consumers.
 */

export { RUNTIME_HOOKS } from "../client/proxy-members";
export { createClientRoot } from "../client/root";
export { type ClientShape, shapeOfRoutes, shapeOfSource } from "../client/shape";
export { GROUP_PATH_SEPARATOR } from "../define/group-tree";
/* From its own module: taken from `@noverax/courier/client`, it had esbuild
   load at start, on every page of the hooks, the chunk the client's lazily
   loaded streams share with that entry — the realtime errors among it. */
export { isAbortError } from "../errors/abort-error";
export { assertRoutes } from "../proxy-caller/assert-routes";
export { proxyDefaultsOf } from "../proxy-caller/proxy-defaults";
export { createConnectionState } from "../realtime/connection-state";
export { createDirectHTTPExecutor } from "../transport/direct/http";
export { directStreamLoads } from "../transport/direct-stream-loads";
export { lazySSEFactory, lazyWSChannelFactory } from "../transport/lazy-streams";
export { createProxyHTTPExecutor } from "../transport/proxy/http";
export { proxyStreamLoads } from "../transport/proxy-stream-loads";
export type { HTTPExecutor, StreamLoads } from "../transport/types";
export { anySignal } from "../utils/any-signal";
export { isError } from "../utils/is-error";
