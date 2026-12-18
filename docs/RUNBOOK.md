# Runbook

## Before the first shift

1. **Node.js 22.18 or newer** and git.
2. **GitHub CLI**, signed in with access to the target repository: `gh auth login`.
3. **Tirion**, with a model connected (`tirion auth login`, or any provider Tirion supports).
   Check with `tirion --version` and then `npx alibi doctor --deep`, which asks Tirion one question.
4. **A SonarQube Cloud project** for the target repository, analysing pull requests. Automatic
   Analysis is enough for the target. Put a token in `SONAR_TOKEN`.
5. **A local clone of the target** with `origin` pointing at GitHub. The crew works in git worktrees
   beside it and never touches your checkout's working tree.
6. `cp alibi.config.example.json alibi.config.json` and fill in `target` and `sonar`.

```bash
npx alibi doctor --deep
```

Every line should say `OK`. A `FAIL` line says what to do. One of the checks is a dry-run push
to the target (nothing is pushed): the crew runs git with password prompts off, so git has to be
able to push by itself. If that check fails, run `gh auth setup-git` or use an SSH remote whose
key is loaded.

## A shift

```bash
npx alibi start --hours 8
```

- The terminal shows the shift log as it is written. `--quiet` turns that off (for cron).
- `Ctrl-C` or `npx alibi stop` pauses: the crew records `shift.paused` and exits with code 75.
  `npx alibi start` carries on with the same shift.
- Closing the laptop lid still sleeps a Mac. `alibi start` holds an idle-sleep assertion
  (`caffeinate -i`), which is enough for a machine left open or a desktop. On Linux use
  `systemd-inhibit npx alibi start`.
- When the hours are up the crew finishes the job in flight, starts nothing new, writes the morning
  report and exits.

Open `runs/<shift>/report.html` in the morning.

## Every night

cron (weeknights at 22:00, eight hours):

```
0 22 * * 1-5  cd /path/to/alibi && /usr/local/bin/node bin/alibi.mjs start --hours 8 --quiet >> runs/cron.log 2>&1
```

launchd (`~/Library/LaunchAgents/dev.alibi.nightshift.plist`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.alibi.nightshift</string>
  <key>WorkingDirectory</key><string>/path/to/alibi</string>
  <key>ProgramArguments</key><array>
    <string>/usr/local/bin/node</string><string>bin/alibi.mjs</string>
    <string>start</string><string>--hours</string><string>8</string><string>--quiet</string>
  </array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>22</integer><key>Minute</key><integer>0</integer></dict>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
  <key>StandardOutPath</key><string>/path/to/alibi/runs/launchd.log</string>
  <key>StandardErrorPath</key><string>/path/to/alibi/runs/launchd.log</string>
</dict></plist>
```

A scheduled start that finds last night's shift unfinished carries on with it instead of opening a
new one. Pass `--new` to force a fresh shift.

Secrets for scheduled runs: export `SONAR_TOKEN` (and any webhook URLs) in the environment the
scheduler provides. Do not put them in the plist or the crontab if other people can read those.

## The pull-the-plug test

In one terminal:

```bash
npx alibi start --hours 8
```

Wait until the log shows `about to: Tirion works on …`. In a second terminal:

```bash
npx alibi plug
```

What you should see in the first terminal, in order:

1. `supervisor  the crew was killed (SIGKILL); starting it again (restart 1 of 20)`
2. `foreman     crew restarted (pid …): … carrying on`
3. `foreman     back on "<title>" after a restart; Omega continues from the last checkpoint`
4. `tirion      about to: Tirion works on "…" (resuming its session)` or, for a step that had already
   happened, `already done, not repeated: …` / `found already in place after a restart: …`

Then check that nothing was done twice:

```bash
npx alibi verify
```

```bash
gh pr list --repo <owner>/<repo> --state all --search "head:alibi/"
```

The second check of `verify` reads `no side effect twice: … each done once; … found already in
place after a restart`, and the pull request list shows one pull request per job.

`npx alibi plug --all` also kills the supervisor, like a power cut. Nothing restarts by itself;
`npx alibi start` carries on from the ledger.

## The six-hour run for the hackathon

1. Build Alibi with Tirion first (`npm run build:tirion`), so the code that runs is the code in `src/`.
2. Use a target with enough small findings to keep the crew busy: your own project, a fork, or
   the practice target named in [SUBMISSION.md](SUBMISSION.md), whose findings were planted on
   purpose and are listed in its `SEEDED.md`. Work a half-hour shift on it first.
3. `npx alibi doctor --deep`, then `npx alibi start --hours 6.5` and leave it alone.
4. In the morning: `npx alibi verify`, then commit the whole `runs/<shift>/` folder. The shift log's
   first and last timestamps are the proof of duration; the heartbeats show it was alive throughout.
   The report ends with the command and seal anyone can use to check the published ledger.

Never commit a `runs/sim-…` folder as a run log. `.gitignore` already refuses it.

## When something is wrong

| Symptom | Meaning | What to do |
| --- | --- | --- |
| `another crew (pid N) is already working this shift` | A crew holds the lock. | `npx alibi status`; if you want it gone, `npx alibi stop`. A lock left by a dead process is ignored automatically. |
| Many `the model did not answer` lines | Tirion's model is unreachable. The crew used its defaults. | Check `tirion auth`, then `npx alibi doctor --deep`. Work done meanwhile is still valid: the law and the gates do not depend on the agents. |
| Jobs parked with `quality gate TIMEOUT` | SonarQube did not analyse the pull request in `sonar.gateTimeoutSec`. | Check that pull-request analysis is on for the target project. The pull requests are still open; the next shift picks them up. |
| Jobs parked with `Tirion did not finish` | Tirion exited with an error or ran out of time. | Open `.alibi/shifts/<shift>/tirion/<job>-a<n>.result.json` and `.last.txt`. Tirion's own files are kept there, outside the published record. |
| `the crew … giving up after N restarts` | The crew dies at start every time. | Run `node bin/alibi.mjs crew --run runs/<shift>` by hand to see the error. |
| `NOT VERIFIED` | The ledger does not back the report. | Do not trust that shift. The `FAIL` line names the receipt. |
| Dependency updates are parked, and Tirion's result says a network request was refused | Unattended, Tirion refuses network requests it was not told to expect. | Allow the registry and nothing else: `"tirion": { "extraArgs": ["--allow-network=registry.npmjs.org"] }`. |
| A pull request contains files nobody asked for, such as a tool's own folder | The crew stages everything in the worktree that git does not ignore. | Add that folder to the target's `.gitignore`. The law's limit on files per change usually refuses such a change before it is committed. |
| `ledger.jsonl cannot be trusted (…); refusing to add to it` at start | A line of the ledger is not a receipt, or the chain does not link. The crew will not work from a record it cannot trust. | `npx alibi verify <shift>` shows where. Keep the folder for the record and open a fresh shift with `npx alibi start --new`. |
