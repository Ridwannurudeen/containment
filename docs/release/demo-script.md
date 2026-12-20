# Containment demo script (3:50 cut, for owner recording)

Recording-ready script for the Codegeist 2026 video. This revision applies the owner-approved film and story changes from section 6 of the approved round 2 plan and the notes in the final agreed plan amendments. Nothing here is recorded, uploaded or submitted until the owner says so. The shot-by-shot breakdown, capture settings and pre-flight checklist are in [shot-list.md](shot-list.md). Use [recording-sequence.md](recording-sequence.md) for clicks and expected screen text.

Labels were checked against `beac0dd` and the in-flight lane commits named in each beat: feat-pick at `93183c0` and `a0e7796` (judge-selected control and guided picks), esc-lot at `1359486` and esc-cal at `d6f4b43` with its shared-wording amendment pending (post-release escalation), and rovo-lot at `1ace0fa` (escalation routing). Re-pin every citation to the exact commit deployed to the judged app at pre-flight P1 before recording, and confirm every in-flight feature on that build. Paths are relative to the app repository root. Lines marked **confirm on first take** are rendered values the code supports but no test pins to that exact screen. Items marked **[LIVE]** must be captured on the judged build before they can be used. Markers are production notes and never appear on screen or in the voiceover.

## Rules this script obeys

| Rule | Source | How the script meets it |
|---|---|---|
| Video "less than five (5) minutes" | `research/08-rules-and-grand-prize-audit.md:38` (Codegeist rules) | Core cut is 3:50 (230 s, 6,900 frames). Optional inserts add at most 25 s, so the longest cut is 4:15 (255 s, 7,650 frames). |
| Video "shows the Project functioning" | same row | Every product claim is filmed live on the judged build. No mocked Jira screens, refusals, releases or Rovo replies. |
| Show "any relevant bonus prize specifics" | same row (overview) | Native Rovo agent in B13 (Best Agents inclusion gate 6) and the Teamwork Graph-only clue in B13 (Best Teamwork Graph integration inclusion gate 10). Both are gated on live proof and have fallbacks. Gates: `docs/release/bonus-writeups.md:69`, `:127`. |
| Public on YouTube, in English, real owner narration, English captions | same row; `docs/release/checklist.md:100`; Filming plan notes below | The owner records the narration and uploads the cut public. English SRT captions are built from this script and corrected against the final voiceover. Film evidence locks at Tue 13:30; the owner then finishes the edit, uploads the cut public, and verifies signed-out public playback and captions before submission. |
| No third-party trademarks, copyrighted music or other material without permission | same row; audit risk 7 at `research/08-rules-and-grand-prize-audit.md:77` | Original or licensed music only. Cover maker plates on the balance and weight. Cite standards by number only. No customer logos. |
| Function as depicted in the video | `research/08-rules-and-grand-prize-audit.md:35` | Film only the build judges install (P1). The live-proof list at the end of this file must be complete before the cut is locked. |
| Fictional data labelled | `docs/numbers.md:3` | The app prints "Fictional Customer B" and the fictional technician note. A persistent "Fictional sample data" tag sits on every product and card frame except the rewind scrub and the labelled balance close-up. |
| No em or en dashes, plain human narration, no AI attribution | owner rule | Checked mechanically before commit. No tool or model is named in any film text. |
| No private identifiers | owner rule | No install link, app id, site names, cloud ids or personal domain appears in frame, on a card or in a caption. The top bar is cropped (capture settings). |

## The question

> **I approved this lot. The lab corrected two readings. Sixteen results still need review. So why won't Jira release it?**

The film opens on the actual Containment validator refusal in Jira, with lot GP-26Q4 already approved and its headline totals unchanged. The question card then states the same idea in seven words: "The totals didn't change: 49, 8, 8." / "So why would Jira block the release?" The film rewinds to the failed reference weight, runs the canonical investigation forward, lets the judge-selected control show other exchanges that keep the totals and move one customer, and lands on the same refusal. It stays with the refusal through the withdrawal and a second refusal, then explains Forge SQL and the Jira workflow validator before the repair, approval and release. A clearly labelled separate investigation shows two real people enforcing the second-person rule. Verified Rovo and Teamwork Graph evidence follows, and the close lands on 151, 52 and 16 and the strongest completed independent evidence.

## What changed in this revision

| # | Owner-approved change | Before | Now |
|---|---|---|---|
| C1 | Replace the old halt wording with "block the release" | Question card and captions used the old halt wording, and the narration said "Jira refused" | Question card and captions say "So why would Jira block the release?"; the narration says "Jira blocks the release". No old halt wording for the release action remains in any file, card or caption. |
| C2 | Open on the actual refusal with the approved line | "A second person approved this lot's release. Jira refused it anyway." | "I approved this lot. The lab corrected two readings. Sixteen results still need review. So why won't Jira release it?" |
| C3 | Show the judge-selected control | Optional three-preset preview later in the film | B6: Configure **Preview the correction** > **Choose two readings**, guided picks 03 ↔ 18 (control), 03 ↔ 17 and 03 ↔ 20 (canonical example), each recomputed by the engine, preview only. |
| C4 | Keep continuous production footage, including the renewed refusal after withdrawal | Withdrawal, then straight to repair | R2 to R16 captured in one continuous OBS recording. B9 shows the stale refusal (R11b), the withdrawal (R12a) and the preserved draft with the human edit (R12b), the renewed refusal after withdrawal (R12c), then the Impact record (R12d). |
| C5 | Explain Forge SQL and the Jira workflow validator, and name Forge | Not in the film | B10 card and narration: Forge app for Jira; Forge SQL stores evidence, holds and approvals; a Jira workflow validator checks approval on the release transition. |
| C6 | Add a clearly labelled separate two-person investigation | Not in the film | B12: separate site, two real authorized accounts, alternate exchange 03 ↔ 17, holder self-approval disabled, second person approves, release completes. Labelled on a chapter card and a persistent lower third. |
| C7 | Show verified Rovo and Graph evidence; post-release escalation only where it strengthens | Rovo and Graph beats already present | B13 keeps the three-state Rovo conversation and the Graph-only clue, both only if live-verified. Post-release escalation moves to optional insert O1. |
| C8 | Close on 151, 52 and 16 and the strongest completed independent evidence; caption the two sixteens separately | Close was before/after columns only | B14 closes on 151, 52 and 16, the evidence-at-lock card and the tagline. The opening caption reads "16 results still need review." The close caption reads "16 of 151 exchanges change the customer list." and "The 16 are included in the 52." |
| C9 | Move retry details out of the Devpost narrative | Devpost carried confirmation and retry paragraphs | The Devpost points to the judge guide's troubleshooting table and Save confirmations and recovery section. No judge-guide edit was needed; see the lane report. |
| C10 | Timing | 4:30 core, 4:45 with inserts | 3:50 core (230 s), 4:15 hard cap (255 s); optional inserts add at most 25 s. Every shot has a timecode and the shot list sums to 6,900 frames. |
| C11 | Filming plan notes | Dry voiceover line, no playback check | Real owner narration, English captions, a Tue 13:30 lock for every external evidence line cited in the film, then the finished edit, upload and a public YouTube playback check before submission. |

## Core cut: 3:50 (230 s, 6,900 frames)

Narration is written for at most 2.3 words a second (most beats run 1.5 to 2.2), leaving room for clicks and holds. Word counts are in brackets. Spoken numbers come from `docs/numbers.md`, `docs/validation/swap-experiment.md`, `docs/validation/reference/swap-census.md` or the approved brief as noted. Every sample number on screen comes from the app, not from an overlay, except the question card, the three named cards (S34, S49, S50) and the editorial captions listed in the shot list.

| Beat | In | Out | Seconds |
|---|---|---|---:|
| B1 Cold open: the refusal | 0:00.0 | 0:13.0 | 13.0 |
| B2 Rewind: the failed weight | 0:13.0 | 0:23.0 | 10.0 |
| B3 The look-back and the totals | 0:23.0 | 0:38.0 | 15.0 |
| B4 Customers affected and B's edited draft | 0:38.0 | 0:50.5 | 12.5 |
| B5 The original approval | 0:50.5 | 1:01.0 | 10.5 |
| B6 Judge-selected control: choose two readings | 1:01.0 | 1:21.0 | 20.0 |
| B7 The corrected export | 1:21.0 | 1:34.0 | 13.0 |
| B8 Same totals, decision changed | 1:34.0 | 1:57.0 | 23.0 |
| B9 Stale refusal, withdrawal, renewed refusal | 1:57.0 | 2:19.0 | 22.0 |
| B10 Why the release is blocked: Forge SQL and the workflow validator | 2:19.0 | 2:31.0 | 12.0 |
| B11 Repair, approve, release | 2:31.0 | 2:45.0 | 14.0 |
| B12 Separate investigation: two people | 2:45.0 | 3:05.5 | 20.5 |
| B13 Verified native evidence: Rovo and Teamwork Graph | 3:05.5 | 3:28.0 | 22.5 |
| B14 Close: 151, 52 and 16 and independent evidence | 3:28.0 | 3:50.0 | 22.0 |
| **Total** | | | **230.0** |

### B1. Cold open: the refusal (0:00.0 to 0:13.0, 13.0 s)

- **Screen.** Jira work item `Lot: GP-26Q4` (summary format at `forge/src/jira.ts`), status lozenge visible. Cursor opens the configured release transition (normally to **Done**). Jira shows the Containment validator refusal. Punch in on its first sentence, "Release requirements are outstanding.", and the unchanged status.
- **Refusal text.** "Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person." (`forge/src/containment.ts`). Jira's own dialog wraps it; record whatever Jira actually shows (confirm on first take).
- **Opening caption.** From 0:01.0 to 0:07.5 an editorial caption reads "16 results need review." This is the first of the two sixteens: 16 results (the flagged readings) need review. It is captioned separately from the close.
- **0:07.5.** Cut to the question card: line 1 "The totals didn't change: 49, 8, 8." (numbers in Cascadia Mono), line 2 "So why would Jira block the release?"
- **Narration.** "I approved this lot. The lab corrected two readings. Sixteen results still need review. So why won't Jira release it?" [20] The caption cue reads "16 results still need review." for the third sentence.
- **Must be on screen.** The refusal and the status before and after. Lower third from 0:01.0: "Fictional sample lot". Fictional tag in the corner.
- **Proof.** Uses take R11a (after the correction, approval stale). Never R5. B9 shows the same state inside the continuous wide take R11b. **[LIVE]** L1.

### B2. Rewind: the failed weight (0:13.0 to 0:23.0, 10.0 s)

- **Screen.** 0.5 s reverse scrub of B1 footage (picture only, 15 frames), then close-up: a 100 g weight set on a balance pan; display settles on **100.080 g**. Lower third from 0:15.0 (f450): "Fictional sample reading: +80 mg as-found error."
- **Narration.** "A hundred gram reference weight should read one hundred grams. It reads one hundred point oh eight oh. Eighty milligrams heavy." [21]
- **Rules.** Plain asset tags over maker plates. If the balance cannot display 100.080, use a clearly labelled overlay; never show a different real reading as the sample. No fictional tag on the scrub or the balance frame; the fictional-reading lower third labels S06.
- **Sources.** 80 mg: `docs/numbers.md:23`. 100.080 g is 100 g plus 80 mg, derived; not a figure in `numbers.md`.

### B3. The look-back and the totals (0:23.0 to 0:38.0, 15.0 s)

- **Clicks.** Open the Jira work item `Failed calibration: CAL-REF100G-NOV-FAILED` (`shared/sample-lab.ts`). Open the **Look-back** issue panel (`forge/manifest.yml`). If the rail shows, choose **Dismiss walkthrough** first (`forge/ui/src/Walkthrough.tsx`).
- **Screen.** Heading "Look-back: REF-100G" and the consequence sentence under it (`forge/ui/src/lookback.ts`). Then punch in on "Saved policy, Step change:" and the three counts (`forge/ui/src/Panel.tsx`; "Step change" at `forge/ui/src/lookback.ts`), and one scroll to **Traceability chain** with the REF-100G "65 measurements" node.
- **Narration.** "When a reference fails calibration, Containment runs the look-back inside Jira. Sixty-five measurements are in scope: forty-nine still conform, eight now fail, eight are indeterminate. Sixteen results need review." [29]
- **Must be on screen.** "49 still conforms", "8 now fails", "8 indeterminate"; "65 measurements". Lower third: "Fictional sample: Mass chain v3, Step change policy."

### B4. Customers affected and B's edited draft (0:38.0 to 0:50.5, 12.5 s)

- **Clicks.** In **Lots and customers**, hold on the table naming Fictional Customer B and Fictional Customer C. Choose **Review containment** in the Investigation toolbar (an in-panel link, `forge/ui/src/App.tsx`); it scrolls to **Lots and customers** (`forge/ui/src/Panel.tsx`). On GP-26Q2 choose **Draft notice** (`forge/ui/src/Panel.tsx`). Click **Open draft <KEY>** and cut to the Jira work item `Draft customer notice: GP-26Q2` (`forge/src/jira.ts`). Type one short fictional note into the description, for example "Please confirm the lot numbers before sending.", and save it. Leave the draft unsent.
- **Must be on screen.** The consequence sentence naming Fictional Customer B and Fictional Customer C, the saved human edit in the draft description, and the untouched draft status. Lower third: "Draft, unsent".
- **Do not show.** The draft's customer line as a caption. The Impact record's **Stored evidence** section (`forge/ui/src/Impact.tsx`), which prints the **Confirmed by (Atlassian account ids)** list inline; the panel itself shows only `Confirmed by N Jira users` (`forge/ui/src/Panel.tsx`).
- **Narration.** "Two shipped customers need review: B and C. We draft B's notice in Jira, add a short human note, and leave it unsent." [23]
- **Sources.** `docs/numbers.md:34-39`, `:44`.

### B5. The original approval (0:50.5 to 1:01.0, 10.5 s)

- **Clicks.** In **Lots and customers**, select **GP-26Q4** to open the Jira lot, then expand its **Containment** panel marked **Lot** (`forge/manifest.yml`); only the failed calibration has a **Look-back** panel. The lot panel opens on "Lot GP-26Q4", "Jira status ..." and "Held by the fictional sample technician." Under the source calibration section, choose **Approve release** (`forge/ui/src/Panel.tsx`, the lot panel's per-source button).
- **Must be on screen, after the click.** "Second-person approval is current for the held source calibration.", "Current approval covers this source." and "The current evidence satisfies the release requirements." (confirm on first take). The confirmation reads `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` The lot stays unreleased.
- **Alternative route.** Approve from the failed calibration's **Lots and customers** instead (lot-level **Approve release**, `forge/ui/src/Panel.tsx`); that row then reads "Held · second-person approval recorded" with "Approval applies to this evidence only." and the fictional technician note. Use the lot source route for the hero takes R6 and R13, as in the rehearsal.
- **Narration.** "The unshipped lot, GP-26Q4, is held by the sample's fictional technician. We approve that hold as the second person." [19]
- **Proof.** **[LIVE]** L2.

### B6. Judge-selected control: "Choose two readings" (1:01.0 to 1:21.0, 20.0 s)

- **Where.** An administrator opens the app's Configure page on the judged build. The preview runs in memory on the original fictional mass-v3 sample under Step change. It is read-only: nothing is saved, held or released, and Jira work items stay at zero. Every value below is computed by the engine for the chosen pair; the shortcuts only select the pair. This beat is filmed as a separate read on Configure (take R17) and does not alter the canonical investigation.
- **Clicks.** In **Preview the correction**, expand **Choose two readings** (`forge/static/index.html`, feat-pick lane). Hold on the line "Preview only, nothing saved. Uses the original fictional sample under Step change." Click **03 ↔ 18 (control)**, then **Recalculate exchange** (`forge/static/admin.ts`). Click **03 ↔ 17**, then **Recalculate exchange**. Click **03 ↔ 20 (canonical example)**, then **Recalculate exchange**. Each shortcut shows "Readings selected. Recalculate exchange to see the result." until **Recalculate exchange** is pressed.
- **Must be on screen.** The three guided buttons, the disclosure line, and for each pick the comparison: 49 still conforms, 8 now fails, 8 indeterminate, and the shipped customers needing review. 03 ↔ 18 (control): every verdict stays the same and Fictional Customers B and C remain. 03 ↔ 17: totals unchanged; Fictional Customer B leaves review and Fictional Customer C stays. 03 ↔ 20 (canonical example): totals unchanged; Fictional Customer B leaves review and Fictional Customer C stays (the canonical corrected export). Also hold the census line beside the control: "Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list. The 16 are included in the 52." and the line "Renewing a hold after any saved exchange other than 03 ↔ 20 needs a second person." (confirm both on first take on the judged build; they are in review at feat-pick commit `a0e7796`).
- **Narration.** "Preview any eligible exchange before setup. Choose two readings. The control, 03 with 18: every verdict stays the same; B and C remain. 03 with 17: same totals; B leaves review, C stays. The engine computes it. Nothing is saved." [40]
- **On-screen caption.** Lower third: "Judge-selected preview: fictional sample, nothing saved."
- **Sources.** `docs/validation/swap-experiment.md:42-44` (three outcomes for GP-BAL01-03: 03 ↔ 18, 03 ↔ 14 and 03 ↔ 20), `docs/validation/reference/swap-census.md:78` (03 ↔ 17: shipped customer C; lot counts 0 / 0 / 8 / 8) and the census table for 03 ↔ 18 (B and C) and 03 ↔ 20 (C), the feat-pick amendment brief (shortcuts, census and second-person wording).
- **Proof.** **[LIVE]** L6. The feature is in the feat-pick lane (`w3-feat-pick`, `93183c0` and `a0e7796`) and must be present in the judged build. If it is absent, use F4.

### B7. The corrected export (1:21.0 to 1:34.0, 13.0 s)

- **Clicks.** Back on the failed calibration, choose **Edit lab** (`forge/ui/src/App.tsx`). Open the **CSV import** tab (`forge/ui/src/Lab.tsx`). Choose **Load corrected export** (`forge/ui/src/Lab.tsx`), then **Preview import** (`forge/ui/src/Lab.tsx`). The heading reads "2 measurements ready to import" (template at `forge/ui/src/Lab.tsx`). After **Preview import**, the verdict line reads: "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8." (`forge/ui/src/Amendment.tsx`; pinned by `forge/ui/test/amend.test.tsx`). Frame **Changed measurements** (`forge/ui/src/Amendment.tsx`) under **Saved evidence vs Proposed evidence**: GP-BAL01-03 shows 100,034 to 100,015 mg, GP-BAL01-20 shows 100,015 to 100,034 mg, IDs, times and lots unchanged. Choose **Import 2 measurements** (template `Import {preview.length} measurements` at `forge/ui/src/Lab.tsx`). Choose **Return to failed calibration** (`forge/ui/src/App.tsx`).
- **Narration.** "Then the lab sends a corrected export. Two readings were swapped between lots. Containment previews the change before anything is saved. We import the two rows." [26]
- **Sources.** Values at `docs/numbers.md:96-97`. On screen only; not spoken.

### B8. Same totals, decision changed (1:34.0 to 1:57.0, 23.0 s)

- **Screen, in order.** (1) The counts header: 49, 8, 8, unchanged, in the same framing as B3. (2) The consequence sentence: "16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results." (`forge/ui/src/lookback.ts`). (3) Scroll to **What the correction changed** (`forge/ui/src/Reversal.tsx`) and punch in on **Decision summary** (`forge/ui/src/DecisionDelta.tsx`): "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence." (4) One scroll to "Totals are equal before and after." (`forge/ui/src/Reversal.tsx`) and **Affected lots**, with GP-26Q2 1 to 0 and GP-26Q4 7 to 8 in the "Needing review before" and "Needing review after" columns. (5) **Approvals made stale** (`forge/ui/src/Reversal.tsx`).
- **Caption (editorial, last 1.8 s of S28).** "Totals unchanged. Decision changed."
- **Narration.** "Same totals: forty-nine, eight, eight. Sixteen still need review. Nothing moved. But the decision did. Customer B leaves review. C stays. The unshipped lot picks up one more flagged reading, seven to eight. And its approval no longer covers the corrected evidence." [42]
- **Must not show.** The approver's display name in the stale-approval line (`forge/ui/src/Reversal.tsx`) unless the account is a neutral demo account (pre-flight P3 in the shot list). Blur otherwise.
- **Thumbnail.** The Decision summary headline frame.
- **Sources.** `docs/numbers.md:35-44`.

### B9. Stale refusal, withdrawal, renewed refusal (1:57.0 to 2:19.0, 22.0 s)

This beat is continuous production footage from the canonical investigation (R2 to R16, one OBS recording on site B). Nothing is reset or reordered between the refusal, the withdrawal and the renewed refusal.

- **Clicks.** (1) On GP-26Q4's own **Containment** panel marked **Lot** (R11b, continuous), hold on "The evidence changed since the hold or approval was recorded..." and "Release requirements are outstanding." (`forge/ui/src/Panel.tsx`), then attempt the Jira release transition. Jira shows the Containment refusal; status unchanged; hold 3 s on the refusal. (2) R12a: on the failed calibration's **Look-back**, choose **Withdraw draft** followed by the draft's key (button text `Withdraw draft {issueKey}` at `forge/ui/src/Panel.tsx`). Wait for `Customer notice withdrawn. The Jira draft and its edits are preserved.` (3) R12b: cut to the Jira draft: the text and the human note from B4 are intact, and the label `asfound-notice-withdrawn` is present (`forge/src/containment.ts`; added at `forge/src/jira.ts`). (4) R12c: immediately after, attempt the same release transition again. Jira still refuses and the status stays unchanged. (5) R12d: choose **Impact record** (in-panel link, `forge/ui/src/App.tsx`), open **Show the record** (`forge/ui/src/Impact.tsx`), one keyboard Page Down per section to **Withdrawn customer drafts**, and hold 3 s on "Original Lab revision" and "Superseding Lab revision". Stop there and keep the record's **Stored evidence** section out of frame.
- **Must be on screen.** The stale line, the refusal and the unchanged status; the withdrawal confirmation; the preserved human edit and the withdrawn label in Jira; the renewed refusal and unchanged status; both Lab revisions in the Impact record. Lower third on S32: "Still refused after withdrawal".
- **Narration.** "We try to release the corrected lot. Jira blocks the release, and the status stays put. B's draft is now obsolete, so we withdraw it. Its text and our edit stay in Jira, labelled withdrawn. We try again. Still blocked. The impact record keeps both revisions." [46]
- **Proof.** **[LIVE]** L1, L3, L4, L13, L15.

### B10. Why the release is blocked: Forge SQL and the workflow validator (2:19.0 to 2:31.0, 12.0 s)

- **Screen.** A static explanatory card in the question-card and close-card style (background `#F4F5F7`, ink `#172B4D`, accent `#0C66E4`, Segoe UI Semibold, fictional tag). Three lines, each legible from frame 8 and static to the last frame:
  1. "Containment is a Forge app for Jira."
  2. "Forge SQL stores the lab evidence, holds and approvals."
  3. "A Jira workflow validator checks the approval against the current evidence at the release transition."
- **Narration.** "Containment is a Forge app for Jira. Forge SQL stores evidence, holds and approvals. A Jira workflow validator checks approval on the release transition." [24]
- **Why here.** The card answers the question the two refusals raise, before B11 shows the same transition succeeding once the hold and approval are renewed.
- **Sources.** `forge/manifest.yml` (native Forge app, `jira:workflowValidator` named Containment release gate), `docs/data-flows.md` (Forge SQL storage and workflow enforcement).

### B11. Repair, approve, release (2:31.0 to 2:45.0, 14.0 s)

- **Clicks.** In GP-26Q4's **Containment** panel marked **Lot** (R13), under its source choose **Repair hold** (`forge/ui/src/Panel.tsx`). Wait for `Hold recorded for this source. Release needs second-person approval.` Confirm the renewed hold still reads "Held by the fictional sample technician." The same reviewer clicks **Approve release**; the refreshed source reads "Current approval covers this source." In Jira, complete the release transition (R15). The lot moves to the configured release status (`Jira status Done.`).
- **Narration.** "The fictional technician holds the lot again on the corrected data. We approve as the second person. This time, Jira lets the transition through." [24]
- **Proof.** **[LIVE]** L5.

### B12. Separate investigation: two people (2:45.0 to 3:05.5, 20.5 s)

- **Label.** This is not the canonical GP-26Q4 sample run. It is a separate investigation on its own fresh site and sample, run by two real authorized Jira accounts (Person A and Person B), with the alternate exchange 03 ↔ 17. It is separate evidence of the second-person rule, not independent evidence. A chapter card opens the beat: "Separate investigation: two people." A persistent lower third from the first footage shot to the last reads "Separate investigation: two people, exchange 03 ↔ 17, two Jira accounts." The film never mixes this footage into the canonical investigation.
- **Values.** In the prepared 03 ↔ 17 CSV, reading GP-BAL01-03 carries 100011 mg (was 100034 mg) and reading GP-BAL01-17 carries 100034 mg (was 100011 mg). Do not use the preset **Load corrected export** here: it swaps 03 ↔ 20 and keeps the fictional technician holder, so the self-approval check would not fire. Prepare the alternate CSV by extracting only the header line and lines 29 and 43 from `docs/validation/original-export.csv`, then swapping the two value cells (do not edit the full export in place: it has 71 data rows, and the parser maps every supplied row so the import button counts them all). The whole file is three lines: `id,instrumentId,at,value,lot`; `GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100011,GP-26Q2`; `GP-BAL01-17,BAL-01,2026-10-01T09:00:00.000Z,100034,GP-26Q4`. Paste those three lines into **CSV contents** (the text area), or save them as a file and select it in **CSV file** (the file input). Confirm the preview heading reads "2 measurements ready to import" and the button reads **Import 2 measurements** before importing.
- **Actions (takes R18a to R18g, one continuous capture per browser session).** (1) Person A gives the original approval on GP-26Q4's **Containment** panel marked **Lot**: "Current approval covers this source." (2) On the failed calibration, **Edit lab** > **CSV import**: paste the three-line 03 ↔ 17 CSV into **CSV contents** or select the saved file in **CSV file**, **Preview import** (confirm "2 measurements ready to import" and the button **Import 2 measurements**; verdict line reads 49 / 8 / 8 with 16 results need review; Fictional Customer B leaves review, Fictional Customer C stays in review; GP-26Q4 rises from 7 to 8), **Import 2 measurements**, **Return to failed calibration**. (3) Person A attempts the release transition in Jira: refused, status unchanged. (4) Person A chooses **Repair hold**; "Hold recorded for this source. Release needs second-person approval." The new hold belongs to Person A, a real user, because this is not the designated solo exchange. (5) Person A's **Approve release** is disabled with the reason "You placed this hold, so a different person must approve it." (confirm on first take; `forge/src/containment.ts`). (6) Person A attempts the release transition again: refused, status unchanged. (7) Person B signs in, opens the lot's **Containment** panel, chooses **Approve release**: "Current approval covers this source." Person B completes the release transition: status Done.
- **Narration.** "A separate investigation, run by two people. The lab swaps readings 03 and 17. The release is refused. Person A repairs the hold, but cannot approve it: a different person must. One more try is refused. Person B approves, and Jira releases the lot." [44]
- **Sources.** Alternate values: `docs/validation/original-export.csv:29,43`. Outcome for 03 ↔ 17: `docs/validation/reference/swap-census.md:78` (49 / 8 / 8, lot counts 0 / 0 / 8 / 8, shipped customer C only). The three-outcome table at `docs/validation/swap-experiment.md:42-44` covers 03 ↔ 18, 03 ↔ 14 and 03 ↔ 20, not 03 ↔ 17. Self-approval refusal: `forge/src/containment.ts` (`You placed this hold, so a different person must approve it.`), `docs/validation/swap-lifecycle.md:44-45` on `w3-evidence` at `9cfe935` (not yet merged into this revision): 150 human holders refused self-approval on non-preset exchanges; 1 designated solo exchange.
- **Proof.** **[LIVE]** L12. Pending the owner's two-person session on the judged build. If it is not captured on two real accounts, use F3; never stage or mock it.

### B13. Verified native evidence: Rovo and Teamwork Graph (3:05.5 to 3:28.0, 22.5 s)

- **Rovo (3:05.5 to 3:16.5).** Recorded live in one conversation at three moments: state 1 after B5's approval (capture R7), state 2 after the correction and before **Repair hold** (R10), state 3 after the new approval and before the release (R14). Do not merge separate conversations. Rovo chat, agent **Containment look-back** (`forge/manifest.yml`). Prompt each time: "For this failed calibration, is a lot held and what does release need?" (conversation starter at `forge/manifest.yml`), with the failed calibration's Jira key appended if Rovo needs it. Lower thirds: "Rovo agent: Containment look-back. State 1: original evidence", then "State 2: corrected evidence", then "State 3: renewed approval". Hold each reply cropped to its key sentence. Show what the reply actually says.
- **Narration, Rovo.** "Ask Containment's Rovo agent. Before the correction: approval current. After it: the approval no longer covers the evidence. After renewal: current again. People decide." [24]
- **Teamwork Graph (3:16.5 to 3:28.0).** Requires Teamwork Graph consent as the organization administrator (pre-flight P8). From GP-26Q4's **Containment** panel marked **Lot**, click **Open source calibration <KEY>** to return to the failed calibration, then open its **Look-back** > **Measurement timeline** > **Linked onset candidates** (`forge/ui/src/Panel.tsx`). Hold on the full Graph line, caveat included: "Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so." Two 14 July markers show: one labelled **Direct Jira link** and one labelled **Teamwork Graph: two links away**, the sample's maintenance follow-up `EV-0714-LABEL` (`shared/sample-lab.ts`). Choose the **Teamwork Graph: two links away** marker. The preview line reads "Requiring review: 16 to 11." Then choose **Clear preview** (`forge/ui/src/WhatIf.tsx`); the saved counts return to 16. Lower third across the Graph shots: "Teamwork Graph, read as the current user."
- **Narration, Graph.** "Teamwork Graph finds a clue two links away. Preview 14 July, and review drops from sixteen to eleven. Nothing is saved." [21]
- **Sources.** `docs/numbers.md:26`, `:39` (baseline preview) and `:109-110`; `docs/release/judge-guide.md` step 7. The offline run confirms "16 to 11" via the direct Jira link. Verify the Graph candidate and its result live.
- **Proof.** Shot after the B11 release. **[LIVE]** L7 and `app.rovo` accepted at deploy, and L10. This beat is the video proof for Best Agents' inclusion gate 6 and Best Teamwork Graph integration's inclusion gate 10. If Rovo is not live-verified, use F5. If Graph is not live-verified, use F6.

### B14. Close: 151, 52 and 16 and independent evidence (3:28.0 to 3:50.0, 22.0 s)

- **Screen.** Three cards in the close-card style, ending on the wordmark.
  1. **Census card (S49, 11.0 s).** Headline in Cascadia Mono: "151 / 52 / 16". Lines: "151 exchanges keep 49, 8, 8." / "52 change which readings are flagged." / "16 of 151 exchanges change the customer list. The 16 are included in the 52." This is the second sixteen: 16 of 151 exchanges change the customer list, and the 16 are counted inside the 52. The narration cues read "16 of 151 exchanges change the customer list." and "The 16 are included in the 52."; the S49 card carries both lines.
  2. **Evidence-at-lock card (S50, 6.5 s).** Headline: "Strongest completed independent evidence". Body: the single strongest completed independent item at the Tue 13:30 lock, in the wording fixed by the evidence-at-lock table below; an independent item requires documented independent participation (not builders or contributors). Default body at the time of writing: "Independent kit audit passed for protocol fidelity only. Calculation and live workflow review pending."
  3. **Tagline and wordmark (S51, 2.5 s; S52, 2.0 s).** The S51 card reads "Same totals." / "Different customer."; the S52 card reads "Containment" alone. "Caught in Jira." is narration and caption only and never appears on a card. End on a still frame with music resolving. No link, no logo wall. The corner tag carries the fictional label.
- **Narration.** "All a hundred and fifty-one exchanges keep the totals. Fifty-two change flagged readings. Sixteen change the customer list, inside the fifty-two." [21] Then the evidence-at-lock sentence from the table below (14 words by default). Then "Same totals. Different customer. Caught in Jira. Containment." [8]
- **Sources.** `docs/validation/swap-experiment.md:3`, `:26`; `docs/validation/reference/swap-census.md` (census wording: 97 keep every verdict, 2 flip verdicts with the same flagged IDs, 36 have different flagged IDs but the same customers, 16 have different customers; the 16 are inside the 52); the final agreed plan amendments.

## Evidence at lock (S50 and its narration)

Every external evidence line cited in the film locks at **Tuesday 13:30**, before the edit is finished and before upload. The S50 card copy and its sentence are chosen once, at that lock, from the highest completed row below. Never claim an item that has not completed. An independent claim requires documented independent participation: the people or organization supplying it are not builders or contributors, and that independence is recorded with the source wording at the lock. The two-person investigation B12, run by two authorized team members, is separate evidence of the second-person rule and is not independent evidence. Show the exact wording agreed with the source, by role only unless written permission to name them is on file, including any unfavourable finding. Keep the replacement text inside the reading hold (about 18 words in total on the card, or extend S50 and trim S51 and S52 by the same seconds; the cut must stay at or under 4:15).

| Priority | Completed item at the lock | Card body (example shape; fill only with real wording) | Narration |
|---|---|---|---|
| 1 | Signed independent metrologist ruling (G3) received and cleared for quotation, with documented independence (the metrologist is not a builder or contributor) | "Independent metrologist ruling, <date>, calculation rules only: \"<exact quote>\"." | Read the card sentence exactly. |
| 2 | Blinded practitioner sessions completed and locked, with documented independent practitioners (not builders or contributors) | "Blinded practitioner study, <n> independent sessions: <actual observed headline only>." | Read the card sentence exactly. |
| 3 | Independent non-contributor production-link install and journey completed with documented independence, or a two-person release completed by two documented independent people who are not builders or contributors (not the B12 team-member run) | "Independent production install completed on the judged build, <date>." or "Independent two-person release completed by two non-contributor accounts on the judged build, <date>." | Read the card sentence exactly. |
| 4 | No independent review of the calculations or live workflow has completed (default at the time of writing). The completed independent practitioner kit audit covers protocol fidelity only. | "Independent kit audit passed for protocol fidelity only. Calculation and live workflow review pending." | "Independent kit audit passed for protocol fidelity only. Calculation and live workflow review pending." [14] |

Completed and available today, and shown on the default S50 card with its scope stated: the practitioner kit passed an independent audit of its fidelity to the protocol (the independent practitioner kit audit). That audit checks the kit's fidelity to the written protocol only; it is not professional validation of the calculations and does not validate the live Jira workflow. The reference calculator and workbook were written by the builders and are not independent evidence (`docs/validation/metrologist-brief.md:19-20`). No practitioner session has been run and no metrologist ruling has been signed.

## Optional inserts

Additive inserts may add **25 s at most** in total (core 230 s plus 25 s = 255 s, the 4:15 hard cap). Each insert is optional and is used only when its live capture is clean and it strengthens the argument; the core cut stands without it. O1 (post-release escalation) is included only where it strengthens the story of B11 and never replaces the core release footage.

| ID | Kind | Where | Seconds | Content | Status |
|---|---|---|---:|---|---|---|
| O1 | Additive | After B11, before B12. Core-relative in 2:45.0. With all inserts: O1a 2:52.0 to 3:00.0, O1b 3:00.0 to 3:04.0 (shifts S38 onward by 19.0 s) | +12 | Post-release escalation on a separate sample lot already in a release status when later evidence requires review (take R19). The lot panel shows the observed status and the shared wording: "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold." Lower third: "Post-release escalation: separate released lot." Narration: "If the lot is already released, Containment shows the status and asks Quality to check whether it shipped, review affected drafts and reassess the hold." [25] Include only if the live capture is clean and the wording is in the judged build (esc-lot `1359486`; esc-cal shared-wording amendment pending). | Source: the approved round 2 plan, section 2, the esc-cal amendment brief. **[LIVE]** L14. |
| O2 | Additive | Inside B5, before **Approve release**. Core-relative in 0:54.5. With all inserts: 0:57.5 to 1:01.5 (shifts S14 onward by 7.0 s) | +4 | Pre-approval refusal on held GP-26Q4 (take R5). Lower third: "Before approval". Narration adds: "Held, with no approval, the transition is blocked." [8] | **[LIVE]** L8. Never reuse in B1 or B9. |
| O3 | Additive | Start of B3, before S07. Core-relative in 0:23.0. With all inserts: 0:23.0 to 0:26.0 (shifts S07 onward by 3.0 s) | +3 | Configure page, **Run guided setup** with the four steps Done and "Guided setup ready. Open the failed calibration to begin." No narration. | Merged. **[LIVE]** L9. |
| O4 | Additive | After B13, before B14. Core-relative in 3:28.0. With all inserts: 3:47.0 to 3:53.0 (shifts S49 onward by 25.0 s) | +6 | Under **Test yourself**, click **Show the challenge**. In card "2. Swap two readings", choose "No, the totals stay the same", then **Reveal answer**, then **Reset challenge**. Narration: "Judges can test themselves. Predict the swap, then reveal what the engine computes." [13] | Merged. Record before the import (take R3). |

O1 to O4 together add 12 + 4 + 3 + 6 = 25 s: 230 + 25 = 255 s, exactly the 4:15 hard cap. If any insert runs longer than planned, drop another insert so the total never exceeds 4:15.

## Fallback cuts

Never show a "pending" or "not verified" card. A beat that cannot be captured live is cut, and its seconds go where this table says. The total stays at or under 4:15 and the core target is 3:50.

| ID | If this fails live | Do this | Seconds go to |
|---|---|---|---|
| F1 | Jira refusal after the correction (L1) | **Plan B for the whole film; the approved opening cannot be filmed without it.** B1 opens on **What the correction changed**: the Decision summary headline, then **Approvals made stale** listing GP-26Q4. Question card becomes "The totals didn't change: 49, 8, 8. So why doesn't the approval count any more?" B9 holds on the renew line (`forge/ui/src/DecisionDelta.tsx`) and "Renew the hold before release." (`forge/ui/src/Panel.tsx`); narration drops "Jira blocks the release, and the status stays put" and ends "...Containment knows the evidence did, and asks for a new hold and approval." B11 drops "This time, Jira lets the transition through" unless L5 is captured. No Jira refusal is shown anywhere, and report the missing live proof. | Same beat lengths; B9 holds longer on the renew line. |
| F2 | Renewed refusal after withdrawal (L13, take R12c) | Do not fake or repeat the first refusal as if it were the second. If no clean take exists, cut S32 (3.0 s) and give its 3 s to the Impact record hold (S33, now 6.5 s). Remove the second-refusal narration sentence "We try again. Still blocked." from the voiceover (B9 drops from 46 to 41 words) and drop its caption cue (cue 36), retiming the remaining B9 cues into the longer S33 hold. Drop the S32 lower third "Still refused after withdrawal" from the edit and from `copy.json` for this fallback. Report the missing live proof. | S33. |
| F3 | Separate two-person investigation (L12) not captured on two real accounts | Cut S38 to S43 (20.5 s). Never stage or mock two people. Give 4 s to S34 (explanation card hold), 2 s to each of S44, S45 and S46 (longer Rovo reply holds), 4 s to S47 (longer Graph line hold), 2.5 s to S49 and 4 s to S50. Report the missing live proof. | S34, S44 to S47, S49, S50. |
| F4 | **Choose two readings** absent from the judged build (L6) | The film cannot claim the judge-selected control. Cut B6 (20 s). Use the saved investigation's existing **Preview a reading exchange** presets 03 ↔ 18, 03 ↔ 14 and 03 ↔ 20 in Lab for 12 s, then give the other 8 s back to B8 holds. Matching fallback narration [27]: "Preview exchanges. 03 with 18 keeps B and C. 03 with 14 also keeps B and C. 03 with 20: B leaves review, C stays. Nothing saved." Matching fallback captions, retimed to the 12 s fallback window at or below 2.3 words a second: "Preview exchanges.", "03 with 18 keeps B and C.", "03 with 14 also keeps B and C.", "03 with 20: B leaves review, C stays.", "Nothing saved." Fictional Customer B leaves review only on 03 with 20; on 03 with 18 and 03 with 14 both B and C remain (the table at `docs/validation/swap-experiment.md:42-44`). Report the missing feature. Never rebuild the control in graphics. | B8 and the Lab presets. |
| F5 | Rovo agent (L7) not verified live, or `app.rovo` rejected at deploy | Cut S44 to S46 (11 s). Use take R3 **Test yourself** extended to 11 s: click **Show the challenge**, choose a prediction on each of the three cards before **Reveal answer**, then **Reset challenge**. Narration: "Test yourself. Predict the swap's effect, the 14 July look-back, and who leaves review. Then reveal the engine's answer. Nothing is saved." [22] F5 removes the video proof for Best Agents' inclusion gate 6 ("The video shows the agent answering on the judged build."); re-check that gate before selecting Best Agents. | S44 to S46 (11 s). |
| F6 | Teamwork Graph not live (consent, or the two-link candidate is unavailable) | Keep S47 and S48 on the marker labelled **Direct Jira link**. Frame below the Graph status line and omit the Graph lower third. Narration: "Preview 14 July as the onset, and review drops from sixteen to eleven. Nothing is saved." [15] Make no Graph claim anywhere in the film. Best Teamwork Graph integration's inclusion gate 10 is then unmet. | No change. |
| F7 | Withdraw draft (L3) | Move to the spare site and restart (see the capture plan). If it cannot be captured at all, do not stage it: start B9 at B11 and give its 22 s to B8 and B11 holds; report the gap. | B8, B11. |
| F8 | Physical balance cannot show 100.080 | Labelled overlay on the real balance, or cut S06 to 4.5 s and give 5 s to B3. | B3. |
| F9 | Any take where Jira shows "The release gate could not verify current evidence..." (`forge/src/index.ts`), a refusal ending in "Verification reference ...", or "Jira did not confirm the check outcome..." (`forge/src/containment.ts`) | That take is not proof of the stale-approval gate: the first is the catch path, the other two come from the Run guided setup probe. Retake after fixing setup. Never cut it in as a refusal. | Retake. |

## Live-proof requirements

Each claim shown must be filmed live on the judged build. Simulated enforcement is never presented as real. Log each item in the release checklist with the build, date and take number before the cut is locked.

| ID | Claim on screen | What the take must show | Checklist item |
|---|---|---|---|
| L1 | The release transition is refused while the approval covers older evidence | Take R11: after **Import 2 measurements**, GP-26Q4's own **Containment** panel marked **Lot** shows "The evidence changed since the hold or approval was recorded..." and "Release requirements are outstanding."; the actual configured release transition is attempted from Jira; Jira shows the Containment refusal; the status is the same before and after, in one continuous take. R11a is the tight take for B1; R11b is the wide continuous take for B9. | `docs/release/checklist.md:88` (row 19) **[LIVE]** |
| L2 | GP-26Q4's hold is approved by a different person than the holder | The fictional technician's hold and the approval by the recording account; the lot panel reads "Current approval covers this source." and "Second-person approval is current for the held source calibration." | judge guide step 3 |
| L3 | The obsolete draft is withdrawn, text and human edit kept, labelled | **Withdraw draft**, then the Jira work item with the `asfound-notice-withdrawn` label, the original text and the human note added in B4. | judge guide step 5 |
| L4 | The impact record keeps both evidence versions | **Withdrawn customer drafts** with original and superseding Lab revisions. | judge guide step 5 |
| L5 | Jira releases after renewed approval | **Repair hold**, **Approve release**, then the actual Jira transition succeeding, in one sequence (R13, R15). | `docs/release/checklist.md:89` (row 20) |
| L6 | Judge-selected control computes other exchanges without saving | Configure **Preview the correction** > **Choose two readings** on the judged build. Guided picks 03 ↔ 18 (control: every verdict stays the same, B and C remain), 03 ↔ 17 (same totals, B leaves, C stays) and 03 ↔ 20 (canonical example: same totals, B leaves, C stays), each after **Recalculate exchange**; the preview-only disclosure, the census line and the second-person line; zero Jira writes. | feat-pick lane; the feat-pick amendment brief |
| L7 | The Rovo agent's three answers | One conversation, three moments (after approval, after correction, after renewal), real replies, `app.rovo` accepted at deploy. | `docs/release/checklist.md:17`; Best Agents gate 6 |
| L8 | Refusal before approval (O2 only) | Take R5, labelled "Before approval". | `docs/release/checklist.md:86` (row 17) |
| L9 | Setup in one button (O3 only) | Four steps Done on the judged build, and "Guided setup ready. Open the failed calibration to begin." | judge guide step 1 |
| L10 | Graph-only clue (B13) | Marker labelled **Teamwork Graph: two links away** from a live Graph query, with the Graph line and its caveat, preview "Requiring review: 16 to 11.", then **Clear preview** restoring 16. | `docs/release/checklist.md:38`; Best Teamwork Graph integration gate 10 |
| L11 | Sample counts and consequences | 49 / 8 / 8 / 16, B and C, then C, GP-26Q2 1 to 0, GP-26Q4 7 to 8, read from the app, matching `docs/numbers.md`. | items 13, 14 and 16, `docs/release/checklist.md:79-82` |
| L12 | Separate two-person investigation | Two real authorized accounts on a separate site: original approval; 03 ↔ 17 CSV import made of only the header and lines 29 and 43 of `docs/validation/original-export.csv` with the value cells swapped (GP-BAL01-03 100011 mg, GP-BAL01-17 100034 mg), pasted into **CSV contents** or selected in **CSV file**, with the preview heading "2 measurements ready to import" and the button **Import 2 measurements**; stale refusal; Person A repairs the hold; Person A's **Approve release** disabled with "You placed this hold, so a different person must approve it."; release again refused; Person B approves ("Current approval covers this source."); release transition succeeds to the release status. | checklist rows 18 and 20; plan section 5, Mon 09:30 to 12:00 |
| L13 | Renewed refusal after withdrawal | R12c, captured in the same continuous recording immediately after the withdrawal and the preserved-draft view (R12a, R12b) and before the Impact record (R12d): attempt the release transition again; the Containment refusal appears; the status is unchanged. | checklist row 19; `docs/validation/swap-lifecycle.md:42-43,53,56` on `w3-evidence` at `9cfe935` (not yet merged into this revision): withdrawals were accepted in 16 runs and refused in 135 because Customer B still required review; all 151 subsequent release attempts were blocked. |
| L14 | Post-release escalation (O1 only) | Separate lot already in a release status; after later evidence requires review, the panel shows the observed status and the exact shared wording: "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold." | esc-lot `1359486`, esc-cal shared-wording amendment; plan section 2 |
| L15 | Human edit preserved through withdrawal | The human note saved in B4 is still present in the withdrawn Jira draft in B9. | judge guide step 5 |

## Numbers spoken or shown

| Figure | Where | Source |
|---|---|---|
| 80 mg as-found error | B2 | `docs/numbers.md:23` |
| 100.080 g reading | B2 | Derived (100 g plus 80 mg). Not in `numbers.md`. Flagged. |
| 65 in scope | B3 | `docs/numbers.md:34` |
| 49 / 8 / 8, 16 results need review | B1 caption and narration, B3, B7, B8, B6 picks, B12, B14 | `docs/numbers.md:35-39` |
| Shipped customers B, C, then C | B4, B8, B14 | `docs/numbers.md:44` |
| GP-26Q2 1 to 0, GP-26Q4 7 to 8 | B8 (spoken "seven to eight") | `docs/numbers.md:41`, `:43` |
| 100,034 and 100,015 mg | B7 (screen only) | `docs/numbers.md:96-97` |
| 03 ↔ 18 control: verdicts unchanged, B and C remain; 03 ↔ 17: B leaves, C stays; 03 ↔ 20: B leaves, C stays | B6 (screen and narration for the first two; screen for 03 ↔ 20) | `docs/validation/swap-experiment.md:42-44` (03 ↔ 18 and 03 ↔ 20); `docs/validation/reference/swap-census.md:78` (03 ↔ 17); brief `BRIEF-feat-pick-amend.md` |
| 03 ↔ 17 two-person: 03 100034 to 100011 mg, 17 100011 to 100034 mg; 49 / 8 / 8; Q2 1 to 0, Q4 7 to 8; C only | B12 | `docs/validation/original-export.csv:29,43`; `docs/validation/reference/swap-census.md:78` |
| 14 July onset, 16 to 11 | B13 | `docs/numbers.md:26`, `:39`, `:109-110` |
| 151 exchanges, 52 flagged changes, 16 customer changes; 97 keep every verdict; the 16 included in the 52 | B6 screen line and B14 (screen and narration) | `docs/validation/swap-experiment.md:3`, `:26`; the final agreed plan amendments |
| 16 results need review (opening) and 16 of 151 exchanges change the customer list (close) | Captions, editorial caption, S49 | Same as above. Captioned separately; see the caption rules below. |

## Caption rules

- Real owner narration, English captions. The SRT is built from this script and corrected against the final voiceover; it is uploaded to YouTube, not burned in.
- The two sixteens are captioned separately and never left bare. Opening: the narration cue reads "16 results still need review." and the editorial caption reads "16 results need review." Close: the narration cues read "16 of 151 exchanges change the customer list." and "The 16 are included in the 52."; the S49 card carries both lines. Both captions use the digit 16 with their qualifying words.
- Captions drop on-screen UI words only as written in the narration; they do not caption app labels.
- Run the dash check and the submission-truth scan on the final captions before upload.

## Filming plan notes

- **Real owner narration.** The owner records the voiceover separately (48 kHz 24-bit WAV, about -18 dBFS average, quiet room, same mic for every line). No synthetic voice. Read to the cut; retakes per line.
- **Evidence lock at Tuesday 13:30.** Every external evidence line cited in the film (the S50 card and its narration) locks at Tue 13:30, before the edit is finished and before upload. The Devpost text and the verification hub can still be updated until 15:00.
- **English captions.** After the lock, finish the edit and upload the corrected English SRT with the video on YouTube; confirm captions are available and match the final narration.
- **Public YouTube playback check.** Upload the cut public, then before submission the owner opens the public URL signed out or in a private window, plays it through to the end, confirms duration is under five minutes, confirms English captions appear, and checks playback once on a phone. Record the URL, date and result in the release checklist.
- **Continuous capture.** OBS records the canonical investigation continuously from R2 to R16 on site B; every take in B1 through B11 and B13 comes from that one recording, including the renewed refusal after withdrawal (R12c). B6 (Configure preview) and B12 (separate two-person investigation) are separate recordings, clearly labelled.
- **No private identifiers.** No install link, app id, site names, cloud ids or personal domain on screen, on cards or in captions. Crop the Jira top bar. Use neutral display names for the two real accounts and blur any accidental identifier.
