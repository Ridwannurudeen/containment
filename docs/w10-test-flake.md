# Admin wait-loop flake

## Historical failures

Both reports identify `admin wait loop caps 11 consecutive cooldowns and alternating cooldown/no-progress loops` in `forge/test/admin-ui.test.ts`. The two thermal-enabled failures occurred in separate runs of this same test at 32 available CPUs on `36360ab`. The isolated test and the full suite at eight-CPU affinity passed, according to `recheck_1.gates.on` in `codex-runs/w2/REVIEW-thermal-lite-FINDINGS.json`. The final-sync first run reported 2084 of 2085 passing. The isolated retry and the next full run passed. See the Fix round 1 gate table in `codex-runs/w2/REPORT-final-sync-2.md` and the failure stack in `codex-runs/w2/final-sync-2-fix1.log` at lines 7110 to 7128.

## Cause and regression probe

The fixture recorded SQL countdown delays and sent them to JSDOM as `setTimeout(..., 0)`. JSDOM 31.0.1 still uses a Node timer for each call. The longest case needs 31 timer turns to reach its expected 21st `prepareStorage` call, while Testing Library DOM 10.4.2 gives each fixture one second for `aria-busy` to clear. CPU scheduling can consume that deadline before the test reaches its retry-count and error-panel assertions.

A local preload delayed only JSDOM's zero-delay timer callbacks by 75 ms. The focused test failed on the original code with `aria-busy` still `true`, matching the historical error. The same probe passed after the fixture change. The preload was scoped to the Node process running the focused test.

The fixture delivers the 1000 ms and 3000 ms SQL callbacks via microtasks while recording their original delays. The fast path ends after 32 recorded waits so the watchdog can run if a retry loop continues. The Graph probe uses a cancellable timer in a race with async responses, so it keeps the original timer implementation. The existing assertions still require `aria-busy` to clear, exact retry counts of 11, 6, and 21, and a visible error panel in all three capped cases.

## Baseline runs

Five full `npm test` runs at `d4a0d4e` used Node 24.22.3 and the unchanged test-runner defaults with 32 available CPUs. The initial attempts hit TS2307 for the ignored `src/generated/shared/verify-figures.js` file. Compiling `tsconfig.backend.json` produced the file and let all five full runs execute. The first two full runs found two missing UI build inputs in the UI budget tests. Building the local Vite and esbuild assets from source recovered those tests for runs 3 to 5.

| Run | Passed | Failed | Result |
| --- | ---: | ---: | --- |
| 1 | 2083 | 2 | Both failures were UI budget tests with build assets missing. |
| 2 | 2083 | 2 | Same missing assets. |
| 3 | 2085 | 0 | All build inputs present. |
| 4 | 2085 | 0 | All build inputs present. |
| 5 | 2085 | 0 | 32 CPU burner processes ran for up to 240 seconds and used 5,581 aggregate CPU seconds. |

The wait-loop test passed in all five full baselines. Its failure was reproduced by the targeted timer-delay probe above.

## Verification after the fixture change

Five consecutive full `npm test` runs passed at default concurrency, outside the shared gate lock, with the fix applied over `d4a0d4e`. Every run passed 2085 tests with zero failures, cancellations or skips.

| Run | Wall time (s) | Load |
| --- | ---: | --- |
| 1 | 62.5 | Regular workload |
| 2 | 104.4 | Regular workload |
| 3 | 72.1 | Regular workload |
| 4 | 70.8 | Regular workload |
| 5 | 105.9 | 16 CPU burner processes stayed active through suite completion and used 1,550 aggregate CPU seconds. |

The gate run used `2223324` after `codex/m2-m3` advanced during the repeated runs. The merge left the admin fixture patch applicable as written.

## Round 2

The thermal Reset gate recorded `a user containment action bounds its lease wait by elapsed invocation time` failing at 10,001 ms. The test read the wall clock once to backdate invocation start by 7 seconds and again to seed the fake clock. A 1 ms gap left 2,999 ms until the production deadline, but the test advanced the clock in 250 ms steps and observed settlement 1 ms after the deadline. The fixture now starts the invocation at virtual time zero and begins polling at 7,000 ms on the same clock. The busy refusal and 10,000 ms limit still apply.

### Elapsed-time bounds in Forge tests

| Test | Bound | Clock |
| --- | ---: | --- |
| `containment.test.ts`, containment lease refusal | At most 10,000 ms | Fixed. Start and polling use one mock clock. |
| `service.test.ts`, R12 graph reads | Under 5,000 ms | Fixed. The fixture advances mocked 5 ms response timers in steps and retains the 200-read limit and the parallelism assertions. |
| `service.test.ts`, native v3 Create steps | Under 25,000 ms | Already mocked. |
| `service.test.ts`, native sample save | Between 0 and 10,000 ms, exclusive | Already mocked. |
| `service.test.ts`, user look-back lease refusal | At most 10,000 ms | Already mocked. Invocation starts after the mock clock is enabled. |
| `service.test.ts`, slow measurement save | Under 25,000 ms | Already mocked. |
| `service.test.ts`, slow solo approval | Under 25,000 ms | Already mocked. |
| `setup.test.ts`, mass-v3 self-test resolver | Under 25,000 ms | Already mocked. |
| `database.test.ts`, storage DDL and preparation | 10,000 ms trigger cutoff and one modeled DDL allowance | Already uses the fixture clock. |

The sweep covered `Date.now()`, `performance.now()`, `hrtime`, and elapsed-time comparisons in the Forge backend and UI test trees. The recovery fuzz timer only emits a diagnostic.

### Regression and mutation probes

A local preload supplied the historical 1 ms gap and reproduced `acquired at 10001 ms`. It also simulated a scheduling pause in the R12 graph test, which failed its wall-clock assertion. The containment, look-back, and graph tests all passed with the revised fixtures.

Extending the lease polling deadline by 1,000 ms in a private copy of the emitted backend made the revised containment test fail at 11,000 ms. The restored file matched its original SHA-256 digest, and the focused test passed again. The full digest is recorded in `codex-runs/w2/REPORT-test-flake-2.md`.

### Verification

Five consecutive full Forge runs at default concurrency, outside the gate lock, passed 2,163 tests each with no failures, cancellations or skips. Run 5 used 16 CPU workers, which stayed active through suite completion and used 1,043.1 aggregate CPU seconds.

| Run | Wall time (s) | Load |
| --- | ---: | --- |
| 1 | 55.7 | Regular workload |
| 2 | 80.0 | Regular workload |
| 3 | 68.8 | Regular workload |
| 4 | 60.2 | Regular workload |
| 5 | 68.7 | 16 CPU workers |

The locked build, manifest, UI budget, Forge suite, bench-bridge suite, and NOTICE gates all passed. The manifest check recorded zero outbound requests.
