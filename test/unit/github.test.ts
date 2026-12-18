/**
 * The GitHub adapter, against the stand-in `gh` of the simulated world: pull requests and issues
 * live in the world's `github.json`, and a merge really happens on its bare remote. Where the
 * stand-in cannot answer the way a real `gh` sometimes does, a scripted `gh` takes its place.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { SimWorld } from "../../sim/world.ts";
import type { PullRequest } from "../../src/types.ts";
import { GitHub, type NewPullRequest } from "../../src/world/github.ts";
import { scratch } from "../helpers/fixtures.ts";
import { closeSim, issues, pullRequests, simWorld } from "../helpers/world.ts";

const BASE = "main";
const REPO = "acme/paperboy";
const SOME_SHA = "c0ffee".padEnd(40, "0");

const disposals: Array<() => void | Promise<void>> = [];
after(async () => {
  for (const dispose of disposals) await dispose();
});

/** A simulated world nobody has worked in yet. Closed and removed when the file is done. */
async function newSim(): Promise<SimWorld> {
  const sim = await simWorld();
  disposals.push(() => closeSim(sim));
  return sim;
}

const githubOf = (sim: SimWorld): GitHub => new GitHub(sim.config.githubBin, sim.config.target.repo);

/** Plain git on the world's bare remote: what really is on "GitHub's copy". */
function remote(sim: SimWorld, ...args: string[]): string {
  return execFileSync(sim.gitBin, ["--git-dir", join(sim.dir, "remote.git"), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Commit subjects on a branch of the remote, newest first. */
const logOf = (sim: SimWorld, branch: string): string[] => remote(sim, "log", "--format=%s", branch).split("\n");

/**
 * A contributor commits `file` on `branch` and pushes it to the world's remote. A branch the
 * remote does not have yet starts at the base. Returns the pushed commit.
 */
function pushBranch(sim: SimWorld, branch: string, file: string): string {
  const clone = join(sim.dir, "contributor");
  const git = (...args: string[]): string => execFileSync(sim.gitBin, args, { cwd: clone, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (!existsSync(clone)) {
    execFileSync(sim.gitBin, ["clone", "--quiet", join(sim.dir, "remote.git"), clone], { stdio: "ignore" });
    git("config", "user.name", "A Contributor");
    git("config", "user.email", "contributor@example.invalid");
    git("config", "commit.gpgsign", "false");
  }
  git("fetch", "--quiet", "--prune", "origin");
  const known = remote(sim, "branch", "--list", branch) !== "";
  git("checkout", "--quiet", "-B", branch, `origin/${known ? branch : BASE}`);
  mkdirSync(dirname(join(clone, file)), { recursive: true });
  writeFileSync(join(clone, file), `${file}, as pushed to ${branch}\n`);
  git("add", "--all");
  git("commit", "--quiet", "--message", `add ${file}`);
  git("push", "--quiet", "origin", branch);
  return git("rev-parse", "HEAD");
}

/** A new pull request for `branch`, for tests that do not care about its words. */
const prFor = (branch: string, title = `Night shift: ${branch}`): NewPullRequest => ({ branch, base: BASE, title, body: "Opened by a test." });

/** Pushes `branch` with one commit and opens a pull request for it. */
function openPr(sim: SimWorld, branch: string, title?: string): Promise<PullRequest> {
  pushBranch(sim, branch, "src/fix.js");
  return githubOf(sim).createPr(prFor(branch, title));
}

/** The stand-in's state, as far as a test reads or rewrites it. */
interface Stored {
  prs: Array<{ number: number; state: string }>;
  issues: Array<{ number: number; title: string; body: string; labels: string[] }>;
}

const stored = (sim: SimWorld): Stored => JSON.parse(readFileSync(join(sim.dir, "github.json"), "utf8")) as Stored;

/** Changes the stand-in's state the way github.com changes when a person acts there, behind the crew's back. */
function onGitHub(sim: SimWorld, change: (state: Stored) => void): void {
  const state = stored(sim);
  change(state);
  writeFileSync(join(sim.dir, "github.json"), JSON.stringify(state, null, 2));
}

function closeOnGitHub(sim: SimWorld, number: number): void {
  onGitHub(sim, (state) => {
    for (const pr of state.prs) if (pr.number === number) pr.state = "CLOSED";
  });
}

const storedPr = (sim: SimWorld, number: number) => pullRequests(sim).find((pr) => pr.number === number);
const storedIssue = (sim: SimWorld, number: number) => issues(sim).find((issue) => issue.number === number);

describe("opening and finding pull requests", () => {
  let sim: SimWorld;
  let github: GitHub;
  before(async () => {
    sim = await newSim();
    github = githubOf(sim);
  });

  test("a branch nobody opened a pull request for has none", async () => {
    assert.equal(await github.findPr("alibi/nobody-asked"), undefined);
  });

  test("opening one returns its number, link, branch, state and head commit", async () => {
    const head = pushBranch(sim, "alibi/open-me", "src/fix.js");
    const opened = await github.createPr(prFor("alibi/open-me"));
    assert.equal(opened.branch, "alibi/open-me");
    assert.equal(opened.state, "OPEN");
    assert.equal(opened.headSha, head);
    assert.match(opened.url, new RegExp(`/pull/${opened.number}$`));
    assert.equal(storedPr(sim, opened.number)?.branch, "alibi/open-me");
  });

  test("the title and the body reach GitHub exactly as written, with no shell in between", async () => {
    const title = 'Strict equality: use "===" in `digest.js` $(echo injected)';
    const body = "- first line, starting with a dash\n- `echo injected`, \"quotes\" and $HOME stay as they are\n\nLast paragraph.";
    pushBranch(sim, "alibi/verbatim", "src/fix.js");
    const opened = await github.createPr({ branch: "alibi/verbatim", base: BASE, title, body });
    assert.equal(storedPr(sim, opened.number)?.title, title);
    assert.equal(storedPr(sim, opened.number)?.body, body);
  });

  test("opening one for a branch that was never pushed fails with gh's reason, and opens nothing", async () => {
    const known = pullRequests(sim).length;
    await assert.rejects(github.createPr(prFor("alibi/never-pushed")), /not on the remote/);
    assert.equal(pullRequests(sim).length, known);
    assert.equal(await github.findPr("alibi/never-pushed"), undefined);
  });

  test("an open pull request is found by its branch and read by its number", async () => {
    const opened = await openPr(sim, "alibi/find-me");
    assert.deepEqual(await github.findPr("alibi/find-me"), opened);
    assert.deepEqual(await github.viewPr(opened.number), opened);
  });

  test("its head commit follows the branch when more is pushed", async () => {
    const opened = await openPr(sim, "alibi/keeps-moving");
    const next = pushBranch(sim, "alibi/keeps-moving", "src/more.js");
    assert.equal((await github.viewPr(opened.number)).headSha, next);
    assert.equal((await github.findPr("alibi/keeps-moving"))?.headSha, next);
  });

  test("a closed pull request is still found, as closed, until a newer one for the branch takes its place", async () => {
    const first = await openPr(sim, "alibi/second-time");
    closeOnGitHub(sim, first.number);
    assert.deepEqual(await github.findPr("alibi/second-time"), { ...first, state: "CLOSED" });
    const second = await github.createPr(prFor("alibi/second-time", "Second time lucky"));
    assert.ok(second.number > first.number);
    assert.equal(second.state, "OPEN");
    assert.deepEqual(await github.findPr("alibi/second-time"), second);
  });

  test("a comment lands on the pull request it was written for", async () => {
    const opened = await openPr(sim, "alibi/talk");
    const quiet = await openPr(sim, "alibi/quiet");
    await github.commentOnPr(opened.number, "Parked: the tests fail.\n\nSee the receipt `checks.ran`.");
    assert.deepEqual(storedPr(sim, opened.number)?.comments, ["Parked: the tests fail.\n\nSee the receipt `checks.ran`."]);
    assert.deepEqual(storedPr(sim, quiet.number)?.comments, []);
  });

  test("reading or commenting on a pull request that does not exist fails and names it", async () => {
    await assert.rejects(github.viewPr(4040), /4040/);
    await assert.rejects(github.commentOnPr(4040, "anyone there?"), /4040/);
  });
});

describe("the branches with an open pull request", () => {
  test("are those of the open pull requests, and of no closed one", async () => {
    const sim = await newSim();
    const github = githubOf(sim);
    assert.deepEqual(await github.openPrBranches(), new Set());
    await openPr(sim, "alibi/one");
    await openPr(sim, "alibi/two");
    const closed = await openPr(sim, "alibi/closed");
    closeOnGitHub(sim, closed.number);
    assert.deepEqual(await github.openPrBranches(), new Set(["alibi/one", "alibi/two"]));
  });
});

describe("merging a pull request", () => {
  let sim: SimWorld;
  let github: GitHub;
  before(async () => {
    sim = await newSim();
    github = githubOf(sim);
  });

  test("squashes the branch into one commit on the base, named after the pull request, and deletes the branch", async () => {
    const before = logOf(sim, BASE);
    const opened = await openPr(sim, "alibi/merge-me", "Strict equality in digest.js");
    const head = pushBranch(sim, "alibi/merge-me", "src/more.js");
    await github.mergePr(opened.number, head);
    assert.deepEqual(logOf(sim, BASE), [`Strict equality in digest.js (#${opened.number})`, ...before]);
    assert.deepEqual(remote(sim, "ls-tree", "--name-only", BASE, "src/fix.js", "src/more.js").split("\n"), ["src/fix.js", "src/more.js"]);
    assert.equal(remote(sim, "branch", "--list", "alibi/merge-me"), "", "the branch is gone from the remote");
    const merged = { ...opened, state: "MERGED", headSha: head };
    assert.deepEqual(await github.viewPr(opened.number), merged);
    assert.deepEqual(await github.findPr("alibi/merge-me"), merged);
    assert.equal((await github.openPrBranches()).has("alibi/merge-me"), false);
  });

  test("lands on the base the pull request was opened against", async () => {
    pushBranch(sim, "release", "RELEASE.md");
    const head = pushBranch(sim, "alibi/for-release", "src/hotfix.js");
    const mainBefore = remote(sim, "rev-parse", BASE);
    const opened = await github.createPr({ branch: "alibi/for-release", base: "release", title: "Hotfix", body: "" });
    await github.mergePr(opened.number, head);
    assert.equal(logOf(sim, "release")[0], `Hotfix (#${opened.number})`);
    assert.equal(remote(sim, "rev-parse", BASE), mainBefore);
  });

  test("is refused once the branch has moved past the commit that was checked, and nothing is merged", async () => {
    const opened = await openPr(sim, "alibi/moved-on");
    const unchecked = pushBranch(sim, "alibi/moved-on", "src/unchecked.js");
    const mainBefore = remote(sim, "rev-parse", BASE);
    await assert.rejects(github.mergePr(opened.number, opened.headSha), (error: Error) => {
      assert.match(error.message, /merge/i);
      assert.match(error.message, new RegExp(`#${opened.number}\\b`));
      assert.match(error.message, /head commit/, "gh's own reason is passed on");
      return true;
    });
    assert.equal(remote(sim, "rev-parse", BASE), mainBefore);
    assert.equal(remote(sim, "rev-parse", "refs/heads/alibi/moved-on"), unchecked);
    assert.equal((await github.viewPr(opened.number)).state, "OPEN");
  });

  test("is refused for a pull request that does not exist", async () => {
    await assert.rejects(github.mergePr(4040, SOME_SHA), /4040/);
  });
});

describe("issues", () => {
  let sim: SimWorld;
  let github: GitHub;
  before(async () => {
    sim = await newSim();
    github = githubOf(sim);
  });

  test("the open ones are listed with number, title, body, link and label names", async () => {
    onGitHub(sim, (state) => {
      for (const issue of state.issues) if (issue.number === 103) issue.labels = ["question", "good first issue"];
    });
    const found = await github.openIssues();
    assert.deepEqual(found.map((issue) => issue.number), [101, 102, 103]);
    for (const issue of found) assert.match(issue.url, new RegExp(`/issues/${issue.number}$`));
    assert.deepEqual(
      found.map(({ number, title, body, labels }) => ({ number, title, body, labels })),
      stored(sim).issues.map(({ number, title, body, labels }) => ({ number, title, body, labels }))
    );
    assert.deepEqual(found[2]?.labels, ["question", "good first issue"]);
  });

  test("labels are added to the issue, next to the ones it has", async () => {
    await github.labelIssue(101, ["bug"]);
    await github.labelIssue(101, ["question", "good first issue"]);
    assert.deepEqual(storedIssue(sim, 101)?.labels, ["bug", "question", "good first issue"]);
    assert.deepEqual((await github.openIssues()).find((issue) => issue.number === 101)?.labels, ["bug", "question", "good first issue"]);
    assert.deepEqual(storedIssue(sim, 102)?.labels, []);
  });

  test("a comment lands on the issue it was written for", async () => {
    await github.commentOnIssue(102, "Labelled `question`: it asks how to do something.");
    assert.deepEqual(storedIssue(sim, 102)?.comments, ["Labelled `question`: it asks how to do something."]);
    assert.deepEqual(storedIssue(sim, 101)?.comments, []);
  });

  test("labelling or commenting on an issue that does not exist fails and names it", async () => {
    await assert.rejects(github.labelIssue(4040, ["bug"]), /4040/);
    await assert.rejects(github.commentOnIssue(4040, "anyone there?"), /4040/);
  });
});

/** What a scripted `gh` answers to one `<noun> <verb>`: a list for it to filter and cut as gh would, or raw output and an exit code. */
interface Reply {
  readonly list?: readonly unknown[];
  readonly stdout?: string;
  readonly stderr?: string;
  readonly code?: number;
}

/** One run of the scripted `gh`: its command line, and the repository it was pointed at. */
interface Call {
  readonly argv: string[];
  readonly repo?: string;
}

/**
 * The scripted `gh`. Like the real one it takes an option as `--name value`, `--name=value` or
 * `-n value`, lists open items unless told another state, only those of the head branch asked
 * for, and thirty at most unless told another limit.
 */
const SCRIPTED_GH = `
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const option = (long, short) => {
  for (const [at, arg] of argv.entries()) {
    if (arg === long || arg === short) return argv[at + 1];
    if (arg.startsWith(long + "=")) return arg.slice(long.length + 1);
  }
  return undefined;
};
appendFileSync(join(here, "calls.jsonl"), JSON.stringify({ argv, repo: option("--repo", "-R") ?? process.env.GH_REPO }) + "\\n");
const reply = JSON.parse(readFileSync(join(here, "replies.json"), "utf8"))[argv[0] + " " + argv[1]] ?? {};
const state = (option("--state", "-s") ?? "open").toLowerCase();
const head = option("--head", "-H");
const listed = (reply.list ?? [])
  .filter((item) => state === "all" || item.state.toLowerCase() === state)
  .filter((item) => head === undefined || item.headRefName === head)
  .slice(0, Number(option("--limit", "-L") ?? 30));
process.stdout.write(reply.list === undefined ? reply.stdout ?? "" : JSON.stringify(listed));
process.stderr.write(reply.stderr ?? "");
process.exit(reply.code ?? 0);
`;

interface ScriptedGh {
  readonly github: GitHub;
  /** Every run of the script so far, in order. */
  calls(): Call[];
}

/**
 * The adapter on a `gh` that answers from a script instead of a world: for what the stand-in
 * cannot produce. A command with no scripted reply prints nothing and succeeds.
 */
function scriptedGh(replies: Readonly<Record<string, Reply>>): ScriptedGh {
  const { dir, dispose } = scratch();
  disposals.push(dispose);
  const bin = join(dir, "gh");
  const log = join(dir, "calls.jsonl");
  writeFileSync(join(dir, "gh.mjs"), SCRIPTED_GH);
  writeFileSync(join(dir, "replies.json"), JSON.stringify(replies));
  writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${join(dir, "gh.mjs")}' "$@"\n`, { mode: 0o755 });
  return {
    github: new GitHub(bin, REPO),
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Call) : [])
  };
}

const rawPr = (number: number, state = "OPEN", branch = "alibi/fix"): unknown => ({ number, url: `https://github.example/${REPO}/pull/${number}`, state, headRefName: branch, headRefOid: SOME_SHA });
const rawIssue = (number: number, state = "OPEN", body: string | null = "Words."): unknown => ({ number, state, title: `Issue ${number}`, body, url: `https://github.example/${REPO}/issues/${number}`, labels: [{ name: "bug" }] });

describe("what gh answers, read with care", () => {
  test("the newest pull request of the branch is found, whatever its state and wherever gh lists it", async () => {
    const { github } = scriptedGh({ "pr list": { list: [rawPr(3, "CLOSED"), rawPr(12, "MERGED"), rawPr(7, "CLOSED"), rawPr(20, "OPEN", "alibi/another")] } });
    assert.deepEqual(await github.findPr("alibi/fix"), { number: 12, url: `https://github.example/${REPO}/pull/12`, branch: "alibi/fix", state: "MERGED", headSha: SOME_SHA });
  });

  test("only open issues are listed", async () => {
    const { github } = scriptedGh({ "issue list": { list: [rawIssue(7), rawIssue(8, "CLOSED"), rawIssue(9)] } });
    assert.deepEqual((await github.openIssues()).map((issue) => issue.number), [7, 9]);
  });

  test("an issue without a body reads as one with an empty body", async () => {
    const { github } = scriptedGh({ "issue list": { list: [rawIssue(7, "OPEN", null)] } });
    assert.deepEqual(await github.openIssues(), [{ number: 7, title: "Issue 7", body: "", url: `https://github.example/${REPO}/issues/7`, labels: ["bug"] }]);
  });

  test("no more issues come back than were asked for: fifty unless told otherwise", async () => {
    const { github } = scriptedGh({ "issue list": { list: Array.from({ length: 60 }, (_, index) => rawIssue(index + 1)) } });
    assert.equal((await github.openIssues()).length, 50);
    assert.deepEqual((await github.openIssues(2)).map((issue) => issue.number), [1, 2]);
  });

  test("the branches of more open pull requests than gh lists by default are all found", async () => {
    const { github } = scriptedGh({ "pr list": { list: Array.from({ length: 45 }, (_, index) => rawPr(index + 1, "OPEN", `alibi/job-${index + 1}`)) } });
    assert.equal((await github.openPrBranches()).size, 45);
  });

  test("adding no labels asks gh for nothing", async () => {
    const { github, calls } = scriptedGh({});
    await github.labelIssue(7, []);
    assert.deepEqual(calls(), []);
  });

  test("every call names the repository the crew works on", async () => {
    const { github, calls } = scriptedGh({ "pr list": { list: [rawPr(4)] }, "pr view": { stdout: JSON.stringify(rawPr(4)) }, "issue list": { list: [] } });
    await github.findPr("alibi/fix");
    await github.openPrBranches();
    await github.createPr(prFor("alibi/fix"));
    await github.viewPr(4);
    await github.mergePr(4, SOME_SHA);
    await github.commentOnPr(4, "a comment");
    await github.openIssues();
    await github.labelIssue(7, ["bug"]);
    await github.commentOnIssue(7, "a comment");
    assert.ok(calls().length >= 9, `one call or more per request, saw ${calls().length}`);
    for (const call of calls()) assert.equal(call.repo, REPO, `gh ${call.argv.join(" ")}`);
  });
});

describe("when gh lets the crew down", () => {
  test("a pull request that was created but cannot be found afterwards is an error that says so", async () => {
    const { github } = scriptedGh({ "pr create": { stdout: `https://github.example/${REPO}/pull/9\n` }, "pr list": { list: [] } });
    await assert.rejects(github.createPr(prFor("alibi/fix")), (error: Error) => {
      assert.match(error.message, /alibi\/fix/);
      assert.match(error.message, /found/);
      return true;
    });
  });

  test("an error from gh is passed on in gh's own words", async () => {
    const { github } = scriptedGh({
      "pr view": { code: 1, stderr: "GraphQL: Could not resolve to a PullRequest with the number of 99.\n" },
      "pr merge": { code: 1, stdout: "Pull request #4 is not mergeable: the base branch policy prohibits the merge.\n" },
      "issue list": { code: 4, stderr: "To get started with GitHub CLI, please run: gh auth login\n" }
    });
    await assert.rejects(github.viewPr(99), /Could not resolve to a PullRequest/);
    await assert.rejects(github.mergePr(4, SOME_SHA), /base branch policy prohibits/);
    await assert.rejects(github.openIssues(), /gh auth login/);
  });

  test("an answer that is not JSON is an error", async () => {
    const { github } = scriptedGh({ "pr list": { stdout: "A new release of gh is available\n" }, "pr view": { stdout: "<html>502 Bad Gateway</html>\n" }, "issue list": { stdout: "<html>502 Bad Gateway</html>\n" } });
    await assert.rejects(github.findPr("alibi/fix"), Error);
    await assert.rejects(github.openPrBranches(), Error);
    await assert.rejects(github.viewPr(4), Error);
    await assert.rejects(github.openIssues(), Error);
  });

  test("a gh that cannot be started is an error for every kind of request", async () => {
    const { dir, dispose } = scratch();
    disposals.push(dispose);
    const github = new GitHub(join(dir, "no-such-gh"), REPO);
    await assert.rejects(github.findPr("alibi/fix"), Error);
    await assert.rejects(github.mergePr(4, SOME_SHA), /#4\b/);
    await assert.rejects(github.labelIssue(7, ["bug"]), Error);
  });
});

describe("looking for a comment the crew left earlier", () => {
  test("finds a marker in the comments of that pull request or issue, and nowhere else", async () => {
    const sim = await newSim();
    const github = githubOf(sim);
    const opened = await openPr(sim, "alibi/marked");
    const quiet = await openPr(sim, "alibi/unmarked");
    const marker = "<!-- alibi pr:comment:1:a2 -->";
    assert.equal(await github.hasComment("pr", opened.number, marker), false);
    await github.commentOnPr(opened.number, `Parked: the tests fail.\n\n${marker}`);
    assert.equal(await github.hasComment("pr", opened.number, marker), true);
    assert.equal(await github.hasComment("pr", quiet.number, marker), false);
    assert.equal(await github.hasComment("pr", opened.number, "<!-- alibi pr:comment:1:a3 -->"), false);
    assert.equal(await github.hasComment("issue", 102, marker), false);
    await github.commentOnIssue(102, `Labelled.\n\n${marker}`);
    assert.equal(await github.hasComment("issue", 102, marker), true);
  });

  test("fails and names a pull request or issue that does not exist", async () => {
    const github = githubOf(await newSim());
    await assert.rejects(github.hasComment("pr", 4040, "anything"), /4040/);
    await assert.rejects(github.hasComment("issue", 4040, "anything"), /4040/);
  });
});
