/**
 * What each page measured at start, told to GitHub as a notice on the run
 * whether the page kept to its budget or not. The GitHub reporter tells of
 * failures alone, so a run that passed kept a page's measure to itself: a
 * budget could go up by its rule from what CI measured, never come down by
 * it. GitHub reads a command only at a line's start, and the dot reporter
 * Playwright prints beside this one leaves a line open after each test.
 */
import type { TestCase, TestResult } from "@playwright/test/reporter";
import { describe, expect, it } from "vitest";

import MeasuresReporter, { MEASURED } from "./measures-reporter";

const TITLE = "direct caller: a page loads within its budget at start";
const MEASURE =
  "direct caller: webpack of next@16.4.5, 78.2 KiB, 28.6 KiB gzipped at start — 80093 and 29251 bytes (budget 82.8, 29.5)";
const NOTICE = `::notice title=direct caller%3A a page loads within its budget at start::${MEASURE}`;

function told(
  status: TestResult["status"],
  annotations: TestResult["annotations"],
  title = TITLE,
): string {
  let written = "";
  const reporter = new MeasuresReporter({
    write: (chunk) => {
      written += chunk;
    },
  });
  reporter.onTestEnd({ title } as TestCase, { status, annotations } as TestResult);
  return written;
}

describe("the measures reporter", () => {
  it("tells GitHub what a page that kept to its budget measured", () => {
    expect(told("passed", [{ type: MEASURED, description: MEASURE }])).toBe(`\n${NOTICE}\n`);
  });

  it("tells it what a page past its budget measured too", () => {
    expect(told("failed", [{ type: MEASURED, description: MEASURE }])).toBe(`\n${NOTICE}\n`);
  });

  it("writes each notice on a line of its own, where the dot reporter left one open", () => {
    const log = `·${told("passed", [{ type: MEASURED, description: MEASURE }])}·`;

    expect(log.split("\n")).toEqual(["·", NOTICE, "·"]);
  });

  it("leaves a test's other annotations, and a test that measured nothing, alone", () => {
    expect(
      told("skipped", [
        { type: "skip", description: "read once, by the first browser" },
        { type: MEASURED },
      ]),
    ).toBe("");
  });

  it("writes what GitHub reads as its own markers so that it reads them back as written", () => {
    expect(
      told("passed", [{ type: MEASURED, description: "100% of it,\nall: in\r" }], "a, b: c%"),
    ).toBe("\n::notice title=a%2C b%3A c%25::100%25 of it,%0Aall: in%0D\n");
  });

  it("leaves Playwright to print its own report beside the notices", () => {
    expect(new MeasuresReporter().printsToStdio()).toBe(false);
  });
});
