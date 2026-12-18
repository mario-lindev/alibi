# T02 · Configuration

## Goal

Configuration: `alibi.config.json` merged over built-in defaults, with problems reported in words a
person can act on. Secrets never live in the file. The config only names the environment variables
that hold them (`sonar.tokenEnv`, the webhook variables, the list in `tirion.passEnv`), and other
modules read those at run time.

## Files

- `src/config.ts` (signatures and doc comments: `spec/contract/src/config.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/util/fsx.ts` | T01 | `readJson` |

## Behaviour

Every interface, field and doc comment is in `spec/contract/src/config.d.ts`. The contract cannot
show the values of `DEFAULTS`; they are:

```json
{
  "target": { "repo": "", "path": ".", "defaultBranch": "main", "testCommand": ["npm", "test"], "installCommand": [] },
  "sonar": { "hostUrl": "https://sonarcloud.io", "projectKey": "", "organization": "", "tokenEnv": "SONAR_TOKEN", "gateTimeoutSec": 900, "pollSec": 20 },
  "tirion": {
    "bin": "tirion",
    "timeoutSec": 1200,
    "access": "auto",
    "passEnv": ["HOME", "PATH", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TERM", "TMPDIR", "TIRION_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"],
    "extraArgs": []
  },
  "githubBin": "gh",
  "gitBin": "git",
  "model": { "spec": "tirion", "timeoutSec": 300 },
  "law": {
    "maxJobsPerShift": 40,
    "maxAttempts": 2,
    "maxChangedFiles": 4,
    "maxChangedLines": 120,
    "protectedPaths": [".github/", "LICENSE", ".env"],
    "allowRules": [],
    "denyRules": [],
    "allowSeverities": ["INFO", "MINOR", "MAJOR"],
    "allowTypes": ["CODE_SMELL", "BUG"],
    "maxEffortMin": 30,
    "uncountedFiles": ["package-lock.json", "pnpm-lock.yaml", "yarn.lock"],
    "allowLabels": ["bug", "enhancement", "documentation", "question"],
    "cooldownNights": 7,
    "merge": "auto"
  },
  "shift": { "hours": 8, "patrolMinutes": 20, "heartbeatMinutes": 10, "pauseBetweenJobsSec": 20, "runsDir": "runs", "stateDir": ".alibi", "maxRestarts": 20, "stopWhenIdle": false, "keepAwake": true },
  "chores": { "sonar-debt": true, "deps": false, "flaky": false, "triage": false },
  "choreCommands": { "depsOutdated": ["npm", "outdated", "--json"], "flakyTest": [], "flakyRuns": 5, "sonarIssueLimit": 100, "triageIssueLimit": 20 },
  "report": { "slackWebhookEnv": "ALIBI_SLACK_WEBHOOK", "discordWebhookEnv": "ALIBI_DISCORD_WEBHOOK", "voice": true },
  "mode": "live"
}
```

### `mergeConfig(base, override)`

- When both are plain objects (not arrays, not `null`): a new object with every key of `base`, and
  each key of `override` merged over it by the same rule, at any depth.
- Otherwise `override` replaces `base`, unless `override` is `undefined`, which keeps `base`.
  So arrays and scalars replace as a whole, and a key the defaults do not know is kept.
- Neither argument is changed.

### `configProblems(config)`

Returns these sentences, in this order, one for each condition that holds:

| Condition | Sentence |
| --- | --- |
| `target.repo` is not `owner/name` (letters, digits, `_`, `.`, `-` on both sides of one `/`) | `target.repo must be owner/name of the GitHub repository to work on` |
| `target.testCommand` is empty | `target.testCommand must name the command that runs the target's tests` |
| the `sonar-debt` chore is on and `sonar.projectKey` is empty | `sonar.projectKey is required while the sonar-debt chore is on` |
| `law.maxAttempts` is below 1 | `law.maxAttempts must be at least 1` |
| `shift.hours` is 0 or less | `shift.hours must be greater than 0` |
| `model.spec` is empty | `model.spec must name what the agents think with, for example tirion or ollama:qwen3:8b` |

### `loadConfig(cwd, file = "alibi.config.json", overrides = {})`

1. `file` is used as it is when absolute, else resolved against `cwd`.
2. The result is `DEFAULTS`, with the file's content merged over it, with `overrides` merged over
   that. A file that is missing or is not JSON counts as `{}`.
3. `target.path`, `shift.runsDir` and `shift.stateDir` are made absolute against `cwd`.

## Not obvious

- `loadConfig` does not validate. `configProblems` is called by the command line and the doctor,
  which decide what to do about a problem.
- The regular expression for `target.repo` must stay linear: one character class on each side of
  the slash, anchored at both ends.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/config.test.ts`

- **mergeConfig**
  - an override replaces the values it names and leaves everything else alone
  - nested sections are merged key by key, however deep
  - an array in the override replaces the base array instead of adding to it
  - a key the base does not have is added
  - an override that is undefined, or sets a key to undefined, keeps the base value
  - an empty override gives a config equal to the base
  - an override of 0, false or an empty text still replaces the base value
  - merging changes neither the base nor the override
  - a __proto__ key in an override cannot reach into other objects
- **the defaults**
  - out of the box only the SonarQube debt chore is switched on
  - a config is live unless it says it is a simulation
  - the defaults alone are not ready for a shift: the repository and the SonarQube project are missing
- **configProblems**
  - a config that names the repository and the SonarQube project is ready for a shift
  - target.repo must be an owner and a name with one slash between them
  - an empty test command is a problem
  - the SonarQube project key is required only while the sonar-debt chore is on
  - the law must allow at least one attempt
  - a shift must last longer than zero hours
  - an empty model spec is a problem
  - every problem is reported at once
- **loadConfig**
  - without a config file the defaults apply, with their paths resolved against the working directory
  - values in alibi.config.json are merged over the defaults, section by section
  - relative paths in the file are resolved against the working directory and absolute ones are kept
  - another config file can be named, relative to the working directory or by absolute path
  - overrides win over the file, and the file wins over the defaults
  - a relative path given as an override is resolved like one from the file
  - a config file that cannot be parsed never yields a config that looks ready for a shift
  - loading configs leaves the defaults as they were

## Acceptance

```
node build/tirion-build.mjs check 02
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
