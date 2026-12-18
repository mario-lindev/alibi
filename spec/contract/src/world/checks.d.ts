/**
 * Runs the target's own checks (its test command) inside a job's worktree.
 *
 * The command runs with a reduced environment: only the variables the config lists reach it, so a
 * change under test cannot read the crew's tokens.
 */
import type { CheckResult } from "../types.ts";
export interface CheckOptions {
    readonly cwd: string;
    readonly env: Record<string, string>;
    readonly timeoutMs?: number;
}
/**
 * Runs `command` once. A missing program is a failed check, not an exception. The command is shown
 * as it was given. The end of its output is kept, made discreet first: a stack trace names a file
 * as `./test/x.test.js`, not by where the worktree is on this machine.
 */
export declare function runCheck(command: readonly string[], options: CheckOptions): Promise<CheckResult>;
/** Runs `command` up to `runs` times and stops at the first failure. Proof for a flaky-test fix. */
export declare function runCheckRepeatedly(command: readonly string[], runs: number, options: CheckOptions): Promise<CheckResult>;
