/**
 * The facts of a shift, folded from its ledger.
 *
 * Every number and every sentence of evidence in the morning report comes from here, and this
 * reads nothing but receipts. The Scribe's narration is the only part a model writes, and it is
 * shown apart from the facts.
 */
import { type AuditCheck } from "../ledger/audit.ts";
import type { LedgerDamage } from "../ledger/ledger.ts";
import type { Assessment, CheckResult, ChoreId, DiffStats, GateReading, JobOutcome, Receipt, TirionOutcome, Verdict } from "../types.ts";
export type CaseOutcome = JobOutcome | "in-flight" | "not-reached";
export interface TimelineEntry {
    readonly ts: string;
    readonly actor: string;
    readonly msg: string;
}
export interface CaseFile {
    readonly job: string;
    readonly chore: ChoreId;
    readonly title: string;
    readonly file: string;
    readonly rule: string;
    readonly url: string;
    readonly effortMin: number;
    readonly outcome: CaseOutcome;
    readonly reason: string;
    readonly attempts: number;
    readonly pr?: number;
    readonly prUrl?: string;
    readonly startedAt?: string;
    readonly closedAt?: string;
    readonly durationMs: number;
    readonly counsel?: Assessment & {
        readonly by: string;
    };
    readonly tirion?: TirionOutcome;
    readonly diff?: DiffStats;
    readonly tests?: CheckResult;
    readonly gate?: GateReading;
    readonly inspector?: Verdict & {
        readonly by: string;
    };
    readonly timeline: readonly TimelineEntry[];
}
export interface Interruption {
    /** `killed`: the crew died mid-step. `stopped`: it was asked to stop and did so cleanly. */
    readonly cause: "killed" | "stopped";
    /** The last receipt before the lights went out. */
    readonly darkAt: string;
    readonly resumedAt: string;
    /** What the crew was doing, in words. */
    readonly during: string;
    /** The first step that ran after the restart. */
    readonly pickedUpAt: string;
}
export interface Totals {
    readonly merged: number;
    readonly prOpen: number;
    readonly parked: number;
    readonly skipped: number;
    readonly failed: number;
    readonly done: number;
    readonly inFlight: number;
    readonly notReached: number;
    readonly retries: number;
}
export interface ShiftFacts {
    readonly shift: string;
    readonly mode: string;
    readonly repo: string;
    readonly brain: string;
    readonly openedAt: string;
    readonly closedAt?: string;
    readonly lastAt: string;
    readonly durationMs: number;
    readonly cases: readonly CaseFile[];
    readonly dismissed: ReadonlyArray<{
        readonly title: string;
        readonly reasons: readonly string[];
    }>;
    readonly heldBack: number;
    readonly totals: Totals;
    /** Minutes of SonarQube-estimated debt the merged fixes paid off. */
    readonly minutesPaidOff: number;
    readonly interruptions: readonly Interruption[];
    readonly effects: {
        readonly performed: number;
        readonly reconciled: number;
        readonly replayed: number;
    };
    readonly modelOutages: number;
    /** Times an agent's answer could not be read and the deterministic default was used. */
    readonly fallbacks: number;
    readonly scoutFailures: readonly string[];
    /** Times a deterministic rule overruled what an agent proposed, each in a sentence. */
    readonly overruled: readonly string[];
    readonly heartbeats: number;
    readonly patrols: number;
    readonly receipts: number;
    readonly head: string;
    readonly audit: readonly AuditCheck[];
    readonly verified: boolean;
    readonly narration?: {
        readonly lede: string;
        readonly signoff: string;
        readonly by: string;
    };
}
/** Everything the morning report says, computed from the ledger and nothing else. */
export declare function shiftFacts(receipts: readonly Receipt[], damage?: readonly LedgerDamage[]): ShiftFacts;
/** The cases a person should look at first: anything that did not end cleanly. */
export declare function troubles(facts: ShiftFacts): CaseFile[];
