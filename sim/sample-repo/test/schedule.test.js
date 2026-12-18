import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isQuietHour, nextRun } from "../src/schedule.js";

test("isQuietHour is true before six", () => {
  assert.equal(isQuietHour(3), true);
  assert.equal(isQuietHour(9), false);
});

// FLAKY-BY-DESIGN: this test shares a counter file with every other run on the machine and fails
// on every third run, the way a test that depends on leftover state does.
test("nextRun is always in the future", () => {
  const counterFile = join(process.env.PAPERBOY_STATE_DIR ?? tmpdir(), "paperboy-run-counter");
  const runs = existsSync(counterFile) ? Number(readFileSync(counterFile, "utf8")) : 0;
  writeFileSync(counterFile, String(runs + 1));
  const now = new Date("2026-12-18T02:00:00Z");
  assert.ok(nextRun(now, 2).getTime() > now.getTime());
  assert.notEqual((runs + 1) % 3, 0, "leftover state from an earlier run broke this test");
});
