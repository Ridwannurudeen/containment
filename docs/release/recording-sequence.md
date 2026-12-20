# Hero film recording sequence (3:50 cut)

Click-by-click recording plan for Tuesday's filming, in the order the owner records, grouped by screen and Jira state so each state is set up once. Framing, capture settings, pre-flight checks and beat timings are in [shot-list.md](shot-list.md). Edit order, narration, cards and fallbacks are in [demo-script.md](demo-script.md).

- **Core cut:** 3:50 (230.0 s, 6,900 frames, 52 shots S01 to S52, 14 beats B1 to B14).
- **Optional inserts:** O1 to O4 add at most 25.0 s, to the 4:15 hard cap (255.0 s, 7,650 frames). Insert takes never change the core shot ids or timecodes; where an insert is used it shifts later shots by its own length, as listed in the shot list.
- **Sample:** Mass chain v3 on the judged Containment build, live in Jira. Record the installed Forge version and product commit in `NOTES.md` before the first take.
- **Source pins:** labels below were checked against `forge/static` and `forge/ui/src` at `1480026` (with the `w3-film-story` fix 4 changes merged) and the lane commits named in the script: `feat-pick` `93183c0` and `a0e7796` (now on the main line), `esc-lot` `1359486`, `esc-cal` `d6f4b43` with its shared-wording amendment, and `rovo-lot` `1ace0fa`. Re-pin to the exact judged commit at pre-flight P1 and re-run the label check before recording.
- **Live only:** Rovo, Teamwork Graph, `Get started` style admin entry points and the two-person investigation are captured only on the judged build. Never stage, mock or reuse footage from another state.
- **Keys:** keep the failed calibration, lot and draft work item keys in the take log (`NOTES.md`). Keys change when a sample is recreated or reset.

## 1. Recording order at a glance

| Order | Take | Screen and state | Covers | Minutes |
|---:|---|---|---|---:|
| 1 | R0 | Configure, fresh site | O3 (optional) | 8 |
| 2 | R17 | Configure, configured site, read-only preview | S16 to S19 | 8 |
| 3 | R1 | Physical balance, independent | S06 | 7 |
| 4 | R2 | Site B, baseline original evidence, unapproved | S07 to S10 | 8 |
| 5 | R3 | Same baseline, read-only challenge | O4, F5 | 5 |
| 6 | R4 | Same baseline, draft notice write | S11, S12 | 7 |
| 7 | R5 | Same baseline, pre-approval refusal | O2 (optional) | 4 |
| 8 | R6 | Same baseline, approve original hold | S13 to S15 | 5 |
| 9 | R7 | Approved original evidence, Rovo state 1 | S44 | 4 |
| 10 | R8 | Approved original evidence, correction import | S20 to S23 | 7 |
| 11 | R9 | Corrected evidence, approval stale | S24 to S28 | 9 |
| 12 | R10 | Corrected evidence, Rovo state 2 | S45 | 4 |
| 13 | R11 | Corrected evidence, stale refusal tight and wide | S01 to S03, S05 source, S29 | 10 |
| 14 | R12 | Corrected evidence, withdrawal, preserved draft, renewed refusal and Impact record | S30 to S33 | 10 |
| 15 | R13 | Corrected and withdrawn, repair hold and approve | S35, S36 | 6 |
| 16 | R14 | Renewed approval, Rovo state 3 | S46 | 3 |
| 17 | R15 | Renewed approval, release transition | S37 | 5 |
| 18 | R16 | Released, onset preview and Teamwork Graph | S47, S48 | 8 |
| 19 | R18 | Site D, separate two-person investigation | S39 to S43 | 30 |
| 20 | R19 | Separate fresh sample or site, post-release escalation | O1 (optional) | 15 |

R2 to R16 are one continuous OBS recording on site B, with a marker dropped at each R-number. R0, R1, R17, R18 and R19 are separate recordings. For the full clock plan, see section 5.

**Contingency slot R3b (fallback F4 only).** If P9 fails or R17 cannot be captured, the three Lab presets for fallback F4 are filmed as R3b in the same continuous file after R3 and before R4, or at the latest before R8 (see State C1 below). R3b is read-only and outside the normal plan; it adds no minutes to the table above and uses the freed R17 minutes.

### Shared capture and sanitization rules

- **Capture:** settings from [shot-list.md](shot-list.md): 2560 x 1440 region at 30 fps, OBS MKV, top 160 px cropped in edit, Chrome full screen with no address bar, bookmarks bar hidden, no extensions, light Jira theme, Windows scaling 150%, Chrome zoom 100%. Cursor discipline and scroll rules are in the shot list.
- **Sanitization on every take:** no account ids, no site names, no install links. Crop the Jira top bar (it carries the site name and avatar), keep Chrome full screen with no address bar, never open, paste or show an install link, app id, cloud id, personal domain or email, and blur any accidental personal identifier. Keep the Impact record `Stored evidence` section out of frame everywhere; it lists `Confirmed by (Atlassian account ids)`. The recording account and both site D accounts use neutral display names (P3, P11). The `Fictional sample data` tag is on every frame of S01 to S04 and S07 to S52 per the shot list.
- **Take log:** one row per take in `NOTES.md`: take ID (R-number plus letter), site (A, B, C or D), clock time, result (good, retake, fallback), note, and the failed calibration, lot and draft work item keys used.
- **Slate and playback:** every one-shot take (R4, R6, R8, R12a, R13, R15, plus R18b and R18g on site D) is preceded by a 3 s slate and followed by a playback check of the continuous recording before the next one-shot action (P22).

## 2. Take sheets in recording order

### Group A: Configure page (forge/static)

#### R0. Setup on a fresh site (optional insert O3)

- **Prerequisite state.** Fresh judged Jira site (site B for recording; rehearse on site A) with the app installed and Chrome framed on Configure. Fields per P4: `Software space` selected, `Work-item type` and `Work-item link type` chosen, `Saved policy` set to `Step change`, `Summary comment` set to `Post as the app`, `Release status` set to `Done`, `QA approver group (optional)` and `Additional release statuses (optional)` blank. Site C stays prepared to R0 as the spare.
- **Click path.**
  1. Open `Manage apps`, then choose `Configure` for this app to open its `Lab settings` page (`forge/static/index.html`).
  2. Confirm the fields above. Click `Run guided setup`.
  3. Hold as the four `Guided setup steps` reach `Done`: `Save settings`, `Create mass-v3 sample & fictional hold`, `Install release gate`, `Verify Jira refusal on held GP-26Q4`.
  4. Wait for the status `Guided setup ready. Open the failed calibration to begin.`
  5. Off camera: click `Self-test`. Wait for `Reference arithmetic: passed` with `71 of 71 reference rows match.` and `Workflow protection: ready`. If `Workflow protection is unverified. Run guided setup (install) again to record the release status ids.` appears, click `Run guided setup` again and rerun `Self-test`. Confirm `Investigation ready. Core setup self-test passed.`
- **On screen.** The four guided setup steps all showing `Done` and the status `Guided setup ready. Open the failed calibration to begin.` (O3 copy). Self-test output is pre-flight evidence (P5, P6), not film.
- **Sanitize.** No account ids, no site names, no install links. Frame the guided setup rail and status only; keep the `Software space` selector (space name) out of frame, crop the Jira top bar, keep Chrome full screen, and never show an install link, app id or URL.
- **Covers.** O3 only (optional; start of B3 before S07, core-relative 0:23.0, f690; with all inserts 0:23.0 to 0:26.0, f690 to f779, +3.0 s, 90 frames; shifts S07 onward). No core shot id.
- **Recovery.** If setup stops at a step, follow the on-page fix and rerun `Run guided setup`; rerun `Self-test` afterwards. On the recording site never use `Reset sample lab` for recovery; move to spare site C.

#### R17. Judge-selected control: choose two readings (take with guided pick 03 ↔ 17)

- **Prerequisite state.** Configure page on any configured judged site with the `feat-pick` lane in the build (P9). `Preview the correction` shows `Choose two readings` with the three guided buttons, the preview-only disclosure, the census line and the second-person line. Read-only in memory on the original fictional mass-v3 sample under `Step change`; zero writes; repeatable in place. Record it as a separate recording (after R0 on site B before R2, or on configured site A).
- **Click path.**
  1. On `Lab settings`, in the `Preview the investigation` section, click `Preview the correction`. Wait for the status `Correction preview on: the fictional exchange is applied in memory only. Nothing is held or released in Jira.`
  2. Expand `Choose two readings`. Hold on the disclosure `Preview only, nothing saved. Uses the original fictional sample under Step change.` and the guided buttons `03 ↔ 18 (control)`, `03 ↔ 17`, `03 ↔ 20 (canonical example)`.
  3. **S17 (03 ↔ 18 control):** click `03 ↔ 18 (control)`. The feedback reads `Readings selected. Recalculate exchange to see the result.` Click `Recalculate exchange`. Wait for `Exchange ready: GP-BAL01-03 ↔ GP-BAL01-18.` Hold on the comparison: `Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate`, no customer enters or leaves review, `Fictional Customer B and Fictional Customer C stay in review`.
  4. **S18 (guided pick 03 ↔ 17):** click `03 ↔ 17`. The feedback reads `Readings selected. Recalculate exchange to see the result.` Click `Recalculate exchange`. Wait for `Exchange ready: GP-BAL01-03 ↔ GP-BAL01-17.` Hold on the result and the census line `Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list. The 16 are included in the 52.` (the exact text rendered on the Configure page; P13 confirms it on the judged build). Result: totals unchanged; `Fictional Customer B leaves review. Fictional Customer C stays in review.`
  5. **S19 (03 ↔ 20 canonical example):** click `03 ↔ 20 (canonical example)`. The feedback reads `Readings selected. Recalculate exchange to see the result.` Click `Recalculate exchange`. Wait for `Exchange ready: GP-BAL01-03 ↔ GP-BAL01-20.` Hold on the result and the second-person line `Renewing a hold after any saved exchange other than 03 ↔ 20 needs a second person.` Result: totals unchanged; Fictional Customer B leaves review, Fictional Customer C stays.
  6. Repeat any pick in place; zero sample writes.
- **On screen.** S16: expanded `Choose two readings`, three guided buttons, disclosure line. S17: 03 ↔ 18 comparison. S18: 03 ↔ 17 comparison and the 151, 52 and 16 census line. S19: 03 ↔ 20 comparison and the second-person line. Lower third in edit: `Judge-selected preview: fictional sample, nothing saved.`
- **Sanitize.** No account ids, no site names, no install links. Frame the preview section only; keep the `Software space` selector and its space name out of frame, no address bar, no URL, no install link or app id.
- **Covers.** S16 (B6, 1:01.0, f1830, 3.5 s, 105 frames); S17 (B6, 1:04.5, f1935, 4.5 s, 135 frames); S18 (B6, 1:09.0, f2070, 6.0 s, 180 frames); S19 (B6, 1:15.0, f2250, 6.0 s, 180 frames).
- **Recovery.** Repeatable in place. If the guided buttons or lines are absent, use F4: cut B6 (20.0 s) and use the saved investigation's existing `Preview a reading exchange` presets 03 ↔ 18, 03 ↔ 14 and 03 ↔ 20 in Lab for 12.0 s with matching fallback narration and captions; Fictional Customer B leaves review only on 03 ↔ 20, while both B and C remain on 03 ↔ 18 and 03 ↔ 14. Give the other 8.0 s back to B8 holds and report the missing feature. Those presets read the saved evidence, so if P9 fails or R17 cannot be captured they must be filmed on the original evidence in the continuous file after R3 and before R4, or at the latest before R8 (slot R3b in State C1). The `03 ↔ 17` guided pick is required for S18.

### Group B: Physical balance (independent)

#### R1. Balance close-up

- **Prerequisite state.** Physical props ready (P19): 100 g weight and balance with plain asset tags over every maker plate and logo; display can show `100.080 g` (or use the labelled F8 overlay, never a different real reading presented as the sample). Independent of Jira state; site B may be settling or ready.
- **Click path.** No screen click. Place the weight on the pan; let the display settle on `100.080 g`. Record a close-up on the pan and display, display in the upper third. Three takes.
- **On screen.** The balance display reading `100.080 g`; plain asset tags; no fictional tag on S06 (the fictional tag rule covers S01 to S04 and S07 to S52 only). Lower third added in edit from 0:15.0 (f450): `Fictional sample reading: +80 mg as-found error.`
- **Sanitize.** No account ids, no site names, no install links. No computer or Jira screen in frame; cover all maker plates and logos; no personal labels, papers, emails or URLs.
- **Covers.** S06 (B2, 0:13.5, f405, 9.5 s, 285 frames).
- **Recovery.** Retake independently. If the physical display cannot show 100.080 g, use F8 (labelled overlay on the real balance, or cut S06 to 4.5 s and give 5 s to B3).

### Group C: Canonical investigation, site B (one continuous OBS recording from R2 to R16)

Start OBS before R2 and keep it running through R16, dropping a marker at each R-number. All takes in this group share the failed calibration `Failed calibration: CAL-REF100G-NOV-FAILED` and the lot `Lot: GP-26Q4` unless a reset moved the run to spare site C with new keys.

#### State C1: Baseline original evidence, GP-26Q4 held by the fictional sample technician, no approval, no draft, no correction

**F4 reserve (R3b).** If P9 fails or R17 cannot be captured, capture the three Lab `Preview a reading exchange` presets in this continuous file after R3 and before R4, or at the latest before R8. They read the saved original evidence and cannot be captured after R8 changes it (see R3b below).

#### R2. Look-back baseline

- **Prerequisite state.** Site B after R0, `Self-test` passed off camera (P5, P6), fresh sample, original evidence, baseline counts, no draft, no correction. Start the continuous OBS recording before this take.
- **Click path.**
  1. On `Lab settings`, click `Open failed calibration <KEY>` (the Jira work item `Failed calibration: CAL-REF100G-NOV-FAILED` opens).
  2. If the `Hero walkthrough` rail appears, click `Dismiss walkthrough` before the take; confirm the `Show walkthrough` button replaces it and it stays dismissed across the failed calibration, the lot and Lab in this tab. Do not click `Show walkthrough` again.
  3. Open the `Look-back` panel. Hold on the heading `Look-back: REF-100G` and the consequence sentence `16 results need review. Shipped to Fictional Customer B (lot GP-26Q2), Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 7 results.` (S07, S08).
  4. Frame the counts: `71 measurements, 65 in scope.`, `Saved policy, Step change:`, `49 still conforms`, `8 now fails`, `8 indeterminate`. Then one scroll to `Traceability chain` and the `REF-100G` node with `65 measurements` (S09).
  5. One scroll to `Lots and customers`: the table shows `GP-26Q2` with `Fictional Customer B`, `GP-26Q3` with `Fictional Customer C`, and `GP-26Q4` with `Not recorded as shipped` (S10; consequence sentence above if in frame).
- **On screen.** `Look-back: REF-100G`; consequence sentence; `71 measurements, 65 in scope.`; `Saved policy, Step change:`; `49 still conforms`; `8 now fails`; `8 indeterminate`; `Traceability chain` with `REF-100G` and `65 measurements`; `Lots and customers` with Fictional Customer B and Fictional Customer C. Lower third in edit: `Fictional sample: Mass chain v3, Step change policy.`
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar (site name and avatar), no address bar, no URL or install link; keep the panel frame clear of any user avatar or name.
- **Covers.** S07 (B3, 0:23.0, f690, 3.5 s, 105 frames); S08 (B3, 0:26.5, f795, 4.5 s, 135 frames); S09 (B3, 0:31.0, f930, 7.0 s, 210 frames); S10 (B4, 0:38.0, f1140, 4.0 s, 120 frames).
- **Recovery.** Read-only; repeat in place while the baseline state holds. If the wrong counts appear, stop and rerun `Self-test` on the spare site; never reset site B.

#### R3. Test yourself (optional insert O4 and fallback F5)

- **Prerequisite state.** Same baseline state as R2, before R4 and R8, on the failed calibration's `Look-back` panel. Read-only: revealing computes the engine answer and saves nothing.
- **Click path.**
  1. In the `Look-back` panel scroll to `Test yourself`. Click `Show the challenge`.
  2. **For O4 (6.0 s insert):** in card `2. Swap two readings`, choose `No, the totals stay the same`. Click `Reveal answer` (accessible label `Reveal answer: swap the two readings`). Wait for `Revealing…` to finish and the engine answer to appear. Hold. Click `Reset challenge`.
  3. **For F5 (11.0 s fallback for Rovo):** click `Show the challenge`; choose a prediction on each of the three cards (`1. Move the onset to 14 July`, `2. Swap two readings`, `3. Who leaves the review list?`) before clicking `Reveal answer` on each; wait for each engine answer; then click `Reset challenge`.
- **On screen.** `Test yourself`, `Show the challenge`, card `2. Swap two readings`, the chosen `No, the totals stay the same`, and the revealed engine answer. For F5, all three cards with a chosen prediction and revealed answer.
- **Sanitize.** No account ids, no site names, no install links. Same panel crop as R2; no URL, no address bar, no user name or avatar.
- **Covers.** O4 only (optional; after B13 before B14, core-relative 3:28.0, f6240; with all inserts 3:47.0 to 3:53.0, f6810 to f6989, +6.0 s, 180 frames; shifts S49 onward) and under F5 supplies the S44 to S46 window (B13, 3:05.5 to 3:16.5, 11.0 s) instead of Rovo. No core shot id in the normal cut.
- **Recovery.** Read-only; click `Reset challenge` and repeat in place before R4.

#### R3b. Lab reading-exchange presets (fallback F4 reserve only; original evidence before R8)

- **Prerequisite state.** Filmed only if P9 fails or R17 cannot be captured (fallback F4). Same baseline state as R2 and R3: original evidence saved, after R3 and before R4, and at the latest before R8. On the failed calibration's Lab page with the `CSV import` tab open. The `Preview a reading exchange` presets read the saved evidence, so they cannot be captured after R8 changes it. Read-only: no preview is saved, held or released.
- **Click path.**
  1. On the failed calibration's `Look-back` panel click `Edit lab`, then click the `CSV import` tab. Scroll to the `Preview a reading exchange` section.
  2. Click `Preview 03 ↔ 18`. Wait for the comparison. Hold on the verdict totals (49 still conforms, 8 now fails, 8 indeterminate; 16 results need review) and on Fictional Customer B and Fictional Customer C both staying in review (fallback narration: `03 with 18 keeps B and C.`).
  3. Click `Preview 03 ↔ 14`. Wait for the comparison. Hold on the verdict totals unchanged and on Fictional Customer B and Fictional Customer C both staying in review (fallback narration: `03 with 14 also keeps B and C.`).
  4. Click `Preview 03 ↔ 20`. Wait for the comparison. Hold on the verdict totals unchanged and on `Fictional Customer B leaves review. Fictional Customer C stays in review.` (fallback narration: `03 with 20: B leaves review, C stays.`).
  5. Repeat any preset in place; zero sample writes.
- **On screen.** The `Preview a reading exchange` heading, the preset buttons `Preview 03 ↔ 18`, `Preview 03 ↔ 14` and `Preview 03 ↔ 20`, and the comparison panel for each pick. `Preview 03 ↔ 18` and `Preview 03 ↔ 14` keep Fictional Customers B and C in review; `Preview 03 ↔ 20` makes Fictional Customer B leave review and keeps Fictional Customer C in review (`docs/validation/swap-experiment.md:42-44`). Fallback captions in edit, retimed to the 12.0 s window at or below 2.3 words a second: `Preview exchanges.`, `03 with 18 keeps B and C.`, `03 with 14 also keeps B and C.`, `03 with 20: B leaves review, C stays.`, `Nothing saved.`
- **Sanitize.** No account ids, no site names, no install links. Frame the `Preview a reading exchange` section and comparison panel only; keep the `Software space` selector and its space name out of frame, crop the Jira top bar, no address bar or URL, no install link or app id, keep `Stored evidence` out of every frame.
- **Covers.** Fallback F4 only: replaces B6 (S16 to S19, 1:01.0 to 1:21.0, 20.0 s) with 12.0 s of Lab preset footage plus 8.0 s returned to B8 holds. No core shot id in the normal cut.
- **Recovery.** Read-only and repeatable in place before R8. If a preset result is unclear, click the preset again. If the presets were not captured before R8, the saved evidence has changed and fallback F4 footage cannot be captured on this sample; report the missing feature rather than staging it.

#### R4. Draft notice with human edit (one-shot write)

- **Prerequisite state.** Baseline original evidence, no draft for GP-26Q2 yet. GP-26Q4 still held and unapproved. On the failed calibration's `Look-back` panel. This is the first one-shot write; it sets the draft to unsent until R12a.
- **Click path.**
  1. On the failed calibration's `Look-back` panel, click **Review containment** in the Investigation toolbar; it scrolls to **Lots and customers**.
  2. In the `GP-26Q2` row click `Draft notice` (accessible label `Draft notice for lot GP-26Q2`). Wait for the status `Customer notice drafted for human review and sending.`
  3. Click `Open draft <KEY>`. The Jira work item `Draft customer notice: GP-26Q2` opens. Cut to the work item title, description and status area.
  4. In the description, type the short human note `Please confirm the lot numbers before sending.` and save it. Leave the draft unsent and hold on the saved note.
- **On screen.** S11: Look-back toolbar, scroll to `Lots and customers`, GP-26Q2 row, `Draft notice`, `Open draft <KEY>`. S12: Jira work item `Draft customer notice: GP-26Q2`, title, description with the saved human note, untouched draft status. Lower third in edit: `Draft, unsent`. Do not show the customer line as a caption.
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar (reporter, assignee and avatar stay out of frame), no address bar or URL, no install link; keep `Stored evidence` out of every frame.
- **Covers.** S11 (B4, 0:42.0, f1260, 4.0 s, 120 frames); S12 (B4, 0:46.0, f1380, 4.5 s, 135 frames).
- **Recovery.** If the write is unclear, click `Refresh` (toolbar) or `Refresh Look-back` when offered and look for `Open draft <KEY>` on GP-26Q2; reopen the existing draft read-only for S12. If the click itself needs a retake after the draft exists, do not create a second draft: move to spare site C and restart at R0 with new keys.

#### R5. Pre-approval refusal (optional insert O2 only)

- **Prerequisite state.** Baseline original evidence after R4, GP-26Q4 held by the fictional sample technician and still unapproved. Slate this take `Before approval`. Never use this take in B1 or B9.
- **Click path.**
  1. In `Lots and customers` click `GP-26Q4` (accessible label `Open lot GP-26Q4`) to open the Jira work item `Lot: GP-26Q4`. Expand the `Containment` panel marked `Lot`. Expect `Lot GP-26Q4` and `Held by the fictional sample technician.`
  2. Open Jira's status menu and choose the configured release transition to `Done`; confirm if Jira opens a dialog.
  3. Hold on the refusal `Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person.` and the unchanged Jira status.
- **On screen.** Jira `Lot: GP-26Q4`, the fictional holder line, the transition attempt, the refusal and the unchanged status. Lower third in edit: `Before approval`.
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar (avatar and account menu), keep any transition actor name or avatar out of frame or blur it, no address bar or URL.
- **Covers.** O2 only (optional; inside B5 before S14, core-relative 0:54.5, f1635; with all inserts 0:57.5 to 1:01.5, f1725 to f1844, +4.0 s, 120 frames; shifts S14 onward). No core shot id.
- **Recovery.** The refusal changes nothing; repeat the transition in place while GP-26Q4 remains unapproved. If R5 is skipped or R6 has already recorded approval, drop O2; never fake it.

#### R6. Approve the original hold (one-shot write; second person)

- **Prerequisite state.** Baseline original evidence after R4 and R5, GP-26Q4 held by the fictional sample technician, unapproved. You are the real authorized reviewer and a different person from the fictional holder. One-shot write: records second-person approval for the original evidence; leaves the Jira status unreleased.
- **Click path.**
  1. On the Jira lot `Lot: GP-26Q4`, expand its `Containment` panel marked `Lot`. Hold on `Lot GP-26Q4`, `Jira status ...`, `Hold recorded.` and `Held by the fictional sample technician.` (S13).
  2. Under the source block `CAL-REF100G-NOV-FAILED`, click `Approve release` (visible text; accessible label `Approve release for CAL-REF100G-NOV-FAILED on lot GP-26Q4`).
  3. Wait for the status `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` Hold on `Second-person approval is current for the held source calibration.` and `Current approval covers this source.` (S14, S15). Leave the Jira status unchanged and unreleased.
- **On screen.** `Lot GP-26Q4`, Jira status line, `Held by the fictional sample technician.`, the confirmation `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.`, `Second-person approval is current for the held source calibration.`, `Current approval covers this source.`
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar (avatar, profile and account menu), no address bar or URL, no install link; no people picker or user profile is opened.
- **Covers.** S13 (B5, 0:50.5, f1515, 4.0 s, 120 frames); S14 (B5, 0:54.5, f1635, 3.0 s, 90 frames); S15 (B5, 0:57.5, f1725, 3.5 s, 105 frames). With O2 in the master, S14 onward shifts +4.0 s.
- **Recovery.** If approval is uncertain, click `Retry` on the alert or `Refresh` in the toolbar and reread the source. If the source shows awaiting approval and the holder is still the fictional technician, continue to `Approve release`. If the click missed after approval landed, move to spare site C and restart at R0.

#### State C2: Approved original evidence; GP-26Q4 held and unreleased; draft unsent

#### R7. Rovo state 1 (live only; first of the Rovo takes)

- **Prerequisite state.** After R6 approval, before R8 correction. Approved original evidence; lot not released. Live only (P7): native Rovo agent `Containment look-back` appears in Rovo chat, credits are available, `app.rovo` accepted at deploy.
- **Click path.**
  1. Start a new conversation with the agent `Containment look-back`.
  2. Use the exact prompt `For this failed calibration, is a lot held and what does release need?` (manifest conversation starter). Append the failed calibration Jira key if Rovo needs it. Reuse this same prompt for R10 and R14.
  3. Wait for the reply. Expect it to describe GP-26Q4's current approval and continued unreleased status. Keep this same conversation open through R10 and R14; never merge separate conversations.
- **On screen.** Rovo chat reply, cropped to its key sentence at 1.33x in edit. Lower third in edit: `Rovo agent: Containment look-back. State 1: original evidence`. Show what the reply actually says.
- **Sanitize.** No account ids, no site names, no install links. Crop out the chat profile, avatar, account name and any email, crop the Jira/Rovo site header and URL, keep Chrome full screen, and hide other chat history in the sidebar.
- **Covers.** S44 (B13, 3:05.5, f5565, 3.5 s, 105 frames).
- **Recovery.** If the live Rovo answer is unavailable, use F5: R3 `Test yourself` extended to 11.0 s replaces S44 to S46 with matching narration and captions; F5 removes the Best Agents inclusion gate 6 video proof, so re-check that gate before selecting it. If the conversation is lost after the correction, move to spare site C, restart at R0 and start a new conversation.

#### R8. Correction: preview and import the corrected export (one-shot write)

- **Prerequisite state.** Approved original evidence after R7, draft unsent, original readings still saved. The corrected export is offered only while GP-BAL01-03 is 100034 mg and GP-BAL01-20 is 100015 mg. The import of `Import 2 measurements` is the one-shot write.
- **Click path.**
  1. On `Look-back`, click `Edit lab` in the toolbar. Lab opens.
  2. Click the `CSV import` tab.
  3. In `Import measurements`, click `Load corrected export`. The CSV contents fill with the two-row corrected export.
  4. Click `Preview import`. Wait for the heading `2 measurements ready to import`. Read the verdict line `Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.` (S21).
  5. Under `Saved evidence vs Proposed evidence`, frame `Changed measurements`: `GP-BAL01-03` changes from 100,034 to 100,015 mg and `GP-BAL01-20` changes from 100,015 to 100,034 mg (S22).
  6. Click `Import 2 measurements` once. Wait for `Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.`
  7. Click `Return to failed calibration` (S23).
- **On screen.** S20: Look-back toolbar, `Edit lab`, Lab `CSV import` tab. S21: import controls and preview top, `2 measurements ready to import`, verdict line. S22: `Saved evidence vs Proposed evidence`, `Changed measurements`, the two changed values. S23: `Import 2 measurements` button, then `Return to failed calibration`.
- **Sanitize.** No account ids, no site names, no install links. Lab and CSV content carry only fictional sample ids, values and lots; no email, account id, URL or pasted install link anywhere in the CSV or on screen; crop the Jira top bar; no address bar.
- **Covers.** S20 (B7, 1:21.0, f2430, 3.0 s, 90 frames); S21 (B7, 1:24.0, f2520, 4.0 s, 120 frames); S22 (B7, 1:28.0, f2640, 3.5 s, 105 frames); S23 (B7, 1:31.5, f2745, 2.5 s, 75 frames).
- **Recovery.** Preview, `Load corrected export` and `Return to failed calibration` can be repeated while the original readings are still saved. If the import result is unclear, click `Check saved measurements` and inspect the two values; once both imported readings are in the current lab, continue from `Return to failed calibration`. If the import click missed after the write landed, move to spare site C and restart at R0.

#### State C3: Corrected evidence saved; approval stale; draft unsent; GP-26Q4 not released

#### R9. After the correction: counts and what changed

- **Prerequisite state.** After R8; corrected evidence saved, GP-26Q4 approval now stale, draft still unsent. On the failed calibration's `Look-back` panel. Read-only.
- **Click path.**
  1. On `Look-back: REF-100G`, hold on the counts `49 still conforms`, `8 now fails`, `8 indeterminate` in the same framing as S09 (S24).
  2. Hold on the consequence sentence under the heading `16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results.` (S25).
  3. Scroll to `What the correction changed` and hold on the `Decision summary` headline only: `16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.` (S26).
  4. One scroll to `Totals are equal before and after.` and `Affected lots`, showing `GP-26Q2` 1 to 0 and `GP-26Q4` 7 to 8 under `Needing review before` and `Needing review after` (S27).
  5. Scroll to `Approvals made stale` and hold on the GP-26Q4 stale-approval line (S28). Approver display name must be neutral (P3) or blurred in edit.
- **On screen.** Counts 49, 8, 8; consequence sentence; `What the correction changed`; `Decision summary` and its headline; `Totals are equal before and after.`; `Affected lots` with GP-26Q2 1 to 0 and GP-26Q4 7 to 8; `Approvals made stale` with the GP-26Q4 line. Editorial caption in edit: `Totals unchanged. Decision changed.`
- **Sanitize.** No account ids, no site names, no install links. Blur the approver display name in `Approvals made stale` unless the recording account is the neutral demo account (P3); crop the Jira top bar; no address bar or URL; keep `Stored evidence` out of frame.
- **Covers.** S24 (B8, 1:34.0, f2820, 3.0 s, 90 frames); S25 (B8, 1:37.0, f2910, 5.0 s, 150 frames); S26 (B8, 1:42.0, f3060, 8.5 s, 255 frames); S27 (B8, 1:50.5, f3315, 3.5 s, 105 frames); S28 (B8, 1:54.0, f3420, 3.0 s, 90 frames).
- **Recovery.** Read-only; repeat in place while the corrected state holds. Stop scrolling 1 s before each read. S26 is the thumbnail frame.

#### R10. Rovo state 2 (live only; same conversation)

- **Prerequisite state.** Corrected evidence saved after R8, approval stale, before R13 `Repair hold`. The R7 conversation is still open. Live only.
- **Click path.** In the same R7 conversation, send the same exact prompt `For this failed calibration, is a lot held and what does release need?` (failed calibration key appended if needed). Wait for the reply; expect unchanged totals and a stale GP-26Q4 approval. Keep the conversation open.
- **On screen.** Reply cropped to its key sentence. Lower third in edit: `Rovo agent: Containment look-back. State 2: corrected evidence`.
- **Sanitize.** No account ids, no site names, no install links. Same Rovo crop: no profile, avatar, account name or email; no site header, URL or address bar.
- **Covers.** S45 (B13, 3:09.0, f5670, 4.0 s, 120 frames).
- **Recovery.** The Rovo prompt can be repeated in place while the corrected state holds. If the conversation is lost, use F5 or restart on spare site C. Never merge conversations.

#### R11. Stale refusal: tight R11a and wide R11b

- **Prerequisite state.** Corrected evidence, approval stale, draft still unsent (after R10, before R12). GP-26Q4 held on older evidence. The refusal changes nothing, so repeat until clean. Both takes are before the withdrawal.
- **Click path (R11a, tight, for B1 cold open).**
  1. Open GP-26Q4's own `Containment` panel marked `Lot` (open `GP-26Q4` from `Lots and customers`). Hold on `The evidence changed since the hold or approval was recorded. Review the current evidence below and use Repair hold before renewed approval.` and `Release requirements are outstanding.`
  2. Open Jira's status menu and choose the configured release transition to `Done`; confirm if a dialog opens. The refusal appears: `Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person.` Hold on the refusal and the unchanged status.
  3. Frame tight: full-frame `Lot: GP-26Q4` for S01, then cursor to the status and transition control, press, refusal appears (S02); punch-in 1.33x on the first sentence `Release requirements are outstanding.` and the unchanged status (S03).
- **Click path (R11b, wide, one continuous take for B9).**
  1. Start on GP-26Q4's own `Containment` panel marked `Lot` showing the stale line and `Release requirements are outstanding.`
  2. With the lot status in frame, open Jira's status menu and choose the release transition to `Done`; confirm if prompted. Read the refusal; hold 3 s on `Release requirements are outstanding.` and the unchanged status.
  3. Keep recording: R12a to R12d follow immediately in this same continuous OBS file, in order: R12a withdrawal, R12b preserved draft, R12c renewed refusal and R12d Impact record. Do not stop OBS, reset or reorder.
- **On screen.** The stale line, `Release requirements are outstanding.` before the trace, Jira's Containment refusal, the unchanged status before and after, the transition dialog. R11a supplies S01 to S03 (and S05 is the S02 picture reversed 15 frames in edit, no separate take). R11b supplies S29.
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar (site name and avatar), keep any actor name or avatar in the transition dialog out of frame or blur it, no address bar or URL, no install link.
- **Covers.** R11a: S01 (B1, 0:00.0, f0, 1.0 s, 30 frames); S02 (B1, 0:01.0, f30, 4.5 s, 135 frames); S03 (B1, 0:05.5, f165, 2.0 s, 60 frames); S05 (B2, 0:13.0, f390, 0.5 s, 15 frames) is S02 reversed, picture only. R11b: S29 (B9, 1:57.0, f3510, 8.5 s, 255 frames).
- **Recovery.** Refusals change nothing; retake the transition in place. Any line showing `The release gate could not verify current evidence...`, a refusal ending in `Verification reference ...`, or `Jira did not confirm the check outcome...` is the F9 catch or setup-probe path, not proof: fix setup and retake; never cut it in. If no Jira refusal after the correction can be captured (L1 fails), apply F1 for the whole film: B1 cannot use this refusal footage and opens on `What the correction changed`; the opening's fourth sentence and caption cue 4 become `So why doesn't the approval count any more?`; F1 also applies F2 (see the R12 recovery note), cutting S32, cue 36 and the `Still refused after withdrawal` lower third; B12's separate-site refusals S41 and S42 stay only if both are captured live on site D in the two-person run (R18), otherwise apply F3 and claim no separate-site refusal; report the missing live proof.

#### R12. Withdraw the draft, preserved draft, renewed refusal and Impact record

- **Prerequisite state.** Corrected evidence, approval stale, draft unsent and not yet withdrawn; R11b finished with OBS still recording. R12a withdrawal is the one-shot write. R12b views, R12c refusal and R12d Impact record change nothing. All of R11b and R12a to R12d stay in the same continuous OBS file in this order with no reset, reordering or re-enactment.
- **Click path.**
  1. **R12a:** Return to the failed calibration's `Look-back` panel and in the GP-26Q2 notice area click `Withdraw draft <KEY>` (shows the draft's key). Wait for `Customer notice withdrawn. The Jira draft and its edits are preserved.` Hold (S30).
  2. **R12b:** Click `Open withdrawn draft <KEY>` on GP-26Q2 to open the Jira draft work item `Draft customer notice: GP-26Q2`. Show the label field `asfound-notice-withdrawn`, the preserved original text and the human note added in R4 (S31).
  3. **R12c:** Return to the Jira lot `Lot: GP-26Q4` with its status and transition control visible. Open the status menu, choose the release transition to `Done`, confirm if prompted. The refusal appears and the status stays unchanged. Hold (S32).
  4. **R12d:** Back on the failed calibration, click `Impact record` in the Investigation toolbar, then click `Show the record`. Scroll one section at a time (keyboard Page Down, single notches) to `Withdrawn customer drafts`; hold on `Original Lab revision` and `Superseding Lab revision`. Stop there; keep `Stored evidence` out of frame (S33).
- **On screen.** S30: `Withdraw draft <KEY>` and `Customer notice withdrawn. The Jira draft and its edits are preserved.` S31: Jira draft work item with `asfound-notice-withdrawn`, preserved text and human note. S32: Jira `Lot: GP-26Q4`, status and transition control, refusal, unchanged status; lower third in edit `Still refused after withdrawal`. S33: `Withdrawn customer drafts`, `Original Lab revision`, `Superseding Lab revision`.
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar, keep the Impact record's `Stored evidence` and `Confirmed by (Atlassian account ids)` out of frame, no address bar or URL, blur any personal name shown in the draft labels or history.
- **Covers.** S30 (B9, 2:05.5, f3765, 4.0 s, 120 frames; R12a); S31 (B9, 2:09.5, f3885, 3.0 s, 90 frames; R12b); S32 (B9, 2:12.5, f3975, 3.0 s, 90 frames; R12c); S33 (B9, 2:15.5, f4065, 3.5 s, 105 frames; R12d).
- **Recovery.** If withdrawal is unclear, click `Refresh` on the GP-26Q2 row before clicking again, or follow `Resume withdrawal for <KEY>` if offered for that same draft. Reopen the withdrawn draft and Impact record for read-only retakes. To refilm the withdrawal click after it has landed, restart on spare site C from R0, draft GP-26Q2 and import the correction before withdrawing. If no clean R12c refusal exists, use F2: cut S32 (3.0 s) and give its 3 s to S33 (now 6.5 s); remove the second-refusal narration sentence `We try again. Still blocked.`, caption cue 36 and the `Still refused after withdrawal` lower third from the edit and `copy.json`. F1 also applies F2 together with its own changes (see the R11 recovery note). Do not fake or repeat the first refusal as the second; report the missing live proof.

#### State C4: Corrected evidence, draft withdrawn, approval and hold stale

#### R13. Repair the hold and approve the renewed hold (one-shot writes; second person)

- **Prerequisite state.** After R12: corrected evidence, draft withdrawn, approval stale, GP-26Q4 hold stale. You are the same real reviewer as R6, a different person from the fictional holder. Two one-shot writes in order: `Repair hold` places a new hold under the fictional sample technician on the corrected evidence, then `Approve release` records current approval. Lot stays unreleased.
- **Click path.**
  1. On the Jira lot `Lot: GP-26Q4`, open the `Containment` panel marked `Lot` and the source block `CAL-REF100G-NOV-FAILED`. Click `Repair hold` (accessible label `Repair hold for CAL-REF100G-NOV-FAILED on lot GP-26Q4`).
  2. Wait for the status `Hold recorded for this source. Release needs second-person approval.` Confirm `A different person needs to approve this source.` and `Held by the fictional sample technician.` Hold (S35).
  3. With the fictional technician still shown as holder, click `Approve release` (accessible label `Approve release for CAL-REF100G-NOV-FAILED on lot GP-26Q4`).
  4. Wait for `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` and `Current approval covers this source.` Hold (S36). The Jira status stays unreleased.
- **On screen.** S35: `Lot GP-26Q4`, source block `CAL-REF100G-NOV-FAILED`, `Repair hold`, `Hold recorded for this source. Release needs second-person approval.`, `A different person needs to approve this source.`, `Held by the fictional sample technician.` S36: `Approve release`, `Current approval covers this source.`
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar, no address bar or URL, no people picker or user profile, blur any personal name on screen.
- **Covers.** S35 (B11, 2:31.0, f4530, 4.5 s, 135 frames); S36 (B11, 2:35.5, f4665, 4.0 s, 120 frames).
- **Recovery.** On an unclear hold or approval, reread the source in GP-26Q4 using `Retry` on the alert or `Refresh` in the toolbar. If the refreshed sample is awaiting approval and the holder is still the fictional technician, continue to `Approve release`. If the refreshed lot shows a real holder, restore the standard sample on spare site C. If a click missed after the write landed, move to spare site C and restart at R0.

#### State C5: Renewed approval, corrected evidence, draft withdrawn, not released

#### R14. Rovo state 3 (live only; same conversation)

- **Prerequisite state.** After R13 renewed approval, before R15 release. The R7/R10 conversation is still open. Live only.
- **Click path.** In the same conversation, repeat the same exact prompt `For this failed calibration, is a lot held and what does release need?` (key appended if needed). Wait for the reply; expect current approval on the corrected evidence. Hold on its key sentence.
- **On screen.** Reply cropped to its key sentence. Lower third in edit: `Rovo agent: Containment look-back. State 3: renewed approval`.
- **Sanitize.** No account ids, no site names, no install links. Same Rovo crop: no profile, avatar, account name or email; no site header, URL or address bar.
- **Covers.** S46 (B13, 3:13.0, f5790, 3.5 s, 105 frames).
- **Recovery.** The Rovo prompt can be repeated in place before R15. If the live answer is unavailable, use F5; if the conversation is lost, restart on spare site C with a new conversation.

#### R15. Release transition (one-shot write)

- **Prerequisite state.** After R14: renewed approval on corrected evidence, draft withdrawn, GP-26Q4 held and unreleased. One-shot Jira transition; it moves the lot to the configured release status `Done`.
- **Click path.**
  1. On the Jira lot `Lot: GP-26Q4`, open Jira's status menu and choose the configured release transition to `Done`; confirm if prompted.
  2. The transition completes and the Jira status lozenge moves to `Done`.
  3. Hold on the `Done` lozenge and the lot's `Containment` panel marked `Lot` showing `Jira status Done.` (refresh the panel if needed).
- **On screen.** Jira status and transition control, the transition completing, the `Done` lozenge, `Jira status Done.`; resolving chord added in edit.
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar, keep any actor or avatar out of frame, no address bar or URL.
- **Covers.** S37 (B11, 2:39.5, f4785, 5.5 s, 165 frames).
- **Recovery.** If Jira already shows `Done`, capture the result (`Done` lozenge and `Jira status Done.`) again, or use spare site C from R0 for another full transition take. Never attempt to reverse a completed release on site B.

#### State C6: Released, Jira status Done; Teamwork Graph consent granted

#### R16. Onset preview and Teamwork Graph (live only; the Graph take)

- **Prerequisite state.** After R15 release, Jira status `Done`. Live only (P8): organization administrator consent and the actual `Teamwork Graph: two links away` candidate in `Linked onset candidates` confirmed on site A/build. If the live candidate is missing, use F6.
- **Click path.**
  1. On GP-26Q4's `Containment` panel marked `Lot`, click **Open source calibration <KEY>** to return to the failed calibration. Open its `Look-back` panel.
  2. Scroll to `Measurement timeline` and `Linked onset candidates`. Hold on the full Graph line: `Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so.`
  3. Identify the two 14 July markers in the candidate list: one labelled `Direct Jira link` and one labelled `Teamwork Graph: two links away` (the maintenance follow-up). Choose the `Teamwork Graph: two links away` marker.
  4. Hold on the preview line `Requiring review: 16 to 11.` for 2.0 s (S47).
  5. Click `Clear preview`. The `Requiring review: 16 to 11.` preview line disappears and the saved review count returns to 16; GP-26Q4 stays `Done` (S48).
- **On screen.** The Graph line with its caveat, both 14 July markers/labels, the chosen `Teamwork Graph: two links away` candidate, `Requiring review: 16 to 11.`, then cleared saved counts returning to 16. Lower third in edit across S47 and S48: `Teamwork Graph, read as the current user.`
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar, no address bar or URL, do not open the candidate ticket or any user profile; stay on the timeline and candidate list.
- **Covers.** S47 (B13, 3:16.5, f5895, 8.5 s, 255 frames); S48 (B13, 3:25.0, f6150, 3.0 s, 90 frames).
- **Recovery.** If the Graph candidate or consent is unavailable, use F6: keep S47 and S48 on the `Direct Jira link` marker, frame below the Graph status line and omit the Graph lower third; make no Graph claim. `Clear preview` allows repeating the preview in place; leave the onset unsaved.

### Group D: Separate two-person investigation on site D

#### R18. Separate two-person investigation (two real accounts)

- **Prerequisite state.** Separate fresh site D with the judged build (P11). Two distinct real authorized Jira accounts, Person A and Person B, each in its own Chrome profile with a neutral display name. This is separate evidence of the second-person rule, not independent evidence. Prepare the 03 ↔ 17 CSV by extracting only the header line and lines 29 and 43 from `docs/validation/original-export.csv` and swapping the two value cells; the whole file is three lines: `id,instrumentId,at,value,lot`; `GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100011,GP-26Q2`; `GP-BAL01-17,BAL-01,2026-10-01T09:00:00.000Z,100034,GP-26Q4`. Do not edit the full 71-row export: it has 71 data rows, and the parser maps every supplied row and the import button counts them all. Do not use `Load corrected export` here: that preset swaps GP-BAL01-03 and GP-BAL01-20 (03 ↔ 20 canonical). Paste the three lines into `CSV contents` (the text area) or save them as a file and select it in `CSV file` (the file input); confirm the preview heading reads `2 measurements ready to import` and the button reads `Import 2 measurements`. Never sign both accounts into one browser profile; one continuous recording per browser session: Person A's session captures R18a to R18f, Person B's session captures R18g.
- **Click path (Person A session; one continuous recording).**
  1. **R18a:** Person A opens the Jira lot `Lot: GP-26Q4`, expands the `Containment` panel marked `Lot`, source block `CAL-REF100G-NOV-FAILED`, and clicks `Approve release` on the fictional technician's original hold. Wait for `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` and `Current approval covers this source.` Hold (S39).
  2. **R18b:** On the failed calibration, click `Edit lab`, then the `CSV import` tab. Paste the three-line prepared 03 ↔ 17 CSV into `CSV contents` or select the saved file in `CSV file`. Click `Preview import`. Confirm the heading `2 measurements ready to import` and the `Import 2 measurements` button. Hold on the preview verdict line (totals 49 / 8 / 8 with 16 results need review; Fictional Customer B leaves review, Fictional Customer C stays in review; GP-26Q2 1 to 0 and GP-26Q4 7 to 8; confirm on first take). Click `Import 2 measurements`, then `Return to failed calibration` (S40).
  3. **R18c:** On the Jira lot `Lot: GP-26Q4` with transition control visible, Person A opens the status menu and chooses the release transition to `Done`; confirm if prompted. The stale-evidence refusal appears and the status stays unchanged. Hold (S41).
  4. **R18d:** Person A returns to the lot's `Containment` panel marked `Lot` and clicks `Repair hold` in the source block. Wait for `Hold recorded for this source. Release needs second-person approval.` and `A different person needs to approve this source.` The new hold belongs to Person A because this is not the designated solo exchange; hold (S42).
  5. **R18e:** Person A's `Approve release` is disabled with the reason `You placed this hold, so a different person must approve it.` Hold on the disabled button and reason (S42).
  6. **R18f:** Person A attempts the release transition again in Jira; the refusal appears and the status stays unchanged. Hold (S42).
- **Click path (Person B session; one continuous recording).**
  7. **R18g:** Person B signs in (off camera before recording starts), opens the lot's `Containment` panel marked `Lot` on GP-26Q4, and clicks `Approve release`. Wait for `Current approval covers this source.` and `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` Then complete the release transition in Jira to `Done`; hold on the `Done` status (S43).
- **On screen.** S39: Person A lot panel approval, `Current approval covers this source.` S40: Lab `CSV import`, prepared three-line CSV in `CSV contents` or selected in `CSV file`, heading `2 measurements ready to import`, `Import 2 measurements` button, preview verdict line, `Return to failed calibration`. S41: Jira refusal, unchanged status. S42: `Repair hold`, `Hold recorded for this source. Release needs second-person approval.`, disabled `Approve release` with `You placed this hold, so a different person must approve it.`, second refusal and unchanged status. S43: Person B approval `Current approval covers this source.`, release transition complete, `Done`. Lower third in edit across S39 to S43: `Separate investigation: two people, exchange 03 ↔ 17, two Jira accounts.`
- **Sanitize.** No account ids, no site names, no install links. Use neutral display names for Person A and Person B; never show their emails, account ids, profile menus or avatars (crop the Jira top bar); site D has a neutral project name and no site name or URL in frame; no address bar; no install link; CSV content contains only sample ids, values, dates and lots.
- **Covers.** S39 (B12, 2:47.5, f5025, 3.0 s, 90 frames; R18a); S40 (B12, 2:50.5, f5115, 3.5 s, 105 frames; R18b); S41 (B12, 2:54.0, f5220, 2.5 s, 75 frames; R18c); S42 (B12, 2:56.5, f5295, 5.0 s, 150 frames; R18d, R18e, R18f); S43 (B12, 3:01.5, f5445, 4.0 s, 120 frames; R18g). S38 is the chapter card, not a take.
- **Recovery.** No state editing or staging. If one-shot R18a, R18b or R18g fails after its write lands, do not reuse the same state: use F3 (cut S38 to S43) unless a fresh separate sample/site is already available; report the missing live proof. R18c and R18f must show the live refusals on this site D run: under F1, S41 and S42 stay only if both are captured live here; otherwise apply F3 and claim no separate-site refusal. Never use one account for both people, never stage or mock two people, and never reuse canonical footage.

### Group E: Optional post-release escalation

#### R19. Post-release escalation (optional insert O1 only)

- **Prerequisite state.** Separate fresh sample or site prepared per P12 (never site B, C or D): a lot already in a release status (`Done`) whose approval covers older evidence after a later saved correction. Live only; include only if the escalation changes are merged into the judged build and the capture is clean, with the shared wording present (`esc-lot` `1359486`, `esc-cal` `d6f4b43` with its shared-wording amendment).
- **Click path.**
  1. Open the released lot's Jira `Containment` panel marked `Lot`. Confirm the observed status (`Jira status Done.`).
  2. Hold on the shared wording in the lot panel and correction summary: `This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.` (O1a 8.0 s / 240 frames on wording and observed status; O1b 4.0 s / 120 frames on the lot panel status).
- **On screen.** Observed `Done` status, the shared escalation wording, the lot panel status. Lower third in edit: `Post-release escalation: separate released lot.`
- **Sanitize.** No account ids, no site names, no install links. Crop the Jira top bar, no address bar or URL, no personal name or avatar, keep the record's `Stored evidence` out of frame.
- **Covers.** O1 only (optional; after B11 before B12; O1a core-relative 2:45.0, f4950, with all inserts 2:52.0 to 3:00.0, f5160 to f5399, 8.0 s, 240 frames; O1b with all inserts 3:00.0 to 3:04.0, f5400 to f5519, 4.0 s, 120 frames; +12.0 s, 360 frames; shifts S38 onward). No core shot id.
- **Recovery.** If the wording is absent or the state is not clean, leave O1 out; the core cut stands without it. Never stage a released lot or reuse canonical footage.

## 3. Second-person takes, the guided 03 ↔ 17 pick, and Rovo and Graph

### Takes that need the second person

| Take | What the second person does | Holder and approver |
|---|---|---|
| R6 | Clicks `Approve release` on GP-26Q4's source block after `Lot GP-26Q4` opens on the original evidence | Hold is the fictional sample technician (a fixture, not a real account); the recording account is the real authorized approver, a different person from the holder |
| R13 | Clicks `Repair hold`, then `Approve release` on the renewed hold | `Repair hold` returns the hold to the fictional sample technician; the recording account then approves as the different person |
| R18a | Person A clicks `Approve release` on the fictional technician's original hold on site D | Person A is a real authorized account, different from the fictional holder |
| R18d, R18e, R18f | Person A clicks `Repair hold`; the hold now belongs to Person A; `Approve release` is disabled with `You placed this hold, so a different person must approve it.`; a second transition attempt is refused | No self-approval: Person A placed the real hold |
| R18g | Person B signs in on site D, clicks `Approve release`, then completes the release transition to `Done` | Person B is the second real authorized account, different from holder Person A |

R18 requires two distinct real authorized Jira accounts in separate Chrome profiles on site D (P11). This is separate evidence of the second-person rule, not independent evidence. If the two-person run is not captured on two real accounts, use F3; never stage it.

### Take that needs the guided pick 03 ↔ 17

R17 is the guided-pick take. The guided pick `03 ↔ 17` is clicked in **S18** (B6, 1:09.0, f2070, 6.0 s, 180 frames): click `03 ↔ 17` (feedback `Readings selected. Recalculate exchange to see the result.`), then `Recalculate exchange`, and hold on the result and the census line. S17 uses `03 ↔ 18 (control)` and S19 uses `03 ↔ 20 (canonical example)`, each followed by `Recalculate exchange`. All three are read-only, repeatable in place.

R18b also uses the alternate 03 ↔ 17 values, but not through the Configure guided pick: Person A imports the prepared three-line 03 ↔ 17 CSV in Lab `CSV import`, pasted into `CSV contents` or selected in `CSV file`, confirms the heading `2 measurements ready to import` and the button `Import 2 measurements`, clicks `Preview import`, then `Import 2 measurements`. Never use `Load corrected export` for R18b; its preset is 03 ↔ 20.

### The Rovo and Teamwork Graph takes

- **Rovo (live only, P7):** R7 (state 1, S44), R10 (state 2, S45) and R14 (state 3, S46). Start one new conversation with `Containment look-back` at R7, after R6 approval and before R8. Send the same exact prompt each time: `For this failed calibration, is a lot held and what does release need?` (append the failed calibration key if Rovo needs it). Keep that conversation open through R10 (after R8 correction, before R13) and R14 (after R13 renewal, before R15). Do not merge separate conversations. Show what each reply actually says. If native Rovo is not available on the judged build, use F5: R3 `Test yourself` extended to 11.0 s replaces S44 to S46.
- **Teamwork Graph (live only, P8):** R16 (S47 and S48), after R15 release. Click **Open source calibration <KEY>** on GP-26Q4's `Containment` panel marked `Lot`, open `Look-back`, and read `Measurement timeline` > `Linked onset candidates`. Hold on `Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so.` Choose the 14 July marker labelled `Teamwork Graph: two links away` (not `Direct Jira link`), hold `Requiring review: 16 to 11.`, then click `Clear preview` to restore saved counts. If live Graph or the two-link candidate is unavailable, use F6: keep S47 and S48 on the `Direct Jira link` marker, frame below the Graph status line, and omit the Graph lower third; make no Graph claim and mark the Best Teamwork Graph integration inclusion gate 10 unmet.

## 4. Reset plan between takes

The sample is one-way from R4 onward: draft (R4), approval (R6), correction (R8), withdrawal (R12a), repair and renewed approval (R13), release (R15). Each happens once per sample on site B. R18 is one-way from R18a on site D.

**Never use `Reset sample lab` for recovery during filming on site B.** It retains customer-notice drafts in Jira, so old drafts appear beside new ones, and the rebuilt sample uses new work-item keys.

| Situation | Reset or recovery action |
|---|---|
| Site A rehearsal, or a clean rehearsal restart | On the disposable rehearsal site A only: open the `Lab settings` page, expand `Reset sample lab`, type `RESET` into `Type RESET to confirm`, click `Reset sample lab`, wait for `Sample lab reset. Settings retained.` Customer drafts remain in Jira with their labels and edits. Click `Run guided setup`, run `Self-test`, then start at R0 with the new failed calibration and lot keys in the take log. |
| A clean recording retake with no earlier draft in the space | Use fresh spare site C, prepared to R0. Never reset site B. |
| R0, R17, R1 | R0 is once per fresh site; R1 and R17 are independent of sample state and repeatable in place (`R17` is read-only in memory; `R1` is physical). |
| R2, R3, R3b, R9, R10, R11, R14, R16 (read-only or repeatable in place) | Repeat in place while the state holds: R2 and R9 are read-only; R3 uses `Reset challenge`; R3b (fallback F4 reserve) repeats its presets read-only and cannot be captured after R8; R11 refusals change nothing; R10 and R14 repeat the Rovo prompt before the state changes; R16 uses `Clear preview` and repeats the preview before saving nothing. |
| R4, R6, R8, R12a, R13, R15 (one-shot writes on site B; R12b to R12d stay inside the same continuous R11b to R12d file) | If a take fails after its write has landed, stop site B and move to spare site C, restart at R0 with a new Rovo conversation, and log the new keys. Never create a second draft, approval, correction, withdrawal, repair or release on the same sample. |
| Rovo conversation (R7, R10, R14) | If state 1 is lost after the correction, move to spare site C, restart at R0 and start a new conversation. Never merge conversations. |
| Unclear write feedback | `Refresh` or `Retry` and reread the state: approval or hold uses `Retry` on the alert or `Refresh` in the toolbar; withdrawal uses `Refresh` on the GP-26Q2 row or `Resume withdrawal for <KEY>`; import uses `Check saved measurements`. Do not repeat the write until the current state is read. |
| R18 on site D | One continuous recording per browser session; no state editing. If R18a, R18b or R18g fails after its write lands and no fresh separate sample is available, use F3 and report the missing live proof. |
| R19 on its separate fresh sample or site | Prepare the released-lot state per P12 on its own sample or site; never reuse site B, C or D. If not clean, drop O1. |

## 5. Time budget, Tuesday 08:00 to 11:30 (210 minutes)

All times are the same clock as the filming plan. The build is locked before 08:00 and P1 to P24 were checked ahead of filming; the first block is the final sweep and 10 s test capture.

| Clock | Min | Block |
|---|---:|---|
| 08:00 to 08:12 | 12 | Pre-flight lock and capture check: P1 to P24 final sweep, P16 10 s test capture, confirm sites A, B, C and D, Rovo, Graph consent, two site D accounts, prepared 03 ↔ 17 CSV and R19 sample. |
| 08:12 to 08:20 | 8 | R0 Setup on fresh site B: `Run guided setup`, four steps `Done`, O3 capture; `Self-test` off camera. |
| 08:20 to 08:28 | 8 | R17 Judge-selected control on Configure: S16, S17, S18 (03 ↔ 17), S19; read-only, repeatable. |
| 08:28 to 08:35 | 7 | R1 Balance close-up: S06, three takes. |
| 08:35 to 08:43 | 8 | R2 Look-back baseline: S07 to S10. Start continuous OBS before R2. |
| 08:43 to 08:48 | 5 | R3 Test yourself: O4 and F5. |
| 08:48 to 08:55 | 7 | R4 Draft notice with human edit: S11, S12; one-shot, 3 s slate and playback check. |
| 08:55 to 08:59 | 4 | R5 Pre-approval refusal: O2 only. |
| 08:59 to 09:04 | 5 | R6 Approve original hold: S13 to S15; one-shot, playback check. |
| 09:04 to 09:08 | 4 | R7 Rovo state 1: S44; keep conversation open. |
| 09:08 to 09:15 | 7 | R8 Correction import: S20 to S23; one-shot at `Import 2 measurements`, playback check. |
| 09:15 to 09:24 | 9 | R9 After the correction: S24 to S28. |
| 09:24 to 09:28 | 4 | R10 Rovo state 2: S45. |
| 09:28 to 09:38 | 10 | R11 Stale refusal: R11a tight S01 to S03 and S05 source; R11b wide S29. |
| 09:38 to 09:48 | 10 | R12 Withdrawal, preserved draft, renewed refusal and Impact record: S30 to S33; one-shot withdrawal, playback check. |
| 09:48 to 09:54 | 6 | R13 Repair hold and approve: S35, S36; one-shot, playback check. |
| 09:54 to 09:57 | 3 | R14 Rovo state 3: S46. |
| 09:57 to 10:02 | 5 | R15 Release transition: S37; one-shot, playback check. |
| 10:02 to 10:10 | 8 | R16 Onset preview and Teamwork Graph: S47, S48. |
| 10:10 to 10:18 | 8 | Stop continuous OBS, verify markers and one-shot playback checks, back up the file, stage site D and sign in Person A off camera. |
| 10:18 to 10:48 | 30 | R18 Separate two-person investigation on site D: R18a to R18g, S39 to S43; Person A session then Person B session. |
| 10:48 to 11:03 | 15 | R19 Post-release escalation: O1 only; skip and bank the time if not clean. |
| 11:03 to 11:18 | 15 | Buffer for repeatable retakes (R1, R2, R3, R9, R11, R16, R17) and live-proof item logging (L1 to L15). |
| 11:18 to 11:30 | 12 | Final playback checks for every one-shot take, complete `NOTES.md` take log and keys, back up all files, strike set. |

F4 reserve contingency (slot R3b): if P9 fails and R17 is not recorded, capture the three Lab presets on the original evidence in the continuous file after R3 and before R4 (at the latest before R8). Allow about 3 minutes, taken from the 11:03 to 11:18 buffer (or drop R19 if needed); the normal clock plan above is unchanged. The presets cannot be captured after R8.

Spare-site checkpoint: if a one-shot write at or before R8 fails after it lands, switch to spare site C and restart at R0 with a new Rovo conversation. A full repeat of R0, R2 to R16 and R18 takes about 135 minutes from that point; it fits only if started by about 09:10, drops R19 and uses the buffer. After 09:10, do not attempt a full restart: keep the current state, retake only read-only or repeatable takes in place, use the demo-script fallbacks for anything that could not be captured, and report the missing live proof. R19 and R5 are optional; R2, R3, R9, R11 and R16 buffer retakes come before any new optional footage.

## 6. Core cut map (52 shots, 14 beats, 230.0 s, 6,900 frames)

All timecodes, frame starts and frame counts match [shot-list.md](shot-list.md). Frames are global and inclusive at the start.

| Beat | In to out (s, frames) | Shots |
|---|---|---|
| B1 Cold open: the refusal | 0:00.0 to 0:13.0 (13.0 s, 390; f0 to f389) | S01 0:00.0 f0, 1.0 s, 30, R11a; S02 0:01.0 f30, 4.5 s, 135, R11a; S03 0:05.5 f165, 2.0 s, 60, R11a; S04 0:07.5 f225, 5.5 s, 165, Card |
| B2 Rewind: the failed weight | 0:13.0 to 0:23.0 (10.0 s, 300; f390 to f689) | S05 0:13.0 f390, 0.5 s, 15, S02 reversed; S06 0:13.5 f405, 9.5 s, 285, R1 |
| B3 The look-back and the totals | 0:23.0 to 0:38.0 (15.0 s, 450; f690 to f1139) | S07 0:23.0 f690, 3.5 s, 105, R2; S08 0:26.5 f795, 4.5 s, 135, R2; S09 0:31.0 f930, 7.0 s, 210, R2 |
| B4 Customers affected and B's edited draft | 0:38.0 to 0:50.5 (12.5 s, 375; f1140 to f1514) | S10 0:38.0 f1140, 4.0 s, 120, R2; S11 0:42.0 f1260, 4.0 s, 120, R4; S12 0:46.0 f1380, 4.5 s, 135, R4 |
| B5 The original approval | 0:50.5 to 1:01.0 (10.5 s, 315; f1515 to f1829) | S13 0:50.5 f1515, 4.0 s, 120, R6; S14 0:54.5 f1635, 3.0 s, 90, R6; S15 0:57.5 f1725, 3.5 s, 105, R6 |
| B6 Judge-selected control: choose two readings | 1:01.0 to 1:21.0 (20.0 s, 600; f1830 to f2429) | S16 1:01.0 f1830, 3.5 s, 105, R17; S17 1:04.5 f1935, 4.5 s, 135, R17; S18 1:09.0 f2070, 6.0 s, 180, R17; S19 1:15.0 f2250, 6.0 s, 180, R17 |
| B7 The corrected export | 1:21.0 to 1:34.0 (13.0 s, 390; f2430 to f2819) | S20 1:21.0 f2430, 3.0 s, 90, R8; S21 1:24.0 f2520, 4.0 s, 120, R8; S22 1:28.0 f2640, 3.5 s, 105, R8; S23 1:31.5 f2745, 2.5 s, 75, R8 |
| B8 Same totals, decision changed | 1:34.0 to 1:57.0 (23.0 s, 690; f2820 to f3509) | S24 1:34.0 f2820, 3.0 s, 90, R9; S25 1:37.0 f2910, 5.0 s, 150, R9; S26 1:42.0 f3060, 8.5 s, 255, R9; S27 1:50.5 f3315, 3.5 s, 105, R9; S28 1:54.0 f3420, 3.0 s, 90, R9 |
| B9 Stale refusal, withdrawal, renewed refusal | 1:57.0 to 2:19.0 (22.0 s, 660; f3510 to f4169) | S29 1:57.0 f3510, 8.5 s, 255, R11b; S30 2:05.5 f3765, 4.0 s, 120, R12a; S31 2:09.5 f3885, 3.0 s, 90, R12b; S32 2:12.5 f3975, 3.0 s, 90, R12c; S33 2:15.5 f4065, 3.5 s, 105, R12d |
| B10 Why the release is blocked: Forge SQL and the workflow validator | 2:19.0 to 2:31.0 (12.0 s, 360; f4170 to f4529) | S34 2:19.0 f4170, 12.0 s, 360, Card |
| B11 Repair, approve, release | 2:31.0 to 2:45.0 (14.0 s, 420; f4530 to f4949) | S35 2:31.0 f4530, 4.5 s, 135, R13; S36 2:35.5 f4665, 4.0 s, 120, R13; S37 2:39.5 f4785, 5.5 s, 165, R15 |
| B12 Separate investigation: two people | 2:45.0 to 3:05.5 (20.5 s, 615; f4950 to f5564) | S38 2:45.0 f4950, 2.5 s, 75, Card; S39 2:47.5 f5025, 3.0 s, 90, R18a; S40 2:50.5 f5115, 3.5 s, 105, R18b; S41 2:54.0 f5220, 2.5 s, 75, R18c; S42 2:56.5 f5295, 5.0 s, 150, R18d, R18e, R18f; S43 3:01.5 f5445, 4.0 s, 120, R18g |
| B13 Verified native evidence: Rovo and Teamwork Graph | 3:05.5 to 3:28.0 (22.5 s, 675; f5565 to f6239) | S44 3:05.5 f5565, 3.5 s, 105, R7; S45 3:09.0 f5670, 4.0 s, 120, R10; S46 3:13.0 f5790, 3.5 s, 105, R14; S47 3:16.5 f5895, 8.5 s, 255, R16; S48 3:25.0 f6150, 3.0 s, 90, R16 |
| B14 Close: 151, 52 and 16 | 3:28.0 to 3:50.0 (22.0 s, 660; f6240 to f6899) | S49 3:28.0 f6240, 11.0 s, 330, Card; S50 3:39.0 f6570, 6.5 s, 195, Card; S51 3:45.5 f6765, 2.5 s, 75, Card; S52 3:48.0 f6840, 2.0 s, 60, Card |

Total: 52 shots, 14 beats, 230.0 s, 6,900 frames. Optional inserts: O1 after B11 before B12 (+12.0 s, 360 frames; R19; shifts S38 onward); O2 inside B5 before S14 (+4.0 s, 120 frames; R5; shifts S14 onward); O3 at the start of B3 before S07 (+3.0 s, 90 frames; R0; shifts S07 onward); O4 after B13 before B14 (+6.0 s, 180 frames; R3; shifts S49 onward). Core-relative insertion timecodes: O1a at 2:45.0 (f4950), O2 at 0:54.5 (f1635), O3 at 0:23.0 (f690), O4 at 3:28.0 (f6240). With all four inserts in film order, O3 starts at 0:23.0 (f690), O2 at 0:57.5 (f1725), O1a at 2:52.0 (f5160) to 3:00.0 (f5399), O1b at 3:00.0 (f5400) to 3:04.0 (f5519), and O4 at 3:47.0 (f6810) to 3:53.0 (f6989); S07 starts at 0:26.0 (f780), S14 at 1:01.5 (f1845), S38 at 3:04.0 (f5520), S49 at 3:53.0 (f6990) and S52 ends on f7649 (4:14.967), the last frame index of 7,650 frames. Core 6,900 + 360 + 120 + 90 + 180 = 7,650 frames = 255.0 s = 4:15, the hard cap.

### Edit-only cards and derived footage (no take)

- **S04 (B1, 0:07.5, f225, 5.5 s, 165 frames):** question card, `The totals didn't change: 49, 8, 8.` and `So why would Jira block the release?`
- **S05 (B2, 0:13.0, f390, 0.5 s, 15 frames):** S02 picture reversed 15 frames, no separate take.
- **S08 and other holds:** edit holds and punch-ins per the shot list; no extra recording.
- **S34 (B10, 2:19.0, f4170, 12.0 s, 360 frames):** explanatory card, `Containment is a Forge app for Jira.`, `Forge SQL stores the lab evidence, holds and approvals.`, `A Jira workflow validator checks the approval against the current evidence at the release transition.`
- **S38 (B12, 2:45.0, f4950, 2.5 s, 75 frames):** chapter card, `Separate investigation: two people.`
- **S49 (B14, 3:28.0, f6240, 11.0 s, 330 frames):** census card, `151 / 52 / 16`, lines `151 exchanges keep 49, 8, 8.`, `52 change which readings are flagged.`, `16 of 151 exchanges change which shipped customers need review. The 16 are included in the 52.`
- **S50 (B14, 3:39.0, f6570, 6.5 s, 195 frames):** evidence-at-lock card; copy and narration lock at Tue 13:30 from the evidence table in `demo-script.md`; an independent claim requires documented independent participation (not builders or contributors), B12 is separate evidence of the second-person rule, not independent evidence, and the practitioner kit check was run inside the build pipeline on a kit the builders wrote so it is not independent evidence. Default body: `No independent review has finished yet. The reference calculator was written by the builders.`
- **S51 (B14, 3:45.5, f6765, 2.5 s, 75 frames):** fold card, `Same totals.` / `Different customer.`; `Caught in Jira.` is narration and caption only and never appears on the card.
- **S52 (B14, 3:48.0, f6840, 2.0 s, 60 frames):** wordmark, `Containment` alone.
- **Evidence lock and public playback (after filming):** S50 card copy and narration lock at Tue 13:30, before the edit is finished and before upload. Only after that lock: finish the edit, upload the cut public, and verify signed-out public playback, English captions and phone playback before submission (P24). Never upload or run the public playback check before the lock.

Fallbacks F1 to F9, the live-proof list L1 to L15 and all card typography stay as written in `demo-script.md` and `shot-list.md`. Rehearsal screenshots from the offline run are rehearsal-only and are never used as film footage.
