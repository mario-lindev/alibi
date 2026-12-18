/**
 * Where the shift stands, folded from the ledger and nothing else: the queue, each job's attempt
 * and outcome, the patrols, what was seen. The receipts are written through a real ledger in the
 * shapes the crew writes them.
 */
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { readLedger, type Ledger } from "../../src/ledger/ledger.ts";
import { foldShift, type JobStatus } from "../../src/shift/state.ts";
import type { Candidate, JobOutcome, JobResult, Receipt } from "../../src/types.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const disposals: Array<() => void> = [];
after(() => {
  for (const dispose of disposals) dispose();
});

/** A new ledger in its own scratch directory, removed when this file's tests are over. */
function newLedger(): { ledger: Ledger; dir: string } {
  const made = scratchLedger();
  disposals.push(made.dispose);
  return made;
}

function candidate(id: string, title: string, file: string): Candidate {
  return { id, chore: "sonar-debt", title, detail: `SonarQube issue ${id}`, files: [file], ruleKey: "javascript:S1481", severity: "MINOR", effortMin: 5, changesCode: true };
}

const UNUSED_VARIABLE = candidate("sonar-debt:AZk3", "Unused local variables should be removed (src/format.js:12)", "src/format.js");
const UNUSED_IMPORT = candidate("sonar-debt:AZk4", "Unused imports should be removed (src/store.js:2)", "src/store.js");
const TOO_COMPLEX = candidate("sonar-debt:AZk5", "Cognitive Complexity of functions should not be too high (src/store.js:17)", "src/store.js");

// The receipts below are written the way the crew writes them: who signs each, and what it carries.

/** The Foreman takes a candidate on as a job. */
const plan = (ledger: Ledger, job: string, of: Candidate): Receipt => ledger.note("foreman", "job.planned", `planned: ${of.title}`, { candidate: of, branch: `alibi/${job}`, patrol: 1 }, job);

/** The law leaves a candidate for a person. */
const dismiss = (ledger: Ledger, of: Candidate): Receipt => ledger.note("law", "candidate.dismissed", `left for a person: ${of.title}`, { candidate: of, reasons: ["severity CRITICAL needs a person"] });

/** A patrol is over, whatever it found. */
const patrolDone = (ledger: Ledger, patrol: number, planned: number): Receipt => ledger.note("foreman", "plan.done", `patrol ${patrol}: ${planned} job(s) planned`, { patrol, planned, dismissed: 0 });

/** The Foreman starts an attempt at a job. */
const start = (ledger: Ledger, job: string, attempt = 1): Receipt => ledger.note("foreman", "job.started", `starting attempt ${attempt}`, { attempt, thread: `${job}-a${attempt}` }, job);

/** The Foreman records how an attempt at a job ended. */
const close = (ledger: Ledger, job: string, attempt: number, result: JobResult): Receipt => ledger.note("foreman", "job.closed", `${result.outcome}: ${result.reason}`, { attempt, ...result }, job);

/** The status of one job in the shift folded from the ledger; fails when the shift has no such job. */
function statusOf(ledger: Ledger, job: string): JobStatus {
  const found = foldShift(ledger.all()).jobs.find((status) => status.job.id === job);
  assert.ok(found !== undefined, `the shift has no job ${job}`);
  return found;
}

const RED_GATE: JobResult = { outcome: "retry", reason: "SonarQube quality gate is ERROR", feedback: "SonarQube quality gate for commit ef1b2c1: ERROR\nFix these without adding new issues.", pr: 7, prUrl: "https://github.example/acme/paperboy/pull/7" };

describe("a ledger with no receipts", () => {
  test("folds to a shift that has not opened: no jobs, no patrols, nothing seen, nothing reported", () => {
    const state = foldShift([]);
    assert.equal(state.opened, undefined);
    assert.equal(state.closed, undefined);
    assert.equal(state.reported, false);
    assert.deepEqual(state.jobs, []);
    assert.equal(state.seen.size, 0);
    assert.equal(state.patrols, 0);
    assert.equal(state.lastPatrolAt, undefined);
  });
});

describe("the shift's own receipts", () => {
  test("the receipt that opened the shift is kept, also after the crew was restarted", () => {
    const { ledger } = newLedger();
    const opened = ledger.note("foreman", "shift.opened", "shift opened on acme/paperboy for 6 h", { repo: "acme/paperboy", hours: 6 });
    assert.deepEqual(foldShift(ledger.all()).opened, opened);
    ledger.note("foreman", "shift.resumed", "crew restarted: 0 job(s) closed, 0 still to do; carrying on", { pid: 4242 });
    assert.deepEqual(foldShift(ledger.all()).opened, opened);
  });

  test("an open shift is neither closed nor reported", () => {
    const { ledger } = newLedger();
    ledger.note("foreman", "shift.opened", "shift opened", { hours: 6 });
    ledger.note("foreman", "shift.heartbeat", "still on shift", {});
    const state = foldShift(ledger.all());
    assert.equal(state.closed, undefined);
    assert.equal(state.reported, false);
  });

  test("a shift is closed once its closing receipt is written, and reported only once the morning report is", () => {
    const { ledger } = newLedger();
    ledger.note("foreman", "shift.opened", "shift opened", { hours: 6 });
    const closed = ledger.note("foreman", "shift.closed", "shift closed after 6h 00m", { jobs: 0, notReached: 0 });
    assert.deepEqual(foldShift(ledger.all()).closed, closed);
    assert.equal(foldShift(ledger.all()).reported, false);
    ledger.note("scribe", "report.written", "morning report written", { dir: "2026-12-18-0200" });
    assert.equal(foldShift(ledger.all()).reported, true);
  });
});

describe("planning", () => {
  test("planned jobs are listed in the order they were planned, each at its first attempt, not started and not over", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-2", UNUSED_IMPORT);
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    const { jobs } = foldShift(ledger.all());
    assert.deepEqual(jobs.map((status) => status.job.id), ["sq-2", "sq-1"]);
    for (const status of jobs) {
      assert.equal(status.job.attempt, 1);
      assert.equal(status.started, false);
      assert.equal(status.outcome, undefined);
    }
  });

  test("a job takes its candidate and its branch from the planning receipt, and starts with no feedback", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    assert.deepEqual(statusOf(ledger, "sq-1").job, { id: "sq-1", candidate: UNUSED_VARIABLE, attempt: 1, branch: "alibi/sq-1", feedback: "" });
  });

  test("every candidate that was planned or dismissed counts as seen, and a dismissed one becomes no job", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    dismiss(ledger, TOO_COMPLEX);
    const state = foldShift(ledger.all());
    assert.deepEqual(state.seen, new Set([UNUSED_VARIABLE.id, TOO_COMPLEX.id]));
    assert.equal(state.seen.has(UNUSED_IMPORT.id), false);
    assert.deepEqual(state.jobs.map((status) => status.job.candidate.id), [UNUSED_VARIABLE.id]);
  });

  test("every finished patrol is counted, whether it planned anything or not, and the time of the last one is kept", () => {
    const { ledger } = newLedger();
    patrolDone(ledger, 1, 2);
    assert.equal(foldShift(ledger.all()).patrols, 1);
    patrolDone(ledger, 2, 0);
    const last = patrolDone(ledger, 3, 0);
    ledger.note("foreman", "shift.heartbeat", "still on shift", {});
    const state = foldShift(ledger.all());
    assert.equal(state.patrols, 3);
    assert.equal(state.lastPatrolAt, last.ts);
  });

  test("a patrol that only looked for candidates is not counted until it is done", () => {
    const { ledger } = newLedger();
    ledger.note("scout", "plan.candidates", "patrol 1: scouts found 3 candidate(s)", { patrol: 1, found: 3, fresh: 3, held: [] });
    const state = foldShift(ledger.all());
    assert.equal(state.patrols, 0);
    assert.equal(state.lastPatrolAt, undefined);
  });
});

describe("working a job", () => {
  test("a job counts as started once its attempt has a start receipt", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    plan(ledger, "sq-2", UNUSED_IMPORT);
    start(ledger, "sq-1");
    assert.equal(statusOf(ledger, "sq-1").started, true);
    assert.equal(statusOf(ledger, "sq-2").started, false);
  });

  test("the receipts a job's steps leave do not start it, close it or move it to another attempt", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    const before = statusOf(ledger, "sq-1");
    ledger.note("foreman", "job.resumed", "back on the job after a restart", { attempt: 1 }, "sq-1");
    ledger.note("inspector", "checks.ran", "tests pass", { attempt: 1, result: { ok: true }, hash: "1".repeat(64) }, "sq-1");
    ledger.note("crew", "effect.done", "done: merge pull request #7", { key: "pr:merge:7", via: "performed", result: { merged: true } }, "sq-1");
    assert.deepEqual(statusOf(ledger, "sq-1"), before);
  });

  const outcomes: readonly JobOutcome[] = ["merged", "pr-open", "parked", "skipped", "done", "failed"];
  for (const outcome of outcomes) {
    test(`a job closed as ${outcome} is over, with that outcome and the reason given`, () => {
      const { ledger } = newLedger();
      plan(ledger, "sq-1", UNUSED_VARIABLE);
      start(ledger, "sq-1");
      close(ledger, "sq-1", 1, { outcome, reason: `it ended ${outcome}` });
      const status = statusOf(ledger, "sq-1");
      assert.equal(status.outcome, outcome);
      assert.equal(status.reason, `it ended ${outcome}`);
      assert.equal(status.job.attempt, 1);
    });
  }

  test("a closed job remembers its pull request", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1");
    close(ledger, "sq-1", 1, { outcome: "merged", reason: "tests green, SonarQube gate OK, merged", pr: 7, prUrl: "https://github.example/acme/paperboy/pull/7" });
    const status = statusOf(ledger, "sq-1");
    assert.equal(status.pr, 7);
    assert.equal(status.prUrl, "https://github.example/acme/paperboy/pull/7");
  });

  test("a job closed before any pull request was opened has none", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1");
    close(ledger, "sq-1", 1, { outcome: "skipped", reason: "Counsel: not safe to do unattended" });
    const status = statusOf(ledger, "sq-1");
    assert.equal(status.pr, undefined);
    assert.equal(status.prUrl, undefined);
  });

  test("closing one job leaves the others as they were", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    plan(ledger, "sq-2", UNUSED_IMPORT);
    start(ledger, "sq-1");
    close(ledger, "sq-1", 1, { outcome: "parked", reason: "the target's tests fail with this change" });
    const { jobs } = foldShift(ledger.all());
    assert.deepEqual(jobs.map((status) => status.outcome), ["parked", undefined]);
    assert.deepEqual(jobs.map((status) => status.started), [true, false]);
  });

  test("receipts about a job that was never planned add no job and do not disturb the ones that follow", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-9");
    close(ledger, "sq-9", 1, { outcome: "merged", reason: "merged" });
    start(ledger, "sq-1");
    assert.deepEqual(foldShift(ledger.all()).jobs.map((status) => status.job.id), ["sq-1"]);
    assert.equal(statusOf(ledger, "sq-1").outcome, undefined);
    assert.equal(statusOf(ledger, "sq-1").started, true);
  });
});

describe("retrying a job", () => {
  test("a retry opens the next attempt: not started, not over, and carrying the feedback for Tirion", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1");
    close(ledger, "sq-1", 1, RED_GATE);
    const status = statusOf(ledger, "sq-1");
    assert.equal(status.job.attempt, 2);
    assert.equal(status.job.feedback, RED_GATE.feedback);
    assert.equal(status.started, false);
    assert.equal(status.outcome, undefined);
  });

  test("a retry changes nothing else about the job, and keeps the pull request the attempt opened", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    const { id, candidate: planned, branch } = statusOf(ledger, "sq-1").job;
    start(ledger, "sq-1");
    close(ledger, "sq-1", 1, RED_GATE);
    const status = statusOf(ledger, "sq-1");
    assert.deepEqual({ id: status.job.id, candidate: status.job.candidate, branch: status.job.branch }, { id, candidate: planned, branch });
    assert.equal(status.pr, 7);
    assert.equal(status.prUrl, "https://github.example/acme/paperboy/pull/7");
  });

  test("the next attempt counts as started only once it has a start receipt of its own", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1", 1);
    close(ledger, "sq-1", 1, RED_GATE);
    start(ledger, "sq-1", 1);
    assert.equal(statusOf(ledger, "sq-1").started, false, "a start receipt of the attempt that is over does not count");
    start(ledger, "sq-1", 2);
    assert.equal(statusOf(ledger, "sq-1").started, true);
  });

  test("a start receipt for an attempt that has not come yet does not start the current one", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1", 2);
    assert.equal(statusOf(ledger, "sq-1").started, false);
  });

  test("a job that is retried and then merged is over, merged, at its second attempt", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1", 1);
    close(ledger, "sq-1", 1, RED_GATE);
    start(ledger, "sq-1", 2);
    close(ledger, "sq-1", 2, { outcome: "merged", reason: "tests green, SonarQube gate OK, merged", pr: 7, prUrl: "https://github.example/acme/paperboy/pull/7" });
    const status = statusOf(ledger, "sq-1");
    assert.equal(status.outcome, "merged");
    assert.equal(status.reason, "tests green, SonarQube gate OK, merged");
    assert.equal(status.job.attempt, 2);
    assert.equal(status.started, true);
  });

  test("a second retry moves on to the third attempt with the newest feedback", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1", 1);
    close(ledger, "sq-1", 1, RED_GATE);
    start(ledger, "sq-1", 2);
    close(ledger, "sq-1", 2, { outcome: "retry", reason: "the target's tests did not pass", feedback: "The tests failed after your previous change (npm test)." });
    const status = statusOf(ledger, "sq-1");
    assert.equal(status.job.attempt, 3);
    assert.equal(status.job.feedback, "The tests failed after your previous change (npm test).");
  });

  test("a retry that carries no feedback leaves the next attempt without any", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1", 1);
    close(ledger, "sq-1", 1, RED_GATE);
    start(ledger, "sq-1", 2);
    close(ledger, "sq-1", 2, { outcome: "retry", reason: "the crew hit an error" });
    assert.equal(statusOf(ledger, "sq-1").job.feedback, "");
  });

  test("a closing stamped with an attempt that is already over changes nothing", () => {
    const { ledger } = newLedger();
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    start(ledger, "sq-1", 1);
    close(ledger, "sq-1", 1, RED_GATE);
    const before = statusOf(ledger, "sq-1");
    close(ledger, "sq-1", 1, { outcome: "parked", reason: "a late word about the first attempt", pr: 99, prUrl: "https://github.example/acme/paperboy/pull/99" });
    close(ledger, "sq-1", 1, RED_GATE);
    assert.deepEqual(statusOf(ledger, "sq-1"), before);
  });
});

describe("a whole night", () => {
  /** Two jobs and a dismissal: one merged after a retry, one never reached before the shift closed. */
  function night(ledger: Ledger): void {
    ledger.note("foreman", "shift.opened", "shift opened", { hours: 6 });
    plan(ledger, "sq-1", UNUSED_VARIABLE);
    plan(ledger, "sq-2", UNUSED_IMPORT);
    dismiss(ledger, TOO_COMPLEX);
    patrolDone(ledger, 1, 2);
    start(ledger, "sq-1", 1);
    close(ledger, "sq-1", 1, RED_GATE);
    start(ledger, "sq-1", 2);
    close(ledger, "sq-1", 2, { outcome: "merged", reason: "merged", pr: 7, prUrl: "https://github.example/acme/paperboy/pull/7" });
    patrolDone(ledger, 2, 0);
    ledger.note("foreman", "shift.closed", "shift closed", { jobs: 2, notReached: 1 });
    ledger.note("scribe", "report.written", "morning report written", {});
  }

  test("folds to its jobs, patrols and flags", () => {
    const { ledger } = newLedger();
    night(ledger);
    const state = foldShift(ledger.all());
    assert.deepEqual(state.jobs.map((status) => [status.job.id, status.job.attempt, status.started, status.outcome]), [
      ["sq-1", 2, true, "merged"],
      ["sq-2", 1, false, undefined]
    ]);
    assert.equal(state.patrols, 2);
    assert.equal(state.seen.size, 3);
    assert.equal(state.opened?.kind, "shift.opened");
    assert.equal(state.closed?.kind, "shift.closed");
    assert.equal(state.reported, true);
  });

  test("folds to the same state from the file as from the ledger that wrote it, so a restarted crew knows where it was", () => {
    const { ledger, dir } = newLedger();
    night(ledger);
    assert.deepEqual(foldShift(readLedger(dir)), foldShift(ledger.all()));
  });

  test("folds to the same state every time and leaves the receipts as they were", () => {
    const { ledger } = newLedger();
    night(ledger);
    const before = structuredClone(ledger.all());
    assert.deepEqual(foldShift(ledger.all()), foldShift(ledger.all()));
    assert.deepEqual(ledger.all(), before);
  });
});
