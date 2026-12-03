/**
 * How long a proxy's answer keeps, and to whom it belongs, as a page's
 * bundle has it: nothing to say. Only the proxy's server answers a page's
 * call with a `Response` a shared cache may keep, and a page answers none,
 * so its bundle takes a stand-in that leaves an answer's headers alone,
 * where the server's module tells a CDN how long it keeps the answer.
 */
import { describe, expect, it } from "vitest";
import * as Browser from "../../../src/browser/utils/cache-headers";
import type { SchemaMetadata } from "../../../src/define/endpoint-schema";
import * as Server from "../../../src/utils/cache-headers";

const schema = { type: "query", cache: { revalidate: 60, tags: ["books"] } } as SchemaMetadata;

describe("an answer's headers for shared caches, in a page", () => {
  it("are left alone, where the server's module names how long the answer keeps", () => {
    const served = new Response("{}");
    const onPage = new Response("{}");

    Server.applyCacheHeaders(served, schema, new Headers(), new Request("https://app.test/api"));
    Browser.applyCacheHeaders(onPage, schema, new Headers(), new Request("https://app.test/api"));

    expect(served.headers.get("cache-control")).toBe("s-maxage=60, stale-while-revalidate");
    expect(served.headers.get("x-courier-tags")).toBe("books");
    expect([...onPage.headers.keys()]).toEqual(["content-type"]);
  });

  it("stands where the server's module does", () => {
    const standIn: typeof Server = Browser;

    expect(standIn.applyCacheHeaders).toBeTypeOf("function");
  });
});
