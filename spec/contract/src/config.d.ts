export interface TargetConfig {
    /** `owner/name` on GitHub. */
    readonly repo: string;
    /** Local clone of the target repository. */
    readonly path: string;
    readonly defaultBranch: string;
    readonly testCommand: readonly string[];
    readonly installCommand: readonly string[];
}
export interface SonarConfig {
    readonly hostUrl: string;
    readonly projectKey: string;
    readonly organization: string;
    readonly tokenEnv: string;
    readonly gateTimeoutSec: number;
    readonly pollSec: number;
}
export interface TirionConfig {
    readonly bin: string;
    readonly timeoutSec: number;
    readonly access: string;
    /** Environment variables the Tirion worker may see. Everything else is withheld from it. */
    readonly passEnv: readonly string[];
    readonly extraArgs: readonly string[];
}
export interface ModelConfig {
    /**
     * What the crew's own agents think with. `tirion` (the default) asks Tirion in its read-only
     * ask mode, so one model connection serves the whole crew. Anything else is an Omega model
     * spec such as `ollama:qwen3:8b`, `openai:gpt-4o-mini` or `anthropic:claude-sonnet-4-6`.
     */
    readonly spec: string;
    readonly timeoutSec: number;
}
export interface LawConfig {
    readonly maxJobsPerShift: number;
    readonly maxAttempts: number;
    readonly maxChangedFiles: number;
    readonly maxChangedLines: number;
    readonly protectedPaths: readonly string[];
    readonly allowRules: readonly string[];
    readonly denyRules: readonly string[];
    readonly allowSeverities: readonly string[];
    readonly allowTypes: readonly string[];
    readonly maxEffortMin: number;
    /** Files whose line counts are not held against `maxChangedLines` (lockfiles change in bulk). */
    readonly uncountedFiles: readonly string[];
    /** Labels the triage chore may put on an issue. Anything else a model proposes is dropped. */
    readonly allowLabels: readonly string[];
    /** Nights to leave a candidate alone after the crew parked it or failed on it. */
    readonly cooldownNights: number;
    /** `auto` merges when every receipt is green; `pr-only` always leaves the pull request for a person. */
    readonly merge: "auto" | "pr-only";
}
export interface ShiftConfig {
    readonly hours: number;
    /** How often the crew looks for new work once the queue is empty. */
    readonly patrolMinutes: number;
    readonly heartbeatMinutes: number;
    /** Breathing room between jobs, so the crew never hammers an API. */
    readonly pauseBetweenJobsSec: number;
    readonly runsDir: string;
    /** Where the crew keeps what it learned across nights. */
    readonly stateDir: string;
    /** How many times the supervisor restarts a crashed crew before giving up. */
    readonly maxRestarts: number;
    /** Close the shift as soon as a patrol finds nothing left to do, instead of patrolling until the hours are up. */
    readonly stopWhenIdle: boolean;
    /** Keep the machine from idle-sleeping while a shift runs (macOS: `caffeinate`). */
    readonly keepAwake: boolean;
}
export interface ChoreSwitches {
    readonly "sonar-debt": boolean;
    readonly deps: boolean;
    readonly flaky: boolean;
    readonly triage: boolean;
}
export interface ChoreCommands {
    /** Lists outdated packages as `npm outdated --json` does. */
    readonly depsOutdated: readonly string[];
    /** The test command the flaky chore runs repeatedly. Empty means `target.testCommand`. */
    readonly flakyTest: readonly string[];
    readonly flakyRuns: number;
    readonly sonarIssueLimit: number;
    readonly triageIssueLimit: number;
}
export interface ReportConfig {
    readonly slackWebhookEnv: string;
    readonly discordWebhookEnv: string;
    readonly voice: boolean;
}
export interface AlibiConfig {
    readonly target: TargetConfig;
    readonly sonar: SonarConfig;
    readonly tirion: TirionConfig;
    readonly githubBin: string;
    readonly gitBin: string;
    readonly model: ModelConfig;
    readonly law: LawConfig;
    readonly shift: ShiftConfig;
    readonly chores: ChoreSwitches;
    readonly choreCommands: ChoreCommands;
    readonly report: ReportConfig;
    /** `simulation` is set by the demo and the tests; it is stamped on every receipt and report. */
    readonly mode: "live" | "simulation";
}
export declare const DEFAULTS: AlibiConfig;
/** Merges `override` over `base`, one level of nesting at a time. Arrays and scalars replace. */
export declare function mergeConfig<T>(base: T, override: unknown): T;
/** Problems that would make a live shift pointless, each in words a person can act on. */
export declare function configProblems(config: AlibiConfig): string[];
export declare function loadConfig(cwd: string, file?: string, overrides?: unknown): AlibiConfig;
