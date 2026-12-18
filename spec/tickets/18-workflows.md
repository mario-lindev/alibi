# T18 · The four workflows

## Goal

Everything the crew does during a shift is one of four Omega workflows: **plan** (find work and
put it through the law), **job** (one code change from finding to merge), **triage** (label one
issue) and **report** (narrate the shift and tell chat). Each workflow is a graph of agent steps
(a model proposes) and deterministic tool steps (the code decides, acts and writes the receipts).
These four files are where "the model proposes, the law disposes" is actually enforced, and where
every side effect is wrapped so that a crew killed mid-step can run the step again without doing
anything twice. The morning report, the audit and the crash tests all read the receipts written
here, so the wording, the fields and the order of those receipts are part of the contract.

## Files

- `src/shift/plan-workflow.ts` — `alibi-plan`: scout → foreman → enqueue, or scout → idle. Job ids and branch names.
- `src/shift/job-workflow.ts` — `alibi-job`: prepare → counsel → brief → mechanic → checks → submit → gate → evidence → inspector → rule (with two short cuts), and `closeAttempt`.
- `src/shift/triage-workflow.ts` — `alibi-triage`: clerk → label.
- `src/shift/report-workflow.ts` — `alibi-report`: casefile → scribe → publish, plus the fact sheet and the narration guard.

## Depends on

Use these as given (exact signatures: `spec/contract/src/…`). Do not re-implement them.

| Module | Used here |
| --- | --- |
| `@future-agi/omega-core` | `defineWorkflow`, `inputStep`, `outputStep`, `toolStep`, `agentStep`, `workflowEdge`; types `OmegaWorkflow`, `ToolDefinition` |
| `src/shift/steps.ts` (T17) | `step`, `ANY`, `TEXT`, `OBJECT`, `jobNote`, `worktreeOf` |
| `src/shift/world.ts` (T17) | type `World` (`config`, `ledger`, `effects`, `git`, `github`, `sonar`, `tirion`, `clock`, `env`, `lessons`, `runDir`, `workDir`, `shift`) |
| `src/types.ts` | `Candidate`, `ChoreId`, `Job`, `JobResult`, `TirionOutcome`, `GateReading`, `Verdict` |
| `src/agents/crew.ts` | type `Crew` (`foreman`, `counsel`, `inspector`, `clerk`, `scribe`); readers `readOrder`, `readAssessment`, `readVerdict`, `readTriage`, `readNarration` (each returns `{ value, by }` with `by` = `"agent"` or `"fallback"`); `tame(text, max)` |
| `src/chores/scouts.ts` | `CHORE_TAG`, `scoutSonarDebt(sonar, limit)`, `scoutDeps(config, dir, env)`, `scoutFlaky(config, dir, env)`, `scoutTriage(github, limit)` |
| `src/policy/law.ts` | `admit(candidate, law)`, `checkDiff(stats, law)`, type `Ruling` (`{ allowed, reasons }`) |
| `src/shift/state.ts` | `foldShift(receipts)` → `{ jobs, seen, … }` |
| `src/shift/brief.ts` | `dossier`, `excerptAround`, `fallbackAssessment`, `tirionBrief`, `RESUME_NOTE`, `commitMessage`, `prTitle`, `prBody`, `parkComment`, type `DossierFacts` |
| `src/shift/evidence.ts` | `collectEvidence`, `isGreen`, `isFixable`, `mergeRuling`, `evidenceText`, `fallbackVerdict`, `retryFeedback`, type `JobEvidence` |
| `src/world/checks.ts` | `runCheck(command, { cwd, env })`, `runCheckRepeatedly(command, runs, { cwd, env })` → `CheckResult` |
| `src/world/tirion.ts` | type `TirionTask`, `readTirionResult(task, durationMs, resumed)`; on the World: `tirion.settle(task)`, `tirion.run(task, resumed)` |
| `src/world/git.ts` (on the World) | `fetch`, `scoutWorktree`, `ensureWorktree`, `removeWorktree`, `forkPoint`, `stageAll`, `diffStats`, `diffHash`, `commitHash`, `commit`, `push`, `remoteSha`; the constant `BRANCH_PREFIX` |
| `src/world/github.ts` (on the World) | `openPrBranches`, `findPr`, `createPr`, `viewPr`, `mergePr`, `hasComment`, `commentOnPr`, `labelIssue`, `commentOnIssue` |
| `src/world/sonar.ts` (on the World) | `rule(key)`, `pullRequestGate(pr, sha)`, `pullRequestUrl(pr)` |
| `src/shift/lessons.ts` (on the World) | `lessons.cooling(now, nights)` → `Map<candidate id, text>` |
| `src/ledger/effects.ts` (on the World) | `effectMarker(key)`; `effects.started(key)`, `effects.run({ key, actor, job?, what, reconcile?, idempotent?, perform })` → `{ value, via }` |
| `src/report/facts.ts` | `shiftFacts(receipts)`, `troubles(facts)`, type `ShiftFacts` |
| `src/report/words.ts` | `OUTCOME_LABEL`, `standardNarration(facts)`, `chatDigest(facts)` |
| `src/report/notify.ts` | `webhooks(config.report, env)`, `postDigest(webhook, digest)` |
| `src/util/clock.ts` | `clockTime(iso)`, `formatDuration(ms)` |
| `src/util/hash.ts` | `shortId(text, length)`, `slug(text, max)` |

Background: `spec/SPEC.md` §5–§6, `spec/OMEGA-NOTES.md` ("Workflows", "Checkpoints and resuming"),
`spec/RECEIPTS.md` (fields of every receipt, with real examples), `docs/ARCHITECTURE.md` ("Side
effects that survive a crash").

## Behaviour

### 0. Conventions used by all four files

- Each file exports `<name>Tools(world: World): ToolDefinition[]` and
  `<name>Workflow(crew: Crew): OmegaWorkflow`. The tools close over `world`; the workflow is pure
  structure. T19 registers all tools of all four files in one Omega app, so **tool names are
  unique across the four files**, and in every tool step **the node id equals the tool name**.
- Every tool is declared with `step(name, description, properties, run)` from T17. The tables
  below give `name`, the exact `description` string, and the `properties` (argument name → schema
  constant). `run` receives the arguments object.
- Arguments that hold an agent's answer (`order`, `opinion`, `verdict`, `proposal`, `narration`)
  and the fact `sheet` are turned into text with `String(…)` before they are read.
- Workflow templates: a string that is exactly one template (`"{{input.job}}"`) resolves to the
  raw value. Write every template exactly as given.
- Receipts about a job are written with `jobNote(world, job, actor, kind, msg, data)` (which adds
  `attempt` and the job id). Receipts not about a job are written with
  `world.ledger.note(actor, kind, msg, data)`. In the receipt tables, "data" lists the fields
  besides `msg` (and besides `attempt` for job receipts).
- "The error message" of a caught value `e` means `e instanceof Error ? e.message : String(e)`.
- `law` means `world.config.law`; `base` means `world.config.target.defaultBranch`.
- `<sha7>` means the first seven characters of a commit sha. Lists are joined with `"; "` when
  they are reasons and with `", "` when they are labels.
- A side effect is always `world.effects.run({ key, actor, job, what, reconcile?, idempotent?, perform })`.
  It returns `{ value, via }`, and the receipts it writes (`effect.intent`, `effect.done`,
  `effect.failed`, `effect.replayed`) are `Effects`' job (T04). Here you choose the key, the
  words, and how the effect behaves when an earlier try is on record:
  - give it a `reconcile` when the world can be asked whether the earlier try landed;
  - mark it `idempotent: true` when doing it twice changes nothing;
  - give it neither only when nothing can tell (a chat webhook). Such an effect is done again
    after an interrupted try and recorded as `via: "repeated"`.
  Section 6 lists every effect.

### 1. Names and paths

| Thing | Convention | Example |
| --- | --- | --- |
| Job id | `<CHORE_TAG[candidate.chore]>-<shortId(candidate.id, 8)>` | `sonar-f9297952`, `triage-699cd0f6`, `deps-48c9b9cd` |
| Branch | `<BRANCH_PREFIX><slug(candidate.ruleKey ?? candidate.chore, 24)>-<shortId(candidate.id, 8)>`, with `BRANCH_PREFIX` (`alibi/`) imported from `src/world/git.ts`: `push` refuses any other branch | `alibi/sim-s106-f9297952`, `alibi/triage-699cd0f6` |
| Job worktree | `worktreeOf(world, job)` = `<workDir>/worktrees/<job id>` | |
| Scout worktree | `<workDir>/worktrees/_scout` | |
| Tirion session id | `alibi-<world.shift>-<job id>-a<attempt>` | `alibi-2026-12-18-0214-sonar-f9297952-a2` |
| Tirion result file | `<workDir>/tirion/<job id>-a<attempt>.result.json` | |
| Tirion last-message file | `<workDir>/tirion/<job id>-a<attempt>.last.txt` | |
| Tirion worker lock | `<workDir>/tirion/<job id>-a<attempt>.lock` | |
| Issue number of a triage job | the number after `#` in the candidate id (`triage:#101` → `101`) | |
| Omega thread ids | chosen by T19: `plan-<patrol>`, `<job id>-a<attempt>`, `report` | |

`CHORE_TAG` maps `sonar-debt` → `sonar`, `deps` → `deps`, `flaky` → `flaky`, `triage` → `triage`.

### 2. `src/shift/plan-workflow.ts`

Exports: `jobIdFor(candidate: Candidate): string`, `branchFor(candidate: Candidate): string` (both
as in section 1), `planTools(world): ToolDefinition[]` (returns `[scout, idle, enqueue]`),
`planWorkflow(crew): OmegaWorkflow`.

#### 2.1 The workflow

- `id: "alibi-plan"`, `name: "Night shift planning"`,
  `description: "Scouts find candidates, the Foreman orders them, the law admits or dismisses each one."`
- Run input (from T19): `{ patrol: <number> }`.

Steps, in this order in `steps`:

| Node id | Step | Arguments / input | Returns (at `nodes.<id>.content`) |
| --- | --- | --- | --- |
| `input` | `inputStep()` | | the run input |
| `scout` | `toolStep("scout", "scout", { arguments })` | `patrol: "{{input.patrol}}"` | `{ go: boolean, candidates: Candidate[], listing: string }` |
| `foreman` | `agentStep("foreman", crew.foreman, { input })` | `input: "{{nodes.scout.content.listing}}"` | the Foreman's answer (text) |
| `enqueue` | `toolStep("enqueue", "enqueue", { arguments })` | `patrol: "{{input.patrol}}"`, `candidates: "{{nodes.scout.content.candidates}}"`, `order: "{{nodes.foreman.content}}"` | `{ planned: number, dismissed: number }` |
| `idle` | `toolStep("idle", "idle", { arguments })` | `patrol: "{{input.patrol}}"` | `{ planned: 0 }` |
| `final` | `outputStep("final")` | | |

Edges:

| From | To | Kind |
| --- | --- | --- |
| `input` | `scout` | plain |
| `scout` | `foreman` | branch: `{ kind: "branch", condition: { path: "output.content.go", equals: true } }` |
| `scout` | `idle` | fallback: `{ kind: "fallback" }` |
| `foreman` | `enqueue` | plain |
| `enqueue` | `final` | plain |
| `idle` | `final` | plain |

So a patrol that finds something new runs scout → foreman → enqueue; a patrol that finds nothing
new runs scout → idle. Either way exactly one `plan.done` receipt is written.

#### 2.2 Tool `scout`

`step("scout", "Look for work: run every enabled scout and drop what is already handled.", { patrol: ANY }, …)`

1. **Run the scouts** (an internal helper; the prototype called it `scoutAll`):
   1. `scoutDir = join(world.workDir, "worktrees", "_scout")`.
   2. `await world.git.fetch()`.
   3. If `config.chores.deps || config.chores.flaky` (those two scouts read files; the others do
      not need a checkout):
      - `await world.git.scoutWorktree(scoutDir, base)`;
      - then, if `config.target.installCommand` is not empty,
        `installed = await runCheck(config.target.installCommand, { cwd: scoutDir, env: world.env })`.
        In a bare checkout `npm outdated` cannot say which version is in use, and the tests cannot
        run. If `installed.ok` is false, the checkout is **unusable**, for this reason:
        `installing the target's dependencies failed (<installed.command>: exit code <installed.exitCode>)`.
   4. For each chore **in this fixed order**, only if its switch in `config.chores` is on, call its
      scout and append what it returns to `found`:

      | Chore | Call |
      | --- | --- |
      | `sonar-debt` | `scoutSonarDebt(world.sonar, config.choreCommands.sonarIssueLimit)` |
      | `deps` | `scoutDeps(config, scoutDir, world.env)`; when the checkout is unusable, throw `Error(<the reason>)` instead |
      | `flaky` | `scoutFlaky(config, scoutDir, world.env)`; when the checkout is unusable, throw `Error(<the reason>)` instead |
      | `triage` | `scoutTriage(world.github, config.choreCommands.triageIssueLimit)` |

      A scout that throws is recorded and the others still run:
      receipt `scout.failed`, actor `scout`, msg `the <chore> scout could not look: <error message>`,
      data `{ chore }`. (The `fetch`, the scout worktree and the install command in steps 2–3 are
      **not** inside that catch: if `fetch` or `scoutWorktree` throws, the step throws. `runCheck`
      does not throw for a command that fails or is missing.)
2. `state = foldShift(ledger.all())`.
3. `openBranches = await world.github.openPrBranches()`; if that call fails, use an empty set.
4. `cooling = await world.lessons.cooling(world.clock.now(), law.cooldownNights)` (not caught).
5. Sort every found candidate, in the order found, into one of three piles:
   - `state.seen.has(candidate.id)` → dropped, silently (it was planned or dismissed earlier this shift);
   - else `openBranches.has(branchFor(candidate))` → **held**:
     `{ id: candidate.id, why: "its pull request from an earlier night is still open" }`;
   - else `cooling` has an entry for `candidate.id` → **held**:
     `{ id: candidate.id, why: "left alone for now (<that entry>)" }`;
   - else → **fresh**.
6. Receipt `plan.candidates`, actor `scout`, no job:
   msg `patrol <patrol>: scouts found <found.length> candidate(s), <fresh.length> new, <held.length> held back`,
   data `{ patrol, found: <number>, fresh: <number>, held: <the list of { id, why }> }`.
7. Return `{ go: fresh.length > 0, candidates: fresh, listing: <listing of fresh> }`.

**The listing** is what the Foreman reads. First line `<n> candidate job(s) for tonight:`, then one
line per fresh candidate, lines joined with `"\n"`:

```
<index + 1>. id=<candidate.id> | <facts joined with " | "> | <candidate.title>
```

where the facts are, in this order and **leaving out the empty ones**: `candidate.chore`,
`candidate.severity`, `<candidate.effortMin> min` (only when `effortMin` is defined; `0 min` is
kept), `candidate.files[0]`. For example:

```
2 candidate job(s) for tonight:
1. id=sonar-debt:SIMf63dc614c1ff9f | sonar-debt | CRITICAL | 45 min | src/store.js | Cognitive Complexity of functions should not be too high (src/store.js:17)
2. id=triage:#101 | triage | Issue #101: Digest crashes when the feed is empty
```

#### 2.3 Tool `idle`

`step("idle", "Record a patrol that found nothing new.", { patrol: ANY }, …)`

Receipt `plan.done`, actor `foreman`, msg `patrol <patrol>: nothing new to do`,
data `{ patrol, planned: 0, dismissed: 0 }`. Returns `{ planned: 0 }`.

#### 2.4 Tool `enqueue`

`step("enqueue", "Put the Foreman's order through the law: plan a job or dismiss the candidate.", { patrol: ANY, candidates: ANY, order: ANY }, …)`

`candidates` is the raw array of fresh candidates from `scout`; `order` is the Foreman's answer.

1. `read = readOrder(String(order), candidates.map((c) => c.id))`. `read.value.order` always holds
   every candidate id exactly once (ids the Foreman left out follow at the end; when the answer
   cannot be read it is the candidates in the order `scout` returned them, and `read.by` is
   `"fallback"`).
2. Index the candidates by id.
3. `before = foldShift(ledger.all())`;
   `busyFiles` = the set of every file in `candidate.files` of **every job in `before.jobs`**
   (whatever state those jobs are in);
   `room = law.maxJobsPerShift - before.jobs.length`; `planned = 0`; `dismissed = 0`.
4. For each id in `read.value.order`, in that order:
   1. Skip it if there is no such candidate, or if `foldShift(ledger.all()).seen.has(id)` — fold
      **again for each id**: a restart in the middle of this step runs it again, and whatever
      already has a receipt must not get a second one.
   2. `reasons` = a copy of `admit(candidate, law).reasons`.
   3. If `law.merge === "pr-only"` and any of `candidate.files` is in `busyFiles`, add the reason
      `another job tonight touches the same file, and open pull requests would conflict`.
   4. If there are **no reasons so far** and `room <= 0`, add the reason
      `the limit of <law.maxJobsPerShift> jobs per shift is reached; it stays on the list for tomorrow`.
   5. If there is any reason: receipt `candidate.dismissed`, actor `law`, **no job**,
      msg `left for a person: <candidate.title> (<reasons joined "; ">)`,
      data `{ candidate, reasons }` (the whole candidate object); `dismissed += 1`; next id.
   6. Otherwise: receipt `job.planned`, actor `foreman`, **job = `jobIdFor(candidate)`**, written
      with `ledger.note` (no `attempt`), msg `planned: <candidate.title>`,
      data `{ candidate, branch: branchFor(candidate), patrol }`. Then add the candidate's files to
      `busyFiles`, `room -= 1`, `planned += 1`.
5. Receipt `plan.done`, actor `foreman`, no job:
   msg `patrol <patrol>: <planned> job(s) planned, <dismissed> left for a person; order: <by>`
   where `<by>` is `the Foreman's order` when `read.by === "agent"` and
   `cheapest first (the Foreman's answer could not be read)` otherwise;
   data `{ patrol, planned, dismissed, by: read.by, rationale: read.value.rationale }`.
6. Return `{ planned, dismissed }`.

Receipt order inside one `enqueue`: `job.planned` and `candidate.dismissed` interleaved in the
Foreman's order, then one `plan.done`.

### 3. `src/shift/job-workflow.ts`

Exports: `closeAttempt(world, job, result): Promise<JobResult>`,
`jobTools(world): ToolDefinition[]` (returns
`[prepare, brief, dismiss, mechanic, checks, submit, gate, evidence, rule]`),
`jobWorkflow(crew): OmegaWorkflow`.

#### 3.1 The workflow

- `id: "alibi-job"`, `name: "Night shift job"`,
  `description: "One code change from finding to merge: Counsel, Tirion, the tests, the SonarQube gate, the Inspector, the law."`
- Run input (from T19): `{ job: Job }`, the job as its current attempt sees it
  (`{ id, candidate, attempt, branch, feedback }`). Every tool step receives it as
  `job: "{{input.job}}"`.

```
prepare ─ counsel ─ brief ─┬─ mechanic ─ checks ─┬─ submit ─ gate ─┬─ evidence ─ inspector ─ rule
                           └─ dismiss            └─────────────────┘
```

Steps, in this order in `steps` (every tool step also has `job: "{{input.job}}"`):

| Node id | Step | Other arguments / input | Returns (at `nodes.<id>.content`) |
| --- | --- | --- | --- |
| `input` | `inputStep()` | | the run input |
| `prepare` | tool `prepare` | | `{ dossier: string, forkPoint: string }` |
| `counsel` | `agentStep("counsel", crew.counsel, { input })` | `input: "{{nodes.prepare.content.dossier}}"` | Counsel's answer (text) |
| `brief` | tool `brief` | `opinion: "{{nodes.counsel.content}}"` | `{ go: boolean, reasons: string[], brief: string }` |
| `dismiss` | tool `dismiss` | `reasons: "{{nodes.brief.content.reasons}}"` | the `JobResult` (`{ outcome: "skipped", reason }`) |
| `mechanic` | tool `mechanic` | `brief: "{{nodes.brief.content.brief}}"` | `{ ok: boolean }` |
| `checks` | tool `checks` | `forkPoint: "{{nodes.prepare.content.forkPoint}}"` | `{ go: false }`, or `{ go: boolean, hash: string }` once the tests ran |
| `submit` | tool `submit` | `forkPoint: "{{nodes.prepare.content.forkPoint}}"`, `hash: "{{nodes.checks.content.hash}}"` | `{ pr: number, sha: string }` |
| `gate` | tool `gate` | `pr: "{{nodes.submit.content.pr}}"`, `sha: "{{nodes.submit.content.sha}}"` | `{ status: "OK" or "ERROR" or "NONE" or "TIMEOUT" }` |
| `evidence` | tool `evidence` | | `{ text: string }` |
| `inspector` | `agentStep("inspector", crew.inspector, { input })` | `input: "{{nodes.evidence.content.text}}"` | the Inspector's answer (text) |
| `rule` | tool `rule` | `verdict: "{{nodes.inspector.content}}"` | the `JobResult` the attempt ended with |
| `final` | `outputStep("final")` | | |

Edges (`go` = `{ kind: "branch", condition: { path: "output.content.go", equals: true } }`,
`otherwise` = `{ kind: "fallback" }`):

| From | To | Kind | Meaning |
| --- | --- | --- | --- |
| `input` | `prepare` | plain | |
| `prepare` | `counsel` | plain | |
| `counsel` | `brief` | plain | |
| `brief` | `mechanic` | `go` | the law and Counsel admit the job |
| `brief` | `dismiss` | `otherwise` | refused before any code is touched |
| `mechanic` | `checks` | plain | also when Tirion failed |
| `checks` | `submit` | `go` | the change is within limits and the tests pass |
| `checks` | `evidence` | `otherwise` | Tirion failed, the change was refused, or the tests fail: no commit, no pull request |
| `submit` | `gate` | plain | |
| `gate` | `evidence` | plain | |
| `evidence` | `inspector` | plain | |
| `inspector` | `rule` | plain | |
| `rule` | `final` | plain | |
| `dismiss` | `final` | plain | |

What each node reads, besides `job`:

| Node | From earlier nodes | From the ledger (this job, this attempt) |
| --- | --- | --- |
| `counsel` | `prepare.dossier` | |
| `brief` | Counsel's answer | |
| `dismiss` | `brief.reasons` | |
| `mechanic` | `brief.brief` | whether the effect `tirion:<job>:a<n>` was already announced |
| `checks` | `prepare.forkPoint` | the `tirion.ran` receipt (through `collectEvidence`); `mechanic`'s own return value is read by nobody |
| `submit` | `prepare.forkPoint`, `checks.hash` | the `counsel.opinion` receipt (for the pull request text) |
| `gate` | `submit.pr`, `submit.sha` | an earlier `gate.waiting` receipt |
| `evidence` | | every evidence receipt (through `collectEvidence`) |
| `inspector` | `evidence.text` | |
| `rule` | the Inspector's answer | every evidence receipt |

#### 3.2 `closeAttempt(world: World, job: Job, result: JobResult): Promise<JobResult>`

Records how an attempt ended and, when the job is over, clears its worktree. Used by `dismiss`,
`rule`, the triage workflow and by T19 (when the crew itself fails).

1. Receipt `job.closed`, actor `foreman`, via `jobNote`:
   msg `<result.outcome>: <result.reason>`, except for a retry:
   `retry (another attempt follows): <result.reason>`;
   data = the fields of `result` exactly as given (`outcome`, `reason`, and `feedback`, `pr`,
   `prUrl` only when the result has them).
2. If `result.outcome !== "retry"`: `await world.git.removeWorktree(worktreeOf(world, job))`.
   (On a retry the worktree is kept: the next attempt builds on it.)
3. Return `result`.

#### 3.3 Tool `prepare`

`step("prepare", "Give the job its own git worktree and gather the dossier for Counsel.", { job: OBJECT }, …)`

1. `await git.fetch()`.
2. `dir = worktreeOf(world, job)`; `{ created } = await git.ensureWorktree(dir, job.branch, base)`.
3. If `created` and `config.target.installCommand` is not empty:
   `await runCheck(config.target.installCommand, { cwd: dir, env: world.env })`. Its result is not looked at.
4. `forkPoint = await git.forkPoint(dir, base)`.
5. Receipt `job.prepared`, actor `foreman`: msg `worktree created on <job.branch>` or
   `worktree reused on <job.branch>` (by `created`), data `{ forkPoint }`.
6. Gather the dossier facts (a `DossierFacts`):
   - `file = job.candidate.files[0]`. `excerpt` is `""` when there is no file or
     `join(dir, file)` does not exist; otherwise
     `excerptAround(<that file's text, utf8>, job.candidate.line ?? 1)`.
   - If `candidate.chore !== "sonar-debt"` or `candidate.ruleKey` is undefined:
     `{ ruleName: "", ruleDescription: "", excerpt }`.
   - Otherwise `rule = await sonar.rule(candidate.ruleKey)`; if that call fails use
     `{ name: candidate.ruleKey, description: "" }`. Facts:
     `{ ruleName: rule.name, ruleDescription: rule.description, excerpt }`.
7. Return `{ dossier: dossier(job, facts, law), forkPoint }`.

#### 3.4 Tool `brief`

`step("brief", "Read Counsel's opinion, apply the law, and write the brief for Tirion.", { job: OBJECT, opinion: ANY }, …)`

1. `read = readAssessment(String(opinion), fallbackAssessment(job.candidate))`; `assessment = read.value`.
2. Receipt `counsel.opinion`, actor `counsel`:
   msg `safe to do unattended (<assessment.risk> risk): <assessment.reason>` when `assessment.safe`,
   else `NOT safe to do unattended (<assessment.risk> risk): <assessment.reason>`;
   data `{ assessment, by: read.by }`.
3. `reasons` = a copy of `admit(job.candidate, law).reasons`; then
   - if `!assessment.safe`: add `Counsel: <assessment.reason>`;
   - else if `assessment.risk === "high"`: add `Counsel rated the risk high`.
4. `allowed = reasons.length === 0`. Receipt `law.ruling`, actor `law`:
   msg `admitted: the crew may attempt this` or `refused: <reasons joined "; ">`;
   data `{ stage: "admit", allowed, reasons }`.
5. Return `{ go: allowed, reasons, brief: tirionBrief(job, assessment, config) }` (the brief is
   built even when the job is refused).

#### 3.5 Tool `dismiss`

`step("dismiss", "Close a job the law or Counsel refused, before any code is touched.", { job: OBJECT, reasons: ANY }, …)`

Returns `closeAttempt(world, job, { outcome: "skipped", reason: <reasons joined "; "> })`.

#### 3.6 Tool `mechanic` (Tirion)

`step("mechanic", "Hand the brief to Tirion and wait for it to finish the change.", { job: OBJECT, brief: TEXT }, …)`

1. `key = "tirion:<job.id>:a<job.attempt>"`.
2. `resumed = effects.started(key)` — **before** anything else: true when an earlier crew process
   already announced this run.
3. Build the `TirionTask`:

   | Field | Value |
   | --- | --- |
   | `brief` | the `brief` argument; when `resumed`, `RESUME_NOTE + "\n\n" + <brief>` |
   | `cwd` | `worktreeOf(world, job)` |
   | `sessionId` | `alibi-<world.shift>-<job.id>-a<job.attempt>` |
   | `resultFile` | `<world.workDir>/tirion/<job.id>-a<job.attempt>.result.json` |
   | `lastMessageFile` | `<world.workDir>/tirion/<job.id>-a<job.attempt>.last.txt` |
   | `job` | `job.id` |
   | `lockFile` | `<world.workDir>/tirion/<job.id>-a<job.attempt>.lock` |

4. If `resumed`: `await world.tirion.settle(task)` (a crew that died mid-run may have left its
   worker behind for a moment; let it stop first).
5. Run the effect (typed `TirionOutcome`):
   - `key` as above, `actor: "tirion"`, `job: job.id`;
   - `what`: `Tirion works on "<job.candidate.title>"`, with ` (resuming its session)` appended when `resumed`;
   - `reconcile`: `earlier = readTirionResult(task, 0, true)`; return `earlier` only when
     `earlier?.ok === true`, otherwise `undefined` (only a finished, successful run counts as
     already done; anything else is resumed);
   - `perform`: `world.tirion.run(task, resumed)`.
6. Receipt `tirion.ran`, actor `tirion`:
   msg `Tirion finished in <formatDuration(value.durationMs)>: <value.summary>` when `value.ok`, else
   `Tirion failed (<value.status>): <value.error ?? "no reason given">`;
   data `{ outcome: value, via }`.
7. Return `{ ok: value.ok }`.

#### 3.7 Tool `checks`

`step("checks", "Measure Tirion's change against the law and run the target's tests.", { job: OBJECT, forkPoint: TEXT }, …)`

1. If `collectEvidence(ledger.all(), job).tirion?.ok !== true`: return `{ go: false }` and write
   nothing (Tirion failed; there is nothing to measure).
2. `dir = worktreeOf(world, job)`; `await git.stageAll(dir)`.
3. `stats = await git.diffStats(dir, forkPoint, law.uncountedFiles)`;
   `hash = await git.diffHash(dir, forkPoint)`.
4. Receipt `diff.measured`, actor `inspector`:
   msg `change is <stats.files.length> file(s), +<stats.added> -<stats.removed>`;
   data `{ diff: { files, added, removed, hash } }` (the stats plus the fingerprint).
5. `ruling = checkDiff(stats, law)`. Receipt `law.ruling`, actor `law`:
   msg `the change is within limits` or `the change is refused: <ruling.reasons joined "; ">`;
   data `{ stage: "diff", allowed: ruling.allowed, reasons: ruling.reasons }`.
6. If not allowed: return `{ go: false }` (the tests are not run).
7. `verify = job.candidate.verify ?? { command: config.target.testCommand, runs: 1 }`;
   `result = await runCheckRepeatedly(verify.command, verify.runs, { cwd: dir, env: world.env })`.
8. Receipt `checks.ran`, actor `inspector`:
   msg `tests pass (<result.command>, <formatDuration(result.durationMs)>)` or
   `tests FAIL (<result.command>, <formatDuration(result.durationMs)>)`;
   data `{ result, hash }`.
9. Return `{ go: result.ok, hash }`.

#### 3.8 Tool `submit`

`step("submit", "Commit the tested change, push the branch and open the pull request.", { job: OBJECT, forkPoint: TEXT, hash: TEXT }, …)`

1. `dir = worktreeOf(world, job)`. If `await git.diffHash(dir, forkPoint)` is not equal to the
   `hash` argument, throw
   `Error("the staged change is not the change that was tested; refusing to commit it")`.
2. `tag = "<job.id>:a<job.attempt>"`. Three effects, all with `actor: "crew"`, `job: job.id`, with one check between the first and the second:

   | Key | `what` | `reconcile` | `perform` → value |
   | --- | --- | --- | --- |
   | `commit:<tag>` | `commit the tested change on <job.branch>` | none; `idempotent: true` (committing an index that is already committed changes nothing) | `git.commit(dir, commitMessage(job))` → the commit sha |
   | `push:<tag>` | `push <job.branch>` | `(await git.remoteSha(job.branch)) === sha ? sha : undefined` | `await git.push(dir, job.branch)` → `sha` |
   | `pr:open:<job.branch>` | `open a pull request for <job.branch>` | `found = await github.findPr(job.branch)`; `{ number: found.number, url: found.url }` when `found?.state === "OPEN"`, else `undefined` | `created = await github.createPr({ branch: job.branch, base, title: prTitle(job), body: prBody(job, assessment, world.shift) })` → `{ number: created.number, url: created.url }` |

   `sha` is the value of the commit effect. Right after the commit effect, and before the push:
   `committedHash = await git.commitHash(dir, forkPoint, sha)`. If it is not equal to the `hash`
   argument, throw `Error("the commit is not the change that was tested; refusing to push it")`.
   This is a second, independent measurement: step 1 fingerprints what is staged, this
   fingerprints what the commit actually holds. `assessment` (for the pull request body) is
   `collectEvidence(ledger.all(), job).assessment ?? fallbackAssessment(job.candidate)`, read after
   the push.
3. `pr = { number, url, sha }` (the value of the third effect plus `sha`).
4. Receipt `pr.submitted`, actor `crew`: msg `pull request #<pr.number> carries commit <sha7>`;
   data `{ pr, hash: committedHash }`. The audit (T06) compares this fingerprint, taken from the
   commit, with the one the `checks.ran` receipt took from the tested change.
5. Return `{ pr: pr.number, sha }`.

#### 3.9 Tool `gate`

`step("gate", "Wait for SonarQube to analyse the pull request's commit and read its quality gate.", { job: OBJECT, pr: ANY, sha: TEXT }, …)`

1. `number = Number(pr)`.
2. Look in the ledger for a `gate.waiting` receipt of this job **and this attempt**
   (`receipt.job === job.id && receipt.data.attempt === job.attempt`).
   - Found: `since` = that receipt's `ts` as epoch milliseconds. Write nothing.
   - Not found: `since = world.clock.now().getTime()`, and write receipt `gate.waiting`, actor
     `sonar`: msg `waiting for SonarQube to analyse <sha7> on pull request #<number>`,
     data `{ pr: number, sha }`.
3. `deadline = since + config.sonar.gateTimeoutSec * 1000`.
4. Loop: `reading = await sonar.pullRequestGate(number, sha)`, treating a failed call as
   `undefined` (a failed call is a missing reading: keep waiting rather than give up). Stop when
   `reading` is defined **or** `world.clock.now().getTime() >= deadline`. Otherwise
   `await world.clock.sleep(config.sonar.pollSec * 1000)` and ask again. (So SonarQube is asked at
   least once, even when the deadline has already passed.)
5. `final = reading ?? { status: "TIMEOUT", sha, conditions: [], newIssues: [], url: sonar.pullRequestUrl(number) }`.
6. Receipt `gate.read`, actor `sonar`:
   msg `SonarQube quality gate <final.status> for <final.sha, 7 chars>, no new issues`, or with
   `<n> new issue(s)` in place of `no new issues` when `final.newIssues` is not empty
   (for example `SonarQube quality gate ERROR for 6dab458, 1 new issue(s)`);
   data `{ reading: final }`.
7. Return `{ status: final.status }`.

#### 3.10 Tool `evidence`

`step("evidence", "Gather the attempt's receipts into the evidence the Inspector reads.", { job: OBJECT }, …)`

Returns `{ text: evidenceText(collectEvidence(ledger.all(), job), job.candidate.title, job.attempt < law.maxAttempts) }`.
Writes no receipt.

#### 3.11 Tool `rule`

`step("rule", "Read the Inspector's verdict, apply the law, and merge, retry or park.", { job: OBJECT, verdict: ANY }, …)`

1. `gathered = collectEvidence(ledger.all(), job)`; `attemptsLeft = job.attempt < law.maxAttempts`.
2. `read = readVerdict(String(verdict), fallbackVerdict(gathered, attemptsLeft))`.
3. Receipt `inspector.verdict`, actor `inspector`: msg `<read.value.decision>: <read.value.reason>`;
   data `{ verdict: read.value, by: read.by }`.
4. `ruling = mergeRuling(gathered, read.value, law)`. Receipt `law.ruling`, actor `law`:
   msg `merge allowed: every condition has a green receipt` or
   `merge refused: <ruling.reasons joined "; ">`;
   data `{ stage: "merge", allowed: ruling.allowed, reasons: ruling.reasons, sha: gathered.pr?.sha ?? "" }`.
5. Decide how the attempt ends (3.12), then return `closeAttempt(world, job, <that result>)`.

#### 3.12 How an attempt ends (the decision in `rule`)

Inputs: the evidence of this attempt (`gathered`, with `pr` = `{ number, url, sha }` when this
attempt submitted one), the verdict, the ruling. `link` = `{ pr: pr.number, prUrl: pr.url }` when
`gathered.pr` exists, else nothing; it is added to every result below. **First match wins:**

1. **The law allows the merge and there is a pull request** → run the effect
   - key `pr:merge:<pr.number>`, actor `crew`, job `job.id`,
     what `merge pull request #<pr.number> at <sha7 of pr.sha>`,
   - reconcile: `(await github.viewPr(pr.number)).state === "MERGED" ? { merged: true, sha: pr.sha } : undefined`,
   - perform: `await github.mergePr(pr.number, pr.sha)` → `{ merged: true, sha: pr.sha }`.

   If it succeeds: `{ outcome: "merged", reason: "tests green, SonarQube gate OK, merged", …link }`.
   If anything in it throws:
   `{ outcome: "pr-open", reason: "every check is green but <error message>", …link }`.
2. **The evidence is green (`isGreen(gathered)`) but the law did not allow the merge** (the law is
   `pr-only`, or the Inspector did not say `merge`) →
   `{ outcome: "pr-open", reason: "every check is green; left for a person: <ruling.reasons joined "; ">", …link }`.
3. **Something is red, another attempt may help** — `verdict.decision !== "park"` **and**
   `job.attempt < law.maxAttempts` **and** `isFixable(gathered)` →
   `{ outcome: "retry", reason: <ruling.reasons joined "; ">, feedback: retryFeedback(gathered, verdict), …link }`.
4. **Otherwise the job is parked.** If there is a pull request, first explain on it:
   effect key `pr:comment:<pr.number>:a<job.attempt>`, actor `crew`, job `job.id`,
   what `explain on pull request #<pr.number> why it is parked`,
   reconcile `(await github.hasComment("pr", pr.number, marker)) ? { commented: true } : undefined`,
   perform `await github.commentOnPr(pr.number, parkComment(gathered, ruling.reasons) + "\n\n" + marker)` →
   `{ commented: true }`, where `marker = effectMarker(key)` is a hidden line at the end of the
   comment that a restarted crew looks for (a failure here is not caught: the step fails). Then
   `{ outcome: "parked", reason: <ruling.reasons joined "; ">, …link }`.

How the pieces combine:

- The **Inspector's verdict** matters in exactly two places: the law refuses a merge unless the
  decision is `merge` (inside `mergeRuling`), and a decision of `park` rules out a retry. It can
  never cause a merge the evidence does not back.
- The **ruling** comes from `mergeRuling`: with any evidence missing it is "not allowed" with the
  most direct cause as its one reason (for example `the target's tests fail with this change`,
  `Tirion did not finish the change (…)`); with all evidence present it is the law's `mayMerge`
  (for example `the law is set to pr-only: a person merges`, `SonarQube quality gate is TIMEOUT`,
  `the Inspector decided retry`). Those reason texts are given; this file only joins them.
- A **gate that never answers** gives a `TIMEOUT` reading: not green, and not fixable by Tirion, so
  the job is parked at once and the pull request stays open with the comment.
- The outcomes this file can produce are `merged`, `pr-open`, `retry`, `parked` (from `rule`) and
  `skipped` (from `dismiss`). `done` comes from the triage workflow. `failed`, and a `retry` after
  an error in the crew itself, are written by T19 when a workflow ends without a `job.closed`.

| What happened in the attempt | Outcome | `reason` |
| --- | --- | --- |
| law or Counsel refused it | `skipped` | the reasons, e.g. `Counsel: <reason>` |
| all green, `law.merge` is `auto`, Inspector says merge, merge works | `merged` | `tests green, SonarQube gate OK, merged` |
| same, but the merge is refused by GitHub | `pr-open` | `every check is green but merge of #7 was refused: …` |
| all green, `pr-only` | `pr-open` | `every check is green; left for a person: the law is set to pr-only: a person merges` |
| Tirion failed / change too big / tests fail / gate `ERROR` or new issues, first attempt, Inspector does not say park | `retry` | the ruling's reasons |
| the same on the last attempt, or the Inspector says park, or the gate timed out | `parked` | the ruling's reasons |

### 4. `src/shift/triage-workflow.ts`

Exports: `issueNumberOf(job: Job): number`, `triageTools(world): ToolDefinition[]` (returns
`[label]`), `triageWorkflow(crew): OmegaWorkflow`.

`issueNumberOf(job)` = `Number(job.candidate.id.split("#")[1])`.

#### 4.1 The workflow

- `id: "alibi-triage"`, `name: "Night shift issue triage"`,
  `description: "The Clerk proposes labels for a new issue; the law keeps the allowed ones."`
- Run input (from T19): `{ job: Job, dossier: string }`.
- **No `edges`**: the steps run in the order given.

| Node id | Step | Arguments / input | Returns |
| --- | --- | --- | --- |
| `input` | `inputStep()` | | |
| `clerk` | `agentStep("clerk", crew.clerk, { input })` | `input: "{{input.dossier}}"` | the Clerk's answer (text) |
| `label` | `toolStep("label", "label", { arguments })` | `job: "{{input.job}}"`, `proposal: "{{nodes.clerk.content}}"` | the `JobResult` |
| `final` | `outputStep("final")` | | |

#### 4.2 Tool `label`

`step("label", "Apply the labels the law allows to the issue and say why.", { job: OBJECT, proposal: ANY }, …)`

1. `read = readTriage(String(proposal), law.allowLabels)`; `{ labels, reason, dropped } = read.value`
   (`labels` are already cut down to allowed ones; `dropped` are the proposed labels that were not allowed).
2. Receipt `clerk.proposal`, actor `clerk`:
   msg `proposes <labels joined ", ">: <reason>` when there is at least one label, else just `<reason>`;
   data `{ labels, reason, dropped, by: read.by }`.
3. No label → return `closeAttempt(world, job, { outcome: "skipped", reason: "<reason>; nothing was applied" })`.
   Nothing is done to the issue: no label, no comment.
4. `issue = issueNumberOf(job)`. Two effects, both `actor: "crew"`, `job: job.id`:

   | Key | `what` | After an earlier try | `perform` → value |
   | --- | --- | --- | --- |
   | `issue:label:<issue>` | `label issue #<issue> as <labels joined ", ">` | `idempotent: true`: adding a label that is already there changes nothing | `await github.labelIssue(issue, labels)` → `{ labels }` |
   | `issue:comment:<issue>` | `leave a note on issue #<issue>` | reconcile: `(await github.hasComment("issue", issue, marker)) ? { commented: true } : undefined` | `await github.commentOnIssue(issue, <comment> + "\n\n" + marker)` → `{ commented: true }` |

   `marker = effectMarker("issue:comment:<issue>")`: a hidden last line of the comment.

   The comment is fixed-form: `The night shift labelled this <labels>: <reason> A maintainer will take it from here.`
   where `<labels>` is each label wrapped in backticks, joined with `", "`. Example:
   ``The night shift labelled this `bug`: it describes behaviour that is wrong A maintainer will take it from here.``
5. Return `closeAttempt(world, job, { outcome: "done", reason: "labelled <labels joined ", ">" })`.

### 5. `src/shift/report-workflow.ts`

Exports: `factSheet(facts: ShiftFacts): Record<string, unknown>`,
`numbersBacked(text: string, sheet: string): boolean`,
`reportTools(world): ToolDefinition[]` (returns `[casefile, publish]`),
`reportWorkflow(crew): OmegaWorkflow`.

#### 5.1 `factSheet(facts)`

What the Scribe is told: counts and short facts, nothing it could not find in the report. An
object with exactly these keys, in this order:

| Key | Value |
| --- | --- |
| `repository` | `facts.repo` |
| `simulation` | `facts.mode === "simulation"` |
| `opened` | `clockTime(facts.openedAt)` (`HH:MM`) |
| `closed` | `clockTime(facts.closedAt ?? facts.lastAt)` |
| `duration` | `formatDuration(facts.durationMs)` |
| `cases` | `facts.cases.length` |
| `merged`, `prOpen`, `parked`, `skipped`, `failed`, `done`, `inFlight`, `notReached`, `retries` | every field of `facts.totals`, spread in at this position |
| `leftForAPerson` | `facts.dismissed.length` |
| `minutesOfDebtPaidOff` | `facts.minutesPaidOff` |
| `interruptions` | one object per `facts.interruptions` entry: `{ cause, at: clockTime(darkAt), back: clockTime(resumedAt), pickedUpAt }` |
| `trouble` | one object per `troubles(facts)` entry: `{ title, outcome: OUTCOME_LABEL[outcome], reason }` |
| `modelOutages` | `facts.modelOutages` |
| `receipts` | `facts.receipts` |
| `receiptsCheckOut` | `facts.verified` |

#### 5.2 `numbersBacked(text, sheet)`

True when every number in `text` also appears on the fact sheet.

- "The numbers of a string" are all its maximal runs of digits (`/\d+/g`), each converted with
  `Number`. So `02:37` gives 2 and 37, `007` gives 7, `3.5` gives 3 and 5, `1,000` gives 1 and 0,
  `S106` gives 106; signs are ignored.
- Before reading the numbers of `text`, remove every occurrence of `kill -9`, in any letter case
  (the phrase is a figure of speech in this product, not a count). Nothing is removed from `sheet`.
- The result is true exactly when each number of the cleaned `text` is among the numbers of
  `sheet` (the sheet as a string: any digit run anywhere in it counts, in keys, titles, clock
  times or reasons alike). A text without digits is backed by any sheet.

| `text` | `sheet` | Result |
| --- | --- | --- |
| `3 closed clean.` | `{"merged":3}` | true |
| `4096 cases closed` | `{"cases":8,"merged":2}` | false |
| `Somebody ran kill -9 and 2 still merged` | `{"merged":2}` | true |
| `KILL -9 at 02:37` | `{"opened":"02:37"}` | true |
| `It took 9 tries` | `{"merged":2}` | false |
| `A quiet night.` | `{}` | true |

#### 5.3 The workflow

- `id: "alibi-report"`, `name: "Morning report"`,
  `description: "The ledger becomes a fact sheet, the Scribe narrates it, and the narration is checked before it is used."`
- Run input (from T19): `{ shift: <shift id> }`.
- **No `edges`**: the steps run in the order given.

| Node id | Step | Arguments / input | Returns |
| --- | --- | --- | --- |
| `input` | `inputStep()` | | |
| `casefile` | `toolStep("casefile", "casefile", { arguments })` | `shift: "{{input.shift}}"` | `{ sheet: string }` |
| `scribe` | `agentStep("scribe", crew.scribe, { input })` | `input: "{{nodes.casefile.content.sheet}}"` | the Scribe's answer (text) |
| `publish` | `toolStep("publish", "publish", { arguments })` | `sheet: "{{nodes.casefile.content.sheet}}"`, `narration: "{{nodes.scribe.content}}"` | `{ by: "agent" or "fallback" }` |
| `final` | `outputStep("final")` | | |

#### 5.4 Tool `casefile`

`step("casefile", "Fold the shift's ledger into the fact sheet the Scribe writes from.", { shift: ANY }, …)`

Returns `{ sheet: JSON.stringify(factSheet(shiftFacts(ledger.all()))) }`. The sheet is a **string**
of compact JSON; the Scribe receives exactly that string. The `shift` argument is not used.
Writes no receipt.

#### 5.5 Tool `publish`

`step("publish", "Check the Scribe's narration against the facts and send the digest to chat.", { sheet: ANY, narration: ANY }, …)`

1. `facts = shiftFacts(ledger.all())`; `standard = standardNarration(facts)` (`{ lede, signoff }`).
2. `read = readNarration(String(narration), standard)`.
3. `lede = tame(read.value.lede, 700)`; `signoff = tame(read.value.signoff, 200)`.
4. `backed = numbersBacked(lede + " " + signoff, String(sheet))` — checked against the sheet the
   Scribe was given (the `sheet` argument), not a new one.
5. Choose the narration and the message:

   | Case | `used` (the receipt's data) | msg |
   | --- | --- | --- |
   | `read.by === "agent"` and `backed` | `{ lede, signoff, by: "agent" }` (the tamed texts) | `narration by the Scribe` |
   | `read.by === "agent"` and not `backed` | `{ lede: standard.lede, signoff: standard.signoff, by: "fallback" }` | `the Scribe quoted a number the ledger does not have; using the standard narration` |
   | `read.by === "fallback"` (the answer could not be read) | `{ lede: standard.lede, signoff: standard.signoff, by: "fallback" }` | `narration by the standard template` |

6. Receipt `scribe.narration`, actor `scribe`, no job, data = `used` (`lede`, `signoff`, `by`).
7. `digest = chatDigest(shiftFacts(ledger.all()))` — fold **again**, after the receipt of step 6,
   so the digest carries the narration just chosen.
8. For each webhook in `webhooks(config.report, process.env)`, in the order returned:
   effect key `notify:<webhook.service>`, actor `scribe`, **no job**,
   what `post the morning digest to <webhook.service>`, no reconcile and not idempotent (a
   webhook cannot be asked what it received, so after an interrupted try the digest is posted
   again and the receipt says `via: "repeated"`),
   perform `postDigest(webhook, digest)`.
   If the effect throws: receipt `notify.failed`, actor `scribe`,
   msg `could not post to <webhook.service>: <error message>`, data `{ service: webhook.service }`,
   and carry on with the next webhook.
9. Return `{ by: used.by }`.

### 6. Every side effect

| Key | Actor | `what` | `reconcile` (after a restart) | What the code does with the result |
| --- | --- | --- | --- | --- |
| `tirion:<job>:a<n>` | `tirion` | `Tirion works on "<title>"` (+ ` (resuming its session)`) | a result file that says the run finished successfully | written into `tirion.ran` with `via`; `ok` decides nothing here, `checks` re-reads the receipt |
| `commit:<job>:a<n>` | `crew` | `commit the tested change on <branch>` | none; `idempotent: true` (`git.commit` returns the current head when nothing is staged) | the commit's own fingerprint is checked, then the sha is pushed and recorded |
| `push:<job>:a<n>` | `crew` | `push <branch>` | the remote branch already points at the commit | — |
| `pr:open:<branch>` | `crew` | `open a pull request for <branch>` | an **open** pull request exists for the branch | number and url go into `pr.submitted` |
| `pr:merge:<number>` | `crew` | `merge pull request #<number> at <sha7>` | the pull request is already `MERGED` | success → `merged`; a throw → `pr-open` |
| `pr:comment:<number>:a<n>` | `crew` | `explain on pull request #<number> why it is parked` | a comment carrying the effect's marker is already on the pull request | — |
| `issue:label:<n>` | `crew` | `label issue #<n> as <labels>` | none; `idempotent: true` | — |
| `issue:comment:<n>` | `crew` | `leave a note on issue #<n>` | a comment carrying the effect's marker is already on the issue | — |
| `notify:slack`, `notify:discord` | `scribe` | `post the morning digest to <service>` | none, and not idempotent: repeated after an interrupted try and recorded as `repeated` | a throw → `notify.failed`, carry on |

All of them carry `job: <job id>` except the `notify:` ones.

### 7. What a run looks like in the ledger

The `job.started`, `step.started` and `checkpoint.saved` receipts are written by T19; they are
shown so you can check the order of your own receipts between them.

A code job that merges on the first attempt:

```
job.started
step.started prepare    job.prepared                                      checkpoint.saved prepare
step.started counsel                                                      checkpoint.saved counsel
step.started brief      counsel.opinion, law.ruling (admit)               checkpoint.saved brief
step.started mechanic   effect.intent, effect.done (tirion:…), tirion.ran checkpoint.saved mechanic
step.started checks     diff.measured, law.ruling (diff), checks.ran      checkpoint.saved checks
step.started submit     effect.intent/done (commit:…), effect.intent/done (push:…),
                        effect.intent/done (pr:open:…), pr.submitted      checkpoint.saved submit
step.started gate       gate.waiting, gate.read                           checkpoint.saved gate
step.started evidence                                                     checkpoint.saved evidence
step.started inspector                                                    checkpoint.saved inspector
step.started rule       inspector.verdict, law.ruling (merge),
                        effect.intent/done (pr:merge:…), job.closed       checkpoint.saved rule
```

- Tests fail: after `checks.ran` the next step is `evidence` (no `submit`, no `gate`); `rule`
  writes `inspector.verdict`, `law.ruling` (merge, `sha: ""`), `job.closed` with
  `retry (another attempt follows): the target's tests fail with this change`.
- The retry (a new thread, attempt 2): `job.prepared` says `worktree reused on <branch>`; in
  `submit` the third effect is not repeated (`effect.replayed … open a pull request for <branch>`)
  and `pr.submitted` names the same pull request with the new commit.
- Counsel says no: `brief` writes `counsel.opinion` (`NOT safe to do unattended (medium risk): …`)
  and `law.ruling` (`refused: Counsel: …`); then `step.started dismiss`, `job.closed`
  (`skipped: Counsel: …`).
- A patrol: `step.started scout`, `plan.candidates`, checkpoint; `foreman`; `step.started enqueue`,
  `job.planned` / `candidate.dismissed` …, `plan.done`, checkpoint. A patrol with nothing new:
  `scout`, `plan.candidates` (`… 0 new …`), then `step.started idle`, `plan.done`
  (`patrol 2: nothing new to do`).
- A triage job: `clerk`; `step.started label`, `clerk.proposal`, `effect.intent/done
  (issue:label:101)`, `effect.intent/done (issue:comment:101)`, `job.closed` (`done: labelled bug`).
- The report: `casefile`; `scribe`; `step.started publish`, `scribe.narration`, then per webhook
  `effect.intent/done (notify:…)`, or `effect.intent/failed` followed by `notify.failed`.

## Not obvious

**Structure**

- **Node ids are binding.** The crash drill kills the crew at `step:<node id>` (`step:scout`,
  `step:enqueue`, `step:prepare`, `step:mechanic`, `step:checks`, `step:gate`, `step:rule`,
  `step:casefile`, `step:publish` are all tested), and the end-to-end test expects a clean job to
  run exactly `prepare, counsel, brief, mechanic, checks, submit, gate, evidence, inspector, rule`.
- **A tool step gets nothing implicitly.** Every argument, including `job`, must be listed with
  its template. Whole-string templates give the raw value: `candidates` arrives as an array,
  `reasons` as an array, `pr` as a number, `job` as an object.
- **The agents' inputs are whole-string templates too, and their text formats are read by the
  simulated model.** The stand-in Foreman parses the listing with
  `/^\d+\. id=(\S+) \| (.*)$/` and looks for a field ending in ` min` and a file field before the
  title; the stand-in Scribe does `JSON.parse` on its input and reads `opened`, `cases`, `merged`,
  `parked` and `interruptions`. Wrap the listing or the sheet in any extra words and the shift
  still finishes, but on fallbacks, and the tests that expect `by: "agent"` fail.
- **Branch conditions test `output.content.go` for the boolean `true`.** `go` must be a real
  boolean. `checks` returning `{ go: false }` without `hash` is fine: `submit` (the only reader of
  `hash`) is not reached.
- **`mechanic → checks` is unconditional.** A failed Tirion run still goes through `checks` (which
  returns at once), `evidence`, `inspector` and `rule`, so that the attempt ends with a verdict,
  a ruling and a `job.closed` like any other.
- **Triage and report have no `edges`.** Omega then runs the steps in order. Do not add edges "for
  symmetry" unless you add all of them.

**Receipts**

- **Every job receipt goes through `jobNote`** (so it carries `attempt`), with one exception:
  `job.planned` is written by `enqueue` with `ledger.note` and the job id, because the job does
  not exist before it. `candidate.dismissed` has no job at all.
- **`plan.candidates`: `found` and `fresh` are numbers, `held` is the list** of `{ id, why }`. The
  report counts `held.length`.
- **The audit reads these fields; get them exactly right:** `checks.ran.data.hash` must equal
  `pr.submitted.data.hash` of the same attempt; `pr.submitted.data.pr.sha`, `gate.read.data.reading.sha`,
  `law.ruling(stage merge).data.sha` and the result `sha` of the `pr:merge:` effect must all be the
  same commit; the merge effect must carry the job id; the `law.ruling` for the merge must be
  written **before** the merge effect. That is why `rule` writes verdict, ruling, effect, close in
  that order and why the merge result is `{ merged: true, sha }` on both the perform and the
  reconcile path.
- **`job.closed` is the last receipt an attempt writes, and the worktree goes after it.** T19 and
  the shift fold decide what to do next from that receipt alone. The data must not contain
  `feedback`, `pr` or `prUrl` unless the result has them.
- **Message wording is read by code and by tests**, not only by people: the report detects an
  overruled Scribe by `quoted a number` in the `scribe.narration` message; tests match
  `tests fail`, `files changed, the limit is 4`, `Tirion did not finish`, `Counsel`, `pr-only`,
  `TIMEOUT` in `job.closed` reasons (all of those come from the given `evidence.ts`/`law.ts`
  through `ruling.reasons`; pass them through untouched) and `limit of 1 jobs` in a dismissal.

**Crash safety**

- **`enqueue` folds the ledger again for every candidate.** A duplicate `job.planned` would not
  just be noise: the fold would reset that job to an unstarted first attempt. `room` and
  `busyFiles`, by contrast, are computed once at the start (and then kept up to date by hand).
- **`resumed` must be computed before the Tirion effect runs** (`effects.run` writes the intent,
  after which `started` is always true). It drives four things: the resume note in front of the
  brief, the ` (resuming its session)` suffix, `settle`, and the `resumed` flag given to
  `tirion.run`.
- **Reconciling Tirion accepts only a finished, successful result file.** A missing file or a
  failed result means "run it again", and running again resumes the same Tirion session (the
  session id is the same; Tirion is started with `--resume-existing`). The tests count how often
  each session was launched.
- **The commit effect needs no `reconcile`** because `git.commit` is repeat-safe by itself; it is
  declared `idempotent: true` so that a repeat is not recorded as `repeated`. The
  push effect reconciles on the remote sha. The pull-request effect reconciles only on an **open**
  pull request, and its key has **no attempt in it** (`pr:open:<branch>`): a second attempt replays
  the recorded pull request instead of opening another. The tests count pull requests.
- **`submit` re-checks the fingerprint before committing.** Between `checks` and `submit` the crew
  may have been killed and restarted; what is committed must be what was tested. The check is on
  the staged change against the fork point, so it still holds when `submit` runs again after the
  commit was already made.
- **The change is always measured against the fork point**, not against the previous attempt. On
  a retry the diff statistics and the fingerprint cover the whole branch.
- **`gate.waiting` is written once per attempt and anchors the timeout.** A crew restarted in the
  middle of the wait must not start the clock again or write a second `gate.waiting`. Use
  `world.clock` for both "now" and the sleep, never `Date.now()` or `setTimeout`.
- **A failed SonarQube call is not a reading.** Only a returned reading ends the wait early; a
  reading with status `NONE` is a reading.
- **`publish` may run twice** (the crew can be killed inside it). It then writes a second
  `scribe.narration` (the report uses the last) and the `notify:` effects replay.

**Decisions**

- **A merge that GitHub refuses is `pr-open`, not a retry.** Every check was green; a person can
  press the button.
- **`pr-open` is decided by `isGreen` after the ruling said no**, so it also covers "green, but the
  Inspector said retry or park".
- **`retry` needs all three:** the Inspector did not say park, an attempt is left, and the
  evidence is fixable. Otherwise the job is parked, even on the first attempt (a gate timeout).
- **The comment on a parked pull request is not optional** (a test counts exactly one comment),
  and its key includes the attempt.
- **The law is applied twice to a candidate on purpose:** in `enqueue` (before a job exists) and
  again in `brief` (after Counsel). Both use `admit`; only `brief` adds Counsel's reasons, and
  only `enqueue` adds the same-file and job-limit reasons.
- **The job-limit reason is added only when there is no other reason**, so a candidate the law
  refuses anyway is not also blamed on the limit.
- **Order of the held-back tests in `scout`:** already seen this shift (dropped without a trace),
  then open pull request, then cooling. A candidate that is both cooling and has an open pull
  request is reported with the pull-request reason.
- **`standardNarration` is not tamed and not number-checked**; only the Scribe's text is.

**Known limits of this design (implement them as described; do not "fix" them here)**

- `fetch`, the scout worktree and `lessons.cooling` failures fail the whole `scout` step; only the
  individual scouts are caught.
- The same-file rule in `pr-only` mode counts the files of every job planned tonight, finished or not.
- A candidate turned away by the job limit is recorded as `candidate.dismissed` with the words
  `left for a person`, and counts as dismissed in `plan.done`.
- After a restart inside `enqueue`, `plan.done` counts only what the second run added.
- The install command's result is ignored, and it runs only when the worktree was just created.
- The two comment effects end their comment with `effectMarker(key)` and reconcile by looking for
  it, so a crew killed between posting a comment and writing its receipt does not post it twice.
  The chat effects cannot look: after an interrupted try they post again, and the ledger says so
  (`via: "repeated"`). `alibi verify` reports those as "possibly twice" and still passes.
- Evidence is per attempt: a last attempt that fails before `submit` has no `pr` in its evidence,
  so the pull request an earlier attempt opened gets no comment and the closing receipt no `pr`.
- `numbersBacked` accepts any digit run that appears anywhere on the sheet.

**Typing and style**

- Declare the two edge option objects once with `as const`. Give each `step<I>` call its input
  type (`{ job: Job }` plus the step's own fields).
- `noUnusedParameters` is on: a step that ignores its arguments (`casefile`) takes none.
- `rule`'s decision and `enqueue`'s loop are the two places that grow complex; keep them as
  separate small functions (the project's limit is a cognitive complexity of 15 and no nested
  ternaries).

## Acceptance

`node build/tirion-build.mjs check 18`

It type-checks the four files and runs `test/unit/narration-guard.test.ts`, which exercises
`factSheet` and `numbersBacked` (sections 5.1 and 5.2).

Everything else in this ticket is exercised only by the end-to-end tests of the next two tickets
(`test/e2e/shift.test.ts` in T19; `test/e2e/cli.test.ts` and `test/e2e/plug.test.ts` in T20). A
green check here therefore says little about the workflows: read sections 2–4 and 7 again before
you call this ticket done.
