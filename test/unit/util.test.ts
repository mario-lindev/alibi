/**
 * The utilities everything else stands on: hashing for the receipt chain, files that survive a
 * crash, clocks, and running programs without a shell. Files are only written in scratch
 * directories, and the only programs started are copies of this Node.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { clockTime, formatDuration, localIso, shiftIdFor, systemClock } from "../../src/util/clock.ts";
import { discreet, exec, execOk, isAlive, lastLines, resolveBinary, type ExecOptions, type ExecResult } from "../../src/util/exec.ts";
import { appendJsonLine, appendLine, ensureDir, readJson, readText, writeAtomic, writeJson } from "../../src/util/fsx.ts";
import { canonicalJson, sha256, shortId, slug } from "../../src/util/hash.ts";
import { scratch, type Scratch } from "../helpers/fixtures.ts";

const NODE = process.execPath;

/** Call inside `describe`: returns a function that makes a new, empty directory. All are removed when the suite ends. */
function scratchDirs(): () => string {
  let root: Scratch | undefined;
  let made = 0;
  before(() => {
    root = scratch();
  });
  after(() => root?.dispose());
  return () => {
    if (root === undefined) throw new Error("no scratch directory outside a running suite");
    made += 1;
    const dir = join(root.dir, `dir-${made}`);
    mkdirSync(dir);
    return dir;
  };
}

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** Runs `body` with the environment variable `name` of this process set to `value` (or unset), then puts the old value back. */
function withEnv<T>(name: string, value: string | undefined, body: () => T): T {
  const previous = process.env[name];
  setEnv(name, value);
  try {
    return body();
  } finally {
    setEnv(name, previous);
  }
}

/** Runs `body` with the process in time zone `zone`, then puts the zone back. */
function inZone<T>(zone: string, body: () => T): T {
  return withEnv("TZ", zone, body);
}

/** Runs `body` with `dir` as the current directory of this process, then goes back. */
function inDir<T>(dir: string, body: () => T): T {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    return body();
  } finally {
    process.chdir(previous);
  }
}

/** Runs a piece of JavaScript in a new Node process, the way the crew runs any program. */
function runJs(source: string, options: ExecOptions = {}, args: readonly string[] = []): Promise<ExecResult> {
  return exec(NODE, ["-e", source, "--", ...args], options);
}

/** Orders texts by their code units, the way a plain file listing does, whatever the locale. */
function byCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The message `promise` rejects with. Fails when it does not reject with an Error. */
async function rejectionOf(promise: Promise<unknown>): Promise<string> {
  const outcome = await promise.then(() => undefined, (error: unknown) => error);
  assert.ok(outcome instanceof Error, "expected a rejection with an Error");
  return outcome.message;
}

describe("sha256", () => {
  test("the digest of a text is its standard SHA-256, as 64 lowercase hex characters", () => {
    assert.equal(sha256(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("text outside ASCII is hashed as UTF-8", () => {
    assert.equal(sha256("é"), "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c");
  });
});

describe("canonicalJson", () => {
  test("orders keys by code unit, never by the machine's language, so a hash is the same everywhere", () => {
    assert.equal(canonicalJson({ a: 1, Z: 2, "ä": 3, z: 4, aa: 5, _: 6 }), '{"Z":2,"_":6,"a":1,"aa":5,"z":4,"ä":3}');
  });

  test("objects with the same entries in a different order give the same text", () => {
    const one = { kind: "job.closed", actor: "law", data: { outcome: "merged", attempt: 1 } };
    const other = { data: { attempt: 1, outcome: "merged" }, actor: "law", kind: "job.closed" };
    assert.equal(canonicalJson(one), canonicalJson(other));
  });

  test("keys are sorted at every level, also inside arrays, while arrays keep their order", () => {
    const value = { b: [{ d: 1, c: 2 }, "x", 3], a: { f: null, e: true } };
    assert.equal(canonicalJson(value), '{"a":{"e":true,"f":null},"b":[{"c":2,"d":1},"x",3]}');
  });

  test("the canonical text parses back to the value it was made from", () => {
    const value = { seq: 7, ok: false, note: 'line\nbreak, "quotes" and ünïcode ☃', gaps: [null, [], {}], nested: { deep: { deeper: [1.5, -2, 0] } } };
    assert.deepEqual(JSON.parse(canonicalJson(value)), value);
  });

  test("scalars, null and empty containers are written as plain JSON", () => {
    for (const value of [null, true, 0, -1.5, "text", "", [], {}]) assert.equal(canonicalJson(value), JSON.stringify(value));
  });

  test("a value gives the same text in memory as after a trip through a JSON file", () => {
    // A property set to undefined is not written to a file, so it must not count in memory either.
    const inMemory = { seq: 1, job: undefined, data: { msg: "hello", pr: undefined, list: [1, { url: undefined, number: 2 }] } };
    const reread: unknown = JSON.parse(JSON.stringify(inMemory));
    assert.equal(canonicalJson(inMemory), canonicalJson(reread));
  });

  test("the value passed in is left as it was", () => {
    const value = { b: 1, a: { d: 1, c: 2 } };
    canonicalJson(value);
    assert.deepEqual(Object.keys(value), ["b", "a"]);
    assert.deepEqual(Object.keys(value.a), ["d", "c"]);
  });
});

describe("shortId", () => {
  test("a short id is ten lowercase hex characters unless another length is asked for", () => {
    assert.match(shortId("sonar-debt:AZk3"), /^[0-9a-f]{10}$/);
    assert.match(shortId("sonar-debt:AZk3", 8), /^[0-9a-f]{8}$/);
  });

  test("the same text gives the same id on every run and machine: the start of its SHA-256", () => {
    assert.equal(shortId("abc"), "ba7816bf8f");
    assert.equal(shortId("abc", 16), "ba7816bf8f01cfea");
  });

  test("different texts give different ids", () => {
    const ids = ["sonar-debt:1", "sonar-debt:2", "deps:1", "", " "].map((text) => shortId(text));
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe("slug", () => {
  test("a slug is lowercase, with every run of other characters turned into one dash", () => {
    assert.equal(slug("Hello, World!"), "hello-world");
    assert.equal(slug("javascript:S1440"), "javascript-s1440");
    assert.equal(slug("a  b__c//d"), "a-b-c-d");
  });

  test("a slug never starts or ends with a dash", () => {
    assert.equal(slug("--Fix: the bug!--"), "fix-the-bug");
    assert.equal(slug("  spaced out  "), "spaced-out");
  });

  test("a text of exactly the limit is kept whole and one character more is cut", () => {
    assert.equal(slug("a".repeat(40)), "a".repeat(40));
    assert.equal(slug("a".repeat(41)), "a".repeat(40));
    assert.equal(slug("abcdef", 6), "abcdef");
    assert.equal(slug("abcdefg", 6), "abcdef");
  });

  test("a slug that is cut right after a dash loses that dash too", () => {
    assert.equal(slug("abc def", 4), "abc");
  });

  test("junk at the start of a text does not use up the limit", () => {
    assert.equal(slug("!!! fix the parser", 7), "fix-the");
  });

  test("a text without letters or digits gives an empty slug", () => {
    for (const text of ["", "---", "?!", " ", "日本語"]) assert.equal(slug(text), "", JSON.stringify(text));
  });

  test("whatever the text, the slug is safe inside a branch name and within the limit", () => {
    const nasty = ["feat/..//x~^:?*[\\", "@{upstream}", ".lock", "-rf /", "a\nb\tc", "ÀÉÎ õ ü", "x".repeat(200), "sonar:S100 @ src/app.js"];
    for (const text of nasty) {
      assert.match(slug(text), /^([a-z0-9]+(-[a-z0-9]+)*)?$/, JSON.stringify(text));
      assert.ok(slug(text).length <= 40, JSON.stringify(text));
    }
  });
});

/** A program that keeps replacing a file with one of two versions through `writeAtomic` for a while, then prints how often. */
const REWRITER = `
import { writeAtomic } from ${JSON.stringify(new URL("../../src/util/fsx.ts", import.meta.url).href)};
const [file, size, ms] = process.argv.slice(1);
const versions = ["a", "b"].map((letter) => letter.repeat(Number(size)));
const until = Date.now() + Number(ms);
let writes = 0;
while (Date.now() < until) writeAtomic(file, versions[writes++ % 2]);
process.stdout.write(String(writes));
`;

describe("files that survive a crash", () => {
  const fresh = scratchDirs();

  test("ensureDir creates every missing directory on the way and accepts one that is already there", () => {
    const dir = join(fresh(), "state", "shifts", "tonight");
    ensureDir(dir);
    ensureDir(dir);
    assert.ok(statSync(dir).isDirectory());
  });

  test("writeAtomic creates the file, and the directories above it when they are missing", () => {
    const file = join(fresh(), "state", "shifts", "crew.lock");
    writeAtomic(file, "first");
    assert.equal(readFileSync(file, "utf8"), "first");
  });

  test("writeAtomic replaces the previous content completely, also with nothing", () => {
    const file = join(fresh(), "report.md");
    writeAtomic(file, "a long first version of the report\n");
    writeAtomic(file, "short\n");
    assert.equal(readFileSync(file, "utf8"), "short\n");
    writeAtomic(file, "");
    assert.equal(readFileSync(file, "utf8"), "");
  });

  test("writeAtomic leaves nothing in the directory but the finished file", () => {
    const dir = fresh();
    writeAtomic(join(dir, "facts.json"), "{}");
    writeAtomic(join(dir, "facts.json"), "[]");
    assert.deepEqual(readdirSync(dir), ["facts.json"]);
  });

  test("a value written atomically is never seen half-written", async () => {
    // Another process replaces the file over and over while this one keeps reading it.
    const file = join(fresh(), "state.json");
    const size = 500_000;
    const [oneVersion, otherVersion] = ["a".repeat(size), "b".repeat(size)];
    writeAtomic(file, oneVersion);
    const writer = spawn(NODE, ["--input-type=module", "-e", REWRITER, file, String(size), "120"], { stdio: ["ignore", "pipe", "inherit"] });
    let writes = "";
    writer.stdout.on("data", (chunk: Buffer) => {
      writes += chunk.toString("utf8");
    });
    let running = true;
    const exitCode = new Promise<number | null>((resolve) => {
      writer.on("close", (code) => {
        running = false;
        resolve(code);
      });
    });
    let reads = 0;
    let torn = 0;
    while (running) {
      reads += 1;
      const seen = readFileSync(file, "utf8");
      if (seen !== oneVersion && seen !== otherVersion) torn += 1;
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(await exitCode, 0);
    assert.ok(Number(writes) > 0, "the other process replaced the file");
    assert.equal(torn, 0, `${torn} of ${reads} reads saw a file that was neither version`);
  });

  test("a value written with writeJson is read back unchanged by readJson", () => {
    const file = join(fresh(), "work", "supervisor.json");
    const value = { pid: 4242, nested: { list: [1, "two", null, { three: true }] }, text: 'line\nbreak, "quotes" and ünïcode' };
    writeJson(file, value);
    assert.deepEqual(readJson<unknown>(file, undefined), value);
  });

  test("readJson gives the fallback when there is no file", () => {
    assert.deepEqual(readJson(join(fresh(), "missing.json"), { pid: 0 }), { pid: 0 });
  });

  test("readJson gives the fallback when the file does not hold valid JSON", () => {
    const dir = fresh();
    const broken = { "empty.json": "", "cut-short.json": '{"pid": 42', "words.json": "not json at all" };
    for (const [name, content] of Object.entries(broken)) {
      writeFileSync(join(dir, name), content);
      assert.equal(readJson(join(dir, name), "fallback"), "fallback", name);
    }
  });

  test("readJson gives the fallback when the path cannot be read as a file", () => {
    assert.equal(readJson(fresh(), "fallback"), "fallback");
  });

  test("readJson returns stored values such as 0 and false as they are, not the fallback", () => {
    const dir = fresh();
    writeJson(join(dir, "zero.json"), 0);
    writeJson(join(dir, "false.json"), false);
    assert.equal(readJson(join(dir, "zero.json"), 7), 0);
    assert.equal(readJson(join(dir, "false.json"), true), false);
  });

  test("appendJsonLine adds one line per value, each ended by a newline", () => {
    const file = join(fresh(), "runs", "tonight", "ledger.jsonl");
    const entries = [{ seq: 1, msg: "first" }, { seq: 2, msg: 'two\nlines and a "quote"' }, { seq: 3, data: { list: [1, 2] } }];
    for (const entry of entries) appendJsonLine(file, entry);
    const lines = readFileSync(file, "utf8").split("\n");
    assert.equal(lines.length, entries.length + 1, "each value takes exactly one line, ended by a newline");
    assert.deepEqual(lines.slice(0, -1).map((line) => JSON.parse(line) as unknown), entries);
  });

  test("appendLine adds each text as its own line, creating the file and its directories", () => {
    const file = join(fresh(), "runs", "tonight", "shift.log");
    appendLine(file, "02:14  foreman    shift opened");
    appendLine(file, "02:15  scout      3 candidates");
    assert.equal(readFileSync(file, "utf8"), "02:14  foreman    shift opened\n02:15  scout      3 candidates\n");
  });

  test("readText returns the content of a file, and the fallback when there is none", () => {
    const dir = fresh();
    writeFileSync(join(dir, "note.txt"), "kept\n");
    assert.equal(readText(join(dir, "note.txt")), "kept\n");
    assert.equal(readText(join(dir, "missing.txt")), "");
    assert.equal(readText(join(dir, "missing.txt"), "nothing yet"), "nothing yet");
  });
});

describe("clocks and times", () => {
  const INSTANT = new Date("2026-12-17T20:44:07.000Z");
  const ZONES = ["UTC", "Asia/Kolkata", "Asia/Kathmandu", "America/St_Johns", "America/New_York", "Pacific/Marquesas", "Pacific/Kiritimati", "Australia/Lord_Howe"];

  /** Asserts how each duration, given in milliseconds, is shown. */
  function assertShown(cases: ReadonlyArray<readonly [ms: number, shown: string]>): void {
    for (const [ms, shown] of cases) assert.equal(formatDuration(ms), shown, `${ms} ms`);
  }

  test("the system clock tells the time of the machine", () => {
    const earliest = Date.now();
    const now = systemClock.now().getTime();
    assert.ok(now >= earliest && now <= Date.now());
  });

  test("sleeping on the system clock waits about as long as asked", async () => {
    const started = performance.now();
    await systemClock.sleep(40);
    const waited = performance.now() - started;
    assert.ok(waited >= 35 && waited < 2000, `waited ${waited} ms`);
  });

  test("a local timestamp shows the wall-clock time of its zone, followed by the zone's offset from UTC", () => {
    assert.equal(inZone("Asia/Kolkata", () => localIso(INSTANT)), "2026-12-18T02:14:07+05:30");
    assert.equal(inZone("Europe/Berlin", () => localIso(INSTANT)), "2026-12-17T21:44:07+01:00");
  });

  test("a zone behind UTC gets a negative offset, also when it is not a whole number of hours", () => {
    assert.equal(inZone("America/New_York", () => localIso(INSTANT)), "2026-12-17T15:44:07-05:00");
    assert.equal(inZone("America/St_Johns", () => localIso(INSTANT)), "2026-12-17T17:14:07-03:30");
  });

  test("UTC is written with the offset +00:00", () => {
    assert.equal(inZone("UTC", () => localIso(INSTANT)), "2026-12-17T20:44:07+00:00");
  });

  test("the offset is the one in force on that date, so it follows daylight saving time", () => {
    const summer = new Date("2026-07-01T12:00:00.000Z");
    assert.equal(inZone("America/New_York", () => localIso(summer)), "2026-07-01T08:00:00-04:00");
    assert.equal(inZone("Europe/Berlin", () => localIso(summer)), "2026-07-01T14:00:00+02:00");
  });

  test("every field of a local timestamp is padded to its full width", () => {
    assert.equal(inZone("UTC", () => localIso(new Date("2026-01-02T03:04:05.000Z"))), "2026-01-02T03:04:05+00:00");
  });

  test("a local timestamp names the same second as the date it was made from, in any zone", () => {
    const date = new Date("2026-03-08T07:30:15.789Z");
    const second = Date.parse("2026-03-08T07:30:15.000Z");
    for (const zone of ZONES) {
      const text = inZone(zone, () => localIso(date));
      assert.match(text, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/, zone);
      assert.equal(Date.parse(text), second, `${zone}: ${text}`);
    }
    assert.equal(Date.parse(localIso(date)), second, "in the machine's own zone");
  });

  test("clockTime shows the hour and minute on the reader's local clock", () => {
    assert.equal(inZone("Asia/Kolkata", () => clockTime("2026-12-17T20:44:07.000Z")), "02:14");
    assert.equal(inZone("UTC", () => clockTime("2026-12-18T02:14:07+05:30")), "20:44");
  });

  test("clockTime pads the hour and the minute to two digits", () => {
    assert.equal(inZone("UTC", () => clockTime("2026-12-18T00:05:59Z")), "00:05");
    assert.equal(inZone("UTC", () => clockTime("2026-12-18T09:00:00Z")), "09:00");
  });

  test("clockTime reads back what localIso wrote in the same zone", () => {
    assert.equal(inZone("Asia/Kathmandu", () => clockTime(localIso(INSTANT))), "02:29");
  });

  test("a duration under a second is shown in milliseconds", () => {
    assertShown([[0, "0ms"], [1, "1ms"], [850, "850ms"], [999, "999ms"]]);
  });

  test("a duration under a minute is shown in whole seconds", () => {
    assertShown([[1000, "1s"], [1499, "1s"], [1500, "2s"], [59_000, "59s"], [59_499, "59s"]]);
  });

  test("a duration under an hour is shown as minutes and two-digit seconds", () => {
    assertShown([[60_000, "1m 00s"], [243_000, "4m 03s"], [3_599_000, "59m 59s"], [3_599_499, "59m 59s"]]);
  });

  test("a duration of an hour or more is shown as hours and two-digit minutes", () => {
    assertShown([[3_600_000, "1h 00m"], [3_659_000, "1h 00m"], [22_320_000, "6h 12m"], [90_000_000, "25h 00m"]]);
  });

  test("a duration that rounds up to a full minute or hour is shown in the bigger unit", () => {
    assertShown([[59_500, "1m 00s"], [3_599_500, "1h 00m"]]);
  });

  test("a shift id is the local date and time of its start, down to the minute", () => {
    assert.equal(inZone("Asia/Kolkata", () => shiftIdFor(INSTANT)), "2026-12-18-0214");
    assert.equal(inZone("UTC", () => shiftIdFor(new Date("2026-01-05T03:04:59.999Z"))), "2026-01-05-0304");
  });

  test("shift ids sort in the order the shifts were started", () => {
    const starts = ["2026-01-05T03:04:00Z", "2026-01-05T03:05:00Z", "2026-01-05T10:00:00Z", "2026-09-30T23:59:00Z", "2026-10-01T00:00:00Z", "2026-12-31T23:59:00Z", "2027-01-01T00:00:00Z"];
    const ids = inZone("UTC", () => starts.map((start) => shiftIdFor(new Date(start))));
    assert.deepEqual([...ids].sort(byCodeUnits), ids);
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe("finding programs", () => {
  const fresh = scratchDirs();

  /** A new directory holding a file called `tool` with the given permissions. */
  function dirWithTool(mode: number): string {
    const dir = fresh();
    writeFileSync(join(dir, "tool"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(dir, "tool"), mode);
    return dir;
  }

  test("a program is resolved to its absolute path in the first PATH directory that has it", () => {
    const [without, first, second] = [fresh(), dirWithTool(0o755), dirWithTool(0o755)];
    const found = resolveBinary("tool", [without, first, second].join(delimiter));
    assert.equal(found, join(first, "tool"));
    assert.ok(isAbsolute(found ?? ""));
  });

  test("a file that is not executable is passed over", () => {
    const [plain, real] = [dirWithTool(0o644), dirWithTool(0o755)];
    assert.equal(resolveBinary("tool", [plain, real].join(delimiter)), join(real, "tool"));
    assert.equal(resolveBinary("tool", plain), undefined);
  });

  test("empty PATH entries are skipped: they do not stand for the current directory", () => {
    const dir = dirWithTool(0o755);
    assert.equal(resolveBinary("tool", `${delimiter}${dir}${delimiter}`), join(dir, "tool"));
    const searchPaths = ["", delimiter, `${fresh()}${delimiter}`];
    assert.deepEqual(inDir(dir, () => searchPaths.map((searchPath) => resolveBinary("tool", searchPath))), [undefined, undefined, undefined]);
  });

  test("a program that is nowhere on the PATH resolves to nothing", () => {
    assert.equal(resolveBinary("tool", [fresh(), fresh()].join(delimiter)), undefined);
    assert.equal(resolveBinary("alibi-no-such-program-anywhere"), undefined);
  });

  test("when no search path is given, the PATH of the environment is searched", () => {
    const dir = dirWithTool(0o755);
    assert.equal(withEnv("PATH", dir, () => resolveBinary("tool")), join(dir, "tool"));
  });

  test("in an environment without a PATH an unknown program still resolves to nothing", () => {
    assert.equal(withEnv("PATH", undefined, () => resolveBinary("alibi-no-such-program-anywhere")), undefined);
  });

  test("an absolute path resolves to itself when it is executable, whatever the PATH", () => {
    const tool = join(dirWithTool(0o755), "tool");
    assert.equal(resolveBinary(tool, ""), tool);
    assert.equal(resolveBinary(NODE, fresh()), NODE);
  });

  test("an absolute path that is missing or not executable resolves to nothing", () => {
    assert.equal(resolveBinary(join(fresh(), "missing")), undefined);
    assert.equal(resolveBinary(join(dirWithTool(0o644), "tool")), undefined);
  });
});

describe("running programs", { concurrency: true }, () => {
  const fresh = scratchDirs();

  test("exec reports the exit code and what the program wrote to each stream", async () => {
    const result = await runJs("process.stdout.write('to out'); process.stderr.write('to err');");
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "to out");
    assert.equal(result.stderr, "to err");
    assert.equal(result.timedOut, false);
    assert.ok(result.durationMs >= 0);
  });

  test("a program that exits non-zero is reported, not thrown", async () => {
    const result = await runJs("console.error('no luck'); process.exitCode = 3;");
    assert.equal(result.code, 3);
    assert.match(result.stderr, /no luck/);
    assert.equal(result.timedOut, false);
  });

  test("arguments reach the program exactly as given, with no shell in between", async () => {
    const proof = join(fresh(), "a-shell-was-here");
    const args = [`$(touch ${proof})`, `\`touch ${proof}\``, `; touch ${proof}`, "two words", "*", 'it\'s "quoted"', "", "line\nbreak", "-rf"];
    const result = await runJs("process.stdout.write(JSON.stringify(process.argv.slice(1)))", {}, args);
    assert.deepEqual(JSON.parse(result.stdout), args);
    assert.equal(existsSync(proof), false);
  });

  test("the program reads the given input on its standard input", async () => {
    const result = await runJs("process.stdin.pipe(process.stdout)", { input: "a brief for Tirion\nin two lines\n", timeoutMs: 20_000 });
    assert.equal(result.stdout, "a brief for Tirion\nin two lines\n");
  });

  test("without input the program finds its standard input closed, so it cannot hang waiting for some", async () => {
    const result = await runJs("let seen = 0; process.stdin.on('data', (chunk) => { seen += chunk.length; }).on('end', () => process.stdout.write(`end after ${seen}`));", { timeoutMs: 20_000 });
    assert.equal(result.stdout, "end after 0");
    assert.equal(result.timedOut, false);
  });

  test("a program that exits without reading its input still ends cleanly", async () => {
    const result = await runJs("process.exitCode = 0;", { input: "x".repeat(2_000_000) });
    assert.equal(result.code, 0);
  });

  test("the program runs in the directory it is given", async () => {
    const dir = fresh();
    const result = await runJs("process.stdout.write(process.cwd())", { cwd: dir });
    assert.equal(result.stdout, realpathSync(dir));
  });

  test("the program sees exactly the environment it is given", async () => {
    const result = await runJs("process.stdout.write(JSON.stringify([process.env.ALIBI_SEEN, process.env.PATH ?? null]))", { env: { ALIBI_SEEN: "yes" } });
    assert.deepEqual(JSON.parse(result.stdout), ["yes", null]);
  });

  test("a program given no environment of its own inherits the caller's", { skip: process.env.PATH === undefined }, async () => {
    const result = await runJs("process.stdout.write(process.env.PATH ?? '')");
    assert.equal(result.stdout, process.env.PATH);
  });

  test("a program that runs past its time limit is killed and reported as timed out, with exit code 124", async () => {
    const result = await runJs("setTimeout(() => {}, 60_000)", { timeoutMs: 100 });
    assert.equal(result.timedOut, true);
    assert.equal(result.code, 124);
    assert.ok(result.durationMs >= 90 && result.durationMs < 20_000, `took ${result.durationMs} ms`);
  });

  test("the time limit holds for a program that ignores a polite request to stop", async () => {
    const result = await runJs("process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); setTimeout(() => {}, 60_000)", { timeoutMs: 400 });
    assert.equal(result.timedOut, true);
    assert.ok(result.durationMs < 20_000, `took ${result.durationMs} ms`);
  });

  test("a program that finishes within its time limit is not marked as timed out", async () => {
    const result = await runJs("process.stdout.write('quick')", { timeoutMs: 60_000 });
    assert.deepEqual([result.code, result.stdout, result.timedOut], [0, "quick", false]);
  });

  test("a program that cannot be started is reported with exit code 127 and the reason, not thrown", async () => {
    const result = await exec(join(fresh(), "no-such-program"), ["--version"]);
    assert.equal(result.code, 127);
    assert.match(result.stderr, /ENOENT|no such file|not found/i);
    assert.equal(result.timedOut, false);
  });

  test("a program killed by a signal counts as failed, not as timed out", async () => {
    const result = await runJs("process.kill(process.pid, 'SIGKILL')");
    assert.notEqual(result.code, 0);
    assert.equal(result.timedOut, false);
  });

  test("only the end of each output stream is kept once it grows past the limit", async () => {
    const result = await runJs("process.stdout.write('0123456789abcdefghij'); process.stderr.write('ABCDEFGHIJKLMNOPQRST');", { maxOutput: 10 });
    assert.equal(result.stdout, "abcdefghij");
    assert.equal(result.stderr, "KLMNOPQRST");
  });

  test("output of exactly the limit is kept whole, one character more drops the first", async () => {
    const [atLimit, oneOver] = await Promise.all([
      runJs("process.stdout.write('0123456789')", { maxOutput: 10 }),
      runJs("process.stdout.write('0123456789a')", { maxOutput: 10 })
    ]);
    assert.equal(atLimit.stdout, "0123456789");
    assert.equal(oneOver.stdout, "123456789a");
  });

  test("by default a very long output is cut down to its end", async () => {
    const result = await runJs("process.stdout.write('x'.repeat(1_000_000) + 'THE END')");
    assert.ok(result.stdout.length < 1_000_000, `kept ${result.stdout.length} characters`);
    assert.match(result.stdout, /^x+THE END$/);
  });

  test("execOk returns what the program printed when it succeeds", async () => {
    assert.equal(await execOk(NODE, ["-e", "process.stdout.write('v1.2.3')"]), "v1.2.3");
  });

  test("execOk throws when the program fails, naming the program, its exit code and its error output", async () => {
    // The program puts its output and exit code together itself, so an echo of its arguments cannot stand in for them.
    const message = await rejectionOf(execOk(NODE, ["-e", "console.error('fatal: not a git ' + 'repository'); process.exitCode = 30 + 7;"]));
    assert.ok(message.includes(basename(NODE)), message);
    assert.match(message, /\b37\b/);
    assert.match(message, /fatal: not a git repository/);
  });

  test("execOk quotes the program's standard output when it wrote no error output", async () => {
    const message = await rejectionOf(execOk(NODE, ["-e", "console.log('nothing to ' + 'commit'); process.exitCode = 1;"]));
    assert.match(message, /nothing to commit/);
  });

  test("execOk quotes only the end of a long error output", async () => {
    const message = await rejectionOf(execOk(NODE, ["-e", "for (let n = 1; n <= 50; n += 1) console.error(`problem ${n} of ` + 50); process.exitCode = 1;"]));
    assert.match(message, /problem 50 of 50/);
    assert.doesNotMatch(message, /problem 1 of 50/);
  });

  test("execOk throws when the program cannot be started", async () => {
    const message = await rejectionOf(execOk(join(fresh(), "no-such-program"), ["status"]));
    assert.match(message, /no-such-program/);
    assert.match(message, /127/);
  });
});

describe("discreet: what is kept does not say where things live on this machine", () => {
  const fresh = scratchDirs();
  const home = homedir();

  test("the directory a program ran in is written as '.'", () => {
    const worktree = fresh();
    assert.equal(discreet(`FAIL ${worktree}/test/feed.test.js:12`, worktree), "FAIL ./test/feed.test.js:12");
    assert.equal(discreet(`cwd is ${worktree}`, worktree), "cwd is .");
  });

  test("so is the same directory as the file system resolves it", () => {
    const worktree = fresh();
    const resolved = realpathSync(worktree);
    assert.equal(discreet(`at file://${resolved}/src/a.js:3:1 and at file://${worktree}/src/b.js:4:2`, worktree), "at file://./src/a.js:3:1 and at file://./src/b.js:4:2");
  });

  test("a directory that is gone is still taken out by its name", () => {
    const gone = join(fresh(), "removed-worktree");
    assert.equal(discreet(`left in ${gone}/notes.txt`, gone), "left in ./notes.txt");
  });

  test("the home directory is written as '~', with or without a directory to call '.'", () => {
    assert.equal(discreet(`npm cache: ${home}/.npm`), "npm cache: ~/.npm");
    assert.equal(discreet(`${home}`), "~");
    assert.equal(discreet(`read ${home}/.gitconfig from ${home}/code/web/src`, join(home, "code", "web")), "read ~/.gitconfig from ./src");
  });

  test("only whole directory names are replaced: a longer name that starts the same way is left alone", () => {
    assert.equal(discreet(`${home}-backup/notes and ${home}2 and ${home}.old`), `${home}-backup/notes and ${home}2 and ${home}.old`);
    const worktree = join(fresh(), "job-1");
    assert.equal(discreet(`${worktree}0/a.js and ${worktree}/a.js`, worktree), `${worktree}0/a.js and ./a.js`);
  });

  test("every occurrence is replaced", () => {
    const worktree = fresh();
    assert.equal(discreet(`${worktree}/a ${worktree}/b\n${worktree}/c`, worktree), "./a ./b\n./c");
  });

  test("what stands before the @ of a URL is left out: a user and password, or a token alone", () => {
    assert.equal(discreet("fatal: unable to access 'https://ada:s3cr3t@git.example/acme/web.git/'"), "fatal: unable to access 'https://***@git.example/acme/web.git/'");
    assert.equal(discreet("remote: https://ghp_0123456789abcdef@github.com/acme/web"), "remote: https://***@github.com/acme/web");
    assert.equal(discreet("ssh://git@github.com/acme/web.git"), "ssh://***@github.com/acme/web.git");
  });

  test("a URL without credentials is left exactly as it is, also when an @ comes later in it", () => {
    for (const url of ["https://github.com/acme/web/pull/7", "http://127.0.0.1:9000/dashboard?id=acme_web&pullRequest=7", "https://example.org/users/@ada", "see https://sonarcloud.io/summary/new_code?id=a_b for more"]) {
      assert.equal(discreet(url), url);
    }
  });

  test("each URL in a text is treated by itself", () => {
    assert.equal(discreet("from https://a:b@one.example/x to https://two.example/y and https://c@three.example/z"), "from https://***@one.example/x to https://two.example/y and https://***@three.example/z");
  });

  test("text with none of this in it comes back unchanged, and long text stays quick", () => {
    assert.equal(discreet(""), "");
    assert.equal(discreet("tests pass (npm test, 4s)"), "tests pass (npm test, 4s)");
    const long = `${"a".repeat(200_000)}://${"b".repeat(200_000)}`;
    const started = Date.now();
    assert.equal(discreet(long), long);
    assert.ok(Date.now() - started < 2000, "a long line without credentials took too long");
  });

  test("execOk's error is discreet about the directory the program ran in", async () => {
    const dir = fresh();
    const failing = join(dir, "fails.sh");
    writeFileSync(failing, `#!/bin/sh\necho "fatal: '${dir}/worktrees/job-1' already exists" >&2\nexit 128\n`);
    chmodSync(failing, 0o755);
    const message = await rejectionOf(execOk(failing, ["worktree", "add"], { cwd: dir }));
    assert.match(message, /fatal: '\.\/worktrees\/job-1' already exists/);
    assert.equal(message.includes(dir), false, message);
  });
});

describe("lastLines", () => {
  test("the last lines of a text are returned in their order", () => {
    assert.equal(lastLines("one\ntwo\nthree\nfour\n", 2), "three\nfour");
    assert.equal(lastLines("one\ntwo\nthree\nfour", 1), "four");
  });

  test("a text with fewer lines than asked for is returned whole", () => {
    assert.equal(lastLines("one\ntwo\n", 6), "one\ntwo");
  });

  test("blank lines are left out and do not count", () => {
    assert.equal(lastLines("one\n\n\ntwo\n   \nthree\n\n\n", 2), "two\nthree");
  });

  test("trailing spaces and carriage returns are trimmed, indentation is kept", () => {
    assert.equal(lastLines("first  \r\n  indented\t\r\n", 5), "first\n  indented");
  });

  test("a text with nothing in it has no last lines", () => {
    assert.equal(lastLines("", 3), "");
    assert.equal(lastLines("\n \n\n", 3), "");
  });
});

describe("isAlive", () => {
  test("the current process is alive", () => {
    assert.equal(isAlive(process.pid), true);
  });

  test("a number that cannot be the id of one process is never alive", () => {
    for (const pid of [0, -1, -process.pid, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(isAlive(pid), false, String(pid));
  });

  test("a child process is alive while it runs and no longer once it has ended", async () => {
    const child = spawn(NODE, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
    const pid = child.pid ?? 0;
    const ended = new Promise((resolve) => child.on("exit", resolve));
    try {
      assert.equal(isAlive(pid), true);
    } finally {
      child.kill("SIGKILL");
      await ended;
    }
    assert.equal(isAlive(pid), false);
  });

  test("a process that belongs to someone else still counts as alive", { skip: process.platform === "win32" }, () => {
    assert.equal(isAlive(1), true);
  });
});
