/**
 * The target's own checks, and the worker shim. Both are about running somebody else's program
 * and reporting truthfully what became of it, so both are tested with small real programs written
 * into scratch directories: no shell, nothing looked up on the PATH unless the test is about that.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCheck, runCheckRepeatedly } from "../../src/world/checks.ts";
import { scratch } from "../helpers/fixtures.ts";

const NODE = process.execPath;
const SHIM = fileURLToPath(new URL("../../src/world/worker-shim.ts", import.meta.url));

const disposals: Array<() => void> = [];
after(() => {
  for (const dispose of disposals.reverse()) dispose();
});

/** A new scratch directory, removed when the file is done. */
function scratchDir(): string {
  const { dir, dispose } = scratch();
  disposals.push(dispose);
  return dir;
}

/** Writes a program for node into `dir` and returns the command that runs it. */
function nodeProgram(dir: string, name: string, source: string): string[] {
  writeFileSync(join(dir, `${name}.mjs`), source);
  return [NODE, join(dir, `${name}.mjs`)];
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

/** The process id a program wrote into `file`, once it has. */
const pidIn = (file: string) => (): number | undefined => (existsSync(file) && readFileSync(file, "utf8") !== "" ? Number(readFileSync(file, "utf8")) : undefined);

const gone = (pid: number) => (): true | undefined => (alive(pid) ? undefined : true);

/**
 * A check that does as its arguments say: `out=<text>` and `err=<text>` are printed, `exit=<code>`
 * is its exit code, `sleep=<ms>` makes it take that long, `cwd` and `env` print where and with
 * what it runs, `pid=<file>` notes its process id, and `count=<file>` adds a line to a file,
 * failing the run whose number is `fail-on=<n>`.
 */
const CHECK = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const told = Object.fromEntries(process.argv.slice(2).map((arg) => [arg.split("=")[0], arg.split("=").slice(1).join("=")]));
if (told.pid !== undefined) writeFileSync(told.pid, String(process.pid));
if (told.cwd !== undefined) console.log(process.cwd());
if (told.env !== undefined) console.log(JSON.stringify(process.env));
if (told.out !== undefined) console.log(told.out);
if (told.err !== undefined) console.error(told.err);
if (told.sleep !== undefined) await new Promise((resolve) => setTimeout(resolve, Number(told.sleep)));
let run = 0;
if (told.count !== undefined) {
  appendFileSync(told.count, "run\\n");
  run = readFileSync(told.count, "utf8").split("\\n").length - 1;
  console.log("this is run " + run);
}
process.exitCode = String(run) === told["fail-on"] ? 1 : Number(told.exit ?? 0);
`;

describe("running a check", () => {
  const dir = scratchDir();
  const check = nodeProgram(dir, "check", CHECK);
  const here = { cwd: dir, env: {} };

  test("a command that exits with 0 is a passed check, shown as it was given, with what it printed and how long it took", async () => {
    const command = [...check, "out=12 tests passed", "sleep=80"];
    const result = await runCheck(command, here);
    assert.deepEqual({ ...result, durationMs: 0 }, { ok: true, command: command.join(" "), exitCode: 0, durationMs: 0, tail: "12 tests passed" });
    assert.ok(result.durationMs >= 60 && result.durationMs < 30_000, `took ${result.durationMs} ms`);
  });

  test("a command that exits with another code is a failed check, with that code and what it printed on both streams", async () => {
    const result = await runCheck([...check, "out=1 test failed", "err=AssertionError: expected 3, got 4", "exit=3"], here);
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 3);
    assert.match(result.tail, /1 test failed/);
    assert.match(result.tail, /AssertionError: expected 3, got 4/);
  });

  test("the check runs in the directory it is given, and what is kept of its output calls that directory '.'", async () => {
    const elsewhere = scratchDir();
    const result = await runCheck([...check, "cwd"], { cwd: elsewhere, env: {} });
    // Only the directory the check was given is written as ".": a check run anywhere else would name another place.
    assert.equal(result.tail, ".");
  });

  test("a stack trace in the output names files from the worktree, not by where the worktree is on this machine", async () => {
    const worktree = scratchDir();
    const frame = (dir: string): string => `    at TestContext.<anonymous> (file://${dir}/test/feed.test.js:12:3)`;
    const result = await runCheck([...check, `out=${frame(worktree)}`, `err=${frame(realpathSync(worktree))}`, "exit=1"], { cwd: worktree, env: {} });
    assert.equal(result.ok, false);
    assert.equal(result.tail.includes(worktree), false, result.tail);
    assert.equal(result.tail.includes(realpathSync(worktree)), false, result.tail);
    assert.equal(result.tail.split("file://./test/feed.test.js:12:3").length - 1, 2, result.tail);
  });

  test("the home directory is written as '~' in what is kept, and a password inside a URL is left out", async () => {
    const result = await runCheck([...check, `out=cache: ${homedir()}/.npm/_cacache`, "err=fatal: unable to access 'https://ada:s3cr3t-t0ken@git.example/acme/web.git/'", "exit=1"], here);
    assert.match(result.tail, /cache: ~\/\.npm\/_cacache/);
    assert.equal(result.tail.includes(homedir()), false);
    assert.match(result.tail, /https:\/\/\*\*\*@git\.example\/acme\/web\.git/);
    assert.equal(result.tail.includes("s3cr3t-t0ken"), false);
  });

  test("the check sees the environment it is given, marked as CI, and none of what else the crew holds", async () => {
    process.env.ALIBI_TEST_TOKEN = "for the crew only";
    try {
      const result = await runCheck([...check, "env"], { cwd: dir, env: { PAPERBOY_MODE: "test", HOME: "/home/somebody" } });
      const seen = JSON.parse(result.tail) as Record<string, string>;
      assert.equal(seen.PAPERBOY_MODE, "test");
      assert.equal(seen.HOME, "/home/somebody");
      assert.equal(seen.CI, "1");
      assert.equal(seen.ALIBI_TEST_TOKEN, undefined);
      assert.equal(result.tail.includes("for the crew only"), false);
    } finally {
      delete process.env.ALIBI_TEST_TOKEN;
    }
  });

  test("a program given by name is found on the PATH of the check's environment", async () => {
    const bin = join(scratchDir(), "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "paperboy-check"), `#!/bin/sh\nexec '${check[0]}' '${check[1]}' "$@"\n`, { mode: 0o755 });
    const result = await runCheck(["paperboy-check", "out=found on the given path"], { cwd: dir, env: { PATH: bin } });
    assert.deepEqual({ ...result, durationMs: 0 }, { ok: true, command: "paperboy-check out=found on the given path", exitCode: 0, durationMs: 0, tail: "found on the given path" });
  });

  test("a program given by name is found on the crew's own PATH when the check's environment has none", async () => {
    const result = await runCheck(["sh", "-c", "echo found on the PATH of the crew"], here);
    assert.equal(result.ok, true);
    assert.equal(result.tail, "found on the PATH of the crew");
  });

  test("a program that is not there is a failed check that names it, not an exception", async () => {
    for (const program of ["no-such-check-program", join(dir, "no-such-check-program")]) {
      const result = await runCheck([program, "--all"], here);
      assert.equal(result.ok, false);
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.command, `${program} --all`);
      assert.match(result.tail, /no-such-check-program/);
      assert.match(result.tail, /not found/);
    }
  });

  test("a command with nothing in it is a failed check", async () => {
    const result = await runCheck([], here);
    assert.equal(result.ok, false);
    assert.notEqual(result.exitCode, 0);
  });

  test("only the end of a long output is kept: its last 25 lines, blank ones not counted", async () => {
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
    const result = await runCheck([...check, `out=${lines.join("\n\n")}`], here);
    assert.deepEqual(result.tail.split("\n"), lines.slice(-25));
  });

  test("the end that is kept stays short however long the lines are", async () => {
    const lines = Array.from({ length: 30 }, (_, index) => `${index + 1}: ${"x".repeat(400)}`);
    const result = await runCheck([...check, `out=${lines.join("\n")}`], here);
    assert.ok(result.tail.length <= 3000, `kept ${result.tail.length} characters`);
    assert.ok(result.tail.endsWith(lines.at(-1) ?? ""), "and it is the very end that is kept");
  });

  test("a check that runs past its time limit is stopped and fails", async () => {
    const pidFile = join(scratchDir(), "pid");
    const result = await runCheck([...check, `pid=${pidFile}`, "sleep=30000"], { ...here, timeoutMs: 300 });
    assert.equal(result.ok, false);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.durationMs < 15_000, `gave up after ${result.durationMs} ms`);
    await eventually("the check's process to be gone", gone(Number(readFileSync(pidFile, "utf8"))));
  });

});

describe("running a check several times over", () => {
  const dir = scratchDir();
  const check = nodeProgram(dir, "check", CHECK);
  const here = { cwd: dir, env: {} };
  let counters = 0;

  /** A file a check counts its runs in. */
  function counter(): { file: string; runs(): number } {
    counters += 1;
    const file = join(dir, `runs-${counters}`);
    return { file, runs: () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").length - 1 : 0) };
  }

  test("every run is made when they all pass, and the result says how many there were", async () => {
    const { file, runs } = counter();
    const command = [...check, `count=${file}`];
    const result = await runCheckRepeatedly(command, 4, here);
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.equal(runs(), 4);
    assert.ok(result.command.startsWith(command.join(" ")));
    assert.match(result.command.slice(command.join(" ").length), /4/);
    assert.match(result.tail, /this is run 4/);
  });

  test("it stops at the first run that fails, and says which run that was and what it printed", async () => {
    const { file, runs } = counter();
    const result = await runCheckRepeatedly([...check, `count=${file}`, "fail-on=3", "err=flaky again"], 6, here);
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 1);
    assert.equal(runs(), 3);
    assert.match(result.tail, /run 3 of 6/);
    assert.match(result.tail, /flaky again/);
  });

  test("the time it reports is that of all its runs together", async () => {
    const one = await runCheck([...check, "sleep=120"], here);
    const three = await runCheckRepeatedly([...check, "sleep=120"], 3, here);
    assert.ok(one.durationMs >= 100, `one run took ${one.durationMs} ms`);
    assert.ok(three.durationMs >= 300, `three runs took ${three.durationMs} ms`);
  });

  test("a single run is reported as the plain command", async () => {
    const command = [...check, "out=once"];
    assert.deepEqual({ ...(await runCheckRepeatedly(command, 1, here)), durationMs: 0 }, { ok: true, command: command.join(" "), exitCode: 0, durationMs: 0, tail: "once" });
  });

  test("asking for no runs at all is a failed check that says so, and runs nothing", async () => {
    const { file, runs } = counter();
    const result = await runCheckRepeatedly([...check, `count=${file}`], 0, here);
    assert.equal(result.ok, false);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.tail, /no runs/);
    assert.equal(runs(), 0);
  });

  test("a program that is not there fails on the first run", async () => {
    const result = await runCheckRepeatedly(["no-such-check-program"], 3, here);
    assert.equal(result.ok, false);
    assert.match(result.tail, /run 1 of 3/);
    assert.match(result.tail, /not found/);
  });
});

/** How a run of the shim ended, and what came out of it. */
interface ShimRun {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunningShim {
  readonly child: ChildProcess;
  readonly done: Promise<ShimRun>;
}

/** Starts the shim with these arguments, feeds it `input` and collects what it and its worker print. */
function startShim(args: readonly string[], input = ""): RunningShim {
  const child = spawn(NODE, [SHIM, ...args], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  child.stdin.on("error", () => { /* a shim that is already gone takes no input; its exit code tells the story */ });
  child.stdin.end(input);
  disposals.push(() => {
    child.kill("SIGKILL");
  });
  const done = once(child, "close").then(([code, signal]) => ({ code: code as number | null, signal: signal as NodeJS.Signals | null, stdout, stderr }));
  return { child, done };
}

/** Runs the shim to its end. */
const runShim = (args: readonly string[], input = ""): Promise<ShimRun> => startShim(args, input).done;

/** A one-line worker for node, with the arguments it is to see. */
const worker = (code: string, ...args: string[]): string[] => [NODE, "-e", code, "--", ...args];

/**
 * A worker that stays until it is released or stopped. It keeps its notes in the directory it is
 * given: `pid` once it runs, `asked-to-stop` when it shrugs off a SIGTERM (only a `stubborn` one
 * does that), and it leaves with 0 once a file `go` appears there.
 */
const STAYING_WORKER = `
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [notes, manner] = process.argv.slice(2);
if (manner === "stubborn") process.on("SIGTERM", () => writeFileSync(join(notes, "asked-to-stop"), ""));
writeFileSync(join(notes, "pid"), String(process.pid));
const timer = setInterval(() => {
  if (existsSync(join(notes, "go"))) clearInterval(timer);
}, 20);
`;

/** Something that starts the shim and then just stays: the crew whose death the shim must notice. */
const BOSS = `
import { spawn } from "node:child_process";
spawn(process.execPath, process.argv.slice(2), { stdio: ["pipe", "ignore", "ignore"] });
setInterval(() => {}, 1000);
`;

interface Staying {
  /** The directory the worker keeps its notes in. */
  readonly notes: string;
  /** The command that starts the worker. */
  readonly command: string[];
  readonly lock: string;
  /** The worker's process id, once it runs. */
  pid(): Promise<number>;
  release(): void;
}

/** A staying worker with a notes directory of its own. */
function stayingWorker(manner: "willing" | "stubborn" = "willing"): Staying {
  const notes = scratchDir();
  return {
    notes,
    command: [...nodeProgram(notes, "worker", STAYING_WORKER), notes, manner],
    lock: join(notes, "worker.lock"),
    pid: () => eventually("the worker to start", pidIn(join(notes, "pid"))),
    release: () => writeFileSync(join(notes, "go"), "")
  };
}

describe("the worker shim, running a worker to its end", () => {
  test("without a program to run it says so and exits with 2", async () => {
    const run = await runShim([]);
    assert.equal(run.code, 2);
    assert.match(run.stderr, /no program/);
  });

  test("hands its input to the worker, passes the worker's output on, and exits with 0 when the worker does", async () => {
    const brief = "Fix the finding on line 8.\nChange nothing else.\n";
    const run = await runShim(worker("process.stdin.pipe(process.stdout)"), brief);
    assert.deepEqual({ code: run.code, stdout: run.stdout }, { code: 0, stdout: brief });
  });

  test("gives the worker its arguments exactly as they came", async () => {
    const args = ["--prompt", "-", "--cd", "/a path/with spaces", "--note", 'quotes " and $HOME stay', ""];
    const run = await runShim(worker("console.log(JSON.stringify(process.argv.slice(1)))", ...args));
    assert.deepEqual(JSON.parse(run.stdout), args);
  });

  test("exits with the worker's own exit code, with what the worker wrote on either stream", async () => {
    const run = await runShim(worker("console.log('half done'); console.error('boom: cannot reach the model'); process.exit(7)"));
    assert.equal(run.code, 7);
    assert.match(run.stdout, /half done/);
    assert.match(run.stderr, /cannot reach the model/);
  });

  test("exits with a failure of its own when the worker is killed rather than exiting", async () => {
    const run = await runShim(worker("process.kill(process.pid, 'SIGKILL')"));
    assert.equal(run.signal, null, "the shim itself ends normally");
    assert.notEqual(run.code, 0);
  });

  test("reports a worker that cannot be started on standard error and exits with 127", async () => {
    const run = await runShim([join(scratchDir(), "no-such-worker"), "--prompt", "-"], "a brief nobody reads");
    assert.equal(run.code, 127);
    assert.match(run.stderr, /no-such-worker/);
  });

  test("is not troubled by a worker that leaves without reading its input", async () => {
    const run = await runShim(worker("process.exit(0)"), "a long brief\n".repeat(100_000));
    assert.equal(run.code, 0);
  });
});

describe("the worker shim, standing guard over a worker", () => {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    test(`told to stop with ${signal}, it stops the worker first and then exits with a failure`, async () => {
      const staying = stayingWorker();
      const { child, done } = startShim(staying.command);
      const pid = await staying.pid();
      child.kill(signal);
      const run = await done;
      assert.equal(alive(pid), false, "the worker is gone when the shim is");
      assert.notEqual(run.code, 0);
    });
  }

  test("a worker that shrugs off the request to stop is killed all the same", async () => {
    const staying = stayingWorker("stubborn");
    const { child, done } = startShim(staying.command);
    const pid = await staying.pid();
    child.kill("SIGTERM");
    const run = await done;
    assert.equal(existsSync(join(staying.notes, "asked-to-stop")), true, "it was asked first");
    assert.equal(alive(pid), false);
    assert.notEqual(run.code, 0);
  });

  test("when the process that started the shim dies, the worker is stopped", async () => {
    const staying = stayingWorker();
    const boss = spawn(NODE, [...nodeProgram(staying.notes, "boss", BOSS).slice(1), SHIM, "--lock", staying.lock, ...staying.command], { stdio: "ignore" });
    disposals.push(() => {
      boss.kill("SIGKILL");
    });
    const pid = await staying.pid();
    boss.kill("SIGKILL");
    await eventually("the worker to be stopped", gone(pid));
    await eventually("the lock to be removed", () => (existsSync(staying.lock) ? undefined : true));
    assert.equal(alive(pid), false);
    assert.equal(existsSync(staying.lock), false);
  });
});

describe("the worker shim, keeping a lock", () => {
  test("the lock file holds the shim's process id while the worker runs, and is removed when the worker has stopped", async () => {
    const staying = stayingWorker();
    const { child, done } = startShim(["--lock", staying.lock, ...staying.command]);
    await staying.pid();
    assert.equal(Number(readFileSync(staying.lock, "utf8")), child.pid);
    staying.release();
    assert.equal((await done).code, 0);
    assert.equal(existsSync(staying.lock), false);
  });

  test("the worker gets none of the lock's arguments", async () => {
    const lock = join(scratchDir(), "worker.lock");
    const run = await runShim(["--lock", lock, ...worker("console.log(JSON.stringify(process.argv.slice(1)))", "--prompt", "-")]);
    assert.deepEqual(JSON.parse(run.stdout), ["--prompt", "-"]);
  });

  test("the lock is removed when the shim was told to stop", async () => {
    const staying = stayingWorker();
    const { child, done } = startShim(["--lock", staying.lock, ...staying.command]);
    await staying.pid();
    child.kill("SIGTERM");
    await done;
    assert.equal(existsSync(staying.lock), false);
  });

  test("no lock is left behind when the worker could not be started, or none was named", async () => {
    const dir = scratchDir();
    assert.equal((await runShim(["--lock", join(dir, "a.lock"), join(dir, "no-such-worker")])).code, 127);
    assert.equal((await runShim(["--lock", join(dir, "b.lock")])).code, 2);
    assert.equal(existsSync(join(dir, "a.lock")), false);
    assert.equal(existsSync(join(dir, "b.lock")), false);
  });
});
