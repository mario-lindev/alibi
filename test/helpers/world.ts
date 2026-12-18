/**
 * Test helper: builds the simulated world (see `sim/world.ts`) and reads what is in it. Everything
 * here is SIMULATION; nothing touches the network.
 *
 * This file needs only the configuration and the utilities from `src/`, so the tests of the
 * adapters can use it long before the crew exists. `sim.ts` adds running a whole shift.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyse, type SimFinding } from "../../sim/rules.ts";
import { buildSim, type Scenario, type SimWorld } from "../../sim/world.ts";
import { mergeConfig } from "../../src/config.ts";
import { exec } from "../../src/util/exec.ts";
import { readJson } from "../../src/util/fsx.ts";

export interface SimShiftOptions {
  readonly scenario?: Scenario;
  /** Config overrides for this test, merged over the simulation's defaults. */
  readonly config?: unknown;
  readonly analysisDelayMs?: number;
  /** `tirion` makes the agents think through the stand-in Tirion's ask mode, as a real shift does by default. */
  readonly brain?: "in-process" | "tirion";
  /** The directory to build the world in. The system's temporary directory when not given. */
  readonly under?: string;
}

export interface SimPr { number: number; branch: string; state: string; title: string; body: string; comments: string[] }
export interface SimIssue { number: number; title: string; labels: string[]; comments: string[] }

/** No heartbeats and no waiting around: tests want the same ledger every time. */
const QUIET = { shift: { heartbeatMinutes: 600 } };

/** A simulated world that has not been worked yet. Call `closeSim` when done. */
export async function simWorld(options: SimShiftOptions = {}): Promise<SimWorld> {
  if (options.under !== undefined) mkdirSync(options.under, { recursive: true });
  const dir = mkdtempSync(join(options.under ?? tmpdir(), "alibi-test-"));
  return buildSim({
    dir,
    ...(options.scenario === undefined ? {} : { scenario: options.scenario }),
    config: mergeConfig(QUIET, options.config ?? {}),
    ...(options.analysisDelayMs === undefined ? {} : { analysisDelayMs: options.analysisDelayMs })
  });
}

export async function closeSim(sim: SimWorld): Promise<void> {
  await sim.close();
  rmSync(sim.dir, { recursive: true, force: true });
}

export function pullRequests(sim: SimWorld): SimPr[] {
  return readJson<{ prs: SimPr[] }>(join(sim.dir, "github.json"), { prs: [] }).prs;
}

export function issues(sim: SimWorld): SimIssue[] {
  return readJson<{ issues: SimIssue[] }>(join(sim.dir, "github.json"), { issues: [] }).issues;
}

async function remoteGit(sim: SimWorld, args: readonly string[]): Promise<string> {
  return (await exec(sim.gitBin, ["--git-dir", join(sim.dir, "remote.git"), ...args])).stdout;
}

/** What the stand-in SonarQube finds on the remote's main branch right now. */
export async function findingsOnMain(sim: SimWorld): Promise<SimFinding[]> {
  const files = new Map<string, string>();
  const listing = await remoteGit(sim, ["ls-tree", "-r", "--name-only", "main", "--", "src"]);
  for (const file of listing.split("\n").filter((name) => name.endsWith(".js"))) files.set(file, await remoteGit(sim, ["show", `main:${file}`]));
  return analyse(files);
}

/** Commit subjects on the remote's main branch, newest first. */
export async function mainLog(sim: SimWorld): Promise<string[]> {
  return (await remoteGit(sim, ["log", "--format=%s", "main"])).split("\n").filter((line) => line !== "");
}
