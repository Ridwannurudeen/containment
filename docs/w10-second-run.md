# w10-second-run design note

Lane: `w10-second-run` (worktree `app-w3-second-run`, branch `w3-second-run`, base `a6dde56`).
Goal: chain the two second-run paths through real code and fix only what the chains prove: Reset sample lab then guided setup again (R1), and reinstall on a site that already ran setup or the full walkthrough (R2, R3, R4). Fold in CH-1 (`{ timeout: 120_000 }` on the judging-clock test in `forge/test/setup-chain.test.ts`).

## Fix direction (committed before production code)

Option 2, stop early in Create. Option 1 does not hold: adoption plus the existing Reset does not bring R2 or R3 to four steps Done.

Chain evidence collected over the existing setup-chain world, with the search double returning the requested issue properties as Jira does:

- **R1 after a full hero run (guided setup, notice drafted on GP-26Q2, human edit to the draft description, original GP-26Q4 hold approved, corrected export imported, draft withdrawn, repair hold, approve, GP-26Q4 released to Done, 14 July onset approved through the production retry loop, GP-26Q4 back in Held).**
  - The Jira fake holds 23 items with `asfound-sample-v1`: 18 sample record items, 4 event items and 1 withdrawn notice draft (OPS-60023) carrying `asfound-notice` and `asfound-notice-withdrawal`.
  - Reset sample lab to done deletes the 18 mapped records and the 4 event items through `removeEvents`. It retains OPS-60023: the standalone notice draft is not a Containment record, event or hold, and Reset makes no Jira write to it. The permitted R1 exception is that standalone notice draft and its two properties (`asfound-notice`, `asfound-notice-withdrawal`) plus the withdrawn label and the human edit in its description.
  - The workflow still has exactly 1 enabled Containment validator with this installation's extension key.
- **R2 reinstall after the full hero run with the onset approval interrupted at Done.**
  - Ordinary non-sample Done transition cold, before any `prepareStorage`: this was HTTP 400 with `The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.` (the validator caught `StoragePendingError` from the containment status lookup), and the ordinary item stayed in To Do. Finding (a) is resolved by the gate lane (`cold-reinstall-gate`, SR-7, merged from `codex/m2-m3`): on a cold reinstall with the validator kept, an ordinary unheld Done transition is allowed with HTTP 204, empty body and the item in Done, and a held item or one carrying retained hold properties is still refused. R2 now asserts the exact cold response `{ status: 204, body: undefined, issueStatus: config.done.to }` for both validator variants (validator kept and removed) and always checks no issue or workflow mutation outside the deliberate ordinary probes. The gate lane's `forge/test/release-regression.test.ts` is what tests the held distinction: an ordinary item and a retained-property twin on the same cold Done transition, legacy `Released` refused cold with the existing verification message, and warm configured holds refused. Those regression tests cover Done and legacy `Released` only, not cold held behavior for configured release destinations, and both suites run offline against simulated Jira and SQLite adapters only.
  - Ordinary non-sample Done transition after `prepareStorage`: HTTP 204, item moves to Done.
  - One production `reconcile` handler call (the `createReconcile` factory in `index.ts`, wired the same way as the scheduled export): status code 204, 0 Jira calls and 0 Jira writes on the empty reinstalled storage.
  - One panel open on the earlier failed calibration before settings exist: `{ ok: false, error: "Containment is not set up yet. A Jira admin can finish setup in Apps > Manage apps > Containment > Configure." }`. No other wording.
  - Configure and Run guided setup today: rail `Done, Stopped, Not started, Not started`; the error is `The authoritative sample event ledger is missing. Editable Jira metadata cannot establish event ownership.` Create adopted all 18 earlier record items (18 SQL mappings, 0 Jira writes) and then failed while seeding events because the earlier installation's `asfound-event-setup` ledger is on the Jira item while the reinstalled SQL event store is empty. It never reaches step 4, and if the event ledger were bypassed the adopted GP-26Q4 is already in Done, so step 4 would stop with the `workflow.ts` already-in-release-status message.
- **R3 reinstall after setup only (no release).** The Jira fake holds 22 sample items (18 records and 4 events). Configure and Run guided setup today ends the same way: rail `Done, Stopped, Not started, Not started`, the same missing-ledger error, 0 Jira writes, 18 adopted mappings.

So Create refuses before any Jira write when the configured space holds sample items that SQL does not map and that carry earlier-run state. A refusal is the same for both validator states (present or removed on reinstall) because it never touches the workflow or the gate.

## Create early stop

- Check location: `LabService.createSample` in `forge/src/service.ts`, after the requested sample is resolved and before any Jira write (before the choice write, claim, create, link or event seeding). Skipped for the optional-setup path.
- Discovery: `Jira.findSampleItems(projectId)` in `forge/src/jira.ts` searches `/rest/api/3/search/jql` for `project = <id> AND labels = "asfound-sample-v1"`, paginating on `nextPageToken`, returning id, key, fields and the eight app properties (`asfound`, `asfound-lookback`, `asfound-containment`, `asfound-notice`, `asfound-notice-withdrawal`, `asfound-event`, `asfound-event-setup`, `asfound-check-proposal`). `Jira.propertyKeys(issueId)` reads the full key list from `/rest/api/3/issue/{id}/properties`.
- The check runs when the notebook has no mapped records for the site (`existing.length === 0`), which is the state after a reinstall and after Reset. Every sample-labeled item returned is then unknown to SQL. A current installation's later Create calls (existing records present, event seeding retries) are not re-scanned.
- Each unknown sample-labeled item is classified. Third-party properties are ignored; only the explicit Containment keys count.
  1. **Standalone notice draft (permitted exception).** It carries `asfound-draft-notice`, a `asfound-notice-<24 hex>` label, no record, event or hold identity, and a valid `asfound-notice` property `{ version: 1, draft: true, lotId, lotIssueId, calibrationIssueId, hash, revision }`. Optional history must agree: `asfound-notice-withdrawn` requires the matching `asfound-notice-withdrawal` property `{ version: 1, original, superseding }`, where `original` matches the draft; `asfound-notice-superseded` is accepted history. These drafts are exempt from the blocking set, the count and the deletion advice, and Reset retains them.
  2. **Verified Containment items.** A record needs a valid `asfound` property (parseRecord) and exactly one matching identity label `asfound-<20 hex>`. An event needs the `asfound-event` label, exactly one `asfound-event-<24 hex>` identity label, no record or notice identity label, and an `asfound-event` property whose versioned payload passes the event field checks from `forge/src/jira.ts` (`sampleEvent`: identifier shapes, timestamp format and parseable time, kind, summary and linkedTo rules, no extra keys). The `asfound-held` label is a state marker only on a verified record.
  3. **Earlier-run state trigger.** At least one verified item must be stateful: a verified record with an explicit Containment property key beyond `asfound` (`asfound-lookback`, `asfound-containment`, `asfound-event-setup`, `asfound-check-proposal`), the held marker on a verified record, or a verified lot whose Jira status is a configured release status (`isReleaseStatus` by id or name). A plain record carrying only `asfound` (with or without unrelated third-party properties) does not block setup.
  4. **Ambiguous identity.** Any other sample-labeled item is ambiguous: just the sample label, a lone `asfound-held` label without a verified record, only unrelated properties, a malformed or conflicting `asfound` property, a notice label or property that is incomplete or conflicts with a record, event or hold identity, more than one identity label, or an event identity whose payload is invalid, incomplete or carried alongside a record identity label. Ambiguous items are excluded from the count, the example and deletion advice. If no stateful verified item exists, Create refuses with an inspection message that advises inspection in Jira or another space and never recommends deletion.
- The count is every verified Containment item in the space excluding verified standalone notice drafts and excluding ambiguous or unrelated items. The example key is the first verified item in search order. With at least one stateful item the exact refusal is:
  `This space holds Containment sample work items from an earlier installation (<count>, for example <KEY>). Delete them or choose an empty software space, then run guided setup again.`
  If ambiguous items also exist, one extra sentence is appended without deletion advice: `<n> other sample-labeled work item(s) could not be verified; inspect it/them in Jira or choose another space.`
  In R2 and R4 the count is 22 (18 records and 4 events; the standalone notice draft is excluded) and the example is OPS-60001. In R3 the count is 22 and OPS-60001.
- With no stateful item but ambiguous items, the exact refusal is:
  `This space holds <count> sample-labeled work item(s) whose Containment identity could not be verified (for example <KEY>). Inspect it/them in Jira or choose another space, then run guided setup again.`
- No workflow, gate, settings or refusal text changes. The gate path in `containment.ts` stays untouched.

## Reset retains notice drafts

- Reset (`LabService.resetSample`) removes mapped records and owned events only. It makes no Jira write to standalone notice drafts. The earlier notice deletion call and its helpers (`removeLotNotices` in `service.ts`, `removeNotice` in `jira.ts`) are removed. This matches the Reset confirmation in `forge/static/index.html`, `docs/m2-containment.md`, `docs/privacy-policy-draft.md` and `docs/terms-draft.md`, which promise that notice drafts are retained for human disposition.
- Reset only loops over SQL-mapped records, so on a reinstalled site with zero mappings (R4) Reset makes no Jira write to any item, owned or not. Reset does not touch the workflow, so the one enabled Containment validator remains.
- Existing test restored in `forge/test/service.test.ts` (`a fresh solo judge reverses Customer B's notice and Q4's release decision, then previews July and resets`): the original assertion that `[...fake.issues.keys()]` is `[noticeIssueId]` after Reset is back, and the human-edited description is read from the surviving Jira map entry instead of the detached object. No other assertion changed.
- R1 asserts the exact retained withdrawn notice draft: id, key, labels, links, comments and the two properties `asfound-notice` and `asfound-notice-withdrawal`, plus the human-edited description, are identical before Reset, after Reset and after the new four-step guided setup run.
- Interrupted and older drafts are retained the same way: a pending notice whose create acknowledgement was lost (no `issueId` in SQL, draft present in Jira) and three successive revisions (first withdrawn and superseded, second superseded, third active) are exempt from the Create refusal and survive Reset and a new four-step run. Ownership for deletion is never inferred from search.

## Reconcile factory

`createReconcile` in `forge/src/index.ts` takes the scheduled handler's boundary dependencies (`appContext`, `db`, `prepareStorage`, `containment`, `service`, `labPath`). The scheduled export `reconcile` is created from it, and `forge/test/setup-chain.test.ts` calls the same factory over the setup-chain world. R2 asserts the returned status code 204, zero Jira calls and zero Jira writes on the empty reinstalled storage, and fails if the production reconcile body throws.

## Onset approval

In the production Look-back UI (`forge/ui/src/App.tsx`), `approveOnset` is repeated while it returns `pending: true`. The first call saves the 14 July onset immediately (counts 54 conforming, 4 failing, 7 indeterminate, 11 flagged) and returns pending because the fictional sample technician's hold must be rebound. The automatic repeat clears pending and moves GP-26Q4 from Done to Held (status 9002). Normal judges get the automatic retry; an interruption can expose the pending state. There is no production onset or gate change.

- R1 completes the production retry loop and asserts the resulting Held status with the 54 / 4 / 7 and 11 flagged report.
- A separately named R2 case keeps the onset approval interrupted at Done, as the reinstall-at-Done scenario requires.
- R2 also covers completed approval on reinstall (lot at Held).

## Write accounting and cold storage claim

- `MemorySql` in the setup-chain world exercises the real `claimMigrationLedger` through the fake app-property HTTP endpoint (`GET`, `DELETE`, `PUT` on `/rest/forge/1/app/properties`), seeded with stale claim keys like the database test. Cold launch therefore performs the real claim: two expired claim `DELETE` calls and one reservation `PUT`.
- Recording starts before Configure is launched. The deliberate ordinary probe transitions in R2 (create an ordinary work item and move it to Done cold and warm) are listed separately. Apart from those four deliberate ordinary calls, the test asserts no issue or workflow mutations throughout, and zero writes of any kind (including app properties) from prepared Configure through the early-stop refusal.
- The cold storage claim writes are disclosed separately as two `DELETE` and one `PUT` against app properties; they are not issue or workflow mutations and are never counted as setup writes.

## Chains added or updated (all in `forge/test/setup-chain.test.ts`)

- `createWorld(options, previous?)` shares the mutable Jira state so a reinstall is a new SQL world over the same Jira. `(/search/jql)` returns the requested `properties` on each issue as Jira does, and the app-property ledger handles the cold storage claim. `world.reconcile` is the production `createReconcile` factory over the world boundary dependencies. `world.loseNextNoticeAck()` loses one notice create acknowledgement after Jira stores the draft.
- The second-run matrix is registered for the baseline, for the synthesized fixture shape with three guarded transitions (`several-done-statuses.json`: Finish to Done, Release and Ship later to Released, with Done and Released configured), and for every eligible `RECORDED_CHAINS` entry, so the multi-transition shape runs in CI even while no recorded entry is eligible. Project, work-item type, release status, the Done transition (the guarded transition whose target status matches the configured release status), start status and example key are derived from that world. R1, R2, R3, R4 and the lost-acknowledgement and three-revision Reset cases all run for each registered world, and R2 and R3 run with the validator present and removed.
- Gate checks derive from the world: every guarded transition must carry exactly one enabled matching Containment validator, stripping removes all of them, and the enabled total equals the guarded transition count. The baseline world keeps its single guarded transition and one enabled matching validator. The fake transition handler and the validator counter treat an omitted `disabled` parameter as enabled, matching `gatePresent` in `workflow.ts`.
- **R1**: full hero run through the real admin page and lab resolver with the human edit and completed onset retry loop, Reset sample lab through the admin page to done, assert only the standalone withdrawn notice draft remains with its exact edited fields, links, comments and two properties, no other app property key and exactly one enabled validator on every guarded transition, then Run guided setup again and assert four steps Done, the exact `RELEASE_APPROVAL_REQUIRED` refusal, Self-test 71 of 71 and 49 / 8 / 8 with 16 needing review, with the retained draft unchanged.
- **R2**: interrupted onset at Done and completed onset at Held, each with the validator present and removed. Pre-setup probes assert the exact cold ordinary Done response `{ status: 204, body: undefined, issueStatus: config.done.to }` for both validator variants, assert the warm ordinary Done response (204, item in Done), cover the production reconcile handler (204, no Jira calls or writes), and check the earlier calibration panel wording. Configure and Run guided setup ends at the single early-stop message (count 22, example derived from the world) with zero writes of any kind from prepared Configure through refusal, and never the `workflow.ts` already-in-release-status message or `Duplicate sample records were found.`
- **R3**, validator present and removed: reinstall after setup only ends at the early-stop message (count 22) with zero issue or workflow mutations, cold claim writes disclosed, zero writes of any kind from prepared Configure through refusal.
- **R4**: reinstall after the full hero run, Configure saves settings, confirmation is asserted disabled with no sample generation, typing RESET and dispatching input leaves Reset disabled, the direct resolver call with `legacyResetGeneration([])` is refused before any Jira write, all 23 items stay byte-identical through the Configure save, Reset attempt and guided setup refusal, with the cold claim writes disclosed separately and zero writes from prepared Configure through refusal.
- **Create classifier controls**: independent tests cover the three positive triggers (explicit Containment property key, held marker, verified lot in a release status), plain instrument with only `asfound`, unrelated third-party property on a plain record, label-only item, third-party-only item, malformed `asfound` property, unrelated items excluded from count and example, well-formed withdrawn notice draft exemption, held marker counted while a standalone notice draft is excluded, a notice item conflicting with a record identity, and the three malformed probes (a lone `asfound-held` label, an event payload with an invalid time, and a valid event payload carrying a conflicting record identity label), each tested alone for a neutral inspection stop without deletion advice and mixed with a verified earlier item to prove exclusion from the count, example and deletion advice.
- **Reset and rerun**: a pending notice after a lost acknowledgement, and three successive revisions (withdrawn and superseded history), both survive Reset and a new four-step run.
- **CH-1**: `{ timeout: 120_000 }` on the judging-clock test.

## Mutation evidence

Each mutated compiled file was restored from a byte copy and its full SHA-256 matched the pre-mutation value (digests are recorded in `codex-runs/w2/REPORT-second-run.md` only).

- Production reconcile throws: R2 variants fail.
- Onset approval stops after the first pending response: R1 fails the completed Held assertion.
- Notice draft exemption removed: R1 rerun, the lost-acknowledgement case, the three-revision case and the notice exemption test fail.
- Unrelated property treated as an explicit Containment key: the third-party plain record control fails.
- Ambiguous identity treated as verified earlier state: the inspection-only tests fail with deletion advice.
- Create early-stop call disabled: R2, R3, R4 and the positive trigger tests fail; R1 still passes.
- `prepareStorage` removed from the R2 reinstall preparation loop: both R2 validator variants fail.

The previous notice-deletion mutation is obsolete because Reset no longer deletes notice drafts; the regression guard is the retained-draft assertion in R1 and the restored service test.

## Verification

- Focused runs: all second-run tests, the full setup-chain file and the restored service test pass before the locked gates.
- Locked gates on the final tree: forge `npm run build`, `npm run check:manifest`, `npm run check:ui-budget`, `npm test`; bench-bridge `npm test`; `node scripts/check-notice.mjs`. Logs and exact counts are in `codex-runs/w2/REPORT-second-run.md`.
- No SHA-256 digest appears in this design note. Each matched file hash is recorded only in the report.

## Budget and rules

- UI budget: production changes are backend only (`forge/src/service.ts`, `forge/src/jira.ts`, `forge/src/index.ts`). No `admin.ts`, UI or static change, so `check:ui-budget` growth is 0 B gzip against the 250 B cap.
- Not touched: manifest, scopes, `shared/engine.ts`, `README.md`, `scripts/verify-site.md`, `containment.ts`, `workflow.ts`, Jira refusal text, validator, UI and static files. `index.ts` only gains the `createReconcile` factory around the existing scheduled handler body.
- No raw engine text change is in scope for this lane; the fixed early-stop, inspection and Reset messages are app text.
