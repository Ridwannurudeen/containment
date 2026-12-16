# w3-sql-coldstart Design Note

## Verified Baseline Problem
- `MIGRATIONS` in `forge/src/database.ts` contains **26** entries: 22 `CREATE TABLE` + 4 `ALTER TABLE` (`015`, `019`, `020`, `021`), vs `MIGRATION_DDL_BUDGET = 22` (`forgeSqlAdapter` reserves 1 `DDL_ATTEMPT` row per statement; `__migrations` is 1 extra DDL -> 27/25).
- A fresh install hits `spent = 22` at step 3 (`22/26`), stalls for `71 s` (`DDL_WINDOW_SECONDS + SCHEMA_STEP_MS/1000 + 1`), and `forge/static/admin.ts:279` aborts at `unchanged === 3` (~15-18 s) showing `#problem`.

## Changes
1. **Fold 4 historical `ALTER TABLE`s (`forge/src/database.ts`):**
   - Fold `015` (`posting_state`) into `asfound_005_runs` and `019/020/021` (`sample_id`, `sample_creating`, `sample_operation`) into `asfound_001_settings` with `impliedApplied`.
   - `forgeSqlAdapter.migrate()` probes the target table with `SELECT 1 FROM <table> LIMIT 0` (zero DDL budget) before `executeDDL`; `impliedApplied` is recorded only when the probe raises `missingTable` (newly created table), so existing/interrupted old-shape tables always run `015/019/020/021`. Fresh install runs 22 `CREATE TABLE`s (+1 `__migrations` = 23 <= 25) in 3 steps (~10 s).
2. **Per-call cooldown `StoragePendingError` (`database.ts`, `index.ts`, `static/admin.ts`):**
   - When `available <= 0` in `forgeSqlAdapter.migrate()`, compute `retryAfterSeconds` (`targetTs + 71 - serverTime`) and report it via per-call `onRetryAfter` callback (no shared adapter state).
   - Smallest additive forward in `forge/src/index.ts` `failureReply`; `admin.ts` enforces a strict cap of 10 total cooldown waits and `unchanged === 3` step-progress stalls across both consecutive and alternating replies.
3. **Chunked SQL writes & bounded reads (`database.ts`, `service.ts`):**
   - Chunk `putMeasurements` and `putResults` at `100` rows; cap `listRuns` with `LIMIT 200` while always preserving `currentHash` (via `getRun` + 1-token additive pass from `service.ts:2398`).
4. **Erasure coverage (`database.ts`, `privacy.ts`):**
   - Extend `privacyIssueIds()` with notice draft/withdrawal IDs and `asfound_imported_cases` review IDs; `listCaseReviews()` paginates by `CASE_PAGE_SIZE = 50` and runs once per privacy job.
   - `privacy.ts` verifies `project` + `"asfound-case-review"` + UUID `/^asfound-case-review-[0-9a-f-]{36}$/` claim label for case-review issues, skips unowned issues during comment erasure, and computes erasure completion over owned issues only.
