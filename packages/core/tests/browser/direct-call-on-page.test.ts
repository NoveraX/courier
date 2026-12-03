/**
 * A page's direct call, made with the core's modules as a page's bundle
 * has them. A page answers no call with a web `Response` — the proxy's
 * server does, and a server's caller that asks for one — so what builds one
 * is a server's module alone, and a page's call resolves with its data, or
 * fails with its failure as it happened, as the same call does on a
 * server: the upstream's error answer as an `HTTPError`, no answer as a
 * `NetworkError`, the schema's refusal as a `ValidationError`, and what a
 * middleware threw as it was. A context's `res`, which only a server's call
 * holds, changes nothing there.
 */
import { describe, expect, it, vi } from "vitest";

import { courier, defineApi } from "../../src/define/index";
import { HTTPError, NetworkError } from "../../src/errors";
import { ValidationError } from "../../src/validation";

vi.mock("../../src/utils/response-answer", () => import("../../src/browser/utils/response-answer"));
vi.mock("../../src/utils/failure-answer", () => import("../../src/browser/utils/failure-answer"));
vi.mock("../../src/utils/cache-headers", () => import("../../src/browser/utils/cache-headers"));

const { endpoint } = courier();

const refusing = {
  "~standard": {
    version: 1 as const,
    vendor: "test",
    validate: () => ({ issues: [{ message: "Expected a number", path: ["count"] }] }),
  },
};

function api(answer: () => Promise<Response>) {
  return defineApi({
    name: "shelf",
    baseURL: "https://api.example.test",
    fetch: answer,
    endpoints: {
      book: endpoint.get("book").response<{ id: number }>(),
      count: endpoint.get("count").response(refusing),
    },
  });
}

async function failureOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => undefined,
    (failure: unknown) => failure,
  );
}

describe("a page's direct call", () => {
  it("resolves with its data", async () => {
    const { createCaller } = await import("../../src/client/index");
    const client = createCaller(api(async () => Response.json({ id: 7 })));

    expect(await client.book()).toEqual({ id: 7 });
  });

  it("resolves with its data where its context holds a Response, which only a server's call does", async () => {
    const { createCaller } = await import("../../src/client/index");
    const client = createCaller(
      api(async () => Response.json({ id: 7 })),
      {
        context: { res: new Response() },
      },
    );

    expect(await client.book()).toEqual({ id: 7 });
  });

  it("fails with the upstream's error answer as an HTTPError", async () => {
    const { createCaller } = await import("../../src/client/index");
    const client = createCaller(api(async () => Response.json({ busy: true }, { status: 503 })));

    const failure = await failureOf(client.book());

    expect(failure).toBeInstanceOf(HTTPError);
    expect(failure).toMatchObject({ status: 503, data: { busy: true } });
  });

  it("fails with a NetworkError where no answer came", async () => {
    const { createCaller } = await import("../../src/client/index");
    const client = createCaller(
      api(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );

    expect(await failureOf(client.book())).toBeInstanceOf(NetworkError);
  });

  it("fails with the schema's refusal", async () => {
    const { createCaller } = await import("../../src/client/index");
    const client = createCaller(api(async () => Response.json({ count: "x" })));

    expect(await failureOf(client.count())).toBeInstanceOf(ValidationError);
  });

  it("fails with what its middleware threw, as it was", async () => {
    const { createCaller } = await import("../../src/client/index");
    const thrown = new Error("The middleware refused");
    const client = createCaller(
      defineApi({
        name: "shelf",
        baseURL: "https://api.example.test",
        fetch: async () => Response.json({ id: 7 }),
        middleware: [
          {
            name: "refuses",
            phase: "before",
            handler: () => {
              throw thrown;
            },
          },
        ],
        endpoints: { book: endpoint.get("book").response<{ id: number }>() },
      }),
      { context: { res: new Response() } },
    );

    expect(await failureOf(client.book())).toBe(thrown);
  });
});
