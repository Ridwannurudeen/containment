# Containment

When a reference standard fails calibration, Containment finds every affected result, product lot and shipped customer, lets an authorized person hold the lot, and its Jira release gate is designed to refuse release until a different authorized person approves the current evidence (on 22 Dec 2026, on production candidate 20, Jira refused Done on held lot GP-26Q4 during guided setup, seen live on the judged build, receipt `L1-guided-setup`). In the fictional mass-v3 sample, 65 in-scope results narrow to 16 needing review across 2 shipped customers.

The differentiator is what happens when a lab corrects two exchanged readings after a lot was approved. The verdict totals stay 49 / 8 / 8 and 16 results still need review, but Customer B leaves the review list, Customer C stays in review, GP-26Q2 goes from 1 to 0 and held lot GP-26Q4 goes from 7 to 8. The approval for GP-26Q4 covered the earlier evidence. Containment is a native Forge app for Jira built to catch that change before a release moves.

## What happens when the evidence changes

The calculations, validator behavior and decision sequence below are exercised by local source and tests. On the judged build (production candidate 20, main `c38db63`, app version 4.3.0), guided setup reached four of four steps Done in about two minutes and Jira refused Done on held GP-26Q4 while the lot stayed To Do (seen live on the judged build, receipt `L1-guided-setup`); Self-test passed six of six (receipt `L2-self-test`). Installation from the distribution link and the full stale-approval refusal and release sequence on the judged build are pending live proof.

- **Forge app for Jira.** Containment is a native Atlassian Forge app. Its panels, pages and workflow validator run inside Jira.
- **Forge SQL.** Forge SQL stores the lab evidence, holds and approvals. Each approval is bound to the evidence revision and hash it was decided against, so a lab edit makes the earlier approval stale instead of silently reusing it.
- **Jira workflow validator.** The app declares a Jira workflow validator on every configured release transition. It is designed to check that the current evidence has a current second-person approval. While approval covers older evidence, the offline simulator and tests exercise the refusal and the lot status stays put. On the judged build, Jira refused Done on held GP-26Q4 during guided setup and the lot stayed To Do (seen live on the judged build, receipt `L1-guided-setup`); the stale-approval refusal and release after renewed approval on the judged build are pending live proof.
- **Withdraw, repair, approve, release.** In the offline rehearsal the reviewer withdraws Customer B's unsent Jira draft. Its text, the reviewer's own note and its revision history are preserved in Jira, and the withdrawn draft keeps the `asfound-notice-withdrawn` label. Withdrawal alone does not renew approval: the same transition is still refused. The hold is repaired against the corrected evidence and a second person approves it again. The same transition then succeeds in the rehearsal. On staging candidates 16 and 17 on 21 Dec 2026, the same app code path, the approval story, the corrected CSV import, Jira Done on the stale-approved lot reverted to To Do (refused), and Repair hold, then Approve release, then Done were observed (staging observations, not judged-build receipts); the full live walkthrough on the judged build is pending live proof.
- **Post-release escalation.** If a lot is already in a release status when later evidence requires review, Containment does not claim it can recall the lot. The optional Containment look-back Rovo agent is designed to report the observed Jira status and ask the team to escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold. On the judged build, the Containment look-back Rovo agent answered from production data that GP-26Q4 is held and waiting for approval (seen live on the judged build, receipt `L5-rovo-answer`); live escalation answers are pending live proof.
- **Separate two-person investigation.** The engine and offline tests enforce the second-person rule: a real human hold needs two distinct authorized people. A separate two-account live investigation on the judged build is pending live proof. The canonical fictional sample uses the fictional technician hold, so one judge can rehearse the whole sequence.

Containment is built for calibration and manufacturing quality teams in Apps for Specialized Industries. A TypeScript engine traces recorded calibration dependencies. Jira work items give reviewers the lots and customer review decisions in context. An authorized person decides whether a customer needs to be contacted. Containment prepares drafts for that review and preserves withdrawn drafts in Jira.

## Built on Forge and Atlassian

- **Forge SQL.** The MySQL module `lab-notebook` stores settings, records, measurements, evidence, holds, approvals and correction records.
- **Custom UI.** The **Look-back** issue panel and two issue contexts, **Containment** (Instrument and Lot), run as native Forge Custom UI.
- **Project and admin pages.** The **Lab** project page and the **Configure** admin page provide the guided setup, investigation and **Get started** route.
- **Workflow validator.** `jira:workflowValidator` installs **Containment release gate** on configured release transitions.
- **Triggers.** An issue-updated trigger, a five-minute reconciler and an hourly personal-data report run in the app.
- **Native Rovo and MCP.** `rovo:agent` **Containment look-back**, `rovo:skill` and five read-only `GET` actions (`check_fit_for_use`, `run_lookback`, `list_suspect_results`, `explain_verdict`, `list_open_investigations`) are declared, and `rovo:mcp` exposes the same five tools.
- **Teamwork Graph.** Optional two-link onset candidates are re-read under the user's own Jira access.

## Testing instructions

Install from the installation link given in this field (organization admin). [OWNER: paste the installation link in the Devpost form only]

Judge path in 10 steps: follow the [judge guide](judge-guide-final.md) for the fictional mass-v3 walkthrough, from guided setup to the scripted stale-approval refusal, draft withdrawal, hold repair, renewed approval and release. The guide also holds the troubleshooting table and live-proof notes.

## Try the correction

On the Configure page, **Preview the correction** runs in memory on the original fictional sample and saves nothing. **Choose two readings** lets a judge pick any eligible cross-lot exchange; for example, choose `GP-BAL01-03` and `GP-BAL01-17` as a picker example. The engine computes the result for the chosen pair.

On the saved investigation, **Edit lab** > **CSV import** > **Preview a reading exchange** offers three one-click presets:

| Exchange | What the engine computes | Shipped customers needing review |
| --- | --- | --- |
| 03 ↔ 18 (control) | Every individual verdict is unchanged | B and C both remain |
| 03 ↔ 14 | Verdicts change while the flagged IDs and shipped customers stay the same | B and C both remain |
| 03 ↔ 20 (default example) | Customer B leaves review and Customer C stays | C only |

Under **Choose two readings** the Configure page shows the census and notes that renewing a hold after any saved exchange other than 03 ↔ 20 needs a second person. Of 151 exchanges, 97 keep every verdict, 2 change verdicts but not which readings are flagged, 36 change which readings are flagged but keep the same shipped customers, and 16 also change which shipped customers need review (52 change which readings are flagged in all). The preview saves nothing, and the saved investigation also offers the 151-exchange explorer.

## Reproducibility appendix

### Repeat the decision

1. After sample setup in the disposable Jira space, open **Look-back** on the failed calibration. Choose **Review containment**, then **Draft notice** for GP-26Q2. Choose **Open draft** followed by its Jira key to open the draft work item. Add a short note to the draft description, save it, and leave the draft unsent. Open GP-26Q4 and reveal **Containment**, marked **Lot**. The reviewer chooses **Approve release** and leaves the lot unreleased.
2. On the failed calibration, choose **Edit lab**, **CSV import**, **Load corrected export** and **Preview import**. Check that the values of GP-BAL01-03 and GP-BAL01-20 exchange places while the row IDs and lots stay fixed. The preview reads `Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.` Choose **Import 2 measurements**, then **Return to failed calibration** and reopen **Look-back**. Read **Decision summary** under **What the correction changed**.
3. On the lot, attempt the configured release transition. The expected Jira refusal reads "The recorded approval covers earlier evidence. Use Repair hold, then a different person approves, or Clear stale hold if the panel shows it." Verify that the lot status stays unchanged. Choose **Open source calibration** followed by its Jira key and reopen **Look-back**. On the GP-26Q2 row, choose **Withdraw draft** followed by the draft's Jira key. Expect `Customer notice withdrawn. The Jira draft and its edits are preserved.` The withdrawn Jira work item keeps the note added in step 1 and gains the `asfound-notice-withdrawn` label. The **Impact record** retains the original and superseding Lab revisions and look-back hashes. Attempt the release transition again: it is still refused.
4. Back on GP-26Q4, choose **Repair hold**, then have the second person choose **Approve release** (on the fictional sample the same reviewer approves the fictional technician's hold). Check for "Current approval covers this source." Repeat the same Jira transition and verify the lot reaches the configured status.

These are the offline steps for the correction-first order; the full judged-build walkthrough and a separate two-account investigation are pending live proof. On staging candidates 16 and 17 on 21 Dec 2026, the corrected CSV import, Jira Done on the stale-approved lot reverted to To Do (refused), and Repair hold, then Approve release, then Done were observed; these are staging observations, not judged-build receipts. To preview another exchange without saving, use **Choose two readings** or the saved investigation's **Preview a reading exchange** rather than editing a CSV by hand.

### Reproduce the results

- The [exchange census](../validation/swap-experiment.md) covers every eligible cross-lot exchange among the 23 readings from the June adjustment. All 151 exchanges preserve the verdict totals: 97 keep every verdict, 2 change verdicts but not which readings are flagged, 36 change which readings are flagged but keep the same shipped customers, and 16 also change which shipped customers need review. Before importing the correction on the original Step sample, go to **Preview a reading exchange** and open **How often do totals hide the wrong decision?** and filter by **Changes shipped customers** to try another exchange without saving.
- A blanket review covers all 65 in-scope readings across four lots and three shipped customers. The evidence directs review to 16 results across three lots and two shipped customers. After correction, 16 results still require review, now across two lots and one shipped customer. These are counts of review work.
- The separately implemented, builder-authored [calculator and workbook](../validation/comparison.md) cross-check the application. Verdicts use the fixed guard band. Combined uncertainty is displayed as an advisory. Comparing two uncertainty conventions produced 195 row-scenario differences, with a maximum absolute difference of 0.000088913 mg. The fixed-guard-band verdicts stayed the same. A qualified reviewer still needs to interpret the certificates and decide which convention applies. The reference calculator and spreadsheet oracle were written by the builders, so agreement with the engine shows internal consistency, not independent validation.
- The [pressure fixture exercise](../case-format.md#reproduce-the-file-only-review) lets a reviewer vary recorded inputs independently of the mass sample. Imported cases support calculations, CSV amendments and Jira review records.
- The [offline impact verifier](../../scripts/impact-verifier/USAGE.md) checks the structure and internal consistency of downloaded records and compares two exports for changes in evidence, review scope, approvals and notice withdrawals. It does not establish who created an export or authenticate its source.

### Save confirmations and troubleshooting

Exact confirmation messages, automatic rereads and retry rules are documented in the judge guide under "If something goes wrong" and "Save confirmations and recovery" in [judge-guide-final.md](judge-guide-final.md). They are intentionally kept out of this narrative so the troubleshooting section stays the single source.

### Evidence and submission status

The calculations, validator behavior and decision sequence are exercised by local source and tests, including the deterministic 151-exchange swap lifecycle matrix linked below. Judged-build receipts recorded in [live-receipts.md](live-receipts.md) cover guided setup, Self-test, the Look-back, Edit lab, a Rovo answer and the first open (seen live on the judged build, receipts `L1-guided-setup`, `L2-self-test`, `L3-look-back`, `L4-edit-lab`, `L5-rovo-answer`, `L6-first-open`). A 19 Dec 2026 staging receipt for the refusal, release after renewal and one Teamwork Graph onset candidate is recorded in the repository and remains a staging receipt, not a judged-build receipt.

Completed local evidence includes the deterministic 151-exchange swap lifecycle matrix (302 runs across both orders: all 151 exchanges made the original approval stale and blocked release; before renewal, B's withdrawal was accepted in 16 and refused in 135 of the 151 exchanges in each order (32 and 270 across the 302 runs), and all 151 subsequent release attempts were blocked; 150 human holders were refused self-approval on non-preset exchanges, and the single designated solo exchange retained the fictional holder) in the [swap lifecycle matrix](../validation/swap-lifecycle.md) outcome tables, and 300 randomized local recovery sequences. The practitioner protocol was written and committed before any session. An automated review of the blinded practitioner kit's fidelity to that protocol was run on a kit the builders wrote; it is not independent evidence and is not a professional validation of the calculations or the live workflow. No independent review is claimed. The fictional example makes no claim of measured time or cost savings and is not a regulatory certification.

Native Rovo, Teamwork Graph and external MCP are optional. On the judged build, the Containment look-back Rovo agent answered from production data that GP-26Q4 is held and waiting for approval (seen live on the judged build, receipt `L5-rovo-answer`); Teamwork Graph returned one onset candidate that direct links did not, labelled `Teamwork Graph: two links away` (seen live on the judged build, receipt `L7-teamwork-graph`). MCP enablement is pending live proof. In a 14 July onset preview, review falls from 16 to 11 when a reviewer selects the direct Jira link; where Teamwork Graph returns a two-link candidate, a second marker labelled `Teamwork Graph: two links away` gives the same preview for that date. Jira supplies the actual work-item status, and people decide.

## What's next

- Publish the Marketplace listing after the judged-build checks. The listing and distribution are not claimed as live here.
- Use the optional bench-bridge serial reader for direct balance capture; it is included as an optional local tool.
- Extend to more measurement domains: pressure cases already import through Import case, and a thermal sterilisation sample ships in Configure.
