/**
 * The crew: five Omega agents, each with one job and no tools.
 *
 *   Foreman    reads what the scouts found and orders the night's work
 *   Counsel    decides whether a fix is safe to make unattended, and writes the brief for Tirion
 *   Inspector  reads the evidence after Tirion's change and says merge, retry or park
 *   Clerk      reads a new GitHub issue and proposes labels
 *   Scribe     writes the morning report's narration
 *
 * Tirion, the sixth member, is not a model: it is a supervised command-line worker (see
 * `world/tirion.ts`). None of the agents can act on the world. They answer in JSON; this module
 * reads those answers leniently and falls back to a deterministic default when an answer cannot be
 * read, so a confused model costs quality, never safety.
 */
import { type OmegaAgent } from "@future-agi/omega-core";
import type { Assessment, Verdict } from "../types.ts";
export type Role = "foreman" | "counsel" | "inspector" | "clerk" | "scribe";
export type Crew = Readonly<Record<Role, OmegaAgent>>;
export declare const ROLE_NAMES: Readonly<Record<Role, string>>;
/** Defines the five agents on model `modelId` (a provider id registered with the Omega app). */
export declare function defineCrew(modelId: string): Crew;
/** Finds the first balanced `{...}` in `text` that parses as a JSON object. */
export declare function extractJson(text: string): Record<string, unknown> | undefined;
export interface Read<T> {
    readonly value: T;
    /** `agent` when the model's answer was used, `fallback` when it could not be read. */
    readonly by: "agent" | "fallback";
}
export declare function readAssessment(text: string, fallback: Assessment): Read<Assessment>;
export declare function readVerdict(text: string, fallback: Verdict): Read<Verdict>;
export interface Ordering {
    readonly order: readonly string[];
    readonly rationale: string;
}
/** The Foreman's order, limited to ids that exist; ids it forgot keep their place at the end. */
export declare function readOrder(text: string, ids: readonly string[]): Read<Ordering>;
export interface Triage {
    readonly labels: readonly string[];
    readonly reason: string;
    /** Labels the Clerk proposed that are not on the allowed list. They are never applied. */
    readonly dropped: readonly string[];
}
/** Strips anything that could ping a person or carry a link out of text a model wrote. */
export declare function tame(text: string, max?: number): string;
/** The Clerk's proposal, cut down to the labels the law allows (two at most). */
export declare function readTriage(text: string, allowLabels: readonly string[]): Read<Triage>;
export interface Narration {
    readonly lede: string;
    readonly signoff: string;
}
export declare function readNarration(text: string, fallback: Narration): Read<Narration>;
