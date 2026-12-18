# T08 · The git adapter

## Goal

Git on the target repository. Each job works in its own worktree on its own branch, so a
half-finished change never touches the checkout a person works in, and a restarted crew finds the
change where it was left. This adapter is also where two of the crew's promises are kept: the
change that is committed is the change that was tested (fingerprints), and the crew pushes only
its own branches.

## Files

- `src/world/git.ts` (signatures and doc comments: `spec/contract/src/world/git.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `DiffStats` |
| `src/util/exec.ts` | T01 | `exec`, `execOk` |
| `src/util/hash.ts` | T01 | `sha256` |

## Behaviour

`new Git(bin, repoPath)`. Every git command runs through `execOk` with `bin`, a five-minute
timeout, the environment `{ ...process.env, ...QUIET_GIT }`, and `repoPath` as the working
directory unless the method takes a worktree `dir`. A git failure therefore throws with git's own
words. The exceptions are named below.

Constants: `BRANCH_PREFIX = "alibi/"`, `BOT_NAME = "Alibi night shift"`,
`BOT_EMAIL = "alibi-night-shift@users.noreply.github.com"`, and
`QUIET_GIT = { GIT_TERMINAL_PROMPT: "0" }`: git never stops to ask a question at night. With it, a
missing credential is an error the crew can record, not a prompt nobody is there to answer.

| Method | git command, and what comes back |
| --- | --- |
| `fetch()` | `fetch --prune origin` |
| `ensureWorktree(dir, branch, base)` | If `dir` exists: nothing, `{ created: false }`. Else `worktree prune`, then check for the local branch with `rev-parse --verify --quiet refs/heads/<branch>` (plain `exec`: a non-zero exit only means "no such branch"). Branch known: `worktree add <dir> <branch>`. Unknown: `worktree add -b <branch> <dir> origin/<base>`. Returns `{ created: true }`. |
| `removeWorktree(dir)` | nothing when `dir` does not exist; else `worktree remove --force <dir>` with plain `exec` (a failure is ignored) |
| `stageAll(dir)` | `add -A` in `dir` |
| `diffStats(dir, base, uncounted = [])` | `diff --cached --numstat <base>` in `dir`. Each output line is `added<TAB>removed<TAB>file`; lines without a third field are skipped. Every file is listed. Its line counts are added to the totals unless the file's **base name** is in `uncounted`. A count that is not a number (git prints `-` for binary files) counts as 0. |
| `forkPoint(dir, base)` | `merge-base HEAD origin/<base>` in `dir`, trimmed |
| `scoutWorktree(dir, base)` | If `dir` exists: `checkout --quiet --detach origin/<base>` in `dir`. Else `worktree prune`, then `worktree add --detach <dir> origin/<base>`. |
| `diffHash(dir, base)` | sha256 of the patch of `--cached <base>` in `dir` (see below) |
| `commitHash(dir, base, sha)` | sha256 of the patch of `<base> <sha>` in `dir` |
| `headSha(dir)` | `rev-parse HEAD` in `dir`, trimmed |
| `baseSha(base)` | `rev-parse origin/<base>`, trimmed |
| `commit(dir, message)` | Run `diff --cached --quiet` in `dir` with plain `exec`. A non-zero exit means something is staged: commit it with `-c user.name=<BOT_NAME> -c user.email=<BOT_EMAIL> commit --no-verify -m <message>`. Either way, return `headSha(dir)`. |
| `push(dir, branch)` | Refuse first (see below). Then `push --force-with-lease origin HEAD:refs/heads/<branch>` in `dir`. |
| `remoteSha(branch)` | `ls-remote origin refs/heads/<branch>`; the text before the first tab, trimmed, or `undefined` when there is none |

### The patch behind both fingerprints

Both fingerprints hash the output of the same command, so that the fingerprint of a commit equals
the fingerprint the staged change had before it was committed:

```
git diff --full-index --no-ext-diff --no-textconv --no-color --src-prefix=a/ --dst-prefix=b/ <range>
```

### The push guard

`push` throws, before git is called, when the branch does not start with `alibi/` or contains
`..`: `refusing to push <branch>: the crew pushes only its own alibi/ branches`.

## Not obvious

- The flags of the patch command are there because a machine's git settings (a mnemonic prefix,
  an external diff tool, colour) would otherwise change the text and so the fingerprint. Both
  fingerprints must go through the one helper.
- `commit` with nothing staged returns the current head and does not fail. After a crash between
  the commit and its receipt, the step runs again and must change nothing.
- `--no-verify` skips the target's commit hooks on purpose: nobody is there to answer one at
  night, and the change has been through the tests and still has the SonarQube gate ahead of it.
  Say so in the method's doc comment.
- `--force-with-lease` makes a push fail, not overwrite, when someone else moved the branch.
- The bot identity is passed with `-c` on the command line. Never write to the target's git config.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/git.test.ts`

- **questions nobody is there to answer**
  - git is told never to prompt for a password, so a missing credential is an error and not a wait
- **a job's worktree**
  - is created on the job's own branch at the remote's base, and leaves the main checkout alone
  - is reused as it stands when an earlier process left it behind
  - is gone after it is removed, even when it held uncommitted work
  - comes back on its branch, with the commits made there, after it was removed
  - can be created again after its directory was deleted behind git's back
  - removing one that was never made does nothing
  - cannot be created from a base branch the remote does not have
- **the scout's worktree**
  - is a detached checkout of the remote's base, apart from the main checkout
  - moves to the newest base each time it is asked for after a fetch
- **the base branch**
  - is read as the clone last fetched it, and a fetch brings the remote's new commits into view
  - is where a worktree made after the fetch starts
  - moving on does not move a job's fork point, nor what the job's change is measured to be
- **measuring a staged change**
  - lists every added, changed and deleted file and counts the lines
  - finds nothing in a worktree nobody changed
  - sees only what is staged
  - leaves out files the repository ignores
  - lists uncounted files but keeps their lines out of the totals, wherever they sit
  - lists a binary file without counting lines for it
  - measures against the commit it is given, so earlier commits on the branch count from the fork point
- **the fingerprint of a staged change**
  - is a sha-256 digest that stays the same while the staged change does
  - moves when the staged change moves
  - moves when another file joins the staged change
  - differs between two different changes to the same file
  - follows what is staged, not edits that were never staged
- **committing**
  - records exactly the staged change, as the night shift's bot, and returns the new head
  - makes no commit when nothing is staged, and returns the head as it is
  - hands the message to git as it is, with no shell in between
  - does not run the repository's commit hooks
  - fails in a directory that is not a repository
- **pushing a job's branch**
  - puts the branch on the remote at the worktree's head
  - moves the remote branch forward when the job has a new commit
  - replaces what it pushed before when the job's branch was rewritten
  - refuses to overwrite a commit a colleague pushed to the branch, and leaves it on the remote
  - can push a branch again that was deleted on the remote, once the clone has fetched
- **when git cannot do what is asked**
  - a base branch the remote does not have is an error that names it
  - a remote branch that does not exist is not an error: it has no commit
  - asking for the head of a directory that is not a repository is an error
  - staging in a directory that is not a repository is an error
  - a git program that cannot be started is an error, not a hang
- **the fingerprint of a commit**
  - is the fingerprint the staged change had before it was committed
  - differs when the commit holds something other than what was tested
  - matches the staged fingerprint whatever prefixes the machine's git is set to print
- **pushing anything but the crew's own branches**
  - is refused before git is asked: the base branch, a person's branch, a name that climbs out

## Acceptance

```
node build/tirion-build.mjs check 08
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
