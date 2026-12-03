/**
 * Studio hook definitions for proxy, cache, superseded calls, and upload tracking.
 *
 * Groups together every event tied to the proxy adapter, the response
 * cache, calls a newer one cancelled, and upload progress reporting.
 */

/**
 * Proxy adapter request/response + parse + origin reject + client timing.
 *
 * `requestId` is the id the call's request events carry, and is absent
 * while no request lifecycle is being traced.
 */
export interface ProxyHooks {
  /** Fired as a call arrives, before its body is read. */
  onProxyReceive?:
    | ((event: {
        proxyMethod: "GET" | "POST";
        source: string;
        group: string | undefined;
        method: string;
        requestId: string | undefined;
        timestamp: number;
      }) => void)
    | undefined;

  /** Fired when the proxy answers, a refusal included. */
  onProxyRespond?:
    | ((event: {
        proxyMethod: "GET" | "POST";
        source: string;
        group: string | undefined;
        method: string;
        status: number;
        requestId: string | undefined;
        timestamp: number;
      }) => void)
    | undefined;

  /** Fired once the call's variables are read. */
  onProxyParse?:
    | ((event: {
        source: string;
        group: string | undefined;
        method: string;
        variables: unknown;
        requestId: string | undefined;
        timestamp: number;
      }) => void)
    | undefined;

  onProxyOriginReject?: ((event: { origin: string; timestamp: number }) => void) | undefined;

  /** Browser-side proxy timing — fired after fetch completes with network measurement */
  onProxyClientTiming?:
    | ((event: {
        requestId: string;
        networkLatency: number;
        download: number;
        totalRoundTrip: number;
        timestamp: number;
      }) => void)
    | undefined;
}

/** Response cache hit/miss/store/invalidate instrumentation */
export interface CacheHooks {
  onCacheHit?:
    | ((event: { requestId: string; key: string; age: number; timestamp: number }) => void)
    | undefined;

  onCacheMiss?:
    | ((event: { requestId: string; key: string; timestamp: number }) => void)
    | undefined;

  onCacheStore?:
    | ((event: { requestId: string; key: string; ttl: number; timestamp: number }) => void)
    | undefined;

  /**
   * A record deleted before its time ran out: `"unreadable"`, one no answer
   * could be made of — what an older version wrote, a body that is no JSON,
   * or one the endpoint's schema refuses now.
   */
  onCacheInvalidate?:
    | ((event: { key: string; reason: "unreadable"; timestamp: number }) => void)
    | undefined;
}

/** A call cancelled by a newer one to its endpoint, as `cancelPrevious` asks. */
export interface SupersedeHooks {
  onCallSuperseded?: ((event: { key: string; timestamp: number }) => void) | undefined;
}

/** Multipart upload progress + completion */
export interface UploadHooks {
  onUploadProgress?:
    | ((event: {
        requestId: string;
        /** The endpoint the upload is for, when the caller knows it. */
        source?: string | undefined;
        group?: string | undefined;
        method?: string | undefined;
        loaded: number;
        total: number;
        percentage: number;
        timestamp: number;
      }) => void)
    | undefined;

  onUploadComplete?: ((event: { requestId: string; timestamp: number }) => void) | undefined;
}
