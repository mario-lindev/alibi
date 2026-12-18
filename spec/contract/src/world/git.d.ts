import type { DiffStats } from "../types.ts";
/** Every branch the crew makes starts with this, and `push` refuses any branch that does not. */
export declare const BRANCH_PREFIX = "alibi/";
/**
 * Git never stops to ask a question at night. With this in its environment a missing credential
 * is an error the crew can record, not a prompt that nobody is there to answer.
 */
export declare const QUIET_GIT: Readonly<Record<string, string>>;
export declare const BOT_NAME = "Alibi night shift";
export declare const BOT_EMAIL = "alibi-night-shift@users.noreply.github.com";
export declare class Git {
    private readonly bin;
    private readonly repoPath;
    constructor(bin: string, repoPath: string);
    private run;
    fetch(): Promise<void>;
    /** Creates the job's worktree on `branch` from `origin/<base>`, or reuses the one a dead process left. */
    ensureWorktree(dir: string, branch: string, base: string): Promise<{
        created: boolean;
    }>;
    removeWorktree(dir: string): Promise<void>;
    stageAll(dir: string): Promise<void>;
    /**
     * What is staged in the worktree, compared with `base`: files and line counts. Lines in
     * `uncounted` files (lockfiles) are left out of the totals; the files themselves are listed.
     */
    diffStats(dir: string, base: string, uncounted?: readonly string[]): Promise<DiffStats>;
    /** The commit a worktree's branch forked from `origin/<base>`: what its change is measured against. */
    forkPoint(dir: string, base: string): Promise<string>;
    /**
     * A detached worktree at `origin/<base>` for scouts that must look at files, refreshed on every
     * call. The crew never touches the checkout a person works in.
     */
    scoutWorktree(dir: string, base: string): Promise<void>;
    /** A patch in one fixed form, whatever the machine's git settings say about prefixes or diff tools. */
    private patch;
    /** A fingerprint of the staged change. The commit step refuses a change whose fingerprint moved. */
    diffHash(dir: string, base: string): Promise<string>;
    /** The same fingerprint, taken from commit `sha` itself: proof of what the commit holds, not of what was meant to go in. */
    commitHash(dir: string, base: string, sha: string): Promise<string>;
    headSha(dir: string): Promise<string>;
    baseSha(base: string): Promise<string>;
    /**
     * Commits what is staged as the bot. If there is nothing to commit, returns the current head, so
     * running it again after a crash changes nothing. The target's commit hooks are skipped
     * (`--no-verify`): nobody is there to answer one at night, and the change has already been
     * through the tests and still has the SonarQube gate ahead of it.
     */
    commit(dir: string, message: string): Promise<string>;
    /**
     * Pushes the worktree's head to `branch` on the remote. Only the crew's own branches: any other
     * name is refused before git is called. The lease makes the push fail, not overwrite, if someone
     * else moved the branch.
     */
    push(dir: string, branch: string): Promise<void>;
    /** The commit `branch` points at on the remote, or undefined when the remote has no such branch. */
    remoteSha(branch: string): Promise<string | undefined>;
}
