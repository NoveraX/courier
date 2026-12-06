# Contributing

Thanks for taking the time. This is a monorepo of one core package and its
framework adapters; everything below is what the CI will check, so running it
locally first saves a round trip.

## Getting set up

Node 22 or newer, and npm.

```bash
npm ci
npm run build
```

The build comes first on purpose: lint, typecheck and tests all resolve
sibling packages through their published entry points, which only exist once
`lib/` has been produced.

## The checks

Run these before opening a pull request. They are the same commands CI runs,
in the same order.

```bash
npm run build
npx biome check .
npm run check:names
npx tsc --noEmit
npx turbo run typecheck --filter=@noverax/courier-studio-ui
npm run check:any
npm run test:coverage
npm run check:exports
npm run check:docs
npm run check:packages
npm run check:publish
npm run check:graph
npm run check:browser
npm run check:page-dates
```

Seven of them are easy to skip by accident and worth understanding:

- `npx tsc --noEmit` typechecks the **whole workspace as one program**, tests
  included. A per-package `typecheck` can pass while this fails, because the
  root program sees global type augmentations from packages the smaller one
  never loads.
- `npm run check:exports` is the only check that reads the declarations the
  packages actually publish. Everything else resolves siblings through source.
- `npm run check:docs` compiles every TypeScript sample of the docs and the
  READMEs against the built packages. A sample may leave out the reader's own
  code; what it takes from the packages has to compile, so a changed
  signature fails here until the pages that show it change too.
- `npm run check:publish` lints each package as `npm pack` would ship it:
  publint reads the manifest against the packed files, and attw resolves
  every export's JavaScript and types as Node and bundlers do. Any message
  fails it, a suggestion included.
- `npm run check:browser` builds what a page takes from Courier — the
  definitions, a direct caller, a proxy caller, React Query hooks with
  either, with and without the realtime hooks — as an app's bundler builds
  it for production, with esbuild, webpack and Vite; Turbopack, which no
  script runs outside Next.js, is measured in the frameworks matrix
  (below). It fails when a page reaches a
  built-in module of Node, when what loads at start grows past its budget
  for a bundler, and when a module calls a browser API newer than the
  requirements name (Safari 15.4, Chrome 97, Firefox 104), or one a page
  served over plain HTTP lacks, without checking for it first. A change that
  earns more bytes raises the budget of the bundler it grew under in
  `scripts/browser-bundles/scenarios.mjs`, saying why in its commit. It
  fails too when a page takes, in any chunk, a dynamic import's too, a core
  module only a server runs — one of the areas `module-sides.json` names, or
  one taken as it is where its browser stand-in belongs — or Node, an edge
  runtime or React Native takes that stand-in (below), and when what
  Next.js's edge runtime may take of the core reads a Node API off the
  global `process` — anything but `process.env` — which Next.js's build of a
  middleware refuses or warns of: such code reads it off
  `globalThis.process`, checking for it. It fails as well when a module of
  the workspace a page takes, in any chunk under any of the three, refers
  to a global of Node no browser has — `Buffer`, `global`, `__dirname`,
  `__filename`, `setImmediate`, `clearImmediate`, or `process` past
  `process.env` — even to check for it, which Parcel takes for a use and
  answers with a polyfill: a page's code reads such a global off
  `globalThis`, or a server's side of a module holds it. It fails, too,
  when the page of definitions alone, built by webpack beside every other
  scenario's page in one compilation, as Next.js builds an app's pages,
  keeps of a module of the workspace an export it does not keep built
  alone, or loads a module it does not load alone: webpack keeps in a
  module every export any page takes, so a module the definitions load
  holds only what they run, and what only a call takes goes in a module
  of its own. A bundler that cannot build a scenario fails it in the
  bundler's own words.
- `npm run check:graph` follows every module the page entries reach — the
  core's `@noverax/courier/client`, `/define`, `/middleware`, `/routes`,
  `/fetch`, `/internal-client` and `/realtime`, and `@noverax/courier-react`
  — and the entries Studio's runtime takes in a page — the browser file of
  `@noverax/courier-studio-core/runtime` and the core's `/internal-studio` —
  through the published `lib/`, as a page's bundler resolves it, a package
  of the workspace imported by its name through its `exports`, but before
  any bundler drops what is unused. It fails when one reaches a module of an
  area only a server runs, a page entry one of an area a page takes only
  with Studio's runtime, a built-in module of Node, a package outside the
  workspace that the importing package does not let a page take — so a
  server's package, `ws` or `ioredis`, fails it whatever it is — a package
  of the workspace with no `module-sides.json`, or a dynamic import, a
  `require()`, a `require.resolve`, an `import.meta.resolve`, a
  `require.ensure` or a `new URL(…, import.meta.url)` whose name no bundler
  can tell, or an `import.meta.glob` of a pattern or a context of a folder —
  `import.meta.webpackContext`, `require.context` — each of them, given a
  path, followed as an import; and it lists the packages each entry takes.
  Each package's `module-sides.json` puts every entry it exports on a side —
  `pageEntries`, `studioEntries` for what Studio's runtime takes in a page,
  `serverEntries`, or `sharedEntries` for one that holds both, as the core's
  root does — and names its server's areas, the areas a page takes only with
  Studio's runtime (`studioAreas`), the packages its page code may take
  (`pagePackages`) and any module whose computed import a page may run
  (`computedImports`), each with why: a new dependency of a
  page's code is a line there. An entry on no side fails the check, so a new
  one is put on its side as it is added; a module a page needs never lies in
  an area, and a page's code takes what only a server does from the server's
  registry of capabilities rather than by importing
  it. Beside the core's,
  `packages/core/entry-exports.json` lists the values and types `/client`
  and `/server` offer, for the checks that hold the docs' samples to the
  entry of their side; a test holds the list to the entries, so a name
  added to one goes into it in the same change.
- `npm run check:page-dates` asks every docs page whose text your branch
  changed for its date: the `updated` field of the page's metadata, which
  the site shows on the page and hands to search engines, must be no older
  than the day you changed the text. A change to the date alone, or to a
  page's spacing, needs none. `npm run check:page-dates -- --fix` writes
  today's date into each page that needs it.

## Working in the code

- **File size**: aim for 120–150 lines. Split by responsibility, not by line
  count. JSDoc and test files do not count toward it.
- **Types**: strict mode, no `any` — use `unknown` and narrow. A value some
  declaration types `any` — what `JSON.parse` or `Reflect.get` returns, a
  promise's rejection reason — is read into `unknown` where it arrives;
  `npm run check:any` reports one that is not. Explicit return types on
  exported functions. No enums; use `as const` objects or unions.
- **Naming**: `kebab-case.ts` files, `camelCase` values, `PascalCase` types,
  `UPPER_SNAKE_CASE` constants. Generics get real names (`TResponse`), not
  single letters.
- **Exports**: named only, one primary export per file, and the file is named
  after it. Barrels re-export explicitly — no `export * from`.
- **Imports**: no `.js` extensions on relative imports; `import type` at the
  top of the file rather than inline `import()` types.
- **Errors**: validate at system boundaries, not between trusted internals.
  Never swallow an error silently — log it or rethrow it.
- **Comments**: explain why, not what. Delete commented-out code; git has it.
- **Code a page runs otherwise**: a core module a page runs too, but with a
  part of its own — the terminal logger against the page's console, the
  words a failure is answered with, which a server cuts credentials out of —
  is listed in `packages/core/tsdown.server-only.ts`, and a stand-in of the
  same path and exports sits under `packages/core/src/browser/`. A module a
  page never runs is no such module: a page's code does not import it, and
  takes what it does from the server's registry of capabilities, as
  `check:graph` holds it (above). The build
  imports the module through `#courier-server/…`, which the package's
  `imports` field resolves to the stand-in for a bundler building a page,
  and to the module itself for Node, an edge runtime and React Native. The
  prefix is the package's own: Nuxt sends a bare `#server/…` to the
  application's `server/` directory, a package's imports included.

## Tests

Tests mirror their source: `src/foo.ts` → `tests/foo.test.ts`. Name them for
the behaviour they pin (`"returns null when the body is empty"`), mock at
boundaries rather than internals, and keep the assertions visible in the test
rather than hidden in a helper.

A bug fix should come with the test that would have caught it.

A test holds on a slow machine as it does on a fast one: CI's runners are
busy, and the Windows runner slower still.

- It waits for what it checks — a promise, an event, `expect.poll` — never
  for a length of time before checking.
- A server listens on port 0 and is called at the address it reports: a port
  found free and let go can be taken before the server listens on it.
- A bound on how long something took sits far below what the wrong
  behaviour would take — half of it — not just above what the right one
  takes.
- A hook that starts Studio has as long as a test: Studio's project gives
  both 30 seconds.
- Temporary files go in `os.tmpdir()`. On the Windows runner CI puts it on
  the runner's own drive: the system drive is a network disk whose writes
  stall for seconds once the suite has used up its allowance.

CI runs a test once. One that fails now and then is a bug in the test or in
the code it tests, and its cause is found rather than retried away.

A test that cannot run on a platform — a behaviour only another platform
has, a service the run has none of — skips itself by a condition, and CI
holds each run's skipped tests to `scripts/skipped-tests.json`: a test the
list does not name for that platform, if skipped, or one it names, if run,
fails the job. A new skip goes in the list with the change that makes it;
the job's summary lists every test it skipped. The lists are the CI
runners', so a machine with Redis running skips none of the Redis tests the
macOS list names.

Studio's flows also run in a real browser: `e2e/` starts Studio from its
command line over a copy of a fixture project, and drives importing,
updating and removing an API, the mock wizard and the mocks, and the
Playground as a developer does. It runs on the built packages, in Chromium,
WebKit and Firefox:

```bash
npm run build
npx playwright install chromium webkit firefox
npm run test:e2e
```

So does a page's realtime connection: `e2e/realtime/` starts a replica, an
entry in front of it and a page on an origin of its own, and drives the
page's connections on each transport the entry leaves them — a WebSocket it
lets through, an HTTP stream where it refuses the upgrade, polls where it
holds every answer back as well. On each it checks the snapshot and the
events, each once and in order; sends; credentials the server asks for
again; every code the server closes with, as a socket's connection takes
it; the transport a tab keeps across a reload; and the climb back to a
WebSocket once one gets through. It runs on the built packages too:

```bash
npm run build
npm run test:e2e:realtime
```

The VS Code extension runs inside VS Code itself, Courier File Icons beside
it as Courier's extension pack installs it: a stand-in Studio answers as the
real one does, and a suite opens a project's file and reads the hints the
editor shows over its calls, and checks that Courier File Icons runs where
the editor's window runs and puts Courier's icons into a stand-in
vscode-icons, the icon theme in use, as the editor starts, with no command
run. It runs the VS Code at `VSCODE_PATH`; or
the version `VSCODE_VERSION` names — `stable`, a version number, or
`minimum`, the oldest the extension's `engines` field takes — downloaded for
the run; or else the one installed on a Mac, or the latest stable. CI runs
both `minimum` and `stable`, under a virtual display:

```bash
npm run build
npm run test:editor -w courier-vscode
VSCODE_VERSION=minimum npm run test:editor -w courier-vscode
```

The user's session is checked in a browser as well, in an application built
with each framework version Courier supports: Next.js 14, 15 and 16, each
under webpack and Turbopack (16 also with `cacheComponents`), SvelteKit 2.19
and the newest 2.x, Nuxt 3 and 4 (4 also with its webpack and Rspack
builders), Express 4 and 5, Fastify 4 and 5, Hono 4, Astro 5, React Router 7
and 8, Remix 2, SolidStart 1 and 2, TanStack Start 1 for React and for Solid,
NestJS 10, 11 and 12 (10 and 12 on Fastify too), a React single-page application on Vite 5, on a newer Vite and on
Rsbuild, an Angular single-page application on Angular 20, 21 and 22, built
with Courier's builders, and a project's own Vitest 3 and 4. Each version `e2e/frameworks/targets.json`
lists is installed from npm, in the system's temporary folder, beside the
packages packed as the registry would ship them; then the application is
built, served and driven in Chromium, WebKit and Firefox against an API
that records every request it receives. An application built with
Courier's bundler plugin is checked under its framework's dev server too,
unbuilt, where an edit to a definition must reach the page without a
restart:

```bash
npm run build
npx playwright install chromium webkit firefox
npm run test:frameworks
npm run test:frameworks -- next-15 nuxt-4
npm run test:frameworks -- --dev nuxt-4
```

`COURIER_BROWSERS` picks the engines either check runs in, such as
`COURIER_BROWSERS=chromium,webkit`.

Three Next.js applications get a page for each scenario `check:browser`
measures too — Next.js 16 with Turbopack and with webpack, and Next.js 15
with Turbopack — and `bundle.spec.ts` holds what each loads of Courier at
start to the scenario's budget under the target's id, reading the chunks a
prerendered page names through their source maps, so React and React Query
count as the application's own. A chunk without a source map stops it,
unless it is a copy of a file Next.js ships built that the spec names.

CI runs one job for each version on every push and pull request, and again
every week: a version is a range that resolves to its newest release, so a
framework's new release is checked even when nothing here changes. The three
versions a page is measured on are the exception: each installs a release of
Next.js, React and React Query, since a range would move what a page
measures from one run to the next, and a newer release goes in a commit of
its own, with what it measures. Turbopack then builds the same bytes on
every machine; webpack's build of the same releases can come out some tens
of bytes apart on another, up to 69 gzipped so far, which the budget rule's
1 % of room covers. Should CI ever measure more, the budget goes up as any
budget does: in a commit of its own that says why. Each run tells what each
page measured, past its budget or within it, as a notice on its job, so a
budget comes down by the rule from what CI measured too.
`next-15`, with webpack, and `next-16-cache-components`, with Turbopack, keep
to the newest releases of Next.js 15 and 16. A version Courier starts to
support goes into `targets.json`.

## Commits

Conventional Commits, with an emoji after the colon:

```
<type>(<scope>): <emoji> <description>
```

| type | emoji | | type | emoji |
|---|---|---|---|---|
| `feat` | ✨ | | `test` | ✅ |
| `fix` | 🐛 | | `build` | 📦 |
| `docs` | 📝 | | `ci` | 👷 |
| `style` | 🎨 | | `chore` | 🔧 |
| `refactor` | ♻️ | | `perf` | ⚡ |

Subject line in the imperative, 72 characters at most, no trailing period,
English, with the description after the emoji in lower case. Put the *what*
and *why* in the body; the *how* is the diff. One logical change per commit.

Do not start a body line with a token followed by `: ` or ` #` (`Core: …`,
`Issue #12 …`). That is how the Conventional Commits grammar opens the
footer, and a parser that follows it, commitlint's among them, ends the body
there. The lines meant as footers may stand anywhere: a `BREAKING CHANGE:`
note in capitals, an issue reference (`Closes #12`, `Refs: #12`), and the git
trailers `Co-authored-by`, `Co-developed-by`, `Signed-off-by`, `Reviewed-by`,
`Acked-by`, `Tested-by`, `Reported-by`, `Suggested-by`, `Helped-by`,
`Change-Id` and `Link`.

The commit-msg hook checks the type and its emoji, the length, the case of
the description, the trailing period and the footer rule. CI checks the same
on a pull request's commits, and on master on every commit since the last
release; it also refuses `fixup!`, `squash!` and `amend!` commits that were
never folded in. A pull request is checked for the header its squash merge
will get: the title followed by `(#<number>)`, and the subject of its only
commit the same way when the repository takes a squash merge's header from
the commit.

Breaking changes take a `!` after the type or scope, and a
`BREAKING CHANGE:` footer explaining what a user has to do:

```
feat(instance)!: ✨ remove Pages Router support

BREAKING CHANGE: GetServerSidePropsContext, NextApiRequest and
NextApiResponse types are gone; use the App Router entry points.
```

Releases are cut by semantic-release from these messages, so the type decides
the version bump: `fix` and `perf` release a patch, `feat` a minor version.
While the packages are below 1.0, a breaking change — a `!` or a
`BREAKING CHANGE:` footer — releases a minor version too; the release rule
that says so in `.releaserc.json` is removed to cut 1.0. Before anything is
tagged, the release checks that npm will take every package from it
(`scripts/check-npm-publishing.ts`).

Work that changes no package — the scopes `docs`, `site`, `landing`,
`examples`, `scripts` and `release` — releases nothing whatever its type, and
the release notes leave it out. A commit that also names a package's scope,
such as `fix(docs,core)`, counts as the package's. A release that deserves
more than a list of its commits, the first or a major one, has its notes
written in `.github/release-notes/v<version>.md`; the release takes them in
place of the list, under the same heading, for the GitHub release, the
changelog and the release commit.

A push to `master` runs every CI job once, and the run's last job is the
release, cut by hand. Once every other job of the run has passed, the release
job waits for approval in the `release` environment: on the run's page,
Review deployments, then Approve and deploy. A run with a job that failed has
no release to approve; Re-run failed jobs runs those jobs again and, once
they pass, brings the release job back with them. A newer push to `master`
cancels the older runs that have not started releasing, and the release
refuses a commit that is no longer the newest on `master`. The environment
holds the Open VSX token and the Marketplace publisher's identity, and an
npm token only while a package new to npm waits for its first version.
The release publishes every package to npm, and the editor extensions, at
the same version, to the Visual Studio Marketplace and Open VSX, each the
environment gives it a way in to. The Extensions workflow publishes the
extensions by hand at a version already released.

The Marketplace publisher's identity is a user-assigned managed identity in
Microsoft Entra ID; an app registration signs in, but the Marketplace refuses
it when it publishes. The identity needs no role in its subscription. Its
federated credential trusts the `release` environment of this repository,
whose GitHub tokens name the owner and the repository by their ids too:
issuer `https://token.actions.githubusercontent.com`, subject
`repo:NoveraX@266351334/courier@1175462942:environment:release` (the prefix
before `:environment` is `sub_claim_prefix` in
`gh api repos/NoveraX/courier/actions/oidc/customization/sub`). The
environment holds the identity's client and tenant IDs as the variables
`AZURE_CLIENT_ID` and `AZURE_TENANT_ID`. Run the Extensions workflow once with
`identify`: it prints the id the Marketplace knows the identity by, which is
added in the publisher's Members with the Contributor role.

Until the Marketplace has a way in, a release publishes the extensions to
Open VSX alone and keeps both packages as the run's `editor-extensions`
artifact. They are uploaded by hand on the publisher's page at
marketplace.visualstudio.com/manage, Courier File Icons first, since Courier
installs it.

npm takes the packages through trusted publishing: each package names this
repository's `ci.yml` and its `release` environment as its trusted
publisher, and npm exchanges the release job's own short-lived identity for
the right to publish it, with provenance. A package is set up once by a
maintainer signed in to npm, who also has it refuse tokens altogether, so a
token that leaks publishes nothing:

```bash
npm trust github @noverax/courier --file ci.yml --repo NoveraX/courier --env release --allow-publish
npm access set mfa=publish @noverax/courier
```

`npm trust list @noverax/courier` shows what a package trusts. A trusted
publisher that has published nothing two days after it was set up expires:
`npm trust revoke` deletes it, and the package is set up again, no more
than two days before the next release. Before it tags anything, the release
asks npm, for every package, to make that exchange; a package npm will not
let the run publish stops the release there, and the run names the
commands that set it up.

npm sets up only a package it already has, so a package new to npm takes
its first version from a token. While the `release` environment holds one
as the secret `NPM_TOKEN`, the release hands it to npm for a package npm
does not have yet, and for no other; before the tag, it checks that npm
takes the token, and the run names the new packages and the commands that
set them up. The token is a granular access token that reads and writes the
`@noverax` scope and bypasses two-factor authentication, for no more days
than the release needs; once the release is out, it is deleted from the
environment and on npm, and the new packages are set up. Without one, a new
package's first version is published by hand, by a maintainer signed in to
npm. npm has announced that from January 2027 a token only stages a version,
for a maintainer to publish.

The packages are published by `scripts/release.ts` with the npm that comes
with Node, never by semantic-release's own npm plugin, which `.releaserc.json`
leaves out of its plugins. semantic-release installs that plugin all the same,
and with it a copy of the npm CLI with old dependencies bundled inside;
`scripts/stubs/semantic-release-npm` stands in for the plugin, through the
`overrides` in `package.json`, so neither is installed. A release that names
no plugins of its own would load the stand-in, which stops it.

## Dependencies

The packages are libraries: the ranges they declare stay as wide as they
are, and only the lockfile moves, as `.github/dependabot.yml` has
Dependabot do. A peer's floor rises only past a security advisory that
reaches what a package does with it. The server, Express, Hono, NestJS and
mock packages serve WebSockets with ws, so they ask for 8.23.0 or later,
the first release past GHSA-37g9-w4hg-h9qr, through which any client could
exhaust a server's memory with pings.

An advisory is fixed where the dependency comes in. When the package that
brings it in still asks, in its latest release, for a range the advisory
reaches, the root `package.json` overrides that dependency for that
package alone, and the override goes once a release of the package takes
the fix itself:

- `jest-config`, `jest-runtime` and `@jest/reporters` take glob 14.0.6 or
  later. Jest 30.5 asks for glob 13 (GHSA-c6wh-w8c3-cv3g,
  GHSA-qxr8-q827-836c) and calls only `glob.sync`, which glob 14 keeps.
- `test-exclude`, which babel-plugin-istanbul runs for Jest's coverage,
  takes glob 14.0.6 and minimatch 11.0.8 or later. Its 7.0 asks for glob
  10 and minimatch 10 (GHSA-c859-jr93-m5j4), and its 8.0 for glob 13.
- `@vscode/vsce` takes minimatch 11.0.8 or later. vsce 4.1 asks for
  minimatch 10; its source already asks for 11.
- `engine.io-client` takes ws 8.23.0 or later. Its 6.6.8 asks for ws 8.21;
  its source already asks for 8.23, as engine.io 6.6.13 and
  socket.io-adapter 2.5.9 do.

npm leaves a dependency the lockfile holds where it is when an override
newly reaches it. `npm update <name>` moves it; a copy nested under the
package, which `npm ls <name> --all` marks invalid, moves once its entries
are taken out of the lockfile and `npm install` runs again.

The Expo example follows its SDK, and `npx expo install --check` says when
it falls out of step. It overrides two dependencies of its own in
`examples/expo/package.json`: minimatch 11.0.8 or later for
`@expo/fingerprint`, whose 0.22 asks for minimatch 10, and ws 8.23.0 or
later for `engine.io-client`, as above.

## Pull requests

Describe what changes for a user of the library, not only what moved in the
code. If it fixes a reported issue, link it. If it changes public API, say so
explicitly — the export surface is checked.

The title becomes the squash-merge commit's header, so it follows the commit
convention too, and CI checks it. Dependabot titles its pull requests in the
convention itself — `fix(deps): 🐛 bump zod from 4.6.5 to 4.7.0` — as
`.github/dependabot.yml` tells it to.

## Reporting a security issue

Do not open an issue. See [SECURITY.md](SECURITY.md).
