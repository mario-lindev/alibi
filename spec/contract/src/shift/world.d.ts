import { SubagentSupervisor } from "@future-agi/omega-core";
import type { AlibiConfig } from "../config.ts";
import { Effects } from "../ledger/effects.ts";
import { Ledger } from "../ledger/ledger.ts";
import type { Clock } from "../types.ts";
import { Git } from "../world/git.ts";
import { GitHub } from "../world/github.ts";
import { Sonar } from "../world/sonar.ts";
import { Tirion } from "../world/tirion.ts";
import { Chaos } from "./chaos.ts";
import { Lessons } from "./lessons.ts";
export interface World {
    readonly config: AlibiConfig;
    /** The shift's record: ledger, log, reports and Tirion's own result files. Safe to publish. */
    readonly runDir: string;
    /** The shift's working state: checkpoints, session stores, worktrees, locks. Never published. */
    readonly workDir: string;
    readonly shift: string;
    readonly ledger: Ledger;
    readonly effects: Effects;
    readonly git: Git;
    readonly github: GitHub;
    readonly sonar: Sonar;
    readonly tirion: Tirion;
    readonly tirionBin: string;
    readonly supervisor: SubagentSupervisor;
    readonly clock: Clock;
    readonly chaos: Chaos;
    /** The reduced environment handed to anything that runs the target's code. */
    readonly env: Record<string, string>;
    readonly lessons: Lessons;
}
/** Resolves a program to an absolute path, or explains what is missing. */
export declare function requireBinary(name: string, what: string): string;
export declare function openWorld(config: AlibiConfig, runDir: string, clock?: Clock): World;
