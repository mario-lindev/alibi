import { type SubagentSupervisor } from "@future-agi/omega-core";
import type { TirionConfig } from "../config.ts";
import type { TirionOutcome } from "../types.ts";
export interface TirionTask {
    /** The task in plain words. Sent on stdin, never on the command line. */
    readonly brief: string;
    /** The job's git worktree: the only place Tirion may write. */
    readonly cwd: string;
    /** Caller-chosen session id: letters, digits, `.`, `_`, `-`; must not start with `sess_`. */
    readonly sessionId: string;
    readonly resultFile: string;
    readonly lastMessageFile: string;
    readonly job: string;
    /** Where the worker's shim keeps its process id while it runs, so a restarted crew can wait for it to stop. */
    readonly lockFile?: string;
}
/** The exact command line for one headless run. Exported so tests and docs can show it. */
export declare function tirionArgs(config: TirionConfig, task: TirionTask): string[];
/** Only the variables named in `passEnv` reach the worker; tokens the crew holds do not. */
export declare function workerEnv(config: TirionConfig, source?: NodeJS.ProcessEnv): Record<string, string>;
/** Reads a finished run's result file, or undefined when Tirion never got to write one. */
export declare function readTirionResult(task: TirionTask, durationMs?: number, resumed?: boolean): TirionOutcome | undefined;
export declare class Tirion {
    private readonly config;
    private readonly bin;
    private readonly supervisor;
    constructor(config: TirionConfig, bin: string, supervisor: SubagentSupervisor);
    /**
     * After a restart: waits until the worker a dead crew left behind has stopped. Its shim stops it
     * within moments of the crew dying; this makes sure two Tirions never edit the same worktree.
     * A lock nobody holds any more (a power cut took the shim too) is cleared at once.
     */
    settle(task: TirionTask, timeoutMs?: number): Promise<void>;
    /** Runs (or, after a crash, resumes) one Tirion session and waits for it to end. */
    run(task: TirionTask, resumed: boolean): Promise<TirionOutcome>;
}
