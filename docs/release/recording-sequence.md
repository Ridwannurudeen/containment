# Hero film recording sequence

Source `1cf385d`. Use the Mass chain v3 sample on the judged Containment build. Record the installed version and product commit before the first take. Use [shot-list.md](shot-list.md) for framing and [demo-script.md](demo-script.md) for edit order. R12 supplies the cold open. R8 is captured before the correction and appears later as a rewind.

The rehearsal references below name captures from the seven step offline run. All product footage comes from live Jira. Keep the failed calibration, lot and draft work item keys in the take log. The keys change when the sample is recreated.

## 1. Configure and open Look-back (R0, R2)

1. **Live only · Get started.** On a fresh install, choose **Get started** and expect **Lab settings**. If the link is missing or fails, open **Manage apps** > **Containment** > **Configure**. This entry point needs a live check before use in footage.
2. Select the isolated **Software space** and its existing **Work-item type** and **Work-item link type**, and set **Release status** to **Done**. Leave the Advanced settings defaults (under **Advanced settings**): **Saved policy** **Step change**, **Summary comment** **Post as the app**, **QA approver group (optional)** and **Additional release statuses (optional)** blank. For the shot, open **Advanced settings** briefly to show the defaults, then close it. Leave **Sample** at **Mass chain v3 (recommended)**. Click **Run guided setup**. Wait for four **Done** steps and `Guided setup ready. Open the failed calibration to begin.`
3. Off camera, click **Self-test**. Wait for **Reference arithmetic: passed** with 71 of 71 matching rows and **Workflow protection: ready**.
4. Click **Open failed calibration <KEY>**. On `Failed calibration: CAL-REF100G-NOV-FAILED`, open **Look-back**. If the walkthrough appears, choose **Dismiss walkthrough**. Hold on `Look-back: REF-100G`, `71 measurements, 65 in scope.`, `Saved policy, Step change:`, and 49 still conforms, 8 now fails, 8 indeterminate. The line below the Look-back heading begins `16 results need review.` and names Fictional Customer B (GP-26Q2), Fictional Customer C (GP-26Q3) and unshipped lot GP-26Q4 with 7 results. Scroll to **Traceability chain** and **Lots and customers**.

**Recovery.** Rerun **Run guided setup** and **Self-test** if workflow protection is unverified. If an earlier sample is already present, use the spare isolated site or follow Reset below for a rehearsal. Once setup is ready, reopen the same failed calibration to retake the baseline before drafting.

**Rehearsal.** `01-configure`, `01-look-back`.

## 2. Draft the notice (R4)

1. In the failed calibration's **Look-back**, click **Review containment** in the Investigation toolbar; it scrolls to **Lots and customers**. In the GP-26Q2 row click **Draft notice**.
2. Wait for `Customer notice drafted for human review and sending.` Click **Open draft <KEY>**. Capture `Draft customer notice: GP-26Q2` and leave the draft unsent. Return to the failed calibration tab.

**Recovery.** If the write is unclear, choose **Refresh Look-back** when offered, or **Refresh**, and look for **Open draft <KEY>** on GP-26Q2. Reopen the existing draft for the result shot. Use the spare site from step 1 if the click itself needs a retake after the draft exists.

**Rehearsal.** `02-draft` shows the panel confirmation.

## 3. Refuse before approval, then approve (R5, R6, R7, R8)

1. In **Lots and customers**, click **GP-26Q4**. On the Jira lot, expand the **Containment** panel marked **Lot**; only the failed calibration has a **Look-back** panel. Expect `Lot GP-26Q4` and `Held by the fictional sample technician.`
2. Note the Jira status. Open the status menu, choose the configured release transition to **Done** and confirm if Jira opens a dialog. Capture the full Jira refusal beginning `Release requirements are outstanding.` and the unchanged status. This take is for O2 only.
3. In the source block headed **CAL-REF100G-NOV-FAILED**, click **Approve release** as the second person. Wait for `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` and `Current approval covers this source.` Leave the Jira status as it was.
4. **Live only · Rovo state 1.** Start a conversation with **Containment look-back**. Ask `For this failed calibration, is a lot held and what does release need?` Include the failed calibration key if needed and reuse the exact prompt for all three replies. Expect the answer to describe GP-26Q4's current approval and continued unreleased status. Keep the conversation open.
5. **Additional film take · Three outcomes.** Return to the failed calibration's **Look-back**, click **Edit lab** > **CSV import**, then **Compare all three outcomes side by side** under **Preview a reading exchange**. Hold on **Fail**, **Indeterminate**, **Conform**, `Totals after exchange` and `Read-only: nothing is saved.` All three keep 49 / 8 / 8. Only **Conform** takes Fictional Customer B out of review. Capture the individual previews here if needed for F4.

**Recovery.** Repeat the refusal while GP-26Q4 still has its original unapproved hold. If the approval is uncertain, reread the same lot using **Retry** on the alert or **Refresh** in the toolbar and check the source. If the click or original Rovo state is lost after the correction, restart on the spare site from step 1 with a new conversation. Reopen **CSV import** to repeat the exchange preview on the original evidence.

**Rehearsal.** `03-refused`, `03-approved`.

## 4. Preview and import the correction (R9, R10)

1. On the original failed calibration's **Look-back**, click **Edit lab** > **CSV import** > **Load corrected export** > **Preview import**. Expect `2 measurements ready to import`. The preview reads `Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.`
2. Under **Saved evidence vs Proposed evidence**, frame **Changed measurements**. GP-BAL01-03 changes from 100,034 to 100,015 mg and GP-BAL01-20 from 100,015 to 100,034 mg. Click **Import 2 measurements** once. Wait for `Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.`
3. Click **Return to failed calibration** and open **Look-back**. Read 49 / 8 / 8 and `16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results.`
4. Scroll to **What the correction changed**. Hold on **Decision summary**, then `Totals are equal before and after.`, **Affected lots** and **Approvals made stale**. Show GP-26Q2 moving from 1 to 0 and GP-26Q4 from 7 to 8. Capture the renewal line below the headline for S23.

**Recovery.** Repeat **Preview import** while the original readings are still saved. If the import result is unclear, use **Check saved measurements** and inspect the two values. When the current lab contains both imported readings, continue from **Return to failed calibration**. Use the spare site from step 1 if the import click itself is missing from the take.

**Rehearsal.** `04-correction-preview`, `04-corrected`.

## 5. Capture the stale refusal and withdraw the draft (R11, R12, R13)

1. **Live only · Rovo state 2.** In the same conversation, send the same prompt. Expect unchanged totals and a stale GP-26Q4 approval. Capture before repairing the hold.
2. For the wide take, start in the failed calibration's **Lots and customers** on GP-26Q4: `Held · older evidence, a new hold is needed`. Click **GP-26Q4** and expand its **Containment** panel marked **Lot**. Hold on `The evidence changed since the hold or approval was recorded. Review the current evidence below and use Repair hold before renewed approval.` and `Release requirements are outstanding.`
3. With the lot status in frame, open Jira's status menu and select the release transition to **Done**. Confirm if prompted. Read the Jira refusal: `Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person.` Hold on the refusal and the unchanged status. Repeat tightly framed for the cold open.
4. On the lot's **Containment** panel, click **Open source calibration <KEY>** to return to the failed calibration, then open **Look-back** and click **Review containment** in the Investigation toolbar; it scrolls to **Lots and customers**. In the GP-26Q2 row, **Open obsolete draft <KEY>** if capturing the draft before withdrawal. Back in the same row, choose **Withdraw draft <KEY>**. Wait for `Customer notice withdrawn. The Jira draft and its edits are preserved.` Click **Open withdrawn draft <KEY>** and show the retained text and `asfound-notice-withdrawn` label.
5. Return to the failed calibration's panel. Click **Impact record** > **Show the record**. Scroll to **Withdrawn customer drafts** and hold on **Original Lab revision** and **Superseding Lab revision**. Stop there and keep the record's **Stored evidence** section out of frame.

**Recovery.** Repeat the transition from the same GP-26Q4 status before **Repair hold**. A permission error, timeout, setup verification reference or validator error needs the F8 check in the script. If withdrawal is unclear, refresh GP-26Q2's row before clicking again. Follow **Resume withdrawal for <KEY>** if offered for that same draft. Reopen the withdrawn draft and Impact record for read only retakes. To refilm the withdrawal click after it has landed, restart on the spare site and draft GP-26Q2 before importing.

**Rehearsal.** `05-refused`, `05-withdrawn-impact`.

## 6. Repair the hold, approve and release (R14, R15, R16)

1. Open the same **GP-26Q4** Jira lot and expand its **Containment** panel marked **Lot**. In **CAL-REF100G-NOV-FAILED**, click **Repair hold**. Wait for `Hold recorded for this source. Release needs second-person approval.`, `A different person needs to approve this source.` and `Held by the fictional sample technician.`
2. With the fictional technician still shown as holder, use the same Jira reviewer to click **Approve release**. Wait for `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` and `Current approval covers this source.`
3. **Live only · Rovo state 3.** In the original conversation, repeat the prompt before releasing. Expect current approval on the corrected evidence. Use F3 if the live replies cannot support the three state sequence.
4. Open Jira's status menu and choose the transition to **Done**. Confirm if prompted. Capture **Done** in Jira and `Jira status Done.` in the same lot's **Containment** panel marked **Lot**.

**Recovery.** On an unclear hold or approval, reread the source in **GP-26Q4** using **Retry** on the alert or **Refresh** in the toolbar. If the refreshed sample is awaiting approval and the holder is still the fictional technician, continue to **Approve release**. If the refreshed lot shows a real holder, restore the standard sample on the spare site. Current approval means proceed to the transition. If Jira already shows **Done**, capture the result again or use the spare site from step 1 for another transition take.

**Rehearsal.** `06-released`.

## 7. Preview 14 July and clear (R17)

1. On the lot's **Containment** panel, click **Open source calibration <KEY>** to return to the same failed calibration, then open **Look-back** > **Measurement timeline**. Find **Linked onset candidates**. Identify the 14 July marker by the number beside its candidate in the list.
2. **Live only · Teamwork Graph.** If the actual Graph query shows the 14 July candidate labelled **Teamwork Graph: two links away**, capture the Graph line including its caveat and click the matching marker. For F5, click the 14 July **Direct Jira link** marker instead.
3. Hold on `Requiring review: 16 to 11.` and 54 still conforms, 4 now fails, 7 indeterminate. Click **Clear preview**. Confirm 49 / 8 / 8 and 16 results needing review again. GP-26Q4 stays **Done**.

**Recovery.** Click **Clear preview** and select the same marker again. If Graph is unavailable, retake with the direct Jira link and use F5. Leave the onset unsaved.

**Rehearsal.** `07-july-preview` uses the direct Jira link. `07-cleared`.

## Reset between rehearsals

On the disposable rehearsal site only, open **Configure**, expand **Reset sample lab**, type `RESET`, click **Reset sample lab** and wait for `Sample lab reset. Settings retained.` Customer notice drafts remain in Jira with their labels and edits. Click **Run guided setup**, run **Self-test** and start from step 1 using the new failed calibration and lot keys. For a clean recording retake with no earlier draft in the space, start on the fresh spare site.

**Rehearsal.** `07-reset`.

## Pickups and edit checks

| Beat | Expected frame | Recovery |
|---|---|---|
| B1 cold open, S04 | `The totals didn't change: 49, 8, 8.` and `So why did Jira stop the shipment?` | Use the tight R12 refusal from step 5. If that refusal cannot be captured, use F1 and update the question card to match. |
| B2 balance, R1 | `Fictional sample reading: +80 mg as-found error.`; 100.080 g is the derived fictional sample reading. | Retake the physical pickup independently. Use the shortened F7 cut if the display cannot show that reading. |
| O4 or F3 challenge, R3 | Under **Test yourself**, click **Show the challenge**. For O4, in **2. Swap two readings** choose **No, the totals stay the same**, then **Reveal answer**. For F3, on each of the three cards choose a prediction before **Reveal answer**. | Click **Reset challenge** to capture the cards again before the correction. |
| B13 close, S39 to S41 | `49 still conform, 8 now fail, 8 indeterminate`. Before shows B and C and current approval. After shows C and renewed approval. Then `Same totals. Different customer.` and `Containment`. | Return to the film kit cards. Check the draft English captions against the recorded voiceover. |
