/**
 * The words the crew hands around: Counsel's dossier, Tirion's brief, and the text of the pull
 * request. All are plain functions of the job and the law, so the same job always reads the same.
 */
import type { AlibiConfig, LawConfig } from "../config.ts";
import type { Assessment, Candidate, Job } from "../types.ts";
import type { JobEvidence } from "./evidence.ts";
export interface DossierFacts {
    readonly ruleName: string;
    readonly ruleDescription: string;
    /** The code around the finding, with line numbers. Empty when the file could not be read. */
    readonly excerpt: string;
}
/** Numbered lines around `line` (1-based) of `content`. */
export declare function excerptAround(content: string, line: number, radius?: number): string;
/** What Counsel reads before deciding whether the job is safe to attempt. */
export declare function dossier(job: Job, facts: DossierFacts, law: LawConfig): string;
/** The assessment used when Counsel's answer cannot be read: the standard brief, rated safe. */
export declare function fallbackAssessment(candidate: Candidate): Assessment;
export declare const RESUME_NOTE: string;
/**
 * The task handed to Tirion. The header lines are fixed and machine-readable; the body is
 * Counsel's brief. The crew commits and pushes: Tirion only edits files in the worktree.
 */
export declare function tirionBrief(job: Job, assessment: Assessment, config: AlibiConfig): string;
export declare function commitMessage(job: Job): string;
export declare function prTitle(job: Job): string;
/** The pull request description: what, why, and where the proof is. */
export declare function prBody(job: Job, assessment: Assessment, shift: string): string;
/** The comment left on a pull request the crew gives up on. */
export declare function parkComment(evidence: JobEvidence, reasons: readonly string[]): string;
/** What the Clerk reads about one issue. The issue text is quoted as data. */
export declare function triageDossier(candidate: Candidate, law: LawConfig): string;
