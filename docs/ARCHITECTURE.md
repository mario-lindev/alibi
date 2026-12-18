# Architecture

## Processes

```
alibi start                      the supervisor: starts the crew, restarts it if it dies
└─ alibi crew                    one crew process: an Omega app with five agents and the step tools
   └─ worker shim                stops its worker if the crew dies
      └─ tirion --prompt -       one headless Tirion run per job attempt
```

The supervisor is deliberately tiny (about a hundred lines, no model, no network). Exit code 0
means the shift is over, 2 means it could not start, 75 means it was asked to stop. Anything else is
a crash: the supervisor writes a `crash.detected` receipt and starts the crew again, with a backoff
of 2, 4, 8 … 60 seconds, up to `shift.maxRestarts` times.

## What is on disk

```
runs/<shift>/                    the public record of one shift, written by the crew
  ledger.jsonl                   every receipt, hash-chained
  shift.log                      the same story, one human-readable line per receipt, local time
  report.html  report.md         the morning report
  comic.svg  voice.txt  voice.m4a
  facts.json                     the facts the reports were rendered from
  omega-trace.json               Omega's own trace of every workflow, agent and tool call
.alibi/                          working state; never published
  store.key                      key for Omega's encrypted file stores, private to this project
  lessons.json                   what the crew learned across nights (what to leave alone for a while)
  shifts/<shift>/                Omega checkpoints, Tirion session records, git worktrees, locks
    tirion/<job>-a<n>.result.json   Tirion's own result file for each attempt, and its last message
    brain/                          Tirion's answers to the agents' questions
```

### What the record keeps to itself

A team publishes `runs/<shift>/`, and a hash-chained ledger cannot be tidied afterwards. So two
things happen before anything is written there.

- **Text is made discreet.** Whatever the crew keeps of a program's output (the end of a test run,
  Tirion's summary and answers, the error of a failed command) first loses where things live on the
  machine: the directory the program ran in becomes `.`, the home directory `~`, and a user name,
  token or password inside a URL `***`. A stack trace in a receipt, a pull request or the report
  reads `file://./test/feed.test.js:12:3`. The ledger does the same to every receipt as it is
  written, as a net under the places that already do it.
- **Only the crew's own files are in the record.** Tirion writes its result files itself, and the
  crew cannot vouch for what is in them, so they stay in `.alibi/`. The ledger carries what the
  crew read from them: status, exit code, the first line of what Tirion said, the session id.

Two things are kept exactly as given, because the crew reads them back and runs them: the test
and chore commands from your configuration. Write them without full paths (`npm test`, not
`/Users/you/bin/run-tests`) if the record will be published.

This is care, not a promise about what your tests print. Skim a run before you publish it.

## Receipts

A receipt is one JSON line:

```json
{"seq":412,"ts":"2026-12-18T02:31:07-08:00","shift":"2026-12-18-0214","kind":"gate.read",
 "actor":"sonar","job":"sonar-59ca9888","data":{"msg":"SonarQube quality gate OK for 3f2c1ab, no new issues","reading":{…},"attempt":1},
 "prev":"9be1…","hash":"41c7…"}
```

`hash` is the SHA-256 of the receipt's canonical JSON (keys sorted) without the `hash` field, and
`prev` is the hash of the receipt before it. Editing, removing, reordering or inserting a receipt
breaks the chain from that point on. Keys are sorted by code unit, not by the machine's language
settings, so a ledger hashes the same everywhere.

Cutting receipts off the **end** leaves a shorter chain that still links, so the chain alone cannot
show it. A finished shift therefore ends with one particular receipt, `report.written`, and every
report prints its hash as the shift's seal. See *The audit* below.

| Kind | Written when |
| --- | --- |
| `shift.opened` `shift.resumed` `shift.heartbeat` `shift.paused` `shift.closed` | the shift starts, a new crew takes over, every few minutes, on a polite stop, at the end |
| `plan.candidates` `candidate.dismissed` `job.planned` `plan.done` `scout.failed` | a patrol finds work, the law refuses a candidate, a job is queued |
| `job.started` `job.resumed` `job.prepared` `job.closed` | a job attempt begins, is picked up after a restart, has its worktree, ends |
| `step.started` `checkpoint.saved` | Omega starts a workflow step, Omega has saved the step's result |
| `counsel.opinion` `inspector.verdict` `clerk.proposal` `scribe.narration` | an agent has answered (with `by: agent` or `by: fallback`) |
| `law.ruling` | a deterministic rule decided, at stage `admit`, `diff` or `merge` |
| `tirion.ran` `diff.measured` `checks.ran` `pr.submitted` `gate.waiting` `gate.read` | the evidence for a change accumulates |
| `effect.intent` `effect.done` `effect.failed` `effect.replayed` | a side effect is announced, finished (performed, found in place, or repeated), failed with a reason, or refused a second time |
| `crash.detected` | the supervisor found the crew dead |
| `model.unavailable` `notify.failed` `report.problem` | something around the crew failed and the crew carried on |
| `report.written` | the last receipt of a shift |

## Side effects that survive a crash

Every action on the outside world goes through one function, `Effects.run`:

1. Write `effect.intent` with a key that names the action (`pr:open:alibi/s3504-59ca9888`).
2. Perform the action.
3. Write `effect.done` with the result, or `effect.failed` with the reason.

After a restart the same step runs again and reaches the same key:

- `effect.done` exists → the stored result is returned and an `effect.replayed` receipt is written.
  Nothing is done.
- An earlier try is on record without a result → nobody knows how far it got, so the effect says
  how to find out:

| The effect | After an interrupted try | Recorded as |
| --- | --- | --- |
| has a `reconcile` (push, pull request, merge, Tirion run, comments) | asks the world: is the commit on the remote? is there an open pull request for this branch? is it merged? did Tirion leave a successful result file? does a comment carry this effect's hidden marker? If yes, nothing is done. | `effect.done`, `via: reconciled` |
| is `idempotent` (commit, label) | is simply done again: doing it twice changes nothing | `effect.done`, `via: performed` |
| has neither (a chat webhook) | is done again, because nothing can tell | `effect.done`, `via: repeated` |

If the world cannot be asked (the network is down), nothing is performed blindly: the failure is
passed on and the step fails.

Effect keys: `tirion:<job>:a<n>`, `commit:<job>:a<n>`, `push:<job>:a<n>`, `pr:open:<branch>`,
`pr:merge:<number>`, `pr:comment:<number>:a<n>`, `issue:label:<n>`, `issue:comment:<n>`,
`notify:slack`, `notify:discord`.

Omega's checkpointer covers the other half: a workflow step that finished is not run again, and the
step that was in flight is run again from its saved inputs. Because the in-flight step re-runs, its
side effects must be safe to reach twice, and the protocol above makes them so.

One more thing can be left behind by a kill: a lock. Omega guards each of its files with a lock
directory (`<file>.lock`). A crew killed between making the session store's lock and writing who
holds it leaves a lock that Omega treats as held for the next 30 seconds, and every Tirion run in
that time fails. So the crew that takes over a shift, once it holds the shift's own lock and is
therefore the only one there, removes the lock directories it finds in the shift's two folders
before it touches a store. This was found by a test that cuts the power three times in a row.

## The crash drill

`ALIBI_CHAOS=<point>` makes the crew send itself SIGKILL the first time it reaches a named point,
once. Points are `step:<node>` (a workflow step is about to run) and `effect:<key prefix>` (a side
effect has happened and its receipt is not written yet: the worst moment to die). The end-to-end
tests use this to kill the crew at fourteen points and then check the remote and the pull requests.
Three more tests kill it from outside at moments nobody chose: once while Tirion is mid-job, three
times in quick succession, and once with the whole world placed under the home directory.

## The audit

`alibi verify` reads the ledger and nothing else: no network, no token, no state from the crew.

1. **Receipt chain.** Every line of the file must be a receipt, and every hash and every `prev`
   link is recomputed. A partial last line, as a power cut leaves, is reported and ignored.
2. **No side effect twice.** No effect key has more than one `effect.done`, none is done without
   having been announced, and a finished shift leaves none unaccounted for. Effects that had to be
   repeated blind are counted and named.
3. **Every merge is backed.** For each merge, in the same job and attempt and before it: a green
   `checks.ran` with a fingerprint, a `gate.read` that is `OK` for the merged commit of that pull
   request with no new issues, the Inspector's verdict `merge`, and a `law.ruling` at stage `merge`,
   written by the law, that allowed it.
4. **Committed is what was tested.** The fingerprint taken from each commit equals the fingerprint
   of the change the tests ran on. The two are measured independently: one from the staged change
   before the tests, one from the commit itself.
5. **One ending per job.** No job is closed twice or without being planned, and a closed shift
   leaves no attempt open.

Then it says whether the ledger ends with `report.written`, and with `--seal HASH` it checks that
the ledger contains the receipt whose hash the report quotes. A ledger that was cut at the end
passes checks 1 to 5 as "verified so far" and fails the seal.

What the audit cannot do is vouch for the outside world: it shows that the receipts are consistent
and unedited, not that SonarQube or GitHub said what a receipt records. Every merge's receipts carry
the commit, the pull request number and the analysis link, so anyone can look.

## The agents and their defaults

| Agent | Decides | If the model is silent or unreadable |
| --- | --- | --- |
| Foreman | the order of the queue | cheapest estimated effort first |
| Counsel | whether a finding is safe to hand to Tirion, the risk, hints for the brief | safe at medium risk, no hints; the law still applies |
| Inspector | merge, retry or park, from the evidence | merge only if the deterministic merge ruling allows it; retry on a first failure; park on a second |
| Clerk | labels for an issue | no label; the issue is left for a person |
| Scribe | the report's opening paragraph | a standard paragraph built from the facts |

An agent's answer is a proposal. The law is applied after it, every time.

## The simulation

`sim/` holds stand-ins used by the tests and `alibi demo`: a scripted Tirion that applies canned
fixes (and can be told to misbehave), a `gh` that keeps pull requests and issues in a JSON file and
really squash-merges on a local bare remote, a small HTTP server that answers the SonarQube Web API
paths the crew calls, and a scripted model. The crew code is the same in simulation and live;
only the binaries and URLs in the config differ. Simulated output is stamped `SIMULATION`.
