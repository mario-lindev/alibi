/**
 * Housekeeping around a shift: the exit codes the crew and its supervisor agree on, where a shift
 * lives on disk, the key for Omega's stores, the pull-the-plug drill, and the lessons the crew
 * keeps from one night to the next. Everything is written in scratch directories, and no function
 * here is given the real environment to change.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { after, before, describe, test } from "node:test";
import { FileMemoryStore } from "@future-agi/omega-memory";
import { DEFAULTS, mergeConfig, type AlibiConfig } from "../../src/config.ts";
import { Ledger } from "../../src/ledger/ledger.ts";
import { Chaos } from "../../src/shift/chaos.ts";
import { CannotStart, EXIT_CANNOT_START, EXIT_DONE, EXIT_PAUSED } from "../../src/shift/exit.ts";
import { newRunDir, pickRun, runDirs, unfinishedRun, workDirFor } from "../../src/shift/layout.ts";
import { Lessons, type Lesson } from "../../src/shift/lessons.ts";
import { ensureStoreKey } from "../../src/shift/storekey.ts";
import { shiftIdFor } from "../../src/util/clock.ts";
import { scratch, steppingClock, type Scratch } from "../helpers/fixtures.ts";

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

describe("exit codes", () => {
  test("the crew and its supervisor agree on 0 for a finished shift, 2 for cannot start and 75 for paused", () => {
    assert.deepEqual({ EXIT_DONE, EXIT_CANNOT_START, EXIT_PAUSED }, { EXIT_DONE: 0, EXIT_CANNOT_START: 2, EXIT_PAUSED: 75 });
  });

  test("CannotStart is an error that says what to fix and can be told apart from any other error", () => {
    const error = new CannotStart("Tirion (tirion) was not found. Install it or point the config at it.");
    assert.ok(error instanceof Error);
    assert.match(error.message, /Tirion .* was not found/);
    assert.equal(new Error("something else broke") instanceof CannotStart, false);
  });
});

describe("where a shift lives on disk", () => {
  const fresh = scratchDirs();
  const OPENING = new Date("2026-12-18T02:14:07.000Z");

  function configFor(runsDir: string, stateDir = join(runsDir, "state")): AlibiConfig {
    return mergeConfig(DEFAULTS, { shift: { runsDir, stateDir } });
  }

  /** Creates the shift folder `dir` with one receipt of each given kind in its ledger, and returns `dir`. */
  function shiftAt(dir: string, ...kinds: readonly string[]): string {
    const ledger = new Ledger(dir, basename(dir), steppingClock());
    for (const kind of kinds) ledger.note("foreman", kind, kind);
    return dir;
  }

  test("a shift's working state lives under the state directory, in a folder named after the shift", () => {
    const config = configFor("/srv/alibi/runs", "/srv/alibi/state");
    const expected = join("/srv/alibi/state", "shifts", "2026-12-18-0214");
    assert.equal(workDirFor(config, "/srv/alibi/runs/2026-12-18-0214"), expected);
    assert.equal(workDirFor(config, "/srv/alibi/runs/2026-12-18-0214/"), expected);
  });

  test("a runs directory that does not exist yet has no shifts", () => {
    assert.deepEqual(runDirs(join(fresh(), "runs")), []);
  });

  test("only folders that hold a ledger count as shifts", () => {
    const runs = fresh();
    const shift = shiftAt(join(runs, "2026-12-18-0214"), "shift.opened");
    mkdirSync(join(runs, "2026-12-19-0100"));
    writeFileSync(join(runs, "notes.txt"), "not a shift");
    assert.deepEqual(runDirs(runs), [shift]);
  });

  test("shifts are listed oldest first, whatever order their folders were made in", () => {
    const runs = fresh();
    for (const id of ["2026-12-18-0214", "2026-12-17-2300", "2027-01-01-0000", "2026-12-18-0100"]) shiftAt(join(runs, id), "shift.opened");
    const oldestFirst = ["2026-12-17-2300", "2026-12-18-0100", "2026-12-18-0214", "2027-01-01-0000"];
    assert.deepEqual(runDirs(runs), oldestFirst.map((id) => join(runs, id)));
  });

  test("there is no shift to carry on with before the first one has started", () => {
    assert.equal(unfinishedRun(join(fresh(), "runs")), undefined);
    assert.equal(unfinishedRun(fresh()), undefined);
  });

  test("the newest shift is the one to carry on with until its morning report is written", () => {
    const runs = fresh();
    shiftAt(join(runs, "2026-12-17-0200"), "shift.opened", "shift.closed", "report.written");
    const tonight = shiftAt(join(runs, "2026-12-18-0200"), "shift.opened", "plan.done");
    assert.equal(unfinishedRun(runs), tonight);
  });

  test("a shift that is closed but not yet reported is still unfinished", () => {
    const runs = fresh();
    const tonight = shiftAt(join(runs, "2026-12-18-0200"), "shift.opened", "shift.closed");
    assert.equal(unfinishedRun(runs), tonight);
  });

  test("a shift whose ledger is still empty is unfinished", () => {
    const runs = fresh();
    const tonight = join(runs, "2026-12-18-0200");
    mkdirSync(tonight);
    writeFileSync(join(tonight, "ledger.jsonl"), "");
    assert.equal(unfinishedRun(runs), tonight);
  });

  test("once the newest shift has its morning report there is nothing to carry on with", () => {
    const runs = fresh();
    shiftAt(join(runs, "2026-12-18-0200"), "shift.opened", "shift.closed", "report.written");
    assert.equal(unfinishedRun(runs), undefined);
  });

  test("an older shift that never finished is not picked up again once a newer one is done", () => {
    const runs = fresh();
    shiftAt(join(runs, "2026-12-16-0200"), "shift.opened");
    shiftAt(join(runs, "2026-12-18-0200"), "shift.opened", "shift.closed", "report.written");
    assert.equal(unfinishedRun(runs), undefined);
  });

  test("without a name the newest shift is picked, and nothing when there is none", () => {
    const runs = fresh();
    assert.equal(pickRun(configFor(runs), undefined), undefined);
    shiftAt(join(runs, "2026-12-17-0200"), "shift.opened");
    const newest = shiftAt(join(runs, "2026-12-18-0200"), "shift.opened");
    assert.equal(pickRun(configFor(runs), undefined), newest);
  });

  test("a shift can be named by its id, finished or not", () => {
    const runs = fresh();
    const older = shiftAt(join(runs, "2026-12-17-0200"), "shift.opened", "report.written");
    const newer = shiftAt(join(runs, "2026-12-18-0200"), "shift.opened");
    assert.equal(pickRun(configFor(runs), "2026-12-17-0200"), older);
    assert.equal(pickRun(configFor(runs), "2026-12-18-0200"), newer);
  });

  test("a shift can be named by its path, absolute or relative to the current directory", () => {
    const copied = shiftAt(join(fresh(), "a-shift-from-elsewhere"), "shift.opened");
    const config = configFor(fresh());
    assert.equal(pickRun(config, copied), copied);
    assert.equal(pickRun(config, relative(process.cwd(), copied)), copied);
  });

  test("a name that matches no shift picks nothing", () => {
    const runs = fresh();
    shiftAt(join(runs, "2026-12-18-0200"), "shift.opened");
    mkdirSync(join(runs, "2026-12-19-0200"));
    const config = configFor(runs);
    assert.equal(pickRun(config, "2026-12-01-0200"), undefined);
    assert.equal(pickRun(config, "2026-12-19-0200"), undefined, "a folder without a ledger, named by id");
    assert.equal(pickRun(config, join(runs, "2026-12-19-0200")), undefined, "a folder without a ledger, named by path");
  });

  test("a new shift gets a folder in the runs directory, named after the minute it opens", () => {
    const runs = join(fresh(), "runs");
    assert.equal(newRunDir(runs, OPENING), join(runs, shiftIdFor(OPENING)));
    assert.equal(existsSync(runs), false, "choosing a folder creates nothing");
  });

  test("a second and a third shift opening in the same minute get folders of their own", () => {
    const runs = fresh();
    const first = shiftAt(newRunDir(runs, OPENING), "shift.opened");
    assert.equal(newRunDir(runs, OPENING), `${first}-2`);
    shiftAt(`${first}-2`, "shift.opened");
    assert.equal(newRunDir(runs, OPENING), `${first}-3`);
  });

  test("a folder that holds no ledger yet is not taken", () => {
    const runs = fresh();
    mkdirSync(join(runs, shiftIdFor(OPENING)));
    assert.equal(newRunDir(runs, OPENING), join(runs, shiftIdFor(OPENING)));
  });

  test("shifts opened in the same minute, and one opened a minute later, list in the order they were opened", () => {
    const runs = fresh();
    const aMinuteLater = new Date(OPENING.getTime() + 60_000);
    const opened = [OPENING, OPENING, OPENING, aMinuteLater].map((now) => shiftAt(newRunDir(runs, now), "shift.opened"));
    assert.deepEqual(runDirs(runs), opened);
    assert.equal(unfinishedRun(runs), opened.at(-1));
  });
});

describe("the key for Omega's stores", () => {
  const fresh = scratchDirs();
  const cannotLockFolders = process.platform === "win32" || process.getuid?.() === 0;

  /** 32 bytes in either form Omega accepts as a store key: base64, or 64 hex characters. */
  const KEY_OF_32_BYTES = /^(?:[0-9a-fA-F]{64}|[A-Za-z0-9+/_-]{43}=?)$/;

  function keyFile(stateDir: string): string {
    return join(stateDir, "store.key");
  }

  test("a key the operator set is respected: none is created and theirs is left alone", () => {
    const stateDir = join(fresh(), "state");
    const env: NodeJS.ProcessEnv = { OMEGA_STORE_KEY: "the-operators-own-key" };
    assert.equal(ensureStoreKey(stateDir, env), "operator");
    assert.equal(env.OMEGA_STORE_KEY, "the-operators-own-key");
    assert.equal(existsSync(keyFile(stateDir)), false);
  });

  test("with store encryption switched off no key is created", () => {
    for (const setting of ["off", "OFF", " Off "]) {
      const stateDir = join(fresh(), "state");
      const env: NodeJS.ProcessEnv = { OMEGA_STORE_ENCRYPTION: setting };
      assert.equal(ensureStoreKey(stateDir, env), "operator", setting);
      assert.equal(env.OMEGA_STORE_KEY, undefined, setting);
      assert.equal(existsSync(keyFile(stateDir)), false, setting);
    }
  });

  test("the first shift creates a random 32-byte key next to the working state and hands it to Omega", () => {
    const stateDir = join(fresh(), "not", "there", "yet");
    const env: NodeJS.ProcessEnv = {};
    assert.equal(ensureStoreKey(stateDir, env), "project");
    const key = env.OMEGA_STORE_KEY ?? "";
    assert.match(key, KEY_OF_32_BYTES);
    assert.equal(readFileSync(keyFile(stateDir), "utf8").trim(), key);
  });

  test("the key file can be read and written by its owner only", { skip: process.platform === "win32" }, () => {
    const stateDir = fresh();
    ensureStoreKey(stateDir, {});
    assert.equal(statSync(keyFile(stateDir)).mode & 0o777, 0o600);
  });

  test("later shifts use the key that is already there and leave the file as it is", () => {
    const stateDir = fresh();
    const first: NodeJS.ProcessEnv = {};
    const later: NodeJS.ProcessEnv = {};
    ensureStoreKey(stateDir, first);
    const onDisk = readFileSync(keyFile(stateDir), "utf8");
    assert.equal(ensureStoreKey(stateDir, later), "project");
    assert.equal(later.OMEGA_STORE_KEY, first.OMEGA_STORE_KEY);
    assert.equal(readFileSync(keyFile(stateDir), "utf8"), onDisk);
  });

  test("a blank OMEGA_STORE_KEY counts as not set", () => {
    const stateDir = fresh();
    const env: NodeJS.ProcessEnv = { OMEGA_STORE_KEY: "   " };
    assert.equal(ensureStoreKey(stateDir, env), "project");
    assert.match(env.OMEGA_STORE_KEY ?? "", KEY_OF_32_BYTES);
    assert.equal(env.OMEGA_STORE_KEY, readFileSync(keyFile(stateDir), "utf8").trim());
  });

  test("an encryption setting other than off does not stand in for a key", () => {
    const env: NodeJS.ProcessEnv = { OMEGA_STORE_ENCRYPTION: "on" };
    assert.equal(ensureStoreKey(fresh(), env), "project");
    assert.match(env.OMEGA_STORE_KEY ?? "", KEY_OF_32_BYTES);
  });

  test("every project gets a key of its own", () => {
    const one: NodeJS.ProcessEnv = {};
    const other: NodeJS.ProcessEnv = {};
    ensureStoreKey(fresh(), one);
    ensureStoreKey(fresh(), other);
    assert.notEqual(one.OMEGA_STORE_KEY, other.OMEGA_STORE_KEY);
  });

  test("unless told otherwise, the key goes into the environment of the process that asked", () => {
    const stateDir = fresh();
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", KEY_SEEKER, stateDir], { env: {}, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), ["project", readFileSync(keyFile(stateDir), "utf8").trim()]);
  });

  test("when the key cannot be stored the crew gets an error, not a shift without a key", { skip: cannotLockFolders }, () => {
    const stateDir = fresh();
    const env: NodeJS.ProcessEnv = {};
    chmodSync(stateDir, 0o500);
    try {
      assert.throws(() => ensureStoreKey(stateDir, env));
      assert.equal(env.OMEGA_STORE_KEY, undefined);
    } finally {
      chmodSync(stateDir, 0o700);
    }
  });
});

/** A program that asks for the store key of the state directory on its command line without naming an environment, then prints what it got. */
const KEY_SEEKER = `
import { ensureStoreKey } from ${JSON.stringify(new URL("../../src/shift/storekey.ts", import.meta.url).href)};
const source = ensureStoreKey(process.argv[1]);
process.stdout.write(JSON.stringify([source, process.env.OMEGA_STORE_KEY ?? null]));
`;

/** A stand-in crew: reaches each point named on its command line in turn and logs every point it got past. */
const STAND_IN_CREW = `
import { appendFileSync } from "node:fs";
import { Chaos } from ${JSON.stringify(new URL("../../src/shift/chaos.ts", import.meta.url).href)};
const [armed, marker, log, ...points] = process.argv.slice(1);
const chaos = new Chaos(armed, marker);
for (const point of points) {
  chaos.reach(point);
  appendFileSync(log, point + "\\n");
}
`;

describe("the pull-the-plug drill", () => {
  const fresh = scratchDirs();

  function markerIn(dir: string): string {
    return join(dir, "chaos.fired");
  }

  /** Runs the stand-in crew in a process of its own, with its marker in `dir`: how it ended and which points it got past. */
  function drill(dir: string, armed: string, points: readonly string[]): { signal: string | null; code: number | null; passed: string[] } {
    const log = join(dir, "passed.log");
    rmSync(log, { force: true });
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", STAND_IN_CREW, armed, markerIn(dir), log, ...points], { stdio: ["ignore", "ignore", "inherit"] });
    const passed = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((point) => point !== "") : [];
    return { signal: run.signal, code: run.status, passed };
  }

  test("a drill with no point set is never armed, and reaching any point is harmless", () => {
    const marker = markerIn(fresh());
    for (const point of [undefined, ""]) {
      const chaos = new Chaos(point, marker);
      assert.equal(chaos.armed, false);
      chaos.reach("step:gate");
    }
    assert.equal(existsSync(marker), false);
  });

  test("an armed drill lets every point but its own pass", () => {
    const dir = fresh();
    const points = ["step:prepare", "effect:pr:open", "step:", "gate", "after:step:gate"];
    assert.equal(new Chaos("step:gate", markerIn(dir)).armed, true);
    const run = drill(dir, "step:gate", points);
    assert.deepEqual([run.signal, run.code], [null, 0]);
    assert.deepEqual(run.passed, points);
    assert.equal(existsSync(markerIn(dir)), false);
  });

  test("a drill that has already fired is disarmed and lets its own point pass", () => {
    const marker = markerIn(fresh());
    writeFileSync(marker, "step:gate\n");
    const chaos = new Chaos("step:gate", marker);
    assert.equal(chaos.armed, false);
    chaos.reach("step:gate");
    assert.equal(readFileSync(marker, "utf8"), "step:gate\n");
  });

  test("reaching the armed point kills the process on the spot with SIGKILL, and only the first time", () => {
    const dir = fresh();
    const points = ["step:prepare", "step:gate", "step:rule"];
    const first = drill(dir, "step:gate", points);
    assert.equal(first.signal, "SIGKILL");
    assert.deepEqual(first.passed, ["step:prepare"]);
    const restarted = drill(dir, "step:gate", points);
    assert.deepEqual([restarted.signal, restarted.code], [null, 0]);
    assert.deepEqual(restarted.passed, points);
  });

  test("the drill fires at any point that starts with the armed one, and its marker says which point that was", () => {
    const dir = fresh();
    const run = drill(dir, "effect:pr", ["step:submit", "effect:pr:open:sd-1a2b3c4d", "step:gate"]);
    assert.equal(run.signal, "SIGKILL");
    assert.deepEqual(run.passed, ["step:submit"]);
    assert.match(readFileSync(markerIn(dir), "utf8"), /^effect:pr:open:sd-1a2b3c4d\s*$/);
  });
});

describe("lessons from one night to the next", () => {
  const fresh = scratchDirs();
  const DAY = 86_400_000;
  const PARKED: Lesson = { candidate: "sonar-debt:AZk3", outcome: "parked", reason: "the tests kept failing", at: "2026-12-10T02:30:00.000Z" };
  const FAILED: Lesson = { candidate: "deps:left-pad", outcome: "failed", reason: "the crew hit an error", at: "2026-12-16T23:15:00.000Z" };
  let lessons: Lessons;

  before(async () => {
    lessons = new Lessons(join(fresh(), "state", "lessons.json"));
    await lessons.learn(PARKED);
    await lessons.learn(FAILED);
  });

  /** The moment `ms` milliseconds after `lesson` was learned. */
  function since(lesson: Lesson, ms: number): Date {
    return new Date(Date.parse(lesson.at) + ms);
  }

  /** The lessons sorted by candidate, so that the order they are stored in does not matter. */
  function sorted(found: readonly Lesson[]): Lesson[] {
    return [...found].sort((a, b) => (a.candidate < b.candidate ? -1 : 1));
  }

  test("a crew that has learned nothing remembers nothing and leaves no candidate alone", async () => {
    const blank = new Lessons(join(fresh(), "lessons.json"));
    assert.deepEqual(await blank.all(), []);
    assert.equal((await blank.cooling(new Date("2026-12-18T02:00:00.000Z"), 7)).size, 0);
  });

  test("every lesson learned is remembered as it was given", async () => {
    assert.deepEqual(sorted(await lessons.all()), sorted([PARKED, FAILED]));
  });

  test("lessons outlive the crew that learned them, in a state directory that did not exist before", async () => {
    const path = join(fresh(), "not", "there", "yet", "lessons.json");
    await new Lessons(path).learn(PARKED);
    const nextNight = new Lessons(path);
    assert.deepEqual(await nextNight.all(), [PARKED]);
    assert.ok((await nextNight.cooling(since(PARKED, DAY), 7)).has(PARKED.candidate));
  });

  test("a candidate is left alone from the moment its lesson is learned", async () => {
    assert.ok((await lessons.cooling(since(PARKED, 0), 7)).has(PARKED.candidate));
  });

  test("a candidate is left alone up to the last moment of its cooldown and is free exactly when it ends", async () => {
    assert.ok((await lessons.cooling(since(PARKED, 7 * DAY - 1), 7)).has(PARKED.candidate));
    assert.equal((await lessons.cooling(since(PARKED, 7 * DAY), 7)).has(PARKED.candidate), false);
  });

  test("the cooldown lasts as many nights as asked for", async () => {
    const twoDaysOn = since(PARKED, 2 * DAY);
    assert.equal((await lessons.cooling(twoDaysOn, 2)).has(PARKED.candidate), false);
    assert.ok((await lessons.cooling(twoDaysOn, 3)).has(PARKED.candidate));
  });

  test("a cooldown of zero nights leaves no candidate alone", async () => {
    assert.equal((await lessons.cooling(since(FAILED, 0), 0)).size, 0);
  });

  test("each candidate cools down on its own clock, and a candidate without a lesson is never held", async () => {
    const held = await lessons.cooling(new Date("2026-12-17T12:00:00.000Z"), 7);
    assert.deepEqual([...held.keys()], [FAILED.candidate]);
  });

  test("the reason for leaving a candidate alone names the outcome, the day and what went wrong", async () => {
    const reason = (await lessons.cooling(since(PARKED, DAY), 7)).get(PARKED.candidate) ?? "";
    assert.match(reason, /parked/);
    assert.match(reason, /2026-12-10/);
    assert.match(reason, /the tests kept failing/);
  });

  test("a newer lesson about the same candidate starts its cooldown again", async () => {
    const again = new Lessons(join(fresh(), "lessons.json"));
    await again.learn(PARKED);
    await again.learn({ ...PARKED, outcome: "skipped", reason: "Counsel said no", at: "2026-12-20T02:30:00.000Z" });
    const reason = (await again.cooling(new Date("2026-12-21T02:30:00.000Z"), 7)).get(PARKED.candidate) ?? "";
    assert.match(reason, /skipped/);
    assert.match(reason, /2026-12-20/);
  });

  test("records in the memory store that are not lessons are ignored", async () => {
    const path = join(fresh(), "lessons.json");
    const store = new FileMemoryStore(path);
    const note: Parameters<FileMemoryStore["put"]>[0] = { kind: "semantic", scope: "workspace", workspaceId: "someone-else", content: "the build is slow on Mondays", tags: [], importance: 0.5 };
    await store.put(note);
    await store.put({ ...note, metadata: { candidate: "sonar-debt:no-time" } });
    await store.put({ ...note, metadata: { at: "2026-12-16T00:00:00.000Z" } });
    const mixed = new Lessons(path);
    await mixed.learn(FAILED);
    assert.deepEqual(await mixed.all(), [FAILED]);
    assert.deepEqual([...(await mixed.cooling(since(FAILED, DAY), 7)).keys()], [FAILED.candidate]);
  });
});
