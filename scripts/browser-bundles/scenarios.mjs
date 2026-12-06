/**
 * What a page takes from Courier, as the documentation shows it: the
 * shared definitions, a direct caller, a proxy caller with the routes
 * Studio writes, and React Query hooks with either, with and without the
 * realtime hooks of `@noverax/courier-react/realtime`.
 *
 * Each bundler has a budget, minified and gzipped, in KiB: what the
 * scenario measured under it, plus 1 %, rounded up to a tenth of a KiB —
 * the two each on their own. A budget set by that rule only comes down:
 * where the rule would raise one, it stays. A change that grows a page
 * past one either earns its bytes, and the budget is raised here with the
 * reason in the commit, or is made smaller.
 *
 * The framework matrix measures a page as Next.js builds it on three
 * targets, each with a budget under its id, by the same rule: Next.js 16
 * with Turbopack and with webpack, and Next.js 15 with Turbopack. Each
 * installs a release of Next.js, React and React Query rather than a
 * range. Turbopack then builds the same bytes on every machine, so a run
 * measures what the last one did; webpack's build of the same releases can
 * come out some tens of bytes apart on another machine — up to 69 gzipped
 * so far — which the rule's 1 % of room covers. Should CI ever measure
 * more, the budget goes up as any budget does: in a commit of its own
 * that says why. Each run tells what each page measured, as a notice on
 * its job, so a budget comes down by the rule from what CI measured too. A
 * new release goes in a commit of its own, with what it measures.
 */

const DEFINE = `import { courier, defineApi, defineGroup } from "@noverax/courier/define";
const { endpoint } = courier();
const users = defineGroup({ prefix: "users", endpoints: {
  getAll: endpoint.get("").response(), getById: endpoint.get(":id").variables().response(),
  create: endpoint.post("").variables().response() } });
export const api = defineApi({ baseURL: "https://api.example.com", expose: true, groups: { users } });`;

/* The routes module Courier writes for that API: data alone, which a page imports. */
const ROUTES = `const apiRoutes = { source: "api", endpoints: {
  "users.create": { type: "mutation" }, "users.getAll": { type: "query" }, "users.getById": { type: "query" } } };`;

/** Each scenario a page builds, and its budget at start: minified and gzipped, in KiB. */
export const SCENARIOS = [
  {
    name: "definitions",
    code: `${DEFINE}\nconsole.log(api);`,
    budget: {
      esbuild: [12.3, 5.1],
      webpack: [12.1, 5],
      vite: [12.2, 5],
      "next-16": [12.7, 5.4],
      "next-15-turbopack": [15.2, 5.9],
      "next-16-webpack": [12.3, 5.3],
    },
  },
  {
    name: "direct caller",
    code: `${DEFINE}\nimport { createCaller } from "@noverax/courier/client";\ncreateCaller(api).users.getAll().then(console.log);`,
    budget: {
      esbuild: [79.1, 28.9],
      webpack: [81, 28.6],
      vite: [77.8, 28],
      "next-16": [79.1, 29.1],
      "next-15-turbopack": [94.1, 32.1],
      "next-16-webpack": [76, 27.7],
    },
  },
  {
    name: "proxy caller with its routes",
    code: `import { createProxyCaller } from "@noverax/courier/client";\n${ROUTES}\ncreateProxyCaller(apiRoutes).users.getAll().then(console.log);`,
    budget: {
      esbuild: [40.4, 15.2],
      webpack: [38.5, 14.3],
      vite: [37.3, 14],
      "next-16": [40.8, 15.5],
      "next-15-turbopack": [47.5, 16.9],
      "next-16-webpack": [38.9, 14.9],
    },
  },
  {
    name: "React Query hooks",
    code: `import { createProxyQueryCaller } from "@noverax/courier-react";\n${ROUTES}\nexport const q = createProxyQueryCaller(apiRoutes);`,
    budget: {
      esbuild: [35.7, 13.4],
      webpack: [34.1, 12.9],
      vite: [34.4, 12.9],
      "next-16": [35.2, 13.6],
      "next-15-turbopack": [41, 14.9],
      "next-16-webpack": [33.8, 13.2],
    },
  },
  {
    name: "React Query hooks, direct",
    code: `${DEFINE}\nimport { createQueryCaller } from "@noverax/courier-react";\nexport const q = createQueryCaller(api);`,
    budget: {
      esbuild: [73.1, 26.8],
      webpack: [74.7, 26.5],
      vite: [72.1, 26],
      "next-16": [72.3, 26.5],
      "next-15-turbopack": [86, 29.4],
      "next-16-webpack": [70, 25.7],
    },
  },
  {
    name: "React Query realtime hooks",
    code: `import { createProxyQueryCaller } from "@noverax/courier-react";\nimport { useChannel, useComputedQuery, useSubscription } from "@noverax/courier-react/realtime";\n${ROUTES}\nconsole.log(createProxyQueryCaller(apiRoutes), useSubscription, useChannel, useComputedQuery);`,
    budget: {
      esbuild: [42.5, 16.2],
      webpack: [40.9, 15.4],
      vite: [39.8, 15],
      "next-16": [42.1, 16.2],
      "next-15-turbopack": [48.9, 17.7],
      "next-16-webpack": [40.3, 15.6],
    },
  },
  {
    name: "React Query realtime hooks, direct",
    code: `${DEFINE}\nimport { createQueryCaller } from "@noverax/courier-react";\nimport { useChannel, useComputedQuery, useSubscription } from "@noverax/courier-react/realtime";\nconsole.log(createQueryCaller(api), useSubscription, useChannel, useComputedQuery);`,
    budget: {
      esbuild: [80, 29.5],
      webpack: [81.6, 29.1],
      vite: [78.8, 28.5],
      "next-16": [79.2, 29.4],
      "next-15-turbopack": [93.9, 32.4],
      "next-16-webpack": [76.7, 28.3],
    },
  },
];

/** The apps' own libraries: what they cost is theirs, not Courier's. */
export const PROVIDED = ["react", "react-dom", "@tanstack/react-query"];
