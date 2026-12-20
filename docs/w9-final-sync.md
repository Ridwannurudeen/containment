# w9-final-sync design note

Lane `final-sync`, branch `w3-final-sync`, worktree `app-w3-final-sync`, base `ce1163a` (merged `codex/m2-m3` head at lane start). Local only. This note is committed before any doc or test change.

## Goal

One pass after the last code merge so every judge-facing line matches the build being judged. The sync covers the five drift items proven at `aa4a728` plus the merged copy from lanes 1 and 3, the gallery files from lane 2, and a refreshed owner handout.

## Scope

Changed files:

- `docs/release/judge-guide.md`: working copy with markers, synced with the status-list message, the step-4 sentence, staging candidates 3 to 9, the built step-4 wording and the empty Lab path.
- `docs/release/judge-guide-final.md`: new marker-free judge copy of the quickstart and the "If you see X, do Y" table, with a side table mapping every dropped marker to its checklist row.
- `docs/release/devpost-draft.md`: re-pinned to the final head, gallery files in the thumbnail row, synced copy.
- `docs/release/bonus-writeups.md`: re-pinned to the final head, every cited line re-checked.
- `docs/release/demo-script.md`: D9 facts corrected, refusal citation re-pinned, step-4 wording quoted in B6 and B7, all citations re-pinned.
- `docs/release/shot-list.md`: step-4 wording quoted, all citations re-pinned.
- `docs/release/readme-proposed-changes.md`: refreshed for the owner.
- `scripts/submission-facts.json`: citation line pins refreshed; step-4 sentence and new copy facts added for the truth checks.
- `forge/test/submission-truth.test.ts`: pins for the new final guide, the step-4 wording and the refreshed facts.
- `docs/w9-final-sync.md`: this note with the label grep log.

Untouched: `README.md`, `scripts/verify-site.md`, `forge/src`, `forge/ui`, `forge/static`, `shared`, `forge/manifest.yml`, `docs/numbers.md`, the marked draft's working role.

## Drift table

| # | Drift at `aa4a728` | Resolution |
| --- | --- | --- |
| 1 | `demo-script.md` D9 said the panel never shows 71. `Panel.tsx` renders `{n} measurements, {n} in scope.` | D9 facts corrected to the rendered line and current source line; narration choice left to the owner as decision 5. |
| 2 | `demo-script.md` refusal citation pointed at `forge/src/index.ts:1490`. | Re-cited to the line that returns the refusal in the merged source. |
| 3 | `devpost-draft.md`, `bonus-writeups.md`, `demo-script.md` and `shot-list.md` pinned to `ae8a7a1`. | Every pin moved to the lane head `ce1163a`; every citation line re-checked against that tree. |
| 4 | Judge quickstart carried `[VERIFY LIVE]` and staging-receipt notes. | `judge-guide-final.md` gives judges a marker-free quickstart and troubleshooting table; each dropped marker is listed in a side table with its checklist row. The marked draft stays as the working copy. |
| 5 | Copy from lanes 1, 3 and 5 not synced. | Lane 1 status-list message, lane 3 step-4 sentence and empty Lab path, lane 2 gallery files, and staging candidates 3 to 9 are synced. Thermal is not merged and is not described. |

## Rules

- No em or en dashes, no AI attribution, no private identifiers (install links, ARIs, cloudIds, site names, account ids, emails, personal domain).
- No `codex-runs/` paths in judge-facing docs.
- The gate-by-id lane is in review and is not described.
- Labels named in docs are grepped against the merged source; the log is appended below after the edits.

## Acceptance plan

- Repin script checks every cited file and line in the five docs and in `scripts/submission-facts.json`.
- Label grep log lists each UI label quoted in the five docs and the source line that holds it.
- `node scripts/check-submission.mjs`: errors only in `README.md` and `scripts/verify-site.md`.
- `forge/test/submission-truth.test.ts` green, including new pins for `judge-guide-final.md`.
- `judge-guide-final.md` has no bracket markers and its quickstart fits one screen.
- A scratch copy of the repository with the README and site-guide blocks applied passes `check-submission` with exit 0.
- Gates under the lane lock: forge build, manifest, UI budget, forge tests; bench-bridge tests; notice check; submission check.


## Repin and copy sync result

Pins moved from `ae8a7a1` to the merged lane head `ce1163a` (20 Dec 2026) in `devpost-draft.md`, `bonus-writeups.md`, `demo-script.md` and `shot-list.md`. Every inline `file:line` citation and every source-list entry in those docs was re-read against `ce1163a` with a parser that extracted each backticked citation. The only unresolved file name is the external story-draft reference (`DRAFT-story-v3-reviewed.md`, three citations), which sits outside the app repository as the docs state. All other cited files exist and all cited lines are inside the file.

Changed citations in `demo-script.md` and `devpost-draft.md` include:

- `forge/src/jira.ts`: work-item summary format `794` to `945`; draft notice `1078` to `1259`; withdrawal label `1036` to `1196`.
- `forge/src/index.ts`: refusal return `1490` to `1480`; catch-path message `1516` to `1506`.
- `forge/ui/src/Lab.tsx`: Load corrected export `935` to `939`; Preview import `944` to `948`; heading template `971` to `975`; import button `1003` to `1007`.
- `forge/ui/src/Amendment.tsx`: Saved evidence vs Proposed evidence `374` to `421`; Preview a reading exchange `733` to `781`; Compare all three outcomes side by side `747` to `795`; outcome headings `470-472` to `518-520`; Totals after exchange `556` to `604`; Read-only line `608` to `656`; presets `760` to `808`; filters `857-870` to `905-921`; SwapAtlas `896-1000` to `944-1136`; explorer heading `962` to `1010`; filter label `870` to `918`.
- `forge/ui/src/App.tsx`: Return to failed calibration `1347` to `1349`.
- `docs/release/judge-guide.md` references shifted to the merged lines: `57` to `59`, `64` to `66`, `65` to `67`, `66` to `68`, `68` to `70`, `70` to `72`, `76` to `78`, `78` to `80`, `82` to `84`, `90` to `92`, `32` to `34`, `58-59` to `60-61`.

Content sync:

- D9 facts corrected: `forge/ui/src/Panel.tsx:1133` renders `{lab.measurements.length} measurements, {report.results.length} in scope.` so the panel shows 71 measurements and 65 in scope. Owner decision 5 keeps the narration choice.
- Built step-4 sentence quoted verbatim in `judge-guide.md` (quickstart row 4 and appendix step 4), `judge-guide-final.md` (row 4), `demo-script.md` B6 and B7, `shot-list.md` S17, `devpost-draft.md` testing step 4 and `readme-proposed-changes.md`: `Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.`
- Empty Lab copy synced into the troubleshooting table (row and final copy) from `Lab.tsx:27-28` and `App.tsx:1255`.
- Status-list message synced from lane 1 `w3-setup-chain` (`forge/src/workflow.ts` lines 623-625 on that branch, review PASS, pending orchestrator merge): stops at **Save settings** with `Stopped:`, lists `Statuses in this workflow (Done-category first):` first eight names and `and N more`, then `In Configure, choose release statuses that exist in this workflow. Nothing was changed.`
- Gallery kit files added to the Devpost thumbnail and gallery row: `../film-kit/gallery/` thumbnails 16:9 and 3:2, stills 01 to 08, contact sheet, copy and README; ratio confirmation and empty template notes kept.
- Staging evidence synced to candidates 3 to 9 from INSTALL-TEST-1-RESULTS.md: candidate 4 admin title and no Rovo entry point; candidate 5 panel auto-retry and Review containment; candidate 6 saved-onset header; candidate 7 trigger lease and warm load; candidate 8 next action once and clean panel load, cold storage path not yet seen live; candidate 9 Look-back panel with new response readers, admin preflight and guided setup not re-run live.
- `readme-proposed-changes.md` refreshed for the owner: final head, Look-back response readers on candidate 9, status-list guidance in both blocks, step-4 sentence in both blocks, guided setup not re-run on candidate 9. Applied to a scratch copy, `check-submission` exits 0.
- `judge-guide-final.md`: zero `[` or `]` characters, passes `check-submission` in publish mode with 0 findings, quickstart occupies lines 1 to 19 of the file. Dropped-marker side table has 13 rows; 9 name VERIFY LIVE and match the 9 VERIFY LIVE markers in the head of the working copy, each mapped to an existing checklist row.

## Label grep log

Every UI label named in the five judge docs (`judge-guide.md`, `devpost-draft.md`, `bonus-writeups.md`, `demo-script.md`, `shot-list.md`) plus `judge-guide-final.md` was grepped verbatim, case-sensitive, in `forge/ui/src`, `forge/static`, `forge/src` and `shared`, with `forge/manifest.yml` added for the agent name. A Python walker recorded the first matching line per file; 108 entries, 0 missing. Composed sentences are logged at their template and at the test that pins the rendered text. Status-list strings are logged at `forge/src/workflow.ts` lines 623-625 on lane 1 branch `w3-setup-chain` (grep via `git show w3-setup-chain:forge/src/workflow.ts`), because that lane is reviewed PASS and awaits merge.

```
OK  Additional release statuses (optional)                                 forge/static/index.html:85
OK  Administer Jira                                                        forge/static/index.html:238
OK  Affected lots                                                          forge/ui/src/DecisionDelta.tsx:178, forge/ui/src/Reversal.tsx:164, forge/src/case-import.ts:1258
OK  Approvals made stale                                                   forge/ui/src/Reversal.tsx:209
OK  Approve onset                                                          forge/ui/src/Panel.tsx:1018
OK  Approve release                                                        forge/ui/src/Panel.tsx:1495, forge/ui/src/walkthrough-state.ts:88, forge/static/index.html:262
OK  Blanket review vs evidence-directed review                             forge/ui/src/Impact.tsx:85
OK  Case import                                                            forge/ui/src/CaseImport.tsx:1009
OK  Changes shipped customers                                              forge/ui/src/Amendment.tsx:918
OK  Check release workflow                                                 forge/static/admin.ts:137
OK  Clear preview                                                          forge/ui/src/walkthrough-state.ts:182, forge/ui/src/WhatIf.tsx:560, forge/static/index.html:299
OK  Clear stale hold                                                       forge/ui/src/Panel.tsx:1488, forge/src/actions.ts:1588, forge/src/index.ts:657
OK  Compare all three outcomes side by side                                forge/ui/src/Amendment.tsx:795
OK  Configure                                                              forge/ui/src/Amendment.tsx:50, forge/ui/src/App.tsx:584, forge/ui/src/Lab.tsx:28
OK  Confirmed by (Atlassian account ids)                                   forge/ui/src/Impact.tsx:629
OK  Conform                                                                forge/ui/src/Amendment.tsx:520, forge/ui/src/lookback.ts:119, forge/ui/src/model-agreement.ts:22
OK  Containment look-back                                                  forge/manifest.yml:24
OK  Containment release gate                                               forge/static/index.html:352, forge/src/actions.ts:1433
OK  Create sample lab                                                      forge/static/admin.ts:285, forge/static/index.html:202, forge/src/containment.ts:3348
OK  Decision summary                                                       forge/ui/src/DecisionDelta.tsx:221
OK  Direct Jira link                                                       forge/ui/src/Panel.tsx:116
OK  Dismiss walkthrough                                                    forge/ui/src/Walkthrough.tsx:61
OK  Done                                                                   forge/ui/src/ReleaseBlockers.tsx:10, forge/ui/src/Walkthrough.tsx:7, forge/static/admin.ts:894
OK  Draft notice                                                           forge/ui/src/Panel.tsx:1805, forge/ui/src/walkthrough-state.ts:137, forge/static/index.html:252
OK  Edit lab                                                               forge/ui/src/App.tsx:1210, forge/ui/src/walkthrough-state.ts:26, forge/static/index.html:267
OK  Extra fit-for-use refusal statuses (optional)                          forge/static/index.html:128
OK  Fail                                                                   forge/ui/src/Amendment.tsx:124, forge/ui/src/App.tsx:64, forge/ui/src/CaseImport.tsx:168
OK  Finish optional sample setup                                           forge/ui/src/walkthrough-state.ts:145, forge/static/admin.ts:279, forge/static/index.html:337
OK  Hold                                                                   forge/ui/src/App.tsx:938, forge/ui/src/DecisionDelta.tsx:23, forge/ui/src/impact-record.ts:17
OK  How often do totals hide the wrong decision?                           forge/ui/src/Amendment.tsx:1010
OK  Impact assessment record                                               forge/ui/src/impact-record.ts:240, forge/ui/src/Impact.tsx:321
OK  Impact record                                                          forge/ui/src/App.tsx:1225, forge/ui/src/walkthrough-state.ts:147, forge/static/index.html:291
OK  Import {preview.length} measurements                                   forge/ui/src/Lab.tsx:1007
OK  Indeterminate                                                          forge/ui/src/Amendment.tsx:519, forge/ui/src/CaseImport.tsx:127, forge/ui/src/Challenge.tsx:170
OK  Install release gate                                                   forge/static/index.html:181
OK  Lab                                                                    forge/ui/src/Amendment.tsx:50, forge/ui/src/App.tsx:11, forge/ui/src/bridge.ts:79
OK  Linked onset candidates                                                forge/ui/src/Panel.tsx:308, forge/ui/src/walkthrough-state.ts:175
OK  Load corrected export                                                  forge/ui/src/Lab.tsx:182, forge/ui/src/walkthrough-state.ts:26, forge/static/index.html:268
OK  Load pressure example                                                  forge/ui/src/CaseImport.tsx:21
OK  Load torque example                                                    forge/ui/src/CaseImport.tsx:22
OK  Look-back                                                              forge/ui/src/App.tsx:68, forge/ui/src/CaseImport.tsx:1011, forge/ui/src/impact-record.ts:153
OK  Lots and customers                                                     forge/ui/src/App.tsx:1250, forge/ui/src/Panel.tsx:1242, forge/static/admin.ts:1262
OK  Manage apps                                                            forge/ui/src/Lab.tsx:28, forge/static/index.html:237, forge/src/service.ts:153
OK  Manual workflow setup                                                  forge/static/index.html:345
OK  Mass chain v3 (recommended)                                            forge/static/admin.ts:604, shared/sample-lab.ts:636
OK  Measurement timeline                                                   forge/ui/src/Panel.tsx:290
OK  Open failed calibration                                                forge/ui/src/walkthrough-state.ts:130, forge/static/admin.ts:297, forge/static/index.html:205
OK  Open investigation                                                     forge/static/index.html:200
OK  Open obsolete draft                                                    forge/ui/src/Panel.tsx:1407
OK  Post as the app                                                        forge/static/index.html:152
OK  Preview 03 ↔ {suffix}                                                  forge/ui/src/Amendment.tsx:808
OK  Preview a reading exchange                                             forge/ui/src/Amendment.tsx:781
OK  Preview import                                                         forge/ui/src/Lab.tsx:182, forge/ui/src/walkthrough-state.ts:26, forge/static/index.html:268
OK  Preview the investigation                                              forge/static/index.html:21
OK  QA approver group (optional)                                           forge/static/index.html:102
OK  Reload                                                                 forge/ui/src/Amendment.tsx:725, forge/ui/src/CaseImport.tsx:1062, forge/ui/src/Challenge.tsx:611
OK  Repair hold                                                            forge/ui/src/Panel.tsx:1486, forge/ui/src/walkthrough-state.ts:90, forge/static/index.html:284
OK  Reset challenge                                                        forge/ui/src/Challenge.tsx:686
OK  Reset sample lab                                                       forge/static/admin.ts:275, forge/static/index.html:210, forge/src/service.ts:964
OK  Resume onset approval                                                  forge/ui/src/Panel.tsx:1018
OK  Retry                                                                  forge/ui/src/App.tsx:68, forge/ui/src/CaseImport.tsx:612, forge/ui/src/Lab.tsx:335
OK  Return to failed calibration                                           forge/ui/src/App.tsx:1349, forge/static/index.html:271
OK  Reveal answer                                                          forge/ui/src/Challenge.tsx:738
OK  Review containment                                                     forge/ui/src/App.tsx:1219, forge/ui/src/walkthrough-state.ts:137, forge/static/index.html:252
OK  Rovo/MCP handlers                                                      forge/src/setup.ts:196
OK  Run guided setup                                                       forge/ui/src/Lab.tsx:28, forge/static/admin.ts:1310, forge/static/index.html:168
OK  Save settings                                                          forge/static/admin.ts:289, forge/static/index.html:161
OK  Saved evidence vs Proposed evidence                                    forge/ui/src/Amendment.tsx:421
OK  Self-test                                                              forge/static/admin.ts:487, forge/static/index.html:314, forge/src/setup.ts:137
OK  Show the record                                                        forge/ui/src/Impact.tsx:393
OK  Step change                                                            forge/ui/src/lookback.ts:5, forge/ui/src/Reversal.tsx:24, forge/static/index.html:68
OK  Stored evidence                                                        forge/ui/src/App.tsx:403, forge/ui/src/Impact.tsx:613, forge/ui/src/Panel.tsx:877
OK  Teamwork Graph: two links away                                         forge/ui/src/Panel.tsx:120
OK  Test yourself                                                          forge/ui/src/Challenge.tsx:675, forge/ui/src/styles.css:1747
OK  Traceability chain                                                     forge/ui/src/Panel.tsx:170
OK  Try the correction                                                     forge/static/admin.ts:1208
OK  Uncertainty advisory                                                   forge/ui/src/CaseImport.tsx:77
OK  Verify on held sample lot                                              forge/static/admin.ts:103, forge/static/index.html:338
OK  What the correction changed                                            forge/ui/src/App.tsx:1247, forge/ui/src/Reversal.tsx:273
OK  Withdraw draft                                                         forge/ui/src/Panel.tsx:1421, forge/ui/src/walkthrough-state.ts:167, forge/ui/src/Walkthrough.tsx:92
OK  Withdrawn customer drafts                                              forge/ui/src/Impact.tsx:585
OK  Workflow protection                                                    forge/ui/src/Impact.tsx:35, forge/static/admin.ts:920, forge/static/index.html:339
OK  No sample lab is set up                                                forge/ui/src/App.tsx:1255, forge/ui/src/Lab.tsx:496
OK  No sample lab is set up. Follow the setup steps below.                 forge/ui/src/App.tsx:1255
OK  A Jira admin opens Apps > Manage apps > Containment > Configure and ch forge/ui/src/Lab.tsx:28
OK  Release requirements are outstanding.                                  forge/ui/src/Panel.tsx:1529, forge/src/containment.ts:73
OK  Current approval covers this source.                                   forge/ui/src/Panel.tsx:1567
OK  Second-person approval is current for the held source calibration.     forge/ui/src/Panel.tsx:1483
OK  The current evidence satisfies the release requirements.               forge/ui/src/Panel.tsx:1530
OK  Held · second-person approval recorded                                 forge/ui/src/Panel.tsx:1771
OK  Approval applies to this evidence only.                                forge/ui/src/Panel.tsx:87
OK  Held · older evidence, a new hold is needed                            forge/ui/src/Panel.tsx:1773
OK  Held by the fictional sample technician.                               forge/ui/src/Panel.tsx:1523
OK  Rovo access is not checked here. The investigation opens in Lab with J forge/src/setup.ts:191
OK  Guided setup ready. Open the failed calibration to begin.              forge/static/admin.ts:939
OK  Teamwork Graph returned nothing, possibly because consent is missing.  forge/ui/src/Panel.tsx:320
OK  Updating evidence…                                                     forge/ui/src/App.tsx:227
OK  Preparing lab storage for first use:                                   forge/src/database.ts:473, forge/src/index.ts:595
OK  steps are ready. Retry continues setup.                                forge/src/database.ts:473
OK  Finishing lab storage setup. Retry continues setup.                    forge/src/database.ts:474
OK  Retrying in                                                            forge/ui/src/App.tsx:635, forge/static/admin.ts:508
OK  This workflow is read-only.                                            forge/src/workflow.ts:513
OK  is shared with another space or Jira could not confirm exclusive use   forge/src/workflow.ts:633
OK  : Jira could not confirm exclusive use                                 forge/src/workflow.ts:637
OK  did not report whether it is editable                                  forge/src/workflow.ts:626
OK  Containment is not set up yet. A Jira admin can finish setup in Apps > forge/src/service.ts:153
OK  Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indete forge/ui/src/Amendment.tsx:71-86, forge/ui/test/amend.test.tsx:62
OK  This correction changes the consequences marked above.                 forge/ui/src/Amendment.tsx:455
OK  Statuses in this workflow (Done-category first):                     forge/src/workflow.ts:623 (w3-setup-chain)
OK  has no status named / has no statuses named template                forge/src/workflow.ts:625 (w3-setup-chain)
OK  Nothing was changed.                                                 forge/src/workflow.ts:625 (w3-setup-chain)
```

## Acceptance evidence

- Repin parser over the five docs: every non-external citation resolves; every cited line is in range and was re-read. Zero references to `ae8a7a1`, `aa4a728` or `c6c474f` remain in `docs/release/`.
- `node scripts/check-submission.mjs`: 64 errors, all in `README.md` (43) and `scripts/verify-site.md` (21); 0 errors in every gated doc.
- Scratch copy with README and verify-site blocks applied: `check-submission` exit 0, 0 errors.
- `judge-guide-final.md`: no bracket markers, publish mode 0 findings.
- Submission-truth tests pin the step-4 sentence in six docs, the empty Lab strings, and the final-guide marker table.
- Gates and commits are recorded in the lane report.


## Fix round 1

Review `REVIEW-final-sync-FINDINGS.json` F-1, F-3 and F-4 fixed; F-2 left unchanged on purpose.

- F-1: `demo-script.md` D9 now says the Configure preview (`forge/static/admin.ts:1234`) shows 71 and that O3 as written does not film it. The numbers table row is `71 measurements, 65 in scope`, pointed at the B3/B4 panel header (`forge/ui/src/Panel.tsx:1133`), Configure preview only if filmed.
- F-2: no text change. The status-list wording stays as written; the merge dependency is left to the orchestrator.
- F-3: `judge-guide-final.md` drops the developer-console rename sentence, uses "open `/jira/settings/apps/configure/<appId>/<envId>`" instead of "open the path below", and no longer carries the dropped-marker table. The table moved to `docs/release/judge-guide-final-owner-checklist.md`, headed "Owner checklist (not for judges)". The CLI row in the working copy uses the same same-line path wording.
- F-4: both judge guides quote the empty Lab guidance verbatim in backticks from `forge/ui/src/Lab.tsx:28`. `judge-guide.md` marks the Configure path with `[VERIFY LIVE] (checklist row 8)` and adds the path fallback. "Import case below" is reworded as "open **Import case** on the Lab page" in both guides.

Label grep log for fix round 1 (case-sensitive, verbatim):

```
OK  Import case                                                             forge/ui/src/CaseImport.tsx:858
OK  Run guided setup                                                        forge/ui/src/Lab.tsx:28, forge/static/admin.ts:1310, forge/static/index.html:168
OK  Manage apps                                                             forge/ui/src/Lab.tsx:28, forge/static/index.html:237, forge/src/service.ts:153
OK  Configure                                                               forge/ui/src/Lab.tsx:28, forge/ui/src/Amendment.tsx:50, forge/ui/src/App.tsx:584
OK  A Jira admin opens Apps > Manage apps > Containment > Configure and ch forge/ui/src/Lab.tsx:28
OK  71 measurements, 65 in scope (template)                                 forge/ui/src/Panel.tsx:1133
```

The owner checklist lists 13 dropped items, 10 naming VERIFY LIVE, matching the 10 VERIFY LIVE marker lines in the working-copy head (lines 3, 8, 22, 28, 29, 33, 34, 35, 36, 37).
