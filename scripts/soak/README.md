# Recovery soak runner

Runs the recovery fuzz with fresh seeds and the lifecycle suite in one
unattended loop against a candidate worktree. Everything is offline; it uses
only the worktree's local `forge/node_modules` and Node 24.

## Run against a candidate worktree

From the repository that contains `scripts/soak`:

```bash
node scripts/soak/run-soak.mjs ../app-w3-soak --minutes 10
```

Useful options:

```text
--minutes N     Time budget in minutes.
--seconds N     Time budget in seconds.
--seed N        First fuzz seed (unsigned 32-bit integer). Default: fresh from the clock.
--runs N        FUZZ_RUNS for each seed. Default: 1.
--out DIR       Output base directory. Default: <runner repo>/soak-results.
```

Before the loop the runner compiles the candidate once with the same two
TypeScript steps as `npm run test:lifecycle`. The candidate needs
`forge/node_modules` present (a symlink to an installed `node_modules` is fine).

For each seed it runs, one after the other and never in parallel:

1. the recovery fuzz with `FUZZ_SEED=<seed>` and `FUZZ_RUNS=1` (and
   `RECOVERY_FUZZ_WORKERS=1` so the fuzz runs in a single process), then
2. the lifecycle suite (`dist/forge/test/lifecycle/swap-lifecycle.test.js`).

Every child node process is started with `--max-old-space-size=4096` and
`NODE_OPTIONS` also carries `--max-old-space-size=4096`. The loop checks the
remaining budget before each suite and stops at the budget; any suite cut off
by the budget is recorded as interrupted, not as a failure. The runner exits 0
when no failures were recorded and 1 when any failure was recorded (or compile
failed).

Results are written to:

```text
soak-results/<timestamp>/summary.json
soak-results/<timestamp>/logs/compile.log
soak-results/<timestamp>/logs/seed-<seed>-fuzz.log
soak-results/<timestamp>/logs/seed-<seed>-lifecycle.log
```

`soak-results/` is gitignored. `summary.json` records `worktree`, `commit`,
`startedAt`, `finishedAt`, `elapsedSeconds`, `budgetSeconds`, `startSeed`,
`stoppedBy`, `compile`, `seedsRun` (array of seeds attempted), `passes` (seeds
where both suites passed), `failures`, `seedCount`, `passCount`, `failureCount`,
and `runs` (per-seed suite details). Each failure entry has `seed`, `suite`,
`exitCode`, `durationMs`, `assertion`, `log`, and `repro`, the minimal command
to replay it.

## Replay a failing seed

Every failure entry carries a `repro` command. The shape for the recovery fuzz
is:

```bash
cd <worktree>/forge
FUZZ_SEED=<seed> FUZZ_RUNS=1 node --max-old-space-size=4096 --test --test-force-exit dist/forge/test/recovery-fuzz.test.js
```

If source changed since the soak compiled the worktree, rebuild first:

```bash
cd <worktree>/forge
node --max-old-space-size=4096 node_modules/typescript/bin/tsc -p tsconfig.backend.json
node --max-old-space-size=4096 node_modules/typescript/bin/tsc
```

A lifecycle failure replays with:

```bash
cd <worktree>/forge
node --max-old-space-size=4096 --test --test-force-exit dist/forge/test/lifecycle/swap-lifecycle.test.js
```

PowerShell users can set the environment first:

```powershell
$env:FUZZ_SEED = "<seed>"
$env:FUZZ_RUNS = "1"
node --max-old-space-size=4096 --test --test-force-exit dist/forge/test/recovery-fuzz.test.js
```

The lifecycle suite is deterministic and has no random matrix, so it takes no
seed variable. The fuzz seed is the actual seed value passed to the generator,
and `FUZZ_RUNS=N` runs `N` consecutive seeds starting at `FUZZ_SEED`.

## Default seed and run count

With neither `FUZZ_SEED` nor `FUZZ_RUNS` set, the fuzz runs exactly the original
300 seeded sequences followed by the 5 directed claim-insert sequences starting
at `DEFAULT_FUZZ_SEED = 0x52454300` (1380270848), so a normal `npm test` is
unchanged. `FUZZ_SEED=<seed> FUZZ_RUNS=1` replays that seed's original
sequence. The older `RECOVERY_FUZZ_SEEDS` and `RECOVERY_FUZZ_COUNT` offset
variables still work when the new variables are absent.

## Fast seed unit test

The fast unit test checks that the default seed and run count are unchanged and
that a selected seed produces the same offsets and random stream on every run.
It lives in `forge/test/soak/` so the normal `npm test` file list and output
stay unchanged. After compiling (or after `npm test`):

```bash
cd <worktree>/forge
node --test dist/forge/test/soak/recovery-fuzz-seed.test.js
```
