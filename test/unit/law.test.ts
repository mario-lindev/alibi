/**
 * The law: the deterministic rules that decide what the crew may attempt, how big a change may
 * be and whether a pull request may be merged without a person.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULTS, mergeConfig, type LawConfig } from "../../src/config.ts";
import { admit, checkDiff, mayMerge, type MergeEvidence, type Ruling } from "../../src/policy/law.ts";
import type { Candidate, DiffStats, GateReading, SonarIssue } from "../../src/types.ts";

/** The law these tests rule by. Every limit a test relies on is spelled out here, not taken from the defaults. */
const LAW: LawConfig = {
  ...DEFAULTS.law,
  maxChangedFiles: 4,
  maxChangedLines: 120,
  maxEffortMin: 30,
  protectedPaths: [".github/", "LICENSE", ".env"],
  allowRules: [],
  denyRules: [],
  allowSeverities: ["INFO", "MINOR", "MAJOR"],
  allowTypes: ["CODE_SMELL", "BUG"],
  merge: "auto"
};

const HEAD = "4f2a9c1d7e3b5a6f8c0d1e2f3a4b5c6d7e8f9a0b";

function law(changes: Partial<LawConfig>): LawConfig {
  return { ...LAW, ...changes };
}

/** A small SonarQube finding the law has nothing against, with `changes` applied. */
function candidate(changes: Partial<Candidate> = {}): Candidate {
  return {
    id: "sonar-debt:AZk3",
    chore: "sonar-debt",
    title: "Strict equality should be used in src/format.js",
    detail: "src/format.js:12 uses == where === is meant",
    files: ["src/format.js"],
    ruleKey: "javascript:S1440",
    severity: "MINOR",
    issueType: "CODE_SMELL",
    effortMin: 5,
    changesCode: true,
    ...changes
  };
}

function diff(changes: Partial<DiffStats> = {}): DiffStats {
  return { files: ["src/format.js"], added: 3, removed: 3, ...changes };
}

function gate(changes: Partial<GateReading> = {}): GateReading {
  return { status: "OK", sha: HEAD, conditions: [], newIssues: [], ...changes };
}

function issue(key: string): SonarIssue {
  return { key, rule: "javascript:S106", severity: "MINOR", type: "CODE_SMELL", message: "Remove this console.log", file: "src/format.js", effortMin: 2 };
}

/** Evidence on which every condition for a merge holds, with `changes` applied. */
function evidence(changes: Partial<MergeEvidence> = {}): MergeEvidence {
  return {
    assessment: { safe: true, risk: "low", reason: "a mechanical change", brief: "Use === on line 12", acceptance: ["the tests pass"] },
    diff: { allowed: true, reasons: [] },
    checks: { ok: true, command: "npm test", exitCode: 0, durationMs: 4200, tail: "# pass 12" },
    gate: gate(),
    headSha: HEAD,
    verdict: { decision: "merge", reason: "every check is green", note: "" },
    ...changes
  };
}

function assertAllowed(ruling: Ruling): void {
  assert.deepEqual(ruling, { allowed: true, reasons: [] });
}

/** Asserts that `ruling` is a refusal with exactly one reason, and that the reason mentions each of `words`. */
function assertRefusedFor(ruling: Ruling, ...words: readonly RegExp[]): void {
  assert.equal(ruling.allowed, false);
  assert.equal(ruling.reasons.length, 1, JSON.stringify(ruling.reasons));
  for (const word of words) assert.match(ruling.reasons.join("\n"), word);
}

describe("admit: may the crew attempt this candidate at all?", () => {
  test("a small finding within every limit is admitted, with no reasons", () => {
    assertAllowed(admit(candidate(), LAW));
  });

  test("a candidate that names no rule, severity, type, effort or file is admitted", () => {
    const bare: Candidate = { id: "triage:412", chore: "triage", title: "Label issue #412", detail: "", files: [], changesCode: false };
    assertAllowed(admit(bare, law({ allowRules: ["javascript:S1440"], maxEffortMin: 0 })));
  });

  test("a rule on the deny list is refused, and the reason names the rule", () => {
    assertRefusedFor(admit(candidate(), law({ denyRules: ["javascript:S1440"] })), /javascript:S1440/, /deny/);
  });

  test("once there is an allow list, only the rules on it are admitted", () => {
    const allowOne = law({ allowRules: ["javascript:S1440"] });
    assertAllowed(admit(candidate(), allowOne));
    assertRefusedFor(admit(candidate({ ruleKey: "javascript:S106" }), allowOne), /javascript:S106/, /allow/);
  });

  test("without an allow list any rule that is not denied is admitted", () => {
    assertAllowed(admit(candidate({ ruleKey: "javascript:S9999" }), law({ allowRules: [], denyRules: ["javascript:S106"] })));
  });

  test("the deny list wins over the allow list", () => {
    const both = law({ allowRules: ["javascript:S1440"], denyRules: ["javascript:S1440"] });
    assertRefusedFor(admit(candidate(), both), /deny/);
  });

  test("a severity the law does not allow needs a person", () => {
    assertRefusedFor(admit(candidate({ severity: "BLOCKER" }), LAW), /BLOCKER/);
    for (const severity of LAW.allowSeverities) assertAllowed(admit(candidate({ severity }), LAW));
  });

  test("an issue type the law does not allow needs a person", () => {
    assertRefusedFor(admit(candidate({ issueType: "VULNERABILITY" }), LAW), /VULNERABILITY/);
    for (const issueType of LAW.allowTypes) assertAllowed(admit(candidate({ issueType }), LAW));
  });

  test("effort exactly at the limit is admitted, one minute more is refused", () => {
    assertAllowed(admit(candidate({ effortMin: 30 }), LAW));
    assertRefusedFor(admit(candidate({ effortMin: 31 }), LAW), /\b31\b/, /\b30\b/);
  });

  test("a candidate that touches a protected file or folder is refused, and the reason names the file", () => {
    assertRefusedFor(admit(candidate({ files: ["LICENSE"] }), LAW), /LICENSE/, /protected/);
    assertRefusedFor(admit(candidate({ files: [".github/workflows/ci.yml"] }), LAW), /\.github\/workflows\/ci\.yml/, /protected/);
  });

  test("a protected name also covers files whose names start with it", () => {
    assertRefusedFor(admit(candidate({ files: [".env.local"] }), LAW), /\.env\.local/, /protected/);
    assertRefusedFor(admit(candidate({ files: ["LICENSE.md"] }), LAW), /LICENSE\.md/, /protected/);
  });

  test("files outside the protected paths are free to change", () => {
    assertAllowed(admit(candidate({ files: ["src/github/client.js", "docs/licensing.md", "src/env.js"] }), LAW));
  });

  test("every reason for a refusal is listed, one for each rule broken and each protected file", () => {
    const hopeless = candidate({ severity: "CRITICAL", issueType: "VULNERABILITY", effortMin: 240, files: ["src/format.js", "LICENSE", ".github/CODEOWNERS"] });
    const ruling = admit(hopeless, law({ denyRules: ["javascript:S1440"] }));
    assert.equal(ruling.allowed, false);
    assert.equal(ruling.reasons.length, 6, JSON.stringify(ruling.reasons));
  });
});

describe("checkDiff: is the change small enough and clear of protected paths?", () => {
  test("a small change to ordinary files is allowed", () => {
    assertAllowed(checkDiff(diff(), LAW));
  });

  test("a change that touches nothing is refused", () => {
    assertRefusedFor(checkDiff(diff({ files: [], added: 0, removed: 0 }), LAW), /nothing|no change|empty/i);
  });

  test("as many files as the limit are fine, one more is refused", () => {
    const files = ["src/a.js", "src/b.js", "src/c.js", "src/d.js", "src/e.js"];
    assertAllowed(checkDiff(diff({ files: files.slice(0, 4) }), LAW));
    assertRefusedFor(checkDiff(diff({ files }), LAW), /\b5\b/, /\b4\b/);
  });

  test("as many changed lines as the limit are fine, one more is refused", () => {
    assertAllowed(checkDiff(diff({ added: 100, removed: 20 }), LAW));
    assertRefusedFor(checkDiff(diff({ added: 100, removed: 21 }), LAW), /\b121\b/, /\b120\b/);
  });

  test("added and removed lines count alike towards the limit", () => {
    assertRefusedFor(checkDiff(diff({ added: 121, removed: 0 }), LAW), /\b121\b/);
    assertRefusedFor(checkDiff(diff({ added: 0, removed: 121 }), LAW), /\b121\b/);
  });

  test("a change that touches a protected path is refused, and the reason names the file", () => {
    assertRefusedFor(checkDiff(diff({ files: ["src/format.js", ".github/workflows/ci.yml"] }), LAW), /\.github\/workflows\/ci\.yml/, /protected/);
    assertRefusedFor(checkDiff(diff({ files: [".env"] }), LAW), /\.env/, /protected/);
  });

  test("every broken limit is reported, and every protected file", () => {
    const sprawling = diff({ files: ["src/a.js", "src/b.js", "src/c.js", "LICENSE", ".env"], added: 400, removed: 100 });
    const ruling = checkDiff(sprawling, LAW);
    assert.equal(ruling.allowed, false);
    assert.equal(ruling.reasons.length, 4, JSON.stringify(ruling.reasons));
  });
});

describe("mayMerge: may this pull request be merged without a person?", () => {
  test("a change with green evidence all round may be merged", () => {
    assertAllowed(mayMerge(evidence(), LAW));
  });

  test("a law set to pr-only leaves the merge to a person, however green the evidence", () => {
    assertRefusedFor(mayMerge(evidence(), law({ merge: "pr-only" })), /pr-only/);
  });

  test("a merge setting the law does not know is never read as permission to merge", () => {
    const misspelt = mergeConfig(LAW, { merge: "automatic" });
    assert.equal(mayMerge(evidence(), misspelt).allowed, false);
  });

  test("a change Counsel did not rate safe is not merged", () => {
    const unsafe = evidence({ assessment: { ...evidence().assessment, safe: false } });
    assertRefusedFor(mayMerge(unsafe, LAW), /Counsel/, /safe/);
  });

  test("a change the law refused for its size is not merged, for the reasons given then", () => {
    const refused = checkDiff(diff({ added: 500, removed: 0, files: ["src/format.js", "LICENSE"] }), LAW);
    const ruling = mayMerge(evidence({ diff: refused }), LAW);
    assert.equal(ruling.allowed, false);
    assert.deepEqual(ruling.reasons, refused.reasons);
  });

  test("failing tests block the merge, whatever the Inspector decided", () => {
    const red = evidence({ checks: { ok: false, command: "npm test", exitCode: 1, durationMs: 900, tail: "# fail 1" } });
    assertRefusedFor(mayMerge(red, LAW), /tests?\b/);
  });

  test("a quality gate that is anything but OK blocks the merge, and the reason says what it is", () => {
    for (const status of ["ERROR", "NONE", "TIMEOUT"] as const) {
      assertRefusedFor(mayMerge(evidence({ gate: gate({ status }) }), LAW), /gate/i, new RegExp(status));
    }
  });

  test("a gate reading for another commit than the head of the pull request blocks the merge", () => {
    const stale = evidence({ gate: gate({ sha: "0000000000000000000000000000000000000000" }) });
    assertRefusedFor(mayMerge(stale, LAW), /commit/);
  });

  test("new SonarQube issues block the merge even when the gate is OK, and the reason counts them", () => {
    const oneNew = evidence({ gate: gate({ newIssues: [issue("AZ1")] }) });
    const twoNew = evidence({ gate: gate({ newIssues: [issue("AZ1"), issue("AZ2")] }) });
    assertRefusedFor(mayMerge(oneNew, LAW), /\b1\b.*issue/);
    assertRefusedFor(mayMerge(twoNew, LAW), /\b2\b.*issue/);
  });

  test("the law never merges against the Inspector's park or retry", () => {
    for (const decision of ["park", "retry"] as const) {
      const verdict = { decision, reason: "not convinced", note: "" };
      assertRefusedFor(mayMerge(evidence({ verdict }), LAW), /Inspector/, new RegExp(decision));
    }
  });

  test("every condition that fails is listed", () => {
    const nothingHolds = evidence({
      assessment: { ...evidence().assessment, safe: false },
      diff: { allowed: false, reasons: ["9 files changed, the limit is 4"] },
      checks: { ok: false, command: "npm test", exitCode: 1, durationMs: 900, tail: "# fail 1" },
      gate: gate({ status: "ERROR", sha: "0000000000000000000000000000000000000000", newIssues: [issue("AZ1")] }),
      verdict: { decision: "park", reason: "red all over", note: "" }
    });
    const ruling = mayMerge(nothingHolds, law({ merge: "pr-only" }));
    assert.equal(ruling.allowed, false);
    assert.equal(ruling.reasons.length, 8, JSON.stringify(ruling.reasons));
    assert.ok(ruling.reasons.includes("9 files changed, the limit is 4"));
  });
});

describe("the law out of the box", () => {
  const DEFAULT_LAW = DEFAULTS.law;

  test("findings rated BLOCKER or CRITICAL are left to a person", () => {
    for (const severity of ["BLOCKER", "CRITICAL"]) assert.equal(admit(candidate({ severity }), DEFAULT_LAW).allowed, false, severity);
  });

  test("vulnerabilities and security hotspots are left to a person", () => {
    for (const issueType of ["VULNERABILITY", "SECURITY_HOTSPOT"]) assert.equal(admit(candidate({ issueType }), DEFAULT_LAW).allowed, false, issueType);
  });

  test("workflow files, the licence and .env files are off limits, before and after the change is made", () => {
    for (const file of [".github/workflows/release.yml", "LICENSE", ".env"]) {
      assert.equal(admit(candidate({ files: [file] }), DEFAULT_LAW).allowed, false, file);
      assert.equal(checkDiff(diff({ files: [file] }), DEFAULT_LAW).allowed, false, file);
    }
  });

  test("a minor code smell with a small fix is admitted, and its small diff is allowed", () => {
    assertAllowed(admit(candidate(), DEFAULT_LAW));
    assertAllowed(checkDiff(diff(), DEFAULT_LAW));
  });
});
