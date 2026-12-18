/**
 * Where the shift stands, derived from the ledger and nothing else.
 *
 * There is no second state file to fall out of step after a crash: the queue, each job's attempt
 * and outcome, and the patrol count are all folded from the receipts.
 */
import type { Job, JobOutcome, Receipt } from "../types.ts";
export interface JobStatus {
    /** The job as its current attempt sees it. */
    readonly job: Job;
    /** Set once the job is over. */
    readonly outcome?: JobOutcome;
    readonly reason?: string;
    readonly pr?: number;
    readonly prUrl?: string;
    /** True when the current attempt has a `job.started` receipt. */
    readonly started: boolean;
}
export interface ShiftState {
    readonly opened?: Receipt;
    readonly closed?: Receipt;
    /** True once the morning report has been written: the shift is over. */
    readonly reported: boolean;
    /** Jobs in the order they were planned. */
    readonly jobs: readonly JobStatus[];
    /** Candidate ids that were planned or dismissed this shift. */
    readonly seen: ReadonlySet<string>;
    readonly patrols: number;
    readonly lastPatrolAt?: string;
}
/** Folds the ledger into the shift's state. The same receipts always give the same state. */
export declare function foldShift(receipts: readonly Receipt[]): ShiftState;
