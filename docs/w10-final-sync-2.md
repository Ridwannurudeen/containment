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
