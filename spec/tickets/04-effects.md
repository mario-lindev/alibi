# T04 · Repeat-safe side effects

## Goal

The protocol every side effect goes through (run Tirion, commit, push, open a pull request, merge,
comment, label, notify), so that a restart never does one twice without saying so. Omega's
checkpoints make sure a finished workflow step does not run again. The step that was running when
the plug was pulled does run again, and nobody knows how far it got. `Effects.run` settles that
from the ledger and, where it can, by looking at the world.

## Files

- `src/ledger/effects.ts` (signatures and doc comments: `spec/contract/src/ledger/effects.d.ts`)

## Depends on

Already built; use these as they are. Signatures are in `spec/contract/`.

| Module | Built in | Used here |
| --- | --- | --- |
| `src/ledger/ledger.ts` | T03 | `Ledger` |

## Behaviour

`new Effects(ledger, afterPerform = () => undefined)`.

`effectMarker(key)` is `<!-- alibi <key> -->`: a hidden line the workflows put at the end of a
comment's body, so a later run can find the comment an effect left.

### What is on record for a key

Scan every receipt whose `data.key` is the key, oldest first:

- an `effect.done` settles it: **done**, with `data.result` as the recorded value;
- an `effect.intent` means a try was **announced**, and that try is **pending**;
- an `effect.failed` means the last try said how it ended: no longer pending, still announced.

`started(key)` is true when the key was announced or done.

### `run(spec)`

| Step | Condition | What happens |
| --- | --- | --- |
| 1 | done | write `effect.replayed` with the message `already done, not repeated: <what>` and data `{ key }`; return the recorded value with `via: "replayed"`. Nothing else runs. |
| 2 | not pending | write `effect.intent` with `about to: <what>` and `{ key }`. So the first try is announced, and so is each try after one that said it failed. A try that went quiet (the process died) is not announced again. |
| 3 | announced before this call, and the spec has `reconcile` | call `reconcile()`. If it returns anything but `undefined`: write `effect.done` with `found already in place after a restart: <what>` and `{ key, via: "reconciled", result }`; return it with `via: "reconciled"`. `perform` is not called. |
| 4 | otherwise | call `perform()`. |
| 5 | `perform` threw | write `effect.failed` with `failed: <what> (<first 200 characters of the reason>)` and `{ key, error: <first 500 characters of the reason> }`, then rethrow the same error. No `effect.done` is written. |
| 6 | `perform` returned | call `afterPerform(key)`, then write `effect.done` with `{ key, via, result }` and return `{ value, via }`. |

In step 6, `via` is `"repeated"` when an earlier try was on record before this call, the spec has
no `reconcile`, and `idempotent` is not `true`; the message is then
`done again, with no way to see whether an earlier try landed: <what>`. Otherwise `via` is
`"performed"` and the message is `done: <what>`.

Every receipt is written with the spec's `actor` and `job`.

## Not obvious

- "Announced before this call" is judged from the ledger as it was when `run` started. The intent
  written in step 2 does not count, or the first try of every effect would be reconciled.
- Reconcile after a try that reported a failure too, not only after one that went quiet: a push
  can fail on the way back and still have landed.
- `afterPerform` sits between the effect and its receipt on purpose. The crash drill kills the
  process there, which is the worst moment to die. Do not call it when `perform` threw.
- The reason of a failure is the error's `message`, or `String(error)` for anything that is not
  an `Error`.
- Do not cache what is on record. Another process (the one before the restart) wrote part of the
  ledger; scan `ledger.all()` on every call.
- A replayed value comes back as it was stored, so results must be plain JSON values.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/effects.test.ts`

- **an effect run for the first time**
  - is performed once and hands back what it produced
  - writes its intent before it acts and its result once it is done
  - signs its receipts with the actor and the job, and says in words what the effect is
  - leaves the job out of its receipts when it belongs to none
  - runs the afterPerform hook with its key, after the effect and before the done receipt
  - does not touch an effect with another key
- **an effect already recorded as done**
  - is not performed again: the recorded result is replayed, and the world is left alone
  - adds one receipt per refused repeat and no second done receipt
  - is known by its key alone, whatever else the second request says
  - is still replayed, with the same result, after the ledger is reopened
- **an effect interrupted between the act and its receipt**
  - is found in place after the restart and not performed a second time
  - is recorded as done once, as found in place, with what the world showed
  - does not run the afterPerform hook, since nothing was performed
  - is replayed from then on, also after another restart
  - counts as found whatever the world shows, even a result such as 0
- **an effect interrupted before it took hold**
  - is performed after the restart, once the world has been asked and does not show it
  - is recorded as done once, as performed, without announcing its intent again
  - is done again when it has no way to look at the world, and its receipt says it may have happened twice
  - is simply performed when it has no way to look but doing it twice changes nothing
  - is not performed blindly when the world cannot be asked: the failure is passed on
- **an effect whose perform fails**
  - passes the failure on to whoever asked for it
  - records the failure and its reason after the intent, and no done receipt
  - does not run the afterPerform hook
  - is announced again and performed by the next run, once the world has been asked
- **asking whether an effect was started**
  - says no for an effect nobody announced
  - says no when only a receipt of another kind happens to carry the key
  - says yes once the effect is done
  - says yes after a restart for an effect an earlier process announced but never finished

## Acceptance

```
node build/tirion-build.mjs check 04
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
