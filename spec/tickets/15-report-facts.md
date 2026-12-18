# T15 · Report: facts and words

## Goal

The facts of a shift and the words that are not written by a model. `facts.ts` folds a ledger into
everything the morning report says: every number and every sentence of evidence comes from here,
and it reads nothing but receipts. `words.ts` turns those facts into the standard narration (used
when the Scribe is silent), the Markdown digest, the chat digest and the script of the voice
briefing. The Scribe's narration is the only part of a report a model writes, and it is always
shown apart from the facts. One section is never optional: **what went wrong**.

## Files

- `src/report/facts.ts` (signatures and doc comments: `spec/contract/src/report/facts.d.ts`)
- `src/report/words.ts` (signatures and doc comments: `spec/contract/src/report/words.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `Assessment`, `Candidate`, `CheckResult`, `ChoreId`, `DiffStats`, `GateReading`, `JobOutcome`, `Receipt`, `TirionOutcome`, `Verdict` |
| `src/util/clock.ts` | T01 | `clockTime`, `formatDuration` |
| `src/ledger/ledger.ts` | T03 | `LedgerDamage` |
| `src/ledger/audit.ts` | T06 | `AuditCheck`, `audit`, `auditPassed` |

## Behaviour

### `src/report/facts.ts`

`shiftFacts(receipts, damage = [])` reads the ledger once, start to end. The shapes (`ShiftFacts`,
`CaseFile`, `Interruption`, `Totals`, `TimelineEntry`, `CaseOutcome`) are in the contract.

**Shift-wide**

| Field | Where it comes from |
| --- | --- |
| `shift` | the `shift` of the first receipt, or `""` |
| `mode`, `repo`, `brain` | `data.mode` (default `live`), `data.repo`, `data.brain` of the last `shift.opened`; `""` when absent |
| `openedAt` | the `ts` of the last `shift.opened`; before any, the `ts` of the first receipt; `""` for an empty ledger |
| `closedAt` | the `ts` of the last `shift.closed`; the key is absent while the shift is open |
| `lastAt` | the `ts` of the last receipt, else `openedAt` |
| `durationMs` | from `openedAt` to `closedAt` (or to `lastAt` while open); 0 for an empty ledger |
| `dismissed` | one `{ title, reasons }` per `candidate.dismissed`, from `data.candidate.title` and `data.reasons` |
| `heldBack` | the sum of the lengths of `data.held` over all `plan.candidates` receipts |
| `effects` | per `effect.done`: `reconciled` when `data.via` is `reconciled`, else `performed`; per `effect.replayed`: `replayed` |
| `modelOutages` | the number of `model.unavailable` receipts |
| `fallbacks` | the number of receipts of any kind with `data.by === "fallback"` |
| `scoutFailures` | `data.msg` of each `scout.failed` |
| `heartbeats`, `patrols` | the number of `shift.heartbeat` and of `plan.done` receipts |
| `receipts`, `head` | the number of receipts, and the hash of the last one (`""` when there is none) |
| `audit`, `verified` | `audit(receipts, damage)` (T06) and `auditPassed` of it |
| `narration` | `{ lede, signoff, by }` of the last `scribe.narration`; the key is absent when there is none |
| `minutesPaidOff` | the sum of `effortMin` over the cases whose outcome is `merged` |
| `totals` | the number of cases per outcome (`merged`, `prOpen` for `pr-open`, `parked`, `skipped`, `failed`, `done`, `inFlight`, `notReached`), plus `retries`: the number of `job.closed` receipts with the outcome `retry` |

**Cases.** A `job.planned` receipt starts a case from its `data.candidate`: `chore`, `title`,
`file` (the first of `files`, or `""`), `rule` (`ruleKey` or `""`), `url` (or `""`), `effortMin`
(or 0), the outcome `not-reached`, `reason` `""`, `attempts` 0, `durationMs` 0, an empty timeline.
Later receipts with that job update it:

| Receipt | Effect on the case |
| --- | --- |
| any, with a string `data.msg`, except the kinds `step.started`, `checkpoint.saved` and `effect.intent` | a timeline entry `{ ts, actor, msg }` |
| `job.started` | `startedAt` is set the first time; `attempts` is the highest `data.attempt` seen; the outcome becomes `in-flight` |
| `counsel.opinion` | `counsel` = the assessment plus `by` |
| `tirion.ran` | `tirion` = `data.outcome` |
| `diff.measured` | `diff` = `data.diff` |
| `checks.ran` | `tests` = `data.result` |
| `gate.read` | `gate` = `data.reading` |
| `inspector.verdict` | `inspector` = the verdict plus `by` |
| `job.closed` | `pr` and `prUrl` are copied when present. Unless the outcome is `retry`: the case gets that outcome, `reason`, `closedAt`, and `durationMs` from `startedAt` (or from the close itself) to the close. |

`cases` keeps the order in which jobs were planned.

**Interruptions.** One per `shift.resumed` receipt. Look at the receipts before it, leaving out
`crash.detected`. If the last of those is a `shift.paused`, the crew was asked to stop: the cause
is `stopped`, and the receipt of interest is the one before the pause. Otherwise the crew died
mid-step: the cause is `killed`, and the receipt of interest is that last one.

| Field | Value |
| --- | --- |
| `darkAt` | the `ts` of the receipt of interest (the resume's own `ts` when there is none) |
| `resumedAt` | the `ts` of the `shift.resumed` |
| `during` | `data.msg` of the receipt of interest, else its kind; `the start of the shift` when there is none |
| `pickedUpAt` | Look after the resume for the first `job.resumed`, `job.started` or `plan.done`, and for the first `step.started`. If the former is a `job.resumed` and there is a step: `step <data.node> of "<title of the step's job>"` (the job id when the title is unknown; nothing after the node when the step has no job). Otherwise `the next thing in the queue`. |

**Overruled.** One sentence each time a deterministic rule overruled an agent:

- a `clerk.proposal` with a non-empty `data.dropped`:
  `<case title>: the Clerk proposed the label <dropped joined with ", ">, which is not on the allowed list. It was not applied.`
- a `scribe.narration` with `data.by` `fallback` whose message contains `quoted a number`:
  `The Scribe quoted a number the ledger does not have. The standard narration was used instead.`

`troubles(facts)` is the cases a person should look at first: outcome `parked`, `failed` or `in-flight`.

### `src/report/words.ts`

`OUTCOME_LABEL`: `merged` → `merged`, `pr-open` → `on your desk`, `parked` → `parked`,
`skipped` → `left alone`, `failed` → `crew error`, `done` → `done`, `in-flight` → `in flight`,
`not-reached` → `not reached`.

Counts are written as `1 case`, `2 cases` throughout (the helper is called *plural* below).

- `sentence(text)`: trimmed, first letter capitalised, a full stop added unless it already ends
  in `.`, `!` or `?`. Blank text stays `""`.
- `spokenDuration(ms)`: rounded to whole minutes, `6 hours 12 minutes`, `1 hour`, `5 minutes`.
  Under one minute: whole seconds, at least `1 second`.
- `standardNarration(facts)` returns `{ lede, signoff }`. The lede is these sentences joined with
  spaces, each only when it applies:
  1. always: `<HH:MM of openedAt>. The team went home and left <plural cases> on the desk.`
  2. merged > 0: `<plural merged cases> closed clean: Tirion did the typing, the tests agreed, SonarQube signed off.`
  3. pr-open > 0: `<n> more is|are green and waiting for your signature.`
  4. parked + failed > 0: `<plural cases> would not crack. It is|They are on your desk with the evidence.`
  5. any interruption: `The lights went out <plural times>. The crew picked up where it left off; nothing was done twice.`
  6. no cases: `A quiet night. There was nothing to do, and the crew did not invent any.`

  The signoff is `Every line above has a receipt. Do not take my word for it: run alibi verify.`
  when the audit passed, else `The receipts do NOT check out. Do not trust this report until you know why.`
- `narrationOf(facts)`: `facts.narration` when there is one, else the standard narration with `by: "template"`.
- `wentWrong(facts)`: one honest sentence per thing that went wrong, in this order. Empty when nothing did.
  1. per trouble case: `<title>: <label>. <sentence(reason)>`, with `no reason was recorded` for an empty reason;
  2. per interruption: `The crew was killed|was stopped on request at <HH:MM of darkAt> and was back <formatDuration of the gap> later. It picked up at <pickedUpAt>.`
  3. retries > 0: `<plural attempts> had to be repeated after failed tests or a failed quality gate.`
  4. model outages > 0: `The model did not answer <plural times>; the crew used its deterministic defaults for those decisions.`
     Otherwise, fallbacks > 0: `<plural answers> from an agent could not be read; the deterministic default was used instead.`
  5. each `overruled` sentence;
  6. each scout failure;
  7. not reached > 0: `<plural planned jobs> not reached before the shift ended.`
  8. audit not passed: per failed check, `AUDIT FAILED, <name>: <detail>`.

**`markdownReport(facts)`**, line by line:

```
# Night shift report: <repo>

Shift `<shift>`, <openedAt> to <closedAt | "<lastAt> (still open)">, <formatDuration>.[ **SIMULATION: stand-in Tirion, GitHub and SonarQube. Not a real run.**]

> <narration lede>

| Merged | On your desk | Parked | Left alone | Interruptions survived | Debt paid off |
| ---: | ---: | ---: | ---: | ---: | ---: |
| <merged> | <pr-open> | <parked + failed> | <skipped + dismissed> | <interruptions> | <minutesPaidOff> min |

## What went wrong

- <each line of wentWrong>           or the single line: Nothing. Check the receipts anyway.

## Cases

| Case | Outcome | Evidence | Pull request |
| --- | --- | --- | --- |
| <title> | <label> | <evidence, else reason> | [#<pr>](<prUrl>) or empty |
                                     or, with no cases, the single line: No jobs were planned.

## Left for a person                 only when something was dismissed

- <title>: <reasons joined with "; ">

## Can you trust this report?

- PASS|FAIL: <check name>. <detail>.

Check it yourself: `alibi verify <shift> --seal <first 16 of head>`. Sealed at receipt <receipts>, `<first 16 of head>`.

_<narration signoff>_
```

The simulation note appears only when `mode` is `simulation`. The evidence of a case is the parts
that exist, joined with `, `: `tests pass` or `tests FAIL`; `SonarQube <gate status>`;
`+<added> -<removed>`; `<n> attempts` when more than one. In table cells a `|` is written `\|` and
a newline becomes a space. The text ends with one newline.

**`chatDigest(facts)`**, at most 1900 characters:

```
Night shift on <repo>[ (SIMULATION)]: <merged> merged, <pr-open> on your desk, <parked + failed> parked, <n> interruption(s) survived.
<narration lede>
What went wrong:                     only when something did
- <the first 5 lines of wentWrong>
The receipts check out. See for yourself: alibi verify <shift> --seal <first 16 of head>
```

When the audit did not pass, the last line is `THE RECEIPTS DO NOT CHECK OUT. Run: alibi verify <shift>`.

**`voiceScript(facts)`**, written to be heard, one sentence per line:

1. `Good morning. This is the night shift report for <the repository's name without its owner>.`
2. in a simulation: `This was a simulation, not a real run.`
3. `The crew was on shift for <spokenDuration> and took on <plural jobs>.`
4. merged > 0: `<plural changes> passed the tests and the SonarQube quality gate and was|were merged.`
5. pr-open > 0: `<plural pull requests> is|are green and waiting for you.`
6. `Nothing went wrong.`, or `Here is what went wrong.` followed by the first 4 lines of `wentWrong`;
7. `All receipts check out. Have a good day.`, or
   `Warning. The receipts do not check out. Look at the ledger before you trust this report.`

## Not obvious

- A retry closes an attempt, not the case: the case stays `in-flight` and keeps its `startedAt`.
- The facts must be computable for a shift that is still running and for a damaged ledger. Never
  assume a receipt is there.
- `fallbacks` counts receipts of every kind, so a new agent decision is counted without a change here.
- A report never claims the receipts check out unless `verified` is true, and when it is false the
  failed checks are listed under what went wrong as well.
- Split `shiftFacts` into small functions (one that applies a receipt to a case, one for
  shift-wide receipts, one for interruptions): the lint limit on cognitive complexity is 15.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/facts.test.ts`

- **the facts of a finished night**
  - names the shift, the repository and what the agents thought with
  - spans from the opening receipt to the closing one, and knows the last receipt after that
  - counts every receipt and is sealed with the hash of the last one
  - keeps one case per planned job, in the order they were planned
  - gives each case the outcome its last attempt was closed with
  - counts each case once, under the way it ended, and each repeated attempt as a retry
  - adds up the debt of the fixes that were merged, and of no others
  - describes a case by what the scout found: chore, file, rule, link and effort
  - a merged case carries the evidence: Counsel's opinion, Tirion's run, the diff, the tests, the gate and the verdict
  - a case records one attempt when the first one settled it
  - a case that needed a second attempt reports two, with the evidence of the second
  - a case records when it started, when it closed and how long that took
  - a case that was retried counts its time from the start of the first attempt
  - a case keeps the reason it was closed with
  - a pull request is linked to its case whether it was merged, left open or parked
  - a case no code was changed for has no pull request and no code evidence
  - a refusal by Counsel is kept with the case, as Counsel put it
  - a job that was planned and never started is not reached: no attempt, no times, no reason
  - a case's timeline tells its story in order, from planned to closed
  - a timeline entry says when it happened and who did it
  - a timeline leaves out the engine's bookkeeping: steps started, checkpoints saved, effects announced
  - a timeline of a retried case shows both attempts
  - lists the candidates the law dismissed, each with every reason, apart from the cases
  - counts patrols and heartbeats
  - counts the side effects the crew performed and the repeats it refused
  - quotes the Scribe's narration and says who wrote it
  - passes the audit: every check is listed and every one holds
  - records no interruption, outage, fallback, scout failure or overruled agent on a night that had none
  - lists the parked and the failed case as the night's troubles, in the order they were planned
- **candidates held back and side effects after a restart**
  - counts the candidates a patrol held back from earlier nights
  - tells effects that were performed from effects found in place after a restart and from repeats that were refused
- **interruptions**
  - a crew that died mid-step and was started again counts as killed
  - a killed crew went dark at its last receipt and was back when the shift resumed
  - an interruption says what the crew was doing when the lights went out
  - an interruption says where the crew picked up: the step and the case it went back to
  - a job the crew was killed on and went back to still ends once, and the ledger still verifies
  - a crew that was asked to stop and did so counts as stopped, not killed
  - a stopped crew is back when the shift resumes, and went dark no later than the stop itself
  - a stop says what the crew had been doing, not that it was asked to stop
  - a crew that comes back between jobs picks up the next thing in the queue
  - every interruption of a night is listed, in the order it happened
- **trouble around the crew**
  - counts each time the model did not answer
  - counts each decision that fell back to its deterministic default
  - a case says whether Counsel and the Inspector answered themselves or a default stood in
  - keeps what a scout that could not look said, naming the chore and the cause
  - a label the Clerk proposed outside the allowed list is an overruled agent: the issue, the label, and that it was not applied
  - a Clerk that stays within the allowed labels is not overruled
  - a Scribe that quoted a number the ledger does not have is an overruled agent, and its narration is the standard one
  - a Scribe whose answer could not be read is a fallback, not an overruled agent
  - a job the crew died on and never went back to is among the troubles
- **the audit result**
  - a job that was closed twice fails the audit, and the failing check names the job
  - a merge that the tests did not back fails the audit
  - a ledger that was edited after the fact fails the audit, and the failing check names the receipt
  - a ledger with a receipt removed fails the audit
- **simulation mode**
  - a shift that ran against stand-ins is a simulation
  - a shift that ran against the real world is live
- **edge cases**
  - a ledger with no receipts folds to no cases, zero totals and nothing to report
  - a shift that opened and closed with nothing to do has no cases and nothing dismissed
  - a shift on which every candidate was dismissed has no cases, only the dismissed list
  - **a shift that is still in progress**
    - has no closing time and runs up to its last receipt
    - counts the job being worked on as in flight and the ones behind it as not reached
    - the job in flight has started, has its evidence so far and has not closed
    - only counts the debt of what is merged so far

`test/unit/words.test.ts`

- **sentence**
  - makes a sentence of a fragment: a capital first, a full stop last
  - leaves a text alone that already ends like a sentence
  - drops the white space around a text
  - makes nothing of a blank text
- **spokenDuration**
    - says ${ms} ms as "${words}"
  - leaves the seconds out once a duration is a minute or more
- **OUTCOME_LABEL**
  - has a label in plain words for every way a case can stand
  - gives no two outcomes the same label
  - calls a merged case merged and a parked case parked
- **the standard narration**
  - opens with the time the shift opened and the number of cases on the desk
  - counts what closed clean, what waits for a signature and what would not crack
  - says how often the lights went out
  - says a quiet night was quiet and that no work was invented
  - leaves out what did not happen on a night without trouble
  - speaks of one case in the singular
  - signs off by pointing at the receipts when the audit holds
  - signs off with a warning, not a voucher, when the audit fails
  - is the same words every time for the same ledger
- **narrationOf**
  - is the standard narration, marked as the template's, when the ledger has none
  - is the Scribe's narration, marked as the agent's, when the ledger has one
  - is the narration the ledger recorded, marked as a fallback, when the Scribe was overruled
- **wentWrong**
  - has a line for every case that was parked or failed: its title, how it ended and why
  - has no line for a case that was merged, left open in green, left alone or labelled
  - says when the crew was killed, how long it was away and where it picked up
  - names the step and the case the crew went back to after a kill in the middle of a job
  - says a stop on request was a stop on request, not a kill
  - counts the attempts that had to be repeated
  - says how many planned jobs were not reached when the shift closed
  - says one thing per line: nothing is listed twice and nothing else is listed
  - says how often the model did not answer, and that defaults were used
  - says when an agent's answer could not be read and a default stood in
  - says which label the Clerk proposed outside the allowed list, and that it was not applied
  - says when the Scribe was overruled for quoting a number the ledger does not have
  - passes on what a scout that could not look said
  - names every failed audit check when the receipts do not check out
  - has no audit line when the receipts check out
  - is empty for a quiet night: it does not invent trouble
  - is empty for a night on which every job was merged at the first attempt
  - is empty for a night on which every candidate was left for a person
- **markdownReport**
  - is headed by the repository
  - names the shift and says when it opened and closed
  - quotes the narration's lede near the top and ends with its signoff
  - quotes the Scribe's narration when the ledger has one
  - gives the night's totals in a table
  - lists what went wrong, one bullet for each line of wentWrong
  - says that nothing went wrong on a quiet night, without a single bullet
  - has a row for every case, in the order they were planned, with its outcome
  - shows the evidence of a case: the tests, the quality gate, the size of the change, the attempts
  - shows the reason instead when a case has no evidence
  - links a case to its pull request, and leaves the cell empty when there is none
  - keeps a title with a pipe or a line break in its one table cell
  - says no jobs were planned when there were none
  - lists what was left for a person, each with every reason
  - has no section for candidates left for a person when there were none
  - shows every audit check with its result and tells the reader how to check for themselves
  - shows a failed audit check as failed
  - is sealed with the number of receipts and the start of the last receipt's hash
  - says in bold that a simulation was a simulation
  - does not mention a simulation in the report of a live shift
  - says a shift that has not closed is still open, as of its last receipt
  - is the same text every time for the same ledger
- **chatDigest**
  - starts with the repository and the night's totals
  - carries the narration's lede
  - lists the first five things that went wrong
  - does not speak of trouble on a quiet night
  - ends by saying the receipts check out and how to see for yourself
  - says in capitals that the receipts do not check out when the audit fails
  - marks a simulation in its first line, and only a simulation
  - fits in one chat message however much went wrong
- **voiceScript**
  - greets the listener with the repository's name, without its owner
  - says how long the crew was on shift and how many jobs it took on
  - says what was merged and what is waiting
  - reads out the first four things that went wrong, each on its own line
  - says that nothing went wrong on a quiet night
  - says that a simulation was a simulation, and only then
  - closes by saying the receipts check out
  - closes with a warning when the receipts do not check out

## Acceptance

```
node build/tirion-build.mjs check 15
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
