import { type OmegaWorkflow, type ToolDefinition } from "@future-agi/omega-core";
import { type Crew } from "../agents/crew.ts";
import type { Candidate } from "../types.ts";
import type { World } from "./world.ts";
export declare function jobIdFor(candidate: Candidate): string;
export declare function branchFor(candidate: Candidate): string;
export declare function planTools(world: World): ToolDefinition[];
export declare function planWorkflow(crew: Crew): OmegaWorkflow;
