# Containment shot list (draft for owner review)

Companion to [demo-script.md](demo-script.md). Beat numbers (B1 to B13), optional inserts (O1 to O5 and O8), fallbacks (F1 to F8) and live-proof items (L1 to L11) refer to that file. Source lines are checked at `1cf385d`. Verify the installed build against P1 before recording. Use [recording-sequence.md](recording-sequence.md) for clicks, expected text and retake points. Nothing is recorded, uploaded or submitted without the owner's go.

## Delivery spec

| Setting | Value |
|---|---|
| Length | 4:30 core (8,100 frames). Hard ceiling 4:45 (8,550 frames) with optional inserts. Must stay under 5:00. |
| Canvas | 1920 x 1080, 16:9, 30 fps constant |
| Export | H.264 High, yuv420p, CRF 18, `+faststart`, AAC 48 kHz stereo |
| Loudness | Master at -14 LUFS integrated, peaks at -1 dBTP; limit the WAV to -2.2 dBTP before AAC |
| Captions | English SRT built from this script and corrected against the final voiceover. Uploaded to YouTube, not burned in. |
| Checks | `ffprobe` reports 1920x1080, `30/1`, 8,100 frames (or the planned count) and the planned duration; `ebur128` loudness pass; decode the muxed MP4 and confirm every sound cue lands f+1 after its visual; one muted watch-through where the story reads from on-screen text alone; watch the export at normal speed once on a laptop and once on a phone. |

## Capture settings

| Setting | Value | Why |
|---|---|---|
| Capture resolution | 2560 x 1440 region at 30 fps. On a 2560 x 1600 panel, capture the full panel and crop the top 160 px in the edit. | Delivering at 1920 x 1080 leaves 1.33x of punch-in at native sharpness (1440 / 1080). Cropping the top 160 px removes Jira's top bar, which carries the site name and avatar. |
| Recorder | OBS, display capture, 30 fps constant, MKV container, remux to MP4 after. x264 CRF 16 preset `veryfast`, or the AMD hardware encoder at CQP 18 if OBS lists it. | MKV survives a crash. Constant 30 fps matches delivery, so no frame-rate conversion. |
| Windows scaling | 150% | With Chrome at 100% the page lays out at about 1707 CSS px wide, a normal desktop Jira layout, rendered at 1.5 device pixels per CSS pixel for crisp punch-ins. |
| Browser zoom | Chrome 100% | Scaling comes from Windows, so the cursor scales with it. |
| Browser | Chrome, clean profile, no extensions, bookmarks bar hidden, full screen (F11), site notifications off, English UI | No address bar on screen. No personal history or autofill visible. |
| Theme | Jira light theme, Windows light mode | The app follows Jira's theme tokens (`forge/ui/src/theme.ts:4-17`). Light matches the hero graphics (`#F4F5F7` background) and survives YouTube compression better than dark. |
| Cursor | Windows default pointer, size 2 (Settings, Accessibility, Mouse pointer and touch). No click rings, trails or highlight plugins. | Visible at 1080p without decorations. |
| Cursor discipline | Move to the target in 0.6 to 1.0 s on a path clear of text being read. Pause 0.3 s on the target before clicking. After the result appears, move the cursor to rest at the panel's right margin within 0.5 s and keep it still during holds. | Each shot reads as start state, cursor, press, result, hold. |
| Scroll | Mouse wheel in single notches, or keyboard Page Down. No momentum flicks. Stop scrolling 1 s before a line is read. | Text must not move while it is being read. |
| Voiceover | Recorded separately: 48 kHz 24-bit WAV, about -18 dBFS average, quiet room, same mic for every line. Read to the cut, not live over the capture. | Clean timing and retakes per line. |
| Take log | One row per take: take ID (R-number plus letter), site (A, B or C), clock time, result (good, retake, fallback), note. Kept in `NOTES.md` beside the project files. | Provenance for every live-proof item. |

## Motion and overlay tokens

One place for every number the edit uses. No other values.

| Token | Value |
|---|---|
| Punch-in | Scale up to 1.33x maximum, 18 frames (0.6 s), cubic ease-out `cubic-bezier(0.33, 1, 0.68, 1)`. Hold the punch-in static while text is read. |
| Slow push on a hold | 1.00 to 1.03 over 90 frames (3 s), ease in-out sine `cubic-bezier(0.37, 0, 0.63, 1)`. Only on shots with no reading target. |
| Cut | Hard cuts between UI shots. No slides, spins or zoom blurs. |
| Card in and out | Opacity only, 8 frames, ease-out. No slide-up. |
| Lower third | Bottom-left, 64 px from the left and bottom edges, text 28 px, `#172B4D` on `#FFFFFF` at 92% opacity, 8 px radius. Opacity in over 6 frames, static while on screen, out over 6 frames. |
| Fictional tag | "Fictional sample data" top-right, 48 px from the top and right edges, Segoe UI Semibold 20 px, `#172B4D` on `#FFFFFF` at 85% opacity, 6 px radius. On every frame of S01 to S04 and S07 to S41. Static; never animated. |
| Question card and close | Background `#F4F5F7`, text `#172B4D`, one accent `#0C66E4`. Headline 64 px, line height 1.2, maximum two lines, left-aligned at x = 160 px. |
| Typeface | Segoe UI Semibold for cards, lower thirds and the tag; Cascadia Mono for numbers on cards. These match the hero graphics' system stack. No Inter. |
| Reading hold | At least 0.3 s per word plus 0.5 s from the frame the text becomes legible. |
| Banned | Gradients, glows, particles, lens flares, neon, text that moves while read, everything fading in at once, stock footage, customer logos, invented taglines. |

## Capture order

The sample is one-way from R4 onward: Draft notice (R4), approval (R6), import (R9), withdrawal (R13), repair and approval (R14) and release (R16) each happen once per sample. Rehearse R0 to R17 in full on site A. Record on a fresh site B with OBS running continuously from R2 to R17, dropping a marker at each R-number, so every one-shot action is captured on its first execution; R12 and the Rovo prompts can be repeated in place. Keep a fresh site C prepared to R0 as the spare. If a take fails on site B after a one-shot action, move to site C and restart at R0, with a new Rovo conversation. Do not use **Reset sample lab** for recovery during filming: it retains customer-notice drafts in Jira (`forge/static/index.html:225-228`), so old drafts would appear beside new ones, and the rebuilt sample uses new work-item keys. For a second rehearsal on site A, use the Reset instructions in the recording sequence. At R14, confirm the fictional technician is still the holder before approving the renewed hold.

| Order | Take | Used in | State required | Action |
|---|---|---|---|---|
| R0 | Setup | O3 (optional) | Fresh site, settings per pre-flight | **Run guided setup**; capture the four steps reaching Done. Then run **Self-test** off camera. If **Self-test** shows `Workflow protection is unverified. Run guided setup (install) again to record the release status ids.`, click **Run guided setup** again and rerun **Self-test**. |
| R1 | Balance | B2 | Physical props | Weight on pan, display settles on 100.080 g. Three takes. |
| R2 | Look-back baseline | B3, B4 | Baseline | Failed calibration, **Look-back** panel, counts, Traceability chain, Lots and customers. |
| R3 | Test yourself | O4, F3 | Baseline | Under **Test yourself**, click **Show the challenge**. For O4, in **2. Swap two readings** choose **No, the totals stay the same**, then **Reveal answer**. For F3, on each of the three cards choose a prediction before **Reveal answer**. Then click **Reset challenge**. |
| R4 | Draft notice | B4 | Baseline | **Review containment** in the Investigation toolbar, then **Draft notice** on GP-26Q2, **Open draft <KEY>**. One-shot. |
| R5 | Pre-approval refusal | O2 only | GP-26Q4 held, not approved | Release transition in Jira, refusal. Slate this take "BEFORE APPROVAL". Never used in B1 or B8. |
| R6 | Approval | B5 | GP-26Q4 held | Lot **Containment** panel marked **Lot**, **Approve release**. One-shot. |
| R7 | Rovo state 1 | B11 | Approved, original evidence | New Rovo conversation with **Containment look-back**; ask the prompt. Keep this conversation open. |
| R8 | Three outcomes | B10, F4, O5 | Approved, original evidence | **Edit lab**, **CSV import**, **Compare all three outcomes side by side**; then the three single preset buttons for F4; then the 151 explorer if O5 is approved. |
| R9 | Correction | B6 | Approved, original evidence | **Load corrected export**, **Preview import**, **Import 2 measurements**, **Return to failed calibration**. One-shot. |
| R10 | After the correction | B7, B8 (S23) | Corrected | Counts, consequence sentence, **What the correction changed**: Decision summary and its renew line, Totals, Affected lots, Approvals made stale. |
| R11 | Rovo state 2 | B11 | Corrected, approval stale | Same Rovo conversation, same prompt. |
| R12 | Stale refusal | B1, B8 | Corrected, approval stale | Two takes. R12a tight on the transition dialog and status for B1. R12b wide, one continuous take for B8: the failed calibration's Lots and customers row for GP-26Q4 ("Held · older evidence, a new hold is needed"), select GP-26Q4, its own **Containment** panel marked **Lot** showing "Release requirements are outstanding.", then the Jira transition, refusal and unchanged status. Repeat until both are clean; a refusal changes nothing. |
| R13 | Withdrawal | B9 | Corrected | **Withdraw draft**, Jira draft with the label, **Impact record**, **Show the record**. One-shot. |
| R14 | Re-hold and approve | B9 | Corrected | Lot **Containment** panel marked **Lot**, **Repair hold**, confirm the fictional holder, then **Approve release**. One-shot. |
| R15 | Rovo state 3 | B11 | Renewed approval, not released | Same Rovo conversation, same prompt. |
| R16 | Release | B9 | Renewed approval | Jira release transition succeeds; status moves to the release status. One-shot. |
| R17 | Onset preview | B12 | Released, Graph consent granted | From the lot's **Containment** panel marked **Lot**, **Open source calibration <KEY>**, **Look-back** > **Measurement timeline**, **Linked onset candidates**, hold on the Graph line, **Teamwork Graph: two links away** marker, preview 16 to 11, **Clear preview**. |

## Shots

Times are edit times on the 30 fps timeline. Frame numbers are global and inclusive at the start. Zoom regions are named UI areas; measure the box in pixels on the first frame of each take and record it in `NOTES.md` before animating. The fictional tag is on every frame listed in its token and is not repeated in the rows below.

### B1. Cold open (0:00 to 0:14)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S01 | 0:00 (f0) | 1.0 | R12a | Jira lot `Lot: GP-26Q4`, full frame | Static | Fictional sample data tag | Music bed starts low at f0 |
| S02 | 0:01 (f30) | 4.0 | R12a | Full frame, then punch-in 1.2x on the status and transition control | Cursor to the release transition, press, refusal appears | Jira's refusal as captured. Lower third from f30: "Fictional sample lot" | Soft click f+1 after press; low single tone f+1 after the refusal appears |
| S03 | 0:05 (f150) | 3.0 | R12a | Punch-in 1.33x on the first sentence of the refusal, "Release requirements are outstanding.", and the unchanged status | Hold | Refusal text | Bed continues |
| S04 | 0:08 (f240) | 6.0 | Card | Question card | Static, card in over 8 frames | Line 1: "The totals didn't change: 49, 8, 8." (numbers in Cascadia Mono). Line 2: "So why did Jira stop the shipment?" | Music thins to the pad, never silent |

### B2. Rewind (0:14 to 0:24)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S05 | 0:14 (f420) | 0.5 | S02 reversed | Full frame | 15-frame reverse scrub, picture only | none | Short tape-rewind sweep, 15 frames |
| S06 | 0:14.5 (f435) | 9.5 | R1 | Close-up on pan and display, display in the upper third | Weight placed, display settles on 100.080 g by f510 | Lower third from f450: "Fictional sample reading: +80 mg as-found error." | Light metal contact f+1 after the weight lands |

### B3. Look-back in Jira (0:24 to 0:36)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S07 | 0:24 (f720) | 4.0 | R2 | Full frame: Jira `Failed calibration: CAL-REF100G-NOV-FAILED` | Open the **Look-back** panel | Lower third: "Fictional sample: Mass chain v3, Step change policy." | Click f+1 |
| S08 | 0:28 (f840) | 8.0 | R2 | Panel header: "Look-back: REF-100G" and the consequence sentence, static (no push while text is read). | Hold on the heading and the consequence sentence; the plain-English opener stays in frame but is not a reading target. | App text only | Bed |

### B4. Who is affected (0:36 to 1:06)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S09 | 0:36 (f1080) | 10.0 | R2 | Punch-in 1.33x on "Saved policy, Step change:" and the counts; cut to Traceability chain, REF-100G node | Hold, then one scroll | "49 still conforms", "8 now fails", "8 indeterminate"; "65 measurements" | Soft tick f+1 when the chain node lands |
| S10 | 0:46 (f1380) | 8.0 | R2 | **Lots and customers** table, 1.2x | Hold; consequence sentence above if in frame | Fictional Customer B, Fictional Customer C | Bed |
| S11 | 0:54 (f1620) | 6.0 | R4 | Look-back toolbar, then Lots and customers, GP-26Q2 row | **Review containment** in the Investigation toolbar, which scrolls to **Lots and customers**; then **Draft notice** on GP-26Q2 | App text | Click f+1 on each press |
| S12 | 1:00 (f1800) | 6.0 | R4 | Jira work item `Draft customer notice: GP-26Q2`, title and status area only | Hold; do not show the customer line as a caption | Lower third: "Draft, unsent" | Bed |

### B5. The approval (1:06 to 1:24)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S13 | 1:06 (f1980) | 5.0 | R6 | Jira `Lot: GP-26Q4`, **Containment** panel marked **Lot**, source block, 1.2x | Expand the panel; hold on "Lot GP-26Q4", the Jira status line and "Held by the fictional sample technician." | App text | Click f+1 |
| S14 | 1:11 (f2130) | 7.0 | R6 | Same block | **Approve release** | App text | Click f+1; soft confirm tone f+1 after "Current approval covers this source." appears |
| S15 | 1:18 (f2340) | 6.0 | R6 | Punch-in 1.33x on "Second-person approval is current for the held source calibration." and "The current evidence satisfies the release requirements." (confirm on first take) | Hold | App text | Bed |

O2 (optional, +3 s) sits between S13 and S14: R5, refusal before approval, lower third "Before approval".

### B6. The corrected export (1:24 to 1:48)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S16 | 1:24 (f2520) | 5.0 | R9 | Failed calibration Look-back toolbar, then Lab | **Edit lab**, **CSV import** tab | App text | Click f+1 on each press |
| S17 | 1:29 (f2670) | 5.0 | R9 | CSV import controls, then the top of the preview panel | **Load corrected export**, **Preview import** | "2 measurements ready to import"; the step-4 verdict line: "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8." | Click f+1 |
| S18 | 1:34 (f2820) | 9.0 | R9 | Punch-in 1.33x on **Saved evidence vs Proposed evidence** and **Changed measurements**, GP-BAL01-03 and GP-BAL01-20 | Hold | 100,034 to 100,015 mg; 100,015 to 100,034 mg | Bed |
| S19 | 1:43 (f3090) | 5.0 | R9 | Import button, then the Return control | **Import 2 measurements**, **Return to failed calibration** | App text | Click f+1; short swell f+1 after the save completes |

### B7. Same totals, decision changed (1:48 to 2:18)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S20 | 1:48 (f3240) | 4.0 | R10 | Punch-in 1.33x on the counts, same framing as S09 | Hold | 49, 8, 8 | Soft tick f+1 on cut-in |
| S21 | 1:52 (f3360) | 7.0 | R10 | Consequence sentence under the heading, 1.33x | Hold | "Shipped to Fictional Customer C (lot GP-26Q3)." and "Not shipped: lot GP-26Q4, 8 results." | Bed |
| S22a | 1:59 (f3570) | 8.5 | R10 | Cut in at 1.33x (no animated punch-in) on **Decision summary** headline only (26 words, 8.3 s) | Hold | App text | Single low note f+1 when the headline is in frame |
| S22b | 2:07.5 (f3825) | 5.5 | R10 | "Totals are equal before and after." and **Affected lots**, 1.2x | One scroll, hold | GP-26Q2 1 to 0; GP-26Q4 7 to 8 | Bed |
| S22c | 2:13 (f3990) | 5.0 | R10 | **Approvals made stale**, 1.2x; approver name blurred unless P3 holds | Hold | Caption from f4086 to f4140 (1.8 s): "Totals unchanged. Decision changed." | Bed |

S22a is the thumbnail frame. O8 (optional, owner question 4) replaces S20 with the cropped VERDICT TOTALS card from the hero graphic, tagged "Reference calculator. Fictional sample.", for 4 s; nothing else from the graphic is shown.

### B8. The answer (2:18 to 2:37)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S23 | 2:18 (f4140) | 7.0 | R10 | Cut in at 1.33x (no animated punch-in) on the Decision summary's renew line | Hold | "On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release." (21 words, 6.8 s) | Bed |
| S24 | 2:25 (f4350) | 12.0 | R12b | Continuous take: punch-in on GP-26Q4's "The evidence changed since the hold or approval was recorded." (11 words, 3.8 s), then the transition, the refusal held 3 s on "Release requirements are outstanding.", and the unchanged status | Hold, transition, hold | Jira's refusal as captured | Same low tone as S02, f+1 after the refusal |

### B9. The way back (2:37 to 3:12)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S25 | 2:37 (f4710) | 5.0 | R13 | Failed calibration Look-back, notice area, 1.2x | **Withdraw draft** (shows the draft's key). Do the optional **Open obsolete draft** off the cut, or not at all. | App text | Click f+1 |
| S26 | 2:42 (f4860) | 4.0 | R13 | Jira draft work item, labels field and description start | Hold | `asfound-notice-withdrawn` | Bed |
| S27 | 2:46 (f4980) | 8.0 | R13 | **Impact record**, **Show the record**, one keyboard Page Down per section to **Withdrawn customer drafts**, stopping at **Superseding Lab revision** and keeping **Stored evidence** out of frame | Hold 3 s on the two revision rows | "Original Lab revision", "Superseding Lab revision" | Bed |
| S28 | 2:54 (f5220) | 6.0 | R14 | Jira `Lot: GP-26Q4`, **Containment** panel marked **Lot**, source block | **Repair hold**; wait for "Hold recorded for this source. Release needs second-person approval." | App text | Click f+1 |
| S29 | 3:00 (f5400) | 6.0 | R14 | Same block, 1.2x | **Approve release** as the reviewer | "Current approval covers this source." | Click f+1 |
| S30 | 3:06 (f5580) | 6.0 | R16 | Jira status and transition control | Release transition; status moves to the release status | Status lozenge | Resolving chord f+1 after the status changes |

### B10. Three outcomes (3:12 to 3:40)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S31 | 3:12 (f5760) | 6.0 | R8 | Lab, **Preview a reading exchange** | **Compare all three outcomes side by side** | Lower third: "Rewind: original evidence. Read-only preview." | Click f+1 |
| S32 | 3:18 (f5940) | 16.0 | R8 | Three columns; punch-in 1.2x and a slow left-to-right pan, 5 s held per column, 0.5 s moves between them | Hold per column | Headings Fail, Indeterminate, Conform; "Totals after exchange" | Soft tick f+1 as each column settles |
| S33 | 3:34 (f6420) | 6.0 | R8 | "Read-only: nothing is saved." and the Conform column's customer line, 1.33x | Hold | App text | Bed |

O5 replaces S33 and the last 2 s of S32 (8 s) if the owner approves the 151 line.

### B11. Rovo (3:40 to 4:02)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S34 | 3:40 (f6600) | 7.0 | R7 | Rovo chat, reply cropped to its key sentence, 1.33x | Hold | Lower third: "Rovo agent: Containment look-back. State 1: original evidence" | Bed |
| S35 | 3:47 (f6810) | 8.0 | R11 | Same framing | Hold | "Rovo agent: Containment look-back. State 2: corrected evidence" | Bed |
| S36 | 3:55 (f7050) | 7.0 | R15 | Same framing | Hold | "Rovo agent: Containment look-back. State 3: renewed approval" | Bed |

F3 replaces S34 to S36 with R3 (Test yourself) if Rovo is not captured live.

### B12. Onset and Teamwork Graph (4:02 to 4:16)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S37a | 4:02 (f7260) | 8.0 | R17 | Cut in at 1.2x (no animated punch-in) on the full Graph line and the two 14 July markers | Hold | "Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so."; marker label "Teamwork Graph: two links away" (25 words, 8.0 s) | Bed |
| S37b | 4:10 (f7500) | 4.0 | R17 | Same framing | Choose the **Teamwork Graph: two links away** marker | "Requiring review: 16 to 11." (2.0 s). Lower third, held through S38: "Teamwork Graph, read as the current user." | Click f+1 |
| S38 | 4:14 (f7620) | 2.0 | R17 | Same | **Clear preview**, saved counts return | Saved counts; lower third continues to f7680 | Click f+1 |

If F5 applies, S37a is framed below the Graph status line, holds on the **Direct Jira link** marker, and carries no Graph lower third.

### B13. Close (4:16 to 4:30)

| Shot | In | Sec | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---|---|---|---|---|
| S39 | 4:16 (f7680) | 8.0 | Card | One line across both columns, then two columns, each 720 px wide, 160 px apart | Static | Across: "49 still conform, 8 now fail, 8 indeterminate". Left: "Before: Customers B and C in review. Approval current." Right: "After: Customer C in review. Approval renewed." (24 words, 7.7 s) | Bed |
| S40 | 4:24 (f7920) | 3.5 | Card | Columns move together over 18 frames and fold into one centred line | One move, then hold | "Same totals. Different customer." | Music begins to resolve |
| S41 | 4:27.5 (f8025) | 2.5 | Card | "Containment" alone | Static to the last frame (f8099) | "Containment" | Final chord rings out under the last frame |

Shot totals by beat: 14, 10, 12, 30, 18, 24, 30, 19, 35, 28, 22, 14, 14 = 270 s.

## Pre-flight checklist (owner, before recording)

Settings and data

- [ ] P1. Freeze functional merges and deploy that commit to the judged app. Record the installed Forge version and the exact source commit; it must be the build that judges will install. Re-pin every citation in both docs to that commit and re-run the label check before recording.
- [ ] P2. Use three fresh, dedicated Jira sites (A rehearsal, B recording, C spare), each with a neutral project name. No real company, customer or person names anywhere in frame.
- [ ] P3. The recording account has a neutral display name and a generic avatar. Its name appears in the stale-approval line of **What the correction changed** (`forge/ui/src/Reversal.tsx:216-217`). If that is not possible, blur it in the edit.
- [ ] P4. Configure: release status **Done**; leave the Advanced settings defaults (under **Advanced settings**): **Saved policy** **Step change**, **Summary comment** **Post as the app**, **QA approver group (optional)** blank and **Additional release statuses (optional)** blank. For the shot, open **Advanced settings** briefly to show the defaults, then close it (`docs/release/judge-guide.md:85-86`).
- [ ] P5. **Run guided setup** shows all four steps Done and "Guided setup ready. Open the failed calibration to begin."
- [ ] P6. **Self-test** reports 71 of 71 engine reference rows matching and **Workflow protection** verified.
- [ ] P7. **Live only.** Native Rovo: the **Containment look-back** agent appears in Rovo chat and answers once in a scratch conversation. Rovo credits are available. Start a new conversation for R7.
- [ ] P8. **Live only.** Confirm organization administrator consent and the actual **Teamwork Graph: two links away** candidate in **Linked onset candidates** on site A. **Self-test** may run a browser probe, which does not establish that the two link candidate appears in the panel. If the live candidate is missing, use F5.
- [ ] P9. The 151-exchange explorer and Impact review-scope comparison are present at `1cf385d`. The review-scope block ("Blanket review vs evidence-directed review", `forge/ui/src/Impact.tsx:86`) is part of the Impact record S27 pages through; the offline verifier is `scripts/impact-verifier/verify.mjs`.
- [ ] P10. Choose **Dismiss walkthrough** (`forge/ui/src/Walkthrough.tsx:61`) and confirm it stays dismissed when moving between the failed calibration, the lot and the Lab in the same browser tab. It is stored for the browser session only (`forge/ui/src/Walkthrough.tsx:23-25`, `:48`). The rail header reads `Step N of 7: <step>. Next action: <action>` (`:64`), or the saved-onset headline (`forge/ui/src/walkthrough-state.ts:266-268`); `Show walkthrough` (`forge/ui/src/Walkthrough.tsx:56`) brings it back.

Screen

- [ ] P11. Chrome full screen, no address bar, no extensions, no bookmarks bar. Windows Focus or Do Not Disturb on. Mail, chat and update prompts closed.
- [ ] P12. Keep the record's **Stored evidence** section (`forge/ui/src/Impact.tsx:609-638`) out of frame. The one **Show the record** disclosure renders the **Confirmed by (Atlassian account ids)** list (`:627`) inline under **Stored evidence**, after **Withdrawn customer drafts** and **Assumptions**. Stop S27 at **Superseding Lab revision**. The panel's own Stored evidence section shows only a count, `Confirmed by N Jira users` (`forge/ui/src/Panel.tsx:948`), with no raw ids.
- [ ] P13. 10 s test capture: `ffprobe` shows 30 fps constant; a 1.33x punch-in on the counts is sharp; the panel renders in the light theme; no site name, URL, avatar or personal data is visible after the top crop.

Machine

- [ ] P14. Laptop plugged in, Performance mode rather than Turbo. Pause build lanes and other heavy jobs for the session; this machine has powered off under heavy load before.
- [ ] P15. At least 30 GB free on the capture drive; site B's continuous R2 to R17 capture is one long file.

Props and sound

- [ ] P16. 100 g weight and balance with plain asset tags over every maker plate and logo. Check the display can show 100.080 g; if not, plan the labelled overlay (F7).
- [ ] P17. Music is original or licensed for YouTube, with no lyrics. Licence or source note filed with the project.
- [ ] P18. Voiceover mic and room checked: one test line recorded and played back on headphones and a phone speaker.

Run sheet

- [ ] P19. Print the capture order (R0 to R17) and the take log. Each one-shot take (R4, R6, R9, R13, R14, R16) is preceded by a 3 s slate and followed by a playback check of the continuous recording before the next one-shot action.
- [ ] P20. Each live-proof item (L1 to L11) gets its take ID in the log before the cut is locked. Any take showing one of the messages in F8 (the catch path or a setup-probe refusal) is a setup problem, not proof.
