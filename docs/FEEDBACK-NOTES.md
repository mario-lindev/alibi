# Notes for the feedback form

Things noticed while specifying and prototyping against Omega 1.5.0 and Tirion 0.5.0. They are a
starting point for the feedback form: add what you see during the Tirion build and the real shift.

## Omega

What worked well

- `defineWorkflow` with a checkpointer is the right primitive for unattended work. A step that
  finished is not run again after a kill, and resuming needs nothing but the thread id.
- `SubagentSupervisor` with `createShellSubagentProfile` made a command-line coding agent a
  first-class, sandboxed worker with a timeout in a few lines.
- `createProviderFromModel` plus the plain `ModelProvider` interface made it easy to wrap a provider
  (to make it fail soft) and to write a custom one (thinking through Tirion's ask mode).
- Typed events (`workflow.step.started`, `.finished`, `.checkpointed`) were enough to mirror
  progress into our own ledger.

What cost time

- Tool steps in a workflow need explicit `arguments`, and a template that is the whole string
  (`"{{nodes.x.content.field}}"`) resolves to the raw value while a template inside a longer string
  is interpolated as text. Both are easy to get wrong and fail late.
- The file stores encrypt at rest by default and create a key under `~/.omega/` on first use. Good
  default, but surprising: a library writing to the home directory. We set `OMEGA_STORE_KEY` from a
  project-local key file instead.
- Usage telemetry is on by default in the library and is switched off by environment variable. A
  library used inside other people's tools would be easier to adopt with it off by default.
- `FileTraceSink` keeps the events in memory and writes one large JSON array; a two-minute simulated
  shift with about fifty model calls produced a 1.2 MB file. An append-only JSON Lines sink would
  suit long runs better.
- `defineWorkflow` returns `OmegaWorkflow`, `createOmega` has no `name` option, and
  `FileMemoryStore` lives in `omega-memory`, not `omega-core`: small things, each found from a type
  error rather than from the docs.
- Omega's own scheduling did not fit "start every night at ten on this machine", so the nightly
  start is cron or launchd.

A bug worth reporting

- `FileSubagentSessionStore` can be left locked by a `kill -9`. It takes its lock with `mkdir
  <file>.lock` and then writes `owner.json` inside. A process killed between those two steps leaves
  a lock with no owner record; the store treats it as held until it is 30 seconds old, and callers
  time out after 5 seconds with `Timed out acquiring subagent session store lock`. For half a
  minute after such a kill every subagent run fails. A test that cuts the power three times in
  quick succession hit it about once in six runs. `file-store-lock.js` in the same package already
  has the fix (the lock is built under a staging name, owner included, and renamed into place);
  the session store has its own older copy. Alibi works around it by clearing leftover lock
  directories when a crew takes over a shift.

## Tirion

No model was connected to Tirion while the specification was written, so everything below is about
the command-line interface, checked against the real 0.5.0 binary. Add what the build and the shift
show you.

What looks right for unattended use

- The headless interface has everything a caller needs: `--prompt -` on stdin, `--format result-json`
  with `--result-file`, `--output-last-message`, and a `--timeout`. The result object has an explicit
  `exit_classification`, so the caller does not have to guess from the exit code.
- A caller-chosen `--session-id` with `--resume-existing` is exactly what crash recovery needs: the
  restarted crew runs the same command and the conversation continues.
- `--mode ask` with `--ephemeral` gives a read-only way to ask the same model a question, so one
  model connection can serve a whole crew of agents.
- `--prompt-permission-mode allow-and-record` allows an unattended run and keeps a record.
- An unattended run refuses network requests unless it is told which hosts to expect
  (`--allow-network=registry.npmjs.org`). That is the right default for a night crew. It also means
  a dependency update needs the registry allowed explicitly, which is easy to miss until the first
  real shift.

What to watch during the real build and shift

- How long a ticket-sized task takes, and how often a second attempt is needed.
- Whether a resumed session really continues mid-task after a `kill -9`.
- How Tirion's changes score on the SonarQube gate at the first attempt.
