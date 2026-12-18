# Alibi

**The night shift that can prove what it did.**

Alibi is a small crew of AI agents that works through a repository's boring chores while the team
sleeps: small SonarQube findings, patch and minor dependency updates, flaky tests, unlabelled
issues. Agents run on [Omega](https://github.com/future-agi/omega). Every code change is written by
[Tirion](https://www.sonarsource.com/), Sonar's coding agent. Nothing is merged until the tests pass
and SonarQube's quality gate is green for that exact commit.

What makes it different is the morning after. Every step the crew takes leaves a hash-chained
receipt. The morning report is generated from those receipts and nothing else, and one command,
`alibi verify`, re-checks the ledger behind it: no network, no token, no trust in the crew that
wrote it. You do not have to take the agents' word. You can check their alibi.

![Comic strip recap of a shift](docs/img/comic-sim.svg)

*The comic-strip recap of a **simulated** shift (stand-in Tirion, GitHub and SonarQube) with the
plug pulled twice, rendered by the design prototype. Real shifts leave their record under
[`runs/`](runs/).*

Built for the WeMakeDevs **Night Shift** hackathon (17–23 December 2026).

## Where this stands

Read this first, because the rest of this page describes the finished product.

- **The product's source (`src/`, `bin/`) is written by Tirion**, from the specification and
  acceptance tests in this repository, one ticket at a time. [build/STATUS.md](build/STATUS.md) is
  the tally. Until it shows every ticket built, the commands on this page will not all run.
- **`runs/` holds real shifts only.** If it is empty, no real shift has been published yet.
- Pictures and sample output on this page are marked where they come from a simulation.

To build it yourself: `npm ci`, connect a model to Tirion, then `npm run build:tirion`
(see [docs/SUBMISSION.md](docs/SUBMISSION.md)).

## The idea in one line

**The model proposes. The law disposes. The ledger remembers.**

- **The model proposes.** Five Omega agents (Foreman, Counsel, Inspector, Clerk, Scribe) plan,
  assess, judge, label and narrate. They have no tools. They answer in JSON, and that is all.
- **The law disposes.** Plain, deterministic rules decide what actually happens: which findings may
  be attempted, how large a change may be, which labels exist, and whether a pull request may be
  merged. No model output can widen them. A model that goes quiet or talks nonsense costs nothing:
  every decision has a deterministic default.
- **The ledger remembers.** Each step appends a receipt to `runs/<shift>/ledger.jsonl`, hashed over
  the one before. Side effects (a commit, a push, a pull request, a merge, a comment) are written
  as *intent → done*, and after a crash the crew asks the outside world whether the interrupted
  one landed before doing it again.

## What a night looks like

```mermaid
flowchart LR
  subgraph plan [Patrol]
    S[Scouts: SonarQube, npm, tests, issues] --> F[Foreman orders the queue]
    F --> L1{Law: may we try this?}
  end
  L1 -- no --> P[Left for a person, with the reason]
  L1 -- yes --> C[Counsel: risk and brief]
  C --> T[Tirion writes the change]
  T --> D{Law: small enough? protected paths?}
  D --> X[Target's own tests]
  X --> PR[Commit, push, pull request]
  PR --> G[SonarQube gate for that commit]
  G --> I[Inspector: merge, retry or park]
  I --> L2{Law: is every receipt green?}
  L2 -- yes --> M[Merge]
  L2 -- no --> K[Retry once with feedback, then park with the evidence]
```

Four Omega workflows do the work, each crash-safe through Omega's workflow checkpointer:

| Workflow | Steps |
| --- | --- |
| `alibi-plan` | scout → Foreman → enqueue |
| `alibi-job` | prepare → Counsel → brief → **Tirion** → checks → submit → **SonarQube gate** → evidence → Inspector → rule |
| `alibi-triage` | Clerk → label |
| `alibi-report` | case file → Scribe → publish |

## The chores

| Chore | What the crew does | What it will not do |
| --- | --- | --- |
| `sonar-debt` | Takes open SonarQube issues the law admits (by rule, severity, type and estimated effort) and has Tirion fix them one at a time, one small pull request each. | Touch CRITICAL or BLOCKER issues, security hotspots, anything over the effort limit, or protected paths. |
| `deps` | Applies patch and minor updates from `npm outdated`, one package per pull request. | Major versions. |
| `flaky` | Runs the test suite several times, finds tests that fail only sometimes, has Tirion fix the cause, and verifies by running the test repeatedly. | Delete or skip a test to make it pass: the diff limits and the Inspector both see it. |
| `triage` | Proposes labels for unlabelled issues and says why in a comment. | Apply any label that is not on the allow-list, close issues, or act on instructions written inside an issue. |

## Three promises, and how to check each

### 1. Nothing is merged until SonarQube passes it

A merge needs all of these receipts for the same commit: Tirion finished, the diff is inside the
law's limits, the target's tests passed on exactly that change (compared by fingerprint), a pull
request exists, SonarQube's quality gate for that pull request reads `OK` *for that head commit*
with no new issues, the Inspector said merge, and the law agreed. `alibi verify` re-derives this for
every merge in the ledger and fails if any link is missing.

A red gate is not the end: the crew sends the gate's findings back to Tirion once, in the same
worktree, and tries again. A second red parks the pull request with a comment that says why.

### 2. Pull the plug at any moment

Kill the crew with `kill -9`. A small supervisor notices, records the crash in the ledger and starts
a new crew. The new crew resumes from Omega's checkpoint for the step that was running, and from the
ledger for everything else:

- A step that had finished is never run again.
- A side effect that had happened but was not yet recorded is found in place (the branch is on the
  remote, the pull request exists, the merge is done, the comment carries the crew's hidden marker)
  and recorded, not repeated.
- One kind of side effect cannot be checked afterwards: a message to a chat webhook. If the plug
  is pulled in the instant between posting it and recording it, the digest is posted again, the
  receipt says so, and `alibi verify` counts it. The ledger never claims more than it knows.
- A Tirion run that was cut off is resumed in the same Tirion session, not started over. A worker
  left behind by the dead crew is stopped first, so two agents never edit the same worktree.
- A lock the dead crew left on Omega's files is cleared by the crew that takes over. Without that,
  a kill at the wrong instant made every Tirion run fail for the next half minute; a test that
  cuts the power three times in a row found it.

Try it:

```bash
npm run demo -- --plug        # a full simulated shift; the plug is pulled twice
```

On a real shift, from a second terminal:

```bash
npx alibi plug                # kill -9 the crew; the supervisor brings it back
npx alibi plug --all          # take the supervisor down too; `alibi start` carries on
npx alibi status
```

The test suite pulls the plug at fourteen chosen moments (in planning, in every step of a job,
right after each side effect, and during the report) and checks the outside world each time: one
pull request per job, one merge per pull request, Tirion started once per job. It also kills a
crew from outside while Tirion is mid-job, and cuts the power three times in one shift.

### 3. The report says only what the ledger backs

`report.html`, `report.md`, `comic.svg` and `voice.txt` are pure functions of the ledger. Run
`alibi report` again and you get the same bytes. The Scribe, a model, writes the opening paragraph,
and it is used only if every number in it appears on the fact sheet computed from the ledger;
otherwise a standard paragraph is used and the report says so.

```bash
npx alibi verify
```

```
Shift sim-2026-12-18-0625: 1101 receipts
  PASS  receipt chain: 1101 receipts, each one hashed over the one before; head 2c9d5e2a2f57
  PASS  no side effect twice: 106 side effect(s), each done once; 3 repeat(s) refused, 1 found already in place after a restart
  PASS  every merge is backed: 19 merge(s), each with green tests, a SonarQube gate OK for that exact commit with no new issues, the Inspector's verdict and the law's ruling
  PASS  committed is what was tested: 20 commit(s), each with the same fingerprint as the change the tests ran on
  PASS  one ending per job: 25 job(s) planned, 25 closed, none closed twice
  The ledger ends with the morning report's receipt, so nothing was cut from the end. Seal: 2c9d5e2a2f57a4bd
VERIFIED: the ledger backs the report.
```

*(`alibi verify` on a **simulated** shift with the plug pulled twice, run on the design prototype.
Not a real run. The seal on the second-to-last line is the hash the morning report prints;
`alibi verify --seal <hash>` fails on a ledger that no longer contains it.)*

## The morning report

One page, generated at the end of the shift (and refreshed while it runs):

- **What went wrong comes first.** Parked jobs with the reason, crashes and where the crew picked
  up, model outages, attempts that had to be repeated, and every time a rule overruled an agent.
- **On your desk**: the cases that need a person, each with its evidence and receipts.
- **Closed clean**: one line each, with links to the pull request and the SonarQube analysis.
- **Left for a person**: findings the law would not let the crew touch, and why.
- **Can you trust this report?** The five audit checks, and the command to run them yourself,
  with the report's seal in it.

The same facts also come as a Markdown digest, a four-panel noir comic strip, a spoken briefing
(`voice.txt`, and `voice.m4a` on macOS), and a short message to Slack or Discord if you set a
webhook.

![The dashboard of a simulated shift](docs/img/dashboard-sim.png)

*The top of the dashboard for the same **simulated** shift, rendered by the design prototype. The
red banner is part of the page: a simulation says so on everything it writes.*

## Quick start

Requirements: Node.js 22.18 or newer, git, the GitHub CLI (`gh auth login`), Tirion with a model
connected, and a SonarQube Cloud project for the repository the crew will work on.

```bash
npm ci
npm run demo                  # two minutes, no accounts needed: a simulated shift, end to end
```

For a real shift:

```bash
cp alibi.config.example.json alibi.config.json    # point it at your repository and SonarQube project
cp .env.example .env                              # SONAR_TOKEN; never committed
npx alibi doctor --deep                           # git, an unattended push, gh, Tirion and its model, SonarQube
npx alibi start --hours 8                         # the crew works; Ctrl-C pauses; start again resumes
npx alibi status
npx alibi verify
```

`alibi start` keeps a Mac awake for the length of the shift (`caffeinate`). To run it every night,
see [docs/RUNBOOK.md](docs/RUNBOOK.md) for cron and launchd entries.

Work a half-hour shift before you trust it with a night (`npx alibi start --hours 0.5`), and read
the report. The test suite runs the crew against stand-ins for GitHub, SonarQube and Tirion; your
repository, your SonarQube project and your Tirion set-up meet for the first time on that shift.

## How the three tools are used

**Omega (the crew runs on it)**

- `@future-agi/omega-sdk` `createOmega` hosts five agents and the step tools.
- `@future-agi/omega-core` `defineWorkflow` describes the four workflows; `createWorkflowCheckpointer`
  with `FileWorkflowRunStore` makes each one resumable after a kill; a `FileTraceSink` records
  Omega's own trace next to the ledger (`omega-trace.json`).
- Tirion is started through Omega's `SubagentSupervisor` as a command-line subagent in a
  `LocalSandbox` that does not inherit the crew's environment, with its sessions in a
  `FileSubagentSessionStore`.
- The agents think through an Omega `ModelProvider`. By default that provider asks Tirion in its
  read-only ask mode, so one model connection serves the whole crew; set `model.spec` to any Omega
  model spec to use another.
- `@future-agi/omega-memory` `FileMemoryStore` carries lessons from one night to the next: a
  finding the crew parked, failed on or refused is left alone for a few nights, so the same
  hopeless job is not attempted every night.

**Tirion (every code change, and the build)**

- Every change the crew makes to the target is written by Tirion, run headless:
  `tirion --prompt - --mode build --format result-json --session-id … --resume-existing`.
- The brief is specific: one finding, one file, the rule (with its description when SonarQube
  returns one), the lines around the finding, the limits the law will hold the change to, and on a
  retry the exact reason the last attempt was refused.
- Alibi's own source is Tirion's work too. See *How this was built*.

**SonarQube (where the work comes from, and the only way in)**

- Open issues from SonarQube's Web API are the main source of work.
- The pull-request quality gate decides every merge, read for the exact head commit.
- This repository's own `main` is analysed on every push (see `.github/workflows/ci.yml`).
- The same rules run before SonarQube Cloud sees a line: `npm run lint` uses SonarSource's own
  ESLint plugin, and the build driver refuses a ticket while any of its files has a finding.

## How this was built

The hackathon asks for the project to be built with Tirion and for other tools to be listed. Here
is exactly who wrote what. The first row comes true one ticket at a time, and
[build/STATUS.md](build/STATUS.md) says how far it is:

| Part | Written by |
| --- | --- |
| `src/`, `bin/`: the product | **Tirion**, one ticket at a time, driven by `build/tirion-build.mjs`. Each ticket is its own commit, which names the Tirion version; Tirion's own result file for every attempt is kept in `build/log/` (as Tirion wrote it, except that the checkout's and the home directory's paths are shortened to `.` and `~`); [build/STATUS.md](build/STATUS.md) is the tally. |
| `spec/`: the specification, tickets and interface contract | Claude Code |
| `spec/assets/`: the dashboard's style sheet and the comic's artwork | Claude Code. Tirion's code embeds these two design assets as they are. |
| `test/`, `sim/`: the acceptance tests and the simulated world they run against | Claude Code |
| `build/tirion-build.mjs`, CI, docs | Claude Code |

The method is the product's own: acceptance tests and a written contract came first and act as the
law, and Tirion proposes the code. A ticket is accepted only when its files type-check, SonarSource's
lint rules find nothing in them, and its tests pass. Anything Tirion changes outside `src/` and
`bin/` is put back before it is judged, so it cannot pass by editing the tests.

A prototype was written with Claude Code to find out what the specification should say, and the
interface contract in `spec/contract/` was generated from it. The prototype's source is not in this
repository. Two things were carried over from it on purpose and are listed above: the style sheet
and the artwork in `spec/assets/`.

The tickets are precise on purpose, down to the wording of messages, because the acceptance tests
check that wording and people read it at 7 a.m. They are all in [`spec/tickets/`](spec/tickets/),
so anyone can see how much of the design was fixed before Tirion wrote a line.

## Honesty rules

- **A simulation is never a run log.** `npm run demo` and the tests use stand-ins for Tirion, GitHub
  and SonarQube. Everything they write is stamped `SIMULATION`, their run folders are named `sim-…`,
  and `.gitignore` keeps them out of `runs/`.
- **Real shifts are published whole**: `runs/<shift>/` holds the ledger, the shift log with local
  timestamps, Omega's trace and the reports. If `runs/` is empty, no real shift has been published
  yet.
- **Failures stay in.** A shift that parked half its jobs, crashed twice or lost its model says so at
  the top of its report.

## Safety

- **Prompt injection.** Issue text, finding messages and model answers are data. Agents have no
  tools. Labels are filtered against an allow-list, links and mentions are stripped from model
  text, and the test suite includes an issue that tells the crew to label it `approved-to-merge`:
  the label is dropped and the morning report says an agent was overruled.
- **Secrets.** Tokens are read from environment variables named in the config and are never written
  to the config, the ledger or the logs. Tirion's process sees only an allow-list of environment
  variables, not the crew's tokens.
- **Blast radius.** Protected paths, a cap on files and lines per change, a cap on jobs per shift.
  The crew pushes only to its own `alibi/…` branches and refuses any other branch name; the default
  branch changes only through a pull request that passed the gate. `pr-only` mode is there for
  teams that want a person to press merge.
- **A record fit to publish.** What the crew keeps of a program's output names files from the
  worktree (`./test/feed.test.js`), writes your home directory as `~` and leaves out a password
  inside a URL. The files Tirion writes itself stay in `.alibi/`, outside the published record.
  See [what the record keeps to itself](docs/ARCHITECTURE.md#what-the-record-keeps-to-itself).
- **No questions at night.** Git runs with terminal prompts off, so a missing credential is a
  recorded failure and not a prompt that waits until morning. `alibi doctor` makes a dry-run push
  beforehand to show that git can push without asking.
- **Git hooks.** The crew commits with `--no-verify`: a hook that asks a question would hang the
  night, and nobody is there to answer. The checks that count are the target's own test command and
  the SonarQube gate. If your hooks do something those do not, put it in the test command.
- **Telemetry.** The Omega library can send anonymous usage telemetry. `alibi` switches it off
  unless you set `OMEGA_TELEMETRY=1` yourself.

## Commands

| Command | What it does |
| --- | --- |
| `alibi start [--hours N] [--new] [--quiet]` | Work a shift, or carry on with the unfinished one. |
| `alibi status [shift]` | Where the shift stands. |
| `alibi plug [--all]` | Pull the plug: `kill -9` the crew (and the supervisor). |
| `alibi stop` | Ask the crew to stop cleanly. `start` resumes. |
| `alibi verify [shift] [--seal HASH]` | Re-check every receipt, and with `--seal` that this is the ledger a report was written from. Exit code 1 if anything does not hold. |
| `alibi report [shift]` | Write the morning report again from the ledger. |
| `alibi doctor [--deep]` | Check that everything a shift needs is in place. |
| `alibi demo [--plug]` | A complete simulated shift. |

More: [architecture](docs/ARCHITECTURE.md) · [runbook](docs/RUNBOOK.md) ·
[configuration](docs/CONFIGURATION.md) · [how it maps to the judging criteria](docs/JUDGING.md)

## License

Apache-2.0. See [LICENSE](LICENSE).
