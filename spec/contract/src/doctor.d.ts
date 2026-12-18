/**
 * `alibi doctor`: checks, before the team goes home, that a shift can actually run. Each check
 * says what it found and, when something is missing, what to do about it.
 */
import type { AlibiConfig } from "./config.ts";
export interface DoctorCheck {
    readonly name: string;
    readonly level: "ok" | "warn" | "fail";
    readonly detail: string;
}
export interface DoctorOptions {
    /** Also ask Tirion a question, which proves a model is connected (it uses a little of it). */
    readonly deep: boolean;
}
export declare function runChecks(config: AlibiConfig, options: DoctorOptions): Promise<DoctorCheck[]>;
