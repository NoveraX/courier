import { createCaller, NetworkError, TimeoutError } from "@noverax/courier";
import { courier, defineApi, defineGroup } from "@noverax/courier/define";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MockServer } from "../../src/server/create-mock-server";
import { createMockServer } from "../../src/server/create-mock-server";

const { endpoint } = courier();

let server: MockServer;
let url: string;

/** A Courier client that reaches the mock through its proxy route */
function proxyRouteClient(timeout?: number) {
  const api = defineApi({
    baseURL: url,
    groups: {
      users: defineGroup({
        prefix: "api",
        endpoints: {
          getAll: endpoint.post("request?_s=api&_g=users&_m=getAll"),
        },
      }),
    },
  });
  const client = createCaller(api, { timeout });
  return () => client.users.getAll();
}

beforeAll(async () => {
  server = createMockServer({ port: 0, log: false });
  server.mock("users", "getAll").resolves(["alice"]);
  ({ url } = await server.start());
});

afterAll(async () => {
  await server.stop();
});

function call(signal?: AbortSignal): Promise<Response> {
  return fetch(`${url}/api/request?_s=api&_g=users&_m=getAll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
    signal: signal ?? null,
  });
}

/** Wait until the server has recorded the request that `run` made, and return that entry */
async function recordedAfter(run: () => Promise<unknown>) {
  const before = server.history.length;
  await run();
  await vi.waitFor(() => expect(server.history).toHaveLength(before + 1), { timeout: 1000 });
  return server.history.at(-1);
}

async function timed<TResult>(run: () => Promise<TResult>): Promise<[TResult, number]> {
  const start = performance.now();
  const result = await run();
  return [result, performance.now() - start];
}

describe("a timeout fault on the mock server", () => {
  it("holds the request for the configured timeout before answering", async () => {
    server.networkState.setConfig({ errorRate: 1, faultTypes: ["timeout"], timeout: 200 });

    const [response, elapsed] = await timed(() => call());

    expect(elapsed).toBeGreaterThanOrEqual(190);
    expect(response.status).toBe(408);
  });

  it("outlasts a client timeout shorter than its own, so the client's timeout fires", async () => {
    server.networkState.setConfig({ errorRate: 1, faultTypes: ["timeout"] });
    let error: unknown;

    await recordedAfter(async () => {
      error = await proxyRouteClient(150)().catch((caught: unknown) => caught);
    });

    expect(error).toBeInstanceOf(TimeoutError);
    expect(error).toMatchObject({ scope: "attempt", timeout: 150 });
  });

  it("stops holding a request whose client went away", async () => {
    server.networkState.setConfig({ errorRate: 1, faultTypes: ["timeout"] });
    const client = new AbortController();
    let heldFor = 0;
    /* The client gives up a tenth of a second after the mock takes its request in hand, timed
       from there, as the mock times the request: a timer the client starts before it sends the
       request also counts the request's way to the mock, which a busy runner makes longer than
       any margin. The mock has the request before the hook runs and lets it go only once the
       client has gone, so it holds it at least that long. */
    server.requestHooks.onStart = () => {
      const heldFrom = performance.now();
      setTimeout(() => {
        heldFor = performance.now() - heldFrom;
        client.abort();
      }, 100);
    };
    let outcome: unknown;

    try {
      const entry = await recordedAfter(async () => {
        outcome = await call(client.signal).catch((caught: unknown) => caught);
      });

      expect(outcome).toBe(client.signal.reason);
      expect(entry?.error?.message).toContain("Timeout");
      expect(entry?.duration).toBeGreaterThanOrEqual(heldFor);
      expect(entry?.duration).toBeLessThan(heldFor + 1_000);
    } finally {
      Reflect.deleteProperty(server.requestHooks, "onStart");
    }
  });
});

describe("a reset fault on the mock server", () => {
  it("drops the connection without an answer", async () => {
    server.networkState.setConfig({ errorRate: 1, faultTypes: ["reset"] });
    let error: unknown;

    const entry = await recordedAfter(async () => {
      error = await call().catch((caught: unknown) => caught);
    });

    expect(error).toBeInstanceOf(TypeError);
    expect(entry?.error?.message).toContain("Reset");
  });

  it("reaches a Courier client as a failure to get an answer, not as an HTTP status", async () => {
    server.networkState.setConfig({ errorRate: 1, faultTypes: ["reset"] });

    const error = await proxyRouteClient()().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NetworkError);
  });
});
