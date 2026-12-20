# Devpost submission draft (for owner review)

**Status.** Draft only. Nothing here has been entered into the Devpost form or submitted. Pinned to commit `b452961`. Before anything is pasted into the form, the owner rewrites it in his own voice, fills every `[OWNER: ...]` slot, and confirms every pending live-check item on the exact installed build; staging receipts are not proof on the judged build. Bracketed numbers such as [3] point to the source list at the end; each source was checked at the line given.

All lab, instrument, lot and customer names in this draft come from the fictional `mass-v3` sample. None of them is a real organisation or real data.

## What the form needs

The rules list these items. The form itself has not been opened, so its exact fields, any character limits, and whether it accepts more than one bonus are still unknown [R7].

| Required item | Where it is in this draft | State |
| --- | --- | --- |
| Project name | [Name](#name-and-elevator-pitch) | Ready for owner edit |
| Text description of features and functionality [R3] | [What it does](#what-it-does) and the story sections | Draft |
| How the project meets the main technology requirement [R3] | [How it meets the technology requirement](#how-it-meets-the-technology-requirement) | Draft |
| Category [R4] | [Category](#category) | Draft: Apps for Specialized Industries |
| Bonus prize selection and write-up [R4] | [Bonus](#bonus-prize) and `docs/release/bonus-writeups.md` | Draft: Best Teamwork Graph integration unless Rovo is shown live by Sun 21:00 WAT |
| Installation link for judges, created from the Forge developer console [R1] | [Links](#links) | `[OWNER]` |
| All configuration steps and integrations judges must set up [R1] | [Testing instructions](#testing-instructions-for-judges) | Draft, live checks pending |
| Demo video under five minutes, public on YouTube, showing the project working and the specifics of each bonus selected, no third-party trademarks or unlicensed music [R2][R10] | [Links](#links) | `[OWNER]` |
| Thumbnail and gallery images (Devpost default, unverified for this form) | `[OWNER]` | Gallery kit in `../film-kit/gallery/` beside the app repository: `out/thumbnail-16x9-1920x1080.png`, `out/thumbnail-3x2-1500x1000.png`, stills `out/01-question-card-1920x1080.png` to `out/08-template-jira-refusal-1920x1080.png`, and `contact-sheet.png`. Both thumbnails come from one question card; confirm the form's ratio and size limit. Stills 07 and 08 are empty captioned frames for the owner's live screenshots and are never mocked. `copy.json` and `README.md` hold the copy and the checks. |
| Final name free of Atlassian marks; "for Jira" only as descriptive text (Developer Terms 7.1) [R11] | [Name](#name-and-elevator-pitch) | Check |
| Everything in English [R5] | Whole draft | Met once the owner's final text is in English |
| End User Privacy Policy that says the operator, not Atlassian, is responsible for end-user data, who it is shared with and where it is stored [R6] | [Links](#links) | `[OWNER]`: `docs/privacy-policy-draft.md` still has open owner fields |

## Name and elevator pitch

**Name:** Containment [OWNER: confirm final product name]

**Elevator pitch (one line, 186 characters):** Totals unchanged, decision changed. When calibration evidence moves, Containment shows which lots and customers moved with it and has Jira refuse any release approved on the old numbers.

[VERIFY LIVE: "refuse" passed on staging candidate 3, 19 Dec 2026; confirm it on the judged build.] (checklist row 19) [OWNER: check the form's real tagline limit.] Alternative: "A correction can leave every total the same and still change which customers need review and which approvals still count. Containment re-checks it in Jira and refuses stale releases."

**Short version (two lines):** When a calibration fails, Containment finds every past measurement, lot and customer it touches, inside Jira. When that evidence later changes, even with every total unchanged, a Jira workflow validator refuses any release whose second-person approval was given on the old numbers.

## Category

Apps for Specialized Industries. The category asks for apps that give experts in fields such as manufacturing the context to do their best work [R4]. Containment is built for calibration and manufacturing quality teams.

## Bonus prize

Recommended selection under the decision rule in `docs/release/bonus-writeups.md`: **Best Teamwork Graph integration** unless Rovo is shown live by Sun 21:00 WAT. Teamwork Graph passed its live check on staging candidate 3, 19 Dec 2026 ("Teamwork Graph found 1 candidate that direct links did not") and its write-up goes into the form only once its gate passes on the judged build [35]. Best Agents is blocked on the owner enabling Rovo on the test site (no Rovo entry point on staging candidate 4, 19 Dec 2026); if Rovo is shown live by Sun 21:00 WAT, Best Agents becomes eligible and, if the form accepts both, both can be selected. One submission can win at most one bonus prize [R8]. MCP and Marketplace stay out of the form until their gates pass; for MCP that means the live tool and enforcement test in the release checklist [23]. [VERIFY LIVE] (checklist row 27)

## Links

- Installation link: [OWNER: private Forge installation link, generated once and never regenerated]
- Demo video: [OWNER: public YouTube URL, under 5:00]
- Privacy policy: [OWNER: public HTTPS URL]
- End-user terms: [OWNER: public HTTPS URL]
- Support contact: [OWNER: support URL or address]
- Source code (optional, not required by the rules): [OWNER: link or omit]
- Team: [OWNER: name or names as they should appear]

---

## Inspiration and the problem

Two readings in a lab get corrected. Before and after, the totals are identical: 49 results still conform, 8 now fail, 8 are indeterminate. A dashboard would show nothing. Yet one shipped customer no longer needs review, an unshipped lot now has one more result to check, and the release approval someone gave that lot was given on numbers that no longer exist. Containment is built for that moment. (Every lab, lot and customer here comes from a fictional sample.) [3][4]

A calibration lab measures things for other people: parts, batches, products that get released and shipped. Every one of those measurements leans on an instrument, and every instrument leans on a reference standard further up the chain.

Every so often a standard comes back from its own calibration out of tolerance. The "as-found" result says the standard was wrong when it arrived, and nobody knows exactly when it went wrong. That one result reaches backwards. Measurements made with it, and with every instrument adjusted against it, may no longer support the conform or fail decision someone already signed. Lots that passed may need review. Customers who received them may need to be told.

Without a tool, that look-back means tracing the chain by hand or in a spreadsheet, after the decisions it questions were made. [OWNER: add what practitioners have told you about how long this takes, only if you can attribute it.] The harder part comes later. When a reading is corrected, or the likely onset of the fault is narrowed, the answer moves again. A release approval given last week was given on evidence that no longer exists, and nothing in the workflow notices.

That last gap is what Containment is about. The interesting failure is not "a calibration failed". It is "a decision we already made is now resting on evidence that changed underneath it".

## The core idea: correcting decisions already made

Containment is not a calibration tracker. It keeps every downstream decision attached to the evidence it was made on, and reacts when that evidence changes.

The fictional sample shows why that matters. The lab corrects two readings by swapping their recorded values, GP-BAL01-03 (lot GP-26Q2) and GP-BAL01-20 (lot GP-26Q4) [6]. Afterwards the totals are exactly the same: 49 still conform, 8 now fail, 8 indeterminate [4]. A summary dashboard would show no change.

The decisions change completely:

- GP-26Q2 goes from 1 result needing review to 0, so Customer B leaves the review list and the notice drafted for B no longer matches the evidence [3][4].
- GP-26Q4 goes from 7 to 8 [3].
- The approval already given on GP-26Q4 covered the old evidence, so the gate refuses release until someone holds the lot again and a second person approves the corrected evidence [15]. Verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 19)
- Customer B's draft notice is now obsolete and is withdrawn, with both evidence revisions on record. Verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 19)

Each saved correction now opens with a one-line **Decision summary** that says exactly this: "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence." (`forge/ui/src/DecisionDelta.tsx:102-133`, rendered at `:221`; pinned by `forge/ui/test/decision-delta.test.tsx:186`). [36] [VERIFY LIVE] (checklist row 14)

This is not a one-off. Take the 23 BAL-01 readings that depend on the failed standard's June adjustment, and exchange every pair that sits in different lots: 151 exchanges. Every one keeps the same totals. 52 of them change which measurements need review, and 16 change which shipped customers need review [7]. The same reading, GP-BAL01-03, can land as fail, indeterminate or conform depending on which value it trades with [8]. Equal totals do not mean equal decisions.

Every one of those 151 exchanges can be browsed in **Lab** > **CSV import** under **Preview a reading exchange**: open the collapsed **How often do totals hide the wrong decision?** explorer and filter by **Changes shipped customers**, without saving anything [37]. [VERIFY LIVE] (checklist row 14)

The question the app is built to answer is: "The totals didn't change. Why did Jira stop the shipment?"

## What it does

Containment is a Forge app for Jira. Instruments, calibrations and lots are Jira work items, and the calculation runs on Forge.

1. **Re-checks every affected measurement.** On a failed calibration, the **Look-back** panel follows the recorded calibration chain, applies the as-found error to each measurement made since the last good check, and sorts them into still conform, now fail and indeterminate, using the recorded tolerances, guard band and uncertainty. In the fictional sample, REF-100G fails at +80 mg [1]. Of 71 recorded measurements, 65 are in scope: 49 still conform, 8 now fail and 8 are indeterminate, so 16 need review [2].
2. **Shows the consequence, not just the count.** The panel groups results by lot and separates shipped customers who may need notice from unshipped lots that should be held. In the sample, shipped customers B and C and unshipped lot GP-26Q4 need review [3][5].
3. **Holds lots and needs a second person.** An authorized user holds a lot. A different authorized person approves release, and that approval is tied to the evidence revision it was given on [34][15].
4. **Refuses stale releases in Jira itself.** A Jira workflow validator, installed on the release transitions, refuses to release a held lot unless the current evidence has a current second-person approval [15]. If the evidence changes after approval, the approval stops counting. Verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 19)
5. **Treats corrections as events in their own right.** Lab accepts a CSV of corrected readings and shows saved against proposed evidence side by side before anything is saved [20]. Notice drafts that no longer match the evidence can be withdrawn; the Jira draft keeps its text and gains a withdrawal label, and the impact record keeps both evidence revisions. Verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 19) Each saved correction opens with a one-line Decision summary. [VERIFY LIVE] (checklist row 14)
6. **Lets a team agree when the fault began.** A person can propose an onset date from a linked Jira work item, such as an asset-tag ticket, and a different person approves it. Once saved, the look-back, holds, notices and gate all use that date, and any hold or approval made before it needs renewing [11]. Where Teamwork Graph is active on the site, it widens that search. In the sample it surfaces a fictional maintenance follow-up dated 14 July that is linked to the asset-tag ticket, not to the standard, so direct links never show it. It is labelled `Teamwork Graph: two links away` and gives the same 16 to 11 preview. Graph finds are clues to weigh; only a directly linked event can be proposed as the saved onset [35]. Without Graph, the direct-link candidates show and nothing else changes. Teamwork Graph found 1 candidate that direct links did not, verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 27)
7. **Answers questions through Rovo and MCP.** A native Rovo agent and skill, and the same four tools exposed over Atlassian MCP, read the current evidence for the person asking: run a look-back, list suspect results, explain one verdict or lot, and check an instrument's recorded refusal conditions. They are read-only by design [12][13][14][19]. Observed on staging candidate 4, 19 Dec 2026: no Rovo entry point. [VERIFY LIVE] (checklist row 27)

Customer notices are Jira drafts for a person to review and send. The draft names the lot but keeps the customer name in protected Forge SQL [30]. Containment computes evidence; a qualified person decides what to do with it.

After a fixed three-line header that names the lot with the customer placeholder, each draft carries a short plain-language brief: which calibration failed and by how much, how many of the lot's measurements need attention, and what the recipient must establish before deciding what to do. The customer name still stays in protected Forge SQL.

**A second fictional sample.** Configure's **Sample** picker also offers **Sterilisation temperature chain (fictional)** beside **Mass chain v3 (recommended)**. It is a sterilisation temperature chain in degrees Celsius through the same look-back and release gate: 13 records, including the failed calibration `CAL-PRT-OCT-FAILED`, with 25 temperature readings, 21 still conform, 4 now fail, none indeterminate and 4 requiring review. It starts with no fictional technician hold. On a thermal site, Configure hides the mass-v3-only controls, and **Self-test** shows **Reference arithmetic: passed** with `Build reference matched.` [42]

**Running it again.** On the same space after the mass-v3 walkthrough, **Reset sample lab** deletes the sample's work items and measurements while customer-notice drafts stay in Jira with their text, labels and human edits; **Run guided setup**, which is for **Mass chain v3 (recommended)** only, then creates the sample again [43]. After a thermal Reset, the thermal sample stays selected and **Create sample lab** recreates it; **Reset sample lab** is needed again after recreation before selecting **Mass chain v3 (recommended)**. After a reinstall, if the Jira space still holds verified Containment sample work items with earlier-run state from the earlier installation, Create stops before any Jira write and names the count and an example item instead of adopting stale state [44].

**First open and error wording.** On the first open after install or an update, allow up to 30 seconds. The 8-second slow-load timer starts when the Look-back panel or the Lab page mounts with no data. For a still-pending ordinary load, including platform backoff, after 8 seconds with no data the status line reads `Still loading. The first open after install or an update can take up to 30 seconds.` It clears when data arrives or on a terminal error; cold storage recovery cancels it and shows the storage preparation message, with a `Retrying in` countdown while Forge SQL cools down. A rejected or malformed `panelSnapshot` or `labSnapshot` reply retries by itself, up to three attempts in total at 2 and 4 seconds apart, showing `Updating evidence…` while it waits; only those reads retry. An ordinary resolved refusal stops at once and keeps its own message, and writes or other actions are never retried. On the Look-back panel, a `Lab setup or another operation is running; retry shortly.` busy reply retries at 2, 4 and 8 seconds, up to four attempts in total; the two retry kinds share one counter. If Forge rejects a reply or returns one that is missing, malformed or does not match the action, a read shows `Forge did not return a reply. This can happen on the first open after install or an update.` and an ordinary action such as `holdLot` shows `Forge did not confirm this action. Refresh to see whether it finished before trying again.` A measurement import (**Import 2 measurements**) is handled separately: the same kind of reply shows `Measurement save could not be confirmed. Check the current lab before importing again.` and the Lab rereads itself automatically, without repeating the import. An unexpected error handled on the server shows one fixed sentence, with a fixed class name in parentheses when one is recognised, never raw host or engine text: `Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.` The app's own refusals keep their exact text. In the offline test, one cold production-configured `panelSnapshot` on the sample uses 56 SQL statements and 28 Jira requests (13 as the app, 15 as the user). [46]

**Save confirmations and recovery.** A save is confirmed only by a reply that matches what the app sent, and a write is never repeated. In **Edit lab**, a record save reads `Saved. The Look-back tab shows the updated evidence.` when the returned lab has the edited record at a new revision, or at the same revision when the starting lab and the returned lab both hold the saved values; saving unchanged or numerically equal values still reads `Saved.` and keeps the revision. **Import 2 measurements** confirms only when the returned lab contains both submitted readings with the same id, lot, instrument, timestamp and value, and the status then reads `Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.`. On the failed calibration's **Look-back**, **Draft notice** reads `Customer notice drafted for human review and sending.` and **Withdraw draft** reads `Customer notice withdrawn. The Jira draft and its edits are preserved.` only when the refreshed row shows the draft or its withdrawal. In the lot panel, **Repair hold** reads `Hold recorded for this source. Release needs second-person approval.` and **Approve release** reads `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.`; **Hold**, **Repair hold** and **Approve release** confirm only when the refreshed lot has the same lot and revision, the same source evidence hash and the resulting hold or current approval, and a hold on a source whose approval is already current reads `Saved. The refreshed lot shows the current state of this source.`. **Clear stale hold** confirms only when the refreshed lot has the same lot and revision and shows the source no longer held.

An unconfirmed reply shows `Forge did not confirm this action. Refresh to see whether it finished before trying again.`, or for a measurement import `Measurement save could not be confirmed. Check the current lab before importing again.`, with the **Check saved measurements** button. Record saves and measurement imports reread the lab by themselves, without repeating the write. On the failed calibration's **Look-back**, a failed row action adds `Refresh to check the lot. Try Hold again if needed.` for a hold or `Refresh to check the lot before trying again.` for other actions, with **Refresh Look-back**; in the lot panel the alert adds `Refresh this lot before trying again.` with **Retry**; on Configure the button reads **Reload** and rereads the settings without repeating the action. If a confirmed write's following read fails, the status reads `The change was saved, but the refreshed look-back could not be read. Refresh before relying on this lot.` on the Look-back panel, or `The change was saved, but the refreshed lot could not be read. Refresh before relying on this lot.` in the lot panel. Offline tests cover these replies and prompts [47]; the live check is in Install Test 2.

## How it is built on Forge

The judged release runs only on Forge and Jira. An earlier version used an external service; it is not part of this release [26]. [VERIFY LIVE: rows marked below are source capability until checked on the installed build; the staging receipts are listed under the verified-live section below.] (checklist row 26)

| Forge module or service | What Containment uses it for | Why this module |
| --- | --- | --- |
| `jira:issuePanel` (Look-back) [16] | The investigation on a failed Calibration: results, lots, customers, holds, approvals, notices, onset preview and impact record | The decision belongs on the work item where the failure is recorded |
| `jira:issueContext` (Instrument, Lot) [16] | Status and look-back context on instrument and lot work items | Shows a lot's hold and approval state where people release it |
| `jira:projectPage` (Lab) [16] | Edit records, import corrected CSVs, preview reading exchanges and imported cases | Records stay editable by the team, not just the admin |
| `jira:adminPage` with `useAsConfig` [16] | Configure, sample setup, release-gate install, Self-test | One place for an admin to set the space up and check it works |
| `jira:workflowValidator` [15] | Refuses release of a held lot without a current second-person approval | Enforcement lives in the Jira workflow people already use, not in a chat window |
| `rovo:agent`, `rovo:skill`, four `action` modules [12][13] | Read-only look-back, suspect results, verdict explanation and fitness refusal reasons | Lets people ask about the evidence in Rovo without giving the agent write power [VERIFY LIVE] (checklist row 27) |
| `rovo:mcp` [14] | The same four tools for authorized external MCP clients | Other agents can ask Containment before they act on a measurement [VERIFY LIVE] (checklist row 27) |
| Forge SQL [17] | Settings, records, results, holds, approvals, onset state, privacy ledger | Keeps customer names and approver identities out of broadly readable Jira properties |
| `trigger` and `scheduledTrigger` [17] | Reacts to Jira updates; reconciles every five minutes; hourly personal-data reporting | Keeps saved evidence and privacy duties current without anyone pressing a button |
| Forge Realtime [19] | A project-scoped change flag so open panels reload | Two people looking at the same lot see the same state [VERIFY LIVE] (checklist row 26) |
| Teamwork Graph (`read:graph:issue:jira`) [18][35] | Looks past the failed standard's own links for clues to when the fault began: items linked to it, its parent and that parent's other children, and items two links away, all queried as the current user. Each candidate is labelled with where it came from, and Forge re-reads it under that user's Jira access before showing it | Direct links show only what someone linked to the standard. In the sample, the graph finds a fictional maintenance follow-up two links away that direct links miss. Verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 27) |

[OWNER: delete "its parent and that parent's other children," from the Teamwork Graph row unless the live parent and child checks pass.]

The calculation engine is deterministic TypeScript shared between the panel, the Rovo actions and the tests. Results carry an evidence hash, and the calculation semantics are versioned (currently version 2) [29].

## How it meets the technology requirement

Containment turns context that already sits in Jira, the calibration chain, lots, shipments, linked work and the Teamwork Graph around them, into a release decision that Jira itself enforces [R12]. [VERIFY LIVE] (checklist row 27) [OWNER: if the Graph live gate fails, use instead: "Containment turns context that already sits in Jira, the calibration chain, lots, shipments and linked work, into a release decision that Jira itself enforces."]

The rules ask for an app built on Atlassian's Forge platform that integrates with at least one Atlassian product or platform capability [R3]. Containment:

- is a Forge app with a Forge manifest, running on the Forge Node.js runtime with Forge SQL storage [16][17];
- is built into Jira: panels, project and admin pages, a Jira workflow validator, Jira event triggers and Jira work items as the system of record [15][16][17];
- adds a native Rovo agent, a Rovo skill and four Rovo actions, and exposes those tools through Atlassian MCP [12][13][14] [VERIFY LIVE] (checklist row 27);
- reads Teamwork Graph as the current user to find onset clues that the failed standard's direct Jira links miss, each labelled with its source and re-checked against that user's Jira access [18][35] [VERIFY LIVE] (checklist row 27).

## Business impact

Who it is for: quality and calibration people in labs and manufacturers who already run their nonconformance or release work in Jira. [OWNER: name the specific persona you are pitching, for example the quality manager who signs lot release.]

What changes for them:

- **A failed calibration becomes a scoped list of decisions to revisit**, grouped by lot and customer, instead of a spreadsheet hunt.
- **Corrections stop being silent.** When a reading or onset date changes, the app shows which lots and customers moved, even when the totals did not [4][7].
- **Release follows the evidence.** Jira refuses the release transition on a held lot whose approval was given for different numbers [15]. Verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 19)
- **The record is kept.** Withdrawn notices, both evidence revisions and approvals stay attached to the work items.

In the fictional sample, a blanket review would cover 65 measurements across 4 lots and 3 shipped customers. The evidence-directed review covers 16 results in 3 lots and 2 shipped customers. After the two-reading correction the 16 stays 16, but the lots fall to 2 and the shipped customers to 1. The app says plainly that this counts review work only and does not show that anything outside the review is unaffected. See **Blanket review vs evidence-directed review** in the Impact record (`forge/ui/src/Impact.tsx:77-136`, `forge/ui/src/review-scope.ts:44-51`, pinned by `forge/test/judge-integration.test.ts:127-132` and `forge/ui/test/review-scope.test.tsx:299-303`) [38].

What this draft does not claim: no time saved, cost avoided, adoption figure or customer result. A pre-registered practitioner challenge exists to measure accuracy and time with and without Containment [25]. [OWNER: if sessions run before submission, report them in the protocol's section 9 wording only. If not, use this sentence verbatim:] "A practitioner challenge protocol was written and committed before any session; no session was run." [25]

## How the results were checked

Three separate kinds of evidence, kept apart on purpose.

**Reproducible offline (builder-written reference code).**
- A separate reference calculator in plain Node.js and a spreadsheet workbook with live formulas recompute all four sample scenarios and agree with the app's figures [21]. Both were written by the people who built the app, so they are a cross-check, not independent evidence [24].
- The same reference calculator and the engine agree row by row on the thermal sample: baseline 21 conform and 4 fail, and 25 conform with the 2 September deviation pinned as a hypothetical onset. The committed thermal artifacts verify byte for byte [42].
- The app's own reference test compares 10,721 row positions across the 151 exchanges with the reference calculator [9].
- Moving to calculation semantics version 2 preserved all 213 reference verdicts across the three original scenarios [10].
- A downloaded impact record can be checked offline: the short Node.js script `scripts/impact-verifier/verify.mjs` with no dependencies recomputes the record's SHA-256 evidence hash and confirms it matches the hash the record states, and can compare two downloaded records [39]. It is builder-written, so it shows the record is intact, not that the method is right.

**Independently validated.**
- None yet. An independent metrologist brief is written and the signed ruling is still open [22][24]. [OWNER: if a signed ruling arrives, quote every No answer and rejected feature verbatim and link the full ruling, as the brief commits to.]
- The practitioner challenge has not run (see above) [25].

**Verified live on staging (19 and 20 Dec 2026); judged-build check pending.**
Staging receipts from 19 and 20 Dec 2026 are recorded here; each still needs its judged-build live check:
- The release gate refused release of held GP-26Q4 with "Release requirements are outstanding."; guided setup reached all four steps Done; the hero walkthrough passed draft notice, approval, correction, stale-approval refusal, withdrawal, repair hold, approval and release; Teamwork Graph found 1 candidate that direct links did not. Verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 19)
- The panel loaded through "Updating evidence…" without a click, and Review containment brought Lots and customers into view. Verified on staging candidate 5, 19 Dec 2026. [VERIFY LIVE] (checklist row 26)
- The saved-onset header read "Saved-onset exercise: The 14 July onset is saved. Next action: Continue the saved-onset exercise…" Verified on staging candidate 6, 19 Dec 2026. [VERIFY LIVE] (checklist row 26)
- Adding a label and reloading during the issueUpdated trigger loaded without a lease error; the warm panel load took about 5 seconds after Jira rendered. Verified on staging candidate 7, 19 Dec 2026. [VERIFY LIVE] (checklist row 26)
- The saved-onset next action appeared once, in the header, and the panel loaded without an error or Retry. Verified on staging candidate 8, 20 Dec 2026. [VERIFY LIVE] (checklist row 26)
- The Look-back panel loaded normally with the new Jira response readers; the admin preflight and guided setup were not re-run live on this candidate. Verified on staging candidate 9, 20 Dec 2026. [VERIFY LIVE] (checklist row 26)
- Still open on the judged build and production: the fresh-install cold storage path (not yet seen live), the first open after the candidate 11 deploy with its elapsed time, slow-load line and fixed error wording (not yet seen live; the offline cold pin is 56 SQL statements and 28 Jira requests), the **Get started** link opening the Containment admin page (not yet seen live), Rovo chat (no Rovo entry point on staging candidate 4, 19 Dec 2026), MCP tools and refusal, live non-mass Case Import, the 375 px live check, an independent metrologist ruling and a practitioner session. The release checklist keeps these open [21][22][23]. [VERIFY LIVE] (checklist row 27) [40]
- Second run, thermal sample, Get started and the reinstall early stop are verified offline only: the rerun after Reset reaches four steps Done and keeps a human-edited withdrawn notice draft intact; the thermal sample creates its 13 records and resets and recreates them; Create on a reinstalled site whose space still holds verified sample work items with earlier-run state refuses with the earlier-installation message before any Jira write [42][43][44]. Their live checks are in Install Test 2 and remain open.
- First-load behavior is offline only: rejected or malformed `panelSnapshot` or `labSnapshot` replies retry by themselves up to three attempts at 2 and 4 seconds while the status reads `Updating evidence…`, an ordinary resolved refusal stops at once with its own message, writes are never retried, a busy Look-back panel lease reply retries at 2, 4 and 8 seconds up to four attempts, and the 8-second slow-load line appears for a still-pending ordinary load including platform backoff. The line clears on data, on terminal error, or when cold storage recovery replaces it with the storage preparation message, with a `Retrying in` countdown while Forge SQL cools down. If Forge rejects or malforms a reply before the app can read it, reads show `Forge did not return a reply. This can happen on the first open after install or an update.` and ordinary actions such as `holdLot` show `Forge did not confirm this action. Refresh to see whether it finished before trying again.` A measurement import (**Import 2 measurements**) is handled separately: the same kind of reply shows `Measurement save could not be confirmed. Check the current lab before importing again.` and the Lab rereads itself automatically, without repeating the import. An unexpected error handled on the server shows one fixed sentence while the app's own refusals keep their exact text. One cold production-configured `panelSnapshot` on the sample is pinned at 56 SQL statements and 28 Jira requests [46]. The live first open after the candidate 11 deploy remains open in Install Test 2.
- Save confirmation and recovery, offline only: a save or action is confirmed only by a matching reply and the write is never repeated. A record save shows `Saved. The Look-back tab shows the updated evidence.` when the returned lab has the edited record at a new revision, or at the same revision when the starting lab and the returned lab both hold the saved values, so unchanged or numerically equal values still read `Saved.` with the revision unchanged. **Import 2 measurements** confirms only when the returned lab contains both submitted readings and then reads `Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.`. On the failed calibration's **Look-back**, **Draft notice** and **Withdraw draft** confirm with `Customer notice drafted for human review and sending.` and `Customer notice withdrawn. The Jira draft and its edits are preserved.` only when the refreshed row shows the draft or its withdrawal. In the lot panel, **Repair hold** and **Approve release** confirm with `Hold recorded for this source. Release needs second-person approval.` and `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.` only when the refreshed lot has the same lot and revision, the same source evidence hash and the resulting hold or current approval; a hold on a source whose approval is already current reads `Saved. The refreshed lot shows the current state of this source.`. An unconfirmed reply shows `Forge did not confirm this action. Refresh to see whether it finished before trying again.` or, for a measurement import, `Measurement save could not be confirmed. Check the current lab before importing again.` with **Check saved measurements**; record saves and measurement imports reread the lab by themselves. A failed row action on the failed calibration's **Look-back** adds `Refresh to check the lot. Try Hold again if needed.` for a hold or `Refresh to check the lot before trying again.` for other actions, with **Refresh Look-back**; the lot panel adds `Refresh this lot before trying again.` with **Retry**; Configure shows **Reload**, which rereads settings without repeating the action. A confirmed write whose following read fails shows `The change was saved, but the refreshed look-back could not be read. Refresh before relying on this lot.` on the Look-back panel or `The change was saved, but the refreshed lot could not be read. Refresh before relying on this lot.` in the lot panel. Tests: `forge/test/reply-contract.test.ts`, `forge/ui/test/first-load.test.tsx` and `forge/test/setup-chain.test.ts` [47]. The live check remains open in Install Test 2.
- Cold reinstall, offline only: with fresh app storage, no saved settings and the retained validator, the local regression suite allows ordinary **Done** on an unheld item and refuses **Done** when Jira retains the `asfound-containment` property or the item read fails. The fixture twins have identical labels without `asfound-held`; only the held twin carries the property [41]. The comparable Jira rehearsal requires owner approval and remains open.

## Challenges

- **Equal totals hide real changes.** The obvious design was a dashboard of counts. The sample showed that a correction can leave every count alone while moving a customer off the review list and a failure into a held lot [4][7]. The design had to track identities and decisions, not counts.
- **Approval has to mean "this evidence".** Tying approval to a person was easy. Tying it to the exact evidence revision, and refusing it when that revision moves, touched holds, notices, the onset date and the validator together.
- **Onset is an assumption, not a fact.** The app treats a proposed onset date as a screening assumption that needs a second person to save, and previews it read-only before anyone commits [11].
- **Uncertainty wording.** Verdicts use a fixed guard band; the combined uncertainty is shown alongside as an advisory that never changes a verdict. Whether that is acceptable practice is one of the questions put to the independent metrologist [24].
- **Privacy in a shared tool.** Jira properties are broadly readable, so customer names, holders and approvers moved into protected Forge SQL, with an hourly personal-data reporting job [17][18].
- **Going native.** An earlier version used an external service. Moving the whole judged release onto Forge meant giving up some features, and the claims that went with them [26].

## Accomplishments

- One deterministic engine shared by the panel, Rovo, MCP and the tests, with versioned semantics and evidence hashes [10][29].
- A Jira workflow validator that refuses stale releases, installed from the app's admin page [15][20]. [VERIFY LIVE] (checklist row 19)
- A one-button guided setup that saves settings, creates the fictional sample with its hold, installs the gate and checks Jira's refusal, then a Self-test that checks 71 of 71 reference rows [20]. [VERIFY LIVE] (checklist row 9)
- A census of all 151 cross-lot exchanges among the 23 readings that depend on the June adjustment, and a spreadsheet anyone can open to re-check the numbers [7][21].
- Case import with linear unit conversion across mass, pressure, torque, length, force and electrical links, with fictional pressure and torque examples [27][28].

## What we learned

[OWNER: rewrite in your own words. Suggested points:]
- The value is in the decision trail, not in the calculation alone. The calculation is the easy half.
- Gates beat chat. People already release lots through a Jira transition; putting the check there asks nothing new of them.
- Separate "computed" from "decided" everywhere, including in the wording on screen.
- Write down what is not verified. It made every claim easier to defend.

## What's next

- Run the independent metrologist review and publish the ruling in full, whatever it says [22][24].
- Run the practitioner challenge and report every session [25].
- Import a real-format non-mass case (pressure or torque) through live Jira and record the result [27].
- Reconnect a physical bench reader. Physical acquisition is outside this release [26].
- A Marketplace listing from a separate app identity, so the judged link stays shareable [31].

## Built with

Atlassian Forge (Node.js 24 runtime [32]), Jira, Forge SQL, Forge Realtime, Rovo (agent, skill, actions), Atlassian MCP (`rovo:mcp`), Teamwork Graph, TypeScript, React [33]. [OWNER: confirm the tag list the form accepts]

## Testing instructions for judges

Use the [judge guide](judge-guide-final.md) as the final text (about 15 minutes in all):

1. Install from the private link as the site's **organization administrator** (the creator of a free Jira site has that role; the Teamwork Graph scope needs it). Configuration needs **Administer Jira** [20][35]. Use an isolated Jira software space.
2. After install, open the app's **Get started** link; it opens the Containment admin page, the **Configure** page headed `Lab settings` (pending live check on the judged build). You can also open **Manage apps** > **Containment** > **Configure** [VERIFY LIVE] (checklist row 8) (path `/jira/settings/apps/configure/<appId>/<envId>`; if the list shows a different app name, open the path directly; the **Configure** entry may still show the registered app name until the owner renames the app in the developer console; the Forge CLI app link returned 404 in the 19 Dec staging install test). Pick the space and types, keep **Step change**, choose **Post as the app** and release status **Done**, then click **Run guided setup**. It saves settings, creates the fictional sample with its fictional hold on GP-26Q4, installs the release gate and checks Jira's refusal on the held lot [20]. All four setup steps reached Done and the walkthrough was verified on staging candidate 3, 19 Dec 2026; re-check on the judged build. [VERIFY LIVE] (checklist row 9)
3. Open the failed calibration's **Look-back**: 71 measurements, 65 in scope, 49 conforming / 8 failing / 8 indeterminate, 16 needing review, customers B and C [2][3].
4. Draft Customer B's notice from GP-26Q2 and leave it unsent; approve GP-26Q4 as the second person and leave it unreleased; then import the corrected export in **Edit lab** > **CSV import**: **Load corrected export**, **Preview import**, **Import 2 measurements**. After **Preview import** the verdict line reads "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8." Totals stay 49 / 8 / 8 with 16 needing review; Customer B leaves review, Customer C stays, GP-26Q2 goes from 1 to 0 and GP-26Q4 goes from 7 to 8 [3][4].
5. Try the release transition on GP-26Q4: Jira refuses because the approval covers the earlier evidence. Withdraw B's draft, repair the hold, approve again, and release [15]. Verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 19)
6. Preview 14 July in **Measurement timeline** > **Linked onset candidates**; with Teamwork Graph active, the item labelled `Teamwork Graph: two links away` sits under the line `Jira links read. Teamwork Graph found 1 candidate that direct links did not.` and previews review falling from 16 to 11 (54 conforming, 4 failing, 7 indeterminate). Choose **Clear preview** to return to 49 / 8 / 8 and 16 [35]. The Graph clue and reference counts were verified on staging candidate 3, 19 Dec 2026. [VERIFY LIVE] (checklist row 27)
7. Optional: ask the **Containment look-back** Rovo agent about the failed calibration; enable MCP tools in Connected apps. Observed on staging candidate 4, 19 Dec 2026: no Rovo entry point. [VERIFY LIVE] (checklist row 27)

On the first open after install, wait up to 30 seconds: the 8-second timer starts when the Look-back panel or the Lab page mounts with no data. For a still-pending ordinary load, including platform backoff, after 8 seconds without data the status line reads `Still loading. The first open after install or an update can take up to 30 seconds.` It clears when data arrives or on a terminal error; cold storage recovery cancels it and shows the storage preparation message, with a `Retrying in` countdown while Forge SQL cools down. A rejected or malformed `panelSnapshot` or `labSnapshot` reply retries by itself, up to three attempts in total at 2 and 4 seconds apart, showing `Updating evidence…` while it waits; only those reads retry. An ordinary resolved refusal stops at once and keeps its own message, and writes or other actions are never retried. On the Look-back panel, a `Lab setup or another operation is running; retry shortly.` busy reply retries at 2, 4 and 8 seconds, up to four attempts in total; the two retry kinds share one counter. If Forge rejects a reply or returns one that is missing, malformed or does not match the action, a read shows `Forge did not return a reply. This can happen on the first open after install or an update.` and an ordinary action such as `holdLot` shows `Forge did not confirm this action. Refresh to see whether it finished before trying again.` A measurement import (**Import 2 measurements**) is handled separately: the same kind of reply shows `Measurement save could not be confirmed. Check the current lab before importing again.` and the Lab rereads itself automatically, without repeating the import. An unexpected error handled on the server shows one fixed sentence, with a fixed class name in parentheses when one is recognised, never raw host or engine text: `Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.` The app's own refusals keep their exact text. [46]

**Save confirmations.** A save or action is confirmed only when the reply matches what the app sent, and an unconfirmed write is never repeated. A same-value record save still shows `Saved. The Look-back tab shows the updated evidence.` with the revision unchanged. After **Import 2 measurements** the status reads `Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.`. **Repair hold** and **Approve release** in the lot panel confirm only from the refreshed lot, which must show the same lot and revision, the same source evidence hash and the resulting hold or current approval; they read `Hold recorded for this source. Release needs second-person approval.` and `Second-person approval recorded for this source. Release needs current approval of every outstanding cause.`. A rejected, missing, malformed or non-matching reply shows `Forge did not confirm this action. Refresh to see whether it finished before trying again.` or, for a measurement import, `Measurement save could not be confirmed. Check the current lab before importing again.`; record saves and measurement imports reread the lab by themselves. The failed calibration's **Look-back** alert adds `Refresh to check the lot. Try Hold again if needed.` for a hold or `Refresh to check the lot before trying again.` for other actions, with **Refresh Look-back**; the lot panel alert adds `Refresh this lot before trying again.` with **Retry**; Configure shows **Reload**, which rereads settings without repeating the action. If a confirmed write's following read fails, the status reads `The change was saved, but the refreshed look-back could not be read. Refresh before relying on this lot.` on the Look-back panel or `The change was saved, but the refreshed lot could not be read. Refresh before relying on this lot.` in the lot panel. [47]

If **Self-test** shows `Workflow protection is unverified. Run guided setup (install) again to record the release status ids.`, click **Run guided setup** again and rerun **Self-test**. For a second run in the isolated sample space, open **Reset sample lab**, type `RESET`, click **Reset sample lab** and wait for `Sample lab reset. Settings retained.`, then click **Run guided setup** again (**Mass chain v3 (recommended)** only). Customer-notice drafts, including human edits and withdrawn drafts, stay in Jira. After a reinstall where the space still holds verified Containment sample work items from an earlier installation and at least one carries earlier-run state, **Run guided setup** stops after **Save settings** with `This space holds Containment sample work items from an earlier installation (<count>, for example <KEY>). Delete them or choose an empty software space, then run guided setup again.`; delete the verified items counted by that alert or choose an empty software space, then run guided setup again. When no verified earlier item carries earlier-run state and unverified sample-labeled items remain, the alert instead asks you to inspect them in Jira or choose another space.

For a second fictional sample, on a fresh site select the space and required fields and click **Save settings** first; use an empty configured sample space, or reset the disposable sample before selecting thermal. Then choose **Sterilisation temperature chain (fictional)** in the **Sample** picker under **Sample lab** and click **Create sample lab** instead of **Run guided setup**, which is for **Mass chain v3 (recommended)** only. The Look-back on `CAL-PRT-OCT-FAILED` shows 25 readings: 21 still conform, 4 now fail, none indeterminate, 4 requiring review. Configure hides the mass-v3-only controls on that sample, and **Self-test** shows **Reference arithmetic: passed** with `Build reference matched.`

One judge can complete the walkthrough alone: the fictional technician places the sample hold, so the judge is the second person [34].

## How this maps to the judging criteria

| Criterion [R9] | Where the draft makes the case |
| --- | --- |
| Technological Implementation | Validator, evidence-revision approvals, shared engine, Forge SQL privacy design, 151-exchange cross-check |
| Design | One guided setup, Look-back panel on the work item, side-by-side correction preview, plain-English openers |
| Potential Impact | Named audience, a specific failure (stale approvals after a correction), no invented figures |
| Innovation | Correcting decisions already made, not tracking calibration dates |
| Presentation | One question carried through the video: totals unchanged, shipment stopped [OWNER: video] |

---

## Sources

**Pinning note.** These citations are pinned to commit `b452961`, the merged lane head on 20 Dec 2026, which adds the reply contract (one typed decoder for every Custom UI action, saves confirmed only on a matching reply, same-value saves still showing Saved) and lot confirmation (Repair hold and Approve release confirmed from the refreshed lot) on top of the first-load lane, thermal sample, second-run checks, thermal Reset fix, Get started admin page, Decision summary, exchange explorer, Impact review-scope view, offline Impact verifier and Containment rename. Re-pin every citation to the final release head, and re-check each line, before anything is pasted into the form.

App repository, at commit `b452961`:

1. `docs/numbers.md:21-23`: failed standard REF-100G, failed calibration 2026-11-18T09:00Z, as-found error 80 mg.
2. `docs/numbers.md:33-39`: 71 measurements, 65 in scope, baseline 49 / 8 / 8 with 16 requiring review; saved 14 July onset 54 / 4 / 7 with 11.
3. `docs/numbers.md:41-44`: GP-26Q2 review 1 to 0, GP-26Q4 7 to 8, shipped customers B, C to C.
4. `docs/numbers.md:47-48`: corrected export leaves verdict totals unchanged; Customer B leaves; one more GP-26Q4 measurement requires review.
5. `docs/numbers.md:76-81`: lots, customers and shipment status.
6. `docs/numbers.md:94-97`: the two corrected readings and their values.
7. `docs/validation/swap-experiment.md:3`, `:7` and `:26`: the 23 June-adjustment BAL-01 readings; 151 cross-lot exchanges, 151 keep totals, 52 change flagged measurements, 16 change shipped customers.
8. `docs/validation/swap-experiment.md:42-44`: GP-BAL01-03 becomes fail, indeterminate or conform depending on the exchange.
9. `docs/validation/swap-experiment.md:17`: the Forge reference test compares 10,721 row positions.
10. `docs/numbers.md:53`: calculation semantics version 2 preserves all 213 reference verdicts across the three scenarios.
11. `docs/numbers.md:101-105`: onset proposed by one person, approved by another; review falls 16 to 11; earlier holds and approvals need renewing; the judge is the second person.
12. `forge/manifest.yml:22-47`: `rovo:agent` with four actions and the `rovo:skill`.
13. `forge/manifest.yml:48-122`: the four `action` modules, each `actionVerb: GET`.
14. `forge/manifest.yml:14-21`: `rovo:mcp` exposing the four tools.
15. `forge/manifest.yml:123-130`: `jira:workflowValidator`, "Requires second-person approval of the current evidence ... before a held lot can be released."
16. `forge/manifest.yml:131-192`: issue panel, issue context, project page, admin page with `useAsConfig` and `useAsGetStarted`.
17. `forge/manifest.yml:215-229`: Jira update trigger, five-minute reconcile, hourly privacy report, Forge SQL.
18. `forge/manifest.yml:250-251`: `read:graph:issue:jira` and `report:personal-data` scopes.
19. `docs/data-flows.md:17`, `:18`, `:20`, `:21`: Teamwork Graph queried as the user and checked against Jira access; Realtime change flag; workflow enforcement; native Rovo and MCP use four read-only actions.
20. `docs/release/judge-guide.md:84` and `:91-95`: installer roles; the four steps of Run guided setup; Self-test 71 of 71; in-memory and CSV correction previews; draft withdrawal and impact record.
21. `docs/release/checklist.md:9-13`: oracle, graphics and census, unit conversion and notice check ticked as offline, author-run items only.
22. `docs/release/checklist.md:30`: G3 signed metrologist verdict, practitioner runs and live unseen-case import remain open.
23. `docs/release/checklist.md:31`: G4 MCP live proof and "Gate the bonus ... on the observed result".
24. `docs/validation/metrologist-brief.md:19-20` and `:29-33`: reference calculator and oracle written by the builders, "treat neither as independent evidence"; Q8 guard-band question.
25. `docs/validation/practitioner-challenge.md:9`, `:113`, `:140`: 8 to 10 practitioners planned; no-session wording.
26. `docs/release/remote-keep-or-remove.md:3` and `:18`: native-only decision of 15 December 2026; physical acquisition out of release claims.
27. `docs/release/checklist.md:11-12`: linear unit conversion across mass, pressure, torque, length, force and electrical; live non-mass import still open.
28. `docs/release/judge-guide.md:109`: fictional pressure and torque case examples.
29. `shared/engine.ts:250`: `CALCULATION_SEMANTICS_VERSION = 2`.
30. `docs/release/judge-guide.md:92`: the notice draft names the lot; the customer name stays in protected Forge SQL.
31. `docs/release/checklist.md:51`: judge build stays link-shared and unlicensed; Marketplace uses a separate identity.
32. `forge/manifest.yml:3`: `nodejs24.x` runtime.
33. `forge/package.json:24`: `react` 18.3.1.
34. `docs/release/judge-guide.md:85` and `:93`: fictional hold on GP-26Q4 placed by the fictional technician; the judge approves as the second person.
35. Teamwork Graph change: `docs/release/judge-guide.md:84` and `:103` (organization administrator install; the Graph-only two-hop clue, its label, the same 16 to 11 preview, no onset proposal); `docs/data-flows.md:17` (query shapes as the user, Jira re-read); `forge/ui/src/Panel.tsx:116-121` (source labels) and `:388-394` (proposal offered only for direct Jira-link events).
36. Decision summary: `forge/ui/src/DecisionDelta.tsx:102-133` and `:221` (`Decision summary`); `forge/ui/test/decision-delta.test.tsx:181-186` pins the sample headline. `forge/ui/src/Reversal.tsx:293` (`What the correction changed`).
37. Exchange explorer: `forge/ui/src/Amendment.tsx:905-921` (filters including `Changes shipped customers`), `:944-1136` (`SwapAtlas`), and `:1010` (the collapsed heading `How often do totals hide the wrong decision?`).
38. Review scope: `forge/ui/src/Impact.tsx:77-136` (`ReviewScopeComparison`), `forge/ui/src/review-scope.ts:44-51` (`reviewScope`), `forge/test/judge-integration.test.ts:127-132` (`SCOPE_BLANKET`, `SCOPE_BASELINE`, `SCOPE_CORRECTED`), and `forge/ui/test/review-scope.test.tsx:299-303`. Evidence: the engine computes 65 / 4 lots / 3 shipped customers for blanket review and 16 / 3 / 2 before, 16 / 2 / 1 after the correction.
39. Impact verifier: `scripts/impact-verifier/verify.mjs:22-35` (canonical JSON and SHA-256) and `scripts/impact-verifier/USAGE.md:4-25` and `:34-45` (no packages or network; check one record or compare two). Test: `scripts/impact-verifier/verify.test.mjs`.
40. Staging receipts, 19 and 20 Dec 2026: `docs/release/judge-guide.md:38` (staging evidence: candidates 3 to 9, the pending Get started check and the pending first-open check), `docs/release/judge-guide.md:45` (candidate 5: `Updating evidence…`), `:60` (candidate 4: no Rovo entry point), and the staged receipts listed above.
41. `forge/test/release-regression.test.ts:1182-1269` and `forge/src/containment.ts:2448-2459`: offline cold-reinstall comparison of the unheld item, retained hold property and failed item read.
42. Thermal sample: `shared/sample-lab.ts:623` (`Sterilisation temperature chain (fictional)`), `:646` (`CAL-PRT-OCT-FAILED`); `docs/numbers.md:129-177` (inputs and results); `docs/validation/expected-thermal.md`; `forge/test/thermal-reference.test.ts` (committed artifacts, reference and engine agreement, pinned counts) and `forge/test/thermal-journey.test.ts` (13 records, look-back counts, human hold and gate); `forge/test/admin-ui.test.ts:3083-3271` (Configure hides mass-v3 controls, `Reference arithmetic: passed` with `Build reference matched.`, no mass-v3 wording, Workflow protection points to Install release gate, thermal Reset keeps thermal selected). `docs/release/judge-guide.md:26-34` copies the same figures.
43. Second run: `forge/test/setup-chain.test.ts:3265-3328` (Reset keeps the human-edited withdrawn notice draft and guided setup reaches four Done steps again), `:3559-3606` and `:3608-3695` (pending notice and three notice revisions survive Reset and rerun); `docs/w10-second-run.md`.
44. Reinstall early stop: `forge/src/service.ts:1095-1098` and `:1512-1546` (`earlierSampleRefusal` counter, trigger and messages) and `:1548-1668` (classification into notice, verified stateful or stateless record, verified event and unverified); `forge/test/setup-chain.test.ts:3330-3557` (reinstall after a hero run or setup only stops after Save settings with the earlier-installation message and zero writes), `:3835-4008` and `:4010-4280` (positive triggers, plain records allowed, and inspection-only and mixed cases for unverified items).
45. Get started: `forge/manifest.yml:192` (`useAsGetStarted: true` on the `jira:adminPage` titled `Containment` at `:185-192`); `docs/release/judge-guide.md:8` and `:38` mark the link as pending a live check.
46. First load: `docs/w10-first-load.md` (design note: fixed sentences, automatic read retry, slow-load line, offline cold-load pin); `forge/ui/src/App.tsx:247-251` (8-second slow-load line), `:554-589` (platform read retry for `panelSnapshot` and `labSnapshot`, three attempts in total at 2 and 4 seconds); `forge/ui/src/platform-reply.ts:9-12` (fixed read and write sentences); `forge/src/reply-sanitizer.ts:65-78` (`FIXED_REPLY_SENTENCE` and fixed-label `UnexpectedReplyError`); `forge/test/error-surface.test.ts:778-800` (cold `panelSnapshot` pin at 56 SQL statements and 28 Jira requests: 13 as the app, 15 as the user) and `:807-854` (authorization reads: panel issue first, then waves of 6 and 4); `forge/ui/test/first-load.test.tsx` (retry limits, writes not retried, slow-load line, fixed sentences).
47. Reply contract and lot confirmation: `forge/ui/src/platform-reply.ts:26-61` (`replyError`, `decodeReply`, `lotReceipt`), `forge/ui/src/bridge.ts:28-64` (validated invoke with read and write classification), `forge/ui/src/reply-shapes.ts`, `forge/ui/src/case-replies.ts`, `forge/ui/src/lab-replies.ts` and `forge/ui/src/admin-replies.ts` (typed contracts per resolver action), `forge/ui/src/App.tsx:787-860` (record and measurement confirmation, same-value saves, unconfirmed guidance), `:861-1069` (containment and lot panel confirmation from the refreshed lot), `forge/static/admin.ts:596-626` (Configure **Reload** after an unconfirmed reply); tests `forge/test/reply-contract.test.ts:7-32` (every registered Custom UI action has a decoder), `forge/ui/test/first-load.test.tsx:793-1275` (matching receipts, same-value saves, corrected import readings, unchanged or old receipts, matching readback), `forge/test/setup-chain.test.ts:2743-2905` (mass-v3 and thermal lot confirmation from the refreshed lot, then guarded release to Done).

Rules (planning folder beside the app repository, `research/`):

- R1. `research/01-ground-truth.md:137`: installation link and all configuration instructions.
- R2. `research/01-ground-truth.md:138`: video under five minutes, public on YouTube, no unlicensed trademarks or music.
- R3. `research/01-ground-truth.md:73` and `:139`: Forge plus one Atlassian product or capability; text description and technology explanation.
- R4. `research/01-ground-truth.md:83` and `:140`: Specialized Industries category text; category and bonus selections with write-ups.
- R5. `research/01-ground-truth.md:141`: English.
- R6. `research/08-rules-and-grand-prize-audit.md:54`: End User Privacy Policy under Developer Terms 9.5.
- R7. `research/08-rules-and-grand-prize-audit.md:178` and `:187`: multi-bonus behaviour and form fields not verified.
- R8. `research/01-ground-truth.md:117`: one grand prize and one bonus prize per submission.
- R9. `research/01-ground-truth.md:125-129`: the five equally weighted judging criteria.
- R10. `research/08-raw/main-session-reads-2026-12-01.md:10`: the video shows any relevant bonus prize specifics.
- R11. `research/08-rules-and-grand-prize-audit.md:55`: Developer Terms 7.1 on Atlassian marks in names and domains.
- R12. `research/01-ground-truth.md:71-72`: the challenge theme, using Atlassian context to help teams ship with confidence.
