# runs/

The record of **real** shifts, one folder per shift, exactly as the crew wrote it.

| File | What it is |
| --- | --- |
| `ledger.jsonl` | Every step the crew took, one hash-chained receipt per line. |
| `shift.log` | The same steps as a log, with local timestamps and their UTC offset. |
| `report.html`, `report.md`, `comic.svg`, `voice.txt` | The morning report in its four forms, generated from the ledger. A shift that ran on a Mac also leaves `voice.m4a`, the briefing read aloud. |
| `facts.json` | The fact sheet the report was written from. |
| `omega-trace.json` | Omega's own trace of the workflows. |

Check one yourself, with no network and no token:

```bash
npx alibi verify <shift>
```

**If this folder holds no shift, no real shift has been published yet.** Simulated shifts
(`npm run demo`, the test suite) are named `sim-…`, are stamped `SIMULATION` on everything they
write, and are kept out of this folder by `.gitignore`.
