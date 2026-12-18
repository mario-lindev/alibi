import type { ShiftFacts } from "./facts.ts";
/** Only web links are ever written into the page; anything else is dropped. */
export declare function safeUrl(url: string | undefined): string;
/** The night on one line: each job as a bar from start to finish, each interruption as a red tick. */
export declare function timelineStrip(facts: ShiftFacts): string;
/** The dashboard as a complete HTML document. */
export declare function dashboardHtml(facts: ShiftFacts): string;
