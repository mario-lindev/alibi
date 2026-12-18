/**
 * GitHub, through the `gh` command line. The crew never handles a token: `gh` uses the login it
 * already has (or GH_TOKEN in CI). Every call asks for JSON, so nothing is scraped from text.
 */
import type { PullRequest } from "../types.ts";
export interface NewPullRequest {
    readonly branch: string;
    readonly base: string;
    readonly title: string;
    readonly body: string;
}
export interface Issue {
    readonly number: number;
    readonly title: string;
    readonly body: string;
    readonly labels: readonly string[];
    readonly url: string;
}
export declare class GitHub {
    private readonly bin;
    private readonly repo;
    constructor(bin: string, repo: string);
    private json;
    /** The newest pull request for `branch`, whatever its state, or undefined. */
    findPr(branch: string): Promise<PullRequest | undefined>;
    /** Branch names of every open pull request, in one call. */
    openPrBranches(): Promise<Set<string>>;
    createPr(pr: NewPullRequest): Promise<PullRequest>;
    viewPr(number: number): Promise<PullRequest>;
    /** Squash-merges, and only if the head is still the commit the receipts are about. */
    mergePr(number: number, headSha: string): Promise<void>;
    /** True when a comment on pull request or issue `number` contains `marker`. */
    hasComment(kind: "pr" | "issue", number: number, marker: string): Promise<boolean>;
    commentOnPr(number: number, body: string): Promise<void>;
    openIssues(limit?: number): Promise<Issue[]>;
    labelIssue(number: number, labels: readonly string[]): Promise<void>;
    commentOnIssue(number: number, body: string): Promise<void>;
}
