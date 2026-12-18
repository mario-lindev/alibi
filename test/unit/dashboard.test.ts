/**
 * The one-page dashboard, `report.html`. Each test writes a night's ledger through the real
 * `Ledger`, in the receipts the crew writes, renders the page and reads it back with a small
 * strict parser: the page has to be well-formed before anything else is said about it.
 */
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import type { Ledger } from "../../src/ledger/ledger.ts";
import { dashboardHtml, safeUrl, timelineStrip } from "../../src/report/dashboard.ts";
import { shiftFacts, type ShiftFacts } from "../../src/report/facts.ts";
import { narrationOf, OUTCOME_LABEL, sentence, wentWrong } from "../../src/report/words.ts";
import type { Assessment, Candidate, GateReading, Job, JobOutcome, Receipt, TirionOutcome, Verdict } from "../../src/types.ts";
import { steppingClock, type SteppingClock } from "../helpers/fixtures.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const SHIFT = "2026-12-18-0214";
const MINUTE = 60_000;
const LAW = { merge: "auto", maxAttempts: 2, maxChangedFiles: 4, maxChangedLines: 120, maxJobsPerShift: 40 };

const MERGED = "tests green, SonarQube gate OK, merged";
const TESTS_RED = "the target's tests fail with this change";
const GATE_RED = "SonarQube quality gate is ERROR; the change adds 1 new SonarQube issue(s)";
const CREW_ERROR = "the crew hit an error: the staged change is not the change that was tested; refusing to commit it";

type Mode = "live" | "simulation";
type By = "agent" | "fallback";

/** What reaches a ledger from outside the crew's own code: names from the config, the agents' words, the hosts' addresses. */
interface Outside {
  readonly repo: string;
  readonly brain: string;
  /** The reason Counsel gives, the summary Tirion gives, the reason the Inspector gives. */
  readonly counsel: string;
  readonly tirion: string;
  readonly inspector: string;
  /** Where pull requests and SonarQube's analyses are said to live. */
  readonly github: string;
  readonly sonar: string;
}

const USUAL: Outside = {
  repo: "acme/web",
  brain: "tirion",
  counsel: "a mechanical fix on one line that does not change behaviour",
  tirion: "Replaced the loose comparison with a strict one.",
  inspector: "the receipts show what the change did to the tests and the gate",
  github: "https://github.com/acme/web",
  sonar: "https://sonarcloud.io/summary/new_code?id=acme_web"
};

/** A planned job, and the number its pull request gets if it comes to one. */
interface Planned extends Job {
  readonly pr: number;
}

/** How far an attempt got, and who answered for the agents: without `tests` no change was checked, without `gate` no pull request was opened. */
interface Evidence {
  readonly tests?: boolean;
  readonly gate?: GateReading["status"];
  readonly by?: By;
}

/** The verdict the Inspector gives on an attempt that ends in `outcome`; any other ending is a park. */
const DECISIONS: Readonly<Record<string, Verdict["decision"]>> = { merged: "merge", "pr-open": "merge", retry: "retry" };

const shaOf = (job: Planned): string => `${job.pr}${job.attempt}`.padEnd(40, "c0de");
const hashOf = (job: Planned): string => `${job.pr}${job.attempt}`.padEnd(64, "d1ff");

const scratches: Array<() => void> = [];
after(() => {
  for (const dispose of scratches) dispose();
});

/** A SonarQube finding as the sonar-debt scout hands it over. */
function finding(title: string, more: Partial<Candidate> = {}): Candidate {
  return { id: `sonar-debt:${title}`, chore: "sonar-debt", title, detail: `SonarQube issue: ${title}.`, files: ["src/digest.js"], ruleKey: "javascript:S1440", severity: "MINOR", issueType: "CODE_SMELL", effortMin: 5, line: 8, url: "https://sonarcloud.io/project/issues?id=acme_web&open=AZ1", changesCode: true, ...more };
}

/** An unlabelled GitHub issue as the triage scout hands it over. */
function issue(number: number, title: string): Candidate {
  return { id: `triage:#${number}`, chore: "triage", title: `Issue #${number}: ${title}`, detail: "It throws instead of returning an empty digest.", files: [], url: `https://github.com/acme/web/issues/${number}`, changesCode: false };
}

/**
 * One night's ledger, written through the real `Ledger` in the receipt kinds and data shapes the
 * crew writes. The shift opens with the night; every receipt is a minute after the one before.
 */
class Night {
  readonly clock: SteppingClock = steppingClock("2026-12-18T02:14:00", MINUTE);
  readonly ledger: Ledger;
  readonly opened: Receipt;
  readonly from: Outside;

  constructor(mode: Mode = "live", from: Partial<Outside> = {}) {
    const { ledger, dispose } = scratchLedger(SHIFT, this.clock);
    scratches.push(dispose);
    this.ledger = ledger;
    this.from = { ...USUAL, ...from };
    this.opened = ledger.note("foreman", "shift.opened", `shift opened on ${this.from.repo} for 8 h (crew pid 4100)`, { mode, repo: this.from.repo, hours: 8, brain: this.from.brain, chores: ["sonar-debt", "triage"], law: LAW, pid: 4100 });
  }

  facts(): ShiftFacts {
    return shiftFacts(this.ledger.all());
  }

  plan(candidate: Candidate): Planned {
    const pr = this.ledger.ofKind("job.planned").length + 1;
    const id = `${candidate.chore}-${pr}`;
    this.ledger.note("foreman", "job.planned", `planned: ${candidate.title}`, { candidate, branch: `alibi/${id}`, patrol: 1 }, id);
    return { id, candidate, attempt: 1, branch: `alibi/${id}`, feedback: "", pr };
  }

  dismiss(candidate: Candidate, ...reasons: string[]): void {
    this.ledger.note("law", "candidate.dismissed", `left for a person: ${candidate.title} (${reasons.join("; ")})`, { candidate, reasons });
  }

  start(job: Planned): Receipt {
    return this.about(job, "foreman", "job.started", `starting "${job.candidate.title}" (attempt ${job.attempt} of ${LAW.maxAttempts})`, { thread: `${job.id}-a${job.attempt}`, branch: job.branch });
  }

  /** The rest of an attempt after its start, in the receipts the job workflow writes, closed with `outcome`. */
  finish(job: Planned, outcome: JobOutcome | "retry", reason: string, got: Evidence = {}): Receipt {
    const by = got.by ?? "agent";
    if (job.candidate.changesCode) this.counsel(job, outcome !== "skipped", by);
    if (got.tests !== undefined) this.change(job, got.tests);
    if (got.gate !== undefined) this.submit(job, got.gate);
    if (got.tests !== undefined) this.verdict(job, DECISIONS[outcome] ?? "park", by);
    if (outcome === "merged") this.merge(job);
    const link = got.gate === undefined ? {} : { pr: job.pr, prUrl: this.pullRequestOf(job) };
    return this.about(job, "foreman", "job.closed", `${outcome}${outcome === "retry" ? " (another attempt follows)" : ""}: ${reason}`, { outcome, reason, ...link });
  }

  private pullRequestOf(job: Planned): string {
    return `${this.from.github}/pull/${job.pr}`;
  }

  private counsel(job: Planned, safe: boolean, by: By): void {
    const assessment: Assessment = { safe, risk: safe ? "low" : "medium", reason: this.from.counsel, brief: `Resolve this finding with the smallest possible change: ${job.candidate.title}.`, acceptance: ["the finding is gone", "the tests still pass"] };
    this.about(job, "counsel", "counsel.opinion", `${safe ? "safe" : "NOT safe"} to do unattended (${assessment.risk} risk): ${assessment.reason}`, { assessment, by });
  }

  /** Tirion's change, its size and what the target's tests say about it. */
  private change(job: Planned, ok: boolean): void {
    const ran: TirionOutcome = { ok: true, status: "success", exitCode: 0, sessionId: `sess_alibi-${SHIFT}-${job.id}-a${job.attempt}`, summary: this.from.tirion, durationMs: 42_000, modelSteps: 6, resumed: false };
    this.about(job, "tirion", "tirion.ran", `Tirion finished in 42s: ${ran.summary}`, { outcome: ran, via: "performed" });
    this.about(job, "inspector", "diff.measured", "change is 1 file(s), +3 -1", { diff: { files: job.candidate.files, added: 3, removed: 1, hash: hashOf(job) } });
    this.about(job, "inspector", "checks.ran", `tests ${ok ? "pass" : "FAIL"} (npm test, 12s)`, { result: { ok, command: "npm test", exitCode: ok ? 0 : 1, durationMs: 12_000, tail: "" }, hash: hashOf(job) });
  }

  /** The pull request that carries the tested change, and SonarQube's reading of it. */
  private submit(job: Planned, status: GateReading["status"]): void {
    const sha = shaOf(job);
    const reading: GateReading = { status, sha, conditions: [], newIssues: [], url: `${this.from.sonar}&pullRequest=${job.pr}` };
    this.about(job, "crew", "pr.submitted", `pull request #${job.pr} carries commit ${sha.slice(0, 7)}`, { pr: { number: job.pr, url: this.pullRequestOf(job), sha }, hash: hashOf(job) });
    this.about(job, "sonar", "gate.read", `SonarQube quality gate ${status} for ${sha.slice(0, 7)}`, { reading });
  }

  private verdict(job: Planned, decision: Verdict["decision"], by: By): void {
    const verdict: Verdict = { decision, reason: this.from.inspector, note: "" };
    this.about(job, "inspector", "inspector.verdict", `${decision}: ${verdict.reason}`, { verdict, by });
  }

  /** The law's ruling that allows the merge, and the merge. */
  private merge(job: Planned): void {
    const sha = shaOf(job);
    const key = `pr:merge:${job.pr}`;
    this.about(job, "law", "law.ruling", "merge allowed: every condition has a green receipt", { stage: "merge", allowed: true, reasons: [], sha });
    this.ledger.note("crew", "effect.intent", `about to: merge pull request #${job.pr} at ${sha.slice(0, 7)}`, { key }, job.id);
    this.ledger.note("crew", "effect.done", `done: merge pull request #${job.pr} at ${sha.slice(0, 7)}`, { key, via: "performed", result: { merged: true, sha } }, job.id);
  }

  attempt(job: Planned, outcome: JobOutcome, reason: string, got: Evidence = {}): Receipt {
    this.start(job);
    return this.finish(job, outcome, reason, got);
  }

  merged(job: Planned): Receipt {
    return this.attempt(job, "merged", MERGED, { tests: true, gate: "OK" });
  }

  /** An attempt that fails in a way worth another try. Returns the job as its next attempt sees it. */
  retry(job: Planned, reason: string, got: Evidence): Planned {
    this.start(job);
    this.finish(job, "retry", reason, got);
    return { ...job, attempt: job.attempt + 1, feedback: `What went wrong before: ${reason}.` };
  }

  /** The Clerk's proposal for an issue. A label outside the allowed list is dropped, and then nothing is applied. */
  label(job: Planned, labels: readonly string[], dropped: readonly string[] = []): Receipt {
    const reason = labels.length > 0 ? "it describes behaviour that is wrong" : `the Clerk proposed ${dropped.join(", ")}, which is not on the list of allowed labels`;
    this.start(job);
    this.about(job, "clerk", "clerk.proposal", labels.length > 0 ? `proposes ${labels.join(", ")}: ${reason}` : reason, { labels, reason, dropped, by: "agent" });
    return labels.length > 0 ? this.finish(job, "done", `labelled ${labels.join(", ")}`) : this.finish(job, "skipped", `${reason}; nothing was applied`);
  }

  /** The supervisor finds the crew dead and starts it again. */
  crash(): Receipt {
    return this.ledger.note("supervisor", "crash.detected", "the crew was killed (SIGKILL); starting it again (restart 1 of 20)", { code: null, signal: "SIGKILL", restart: 1 });
  }

  pause(): Receipt {
    return this.ledger.note("foreman", "shift.paused", "stopped on request (SIGTERM); start the crew again to carry on", { signal: "SIGTERM" });
  }

  restart(): Receipt {
    return this.ledger.note("foreman", "shift.resumed", "crew restarted (pid 4217); carrying on", { pid: 4217 });
  }

  /** A restarted crew goes back to a job, and Omega carries on at the step `node`. */
  resume(job: Planned, node: string): void {
    const thread = `${job.id}-a${job.attempt}`;
    this.about(job, "foreman", "job.resumed", `back on "${job.candidate.title}" after a restart; Omega continues from the last checkpoint`, { thread });
    this.ledger.note("omega", "step.started", `step ${node} started`, { node, thread, attempt: job.attempt }, job.id);
  }

  scoutFailed(chore: string, why: string): void {
    this.ledger.note("scout", "scout.failed", `the ${chore} scout could not look: ${why}`, { chore });
  }

  /** A patrol that found nothing new. */
  idlePatrol(): void {
    this.ledger.note("foreman", "plan.done", "patrol 1: nothing new to do", { patrol: 1, planned: 0, dismissed: 0 });
  }

  close(): Receipt {
    const jobs = this.ledger.ofKind("job.planned").length;
    const started = new Set(this.ledger.ofKind("job.started").map((receipt) => receipt.job)).size;
    return this.ledger.note("foreman", "shift.closed", `shift closed: ${started} of ${jobs} job(s) reached`, { jobs, notReached: jobs - started });
  }

  /** The narration the report workflow settled on: the Scribe's own, or the standard one. */
  narrate(by: By, lede: string, signoff: string): void {
    this.ledger.note("scribe", "scribe.narration", by === "agent" ? "narration by the Scribe" : "narration by the standard template", { lede, signoff, by });
  }

  private about(job: Planned, actor: string, kind: string, msg: string, data: Record<string, unknown> = {}): Receipt {
    return this.ledger.note(actor, kind, msg, { attempt: job.attempt, ...data }, job.id);
  }
}

/** Builds a night the first time it is asked for, and hands out the same one after that. */
function once<T>(build: () => T): () => T {
  let built: { readonly value: T } | undefined;
  return () => {
    built ??= { value: build() };
    return built.value;
  };
}

/** `HH:MM` as a receipt's own timestamp has it. */
const clock = (receipt: Receipt): string => receipt.ts.slice(11, 16);

interface Element {
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: Piece[];
}

/** An element, or a run of text with its entities resolved. */
type Piece = Element | string;

const isElement = (piece: Piece): piece is Element => typeof piece !== "string";

const ENTITIES: ReadonlyArray<readonly [string, string]> = [["amp;", "&"], ["lt;", "<"], ["gt;", ">"], ["quot;", '"'], ["apos;", "'"]];

/** Escaped text as a reader sees it. Fails on a `&` that does not start one of the five basic entities. */
function resolve(text: string): string {
  const [plain = "", ...escaped] = text.split("&");
  const resolved = escaped.map((rest) => {
    const entity = ENTITIES.find(([name]) => rest.startsWith(name));
    assert.ok(entity !== undefined, `&${rest.slice(0, 10)} does not start an entity this page should need`);
    return entity[1] + rest.slice(entity[0].length);
  });
  return plain + resolved.join("");
}

/** The attributes of a tag, each of which has to be written as name="value". */
function attributesOf(source: string): Record<string, string> {
  // Cut at the quotes, a well-formed list falls into names and values by turns, with nothing after the last value.
  const parts = source.split('"');
  assert.ok(parts.length % 2 === 1 && parts.at(-1)?.trim() === "", `attributes that are not written as name="value":${source}`);
  const pairs: Array<[string, string]> = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const name = (parts[index] ?? "").trim();
    assert.match(name, /^[\w:.-]+=$/, `attributes that are not written as name="value":${source}`);
    pairs.push([name.slice(0, -1), resolve(parts[index + 1] ?? "")]);
  }
  assert.equal(new Set(pairs.map(([name]) => name)).size, pairs.length, `an attribute is given twice in:${source}`);
  return Object.fromEntries(pairs);
}

/** One tag, read from what stands between its `<` and its `>`. Only `<meta>` stands alone without saying so. */
function tagOf(inside: string): { closing: boolean; empty: boolean; name: string; attrs: Record<string, string> } {
  const closing = inside.startsWith("/");
  const slashed = inside.endsWith("/");
  const body = inside.slice(closing ? 1 : 0, inside.length - (slashed ? 1 : 0));
  const name = /^[A-Za-z][\w:.-]*/.exec(body)?.[0];
  assert.ok(name !== undefined, `<${inside}> is not a tag`);
  return { closing, empty: slashed || name === "meta", name, attrs: attributesOf(body.slice(name.length)) };
}

/**
 * Markup as a tree. Stricter than a browser, on purpose: every tag is closed in turn, every
 * attribute is in double quotes, and no `<` or `&` is left bare. Text that was not escaped
 * properly cannot get through here unnoticed.
 */
function parse(markup: string): Element {
  assert.doesNotMatch(markup, /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/, "a control character");
  const document: Element = { name: "#document", attrs: {}, children: [] };
  const open = [document];
  const [lead = "", ...pieces] = markup.split("<");
  assert.equal(lead.trim(), "", "text before the first tag");
  for (const piece of pieces) {
    const end = piece.indexOf(">");
    assert.notEqual(end, -1, `a "<" that does not start a tag, before: ${piece.slice(0, 40)}`);
    const tag = tagOf(piece.slice(0, end));
    if (tag.closing) assert.equal(open.pop()?.name, tag.name, `</${tag.name}> closes another element`);
    else {
      const element: Element = { name: tag.name, attrs: tag.attrs, children: [] };
      (open.at(-1) ?? document).children.push(element);
      if (!tag.empty) open.push(element);
    }
    const inside = open.at(-1) ?? document;
    const text = piece.slice(end + 1);
    if (text !== "") inside.children.push(inside.name === "style" ? text : resolve(text));
  }
  assert.equal(open.length, 1, "an element was left open");
  const [root, ...others] = document.children;
  assert.ok(root !== undefined && isElement(root) && others.every((other) => !isElement(other) && other.trim() === ""), "markup has exactly one root element");
  return root;
}

const DOCTYPE = "<!DOCTYPE html>";

function parsePage(html: string): Element {
  assert.ok(html.startsWith(DOCTYPE), "the page starts with its doctype");
  return parse(html.slice(DOCTYPE.length));
}

/** Markup in reading order: every element, then its text and its children. The style sheet's text is left out. */
function* read(piece: Piece): Generator<Piece> {
  if (!isElement(piece)) {
    if (piece.trim() !== "") yield piece.trim();
    return;
  }
  yield piece;
  if (piece.name !== "style") for (const child of piece.children) yield* read(child);
}

const elementsIn = (pieces: Iterable<Piece>): Element[] => [...pieces].filter(isElement);
const wordsIn = (pieces: Iterable<Piece>): string[] => [...pieces].filter((piece): piece is string => !isElement(piece));
const within = (element: Element, name: string): Element[] => elementsIn(read(element)).filter((inner) => inner.name === name);
const textOf = (element: Element): string => wordsIn(read(element)).join(" ");

/** What stands under the `<h2>` that starts with `heading`, up to the next `<h2>`. An empty heading asks for the top of the page, above the first. */
function part(page: Element, heading: string): Piece[] {
  const isHeading = (piece: Piece): piece is Element => isElement(piece) && piece.name === "h2";
  const pieces = [...read(within(page, "body")[0] ?? page)];
  const opener = heading === "" ? pieces[0] : pieces.find((piece) => isHeading(piece) && textOf(piece).startsWith(heading));
  assert.ok(opener !== undefined && isElement(opener), `the page has no section "${heading}"`);
  const rest = pieces.slice(pieces.indexOf(opener) + (heading === "" ? 1 : [...read(opener)].length));
  const end = rest.findIndex(isHeading);
  return end === -1 ? rest : rest.slice(0, end);
}

const headingsOf = (page: Element): string[] => within(page, "h2").map(textOf);
const titlesIn = (pieces: Iterable<Piece>): string[] => elementsIn(pieces).filter((element) => element.name === "h3").map(textOf);

/** The card of one case: the `<article>` headed by its title. */
function cardOf(page: Element, candidate: Candidate): Element {
  const card = within(page, "article").find((article) => titlesIn(read(article)).includes(candidate.title));
  assert.ok(card !== undefined, `no card for "${candidate.title}"`);
  return card;
}

/** The figure shown with `label` among the tiles above the first section. */
function figure(page: Element, label: string): string | undefined {
  const words = wordsIn(part(page, ""));
  return words[words.indexOf(label) - 1];
}

/** Elements that run something or make a browser fetch something. */
const LOADS: ReadonlySet<string> = new Set(["script", "link", "img", "image", "picture", "source", "video", "audio", "track", "iframe", "frame", "object", "embed", "applet", "base", "form", "input", "button", "use", "foreignobject", "feimage", "animate", "set"]);

/** Fails if the page holds anything that runs, or anything a browser would fetch in order to show it. */
function assertSelfContained(page: Element): void {
  const elements = elementsIn(read(page));
  const ids = new Set(elements.map((element) => element.attrs.id));
  for (const element of elements) {
    assert.equal(LOADS.has(element.name.toLowerCase()), false, `<${element.name}> runs or loads something`);
    for (const [name, value] of Object.entries(element.attrs)) {
      assert.doesNotMatch(name, /^on|^src|^style$|^action$|^formaction$|^data$|^poster$|^background$|^ping$/i, `<${element.name}> has the attribute ${name}`);
      if (/href$/i.test(name)) {
        assert.equal(element.name, "a", `<${element.name}> has an address to load`);
        assert.match(value, /^https?:\/\/[^\s"'<>]+$/, "a link goes to a web page");
      }
      for (const [, target = ""] of value.matchAll(/url\(([^)]*)\)/g)) assert.ok(target.startsWith("#") && ids.has(target.slice(1)), `${name}="${value}" points outside the page`);
    }
    if (element.attrs["http-equiv"] !== undefined) assert.match(element.attrs.content ?? "", /^\d+$/, "the page may reload itself, not send the reader elsewhere");
  }
  for (const sheet of within(page, "style")) assert.doesNotMatch(sheet.children.join(""), /@import|@font-face|url\(|expression\(|javascript:/i, "the style sheet loads something");
}

const equality = finding("Strict equality should be used (src/digest.js:8)");
const logging = finding("Console logging should not be used (src/format.js:5)", { files: ["src/format.js"], ruleKey: "javascript:S106", effortMin: 10 });
const todo = finding("TODO tags should be handled (src/store.js:13)", { files: ["src/store.js"], ruleKey: "javascript:S1135", effortMin: 10 });
const unused = finding("Unused imports should be removed (src/store.js:2)", { files: ["src/store.js"], ruleKey: "javascript:S1128", effortMin: 2 });
const emptyCatch = finding("Empty blocks should be removed or filled (src/store.js:7)", { files: ["src/store.js"], ruleKey: "javascript:S108", severity: "MAJOR" });
const feedIssue = issue(101, "Digest crashes when the feed is empty");
const useless = finding("Useless assignments should be removed (src/schedule.js:4)", { files: ["src/schedule.js"], ruleKey: "javascript:S1854" });
const vars = finding("Variables should be declared with let or const (src/digest.js:5)", { ruleKey: "javascript:S3504", effortMin: 2 });
const complexity = finding("Cognitive Complexity of functions should not be too high (src/store.js:17)", { files: ["src/store.js"], ruleKey: "javascript:S3776", severity: "CRITICAL", effortMin: 45 });
const workflow = finding("Actions should be pinned to a commit (.github/workflows/ci.yml:9)", { files: [".github/workflows/ci.yml"], ruleKey: "githubactions:S7637" });

interface Busy {
  readonly night: Night;
  readonly facts: ShiftFacts;
  readonly page: Element;
  readonly closed: Receipt;
}

/**
 * A night with every kind of ending: two merges (one at the second attempt), a green pull request
 * left open, a parked case (after a retry), a refusal by Counsel, a labelled issue, a crew error
 * and a job that was never reached; two candidates left for a person; one kill between jobs.
 */
function busyNight(mode: Mode = "live"): Busy {
  const night = new Night(mode);
  const jobs = { equality: night.plan(equality), logging: night.plan(logging), todo: night.plan(todo), unused: night.plan(unused), emptyCatch: night.plan(emptyCatch), feedIssue: night.plan(feedIssue), useless: night.plan(useless), vars: night.plan(vars) };
  night.dismiss(complexity, "severity CRITICAL needs a person", "estimated effort 45 min is over the 30 min limit");
  night.dismiss(workflow, ".github/workflows/ci.yml is a protected path");
  night.merged(jobs.equality);
  night.merged(night.retry(jobs.logging, TESTS_RED, { tests: false }));
  night.crash();
  night.clock.advance(5 * MINUTE);
  night.restart();
  night.attempt(jobs.todo, "pr-open", "every check is green but merge of #3 was refused: head commit moved", { tests: true, gate: "OK" });
  night.attempt(night.retry(jobs.unused, GATE_RED, { tests: true, gate: "ERROR" }), "parked", TESTS_RED, { tests: false });
  night.attempt(jobs.emptyCatch, "skipped", `Counsel: ${night.from.counsel}`);
  night.label(jobs.feedIssue, ["bug"]);
  night.attempt(jobs.useless, "failed", CREW_ERROR);
  const closed = night.close();
  const facts = night.facts();
  return { night, facts, page: parsePage(dashboardHtml(facts)), closed };
}

const busy = once(busyNight);
const simulated = once(() => busyNight("simulation"));

/** A shift that opened, found nothing to do, and closed. */
const quiet = once(() => {
  const night = new Night();
  night.idlePatrol();
  night.close();
  return night.facts();
});

/** A night on which two jobs were planned and both were merged at the first attempt. */
const clean = once(() => {
  const night = new Night();
  for (const job of [equality, logging].map((candidate) => night.plan(candidate))) night.merged(job);
  night.close();
  return night.facts();
});

/** A night on which the law left every candidate for a person. */
const allDismissed = once(() => {
  const night = new Night();
  night.dismiss(complexity, "severity CRITICAL needs a person");
  night.dismiss(workflow, ".github/workflows/ci.yml is a protected path");
  night.close();
  return night.facts();
});

interface Open {
  readonly facts: ShiftFacts;
  readonly last: Receipt;
}

/** A shift that has not closed: one job merged, one being worked on, one waiting. */
const inProgress = once((): Open => {
  const night = new Night();
  const first = night.plan(equality);
  const second = night.plan(logging);
  night.plan(todo);
  night.merged(first);
  const last = night.start(second);
  return { facts: night.facts(), last };
});

describe("safeUrl", () => {
  test("keeps a web address as it is", () => {
    for (const url of ["https://github.com/acme/web/pull/7", "http://localhost:9000/dashboard?id=acme_web&pullRequest=7", "https://sonarcloud.io/project/issues?id=acme_web&open=AZ-1#top"]) assert.equal(safeUrl(url), url);
  });

  test("has nothing to give when there is no address", () => {
    assert.equal(safeUrl(undefined), "");
    assert.equal(safeUrl(""), "");
  });

  test("refuses anything that is not an http or https address", () => {
    const refused = ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "file:///etc/passwd", "ftp://files.example/report", "mailto:someone@mail.example", "//evil.example/x", "/acme/web/pull/7", "pull/7", "https:evil.example", "https://"];
    for (const url of refused) assert.equal(safeUrl(url), "", url);
  });

  test("refuses an address with white space, a quote or an angle bracket, which could end the attribute it is written into", () => {
    const refused = [`https://a.example/"onmouseover="alert(1)`, "https://a.example/'onmouseover='alert(1)", "https://a.example/<script>", "https://a.example/x>", "https://a.example/a b", " https://a.example/", "https://a.example/\n", "\tjavascript:alert(1)", "java\nscript:alert(1)", "https://a.example/\njavascript:alert(1)"];
    for (const url of refused) assert.equal(safeUrl(url), "", JSON.stringify(url));
  });
});

describe("timelineStrip", () => {
  /** The bars of the timeline: the rectangles that carry a tooltip. */
  const bars = (svg: Element): Element[] => within(svg, "rect").filter((rect) => within(rect, "title").length > 0);
  const timesIn = (svg: Element): string[] => within(svg, "text").map(textOf).filter((text) => /^\d\d:\d\d$/.test(text));
  const marksIn = (svg: Element): string[] => within(svg, "text").map(textOf).filter((text) => !/^\d\d:\d\d$/.test(text));

  test("is one well-formed SVG drawing that says what it shows", () => {
    const svg = parse(timelineStrip(busy().facts));
    assert.equal(svg.name, "svg");
    assert.equal(svg.attrs.xmlns, "http://www.w3.org/2000/svg");
    assert.match(svg.attrs.viewBox ?? "", /^0 0 \d+ \d+$/);
    assert.equal(svg.attrs.role, "img");
    assert.match(svg.attrs["aria-label"] ?? "", /timeline/i);
  });

  test("draws a bar for every job that was started, with a tooltip of the case and how it ended", () => {
    const tooltips = bars(parse(timelineStrip(busy().facts))).map(textOf);
    assert.deepEqual(tooltips, [
      `${equality.title}: ${OUTCOME_LABEL.merged}`,
      `${logging.title}: ${OUTCOME_LABEL.merged}`,
      `${todo.title}: ${OUTCOME_LABEL["pr-open"]}`,
      `${unused.title}: ${OUTCOME_LABEL.parked}`,
      `${emptyCatch.title}: ${OUTCOME_LABEL.skipped}`,
      `${feedIssue.title}: ${OUTCOME_LABEL.done}`,
      `${useless.title}: ${OUTCOME_LABEL.failed}`
    ]);
  });

  test("draws no bar for a job that was never started", () => {
    const tooltips = bars(parse(timelineStrip(busy().facts))).map(textOf);
    assert.equal(tooltips.some((tooltip) => tooltip.startsWith(vars.title)), false);
  });

  test("sets the bars from left to right in the order the jobs ran, inside the drawing", () => {
    const svg = parse(timelineStrip(busy().facts));
    const width = Number(svg.attrs.viewBox?.split(" ")[2]);
    const spans = bars(svg).map((bar) => ({ from: Number(bar.attrs.x), to: Number(bar.attrs.x) + Number(bar.attrs.width) }));
    for (const span of spans) assert.ok(span.from >= 0 && span.to <= width && span.to > span.from, JSON.stringify(span));
    assert.deepEqual(spans.map((span) => span.from), spans.map((span) => span.from).sort((a, b) => a - b));
  });

  test("runs from the time the shift opened to the time it closed", () => {
    const { night, facts, closed } = busy();
    const times = timesIn(parse(timelineStrip(facts)));
    assert.equal(times[0], clock(night.opened));
    assert.equal(times.at(-1), clock(closed));
  });

  test("runs up to the last receipt while the shift is still open", () => {
    const { facts, last } = inProgress();
    const svg = parse(timelineStrip(facts));
    assert.equal(timesIn(svg).at(-1), clock(last));
    assert.deepEqual(bars(svg).map(textOf), [`${equality.title}: ${OUTCOME_LABEL.merged}`, `${logging.title}: ${OUTCOME_LABEL["in-flight"]}`]);
  });

  test("marks where the crew was killed", () => {
    assert.deepEqual(marksIn(parse(timelineStrip(busy().facts))), ["killed"]);
  });

  test("marks a stop on request as a stop, not as a kill", () => {
    const night = new Night();
    night.merged(night.plan(equality));
    night.pause();
    night.restart();
    night.close();
    assert.deepEqual(marksIn(parse(timelineStrip(night.facts()))), ["stopped"]);
  });

  test("has no marks on a night without interruptions", () => {
    assert.deepEqual(marksIn(parse(timelineStrip(clean()))), []);
  });

  test("is an empty line, still well-formed, for a shift with no jobs", () => {
    const svg = parse(timelineStrip(quiet()));
    assert.deepEqual(bars(svg), []);
    assert.ok(timesIn(svg).length >= 2);
  });

  test("shows a hostile title as the text of a tooltip", () => {
    const payload = `"><script>alert(1)</script>`;
    const night = new Night();
    night.attempt(night.plan(finding(payload)), "parked", TESTS_RED, { tests: false });
    night.close();
    const svg = parse(timelineStrip(night.facts()));
    assertSelfContained(svg);
    assert.deepEqual(bars(svg).map(textOf), [`${payload}: ${OUTCOME_LABEL.parked}`]);
  });
});

describe("dashboardHtml", () => {
  describe("the page", () => {
    test("is a complete, well-formed HTML document in English", () => {
      const { page } = busy();
      assert.equal(page.name, "html");
      assert.equal(page.attrs.lang, "en");
      assert.deepEqual(elementsIn(page.children).map((element) => element.name), ["head", "body"]);
      assert.ok(within(page, "meta").some((meta) => meta.attrs.charset?.toLowerCase() === "utf-8"));
    });

    test("is titled with the repository", () => {
      const { page, night } = busy();
      assert.ok(within(page, "title").some((title) => textOf(title).includes(night.from.repo)));
      assert.deepEqual(within(page, "h1").map(textOf), [night.from.repo]);
    });

    test("is self-contained: nothing that runs, nothing fetched from anywhere, links only to web pages", () => {
      for (const facts of [busy().facts, simulated().facts, quiet(), clean(), allDismissed(), inProgress().facts]) assertSelfContained(parsePage(dashboardHtml(facts)));
    });

    test("names the shift, its hours and the number of receipts under the headline", () => {
      const { page, night, facts, closed } = busy();
      const intro = wordsIn(part(page, "")).join(" ");
      for (const expected of [SHIFT, clock(night.opened), clock(closed), `${facts.receipts} receipts`]) assert.ok(intro.includes(expected), `${expected} is missing from: ${intro}`);
    });

    test("is the same page every time for the same ledger", () => {
      const { night } = busy();
      assert.equal(dashboardHtml(night.facts()), dashboardHtml(night.facts()));
    });
  });

  describe("simulation", () => {
    test("says at the very top that a simulated shift is a simulation and not a real run", () => {
      const [first = ""] = wordsIn(part(simulated().page, ""));
      assert.match(first, /^SIMULATION\b/);
      assert.match(first, /not a real run/);
    });

    test("does not speak of a simulation on the page of a live shift", () => {
      assert.doesNotMatch(textOf(busy().page), /simulation/i);
    });
  });

  describe("the narration", () => {
    const scribed = (mode: Mode): Element => {
      const night = new Night(mode);
      night.close();
      night.narrate("agent", "The office was dark. Nobody called.", "That is the report.");
      return parsePage(dashboardHtml(night.facts()));
    };

    test("quotes the standard narration and says it is the standard one when the ledger has no other", () => {
      const { page, facts } = busy();
      assert.deepEqual(within(page, "blockquote").map(textOf), [narrationOf(facts).lede]);
      assert.match(wordsIn(part(page, "")).join(" "), /Standard narration/);
    });

    test("quotes the Scribe and says a model wrote it and that its numbers were checked", () => {
      const page = scribed("live");
      assert.deepEqual(within(page, "blockquote").map(textOf), ["The office was dark. Nobody called."]);
      const intro = wordsIn(part(page, "")).join(" ");
      assert.match(intro, /Narration by the Scribe, a model/);
      assert.match(intro, /checked against the ledger/);
    });

    test("says the Scribe was a scripted stand-in when the shift was a simulation", () => {
      const intro = wordsIn(part(scribed("simulation"), "")).join(" ");
      assert.match(intro, /Narration by the Scribe/);
      assert.match(intro, /stand-in/);
      assert.doesNotMatch(intro, /a model/);
    });

    test("says the standard narration was used when the Scribe's own was not", () => {
      const night = new Night();
      night.close();
      night.narrate("fallback", "A night.", "The end.");
      const intro = wordsIn(part(parsePage(dashboardHtml(night.facts())), "")).join(" ");
      assert.match(intro, /Standard narration/);
      assert.doesNotMatch(intro, /Narration by the Scribe/);
    });

    test("ends with the narration's signoff and the model the agents thought with", () => {
      const { page, facts, night } = busy();
      const [footer] = within(page, "footer");
      assert.ok(footer !== undefined);
      assert.ok(textOf(footer).includes(narrationOf(facts).signoff));
      assert.ok(textOf(footer).includes(`model: ${night.from.brain}`));
    });
  });

  describe("the figures", () => {
    test("show what was merged, what waits, what is parked, what was left for a person, the interruptions and the debt paid off", () => {
      const { page } = busy();
      // Parked counts the crew's own failure too; left for a person counts Counsel's refusal and the law's dismissals.
      const figures = Object.fromEntries(["merged", "green, waiting for you", "parked with evidence", "left for a person", "interruptions survived", "minutes of debt paid off"].map((label) => [label, figure(page, label)]));
      assert.deepEqual(figures, { merged: "2", "green, waiting for you": "1", "parked with evidence": "2", "left for a person": "3", "interruptions survived": "1", "minutes of debt paid off": "15" });
    });

    test("are all zero for a shift with nothing to do", () => {
      const page = parsePage(dashboardHtml(quiet()));
      for (const label of ["merged", "green, waiting for you", "parked with evidence", "left for a person", "interruptions survived", "minutes of debt paid off"]) assert.equal(figure(page, label), "0", label);
    });
  });

  describe("what went wrong", () => {
    test("is listed before the cases, one item for each line of wentWrong", () => {
      const { page, facts } = busy();
      const headings = headingsOf(page);
      assert.ok(headings.indexOf("What went wrong") < headings.findIndex((heading) => heading.startsWith("On your desk")));
      assert.deepEqual(elementsIn(part(page, "What went wrong")).filter((element) => element.name === "li").map(textOf), wentWrong(facts));
    });

    test("is said to be nothing on a quiet night, with a reminder to check the receipts anyway", () => {
      for (const facts of [quiet(), clean(), allDismissed()]) {
        const wrong = part(parsePage(dashboardHtml(facts)), "What went wrong");
        assert.match(wordsIn(wrong).join(" "), /^Nothing went wrong\. Check the receipts/);
        assert.equal(elementsIn(wrong).some((element) => element.name === "li"), false);
      }
    });
  });

  describe("the drawings", () => {
    test("are the night on one line and the comic strip, both set into the page itself", () => {
      const labels = within(busy().page, "svg").map((svg) => svg.attrs["aria-label"] ?? "");
      assert.equal(labels.length, 2);
      assert.match(labels[0] ?? "", /timeline/i);
      assert.match(labels[1] ?? "", /comic strip/i);
    });

    test("do not share an id with each other or with the page", () => {
      const ids = elementsIn(read(busy().page)).map((element) => element.attrs.id).filter((id) => id !== undefined);
      assert.equal(new Set(ids).size, ids.length);
    });
  });

  describe("the cases", () => {
    test("that need a person come before the ones that closed clean", () => {
      const headings = headingsOf(busy().page);
      const desk = headings.findIndex((heading) => heading.startsWith("On your desk"));
      const closedClean = headings.findIndex((heading) => heading.startsWith("Closed clean"));
      assert.ok(desk !== -1 && closedClean !== -1 && desk < closedClean, headings.join(" | "));
    });

    test("on the desk are the ones that were not merged or done, in the order they were planned", () => {
      assert.deepEqual(titlesIn(part(busy().page, "On your desk")), [todo, unused, emptyCatch, useless, vars].map((candidate) => candidate.title));
    });

    test("that closed clean are the merged ones and the labelled issue", () => {
      assert.deepEqual(titlesIn(part(busy().page, "Closed clean")), [equality, logging, feedIssue].map((candidate) => candidate.title));
    });

    test("are counted in the heading of each group", () => {
      const headings = headingsOf(busy().page);
      assert.ok(headings.includes("On your desk (5)"), headings.join(" | "));
      assert.ok(headings.includes("Closed clean (3)"), headings.join(" | "));
    });

    test("have no desk group when every case closed clean, and no clean group when none did", () => {
      assert.equal(headingsOf(parsePage(dashboardHtml(clean()))).some((heading) => heading.startsWith("On your desk")), false);
      const night = new Night();
      night.attempt(night.plan(equality), "parked", TESTS_RED, { tests: false });
      night.close();
      assert.equal(headingsOf(parsePage(dashboardHtml(night.facts()))).some((heading) => heading.startsWith("Closed clean")), false);
    });

    test("are said to be none when no jobs were planned", () => {
      for (const facts of [quiet(), allDismissed()]) {
        const page = parsePage(dashboardHtml(facts));
        assert.deepEqual(wordsIn(part(page, "Cases")).slice(0, 1), ["No jobs were planned."]);
        assert.deepEqual(within(page, "article"), []);
      }
    });
  });

  describe("a case's card", () => {
    test("is stamped with how the case ended", () => {
      const { page } = busy();
      const stamps: ReadonlyArray<[Candidate, string]> = [[equality, OUTCOME_LABEL.merged], [todo, OUTCOME_LABEL["pr-open"]], [unused, OUTCOME_LABEL.parked], [emptyCatch, OUTCOME_LABEL.skipped], [feedIssue, OUTCOME_LABEL.done], [useless, OUTCOME_LABEL.failed], [vars, OUTCOME_LABEL["not-reached"]]];
      for (const [candidate, label] of stamps) assert.ok(wordsIn(read(cardOf(page, candidate))).includes(label), `${candidate.title} is not stamped "${label}"`);
    });

    test("says which chore it was, which rule and which file", () => {
      const where = textOf(cardOf(busy().page, logging));
      for (const expected of ["sonar-debt", "javascript:S106", "src/format.js"]) assert.ok(where.includes(expected), expected);
    });

    test("shows the evidence: the tests, the quality gate, the size of the change and the debt it carried", () => {
      const words = wordsIn(read(cardOf(busy().page, equality)));
      for (const expected of ["tests pass", "SonarQube gate OK", "+3 -1 in 1 file", "5 min of debt"]) assert.ok(words.includes(expected), `${expected} is missing from: ${words.join(" | ")}`);
      assert.equal(words.some((word) => /attempts/.test(word)), false);
    });

    test("shows failing tests as failing and counts the attempts", () => {
      const words = wordsIn(read(cardOf(busy().page, unused)));
      assert.ok(words.includes("tests fail"), words.join(" | "));
      assert.ok(words.includes("2 attempts"), words.join(" | "));
    });

    test("gives the reason a case is on the desk, as a sentence", () => {
      const { page } = busy();
      assert.ok(wordsIn(read(cardOf(page, unused))).includes(sentence(TESTS_RED)));
      assert.ok(wordsIn(read(cardOf(page, useless))).includes(sentence(CREW_ERROR)));
    });

    test("quotes what Counsel and the Inspector said", () => {
      const { page, night } = busy();
      const text = textOf(cardOf(page, unused));
      assert.ok(text.includes(`Counsel: ${sentence(night.from.counsel)}`), text);
      assert.ok(text.includes(`Inspector: park. ${sentence(night.from.inspector)}`), text);
    });

    test("says when a deterministic default stood in for an agent's answer, and only then", () => {
      const night = new Night();
      night.attempt(night.plan(equality), "parked", TESTS_RED, { tests: false, by: "fallback" });
      night.close();
      const defaults = (card: Element): number => textOf(card).match(/deterministic default/g)?.length ?? 0;
      assert.equal(defaults(cardOf(parsePage(dashboardHtml(night.facts())), equality)), 2);
      assert.equal(defaults(cardOf(busy().page, unused)), 0);
    });

    test("links to the pull request, the SonarQube analysis and the original finding", () => {
      const { page, night } = busy();
      const links = within(cardOf(page, todo), "a");
      assert.deepEqual(links.map((link) => link.attrs.href), [`${night.from.github}/pull/3`, `${night.from.sonar}&pullRequest=3`, todo.url]);
      assert.match(textOf(links[0] ?? page), /#3\b/);
      for (const link of links) assert.match(link.attrs.rel ?? "", /noopener/);
    });

    test("has no link to a pull request when the case never had one", () => {
      const links = within(cardOf(busy().page, emptyCatch), "a");
      assert.deepEqual(links.map((link) => link.attrs.href), [emptyCatch.url]);
    });

    test("keeps every receipt of the case in a list that can be opened: when, who and what", () => {
      const { page, facts } = busy();
      const timeline = facts.cases.find((file) => file.title === unused.title)?.timeline ?? [];
      const card = cardOf(page, unused);
      const [details] = within(card, "details");
      assert.ok(details !== undefined && timeline.length > 0);
      assert.match(textOf(within(details, "summary")[0] ?? page), new RegExp(`\\b${timeline.length} receipts\\b`));
      assert.deepEqual(within(details, "li").map(textOf), timeline.map((entry) => `${entry.ts.slice(11, 16)} ${entry.actor} ${entry.msg}`));
    });
  });

  describe("what was left for a person", () => {
    test("is listed with every reason", () => {
      const items = elementsIn(part(busy().page, "Left for a person")).filter((element) => element.name === "li").map(textOf);
      assert.equal(items.length, 2);
      for (const expected of [complexity.title, "severity CRITICAL needs a person; estimated effort 45 min is over the 30 min limit"]) assert.ok(items[0]?.includes(expected), items[0]);
      for (const expected of [workflow.title, ".github/workflows/ci.yml is a protected path"]) assert.ok(items[1]?.includes(expected), items[1]);
    });

    test("is still listed when it is all there was", () => {
      const page = parsePage(dashboardHtml(allDismissed()));
      assert.equal(elementsIn(part(page, "Left for a person")).filter((element) => element.name === "li").length, 2);
    });

    test("has no section when nothing was dismissed", () => {
      assert.equal(headingsOf(parsePage(dashboardHtml(clean()))).includes("Left for a person"), false);
    });
  });

  describe("whether the report can be trusted", () => {
    const TRUST = "Can you trust this report?";
    const checksIn = (page: Element): string[] => elementsIn(part(page, TRUST)).filter((element) => element.name === "li").map(textOf);

    test("is the last section, and shows every audit check with its result", () => {
      const { page, facts } = busy();
      assert.equal(headingsOf(page).at(-1), TRUST);
      const checks = checksIn(page);
      assert.equal(checks.length, facts.audit.length);
      facts.audit.forEach((check, index) => {
        assert.match(checks[index] ?? "", /^PASS\b/);
        assert.ok(checks[index]?.includes(check.name) && checks[index]?.includes(check.detail), checks[index]);
      });
    });

    test("shows a failed check as failed", () => {
      const night = new Night();
      const job = night.plan(equality);
      night.merged(job);
      night.finish(job, "parked", "closed a second time");
      night.close();
      const facts = night.facts();
      const checks = checksIn(parsePage(dashboardHtml(facts)));
      assert.deepEqual(checks.map((check) => check.slice(0, 4)), facts.audit.map((check) => (check.ok ? "PASS" : "FAIL")));
      assert.ok(checks.some((check) => check.startsWith("FAIL")));
    });

    test("tells the reader how to check for themselves and what the ledger was sealed with", () => {
      const { page, night, facts } = busy();
      const trust = part(page, TRUST);
      const seal = night.ledger.last()?.hash.slice(0, 16) ?? "?";
      assert.ok(elementsIn(trust).some((element) => element.name === "code" && textOf(element) === `alibi verify ${SHIFT} --seal ${seal}`), "the command to run carries the seal");
      const text = wordsIn(trust).join(" ");
      assert.ok(text.includes(`receipt ${facts.receipts}`), text);
      assert.ok(text.includes(night.ledger.last()?.hash.slice(0, 16) ?? "?"), text);
    });
  });

  describe("a shift that is still in progress", () => {
    test("is said to be still open, with the time of its last receipt", () => {
      const { facts, last } = inProgress();
      const intro = wordsIn(part(parsePage(dashboardHtml(facts)), "")).join(" ");
      assert.match(intro, /still open/);
      assert.ok(intro.includes(`Last receipt at ${clock(last)}`), intro);
    });

    test("reloads itself, so the page can be left open while the crew works", () => {
      const refresh = within(parsePage(dashboardHtml(inProgress().facts)), "meta").filter((meta) => meta.attrs["http-equiv"] === "refresh");
      assert.equal(refresh.length, 1);
      assert.match(refresh[0]?.attrs.content ?? "", /^\d+$/);
    });

    test("shows the job being worked on as in flight and the one behind it as not reached", () => {
      const page = parsePage(dashboardHtml(inProgress().facts));
      assert.ok(wordsIn(read(cardOf(page, logging))).includes(OUTCOME_LABEL["in-flight"]));
      assert.ok(wordsIn(read(cardOf(page, todo))).includes(OUTCOME_LABEL["not-reached"]));
      assert.deepEqual(titlesIn(part(page, "Closed clean")), [equality.title]);
    });

    test("is not said of a shift that has closed, whose page does not reload", () => {
      const { page } = busy();
      assert.doesNotMatch(textOf(page), /still open/);
      assert.deepEqual(within(page, "meta").filter((meta) => meta.attrs["http-equiv"] !== undefined), []);
    });
  });

  describe("a shift with nothing to do", () => {
    test("still gets a whole page: the patrols, an empty timeline, the strip and the audit", () => {
      const page = parsePage(dashboardHtml(quiet()));
      assert.deepEqual(headingsOf(page), ["What went wrong", "The night on one line", "The strip", "Cases", "Can you trust this report?"]);
      assert.match(textOf(within(page, "footer")[0] ?? page), /Patrols: 1\b/);
    });
  });

  describe("hostile text", () => {
    const ORDINARY = "An ordinary sentence";

    /**
     * A night on which everything that comes from outside the crew's own code reads `text`: the
     * repository's name, the finding, the issue, the file, the rule, every reason, every word of
     * every agent, the label the Clerk makes up, the error a scout meets and the Scribe's narration.
     */
    function nightOf(text: string): Element {
      const night = new Night("live", { repo: text, brain: text, counsel: text, tirion: text, inspector: text });
      const job = night.plan(finding(text, { files: [text], ruleKey: text }));
      night.start(job);
      night.crash();
      night.restart();
      night.resume(job, "checks");
      night.finish(job, "retry", text, { tests: true, gate: "ERROR" });
      night.attempt({ ...job, attempt: 2 }, "parked", text, { tests: false });
      night.label(night.plan(issue(7, text)), [], [text]);
      night.dismiss(finding(text), text);
      night.scoutFailed("deps", text);
      night.close();
      night.narrate("agent", text, text);
      return parsePage(dashboardHtml(night.facts()));
    }

    /** How many elements of each kind a page has. The lines of the strip's captions are left out: they depend on how long the words are. */
    function census(page: Element): Record<string, number> {
      const count: Record<string, number> = {};
      for (const element of elementsIn(read(page))) if (element.name !== "tspan") count[element.name] = (count[element.name] ?? 0) + 1;
      return count;
    }

    const attributeNames = (page: Element): Set<string> => new Set(elementsIn(read(page)).flatMap((element) => Object.keys(element.attrs)));
    const ordinary = once(() => nightOf(ORDINARY));

    for (const payload of [`<script>alert(1)</script>`, `"><img src=x onerror=alert(1)>`, `</h3></article><svg onload="alert(1)">&lt;`]) {
      describe(`when everything from outside reads ${payload}`, () => {
        const hostile = once(() => nightOf(payload));

        test("the page is still well-formed and self-contained", () => {
          assertSelfContained(hostile());
        });

        test("the page has exactly the elements and attributes it has for ordinary text", () => {
          assert.deepEqual(census(hostile()), census(ordinary()));
          assert.deepEqual(attributeNames(hostile()), attributeNames(ordinary()));
        });

        test("the text is shown as it was written: as the headline, the case's title, its place and its reason", () => {
          const page = hostile();
          assert.deepEqual(within(page, "h1").map(textOf), [payload]);
          const [card] = within(page, "article");
          assert.ok(card !== undefined);
          assert.deepEqual(titlesIn(read(card)), [payload]);
          const words = wordsIn(read(card));
          assert.ok(words.includes(`sonar-debt · ${payload} · ${payload}`), words.join(" | "));
          assert.ok(words.includes(sentence(payload)), words.join(" | "));
        });

        test("the agents' words are shown as they were written: Counsel's, the Inspector's, Tirion's and the Scribe's", () => {
          const page = hostile();
          const [card] = within(page, "article");
          assert.ok(card !== undefined);
          const text = textOf(card);
          assert.ok(text.includes(`Counsel: ${sentence(payload)}`), text);
          assert.ok(text.includes(`Inspector: park. ${sentence(payload)}`), text);
          assert.ok(text.includes(`Tirion finished in 42s: ${payload}`), text);
          assert.deepEqual(within(page, "blockquote").map(textOf), [payload]);
          assert.ok(textOf(within(page, "footer")[0] ?? page).includes(payload));
        });

        test("what went wrong and what was left for a person are shown as they were written", () => {
          const page = hostile();
          const wrong = elementsIn(part(page, "What went wrong")).filter((element) => element.name === "li").map(textOf);
          assert.ok(wrong.some((line) => line.startsWith(`${payload}: ${OUTCOME_LABEL.parked}. `)), wrong.join(" | "));
          assert.ok(wrong.some((line) => line.includes(`the Clerk proposed the label ${payload}`)), wrong.join(" | "));
          assert.ok(wrong.some((line) => line.includes(`scout could not look: ${payload}`)), wrong.join(" | "));
          assert.ok(wrong.some((line) => line.includes(`It picked up at step checks of "${payload}"`)), wrong.join(" | "));
          const left = elementsIn(part(page, "Left for a person")).filter((element) => element.name === "li").map(textOf);
          assert.equal(left.length, 1);
          assert.ok(left[0]?.startsWith(payload) && left[0]?.endsWith(payload), left[0]);
        });
      });
    }

    test("an address that is not a web address never becomes a link", () => {
      const night = new Night("live", { github: "javascript:alert(1)//", sonar: "data:text/html,<script>alert(1)</script>" });
      const candidate = finding("Strict equality should be used", { url: "javascript:alert(document.domain)" });
      night.attempt(night.plan(candidate), "pr-open", "every check is green; left for a person", { tests: true, gate: "OK" });
      night.close();
      const page = parsePage(dashboardHtml(night.facts()));
      assertSelfContained(page);
      assert.deepEqual(within(page, "a"), []);
      for (const element of elementsIn(read(page))) for (const value of Object.values(element.attrs)) assert.doesNotMatch(value, /javascript:|data:/i);
    });

    test("an address that tries to end its attribute and start a tag never becomes a link", () => {
      const breakout = `https://sonar.example/"><img src=x onerror=alert(1)>`;
      const night = new Night("live", { github: breakout, sonar: `https://sonar.example/' onmouseover='alert(1)` });
      night.attempt(night.plan(finding("Strict equality should be used", { url: breakout })), "pr-open", "every check is green; left for a person", { tests: true, gate: "OK" });
      night.close();
      const page = parsePage(dashboardHtml(night.facts()));
      assertSelfContained(page);
      assert.deepEqual(within(page, "a"), []);
    });
  });
});
