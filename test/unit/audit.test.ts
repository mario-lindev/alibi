/**
 * The audit behind `alibi verify`: five checks on a shift's ledger.
 *
 * Every ledger here is written through a real `Ledger`, so its hashes are real, and read back from
 * disk the way `alibi verify` reads it. The starting point is the story an honest crew writes; a
 * test bends one thing in that story and says which checks must notice.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { audit, auditPassed, isFinished, sealCheck, type AuditCheck } from "../../src/ledger/audit.ts";
import { readLedger, receiptHash } from "../../src/ledger/ledger.ts";
import type { AttemptOutcome, CheckResult, GateReading, Receipt, ReceiptDraft } from "../../src/types.ts";
import { scratchLedger } from "../helpers/ledger.ts";

type Data = Readonly<Record<string, unknown>>;
type Story = readonly ReceiptDraft[];
type Match = (draft: ReceiptDraft) => boolean;

/** One attempt at one job: the facts its receipts have to agree on. */
interface Attempt {
  readonly job: string;
  readonly attempt: number;
  readonly branch: string;
  readonly pr: number;
  /** The commit this attempt pushed to the pull request. */
  readonly sha: string;
  /** The fingerprint of the change the tests ran on. */
  readonly hash: string;
}

const FIRST: Attempt = { job: "sq-1", attempt: 1, branch: "alibi/s1481-ab12cd34", pr: 7, sha: "a".repeat(40), hash: "1".repeat(64) };
/** The same job tried again: a new commit with a new fingerprint on the same pull request. */
const RETRY: Attempt = { ...FIRST, attempt: 2, sha: "b".repeat(40), hash: "2".repeat(64) };
/** Another job of the same night. */
const OTHER: Attempt = { job: "sq-2", attempt: 1, branch: "alibi/s1128-cd34ef56", pr: 8, sha: "c".repeat(40), hash: "3".repeat(64) };
/** A commit and a fingerprint that belong to nothing the crew did. */
const STRAY_SHA = "f".repeat(40);
const STRAY_HASH = "9".repeat(64);

// --- The receipts a crew writes, one at a time ------------------------------------------------

const receipt = (actor: string, kind: string, data: Data, job?: string): ReceiptDraft => ({ actor, kind, data, ...(job === undefined ? {} : { job }) });

/** A receipt about a job, stamped with the attempt it belongs to, the way the crew's steps write them. */
const about = (of: Attempt, actor: string, kind: string, data: Data = {}): ReceiptDraft => receipt(actor, kind, { attempt: of.attempt, ...data }, of.job);

const intent = (of: Attempt, key: string): ReceiptDraft => receipt("crew", "effect.intent", { key }, of.job);
const done = (of: Attempt, key: string, result: unknown, via = "performed"): ReceiptDraft => receipt("crew", "effect.done", { key, via, result }, of.job);
const replayed = (of: Attempt, key: string): ReceiptDraft => receipt("crew", "effect.replayed", { key }, of.job);

const commitKey = (of: Attempt): string => `commit:${of.job}:a${of.attempt}`;
const pushKey = (of: Attempt): string => `push:${of.job}:a${of.attempt}`;
const openKey = (of: Attempt): string => `pr:open:${of.branch}`;
const mergeKey = (of: Attempt): string => `pr:merge:${of.pr}`;
const prUrl = (of: Attempt): string => `https://github.example/acme/paperboy/pull/${of.pr}`;

function planned(of: Attempt): ReceiptDraft {
  const candidate = { id: `sonar-debt:${of.job}`, chore: "sonar-debt", title: `Unused import (${of.job})`, detail: "", files: ["src/format.js"], changesCode: true };
  return receipt("foreman", "job.planned", { candidate, branch: of.branch, patrol: 1 }, of.job);
}

const started = (of: Attempt): ReceiptDraft => about(of, "foreman", "job.started", { branch: of.branch });

function testsRan(of: Attempt, ok = true, hash = of.hash): ReceiptDraft {
  const result: CheckResult = { ok, command: "npm test", exitCode: ok ? 0 : 1, durationMs: 4200, tail: ok ? "# pass 12" : "# fail 1" };
  return about(of, "inspector", "checks.ran", { result, hash });
}

const submitted = (of: Attempt, hash = of.hash): ReceiptDraft => about(of, "crew", "pr.submitted", { pr: { number: of.pr, url: prUrl(of), sha: of.sha }, hash });

function gateRead(of: Attempt, status: GateReading["status"] = "OK", sha = of.sha): ReceiptDraft {
  const reading: GateReading = { status, sha, conditions: [], newIssues: [] };
  return about(of, "sonar", "gate.read", { reading });
}

const lawOn = (of: Attempt, stage: "admit" | "diff", allowed = true): ReceiptDraft => about(of, "law", "law.ruling", { stage, allowed, reasons: [] });
const lawOnMerge = (of: Attempt, allowed = true, sha = of.sha): ReceiptDraft => about(of, "law", "law.ruling", { stage: "merge", allowed, reasons: allowed ? [] : ["a person merges"], sha });

/** The Inspector's verdict on the attempt, written just before the law rules on the merge. */
const verdictOn = (of: Attempt, decision: "merge" | "retry" | "park" = "merge"): ReceiptDraft => about(of, "inspector", "inspector.verdict", { verdict: { decision, reason: "every check is green" }, by: "agent" });

const mergeDone = (of: Attempt, via = "performed"): ReceiptDraft => done(of, mergeKey(of), { merged: true, sha: of.sha }, via);

const closed = (of: Attempt, outcome: AttemptOutcome): ReceiptDraft => about(of, "foreman", "job.closed", { outcome, reason: `the attempt ended ${outcome}` });

// --- Bending a story --------------------------------------------------------------------------

const ofKind = (kind: string): Match => (draft) => draft.kind === kind;
const doneWith = (key: string): Match => (draft) => draft.kind === "effect.done" && draft.data.key === key;
/** The law's ruling on the merge, not its earlier rulings on admitting the job or on the diff. */
const mergeRuling: Match = (draft) => draft.kind === "law.ruling" && draft.data.stage === "merge";

function bend(story: Story, match: Match, replace: (draft: ReceiptDraft) => ReceiptDraft[]): ReceiptDraft[] {
  assert.ok(story.some(match), "the story has no receipt to bend");
  return story.flatMap((draft) => (match(draft) ? replace(draft) : [draft]));
}

/** The story without the receipts that match. */
const without = (story: Story, match: Match): ReceiptDraft[] => bend(story, match, () => []);
/** The story with each matching receipt swapped for the receipts given. */
const swapping = (story: Story, match: Match, ...replacement: ReceiptDraft[]): ReceiptDraft[] => bend(story, match, () => replacement);
/** The story with the receipts given added right after each matching one. */
const following = (story: Story, match: Match, ...extra: ReceiptDraft[]): ReceiptDraft[] => bend(story, match, (draft) => [draft, ...extra]);
/** The story with each matching receipt written twice. */
const doubling = (story: Story, match: Match): ReceiptDraft[] => bend(story, match, (draft) => [draft, draft]);

// --- The stories an honest crew writes --------------------------------------------------------

/** What an honest crew writes while it works one attempt, up to the law's ruling on merging it. */
function worked(of: Attempt): ReceiptDraft[] {
  // The pull request is opened once; a later attempt finds that effect done and pushes to it.
  const opening = of.attempt === 1 ? [intent(of, openKey(of)), done(of, openKey(of), { number: of.pr, url: prUrl(of) })] : [replayed(of, openKey(of))];
  return [
    started(of),
    lawOn(of, "admit"),
    lawOn(of, "diff"),
    testsRan(of),
    intent(of, commitKey(of)),
    done(of, commitKey(of), of.sha),
    intent(of, pushKey(of)),
    done(of, pushKey(of), of.sha),
    ...opening,
    submitted(of),
    gateRead(of),
    verdictOn(of),
    lawOnMerge(of)
  ];
}

/** An attempt whose commit the gate turned down, so that the law refused to merge it. */
const workedRed = (of: Attempt): ReceiptDraft[] => swapping(swapping(worked(of), ofKind("gate.read"), gateRead(of, "ERROR")), mergeRuling, lawOnMerge(of, false));

const merged = (of: Attempt): ReceiptDraft[] => [intent(of, mergeKey(of)), mergeDone(of)];

/** One job from planning to merge, at its first attempt. */
const mergedJob = (of: Attempt): ReceiptDraft[] => [planned(of), ...worked(of), ...merged(of), closed(of, "merged")];

/** One job whose change is committed and green but waits for a person: the law leaves the merge to them. */
const waitingJob = (of: Attempt): ReceiptDraft[] => [planned(of), ...swapping(worked(of), mergeRuling, lawOnMerge(of, false)), closed(of, "pr-open")];

/** One job that ended without a commit. */
function endedJob(job: string, outcome: AttemptOutcome): ReceiptDraft[] {
  const of = { ...FIRST, job };
  return [planned(of), started(of), closed(of, outcome)];
}

/** A whole night around the receipts of its jobs: opened, closed and reported. */
const night = (...work: ReceiptDraft[]): ReceiptDraft[] => [
  receipt("foreman", "shift.opened", { repo: "acme/paperboy", hours: 6 }),
  ...work,
  receipt("foreman", "shift.closed", {}),
  receipt("scribe", "report.written", {})
];

/** A night with one job, merged at its first attempt: nothing for the audit to find. */
const HONEST: Story = night(...mergedJob(FIRST));
/** A night with one job whose pull request waits for a person: a commit, but no merge. */
const WAITING: Story = night(...waitingJob(FIRST));

// --- Running the audit ------------------------------------------------------------------------

/**
 * Writes the story through a real ledger and returns what `alibi verify` would read from disk.
 * `doctor` rewrites the stored receipts first, as someone editing the file would.
 */
function record(story: Story, doctor?: (stored: Receipt[]) => Receipt[]): Receipt[] {
  const { ledger, dir, dispose } = scratchLedger();
  try {
    for (const draft of story) ledger.append(draft);
    if (doctor !== undefined) writeFileSync(join(dir, "ledger.jsonl"), doctor(readLedger(dir)).map((stored) => `${JSON.stringify(stored)}\n`).join(""));
    return readLedger(dir);
  } finally {
    dispose();
  }
}

/** A doctoring that overwrites data of the stored receipts of one kind and leaves their hashes alone. */
const rewriting = (kind: string, data: Data) => (stored: Receipt[]): Receipt[] => stored.map((item) => (item.kind === kind ? { ...item, data: { ...item.data, ...data } } : item));

/** An edited receipt with its hash worked out afresh, as a careful forger would leave it. */
function resealed(edited: Receipt): Receipt {
  const { hash: stale, ...rest } = edited;
  const hash = receiptHash(rest);
  assert.notEqual(hash, stale, "the receipt was not edited, so there is nothing to reseal");
  return { ...rest, hash };
}

/** The number of the one stored receipt of this kind. */
function seqOf(receipts: readonly Receipt[], kind: string): number {
  const [found, ...more] = receipts.filter((stored) => stored.kind === kind);
  assert.ok(found !== undefined && more.length === 0, `expected exactly one ${kind} receipt`);
  return found.seq;
}

/** The audit's checks by what they are about, in the order the audit documents and reports them. */
const CHECKS = ["chain", "effects", "merges", "tested", "endings"] as const;
type CheckId = (typeof CHECKS)[number];
type Findings = Readonly<Record<CheckId, AuditCheck>>;

function examine(receipts: readonly Receipt[]): Findings {
  const [chain, effects, merges, tested, endings, ...more] = audit(receipts);
  assert.ok(chain !== undefined && effects !== undefined && merges !== undefined && tested !== undefined && endings !== undefined && more.length === 0, "the audit runs exactly five checks");
  return { chain, effects, merges, tested, endings };
}

/** Asserts that exactly the checks named fail on this ledger, and hands back all five findings for a closer look. */
function assertFails(receipts: readonly Receipt[], ...expected: CheckId[]): Findings {
  const findings = examine(receipts);
  assert.deepEqual(CHECKS.filter((id) => !findings[id].ok), expected, JSON.stringify(findings, null, 2));
  assert.equal(auditPassed(audit(receipts)), expected.length === 0);
  return findings;
}

/** Asserts that the ledger passes all five checks, and hands back their findings. */
const assertPasses = (receipts: readonly Receipt[]): Findings => assertFails(receipts);

/** The words a failed merge check must use for each kind of missing backing; the sentences may change. */
const WHY = { tests: /test/i, gate: /gate/i, law: /law/i, pullRequest: /pull request/i, change: /change/i };

// --- The tests --------------------------------------------------------------------------------

describe("an honest night", () => {
  test("passes all five checks", () => {
    assertPasses(record(HONEST));
  });

  test("is checked for the chain, repeated effects, backed merges, tested commits and endings, in that order", () => {
    const names = audit(record(HONEST)).map((check) => check.name);
    const subjects = [/chain/i, /side effect/i, /merge/i, /tested/i, /ending/i];
    assert.equal(names.length, subjects.length);
    subjects.forEach((subject, index) => assert.match(names.at(index) ?? "", subject));
  });

  test("has every check say how much it looked at", () => {
    const receipts = record(HONEST);
    const findings = assertPasses(receipts);
    assert.match(findings.chain.detail, new RegExp(`\\b${receipts.length} receipt`));
    assert.ok(findings.chain.detail.includes(receipts.at(-1)?.hash.slice(0, 8) ?? "no receipts"), "the chain check names the head of the chain");
    assert.match(findings.effects.detail, /\b4 side effect/);
    assert.match(findings.merges.detail, /\b1 merge/);
    assert.match(findings.tested.detail, /\b1 commit/);
    assert.match(findings.endings.detail, /\b1 job/);
  });

  test("passes with jobs that ended every other way, none of which needs backing for a merge", () => {
    const others = (["skipped", "parked", "done", "failed"] as const).flatMap((outcome, index) => endedJob(`job-${index + 3}`, outcome));
    const findings = assertPasses(record(night(...mergedJob(FIRST), ...waitingJob(OTHER), ...others)));
    assert.match(findings.merges.detail, /\b1 merge/);
    assert.match(findings.tested.detail, /\b2 commit/);
    assert.match(findings.endings.detail, /\b6 job/);
  });

  test("passes when a job was retried and merged at its second attempt", () => {
    const story = night(planned(FIRST), ...workedRed(FIRST), closed(FIRST, "retry"), ...worked(RETRY), ...merged(RETRY), closed(RETRY, "merged"));
    const findings = assertPasses(record(story));
    assert.match(findings.tested.detail, /\b2 commit/);
    assert.match(findings.endings.detail, /\b1 closed/);
  });

  test("passes when the retry arrived at the same commit and it was the second attempt that turned green", () => {
    const again: Attempt = { ...FIRST, attempt: 2 };
    const story = night(planned(FIRST), ...workedRed(FIRST), closed(FIRST, "retry"), ...worked(again), ...merged(again), closed(again, "merged"));
    assertPasses(record(story));
  });

  test("passes when a restart left a refused repeat and effects found in place, and counts them", () => {
    const pushFound = swapping(HONEST, doneWith(pushKey(FIRST)), replayed(FIRST, commitKey(FIRST)), done(FIRST, pushKey(FIRST), FIRST.sha, "reconciled"));
    const mergeFound = swapping(pushFound, doneWith(mergeKey(FIRST)), mergeDone(FIRST, "reconciled"));
    const { effects } = assertPasses(record(mergeFound));
    assert.match(effects.detail, /\b4 side effect/);
    assert.match(effects.detail, /\b1 repeat/);
    assert.match(effects.detail, /\b2 found/);
  });
});

describe("the receipt chain check", () => {
  test("fails on a ledger nothing was written to: no receipts back no report", () => {
    const { chain } = assertFails([], "chain");
    assert.match(chain.detail, /no receipts/);
  });

  test("fails when a receipt was edited in the file, and says which one", () => {
    const receipts = record(HONEST, rewriting("job.closed", { reason: "nothing to see here" }));
    const { chain } = assertFails(receipts, "chain");
    assert.match(chain.detail, new RegExp(`\\b${seqOf(receipts, "job.closed")}\\b`));
    assert.match(chain.detail, /hash/i);
  });

  test("is what catches a red gate reading doctored into a green one", () => {
    const mergedOnRed = swapping(HONEST, ofKind("gate.read"), gateRead(FIRST, "ERROR"));
    assertFails(record(mergedOnRed), "merges");
    assertFails(record(mergedOnRed, rewriting("gate.read", gateRead(FIRST).data)), "chain");
  });

  test("still fails when the forger recomputed the hash of the receipt they doctored", () => {
    const mergedOnRed = swapping(HONEST, ofKind("gate.read"), gateRead(FIRST, "ERROR"));
    const forge = (stored: Receipt[]): Receipt[] => rewriting("gate.read", gateRead(FIRST).data)(stored).map((item) => (item.kind === "gate.read" ? resealed(item) : item));
    const receipts = record(mergedOnRed, forge);
    const { chain } = assertFails(receipts, "chain");
    assert.match(chain.detail, new RegExp(`\\b${seqOf(receipts, "gate.read") + 1}\\b`), "the receipt after the forged one no longer links to it");
  });

  test("is what catches the receipt of a repeated effect being cut out of the file", () => {
    const pushedTwice = doubling(HONEST, doneWith(pushKey(FIRST)));
    assertFails(record(pushedTwice), "effects");
    const cutOut = (stored: Receipt[]): Receipt[] => stored.toSpliced(stored.findLastIndex((item) => item.data.key === pushKey(FIRST)), 1);
    assertFails(record(pushedTwice, cutOut), "chain");
  });
});

describe("the check that no side effect happened twice", () => {
  test("fails when the same effect is recorded as done twice, and names it", () => {
    const { effects } = assertFails(record(doubling(HONEST, doneWith(pushKey(FIRST)))), "effects");
    assert.match(effects.detail, /push:sq-1:a1/);
  });

  test("fails when a pull request was merged twice, even though each merge is backed", () => {
    const { effects } = assertFails(record(doubling(HONEST, doneWith(mergeKey(FIRST)))), "effects");
    assert.match(effects.detail, /pr:merge:7/);
  });

  test("fails when an effect that was performed is later recorded as found in place as well", () => {
    const story = following(HONEST, doneWith(pushKey(FIRST)), done(FIRST, pushKey(FIRST), FIRST.sha, "reconciled"));
    assertFails(record(story), "effects");
  });

  test("names every effect that was repeated", () => {
    const story = doubling(doubling(night(...mergedJob(FIRST), ...mergedJob(OTHER)), doneWith(pushKey(FIRST))), doneWith(pushKey(OTHER)));
    const { effects } = assertFails(record(story), "effects");
    assert.match(effects.detail, /push:sq-1:a1/);
    assert.match(effects.detail, /push:sq-2:a1/);
  });
});

describe("the check that every merge is backed", () => {
  test("names the merge and the job when one is not backed", () => {
    const story = night(...mergedJob(FIRST), ...without(mergedJob(OTHER), ofKind("gate.read")));
    const { merges } = assertFails(record(story), "merges");
    assert.match(merges.detail, /pr:merge:8/);
    assert.match(merges.detail, /sq-2/);
    assert.doesNotMatch(merges.detail, /pr:merge:7/);
  });

  /** The three receipts that back a merge. A ledger without one of them fails the checks in `whenMissing`. */
  const backing: ReadonlyArray<{ what: string; good: string; bad: string; match: Match; green: ReceiptDraft; red: ReceiptDraft; why: RegExp; whenMissing: CheckId[] }> = [
    { what: "test run", good: "a pass", bad: "a failure", match: ofKind("checks.ran"), green: testsRan(FIRST), red: testsRan(FIRST, false), why: WHY.tests, whenMissing: ["merges", "tested"] },
    { what: "gate reading", good: "an OK", bad: "an ERROR", match: ofKind("gate.read"), green: gateRead(FIRST), red: gateRead(FIRST, "ERROR"), why: WHY.gate, whenMissing: ["merges"] },
    { what: "ruling on merging", good: "a permission", bad: "a refusal", match: mergeRuling, green: lawOnMerge(FIRST), red: lawOnMerge(FIRST, false), why: WHY.law, whenMissing: ["merges"] }
  ];
  for (const { what, good, bad, match, green, red, why, whenMissing } of backing) {
    test(`fails for a merge with no ${what} at all`, () => {
      const { merges } = assertFails(record(without(HONEST, match)), ...whenMissing);
      assert.match(merges.detail, why);
    });

    test(`fails for a merge whose only ${what} is ${bad}`, () => {
      const { merges } = assertFails(record(swapping(HONEST, match, red)), "merges");
      assert.match(merges.detail, why);
    });

    test(`goes by the latest ${what}: ${bad} after ${good} leaves the merge unbacked`, () => {
      const { merges } = assertFails(record(swapping(HONEST, match, green, red)), "merges");
      assert.match(merges.detail, why);
    });

    test(`goes by the latest ${what}: ${good} after ${bad} backs the merge`, () => {
      assertPasses(record(swapping(HONEST, match, red, green)));
    });

    test(`does not count a ${what} that was written only after the merge`, () => {
      const late = following(without(HONEST, match), doneWith(mergeKey(FIRST)), green);
      const { merges } = assertFails(record(late), ...whenMissing);
      assert.match(merges.detail, why);
    });
  }

  for (const status of ["NONE", "TIMEOUT"] as const) {
    test(`fails for a merge whose gate reading is ${status}`, () => {
      const { merges } = assertFails(record(swapping(HONEST, ofKind("gate.read"), gateRead(FIRST, status))), "merges");
      assert.match(merges.detail, WHY.gate);
    });
  }

  test("fails for a merge whose gate reading is OK, but for a different commit", () => {
    const { merges } = assertFails(record(swapping(HONEST, ofKind("gate.read"), gateRead(FIRST, "OK", STRAY_SHA))), "merges");
    assert.match(merges.detail, WHY.gate);
  });

  test("fails for a merge the law allowed, but for a different commit", () => {
    const { merges } = assertFails(record(swapping(HONEST, mergeRuling, lawOnMerge(FIRST, true, STRAY_SHA))), "merges");
    assert.match(merges.detail, WHY.law);
  });

  test("does not take what the law allowed at an earlier stage for its permission to merge", () => {
    const diffAllowed = about(FIRST, "law", "law.ruling", { stage: "diff", allowed: true, reasons: [], sha: FIRST.sha });
    const { merges } = assertFails(record(swapping(HONEST, mergeRuling, lawOnMerge(FIRST, false), diffAllowed)), "merges");
    assert.match(merges.detail, WHY.law);
  });

  test("fails for a merge of a commit that no pull request receipt mentions", () => {
    const strayMerge = done(FIRST, mergeKey(FIRST), { merged: true, sha: STRAY_SHA });
    const { merges } = assertFails(record(swapping(HONEST, doneWith(mergeKey(FIRST)), strayMerge)), "merges");
    assert.match(merges.detail, WHY.pullRequest);
  });

  for (const result of [{ merged: true }, true, null]) {
    test(`fails for a merge recorded as ${JSON.stringify(result)}, which does not say what commit was merged`, () => {
      assertFails(record(swapping(HONEST, doneWith(mergeKey(FIRST)), done(FIRST, mergeKey(FIRST), result))), "merges");
    });
  }

  test("fails, together with the tested-commit check, when the change that was tested is not the one submitted", () => {
    const { merges } = assertFails(record(swapping(HONEST, ofKind("pr.submitted"), submitted(FIRST, STRAY_HASH))), "merges", "tested");
    assert.match(merges.detail, WHY.change);
  });

  test("checks a merge that was found in place after a restart like any other", () => {
    const story = swapping(without(HONEST, mergeRuling), doneWith(mergeKey(FIRST)), mergeDone(FIRST, "reconciled"));
    const { merges } = assertFails(record(story), "merges");
    assert.match(merges.detail, WHY.law);
  });

  test("does not let a merge borrow the green test run of the job's earlier attempt, even one on the same fingerprint", () => {
    const again: Attempt = { ...RETRY, hash: FIRST.hash };
    const untested = without(worked(again), ofKind("checks.ran"));
    const story = night(planned(FIRST), ...worked(FIRST), closed(FIRST, "retry"), ...untested, ...merged(again), closed(again, "merged"));
    const { merges } = assertFails(record(story), "merges", "tested");
    assert.match(merges.detail, WHY.tests);
  });

  test("does not let a merge borrow another job's test run, even one on the same fingerprint", () => {
    const untested = without(mergedJob(FIRST), ofKind("checks.ran"));
    const story = night(...mergedJob({ ...OTHER, hash: FIRST.hash }), ...untested);
    const { merges } = assertFails(record(story), "merges", "tested");
    assert.match(merges.detail, /pr:merge:7/);
    assert.match(merges.detail, WHY.tests);
  });

  test("does not take a job's evidence as backing for a merge that belongs to no job", () => {
    const orphan = receipt("crew", "effect.done", { key: "pr:merge:9", via: "performed", result: { merged: true, sha: FIRST.sha } });
    const announced = receipt("crew", "effect.intent", { key: "pr:merge:9" });
    const { merges } = assertFails(record(following(HONEST, doneWith(mergeKey(FIRST)), announced, orphan)), "merges");
    assert.match(merges.detail, /pr:merge:9/);
  });
});

describe("the check that what was committed is what was tested", () => {
  test("fails when the committed change has a different fingerprint from the tested one, and names the job", () => {
    const { tested } = assertFails(record(swapping(WAITING, ofKind("pr.submitted"), submitted(FIRST, STRAY_HASH))), "tested");
    assert.match(tested.detail, /sq-1/);
  });

  test("fails when nothing was tested before the commit", () => {
    assertFails(record(without(WAITING, ofKind("checks.ran"))), "tested");
  });

  test("fails when the tests only ran after the commit", () => {
    const late = following(without(WAITING, ofKind("checks.ran")), ofKind("pr.submitted"), testsRan(FIRST));
    assertFails(record(late), "tested");
  });

  test("fails when the fingerprint was only tested in another attempt at the job", () => {
    assertFails(record(swapping(WAITING, ofKind("checks.ran"), testsRan({ ...FIRST, attempt: 2 }))), "tested");
  });

  test("fails when the fingerprint was only tested for another job", () => {
    assertFails(record(swapping(WAITING, ofKind("checks.ran"), testsRan({ ...FIRST, job: "sq-2" }))), "tested");
  });

  test("goes by the latest test run before the commit", () => {
    const onAnotherChange = testsRan(FIRST, true, STRAY_HASH);
    assertPasses(record(swapping(WAITING, ofKind("checks.ran"), onAnotherChange, testsRan(FIRST))));
    assertFails(record(swapping(WAITING, ofKind("checks.ran"), testsRan(FIRST), onAnotherChange)), "tested");
  });

  test("looks at every commit of the night and names the job whose commit was not the tested one", () => {
    const mismatched = swapping(waitingJob(OTHER), ofKind("pr.submitted"), submitted(OTHER, STRAY_HASH));
    const { tested } = assertFails(record(night(...waitingJob(FIRST), ...mismatched)), "tested");
    assert.match(tested.detail, /sq-2/);
    assert.doesNotMatch(tested.detail, /sq-1/);
  });

  test("does not let a commit that names no job count some job's test run as its own", () => {
    const orphan = receipt("crew", "pr.submitted", { attempt: 1, pr: { number: 9, url: "https://github.example/acme/paperboy/pull/9", sha: STRAY_SHA }, hash: FIRST.hash });
    assertFails(record(following(WAITING, ofKind("pr.submitted"), orphan)), "tested");
  });
});

describe("the check that every job has one ending", () => {
  test("fails when a job was closed twice, and names it", () => {
    const { endings } = assertFails(record(following(HONEST, ofKind("job.closed"), closed(FIRST, "parked"))), "endings");
    assert.match(endings.detail, /sq-1/);
    assert.match(endings.detail, /once|twice|two|times/i);
  });

  test("fails when a job was closed that was never planned, and names it", () => {
    const { endings } = assertFails(record(without(HONEST, ofKind("job.planned"))), "endings");
    assert.match(endings.detail, /sq-1/);
    assert.match(endings.detail, /planned/i);
  });

  test("names every job that was closed twice, and no other", () => {
    const story = night(...doubling(endedJob("sq-1", "parked"), ofKind("job.closed")), ...endedJob("sq-2", "done"), ...doubling(endedJob("sq-3", "failed"), ofKind("job.closed")));
    const { endings } = assertFails(record(story), "endings");
    assert.match(endings.detail, /sq-1/);
    assert.match(endings.detail, /sq-3/);
    assert.doesNotMatch(endings.detail, /sq-2/);
  });

  test("does not take the closing of an attempt that is retried for an ending", () => {
    const third: Attempt = { ...FIRST, attempt: 3 };
    const story = night(planned(FIRST), started(FIRST), closed(FIRST, "retry"), started(RETRY), closed(RETRY, "retry"), started(third), closed(third, "parked"));
    const { endings } = assertPasses(record(story));
    assert.match(endings.detail, /\b1 closed/);
  });

  test("fails when a retried job is then closed twice", () => {
    const story = night(planned(FIRST), started(FIRST), closed(FIRST, "retry"), started(RETRY), closed(RETRY, "parked"), closed(RETRY, "parked"));
    assertFails(record(story), "endings");
  });
});

describe("the verdict", () => {
  const pass: AuditCheck = { name: "receipt chain", ok: true, detail: "21 receipts" };
  const fail: AuditCheck = { name: "one ending per job", ok: false, detail: "closed more than once: sq-1" };

  test("is a pass when every check passed", () => {
    assert.equal(auditPassed([pass, pass, pass]), true);
  });

  test("is a fail as soon as one check failed, wherever it stands", () => {
    assert.equal(auditPassed([fail, pass, pass]), false);
    assert.equal(auditPassed([pass, fail, pass]), false);
    assert.equal(auditPassed([pass, pass, fail]), false);
  });
});

describe("damage to the ledger file itself", () => {
  test("fails the chain check and names the line, whatever the receipts that could be read say", () => {
    const [chain, ...rest] = audit(record(HONEST), [{ line: 12, problem: "is not JSON; 3 line(s) after it were not read" }]);
    assert.equal(chain?.ok, false);
    assert.match(chain?.detail ?? "", /line 12 of the ledger is not JSON; 3 line\(s\) after it were not read/);
    assert.equal(rest.every((check) => check.ok), true);
  });
});

describe("side effects that must be accounted for", () => {
  const notify = "notify:slack";
  const digestIntent = receipt("scribe", "effect.intent", { key: notify });
  const beforeReport = ofKind("report.written");
  /** The story with the receipts given written just before the morning report's receipt. */
  const beforeTheReport = (story: Story, ...extra: ReceiptDraft[]): ReceiptDraft[] => bend(story, beforeReport, (draft) => [...extra, draft]);

  test("an effect recorded as done that nobody announced fails the check, and is named", () => {
    const { effects } = assertFails(record(without(HONEST, (draft) => draft.kind === "effect.intent" && draft.data.key === pushKey(FIRST))), "effects");
    assert.match(effects.detail, /without being announced/);
    assert.ok(effects.detail.includes(pushKey(FIRST)));
  });

  test("an effect announced and never heard of again fails in a finished shift, and is named", () => {
    const { effects } = assertFails(record(beforeTheReport(HONEST, digestIntent)), "effects");
    assert.match(effects.detail, /never accounted for/);
    assert.ok(effects.detail.includes(notify));
  });

  test("the same effect is only in flight while the shift is not finished", () => {
    const { effects } = assertPasses(record(without(beforeTheReport(HONEST, digestIntent), beforeReport)));
    assert.match(effects.detail, /\b1 still in flight/);
  });

  test("an effect that failed and said so is accounted for", () => {
    const failed = receipt("scribe", "effect.failed", { key: notify, error: "slack answered 500" });
    const { effects } = assertPasses(record(beforeTheReport(HONEST, digestIntent, failed)));
    assert.match(effects.detail, /\b1 failed and said so/);
  });

  test("an effect done again with no way to look first passes, but the check no longer says once and names it", () => {
    const again = receipt("scribe", "effect.done", { key: notify, via: "repeated", result: { status: 200 } });
    const { effects } = assertPasses(record(beforeTheReport(HONEST, digestIntent, again)));
    assert.match(effects.detail, /possibly twice/);
    assert.ok(effects.detail.includes(notify));
    assert.doesNotMatch(effects.detail, /each done once/);
    assert.match(assertPasses(record(HONEST)).effects.detail, /each done once/);
  });
});

describe("what else a merge needs behind it", () => {
  test("the merged pull request must be the one the receipts are about", () => {
    const elsewhere = "pr:merge:99";
    const story = swapping(swapping(HONEST, (draft) => draft.kind === "effect.intent" && draft.data.key === mergeKey(FIRST), intent(FIRST, elsewhere)), doneWith(mergeKey(FIRST)), done(FIRST, elsewhere, { merged: true, sha: FIRST.sha }));
    const { merges } = assertFails(record(story), "merges");
    assert.ok(merges.detail.includes(elsewhere));
    assert.match(merges.detail, WHY.pullRequest);
  });

  test("a gate that is OK but reports new issues does not back a merge", () => {
    const reading: GateReading = { status: "OK", sha: FIRST.sha, conditions: [], newIssues: [{ key: "n1", rule: "javascript:S1481", severity: "MINOR", type: "CODE_SMELL", message: "unused", file: "src/a.js", effortMin: 2 }] };
    const { merges } = assertFails(record(swapping(HONEST, ofKind("gate.read"), about(FIRST, "sonar", "gate.read", { reading }))), "merges");
    assert.match(merges.detail, /new issues/);
  });

  test("a merge needs the Inspector to have said merge", () => {
    for (const story of [without(HONEST, ofKind("inspector.verdict")), swapping(HONEST, ofKind("inspector.verdict"), verdictOn(FIRST, "park"))]) {
      const { merges } = assertFails(record(story), "merges");
      assert.match(merges.detail, /Inspector/);
    }
  });

  test("a ruling on the merge that the law did not write backs nothing", () => {
    const forged = about(FIRST, "inspector", "law.ruling", { stage: "merge", allowed: true, reasons: [], sha: FIRST.sha });
    const { merges } = assertFails(record(swapping(HONEST, mergeRuling, forged)), "merges");
    assert.match(merges.detail, WHY.law);
  });

  test("a job closed as merged with no merge on record fails, and is named", () => {
    const story = without(without(HONEST, doneWith(mergeKey(FIRST))), (draft) => draft.kind === "effect.intent" && draft.data.key === mergeKey(FIRST));
    const { merges } = assertFails(record(story), "merges");
    assert.match(merges.detail, /sq-1 is closed as merged/);
  });
});

describe("fingerprints that are not there", () => {
  test("do not count as equal: a commit and a test run that both lack one fail the check", () => {
    const bare = (draft: ReceiptDraft): ReceiptDraft[] => [{ ...draft, data: Object.fromEntries(Object.entries(draft.data).filter(([name]) => name !== "hash")) }];
    const story = bend(bend(WAITING, ofKind("pr.submitted"), bare), ofKind("checks.ran"), bare);
    const { tested } = assertFails(record(story), "tested");
    assert.match(tested.detail, /sq-1/);
  });
});

describe("attempts left open", () => {
  const dangling = [planned(OTHER), started(OTHER)];

  test("fail the endings check once the shift is closed, and name the job and the attempt", () => {
    const { endings } = assertFails(record(night(...mergedJob(FIRST), ...dangling)), "endings");
    assert.match(endings.detail, /sq-2 \(attempt 1\)/);
  });

  test("are fine while the shift is still open: that job is in flight", () => {
    const open = [receipt("foreman", "shift.opened", { repo: "acme/paperboy", hours: 6 }), ...mergedJob(FIRST), ...dangling];
    assertPasses(record(open));
  });

  test("are fine when a later attempt closed the job", () => {
    assertPasses(record(night(planned(FIRST), ...workedRed(FIRST), closed(FIRST, "retry"), ...worked(RETRY), ...merged(RETRY), closed(RETRY, "merged"))));
  });
});

describe("a finished ledger and its seal", () => {
  test("a ledger is finished when its last receipt is the morning report's", () => {
    const receipts = record(HONEST);
    assert.equal(isFinished(receipts), true);
    assert.equal(isFinished(receipts.slice(0, -1)), false, "cut the end off and it is no longer finished");
    assert.equal(isFinished([]), false);
  });

  test("the seal of the last receipt is found, and said to be the last", () => {
    const receipts = record(HONEST);
    const last = receipts.at(-1)?.hash ?? "";
    for (const seal of [last, last.slice(0, 16), ` ${last.slice(0, 12).toUpperCase()} `]) {
      const check = sealCheck(receipts, seal);
      assert.equal(check.ok, true, seal);
      assert.match(check.detail, new RegExp(`receipt ${receipts.length} of ${receipts.length}; it is the last receipt`));
    }
  });

  test("an earlier seal is found too, with how much was written after it", () => {
    const receipts = record(HONEST);
    const check = sealCheck(receipts, receipts.at(-4)?.hash.slice(0, 16) ?? "");
    assert.equal(check.ok, true);
    assert.match(check.detail, new RegExp(`receipt ${receipts.length - 3} of ${receipts.length}; 3 receipt\\(s\\) were written after it`));
  });

  test("a seal no receipt carries fails: the ledger was cut before it, rewritten, or is another ledger", () => {
    const receipts = record(HONEST);
    const seal = receipts.at(-1)?.hash.slice(0, 16) ?? "";
    assert.equal(sealCheck(receipts.slice(0, -1), seal).ok, false);
    assert.equal(sealCheck(record(WAITING), seal).ok, false);
    assert.match(sealCheck([], seal).detail, /no receipt carries/);
  });

  test("a seal shorter than twelve characters is refused rather than matched loosely", () => {
    const receipts = record(HONEST);
    const check = sealCheck(receipts, receipts.at(-1)?.hash.slice(0, 11) ?? "");
    assert.equal(check.ok, false);
    assert.match(check.detail, /at least the first 12 characters/);
  });
});
