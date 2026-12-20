# w10-second-run design note

Lane: `w10-second-run` (worktree `app-w3-second-run`, branch `w3-second-run`, base `a6dde56`).
Goal: chain the two second-run paths through real code and fix only what the chains prove: Reset sample lab then guided setup again (R1), and reinstall on a site that already ran setup or the full walkthrough (R2, R3, R4). Fold in CH-1 (`{ timeout: 120_000 }` on the judging-clock test in `forge/test/setup-chain.test.ts`).

## Fix direction (committed before production code)

Option 2, stop early in Create. Option 1 does not hold: adoption plus the existing Reset does not bring R2 or R3 to four steps Done.

Chain evidence collected over the existing setup-chain world, with the search double returning the requested issue properties as Jira does:

- **R1 after a full hero run (guided setup, notice drafted on GP-26Q2, original GP-26Q4 hold approved, corrected export imported, draft withdrawn, repair hold, approve, GP-26Q4 released to Done, 14 July onset approved).**
  - The Jira fake holds 23 items with `asfound-sample-v1`: 18 sample record items, 4 event items and 1 withdrawn notice draft (OPS-60023) carrying `asfound-notice` and `asfound-notice-withdrawal`.
  - Reset sample lab to done deletes the 18 mapped records and the 4 event items through `removeEvents`. It leaves OPS-60023 (labels `asfound-sample-v1`, `asfound-notice-<hash>`, `asfound-draft-notice`, `asfound-notice-withdrawn`; properties `asfound-notice`, `asfound-notice-withdrawal`). **Finding:** Reset leaves the notice draft behind. Its fix is part of this lane and gets mutation 2.
  - The workflow still has exactly 1 enabled Containment validator with this installation's extension key.
- **R2 reinstall after the full hero run (GP-26Q4 in Done).** Fresh SQL world, same Jira fake.
  - Ordinary non-sample Done transition cold, before any `prepareStorage`: HTTP 400 with `The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.` (the validator catches `StoragePendingError` from the containment status lookup). The ordinary item stays in To Do. **Finding for the orchestrator**, listed below.
  - Ordinary non-sample Done transition after `prepareStorage`: HTTP 204, item moves to Done.
  - One scheduled reconcile tick (the same sequence as `index.ts` reconcile: ensure schema, `containment.reconcileReleases`, `service.reconcile`, ensure cases schema): 0 Jira calls and 0 Jira writes.
  - One panel open on the earlier failed calibration before settings exist: `{ ok: false, error: "Containment is not set up yet. A Jira admin can finish setup in Apps > Manage apps > Containment > Configure." }`. No other wording.
  - Configure and Run guided setup today: rail `Done, Stopped, Not started, Not started`; the error is `The authoritative sample event ledger is missing. Editable Jira metadata cannot establish event ownership.` Create adopted all 18 earlier record items (18 SQL mappings, 0 Jira writes) and then failed while seeding events because the earlier installation's `asfound-event-setup` ledger is on the Jira item while the reinstalled SQL event store is empty. It never reaches step 4, and if the event ledger were bypassed the adopted GP-26Q4 is already in Done, so step 4 would stop with the `workflow.ts` already-in-release-status message.
- **R3 reinstall after setup only (no release).** The Jira fake holds 22 sample items (18 records and 4 events). Configure and Run guided setup today ends the same way: rail `Done, Stopped, Not started, Not started`, the same missing-ledger error, 0 Jira writes, 18 adopted mappings.

So Create refuses before any Jira write when the configured space holds sample items that SQL does not map and that carry earlier-run state. A refusal is the same for both validator states (present or removed on reinstall) because it never touches the workflow or the gate.

## Create early stop

- Check location: `LabService.createSample` in `forge/src/service.ts`, after the requested sample is resolved and before any Jira write (before the choice write, claim, create, link or event seeding). Skipped for the optional-setup path.
- Discovery: new `Jira.findSampleItems(projectId)` in `forge/src/jira.ts` searches `/rest/api/3/search/jql` for `project = <id> AND labels = "asfound-sample-v1"`, paginating on `nextPageToken`, returning id, key, fields, properties.
- The check runs when the notebook has no mapped records for the site (`existing.length === 0`), which is the state after a reinstall and after Reset. Every sample-labeled item returned is then unknown to SQL. A current installation's later Create calls (existing records present, event seeding retries) are not re-scanned.
- An unknown item carries earlier-run state when any of these holds:
  1. its property key list from `/rest/api/3/issue/{id}/properties` contains any app key other than `asfound`;
  2. its labels include `asfound-held` (hold marker);
  3. its `asfound` record is a lot and its current Jira status is a configured release status (`isReleaseStatus` by id or name).
- The count is every unknown sample item in the space, not only the items that carry state; the example key is the first stateful one in search order.
- Exact refusal message (raised as an `Error`, returned by `failureReply`):
  `This space holds Containment sample work items from an earlier installation (<count>, for example <KEY>). Delete them or choose an empty software space, then run guided setup again.`
  In R2 with a fresh SQL world the count is 23 and the example is OPS-60001. In R3 it is 22 and OPS-60001.
- No workflow, gate, settings or refusal text changes. The gate path in `containment.ts` stays untouched.

## Reset notice draft removal

- Check location: `LabService.resetSample` in `forge/src/service.ts` while removing a mapped lot record with an issue id. It reads that lot's containment state, collects notice draft issue ids from `state.notice`, `state.notice.supersedes` and `state.withdrawals`, and calls new `Jira.removeNotice(issueId, expected)` in `forge/src/jira.ts` beside `removeSample`.
- Ownership proof: the fetched item must carry `asfound-sample-v1`, must carry the stored draft label (`asfound-notice-<hash>`), and its `asfound-notice` property must deep-equal the stored draft property identity `{ version: 1, draft: true, lotId, lotIssueId, calibrationIssueId, hash, revision }` rebuilt from the SQL containment state. Mismatch throws `Reset stopped: the draft work item no longer identifies this sample notice.` A 404 returns false (already removed, safe on retry).
- Reset only loops over SQL-mapped records, so on a reinstalled site with zero mappings (R4) Reset makes no Jira write to any item, owned or not. Reset does not touch the workflow, so the one enabled Containment validator remains.
- Existing test updated for the fixed behaviour: `forge/test/service.test.ts` (`a fresh solo judge reverses Customer B's notice and Q4's release decision, then previews July and resets`) previously asserted `[...fake.issues.keys()]` was `[noticeIssueId]` after Reset, pinning the leftover draft. It now asserts `[]` with the message "Reset removes the owned withdrawn notice draft". No other assertion changed.

## Findings and decisions for the orchestrator

1. **Ordinary Done transition on a reinstalled site with the validator still present, storage cold.** Same workflow, non-sample item. Cold: refused with the generic release gate verification message; after `prepareStorage`: allowed (204, Done). This is fail-closed while Forge SQL is unready, not a sample-state bug. The lane rules make the gate path in `containment.ts` off limits, so this lane reports it instead of fixing it. Decision requested: either accept the cold refusal as intended fail-closed behaviour (it ends as soon as storage preparation completes), or give a gate-owning lane the change to read settings through the release intake view first and treat an unknown release status before settings exist as not a release. No change made here.
2. **Onset approval in the hero run.** One `approveOnset` call returns `{ pending: true }` because the fictional sample technician's hold is rebound to the pinned evidence. The saved onset is applied at once (panel shows 54 conforming, 4 failing, 7 indeterminate, 11 needing review) and GP-26Q4 stays Done until a second "Resume onset approval" call; the second call moves GP-26Q4 back to Held through `finishFixtureHold`. The chains treat the first approval as "the 14 July onset approved" so R2 starts with GP-26Q4 in Done as the lane spec states. No production change; noted for lane 3 wording if needed.

## Chains added (all in `forge/test/setup-chain.test.ts`)

- `createWorld(options, previous?)` shares the mutable Jira fake state (issues, properties, comments, workflow inventory, call log, counters, validator ref) so a reinstall is a new SQL world over the same Jira. The `(/search/jql)` double now returns the requested `properties` on each issue, matching Jira and required for adoption. `recorded` fixtures join the existing recorded loop unchanged.
- **R1**: full hero run through the real admin page and lab resolver, Reset sample lab through the admin page to done, assert zero sample-labeled items and zero `jira.ts:569` app property keys left, one enabled validator, then Run guided setup again and assert four steps Done, the exact `RELEASE_APPROVAL_REQUIRED` refusal, Self-test 71 of 71 and 49 / 8 / 8 with 16 needing review.
- **R2** and **R3**, each run twice (validator still present and validator removed from the workflow inventory): the R2 pre-setup probes above, then Configure and Run guided setup, ending at the single early-stop message with zero Jira writes before it. Never the `workflow.ts` already-in-release-status message and never `Duplicate sample records were found.`
- **R4**: reinstall, Configure saves settings (zero mapped records, so the page keeps Reset disabled), then Reset sample lab before any Create through the resolver with `legacyResetGeneration([])`. The resolver refuses with `The sample lab changed. Reload and confirm Reset for the current sample lab.` before any Jira call; zero Jira writes and all 23 earlier items are byte-identical. Then Run guided setup reaches the same early-stop message with zero writes.
- **CH-1**: `{ timeout: 120_000 }` on the judging-clock test.

## Planned mutations (each restored byte for byte with a SHA-256 check)

1. Revert the Create early-stop call (or its state test): R2 and R3 fail (rail stops at the missing-ledger message instead of the early-stop message).
2. Make Reset skip `removeNotice`: R1's leftover check fails (OPS-60023 remains) and the re-run guided setup is refused early by Create instead of reaching four steps Done.
3. Remove the `prepareStorage` loop from the R2 reinstall preparation: R2 fails because the prepared ordinary transition stays refused (400) and the earlier panel returns the storage-pending reply instead of the setup-required wording.

## Mutation evidence

Each mutated file was restored from a byte copy and its SHA-256 matched the pre-mutation hash.

1. Create early-stop disabled (`existing.length < 0` in `service.ts`): R2 both variants, R3 both variants and R4 fail; R1 still passes (1 pass, 5 fail in the second-run tests). Restored `service.ts` SHA-256 `6092c2c5f9991c5e16c1271c34cb7b5f96aecd1d9b3d468bcd263ba111b662aa`.
2. Reset notice removal skipped (`removeLotNotices` returns early in `service.ts`): R1 fails at `no work item keeps the sample label after Reset` with OPS-60023 still present (0 pass, 1 fail). Restored `service.ts` SHA-256 `6092c2c5f9991c5e16c1271c34cb7b5f96aecd1d9b3d468bcd263ba111b662aa`.
3. `prepareStorage` call removed from the R2 reinstall preparation loop in `setup-chain.test.ts`: both R2 variants fail. With the validator installed the prepared ordinary transition returns 400 instead of 204; with the validator removed the earlier calibration panel returns `Preparing lab storage for first use: 4 of 22 steps are ready.` instead of the setup-required wording. Restored `setup-chain.test.ts` SHA-256 `be86cadd0603be689b3012c1724139183d2858d154f011e0d5991bbc1f0da6f9`.

## Verification

- Locked gates: forge `npm run build`, `npm run check:manifest`, `npm run check:ui-budget`, `npm test` (2091 pass, 0 fail); bench-bridge `npm test` (20 pass, 0 fail); `node scripts/check-notice.mjs` (NOTICE verified).
- UI budget: initial gzip total 193725 bytes against a 195401 byte budget, 1676 bytes under. No UI or static change, so growth is 0 B gzip (cap 250 B).
- Focused run: `node --test --test-force-exit --test-name-pattern="second run:" dist/forge/test/setup-chain.test.js` gives 6 tests, 6 pass.
- Final commit details and gate log paths are in `codex-runs/w2/REPORT-second-run.md`.

## Budget and rules

- UI budget: production changes are backend only (`forge/src/service.ts`, `forge/src/jira.ts`). No `admin.ts`, UI or static change, so `check:ui-budget` growth is 0 B gzip against the 250 B cap.
- Not touched: manifest, scopes, `shared/engine.ts`, `README.md`, `scripts/verify-site.md`, `containment.ts`, `workflow.ts`, `index.ts`, Jira refusal text, validator.
- No raw engine text change is in scope for this lane; the fixed early-stop and Reset messages are app text.
