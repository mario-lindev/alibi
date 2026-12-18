import type { JsonObject, ToolDefinition } from "@future-agi/omega-core";
import type { Job, Receipt } from "../types.ts";
import type { World } from "./world.ts";
export declare const ANY: JsonObject;
export declare const TEXT: JsonObject;
export declare const OBJECT: JsonObject;
/**
 * Declares a deterministic workflow step as an Omega tool. Every step is safe to run again after a
 * crash (its side effects go through `Effects`), which is what `idempotent` tells Omega.
 */
export declare function step<I>(name: string, description: string, properties: Record<string, JsonObject>, run: (input: I) => Promise<unknown>): ToolDefinition;
/** Writes a receipt about `job`, stamped with the attempt it belongs to. */
export declare function jobNote(world: World, job: Job, actor: string, kind: string, msg: string, data?: Record<string, unknown>): Receipt;
export declare function worktreeOf(world: World, job: Job): string;
