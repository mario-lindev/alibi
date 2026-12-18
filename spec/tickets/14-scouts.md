# T14 · The scouts

## Goal

The scouts: one per chore. A scout looks at the world and returns **candidates**, plain
descriptions of work the crew could do tonight. Scouts never change anything, and they do not
decide what is attempted: the law does that later, from the fields a scout fills in.

| Chore | What its scout finds |
| --- | --- |
| `sonar-debt` | open SonarQube issues on the main branch |
| `deps` | packages with an update inside their current major version |
| `flaky` | tests that fail on some runs and pass on others |
| `triage` | open GitHub issues nobody has labelled yet |

## Files

- `src/chores/scouts.ts` (signatures and doc comments: `spec/contract/src/chores/scouts.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `Candidate`, `ChoreId` |
| `src/util/exec.ts` | T01 | `discreet`, `exec`, `lastLines`, `resolveBinary` |
| `src/config.ts` | T02 | `AlibiConfig` |
| `src/world/github.ts` | T09 | `GitHub` |
| `src/world/sonar.ts` | T10 | `Sonar` |

## Behaviour

`CHORE_TAG` maps each chore to the short tag used in branch names:
`sonar-debt` → `sonar`, `deps` → `deps`, `flaky` → `flaky`, `triage` → `triage`.

### `scoutSonarDebt(sonar, limit)`

Asks `sonar.openIssues` for every type (`CODE_SMELL`, `BUG`, `VULNERABILITY`) and every severity
(`INFO`, `MINOR`, `MAJOR`, `CRITICAL`, `BLOCKER`), keeps SonarQube's order (cheapest first), and
turns each issue into a candidate:

| Field | Value |
| --- | --- |
| `id` | `sonar-debt:<issue key>` |
| `title` | `<message without one trailing full stop> (<file>:<line>)`, or `(<file>)` when the issue has no line |
| `detail` | `SonarQube issue <key>, rule <rule>: <message>` |
| `files` | the issue's file |
| `ruleKey`, `severity`, `issueType`, `effortMin` | from the issue |
| `line` | only when the issue has one |
| `url` | `sonar.issueUrl(key)` |
| `changesCode` | true |

### `parseOutdated(json)` and `scoutDeps(config, dir, env)`

`parseOutdated` reads the object `npm outdated --json` prints (package name → `current`, `wanted`,
`latest`). Text that is not JSON, and an empty string, give no candidates. A package becomes a
candidate only when it has a `current` and a `wanted`, they differ, and they have the same major
version (the first number, after any leading non-digits such as `^` or `v`):

| Field | Value |
| --- | --- |
| `id` | `deps:<name>@<wanted>` |
| `title` | `Update <name> from <current> to <wanted>` |
| `detail` | `Package: <name> <current> -> <wanted>`, a newline, then `Update the version in package.json and refresh the lockfile if there is one. Nothing else.` |
| `files` | `package.json` |
| `changesCode` | true |

`scoutDeps` runs `config.choreCommands.depsOutdated` in `dir` and parses what lies between the
first `{` and the last `}` of its output. The exit code is ignored: `npm outdated` exits 1 when it
finds something.

### `parseFailures(output)`

Finds failing test names in the output of node:test, TAP and Jest-style reporters.

- A line reports a failure when, after trimming, it starts with `✖`, `×` or `●`, or with
  `not ok <number> -`, followed by at least one space and then the name.
- A duration at the end of the name, such as ` (1.5ms)` or ` (2s)`, is not part of the name.
- The heading `failing tests:` is not a test.
- The file of a failure is the last file seen on an earlier line (or the same line) that ends
  with `test at <path>:<line>:<col>` (node:test; the path may start with `file://`) or that reads
  `FAIL <path>` (Jest). Only paths ending in `.js`, `.ts`, `.jsx`, `.tsx`, `.mjs`, `.cjs`, `.mts`
  or `.cts` count.
- Each name is reported once, with a file when any of its lines had one; without a file the
  `file` key is absent.

`relativeTo(dir, file)` makes a reporter's absolute path relative to the checkout: when `file`
lies under `dir`, or under the real path of `dir` (symbolic links resolved), the result is the
path relative to that root. Any other path is returned as it is.

### `scoutFlaky(config, dir, env)`

Runs the test command (`choreCommands.flakyTest`, or `target.testCommand` when that is empty)
`choreCommands.flakyRuns` times in `dir`. For each run that exits non-zero it parses the failures
and counts, per test name, in how many runs it failed. If no run failed, or every run failed,
there are no candidates: flaky means *some* runs. Otherwise each test that failed in fewer runs
than were made becomes a candidate:

| Field | Value |
| --- | --- |
| `id` | `flaky:<name>`, where `<name>` is the test name after `discreet(name, dir)` (T01): a reporter that names a failing file by its full path gives `./test/a.test.js`, the same every night. A name with no path in it is unchanged |
| `title` | `Flaky test: <name>` |
| `detail` | ``The test "<name>" failed in <count> of <runs> identical runs of `<command>`. Find what it depends on that changes between runs and remove that dependency. Do not delete or skip the test.``, a newline, then the last 20 lines of the output of the first run in which it failed, taken after the output went through `discreet(output, dir)` (T01). The failing names and files are read from the output as it came |
| `files` | the failure's file made relative to `dir`, or empty |
| `changesCode` | true |
| `verify` | `{ command, runs }`: the proof of a flaky fix is the same number of green runs in a row |

Both commands run through `resolveBinary` on `env.PATH` (else the crew's `PATH`), with `env` plus
`CI=1` and a 15-minute timeout. A program that is not found throws `<program> was not found on PATH`.

### `scoutTriage(github, limit)`

`github.openIssues(limit)`, keeping only issues with no label:
`id` `triage:#<number>`, `title` `Issue #<number>: <title>`, `detail` the first 1500 characters of
the body, `files` empty, `url` the issue's, `changesCode` false.

## Not obvious

- Candidate ids must be stable across nights. They are the keys of the cooldown list (T07) and of
  the "already seen this shift" set (T06).
- `changesCode` decides the route: true goes through Tirion and the SonarQube gate, false (triage)
  never touches code.
- An issue body is quoted as data and cut to 1500 characters. It is written by a stranger.
- Keep the regular expressions linear: anchor them, avoid nested repeats, and take the duration
  off the test name with string operations plus one small anchored pattern.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/scouts.test.ts`

- **CHORE_TAG**
  - every chore has a short tag of its own that is safe in a branch name
- **scoutSonarDebt**
  - an open issue becomes a candidate that says what is wrong, where, under which rule, and how much work it is
  - an issue on a whole file has no line, in its title or anywhere else
  - the candidate links to the issue in SonarQube
  - the scout asks for every type and severity, up to the limit: the law decides what is attempted
  - issues the law would refuse are reported all the same, with what the law needs to refuse them
  - the candidates keep the order SonarQube gave the issues in
  - no open issues means no candidates
  - when SonarQube cannot be reached the scout fails rather than report nothing to do
- **parseOutdated**
  - a package with an update inside its major version becomes a candidate to change package.json
  - the detail names the package and both versions on one line, and asks for nothing else to change
  - the update offered is to the wanted version, not to the latest
  - an update to another major version is not offered
  - a package that already has the wanted version is left alone, even when a newer major exists
  - an entry without a current or a wanted version is skipped
  - a version with a prefix is compared by its major number
  - every outdated package gets its own candidate, scoped names included
  - empty output means nothing is outdated
  - output that is not JSON gives no candidates
  - JSON that describes no package versions gives no candidates
- **scoutDeps**
  - the configured command is run and its JSON read, whatever else it prints and however it exits
  - the command is run in the directory the scout was sent to
  - the command sees the environment the scout was given, not the crew's own
  - a command that prints no JSON finds nothing
  - a command named by its full path runs even when the environment names no PATH
  - a command that is not installed is an error that names it
- **parseFailures**
  - node:test output gives each failing test once, with the file it is in
  - failures in several files each get their own file
  - a file given as a file URL is read as a path
  - TypeScript and CommonJS test files are recognised too
  - TAP output gives the failing tests by name
  - Jest-style output gives the failing tests with the file that failed
  - the time a test took is not part of its name, but brackets of its own are
  - indented results of nested tests are found
  - the heading of the list of failing tests is not a test
  - Windows line endings change nothing
  - output without failures gives none
- **relativeTo**
  - a path inside the checkout becomes relative to it
  - a path reported through the checkout's real location becomes relative too
  - a path that is already relative is kept
  - a path outside the checkout is kept
  - a neighbouring directory whose name merely starts the same way is outside the checkout
- **scoutFlaky**
    - always passes
    - fails on the first run
    - fails on the third run
  - a test that fails on some runs and passes on others is a candidate, and one that always passes is not
  - what the candidate keeps of the failing run names files from the checkout, not by where the checkout is on this machine
  - the candidate says how often the test failed, under which command, and that the test must stay
  - the fix is to be verified by the same command, run as many times as the scout ran it
  - without a command of its own the scout runs the target's test command
  - a flaky test whose file the reporter does not show is a candidate without files
  - a failing test that the reporter names by a full path is named from the checkout, the same every night
  - tests that pass on every run give no candidates
  - a test that fails on every run is broken, not flaky, and gives no candidate
  - a test command that is not installed is an error that names it
- **scoutTriage**
  - an open issue without a label becomes a candidate that changes no code
  - an issue that already has a label is left alone
  - GitHub is asked for no more issues than the limit
  - a very long issue is cut to its first 1500 characters
  - an issue without any text is still a candidate
  - an issue that gives orders is a candidate like any other: its text is only reported
- **the scouts in the simulated world**
  - the SonarQube scout finds the seeded debt, cheapest first, each issue linked and located in the source
  - the dependency scout offers the patch update and not the new major version
  - the flaky scout finds the test that depends on earlier runs, in its file
  - the triage scout finds every unlabelled issue, the hostile one included

## Acceptance

```
node build/tirion-build.mjs check 14
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
