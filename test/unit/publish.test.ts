/**
 * `publishReports` writes the morning report into a shift's run directory, from its ledger and
 * nothing else. Each test writes a short night through the real `Ledger` into a scratch
 * directory and publishes it there.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { Ledger } from "../../src/ledger/ledger.ts";
import { comicStrip } from "../../src/report/comic.ts";
import { dashboardHtml } from "../../src/report/dashboard.ts";
import { shiftFacts } from "../../src/report/facts.ts";
import { publishReports, recordVoice, REPORT_FILES } from "../../src/report/publish.ts";
import { markdownReport, voiceScript } from "../../src/report/words.ts";
import type { Candidate } from "../../src/types.ts";
import { scratch, steppingClock } from "../helpers/fixtures.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const SHIFT = "2026-12-18-0214";
const READABLE = ["report.html", "report.md", "comic.svg", "voice.txt"];

type Mode = "live" | "simulation";

interface Run {
  /** The shift's run directory: its ledger is in it, and its report goes into it. */
  readonly dir: string;
  readonly ledger: Ledger;
}

const scratches: Array<() => void> = [];
after(() => {
  for (const dispose of scratches) dispose();
});

function finding(title: string, more: Partial<Candidate> = {}): Candidate {
  return { id: `sonar-debt:${title}`, chore: "sonar-debt", title, detail: `SonarQube issue: ${title}.`, files: ["src/digest.js"], ruleKey: "javascript:S1440", severity: "MINOR", issueType: "CODE_SMELL", effortMin: 5, line: 8, url: "https://sonarcloud.io/project/issues?id=acme_web&open=AZ1", changesCode: true, ...more };
}

/** A run directory whose ledger has just been opened by a shift. */
function openShift(mode: Mode = "live"): Run {
  const { ledger, dir, dispose } = scratchLedger(SHIFT, steppingClock("2026-12-18T02:14:00", 60_000));
  scratches.push(dispose);
  ledger.note("foreman", "shift.opened", "shift opened on acme/web for 8 h (crew pid 4100)", { mode, repo: "acme/web", hours: 8, brain: "tirion", chores: ["sonar-debt"], law: { merge: "auto", maxAttempts: 2 }, pid: 4100 });
  return { dir, ledger };
}

/** One patrol's work, in the receipts the crew writes: a candidate left for a person, and a job that is parked when its tests fail. */
function workOneJob({ ledger }: Run): void {
  const candidate = finding("Strict equality should be used (src/digest.js:8)");
  const hard = finding("Cognitive Complexity of functions should not be too high (src/store.js:17)", { severity: "CRITICAL" });
  const job = "sonar-debt-1";
  const hash = "d1ff".repeat(16);
  ledger.note("law", "candidate.dismissed", `left for a person: ${hard.title} (severity CRITICAL needs a person)`, { candidate: hard, reasons: ["severity CRITICAL needs a person"] });
  ledger.note("foreman", "job.planned", `planned: ${candidate.title}`, { candidate, branch: `alibi/${job}`, patrol: 1 }, job);
  ledger.note("foreman", "job.started", `starting "${candidate.title}" (attempt 1 of 2)`, { attempt: 1, thread: `${job}-a1`, branch: `alibi/${job}` }, job);
  ledger.note("inspector", "diff.measured", "change is 1 file(s), +3 -1", { attempt: 1, diff: { files: candidate.files, added: 3, removed: 1, hash } }, job);
  ledger.note("inspector", "checks.ran", "tests FAIL (npm test, 12s)", { attempt: 1, result: { ok: false, command: "npm test", exitCode: 1, durationMs: 12_000, tail: "# fail 1" }, hash }, job);
  ledger.note("foreman", "job.closed", "parked: the target's tests fail with this change", { attempt: 1, outcome: "parked", reason: "the target's tests fail with this change" }, job);
}

function closeShift({ ledger }: Run): void {
  const jobs = ledger.ofKind("job.planned").length;
  ledger.note("foreman", "shift.closed", `shift closed: ${jobs} job(s) planned`, { jobs, notReached: 0 });
}

/** A finished night: one case parked, one candidate left for a person. */
function finishedNight(mode: Mode = "live"): Run {
  const run = openShift(mode);
  workOneJob(run);
  closeShift(run);
  return run;
}

const bytesOf = (dir: string, names: readonly string[]): Buffer[] => names.map((name) => readFileSync(join(dir, name)));
const textOf = (dir: string, name: string): string => readFileSync(join(dir, name), "utf8");

describe("REPORT_FILES", () => {
  test("names the dashboard, the Markdown report, the comic strip, the voice script and the facts", () => {
    assert.deepEqual(new Set(REPORT_FILES), new Set(["report.html", "report.md", "comic.svg", "voice.txt", "facts.json"]));
  });
});

describe("publishReports", () => {
  test("writes every report file into the run directory", () => {
    const { dir } = finishedNight();
    publishReports(dir);
    for (const name of REPORT_FILES) assert.ok(readFileSync(join(dir, name)).length > 0, `${name} is missing or empty`);
  });

  test("returns the names of the files it wrote and the facts it wrote them from", () => {
    const { dir, ledger } = finishedNight();
    const published = publishReports(dir);
    assert.deepEqual(published.files, REPORT_FILES);
    assert.deepEqual(published.facts, shiftFacts(ledger.all()));
  });

  test("writes each file from the ledger's facts and nothing else", () => {
    const { dir, ledger } = finishedNight();
    publishReports(dir);
    const facts = shiftFacts(ledger.all());
    assert.equal(textOf(dir, "report.html"), dashboardHtml(facts));
    assert.equal(textOf(dir, "report.md"), markdownReport(facts));
    assert.equal(textOf(dir, "comic.svg"), comicStrip(facts));
    assert.equal(textOf(dir, "voice.txt"), `${voiceScript(facts)}\n`);
  });

  test("writes the facts as JSON that reads back as the same facts", () => {
    const { dir } = finishedNight();
    const { facts } = publishReports(dir);
    assert.deepEqual(JSON.parse(textOf(dir, "facts.json")), JSON.parse(JSON.stringify(facts)));
  });

  test("writes the same bytes when it is run twice on the same ledger", () => {
    const { dir } = finishedNight();
    publishReports(dir);
    const first = bytesOf(dir, REPORT_FILES);
    publishReports(dir);
    const second = bytesOf(dir, REPORT_FILES);
    REPORT_FILES.forEach((name, index) => assert.ok(first[index]?.equals(second[index] ?? Buffer.alloc(0)), `${name} changed between two runs`));
  });

  test("writes the same bytes into another directory that holds a copy of the ledger", () => {
    const original = finishedNight();
    const copy = finishedNight();
    assert.deepEqual(readFileSync(join(copy.dir, "ledger.jsonl")), readFileSync(join(original.dir, "ledger.jsonl")));
    publishReports(original.dir);
    publishReports(copy.dir);
    REPORT_FILES.forEach((name) => assert.ok(readFileSync(join(original.dir, name)).equals(readFileSync(join(copy.dir, name))), `${name} differs between the two directories`));
  });

  test("leaves the ledger as it found it", () => {
    const { dir } = finishedNight();
    const before = readFileSync(join(dir, "ledger.jsonl"));
    publishReports(dir);
    assert.ok(readFileSync(join(dir, "ledger.jsonl")).equals(before));
  });

  test("leaves nothing in the run directory but the report files", () => {
    const { dir } = finishedNight();
    const before = readdirSync(dir);
    publishReports(dir);
    publishReports(dir);
    assert.deepEqual(new Set(readdirSync(dir)), new Set([...before, ...REPORT_FILES]));
  });

  test("writes a new report when the ledger has grown", () => {
    const run = openShift();
    workOneJob(run);
    const early = publishReports(run.dir).facts;
    const earlyPage = textOf(run.dir, "report.html");
    closeShift(run);
    const late = publishReports(run.dir).facts;
    assert.equal(early.closedAt, undefined);
    assert.notEqual(late.closedAt, undefined);
    assert.equal(late.receipts, early.receipts + 1);
    assert.notEqual(textOf(run.dir, "report.html"), earlyPage);
  });

  test("says in every file a person reads that a simulated shift was a simulation", () => {
    const { dir } = finishedNight("simulation");
    publishReports(dir);
    for (const name of READABLE) assert.match(textOf(dir, name), /simulation/i, name);
  });

  test("does not speak of a simulation in the report of a live shift", () => {
    const { dir } = finishedNight();
    publishReports(dir);
    for (const name of READABLE) assert.doesNotMatch(textOf(dir, name), /simulation/i, name);
  });

  test("publishes a shift that is still in progress, and says it is still open", () => {
    const run = openShift();
    workOneJob(run);
    const { facts } = publishReports(run.dir);
    assert.equal(facts.closedAt, undefined);
    assert.match(textOf(run.dir, "report.html"), /still open/);
    assert.match(textOf(run.dir, "report.md"), /still open/);
  });

  test("publishes a shift that had nothing to do", () => {
    const run = openShift();
    closeShift(run);
    const { facts } = publishReports(run.dir);
    assert.deepEqual(facts.cases, []);
    assert.match(textOf(run.dir, "report.md"), /No jobs were planned\./);
    assert.match(textOf(run.dir, "voice.txt"), /Nothing went wrong\./);
  });
});

describe("recordVoice", () => {
  test("has nothing to record with, and writes nothing, on a machine without a speech program", async () => {
    const { dir } = finishedNight();
    publishReports(dir);
    const nowhere = scratch();
    try {
      assert.equal(await recordVoice(dir, ""), undefined);
      assert.equal(await recordVoice(dir, nowhere.dir), undefined);
      assert.equal(existsSync(join(dir, "voice.m4a")), false);
    } finally {
      nowhere.dispose();
    }
  });
});
