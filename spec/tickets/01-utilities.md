# T01 · Shared types and utilities

## Goal

The vocabulary every other file shares, and four small utility modules: hashing, crash-safe file
writes, clock helpers, and running programs without a shell. Nothing here knows about shifts or
agents. Everything later leans on two promises made here: a value always hashes the same on every
machine, and a write the crew depends on after a crash is either fully on disk or not there at all.

## Files

- `src/types.ts` (signatures and doc comments: `spec/contract/src/types.d.ts`)
- `src/util/hash.ts` (signatures and doc comments: `spec/contract/src/util/hash.d.ts`)
- `src/util/fsx.ts` (signatures and doc comments: `spec/contract/src/util/fsx.d.ts`)
- `src/util/clock.ts` (signatures and doc comments: `spec/contract/src/util/clock.d.ts`)
- `src/util/exec.ts` (signatures and doc comments: `spec/contract/src/util/exec.d.ts`)

## Depends on

Nothing but Node's own modules.

## Behaviour

### `src/types.ts`

Types only: no runtime code at all. Take every name, field and doc comment from
`spec/contract/src/types.d.ts` exactly; the rest of the code base and the tests are written
against those names.

### `src/util/hash.ts`

| Function | What it returns |
| --- | --- |
| `sha256(text)` | the SHA-256 of the UTF-8 text, as 64 lowercase hex characters |
| `canonicalJson(value)` | `JSON.stringify` of the value with the keys of every object, at every depth, sorted. Arrays keep their order. Primitives, `null`, `[]` and `{}` come out as `JSON.stringify` gives them. |
| `shortId(text, length = 10)` | the first `length` characters of `sha256(text)` |
| `slug(text, max = 40)` | lowercase the text, split it on every run of characters outside `a-z0-9`, drop empty pieces, join with `-`, cut to `max` characters, then drop one trailing `-` if the cut left one |

### `src/util/fsx.ts`

| Function | What it does |
| --- | --- |
| `ensureDir(dir)` | creates the directory and its parents; fine if it exists |
| `writeAtomic(path, content)` | creates the parent directory, writes `content` to `<path>.<pid>.tmp`, fsyncs it, closes it, renames it over `path` |
| `writeJson(path, value)` | `writeAtomic` of the value as JSON indented by two spaces, plus a final newline |
| `readJson<T>(path, fallback)` | the parsed file; `fallback` when the file is missing or is not JSON |
| `appendJsonLine(path, value)` | creates the parent directory, appends `JSON.stringify(value)` plus a newline, and fsyncs before returning |
| `appendLine(path, line)` | creates the parent directory and appends the line plus a newline (no fsync) |
| `readText(path, fallback = "")` | the file as UTF-8 text, or `fallback` when it is missing |

### `src/util/clock.ts`

| Export | What it is |
| --- | --- |
| `systemClock` | a `Clock`: `now()` is `new Date()`, `sleep(ms)` resolves after `ms` |
| `localIso(date)` | `YYYY-MM-DDTHH:MM:SS±HH:MM` in the machine's local time with its UTC offset, no milliseconds. The offset is `-date.getTimezoneOffset()` minutes; a zero offset is `+00:00`. |
| `clockTime(iso)` | `HH:MM` of that instant in local time |
| `formatDuration(ms)` | under 1000: `<rounded>ms`. Otherwise round to whole seconds, then: an hour or more `6h 12m`, a minute or more `4m 03s`, else `42s`. Minutes after hours and seconds after minutes are two digits. |
| `shiftIdFor(date)` | `YYYY-MM-DD-HHMM` in local time; these ids sort by time |

### `src/util/exec.ts`

- `resolveBinary(name, pathVar = process.env.PATH ?? "")`: an absolute `name` is returned as it is
  when the file is executable, else `undefined`. Any other name is looked for in each non-empty
  directory of `pathVar`, split on the platform's path delimiter; the first executable match wins.
- `exec(binary, args, options)` spawns the program **without a shell**, with pipes on all three
  streams and `options.env ?? process.env` as its environment. It writes `options.input ?? ""` to
  stdin and closes it. It keeps the last `options.maxOutput` characters of each stream (default
  200 000). It never rejects:
  - a normal exit resolves with the program's exit code;
  - with `timeoutMs`, a program still running when the time is up is killed with `SIGKILL`; the
    result has `timedOut: true` and code 124;
  - a program that cannot be started resolves with code 127 and the error's message appended to
    `stderr` on a new line;
  - a program killed by a signal that was not the timeout resolves with code 1.
  `durationMs` is the wall-clock time from spawn to close.
- `execOk(binary, args, options)` is `exec`, but a non-zero exit throws
  `<program> <first three args> exited <code>: <tail>`, where `<program>` is the last path segment
  of `binary` and `<tail>` is the last 6 lines of stderr, or of stdout when stderr is empty. The
  whole message goes through `discreet(message, options.cwd)` first. On success it returns stdout.
- `discreet(text, cwd?)` makes text fit to keep. What the crew keeps (in a receipt, a pull
  request, the morning report) may be published, so it does not say where on this machine things
  live and it carries no password:
  - whatever stands between `://` and an `@` that comes before the next `/` or whitespace is
    replaced by `***` (`https://ada:secret@git.example/x` and `https://<token>@github.com/x` both
    become `https://***@…`). A URL without an `@` there is left exactly as it is. Do this with one
    forward pass over the text (find `://`, walk to the first `/`, `@` or whitespace), not with a
    regular expression that can backtrack: the text is a program's output and may be long.
  - then `cwd` (when given) becomes `.` and the home directory (`os.homedir()`) becomes `~`. Each
    of the two is replaced under both of its spellings: as written, and as
    `fs.realpathSync.native` resolves it (on a Mac `/var/…` is `/private/var/…`; a directory that
    no longer exists has only the spelling it was given). Longest spelling first, so a worktree
    inside the home directory becomes `.` and not `~/…`.
  - a directory is replaced only where it stands as a whole path or the start of one: the
    character before it and the character after it must not be a letter, a digit, `_`, `.` or `-`
    (Unicode letters and digits count). `/home/ann` is left alone inside `/home/anna` and
    `/home/ann.old`. A spelling of one character (`/`) is never replaced.
- `lastLines(text, count)`: split on newlines, trim the end of each line, drop empty lines, keep
  the last `count`, join with newlines.
- `isAlive(pid)`: false for anything that is not a positive integer. Otherwise send signal 0:
  no error means alive; an `EPERM` error also means alive (the process exists but belongs to
  someone else); any other error means not alive.

## Not obvious

- `canonicalJson` must order keys by UTF-16 code unit (`a < b`), never with `localeCompare`. Locale
  order differs between machines, and a ledger written on one machine has to verify on another.
  The sort needs an explicit compare function (a lint rule), and a nested ternary is also a lint
  finding, so write the comparison as a small named function.
- The temp file of `writeAtomic` carries the process id so two processes never write the same temp
  file. Close the file descriptor in a `finally`.
- `exec` must attach an `error` handler to the child's stdin and ignore what it gets. A program
  that exits before reading its input otherwise crashes the crew with an unhandled `EPIPE`.
- `exec` settles once: clear the timeout timer when the child closes.

## What the acceptance tests check

The names of the tests, as an outline. The test files themselves are the reference.

`test/unit/util.test.ts`

- **sha256**
  - the digest of a text is its standard SHA-256, as 64 lowercase hex characters
  - text outside ASCII is hashed as UTF-8
- **canonicalJson**
  - orders keys by code unit, never by the machine's language, so a hash is the same everywhere
  - objects with the same entries in a different order give the same text
  - keys are sorted at every level, also inside arrays, while arrays keep their order
  - the canonical text parses back to the value it was made from
  - scalars, null and empty containers are written as plain JSON
  - a value gives the same text in memory as after a trip through a JSON file
  - the value passed in is left as it was
- **shortId**
  - a short id is ten lowercase hex characters unless another length is asked for
  - the same text gives the same id on every run and machine: the start of its SHA-256
  - different texts give different ids
- **slug**
  - a slug is lowercase, with every run of other characters turned into one dash
  - a slug never starts or ends with a dash
  - a text of exactly the limit is kept whole and one character more is cut
  - a slug that is cut right after a dash loses that dash too
  - junk at the start of a text does not use up the limit
  - a text without letters or digits gives an empty slug
  - whatever the text, the slug is safe inside a branch name and within the limit
- **files that survive a crash**
  - ensureDir creates every missing directory on the way and accepts one that is already there
  - writeAtomic creates the file, and the directories above it when they are missing
  - writeAtomic replaces the previous content completely, also with nothing
  - writeAtomic leaves nothing in the directory but the finished file
  - a value written atomically is never seen half-written
  - a value written with writeJson is read back unchanged by readJson
  - readJson gives the fallback when there is no file
  - readJson gives the fallback when the file does not hold valid JSON
  - readJson gives the fallback when the path cannot be read as a file
  - readJson returns stored values such as 0 and false as they are, not the fallback
  - appendJsonLine adds one line per value, each ended by a newline
  - appendLine adds each text as its own line, creating the file and its directories
  - readText returns the content of a file, and the fallback when there is none
- **clocks and times**
  - the system clock tells the time of the machine
  - sleeping on the system clock waits about as long as asked
  - a local timestamp shows the wall-clock time of its zone, followed by the zone's offset from UTC
  - a zone behind UTC gets a negative offset, also when it is not a whole number of hours
  - UTC is written with the offset +00:00
  - the offset is the one in force on that date, so it follows daylight saving time
  - every field of a local timestamp is padded to its full width
  - a local timestamp names the same second as the date it was made from, in any zone
  - clockTime shows the hour and minute on the reader's local clock
  - clockTime pads the hour and the minute to two digits
  - clockTime reads back what localIso wrote in the same zone
  - a duration under a second is shown in milliseconds
  - a duration under a minute is shown in whole seconds
  - a duration under an hour is shown as minutes and two-digit seconds
  - a duration of an hour or more is shown as hours and two-digit minutes
  - a duration that rounds up to a full minute or hour is shown in the bigger unit
  - a shift id is the local date and time of its start, down to the minute
  - shift ids sort in the order the shifts were started
- **finding programs**
  - a program is resolved to its absolute path in the first PATH directory that has it
  - a file that is not executable is passed over
  - empty PATH entries are skipped: they do not stand for the current directory
  - a program that is nowhere on the PATH resolves to nothing
  - when no search path is given, the PATH of the environment is searched
  - in an environment without a PATH an unknown program still resolves to nothing
  - an absolute path resolves to itself when it is executable, whatever the PATH
  - an absolute path that is missing or not executable resolves to nothing
- **running programs**
  - exec reports the exit code and what the program wrote to each stream
  - a program that exits non-zero is reported, not thrown
  - arguments reach the program exactly as given, with no shell in between
  - the program reads the given input on its standard input
  - without input the program finds its standard input closed, so it cannot hang waiting for some
  - a program that exits without reading its input still ends cleanly
  - the program runs in the directory it is given
  - the program sees exactly the environment it is given
  - a program given no environment of its own inherits the caller's
  - a program that runs past its time limit is killed and reported as timed out, with exit code 124
  - the time limit holds for a program that ignores a polite request to stop
  - a program that finishes within its time limit is not marked as timed out
  - a program that cannot be started is reported with exit code 127 and the reason, not thrown
  - a program killed by a signal counts as failed, not as timed out
  - only the end of each output stream is kept once it grows past the limit
  - output of exactly the limit is kept whole, one character more drops the first
  - by default a very long output is cut down to its end
  - execOk returns what the program printed when it succeeds
  - execOk throws when the program fails, naming the program, its exit code and its error output
  - execOk quotes the program's standard output when it wrote no error output
  - execOk quotes only the end of a long error output
  - execOk throws when the program cannot be started
- **discreet: what is kept does not say where things live on this machine**
  - the directory a program ran in is written as '.'
  - so is the same directory as the file system resolves it
  - a directory that is gone is still taken out by its name
  - the home directory is written as '~', with or without a directory to call '.'
  - only whole directory names are replaced: a longer name that starts the same way is left alone
  - every occurrence is replaced
  - what stands before the @ of a URL is left out: a user and password, or a token alone
  - a URL without credentials is left exactly as it is, also when an @ comes later in it
  - each URL in a text is treated by itself
  - text with none of this in it comes back unchanged, and long text stays quick
  - execOk's error is discreet about the directory the program ran in
- **lastLines**
  - the last lines of a text are returned in their order
  - a text with fewer lines than asked for is returned whole
  - blank lines are left out and do not count
  - trailing spaces and carriage returns are trimmed, indentation is kept
  - a text with nothing in it has no last lines
- **isAlive**
  - the current process is alive
  - a number that cannot be the id of one process is never alive
  - a child process is alive while it runs and no longer once it has ended
  - a process that belongs to someone else still counts as alive

## Acceptance

```
node build/tirion-build.mjs check 01
```

The check passes when the files exist, type-check together with everything they import, pass SonarSource's lint rules, and the tests above pass.
