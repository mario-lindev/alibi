#!/usr/bin/env node
/**
 * The build driver: Tirion writes Alibi, one ticket at a time.
 *
 *   node build/tirion-build.mjs            build every ticket that is not done yet, in order
 *   node build/tirion-build.mjs status     show which tickets are done
 *   node build/tirion-build.mjs check 07   run one ticket's acceptance checks (Tirion runs this itself)
 *
 * Options: --tirion <path>, --max-attempts <n>, --timeout <seconds>, --access <level>, --only <id>,
 * --no-commit, and --tirion-arg <argument> (repeatable) to hand Tirion an extra argument, for
 * example --tirion-arg=--allow-network=127.0.0.1,localhost
 *
 * For each ticket in spec/tickets/index.json the driver hands Tirion a brief (the ticket, the
 * contract, the acceptance tests), waits, then judges the result itself: the ticket's files must
 * type-check and be clean under SonarSource's lint rules, and its tests must pass. A red result goes back to the same Tirion session with the
 * failing output, up to --max-attempts times. A green result is committed with the session id.
 *
 * Tirion may only write under src/ and bin/. Anything else it touches (the tests, the simulated
 * world, the spec) is put back before the checks run, so it cannot pass by editing the exam.
 *
 * The driver is restartable: finished tickets are recorded in build/state.json and skipped.
 *
 * build/log/ is committed. Before that, the files in it stop saying where this checkout and the
 * home directory are on this machine: the checkout becomes ".", the home directory "~".
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOG_DIR = join(ROOT, "build", "log");
const STATE_FILE = join(ROOT, "build", "state.json");
const STATUS_FILE = join(ROOT, "build", "STATUS.md");
const TIRION_LANES = ["src/", "bin/"];
const DRIVER_LANES = ["build/log/", "build/state.json", "build/STATUS.md", "build/.tmp/"];

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    tirion: { type: "string", default: process.env.TIRION_BIN ?? "tirion" },
    "max-attempts": { type: "string", default: "4" },
    timeout: { type: "string", default: "2400" },
    access: { type: "string", default: "auto" },
    only: { type: "string" },
    "tirion-arg": { type: "string", multiple: true, default: [] },
    "no-commit": { type: "boolean", default: false }
  }
});

const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback);
const tickets = readJson(join(ROOT, "spec", "tickets", "index.json"), { tickets: [] }).tickets;
const state = readJson(STATE_FILE, { tickets: {} });

function run(program, args, options = {}) {
  const result = spawnSync(program, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  return { code: result.status ?? 1, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** A directory as it is written and as the file system resolves it (on a Mac, /var is /private/var). */
function spellings(dir) {
  try {
    return [...new Set([dir, realpathSync.native(dir)])];
  } catch {
    return [dir];
  }
}

/** Longest first, so the checkout (usually inside the home directory) becomes "." and not "~/…". */
const LOCAL_PLACES = [...spellings(ROOT).map((dir) => [dir, "."]), ...spellings(homedir()).map((dir) => [dir, "~"])]
  .filter(([dir]) => dir.length > 1)
  .sort((a, b) => b[0].length - a[0].length);

/** `text` without this machine's places. A longer name that only starts the same way is left alone. */
function withoutLocalPlaces(text) {
  let out = text;
  for (const [dir, label] of LOCAL_PLACES) {
    const pattern = new RegExp(`${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`, "g");
    out = out.replace(pattern, label);
  }
  return out;
}

/** Rewrites the files of the build log (Tirion's result files and the check reports) without local places. */
function tidyLog() {
  if (!existsSync(LOG_DIR)) return;
  for (const entry of readdirSync(LOG_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(LOG_DIR, entry.name);
    const text = readFileSync(file, "utf8");
    const tidy = withoutLocalPlaces(text);
    if (tidy !== text) writeFileSync(file, tidy);
  }
}

const git = (...args) => run("git", args);
const tail = (text, lines) => text.trimEnd().split("\n").slice(-lines).join("\n");
const bullets = (items) => items.map((item) => `  ${item}`).join("\n");

function suiteStatus() {
  if (state.suite === undefined) return "not run yet (it runs after the last ticket)";
  const colour = state.suite.ok ? "green" : "red";
  return `${colour} at ${state.suite.at}`;
}

function saveState() {
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  const rows = tickets.map((ticket) => {
    const done = state.tickets[ticket.id];
    const status = done === undefined ? "to do" : `built by Tirion in ${done.attempts} attempt(s)`;
    return `| ${ticket.id} | ${ticket.title} | ${status} | ${done?.session ?? ""} | ${done?.finishedAt ?? ""} |`;
  });
  const built = tickets.filter((ticket) => state.tickets[ticket.id] !== undefined).length;
  const suite = suiteStatus();
  const lines = [
    "# Build status",
    "",
    `${built} of ${tickets.length} tickets built. Whole suite: ${suite}.`,
    "",
    "This file is written by `build/tirion-build.mjs`; do not edit it by hand. Every file under `src/` and `bin/` is written by Tirion from the ticket named here. Tirion's own result file for each attempt is in `build/log/`, as Tirion wrote it except that this machine's places are shortened: the checkout is written as `.` and the home directory as `~`.",
    "",
    "| Ticket | What | Status | Tirion session | Finished |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    ""
  ];
  writeFileSync(STATUS_FILE, lines.join("\n"));
}

/** Type-checks only this ticket's files (and what they import), so early tickets are not judged on files that do not exist yet. */
function typecheck(ticket) {
  const dir = join(ROOT, "build", ".tmp");
  mkdirSync(dir, { recursive: true });
  const config = join(dir, `tsconfig.${ticket.id}.json`);
  const files = [...ticket.writes.filter((file) => file.endsWith(".ts")), ...ticket.tests].map((file) => join("..", "..", file));
  writeFileSync(config, JSON.stringify({ extends: "../../tsconfig.json", include: [], files }, null, 2));
  return run(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "-p", config]);
}

/** Lints this ticket's files with SonarSource's rules, the ones the quality gate will apply to them. */
function lint(ticket) {
  return run(process.execPath, [join(ROOT, "node_modules", "eslint", "bin", "eslint.js"), "--no-warn-ignored", ...ticket.writes]);
}

/** The acceptance checks for one ticket: its files exist, type-check, are clean under SonarSource's rules, and its tests pass. */
function check(ticket) {
  const missing = ticket.writes.filter((file) => !existsSync(join(ROOT, file)));
  if (missing.length > 0) return { ok: false, report: `These files do not exist yet:\n${bullets(missing)}` };
  const types = typecheck(ticket);
  if (types.code !== 0) return { ok: false, report: `Type check failed:\n${tail(types.out, 60)}` };
  const linted = lint(ticket);
  if (linted.code !== 0) return { ok: false, report: `SonarSource's lint rules found problems (these would fail the SonarQube quality gate):\n${tail(linted.out, 80)}` };
  if (ticket.tests.length === 0) return { ok: true, report: "type check and lint clean (this ticket has no tests of its own)" };
  const tests = run(process.execPath, ["--test", "--test-concurrency=1", ...ticket.tests], { env: { ...process.env, DO_NOT_TRACK: "1" } });
  return { ok: tests.code === 0, report: tests.code === 0 ? tail(tests.out, 12) : `Tests failed:\n${tail(tests.out, 120)}` };
}

/** Changed or untracked paths outside the lanes Tirion and this driver may write. */
function foreignChanges() {
  const changed = git("status", "--porcelain", "--untracked-files=all").out.split("\n").filter((line) => line.trim() !== "").map((line) => line.slice(3).replace(/^"|"$/g, ""));
  return changed.filter((path) => ![...TIRION_LANES, ...DRIVER_LANES].some((lane) => path.startsWith(lane)));
}

/** Puts back anything Tirion changed outside its lanes. Returns the paths it had touched. */
function restoreForeignChanges() {
  const foreign = foreignChanges();
  for (const path of foreign) {
    const tracked = git("ls-files", "--error-unmatch", "--", path).code === 0;
    if (tracked) git("checkout", "--", path);
    else git("clean", "-fq", "--", path);
  }
  return foreign;
}

function brief(ticket, feedback) {
  const contracts = ticket.writes.filter((file) => file.startsWith("src/")).map((file) => `spec/contract/${file.replace(/\.ts$/, ".d.ts")}`).filter((file) => existsSync(join(ROOT, file)));
  const lines = [
    `You are building Alibi. This is ticket ${ticket.id} of ${tickets.length}: ${ticket.title}.`,
    "",
    "Read these first:",
    "- spec/SPEC.md: the whole product, and the coding standards every file must meet",
    `- spec/tickets/${ticket.file}: this ticket`,
    "- spec/RECEIPTS.md (every receipt kind, with fields and an example) and spec/OMEGA-NOTES.md (checked facts about the Omega library), when the ticket touches them",
    "- spec/assets/ (a style sheet and artwork), when the ticket tells you to embed one as it is",
    ...contracts.map((file) => `- ${file}: the exact exports this file must have (names and types are binding)`),
    ...ticket.tests.map((file) => `- ${file}: the acceptance tests (read them; never edit them)`),
    "",
    "Write these files:",
    ...ticket.writes.map((file) => `- ${file}`),
    "",
    `You are done when \`node build/tirion-build.mjs check ${ticket.id}\` prints PASS. Run it yourself and fix what it reports.`,
    "",
    "Rules:",
    "- Write only under src/ and bin/. Changes anywhere else are thrown away before your work is judged.",
    "- You may correct a file from an earlier ticket when a test of this ticket shows it is wrong. Say which and why in your final message.",
    "- If an acceptance test looks wrong, do not work around it: stop and explain in your final message.",
    "- No new dependencies. No network access is needed.",
    "- Finish with a short summary of what you wrote and anything a reviewer should look at."
  ];
  if (feedback !== undefined) lines.push("", "Your previous attempt did not pass. The checks reported:", "", feedback, "", "Fix the implementation and run the check again.");
  return lines.join("\n");
}

function runTirion(ticket, attempt, text) {
  const stem = join(LOG_DIR, `${ticket.id}-a${attempt}`);
  const session = `alibi-build-${ticket.id}`;
  const args = [
    "--prompt", "-",
    "--mode", "build",
    "--cd", ROOT,
    "--format", "result-json",
    "--result-file", `${stem}.result.json`,
    "--output-last-message", `${stem}.last.txt`,
    "--session-id", session,
    "--resume-existing",
    "--access", flags.access,
    "--prompt-permission-mode", "allow-and-record",
    "--timeout", flags.timeout,
    "--no-memory-auto-save",
    ...flags["tirion-arg"]
  ];
  return new Promise((resolve) => {
    const child = spawn(flags.tirion, args, { cwd: ROOT, stdio: ["pipe", "inherit", "inherit"] });
    child.on("error", (error) => resolve({ code: 127, session, error: error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, session, result: readJson(`${stem}.result.json`, {}) }));
    child.stdin.end(text);
  });
}

function commit(ticket, attempts, session, version) {
  git("add", "--", ...["src", "bin", "build/log", "build/state.json", "build/STATUS.md"].filter((path) => existsSync(join(ROOT, path))));
  const message = [
    `T${ticket.id} ${ticket.title}`,
    "",
    `Written by Tirion (${version}) from spec/tickets/${ticket.file}.`,
    `Tirion session ${session}, ${attempts} attempt(s). Result files: build/log/${ticket.id}-a*.result.json`,
    `Accepted by: ${["type check", "SonarSource lint", ...ticket.tests].join(", ")}`
  ].join("\n");
  const done = git("commit", "-m", message);
  if (done.code !== 0) console.log(tail(done.out, 6));
}

async function build(ticket, version) {
  const maxAttempts = Number(flags["max-attempts"]);
  let feedback;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    console.log(`\n=== T${ticket.id} ${ticket.title}: Tirion, attempt ${attempt} of ${maxAttempts} ===\n`);
    const ran = await runTirion(ticket, attempt, brief(ticket, feedback));
    if (ran.code === 127) throw new Error(`could not start Tirion (${ran.error}). Install it, or pass --tirion <path>.`);
    if (ran.code !== 0 && (ran.result.model_steps ?? 0) === 0) {
      const why = ran.result.error ?? `exit ${ran.code}`;
      throw new Error(`Tirion stopped before it reached a model (${why}). Connect a model to Tirion, check it with \`tirion --prompt "hello" --mode ask\`, then run this again.`);
    }
    const foreign = restoreForeignChanges();
    if (foreign.length > 0) console.log(`Tirion touched files outside src/ and bin/; they were put back:\n${bullets(foreign)}`);
    const result = check(ticket);
    writeFileSync(join(LOG_DIR, `${ticket.id}-a${attempt}.check.txt`), `${result.ok ? "PASS" : "FAIL"}\n\n${result.report}\n`);
    tidyLog();
    if (result.ok) {
      state.tickets[ticket.id] = { attempts: attempt, session: ran.session, finishedAt: new Date().toISOString(), tirion: version, modelSteps: ran.result.model_steps ?? null };
      saveState();
      if (!flags["no-commit"]) commit(ticket, attempt, ran.session, version);
      console.log(`\nT${ticket.id} PASS after ${attempt} attempt(s).`);
      return true;
    }
    console.log(`\nT${ticket.id} is not green yet:\n${tail(result.report, 25)}`);
    feedback = result.report;
  }
  return false;
}

function findTicket(id) {
  const ticket = tickets.find((item) => item.id === id);
  if (ticket === undefined) throw new Error(`no ticket ${id}; see spec/tickets/index.json`);
  return ticket;
}

async function main() {
  const [command = "build", id] = positionals;
  if (command === "status") {
    saveState();
    console.log(readFileSync(STATUS_FILE, "utf8"));
    return 0;
  }
  if (command === "check") {
    const result = check(findTicket(id ?? ""));
    console.log(`${result.ok ? "PASS" : "FAIL"}\n\n${result.report}`);
    return result.ok ? 0 : 1;
  }
  if (command !== "build") throw new Error(`unknown command ${command}; use build, status or check <id>`);
  if (!existsSync(join(ROOT, "node_modules"))) throw new Error("run `npm ci` first");
  const probe = run(flags.tirion, ["--version"]);
  if (probe.code !== 0) throw new Error(`\`${flags.tirion} --version\` did not work. Install Tirion and connect a model (see README), or pass --tirion <path>.`);
  const version = probe.out.trim().split("\n")[0];
  if (git("rev-parse", "--is-inside-work-tree").code !== 0) throw new Error("this folder is not a git repository; the driver needs one to keep Tirion's changes apart from everything else");
  const dirty = foreignChanges();
  if (dirty.length > 0) {
    // Anything changed outside src/ and bin/ after this point is put back, so it must be clean now.
    throw new Error(`commit or stash these first (the driver puts back every change outside src/ and bin/ while it runs):\n${bullets(dirty)}`);
  }
  mkdirSync(LOG_DIR, { recursive: true });
  const todo = tickets.filter((ticket) => (flags.only === undefined ? state.tickets[ticket.id] === undefined : ticket.id === flags.only));
  console.log(`Tirion: ${version}. ${todo.length} ticket(s) to build.`);
  for (const ticket of todo) {
    if (!(await build(ticket, version))) {
      console.log(`\nStopped at T${ticket.id}: not green after ${flags["max-attempts"]} attempts. Its check output is in build/log/.`);
      console.log(`Work on it with Tirion directly, then run \`node build/tirion-build.mjs\` again; finished tickets are skipped.`);
      return 1;
    }
  }
  const left = tickets.filter((ticket) => state.tickets[ticket.id] === undefined).length;
  if (left > 0) {
    console.log(`\n${left} ticket(s) still to build.`);
    return 0;
  }
  return wholeSuite();
}

/** After the last ticket: the type check, the lint and every test, on everything at once. */
function wholeSuite() {
  console.log("\nEvery ticket is built. Running the whole suite (type check, lint, every test)...\n");
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = run(npm, ["run", "check"], { env: { ...process.env, DO_NOT_TRACK: "1" } });
  const ok = result.code === 0;
  state.suite = { ok, at: new Date().toISOString() };
  saveState();
  writeFileSync(join(LOG_DIR, "whole-suite.txt"), `${ok ? "PASS" : "FAIL"}\n\n${tail(result.out, 200)}\n`);
  tidyLog();
  if (!flags["no-commit"]) {
    git("add", "--", "build/log", "build/state.json", "build/STATUS.md");
    git("commit", "-m", `Build: whole suite ${ok ? "green" : "red"} after the last ticket`);
  }
  console.log(ok ? "The whole suite is green." : `The whole suite is red:\n${tail(result.out, 40)}\nA later ticket may have changed a file an earlier test depends on. Work on it with Tirion, then run \`npm run check\`.`);
  return ok ? 0 : 1;
}

main().then(
  (code) => { process.exitCode = code; },
  (error) => {
    console.error(`tirion-build: ${error.message}`);
    process.exitCode = 2;
  }
);
