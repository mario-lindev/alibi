/**
 * The guard on the Scribe's narration: the fact sheet the Scribe writes from, and the check that
 * every number it quotes is on that sheet. The sheets of whole nights come from ledgers written
 * through the real `Ledger`; the check itself is also put to small sheets written out here, where
 * it is plain which numbers are on them.
 */
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import type { Ledger } from "../../src/ledger/ledger.ts";
import { shiftFacts, type ShiftFacts } from "../../src/report/facts.ts";
import { OUTCOME_LABEL } from "../../src/report/words.ts";
import { factSheet, numbersBacked } from "../../src/shift/report-workflow.ts";
import type { Candidate, Receipt } from "../../src/types.ts";
import { steppingClock, type SteppingClock } from "../helpers/fixtures.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const REPO = "acme/web";
const MINUTE = 60_000;
const TESTS_RED = "the target's tests fail with this change";

type Mode = "live" | "simulation";

const scratches: Array<() => void> = [];
after(() => {
  for (const dispose of scratches) dispose();
});

/** A SonarQube finding as the sonar-debt scout hands it over. */
function finding(title: string, effortMin = 5): Candidate {
  return { id: `sonar-debt:${title}`, chore: "sonar-debt", title, detail: `SonarQube issue: ${title}.`, files: ["src/digest.js"], ruleKey: "javascript:S1440", severity: "MINOR", issueType: "CODE_SMELL", effortMin, line: 8, url: "https://sonarcloud.io/project/issues?id=acme_web&open=AZ1", changesCode: true };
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
    const { ledger, dispose } = scratchLedger("2026-12-18-0214", this.clock);
    scratches.push(dispose);
    this.ledger = ledger;
    this.opened = ledger.note("foreman", "shift.opened", `shift opened on ${REPO} for 8 h (crew pid 4100)`, { mode, repo: REPO, hours: 8, brain: "tirion", chores: ["sonar-debt"], law: { merge: "auto", maxAttempts: 2 }, pid: 4100 });
  }

  facts(): ShiftFacts {
    return shiftFacts(this.ledger.all());
  }

  /** Plans a job for `candidate` and returns the job's id. */
  plan(candidate: Candidate): string {
    const job = `sonar-debt-${this.ledger.ofKind("job.planned").length + 1}`;
    this.ledger.note("foreman", "job.planned", `planned: ${candidate.title}`, { candidate, branch: `alibi/${job}`, patrol: 1 }, job);
    return job;
  }

  dismiss(candidate: Candidate, reason: string): void {
    this.ledger.note("law", "candidate.dismissed", `left for a person: ${candidate.title} (${reason})`, { candidate, reasons: [reason] });
  }

  start(job: string): Receipt {
    return this.about(job, "foreman", "job.started", "starting (attempt 1 of 2)", { thread: `${job}-a1`, branch: `alibi/${job}` });
  }

  /** A whole attempt that ends in a merge, with the receipts that back the merge. */
  merged(job: string): Receipt {
    const pr = Number(job.split("-").at(-1));
    const sha = String(pr).padEnd(40, "c0de");
    const hash = String(pr).padEnd(64, "d1ff");
    this.start(job);
    this.about(job, "inspector", "checks.ran", "tests pass (npm test, 12s)", { result: { ok: true, command: "npm test", exitCode: 0, durationMs: 12_000, tail: "" }, hash });
    this.about(job, "crew", "pr.submitted", `pull request #${pr} carries commit ${sha.slice(0, 7)}`, { pr: { number: pr, url: `https://github.com/${REPO}/pull/${pr}`, sha }, hash });
    this.about(job, "sonar", "gate.read", `SonarQube quality gate OK for ${sha.slice(0, 7)}`, { reading: { status: "OK", sha, conditions: [], newIssues: [] } });
    this.about(job, "inspector", "inspector.verdict", "merge: every check is green", { verdict: { decision: "merge", reason: "every check is green" }, by: "agent" });
    this.about(job, "law", "law.ruling", "merge allowed: every condition has a green receipt", { stage: "merge", allowed: true, reasons: [], sha });
    this.ledger.note("crew", "effect.intent", `about to: merge pull request #${pr} at ${sha.slice(0, 7)}`, { key: `pr:merge:${pr}` }, job);
    this.ledger.note("crew", "effect.done", `done: merge pull request #${pr} at ${sha.slice(0, 7)}`, { key: `pr:merge:${pr}`, via: "performed", result: { merged: true, sha } }, job);
    return this.close(job, "merged", "tests green, SonarQube gate OK, merged");
  }

  /** A whole attempt that is parked because the target's tests fail. */
  parked(job: string): Receipt {
    this.start(job);
    this.about(job, "inspector", "checks.ran", "tests FAIL (npm test, 12s)", { result: { ok: false, command: "npm test", exitCode: 1, durationMs: 12_000, tail: "# fail 1" }, hash: "d1ff".repeat(16) });
    return this.close(job, "parked", TESTS_RED);
  }

  close(job: string, outcome: string, reason: string): Receipt {
    return this.about(job, "foreman", "job.closed", `${outcome}: ${reason}`, { outcome, reason });
  }

  /** The supervisor finds the crew dead and starts it again. Returns the receipt the crew is back with. */
  crashAndRestart(): Receipt {
    this.ledger.note("supervisor", "crash.detected", "the crew was killed (SIGKILL); starting it again (restart 1 of 20)", { code: null, signal: "SIGKILL", restart: 1 });
    this.clock.advance(5 * MINUTE);
    return this.ledger.note("foreman", "shift.resumed", "crew restarted (pid 4217); carrying on", { pid: 4217 });
  }

  outage(): void {
    const error = "connect ECONNREFUSED 127.0.0.1:11434";
    this.ledger.note("counsel", "model.unavailable", `the model did not answer (${error}); using the deterministic default`, { error });
  }

  closeShift(): Receipt {
    const jobs = this.ledger.ofKind("job.planned").length;
    const started = new Set(this.ledger.ofKind("job.started").map((receipt) => receipt.job)).size;
    return this.ledger.note("foreman", "shift.closed", `shift closed: ${started} of ${jobs} job(s) reached`, { jobs, notReached: jobs - started });
  }

  private about(job: string, actor: string, kind: string, msg: string, data: Record<string, unknown>): Receipt {
    return this.ledger.note(actor, kind, msg, { attempt: 1, ...data }, job);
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

const equality = finding("Strict equality should be used (src/digest.js:8)", 5);
const logging = finding("Console logging should not be used (src/format.js:5)", 10);
const unused = finding("Unused imports should be removed (src/store.js:2)", 2);
const vars = finding("Variables should be declared with let or const (src/digest.js:5)", 2);
const complexity = finding("Cognitive Complexity of functions should not be too high (src/store.js:17)", 45);

interface Busy {
  readonly night: Night;
  readonly sheet: Record<string, unknown>;
  /** The last receipt before the crew was killed, the first after it came back, and the one that closed the shift. */
  readonly dark: Receipt;
  readonly back: Receipt;
  readonly closed: Receipt;
}

/** Two merges, a kill between jobs, a parked case, a job never reached, a model outage and a candidate left for a person. */
const busy = once((): Busy => {
  const night = new Night();
  const first = night.plan(equality);
  const second = night.plan(logging);
  const third = night.plan(unused);
  night.plan(vars);
  night.dismiss(complexity, "severity CRITICAL needs a person");
  night.merged(first);
  const dark = night.merged(second);
  const back = night.crashAndRestart();
  night.outage();
  night.parked(third);
  const closed = night.closeShift();
  return { night, sheet: factSheet(night.facts()), dark, back, closed };
});

describe("factSheet", () => {
  test("says which repository it was and that a live shift was not a simulation", () => {
    const { sheet } = busy();
    assert.equal(sheet.repository, REPO);
    assert.equal(sheet.simulation, false);
  });

  test("says that a simulated shift was a simulation", () => {
    const night = new Night("simulation");
    night.closeShift();
    assert.equal(factSheet(night.facts()).simulation, true);
  });

  test("gives the hours of the shift as times of day, and its length", () => {
    const { night, sheet, closed } = busy();
    assert.equal(sheet.opened, clock(night.opened));
    assert.equal(sheet.closed, clock(closed));
    const minutes = night.facts().durationMs / MINUTE;
    assert.ok(String(sheet.duration).startsWith(`${minutes}m`), String(sheet.duration));
  });

  test("counts the cases and how each of them ended", () => {
    const { sheet } = busy();
    const counted = Object.fromEntries(["cases", "merged", "prOpen", "parked", "skipped", "failed", "done", "inFlight", "notReached", "retries"].map((key) => [key, sheet[key]]));
    assert.deepEqual(counted, { cases: 4, merged: 2, prOpen: 0, parked: 1, skipped: 0, failed: 0, done: 0, inFlight: 0, notReached: 1, retries: 0 });
  });

  test("counts what was left for a person and the minutes of debt that were paid off", () => {
    const { sheet } = busy();
    assert.equal(sheet.leftForAPerson, 1);
    assert.equal(sheet.minutesOfDebtPaidOff, 15);
  });

  test("lists each interruption: its cause, when the crew went dark, when it was back and where it picked up", () => {
    const { sheet, dark, back } = busy();
    assert.deepEqual(sheet.interruptions, [{ cause: "killed", at: clock(dark), back: clock(back), pickedUpAt: "the next thing in the queue" }]);
  });

  test("lists each case in trouble: its title, how it ended in the report's own words, and why", () => {
    assert.deepEqual(busy().sheet.trouble, [{ title: unused.title, outcome: OUTCOME_LABEL.parked, reason: TESTS_RED }]);
  });

  test("counts the times the model did not answer", () => {
    assert.equal(busy().sheet.modelOutages, 1);
  });

  test("counts the receipts and says that they check out", () => {
    const { night, sheet } = busy();
    assert.equal(sheet.receipts, night.ledger.all().length);
    assert.equal(sheet.receiptsCheckOut, true);
  });

  test("says that the receipts do not check out when one of them was changed", () => {
    const receipts = busy().night.ledger.all().map((receipt) => (receipt.seq === 3 ? { ...receipt, data: { ...receipt.data, msg: "nothing to see here" } } : receipt));
    assert.equal(factSheet(shiftFacts(receipts)).receiptsCheckOut, false);
  });

  test("is plain data: written as JSON and read back, it is the same sheet", () => {
    const { sheet } = busy();
    assert.deepEqual(JSON.parse(JSON.stringify(sheet)), sheet);
  });

  test("is the same sheet every time for the same ledger", () => {
    const { night, sheet } = busy();
    assert.deepEqual(factSheet(night.facts()), sheet);
  });

  test("is all zeroes and empty lists for a shift that had nothing to do", () => {
    const night = new Night();
    night.closeShift();
    const sheet = factSheet(night.facts());
    assert.equal(sheet.cases, 0);
    assert.equal(sheet.merged, 0);
    assert.equal(sheet.leftForAPerson, 0);
    assert.equal(sheet.minutesOfDebtPaidOff, 0);
    assert.deepEqual(sheet.interruptions, []);
    assert.deepEqual(sheet.trouble, []);
  });

  test("has no cases, only what was left for a person, when every candidate was dismissed", () => {
    const night = new Night();
    night.dismiss(complexity, "severity CRITICAL needs a person");
    night.dismiss(vars, "src/digest.js is a protected path");
    night.closeShift();
    const sheet = factSheet(night.facts());
    assert.equal(sheet.cases, 0);
    assert.equal(sheet.leftForAPerson, 2);
    assert.deepEqual(sheet.trouble, []);
  });

  test("counts the job in flight and the ones not reached while the shift is still in progress", () => {
    const night = new Night();
    const first = night.plan(equality);
    const second = night.plan(logging);
    night.plan(unused);
    night.merged(first);
    night.start(second);
    const sheet = factSheet(night.facts());
    assert.equal(sheet.cases, 3);
    assert.equal(sheet.merged, 1);
    assert.equal(sheet.inFlight, 1);
    assert.equal(sheet.notReached, 1);
  });
});

describe("numbersBacked", () => {
  /** A sheet with these numbers on it and no others: 2, 14, 8, 26, 6, 12, 7, 3, 1, 96 and 35. */
  const SHEET = JSON.stringify({ opened: "02:14", closed: "08:26", duration: "6h 12m", cases: 7, merged: 3, parked: 1, receipts: 96, minutesOfDebtPaidOff: 35 });

  test("passes a narration whose numbers are all on the fact sheet", () => {
    assert.equal(numbersBacked("7 cases on the desk. 3 closed clean, 1 would not crack. 96 receipts say so.", SHEET), true);
  });

  test("passes a narration that quotes no number at all", () => {
    assert.equal(numbersBacked("The office was dark and the backlog was not going anywhere.", SHEET), true);
    assert.equal(numbersBacked("", SHEET), true);
  });

  test("fails a narration that quotes a number the sheet does not have", () => {
    assert.equal(numbersBacked("4096 receipts back every word of it.", SHEET), false);
  });

  test("fails a narration with one invented number among true ones", () => {
    assert.equal(numbersBacked("7 cases on the desk. 3 closed clean, 5 would not crack.", SHEET), false);
  });

  test("finds a number wherever it stands: in brackets, after a sign, inside a word", () => {
    for (const text of ["It took a while (40 minutes).", "Pull request #40 is waiting.", "Case40 would not crack.", "A bill of $40."]) assert.equal(numbersBacked(text, SHEET), false, text);
    for (const text of ["It took a while (35 minutes).", "Pull request #7 is waiting."]) assert.equal(numbersBacked(text, SHEET), true, text);
  });

  test("passes a time of day that is on the sheet, written as the sheet writes it", () => {
    assert.equal(numbersBacked("02:14. The team went home.", SHEET), true);
    assert.equal(numbersBacked("By 08:26 it was over.", SHEET), true);
  });

  test("fails a time of day that is not on the sheet", () => {
    assert.equal(numbersBacked("04:47. The team went home.", SHEET), false);
    assert.equal(numbersBacked("By 09:30 it was over.", SHEET), false);
  });

  test("passes the length of the shift as the sheet gives it", () => {
    assert.equal(numbersBacked("6h 12m of quiet work.", SHEET), true);
  });

  test("fails a number written with a thousands separator when the sheet has no such number", () => {
    assert.equal(numbersBacked("5,440 receipts back every word of it.", SHEET), false);
    assert.equal(numbersBacked("5.440 receipts back every word of it.", SHEET), false);
    assert.equal(numbersBacked("5 440 receipts back every word of it.", SHEET), false);
  });

  test("fails a percentage that is not on the sheet", () => {
    assert.equal(numbersBacked("99% of the backlog is gone.", SHEET), false);
    assert.equal(numbersBacked("43 percent of the cases closed clean.", SHEET), false);
    assert.equal(numbersBacked("A success rate of 42.9%.", SHEET), false);
  });

  test("lets the signal the crew was killed with pass: kill -9 is a name, not a count", () => {
    for (const text of ["Somebody ran kill -9 on the crew.", "KILL -9. Lights out.", "Then came the Kill -9."]) assert.equal(numbersBacked(text, SHEET), true, text);
  });

  test("does not let the same digit pass anywhere else", () => {
    assert.equal(numbersBacked("9 cases on the desk.", SHEET), false);
    assert.equal(numbersBacked("The crew was killed 9 times.", SHEET), false);
  });

  test("still checks the other numbers of a narration that names the kill signal", () => {
    assert.equal(numbersBacked("kill -9 at 02:14, and 3 cases closed clean.", SHEET), true);
    assert.equal(numbersBacked("kill -9, and 77 cases closed clean.", SHEET), false);
  });

  test("passes every count and every time of a real night's fact sheet", () => {
    const { sheet } = busy();
    const written = JSON.stringify(sheet);
    const quotable = Object.entries(sheet).filter(([, value]) => typeof value === "number" || (typeof value === "string" && /\d/.test(value)));
    assert.ok(quotable.length >= 12, `only ${quotable.length} facts with a number in them`);
    for (const [name, value] of quotable) assert.equal(numbersBacked(`The ${name} came to ${value}.`, written), true, `${name}: ${value}`);
  });

  test("fails a number that a real night's fact sheet does not have", () => {
    const written = JSON.stringify(busy().sheet);
    const largest = Math.max(...(written.match(/\d+/g) ?? []).map(Number));
    assert.equal(numbersBacked(`${largest + 1} cases closed clean.`, written), false);
  });
});
