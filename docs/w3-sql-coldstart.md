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
   - Chunk `putMeasurements` and `putResults` at `100` rows; cap `listRuns` with `LIMIT 200` while always preserving `currentHash` (via `getRun` + 1-token additive pass at `service.ts:2458`).
4. **Erasure coverage (`database.ts`, `privacy.ts`):**
   - Extend `privacyIssueIds()` with notice draft/withdrawal IDs and `asfound_imported_cases` review IDs; `listCaseReviews()` paginates by `CASE_PAGE_SIZE = 50` and runs once per privacy job.
   - `privacy.ts` verifies `project` + `"asfound-case-review"` + UUID `/^asfound-case-review-[0-9a-f-]{36}$/` claim label for case-review issues before any property/record cleanup; an issue that fails the check is never cleaned up, but the erase loop still scrubs the erased account from the app's own comments on it (`privacyCommentPage` only rewrites app-authored comments, as at base `363231c`). Erasure completes when every issue is scrubbed; an unowned issue counts as resolved only after a successful browse-permission control read and a 403/404 on its comment page, so such an issue does not block completion, while a failed control read or a 429/5xx keeps the account pending, while a 429/5xx on it keeps the account pending.

## Merge Note
- `forge/src/service.ts:2457-2458` is outside this lane's file list: one additive argument, `this.db.listRuns(site, issueId, currentHash)`. At merge with gate-scale (Wave 2B, `service.ts` edits near 593/1490/3039/3046) and lot-actions (Wave 3), confirm neither lane changes this `listRuns` call in the stored-evidence branch.

## Follow-up: w3-privacy-excuse
- A 403/404 inside `privacyCommentPage` on an unowned issue no longer excuses it by itself. The erase loop first requires a control read to succeed: `requirePermission(projectId, "BROWSE_PROJECTS")` on the project the issue was verified in, which reads `/mypermissions`, not an issue endpoint. It then re-reads the first comment page (`privacyCommentPage(issueId, 0)`, a plain GET with no rewrites) and excuses the issue only if that read also returns 403/404. A failed comment save (PUT 403/404) on a readable issue keeps the account pending. A failed control read (for example a blanket 403 or lost browse permission) keeps it pending too. A 429 on either read stops the run like any other 429.
- If the cleanup's first read (`cleanupJira.issue`) returns 403/404, the issue is marked unowned. No property or record cleanup runs on that path, so the ownership guards are unchanged. Its erase-phase comment page then counts as resolved only after the same control read and confirming 403/404, and a 5xx keeps the account pending.
- Still not excused: an issue the cleanup phase never reads in this run. That covers an issue past the 7 s cleanup budget (reached on a later run, oldest attempt first), one with no project ID, one whose cleanup already completed, and one whose `propertiesDone` checkpoint is set. A 403/404 on those keeps the account pending.
