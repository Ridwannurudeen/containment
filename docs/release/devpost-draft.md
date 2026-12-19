# Devpost submission draft (for owner review)

**Status.** Draft only. Nothing here has been entered into the Devpost form or submitted. Written against commit `025e5b4`. Before anything is pasted into the form, the owner rewrites it in his own voice, fills every `[OWNER: ...]` slot, and confirms every `[VERIFY LIVE]` item on the exact installed build. Bracketed numbers such as [3] point to the source list at the end; each source was checked at the line given.

All lab, instrument, lot and customer names in this draft come from the fictional `mass-v3` sample. None of them is a real organisation or real data.

## What the form needs

The rules list these items. The form itself has not been opened, so its exact fields, any character limits, and whether it accepts more than one bonus are still unknown [R7].

| Required item | Where it is in this draft | State |
| --- | --- | --- |
| Project name | [Name](#name-and-elevator-pitch) | Ready for owner edit |
| Text description of features and functionality [R3] | [What it does](#what-it-does) and the story sections | Draft |
| How the project meets the main technology requirement [R3] | [How it meets the technology requirement](#how-it-meets-the-technology-requirement) | Draft |
| Category [R4] | [Category](#category) | Draft: Apps for Specialized Industries |
| Bonus prize selection and write-up [R4] | [Bonus](#bonus-prize) and `docs/release/bonus-writeups.md` | Draft: Best Agents, gated |
| Installation link for judges, created from the Forge developer console [R1] | [Links](#links) | `[OWNER]` |
| All configuration steps and integrations judges must set up [R1] | [Testing instructions](#testing-instructions-for-judges) | Draft, steps marked `[VERIFY LIVE]` |
| Demo video under five minutes, public on YouTube, showing the project working and the specifics of each bonus selected, no third-party trademarks or unlicensed music [R2][R10] | [Links](#links) | `[OWNER]` |
| Thumbnail and gallery images (Devpost default, unverified for this form) | `[OWNER]` | Use the hero ledger and swap-census graphics (`docs/validation/*.svg`) rendered to PNG |
| Final name free of Atlassian marks; "for Jira" only as descriptive text (Developer Terms 7.1) [R11] | [Name](#name-and-elevator-pitch) | Check |
| Everything in English [R5] | Whole draft | Met once the owner's final text is in English |
| End User Privacy Policy that says the operator, not Atlassian, is responsible for end-user data, who it is shared with and where it is stored [R6] | [Links](#links) | `[OWNER]`: `docs/privacy-policy-draft.md` still has open owner fields |

## Name and elevator pitch

**Name:** As-Found [OWNER: confirm final product name]

**Elevator pitch (one line, 183 characters):** Totals unchanged, decision changed. When calibration evidence moves, As-Found shows which lots and customers moved with it and has Jira refuse any release approved on the old numbers.

[VERIFY LIVE: "refuse" stays gated until the validator refusal is recorded on the judged build.] [OWNER: check the form's real tagline limit.] Alternative: "A correction can leave every total the same and still change which customers need review and which approvals still count. As-Found re-checks it in Jira and refuses stale releases."

**Short version (two lines):** When a calibration fails, As-Found finds every past measurement, lot and customer it touches, inside Jira. When that evidence later changes, even with every total unchanged, a Jira workflow validator refuses any release whose second-person approval was given on the old numbers.

## Category

Apps for Specialized Industries. The category asks for apps that give experts in fields such as manufacturing the context to do their best work [R4]. As-Found is built for calibration and manufacturing quality teams.

## Bonus prize

Recommended selection: **Best Agents**, subject to the inclusion gate in `docs/release/bonus-writeups.md`. One submission can win at most one bonus prize [R8]. Teamwork Graph is kept (owner decision, 19 December 2026). Its write-up is ready and goes into the form only once its live gate passes. MCP and Marketplace stay out of the form until their gates pass; for MCP that means the live tool and enforcement test in the release checklist [23].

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

Two readings in a lab get corrected. Before and after, the totals are identical: 49 results still conform, 8 now fail, 8 are indeterminate. A dashboard would show nothing. Yet one shipped customer no longer needs review, an unshipped lot now has one more result to check, and the release approval someone gave that lot was given on numbers that no longer exist. As-Found is built for that moment. (Every lab, lot and customer here comes from a fictional sample.) [3][4]

A calibration lab measures things for other people: parts, batches, products that get released and shipped. Every one of those measurements leans on an instrument, and every instrument leans on a reference standard further up the chain.

Every so often a standard comes back from its own calibration out of tolerance. The "as-found" result says the standard was wrong when it arrived, and nobody knows exactly when it went wrong. That one result reaches backwards. Measurements made with it, and with every instrument adjusted against it, may no longer support the conform or fail decision someone already signed. Lots that passed may need review. Customers who received them may need to be told.

Without a tool, that look-back means tracing the chain by hand or in a spreadsheet, after the decisions it questions were made. [OWNER: add what practitioners have told you about how long this takes, only if you can attribute it.] The harder part comes later. When a reading is corrected, or the likely onset of the fault is narrowed, the answer moves again. A release approval given last week was given on evidence that no longer exists, and nothing in the workflow notices.

That last gap is what As-Found is about. The interesting failure is not "a calibration failed". It is "a decision we already made is now resting on evidence that changed underneath it".

## The core idea: correcting decisions already made

As-Found is not a calibration tracker. It keeps every downstream decision attached to the evidence it was made on, and reacts when that evidence changes.

The fictional sample shows why that matters. The lab corrects two readings by swapping their recorded values, GP-BAL01-03 (lot GP-26Q2) and GP-BAL01-20 (lot GP-26Q4) [6]. Afterwards the totals are exactly the same: 49 still conform, 8 now fail, 8 indeterminate [4]. A summary dashboard would show no change.

The decisions change completely:

- GP-26Q2 goes from 1 result needing review to 0, so Customer B leaves the review list and the notice drafted for B no longer matches the evidence [3][4].
- GP-26Q4 goes from 7 to 8 [3].
- The approval already given on GP-26Q4 covered the old evidence, so the gate refuses release until someone holds the lot again and a second person approves the corrected evidence [15]. [VERIFY LIVE]
- Customer B's draft notice is now obsolete and is withdrawn, with both evidence revisions on record. [VERIFY LIVE]

[DEPENDS: decision-delta merged] Each saved correction now opens with a one-line **Decision summary** that says exactly this: [OWNER: paste the merged build's headline for the sample correction]. [VERIFY LIVE]

This is not a one-off. Take the 23 BAL-01 readings that depend on the failed standard's June adjustment, and exchange every pair that sits in different lots: 151 exchanges. Every one keeps the same totals. 52 of them change which measurements need review, and 16 change which shipped customers need review [7]. The same reading, GP-BAL01-03, can land as fail, indeterminate or conform depending on which value it trades with [8]. Equal totals do not mean equal decisions.

[DEPENDS: swap-atlas merged] Every one of those 151 exchanges can be browsed in **Lab > CSV import**, next to the exchange preview, without saving anything. [VERIFY LIVE]

The question the app is built to answer is: "The totals didn't change. Why did Jira stop the shipment?"

## What it does

As-Found is a Forge app for Jira. Instruments, calibrations and lots are Jira work items, and the calculation runs on Forge.

1. **Re-checks every affected measurement.** On a failed calibration, the **Look-back** panel follows the recorded calibration chain, applies the as-found error to each measurement made since the last good check, and sorts them into still conform, now fail and indeterminate, using the recorded tolerances, guard band and uncertainty. In the fictional sample, REF-100G fails at +80 mg [1]. Of 71 recorded measurements, 65 are in scope: 49 still conform, 8 now fail and 8 are indeterminate, so 16 need review [2].
2. **Shows the consequence, not just the count.** The panel groups results by lot and separates shipped customers who may need notice from unshipped lots that should be held. In the sample, shipped customers B and C and unshipped lot GP-26Q4 need review [3][5].
3. **Holds lots and needs a second person.** An authorized user holds a lot. A different authorized person approves release, and that approval is tied to the evidence revision it was given on [34][15].
4. **Refuses stale releases in Jira itself.** A Jira workflow validator, installed on the release transitions, refuses to release a held lot unless the current evidence has a current second-person approval [15]. If the evidence changes after approval, the approval stops counting. [VERIFY LIVE]
5. **Treats corrections as events in their own right.** Lab accepts a CSV of corrected readings and shows saved against proposed evidence side by side before anything is saved [20]. Notice drafts that no longer match the evidence can be withdrawn; the Jira draft keeps its text and gains a withdrawal label, and the impact record keeps both evidence revisions. [VERIFY LIVE] [DEPENDS: decision-delta merged] Each saved correction opens with a one-line Decision summary. [VERIFY LIVE]
6. **Lets a team agree when the fault began.** A person can propose an onset date from a linked Jira work item, such as an asset-tag ticket, and a different person approves it. Once saved, the look-back, holds, notices and gate all use that date, and any hold or approval made before it needs renewing [11]. [DEPENDS: graph-value merged] Where Teamwork Graph is active on the site, it widens that search. In the sample it surfaces a fictional maintenance follow-up dated 14 July that is linked to the asset-tag ticket, not to the standard, so direct links never show it. It is labelled `Teamwork Graph: two links away` and gives the same 16 to 11 preview. Graph finds are clues to weigh; only a directly linked event can be proposed as the saved onset [35]. Without Graph, the direct-link candidates show and nothing else changes. [VERIFY LIVE]
7. **Answers questions through Rovo and MCP.** A native Rovo agent and skill, and the same four tools exposed over Atlassian MCP, read the current evidence for the person asking: run a look-back, list suspect results, explain one verdict or lot, and check an instrument's recorded refusal conditions. They are read-only by design [12][13][14][19]. [VERIFY LIVE]

Customer notices are Jira drafts for a person to review and send. The draft names the lot but keeps the customer name in protected Forge SQL [30]. As-Found computes evidence; a qualified person decides what to do with it.

[DEPENDS: notice-brief merged] Each draft opens with a short plain-language brief: which calibration failed and by how much, how many of the lot's measurements need attention, and what the recipient must establish before deciding what to do. The customer name still stays in protected Forge SQL.

## How it is built on Forge

The judged release runs only on Forge and Jira. An earlier version used an external service; it is not part of this release [26]. [VERIFY LIVE: rows marked below are source capability until checked on the installed build.]

| Forge module or service | What As-Found uses it for | Why this module |
| --- | --- | --- |
| `jira:issuePanel` (Look-back) [16] | The investigation on a failed Calibration: results, lots, customers, holds, approvals, notices, onset preview and impact record | The decision belongs on the work item where the failure is recorded |
| `jira:issueContext` (Instrument, Lot) [16] | Status and look-back context on instrument and lot work items | Shows a lot's hold and approval state where people release it |
| `jira:projectPage` (Lab) [16] | Edit records, import corrected CSVs, preview reading exchanges and imported cases | Records stay editable by the team, not just the admin |
| `jira:adminPage` with `useAsConfig` [16] | Configure, sample setup, release-gate install, Self-test | One place for an admin to set the space up and check it works |
| `jira:workflowValidator` [15] | Refuses release of a held lot without a current second-person approval | Enforcement lives in the Jira workflow people already use, not in a chat window |
| `rovo:agent`, `rovo:skill`, four `action` modules [12][13] | Read-only look-back, suspect results, verdict explanation and fitness refusal reasons | Lets people ask about the evidence in Rovo without giving the agent write power [VERIFY LIVE] |
| `rovo:mcp` [14] | The same four tools for authorized external MCP clients | Other agents can ask As-Found before they act on a measurement [VERIFY LIVE] |
| Forge SQL [17] | Settings, records, results, holds, approvals, onset state, privacy ledger | Keeps customer names and approver identities out of broadly readable Jira properties |
| `trigger` and `scheduledTrigger` [17] | Reacts to Jira updates; reconciles every five minutes; hourly personal-data reporting | Keeps saved evidence and privacy duties current without anyone pressing a button |
| Forge Realtime [19] | A project-scoped change flag so open panels reload | Two people looking at the same lot see the same state [VERIFY LIVE] |
| Teamwork Graph (`read:graph:issue:jira`) [18][35] [DEPENDS: graph-value merged] | Looks past the failed standard's own links for clues to when the fault began: items linked to it, its parent and that parent's other children, and items two links away, all queried as the current user. Each candidate is labelled with where it came from, and Forge re-reads it under that user's Jira access before showing it | Direct links show only what someone linked to the standard. In the sample, the graph finds a fictional maintenance follow-up two links away that direct links miss [VERIFY LIVE] |

[OWNER: delete "its parent and that parent's other children," from the Teamwork Graph row unless the live parent and child checks pass.]

The calculation engine is deterministic TypeScript shared between the panel, the Rovo actions and the tests. Results carry an evidence hash, and the calculation semantics are versioned (currently version 2) [29].

## How it meets the technology requirement

As-Found turns context that already sits in Jira, the calibration chain, lots, shipments, linked work and the Teamwork Graph around them, into a release decision that Jira itself enforces [R12]. [VERIFY LIVE] [OWNER: if the Graph live gate fails, use instead: "As-Found turns context that already sits in Jira, the calibration chain, lots, shipments and linked work, into a release decision that Jira itself enforces."]

The rules ask for an app built on Atlassian's Forge platform that integrates with at least one Atlassian product or platform capability [R3]. As-Found:

- is a Forge app with a Forge manifest, running on the Forge Node.js runtime with Forge SQL storage [16][17];
- is built into Jira: panels, project and admin pages, a Jira workflow validator, Jira event triggers and Jira work items as the system of record [15][16][17];
- adds a native Rovo agent, a Rovo skill and four Rovo actions, and exposes those tools through Atlassian MCP [12][13][14] [VERIFY LIVE];
- reads Teamwork Graph as the current user to find onset clues that the failed standard's direct Jira links miss, each labelled with its source and re-checked against that user's Jira access [18][35] [VERIFY LIVE]. [DEPENDS: graph-value merged]

## Business impact

Who it is for: quality and calibration people in labs and manufacturers who already run their nonconformance or release work in Jira. [OWNER: name the specific persona you are pitching, for example the quality manager who signs lot release.]

What changes for them:

- **A failed calibration becomes a scoped list of decisions to revisit**, grouped by lot and customer, instead of a spreadsheet hunt.
- **Corrections stop being silent.** When a reading or onset date changes, the app shows which lots and customers moved, even when the totals did not [4][7].
- **Release follows the evidence.** Jira refuses the release transition on a held lot whose approval was given for different numbers [15]. [VERIFY LIVE]
- **The record is kept.** Withdrawn notices, both evidence revisions and approvals stay attached to the work items.

[DEPENDS: impact-baseline merged] In the fictional sample, a blanket review would cover 65 measurements across 4 lots and 3 shipped customers. The evidence-directed review covers 16 results in 3 lots and 2 shipped customers. After the two-reading correction the 16 stays 16, but the lots fall to 2 and the shipped customers to 1. The app says plainly that this counts review work only and does not show that anything outside the review is unaffected. [OWNER: cite the merged impact view and review-scope source at the final head; do not turn this into time or money.]

What this draft does not claim: no time saved, cost avoided, adoption figure or customer result. A pre-registered practitioner challenge exists to measure accuracy and time with and without As-Found [25]. [OWNER: if sessions run before submission, report them in the protocol's section 9 wording only. If not, use this sentence verbatim:] "A practitioner challenge protocol was written and committed before any session; no session was run." [25]

## How the results were checked

Three separate kinds of evidence, kept apart on purpose.

**Reproducible offline (builder-written reference code).**
- A separate reference calculator in plain Node.js and a spreadsheet workbook with live formulas recompute all four sample scenarios and agree with the app's figures [21]. Both were written by the people who built the app, so they are a cross-check, not independent evidence [24].
- The app's own reference test compares 10,721 row positions across the 151 exchanges with the reference calculator [9].
- Moving to calculation semantics version 2 preserved all 213 reference verdicts across the three original scenarios [10].
- [DEPENDS: impact-verifier merged] A downloaded impact record can be checked offline: a short Node.js script with no dependencies recomputes the record's SHA-256 evidence hash and confirms it matches the hash the record states. It is builder-written, so it shows the record is intact, not that the method is right.

**Independently validated.**
- None yet. An independent metrologist brief is written and the signed ruling is still open [22][24]. [OWNER: if a signed ruling arrives, quote every No answer and rejected feature verbatim and link the full ruling, as the brief commits to.]
- The practitioner challenge has not run (see above) [25].

**Verified live on the judged build.**
- [OWNER: fill from staging and production receipts. As of `025e5b4`, the release checklist ticks only offline items [21]; the Jira refusal, stale-approval refusal, Rovo chat, MCP and Teamwork Graph checks are open.] [VERIFY LIVE]

## Challenges

- **Equal totals hide real changes.** The obvious design was a dashboard of counts. The sample showed that a correction can leave every count alone while moving a customer off the review list and a failure into a held lot [4][7]. The design had to track identities and decisions, not counts.
- **Approval has to mean "this evidence".** Tying approval to a person was easy. Tying it to the exact evidence revision, and refusing it when that revision moves, touched holds, notices, the onset date and the validator together.
- **Onset is an assumption, not a fact.** The app treats a proposed onset date as a screening assumption that needs a second person to save, and previews it read-only before anyone commits [11].
- **Uncertainty wording.** Verdicts use a fixed guard band; the combined uncertainty is shown alongside as an advisory that never changes a verdict. Whether that is acceptable practice is one of the questions put to the independent metrologist [24].
- **Privacy in a shared tool.** Jira properties are broadly readable, so customer names, holders and approvers moved into protected Forge SQL, with an hourly personal-data reporting job [17][18].
- **Going native.** An earlier version used an external service. Moving the whole judged release onto Forge meant giving up some features, and the claims that went with them [26].

## Accomplishments

- One deterministic engine shared by the panel, Rovo, MCP and the tests, with versioned semantics and evidence hashes [10][29].
- A Jira workflow validator that refuses stale releases, installed from the app's admin page [15][20]. [VERIFY LIVE]
- A one-button guided setup that saves settings, creates the fictional sample with its hold, installs the gate and checks Jira's refusal, then a Self-test that checks 71 of 71 reference rows [20]. [VERIFY LIVE]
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

[OWNER: paste the final version of `docs/release/judge-guide.md` after the staging rehearsal. Short form:]

1. Install from the private link as the site's **organization administrator** (the creator of a free Jira site has that role; the Teamwork Graph scope needs it). Configuration needs **Administer Jira** [20][35]. Use an isolated Jira software space.
2. In Manage apps, open **As-Found → Configure**. Pick the space and types, keep **Step change**, choose **Post as the app** and the real release status (normally **Done**), then click **Prepare hero walkthrough**. It saves settings, creates the fictional sample with a fictional hold on GP-26Q4, installs the release gate and checks Jira's refusal [20]. Run **Self-test** and check 71 of 71 reference rows match. [VERIFY LIVE] [OWNER: setup time from the install test]
3. Open the failed calibration's **Look-back**: 71 measurements, 65 in scope, 49 / 8 / 8, 16 needing review, customers B and C [2][3].
3a. [DEPENDS: graph-value merged] If Teamwork Graph is active on the site, **Linked onset candidates** also shows a 14 July item labelled `Teamwork Graph: two links away`, under the line `Teamwork Graph found 1 candidate that direct links did not.` Selecting it previews review falling from 16 to 11. If Graph is not active, the direct-link candidates show and the walkthrough is unchanged [35]. [VERIFY LIVE]
4. Approve GP-26Q4 as the second person, leave it unreleased, then import the corrected export in **Lab → CSV import**. Totals stay 49 / 8 / 8; Customer B leaves; GP-26Q4 goes from 7 to 8 [3][4].
5. Try the release transition on GP-26Q4: Jira refuses because the approval covers the earlier evidence. Repair the hold, approve again, and release [15]. [VERIFY LIVE]
6. Optional: ask the **As-Found look-back** Rovo agent about the failed calibration; enable MCP tools in Connected apps. [VERIFY LIVE]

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

**Pinning note.** These citations are pinned to commit `025e5b4`, except source 35, which is pinned to the unmerged Teamwork Graph change. Several pending changes will move line numbers. Re-pin every citation to the final release head, and re-check each line, before anything is pasted into the form.

App repository, at commit `025e5b4`:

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
16. `forge/manifest.yml:131-191`: issue panel, issue context, project page, admin page with `useAsConfig`.
17. `forge/manifest.yml:214-228`: Jira update trigger, five-minute reconcile, hourly privacy report, Forge SQL.
18. `forge/manifest.yml:249-250`: `read:graph:issue:jira` and `report:personal-data` scopes.
19. `docs/data-flows.md:15`, `:16`, `:18`, `:19`: Teamwork Graph queried as the user and checked against Jira access; Realtime change flag; workflow enforcement; native Rovo and MCP use four read-only actions.
20. `docs/release/judge-guide.md:8`, `:15` and `:18-19`: installer roles; Prepare hero walkthrough's four steps; Self-test 71 of 71; in-memory and CSV correction previews; draft withdrawal and impact record.
21. `docs/release/checklist.md:9-13`: oracle, graphics and census, unit conversion and notice check ticked as offline, author-run items only.
22. `docs/release/checklist.md:30`: G3 signed metrologist verdict, practitioner runs and live unseen-case import remain open.
23. `docs/release/checklist.md:31`: G4 MCP live proof and "Gate the bonus ... on the observed result".
24. `docs/validation/metrologist-brief.md:19-20` and `:29-33`: reference calculator and oracle written by the builders, "treat neither as independent evidence"; Q8 guard-band question.
25. `docs/validation/practitioner-challenge.md:9`, `:113`, `:140`: 8 to 10 practitioners planned; no-session wording.
26. `docs/release/remote-keep-or-remove.md:3` and `:18`: native-only decision of 15 December 2026; physical acquisition out of release claims.
27. `docs/release/checklist.md:11-12`: linear unit conversion across mass, pressure, torque, length, force and electrical; live non-mass import still open.
28. `docs/release/judge-guide.md:31`: fictional pressure and torque case examples.
29. `shared/engine.ts:250`: `CALCULATION_SEMANTICS_VERSION = 2`.
30. `docs/release/judge-guide.md:16`: the notice draft names the lot; the customer name stays in protected Forge SQL.
31. `docs/release/checklist.md:51`: judge build stays link-shared and unlicensed; Marketplace uses a separate identity.
32. `forge/manifest.yml:3`: `nodejs24.x` runtime.
33. `forge/package.json:23`: `react` 18.3.1.
34. `docs/release/judge-guide.md:15` and `:17`: fictional hold on GP-26Q4 placed by the fictional technician; the judge approves as the second person.
35. Teamwork Graph change, unmerged commit `64b121d` (re-pin to the merge commit): `docs/release/judge-guide.md:8`, `:21` and `:27` (organization administrator install; the Graph-only two-hop clue, its label, the same 16 to 11 preview, no onset proposal); `docs/data-flows.md:15` (query shapes as the user, Jira re-read); `forge/ui/src/Panel.tsx:114-121` (source labels) and `:373-376` (proposal offered only for direct Jira-link events).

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
