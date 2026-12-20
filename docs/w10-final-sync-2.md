# Phase A judge document sync

Source pin: `d4a0d4e`. The app-source diff from `de8029a` changes the Self-test fallback in `forge/src/setup.ts`. The other changes in that range are tests, lane notes and the rehearsal runner, including its wait through Configure storage preparation.

Both judge guides give the exact Self-test recovery message and the reset sequence for repeating the fictional walkthrough. The reset confirmation retains customer-notice drafts. The recording plan uses a spare site for retakes after a one-shot action.

The owner checklist carries the pending Install Test 2 observations. The stored-ID rollback floor is `ec4b273` (GBI-3), as recorded in `docs/w9-gate-by-id.md`. The original staging receipts retain their candidate and date.

## Label grep log

The query was `git grep -n -F -e <label> d4a0d4e -- forge/ui/src forge/static forge/src shared forge/manifest.yml forge/test/setup.test.ts forge/ui/test/amend.test.tsx` for each line below. The log gives a source hit for each literal. Output is reduced to paths and line numbers. Rendered copy assembled from templates has its source or fixture assertion listed after the log.

```text
2. Swap two readings | forge/ui/src/Challenge.tsx:787
: Jira could not confirm exclusive use | forge/src/workflow.ts:669
A Jira admin opens Apps > Manage apps > Containment > Configure and chooses Run guided setup. To use your own records, open Import case below. | forge/ui/src/Lab.tsx:28
Additional release statuses (optional) | forge/static/index.html:85
Administer Jira | forge/static/index.html:238
Affected lots | forge/src/case-import.ts:1258
Approval applies to this evidence only. | forge/ui/src/Panel.tsx:87
Approvals made stale | forge/ui/src/Reversal.tsx:209
Approve onset | forge/ui/src/Panel.tsx:1018
Approve release | forge/src/actions.ts:1491
Blanket review vs evidence-directed review | forge/ui/src/Impact.tsx:85
Case import | forge/ui/src/CaseImport.tsx:1009
Changes shipped customers | forge/ui/src/Amendment.tsx:918
Check Jira review | forge/ui/src/CaseImport.tsx:1203
Check release workflow | forge/static/admin.ts:137
Clear preview | forge/static/index.html:299
Clear stale hold | forge/src/actions.ts:1588
Compare all three outcomes side by side | forge/ui/src/Amendment.tsx:795
Configure | forge/src/index.ts:75
Confirmed by (Atlassian account ids) | forge/ui/src/Impact.tsx:629
Conform | forge/ui/src/Amendment.tsx:520
Containment is not set up yet. A Jira admin can finish setup in Apps > Manage apps > Containment > Configure. | forge/src/service.ts:154
Containment look-back | forge/manifest.yml:24
Containment release gate | forge/manifest.yml:125
Create Jira review | forge/ui/src/CaseImport.tsx:1252
Create sample lab | forge/src/containment.ts:3355
CSV import | forge/ui/src/App.tsx:1257
Current approval covers this source. | forge/ui/src/Panel.tsx:1567
Decision summary | forge/ui/src/DecisionDelta.tsx:221
did not report whether it is editable | forge/src/workflow.ts:658
Direct Jira link | forge/ui/src/Panel.tsx:116
Dismiss walkthrough | forge/ui/src/Walkthrough.tsx:61
Done | forge/src/database.ts:151
Draft notice | forge/static/index.html:252
Edit lab | forge/static/index.html:267
Extra fit-for-use refusal statuses (optional) | forge/static/index.html:128
Fail | forge/src/amend.ts:88
Finish optional sample setup | forge/static/admin.ts:279
Finishing lab storage setup. Retry continues setup. | forge/src/database.ts:474
Guided setup ready. Open the failed calibration to begin. | forge/static/admin.ts:939
has no ${unresolved.length | forge/src/workflow.ts:638
Held by the fictional sample technician. | forge/ui/src/Panel.tsx:1523
Held · older evidence, a new hold is needed | forge/ui/src/Panel.tsx:1773
Held · second-person approval recorded | forge/ui/src/Panel.tsx:1771
Hold | forge/src/actions.ts:18
How often do totals hide the wrong decision? | forge/ui/src/Amendment.tsx:1010
Impact assessment record | forge/ui/src/Impact.tsx:321
Impact record | forge/static/index.html:291
Import case | forge/ui/src/CaseImport.tsx:858
Import {preview.length} measurements | forge/ui/src/Lab.tsx:1007
In progress | forge/static/admin.ts:879
Indeterminate | forge/src/amend.ts:125
Install release gate | forge/static/index.html:181
is shared with another space or Jira could not confirm exclusive use | forge/src/workflow.ts:665
It can omit items without saying so. | forge/ui/src/Panel.tsx:318
Jira did not confirm the check outcome | forge/src/containment.ts:287
Jira links read. | forge/ui/src/Panel.tsx:312
Lab | forge/manifest.yml:181
Linked onset candidates | forge/ui/src/Panel.tsx:308
Load corrected export | forge/ui/src/Lab.tsx:939
Load pressure example | forge/ui/src/CaseImport.tsx:21
Load torque example | forge/ui/src/CaseImport.tsx:22
Look-back | forge/manifest.yml:133
Lots and customers | forge/static/admin.ts:1262
Manage apps | forge/src/service.ts:154
Manual workflow setup | forge/static/index.html:345
Measurement timeline | forge/ui/src/Panel.tsx:290
Needing review after | forge/ui/src/Reversal.tsx:173
Needing review before | forge/ui/src/Reversal.tsx:172
No sample lab is set up | forge/ui/src/App.tsx:1255
No sample lab is set up. Follow the setup steps below. | forge/ui/src/App.tsx:1255
No, the totals stay the same | forge/ui/src/Challenge.tsx:491
Not started | forge/static/admin.ts:496
Nothing was changed. | forge/src/workflow.ts:510
Open failed calibration | forge/static/admin.ts:297
Open investigation | forge/static/index.html:200
Open obsolete draft | forge/ui/src/Panel.tsx:1407
Original Lab revision | forge/ui/src/Impact.tsx:592
Post as the app | forge/static/index.html:152
Preparing lab storage for first use: | forge/src/database.ts:473
Preview 03 ↔ {suffix} | forge/ui/src/Amendment.tsx:808
Preview a reading exchange | forge/ui/src/Amendment.tsx:781
Preview import | forge/static/index.html:268
Preview the investigation | forge/static/index.html:21
QA approver group (optional) | forge/static/index.html:102
Read-only: nothing is saved. | forge/ui/src/Amendment.tsx:656
Release requirements are outstanding. | forge/src/containment.ts:74
Reload | forge/src/amend.ts:689
Renew the hold before release. | forge/ui/src/Panel.tsx:89
Repair hold | forge/src/actions.ts:1584
Reset challenge | forge/ui/src/Challenge.tsx:686
Reset sample lab | forge/src/service.ts:996
Resume onset approval | forge/ui/src/Panel.tsx:1018
Retry | forge/src/amend.ts:728
Retrying in | forge/static/admin.ts:508
Return to failed calibration | forge/static/index.html:271
Reveal answer | forge/ui/src/Challenge.tsx:738
Review containment | forge/static/index.html:252
Rovo access is not checked here. The investigation opens in Lab with Jira access. | forge/src/setup.ts:191
Rovo agent | forge/src/setup.ts:188
Rovo/MCP handlers | forge/src/setup.ts:196
Run guided setup | forge/src/containment.ts:2359
Save settings | forge/static/admin.ts:289
Saved evidence vs Proposed evidence | forge/ui/src/Amendment.tsx:421
Second-person approval is current for the held source calibration. | forge/ui/src/Panel.tsx:1483
Self-test | forge/src/setup.ts:137
Settings changed in another tab. Reload before saving. | forge/src/records.ts:127
Show the record | forge/ui/src/Impact.tsx:393
Show walkthrough | forge/ui/src/Walkthrough.tsx:56
Statuses in this workflow (Done-category first): | forge/src/workflow.ts:636
Step change | forge/static/index.html:68
steps are ready. Retry continues setup. | forge/src/database.ts:473
Stopped: | forge/static/admin.ts:942
Stored evidence | forge/src/service.ts:1763
Superseding Lab revision | forge/ui/src/Impact.tsx:596
Teamwork Graph returned nothing, possibly because consent is missing. | forge/ui/src/Panel.tsx:320
Teamwork Graph: linked | forge/ui/src/Panel.tsx:121
Teamwork Graph: same parent | forge/ui/src/Panel.tsx:118
Teamwork Graph: two links away | forge/ui/src/Panel.tsx:120
Test yourself | forge/ui/src/Challenge.tsx:675
The current evidence satisfies the release requirements. | forge/ui/src/Panel.tsx:1530
The evidence changed since the hold or approval was recorded. | forge/ui/src/Panel.tsx:1486
The release gate could not verify current evidence | forge/src/index.ts:1534
This correction changes the consequences marked above. | forge/ui/src/Amendment.tsx:455
This workflow is read-only. | forge/src/workflow.ts:526
Totals after exchange | forge/ui/src/Amendment.tsx:604
Totals are equal before and after. | forge/ui/src/Reversal.tsx:106
Traceability chain | forge/ui/src/Panel.tsx:170
Try the correction | forge/static/admin.ts:1208
Type RESET to confirm | forge/src/index.ts:523
Uncertainty advisory | forge/ui/src/CaseImport.tsx:77
Updating evidence… | forge/ui/src/App.tsx:227
Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8. | forge/ui/test/amend.test.tsx:62
Verification reference | forge/src/containment.ts:284
Verify on held sample lot | forge/static/admin.ts:103
What the correction changed | forge/ui/src/App.tsx:1247
Withdraw draft | forge/static/index.html:280
Withdrawn customer drafts | forge/ui/src/Impact.tsx:585
Workflow protection | forge/src/containment.ts:2336
Workflow protection is unverified. ${unverifiedMessage} | forge/src/setup.ts:320
Workflow protection is unverified. Run guided setup (install) again to record the release status ids. | forge/test/setup.test.ts:416
```

- Self-test composes its new paragraph in `forge/src/setup.ts:310-320`. `forge/test/setup.test.ts:405-417` asserts the full rendered text.
- The readiness heading combines the check name in `forge/src/setup.ts:315` with the `ready` branch in `forge/static/admin.ts:987-993`.
- The sample choice combines the name in `shared/sample-lab.ts:636` with the recommended suffix at `forge/static/admin.ts:604`.
- The corrected-import sentence is composed in `forge/ui/src/Amendment.tsx:71-86` and asserted in `forge/ui/test/amend.test.tsx:62`. The import action and comparison controls interpolate the row count and exchange suffix.
- The missing-status wording chooses its singular or plural form in `forge/src/workflow.ts:633-638`. The lab count and walkthrough counter interpolate values in `forge/ui/src/Panel.tsx:1133` and `forge/ui/src/Walkthrough.tsx:64`.

## Fix round 1

The code source is unchanged at `228c217` (`d4a0d4e` plus the phase A docs commit).

- FS2-1: the populated-upgrade paragraph in `docs/release/readme-proposed-changes.md` keeps guided setup for eligible mass-v3 sites. On sites with an older sample such as mass-v2 it preserves the lab, explains that guided setup needs the mass-v3 sample and suggests Reset sample lab, and uses Install release gate with the saved settings instead. It states that recording the release status ids alone does not verify a refusal, which needs an eligible unapproved hold and the Verify on held sample lot check.
- FS2-2: the Teamwork Graph rows in both judge guides now quote the Self-test row `Teamwork Graph: not checked` and its message. They explain that the row is not an access diagnosis, and keep the empty panel message as a possible consent issue while pointing to the direct link.
- FS2-3: the quickstart tables in both judge guides drop repeated setup wording and short step labels. The full step 4 Preview import quotation moves to a reference paragraph below the walkthrough. Measured from the Quickstart heading top to the table bottom, the final guide went from 849px to 584.9px at 1280 x 720; the table bottom is 719.7px from the page top, inside the 720px viewport. The first body heading starts at 21.4px.
- FS2-4: the history section of `docs/release/graph-keep-or-drop.md` now cites the current locations at `d4a0d4e`: `forge/manifest.yml:249`, `forge/src/setup.ts:173-179`, `forge/ui/src/bridge.ts:4,81-88`, `forge/src/index.ts:849-900`, `forge/src/service.ts:526-537,2026-2043,2098-2188,2221-2288`, the current test ranges and the current doc lines.
- FS2-5: `docs/release/checklist.md` uses `9.2 to 9.7` and `G0 to G4`.

### Fix round label grep log

The query was `git grep -n -F -e "<label>" 228c217 -- forge/ui/src forge/static forge/src shared forge/manifest.yml forge/test/setup.test.ts forge/test/admin-ui.test.ts` for each line below. Output is reduced to paths and line numbers.

```text
Graph access is not checked here. Availability depends on user consent and authorized graph access. Directly linked Jira evidence remains available. | forge/src/setup.ts:178
Install release gate | forge/static/index.html:181,342
Reset sample lab | forge/src/service.ts:996,1005
Run guided setup | forge/src/containment.ts:2359
Teamwork Graph: not checked | forge/test/admin-ui.test.ts:2463,2470
Teamwork Graph returned nothing, possibly because consent is missing. | forge/ui/src/Panel.tsx:320
Verify on held sample lot | forge/static/admin.ts:103
Workflow protection is unverified. Run guided setup (install) again to record the release status ids. | forge/test/setup.test.ts:416
```

- `Teamwork Graph: not checked` is composed in `forge/static/admin.ts:991` from the check name at `forge/src/setup.ts:174` and the `not checked` branch for `checked === false`. `forge/test/admin-ui.test.ts:2463,2470` asserts the rendered row prefix.
- The quickstart height was measured from a Markdown rendering of the guide up to the end of its table, with Arial 16px at 1.5 line height, a 16px body margin, collapsed 1px table borders and 6px 13px cell padding.

## Phase B1

Source pin: `5d0fa68`. The app merge marker was absent when the lane fast-forwarded to `codex/m2-m3`. The validator change is from `2223324`; the wait-loop fixture change is from `af4a684`.

The cold-reinstall comparison calls the real validator and containment service over SQLite-backed test storage and a Jira fixture. With no saved settings, the validator allows **Done** for the unheld fixture item before and after storage preparation. A retained `asfound-containment` property refuses **Done** with `RELEASE_APPROVAL_REQUIRED`. A failed item read refuses **Done** with the generic verification message. The validator also returns the approval-required refusal when the item response lacks a properties object. The first three cases are asserted in `forge/test/release-regression.test.ts:1182-1269`; the absent-object branch is in `forge/src/containment.ts:2446-2457`. The owner checklist keeps the comparable Jira exercise open and requires approval before uninstalling.

Neither merge changes Self-test or Teamwork Graph production behavior. The wait-loop fixture uses microtasks for its recorded 1000 ms and 3000 ms SQL waits up to the test's watchdog bound while preserving the Graph timer. The assertions still cover the same UI outcomes. See `forge/test/admin-ui.test.ts:108-122,1712` and `docs/w10-test-flake.md`. The release checklist's earlier suite counts are historical receipts.

### Phase B1 label grep log

The query was `git grep -n -F -e <label> 5d0fa68 -- forge/manifest.yml forge/src forge/test`. Relevant hits:

```text
Done | forge/test/release-regression.test.ts:1081
Containment release gate | forge/manifest.yml:125
Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person. | forge/src/containment.ts:74
The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval. | forge/src/index.ts:1534; forge/test/release-regression.test.ts:1064
Teamwork Graph: not checked | forge/test/admin-ui.test.ts:2472,2479
Graph access is not checked here. Availability depends on user consent and authorized graph access. Directly linked Jira evidence remains available. | forge/src/setup.ts:178
Workflow protection is unverified. Run guided setup (install) again to record the release status ids. | forge/test/setup.test.ts:416
```

## Phase B1 fix

Source pin unchanged at `5d0fa68`; this fix is documentation only at `19a4289`. Finding FS2-B1-1 is corrected in the owner checklist, the proposed site guide, both judge guides and the Devpost draft.

- The Install Test 2 reinstall row and the proposed site guide now condition the comparison on a verified retained validator, fresh app storage, absent saved settings, matching labels on both synthetic items without `asfound-held`, and the `asfound-containment` property on only the held twin. If any of these cannot be confirmed, the result is recorded as inconclusive.
- A generic verification refusal is recorded without assigning a cause unless a failed item read is confirmed. Saved settings on cold storage also produce it (`forge/test/release-regression.test.ts:1273-1292`).
- Source basis: `hasLotHoldMarker` at `forge/src/containment.ts:419-421` checks the `asfound-held` label or the `asfound-containment` property. The cold-value short-circuit at `forge/src/containment.ts:2445-2457` reads the item only when `getSettings` returns `undefined` and the target is not a release status. The fixture twins share the same label list and differ only in the property (`forge/test/release-regression.test.ts:1235-1243`).

### Phase B1 fix label grep log

The query was `git grep -n -F -e <literal> 19a4289 -- forge/src/containment.ts forge/src/records.ts forge/src/index.ts forge/static/admin.ts forge/static/index.html forge/manifest.yml forge/test/release-regression.test.ts` for each literal. Output is reduced to relevant hits.

```text
asfound-held | forge/src/containment.ts:60
asfound-containment | forge/src/containment.ts:421,434,2183,2386,2509,3364; forge/test/release-regression.test.ts:734,1237
Done | forge/src/records.ts:124; forge/static/admin.ts:894,916,923,938; forge/static/index.html:78
Configure | forge/src/index.ts:75,350; forge/static/index.html:237
Lab | forge/manifest.yml:181; forge/src/index.ts:5,44,58,105,115,120,175
Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person. | forge/src/containment.ts:74
The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval. | forge/src/index.ts:1534; forge/test/release-regression.test.ts:1064
```

## Phase B2

Source pin: `150b4f3`, the `codex/m2-m3` head on 20 Dec 2026 after the test-only `w3-test-flake-2` merge. The app merge marker was absent, and `git merge codex/m2-m3` fast-forwarded `w3-final-sync-2` from `5d0fa68` to `37850e3` (the main named in the brief). While this lane worked, `codex/m2-m3` advanced to `150b4f3` at 07:59 (it only adds `docs/w10-test-flake.md` and adjusts timing tests in `forge/test/containment.test.ts` and `forge/test/service.test.ts`), so the lane merged again to `150b4f3`. Lanes merged since B1: `w3-thermal-lite` (`62af4b6`), `w3-second-run` (`a6c027a`), `w3-get-started` (`9dc45c0`), `w3-thermal-reset` (`37850e3`) and `w3-test-flake-2` (`150b4f3`). Lane `w3-first-load` is still in review and is not described in any document.

### What the merged lanes prove, and where it is stated

- Thermal sample (design note `docs/w9-thermal-lite.md`; tests `forge/test/thermal-reference.test.ts`, `forge/test/thermal-journey.test.ts`, `forge/test/admin-ui.test.ts:2875-3125`, `forge/test/setup-chain.test.ts:2944-3023`):
  - Create offers `Sterilisation temperature chain (fictional)` beside `Mass chain v3 (recommended)` and `Mass chain (balances, mg)`. `shared/sample-lab.ts:623,627,635,664`; `forge/static/admin.ts:608-616`; `forge/test/admin-ui.test.ts:1215-1217`.
  - A thermal Create stores exactly 13 records including `CAL-PRT-OCT-FAILED`: three instruments, five calibrations and five lots. The sample also holds 25 temperature readings and two ice-point checks. `forge/test/setup-chain.test.ts:2957,3005`; `forge/test/thermal-journey.test.ts:592-596`; `forge/test/thermal-reference.test.ts:262-290`.
  - The Look-back counts and flagged readings agree with the reference calculator: 21 still conform, 4 now fail, none indeterminate, 4 requiring review (AC2-02, AC2-03, AC2-05, AC2-08; ST-2608 2, ST-2609 1, ST-2610 1). The deviation-pinned run has all 25 conforming. `forge/test/thermal-journey.test.ts:573-628`; `forge/test/thermal-reference.test.ts:424-436`; `docs/numbers.md:129-177`.
  - Configure hides the mass-v3-only surfaces when thermal is selected or saved: preview section and both preview buttons, guided setup button with its help and rail, the Start here guide, and the held-sample verification button with its help. Save, Check release workflow, Install release gate, Manual workflow setup and Self-test stay available. `forge/test/admin-ui.test.ts:2875-2896`.
  - Self-test on thermal reads `Reference arithmetic: passed` with `Build reference matched.`, shows no mass-v3 or 71 figure, keeps failed-check detail, and the Workflow protection guidance points to `Install release gate` and contains no guided setup wording. `forge/static/admin.ts:993-1010`; `forge/test/admin-ui.test.ts:2975-3008`.
- Second run (design note `docs/w10-second-run.md`; tests `forge/test/setup-chain.test.ts`):
  - Reset removes mapped sample records and owned events, keeps settings, and leaves standalone customer-notice drafts intact, including human-edited text and withdrawal history. `forge/test/setup-chain.test.ts:3065-3127,3359-3452`; `forge/static/index.html:225-228`.
  - Run guided setup again after Reset reaches four steps Done and `Guided setup ready. Open the failed calibration to begin.`, and Self-test shows `Reference arithmetic: passed` with 71 of 71 reference rows. Self-test does not display the 49 / 8 / 8 counts or 16 needing review; the rerun test reads those separately from the panel snapshot on the regenerated failed calibration (`assertBaselinePanel`, which checks `BASELINE_COUNTS` and 16 flagged results), and `runStandardChain` checks the Workflow protection row reads ready. `forge/test/setup-chain.test.ts:1593-1626,3011-3023,3026-3047,3103-3127`.
  - On a reinstalled site whose space still holds a completed earlier sample with verified earlier-run state and no local mappings, Run guided setup saves settings and stops at Create with `Done, Stopped, Not started, Not started`, zero Jira writes and earlier items unchanged. The alert is `This space holds Containment sample work items from an earlier installation (<count>, for example <KEY>). Delete them or choose an empty software space, then run guided setup again.` The setup-only reinstall has 22 sample items and the hero-run reinstall has 23 including one standalone notice draft that is exempt, so both cases alert with count 22. `forge/src/service.ts:1087-1090,1526-1536`; `forge/test/setup-chain.test.ts:3131-3357,3294-3357`.
  - Without local mappings, Create calls `earlierSampleRefusal` only when `existing.length === 0`. It classifies sample-labeled Jira items: a well-formed standalone notice draft is exempt and never counted; a sample item whose Containment identity cannot be verified is unverified (inspection); a verified record is stateful only with a look-back, containment, event-setup or check-proposal property, the `asfound-held` label, or a release status on a lot, and a verified event item is stateful. The earlier-installation alert appears only when at least one verified item is stateful, and its count and example cover all verified items, not only the stateful ones. With no stateful verified item, unverified items alone or beside only stateless verified items get the inspection alert; only the stateful branch appends the mixed `other sample-labeled work items could not be verified` sentence. A plain instrument record, even with an unrelated third-party property, passes Create. `forge/src/service.ts:1504-1538,1540-1660`; `forge/test/setup-chain.test.ts:3635-4081`.
- Thermal Reset (`docs/w9-thermal-lite.md`, `REPORT-thermal-reset.md`; `forge/test/setup-chain.test.ts:2944-3023`; `forge/test/admin-ui.test.ts:3010-3036`): after Reset the thermal choice stays selected, guided setup stays hidden, Create sends `{ sample: "thermal" }` and recreates the 13 records including `CAL-PRT-OCT-FAILED`; switching explicitly to mass-v3 makes guided setup appear.
- Get started (`forge/manifest.yml:192`; `forge/test/admin-ui.test.ts` and schema note): the `jira:adminPage` titled `Containment` with `useAsConfig: true` now also has `useAsGetStarted: true`. After install the app's Get started link is expected to open the Containment admin page (headed `Lab settings`). That live behavior, and acceptance of both flags on one page by cloud lint and the staging deploy, are pending a live check and are marked as such in the guides and the owner checklist. The fallback route `Manage apps > Containment > Configure` is kept in every step.

### Documents synced

- `docs/release/judge-guide-final.md`: Get started in the quickstart and Configure rows; new thermal section; second-run, early-stop, unverified-item, hidden-controls and thermal-reset rows; every Get started claim marked pending the live check. No brackets.
- `docs/release/judge-guide.md`: the same content with VERIFY LIVE markers on the Get started lines, thermal section, and the pending Get started check in the staging paragraph.
- `docs/release/judge-guide-final-owner-checklist.md`: dropped-marker rows updated and thermal marker row added; Install Test 2 gains rows for the Get started link, the thermal sample and thermal Reset, and the second run on a used site; the cold first open row now starts from Get started; the reinstall row notes the early-stop alert.
- `docs/release/devpost-draft.md`: second sample, running it again, thermal reference cross-check, offline-only receipts, Get started in the judge instructions, live checks still open, citations re-pinned to `150b4f3`, sources 42 to 45 added.
- `docs/release/demo-script.md`, `docs/release/shot-list.md`, `docs/release/bonus-writeups.md`: source pins moved to `150b4f3`; citations to files changed by the merged lanes moved to their current lines (manifest, `jira.ts`, `service.ts`, `admin.ts`, `index.html`, `ui/src/App.tsx`, `shared/sample-lab.ts`).
- `docs/release/readme-proposed-changes.md`: target candidate `150b4f3`; owner-applied README and site guide blocks cover Get started, the thermal sample and what Self-test shows, Reset retaining drafts, and the reinstall early stop. README.md and scripts/verify-site.md were not edited.

### Phase B2 label grep log

The query was `git grep -n -F -e <label> 150b4f3 -- forge/static/admin.ts forge/static/index.html forge/src/service.ts forge/src/setup.ts shared/sample-lab.ts forge/manifest.yml forge/test/thermal-journey.test.ts forge/test/setup-chain.test.ts forge/test/admin-ui.test.ts forge/test/thermal-reference.test.ts` for each line below. Output is reduced to paths and line numbers.

```text
Sterilisation temperature chain (fictional) | shared/sample-lab.ts:623; forge/test/thermal-journey.test.ts:770; forge/test/thermal-reference.test.ts:264
Mass chain (balances, mg) | shared/sample-lab.ts:627
Mass chain v3 (recommended) | forge/test/admin-ui.test.ts:1215
Create sample lab | forge/static/index.html:216; forge/static/admin.ts:302; forge/test/admin-ui.test.ts:375
Open failed calibration | forge/static/admin.ts:301; forge/static/index.html:219
CAL-PRT-OCT-FAILED | shared/sample-lab.ts:646; forge/test/setup-chain.test.ts:3005
Reference arithmetic: passed | forge/test/admin-ui.test.ts:1343,2997; forge/test/setup-chain.test.ts:1602,3125
Build reference matched. | forge/static/admin.ts:997
Run guided setup | forge/static/index.html:182; forge/static/admin.ts:1334
Preview the investigation | forge/static/index.html:21,33
Preview the correction | forge/static/index.html:40
Verify on held sample lot | forge/static/index.html:372
Step-by-step guide (8 steps) | forge/static/index.html:246
Manual workflow setup | forge/static/index.html:375
Save settings | forge/static/index.html:173
Check release workflow | forge/static/index.html:174
Install release gate | forge/static/index.html:369; forge/static/admin.ts:1009
Self-test | forge/src/setup.ts:144
Reset sample lab | forge/static/index.html:224; forge/src/service.ts:1075
Sample lab reset. Settings retained. | forge/src/service.ts:1483
Guided setup ready. Open the failed calibration to begin. | forge/static/admin.ts:958
This space holds Containment sample work items from an earlier installation ( | forge/src/service.ts:1528
Delete them or choose an empty software space, then run guided setup again. | forge/src/service.ts:1528
Use Install release gate | forge/static/admin.ts:1009
Lab settings | forge/static/index.html:6,12
useAsGetStarted: true | forge/manifest.yml:192
Customer-notice drafts are retained for human review. | forge/static/index.html:227
Reference arithmetic | forge/src/setup.ts:128
needs attention | forge/static/admin.ts:994
Workflow protection is unverified. | forge/src/setup.ts:320
```

- `Mass chain v3 (recommended)` is composed in `forge/static/admin.ts:611-614` from the sample name at `shared/sample-lab.ts:635`; the fixture assertion is `forge/test/admin-ui.test.ts:1215`.
- `Reference arithmetic: passed` is composed in `forge/static/admin.ts:993-994` from the check name at `forge/src/setup.ts:128` and the passed branch; `Build reference matched.` replaces the success message at `forge/static/admin.ts:996-997` when guided setup is hidden on a non-mass-v3 site.
- `Use Install release gate` is the replacement made at `forge/static/admin.ts:1009`; the thermal Self-test test asserts the row and gate status match unverified and Install release gate and do not contain guided setup (`forge/test/admin-ui.test.ts:3005-3007`).
- `Sample lab reset. Settings retained.` is the Reset status returned at `forge/src/service.ts:1483` and asserted at `forge/test/setup-chain.test.ts:2940`.
- The two unverified-item sentences are template strings at `forge/src/service.ts:1530-1531` and `:1535`; the test helpers that build the exact expected messages are `forge/test/setup-chain.test.ts:2509-2517`.
- `Configure` is a Jira entry name cited from `forge/src/index.ts:75` and `forge/static/index.html:251`; `Get started` is Jira's own link label for `useAsGetStarted` and does not exist in app source. The admin page heading `Lab settings` is `forge/static/index.html:12`.

## Phase B2 fix

Source: branch `w3-final-sync-2` on top of the phase B2 merge `6f63820`. The merged `codex/m2-m3` commit is `ebb2398`. Against the Phase B2 pin `150b4f3`, the only differences are two rehearsal anchors in `scripts/judge-rehearsal/rehearsal.test.mjs` and `scripts/judge-rehearsal/selectors.mjs`; `forge/`, `shared/` and all line citations logged above are unchanged. Documentation only; README.md, scripts/verify-site.md, code and manifest.yml were not edited.

### What changed, by finding

- FS2-B2-1 (thermal selection): both judge guides, the owner checklist and the proposed README and site guide now say that on a fresh site the space and required fields are selected and **Save settings** clicked before the **Sample** picker becomes available, that thermal needs an empty configured sample space or a reset disposable sample, that after Reset the thermal sample stays selected and **Create sample lab** recreates it, that **Run guided setup** is for mass-v3 only, and that after thermal recreation **Reset sample lab** must run again before **Mass chain v3 (recommended)** can be selected. The Devpost testing instructions and the working guide's hidden-controls row follow the same rule.
- FS2-B2-2 (Self-test expectations): the second-run row in both guides, the owner checklist and the Phase B2 note above now expect **Self-test** to show **Reference arithmetic: passed** with 71 of 71 reference rows and **Workflow protection: ready**, and the 49 / 8 / 8 counts with 16 needing review in the regenerated failed calibration's **Look-back**. The rerun test checks the reference row in Self-test and reads the counts separately from `panelSnapshot` (`assertBaselinePanel`); `runStandardChain` checks the Workflow protection row reads ready.
- FS2-B2-3 (reinstall refusal trigger): the two reinstall rows in both guides, the owner checklist reinstall row, the proposed README and site guide, the Devpost draft and the Phase B2 notes now state that, without local mappings, the earlier-installation alert needs at least one verified sample work item with earlier-run state (a look-back, containment, check-proposal or event-setup property, a verified event record, the hold marker, or a lot in the release status). Verified items without that state pass, and standalone notice drafts are exempt. Unverified items alone or beside only stateless verified items get the inspection alert with no deletion advice; only the stateful branch appends the mixed `other sample-labeled work items could not be verified` sentence. Deletion advice is limited to the verified items counted by the alert.
- FS2-B2-4 (cold first open steps): the checklist cold first open row now checks the `Lab settings` heading, follows `judge-guide-final.md` line 8 to complete mass-v3 **Run guided setup**, then chooses **Open failed calibration <KEY>** and starts timing when opening **Look-back**. The guides and checklist use the same `Open failed calibration <KEY>` suffix for the thermal button.
- FS2-B2-5 (label citation): the Phase B2 grep log above now cites `forge/test/admin-ui.test.ts:375` for `Create sample lab` instead of `:1934`, which asserts `Run guided setup`.

### Phase B2 fix label grep log

Query `git grep -n -F -e <label> HEAD -- forge/static/admin.ts forge/static/index.html forge/src/setup.ts forge/src/service.ts forge/src/index.ts forge/test/admin-ui.test.ts forge/test/setup-chain.test.ts` for each line below. Output is reduced to paths and line numbers.

```text
Save settings | forge/static/index.html:173
Sample | forge/static/index.html:209
Sample lab | forge/static/index.html:204
Reset sample lab | forge/static/index.html:224,239
Open failed calibration | forge/static/index.html:219; forge/static/admin.ts:301
Create sample lab | forge/static/index.html:216; forge/static/admin.ts:302; forge/test/admin-ui.test.ts:375
Reference arithmetic | forge/src/setup.ts:128
Workflow protection | forge/src/setup.ts:167,315; forge/static/admin.ts:1011
Look-back | forge/static/index.html:259
```

- `Open failed calibration <KEY>` is assembled at `forge/static/admin.ts:301` as `` `Open failed calibration ${state.failure.key}` `` from the failure issue key at `forge/src/index.ts:314-316`; `forge/test/admin-ui.test.ts:1932` asserts `Open failed calibration DEMO-4`. The template adds a space and the Jira key after the static label at `forge/static/index.html:219`.
- `Reference arithmetic: passed` is composed at `forge/static/admin.ts:994` from the name at `forge/src/setup.ts:128`. `Workflow protection: ready` is composed at `forge/static/admin.ts:1015` from the name at `forge/src/setup.ts:167,315`. Assertions: `forge/test/setup-chain.test.ts:1602-1605,1622,3125-3126`.
- Picker and setup gating: `sampleStarted` at `forge/static/admin.ts:158-160`; `sampleChoice.disabled = busy || !state?.settings || started` at `:187`; `create.disabled` requires saved settings at `:188-195`; the ready or started thermal sample keeps the picker disabled (`forge/test/admin-ui.test.ts:2951-2960`); Reset re-enables it (`forge/test/setup-chain.test.ts:2986-2987`); a reset thermal site still hides guided setup and sends `{ sample: "thermal" }` on Create (`forge/test/setup-chain.test.ts:2946-3007`); after Reset, choosing `Mass chain v3 (recommended)` instead reveals guided setup and runs it (`forge/test/setup-chain.test.ts:2989-2994`); `Run guided setup` is hidden when the active sample is not mass-v3 (`forge/static/admin.ts:163-166,554`); guided setup stops on a non-mass-v3 sample at `forge/static/admin.ts:917-920`.
- `Open failed calibration` is hidden until a failure key exists at `forge/static/admin.ts:299-301`; a fresh installation has `failure: null` at `forge/src/index.ts:207-223`.
- Reinstall classification and messages: `forge/src/service.ts:1087-1090,1504-1538,1540-1660`. Covered by `forge/test/setup-chain.test.ts:3131-3357` (retained completed setups), `:3635-3661` (containment property and held marker refused), `:3662-3675` (verified lot in a release status refused), `:3676-3700` (plain record and unrelated third-party property allowed), `:3701-3733` (inspection-only for label-only, label-only with third-party property, and malformed record), `:3734-3757` (count and mixed note), `:3758-3771` (standalone withdrawn notice exempt), `:3823-3900` (lone held label, invalid event time and conflicting event identity give inspection or mixed cases), and `:3931-4081` (verified, swapped, duplicated, isolated and recovered events).
- `forge/test/admin-ui.test.ts:1934` asserts `Run guided setup`, not `Create sample lab`; the literal `Create sample lab` in that file is at `:375`.

## Phase B3

Source pin: `22b7c92`, the `codex/m2-m3` head. `app/.git/MERGE_HEAD` was absent; `git merge codex/m2-m3` fast-forwarded `w3-final-sync-2` from `fd8de4c` to `22b7c92`. The merged code includes `w3-first-load` (`8045e84`, with the `62abf74` provenance follow-up). Documentation only; no code, manifest, `README.md` or `scripts/verify-site.md` edit.

### What the first-load lane proves, and where it is stated

- Slow first open: `forge/ui/src/App.tsx:235-242` sets one 8 s mount timer. After 8 s with no data for a still-pending ordinary load (including platform backoff) the status paragraph reads `Still loading. The first open after install or an update can take up to 30 seconds.` Backoff and automatic retries do not reset it; `Loading Look-back…`, `Loading lab…` and `Updating evidence…` are the earlier status strings (`:216,219,230`). It clears on data, terminal failure or unmount, and cold storage recovery cancels the timer at `:609` and shows its own storage message and `Retrying in N s…` countdown at `:651-667`. Tests: `forge/ui/test/first-load.test.tsx:421-447` (appears at 8 s and clears on data), `:535-571` (appears during platform backoff for panel and Lab), `:635-679` (survives a mixed lease and platform retry sequence), `:681-719` (terminal failure clears it), `forge/ui/test/components.test.tsx:3323-3377` (storage recovery countdown runs through seconds 8 and 9 without the slow line).
- Automatic read retry only: `forge/ui/src/App.tsx:549-583` retries a `PlatformReplyError` for `panelSnapshot` and `labSnapshot` at most three attempts in total (2 s then 4 s) and clears the alert while it waits. Writes never take that path. A resolved `ok: false` reply keeps its text and stops immediately, unless it is the Look-back panel busy lease reply `Lab setup or another operation is running; retry shortly.`, which retries at 2, 4 and 8 seconds up to four attempts in total; the platform and busy retries share one counter. A `pending: "storage"` reply enters cold storage recovery instead. Tests: `forge/ui/test/first-load.test.tsx:294-324` (one rejection recovers through `Updating evidence…` with no alert), `:326-352` (three attempts then the fixed read sentence, no further call in 20 s), `:354-384` (rejected `holdLot` shows the fixed write sentence and never retries), `:386-416` (Lab first open), `:449-473` (malformed reply retries three times), `:576-601` (resolved refusal carrying the read sentence stops immediately), `:635-679` (busy lease then platform retry, then pending), `:681-719` (shared counter stops the mixed sequence at three calls), `forge/ui/test/components.test.tsx:3384-3447` (busy retry at 2, 4 and 8 seconds).
- Fixed sentences: client read and action sentences for rejected or malformed bridge replies at `forge/ui/src/platform-reply.ts:1-4`, chosen in `forge/ui/src/bridge.ts:39-78` (`READ_REQUEST` at `:28`); server sentence for unexpected errors handled on the server at `forge/src/reply-sanitizer.ts:65-78`, with only a fixed class label from `diagnosticLabel` (`:36-63`). Tests: `forge/test/error-surface.test.ts:708-736` (built-in engine classes), `:738-775` (Forge SQL and API classes), `:1356-1393` (listed deliberate messages unchanged), `:1681-1744` (source-enumerated deliberate engine and setup messages unchanged); `forge/ui/test/bridge.test.ts:155-243` (read and action mapping, malformed replies, verbatim resolved refusals) and `forge/ui/test/first-load.test.tsx:326-384,449-500` (the UI distinction).
- Cold-load cost: pinned at `forge/test/error-surface.test.ts:778-800` for one cold production-configured `panelSnapshot`: 56 SQL statements, 0 DDL, 28 Jira requests (13 as the app, 15 as the user). The read-wave test `:807-854` records 11 mapped reads, the panel issue first and then waves of 6 and 4.
- Judge-facing docs state only these offline facts and mark the live first open as pending. Residual risks remain only in `docs/w10-first-load.md`.

### Documents synced

- `docs/release/judge-guide-final.md`: new "The first open" section; the `Updating evidence…` row now covers both the three-attempt read retry and the four-attempt lease retry; four new "If you see X" rows for the slow-load line, read sentence, write sentence and fixed unexpected-reply sentence. No bracket markers.
- `docs/release/judge-guide.md`: the same section and rows with VERIFY LIVE markers mapped to checklist row 10; the staging evidence paragraph notes the pending first-open check on candidate 11. Five new marker lines.
- `docs/release/judge-guide-final-owner-checklist.md`: five matching dropped-marker rows (17 VERIFY LIVE rows against 17 marker lines in the working copy head); Install Test 2 row for the first open after the candidate 11 deploy (timed Look-back, heading, counts, comparison against 56 SQL and 28 Jira requests, 13 app and 15 user), row for the slow-load line if the first open exceeds 8 s, and row for no raw error text anywhere during the walkthrough.
- `docs/release/devpost-draft.md`: "First open and error wording" paragraph; testing-instruction note; pending live first-open check and offline-only first-load bullet; source 46 and citations re-pinned to `22b7c92`; citations to the guide, `Impact.tsx`, `containment.ts`, `service.ts`, `admin-ui.test.ts` and `setup-chain.test.ts` re-mapped to `22b7c92` lines.
- `docs/release/readme-proposed-changes.md`: target candidate `22b7c92`; README and site-guide blocks gain the first-open behavior, fixed sentences and cold-load pin; release maintainer checks gain the candidate 11 first-open, slow-load and raw-error check.
- `docs/release/demo-script.md`, `docs/release/shot-list.md`, `docs/release/bonus-writeups.md`: pins moved to `22b7c92`; citations to changed files and to the edited judge guide and proposed replacements re-mapped.
- `docs/release/checklist.md` was not edited. Its 1441-pass entries are dated offline receipts at their artifact commits, not current counts. Measured in this phase: Forge 2224 passed, bench-bridge 20 passed, judge rehearsal 35 passed.

### Phase B3 label grep log

The query was `git grep -n -F -e <label> 22b7c92 -- forge/ui/src forge/ui/test forge/src forge/test forge/static shared` for each line below. Output is reduced to source definitions and representative test pins.

```text
Still loading. The first open after install or an update can take up to 30 seconds. | forge/ui/src/App.tsx:239; forge/ui/test/first-load.test.tsx:292
Forge did not return a reply. This can happen on the first open after install or an update. | forge/ui/src/platform-reply.ts:2; forge/ui/test/first-load.test.tsx:288; forge/ui/test/bridge.test.ts:57
Forge did not confirm this action. Refresh to see whether it finished before trying again. | forge/ui/src/platform-reply.ts:4; forge/ui/test/first-load.test.tsx:290; forge/ui/test/bridge.test.ts:59
Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test. | forge/src/reply-sanitizer.ts:66; forge/test/containment.test.ts:4
Containment stopped on an unexpected reply from Jira or storage ( | forge/src/reply-sanitizer.ts:73
Release requirements are outstanding. | forge/src/containment.ts:75
Loading Look-back… | forge/ui/src/App.tsx:216
Loading lab… | forge/ui/src/App.tsx:219
Updating evidence… | forge/ui/src/App.tsx:230
Retry | forge/ui/src/App.tsx:1304
```

- The fixed sentence with a label is composed at `forge/src/reply-sanitizer.ts:73` from `diagnosticLabel` cases such as `TypeError` at `:37` and `ForgeSQLAPIError` at `:45`; `forge/test/error-surface.test.ts:540-542` builds the expected labelled sentence and `:708-775` asserts the engine and SQL/API classes.
- `Release requirements are outstanding.` is the first sentence of `RELEASE_APPROVAL_REQUIRED` at `forge/src/containment.ts:75`.
- `Look-back: REF-100G` is composed at `forge/ui/src/Panel.tsx:1115` from the fixture instrument id; rendered assertions include `forge/ui/test/components.test.tsx:236`.
- `Open failed calibration <KEY>` remains composed at `forge/static/admin.ts:324`, where `openFailure.textContent` is set from `state.failure.key`; the button label is at `forge/static/index.html:219`, and `forge/test/admin-ui.test.ts:1935` asserts `Open failed calibration DEMO-4`.

### Locked gates

One run under this lane's own `gate.lock`, created with `mkdir` at 2026-12-20T08:48:54+01:00 with owner `lane=final-sync-2-b3 pid=497653 time=2026-12-20T08:48:54+01:00`; the owner file and lock directory were removed after the checks.

| Check | Result |
| --- | --- |
| NOTICE | Pass. 143 Forge and 9 bench-bridge runtime entries plus 3 browser helper packages; 84 retained texts. |
| Submission check in the checkout | Expected exit 1. 34 files, 64 errors: README.md 43 and scripts/verify-site.md 21; 131 warnings, 13 quoted findings suppressed. No other file has an error. |
| Submission check with readme-proposed-changes applied in a private scratch copy | Exit 0. 34 files, 0 errors, 150 warnings, 13 quoted findings suppressed. Scratch removed. |
| Judge rehearsal | Pass. 35 passed, 0 failed, 0 cancelled, 0 skipped. |
| Forge tests (`cd forge && npm test`) | Pass. 2224 passed, 0 failed, 0 cancelled, 0 skipped. |
| Bench-bridge tests | Pass. 20 passed, 0 failed. |

Raw gate logs are in `codex-runs/w2/final-sync-2-b3-*.log`. No push, deploy, submission or live check was performed.

## Phase B3 fix

Source: branch `w3-final-sync-2` on top of the phase B3 commit `333ce97`; app source, tests, static assets, manifest and shared code are unchanged from the source pin `22b7c92`, so every source citation above still applies. Documentation only: `docs/release/judge-guide-final.md`, `docs/release/judge-guide.md`, `docs/release/judge-guide-final-owner-checklist.md`, `docs/release/devpost-draft.md`, `docs/release/readme-proposed-changes.md` and this note. `README.md`, `scripts/verify-site.md`, code and `manifest.yml` were not edited. No live check was run; live-only results and counts stay pending the owner live check.

### What changed, by finding

- FS2-B3-1 (retry guidance): both judge guides now tell readers to wait while the status reads `Updating evidence…` and click **Retry** once the read alert appears. The owner checklist asks the owner to observe and record the alert. The Devpost draft and both proposed replacement blocks describe the automatic read retries; their quoted **Retry** instruction concerns the server error sentence. The three-attempt rule (2 and 4 seconds apart) is limited to rejected or malformed `panelSnapshot` and `labSnapshot` replies, which clear the alert and show `Updating evidence…` while retrying (`forge/ui/src/App.tsx:549-583`). An ordinary resolved refusal stops at once and keeps its own text, even when that text equals the read sentence. On the Look-back panel a resolved busy lease reply `Lab setup or another operation is running; retry shortly.` retries at 2, 4 and 8 seconds, up to four attempts in total, sharing one retry counter with the rejected-reply retry (`App.tsx:44-47,550-572`). A `pending: "storage"` reply enters cold storage recovery. Tests: `forge/ui/test/first-load.test.tsx:294-324,326-352,354-384,386-416,449-473,576-601,635-719`; `forge/ui/test/components.test.tsx:3384-3447`.
- FS2-B3-2 (slow-load timing): the judge guides, owner checklist, Devpost draft, both proposed blocks and maintainer checks now start the 8-second timer when the Look-back panel or Lab page mounts with no data (`forge/ui/src/App.tsx:235-242`), expect the exact line only for a still-pending ordinary load including platform backoff, and stop on content or a terminal error. Cold storage recovery cancels the timer at `:609` and shows the storage preparation message, with a `Retrying in N s…` countdown while Forge SQL cools down (`:651-667`); terminal failure clears the line (`forge/ui/test/first-load.test.tsx:681-719`; `forge/ui/test/components.test.tsx:3323-3377`). The checklist keeps click-to-content timing separate from observing the mounted panel from its loading status, records storage preparation separately, and treats a wait that ends before 8 seconds as the slow path unobserved.
- FS2-B3-3 (live log counts): checklist row 33 and the maintainer check in `docs/release/readme-proposed-changes.md` now record the installed build, elapsed time and rendered results live, and keep the 56 SQL statement and 28 Jira request comparison offline. In `forge/test/error-surface.test.ts:91-100,137-159,468-483,778-800` those counts come from the offline fake SQL adapter and Jira transport; production `forge/src` logging is error-only and has no demonstrated per-invocation entry giving both totals for a successful `panelSnapshot`, so no live count is asserted.
- FS2-B3-4 (error wording): the Containment sentence is scoped to unexpected errors handled on the server (`forge/src/reply-sanitizer.ts:65-78,92-103`). Both judge guides, both proposed blocks and the Devpost text and instructions now give the exact client read sentence `Forge did not return a reply. This can happen on the first open after install or an update.` and, for ordinary actions, the action sentence `Forge did not confirm this action. Refresh to see whether it finished before trying again.` for replies that Forge rejects or returns malformed (`forge/ui/src/platform-reply.ts:1-4`; `forge/ui/src/bridge.ts:28,39-78`). The measurement import exception and corrected wording are recorded under Phase B3 fix 2 below. Deliberate refusal text is preserved. Tests: `forge/ui/test/first-load.test.tsx:326-384,449-500`; `forge/ui/test/bridge.test.ts:155-243`.
- FS2-B3-5 (stale citation): the Phase B3 grep log now cites `forge/static/admin.ts:324` for the `Open failed calibration <KEY>` text set from `state.failure.key`, with the button label at `forge/static/index.html:219`; at `22b7c92`, `:301` is reset progress, and `forge/test/admin-ui.test.ts:1935` asserts `Open failed calibration DEMO-4`.

### Phase B3 fix label grep log

Query `git grep -n -F -e <label> 22b7c92 -- forge/ui/src forge/ui/test forge/src forge/test forge/static shared` for each line below. Output is reduced to source definitions and representative test pins.

```text
Lab setup or another operation is running; retry shortly. | forge/ui/src/App.tsx:45; forge/src/index.ts:635; forge/ui/test/first-load.test.tsx:647
Retrying in | forge/ui/src/App.tsx:653; forge/static/admin.ts:536
Still loading. The first open after install or an update can take up to 30 seconds. | forge/ui/src/App.tsx:239; forge/ui/test/first-load.test.tsx:292
Loading Look-back… | forge/ui/src/App.tsx:216; forge/ui/test/first-load.test.tsx:432
Updating evidence… | forge/ui/src/App.tsx:230; forge/ui/test/first-load.test.tsx:311
Retry | forge/ui/src/App.tsx:1304
Forge did not return a reply. This can happen on the first open after install or an update. | forge/ui/src/platform-reply.ts:2; forge/ui/test/first-load.test.tsx:288; forge/ui/test/bridge.test.ts:57
Forge did not confirm this action. Refresh to see whether it finished before trying again. | forge/ui/src/platform-reply.ts:4; forge/ui/test/first-load.test.tsx:290; forge/ui/test/bridge.test.ts:59
Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test. | forge/src/reply-sanitizer.ts:66; forge/test/containment.test.ts:4
Containment stopped on an unexpected reply from Jira or storage ( | forge/src/reply-sanitizer.ts:73
Release requirements are outstanding. | forge/src/containment.ts:75
Open failed calibration | forge/static/admin.ts:324; forge/static/index.html:219; forge/test/admin-ui.test.ts:1935
```

- `forge/ui/test/first-load.test.tsx:311` asserts `Updating evidence…` during the first rejected read; `:432` asserts `Loading Look-back…` before the slow-load line.
- `forge/ui/src/App.tsx:45` holds `PANEL_BUSY_RETRY_MESSAGE`; `forge/src/index.ts:635` lists the same fixed text as a deliberate validator message.
- `forge/ui/test/first-load.test.tsx:647` builds a resolved `ok: false` busy reply carrying the exact text; the mixed sequence in `:635-679` shows `Updating evidence…` after it and the slow line at 8 seconds.
- `forge/test/admin-ui.test.ts:1935` asserts `Open failed calibration DEMO-4`; `forge/static/admin.ts:324` sets `openFailure.textContent` from the failure key.
- Production logging check: `git grep -n "console\." 22b7c92 -- forge/src` (excluding generated output) returns only `console.error` sites in `containment.ts:1427`, `index.ts:1546` and `service.ts:3272,3345,3362,3467,3488,3518,3532,4074`; none logs SQL or Jira request totals for a successful `panelSnapshot`.

### Locked gates

One run under this lane's own `gate.lock`, created with `mkdir` at 2026-12-20T09:08:31+01:00 with owner `lane=final-sync-2-b3fix pid=504803 time=2026-12-20T09:08:31+01:00`; the owner file and lock directory were removed after the checks.

| Check | Result |
| --- | --- |
| NOTICE | Pass. 143 Forge and 9 bench-bridge runtime entries plus 3 browser helper packages; 84 retained texts. |
| Submission check in the checkout | Expected exit 1. 34 files, 64 errors: README.md 43 and scripts/verify-site.md 21; 131 warnings, 13 quoted findings suppressed. No other file has an error. |
| Submission check with readme-proposed-changes applied in a private scratch copy | Exit 0. 34 files, 0 errors, 150 warnings, 13 quoted findings suppressed. Scratch removed. |
| Judge rehearsal | Pass. 35 passed, 0 failed, 0 cancelled, 0 skipped. |
| Forge tests (`cd forge && npm test`) | Pass. 2224 passed, 0 failed, 0 cancelled, 0 skipped. |

Raw gate logs are in `codex-runs/w2/final-sync-2-b3fix-notice.log`, `final-sync-2-b3fix-submission.log`, `final-sync-2-b3fix-scratch.log`, `final-sync-2-b3fix-rehearsal.log` and `final-sync-2-b3fix-forge.log`. No push, deploy, submission or live check was performed.

## Phase B3 fix 2

Source: branch `w3-final-sync-2` on top of the phase B3 fix commit `8a5b063`; app source, tests, static assets, manifest and shared code are unchanged from the source pin `22b7c92`, so every source and test citation above still applies. Documentation only: `docs/release/judge-guide-final.md`, `docs/release/judge-guide.md`, `docs/release/devpost-draft.md`, `docs/release/readme-proposed-changes.md` and this note. `README.md`, `scripts/verify-site.md`, code and `manifest.yml` were not edited. No live check was run.

### What changed, by finding

- FS2-B3-4 (measurement import wording): the generic action sentence `Forge did not confirm this action. Refresh to see whether it finished before trying again.` is now scoped to ordinary actions such as `holdLot` in both judge guides (first-open paragraph at line 24, and the unexpected-reply row at line 45 in `judge-guide-final.md` and line 49 in `judge-guide.md`), the Devpost draft (lines 109, 184 and 236) and both proposed replacement blocks (`readme-proposed-changes.md` lines 63 and 115). A measurement import (**Import 2 measurements**) is described separately: a rejected or malformed `saveMeasurements` reply becomes `MeasurementSaveOutcomeUnknown` in `forge/ui/src/bridge.ts:40,57-68`, shows `Measurement save could not be confirmed. Check the current lab before importing again.` at `forge/ui/src/App.tsx:808`, and the Lab rereads itself automatically at `forge/ui/src/App.tsx:813` without repeating the import. Tests: `forge/ui/test/bridge.test.ts:100-110,207-230`; `forge/ui/test/components.test.tsx:2082-2108` (a lost reply after commit reconciles by reading the Lab and never repeats the import); `forge/ui/test/first-load.test.tsx:354-384` (a rejected `holdLot` shows the fixed write sentence and invoke is called once).
- FS2-B3-6 (fix summary): the FS2-B3-1 bullet above now attributes the explicit wait and click **Retry** instructions to the two judge guides only. It records that the owner checklist asks the owner to observe and record the alert, and that the Devpost draft and both proposed replacement blocks describe the automatic read retries while their quoted **Retry** instruction concerns the server error sentence.

### Phase B3 fix 2 label grep log

Query `git grep -n -F -e <label> 22b7c92 -- forge/ui/src forge/ui/test forge/src forge/test forge/static shared` for each line below. Output is reduced to source definitions and representative test pins.

```text
Measurement save could not be confirmed. Check the current lab before importing again. | forge/ui/src/App.tsx:808; forge/ui/test/components.test.tsx:2101
holdLot | forge/ui/src/App.tsx:865,880,966,976,1198; forge/ui/src/Panel.tsx:43,49,1609,1798; forge/ui/test/bridge.test.ts:178,217; forge/ui/test/first-load.test.tsx:354
Forge did not confirm this action. Refresh to see whether it finished before trying again. | forge/ui/src/platform-reply.ts:4; forge/ui/test/first-load.test.tsx:290; forge/ui/test/bridge.test.ts:59,187
```

- `Measurement save could not be confirmed. Check the current lab before importing again.` is the unknown-outcome status line at `forge/ui/src/App.tsx:808`; `forge/ui/test/components.test.tsx:2101` matches the first sentence. `forge/ui/src/client.ts:5` carries the shorter `Measurement save could not be confirmed.` error message.
- `holdLot` is an action name at `forge/ui/src/Panel.tsx:43,49` and `forge/ui/src/App.tsx:865,880,966,976,1198`. `forge/ui/test/bridge.test.ts:217-230` checks that a malformed reply to `holdLot` maps to the action sentence while `saveMeasurements` maps to `MeasurementSaveOutcomeUnknown`.
- **Import 2 measurements** is composed at `forge/ui/src/Lab.tsx:1007` as `Import {preview.length} measurements`, which renders `Import 2 measurements` for the two-row corrected export; the rendered button is asserted at `forge/ui/test/components.test.tsx:2100` and `forge/ui/test/amend.test.tsx:720`.

### Locked gates

The three required gates ran under this lane's own `gate.lock`, created with `mkdir` at 2026-12-20T09:16:46+01:00 with owner `lane=final-sync-2-b3fix2 pid=507542 time=2026-12-20T09:16:46+01:00`; the owner file and lock directory were removed after the checks. A second lock for the optional scratch and publish-mode checks was created at 2026-12-20T09:17:41+01:00 with owner `lane=final-sync-2-b3fix2 pid=507946 time=2026-12-20T09:17:41+01:00` and removed the same way. An attempt at 09:17:17 found the lock held by another lane and did not touch it.

| Check | Result |
| --- | --- |
| NOTICE | Pass. 143 Forge and 9 bench-bridge runtime entries plus 3 browser helper packages; 84 retained texts. |
| Submission check in the checkout | Expected exit 1. 34 files, 64 errors: README.md 43 and scripts/verify-site.md 21. No other file has an error. 131 warnings, 13 quoted findings suppressed. |
| Judge rehearsal | Pass. 35 passed, 0 failed, 0 cancelled, 0 skipped. |
| Submission check with readme-proposed-changes applied in a private scratch copy | Exit 0. 34 files, 0 errors, 150 warnings, 13 quoted findings suppressed. Scratch removed. |
| Final judge guide, publish mode | Exit 0. Zero errors and warnings. |

Raw gate logs are in `codex-runs/w2/final-sync-2-b3fix2-notice.log`, `final-sync-2-b3fix2-submission.log`, `final-sync-2-b3fix2-rehearsal.log`, `final-sync-2-b3fix2-scratch.log` and `final-sync-2-b3fix2-publish.log`. No push, deploy, submission or live check was performed.
