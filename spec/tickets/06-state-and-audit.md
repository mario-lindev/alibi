# T06 · Shift state and the audit

## Goal

Two readings of the ledger. `foldShift` turns the receipts into where the shift stands: the queue,
each job's attempt and outcome, the patrol count. There is no second state file to fall out of
step after a crash. `audit` is the set of checks behind `alibi verify`: what anyone can run against
a shift's ledger to decide whether its morning report can be believed. The audit reads receipts and
nothing else. It does not call the law or any adapter, so it is a second reading of the same
facts, not a repeat of the first.

## Files

- `src/shift/state.ts` (signatures and doc comments: `spec/contract/src/shift/state.d.ts`)
- `src/ledger/audit.ts` (signatures and doc comments: `spec/contract/src/ledger/audit.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `Candidate`, `Job`, `JobOutcome`, `Receipt` |
| `src/ledger/ledger.ts` | T03 | `LedgerDamage`, `verifyChain` |

## Behaviour

### `src/shift/state.ts`: `foldShift(receipts)`

Walk the receipts in order. The same receipts always give the same state.

| Receipt | Effect on the state |
| --- | --- |
| `shift.opened` | `opened` is that receipt |
| `shift.closed` | `closed` is that receipt |
| `report.written` | `reported` becomes true |
| `plan.done` | `patrols` goes up by one; `lastPatrolAt` is its `ts` |
| `candidate.dismissed` | `data.candidate.id` joins `seen` |
| `job.planned` (has a `job`) | `data.candidate.id` joins `seen`; the job is added (or replaced) as `{ id, candidate, attempt: 1, branch: String(data.branch), feedback: "" }`, not started |
| `job.started` for a known job, with `data.attempt` equal to the job's current attempt | `started` becomes true |
| `job.closed` for a known job, with `data.attempt` equal to the job's current attempt | see below |

A `job.closed` for the current attempt first copies `data.pr` (when a number) and `data.prUrl`
(when a string) onto the status. Then, when `data.outcome` is `retry`: the attempt goes up by one,
`feedback` becomes `data.feedback` (or `""` when that is not a string), `started` goes back to
false, and the job has no outcome. Any other outcome ends the job: `outcome` is set and `reason`
is `data.reason` (or `""`).

Receipts about a job nobody planned, and `job.started` or `job.closed` receipts for an attempt
other than the current one, change nothing. `jobs` keeps the order in which jobs were planned.
`patrols` starts at 0 and `reported` at false.

### `src/ledger/audit.ts`

`audit(receipts, damage = [])` returns five checks, in this order, each `{ name, ok, detail }`.
`damage` is what `inspectLedger` found wrong with the file. `auditPassed(checks)` is true when
every check is ok. A check returns the first failure it finds.

**1. `receipt chain`**

| Finding | ok | Detail |
| --- | --- | --- |
| any damage | no | `line <n> of the ledger <problem>` (the first entry) |
| no receipts | no | `the ledger has no receipts, so nothing backs a report` |
| chain problems | no | `receipt <seq>: <problem> (<count> problem(s) in all)` |
| otherwise | yes | `<n> receipts, each one hashed over the one before; head <first 12 characters of the last hash>` |

**2. `no side effect twice`.** Walk the `effect.*` receipts keeping, per key, whether its last
word is an intent (the key is *open*). An `effect.intent` opens its key. An `effect.failed` closes
it and is counted. An `effect.replayed` is counted. An `effect.done` closes its key and is counted
per key; if the key was not open, the done was *unannounced*.

| Finding | ok | Detail |
| --- | --- | --- |
| a key done more than once | no | `recorded as done more than once: <keys>` |
| an unannounced done | no | `recorded as done without being announced first: <keys>` |
| the ledger holds a `report.written` and a key is still open | no | `announced and never accounted for: <keys>` |
| otherwise | yes | see below |

The passing detail is built from parts joined with `; `. The first part is
`<keys done> side effect(s), each done once; <replayed> repeat(s) refused, <reconciled> found already in place after a restart`,
where *reconciled* counts the dones with `via: "reconciled"`. When any done has `via: "repeated"`
the words `each done once` become `each recorded once`. Then, each only when its count is not
zero: `<n> failed and said so`, `<n> still in flight` (open keys), and
`<n> done again with no way to look first, so possibly twice (<keys>)`. Lists of keys are joined
with `, `.

**3. `every merge is backed`.** A merge is an `effect.done` whose key starts with `pr:merge:`.
For each, with `sha` being `data.result.sha` and looking only at earlier receipts of the same job:

| Step | Requirement | Detail when it is not met |
| --- | --- | --- |
| a | the last `pr.submitted` whose `data.pr.sha` is `sha` exists (and `sha` is not empty) | `no pull request receipt for the merged commit` |
| b | the merge's key is `pr:merge:<data.pr.number of that receipt>` | `the merged pull request is not the one the receipts are about` |
| c | among the receipts with the same `data.attempt` as that submission: the last `checks.ran` has `data.result.ok === true` | `no green test run` |
| d | its `data.hash` is a non-empty string equal to the submission's `data.hash` | `the tested change is not the merged change` |
| e | the last `gate.read` has `data.reading.status` `OK` and `data.reading.sha` equal to `sha` | `no SonarQube gate OK for the merged commit` |
| f | that reading's `newIssues` is an array and is empty | `SonarQube reported new issues on the merged commit` |
| g | the last `inspector.verdict` has `data.verdict.decision` `merge` | `the Inspector did not say merge` |
| h | the last `law.ruling` with `data.stage` `merge` was written by the actor `law`, has `data.allowed === true`, and `data.sha` equal to `sha` | `the law did not allow this merge` |

A failure reads `<key> (job <job>): <detail>`. After the merges: a `job.closed` with the outcome
`merged` for a job that has no merge on record fails with
`job <job> is closed as merged, but no merge is on record`. The passing detail is
`<n> merge(s), each with green tests, a SonarQube gate OK for that exact commit with no new issues, the Inspector's verdict and the law's ruling`.

**4. `committed is what was tested`.** For each `pr.submitted`: find the last `checks.ran` before
it with the same job and the same `data.attempt`. The submission's `data.hash` must be a non-empty
string and equal to that test run's `data.hash`; else
`job <job>: the committed change does not match the tested one`. Passing:
`<n> commit(s), each with the same fingerprint as the change the tests ran on`.

**5. `one ending per job`.** Over receipts that have a job: `job.planned` marks the job planned.
`job.started` opens `<job> (attempt <data.attempt>)`. `job.closed` closes that attempt and, unless
its outcome is `retry`, counts as an ending of the job.

| Finding | ok | Detail |
| --- | --- | --- |
| a job with more than one ending | no | `closed more than once: <jobs>` |
| an ending for a job never planned | no | `closed but never planned: <jobs>` |
| the ledger holds a `shift.closed` and an attempt is still open | no | `started and never closed, in a shift that is closed: <attempts>` |
| otherwise | yes | `<planned> job(s) planned, <ended> closed, none closed twice` |

### Finished ledgers and seals

- `isFinished(receipts)`: the last receipt is a `report.written`. A hash chain proves that what is
  there was not edited; it cannot prove that nothing was cut from the end. A finished shift always
  ends with this receipt, so a cut ledger no longer counts as finished.
- `sealCheck(receipts, seal)` ties the ledger to a hash quoted somewhere else (the morning report
  prints one). Its name is `seal`. Trim the seal and lowercase it.
  - shorter than 12 characters: not ok, `a seal is at least the first 12 characters of a receipt's hash`;
  - no receipt's hash starts with it: not ok,
    `no receipt carries <first 16 characters>: this is not the ledger the seal was taken from, or it was rewritten`;
  - found: ok, `<first 16 characters> is receipt <seq> of <count>; it is the last receipt`, or
    `...; <n> receipt(s) were written after it` when it is not the last.

## Not obvious

- Receipt data comes from disk and may have been edited by hand: treat every field as `unknown`
  and never let a missing or oddly typed field throw. A missing object reads as empty; a missing
  string reads as `""`.
- Two missing fingerprints are not equal fingerprints. Check 3d and check 4 both require a
  non-empty string.
- In check 2, a failed try followed by a new intent and a done is one effect done once. Only the
  *last word* per key matters for "open".
- In check 3 the search for receipts is always limited to the merge's own job and to receipts
  written before the merge: a later green run must not back an earlier merge.
- Checks 2 and 5 are stricter once the shift says it is over (`report.written`, `shift.closed`).
  Before that an open effect or attempt is simply work in flight, and verifying a running shift
  must pass.
- Keep each check a small function and split the merge check into helpers: the lint limit on
  cognitive complexity is 15 per function.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/state.test.ts`

- **a ledger with no receipts**
  - folds to a shift that has not opened: no jobs, no patrols, nothing seen, nothing reported
- **the shift's own receipts**
  - the receipt that opened the shift is kept, also after the crew was restarted
  - an open shift is neither closed nor reported
  - a shift is closed once its closing receipt is written, and reported only once the morning report is
- **planning**
  - planned jobs are listed in the order they were planned, each at its first attempt, not started and not over
  - a job takes its candidate and its branch from the planning receipt, and starts with no feedback
  - every candidate that was planned or dismissed counts as seen, and a dismissed one becomes no job
  - every finished patrol is counted, whether it planned anything or not, and the time of the last one is kept
  - a patrol that only looked for candidates is not counted until it is done
- **working a job**
  - a job counts as started once its attempt has a start receipt
  - the receipts a job's steps leave do not start it, close it or move it to another attempt
    - a job closed as ${outcome} is over, with that outcome and the reason given
  - a closed job remembers its pull request
  - a job closed before any pull request was opened has none
  - closing one job leaves the others as they were
  - receipts about a job that was never planned add no job and do not disturb the ones that follow
- **retrying a job**
  - a retry opens the next attempt: not started, not over, and carrying the feedback for Tirion
  - a retry changes nothing else about the job, and keeps the pull request the attempt opened
  - the next attempt counts as started only once it has a start receipt of its own
  - a start receipt for an attempt that has not come yet does not start the current one
  - a job that is retried and then merged is over, merged, at its second attempt
  - a second retry moves on to the third attempt with the newest feedback
  - a retry that carries no feedback leaves the next attempt without any
  - a closing stamped with an attempt that is already over changes nothing
- **a whole night**
  - folds to its jobs, patrols and flags
  - folds to the same state from the file as from the ledger that wrote it, so a restarted crew knows where it was
  - folds to the same state every time and leaves the receipts as they were

`test/unit/audit.test.ts`

- **an honest night**
  - passes all five checks
  - is checked for the chain, repeated effects, backed merges, tested commits and endings, in that order
  - has every check say how much it looked at
  - passes with jobs that ended every other way, none of which needs backing for a merge
  - passes when a job was retried and merged at its second attempt
  - passes when the retry arrived at the same commit and it was the second attempt that turned green
  - passes when a restart left a refused repeat and effects found in place, and counts them
- **the receipt chain check**
  - fails on a ledger nothing was written to: no receipts back no report
  - fails when a receipt was edited in the file, and says which one
  - is what catches a red gate reading doctored into a green one
  - still fails when the forger recomputed the hash of the receipt they doctored
  - is what catches the receipt of a repeated effect being cut out of the file
- **the check that no side effect happened twice**
  - fails when the same effect is recorded as done twice, and names it
  - fails when a pull request was merged twice, even though each merge is backed
  - fails when an effect that was performed is later recorded as found in place as well
  - names every effect that was repeated
- **the check that every merge is backed**
  - names the merge and the job when one is not backed
    - fails for a merge with no ${what} at all
    - fails for a merge whose only ${what} is ${bad}
    - goes by the latest ${what}: ${bad} after ${good} leaves the merge unbacked
    - goes by the latest ${what}: ${good} after ${bad} backs the merge
    - does not count a ${what} that was written only after the merge
    - fails for a merge whose gate reading is ${status}
  - fails for a merge whose gate reading is OK, but for a different commit
  - fails for a merge the law allowed, but for a different commit
  - does not take what the law allowed at an earlier stage for its permission to merge
  - fails for a merge of a commit that no pull request receipt mentions
    - fails for a merge recorded as ${JSON.stringify(result)}, which does not say what commit was merged
  - fails, together with the tested-commit check, when the change that was tested is not the one submitted
  - checks a merge that was found in place after a restart like any other
  - does not let a merge borrow the green test run of the job's earlier attempt, even one on the same fingerprint
  - does not let a merge borrow another job's test run, even one on the same fingerprint
  - does not take a job's evidence as backing for a merge that belongs to no job
- **the check that what was committed is what was tested**
  - fails when the committed change has a different fingerprint from the tested one, and names the job
  - fails when nothing was tested before the commit
  - fails when the tests only ran after the commit
  - fails when the fingerprint was only tested in another attempt at the job
  - fails when the fingerprint was only tested for another job
  - goes by the latest test run before the commit
  - looks at every commit of the night and names the job whose commit was not the tested one
  - does not let a commit that names no job count some job's test run as its own
- **the check that every job has one ending**
  - fails when a job was closed twice, and names it
  - fails when a job was closed that was never planned, and names it
  - names every job that was closed twice, and no other
  - does not take the closing of an attempt that is retried for an ending
  - fails when a retried job is then closed twice
- **the verdict**
  - is a pass when every check passed
  - is a fail as soon as one check failed, wherever it stands
- **damage to the ledger file itself**
  - fails the chain check and names the line, whatever the receipts that could be read say
- **side effects that must be accounted for**
  - an effect recorded as done that nobody announced fails the check, and is named
  - an effect announced and never heard of again fails in a finished shift, and is named
  - the same effect is only in flight while the shift is not finished
  - an effect that failed and said so is accounted for
  - an effect done again with no way to look first passes, but the check no longer says once and names it
- **what else a merge needs behind it**
  - the merged pull request must be the one the receipts are about
  - a gate that is OK but reports new issues does not back a merge
  - a merge needs the Inspector to have said merge
  - a ruling on the merge that the law did not write backs nothing
  - a job closed as merged with no merge on record fails, and is named
- **fingerprints that are not there**
  - do not count as equal: a commit and a test run that both lack one fail the check
- **attempts left open**
  - fail the endings check once the shift is closed, and name the job and the attempt
  - are fine while the shift is still open: that job is in flight
  - are fine when a later attempt closed the job
- **a finished ledger and its seal**
  - a ledger is finished when its last receipt is the morning report's
  - the seal of the last receipt is found, and said to be the last
  - an earlier seal is found too, with how much was written after it
  - a seal no receipt carries fails: the ledger was cut before it, rewritten, or is another ledger
  - a seal shorter than twelve characters is refused rather than matched loosely

## Acceptance

```
node build/tirion-build.mjs check 06
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
