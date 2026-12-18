/**
 * The Git adapter, against real git in scratch directories. A bare repository plays the remote,
 * a clone of it is the crew's checkout, and a second clone belongs to a colleague who pushes while
 * the crew works. What the adapter did is read back with plain git, from the remote wherever the
 * remote is the point.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { resolveBinary } from "../../src/util/exec.ts";
import { BRANCH_PREFIX, BOT_EMAIL, BOT_NAME, Git } from "../../src/world/git.ts";
import { scratch } from "../helpers/fixtures.ts";

// The developer's own git setup (signing, global hooks, a hook's GIT_DIR) must not decide what these tests see.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";

const BASE = "main";

/** The git program, found once, as the crew finds it. */
const GIT = resolveBinary("git") ?? "git";

/** The repository every world starts from. */
const SEED: Readonly<Record<string, string>> = {
  ".gitignore": "node_modules/\n",
  "README.md": "# paperboy\n",
  "package-lock.json": "{}\n",
  "src/a.js": "one\ntwo\nthree\n",
  "src/b.js": "alpha\nbeta\n"
};

/** The essential words of git's refusals; the sentences around them are git's own and may change. */
const SAYS = { rejected: /reject/i, notARepository: /not a git repository/i };

const disposals: Array<() => void> = [];
after(() => {
  for (const dispose of disposals) dispose();
});

/** Plain git in `cwd`: sets the scene, and shows afterwards what really happened. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync(GIT, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Gives a repository its own committer and turns signing off, so it needs nothing from the machine. */
function identify(repo: string): void {
  git(repo, "config", "user.name", "A Colleague");
  git(repo, "config", "user.email", "colleague@example.invalid");
  git(repo, "config", "commit.gpgsign", "false");
}

function write(dir: string, file: string, content: string | Buffer): void {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** One job's place to work: its worktree directory and its branch. */
interface Job {
  readonly dir: string;
  readonly branch: string;
}

interface World {
  /** The scratch directory everything lives in. */
  readonly dir: string;
  /** The bare repository that plays the remote. */
  readonly remote: string;
  /** The crew's clone, with `main` checked out as a person would have it. */
  readonly clone: string;
  /** A colleague's clone, for commits the crew did not make. */
  readonly colleague: string;
  /** The adapter under test, on the crew's clone. */
  readonly git: Git;
  job(name: string): Job;
}

/** A remote holding the seed on `main`, the crew's clone of it and a colleague's. Removed when the file is done. */
function newWorld(): World {
  const { dir, dispose } = scratch();
  disposals.push(dispose);
  const remote = join(dir, "remote.git");
  const clone = join(dir, "clone");
  const colleague = join(dir, "colleague");
  git(dir, "init", "--quiet", "--initial-branch", BASE, colleague);
  identify(colleague);
  for (const [file, text] of Object.entries(SEED)) write(colleague, file, text);
  git(colleague, "add", "--all");
  git(colleague, "commit", "--quiet", "--message", "seed");
  git(dir, "clone", "--quiet", "--bare", colleague, remote);
  identify(remote);
  git(colleague, "remote", "add", "origin", remote);
  git(dir, "clone", "--quiet", remote, clone);
  identify(clone);
  return { dir, remote, clone, colleague, git: new Git(GIT, clone), job: (name) => ({ dir: join(dir, "worktrees", name), branch: `alibi/${name}` }) };
}

/** The commit `branch` points at on the remote itself. */
const onRemote = (world: World, branch: string): string => git(world.remote, "rev-parse", `refs/heads/${branch}`);

/** The branch checked out in `dir`, or `HEAD` when none is. */
const branchOf = (dir: string): string => git(dir, "rev-parse", "--abbrev-ref", "HEAD");

/** A colleague commits `file` on `branch` (a new branch starts at the base) and pushes it. Returns the commit. */
function colleaguePushes(world: World, branch: string, file: string, text: string): string {
  const { colleague } = world;
  git(colleague, "fetch", "--quiet", "--prune", "origin");
  const known = git(world.remote, "branch", "--list", branch) !== "";
  git(colleague, "checkout", "--quiet", "-B", branch, `origin/${known ? branch : BASE}`);
  write(colleague, file, text);
  git(colleague, "add", "--all");
  git(colleague, "commit", "--quiet", "--message", `colleague: ${file}`);
  git(colleague, "push", "--quiet", "origin", branch);
  return git(colleague, "rev-parse", "HEAD");
}

/** What to do to a worktree's files: the new content of each, or `null` to delete it. */
type Edits = Readonly<Record<string, string | Buffer | null>>;

function edit(dir: string, edits: Edits): void {
  for (const [file, content] of Object.entries(edits)) {
    if (content === null) rmSync(join(dir, file));
    else write(dir, file, content);
  }
}

interface StagedJob extends Job {
  /** The commit the job's branch started from. */
  readonly fork: string;
}

/** Opens the worktree of job `name`, makes `edits` there and stages them, the way Tirion's change is staged. */
async function stagedJob(world: World, name: string, edits: Edits): Promise<StagedJob> {
  const job = world.job(name);
  await world.git.ensureWorktree(job.dir, job.branch, BASE);
  edit(job.dir, edits);
  await world.git.stageAll(job.dir);
  return { ...job, fork: await world.git.forkPoint(job.dir, BASE) };
}

/** A job whose change is committed: `sha` is its head. */
async function committedJob(world: World, name: string, edits: Edits): Promise<StagedJob & { readonly sha: string }> {
  const job = await stagedJob(world, name, edits);
  return { ...job, sha: await world.git.commit(job.dir, `change by ${name}`) };
}

/** Stages `edits` on top of what the job already has and commits them. Returns the new head. */
async function commitMore(world: World, job: Job, edits: Edits): Promise<string> {
  edit(job.dir, edits);
  await world.git.stageAll(job.dir);
  return world.git.commit(job.dir, "one more change");
}

describe("questions nobody is there to answer", () => {
  test("git is told never to prompt for a password, so a missing credential is an error and not a wait", async () => {
    const work = scratch();
    try {
      const seen = join(work.dir, "prompt.txt");
      const fakeGit = join(work.dir, "git");
      writeFileSync(fakeGit, `#!/bin/sh\nprintf '%s' "$GIT_TERMINAL_PROMPT" > '${seen}'\n`);
      chmodSync(fakeGit, 0o755);
      await new Git(fakeGit, work.dir).fetch();
      assert.equal(readFileSync(seen, "utf8"), "0");
    } finally {
      work.dispose();
    }
  });
});

describe("a job's worktree", () => {
  let world: World;
  before(() => {
    world = newWorld();
  });

  test("is created on the job's own branch at the remote's base, and leaves the main checkout alone", async () => {
    const job = world.job("fresh");
    assert.deepEqual(await world.git.ensureWorktree(job.dir, job.branch, BASE), { created: true });
    assert.equal(branchOf(job.dir), job.branch);
    assert.equal(await world.git.headSha(job.dir), onRemote(world, BASE));
    assert.equal(readFileSync(join(job.dir, "src/a.js"), "utf8"), SEED["src/a.js"]);
    assert.equal(branchOf(world.clone), BASE);
    assert.equal(git(world.clone, "status", "--porcelain"), "");
  });

  test("is reused as it stands when an earlier process left it behind", async () => {
    const job = world.job("left-behind");
    await world.git.ensureWorktree(job.dir, job.branch, BASE);
    write(job.dir, "src/half-done.js", "work in progress\n");
    assert.deepEqual(await world.git.ensureWorktree(job.dir, job.branch, BASE), { created: false });
    assert.equal(readFileSync(join(job.dir, "src/half-done.js"), "utf8"), "work in progress\n");
  });

  test("is gone after it is removed, even when it held uncommitted work", async () => {
    const job = await stagedJob(world, "dirty", { "src/a.js": "staged\n" });
    edit(job.dir, { "src/a.js": "edited again, not staged\n", "notes.txt": "never added\n" });
    await world.git.removeWorktree(job.dir);
    assert.equal(existsSync(job.dir), false);
  });

  test("comes back on its branch, with the commits made there, after it was removed", async () => {
    const job = await committedJob(world, "comes-back", { "src/fix.js": "fixed\n" });
    await world.git.removeWorktree(job.dir);
    assert.deepEqual(await world.git.ensureWorktree(job.dir, job.branch, BASE), { created: true });
    assert.equal(branchOf(job.dir), job.branch);
    assert.equal(await world.git.headSha(job.dir), job.sha);
  });

  test("can be created again after its directory was deleted behind git's back", async () => {
    const job = world.job("swept-away");
    await world.git.ensureWorktree(job.dir, job.branch, BASE);
    rmSync(job.dir, { recursive: true, force: true });
    assert.deepEqual(await world.git.ensureWorktree(job.dir, job.branch, BASE), { created: true });
    assert.equal(branchOf(job.dir), job.branch);
  });

  test("removing one that was never made does nothing", async () => {
    const job = world.job("never-made");
    await world.git.removeWorktree(job.dir);
    assert.equal(existsSync(job.dir), false);
  });

  test("cannot be created from a base branch the remote does not have", async () => {
    const job = world.job("no-base");
    await assert.rejects(world.git.ensureWorktree(job.dir, job.branch, "release"), /release/);
    assert.equal(existsSync(job.dir), false);
  });
});

describe("the scout's worktree", () => {
  test("is a detached checkout of the remote's base, apart from the main checkout", async () => {
    const world = newWorld();
    const dir = join(world.dir, "scout");
    await world.git.scoutWorktree(dir, BASE);
    assert.equal(await world.git.headSha(dir), onRemote(world, BASE));
    assert.equal(branchOf(dir), "HEAD", "no branch is checked out");
    assert.equal(readFileSync(join(dir, "README.md"), "utf8"), SEED["README.md"]);
    assert.equal(branchOf(world.clone), BASE);
  });

  test("moves to the newest base each time it is asked for after a fetch", async () => {
    const world = newWorld();
    const dir = join(world.dir, "scout");
    await world.git.scoutWorktree(dir, BASE);
    const pushed = colleaguePushes(world, BASE, "src/new.js", "new\n");
    await world.git.fetch();
    await world.git.scoutWorktree(dir, BASE);
    assert.equal(await world.git.headSha(dir), pushed);
    assert.equal(readFileSync(join(dir, "src/new.js"), "utf8"), "new\n");
    assert.equal(branchOf(dir), "HEAD");
  });
});

describe("the base branch", () => {
  test("is read as the clone last fetched it, and a fetch brings the remote's new commits into view", async () => {
    const world = newWorld();
    const seeded = await world.git.baseSha(BASE);
    const pushed = colleaguePushes(world, BASE, "src/new.js", "new\n");
    assert.equal(await world.git.baseSha(BASE), seeded);
    await world.git.fetch();
    assert.equal(await world.git.baseSha(BASE), pushed);
  });

  test("is where a worktree made after the fetch starts", async () => {
    const world = newWorld();
    const pushed = colleaguePushes(world, BASE, "src/new.js", "new\n");
    await world.git.fetch();
    const job = world.job("after-fetch");
    await world.git.ensureWorktree(job.dir, job.branch, BASE);
    assert.equal(await world.git.headSha(job.dir), pushed);
  });

  test("moving on does not move a job's fork point, nor what the job's change is measured to be", async () => {
    const world = newWorld();
    const job = await committedJob(world, "early", { "src/a.js": "one\ntwo\n3\n" });
    colleaguePushes(world, BASE, "src/new.js", "new\n");
    await world.git.fetch();
    assert.equal(await world.git.forkPoint(job.dir, BASE), job.fork);
    assert.notEqual(job.fork, await world.git.baseSha(BASE));
    assert.deepEqual(await world.git.diffStats(job.dir, job.fork), { files: ["src/a.js"], added: 1, removed: 1 });
  });
});

describe("measuring a staged change", () => {
  let world: World;
  before(() => {
    world = newWorld();
  });

  /** The stats with the files in a fixed order: git's own order is not what is being tested. */
  const measured = async (job: Job, base: string, uncounted?: readonly string[]): Promise<unknown> => {
    const stats = await world.git.diffStats(job.dir, base, uncounted);
    return { ...stats, files: stats.files.toSorted((a, b) => a.localeCompare(b)) };
  };

  test("lists every added, changed and deleted file and counts the lines", async () => {
    const job = await stagedJob(world, "measure", { "src/a.js": "one\n2\nthree\nfour\n", "src/new.js": "x\ny\n", "src/b.js": null });
    assert.deepEqual(await measured(job, job.fork), { files: ["src/a.js", "src/b.js", "src/new.js"], added: 4, removed: 3 });
  });

  test("finds nothing in a worktree nobody changed", async () => {
    const job = await stagedJob(world, "untouched", {});
    assert.deepEqual(await world.git.diffStats(job.dir, job.fork), { files: [], added: 0, removed: 0 });
  });

  test("sees only what is staged", async () => {
    const job = await stagedJob(world, "half-staged", { "src/a.js": "staged\n" });
    edit(job.dir, { "src/b.js": "edited, not staged\n", "src/later.js": "not staged either\n" });
    assert.deepEqual(await world.git.diffStats(job.dir, job.fork), { files: ["src/a.js"], added: 1, removed: 3 });
  });

  test("leaves out files the repository ignores", async () => {
    const job = await stagedJob(world, "installed", { "node_modules/dep/index.js": "module.exports = 1;\n", "src/a.js": "one\ntwo\n3\n" });
    assert.deepEqual(await world.git.diffStats(job.dir, job.fork), { files: ["src/a.js"], added: 1, removed: 1 });
  });

  test("lists uncounted files but keeps their lines out of the totals, wherever they sit", async () => {
    const lock = '{\n  "lockfileVersion": 3,\n  "packages": {}\n}\n';
    const job = await stagedJob(world, "lockfiles", { "package-lock.json": lock, "web/package-lock.json": lock, "src/a.js": "one\ntwo\n3\n" });
    assert.deepEqual(await measured(job, job.fork, ["package-lock.json"]), { files: ["package-lock.json", "src/a.js", "web/package-lock.json"], added: 1, removed: 1 });
    assert.deepEqual(await measured(job, job.fork), { files: ["package-lock.json", "src/a.js", "web/package-lock.json"], added: 9, removed: 2 });
  });

  test("lists a binary file without counting lines for it", async () => {
    const job = await stagedJob(world, "binary", { "logo.bin": Buffer.from([0, 1, 2, 3, 0, 255, 254]) });
    assert.deepEqual(await world.git.diffStats(job.dir, job.fork), { files: ["logo.bin"], added: 0, removed: 0 });
  });

  test("measures against the commit it is given, so earlier commits on the branch count from the fork point", async () => {
    const job = await committedJob(world, "second-attempt", { "src/new.js": "x\ny\n" });
    edit(job.dir, { "src/a.js": "one\ntwo\n3\n" });
    await world.git.stageAll(job.dir);
    assert.deepEqual(await measured(job, job.fork), { files: ["src/a.js", "src/new.js"], added: 3, removed: 1 });
    assert.deepEqual(await measured(job, job.sha), { files: ["src/a.js"], added: 1, removed: 1 });
  });
});

describe("the fingerprint of a staged change", () => {
  let world: World;
  before(() => {
    world = newWorld();
  });

  test("is a sha-256 digest that stays the same while the staged change does", async () => {
    const job = await stagedJob(world, "steady", { "src/a.js": "one\ntwo\n3\n" });
    const first = await world.git.diffHash(job.dir, job.fork);
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(await world.git.diffHash(job.dir, job.fork), first);
  });

  test("moves when the staged change moves", async () => {
    const job = await stagedJob(world, "moving", { "src/a.js": "one\ntwo\n3\n" });
    const tested = await world.git.diffHash(job.dir, job.fork);
    edit(job.dir, { "src/a.js": "one\ntwo\n3\nand a line slipped in after the tests ran\n" });
    await world.git.stageAll(job.dir);
    assert.notEqual(await world.git.diffHash(job.dir, job.fork), tested);
  });

  test("moves when another file joins the staged change", async () => {
    const job = await stagedJob(world, "growing", { "src/a.js": "one\ntwo\n3\n" });
    const tested = await world.git.diffHash(job.dir, job.fork);
    edit(job.dir, { "src/extra.js": "extra\n" });
    await world.git.stageAll(job.dir);
    assert.notEqual(await world.git.diffHash(job.dir, job.fork), tested);
  });

  test("differs between two different changes to the same file", async () => {
    const one = await stagedJob(world, "variant-one", { "src/a.js": "one\ntwo\n3\n" });
    const other = await stagedJob(world, "variant-two", { "src/a.js": "one\ntwo\nIII\n" });
    assert.notEqual(await world.git.diffHash(one.dir, one.fork), await world.git.diffHash(other.dir, other.fork));
  });

  test("follows what is staged, not edits that were never staged", async () => {
    const job = await stagedJob(world, "unstaged-edit", { "src/a.js": "one\ntwo\n3\n" });
    const tested = await world.git.diffHash(job.dir, job.fork);
    edit(job.dir, { "src/a.js": "scribbled over, never staged\n" });
    assert.equal(await world.git.diffHash(job.dir, job.fork), tested);
  });
});

describe("committing", () => {
  let world: World;
  before(() => {
    world = newWorld();
  });

  test("records exactly the staged change, as the night shift's bot, and returns the new head", async () => {
    const job = await stagedJob(world, "commit", { "src/fix.js": "fixed\n" });
    edit(job.dir, { "src/a.js": "edited, not staged\n" });
    const sha = await world.git.commit(job.dir, "fix the thing");
    assert.equal(sha, git(job.dir, "rev-parse", "HEAD"));
    assert.equal(git(job.dir, "rev-parse", "HEAD^"), job.fork);
    assert.deepEqual(git(job.dir, "log", "-1", "--format=%an%n%ae%n%cn%n%ce%n%s").split("\n"), [BOT_NAME, BOT_EMAIL, BOT_NAME, BOT_EMAIL, "fix the thing"]);
    assert.equal(git(job.dir, "show", "--format=", "--name-only", "HEAD"), "src/fix.js");
  });

  test("makes no commit when nothing is staged, and returns the head as it is", async () => {
    const job = await committedJob(world, "nothing-new", { "src/fix.js": "fixed\n" });
    edit(job.dir, { "src/a.js": "edited, not staged\n" });
    assert.equal(await world.git.commit(job.dir, "nothing to see"), job.sha);
    assert.equal(git(job.dir, "rev-parse", "HEAD"), job.sha);
    assert.equal(git(job.dir, "log", "-1", "--format=%s"), "change by nothing-new");
  });

  test("hands the message to git as it is, with no shell in between", async () => {
    const message = 'fix: don\'t $(echo injected) `echo injected` "quoted" $HOME; echo injected\n\nA second paragraph,\nkept line by line.';
    const job = await stagedJob(world, "verbatim", { "src/fix.js": "fixed\n" });
    await world.git.commit(job.dir, message);
    assert.equal(git(job.dir, "log", "-1", "--format=%B"), message);
  });

  test("does not run the repository's commit hooks", async () => {
    const hooked = newWorld();
    write(hooked.clone, ".git/hooks/pre-commit", "#!/bin/sh\necho 'this hook lets nothing through' >&2\nexit 1\n");
    chmodSync(join(hooked.clone, ".git/hooks/pre-commit"), 0o755);
    const job = await stagedJob(hooked, "hooked", { "src/fix.js": "fixed\n" });
    assert.throws(() => git(job.dir, "commit", "--quiet", "--message", "by hand"), /lets nothing through/, "the hook stops an ordinary commit");
    assert.notEqual(await hooked.git.commit(job.dir, "by the bot"), job.fork);
    assert.equal(git(job.dir, "log", "-1", "--format=%s"), "by the bot");
  });

  test("fails in a directory that is not a repository", async () => {
    await assert.rejects(world.git.commit(world.dir, "nowhere to commit"), SAYS.notARepository);
  });
});

describe("pushing a job's branch", () => {
  let world: World;
  before(() => {
    world = newWorld();
  });

  test("puts the branch on the remote at the worktree's head", async () => {
    const job = await committedJob(world, "first-push", { "src/fix.js": "fixed\n" });
    assert.equal(await world.git.remoteSha(job.branch), undefined);
    await world.git.push(job.dir, job.branch);
    assert.equal(onRemote(world, job.branch), job.sha);
    assert.equal(await world.git.remoteSha(job.branch), job.sha);
    assert.equal(onRemote(world, BASE), job.fork, "the base branch is not pushed to");
  });

  test("moves the remote branch forward when the job has a new commit", async () => {
    const job = await committedJob(world, "second-push", { "src/fix.js": "fixed\n" });
    await world.git.push(job.dir, job.branch);
    const next = await commitMore(world, job, { "src/fix.js": "fixed better\n" });
    await world.git.push(job.dir, job.branch);
    assert.equal(onRemote(world, job.branch), next);
  });

  test("replaces what it pushed before when the job's branch was rewritten", async () => {
    const job = await committedJob(world, "rewritten", { "src/fix.js": "first try\n" });
    await world.git.push(job.dir, job.branch);
    git(job.dir, "reset", "--quiet", "--hard", job.fork);
    const again = await commitMore(world, job, { "src/fix.js": "second try, from scratch\n" });
    await world.git.push(job.dir, job.branch);
    assert.equal(onRemote(world, job.branch), again);
  });

  test("refuses to overwrite a commit a colleague pushed to the branch, and leaves it on the remote", async () => {
    const job = await committedJob(world, "shared", { "src/fix.js": "fixed\n" });
    await world.git.push(job.dir, job.branch);
    const theirs = colleaguePushes(world, job.branch, "src/review.js", "a person's follow-up\n");
    await commitMore(world, job, { "src/fix.js": "fixed, unaware of the follow-up\n" });
    await assert.rejects(world.git.push(job.dir, job.branch), SAYS.rejected);
    assert.equal(onRemote(world, job.branch), theirs);
  });

  test("can push a branch again that was deleted on the remote, once the clone has fetched", async () => {
    const job = await committedJob(world, "merged-away", { "src/fix.js": "fixed\n" });
    await world.git.push(job.dir, job.branch);
    git(world.remote, "update-ref", "-d", `refs/heads/${job.branch}`);
    assert.equal(await world.git.remoteSha(job.branch), undefined);
    await world.git.fetch();
    await world.git.push(job.dir, job.branch);
    assert.equal(onRemote(world, job.branch), job.sha);
  });
});

describe("when git cannot do what is asked", () => {
  let world: World;
  before(() => {
    world = newWorld();
  });

  test("a base branch the remote does not have is an error that names it", async () => {
    await assert.rejects(world.git.baseSha("release"), /release/);
  });

  test("a remote branch that does not exist is not an error: it has no commit", async () => {
    assert.equal(await world.git.remoteSha("alibi/nobody-pushed-this"), undefined);
  });

  test("asking for the head of a directory that is not a repository is an error", async () => {
    await assert.rejects(world.git.headSha(world.dir), SAYS.notARepository);
  });

  test("staging in a directory that is not a repository is an error", async () => {
    await assert.rejects(world.git.stageAll(world.dir), SAYS.notARepository);
  });

  test("a git program that cannot be started is an error, not a hang", async () => {
    const broken = new Git(join(world.dir, "no-such-git"), world.clone);
    await assert.rejects(broken.fetch(), Error);
    await assert.rejects(broken.headSha(world.clone), Error);
  });
});

describe("the fingerprint of a commit", () => {
  let world: World;
  before(() => {
    world = newWorld();
  });

  test("is the fingerprint the staged change had before it was committed", async () => {
    const job = await stagedJob(world, "sealed", { "src/a.js": "one\ntwo\n3\n", "src/new.js": "new\n" });
    const tested = await world.git.diffHash(job.dir, job.fork);
    const sha = await world.git.commit(job.dir, "the tested change");
    assert.equal(await world.git.commitHash(job.dir, job.fork, sha), tested);
  });

  test("differs when the commit holds something other than what was tested", async () => {
    const job = await stagedJob(world, "swapped", { "src/a.js": "one\ntwo\n3\n" });
    const tested = await world.git.diffHash(job.dir, job.fork);
    edit(job.dir, { "src/a.js": "one\ntwo\n3\nslipped in after the tests ran\n" });
    await world.git.stageAll(job.dir);
    const sha = await world.git.commit(job.dir, "not what was tested");
    assert.notEqual(await world.git.commitHash(job.dir, job.fork, sha), tested);
  });

  test("matches the staged fingerprint whatever prefixes the machine's git is set to print", async () => {
    const job = await stagedJob(world, "configured", { "src/a.js": "one\ntwo\n3\n" });
    git(job.dir, "config", "diff.mnemonicPrefix", "true");
    const tested = await world.git.diffHash(job.dir, job.fork);
    const sha = await world.git.commit(job.dir, "the tested change");
    assert.equal(await world.git.commitHash(job.dir, job.fork, sha), tested);
  });
});

describe("pushing anything but the crew's own branches", () => {
  test("is refused before git is asked: the base branch, a person's branch, a name that climbs out", async () => {
    const world = newWorld();
    const job = await committedJob(world, "overreach", { "src/fix.js": "fixed\n" });
    assert.equal(BRANCH_PREFIX, "alibi/");
    assert.ok(job.branch.startsWith(BRANCH_PREFIX));
    for (const branch of [BASE, "feature/a-persons-branch", "alibi", `${BRANCH_PREFIX}../${BASE}`]) {
      await assert.rejects(world.git.push(job.dir, branch), /refusing to push/, branch);
    }
    assert.equal(onRemote(world, BASE), job.fork, "the base branch is where it was");
    assert.equal(await world.git.remoteSha(job.branch), undefined, "nothing reached the remote");
  });
});
