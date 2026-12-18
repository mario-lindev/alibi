/**
 * The comic strip: last night in four panels, drawn as SVG from the shift's facts. Each test
 * writes a night's ledger through the real `Ledger`, in the receipts the crew writes, draws the
 * strip and reads it back with a small strict XML reader.
 */
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import type { Ledger } from "../../src/ledger/ledger.ts";
import { comicStrip, escapeXml, wrapText } from "../../src/report/comic.ts";
import { shiftFacts, type ShiftFacts } from "../../src/report/facts.ts";
import type { Candidate, GateReading, Job, JobOutcome, Receipt } from "../../src/types.ts";
import { steppingClock, type SteppingClock } from "../helpers/fixtures.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const REPO = "acme/web";
const SHIFT = "2026-12-18-0214";
const MINUTE = 60_000;
const LAW = { merge: "auto", maxAttempts: 2, maxChangedFiles: 4, maxChangedLines: 120, maxJobsPerShift: 40 };

const MERGED = "tests green, SonarQube gate OK, merged";
const TESTS_RED = "the target's tests fail with this change";

type Mode = "live" | "simulation";

/** A planned job, and the number its pull request gets if it comes to one. */
interface Planned extends Job {
  readonly pr: number;
}

/** How far an attempt got: without `tests` no change was checked, without `gate` no pull request was opened. */
interface Evidence {
  readonly tests?: boolean;
  readonly gate?: GateReading["status"];
}

const scratches: Array<() => void> = [];
after(() => {
  for (const dispose of scratches) dispose();
});

/** A SonarQube finding as the sonar-debt scout hands it over. */
function finding(title: string): Candidate {
  return { id: `sonar-debt:${title}`, chore: "sonar-debt", title, detail: `SonarQube issue: ${title}.`, files: ["src/digest.js"], ruleKey: "javascript:S1440", severity: "MINOR", issueType: "CODE_SMELL", effortMin: 5, line: 8, url: "https://sonarcloud.io/project/issues?id=acme_web&open=AZ1", changesCode: true };
}

/**
 * One night's ledger, written through the real `Ledger` in the receipt kinds and data shapes the
 * crew writes. The shift opens with the night; every receipt is a minute after the one before.
 */
class Night {
  readonly clock: SteppingClock = steppingClock("2026-12-18T02:14:00", MINUTE);
  readonly ledger: Ledger;
  readonly opened: Receipt;

  constructor(mode: Mode = "live") {
    const { ledger, dispose } = scratchLedger(SHIFT, this.clock);
    scratches.push(dispose);
    this.ledger = ledger;
    this.opened = ledger.note("foreman", "shift.opened", `shift opened on ${REPO} for 8 h (crew pid 4100)`, { mode, repo: REPO, hours: 8, brain: "tirion", chores: ["sonar-debt"], law: LAW, pid: 4100 });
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
  finish(job: Planned, outcome: JobOutcome, reason: string, got: Evidence = {}): Receipt {
    const sha = `${job.pr}${job.attempt}`.padEnd(40, "c0de");
    const hash = `${job.pr}${job.attempt}`.padEnd(64, "d1ff");
    const pr = { number: job.pr, url: `https://github.com/${REPO}/pull/${job.pr}` };
    if (got.tests !== undefined) {
      this.about(job, "inspector", "diff.measured", "change is 1 file(s), +3 -1", { diff: { files: job.candidate.files, added: 3, removed: 1, hash } });
      this.about(job, "inspector", "checks.ran", `tests ${got.tests ? "pass" : "FAIL"} (npm test, 12s)`, { result: { ok: got.tests, command: "npm test", exitCode: got.tests ? 0 : 1, durationMs: 12_000, tail: "" }, hash });
    }
    if (got.gate !== undefined) {
      const reading: GateReading = { status: got.gate, sha, conditions: [], newIssues: [], url: `https://sonarcloud.io/summary/new_code?id=acme_web&pullRequest=${pr.number}` };
      this.about(job, "crew", "pr.submitted", `pull request #${pr.number} carries commit ${sha.slice(0, 7)}`, { pr: { ...pr, sha }, hash });
      this.about(job, "sonar", "gate.read", `SonarQube quality gate ${got.gate} for ${sha.slice(0, 7)}`, { reading });
    }
    if (outcome === "merged") {
      const key = `pr:merge:${pr.number}`;
      this.about(job, "inspector", "inspector.verdict", "merge: every check is green", { verdict: { decision: "merge", reason: "every check is green" }, by: "agent" });
      this.about(job, "law", "law.ruling", "merge allowed: every condition has a green receipt", { stage: "merge", allowed: true, reasons: [], sha });
      this.ledger.note("crew", "effect.intent", `about to: merge pull request #${pr.number} at ${sha.slice(0, 7)}`, { key }, job.id);
      this.ledger.note("crew", "effect.done", `done: merge pull request #${pr.number} at ${sha.slice(0, 7)}`, { key, via: "performed", result: { merged: true, sha } }, job.id);
    }
    const link = got.gate === undefined ? {} : { pr: pr.number, prUrl: pr.url };
    return this.about(job, "foreman", "job.closed", `${outcome}: ${reason}`, { outcome, reason, ...link });
  }

  attempt(job: Planned, outcome: JobOutcome, reason: string, got: Evidence = {}): Receipt {
    this.start(job);
    return this.finish(job, outcome, reason, got);
  }

  merged(job: Planned): Receipt {
    return this.attempt(job, "merged", MERGED, { tests: true, gate: "OK" });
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

  close(): Receipt {
    const jobs = this.ledger.ofKind("job.planned").length;
    const started = new Set(this.ledger.ofKind("job.started").map((receipt) => receipt.job)).size;
    return this.ledger.note("foreman", "shift.closed", `shift closed: ${started} of ${jobs} job(s) reached`, { jobs, notReached: jobs - started });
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
  readonly children: Element[];
  /** The element's own text, entities resolved. */
  text: string;
}

const ENTITIES: ReadonlyArray<readonly [string, string]> = [["amp;", "&"], ["lt;", "<"], ["gt;", ">"], ["quot;", '"'], ["apos;", "'"]];

/** Escaped text as a reader sees it. Fails on a `&` that does not start one of XML's own entities. */
function resolve(text: string): string {
  const [plain = "", ...escaped] = text.split("&");
  const resolved = escaped.map((rest) => {
    const entity = ENTITIES.find(([name]) => rest.startsWith(name));
    assert.ok(entity !== undefined, `&${rest.slice(0, 10)} does not start one of XML's entities`);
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

/** One tag, read from what stands between its `<` and its `>`. */
function tagOf(inside: string): { closing: boolean; empty: boolean; name: string; attrs: Record<string, string> } {
  const closing = inside.startsWith("/");
  const empty = inside.endsWith("/");
  const body = inside.slice(closing ? 1 : 0, inside.length - (empty ? 1 : 0));
  const name = /^[A-Za-z][\w:.-]*/.exec(body)?.[0];
  assert.ok(name !== undefined, `<${inside}> is not a tag`);
  return { closing, empty, name, attrs: attributesOf(body.slice(name.length)) };
}

/**
 * `xml` as a tree of elements. Fails where an XML parser would: a tag left open or closed out of
 * turn, an attribute without double quotes, a bare `<` or `&`, a control character, a second root.
 */
function parseXml(xml: string): Element {
  assert.doesNotMatch(xml, /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/, "a control character that XML does not allow");
  const document: Element = { name: "#document", attrs: {}, children: [], text: "" };
  const open = [document];
  const [lead = "", ...pieces] = xml.split("<");
  document.text += lead;
  for (const piece of pieces) {
    const end = piece.indexOf(">");
    assert.notEqual(end, -1, `a "<" that does not start a tag, before: ${piece.slice(0, 40)}`);
    const tag = tagOf(piece.slice(0, end));
    if (tag.closing) assert.equal(open.pop()?.name, tag.name, `</${tag.name}> closes another element`);
    else {
      const element: Element = { name: tag.name, attrs: tag.attrs, children: [], text: "" };
      (open.at(-1) ?? document).children.push(element);
      if (!tag.empty) open.push(element);
    }
    (open.at(-1) ?? document).text += resolve(piece.slice(end + 1));
  }
  assert.equal(open.length, 1, "an element was left open");
  const [root, ...others] = document.children;
  assert.ok(root !== undefined && others.length === 0 && document.text.trim() === "", "a document has exactly one root element");
  return root;
}

function* walk(element: Element): Generator<Element> {
  yield element;
  for (const child of element.children) yield* walk(child);
}

/** What a `<text>` element says. Lines set as `<tspan>`s are joined by a space. */
const said = (text: Element): string => [text.text, ...text.children.map((line) => line.text)].filter((part) => part !== "").join(" ");

interface Strip {
  readonly svg: Element;
  /** The four captions under the panels, left to right. */
  readonly captions: string[];
  /** The words drawn inside the panels and around them: counts, stamps, the watermark. */
  readonly labels: string[];
}

function draw(facts: ShiftFacts): Strip {
  const svg = parseXml(comicStrip(facts));
  const texts = [...walk(svg)].filter((element) => element.name === "text");
  return {
    svg,
    captions: texts.filter((text) => text.children.length > 0).map(said),
    labels: texts.filter((text) => text.children.length === 0).map(said)
  };
}

const SHAPES: ReadonlySet<string> = new Set(["svg", "g", "rect", "circle", "path", "text", "tspan", "clipPath"]);

/** Fails if the drawing holds anything that could run a script or fetch a resource. */
function assertInert(svg: Element): void {
  const elements = [...walk(svg)];
  const ids = new Set(elements.map((element) => element.attrs.id));
  for (const element of elements) {
    assert.ok(SHAPES.has(element.name), `<${element.name}> is neither a shape, a group nor text`);
    for (const [name, value] of Object.entries(element.attrs)) {
      assert.doesNotMatch(name, /^on|href$|^src$|^style$/i, `<${element.name}> has the attribute ${name}`);
      for (const [, target = ""] of value.matchAll(/url\(([^)]*)\)/g)) assert.ok(target.startsWith("#") && ids.has(target.slice(1)), `${name}="${value}" points outside the drawing`);
    }
  }
}

const equality = finding("Strict equality (digest.js:8)");
const logging = finding("Console logging (format.js:5)");
const todo = finding("TODO tags (store.js:13)");
const complexity = finding("Cognitive Complexity too high (store.js:17)");

/** Two merges and a green pull request left open, one candidate left for a person, no trouble at all. */
const calm = once(() => {
  const night = new Night();
  const first = night.plan(equality);
  const second = night.plan(logging);
  const third = night.plan(todo);
  night.dismiss(complexity, "severity CRITICAL needs a person");
  night.merged(first);
  night.merged(second);
  night.attempt(third, "pr-open", "every check is green but merge of #3 was refused: head commit moved", { tests: true, gate: "OK" });
  night.close();
  return night;
});

/** One merge, and two cases that would not crack. */
const stuck = once(() => {
  const night = new Night();
  const first = night.plan(equality);
  const second = night.plan(logging);
  const third = night.plan(todo);
  night.merged(first);
  night.attempt(second, "parked", TESTS_RED, { tests: false });
  night.attempt(third, "failed", "the crew hit an error: git worktree add failed");
  night.close();
  return night.facts();
});

/** A shift that opened, found nothing to do, and closed. */
const quiet = once(() => {
  const night = new Night();
  night.ledger.note("foreman", "plan.done", "patrol 1: nothing new to do", { patrol: 1, planned: 0, dismissed: 0 });
  night.close();
  return night.facts();
});

interface Killed {
  readonly facts: ShiftFacts;
  /** The last receipt before the crew was killed, and the first after it came back. */
  readonly dark: Receipt;
  readonly back: Receipt;
}

/** The crew is killed in the middle of a job, comes back and merges it. Another case is parked. */
const killed = once((): Killed => {
  const night = new Night();
  const first = night.plan(equality);
  const second = night.plan(logging);
  const dark = night.start(first);
  night.crash();
  night.clock.advance(5 * MINUTE);
  const back = night.restart();
  night.resume(first, "checks");
  night.finish(first, "merged", MERGED, { tests: true, gate: "OK" });
  night.attempt(second, "parked", TESTS_RED, { tests: false });
  night.close();
  return { facts: night.facts(), dark, back };
});

describe("escapeXml", () => {
  test("escapes the characters that would open a tag, start an entity or end an attribute", () => {
    assert.equal(escapeXml(`<a href="x">Tom & Jerry</a>`), "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&lt;/a&gt;");
  });

  test("escapes text that already looks escaped, so it is shown the way it was written", () => {
    assert.equal(escapeXml("&lt;b&gt;"), "&amp;lt;b&amp;gt;");
  });

  test("leaves text without such characters alone", () => {
    assert.equal(escapeXml("Strict equality should be used (src/digest.js:8)"), "Strict equality should be used (src/digest.js:8)");
    assert.equal(escapeXml(""), "");
  });

  test("gives back the original text when the escaped text is read as XML", () => {
    const hostile = `"><img src=x onerror=alert(1)> & </text><script>alert('1')</script>`;
    assert.equal(resolve(escapeXml(hostile)), hostile);
    assert.doesNotMatch(escapeXml(hostile), /[<>"]/);
  });
});

describe("wrapText", () => {
  const text = "The team went home and left eight cases on the desk for the night crew";

  test("breaks a text at its spaces into lines no longer than the width", () => {
    const lines = wrapText(text, 20, 10);
    assert.ok(lines.length > 1);
    for (const line of lines) assert.ok(line.length <= 20, `"${line}" is longer than 20`);
    assert.equal(lines.join(" "), text);
  });

  test("puts as many words on a line as will fit", () => {
    assert.deepEqual(wrapText("aa bb cc dd ee", 5), ["aa bb", "cc dd", "ee"]);
    assert.deepEqual(wrapText("aa bb cc dd ee", 8), ["aa bb cc", "dd ee"]);
  });

  test("keeps a text that fits on one line", () => {
    assert.deepEqual(wrapText("No trouble.", 38), ["No trouble."]);
  });

  test("counts any run of white space between words as one space", () => {
    assert.deepEqual(wrapText("one  two\n three\tfour", 40), ["one two three four"]);
  });

  test("has no lines for an empty text", () => {
    assert.deepEqual(wrapText("", 38), []);
  });

  test("cuts a text that needs more lines than it may have, and marks the cut", () => {
    const lines = wrapText(text, 20, 2);
    assert.equal(lines.length, 2);
    assert.equal(lines[0], "The team went home");
    assert.match(lines[1] ?? "", /^and left eight.*…$/);
    for (const line of lines) assert.ok(line.length <= 20, `"${line}" is longer than 20`);
  });

  test("does not mark a text that just fits in the lines it may have", () => {
    assert.deepEqual(wrapText("aa bb cc dd", 5, 2), ["aa bb", "cc dd"]);
  });

  test("allows five lines when it is not told how many", () => {
    const lines = wrapText("one two six ten elf may", 3);
    assert.equal(lines.length, 5);
    assert.deepEqual(lines.slice(0, 4), ["one", "two", "six", "ten"]);
    assert.match(lines[4] ?? "", /…$/);
  });
});

describe("comicStrip", () => {
  test("is one well-formed SVG document", () => {
    const { svg } = draw(calm().facts());
    assert.equal(svg.name, "svg");
    assert.equal(svg.attrs.xmlns, "http://www.w3.org/2000/svg");
    assert.match(svg.attrs.viewBox ?? "", /^0 0 \d+ \d+$/);
  });

  test("says what it is to someone who cannot see it", () => {
    const { svg } = draw(calm().facts());
    assert.equal(svg.attrs.role, "img");
    assert.match(svg.attrs["aria-label"] ?? "", /comic strip/i);
  });

  test("has four panels, each with a caption", () => {
    for (const facts of [calm().facts(), stuck(), quiet(), killed().facts]) {
      const { captions } = draw(facts);
      assert.equal(captions.length, 4);
      for (const caption of captions) assert.notEqual(caption.trim(), "");
    }
  });

  test("stands alone: shapes and text only, nothing that runs or is fetched", () => {
    assertInert(draw(calm().facts()).svg);
  });

  test("uses every id once, so the strip can be set into a page", () => {
    const ids = [...walk(draw(calm().facts()).svg)].map((element) => element.attrs.id).filter((id) => id !== undefined);
    assert.ok(ids.length > 0);
    assert.equal(new Set(ids).size, ids.length);
  });

  test("draws the same strip every time for the same ledger", () => {
    const night = calm();
    assert.equal(comicStrip(night.facts()), comicStrip(night.facts()));
  });

  describe("the first panel, the desk at night", () => {
    test("gives the time the shift opened, the cases on the desk and the candidates the law kept off it", () => {
      const night = calm();
      const { captions, labels } = draw(night.facts());
      assert.ok(captions[0]?.startsWith(`${clock(night.opened)}. `), captions[0]);
      assert.match(captions[0] ?? "", /\b3 cases on the desk, 1 more\b/);
      assert.ok(labels.includes("3 on the desk"), labels.join(" | "));
    });

    test("speaks of one case in the singular", () => {
      const night = new Night();
      night.merged(night.plan(equality));
      night.close();
      assert.match(draw(night.facts()).captions[0] ?? "", /\b1 case on the desk\b/);
    });

    test("shows an empty desk when nothing was planned", () => {
      const { captions, labels } = draw(quiet());
      assert.match(captions[0] ?? "", /\b0 cases on the desk, 0 more\b/);
      assert.ok(labels.includes("0 on the desk"), labels.join(" | "));
    });

    test("counts only dismissed candidates when the law left every one for a person", () => {
      const night = new Night();
      night.dismiss(complexity, "severity CRITICAL needs a person");
      night.dismiss(todo, "src/store.js is a protected path");
      night.close();
      assert.match(draw(night.facts()).captions[0] ?? "", /\b0 cases on the desk, 2 more\b/);
    });
  });

  describe("the second panel, the work", () => {
    test("counts what was merged and what waits for a signature", () => {
      const { captions, labels } = draw(calm().facts());
      assert.match(captions[1] ?? "", /\b2 merged, 1 waiting\b/);
      assert.ok(labels.includes("merged"), labels.join(" | "));
      assert.ok(labels.includes("1 waiting for you"), labels.join(" | "));
    });

    test("says that nothing was merged when nothing passed every check", () => {
      const night = new Night();
      night.attempt(night.plan(equality), "parked", TESTS_RED, { tests: false });
      night.close();
      const { captions, labels } = draw(night.facts());
      assert.match(captions[1] ?? "", /nothing was merged/i);
      assert.equal(labels.some((label) => /waiting for you/.test(label)), false);
    });

    test("says that nothing was merged on a night with nothing to do", () => {
      assert.match(draw(quiet()).captions[1] ?? "", /nothing was merged/i);
    });
  });

  describe("the third panel, the trouble", () => {
    const TROUBLE = /KILL -9|LIGHTS OUT|PARKED/;

    test("says there was no trouble on a night without any", () => {
      for (const facts of [calm().facts(), quiet()]) {
        const { captions, labels } = draw(facts);
        assert.match(captions[2] ?? "", /^No trouble\./);
        assert.equal(labels.some((label) => TROUBLE.test(label)), false, labels.join(" | "));
      }
    });

    test("names the first case that would not crack and why, and counts the stuck ones", () => {
      const { captions, labels } = draw(stuck());
      assert.ok(captions[2]?.includes(`${logging.title}. ${TESTS_RED}`), captions[2]);
      assert.ok(labels.includes("PARKED"), labels.join(" | "));
      assert.ok(labels.includes("2 left on your desk"), labels.join(" | "));
      assert.doesNotMatch(captions[2] ?? "", /No trouble/);
    });

    test("shows a pulled plug when the crew was killed: when it went dark, when it was back and where it picked up", () => {
      const { facts, dark, back } = killed();
      const { captions, labels } = draw(facts);
      assert.ok(labels.includes("KILL -9"), labels.join(" | "));
      assert.ok(captions[2]?.startsWith(`${clock(dark)}. `), captions[2]);
      assert.match(captions[2] ?? "", /pulled the plug/);
      assert.ok(captions[2]?.includes(`Back at ${clock(back)}`), captions[2]);
      assert.ok(captions[2]?.includes(`picked up at step checks of "${equality.title}"`), captions[2]);
    });

    test("gives the panel to the pulled plug even when a case is stuck as well", () => {
      const { labels } = draw(killed().facts);
      assert.equal(labels.includes("PARKED"), false, labels.join(" | "));
    });

    test("shows the lights going out, not a kill, when the crew was asked to stop", () => {
      const night = new Night();
      night.merged(night.plan(equality));
      night.pause();
      const back = night.restart();
      night.close();
      const { captions, labels } = draw(night.facts());
      assert.ok(labels.includes("LIGHTS OUT"), labels.join(" | "));
      assert.equal(labels.includes("KILL -9"), false);
      assert.match(captions[2] ?? "", /told us to stop/);
      assert.ok(captions[2]?.includes(`Back at ${clock(back)}`), captions[2]);
      assert.match(captions[2] ?? "", /next thing in the queue/);
    });

    test("says how often it happened when the crew was interrupted more than once", () => {
      const night = new Night();
      night.merged(night.plan(equality));
      night.crash();
      night.restart();
      night.pause();
      night.restart();
      night.close();
      const { captions, labels } = draw(night.facts());
      assert.ok(labels.includes("KILL -9"), labels.join(" | "));
      assert.match(captions[2] ?? "", /\b2 times\b/);
    });
  });

  describe("the fourth panel, the morning", () => {
    test("counts the receipts and stamps the chain as intact when the audit holds", () => {
      const facts = calm().facts();
      const { captions, labels } = draw(facts);
      assert.ok(labels.includes(`${facts.receipts} receipts`), labels.join(" | "));
      assert.ok(labels.includes("CHAIN INTACT"), labels.join(" | "));
      assert.ok(captions[3]?.includes(`${facts.receipts} receipts`), captions[3]);
      assert.match(captions[3] ?? "", /alibi verify/);
    });

    test("stamps the chain as broken and tells the reader not to trust the strip when a receipt was changed", () => {
      const receipts = calm().ledger.all().map((receipt) => (receipt.seq === 5 ? { ...receipt, data: { ...receipt.data, msg: "nothing to see here" } } : receipt));
      const { captions, labels } = draw(shiftFacts(receipts));
      assert.ok(labels.includes("CHAIN BROKEN"), labels.join(" | "));
      assert.equal(labels.includes("CHAIN INTACT"), false);
      assert.match(captions[3] ?? "", /do not trust/i);
      assert.doesNotMatch(captions[3] ?? "", /alibi verify|every one chained/);
    });
  });

  describe("simulation", () => {
    const simulated = once(() => {
      const night = new Night("simulation");
      night.merged(night.plan(equality));
      night.close();
      return night.facts();
    });
    const height = (strip: Strip): number => Number(strip.svg.attrs.viewBox?.split(" ")[3]);

    test("is watermarked as a simulation that is not a real run", () => {
      const marks = draw(simulated()).labels.filter((label) => /SIMULATION/.test(label));
      assert.equal(marks.length, 1);
      assert.match(marks[0] ?? "", /NOT A REAL RUN/);
    });

    test("has no watermark on a live shift", () => {
      assert.doesNotMatch(comicStrip(calm().facts()), /simulation/i);
    });

    test("makes room for the watermark under the panels", () => {
      assert.ok(height(draw(simulated())) > height(draw(calm().facts())));
    });
  });

  describe("a shift that is still in progress", () => {
    test("is drawn from the receipts so far", () => {
      const night = new Night();
      const first = night.plan(equality);
      const second = night.plan(logging);
      night.plan(todo);
      night.merged(first);
      night.start(second);
      const facts = night.facts();
      const { captions, labels, svg } = draw(facts);
      assertInert(svg);
      assert.equal(captions.length, 4);
      assert.match(captions[0] ?? "", /\b3 cases on the desk\b/);
      assert.match(captions[1] ?? "", /\b1 merged\b/);
      assert.ok(labels.includes(`${facts.receipts} receipts`), labels.join(" | "));
    });
  });

  describe("hostile text", () => {
    const payloads = [`<script>alert(1)</script>`, `"><img src=x onerror=alert(1)>`, `</tspan></text></g></svg><svg onload="alert(1)">`, `Tom & Jerry &lt;b&gt; &#x3C;`];

    for (const payload of payloads) {
      test(`draws a title and a reason of ${payload} as text, not as markup`, () => {
        const night = new Night();
        night.attempt(night.plan(finding(payload)), "parked", payload);
        night.close();
        const { svg, captions } = draw(night.facts());
        assertInert(svg);
        assert.equal(captions.length, 4);
        assert.ok(captions[2]?.includes(`${payload}. ${payload}`), captions[2]);
      });
    }

    test("draws a hostile title as text in the place the crew picked up after a kill", () => {
      const payload = `<script>alert(1)</script>`;
      const night = new Night();
      const job = night.plan(finding(payload));
      night.start(job);
      night.crash();
      night.restart();
      night.resume(job, "checks");
      const { svg, captions } = draw(night.facts());
      assertInert(svg);
      assert.ok(captions[2]?.includes(`step checks of "${payload}"`), captions[2]);
    });
  });
});
