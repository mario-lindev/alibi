# Alibi: specification

This is what the implementer (Tirion) builds from. Read it once, then work from the ticket.

Companion documents:

- `spec/tickets/NN-*.md`: one ticket per group of files, in build order (`spec/tickets/index.json`).
- `spec/contract/src/**/*.d.ts`: the exact exports of every source file. Names and types are binding,
  because the acceptance tests import them. The doc comments in the contract are part of the spec.
- `spec/RECEIPTS.md`: every receipt kind the crew writes, with its fields and a real example.
- `spec/OMEGA-NOTES.md`: facts about Omega 1.5.0 that were checked against the library.
- `docs/ARCHITECTURE.md`, `docs/CONFIGURATION.md`: the design and the configuration, for people.
- `test/`: the acceptance tests. `sim/`: the simulated world they run against. Read both freely;
  change neither.

## 1. What Alibi is

A crew of AI agents that does a repository's boring chores unattended overnight and can prove what
it did. Agents run on Omega. Every code change to the target repository is written by Tirion, run
headless. A change is merged only when the target's tests pass on it and SonarQube's pull-request
quality gate is `OK` for that exact commit.

Three ideas shape every file:

1. **The model proposes, the law disposes.** Agents have no tools and answer in JSON. Deterministic
   code (`src/policy/law.ts`, `src/shift/evidence.ts`) decides what happens. Every agent decision has
   a deterministic fallback for a missing or unreadable answer.
2. **Every step leaves a receipt.** An append-only, hash-chained ledger (`ledger.jsonl`) is the only
   source of truth. State is never kept anywhere else: what the crew knows after a restart is what it
   can fold out of the ledger.
3. **Every side effect is repeat-safe.** Intent → (when an earlier try is on record: ask the
   outside world whether it landed) → perform → done, or failed with the reason. A crew killed at
   any instant and restarted never does a finished thing twice. The one kind of effect nobody can
   check afterwards (a chat webhook) is done again and recorded as possibly repeated, so the
   ledger never claims more than it knows.

## 2. Ground rules for the implementer

- Write only under `src/` and `bin/`. Never edit `test/`, `sim/`, `spec/`, `build/`, `docs/`.
- A ticket is done when `node build/tirion-build.mjs check <id>` prints `PASS`. The check is: the
  ticket's files exist, type-check, are clean under `eslint` with SonarSource's rules, and the
  ticket's acceptance tests pass.
- The contract is binding: export exactly what `spec/contract/` shows for each file, with those
  names and types. Extra non-exported helpers are fine.
- Where the ticket, the contract and a test disagree, the test wins; say so in your final message.
- Human-readable messages (receipt `msg` texts, errors, report sentences) matter: the tests match
  key phrases, and people read them at 7 a.m. Use the wording the ticket gives.

## 3. Coding standards

The repository's `main` branch must pass a SonarQube quality gate with no new issues, at least 80%
coverage and almost no duplication. Write code that passes it the first time:

- TypeScript that Node runs directly (Node 22.18+ type stripping). **Erasable syntax only**: no
  `enum`, no `namespace`, no constructor parameter properties, no decorators. ES modules. Relative
  imports end in `.ts`. Type-only imports use `import type` (the project sets `verbatimModuleSyntax`).
- No runtime dependencies except `@future-agi/omega-core`, `@future-agi/omega-sdk`,
  `@future-agi/omega-memory` (all 1.5.0) and Node's standard library. Never install anything from
  the `@omega` scope.
- `strict` TypeScript, no `any`, no non-null `!`, no unused locals or parameters. Prefer `readonly`
  fields and `readonly T[]` parameters.
- The project sets `noUncheckedIndexedAccess`: `list[0]` and `record[key]` are `T | undefined`.
  Handle the undefined case (`?? fallback`, an early return); do not silence it.
- `npm run lint` must be clean. It runs SonarSource's own rules (`eslint-plugin-sonarjs`), the ones
  the SonarQube quality gate applies, and the ticket check runs it on the files you write. The
  rules that are easiest to trip:
  - **No template literal inside a template literal.** Give the inner part a name first.
  - **No nested ternary.** Use `if`/`return`, or a small function.
  - **Cognitive complexity of a function at most 15.** Turn a long `if`/`else if` chain over a
    receipt's `kind` into a `switch` inside a helper; split loops that do several jobs.
  - **Regular expressions must run in linear time.** No `x+$`, no `\s*` on both sides of an
    optional group, no lazy `.+?` followed by optional parts. When in doubt use string methods
    (`startsWith`, `split`, `lastIndexOf`, `trimEnd`) and a short, fully anchored pattern.
  - **Sort with a compare function** (`(a, b) => a.localeCompare(b)`), never a bare `.sort()`.
  - No optional property or parameter whose type also says `| undefined`.
  - No unused variables, no nested assignments, no `void` expressions, no commented-out code.
- Keep functions small: no functions nested more than four deep, at most seven parameters (prefer
  an options object).
- **Never use a shell.** Run programs with `execFile`/`spawn` and an argument list. Never build a
  command line by joining strings. Never pass untrusted text as a program name.
- No `console.log` in library code. The command line prints through the `say` function it is given.
- Never log, store or print a secret. Tokens are read from the environment at the moment of use and
  sent only as HTTP headers. Error messages must not contain tokens or webhook URLs.
- Text that came from a model, an issue or a finding is untrusted: escape it wherever it is rendered
  (HTML, SVG, Markdown table cells) and never let it choose a program, a path, a URL or a label that
  is not on an allow-list.
- No duplicated blocks: share a helper instead.
- Every exported function, class and interface has a short doc comment that says what it is for.
- Files stay focused; if one grows past about 300 lines, split it.
- Use `node:` specifiers for built-in modules, `String#replaceAll` over global regex replace where
  it reads better, `Number.parseInt`/`Number.isNaN`, optional chaining, and `??` rather than `||` for
  defaults.

## 4. Module map

```
bin/alibi.mjs                 entry: default OMEGA_TELEMETRY to "0" and OMEGA_NO_UPDATE_CHECK to "1"
                              unless already set, import src/cli.ts, set process.exitCode from main()
src/
  types.ts                    shared types: Candidate, Job, Receipt, Clock, evidence shapes
  config.ts                   AlibiConfig, DEFAULTS, mergeConfig, configProblems, loadConfig
  cli.ts                      the `alibi` command line: main(argv, say) → exit code
  doctor.ts                   `alibi doctor`: preflight checks
  util/
    hash.ts                   sha256, canonical JSON, short ids, slugs
    fsx.ts                    atomic writes, JSON and JSON Lines files
    exec.ts                   run a program without a shell; find a program on PATH; isAlive
    clock.ts                  the system clock; local-time formatting; shift ids
  ledger/
    ledger.ts                 the hash-chained ledger and its human-readable log
    effects.ts                intent → reconcile → perform → done
    audit.ts                  the five checks behind `alibi verify`
  policy/
    law.ts                    admit, checkDiff, mayMerge: the deterministic rules
  world/                      adapters to the outside; nothing else touches the outside
    git.ts                    worktrees, staging, diff statistics and fingerprints, commit, push
    github.ts                 pull requests and issues through the `gh` command line
    sonar.ts                  SonarQube Web API: issues, rules, quality gates
    tirion.ts                 Tirion as an Omega-supervised command-line subagent
    worker-shim.ts            stops the worker when the crew that started it dies
    checks.ts                 runs the target's tests, once or repeatedly
  agents/
    crew.ts                   the five agents' instructions; lenient readers for their answers
    models.ts                 the model provider: Tirion ask mode or an Omega spec; fail-soft wrapper
  chores/
    scouts.ts                 find candidates: SonarQube issues, outdated packages, flaky tests, issues
  shift/
    exit.ts                   exit codes and the CannotStart error
    layout.ts                 where a shift's files live; which shift a command means
    storekey.ts               a project-local key for Omega's encrypted stores
    chaos.ts                  the crash drill (ALIBI_CHAOS)
    lessons.ts                what to leave alone for a few nights
    state.ts                  foldShift: the shift's state, folded from the ledger
    world.ts                  builds the World (ledger + every adapter) from the config
    steps.ts                  how a workflow step is declared; job receipts; worktree paths
    brief.ts                  the dossier for Counsel and the brief for Tirion
    evidence.ts               gather a job's evidence from the ledger; the merge ruling
    plan-workflow.ts          alibi-plan: scout → foreman → enqueue | idle
    job-workflow.ts           alibi-job: the path of one code change
    triage-workflow.ts        alibi-triage: clerk → label
    report-workflow.ts        alibi-report: casefile → scribe → publish; the narration guard
    shift.ts                  the crew process: open, work until the deadline, close, report
    supervisor.ts             keeps a crew running; records crashes
  report/
    facts.ts                  shiftFacts: everything the reports say, from the ledger
    words.ts                  sentences: narration, what went wrong, digest, voice script
    comic.ts                  the four-panel comic strip (SVG)
    dashboard.ts              the one-page dashboard (self-contained HTML)
    publish.ts                write the report files; record the voice briefing
    notify.ts                 Slack and Discord webhooks
```

## 5. The life of a job

A **candidate** is something a scout found (a SonarQube issue, an outdated package, a flaky test, an
unlabelled issue). The plan workflow turns admitted candidates into **jobs**. A job has an id
(`<chore tag>-<8 hex of the candidate id>`), a branch (`alibi/<slug>-<same hex>`), and an attempt
number starting at 1.

An attempt ends with exactly one `job.closed` receipt whose `outcome` is one of:

| Outcome | Meaning | Final? |
| --- | --- | --- |
| `merged` | every receipt green, pull request merged | yes |
| `pr-open` | green, but `law.merge` is `pr-only`: left for a person | yes |
| `done` | a job that changes no code (triage) did its work | yes |
| `skipped` | refused before any code was touched (the law, or Counsel) | yes |
| `parked` | attempts used up; what exists (a pull request, a reason) is left for a person | yes |
| `failed` | the crew itself could not complete the job | yes |
| `retry` | this attempt failed; the next attempt gets `feedback` | no: `foldShift` bumps the attempt |

A retry reuses the same worktree and branch (the previous change is still there, and the brief says
so) and the same pull request if one was opened. It runs on a new Omega thread:
`<job id>-a<attempt>`.

## 6. Crash recovery, in one paragraph

Omega's workflow checkpointer persists each finished step. After a restart the crew folds the
ledger, finds the job that was started and not closed, writes `job.resumed` and runs the same
workflow on the same thread id; Omega skips finished steps and re-runs the one that was in flight.
That step reaches its side effects again, and `Effects.run` makes each of them safe to reach twice.
The crash drill (`src/shift/chaos.ts`) and `test/e2e/plug.test.ts` are the proof.

A kill can also leave a lock on one of Omega's files (a directory `<file>.lock`), and Omega's
session store treats one without an owner record as held for 30 seconds. The crew that takes over
a shift holds the crew lock, so it is alone there: it removes the lock directories it finds in the
shift's working directory and run directory before it uses any store (T19).

A power cut in the middle of a write leaves a partial last line in `ledger.jsonl`; the crew cuts
it off when it reopens the ledger. Any other damage (a line that is not a receipt, a chain that
does not link) makes the crew refuse to start: the ledger is what tells it what is already done,
and it must not repeat work on the strength of a ledger it cannot trust.

## 7. Tirion on the command line

One job attempt is one headless run. The brief goes on **stdin**, never on the command line:

```
tirion --prompt - --mode build --cd <worktree> --format result-json --result-file <file>
       --output-last-message <file> --session-id <id> --resume-existing
       --access <config.tirion.access> --prompt-permission-mode allow-and-record
       --timeout <seconds> --no-memory-auto-save [extraArgs…]
```

- `--mode build` is Tirion's mode for making changes. It is left out when `config.tirion.extraArgs`
  names a mode of its own: Tirion takes one `--mode`.
- The session id is chosen by the crew: `alibi-<shift>-<job id>-a<attempt>` (letters, digits, `.`,
  `_`, `-`; must not start with `sess_`). `--resume-existing` makes the same command resume the
  session after a crash.
- The result file is JSON: `{ exit_code, exit_classification, outcome: { status }, session_id,
  final_text, model_steps, error? }`. A run counts as successful only when `exit_code` is 0 **and**
  `exit_classification` is `"success"`.
- Asking a question (the agents' default way to think): `tirion --prompt - --mode ask --ephemeral
  --format result-json --result-file <file> --timeout <seconds> --no-subagents
  --no-memory-auto-save`, run in the target's checkout (ask mode is read-only). The answer is
  `final_text`.
- Tirion's process gets only the environment variables named in `config.tirion.passEnv`.

## 8. The outside world

| Adapter | Uses | Notes |
| --- | --- | --- |
| git | the `git` program | Work happens in worktrees under the shift's working directory, on `alibi/…` branches cut from `origin/<default branch>`. The crew never pushes to the default branch: `push` refuses any branch that does not start with `alibi/`. |
| GitHub | the `gh` program, `--repo owner/name`, JSON output | Pull requests: list by head branch, create, view, squash-merge with `--match-head-commit`, comment. Issues: list open, add labels, comment. |
| SonarQube | Web API over HTTPS with `Authorization: Bearer <token>` | `/api/issues/search`, `/api/rules/show`, `/api/project_pull_requests/list`, `/api/qualitygates/project_status`. |
| Tirion | the `tirion` program through Omega's `SubagentSupervisor` | See section 7. |

## 9. Exit codes

| Code | Meaning | Supervisor |
| --- | --- | --- |
| 0 | the shift is over and its report is written | stops |
| 2 | cannot start (bad config, missing program, another crew holds the lock) | stops |
| 75 | paused on request | stops |
| anything else, or killed by a signal | crash | writes `crash.detected`, restarts |

## 10. What `alibi verify` proves, and what it cannot

`alibi verify [shift] [--seal HASH]` reads a shift's ledger and nothing else. It needs no network,
no token and no trust in the crew that wrote the ledger.

| Check | What a pass means |
| --- | --- |
| receipt chain | every line of the file is a receipt, and each receipt's hash covers its content and the receipt before it: nothing was edited, dropped from the middle or reordered |
| no side effect twice | each side effect is recorded as done once and was announced first; in a finished shift none is left unaccounted for. An effect that had to be done again blind is counted and named, not hidden. |
| every merge is backed | each merge has, in its own job and attempt and before it: green tests on a fingerprinted change, a SonarQube gate `OK` for that exact commit with no new issues, the Inspector's verdict `merge`, and the law's ruling |
| committed is what was tested | the fingerprint taken from each commit equals the fingerprint of the change the tests ran on |
| one ending per job | no job is closed twice or closed without being planned, and a closed shift leaves no attempt open |
| seal (with `--seal`) | the ledger contains the receipt whose hash the morning report quotes, so it is the ledger that report was written from |

A hash chain shows that what is there was not edited. It cannot show that nothing was **cut from
the end**: the first half of an honest ledger is still an honest chain. Two things cover that. A
finished shift ends with a `report.written` receipt, and `verify` says whether the ledger does.
And every morning report prints a seal, the hash of that last receipt; `verify --seal` fails
when the ledger no longer contains it.

What `verify` cannot do is vouch for the outside world. It proves that the receipts are consistent
and unedited, not that SonarQube or GitHub said what a receipt records. For that, every receipt of
a merge carries the commit sha, the pull request number and the SonarQube analysis link, which
anyone can open.

## 11. What the record keeps to itself

A team publishes `runs/<shift>/`, and a hash-chained ledger cannot be tidied afterwards. Two rules
keep that folder fit to publish.

1. **Kept text is discreet.** Text that comes from a program run on this machine passes through
   `discreet` (`src/util/exec.ts`, T01) before anything else sees it: the end of a test run's
   output (T11), Tirion's summary and errors (T11), Tirion's answers to the agents (T12), the
   message of a failed command (T01), and what the flaky-test scout keeps of a failing run,
   the test's name included (T14). The directory the program ran in becomes `.`, the home
   directory `~`, and whatever stands before the `@` of a URL `***`. The ledger does the same to
   every receipt as it is written (T03), as a net. Lists of strings in a receipt are the
   exception: the crew reads them back and acts on them, so they are kept as given. A command
   from the configuration is such a list, so a command written with a full path keeps it.
2. **Only the crew's own files are in the record.** `runs/<shift>/` holds what the crew wrote: the
   ledger, the shift log, Omega's trace and the reports. Files that Tirion writes itself (its
   result and last-message file for each attempt, its answers to the agents) go under the shift's
   working directory, which is never published. The ledger carries what the crew read from them.

This is care, not a promise about what a target's tests print.
