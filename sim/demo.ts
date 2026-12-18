/**
 * SIMULATION ONLY: `alibi demo` runs a complete shift against the simulated world, start to
 * morning report, in about a minute and with no accounts or network. With `--plug` it also pulls
 * the plug twice: once by having the crew die at the worst possible moment (a pull request is
 * open but not yet recorded), and once with a real `kill -9` while Tirion is working.
 *
 * It exists to show how the crew behaves. Its output is stamped SIMULATION and is not a run log.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { audit, auditPassed } from "../src/ledger/audit.ts";
import { readLedger } from "../src/ledger/ledger.ts";
import { workDirFor } from "../src/shift/layout.ts";
import { readSupervisor, supervise } from "../src/shift/supervisor.ts";
import { buildSim, type Scenario, type SimWorld } from "./world.ts";

export interface DemoOptions {
  readonly plug: boolean;
  readonly say: (line: string) => void;
  /** The `alibi` entry script, used to start the crew as its own process. */
  readonly entry: string;
}

const SCENARIO: Scenario = {
  slowMs: 900,
  rules: {
    // One fix leaves a debug line behind: the quality gate catches it and the second attempt is clean.
    "sim:S106@src/format.js": "bad-first",
    // One "fix" breaks the tests, twice: the crew parks it with the evidence.
    "sim:S1128@src/store.js": "break-tests",
    // One change is far larger than the law allows.
    "sim:S1135@src/store.js": "too-big"
  }
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until Tirion is working on a job that started after the first interruption, then kills the crew. */
async function pullThePlug(sim: SimWorld, say: (line: string) => void, done: () => boolean): Promise<void> {
  while (!done()) {
    await sleep(100);
    const receipts = readLedger(sim.runDir);
    const resumedAt = receipts.findIndex((receipt) => receipt.kind === "shift.resumed");
    if (resumedAt === -1) continue;
    const merged = receipts.slice(resumedAt).filter((receipt) => receipt.kind === "job.closed" && receipt.data.outcome === "merged").length;
    const last = receipts.at(-1);
    const busy = last?.kind === "effect.intent" && String(last.data.key).startsWith("tirion:");
    if (merged < 2 || !busy) continue;
    const supervisor = readSupervisor(workDirFor(sim.config, sim.runDir));
    if (supervisor === undefined) continue;
    await sleep(300);
    say("");
    say(`>>> PULLING THE PLUG: kill -9 ${supervisor.crewPid} (the crew), while Tirion is mid-job`);
    say("");
    process.kill(supervisor.crewPid, "SIGKILL");
    return;
  }
}

export async function runDemo(options: DemoOptions): Promise<number> {
  const { say } = options;
  const dir = mkdtempSync(join(tmpdir(), "alibi-demo-"));
  say("SIMULATION: Tirion, GitHub and SonarQube are stand-ins on this machine. This is not a real run.");
  say(`World: ${dir}`);
  say("");
  const sim = await buildSim({ dir, scenario: SCENARIO, analysisDelayMs: 400 });
  let finished = false;
  try {
    const env = { ...process.env, ...(options.plug ? { ALIBI_CHAOS: "effect:pr:open" } : {}) };
    const command = [process.execPath, options.entry, "crew", "--run", sim.runDir, "--config", sim.configPath];
    const plug = options.plug ? pullThePlug(sim, say, () => finished) : Promise.resolve();
    const code = await supervise({ runDir: sim.runDir, workDir: workDirFor(sim.config, sim.runDir), command, maxRestarts: 5, env, backoffMs: () => 1200, onLine: say });
    finished = true;
    await plug;
    const checks = audit(readLedger(sim.runDir));
    say("");
    for (const check of checks) say(`  ${check.ok ? "PASS" : "FAIL"}  ${check.name}: ${check.detail}`);
    say("");
    say(`Morning report (SIMULATION): ${join(sim.runDir, "report.html")}`);
    say(`Shift log:                   ${join(sim.runDir, "shift.log")}`);
    return code === 0 && auditPassed(checks) ? 0 : 1;
  } finally {
    finished = true;
    await sim.close();
  }
}
