# T09 · The GitHub adapter

## Goal

GitHub, through the `gh` command line. The crew never handles a GitHub token: `gh` uses the login
it already has (or `GH_TOKEN` in CI). Every read asks `gh` for JSON, so nothing is scraped from
text meant for people.

## Files

- `src/world/github.ts` (signatures and doc comments: `spec/contract/src/world/github.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `PullRequest` |
| `src/util/exec.ts` | T01 | `exec`, `execOk`, `lastLines` |

## Behaviour

`new GitHub(bin, repo)`. Every call names the repository with `--repo <repo>` and has a
two-minute timeout. A read is `execOk` plus `JSON.parse`; a `gh` failure throws with `gh`'s own
words, which name the pull request or issue.

The fields asked for a pull request are `number,url,state,headRefName,headRefOid`. They map to a
`PullRequest` as `{ number, url, branch: headRefName, state, headSha: headRefOid }`, where any
state other than `MERGED` or `CLOSED` is `OPEN`.

| Method | `gh` arguments (before `--repo`) | Returns |
| --- | --- | --- |
| `findPr(branch)` | `pr list --head <branch> --state all --json <fields> --limit 5` | the pull request with the highest number, whatever its state, or `undefined` |
| `openPrBranches()` | `pr list --state open --json <fields> --limit 200` | a `Set` of the branch names |
| `createPr({ branch, base, title, body })` | `pr create --head <branch> --base <base> --title <title> --body <body>` | then `findPr(branch)`; throws `pull request for <branch> was created but cannot be found` when that finds nothing |
| `viewPr(number)` | `pr view <number> --json <fields>` | the pull request |
| `mergePr(number, headSha)` | `pr merge <number> --squash --delete-branch --match-head-commit <headSha>` | nothing; a non-zero exit throws `merge of #<number> was refused: <last 4 lines of stderr, or of stdout when stderr is empty>` |
| `hasComment(kind, number, marker)` | `<kind> view <number> --json comments`, with `kind` being `pr` or `issue` | true when the body of any comment contains `marker` |
| `commentOnPr(number, body)` | `pr comment <number> --body <body>` | nothing |
| `openIssues(limit = 50)` | `issue list --state open --json number,title,body,url,labels --limit <limit>` | issues as `{ number, title, body, url, labels }`: a `null` body becomes `""`, labels become their names |
| `labelIssue(number, labels)` | `issue edit <number> --add-label <labels joined with commas>` | nothing; with no labels, `gh` is not called at all |
| `commentOnIssue(number, body)` | `issue comment <number> --body <body>` | nothing |

In every command that takes one, the number comes right after the subcommand
(`pr view 12 --json ...`, `issue comment 7 --body ...`). Real `gh` accepts flags anywhere; the
simulated `gh` in `sim/bin/`, which the tests run, reads the number from that position.

## Not obvious

- `--match-head-commit` is the last line of defence for "the merged commit is the one the
  receipts are about": GitHub itself refuses the merge when the head has moved since the checks.
- `createPr` does not parse what `gh pr create` prints. It looks the pull request up again, so it
  works the same when a restart finds the pull request already there.
- `hasComment` must tolerate a missing `comments` field and a comment without a body.
- Titles, bodies and comments are passed as single arguments. Nothing goes through a shell, so
  text a model wrote cannot be read as a command.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/github.test.ts`

- **opening and finding pull requests**
  - a branch nobody opened a pull request for has none
  - opening one returns its number, link, branch, state and head commit
  - the title and the body reach GitHub exactly as written, with no shell in between
  - opening one for a branch that was never pushed fails with gh's reason, and opens nothing
  - an open pull request is found by its branch and read by its number
  - its head commit follows the branch when more is pushed
  - a closed pull request is still found, as closed, until a newer one for the branch takes its place
  - a comment lands on the pull request it was written for
  - reading or commenting on a pull request that does not exist fails and names it
- **the branches with an open pull request**
  - are those of the open pull requests, and of no closed one
- **merging a pull request**
  - squashes the branch into one commit on the base, named after the pull request, and deletes the branch
  - lands on the base the pull request was opened against
  - is refused once the branch has moved past the commit that was checked, and nothing is merged
  - is refused for a pull request that does not exist
- **issues**
  - the open ones are listed with number, title, body, link and label names
  - labels are added to the issue, next to the ones it has
  - a comment lands on the issue it was written for
  - labelling or commenting on an issue that does not exist fails and names it
- **what gh answers, read with care**
  - the newest pull request of the branch is found, whatever its state and wherever gh lists it
  - only open issues are listed
  - an issue without a body reads as one with an empty body
  - no more issues come back than were asked for: fifty unless told otherwise
  - the branches of more open pull requests than gh lists by default are all found
  - adding no labels asks gh for nothing
  - every call names the repository the crew works on
- **when gh lets the crew down**
  - a pull request that was created but cannot be found afterwards is an error that says so
  - an error from gh is passed on in gh's own words
  - an answer that is not JSON is an error
  - a gh that cannot be started is an error for every kind of request
- **looking for a comment the crew left earlier**
  - finds a marker in the comments of that pull request or issue, and nowhere else
  - fails and names a pull request or issue that does not exist

## Acceptance

```
node build/tirion-build.mjs check 09
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
