/**
 * The time the test's thread spends at work, by the clock the system keeps
 * for it, in milliseconds: neither a pause the system takes from it nor the
 * suites run beside it count.
 *
 * @returns The thread's time so far
 * @example
 * ```ts
 * const started = threadTime();
 * readYaml(text);
 * const took = threadTime() - started;
 * ```
 */
export function threadTime(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

/**
 * The least time the thread's clock tells apart, in milliseconds. macOS
 * counts a thread's time as it runs: some hundredths of one. Linux counts a
 * running thread's at each tick of its scheduler, a millisecond or a few by
 * how the kernel was built; Windows at each tick of its clock, some 16 ms
 * apart, and reads it in whole milliseconds, so that one step reads 15 and
 * the next 16 — the longest of three is taken. A run the clock reads as
 * some time took more than that time less a step.
 *
 * @returns The clock's step
 * @example
 * ```ts
 * const step = threadClockStep(); // → some hundredths on macOS, 15 or 16 on Windows
 * ```
 */
export function threadClockStep(): number {
  let step = 0;
  for (let steps = 0; steps < 3; steps++) {
    const from = threadTime();
    let now = from;
    while (now === from) now = threadTime();
    step = Math.max(step, now - from);
  }
  return step;
}

/**
 * What a run spends all told, over the runs a measure takes, at the least:
 * a system that counts a thread's time by its clock's ticks, some 16 ms
 * apart on Windows, counts a short run as no time or a whole tick, and only
 * many of them as what they took.
 */
export const SPENT_MS = 200;

/**
 * What a run takes the thread, over runs taken until they spent
 * {@link SPENT_MS}: the average, which a run the clock read a tick short
 * moves by a part of a tick, where the least of a few runs would be that
 * run.
 *
 * @param run - The work, synchronous or not
 * @returns The thread's time of a run, in milliseconds
 * @example
 * ```ts
 * const ms = await threadTimeOf(() => replayToPage(socket, "events:replay", log));
 * ```
 */
export async function threadTimeOf(run: () => unknown): Promise<number> {
  let spent = 0;
  let counted = 0;
  while (spent < SPENT_MS) {
    const started = threadTime();
    await run();
    spent += threadTime() - started;
    counted += 1;
  }
  return spent / counted;
}

/**
 * What each of two runs takes the thread, over runs taken in turn until
 * each spent {@link SPENT_MS}: the one that spent less goes next, so a
 * stretch that slows the machine falls on both.
 *
 * @param first - One run, synchronous or not
 * @param second - The other
 * @returns The thread's time of a run of each, in milliseconds
 * @example
 * ```ts
 * const [shortTime, longTime] = await threadTimeOfEach(() => readYaml(short), () => readYaml(long));
 * expect(longTime / shortTime).toBeLessThan(24);
 * ```
 */
export async function threadTimeOfEach(
  first: () => unknown,
  second: () => unknown,
): Promise<[number, number]> {
  const runs = [first, second] as const;
  const spent: [number, number] = [0, 0];
  const counted: [number, number] = [0, 0];
  while (Math.min(...spent) < SPENT_MS) {
    const at = spent[0] <= spent[1] ? 0 : 1;
    const started = threadTime();
    await runs[at]();
    spent[at] += threadTime() - started;
    counted[at] += 1;
  }
  return [spent[0] / counted[0], spent[1] / counted[1]];
}
