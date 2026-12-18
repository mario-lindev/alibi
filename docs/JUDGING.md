# How Alibi maps to the judging criteria

Each line points at something you can open or run. Two kinds of evidence exist only after a step a
person has to take: files under `src/` appear as Tirion builds them ([build/STATUS.md](../build/STATUS.md)
shows how far that has got), and `runs/<shift>/` appears after a real shift.

## Tirion and SonarQube (25)

| What | Where |
| --- | --- |
| The product's source is written by Tirion, ticket by ticket | `build/STATUS.md`, `build/log/*.result.json` (Tirion's own result files, with this machine's paths shortened), `git log -- src` (one commit per ticket, naming the Tirion version and session) |
| Tirion cannot pass a ticket by editing the tests | `build/tirion-build.mjs`, `restoreForeignChanges` |
| SonarQube analyses `main` on every push | `.github/workflows/ci.yml`, `sonar-project.properties` |
| Clean-code standards are part of every ticket | `spec/SPEC.md`, "Coding standards" |

## Omega (25)

| What | Where |
| --- | --- |
| Five agents and their instructions | `src/agents/crew.ts` |
| Four workflows built with `defineWorkflow`, with branches | `src/shift/plan-workflow.ts`, `job-workflow.ts`, `triage-workflow.ts`, `report-workflow.ts` |
| Crash-safe runs through `createWorkflowCheckpointer` and `FileWorkflowRunStore` | `src/shift/shift.ts` |
| Tirion as an Omega-supervised command-line subagent in a sandbox | `src/world/tirion.ts` |
| A custom Omega `ModelProvider` that thinks through Tirion | `src/agents/models.ts` |
| Omega's trace kept with each shift | `runs/<shift>/omega-trace.json` |

## The tools working together (20)

The hackathon's best case is: *Omega agents hand every code change to Tirion, and nothing gets
merged until SonarQube passes it.* That sentence is the `alibi-job` workflow:

`prepare → Counsel → brief → Tirion → checks → submit → SonarQube gate → evidence → Inspector → rule`

- Every code change goes through the `mechanic` step, which runs Tirion. There is no other way for
  the crew to change a file in the target.
- `rule` merges only if `mayMerge` allows it: tests green on the same change, gate `OK` for the same
  commit, no new issues. See `src/policy/law.ts` and `src/shift/evidence.ts`.
- `alibi verify` re-derives it after the fact for every merge, from the ledger alone (`src/ledger/audit.ts`).
- A red gate goes back to Tirion with SonarQube's own findings as feedback: one retry, then parked.

## Would a real team leave this running? (20)

| Worry | Answer | Proof |
| --- | --- | --- |
| It dies at 3 a.m. | Supervisor restarts it; it resumes from the checkpoint and the ledger. | `test/e2e/plug.test.ts`: killed at 14 chosen points, killed while Tirion is mid-job, three power cuts in one shift, a lock left behind by a dead crew, a repository that lives under the home directory. `test/e2e/cli.test.ts`: the supervisor killed too |
| It does something twice | Intent → reconcile → perform → done for every side effect. The one kind that cannot be checked afterwards (a chat message) is recorded as possibly repeated. | `test/unit/effects.test.ts`, audit check 2 |
| It merges something bad | The law, the target's tests and SonarQube all have to agree, for the same commit. | `test/e2e/shift.test.ts`, audit checks 3 and 4 |
| The model has a bad night | Every decision has a deterministic default; work continues. | "with the model unreachable every decision falls back" |
| Someone plants instructions in an issue | Agents have no tools; labels are allow-listed. | "an instruction hidden in an issue cannot make the crew apply a label" |
| It runs away | Caps on jobs, attempts, files, lines; protected paths; `pr-only` mode. | `test/unit/law.test.ts` |
| Nobody knows what it did | The ledger, and a report that puts what went wrong first. | `runs/<shift>/` |
| The published log gives something away | Kept text names files from the worktree, writes the home directory as `~` and drops credentials in URLs; Tirion's own files stay out of `runs/`. | `test/unit/util.test.ts` ("discreet"), `test/unit/ledger.test.ts` ("what a receipt keeps"), `test/e2e/shift.test.ts` |
| Someone edits the record afterwards | Receipts are hash-chained; every report prints a seal, and `alibi verify --seal` fails on a ledger that was edited or cut. | `test/unit/audit.test.ts`, `test/e2e/cli.test.ts`; [what it proves and what it cannot](../spec/SPEC.md#10-what-alibi-verify-proves-and-what-it-cannot) |

## Demo video (10)

Script and shot list: [DEMO-VIDEO.md](DEMO-VIDEO.md).

## Bonus: best morning report

`runs/<shift>/report.html` (one-page dashboard), `report.md` (digest), `comic.svg` (comic strip),
`voice.txt` and `voice.m4a` (voice note), plus a Slack or Discord message. All generated from the
ledger; "What went wrong" is the first section.
