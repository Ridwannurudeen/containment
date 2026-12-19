# First three minutes audit (lane w3-first3, phase 1)

Audit only. No file under `forge/` was edited. Baseline: commit `4bb1162` in worktree `app-w3-first3` (branch `w3-first3`). Built with `npm run build` in `forge/`; jsdom scripts were throwaway files in a private scratch folder outside the repo and are not committed.

## Method and limits

- Rendered text, DOM order, control lists, focus and word offsets come from jsdom runs of the built output: `forge/static/build/admin.js` inside `forge/static/build/index.html` with `admin.css` inlined for the Configure page, and `forge/dist/forge/ui/src/App.js` (tsc emit of the React UI) with the built CSS for Lab and the panel. Resolver replies were fixtures; the preview report was computed with the built `previewInvestigation` logic (`shared/sample-lab`, `forge/src/amend`, `forge/src/core`).
- Panel fixtures use the real sample records and real `labView`, `correctionSide`, `changedMeasurements` outputs. The after-correction panel fixture carries one `CorrectionView` on `containment.corrections`, a stale `GP-26Q4` hold, `GP-26Q2` notice `LAB-99` with `obsoleteNotice.mayWithdraw`, and an empty `evidence` array. Real stored evidence adds words only after `What the correction changed`, so the offsets up to the correction record are unaffected.
- Word counts count rendered visible text tokens matching `[A-Za-z0-9][A-Za-z0-9'\-./:]*`. Hidden elements, closed `details` content, hidden tab panels and `option` text are excluded. Counts are rounded viewport-independent text measures, not reading-time estimates. The visible order is the DOM order.
- Tests read: `forge/test/admin-ui.test.ts`, `forge/ui/test/walkthrough.test.tsx`, `lab.test.tsx`, `reversal.test.tsx`, `decision-delta.test.tsx`, `case-import.test.tsx`. `docs/release/judge-guide.md` is treated as the intended judge path.
- Not testable in jsdom and left to the owner checklist in section 3.6: real zoom and reflow, real viewport widths, Jira theme tokens, native `details` and anchor behaviour, screen readers, print.

---

## 1. Click path from first open to "Preview the investigation" and "Try the correction"

### 1.1 Steps and click counts

| Step | Clicks from first open | Judge action | Result | Focus after action | Live announcement |
| --- | --- | --- | --- | --- | --- |
| 0 | 0 | Configure page opens (`index.html:1-364`) | 1017 visible words; 21 visible controls (6 disabled) | body | `#status` (`index.html:17-19`) is cleared after load (`admin.ts:609`) |
| 1 | 1 | Click **Preview the investigation** (`index.html:28-34`) | `#preview-report` appears directly under the button (`admin.ts:1346-1353`); 219 words added in the report, 1261 visible words on the page | stays on `#preview-investigation-button` (`admin.ts:1352`) | `#status`: "Preview ready: fictional sample data computed in memory, with no Jira or SQL writes. Run real setup to hold lots in Jira and enforce release." (`admin.ts:1350-1351`) |
| 2 | 2 | Click **Try the correction** (`admin.ts:1200-1213`) | Report is replaced in place by the before/after comparison, 287 words in the report, 1322 visible words on the page | moves to the new `#preview-correction-toggle` (`admin.ts:1343`) | `#status`: "Correction preview on: the fictional exchange is applied in memory only. Nothing is held or released in Jira." (`admin.ts:1210-1212`) |
| 2 (toggle back) | 2 | Click the pressed **Try the correction** again | Before view restored exactly; 219 report words | moves to the new toggle again | `#status`: "Correction preview off: showing the fictional sample look-back before the exchange. Nothing is held or released in Jira." (`admin.ts:1212`) |

So: **Preview the investigation is 1 click from first open; Try the correction is 2 clicks. Neither needs a space, saved settings, SQL or Jira writes.** The button label stays "Try the correction" in both pressed and unpressed states (`admin.ts:1205`); the pressed state is carried only by `aria-pressed` and the inverted colours (`admin.css:315-321`).

### 1.2 Configure page, first open: DOM order and visible words

`main#admin` children in DOM order (`index.html`): `h1`, hidden `div#problem`, `p#status`, `section#preview-investigation`, `form#settings-form`, `section#sample-lab`, `section#start-here`, unnamed `section` (Optional release gate), hidden `section#customer-conflicts`, `p.evidence`.

| Block | Source | Visible words | Heading / first line |
| --- | --- | --- | --- |
| Page title | `index.html:12` | 2 | `h1` Lab settings |
| Preview the investigation | `index.html:20-37` | 31 | `h2` Preview the investigation |
| Settings form | `index.html:38-180` plus inserted buttons | about 301 | no heading of its own |
| Sample lab | `index.html:181-220` | 20 | `h2` Sample lab |
| Start here | `index.html:221-319` | 553 | `h2` Start here, 8 numbered steps plus one paragraph |
| Optional release gate | `index.html:320-345` | 102 | `h2` Optional release gate |
| Footer line | `index.html:361-363` | 8 | Computed evidence; disposition by a qualified person. |

### 1.3 Every competing instruction or button visible at step 0 (first open)

Preview section (`index.html:20-37`):

- `index.html:22-26`: "See the engine's look-back for the fictional mass-v3 sample without Jira or SQL writes. This works before setup, even when the release workflow preflight stops."
- `index.html:33`: **Preview the investigation** (the one action on the winning path).

Settings form (`index.html:38-180`, dynamic controls from `admin.ts:99-112`, `132-138`):

- `index.html:41-45` Software space, "Choose a software space" (required, empty).
- `index.html:47-51` Work-item type, "Choose a space first" (disabled).
- `index.html:53-57` Work-item link type, preselected "Relates".
- `index.html:59-65` Saved policy, "Step change" preselected.
- `index.html:67-75` Release status, prefilled "Done".
- `index.html:77-93` Additional release statuses (optional), with 43-word help at `87-92`.
- `index.html:95-118` QA approver group (optional), with 112-word help at `104-117`.
- `index.html:120-136` Extra fit-for-use refusal statuses (optional), with 33-word help at `130-135`.
- `index.html:137-141`: "Saving any change to these settings changes the evidence revision. Every outstanding release approval becomes stale until a fresh hold is approved."
- `index.html:143-148` Summary comment, "Post as the app" preselected.
- `index.html:154` **Save settings**.
- `admin.ts:135` **Check release workflow** (inserted before Prepare).
- `index.html:155-161` **Prepare hero walkthrough**.
- `index.html:163-166` plus `admin.ts:138`: "Runs these steps in order with the fictional mass-v3 sample and stops at the first one that needs attention. You can check the workflow before saving. Preparing the walkthrough checks it before making changes."
- `index.html:167-178` four-step list: Save settings; Create mass-v3 sample & fictional hold; Install release gate; Verify Jira refusal on held GP-26Q4, each "Not started".

Sample lab (`index.html:181-220`):

- `index.html:183-185`: "Save settings, then create the fictional sample lab."
- `index.html:187-188` Sample picker (disabled, shows "Mass chain v3 (recommended)").
- `index.html:194` **Create sample lab** (disabled).
- `index.html:195` **Run sample look-back** (disabled).
- `index.html:196-198` **Open failed calibration** (hidden).
- `index.html:201-219` "Reset sample lab" disclosure with reset controls (disabled).

Start here (`index.html:221-319`): 553 words, 8 steps whose headings are:

1. `223-229` **Install.**
2. `230-235` **Create the sample lab.** "... Save settings, then choose Create sample lab. Choose Open investigation to see the populated Look-back in Lab."
3. `236-243` **Draft Customer B's notice.**
4. `244-254` **Approve the original hold.**
5. `255-261` **Load the corrected export.** "Use Edit lab, open CSV import, and choose Load corrected export, then Preview import."
6. `262-271` **Check release and withdraw the draft.** "Totals stay at 49 conforming, 8 failing and 8 indeterminate."
7. `272-282` **Re-hold, approve and release.**
8. `283-290` **Preview 14 July.**
9. `292-301` an extra paragraph on recording a new failure.
10. `302` **Self-test**; `303-309` hidden results list; `310-318` hidden "Optional integrations" disclosure.

Optional release gate (`index.html:320-345`, plus inserted controls at `admin.ts:99-112`):

- `index.html:322-328`: "Install the second-person check on every transition to the saved release statuses in this space's selected workflow. Existing workflow rules are preserved. Finish optional sample setup before using Verify on held sample lot to record Jira refusal and unchanged status. Workflow protection remains unverified until that check passes."
- `index.html:329-331` **Install release gate** (disabled).
- `admin.ts:106-107` help: "This check attempts release on the fictional held sample lot. Run it before approving that lot. Jira must refuse release and leave its status unchanged to verify workflow protection."
- `admin.ts:102-103` **Verify on held sample lot** (disabled).
- `admin.ts:108-111` "Run Self-test to check workflow protection and any recorded Jira refusal."
- `index.html:332-344` "Manual workflow setup" disclosure with two steps.

Visible controls at step 0 (21): Preview the investigation; 5 form selects, 2 form inputs and 2 textareas; Save settings; Check release workflow; Prepare hero walkthrough; Sample picker (disabled); Create sample lab (disabled); Run sample look-back (disabled); Reset sample lab summary; Self-test; Install release gate (disabled); Verify on held sample lot (disabled); Manual workflow setup summary. Six are disabled (Work-item type, Sample picker, Create sample lab, Run sample look-back, Install release gate, Verify on held sample lot). Note Self-test is enabled on first open because `selfTest.disabled = busy || dirty` (`admin.ts:215`) does not require loaded settings; a click before setup only produces a "needs attention" list.

### 1.4 Competing instructions visible at step 1 (after Preview the investigation)

The preview report is inserted between the preview button and `#settings-form` (`admin.ts:1342`). Its visible blocks in order (`admin.ts:1332-1341`):

1. `p#preview-notice` `role="note"` (`admin.ts:1189-1193`, text `1006-1007`): "Preview only: fictional sample data computed in memory. It is not held in Jira and does not enforce release."
2. `h3#preview-heading`: "Look-back: REF-100G".
3. `p#preview-failure`: "Failed 18 Nov 2026 · as-found 80 ± 0.1 mg · k = 2".
4. **Try the correction** button (`admin.ts:1200-1213`).
5. `p#preview-correction-help` (`admin.ts:1217-1220`, 29 words): "Fictional preview: runs the GP-BAL01-03 ↔ GP-BAL01-20 reading exchange on the in-memory sample and shows before and after side by side. It does not hold or release anything in Jira."
6. `p#preview-figures`: "71 measurements, 65 in scope, 16 requiring review. Step change policy (sample default): 49 still conforms, 8 now fails, 8 indeterminate."
7. `p#preview-consequence`: "16 results need review. Shipped to Fictional Customer B (lot GP-26Q2) and Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 7 results."
8. Table "Lots and customers" with 6 columns and 4 lot rows.
9. `p#preview-next-step` (`admin.ts:1301-1308`): "**Next step: run real setup.** Choose a software space, then choose Prepare hero walkthrough on this page; it saves settings itself. If the release workflow check refused, fix that first: choose Check release workflow for its workflow guidance. Real setup creates the sample in Jira, holds the flagged lot and installs the release gate so Jira refuses release until a second person approves."
10. `details#preview-evidence` summary "Evidence and assumptions" (closed; 18 assumption bullets and "Evidence hash: ..." inside).

Competing controls still visible below the report at this step: the same 21 controls from step 0, unchanged.

### 1.5 Competing instructions visible at step 2 (after Try the correction)

The report is replaced (`admin.ts:1332-1341`):

1. `p#preview-notice`: "Preview only: fictional sample data computed in memory. The correction is applied in memory only; nothing is saved, held or released in Jira."
2. `h3#preview-heading`: "Look-back: REF-100G".
3. `p#preview-failure`: same failure line.
4. **Try the correction** button, now `aria-pressed="true"`.
5. `p#preview-correction-help`: same help.
6. `div.table-scroll` containing `#preview-correction-table`: caption "Before and after the fictional exchange GP-BAL01-03 ↔ GP-BAL01-20", 3 columns ("Consequence", "Before the exchange", "After the exchange"), 15 body rows. Unchanged rows: Still conforms 49/49, Now fails 8/8, Indeterminate 8/8, In scope 65/65, Requiring review 16/16, GP-26Q1 rows 0/0, GP-26Q3 rows 5/5 and 8/8. Changed rows: Shipped customers needing review "Fictional Customer B, Fictional Customer C" to "Fictional Customer C"; GP-26Q2 now fails 1 to 0; GP-26Q2 requiring review (shipped) 1 to 0; GP-26Q4 now fails 2 to 3; GP-26Q4 requiring review (unshipped) 7 to 8; Evidence hash changed. Changed rows carry the text suffix "(changed)" plus bold and a surface background (`admin.css:325-336`).
7. `h4#preview-changes-heading`: "What changes".
8. `ul#preview-correction-summary` (`admin.ts:1166-1173`, text from `correctionLines` `1073-1115`):
   - "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review."
   - "Fictional Customer B leaves review. Fictional Customer C stays in review."
   - "GP-26Q2 loses a failure: now fails 1 → 0, requiring review 1 → 0."
   - "GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8."
9. `p#preview-next-step`: same "Next step: run real setup..." paragraph.
10. `details#preview-evidence`: closed.

Competing controls still visible below: the same 21 controls. The report does not add any other button besides the toggle.

### 1.6 Configure page after setup (for contrast)

With settings saved and the mass-v3 sample ready, `sampleState()` moves `section#sample-lab` above `form#settings-form` (`admin.ts:296`). DOM order becomes: `h1`, `section#preview-investigation`, `section#sample-lab`, `form#settings-form`, `section#start-here`, Optional release gate, footer. Visible words: 1019. Sample lab shows **Open investigation** (primary), "Finish optional sample setup" or "Create sample lab", **Run sample look-back**, **Open failed calibration DEMO-4** link, and the reset disclosure. The preview section remains first.

---

## 2. Where "totals unchanged, decision changed" first becomes visible, and word counts before it

### 2.1 First appearance: the Configure preview, two clicks, zero configuration

The phrase and the insight first appear in `#preview-report` after **Preview the investigation** then **Try the correction** (section 1.1). Nothing is configured, saved or written. Exact text:

- "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review." (`admin.ts:1081-1089`)
- "Fictional Customer B leaves review. Fictional Customer C stays in review." (`admin.ts:1090-1095`, `lookback.ts:53-80`)
- "GP-26Q2 loses a failure: now fails 1 → 0, requiring review 1 → 0." and "GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8." (`admin.ts:1096-1113`)

Position, measured in the jsdom render:

| Anchor in `#preview-report` | Words from start of report | Words from top of page |
| --- | --- | --- |
| Notice (`Preview only...`) | 0 | 51 |
| `Look-back: REF-100G` | 23 | 74 |
| Help paragraph (`Fictional preview: runs...`) | 38 | 89 |
| Comparison table caption | 67 | 118 |
| First table data row (`Still conforms`) | 82 | 133 |
| Changed row `Shipped customers needing review` | 101 | 152 |
| `What changes` heading | 168 | 219 |
| "Verdict totals are unchanged" | **170** | **221** |

The visible page at this moment is 1322 words, of which 287 are in the report. So the winning sentence is the 170th word of the report and the 221st word of the page, on click two, before any setup field is touched. The 51 words before the report are the page title (2), the status line "Correction preview on: ..." (18) and the preview section heading, help and button (31). Inside the report the words before it are: the notice, heading, failure line, help, table caption, 15 table rows and the `What changes` heading (170).

### 2.2 The same insight along the scripted walkthrough (after real setup)

| Screen | Source | Visible words | First correction-relevant text | Words before it / total | Percent into page |
| --- | --- | --- | --- | --- | --- |
| Lab after sample creation (before correction) | `Lab.tsx:93-137`, `139-1001` | 910 | Consequence "16 results need review..." (`Panel.tsx:1103`) | 271 / 910 | 30% |
| Lab, CSV import tab opened | `Lab.tsx:830-998` | 292 (whole Lab page on that tab) | CSV panel starts after about 209 words; "Import measurements" heading is word 48 of the 83-word CSV panel | n/a | n/a |
| Lab, after **Preview import** (before Import) | `Lab.tsx:958-997`, `Amendment.tsx:241-433` | 410 | Table heading "Consequences for CAL-REF100G-NOV-FAILED" at word 77 of the 198-word CSV panel; "Still conforms 49 49" row at 85; "Measurements needing review 16 16" at 96; "Shipped customers needing review B, C → C" at 101; sentence "This correction changes the consequences marked above." at **144** of 198 | 144 / 198 in panel | 73% of panel, 87% of page |
| Lab, after **Import 2 measurements**, Look-back tab | `App.tsx:453-510`, `Lab.tsx` | 916 | Consequence now reads "16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results." at word 283; **no correction record, no "totals unchanged" text anywhere** | 283 / 916 | 31% |
| Calibration panel before correction | `Panel.tsx:1688-1885` | 1100 | No correction record exists | h1 at 62, consequence at 64, Lots and customers at 721, Impact record at 947 | n/a |
| Calibration panel after hero correction | `Panel.tsx:1688-1885`, `Reversal.tsx:272-319`, `DecisionDelta.tsx:191-246` | 1414 | `h2` "What the correction changed" at word 957; `Decision summary` at 1006; headline at **1009**; "Totals are equal before and after." at 1095 | **1009 / 1414** to the headline; 957 to the section | 68% section, 71% headline, 77% Totals line |

Panel after correction, block offsets in visible order (words / 1414):

- Hero walkthrough header and action: 0 to about 75 (`Panel` has no h1 until 77 because the rail is above it).
- `h1` "Look-back: REF-100G": 77.
- Consequence "16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results.": 79.
- Opener and uncertainty notes: 96 onward.
- Explore onset: 229.
- Measurement timeline: 279.
- Arithmetic (engine arithmetic table and interval strip): about 335 onward.
- What-if button and guidance: 510.
- What each check would settle / Proposed checks: 510 to 585.
- Control chart: 586.
- Lots and customers table (Disposition cells, `Repair hold`, `Draft notice`, `Approve release`, `Withdraw draft LAB-99` etc.): 730.
- Evidence and assumptions disclosure: about 900.
- `h2` "What the correction changed": 957.
- `h3` "Correction 1 (latest)" and saved timestamp line: 957 to 1005.
- `h4` "Decision summary": 1006.
- Headline: "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.": 1009.
- Delta grid (Readings changed, Lots affected, Approvals no longer covering the evidence): 1009 to 1094.
- `h4` Totals and "Totals are equal before and after.": 1095.
- Saved readings, Affected lots, Customers in review, Approvals made stale, Notices, Evidence hashes: 1095 to 1258.
- Test yourself disclosure: 1259.
- Impact assessment record: 1261.

### 2.3 What this means

- On the fast path the insight lands at click 2 (221 words into the page) in the Configure preview.
- On the scripted setup path the first place the decision change is stated in words after the judge acts is the calibration panel's `Decision summary`, about 1009 words from the top of the page, below the full look-back and after the lots table. Before that, the only "unchanged totals" signal in the real flow is the numerical equality in the Lab CSV preview table (rows "Still conforms 49 49", "Now fails 8 8", "Indeterminate 8 8", "Measurements needing review 16 16" at words 85 to 100 of the CSV panel), and the sentence there is "This correction changes the consequences marked above.", which does not say the totals are unchanged.
- Lab's own Look-back tab after import never shows the correction record or the decision summary. Only the issue panel renders `CorrectionChanges`.
- After the hero preview ("Verdict totals are unchanged..."), the Configure page's own "Next step" paragraph (`admin.ts:1304-1308`) sends the judge into real setup without repeating the insight or explaining that the insight has no setup prerequisite beyond the two clicks.

---

## 3. Accessibility checks

### 3.1 Structure, names and labels (jsdom, rendered states)

| State | Heading sequence | Level jumps | Duplicate ids | Unnamed buttons/links/tabs | Unlabeled fields |
| --- | --- | --- | --- | --- | --- |
| Configure first open | `h1` Lab settings; `h2` Preview the investigation; `h2` Sample lab; `h2` Start here; `h2` Optional release gate | none | none | none | none |
| Configure after Preview | inserts `h3` Look-back: REF-100G after `h2` Preview | none | none | none | none |
| Configure after Try the correction | inserts `h3` Look-back: REF-100G and `h4` What changes | none | none | none | none |
| Lab before sample | `h1` Lab; `h2` Import case; `h2` No sample lab is set up | none | none | none | none |
| Lab after sample | `h2` Hero walkthrough; `h1` Lab; `h2` Import case; `h2` Look-back: REF-100G; `h2` Traceability chain; `h2` Measurement timeline; `h2` GP-DOSE01-01 (arithmetic); `h2` What each check would settle; `h2` Proposed checks; `h2` Control chart; `h2` Lots and customers | none | none | none | none |
| Panel before correction | `h2` Hero walkthrough; `h1` Look-back: REF-100G; `h2` Traceability chain; `h2` Measurement timeline; `h2` GP-DOSE01-01; `h2` What each check would settle; `h2` Proposed checks; `h2` Control chart; `h2` Lots and customers; `h2` Test yourself; `h2` Impact assessment record; `h3` Blanket review vs evidence-directed review | none | none | none | none |
| Panel after correction | same as before plus `h2` What the correction changed; `h3` Correction 1 (latest); `h4` Decision summary, Totals, Saved readings, Affected lots, Customers in review, Approvals made stale, Notices, Evidence hashes | none | none | none | none |

Notes:

- Admin page landmarks: one `main#admin`, sections labelled by `aria-labelledby`; no header/nav landmarks and no section heading for the settings form (the form follows `h1` directly). Every `section` has an accessible name.
- App landmarks: `header.journey`, `nav.actions` `aria-label="Investigation"` (`App.tsx:850`), `div.notebook-content` `role="region"` `aria-label="Look-back content"` or `"Lab content"` (`App.tsx:979-985`), `header.failure-heading` inside `main`, `footer`. The Walkthrough is a `section` named "Hero walkthrough" (`Walkthrough.tsx:182`). The Lab tab set is `role="tablist"` `aria-label="Lab views"` (`Lab.tsx:463`) with three `role="tab"` buttons and roving `tabIndex` (`Lab.tsx:464-478`), and the active `role="tabpanel"` is `aria-labelledby` its tab. Roving arrow/Home/End keys are implemented (`Lab.tsx:26-31`, `234-241`).
- Button names: timeline dots have full names such as "GP-BAL01-03, 25 Jun 2026, fails under Step change" (`Panel.tsx:425`); lot disposition buttons carry aria-labels such as "Hold lot GP-26Q2", "Draft notice for lot GP-26Q2", "Approve release for lot GP-26Q4" (`Panel.tsx:1753`, `1764`, `1776`) and "Open draft LAB-99", "Open obsolete draft LAB-99", "Withdraw draft LAB-99" (text names). The lot name buttons inside the Lots and customers table have accessible names that are only the lot id, e.g. `GP-26Q1` (`Panel.tsx:1241-1249`), and the Lab failure button is `Open DEMO-14` (`Lab.tsx:396-403`), which does not say it is the failed calibration.
- `details` disclosures: "Reset sample lab", "Manual workflow setup", "Evidence and assumptions", "Show all steps", "Test yourself", "Show the record", "Flagged measurement IDs". "Show all steps" uses a `summary` with default name. "Test yourself" is an `h2` inside `summary` in panel mode (`Challenge.tsx:569`, `679-682`), so a heading lives inside a summary control; the heading list stays in order but the accessible name of the summary is the heading text.

### 3.2 Focus management after actions

| Action | Focus before | Focus after (verified unless marked static) | Source |
| --- | --- | --- | --- |
| Configure loads | body | unchanged | `admin.ts:1362` |
| Preview the investigation | `#preview-investigation-button` | back on the same button (`action` focus callback); report inserted after it | `admin.ts:1352`, `659` |
| Try the correction, on and off | `#preview-correction-toggle` (old node) | new `#preview-correction-toggle` (report replaced, explicit refocus) | `admin.ts:1206-1212`, `1343` |
| Save settings | submit button | `Open investigation` if visible, else `Create sample lab` | `admin.ts:710-716` |
| Create sample lab | `#create` | `Open investigation` if visible, else `Open failed calibration <key>` | `admin.ts:766-787` |
| Prepare hero walkthrough succeeds | `#prepare-walkthrough` | `Open failed calibration <key>` | `admin.ts:869-946` |
| Self-test responds | `#self-test` | `ol#self-test-results` (`tabindex="-1"`, `aria-label="Setup checks"`) | `admin.ts:997` |
| Admin action fails | whichever control started it | `#error` (`tabindex="-1"`, `role="alert"`); Retry or Reload button is separate | `admin.ts:638-660` |
| Walkthrough dismiss / show | toggle button | new toggle button ("Show walkthrough" / "Dismiss walkthrough") | `Walkthrough.tsx:161-166`, `179-180` |
| Lab: Load corrected export | `#load` | `Preview import` | `Lab.tsx:174-177`, `915-927` |
| Lab: Preview import | `Preview import` | stays on `Preview import`; result block below is not focused or live | `Lab.tsx:929-936`, `958-997` (verified) |
| Lab: Import 2 measurements | `Import 2 measurements` (inside `.csv-import`) | `Return to failed calibration` (continuation) after refresh; otherwise `.status` (`tabindex="-1"`) | `App.tsx:130-141`, `453-510`, `962-973` (verified) |
| Lab: Return to failed calibration fails | continuation | `Retry opening work item` when focus was on body or origin | `App.tsx:143-151`, `907-921` |
| Panel: Refresh | Refresh | unchanged | `App.tsx:866-876` |
| What-if open / close / Escape | What-if trigger | drawer `aside` on open; trigger again on close | `WhatIf.tsx:433-439`, `515-524` |
| Impact record Escape while open | inside record | `Show the record` summary | `Impact.tsx:311-318` |
| Containment write fails | action button | `.problem` region beside the lot (`tabindex="-1"`) | `App.tsx:153-165`, `818-843` |

Focus rule that matters in the first three minutes: after `Import 2 measurements`, focus moves to `Return to failed calibration`, which is inserted before the Lab content (`App.tsx:962-973`). The live status still says "Saved. The Look-back tab shows the updated evidence." (see section 4).

### 3.3 `aria-live` and status regions

| Page | Region | Attributes | What it carries | Gap |
| --- | --- | --- | --- | --- |
| Configure | `p#status` | `role="status" aria-live="polite" aria-atomic="true"` (`index.html:17-19`) | load, action progress, Preview ready, correction on/off, save, walkthrough ready | It is hidden while empty (`admin.css:246-248`), so only text changes after the first load are announced; the preview figures and table themselves are not live |
| Configure | `p#error` | `role="alert"` (`index.html:14`) | action errors | also receives focus |
| Configure | `p#gate-protection` | `role="status" aria-live="polite"` (`admin.ts:108-111`) | workflow protection result | none |
| Configure | `#preview-notice` | `role="note"` (`admin.ts:1192`) | fictional-data notice | note is not a live region; the notice changes text when the correction toggles |
| App shell | `p.status` | `role="status" aria-live="polite" tabindex="-1"` (`App.tsx:922-930`) | progress, saved messages, opening messages | announced; focus only moves there when save origin is body or retry |
| App shell | `.live-warning` | `aria-live="polite"` (`App.tsx:974-978`) | live updates unavailable | none |
| App shell | `.problem` | `role="alert"` (`App.tsx:898`, `908`, `824`) | load, navigation, containment errors | none |
| Walkthrough | `p.walkthrough-action` | `aria-live="polite"` (`Walkthrough.tsx:187`) | step headline and next action | announced; while `busy` steps show "Checking" and the section has `aria-busy` |
| Lab | error `.problem` | `role="alert"` (`Lab.tsx:459`) | preview or edit errors | none |
| Lab | `.import-preview` result | no live region, no focus move (`Lab.tsx:958-997`) | "N measurements ready to import", comparison table, changed readings | **gap**: "Comparing with the saved evidence…" is live (`Lab.tsx:970-972`) and then vanishes; the result replaces it silently for screen readers |
| Lab | reading file note | `aria-live="polite"` (`Lab.tsx:953-956`) | "Reading CSV…" | none |
| Lab | exchange panel status | `role="status"` (`Amendment.tsx:779`) | exchange preview | none |
| Panel | `.explore-caption` | `aria-live="polite"` (`Panel.tsx:1142`) | per-model tallies | none |
| Panel | `.preview-label` | `aria-live="polite"` (`Panel.tsx:1147`) | review range when an onset preview is active | none |
| Panel | Impact status | `aria-live="polite"` (`Impact.tsx:359-361`, `372-374`) and `role="status"` on attached text (`363`) | attaching, blocked, attached hash | none |
| Case import | status paragraph | `role="status" aria-live="polite"` (`CaseImport.tsx:882-886`) | case preview/import status | none |

### 3.4 Colour-only signals and hover-only text

Programmatic state is present on all of these via `aria-pressed`, `aria-current`, `aria-selected` or text. The concern is sighted colour-blind users, because the visual cue is colour or a very subtle background only:

- Selected onset model chip: border colour and selected background only (`styles.css:334-337`).
- Current walkthrough step: background and outline colour only (`styles.css:213-216`); the text "This step" is inside the item, so state is also written.
- Record type buttons, case list, amendment reading list, candidate markers, measurement dots: selected state is background/outline colour only (`styles.css:648-651`, `1512-1515`, `1123-1127`, `693-697`, `417-421`).
- Explored model row and interval strip row: selected background only (`styles.css:525-549`); the verdict text is present.
- Walkthrough completed step: state word "Done" is text, colour is decorative (`styles.css:226-228`). Fine.
- Verdict dots (`styles.css:422-463`): shape differs by verdict (circle, square, diamond, hollow) plus the verdict word is written beside counts and in tables. Not colour-only.
- Three-outcome columns: heading text names the outcome; the top border colour is decorative (`styles.css:1171-1179`). Customer-review change uses both a text label change and colour (`styles.css:1235-1257`). Fine.
- Interval strip bar: `background: currentColor; opacity: 0.5` (`styles.css:571-580`). The bar is the interval graphic, not text; non-text contrast drops below 3:1 on the selected row (see 3.5). The dark tick (`strip-point`, ink) and the sr-only text carry the value.
- Disabled controls use `opacity: 0.6` (`admin.css:169-175`, `styles.css:101-106`); see 3.5.

Hover-only text:

- Timeline dots have `title="<id>: <verdict>"` (`Panel.tsx:429`), duplicated in `aria-label`.
- `time title={iso}` inside What-if calibration chains (`WhatIf.tsx:236`, `254`): visible text is the formatted date; exact ISO instant is hover-only there, but the same instants appear in tables elsewhere.
- `abbr title` for U′ and TUR in the uncertainty advisory (`CaseImport.tsx:80`, `82`); both expansions are written in the Glossary (`CaseImport.tsx:102-132`).
- No hover-only instruction or control is needed for any step. Hover styles only change button and tab backgrounds (`styles.css:89-91`, `304-306`; `admin.css:138-166`, `319-321`).

### 3.5 Contrast ratios computed from the token values

Sources: `forge/static/admin.css:1-53` and `forge/ui/src/styles.css:1-30` (fallback tokens actually used by the built CSS; inside Jira the `--ds-*` tokens in `theme.ts` and `admin.css` `var(--ds-..., fallback)` may override these with equivalent Atlassian theme values, which needs the real-browser check).

Thresholds: 4.5:1 for normal text, 3:1 for non-text graphics and focus indicators (WCAG 1.4.11). Inactive controls are exempt from 1.4.3 but listed for readability.

| Page / mode | Pair (foreground on background) | Where used | Ratio | Threshold | Result |
| --- | --- | --- | --- | --- | --- |
| Admin light | `#172b4d` on `#ffffff` | body, labels, headings | 14.10 | 4.5 | pass |
| Admin light | `#44546f` on `#ffffff` | `.subtle`, summary, `.evidence` | 7.65 | 4.5 | pass |
| Admin light | `#172b4d` on `#f7f8f9` | preview notice, changed rows, neutral buttons | 13.26 | 4.5 | pass |
| Admin light | `#172b4d` on `#dcdfe4` | neutral button hover | 10.56 | 4.5 | pass |
| Admin light | `#ffffff` on `#0052cc` | `.primary` button, pressed toggle | 6.82 | 4.5 | pass |
| Admin light | `#ffffff` on `#0747a6` | `.primary` hover | 8.53 | 4.5 | pass |
| Admin light | `#0052cc` on `#ffffff` | link button, `.change-marker` | 6.82 | 4.5 | pass |
| Admin light | `#ae2e24` on `#f7f8f9` | danger button text | 6.14 | 4.5 | pass |
| Admin light | `#ae2e24` on `#dcdfe4` | danger button hover | 4.89 | 4.5 | pass |
| Admin light | `#ae2e24` on `#fff0ee` | `#error` on error surface | 5.89 | 4.5 | pass |
| Admin light | `#0c66e4` on `#ffffff` | focus ring | 5.20 | 3 | pass |
| Admin light | `#758195` on `#ffffff` | borders, section rules | 3.94 | 3 | pass |
| Admin light | opacity .6 blend (text `#172b4d` over `#f7f8f9` over `#ffffff`) | disabled controls, e.g. Create sample lab, Verify on held sample lot, Preview import | 4.01 | 4.5 (exempt) | below text threshold; inactive control |
| Admin dark | `#dee4ea` on `#1d2125` | body text | 12.64 | 4.5 | pass |
| Admin dark | `#b6c2cf` on `#1d2125` | subtle, summary | 8.95 | 4.5 | pass |
| Admin dark | `#dee4ea` on `#22272b` | preview notice, changed rows | 11.77 | 4.5 | pass |
| Admin dark | `#dee4ea` on `#454f59` | neutral hover | 6.52 | 4.5 | pass |
| Admin dark | `#092957` on `#85b8ff` | primary button | 7.02 | 4.5 | pass |
| Admin dark | `#092957` on `#b3d4ff` | primary hover | 9.40 | 4.5 | pass |
| Admin dark | `#85b8ff` on `#1d2125` | link button, change marker | 7.94 | 4.5 | pass |
| Admin dark | `#ff9c8f` on `#22272b` | danger button | 7.47 | 4.5 | pass |
| Admin dark | `#ffd5cf` on `#2c333a` | danger hover | 9.55 | 4.5 | pass |
| Admin dark | `#ff9c8f` on `#42221f` | error on error surface | 7.03 | 4.5 | pass |
| Admin dark | `#85b8ff` on `#1d2125` | focus ring | 7.94 | 3 | pass |
| Admin dark | `#8590a2` on `#1d2125` | borders | 5.02 | 3 | pass |
| Admin dark | opacity .6 blend over `#1d2125` | disabled controls | 5.32 | 4.5 (exempt) | pass anyway |
| App light | `#172b4d` on `#ffffff` | ink on surface | 14.10 | 4.5 | pass |
| App light | `#44546f` on `#ffffff` | muted text, captions, table headers | 7.65 | 4.5 | pass |
| App light | `#44546f` on `#f7f8f9` | Decision summary dt, What-if drawer, case examples | 7.20 | 4.5 | pass |
| App light | `#0052cc` on `#ffffff` | text buttons, journey links | 6.82 | 4.5 | pass |
| App light | `#172b4d` on `#e9f2ff` | ink on selected (current step, explored row) | 12.50 | 4.5 | pass |
| App light | `#44546f` on `#e9f2ff` | muted on selected | 6.78 | 4.5 | pass |
| App light | `#216e4e` on `#ffffff` | conforms verdict | 6.17 | 4.5 | pass |
| App light | `#216e4e` on `#e9f2ff` | conforms on selected row | 5.47 | 4.5 | pass |
| App light | `#ae2e24` on `#ffffff` | fails verdict, `.problem` | 6.53 | 4.5 | pass |
| App light | `#ae2e24` on `#e9f2ff` | fails on selected row | 5.79 | 4.5 | pass |
| App light | `#7f5f01` on `#ffffff` | indeterminate verdict, `.correction-changed` | 5.93 | 4.5 | pass |
| App light | `#7f5f01` on `#e9f2ff` | warning label on changed customer box | 5.26 | 4.5 | pass |
| App light | `#0052cc` on `#ffffff` | info, preview label | 6.82 | 4.5 | pass |
| App light | `#ffffff` on `#0052cc` | primary button | 6.82 | 4.5 | pass |
| App light | `#0c66e4` on `#ffffff` | focus ring | 5.20 | 3 | pass |
| App light | `#0c66e4` on `#e9f2ff` | focus ring on selected | 4.61 | 3 | pass |
| App light | `#758195` on `#ffffff` | borders, rules | 3.94 | 3 | pass |
| App light | opacity .6 blend on `#ffffff` | disabled buttons, e.g. disabled Hold or Approve release | 3.99 | 4.5 (exempt) | below text threshold; inactive control |
| App light | strip bar 50% opacity over `#e9f2ff`: success / danger / warning | `.strip-bar` in the explored row of the interval strip (`styles.css:571-580`, `547-549`) | 2.12 / 2.33 / 2.08 | 3 | **below** non-text threshold on the selected row |
| App dark | `#dee4ea` on `#1d2125` | ink on surface | 12.64 | 4.5 | pass |
| App dark | `#b6c2cf` on `#1d2125` | muted on surface | 8.95 | 4.5 | pass |
| App dark | `#b6c2cf` on `#22272b` | muted on sunken | 8.33 | 4.5 | pass |
| App dark | `#85b8ff` on `#1d2125` | link | 7.94 | 4.5 | pass |
| App dark | `#dee4ea` on `#092957` | ink on selected | 11.18 | 4.5 | pass |
| App dark | `#b6c2cf` on `#092957` | muted on selected | 7.92 | 4.5 | pass |
| App dark | `#7ee2b8` on `#1d2125` | success | 10.38 | 4.5 | pass |
| App dark | `#7ee2b8` on `#092957` | success on selected | 9.18 | 4.5 | pass |
| App dark | `#ff9c8f` on `#1d2125` | danger | 8.02 | 4.5 | pass |
| App dark | `#ff9c8f` on `#092957` | danger on selected | 7.09 | 4.5 | pass |
| App dark | `#f5cd47` on `#1d2125` | warning | 10.57 | 4.5 | pass |
| App dark | `#f5cd47` on `#092957` | warning on selected | 9.35 | 4.5 | pass |
| App dark | `#85b8ff` on `#1d2125` | info | 7.94 | 4.5 | pass |
| App dark | `#1d2125` on `#85b8ff` | primary button text on link background | 7.94 | 4.5 | pass |
| App dark | `#85b8ff` on `#1d2125` | focus ring | 7.94 | 3 | pass |
| App dark | `#85b8ff` on `#092957` | focus ring on selected | 7.02 | 3 | pass |
| App dark | `#8590a2` on `#1d2125` | borders | 5.02 | 3 | pass |
| App dark | opacity .6 blend over `#1d2125` | disabled buttons | 5.43 | 4.5 (exempt) | pass anyway |
| App dark | strip bar 50% opacity over `#092957`: success / danger / warning | `.strip-bar` on selected row | 3.42 / 2.74 / 3.31 | 3 | danger **below**; warning below; success passes |

Summary of contrast findings: every text pair passes 4.5:1 except disabled controls at opacity 0.6 in light mode (about 4.0:1, exempt under WCAG for inactive controls; raising opacity to 0.7 would clear 4.5:1 anyway) and the 50%-opacity interval-strip bar on the selected row (non-text, 2.08 to 2.33 in light, 2.74 danger in dark). No other failures were computed from the tokens.

### 3.6 Real-browser checklist for the owner (not testable in jsdom)

1. **200% browser zoom at 1280 and 1440 CSS-pixel windows.** Effective width becomes 640 and 720 CSS px. Check Configure, Lab Look-back, Lab CSV preview, Panel before and after correction, and the Lot panel. Specific watch points: between 651 and 820 px the `.lots-table`, `.correction-table`, `.amendment-table` and `.impact-document` tables are neither stacked (stacking starts at 650 px) nor inside an overflow wrapper, unlike the Configure preview tables which use `.table-scroll` (`admin.css:281-283`). Check horizontal scroll at 700 px width and at 200% zoom.
2. **Widths 320 px, 375 px, 1440 px.** At 320 and 375 check: `.timeline-track` markers do not overlap at the same date (two 14 July candidates when Teamwork Graph is active); `.strip-row` two-column label/verdict with the track below at 480 px and under; `.lots-table` label column `minmax(112px, 1fr)` with the Disposition actions at `styles.css:959-984`; Walkthrough grid cards at `minmax(min(100%, 300px), 1fr)` (`styles.css:203-209`); `.whatif-drawer` padding at 480 px; admin `main` padding 16 px and 44 px minimum controls (`admin.css:357-375`). At 1440 check `.notebook` max-width 1440 and the lookback grid 1fr/3fr proportions.
3. **Dark mode.** Both via `html[data-color-mode="dark"]` after `view.theme.enable()` resolves in Jira, and via `prefers-color-scheme: dark` when theme enable fails (`admin.ts:1355-1361`, `main.tsx:14-19`). Confirm in real Jira that `--ds-*` tokens do not drop any first-three-minute pair below the ratios in 3.5, especially `--ds-text-subtle` on `--ds-background-selected`, primary button text on brand blue, and focus ring on selected backgrounds. Check the admin pressed toggle and changed-row highlight in dark mode.
4. **Screen reader pass (NVDA or VoiceOver) on the two preview clicks.** Confirm the "Preview ready..." status is announced, that the report insertion is discoverable, that toggling "Try the correction" announces the changed status and keeps focus on the toggle, and that the changed table rows with "(changed)" are read in order. Confirm `Preview import` in Lab produces no announcement today and decide whether that is acceptable.
5. **Native `details`/`summary`, anchor links and iframe behaviour in Jira.** "Show all steps", "Evidence and assumptions", "Test yourself" keyboard toggling; the header links `Review containment` (`#containment`) and `Impact record` (`#impact-record`) scrolling and focus placement inside the Jira issue panel iframe; the `Show the record` disclosure and Escape-to-summary focus return.
6. **Print.** `window.print()` from Impact record with the print stylesheet (`styles.css:1076-1100`): only the open impact record prints; verify long tables and dark mode.
7. **Reduced motion.** `prefers-reduced-motion` disables dot and strip-bar transitions (`styles.css:1041-1046`); no other animation exists to verify.

---

## 4. Contradictory or duplicated instructions across Configure, walkthrough rail, Lab and panel

1. **Panel header tells the judge to correct first; the rail tells them to draft the notice first.**
   - `App.tsx:881-882` (panel with report): "Use Edit lab to compare a corrected CSV. Review containment on this issue after saving."
   - `Walkthrough.tsx:187` plus step 2 data at `Walkthrough.tsx:74-80`: "Step 2 of 7: Draft Customer B's notice. Next action: In the failed Calibration's Look-back, choose Review containment, then Draft notice on GP-26Q2. Open the Jira draft and leave it unsent."
   - `docs/release/judge-guide.md:16` also puts the notice draft before the correction. The rail and the guide agree; the panel header line contradicts both and is the first paragraph under the toolbar.

2. **Lab's rail says "Use Edit lab" while the judge is already in Lab.**
   - `Walkthrough.tsx:96`: "Use Edit lab, CSV import, Load corrected export, Preview import, then Import 2 measurements." In Lab there is no "Edit lab" control; the tabs are "Look-back", "Record edit", "CSV import" (`Lab.tsx:21-25`). The action remains unchanged in the in-flight walkthrough-recovery branch (`walkthrough-state.ts:26` `IMPORT_ACTION`).

3. **After the correction import, the rail headline and the status message describe different states than the page.**
   - After `Import 2 measurements` in Lab the rail reads (measured): "Step 4 of 7: Correct two values. Next action: Return to the failed calibration, then try the release transition on GP-26Q4 in Jira." while the step list marks step 4 "Done" (`Walkthrough.tsx:117` hard-codes `next = mode === "lab" ? "corrected"`, and `125-127` resolves a true fact to `done` before checking `active`). The step is done and the action is step 5's action, but the headline says step 4 of 7.
   - `App.tsx:498` sets the status "Saved. The Look-back tab shows the updated evidence." while `Lab.tsx` keeps the CSV import tab selected after save (`Lab.tsx:937-950` clears the CSV text and preview; the effect at `Lab.tsx:179-192` resets state but does not change the tab). The judge sees an emptied CSV form and "Saved. The Look-back tab shows..." on top of it.
   - `App.tsx:962-973` inserts "Return to failed calibration" and focuses it; `docs/release/judge-guide.md:18` names the same button. The header paragraph (`App.tsx:886`) still says "Use CSV import to compare corrected readings, then reopen the failed calibration to review containment."

4. **One page, four names and two destinations for Lab settings.**
   - "Lab settings": `index.html:6`, `index.html:12`.
   - "this app's Configure page": `index.html:227`.
   - "configuration": `Lab.tsx:492` ("create a fictional sample lab in configuration").
   - "Setup": `Impact.tsx:35` ("Check current workflow coverage in Setup.").
   - `App.tsx:884` and `App.tsx:887` send the judge to "Lab settings" while `index.html:227` sends them to "this app's Configure page".
   - `docs/release/judge-guide.md:15` uses "Configure page".

5. **Three setup routes are visible at once and "Start here" mentions only the slowest one.**
   - Fast preview: `index.html:20-37`, `admin.ts:1346-1353`, 2 clicks to the insight.
   - One-click setup: `index.html:155-178` "Prepare hero walkthrough" with the 4-step rail (`admin.ts:869-946`).
   - Manual setup: `index.html:181-220` "Save settings, then create the fictional sample lab" plus "Create sample lab", "Open investigation"; and `docs/release/judge-guide.md:15` "To set up by hand instead, click Save settings, choose Mass chain v3 (recommended), click Create sample lab, then Open investigation".
   - `index.html:221-301` ("Start here", 553 words, 8 steps) never mentions "Preview the investigation" and never mentions "Prepare hero walkthrough". Its step 2 (`index.html:230-235`) says "Save settings, then choose Create sample lab. Choose Open investigation...", which contradicts the preview's own next-step paragraph (`admin.ts:1307`: "Choose a software space, then choose Prepare hero walkthrough on this page; it saves settings itself.") and duplicates the guide's manual route.
   - The "Optional release gate" section (`index.html:320-345`) is a third gate route beside `Prepare hero walkthrough`'s Install step and `Self-test`'s Workflow protection row; `index.html:324-328` says "Finish optional sample setup before using Verify on held sample lot" while the hero rail performs install and verify without the judge touching "Finish optional sample setup" first (it does it internally at `admin.ts:899-907`).

6. **The guide and Start here describe panel numbers the panel does not show at the top.**
   - `docs/release/judge-guide.md:16`: "Step shows 71 measurements, 65 in scope, with 49 conforming, 8 failing and 8 indeterminate."
   - `index.html:237-240`: "Of 71 measurements, 65 are in scope. Step shows 49 conforming, 8 failing and 8 indeterminate, with 16 needing review..."
   - Actual panel header (`Panel.tsx:1105-1122`): "Failed 18 Nov 2026 · as-found 80 ± 0.1 mg · k = 2", then "Saved policy, Step change: 49 still conforms 8 now fails 8 indeterminate". It does not show 71 measurements or 65 in scope. Those appear on the panel only inside the Impact section: "Blanket review: 65 measurements in scope, 4 distinct lots, 3 identifiable shipped customers." (`Impact.tsx:93-99`) and on Lab's header as "6 instruments · 8 calibrations · 71 measurements" (`Lab.tsx:115-121`). The Configure preview does show "71 measurements, 65 in scope, 16 requiring review." (`admin.ts:1231-1235`).
   - Wording also differs: "conforming / failing" in the guide and Start here vs "still conforms / now fails / indeterminate" in the UI (`Panel.tsx:92-98`, `lookback.ts:3-7`).

7. **Draft notice controls duplicate and pile up on GP-26Q2 after correction.**
   - Rail step 5 (`Walkthrough.tsx:99-103`): "Try the release transition on GP-26Q4 in Jira: it should be refused and the lot's status stays put. In the failed Calibration's Look-back, open B's obsolete draft on GP-26Q2, then choose Withdraw draft."
   - The GP-26Q2 row after correction renders "Open draft LAB-99", "Open obsolete draft LAB-99" and "Withdraw draft LAB-99" together (`Panel.tsx:1372-1396`, `1794-1804`), plus "Hold". Both "Open draft" and "Open obsolete draft" point at the same issue key when the draft is obsolete. Three adjacent notice buttons for one draft compete with the single withdraw action the rail names.
   - `docs/release/judge-guide.md:19` says "Open B's obsolete draft from GP-26Q2, then choose Withdraw draft in the failed Calibration's Look-back."

8. **First-three-minutes panel chrome repeats fixture and protection caveats beside the action buttons.**
   - In the Lots and customers section, the same area holds: "Workflow protection is unverified. Setup can record a Jira refusal and confirm the held sample lot's status stays unchanged." (`Panel.tsx:1513`, text from `Impact.tsx:36`), the per-row fixture note "This hold was placed by the fictional sample technician (a fixture, not a real person). A different person approves it; on sample data working alone, that is you. It is a walkthrough, not a real quality decision." (`Panel.tsx:1738-1748`), and the 72-word lotsNote "Holds and notices use the saved policy, Step change. A flagged lot needs a hold and a different person's approval of the current evidence before release. The app records the primary hold's approval in Jira and keeps only the current approval for each additional hold in private app storage. Renewing an additional hold clears its previous approval. A qualified person makes the quality decision. Notices are drafts for a human to send." (`Panel.tsx:1818-1828`). That is 128 words of caveats (19 + 37 + 72) around the "Repair hold" / "Draft notice" / "Withdraw draft" buttons at word 730+ of the panel.

9. **Internal jargon reaches the judge UI.**
   - "Prepare hero walkthrough" (`index.html:160`), "Hero walkthrough" as region and heading (`Walkthrough.tsx:182`, `184`), "Hero walkthrough setup" (`index.html:167`), "Hero walkthrough ready. Open the failed calibration to begin." (`admin.ts:936`), "hero walkthrough" in `docs/release/judge-guide.md:15`. The rail's own step 1 is labelled "Configure" (`Walkthrough.tsx:70`) and step 4 "Correct two values", so the rail is a walkthrough, but "hero" is an internal lane word.
   - The same rail with a dismissed state renders a bare button "Show walkthrough" (`Walkthrough.tsx:180`) above the Lab or panel without context.

10. **"Return to failed calibration" vs "Open failed calibration" vs "Open investigation" vs "Edit lab".**
    - Configure Sample lab: "Open investigation" (`index.html:191-193`) and "Open failed calibration DEMO-4" (`admin.ts:293`) appear together once the sample is ready.
    - Lab after import: "Return to failed calibration" (`App.tsx:962-973`); rail says "Return to the failed calibration" (`Walkthrough.tsx:95`); `docs/release/judge-guide.md:18` says "Return to failed calibration".
    - Panel nav: "Edit lab" (`App.tsx:852-858`). Judge-guide step 4 says "Use Edit lab -> CSV import" and rail step 4 says "Use Edit lab, CSV import" (`Walkthrough.tsx:96`), which only applies on the panel, not in Lab.
    - "Review containment" (`App.tsx:862`) is an anchor link to the "Lots and customers" heading (`Panel.tsx:1215-1218` has `id="containment"` only when `disposition` is passed), so the rail's instruction "choose Review containment, then Draft notice" reads as if "Review containment" were a step or section name when the visible section title is "Lots and customers".

---

## 5. Ranked fix list (top 10)

Ranking principle: make the decision-change insight land in the first minute and before configuration complexity, then remove contradictions and accessibility gaps that cost judge trust. Conflict risk is assessed against the in-flight lane commits visible on 19 Dec 2026: w3-walkthrough-recovery (`Walkthrough.tsx`, new `walkthrough-state.ts`, `walkthrough-recovery.test.tsx`), w3-swap-atlas (`Amendment.tsx`, `Lab.tsx`, `styles.css`, `swap-census.json`), w3-assumption-robustness (`Panel.tsx`, `lookback.ts`, new `model-agreement.ts`), w3-notice-brief (`containment.ts`, `notice-brief.test.ts`, `case-import.test.tsx`), w3-cleanup2 (`admin.ts` preview `correctionLines`, `Amendment.tsx`, `CaseImport.tsx`, `Challenge.tsx`, `lookback.ts`, several UI tests).

### 1. Make the correction insight one click from first open, and lead with "What changes"

- Where: `forge/static/index.html:20-37`; `forge/static/admin.ts:1117-1175`, `1222-1225`, `1332-1341`, `1346-1353`.
- Current: the preview section has one button, "Preview the investigation" (`index.html:28-34`); the judge must click it (1 click) and then "Try the correction" (2 clicks) to see the insight; in the correction view the report order is notice, heading, failure line, toggle, help, 15-row comparison table, then `h4` "What changes" with the four sentences at word 168 to 170 of the report.
- Proposed:
  - Add a second button in the preview actions: `Preview the correction` (id `preview-correction-button`) that calls the same `previewInvestigation` resolver once and calls `renderPreview(preview, true)`. Keep "Preview the investigation" for the before view and keep the in-report toggle. One click reaches "Verdict totals are unchanged...".
  - In `comparisonTable()` (`admin.ts:1163-1174`), return `[changesHeading, summary, tableWrap]` instead of `[tableWrap, changesHeading, summary]` so the four "What changes" sentences follow the notice, heading, failure line, toggle and help directly (about word 70 of the report, about 120 from page top), with the detailed table and evidence hash below.
  - Change the pressed toggle's visible label to "Show before the exchange" while `aria-pressed="true"` (or set text from state in `renderPreview`: `toggle.textContent = correction ? "Show before the exchange" : "Try the correction"`), so the pressed state is not colour-only.
- Expected effect: insight lands in 1 click at about word 120 of the page instead of 2 clicks and word 221; the detailed table becomes supporting evidence rather than the first thing read.
- Conflict risk: medium. `admin.ts:1089-1100` (`correctionLines`) is edited by w3-cleanup2 (`d759a99` changes `customerList` arguments); `comparisonTable` and `renderPreview` are untouched by listed lanes. `index.html` is untouched. Tests pinned to current order/calls: `forge/test/admin-ui.test.ts:2381-2429` (expects `calls` `["bootstrap","previewInvestigation"]` and `report.hidden === true` before click), `2512-2617` (row order, summary order, toggle label "Try the correction" while pressed). Phase 2 must update those assertions deliberately.

### 2. Collapse the competing "Start here" wall and the manual setup routes behind one primary setup path

- Where: `forge/static/index.html:153-345`; `forge/static/admin.ts:766-787`, `869-946`.
- Current: first open shows 1017 visible words and 21 controls. "Start here" is 553 words in 8 steps and never mentions Preview or Prepare hero walkthrough; Sample lab says "Save settings, then create the fictional sample lab" (`index.html:183-185`); Optional release gate is 102 words with disabled Install/Verify controls; the form has Save settings, Check release workflow and Prepare hero walkthrough side by side (`index.html:153-162`, `admin.ts:132-138`). Self-test is enabled before settings load (`admin.ts:215`).
- Proposed:
  - Wrap the eight Start here steps (`index.html:223-301`) in a `<details>` with `<summary>Step-by-step guide (8 steps)</summary>` closed by default while no sample exists (or keep it open only after setup starts), keeping `#start-here > ol.steps > li` in the DOM so existing structure tests still find the list.
  - Put `Prepare hero walkthrough` first in the actions and make it the single primary-styled button on first open (currently `Save settings` carries the only `primary` class at `index.html:154`); move `Save settings` second and `Check release workflow` into the setup-rail help text as a small secondary action only after a space is chosen. Or at minimum rename the actions row label to "Real setup in Jira" with `Prepare hero walkthrough` primary.
  - Change `index.html:183-185` to match the one-click path: "Choose a space above, then Prepare hero walkthrough. To set up by hand, use Save settings and Create sample lab."
  - Disable or hide the Optional release gate section's controls until the sample exists (they are already disabled; hiding the section until then removes 102 words of competition).
  - Gate Self-test on `!!state?.settings` (`admin.ts:215`) so a first-open click does not produce an error list.
- Expected effect: first-open visible text drops from about 1017 to about 500 words, with Preview the investigation and Prepare hero walkthrough as the only two prominent actions; manual path remains available but subordinated.
- Conflict risk: low to medium. `index.html` untouched by listed lanes. `admin.ts` edits are outside w3-cleanup2's hunk at `1089-1100`. Tests that assert the current wording/order: `admin-ui.test.ts:283-357` (Start here li count and text), `358-393` (fresh site requires space), `394-451` (focus after save and create), `1801-1866` (rail call order), `2381-2429` (preview next step text). Structure selectors continue to match if the list stays in the DOM.

### 3. Say "totals unchanged, decision changed" in words in the Lab CSV preview, where the judge already is

- Where: `forge/ui/src/Amendment.tsx:377-389` (the `failure.consequence` branch).
- Current: after Preview import the only summary sentence is "This correction changes the consequences marked above." (line 386) or "Individual measurement outcomes or review flags change." (line 387), or "No consequence: the totals, lot counts and shipped customers needing review are unchanged." (line 388). For the hero exchange the hero rows show "49 49", "8 8", "8 8", "16 16" numerically and the sentence says only "This correction changes the consequences marked above." (measured at word 144 of the 198-word CSV panel).
- Proposed: compute a plain sentence from the `failure.rows` already present (labels "Still conforms", "Now fails", "Indeterminate", "Measurements needing review", "Shipped customers needing review", "GP-26Q4 flagged (unshipped)") and render it above the bullet list, for example: "Totals stay unchanged: 49 still conform, 8 now fail, 8 are indeterminate, and 16 results need review. Fictional Customer B leaves review, while Fictional Customer C stays. GP-26Q4 flagged readings rise from 7 to 8." Reuse `reviewChange` from `lookback.ts` for the customer sentence and the same wording as the Configure preview ("Verdict totals are unchanged: ...") so there is one phrase across surfaces. Keep the existing sentence when totals actually differ.
- Expected effect: the insight is stated in words at about word 140 to 150 of the Lab CSV panel during the real walkthrough, before the judge leaves the preview to import, instead of only as equal numbers.
- Conflict risk: high. w3-swap-atlas rewrites `Amendment.tsx` (swap census explorer and styles) and w3-cleanup2 also edits `Amendment.tsx`. Apply after both merge. Tests: `forge/ui/test/components.test.tsx`, `r10-components.test.tsx`, `case-import.test.tsx`, `challenge.test.tsx`, `swap-atlas.test.tsx`, `three-outcome.test.tsx` assert strings in `Amendment`.

### 4. Repeat the latest correction's Decision summary at the top of the calibration panel, and show it in Lab's Look-back tab after import

- Where: `forge/ui/src/Panel.tsx:1100-1124` (after the consequence line) and `1830-1842`; `forge/ui/src/DecisionDelta.tsx:77-185`, `191-246`; `forge/ui/src/App.tsx:1052-1067` (Lab branch has no containment); `forge/ui/src/Lab.tsx:530-559`.
- Current: `CorrectionChanges` renders only at `Panel.tsx:1830-1842`, after the 957-word look-back. In the panel after the hero correction the Decision summary headline sits at word 1009 of 1414 (71%). Lab's Look-back tab after import shows the corrected consequence at word 283 but no correction record at all (confirmed: "What the correction changed" and "Decision summary" not found in the 916-word Lab render).
- Proposed:
  - In `Panel`, compute the latest correction for this calibration (`data.containment?.corrections?.at(-1)`, only when its `after.hash === report.hash`) and pass it into `LookBack` as a new optional prop. In `LookBack`'s header render its `decisionDelta(correction, current).headline` (and optionally the renew line) as one bold paragraph directly under `consequence`, linking to `#correction-record`. Leave the full `CorrectionChanges` record where it is.
  - For Lab, the simplest phase-2 slice without a server change is to state the saved decision change in the status sentence at `App.tsx:497-500` (or in the comparison summary rendered above `Return to failed calibration` at `App.tsx:962-973`), using the same sentence as the panel header. Passing a full correction record into Lab would need a `labView` change and is not required for the first three minutes.
- Expected effect: after the hero import the decision change is the second thing on the panel (around word 95 to 130) instead of word 1009; in Lab it is visible before the judge leaves the page.
- Conflict risk: high on `Panel.tsx` (w3-assumption-robustness inserts `<p className="model-agreement">` immediately after `consequence` at `Panel.tsx:1103-1104` in `f6e3675`; coordinate line placement), medium on `App.tsx` (untouched), high on `Lab.tsx` (w3-swap-atlas edits `Lab.tsx`), low on `DecisionDelta.tsx`. Tests: `walkthrough.test.tsx` (walkthrough derives from panel data), `decision-delta.test.tsx`, `reversal.test.tsx`, `model-agreement-panel.test.tsx` (in flight).

### 5. Fix the Lab post-import contradiction: rail step number, "Use Edit lab", and the status line

- Where: `forge/ui/src/Walkthrough.tsx:91-97`, `117-127`, `187`; `forge/ui/src/App.tsx:498`.
- Current: in Lab after import the rail headline is "Step 4 of 7: Correct two values. Next action: Return to the failed calibration, then try the release transition on GP-26Q4 in Jira." while step 4 is marked Done; step 4's pre-import action says "Use Edit lab, CSV import..." in Lab mode; status says "Saved. The Look-back tab shows the updated evidence." while the CSV tab stays open and emptied.
- Proposed:
  - In the rail, when `mode === "lab" && corrected === true`, use the step 5 label for the headline (or add a label override "Correction imported" with action "Return to the failed calibration, then try the release transition on GP-26Q4 in Jira.") so the headline reads "Step 5 of 7: Verify the refusal and withdraw the draft..." or a clearly post-import step; never show "Step 4 of 7" while step 4 is Done. Note the in-flight walkthrough-recovery branch keeps `active = "corrected"` in Lab (`walkthrough-state.ts:172`), so this must be rebased on that module.
  - In Lab mode, drop "Edit lab," from the step 4 action: "Open CSV import, Load corrected export, Preview import, then Import 2 measurements."
  - Change `App.tsx:498` to "Saved. Return to the failed calibration to review the correction." (or include the delta sentence from fix 4).
- Expected effect: removes three simultaneous state contradictions at the exact moment of the hero action; the rail tells the truth about the next step.
- Conflict risk: very high on `Walkthrough.tsx` and `walkthrough-state.ts` (w3-walkthrough-recovery owns both files and about 552 lines of new tests in `walkthrough-recovery.test.tsx`; `walkthrough.test.tsx:387-404` asserts "Step 4 of 7" in Lab before correction). `App.tsx` status line is low risk. Apply after that lane merges, with test updates.

### 6. Make the panel header paragraph agree with the rail (and stop telling the judge to correct first)

- Where: `forge/ui/src/App.tsx:879-889`.
- Current: `"Use Edit lab to compare a corrected CSV. Review containment on this issue after saving."` is rendered for every panel with a report, above the Walkthrough rail that says (step 2) draft the notice, then approve the hold, then correct two values.
- Proposed: derive the sentence from the data instead of a fixed instruction. For example: when `panel.report` exists show "Holds, notices and approvals are in Lots and customers below. Follow the current step above."; after correction (`panel.containment?.corrections?.length`) show "A correction is saved for this evidence. See What the correction changed below."; keep the Lab texts but change `App.tsx:886` to "Use CSV import to preview a correction, then Return to failed calibration." and `App.tsx:887` to "...create the sample in Lab settings (Manage apps, then Containment, then Configure)." to match `index.html:227`.
- Expected effect: removes the first contradiction a judge reads on the panel's top screen and keeps the rail as the single source of next action.
- Conflict risk: low. `App.tsx` is not edited by any listed in-flight lane. Tests: search shows no test pins the App.tsx:882 string; `walkthrough.test.tsx` checks the rail region only.

### 7. Put a plain sentence and a single next action on the empty Lab screen

- Where: `forge/ui/src/App.tsx:884-887`; `forge/ui/src/Lab.tsx:106-125`, `487-494`; `forge/ui/src/CaseImport.tsx:841-866`.
- Current (before a sample exists): the header paragraph says "To begin with fictional data, create the sample in Lab settings. Use Record edit to mark an existing calibration failed." even though Record edit has no records; then Lab shows h1 "Lab", a 43-word opener, a 5-term glossary, "0 instruments · 0 calibrations · 0 measurements", the "Import case" section with its own 30-word opener above the empty-state card, then "No sample lab is set up" with "Use Import case for your laboratory records, or create a fictional sample lab in configuration." (203 visible words total; no single primary action).
- Proposed: change the empty-state card to lead with one sentence and one named path: "No sample lab is set up. In Jira, open Manage apps, choose Containment, open Configure (Lab settings), then choose Prepare hero walkthrough. To use your own records instead, open Import case below." Use the same name "Lab settings" everywhere (drop "configuration", `Lab.tsx:492`). Change the header paragraph in `App.tsx:887` to match and stop pointing to Record edit when the lab is empty. Move the "Import case" section below the empty-state card or collapse its opener text when the lab is empty.
- Expected effect: a judge who opens Lab first (instead of Configure) reads one consistent instruction instead of three overlapping ones, and is not invited to "mark an existing calibration failed" in an empty lab.
- Conflict risk: medium on `Lab.tsx` (w3-swap-atlas edits `Lab.tsx` around the exchange preview, lines 837-850 and 900+ in its diff; empty state at 487-494 is likely untouched), low on `App.tsx`, low on `CaseImport.tsx` (w3-cleanup2 touched `CaseImport.tsx` wording). Tests: `case-import.test.tsx:287` expects heading "No sample lab is set up"; `lab.test.tsx:79` covers the opener/glossary.

### 8. Rename the judge-facing "hero walkthrough" and unify "Lab settings" naming

- Where: `forge/static/index.html:160`, `167`; `forge/static/admin.ts:936`; `forge/ui/src/Walkthrough.tsx:182`, `184`, `180`; `forge/ui/src/Impact.tsx:35-36`.
- Current: "Prepare hero walkthrough", "Hero walkthrough ready. Open the failed calibration to begin.", "Hero walkthrough" heading and region label, "Show walkthrough" bare button, "Check current workflow coverage in Setup.", "create a fictional sample lab in configuration".
- Proposed: visible copy becomes "Guided setup" everywhere in admin: button "Run guided setup", rail help "Guided setup steps", status "Guided setup ready. Open the failed calibration to begin."; in the UI keep the region's existing accessible name only if needed for test stability, or rename region and heading together to "Guided setup" once w3-walkthrough-recovery merges; change `Impact.tsx:35` "in Setup" to "in Lab settings"; change `Lab.tsx:492` "in configuration" to "in Lab settings". Update `docs/release/judge-guide.md` and `index.html:236-290` wording together.
- Expected effect: removes internal lane vocabulary from the judge's first screen and gives one name for the Configure page across all four places a judge meets it.
- Conflict risk: medium on admin (`index.html`, `admin.ts:936` outside cleanup2 hunk; tests `admin-ui.test.ts:1801-1866`, `2381-2429` assert "Prepare hero walkthrough"/"Hero walkthrough" strings), high for the UI region rename (`walkthrough.test.tsx` queries `getByRole("region", { name: "Hero walkthrough" })` in about 40 places and w3-walkthrough-recovery adds more). Split: do the admin and Impact/Lab copy first; coordinate the UI region rename with the walkthrough lane.

### 9. Show "71 measurements, 65 in scope" in the panel header so the guide and UI match

- Where: `forge/ui/src/Panel.tsx:1110-1122`; `docs/release/judge-guide.md:16`; `index.html:237-240`.
- Current: the panel's verdict-counts line reads "Saved policy, Step change: 49 still conforms 8 now fails 8 indeterminate". The words "71 measurements" and "65 in scope" are absent from the panel except inside the Impact section's "Blanket review: 65 measurements in scope". `judge-guide.md:16` and `index.html:237-240` both tell the judge the panel shows those numbers at the top.
- Proposed: in the verdict-counts paragraph, render first `${lab.measurements.length} measurements, ${report.results.length} in scope. ` and then the saved-policy counts (e.g. "71 measurements, 65 in scope. Saved policy, Step change: 49 still conforms, 8 now fails, 8 indeterminate."), and use the same "still conforms / now fails / indeterminate" wording in `judge-guide.md` and `index.html:237-240`. Also fix the guide's "Step shows" phrase to "The Look-back header shows".
- Expected effect: the judge sees the sample size and scope immediately, matching the preview's figures (71, 65, 49, 8, 8, 16) across Configure preview, Lab, panel and guide.
- Conflict risk: high on `Panel.tsx` near `1101-1122` (w3-assumption-robustness adds a sibling paragraph at 1103-1104). Tests: `components.test.tsx`, `r10-components.test.tsx`, `reversal.test.tsx` assert panel text; some regexes may need widening.

### 10. Accessibility polish on the first-three-minute surfaces

- Where and current:
  - `forge/ui/src/Lab.tsx:958-997`: after `Preview import`, the result has no live region or focus move ("Comparing with the saved evidence…" is live at `970-972` and disappears silently).
  - `forge/ui/src/styles.css:571-580` with `547-549`: `.strip-bar` at 50% opacity measures 2.08 to 2.33:1 on the light selected row and 2.74:1 (danger) to 3.31:1 (warning) on the dark selected row, under the 3:1 non-text threshold.
  - `forge/ui/src/styles.css:334-337`, `213-216`, `648-651`, `1512-1515`, `693-697`, `417-421`, `1123-1127`: selected or current state visualised by background or outline colour only (ARIA state is present).
  - `forge/ui/src/Panel.tsx:1241-1249`: lot buttons in the Lots and customers table are named only "GP-26Q1" etc; `forge/ui/src/Lab.tsx:396-403`: "Open DEMO-14" does not say failed calibration.
  - `forge/static/admin.css:169-175` and `forge/ui/src/styles.css:101-106`: disabled controls at `opacity: 0.6` measure about 4.0:1 in light mode (inactive controls are exempt, but 0.7 clears 4.5:1).
  - `forge/ui/src/Challenge.tsx:679-682`: the `Test yourself` heading sits inside its own `<summary>`.
- Proposed: add `aria-live="polite"` to `.import-preview` or focus its heading with `tabIndex={-1}` when `comparisonReady`; raise `.strip-bar` opacity to 0.85 and add a 1px border; add a non-colour state cue (left border plus bold label, or a visible "Selected"/"Current" suffix in sr-only or visible text) to the selected chips and rows; set `aria-label={`Open lot ${mapped.issueKey ?? lot.lot}`}` on the lot button and `aria-label={`Open failed calibration ${key}`}` on the Lab failure button; raise disabled opacity to 0.7; move the Challenge heading outside `summary` or keep it as a span inside `summary` and put the h2 before the `<details>`.
- Expected effect: no screen-reader silent results on the hero import preview; interval-strip bars meet 3:1; selected states do not depend on colour; controls have descriptive names; disabled controls are legible.
- Conflict risk: medium. `styles.css` is edited by w3-swap-atlas (and was edited by several earlier lanes), `Lab.tsx` by w3-swap-atlas, `Panel.tsx` by w3-assumption-robustness, `Challenge.tsx` untouched by listed lanes, `admin.css` untouched. The Challenge heading and ARIA labels have low conflict risk; the CSS changes should follow w3-swap-atlas.

---

## Appendix: key rendered evidence snapshots

### A. Configure first open, visible text order (condensed; `[...]` marks disabled or hidden)

1. `Lab settings`
2. `Preview the investigation` / "See the engine's look-back for the fictional mass-v3 sample without Jira or SQL writes. This works before setup, even when the release workflow preflight stops." / `Preview the investigation` button
3. Form: "Software space" (Choose a software space), "Work-item type" (Choose a space first) [disabled], "Work-item link type" (Relates), "Saved policy" (Step change), "Release status" (Done), "Additional release statuses (optional)" + 43-word help, "QA approver group (optional)" + 112-word help, "Extra fit-for-use refusal statuses (optional)" + 33-word help, revision note, "Summary comment" (Post as the app), `Save settings`, `Check release workflow`, `Prepare hero walkthrough`, setup-rail help, 4-step rail "Not started".
4. Sample lab: heading, "Save settings, then create the fictional sample lab.", Sample picker [disabled], `Create sample lab` [disabled], `Run sample look-back` [disabled], "Reset sample lab" summary.
5. Start here: heading, 8 numbered steps, closing paragraph, `Self-test`, hidden results list, hidden "Optional integrations".
6. Optional release gate: heading, 48-word paragraph, `Install release gate` [disabled], help text, `Verify on held sample lot` [disabled], "Run Self-test to check workflow protection..." , "Manual workflow setup" summary with 2 steps.
7. "Computed evidence; disposition by a qualified person."

### B. Configure after Try the correction, report text order (condensed)

1. "Preview only: fictional sample data computed in memory. The correction is applied in memory only; nothing is saved, held or released in Jira."
2. "Look-back: REF-100G"
3. "Failed 18 Nov 2026 · as-found 80 ± 0.1 mg · k = 2"
4. `Try the correction` (pressed)
5. "Fictional preview: runs the GP-BAL01-03 ↔ GP-BAL01-20 reading exchange on the in-memory sample and shows before and after side by side. It does not hold or release anything in Jira."
6. Table: caption "Before and after the fictional exchange GP-BAL01-03 ↔ GP-BAL01-20"; columns Consequence / Before the exchange / After the exchange; rows as in section 1.5.
7. `What changes`
8. Four sentences starting "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review."
9. "Next step: run real setup. Choose a software space, then choose Prepare hero walkthrough on this page; it saves settings itself. If the release workflow check refused, fix that first: choose Check release workflow for its workflow guidance. Real setup creates the sample in Jira, holds the flagged lot and installs the release gate so Jira refuses release until a second person approves."
10. "Evidence and assumptions" summary (closed).

### C. Lab CSV preview text after Preview import (198 words in the CSV panel)

"Import measurements CSV columns: id,instrumentId,at,value,lot . New rows inherit the lot's saved limits, U, k and release rule. Maximum 500 rows, 256 KiB. CSV file CSV contents id,instrumentId,at,value,lot GP-BAL01-03,...,100015,GP-26Q2 GP-BAL01-20,...,100034,GP-26Q4 Load corrected export Preview import Discard CSV **2 measurements ready to import** Saved evidence vs Proposed evidence Preview only: nothing is saved until you import. Saved policy, Step change . 2 changed measurements . Consequences for CAL-REF100G-NOV-FAILED Consequence Saved evidence Proposed evidence Still conforms 49 49 Now fails 8 8 Indeterminate 8 8 Measurements needing review 16 16 Shipped customers needing review Fictional Customer B, Fictional Customer C → Fictional Customer C GP-26Q1 flagged (shipped) 0 0 GP-26Q2 flagged (shipped) 1 0 GP-26Q3 flagged (shipped) 8 8 GP-26Q4 flagged (unshipped) 7 8 Existing approval None recorded None recorded Evidence identity d0ad6f47c2c4 0f07e696d192 **This correction changes the consequences marked above.** Changed measurements GP-BAL01-03 · Lot GP-26Q2 · 100,034 → 100,015 · now fails → still conforms GP-BAL01-20 · Lot GP-26Q4 · 100,015 → 100,034 · still conforms → now fails Unchanged comparator: GP-BAL01-02 · Lot GP-26Q2 · 100,009 · still conforms Same result in both; 62 other in-scope measurements are unchanged too. Import 2 measurements"

### D. Lab after Import 2 measurements (top of page and next action)

- Visible order at top: "Lab notebook", `Refresh`, "Use CSV import to compare corrected readings, then reopen the failed calibration to review containment.", "Hero walkthrough", `Dismiss walkthrough`, "Step 4 of 7: Correct two values. Next action: Return to the failed calibration, then try the release transition on GP-26Q4 in Jira.", "Show all steps", "Saved. The Look-back tab shows the updated evidence.", `Return to failed calibration`, then h1 "Lab" and the rest of Lab. Active tab: "CSV import" (CSV contents now empty). 301 visible words on the page at this moment; switching to the Look-back tab gives 916 words.
- On the Look-back tab after switching: 916 words, consequence "16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results." at word 283, no "What the correction changed" and no "Decision summary".

### E. Panel after correction: correction tail (word offsets in section 2.2)

`What the correction changed` (h2) → "A saved record of each reading correction for this failed calibration, newest first. It is built from the stored look-back, hold, approval and notice records. Viewing it makes no Jira changes." → `Correction 1 (latest)` → "Saved 15 Dec 2026, 09:00 UTC. Look-back policy: Step change (step)." (timestamp from the fixture's `recordedAt`) → `Decision summary` → "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence." → three columns: Readings changed (GP-BAL01-03 on GP-26Q2: 100,034 mg to 100,015 mg; GP-BAL01-20 on GP-26Q4: 100,015 mg to 100,034 mg), Lots affected (GP-26Q2: 1 to 0 needing review, now fails to still conforms; GP-26Q4: 7 to 8 needing review), Approvals no longer covering the evidence (GP-26Q4: the approval covered the earlier evidence, on the fictional sample technician's hold) → `Totals` → "Totals are equal before and after." → table Still conforms 49/49 Same, Now fails 8/8 Same, Indeterminate 8/8 Same, Readings needing review 16/16 Same → `Saved readings`, `Affected lots`, `Customers in review` (B left review, C stays in review), `Approvals made stale` (GP-26Q4), `Notices`, `Evidence hashes`.

### F. Limitations of this audit

- Word counts are rendered text tokens from jsdom, not a reading-speed model; figure captions and table row labels count, `option` text and closed disclosures do not.
- The panel fixture for "after correction" had no stored evidence entries and no `protection` object, so the real page will have more words in `Stored evidence` (after the correction record) and possibly a workflow-protection line; offsets up to the correction record do not move.
- The "before correction" panel fixture is the state right after the sample is ready and before the notice draft exists; once the notice draft exists the `Open draft` control appears in the GP-26Q2 row and the rail moves past step 2, but the top-of-page instruction contradiction in section 4.1 remains because the App header text does not depend on the draft state.
- Contrast was computed from fallback token values in `admin.css` and `styles.css`; the `--ds-*` tokens injected by Jira in the real page need the real-browser check in 3.6.
- Focus behaviour was observed in jsdom (`document.activeElement` after clicks); real browser focus-visible rings, scroll-into-view after focus and iframe focus behaviour were not available here.
