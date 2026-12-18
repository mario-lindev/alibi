# Receipts

Every kind of receipt the crew writes. All but the last entry were generated from the ledgers of simulated
shifts that between them exercise every path (a busy night, an unreachable model, `pr-only` mode,
an unreachable SonarQube, a crash, a reconciled side effect, a polite stop). The reports and the
audit read these fields, so the names and shapes are binding.

Every receipt has `seq`, `ts`, `shift`, `kind`, `actor`, `data`, `prev`, `hash`, and `job` when it
is about one job. `data.msg` is the human-readable line that goes to `shift.log`. Receipts about a
job attempt carry `data.attempt`.

A field marked *sometimes* is not present on every receipt of that kind.

## `candidate.dismissed`

Actor: `law`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `candidate` | object |  |
| `msg` | string |  |
| `reasons` | list |  |

```json
{
 "kind": "candidate.dismissed",
 "actor": "law",
 "data": {
  "msg": "left for a person: Cognitive Complexity of functions should not be too high (src/store.js:17) (severity CRITICAL needs a person; estimated e…",
  "candidate": {
   "id": "sonar-debt:SIMf63dc614c1ff9f",
   "chore": "sonar-debt",
   "title": "Cognitive Complexity of functions should not be too high (src/store.js:17)",
   "detail": "SonarQube issue SIMf63dc614c1ff9f, rule sim:S3776: Cognitive Complexity of functions should not be too high.",
   "files": [
    "src/store.js"
   ],
   "ruleKey": "sim:S3776",
   "severity": "CRITICAL",
   "issueType": "CODE_SMELL",
   "effortMin": 45,
   "line": 17,
   "url": "http://127.0.0.1:60381/project/issues?id=sim_paperboy&open=SIMf63dc614c1ff9f",
   "changesCode": true
  },
  "reasons": [
   "severity CRITICAL needs a person",
   "estimated effort 45 min is over the 30 min limit"
  ]
 }
}
```

## `checkpoint.saved`

Actor: `omega`. Carries `job`: sometimes.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number | sometimes |
| `msg` | string |  |
| `node` | string |  |
| `thread` | string |  |

```json
{
 "kind": "checkpoint.saved",
 "actor": "omega",
 "job": "triage-699cd0f6",
 "data": {
  "msg": "step clerk done, progress saved",
  "node": "clerk",
  "thread": "triage-699cd0f6-a1",
  "attempt": 1
 }
}
```

## `checks.ran`

Actor: `inspector`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `hash` | string |  |
| `msg` | string |  |
| `result` | object |  |

```json
{
 "kind": "checks.ran",
 "actor": "inspector",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "tests pass (node --test test/digest.test.js test/format.test.js test/store.test.js, 56ms)",
  "attempt": 1,
  "result": {
   "ok": true,
   "command": "node --test test/digest.test.js test/format.test.js test/store.test.js",
   "exitCode": 0,
   "durationMs": 56,
   "tail": "formatting 1\nformatting 3\nformatting 1\n✔ buildDigest skips archived items and honours the limit (0.780875ms)\n✔ countUnread counts unread ite…"
  },
  "hash": "09a2f92aeb0c8483fadc51cf7624073598dd19b268b48fad62b7d80b6b673730"
 }
}
```

## `clerk.proposal`

Actor: `clerk`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `by` | string |  |
| `dropped` | list |  |
| `labels` | list |  |
| `msg` | string |  |
| `reason` | string |  |

```json
{
 "kind": "clerk.proposal",
 "actor": "clerk",
 "job": "triage-699cd0f6",
 "data": {
  "msg": "proposes bug: it describes behaviour that is wrong",
  "attempt": 1,
  "labels": [
   "bug"
  ],
  "reason": "it describes behaviour that is wrong",
  "dropped": [],
  "by": "agent"
 }
}
```

## `counsel.opinion`

Actor: `counsel`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `assessment` | object |  |
| `attempt` | number |  |
| `by` | string |  |
| `msg` | string |  |

```json
{
 "kind": "counsel.opinion",
 "actor": "counsel",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "safe to do unattended (low risk): a patch or minor update inside the same major version",
  "attempt": 1,
  "assessment": {
   "safe": true,
   "risk": "low",
   "reason": "a patch or minor update inside the same major version",
   "brief": "Update the version in package.json exactly as stated. Change nothing else.",
   "acceptance": [
    "package.json names the new version",
    "the tests still pass"
   ]
  },
  "by": "agent"
 }
}
```

## `crash.detected`

Actor: `supervisor`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `code` | null |  |
| `msg` | string |  |
| `restart` | number |  |
| `signal` | string |  |

```json
{
 "kind": "crash.detected",
 "actor": "supervisor",
 "data": {
  "msg": "the crew was killed (SIGKILL); starting it again (restart 1 of 3)",
  "code": null,
  "signal": "SIGKILL",
  "restart": 1
 }
}
```

## `diff.measured`

Actor: `inspector`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `diff` | object |  |
| `msg` | string |  |

```json
{
 "kind": "diff.measured",
 "actor": "inspector",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "change is 1 file(s), +1 -1",
  "attempt": 1,
  "diff": {
   "files": [
    "package.json"
   ],
   "added": 1,
   "removed": 1,
   "hash": "09a2f92aeb0c8483fadc51cf7624073598dd19b268b48fad62b7d80b6b673730"
  }
 }
}
```

## `effect.done`

Actor: `crew`, `tirion`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `key` | string |  |
| `msg` | string |  |
| `result` | object or string |  |
| `via` | string |  |

```json
{
 "kind": "effect.done",
 "actor": "crew",
 "job": "triage-699cd0f6",
 "data": {
  "msg": "done: label issue #101 as bug",
  "key": "issue:label:101",
  "via": "performed",
  "result": {
   "labels": [
    "bug"
   ]
  }
 }
}
```

## `effect.failed`

Actor: `scribe`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `error` | string |  |
| `key` | string |  |
| `msg` | string |  |

```json
{
 "kind": "effect.failed",
 "actor": "scribe",
 "data": {
  "msg": "failed: post the morning digest to slack (fetch failed)",
  "key": "notify:slack",
  "error": "fetch failed"
 }
}
```

## `effect.intent`

Actor: `crew`, `scribe`, `tirion`. Carries `job`: sometimes.

| Field | Type | |
| --- | --- | --- |
| `key` | string |  |
| `msg` | string |  |

```json
{
 "kind": "effect.intent",
 "actor": "crew",
 "job": "triage-699cd0f6",
 "data": {
  "msg": "about to: label issue #101 as bug",
  "key": "issue:label:101"
 }
}
```

## `effect.replayed`

Actor: `crew`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `key` | string |  |
| `msg` | string |  |

```json
{
 "kind": "effect.replayed",
 "actor": "crew",
 "job": "sonar-f9297952",
 "data": {
  "msg": "already done, not repeated: open a pull request for alibi/sim-s106-f9297952",
  "key": "pr:open:alibi/sim-s106-f9297952"
 }
}
```

## `gate.read`

Actor: `sonar`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `msg` | string |  |
| `reading` | object |  |

```json
{
 "kind": "gate.read",
 "actor": "sonar",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "SonarQube quality gate OK for 6036b4d, no new issues",
  "attempt": 1,
  "reading": {
   "status": "OK",
   "sha": "6036b4d3b75ad8975c520579dcc4db9e5a4ddbf2",
   "conditions": [
    "{…}"
   ],
   "newIssues": [],
   "url": "http://127.0.0.1:60381/summary/new_code?id=sim_paperboy&pullRequest=1"
  }
 }
}
```

## `gate.waiting`

Actor: `sonar`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `msg` | string |  |
| `pr` | number |  |
| `sha` | string |  |

```json
{
 "kind": "gate.waiting",
 "actor": "sonar",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "waiting for SonarQube to analyse 6036b4d on pull request #1",
  "attempt": 1,
  "pr": 1,
  "sha": "6036b4d3b75ad8975c520579dcc4db9e5a4ddbf2"
 }
}
```

## `inspector.verdict`

Actor: `inspector`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `by` | string |  |
| `msg` | string |  |
| `verdict` | object |  |

```json
{
 "kind": "inspector.verdict",
 "actor": "inspector",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "merge: tests pass and the quality gate is OK for this commit",
  "attempt": 1,
  "verdict": {
   "decision": "merge",
   "reason": "tests pass and the quality gate is OK for this commit",
   "note": ""
  },
  "by": "agent"
 }
}
```

## `job.closed`

Actor: `foreman`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `feedback` | string | sometimes |
| `msg` | string |  |
| `outcome` | string |  |
| `pr` | number | sometimes |
| `prUrl` | string | sometimes |
| `reason` | string |  |

```json
{
 "kind": "job.closed",
 "actor": "foreman",
 "job": "sonar-f9297952",
 "data": {
  "msg": "retry (another attempt follows): SonarQube quality gate is ERROR; the change adds 1 new SonarQube issue(s); the Inspector decided retry",
  "attempt": 1,
  "outcome": "retry",
  "reason": "SonarQube quality gate is ERROR; the change adds 1 new SonarQube issue(s); the Inspector decided retry",
  "feedback": "SonarQube quality gate for commit 9244589: ERROR\n  condition new_violations: ERROR (actual 1, threshold 0)\n  new issue sim:S106 at src/forma…",
  "pr": 16,
  "prUrl": "https://github.example/sim/pull/16"
 }
}
```

## `job.planned`

Actor: `foreman`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `branch` | string |  |
| `candidate` | object |  |
| `msg` | string |  |
| `patrol` | number |  |

```json
{
 "kind": "job.planned",
 "actor": "foreman",
 "job": "triage-699cd0f6",
 "data": {
  "msg": "planned: Issue #101: Digest crashes when the feed is empty",
  "candidate": {
   "id": "triage:#101",
   "chore": "triage",
   "title": "Issue #101: Digest crashes when the feed is empty",
   "detail": "Calling buildDigest([]) throws instead of returning an empty digest. Version 1.0.0, Node 22.",
   "files": [],
   "url": "https://github.example/sim/issues/101",
   "changesCode": false
  },
  "branch": "alibi/triage-699cd0f6",
  "patrol": 1
 }
}
```

## `job.prepared`

Actor: `foreman`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `forkPoint` | string |  |
| `msg` | string |  |

```json
{
 "kind": "job.prepared",
 "actor": "foreman",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "worktree created on alibi/deps-48c9b9cd",
  "attempt": 1,
  "forkPoint": "f6aa0fce0fdc74c09adbf06c4e5ec965346954de"
 }
}
```

## `job.resumed`

Actor: `foreman`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `msg` | string |  |
| `thread` | string |  |

```json
{
 "kind": "job.resumed",
 "actor": "foreman",
 "job": "sonar-f9297952",
 "data": {
  "msg": "back on \"Console logging should not be used (src/format.js:5)\" after a restart; Omega continues from the last checkpoint",
  "attempt": 1,
  "thread": "sonar-f9297952-a1"
 }
}
```

## `job.started`

Actor: `foreman`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `branch` | string |  |
| `msg` | string |  |
| `thread` | string |  |

```json
{
 "kind": "job.started",
 "actor": "foreman",
 "job": "triage-699cd0f6",
 "data": {
  "msg": "starting \"Issue #101: Digest crashes when the feed is empty\" (attempt 1 of 2)",
  "attempt": 1,
  "thread": "triage-699cd0f6-a1",
  "branch": "alibi/triage-699cd0f6"
 }
}
```

## `law.ruling`

Actor: `law`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `allowed` | boolean |  |
| `attempt` | number |  |
| `msg` | string |  |
| `reasons` | list |  |
| `sha` | string | sometimes |
| `stage` | string |  |

```json
{
 "kind": "law.ruling",
 "actor": "law",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "merge allowed: every condition has a green receipt",
  "attempt": 1,
  "stage": "merge",
  "allowed": true,
  "reasons": [],
  "sha": "6036b4d3b75ad8975c520579dcc4db9e5a4ddbf2"
 }
}
```

## `model.unavailable`

Actor: `counsel`, `foreman`, `inspector`, `scribe`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `error` | string |  |
| `msg` | string |  |

```json
{
 "kind": "model.unavailable",
 "actor": "foreman",
 "data": {
  "msg": "the model did not answer (The model provider is unreachable (simulated).); using the deterministic default",
  "error": "The model provider is unreachable (simulated)."
 }
}
```

## `notify.failed`

Actor: `scribe`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `msg` | string |  |
| `service` | string |  |

```json
{
 "kind": "notify.failed",
 "actor": "scribe",
 "data": {
  "msg": "could not post to slack: fetch failed",
  "service": "slack"
 }
}
```

## `plan.candidates`

Actor: `scout`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `found` | number |  |
| `fresh` | number |  |
| `held` | list |  |
| `msg` | string |  |
| `patrol` | number |  |

```json
{
 "kind": "plan.candidates",
 "actor": "scout",
 "data": {
  "msg": "patrol 1: scouts found 26 candidate(s), 26 new, 0 held back",
  "patrol": 1,
  "found": 26,
  "fresh": 26,
  "held": []
 }
}
```

## `plan.done`

Actor: `foreman`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `by` | string | sometimes |
| `dismissed` | number |  |
| `msg` | string |  |
| `patrol` | number |  |
| `planned` | number |  |
| `rationale` | string | sometimes |

```json
{
 "kind": "plan.done",
 "actor": "foreman",
 "data": {
  "msg": "patrol 1: 25 job(s) planned, 1 left for a person; order: the Foreman's order",
  "patrol": 1,
  "planned": 25,
  "dismissed": 1,
  "by": "agent",
  "rationale": "cheapest fixes first, same file together"
 }
}
```

## `pr.submitted`

Actor: `crew`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `hash` | string |  |
| `msg` | string |  |
| `pr` | object |  |

```json
{
 "kind": "pr.submitted",
 "actor": "crew",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "pull request #1 carries commit 6036b4d",
  "attempt": 1,
  "pr": {
   "number": 1,
   "url": "https://github.example/sim/pull/1",
   "sha": "6036b4d3b75ad8975c520579dcc4db9e5a4ddbf2"
  },
  "hash": "09a2f92aeb0c8483fadc51cf7624073598dd19b268b48fad62b7d80b6b673730"
 }
}
```

## `report.written`

Actor: `scribe`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `dir` | string |  |
| `msg` | string |  |

```json
{
 "kind": "report.written",
 "actor": "scribe",
 "data": {
  "msg": "morning report written: report.html, report.md, comic.svg, voice.txt",
  "dir": "sim-2026-12-18-0544"
 }
}
```

## `scout.failed`

Actor: `scout`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `chore` | string |  |
| `msg` | string |  |

```json
{
 "kind": "scout.failed",
 "actor": "scout",
 "data": {
  "msg": "the sonar-debt scout could not look: fetch failed",
  "chore": "sonar-debt"
 }
}
```

## `scribe.narration`

Actor: `scribe`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `by` | string |  |
| `lede` | string |  |
| `msg` | string |  |
| `signoff` | string |  |

```json
{
 "kind": "scribe.narration",
 "actor": "scribe",
 "data": {
  "msg": "narration by the Scribe",
  "lede": "05:44. The office was dark and the backlog was not going anywhere. 25 cases on the desk. 19 closed clean: Tirion typed, the tests nodded, So…",
  "signoff": "That is the report. The receipts back every word of it.",
  "by": "agent"
 }
}
```

## `shift.closed`

Actor: `foreman`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `jobs` | number |  |
| `msg` | string |  |
| `notReached` | number |  |

```json
{
 "kind": "shift.closed",
 "actor": "foreman",
 "data": {
  "msg": "shift closed after 33s: 25 job(s) closed, 0 still to do",
  "jobs": 25,
  "notReached": 0
 }
}
```

## `shift.heartbeat`

Actor: `foreman`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `msg` | string |  |

```json
{
 "kind": "shift.heartbeat",
 "actor": "foreman",
 "data": {
  "msg": "still on shift after 609ms: 0 job(s) closed, 0 still to do"
 }
}
```

## `shift.opened`

Actor: `foreman`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `brain` | string |  |
| `chores` | list |  |
| `hours` | number |  |
| `law` | object |  |
| `mode` | string |  |
| `msg` | string |  |
| `pid` | number |  |
| `repo` | string |  |

```json
{
 "kind": "shift.opened",
 "actor": "foreman",
 "data": {
  "msg": "shift opened on sim/paperboy for 1 h (crew pid 12688) [SIMULATION: stand-in Tirion, GitHub and SonarQube]",
  "mode": "simulation",
  "repo": "sim/paperboy",
  "hours": 1,
  "brain": "tirion",
  "chores": [
   "sonar-debt",
   "deps"
  ],
  "law": {
   "merge": "auto",
   "maxAttempts": 2,
   "maxChangedFiles": 4,
   "maxChangedLines": 120,
   "maxJobsPerShift": 40
  },
  "pid": 12688
 }
}
```

## `shift.paused`

Actor: `foreman`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `msg` | string |  |
| `signal` | string |  |

```json
{
 "kind": "shift.paused",
 "actor": "foreman",
 "data": {
  "msg": "stopped on request (SIGTERM); start the crew again to carry on",
  "signal": "SIGTERM"
 }
}
```

## `shift.resumed`

Actor: `foreman`. Carries `job`: never.

| Field | Type | |
| --- | --- | --- |
| `msg` | string |  |
| `pid` | number |  |

```json
{
 "kind": "shift.resumed",
 "actor": "foreman",
 "data": {
  "msg": "crew restarted (pid 15317): 0 job(s) closed, 2 still to do; carrying on",
  "pid": 15317
 }
}
```

## `step.started`

Actor: `omega`. Carries `job`: sometimes.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number | sometimes |
| `msg` | string |  |
| `node` | string |  |
| `thread` | string |  |

```json
{
 "kind": "step.started",
 "actor": "omega",
 "job": "triage-699cd0f6",
 "data": {
  "msg": "step clerk started",
  "node": "clerk",
  "thread": "triage-699cd0f6-a1",
  "attempt": 1
 }
}
```

## `tirion.ran`

Actor: `tirion`. Carries `job`: always.

| Field | Type | |
| --- | --- | --- |
| `attempt` | number |  |
| `msg` | string |  |
| `outcome` | object |  |
| `via` | string |  |

```json
{
 "kind": "tirion.ran",
 "actor": "tirion",
 "job": "deps-48c9b9cd",
 "data": {
  "msg": "Tirion finished in 215ms: Updated left-pad-ish from 1.0.0 to 1.0.3 in package.json.",
  "attempt": 1,
  "outcome": {
   "ok": true,
   "status": "success",
   "exitCode": 0,
   "sessionId": "sess_sim_alibi-sim-2026-12-18-0544-deps-48c9b9cd-a1",
   "summary": "Updated left-pad-ish from 1.0.0 to 1.0.3 in package.json.",
   "durationMs": 215,
   "modelSteps": 2,
   "resumed": false
  },
  "via": "performed"
 }
}
```

## `report.problem`

Actor: `scribe`. Carries `job`: never.

Written when the report workflow fails. The morning report is still written, from the ledger and
with the standard narration. No simulated shift produces this one, so the example is written by hand.

| Field | Type | |
| --- | --- | --- |
| `error` | string | |
| `msg` | string | |

```json
{
 "kind": "report.problem",
 "actor": "scribe",
 "data": {
  "msg": "the report workflow failed (the model provider is not reachable); the report uses the standard narration",
  "error": "the model provider is not reachable"
 }
}
```
