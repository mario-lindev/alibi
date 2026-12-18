/**
 * Evidence: what the ledger proves about one attempt at a job.
 *
 * The Inspector and the law never take a step's word for what happened. They read the receipts of
 * the attempt, gathered here, and decide from those.
 */
import type { LawConfig } from "../config.ts";
import { type Ruling } from "../policy/law.ts";
import type { Assessment, CheckResult, DiffStats, GateReading, Job, Receipt, TirionOutcome, Verdict } from "../types.ts";
export interface SubmittedPr {
    readonly number: number;
    readonly url: string;
    readonly sha: string;
}
export interface JobEvidence {
    readonly job: string;
    readonly attempt: number;
    readonly assessment?: Assessment;
    readonly tirion?: TirionOutcome;
    readonly diff?: DiffStats & {
        readonly hash: string;
    };
    readonly diffRuling?: Ruling;
    readonly checks?: CheckResult;
    readonly pr?: SubmittedPr;
    readonly gate?: GateReading;
}
/** Gathers the receipts of `job`'s current attempt. Later receipts of a kind replace earlier ones. */
export declare function collectEvidence(receipts: readonly Receipt[], job: Job): JobEvidence;
/** True when every piece of evidence a merge needs is present and green. */
export declare function isGreen(evidence: JobEvidence): boolean;
/** Why an attempt never produced the evidence a merge needs: the most direct cause, in words. */
export declare function shortfall(evidence: JobEvidence): string[];
/** The law's ruling on merging. Without the full set of evidence the answer is no, with the cause. */
export declare function mergeRuling(evidence: JobEvidence, verdict: Verdict, law: LawConfig): Ruling;
/** Can another Tirion attempt plausibly fix what is wrong? */
export declare function isFixable(evidence: JobEvidence): boolean;
export declare function evidenceText(evidence: JobEvidence, title: string, attemptsLeft: boolean): string;
/** The verdict used when the Inspector's answer cannot be read: merge only on all-green evidence. */
export declare function fallbackVerdict(evidence: JobEvidence, attemptsLeft: boolean): Verdict;
/** What Tirion is told at the start of the next attempt. */
export declare function retryFeedback(evidence: JobEvidence, verdict: Verdict): string;
