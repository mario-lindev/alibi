# T07 · Housekeeping: exit codes, layout, store key, crash drill, lessons

## Goal

Five small modules the shift leans on: the exit codes the crew and its supervisor agree on, where
things live on disk, the key Omega encrypts its stores with, the pull-the-plug drill, and what the
crew remembers from one night to the next.

## Files

- `src/shift/exit.ts` (signatures and doc comments: `spec/contract/src/shift/exit.d.ts`)
- `src/shift/layout.ts` (signatures and doc comments: `spec/contract/src/shift/layout.d.ts`)
- `src/shift/storekey.ts` (signatures and doc comments: `spec/contract/src/shift/storekey.d.ts`)
- `src/shift/chaos.ts` (signatures and doc comments: `spec/contract/src/shift/chaos.d.ts`)
- `src/shift/lessons.ts` (signatures and doc comments: `spec/contract/src/shift/lessons.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/util/clock.ts` | T01 | `shiftIdFor` |
| `src/util/fsx.ts` | T01 | `ensureDir`, `writeAtomic` |
| `src/config.ts` | T02 | `AlibiConfig` |
| `src/ledger/ledger.ts` | T03 | `readLedger` |
| `src/shift/state.ts` | T06 | `foldShift` |
| `@future-agi/omega-memory` | npm | `FileMemoryStore` |

## Behaviour

### `src/shift/exit.ts`

`EXIT_DONE = 0` (the shift is over and the morning report is written), `EXIT_CANNOT_START = 2`
(a missing program, a bad config; restarting will not help), `EXIT_PAUSED = 75` (asked to stop and
stopped cleanly; start again to carry on). `class CannotStart extends Error` is thrown when the
crew cannot start as configured; its message says what to fix.

### `src/shift/layout.ts`

```
<runsDir>/<shift>/           the shift's record: ledger.jsonl, shift.log, the reports, Tirion's
                             result files. Safe to publish; this is the run log.
<stateDir>/shifts/<shift>/   the shift's working state: Omega checkpoints, worker sessions, git
                             worktrees, locks. Never published.
<stateDir>/lessons.json      what the crew remembers across nights.
```

| Function | What it returns |
| --- | --- |
| `workDirFor(config, runDir)` | `<shift.stateDir>/shifts/<last segment of runDir>` |
| `runDirs(runsDir)` | every directory in `runsDir` that holds a `ledger.jsonl`, as full paths, sorted by name (shift ids sort by time). `[]` when `runsDir` does not exist. |
| `unfinishedRun(runsDir)` | the newest run, if its ledger has no `report.written` yet; else `undefined`. Only the newest is looked at. |
| `pickRun(config, named)` | no name: the newest run. A name: first as a path (absolute, or resolved against the current directory) that holds a `ledger.jsonl`; else `<runsDir>/<named>` when that holds one; else `undefined`. |
| `newRunDir(runsDir, now)` | `<runsDir>/<shiftIdFor(now)>`, or the same with `-2`, `-3`, ... appended: the first that holds no `ledger.jsonl` yet. Creates nothing. |

### `src/shift/storekey.ts`: `ensureStoreKey(stateDir, env = process.env)`

Omega encrypts its file stores and by default keeps the key in the home folder. The crew keeps its
own key next to its working state, so a shift touches nothing outside the project.

- If `env.OMEGA_STORE_ENCRYPTION` is `off` (any case, trimmed), or `env.OMEGA_STORE_KEY` is set to
  something other than blanks: change nothing and return `"operator"`.
- Otherwise create `stateDir`; if `<stateDir>/store.key` does not exist, write 32 random bytes
  there as base64 plus a newline, readable by the owner only (mode `0o600`), failing if the file
  already exists; then read the file, set `env.OMEGA_STORE_KEY` to its trimmed content, and return
  `"project"`.

### `src/shift/chaos.ts`: the pull-the-plug drill

`new Chaos(point, marker)`; an `undefined` point means the drill is off. `armed` is true when the
point is not empty and the marker file does not exist. `reach(point)` does nothing unless the
drill is armed and the reached point **starts with** the configured one. Then it writes the
reached point plus a newline to the marker file (atomically) and kills its own process with
`SIGKILL`: no cleanup, no goodbye, exactly like a power cut. Because the marker now exists, the
restarted crew is not killed again.

Points the crew announces (in later tickets): `step:<node>` when a workflow step is about to run,
and `effect:<key>` when a side effect has happened and its receipt is not written yet.

### `src/shift/lessons.ts`

`new Lessons(path)` creates the parent directory and opens an Omega `FileMemoryStore` at `path`.

- `learn(lesson)` stores one record: kind `episodic`, scope `workspace`, workspace id
  `alibi-night-shift`, content `<candidate> ended <outcome>: <reason>`, tags
  `["alibi-lesson", <outcome>]`, importance `0.5`, and the four fields of the lesson as metadata.
- `all()` lists the store's `workspace` records and returns a `Lesson` for each whose metadata has
  a string `candidate` and a string `at`; other records are skipped.
- `cooling(now, nights)` returns a map from candidate id to reason for every lesson younger than
  `nights` days (age from `at` to `now`, at least 0 and strictly less than `nights` × 24 h). The
  reason is `<outcome> on <first 10 characters of at>: <reason>`. A later lesson about the same
  candidate replaces an earlier one.

## Not obvious

- `ensureStoreKey` writes with the exclusive flag and ignores a failure of that write: two
  processes can race to create the key, and the loser must read the winner's file, not overwrite it.
- `Chaos.reach` writes the marker **before** the kill. The other way round, the drill would fire
  again on every restart and the shift would never finish.
- `unfinishedRun` and `pickRun` read ledgers with `readLedger`, never by opening a `Ledger`:
  looking at a shift must not repair or lock anything.
- `spec/OMEGA-NOTES.md` has the facts about `FileMemoryStore` (`put`, `list`).

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/housekeeping.test.ts`

- **exit codes**
  - the crew and its supervisor agree on 0 for a finished shift, 2 for cannot start and 75 for paused
  - CannotStart is an error that says what to fix and can be told apart from any other error
- **where a shift lives on disk**
  - a shift's working state lives under the state directory, in a folder named after the shift
  - a runs directory that does not exist yet has no shifts
  - only folders that hold a ledger count as shifts
  - shifts are listed oldest first, whatever order their folders were made in
  - there is no shift to carry on with before the first one has started
  - the newest shift is the one to carry on with until its morning report is written
  - a shift that is closed but not yet reported is still unfinished
  - a shift whose ledger is still empty is unfinished
  - once the newest shift has its morning report there is nothing to carry on with
  - an older shift that never finished is not picked up again once a newer one is done
  - without a name the newest shift is picked, and nothing when there is none
  - a shift can be named by its id, finished or not
  - a shift can be named by its path, absolute or relative to the current directory
  - a name that matches no shift picks nothing
  - a new shift gets a folder in the runs directory, named after the minute it opens
  - a second and a third shift opening in the same minute get folders of their own
  - a folder that holds no ledger yet is not taken
  - shifts opened in the same minute, and one opened a minute later, list in the order they were opened
- **the key for Omega's stores**
  - a key the operator set is respected: none is created and theirs is left alone
  - with store encryption switched off no key is created
  - the first shift creates a random 32-byte key next to the working state and hands it to Omega
  - the key file can be read and written by its owner only
  - later shifts use the key that is already there and leave the file as it is
  - a blank OMEGA_STORE_KEY counts as not set
  - an encryption setting other than off does not stand in for a key
  - every project gets a key of its own
  - unless told otherwise, the key goes into the environment of the process that asked
  - when the key cannot be stored the crew gets an error, not a shift without a key
- **the pull-the-plug drill**
  - a drill with no point set is never armed, and reaching any point is harmless
  - an armed drill lets every point but its own pass
  - a drill that has already fired is disarmed and lets its own point pass
  - reaching the armed point kills the process on the spot with SIGKILL, and only the first time
  - the drill fires at any point that starts with the armed one, and its marker says which point that was
- **lessons from one night to the next**
  - a crew that has learned nothing remembers nothing and leaves no candidate alone
  - every lesson learned is remembered as it was given
  - lessons outlive the crew that learned them, in a state directory that did not exist before
  - a candidate is left alone from the moment its lesson is learned
  - a candidate is left alone up to the last moment of its cooldown and is free exactly when it ends
  - the cooldown lasts as many nights as asked for
  - a cooldown of zero nights leaves no candidate alone
  - each candidate cools down on its own clock, and a candidate without a lesson is never held
  - the reason for leaving a candidate alone names the outcome, the day and what went wrong
  - a newer lesson about the same candidate starts its cooldown again
  - records in the memory store that are not lessons are ignored

## Acceptance

```
node build/tirion-build.mjs check 07
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
