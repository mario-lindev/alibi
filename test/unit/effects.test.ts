/**
 * Idempotent side effects: whatever happens to the process, an effect is performed once.
 *
 * The outside world here is a stand-in remote that counts what is done to it. A restart is a
 * second ledger opened on the same directory. A crash between the effect and its receipt is an
 * `afterPerform` hook that throws, which is the place where the real crash drill kills the crew.
 */
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { Effects, type EffectSpec } from "../../src/ledger/effects.ts";
import { Ledger } from "../../src/ledger/ledger.ts";
import type { Receipt } from "../../src/types.ts";
import { steppingClock } from "../helpers/fixtures.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const SHIFT = "2026-12-18-0200";
const KEY = "push:sq-1:a1";
const SHA = "ef1b2c1f5e8c1f178c7df4bb155f84ed72ade7e2";

const disposals: Array<() => void> = [];
after(() => {
  for (const dispose of disposals) dispose();
});

/** A new ledger in its own scratch directory, removed when this file's tests are over. */
function newLedger(): { ledger: Ledger; dir: string } {
  const made = scratchLedger(SHIFT);
  disposals.push(made.dispose);
  return made;
}

/** The ledger as a restarted crew finds it: read again from disk, nothing kept in memory. */
const restart = (dir: string): Ledger => new Ledger(dir, SHIFT, steppingClock("2026-12-18T03:00:00.000Z"));

/** The outside world: a remote a branch can be pushed to, which counts what happens to it. */
interface Remote {
  /** The commit on the remote branch, once a push has landed. */
  head?: string;
  pushes: number;
  lookups: number;
}

const newRemote = (): Remote => ({ pushes: 0, lookups: 0 });

/** The effect "push the branch" as the crew declares it: able to look at the remote, and to push. */
function push(remote: Remote, overrides: Partial<EffectSpec<string>> = {}): EffectSpec<string> {
  return {
    key: KEY,
    actor: "crew",
    job: "sq-1",
    what: "push alibi/s1481-ab12cd34",
    reconcile: () => {
      remote.lookups += 1;
      return Promise.resolve(remote.head);
    },
    perform: () => {
      remote.pushes += 1;
      remote.head = SHA;
      return Promise.resolve(SHA);
    },
    ...overrides
  };
}

class PlugPulled extends Error {}

/** An `afterPerform` hook that dies where the crash drill does: after the effect, before its receipt. */
const pullThePlug = (): never => {
  throw new PlugPulled("killed between the effect and its receipt");
};


/** A crew pushes and is killed before the receipt is written. Returns the world and the ledger its successor finds. */
async function killedAfterPushing(): Promise<{ remote: Remote; ledger: Ledger }> {
  const { ledger, dir } = newLedger();
  const remote = newRemote();
  await assert.rejects(new Effects(ledger, pullThePlug).run(push(remote)), PlugPulled);
  return { remote, ledger: restart(dir) };
}

/**
 * A crew announces the push and is killed before it goes out: all it leaves is the intent. (A kill
 * cannot be acted out by throwing from `perform`, because a throw is a failure the crew lives to
 * record.) Returns the world and the ledger its successor finds.
 */
function killedBeforePushing(): Promise<{ remote: Remote; ledger: Ledger }> {
  const { ledger, dir } = newLedger();
  ledger.note("crew", "effect.intent", "about to: push the branch", { key: KEY });
  return Promise.resolve({ remote: newRemote(), ledger: restart(dir) });
}

const kinds = (ledger: Ledger): string[] => ledger.all().map((receipt) => receipt.kind);

/** The one receipt of `kind` in the ledger; fails when there are none or several. */
function theOnly(ledger: Ledger, kind: string): Receipt {
  const [found, ...more] = ledger.ofKind(kind);
  assert.ok(found !== undefined && more.length === 0, `expected exactly one ${kind} receipt`);
  return found;
}

describe("an effect run for the first time", () => {
  test("is performed once and hands back what it produced", async () => {
    const { ledger } = newLedger();
    const remote = newRemote();
    const result = await new Effects(ledger).run(push(remote));
    assert.deepEqual(result, { value: SHA, via: "performed" });
    assert.equal(remote.pushes, 1);
  });

  test("writes its intent before it acts and its result once it is done", async () => {
    const { ledger } = newLedger();
    const remote = newRemote();
    let writtenBeforeActing: string[] = [];
    const perform = (): Promise<string> => {
      writtenBeforeActing = kinds(ledger);
      return Promise.resolve(SHA);
    };
    await new Effects(ledger).run(push(remote, { perform }));
    assert.deepEqual(writtenBeforeActing, ["effect.intent"]);
    assert.deepEqual(kinds(ledger), ["effect.intent", "effect.done"]);
    assert.equal(theOnly(ledger, "effect.intent").data.key, KEY);
    const { key, via, result } = theOnly(ledger, "effect.done").data;
    assert.deepEqual({ key, via, result }, { key: KEY, via: "performed", result: SHA });
  });

  test("signs its receipts with the actor and the job, and says in words what the effect is", async () => {
    const { ledger } = newLedger();
    await new Effects(ledger).run(push(newRemote(), { actor: "tirion", job: "sq-9", what: "force-push alibi/s1128-cd34ef56" }));
    assert.equal(ledger.all().length, 2);
    for (const receipt of ledger.all()) {
      assert.equal(receipt.actor, "tirion");
      assert.equal(receipt.job, "sq-9");
      assert.match(String(receipt.data.msg), /force-push alibi\/s1128-cd34ef56/);
    }
  });

  test("leaves the job out of its receipts when it belongs to none", async () => {
    const { ledger } = newLedger();
    await new Effects(ledger).run(push(newRemote(), { job: undefined }));
    assert.deepEqual(ledger.all().map((receipt) => receipt.job), [undefined, undefined]);
  });

  test("runs the afterPerform hook with its key, after the effect and before the done receipt", async () => {
    const { ledger } = newLedger();
    const remote = newRemote();
    const seen: Array<{ key: string; pushes: number; written: string[] }> = [];
    const effects = new Effects(ledger, (key) => {
      seen.push({ key, pushes: remote.pushes, written: kinds(ledger) });
    });
    await effects.run(push(remote));
    assert.deepEqual(seen, [{ key: KEY, pushes: 1, written: ["effect.intent"] }]);
  });

  test("does not touch an effect with another key", async () => {
    const { ledger } = newLedger();
    const remote = newRemote();
    const effects = new Effects(ledger);
    await effects.run(push(remote));
    const other = await effects.run(push(remote, { key: "push:sq-2:a1" }));
    assert.equal(other.via, "performed");
    assert.equal(remote.pushes, 2);
  });
});

describe("an effect already recorded as done", () => {
  test("is not performed again: the recorded result is replayed, and the world is left alone", async () => {
    const { ledger } = newLedger();
    const remote = newRemote();
    const effects = new Effects(ledger);
    await effects.run(push(remote));
    const afterTheFirstRun = { ...remote };
    assert.deepEqual(await effects.run(push(remote)), { value: SHA, via: "replayed" });
    assert.deepEqual(await effects.run(push(remote)), { value: SHA, via: "replayed" });
    assert.equal(remote.pushes, 1);
    assert.deepEqual(remote, afterTheFirstRun);
  });

  test("adds one receipt per refused repeat and no second done receipt", async () => {
    const { ledger } = newLedger();
    const effects = new Effects(ledger);
    const remote = newRemote();
    await effects.run(push(remote));
    await effects.run(push(remote));
    assert.deepEqual(kinds(ledger), ["effect.intent", "effect.done", "effect.replayed"]);
    const replayed = theOnly(ledger, "effect.replayed");
    assert.equal(replayed.data.key, KEY);
    assert.equal(replayed.actor, "crew");
    assert.equal(replayed.job, "sq-1");
    assert.match(String(replayed.data.msg), /push alibi\/s1481-ab12cd34/);
  });

  test("is known by its key alone, whatever else the second request says", async () => {
    const { ledger } = newLedger();
    const remote = newRemote();
    const effects = new Effects(ledger);
    await effects.run(push(remote));
    const forcePush = (): Promise<string> => {
      remote.pushes += 1;
      return Promise.resolve("0000000");
    };
    const again = await effects.run(push(remote, { what: "force-push the branch", actor: "tirion", perform: forcePush }));
    assert.deepEqual(again, { value: SHA, via: "replayed" });
    assert.equal(remote.pushes, 1);
  });

  test("is still replayed, with the same result, after the ledger is reopened", async () => {
    const { ledger, dir } = newLedger();
    const pr = { number: 7, url: "https://github.example/acme/paperboy/pull/7", labels: ["night-shift"] };
    let opened = 0;
    const open: EffectSpec<typeof pr> = {
      key: "pr:open:alibi/s1481-ab12cd34",
      actor: "crew",
      what: "open a pull request",
      perform: () => {
        opened += 1;
        return Promise.resolve(pr);
      }
    };
    await new Effects(ledger).run(open);
    const restarted = restart(dir);
    assert.deepEqual(await new Effects(restarted).run(open), { value: pr, via: "replayed" });
    assert.equal(opened, 1);
    assert.deepEqual(kinds(restarted), ["effect.intent", "effect.done", "effect.replayed"]);
  });
});

describe("an effect interrupted between the act and its receipt", () => {
  test("is found in place after the restart and not performed a second time", async () => {
    const { remote, ledger } = await killedAfterPushing();
    const lookupsBefore = remote.lookups;
    const result = await new Effects(ledger).run(push(remote));
    assert.deepEqual(result, { value: SHA, via: "reconciled" });
    assert.equal(remote.lookups, lookupsBefore + 1, "the world was asked once");
    assert.equal(remote.pushes, 1);
  });

  test("is recorded as done once, as found in place, with what the world showed", async () => {
    const { remote, ledger } = await killedAfterPushing();
    assert.deepEqual(kinds(ledger), ["effect.intent"], "the killed crew left its intent and nothing else");
    await new Effects(ledger).run(push(remote));
    assert.deepEqual(kinds(ledger), ["effect.intent", "effect.done"]);
    const done = theOnly(ledger, "effect.done");
    const { key, via, result } = done.data;
    assert.deepEqual({ key, via, result }, { key: KEY, via: "reconciled", result: SHA });
    assert.equal(done.actor, "crew");
    assert.equal(done.job, "sq-1");
    assert.match(String(done.data.msg), /push alibi\/s1481-ab12cd34/);
  });

  test("does not run the afterPerform hook, since nothing was performed", async () => {
    const { remote, ledger } = await killedAfterPushing();
    const result = await new Effects(ledger, pullThePlug).run(push(remote));
    assert.equal(result.via, "reconciled");
  });

  test("is replayed from then on, also after another restart", async () => {
    const { ledger: first, dir } = newLedger();
    const remote = newRemote();
    await assert.rejects(new Effects(first, pullThePlug).run(push(remote)), PlugPulled);
    await new Effects(restart(dir)).run(push(remote));
    const afterReconciling = { ...remote };
    const third = restart(dir);
    assert.deepEqual(await new Effects(third).run(push(remote)), { value: SHA, via: "replayed" });
    assert.equal(remote.pushes, 1);
    assert.deepEqual(remote, afterReconciling);
    assert.deepEqual(kinds(third), ["effect.intent", "effect.done", "effect.replayed"]);
  });

  test("counts as found whatever the world shows, even a result such as 0", async () => {
    const { ledger, dir } = newLedger();
    let counted = 0;
    const count: EffectSpec<number> = {
      key: "issues:count",
      actor: "scout",
      what: "count the open issues",
      reconcile: () => Promise.resolve(0),
      perform: () => {
        counted += 1;
        return Promise.resolve(0);
      }
    };
    await assert.rejects(new Effects(ledger, pullThePlug).run(count), PlugPulled);
    assert.deepEqual(await new Effects(restart(dir)).run(count), { value: 0, via: "reconciled" });
    assert.equal(counted, 1);
  });
});

describe("an effect interrupted before it took hold", () => {
  test("is performed after the restart, once the world has been asked and does not show it", async () => {
    const { remote, ledger } = await killedBeforePushing();
    const lookupsBefore = remote.lookups;
    const result = await new Effects(ledger).run(push(remote));
    assert.deepEqual(result, { value: SHA, via: "performed" });
    assert.equal(remote.lookups, lookupsBefore + 1, "the world was asked once");
    assert.equal(remote.pushes, 1);
  });

  test("is recorded as done once, as performed, without announcing its intent again", async () => {
    const { remote, ledger } = await killedBeforePushing();
    await new Effects(ledger).run(push(remote));
    assert.deepEqual(kinds(ledger), ["effect.intent", "effect.done"]);
    const { key, via, result } = theOnly(ledger, "effect.done").data;
    assert.deepEqual({ key, via, result }, { key: KEY, via: "performed", result: SHA });
  });

  test("is done again when it has no way to look at the world, and its receipt says it may have happened twice", async () => {
    const { remote, ledger } = await killedBeforePushing();
    const result = await new Effects(ledger).run(push(remote, { reconcile: undefined }));
    assert.deepEqual(result, { value: SHA, via: "repeated" });
    assert.equal(remote.pushes, 1);
    assert.equal(theOnly(ledger, "effect.done").data.via, "repeated");
  });

  test("is simply performed when it has no way to look but doing it twice changes nothing", async () => {
    const { remote, ledger } = await killedBeforePushing();
    const result = await new Effects(ledger).run(push(remote, { reconcile: undefined, idempotent: true }));
    assert.deepEqual(result, { value: SHA, via: "performed" });
    assert.equal(theOnly(ledger, "effect.done").data.via, "performed");
  });

  test("is not performed blindly when the world cannot be asked: the failure is passed on", async () => {
    const { remote, ledger } = await killedBeforePushing();
    const unreachable = new Error("the remote does not answer");
    await assert.rejects(new Effects(ledger).run(push(remote, { reconcile: () => Promise.reject(unreachable) })), unreachable);
    assert.equal(remote.pushes, 0);
    assert.deepEqual(kinds(ledger), ["effect.intent"]);
  });
});

describe("an effect whose perform fails", () => {
  const refused = new Error("the remote refused the push");
  const failing = (remote: Remote): EffectSpec<string> => push(remote, { perform: () => Promise.reject(refused) });

  test("passes the failure on to whoever asked for it", async () => {
    const { ledger } = newLedger();
    await assert.rejects(new Effects(ledger).run(failing(newRemote())), refused);
  });

  test("records the failure and its reason after the intent, and no done receipt", async () => {
    const { ledger } = newLedger();
    const effects = new Effects(ledger);
    await assert.rejects(effects.run(failing(newRemote())), refused);
    assert.deepEqual(kinds(ledger), ["effect.intent", "effect.failed"]);
    const { key, error } = theOnly(ledger, "effect.failed").data;
    assert.deepEqual({ key, error }, { key: KEY, error: refused.message });
    assert.equal(effects.started(KEY), true);
  });

  test("does not run the afterPerform hook", async () => {
    const { ledger } = newLedger();
    let reached = 0;
    const effects = new Effects(ledger, () => {
      reached += 1;
    });
    await assert.rejects(effects.run(failing(newRemote())), refused);
    assert.equal(reached, 0);
  });

  test("is announced again and performed by the next run, once the world has been asked", async () => {
    const { ledger } = newLedger();
    const remote = newRemote();
    const effects = new Effects(ledger);
    await assert.rejects(effects.run(failing(remote)), refused);
    const lookupsBefore = remote.lookups;
    assert.deepEqual(await effects.run(push(remote)), { value: SHA, via: "performed" });
    assert.equal(remote.lookups, lookupsBefore + 1, "a try that said it failed may still have landed, so the world is asked");
    assert.equal(remote.pushes, 1);
    assert.deepEqual(kinds(ledger), ["effect.intent", "effect.failed", "effect.intent", "effect.done"]);
  });
});

describe("asking whether an effect was started", () => {
  test("says no for an effect nobody announced", async () => {
    const { ledger } = newLedger();
    const effects = new Effects(ledger);
    assert.equal(effects.started(KEY), false);
    await effects.run(push(newRemote(), { key: "push:sq-2:a1" }));
    assert.equal(effects.started(KEY), false);
  });

  test("says no when only a receipt of another kind happens to carry the key", () => {
    const { ledger } = newLedger();
    ledger.note("foreman", "job.note", "the push is next", { key: KEY }, "sq-1");
    assert.equal(new Effects(ledger).started(KEY), false);
  });

  test("says yes once the effect is done", async () => {
    const { ledger } = newLedger();
    const effects = new Effects(ledger);
    await effects.run(push(newRemote()));
    assert.equal(effects.started(KEY), true);
  });

  test("says yes after a restart for an effect an earlier process announced but never finished", async () => {
    const { ledger } = await killedAfterPushing();
    assert.equal(new Effects(ledger).started(KEY), true);
  });
});
