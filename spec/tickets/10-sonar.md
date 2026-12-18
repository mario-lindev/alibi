# T10 · The SonarQube adapter

## Goal

SonarQube Cloud or Server, through its Web API. The crew uses it twice: the scout reads open
issues to find work, and the gate step reads the quality gate of the pull request Tirion's change
went into. The gate reading is the heart of the product, and one rule governs it: a reading only
counts for the commit SonarQube actually analysed.

## Files

- `src/world/sonar.ts` (signatures and doc comments: `spec/contract/src/world/sonar.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `GateCondition`, `GateReading`, `SonarIssue` |
| `src/config.ts` | T02 | `SonarConfig` |

## Behaviour

`new Sonar(config, token, fetchImpl = fetch)`. The third argument lets the tests and the
simulation stand in for the network; its shape is `FetchLike` in the contract.

Every request is a GET of `<path>` resolved against `config.hostUrl`, with the parameters as a
query string and the header `accept: application/json`. When the token is neither `undefined` nor
empty, the header `authorization: Bearer <token>` is added. A response that is not ok throws
`SonarQube <path> answered <status>`.

| Method | Request | Returns |
| --- | --- | --- |
| `openIssues({ types, severities, limit })` | `/api/issues/search` with `componentKeys=<projectKey>`, `resolved=false`, `types` and `severities` joined with commas, `ps=<limit, kept between 1 and 500>`, `s=FILE_LINE` | the issues, sorted by `effortMin` ascending, ties by `key` (`localeCompare`): cheapest first, so one night pays off as many as it can |
| `rule(key)` | `/api/rules/show` with `key`, and `organization` when the config has one | `{ key, name, description }`: the name falls back to the key; the description is `htmlToText` of the rule's `htmlDesc`, else its `mdDesc`, else the `content` of its `descriptionSections` joined with spaces, else `""` |
| `pullRequestGate(pr, sha)` | see below | a `GateReading`, or `undefined` |
| `mainGate()` | `/api/qualitygates/project_status` with `projectKey` | `projectStatus.status`, or `NONE` |
| `pullRequestUrl(pr)` | none | `<hostUrl>/summary/new_code?id=<projectKey, URL-encoded>&pullRequest=<pr>` |
| `issueUrl(issueKey)` | none | `<hostUrl>/project/issues?id=<projectKey, URL-encoded>&open=<issueKey, URL-encoded>` |

A raw issue becomes a `SonarIssue` as: `key`, `rule`; `severity` (default `MAJOR`); `type`
(default `CODE_SMELL`); `message` (default `""`); `file` is `component` with a leading
`<projectKey>:` removed; `line` only when the raw issue has one; `effortMin` is
`effortToMinutes(effort ?? debt)`.

### `pullRequestGate(pr, sha)`

1. GET `/api/project_pull_requests/list` with `project=<projectKey>`. Find the entry whose `key`
   is the pull request number as a string. If there is none, or its `commit.sha` is not `sha`,
   return `undefined`: the analysis of this commit is still pending and the caller asks again.
2. GET `/api/qualitygates/project_status` with `projectKey` and `pullRequest=<pr>`.
3. GET `/api/issues/search` with `componentKeys`, `pullRequest=<pr>`, `resolved=false`, `ps=100`.
4. Return `{ status, sha, conditions, newIssues, url }`. `status` is the gate's status when it is
   `OK` or `ERROR`, else `NONE`. Each condition is `{ metric: metricKey, status }` plus `actual`
   (from `actualValue`) and `threshold` (from `errorThreshold`) only when present. `newIssues` are
   the issues of step 3. `url` is `pullRequestUrl(pr)`.

### Helpers

- `effortToMinutes(effort)`: SonarQube writes effort as `45min`, `1h30min`, `2d`. Add up each
  amount times its unit: a unit starting with `min` is 1 minute, with `h` 60, with `d` 480 (a day
  is eight hours, as SonarQube counts). Anything else, and `undefined`, is 0. Blanks are ignored.
- `htmlToText(html, max = 1200)`: replace tags with a space, decode `&lt;`, `&gt;`, `&quot;`,
  `&#39;` and (last) `&amp;`, squeeze every run of whitespace to one space, trim, cut to `max`.

## Not obvious

- SonarQube Cloud's `/api/rules/show` returns the rule's name and **no description** (checked
  against the public API in December 2026). Server versions return `htmlDesc`, `mdDesc` or
  `descriptionSections`. All four cases must work; an empty description is normal.
- Step 1 is what stops the crew from merging on a stale green: after a push, SonarQube still shows
  the gate of the previous commit until the new analysis lands.
- Never put the token in an error message, a receipt or a log line. The error names the path and
  the status only.
- Write `effortToMinutes` as a character loop, and the tag pattern of `htmlToText` with a bounded
  repeat (`<[^>]{0,400}>`). The lint rules reject regular expressions that can backtrack badly.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/sonar.test.ts`

- **an effort, as SonarQube writes it**
  - is counted in minutes, with eight working hours to the day
  - is no minutes at all when SonarQube gives none, or nothing that reads as an effort
- **a rule's HTML description, as text for a brief**
  - loses its tags and keeps its words
  - has its entities decoded, once
  - has its whitespace squeezed and its ends trimmed
  - is cut to the length asked for, and to 1200 characters when none is
- **links to the SonarQube dashboard**
  - lead to the pull request's new code, on the configured server
  - lead to one issue of the project, however its key is spelled
- **the open issues of the main branch**
  - are the project's unresolved issues of the types and severities asked for
  - come cheapest first, and in the order of their keys where the effort is the same
  - are read with their rule, type, severity and message, the file inside the project, the line, and the effort in minutes
  - do without what SonarQube leaves out: no line for an issue on a whole file, the older debt field for the effort
  - are none when the project has none, or the answer lists none
  - are never more than the limit asked for
  - are all there when the project has fewer than the limit
  - are asked for in pages no larger than SonarQube allows, however high the limit
- **a rule**
  - is described by its name and its description as plain text
  - is found on SonarQube Cloud too, where rules are asked for within the organization
  - is described from its description sections when SonarQube gives the description in pieces
  - falls back to its markdown description, to no description, and to its key for a name
  - that SonarQube does not know is an error
- **the quality gate of a pull request**
  - passes when SonarQube has analysed the commit and its gate is OK
  - fails with every condition as SonarQube judged it, values and thresholds where it gave them
  - comes with the unresolved issues that pull request adds, and no others
  - is not readable yet while SonarQube has not analysed the pull request
  - is not readable yet while the analysis is of an earlier commit, even though that commit passed
  - is not taken from another pull request that was analysed at the same commit
  - is read afresh on every call, so it shows up as soon as the analysis of the commit lands
  - reads as NONE when SonarQube has analysed the commit but computed no gate
- **a caller that waits for the gate on a clock of its own**
  - gets the reading the first time it asks after the analysis has landed, having waited only on its clock
  - runs into its deadline without a reading when the analysis never lands, however often it asks
- **the quality gate of the main branch**
  - is the status SonarQube reports for the project, not for any pull request
  - is NONE when SonarQube reports none
- **the token**
  - goes out with every request as a bearer Authorization header, and nowhere else in the request
  - is not sent at all when there is none, or an empty one: a public project needs no login
  - is in nothing the adapter returns
  - is in no error, whatever goes wrong: a refusal that repeats it, a broken answer, a dead server
- **when SonarQube cannot answer**
  - an HTTP error is an error that names the status and the API that failed
  - a refused login is an error for every reading, never an empty answer
  - a gate whose conditions or issues cannot be read is an error, not a gate read by halves
  - an answer that is not JSON is an error
  - a server that is not there is an error
- **the HTTP client**
  - is the one handed to the adapter, asked for the configured server with the project in the query
  - decides what an error is: an answer it marks as not ok fails the reading with its status

## Acceptance

```
node build/tirion-build.mjs check 10
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
