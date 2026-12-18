/**
 * The triage workflow: a chore that changes no code.
 *
 *   clerk ─ label
 *
 * The Clerk (an Omega agent) reads one unlabelled issue and proposes labels. `label` keeps only
 * labels the law allows, applies them, and leaves a short fixed-form comment. The issue text is
 * written by strangers, so nothing the Clerk says is used except allowed labels and a reason with
 * links and mentions stripped.
 */
import { type OmegaWorkflow, type ToolDefinition } from "@future-agi/omega-core";
import { type Crew } from "../agents/crew.ts";
import type { Job } from "../types.ts";
import type { World } from "./world.ts";
export declare function issueNumberOf(job: Job): number;
export declare function triageTools(world: World): ToolDefinition[];
export declare function triageWorkflow(crew: Crew): OmegaWorkflow;
