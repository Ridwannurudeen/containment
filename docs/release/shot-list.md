# Containment shot list (3:50 cut)

Companion to [demo-script.md](demo-script.md). Beat numbers (B1 to B14), optional inserts (O1 to O4), fallbacks (F1 to F9) and live-proof items (L1 to L15) refer to that file. This revision applies the owner-approved film and story changes from section 6 of the approved round 2 plan and the final agreed plan amendments. Nothing is recorded, uploaded or submitted without the owner's go. Use [recording-sequence.md](recording-sequence.md) for clicks, expected text and retake points.

Sources were checked against `beac0dd` and the lane commits named in the script (`feat-pick` `93183c0` and `a0e7796`, `esc-lot` `1359486`, `esc-cal` with its shared-wording amendment, `rovo-lot` `1ace0fa`). Re-pin every citation and label to the exact judged commit at pre-flight P1 before recording.

## Delivery spec

| Setting | Value |
|---|---|
| Length | 3:50 core (230 s, 6,900 frames, f0 to f6899). Hard cap 4:15 (255 s, 7,650 frames). Optional inserts add at most 25 s (4:15 exactly with all four: 7,650 frames). Must stay under 5:00. |
| Canvas | 1920 x 1080, 16:9, 30 fps constant |
| Export | H.264 High, yuv420p, CRF 18, `+faststart`, AAC 48 kHz stereo |
| Loudness | Master at -14 LUFS integrated, peaks at -1 dBTP; limit the WAV to -2.2 dBTP before AAC |
| Narration | Real owner narration in English, recorded separately: 48 kHz 24-bit WAV, about -18 dBFS average, quiet room, same mic for every line. Read to the cut, not live over the capture. No synthetic voice. |
| Captions | English SRT built from this script and corrected against the final voiceover. Uploaded to YouTube, not burned in. The two sixteens stay separately captioned (see Captions for the two sixteens). |
| Playback check | After the Tue 13:30 evidence lock, finish the edit and upload the cut public. The owner plays the public URL signed out and on a phone, confirms duration under 5:00, confirms English captions are selectable, and confirms the recorded beats play as captured. Result logged before the Devpost link is entered. |
| External evidence lock | Every external evidence line cited in the film (the S50 evidence card and its narration) locks at Tue 13:30, before the edit is finished and before upload. Devpost and the verification hub may still be updated until 15:00. |
| Checks | `ffprobe` reports 1920x1080, `30/1`, 6,900 frames and 230.000 s for the core cut (or the planned count with inserts); `ebur128` loudness pass; decode the muxed MP4 and confirm every sound cue lands f+1 after its visual; one muted watch-through where the story reads from on-screen text alone; watch the export at normal speed once on a laptop and once on a phone; confirm captions on the public upload. |

## Planning notes for the filming plan

- **Real owner narration.** The owner records the English voiceover separately from the capture, same mic for every line. No synthetic voice. Read to the cut; retakes per line.
- **English captions.** The SRT is built from the narration in `demo-script.md` and `film-kit/copy.json`, corrected against the final voiceover, and uploaded to YouTube. The two sixteens stay separately captioned.
- **Public YouTube playback check.** After the Tue 13:30 evidence lock, finish the edit and upload the cut public. Then, before the Devpost link is entered, the owner confirms the URL is public, plays the cut signed out in a private window and on a phone, confirms English captions are selectable, confirms the runtime is under five minutes and confirms the refusal, the two-person beat and the close play as recorded. Log URL, date and result.
- **External evidence cited in the film locks at Tue 13:30.** The S50 card text, its source, role, scope and any quote are fixed at Tue 13:30 from completed evidence only, before the edit is finished and before upload. An independent claim requires documented independent participation (not builders or contributors). Devpost and the verification hub can still be updated until 15:00.
- **Hard cap.** Core 230 s (6,900 frames). Optional inserts add at most 25 s (4:15, 7,650 frames). Nothing is added after the lock that pushes the cut past 4:15.

## Capture settings

| Setting | Value | Why |
|---|---|---|
| Capture resolution | 2560 x 1440 region at 30 fps. On a 2560 x 1600 panel, capture the full panel and crop the top 160 px in the edit. | Delivering at 1920 x 1080 leaves 1.33x of punch-in at native sharpness (1440 / 1080). Cropping the top 160 px removes Jira's top bar, which carries the site name and avatar. |
| Recorder | OBS, display capture, 30 fps constant, MKV container, remux to MP4 after. x264 CRF 16 preset `veryfast`, or the AMD hardware encoder at CQP 18 if OBS lists it. | MKV survives a crash. Constant 30 fps matches delivery, so no frame-rate conversion. |
| Windows scaling | 150% | With Chrome at 100% the page lays out at about 1707 CSS px wide, a normal desktop Jira layout, rendered at 1.5 device pixels per CSS pixel for crisp punch-ins. |
| Browser zoom | Chrome 100% | Scaling comes from Windows, so the cursor scales with it. |
| Browser | Chrome, clean profile, no extensions, bookmarks bar hidden, full screen (F11), site notifications off, English UI | No address bar on screen. No personal history or autofill visible. |
| Theme | Jira light theme, Windows light mode | The app follows Jira's theme tokens (`forge/ui/src/theme.ts`). Light matches the cards (`#F4F5F7` background) and survives YouTube compression better than dark. |
| Cursor | Windows default pointer, size 2 (Settings, Accessibility, Mouse pointer and touch). No click rings, trails or highlight plugins. | Visible at 1080p without decorations. |
| Cursor discipline | Move to the target in 0.6 to 1.0 s on a path clear of text being read. Pause 0.3 s on the target before clicking. After the result appears, move the cursor to rest at the panel's right margin within 0.5 s and keep it still during holds. | Each shot reads as start state, cursor, press, result, hold. |
| Scroll | Mouse wheel in single notches, or keyboard Page Down. No momentum flicks. Stop scrolling 1 s before a line is read. | Text must not move while it is being read. |
| Take log | One row per take: take ID (R-number plus letter), site (A, B, C or D for the separate two-person site), clock time, result (good, retake, fallback), note. Kept in `NOTES.md` beside the project files. | Provenance for every live-proof item. |

## Motion and overlay tokens

One place for every number the edit uses. No other values.

| Token | Value |
|---|---|
| Punch-in | Scale up to 1.33x maximum, 18 frames (0.6 s), cubic ease-out `cubic-bezier(0.33, 1, 0.68, 1)`. Hold the punch-in static while text is read. |
| Slow push on a hold | 1.00 to 1.03 over 90 frames (3 s), ease in-out sine `cubic-bezier(0.37, 0, 0.63, 1)`. Only on shots with no reading target. |
| Cut | Hard cuts between UI shots. No slides, spins or zoom blurs. |
| Card in and out | Opacity only, 8 frames, ease-out. No slide-up. |
| Lower third | Bottom-left, 64 px from the left and bottom edges, text 28 px, `#172B4D` on `#FFFFFF` at 92% opacity, 8 px radius. Opacity in over 6 frames, static while on screen, out over 6 frames. |
| Editorial caption | Bottom-left above the lower-third position, 28 px Semibold, `#172B4D` on `#FFFFFF` at 92% opacity, 8 px radius with a 6 px `#0C66E4` left rule. Static while on screen. Used for "16 results need review" (S02 to S03) and "Totals unchanged. Decision changed." (end of S28). |
| Fictional tag | "Fictional sample data" top-right, 48 px from the top and right edges, Segoe UI Semibold 20 px, `#172B4D` on `#FFFFFF` at 85% opacity, 6 px radius. On every frame of S01 to S04 and S07 to S52. S05 (reverse scrub) and S06 (labelled fictional reading) carry no tag. Static; never animated. Cards have the tag baked in. |
| Question card (S04) | Background `#F4F5F7`, text `#172B4D`, one accent `#0C66E4`. Headline 64 px, line height 1.2, maximum two lines, left-aligned at x = 160 px. Cascadia Mono on the numbers. |
| Explanatory card (S34) and chapter card (S38) | Background `#F4F5F7`, text `#172B4D`, one accent `#0C66E4`. Segoe UI Semibold, left-aligned at x = 160 px. S34: three lines at 48 px, line height 1.3, maximum two lines each. S38: 64 px headline, maximum two lines, accent hairline below. Tag baked in. |
| Census, evidence and fold cards (S49 to S52) | Same background, ink and accent. S49: headline "151 / 52 / 16" in Cascadia Mono Bold 120 px (accent on 52 and 16), supporting lines Segoe UI Semibold 44 px, line height 1.25, left-aligned at x = 160 px. S50: headline 56 px, body 44 px, left-aligned at x = 160 px. S51: two lines 64 px, folded over 18 frames. S52: "Containment" 64 px. Tag baked in. |
| Typeface | Segoe UI Semibold for cards, lower thirds, captions and the tag; Cascadia Mono for numbers on cards. These match the hero graphics' system stack. No Inter. |
| Reading hold | At least 0.3 s per word (each numeral counts as one word) plus 0.5 s from the frame the text is legible. Checked on every card and lower third in the tables below. |
| Banned | Gradients, glows, particles, lens flares, neon, text that moves while read, everything fading in at once, stock footage, customer logos, invented taglines. |

### Card, caption and lower-third reading holds

| Shot or graphic | Text | Words (numerals count as one) | Legible for | Required | Pass |
|---|---|---:|---:|---:|---|
| S04 question card | "The totals didn't change: 49, 8, 8." / "So why would Jira block the release?" | 15 | 157 frames (5.23 s) | 5.0 s | Yes |
| S02 to S03 editorial caption | "16 results need review" | 4 | 195 frames (6.5 s) | 1.7 s | Yes |
| S02 lower third | "Fictional sample lot" | 3 | 129 frames (4.3 s) | 1.4 s | Yes |
| S06 lower third | "Fictional sample reading: +80 mg as-found error." | 8 | 234 frames (7.8 s) | 2.9 s | Yes |
| S07 lower third | "Fictional sample: Mass chain v3, Step change policy." | 8 | 99 frames (3.3 s) | 2.9 s | Yes |
| S12 lower third | "Draft, unsent" | 2 | 129 frames (4.3 s) | 1.1 s | Yes |
| S16 lower third | "Judge-selected preview: fictional sample, nothing saved." | 7 | 99 frames (3.3 s) | 2.6 s | Yes |
| S32 lower third | "Still refused after withdrawal" | 4 | 84 frames (2.8 s) | 1.7 s | Yes |
| S39 to S43 lower third | "Separate investigation: two people, exchange 03 ↔ 17, two Jira accounts." | 11 | 540 frames (18.0 s) | 3.8 s | Yes |
| S44 lower third | "Rovo agent: Containment look-back. State 1: original evidence" | 9 | 99 frames (3.3 s) | 3.2 s | Yes |
| S45 lower third | "Rovo agent: Containment look-back. State 2: corrected evidence" | 9 | 114 frames (3.8 s) | 3.2 s | Yes |
| S46 lower third | "Rovo agent: Containment look-back. State 3: renewed approval" | 9 | 99 frames (3.3 s) | 3.2 s | Yes |
| S47 to S48 lower third | "Teamwork Graph, read as the current user." | 7 | 345 frames (11.5 s) | 2.6 s | Yes |
| S28 editorial caption | "Totals unchanged. Decision changed." | 4 | 54 frames (1.8 s) | 1.7 s | Yes |
| S34 explanatory card | "Containment is a Forge app for Jira." / "Forge SQL stores the lab evidence, holds and approvals." / "A Jira workflow validator checks the approval against the current evidence at the release transition." | 31 | 352 frames (11.73 s) | 9.8 s | Yes |
| S38 chapter card | "Separate investigation: two people." | 4 | 67 frames (2.23 s) | 1.7 s | Yes |
| S49 census card | "151 / 52 / 16" / "151 exchanges keep 49, 8, 8." / "52 change which readings are flagged." / "16 of 151 exchanges change which shipped customers need review. The 16 are included in the 52." | 32 | 322 frames (10.73 s) | 10.1 s | Yes |
| S50 evidence card | "Strongest completed independent evidence" plus the locked body line (14 words by default) | 18 | 187 frames (6.23 s) | 5.9 s | Yes |
| S51 fold card | "Same totals." / "Different customer." | 4 | 57 frames (1.90 s) after the 18-frame fold | 1.7 s | Yes |
| S52 wordmark | "Containment" | 1 | 52 frames (1.73 s) | 0.8 s | Yes |
| O1 lower third (optional) | "Post-release escalation: separate released lot." | 6 | 360 frames (12.0 s) | 2.3 s | Yes |
| O2 lower third (optional) | "Before approval" | 2 | 120 frames (4.0 s) | 1.1 s | Yes |

If the S50 evidence card is replaced at the Tue 13:30 lock, keep the headline plus body at 18 words or fewer, or extend S50 and trim S51 and S52 by the same seconds; the cut must stay at or under 4:15.

## Capture order

The sample is one-way from R4 onward: draft with human edit (R4), approval (R6), correction (R8), withdrawal (R12a), re-hold and approval (R13) and release (15) each happen once per sample. Rehearse R0 to R17 in full on site A. Record on a fresh site B with OBS running continuously from R2 to R16, dropping a marker at each R-number, so every one-shot action is captured on its first execution; R11 and the Rovo prompts can be repeated in place. The continuous file includes the stale refusal (R11b), the withdrawal, the preserved draft, the renewed refusal and the Impact record (R12a to R12d) and the release (R15). Keep a fresh site C prepared to R0 as the spare. If a take fails on site B after a one-shot action, move to site C and restart at R0, with a new Rovo conversation. Do not use **Reset sample lab** for recovery during filming: it retains customer-notice drafts in Jira (`forge/static/index.html`), so old drafts would appear beside new ones, and the rebuilt sample uses new work-item keys. For a second rehearsal on site A, use the Reset instructions in the recording sequence. At R13, confirm the fictional technician is still the holder before approving the renewed hold.

Two recordings are deliberately separate from the canonical continuous file:

- **R17 Configure preview (B6):** read-only in-memory preview on Configure; no sample state changes; can be recorded before or after the canonical run on any configured judged site, including site A.
- **R18 and R19 (B12, O1):** on a separate fresh sample and site D, with two real authorized accounts for R18.

| Order | Take | Used in | State required | Action |
|---|---|---|---|---|
| R0 | Setup | O3 (optional) | Fresh site, settings per pre-flight | **Run guided setup**; capture the four steps reaching Done and "Guided setup ready. Open the failed calibration to begin." Then run **Self-test** off camera. If **Self-test** shows `Workflow protection is unverified. Run guided setup (install) again to record the release status ids.`, click **Run guided setup** again and rerun **Self-test**. |
| R1 | Balance | B2 | Physical props | Weight on pan, display settles on 100.080 g. Three takes. |
| R2 | Look-back baseline | B3, B4 | Baseline | Failed calibration, **Look-back** panel, counts, Traceability chain, Lots and customers. |
| R3 | Test yourself | O4, F5 | Baseline | Under **Test yourself**, click **Show the challenge**. For O4, in **2. Swap two readings** choose "No, the totals stay the same", then **Reveal answer**. For F5, on each of the three cards choose a prediction before **Reveal answer**. Then click **Reset challenge**. |
| R4 | Draft notice with human edit | B4 | Baseline | **Review containment** in the Investigation toolbar, then **Draft notice** on GP-26Q2, **Open draft <KEY>**. In the description type "Please confirm the lot numbers before sending." and save. Leave unsent. One-shot. |
| R5 | Pre-approval refusal | O2 only | GP-26Q4 held, not approved | Release transition in Jira, refusal. Slate this take "BEFORE APPROVAL". Never used in B1 or B9. |
| R6 | Approval | B5 | GP-26Q4 held, not approved | Lot **Containment** panel marked **Lot**, **Approve release**. One-shot. |
| R7 | Rovo state 1 | B13 | Approved, original evidence | New Rovo conversation with **Containment look-back**; ask the prompt. Keep this conversation open. |
| R8 | Correction | B7 | Approved, original evidence | **Edit lab**, **CSV import**, **Load corrected export**, **Preview import**, **Import 2 measurements**, **Return to failed calibration**. One-shot. |
| R9 | After the correction | B8 | Corrected | Counts, consequence sentence, **What the correction changed**: Decision summary and its renew line, Totals are equal before and after, Affected lots, Approvals made stale. |
| R10 | Rovo state 2 | B13 | Corrected, approval stale | Same Rovo conversation, same prompt. |
| R11 | Stale refusal | B1, B9 | Corrected, approval stale | Two takes. R11a tight on the GP-26Q4 panel and transition dialog for B1. R11b wide, one continuous take for B9: GP-26Q4's own **Containment** panel marked **Lot** showing "The evidence changed since the hold or approval was recorded..." and "Release requirements are outstanding.", then the Jira transition, refusal and unchanged status. Repeat until both are clean; a refusal changes nothing. |
| R12 | Withdrawal | B9 | Corrected | Capture in this order, all inside the same continuous file as R11b. R12a: **Withdraw draft** on GP-26Q2; wait for `Customer notice withdrawn. The Jira draft and its edits are preserved.` One-shot. R12b: cut to the Jira draft work item with the `asfound-notice-withdrawn` label, intact text and human note. R12c: immediately after R12b, attempt the GP-26Q4 release transition again; refusal and unchanged status. R12d: on the failed calibration, choose **Impact record**, **Show the record**, one keyboard Page Down per section to **Withdrawn customer drafts**, hold on the two revision rows. |
| R13 | Re-hold and approve | B11 | Corrected | Lot **Containment** panel marked **Lot**, **Repair hold**, confirm the fictional holder, then **Approve release**. One-shot. |
| R14 | Rovo state 3 | B13 | Renewed approval, not released | Same Rovo conversation, same prompt. |
| R15 | Release | B11 | Renewed approval | Jira release transition succeeds; status moves to the release status (**Done**). One-shot. |
| R16 | Onset preview and Graph | B13 | Released, Graph consent granted | From the lot's **Containment** panel marked **Lot**, **Open source calibration <KEY>**, **Look-back** > **Measurement timeline**, **Linked onset candidates**, hold on the Graph line, choose the **Teamwork Graph: two links away** marker (or **Direct Jira link** under F6), preview 16 to 11, **Clear preview**. |
| R17 | Judge-selected control | B6 | Any configured judged site; read-only preview | Configure page: **Preview the correction**, expand **Choose two readings**. Click **03 ↔ 18 (control)**, **Recalculate exchange**; **03 ↔ 17**, **Recalculate exchange**; **03 ↔ 20 (canonical example)**, **Recalculate exchange**. Hold the census and second-person lines. Zero writes; repeatable in place. |
| R18 | Separate two-person investigation | B12 | Separate fresh site D with two real authorized accounts (Person A and Person B) | R18a: Person A approves the fictional technician's original hold on GP-26Q4. R18b: Person A imports the prepared 03 ↔ 17 CSV through **Edit lab** > **CSV import**: paste the three-line CSV (header plus lines 29 and 43 only, value cells swapped) into **CSV contents** or save it and select it in **CSV file**; choose **Preview import**; confirm the heading reads "2 measurements ready to import" and the button reads **Import 2 measurements**; choose **Import 2 measurements**, then **Return to failed calibration**. R18c: Person A attempts the release transition; stale refusal. R18d: Person A chooses **Repair hold**; the hold is now Person A's. R18e: Person A's **Approve release** is disabled with "You placed this hold, so a different person must approve it." R18f: Person A attempts the release transition again; refused. R18g: Person B signs in, opens the lot's **Containment** panel, chooses **Approve release** ("Current approval covers this source."), and completes the transition to **Done**. One continuous recording per browser session; no editing of state. |
| R19 | Post-release escalation | O1 (optional) | Separate fresh sample or site: a lot already in a release status (**Done**) with approval covering older evidence after a later saved correction | Lot **Containment** panel and correction summary showing the observed status and the shared wording: "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold." Live only; include only if clean. |

## Beat timing summary

| Beat | In | Out | Seconds | Frames | Shots |
|---|---|---|---:|---:|---|
| B1 Cold open: the refusal | 0:00.0 | 0:13.0 | 13.0 | 390 | S01 to S04 |
| B2 Rewind: the failed weight | 0:13.0 | 0:23.0 | 10.0 | 300 | S05 to S06 |
| B3 The look-back and the totals | 0:23.0 | 0:38.0 | 15.0 | 450 | S07 to S09 |
| B4 Customers affected and B's edited draft | 0:38.0 | 0:50.5 | 12.5 | 375 | S10 to S12 |
| B5 The original approval | 0:50.5 | 1:01.0 | 10.5 | 315 | S13 to S15 |
| B6 Judge-selected control: choose two readings | 1:01.0 | 1:21.0 | 20.0 | 600 | S16 to S19 |
| B7 The corrected export | 1:21.0 | 1:34.0 | 13.0 | 390 | S20 to S23 |
| B8 Same totals, decision changed | 1:34.0 | 1:57.0 | 23.0 | 690 | S24 to S28 |
| B9 Stale refusal, withdrawal, renewed refusal | 1:57.0 | 2:19.0 | 22.0 | 660 | S29 to S33 |
| B10 Why the release is blocked | 2:19.0 | 2:31.0 | 12.0 | 360 | S34 |
| B11 Repair, approve, release | 2:31.0 | 2:45.0 | 14.0 | 420 | S35 to S37 |
| B12 Separate investigation: two people | 2:45.0 | 3:05.5 | 20.5 | 615 | S38 to S43 |
| B13 Verified native evidence: Rovo and Teamwork Graph | 3:05.5 | 3:28.0 | 22.5 | 675 | S44 to S48 |
| B14 Close: 151, 52 and 16 | 3:28.0 | 3:50.0 | 22.0 | 660 | S49 to S52 |
| **Total** | | | **230.0** | **6,900** | **52 shots** |

## Shots

Times are edit times on the 30 fps timeline. Frame numbers are global and inclusive at the start (for example, S02 starts on f30 and covers 135 frames, f30 to f164). Zoom regions are named UI areas; measure the box in pixels on the first frame of each take and record it in `NOTES.md` before animating. The fictional tag is on every frame listed in its token and is not repeated in the rows below.

### B1. Cold open: the refusal (0:00.0 to 0:13.0, f0 to f389)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S01 | 0:00.0 (f0) | 1.0 | 30 | R11a | Jira lot `Lot: GP-26Q4`, full frame | Static | Fictional sample data tag | Music bed starts low at f0 |
| S02 | 0:01.0 (f30) | 4.5 | 135 | R11a | Full frame, then punch-in 1.2x on the status and transition control | Cursor to the release transition, press, refusal appears | Jira's refusal as captured. Lower third from f30 for 135 frames: "Fictional sample lot". Editorial caption from f30 for 195 frames (to f224): "16 results need review" | Soft click f+1 after press; low single tone f+1 after the refusal appears |
| S03 | 0:05.5 (f165) | 2.0 | 60 | R11a | Punch-in 1.33x on the first sentence of the refusal, "Release requirements are outstanding.", and the unchanged status | Hold | Refusal text; editorial caption continues | Bed continues |
| S04 | 0:07.5 (f225) | 5.5 | 165 | Card | Question card | Static, card in over 8 frames; legible from f233, held 157 frames (5.23 s) | Line 1: "The totals didn't change: 49, 8, 8." (numbers in Cascadia Mono). Line 2: "So why would Jira block the release?" | Music thins to the pad, never silent |

### B2. Rewind: the failed weight (0:13.0 to 0:23.0, f390 to f689)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S05 | 0:13.0 (f390) | 0.5 | 15 | S02 reversed | Full frame | 15-frame reverse scrub, picture only | none | Short tape-rewind sweep, 15 frames |
| S06 | 0:13.5 (f405) | 9.5 | 285 | R1 | Close-up on pan and display, display in the upper third | Weight placed, display settles on 100.080 g by f480 | Lower third from f450 (0:15.0) for 240 frames (to f689): "Fictional sample reading: +80 mg as-found error." | Light metal contact f+1 after the weight lands |

### B3. The look-back and the totals (0:23.0 to 0:38.0, f690 to f1139)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S07 | 0:23.0 (f690) | 3.5 | 105 | R2 | Full frame: Jira `Failed calibration: CAL-REF100G-NOV-FAILED` | Open the **Look-back** panel | Lower third from f690 for 105 frames: "Fictional sample: Mass chain v3, Step change policy." | Click f+1 |
| S08 | 0:26.5 (f795) | 4.5 | 135 | R2 | Panel header: "Look-back: REF-100G" and the consequence sentence, static (no push while text is read) | Hold on the heading and the consequence sentence | App text only | Bed |
| S09 | 0:31.0 (f930) | 7.0 | 210 | R2 | Punch-in 1.33x on "Saved policy, Step change:" and the counts; cut to Traceability chain, REF-100G node | Hold, then one scroll | "49 still conforms", "8 now fails", "8 indeterminate"; "65 measurements" | Soft tick f+1 when the chain node lands |

### B4. Customers affected and B's edited draft (0:38.0 to 0:50.5, f1140 to f1514)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S10 | 0:38.0 (f1140) | 4.0 | 120 | R2 | **Lots and customers** table, 1.2x | Hold; consequence sentence above if in frame | Fictional Customer B, Fictional Customer C | Bed |
| S11 | 0:42.0 (f1260) | 4.0 | 120 | R4 | Look-back toolbar, then Lots and customers, GP-26Q2 row | **Review containment** in the Investigation toolbar, which scrolls to **Lots and customers**; then **Draft notice** on GP-26Q2; **Open draft <KEY>** | App text | Click f+1 on each press |
| S12 | 0:46.0 (f1380) | 4.5 | 135 | R4 | Jira work item `Draft customer notice: GP-26Q2`, title, description and status area | Type the short human note in the description and save; leave unsent; hold on the saved note | Lower third from f1380 for 135 frames: "Draft, unsent". Preserved human note as captured; do not show the customer line as a caption | Click f+1 on save; bed |

### B5. The original approval (0:50.5 to 1:01.0, f1515 to f1829)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S13 | 0:50.5 (f1515) | 4.0 | 120 | R6 | Jira `Lot: GP-26Q4`, **Containment** panel marked **Lot**, source block, 1.2x | Expand the panel; hold on "Lot GP-26Q4", the Jira status line and "Held by the fictional sample technician." | App text | Click f+1 |
| S14 | 0:54.5 (f1635) | 3.0 | 90 | R6 | Same block | **Approve release** | App text; confirmation reads `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` | Click f+1; soft confirm tone f+1 after "Current approval covers this source." appears |
| S15 | 0:57.5 (f1725) | 3.5 | 105 | R6 | Punch-in 1.33x on "Second-person approval is current for the held source calibration." and "Current approval covers this source." (confirm on first take) | Hold | App text | Bed |

Optional insert O2 (+4.0 s) sits between S13 and S14: R5, refusal before approval, lower third "Before approval". It shifts S14 onward.

### B6. Judge-selected control: choose two readings (1:01.0 to 1:21.0, f1830 to f2429)

Recorded on Configure as take R17, separate from the canonical continuous file. Read-only, in memory; zero writes.

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S16 | 1:01.0 (f1830) | 3.5 | 105 | R17 | Configure page, **Preview the correction**, then expanded **Choose two readings**, 1.2x | Expand the control; hold on the guided buttons and disclosure | Guided buttons "03 ↔ 18 (control)", "03 ↔ 17", "03 ↔ 20 (canonical example)"; "Preview only, nothing saved. Uses the original fictional sample under Step change." Lower third from f1830 for 105 frames: "Judge-selected preview: fictional sample, nothing saved." | Click f+1 |
| S17 | 1:04.5 (f1935) | 4.5 | 135 | R17 | Same control and comparison panel | Click **03 ↔ 18 (control)** ("Readings selected. Recalculate exchange to see the result."), then **Recalculate exchange** | Comparison: 49 still conforms, 8 now fails, 8 indeterminate; no customer enters or leaves review; Fictional Customer B and Fictional Customer C stay in review (confirm on first take) | Click f+1 on each press; soft tick when the result lands |
| S18 | 1:09.0 (f2070) | 6.0 | 180 | R17 | Same, then punch-in 1.33x on the census line beside the control | Click **03 ↔ 17**, then **Recalculate exchange**; hold on the result and the census line | Comparison: totals unchanged; "Fictional Customer B leaves review. Fictional Customer C stays in review." Census line: "Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list. The 16 are included in the 52." (exact rendered Configure page text; P13 confirms it on the judged build) | Click f+1; soft tick when the result lands |
| S19 | 1:15.0 (f2250) | 6.0 | 180 | R17 | Same control and comparison panel | Click **03 ↔ 20 (canonical example)**, then **Recalculate exchange**; hold on the result and the second-person line | Comparison: totals unchanged; Fictional Customer B leaves review, Fictional Customer C stays. Second-person line: "Renewing a hold after any saved exchange other than 03 ↔ 20 needs a second person." (confirm on first take) | Click f+1; bed |

### B7. The corrected export (1:21.0 to 1:34.0, f2430 to f2819)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S20 | 1:21.0 (f2430) | 3.0 | 90 | R8 | Failed calibration Look-back toolbar, then Lab | **Edit lab**, **CSV import** tab | App text | Click f+1 on each press |
| S21 | 1:24.0 (f2520) | 4.0 | 120 | R8 | CSV import controls, then the top of the preview panel | **Load corrected export**, **Preview import** | "2 measurements ready to import"; the step-4 verdict line: "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8." | Click f+1 |
| S22 | 1:28.0 (f2640) | 3.5 | 105 | R8 | Punch-in 1.33x on **Saved evidence vs Proposed evidence** and **Changed measurements**, GP-BAL01-03 and GP-BAL01-20 | Hold | 100,034 to 100,015 mg; 100,015 to 100,034 mg | Bed |
| S23 | 1:31.5 (f2745) | 2.5 | 75 | R8 | Import button, then the Return control | **Import 2 measurements**, **Return to failed calibration** | App text | Click f+1; short swell f+1 after the save completes |

### B8. Same totals, decision changed (1:34.0 to 1:57.0, f2820 to f3509)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S24 | 1:34.0 (f2820) | 3.0 | 90 | R9 | Punch-in 1.33x on the counts, same framing as S09 | Hold | 49, 8, 8 | Soft tick f+1 on cut-in |
| S25 | 1:37.0 (f2910) | 5.0 | 150 | R9 | Consequence sentence under the heading, 1.33x | Hold | "16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results." | Bed |
| S26 | 1:42.0 (f3060) | 8.5 | 255 | R9 | Cut in at 1.33x (no animated punch-in) on **Decision summary** headline only (26 words, 8.3 s) | Hold | App text | Single low note f+1 when the headline is in frame |
| S27 | 1:50.5 (f3315) | 3.5 | 105 | R9 | "Totals are equal before and after." and **Affected lots**, 1.2x | One scroll, hold | GP-26Q2 1 to 0; GP-26Q4 7 to 8 | Bed |
| S28 | 1:54.0 (f3420) | 3.0 | 90 | R9 | **Approvals made stale**, 1.2x; approver name blurred unless P3 holds | Hold | Editorial caption from f3456 to f3509 (54 frames, 1.8 s): "Totals unchanged. Decision changed." | Bed |

S26 is the thumbnail frame. Optional insert O3 (+3.0 s) goes at the start of B3, before S07; it shifts S07 onward.

### B9. Stale refusal, withdrawal, renewed refusal (1:57.0 to 2:19.0, f3510 to f4169)

One continuous production capture (R11b and R12a to R12d, same OBS file). No state reset, no reordering, no re-enactment.

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S29 | 1:57.0 (f3510) | 8.5 | 255 | R11b | Cut in at 1.2x on GP-26Q4's **Containment** panel marked **Lot**, then the release transition dialog | Hold on "The evidence changed since the hold or approval was recorded. Review the current evidence below and use Repair hold before renewed approval." and "Release requirements are outstanding." Then open the transition, press, refusal appears, hold 3 s on "Release requirements are outstanding.", status unchanged | Jira's refusal as captured | Click f+1; same low tone as S02, f+1 after the refusal appears |
| S30 | 2:05.5 (f3765) | 4.0 | 120 | R12a | Failed calibration Look-back, notice area, 1.2x | **Withdraw draft** (shows the draft's key); hold on `Customer notice withdrawn. The Jira draft and its edits are preserved.` | App text | Click f+1; soft confirm tone f+1 |
| S31 | 2:09.5 (f3885) | 3.0 | 90 | R12b | Jira draft work item, labels field and description | Hold | `asfound-notice-withdrawn`; the preserved human note from B4 | Bed |
| S32 | 2:12.5 (f3975) | 3.0 | 90 | R12c | Jira `Lot: GP-26Q4`, status and transition control | Attempt the release transition again after withdrawal; refusal appears; status unchanged | Jira's refusal as captured. Lower third from f3975 for 90 frames: "Still refused after withdrawal" | Click f+1; low tone f+1 after the refusal |
| S33 | 2:15.5 (f4065) | 3.5 | 105 | R12d | **Impact record**, **Show the record**, one keyboard Page Down per section to **Withdrawn customer drafts**, stopping at **Superseding Lab revision** and keeping **Stored evidence** out of frame | Hold on the two revision rows | "Original Lab revision", "Superseding Lab revision" | Bed |

### B10. Why the release is blocked: Forge SQL and the workflow validator (2:19.0 to 2:31.0, f4170 to f4529)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S34 | 2:19.0 (f4170) | 12.0 | 360 | Card | Explanatory card, static, card in over 8 frames; legible from f4178, held 352 frames (11.73 s) | Static | Line 1: "Containment is a Forge app for Jira." Line 2: "Forge SQL stores the lab evidence, holds and approvals." Line 3: "A Jira workflow validator checks the approval against the current evidence at the release transition." | Bed drops to a simple pulse, never silent |

### B11. Repair, approve, release (2:31.0 to 2:45.0, f4530 to f4949)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S35 | 2:31.0 (f4530) | 4.5 | 135 | R13 | Jira `Lot: GP-26Q4`, **Containment** panel marked **Lot**, source block | **Repair hold**; wait for "Hold recorded for this source. Release needs second-person approval."; confirm "Held by the fictional sample technician." | App text | Click f+1; soft confirm tone f+1 |
| S36 | 2:35.5 (f4665) | 4.0 | 120 | R13 | Same block, 1.2x | **Approve release** as the reviewer; hold | "Current approval covers this source." | Click f+1 |
| S37 | 2:39.5 (f4785) | 5.5 | 165 | R15 | Jira status and transition control | Release transition; status moves to the release status; hold on `Jira status Done.` (confirm on first take) | Status lozenge | Resolving chord f+1 after the status changes |

### B12. Separate investigation: two people (2:45.0 to 3:05.5, f4950 to f5564)

Recorded on a separate fresh site D with two real authorized accounts (Person A and Person B). Never merged into the canonical footage. A persistent lower third from f5025 to f5564 (540 frames, 18.0 s) reads: "Separate investigation: two people, exchange 03 ↔ 17, two Jira accounts."

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S38 | 2:45.0 (f4950) | 2.5 | 75 | Card | Chapter card, static, card in over 8 frames; legible from f4958, held 67 frames (2.23 s) | Static | "Separate investigation: two people." | Music shifts to a distinct, simpler stem |
| S39 | 2:47.5 (f5025) | 3.0 | 90 | R18a | Jira `Lot: GP-26Q4`, **Containment** panel marked **Lot** (Person A's session) | **Approve release** on the fictional technician's original hold; hold on "Current approval covers this source." | App text; lower third starts | Click f+1 |
| S40 | 2:50.5 (f5115) | 3.5 | 105 | R18b | Lab, **CSV import**: **CSV contents** filled with the prepared three-line 03 ↔ 17 CSV, or the saved file selected in **CSV file**, then the preview | **Preview import**; hold on "2 measurements ready to import" and the **Import 2 measurements** button, then the verdict line; **Import 2 measurements**; **Return to failed calibration** | Preview heading "2 measurements ready to import"; totals 49 / 8 / 8 with 16 results need review; Fictional Customer B leaves review, Fictional Customer C stays in review; GP-26Q2 1 to 0 and GP-26Q4 7 to 8 (confirm on first take) | Click f+1; short confirmation tone |
| S41 | 2:54.0 (f5220) | 2.5 | 75 | R18c | Jira `Lot: GP-26Q4`, transition control | Attempt the release transition; refusal appears; status unchanged | Jira's refusal as captured | Click f+1; low tone f+1 |
| S42 | 2:56.5 (f5295) | 5.0 | 150 | R18d, R18e, R18f (one continuous take, two framings) | Lot **Containment** panel marked **Lot**, source block; then the Jira transition control | Person A chooses **Repair hold**; hold on "Hold recorded for this source. Release needs second-person approval."; **Approve release** is disabled with "You placed this hold, so a different person must approve it." (confirm on first take), hold; then attempt the release transition again; refusal, status unchanged | App text; refusal as captured | Click f+1 on Repair hold; muted click f+1 on the disabled button; click f+1 and low tone f+1 on the second refusal |
| S43 | 3:01.5 (f5445) | 4.0 | 120 | R18g | Person B's session: lot **Containment** panel marked **Lot**, then the Jira transition dialog and status | Person B chooses **Approve release** ("Current approval covers this source."); completes the release transition; status moves to **Done** | "Current approval covers this source."; status lozenge | Click f+1; resolving chord f+1 |

### B13. Verified native evidence: Rovo and Teamwork Graph (3:05.5 to 3:28.0, f5565 to f6239)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S44 | 3:05.5 (f5565) | 3.5 | 105 | R7 | Rovo chat, reply cropped to its key sentence, 1.33x | Hold | Lower third from f5565 for 105 frames: "Rovo agent: Containment look-back. State 1: original evidence" | Bed |
| S45 | 3:09.0 (f5670) | 4.0 | 120 | R10 | Same conversation, same framing | Hold | Lower third from f5670 for 120 frames: "Rovo agent: Containment look-back. State 2: corrected evidence" | Bed |
| S46 | 3:13.0 (f5790) | 3.5 | 105 | R14 | Same conversation, same framing | Hold | Lower third from f5790 for 105 frames: "Rovo agent: Containment look-back. State 3: renewed approval" | Bed |
| S47 | 3:16.5 (f5895) | 8.5 | 255 | R16 | Cut in at 1.2x (no animated punch-in) on the full Graph line and the two 14 July markers | Hold on the Graph line and markers, then choose the **Teamwork Graph: two links away** marker and hold on "Requiring review: 16 to 11." for 2.0 s | "Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so."; marker label "Teamwork Graph: two links away"; "Requiring review: 16 to 11." Lower third from f5895 for 345 frames (to f6239): "Teamwork Graph, read as the current user." | Click f+1 on the marker; bed |
| S48 | 3:25.0 (f6150) | 3.0 | 90 | R16 | Same framing | **Clear preview**; saved counts return | Saved counts 16; lower third continues to f6239 | Click f+1 |

Under F5 (Rovo not verified), S44 to S46 are replaced by R3 **Test yourself** for 11.0 s at the same timecode range. Under F6, S47 and S48 are framed below the Graph status line, hold on the **Direct Jira link** marker, and carry no Graph lower third.

### B14. Close: 151, 52 and 16 (3:28.0 to 3:50.0, f6240 to f6899)

| Shot | In | Sec | Frames | Source | Screen and zoom | Action | On-screen text or graphic | Audio cue |
|---|---|---:|---:|---|---|---|---|---|
| S49 | 3:28.0 (f6240) | 11.0 | 330 | Card | Census card, static, card in over 8 frames; legible from f6248, held 322 frames (10.73 s) | Static | Headline (Cascadia Mono): "151 / 52 / 16". Line 1: "151 exchanges keep 49, 8, 8." Line 2: "52 change which readings are flagged." Line 3: "16 of 151 exchanges change which shipped customers need review. The 16 are included in the 52." | Bed returns; soft tick f+1 on cut-in |
| S50 | 3:39.0 (f6570) | 6.5 | 195 | Card | Evidence-at-lock card, static, card in over 8 frames; legible from f6578, held 187 frames (6.23 s) | Static | Headline: "Strongest completed independent evidence". Body: locked at Tue 13:30 from the evidence table in `demo-script.md`; an independent item requires documented independent participation. The practitioner kit check was run inside the build pipeline on a kit the builders wrote, so it is not independent evidence. Default: "No independent review has finished yet. The reference calculator was written by the builders." | Bed continues |
| S51 | 3:45.5 (f6765) | 2.5 | 75 | Card | Fold card: two columns fold over 18 frames, then hold | One move, then hold. Card text is only the two lines below; "Caught in Jira." is narration and caption only and is never shown on the card | "Same totals." / "Different customer." | Music begins to resolve |
| S52 | 3:48.0 (f6840) | 2.0 | 60 | Card | "Containment" alone | Static to the last frame (f6899) | "Containment" | Final chord rings out under the last frame |

Shot totals by beat: 13.0, 10.0, 15.0, 12.5, 10.5, 20.0, 13.0, 23.0, 22.0, 12.0, 14.0, 20.5, 22.5, 22.0 = 230.0 s (6,900 frames). Shot frames are contiguous: S01 starts at f0, S52 ends at f6899, and every shot's start frame equals the previous shot's first frame plus its frame count.

## Optional inserts and the 4:15 hard cap

Optional inserts shift every later shot; masters with inserts are cut from the same core takes. Each optional shot has an explicit timecode: its core-relative insertion time, and its timecode in the master that uses all four inserts (cumulative shift in brackets).

| ID | Place | Core-relative in | With all inserts in | Adds | Frames | Shifts | Shots and copy |
|---|---|---:|---|---:|---:|---|---|
| O1a | After B11, before B12 | 2:45.0 (f4950) | 2:52.0 (f5160) to 3:00.0 (f5399) | +8.0 s | 240 | +8.0 s on O1b; +15.0 s total after O1a | Take R19, separate released lot. O1a 8.0 s (240 frames) on the escalation wording and observed status; O1b 4.0 s (120 frames) on the lot panel status. Lower third across O1a and O1b: "Post-release escalation: separate released lot." Shared wording: "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold." Narration: "If the lot is already released, Containment shows the status and asks Quality to check whether it shipped, review affected drafts and reassess the hold." [25] Include only if clean and the wording is in the judged build. |
| O1b | Directly after O1a | 2:53.0 (f5190) | 3:00.0 (f5400) to 3:04.0 (f5519) | +4.0 s | 120 | +12.0 s on S38 onward from O1; +19.0 s total after O1b | Same continuous take as O1a, on the lot panel status. Lower third continues. |
| O2 | Inside B5, before S14 | 0:54.5 (f1635) | 0:57.5 (f1725) to 1:01.5 (f1844) | +4.0 s | 120 | +4.0 s on S14 onward alone; +7.0 s total after O2 | Take R5, refusal before approval on held GP-26Q4. Lower third: "Before approval". Narration adds: "Held, with no approval, the transition is blocked." [8] |
| O3 | Start of B3, before S07 | 0:23.0 (f690) | 0:23.0 (f690) to 0:26.0 (f779) | +3.0 s | 90 | +3.0 s on S07 onward | Take R0, Configure page, four steps Done and "Guided setup ready. Open the failed calibration to begin." No narration. |
| O4 | After B13, before B14 | 3:28.0 (f6240) | 3:47.0 (f6810) to 3:53.0 (f6989) | +6.0 s | 180 | +6.0 s on S49 onward alone; +25.0 s total after O4 | Take R3, **Test yourself**: **Show the challenge**, card "2. Swap two readings", choose "No, the totals stay the same", **Reveal answer**, **Reset challenge**. Narration: "Judges can test themselves. Predict the swap, then reveal what the engine computes." [13] |

With all inserts in film order, O3 starts at 0:23.0 (f690), O2 at 0:57.5 (f1725), O1a at 2:52.0 (f5160), O1b at 3:00.0 (f5400) and O4 at 3:47.0 (f6810). In that master S07 starts at 0:26.0 (f780), S14 at 1:01.5 (f1845), S38 at 3:04.0 (f5520), S49 at 3:53.0 (f6990) and S52 ends on f7649 (4:14.967); the last frame index is f7649 of 7,650 frames.

Core 6,900 frames plus O1 (360), O2 (120), O3 (90) and O4 (180) = 7,650 frames = 255.0 s = 4:15, the hard cap. Any master that uses inserts must keep its total at or under 7,650 frames; if an insert grows, drop another so the cap holds.

## Captions for the two sixteens

- File: `film-kit/copy.json` (`srt.cues`). English only, uploaded to YouTube, not burned in.
- Opening sixteen, B1 (S02 and S03): editorial caption "16 results need review"; narration cue "16 results still need review."
- Closing sixteen, B14 (S49): card line "16 of 151 exchanges change which shipped customers need review. The 16 are included in the 52."; narration cues "16 of 151 exchanges change which shipped customers need review." and "The 16 are included in the 52."
- Other captions follow the narration word for word, with numbers as digits (49, 8, 8, 16, 151, 52, 03, 17, 18, 20, 14 July).
- The SRT is retimed against the final voiceover; cues never overlap and stay inside f0 to f6899. The draft cues in `film-kit/copy.json` sit inside each beat's frame range and stay at or below 2.3 words per second.

## Pre-flight checklist (owner, before recording)

Settings and data

- [ ] P1. Freeze functional merges and deploy that commit to the judged app. Record the installed Forge version and the exact source commit; it must be the build that judges will install. Re-pin every citation in both docs to that commit and re-run the label check before recording. Confirm the in-flight features are in the judged build: feat-pick guided picks and census line, esc-lot and esc-cal shared wording, and native Rovo availability.
- [ ] P2. Use fresh, dedicated Jira sites: A rehearsal, B recording, C spare, and D for the separate two-person investigation. Each with a neutral project name. No real company, customer or person names anywhere in frame.
- [ ] P3. The recording account has a neutral display name and a generic avatar. Its name appears in the stale-approval line of **What the correction changed** (`forge/ui/src/Reversal.tsx`). If that is not possible, blur it in the edit. Person A and Person B on site D also use neutral display names; no account id or email is shown.
- [ ] P4. Configure: **Step change** policy, **Post as the app**, release status **Done**, **QA approver group (optional)** blank, **Additional release statuses (optional)** blank.
- [ ] P5. **Run guided setup** shows all four steps Done and "Guided setup ready. Open the failed calibration to begin."
- [ ] P6. **Self-test** reports 71 of 71 engine reference rows matching and **Workflow protection** verified.
- [ ] P7. **Live only.** Native Rovo: the **Containment look-back** agent appears in Rovo chat and answers once in a scratch conversation. Rovo credits are available. Start a new conversation for R7 and keep it open through R10 and R14. `app.rovo` accepted at deploy.
- [ ] P8. **Live only.** Confirm organization administrator consent and the actual **Teamwork Graph: two links away** candidate in **Linked onset candidates** on site A. **Self-test** may run a browser probe, which does not establish that the two-link candidate appears in the panel. If the live candidate is missing, use F6.
- [ ] P9. Confirm the `feat-pick` lane is in the judged build: Configure **Preview the correction** shows **Choose two readings** with **03 ↔ 18 (control)**, **03 ↔ 17** and **03 ↔ 20 (canonical example)**, the disclosure line, the census line and the second-person line. If absent, use F4.
- [ ] P10. Choose **Dismiss walkthrough** (`forge/ui/src/Walkthrough.tsx`) and confirm it stays dismissed when moving between the failed calibration, the lot and the Lab in the same browser tab. It is stored for the browser session only. The rail header reads `Step N of 7: <step>. Next action: <action>`, or the saved-onset headline; **Show walkthrough** brings it back.
- [ ] P11. Prepare the two-person materials. Two distinct authorized Jira accounts, Person A and Person B, on site D, each with its own Chrome profile and neutral display name. Prepare the 03 ↔ 17 CSV by extracting only the header line and lines 29 and 43 from `docs/validation/original-export.csv` and swapping the value cells: GP-BAL01-03 set to 100011 mg and GP-BAL01-17 set to 100034 mg. The CSV must hold only those three lines (2 data rows); do not edit the full 71-row export, because the parser maps every supplied row and the import button counts them all. Paste the three lines into **CSV contents** or save them and select the file in **CSV file**. Do not use the preset **Load corrected export** for R18b. Confirm the two-person session has completed on the judged build before recording R18, or use F3.
- [ ] P12. **Live only.** For O1 only: prepare a separate sample run where a lot already in a release status (Done) has approval covering older evidence after a later saved correction. Confirm the shared wording is in the judged build. If not clean, leave O1 out.
- [ ] P13. Confirm the 151-exchange census wording in the judged build matches `docs/validation/reference/swap-census.md`: 97 keep every verdict, 2 flip verdicts with the same flagged IDs, 36 have different flagged IDs but the same customers, 16 have different customers; the 16 are included in the 52. Confirm the Configure page census line beside **Choose two readings** renders exactly: "Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list. The 16 are included in the 52." That exact sentence is what S18 punches in on; if it differs on the judged build, stop and re-quote script B6, shot list S18, devpost-draft.md and the recording sequence before filming.

Screen

- [ ] P14. Chrome full screen, no address bar, no extensions, no bookmarks bar. Windows Focus or Do Not Disturb on. Mail, chat and update prompts closed.
- [ ] P15. Keep the record's **Stored evidence** section (`forge/ui/src/Impact.tsx`) out of frame. The one **Show the record** disclosure renders the **Confirmed by (Atlassian account ids)** list inline under **Stored evidence**, after **Withdrawn customer drafts** and **Assumptions**. Stop S33 at **Superseding Lab revision**. The panel's own Stored evidence section shows only a count, `Confirmed by N Jira users` (`forge/ui/src/Panel.tsx`), with no raw ids.
- [ ] P16. 10 s test capture: `ffprobe` shows 30 fps constant; a 1.33x punch-in on the counts is sharp; the panel renders in the light theme; no site name, URL, avatar or personal data is visible after the top crop.

Machine

- [ ] P17. Laptop plugged in, Performance mode rather than Turbo. Pause build lanes and other heavy jobs for the session; this machine has powered off under heavy load before.
- [ ] P18. At least 40 GB free on the capture drive; site B's continuous R2 to R16 capture is one long file, plus the separate R17, R18 and R19 recordings.

Props and sound

- [ ] P19. 100 g weight and balance with plain asset tags over every maker plate and logo. Check the display can show 100.080 g; if not, plan the labelled overlay (F8).
- [ ] P20. Music is original or licensed for YouTube, with no lyrics. Licence or source note filed with the project.
- [ ] P21. Voiceover mic and room checked: one test line recorded and played back on headphones and a phone speaker. The owner records the narration in English. No audio or video tool or model attribution is added in the credits.

Run sheet

- [ ] P22. Print the capture order (R0 to R19) and the take log. Each one-shot take (R4, R6, R8, R12a, R13, R15, plus R18b and R18g on site D) is preceded by a 3 s slate and followed by a playback check of the continuous recording before the next one-shot action.
- [ ] P23. Each live-proof item (L1 to L15) gets its take ID in the log before the cut is locked. Any take showing one of the messages in F9 (the catch path or a setup-probe refusal) is a setup problem, not proof.
- [ ] P24. Lock film evidence at Tue 13:30 (S50 card and narration), finish the edit, upload the cut public, then complete the signed-out public YouTube playback check before submission: public URL, signed-out playback, captions on, phone playback, duration under 5:00. Log the URL, date and result.
