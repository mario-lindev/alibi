# T17 · The world and the workflow steps

## Goal

A crew process talks to the outside through exactly one object, the **World**: the shift's ledger,
the repeat-safe side-effect protocol, and one adapter each for git, GitHub, SonarQube and Tirion.
`world.ts` builds it once per process from the config and the shift's run directory. `steps.ts` is
the small vocabulary the four workflows (T18) share: how a deterministic step is declared as an
Omega tool, how a receipt about a job is written, and where a job's git worktree lives. Both files
are short, but every later ticket leans on the exact paths and hooks set up here; the crash drill
in particular only works if the hook between a side effect and its receipt is wired as described.

## Files

- `src/shift/world.ts` — the `World` interface, `requireBinary`, and `openWorld`, which builds a World from the config.
- `src/shift/steps.ts` — `step` (a deterministic workflow step as an Omega tool), the three schema constants, `jobNote`, `worktreeOf`.

## Depends on

Already built; use these as they are (signatures are in `spec/contract/src/…`):

| Module | What these files use |
| --- | --- |
| `src/config.ts` | type `AlibiConfig` (fields read here: `tirion`, `gitBin`, `githubBin`, `target.path`, `target.repo`, `sonar`, `sonar.tokenEnv`, `shift.stateDir`) |
| `src/types.ts` | types `Clock`, `Job`, `Receipt` |
| `src/util/clock.ts` | `systemClock` |
| `src/util/exec.ts` | `resolveBinary(name)` → absolute path or `undefined` |
| `src/util/fsx.ts` | `ensureDir(dir)` |
| `src/ledger/ledger.ts` | `new Ledger(dir, shift, clock)`, `ledger.note(actor, kind, msg, data?, job?)` |
| `src/ledger/effects.ts` | `new Effects(ledger, afterPerform)`; `afterPerform(key)` is called after an effect was performed and before its `effect.done` receipt is written |
| `src/world/git.ts` | `new Git(bin, repoPath)` |
| `src/world/github.ts` | `new GitHub(bin, repo)` |
| `src/world/sonar.ts` | `new Sonar(config, token)` |
| `src/world/tirion.ts` | `new Tirion(config, bin, supervisor)`, `workerEnv(config)` |
| `src/shift/chaos.ts` | `new Chaos(point, markerFile)`, `chaos.reach(point)` |
| `src/shift/layout.ts` | `workDirFor(config, runDir)` (= `<shift.stateDir>/shifts/<basename(runDir)>`) |
| `src/shift/lessons.ts` | `new Lessons(path)` |
| `@future-agi/omega-core` | `SubagentSupervisor`, `FileSubagentSessionStore`; types `JsonObject`, `JsonValue`, `ToolDefinition` |
| `@future-agi/omega-sdk` | `tool` |

See `spec/OMEGA-NOTES.md` ("Tools as workflow steps", "Subagents", "File stores") for the Omega facts.

## Behaviour

### `src/shift/world.ts`

#### `interface World` (every field `readonly`)

| Field | Type | What it is |
| --- | --- | --- |
| `config` | `AlibiConfig` | the config the crew was started with |
| `runDir` | `string` | the shift's **record**: ledger, log, reports, Tirion's own result files. Safe to publish. |
| `workDir` | `string` | the shift's **working state**: checkpoints, session stores, worktrees, locks. Never published. |
| `shift` | `string` | the shift id: the last path segment of `runDir` |
| `ledger` | `Ledger` | the shift's ledger |
| `effects` | `Effects` | the side-effect protocol on that ledger, with the crash-drill hook |
| `git` | `Git` | |
| `github` | `GitHub` | |
| `sonar` | `Sonar` | |
| `tirion` | `Tirion` | Tirion as a worker |
| `tirionBin` | `string` | the resolved absolute path of the Tirion program |
| `supervisor` | `SubagentSupervisor` | Omega's supervisor for Tirion sessions (the caller sweeps stale sessions and disposes it; see T19) |
| `clock` | `Clock` | the clock every step uses for "now" and for sleeping |
| `chaos` | `Chaos` | the crash drill |
| `env` | `Record<string, string>` | the reduced environment handed to anything that runs the target's code (install command, tests, scouts) |
| `lessons` | `Lessons` | what the crew remembers across nights |

Give each field of the interface a doc comment where the table says something non-obvious
(`runDir`, `workDir`, `env`).

#### `requireBinary(name: string, what: string): string`

Resolves a program to an absolute path with `resolveBinary(name)`. When it is not found, throws

```
Error("<what> (<name>) was not found. Install it or point the config at it.")
```

for example `Tirion (tirion) was not found. Install it or point the config at it.`

#### `openWorld(config: AlibiConfig, runDir: string, clock: Clock = systemClock): World`

Synchronous. Does these things in this order:

1. `ensureDir(runDir)`.
2. `workDir = workDirFor(config, runDir)`; `ensureDir(workDir)`.
3. `shift = basename(runDir)`.
4. `ledger = new Ledger(runDir, shift, clock)`.
5. `chaos = new Chaos(process.env.ALIBI_CHAOS, join(workDir, "chaos.fired"))`.
6. `effects = new Effects(ledger, (key) => chaos.reach("effect:" + key))`.
7. `tirionBin = requireBinary(config.tirion.bin, "Tirion")`.
8. `supervisor = new SubagentSupervisor({ store: new FileSubagentSessionStore(join(workDir, "tirion-sessions.json")) })`.
9. `ensureDir(join(workDir, "tirion"))` (Tirion's result files for each attempt are written there; T18 names them). They are files Tirion writes itself, so they stay with the working state and are not part of the record a team publishes.
10. Returns the World. The remaining fields are built while the object is put together, in this
    order:
    - `git: new Git(requireBinary(config.gitBin, "git"), config.target.path)`
    - `github: new GitHub(requireBinary(config.githubBin, "the GitHub command line"), config.target.repo)`
    - `sonar: new Sonar(config.sonar, process.env[config.sonar.tokenEnv])` (the token may be `undefined`)
    - `tirion: new Tirion(config.tirion, tirionBin, supervisor)`
    - `env: workerEnv(config.tirion)`
    - `lessons: new Lessons(join(config.shift.stateDir, "lessons.json"))`

Files and directories this creates or names:

| Path | Purpose |
| --- | --- |
| `<runDir>/` | created |
| `<workDir>/tirion/` | created |
| `<runDir>/ledger.jsonl`, `<runDir>/shift.log` | owned by `Ledger`; **not** created until the first receipt is written |
| `<workDir>/` = `<stateDir>/shifts/<shift>/` | created |
| `<workDir>/chaos.fired` | the crash drill's marker (written by `Chaos` when it fires) |
| `<workDir>/tirion-sessions.json` | Omega's session store for Tirion runs |
| `<stateDir>/lessons.json` | shared by all shifts, not per shift |

`openWorld` writes no receipt and throws only what `requireBinary` (or the file system) throws.

### `src/shift/steps.ts`

#### Schema constants

```ts
export const ANY: JsonObject = {};                    // accepts anything
export const TEXT: JsonObject = { type: "string" };
export const OBJECT: JsonObject = { type: "object" };
```

#### `step<I>(name, description, properties, run): ToolDefinition`

```ts
step<I>(name: string, description: string, properties: Record<string, JsonObject>, run: (input: I) => Promise<unknown>): ToolDefinition
```

Declares a deterministic workflow step as an Omega tool. It returns the result of
`tool({ … })` (from `@future-agi/omega-sdk`) with:

- `name`, `description` as given;
- `inputSchema: { type: "object", properties, required: Object.keys(properties) }` (every listed property is required);
- `annotations: { idempotent: true }`;
- `execute`: an async function that receives the arguments object, calls `run` with it (typed as
  `I`), awaits the result and returns it **round-tripped through JSON**:
  `JSON.parse(JSON.stringify(result))`.

Doc comment to keep: every step is safe to run again after a crash (its side effects go through
`Effects`), which is what `idempotent` tells Omega.

#### `jobNote(world, job, actor, kind, msg, data = {}): Receipt`

```ts
jobNote(world: World, job: Job, actor: string, kind: string, msg: string, data: Record<string, unknown> = {}): Receipt
```

Writes a receipt about `job`, stamped with the attempt it belongs to:
`world.ledger.note(actor, kind, msg, { attempt: job.attempt, ...data }, job.id)`. So the receipt's
`job` is the job id and its `data` is `{ msg, attempt, …data }`.

#### `worktreeOf(world: World, job: Job): string`

`join(world.workDir, "worktrees", job.id)` — the job's own git worktree. (The scouts' shared
worktree is its sibling `worktrees/_scout`; T18.)

## Not obvious

- **The crash-drill hook is the second argument of `Effects`.** `Effects` calls it with the effect
  key after the effect happened and before `effect.done` is written. It must announce the point
  `effect:<key>` to `chaos.reach`. `Chaos` matches by prefix, so `ALIBI_CHAOS=effect:pr:open` fires
  on `effect:pr:open:alibi/…` and `ALIBI_CHAOS=effect:tirion` on `effect:tirion:<job>:a1`. Five of
  the pull-the-plug tests in T20 (`effect:tirion`, `effect:commit`, `effect:push`,
  `effect:pr:open`, `effect:pr:merge`) fail if this hook is missing or the prefix differs.
- **The marker is `<workDir>/chaos.fired`, exactly.** The tests read that file to prove the drill
  fired where they asked.
- **Order of the program look-ups decides which message a person sees.** Tirion is resolved in
  step 7, before the session store exists; git and the GitHub command line are resolved after,
  in that order. With several programs missing the message names Tirion first.
- **A world that cannot be built must leave no ledger.** Constructing a `Ledger` reads the file but
  writes nothing, and `openWorld` writes no receipt. A failed start therefore leaves (at most)
  empty directories, and commands that list shifts (which look for `ledger.jsonl`) do not see a
  shift that never opened.
- **`shift` is the directory name, not a time.** The simulation's run directories are called
  `sim-<date>-<hhmm>`; the id in every receipt must be that name.
- **`env` is `workerEnv(config.tirion)`, not `process.env`.** Tokens the crew holds (GitHub,
  SonarQube, webhooks) must not reach the target's tests or its install script.
- **The SonarQube token is read once, here, from the variable the config names**, and handed to
  the adapter. It is never put in the World as a field of its own, logged, or written anywhere.
- **`lessons.json` lives in `shift.stateDir`, not in the shift's working directory.** It has to
  survive from one night to the next.
- **`openWorld` does not set up Omega's store key.** The caller (T19) calls `ensureStoreKey`
  before `openWorld`; do not move that call here and do not open any other store here.
- **One World per process, one writer per ledger.** `Ledger` keeps the receipts in memory after
  reading the file once. Nothing in this ticket guards against a second writer; T19's lock does.
- **`step` round-trips the result through JSON on purpose.** Omega wants plain JSON; the round
  trip drops `undefined` fields and turns anything exotic into plain data. A step whose `run`
  resolves to `undefined` would throw in `JSON.parse`, so every step returns an object.
- **`required` lists every property.** Workflow steps always pass all their arguments explicitly
  (Omega passes nothing implicitly), so a missing argument is a bug worth failing on.
- **`jobNote` puts `attempt` in `data`, before the caller's fields.** The evidence gatherer, the
  shift fold and the audit all match a job's receipts on `data.attempt`. A job receipt written
  with `ledger.note` directly would be invisible to them. A caller that passes its own `attempt`
  in `data` overrides the stamp; no caller should.
- **Typing without `any`.** `tool(…)` is generic over Omega's own types; the prototype cast the
  arguments (`input as unknown as I`), the parsed result (`as JsonValue`) and the returned tool
  (`as ToolDefinition`). Unused parameters are compile errors in this project, so do not declare
  parameters a helper does not read.

## Acceptance

`node build/tirion-build.mjs check 17`

This ticket has no test file of its own: the check passes when both files exist and type-check
together with everything they import. Their behaviour is exercised by the end-to-end tests of
T19 (`test/e2e/shift.test.ts`) and T20 (`test/e2e/cli.test.ts`, `test/e2e/plug.test.ts`); a
mistake here shows up there, so follow the paths and the order above to the letter.
