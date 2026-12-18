import { type OmegaWorkflow, type ToolDefinition } from "@future-agi/omega-core";
import { type Crew } from "../agents/crew.ts";
import type { Job, JobResult } from "../types.ts";
import type { World } from "./world.ts";
/** Records how an attempt ended and, when the job is over, clears its worktree. */
export declare function closeAttempt(world: World, job: Job, result: JobResult): Promise<JobResult>;
export declare function jobTools(world: World): ToolDefinition[];
export declare function jobWorkflow(crew: Crew): OmegaWorkflow;
