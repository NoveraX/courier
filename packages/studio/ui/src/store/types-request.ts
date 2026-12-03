import type { RequestFailureCause, SharedAnswer } from "@noverax/courier-studio-core";
import type { MiddlewareEntry, ProxyTiming, RequestTiming, ValidationIssue } from "./types-events";

export type { RequestFailureCause, SharedAnswer };

// ── Request model (aggregated from events) ─────────────────────────────────

export type RequestStatus = "pending" | "success" | "error" | "aborted" | "validation_error";

/** What a request validates against its endpoint's schemas. */
export type ValidationTarget = "variables" | "response";

/** The HTTP version a request went over, as a protocol's name for it. */
export type HttpVersion = "HTTP/1.0" | "HTTP/1.1" | "HTTP/2" | "HTTP/3";

/** The agent tool a call ran for, when an MCP server made it, and the client as it named itself. */
export interface RequestAgent {
  tool: string;
  access: "read" | "write" | "destructive";
  client?: string | undefined;
}

export interface RequestEntry {
  id: string;
  source: string;
  group: string | undefined;
  method: string;
  httpMethod?: string | undefined;
  /**
   * What the request is when it is none of the API's endpoints but one the
   * session makes for a call: `"csrf-token"`, the double-submit token asked
   * for before a write. It names no endpoint to replay or to list.
   */
  purpose?: "csrf-token" | undefined;
  /** The variables, or a part of them when they were too large for their event; see `variablesCutFrom`. */
  variables: unknown;
  /** The size in bytes of the whole variables as JSON, when `variables` is a part of them. */
  variablesCutFrom?: number | undefined;
  /** How the call came: made by the app directly, through Courier's proxy, or delivered to it as a webhook. */
  mode: "direct" | "proxy" | "webhook";
  /** The agent the call ran for, when an MCP server made it; absent on the application's own calls. */
  agent?: RequestAgent | undefined;
  /** The key the call sent in its endpoint's idempotency header, the same on every attempt. */
  idempotencyKey?: string | undefined;
  type?: "query" | "mutation" | undefined;
  status: RequestStatus;
  statusCode?: number | undefined;
  timing?: RequestTiming | undefined;
  proxyTiming?: ProxyTiming | undefined;
  /** How its read was answered by another call's request, when it sent none of its own */
  shared?: SharedAnswer | undefined;
  size?: number | undefined;
  /** The answer, or a part of it when it was too large for its event; see `dataCutFrom`. */
  data?: unknown;
  /** The size in bytes of the whole answer as JSON, when `data` is a part of it. */
  dataCutFrom?: number | undefined;
  requestHeaders?: Record<string, string> | undefined;
  headers?: Record<string, string> | undefined;
  middlewareHeaders?: Record<string, string[]> | undefined;
  error?:
    | {
        type: string;
        status?: number | undefined;
        message: string;
        /** Why no answer came, when the runtime could tell. */
        cause?: RequestFailureCause | undefined;
        validationIssues?: ValidationIssue[] | undefined;
      }
    | undefined;
  middlewareCount: number;
  middlewareEntries: MiddlewareEntry[];
  hasValidation: { variables: boolean; response: boolean };
  /** How each validation that ran ended; a target left out was not validated */
  validated?: Partial<Record<ValidationTarget, "passed" | "failed">> | undefined;
  startedAt: number;
  url?: string | undefined;
  /** The HTTP version the request went over, when its runtime could tell. */
  httpVersion?: HttpVersion | undefined;
  pinned?: boolean | undefined;
  sessionId: string;
  /** The runtime that made a proxied call — a page, or a process calling the proxy — when it said so. */
  callerRuntimeId?: string | undefined;
  /**
   * What the cache middleware did: answered from a stored response (`age` ms
   * old) — `stale`, standing in for one the API failed to give — or missed.
   */
  cache?: { hit: boolean; age?: number; stale?: true } | undefined;
  /** How much of the request's body has been sent, while a caller watches its upload */
  upload?: UploadState | undefined;
  // Stream (SSE/WS) fields
  transport?: "http" | "sse" | "ws" | undefined;
  streamStatus?: "streaming" | "complete" | "error" | undefined;
  streamEventCount?: number | undefined;
  streamTotalBytes?: number | undefined;
  streamDuration?: number | undefined;
  /** Captured stream events with metadata (capped to last 200) */
  streamEvents?: StreamEventRecord[] | undefined;
  /** Why an ended stream closed, as its runtime said it */
  streamCloseReason?: StreamCloseReason | undefined;
  /**
   * How a live stream's connection stands, as its runtime told it. None for
   * a stream served in process, or one a runtime older than this told of:
   * such a stream stands open.
   */
  streamConnection?: StreamConnection | undefined;
}

/**
 * Why a stream closed: its server finished it, its caller closed it, its
 * server shut down, its lifetime ran out, its caller read too slowly, or
 * it failed.
 */
export type StreamCloseReason =
  | "complete"
  | "disconnect"
  | "shutdown"
  | "max_lifetime"
  | "slow_consumer"
  | "error";

/** How a live stream's connection stands: being opened, open, or being opened again. */
export interface StreamConnection {
  status: "connecting" | "open" | "reconnecting";
  /** When it came to stand so: the first of the tries it is still making */
  since: number;
  /** Whether a connection of the stream has opened before */
  openedBefore: boolean;
  /** On `reconnecting`: connections in a row that ended before they delivered anything */
  failures?: number | undefined;
  /** On `reconnecting`: why the last connection ended, as the platform said it */
  cause?: RequestFailureCause | undefined;
  /** On `reconnecting`: when the next connection opens */
  retryAt?: number | undefined;
}

/** A captured stream event in the request timeline */
export interface StreamEventRecord {
  seq: number;
  eventType?: string;
  dataSize: number;
  /** Truncated JSON preview of the event data */
  dataPreview?: string;
  timestamp: number;
}

/** An upload's progress, as the caller that sends it reports it */
export interface UploadState {
  loaded: number;
  /** 0 while the body's size is unknown */
  total: number;
  /** 0–100 */
  percentage: number;
  /** Whether the whole body has been sent */
  done: boolean;
}
