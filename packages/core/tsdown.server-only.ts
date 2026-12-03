import { join, resolve } from "node:path";
import type { TsdownPlugin } from "tsdown";

/**
 * The modules only a server runs whose place in a page's bundle a module
 * of the same name under `src/browser/` takes: the terminal logger, the
 * hook Node prints an `HTTPError` through, the words a failure is answered
 * with, the sending of an upload as a stream, the time an attempt runs
 * for, the word Studio is sent as an API is defined, the reading of what a
 * server lends the calls of its process, a request sent without its
 * progress, which a page's form, holding no device's file, never refuses,
 * whether a call is one user's, as every call of a page is, with the marks
 * the server's own calls carry, which a page reads none of, the hooks
 * Studio's runtime sets, which a page keeps in its own bundle, what a call
 * fails with when a part it needs did not load, which on a page is a part
 * the server did not deliver, what a React Native form holds, as a page's
 * never is one, the form React Native's XMLHttpRequest is handed, which on
 * a page is the form as it is, whether the fetch a call goes with hands
 * its answer over as it comes, as a page's always does, the fetch a stream
 * of server-sent events goes with, which on a page is never one that
 * cannot hand its answer over so, the fetch each hop of a call kept within
 * its origin goes with, which on a page is none, as a browser follows a
 * redirect itself, whether the platform makes a `Response` of a stream, as
 * every browser does, and a call's answer as a `Response` — the proxy's to
 * a page, a server caller's that asked for one — with the status a failure
 * is answered with and what a shared cache is told of how long the answer
 * keeps, which a page, answering no call with a `Response`, never builds.
 * The package's `imports` field sends a bundler that builds for the
 * browser to `lib/browser/`, and everything else — Node, Edge, React
 * Native — to the modules themselves.
 */
export const SERVER_ONLY_MODULES = [
  "logger/server",
  "errors/http-error-inspect",
  "utils/answered-message",
  "utils/send-streamed",
  "utils/attempt-expiry",
  "define/announce-source",
  "capabilities/registry",
  "capabilities/missing-capability",
  "utils/without-progress",
  "utils/one-users-call",
  "utils/server-call-marks",
  "utils/servers-modules",
  "studio/singleton",
  "utils/request-members",
  "utils/browser-page",
  "utils/page-location",
  "utils/is-react-native",
  "utils/failed-load",
  "utils/device-files",
  "utils/network-form",
  "utils/streamed-answer",
  "realtime/sse/sse-fetch",
  "utils/kept-within-origin",
  "utils/response-takes-streams",
  "utils/response-answer",
  "utils/failure-answer",
  "utils/cache-headers",
] as const;

const SOURCE = resolve(import.meta.dirname, "src");

/* The package's own: a framework may alias a shorter one for every module, a package's too —
   Nuxt sends `#server/…` to the application's `server/` directory. */
const PREFIX = "#courier-server/";

/**
 * The entry points the published code needs besides the package's own:
 * each server-only module and its browser stand-in, which no relative
 * import reaches once {@link serverOnlyImports} has rewritten them.
 *
 * @returns The entries, by the path they are written to under `lib/`
 * @example
 * ```ts
 * defineConfig({ entry: { ...entry, ...serverOnlyEntries() } });
 * ```
 */
export function serverOnlyEntries(): Record<string, string> {
  return Object.fromEntries(
    SERVER_ONLY_MODULES.flatMap((module) => [
      [module, `src/${module}.ts`],
      [`browser/${module}`, `src/browser/${module}.ts`],
    ]),
  );
}

/**
 * Rewrite each relative import of a server-only module to `#courier-server/…`,
 * which the package's `imports` field resolves for the build that reads
 * it: a page's to the browser stand-in, a server's to the module itself.
 *
 * @returns The plugin
 * @example
 * ```ts
 * defineConfig({ plugins: [serverOnlyImports()] });
 * ```
 */
export function serverOnlyImports(): TsdownPlugin {
  const modules = new Map(
    SERVER_ONLY_MODULES.map((module) => [join(SOURCE, `${module}.ts`), module]),
  );
  return {
    name: "courier:server-only-imports",
    async resolveId(source, importer, options) {
      if (importer === undefined || !source.startsWith(".")) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const module = resolved === null ? undefined : modules.get(resolved.id);
      if (module === undefined) return null;
      return { id: `${PREFIX}${module}.js`, external: true };
    },
  };
}
