# Containment

"I approved this lot. The lab corrected two readings. Sixteen results still need review. So why won't Jira release it?"

A calibration lab's quality manager has approved a held lot when two readings are corrected. The totals stay the same, yet Customer B leaves the shipped-customer review list. Can the manager still clear the lot for release on the old approval? Containment is a native Forge app for Jira built to catch that change before the release moves.

In the fictional investigation, a reference weight was 80 mg high. Of 65 measurements in scope, 49 conform, 8 fail and 8 are indeterminate. The failures and indeterminate results make up the 16 results that require review. Totals stay 49 / 8 / 8. Customer B leaves the review list, Customer C stays and the held lot GP-26Q4 gains an eighth result to review. Its approval covered the earlier evidence.

## What happens when the evidence changes

The configured release transition is refused while the approval covers older evidence. That is the refusal the film opens on.

Containment separates the decision from the headline count:

- **Forge app for Jira.** Containment is a native Atlassian Forge app. Its panels, pages and workflow validator run inside Jira.
- **Forge SQL.** Forge SQL stores the lab evidence, holds and approvals. Each approval is bound to the evidence revision and hash it was decided against, so a lab edit makes the earlier approval stale instead of silently reusing it.
- **Jira workflow validator.** A Jira workflow validator is installed on every configured release transition. When someone attempts the transition, it checks that the current evidence has a current second-person approval. While the approval covers older evidence, the transition is refused and the work-item status stays put.
- **Withdraw, repair, approve, release.** The reviewer withdraws Customer B's unsent Jira draft. Its text, the reviewer's own note and its revision history are preserved in Jira, and the withdrawn draft keeps the `asfound-notice-withdrawn` label. Withdrawal alone does not renew approval: the same transition is still refused. The hold is repaired against the corrected evidence and a second person approves it again. The same transition then succeeds.
- **Post-release escalation.** If a lot is already in a release status when later evidence requires review, Containment does not claim it can recall the lot. The Containment look-back Rovo agent reports the observed Jira status and asks the team to escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold. The agent quotes the escalation summary word for word: "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold." It does not advise repeating the release transition.
<!-- Owner note, keep out of the submitted Devpost: the Rovo agent path is present in the current build. The lot panel wording is conditional on the esc-lot and esc-cal changes being merged into the judged build; add a lot panel sentence only after confirming the judged build renders that wording. The film includes this step only as an optional insert captured live with the exact wording. -->
- **Separate two-person investigation.** In a separate investigation on its own fresh sample, two real authorized Jira accounts use the alternate 03 ↔ 17 exchange. Person A gives the original approval and imports the alternate CSV. After the stale refusal, Person A repairs the hold; because Person A placed it, **Approve release** is disabled with "You placed this hold, so a different person must approve it." A second transition attempt is refused. Person B approves ("Current approval covers this source.") and completes the transition. The film labels this investigation separately from the canonical one. The two accounts are team accounts, so this run is separate evidence of the second-person rule, not independent evidence.

Containment is built for calibration and manufacturing quality teams in Apps for Specialized Industries. A TypeScript engine traces recorded calibration dependencies. Jira work items give reviewers the lots and customer review decisions in context. An authorized person decides whether a customer needs to be contacted. Containment prepares drafts for that review and preserves withdrawn drafts in Jira.

## A judge can choose the correction

On the Configure page, **Preview the correction** runs in memory on the original fictional sample and saves nothing. **Choose two readings** lets a judge select any eligible cross-lot exchange; the engine computes the result for the chosen pair.

Three guided picks sit beside the full picker:

| Exchange | What the engine computes | Shipped customers needing review |
|---|---|---|
| 03 ↔ 18 (control) | Every individual verdict and the flagged identities stay the same | B and C both remain |
| 03 ↔ 17 | Totals stay 49 / 8 / 8; Customer B leaves review | C only |
| 03 ↔ 20 (canonical example) | Totals stay 49 / 8 / 8; Customer B leaves review | C only |

Beside the control the page states the census: "Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list. The 16 are included in the 52." It also states that renewing a hold after any saved exchange other than 03 ↔ 20 needs a second person, and that the preview saves nothing. The saved investigation also offers **Preview a reading exchange** with its presets and the 151-exchange explorer.

## Try the correction

In **Lab settings**, choose **Preview the correction** first. It compares the two readings without saving anything or requiring workflow configuration. Open **Choose two readings** to try the control above, or use the saved investigation's **Preview a reading exchange** for the single-exchange presets. For the full walkthrough, use the [judge guide](judge-guide-final.md) for the installation prerequisites, configuration and recovery.

## Reproducibility appendix

### Repeat the decision

1. After sample setup in the disposable Jira space, open **Look-back** on the failed calibration. Choose **Review containment**, then **Draft notice** for GP-26Q2. Choose **Open draft** followed by its Jira key to open the draft work item. Add a short note to the draft description, save it, and leave the draft unsent. Open GP-26Q4 and reveal **Containment**, marked **Lot**. The reviewer chooses **Approve release** and leaves the lot unreleased.
2. On the failed calibration, choose **Edit lab**, **CSV import**, **Load corrected export** and **Preview import**. Check that the values of GP-BAL01-03 and GP-BAL01-20 exchange places while the row IDs and lots stay fixed. The preview reads `Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.` Choose **Import 2 measurements**, then **Return to failed calibration** and reopen **Look-back**. Read **Decision summary** under **What the correction changed**.
3. On the lot, attempt the configured release transition. The expected Jira refusal reads "Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person." Verify that the lot status stays unchanged. Choose **Open source calibration** followed by its Jira key and reopen **Look-back**. On the GP-26Q2 row, choose **Withdraw draft** followed by the draft's Jira key. Expect `Customer notice withdrawn. The Jira draft and its edits are preserved.` The withdrawn Jira work item keeps the note added in step 1 and gains the `asfound-notice-withdrawn` label. The **Impact record** retains the original and superseding Lab revisions and look-back hashes. Attempt the release transition again: it is still refused.
4. Back on GP-26Q4, choose **Repair hold**, then have the second person choose **Approve release** (on the fictional sample the same reviewer approves the fictional technician's hold). Check for "Current approval covers this source." Repeat the same Jira transition and verify the lot reaches the configured status.

For the separate two-person investigation, use its own fresh sample and the alternate 03 ↔ 17 CSV. Prepare it from `docs/validation/original-export.csv` by extracting only the header line and lines 29 and 43, then swapping the value cells so GP-BAL01-03 carries 100011 mg and GP-BAL01-17 carries 100034 mg. Keep only those three lines (2 data rows); do not edit the full 71-row export, because every supplied row is parsed and counted by the import button. Paste the three lines into **CSV contents** or select the saved file in **CSV file**; the preview heading reads 2 measurements ready to import with the button **Import 2 measurements**. Do not use **Load corrected export** there; that preset swaps 03 ↔ 20 and keeps the fictional technician as holder.

### Reproduce the results

- The [exchange census](../validation/swap-experiment.md) covers every eligible cross-lot exchange among the 23 readings from the June adjustment. All 151 exchanges preserve the verdict totals. Of those 151, 97 keep every individual verdict, 2 change verdicts with the same flagged identities, 36 change which readings are flagged but keep the same shipped customers, and 16 change which shipped customers need review. Those 16 are included in the 52 that change which readings are flagged; they are not a separate 16 beyond the 52. Before importing the correction on the original Step sample, go to **Preview a reading exchange** and open **How often do totals hide the wrong decision?** and filter by **Changes shipped customers** to try another exchange without saving.
- A blanket review covers all 65 in-scope readings across four lots and three shipped customers. The evidence directs review to 16 results across three lots and two shipped customers. After correction, 16 results still require review, now across two lots and one shipped customer. These are counts of review work.
- The separately implemented, builder-authored [calculator and workbook](../validation/comparison.md) cross-check the application. Verdicts use the fixed guard band. Combined uncertainty is displayed as an advisory. Comparing two uncertainty conventions produced 195 row-scenario differences, with a maximum absolute difference of 0.000088913 mg. The fixed-guard-band verdicts stayed the same. A qualified reviewer still needs to interpret the certificates and decide which convention applies. The reference calculator and spreadsheet oracle were written by the builders, so agreement with the engine shows internal consistency, not independent validation.
- The [pressure fixture exercise](../case-format.md#reproduce-the-file-only-review) lets a reviewer vary recorded inputs independently of the mass sample. Imported cases support calculations, CSV amendments and Jira review records. The full hold, notice and release demonstration uses the mapped calibration workflow.
- The [offline impact verifier](../../scripts/impact-verifier/USAGE.md) checks the structure and internal consistency of downloaded records and compares two exports for changes in evidence, review scope, approvals and notice withdrawals. It does not establish who created an export or authenticate its source.

### Save confirmations and troubleshooting

Exact confirmation messages, automatic rereads and retry rules are documented in the judge guide, under "If something goes wrong" and "Save confirmations and recovery" in [judge-guide-final.md](judge-guide-final.md), together with [the troubleshooting table](judge-guide.md). They are intentionally kept out of this narrative so the troubleshooting section stays the single source.

### Evidence and submission status

The calculations, validator behavior and decision sequence are exercised by local source and tests, including the deterministic swap lifecycle matrix linked below. Prior staging receipts are recorded in the [release checklist](checklist.md) and [staging results in the earlier judge guide](judge-guide.md#staging-evidence-19-and-20-dec-2026).

Completed local evidence includes the deterministic 151-exchange swap lifecycle matrix (302 runs across both orders: all 151 exchanges made the original approval stale and blocked release; before renewal, B's withdrawal was accepted in 16 runs and refused in 135 because B still required review, and all 151 subsequent release attempts were blocked; 150 human holders were refused self-approval on non-preset exchanges, and the single designated solo exchange retained the fictional holder) in the [swap lifecycle matrix](../validation/swap-lifecycle.md) (lines 42-43, 53 and 56), and 300 randomized local recovery sequences. The practitioner protocol was written and committed before any session. An automated review of the blinded practitioner kit's fidelity to that protocol was run inside the build pipeline on a kit the builders wrote; it is not independent evidence and is not a professional validation of the calculations or the live workflow. No independent review has finished. The two-person demonstration with two team accounts is separate evidence of the second-person rule, not independent review. The fictional example makes no claim of measured time or cost savings and is not a regulatory certification.

Native Rovo, Teamwork Graph and external MCP are optional. The native read-only Rovo agent **Containment look-back** answers from the evidence the asking person can access, at the three states the film shows: original approval current, corrected evidence leaving the approval stale, and renewed approval current. In a 14 July onset preview, review falls from 16 to 11 when a reviewer selects the direct Jira link; where Teamwork Graph returns a two-link candidate, a second marker labelled `Teamwork Graph: two links away` gives the same preview for that date. Jira supplies the actual work-item status, and people decide. See [bonus write-ups](bonus-writeups.md).

The [release checklist](checklist.md) tracks the 28-point audit. The public video, final privacy policy, end-user terms, support details and the judged installation link are confirmed before the owner explicitly approves submission.

### Before entering the submission

Confirm the developer-console application identifier, actual project start date, eligible-period Forge work, category explanation, Forge feedback, tool-use disclosure, survey responses, entrant eligibility and team invitations. Verify the judged installation link and configuration guide, the public YouTube demo and its playback check, final privacy policy, end-user terms and support details. Confirm ownership and distribution readiness against the [release checklist](checklist.md) before the owner explicitly approves submission.
