# M2 and M3 build report

1 December 2026. Base `c536afe` approved by the owner; branch `codex/m2-m3` created from it. `master` is unchanged.

## Checkpoint 1

Implemented, awaiting the full Forge lint gate. **No checkpoint commit yet.**

- Changes: `remote/src/agent.ts`, `engine.ts`, `request.ts`, `report.ts`, `server.ts`, `log.ts`, `index.ts`; both package manifests and the remote lockfile; `remote/test/checkpoint1.test.ts`, `log.test.ts`, `helpers.ts`, `rpc.test.ts`.
- The confirmation includes the written load; the evidence retains it and says "computed evidence; disposition by a qualified person".
- Calibration validation rejects unknown endpoints, impossible dates, links preceding the standard's first recorded calibration, self-links and same-time cycles. Later chronological re-calibration loops remain supported. Invalid records produce a failed task with the record details and permit a corrected retry.
- Ambiguous requests pause for an explicit instrument choice, including multiple complete failure clauses. The choice preserves that clause's values, date and load; undated requests retain their original request time. No look-back runs before the usual confirmation.
- Logs omit account ids, site URLs, message previews, free-text API errors and author details. Structured request correlation, FIT timing and operation statuses remain. Runtime dependency warnings/errors emit severity events without echoed request content.
- Packages are `asfound` and `asfound-remote`; product names in runtime code come from `brand.ts`. Existing direct dependencies are pinned to their already installed versions; no dependency upgrades or additions.
- Tests: **169 before, 191 after**, all passing. New regressions were observed failing before fixes. `npm run simulate` passes; original step headline counts remain **52 still conform / 3 now fail / 2 indeterminate**.
- Forge has no UI tests/build or shared-engine parity suite in M1; those are introduced by later checkpoints. Local manifest validation and client-side lint report zero errors and warnings. These local checks do not prove cloud validation.
- **Full lint failure:** `forge lint -e development` exits 1: `Error: Permission denied. (requestId: b3600f5607664fb1972f33af711192b5)`. The command was explicitly permitted in the goal. No login, credential inspection, app settings change, deploy or installation was attempted. The orchestrator must resolve CLI access and rerun this required check before the checkpoint can be committed and checkpoint 2 started.
- Review focus: ambiguity across clauses and request times; chronological rather than purely structural cycle detection; emitted file/stdout/stderr privacy.
- Independent review: no outstanding code findings after regression fixes; 89 focused parser/checkpoint tests also passed in the review context.

### Review fixes

Second review, 7 findings, all fixed. Each new test was observed failing before its fix.
1. **Clause split** (`request.ts`). A date or load written before the next clause's instrument id now goes with that clause. The cut falls after the last `;`, `\n` or sentence `.` before the id. With no separator, it falls at the first date or load that does not directly follow the previous clause's numbers. So "± 0.10 mg at 100 g and REF-100G …" keeps the load with the first clause.
   - Tests: three wordings added to the two-clause table (`; on 2026-10-07 REF-100G`, newline + `On 2026-10-07 REF-100G`, `and on 2026-10-07 REF-100G`). Every row now also checks that BAL-01 does not get REF-100G's date. One trailing-load test.
2. **Cycles**. The engine's two circular-traceability throws are now `CalibrationError`. `validateCalibrations` walks the same edges the engine expands: the start of each parent interval holding the calibration time, and every as-found knot in it, including a failed recalibration that ends the interval. The B/W/B lab is now rejected up front. The day-5 pass variant in `engine.test.ts` stays accepted.
   - The agent ends the task FAILED through `publishStatus` when a record error comes from `validateCalibrations`, either `ask()`, `recordFailure` or `knownStates`. This clears `sessions`/`activeByContext`.
   - Tests: validator/engine agreement, plus three rpc tests: the lab turns circular before the question, while it is open, and after "yes". Each ends FAILED, and a retry in the same context gets a new task.
3. **Use before the first recorded calibration** is accepted again, so the earlier bullet's rule is withdrawn. The test that asserted that rule now asserts that this history validates and that the look-back reports "no earlier calibration on record". Unknown endpoints, impossible dates, self-links and cycles are still rejected.
4. **Same id, different values**. A new `ambiguous-values` parse result and a `select-clause` phase. The agent lists the candidate clauses verbatim and takes a number or "no". Identical values proceed without asking. Tests: parser and rpc.
5. **"no" at the instrument question** completes the task with the confirm phase's "Look-back not run" text. An id match is checked first, so ids such as `NO-1` still select. The question now mentions "no". Test added.
6. **Diagnostics test**. The console methods are restored by `t.mock`, the diagnostics are installed, and then `process.stderr.write` is spied on. Checked by mutation: without `logRuntimeDiagnostics` the assertion fails, listing the SDK and parser output.
7. **Express error handler** (`server.ts`). It returns `{"error":"internal error"}` with status 500, or `{"error":"bad request"}` for a 4xx such as body-parser's 400, with no message or stack. It logs only `http.error` with the error class and status. Test added.

Tests: **191 before, 205 after**, all passing. `npm run simulate` passes, and the headline is still **52 still conform / 3 now fail / 2 indeterminate**.

## Remaining checkpoints

2–8 have not started: metrology and sample lab; Jira notebook and shared Forge engine; remote Jira reads and durable state; panel and lab editor; containment and release gate; health/setup/privacy/dependency notices; bench bridge and investigation. Checkpoint 9 remains optional after 1–8 pass. No completed checkpoint is being claimed for these items.

## Scope changes

None. The manifest, app id, connector key and endpoint key are unchanged.

## Dependencies

No new packages. Existing runtime pins verified in the lockfile: `@a2a-js/sdk` 1.3.0 (Apache-2.0), `express` 5.3.0 (MIT), `jose` 6.2.17 (MIT). Existing development dependencies are also pinned exactly.

## Live checks

No live Jira behaviour is claimed. The site checklist and checkpoint 2 headline/model counts will be added when their checkpoints are implemented. No push, deployment, SSH or Marketplace action has occurred.
