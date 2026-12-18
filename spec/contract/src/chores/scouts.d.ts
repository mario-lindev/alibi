import type { AlibiConfig } from "../config.ts";
import type { Candidate, ChoreId } from "../types.ts";
import type { GitHub } from "../world/github.ts";
import type { Sonar } from "../world/sonar.ts";
export declare const CHORE_TAG: Readonly<Record<ChoreId, string>>;
/** Every open SonarQube issue, cheapest first. The law, not the scout, decides which are attempted. */
export declare function scoutSonarDebt(sonar: Sonar, limit: number): Promise<Candidate[]>;
/** Reads the output of `npm outdated --json` into candidates for updates within the same major. */
export declare function parseOutdated(json: string): Candidate[];
export declare function scoutDeps(config: AlibiConfig, dir: string, env: Record<string, string>): Promise<Candidate[]>;
export interface TestFailure {
    readonly name: string;
    readonly file?: string;
}
/** Failing test names in the output of node:test, TAP or Jest-style reporters, with files when shown. */
export declare function parseFailures(output: string): TestFailure[];
/** A reporter's absolute path, made relative to the checkout it was run in; other paths are kept. */
export declare function relativeTo(dir: string, file: string): string;
/** Runs the tests several times; a test that fails on some runs but not all is flaky. */
export declare function scoutFlaky(config: AlibiConfig, dir: string, env: Record<string, string>): Promise<Candidate[]>;
/** Open issues with no label yet. */
export declare function scoutTriage(github: GitHub, limit: number): Promise<Candidate[]>;
