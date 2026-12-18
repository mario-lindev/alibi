/** Test helper: a ledger in a scratch directory. */
import { Ledger } from "../../src/ledger/ledger.ts";
import type { Clock } from "../../src/types.ts";
import { scratch, steppingClock } from "./fixtures.ts";

/** A ledger in a scratch directory, on a stepping clock. Call `dispose` when done. */
export function scratchLedger(shift = "test-shift", clock: Clock = steppingClock()): { ledger: Ledger; dir: string; dispose(): void } {
  const { dir, dispose } = scratch();
  return { ledger: new Ledger(dir, shift, clock), dir, dispose };
}
