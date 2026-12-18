/**
 * `alibi doctor`: the checks that tell a team, before it goes home, whether a shift can run. They
 * are run here against the simulated world, and against a small setup built for the test in which
 * one thing at a time is missing or broken. Whatever the doctor finds, it never shows a token.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { SimWorld } from "../../sim/world.ts";
import { configProblems, DEFAULTS, mergeConfig, type AlibiConfig } from "../../src/config.ts";
import { runChecks, type DoctorCheck } from "../../src/doctor.ts";
import { execOk } from "../../src/util/exec.ts";
import { scratch, type Scratch } from "../helpers/fixtures.ts";
import { closeSim, simWorld } from "../helpers/world.ts";

/** How to recognise each check by its name, whatever its exact wording. */
const CHECK = { node: /^node/i, git: /^git$/i, tirion: /^tirion$/i, target: /target/i, push: /push/i, github: /github/i, sonar: /sonarqube/i, model: /model/i, config: /config/i };

const TOKEN_ENV = "ALIBI_TEST_SONAR_TOKEN";
const SONAR_TOKEN = "alibi-test-sonar-token-5ecr3t";
const GH_TOKEN_ENV = "ALIBI_TEST_GH_TOKEN";
const GH_TOKEN = "alibi-test-gh-token-5ecr3t";

/** The one check whose name matches; fails the test when there is none, or more than one. */
function checkOf(checks: readonly DoctorCheck[], name: RegExp): DoctorCheck {
  const [found, ...others] = checks.filter((check) => name.test(check.name));
  assert.ok(found !== undefined && others.length === 0, `not exactly one check matches ${name} among: ${checks.map((check) => check.name).join(", ")}`);
  return found;
}

const hasCheck = (checks: readonly DoctorCheck[], name: RegExp): boolean => checks.some((check) => name.test(check.name));

/** Everything the doctor would print for these checks. */
const printed = (checks: readonly DoctorCheck[]): string => checks.map((check) => `${check.level} ${check.name}: ${check.detail}`).join("\n");

/** Runs `body` with these environment variables set, and puts the environment back afterwards. */
async function withEnv<T>(vars: Readonly<Record<string, string>>, body: () => Promise<T>): Promise<T> {
  const earlier = Object.keys(vars).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, vars);
  try {
    return await body();
  } finally {
    for (const [name, value] of earlier) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** `text` as one word of a shell command line. */
function shellQuote(text: string): string {
  const escaped = text.replaceAll("'", String.raw`'\''`);
  return `'${escaped}'`;
}

/** Writes an executable shell script and returns its path. */
function shellScript(path: string, lines: readonly string[]): string {
  writeFileSync(path, ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(path, 0o755);
  return path;
}

interface GateServer {
  readonly url: string;
  /** The `authorization` header of every request so far. */
  readonly credentials: Array<string | undefined>;
  close(): Promise<void>;
}

/**
 * A SonarQube on 127.0.0.1 that reports `status` for the quality gate. With `token` it turns away
 * whoever does not send it; with the status `DOWN` it hangs up on everyone.
 */
async function gateServer(status: string, token?: string): Promise<GateServer> {
  const credentials: Array<string | undefined> = [];
  const server = createServer((request, response) => {
    credentials.push(request.headers.authorization);
    if (status === "DOWN") {
      request.socket.destroy();
      return;
    }
    const admitted = token === undefined || request.headers.authorization === `Bearer ${token}`;
    response.writeHead(admitted ? 200 : 401, { "content-type": "application/json" });
    response.end(JSON.stringify(admitted ? { projectStatus: { status } } : { errors: [{ msg: "Insufficient privileges" }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object", "the stand-in SonarQube is not listening");
  return {
    url: `http://127.0.0.1:${address.port}`,
    credentials,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  };
}

describe("runChecks, in the simulated world", () => {
  let sim: SimWorld;
  let checks: DoctorCheck[];

  before(async () => {
    sim = await simWorld();
    checks = await runChecks(sim.config, { deep: false });
  });
  after(() => closeSim(sim));

  test("the running Node is new enough and is named by its version", () => {
    const node = checkOf(checks, CHECK.node);
    assert.equal(node.level, "ok");
    assert.ok(node.detail.includes(process.versions.node));
  });

  test("git is found and answers with its version", () => {
    const git = checkOf(checks, CHECK.git);
    assert.equal(git.level, "ok");
    assert.match(git.detail, /git version \d+\.\d+/);
  });

  test("the target repository is a clone with an origin, and both are named", () => {
    const target = checkOf(checks, CHECK.target);
    assert.equal(target.level, "ok");
    assert.ok(target.detail.includes(sim.config.target.path));
    assert.ok(target.detail.includes(join(sim.dir, "remote.git")));
  });

  test("the SonarQube project can be read, and its quality gate on the main branch is reported", () => {
    const sonar = checkOf(checks, CHECK.sonar);
    assert.equal(sonar.level, "ok");
    assert.ok(sonar.detail.includes(sim.config.sonar.projectKey));
    assert.ok(sonar.detail.includes(sim.config.sonar.hostUrl));
    assert.match(sonar.detail, /quality gate on main is (OK|ERROR|NONE)\b/);
  });

  test("the stand-in Tirion is found", () => {
    assert.notEqual(checkOf(checks, CHECK.tirion).level, "fail");
  });

  test("the simulated world's configuration has no problems", () => {
    assert.equal(hasCheck(checks, CHECK.config), false);
  });

  test("without --deep the model is not checked, and the doctor says how to check it", () => {
    const model = checkOf(checks, CHECK.model);
    assert.equal(model.level, "warn");
    assert.match(model.detail, /not checked/i);
    assert.match(model.detail, /alibi doctor --deep/);
  });

  test("every check has a name of its own and something to say", () => {
    assert.equal(new Set(checks.map((check) => check.name)).size, checks.length);
    for (const check of checks) {
      assert.notEqual(check.detail.trim(), "", check.name);
      assert.ok(["ok", "warn", "fail"].includes(check.level), check.name);
    }
  });

  test("with --deep Tirion is asked a question, and its answer proves a model is connected", async () => {
    const model = checkOf(await runChecks(sim.config, { deep: true }), CHECK.model);
    assert.equal(model.level, "ok");
    assert.match(model.detail, /answered/i);
    assert.match(model.detail, /model is connected/i);
  });
});

describe("runChecks, on a setup built for the test", () => {
  let work: Scratch;
  let sonar: GateServer;
  let guarded: GateServer;
  let down: GateServer;
  let healthy: AlibiConfig;
  let bin: { gh: string; ghSignedOut: string; tirion: string; tirionOffline: string; tirionRefused: string; tirionOld: string; tirionSilent: string };

  /** What the answering stand-in Tirion recorded about its last question: where it ran, its arguments, the prompt. */
  const asked = (what: "cwd" | "args" | "stdin"): string => readFileSync(join(work.dir, `tirion-${what}.txt`), "utf8").trim();

  before(async () => {
    work = scratch();
    const recorded = (what: string): string => shellQuote(join(work.dir, `tirion-${what}.txt`));
    const version = ['if [ "$1" = "--version" ]; then echo "tirion 9.9.9"; exit 0; fi'];
    mkdirSync(join(work.dir, "bin"));
    bin = {
      gh: shellScript(join(work.dir, "bin", "gh"), [
        `echo "github.com: logged in as night-shift (token \${${GH_TOKEN_ENV}:-none})"`,
        `echo "token: \${${GH_TOKEN_ENV}:-none}" >&2`,
        '[ "$1" = "auth" ] && [ "$2" = "status" ] && exit 0',
        "exit 2"
      ]),
      ghSignedOut: shellScript(join(work.dir, "bin", "gh-signed-out"), [`echo "You are not logged into any GitHub hosts (token \${${GH_TOKEN_ENV}:-none})" >&2`, "exit 1"]),
      tirion: shellScript(join(work.dir, "bin", "tirion"), [
        ...version,
        `pwd > ${recorded("cwd")}`,
        `echo "$@" > ${recorded("args")}`,
        `cat > ${recorded("stdin")}`,
        "while [ $# -gt 1 ]; do",
        `  if [ "$1" = "--result-file" ]; then printf '%s' '{"exit_code":0,"final_text":"OK"}' > "$2"; fi`,
        "  shift",
        "done",
        "exit 0"
      ]),
      tirionOffline: shellScript(join(work.dir, "bin", "tirion-offline"), [
        ...version,
        "cat > /dev/null",
        'echo "starting up" >&2',
        `echo "error: no model is connected (SonarQube token seen: \${${TOKEN_ENV}:-none})" >&2`,
        "exit 1"
      ]),
      tirionRefused: shellScript(join(work.dir, "bin", "tirion-refused"), [...version, "cat > /dev/null", 'echo "error: the model provider refused the key"', "exit 1"]),
      tirionOld: shellScript(join(work.dir, "bin", "tirion-old"), ['echo "error: unknown flag --version" >&2', "exit 2"]),
      tirionSilent: shellScript(join(work.dir, "bin", "tirion-silent"), ["exit 0"])
    };
    await execOk("git", ["init", "--quiet", "--bare", join(work.dir, "origin.git")]);
    await execOk("git", ["clone", "--quiet", join(work.dir, "origin.git"), join(work.dir, "target")]);
    const firstCommit = ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "--allow-empty", "-m", "first"];
    await execOk("git", ["-C", join(work.dir, "target"), ...firstCommit]);
    await execOk("git", ["init", "--quiet", join(work.dir, "no-origin")]);
    // A clone whose remote is gone: it has an origin, and nothing can be pushed to it.
    await execOk("git", ["init", "--quiet", join(work.dir, "lost-origin")]);
    await execOk("git", ["-C", join(work.dir, "lost-origin"), ...firstCommit]);
    await execOk("git", ["-C", join(work.dir, "lost-origin"), "remote", "add", "origin", join(work.dir, "gone.git")]);
    mkdirSync(join(work.dir, "not-a-clone"));
    sonar = await gateServer("ERROR");
    guarded = await gateServer("OK", SONAR_TOKEN);
    down = await gateServer("DOWN");
    healthy = mergeConfig(DEFAULTS, {
      target: { repo: "acme/paperboy", path: join(work.dir, "target") },
      sonar: { hostUrl: sonar.url, projectKey: "acme_paperboy", tokenEnv: TOKEN_ENV },
      tirion: { bin: bin.tirion },
      githubBin: bin.gh
    });
  });

  after(async () => {
    for (const server of [sonar, guarded, down]) await server.close();
    work.dispose();
  });

  /** The healthy setup with `override` on top, examined with or without the deep check. */
  const examine = (override: unknown = {}, deep = false): Promise<DoctorCheck[]> => runChecks(mergeConfig(healthy, override), { deep });

  test("a setup with everything in place passes every check, the deep one included", async () => {
    const checks = await examine({}, true);
    for (const check of checks) assert.equal(check.level, "ok", `${check.name}: ${check.detail}`);
    for (const name of [CHECK.node, CHECK.git, CHECK.tirion, CHECK.target, CHECK.push, CHECK.github, CHECK.sonar, CHECK.model]) checkOf(checks, name);
    assert.equal(hasCheck(checks, CHECK.config), false);
  });

  test("git can push to the remote without asking anyone, and the check itself pushes nothing", async () => {
    const push = checkOf(await examine(), CHECK.push);
    assert.equal(push.level, "ok");
    assert.match(push.detail, /without asking/);
    assert.equal((await execOk("git", ["ls-remote", join(work.dir, "origin.git")])).trim(), "", "the remote still has no branch at all");
  });

  test("a remote that cannot be pushed to fails the push check, which says what git said and what to do", async () => {
    const checks = await examine({ target: { path: join(work.dir, "lost-origin") } });
    assert.equal(checkOf(checks, CHECK.target).level, "ok");
    const push = checkOf(checks, CHECK.push);
    assert.equal(push.level, "fail");
    assert.match(push.detail, /cannot push to origin unattended \(.+\)/);
    assert.match(push.detail, /gh auth setup-git/);
  });

  test("the push is not tried when there is no clone to push from", async () => {
    assert.equal(hasCheck(await examine({ target: { path: join(work.dir, "not-a-clone") } }), CHECK.push), false);
    assert.equal(hasCheck(await examine({ gitBin: "alibi-test-no-such-git" }), CHECK.push), false);
  });

  test("Tirion is named by the version it reports", async () => {
    assert.match(checkOf(await examine(), CHECK.tirion).detail, /tirion 9\.9\.9/);
  });

  test("a signed-in gh is reported as signed in", async () => {
    const github = checkOf(await examine(), CHECK.github);
    assert.equal(github.level, "ok");
    assert.match(github.detail, /signed in/i);
  });

  test("a quality gate that is failing does not fail the check: the project can be read, and its status is reported", async () => {
    const check = checkOf(await examine(), CHECK.sonar);
    assert.equal(check.level, "ok");
    assert.match(check.detail, /acme_paperboy/);
    assert.match(check.detail, /quality gate on main is ERROR/);
  });

  test("a missing Tirion program fails the Tirion check, which names the program and says what to do", async () => {
    const missing = join(work.dir, "bin", "no-such-tirion");
    const checks = await examine({ tirion: { bin: missing } });
    const tirion = checkOf(checks, CHECK.tirion);
    assert.equal(tirion.level, "fail");
    assert.ok(tirion.detail.includes(missing));
    assert.match(tirion.detail, /not found/i);
    assert.match(tirion.detail, /install tirion|tirion\.bin/i);
  });

  test("a Tirion that is not on the PATH fails the same way", async () => {
    const tirion = checkOf(await examine({ tirion: { bin: "alibi-test-no-such-tirion" } }), CHECK.tirion);
    assert.equal(tirion.level, "fail");
    assert.match(tirion.detail, /alibi-test-no-such-tirion.*not found/i);
  });

  test("a missing Tirion program fails the deep check too, without anything being run", async () => {
    const model = checkOf(await examine({ tirion: { bin: join(work.dir, "bin", "no-such-tirion") } }, true), CHECK.model);
    assert.equal(model.level, "fail");
    assert.match(model.detail, /tirion.*not found/i);
  });

  test("a missing Tirion does not hide what else is in place", async () => {
    const checks = await examine({ tirion: { bin: join(work.dir, "bin", "no-such-tirion") } });
    for (const name of [CHECK.node, CHECK.git, CHECK.target, CHECK.github, CHECK.sonar]) assert.equal(checkOf(checks, name).level, "ok", String(name));
  });

  test("a Tirion that is there but cannot report its version is a warning, with what it said", async () => {
    const tirion = checkOf(await examine({ tirion: { bin: bin.tirionOld } }), CHECK.tirion);
    assert.equal(tirion.level, "warn");
    assert.match(tirion.detail, /unknown flag --version/);
  });

  test("a Tirion that says nothing about its version is named by where it was found", async () => {
    const tirion = checkOf(await examine({ tirion: { bin: bin.tirionSilent } }), CHECK.tirion);
    assert.equal(tirion.level, "ok");
    assert.ok(tirion.detail.includes(bin.tirionSilent));
  });

  test("a target path that does not exist fails the target check, which names the path", async () => {
    const missing = join(work.dir, "no-such-clone");
    const target = checkOf(await examine({ target: { path: missing } }), CHECK.target);
    assert.equal(target.level, "fail");
    assert.ok(target.detail.includes(missing));
    assert.match(target.detail, /not a git clone/i);
  });

  test("a directory that is not a git repository fails the target check", async () => {
    const target = checkOf(await examine({ target: { path: join(work.dir, "not-a-clone") } }), CHECK.target);
    assert.equal(target.level, "fail");
    assert.match(target.detail, /not a git clone/i);
  });

  test("a repository without an origin remote fails the target check", async () => {
    const target = checkOf(await examine({ target: { path: join(work.dir, "no-origin") } }), CHECK.target);
    assert.equal(target.level, "fail");
    assert.match(target.detail, /origin/);
  });

  test("a missing target repository does not hide what else is in place", async () => {
    const checks = await examine({ target: { path: join(work.dir, "no-such-clone") } }, true);
    for (const name of [CHECK.node, CHECK.git, CHECK.tirion, CHECK.github, CHECK.sonar, CHECK.model]) assert.equal(checkOf(checks, name).level, "ok", String(name));
  });

  test("a missing git fails the git check and the target check", async () => {
    const checks = await examine({ gitBin: "alibi-test-no-such-git" });
    const git = checkOf(checks, CHECK.git);
    assert.equal(git.level, "fail");
    assert.match(git.detail, /alibi-test-no-such-git.*not found/i);
    const target = checkOf(checks, CHECK.target);
    assert.equal(target.level, "fail");
    assert.match(target.detail, /git.*not found/i);
  });

  test("a gh that is not signed in fails the sign-in check and says how to sign in", async () => {
    const github = checkOf(await examine({ githubBin: bin.ghSignedOut }), CHECK.github);
    assert.equal(github.level, "fail");
    assert.match(github.detail, /not signed in/i);
    assert.match(github.detail, /gh auth login/);
  });

  test("a missing gh fails the sign-in check and says where to get it", async () => {
    const github = checkOf(await examine({ githubBin: "alibi-test-no-such-gh" }), CHECK.github);
    assert.equal(github.level, "fail");
    assert.match(github.detail, /not found/i);
    assert.match(github.detail, /cli\.github\.com/);
  });

  test("a SonarQube that cannot be reached fails the check, which names the project and the host", async () => {
    const check = checkOf(await examine({ sonar: { hostUrl: down.url } }), CHECK.sonar);
    assert.equal(check.level, "fail");
    assert.match(check.detail, /could not read/i);
    assert.ok(check.detail.includes("acme_paperboy"));
    assert.ok(check.detail.includes(down.url));
  });

  test("a host that is not a URL fails the check instead of stopping the doctor", async () => {
    const checks = await examine({ sonar: { hostUrl: "not a url" } });
    assert.equal(checkOf(checks, CHECK.sonar).level, "fail");
    assert.equal(checkOf(checks, CHECK.github).level, "ok");
  });

  test("a project that turns the doctor away fails the check, with a hint that names where the token goes", async () => {
    const check = checkOf(await examine({ sonar: { hostUrl: guarded.url } }), CHECK.sonar);
    assert.equal(check.level, "fail");
    assert.match(check.detail, /401/);
    assert.ok(check.detail.includes(TOKEN_ENV), check.detail);
    assert.match(check.detail, /token/i);
  });

  test("with the token in the environment a private project is read", async () => {
    const before = guarded.credentials.length;
    const check = checkOf(await withEnv({ [TOKEN_ENV]: SONAR_TOKEN }, () => examine({ sonar: { hostUrl: guarded.url } })), CHECK.sonar);
    assert.equal(check.level, "ok");
    assert.match(check.detail, /quality gate on main is OK/);
    assert.ok(guarded.credentials.slice(before).every((sent) => sent === `Bearer ${SONAR_TOKEN}`));
  });

  test("a token that is there but refused is not blamed on a missing token", async () => {
    const check = checkOf(await withEnv({ [TOKEN_ENV]: "alibi-test-wrong-token" }, () => examine({ sonar: { hostUrl: guarded.url } })), CHECK.sonar);
    assert.equal(check.level, "fail");
    assert.match(check.detail, /401/);
    assert.doesNotMatch(check.detail, /no token/i);
  });

  test("SonarQube is not checked while the sonar-debt chore is off", async () => {
    const checks = await examine({ chores: { "sonar-debt": false }, sonar: { hostUrl: down.url } });
    assert.equal(hasCheck(checks, CHECK.sonar), false);
    for (const check of checks) assert.notEqual(check.level, "fail", `${check.name}: ${check.detail}`);
  });

  test("every problem in the configuration is a failed check of its own", async () => {
    const broken = { target: { repo: "not-a-repository", testCommand: [] }, sonar: { projectKey: "" }, law: { maxAttempts: 0 }, shift: { hours: 0 }, model: { spec: "" } };
    const problems = configProblems(mergeConfig(healthy, broken));
    assert.ok(problems.length >= 5);
    const reported = (await examine(broken)).filter((check) => CHECK.config.test(check.name));
    assert.deepEqual(reported.map((check) => check.detail), problems);
    for (const check of reported) assert.equal(check.level, "fail");
  });

  test("a SonarQube project that is not configured is a configuration problem, not a failed request", async () => {
    const checks = await examine({ sonar: { projectKey: "" } });
    assert.equal(hasCheck(checks, CHECK.sonar), false);
    assert.match(checkOf(checks, CHECK.config).detail, /sonar\.projectKey/);
  });

  test("the deep check asks Tirion one question in ask mode, on standard input", async () => {
    await examine({}, true);
    assert.match(asked("args"), /--mode ask\b/);
    assert.match(asked("args"), /--prompt -/);
    assert.notEqual(asked("stdin"), "");
  });

  test("the deep check asks its question outside the target repository, in a directory that is gone afterwards", async () => {
    await examine({}, true);
    const where = asked("cwd");
    assert.notEqual(where, "");
    assert.ok(!where.includes(join(work.dir, "target")), where);
    assert.equal(existsSync(where), false);
  });

  test("a Tirion without a model fails the deep check, with what Tirion said and how to connect one", async () => {
    const checks = await examine({ tirion: { bin: bin.tirionOffline } }, true);
    assert.equal(checkOf(checks, CHECK.tirion).level, "ok");
    const model = checkOf(checks, CHECK.model);
    assert.equal(model.level, "fail");
    assert.match(model.detail, /could not answer/i);
    assert.match(model.detail, /no model is connected/);
    assert.match(model.detail, /tirion auth login/);
  });

  test("what a failing Tirion printed is reported, whichever stream it printed it on", async () => {
    const model = checkOf(await examine({ tirion: { bin: bin.tirionRefused } }, true), CHECK.model);
    assert.equal(model.level, "fail");
    assert.match(model.detail, /refused the key/);
  });

  test("the SonarQube token is never shown, whether the checks pass or fail", async () => {
    const setups: ReadonlyArray<{ what: string; override: unknown }> = [
      { what: "everything in place", override: { sonar: { hostUrl: guarded.url } } },
      { what: "SonarQube unreachable", override: { sonar: { hostUrl: down.url } } },
      { what: "Tirion without a model", override: { sonar: { hostUrl: guarded.url }, tirion: { bin: bin.tirionOffline } } },
      { what: "nothing in place", override: { sonar: { hostUrl: down.url }, tirion: { bin: "alibi-test-no-such-tirion" }, githubBin: bin.ghSignedOut, target: { path: join(work.dir, "no-such-clone") } } }
    ];
    for (const { what, override } of setups) {
      for (const deep of [false, true]) {
        const checks = await withEnv({ [TOKEN_ENV]: SONAR_TOKEN }, () => examine(override, deep));
        assert.ok(!printed(checks).includes(SONAR_TOKEN), `${what}${deep ? " (deep)" : ""}:\n${printed(checks)}`);
      }
    }
  });

  test("Tirion is not handed the SonarQube token when it is asked the deep check's question", async () => {
    const checks = await withEnv({ [TOKEN_ENV]: SONAR_TOKEN }, () => examine({ tirion: { bin: bin.tirionOffline } }, true));
    assert.match(checkOf(checks, CHECK.model).detail, /SonarQube token seen: none/);
  });

  test("a token gh prints while it reports on the sign-in is never shown", async () => {
    for (const githubBin of [bin.gh, bin.ghSignedOut]) {
      const checks = await withEnv({ [GH_TOKEN_ENV]: GH_TOKEN }, () => examine({ githubBin }, true));
      assert.ok(!printed(checks).includes(GH_TOKEN), printed(checks));
    }
  });
});
