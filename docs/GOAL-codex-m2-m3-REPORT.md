# M2 and M3 build report

2 December 2026. Base `c536afe` approved by the owner; branch `codex/m2-m3` created from it. `master` is unchanged. This run completes **checkpoint 2 only**.

## Checkpoint 1

Committed as **`3b28547`**. The owner explicitly deferred the Forge cloud lint gate for this run.

- Changes: `remote/src/agent.ts`, `engine.ts`, `request.ts`, `report.ts`, `server.ts`, `log.ts`, `index.ts`; both package manifests and the remote lockfile; `remote/test/checkpoint1.test.ts`, `log.test.ts`, `helpers.ts`, `rpc.test.ts`.
- The confirmation includes the written load; the evidence retains it and says "computed evidence; disposition by a qualified person".
- Calibration validation rejects unknown endpoints, impossible dates, links preceding the standard's first recorded calibration, self-links and same-time cycles. Later chronological re-calibration loops remain supported. Invalid records produce a failed task with the record details and permit a corrected retry.
- Ambiguous requests pause for an explicit instrument choice, including multiple complete failure clauses. The choice preserves that clause's values, date and load; undated requests retain their original request time. No look-back runs before the usual confirmation.
- Logs omit account ids, site URLs, message previews, free-text API errors and author details. Structured request correlation, FIT timing and operation statuses remain. Runtime dependency warnings/errors emit severity events without echoed request content.
- Packages are `asfound` and `asfound-remote`; product names in runtime code come from `brand.ts`. Existing direct dependencies are pinned to their already installed versions; no dependency upgrades or additions.
- Tests: **169 before, 191 after**, all passing. New regressions were observed failing before fixes. `npm run simulate` passes; original step headline counts remain **52 still conform / 3 now fail / 2 indeterminate**.
- Forge has no UI tests/build or shared-engine parity suite in M1; those are introduced by later checkpoints. Local manifest validation and client-side lint report zero errors and warnings. These local checks do not prove cloud validation.
- **Historical cloud lint failure:** `forge lint -e development` exited 1: `Error: Permission denied. (requestId: b3600f5607664fb1972f33af711192b5)`. **forge lint deferred** by the owner's 2 December instruction: the CLI is logged in as a non-contributor. Local checks replace this gate for this run. No retry, login, credential inspection or settings change was made.
- Review focus: ambiguity across clauses and request times; chronological rather than purely structural cycle detection; emitted file/stdout/stderr privacy.
- Independent review: no outstanding code findings after regression fixes; 89 focused parser/checkpoint tests also passed in the review context.

### Review fixes

Second review, 7 findings, all fixed. Each new test was observed failing before its fix.
1. **Clause split** (`request.ts`). A date or load written before the next clause's instrument id now goes with that clause. The cut falls after the last `;`, `\n` or sentence `.` before the id. With no separator, it falls at the first date or load that does not directly follow the previous clause's numbers. So "± 0.10 mg at 100 g and REF-100G …" keeps the load with the first clause.
   - Tests: three wordings added to the two-clause table (`; on 2026-10-07 REF-100G`, newline + `On 2026-10-07 REF-100G`, `and on 2026-10-07 REF-100G`). Every row now also checks that BAL-01 does not get REF-100G's date. One trailing-load test.
2. **Cycles**. The engine's two circular-traceability throws are now `CalibrationError`. `validateCalibrations` walks the same edges the engine expands: the start of each parent interval holding the calibration time, and every as-found knot in it, including a failed recalibration that ends the interval. The B/W/B lab is rejected up front. The day-5 pass variant was accepted in checkpoint 1; checkpoint 2 also uses pass observations and now rejects its recursive evidence chain.
   - The agent ends the task FAILED through `publishStatus` when a record error comes from `validateCalibrations`, either `ask()`, `recordFailure` or `knownStates`. This clears `sessions`/`activeByContext`.
   - Tests: validator/engine agreement, plus three rpc tests: the lab turns circular before the question, while it is open, and after "yes". Each ends FAILED, and a retry in the same context gets a new task.
3. **Use before the first recorded calibration** is accepted again, so the earlier bullet's rule is withdrawn. The test that asserted that rule now asserts that this history validates and that the look-back reports "no earlier calibration on record". Unknown endpoints, impossible dates, self-links and cycles are still rejected.
4. **Same id, different values**. A new `ambiguous-values` parse result and a `select-clause` phase. The agent lists the candidate clauses verbatim and takes a number or "no". Identical values proceed without asking. Tests: parser and rpc.
5. **"no" at the instrument question** completes the task with the confirm phase's "Look-back not run" text. An id match is checked first, so ids such as `NO-1` still select. The question now mentions "no". Test added.
6. **Diagnostics test**. The console methods are restored by `t.mock`, the diagnostics are installed, and then `process.stderr.write` is spied on. Checked by mutation: without `logRuntimeDiagnostics` the assertion fails, listing the SDK and parser output.
7. **Express error handler** (`server.ts`). It returns `{"error":"internal error"}` with status 500, or `{"error":"bad request"}` for a 4xx such as body-parser's 400, with no message or stack. It logs only `http.error` with the error class and status. Test added.

Tests: **191 before, 205 after**, all passing. `npm run simulate` passes, and the headline is still **52 still conform / 3 now fail / 2 indeterminate**.

## Checkpoint 2

- Design-note commit: **`debaabb`**, `docs/m2-metrology.md`. Implementation commit: **`2284854`**, subject **`Checkpoint 2: correct metrology and sample lab; forge lint deferred`**.
- Files changed: `remote/src/{engine,sample-lab,report,store}.ts`; `remote/test/{engine,store,checkpoint1,rpc,sse}.test.ts`, `remote/test/helpers.ts`, `remote/scripts/simulate-jira.ts`; this report and the design note. Existing mass conversion in `units.ts` is retained and covered by the unit/link tests.
- Every pass/fail as-found is a pre-adjustment knot. Explicit as-left residuals apply after adjustment. A missing as-left remains a stated persistence assumption, not a proven residual bound. `adjusted` defaults to true for legacy links and is shown; verify-only links retain the child's error plus parent uncertainty, without copying signed parent bias.
- Every measurement carries its release rule: simple or guarded with a fixed absolute band. The same rule judges the original and corrected values; U′ is separate coverage evidence. Historical SQLite rows retain M1's simple-acceptance assumption, explicitly disclosed as unverified agreement. A non-passing original rule is labelled "not accepted at release".
- Separate interim-check records anchor observed error ±U, never zero. Adjacent check/calibration knots bound/interpolate the state; checks narrow all models without closing calibration windows. Reports include dated control-chart values, limits and U/k. Standard uncertainties are combined before expansion: `u=U/k`, `U′=k·u_c`; independent components are an explicit assumption.
- SQLite round-trips the new fields and checks, with an atomic additive migration preserving old records and expanded-U values. Failure observations remain unadjusted. Same-time added failures settle without report churn. No Forge/Jira record implementation was started.
- The fictional sample is REF-100G → balances → DOSE-01. The failed reference is **+80 mg ±0.10 mg, k=2**, a gross contamination/wrong-weight scenario, not ordinary drift. Balances resolve 0.1 mg; doses are **50 g ±50 mg**, U=15 mg and fixed band 15 mg. Physical capability sources and fictional process assumptions are in source comments/design note. Customers are explicitly Fictional Customer A/B. The third-level row DOSE01-03 changes from accepted at 50,030 mg to corrected 50,070.024 mg, beyond the outer guarded limit 50,065 mg, under step.
- Tests: **205 before, 223 after**, all passing, none skipped/deleted. Five initial defect regressions were observed failing before the engine fixes; persistence and comparison-load regressions also ran red before green. TypeScript build/no-emit check and local simulation pass. YAML parse, installed manifest schema validation and client-side Forge lint pass with **0 errors / 0 warnings / 0 approvals**. **forge lint deferred**. There is no Forge UI/build or shared-engine parity suite yet; those belong to checkpoints 3/5.
- Independent review: **PASS**, including all 60 engine tests; no unresolved blocking findings. Main loop independently ran the full suite. Review focus: pre/post-adjustment knots, fixed-band rules, exact check times, load/unit conversion, and persisted replay hashes.
- Not claimed: cloud lint, live Jira behavior, hardware readings or metrology accreditation. ISO 9001 (2026 edition) has no unverified clause citation; ISO/IEC 17025:2017 is cited by edition; the FDA QMSR incorporates ISO 13485:2016 by reference. Verified primary links are in the design note. Independence, onset and missing-as-left assumptions still require a qualified person's disposition.

### Review fixes

- Commit: the commit containing this note, subject **`Checkpoint 2: review fixes`**, with **forge lint deferred** in its body. Resolve its hash with `git log -1 --format=%H --grep='^Checkpoint 2: review fixes$'`. Files: `remote/src/engine.ts`, `remote/test/engine.test.ts`, and this report.
- Both findings in `../codex-runs/cp2-review.md` are confirmed and fixed; none rejected. Three new regression tests were observed failing before the fixes: **60/63 engine tests passed**, with the calculation reproducing `expected -1, got 0` and both evidence tests failing on missing comparison loads.
- **P1, mixed link models:** project the child's observed error and the parent's contribution through the same earlier-state model at the same comparison load. The reproduced +0.5 mg observation against a reference with reporting error −1 mg gives −0.5 mg at 50 g, hence −1 mg at 100 g under the earlier span model. Corrected 100,001 mg exceeds the simple upper limit 100,000.5 mg and now fails. The regression covers both directions of link change, pass/fail comparisons, parent g/mg units, and nonzero parent uncertainty. The new calibration's own post-adjustment model still applies after it.
- **P2, numerical evidence:** each calibration link records its effective comparison load, parent unit, and whether it is explicit or defaulted from the parent's nominal, child's converted nominal, or parent's calibration load. A shared resolver supplies the calculation and evidence. Where no comparison load is recorded and no load-dependent component requires one, the evidence says so. Tests check the actual rendered evidence, the 50,000 versus 100,000 mg correction ratio, and all three default sources.
- The independent review caught an introduced depth regression before commit: a relative R → B → C → D chain with omitted comparison points threw `calibration d needs a point, or C a nominal, to carry its error over a offset link`. A fourth regression ran red (**226 pass / 1 fail**) before correction. Relative states retain their model even when no explicit load is required; inherited default loads now resolve through the parent calibration chain. Tests cover a standard with a nominal and an indicating root with only a failure load, plus the new model after adjustment in the mixed-link cases.
- The review also caught the failure-load explanation still attributing every implicit load to the reference's nominal. A fifth regression ran red (**227 pass / 1 fail**); that explanation now uses the same resolved source, with tests for the child's nominal and the parent's inherited calibration load.
- Verification: **223 before, 228 after**, all passing with no skips or deletions; `tsc --noEmit`, `npm run simulate`, formatting and `git diff --check` pass. Local YAML parse and installed manifest validation pass. The 15 applicable client-side linters report **0 errors / 0 warnings / 0 approvals** with network calls blocked and **0 attempts**. The source-permission linter's network/cache bootstrap is excluded because `forge/` has no source files; cloud runtime-deprecation flags are unverified. **forge lint deferred**; no login, credentials access or settings changes.
- Independent re-review: **PASS**, no remaining blocking findings; **65/65 engine tests**, TypeScript no-emit, and 16 additional arithmetic probes across parent/child models, new link types and g/mg units passed. The main loop separately ran the full 228-test suite.
- Regenerated canonical sample counts are unchanged: overall step **42/4/11**, linear **42/0/15**, bounded **42/0/15** (still conform/now fail/indeterminate). Model-only counts remain step **42/4/11**, linear **57/0/0**, bounded **42/0/15**. No sample worked-row verdict changed; report hashes change because the evidence now records the link scales, while identical inputs still hash identically.
- Reviewer focus: use of the earlier state's model before a link-type change, uncertainty scaling across units, and agreement between the numerical evidence and the comparison point actually used. No new scopes, dependencies or live checks; later checkpoints remain unstarted.

### New headline numbers

Generated from `sampleLab()` with `SAMPLE_FAILURE` (57 in-scope measurements):

| Policy | Still conform | Now fail | Indeterminate | Not made worse | Not accepted at release |
|---|---:|---:|---:|---:|---:|
| step | 42 | 4 | 11 | 0 | 0 |
| linear | 42 | 0 | 15 | 0 | 0 |
| bounded | 42 | 0 | 15 | 0 | 0 |

These are **overall** labels: "still conforms" requires bounded conformity. Model-only counts are step **42/4/11**, linear **57/0/0**, bounded **42/0/15** (conforms/fails/indeterminate). Thus 15 cannot be shown to conform across the bounded onset range; four fail under step. Do not mix model-only and overall counts.

### Changed M1 verdicts and test expectations

Re-ran the exact `3b28547` sample at its original +0.80 ±0.10 mg, importing its original release assumption as simple acceptance. It now gives **53 still conform / 4 now fail / 0 indeterminate**, rather than 52/3/2:

- BAL01-A-24: indeterminate → now fails. The full span correction gives 100,002.0000096 mg, just beyond the 100,002 mg limit; simple acceptance adds no guard. This sub-readability boundary is precisely why the old sample was replaced.
- BAL01-B-03: indeterminate → still conforms. Its corrected value 100,000.9000008 mg is within the simple limits; U cannot silently become an unagreed guard band. BAL01-A-22/A-23 and B-02 remain now fails; B-01 remains still conforms.
- New sample B-01/B-02/B-03 keep their teaching labels (still conforms / now fails / indeterminate) with new specifications and arithmetic. DOSE01-03 adds a meaningful depth failure. Tests now assert those arithmetic results.
- Previously accepted circular pass chains now fail validation because the pass as-found is real evidence. Two guarded conditional-release tests now say "not accepted at release". Zero-error observations still carry U, but U no longer changes a fixed rule. Sign/linear tests isolate inherited state from a later independent passing observation; ILAC boundary tests explicitly store their 0.5 guard band. The realistic repeated-failure fixture changes 56/1/0 to 57/0/0. No assertion was removed to hide a failure.

## Remaining checkpoints

3–8 have not started: Jira notebook/shared Forge engine; remote Jira reads/durable state; panel/lab editor; containment/release gate; health/setup/privacy/notices; bench bridge/investigation. Checkpoint 9 remains optional. Checkpoints 1 and 2 are intact; this run stops at checkpoint 2.

## Scope changes

None. The manifest, app id, connector key and endpoint key are unchanged.

## Dependencies

No new packages. Existing runtime pins verified in the lockfile: `@a2a-js/sdk` 1.3.0 (Apache-2.0), `express` 5.3.0 (MIT), `jose` 6.2.17 (MIT). Existing development dependencies are also pinned exactly.

## Live checks

No live Jira behaviour is claimed. The manual site checklist belongs to checkpoint 3 and was not created early. The orchestrator must run it after its later implementation/deploy. Cloud Forge lint remains deferred until a contributor account can run it; this run never logs in or changes Forge settings. README, roadmap, research, video and submission texts remain untouched for the orchestrator's number sync. No push, deployment, SSH or Marketplace action occurred.
