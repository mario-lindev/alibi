import type { AlibiConfig } from "../config.ts";
export declare function workDirFor(config: AlibiConfig, runDir: string): string;
/** Every shift that has a ledger, oldest first (shift ids sort by time). */
export declare function runDirs(runsDir: string): string[];
/** The newest shift whose morning report is not written yet: the one to carry on with. */
export declare function unfinishedRun(runsDir: string): string | undefined;
/** The shift a command is about: the one named (an id or a path), else the newest. */
export declare function pickRun(config: AlibiConfig, named: string | undefined): string | undefined;
/** A directory for a shift opening at `now` that no earlier shift has used (a second shift in the same minute gets `-2`). */
export declare function newRunDir(runsDir: string, now: Date): string;
