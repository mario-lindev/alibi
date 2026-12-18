# T03 · The ledger

## Goal

The ledger: an append-only list of receipts, one JSON object per line in `ledger.jsonl`, each
hashed over the one before it. It is the crew's only memory of what it did. The morning report is
written from it, `alibi verify` checks it, and a restarted crew reads it to know what is already
done. So it has to survive a power cut in the middle of a write, and it has to refuse to be built
on once it can no longer be trusted. The same receipts are mirrored as readable lines in
`shift.log`, which is the run log a person reads.

## Files

- `src/ledger/ledger.ts` (signatures and doc comments: `spec/contract/src/ledger/ledger.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/types.ts` | T01 | `Clock`, `Receipt`, `ReceiptDraft` |
| `src/util/clock.ts` | T01 | `localIso` |
| `src/util/exec.ts` | T01 | `discreet` |
| `src/util/fsx.ts` | T01 | `appendJsonLine`, `appendLine`, `ensureDir`, `readText` |
| `src/util/hash.ts` | T01 | `canonicalJson`, `sha256` |

## Behaviour

### The chain

- `GENESIS` is 64 zeros: the `prev` of the first receipt.
- `receiptHash(receipt without its hash)` is `sha256(canonicalJson(...))` of exactly the fields
  that are there.
- `verifyChain(receipts)` walks the list and reports, per receipt and in this order:
  `expected seq <n>` when `seq` is not its position counting from 1;
  `does not link to the receipt before it` when `prev` is not the previous receipt's hash
  (`GENESIS` for the first); `content does not match its hash` when the hash is wrong. Each
  problem is `{ seq, problem }` with the receipt's own `seq`. The walk always carries on from the
  receipt's stored hash, so one edit is not reported again at every later receipt. An empty list
  has no problems.

### Reading a file: `inspectLedger(dir)`

Reads `<dir>/ledger.jsonl` (a missing file reads as empty) and returns `{ receipts, damage, tornTail }`.

- A line counts once its newline is on disk. Text after the last newline is a write that a power
  cut interrupted: it is never parsed, and `tornTail` is true when it is not blank.
- Blank lines are skipped.
- A complete line that does not parse is damage with the problem `is not JSON`. One that parses
  but is not shaped like a receipt is damage with the problem `is not a receipt`. A receipt has
  string `ts`, `shift`, `kind`, `actor`, `prev` and `hash`, a number `seq`, a `data` that is an
  object (not an array, not `null`), and a `job` that is a string when present.
- Reading stops at the first damaged line. `damage` then holds that one entry, with the line
  number counted from 1; when non-blank lines follow it, the problem ends with
  `; <n> line(s) after it were not read`.
- `receipts` is everything before the damage.

`readLedger(dir)` is `inspectLedger(dir).receipts`.

`ledgerFault(file)` gives the first reason not to trust a file, or `undefined`:
`line <n> <problem>` for damage, else `receipt <seq>: <problem>` for the first chain problem.

### Writing: `class Ledger`

`new Ledger(dir, shift, clock)`:

1. creates `dir`; sets `path` to `<dir>/ledger.jsonl` and `logPath` to `<dir>/shift.log`;
2. if the file ends in a partial line, cuts the file back to the end of its last complete line;
3. inspects the file, and if `ledgerFault` finds anything, throws
   ``<path> cannot be trusted (<fault>); refusing to add to it. Run `alibi verify`, then restore the file or move it aside.``;
4. keeps the receipts it read in memory.

`append(draft)` builds the receipt (`seq` is the count so far plus 1, `ts` is
`localIso(clock.now())`, `shift`, `kind`, `actor`, `job` only when the draft has one, `data`,
`prev` is the last hash or `GENESIS`, then `hash`), and then, in this order: appends it to
`ledger.jsonl` with an fsync, appends its log line to `shift.log`, adds it to memory, calls
`onLine(line)`, returns it.

The `data` that is kept is a copy of the draft's, made discreet: every string in it goes through
`discreet(text)` from `src/util/exec.ts` (T01), at any depth, including strings in objects that
are inside lists. The one exception is a string that is itself an element of a list: lists of
strings are what the crew reads back and acts on (a command, file names, labels), so they are kept
exactly as given. Numbers, booleans and `null` are kept as they are, and the caller's object is
not changed. The receipt is hashed, written and logged as it is kept. The ledger is the part of a
shift a team publishes, and it cannot be edited afterwards; this is the net under the places that
already make their text discreet (T01, T11, T12).

The log line is `<ts>  <actor padded to 10> <message>` and, when the receipt has a job, ` [<job>]`
at the end. There are two spaces after the timestamp. The message is `data.msg` when that is a
string, else the receipt's kind.

`note(actor, kind, msg, data = {}, job?)` appends a receipt whose data is `{ msg, ...data }`.
`all()` is every receipt in order, `ofKind(kind)` those of one kind, `last()` the newest or
`undefined`. `onLine` is a public property that does nothing by default.

## Not obvious

- A receipt without a job must not have a `job` key at all, not `job: undefined`. The key is part
  of what is hashed and of what is on disk.
- The cut in step 2 is made in **bytes**: receipts hold text outside ASCII, and a tear can split a
  character. Work out the byte length of the text up to and including the last newline.
- Reading never changes the file. Only the constructor repairs, and only a torn tail.
- The order inside `append` is the crash guarantee: the receipt is on disk before anything else
  hears of it.
- An empty or missing ledger is a valid chain, so a new shift opens without complaint. (Whether an
  empty ledger backs a report is the audit's question, in T06.)

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/ledger.test.ts`

- **a new ledger**
  - starts empty, in memory and on disk
  - creates its directory when it is not there yet
  - keeps its receipts in ledger.jsonl and its log in shift.log, inside its directory
- **appending receipts**
  - the first receipt is number 1 and links to the genesis hash
  - each later receipt is numbered in order and links to the hash of the one before
  - a receipt carries the shift, kind, actor, job and data it was given
  - a receipt about no job in particular has no job, in memory or on disk
  - a receipt is stamped with the time on the clock when it is written
  - a receipt's hash is the hash of everything else in it
  - every receipt is on disk, one JSON object per line, by the time append returns
  - all lists every receipt in the order it was written, and last is the newest
  - ofKind picks out the receipts of one kind, in the order they were written
  - note writes a receipt whose data is the message plus the evidence given
  - note needs neither evidence nor a job
- **the shift log**
  - gets one readable line per receipt, with its time, actor, message and job
  - shows the kind of a receipt that has no message
  - is heard line by line through onLine, once per receipt, as it is written
- **what a receipt keeps**
  - no text in a receipt says where the home directory is: it is written as '~'
  - nor does it carry a password inside a URL
  - a list of strings is kept exactly as it was given, because the crew reads it back and acts on it
  - text inside objects that are inside a list is still made discreet
  - numbers, booleans and nulls are kept as they are, and the caller's own data is not changed
  - the receipt is hashed as it is kept, so the chain verifies and reads back the same
- **verifying the chain**
  - an empty ledger is a valid chain
  - a ledger nobody touched has no problems, in memory or read back from disk
    - a receipt whose ${field} was edited after the fact is reported at its sequence number
  - a receipt pointed at another predecessor is reported as unlinked and as changed
  - a receipt that was given another number is reported as out of order and as changed
  - a forger who also recomputes the edited receipt's hash breaks the link of the receipt after it
  - a deleted receipt is reported at the receipt that now stands in its place
  - a deleted first receipt is reported at the receipt that now opens the ledger
  - two receipts that changed places are both reported
  - a receipt slipped in between two others is given away by the receipt after it, however well it is forged
  - a receipt that was copied in a second time is reported
  - a stored receipt whose keys were put in another order still verifies: the hash is over its content
- **after a crash in the middle of a write**
  - a reader gets every whole receipt and ignores the torn last line
  - reading a ledger never changes the file, torn or not
  - reopening the ledger cuts the torn line off and keeps every whole receipt
  - the first receipt after the repair carries the chain on from the last whole one
  - the cut is made at the right byte when the receipts hold text outside ASCII, even if the tear split a character
  - a ledger torn inside its very first receipt reopens empty and starts the chain afresh
- **reopening a ledger**
  - leaves a file that ends cleanly exactly as it was
  - brings back every receipt written before, unchanged
  - continues the numbering and the chain where the earlier ledger stopped
  - keeps adding to the same shift log
- **reading a ledger without opening it**
  - a directory that holds no ledger reads as no receipts
  - gives the receipts in the order they were written
- **inspecting a ledger file**
  - a clean file gives every receipt, no damage and no torn tail
  - a directory with no ledger is an empty, undamaged file
  - a garbled line in the middle is damage: it is named, and nothing after it is read
  - a line that is JSON but not a receipt is damage too
  - a partial last line is a torn tail, not damage, even when what is there happens to be whole JSON
  - blank lines between receipts are passed over
- **opening a ledger that cannot be trusted**
  - is refused when a line is damaged, and the file is left as it was
  - is refused when a receipt was edited, and says which one
  - is still allowed after a torn tail, which is repaired first

## Acceptance

```
node build/tirion-build.mjs check 03
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
