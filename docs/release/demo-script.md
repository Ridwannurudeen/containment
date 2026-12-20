# Containment demo script (draft for owner review)

Recording-ready script for the Codegeist 2026 video. Draft only: nothing here is approved for recording, upload or submission until the owner says so. The shot-by-shot breakdown, capture settings and pre-flight checklist are in [shot-list.md](shot-list.md). Use [recording-sequence.md](recording-sequence.md) during capture.

Labels were checked against the source at `1cf385d`, the merged product and offline rehearsal source for this plan. Citations are re-pinned once more to the exact commit deployed to the judged app (pre-flight P1) before recording, and the label check is re-run on that commit. Paths below are relative to the app repository root. `research/` refers to the sibling research folder in the `codegeist-2026` workspace. Lines marked **confirm on first take** are rendered values the code supports but no test pins to that exact screen; check them on the rehearsal run. Items marked **[LIVE]** must be captured on the judged build before they can be used. The markers are production notes and never appear on screen or in the voiceover.

## Rules this script obeys

| Rule | Source | How the script meets it |
|---|---|---|
| Video "less than five (5) minutes" | `research/08-rules-and-grand-prize-audit.md:38` (Codegeist rules) | Core cut is 4:30 (270 s). Optional inserts may add at most 15 s, so the longest cut is 4:45, the plan's own ceiling in the same row. |
| Video "shows the Project functioning" | same row | Every product claim is filmed live on the judged build. No mocked Jira screens, refusals, releases or Rovo replies. |
| Show "any relevant bonus prize specifics" | `research/08-rules-and-grand-prize-audit.md:38` (overview) | Best Agents: B11 shows the native Rovo agent answering live on the judged build (its inclusion gate 6). Best Teamwork Graph integration: B12 shows the Graph-only clue two links away (its inclusion gate 10). F3 removes Best Agents video proof. F5 removes Best Teamwork Graph integration video proof. Gates: `docs/release/bonus-writeups.md:69`, `:127`. |
| Public on YouTube, in English | same row; `docs/release/checklist.md:100` | Owner uploads and sets it public. Not part of this lane. |
| No third-party trademarks, copyrighted music or other material without permission | same row; audit risk 7 at `research/08-rules-and-grand-prize-audit.md:77` | Original or licensed music only. Cover maker plates on the balance and weight. Cite standards by number only. No customer logos. |
| Function as depicted in the video | `research/08-rules-and-grand-prize-audit.md:35` | Film only the build judges install (P1). The live-proof list at the end of this file must be complete before the cut is locked. |
| Fictional data labelled | `docs/numbers.md:3`; lane brief | The app already prints "Fictional Customer B" and the fictional technician note. A persistent "Fictional sample data" tag sits in the top-right corner of every product and card shot, and B2's lower third labels the reading as fictional. |
| No em or en dashes, plain human narration | owner rule | Checked mechanically before commit. |

## The question

> **The totals didn't change: 49, 8, 8. So why did Jira stop the shipment?**

The film opens on the answer before the question makes sense: Jira refusing to release lot GP-26Q4. Then it rewinds. The viewer watches Customer B's notice get drafted in Jira and the GP-26Q4 release get approved. A corrected export swaps two readings. The totals stay at 49, 8 and 8. The decision moves: Customer B leaves review, GP-26Q4 gains a flagged reading, and its approval no longer covers the evidence. The app says so in one sentence at 1:59. That is why Jira stopped it. Then the way back: withdraw, re-hold, approve, release.

## How this differs from DRAFT-story-v3-reviewed

The v3 film (`../codex-runs/w2/DRAFT-story-v3-reviewed.md`, Part 2, in the workspace's run notes) is the base. Every v3 decision and footage rule stands unless listed here.

| # | Change | v3 | This script | Why |
|---|---|---|---|---|
| D1 | Runtime | 3:00 | 4:30 core, 4:45 maximum | The lane brief asks for 4:30. The rules allow under 5:00, and the audit plan caps at 4:45. The extra 90 s goes to the refusal reveal, the decision summary and the proof beats, not padding. |
| D2 | Cold open | Balance weight reading 100.080 g | Jira refusing GP-26Q4's release, then the question card with the totals on it. The balance shot moves to 0:14 as the start of the rewind. | Lane brief. A refusal with no visible reason is a stronger hook than a reading, and the question names the whole product. The balance shot keeps its 10 s, now including the rewind transition. |
| D3 | Structure | Linear | Cold open, rewind, then linear | Same state, reordered. The cold open uses a tight take of the post-correction refusal (R12a); B8 uses a wide take of the same state (R12b). Never the pre-approval refusal. |
| D4 | Refusal beat narration | "Try to release the lot. Jira refuses" | "That's the answer..." | The refusal is now the payoff of the opening question. |
| D5 | New hero frame | none | The merged **Decision summary** in "What the correction changed" | It prints the film's thesis in the app's own words: "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence." (`forge/ui/src/DecisionDelta.tsx:102`, `:133`, `:221`). Use it as the thumbnail. |
| D6 | Proof beat | Rovo beat 2:02 and review-slot fallback 2:32 | Separate beats: three outcomes (3:12), Rovo (3:40) | Both now fit. The review slot (`[PENDING RESULT]` in v3) is not in the core cut; a signed result can replace the three-outcome beat under the same v3 rule. |
| D7 | 14 July onset | Devpost only | 14 s beat at 4:02 with the Teamwork Graph clue | Shows the onset reasoning and the Graph bonus's required proof. Graph consent is now a pre-flight requirement. |
| D8 | Closing line | "Same totals. Different customer. Containment." | Adds "Caught in Jira." | Matches the v3 Devpost tagline (`../codex-runs/w2/DRAFT-story-v3-reviewed.md:11`). |
| D9 | Count narration | "Seventy-one measurements. Sixty-five in scope." | "Sixty-five measurements fall in the look-back. Those are the totals..." | The Look-back panel shows "71 measurements, 65 in scope." (`forge/ui/src/Panel.tsx:1133` renders "{n} measurements, {n} in scope."), so the original narration "Seventy-one measurements. Sixty-five in scope." works on the panel again. The three verdict counts, which sum to 65, follow under "Saved policy, Step change:" (`:1135-1145`). The Configure preview (`forge/static/admin.ts:1201`) also shows 71; O3 as written does not film it. Owner decision 5: choose the narration. |
| D10 | Walkthrough rail | v3 film note: decide keep or dismiss | Dismiss in every take | The rail is merged (`forge/ui/src/Walkthrough.tsx:58`). Its header reads `Step N of 7: <step>. Next action: <action>`, or after a saved 14 July onset reads `Saved-onset exercise: The 14 July onset is saved. Next action: ...` (`forge/ui/src/Walkthrough.tsx:64`, `forge/ui/src/walkthrough-state.ts:266-268`). Under **Show all steps**, step 5 shows `Check in Jira` with a separate `Withdraw draft` status below it (`forge/ui/src/Walkthrough.tsx:8`, `:84-93`; `forge/ui/src/walkthrough-state.ts:271`). Choose **Dismiss walkthrough** (`forge/ui/src/Walkthrough.tsx:61`) before each take. Owner question 3. |
| D11 | Two-person wording | "A second person approves" | "We approve as the second person"; the fictional technician holds | The initial and renewed sample holds belong to the fictional technician. The same reviewer can approve both. |

v3's two open owner decisions are unchanged and still open: the swap-census line (only used in optional insert O5 here) and the two-second held-lot refusal (optional insert O2 here).

## Core cut: 4:30

Narration is written for at most 2.3 words a second (most beats run 1.4 to 2.0), leaving room for clicks and holds. Word counts are in brackets. Spoken numbers come from `docs/numbers.md` unless the source column says otherwise. Every sample number on screen comes from the app, not from an overlay, except the question card, the close card and the labelled hero graphic.

| Beat | In | Out | Seconds |
|---|---|---|---:|
| B1 Cold open | 0:00 | 0:14 | 14 |
| B2 Rewind | 0:14 | 0:24 | 10 |
| B3 Look-back | 0:24 | 0:36 | 12 |
| B4 Who is affected | 0:36 | 1:06 | 30 |
| B5 Approval | 1:06 | 1:24 | 18 |
| B6 Corrected export | 1:24 | 1:48 | 24 |
| B7 Same totals, decision changed | 1:48 | 2:18 | 30 |
| B8 The answer | 2:18 | 2:37 | 19 |
| B9 The way back | 2:37 | 3:12 | 35 |
| B10 Three outcomes | 3:12 | 3:40 | 28 |
| B11 Rovo agent | 3:40 | 4:02 | 22 |
| B12 Onset and Teamwork Graph | 4:02 | 4:16 | 14 |
| B13 Close | 4:16 | 4:30 | 14 |
| **Total** | | | **270** |

### B1. Cold open: the refusal (0:00 to 0:14, 14 s)

- **Screen.** Jira work item `Lot: GP-26Q4` (summary format at `forge/src/jira.ts:1065`). Status lozenge visible. Cursor opens the configured release transition (normally to **Done**). Jira shows the Containment validator refusal. Punch in on its first sentence, "Release requirements are outstanding.", and the unchanged status.
- **Refusal text.** "Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person." (`forge/src/containment.ts:74-75`, returned at `forge/src/index.ts:1526`). Jira's own dialog wraps it; record whatever Jira actually shows (confirm on first take).
- **0:08.** Cut to the question card: line 1 "The totals didn't change: 49, 8, 8." (numbers in Cascadia Mono), line 2 "So why did Jira stop the shipment?" The numbers give "totals" a referent; B4 names them in the app's words.
- **Narration.** "A second person approved this lot's release. Jira refused it anyway." [11] ... (card) "The totals didn't change. So why did Jira stop the shipment?" [11]
- **Must be on screen.** The refusal and the status before and after. Lower third from 0:01: "Fictional sample lot". Fictional tag in the corner.
- **Proof.** Uses take R12a (after the correction, approval stale). Never R5. B8 shows the same state in the wide take R12b. **[LIVE]** L1.

### B2. Rewind: the failed weight (0:14 to 0:24, 10 s)

- **Screen.** 0.5 s reverse scrub of B1 footage (picture only, 15 frames), then close-up: a 100 g weight set on a balance pan; display settles on **100.080 g**. Lower third: "Fictional sample reading: +80 mg as-found error." (v3 wording).
- **Narration.** "A hundred gram reference weight should read one hundred grams. It reads one hundred point oh eight oh. Eighty milligrams heavy." [21]
- **Rules (from v3).** Plain asset tags over maker plates. If the balance cannot display 100.080, use a clearly labelled overlay; never show a different real reading as the sample.
- **Sources.** 80 mg: `docs/numbers.md:23`. 100.080 g is 100 g plus 80 mg, derived; not a figure in `numbers.md`.

### B3. The look-back in Jira (0:24 to 0:36, 12 s)

- **Clicks.** Open the Jira work item `Failed calibration: CAL-REF100G-NOV-FAILED` (`forge/src/jira.ts:1065`; ID at `shared/sample-lab.ts:638`). Open the **Look-back** issue panel (`forge/manifest.yml:133`). If the rail shows, choose **Dismiss walkthrough** first (`forge/ui/src/Walkthrough.tsx:61`).
- **Screen.** Heading "Look-back: REF-100G" (`forge/ui/src/Panel.tsx:1115`) and the consequence sentence under it (`forge/ui/src/lookback.ts:87-107`). The plain-English opener (`forge/ui/src/Panel.tsx:1745`) stays in frame but is not a reading target. Hold the header static while it is read.
- **Narration.** "When a reference fails calibration, every measurement it touched is in question. Containment runs the look-back inside Jira, on the failed calibration itself." [23]

### B4. Who is affected, and B's draft (0:36 to 1:06, 30 s)

- **Clicks.** Punch in on "Saved policy, Step change:" and the three counts (`forge/ui/src/Panel.tsx:1133-1150`; "Step change" at `forge/ui/src/lookback.ts:4`). Scroll to **Traceability chain** (`forge/ui/src/Panel.tsx:170`); hold on REF-100G "65 measurements" (`:160`). Choose **Review containment** in the Investigation toolbar (an in-panel link, `forge/ui/src/App.tsx:1284`); it scrolls to **Lots and customers** (`forge/ui/src/Panel.tsx:1242`). On GP-26Q2 choose **Draft notice** (`forge/ui/src/Panel.tsx:1812`). Click **Open draft <KEY>** (`forge/ui/src/Panel.tsx:1842`) and cut to the Jira work item `Draft customer notice: GP-26Q2` (`forge/src/jira.ts:1379`). Leave it unsent.
- **Must be on screen.** "49 still conforms", "8 now fails", "8 indeterminate" (verdict labels at `forge/ui/src/Panel.tsx:94-96`). The consequence sentence naming Fictional Customer B and Fictional Customer C (names at `shared/sample-lab.ts:331-332`). The draft's title by lot. Lower third: "Fictional sample: Mass chain v3, Step change policy."
- **Do not show.** The draft's customer line as a caption (v3 footage rule). The Impact record's **Stored evidence** section (`forge/ui/src/Impact.tsx:609-638`), which prints the **Confirmed by (Atlassian account ids)** list (`:627`) inline under **Stored evidence** after the withdrawal revisions and assumptions; the panel itself shows only `Confirmed by N Jira users` (`forge/ui/src/Panel.tsx:948`).
- **Narration.** "Sixty-five measurements fall in the look-back. Those are the totals: forty-nine still conform, eight now fail, eight are indeterminate, too close to call. Sixteen need review, and two shipped customers are on the list, B and C. We draft B's notice in Jira and leave it unsent." [47]
- **Sources.** `docs/numbers.md:34-39`, `:44`.

### B5. The approval (1:06 to 1:24, 18 s)

- **Clicks.** In **Lots and customers**, select **GP-26Q4** to open the Jira lot, then expand its **Containment** panel marked **Lot** (`forge/manifest.yml:162-169`); only the failed calibration has a **Look-back** panel. The lot panel opens on "Lot GP-26Q4" (`forge/ui/src/Panel.tsx:1504`), "Jira status ..." (`:1513`) and "Held by the fictional sample technician." (`:1523`). Under the source calibration section, choose **Approve release** (`forge/ui/src/Panel.tsx:1626`, the lot panel's per-source button).
- **Must be on screen, after the click.** "Second-person approval is current for the held source calibration." (`forge/ui/src/Panel.tsx:1483`), "Current approval covers this source." (`:1567`) and "The current evidence satisfies the release requirements." (`:1530`; confirm on first take). The confirmation reads `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` The lot stays unreleased.
- **Alternative route (v3's wording).** Approve from the failed calibration's **Lots and customers** instead (lot-level **Approve release**, `forge/ui/src/Panel.tsx:1832`); that row then reads "Held · second-person approval recorded" (`:1771`) with "Approval applies to this evidence only." (`:87`) and the fictional technician note (`:1781`). Use the lot source route for the hero takes R6 and R14, as in the rehearsal.
- **Narration.** "The unshipped lot, GP-26Q4, is held by the sample's fictional technician. We review the evidence and approve the release as the second person. Remember that approval." [26]
- **Proof.** **[LIVE]** L2.

### B6. The corrected export (1:24 to 1:48, 24 s)

- **Clicks.** Back on the failed calibration, choose **Edit lab** (`forge/ui/src/App.tsx:1275`). Open the **CSV import** tab (`forge/ui/src/Lab.tsx:24`). Choose **Load corrected export** (`forge/ui/src/Lab.tsx:939`), then **Preview import** (`:948`). The heading reads "2 measurements ready to import" (template at `forge/ui/src/Lab.tsx:975`). After **Preview import**, the verdict line reads: "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8." (`forge/ui/src/Amendment.tsx:50-87`; pinned by `forge/ui/test/amend.test.tsx:62`). Frame **Changed measurements** (`forge/ui/src/Amendment.tsx:352`) under **Saved evidence vs Proposed evidence** (`:421`): GP-BAL01-03 shows 100,034 to 100,015 mg, GP-BAL01-20 shows 100,015 to 100,034 mg, IDs, times and lots unchanged. Choose **Import 2 measurements** (template `Import {preview.length} measurements` at `forge/ui/src/Lab.tsx:1007`). Choose **Return to failed calibration** (`forge/ui/src/App.tsx:1420`).
- **Narration.** "Then the lab sends a corrected export. Two readings were swapped between lots. Containment previews the change before anything is saved. Then we import the two rows." [27]
- **Sources.** Values at `docs/numbers.md:96-97`. On screen only; not spoken.

### B7. Same totals, decision changed (1:48 to 2:18, 30 s)

- **Screen, in order.** (1) The counts header: 49, 8, 8, unchanged. The step-4 preview stated this in words: "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8." (2) The consequence sentence: "16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results." (`forge/ui/src/lookback.ts:87-107`). (3) Scroll to **What the correction changed** (`forge/ui/src/Reversal.tsx:293`) and punch in on **Decision summary** (`forge/ui/src/DecisionDelta.tsx:221`): "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence." (`:102`, `:107`, `:115`, `:124`, `:133`). The renew line under it (`:155`) opens B8. (4) One scroll to "Totals are equal before and after." (`forge/ui/src/Reversal.tsx:106`) and **Affected lots** (`:164`), with GP-26Q2 1 to 0 and GP-26Q4 7 to 8 in the "Needing review before" and "Needing review after" columns (`:172-173`). (5) **Approvals made stale** (`:209`).
- **Caption (editorial, last 1.8 s).** "Totals unchanged. Decision changed."
- **Narration.** "Same totals: forty-nine, eight, eight. Sixteen still need review. Nothing moved. But the decision did. Customer B leaves review. C stays. The unshipped lot picks up one more flagged reading, seven to eight. And its approval no longer covers the corrected evidence." [42]
- **Must not show.** The approver's display name in the stale-approval line (`forge/ui/src/Reversal.tsx:216-217`) unless the account is a neutral demo account (pre-flight P3 in the shot list). Blur otherwise.
- **Thumbnail.** The Decision summary headline frame.
- **Sources.** `docs/numbers.md:35-44`.

### B8. The answer (2:18 to 2:37, 19 s)

- **Clicks.** From R10, punch in on the Decision summary's renew line: "On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release." (`forge/ui/src/DecisionDelta.tsx:155`). Then the wide take R12b: the take starts on the failed calibration's **Lots and customers** row for GP-26Q4 for provenance, but the edit uses it from GP-26Q4's own **Containment** panel marked **Lot** onward, one continuous shot: "The evidence changed since the hold or approval was recorded. Review the current evidence below and use Repair hold before renewed approval." (`forge/ui/src/Panel.tsx:1486`), "Release requirements are outstanding." (`:1529`), the Jira release transition, the refusal held 3 s, the unchanged status.
- **Narration.** "That's the answer. The approval covered the old evidence. A dashboard comparing counts would say nothing changed. Containment knows the evidence did, so Jira refuses the release, and the status stays put." [32]
- **Proof.** **[LIVE]** L1. Same state as B1, from the wide take R12b; B1 uses the tight take R12a.

### B9. Withdraw, re-hold, approve, release (2:37 to 3:12, 35 s)

- **Clicks.** In the failed calibration's Look-back, optionally choose **Open obsolete draft** followed by the key (`forge/ui/src/Panel.tsx:1407`) to show it first. The offline rehearsal goes straight to withdrawal. Choose **Withdraw draft** followed by the draft's key (button text `Withdraw draft {issueKey}` at `forge/ui/src/Panel.tsx:1421`). Wait for `Customer notice withdrawn. The Jira draft and its edits are preserved.` Click **Open withdrawn draft <KEY>** and cut to the Jira draft: text intact, label `asfound-notice-withdrawn` (`forge/src/containment.ts:64`, added at `forge/src/jira.ts:1316`). Choose **Impact record** (in-panel link, `forge/ui/src/App.tsx:1290`), open **Show the record** (`forge/ui/src/Impact.tsx:391`), one keyboard Page Down per section to **Withdrawn customer drafts** (`:583`), hold 3 s on "Original Lab revision" and "Superseding Lab revision" (`:590`, `:594`). Stop there and keep the record's **Stored evidence** section (`:609-638`) out of frame. Open GP-26Q4's **Containment** panel marked **Lot**; under its source choose **Repair hold** (`forge/ui/src/Panel.tsx:1612`). Wait for `Hold recorded for this source. Release needs second-person approval.` Confirm the renewed hold still reads "Held by the fictional sample technician." The same reviewer clicks **Approve release** (`:1626`); the refreshed source reads "Current approval covers this source." (`:1567`). In Jira, complete the release transition. The lot moves to the configured release status.
- **Narration.** "B's draft is now obsolete, so we withdraw it. The text stays in Jira, labelled withdrawn, and the impact record keeps both versions of the evidence. The fictional technician holds the lot again on the corrected data. We approve as the second person. This time, Jira lets it through." [49]
- **Proof.** **[LIVE]** L3, L4, L5.

### B10. Not a scripted path: three outcomes (3:12 to 3:40, 28 s)

- **Recorded before the import** (capture R8), on the original evidence with GP-26Q4's approval in place, as v3 requires. The narration and lower third say it is a rewind.
- **Clicks.** **Edit lab**, **CSV import**, section **Preview a reading exchange** (`forge/ui/src/Amendment.tsx:781`). Choose **Compare all three outcomes side by side** (`:795`). Three columns headed **Fail**, **Indeterminate**, **Conform** (`:518-520`). Pan left to right across "Totals after exchange" (`:604`) and the customer line in each column. Hold on "Read-only: nothing is saved." (`:656`).
- **Lower third.** "Rewind: original evidence. Read-only preview."
- **Narration.** "Rewind to the original evidence. This isn't one scripted path. Exchange B's reading with three different readings. One keeps it failing. One makes it indeterminate. One clears it. The totals never move: forty-nine, eight, eight, every time. Only one exchange takes Customer B off the list, and every one would send GP-26Q4's approval back for review." [56]
- **Sources.** Outcomes: `docs/validation/swap-experiment.md:42-46` (not in `numbers.md`; no new number is spoken). Approval row: `forge/src/amend.ts:264`, `:266`.
- **Proof.** **[LIVE]** L6.

### B11. The Rovo agent, three states (3:40 to 4:02, 22 s)

- **Recorded live in one conversation**, at three moments (v3 rule): state 1 after B5's approval (capture R7), state 2 after the import and before **Repair hold** (R11), state 3 after the new approval and before the release (R15). Do not merge separate conversations.
- **Clicks.** Rovo chat, agent **Containment look-back** (`forge/manifest.yml:24`). Prompt each time: "For this failed calibration, is a lot held and what does release need?" (conversation starter at `forge/manifest.yml:29`), with the failed calibration's Jira key appended if Rovo needs it.
- **Screen.** Lower thirds "Rovo agent: Containment look-back. State 1: original evidence", then "Rovo agent: Containment look-back. State 2: corrected evidence", then "Rovo agent: Containment look-back. State 3: renewed approval". Hold each reply long enough to read at 0.3 s per word plus 0.5 s, cropped to the key sentence. Show what the reply actually says.
- **Narration.** "Ask Containment's Rovo agent at each step. Before the correction: approval current. After it: same totals, but the approval no longer covers the evidence. After the new approval: current again. The agent explains. People decide, and Jira enforces." [38]
- **Proof.** **[LIVE]** L7, and `app.rovo` accepted at deploy (v3 owner check 2). If the replies say something different, rewrite the narration to match them or use fallback F3. This beat is the video proof for Best Agents' inclusion gate 6.

### B12. When did it start? Onset and Teamwork Graph (4:02 to 4:16, 14 s)

- **Requires** Teamwork Graph consent as the organization administrator (pre-flight P8). Without it, use F5.
- **Clicks.** From GP-26Q4's **Containment** panel marked **Lot**, click **Open source calibration <KEY>** to return to the failed calibration, then open its **Look-back** > **Measurement timeline** (`forge/ui/src/Panel.tsx:290`) > **Linked onset candidates** (`:308`). Hold on the full Graph line, caveat included: "Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so." (`:312-320`). Two 14 July markers show: one labelled **Direct Jira link** (`:116`) and one labelled **Teamwork Graph: two links away** (`:120`), the sample's maintenance follow-up `EV-0714-LABEL` (`shared/sample-lab.ts:292`). Choose the **Teamwork Graph: two links away** marker. The preview line reads "Requiring review: 16 to 11." (`forge/ui/src/Panel.tsx:1172`). Choose **Clear preview** (`forge/ui/src/WhatIf.tsx:560`).
- **Lower third.** "Teamwork Graph, read as the current user."
- **Narration.** "When did the fault start? Teamwork Graph finds a clue two links away that direct links miss. Preview that date, 14 July, and review drops from sixteen to eleven. Nothing is saved." [32]
- **Sources.** `docs/numbers.md:26`, `:39` (baseline preview) and `:109-110` (the corrected exchange no longer changes the review set from 14 July); `docs/release/judge-guide.md:97` (step 7). The offline run confirms "16 to 11" via the direct Jira link. Verify the Graph candidate and its result live.
- **Proof.** Shot after the B9 release. **[LIVE]** L10. This beat is the video proof for Best Teamwork Graph integration's inclusion gate 10.

### B13. Close (4:16 to 4:30, 14 s)

- **Screen.** One line across both columns: "49 still conform, 8 now fail, 8 indeterminate". Left column: "Before: Customers B and C in review. Approval current." Right column: "After: Customer C in review. Approval renewed." At 4:24 the columns fold into one line: **Same totals. Different customer.** Then "Containment". End on a still frame with music resolving. No link, no logo wall. The corner tag carries the fictional label.
- **Narration.** "Same totals. Different customer. Caught in Jira. Containment." [8]
- **Sources.** `docs/numbers.md:35-44`.

## Optional inserts

For another rehearsal on the same isolated sample space, follow the repeat-run row in the judge guide. For a retake after a one-shot action, use the spare site in the capture plan.

Additive inserts may add **15 s at most** in total (cap 4:45). O4 cannot be combined with all three of O1, O2 and O3. Replacement inserts swap footage inside a beat and add nothing.

| ID | Kind | Where | Seconds | Content | Status |
|---|---|---|---:|---|---|
| O1 | Additive | End of B3 | +3 | Text card: "FDA warning letter, 9 Nov 2020: failure to evaluate a failed calibration's effect on product quality (21 CFR 820.72(b), in force then)." Do not name the firm. No narration change. | Source: `../codex-runs/w2/DRAFT-story-v3-reviewed.md:17-21` (eCFR and the FDA letter; 820.72 was removed when the QMSR took effect on 2 Feb 2026). Not a `numbers.md` figure. |
| O2 | Additive | Inside B5, before **Approve release** | +3 | Pre-approval refusal on held GP-26Q4 (capture R5). Lower third: "Before approval". Narration adds: "Held, it can't be released." [5] | v3 open owner decision 2. **[LIVE]** L8. Never reuse in B1 or B8. |
| O3 | Additive | Start of B3 | +2 | Configure page, **Run guided setup** (`forge/static/index.html:175-183`) with the four steps Done (`:187-199`) and "Guided setup ready. Open the failed calibration to begin." (`forge/static/admin.ts:904`). No narration. | Merged. **[LIVE]** L9. |
| O4 | Additive | Between B9 and B10 | +8 | Under **Test yourself** (`forge/ui/src/Challenge.tsx:675`), click **Show the challenge** (`:677`). In card "2. Swap two readings" (`:787`), pick "No, the totals stay the same" (`:491`), then **Reveal answer** (`:829`), then **Reset challenge** (`:686`). Narration: "Judges can test themselves. Predict the swap, then reveal what the engine computes." [13] | Merged, not yet live-verified. Record before the import (capture R3). |
| O5 | Replacement | Last 8 s of B10 | 0 | The 151-exchange explorer: collapsed section **How often do totals hide the wrong decision?** with filter **Changes shipped customers**. Replacement narration for the final sentence: "Across all 151 exchanges like this, the totals hold. Sixteen change who must be told." [15] | Present at `1cf385d`: `forge/ui/src/Amendment.tsx:1010` (heading), `:918` (filter). Numbers 151 and 16 come from `docs/validation/swap-experiment.md:3`, `:26`, not `numbers.md`; v3 owner decision 1 still open. The static `docs/validation/swap-census.svg` remains available instead, labelled "Generated from the reference calculator", only if the owner approves the numbers. |
| O8 | Replacement | S20 in B7 | 0 | Crop to the VERDICT TOTALS card of the hero graphic for 4 s. Tag: "Reference calculator. Fictional sample." | Offline asset (`docs/release/checklist.md:10`). Owner question 4. |

O6 (Teamwork Graph clue) is now part of B12, and O7 (Decision summary) is now part of B7; both are present at `1cf385d`. The IDs are retired.

## Fallback cuts

Never show a "pending" or "not verified" card. A beat that cannot be captured live is cut, and its seconds go where this table says. Total runtime stays at or under 4:30 core.

| ID | If this fails live | Do this | Seconds go to |
|---|---|---|---|
| F1 | Jira refusal after the correction (L1) | **Plan B for the whole film.** B1 opens on **What the correction changed**: the Decision summary headline, then **Approvals made stale** listing GP-26Q4. Question card becomes "The totals didn't change: 49, 8, 8. So why doesn't the approval count any more?" B8 holds on the renew line (`forge/ui/src/DecisionDelta.tsx:155`) and "Renew the hold before release." (`forge/ui/src/Panel.tsx:89`); narration drops "so Jira refuses the release, and the status stays put" and ends "...Containment knows the evidence did, and asks for a new hold and approval." B9 drops "This time, Jira lets it through" unless L5 is captured. No Jira refusal is shown anywhere. | Same beat lengths; B8 holds longer on the renew line. |
| F2 | Release after renewed approval (L5) | End B9 on "Current approval covers this source." after the new approval. Last sentence becomes "We approve the corrected evidence as the second person." Retake first: a failure here is usually another workflow rule, not the gate. | B9 keeps 35 s with a longer hold on the Impact record. |
| F3 | Rovo agent (L7), or `app.rovo` rejected at deploy | Cut B11. Use O4 **Test yourself** extended to 22 s: click **Show the challenge** (`forge/ui/src/Challenge.tsx:677`), choose a prediction on each of the three cards before **Reveal answer**, then **Reset challenge**. Narration: "Judges can test themselves. Predict which lots need review for a 14 July onset, what the swap does to the totals, and who leaves the review list. Then reveal what the engine computes. Nothing is saved." [36] F3 also removes the video proof that Best Agents' inclusion gate 6 asks for ("The video shows the agent answering on the judged build.", bonus write-ups `:69`). Re-check that gate before selecting Best Agents. | B11's 22 s. |
| F4 | Three outcomes side by side (L6) | Use the three individual buttons **Preview 03 ↔ 18**, **Preview 03 ↔ 14**, **Preview 03 ↔ 20** (`forge/ui/src/Amendment.tsx:808`), 8 s each, same narration. If those fail too, show the hero graphic cropped below its headline and subtitle (y 140 down; the headline at y 102 contains an em dash) for 10 s, with the O8 corner tag, and give the rest to B7. The reading targets are the VERDICT TOTALS card and the SHIPPED CUSTOMERS REQUIRING REVIEW card (about 15 words, 5 s). B10 comes after B7, so this does not pre-empt the Decision summary. | B10's 28 s. |
| F5 | Teamwork Graph not live (consent or the live Graph candidate is unavailable) | Keep B12 on the marker labelled **Direct Jira link** (`forge/ui/src/Panel.tsx:116`). Frame S37a below the Graph status line and omit the Graph lower third from S37b and S38. Narration: "When did the fault start? Preview 14 July as the onset, and review drops from sixteen to eleven. Nothing is saved." [21] Make no Graph claim anywhere in the film. Best Teamwork Graph integration's inclusion gate 10 ("The video shows the Graph-only clue on the judged build.", bonus write-ups `:127`) is then unmet. | No change. |
| F6 | Withdraw draft (L3) | Move to the spare site and restart (see the shot list's capture plan). If it cannot be captured at all, B9 starts at **Repair hold**, narration drops the first two sentences, and B7 gains 8 s. | B7. |
| F7 | Physical balance can't show 100.080 | Labelled overlay on the real balance (v3 rule), or cut B2 to 4 s (rewind plus lower third) and give 6 s to B3. | B3. |
| F8 | Any take where Jira shows "The release gate could not verify current evidence..." (`forge/src/index.ts:1552`), a refusal ending in "Verification reference ...", or "Jira did not confirm the check outcome..." (`forge/src/containment.ts:285-290`) | That take is not proof of the stale-approval gate: the first is the catch path, the other two come from the Run guided setup probe. Retake after fixing setup. Never cut it in as a refusal. | Retake. |

## Live-proof requirements

Each claim shown must be filmed live on the judged build. Simulated enforcement is never presented as real. Log each item in the release checklist with the build, date and take number before the cut is locked.

| ID | Claim on screen | What the take must show | Checklist item |
|---|---|---|---|
| L1 | Jira refuses release because the approval covers older evidence | Take R12: after **Import 2 measurements**, the failed calibration's row for GP-26Q4 shows "Held · older evidence, a new hold is needed" and GP-26Q4's own **Containment** panel marked **Lot** shows "Release requirements are outstanding."; the actual configured release transition is attempted from Jira; Jira shows the Containment refusal; the status is the same before and after, in one continuous take. | `docs/release/checklist.md:88` (checklist row 19) [VERIFY LIVE] |
| L2 | GP-26Q4's hold is approved by a different person than the holder | The fictional technician's hold and the approval by the recording account; the lot panel reads "Current approval covers this source." (or, on the calibration route, "Held · second-person approval recorded"). | judge guide step 3, `docs/release/judge-guide.md:93` |
| L3 | The obsolete draft is withdrawn, text kept, labelled | **Withdraw draft**, then the Jira work item with the `asfound-notice-withdrawn` label and the original text. | judge guide step 5, `docs/release/judge-guide.md:95` |
| L4 | The impact record keeps both evidence versions | **Withdrawn customer drafts** with original and superseding Lab revisions. | judge guide step 5, `docs/release/judge-guide.md:95` |
| L5 | Jira releases after renewed approval | **Repair hold**, **Approve release**, then the actual Jira transition succeeding, in one sequence. | `docs/release/checklist.md:89` (item 20) |
| L6 | Three exchanges, same totals, one clears B | **Compare all three outcomes side by side** on the original evidence with the approval in place. | `../codex-runs/w2/DRAFT-story-v3-reviewed.md:141` (owner check 1) |
| L7 | The Rovo agent's three answers | One conversation, three moments, real replies. | `docs/release/checklist.md:17`, v3 owner checks 1 and 2; Best Agents gate 6 |
| L8 | Refusal before approval (O2 only) | Take R5, labelled "Before approval". | `docs/release/checklist.md:86` (item 17) |
| L9 | Setup in one button (O3 only) | Four steps Done on the judged build. Off camera, if **Self-test** shows `Workflow protection is unverified. Run guided setup (install) again to record the release status ids.`, click **Run guided setup** again and rerun **Self-test**. | `docs/release/judge-guide.md:54` |
| L10 | Graph-only clue (B12) | Marker labelled **Teamwork Graph: two links away** from a live Graph query, with the Graph line and its caveat. | `docs/release/checklist.md:38`; Best Teamwork Graph integration gate 10 |
| L11 | Sample counts and consequences | 49 / 8 / 8 / 16, B and C, then C, GP-26Q2 1 to 0, GP-26Q4 7 to 8, read from the app, matching `docs/numbers.md`. | items 13, 14 and 16, `docs/release/checklist.md:79-82` |

## Numbers spoken or shown

| Figure | Where | Source |
|---|---|---|
| 80 mg as-found error | B2 | `docs/numbers.md:23` |
| 100.080 g reading | B2 | Derived (100 g plus 80 mg). Not in `numbers.md`. Flagged. |
| 65 in scope | B4 | `docs/numbers.md:34` |
| 49 / 8 / 8, 16 need review | B1 card, B4, B7, B10, B13 | `docs/numbers.md:35-39` (baseline and corrected export) |
| Shipped customers B, C, then C | B4, B7, B13 | `docs/numbers.md:44` |
| GP-26Q2 1 to 0, GP-26Q4 7 to 8 | B7 (spoken "seven to eight") | `docs/numbers.md:41`, `:43` |
| 100,034 and 100,015 mg | B6 (screen only) | `docs/numbers.md:96-97` |
| 14 July onset, 16 to 11 | B12 | `docs/numbers.md:26`, `:39`, `:109-110` |
| Three outcomes Fail, Indeterminate, Conform | B10 (screen) | `docs/validation/swap-experiment.md:42-44`. Not in `numbers.md`. |
| 151 exchanges, 16 change customers | O5 only | `docs/validation/swap-experiment.md:3`, `:26`. Not in `numbers.md`. Flagged; owner decision 1. |
| 71 measurements, 65 in scope | B3/B4 panel header (`forge/ui/src/Panel.tsx:1133`); Configure preview only if filmed | `docs/numbers.md:33` |
| 9 Nov 2020, 21 CFR 820.72(b) | O1 only | v3 Devpost sources (FDA letter, eCFR). Not in `numbers.md`. |
