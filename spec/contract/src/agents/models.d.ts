import { type ModelProvider, type ModelRequest } from "@future-agi/omega-core";
import type { AlibiConfig } from "../config.ts";
export declare const TIRION_BRAIN_ID = "tirion";
/** Flattens an Omega request into one plain prompt: instructions first, then the conversation. */
export declare function requestToPrompt(request: ModelRequest): string;
export interface TirionBrainOptions {
    readonly bin: string;
    readonly cwd: string;
    /** Where answers are written before they are read back. */
    readonly scratchDir: string;
    readonly env: Record<string, string>;
    readonly timeoutSec: number;
}
/** The exact command line for one question to Tirion. */
export declare function tirionAskArgs(resultFile: string, timeoutSec: number): string[];
/** An Omega model provider that answers by asking Tirion a question in ask mode. */
export declare function createTirionBrain(options: TirionBrainOptions): ModelProvider;
/** What an agent "says" when its model gave no answer. It is not JSON, so every reader falls back to its default. */
export declare const NO_ANSWER = "(no answer: the model was unavailable)";
/**
 * Wraps a provider so a failed or empty answer becomes `NO_ANSWER` instead of failing the whole
 * workflow. The crew then uses its deterministic default for that decision, and `onFailure`
 * records that it had to.
 */
export declare function neverFailing(inner: ModelProvider, onFailure: (agent: string, error: string) => void): ModelProvider;
/**
 * Builds the provider named by `config.model.spec`. `tirionBin` is the resolved Tirion program.
 * Tirion's answer files go under `workDir`, the shift's working state, which is never published.
 */
export declare function buildBrain(config: AlibiConfig, tirionBin: string, workDir: string): ModelProvider;
