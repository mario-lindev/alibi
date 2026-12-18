# Submission checklist

What is left to do by a person, in order. Each step says how to tell it worked.

## 1. Register

Register for Night Shift on the WeMakeDevs page if you have not yet.

## 2. Install Tirion and connect a model

Follow the hackathon's resources page to install Tirion, then connect a model (`tirion auth login`
or another provider Tirion supports).

```bash
tirion --version
```

```bash
tirion auth status
```

Worked: `tirion --prompt "say hello" --mode ask` answers. Without a model it stops with
`error: no provider is configured`, and so will the build in the next step.

## 3. Have Tirion build the product

This is the step that makes the entry eligible: the rules require the project to be built with
Tirion, and until this has run there is no `src/` in the repository.

```bash
npm ci
npm run build:tirion          # one ticket at a time; safe to stop and run again
npm run build:status
npm run check                 # type check, lint and the whole test suite
git push
```

- It takes a while and needs no attention. Each ticket is committed when its acceptance tests pass.
- Many acceptance tests start small servers on `127.0.0.1` (a stand-in SonarQube, for one). The
  driver's own check, which decides whether a ticket passes, runs outside Tirion and is not
  affected. If Tirion itself reports that it cannot open or reach local ports when it runs the
  check, hand it the consent it asks for:
  `npm run build:tirion -- --tirion-arg=--allow-network=127.0.0.1,localhost`.
  This could not be tried while the kit was written, because no model was connected to Tirion.
- If a ticket is still red after four attempts the driver stops and says which. Open Tirion in the
  repository, work on that ticket with it, then run `npm run build:tirion` again.
- Do not hand-edit `src/` to get a ticket through. If you do change something by hand, say so in the
  README's "How this was built" table: that table has to stay true.

Worked: `build/STATUS.md` says every ticket is built, and `npm run check` is green.

## 4. SonarQube Cloud

1. Sign in to SonarQube Cloud with GitHub and import **this repository**, following the hackathon's
   instructions for the event's quality gate. Do not change or weaken the gate.
2. For this repository, turn off Automatic Analysis (Administration → Analysis Method): the GitHub
   Actions workflow sends coverage, which automatic analysis cannot.
3. Check `sonar.organization` and `sonar.projectKey` in `sonar-project.properties` against what
   SonarQube shows for the project.
4. Create a token and store it as a repository secret:

```bash
gh secret set SONAR_TOKEN
```

5. Push to `main` and wait for the workflow.

Worked: the project page shows the quality gate passing on `main`. If it does not, the gate's page
lists the conditions that failed; fix those with Tirion (the same way: describe the finding, let it
write the change) and push again. If the page says the gate is not computed yet, the project has no
new-code definition or has been analysed only once: set one under Administration → New Code, as the
hackathon's instructions say, and push another commit.

The scan runs only once `src/` exists, so the first analysis happens on the push after step 3.

## 5. The target for the six-hour run

The crew needs a real repository you are allowed to change. The most convincing target is a
project of your own or a fork of an open-source project, with a SonarQube Cloud project that
analyses its pull requests. If you have none at hand, there is a practice target:
[mario-lindev/paperboy-playground](https://github.com/mario-lindev/paperboy-playground), a small
sample app whose imperfections were planted on purpose and are listed in its `SEEDED.md`. If you
use it, say so in your submission: it is a sample app, which the rules allow, and it is not a
production codebase.

Import the target into SonarQube Cloud too (Automatic Analysis is fine there, and it analyses pull
requests), clone it next to this repository, and point the config at it:

```bash
git clone https://github.com/mario-lindev/paperboy-playground ../paperboy-playground
```

```bash
cp alibi.config.example.json alibi.config.json
```

Set `target.repo`, `target.path`, `sonar.organization` and `sonar.projectKey` in that file, put the
token in the environment (`export SONAR_TOKEN=…`, typed by you, never committed), then:

```bash
npx alibi doctor --deep
```

Worked: every line says `OK`.

**Do a short shift first.** Everything up to here has been tested against a simulated GitHub,
SonarQube and Tirion. The first shift against the real ones is the first time those three meet:

```bash
npx alibi start --hours 0.5
```

Read `runs/<shift>/report.html`. If a job was parked for a reason that looks like a problem with
the crew and not with the change (a command that failed, a gate that never answered), fix that
first, with Tirion. Then start the long run.

## 6. The six-hour run

```bash
npx alibi start --hours 6.5
```

Leave it alone for the whole time. In the morning:

```bash
npx alibi verify
git add runs/ && git commit -m "Run log: six-hour shift" && git push
```

Worked: `runs/<shift>/shift.log` starts and ends more than six hours apart, and `verify` prints
`VERIFIED: the ledger backs the report.` The report's own last section gives the same command with
the shift's seal (`alibi verify <shift> --seal …`); anyone who clones the repository can run that.
Publish the run as it is, including whatever went wrong in it. The crew writes that folder to be
published: file names are given from the worktree, your home directory is written as `~`, and the
files Tirion writes itself stay in `.alibi/`, which is not committed. Still, skim the folder before
you push. The ledger and Omega's trace quote the briefs, the answers and the end of failing test
runs, and your tests may print things nobody else should read.

## 7. Demo video, three minutes at most

Script: [DEMO-VIDEO.md](DEMO-VIDEO.md). Pull the plug on a separate short shift, not on the
six-hour one.

## 8. Before you submit

- [ ] Public repository, Apache-2.0 license, README: done by this repository.
- [ ] No secrets committed: `git log -p | grep -iE "token|secret|webhook"` should show only names of variables.
- [ ] `build/STATUS.md`: every ticket built by Tirion.
- [ ] SonarQube Cloud project link, with the event's gate passing on `main`.
- [ ] `runs/<shift>/` of the six-hour run committed.
- [ ] Demo video link.
- [ ] The feedback form on Tirion and Omega ([notes from the build](FEEDBACK-NOTES.md) to start from).
- [ ] The README's "How this was built" table still describes what actually happened.
- [ ] Optional: X and LinkedIn posts ([drafts](SOCIAL.md)); star the Omega repository for the draw.
