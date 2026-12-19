# w8-lab-self-heal Design Note

## Problem
- The Configure page waits out cold Forge SQL preparation with a bounded countdown (`forge/static/admin.ts` `load()`). The Lab page and the Look-back issue panel in `forge/ui/src/App.tsx` only auto-retry `PANEL_BUSY_RETRY_MESSAGE`, so a first open during storage preparation stops on the pending message and makes a judge press Retry by hand. Install Test 1 recorded "Preparing lab storage for first use: 19 of 26 steps are ready. Retry continues setup." on the Lab tab, with several manual Retries over about two minutes.
- `bridge.ts` drops `pending: "storage"` and `retryAfterSeconds` from resolver failures because its `Reply` type has no such fields. App code cannot tell a storage-pending failure from any other error.
- The fresh-install progress total in `forge/src/database.ts` is `MIGRATIONS.length` (26). Four of those entries (015, 019, 020, 021) are folded into their parent CREATE TABLEs through `impliedApplied`, so a fresh install runs 22 DDL steps, not 26.
- Before this lane, `createLabResolver` did not expose `prepareStorage`. Re-issuing `labSnapshot` or `panelSnapshot` alone cannot advance the schema because `db` is created with `deferSchema: true` and only probes the prepared ledger. The spec allows one additive `index.ts` change when the builder finds this; trigger-lease is merged into `codex/m2-m3` first and this lane adds only one handler entry and one dependency member after that merge.

## Changes
1. **Fresh-install total (`forge/src/database.ts`).** `storagePending` now defaults and computes its total from the migrations that run as their own step (all MIGRATIONS entries whose name is not listed in an `impliedApplied` array): 22 for `MIGRATIONS`, 21 for `CORE_MIGRATIONS`. Progress is clamped at 0 so a cold probe that has not applied anything reads "0 of 22 steps are ready". `initializeSchema` passes the same runnable total for the migration list it runs. No message text changes.
2. **Bridge error type (`forge/ui/src/client.ts`, `forge/ui/src/bridge.ts`).** `StoragePendingError` carries optional `retryAfterSeconds`. The bridge throws it when a resolver reply has `pending: "storage"` and throws a plain `Error` otherwise.
3. **Lab and panel storage self-heal (`forge/ui/src/App.tsx`).** When the first read (or a post-write refresh read) fails with `StoragePendingError`, `load()` starts the same bounded loop as `admin.ts`:
   - With `retryAfterSeconds` above 0, the live status region shows `<pending message> Retrying in N s…` once per second down to 1, then calls `prepareStorage` and re-issues its own read.
   - Without `retryAfterSeconds`, it shows the pending message, waits 3 seconds, calls `prepareStorage` and re-issues its own read.
   - Progress is compared after removing the " Forge SQL DDL cooldown active (N s)." suffix. A change resets the unchanged counter.
   - It stops when three consecutive non-cooldown replies make no progress, or when total cooldown waits exceed 10 (same caps as `admin.ts`). On stop it clears the countdown and shows the pending message in the existing alert with one Retry button. Manual Retry starts a fresh attempt.
   - Timers stay in `retryTimer` so unmount and a manual Refresh or Retry cancel the loop. The existing panel lease auto-retry and the existing Lab lease behaviour are unchanged.
4. **Pre-setup Lab.** The shared `SETUP_REQUIRED` text returned by `labSnapshot` before settings exist is shown in the Lab alert. A UI test pins it and asserts the generic unavailable text is not shown.
5. **Lab resolver handler (`forge/src/index.ts`).** `LabDependencies` gains optional `prepareStorage`, and `createLabResolver` registers a `prepareStorage` handler when it is present. The handler applies the same actor validation as the other lab handlers and returns `failureReply` on failure so `pending` and `retryAfterSeconds` reach the UI. `labHandler` passes `() => storagePreparation.ensureSchema()`, the same preparation the Configure resolver uses.

## Acceptance Tests
- `forge/test/database.test.ts`: cold-step progress expectations move from 26 to the 22 runnable steps (7, 14, 21 of 22 on a fresh install), and the fresh-install total is asserted equal to the number of executed DDL migrations (22).
- `forge/test/lab-resolver.test.ts`: the lab resolver `prepareStorage` handler returns `ok: true` when preparation succeeds and a `pending: "storage"` reply with `retryAfterSeconds` when it is still pending; an invalid actor is refused.
- `forge/ui/test/bridge.test.ts`: a `pending: "storage"` bridge reply rejects with `StoragePendingError` preserving `retryAfterSeconds`.
- `forge/ui/test/components.test.tsx`: Lab mode and panel mode each consume a sequence of storage-pending replies (one with `retryAfterSeconds`, one without) and reach the loaded view with zero clicks, showing the countdown in the existing status live region. A stalled sequence stops after progress is unchanged three times with one Retry button and no further automatic calls. A cooldown sequence stops after the shared cooldown cap. Pre-setup Lab shows `SETUP_REQUIRED`.

## Risks
- The retry loop talks only to the existing Forge SQL preparation path with the same cooldown and stall caps as the Configure page, so it cannot spin against the DDL limit.
- `App.tsx` is shared with walkthrough-step and trigger-lease; trigger-lease is merged from `codex/m2-m3` before the gates and any conflict is resolved on the merged head.
- The UI bundle budget allows at most 700 B gzip of the existing headroom; the loop reuses existing state and timer refs to stay small.
