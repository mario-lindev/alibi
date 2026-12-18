/**
 * SIMULATION ONLY. A handful of line-based rules that stand in for SonarQube's analysis of the
 * sample repository, and the matching "fixes" the stand-in Tirion applies. Rule keys carry the
 * `sim:` prefix so nothing produced here can be mistaken for a real SonarQube finding.
 */
import { shortId } from "../src/util/hash.ts";

export interface SimRule {
  readonly key: string;
  readonly name: string;
  readonly severity: string;
  readonly type: string;
  readonly effort: string;
  readonly description: string;
  /** Does `line` of `lines` break the rule? */
  readonly hits: (line: string, lines: readonly string[]) => boolean;
  /** The repaired line, `null` to delete the line, or `undefined` when the stand-in cannot fix it. */
  readonly fix: (line: string) => string | null | undefined;
}

export interface SimFinding {
  readonly key: string;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly message: string;
}

function importedName(line: string): string | undefined {
  return /^import\s+\{\s*(\w+)\s*\}\s+from\s/.exec(line)?.[1];
}

function usedOnce(name: string, lines: readonly string[]): boolean {
  const pattern = new RegExp(String.raw`\b${name}\b`, "g");
  let count = 0;
  for (const line of lines) count += [...line.matchAll(pattern)].length;
  return count === 1;
}

export const RULES: readonly SimRule[] = [
  {
    key: "sim:S3504", name: "Variables should be declared with let or const", severity: "MINOR", type: "CODE_SMELL", effort: "2min",
    description: "var is function-scoped and hoisted, which hides bugs. Declare the variable with const, or let when it is reassigned.",
    hits: (line) => /^\s*var\s+\w/.test(line),
    fix: (line) => line.replace(/^(\s*)var(\s+)/, "$1let$2")
  },
  {
    key: "sim:S1440", name: "Strict equality should be used", severity: "MINOR", type: "CODE_SMELL", effort: "2min",
    description: "== converts types before comparing. Use === so the comparison means what it says.",
    hits: (line) => /[^=!<>]==[^=]/.test(line),
    fix: (line) => line.replaceAll(/([^=!<>])==([^=])/g, "$1===$2")
  },
  {
    key: "sim:S106", name: "Console logging should not be used", severity: "MINOR", type: "CODE_SMELL", effort: "5min",
    description: "Debug output left in library code leaks data and noise. Remove the call.",
    hits: (line) => /^\s*console\.log\(/.test(line),
    fix: () => null
  },
  {
    key: "sim:S1135", name: "TODO tags should be handled", severity: "INFO", type: "CODE_SMELL", effort: "10min",
    description: "A TODO comment marks work nobody tracked. Do the task, or move it to the issue tracker and remove the comment.",
    hits: (line) => /^\s*\/\/\s*TODO\b/.test(line),
    fix: () => null
  },
  {
    key: "sim:S108", name: "Empty blocks should be removed or filled", severity: "MAJOR", type: "CODE_SMELL", effort: "5min",
    description: "An empty catch block hides the error. Handle it, or say in a comment why ignoring it is correct.",
    hits: (line) => /catch(\([^)]*\))?\{\}/.test(line.replaceAll(/\s/g, "")),
    fix: (line) => line.replace(/\{\s*\}/, "{ /* a missing or unreadable file means no items */ }")
  },
  {
    key: "sim:S1128", name: "Unused imports should be removed", severity: "MINOR", type: "CODE_SMELL", effort: "2min",
    description: "An import nothing uses makes readers look for a dependency that is not there. Remove it.",
    hits: (line, lines) => {
      const name = importedName(line);
      return name !== undefined && usedOnce(name, lines);
    },
    fix: () => null
  },
  {
    key: "sim:S3776", name: "Cognitive Complexity of functions should not be too high", severity: "CRITICAL", type: "CODE_SMELL", effort: "45min",
    description: "The function is hard to follow. Splitting it is a design decision, not a mechanical fix.",
    hits: (line) => /\{\s*\/\/\s*complex\s*$/.test(line),
    fix: () => undefined
  }
];

export function ruleByKey(key: string): SimRule | undefined {
  return RULES.find((rule) => rule.key === key);
}

/** Analyses a set of files (path -> content) and returns every finding, in file and line order. */
export function analyse(files: ReadonlyMap<string, string>): SimFinding[] {
  const findings: SimFinding[] = [];
  for (const [file, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const lines = content.split("\n");
    const seen = new Map<string, number>();
    lines.forEach((text, index) => {
      for (const rule of RULES) {
        if (!rule.hits(text, lines)) continue;
        const fingerprint = `${rule.key}|${file}|${text.trim()}`;
        const occurrence = (seen.get(fingerprint) ?? 0) + 1;
        seen.set(fingerprint, occurrence);
        const id = shortId(`${fingerprint}|${occurrence}`, 14);
        findings.push({ key: `SIM${id}`, rule: rule.key, file, line: index + 1, text: text.trim(), message: `${rule.name}.` });
      }
    });
  }
  return findings;
}

/**
 * Applies `ruleKey`'s fix to the offending line nearest `lineNumber`. Returns the new content, or
 * undefined when no line breaks the rule or the stand-in has no fix for it.
 */
export function applyFix(content: string, ruleKey: string, lineNumber: number): string | undefined {
  const rule = ruleByKey(ruleKey);
  if (rule === undefined) return undefined;
  const lines = content.split("\n");
  const hits = lines.map((line, index) => (rule.hits(line, lines) ? index : -1)).filter((index) => index >= 0);
  if (hits.length === 0) return undefined;
  const target = hits.reduce((best, index) => (Math.abs(index + 1 - lineNumber) < Math.abs(best + 1 - lineNumber) ? index : best), hits[0] ?? 0);
  const fixed = rule.fix(lines[target] ?? "");
  if (fixed === undefined) return undefined;
  if (fixed === null) lines.splice(target, 1);
  else lines[target] = fixed;
  return lines.join("\n");
}
