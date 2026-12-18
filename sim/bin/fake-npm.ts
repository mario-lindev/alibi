#!/usr/bin/env node
/**
 * SIMULATION ONLY: a stand-in for `npm outdated --json`. It compares the sample repository's
 * package.json with a fixed table of "published" versions, so the dependency chore can be
 * exercised with no network.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PUBLISHED: Readonly<Record<string, { wanted: string; latest: string }>> = {
  "left-pad-ish": { wanted: "1.0.3", latest: "1.0.3" },
  "tiny-date": { wanted: "2.1.0", latest: "3.0.0" }
};

const manifest = join(process.cwd(), "package.json");
const dependencies = existsSync(manifest) ? ((JSON.parse(readFileSync(manifest, "utf8")) as { dependencies?: Record<string, string> }).dependencies ?? {}) : {};
const outdated: Record<string, { current: string; wanted: string; latest: string }> = {};
for (const [name, current] of Object.entries(dependencies)) {
  const published = PUBLISHED[name];
  if (published !== undefined && published.latest !== current) outdated[name] = { current, ...published };
}
process.stdout.write(`${JSON.stringify(outdated, null, 2)}\n`);
process.exit(Object.keys(outdated).length > 0 ? 1 : 0);
