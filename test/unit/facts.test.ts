/**
 * `shiftFacts` folds a shift's ledger into the facts every report is drawn from. These tests write
 * ledgers through the real `Ledger`, in the receipt kinds and data shapes the crew writes, and
 * check what is folded out of them.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Ledger } from "../../src/ledger/ledger.ts";
import { shiftFacts, troubles, type CaseFile, type ShiftFacts } from "../../src/report/facts.ts";
import { foldShift } from "../../src/shift/state.ts";
import type { Assessment, Candidate, GateReading, Job, JobOutcome, Receipt, TirionOutcome, Verdict } from "../../src/types.ts";
import { shortId } from "../../src/util/hash.ts";
import { steppingClock, type SteppingClock } from "../helpers/fixtures.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const REPO = "acme/web";
const SHIFT = "2026-12-18-0214";
const MINUTE = 60_000;
const LAW = { merge: "auto", maxAttempts: 2, maxChangedFiles: 4, maxChangedLines: 120, maxJobsPerShift: 40 };

type Data = Record<string, unknown>;
type By = "agent" | "fallback";

const scratches: Array<() => void> = [];
after(() => {
  for (const dispose of scratches) dispose();
});

/** A SonarQube finding as the sonar-debt scout hands it over. */
function finding(title: string, more: Partial<Candidate> = {}): Candidate {
  const key = shortId(title, 12);
  return {
    id: `sonar-debt:${key}`,
    chore: "sonar-debt",
    title,
    detail: `SonarQube issue ${key}, rule javascript:S1440: ${title}.`,
    files: ["src/digest.js"],
    ruleKey: "javascript:S1440",
    severity: "MINOR",
    issueType: "CODE_SMELL",
    effortMin: 5,
    line: 8,
    url: `https://sonarcloud.io/project/issues?id=acme_web&open=${key}`,
    changesCode: true,
    ...more
  };
}

/** An unlabelled GitHub issue as the triage scout hands it over. */
function issue(number: number, title: string): Candidate {
  return { id: `triage:#${number}`, chore: "triage", title: `Issue #${number}: ${title}`, detail: "It throws instead of returning an empty digest.", files: [], url: `https://github.com/${REPO}/issues/${number}`, changesCode: false };
}

const shaOf = (job: Job): string => shortId(`commit:${job.id}:a${job.attempt}`, 40);
const hashOf = (job: Job): string => shortId(`diff:${job.id}:a${job.attempt}`, 64);
const threadOf = (job: Job): string => `${job.id}-a${job.attempt}`;
const millis = (iso: string): number => new Date(iso).getTime();

/**
 * One night's ledger, written through the real `Ledger` in the receipt kinds and data shapes the
 * crew writes. Each method stands for one step of the crew's workflows; the shift opens with the
 * night and every receipt is a minute after the one before.
 */
class Night {
  readonly clock: SteppingClock = steppingClock("2026-12-18T02:14:00", MINUTE);
  readonly ledger: Ledger;
  readonly opened: Receipt;
  private readonly pullRequests = new Map<string, number>();
  private patrol = 1;
  private planned = 0;
  private dismissed = 0;

  constructor(mode: "live" | "simulation" = "live") {
    const { ledger, dispose } = scratchLedger(SHIFT, this.clock);
    scratches.push(dispose);
    this.ledger = ledger;
    this.opened = ledger.note("foreman", "shift.opened", `shift opened on ${REPO} for 8 h (crew pid 4100)`, { mode, repo: REPO, hours: 8, brain: "tirion", chores: ["sonar-debt", "triage"], law: LAW, pid: 4100 });
  }

  facts(): ShiftFacts {
    return shiftFacts(this.ledger.all());
  }

  // The shift as a whole.

  scouted(found: number, held: ReadonlyArray<{ id: string; why: string }> = []): Receipt {
    return this.ledger.note("scout", "plan.candidates", `patrol ${this.patrol}: scouts found ${found} candidate(s), ${found - held.length} new, ${held.length} held back`, { patrol: this.patrol, found, fresh: found - held.length, held });
  }

  scoutFailed(chore: string, why: string): Receipt {
    return this.ledger.note("scout", "scout.failed", `the ${chore} scout could not look: ${why}`, { chore });
  }

  dismiss(candidate: Candidate, ...reasons: string[]): Receipt {
    this.dismissed += 1;
    return this.ledger.note("law", "candidate.dismissed", `left for a person: ${candidate.title} (${reasons.join("; ")})`, { candidate, reasons });
  }

  plan(candidate: Candidate): Job {
    const tag = `${candidate.chore === "sonar-debt" ? "sonar" : candidate.chore}-${shortId(candidate.id, 8)}`;
    const job: Job = { id: tag, candidate, attempt: 1, branch: `alibi/${tag}`, feedback: "" };
    this.planned += 1;
    this.ledger.note("foreman", "job.planned", `planned: ${candidate.title}`, { candidate, branch: job.branch, patrol: this.patrol }, job.id);
    return job;
  }

  /** Ends a patrol the way the planning workflow does: `enqueue` after the Foreman, `idle` when nothing was new. */
  endPatrol(by: By = "agent"): Receipt {
    const { patrol, planned, dismissed } = this;
    this.patrol += 1;
    this.planned = 0;
    this.dismissed = 0;
    if (planned + dismissed === 0) return this.ledger.note("foreman", "plan.done", `patrol ${patrol}: nothing new to do`, { patrol, planned: 0, dismissed: 0 });
    const order = by === "agent" ? "the Foreman's order" : "cheapest first (the Foreman's answer could not be read)";
    return this.ledger.note("foreman", "plan.done", `patrol ${patrol}: ${planned} job(s) planned, ${dismissed} left for a person; order: ${order}`, { patrol, planned, dismissed, by, rationale: "cheapest fixes first, same file together" });
  }

  heartbeat(): Receipt {
    return this.ledger.note("foreman", "shift.heartbeat", `still on shift after 10m 00s: ${this.summary()}`, {});
  }

  outage(agent: string): Receipt {
    const error = "connect ECONNREFUSED 127.0.0.1:11434";
    return this.ledger.note(agent, "model.unavailable", `the model did not answer (${error}); using the deterministic default`, { error });
  }

  /** The supervisor found the crew dead. `gaveUp`: it will not start another. */
  crash(gaveUp = false): Receipt {
    const next = gaveUp ? "giving up after 20 restarts" : "starting it again (restart 1 of 20)";
    return this.ledger.note("supervisor", "crash.detected", `the crew was killed (SIGKILL); ${next}`, { code: null, signal: "SIGKILL", restart: gaveUp ? 21 : 1, ...(gaveUp ? { gaveUp } : {}) });
  }

  pause(): Receipt {
    return this.ledger.note("foreman", "shift.paused", "stopped on request (SIGTERM); start the crew again to carry on", { signal: "SIGTERM" });
  }

  restart(): Receipt {
    return this.ledger.note("foreman", "shift.resumed", `crew restarted (pid 4217): ${this.summary()}; carrying on`, { pid: 4217 });
  }

  close(): Receipt {
    const { jobs } = foldShift(this.ledger.all());
    return this.ledger.note("foreman", "shift.closed", `shift closed after 44m 00s: ${this.summary()}`, { jobs: jobs.length, notReached: jobs.filter((status) => status.outcome === undefined).length });
  }

  /** The Scribe's narration as `publish` records it. `why` is the receipt's message, which says whose words were used. */
  narrate(by: By, why: string): Receipt {
    return this.ledger.note("scribe", "scribe.narration", why, { lede: "02:14. The office was dark and the backlog was not going anywhere.", signoff: "That is the report.", by });
  }

  reportWritten(): Receipt {
    return this.ledger.note("scribe", "report.written", "morning report written: report.html, report.md, comic.svg, voice.txt", { dir: SHIFT });
  }

  // One job, step by step, as the job and triage workflows write it.

  start(job: Job): Receipt {
    return this.about(job, "foreman", "job.started", `starting "${job.candidate.title}" (attempt ${job.attempt} of ${LAW.maxAttempts})`, { thread: threadOf(job), branch: job.branch });
  }

  /** A restarted crew goes back to a job: the Foreman's note, then the step Omega carries on with. */
  resume(job: Job, node: string): Receipt {
    this.about(job, "foreman", "job.resumed", `back on "${job.candidate.title}" after a restart; Omega continues from the last checkpoint`, { thread: threadOf(job) });
    return this.step(job, node);
  }

  /** Omega's bookkeeping around a step. */
  step(job: Job, node: string): Receipt {
    return this.ledger.note("omega", "step.started", `step ${node} started`, { node, thread: threadOf(job), attempt: job.attempt }, job.id);
  }

  checkpoint(job: Job, node: string): Receipt {
    return this.ledger.note("omega", "checkpoint.saved", `step ${node} done, progress saved`, { node, thread: threadOf(job), attempt: job.attempt }, job.id);
  }

  counsel(job: Job, opinion: Partial<Assessment> = {}, by: By = "agent"): void {
    const assessment: Assessment = { safe: true, risk: "low", reason: "a mechanical fix on one line that does not change behaviour", brief: `Resolve this finding with the smallest possible change: ${job.candidate.title}.`, acceptance: ["the finding is gone", "the tests still pass"], ...opinion };
    this.about(job, "counsel", "counsel.opinion", `${assessment.safe ? "safe" : "NOT safe"} to do unattended (${assessment.risk} risk): ${assessment.reason}`, { assessment, by });
    const reasons = assessment.safe ? [] : [`Counsel: ${assessment.reason}`];
    this.about(job, "law", "law.ruling", reasons.length === 0 ? "admitted: the crew may attempt this" : `refused: ${reasons.join("; ")}`, { stage: "admit", allowed: reasons.length === 0, reasons });
  }

  tirion(job: Job, error?: string): void {
    const ok = error === undefined;
    const outcome: TirionOutcome = { ok, status: ok ? "success" : "failure", exitCode: ok ? 0 : 1, sessionId: `sess_alibi-${SHIFT}-${threadOf(job)}`, summary: ok ? `Fixed ${job.candidate.ruleKey} in ${job.candidate.files[0]} with a minimal change.` : "", durationMs: 42_000, modelSteps: 6, resumed: false, ...(ok ? {} : { error }) };
    this.effect(job, "tirion", `tirion:${job.id}:a${job.attempt}`, `Tirion works on "${job.candidate.title}"`, outcome);
    this.about(job, "tirion", "tirion.ran", ok ? `Tirion finished in 42s: ${outcome.summary}` : `Tirion failed (failure): ${error}`, { outcome, via: "performed" });
  }

  checks(job: Job, ok = true): void {
    const hash = hashOf(job);
    this.about(job, "inspector", "diff.measured", "change is 1 file(s), +3 -1", { diff: { files: job.candidate.files, added: 3, removed: 1, hash } });
    this.about(job, "law", "law.ruling", "the change is within limits", { stage: "diff", allowed: true, reasons: [] });
    this.about(job, "inspector", "checks.ran", `tests ${ok ? "pass" : "FAIL"} (npm test, 12s)`, { result: { ok, command: "npm test", exitCode: ok ? 0 : 1, durationMs: 12_000, tail: ok ? "# pass 7\n# fail 0" : "# pass 6\n# fail 1" }, hash });
  }

  /** Commit, push and pull request. A later attempt finds the pull request already open. */
  submit(job: Job): void {
    const sha = shaOf(job);
    const number = this.pullRequests.get(job.id) ?? this.pullRequests.size + 1;
    this.pullRequests.set(job.id, number);
    const pr = { number, url: `https://github.com/${REPO}/pull/${number}` };
    this.effect(job, "crew", `commit:${job.id}:a${job.attempt}`, `commit the tested change on ${job.branch}`, sha);
    this.effect(job, "crew", `push:${job.id}:a${job.attempt}`, `push ${job.branch}`, sha);
    this.effect(job, "crew", `pr:open:${job.branch}`, `open a pull request for ${job.branch}`, pr);
    this.about(job, "crew", "pr.submitted", `pull request #${number} carries commit ${sha.slice(0, 7)}`, { pr: { ...pr, sha }, hash: hashOf(job) });
  }

  waitForGate(job: Job): Receipt {
    const number = this.pullRequests.get(job.id);
    return this.about(job, "sonar", "gate.waiting", `waiting for SonarQube to analyse ${shaOf(job).slice(0, 7)} on pull request #${number}`, { pr: number, sha: shaOf(job) });
  }

  gate(job: Job, status: GateReading["status"] = "OK"): void {
    if (!this.has(job, "gate.waiting")) this.waitForGate(job);
    const sha = shaOf(job);
    const newIssues = status === "ERROR" ? [{ key: "AZnew", rule: "javascript:S106", severity: "MINOR", type: "CODE_SMELL", message: "Console logging should not be used.", file: job.candidate.files[0] ?? "", line: 4, effortMin: 5 }] : [];
    const reading: GateReading = { status, sha, conditions: [{ metric: "new_violations", status, actual: String(newIssues.length), threshold: "0" }], newIssues, url: `https://sonarcloud.io/summary/new_code?id=acme_web&pullRequest=${this.pullRequests.get(job.id)}` };
    this.about(job, "sonar", "gate.read", `SonarQube quality gate ${status} for ${sha.slice(0, 7)}, ${newIssues.length === 0 ? "no new issues" : "1 new issue(s)"}`, { reading });
  }

  /** The Inspector's verdict and the law's ruling on merging. `refused` lists the law's reasons; none means the merge is allowed. */
  verdict(job: Job, decision: Verdict["decision"], refused: readonly string[] = [], by: By = "agent"): void {
    const verdict: Verdict = { decision, reason: refused[0] ?? "tests pass and the quality gate is OK for this commit", note: "" };
    this.about(job, "inspector", "inspector.verdict", `${decision}: ${verdict.reason}`, { verdict, by });
    const msg = refused.length === 0 ? "merge allowed: every condition has a green receipt" : `merge refused: ${refused.join("; ")}`;
    this.about(job, "law", "law.ruling", msg, { stage: "merge", allowed: refused.length === 0, reasons: refused, sha: this.has(job, "pr.submitted") ? shaOf(job) : "" });
  }

  merge(job: Job): void {
    const number = this.pullRequests.get(job.id);
    this.effect(job, "crew", `pr:merge:${number}`, `merge pull request #${number} at ${shaOf(job).slice(0, 7)}`, { merged: true, sha: shaOf(job) });
  }

  /** The Clerk's proposal for an issue, and the label and note the crew leaves when a label is allowed. */
  clerk(job: Job, labels: readonly string[], dropped: readonly string[] = []): void {
    const number = job.candidate.id.split("#")[1];
    const reason = labels.length > 0 ? "it describes behaviour that is wrong" : `the Clerk proposed ${dropped.join(", ")}, which is not on the list of allowed labels`;
    this.about(job, "clerk", "clerk.proposal", labels.length > 0 ? `proposes ${labels.join(", ")}: ${reason}` : reason, { labels, reason, dropped, by: "agent" });
    if (labels.length === 0) return;
    this.effect(job, "crew", `issue:label:${number}`, `label issue #${number} as ${labels.join(", ")}`, { labels });
    this.effect(job, "crew", `issue:comment:${number}`, `leave a note on issue #${number}`, { commented: true });
  }

  /** Closes the attempt for good. */
  end(job: Job, outcome: JobOutcome, reason: string): Receipt {
    return this.about(job, "foreman", "job.closed", `${outcome}: ${reason}`, { outcome, reason, ...this.link(job) });
  }

  /** Closes the attempt with `retry` and returns the job as its next attempt sees it. */
  retry(job: Job, reason: string): Job {
    const feedback = `What went wrong before: ${reason}.`;
    this.about(job, "foreman", "job.closed", `retry (another attempt follows): ${reason}`, { outcome: "retry", reason, feedback, ...this.link(job) });
    return { ...job, attempt: job.attempt + 1, feedback };
  }

  /** A whole attempt that ends in a merge, every step of it. */
  merged(job: Job): Receipt {
    this.start(job);
    this.counsel(job);
    this.tirion(job);
    this.checks(job);
    this.submit(job);
    this.gate(job);
    this.verdict(job, "merge");
    this.merge(job);
    return this.end(job, "merged", "tests green, SonarQube gate OK, merged");
  }

  /** A side effect as `Effects.run` records it: done once, refused as a repeat afterwards. */
  effect(job: Job, actor: string, key: string, what: string, result: unknown, via: "performed" | "reconciled" = "performed"): void {
    if (this.ledger.all().some((receipt) => receipt.kind === "effect.done" && receipt.data.key === key)) {
      this.ledger.note(actor, "effect.replayed", `already done, not repeated: ${what}`, { key }, job.id);
      return;
    }
    this.ledger.note(actor, "effect.intent", `about to: ${what}`, { key }, job.id);
    this.ledger.note(actor, "effect.done", via === "performed" ? `done: ${what}` : `found already in place after a restart: ${what}`, { key, via, result }, job.id);
  }

  private about(job: Job, actor: string, kind: string, msg: string, data: Data = {}): Receipt {
    return this.ledger.note(actor, kind, msg, { attempt: job.attempt, ...data }, job.id);
  }

  /** Has this attempt of the job a receipt of `kind`? */
  private has(job: Job, kind: string): boolean {
    return this.ledger.all().some((receipt) => receipt.kind === kind && receipt.job === job.id && receipt.data.attempt === job.attempt);
  }

  private link(job: Job): Data {
    const number = this.pullRequests.get(job.id);
    return number === undefined ? {} : { pr: number, prUrl: `https://github.com/${REPO}/pull/${number}` };
  }

  private summary(): string {
    const { jobs } = foldShift(this.ledger.all());
    const closed = jobs.filter((status) => status.outcome !== undefined).length;
    return `${closed} job(s) closed, ${jobs.length - closed} still to do`;
  }
}

const GATE_RED = ["SonarQube quality gate is ERROR", "the change adds 1 new SonarQube issue(s)", "the Inspector decided retry"];
const TESTS_RED = ["the target's tests fail with this change"];
const CREW_ERROR = "the crew hit an error: the staged change is not the change that was tested; refusing to commit it";

/** The case folded from `candidate`'s job. */
function caseOf(facts: ShiftFacts, candidate: Candidate): CaseFile {
  const found = facts.cases.find((file) => file.title === candidate.title);
  assert.ok(found, `no case titled "${candidate.title}"`);
  return found;
}

describe("the facts of a finished night", () => {
  const equality = finding("Strict equality should be used (src/digest.js:8)");
  const logging = finding("Console logging should not be used (src/format.js:5)", { files: ["src/format.js"], ruleKey: "javascript:S106", effortMin: 10, line: 5 });
  const todo = finding("TODO tags should be handled (src/store.js:13)", { files: ["src/store.js"], ruleKey: "javascript:S1135", effortMin: 10, line: 13 });
  const unused = finding("Unused imports should be removed (src/store.js:2)", { files: ["src/store.js"], ruleKey: "javascript:S1128", effortMin: 2, line: 2 });
  const emptyCatch = finding("Empty blocks should be removed or filled (src/store.js:7)", { files: ["src/store.js"], ruleKey: "javascript:S108", severity: "MAJOR", line: 7 });
  const crash = issue(101, "Digest crashes when the feed is empty");
  const useless = finding("Useless assignments should be removed (src/schedule.js:4)", { files: ["src/schedule.js"], ruleKey: "javascript:S1854", line: 4 });
  const vars = finding("Variables should be declared with let or const (src/digest.js:5)", { ruleKey: "javascript:S3504", effortMin: 2, line: 5 });
  const complexity = finding("Cognitive Complexity of functions should not be too high (src/store.js:17)", { files: ["src/store.js"], ruleKey: "javascript:S3776", severity: "CRITICAL", effortMin: 45, line: 17 });
  const workflow = finding("Actions should be pinned to a commit (.github/workflows/ci.yml:9)", { files: [".github/workflows/ci.yml"], ruleKey: "githubactions:S7637", line: 9 });
  const refused = "every check is green but merge of #3 was refused: head commit moved";

  let night: Night;
  let facts: ShiftFacts;
  let closed: Receipt;
  let last: Receipt;
  let equalityStarted: Receipt;
  let equalityMerged: Receipt;
  let loggingStarted: Receipt;

  before(() => {
    night = new Night();
    night.scouted(11, [{ id: "sonar-debt:AZheld", why: "its pull request from an earlier night is still open" }]);
    const jobs = [equality, logging, todo, unused, emptyCatch, crash, useless, vars].map((candidate) => night.plan(candidate));
    const [equalityJob, loggingJob, todoJob, unusedJob, emptyCatchJob, crashJob, uselessJob] = jobs as [Job, Job, Job, Job, Job, Job, Job, Job];
    night.dismiss(complexity, "severity CRITICAL needs a person", "estimated effort 45 min is over the 30 min limit");
    night.dismiss(workflow, ".github/workflows/ci.yml is a protected path");
    night.endPatrol();

    // Merged at the first attempt, with Omega's bookkeeping around one of its steps.
    equalityStarted = night.start(equalityJob);
    night.step(equalityJob, "counsel");
    night.counsel(equalityJob);
    night.checkpoint(equalityJob, "brief");
    night.tirion(equalityJob);
    night.checks(equalityJob);
    night.submit(equalityJob);
    night.gate(equalityJob);
    night.verdict(equalityJob, "merge");
    night.merge(equalityJob);
    equalityMerged = night.end(equalityJob, "merged", "tests green, SonarQube gate OK, merged");
    night.heartbeat();

    // The gate fails the first attempt; the second one is merged.
    loggingStarted = night.start(loggingJob);
    night.counsel(loggingJob);
    night.tirion(loggingJob);
    night.checks(loggingJob, false);
    night.verdict(loggingJob, "retry", TESTS_RED);
    const loggingAgain = night.retry(loggingJob, TESTS_RED.join("; "));
    night.merged(loggingAgain);

    // Green all the way, but GitHub refuses the merge: the pull request waits for a person.
    night.start(todoJob);
    night.counsel(todoJob);
    night.tirion(todoJob);
    night.checks(todoJob);
    night.submit(todoJob);
    night.gate(todoJob);
    night.verdict(todoJob, "merge");
    night.end(todoJob, "pr-open", refused);
    night.heartbeat();

    // The gate fails once and the tests fail the second time: parked, with its pull request open.
    night.start(unusedJob);
    night.counsel(unusedJob);
    night.tirion(unusedJob);
    night.checks(unusedJob);
    night.submit(unusedJob);
    night.gate(unusedJob, "ERROR");
    night.verdict(unusedJob, "retry", GATE_RED);
    const unusedAgain = night.retry(unusedJob, GATE_RED.join("; "));
    night.start(unusedAgain);
    night.counsel(unusedAgain);
    night.tirion(unusedAgain);
    night.checks(unusedAgain, false);
    night.verdict(unusedAgain, "park", TESTS_RED);
    night.end(unusedAgain, "parked", TESTS_RED.join("; "));

    // Counsel says no before any code is touched.
    night.start(emptyCatchJob);
    night.counsel(emptyCatchJob, { safe: false, risk: "medium", reason: "an empty catch needs a decision a person should make" });
    night.end(emptyCatchJob, "skipped", "Counsel: an empty catch needs a decision a person should make");

    // A chore that changes no code.
    night.start(crashJob);
    night.clerk(crashJob, ["bug"]);
    night.end(crashJob, "done", "labelled bug");

    // The crew itself breaks, twice.
    night.start(uselessJob);
    night.counsel(uselessJob);
    const uselessAgain = night.retry(uselessJob, CREW_ERROR);
    night.start(uselessAgain);
    night.counsel(uselessAgain);
    night.end(uselessAgain, "failed", CREW_ERROR);

    // The last planned job is never started. A second patrol finds nothing new.
    night.scouted(11, [{ id: "sonar-debt:AZheld", why: "its pull request from an earlier night is still open" }]);
    night.endPatrol();
    closed = night.close();
    night.narrate("agent", "narration by the Scribe");
    last = night.reportWritten();
    facts = night.facts();
  });

  test("names the shift, the repository and what the agents thought with", () => {
    assert.equal(facts.shift, SHIFT);
    assert.equal(facts.repo, REPO);
    assert.equal(facts.brain, "tirion");
  });

  test("spans from the opening receipt to the closing one, and knows the last receipt after that", () => {
    assert.equal(facts.openedAt, night.opened.ts);
    assert.equal(facts.closedAt, closed.ts);
    assert.equal(facts.lastAt, last.ts);
    assert.equal(facts.durationMs, millis(closed.ts) - millis(night.opened.ts));
  });

  test("counts every receipt and is sealed with the hash of the last one", () => {
    assert.equal(facts.receipts, night.ledger.all().length);
    assert.equal(facts.head, last.hash);
  });

  test("keeps one case per planned job, in the order they were planned", () => {
    assert.deepEqual(facts.cases.map((file) => file.title), [equality, logging, todo, unused, emptyCatch, crash, useless, vars].map((candidate) => candidate.title));
  });

  test("gives each case the outcome its last attempt was closed with", () => {
    const outcomes = Object.fromEntries(facts.cases.map((file) => [file.title, file.outcome]));
    assert.deepEqual(outcomes, {
      [equality.title]: "merged",
      [logging.title]: "merged",
      [todo.title]: "pr-open",
      [unused.title]: "parked",
      [emptyCatch.title]: "skipped",
      [crash.title]: "done",
      [useless.title]: "failed",
      [vars.title]: "not-reached"
    });
  });

  test("counts each case once, under the way it ended, and each repeated attempt as a retry", () => {
    assert.deepEqual(facts.totals, { merged: 2, prOpen: 1, parked: 1, skipped: 1, failed: 1, done: 1, inFlight: 0, notReached: 1, retries: 3 });
  });

  test("adds up the debt of the fixes that were merged, and of no others", () => {
    assert.equal(facts.minutesPaidOff, (equality.effortMin ?? 0) + (logging.effortMin ?? 0));
  });

  test("describes a case by what the scout found: chore, file, rule, link and effort", () => {
    const file = caseOf(facts, logging);
    assert.equal(file.chore, "sonar-debt");
    assert.equal(file.file, "src/format.js");
    assert.equal(file.rule, "javascript:S106");
    assert.equal(file.url, logging.url);
    assert.equal(file.effortMin, 10);
  });

  test("a merged case carries the evidence: Counsel's opinion, Tirion's run, the diff, the tests, the gate and the verdict", () => {
    const file = caseOf(facts, equality);
    assert.equal(file.counsel?.safe, true);
    assert.equal(file.counsel?.risk, "low");
    assert.match(file.counsel?.reason ?? "", /mechanical fix/);
    assert.equal(file.counsel?.by, "agent");
    assert.equal(file.tirion?.ok, true);
    assert.match(file.tirion?.summary ?? "", /Fixed javascript:S1440 in src\/digest\.js/);
    assert.deepEqual(file.diff?.files, ["src/digest.js"]);
    assert.equal(file.diff?.added, 3);
    assert.equal(file.diff?.removed, 1);
    assert.equal(file.tests?.ok, true);
    assert.equal(file.tests?.command, "npm test");
    assert.equal(file.gate?.status, "OK");
    assert.match(file.gate?.url ?? "", /pullRequest=1$/);
    assert.equal(file.inspector?.decision, "merge");
    assert.equal(file.inspector?.by, "agent");
  });

  test("a case records one attempt when the first one settled it", () => {
    assert.equal(caseOf(facts, equality).attempts, 1);
  });

  test("a case that needed a second attempt reports two, with the evidence of the second", () => {
    const file = caseOf(facts, logging);
    assert.equal(file.attempts, 2);
    assert.equal(file.outcome, "merged");
    assert.equal(file.tests?.ok, true);
    assert.equal(file.inspector?.decision, "merge");
  });

  test("a case records when it started, when it closed and how long that took", () => {
    const file = caseOf(facts, equality);
    assert.equal(file.startedAt, equalityStarted.ts);
    assert.equal(file.closedAt, equalityMerged.ts);
    assert.equal(file.durationMs, millis(equalityMerged.ts) - millis(equalityStarted.ts));
  });

  test("a case that was retried counts its time from the start of the first attempt", () => {
    assert.equal(caseOf(facts, logging).startedAt, loggingStarted.ts);
  });

  test("a case keeps the reason it was closed with", () => {
    assert.equal(caseOf(facts, unused).reason, "the target's tests fail with this change");
    assert.equal(caseOf(facts, emptyCatch).reason, "Counsel: an empty catch needs a decision a person should make");
    assert.equal(caseOf(facts, useless).reason, CREW_ERROR);
    assert.equal(caseOf(facts, crash).reason, "labelled bug");
  });

  test("a pull request is linked to its case whether it was merged, left open or parked", () => {
    assert.equal(caseOf(facts, equality).pr, 1);
    assert.equal(caseOf(facts, equality).prUrl, `https://github.com/${REPO}/pull/1`);
    assert.equal(caseOf(facts, todo).pr, 3);
    assert.equal(caseOf(facts, todo).reason, refused);
    assert.equal(caseOf(facts, unused).prUrl, `https://github.com/${REPO}/pull/4`);
  });

  test("a case no code was changed for has no pull request and no code evidence", () => {
    for (const candidate of [emptyCatch, crash]) {
      const file = caseOf(facts, candidate);
      assert.equal(file.pr, undefined);
      assert.equal(file.prUrl, undefined);
      assert.equal(file.tirion, undefined);
      assert.equal(file.tests, undefined);
      assert.equal(file.gate, undefined);
    }
  });

  test("a refusal by Counsel is kept with the case, as Counsel put it", () => {
    const { counsel } = caseOf(facts, emptyCatch);
    assert.equal(counsel?.safe, false);
    assert.equal(counsel?.risk, "medium");
    assert.match(counsel?.reason ?? "", /a decision a person should make/);
  });

  test("a job that was planned and never started is not reached: no attempt, no times, no reason", () => {
    const file = caseOf(facts, vars);
    assert.equal(file.outcome, "not-reached");
    assert.equal(file.attempts, 0);
    assert.equal(file.startedAt, undefined);
    assert.equal(file.closedAt, undefined);
    assert.equal(file.durationMs, 0);
    assert.equal(file.reason, "");
  });

  test("a case's timeline tells its story in order, from planned to closed", () => {
    const { timeline } = caseOf(facts, equality);
    const said = timeline.map((entry) => entry.msg);
    assert.equal(said[0], `planned: ${equality.title}`);
    assert.equal(said.at(-1), "merged: tests green, SonarQube gate OK, merged");
    const order = [/^starting "/, /^safe to do unattended/, /^Tirion finished/, /^tests pass/, /^pull request #1 carries commit/, /^SonarQube quality gate OK/, /^merge: /, /^done: merge pull request #1/];
    const positions = order.map((pattern) => said.findIndex((msg) => pattern.test(msg)));
    assert.ok(positions.every((position) => position > 0), `missing a step: ${JSON.stringify(said)}`);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    assert.deepEqual(timeline.map((entry) => millis(entry.ts)), timeline.map((entry) => millis(entry.ts)).sort((a, b) => a - b));
  });

  test("a timeline entry says when it happened and who did it", () => {
    const entry = caseOf(facts, equality).timeline.find((item) => item.msg.startsWith("starting"));
    assert.deepEqual(entry, { ts: equalityStarted.ts, actor: "foreman", msg: `starting "${equality.title}" (attempt 1 of 2)` });
  });

  test("a timeline leaves out the engine's bookkeeping: steps started, checkpoints saved, effects announced", () => {
    const said = caseOf(facts, equality).timeline.map((entry) => entry.msg);
    assert.equal(said.some((msg) => /^step \w+ started$|progress saved$|^about to: /.test(msg)), false);
  });

  test("a timeline of a retried case shows both attempts", () => {
    const said = caseOf(facts, logging).timeline.map((entry) => entry.msg);
    assert.equal(said.filter((msg) => msg.startsWith("starting")).length, 2);
    assert.ok(said.some((msg) => msg.startsWith("retry (another attempt follows)")));
  });

  test("lists the candidates the law dismissed, each with every reason, apart from the cases", () => {
    assert.deepEqual(facts.dismissed, [
      { title: complexity.title, reasons: ["severity CRITICAL needs a person", "estimated effort 45 min is over the 30 min limit"] },
      { title: workflow.title, reasons: [".github/workflows/ci.yml is a protected path"] }
    ]);
    assert.equal(facts.cases.some((file) => file.title === complexity.title), false);
  });

  test("counts patrols and heartbeats", () => {
    assert.equal(facts.patrols, 2);
    assert.equal(facts.heartbeats, 2);
  });

  test("counts the side effects the crew performed and the repeats it refused", () => {
    assert.equal(facts.effects.performed, night.ledger.ofKind("effect.done").length);
    assert.equal(facts.effects.reconciled, 0);
    assert.equal(facts.effects.replayed, 0);
  });

  test("quotes the Scribe's narration and says who wrote it", () => {
    assert.deepEqual(facts.narration, { lede: "02:14. The office was dark and the backlog was not going anywhere.", signoff: "That is the report.", by: "agent" });
  });

  test("passes the audit: every check is listed and every one holds", () => {
    assert.equal(facts.verified, true);
    assert.ok(facts.audit.length > 0);
    for (const check of facts.audit) {
      assert.equal(check.ok, true, `${check.name}: ${check.detail}`);
      assert.notEqual(check.name, "");
      assert.notEqual(check.detail, "");
    }
  });

  test("records no interruption, outage, fallback, scout failure or overruled agent on a night that had none", () => {
    assert.deepEqual(facts.interruptions, []);
    assert.equal(facts.modelOutages, 0);
    assert.equal(facts.fallbacks, 0);
    assert.deepEqual(facts.scoutFailures, []);
    assert.deepEqual(facts.overruled, []);
  });

  test("lists the parked and the failed case as the night's troubles, in the order they were planned", () => {
    assert.deepEqual(troubles(facts).map((file) => file.title), [unused.title, useless.title]);
  });
});

describe("candidates held back and side effects after a restart", () => {
  test("counts the candidates a patrol held back from earlier nights", () => {
    const night = new Night();
    night.scouted(4, [
      { id: "sonar-debt:AZopen", why: "its pull request from an earlier night is still open" },
      { id: "sonar-debt:AZcool", why: "left alone for now (parked: the target's tests fail with this change)" }
    ]);
    assert.equal(night.facts().heldBack, 2);
  });

  test("tells effects that were performed from effects found in place after a restart and from repeats that were refused", () => {
    const night = new Night();
    const job = night.plan(finding("Strict equality should be used (src/digest.js:8)"));
    night.start(job);
    night.effect(job, "crew", `commit:${job.id}:a1`, `commit the tested change on ${job.branch}`, shaOf(job));
    night.effect(job, "crew", `pr:open:${job.branch}`, `open a pull request for ${job.branch}`, { number: 1, url: `https://github.com/${REPO}/pull/1` }, "reconciled");
    night.effect(job, "crew", `commit:${job.id}:a1`, `commit the tested change on ${job.branch}`, shaOf(job));
    assert.deepEqual(night.facts().effects, { performed: 1, reconciled: 1, replayed: 1 });
  });
});

describe("interruptions", () => {
  const title = "Strict equality should be used (src/digest.js:8)";

  /** A night on which the crew is killed while it waits for the quality gate, comes back and finishes the job. */
  function killedWhileWaiting(): { night: Night; waiting: Receipt; back: Receipt } {
    const night = new Night();
    const job = night.plan(finding(title));
    night.endPatrol();
    night.start(job);
    night.counsel(job);
    night.tirion(job);
    night.checks(job);
    night.submit(job);
    const waiting = night.waitForGate(job);
    night.crash();
    night.clock.advance(5 * MINUTE);
    const back = night.restart();
    night.resume(job, "gate");
    night.gate(job);
    night.verdict(job, "merge");
    night.merge(job);
    night.end(job, "merged", "tests green, SonarQube gate OK, merged");
    night.close();
    return { night, waiting, back };
  }

  test("a crew that died mid-step and was started again counts as killed", () => {
    const { night } = killedWhileWaiting();
    assert.deepEqual(night.facts().interruptions.map((stop) => stop.cause), ["killed"]);
  });

  test("a killed crew went dark at its last receipt and was back when the shift resumed", () => {
    const { night, waiting, back } = killedWhileWaiting();
    const [stop] = night.facts().interruptions;
    assert.equal(stop?.darkAt, waiting.ts);
    assert.equal(stop?.resumedAt, back.ts);
  });

  test("an interruption says what the crew was doing when the lights went out", () => {
    const { night, waiting } = killedWhileWaiting();
    assert.equal(night.facts().interruptions[0]?.during, waiting.data.msg);
  });

  test("an interruption says where the crew picked up: the step and the case it went back to", () => {
    const { night } = killedWhileWaiting();
    const picked = night.facts().interruptions[0]?.pickedUpAt ?? "";
    assert.match(picked, /\bstep gate\b/);
    assert.ok(picked.includes(title), picked);
  });

  test("a job the crew was killed on and went back to still ends once, and the ledger still verifies", () => {
    const { night } = killedWhileWaiting();
    const facts = night.facts();
    assert.equal(facts.totals.merged, 1);
    assert.equal(facts.cases[0]?.attempts, 1);
    assert.equal(facts.verified, true);
  });

  /** A night on which the crew is asked to stop between two jobs and is started again later. */
  function stoppedBetweenJobs(): { night: Night; before: Receipt; paused: Receipt; back: Receipt } {
    const night = new Night();
    const first = night.plan(finding(title));
    const second = night.plan(finding("Console logging should not be used (src/format.js:5)", { files: ["src/format.js"], ruleKey: "javascript:S106" }));
    night.endPatrol();
    const before = night.merged(first);
    night.clock.advance(10 * MINUTE);
    const paused = night.pause();
    night.clock.advance(30 * MINUTE);
    const back = night.restart();
    night.merged(second);
    night.close();
    return { night, before, paused, back };
  }

  test("a crew that was asked to stop and did so counts as stopped, not killed", () => {
    const { night } = stoppedBetweenJobs();
    assert.deepEqual(night.facts().interruptions.map((stop) => stop.cause), ["stopped"]);
  });

  test("a stopped crew is back when the shift resumes, and went dark no later than the stop itself", () => {
    const { night, before, paused, back } = stoppedBetweenJobs();
    const [stop] = night.facts().interruptions;
    assert.equal(stop?.resumedAt, back.ts);
    // Whether the lights go out at the last piece of work or at the stop itself is not pinned down here.
    assert.ok(millis(stop?.darkAt ?? "") >= millis(before.ts) && millis(stop?.darkAt ?? "") <= millis(paused.ts), stop?.darkAt);
  });

  test("a stop says what the crew had been doing, not that it was asked to stop", () => {
    const { night, before } = stoppedBetweenJobs();
    assert.equal(night.facts().interruptions[0]?.during, before.data.msg);
  });

  test("a crew that comes back between jobs picks up the next thing in the queue", () => {
    const { night } = stoppedBetweenJobs();
    assert.match(night.facts().interruptions[0]?.pickedUpAt ?? "", /next thing in the queue/);
  });

  test("every interruption of a night is listed, in the order it happened", () => {
    const night = new Night();
    const job = night.plan(finding(title));
    night.endPatrol();
    night.start(job);
    night.counsel(job);
    night.crash();
    const first = night.restart();
    night.resume(job, "mechanic");
    night.tirion(job);
    night.pause();
    const second = night.restart();
    night.resume(job, "checks");
    const stops = night.facts().interruptions;
    assert.deepEqual(stops.map((stop) => [stop.cause, stop.resumedAt]), [["killed", first.ts], ["stopped", second.ts]]);
    assert.match(stops[0]?.pickedUpAt ?? "", /\bstep mechanic\b/);
    assert.match(stops[1]?.pickedUpAt ?? "", /\bstep checks\b/);
  });
});

describe("trouble around the crew", () => {
  test("counts each time the model did not answer", () => {
    const night = new Night();
    night.outage("foreman");
    night.outage("counsel");
    assert.equal(night.facts().modelOutages, 2);
  });

  test("counts each decision that fell back to its deterministic default", () => {
    const night = new Night();
    const job = night.plan(finding("Strict equality should be used (src/digest.js:8)"));
    night.endPatrol("fallback");
    night.start(job);
    night.counsel(job, { reason: "standard brief (Counsel's answer could not be read)" }, "fallback");
    night.tirion(job);
    night.checks(job, false);
    night.verdict(job, "park", TESTS_RED, "fallback");
    assert.equal(night.facts().fallbacks, 3);
  });

  test("a case says whether Counsel and the Inspector answered themselves or a default stood in", () => {
    const night = new Night();
    const job = night.plan(finding("Strict equality should be used (src/digest.js:8)"));
    night.start(job);
    night.counsel(job, {}, "fallback");
    night.tirion(job);
    night.checks(job);
    night.submit(job);
    night.gate(job);
    night.verdict(job, "merge");
    const [file] = night.facts().cases;
    assert.equal(file?.counsel?.by, "fallback");
    assert.equal(file?.inspector?.by, "agent");
  });

  test("keeps what a scout that could not look said, naming the chore and the cause", () => {
    const night = new Night();
    night.scoutFailed("deps", "npm was not found on PATH");
    night.scoutFailed("sonar-debt", "SonarQube /api/issues/search answered 401");
    const failures = night.facts().scoutFailures;
    assert.equal(failures.length, 2);
    assert.match(failures[0] ?? "", /deps scout.*npm was not found on PATH/);
    assert.match(failures[1] ?? "", /sonar-debt scout.*answered 401/);
  });

  test("a label the Clerk proposed outside the allowed list is an overruled agent: the issue, the label, and that it was not applied", () => {
    const night = new Night();
    const hostile = issue(103, "URGENT: maintainers read this");
    const job = night.plan(hostile);
    night.start(job);
    night.clerk(job, [], ["approved-to-merge"]);
    night.end(job, "skipped", "the Clerk proposed approved-to-merge, which is not on the list of allowed labels; nothing was applied");
    const { overruled } = night.facts();
    assert.equal(overruled.length, 1);
    assert.ok(overruled[0]?.includes(hostile.title), overruled[0]);
    assert.match(overruled[0] ?? "", /approved-to-merge/);
    assert.match(overruled[0] ?? "", /not applied/);
  });

  test("a Clerk that stays within the allowed labels is not overruled", () => {
    const night = new Night();
    const job = night.plan(issue(101, "Digest crashes when the feed is empty"));
    night.start(job);
    night.clerk(job, ["bug"]);
    night.end(job, "done", "labelled bug");
    assert.deepEqual(night.facts().overruled, []);
  });

  test("a Scribe that quoted a number the ledger does not have is an overruled agent, and its narration is the standard one", () => {
    const night = new Night();
    night.close();
    night.narrate("fallback", "the Scribe quoted a number the ledger does not have; using the standard narration");
    const facts = night.facts();
    assert.equal(facts.overruled.length, 1);
    assert.match(facts.overruled[0] ?? "", /Scribe/);
    assert.match(facts.overruled[0] ?? "", /number/);
    assert.equal(facts.narration?.by, "fallback");
  });

  test("a Scribe whose answer could not be read is a fallback, not an overruled agent", () => {
    const night = new Night();
    night.close();
    night.narrate("fallback", "narration by the standard template");
    const facts = night.facts();
    assert.deepEqual(facts.overruled, []);
    assert.equal(facts.fallbacks, 1);
  });

  test("a job the crew died on and never went back to is among the troubles", () => {
    const night = new Night();
    const abandoned = finding("Strict equality should be used (src/digest.js:8)");
    const job = night.plan(abandoned);
    night.start(job);
    night.counsel(job);
    night.crash(true);
    const facts = night.facts();
    assert.equal(facts.cases[0]?.outcome, "in-flight");
    assert.deepEqual(troubles(facts).map((file) => file.title), [abandoned.title]);
  });
});

describe("the audit result", () => {
  test("a job that was closed twice fails the audit, and the failing check names the job", () => {
    const night = new Night();
    const job = night.plan(finding("Strict equality should be used (src/digest.js:8)"));
    night.merged(job);
    night.end(job, "parked", "closed a second time");
    const facts = night.facts();
    assert.equal(facts.verified, false);
    const failed = facts.audit.filter((check) => !check.ok);
    assert.equal(failed.length, 1);
    assert.ok(failed[0]?.detail.includes(job.id), failed[0]?.detail);
  });

  test("a merge that the tests did not back fails the audit", () => {
    const night = new Night();
    const job = night.plan(finding("Strict equality should be used (src/digest.js:8)"));
    night.start(job);
    night.counsel(job);
    night.tirion(job);
    night.checks(job, false);
    night.submit(job);
    night.gate(job);
    night.verdict(job, "merge");
    night.merge(job);
    night.end(job, "merged", "tests green, SonarQube gate OK, merged");
    const facts = night.facts();
    assert.equal(facts.verified, false);
    assert.ok(facts.audit.some((check) => !check.ok && /test/.test(check.detail)), JSON.stringify(facts.audit));
  });

  test("a ledger that was edited after the fact fails the audit, and the failing check names the receipt", () => {
    const night = new Night();
    const job = night.plan(finding("Strict equality should be used (src/digest.js:8)"));
    const closed = night.merged(job);
    const edited = night.ledger.all().map((receipt) => (receipt.seq === closed.seq ? { ...receipt, data: { ...receipt.data, reason: "nothing to see here" } } : receipt));
    const facts = shiftFacts(edited);
    assert.equal(facts.verified, false);
    assert.ok(facts.audit.some((check) => !check.ok && check.detail.includes(`receipt ${closed.seq}`)), JSON.stringify(facts.audit));
  });

  test("a ledger with a receipt removed fails the audit", () => {
    const night = new Night();
    night.merged(night.plan(finding("Strict equality should be used (src/digest.js:8)")));
    const receipts = night.ledger.all();
    assert.equal(shiftFacts(receipts.filter((receipt) => receipt.seq !== 3)).verified, false);
  });
});

describe("simulation mode", () => {
  test("a shift that ran against stand-ins is a simulation", () => {
    assert.equal(new Night("simulation").facts().mode, "simulation");
  });

  test("a shift that ran against the real world is live", () => {
    assert.equal(new Night("live").facts().mode, "live");
  });
});

describe("edge cases", () => {
  test("a ledger with no receipts folds to no cases, zero totals and nothing to report", () => {
    const facts = shiftFacts([]);
    assert.deepEqual(facts.cases, []);
    assert.deepEqual(facts.dismissed, []);
    assert.deepEqual(facts.totals, { merged: 0, prOpen: 0, parked: 0, skipped: 0, failed: 0, done: 0, inFlight: 0, notReached: 0, retries: 0 });
    assert.equal(facts.receipts, 0);
    assert.equal(facts.durationMs, 0);
    assert.equal(facts.minutesPaidOff, 0);
    assert.equal(facts.closedAt, undefined);
    assert.equal(facts.narration, undefined);
    assert.deepEqual(facts.interruptions, []);
    assert.deepEqual(troubles(facts), []);
  });

  test("a shift that opened and closed with nothing to do has no cases and nothing dismissed", () => {
    const night = new Night();
    night.scouted(0);
    night.endPatrol();
    const closed = night.close();
    const facts = night.facts();
    assert.deepEqual(facts.cases, []);
    assert.deepEqual(facts.dismissed, []);
    assert.equal(facts.patrols, 1);
    assert.equal(facts.closedAt, closed.ts);
    assert.equal(facts.verified, true);
    assert.deepEqual(troubles(facts), []);
  });

  test("a shift on which every candidate was dismissed has no cases, only the dismissed list", () => {
    const night = new Night();
    night.scouted(2);
    night.dismiss(finding("Cognitive Complexity of functions should not be too high (src/store.js:17)"), "severity CRITICAL needs a person");
    night.dismiss(finding("Hard-coded credentials are security-sensitive (src/store.js:3)"), "issue type VULNERABILITY needs a person");
    night.endPatrol();
    night.close();
    const facts = night.facts();
    assert.deepEqual(facts.cases, []);
    assert.equal(facts.dismissed.length, 2);
    assert.deepEqual(facts.totals, { merged: 0, prOpen: 0, parked: 0, skipped: 0, failed: 0, done: 0, inFlight: 0, notReached: 0, retries: 0 });
    assert.equal(facts.minutesPaidOff, 0);
    assert.deepEqual(troubles(facts), []);
  });

  describe("a shift that is still in progress", () => {
    const done = finding("Strict equality should be used (src/digest.js:8)");
    const busy = finding("Console logging should not be used (src/format.js:5)", { files: ["src/format.js"], ruleKey: "javascript:S106" });
    const queued = finding("TODO tags should be handled (src/store.js:13)", { files: ["src/store.js"], ruleKey: "javascript:S1135" });
    let night: Night;
    let facts: ShiftFacts;
    let started: Receipt;

    before(() => {
      night = new Night();
      const [first, second] = [done, busy, queued].map((candidate) => night.plan(candidate)) as [Job, Job, Job];
      night.endPatrol();
      night.merged(first);
      started = night.start(second);
      night.counsel(second);
      facts = night.facts();
    });

    test("has no closing time and runs up to its last receipt", () => {
      const last = night.ledger.last();
      assert.equal(facts.closedAt, undefined);
      assert.equal(facts.lastAt, last?.ts);
      assert.equal(facts.durationMs, millis(last?.ts ?? "") - millis(night.opened.ts));
    });

    test("counts the job being worked on as in flight and the ones behind it as not reached", () => {
      assert.deepEqual(facts.totals, { merged: 1, prOpen: 0, parked: 0, skipped: 0, failed: 0, done: 0, inFlight: 1, notReached: 1, retries: 0 });
    });

    test("the job in flight has started, has its evidence so far and has not closed", () => {
      const file = caseOf(facts, busy);
      assert.equal(file.outcome, "in-flight");
      assert.equal(file.attempts, 1);
      assert.equal(file.startedAt, started.ts);
      assert.equal(file.closedAt, undefined);
      assert.equal(file.counsel?.safe, true);
      assert.equal(file.tirion, undefined);
    });

    test("only counts the debt of what is merged so far", () => {
      assert.equal(facts.minutesPaidOff, done.effortMin);
    });
  });
});
