/**
 * A page answers no call with a web `Response`: the proxy's answers come
 * from its server, and a server's caller asks for one by the `res` of its
 * call's context. A page's call resolves with its data, or fails with its
 * failure, as a direct caller's does, whatever its context holds. A page's
 * bundle takes a stand-in that builds no `Response`, where the server's
 * module builds the proxy's.
 */
import { describe, expect, it } from "vitest";

import * as Browser from "../../../src/browser/utils/response-answer";
import * as Server from "../../../src/utils/response-answer";

const answer = { status: 200, headers: new Headers(), data: { id: 1 }, rawData: false };

describe("a call's answer as a Response, in a page", () => {
  it("is never one, where the server's module answers a context's Response with one", async () => {
    const context = { res: new Response() };

    const sent = Server.responseAnswer(context, answer);
    expect(Server.answersWithResponse(context)).toBe(true);
    expect(sent).toBeInstanceOf(Response);
    expect(await sent?.json()).toEqual({ id: 1 });
    expect(Browser.answersWithResponse(context)).toBe(false);
    expect(Browser.responseAnswer(context, answer)).toBeUndefined();
  });

  it("is none for a call whose context holds no Response, in either", () => {
    expect(Server.answersWithResponse(undefined)).toBe(false);
    expect(Server.responseAnswer({}, answer)).toBeUndefined();
    expect(Browser.responseAnswer(undefined, answer)).toBeUndefined();
  });

  it("stands where the server's module does", () => {
    const standIn: typeof Server = Browser;

    expect(standIn.responseAnswer).toBeTypeOf("function");
  });
});
