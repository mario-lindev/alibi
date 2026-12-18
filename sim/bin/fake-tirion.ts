#!/usr/bin/env node
/**
 * SIMULATION ONLY: a stand-in for the `tirion` command line, used by the tests and `alibi demo`.
 *
 * It accepts the same headless flags the crew passes to the real Tirion and writes the same
 * `result-json` shape, but there is no model behind it: it applies canned edits to the sample
 * repository, chosen by the `Rule:` / `File:` / `Line:` lines of the brief. A scenario file can
 * make it misbehave on purpose (a slow run, a fix that adds a new issue, a change that breaks the
 * tests), so the crew's gates and crash recovery can be exercised honestly.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { simAnswer } from "../answers.ts";
import { applyFix } from "../rules.ts";

interface Session { id: string; launches: number; progress: "started" | "half" | "done" }
interface Scenario { slowMs?: number; rules?: Record<string, string>; chores?: Record<string, string>; brainDown?: boolean; scribeLies?: boolean }

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  process.stdout.write("tirion 0.0.0-simulation (NOT Tirion: the stand-in used by the tests and `alibi demo`)\n");
  process.exit(0);
}
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const simDir = process.env.ALIBI_SIM_DIR ?? "";
const cwd = flag("--cd") ?? process.cwd();
const sessionId = flag("--session-id") ?? "adhoc";
const resultFile = flag("--result-file");
const lastMessageFile = flag("--output-last-message");

function finish(exitCode: number, classification: string, text: string, extra: Record<string, unknown> = {}): never {
  const result = {
    schema_version: 1,
    outcome: { status: exitCode === 0 ? "completed" : "failed" },
    exit_code: exitCode,
    exit_classification: classification,
    session_id: `sess_sim_${sessionId}`,
    final_text: text,
    tools: { calls: 2, successes: exitCode === 0 ? 2 : 1, errors: exitCode === 0 ? 0 : 1, denials: 0 },
    permissions: { mode: "allow-and-record", auto_approved: 0, denied: 0 },
    usage: {},
    model_steps: 2,
    sandbox_degraded: false,
    approval_bypass: false,
    simulated: true,
    ...extra,
    ...(exitCode === 0 ? {} : { error: text })
  };
  if (resultFile !== undefined) writeFileSync(resultFile, JSON.stringify(result));
  if (lastMessageFile !== undefined) writeFileSync(lastMessageFile, text);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(exitCode);
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => { text += chunk; });
    process.stdin.on("end", () => resolve(text));
  });
}

const field = (brief: string, name: string): string | undefined => new RegExp(String.raw`^${name}:\s*(.+)$`, "m").exec(brief)?.[1]?.trim();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function editFile(file: string, change: (content: string) => string | undefined): boolean {
  const path = join(cwd, file);
  if (!existsSync(path)) return false;
  const next = change(readFileSync(path, "utf8"));
  if (next === undefined) return false;
  writeFileSync(path, next);
  return true;
}

function fixSonarIssue(brief: string, behaviour: string, attempt: number): string {
  const rule = field(brief, "Rule") ?? "";
  const file = field(brief, "File") ?? "";
  const line = Number(field(brief, "Line") ?? "1");
  if (behaviour === "noop") return `I looked at ${file} and decided no change was needed.`;
  if (!editFile(file, (content) => applyFix(content, rule, line))) return `I could not find a safe fix for ${rule} in ${file}.`;
  if (behaviour === "bad-first" && attempt === 1) {
    editFile(file, (content) => content.replace(/^(export function \w+\([^)]*\) \{)$/m, '$1\n  console.log("debugging the fix");'));
    return `Fixed ${rule} in ${file} and added a log line to confirm the path is hit.`;
  }
  if (behaviour === "break-tests") {
    editFile(file, (content) => content.replace("return ", "return undefined && "));
    return `Fixed ${rule} in ${file} and simplified the return value while I was there.`;
  }
  if (behaviour === "too-big") {
    for (const other of ["src/util.js", "src/digest.js", "src/format.js", "src/store.js", "src/schedule.js"]) {
      editFile(other, (content) => `// reformatted by an over-eager fix\n${content}`);
    }
    return `Fixed ${rule} in ${file} and tidied the neighbouring modules.`;
  }
  return `Fixed ${rule} in ${file} (line ${line}) with a minimal change. The tests still pass.`;
}

function bumpDependency(brief: string): string {
  const spec = /^Package:\s*(\S+)\s+(\S+)\s*->\s*(\S+)$/m.exec(brief);
  if (spec === null) return "The brief named no package to update.";
  const [, name = "", from = "", to = ""] = spec;
  const changed = editFile("package.json", (content) => (content.includes(`"${name}": "${from}"`) ? content.replace(`"${name}": "${from}"`, `"${name}": "${to}"`) : undefined));
  return changed ? `Updated ${name} from ${from} to ${to} in package.json.` : `${name}@${from} is not in package.json.`;
}

function fixFlakyTest(brief: string): string {
  const file = field(brief, "File") ?? "";
  const changed = editFile(file, (content) => {
    const lines = content.split("\n").filter((text) => !text.includes("leftover state from an earlier run"));
    return lines.length === content.split("\n").length ? undefined : lines.join("\n");
  });
  return changed ? `Removed the dependency on leftover state from ${file}; the test no longer depends on run order.` : `I could not find the flaky assertion in ${file}.`;
}

const brief = await readStdin();
process.stderr.write("fake-tirion: SIMULATION stand-in, not the real Tirion\n");
if (simDir === "") finish(1, "failure", "ALIBI_SIM_DIR is not set: the stand-in Tirion only runs inside the simulation");

const scenario: Scenario = existsSync(join(simDir, "scenario.json")) ? (JSON.parse(readFileSync(join(simDir, "scenario.json"), "utf8")) as Scenario) : {};

// Ask mode: the crew's agents think by asking Tirion a question. No files are touched.
if (flag("--mode") === "ask") {
  if (scenario.brainDown === true) finish(1, "failure", "The model provider is unreachable (simulated).");
  finish(0, "success", simAnswer(brief, { scribeLies: scenario.scribeLies === true }));
}

const sessionsDir = join(simDir, "tirion-sessions");
mkdirSync(sessionsDir, { recursive: true });
const sessionFile = join(sessionsDir, `${sessionId}.json`);
const earlier: Session | undefined = existsSync(sessionFile) ? (JSON.parse(readFileSync(sessionFile, "utf8")) as Session) : undefined;
if (earlier !== undefined && !argv.includes("--resume-existing")) finish(3, "failure", `session ${sessionId} already exists; pass --resume-existing`);
const session: Session = earlier ?? { id: sessionId, launches: 0, progress: "started" };
session.launches += 1;
const save = (): void => writeFileSync(sessionFile, JSON.stringify(session));
save();

const chore = field(brief, "Chore") ?? "sonar-debt";
const attempt = Number(field(brief, "Attempt") ?? "1");
const ruleKey = field(brief, "Rule") ?? "";
// A scenario can single out one finding with `<rule>@<file>`, or set a behaviour for a whole rule or chore.
const behaviour = scenario.rules?.[`${ruleKey}@${field(brief, "File") ?? ""}`] ?? scenario.rules?.[ruleKey] ?? scenario.chores?.[chore] ?? "ok";
const half = Math.floor((scenario.slowMs ?? 0) / 2);

// A slow run thinks in two halves and remembers the first, so a resumed session does not redo it.
if (session.progress === "started") {
  await sleep(half);
  session.progress = "half";
  save();
}
await sleep(half);
if (behaviour === "fail") finish(1, "failure", "The model provider returned an error (simulated).");

let text: string;
if (chore === "deps") text = bumpDependency(brief);
else if (chore === "flaky") text = fixFlakyTest(brief);
else text = fixSonarIssue(brief, behaviour, attempt);
session.progress = "done";
save();
finish(0, "success", text, { resumed_session: session.launches > 1 });
