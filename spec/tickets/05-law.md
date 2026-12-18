# T05 · The law

## Goal

The law: three deterministic rulings no agent can argue with. Agents propose (Counsel says a
candidate is safe, the Inspector says merge); the law decides from evidence alone what may be
attempted, how big a change may be, and whether a merge needs a person. Every ruling carries its
reasons, which go into a receipt and into the morning report. These are pure functions: no I/O, no
clock, no model.

## Files

- `src/policy/law.ts` (signatures and doc comments: `spec/contract/src/policy/law.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `Assessment`, `Candidate`, `CheckResult`, `DiffStats`, `GateReading`, `Verdict` |
| `src/config.ts` | T02 | `LawConfig` |

## Behaviour

A `Ruling` is `{ allowed, reasons }`, and `allowed` is true exactly when there are no reasons.
A file is **under a protected path** when it equals one of `law.protectedPaths` or starts with one.

### `admit(candidate, law)`

Decided before any model or Tirion time is spent. Reasons, in this order:

| Condition | Reason |
| --- | --- |
| the candidate has a `ruleKey` that is in `denyRules` | `rule <key> is on the deny list` |
| it has a `ruleKey`, `allowRules` is not empty, and the key is not in it | `rule <key> is not on the allow list` |
| it has a `severity` not in `allowSeverities` | `severity <severity> needs a person` |
| it has an `issueType` not in `allowTypes` | `issue type <type> needs a person` |
| it has an `effortMin` above `maxEffortMin` | `estimated effort <n> min is over the <max> min limit` |
| for each of its `files` under a protected path | `<file> is a protected path` |

A field the candidate does not have is never held against it. An empty `allowRules` allows every rule.

### `checkDiff(diff, law)`

| Condition | Reason |
| --- | --- |
| no files changed | `Tirion changed nothing` |
| more files than `maxChangedFiles` | `<n> files changed, the limit is <max>` |
| `added + removed` above `maxChangedLines` | `<n> lines changed, the limit is <max>` |
| for each changed file under a protected path | `the change touches protected path <file>` |

### `mayMerge(evidence, law)`

Every condition must hold for a merge without a person. Reasons, in this order:

| Condition | Reason |
| --- | --- |
| `law.merge` is not `auto` | `the law is set to pr-only: a person merges` |
| the assessment is not `safe` | `Counsel did not rate the change safe` |
| the diff ruling is not allowed | each of its reasons, as they are |
| the checks are not ok | `the target's tests did not pass` |
| the gate status is not `OK` | `SonarQube quality gate is <status>` |
| the gate's `sha` is not `headSha` | `the SonarQube reading is for a different commit than the pull request head` |
| the gate lists new issues | `the change adds <n> new SonarQube issue(s)` |
| the verdict's decision is not `merge` | `the Inspector decided <decision>` |

## Not obvious

- All reasons that apply are given, not only the first: the morning report shows them all.
- The limits are inclusive: a change of exactly `maxChangedFiles` files or `maxChangedLines` lines
  is allowed, and so is an effort of exactly `maxEffortMin`.
- A gate that is `OK` for another commit does not count. The law never trusts a green reading it
  cannot tie to the head of the pull request.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/law.test.ts`

- **admit: may the crew attempt this candidate at all?**
  - a small finding within every limit is admitted, with no reasons
  - a candidate that names no rule, severity, type, effort or file is admitted
  - a rule on the deny list is refused, and the reason names the rule
  - once there is an allow list, only the rules on it are admitted
  - without an allow list any rule that is not denied is admitted
  - the deny list wins over the allow list
  - a severity the law does not allow needs a person
  - an issue type the law does not allow needs a person
  - effort exactly at the limit is admitted, one minute more is refused
  - a candidate that touches a protected file or folder is refused, and the reason names the file
  - a protected name also covers files whose names start with it
  - files outside the protected paths are free to change
  - every reason for a refusal is listed, one for each rule broken and each protected file
- **checkDiff: is the change small enough and clear of protected paths?**
  - a small change to ordinary files is allowed
  - a change that touches nothing is refused
  - as many files as the limit are fine, one more is refused
  - as many changed lines as the limit are fine, one more is refused
  - added and removed lines count alike towards the limit
  - a change that touches a protected path is refused, and the reason names the file
  - every broken limit is reported, and every protected file
- **mayMerge: may this pull request be merged without a person?**
  - a change with green evidence all round may be merged
  - a law set to pr-only leaves the merge to a person, however green the evidence
  - a merge setting the law does not know is never read as permission to merge
  - a change Counsel did not rate safe is not merged
  - a change the law refused for its size is not merged, for the reasons given then
  - failing tests block the merge, whatever the Inspector decided
  - a quality gate that is anything but OK blocks the merge, and the reason says what it is
  - a gate reading for another commit than the head of the pull request blocks the merge
  - new SonarQube issues block the merge even when the gate is OK, and the reason counts them
  - the law never merges against the Inspector's park or retry
  - every condition that fails is listed
- **the law out of the box**
  - findings rated BLOCKER or CRITICAL are left to a person
  - vulnerabilities and security hotspots are left to a person
  - workflow files, the licence and .env files are off limits, before and after the change is made
  - a minor code smell with a small fix is admitted, and its small diff is allowed

## Acceptance

```
node build/tirion-build.mjs check 05
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
