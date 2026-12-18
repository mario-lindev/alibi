# Demo video: script for three minutes

The rules ask the video to show three things: **Tirion**, **the agents running**, and **the
pull-the-plug test**. Record a real shift for this, not `alibi demo`: a simulation is a stand-in and
says so on screen.

Set-up before recording: a real shift already running on the playground target for a few minutes,
two terminals side by side, the browser on the target's pull requests.

**Use a separate, short shift for the plug.** The six-hour run has to be left untouched for the whole
six hours, so do not pull the plug on that one. Record the plug on another shift (an hour is plenty)
and use the six-hour shift's log and report for the closing shots.

| Time | On screen | Say |
| --- | --- | --- |
| 0:00–0:15 | The morning report's top: narration, tiles, "What went wrong" | "This is what I woke up to. Alibi is a night crew that fixes small things in a repo while you sleep, and can prove what it did." |
| 0:15–0:40 | `build/STATUS.md`, then `git log --oneline -- src` | "It was built with Tirion: every file under src came from a ticket, and each commit names the Tirion session that wrote it. SonarQube gates main." Show the SonarQube Cloud project page with the gate passing. |
| 0:40–1:20 | Terminal 1: the live shift log scrolling. Point at `counsel`, `tirion`, `inspector`, `law`, `sonar` lines. | "Five Omega agents plan and judge. They have no tools. Every code change is handed to Tirion. Here is the pull request it opened, and here is SonarQube analysing it. Nothing merges until that gate is green for this exact commit." Show the PR and its SonarQube check. |
| 1:20–2:10 | Wait for `about to: Tirion works on …`. Terminal 2: `npx alibi plug`. Terminal 1 shows the kill, the restart, `resuming its session`. | "Now the plug. kill -9, mid-job. The supervisor restarts the crew. Omega resumes from its checkpoint, Tirion resumes the same session, and nothing that was finished is done again." Then `npx alibi verify`: five PASS lines. Show the PR list: no duplicate. |
| 2:10–2:45 | The morning report: the interruption in "What went wrong", a parked case with its reason, the comic strip | "In the morning the report starts with what went wrong: the crash, what it parked and why. Every number comes from the ledger." |
| 2:45–3:00 | `runs/<shift>/shift.log` first and last lines | "Six and a half hours, unattended. The whole record is in the repo." |

Tips: enlarge the terminal font; keep the shift log visible when the plug is pulled so the restart
happens on camera; do not cut between the kill and the resume.
