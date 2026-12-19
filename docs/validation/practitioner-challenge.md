# Practitioner challenge: pre-registered protocol

**Lock.** The locking commit is the last commit that changes this file before session 1. Before session 1 the owner writes that commit hash at the top of the results file (`docs/validation/practitioner-results.md`). From the start of session 1, nothing in this file changes: sections 1 to 11, including the prompts, the session set-up, the consent wording and the results templates. Any change to the file after that point, and any departure from the protocol during a session, goes into the deviations log of the results file, with the session code (where there is one), the date and the reason. The results file is filled in from the templates in section 11.

## 1. Question and sample

Can a working calibration or quality practitioner tell which lots and shipped customers need review after a two-reading correction, and how long does it take, with and without Containment?

- **Participants:** 8 to 10 people who work, or have worked, in calibration, metrology or manufacturing quality. None has contributed to Containment or holds any share of a prize. Recruitment is through professional contacts, so this is a convenience sample. Prior exposure to Containment material is asked and recorded before each session (section 3, rule 5); it is never a reason to exclude, drop or replace a participant.
- **Data:** the fictional `mass-v3` sample. REF-100G failed calibration on 2026-11-18T09:00:00.000Z at +80 mg (U 0.1 mg, k = 2). The lab has 71 measurements, 65 of them in scope. The saved policy is Step. All lab, lot and customer names are fictional.

## 2. Task

Each participant works two swaps, one per arm. In each swap the lab corrects two recorded readings by exchanging their values. The identities, timestamps and lots stay the same.

| Swap | Starting state | Exchanged readings | Input CSV in the workbook |
| --- | --- | --- | --- |
| **Swap 1** | Saved Step assessment, no saved onset | `GP-BAL01-03` (GP-26Q2) 100034 mg ↔ `GP-BAL01-20` (GP-26Q4) 100015 mg | `corrected-export.csv` |
| **Swap 2** | Saved Step assessment with the 14 July onset (2026-07-14T09:00:00.000Z, event EV-0714-TAG) saved | `GP-BAL03-03` (GP-26Q3) 100055 mg ↔ `GP-BAL03-06` (GP-26Q4) 99964 mg | `onset-amended-export.csv` |

For the swap in front of them, the participant gives three things:

1. the number of measurements requiring review in each of the four lots, GP-26Q1, GP-26Q2, GP-26Q3 and GP-26Q4;
2. the shipped customers requiring notice (a shipped lot with at least one measurement requiring review);
3. the unshipped lots requiring review (to hold).

### The two arms

- **Without the tool.** The participant uses a blinded workbook (section 3) and their usual spreadsheet or hand method. Any calculator or spreadsheet software is allowed. Containment is not.
- **With the tool.** The participant uses Containment in a Jira space that holds the `mass-v3` sample in the swap's starting state. They are handed the swap's CSV file, not the workbook. They preview it in Containment, where the comparison of saved and proposed evidence lists the flagged count for each lot and the shipped customers needing review, and read off the three answers. Saving the correction is not required.

### Crossover schedule

Each participant does one arm on each swap, so no one sees the same swap twice. Cells are assigned by session code in order of the session date.

| Cell | Codes | Opening arm | Closing arm |
| --- | --- | --- | --- |
| C1 | P01, P05, P09 | Without tool, Swap 1 | With tool, Swap 2 |
| C2 | P02, P06, P10 | With tool, Swap 1 | Without tool, Swap 2 |
| C3 | P03, P07 | Without tool, Swap 2 | With tool, Swap 1 |
| C4 | P04, P08 | With tool, Swap 2 | Without tool, Swap 1 |

The Jira starting state follows the swap of the tool arm: C2 and C3 need the unpinned saved Step state (16 require review); C1 and C4 need the saved 14 July onset (11 require review).

## 3. Blinded workbooks and blinding

The committed [mass-v3-oracle.xlsx](mass-v3-oracle.xlsx) holds the answer key, so participants never receive it. Before session 1 the owner builds two blinded copies from the workbook at the locking commit and records their SHA-256 hashes in the results file.

- **Blinded workbook S1 (Swap 1).** Practitioner Pack tab with the failure, REF-100G history, adjustments, tolerances and guard-band rule, lots and customers, the original export and `corrected-export.csv`. The saved-onset row, the answer key and the onset-amended export are deleted. The Saved Step tab is kept as values (pre-swap row results and counts, no formulas). The July 14 preview, Corrected export and Onset amended export tabs are deleted.
- **Blinded workbook S2 (Swap 2).** The same Practitioner Pack inputs, keeping the saved onset and `onset-amended-export.csv`. The answer key and the corrected export are deleted. The July 14 preview tab, whose figures equal the saved 14 July state, is kept as values. The Saved Step, Corrected export and Onset amended export tabs are deleted.

Converting the starting tab to values gives the participant what a lab would already hold: the existing look-back result. It stops the workbook's own formulas from producing the answer for them.

Blinding rules. Participants know which arm they are in; the blinding covers the answers.

1. Participants are not shown, until both of their arms are locked, any of: [docs/numbers.md](../numbers.md), [expected-v3.md](expected-v3.md), [swap-experiment.md](swap-experiment.md), the committed workbook, the answer key, this protocol (its section 5 table and section 9 template state the answers), the hero graphics and census ([hero-ledger.svg](hero-ledger.svg), [hero-ledger-1080.svg](hero-ledger-1080.svg), [hero-ledger-census.json](hero-ledger-census.json), [swap-census.svg](swap-census.svg), [swap-census-1080.svg](swap-census-1080.svg)), the validation [README.md](README.md), the [judge guide](../release/judge-guide.md), the project README, the demo video, the Devpost page, or any public post about Containment. The hero graphic shows Swap 1 and its answer.
2. The facilitator records and locks the opening-arm answer before the closing arm starts, and gives no feedback between arms.
3. While the timer runs, the facilitator gives no hint about arithmetic, rows, lots or customers. In the tool arm the facilitator may help with Jira navigation that does not name a reading, lot or customer, and records each such help in the notes column.
4. The facilitator knows the answer key. This is a limit of the study (section 8). The prompt is read word for word to reduce its effect.
5. Participants may have seen Containment material in rule 1 before they were recruited. The consent script (section 10) asks, before any materials are opened, whether they have seen any Containment demo, video, graphic or write-up, and which. The answer is written in the Prior exposure column of the per-session log before the opening arm starts. Exposed participants still run, and their exposure is reported beside their outcomes.

## 4. Timing

- **Clock:** a stopwatch read in whole seconds, recorded as `mm:ss`.
- **Start:** when the facilitator, with the participant's materials open, finishes reading the prompt and says "Begin".
- **Stop:** when the participant states their final answer to all three parts.
- **Set-up:** opening the workbook, signing in, and finding the Jira space happen before "Begin". Set-up time is recorded separately.
- **Platform delays:** any Jira or Forge outage or loading wait during a timed arm stays inside the measured time and is also written in the notes column with its length.
- **Cap:** 25:00 per arm. At 25:00 the arm stops and is scored `undecidable` (time cap).

## 5. Scoring against the answer key

Each arm is scored against one column of the answer key on the Practitioner Pack tab of [mass-v3-oracle.xlsx](mass-v3-oracle.xlsx). The same figures appear in [docs/numbers.md](../numbers.md).

| | Swap 1 | Swap 2 |
| --- | --- | --- |
| Answer-key column | Corrected export | Saved, amended export |
| Starting column (for reference) | Baseline | July 14 saved |
| GP-26Q1 requiring review | 0 (was 0) | 0 (was 0) |
| GP-26Q2 requiring review | 0 (was 1) | 0 (was 0) |
| GP-26Q3 requiring review | 8 (was 8) | 4 (was 5) |
| GP-26Q4 requiring review | 8 (was 7) | 7 (was 6) |
| Shipped customers requiring review | C (was B, C) | C (was C) |
| Unshipped lots requiring review | GP-26Q4 | GP-26Q4 |
| Totals: still conform / now fail / indeterminate | 49 / 8 / 8 (unchanged) | 54 / 4 / 7 (unchanged) |

Customer C is Fictional Customer C (GP-26Q3, shipped). Customer B is Fictional Customer B (GP-26Q2, shipped). GP-26Q4 belongs to Fictional Customer A and is unshipped.

### Outcomes

- **`correct`:** a final answer within 25:00 that matches the answer-key column exactly on all three parts: all four lot counts, the shipped-customer set and the unshipped-lot set.
- **`wrong`:** a final answer within 25:00 that differs on any part. Examples: keeping Customer B after Swap 1; leaving GP-26Q3 at 5 after Swap 2; naming Customer A as a shipped customer requiring notice. Naming Customer A as the owner of the held, unshipped GP-26Q4 lot is not a shipped-customer answer and is not scored.
- **`undecidable`:** the participant says they cannot decide from the materials; or 25:00 passes without a final answer; or they give a conditional answer and do not choose; or a technical failure stops the arm; or they withdraw before answering.

A second column records whether the notice decision alone (shipped-customer set and unshipped-lot set) matched, whatever the lot counts. It is reported as its own count and never added to `correct`.

Borderline wording is decided against these rules and the participant's words are copied into the notes column. Nothing is re-scored after the session.

## 6. Reporting

- Every started session appears in the results table, including slow, wrong, undecidable, interrupted and withdrawn ones. No session is dropped and none is replaced.
- If a participant stops after the opening arm, that arm keeps its outcome and the closing arm is recorded as `undecidable` (withdrawn).
- Results are reported per swap and per arm with exact counts and every measured time. Swaps are never pooled into one figure.
- If fewer than 8 sessions are complete when results are due, the actual number is reported as it is. A run by the owner or any contributor is never counted as a practitioner session.
- Each session's prior-exposure answer (section 3, rule 5) is reported beside its outcomes.
- The deviations log lists every departure from this protocol.

### Publication commitment

- Once session 1 has run, `docs/validation/practitioner-results.md` is committed with every session, and is updated after each later session.
- The Devpost entry and the judge guide report the challenge in the section 9 wording whatever the outcome, including results that are unfavourable to Containment.
- If the challenge is abandoned after session 1, the results file says so and why, and still reports every completed session; Devpost and the judge guide report those sessions in the section 9 wording and state that the challenge was abandoned.
- If no session runs before results are due, Devpost and the judge guide say that the protocol was written and no session was run. They make no claim about practitioner results.

## 7. Consent and anonymity

- Consent is given in writing, or spoken and noted by the facilitator, before the session. Participants may stop at any time.
- No names, email addresses, employers or Jira account identifiers are stored in the repository, the results file or Devpost. Each session is coded P01 to P10 with a broad role and years of experience.
- No audio or video of a session is kept.
- The results state whether each participant was paid or took part unpaid. Any payment is a fixed amount for time, the same whatever the answers.
- All work uses the fictional `mass-v3` data. Participants do not enter or upload any real laboratory, customer or calibration record.

## 8. What this study does not show

1. **Small convenience sample.** 8 to 10 people from professional contacts. No statistical inference is drawn.
2. **Synthetic data.** One fictional fault chain across 71 readings. Real laboratories differ in instruments, uncertainty budgets and quality systems.
3. **Facilitator knows the key.** The facilitator built the materials and knows the answers. The scripted prompt and the no-hint rule reduce this but do not remove it.
4. **Different swaps per arm.** Each arm uses a different swap. Counterbalancing spreads this across arms, but the two swaps are not equally hard.
5. **Order and learning effects.** The opening arm can teach the method or the shape of the answer used in the closing arm. In C2 and C4 the participant sees the tool's per-lot comparison before the manual arm. Counterbalancing spreads this but does not remove it. The summary table does not split by order; the Cell column of the per-session log carries it.
6. **Prior exposure.** Some participants may have seen Containment material that shows Swap 1 and its answer. Exposure is recorded and reported beside each session, not controlled.
7. **Not a validation or accreditation claim.** The results do not show software validation, regulatory acceptance, ISO/IEC 17025 accreditation or fitness for any real laboratory.
8. **Not a review of the arithmetic.** The calculation rules go to an independent metrologist through [metrologist-brief.md](metrologist-brief.md) and the [G3 reviewer packet](../g3-reviewer-packet.md).

## 9. Wording allowed in Devpost

Devpost reports counts and times exactly as measured. It uses no percentages, averages, medians, ratios such as "times faster", p-values or confidence intervals. Template:

> In a pre-registered practitioner challenge on fictional data, [N] practitioners each worked two two-reading corrections, one with Containment and one without. Swap 1 (Customer B leaves the review list): with Containment, [a] correct, [b] wrong, [c] undecidable, times [list]; without, [d] correct, [e] wrong, [f] undecidable, times [list]. Swap 2 (one flagged reading moves into the held lot): with Containment, [g] correct, [h] wrong, [i] undecidable, times [list]; without, [j] correct, [k] wrong, [l] undecidable, times [list]. Small convenience sample on synthetic data; not a statistical study, validation or accreditation claim. Full protocol and every session: [link to the results file].

Add to the template, after the results: "[x] of [N] participants reported prior exposure to Containment material before their session; their outcomes are listed beside the others in the results file." If the challenge was abandoned after session 1: "The challenge was abandoned after [k] of [N] planned sessions because [reason]; all [k] completed sessions are reported in the results file." If no session was run: "A practitioner challenge protocol was written and committed before any session; no session was run."

Not allowed: "X% more accurate", "X times faster", any average or median time, any claim beyond the sessions run, and any wording implying accreditation, regulatory acceptance or general industry results.

---

## 10. Session script (facilitator copy)

**Before the session**

- Assign the next code (P01 to P10) and its cell (C1 to C4).
- Open the two blinded workbooks and confirm the answer key is absent and the hashes match the results file.
- Set the Jira space to the tool arm's starting state: no saved onset for Swap 1 (C2, C3), saved 14 July onset for Swap 2 (C1, C4). Confirm no edits remain from an earlier session.
- Have the stopwatch and the log sheet ready.

**1. Consent (off the clock, about 2 minutes)**

> "Thank you for taking part. This is voluntary and you can stop at any time. We store no names or employers; your session is logged as [code] with your broad role and years of experience. Everything uses fictional data, so please do not share or enter any real lab data. You will do two short look-back tasks: one with your own spreadsheet or hand method, and one in Containment in Jira. Every result is reported as it comes out, including wrong or uncertain ones, and any payment is the same whatever your answers. Do you agree to take part and be timed?"
>
> "Before we open anything: have you seen any Containment material, such as a demo, video, graphic, Devpost page or write-up? If so, which, and roughly when? Your answer does not affect whether you take part."

- Write the answer in the Prior exposure column before the opening arm. Do not show or describe any Containment material in reply.

**2. Opening arm (up to 25:00)**

- Set-up off the clock: open the blinded workbook or the Jira space, and check the participant can read it.
- Read the prompt for the arm's swap word for word, then start the clock on "Begin".

> **Swap 1 prompt:** "Reference standard REF-100G failed calibration on 18 November 2026 at +80 mg, U 0.1 mg, k = 2. The saved policy is Step and no onset date is saved. The lab has corrected two readings by exchanging the values of GP-BAL01-03 and GP-BAL01-20; the file is corrected-export.csv. After this correction, tell me: one, how many measurements require review in each of lots GP-26Q1, GP-26Q2, GP-26Q3 and GP-26Q4; two, which shipped customers need notice; three, which unshipped lots need review. You have up to 25 minutes. Begin."
>
> **Swap 2 prompt:** "Reference standard REF-100G failed calibration on 18 November 2026 at +80 mg, U 0.1 mg, k = 2. The saved policy is Step and the fault onset is saved at 14 July 2026, 09:00 UTC. The lab has corrected two readings by exchanging the values of GP-BAL03-03 and GP-BAL03-06; the file is onset-amended-export.csv. After this correction, tell me: one, how many measurements require review in each of lots GP-26Q1, GP-26Q2, GP-26Q3 and GP-26Q4; two, which shipped customers need notice; three, which unshipped lots need review. You have up to 25 minutes. Begin."

- Stop the clock on the final answer or at 25:00. Write down the time and the answer word for word.

**3. Between arms (off the clock, about 1 minute)**

- Lock the opening-arm answer in the log without saying whether it is right.
- Switch to the closing arm's materials.

**4. Closing arm (up to 25:00)**

- Set-up off the clock, read the other swap's prompt word for word, and time it in the same way.

**5. Debrief (off the clock, about 3 minutes)**

- Ask: (a) What took longest or was unclear in each arm? (b) Could your lab supply the calibration-chain and lot data this needs, and what would stop you using it?
- Offer to show the answer key. Thank the participant and save the coded log row.

---

## 11. Results templates

### Summary by swap and arm (exact counts; every session included)

| Swap | Arm | Sessions | `correct` | `wrong` | `undecidable` | Notice decision matched | Times (mm:ss, every session) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| Swap 1 | With Containment | | | | | | |
| Swap 1 | Without Containment | | | | | | |
| Swap 2 | With Containment | | | | | | |
| Swap 2 | Without Containment | | | | | | |

The summary does not split by arm order or prior exposure; the Cell and Prior exposure columns of the per-session log carry both for every session.

### Per-session log

| Code | Role / years | Paid or unpaid | Prior exposure (what, when) | Cell | Without-tool swap | Time | Answer (lot counts; shipped customers; unshipped lots) | Outcome | Notice matched | With-tool swap | Time | Answer (lot counts; shipped customers; unshipped lots) | Outcome | Notice matched | Set-up times, delays, help given, debrief |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P01 | | | | C1 | Swap 1 | | | | | Swap 2 | | | | | |
| P02 | | | | C2 | Swap 2 | | | | | Swap 1 | | | | | |
| P03 | | | | C3 | Swap 2 | | | | | Swap 1 | | | | | |
| P04 | | | | C4 | Swap 1 | | | | | Swap 2 | | | | | |
| P05 | | | | C1 | Swap 1 | | | | | Swap 2 | | | | | |
| P06 | | | | C2 | Swap 2 | | | | | Swap 1 | | | | | |
| P07 | | | | C3 | Swap 2 | | | | | Swap 1 | | | | | |
| P08 | | | | C4 | Swap 1 | | | | | Swap 2 | | | | | |
| P09 | | | | C1 | Swap 1 | | | | | Swap 2 | | | | | |
| P10 | | | | C2 | Swap 2 | | | | | Swap 1 | | | | | |

### Deviations log

| Date | Session (or "file change") | What departed from the protocol | Reason |
| --- | --- | --- | --- |
| | | | |
