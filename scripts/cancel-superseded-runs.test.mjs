/**
 * Tests for `scripts/cancel-superseded-runs.mjs`, with which each run of master
 * cancels the older runs whose release has not started. GitHub is a stand-in:
 * master's runs, each run's jobs a page at a time with the next page's link,
 * and the cancel it answers.
 */

import { describe, expect, it } from "vitest";

import {
  cancelSupersededRuns,
  gitHubApi,
  nextLink,
  pauseBefore,
} from "./cancel-superseded-runs.mjs";

const API = "https://api.github.com";
const REPO = "acme/courier";
const RUNS = "https://github.com/acme/courier/actions/runs";
const NOW = Date.parse("2026-12-05T01:00:00Z");
const THIS_RUN = 500;

/** A run of the workflow on master, as GitHub lists it. */
function run(id, status = "in_progress", event = "push") {
  return { id, status, event };
}

/** A run's jobs: `count` checks, then the release in the state given, if any. */
function jobs(count, release) {
  const checks = Array.from({ length: count }, (_, i) => ({
    name: `check ${i}`,
    status: "completed",
  }));
  return release ? [...checks, { name: "release", status: release }] : checks;
}

/** An answer with a JSON body. */
function json(body, init = {}) {
  return new Response(body === null ? null : JSON.stringify(body), init);
}

/**
 * GitHub's API as the script sees it: `runs` are master's runs, `jobsOf` each
 * run's jobs and `ended` the runs that ended after they were listed. `faults`
 * are answered first, in turn, to the requests they match: a status with its
 * headers, or an Error, thrown as fetch throws for a dropped connection.
 */
function fakeGitHub({ runs = [], jobsOf = {}, ended = [], faults = [] }) {
  const requests = [];
  const queued = faults.map(([pattern, ...answers]) => ({ pattern, answers }));
  /** @type {typeof fetch} */
  const fetch = async (input, init = {}) => {
    const line = `${init.method} ${String(input).slice(API.length)}`;
    requests.push(line);
    const fault = queued.find(({ pattern, answers }) => answers.length > 0 && pattern.test(line));
    if (fault) {
      const answer = fault.answers.shift();
      if (answer instanceof Error) throw answer;
      return json({ message: "fault" }, answer);
    }
    let match = /\/actions\/runs\/(\d+)\/jobs\?per_page=(\d+)(?:&page=(\d+))?$/.exec(line);
    if (match) {
      const [id, perPage, page] = [match[1], match[2], match[3] ?? "1"].map(Number);
      const all = jobsOf[id] ?? [];
      const headers = {};
      if (page * perPage < all.length) {
        headers.link = `<${API}/repos/${REPO}/actions/runs/${id}/jobs?per_page=${perPage}&page=${page + 1}>; rel="next"`;
      }
      return json(
        { total_count: all.length, jobs: all.slice((page - 1) * perPage, page * perPage) },
        { headers },
      );
    }
    if (/^GET \/repos\/acme\/courier\/actions\/workflows\/ci\.yml\/runs\?/.test(line)) {
      return json({ total_count: runs.length, workflow_runs: runs });
    }
    match = /^POST \/repos\/acme\/courier\/actions\/runs\/(\d+)\/cancel$/.exec(line);
    if (match) return json(null, { status: ended.includes(Number(match[1])) ? 409 : 202 });
    match = /^GET \/repos\/acme\/courier\/actions\/runs\/(\d+)$/.exec(line);
    if (match) {
      const id = Number(match[1]);
      return json({ id, status: ended.includes(id) ? "completed" : "in_progress" });
    }
    return json({ message: "Not Found" }, { status: 404 });
  };
  return { fetch, requests };
}

/** Runs the script's work as run 500 of master does, over a stand-in for GitHub. */
async function supersede(github, { dryRun = false } = {}) {
  const lines = [];
  const waits = [];
  const api = gitHubApi({
    token: "token",
    apiUrl: API,
    fetch: github.fetch,
    wait: async (ms) => {
      waits.push(ms);
    },
    now: () => NOW,
  });
  let error;
  try {
    await cancelSupersededRuns({
      api,
      repository: REPO,
      runId: THIS_RUN,
      workflow: "ci.yml",
      serverUrl: "https://github.com",
      now: NOW,
      dryRun,
      log: (line) => lines.push(line),
    });
  } catch (caught) {
    error = caught;
  }
  return { lines, waits, error, requests: github.requests };
}

describe("cancelSupersededRuns", () => {
  it("cancels each older run of master whose release waits for approval or has not been created", async () => {
    const github = fakeGitHub({
      runs: [
        run(501),
        run(400, "waiting"),
        run(300),
        run(200, "completed"),
        run(100, "in_progress", "pull_request"),
      ],
      jobsOf: { 400: jobs(72, "waiting"), 300: jobs(10) },
    });

    const { lines, error, requests } = await supersede(github);

    expect(error).toBeUndefined();
    expect(lines).toEqual([
      `Cancelled ${RUNS}/400, whose release was waiting`,
      `Cancelled ${RUNS}/300, whose release was not created yet`,
    ]);
    expect(requests.filter((line) => /runs\/(501|200|100)\//.test(line))).toEqual([]);
  });

  it("leaves a run whose release has started to finish it", async () => {
    const github = fakeGitHub({
      runs: [run(400), run(300)],
      jobsOf: { 400: jobs(5, "in_progress"), 300: jobs(5, "completed") },
    });

    const { lines, requests } = await supersede(github);

    expect(lines).toEqual([
      `Left ${RUNS}/400 to finish its release`,
      `Left ${RUNS}/300 to finish its release`,
    ]);
    expect(requests.filter((line) => line.startsWith("POST"))).toEqual([]);
  });

  it("reads a run's jobs twenty at a time, following each page's next link to the release", async () => {
    const github = fakeGitHub({ runs: [run(400)], jobsOf: { 400: jobs(72, "in_progress") } });

    const { lines, requests } = await supersede(github);

    expect(requests.filter((line) => line.includes("/jobs"))).toEqual([
      "GET /repos/acme/courier/actions/runs/400/jobs?per_page=20",
      "GET /repos/acme/courier/actions/runs/400/jobs?per_page=20&page=2",
      "GET /repos/acme/courier/actions/runs/400/jobs?per_page=20&page=3",
      "GET /repos/acme/courier/actions/runs/400/jobs?per_page=20&page=4",
    ]);
    expect(lines).toEqual([`Left ${RUNS}/400 to finish its release`]);
  });

  it("lists master's runs begun within the 35 days GitHub lets a run last", async () => {
    const { requests } = await supersede(fakeGitHub({}));

    expect(requests).toEqual([
      "GET /repos/acme/courier/actions/workflows/ci.yml/runs?branch=master&created=%3E%3D2026-10-31&per_page=100",
    ]);
  });

  it("takes a run that ended between the list and the cancel for one left alone", async () => {
    const github = fakeGitHub({
      runs: [run(400)],
      jobsOf: { 400: jobs(3, "waiting") },
      ended: [400],
    });

    const { lines, error } = await supersede(github);

    expect(error).toBeUndefined();
    expect(lines).toEqual([`Left ${RUNS}/400, which ended meanwhile`]);
  });

  it("names a run GitHub will not cancel while it goes on, and still cancels the others", async () => {
    const github = fakeGitHub({
      runs: [run(400), run(300)],
      jobsOf: { 400: jobs(3, "waiting"), 300: jobs(3, "waiting") },
      faults: [[/^POST .*\/400\/cancel$/, { status: 409 }]],
    });

    const { lines, error } = await supersede(github);

    expect(error?.message).toBe(
      `${RUNS}/400 was not cancelled: POST /repos/acme/courier/actions/runs/400/cancel answered 409: fault`,
    );
    expect(lines).toEqual([`Cancelled ${RUNS}/300, whose release was waiting`]);
  });

  it("says in a dry run what it would cancel, and cancels nothing", async () => {
    const github = fakeGitHub({ runs: [run(400)], jobsOf: { 400: jobs(3, "waiting") } });

    const { lines, requests } = await supersede(github, { dryRun: true });

    expect(lines).toEqual([`Would cancel ${RUNS}/400, whose release is waiting`]);
    expect(requests.filter((line) => line.startsWith("POST"))).toEqual([]);
  });
});

describe("gitHubApi", () => {
  it("tries a request GitHub answered with a 5xx, or dropped, again after 10 and 30 seconds", async () => {
    const github = fakeGitHub({
      runs: [run(400)],
      jobsOf: { 400: jobs(3, "waiting") },
      faults: [
        [
          /\/jobs/,
          { status: 502 },
          new TypeError("fetch failed", { cause: new Error("ECONNRESET") }),
        ],
      ],
    });

    const { lines, waits, error } = await supersede(github);

    expect(error).toBeUndefined();
    expect(waits).toEqual([10_000, 30_000]);
    expect(lines).toEqual([`Cancelled ${RUNS}/400, whose release was waiting`]);
  });

  it("gives up after the third attempt with GitHub's answer, and cancels nothing it could not read", async () => {
    const github = fakeGitHub({
      runs: [run(400)],
      jobsOf: { 400: jobs(3, "waiting") },
      faults: [[/\/jobs/, { status: 502 }, { status: 502 }, { status: 502 }]],
    });

    const { waits, error, requests } = await supersede(github);

    expect(waits).toEqual([10_000, 30_000]);
    expect(requests.filter((line) => line.includes("/jobs"))).toHaveLength(3);
    expect(error?.message).toBe(
      "GET /repos/acme/courier/actions/runs/400/jobs?per_page=20 answered 502: fault",
    );
    expect(requests.filter((line) => line.startsWith("POST"))).toEqual([]);
  });

  it("gives up on a dropped request after the third attempt, with the cause fetch gives", async () => {
    const dropped = new TypeError("fetch failed", { cause: new Error("ECONNRESET") });
    const github = fakeGitHub({ faults: [[/\/runs\?/, dropped, dropped, dropped]] });

    const { waits, error } = await supersede(github);

    expect(waits).toEqual([10_000, 30_000]);
    expect(github.requests).toHaveLength(3);
    expect(error?.message).toMatch(
      /^GET https:\/\/api\.github\.com\/.+\/runs\?.+: fetch failed \(ECONNRESET\)$/,
    );
  });

  it("fails at once on an answer that trying again would not change", async () => {
    for (const status of [401, 403, 404, 422]) {
      const github = fakeGitHub({ faults: [[/\/runs\?/, { status }]] });

      const { waits, error } = await supersede(github);

      expect(waits).toEqual([]);
      expect(error?.message).toContain(`answered ${status}`);
    }
  });

  it("sends the token to the API alone, whatever a link names", async () => {
    const api = gitHubApi({ token: "token", apiUrl: API, fetch: fakeGitHub({}).fetch });

    await expect(api.get("https://example.com/repos")).rejects.toThrow(
      "https://example.com/repos is not under https://api.github.com",
    );
  });
});

describe("pauseBefore", () => {
  /** An answer's status and headers, as GitHub gives them. */
  const answer = (status, headers = {}) => ({ status, headers: new Headers(headers) });
  const reset = String(NOW / 1000 + 45);

  it("waits out a rate limit as GitHub asks: its retry-after, else the reset, else a minute", () => {
    expect(pauseBefore(answer(429, { "retry-after": "7" }), 0, NOW)).toBe(7_000);
    expect(pauseBefore(answer(403, { "retry-after": "20" }), 0, NOW)).toBe(20_000);
    expect(
      pauseBefore(
        answer(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }),
        0,
        NOW,
      ),
    ).toBe(45_000);
    expect(pauseBefore(answer(429), 0, NOW)).toBe(60_000);
  });

  it("tries a 5xx again after the next pause, until the attempts are spent", () => {
    expect(pauseBefore(answer(502), 0, NOW)).toBe(10_000);
    expect(pauseBefore(answer(503), 1, NOW)).toBe(30_000);
    expect(pauseBefore(answer(502), 2, NOW)).toBeUndefined();
  });

  it("leaves a refusal that is no rate limit, and a limit that holds longer than the job may wait", () => {
    expect(pauseBefore(answer(403), 0, NOW)).toBeUndefined();
    expect(pauseBefore(answer(429, { "retry-after": "600" }), 0, NOW)).toBeUndefined();
  });
});

describe("nextLink", () => {
  it("finds the next page among GitHub's links, and none on the last page", () => {
    expect(nextLink(`<${API}/x?page=2>; rel="next", <${API}/x?page=4>; rel="last"`)).toBe(
      `${API}/x?page=2`,
    );
    expect(
      nextLink(`<${API}/x?page=3>; rel="prev", <${API}/x?page=1>; rel="first"`),
    ).toBeUndefined();
    expect(nextLink(null)).toBeUndefined();
  });
});
