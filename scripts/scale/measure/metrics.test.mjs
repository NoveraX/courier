/**
 * What a scale measurement reports: each figure against its budget — at
 * most it, or at least it where more is better — percentiles of timed
 * samples, a report a line a figure, and a process's memory once V8 has
 * given back what a burst of work took.
 */
import { describe, expect, it } from "vitest";

import {
  measured,
  percentiles,
  report,
  runningResidentMb,
  settledResidentMb,
  statTicks,
  times,
} from "./metrics.mjs";

describe("a figure", () => {
  it("is within its budget at or under it, or at or over it where more is better", () => {
    expect(measured("mocks.p99", 10, "ms", 10).ok).toBe(true);
    expect(measured("mocks.p99", 10.01, "ms", 10).ok).toBe(false);
    expect(measured("mocks.rps", 2999, "req/s", 3000, { more: true }).ok).toBe(false);
    expect(measured("mocks.rps", 3000, "req/s", 3000, { more: true }).ok).toBe(true);
  });

  it("is reported to two decimals, its budget too, while it is judged unrounded", () => {
    const figure = measured("payload.attached", 4.006, "ms", 4.004999, { note: "1.77×" });

    expect(figure).toEqual({
      name: "payload.attached",
      value: 4.01,
      unit: "ms",
      budget: 4,
      ok: false,
      note: "1.77×",
    });
  });

  it("keeps a budget of no bound as it is", () => {
    expect(measured("fixture.files", 1420, "files", Number.POSITIVE_INFINITY)).toMatchObject({
      budget: Number.POSITIVE_INFINITY,
      ok: true,
    });
  });
});

describe("percentiles", () => {
  it("are read from the samples sorted, whatever order they came in", () => {
    const samples = Array.from({ length: 100 }, (_, at) => 100 - at);

    expect(percentiles(samples)).toMatchObject({ p50: 51, p95: 96, p99: 100, max: 100 });
    expect(percentiles([])).toMatchObject({ p50: 0, max: 0 });
  });
});

describe("the report", () => {
  it("has a line a figure, marked, with its budget and its note", () => {
    const text = report([measured("a", 1, "ms", 2), measured("bb", 3, "ms", 2, { note: "slow" })]);

    expect(text.split("\n")).toEqual([
      expect.stringMatching(/^✓ a\s+1 ms\s+budget 2$/),
      expect.stringMatching(/^✗ bb\s+3 ms\s+budget 2 {2}— slow$/),
    ]);
  });
});

describe("a process's processor time on Linux", () => {
  it("is its user and system ticks, read after a name that holds spaces and parentheses", () => {
    const stat =
      "4221 (MainThread (worker) 2) S 1 4221 4221 0 -1 4194560 9128 0 3 0 1500 237 4 9 20 0 11 0 8123 1103466496 52011";

    expect(statTicks(stat)).toBe(1737);
  });
});

describe("a multiple", () => {
  it("is one figure over another, to two decimals", () => {
    expect(times(1284.44, 1929)).toBe("0.67×");
    expect(times(30.63, 15.4)).toBe("1.99×");
  });
});

describe("a process's memory once a burst of work is over", () => {
  /* A process read every half second: its memory in megabytes and the processor time it has used,
     in seconds, as `series` gives them, the last reading for good. */
  function reading(series) {
    let tick = 0;
    const now = () => series[Math.min(tick, series.length - 1)] ?? [0, 0];
    return {
      read: () => now()[0],
      cpu: () => now()[1],
      sleep: async () => {
        tick++;
      },
      reads: () => tick + 1,
    };
  }

  /* Readings half a second apart: in each phase the process holds `mb` for `seconds`, using `share` of a core. */
  function phases(...list) {
    const series = [];
    let used = 0;
    for (const [mb, seconds, share] of list)
      for (let tick = 0; tick < seconds * 2; tick++) {
        used += share / 2;
        series.push([mb, used]);
      }
    return series;
  }

  it("is the lowest it falls to, once it has been quiet for eighteen seconds", async () => {
    const studio = reading(phases([363, 9, 0], [195, 1, 0], [196, 30, 0]));

    expect(await settledResidentMb(1, studio)).toEqual({
      mb: 195,
      rightAfterMb: 363,
      afterMs: 9_000,
    });
    expect(studio.reads()).toBe(55);
  });

  it("is what it held right after when it gives nothing back, read for eighteen seconds", async () => {
    const studio = reading(phases([600, 60, 0]));

    expect(await settledResidentMb(1, studio)).toEqual({ mb: 600, rightAfterMb: 600, afterMs: 0 });
    expect(studio.reads()).toBe(37);
  });

  it("waits for a process at work to go quiet, as V8 gives nothing back before", async () => {
    /* Studio on a Mac's slow cores held 272 MB after the load while it worked, and V8 gave the
       rest back in two collections once it stopped, 19.5 and 23 seconds after; here it works
       for twenty seconds. */
    const studio = reading(phases([272, 20, 0.5], [272, 3, 0], [244, 5, 0], [219, 40, 0]));

    expect(await settledResidentMb(1, studio)).toEqual({
      mb: 219,
      rightAfterMb: 272,
      afterMs: 28_000,
    });
    expect(studio.reads()).toBe(93);
  });

  it("is what V8 gives back a round of its clock later when the process works again after a first fall", async () => {
    /* Studio on a Mac after the load: 398 MB, 334 a second later, 363 from the fifth second as it
       works again, which puts V8's clock back, and 181 at the thirteenth. */
    const studio = reading(phases([398, 1, 0], [334, 4, 0], [363, 8, 0.4], [181, 30, 0]));

    expect(await settledResidentMb(1, studio)).toEqual({
      mb: 181,
      rightAfterMb: 398,
      afterMs: 13_000,
    });
    expect(studio.reads()).toBe(63);
  });

  it("waits while it gives memory back a little at a time, though no half second falls a megabyte", async () => {
    /* Half a megabyte every half second for thirty seconds, then nothing more. */
    const studio = reading([
      ...Array.from({ length: 60 }, (_, tick) => [300 - tick / 2, 0]),
      ...phases([270, 30, 0]),
    ]);

    expect(await settledResidentMb(1, studio)).toEqual({
      mb: 270,
      rightAfterMb: 300,
      afterMs: 30_000,
    });
    expect(studio.reads()).toBe(97);
  });

  it("is the lowest it came to in a minute when it never goes quiet", async () => {
    const studio = reading(Array.from({ length: 150 }, (_, at) => [500 - 2 * at, at / 4]));

    expect(await settledResidentMb(1, studio)).toEqual({
      mb: 260,
      rightAfterMb: 500,
      afterMs: 60_000,
    });
    expect(studio.reads()).toBe(121);
  });

  it("takes a megabyte either way, and a little work, for quiet", async () => {
    const studio = reading([
      [300, 0],
      [300.6, 0.02],
      [299.5, 0.04],
      [300.2, 0.05],
      [299.8, 0.07],
    ]);

    expect(await settledResidentMb(1, studio)).toEqual({
      mb: 299.5,
      rightAfterMb: 300,
      afterMs: 0,
    });
    expect(studio.reads()).toBe(37);
  });

  it("fails when the process ends before it settles", async () => {
    let reads = 0;
    const read = () => {
      reads++;
      if (reads > 4) throw new Error("Process 1 has ended");
      return 300;
    };

    await expect(
      settledResidentMb(1, { read, cpu: () => 0, sleep: async () => {} }),
    ).rejects.toThrow("Process 1 has ended");
  });
});

describe("a running process's memory", () => {
  /* ps answering for one process with `line`, or finding none, as for a process that has ended
     and been waited for: it exits with 1 and prints nothing. */
  const printing = (line) => () => line;
  const findingNone = () => {
    throw Object.assign(new Error("Command failed: ps -o stat=,rss= -p 7"), { status: 1 });
  };

  it("is what ps reads for it, in megabytes", () => {
    expect(runningResidentMb(7, { ps: printing("Ss      204800\n") })).toBe(200);
  });

  it("is refused once the process has ended, waited for or a zombie holding nothing", () => {
    expect(() => runningResidentMb(7, { ps: findingNone })).toThrow("Process 7 has ended");
    expect(() => runningResidentMb(7, { ps: printing("Z        0\n") })).toThrow(
      "Process 7 has ended",
    );
  });

  it("lets any other failure of ps through", () => {
    const failure = Object.assign(new Error("spawn ps ENOENT"), { code: "ENOENT" });
    const ps = () => {
      throw failure;
    };

    expect(() => runningResidentMb(7, { ps })).toThrow(failure);
  });
});
