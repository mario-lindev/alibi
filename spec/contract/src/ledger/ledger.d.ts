import type { Clock, Receipt, ReceiptDraft } from "../types.ts";
export declare const GENESIS: string;
export interface ChainProblem {
    readonly seq: number;
    readonly problem: string;
}
export declare function receiptHash(receipt: Omit<Receipt, "hash">): string;
/** Checks sequence numbers, back-links and hashes. An empty list is a valid chain. */
export declare function verifyChain(receipts: readonly Receipt[]): ChainProblem[];
export interface LedgerDamage {
    /** Line number in `ledger.jsonl`, counting from 1. */
    readonly line: number;
    readonly problem: string;
}
export interface LedgerFile {
    /** The receipts before the first damaged line, in order. */
    readonly receipts: Receipt[];
    /** Complete lines that are not receipts. Nothing after the first of them is read. */
    readonly damage: LedgerDamage[];
    /** True when the file ends in a partial line, as a power cut in the middle of a write leaves. */
    readonly tornTail: boolean;
}
/**
 * Reads a shift's ledger file and says what state it is in. A line counts once its newline is on
 * disk: text after the last newline is a write a power cut interrupted, and is left out.
 */
export declare function inspectLedger(dir: string): LedgerFile;
/** The first reason not to trust a ledger file, in words, or undefined when it reads and links cleanly. */
export declare function ledgerFault(file: LedgerFile): string | undefined;
export declare class Ledger {
    readonly dir: string;
    readonly shift: string;
    readonly path: string;
    readonly logPath: string;
    /** Called with each log line as it is written, so a foreground crew can show its work. */
    onLine: (line: string) => void;
    private readonly clock;
    private readonly entries;
    constructor(dir: string, shift: string, clock: Clock);
    /** Writes one receipt to disk (fsynced) and returns it. */
    append(draft: ReceiptDraft): Receipt;
    /** Shorthand for the common case: a receipt whose data is a message plus some evidence. */
    note(actor: string, kind: string, msg: string, data?: Record<string, unknown>, job?: string): Receipt;
    all(): readonly Receipt[];
    ofKind(kind: string): Receipt[];
    last(): Receipt | undefined;
}
/**
 * The receipts of a ledger file, read without opening it for writing: everything up to the first
 * damaged line, if there is one. Use `inspectLedger` when the damage itself matters.
 */
export declare function readLedger(dir: string): Receipt[];
