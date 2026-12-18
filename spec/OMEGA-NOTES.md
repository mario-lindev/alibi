# Omega 1.5.0: what was checked

Facts about `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` 1.5.0
that Alibi depends on. Each was checked against the installed library, because several are not
obvious from the documentation. When in doubt, read the type declarations under
`node_modules/@future-agi/*/dist/` and the cookbook recipes 39 (crash-safe workflow), 41 (nightly
scheduled agent) and 52 (coding-agent CLI as a worker) in the Omega repository.

## Where things are exported

| From | Names |
| --- | --- |
| `@future-agi/omega-core` | `defineWorkflow`, `inputStep`, `outputStep`, `toolStep`, `agentStep`, `workflowEdge`, `createWorkflowCheckpointer`, `FileWorkflowRunStore`, `SubagentSupervisor`, `FileSubagentSessionStore`, `createShellSubagentProfile`, `LocalSandbox`, `createProviderFromModel`, `FileTraceSink`, `agent`; types `OmegaWorkflow`, `OmegaAgent`, `ToolDefinition`, `ModelProvider`, `ModelRequest`, `ModelResponse`, `Message`, `SubagentSessionRecord`, `JsonObject`, `JsonValue` |
| `@future-agi/omega-sdk` | `createOmega`, `tool` |
| `@future-agi/omega-memory` | `FileMemoryStore` (not in omega-core) |

## The application

`createOmega({ providers, agents, tools, trace, journal })` returns the app. There is **no `name`
option**. `journal: false` is what Alibi uses: its own ledger makes side effects repeat-safe.
`trace` takes a sink such as `new FileTraceSink(path)`.

`app.runWorkflow(workflow, input, { threadId, checkpointer, onEvent })` runs a workflow. The input
must be plain JSON (round-trip objects through `JSON.parse(JSON.stringify(…))`). The result has
`status` (`"succeeded"` on success) and `output`.

## Agents

`agent({ id, name, instructions, model, tools: [], temperature: 0 })`. `model` is the **id of a
provider** registered with the app. Alibi's agents have no tools.

A provider is an object `{ id, supports: ["text"], generate(request): Promise<{ content }> }`.
`request.messages` holds the conversation (`role`, and `content` as a string or an array of parts
with `text`); `request.agent.id` is the asking agent. `createProviderFromModel(spec,
{ providerDefaults: false })` builds one from a spec such as `ollama:qwen3:8b`.

A provider that throws, or returns empty content, fails the whole workflow run ("The model returned
no user-visible content"). Alibi therefore wraps its provider so that it always returns some text.

## Tools as workflow steps

`tool({ name, description, inputSchema, annotations: { idempotent: true }, execute })`.

- `idempotent` belongs under `annotations`, not at the top level.
- `execute` receives the arguments object and must return plain JSON.

## Workflows

`defineWorkflow({ id, name, description, steps, edges })` returns an **`OmegaWorkflow`**.

- Steps: `inputStep()` (node id `input`), `toolStep(nodeId, toolName, { arguments })`,
  `agentStep(nodeId, agent, { input })`, `outputStep("final")`.
- **A tool step needs explicit `arguments`.** Nothing is passed implicitly.
- Templates: a string that is exactly one template, such as `"{{input.job}}"` or
  `"{{nodes.scout.content.candidates}}"`, resolves to the **raw value** (object, array, boolean).
  A template inside a longer string is interpolated as text.
- A tool step's result is at `nodes.<id>.content`; an agent step's answer text is at
  `nodes.<id>.content` too.
- Edges: `workflowEdge(from, to)`; a conditional edge is
  `workflowEdge(from, to, { kind: "branch", condition: { path: "output.content.go", equals: true } })`
  paired with `workflowEdge(from, other, { kind: "fallback" })`.

## Checkpoints and resuming

`createWorkflowCheckpointer({ store: new FileWorkflowRunStore(path) })`. Running a workflow again
with the same `threadId` resumes it: steps that finished are not run again; the step that was in
flight is run again with its saved inputs.

`onEvent` receives events with `kind` and, for step events, `nodeId`:
`workflow.step.started`, `workflow.step.finished`, `workflow.checkpointed`. Alibi writes a
`step.started` receipt on the first and a `checkpoint.saved` receipt when a `workflow.checkpointed`
follows a `workflow.step.finished` (skipping the `input` and `final` nodes).

## Subagents (how Tirion is run)

```
const supervisor = new SubagentSupervisor({ store: new FileSubagentSessionStore(path) });
const profile = createShellSubagentProfile({ id, name, runtime: "code-agent", command, args, env, timeoutMs, description });
const sandbox = new LocalSandbox({ mode: "local", root: worktree, inheritEnv: false });
const started = await supervisor.start({ task: brief, profile, sandbox, parent: { agentId }, metadata });
const session = await supervisor.wait(started.id);   // session.status, session.result?.{ exitCode, stdout, stderr, durationMs, timedOut }, session.error
```

- The task text is delivered on the command's standard input.
- `inheritEnv: false` means the command sees only `profile.env`.
- The sandbox starts the command in its own process group. If the crew is killed, the command is
  **not** killed with it; that is why Alibi runs Tirion through `src/world/worker-shim.ts`.
- `supervisor.sweepStaleSessions(reason)` marks sessions left by a dead process; call it at start.
  `supervisor.dispose()` at the end.
- **A killed process can leave the session store locked.** `FileSubagentSessionStore` takes its lock
  by making the directory `<file>.lock` and then writing `owner.json` into it. A process killed
  between the two leaves a lock with no owner, which the store treats as held until it is 30 seconds
  old, while a caller gives up after 5: `Timed out acquiring subagent session store lock`. Found by
  cutting the power three times in a row in a test. The workflow run store and the trace sink use a
  newer lock (built under a staging name with its owner inside, then renamed) and do not have this
  gap. Alibi removes leftover `<file>.lock` directories when a crew takes over a shift (T19).

## File stores

File stores (`FileWorkflowRunStore`, `FileSubagentSessionStore`) are encrypted at rest. The key is
read at use time from `OMEGA_STORE_KEY` (32 bytes as base64, or 64 hex characters); without it the
library creates one under `$OMEGA_HOME` or `~/.omega/store.key`. Alibi sets `OMEGA_STORE_KEY` from
a key file in its own state directory before any store is opened, so nothing is written to the home
directory.

## Telemetry

The library sends anonymous usage telemetry unless one of `OMEGA_TELEMETRY=0`, `DO_NOT_TRACK=1` or
`CI=true` is set (it is also off under the Node test runner). `bin/alibi.mjs` sets
`OMEGA_TELEMETRY=0` unless the variable is already set.

## Scheduling

Omega's scheduling is not used: a nightly start is cron or launchd calling `alibi start`.
