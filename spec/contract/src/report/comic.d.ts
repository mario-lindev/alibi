import { type ShiftFacts } from "./facts.ts";
export declare function escapeXml(text: string): string;
/** Breaks `text` into lines of at most `width` characters, on spaces. */
export declare function wrapText(text: string, width: number, maxLines?: number): string[];
/** The strip as a standalone SVG document. */
export declare function comicStrip(facts: ShiftFacts): string;
