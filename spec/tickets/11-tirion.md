# T11 · Tirion as a worker, and running the target's tests

## Goal

Tirion as a worker, and the target's own tests. Every code change the crew makes is written by
Tirion, run headless (`tirion --prompt -`) as an Omega-supervised command-line subagent: Omega
starts it in a sandbox that does not inherit the crew's environment, records the session in a file
store, and enforces a timeout. A small shim process sits between Omega and Tirion so that a coding
agent can never outlive the crew that started it. `checks.ts` runs the target's test command with
the same reduced environment.

## Files

- `src/world/tirion.ts` (signatures and doc comments: `spec/contract/src/world/tirion.d.ts`)
- `src/world/worker-shim.ts` (signatures and doc comments: `spec/contract/src/world/worker-shim.d.ts`)
- `src/world/checks.ts` (signatures and doc comments: `spec/contract/src/world/checks.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `CheckResult`, `TirionOutcome` |
| `src/util/exec.ts` | T01 | `discreet`, `exec`, `isAlive`, `lastLines`, `resolveBinary` |
| `src/util/fsx.ts` | T01 | `ensureDir`, `readJson`, `readText` |
| `src/config.ts` | T02 | `TirionConfig` |
| `@future-agi/omega-core` | npm | `LocalSandbox`, `SubagentSessionRecord`, `SubagentSupervisor`, `createShellSubagentProfile` |

## Behaviour

### `src/world/tirion.ts`

`tirionArgs(config, task)` is the exact command line of one headless run, in this order:

```
--prompt - --mode build --cd <task.cwd> --format result-json --result-file <task.resultFile>
--output-last-message <task.lastMessageFile> --session-id <task.sessionId> --resume-existing
--access <config.access> --prompt-permission-mode allow-and-record --timeout <config.timeoutSec>
--no-memory-auto-save <...config.extraArgs>
```

`--mode build` is left out when `config.extraArgs` itself contains `--mode`: Tirion takes one mode.
The brief is never on the command line. It goes to Tirion's stdin, which is what `--prompt -` asks
for. `spec/SPEC.md` section 7 says what each flag does.

`workerEnv(config, source = process.env)` is an object holding only the variables named in
`config.passEnv` that `source` actually has. Tokens the crew holds do not reach the worker.

`readTirionResult(task, durationMs = 0, resumed = false)` reads `task.resultFile`, the JSON object
Tirion writes for `--format result-json`. It returns `undefined` when the file is missing, is not
JSON, or has no `exit_code`. Otherwise:

| Field | Value |
| --- | --- |
| `ok` | `exit_code` is 0 **and** `exit_classification` is `success` |
| `status` | `exit_classification`, else `outcome.status`, else `unknown` |
| `exitCode` | `exit_code` |
| `sessionId` | `session_id`, else `task.sessionId` |
| `summary` | `final_text` (or, when that is absent, the last-message file) through `discreet(text, task.cwd)`, then its first non-blank line, cut to 240 characters. Tirion works inside the worktree and may name files by their full path; what is kept names them from the worktree (`./src/a.js`) |
| `modelSteps` | `model_steps`, else 0 |
| `durationMs`, `resumed` | as given |
| `error` | `discreet(error, task.cwd)`, only when the result has one |

`class Tirion`, built as `new Tirion(config, bin, supervisor)`:

- `settle(task, timeoutMs = 15000)` is called after a restart, before Tirion is run again. With no
  `task.lockFile` it does nothing. Otherwise it reads a process id from the lock file and waits,
  checking every 100 ms, while the file exists and that process is alive, for at most `timeoutMs`.
  Then it removes the lock file.
- `run(task, resumed)`:
  1. creates the lock file's directory when there is a lock file;
  2. builds an Omega shell subagent profile: id `tirion`, name `Tirion coding agent`, runtime
     `code-agent`, command `process.execPath` (Node), arguments
     `[<path of worker-shim.ts>, "--lock", <lockFile>, <bin>, ...tirionArgs(config, task)]`
     (without the two lock arguments when there is no lock file), env `workerEnv(config)`,
     timeout `(config.timeoutSec + 60) × 1000` ms, and a one-line description;
  3. deletes `task.resultFile`, so a result left by a run that was cut short is never mistaken for
     this run's;
  4. starts the subagent through the supervisor with the brief as the task, a `LocalSandbox` in
     mode `local` rooted at `task.cwd` with `inheritEnv: false`, the parent `{ agentId: "mechanic" }`
     and the metadata `{ job, tirionSession, resumed }`; then waits for it;
  5. returns `readTirionResult(task, <the session's duration or 0>, resumed)`. When there is no
     result file, it returns a failed outcome instead: `ok: false`; `status` is `timed_out` when
     the session's run timed out, else the session's status; `exitCode` is the run's exit code or
     1; `summary` `""`; `modelSteps` 0; and `error` is the last 4 lines of the run's stderr (or
     stdout), or the session's error or status when there was no run, through
     `discreet(text, task.cwd)`; or `Tirion produced no result` when all of that is empty.

`spec/OMEGA-NOTES.md` ("Subagents") has the Omega calls: `createShellSubagentProfile`,
`LocalSandbox`, `supervisor.start`, `supervisor.wait`, and the shape of a session record.

### `src/world/worker-shim.ts`

A script, not a module: `node worker-shim.ts [--lock <file>] <program> [args...]`.

- With no program it prints `worker-shim: no program given` to stderr and exits 2.
- It starts the program with its own stdin piped to the program's stdin, and stdout and stderr
  inherited. With `--lock` it writes its **own** process id plus a newline to the file.
- Every 250 ms it compares `process.ppid` with the value it had at the start. When that changes
  (the crew died and the shim was adopted), it stops the worker: `SIGTERM` now, `SIGKILL` two
  seconds later. `SIGTERM`, `SIGINT` and `SIGHUP` sent to the shim stop the worker the same way.
- When the worker closes, the shim removes the lock file and exits with the worker's exit code;
  with 143 when a signal ended the worker; with 1 when neither is known. When the worker cannot
  be started it prints `worker-shim: <message>` and exits 127.

### `src/world/checks.ts`

- `runCheck(command, { cwd, env, timeoutMs })` runs the command once. The program is resolved on
  `env.PATH` (else the crew's own `PATH`). A program that is not found is a failed check, not an
  exception: `{ ok: false, command, exitCode: 127, durationMs: 0, tail: "<program> was not found on PATH" }`.
  Otherwise it runs in `cwd` with `env` plus `CI=1`, for at most `timeoutMs` (default 15 minutes).
  `ok` is exit 0 and not timed out. `command` is the words joined with spaces, as they were given.
  `tail` is stdout followed by stderr, through `discreet(text, cwd)` (T01), then its last 25
  non-empty lines, cut to its last 3000 characters. Make it discreet **before** cutting: a cut can
  land in the middle of a path, and half a path is not recognised. The result: a stack trace in a
  receipt reads `file://./test/feed.test.js:12:3`, wherever the worktree is on the machine.
- `runCheckRepeatedly(command, runs, options)` runs it up to `runs` times and stops at the first
  failure, whose tail gets the first line `run <k> of <runs> failed`. `durationMs` is the total.
  When every run passes and `runs` is more than 1, `command` ends with ` (x<runs>)`. With `runs`
  below 1 nothing runs and the result is a failed check with the tail `no runs were requested`.

## Not obvious

- Without the shim, a killed crew would leave a coding agent editing files with nobody watching,
  and the restarted crew would start a second one on the same session. The shim plus `settle` is
  what makes "two Tirions never edit the same worktree" true.
- `settle` must clear a lock nobody holds any more (a power cut took the shim too). That is why
  it checks whether the process is alive and does not just wait for the file to go away.
- `--session-id` together with `--resume-existing` is the crash recovery: the same command run
  again reopens the same conversation and does not start the work over. A session id uses letters,
  digits, `.`, `_` and `-`, and must not start with `sess_`.
- Locate the shim relative to the module (`new URL("./worker-shim.ts", import.meta.url)`), not
  relative to the working directory.
- In the shim, attach an `error` handler to the worker's stdin and `unref()` the two-second kill
  timer, so the shim's exit is never held up or crashed by a worker that left early.
- The profile's timeout is one minute longer than Tirion's own, so Tirion gets to stop itself and
  write its result file before Omega steps in.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/tirion.test.ts`

- **the command line for one headless run**
  - has Tirion read the brief from standard input, and keeps the brief itself off the command line
  - points Tirion at the job's worktree, session and result files, and asks for a result in JSON
  - always resumes the session when it exists, so a restarted crew can run the very same command
  - carries the configured access mode and time limit
  - lets nothing wait for a person: permission prompts are allowed and recorded, and memory is not saved
  - ends with the config's extra arguments, in their order
- **the worker's environment**
  - holds the variables the config names, with the crew's values, and no others
  - leaves out a named variable the crew does not have
  - is empty when the config names nothing
  - is taken from the crew's own process unless another source is given
- **reading the result file of a finished run**
  - a successful run reads as ok, with Tirion's session, its step count and the first line of what it said
  - how long the run took and whether it was a resume are the caller's to tell
  - a failed run reads as not ok, with its exit code, its classification and Tirion's error
  - a run is only ok when Tirion both exits with 0 and calls it a success
  - the status is Tirion's classification, or else the status of its outcome
  - what Tirion left out is filled in: the task's session id, no model steps, an empty summary
  - the summary comes from the last-message file when the result carries no final text
  - the summary is the first line that says something, cut to 240 characters
  - what Tirion said is kept without the worktree's place on this machine: files are named from the worktree
  - so is the error of a run that failed
  - no result file means there is no result
  - a result file that is empty, cut off or not a result at all means there is no result
- **a run, as the worker sees it**
  - the brief arrives on standard input, in the job's worktree, with the command line the adapter promises
  - only the environment variables the config names are passed on: what else the crew holds stays with the crew
- **a run, as the crew hears of it**
  - a worker that reports success is a successful run, told in the worker's own words
  - a run that resumes an earlier session says so
  - a worker that reports its own failure is a failed run with the worker's account of it
  - a worker that crashes is a failed run with its exit code and its last words
  - a worker that ends without writing a result is a failed run that says so
  - a result the worker left half written counts as no result
  - a result left behind by an earlier run is not taken for this run's
  - a Tirion that cannot be started is a failed run that names the program, not an exception
- **a run under the supervisor**
  - is recorded as a session for its job, with a deadline that leaves Tirion its own time limit
  - is stopped at the supervisor's deadline and reported as timed out
  - is a failed run, with the supervisor's reason, when the supervisor refuses to start another worker
- **the lock of a running worker**
  - names a live process while the worker runs, and is gone when the run is over
  - is not needed: a task without one runs all the same
- **settling a task after a restart**
  - waits until the process that holds the lock has stopped, then clears the lock
  - clears a lock whose holder is long gone, without waiting
  - clears a lock that names no process at all
  - has nothing to wait for when there is no lock file, or the task keeps no lock
  - does not wait longer than it is told to for a holder that stays
- **when the crew dies while its worker runs**
  - the worker is stopped, and settling the task waits until it is
- **with the stand-in Tirion of the simulated world**
  - the change the brief asks for is made in the worktree, and Tirion's account of it comes back
  - a failure of the model behind Tirion is a failed run with Tirion's error, and no change
  - extra arguments reach Tirion: asked in ask mode it answers, opens no session and changes nothing
- **a run cut short when its crew died**
  - is finished by the next crew in the same Tirion session

`test/unit/checks.test.ts`

- **running a check**
  - a command that exits with 0 is a passed check, shown as it was given, with what it printed and how long it took
  - a command that exits with another code is a failed check, with that code and what it printed on both streams
  - the check runs in the directory it is given, and what is kept of its output calls that directory '.'
  - a stack trace in the output names files from the worktree, not by where the worktree is on this machine
  - the home directory is written as '~' in what is kept, and a password inside a URL is left out
  - the check sees the environment it is given, marked as CI, and none of what else the crew holds
  - a program given by name is found on the PATH of the check's environment
  - a program given by name is found on the crew's own PATH when the check's environment has none
  - a program that is not there is a failed check that names it, not an exception
  - a command with nothing in it is a failed check
  - only the end of a long output is kept: its last 25 lines, blank ones not counted
  - the end that is kept stays short however long the lines are
  - a check that runs past its time limit is stopped and fails
- **running a check several times over**
  - every run is made when they all pass, and the result says how many there were
  - it stops at the first run that fails, and says which run that was and what it printed
  - the time it reports is that of all its runs together
  - a single run is reported as the plain command
  - asking for no runs at all is a failed check that says so, and runs nothing
  - a program that is not there fails on the first run
- **the worker shim, running a worker to its end**
  - without a program to run it says so and exits with 2
  - hands its input to the worker, passes the worker's output on, and exits with 0 when the worker does
  - gives the worker its arguments exactly as they came
  - exits with the worker's own exit code, with what the worker wrote on either stream
  - exits with a failure of its own when the worker is killed rather than exiting
  - reports a worker that cannot be started on standard error and exits with 127
  - is not troubled by a worker that leaves without reading its input
- **the worker shim, standing guard over a worker**
    - told to stop with ${signal}, it stops the worker first and then exits with a failure
  - a worker that shrugs off the request to stop is killed all the same
  - when the process that started the shim dies, the worker is stopped
- **the worker shim, keeping a lock**
  - the lock file holds the shim's process id while the worker runs, and is removed when the worker has stopped
  - the worker gets none of the lock's arguments
  - the lock is removed when the shim was told to stop
  - no lock is left behind when the worker could not be started, or none was named

## Acceptance

```
node build/tirion-build.mjs check 11
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
