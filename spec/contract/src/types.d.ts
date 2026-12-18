/**
 * Domain types shared by every part of the crew.
 *
 * Vocabulary:
 *  - a *chore* is a kind of recurring work (paying off SonarQube debt, updating packages, ...);
 *  - a *candidate* is one unit of work a chore's scout found;
 *  - a *job* is a candidate the crew decided to work on tonight;
 *  - a *receipt* is one ledger entry: tamper-evident proof of something the crew did or saw.
 */
export type ChoreId = "sonar-debt" | "deps" | "flaky" | "triage";
export type Risk = "low" | "medium" | "high";
/** One unit of possible work, found by a scout. Plain data: it is stored in checkpoints and receipts. */
export interface Candidate {
    /** Stable across nights, e.g. `sonar-debt:AZk3…`. Used for idempotency keys and lessons. */
    readonly id: string;
    readonly chore: ChoreId;
    /** One line a person can read in the morning report. */
    readonly title: string;
    /** What is wrong and where; goes into the brief handed to Tirion. */
    readonly detail: string;
    /** Files the change is expected to touch (may be empty when unknown). */
    readonly files: readonly string[];
    readonly ruleKey?: string;
    readonly severity?: string;
    /** SonarQube's issue type (`CODE_SMELL`, `BUG`, `VULNERABILITY`), when the candidate is one. */
    readonly issueType?: string;
    /** Remediation effort in minutes, as SonarQube estimates it. */
    readonly effortMin?: number;
    readonly line?: number;
    readonly url?: string;
    /** True when the chore changes code, so the job must go through Tirion and the SonarQube gate. */
    readonly changesCode: boolean;
    /** How to verify the change, when the target's test command run once is not the right proof. */
    readonly verify?: {
        readonly command: readonly string[];
        readonly runs: number;
    };
}
/** Counsel's verdict on a candidate, written before any code is touched. */
export interface Assessment {
    readonly safe: boolean;
    readonly risk: Risk;
    readonly reason: string;
    /** The task handed to Tirion, in plain words. */
    readonly brief: string;
    /** What must be true for the Inspector to accept the change. */
    readonly acceptance: readonly string[];
}
/**
 * How a job ended. `merged`: the change is on the main branch. `pr-open`: every check is green and
 * the pull request waits for a person. `parked`: the crew gave up and says why. `skipped`: the law
 * or Counsel refused before any code was touched. `done`: a chore that changes no code finished.
 * `failed`: the crew itself broke. `retry` closes one attempt and opens the next.
 */
export type JobOutcome = "merged" | "pr-open" | "parked" | "skipped" | "done" | "failed";
export type AttemptOutcome = JobOutcome | "retry";
/** A candidate the crew took on tonight. Plain data: it is the input of the job's Omega workflow. */
export interface Job {
    readonly id: string;
    readonly candidate: Candidate;
    /** 1-based. A retry after failed tests or a failed gate is a new attempt with feedback attached. */
    readonly attempt: number;
    readonly branch: string;
    /** Feedback from the previous attempt (failed tests, new SonarQube issues), shown to Tirion. */
    readonly feedback: string;
}
/** How one attempt at a job ended, as the `job.closed` receipt records it. */
export interface JobResult {
    readonly outcome: AttemptOutcome;
    readonly reason: string;
    readonly pr?: number;
    readonly prUrl?: string;
    /** Set with `retry`: the evidence handed to Tirion on the next attempt. */
    readonly feedback?: string;
}
/** Result of one Tirion run, reduced to what the crew needs and can prove. */
export interface TirionOutcome {
    readonly ok: boolean;
    readonly status: string;
    readonly exitCode: number;
    readonly sessionId: string;
    readonly summary: string;
    readonly durationMs: number;
    readonly modelSteps: number;
    readonly resumed: boolean;
    readonly error?: string;
}
export interface DiffStats {
    readonly files: readonly string[];
    readonly added: number;
    readonly removed: number;
}
export interface CheckResult {
    readonly ok: boolean;
    readonly command: string;
    readonly exitCode: number;
    readonly durationMs: number;
    /** Last lines of output, trimmed, for the receipt and for Tirion's feedback. */
    readonly tail: string;
}
export interface SonarIssue {
    readonly key: string;
    readonly rule: string;
    readonly severity: string;
    readonly type: string;
    readonly message: string;
    readonly file: string;
    readonly line?: number;
    readonly effortMin: number;
}
export interface GateCondition {
    readonly metric: string;
    readonly status: string;
    readonly actual?: string;
    readonly threshold?: string;
}
/** A SonarQube quality gate reading for one commit of a pull request or branch. */
export interface GateReading {
    readonly status: "OK" | "ERROR" | "NONE" | "TIMEOUT";
    readonly sha: string;
    readonly conditions: readonly GateCondition[];
    readonly newIssues: readonly SonarIssue[];
    readonly url?: string;
}
export interface PullRequest {
    readonly number: number;
    readonly url: string;
    readonly branch: string;
    readonly state: "OPEN" | "MERGED" | "CLOSED";
    readonly headSha: string;
}
/** The Inspector's decision. The law (policy) can veto `merge`, never the other way round. */
export interface Verdict {
    readonly decision: "merge" | "park" | "retry";
    readonly reason: string;
    readonly note: string;
}
/** One ledger entry. `hash` covers every other field, `prev` chains it to the entry before. */
export interface Receipt {
    readonly seq: number;
    readonly ts: string;
    readonly shift: string;
    readonly kind: string;
    readonly actor: string;
    readonly job?: string;
    readonly data: Readonly<Record<string, unknown>>;
    readonly prev: string;
    readonly hash: string;
}
export type ReceiptDraft = Omit<Receipt, "seq" | "ts" | "prev" | "hash" | "shift">;
/** Injectable clock, so tests and the simulation can control time. */
export interface Clock {
    now(): Date;
    sleep(ms: number): Promise<void>;
}
