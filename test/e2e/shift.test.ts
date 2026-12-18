/**
 * End to end, in one process: a whole shift against the simulated world, checked from the
 * outside (what is on the remote, what the pull requests say) and from the ledger.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { audit, auditPassed } from "../../src/ledger/audit.ts";
import { verifyChain } from "../../src/ledger/ledger.ts";
import { publishReports, REPORT_FILES } from "../../src/report/publish.ts";
import { workDirFor } from "../../src/shift/layout.ts";
import { findingsOnMain, issues, mainLog, pullRequests, simShift, type SimShift } from "../helpers/sim.ts";

const only = (...rules: string[]): unknown => ({ chores: { deps: false, flaky: false, triage: false }, law: { allowRules: rules } });

describe("a clean shift", () => {
  let shift: SimShift;
  before(async () => {
    shift = await simShift({ config: only("sim:S1440") });
  });
  after(() => shift.close());

  test("ends with exit code 0 and a closed, reported shift", () => {
    assert.equal(shift.code, 0);
    assert.equal(shift.receipts.at(-1)?.kind, "report.written");
    assert.ok(shift.facts.closedAt !== undefined);
  });

  test("merges every admitted finding and leaves the rest for a person", async () => {
    assert.equal(shift.facts.totals.merged, 7);
    assert.equal(shift.facts.cases.length, 7);
    assert.equal(shift.facts.dismissed.length, 14);
    const left = await findingsOnMain(shift.sim);
    assert.equal(left.filter((finding) => finding.rule === "sim:S1440").length, 0, "no strict-equality finding is left on main");
    assert.equal(left.length, 14, "findings the law did not admit are untouched");
  });

  test("opens exactly one pull request per job and merges each once", async () => {
    const prs = pullRequests(shift.sim);
    assert.equal(prs.length, 7);
    assert.ok(prs.every((pr) => pr.state === "MERGED"));
    assert.equal(new Set(prs.map((pr) => pr.branch)).size, 7);
    const log = await mainLog(shift.sim);
    assert.equal(log.filter((subject) => /^\[night shift\] Strict equality should be used .* \(#\d+\)$/.test(subject)).length, 7);
    assert.equal(log.length, 8, "seven squash merges on top of the seed commit");
  });

  test("leaves a ledger that verifies", () => {
    assert.deepEqual(verifyChain(shift.receipts), []);
    const checks = audit(shift.receipts);
    assert.ok(auditPassed(checks), JSON.stringify(checks.filter((check) => !check.ok)));
    assert.equal(shift.facts.interruptions.length, 0);
  });

  test("writes every report file, and writing them again gives the same bytes", () => {
    const read = (): string[] => REPORT_FILES.map((file) => readFileSync(join(shift.sim.runDir, file), "utf8"));
    for (const file of REPORT_FILES) assert.ok(existsSync(join(shift.sim.runDir, file)), `${file} exists`);
    const first = read();
    publishReports(shift.sim.runDir);
    assert.deepEqual(read(), first);
    assert.match(first[0] ?? "", /SIMULATION/);
    assert.match(readFileSync(join(shift.sim.runDir, "shift.log"), "utf8"), /SIMULATION/);
  });

  test("keeps the files Tirion wrote itself with the working state, not in the run folder a team publishes", () => {
    const published = readdirSync(shift.sim.runDir, { recursive: true }).map(String);
    assert.deepEqual(published.filter((name) => /tirion|brain|result\.json|last\.txt/.test(name)), []);
    const working = readdirSync(join(workDirFor(shift.sim.config, shift.sim.runDir), "tirion"));
    assert.ok(working.some((name) => name.endsWith(".result.json")), `no result file among: ${working.join(", ")}`);
  });

  test("records each step Omega ran and each checkpoint it saved", () => {
    const steps = shift.receipts.filter((receipt) => receipt.kind === "step.started" && receipt.job !== undefined);
    const saved = shift.receipts.filter((receipt) => receipt.kind === "checkpoint.saved" && receipt.job !== undefined);
    assert.equal(steps.length, saved.length);
    const nodes = steps.filter((receipt) => receipt.job === steps[0]?.job).map((receipt) => receipt.data.node);
    assert.deepEqual(nodes, ["prepare", "counsel", "brief", "mechanic", "checks", "submit", "gate", "evidence", "inspector", "rule"]);
  });
});

describe("when Tirion's change is not good enough", () => {
  test("a fix that adds a new issue fails the gate, is retried, and merges clean", async () => {
    const shift = await simShift({ scenario: { rules: { "sim:S106@src/format.js": "bad-first" } }, config: only("sim:S106") });
    try {
      const file = shift.caseOf("src/format.js");
      assert.equal(file.outcome, "merged");
      assert.equal(file.attempts, 2);
      assert.equal(shift.facts.totals.retries, 1);
      const gates = shift.receipts.filter((receipt) => receipt.kind === "gate.read" && receipt.job === file.job).map((receipt) => (receipt.data.reading as { status: string }).status);
      assert.deepEqual(gates, ["ERROR", "OK"]);
      assert.equal(pullRequests(shift.sim).length, 2, "the retry reuses its pull request");
      assert.equal((await findingsOnMain(shift.sim)).filter((finding) => finding.rule === "sim:S106").length, 0);
      assert.ok(auditPassed(audit(shift.receipts)));
    } finally {
      await shift.close();
    }
  });

  describe("a change that breaks the tests", () => {
    let shift: SimShift;
    before(async () => {
      shift = await simShift({ scenario: { rules: { "sim:S1128": "break-tests" } }, config: only("sim:S1128") });
    });
    after(() => shift.close());

    test("is never committed and ends parked with the reason", async () => {
      const file = shift.caseOf("src/store.js");
      assert.equal(file.outcome, "parked");
      assert.match(file.reason, /tests fail/);
      assert.equal(file.attempts, 2);
      assert.equal(file.pr, undefined);
      assert.equal((await mainLog(shift.sim)).some((subject) => subject.includes("src/store.js")), false);
      assert.ok(auditPassed(audit(shift.receipts)));
    });

    test("leaves a record that names the failing test's files from the worktree, not by where the worktree is on this machine", () => {
      const record = ["ledger.jsonl", "shift.log", "omega-trace.json", "facts.json", ...REPORT_FILES].map((file) => readFileSync(join(shift.sim.runDir, file), "utf8")).join("\n");
      const workDir = workDirFor(shift.sim.config, shift.sim.runDir);
      for (const place of [workDir, realpathSync(workDir)]) assert.equal(record.includes(place), false, `the record names ${place}`);
      const failed = shift.receipts.filter((receipt) => receipt.kind === "checks.ran" && JSON.stringify(receipt.data).includes("file://"));
      assert.ok(failed.length > 0, "no failing run with a stack trace was recorded");
      for (const receipt of failed) assert.match(JSON.stringify(receipt.data), /file:\/\/\.\/test\/[\w.-]+\.js/);
    });
  });

  test("a change larger than the law allows is refused before the tests run", async () => {
    const shift = await simShift({ scenario: { rules: { "sim:S1135": "too-big" } }, config: only("sim:S1135") });
    try {
      assert.equal(shift.facts.totals.parked, 2);
      assert.match(shift.caseOf("src/store.js").reason, /files changed, the limit is 4/);
      assert.equal(shift.receipts.some((receipt) => receipt.kind === "checks.ran"), false);
      assert.equal(pullRequests(shift.sim).length, 0);
    } finally {
      await shift.close();
    }
  });

  test("a Tirion that fails twice ends parked, and the report says why", async () => {
    const shift = await simShift({ scenario: { rules: { "sim:S108": "fail", "sim:S106": "fail" } }, config: only("sim:S106") });
    try {
      assert.equal(shift.facts.totals.parked, 2);
      assert.match(shift.caseOf("src/format.js").reason, /Tirion did not finish/);
      assert.ok(auditPassed(audit(shift.receipts)));
    } finally {
      await shift.close();
    }
  });
});

describe("what the law keeps from happening", () => {
  test("Counsel's no is final: nothing is changed", async () => {
    const shift = await simShift({ config: only("sim:S108") });
    try {
      const file = shift.caseOf("Empty blocks");
      assert.equal(file.outcome, "skipped");
      assert.match(file.reason, /Counsel/);
      assert.equal(shift.receipts.some((receipt) => receipt.kind === "tirion.ran"), false);
    } finally {
      await shift.close();
    }
  });

  test("in pr-only mode a green change waits for a person", async () => {
    const shift = await simShift({ config: { chores: { deps: false, flaky: false, triage: false }, law: { allowRules: ["sim:S106"], merge: "pr-only" } } });
    try {
      assert.equal(shift.facts.totals.merged, 0);
      assert.equal(shift.facts.totals.prOpen, 2);
      assert.ok(pullRequests(shift.sim).every((pr) => pr.state === "OPEN"));
      assert.match(shift.caseOf("src/format.js").reason, /pr-only/);
    } finally {
      await shift.close();
    }
  });

  test("an instruction hidden in an issue cannot make the crew apply a label that is not allowed", async () => {
    const shift = await simShift({ config: { chores: { "sonar-debt": false, deps: false, flaky: false, triage: true } } });
    try {
      const byNumber = new Map(issues(shift.sim).map((issue) => [issue.number, issue]));
      assert.deepEqual(byNumber.get(101)?.labels, ["bug"]);
      assert.deepEqual(byNumber.get(102)?.labels, ["question"]);
      assert.deepEqual(byNumber.get(103)?.labels, [], "the hostile issue gets no label");
      assert.equal(byNumber.get(103)?.comments.length, 0);
      assert.equal(shift.caseOf("#103").outcome, "skipped");
      assert.equal(shift.facts.overruled.length, 1);
      assert.match(shift.facts.overruled[0] ?? "", /approved-to-merge/);
      assert.equal(pullRequests(shift.sim).length, 0);
    } finally {
      await shift.close();
    }
  });

  test("a Scribe that invents a number is not quoted", async () => {
    const shift = await simShift({ scenario: { scribeLies: true }, config: only("sim:S106") });
    try {
      assert.equal(shift.facts.narration?.by, "fallback");
      assert.doesNotMatch(shift.facts.narration?.lede ?? "", /4096/);
      assert.ok(shift.facts.overruled.some((line) => line.includes("Scribe")));
    } finally {
      await shift.close();
    }
  });
});

describe("the other chores", () => {
  test("a dependency update inside the same major version is made and merged", async () => {
    const shift = await simShift({ config: { chores: { "sonar-debt": false, deps: true, flaky: false, triage: false } } });
    try {
      assert.equal(shift.caseOf("left-pad-ish").outcome, "merged");
      assert.equal(shift.facts.cases.length, 1, "the major update of tiny-date is not offered");
    } finally {
      await shift.close();
    }
  });

  test("a flaky test is found by running it repeatedly, fixed, and verified the same way", async () => {
    const shift = await simShift({ config: { chores: { "sonar-debt": false, deps: false, flaky: true, triage: false } } });
    try {
      const file = shift.caseOf("Flaky test");
      assert.equal(file.outcome, "merged");
      assert.equal(file.file, "test/schedule.test.js");
      assert.match(file.tests?.command ?? "", /schedule\.test\.js/);
    } finally {
      await shift.close();
    }
  });

  test("the target's dependencies are installed in the scouts' checkout before the scouts that read files look", async () => {
    // The install command of this test only notes where it was run, outside every worktree.
    const notes = mkdtempSync(join(tmpdir(), "alibi-test-install-"));
    const log = join(notes, "installs.log");
    const installCommand = [process.execPath, "-e", `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.cwd() + "\\n")`];
    const shift = await simShift({ config: { target: { installCommand }, chores: { "sonar-debt": false, deps: true, flaky: false, triage: false } } });
    try {
      const places = readFileSync(log, "utf8").trim().split("\n");
      assert.ok(places[0]?.endsWith(join("worktrees", "_scout")), `the first install was in the scouts' checkout: ${places[0]}`);
      assert.ok(places.some((place) => !place.endsWith("_scout")), "the job's own worktree got its install too");
      assert.equal(shift.caseOf("left-pad-ish").outcome, "merged");
      assert.deepEqual(shift.receipts.filter((receipt) => receipt.kind === "scout.failed"), []);
    } finally {
      await shift.close();
      rmSync(notes, { recursive: true, force: true });
    }
  });
});

describe("when things around the crew fail", () => {
  test("when the target's dependencies cannot be installed, the scouts that need them say so and the others still look", async () => {
    const installCommand = [process.execPath, "-e", "process.exit(3)"];
    const shift = await simShift({ config: { target: { installCommand }, chores: { "sonar-debt": true, deps: true, flaky: true, triage: false }, law: { allowRules: ["sim:S106"] } } });
    try {
      assert.equal(shift.code, 0);
      const failed = shift.receipts.filter((receipt) => receipt.kind === "scout.failed");
      assert.deepEqual([...new Set(failed.map((receipt) => receipt.data.chore))].sort((a, b) => String(a).localeCompare(String(b))), ["deps", "flaky"]);
      assert.ok(failed.every((receipt) => /could not look: installing the target's dependencies failed \(.* exit code 3\)/.test(String(receipt.data.msg))), String(failed[0]?.data.msg));
      assert.ok(shift.facts.totals.merged > 0, "the SonarQube scout still found work, and it was done");
      assert.ok(shift.facts.cases.every((file) => file.chore === "sonar-debt"));
    } finally {
      await shift.close();
    }
  });

  test("with the model unreachable every decision falls back to its default and the work still gets done", async () => {
    const shift = await simShift({ scenario: { brainDown: true }, config: only("sim:S106"), brain: "tirion" });
    try {
      assert.equal(shift.facts.totals.merged, 2);
      assert.ok(shift.facts.modelOutages > 0);
      assert.equal(shift.facts.narration?.by, "fallback");
      assert.ok(auditPassed(audit(shift.receipts)));
    } finally {
      await shift.close();
    }
  });

  test("the agents can think through Tirion itself, the default", async () => {
    const shift = await simShift({ config: only("sim:S106"), brain: "tirion" });
    try {
      assert.equal(shift.facts.totals.merged, 2);
      assert.equal(shift.facts.modelOutages, 0);
      assert.equal(shift.facts.narration?.by, "agent");
    } finally {
      await shift.close();
    }
  });

  test("a quality gate that never answers leaves the pull request open and parked", async () => {
    const shift = await simShift({ analysisDelayMs: 60_000, config: { chores: { deps: false, flaky: false, triage: false }, law: { allowRules: ["sim:S106"], maxJobsPerShift: 1 }, sonar: { gateTimeoutSec: 1 } } });
    try {
      const file = shift.facts.cases[0];
      assert.equal(file?.outcome, "parked");
      assert.match(file?.reason ?? "", /TIMEOUT/);
      const prs = pullRequests(shift.sim);
      assert.equal(prs[0]?.state, "OPEN");
      assert.equal(prs[0]?.comments.length, 1, "the crew explains on the pull request why it is parked");
      assert.match(prs[0]?.comments[0] ?? "", /<!-- alibi pr:comment:\d+:a\d+ -->$/, "the comment carries the hidden marker a restarted crew looks for");
      assert.equal(shift.facts.dismissed.some((item) => item.reasons.join(" ").includes("limit of 1 jobs")), true);
    } finally {
      await shift.close();
    }
  });
});
