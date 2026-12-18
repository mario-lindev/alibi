/**
 * Side effects that survive a restart.
 *
 * Omega's checkpoints make sure a *finished* step never runs again. The step that was running when
 * the plug was pulled does run again, and nobody can know how far it got. So every side effect
 * (run Tirion, push a branch, open a pull request, merge) goes through `Effects.run`:
 *
 *   1. already recorded as done  -> return the recorded result, do nothing;
 *   2. otherwise record the intent, and if an earlier try is on record (one that went quiet when
 *      its process died, or one that said it failed), *look at the world*: if the effect is
 *      already there (the branch is pushed, the pull request exists), record it as done without
 *      repeating it;
 *   3. otherwise perform it and record how it went: done, or failed with the reason.
 *
 * An effect with no way to look (`reconcile`) is declared `idempotent` when doing it twice changes
 * nothing. One that is neither (a chat webhook cannot be asked what it received) is done again
 * after an earlier try, and its receipt says `repeated`, so the ledger never claims more than it
 * knows.
 *
 * The receipts this leaves are what `audit` checks to prove no effect happened twice.
 */
import type { Ledger } from "./ledger.ts";
export interface EffectSpec<T> {
    /** Unique per logical side effect, stable across restarts, e.g. `pr:open:alibi/s1481-ab12cd34`. */
    readonly key: string;
    readonly actor: string;
    readonly job?: string;
    /** What the effect is, in words, for the log. */
    readonly what: string;
    /** Looks at the outside world and returns the result if the effect already happened. */
    readonly reconcile?: () => Promise<T | undefined>;
    /** True when doing it twice leaves the world as doing it once does (a label that is already there). */
    readonly idempotent?: boolean;
    readonly perform: () => Promise<T>;
}
/**
 * How an effect came to be done. `performed`: done now. `reconciled`: found already in place after
 * a restart. `replayed`: the ledger already had it. `repeated`: done again with no way to see
 * whether an earlier try landed, so it may have happened twice.
 */
export type EffectVia = "performed" | "reconciled" | "replayed" | "repeated";
export interface EffectResult<T> {
    readonly value: T;
    readonly via: EffectVia;
}
/** A hidden line for a comment's body, so a later run can find the comment an effect left. */
export declare function effectMarker(key: string): string;
export declare class Effects {
    private readonly ledger;
    private readonly afterPerform;
    /** `afterPerform` runs between an effect and its receipt; the crash drill hooks in there. */
    constructor(ledger: Ledger, afterPerform?: (key: string) => void);
    /** True when an earlier process announced this effect, whether or not it finished it. */
    started(key: string): boolean;
    private recorded;
    run<T>(spec: EffectSpec<T>): Promise<EffectResult<T>>;
    /** Performs the effect. A failure is recorded before it is passed on, so no intent is left dangling. */
    private perform;
    private done;
}
