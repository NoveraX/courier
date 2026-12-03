/**
 * Tells GitHub what each page measured at start, as a notice on the run,
 * whether the page kept to its budget or not. The GitHub reporter tells of
 * failures alone, so a run that passed kept a page's measure to itself: a
 * budget could go up by its rule from what CI measured, and never come
 * down by it, where `check:browser` prints what each page measures on
 * every run.
 */
import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

/** The annotation a page's bundle check gives what it measured under. */
export const MEASURED = "measured at start";

/** A value written into a workflow command so that GitHub reads it back as written. */
function escaped(value: string, inProperty: boolean): string {
  const data = value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return inProperty ? data.replaceAll(":", "%3A").replaceAll(",", "%2C") : data;
}

export default class MeasuresReporter implements Reporter {
  readonly #write: (chunk: string) => void;

  constructor(options: { readonly write?: (chunk: string) => void } = {}) {
    this.#write = options.write ?? ((chunk) => process.stdout.write(chunk));
  }

  /* Its lines are commands GitHub reads, as the GitHub reporter's are, so Playwright still prints
     its own report of the run beside them. */
  printsToStdio(): boolean {
    return false;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    for (const { type, description } of result.annotations) {
      if (type !== MEASURED || description === undefined) continue;
      /* GitHub reads a command only at a line's start, and the dot reporter beside this one leaves
         its line open after a test's dot, as the GitHub reporter allows for before its own. */
      this.#write(
        `\n::notice title=${escaped(test.title, true)}::${escaped(description, false)}\n`,
      );
    }
  }
}
