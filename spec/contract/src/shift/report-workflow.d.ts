/**
 * The report workflow, the shift's last handoff:
 *
 *   casefile ─ scribe ─ publish
 *
 * `casefile` folds the ledger into a fact sheet. The Scribe (an Omega agent) writes two or three
 * sentences of narration from it. `publish` keeps that narration only if every number in it is on
 * the fact sheet; otherwise the standard narration is used and the report says so. Then the digest
 * goes to chat. The report files themselves are written after this workflow, from the ledger.
 */
import { type OmegaWorkflow, type ToolDefinition } from "@future-agi/omega-core";
import { type Crew } from "../agents/crew.ts";
import { type ShiftFacts } from "../report/facts.ts";
import type { World } from "./world.ts";
/** What the Scribe is told: counts and short facts, nothing it could not find in the report. */
export declare function factSheet(facts: ShiftFacts): Record<string, unknown>;
/** True when every number in `text` also appears on the fact sheet. */
export declare function numbersBacked(text: string, sheet: string): boolean;
export declare function reportTools(world: World): ToolDefinition[];
export declare function reportWorkflow(crew: Crew): OmegaWorkflow;
