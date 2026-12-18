/**
 * The `alibi` command line, typed the way a person would type it, against the simulated world.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { main } from "../../src/cli.ts";
import { readLedger } from "../../src/ledger/ledger.ts";
import { REPORT_FILES } from "../../src/report/publish.ts";
import { EXIT_CANNOT_START, EXIT_DONE, EXIT_PAUSED } from "../../src/shift/exit.ts";
import { runDirs, workDirFor } from "../../src/shift/layout.ts";
import { readSupervisor } from "../../src/shift/supervisor.ts";
import { readJson, writeJson } from "../../src/util/fsx.ts";
import type { SimWorld } from "../../sim/world.ts";
import { closeSim, pullRequests, simWorld } from "../helpers/sim.ts";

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

interface Typed { readonly code: number; readonly text: string }

/** Runs one `alibi` command in this process and collects what it prints. */
async function alibi(sim: SimWorld, ...argv: string[]): Promise<Typed> {
  const lines: string[] = [];
  const code = await main([...argv, "--config", sim.configPath], (line) => lines.push(line));
  return { code, text: lines.join("\n") };
}

const latestRun = (sim: SimWorld): string | undefined => runDirs(sim.config.shift.runsDir).at(-1);

/** Resolves with the run directory once the stand-in Tirion is in the middle of a job. */
function tirionAtWork(sim: SimWorld): Promise<string> {
  const sessions = join(sim.dir, "tirion-sessions");
  return waitFor(() => {
    const run = latestRun(sim);
    if (run === undefined || !existsSync(sessions)) return undefined;
    const busy = readdirSync(sessions).some((file) => readJson<{ progress: string }>(join(sessions, file), { progress: "done" }).progress !== "done");
    return busy && readSupervisor(workDirFor(sim.config, run)) !== undefined ? run : undefined;
  });
}

describe("alibi, on a shift that ran to the end", () => {
  let sim: SimWorld;
  let started: Typed;
  let run: string;

  before(async () => {
    sim = await simWorld({ config: TWO_JOBS });
    started = await alibi(sim, "start", "--quiet");
    run = latestRun(sim) ?? "";
  });
  after(() => closeSim(sim));

  test("start works the shift and says where the morning report is", () => {
    assert.equal(started.code, EXIT_DONE);
    assert.match(started.text, /Starting shift \d{4}-\d{2}-\d{2}-\d{4}\./);
    assert.match(started.text, /Morning report: .*report\.html/);
    for (const file of REPORT_FILES) assert.ok(existsSync(join(run, file)), `${file} exists`);
    assert.equal(pullRequests(sim).filter((pr) => pr.state === "MERGED").length, 2);
  });

  test("status says the shift is closed and counts what happened", async () => {
    const status = await alibi(sim, "status");
    assert.equal(status.code, 0);
    assert.match(status.text, new RegExp(`Shift ${basename(run)} on sim/paperboy: closed`));
    assert.match(status.text, /2 merged, 0 waiting for you, 0 parked, \d+ left for a person, 0 in flight, 0 not reached/);
    assert.match(status.text, /0 interruption\(s\) survived; receipts check out/);
  });

  test("verify passes all five checks and exits 0", async () => {
    const verify = await alibi(sim, "verify");
    assert.equal(verify.code, 0);
    assert.equal(verify.text.split("\n").filter((line) => /^ {2}PASS /.test(line)).length, 5);
    assert.match(verify.text, /VERIFIED: the ledger backs the report/);
  });

  test("verify says the ledger is whole and gives its seal, and the seal the report quotes checks out", async () => {
    const seal = readLedger(run).at(-1)?.hash.slice(0, 16) ?? "?";
    const verify = await alibi(sim, "verify", basename(run));
    assert.match(verify.text, /ends with the morning report's receipt/);
    assert.ok(verify.text.includes(`Seal: ${seal}`), verify.text);
    assert.ok(readFileSync(join(run, "report.md"), "utf8").includes(`alibi verify ${basename(run)} --seal ${seal}`), "the report gives the command with its seal");
    const sealed = await alibi(sim, "verify", basename(run), "--seal", seal);
    assert.equal(sealed.code, 0);
    assert.match(sealed.text, /PASS {2}seal: .*it is the last receipt/);
    const wrong = await alibi(sim, "verify", basename(run), "--seal", "0123456789abcdef");
    assert.equal(wrong.code, 1);
    assert.match(wrong.text, /FAIL {2}seal: no receipt carries 0123456789abcdef/);
    assert.match(wrong.text, /NOT VERIFIED/);
  });

  test("verify tells a ledger that was cut short or damaged from a whole one", async () => {
    const seal = readLedger(run).at(-1)?.hash.slice(0, 16) ?? "?";
    const lines = readFileSync(join(run, "ledger.jsonl"), "utf8").split("\n");
    const copy = `${run}-copy`;
    try {
      mkdirSync(copy);
      // Without its last receipt the ledger still links up, but it no longer ends with the report.
      writeFileSync(join(copy, "ledger.jsonl"), `${lines.slice(0, -2).join("\n")}\n`);
      const cut = await alibi(sim, "verify", basename(copy));
      assert.equal(cut.code, 0);
      assert.match(cut.text, /does not end with the morning report's receipt/);
      assert.match(cut.text, /VERIFIED SO FAR/);
      assert.equal((await alibi(sim, "verify", basename(copy), "--seal", seal)).code, 1, "the seal the report quotes is no longer in the ledger");
      const garbled = [...lines];
      garbled[4] = "{ this line was damaged";
      writeFileSync(join(copy, "ledger.jsonl"), garbled.join("\n"));
      const damaged = await alibi(sim, "verify", basename(copy));
      assert.equal(damaged.code, 1);
      assert.match(damaged.text, /FAIL {2}receipt chain: line 5 of the ledger is not JSON/);
      assert.match(damaged.text, /NOT VERIFIED/);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  test("a shift can be named, and a name that does not exist is said to be unknown", async () => {
    assert.equal((await alibi(sim, "verify", basename(run))).code, 0);
    const missing = await alibi(sim, "verify", "2001-01-01-0000");
    assert.equal(missing.code, 1);
    assert.match(missing.text, /No shift called 2001-01-01-0000/);
  });

  test("report writes the same morning report again from the ledger", async () => {
    const before = REPORT_FILES.map((file) => readFileSync(join(run, file), "utf8"));
    const report = await alibi(sim, "report");
    assert.equal(report.code, 0);
    assert.match(report.text, /merged, merged/);
    assert.deepEqual(REPORT_FILES.map((file) => readFileSync(join(run, file), "utf8")), before);
  });

  test("start has nothing to carry on with, so it opens a new shift", async () => {
    const again = await alibi(sim, "start", "--quiet");
    assert.equal(again.code, EXIT_DONE);
    assert.match(again.text, /Starting shift/);
    assert.equal(runDirs(sim.config.shift.runsDir).length, 2, "the finished shift is left as it is");
    assert.equal(pullRequests(sim).length, 2, "the second shift finds nothing left to do");
  });

  test("plug and stop say so when no crew is running", async () => {
    for (const command of ["plug", "stop"]) {
      const result = await alibi(sim, command);
      assert.equal(result.code, 1);
      assert.match(result.text, /No crew is running/);
    }
  });

  test("verify fails, loudly, once a single receipt has been edited", async () => {
    const path = join(run, "ledger.jsonl");
    const lines = readFileSync(path, "utf8").split("\n");
    const at = lines.findIndex((line) => line.includes('"kind":"job.closed"'));
    lines[at] = (lines[at] ?? "").replace('"outcome":"merged"', '"outcome":"parked"');
    writeFileSync(path, lines.join("\n"));
    const verify = await alibi(sim, "verify", basename(run));
    assert.equal(verify.code, 1);
    assert.match(verify.text, /FAIL {2}receipt chain/);
    assert.match(verify.text, /NOT VERIFIED/);
    const status = await alibi(sim, "status", basename(run));
    assert.match(status.text, /receipts DO NOT check out/);
  });
});

describe("alibi, before a shift can start", () => {
  test("with no command it prints the usage", async () => {
    const lines: string[] = [];
    assert.equal(await main([], (line) => lines.push(line)), 0);
    assert.match(lines.join("\n"), /Usage: alibi <command>/);
  });

  test("an unknown command prints the usage and fails", async () => {
    const lines: string[] = [];
    assert.equal(await main(["dance"], (line) => lines.push(line)), EXIT_CANNOT_START);
    assert.match(lines.join("\n"), /Usage: alibi <command>/);
  });

  test("start lists what is missing from the config instead of starting", async () => {
    const sim = await simWorld({ config: TWO_JOBS });
    try {
      writeJson(sim.configPath, { ...readJson<Record<string, unknown>>(sim.configPath, {}), target: { repo: "not a repository" } });
      const result = await alibi(sim, "start", "--quiet");
      assert.equal(result.code, EXIT_CANNOT_START);
      assert.match(result.text, /target\.repo must be owner\/name/);
      assert.equal(latestRun(sim), undefined, "no shift was opened");
    } finally {
      await closeSim(sim);
    }
  });

  test("status says so when there is no shift yet", async () => {
    const sim = await simWorld({ config: TWO_JOBS });
    try {
      const status = await alibi(sim, "status");
      assert.equal(status.code, 1);
      assert.match(status.text, /No shift found/);
    } finally {
      await closeSim(sim);
    }
  });

  test("doctor prints one verdict per check and fails only when a check fails", async () => {
    const sim = await simWorld({ config: TWO_JOBS });
    try {
      const doctor = await alibi(sim, "doctor");
      const verdicts = doctor.text.split("\n").filter((line) => /^ {2}(OK|WARN|FAIL) /.test(line));
      assert.ok(verdicts.length >= 6, doctor.text);
      assert.equal(doctor.code, verdicts.some((line) => line.includes("FAIL")) ? 1 : 0);
    } finally {
      await closeSim(sim);
    }
  });
});

describe("alibi, while a shift is running", () => {
  test("plug kills the crew, the shift still finishes, and status shows the interruption", async () => {
    const sim = await simWorld({ scenario: { slowMs: 2500 }, config: TWO_JOBS });
    try {
      const running = alibi(sim, "start", "--quiet");
      const run = await tirionAtWork(sim);
      const during = await alibi(sim, "status");
      assert.match(during.text, /open, crew running \(pid \d+\)/);
      assert.match(during.text, /in flight: /);
      const plug = await alibi(sim, "plug");
      assert.equal(plug.code, 0);
      assert.match(plug.text, /Plug pulled: sent SIGKILL to the crew/);
      assert.equal((await running).code, EXIT_DONE);
      assert.equal(readLedger(run).filter((receipt) => receipt.kind === "crash.detected").length, 1);
      assert.match((await alibi(sim, "status")).text, /1 interruption\(s\) survived; receipts check out/);
      assert.equal(pullRequests(sim).filter((pr) => pr.state === "MERGED").length, 2);
    } finally {
      await closeSim(sim);
    }
  });

  test("stop pauses the shift, and the next start carries on with the same one", async () => {
    const sim = await simWorld({ scenario: { slowMs: 2500 }, config: TWO_JOBS });
    try {
      const running = alibi(sim, "start", "--quiet");
      const run = await tirionAtWork(sim);
      const stop = await alibi(sim, "stop");
      assert.equal(stop.code, 0);
      const paused = await running;
      assert.equal(paused.code, EXIT_PAUSED);
      assert.match(paused.text, /Stopped\. Run `alibi start` to carry on/);
      assert.match((await alibi(sim, "status")).text, /open, no crew running/);

      const resumed = await alibi(sim, "start", "--quiet");
      assert.equal(resumed.code, EXIT_DONE);
      assert.match(resumed.text, new RegExp(`Carrying on with shift ${basename(run)}`));
      assert.equal(runDirs(sim.config.shift.runsDir).length, 1, "no second shift was opened");
      assert.equal(pullRequests(sim).filter((pr) => pr.state === "MERGED").length, 2);
    } finally {
      await closeSim(sim);
    }
  });

  test("plug --all takes the supervisor down too; start then carries on from the ledger", async () => {
    const sim = await simWorld({ scenario: { slowMs: 2500 }, config: TWO_JOBS });
    try {
      const child = spawn(process.execPath, [ENTRY, "start", "--quiet", "--config", sim.configPath], { stdio: "ignore", env: { ...process.env, DO_NOT_TRACK: "1" } });
      const gone = new Promise<NodeJS.Signals | null>((resolve) => child.on("exit", (_code, signal) => resolve(signal)));
      const run = await tirionAtWork(sim);
      const plug = await alibi(sim, "plug", "--all");
      assert.equal(plug.code, 0);
      assert.equal(await gone, "SIGKILL");
      assert.equal(readLedger(run).some((receipt) => receipt.kind === "shift.closed"), false);

      const resumed = await alibi(sim, "start", "--quiet");
      assert.equal(resumed.code, EXIT_DONE);
      assert.match(resumed.text, new RegExp(`Carrying on with shift ${basename(run)}`));
      assert.match((await alibi(sim, "verify")).text, /VERIFIED: the ledger backs the report/);
      assert.equal(pullRequests(sim).length, 2);
      assert.ok(pullRequests(sim).every((pr) => pr.state === "MERGED"));
    } finally {
      await closeSim(sim);
    }
  });
});
