# Configuration

`alibi.config.json` in the working directory, merged over the defaults below. `-c FILE` names
another file. Secrets never go in this file: it names the environment variables that hold them.

## `target`: the repository the crew works on

| Key | Default | Meaning |
| --- | --- | --- |
| `repo` | (required) | `owner/name` on GitHub. |
| `path` | `.` | Local clone of the target. Relative paths are resolved from the working directory. |
| `defaultBranch` | `main` | The branch pull requests are opened against. |
| `testCommand` | `["npm", "test"]` | Run in the job's worktree; must exit 0 for a change to go further. Given as a list: no shell is involved. The ledger keeps it as you wrote it, so leave full paths out if you will publish the run. |
| `installCommand` | `[]` | Run once in each new worktree before anything else, for example `["npm", "ci"]`. Also run at every patrol in the scouts' own checkout when the `deps` or `flaky` chore is on: `npm outdated` cannot tell which version is in use without the packages installed, and tests cannot run. |

## `sonar`

| Key | Default | Meaning |
| --- | --- | --- |
| `hostUrl` | `https://sonarcloud.io` | SonarQube Cloud or your own server. |
| `organization`, `projectKey` | (required for `sonar-debt`) | The project of the **target** repository. |
| `tokenEnv` | `SONAR_TOKEN` | Name of the environment variable that holds the token. |
| `gateTimeoutSec` | `900` | How long to wait for the pull request's analysis before parking the job. |
| `pollSec` | `20` | How often to ask. |

## `tirion`

| Key | Default | Meaning |
| --- | --- | --- |
| `bin` | `tirion` | The Tirion program. |
| `timeoutSec` | `1200` | Per job attempt. |
| `access` | `auto` | Passed to `--access`. |
| `passEnv` | `HOME`, `PATH`, locale and XDG variables, `TIRION_HOME` | The only environment variables Tirion's process sees. Add the name of your provider's key variable here only if Tirion needs it from the environment. |
| `extraArgs` | `[]` | Extra arguments for every Tirion run. In an unattended run Tirion refuses network requests unless it is told otherwise, which is the right default. The `deps` chore needs the package registry to refresh a lockfile: allow that one host with `["--allow-network=registry.npmjs.org"]`. If `extraArgs` names a `--mode`, the crew leaves its own `--mode build` out. |

## `model`: what the agents think with

| Key | Default | Meaning |
| --- | --- | --- |
| `spec` | `tirion` | `tirion` asks Tirion in its read-only ask mode. Anything else is an Omega model spec such as `ollama:qwen3:8b` or `openai:gpt-4o-mini`; that provider's key variable must then be set. |
| `timeoutSec` | `300` | Per question. A timeout counts as no answer, and the deterministic default is used. |

## `law`: what the crew may do

| Key | Default | Meaning |
| --- | --- | --- |
| `merge` | `auto` | `auto` merges when every receipt is green. `pr-only` always leaves the pull request for a person. |
| `maxJobsPerShift` | `40` | |
| `maxAttempts` | `2` | Attempts per job, the first included. |
| `maxChangedFiles`, `maxChangedLines` | `4`, `120` | A larger change is refused before the tests run. |
| `uncountedFiles` | lockfiles | Files whose line counts do not count against `maxChangedLines`. |
| `protectedPaths` | `.github/`, `LICENSE`, `.env` | A finding in, or a change touching, one of these is refused. |
| `allowRules`, `denyRules` | `[]`, `[]` | SonarQube rule keys. An empty allow-list admits every rule that is not denied. |
| `allowSeverities` | `INFO`, `MINOR`, `MAJOR` | |
| `allowTypes` | `CODE_SMELL`, `BUG` | Vulnerabilities and security hotspots always need a person. |
| `maxEffortMin` | `30` | SonarQube's own effort estimate; larger findings are left for a person. |
| `allowLabels` | `bug`, `enhancement`, `documentation`, `question` | The only labels the triage chore can apply. |
| `cooldownNights` | `7` | How long to leave a finding alone after the crew parked it or failed on it. |

## `shift`

| Key | Default | Meaning |
| --- | --- | --- |
| `hours` | `8` | Also `--hours` on the command line. Fixed when the shift opens. |
| `patrolMinutes` | `20` | How often to look for new work once the queue is empty. |
| `heartbeatMinutes` | `10` | How often to write a still-alive receipt. |
| `pauseBetweenJobsSec` | `20` | Breathing room between jobs. |
| `maxRestarts` | `20` | How many times the supervisor restarts a dead crew. |
| `stopWhenIdle` | `false` | Close the shift as soon as a patrol finds nothing to do. |
| `keepAwake` | `true` | Hold an idle-sleep assertion on macOS while the shift runs. |
| `runsDir`, `stateDir` | `runs`, `.alibi` | Where the public record and the working state go. |

## `chores` and `choreCommands`

| Key | Default | Meaning |
| --- | --- | --- |
| `chores.sonar-debt` | `true` | |
| `chores.deps`, `chores.flaky`, `chores.triage` | `false` | |
| `choreCommands.depsOutdated` | `["npm", "outdated", "--json"]` | Must print what `npm outdated --json` prints. |
| `choreCommands.flakyTest`, `flakyRuns` | `[]`, `5` | The command the flaky chore repeats (empty means `target.testCommand`), and how often. |
| `choreCommands.sonarIssueLimit`, `triageIssueLimit` | `100`, `20` | How many to read per patrol. |

## `report`

| Key | Default | Meaning |
| --- | --- | --- |
| `slackWebhookEnv` | `ALIBI_SLACK_WEBHOOK` | Name of the variable holding an incoming-webhook URL (https only). Unset means no message. |
| `discordWebhookEnv` | `ALIBI_DISCORD_WEBHOOK` | The same for Discord. |
| `voice` | `true` | Record `voice.m4a` where the machine has a speech program (macOS `say`). `voice.txt` is always written. |

## Environment

| Variable | Meaning |
| --- | --- |
| `SONAR_TOKEN` | See `sonar.tokenEnv`. |
| `OMEGA_TELEMETRY` | `alibi` sets this to `0` unless you set it yourself. |
| `OMEGA_STORE_KEY` | Key for Omega's encrypted file stores. If unset, a project-local key is created in `.alibi/store.key`. |
| `ALIBI_CHAOS` | Crash drill; see [ARCHITECTURE.md](ARCHITECTURE.md). |
