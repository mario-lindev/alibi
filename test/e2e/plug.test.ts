/**
 * Pull-the-plug tests. The crew runs as a real child process under the real supervisor and is
 * killed with SIGKILL at a chosen moment; the supervisor starts it again. Each test then checks
 * the outside world (the remote, the pull requests) as well as the ledger: the work is finished,
 * and nothing was done twice.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { audit, auditPassed } from "../../src/ledger/audit.ts";
import { readLedger } from "../../src/ledger/ledger.ts";
import { EXIT_CANNOT_START, EXIT_DONE, EXIT_PAUSED } from "../../src/shift/exit.ts";
import { workDirFor } from "../../src/shift/layout.ts";
import { readSupervisor, supervise } from "../../src/shift/supervisor.ts";
import type { Receipt } from "../../src/types.ts";
import { readJson, readText } from "../../src/util/fsx.ts";
import type { Scenario, SimWorld } from "../../sim/world.ts";
import { closeSim, findingsOnMain, mainLog, pullRequests, readShift, simWorld, type SimShift } from "../helpers/sim.ts";

const ENTRY = join(import.meta.dirname, "..", "..", "bin", "alibi.mjs");
const TWO_JOBS = { chores: { deps: false, flaky: false, triage: false }, law: { allowRules: ["sim:S106"] } };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(read: () => T | undefined, timeoutMs = 60_000): Promise<T> {
  for (let waited = 0; waited < timeoutMs; waited += 50) {
    const value = read();
    if (value !== undefined) return value;
    await sleep(50);
  }
  throw new Error("timed out waiting");
}

interface RunOptions {
  readonly env?: Record<string, string>;
  readonly maxRestarts?: number;
  readonly command?: readonly string[];
}

function superviseSim(sim: SimWorld, options: RunOptions = {}): Promise<number> {
  return supervise({
    runDir: sim.runDir,
    workDir: workDirFor(sim.config, sim.runDir),
    command: options.command ?? [process.execPath, ENTRY, "crew", "--run", sim.runDir, "--config", sim.configPath],
    maxRestarts: options.maxRestarts ?? 3,
    env: { ...process.env, DO_NOT_TRACK: "1", ...options.env },
    backoffMs: () => 50,
    stdio: "ignore"
  });
}

/** How many times the stand-in Tirion was started for each work session (ask-mode questions are not sessions). */
function tirionLaunches(sim: SimWorld): number[] {
  const dir = join(sim.dir, "tirion-sessions");
  return readdirSync(dir).map((file) => readJson<{ launches: number }>(join(dir, file), { launches: 0 }).launches);
}

const ofKind = (receipts: readonly Receipt[], kind: string): Receipt[] => receipts.filter((receipt) => receipt.kind === kind);

/** How every case ended and the end of the shift's log: what a failed check needs to show to be understood. */
function howItWent(shift: SimShift): string {
  const cases = shift.facts.cases.map((file) => `${file.outcome}: ${file.title} (${file.reason})`);
  return [...cases, "", ...readText(join(shift.sim.runDir, "shift.log")).split("\n").slice(-60)].join("\n");
}

/** The checks every interrupted shift must pass, whatever the moment it was killed at. */
async function assertFinishedOnce(shift: SimShift, jobs: number): Promise<void> {
  assert.equal(shift.code, EXIT_DONE, readText(join(shift.sim.runDir, "shift.log")).split("\n").slice(-12).join("\n"));
  const checks = audit(shift.receipts);
  assert.ok(auditPassed(checks), JSON.stringify(checks.filter((check) => !check.ok)));
  assert.equal(shift.facts.totals.merged, jobs, howItWent(shift));
  const prs = pullRequests(shift.sim);
  assert.equal(prs.length, jobs, "one pull request per job, never a duplicate");
  assert.ok(prs.every((pr) => pr.state === "MERGED"));
  assert.equal((await mainLog(shift.sim)).length, jobs + 1, "one squash merge per job on top of the seed commit");
  assert.equal((await findingsOnMain(shift.sim)).filter((finding) => finding.rule === "sim:S106").length, 0);
  assert.equal(shift.receipts.at(-1)?.kind, "report.written");
}

interface Drill {
  readonly point: string;
  /** The kind of side effect that must be found in place, not repeated, after the restart. */
  readonly reconciled?: string;
  /** How often Tirion may have been started for the job that was interrupted. */
  readonly launches: number;
}

const DRILLS: readonly Drill[] = [
  { point: "step:scout", launches: 1 },
  { point: "step:enqueue", launches: 1 },
  { point: "step:prepare", launches: 1 },
  { point: "step:mechanic", launches: 1 },
  { point: "effect:tirion", reconciled: "tirion:", launches: 1 },
  { point: "step:checks", launches: 1 },
  { point: "effect:commit", launches: 1 },
  { point: "effect:push", reconciled: "push:", launches: 1 },
  { point: "effect:pr:open", reconciled: "pr:open:", launches: 1 },
  { point: "step:gate", launches: 1 },
  { point: "step:rule", launches: 1 },
  { point: "effect:pr:merge", reconciled: "pr:merge:", launches: 1 },
  { point: "step:casefile", launches: 1 },
  { point: "step:publish", launches: 1 }
];

describe("pulling the plug at a chosen moment", () => {
  for (const drill of DRILLS) {
    test(`a crew killed at ${drill.point} comes back and finishes without doing anything twice`, async () => {
      const sim = await simWorld({ config: TWO_JOBS });
      try {
        const shift = readShift(sim, await superviseSim(sim, { env: { ALIBI_CHAOS: drill.point } }));
        assert.ok(readText(join(workDirFor(sim.config, sim.runDir), "chaos.fired")).startsWith(drill.point), "the drill fired at the chosen point");
        const crashes = ofKind(shift.receipts, "crash.detected");
        assert.equal(crashes.length, 1);
        assert.equal(crashes[0]?.data.signal, "SIGKILL");
        assert.equal(ofKind(shift.receipts, "shift.resumed").length, 1);
        assert.deepEqual(shift.facts.interruptions.map((stop) => stop.cause), ["killed"]);
        await assertFinishedOnce(shift, 2);
        assert.ok(tirionLaunches(sim).every((launches) => launches <= drill.launches), `Tirion launches per session: ${tirionLaunches(sim).join(", ")}`);
        const found = ofKind(shift.receipts, "effect.done").filter((receipt) => receipt.data.via === "reconciled").map((receipt) => String(receipt.data.key));
        if (drill.reconciled === undefined) assert.deepEqual(found, []);
        else assert.ok(found.length === 1 && found[0]?.startsWith(drill.reconciled), `found in place: ${found.join(", ")}`);
      } finally {
        await closeSim(sim);
      }
    });
  }
});

/** True once the stand-in Tirion has opened a work session and not yet finished it. */
function tirionIsWorking(sim: SimWorld): boolean {
  const dir = join(sim.dir, "tirion-sessions");
  if (!existsSync(dir)) return false;
  return readdirSync(dir).some((file) => readJson<{ progress: string }>(join(dir, file), { progress: "done" }).progress !== "done");
}

/** Waits for Tirion to be in the middle of a job, then calls `act` with the crew's process id. */
async function whileTirionWorks(sim: SimWorld, act: (crewPid: number) => void): Promise<void> {
  const crewPid = await waitFor(() => {
    const last = readLedger(sim.runDir).at(-1);
    const busy = last?.kind === "effect.intent" && String(last.data.key).startsWith("tirion:") && tirionIsWorking(sim);
    return busy ? readSupervisor(workDirFor(sim.config, sim.runDir))?.crewPid : undefined;
  });
  act(crewPid);
}

const SLOW: Scenario = { slowMs: 2500 };

describe("pulling the plug from outside", () => {
  test("kill -9 while Tirion is mid-job: the same Tirion session is resumed, not started over", async () => {
    const sim = await simWorld({ scenario: SLOW, config: TWO_JOBS });
    try {
      const running = superviseSim(sim);
      await whileTirionWorks(sim, (crewPid) => process.kill(crewPid, "SIGKILL"));
      const shift = readShift(sim, await running);
      await assertFinishedOnce(shift, 2);
      assert.equal(ofKind(shift.receipts, "crash.detected").length, 1);
      assert.deepEqual(tirionLaunches(sim).sort((a, b) => a - b), [1, 2], "one session was launched a second time, with the same id");
      const resumed = ofKind(shift.receipts, "tirion.ran").filter((receipt) => (receipt.data.outcome as { resumed: boolean }).resumed);
      assert.equal(resumed.length, 1);
      assert.match(shift.facts.interruptions[0]?.pickedUpAt ?? "", /step mechanic/);
    } finally {
      await closeSim(sim);
    }
  });

  test("three power cuts in one shift are all survived", async () => {
    const sim = await simWorld({ scenario: SLOW, config: TWO_JOBS });
    try {
      const running = superviseSim(sim, { maxRestarts: 5 });
      let lastCrew = 0;
      for (let cut = 0; cut < 3; cut += 1) {
        // Wait for a crew we have not killed yet to be on shift with a Tirion job unfinished, then cut
        // the power at once: the work cannot be over, so every cut hits a crew that is busy.
        lastCrew = await waitFor(() => {
          const crewPid = readSupervisor(workDirFor(sim.config, sim.runDir))?.crewPid;
          if (crewPid === undefined || crewPid === lastCrew || !tirionIsWorking(sim)) return undefined;
          const onShift = readLedger(sim.runDir).some((receipt) => (receipt.kind === "shift.opened" || receipt.kind === "shift.resumed") && receipt.data.pid === crewPid);
          return onShift ? crewPid : undefined;
        });
        process.kill(lastCrew, "SIGKILL");
      }
      const shift = readShift(sim, await running);
      await assertFinishedOnce(shift, 2);
      assert.equal(ofKind(shift.receipts, "crash.detected").length, 3);
      assert.equal(shift.facts.interruptions.length, 3);
    } finally {
      await closeSim(sim);
    }
  });

  test("a lock that a killed crew left on Omega's files does not keep the next crew out", async () => {
    const sim = await simWorld({ config: TWO_JOBS });
    try {
      // What a kill leaves behind when it lands between Omega making a store's lock directory and
      // writing who holds it. Omega treats such a lock as held until it is 30 seconds old.
      const workDir = workDirFor(sim.config, sim.runDir);
      for (const left of [join(workDir, "tirion-sessions.json.lock"), join(workDir, "omega-checkpoints.json.lock"), join(sim.runDir, "omega-trace.json.lock")]) {
        mkdirSync(left, { recursive: true });
      }
      const shift = readShift(sim, await superviseSim(sim));
      await assertFinishedOnce(shift, 2);
      assert.deepEqual(ofKind(shift.receipts, "effect.failed").map((receipt) => receipt.data.error), [], "no Tirion run was lost to the lock");
      assert.deepEqual(readdirSync(workDir).filter((name) => name.endsWith(".lock") && name !== "crew.lock"), []);
    } finally {
      await closeSim(sim);
    }
  });

  test("a polite stop is recorded as a pause, and the next start carries on from there", async () => {
    const sim = await simWorld({ scenario: SLOW, config: TWO_JOBS });
    try {
      const running = superviseSim(sim);
      await whileTirionWorks(sim, (crewPid) => process.kill(crewPid, "SIGTERM"));
      assert.equal(await running, EXIT_PAUSED);
      const paused = readLedger(sim.runDir);
      assert.equal(paused.at(-1)?.kind, "shift.paused");
      assert.equal(ofKind(paused, "crash.detected").length, 0);
      assert.equal(readSupervisor(workDirFor(sim.config, sim.runDir)), undefined, "no supervisor is left behind");

      const shift = readShift(sim, await superviseSim(sim));
      await assertFinishedOnce(shift, 2);
      assert.deepEqual(shift.facts.interruptions.map((stop) => stop.cause), ["stopped"]);
    } finally {
      await closeSim(sim);
    }
  });
});

describe("a repository that lives under the home directory", () => {
  /** Two SonarQube findings and the flaky test: the job whose proof is a command the crew reads back from the ledger. */
  const WITH_FLAKY = { chores: { deps: false, triage: false }, law: { allowRules: ["sim:S106"] } };

  /** Every piece of text a receipt keeps outside a list. Lists are what the crew acts on, kept as they were given. */
  function keptText(value: unknown, inList = false): string[] {
    if (typeof value === "string") return inList ? [] : [value];
    if (Array.isArray(value)) return value.flatMap((item) => keptText(item, true));
    if (typeof value !== "object" || value === null) return [];
    return Object.values(value).flatMap((inner) => keptText(inner));
  }

  test("is worked, killed, resumed and finished like any other, and its record writes the home directory as ~", async () => {
    // The tests' worlds live in the temporary directory, where no path is under the home directory.
    // A team's repository usually is. Here the crew is told that the world's parent is its home.
    const home = mkdtempSync(join(tmpdir(), "alibi-home-"));
    const sim = await simWorld({ under: join(home, "code"), config: WITH_FLAKY });
    try {
      const shift = readShift(sim, await superviseSim(sim, { env: { HOME: home, ALIBI_CHAOS: "effect:pr:open" } }));
      assert.equal(shift.code, EXIT_DONE, readText(join(sim.runDir, "shift.log")).split("\n").slice(-12).join("\n"));
      const checks = audit(shift.receipts);
      assert.ok(auditPassed(checks), JSON.stringify(checks.filter((check) => !check.ok)));
      assert.deepEqual(shift.facts.interruptions.map((stop) => stop.cause), ["killed"]);
      const prs = pullRequests(sim);
      assert.deepEqual(prs.map((pr) => pr.state), ["MERGED", "MERGED", "MERGED"], "one pull request per job, each merged once");
      assert.equal(shift.facts.totals.merged, 3);
      assert.match(shift.caseOf("Flaky test").title, /Flaky test/);
      assert.equal(shift.caseOf("Flaky test").outcome, "merged");

      const places = [home, realpathSync(home)];
      const text = shift.receipts.flatMap((receipt) => keptText(receipt.data));
      assert.deepEqual(text.filter((item) => places.some((place) => item.includes(place))), [], "no receipt says where the home directory is");
      assert.ok(text.some((item) => item.includes("~/code/")), "a path under it is written from ~");
      for (const file of ["shift.log", "report.md", "comic.svg", "voice.txt"]) {
        const written = readText(join(sim.runDir, file));
        assert.ok(written.length > 0 && !places.some((place) => written.includes(place)), `${file} does not say where the home directory is`);
      }
    } finally {
      await closeSim(sim);
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the supervisor", () => {
  test("gives up, and says so in the ledger, when the crew keeps dying", async () => {
    const sim = await simWorld({ config: TWO_JOBS });
    try {
      const code = await superviseSim(sim, { maxRestarts: 2, command: [process.execPath, "-e", "process.kill(process.pid, 'SIGKILL')"] });
      assert.equal(code, 1);
      const crashes = ofKind(readLedger(sim.runDir), "crash.detected");
      assert.equal(crashes.length, 3);
      assert.equal(crashes.at(-1)?.data.gaveUp, true);
      assert.match(String(crashes.at(-1)?.data.msg), /giving up after 2 restarts/);
    } finally {
      await closeSim(sim);
    }
  });

  test("does not restart a crew that says it cannot start", async () => {
    const sim = await simWorld({ config: TWO_JOBS });
    try {
      const code = await superviseSim(sim, { command: [process.execPath, "-e", `process.exit(${EXIT_CANNOT_START})`] });
      assert.equal(code, EXIT_CANNOT_START);
      assert.equal(readLedger(sim.runDir).length, 0);
    } finally {
      await closeSim(sim);
    }
  });

  test("a second crew cannot work a shift that already has one", async () => {
    const sim = await simWorld({ scenario: SLOW, config: TWO_JOBS });
    try {
      const running = superviseSim(sim);
      await whileTirionWorks(sim, () => undefined);
      assert.equal(await superviseSim(sim), EXIT_CANNOT_START);
      const shift = readShift(sim, await running);
      await assertFinishedOnce(shift, 2);
      assert.equal(shift.facts.interruptions.length, 0);
    } finally {
      await closeSim(sim);
    }
  });
});
