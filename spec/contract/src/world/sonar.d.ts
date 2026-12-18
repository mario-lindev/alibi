/**
 * SonarQube Cloud / Server, through its Web API.
 *
 * The crew uses SonarQube twice: the scout reads open issues to find work, and the gate step reads
 * the quality gate of the pull request Tirion's change went into. A public project needs no token;
 * when one is configured it is sent as a bearer token and never logged.
 */
import type { SonarConfig } from "../config.ts";
import type { GateReading, SonarIssue } from "../types.ts";
export type FetchLike = (url: string, init?: {
    headers?: Record<string, string>;
}) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
    text(): Promise<string>;
}>;
export interface RuleInfo {
    readonly key: string;
    readonly name: string;
    readonly description: string;
}
export interface IssueQuery {
    readonly types: readonly string[];
    readonly severities: readonly string[];
    readonly limit: number;
}
/** `1h30min`, `45min`, `2d` (8-hour days, as SonarQube counts) -> minutes. */
export declare function effortToMinutes(effort: string | undefined): number;
/** Strips tags from a rule's HTML description and squeezes whitespace, for use in a brief. */
export declare function htmlToText(html: string, max?: number): string;
export declare class Sonar {
    private readonly config;
    private readonly token;
    private readonly fetchImpl;
    constructor(config: SonarConfig, token: string | undefined, fetchImpl?: FetchLike);
    private get;
    /** Dashboard link for a pull request, for receipts and the morning report. */
    pullRequestUrl(pr: number): string;
    issueUrl(issueKey: string): string;
    /** Open issues on the main branch, cheapest first, so one night pays off as many as it can. */
    openIssues(query: IssueQuery): Promise<SonarIssue[]>;
    rule(key: string): Promise<RuleInfo>;
    /**
     * The quality gate for pull request `pr`, but only once SonarQube has analysed commit `sha`.
     * Returns undefined while that analysis is still pending, so the caller can wait and ask again.
     */
    pullRequestGate(pr: number, sha: string): Promise<GateReading | undefined>;
    /** The quality gate of the main branch: the number the morning report leads with. */
    mainGate(): Promise<string>;
}
