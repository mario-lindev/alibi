export interface SuperviseOptions {
    readonly runDir: string;
    readonly workDir: string;
    /** The command that runs one crew process: the program, then its arguments. */
    readonly command: readonly string[];
    readonly maxRestarts: number;
    readonly env?: NodeJS.ProcessEnv;
    /** Milliseconds to wait before restart number `restart` (1-based). */
    readonly backoffMs?: (restart: number) => number;
    /** Called with the supervisor's own log lines. */
    readonly onLine?: (line: string) => void;
    /** Where the crew's own output goes. `inherit` (the default) shows it in this terminal. */
    readonly stdio?: "inherit" | "ignore";
    /** Keep the machine from idle-sleeping until the supervisor exits (macOS only; ignored elsewhere). */
    readonly keepAwake?: boolean;
}
export interface SupervisorState {
    readonly supervisorPid: number;
    readonly crewPid: number;
}
export declare function supervisorFile(workDir: string): string;
export declare function readSupervisor(workDir: string): SupervisorState | undefined;
/** Keeps a crew running until its shift is over. Returns the exit code for the supervisor process. */
export declare function supervise(options: SuperviseOptions): Promise<number>;
