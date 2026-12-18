# T16 · Report: comic, dashboard, files, chat

## Goal

The morning report as files: a comic strip of the night in four panels, a one-page dashboard,
and the writing of everything into the shift's run directory, plus the digest posted to a chat
webhook. All of it is drawn from the shift's facts (T15) and nothing else, so the same ledger
always produces the same bytes and anyone can regenerate a report and compare.

**The look is given.** `spec/assets/dashboard.css` is the dashboard's style sheet and
`spec/assets/comic-art.md` holds the drawings of the comic's panels. They are design assets: copy
them into the source as they are. What this ticket asks you to write is everything around them.

## Files

- `src/report/comic.ts` (signatures and doc comments: `spec/contract/src/report/comic.d.ts`)
- `src/report/dashboard.ts` (signatures and doc comments: `spec/contract/src/report/dashboard.d.ts`)
- `src/report/publish.ts` (signatures and doc comments: `spec/contract/src/report/publish.d.ts`)
- `src/report/notify.ts` (signatures and doc comments: `spec/contract/src/report/notify.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/util/clock.ts` | T01 | `clockTime`, `formatDuration` |
| `src/util/exec.ts` | T01 | `exec`, `resolveBinary` |
| `src/util/fsx.ts` | T01 | `writeAtomic`, `writeJson` |
| `src/config.ts` | T02 | `ReportConfig` |
| `src/ledger/ledger.ts` | T03 | `inspectLedger` |
| `src/report/facts.ts` | T15 | `CaseFile`, `CaseOutcome`, `ShiftFacts`, `shiftFacts`, `troubles` |
| `src/report/words.ts` | T15 | `OUTCOME_LABEL`, `markdownReport`, `narrationOf`, `sentence`, `voiceScript`, `wentWrong` |

## Behaviour

### `src/report/comic.ts`

- `escapeXml(text)`: `&` → `&amp;` first, then `<` → `&lt;`, `>` → `&gt;`, `"` → `&quot;`.
- `wrapText(text, width, maxLines = 5)`: split on runs of whitespace and fill lines of at most
  `width` characters, breaking only at spaces (a single word longer than the width gets a line to
  itself). Empty text gives no lines. When more than `maxLines` lines are needed, keep the first
  `maxLines - 1`, and make the last one the first `width - 1` characters of the next line plus `…`.

`comicStrip(facts)` returns one standalone SVG document:

```
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 <width> <height>" role="img"
     aria-label="Comic strip of the night shift"
     font-family="'American Typewriter','Courier New',ui-monospace,monospace">
  <rect width height fill=PAPER/>          the page
  panel 0 .. panel 3
  the watermark                            only in a simulation
</svg>
```

`width` is `GAP + 4 × (PANEL_W + GAP)`; `height` is `PANEL_H + 2 × GAP`, plus 22 in a simulation.

Each **panel** `i` (0 to 3) is, at `translate(GAP + i × (PANEL_W + GAP), GAP)`:

```
<g transform="translate(x GAP)">
  <clipPath id="clip<i>"><rect width=PANEL_W height=PANEL_H rx="6"/></clipPath>
  <g clip-path="url(#clip<i>)"> the drawing, then the caption </g>
  <rect width=PANEL_W height=PANEL_H rx="6" fill="none" stroke=INK stroke-width="3"/>
</g>
```

The **caption** is a `PAPER` rectangle over the lower part of the panel (from `ART_H` down) and
one `<text x="14" y="ART_H + 26" font-size="13.5" fill=INK>` whose lines are `<tspan x="14" dy=...>`
elements: `wrapText(caption, 38)`, the first with `dy="0"`, the others with `dy="17"`, each escaped.

| Panel | Drawing | Caption |
| --- | --- | --- |
| 0, the desk at night | `nightDesk(<number of cases>)` | `<HH:MM of openedAt>. The team went home. <n> case[s] on the desk, <dismissed> more the law said were not ours to touch.` |
| 1, the work | `theWork(<merged>, <pr-open>)` | when merged + pr-open + done > 0: `Tirion did the typing. The tests agreed. SonarQube signed off on every merged line: <merged> merged, <pr-open> waiting for a signature.` Otherwise: `Tirion sat ready all night. Nothing passed every check, so nothing was merged. That is the job.` |
| 2, the trouble | see below | see below |
| 3, the morning | `morning(<verified>, <receipts>)` | verified: `Morning. <receipts> receipts, every one chained to the last. Do not take my word for it: alibi verify.` Otherwise: `Morning. The receipts do not add up. Do not trust this strip until you know why.` |

The third panel shows the first of these that applies:

1. **An interruption.** Take the first interruption whose cause is `killed`, else the first of
   any cause. Drawing: `pulledPlug(<cause is killed>)`. Caption:
   `<HH:MM of darkAt>. Somebody pulled the plug. Back at <HH:MM of resumedAt>, picked up at <pickedUpAt>. Nothing was done twice.`
   For the cause `stopped` the second sentence is `Somebody told us to stop. We stopped.` With
   more than one interruption the caption ends with ` It happened <n> times.`
2. **A stuck case** (`troubles(facts)` is not empty). Drawing: `coldCase(<number of trouble cases>)`.
   Caption: `One would not crack: <title of the first>. <its reason>`
3. **A quiet night.** Drawing: `quietNight()`. Caption:
   `No trouble. No plug pulled, no case that would not crack. I checked twice. Then I checked the receipts.`

The **watermark**, in a simulation only, is one `<text>` centred at the bottom
(`x = width / 2`, `y = height - 8`, `text-anchor="middle"`, font size 12, letter spacing 2, in `RED`):
`SIMULATION: STAND-IN TIRION, GITHUB AND SONARQUBE. NOT A REAL RUN.`

### `src/report/dashboard.ts`

`safeUrl(url)` returns the url when it is an `http://` or `https://` address without whitespace,
quotes or angle brackets, and `""` for anything else, `undefined` included. Only such links are
ever written into the page, as `<a href="..." rel="noopener noreferrer">`.

`timelineStrip(facts)` is "the night on one line": an SVG with
`viewBox="0 0 1000 72"`, `role="img"`, the label
`Timeline of the shift: one bar per job, red ticks where the crew was interrupted` and the font
`ui-monospace,Menlo,monospace`. Time runs from `openedAt` to `closedAt` (or `lastAt`; at least one
second), mapped onto x from 20 to 980. It holds, in this order:

- a track: `<rect x="20" y="22" width="960" height="22" rx="2" fill="currentColor" opacity="0.08"/>`;
- one bar per case that has a `startedAt`: a `<rect>` at `y="22"`, height 22, `rx="2"`, from its
  start to its close (or to `lastAt`), at least 2 wide, coordinates with one decimal, filled with
  the colour of its tone, holding a `<title>` of `<case title>: <outcome label>`;
- per interruption, at the x of `darkAt`: `<path d="M<x> 10 V56" stroke="#b3261e" stroke-width="3"/>`
  and a centred `<text y="8">` in the same red, font size 11, reading `killed` or `stopped`;
- five ticks at 0, 25, 50, 75 and 100 % of the track: `<path d="M<x> 46 V52" stroke="currentColor" opacity="0.5"/>`
  and a centred `<text y="66">`, font size 11, `fill="currentColor" opacity="0.7"`, with the
  `HH:MM` of that moment.

Tones: `merged` and `done` are `good`, `pr-open` is `wait`, `parked` and `failed` are `bad`,
`skipped` and `not-reached` are `mute`, `in-flight` is `live`. Tone colours: good `#1f7a4d`,
wait `#b9861f`, bad `#b3261e`, mute `#8a8477`, live `#2d5fa8`.

`dashboardHtml(facts)` is a complete HTML document: one file, **no scripts, no outside
resources**. Every piece of text that comes from the ledger or from a model is escaped with
`escapeXml`. In this order:

```
<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="30">                       only while the shift is open
<title>Night shift report: <repo></title><style> the style sheet </style></head><body><main>
<p class="sim">SIMULATION. Tirion, GitHub and SonarQube were stand-ins. This is not a real run and must not be submitted as one.</p>     only in a simulation
<p class="live">The shift is still open. Last receipt at <HH:MM of lastAt>; this page reloads every 30 seconds.</p>                     only while open
<p class="kicker">Alibi · night shift report</p>
<h1><repo></h1>
<p class="meta">Shift <span class="mono"><shift></span> · <HH:MM of openedAt> to <HH:MM of closedAt | now>, <formatDuration> · <n> receipts</p>
<blockquote><narration lede></blockquote><p class="by"><who wrote it></p>
<ul class="tiles"> six tiles </ul>
<h2>What went wrong</h2> ...
<h2>The night on one line</h2><div class="strip"> timelineStrip </div>
<h2>The strip</h2><div class="strip"> comicStrip </div>
the cases
<h2>Left for a person</h2><ul class="plain"> ... </ul>         only when something was dismissed
<h2>Can you trust this report?</h2> ...
<footer><p><narration signoff></p><p>Drawn from the shift's ledger and nothing else. The agents' model: <brain | not recorded>. Patrols: <n>. Heartbeats: <n>.</p></footer>
</main></body></html>
```

A shift is *open* while `closedAt` is absent.

- **Who wrote it.** When the narration is by `agent`:
  `Narration by the Scribe, a model. It may be colourful; every number in it was checked against the ledger.`
  In a simulation `the Scribe, a model` reads `the Scribe (a scripted stand-in in this simulation)`.
  Otherwise: `Standard narration (the Scribe's own was not used).`
- **Tiles.** Each is `<li class="tile <tone>"><b><value></b><span><label></span></li>`:
  merged, `merged`, tone `good` when above 0; pr-open, `green, waiting for you`, tone `wait` when
  above 0; parked + failed, `parked with evidence`, tone `bad` when above 0; skipped + dismissed,
  `left for a person`; interruptions, `interruptions survived`; `minutesPaidOff`,
  `minutes of debt paid off`. The last three have no tone.
- **What went wrong.** `<ul class="wrong">` with one `<li>` per line of `wentWrong(facts)`, or
  `<p class="calm">Nothing went wrong. Check the receipts anyway.</p>`.
- **Cases.** With none: `<h2>Cases</h2><p>No jobs were planned.</p>`. Otherwise two groups, each
  only when it has cases: `<h2>On your desk (<n>)</h2><div class="cases">` for every outcome
  except `merged` and `done`, then `<h2>Closed clean (<n>)</h2><div class="cases two">` for those two.
- **A case card:**

  ```
  <article class="case <tone>">                                 the tone "live" is written "live-tone" here
  <header><span class="stamp"><outcome label></span><h3><title></h3></header>
  <p class="meta"><chore · rule · file, the parts that are not empty></p>
  <ul class="chips"> ... </ul>                                  only when there are chips
  <p><sentence(reason)></p>                                     not on a clean card, not for an empty reason
  the opinions                                                  here on other cards; inside the details on a clean card
  <p> the links, joined with " · " </p>                         only when there are any
  <details><summary>[Opinions and ]<n> receipts</summary>[the opinions]<ol class="log"> ... </ol></details>
  </article>
  ```

  Chips, each an `<li>`, in this order and only when they apply: `tests pass` or `tests fail`
  (class `ok` or `no`); `SonarQube gate <status>` (class `ok` for `OK`, else `no`);
  `+<added> -<removed> in <n> file[s]`; `<n> attempts` when more than one; the duration when above
  0; `<effortMin> min of debt` when above 0.
  Opinions: `<p class="who"><b>Counsel:</b> <sentence(reason)></p>` and
  `<p class="who"><b>Inspector:</b> <decision>. <sentence(reason)></p>`, each followed inside the
  paragraph by ` (deterministic default: the agent's answer could not be read)` when it is not by `agent`.
  Links: `Pull request #<pr>` to `prUrl`, `SonarQube analysis` to the gate's url, `Original finding`
  to the case's url; each only when `safeUrl` accepts the address.
  Log: one `<li><time><HH:MM></time><i><actor></i><span><msg></span></li>` per timeline entry.
- **Left for a person.** One `<li><strong><title></strong>: <reasons joined with "; "></li>` each.
- **Can you trust this report?** `<ul class="audit">` with one
  `<li class="pass|fail"><b>PASS|FAIL</b><span><strong><name>.</strong> <detail>.</span></li>` per
  check, then:
  `<p>Check it yourself: <code>alibi verify <shift> --seal <first 16 of head></code> reads the same ledger, repeats these checks, and confirms it is the ledger this report was written from. Sealed at receipt <receipts>, <span class="mono"><first 16 of head></span>.</p>`

### `src/report/publish.ts`

- `REPORT_FILES` is `["report.html", "report.md", "comic.svg", "voice.txt", "facts.json"]`.
- `publishReports(runDir)`: `inspectLedger(runDir)`, then `shiftFacts(receipts, damage)`, then
  write, each atomically, `report.html` (the dashboard), `report.md` (the Markdown report),
  `comic.svg`, `voice.txt` (the voice script plus a newline) and `facts.json` (the facts, with
  `writeJson`). Returns `{ facts, files: REPORT_FILES }`.
- `recordVoice(runDir, pathVar = process.env.PATH ?? "")`: when a `say` program is on the path
  (macOS), run `say -o <runDir>/voice.m4a --data-format=aac -f <runDir>/voice.txt` with a
  two-minute timeout and return `voice.m4a` on exit 0. Otherwise, and without `say`, return `undefined`.

### `src/report/notify.ts`

- `webhooks(config, env)`: `slack` from `env[config.slackWebhookEnv]` and `discord` from
  `env[config.discordWebhookEnv]`, in that order, each only when set and starting with `https://`.
- `webhookBody(service, digest)`: JSON `{ "text": digest }` for Slack; `{ "content": <first 1990
  characters of digest> }` for Discord.
- `postDigest(webhook, digest, fetchImpl = fetch)`: POST the body with
  `content-type: application/json`. A response that is not ok throws
  `<service> answered <status>`. Returns `{ status }`.

## Not obvious

- A webhook address is a secret. It is read from the environment and must never reach the config,
  the ledger, a log line or an error message. That is why the error names the service and not the URL.
- Titles, reasons and narration are text from tickets, issues and models. In the SVG and in the
  HTML they are always escaped, and a link is only written when `safeUrl` accepts it. The tests
  feed markup and script payloads through every one of these places.
- The page reloads itself with a `<meta>` refresh while the shift is open, because there are no
  scripts. A closed shift's page must not carry it.
- The comic's `clipPath` ids are `clip0` to `clip3`, each used once. The strip is set into the
  dashboard as inline SVG, so the timeline strip must not use ids of its own.
- `publishReports` reads the ledger with `inspectLedger`, never by opening a `Ledger`: writing a
  report must work on a damaged ledger, and must then say that the receipts do not check out.
- `recordVoice` is best-effort. No speech program is not an error.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/comic.test.ts`

- **escapeXml**
  - escapes the characters that would open a tag, start an entity or end an attribute
  - escapes text that already looks escaped, so it is shown the way it was written
  - leaves text without such characters alone
  - gives back the original text when the escaped text is read as XML
- **wrapText**
  - breaks a text at its spaces into lines no longer than the width
  - puts as many words on a line as will fit
  - keeps a text that fits on one line
  - counts any run of white space between words as one space
  - has no lines for an empty text
  - cuts a text that needs more lines than it may have, and marks the cut
  - does not mark a text that just fits in the lines it may have
  - allows five lines when it is not told how many
- **comicStrip**
  - is one well-formed SVG document
  - says what it is to someone who cannot see it
  - has four panels, each with a caption
  - stands alone: shapes and text only, nothing that runs or is fetched
  - uses every id once, so the strip can be set into a page
  - draws the same strip every time for the same ledger
  - **the first panel, the desk at night**
    - gives the time the shift opened, the cases on the desk and the candidates the law kept off it
    - speaks of one case in the singular
    - shows an empty desk when nothing was planned
    - counts only dismissed candidates when the law left every one for a person
  - **the second panel, the work**
    - counts what was merged and what waits for a signature
    - says that nothing was merged when nothing passed every check
    - says that nothing was merged on a night with nothing to do
  - **the third panel, the trouble**
    - says there was no trouble on a night without any
    - names the first case that would not crack and why, and counts the stuck ones
    - shows a pulled plug when the crew was killed: when it went dark, when it was back and where it picked up
    - gives the panel to the pulled plug even when a case is stuck as well
    - shows the lights going out, not a kill, when the crew was asked to stop
    - says how often it happened when the crew was interrupted more than once
  - **the fourth panel, the morning**
    - counts the receipts and stamps the chain as intact when the audit holds
    - stamps the chain as broken and tells the reader not to trust the strip when a receipt was changed
  - **simulation**
    - is watermarked as a simulation that is not a real run
    - has no watermark on a live shift
    - makes room for the watermark under the panels
  - **a shift that is still in progress**
    - is drawn from the receipts so far
  - **hostile text**
      - draws a title and a reason of ${payload} as text, not as markup
    - draws a hostile title as text in the place the crew picked up after a kill

`test/unit/dashboard.test.ts`

- **safeUrl**
  - keeps a web address as it is
  - has nothing to give when there is no address
  - refuses anything that is not an http or https address
  - refuses an address with white space, a quote or an angle bracket, which could end the attribute it is written into
- **timelineStrip**
  - is one well-formed SVG drawing that says what it shows
  - draws a bar for every job that was started, with a tooltip of the case and how it ended
  - draws no bar for a job that was never started
  - sets the bars from left to right in the order the jobs ran, inside the drawing
  - runs from the time the shift opened to the time it closed
  - runs up to the last receipt while the shift is still open
  - marks where the crew was killed
  - marks a stop on request as a stop, not as a kill
  - has no marks on a night without interruptions
  - is an empty line, still well-formed, for a shift with no jobs
  - shows a hostile title as the text of a tooltip
- **dashboardHtml**
  - **the page**
    - is a complete, well-formed HTML document in English
    - is titled with the repository
    - is self-contained: nothing that runs, nothing fetched from anywhere, links only to web pages
    - names the shift, its hours and the number of receipts under the headline
    - is the same page every time for the same ledger
  - **simulation**
    - says at the very top that a simulated shift is a simulation and not a real run
    - does not speak of a simulation on the page of a live shift
  - **the narration**
    - quotes the standard narration and says it is the standard one when the ledger has no other
    - quotes the Scribe and says a model wrote it and that its numbers were checked
    - says the Scribe was a scripted stand-in when the shift was a simulation
    - says the standard narration was used when the Scribe's own was not
    - ends with the narration's signoff and the model the agents thought with
  - **the figures**
    - show what was merged, what waits, what is parked, what was left for a person, the interruptions and the debt paid off
    - are all zero for a shift with nothing to do
  - **what went wrong**
    - is listed before the cases, one item for each line of wentWrong
    - is said to be nothing on a quiet night, with a reminder to check the receipts anyway
  - **the drawings**
    - are the night on one line and the comic strip, both set into the page itself
    - do not share an id with each other or with the page
  - **the cases**
    - that need a person come before the ones that closed clean
    - on the desk are the ones that were not merged or done, in the order they were planned
    - that closed clean are the merged ones and the labelled issue
    - are counted in the heading of each group
    - have no desk group when every case closed clean, and no clean group when none did
    - are said to be none when no jobs were planned
  - **a case's card**
    - is stamped with how the case ended
    - says which chore it was, which rule and which file
    - shows the evidence: the tests, the quality gate, the size of the change and the debt it carried
    - shows failing tests as failing and counts the attempts
    - gives the reason a case is on the desk, as a sentence
    - quotes what Counsel and the Inspector said
    - says when a deterministic default stood in for an agent's answer, and only then
    - links to the pull request, the SonarQube analysis and the original finding
    - has no link to a pull request when the case never had one
    - keeps every receipt of the case in a list that can be opened: when, who and what
  - **what was left for a person**
    - is listed with every reason
    - is still listed when it is all there was
    - has no section when nothing was dismissed
  - **whether the report can be trusted**
    - is the last section, and shows every audit check with its result
    - shows a failed check as failed
    - tells the reader how to check for themselves and what the ledger was sealed with
  - **a shift that is still in progress**
    - is said to be still open, with the time of its last receipt
    - reloads itself, so the page can be left open while the crew works
    - shows the job being worked on as in flight and the one behind it as not reached
    - is not said of a shift that has closed, whose page does not reload
  - **a shift with nothing to do**
    - still gets a whole page: the patrols, an empty timeline, the strip and the audit
  - **hostile text**
      - **when everything from outside reads ${payload}**
        - the page is still well-formed and self-contained
        - the page has exactly the elements and attributes it has for ordinary text
        - the text is shown as it was written: as the headline, the case's title, its place and its reason
        - the agents' words are shown as they were written: Counsel's, the Inspector's, Tirion's and the Scribe's
        - what went wrong and what was left for a person are shown as they were written
    - an address that is not a web address never becomes a link
    - an address that tries to end its attribute and start a tag never becomes a link

`test/unit/publish.test.ts`

- **REPORT_FILES**
  - names the dashboard, the Markdown report, the comic strip, the voice script and the facts
- **publishReports**
  - writes every report file into the run directory
  - returns the names of the files it wrote and the facts it wrote them from
  - writes each file from the ledger's facts and nothing else
  - writes the facts as JSON that reads back as the same facts
  - writes the same bytes when it is run twice on the same ledger
  - writes the same bytes into another directory that holds a copy of the ledger
  - leaves the ledger as it found it
  - leaves nothing in the run directory but the report files
  - writes a new report when the ledger has grown
  - says in every file a person reads that a simulated shift was a simulation
  - does not speak of a simulation in the report of a live shift
  - publishes a shift that is still in progress, and says it is still open
  - publishes a shift that had nothing to do
- **recordVoice**
  - has nothing to record with, and writes nothing, on a machine without a speech program

`test/unit/notify.test.ts`

- **webhooks**
  - finds the Slack and the Discord webhook in the variables the config names
  - finds only the webhook that is set
  - finds none when neither variable is set
  - looks under the names the config gives, whatever they are
  - reads the environment it is given and not the process's own
  - ignores an address that is not https
  - keeps the https webhook when the other one is not https
- **webhookBody**
  - is JSON that carries the digest as Slack's text
  - is JSON that carries the digest as Discord's content
  - cuts a digest that is too long for one Discord message
- **postDigest**
  - posts the digest to a Slack webhook as JSON and reports the status it got
  - posts the digest to a Discord webhook in the shape Discord reads
  - posts once
    - fails when the service answers ${status}, naming the service and the status but not the webhook's address
  - fails when nobody is listening, without the webhook's address in the message
  - sends through the transport it is given: the address, a JSON post and the service's body
  - fails when the transport says the answer was not ok, again without the webhook's address

## Acceptance

```
node build/tirion-build.mjs check 16
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
