#!/usr/bin/env node
/// <reference types="node" />
/**
 * Cancel the runs of master that a newer run has superseded.
 *
 * A release is cut from master's newest commit only, so an older run of master
 * has nothing left to release once a newer commit lands: each run of master
 * cancels the older ones still checking or waiting for their release to be
 * approved. One whose release has started is left to finish it.
 *
 *   node scripts/cancel-superseded-runs.mjs [--dry-run]
 *
 * It reads GITHUB_TOKEN, which may cancel the repository's runs, and the
 * variables every run of GitHub Actions has: GITHUB_REPOSITORY, GITHUB_RUN_ID,
 * GITHUB_WORKFLOW_REF, GITHUB_API_URL and GITHUB_SERVER_URL. With --dry-run it
 * says what it would cancel, and cancels nothing.
 *
 * GitHub builds the job list of a run whose failed jobs were re-run slowly, near
 * a fifth of a second a job, and answers a page that takes it more than about
 * ten seconds with a 502: a page of 100 jobs of such a run never comes. The jobs
 * are read twenty at a time, a page GitHub builds in about four seconds. A
 * request GitHub could not answer, with a 5xx or a dropped connection, is tried
 * again 10 and then 30 seconds later; one a rate limit holds, once the time
 * GitHub names has passed, if the job can wait that long.
 *
 * Exits 1 when an older run could not be read or cancelled.
 */

import { argv, env, exit } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

/* The branch whose runs release, and the job that releases, named by its key. */
const BRANCH = "master";
const RELEASE_JOB = "release";
/* A release job in either state has started, and is left to finish. */
const STARTED = new Set(["in_progress", "completed"]);
/* Jobs a page: GitHub builds twenty of a re-run's in about four seconds. */
const JOBS_PER_PAGE = 20;
/* GitHub cancels a run 35 days after it began, its wait for approval included. */
const RUN_LIFETIME_DAYS = 35;
/* The pauses before the second and the third attempt at a request. */
const PAUSES = [10_000, 30_000];
/* The longest a rate limit may hold a request: the job has five minutes in all. */
const LONGEST_WAIT = 60_000;
/* A request with no answer by then is taken for a dropped one. */
const REQUEST_TIMEOUT = 30_000;

/**
 * @typedef {object} Answer
 * @property {number} status - The HTTP status GitHub answered with
 * @property {Headers} headers - The answer's headers
 * @property {any} body - The answer's JSON, its text when it is not JSON, or null when empty
 */

/**
 * How long to wait before a request is tried again, or undefined when trying
 * again would not help: GitHub's answer stands, the attempts are spent, or a
 * rate limit holds the request longer than the job may wait. A rate limit is
 * waited out as GitHub asks: for its retry-after, else until the exhausted
 * limit resets, else a minute.
 *
 * @param {Pick<Answer, "status" | "headers">} answer - GitHub's answer to the attempt
 * @param {number} attempt - The attempt answered, from 0
 * @param {number} now - The time, in ms since the epoch
 * @returns {number | undefined} The pause in ms
 * @example
 * ```js
 * pauseBefore({ status: 502, headers: new Headers() }, 0, Date.now()); // → 10000
 * pauseBefore({ status: 404, headers: new Headers() }, 0, Date.now()); // → undefined
 * ```
 */
export function pauseBefore({ status, headers }, attempt, now) {
  if (attempt >= PAUSES.length) return undefined;
  const retryAfter = Number(headers.get("retry-after") ?? Number.NaN);
  const exhausted = headers.get("x-ratelimit-remaining") === "0";
  const limited = status === 429 || (status === 403 && (exhausted || Number.isFinite(retryAfter)));
  if (!limited && status < 500) return undefined;
  let pause = PAUSES[attempt] ?? 0;
  if (Number.isFinite(retryAfter)) pause = retryAfter * 1000;
  else if (exhausted) pause = Number(headers.get("x-ratelimit-reset")) * 1000 - now;
  else if (limited) pause = 60_000;
  return pause <= LONGEST_WAIT ? Math.max(pause, 0) : undefined;
}

/**
 * The next page a Link header names, or undefined on the last page.
 *
 * @param {string | null} link - The header's value
 * @returns {string | undefined}
 */
export function nextLink(link) {
  return link?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
}

/**
 * GitHub's REST API, trying each request GitHub could not answer again.
 *
 * @param {object} options
 * @param {string} options.token - A token that may read and cancel the repository's runs
 * @param {string} options.apiUrl - The API's address, GITHUB_API_URL in a run
 * @param {typeof fetch} [options.fetch] - Sends a request; a test passes its own
 * @param {(ms: number) => Promise<unknown>} [options.wait] - Waits between attempts
 * @param {() => number} [options.now] - The time, for the reset of a rate limit
 */
export function gitHubApi({
  token,
  apiUrl,
  fetch = globalThis.fetch,
  wait = sleep,
  now = Date.now,
}) {
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
  };

  /**
   * Sends a request until GitHub has an answer that stands, whatever its status.
   *
   * @param {string} method - The HTTP method
   * @param {string} path - A path under the API, or a link to a page the API gave
   * @returns {Promise<Answer>}
   */
  async function request(method, path) {
    const url = path.startsWith("/") ? `${apiUrl}${path}` : path;
    /* The token goes to the API alone, whatever a Link header names. */
    if (!url.startsWith(`${apiUrl}/`)) throw new Error(`${url} is not under ${apiUrl}`);
    for (let attempt = 0; ; attempt++) {
      let answer;
      try {
        const signal = AbortSignal.timeout(REQUEST_TIMEOUT);
        const response = await fetch(url, { method, headers, signal });
        answer = {
          status: response.status,
          headers: response.headers,
          body: parse(await response.text()),
        };
      } catch (error) {
        if (attempt >= PAUSES.length) throw new Error(`${method} ${url}: ${reason(error)}`);
        await wait(PAUSES[attempt] ?? 0);
        continue;
      }
      const pause = pauseBefore(answer, attempt, now());
      if (pause === undefined) return answer;
      await wait(pause);
    }
  }

  /**
   * Reads what a path holds, refusing any answer but a success.
   *
   * @param {string} path - A path under the API, or a link to a page the API gave
   * @returns {Promise<Answer>}
   */
  async function get(path) {
    const answer = await request("GET", path);
    if (answer.status >= 300) throw new Error(failure("GET", path, answer));
    return answer;
  }

  /**
   * Reads every page of a list, following the next link each page gives.
   *
   * @param {string} path - The first page's path
   * @returns {AsyncGenerator<any>} Each page's body
   */
  async function* pages(path) {
    for (let next = /** @type {string | undefined} */ (path); next !== undefined; ) {
      const answer = await get(next);
      yield answer.body;
      next = nextLink(answer.headers.get("link"));
    }
  }

  return { request, get, pages };
}

/**
 * Cancels the older runs of a workflow on master whose release has not started,
 * each on its own: one that fails leaves the others to be cancelled.
 *
 * @param {object} options
 * @param {ReturnType<typeof gitHubApi>} options.api - GitHub's API
 * @param {string} options.repository - The repository, as owner/name
 * @param {number} options.runId - The run asking, which cancels older runs only
 * @param {string} options.workflow - The workflow's file, as `ci.yml`
 * @param {string} options.serverUrl - GitHub's address, for the runs' links
 * @param {number} options.now - The time, in ms since the epoch
 * @param {boolean} [options.dryRun] - Says what it would cancel, and cancels nothing
 * @param {(line: string) => void} [options.log] - Takes a line for each older run
 * @returns {Promise<void>}
 * @throws {Error} Naming each older run that could not be read or cancelled
 */
export async function cancelSupersededRuns(options) {
  const { api, repository, runId, workflow, now, log = console.log } = options;
  const since = new Date(now - RUN_LIFETIME_DAYS * 86_400_000).toISOString().slice(0, 10);
  const created = encodeURIComponent(`>=${since}`);
  const runs = `/repos/${repository}/actions/workflows/${workflow}/runs?branch=${BRANCH}&created=${created}&per_page=100`;
  const older = [];
  for await (const page of api.pages(runs)) {
    for (const run of page.workflow_runs) {
      if (run.id < runId && run.status !== "completed" && run.event !== "pull_request") {
        older.push(run.id);
      }
    }
  }
  const failures = [];
  for (const id of older) {
    try {
      log(await supersede(options, id));
    } catch (error) {
      failures.push(reason(error));
    }
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
}

/**
 * Cancels one older run unless its release has started.
 *
 * @param {Parameters<typeof cancelSupersededRuns>[0]} options - As cancelSupersededRuns takes them
 * @param {number} id - The older run
 * @returns {Promise<string>} What became of it
 */
async function supersede({ api, repository, serverUrl, dryRun = false }, id) {
  const run = `/repos/${repository}/actions/runs/${id}`;
  const link = `${serverUrl}/${repository}/actions/runs/${id}`;
  let release = "not created yet";
  for await (const page of api.pages(`${run}/jobs?per_page=${JOBS_PER_PAGE}`)) {
    const job = page.jobs.find((/** @type {{ name: string }} */ { name }) => name === RELEASE_JOB);
    if (job) {
      release = job.status;
      break;
    }
  }
  if (STARTED.has(release)) return `Left ${link} to finish its release`;
  if (dryRun) return `Would cancel ${link}, whose release is ${release}`;
  const answer = await api.request("POST", `${run}/cancel`);
  if (answer.status === 202) return `Cancelled ${link}, whose release was ${release}`;
  /* GitHub cancels no run that has ended, as this one may have since it was listed. */
  if (answer.status === 409 && (await api.get(run)).body.status === "completed") {
    return `Left ${link}, which ended meanwhile`;
  }
  throw new Error(`${link} was not cancelled: ${failure("POST", `${run}/cancel`, answer)}`);
}

/**
 * @param {string} text - An answer's body
 * @returns {any} Its JSON, the text itself when it is not JSON, or null when empty
 */
function parse(text) {
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * @param {string} method - The request's method
 * @param {string} path - Its path
 * @param {Answer} answer - GitHub's answer
 * @returns {string} The request and the answer, with GitHub's message
 */
function failure(method, path, { status, body }) {
  const message = typeof body?.message === "string" ? body.message : "";
  return `${method} ${path} answered ${status}${message ? `: ${message}` : ""}`;
}

/**
 * @param {unknown} error - What was thrown
 * @returns {string} Its message, with the cause fetch gives as its reason
 */
function reason(error) {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
}

async function main() {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_WORKFLOW_REF } = env;
  const workflow = GITHUB_WORKFLOW_REF?.match(/\/\.github\/workflows\/([^/@]+)@/)?.[1];
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !GITHUB_RUN_ID || !workflow) {
    throw new Error(
      "GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID and GITHUB_WORKFLOW_REF are needed",
    );
  }
  const apiUrl = env.GITHUB_API_URL ?? "https://api.github.com";
  await cancelSupersededRuns({
    api: gitHubApi({ token: GITHUB_TOKEN, apiUrl }),
    repository: GITHUB_REPOSITORY,
    runId: Number(GITHUB_RUN_ID),
    workflow,
    serverUrl: env.GITHUB_SERVER_URL ?? "https://github.com",
    now: Date.now(),
    dryRun: argv.includes("--dry-run"),
  });
}

const invokedAsScript = argv[1]?.endsWith("cancel-superseded-runs.mjs");
if (invokedAsScript) {
  main().catch((error) => {
    for (const line of reason(error).split("\n")) console.error(`::error::${line}`);
    exit(1);
  });
}
