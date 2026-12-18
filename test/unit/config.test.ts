/**
 * Configuration: how the defaults, `alibi.config.json` and the overrides of one run become a
 * single config, and what makes a config unfit for a live shift.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { configProblems, DEFAULTS, loadConfig, mergeConfig, type AlibiConfig } from "../../src/config.ts";
import { scratch, type Scratch } from "../helpers/fixtures.ts";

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

/** A config that is ready for a live shift, with `changes` merged over it. */
function ready(changes: unknown = {}): AlibiConfig {
  return mergeConfig(mergeConfig(DEFAULTS, { target: { repo: "acme/widgets" }, sonar: { projectKey: "acme_widgets" } }), changes);
}

/** Asserts that `config` has exactly one problem, and that it mentions each of `words`. */
function assertOneProblem(config: AlibiConfig, ...words: readonly RegExp[]): void {
  const problems = configProblems(config);
  assert.equal(problems.length, 1, JSON.stringify(problems));
  for (const word of words) assert.match(problems.join("\n"), word);
}

describe("mergeConfig", () => {
  const base = { name: "night", limits: { files: 4, lines: 120, paths: [".github/", "LICENSE"] }, chores: { deps: false, flaky: false } };

  test("an override replaces the values it names and leaves everything else alone", () => {
    assert.deepEqual(mergeConfig(base, { name: "day" }), { ...base, name: "day" });
  });

  test("nested sections are merged key by key, however deep", () => {
    const merged = mergeConfig({ a: { b: { c: 1, d: 2 }, e: 3 }, f: 4 }, { a: { b: { d: 20 } } });
    assert.deepEqual(merged, { a: { b: { c: 1, d: 20 }, e: 3 }, f: 4 });
  });

  test("an array in the override replaces the base array instead of adding to it", () => {
    assert.deepEqual(mergeConfig(base, { limits: { paths: ["secrets/"] } }).limits, { files: 4, lines: 120, paths: ["secrets/"] });
    assert.deepEqual(mergeConfig(base, { limits: { paths: [] } }).limits.paths, []);
  });

  test("a key the base does not have is added", () => {
    assert.deepEqual(mergeConfig({ a: 1 }, { b: { c: 2 } }), { a: 1, b: { c: 2 } });
  });

  test("an override that is undefined, or sets a key to undefined, keeps the base value", () => {
    assert.deepEqual(mergeConfig(base, undefined), base);
    assert.deepEqual(mergeConfig(base, { name: undefined, limits: { files: undefined } }), base);
  });

  test("an empty override gives a config equal to the base", () => {
    assert.deepEqual(mergeConfig(base, {}), base);
  });

  test("an override of 0, false or an empty text still replaces the base value", () => {
    assert.deepEqual(mergeConfig({ hours: 8, voice: true, bin: "gh" }, { hours: 0, voice: false, bin: "" }), { hours: 0, voice: false, bin: "" });
  });

  test("merging changes neither the base nor the override", () => {
    const override = { limits: { files: 9, paths: ["infra/"] }, extra: { deep: [1] } };
    const [baseBefore, overrideBefore] = [structuredClone(base), structuredClone(override)];
    mergeConfig(base, override);
    assert.deepEqual(base, baseBefore);
    assert.deepEqual(override, overrideBefore);
  });

  test("a __proto__ key in an override cannot reach into other objects", () => {
    const hostile: unknown = JSON.parse('{"__proto__": {"polluted": true}, "limits": {"__proto__": {"polluted": true}}}');
    mergeConfig(base, hostile);
    assert.equal("polluted" in {}, false);
    assert.equal("polluted" in base.limits, false);
  });
});

describe("the defaults", () => {
  test("out of the box only the SonarQube debt chore is switched on", () => {
    const switchedOn = Object.entries(DEFAULTS.chores).filter(([, on]) => on).map(([chore]) => chore);
    assert.deepEqual(switchedOn, ["sonar-debt"]);
  });

  test("a config is live unless it says it is a simulation", () => {
    assert.equal(DEFAULTS.mode, "live");
  });

  test("the defaults alone are not ready for a shift: the repository and the SonarQube project are missing", () => {
    const problems = configProblems(DEFAULTS);
    assert.equal(problems.length, 2, JSON.stringify(problems));
    for (const key of ["target.repo", "sonar.projectKey"]) assert.ok(problems.some((problem) => problem.includes(key)), key);
  });
});

describe("configProblems", () => {
  test("a config that names the repository and the SonarQube project is ready for a shift", () => {
    assert.deepEqual(configProblems(ready()), []);
  });

  test("target.repo must be an owner and a name with one slash between them", () => {
    for (const repo of ["", "widgets", "acme/", "/widgets", "acme/widgets/extra", "acme widgets/app", "https://github.com/acme/widgets", "acme/widgets\n"]) {
      assertOneProblem(ready({ target: { repo } }), /target\.repo/);
    }
    for (const repo of ["acme/widgets", "my-org/my.repo_1", "A/b"]) assert.deepEqual(configProblems(ready({ target: { repo } })), [], repo);
  });

  test("an empty test command is a problem", () => {
    assertOneProblem(ready({ target: { testCommand: [] } }), /target\.testCommand/);
  });

  test("the SonarQube project key is required only while the sonar-debt chore is on", () => {
    assertOneProblem(ready({ sonar: { projectKey: "" } }), /sonar\.projectKey/);
    assert.deepEqual(configProblems(ready({ sonar: { projectKey: "" }, chores: { "sonar-debt": false } })), []);
  });

  test("the law must allow at least one attempt", () => {
    assertOneProblem(ready({ law: { maxAttempts: 0 } }), /law\.maxAttempts/);
    assertOneProblem(ready({ law: { maxAttempts: -1 } }), /law\.maxAttempts/);
    assert.deepEqual(configProblems(ready({ law: { maxAttempts: 1 } })), []);
  });

  test("a shift must last longer than zero hours", () => {
    assertOneProblem(ready({ shift: { hours: 0 } }), /shift\.hours/);
    assertOneProblem(ready({ shift: { hours: -2 } }), /shift\.hours/);
    assert.deepEqual(configProblems(ready({ shift: { hours: 0.25 } })), []);
  });

  test("an empty model spec is a problem", () => {
    assertOneProblem(ready({ model: { spec: "" } }), /model\.spec/);
  });

  test("every problem is reported at once", () => {
    const broken = ready({ target: { repo: "nowhere", testCommand: [] }, sonar: { projectKey: "" }, law: { maxAttempts: 0 }, shift: { hours: 0 }, model: { spec: "" } });
    const problems = configProblems(broken);
    assert.equal(problems.length, 6, JSON.stringify(problems));
    for (const key of ["target.repo", "target.testCommand", "sonar.projectKey", "law.maxAttempts", "shift.hours", "model.spec"]) {
      assert.ok(problems.some((problem) => problem.includes(key)), key);
    }
  });
});

describe("loadConfig", () => {
  const fresh = scratchDirs();

  /** A new working directory in which each given file holds its value as JSON. */
  function projectWith(files: Readonly<Record<string, unknown>> = {}): string {
    const cwd = fresh();
    for (const [name, value] of Object.entries(files)) writeFileSync(join(cwd, name), JSON.stringify(value));
    return cwd;
  }

  /** What stands between the config found in `cwd` and a shift: its problems, or that it cannot be loaded at all. */
  function obstacles(cwd: string): string[] {
    try {
      return configProblems(loadConfig(cwd));
    } catch {
      return ["the config cannot be loaded"];
    }
  }

  test("without a config file the defaults apply, with their paths resolved against the working directory", () => {
    const cwd = projectWith();
    const expected: AlibiConfig = {
      ...DEFAULTS,
      target: { ...DEFAULTS.target, path: cwd },
      shift: { ...DEFAULTS.shift, runsDir: join(cwd, "runs"), stateDir: join(cwd, ".alibi") }
    };
    assert.deepEqual(loadConfig(cwd), expected);
  });

  test("values in alibi.config.json are merged over the defaults, section by section", () => {
    const cwd = projectWith({ "alibi.config.json": { target: { repo: "acme/widgets" }, law: { maxChangedFiles: 2, protectedPaths: ["infra/"] }, chores: { deps: true } } });
    const config = loadConfig(cwd);
    assert.equal(config.target.repo, "acme/widgets");
    assert.equal(config.target.defaultBranch, DEFAULTS.target.defaultBranch);
    assert.deepEqual(config.law, { ...DEFAULTS.law, maxChangedFiles: 2, protectedPaths: ["infra/"] });
    assert.deepEqual(config.chores, { ...DEFAULTS.chores, deps: true });
    assert.deepEqual(config.sonar, DEFAULTS.sonar);
  });

  test("relative paths in the file are resolved against the working directory and absolute ones are kept", () => {
    const elsewhere = fresh();
    const cwd = projectWith({ "alibi.config.json": { target: { path: "checkouts/widgets" }, shift: { runsDir: "night/runs", stateDir: join(elsewhere, "state") } } });
    const config = loadConfig(cwd);
    assert.equal(config.target.path, join(cwd, "checkouts", "widgets"));
    assert.equal(config.shift.runsDir, join(cwd, "night", "runs"));
    assert.equal(config.shift.stateDir, join(elsewhere, "state"));
  });

  test("another config file can be named, relative to the working directory or by absolute path", () => {
    const outside = join(fresh(), "outside.json");
    writeFileSync(outside, JSON.stringify({ target: { repo: "acme/absolute" } }));
    const cwd = projectWith({ "alibi.config.json": { target: { repo: "acme/default" } }, "night.json": { target: { repo: "acme/relative" } } });
    assert.equal(loadConfig(cwd).target.repo, "acme/default");
    assert.equal(loadConfig(cwd, "night.json").target.repo, "acme/relative");
    assert.equal(loadConfig(cwd, outside).target.repo, "acme/absolute");
  });

  test("overrides win over the file, and the file wins over the defaults", () => {
    const cwd = projectWith({ "alibi.config.json": { shift: { hours: 6, patrolMinutes: 5 } } });
    const config = loadConfig(cwd, "alibi.config.json", { shift: { hours: 2 } });
    assert.equal(config.shift.hours, 2);
    assert.equal(config.shift.patrolMinutes, 5);
    assert.equal(config.shift.heartbeatMinutes, DEFAULTS.shift.heartbeatMinutes);
  });

  test("a relative path given as an override is resolved like one from the file", () => {
    const cwd = projectWith();
    assert.equal(loadConfig(cwd, "alibi.config.json", { shift: { runsDir: "tonight" } }).shift.runsDir, join(cwd, "tonight"));
  });

  test("a config file that cannot be parsed never yields a config that looks ready for a shift", () => {
    const cwd = fresh();
    writeFileSync(join(cwd, "alibi.config.json"), '{ "target": { "repo": "acme/widgets" }, "sonar": { "projectKey": "acme_widgets" }, }');
    assert.notDeepEqual(obstacles(cwd), []);
    writeFileSync(join(cwd, "alibi.config.json"), '{ "target": { "repo": "acme/wid');
    assert.notDeepEqual(obstacles(cwd), []);
  });

  test("loading configs leaves the defaults as they were", () => {
    const untouched = structuredClone(DEFAULTS);
    const cwd = projectWith({ "alibi.config.json": { law: { protectedPaths: ["infra/"], maxAttempts: 5 }, tirion: { passEnv: [] }, extra: { anything: true } } });
    loadConfig(cwd, "alibi.config.json", { shift: { hours: 1 }, chores: { triage: true } });
    assert.deepEqual(DEFAULTS, untouched);
  });
});
