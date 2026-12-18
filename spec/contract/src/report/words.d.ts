import { type CaseOutcome, type ShiftFacts } from "./facts.ts";
export declare const OUTCOME_LABEL: Readonly<Record<CaseOutcome, string>>;
/** `text` as a sentence: a capital first, a full stop last. */
export declare function sentence(text: string): string;
/** A duration in words for the voice briefing, such as `6 hours 12 minutes`. */
export declare function spokenDuration(ms: number): string;
/** The narration used when the Scribe's answer cannot be read. Dry, and only what the facts say. */
export declare function standardNarration(facts: ShiftFacts): {
    lede: string;
    signoff: string;
};
export declare function narrationOf(facts: ShiftFacts): {
    lede: string;
    signoff: string;
    by: string;
};
/** One honest sentence per thing that went wrong. Empty when nothing did. */
export declare function wentWrong(facts: ShiftFacts): string[];
export declare function markdownReport(facts: ShiftFacts): string;
/** A short digest for a chat message. */
export declare function chatDigest(facts: ShiftFacts): string;
/** The voice briefing: about a minute, written to be heard, not read. */
export declare function voiceScript(facts: ShiftFacts): string;
