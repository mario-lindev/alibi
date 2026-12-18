/** Small fixtures shared by the tests: a scratch directory and a clock that needs no waiting. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "../../src/types.ts";

export interface Scratch {
  readonly dir: string;
  /** Removes the directory and everything in it. */
  dispose(): void;
}

/** A new, empty directory in the system's temp folder. */
export function scratch(prefix = "alibi-test-"): Scratch {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface SteppingClock extends Clock {
  /** Moves the clock forward without waiting. */
  advance(ms: number): void;
}

/**
 * A clock that starts at `start` and moves forward by `stepMs` each time it is read, so
 * receipts get distinct, predictable timestamps. Sleeping moves it forward and returns at once.
 */
export function steppingClock(start = "2026-12-18T02:00:00.000Z", stepMs = 1000): SteppingClock {
  let at = new Date(start).getTime();
  return {
    now(): Date {
      const now = new Date(at);
      at += stepMs;
      return now;
    },
    sleep(ms: number): Promise<void> {
      at += ms;
      return Promise.resolve();
    },
    advance(ms: number): void {
      at += ms;
    }
  };
}
