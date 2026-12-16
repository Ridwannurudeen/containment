# w3-sql-coldstart Design Note

## Verified Baseline Problem
- `MIGRATIONS` in `forge/src/database.ts` contains **26** entries: 22 `CREATE TABLE` + 4 `ALTER TABLE` (`015`, `019`, `020`, `021`), vs `MIGRATION_DDL_BUDGET = 22` (`forgeSqlAdapter` reserves 1 `DDL_ATTEMPT` row per statement; `__migrations` is 1 extra DDL -> 27/25).
- A fresh install hits `spent = 22` at step 3 (`22/26`), stalls for `71 s` (`DDL_WINDOW_SECONDS + SCHEMA_STEP_MS/1000 + 1`), and `forge/static/admin.ts:279` aborts at `unchanged === 3` (~15-18 s) showing `#problem`.

## Changes
1. **Fold 4 historical `ALTER TABLE`s (`forge/src/database.ts`):**
   - Fold `015` (`posting_state`) into `asfound_005_runs` with `impliedApplied: ["asfound_015_run_posting_state"]`.
   - Fold `019/020/021` (`sample_id`, `sample_creating`, `sample_operation`) into `asfound_001_settings` with `impliedApplied`.
   - `forgeSqlAdapter.migrate()` records `impliedApplied` only when the parent `CREATE TABLE` runs, skipping implied entries later in the same run; upgrades from existing `001`/`005` schemas still execute `015/019/020/021`. Fresh install runs 22 `CREATE TABLE`s (+1 `__migrations` = 23 <= 25) in 3 steps (~10 s).
2. **Cooldown-aware `StoragePendingError` (`database.ts`, `index.ts`, `static/admin.ts`):**
   - When `available <= 0` in `forgeSqlAdapter.migrate()`, compute `retryAfterSeconds` from `__migrations` `DDL_ATTEMPT` expiry (`targetTs + 71 - serverTime`) and attach to `StoragePendingError`.
   - Smallest additive 1-line forward in `forge/src/index.ts` `failureReply`; `admin.ts` counts down `retryAfterSeconds` without tripping `unchanged === 3` while keeping `unchanged === 3` for non-cooldown stalls.
3. **Chunked SQL writes & bounded reads (`database.ts`):**
   - Chunk `putMeasurements` and `putResults` at `100` rows; cap `listRuns` with `LIMIT 200`.
4. **Erasure coverage (`database.ts`, `privacy.ts`):**
   - Extend `privacyIssueIds()` with `notice.issueId`, `notice.supersedes.issueId`, `withdrawals[].issueId` from `asfound_containment` and `reviews[].issueId` from `asfound_imported_cases` (when `022` applied).
   - In `privacy.ts`, verify `project` + `asfound-case-review-*` claim label for case-review issues (skipping `reconcilePrivateProperties`) and exclude unowned issues from comment mention erasure, preserving `SAMPLE_LABEL` guards.
