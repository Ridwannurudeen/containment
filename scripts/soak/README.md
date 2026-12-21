# Recovery soak runner

Runs the deterministic lifecycle suite once at the start, then spends the rest
of the time budget on recovery fuzz batches with fresh, non-overlapping seed
ranges, all in one unattended process. Everything is offline; it uses only the
candidate worktree's local `forge/node_modules` and Node 24.

## Run against a candidate worktree

From the repository that contains `scripts/soak`:

```bash
node scripts/soak/run-soak.mjs ../app-w3-soak --minutes 12
```

Compile and the one lifecycle run take about 4 to 7 minutes before the first seed,
so a useful soak needs `--minutes 12` or more. Overnight, use `--minutes 300`.

Useful options:

```text
--minutes N     Time budget in minutes. Compile and lifecycle count inside it.
--seconds N     Time budget in seconds. Compile and lifecycle count inside it.
--seed N        First fuzz seed (unsigned 32-bit integer). Default: fresh from the clock.
--runs N        FUZZ_RUNS for each fuzz batch, 1 to 150. Default: 50.
--out DIR       Output base directory. Default: <runner repo>/soak-results.
```

With `--runs N`, a batch runs `FUZZ_RUNS=N` consecutive seeds starting at
`FUZZ_SEED=<firstSeed>` (covering `firstSeed` through `firstSeed + N - 1`), and
the next batch starts at `firstSeed + N`. Batches never overlap, so every seed
is tested once and a failure is reported once per failing batch. Each `runs`
entry records the batch range as `firstSeed`, `runs` and `lastSeed`. The
default `--runs 50` keeps process startup overhead low so the budget goes to
seeds. `--runs` above 150 is rejected with exit code 2 so a single batch stays
inside the fuzz test's timeout.

Before the loop the runner compiles the candidate once with the same two
TypeScript steps as `npm run test:lifecycle`. The candidate needs
`forge/node_modules` present (a symlink to an installed `node_modules` is
fine). Compile time, lifecycle time and fuzz time all count against the same
budget; the compile steps, lifecycle suite and every fuzz batch are given the
remaining budget as their timeout. If the budget runs out before any seed can
start, or before any fuzz batch completes, the runner writes the summary with
`stoppedBy: "budget-before-first-seed"` and exits 1 with a message saying how
long compile and lifecycle took.

## Stopping a soak gracefully

The runner prints its stop file path at start:
`[soak] stop file <outDir>/STOP (create it to stop gracefully)`. Create that
file (any content) while the soak runs. The runner polls for `STOP` every 1
second while a child runs and between compile, lifecycle and fuzz batches, kills
the active child, marks the active run `aborted`, sets `stoppedBy` to
`aborted`, fills `finishedAt` and `elapsedSeconds`, writes `summary.json` and
exits 143.

On Windows, this is the stop method to use. An external `SIGTERM`, `SIGINT`,
`taskkill` or `process.kill` is a hard kill that Node cannot intercept, so the
summary is left with `stoppedBy: null`, `finishedAt: null` and the active run
status `running`. Stop the runner with the `STOP` file instead:

```powershell
New-Item -ItemType File -Path "<runDir>/STOP"
```

On POSIX, `SIGINT` and `SIGTERM` are also handled: the active child is killed,
`summary.json` is written the same way, and the runner exits 130 or 143.

## Workers and memory

The runner does not pass `--max-old-space-size` and does not rewrite
`NODE_OPTIONS`; that flag is a no-op on hosts whose default heap is already
larger. Instead it bounds concurrency:

1. The lifecycle suite runs once at the start (it is deterministic and takes
   no seed) with `RECOVERY_LIFECYCLE_WORKERS=2`, so it uses at most two
   lifecycle workers instead of `min(8, availableParallelism())`. Replay it
   with the same value.
2. Every fuzz batch runs with `FUZZ_SEED`, `FUZZ_RUNS` and
   `RECOVERY_FUZZ_WORKERS=1`, so the fuzz runs in a single process.

Both environment variables are honoured by the suites themselves:
`RECOVERY_FUZZ_WORKERS` caps the fuzz worker count (default
`min(4, availableParallelism())`) and `RECOVERY_LIFECYCLE_WORKERS` caps the
lifecycle worker count (default `min(8, availableParallelism())`, maximum 8).
Because the memory bound comes from running fewer workers rather than a heap
flag, do not overlap the soak with other heavy gate runs on the same machine.

Results are written to:

```text
soak-results/<timestamp>/summary.json
soak-results/<timestamp>/logs/compile.log
soak-results/<timestamp>/logs/lifecycle.log
soak-results/<timestamp>/logs/batch-<firstSeed>-fuzz.log
```

`soak-results/` is gitignored.

## Summary fields

`summary.json` is written after compile, after the lifecycle suite, after each
fuzz batch and at exit. On `SIGINT` or `SIGTERM` (POSIX), on a console
`SIGBREAK` (Windows), or when the `STOP` file is created, the runner kills the
active child, sets `stoppedBy` to `aborted`, marks the active run `aborted`,
fills `finishedAt` and `elapsedSeconds`, writes `summary.json` and exits 130
for `SIGINT` or 143 otherwise. A `stoppedBy` of `null` remains only if the
process was hard-killed before it could handle the stop (on Windows an external
kill is always such a hard kill; use the `STOP` file).

Top-level fields:

- `worktree`: absolute path to the candidate worktree.
- `commit`: `git rev-parse HEAD` of the candidate, or `null` if unavailable.
- `dirty`: `true` when `git status --porcelain` in the candidate is non-empty,
  `false` when it is clean, or `null` when git is unavailable. A dirty flag
  means the soak ran uncommitted changes on top of `commit`.
- `startedAt`, `finishedAt`: ISO timestamps. `finishedAt` is `null` while running.
- `elapsedSeconds`: wall time since start at the last summary write, or `null`.
- `budgetSeconds`: the time budget from `--minutes` or `--seconds`.
- `fuzzRunsPerSeed`: the `--runs` value, recorded as `FUZZ_RUNS` per batch.
- `fuzzWorkers`: always `1` (`RECOVERY_FUZZ_WORKERS=1`).
- `lifecycleWorkers`: always `2` (`RECOVERY_LIFECYCLE_WORKERS=2`).
- `startSeed`: the first fuzz seed of the soak.
- `stoppedBy`: `budget` (time budget reached after at least one fuzz batch
  completed), `budget-before-first-seed` (no fuzz batch completed), or
  `compile-failed` (a compile step exited non-zero), `aborted` (SIGINT,
  SIGTERM, SIGBREAK or the `STOP` file), or `null` while running or after a
  hard kill.
- `compile`: `{ ok, failedStep, timedOut, aborted, durationMs, log }`. `ok` is
  false when a step failed, timed out at the budget or was aborted; `failedStep`
  is `backend` or `tests` (or `null`); `log` is relative to the run directory.
- `lifecycle`: `null` until run, then
  `{ ok, timedOut, aborted, exitCode, signal, durationMs, log, repro }`.
  It is recorded once per soak at the start, not per seed.
- `seedsRun`: expanded array of every seed in every started fuzz batch,
  including a batch interrupted by the budget or a stop.
- `passes`: every seed in batches whose fuzz test passed (a failing or
  interrupted batch contributes none).
- `failures`: failure entries, one per failed suite run. A lifecycle failure
  is recorded once at the start; a failing fuzz batch is recorded once with
  its batch range. Each entry has `seed` (batch first seed, or `null` for the
  lifecycle), `runs` (batch size, or `null` for the lifecycle), `failingSeeds`
  (real failing seeds parsed from the fuzz failure lines, `[]` if none),
  `suite` (`recovery-fuzz` or `lifecycle`), `exitCode`, `signal`, `durationMs`,
  `assertion`, `log` and `repro`.
- `seedCount`: `seedsRun.length`.
- `passCount`: `passes.length`.
- `failureCount`: number of failure entries, per suite or batch, not the count
  of failing seeds.
- `runs`: one object per fuzz batch:
  `{ firstSeed, runs, lastSeed, status, fuzz, durationMs }`. `status` is
  `running`, `pass`, `fail`, `interrupted` (budget timeout) or `aborted`
  (signal). `fuzz` is `null` until run, then
  `{ ok, timedOut, aborted, exitCode, signal, durationMs, log }`.
- `summaryPath`: absolute path of this `summary.json`.

## Exit codes

- `0`: finished at the budget with at least one completed fuzz batch and no
  failure entries.
- `1`: at least one failure entry, compile failed, or no fuzz batch completed
  (including a budget too short to run any seed, `stoppedBy:
  "budget-before-first-seed"`, even when a batch started and was interrupted).
- `2`: bad arguments or setup error (missing worktree, `forge/package.json`,
  `forge/node_modules/typescript` or another thrown error, including `--runs`
  above 150).
- `130`: stopped by `SIGINT`; summary written with `stoppedBy: "aborted"`.
- `143`: stopped by `SIGTERM`, `SIGBREAK` or the `STOP` file; summary written
  with `stoppedBy: "aborted"`.

## Replay a failing batch or the lifecycle suite

Every failure entry carries a `repro` command. The runner builds it with the
worktree path single-quoted (an embedded `'` is escaped as `'\''`) and includes
the worker variable, so it is copy-paste exact in a POSIX shell. The shape for
the recovery fuzz is:

```bash
cd '<worktree>/forge' && FUZZ_SEED=<firstSeed> FUZZ_RUNS=<runs> RECOVERY_FUZZ_WORKERS=1 node --test --test-force-exit dist/forge/test/recovery-fuzz.test.js
```

If source changed since the soak compiled the worktree, rebuild first:

```bash
cd '<worktree>/forge'
node node_modules/typescript/bin/tsc -p tsconfig.backend.json
node node_modules/typescript/bin/tsc
```

A lifecycle failure replays with:

```bash
cd '<worktree>/forge' && RECOVERY_LIFECYCLE_WORKERS=2 node --test --test-force-exit dist/forge/test/lifecycle/swap-lifecycle.test.js
```

PowerShell users can set the environment for one command and clear it
afterwards, so a later `npm test` in the same shell uses the default matrix:

```powershell
Push-Location "<worktree>/forge"
$env:FUZZ_SEED = "<firstSeed>"
$env:FUZZ_RUNS = "<runs>"
$env:RECOVERY_FUZZ_WORKERS = "1"
try {
  node --test --test-force-exit dist/forge/test/recovery-fuzz.test.js
} finally {
  Remove-Item Env:FUZZ_SEED, Env:FUZZ_RUNS, Env:RECOVERY_FUZZ_WORKERS -ErrorAction SilentlyContinue
  Pop-Location
}
```

The lifecycle suite is deterministic and has no random matrix, so it takes no
seed variable. The fuzz seed is the actual seed value passed to the generator,
and `FUZZ_RUNS=N` runs `N` consecutive seeds starting at `FUZZ_SEED`.

### Replay limitation

A seed replays the same action and fault sequence, but not every generated
identifier: approval generation ids, record revision ids and the Lab revision
hash vary from run to run. A replay therefore fixes the sequence of actions
and faults, not the generated ids, and a failure that depends on those values
may not reproduce. A failing trace in a soak log will not match its replay
byte for byte.

## Default seed and run count

With neither `FUZZ_SEED` nor `FUZZ_RUNS` set, the fuzz runs exactly the original
300 seeded sequences followed by the 5 directed claim-insert sequences starting
at `DEFAULT_FUZZ_SEED = 0x52454300` (1380270848), so a normal `npm test` is
unchanged. `FUZZ_SEED=<seed> FUZZ_RUNS=1` replays that seed's original
sequence. The older `RECOVERY_FUZZ_SEEDS` and `RECOVERY_FUZZ_COUNT` offset
variables still work when the new variables are absent.

## Fast seed unit test

The fast unit test at `forge/test/recovery-fuzz-seed.test.ts` checks that the
default seed and run count are unchanged and that a selected seed produces the
same offsets and random stream on every run. It is compiled to
`dist/forge/test/recovery-fuzz-seed.test.js`, so the normal `npm test` glob
picks it up and it runs in every gate. After compiling (or after `npm test`) it
can also be run alone:

```bash
cd '<worktree>/forge'
node --test dist/forge/test/recovery-fuzz-seed.test.js
```

## Runner tests

The runner's own tests cover repro quoting, the `--runs` cap, non-overlapping
`--runs` batches with one failure entry and the recorded commit/dirty flag,
lifecycle running once, real child-process `SIGINT`/`SIGTERM` summaries on
POSIX, the `STOP` file on every platform, a too-short budget, and a budget that
interrupts the only fuzz batch (non-zero exit):

```bash
node --test scripts/soak/run-soak.test.mjs
```
