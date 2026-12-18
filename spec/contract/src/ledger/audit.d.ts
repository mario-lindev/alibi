/**
 * The audit behind `alibi verify`: checks that anyone can run against a shift's ledger to see
 * whether the morning report can be believed.
 *
 *   1. the receipt chain is intact (nothing edited, dropped or reordered, no unreadable line);
 *   2. no side effect happened twice, restarts included, and none is left unaccounted for;
 *   3. every merge is backed by green tests, a SonarQube gate that was OK for the merged commit
 *      with no new issues, the Inspector's verdict and the law's ruling;
 *   4. what was committed is exactly what was tested;
 *   5. every job has one ending, and a closed shift leaves no attempt open.
 *
 * The audit reads receipts and nothing else. It does not call the law or the evidence gatherer:
 * it is a second reading of the same facts, so a mistake there is not repeated here.
 *
 * What it cannot show: a hash chain proves that what is there was not edited, not that nothing was
 * cut from the end. A finished shift ends with a `report.written` receipt, and `sealCheck` ties
 * the ledger to a seal quoted somewhere else (the morning report, the chat digest).
 */
import type { Receipt } from "../types.ts";
import { type LedgerDamage } from "./ledger.ts";
export interface AuditCheck {
    readonly name: string;
    readonly ok: boolean;
    readonly detail: string;
}
/** Runs the five checks. `damage` is what `inspectLedger` found wrong with the file itself, if anything. */
export declare function audit(receipts: readonly Receipt[], damage?: readonly LedgerDamage[]): AuditCheck[];
export declare function auditPassed(checks: readonly AuditCheck[]): boolean;
/** True when the ledger ends with the morning report's receipt: the shift is over and nothing was cut from the end. */
export declare function isFinished(receipts: readonly Receipt[]): boolean;
/**
 * Ties the ledger to a seal quoted somewhere else: a receipt's hash, or its first twelve or more
 * characters, copied from a morning report or a chat digest. If a receipt of an intact chain
 * carries it, everything up to that receipt is exactly what it was when the seal was quoted.
 */
export declare function sealCheck(receipts: readonly Receipt[], seal: string): AuditCheck;
