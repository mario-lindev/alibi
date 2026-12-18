/**
 * Test helper: runs one complete shift against the simulated world (see `sim/world.ts`) and hands
 * back what it left behind. Everything here is SIMULATION; nothing touches the network.
 */
import { simBrain } from "../../sim/brain.ts";
import type { SimWorld } from "../../sim/world.ts";
import { readLedger } from "../../src/ledger/ledger.ts";
import { shiftFacts, type CaseFile, type ShiftFacts } from "../../src/report/facts.ts";
import type { Receipt } from "../../src/types.ts";
import { closeSim, simWorld, type SimShiftOptions } from "./world.ts";

export { closeSim, findingsOnMain, issues, mainLog, pullRequests, simWorld, type SimIssue, type SimPr, type SimShiftOptions } from "./world.ts";

export interface SimShift {
  readonly sim: SimWorld;
  readonly code: number;
  readonly receipts: Receipt[];
  readonly facts: ShiftFacts;
  /** The case whose title contains `text`. Throws when there is none. */
  caseOf(text: string): CaseFile;
  close(): Promise<void>;
}

export function readShift(sim: SimWorld, code: number): SimShift {
  const receipts = readLedger(sim.runDir);
  const facts = shiftFacts(receipts);
  return {
    sim,
    code,
    receipts,
    facts,
    caseOf(text: string): CaseFile {
      const found = facts.cases.find((file) => file.title.includes(text));
      if (found === undefined) throw new Error(`no case with "${text}" in its title; cases: ${facts.cases.map((file) => file.title).join(" | ")}`);
      return found;
    },
    close: () => closeSim(sim)
  };
}

/** Builds a world and works one whole shift in it, inside the test process. */
export async function simShift(options: SimShiftOptions = {}): Promise<SimShift> {
  const sim = await simWorld(options);
  const { runCrew } = await import("../../src/shift/shift.ts");
  const brain = options.brain === "tirion" ? {} : { brain: simBrain({ scribeLies: options.scenario?.scribeLies === true }) };
  const code = await runCrew(sim.config, sim.runDir, brain);
  return readShift(sim, code);
}
