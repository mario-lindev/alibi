/**
 * Evidence: what the ledger proves about one attempt at a job, and what the law makes of it.
 * A merge needs every piece, green: Counsel's opinion, a finished Tirion run, a change within
 * limits, passing tests, a pull request, and a SonarQube reading for that pull request's commit.
 */
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { DEFAULTS, type LawConfig } from "../../src/config.ts";
import { readLedger, type Ledger } from "../../src/ledger/ledger.ts";
import type { Ruling } from "../../src/policy/law.ts";
import {
  collectEvidence,
  evidenceText,
  fallbackVerdict,
  isFixable,
  isGreen,
  mergeRuling,
  retryFeedback,
  shortfall,
  type JobEvidence,
  type SubmittedPr
} from "../../src/shift/evidence.ts";
import type { Assessment, CheckResult, GateReading, Job, SonarIssue, TirionOutcome, Verdict } from "../../src/types.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const SHA = "abc1234def5678900000000000000000000000aa";
const OTHER_SHA = "fed9876cba5432100000000000000000000000bb";

const AUTO: LawConfig = { ...DEFAULTS.law, merge: "auto" };
const PR_ONLY: LawConfig = { ...DEFAULTS.law, merge: "pr-only" };

const ASSESSMENT: Assessment = { safe: true, risk: "low", reason: "a mechanical fix on one line", brief: "Replace == with ===.", acceptance: ["the finding is gone"] };
const TIRION_OK: TirionOutcome = { ok: true, status: "success", exitCode: 0, sessionId: "sess_1", summary: "Replaced == with === in src/format.js.", durationMs: 4200, modelSteps: 3, resumed: false };
const TIRION_FAILED: TirionOutcome = { ...TIRION_OK, ok: false, status: "failure", exitCode: 1, summary: "", error: "the model provider returned an error" };
/** A run that was cut off: it failed without leaving an error, only a status. */
const TIRION_TIMED_OUT: TirionOutcome = { ...TIRION_OK, ok: false, status: "timed_out", exitCode: 124, summary: "" };
const DIFF = { files: ["src/format.js", "test/format.test.js"], added: 3, removed: 2, hash: "d1ff0a" };
const WITHIN_LIMITS: Ruling = { allowed: true, reasons: [] };
const REFUSED: Ruling = { allowed: false, reasons: ["6 files changed, the limit is 4", "the change touches protected path .github/workflows/ci.yml"] };
const TESTS_PASS: CheckResult = { ok: true, command: "npm test", exitCode: 0, durationMs: 900, tail: "# pass 12\n# fail 0" };
const TESTS_FAIL: CheckResult = { ok: false, command: "npm test", exitCode: 1, durationMs: 900, tail: "not ok 3 - formats an empty digest\n# fail 1" };
const PR: SubmittedPr = { number: 12, url: "https://github.example/acme/paperboy/pull/12", sha: SHA };
/** An issue SonarQube raised on a file as a whole: it names no line. */
const FILE_ISSUE: SonarIssue = { key: "AZ9", rule: "js:S106", severity: "MINOR", type: "CODE_SMELL", message: "Replace this use of console.log.", file: "src/format.js", effortMin: 5 };
const NEW_ISSUE: SonarIssue = { ...FILE_ISSUE, line: 14 };
const GATE_OK: GateReading = { status: "OK", sha: SHA, conditions: [{ metric: "new_violations", status: "OK", actual: "0", threshold: "0" }], newIssues: [] };
const GATE_ERROR: GateReading = { status: "ERROR", sha: SHA, conditions: [{ metric: "new_violations", status: "ERROR", actual: "1", threshold: "0" }], newIssues: [NEW_ISSUE] };

/** An attempt with every piece of evidence present and green. */
const GREEN: JobEvidence = { job: "sq-1", attempt: 1, assessment: ASSESSMENT, tirion: TIRION_OK, diff: DIFF, diffRuling: WITHIN_LIMITS, checks: TESTS_PASS, pr: PR, gate: GATE_OK };

const MERGE: Verdict = { decision: "merge", reason: "tests pass and the gate is OK", note: "" };
const RETRY: Verdict = { decision: "retry", reason: "the tests fail", note: "Leave the export as it was." };
const PARK: Verdict = { decision: "park", reason: "no attempt is left", note: "" };

type Piece = "assessment" | "tirion" | "diff" | "diffRuling" | "checks" | "pr" | "gate";

/** The green attempt with `changes` on top. */
const evidenceWith = (changes: Partial<JobEvidence>): JobEvidence => ({ ...GREEN, ...changes });

/** The green attempt with the named pieces missing, as when their receipts were never written. */
function without(...pieces: Piece[]): JobEvidence {
  const evidence: { -readonly [K in keyof JobEvidence]: JobEvidence[K] } = { ...GREEN };
  for (const piece of pieces) delete evidence[piece];
  return evidence;
}

/** Every way an attempt with all its evidence can still not be green, by name. */
const NOT_GREEN: Readonly<Record<string, JobEvidence>> = {
  "failing tests": evidenceWith({ checks: TESTS_FAIL }),
  "a refused change": evidenceWith({ diffRuling: REFUSED }),
  "a failed quality gate": evidenceWith({ gate: GATE_ERROR }),
  "a new issue under a passing gate": evidenceWith({ gate: { ...GATE_OK, newIssues: [NEW_ISSUE] } }),
  "a gate that was never computed": evidenceWith({ gate: { ...GATE_OK, status: "NONE" } }),
  "a gate reading that timed out": evidenceWith({ gate: { ...GATE_OK, status: "TIMEOUT" } }),
  "a gate reading for another commit": evidenceWith({ gate: { ...GATE_OK, sha: OTHER_SHA } })
};

/** The pieces `mergeRuling` and `isGreen` are tested without, and what `shortfall` says about each. */
const CHAIN: ReadonlyArray<{ piece: Piece; says: RegExp }> = [
  { piece: "assessment", says: /Counsel/ },
  { piece: "tirion", says: /Tirion did not run/ },
  { piece: "diffRuling", says: /never measured/ },
  { piece: "checks", says: /tests were never run/ },
  { piece: "pr", says: /no pull request/ },
  { piece: "gate", says: /SonarQube gave no reading/ }
];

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

/** The job the evidence is about, on its `attempt`-th try. */
const jobOn = (attempt: number, id = "sq-1"): Job => ({
  id,
  attempt,
  branch: `alibi/${id}`,
  feedback: "",
  candidate: { id: `sonar-debt:${id}`, chore: "sonar-debt", title: "Strict equality should be used (src/format.js:12)", detail: "SonarQube issue AZ1.", files: ["src/format.js"], changesCode: true }
});

/** Writes one receipt about an attempt at `job`, the way the job's steps do. */
function note(ledger: Ledger, job: Job, kind: string, data: Record<string, unknown>): void {
  ledger.note("crew", kind, `${kind} of ${job.id}`, { attempt: job.attempt, ...data }, job.id);
}

/** Writes the receipts an attempt at `job` leaves behind when it produced `evidence`. */
function noteAttempt(ledger: Ledger, job: Job, evidence: JobEvidence): void {
  const { assessment, tirion, diff, diffRuling, checks, pr, gate } = evidence;
  if (assessment !== undefined) note(ledger, job, "counsel.opinion", { assessment, by: "agent" });
  if (tirion !== undefined) note(ledger, job, "tirion.ran", { outcome: tirion, via: "performed" });
  if (diff !== undefined) note(ledger, job, "diff.measured", { diff });
  if (diffRuling !== undefined) note(ledger, job, "law.ruling", { stage: "diff", allowed: diffRuling.allowed, reasons: diffRuling.reasons });
  if (checks !== undefined) note(ledger, job, "checks.ran", { result: checks, hash: "d1ff0a" });
  if (pr !== undefined) note(ledger, job, "pr.submitted", { pr, hash: "d1ff0a" });
  if (gate !== undefined) note(ledger, job, "gate.read", { reading: gate });
}

describe("collectEvidence", () => {
  test("the receipts of an attempt are gathered into its evidence", () => {
    const { ledger } = newLedger();
    noteAttempt(ledger, jobOn(1), GREEN);
    assert.deepEqual(collectEvidence(ledger.all(), jobOn(1)), GREEN);
  });

  test("the evidence is the same when the ledger is read back from disk", () => {
    const { ledger, dir } = newLedger();
    noteAttempt(ledger, jobOn(1), evidenceWith({ gate: GATE_ERROR, checks: TESTS_FAIL }));
    assert.deepEqual(collectEvidence(readLedger(dir), jobOn(1)), evidenceWith({ gate: GATE_ERROR, checks: TESTS_FAIL }));
  });

  test("an attempt that left no receipts has no evidence, only its name", () => {
    assert.deepEqual(collectEvidence([], jobOn(2)), { job: "sq-1", attempt: 2 });
  });

  test("an attempt that stopped half way has evidence only for what happened", () => {
    const { ledger } = newLedger();
    const halfWay = without("checks", "pr", "gate");
    noteAttempt(ledger, jobOn(1), halfWay);
    assert.deepEqual(collectEvidence(ledger.all(), jobOn(1)), halfWay);
  });

  test("a new attempt does not inherit the evidence of the one before", () => {
    const { ledger } = newLedger();
    noteAttempt(ledger, jobOn(1), GREEN);
    note(ledger, jobOn(2), "counsel.opinion", { assessment: ASSESSMENT, by: "agent" });
    assert.deepEqual(collectEvidence(ledger.all(), jobOn(2)), { job: "sq-1", attempt: 2, assessment: ASSESSMENT });
    assert.deepEqual(collectEvidence(ledger.all(), jobOn(1)), GREEN);
  });

  test("the receipts of another job are left out", () => {
    const { ledger } = newLedger();
    noteAttempt(ledger, jobOn(1, "sq-2"), GREEN);
    noteAttempt(ledger, jobOn(1), evidenceWith({ checks: TESTS_FAIL, gate: undefined, pr: undefined }));
    const evidence = collectEvidence(ledger.all(), jobOn(1));
    assert.deepEqual(evidence.checks, TESTS_FAIL);
    assert.equal(evidence.pr, undefined);
    assert.equal(evidence.gate, undefined);
  });

  test("a receipt that names no job is left out", () => {
    const { ledger } = newLedger();
    ledger.note("crew", "checks.ran", "tests pass", { attempt: 1, result: TESTS_PASS });
    ledger.note("sonar", "gate.read", "gate OK", { attempt: 1, reading: GATE_OK });
    assert.deepEqual(collectEvidence(ledger.all(), jobOn(1)), { job: "sq-1", attempt: 1 });
  });

  test("a later receipt of a kind replaces an earlier one", () => {
    const { ledger } = newLedger();
    noteAttempt(ledger, jobOn(1), evidenceWith({ checks: TESTS_FAIL, gate: GATE_ERROR }));
    note(ledger, jobOn(1), "checks.ran", { result: TESTS_PASS });
    note(ledger, jobOn(1), "gate.read", { reading: GATE_OK });
    assert.deepEqual(collectEvidence(ledger.all(), jobOn(1)), GREEN);
  });

  test("of the law's rulings only the one on the change counts, not those on admission or merging", () => {
    const { ledger } = newLedger();
    note(ledger, jobOn(1), "law.ruling", { stage: "admit", allowed: true, reasons: [] });
    assert.equal(collectEvidence(ledger.all(), jobOn(1)).diffRuling, undefined);
    note(ledger, jobOn(1), "law.ruling", { stage: "diff", allowed: false, reasons: REFUSED.reasons });
    note(ledger, jobOn(1), "law.ruling", { stage: "merge", allowed: true, reasons: [] });
    assert.deepEqual(collectEvidence(ledger.all(), jobOn(1)).diffRuling, REFUSED);
  });

  test("a ruling on the change allows only when its receipt says exactly true", () => {
    for (const allowed of ["true", 1, null, undefined, {}]) {
      const { ledger } = newLedger();
      note(ledger, jobOn(1), "law.ruling", { stage: "diff", allowed, reasons: [] });
      assert.equal(collectEvidence(ledger.all(), jobOn(1)).diffRuling?.allowed, false, `allowed: ${JSON.stringify(allowed)}`);
    }
  });

  test("receipts that prove nothing about the change are ignored", () => {
    const { ledger } = newLedger();
    for (const kind of ["job.prepared", "step.started", "gate.waiting", "inspector.verdict", "effect.done", "job.closed"]) {
      note(ledger, jobOn(1), kind, { result: TESTS_PASS, reading: GATE_OK, pr: PR, outcome: TIRION_OK, assessment: ASSESSMENT, diff: DIFF, allowed: true });
    }
    assert.deepEqual(collectEvidence(ledger.all(), jobOn(1)), { job: "sq-1", attempt: 1 });
  });
});

describe("isGreen", () => {
  test("an attempt with every check present and passing is green", () => {
    assert.equal(isGreen(GREEN), true);
  });

  test("an attempt is not green when any check is red", () => {
    for (const [what, evidence] of Object.entries(NOT_GREEN)) assert.equal(isGreen(evidence), false, what);
  });

  test("an attempt is not green when the ruling on the change, the tests, the pull request or the gate reading is missing", () => {
    for (const piece of ["diffRuling", "checks", "pr", "gate"] as const) assert.equal(isGreen(without(piece)), false, `without ${piece}`);
    assert.equal(isGreen({ job: "sq-1", attempt: 1 }), false);
  });
});

describe("shortfall", () => {
  test("an attempt with all its evidence has no shortfall", () => {
    assert.deepEqual(shortfall(GREEN), []);
  });

  test("each missing piece of evidence is named", () => {
    for (const { piece, says } of CHAIN) {
      const reasons = shortfall(without(piece));
      assert.equal(reasons.length, 1, `without ${piece}`);
      assert.match(reasons[0] ?? "", says);
    }
  });

  test("when several pieces are missing, the one that should have come first is the one named", () => {
    for (const [first, { says }] of CHAIN.entries()) {
      for (const later of CHAIN.slice(first + 1)) {
        const reasons = shortfall(without(CHAIN[first]?.piece ?? "gate", later.piece));
        assert.equal(reasons.length, 1);
        assert.match(reasons[0] ?? "", says, `without ${CHAIN[first]?.piece} and ${later.piece}`);
      }
      const everythingAfter = shortfall(without(...CHAIN.slice(first).map((link) => link.piece)));
      assert.match(everythingAfter[0] ?? "", says);
    }
  });

  test("an attempt with no evidence at all is missing Counsel's opinion first", () => {
    assert.match(shortfall({ job: "sq-1", attempt: 1 })[0] ?? "", /Counsel/);
  });

  test("a Tirion run that failed is named with its error, or with its status when it gave none", () => {
    const withError = shortfall(evidenceWith({ tirion: TIRION_FAILED }));
    assert.equal(withError.length, 1);
    assert.match(withError[0] ?? "", /Tirion did not finish/);
    assert.match(withError[0] ?? "", /the model provider returned an error/);
    assert.match(shortfall(evidenceWith({ tirion: TIRION_TIMED_OUT }))[0] ?? "", /Tirion did not finish.*timed_out/);
  });

  test("a failed Tirion run is the cause, whatever else is red or missing after it", () => {
    const reasons = shortfall({ ...without("pr", "gate"), tirion: TIRION_FAILED, diffRuling: REFUSED, checks: TESTS_FAIL });
    assert.equal(reasons.length, 1);
    assert.match(reasons[0] ?? "", /Tirion did not finish/);
  });

  test("a refused change is explained with the law's own reasons", () => {
    assert.deepEqual(shortfall(evidenceWith({ diffRuling: REFUSED })), REFUSED.reasons);
    assert.deepEqual(shortfall({ ...without("pr", "gate"), diffRuling: REFUSED, checks: TESTS_FAIL }), REFUSED.reasons);
  });

  test("failing tests are named when the change itself was within limits", () => {
    const reasons = shortfall({ ...without("pr", "gate"), checks: TESTS_FAIL });
    assert.equal(reasons.length, 1);
    assert.match(reasons[0] ?? "", /tests fail/);
  });

  test("a red quality gate is not a shortfall: the reading is there, it is the law that refuses it", () => {
    assert.deepEqual(shortfall(evidenceWith({ gate: GATE_ERROR })), []);
  });
});

describe("mergeRuling", () => {
  /** Fails unless the merge is refused with exactly one reason, which matches `says`. */
  function assertRefusedFor(ruling: Ruling, says: RegExp): void {
    assert.equal(ruling.allowed, false);
    assert.equal(ruling.reasons.length, 1, `reasons: ${ruling.reasons.join("; ")}`);
    assert.match(ruling.reasons[0] ?? "", says);
  }

  test("green evidence and an Inspector who says merge are allowed to merge, with nothing held against it", () => {
    assert.deepEqual(mergeRuling(GREEN, MERGE, AUTO), { allowed: true, reasons: [] });
  });

  test("a failed quality gate refuses the merge and names the gate's status", () => {
    const ruling = mergeRuling(evidenceWith({ gate: { ...GATE_ERROR, newIssues: [] } }), MERGE, AUTO);
    assertRefusedFor(ruling, /quality gate is ERROR/);
  });

  test("a quality gate that gave no verdict in time refuses the merge", () => {
    for (const status of ["NONE", "TIMEOUT"] as const) assertRefusedFor(mergeRuling(evidenceWith({ gate: { ...GATE_OK, status } }), MERGE, AUTO), new RegExp(`quality gate is ${status}`));
  });

  test("new SonarQube issues refuse the merge even under a passing gate, and are counted", () => {
    assertRefusedFor(mergeRuling(evidenceWith({ gate: { ...GATE_OK, newIssues: [NEW_ISSUE, { ...NEW_ISSUE, key: "AZ10", line: 20 }] } }), MERGE, AUTO), /2 new SonarQube issue/);
  });

  test("failing tests refuse the merge", () => {
    assertRefusedFor(mergeRuling(evidenceWith({ checks: TESTS_FAIL }), MERGE, AUTO), /tests did not pass/);
  });

  test("a change the law refused refuses the merge, for the same reasons", () => {
    assert.deepEqual(mergeRuling(evidenceWith({ diffRuling: REFUSED }), MERGE, AUTO), { allowed: false, reasons: REFUSED.reasons });
  });

  test("a change Counsel did not rate safe is not merged", () => {
    assertRefusedFor(mergeRuling(evidenceWith({ assessment: { ...ASSESSMENT, safe: false } }), MERGE, AUTO), /Counsel/);
  });

  test("a gate reading for another commit than the pull request's head refuses the merge", () => {
    assertRefusedFor(mergeRuling(evidenceWith({ gate: { ...GATE_OK, sha: OTHER_SHA } }), MERGE, AUTO), /different commit/);
    assertRefusedFor(mergeRuling(evidenceWith({ pr: { ...PR, sha: OTHER_SHA } }), MERGE, AUTO), /different commit/);
  });

  test("an Inspector who does not say merge is not overruled by green evidence", () => {
    assertRefusedFor(mergeRuling(GREEN, RETRY, AUTO), /Inspector decided retry/);
    assertRefusedFor(mergeRuling(GREEN, PARK, AUTO), /Inspector decided park/);
  });

  test("in pr-only mode even a green change is left for a person", () => {
    assertRefusedFor(mergeRuling(GREEN, MERGE, PR_ONLY), /pr-only.*person/);
  });

  test("in pr-only mode the other reasons are still given", () => {
    const { allowed, reasons } = mergeRuling(evidenceWith({ checks: TESTS_FAIL }), MERGE, PR_ONLY);
    assert.equal(allowed, false);
    assert.equal(reasons.length, 2);
    assert.ok(reasons.some((reason) => /pr-only/.test(reason)));
    assert.ok(reasons.some((reason) => /tests did not pass/.test(reason)));
  });

  test("every reason against a merge is listed, not only the first", () => {
    const { allowed, reasons } = mergeRuling(evidenceWith({ assessment: { ...ASSESSMENT, safe: false }, checks: TESTS_FAIL, gate: GATE_ERROR }), PARK, AUTO);
    assert.equal(allowed, false);
    for (const says of [/Counsel/, /tests did not pass/, /quality gate is ERROR/, /1 new SonarQube issue/, /Inspector decided park/]) {
      assert.ok(reasons.some((reason) => says.test(reason)), `no reason says ${says}: ${reasons.join("; ")}`);
    }
  });

  test("an Inspector who says merge cannot get a change merged that is not green", () => {
    for (const [what, evidence] of Object.entries(NOT_GREEN)) {
      const ruling = mergeRuling(evidence, MERGE, AUTO);
      assert.equal(ruling.allowed, false, what);
      assert.ok(ruling.reasons.length > 0, what);
    }
  });

  test("without Counsel's opinion, a ruling on the change, test results, a pull request or a gate reading there is no merge, and the cause is named", () => {
    for (const { piece, says } of CHAIN.filter((link) => link.piece !== "tirion")) {
      const evidence = without(piece);
      const ruling = mergeRuling(evidence, MERGE, AUTO);
      assertRefusedFor(ruling, says);
      assert.deepEqual(ruling.reasons, shortfall(evidence));
    }
  });

  test("however many pieces of evidence are missing, the merge is refused with a reason", () => {
    const pieces = CHAIN.map((link) => link.piece).filter((piece) => piece !== "tirion");
    for (let mask = 1; mask < 2 ** pieces.length; mask += 1) {
      const missing = pieces.filter((_, index) => (mask & (2 ** index)) !== 0);
      const ruling = mergeRuling(without(...missing), MERGE, AUTO);
      assert.equal(ruling.allowed, false, `without ${missing.join(", ")}`);
      assert.ok(ruling.reasons.length > 0, `without ${missing.join(", ")}`);
    }
  });

  test("an attempt with no evidence at all is refused", () => {
    assertRefusedFor(mergeRuling({ job: "sq-1", attempt: 1 }, MERGE, AUTO), /Counsel/);
  });
});

describe("isFixable", () => {
  test("a failed Tirion run, a refused change, failing tests, a failed gate and new issues can all be tried again", () => {
    const fixable: Readonly<Record<string, JobEvidence>> = {
      "a failed Tirion run": { ...without("diff", "diffRuling", "checks", "pr", "gate"), tirion: TIRION_FAILED },
      "a refused change": { ...without("checks", "pr", "gate"), diffRuling: REFUSED },
      "failing tests": { ...without("pr", "gate"), checks: TESTS_FAIL },
      "a failed quality gate": evidenceWith({ gate: { ...GATE_ERROR, newIssues: [] } }),
      "a new issue under a passing gate": evidenceWith({ gate: { ...GATE_OK, newIssues: [NEW_ISSUE] } })
    };
    for (const [what, evidence] of Object.entries(fixable)) assert.equal(isFixable(evidence), true, what);
  });

  test("a green attempt needs no fixing", () => {
    assert.equal(isFixable(GREEN), false);
  });

  test("evidence that is merely missing is not something another attempt would fix", () => {
    assert.equal(isFixable(without("gate")), false);
    assert.equal(isFixable(without("pr", "gate")), false);
    assert.equal(isFixable(evidenceWith({ gate: { ...GATE_OK, status: "TIMEOUT" } })), false);
    assert.equal(isFixable({ job: "sq-1", attempt: 1 }), false);
  });
});

describe("fallbackVerdict", () => {
  test("green evidence is merged", () => {
    for (const attemptsLeft of [true, false]) {
      const verdict = fallbackVerdict(GREEN, attemptsLeft);
      assert.equal(verdict.decision, "merge");
      assert.match(verdict.reason, /green/);
    }
  });

  test("a red check is tried again while an attempt is left", () => {
    for (const what of ["failing tests", "a refused change", "a failed quality gate", "a new issue under a passing gate"]) {
      assert.equal(fallbackVerdict(NOT_GREEN[what] ?? GREEN, true).decision, "retry", what);
    }
    assert.equal(fallbackVerdict({ ...without("diff", "diffRuling", "checks", "pr", "gate"), tirion: TIRION_FAILED }, true).decision, "retry");
  });

  test("a red check is parked when no attempt is left", () => {
    for (const [what, evidence] of Object.entries(NOT_GREEN)) assert.equal(fallbackVerdict(evidence, false).decision, "park", what);
  });

  test("missing evidence is parked even when an attempt is left", () => {
    assert.equal(fallbackVerdict(without("gate"), true).decision, "park");
    assert.equal(fallbackVerdict(evidenceWith({ gate: { ...GATE_OK, status: "TIMEOUT" } }), true).decision, "park");
    assert.equal(fallbackVerdict({ job: "sq-1", attempt: 1 }, true).decision, "park");
  });

  test("nothing but green evidence is ever merged", () => {
    const notGreen = [...Object.values(NOT_GREEN), ...(["diffRuling", "checks", "pr", "gate"] as const).map((piece) => without(piece)), { job: "sq-1", attempt: 1 }];
    for (const evidence of notGreen) {
      for (const attemptsLeft of [true, false]) assert.notEqual(fallbackVerdict(evidence, attemptsLeft).decision, "merge");
    }
  });

  test("every verdict comes with a reason", () => {
    for (const evidence of [GREEN, ...Object.values(NOT_GREEN)]) assert.notEqual(fallbackVerdict(evidence, true).reason.trim(), "");
  });
});

describe("evidenceText", () => {
  const title = "Strict equality should be used (src/format.js:12)";

  test("green evidence reads as a finished run, a measured change, passing tests, a pull request and an OK gate for its commit", () => {
    const text = evidenceText(GREEN, title, true);
    assert.ok(text.includes(title));
    assert.match(text, /^Attempt: 1\b/m);
    assert.match(text, /^Tirion: finished\. Replaced == with === in src\/format\.js\.$/m);
    assert.match(text, /^Change: 2 file\(s\), \+3 -2: src\/format\.js, test\/format\.test\.js$/m);
    assert.match(text, /^Law on the change: within limits$/m);
    assert.match(text, /^Tests: PASS \(npm test\)$/m);
    assert.match(text, /^Pull request: #12 at commit abc1234$/m);
    assert.match(text, /^SonarQube quality gate for commit abc1234: OK$/m);
    assert.match(text, /condition new_violations: OK \(actual 0, threshold 0\)/);
    assert.doesNotMatch(text, /FAIL|REFUSED|new issue|not run|no reading/);
  });

  test("it says whether another attempt is allowed", () => {
    assert.match(evidenceText(GREEN, title, true), /another attempt is allowed/);
    assert.doesNotMatch(evidenceText(GREEN, title, true), /last attempt/);
    assert.match(evidenceText(evidenceWith({ attempt: 2 }), title, false), /^Attempt: 2 .*last attempt/m);
    assert.doesNotMatch(evidenceText(GREEN, title, false), /another attempt is allowed/);
  });

  test("a failed Tirion run is reported with its error, and a run that never happened as such", () => {
    assert.match(evidenceText(evidenceWith({ tirion: TIRION_FAILED }), title, true), /^Tirion: failed \(the model provider returned an error\)/m);
    assert.match(evidenceText(without("tirion"), title, true), /^Tirion: did not run$/m);
  });

  test("a Tirion run that failed without an error is reported with its status", () => {
    assert.match(evidenceText(evidenceWith({ tirion: TIRION_TIMED_OUT }), title, true), /^Tirion: failed \(timed_out\)/m);
  });

  test("a refused change is marked REFUSED with every reason", () => {
    const text = evidenceText(evidenceWith({ diffRuling: REFUSED }), title, true);
    assert.match(text, /^Law on the change: REFUSED: /m);
    for (const reason of REFUSED.reasons) assert.ok(text.includes(reason), reason);
    assert.doesNotMatch(text, /within limits/);
  });

  test("failing tests are marked FAIL with the command and the end of their output", () => {
    const text = evidenceText(evidenceWith({ checks: TESTS_FAIL }), title, true);
    assert.match(text, /^Tests: FAIL \(npm test\)$/m);
    assert.ok(text.includes(TESTS_FAIL.tail));
    assert.doesNotMatch(text, /Tests: PASS/);
  });

  test("tests that never ran are reported as not run", () => {
    assert.match(evidenceText(without("checks"), title, true), /^Tests: not run$/m);
  });

  test("a failed gate is reported with its conditions and each new issue's rule, place and message", () => {
    const text = evidenceText(evidenceWith({ gate: GATE_ERROR }), title, true);
    assert.match(text, /^SonarQube quality gate for commit abc1234: ERROR$/m);
    assert.match(text, /condition new_violations: ERROR \(actual 1, threshold 0\)/);
    assert.match(text, /new issue js:S106 at src\/format\.js:14: Replace this use of console\.log\./);
    assert.doesNotMatch(text, /quality gate for commit \w+: OK/);
  });

  test("a condition without numbers and a new issue without a line are reported all the same", () => {
    const gate: GateReading = { status: "ERROR", sha: SHA, conditions: [{ metric: "new_coverage", status: "ERROR" }], newIssues: [FILE_ISSUE] };
    const text = evidenceText(evidenceWith({ gate }), title, true);
    assert.match(text, /condition new_coverage: ERROR/);
    assert.match(text, /new issue js:S106 at src\/format\.js\b.*Replace this use of console\.log\./);
    assert.doesNotMatch(text, /undefined/);
  });

  test("a missing gate reading is reported as no reading", () => {
    const text = evidenceText(without("gate"), title, true);
    assert.match(text, /^SonarQube quality gate: no reading$/m);
    assert.doesNotMatch(text, /quality gate for commit/);
  });

  test("pieces that are missing are not made up", () => {
    const text = evidenceText({ job: "sq-1", attempt: 1 }, title, false);
    assert.match(text, /Tirion: did not run/);
    assert.match(text, /Tests: not run/);
    assert.match(text, /no reading/);
    assert.doesNotMatch(text, /Change:|Law on the change|Pull request|PASS/);
  });
});

describe("retryFeedback", () => {
  const SILENT: Verdict = { decision: "retry", reason: "a check is red", note: "" };

  test("failing tests are fed back with the command and the end of their output", () => {
    const feedback = retryFeedback({ ...without("pr", "gate"), checks: TESTS_FAIL }, SILENT);
    assert.match(feedback, /tests failed/i);
    assert.ok(feedback.includes("npm test"));
    assert.ok(feedback.includes(TESTS_FAIL.tail));
  });

  test("a refused change is fed back with the law's reasons and a request for a smaller change", () => {
    const feedback = retryFeedback({ ...without("checks", "pr", "gate"), diffRuling: REFUSED }, SILENT);
    for (const reason of REFUSED.reasons) assert.ok(feedback.includes(reason), reason);
    assert.match(feedback, /smaller change/i);
  });

  test("a run that did not finish is fed back with its error", () => {
    const feedback = retryFeedback({ ...without("diff", "diffRuling", "checks", "pr", "gate"), tirion: TIRION_FAILED }, SILENT);
    assert.match(feedback, /did not finish/);
    assert.ok(feedback.includes("the model provider returned an error"));
  });

  test("a run that was cut off without an error is fed back with its status", () => {
    const feedback = retryFeedback({ ...without("diff", "diffRuling", "checks", "pr", "gate"), tirion: TIRION_TIMED_OUT }, SILENT);
    assert.match(feedback, /did not finish.*timed_out/);
  });

  test("a failed gate is fed back with its new issues and the order not to add more", () => {
    const feedback = retryFeedback(evidenceWith({ gate: GATE_ERROR }), SILENT);
    assert.match(feedback, /quality gate for commit abc1234: ERROR/);
    assert.match(feedback, /new issue js:S106 at src\/format\.js:14: Replace this use of console\.log\./);
    assert.match(feedback, /without adding new issues/i);
  });

  test("new issues under a passing gate are fed back too", () => {
    assert.match(retryFeedback(evidenceWith({ gate: { ...GATE_OK, newIssues: [NEW_ISSUE] } }), SILENT), /new issue js:S106/);
  });

  test("the Inspector's note is passed on, and left out when there is none", () => {
    assert.match(retryFeedback(evidenceWith({ checks: TESTS_FAIL }), RETRY), /Inspector.*Leave the export as it was\./);
    assert.doesNotMatch(retryFeedback(evidenceWith({ checks: TESTS_FAIL }), SILENT), /Inspector/);
  });

  test("everything that went wrong is fed back, not only the first thing", () => {
    const feedback = retryFeedback(evidenceWith({ diffRuling: REFUSED, checks: TESTS_FAIL, gate: GATE_ERROR }), RETRY);
    for (const says of [/refused/i, /tests failed/i, /quality gate/, /Inspector/]) assert.match(feedback, says);
  });

  test("green evidence and no note leave nothing to say", () => {
    assert.equal(retryFeedback(GREEN, SILENT), "");
  });
});
