# Checkpoint 1 review findings (2 Dec 2026)

Verdict: fix before committing checkpoint 1. A reviewer found these by reading the code. Another agent started fixing them and was stopped part-way, so the working tree may hold partial fixes, mostly in `engine.ts` (CalibrationError at the cycle sites). Check each item against the code as it is now, then finish it.

**Rules for every fix:** write a failing test first; never delete or skip a test; `npm test` and `npm run simulate` must stay green; the headline must stay 52/3/2.

1. **[live bug] `request.ts` ~45-56, clause split.**
   - **Problem.** The cut lands on the second clause's instrument id, so an "on YYYY-MM-DD" date or "at N g" load written before that id stays with the previous clause.
   - **Example.** `BAL-01 failed calibration, as-found +0.20 mg ± 0.10 mg; on 2026-10-07 REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg`: BAL-01 gets REF-100G's date, and REF-100G gets none. With a newline before "On 2026-10-07", both lose it.
   - **Fix.** Cut at the last `[.;\n]` separator before the subject id, so leading qualifiers stay with their clause. Add both wordings to the table in `test/checkpoint1.test.ts`.

2. **[latent] The validator and the engine disagree on cycles.**
   - **Example lab.** B against R on day 2 (pass); W against B on day 3 (pass); B against W on day 5 (fail).
   - **Problem.** The engine throws a plain `Error` (~272, ~369). `validateCalibrations` accepts the lab. `agent.ts` catches only `CalibrationError` (~485), so the error escapes `session.ask()` (~565) and `recordFailure` (~620). The task is left dead in `sessions` / `activeByContext`, which blocks the context.
   - **Fix.**
     - Throw `CalibrationError` at the engine sites.
     - Catch around `ask` and `recordFailure` and end the task FAILED through `publishStatus`, cleaning up the maps.
     - Make the validator follow the same edges the engine follows, so this lab is rejected up front.
   - **Test.** End-to-end through rpc: a clear failure, then a corrected retry in the same context works.

3. **[latent] `engine.ts` ~642-646 rejects use of a standard before its first recorded calibration.**
   - **Problem.** That is only missing paperwork, and it can lock a site, because `recordFailure` stores the failure as a calibration row (`store.ts` ~363).
   - **Fix.** Drop the rule. Keep the checks for unknown endpoints, impossible dates, self-links and same-time cycles.
   - **Test.** Add one.

4. **`request.ts` ~89-96: a selection picks the first clause when the chosen id appears in several clauses with different values.**
   - **Example.** `REF-100G and BAL-01 failed calibration, as-found +0.8 mg ± 0.1 mg. BAL-01 failed calibration, as-found +0.3 mg ± 0.05 mg`, then the user picks BAL-01.
   - **Fix.** Ask again, listing the candidate clauses verbatim. Never guess.
   - **Test.** Add one.

5. **`agent.ts` ~276-284: "no" at the instrument question just repeats the question.**
   - **Fix.** Accept no and complete the task the way the confirm phase does.
   - **Test.** Add one.

6. **`test/log.test.ts` ~190-192 and ~237-242: two assertions can never fail.**
   - **Problem.** `logRuntimeDiagnostics` replaces the console mocks after they are installed.
   - **Fix.** Install the diagnostics first, then spy on `process.stderr.write`, or remove only those two assertions.

7. **[pre-existing] `server.ts` ~195 re-throws non-FIT errors to Express,** which returns stack traces in the response outside production.
   - **Fix.** Add an Express error handler that returns a generic 500 JSON body. Log only an error class or code.
   - **Test.** Add one.

**Out of scope here:** `lookbacks.confirmed_by` storing account ids. Fix that in checkpoint 4.
