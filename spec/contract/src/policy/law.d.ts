/**
 * The law: deterministic rules no agent can talk its way around.
 *
 * Agents propose (Counsel says "safe", the Inspector says "merge"). The law disposes: it decides
 * what may be attempted, how big a change may be, and whether a merge is allowed, from evidence
 * only. Every ruling comes with its reasons, which go into a receipt and the morning report.
 */
import type { LawConfig } from "../config.ts";
import type { Assessment, Candidate, CheckResult, DiffStats, GateReading, Verdict } from "../types.ts";
export interface Ruling {
    readonly allowed: boolean;
    readonly reasons: readonly string[];
}
/** May the crew attempt this candidate at all? Decided before any model or Tirion time is spent. */
export declare function admit(candidate: Candidate, law: LawConfig): Ruling;
/** Is the change Tirion made small enough, and clear of protected paths? */
export declare function checkDiff(diff: DiffStats, law: LawConfig): Ruling;
export interface MergeEvidence {
    readonly assessment: Assessment;
    readonly diff: Ruling;
    readonly checks: CheckResult;
    readonly gate: GateReading;
    readonly headSha: string;
    readonly verdict: Verdict;
}
/** May this pull request be merged without a person? Every condition must hold. */
export declare function mayMerge(evidence: MergeEvidence, law: LawConfig): Ruling;
