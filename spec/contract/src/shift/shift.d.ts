import { type ModelProvider } from "@future-agi/omega-core";
import type { AlibiConfig } from "../config.ts";
import type { Clock } from "../types.ts";
export interface CrewOptions {
    /** A model provider to use instead of the configured one. The simulation and the tests pass one. */
    readonly brain?: ModelProvider;
    readonly clock?: Clock;
    /** Called with every log line as it is written. */
    readonly onLine?: (line: string) => void;
}
/** Works the shift in `runDir` until it is over. Returns the process exit code. */
export declare function runCrew(config: AlibiConfig, runDir: string, options?: CrewOptions): Promise<number>;
