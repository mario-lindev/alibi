/**
 * The words of the morning report that no model writes: the standard narration, the list of what
 * went wrong, the Markdown report, the chat digest and the voice script. Each test writes a
 * night's ledger through the real `Ledger`, in the receipts the crew writes, and reads the words
 * that are drawn from it.
 */
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import type { Ledger } from "../../src/ledger/ledger.ts";
import { shiftFacts, type CaseOutcome, type ShiftFacts } from "../../src/report/facts.ts";
import { chatDigest, markdownReport, narrationOf, OUTCOME_LABEL, sentence, spokenDuration, standardNarration, voiceScript, wentWrong } from "../../src/report/words.ts";
import type { Candidate, GateReading, Job, JobOutcome, Receipt } from "../../src/types.ts";
import { steppingClock, type SteppingClock } from "../helpers/fixtures.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const REPO = "acme/web";
const SHIFT = "2026-12-18-0214";
const MINUTE = 60_000;
const LAW = { merge: "auto", maxAttempts: 2, maxChangedFiles: 4, maxChangedLines: 120, maxJobsPerShift: 40 };

const MERGED = "tests green, SonarQube gate OK, merged";
const TESTS_RED = "the target's tests fail with this change";
const GATE_RED = "SonarQube quality gate is ERROR; the change adds 1 new SonarQube issue(s)";
const CREW_ERROR = "the crew hit an error: the staged change is not the change that was tested; refusing to commit it";

type Mode = "live" | "simulation";

/** A planned job, and the number its pull request gets if it comes to one. */
interface Planned extends Job {
  readonly pr: number;
}

/** How far an attempt got: without `tests` no change was checked, without `gate` no pull request was opened. */
interface Evidence {
  readonly tests?: boolean;
  readonly gate?: GateReading["status"];
}

const scratches: Array<() => void> = [];
after(() => {
  for (const dispose of scratches) dispose();
});

/** A SonarQube finding as the sonar-debt scout hands it over. */
function finding(title: string, more: Partial<Candidate> = {}): Candidate {
  return { id: `sonar-debt:${title}`, chore: "sonar-debt", title, detail: `SonarQube issue: ${title}.`, files: ["src/digest.js"], ruleKey: "javascript:S1440", severity: "MINOR", issueType: "CODE_SMELL", effortMin: 5, line: 8, url: "https://sonarcloud.io/project/issues?id=acme_web&open=AZ1", changesCode: true, ...more };
}

/** An unlabelled GitHub issue as the triage scout hands it over. */
function issue(number: number, title: string): Candidate {
  return { id: `triage:#${number}`, chore: "triage", title: `Issue #${number}: ${title}`, detail: "It throws instead of returning an empty digest.", files: [], url: `https://github.com/${REPO}/issues/${number}`, changesCode: false };
}

/**
 * One night's ledger, written through the real `Ledger` in the receipt kinds and data shapes the
 * crew writes. The shift opens with the night; every receipt is a minute after the one before.
 */
class Night {
  readonly clock: SteppingClock = steppingClock("2026-12-18T02:14:00", MINUTE);
  readonly ledger: Ledger;
  readonly opened: Receipt;

  constructor(mode: Mode = "live") {
    const { ledger, dispose } = scratchLedger(SHIFT, this.clock);
    scratches.push(dispose);
    this.ledger = ledger;
    this.opened = ledger.note("foreman", "shift.opened", `shift opened on ${REPO} for 8 h (crew pid 4100)`, { mode, repo: REPO, hours: 8, brain: "tirion", chores: ["sonar-debt", "triage"], law: LAW, pid: 4100 });
  }

  facts(): ShiftFacts {
    return shiftFacts(this.ledger.all());
  }

  plan(candidate: Candidate): Planned {
    const pr = this.ledger.ofKind("job.planned").length + 1;
    const id = `${candidate.chore}-${pr}`;
    this.ledger.note("foreman", "job.planned", `planned: ${candidate.title}`, { candidate, branch: `alibi/${id}`, patrol: 1 }, id);
    return { id, candidate, attempt: 1, branch: `alibi/${id}`, feedback: "", pr };
  }

  dismiss(candidate: Candidate, ...reasons: string[]): void {
    this.ledger.note("law", "candidate.dismissed", `left for a person: ${candidate.title} (${reasons.join("; ")})`, { candidate, reasons });
  }

  start(job: Planned): Receipt {
    return this.about(job, "foreman", "job.started", `starting "${job.candidate.title}" (attempt ${job.attempt} of ${LAW.maxAttempts})`, { thread: `${job.id}-a${job.attempt}`, branch: job.branch });
  }

  /** The rest of an attempt after its start, in the receipts the job workflow writes, closed with `outcome`. */
  finish(job: Planned, outcome: JobOutcome | "retry", reason: string, got: Evidence = {}): Receipt {
    const sha = `${job.pr}${job.attempt}`.padEnd(40, "c0de");
    const hash = `${job.pr}${job.attempt}`.padEnd(64, "d1ff");
    const pr = { number: job.pr, url: `https://github.com/${REPO}/pull/${job.pr}` };
    if (got.tests !== undefined) {
      this.about(job, "inspector", "diff.measured", "change is 1 file(s), +3 -1", { diff: { files: job.candidate.files, added: 3, removed: 1, hash } });
      this.about(job, "inspector", "checks.ran", `tests ${got.tests ? "pass" : "FAIL"} (npm test, 12s)`, { result: { ok: got.tests, command: "npm test", exitCode: got.tests ? 0 : 1, durationMs: 12_000, tail: "" }, hash });
    }
    if (got.gate !== undefined) {
      const reading: GateReading = { status: got.gate, sha, conditions: [], newIssues: [], url: `https://sonarcloud.io/summary/new_code?id=acme_web&pullRequest=${pr.number}` };
      this.about(job, "crew", "pr.submitted", `pull request #${pr.number} carries commit ${sha.slice(0, 7)}`, { pr: { ...pr, sha }, hash });
      this.about(job, "sonar", "gate.read", `SonarQube quality gate ${got.gate} for ${sha.slice(0, 7)}`, { reading });
    }
    if (outcome === "merged") {
      const key = `pr:merge:${pr.number}`;
      this.about(job, "inspector", "inspector.verdict", "merge: every check is green", { verdict: { decision: "merge", reason: "every check is green" }, by: "agent" });
      this.about(job, "law", "law.ruling", "merge allowed: every condition has a green receipt", { stage: "merge", allowed: true, reasons: [], sha });
      this.ledger.note("crew", "effect.intent", `about to: merge pull request #${pr.number} at ${sha.slice(0, 7)}`, { key }, job.id);
      this.ledger.note("crew", "effect.done", `done: merge pull request #${pr.number} at ${sha.slice(0, 7)}`, { key, via: "performed", result: { merged: true, sha } }, job.id);
    }
    const link = got.gate === undefined ? {} : { pr: pr.number, prUrl: pr.url };
    return this.about(job, "foreman", "job.closed", `${outcome}${outcome === "retry" ? " (another attempt follows)" : ""}: ${reason}`, { outcome, reason, ...link });
  }

  attempt(job: Planned, outcome: JobOutcome, reason: string, got: Evidence = {}): Receipt {
    this.start(job);
    return this.finish(job, outcome, reason, got);
  }

  merged(job: Planned): Receipt {
    return this.attempt(job, "merged", MERGED, { tests: true, gate: "OK" });
  }

  /** An attempt that fails in a way worth another try. Returns the job as its next attempt sees it. */
  retry(job: Planned, reason: string, got: Evidence): Planned {
    this.start(job);
    this.finish(job, "retry", reason, got);
    return { ...job, attempt: job.attempt + 1, feedback: `What went wrong before: ${reason}.` };
  }

  /** The Clerk's proposal for an issue. A label outside the allowed list is dropped, and then nothing is applied. */
  label(job: Planned, labels: readonly string[], dropped: readonly string[] = []): Receipt {
    const reason = labels.length > 0 ? "it describes behaviour that is wrong" : `the Clerk proposed ${dropped.join(", ")}, which is not on the list of allowed labels`;
    this.start(job);
    this.about(job, "clerk", "clerk.proposal", labels.length > 0 ? `proposes ${labels.join(", ")}: ${reason}` : reason, { labels, reason, dropped, by: "agent" });
    return labels.length > 0 ? this.finish(job, "done", `labelled ${labels.join(", ")}`) : this.finish(job, "skipped", `${reason}; nothing was applied`);
  }

  /** The supervisor finds the crew dead and starts it again. */
  crash(): Receipt {
    return this.ledger.note("supervisor", "crash.detected", "the crew was killed (SIGKILL); starting it again (restart 1 of 20)", { code: null, signal: "SIGKILL", restart: 1 });
  }

  pause(): Receipt {
    return this.ledger.note("foreman", "shift.paused", "stopped on request (SIGTERM); start the crew again to carry on", { signal: "SIGTERM" });
  }

  restart(): Receipt {
    return this.ledger.note("foreman", "shift.resumed", "crew restarted (pid 4217); carrying on", { pid: 4217 });
  }

  /** A restarted crew goes back to a job, and Omega carries on at the step `node`. */
  resume(job: Planned, node: string): void {
    const thread = `${job.id}-a${job.attempt}`;
    this.about(job, "foreman", "job.resumed", `back on "${job.candidate.title}" after a restart; Omega continues from the last checkpoint`, { thread });
    this.ledger.note("omega", "step.started", `step ${node} started`, { node, thread, attempt: job.attempt }, job.id);
  }

  outage(agent: string): void {
    const error = "connect ECONNREFUSED 127.0.0.1:11434";
    this.ledger.note(agent, "model.unavailable", `the model did not answer (${error}); using the deterministic default`, { error });
  }

  scoutFailed(chore: string, why: string): void {
    this.ledger.note("scout", "scout.failed", `the ${chore} scout could not look: ${why}`, { chore });
  }

  /** Ends a patrol's planning. `by` says whether the Foreman's own order was used or the default one. */
  endPatrol(by: "agent" | "fallback"): void {
    const jobs = this.ledger.ofKind("job.planned").length;
    this.ledger.note("foreman", "plan.done", `patrol 1: ${jobs} job(s) planned, 0 left for a person`, { patrol: 1, planned: jobs, dismissed: 0, by, rationale: "cheapest fixes first" });
  }

  close(): Receipt {
    const jobs = this.ledger.ofKind("job.planned").length;
    const started = new Set(this.ledger.ofKind("job.started").map((receipt) => receipt.job)).size;
    return this.ledger.note("foreman", "shift.closed", `shift closed: ${started} of ${jobs} job(s) reached`, { jobs, notReached: jobs - started });
  }

  /** The narration the report workflow settled on. `why` is the receipt's message. */
  narrate(by: "agent" | "fallback", why: string, lede: string, signoff: string): void {
    this.ledger.note("scribe", "scribe.narration", why, { lede, signoff, by });
  }

  private about(job: Planned, actor: string, kind: string, msg: string, data: Record<string, unknown> = {}): Receipt {
    return this.ledger.note(actor, kind, msg, { attempt: job.attempt, ...data }, job.id);
  }
}

/** Builds a night the first time it is asked for, and hands out the same one after that. */
function once<T>(build: () => T): () => T {
  let built: { readonly value: T } | undefined;
  return () => {
    built ??= { value: build() };
    return built.value;
  };
}

/** `HH:MM` as a receipt's own timestamp has it. */
const clock = (receipt: Receipt): string => receipt.ts.slice(11, 16);

const equality = finding("Strict equality should be used (src/digest.js:8)");
const logging = finding("Console logging should not be used (src/format.js:5)", { files: ["src/format.js"], ruleKey: "javascript:S106", effortMin: 10 });
const todo = finding("TODO tags should be handled (src/store.js:13)", { files: ["src/store.js"], ruleKey: "javascript:S1135", effortMin: 10 });
const unused = finding("Unused imports should be removed (src/store.js:2)", { files: ["src/store.js"], ruleKey: "javascript:S1128", effortMin: 2 });
const emptyCatch = finding("Empty blocks should be removed or filled (src/store.js:7)", { files: ["src/store.js"], ruleKey: "javascript:S108", severity: "MAJOR" });
const feedIssue = issue(101, "Digest crashes when the feed is empty");
const useless = finding("Useless assignments should be removed (src/schedule.js:4)", { files: ["src/schedule.js"], ruleKey: "javascript:S1854" });
const vars = finding("Variables should be declared with let or const (src/digest.js:5)", { ruleKey: "javascript:S3504", effortMin: 2 });
const complexity = finding("Cognitive Complexity of functions should not be too high (src/store.js:17)", { files: ["src/store.js"], ruleKey: "javascript:S3776", severity: "CRITICAL", effortMin: 45 });
const workflow = finding("Actions should be pinned to a commit (.github/workflows/ci.yml:9)", { files: [".github/workflows/ci.yml"], ruleKey: "githubactions:S7637" });

interface Busy {
  readonly night: Night;
  readonly facts: ShiftFacts;
  /** The last receipt before the crew was killed. */
  readonly dark: Receipt;
  readonly closed: Receipt;
}

/**
 * A night with every kind of ending: two merges (one at the second attempt), a green pull request
 * left open, a parked case (after a retry), a refusal by Counsel, a labelled issue, a crew error
 * and a job that was never reached; two candidates left for a person; one kill between jobs.
 */
function busyNight(mode: Mode = "live"): Busy {
  const night = new Night(mode);
  const jobs = { equality: night.plan(equality), logging: night.plan(logging), todo: night.plan(todo), unused: night.plan(unused), emptyCatch: night.plan(emptyCatch), feedIssue: night.plan(feedIssue), useless: night.plan(useless), vars: night.plan(vars) };
  night.dismiss(complexity, "severity CRITICAL needs a person", "estimated effort 45 min is over the 30 min limit");
  night.dismiss(workflow, ".github/workflows/ci.yml is a protected path");
  night.merged(jobs.equality);
  const dark = night.merged(night.retry(jobs.logging, TESTS_RED, { tests: false }));
  night.crash();
  night.clock.advance(5 * MINUTE);
  night.restart();
  night.attempt(jobs.todo, "pr-open", "every check is green but merge of #3 was refused: head commit moved", { tests: true, gate: "OK" });
  night.attempt(night.retry(jobs.unused, GATE_RED, { tests: true, gate: "ERROR" }), "parked", TESTS_RED, { tests: false });
  night.attempt(jobs.emptyCatch, "skipped", "Counsel: an empty catch needs a decision a person should make");
  night.label(jobs.feedIssue, ["bug"]);
  night.attempt(jobs.useless, "failed", CREW_ERROR);
  const closed = night.close();
  return { night, facts: night.facts(), dark, closed };
}

const busy = once(busyNight);
const simulated = once(() => busyNight("simulation").facts);

/** A shift that opened, found nothing to do, and closed. */
const quiet = once(() => {
  const night = new Night();
  night.ledger.note("scout", "plan.candidates", "patrol 1: scouts found 0 candidate(s), 0 new, 0 held back", { patrol: 1, found: 0, fresh: 0, held: [] });
  night.ledger.note("foreman", "plan.done", "patrol 1: nothing new to do", { patrol: 1, planned: 0, dismissed: 0 });
  night.close();
  return night.facts();
});

/** A night on which two jobs were planned and both were merged at the first attempt. */
const clean = once(() => {
  const night = new Night();
  for (const job of [equality, logging].map((candidate) => night.plan(candidate))) night.merged(job);
  night.close();
  return night.facts();
});

/** A night on which the law left every candidate for a person. */
const allDismissed = once(() => {
  const night = new Night();
  night.dismiss(complexity, "severity CRITICAL needs a person");
  night.dismiss(workflow, ".github/workflows/ci.yml is a protected path");
  night.close();
  return night.facts();
});

/** A night whose receipts do not check out: one job has two endings. */
const closedTwice = once(() => {
  const night = new Night();
  const job = night.plan(equality);
  night.merged(job);
  night.finish(job, "parked", "closed a second time");
  night.close();
  return night.facts();
});

/** The lines under the Markdown heading `## heading`, blank ones left out. */
function section(markdown: string, heading: string): string[] {
  const lines = markdown.split("\n");
  const start = lines.indexOf(`## ${heading}`);
  assert.notEqual(start, -1, `the report has no section "${heading}"`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).filter((line) => line.trim() !== "");
}

/** The cells of a Markdown table row. A pipe behind a backslash does not end a cell. */
const cells = (row: string): string[] => row.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());

/** A Markdown table as one record per row, keyed by the header's cells. */
function table(lines: readonly string[]): Array<Record<string, string>> {
  const [header = "", , ...rows] = lines.filter((line) => line.startsWith("|"));
  const keys = cells(header);
  return rows.map((row) => Object.fromEntries(cells(row).map((cell, index) => [keys[index] ?? "", cell])));
}

/** The part of the Markdown report above its first section. */
const lead = (markdown: string): string[] => markdown.slice(0, markdown.indexOf("\n## ")).split("\n");

describe("sentence", () => {
  test("makes a sentence of a fragment: a capital first, a full stop last", () => {
    assert.equal(sentence("the target's tests fail with this change"), "The target's tests fail with this change.");
  });

  test("leaves a text alone that already ends like a sentence", () => {
    assert.equal(sentence("Merged."), "Merged.");
    assert.equal(sentence("why did it fail?"), "Why did it fail?");
    assert.equal(sentence("stop!"), "Stop!");
  });

  test("drops the white space around a text", () => {
    assert.equal(sentence("  head commit moved \n"), "Head commit moved.");
  });

  test("makes nothing of a blank text", () => {
    assert.equal(sentence(""), "");
    assert.equal(sentence("   "), "");
  });
});

describe("spokenDuration", () => {
  const spoken: ReadonlyArray<[number, string]> = [
    [1000, "1 second"],
    [20_000, "20 seconds"],
    [MINUTE, "1 minute"],
    [5 * MINUTE, "5 minutes"],
    [60 * MINUTE, "1 hour"],
    [120 * MINUTE, "2 hours"],
    [61 * MINUTE, "1 hour 1 minute"],
    [372 * MINUTE, "6 hours 12 minutes"]
  ];

  for (const [ms, words] of spoken) {
    test(`says ${ms} ms as "${words}"`, () => {
      assert.equal(spokenDuration(ms), words);
    });
  }

  test("leaves the seconds out once a duration is a minute or more", () => {
    assert.equal(spokenDuration(372 * MINUTE + 20_000), "6 hours 12 minutes");
    assert.equal(spokenDuration(2 * MINUTE + 10_000), "2 minutes");
  });
});

describe("OUTCOME_LABEL", () => {
  const outcomes: readonly CaseOutcome[] = ["merged", "pr-open", "parked", "skipped", "failed", "done", "in-flight", "not-reached"];

  test("has a label in plain words for every way a case can stand", () => {
    for (const outcome of outcomes) assert.match(OUTCOME_LABEL[outcome], /^[a-z]+( [a-z]+)*$/, outcome);
  });

  test("gives no two outcomes the same label", () => {
    assert.equal(new Set(outcomes.map((outcome) => OUTCOME_LABEL[outcome])).size, outcomes.length);
  });

  test("calls a merged case merged and a parked case parked", () => {
    assert.equal(OUTCOME_LABEL.merged, "merged");
    assert.equal(OUTCOME_LABEL.parked, "parked");
  });
});

describe("the standard narration", () => {
  test("opens with the time the shift opened and the number of cases on the desk", () => {
    const { night, facts } = busy();
    const { lede } = standardNarration(facts);
    assert.ok(lede.startsWith(`${clock(night.opened)}. `), lede);
    assert.match(lede, /\b8 cases\b/);
  });

  test("counts what closed clean, what waits for a signature and what would not crack", () => {
    const { lede } = standardNarration(busy().facts);
    assert.match(lede, /\b2 cases closed clean\b/);
    assert.match(lede, /\b1 more is green\b/);
    assert.match(lede, /\b2 cases would not crack\b/);
  });

  test("says how often the lights went out", () => {
    assert.match(standardNarration(busy().facts).lede, /lights went out 1 time\b/);
  });

  test("says a quiet night was quiet and that no work was invented", () => {
    const { lede } = standardNarration(quiet());
    assert.match(lede, /\b0 cases\b/);
    assert.match(lede, /quiet night/i);
    assert.match(lede, /did not invent/);
    assert.doesNotMatch(lede, /closed clean|is green|are green|would not crack|lights went out/);
  });

  test("leaves out what did not happen on a night without trouble", () => {
    const { lede } = standardNarration(clean());
    assert.match(lede, /\b2 cases closed clean\b/);
    assert.doesNotMatch(lede, /is green|are green|would not crack|lights went out|quiet night/i);
  });

  test("speaks of one case in the singular", () => {
    const night = new Night();
    night.attempt(night.plan(equality), "parked", TESTS_RED, { tests: false });
    night.close();
    const { lede } = standardNarration(night.facts());
    assert.match(lede, /\b1 case on the desk\b/);
    assert.match(lede, /\b1 case would not crack\. It is\b/);
  });

  test("signs off by pointing at the receipts when the audit holds", () => {
    assert.match(standardNarration(busy().facts).signoff, /alibi verify/);
  });

  test("signs off with a warning, not a voucher, when the audit fails", () => {
    const { signoff } = standardNarration(closedTwice());
    assert.match(signoff, /receipts do not check out/i);
    assert.match(signoff, /do not trust/i);
    assert.doesNotMatch(signoff, /has a receipt/);
  });

  test("is the same words every time for the same ledger", () => {
    const { night } = busy();
    assert.deepEqual(standardNarration(night.facts()), standardNarration(night.facts()));
  });
});

describe("narrationOf", () => {
  test("is the standard narration, marked as the template's, when the ledger has none", () => {
    const { facts } = busy();
    assert.deepEqual(narrationOf(facts), { ...standardNarration(facts), by: "template" });
  });

  test("is the Scribe's narration, marked as the agent's, when the ledger has one", () => {
    const night = new Night();
    night.close();
    night.narrate("agent", "narration by the Scribe", "The office was dark. Nobody called.", "That is the report.");
    assert.deepEqual(narrationOf(night.facts()), { lede: "The office was dark. Nobody called.", signoff: "That is the report.", by: "agent" });
  });

  test("is the narration the ledger recorded, marked as a fallback, when the Scribe was overruled", () => {
    const night = new Night();
    night.close();
    const standard = standardNarration(night.facts());
    night.narrate("fallback", "the Scribe quoted a number the ledger does not have; using the standard narration", standard.lede, standard.signoff);
    assert.deepEqual(narrationOf(night.facts()), { ...standard, by: "fallback" });
  });
});

describe("wentWrong", () => {
  const lineAbout = (facts: ShiftFacts, candidate: Candidate): string | undefined => wentWrong(facts).find((line) => line.startsWith(`${candidate.title}: `));

  test("has a line for every case that was parked or failed: its title, how it ended and why", () => {
    const { facts } = busy();
    const parked = lineAbout(facts, unused) ?? "";
    assert.ok(parked.includes(OUTCOME_LABEL.parked), parked);
    assert.ok(parked.endsWith("The target's tests fail with this change."), parked);
    const failed = lineAbout(facts, useless) ?? "";
    assert.ok(failed.includes(OUTCOME_LABEL.failed), failed);
    assert.ok(failed.includes("refusing to commit it"), failed);
  });

  test("has no line for a case that was merged, left open in green, left alone or labelled", () => {
    const { facts } = busy();
    for (const candidate of [equality, logging, todo, emptyCatch, feedIssue]) assert.equal(lineAbout(facts, candidate), undefined, candidate.title);
  });

  test("says when the crew was killed, how long it was away and where it picked up", () => {
    const { facts, dark } = busy();
    const line = wentWrong(facts).find((item) => /was killed/.test(item)) ?? "";
    assert.ok(line.includes(`at ${clock(dark)}`), line);
    assert.match(line, /\b7m 00s\b/);
    assert.match(line, /picked up at the next thing in the queue/);
  });

  test("names the step and the case the crew went back to after a kill in the middle of a job", () => {
    const night = new Night();
    const job = night.plan(equality);
    night.start(job);
    night.crash();
    night.restart();
    night.resume(job, "checks");
    night.finish(job, "merged", MERGED, { tests: true, gate: "OK" });
    const line = wentWrong(night.facts()).find((item) => /was killed/.test(item)) ?? "";
    assert.match(line, /picked up at step checks\b/);
    assert.ok(line.includes(equality.title), line);
  });

  test("says a stop on request was a stop on request, not a kill", () => {
    const night = new Night();
    night.merged(night.plan(equality));
    night.pause();
    night.restart();
    night.close();
    const lines = wentWrong(night.facts());
    assert.equal(lines.filter((line) => /stopped on request/.test(line)).length, 1);
    assert.equal(lines.some((line) => /killed/.test(line)), false);
  });

  test("counts the attempts that had to be repeated", () => {
    assert.ok(wentWrong(busy().facts).some((line) => /^2 attempts had to be repeated/.test(line)));
  });

  test("says how many planned jobs were not reached when the shift closed", () => {
    assert.ok(wentWrong(busy().facts).some((line) => /^1 planned job not reached/.test(line)));
  });

  test("says one thing per line: nothing is listed twice and nothing else is listed", () => {
    // Two stuck cases, one kill, the retries, the job that was not reached.
    assert.equal(wentWrong(busy().facts).length, 5);
  });

  test("says how often the model did not answer, and that defaults were used", () => {
    const night = new Night();
    night.outage("foreman");
    night.outage("counsel");
    night.close();
    const line = wentWrong(night.facts()).find((item) => /model did not answer/.test(item)) ?? "";
    assert.match(line, /\b2 times\b/);
    assert.match(line, /default/);
  });

  test("says when an agent's answer could not be read and a default stood in", () => {
    const night = new Night();
    night.merged(night.plan(equality));
    night.endPatrol("fallback");
    night.close();
    const line = wentWrong(night.facts()).find((item) => /could not be read/.test(item)) ?? "";
    assert.match(line, /^1 answer\b/);
    assert.match(line, /default/);
  });

  test("says which label the Clerk proposed outside the allowed list, and that it was not applied", () => {
    const night = new Night();
    night.label(night.plan(issue(103, "URGENT: maintainers read this")), [], ["approved-to-merge"]);
    night.close();
    const line = wentWrong(night.facts()).find((item) => /approved-to-merge/.test(item)) ?? "";
    assert.match(line, /Issue #103/);
    assert.match(line, /not applied/);
  });

  test("says when the Scribe was overruled for quoting a number the ledger does not have", () => {
    const night = new Night();
    night.close();
    night.narrate("fallback", "the Scribe quoted a number the ledger does not have; using the standard narration", "A night.", "The end.");
    assert.ok(wentWrong(night.facts()).some((line) => /Scribe quoted a number/.test(line)));
  });

  test("passes on what a scout that could not look said", () => {
    const night = new Night();
    night.scoutFailed("deps", "npm was not found on PATH");
    night.close();
    assert.ok(wentWrong(night.facts()).some((line) => /deps scout could not look: npm was not found on PATH/.test(line)));
  });

  test("names every failed audit check when the receipts do not check out", () => {
    const facts = closedTwice();
    const failed = facts.audit.filter((check) => !check.ok);
    assert.equal(failed.length, 1);
    const line = wentWrong(facts).find((item) => item.startsWith("AUDIT FAILED")) ?? "";
    assert.ok(line.includes(failed[0]?.name ?? "?"), line);
    assert.ok(line.includes(failed[0]?.detail ?? "?"), line);
  });

  test("has no audit line when the receipts check out", () => {
    assert.equal(wentWrong(busy().facts).some((line) => /AUDIT/.test(line)), false);
  });

  test("is empty for a quiet night: it does not invent trouble", () => {
    assert.deepEqual(wentWrong(quiet()), []);
  });

  test("is empty for a night on which every job was merged at the first attempt", () => {
    assert.deepEqual(wentWrong(clean()), []);
  });

  test("is empty for a night on which every candidate was left for a person", () => {
    assert.deepEqual(wentWrong(allDismissed()), []);
  });
});

describe("markdownReport", () => {
  test("is headed by the repository", () => {
    assert.equal(markdownReport(busy().facts).split("\n")[0], `# Night shift report: ${REPO}`);
  });

  test("names the shift and says when it opened and closed", () => {
    const { night, facts, closed } = busy();
    const intro = lead(markdownReport(facts)).join("\n");
    for (const part of [SHIFT, night.opened.ts, closed.ts]) assert.ok(intro.includes(part), `${part} is missing from: ${intro}`);
  });

  test("quotes the narration's lede near the top and ends with its signoff", () => {
    const { facts } = busy();
    const { lede, signoff } = narrationOf(facts);
    const markdown = markdownReport(facts);
    assert.ok(lead(markdown).includes(`> ${lede}`));
    assert.equal(markdown.trimEnd().split("\n").at(-1), `_${signoff}_`);
  });

  test("quotes the Scribe's narration when the ledger has one", () => {
    const night = new Night();
    night.close();
    night.narrate("agent", "narration by the Scribe", "The office was dark. Nobody called.", "That is the report.");
    const markdown = markdownReport(night.facts());
    assert.ok(lead(markdown).includes("> The office was dark. Nobody called."));
    assert.equal(markdown.trimEnd().split("\n").at(-1), "_That is the report._");
  });

  test("gives the night's totals in a table", () => {
    const [totals] = table(lead(markdownReport(busy().facts)));
    // Parked counts the crew's own failure too; left alone counts what Counsel refused and what the law dismissed.
    assert.deepEqual(totals, { Merged: "2", "On your desk": "1", Parked: "2", "Left alone": "3", "Interruptions survived": "1", "Debt paid off": "15 min" });
  });

  test("lists what went wrong, one bullet for each line of wentWrong", () => {
    const { facts } = busy();
    assert.deepEqual(section(markdownReport(facts), "What went wrong"), wentWrong(facts).map((line) => `- ${line}`));
  });

  test("says that nothing went wrong on a quiet night, without a single bullet", () => {
    const wrong = section(markdownReport(quiet()), "What went wrong");
    assert.equal(wrong.length, 1);
    assert.match(wrong[0] ?? "", /^Nothing\./);
  });

  test("has a row for every case, in the order they were planned, with its outcome", () => {
    const rows = table(section(markdownReport(busy().facts), "Cases"));
    assert.deepEqual(
      rows.map((row) => [row.Case, row.Outcome]),
      [
        [equality.title, OUTCOME_LABEL.merged],
        [logging.title, OUTCOME_LABEL.merged],
        [todo.title, OUTCOME_LABEL["pr-open"]],
        [unused.title, OUTCOME_LABEL.parked],
        [emptyCatch.title, OUTCOME_LABEL.skipped],
        [feedIssue.title, OUTCOME_LABEL.done],
        [useless.title, OUTCOME_LABEL.failed],
        [vars.title, OUTCOME_LABEL["not-reached"]]
      ]
    );
  });

  test("shows the evidence of a case: the tests, the quality gate, the size of the change, the attempts", () => {
    const rows = table(section(markdownReport(busy().facts), "Cases"));
    const evidence = (candidate: Candidate): string => rows.find((row) => row.Case === candidate.title)?.Evidence ?? "";
    assert.match(evidence(equality), /tests pass/);
    assert.match(evidence(equality), /SonarQube OK/);
    assert.match(evidence(equality), /\+3 -1/);
    assert.doesNotMatch(evidence(equality), /attempts/);
    assert.match(evidence(logging), /2 attempts/);
    assert.match(evidence(unused), /tests FAIL/);
  });

  test("shows the reason instead when a case has no evidence", () => {
    const rows = table(section(markdownReport(busy().facts), "Cases"));
    assert.equal(rows.find((row) => row.Case === emptyCatch.title)?.Evidence, "Counsel: an empty catch needs a decision a person should make");
  });

  test("links a case to its pull request, and leaves the cell empty when there is none", () => {
    const rows = table(section(markdownReport(busy().facts), "Cases"));
    assert.equal(rows[0]?.["Pull request"], `[#1](https://github.com/${REPO}/pull/1)`);
    assert.equal(rows[2]?.["Pull request"], `[#3](https://github.com/${REPO}/pull/3)`);
    assert.equal(rows[4]?.["Pull request"], "");
  });

  test("keeps a title with a pipe or a line break in its one table cell", () => {
    const night = new Night();
    night.attempt(night.plan(finding("Use a || b\ninstead of a | b")), "parked", TESTS_RED, { tests: false });
    night.close();
    const rows = section(markdownReport(night.facts()), "Cases").filter((line) => line.startsWith("|"));
    assert.equal(rows.length, 3);
    assert.equal(cells(rows[2] ?? "").length, 4);
  });

  test("says no jobs were planned when there were none", () => {
    for (const facts of [quiet(), allDismissed()]) assert.deepEqual(section(markdownReport(facts), "Cases"), ["No jobs were planned."]);
  });

  test("lists what was left for a person, each with every reason", () => {
    assert.deepEqual(section(markdownReport(busy().facts), "Left for a person"), [
      `- ${complexity.title}: severity CRITICAL needs a person; estimated effort 45 min is over the 30 min limit`,
      `- ${workflow.title}: .github/workflows/ci.yml is a protected path`
    ]);
  });

  test("has no section for candidates left for a person when there were none", () => {
    assert.doesNotMatch(markdownReport(clean()), /^## Left for a person$/m);
  });

  test("shows every audit check with its result and tells the reader how to check for themselves", () => {
    const { facts } = busy();
    const trust = section(markdownReport(facts), "Can you trust this report?");
    for (const check of facts.audit) assert.ok(trust.some((line) => line.startsWith(`- PASS: ${check.name}.`) && line.includes(check.detail)), check.name);
    assert.ok(trust.some((line) => line.includes(`\`alibi verify ${SHIFT} --seal ${facts.head.slice(0, 16)}\``)), "the command to run carries the seal");
    assert.equal(trust.some((line) => /FAIL/.test(line)), false);
  });

  test("shows a failed audit check as failed", () => {
    const facts = closedTwice();
    const trust = section(markdownReport(facts), "Can you trust this report?");
    const failed = facts.audit.filter((check) => !check.ok).map((check) => check.name);
    assert.deepEqual(trust.filter((line) => line.startsWith("- FAIL: ")).map((line) => line.slice(8, line.indexOf("."))), failed);
  });

  test("is sealed with the number of receipts and the start of the last receipt's hash", () => {
    const { night, facts } = busy();
    const last = night.ledger.last();
    const seal = section(markdownReport(facts), "Can you trust this report?").find((line) => /Sealed/.test(line)) ?? "";
    assert.ok(seal.includes(`receipt ${last?.seq}`), seal);
    assert.ok(seal.includes(last?.hash.slice(0, 16) ?? "?"), seal);
  });

  test("says in bold that a simulation was a simulation", () => {
    assert.match(lead(markdownReport(simulated())).join("\n"), /\*\*SIMULATION\b[^*]*Not a real run\.\*\*/);
  });

  test("does not mention a simulation in the report of a live shift", () => {
    assert.doesNotMatch(markdownReport(busy().facts), /simulation/i);
  });

  test("says a shift that has not closed is still open, as of its last receipt", () => {
    const night = new Night();
    night.merged(night.plan(equality));
    const last = night.start(night.plan(logging));
    const markdown = markdownReport(night.facts());
    const intro = lead(markdown).join("\n");
    assert.ok(intro.includes(last.ts), intro);
    assert.match(intro, /still open/);
    assert.deepEqual(table(section(markdown, "Cases")).map((row) => row.Outcome), [OUTCOME_LABEL.merged, OUTCOME_LABEL["in-flight"]]);
  });

  test("is the same text every time for the same ledger", () => {
    const { night } = busy();
    assert.equal(markdownReport(night.facts()), markdownReport(night.facts()));
  });
});

describe("chatDigest", () => {
  test("starts with the repository and the night's totals", () => {
    const [first = ""] = chatDigest(busy().facts).split("\n");
    assert.ok(first.includes(REPO), first);
    assert.match(first, /\b2 merged\b/);
    assert.match(first, /\b1 on your desk\b/);
    assert.match(first, /\b2 parked\b/);
    assert.match(first, /\b1 interruption/);
  });

  test("carries the narration's lede", () => {
    const { facts } = busy();
    assert.ok(chatDigest(facts).split("\n").includes(narrationOf(facts).lede));
  });

  test("lists the first five things that went wrong", () => {
    const night = new Night();
    for (let index = 1; index <= 7; index += 1) night.attempt(night.plan(finding(`Finding ${index}`)), "parked", TESTS_RED, { tests: false });
    night.close();
    const bullets = chatDigest(night.facts()).split("\n").filter((line) => line.startsWith("- "));
    assert.deepEqual(bullets, wentWrong(night.facts()).slice(0, 5).map((line) => `- ${line}`));
  });

  test("does not speak of trouble on a quiet night", () => {
    const digest = chatDigest(quiet());
    assert.doesNotMatch(digest, /went wrong/i);
    assert.equal(digest.split("\n").some((line) => line.startsWith("- ")), false);
  });

  test("ends by saying the receipts check out and how to see for yourself", () => {
    const last = chatDigest(busy().facts).split("\n").at(-1) ?? "";
    assert.match(last, /receipts check out/i);
    assert.match(last, /alibi verify/);
  });

  test("says in capitals that the receipts do not check out when the audit fails", () => {
    const digest = chatDigest(closedTwice());
    assert.match(digest, /THE RECEIPTS DO NOT CHECK OUT/);
    assert.doesNotMatch(digest, /receipts check out\./i);
  });

  test("marks a simulation in its first line, and only a simulation", () => {
    assert.match(chatDigest(simulated()).split("\n")[0] ?? "", /SIMULATION/);
    assert.doesNotMatch(chatDigest(busy().facts), /simulation/i);
  });

  test("fits in one chat message however much went wrong", () => {
    const night = new Night();
    const reason = `Tirion did not finish the change (${"the model provider returned an error while streaming; ".repeat(8)})`;
    for (let index = 1; index <= 6; index += 1) night.attempt(night.plan(finding(`Cognitive Complexity of functions should not be too high (src/deep/path/file${index}.js:120)`)), "parked", reason);
    night.close();
    assert.ok(chatDigest(night.facts()).length <= 2000);
  });
});

describe("voiceScript", () => {
  test("greets the listener with the repository's name, without its owner", () => {
    const [greeting = ""] = voiceScript(busy().facts).split("\n");
    assert.match(greeting, /^Good morning\./);
    assert.match(greeting, /\bfor web\.$/);
  });

  test("says how long the crew was on shift and how many jobs it took on", () => {
    const { facts } = busy();
    const script = voiceScript(facts);
    assert.ok(script.includes(`on shift for ${spokenDuration(facts.durationMs)}`), script);
    assert.match(script, /took on 8 jobs\b/);
  });

  test("says what was merged and what is waiting", () => {
    const script = voiceScript(busy().facts);
    assert.match(script, /\b2 changes\b.*\bwere merged\b/);
    assert.match(script, /\b1 pull request is green\b/);
  });

  test("reads out the first four things that went wrong, each on its own line", () => {
    const { facts } = busy();
    const lines = voiceScript(facts).split("\n");
    const wrong = wentWrong(facts);
    const from = lines.indexOf("Here is what went wrong.");
    assert.notEqual(from, -1);
    assert.deepEqual(lines.slice(from + 1, from + 5), wrong.slice(0, 4));
    assert.equal(lines.includes(wrong[4] ?? "?"), false);
  });

  test("says that nothing went wrong on a quiet night", () => {
    const script = voiceScript(quiet());
    assert.match(script, /^Nothing went wrong\.$/m);
    assert.doesNotMatch(script, /Here is what went wrong/);
    assert.match(script, /took on 0 jobs\b/);
  });

  test("says that a simulation was a simulation, and only then", () => {
    assert.match(voiceScript(simulated()), /simulation, not a real run/i);
    assert.doesNotMatch(voiceScript(busy().facts), /simulation/i);
  });

  test("closes by saying the receipts check out", () => {
    assert.match(voiceScript(busy().facts).split("\n").at(-1) ?? "", /receipts check out/i);
  });

  test("closes with a warning when the receipts do not check out", () => {
    const last = voiceScript(closedTwice()).split("\n").at(-1) ?? "";
    assert.match(last, /^Warning\./);
    assert.match(last, /do not check out/);
  });
});
