# Containment

"I approved this lot. The lab corrected two readings. Sixteen results still need review. So why won't Jira release it?"

A calibration lab's quality manager has approved a held lot when two readings are corrected. The totals stay the same, yet Customer B leaves the shipped-customer review list. Can the manager still clear the lot for release on the old approval? Containment is a native Forge app for Jira built to catch that change before the release moves.

In the fictional investigation, a reference weight was 80 mg high. Of 65 measurements in scope, 49 conform, 8 fail and 8 are indeterminate. The failures and indeterminate results make up the 16 results that require review. Totals stay 49 / 8 / 8. Customer B leaves the review list, Customer C stays and the held lot GP-26Q4 gains an eighth result to review. Its approval covered the earlier evidence.

## What happens when the evidence changes

The configured release transition is refused while the approval covers older evidence. That is the refusal the film opens on, and it is pending the owner live check on the judged build.

Containment separates the decision from the headline count:

- **Forge app for Jira.** Containment is a native Atlassian Forge app. Its panels, pages and workflow validator run inside Jira.
- **Forge SQL.** Forge SQL stores the lab evidence, holds and approvals. Each approval is bound to the evidence revision and hash it was decided against, so a lab edit makes the earlier approval stale instead of silently reusing it.
- **Jira workflow validator.** A Jira workflow validator is installed on every configured release transition. When someone attempts the transition, it checks that the current evidence has a current second-person approval. While the approval covers older evidence, the transition is refused and the work-item status stays put.
- **Withdraw, repair, approve, release.** The reviewer withdraws Customer B's unsent Jira draft. Its text, the reviewer's own note and its revision history are preserved in Jira, and the withdrawn draft keeps the `asfound-notice-withdrawn` label. Withdrawal alone does not renew approval: the same transition is still refused. The hold is repaired against the corrected evidence and a second person approves it again. The same transition then succeeds. Repeating the refusal, the renewed refusal after withdrawal and the successful transition in Jira on the judged build is pending the owner live check.
- **Post-release escalation.** If a lot is already in a release status when later evidence requires review, Containment does not claim it can recall the lot. It reports the observed Jira status and asks the team to escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold. The exact wording is: "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold." Live confirmation is pending the owner live check.
- **Separate two-person investigation.** In a separate investigation on its own fresh sample, two real authorized Jira accounts use the alternate 03 ↔ 17 exchange. Person A gives the original approval and imports the alternate CSV. After the stale refusal, Person A repairs the hold; because Person A placed it, **Approve release** is disabled with "You placed this hold, so a different person must approve it." A second transition attempt is refused. Person B approves ("Current approval covers this source.") and completes the transition. This two-person run is pending the owner live check on the judged build; the film labels it separately from the canonical investigation.

Containment is built for calibration and manufacturing quality teams in Apps for Specialized Industries. A TypeScript engine traces recorded calibration dependencies. Jira work items give reviewers the lots and customer review decisions in context. An authorized person decides whether a customer needs to be contacted. Containment prepares drafts for that review and preserves withdrawn drafts in Jira.

## A judge can choose the correction

On the Configure page, **Preview the correction** runs in memory on the original fictional sample and saves nothing. **Choose two readings** lets a judge select any eligible cross-lot exchange; the engine computes the result for the chosen pair.

Three guided picks sit beside the full picker:

| Exchange | What the engine computes | Shipped customers needing review |
|---|---|---|
| 03 ↔ 18 (control) | Every individual verdict and the flagged identities stay the same | B and C both remain |
| 03 ↔ 17 | Totals stay 49 / 8 / 8; Customer B leaves review | C only |
| 03 ↔ 20 (canonical example) | Totals stay 49 / 8 / 8; Customer B leaves review | C only |

Beside the control the page states the census: "Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list. The 16 are included in the 52." It also states that renewing a hold after any saved exchange other than 03 ↔ 20 needs a second person, and that the preview saves nothing. This control is in the feat-pick lane and pending the judged-build check; until it is in the judged build, the saved investigation still offers **Preview a reading exchange** with its presets and the 151-exchange explorer.

## Try the correction

In **Lab settings**, choose **Preview the correction** first. It compares the two readings without saving anything or requiring workflow configuration. Open **Choose two readings** to try the control above, or use the saved investigation's **Preview a reading exchange** for the single-exchange presets. For the full walkthrough, use the [judge guide](judge-guide-final.md) for the installation prerequisites, configuration and recovery. The final installation path and full live walkthrough are pending the owner live check.

## Reproducibility appendix

### Repeat the decision

1. After sample setup in the disposable Jira space, open **Look-back** on the failed calibration. Choose **Review containment**, then **Draft notice** for GP-26Q2. Add a short note to the draft description, save it, and leave the draft unsent. Open GP-26Q4 and reveal **Containment**, marked **Lot**. The reviewer chooses **Approve release** and leaves the lot unreleased.
2. On the failed calibration, choose **Edit lab**, **CSV import**, **Load corrected export** and **Preview import**. Check that the values of GP-BAL01-03 and GP-BAL01-20 exchange places while the row IDs and lots stay fixed. The preview reads `Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.` Choose **Import 2 measurements**, then **Return to failed calibration** and reopen **Look-back**. Read **Decision summary** under **What the correction changed**.
3. On the lot, attempt the configured release transition. The expected Jira refusal reads "Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person." Verify that the lot status stays unchanged. Choose **Open source calibration** followed by its Jira key and reopen **Look-back**. On the GP-26Q2 row, choose **Withdraw draft** followed by the draft's Jira key. Expect `Customer notice withdrawn. The Jira draft and its edits are preserved.` The withdrawn Jira work item keeps the note added in step 1 and gains the `asfound-notice-withdrawn` label. The **Impact record** retains the original and superseding Lab revisions and look-back hashes. Attempt the release transition again: it is still refused.
4. Back on GP-26Q4, choose **Repair hold**, then have the second person choose **Approve release** (on the fictional sample the same reviewer approves the fictional technician's hold). Check for "Current approval covers this source." Repeat the same Jira transition and verify the lot reaches the configured status. Actual Jira transition evidence for these steps is pending the owner live check.

For the separate two-person investigation, use its own fresh sample and the alternate 03 ↔ 17 CSV: reading GP-BAL01-03 at 100011 mg and GP-BAL01-17 at 100034 mg. Do not use **Load corrected export** there; that preset swaps 03 ↔ 20 and keeps the fictional technician as holder.

### Reproduce the results

- The [exchange census](../validation/swap-experiment.md) covers every eligible cross-lot exchange among the 23 readings from the June adjustment. All 151 exchanges preserve the verdict totals. Of those 151, 97 keep every individual verdict, 2 change verdicts with the same flagged identities, 36 change which readings are flagged but keep the same shipped customers, and 16 change the shipped-customer list. Those 16 are included in the 52 that change which readings are flagged; they are not a separate 16 beyond the 52. Before importing the correction on the original Step sample, go to **Preview a reading exchange** and open **How often do totals hide the wrong decision?** and filter by **Changes shipped customers** to try another exchange without saving.
- A blanket review covers all 65 in-scope readings across four lots and three shipped customers. The evidence directs review to 16 results across three lots and two shipped customers. After correction, 16 results still require review, now across two lots and one shipped customer. These are counts of review work.
- The separately implemented, builder-authored [calculator and workbook](../validation/comparison.md) cross-check the application. Verdicts use the fixed guard band. Combined uncertainty is displayed as an advisory. Comparing two uncertainty conventions produced 195 row-scenario differences, with a maximum absolute difference of 0.000088913 mg. The fixed-guard-band verdicts stayed the same. A qualified reviewer still needs to interpret the certificates and decide which convention applies. The reference calculator and spreadsheet oracle were written by the builders, so agreement with the engine shows internal consistency, not independent validation.
- The [pressure fixture exercise](../case-format.md#reproduce-the-file-only-review) lets a reviewer vary recorded inputs independently of the mass sample. Imported cases support calculations, CSV amendments and Jira review records. The full hold, notice and release demonstration uses the mapped calibration workflow. Live non-mass import is pending the owner live check.
- The [offline impact verifier](../../scripts/impact-verifier/USAGE.md) checks the structure and internal consistency of downloaded records and compares two exports for changes in evidence, review scope, approvals and notice withdrawals. It does not establish who created an export or authenticate its source.

### Save confirmations and troubleshooting

Exact confirmation messages, automatic rereads and retry rules are documented in the judge guide, under "If something goes wrong" and "Save confirmations and recovery" in [judge-guide-final.md](judge-guide-final.md), together with [the troubleshooting table](judge-guide.md). They are intentionally kept out of this narrative so the troubleshooting section stays the single source.

### Evidence and submission status

The calculations, validator behavior and decision sequence are exercised by local source and tests on the merged base `beac0dd` and the in-flight lane commits named in the release notes. Prior staging receipts are recorded in the [release checklist](checklist.md) and [staging results in the earlier judge guide](judge-guide.md#staging-evidence-19-and-20-dec-2026). The exact judged build still needs the owner live checks for distribution and setup, actual transition refusal, the renewed refusal after withdrawal, release after renewal, the separate two-person investigation, cold start and phone layout.

Completed local evidence includes the deterministic 151-exchange swap lifecycle matrix (302 runs across both action orders: all 151 exchanges made the original approval stale and blocked release, all blocked release after withdrawal alone, 150 human holders were refused self-approval on non-preset exchanges, and the single designated solo exchange retained the fictional holder) in [swap-lifecycle.md](../validation/swap-lifecycle.md), and 300 randomized local recovery sequences. The practitioner protocol was written and committed before any session, and the blinded practitioner kit passed an independent audit of its fidelity to that protocol. No practitioner session has been run, and a [signed metrologist ruling](../validation/metrologist-brief.md) is pending. The fictional example makes no claim of measured time or cost savings and is not a regulatory certification.

Native Rovo, Teamwork Graph and external MCP are optional, and any submission claim about their live behavior is pending the owner live check. The native read-only Rovo agent **Containment look-back** answers from the evidence the asking person can access, at the three states the film shows: original approval current, corrected evidence leaving the approval stale, and renewed approval current. In a 14 July onset preview, review falls from 16 to 11 when a reviewer selects the direct Jira link; if the owner confirms the live Graph query, a second marker labelled `Teamwork Graph: two links away` gives the same preview for that date. Jira supplies the actual work-item status, and people decide. See [bonus write-ups](bonus-writeups.md).

The [release checklist](checklist.md) tracks the 28-point audit. The public video, final privacy policy, end-user terms, support details and the judged installation link are confirmed before the owner explicitly approves submission.

### Before entering the submission

Confirm the developer-console application identifier, actual project start date, eligible-period Forge work, category explanation, Forge feedback, tool-use disclosure, survey responses, entrant eligibility and team invitations. Verify the judged installation link and configuration guide, the public YouTube demo and its playback check, final privacy policy, end-user terms and support details. Confirm ownership and distribution readiness against the [release checklist](checklist.md) before the owner explicitly approves submission.
