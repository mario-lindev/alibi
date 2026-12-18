#!/usr/bin/env node
/**
 * SIMULATION ONLY: a stand-in for the `gh` command line. It keeps pull requests and issues in
 * `github.json` inside the simulation directory and performs merges on the local bare remote, so
 * the crew's real GitHub adapter can be exercised without touching github.com.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface SimPr { number: number; branch: string; base: string; title: string; body: string; state: string; headSha: string; comments: string[] }
interface SimIssue { number: number; title: string; body: string; labels: string[]; state: string; comments: string[] }
interface SimGitHub { nextNumber: number; prs: SimPr[]; issues: SimIssue[] }

const simDir = process.env.ALIBI_SIM_DIR ?? "";
if (simDir === "") {
  process.stderr.write("fake-gh: ALIBI_SIM_DIR is not set\n");
  process.exit(1);
}
const stateFile = join(simDir, "github.json");
const remote = join(simDir, "remote.git");
const gitBin = process.env.ALIBI_SIM_GIT ?? "git";
const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const state: SimGitHub = existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, "utf8")) as SimGitHub) : { nextNumber: 1, prs: [], issues: [] };
const save = (): void => writeFileSync(stateFile, JSON.stringify(state, null, 2));
const fail = (message: string): never => {
  process.stderr.write(`fake-gh: ${message}\n`);
  process.exit(1);
};

function git(args: string[], cwd?: string): string {
  const run = spawnSync(gitBin, args, { cwd, encoding: "utf8" });
  if (run.status !== 0) fail(`git ${args.slice(0, 3).join(" ")} failed: ${run.stderr.trim()}`);
  return run.stdout.trim();
}

function branchSha(branch: string): string | undefined {
  const run = spawnSync(gitBin, ["--git-dir", remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { encoding: "utf8" });
  return run.status === 0 ? run.stdout.trim() : undefined;
}

function view(pr: SimPr): Record<string, unknown> {
  const headRefOid = pr.state === "OPEN" ? branchSha(pr.branch) ?? pr.headSha : pr.headSha;
  return { number: pr.number, url: `https://github.example/sim/pull/${pr.number}`, state: pr.state, headRefName: pr.branch, headRefOid, comments: pr.comments.map((body) => ({ body })) };
}

function findPr(number: string | undefined): SimPr {
  const pr = state.prs.find((item) => String(item.number) === number);
  return pr ?? fail(`no pull request #${number}`);
}

function findIssue(number: string | undefined): SimIssue {
  const issue = state.issues.find((item) => String(item.number) === number);
  return issue ?? fail(`no issue #${number}`);
}

function createPr(): void {
  const branch = flag("--head") ?? fail("--head is required");
  const headSha = branchSha(branch) ?? fail(`branch ${branch} is not on the remote`);
  const pr: SimPr = { number: state.nextNumber, branch, base: flag("--base") ?? "main", title: flag("--title") ?? "", body: flag("--body") ?? "", state: "OPEN", headSha, comments: [] };
  state.nextNumber += 1;
  state.prs.push(pr);
  save();
  process.stdout.write(`https://github.example/sim/pull/${pr.number}\n`);
}

/** Squash-merges the branch into the base on the bare remote, through a throwaway clone. */
function mergePr(pr: SimPr): void {
  if (pr.state !== "OPEN") fail(`pull request #${pr.number} is ${pr.state}`);
  const head = branchSha(pr.branch) ?? fail(`branch ${pr.branch} is gone`);
  const expected = flag("--match-head-commit");
  if (expected !== undefined && expected !== head) fail(`head commit is ${head}, not ${expected}`);
  const clone = join(simDir, `merge-${pr.number}`);
  rmSync(clone, { recursive: true, force: true });
  git(["clone", "--quiet", "--branch", pr.base, remote, clone]);
  git(["merge", "--squash", "--quiet", `origin/${pr.branch}`], clone);
  git(["-c", "user.name=sim-merge", "-c", "user.email=sim@example.invalid", "commit", "--quiet", "-m", `${pr.title} (#${pr.number})`], clone);
  git(["push", "--quiet", "origin", `HEAD:${pr.base}`], clone);
  if (argv.includes("--delete-branch")) git(["push", "--quiet", "origin", "--delete", pr.branch], clone);
  rmSync(clone, { recursive: true, force: true });
  pr.state = "MERGED";
  pr.headSha = head;
  save();
}

function handlePr(action: string | undefined): void {
  if (action === "list") {
    const head = flag("--head");
    const openOnly = flag("--state") === "open";
    const found = state.prs.filter((pr) => (head === undefined || pr.branch === head) && (!openOnly || pr.state === "OPEN"));
    process.stdout.write(`${JSON.stringify(found.map(view))}\n`);
  } else if (action === "create") {
    createPr();
  } else if (action === "view") {
    process.stdout.write(`${JSON.stringify(view(findPr(argv[2])))}\n`);
  } else if (action === "merge") {
    mergePr(findPr(argv[2]));
  } else if (action === "comment") {
    findPr(argv[2]).comments.push(flag("--body") ?? "");
    save();
  } else {
    fail(`unsupported: pr ${action}`);
  }
}

function handleIssue(action: string | undefined): void {
  if (action === "list") {
    const open = state.issues.filter((issue) => issue.state.toLowerCase() === "open");
    const shaped = open.map((issue) => ({ number: issue.number, title: issue.title, body: issue.body, url: `https://github.example/sim/issues/${issue.number}`, labels: issue.labels.map((name) => ({ name })) }));
    process.stdout.write(`${JSON.stringify(shaped)}\n`);
  } else if (action === "view") {
    const issue = findIssue(argv[2]);
    process.stdout.write(`${JSON.stringify({ number: issue.number, title: issue.title, comments: issue.comments.map((body) => ({ body })) })}\n`);
  } else if (action === "edit") {
    const issue = findIssue(argv[2]);
    for (const label of (flag("--add-label") ?? "").split(",").filter((name) => name !== "")) {
      if (!issue.labels.includes(label)) issue.labels.push(label);
    }
    save();
  } else if (action === "comment") {
    findIssue(argv[2]).comments.push(flag("--body") ?? "");
    save();
  } else {
    fail(`unsupported: issue ${action}`);
  }
}

if (argv[0] === "pr") handlePr(argv[1]);
else if (argv[0] === "issue") handleIssue(argv[1]);
else if (argv[0] === "auth" && argv[1] === "status") process.stdout.write("github.example\n  SIMULATION: signed in as the stand-in GitHub\n");
else fail(`unsupported command: ${argv.join(" ")}`);
