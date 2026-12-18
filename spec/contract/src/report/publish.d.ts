import { type ShiftFacts } from "./facts.ts";
export declare const REPORT_FILES: readonly ["report.html", "report.md", "comic.svg", "voice.txt", "facts.json"];
export interface Published {
    readonly facts: ShiftFacts;
    readonly files: readonly string[];
}
export declare function publishReports(runDir: string): Published;
/**
 * Reads the voice briefing aloud into `voice.m4a` where the machine has a speech program
 * (`say` on macOS). Returns the file name, or undefined when there is no voice to be had.
 */
export declare function recordVoice(runDir: string, pathVar?: string): Promise<string | undefined>;
