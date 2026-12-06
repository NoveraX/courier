/**
 * @vitest-environment jsdom
 *
 * A computed query whose stream reconnects without resuming is fetched
 * again: the server cannot vouch for what the stream missed while it was
 * away, so the cache built from it is read anew. What the stream sent before
 * is in that answer, and what it sends after waits for it and is merged into
 * it, as into the first. An answer asked for before the stream reconnected
 * is asked for again.
 */

import type { ServerResponse } from "node:http";
import { courier, defineApi, defineGroup } from "@noverax/courier/define";
import type { ConnectionStatus } from "@noverax/courier/realtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createQueryCaller } from "../src/create-query-caller";
import { useComputedQuery } from "../src/realtime";
import { sendJson, startTestServer, type TestServer } from "./helpers/test-server";

const { endpoint, stream } = courier();

type User = { id: string; name: string };

/* The list and the stream come over real sockets, and the stream reconnects
   after a wait drawn at random up to a second: on a busy machine that takes a
   few. Each test waits longer than that, so a failure shows what it saw. */
const SOCKETS = { timeout: 8000 };
const TEST = { timeout: 10_000 };

let server: TestServer;
let queryClient: QueryClient;
let lists: number;
let streams: number;
/* The first connection drops once this settles. */
let dropFirst: Promise<void>;
/* The list's first answer is sent once this settles. */
let answerFirst: Promise<void>;

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

const change = (n: number) => `data: ${JSON.stringify({ id: `c${n}`, name: `Change ${n}` })}\n\n`;

/* The first connection sends a change and drops without a word, as a
   network does; the one after sends another and stays. */
function sendChanges(res: ServerResponse): void {
  streams++;
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  if (streams > 1) {
    res.write(change(streams));
    return;
  }
  res.write(`retry: 10\n\n${change(1)}`);
  void dropFirst.then(() => res.end());
}

function makeCaller() {
  const users = defineGroup({
    prefix: "users",
    endpoints: {
      list: endpoint.get("").response<User[]>(),
      changes: stream.get("changes").response<User>(),
    },
  });
  return createQueryCaller(defineApi({ name: "api", baseURL: server.origin, groups: { users } }));
}

beforeEach(async () => {
  lists = 0;
  streams = 0;
  dropFirst = Promise.resolve();
  answerFirst = Promise.resolve();
  server = await startTestServer((_req, res, url) => {
    if (url.pathname === "/users/changes") return sendChanges(res);
    const n = ++lists;
    const answer = () => sendJson(res, [{ id: "1", name: `Alice ${n}` }]);
    if (n === 1) void answerFirst.then(answer);
    else answer();
  });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  queryClient.clear();
  await server.close();
});

const append = (current: User[] | undefined, event: { data: User }) => [
  ...(current ?? []),
  event.data,
];

/* Settles once the query's first answer has rendered. */
function firstAnswer(): { rendered: Promise<void>; render: (status: string) => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    rendered: promise,
    render: (status) => {
      if (status === "success") resolve();
    },
  };
}

/* Settles once the stream has connected again after it dropped. */
function reconnection(): {
  connected: Promise<void>;
  report: (status: ConnectionStatus) => void;
} {
  const { promise, resolve } = Promise.withResolvers<void>();
  let dropped = false;
  return {
    connected: promise,
    report: (status) => {
      if (status === "reconnecting") dropped = true;
      else if (status === "connected" && dropped) resolve();
    },
  };
}

describe("useComputedQuery whose stream reconnects", TEST, () => {
  it("is fetched again, the stream's events after merged into the new answer", async () => {
    const { rendered, render } = firstAnswer();
    dropFirst = rendered;
    const q = makeCaller();
    const { result } = renderHook(
      () => {
        const query = useComputedQuery(q.users, "list", {
          subscriptionMethod: "changes",
          mapper: append,
        });
        render(query.status);
        return query;
      },
      { wrapper },
    );

    await waitFor(
      () => expect(result.current.data?.map((u) => u.name)).toEqual(["Alice 2", "Change 2"]),
      SOCKETS,
    );
    expect([lists, streams]).toEqual([2, 2]);
  });

  it("asks again for an answer asked for before the stream reconnected", async () => {
    const { connected, report } = reconnection();
    answerFirst = connected;
    const q = makeCaller();
    const { result } = renderHook(
      () =>
        useComputedQuery(q.users, "list", {
          subscriptionMethod: "changes",
          mapper: append,
          onStreamStatusChange: report,
        }),
      { wrapper },
    );

    await waitFor(
      () => expect(result.current.data?.map((u) => u.name)).toEqual(["Alice 2", "Change 2"]),
      SOCKETS,
    );
    expect([lists, streams]).toEqual([2, 2]);
  });

  it("keeps its data and merges on when refetchOnStreamReconnect is false", async () => {
    const { rendered, render } = firstAnswer();
    dropFirst = rendered;
    const q = makeCaller();
    const { result } = renderHook(
      () => {
        const query = useComputedQuery(q.users, "list", {
          subscriptionMethod: "changes",
          mapper: append,
          refetchOnStreamReconnect: false,
        });
        render(query.status);
        return query;
      },
      { wrapper },
    );

    await waitFor(
      () =>
        expect(result.current.data?.map((u) => u.name)).toEqual([
          "Alice 1",
          "Change 1",
          "Change 2",
        ]),
      SOCKETS,
    );
    expect([lists, streams]).toEqual([1, 2]);
  });
});
