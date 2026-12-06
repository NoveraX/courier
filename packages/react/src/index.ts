export {
  dehydrate,
  HydrationBoundary,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";

export { createProxyQueryCaller } from "./create-proxy-query-caller";
export { createQueryCaller, type QueryCallerDefaults } from "./create-query-caller";
export { createProxyQueryKeys, createQueryKeys, type QueryKeyFactory } from "./keys";
export type { OptimisticConfig } from "./optimistic";
export { optimisticOptions } from "./optimistic";
export type {
  CourierInfiniteQueryOptions,
  CourierMutationOptions,
  CourierPrefetchOptions,
  CourierQueryOptions,
  CourierSuspenseQueryOptions,
  QueryCallerClient,
  QueryGroupClient,
  QueryGroupNode,
} from "./types";
