/**
 * The ledger: appending receipts, the hash chain that makes them tamper-evident, and what is left
 * after a crash or a restart. Tampering is done the way it would really happen: `ledger.jsonl` is
 * rewritten on disk and read back.
 */
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { GENESIS, inspectLedger, Ledger, ledgerFault, readLedger, receiptHash, verifyChain, type ChainProblem } from "../../src/ledger/ledger.ts";
import type { Clock, Receipt } from "../../src/types.ts";
import { scratch, steppingClock } from "../helpers/fixtures.ts";
import { scratchLedger } from "../helpers/ledger.ts";

const SHIFT = "2026-12-18-0200";

/** The essential words of each kind of chain problem; the sentences around them may change. */
const SAYS = { hash: /hash/i, link: /link/i, order: /seq/i };

/** What a crash in the middle of a write leaves at the end of the file: part of a line, no newline. */
const TORN = '{"seq":99,"ts":"2026-12-18T02:00:09+00:00","shift":"2026-12-18-0200","kind":"job.sta';

const disposals: Array<() => void> = [];
after(() => {
  for (const dispose of disposals) dispose();
});

/** An empty scratch directory, removed when this file's tests are over. */
function newDir(): string {
  const made = scratch();
  disposals.push(made.dispose);
  return made.dir;
}

/** A new ledger in its own scratch directory, removed when this file's tests are over. */
function newLedger(clock: Clock = steppingClock()): { ledger: Ledger; dir: string } {
  const made = scratchLedger(SHIFT, clock);
  disposals.push(made.dispose);
  return made;
}

/** A ledger holding `count` receipts, each about one test run of job `sq-1`. */
function ledgerOf(count: number): { ledger: Ledger; dir: string } {
  const made = newLedger();
  for (let run = 1; run <= count; run += 1) made.ledger.note("inspector", "checks.ran", `run ${run}: tests pass`, { run }, "sq-1");
  return made;
}

/** A second ledger on a directory that already holds one, as a restarted crew opens it. */
const reopen = (dir: string): Ledger => new Ledger(dir, SHIFT, steppingClock("2026-12-18T03:00:00.000Z"));

const ledgerFile = (dir: string): string => join(dir, "ledger.jsonl");
const logFile = (dir: string): string => join(dir, "shift.log");
const linesOf = (path: string): string[] => readFileSync(path, "utf8").split("\n").filter((line) => line !== "");

/** A value as it looks once it has been through JSON, the way every receipt on disk has. */
const asStored = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Rewrites the stored receipts, as someone with an editor would, and returns what a verifier then reads. */
function tamper(dir: string, change: (stored: Receipt[]) => Receipt[]): Receipt[] {
  writeFileSync(ledgerFile(dir), change(readLedger(dir)).map((receipt) => `${JSON.stringify(receipt)}\n`).join(""));
  return readLedger(dir);
}

/** A tampering that replaces fields of the receipt numbered `seq` and leaves its hash alone. */
const editing = (seq: number, change: Partial<Receipt>) => (stored: Receipt[]): Receipt[] => stored.map((receipt) => (receipt.seq === seq ? { ...receipt, ...change } : receipt));

/** An edited receipt with its hash worked out afresh, as a careful forger would leave it. */
function resealed(edited: Receipt): Receipt {
  const { hash: stale, ...rest } = edited;
  const hash = receiptHash(rest);
  assert.notEqual(hash, stale, "the receipt was not edited, so there is nothing to reseal");
  return { ...rest, hash };
}

const seqs = (problems: readonly ChainProblem[]): number[] => problems.map((problem) => problem.seq);

/** Everything the chain says is wrong with the receipt numbered `seq`, as one string. */
const saidAbout = (problems: readonly ChainProblem[], seq: number): string => problems.filter((problem) => problem.seq === seq).map((problem) => problem.problem).join("; ");

function assertMentions(line: string, ...parts: string[]): void {
  for (const part of parts) assert.ok(line.includes(part), `"${line}" should mention "${part}"`);
}

describe("a new ledger", () => {
  test("starts empty, in memory and on disk", () => {
    const { ledger, dir } = newLedger();
    assert.deepEqual(ledger.all(), []);
    assert.equal(ledger.last(), undefined);
    assert.deepEqual(ledger.ofKind("shift.opened"), []);
    assert.deepEqual(readLedger(dir), []);
  });

  test("creates its directory when it is not there yet", () => {
    const runDir = join(newDir(), "runs", SHIFT);
    const ledger = new Ledger(runDir, SHIFT, steppingClock());
    assert.ok(existsSync(runDir));
    const receipt = ledger.note("foreman", "shift.opened", "shift opened");
    assert.deepEqual(readLedger(runDir), [asStored(receipt)]);
  });

  test("keeps its receipts in ledger.jsonl and its log in shift.log, inside its directory", () => {
    const { ledger, dir } = newLedger();
    assert.equal(ledger.dir, dir);
    assert.equal(ledger.shift, SHIFT);
    assert.equal(ledger.path, ledgerFile(dir));
    assert.equal(ledger.logPath, logFile(dir));
  });
});

describe("appending receipts", () => {
  test("the first receipt is number 1 and links to the genesis hash", () => {
    const { ledger } = newLedger();
    const first = ledger.append({ kind: "shift.opened", actor: "foreman", data: { hours: 6 } });
    assert.equal(first.seq, 1);
    assert.equal(first.prev, GENESIS);
    assert.match(GENESIS, /^0{64}$/);
  });

  test("each later receipt is numbered in order and links to the hash of the one before", () => {
    const { ledger } = ledgerOf(4);
    const receipts = ledger.all();
    assert.deepEqual(receipts.map((receipt) => receipt.seq), [1, 2, 3, 4]);
    assert.deepEqual(receipts.slice(1).map((receipt) => receipt.prev), receipts.slice(0, -1).map((receipt) => receipt.hash));
  });

  test("a receipt carries the shift, kind, actor, job and data it was given", () => {
    const { ledger } = newLedger();
    const data = { attempt: 2, result: { ok: true, command: "npm test" }, files: ["src/format.js"] };
    const receipt = ledger.append({ kind: "checks.ran", actor: "inspector", job: "sq-1", data });
    assert.equal(receipt.shift, SHIFT);
    assert.equal(receipt.kind, "checks.ran");
    assert.equal(receipt.actor, "inspector");
    assert.equal(receipt.job, "sq-1");
    assert.deepEqual(receipt.data, data);
  });

  test("a receipt about no job in particular has no job, in memory or on disk", () => {
    const { ledger, dir } = newLedger();
    const receipt = ledger.append({ kind: "shift.opened", actor: "foreman", data: {} });
    assert.equal(receipt.job, undefined);
    assert.equal(readLedger(dir).at(0)?.job, undefined);
    assert.deepEqual(verifyChain(readLedger(dir)), []);
  });

  test("a receipt is stamped with the time on the clock when it is written", () => {
    const clock = steppingClock("2026-12-18T02:14:07.000Z", 0);
    const { ledger } = newLedger(clock);
    const first = ledger.note("foreman", "shift.opened", "shift opened");
    clock.advance(90_000);
    const second = ledger.note("foreman", "shift.heartbeat", "still on shift");
    assert.equal(new Date(first.ts).toISOString(), "2026-12-18T02:14:07.000Z");
    assert.equal(new Date(second.ts).toISOString(), "2026-12-18T02:15:37.000Z");
  });

  test("a receipt's hash is the hash of everything else in it", () => {
    const { ledger } = ledgerOf(2);
    for (const receipt of ledger.all()) {
      const { hash, ...rest } = receipt;
      assert.match(hash, /^[0-9a-f]{64}$/);
      assert.equal(receiptHash(rest), hash);
    }
  });

  test("every receipt is on disk, one JSON object per line, by the time append returns", () => {
    const { ledger, dir } = newLedger();
    const first = ledger.note("foreman", "shift.opened", "shift opened");
    assert.deepEqual(readLedger(dir), [asStored(first)]);
    const second = ledger.note("inspector", "checks.ran", "tests pass", { result: { ok: true } }, "sq-1");
    assert.deepEqual(readLedger(dir), asStored([first, second]));
    assert.deepEqual(linesOf(ledgerFile(dir)).map((line) => JSON.parse(line) as Receipt), asStored([first, second]));
    assert.ok(readFileSync(ledgerFile(dir), "utf8").endsWith("\n"));
  });

  test("all lists every receipt in the order it was written, and last is the newest", () => {
    const { ledger } = newLedger();
    const first = ledger.note("foreman", "shift.opened", "shift opened");
    const second = ledger.note("foreman", "job.started", "starting", { attempt: 1 }, "sq-1");
    const third = ledger.note("foreman", "shift.closed", "shift closed");
    assert.deepEqual(ledger.all(), [first, second, third]);
    assert.deepEqual(ledger.last(), third);
  });

  test("ofKind picks out the receipts of one kind, in the order they were written", () => {
    const { ledger } = newLedger();
    const first = ledger.note("sonar", "gate.read", "gate ERROR", { attempt: 1 }, "sq-1");
    ledger.note("foreman", "job.closed", "retry", { attempt: 1 }, "sq-1");
    const second = ledger.note("sonar", "gate.read", "gate OK", { attempt: 2 }, "sq-1");
    assert.deepEqual(ledger.ofKind("gate.read"), [first, second]);
    assert.deepEqual(ledger.ofKind("gate.waiting"), []);
  });

  test("note writes a receipt whose data is the message plus the evidence given", () => {
    const { ledger } = newLedger();
    const receipt = ledger.note("law", "law.ruling", "merge allowed", { stage: "merge", allowed: true }, "sq-1");
    assert.equal(receipt.actor, "law");
    assert.equal(receipt.kind, "law.ruling");
    assert.equal(receipt.job, "sq-1");
    assert.deepEqual(receipt.data, { msg: "merge allowed", stage: "merge", allowed: true });
  });

  test("note needs neither evidence nor a job", () => {
    const { ledger } = newLedger();
    const receipt = ledger.note("foreman", "shift.closed", "shift closed");
    assert.deepEqual(receipt.data, { msg: "shift closed" });
    assert.equal(receipt.job, undefined);
  });
});

describe("the shift log", () => {
  test("gets one readable line per receipt, with its time, actor, message and job", () => {
    const { ledger, dir } = newLedger();
    const opened = ledger.note("foreman", "shift.opened", "shift opened on acme/paperboy");
    const tested = ledger.note("inspector", "checks.ran", "tests pass (npm test, 4s)", { attempt: 1 }, "sq-1");
    const lines = linesOf(logFile(dir));
    assert.equal(lines.length, 2);
    assertMentions(lines.at(0) ?? "", opened.ts, "foreman", "shift opened on acme/paperboy");
    assertMentions(lines.at(1) ?? "", tested.ts, "inspector", "tests pass (npm test, 4s)", "sq-1");
  });

  test("shows the kind of a receipt that has no message", () => {
    const { ledger, dir } = newLedger();
    ledger.append({ kind: "gate.read", actor: "sonar", job: "sq-1", data: { reading: { status: "OK" } } });
    assertMentions(linesOf(logFile(dir)).at(0) ?? "", "sonar", "gate.read", "sq-1");
  });

  test("is heard line by line through onLine, once per receipt, as it is written", () => {
    const { ledger, dir } = newLedger();
    const heard: string[] = [];
    ledger.onLine = (line) => {
      heard.push(line);
    };
    ledger.note("foreman", "shift.opened", "shift opened");
    assert.equal(heard.length, 1);
    ledger.note("foreman", "job.started", "starting", { attempt: 1 }, "sq-1");
    assert.equal(heard.length, 2);
    assert.deepEqual(heard, linesOf(logFile(dir)));
  });
});

describe("what a receipt keeps", () => {
  const home = homedir();

  test("no text in a receipt says where the home directory is: it is written as '~'", () => {
    const { ledger, dir } = newLedger();
    const receipt = ledger.note("inspector", "checks.ran", `tests fail (${home}/bin/run-tests, 2s)`, { result: { command: `${home}/bin/run-tests`, tail: `Error: ENOENT, open '${home}/code/web/package.json'` } }, "sq-1");
    assert.equal(receipt.data.msg, "tests fail (~/bin/run-tests, 2s)");
    assert.deepEqual(receipt.data.result, { command: "~/bin/run-tests", tail: "Error: ENOENT, open '~/code/web/package.json'" });
    assert.equal(readFileSync(ledgerFile(dir), "utf8").includes(home), false);
    assert.equal(readFileSync(logFile(dir), "utf8").includes(home), false);
  });

  test("nor does it carry a password inside a URL", () => {
    const { ledger, dir } = newLedger();
    const receipt = ledger.note("foreman", "effect.failed", "push failed", { error: "fatal: unable to access 'https://ada:s3cr3t-t0ken@git.example/acme/web.git/'" }, "sq-1");
    assert.equal(receipt.data.error, "fatal: unable to access 'https://***@git.example/acme/web.git/'");
    assert.equal(readFileSync(ledgerFile(dir), "utf8").includes("s3cr3t-t0ken"), false);
  });

  test("a list of strings is kept exactly as it was given, because the crew reads it back and acts on it", () => {
    const { ledger } = newLedger();
    const command = [`${home}/bin/run-tests`, "--only", `${home}/code/web/test/feed.test.js`];
    const receipt = ledger.note("foreman", "job.planned", "planned", { candidate: { verify: { command, runs: 4 }, files: ["test/feed.test.js"] } }, "flaky-1");
    assert.deepEqual(receipt.data.candidate, { verify: { command, runs: 4 }, files: ["test/feed.test.js"] });
  });

  test("text inside objects that are inside a list is still made discreet", () => {
    const { ledger } = newLedger();
    const receipt = ledger.note("sonar", "gate.read", "gate read", { reading: { newIssues: [{ message: `see ${home}/notes.txt`, line: 3 }] } }, "sq-1");
    assert.deepEqual(receipt.data.reading, { newIssues: [{ message: "see ~/notes.txt", line: 3 }] });
  });

  test("numbers, booleans and nulls are kept as they are, and the caller's own data is not changed", () => {
    const { ledger } = newLedger();
    const data = { attempt: 2, ok: false, pr: null, where: `${home}/x`, nested: { count: 0 } };
    const receipt = ledger.note("foreman", "job.started", "starting", data, "sq-1");
    assert.deepEqual(receipt.data, { msg: "starting", attempt: 2, ok: false, pr: null, where: "~/x", nested: { count: 0 } });
    assert.equal(data.where, `${home}/x`);
  });

  test("the receipt is hashed as it is kept, so the chain verifies and reads back the same", () => {
    const { ledger, dir } = newLedger();
    ledger.note("inspector", "checks.ran", `ran in ${home}/code/web`, { result: { tail: `${home}/code/web/test/a.test.js failed` } }, "sq-1");
    ledger.note("foreman", "job.closed", "closed", {}, "sq-1");
    assert.deepEqual(verifyChain(readLedger(dir)), []);
    assert.deepEqual(asStored(ledger.all()), readLedger(dir));
  });
});

describe("verifying the chain", () => {
  test("an empty ledger is a valid chain", () => {
    assert.deepEqual(verifyChain([]), []);
  });

  test("a ledger nobody touched has no problems, in memory or read back from disk", () => {
    const { ledger, dir } = ledgerOf(5);
    assert.deepEqual(verifyChain(ledger.all()), []);
    assert.deepEqual(verifyChain(readLedger(dir)), []);
  });

  const edits: ReadonlyArray<[string, Partial<Receipt>]> = [
    ["data", { data: { msg: "run 3: tests FAIL", run: 3 } }],
    ["time", { ts: "2026-12-18T09:00:00+00:00" }],
    ["shift", { shift: "another-night" }],
    ["kind", { kind: "gate.read" }],
    ["actor", { actor: "law" }],
    ["job", { job: "sq-2" }]
  ];
  for (const [field, change] of edits) {
    test(`a receipt whose ${field} was edited after the fact is reported at its sequence number`, () => {
      const { dir } = ledgerOf(5);
      const problems = verifyChain(tamper(dir, editing(3, change)));
      assert.deepEqual(seqs(problems), [3]);
      assert.match(saidAbout(problems, 3), SAYS.hash);
    });
  }

  test("a receipt pointed at another predecessor is reported as unlinked and as changed", () => {
    const { dir } = ledgerOf(5);
    const problems = verifyChain(tamper(dir, editing(3, { prev: GENESIS })));
    assert.deepEqual([...new Set(seqs(problems))], [3]);
    assert.match(saidAbout(problems, 3), SAYS.link);
    assert.match(saidAbout(problems, 3), SAYS.hash);
  });

  test("a receipt that was given another number is reported as out of order and as changed", () => {
    const { dir } = ledgerOf(5);
    const said = verifyChain(tamper(dir, editing(3, { seq: 30 }))).map((problem) => problem.problem).join("; ");
    assert.match(said, SAYS.order);
    assert.match(said, SAYS.hash);
  });

  test("a forger who also recomputes the edited receipt's hash breaks the link of the receipt after it", () => {
    const { dir } = ledgerOf(5);
    const forge = (receipt: Receipt): Receipt => (receipt.seq === 3 ? resealed({ ...receipt, data: { msg: "run 3: tests FAIL", run: 3 } }) : receipt);
    const problems = verifyChain(tamper(dir, (stored) => stored.map(forge)));
    assert.deepEqual(seqs(problems), [4]);
    assert.match(saidAbout(problems, 4), SAYS.link);
  });

  test("a deleted receipt is reported at the receipt that now stands in its place", () => {
    const { dir } = ledgerOf(5);
    const problems = verifyChain(tamper(dir, (stored) => stored.filter((receipt) => receipt.seq !== 3)));
    assert.equal(problems.at(0)?.seq, 4);
    assert.match(saidAbout(problems, 4), SAYS.link);
    assert.match(saidAbout(problems, 4), SAYS.order);
  });

  test("a deleted first receipt is reported at the receipt that now opens the ledger", () => {
    const { dir } = ledgerOf(3);
    const problems = verifyChain(tamper(dir, (stored) => stored.slice(1)));
    assert.equal(problems.at(0)?.seq, 2);
    assert.match(saidAbout(problems, 2), SAYS.link);
  });

  test("two receipts that changed places are both reported", () => {
    const { dir } = ledgerOf(4);
    const problems = verifyChain(tamper(dir, (stored) => [...stored.slice(0, 1), ...stored.slice(1, 3).toReversed(), ...stored.slice(3)]));
    assert.equal(problems.at(0)?.seq, 3);
    assert.match(saidAbout(problems, 3), SAYS.order);
    assert.match(saidAbout(problems, 2), SAYS.order);
  });

  test("a receipt slipped in between two others is given away by the receipt after it, however well it is forged", () => {
    const { dir } = ledgerOf(4);
    const problems = verifyChain(
      tamper(dir, (stored) => {
        const second = stored.at(1);
        assert.ok(second !== undefined);
        const forged = resealed({ ...second, seq: 3, kind: "law.ruling", actor: "law", data: { msg: "merge allowed", allowed: true }, prev: second.hash });
        return stored.toSpliced(2, 0, forged);
      })
    );
    assert.equal(problems.at(0)?.seq, 3, "the receipt that was third before the forgery");
    assert.match(saidAbout(problems, 3), SAYS.link);
  });

  test("a receipt that was copied in a second time is reported", () => {
    const { dir } = ledgerOf(3);
    const problems = verifyChain(tamper(dir, (stored) => stored.flatMap((receipt) => (receipt.seq === 2 ? [receipt, receipt] : [receipt]))));
    assert.equal(problems.at(0)?.seq, 2);
    assert.match(saidAbout(problems, 2), SAYS.link);
  });

  test("a stored receipt whose keys were put in another order still verifies: the hash is over its content", () => {
    const { dir } = ledgerOf(3);
    const keysAsWritten = Object.keys(readLedger(dir).at(0) ?? {});
    const keysReversed = (line: string): string => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(line) as Record<string, unknown>).reverse()));
    writeFileSync(ledgerFile(dir), linesOf(ledgerFile(dir)).map((line) => `${keysReversed(line)}\n`).join(""));
    const receipts = readLedger(dir);
    assert.deepEqual(Object.keys(receipts.at(0) ?? {}), keysAsWritten.toReversed());
    assert.deepEqual(verifyChain(receipts), []);
  });
});

describe("after a crash in the middle of a write", () => {
  /** A ledger of three whole receipts followed by a torn one; `whole` is the file before the tear. */
  function tornLedger(): { dir: string; whole: string } {
    const { dir } = ledgerOf(3);
    const whole = readFileSync(ledgerFile(dir), "utf8");
    appendFileSync(ledgerFile(dir), TORN);
    return { dir, whole };
  }

  test("a reader gets every whole receipt and ignores the torn last line", () => {
    const { dir } = tornLedger();
    const receipts = readLedger(dir);
    assert.deepEqual(receipts.map((receipt) => receipt.seq), [1, 2, 3]);
    assert.deepEqual(verifyChain(receipts), []);
  });

  test("reading a ledger never changes the file, torn or not", () => {
    const { dir, whole } = tornLedger();
    readLedger(dir);
    assert.equal(readFileSync(ledgerFile(dir), "utf8"), whole + TORN);
  });

  test("reopening the ledger cuts the torn line off and keeps every whole receipt", () => {
    const { dir, whole } = tornLedger();
    const reopened = reopen(dir);
    assert.equal(readFileSync(ledgerFile(dir), "utf8"), whole);
    assert.deepEqual(reopened.all().map((receipt) => receipt.seq), [1, 2, 3]);
  });

  test("the first receipt after the repair carries the chain on from the last whole one", () => {
    const { dir } = tornLedger();
    const next = reopen(dir).note("foreman", "shift.resumed", "crew restarted");
    const receipts = readLedger(dir);
    assert.equal(next.seq, 4);
    assert.equal(next.prev, receipts.at(2)?.hash);
    assert.deepEqual(receipts.at(-1), asStored(next));
    assert.equal(linesOf(ledgerFile(dir)).length, 4);
    assert.deepEqual(verifyChain(receipts), []);
  });

  test("the cut is made at the right byte when the receipts hold text outside ASCII, even if the tear split a character", () => {
    const { ledger, dir } = newLedger();
    ledger.note("scribe", "scribe.narration", "Une nuit tranquille: 7 corrections fusionnées, zéro régression — 夜勤 🌙");
    ledger.note("foreman", "shift.closed", "shift closed");
    const whole = readFileSync(ledgerFile(dir), "utf8");
    appendFileSync(ledgerFile(dir), Buffer.from(`${TORN}夜勤`).subarray(0, -1));
    const reopened = reopen(dir);
    assert.equal(readFileSync(ledgerFile(dir), "utf8"), whole);
    reopened.note("scribe", "report.written", "morning report written");
    assert.deepEqual(readLedger(dir).map((receipt) => receipt.seq), [1, 2, 3]);
    assert.deepEqual(verifyChain(readLedger(dir)), []);
  });

  test("a ledger torn inside its very first receipt reopens empty and starts the chain afresh", () => {
    const dir = newDir();
    writeFileSync(ledgerFile(dir), TORN);
    const reopened = reopen(dir);
    assert.deepEqual(reopened.all(), []);
    const first = reopened.note("foreman", "shift.opened", "shift opened");
    assert.equal(first.seq, 1);
    assert.equal(first.prev, GENESIS);
    assert.deepEqual(readLedger(dir), [asStored(first)]);
  });
});

describe("reopening a ledger", () => {
  test("leaves a file that ends cleanly exactly as it was", () => {
    const { dir } = ledgerOf(3);
    const before = readFileSync(ledgerFile(dir), "utf8");
    reopen(dir);
    assert.equal(readFileSync(ledgerFile(dir), "utf8"), before);
  });

  test("brings back every receipt written before, unchanged", () => {
    const { ledger, dir } = ledgerOf(3);
    const reopened = reopen(dir);
    assert.deepEqual(reopened.all(), asStored(ledger.all()));
    assert.deepEqual(reopened.last(), asStored(ledger.last()));
    assert.equal(reopened.ofKind("checks.ran").length, 3);
  });

  test("continues the numbering and the chain where the earlier ledger stopped", () => {
    const { ledger, dir } = ledgerOf(3);
    const next = reopen(dir).note("foreman", "shift.resumed", "crew restarted");
    assert.equal(next.seq, 4);
    assert.equal(next.prev, ledger.last()?.hash);
    assert.deepEqual(readLedger(dir).map((receipt) => receipt.seq), [1, 2, 3, 4]);
    assert.deepEqual(verifyChain(readLedger(dir)), []);
  });

  test("keeps adding to the same shift log", () => {
    const { dir } = ledgerOf(3);
    reopen(dir).note("foreman", "shift.resumed", "crew restarted after the plug was pulled");
    const lines = linesOf(logFile(dir));
    assert.equal(lines.length, 4);
    assertMentions(lines.at(0) ?? "", "run 1: tests pass");
    assertMentions(lines.at(3) ?? "", "crew restarted after the plug was pulled");
  });
});

describe("reading a ledger without opening it", () => {
  test("a directory that holds no ledger reads as no receipts", () => {
    assert.deepEqual(readLedger(newDir()), []);
  });

  test("gives the receipts in the order they were written", () => {
    const { ledger, dir } = ledgerOf(4);
    assert.deepEqual(readLedger(dir), asStored(ledger.all()));
  });
});

describe("inspecting a ledger file", () => {
  /** Rewrites one line of the file, counting from 1, and leaves the rest alone. */
  function rewriteLine(dir: string, line: number, text: string): void {
    const lines = readFileSync(ledgerFile(dir), "utf8").split("\n");
    lines[line - 1] = text;
    writeFileSync(ledgerFile(dir), lines.join("\n"));
  }

  test("a clean file gives every receipt, no damage and no torn tail", () => {
    const { ledger, dir } = ledgerOf(4);
    const file = inspectLedger(dir);
    assert.deepEqual(file.receipts, asStored(ledger.all()));
    assert.deepEqual(file.damage, []);
    assert.equal(file.tornTail, false);
    assert.equal(ledgerFault(file), undefined);
  });

  test("a directory with no ledger is an empty, undamaged file", () => {
    assert.deepEqual(inspectLedger(newDir()), { receipts: [], damage: [], tornTail: false });
  });

  test("a garbled line in the middle is damage: it is named, and nothing after it is read", () => {
    const { ledger, dir } = ledgerOf(5);
    rewriteLine(dir, 3, '{"seq":3,"ts":"2026-12-18T02:00:0');
    const file = inspectLedger(dir);
    assert.deepEqual(file.receipts, asStored(ledger.all().slice(0, 2)));
    assert.deepEqual(file.damage, [{ line: 3, problem: "is not JSON; 2 line(s) after it were not read" }]);
    assert.deepEqual(readLedger(dir), file.receipts, "readLedger gives the same receipts, up to the damage");
    assert.match(ledgerFault(file) ?? "", /line 3 is not JSON/);
  });

  test("a line that is JSON but not a receipt is damage too", () => {
    for (const stray of ["null", "{}", "[]", '"a string"', '{"seq":"3","kind":"x"}']) {
      const { dir } = ledgerOf(3);
      rewriteLine(dir, 3, stray);
      assert.deepEqual(inspectLedger(dir).damage, [{ line: 3, problem: "is not a receipt" }], stray);
      assert.equal(inspectLedger(dir).receipts.length, 2, stray);
    }
  });

  test("a partial last line is a torn tail, not damage, even when what is there happens to be whole JSON", () => {
    const torn = ledgerOf(2);
    appendFileSync(ledgerFile(torn.dir), TORN);
    assert.deepEqual({ damage: inspectLedger(torn.dir).damage, tornTail: inspectLedger(torn.dir).tornTail, count: inspectLedger(torn.dir).receipts.length }, { damage: [], tornTail: true, count: 2 });
    const unended = ledgerOf(2);
    const whole = readFileSync(ledgerFile(unended.dir), "utf8").split("\n")[0] ?? "";
    appendFileSync(ledgerFile(unended.dir), whole);
    const file = inspectLedger(unended.dir);
    assert.equal(file.tornTail, true);
    assert.equal(file.receipts.length, 2, "a line counts only once its newline is on disk");
  });

  test("blank lines between receipts are passed over", () => {
    const { ledger, dir } = ledgerOf(2);
    writeFileSync(ledgerFile(dir), readFileSync(ledgerFile(dir), "utf8").replace("\n", "\n\n   \n"));
    assert.deepEqual(inspectLedger(dir), { receipts: asStored(ledger.all()), damage: [], tornTail: false });
  });
});

describe("opening a ledger that cannot be trusted", () => {
  test("is refused when a line is damaged, and the file is left as it was", () => {
    const { dir } = ledgerOf(4);
    const lines = readFileSync(ledgerFile(dir), "utf8").split("\n");
    lines[1] = "not a receipt at all";
    writeFileSync(ledgerFile(dir), lines.join("\n"));
    const before = readFileSync(ledgerFile(dir), "utf8");
    assert.throws(() => reopen(dir), /cannot be trusted \(line 2 is not JSON/);
    assert.equal(readFileSync(ledgerFile(dir), "utf8"), before);
  });

  test("is refused when a receipt was edited, and says which one", () => {
    const { dir } = ledgerOf(4);
    tamper(dir, editing(3, { actor: "someone else" }));
    assert.throws(() => reopen(dir), /cannot be trusted \(receipt 3: /);
  });

  test("is still allowed after a torn tail, which is repaired first", () => {
    const { dir } = ledgerOf(3);
    appendFileSync(ledgerFile(dir), TORN);
    assert.equal(reopen(dir).all().length, 3);
  });
});
