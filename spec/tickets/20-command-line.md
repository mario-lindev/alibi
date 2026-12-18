# T20 · The command line

## Goal

The `alibi` command line, the doctor, and the entry point. This is the surface a person touches:
start a shift before going home, check on it, pull the plug to see it come back, verify the
receipts in the morning. Every command prints plain sentences and returns an exit code a script
can use.

## Files

- `src/cli.ts` (signatures and doc comments: `spec/contract/src/cli.d.ts`)
- `src/doctor.ts` (signatures and doc comments: `spec/contract/src/doctor.d.ts`)
- `bin/alibi.mjs`

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/util/clock.ts` | T01 | `clockTime`, `formatDuration` |
| `src/util/exec.ts` | T01 | `exec`, `isAlive`, `lastLines`, `resolveBinary` |
| `src/util/fsx.ts` | T01 | `readText` |
| `src/config.ts` | T02 | `AlibiConfig`, `configProblems`, `loadConfig` |
| `src/ledger/ledger.ts` | T03 | `inspectLedger` |
| `src/ledger/audit.ts` | T06 | `audit`, `auditPassed`, `isFinished`, `sealCheck` |
| `src/shift/exit.ts` | T07 | `CannotStart`, `EXIT_CANNOT_START`, `EXIT_DONE`, `EXIT_PAUSED` |
| `src/shift/layout.ts` | T07 | `newRunDir`, `pickRun`, `unfinishedRun`, `workDirFor` |
| `src/world/git.ts` | T08 | `BRANCH_PREFIX`, `QUIET_GIT` |
| `src/world/sonar.ts` | T10 | `Sonar` |
| `src/world/tirion.ts` | T11 | `workerEnv` |
| `src/agents/models.ts` | T12 | `tirionAskArgs` |
| `src/report/words.ts` | T15 | `OUTCOME_LABEL` |
| `src/report/publish.ts` | T16 | `publishReports` |
| `src/shift/shift.ts` | T19 | `(loaded when needed)` |
| `src/shift/supervisor.ts` | T19 | `readSupervisor`, `supervise` |
| `sim/demo.ts` | the kit | `(loaded when needed)` |

## Behaviour

### `bin/alibi.mjs`

Five lines. A `#!/usr/bin/env node` first line; then set `process.env.OMEGA_TELEMETRY` to `"0"`
and `process.env.OMEGA_NO_UPDATE_CHECK` to `"1"`, each only when the operator has not set it
(an unattended agent does not phone home unless asked to); then import `main` from `../src/cli.ts`
with a dynamic `import()` (after the two variables are set) and assign
`process.exitCode = await main(process.argv.slice(2))`.

### `src/cli.ts`: `main(argv, say = console.log)`

Returns the exit code. Everything a command prints goes through `say`, one call per line, so the
tests can read it.

Arguments are parsed with `node:util` `parseArgs`, positionals allowed. Options: `--config`/`-c`
(string, default `alibi.config.json`), `--run` (string), `--hours` (string), `--new`, `--quiet`/`-q`,
`--all`, `--deep`, `--plug`, `--help`/`-h` (booleans), `--seal` (string). The first positional is
the command, the second names a shift.

With no command, or with `--help`: print the usage and return 0. With an unknown command: print
the usage and return 2. The usage text is:

```
alibi: the night shift that can prove what it did

Usage: alibi <command> [options]

  start    work a shift, or carry on with the unfinished one   [--hours N] [--new] [--quiet]
  status   where the shift stands                              [shift]
  plug     pull the plug: kill -9 the running crew             [--all]
  stop     ask the crew to stop cleanly
  verify   check a shift's receipts                            [shift] [--seal HASH]
  report   write the morning report again from the ledger      [shift]
  doctor   check that everything a shift needs is in place     [--deep]
  demo     run a complete shift against a simulated world      [--plug]

Options:
  -c, --config FILE   config file (default: alibi.config.json)
  -h, --help          show this help
```

Otherwise load the config with `loadConfig(process.cwd(), <the config path made absolute>, overrides)`,
where the overrides are `{ shift: { hours } }` when `--hours` is a number above 0, and run the command.

**The shift a command is about** (`status`, `plug`, `stop`, `verify`, `report`) is
`pickRun(config, <the named shift>)` (T07). When there is none, print
`No shift called <name>.` or, with no name, `No shift found in <runsDir>.`, and return 1.

| Command | What it does |
| --- | --- |
| `start` | If `configProblems` finds anything: print `The config is not ready for a shift:` and one `  - <problem>` line each, and return 2. Otherwise carry on with `unfinishedRun(runsDir)` (unless `--new`) or open `newRunDir(runsDir, new Date())`; print `Carrying on with shift <id>.` or `Starting shift <id>.`; then `supervise` the crew command `[process.execPath, <bin/alibi.mjs>, "crew", "--run", <runDir>, "--config", <configPath>]` (plus `--hours <value>` when given), with `maxRestarts` and `keepAwake` from the config. With `--quiet` the crew's output is ignored and the supervisor's lines are not printed (for cron and launchd; the shift log has every line anyway). Afterwards print, by exit code: 0 `Shift over. Morning report: <runDir>/report.html`; 75 ``Stopped. Run `alibi start` to carry on where the crew left off.``; anything else `The crew could not finish. See the last lines above and the shift log.` Return the code. |
| `crew` | One crew process; `start` runs it under the supervisor and it is not in the usage. Without `--run`: print `alibi crew needs --run <directory>` and return 2. Otherwise import `./shift/shift.ts` when needed and return `runCrew(config, <run made absolute>, { onLine: say })`. If that throws: print `alibi: <message>` and return 2 for a `CannotStart`, 1 for anything else. |
| `status` | Write the report files again (`publishReports`) and print where the shift stands (below). Return 0. |
| `plug` | Read the supervisor file. If there is none, or the crew's process is not alive: print `No crew is running for shift <id>.` and return 1. Otherwise send `SIGKILL` to the crew; with `--all`, first to the supervisor too (when alive). Print `Plug pulled: sent SIGKILL to the crew (pid <n>) of shift <id>.` and then `The supervisor (pid <n>) will start a new crew, which carries on from the ledger.` or, with `--all`, ``The supervisor is gone too. Run `alibi start` to carry on.`` Return 0. |
| `stop` | If no supervisor is alive for the shift: `No crew is running for shift <id>.`, return 1. Otherwise send `SIGTERM` to the supervisor, print ``Asked the crew of shift <id> to stop. It records the pause and exits; `alibi start` carries on.``, return 0. |
| `verify` | See below. |
| `report` | `publishReports`, then print `Shift <id>: <the outcome label of each case, joined with ", "; or "no jobs">` and one line `  <path>` per report file. Return 0. |
| `doctor` | `runChecks(config, { deep })`; print one line `  <LEVEL padded to 4>  <name>: <detail>` per check (level in capitals), then `Ready for a shift.` or `<n> thing(s) to fix before a shift.` Return 0 when nothing failed, else 1. |
| `demo` | Import `../sim/demo.ts` when needed and return `runDemo({ plug, say, entry: <bin/alibi.mjs> })`. The simulated world is part of the kit, not of this ticket. |

**`status` prints:**

```
Shift <id> on <repo>: <state>
  opened <HH:MM>, <formatDuration> so far, <n> receipts, last at <HH:MM>
  <merged> merged, <pr-open> waiting for you, <parked + failed> parked, <skipped + dismissed candidates> left for a person, <in-flight> in flight, <not-reached> not reached
  <n> interruption(s) survived; receipts check out | receipts DO NOT check out
  in flight: <title> (attempt <n>)                       one line per case in flight
<an empty line>
<the last 8 lines of shift.log>
```

The state is `closed`; or `open, crew running (pid <n>)` when the supervisor file names a crew
process that is alive; or ``open, no crew running (run `alibi start` to carry on)``.

**`verify`** reads the ledger with `inspectLedger` and prints:

```
Shift <id>: <n> receipts
  PASS|FAIL  <check name>: <detail>                      one line per check
  <the line about the end of the ledger>
  <the line about a torn tail>                           only when the file ends in a partial line
<the verdict>
```

- The checks are `audit(receipts, damage)` (T06), followed by `sealCheck(receipts, <seal>)` when
  `--seal` is given.
- The end of the ledger, when `isFinished`:
  `  The ledger ends with the morning report's receipt, so nothing was cut from the end. Seal: <first 16 characters of the last hash>`.
  Otherwise:
  `  The ledger does not end with the morning report's receipt: the shift is still open, or the end of the ledger is missing.`
- A torn tail:
  `  The file ends in a partial line, as a power cut leaves. It is ignored here, and the crew removes it when it carries on.`
- The verdict: a check failed → `NOT VERIFIED: do not trust this shift's report until you know why.`
  All passed and finished → `VERIFIED: the ledger backs the report.` All passed, not finished →
  `VERIFIED SO FAR: the shift is not finished, and every check passes on the receipts written up to now.`
- Return 0 when every check passed, else 1.

### `src/doctor.ts`: `runChecks(config, { deep })`

Checks, before the team goes home, that a shift can actually run. Each check is
`{ name, level, detail }` with the level `ok`, `warn` or `fail`. In this order:

| Name | What is checked | Detail |
| --- | --- | --- |
| `Node` | Node is 22.18 or newer | ok: the version. fail: `<version> is too old; 22.18 or newer runs the TypeScript sources directly` |
| `config` | one failing check per sentence of `configProblems` | the sentence |
| `git` | `config.gitBin` resolves; run it with `--version` | not found: fail, `<bin> was not found. Install git.` Found: ok on exit 0, else warn; the detail is the last line of its output, or its path when it printed nothing |
| `Tirion` | the same for `config.tirion.bin` | not found: fail, `<bin> was not found. Install Tirion (see the README) or set tirion.bin.` |
| `target repository` | `git -C <target.path> remote get-url origin` | no git: fail, `git was not found`. Non-zero: fail, `<path> is not a git clone with an origin remote`. Else ok, `<path> (origin <url>)` |
| `push access` | only when the target check is ok and git was found: `git -C <target.path> push --dry-run origin HEAD:refs/heads/<BRANCH_PREFIX>doctor-check`, with the environment `{ ...process.env, ...QUIET_GIT }` and a 60-second timeout. A dry run pushes nothing; it shows that git reaches the remote with write access and without asking for a password. | ok: `git can push to origin without asking for a password (dry run; nothing was pushed)`. fail: ``git cannot push to origin unattended (<last line git printed>). Run `gh auth setup-git`, or use an SSH remote whose key is loaded`` |
| `GitHub sign-in` | `gh auth status` | no gh: fail, `the gh command line was not found. Install it from cli.github.com`. Exit 0: ok, `gh is signed in`. Else fail, ``gh is not signed in. Run `gh auth login` `` |
| `SonarQube project` | only when the `sonar-debt` chore is on and a project key is set: `new Sonar(config.sonar, <token from env>).mainGate()` | ok: `<projectKey> on <hostUrl>: quality gate on <defaultBranch> is <status>`. fail: `could not read <projectKey> on <hostUrl> (<why>).`, followed by ` No token in <tokenEnv>; a private project needs one.` when the variable is not set |
| `Tirion's model` | without `deep`: not checked | warn: ``not checked. Run `alibi doctor --deep` to ask Tirion one question and prove a model is connected`` |
| `Tirion's model` | with `deep`: ask Tirion one question in ask mode (`tirionAskArgs(<a result file in a new temp directory>, 60)`, that directory as the working directory, `workerEnv`, the input `Reply with the single word OK.`, a 90-second timeout). The temp directory is removed afterwards. | no Tirion: fail, `Tirion was not found`. Exit 0: ok, `Tirion answered a question, so a model is connected`. Else fail, ``Tirion could not answer (<last 2 lines of its output>). Connect a model with `tirion auth login` or see Tirion's docs`` |

The version commands have a 20-second timeout and `gh auth status` 30 seconds. `BRANCH_PREFIX`
and `QUIET_GIT` come from `src/world/git.ts` (T08).

## Not obvious

- `verify` and `status` must work while a crew is running and on a damaged ledger. They read with
  `inspectLedger` and never open a `Ledger`.
- `plug` is not a test hook. It is how a person (and the demo video) pulls the plug on a real
  shift: `SIGKILL` gives the crew no chance to clean up.
- `shift.ts` is imported only inside the `crew` command and `sim/demo.ts` only inside `demo`, so
  `alibi verify` on a laptop never loads Omega or the simulation.
- The doctor never prints a token. The SonarQube check mentions only the **name** of the
  environment variable.
- The exit codes are part of the interface: 0 done or fine, 1 a check or a lookup failed,
  2 cannot start as configured, 75 stopped on request.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/doctor.test.ts`

- **runChecks, in the simulated world**
  - the running Node is new enough and is named by its version
  - git is found and answers with its version
  - the target repository is a clone with an origin, and both are named
  - the SonarQube project can be read, and its quality gate on the main branch is reported
  - the stand-in Tirion is found
  - the simulated world's configuration has no problems
  - without --deep the model is not checked, and the doctor says how to check it
  - every check has a name of its own and something to say
  - with --deep Tirion is asked a question, and its answer proves a model is connected
- **runChecks, on a setup built for the test**
  - a setup with everything in place passes every check, the deep one included
  - git can push to the remote without asking anyone, and the check itself pushes nothing
  - a remote that cannot be pushed to fails the push check, which says what git said and what to do
  - the push is not tried when there is no clone to push from
  - Tirion is named by the version it reports
  - a signed-in gh is reported as signed in
  - a quality gate that is failing does not fail the check: the project can be read, and its status is reported
  - a missing Tirion program fails the Tirion check, which names the program and says what to do
  - a Tirion that is not on the PATH fails the same way
  - a missing Tirion program fails the deep check too, without anything being run
  - a missing Tirion does not hide what else is in place
  - a Tirion that is there but cannot report its version is a warning, with what it said
  - a Tirion that says nothing about its version is named by where it was found
  - a target path that does not exist fails the target check, which names the path
  - a directory that is not a git repository fails the target check
  - a repository without an origin remote fails the target check
  - a missing target repository does not hide what else is in place
  - a missing git fails the git check and the target check
  - a gh that is not signed in fails the sign-in check and says how to sign in
  - a missing gh fails the sign-in check and says where to get it
  - a SonarQube that cannot be reached fails the check, which names the project and the host
  - a host that is not a URL fails the check instead of stopping the doctor
  - a project that turns the doctor away fails the check, with a hint that names where the token goes
  - with the token in the environment a private project is read
  - a token that is there but refused is not blamed on a missing token
  - SonarQube is not checked while the sonar-debt chore is off
  - every problem in the configuration is a failed check of its own
  - a SonarQube project that is not configured is a configuration problem, not a failed request
  - the deep check asks Tirion one question in ask mode, on standard input
  - the deep check asks its question outside the target repository, in a directory that is gone afterwards
  - a Tirion without a model fails the deep check, with what Tirion said and how to connect one
  - what a failing Tirion printed is reported, whichever stream it printed it on
  - the SonarQube token is never shown, whether the checks pass or fail
  - Tirion is not handed the SonarQube token when it is asked the deep check's question
  - a token gh prints while it reports on the sign-in is never shown

`test/e2e/cli.test.ts`

- **alibi, on a shift that ran to the end**
  - start works the shift and says where the morning report is
  - status says the shift is closed and counts what happened
  - verify passes all five checks and exits 0
  - verify says the ledger is whole and gives its seal, and the seal the report quotes checks out
  - verify tells a ledger that was cut short or damaged from a whole one
  - a shift can be named, and a name that does not exist is said to be unknown
  - report writes the same morning report again from the ledger
  - start has nothing to carry on with, so it opens a new shift
  - plug and stop say so when no crew is running
  - verify fails, loudly, once a single receipt has been edited
- **alibi, before a shift can start**
  - with no command it prints the usage
  - an unknown command prints the usage and fails
  - start lists what is missing from the config instead of starting
  - status says so when there is no shift yet
  - doctor prints one verdict per check and fails only when a check fails
- **alibi, while a shift is running**
  - plug kills the crew, the shift still finishes, and status shows the interruption
  - stop pauses the shift, and the next start carries on with the same one
  - plug --all takes the supervisor down too; start then carries on from the ledger

`test/e2e/plug.test.ts`

- **pulling the plug at a chosen moment**
    - a crew killed at ${drill.point} comes back and finishes without doing anything twice
- **pulling the plug from outside**
  - kill -9 while Tirion is mid-job: the same Tirion session is resumed, not started over
  - three power cuts in one shift are all survived
  - a lock that a killed crew left on Omega's files does not keep the next crew out
  - a polite stop is recorded as a pause, and the next start carries on from there
- **a repository that lives under the home directory**
  - is worked, killed, resumed and finished like any other, and its record writes the home directory as ~
- **the supervisor**
  - gives up, and says so in the ledger, when the crew keeps dying
  - does not restart a crew that says it cannot start
  - a second crew cannot work a shift that already has one

## Acceptance

```
node build/tirion-build.mjs check 20
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
