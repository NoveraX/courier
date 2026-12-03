/**
 * The answer a server gives a call that failed — the status the proxy
 * sends a page, a `Response` for a server's caller that asked for one — as
 * a page's bundle has it: none. A page's call fails with its failure as it
 * happened, the upstream's error answer as an `HTTPError`, so nothing of a
 * page asks for this; should anything, the call fails with its failure.
 */
import { describe, expect, it } from "vitest";
import * as Browser from "../../../src/browser/utils/failure-answer";
import { HTTPError } from "../../../src/errors";
import * as Server from "../../../src/utils/failure-answer";

const failure = new HTTPError({ status: 503, headers: new Headers(), data: { busy: true } });

describe("the answer a failed call is given, in a page", () => {
  it("is none: the call fails with its failure, where the server answers the proxy's with its status", async () => {
    const proxied = { proxyMethod: "POST" as const, res: new Response() };

    const sent = Server.failureAnswer(failure, {
      requestId: "r",
      dt: {},
      rawData: false,
      context: proxied,
    });
    expect(sent).toBeInstanceOf(Response);
    expect((sent as Response).status).toBe(503);
    expect(await (sent as Response).json()).toEqual({ busy: true });
    expect(() =>
      Browser.failureAnswer(failure, { requestId: "r", dt: {}, rawData: false, context: proxied }),
    ).toThrow(failure);
  });

  it("stands where the server's module does", () => {
    const standIn: typeof Server = Browser;

    expect(standIn.failureAnswer).toBeTypeOf("function");
  });
});
