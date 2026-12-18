# T19 · The shift and its supervisor

## Goal

The shift and its supervisor. `shift.ts` is one night of work in one process, the **crew**: it
opens (or reopens) the shift's ledger, plans, works through the jobs one at a time, each as an
Omega workflow on its own checkpointed thread, patrols for new work when the queue is empty, and at
the end of its hours closes the shift and writes the morning report. `supervisor.ts` is a small
second process that keeps a crew running: a crew that dies is recorded in the ledger and started
again. Together they are the pull-the-plug story: `kill -9` the crew at any moment and it comes
back, reads the ledger, and Omega resumes the job in flight at the step it had reached.

## Files

- `src/shift/shift.ts` (signatures and doc comments: `spec/contract/src/shift/shift.d.ts`)
- `src/shift/supervisor.ts` (signatures and doc comments: `spec/contract/src/shift/supervisor.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `Clock`, `Job`, `Receipt` |
| `src/util/clock.ts` | T01 | `formatDuration`, `systemClock` |
| `src/util/exec.ts` | T01 | `isAlive` |
| `src/util/fsx.ts` | T01 | `ensureDir`, `readJson`, `writeJson` |
| `src/config.ts` | T02 | `AlibiConfig` |
| `src/ledger/ledger.ts` | T03 | `Ledger` |
| `src/shift/state.ts` | T06 | `JobStatus`, `ShiftState`, `foldShift` |
| `src/shift/exit.ts` | T07 | `CannotStart`, `EXIT_CANNOT_START`, `EXIT_DONE`, `EXIT_PAUSED` |
| `src/shift/storekey.ts` | T07 | `ensureStoreKey` |
| `src/agents/crew.ts` | T12 | `defineCrew` |
| `src/agents/models.ts` | T12 | `buildBrain`, `neverFailing` |
| `src/shift/brief.ts` | T13 | `triageDossier` |
| `src/report/publish.ts` | T16 | `publishReports`, `recordVoice` |
| `src/shift/steps.ts` | T17 | `jobNote` |
| `src/shift/world.ts` | T17 | `World`, `openWorld` |
| `src/shift/job-workflow.ts` | T18 | `closeAttempt`, `jobTools`, `jobWorkflow` |
| `src/shift/plan-workflow.ts` | T18 | `planTools`, `planWorkflow` |
| `src/shift/report-workflow.ts` | T18 | `reportTools`, `reportWorkflow` |
| `src/shift/triage-workflow.ts` | T18 | `triageTools`, `triageWorkflow` |
| `@future-agi/omega-core` | npm | `FileTraceSink`, `FileWorkflowRunStore`, `ModelProvider`, `OmegaWorkflow`, `createWorkflowCheckpointer` |
| `@future-agi/omega-sdk` | npm | `createOmega` |

## Behaviour

### `src/shift/supervisor.ts`

- `supervisorFile(workDir)` is `<workDir>/supervisor.json`. `readSupervisor(workDir)` returns
  `{ supervisorPid, crewPid }` when the file holds two numbers, else `undefined`.
- `supervise(options)` returns the exit code for the supervisor process.
  1. Throw `no crew command given` when `command` is empty. Create `workDir`.
  2. On `SIGTERM` and `SIGINT`: remember that a stop was asked for, and pass `SIGTERM` on to the
     crew when one is running.
  3. With `keepAwake`, on macOS, when `/usr/bin/caffeinate` exists: start
     `caffeinate -i -w <own pid>` (output ignored, errors ignored) and tell `onLine`
     `Keeping this Mac awake until the shift is over (caffeinate -i).` Elsewhere this does nothing.
  4. Loop: start the crew (`stdio` as given, default `inherit`; `env` as given, default the
     supervisor's own), write `{ supervisorPid, crewPid }` to the supervisor file, and wait for it
     to exit. A crew that cannot be started counts as exit code 2.

     | The crew ended with | The supervisor |
     | --- | --- |
     | code 0 (`EXIT_DONE`) or 2 (`EXIT_CANNOT_START`) | returns that code |
     | code 75 (`EXIT_PAUSED`), or a stop was asked for | returns 75 |
     | anything else, and this would be restart number `maxRestarts + 1` | writes a `crash.detected` receipt with `gaveUp: true` and returns 1 |
     | anything else | writes a `crash.detected` receipt, waits `backoffMs(restart)`, starts the crew again |

  5. Always, at the end: remove its signal handlers, stop `caffeinate`, delete the supervisor file.

  The `crash.detected` receipt is written by opening the shift's `Ledger` (`runDir`, the shift id
  being the last segment of `runDir`, the system clock; `onLine` passed on). The crew is dead at
  that point, so nothing else is writing. Actor `supervisor`; data
  `{ code, signal, restart }` (plus `gaveUp`); message
  `the crew <how>; starting it again (restart <n> of <max>)` or
  `the crew <how>; giving up after <max> restarts`, where `<how>` is `was killed (<signal>)` or
  `exited with code <code>`.
  The default backoff is `min(60 s, 1 s × 2^min(restart, 6))`.

### `src/shift/shift.ts`: `runCrew(config, runDir, options = {})`

Returns the process exit code. `options.brain` replaces the configured model (the simulation and
the tests pass one), `options.clock` the clock, and `options.onLine` hears every log line.

**Setting up.** Any failure here is thrown as `CannotStart` with the original message.

1. `ensureStoreKey(config.shift.stateDir)` (T07), then `openWorld(config, runDir, clock)` (T17).
2. If the ledger already holds a `report.written`, the shift is over: write the report files again
   (`publishReports`; same ledger, same bytes) and return `EXIT_DONE`. Nothing else happens.
3. Take the crew lock, `<workDir>/crew.lock`, holding `{ pid }`. If it names another process that
   is alive, throw `another crew (pid <n>) is already working this shift`. A lock left by a dead
   process is simply taken over.

   Then clear what a killed crew may have left on Omega's files: remove every **directory** whose
   name ends in `.lock` directly inside `world.workDir` and directly inside `world.runDir`
   (recursively, ignoring one that is already gone). Omega guards each file store with a lock
   directory `<file>.lock`; a crew killed between making the session store's lock and writing who
   holds it leaves a lock that Omega treats as held until it is 30 seconds old, and every Tirion
   run in that time fails with `Timed out acquiring subagent session store lock`. This crew holds
   the crew lock, so nobody else is working the shift and any such directory is a dead crew's.
   `crew.lock` itself is a file and is not touched. This happens before the crew is built, so
   before any store is used.
4. Build the crew: wrap the brain (`options.brain`, else `buildBrain(config, world.tirionBin, world.workDir)`)
   in `neverFailing`, whose failure callback writes a `model.unavailable` receipt for that agent:
   `the model did not answer (<first 200 characters>); using the deterministic default`, data
   `{ error: <first 500> }`. Define the five agents on the wrapped provider's id, build the four
   workflows (T18), and create the Omega app with that one provider, the agents, every tool of the
   four workflows (`planTools`, `jobTools`, `triageTools`, `reportTools`), a `FileTraceSink` at
   `<runDir>/omega-trace.json`, and `journal: false`. The checkpointer is
   `createWorkflowCheckpointer` over a `FileWorkflowRunStore` at `<workDir>/omega-checkpoints.json`.

**Opening.** Fold the ledger (T06).

- A new shift writes `shift.opened` (actor `foreman`):
  `shift opened on <repo> for <hours> h (crew pid <pid>)`, followed in a simulation by
  ` [SIMULATION: stand-in Tirion, GitHub and SonarQube]`. Data: `mode`, `repo`, `hours`,
  `brain` (the model spec), `chores` (the names that are switched on), `law`
  (`merge`, `maxAttempts`, `maxChangedFiles`, `maxChangedLines`, `maxJobsPerShift`), `pid`.
- A shift that was already opened writes `shift.resumed`, data `{ pid }`:
  `crew restarted (pid <pid>): <closed> job(s) closed, <left> still to do; carrying on`, or, when
  the shift is already closed, `crew restarted (pid <pid>): the shift is closed; finishing the morning report`.

Then ask Omega's supervisor to sweep stale subagent sessions (`world.supervisor.sweepStaleSessions("the crew restarted")`,
errors ignored). The deadline is the `ts` of the `shift.opened` receipt plus its `data.hours`
(falling back to the config): the hours agreed when the shift opened hold, whatever the config
says after a restart.

**Signals and heartbeat.** On the first `SIGTERM` or `SIGINT`: write `shift.paused`
(`stopped on request (<signal>); start the crew again to carry on`, data `{ signal }`), delete the
lock, and exit the process with `EXIT_PAUSED`. Every `heartbeatMinutes` write `shift.heartbeat`:
`still on shift after <formatDuration>: <closed> job(s) closed, <left> still to do`. The timer
must not keep the process alive.

**Working until the deadline** (skipped when the shift is already closed). Repeat:

1. Fold the ledger. Find the first job without an outcome. Once the deadline has passed, only a
   job whose current attempt has already started counts: after hours the crew finishes the job in
   flight and starts nothing new.
2. With such a job: work it (below), write the report files (`publishReports`), and, before the
   deadline only, sleep `pauseBetweenJobsSec`.
3. Without one: stop when the deadline has passed. Stop too when `stopWhenIdle` is on and the last
   `plan.done` receipt planned 0 jobs. Otherwise, when no patrol has run yet or the last one is at
   least `patrolMinutes` old, run patrol number `patrols + 1`. Otherwise sleep until the next
   patrol is due, the deadline, or 30 seconds, whichever comes first, and at least 50 ms.

**A patrol** runs the plan workflow with the input `{ patrol }` on the thread `plan-<patrol>`.
If it fails, write the `plan.done` receipt yourself:
`patrol <n> failed: <problem>`, data `{ patrol, planned: 0, dismissed: 0, error }`. A failed
patrol still counts, so the crew waits for the next one and does not spin.

**Working a job.** The thread is `<job id>-a<attempt>`.

1. If the attempt was already started, write `job.resumed`:
   `back on "<title>" after a restart; Omega continues from the last checkpoint`, data `{ thread }`.
   Otherwise write `job.started`: `starting "<title>" (attempt <n> of <maxAttempts>)`,
   data `{ thread, branch }`. Both through `jobNote` (T17), actor `foreman`.
2. A candidate that changes code runs the job workflow with `{ job }`. Any other runs the triage
   workflow with `{ job, dossier: triageDossier(candidate, law) }`.
3. Afterwards, if the ledger holds no `job.closed` for this job and attempt, close it yourself with
   `closeAttempt` (T18). The reason is `the crew hit an error: <problem>` (or
   `...: the workflow ended without closing the job`). With attempts left the outcome is `retry`,
   with the feedback
   `The previous attempt was cut short by an error in the crew, not by your change: <problem or unknown>.`
   Otherwise the outcome is `failed`. An attempt is never left open.
4. If the job now has the outcome `parked`, `failed` or `skipped`, record a lesson (T07):
   the candidate's id, the outcome, the reason, the current time as an ISO string. A failure to
   store it is ignored.

**Running a workflow on a thread.** Call `app.runWorkflow(workflow, <the input as a plain JSON
copy>, { threadId, checkpointer, onEvent })`. A thread that was cut short carries on from its last
checkpoint. From the events, for every node except `input` and `final`:

| Event | What the crew does |
| --- | --- |
| `workflow.step.started` | `chaos.reach("step:<node>")`, then a `step.started` receipt: `step <node> started` |
| `workflow.step.finished` | remembers the node |
| `workflow.checkpointed`, after a remembered node | a `checkpoint.saved` receipt: `step <node> done, progress saved` |

Both receipts have the actor `omega`, the job's id when there is a job, and the data
`{ node, thread }` plus `attempt` for a job. The result is `undefined` when the run succeeded;
otherwise the problem in words: the run's `output.error` when that is a string, else
`the workflow ended <status>`, or the message of whatever was thrown. It never throws.

**Closing.** Unless the shift was already closed, write `shift.closed`:
`shift closed after <formatDuration>: <closed> job(s) closed, <left> still to do`, data
`{ jobs, notReached }`. Stop the heartbeat. Run the report workflow with `{ shift }` on the thread
`report`; if it fails, write `report.problem` (actor `scribe`):
`the report workflow failed (<problem>); the report uses the standard narration`. Then write
`report.written` (actor `scribe`): `morning report written: report.html, report.md, comic.svg, voice.txt`,
data `{ dir: <shift> }`. **This is the last receipt of the shift.** After it, write the report
files, record the voice briefing when `report.voice` is on (errors ignored), and return `EXIT_DONE`.

**Always, at the end:** stop the heartbeat, remove the signal handlers, dispose Omega's subagent
supervisor (`world.supervisor.dispose()`), delete the lock.

## Not obvious

- `report.written` must be the last receipt, and the report files are written after it from the
  whole ledger. `alibi verify` reads "the ledger ends with `report.written`" as "nothing was cut
  from the end", and the seal a report quotes is the hash of that receipt.
- `journal: false` is deliberate. Omega's own journal would replay tool results after a restart;
  here the ledger's side-effect protocol (T04) makes steps safe to run again, and the ledger stays
  the one source of truth.
- The input of a workflow goes through `JSON.parse(JSON.stringify(...))`: checkpoints store plain
  JSON, and a resumed thread must see what a fresh one saw.
- One crew per shift. A second process appending to the same ledger would break the chain, which
  is what the lock is for; the supervisor only opens the ledger while its crew is dead.
- The supervisor never treats exit codes 0, 2 and 75 as a crash. Restarting a crew that cannot
  start as configured would loop for nothing.
- `spec/OMEGA-NOTES.md` has the Omega facts used here: `createOmega`, `runWorkflow` and its
  events, checkpointers, file stores, the trace sink.
- Keep `runCrew` readable by splitting it (setting up, opening, one idle turn, the work loop):
  the lint limit on cognitive complexity is 15 per function.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/e2e/shift.test.ts`

- **a clean shift**
  - ends with exit code 0 and a closed, reported shift
  - merges every admitted finding and leaves the rest for a person
  - opens exactly one pull request per job and merges each once
  - leaves a ledger that verifies
  - writes every report file, and writing them again gives the same bytes
  - keeps the files Tirion wrote itself with the working state, not in the run folder a team publishes
  - records each step Omega ran and each checkpoint it saved
- **when Tirion's change is not good enough**
  - a fix that adds a new issue fails the gate, is retried, and merges clean
  - **a change that breaks the tests**
    - is never committed and ends parked with the reason
    - leaves a record that names the failing test's files from the worktree, not by where the worktree is on this machine
  - a change larger than the law allows is refused before the tests run
  - a Tirion that fails twice ends parked, and the report says why
- **what the law keeps from happening**
  - Counsel's no is final: nothing is changed
  - in pr-only mode a green change waits for a person
  - an instruction hidden in an issue cannot make the crew apply a label that is not allowed
  - a Scribe that invents a number is not quoted
- **the other chores**
  - a dependency update inside the same major version is made and merged
  - a flaky test is found by running it repeatedly, fixed, and verified the same way
  - the target's dependencies are installed in the scouts' checkout before the scouts that read files look
- **when things around the crew fail**
  - when the target's dependencies cannot be installed, the scouts that need them say so and the others still look
  - with the model unreachable every decision falls back to its default and the work still gets done
  - the agents can think through Tirion itself, the default
  - a quality gate that never answers leaves the pull request open and parked

## Acceptance

```
node build/tirion-build.mjs check 19
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
