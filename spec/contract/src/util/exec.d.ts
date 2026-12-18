export interface ExecOptions {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly input?: string;
    readonly timeoutMs?: number;
    /** Keep at most this many characters of each stream (the tail is kept). */
    readonly maxOutput?: number;
}
export interface ExecResult {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly durationMs: number;
    readonly timedOut: boolean;
}
/**
 * Resolves a program name to an absolute path by searching PATH once, the way a shell would.
 * Spawning an absolute path means a later change of PATH cannot swap the program under the crew.
 */
export declare function resolveBinary(name: string, pathVar?: string): string | undefined;
/** Runs `binary` with `args`. Never rejects for a non-zero exit: the caller decides what it means. */
export declare function exec(binary: string, args: readonly string[], options?: ExecOptions): Promise<ExecResult>;
/** Like `exec`, but throws with the program's stderr when it exits non-zero. */
export declare function execOk(binary: string, args: readonly string[], options?: ExecOptions): Promise<string>;
/**
 * Text the crew keeps (in a receipt, a pull request, the morning report) may be published. So it
 * does not say where on this machine things live, and it carries no password: the directory a
 * program ran in becomes ".", the home directory "~", and whatever stands before the "@" of a URL
 * (a user name, a token, a password) becomes "***".
 */
export declare function discreet(text: string, cwd?: string): string;
/** The last `count` non-empty lines of some output, for receipts and feedback. */
export declare function lastLines(text: string, count: number): string;
/** True when a process with this id exists (it may belong to someone else). */
export declare function isAlive(pid: number): boolean;
