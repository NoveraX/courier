/**
 * What a scale measurement reports: each figure with its unit and the
 * budget it must stay within, percentiles of timed samples, the memory and
 * processor time of a process with every process it started, and a
 * process's memory once V8 has given back what a burst of work took.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { platform } from "node:os";

/** @typedef {{ name: string, value: number, unit: string, budget: number, ok: boolean, note?: string }} Measured */

/**
 * A figure and whether it stays within its budget: at most the budget, or
 * at least it for a figure where more is better.
 *
 * @param {string} name - What was measured: `mock.p99`
 * @param {number} value - The figure
 * @param {string} unit - Its unit: `ms`, `MB`, `req/s`
 * @param {number} budget - The most it may be, or the least for `more`
 * @param {{ more?: boolean, note?: string }} [options] - Whether more is better, and a note for the report
 * @returns {Measured} The figure, checked
 * @example
 * ```js
 * measured("mock.p99", 3.2, "ms", 10);
 * ```
 */
export function measured(name, value, unit, budget, { more = false, note } = {}) {
  const round = (figure) => (Number.isFinite(figure) ? Math.round(figure * 100) / 100 : figure);
  return {
    name,
    value: round(value),
    unit,
    budget: round(budget),
    ok: more ? value >= budget : value <= budget,
    ...(note && { note }),
  };
}

/**
 * One figure as a multiple of another, for a report's note.
 *
 * @param {number} figure - The figure
 * @param {number} of - What it is set against
 * @returns {string} The multiple, two decimals: `0.67×`
 * @example
 * ```js
 * times(1284, 1929); // "0.67×"
 * ```
 */
export function times(figure, of) {
  return `${(figure / of).toFixed(2)}×`;
}

/**
 * Percentiles of timed samples.
 *
 * @param {readonly number[]} samples - The samples
 * @returns {{ p50: number, p95: number, p99: number, max: number, mean: number }} The percentiles
 * @example
 * ```js
 * percentiles([1, 2, 3]).p50; // 2
 * ```
 */
export function percentiles(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
  const mean = sorted.reduce((sum, value) => sum + value, 0) / Math.max(1, sorted.length);
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) ?? 0, mean };
}

/**
 * A process and every process it started, by their ids.
 *
 * @param {number} pid - The process
 * @returns {number[]} Its id and its descendants'
 * @example
 * ```js
 * treeOf(studio.pid);
 * ```
 */
export function treeOf(pid) {
  const table = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  const tree = [pid];
  for (let index = 0; index < tree.length; index++) {
    for (const [child, parent] of table)
      if (parent === tree[index] && child !== undefined) tree.push(child);
  }
  return tree;
}

/**
 * The resident memory of processes, together.
 *
 * @param {readonly number[]} pids - The processes
 * @returns {number} Megabytes
 * @example
 * ```js
 * residentMb(treeOf(studio.pid));
 * ```
 */
export function residentMb(pids) {
  const out = execFileSync("ps", ["-o", "rss=", "-p", pids.join(",")], { encoding: "utf8" });
  return (
    out
      .trim()
      .split("\n")
      .reduce((sum, line) => sum + Number(line.trim() || 0), 0) / 1024
  );
}

/**
 * A process's resident memory once V8 has given back what a burst of work
 * took. V8 keeps the young generation it grew during the work, and the old
 * generation's garbage, until its memory reducer, whose clock comes round
 * every eight seconds, finds the process allocating little, and then gives
 * them back in a collection or two: read right after the work, a process's
 * memory is how far that clock had run, which whatever the process did
 * before decides, and a process still at work gives nothing back. It is read
 * every half second from the end of the work, with the processor time the
 * process uses, until for `quietMs` — two rounds of that clock and more — it
 * has stayed within a megabyte of what it held as that time began, however
 * little it gives back at a time, and used no more than `busyShare` of a core
 * in any half second; for at most `mostMs`. A process that ends meanwhile has
 * no such figure, and fails the measurement.
 *
 * @param {number} pid - The process
 * @param {{ quietMs?: number, mostMs?: number, everyMs?: number, busyShare?: number, read?: (pid: number) => number, cpu?: (pid: number) => number, sleep?: (ms: number) => Promise<void> }} [options] - How long it must stay quiet, how long to wait at most, how often to read it and what share of a core is work; how to read its memory and its processor time and how to wait, for a test
 * @returns {Promise<{ mb: number, rightAfterMb: number, afterMs: number }>} The lowest reading in megabytes, the first, and how long after the first it last fell more than a megabyte below what it held as its quiet began
 * @throws {Error} When the process ends before its memory settles
 * @example
 * ```js
 * await settledResidentMb(studio.pid); // { mb: 195.4, rightAfterMb: 363.4, afterMs: 9000 }
 * ```
 */
export async function settledResidentMb(
  pid,
  {
    quietMs = 18_000,
    mostMs = 60_000,
    everyMs = 500,
    busyShare = 0.2,
    read = (one) => runningResidentMb(one),
    cpu = (one) => cpuSeconds([one]),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  const rightAfterMb = read(pid);
  let mb = rightAfterMb;
  let quietMb = rightAfterMb;
  let used = cpu(pid);
  let afterMs = 0;
  let quietFrom = 0;
  for (let at = everyMs; at <= mostMs; at += everyMs) {
    await sleep(everyMs);
    const now = read(pid);
    const usedNow = cpu(pid);
    /* A megabyte either way is the process's own bookkeeping, not memory given back, and what
       is given back a little at a time adds up: a fall is counted from what the process held as
       its quiet began. What is given back may be followed by more, a round of the clock later. */
    const fell = now < quietMb - 1;
    /* A process at work allocates, and V8 waits for it to stop before it gives anything back. */
    const busy = usedNow - used > (busyShare * everyMs) / 1000;
    if (fell) afterMs = at;
    if (fell || busy) {
      quietFrom = at;
      quietMb = now;
    }
    used = usedNow;
    mb = Math.min(mb, now);
    if (at - quietFrom >= quietMs) break;
  }
  return { mb, rightAfterMb, afterMs };
}

/**
 * The resident memory of a process that is still running. `ps` finds no
 * process once one has ended and been waited for, and before that shows it
 * holding nothing, a zombie: neither is a figure of what it holds.
 *
 * @param {number} pid - The process
 * @param {{ ps?: (args: string[]) => string }} [options] - How to run `ps` and read what it prints, for a test
 * @returns {number} Megabytes
 * @throws {Error} When the process has ended
 * @example
 * ```js
 * runningResidentMb(studio.pid); // 204.6
 * ```
 */
export function runningResidentMb(
  pid,
  { ps = (args) => execFileSync("ps", args, { encoding: "utf8" }) } = {},
) {
  let line = "";
  try {
    line = ps(["-o", "stat=,rss=", "-p", String(pid)]).trim();
  } catch (error) {
    /* ps exits with 1, and prints nothing, when it finds no such process. */
    if (error?.status !== 1) throw error;
  }
  const [state = "", rss] = line.split(/\s+/);
  if (rss === undefined || state.startsWith("Z")) throw new Error(`Process ${pid} has ended`);
  return Number(rss) / 1024;
}

/**
 * The processor time processes have used so far, together, in seconds.
 *
 * @param {readonly number[]} pids - The processes
 * @returns {number} Seconds of processor time
 * @example
 * ```js
 * const before = cpuSeconds(tree); // … later, the difference over the wall time is the load
 * ```
 */
export function cpuSeconds(pids) {
  if (platform() === "linux") return pids.reduce((sum, pid) => sum + linuxCpuSeconds(pid), 0);
  const out = execFileSync("ps", ["-o", "time=", "-p", pids.join(",")], { encoding: "utf8" });
  return out
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/[:.]/).map(Number))
    .reduce(
      (sum, [minutes = 0, seconds = 0, hundredths = 0]) =>
        sum + minutes * 60 + seconds + hundredths / 100,
      0,
    );
}

let clockTicks = 0;

/* Linux's ps prints whole seconds as hours, minutes and seconds, too coarse
   for a process at rest and not the minutes and hundredths macOS prints: the
   kernel's own count, in clock ticks, is read instead. */
function linuxCpuSeconds(pid) {
  clockTicks ||= Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
  let stat;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    /* A process of the tree that ended since it was read has no time left to add. */
    return 0;
  }
  return statTicks(stat) / clockTicks;
}

/**
 * The processor time a line of Linux's `/proc/<pid>/stat` holds: user and
 * system, in clock ticks.
 *
 * @param {string} stat - The line
 * @returns {number} Clock ticks
 * @example
 * ```js
 * statTicks("4221 (node) S 1 4221 4221 0 -1 4194560 9 0 0 0 150 37 0 0 20 0 11 0"); // 187
 * ```
 */
export function statTicks(stat) {
  /* The fields after the name, which may hold spaces and parentheses, from the state on: user and system time are the 12th and 13th. */
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return Number(fields[11]) + Number(fields[12]);
}

/**
 * The report of a run: one line per figure, with its budget and a mark.
 *
 * @param {readonly Measured[]} results - The figures
 * @returns {string} The report
 * @example
 * ```js
 * console.log(report(results));
 * ```
 */
export function report(results) {
  const width = Math.max(...results.map((each) => each.name.length));
  return results
    .map(
      (each) =>
        `${each.ok ? "✓" : "✗"} ${each.name.padEnd(width)}  ${String(each.value).padStart(10)} ${each.unit.padEnd(6)} budget ${each.budget}${each.note ? `  — ${each.note}` : ""}`,
    )
    .join("\n");
}
