/**
 * The Tirion adapter: the command line it builds, the result file it reads, and whole runs under a
 * real Omega supervisor. The stand-in Tirion of the simulated world does the work where it can; a
 * scripted worker plays the Tirions the stand-in cannot play: ones that crash, hang or say nothing.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { CommandSubagentRunner, FileSubagentSessionStore, SubagentSupervisor, type SubagentRunInput, type SubagentRunResult, type SubagentSupervisorOptions } from "@future-agi/omega-core";
import type { Scenario, SimWorld } from "../../sim/world.ts";
import { DEFAULTS, type TirionConfig } from "../../src/config.ts";
import type { TirionOutcome } from "../../src/types.ts";
import { readTirionResult, Tirion, tirionArgs, workerEnv, type TirionTask } from "../../src/world/tirion.ts";
import { scratch } from "../helpers/fixtures.ts";
import { closeSim, simWorld } from "../helpers/world.ts";

const CONFIG: TirionConfig = { ...DEFAULTS.tirion, timeoutSec: 30, extraArgs: [] };

/** The essential words of the adapter's own explanation when a run leaves no result behind. */
const NO_RESULT = /no result/i;

const disposals: Array<() => void | Promise<void>> = [];
after(async () => {
  for (const dispose of disposals.reverse()) await dispose();
});

/** A new scratch directory, removed when the file is done. */
function scratchDir(): string {
  const { dir, dispose } = scratch();
  disposals.push(dispose);
  return dir;
}

/** A task whose files all live under `dir`: the worktree, the result files and the lock. */
function taskIn(dir: string, name: string, brief: string): TirionTask {
  for (const part of ["worktree", "out"]) mkdirSync(join(dir, part), { recursive: true });
  return {
    brief,
    cwd: join(dir, "worktree"),
    sessionId: `alibi-test-${name}`,
    resultFile: join(dir, "out", `${name}.result.json`),
    lastMessageFile: join(dir, "out", `${name}.last.txt`),
    job: `job-${name}`,
    lockFile: join(dir, "locks", `${name}.lock`)
  };
}

/** The value that follows `flag` on a command line. */
function valueOf(args: readonly string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
}

/** True while a process with this id exists. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Looks every few milliseconds until `ready` returns something; fails the test when that takes too long. */
async function eventually<T>(what: string, ready: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = ready();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("the command line for one headless run", () => {
  const task = taskIn(scratchDir(), "args", "Fix the finding.\nIt is on line 8; do not touch `--access` or anything else.");
  const args = tirionArgs({ ...CONFIG, access: "workspace-write", timeoutSec: 900 }, task);

  test("has Tirion read the brief from standard input, and keeps the brief itself off the command line", () => {
    assert.equal(valueOf(args, "--prompt"), "-");
    for (const arg of args) assert.equal(arg.includes("Fix the finding"), false, arg);
  });

  test("points Tirion at the job's worktree, session and result files, and asks for a result in JSON", () => {
    assert.equal(valueOf(args, "--cd"), task.cwd);
    assert.equal(valueOf(args, "--session-id"), task.sessionId);
    assert.equal(valueOf(args, "--result-file"), task.resultFile);
    assert.equal(valueOf(args, "--output-last-message"), task.lastMessageFile);
    assert.equal(valueOf(args, "--format"), "result-json");
  });

  test("always resumes the session when it exists, so a restarted crew can run the very same command", () => {
    assert.ok(args.includes("--resume-existing"));
    assert.deepEqual(tirionArgs({ ...CONFIG, access: "workspace-write", timeoutSec: 900 }, task), args);
  });

  test("carries the configured access mode and time limit", () => {
    assert.equal(valueOf(args, "--access"), "workspace-write");
    assert.equal(valueOf(args, "--timeout"), "900");
  });

  test("lets nothing wait for a person: permission prompts are allowed and recorded, and memory is not saved", () => {
    assert.equal(valueOf(args, "--prompt-permission-mode"), "allow-and-record");
    assert.ok(args.includes("--no-memory-auto-save"));
  });

  test("ends with the config's extra arguments, in their order", () => {
    const extra = ["--model", "some-model", "--verbose"];
    assert.deepEqual(tirionArgs({ ...CONFIG, extraArgs: extra }, task).slice(-extra.length), extra);
    assert.deepEqual(tirionArgs({ ...CONFIG, extraArgs: extra }, task).slice(0, -extra.length), tirionArgs(CONFIG, task));
  });
});

describe("the worker's environment", () => {
  const crewEnv = { HOME: "/home/crew", PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", GH_TOKEN: "gh-secret", SONAR_TOKEN: "sonar-secret", ANTHROPIC_API_KEY: "model-secret" };

  test("holds the variables the config names, with the crew's values, and no others", () => {
    assert.deepEqual(workerEnv({ ...CONFIG, passEnv: ["HOME", "PATH"] }, crewEnv), { HOME: "/home/crew", PATH: "/usr/bin:/bin" });
  });

  test("leaves out a named variable the crew does not have", () => {
    assert.deepEqual(workerEnv({ ...CONFIG, passEnv: ["LANG", "TIRION_HOME"] }, crewEnv), { LANG: "en_US.UTF-8" });
  });

  test("is empty when the config names nothing", () => {
    assert.deepEqual(workerEnv({ ...CONFIG, passEnv: [] }, crewEnv), {});
  });

  test("is taken from the crew's own process unless another source is given", () => {
    process.env.ALIBI_TEST_PASSED_ON = "from the crew";
    try {
      assert.deepEqual(workerEnv({ ...CONFIG, passEnv: ["ALIBI_TEST_PASSED_ON"] }), { ALIBI_TEST_PASSED_ON: "from the crew" });
    } finally {
      delete process.env.ALIBI_TEST_PASSED_ON;
    }
  });
});

describe("reading the result file of a finished run", () => {
  const dir = scratchDir();
  let reads = 0;

  /** Reads back a result file with this content (none when undefined), next to a last-message file. */
  function read(content: string | undefined, lastMessage?: string): TirionOutcome | undefined {
    reads += 1;
    const task = taskIn(dir, `read-${reads}`, "any brief");
    if (content !== undefined) writeFileSync(task.resultFile, content);
    if (lastMessage !== undefined) writeFileSync(task.lastMessageFile, lastMessage);
    return readTirionResult(task);
  }

  const result = (fields: Record<string, unknown>): string => JSON.stringify(fields);

  test("a successful run reads as ok, with Tirion's session, its step count and the first line of what it said", () => {
    const outcome = read(result({ exit_code: 0, exit_classification: "success", session_id: "sess_abc123", final_text: "Replaced == with === on line 8.\nThe tests still pass.", model_steps: 5 }));
    assert.deepEqual(outcome, { ok: true, status: "success", exitCode: 0, sessionId: "sess_abc123", summary: "Replaced == with === on line 8.", durationMs: 0, modelSteps: 5, resumed: false });
  });

  test("how long the run took and whether it was a resume are the caller's to tell", () => {
    const task = taskIn(dir, "told", "any brief");
    writeFileSync(task.resultFile, result({ exit_code: 0, exit_classification: "success" }));
    const outcome = readTirionResult(task, 4321, true);
    assert.equal(outcome?.durationMs, 4321);
    assert.equal(outcome?.resumed, true);
  });

  test("a failed run reads as not ok, with its exit code, its classification and Tirion's error", () => {
    const outcome = read(result({ exit_code: 1, exit_classification: "failure", session_id: "sess_abc123", final_text: "", error: "The model provider returned an error." }));
    assert.deepEqual(outcome, { ok: false, status: "failure", exitCode: 1, sessionId: "sess_abc123", summary: "", durationMs: 0, modelSteps: 0, resumed: false, error: "The model provider returned an error." });
  });

  test("a run is only ok when Tirion both exits with 0 and calls it a success", () => {
    assert.equal(read(result({ exit_code: 0, exit_classification: "max_steps" }))?.ok, false);
    assert.equal(read(result({ exit_code: 0 }))?.ok, false);
    assert.equal(read(result({ exit_code: 3, exit_classification: "success" }))?.ok, false);
    assert.equal(read(result({ exit_code: 0, exit_classification: "success" }))?.ok, true);
  });

  test("the status is Tirion's classification, or else the status of its outcome", () => {
    assert.equal(read(result({ exit_code: 2, exit_classification: "timeout", outcome: { status: "failed" } }))?.status, "timeout");
    assert.equal(read(result({ exit_code: 2, outcome: { status: "failed" } }))?.status, "failed");
  });

  test("what Tirion left out is filled in: the task's session id, no model steps, an empty summary", () => {
    const outcome = read(result({ exit_code: 0, exit_classification: "success" }));
    assert.equal(outcome?.sessionId, `alibi-test-read-${reads}`);
    assert.equal(outcome?.modelSteps, 0);
    assert.equal(outcome?.summary, "");
    assert.equal("error" in (outcome ?? {}), false);
  });

  test("the summary comes from the last-message file when the result carries no final text", () => {
    assert.equal(read(result({ exit_code: 0, exit_classification: "success" }), "Removed the unused import.\nNothing else changed.")?.summary, "Removed the unused import.");
    assert.equal(read(result({ exit_code: 0, exit_classification: "success", final_text: "From the result." }), "From the last message.")?.summary, "From the result.");
  });

  test("the summary is the first line that says something, cut to 240 characters", () => {
    assert.equal(read(result({ exit_code: 0, exit_classification: "success", final_text: "\n   \n\nFixed it.\nAnd more." }))?.summary, "Fixed it.");
    const long = "word ".repeat(100);
    assert.equal(read(result({ exit_code: 0, exit_classification: "success", final_text: long }))?.summary, long.slice(0, 240));
  });

  test("what Tirion said is kept without the worktree's place on this machine: files are named from the worktree", () => {
    const task = taskIn(dir, "discreet", "any brief");
    writeFileSync(task.resultFile, result({ exit_code: 0, exit_classification: "success", final_text: `Edited ${task.cwd}/src/digest.js and ${realpathSync(task.cwd)}/test/digest.test.js.` }));
    assert.equal(readTirionResult(task)?.summary, "Edited ./src/digest.js and ./test/digest.test.js.");
  });

  test("so is the error of a run that failed", () => {
    const task = taskIn(dir, "discreet-error", "any brief");
    writeFileSync(task.resultFile, result({ exit_code: 1, exit_classification: "failure", error: `could not write ${task.cwd}/package-lock.json` }));
    assert.equal(readTirionResult(task)?.error, "could not write ./package-lock.json");
  });

  test("no result file means there is no result", () => {
    assert.equal(read(undefined, "Tirion spoke but never wrote its result."), undefined);
  });

  test("a result file that is empty, cut off or not a result at all means there is no result", () => {
    for (const content of ["", "   \n", '{"exit_code": 0, "exit_classi', "Segmentation fault", "{}", "[]", "42", '"success"', '{"final_text": "done"}']) {
      assert.equal(read(content), undefined, JSON.stringify(content));
    }
  });
});

/** What the scripted worker does once it has read its brief. */
interface Script {
  /** Wait to be released before going on. */
  readonly hold?: boolean;
  /** Never finish. */
  readonly hang?: boolean;
  /** Written to the result file as it stands. */
  readonly result?: string;
  readonly lastMessage?: string;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exit?: number;
}

/** What the scripted worker saw when it started. */
interface Seen {
  readonly argv: string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly brief: string;
  readonly pid: number;
}

/** The scripted worker: notes what it was given in `seen.json`, then follows `script.json`, both next to it. */
const WORKER = `
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const after = (flag) => argv[argv.indexOf(flag) + 1];
let brief = "";
for await (const chunk of process.stdin.setEncoding("utf8")) brief += chunk;
const script = JSON.parse(readFileSync(join(here, "script.json"), "utf8"));
writeFileSync(join(here, "seen.tmp"), JSON.stringify({ argv, cwd: process.cwd(), env: process.env, brief, pid: process.pid }));
renameSync(join(here, "seen.tmp"), join(here, "seen.json"));
while (script.hang === true || (script.hold === true && !existsSync(join(here, "go")))) await new Promise((resolve) => setTimeout(resolve, 20));
if (script.result !== undefined) writeFileSync(after("--result-file"), script.result);
if (script.lastMessage !== undefined) writeFileSync(after("--output-last-message"), script.lastMessage);
process.stdout.write(script.stdout ?? "");
process.stderr.write(script.stderr ?? "");
process.exitCode = script.exit ?? 0;
`;

const SUCCESS = JSON.stringify({ exit_code: 0, exit_classification: "success", session_id: "sess_scripted", final_text: "Did what the brief asked.\nIn one file.", model_steps: 3 });

interface BenchOptions {
  readonly config?: Partial<TirionConfig>;
  readonly supervisor?: SubagentSupervisorOptions;
}

interface Bench {
  readonly dir: string;
  /** The scripted worker, as a program a Tirion can be pointed at. */
  readonly bin: string;
  readonly config: TirionConfig;
  /** Where the bench's supervisors keep their sessions. */
  readonly store: string;
  readonly supervisor: SubagentSupervisor;
  /** A Tirion on the scripted worker, under the bench's supervisor. */
  readonly tirion: Tirion;
  readonly task: TirionTask;
  /** What the worker saw when it started, or undefined while it has not. */
  seen(): Seen | undefined;
  /** Lets a worker go on that was told to hold. */
  release(): void;
}

/** A scratch directory with a scripted worker in it, a task for it and a Tirion to run the task. */
function bench(script: Script = {}, options: BenchOptions = {}): Bench {
  const dir = scratchDir();
  const bin = join(dir, "tirion");
  const store = join(dir, "sessions.json");
  const config = { ...CONFIG, ...options.config };
  writeFileSync(join(dir, "worker.mjs"), WORKER);
  writeFileSync(join(dir, "script.json"), JSON.stringify(script));
  writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${join(dir, "worker.mjs")}' "$@"\n`, { mode: 0o755 });
  const supervisor = new SubagentSupervisor({ store: new FileSubagentSessionStore(store), ...options.supervisor });
  disposals.push(() => supervisor.dispose());
  return {
    dir,
    bin,
    config,
    store,
    supervisor,
    tirion: new Tirion(config, bin, supervisor),
    task: taskIn(dir, "scripted", "Fix the finding on line 8.\nChange nothing else."),
    seen: () => (existsSync(join(dir, "seen.json")) ? (JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as Seen) : undefined),
    release: () => writeFileSync(join(dir, "go"), "")
  };
}

describe("a run, as the worker sees it", () => {
  test("the brief arrives on standard input, in the job's worktree, with the command line the adapter promises", async () => {
    const { tirion, task, config, seen } = bench({ result: SUCCESS });
    await tirion.run(task, false);
    assert.equal(seen()?.brief, task.brief);
    assert.equal(realpathSync(seen()?.cwd ?? ""), realpathSync(task.cwd));
    assert.deepEqual(seen()?.argv, tirionArgs(config, task));
  });

  test("only the environment variables the config names are passed on: what else the crew holds stays with the crew", async () => {
    const { tirion, task, seen } = bench({ result: SUCCESS }, { config: { passEnv: ["PATH", "ALIBI_TEST_PASSED_ON"] } });
    process.env.ALIBI_TEST_PASSED_ON = "for the worker";
    process.env.ALIBI_TEST_TOKEN = "for the crew only";
    try {
      await tirion.run(task, false);
    } finally {
      delete process.env.ALIBI_TEST_PASSED_ON;
      delete process.env.ALIBI_TEST_TOKEN;
    }
    assert.equal(seen()?.env.ALIBI_TEST_PASSED_ON, "for the worker");
    assert.equal(seen()?.env.ALIBI_TEST_TOKEN, undefined);
    assert.equal(JSON.stringify(seen()).includes("for the crew only"), false);
  });
});

describe("a run, as the crew hears of it", () => {
  test("a worker that reports success is a successful run, told in the worker's own words", async () => {
    const { tirion, task } = bench({ result: SUCCESS, lastMessage: "Did what the brief asked." });
    const outcome = await tirion.run(task, false);
    assert.deepEqual({ ...outcome, durationMs: 0 }, { ok: true, status: "success", exitCode: 0, sessionId: "sess_scripted", summary: "Did what the brief asked.", durationMs: 0, modelSteps: 3, resumed: false });
    assert.ok(outcome.durationMs > 0, "the run took some time, and says so");
  });

  test("a run that resumes an earlier session says so", async () => {
    const { tirion, task } = bench({ result: SUCCESS });
    assert.equal((await tirion.run(task, true)).resumed, true);
  });

  test("a worker that reports its own failure is a failed run with the worker's account of it", async () => {
    const timeout = JSON.stringify({ exit_code: 124, exit_classification: "timeout", session_id: "sess_scripted", error: "Timed out after 30 seconds.", model_steps: 9 });
    const { tirion, task } = bench({ result: timeout, exit: 124 });
    const outcome = await tirion.run(task, false);
    assert.deepEqual({ ...outcome, durationMs: 0 }, { ok: false, status: "timeout", exitCode: 124, sessionId: "sess_scripted", summary: "", durationMs: 0, modelSteps: 9, resumed: false, error: "Timed out after 30 seconds." });
  });

  test("a worker that crashes is a failed run with its exit code and its last words", async () => {
    const { tirion, task } = bench({ stdout: "thinking\n", stderr: "warming up\nboom: cannot reach the model\n", exit: 7 });
    const outcome = await tirion.run(task, false);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.exitCode, 7);
    assert.equal(outcome.sessionId, task.sessionId);
    assert.match(outcome.error ?? "", /cannot reach the model/);
  });

  test("a worker that ends without writing a result is a failed run that says so", async () => {
    const { tirion, task } = bench({});
    const outcome = await tirion.run(task, false);
    assert.equal(outcome.ok, false);
    assert.match(outcome.error ?? "", NO_RESULT);
  });

  test("a result the worker left half written counts as no result", async () => {
    const { tirion, task } = bench({ result: SUCCESS.slice(0, 40) });
    const outcome = await tirion.run(task, false);
    assert.equal(outcome.ok, false);
    assert.match(outcome.error ?? "", NO_RESULT);
  });

  test("a result left behind by an earlier run is not taken for this run's", async () => {
    const { tirion, task } = bench({ stderr: "the session could not be reopened\n", exit: 3 });
    writeFileSync(task.resultFile, SUCCESS);
    const outcome = await tirion.run(task, true);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.exitCode, 3);
    assert.match(outcome.error ?? "", /could not be reopened/);
  });

  test("a Tirion that cannot be started is a failed run that names the program, not an exception", async () => {
    const { dir, config, supervisor, task } = bench();
    const outcome = await new Tirion(config, join(dir, "no-such-tirion"), supervisor).run(task, false);
    assert.equal(outcome.ok, false);
    assert.notEqual(outcome.exitCode, 0);
    assert.match(outcome.error ?? "", /no-such-tirion/);
  });
});

/** A runner whose deadline comes after `ms`, whatever was asked for: a real deadline nobody has to wait out. */
class ImpatientRunner extends CommandSubagentRunner {
  private readonly ms: number;

  constructor(ms: number) {
    super();
    this.ms = ms;
  }

  override run(input: SubagentRunInput): Promise<SubagentRunResult> {
    return super.run({ ...input, timeoutMs: this.ms });
  }
}

describe("a run under the supervisor", () => {
  test("is recorded as a session for its job, with a deadline that leaves Tirion its own time limit", async () => {
    const { tirion, task, supervisor, config } = bench({ result: SUCCESS });
    await tirion.run(task, false);
    const sessions = await supervisor.list();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.metadata?.job, task.job);
    assert.equal(sessions[0]?.metadata?.tirionSession, task.sessionId);
    assert.equal(sessions[0]?.metadata?.resumed, false);
    assert.ok((sessions[0]?.budget.maxDurationMs ?? 0) > config.timeoutSec * 1000);
  });

  test("is stopped at the supervisor's deadline and reported as timed out", async () => {
    const { tirion, task, seen } = bench({ hang: true }, { supervisor: { runner: new ImpatientRunner(700) } });
    const outcome = await tirion.run(task, false);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.status, "timed_out");
    assert.notEqual(outcome.exitCode, 0);
    const worker = seen()?.pid ?? 0;
    await eventually("the worker to be gone", () => (alive(worker) ? undefined : true));
  });

  test("is a failed run, with the supervisor's reason, when the supervisor refuses to start another worker", async () => {
    const { tirion, task, dir, seen, release } = bench({ hold: true, result: SUCCESS }, { supervisor: { maxConcurrent: 1 } });
    const first = tirion.run(task, false);
    await eventually("the first worker to start", seen);
    const refused = await tirion.run(taskIn(dir, "one-too-many", "Another job."), false);
    release();
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? "", /concurrency/);
    assert.equal((await first).ok, true);
  });
});

describe("the lock of a running worker", () => {
  test("names a live process while the worker runs, and is gone when the run is over", async () => {
    const { tirion, task, seen, release } = bench({ hold: true, result: SUCCESS });
    const lock = task.lockFile ?? "";
    const run = tirion.run(task, false);
    await eventually("the worker to start", seen);
    const holder = Number(readFileSync(lock, "utf8"));
    assert.ok(alive(holder), `process ${holder} holds the lock`);
    release();
    assert.equal((await run).ok, true);
    assert.equal(existsSync(lock), false);
    await eventually("the lock's holder to be gone", () => (alive(holder) ? undefined : true));
  });

  test("is not needed: a task without one runs all the same", async () => {
    const { tirion, task, dir } = bench({ result: SUCCESS });
    assert.equal((await tirion.run({ ...task, lockFile: undefined }, false)).ok, true);
    assert.equal(existsSync(join(dir, "locks")), false);
  });
});

/** A process of the test's own that stays for `ms` milliseconds. */
function sleeper(ms: number): ChildProcess {
  const child = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${ms})`], { stdio: "ignore" });
  disposals.push(() => {
    child.kill("SIGKILL");
  });
  return child;
}

describe("settling a task after a restart", () => {
  /** A task whose lock file holds `content`. */
  function lockedTask(content: string): { tirion: Tirion; task: TirionTask; lock: string } {
    const { tirion, task } = bench();
    const lock = task.lockFile ?? "";
    mkdirSync(join(lock, ".."), { recursive: true });
    writeFileSync(lock, content);
    return { tirion, task, lock };
  }

  test("waits until the process that holds the lock has stopped, then clears the lock", async () => {
    const holder = sleeper(400);
    const { tirion, task, lock } = lockedTask(`${holder.pid}\n`);
    await tirion.settle(task);
    assert.equal(alive(holder.pid ?? 0), false);
    assert.equal(existsSync(lock), false);
  });

  test("clears a lock whose holder is long gone, without waiting", async () => {
    const gone = sleeper(0);
    await once(gone, "exit");
    const { tirion, task, lock } = lockedTask(`${gone.pid}\n`);
    await tirion.settle(task);
    assert.equal(existsSync(lock), false);
  });

  test("clears a lock that names no process at all", async () => {
    const { tirion, task, lock } = lockedTask("not a process id\n");
    await tirion.settle(task);
    assert.equal(existsSync(lock), false);
  });

  test("has nothing to wait for when there is no lock file, or the task keeps no lock", async () => {
    const { tirion, task } = bench();
    const started = Date.now();
    await tirion.settle(task);
    await tirion.settle({ ...task, lockFile: undefined });
    assert.ok(Date.now() - started < 5000, "it is over at once");
    assert.equal(existsSync(task.lockFile ?? ""), false);
  });

  test("does not wait longer than it is told to for a holder that stays", async () => {
    const holder = sleeper(30_000);
    const { tirion, task } = lockedTask(`${holder.pid}\n`);
    const started = Date.now();
    await tirion.settle(task, 300);
    assert.ok(Date.now() - started >= 250, "it did wait");
    assert.ok(alive(holder.pid ?? 0), "and the holder was left alone");
    holder.kill("SIGKILL");
  });
});

/**
 * A crew in a process of its own: hands one task to Tirion and waits for it. Its arguments are the
 * modules to load, as URLs, and a file with the plan. Tests pull its plug.
 */
const CREW = `
import { readFileSync } from "node:fs";
const [omega, adapter, planFile] = process.argv.slice(2);
const { FileSubagentSessionStore, SubagentSupervisor } = await import(omega);
const { Tirion } = await import(adapter);
const { config, bin, store, task } = JSON.parse(readFileSync(planFile, "utf8"));
await new Tirion(config, bin, new SubagentSupervisor({ store: new FileSubagentSessionStore(store) })).run(task, false);
`;

interface Plan {
  readonly config: TirionConfig;
  readonly bin: string;
  readonly store: string;
  readonly task: TirionTask;
}

/** Starts another crew on `plan`, in `dir`. Killed when the file is done, if a test has not done so. */
function otherCrew(dir: string, plan: Plan): ChildProcess {
  writeFileSync(join(dir, "crew.mjs"), CREW);
  writeFileSync(join(dir, "plan.json"), JSON.stringify(plan));
  const modules = [import.meta.resolve("@future-agi/omega-core"), new URL("../../src/world/tirion.ts", import.meta.url).href];
  const crew = spawn(process.execPath, [join(dir, "crew.mjs"), ...modules, join(dir, "plan.json")], { stdio: "ignore" });
  disposals.push(() => {
    crew.kill("SIGKILL");
  });
  return crew;
}

/** Kills the crew outright, as a power cut or `kill -9` would, and waits until it is gone. */
async function pullThePlug(crew: ChildProcess): Promise<void> {
  crew.kill("SIGKILL");
  await once(crew, "exit");
}

describe("when the crew dies while its worker runs", () => {
  test("the worker is stopped, and settling the task waits until it is", async () => {
    const { dir, bin, config, store, tirion, task, seen } = bench({ hang: true });
    const crew = otherCrew(dir, { config, bin, store, task });
    const worker = (await eventually("the other crew's worker to start", seen)).pid;
    await pullThePlug(crew);
    await tirion.settle(task);
    assert.equal(alive(worker), false, "the worker is gone once the task has settled");
    assert.equal(existsSync(task.lockFile ?? ""), false);
    assert.equal(existsSync(task.resultFile), false);
  });
});

/** A brief the stand-in Tirion understands: which finding to fix, where. */
const briefFor = (rule: string, file: string, line: number): string => ["Chore: sonar-debt", `Rule: ${rule}`, `File: ${file}`, `Line: ${line}`, "Attempt: 1", "", "Resolve this finding with the smallest possible change."].join("\n");

/** A task in a worktree of its own in the simulated world, so one test's change is not another's starting point. */
function simTask(sim: SimWorld, name: string, brief: string): TirionTask {
  const cwd = join(sim.dir, "jobs", name);
  mkdirSync(join(sim.dir, "tirion-out"), { recursive: true });
  execFileSync(sim.gitBin, ["worktree", "add", "--quiet", "-b", `alibi/${name}`, cwd, "origin/main"], { cwd: sim.config.target.path, stdio: "ignore" });
  return {
    brief,
    cwd,
    sessionId: `alibi-test-${name}`,
    resultFile: join(sim.dir, "tirion-out", `${name}.result.json`),
    lastMessageFile: join(sim.dir, "tirion-out", `${name}.last.txt`),
    job: `job-${name}`,
    lockFile: join(sim.dir, "tirion-locks", `${name}.lock`)
  };
}

/** What git says changed in the task's worktree, one line per file. */
const changesIn = (sim: SimWorld, task: TirionTask): string => execFileSync(sim.gitBin, ["status", "--porcelain"], { cwd: task.cwd, encoding: "utf8" }).trim();

/** The stand-in Tirion's own record of a session: how often it was launched and how far it got. */
interface SimSession {
  readonly id: string;
  readonly launches: number;
  readonly progress: string;
}

/** The stand-in's record of the task's session, or undefined when it never opened one. */
function sessionOf(sim: SimWorld, task: TirionTask): SimSession | undefined {
  const file = join(sim.dir, "tirion-sessions", `${task.sessionId}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as SimSession) : undefined;
}

interface SimCrew {
  readonly sim: SimWorld;
  /** Where this crew's supervisor keeps its sessions; a crew that takes over uses the same file. */
  readonly store: string;
  readonly supervisor: SubagentSupervisor;
  /** A Tirion on the world's stand-in, as the crew builds it. */
  readonly tirion: Tirion;
}

/** A simulated world with a crew's Tirion in it. Closed and removed when the file is done. */
async function simCrew(scenario: Scenario = {}): Promise<SimCrew> {
  const sim = await simWorld({ scenario });
  disposals.push(() => closeSim(sim));
  const store = join(sim.dir, "tirion-sessions.json");
  const supervisor = new SubagentSupervisor({ store: new FileSubagentSessionStore(store) });
  disposals.push(() => supervisor.dispose());
  return { sim, store, supervisor, tirion: new Tirion(sim.config.tirion, sim.config.tirion.bin, supervisor) };
}

describe("with the stand-in Tirion of the simulated world", () => {
  let sim: SimWorld;
  let supervisor: SubagentSupervisor;
  let tirion: Tirion;

  before(async () => {
    ({ sim, supervisor, tirion } = await simCrew({ rules: { "sim:S106": "fail" } }));
  });

  test("the change the brief asks for is made in the worktree, and Tirion's account of it comes back", async () => {
    const task = simTask(sim, "fix", briefFor("sim:S1440", "src/digest.js", 8));
    const outcome = await tirion.run(task, false);
    assert.deepEqual({ ...outcome, summary: "", durationMs: 0 }, { ok: true, status: "success", exitCode: 0, sessionId: `sess_sim_${task.sessionId}`, summary: "", durationMs: 0, modelSteps: 2, resumed: false });
    assert.match(outcome.summary, /Fixed sim:S1440 in src\/digest\.js/);
    assert.equal(changesIn(sim, task), "M src/digest.js");
    assert.match(readFileSync(join(task.cwd, "src/digest.js"), "utf8"), /item\.archived === true/);
    assert.equal(execFileSync(sim.gitBin, ["status", "--porcelain"], { cwd: sim.config.target.path, encoding: "utf8" }), "", "the main checkout is left alone");
  });

  test("a failure of the model behind Tirion is a failed run with Tirion's error, and no change", async () => {
    const task = simTask(sim, "model-down", briefFor("sim:S106", "src/format.js", 5));
    const outcome = await tirion.run(task, false);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.status, "failure");
    assert.equal(outcome.exitCode, 1);
    assert.match(outcome.error ?? "", /model provider/i);
    assert.equal(changesIn(sim, task), "");
  });

  test("extra arguments reach Tirion: asked in ask mode it answers, opens no session and changes nothing", async () => {
    const asking = new Tirion({ ...sim.config.tirion, extraArgs: ["--mode", "ask"] }, sim.config.tirion.bin, supervisor);
    const task = simTask(sim, "ask", "ROLE: clerk\nUSER:\nIssue #102: How do I change the quiet hours?\nIs there a setting for that?");
    const outcome = await asking.run(task, false);
    assert.equal(outcome.ok, true);
    assert.deepEqual(JSON.parse(outcome.summary), { labels: ["question"], reason: "it asks how to do something" });
    assert.equal(sessionOf(sim, task), undefined);
    assert.equal(changesIn(sim, task), "");
  });

});

describe("a run cut short when its crew died", () => {
  test("is finished by the next crew in the same Tirion session", async () => {
    const { sim, store, tirion } = await simCrew({ slowMs: 1500 });
    const task = simTask(sim, "resumed", briefFor("sim:S1440", "src/digest.js", 18));
    const crew = otherCrew(sim.dir, { config: sim.config.tirion, bin: sim.config.tirion.bin, store, task });
    await eventually("the stand-in Tirion to open its session", () => sessionOf(sim, task));
    await pullThePlug(crew);
    await tirion.settle(task);
    assert.equal(existsSync(task.resultFile), false, "the first run was cut short before it had a result");
    const outcome = await tirion.run(task, true);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.resumed, true);
    assert.deepEqual(sessionOf(sim, task), { id: task.sessionId, launches: 2, progress: "done" });
    assert.equal(changesIn(sim, task), "M src/digest.js");
  });
});
