# W7 judge-integration coverage

`forge/test/judge-integration.test.ts` drives the seven-step judge walkthrough end to end against the real handlers, the real in-memory SQL database and the in-memory Jira transport reused from `forge/test/release-regression.test.ts` (`MemorySql`, `createWorld`, `prepareAndConfigure`, `createSampleFully` pattern at `forge/test/release-regression.test.ts:51-483`).

Citations in this file are pinned to the merged head `650bfd8` (merge of `codex/m2-m3` at `6717ea7`) for product and document sources; `forge/test/judge-integration.test.ts` ranges are from the fix round on `w3-judge-integration`.

## What is covered

### Main journey (test 1, lines 1059-1617)

| Step | Real calls | Asserted outcomes |
|---|---|---|
| 1. Create sample and run look-back | `createSample` (all operations), `runLookBack`, `installReleaseGate` and `verifyReleaseGate` (resolver calls over test doubles for the preflight workflow, gate install and Jira verify; the release validator itself is real), `panelSnapshot` | Stored revision and hash; panel lab has 71 measurements and the report has 65 results; counts 49 still conforms, 8 now fails, 8 indeterminate, 0 other; 16 flagged; customers B and C; flagged by lot Q2 1, Q3 8, Q4 7; GP-26Q4 held by fictional technician, awaiting approval; release validator refuses with exact `RELEASE_APPROVAL_REQUIRED`; rail states; Rovo/impact/review-scope agreement; Panel render |
| 2. Draft notice | `draftNotice` on GP-26Q2, `panelSnapshot` | Jira draft created with sample label; stored notice text equals `draftNoticeText(report, "GP-26Q2", evidenceLink, unit)` with the instrument's unit and contains `As-found 80 mg, U 0.1 mg, k 2`; customer line redacted to protected Forge SQL text; customer name absent from text and Jira issue; notice text, `state.notice.hash` and `revision` match baseline evidence; attempting `withdrawNotice` on the current draft is refused with exact `This draft's shipment still needs review on the current evidence.` and the draft gains no `asfound-notice-withdrawn` label; panel shows notice issue; rail states and action; Panel render |
| 3. Approve original hold | `signRelease` as `account-signer`, `validateRelease`, `panelSnapshot` | Hold approved on baseline hash, gate `approved`, fictional holder true; release validator now `{ result: true }`; decision/impact/Rovo/scope still on same baseline hash and revision; rail states/action; Panel render |
| 4. Corrected import | `labSnapshot` -> `correctedExport` -> `parseMeasurementCsv` -> `saveMeasurements` (the CSV import path), `runLookBack`, `panelSnapshot` | Two rows, GP-BAL01-03 100015 and GP-BAL01-20 100034; totals stay 49/8/8; 16 flagged; customers now only C; Q2 1 to 0, Q4 7 to 8; Q4 hold stale; saved correction record sides, changes, stale approval; decision summary headline, renew line, readings, lots, approvals; release validator refuses with exact `RELEASE_APPROVAL_REQUIRED`; Jira transition POST 31 returns 400 with exact `RELEASE_APPROVAL_REQUIRED` and the lot's status stays put; notice text keeps the earlier hash; rail states/action; Panel render |
| 5. Withdraw notice | `withdrawNotice` on GP-26Q2, `panelSnapshot` | Jira draft gains `asfound-notice-withdrawn`; Q2 hold carries withdrawal with original baseline hash/revision and superseding corrected hash/revision; correction notices show withdrawn entry; decision summary renew still present while Q4 stale; validator still refuses and Jira transition POST 31 returns 400 with exact `RELEASE_APPROVAL_REQUIRED` leaving the status unchanged; rail states/action; impact record and attachment carry withdrawal identities; Panel render |
| 6. Repair hold, approve and release | `holdLot` on GP-26Q4, `panelSnapshot`, `signRelease` as `account-signer`, `validateRelease`, Jira transition POST | New hold generation bound to corrected hash/revision, still by fictional technician; validator refuses while awaiting approval, then permits after second-person approval; Jira transition sets lot status Done; decision summary renew disappears after renewal while record headline stays; rail states/action; agreement and Panel render at both waiting and approved steps |
| 7. Preview 14 July and clear | `onsetCandidates`, `whatIf` with `pinnedOnset` and without, `panelSnapshot`, `validateRelease`, `<App mode="panel">` with `client.request` routed to the lab resolver | 14 July candidate exists at `2026-07-14T09:00:00.000Z`; preview is unsaved (`saved: false`), counts 54/4/7, 11 flagged, review scope 11 results / 2 lots / 1 customer; saved panel stays 16 flagged on same hash/revision; clearing preview returns corrected saved report 16 flagged, 49/8/8, corrected review scope, same hash; release remains allowed; final agreement check and rail state; rendered App pins the 14 July onset and shows `Requiring review: 16 to 11`, then Clear preview removes it with no `saveMeasurements`, `proposeOnset` or `approveOnset` request |

### Interrupted path (test 2, lines 1619-1807)

- Setup is interrupted after the first `createSample` call with `setFailCreateAfter(0)`, bootstrap reports `creating: true` with a recorded operation, then resume loops until done; mapped record identities are unique and count matches the sample.
- Correction is imported and `runLookBack` runs before any approval. The fixture hold becomes stale, the correction record has no stale approvals, the decision summary has no approval clause, release is refused with exact `RELEASE_APPROVAL_REQUIRED`, and the Jira transition POST returns 400 with that exact refusal while the lot's status stays put.
- Repair hold, second-person approval, release validator permit, and Jira transition complete. Every step has rail state, Rovo/impact/review-scope agreement, and key Panel renders.

### Agreement helper (`assertAgreement`, lines 651-850)

Called at 12 steps across both tests. At each call it asserts, from real outputs:

- `run_lookback`: revision and report hash, counts, customers and flagged count equal the panel.
- `list_suspect_results`: revision and hash equal the panel, total equals flagged count, page length equals total.
- `explain_verdict` with `lotId: "GP-26Q4"`: hash and revision equal the panel, `release.approvalMatch.current` equals panel hash/revision, `approvalState`, `hashMatches` and `revisionMatches` match the step, and returned results equal the panel's Q4 rows. `explain_verdict` with `measurementId: "GP-BAL01-03"` returns the same row and value from the panel.
- `check_fit_for_use` on BAL-01 at the fixed time returns the panel revision and refuses.
- Rovo `reviewChanges`: absent after renewal; baseline view empty; stale hold shows totals unchanged, B left, C stayed, Q2 1 to 0 and Q4 7 to 8.
- Impact record built from panel evidence pages plus `storedEvidence` complete texts: same report hash, counts, customers and flagged count; holds mirror panel holds; evidence hash list equals complete evidence; current run computed text equals `storedEvidence`; attachment record drops evidence and keeps holds/withdrawals.
- `reviewScope(report)` equals expected baseline, corrected or July scope.
- Correction notices drafted/withdrawn derived from stored containment state.

Note: this tree's four Rovo tools are `check_fit_for_use`, `run_lookback`, `list_suspect_results` and `explain_verdict` (`forge/src/actions.ts:60-64`). There is no tool named `explain_lot`; `explain_verdict` with `lotId` and with `measurementId` is the lot/reading explanation tool and is exercised at every step.

### UI-level coverage

`Panel` and `Walkthrough` are rendered from real handler snapshots inside the integration test (`assertPanelView` lines 895-935, `railState` lines 865-882). The Panel render asserts the consequence headline, the gate line in `p.gate[data-gate]`, the review-scope comparison lines, and the decision summary headline, renew line and list lines. The rail render asserts `data-state` for all eight data-step elements (including the nested `withdrawn` step), `aria-current` and the action sentence.

Step 7's client-side preview and Clear preview are rendered through `<App mode="panel">` inside test 1, with the App's `client.request` routed to the integration world's lab resolver: it clicks `Pin onset to <14 July candidate key>`, asserts `Requiring review: 16 to 11`, clicks `Clear preview`, asserts the preview line clears, and asserts no `saveMeasurements`, `proposeOnset` or `approveOnset` request was made. `forge/ui/test/judge-journey.test.tsx` is not present and not needed: the same rendering is covered here against real handler output, and `forge/ui/test/components.test.tsx:1904-1944` covers the preview and Clear preview against a fixture `whatIf`.

## Assertion sources of truth

| Assertion group | Source of truth |
|---|---|
| Expected sample counts, review totals, lot counts, customers, July preview counts | `docs/numbers.md:31-45`, `docs/numbers.md:57-61`, `docs/release/judge-guide.md:15-21`, `shared/sample-lab.ts:265-269` |
| Flagged definition | `shared/engine.ts:970-976` |
| Corrected values and July date | `shared/sample-lab.ts:265-269` |
| Corrected export CSV and CSV import parser | `forge/ui/src/corrected-export.ts:10-31`, `forge/ui/src/csv.ts:85-88`, UI wiring `forge/ui/src/Lab.tsx:351-355` |
| Lab revision hash inputs | `forge/src/service.ts:242-259` |
| Fixture hold placement and repair rebind on corrected sample | `forge/src/service.ts:1115`, `forge/src/service.ts:1144-1231`, `forge/src/containment.ts:1596-1629`, `forge/src/containment.ts:81-115` |
| Gate status transitions (`no-hold`, `clear`, `approved`, `stale`, `repair`, `awaiting-approval`) and fictional holder flag | `forge/src/containment.ts:926-1045`, `forge/src/containment.ts:1381-1534` |
| Release refusal exact text | `forge/src/containment.ts:69-70`, `forge/src/index.ts:1383-1418`, `forge/src/containment.ts:2407-2434`, `forge/src/containment.ts:2593-2704` |
| Validator refusal returned as `{ result: false, errorMessage }` | `forge/src/index.ts:1405-1410` |
| Notice draft text, redaction, hash line and state binding | `forge/src/containment.ts:75`, `forge/src/containment.ts:790-884`, `forge/src/containment.ts:1910-1927`, `forge/src/containment.ts:1818-1938` |
| Obsolete notice detection and withdrawal record | `forge/src/containment.ts:1940-2028`, `forge/src/containment.ts:1007-1039`, `forge/src/containment.ts:1991-1999` |
| Correction record sides, changes, stale approvals and notices | `forge/src/reversal.ts:176-203`, `forge/src/service.ts:3214-3385`, `forge/src/containment.ts:1063-1141` |
| Decision summary text, renew rule and lines | `forge/ui/src/DecisionDelta.tsx:77-185`, rendered by `forge/ui/src/Reversal.tsx:101`, mounted by `forge/ui/src/Panel.tsx:1831-1843` |
| Impact record holds, evidence ordering, withdrawals, attachment projection | `forge/ui/src/impact-record.ts:100-164`, `forge/ui/src/impact-record.ts:171-207` |
| Review-scope comparison numbers and rendered lines | `forge/ui/src/review-scope.ts:24-51`, `forge/ui/src/Impact.tsx:76-137`, `forge/ui/src/Impact.tsx:328` |
| Rovo tool list and outputs | `forge/src/actions.ts:60-64`, `forge/src/actions.ts:1003-1017`, `forge/src/actions.ts:574-607`, `forge/src/actions.ts:1079-1083`, `forge/src/actions.ts:1328-1376`, `forge/src/actions.ts:1746-1759` |
| Onset candidate and 14 July preview read-only | `forge/src/actions.ts:726-942`, `forge/src/index.ts:773-837`, `forge/src/service.ts:2201-2275` |
| Panel headline, gate line, decision/impact rendering | `forge/ui/src/lookback.ts:90-109`, `forge/ui/src/Panel.tsx:81-90`, `forge/ui/src/Panel.tsx:1103`, `forge/ui/src/Panel.tsx:1723-1727`, `forge/ui/src/Panel.tsx:1831-1843`, `forge/ui/src/Panel.tsx:1867-1883` |
| Walkthrough rail state, action and current step logic | `forge/ui/src/walkthrough-state.ts:32-263`, rendering `forge/ui/src/Walkthrough.tsx:63`, `forge/ui/src/Walkthrough.tsx:78` |
| Existing UI rail expectations referenced for regression context | `forge/ui/test/walkthrough.test.tsx:132-193`, `forge/ui/test/walkthrough.test.tsx:467-517` |

## Disagreements and observations

No behavioral disagreement or bug was found between the features exercised here. No `test.todo` or skipped failing test was needed. Three non-blocking observations are recorded for honesty:

1. The brief names an `explain_lot` Rovo action; this tree has `explain_verdict` (`forge/src/actions.ts:60-64`), which handles both lot explanation (`lotId`) and measurement explanation (`measurementId`). Both forms are asserted at every step.
2. `Walkthrough` never marks step 7 (`Preview 14 July`) current or done: `preview` has `fact: false` and `next` can only return `corrected`, `refused`, `reapproved`, `drafted` or `approved` (`forge/ui/src/walkthrough-state.ts:168-174`, rendered at `forge/ui/src/Walkthrough.tsx:77-78`). After renewal the rail stays on step 6 with state `done`, `aria-current` on `reapproved`, and the step 6 action points to the actual release transition and then Preview 14 July. This matches existing rail tests and reflects that a Jira release and a transient preview are not part of the saved Lab evidence. It is not asserted as a defect here.
3. Decision summary entries keep the stored record's clause ("GP-26Q4's approval no longer covers the corrected evidence") even after the hold is renewed; the on-screen `renew` sentence disappears once no matching stale hold generation remains (`forge/ui/src/DecisionDelta.tsx:121-156`). Existing decision-delta tests assert this record-versus-current behavior (`forge/ui/test/decision-delta.test.tsx:239-303`). Likewise in the interrupted path with no draft, the step 5 action falls back to "Review B's draft and any withdrawal ... choose Repair hold, then Approve release" (`forge/ui/src/walkthrough-state.ts:154-158`), the behavior covered by `forge/ui/test/walkthrough.test.tsx:467-478`.
