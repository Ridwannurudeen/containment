# NASA-HDBK-8739.19-4 Appendix G.3 imported case

A published out-of-tolerance example run through the shipped **Import case** without any source change. The case file is [nasa-g3.json](../../forge/test/fixtures/cases/nasa-g3.json) and the test is [nasa-case.test.ts](../../forge/test/nasa-case.test.ts).

The engine computes its own verdict for the recorded end-item test under the configured policy and decision rule. It does not compute the handbook's false-accept risk and does not reproduce the handbook's 10.1308% figure.

## Source

- NASA-HDBK-8739.19-4, "Estimation and Evaluation of Measurement Decision Risk", Appendix G.3, Table G-2, PDF pages 187 and 188 (printed pages 167 and 168): https://standards.nasa.gov/sites/default/files/standards/NASA/Baseline/0/nasa-hdbk-873919-4.pdf
- The handbook cover reads "Approved for public release, distribution unlimited". It was prepared under NASA contract. This repository reproduces only its published numbers and two short cited quotes, and does not include the PDF. Citing it implies no NASA review or endorsement of this app. G.3 is a worked example, and the app was not used on NASA hardware. G.3 presents a worked example for a hypothetical DMM on the 10 VDC scale, testing an end item that is a DVD player attribute, found out of tolerance at calibration; the publication is real and the numbers are published, the instrument is a teaching example rather than an event report.
- Every number below was checked against the published PDF (Table G-2, PDF page 188). As a consistency check, the handbook's -2.0324 mV, 0.6710 mV, 4.4826 mV and 10.1308% follow from Table G-2 by the method of G.2 and G.5. The engine does not perform this computation.
- The secondary Appendix D.4 dataset (USS Frank Cable proficiency audit) was not encoded because voltage (`mV`) is a supported unit dimension in the engine (see below).

## Unit check

The case format lists electrical units (`µV`, `μV`, `uV`, `mV`, `V`, `kV`) as one linear dimension ([docs/case-format.md](../case-format.md), unit paragraph). `shared/units.ts` converts `mV` to `V` by a factor of 1000, and the test asserts `convert(1, "mV", "V") === 0.001`. Voltage is supported, so G.3 is encoded in `mV` and Appendix D.4 was not needed.

## Published values and where they go

| Published quantity (Table G-2) | Published value | Where it is in the fixture |
| --- | --- | --- |
| End item (UUT) tolerance, lower limit | -10 mV | `lots[1].specifications[1].lower` |
| End item (UUT) tolerance, upper limit | +8 mV | `lots[1].specifications[1].upper` |
| End item in tolerance at test | 95.00% | Case note only. No v1 field exists for a probability. |
| Estimated UUT bias uncertainty | 4.4826 mV | Case note only. No v1 field exists. |
| Deviation recorded at test | 4.81 mV | `measurements[1].value` |
| Test process uncertainty | 2.33 mV | `lots[1].specifications[1].U` and the illustrative guard band `2.33 mV`; also in the case note |
| Test date | 4/15/2007 | `measurements[1].at` = `2007-04-15T00:00:00Z` |
| Days elapsed since the test | 370 days | Derived: `measurements[1].at` to `calibrations[2].at` is 370 days, asserted in the test |
| MTE tolerance | ±2.5 mV, 95% in tolerance at time of test | Compared in the test (`abs(asFound) > 2.5`) and quoted in the case note. No v1 field exists for a calibration tolerance. |
| MTE deviation at calibration (as-found) | -2.81 mV (outside the published ±2.5 mV limits) | `calibrations[2].asFound` = `-2.81`, `calibrations[2].result` = `"fail"` |
| Total calibration process uncertainty | 0.789 mV | `calibrations[2].asFoundU` (and the prior pass row's illustrative `asFoundU`) |
| Calibration date | 4/19/2008 | `calibrations[2].at` = `2008-04-19T00:00:00Z` |
| Estimated MTE bias | -2.0324 mV | Case note only. No v1 field exists. |
| MTE bias uncertainty at time of cal | 0.6710 mV | Case note only. No v1 field exists. |
| MTE bias uncertainty at test | 0.9239 mV | Case note only. No v1 field exists. |
| Handbook result: UUT CFAR at time of test | 10.1308% | Case note only, labelled as a handbook result not computed by the engine |
| Handbook recall statement | recall of the end item may be necessary if the risk is unacceptable | Comparison only; not in the fixture |

## Illustrative values added for the format

Every value in this table is illustrative: it is not published in G.3 and exists only so the v1 format can carry the published numbers. The same list is written into the case note (`evidence[1].summary`).

| Field | Value | Why it is needed |
| --- | --- | --- |
| `caseId`, `title` | `nasa-hdbk-8739-19-4-g3`, "NASA-HDBK-8739.19-4 G.3 DMM out-of-tolerance look-back (illustrative encoding)" | Required identifiers. The title says it is an encoding. |
| Instrument | `G3-MTE-DMM`, kind `instrument`, unit `mV` | The MTE is the instrument whose failed calibration drives the look-back. The end item is the thing it tested, so the test reading sits on the MTE with the end-item limits. |
| Prior pass calibration | `G3-MTE-CAL-PRIOR`: `2006-04-19T00:00:00Z`, `offset`, `pass`, `asFound` 0, `asFoundU` 0.789, `k` 1, `adjusted` false | G.3 gives only one calibration (the failed one). A pass calibration before the test is needed to bound the suspect window and make the test fall inside it. |
| Failed calibration id and link | `G3-MTE-CAL-2008-04-19`, `offset` | Required id. An offset link treats the single recorded deviation as a constant bias; the handbook records one deviation on one range. |
| Coverage factor `k` | 1 on both calibrations and on the specification | Required positive number. G.3 gives no `k`. Table G-1 defines the handbook's u values as standard uncertainties, so k = 1. With equal k, k cancels: `sqrt(2.33^2 + 0.789^2)`. |
| `adjusted` | false on both calibrations | No as-left value is published. This declares the calibrations verify-only so no as-left is assumed. |
| Lot, customer, shipment | `G3-END-ITEM-LOT`, "G3 end item population (illustrative label)", `shipped` true | A lot needs an id, a customer label and a shipment flag. `shipped` true represents an end item that was accepted at test and that the handbook discusses recalling. |
| Decision rule | `guarded` with `guardBand` 2.33 mV | The handbook states no decision rule. See "Decision rule" below; this is the one choice that decides whether the result is flagged. |
| Measurement id | `G3-UUT-TEST-2007-04-15` | Required id. |
| Time of day | UTC midnight on the published dates; noon UTC on the case note | Only dates are published. |
| Case note | `evidence[1]`: `G3-SOURCE-NOTE`, kind `deviation`, at `2008-04-19T12:00:00Z`, reference to Appendix G.3, summary with the source note | Carries the citation and the published versus illustrative list inside the file. It is an annotation row, not a published event. |

All ids, the customer label, the shipment flag, the prior pass calibration, `k`, `adjusted`, the guard band, the time of day and the note row are therefore illustrative; `k` = 1 follows Table G-1. The published numbers themselves are unchanged.

## Decision rule

The v1 format offers `simple` (no guard band) or `guarded` with a fixed absolute band. G.3 does not state which rule the end-item test used, so the decision rule had to be chosen.

- With `simple`, the engine corrects the recorded 4.81 mV to 7.62 mV, finds it inside the limits -10 mV to +8 mV, and reports **still conforms**. The coverage interval still reaches above +8 mV, but the simple rule compares only the corrected value. The result is not flagged and the shipped-customer review list is empty.
- With `guarded` and `guardBand` 2.33 mV, the published test process uncertainty reused as the band, the inner limits are -7.67 mV to +5.67 mV and the outer limits are -12.33 mV to +10.33 mV. The corrected 7.62 mV lies between the inner upper limit and the outer upper limit, so the engine reports **indeterminate**. That is a flagged result.

The fixture uses the guarded rule so that the engine has a review flag to enforce. It is an illustrative encoding choice, not a handbook value. Under the simple rule the engine would not flag this reading. The test proves the guarded outcome; it does not hide the simple one.

## What the engine computes

Take the saved policy as `step` (shown as "Step change" on the Lab settings form, and the policy the test world saves). If the space is configured to `Gradual` or `Unknown timing`, the counts are still the same: one indeterminate result and the same customer review list.

| Step | Engine result |
| --- | --- |
| Failed calibration | `G3-MTE-CAL-2008-04-19` at `2008-04-19T00:00:00Z`, as-found -2.81 mV, as-found standard uncertainty 0.789 mV, k = 1 |
| Suspect window | From the last pass calibration, `2006-04-19T00:00:00Z`, open because the calibration is not a reset row and no later pass calibration exists |
| Readings in scope | 1: `G3-UUT-TEST-2007-04-15` |
| Reporting error (bias) under `step` | -2.81 mV (the recorded as-found) |
| Corrected value | 4.81 - (-2.81) = 7.62 mV |
| Combined uncertainty U′ (k = 1) | sqrt(2.33^2 + 0.789^2) = 2.4599636176 mV |
| Coverage interval | 7.62 ± 2.4599636176 = 5.1600363824 mV to 10.0799636176 mV. The upper end passes the +8 mV limit. This is a 1 sigma (about 68%) interval because k = 1. |
| Specification and rule | -10 mV to +8 mV, guarded with band 2.33 mV (not simple) |
| Saved-policy verdict | `indeterminate` (7.62 mV is outside the inner upper limit 5.67 mV and inside the outer upper limit 10.33 mV) |
| Overall | `indeterminate`: the reading was accepted at release (4.81 mV inside -10 to +8), the unknown-timing corrected range 4.81 mV to 7.62 mV does not stay inside the guard band, and the bias can push the reading past the upper inner limit, so `madeWorse` is true and `flagged` is true |
| Other models | `Gradual` corrected 6.1977017784 mV, `indeterminate`; `Unknown timing` corrected range 4.81 mV to 7.62 mV, `indeterminate`. All three models agree. |
| Counts | 0 still conforms, 0 not made worse, 0 not accepted at release, 1 indeterminate, 0 now fails |
| Shipped customers requiring review | G3 end item population (illustrative label), lot G3-END-ITEM-LOT |
| Unshipped lots requiring review | none |

The Lab also shows the uncertainty advisory for this reading: U′ (2.46 mV) is larger than the guard band (2.33 mV) and the test uncertainty ratio is 18 / (2 x 2.4599636) = 3.66, below 4:1. The advisory says it changes no verdict. Because U′ here is a standard (k = 1) uncertainty, this ratio is not the conventional 95% TUR.

The `Gradual` corrected value depends on the illustrative prior calibration date and as-found, so treat that number as illustrative too. Under the `linear` and `bounded` saved policies the counts are the same: one indeterminate result and the same customer review list.

## Against the handbook

| | NASA-HDBK-8739.19-4 G.3 | This engine (saved `step`, guarded band 2.33 mV) |
| --- | --- | --- |
| Question | What is the probability that the end item is actually out of tolerance at the time of test, given that it passed? (UUT CFAR) | Does the recorded test reading still conform to its limits after accounting for the failed MTE calibration, under the configured policy and decision rule? |
| Method | Bayesian estimation from the 95% in-tolerance priors, the -2.81 mV calibration deviation, reverse uncertainty growth over 370 days, and the combined UUT bias uncertainty 4.4826 mV | Propagates the recorded failed as-found along the traceability chain to the in-window reading, corrects the reading by the bias, and compares the corrected value with the specification and its decision rule. Uncertainty is reported as a coverage interval and does not enter the recorded-rule verdict. |
| Result | "UUT CFAR at Time of Test: 10.1308 %" | 1 result needs review; verdict indeterminate; corrected 7.62 mV; coverage interval 5.16 mV to 10.08 mV; shipped customer G3 end item population (illustrative label) for lot G3-END-ITEM-LOT |
| Conclusion | Recall of the end item may be necessary if that risk is unacceptable | The end-item test is flagged for human review. Import creates no hold, no notice and no release decision. |

What matches: both treat the end-item reading that passed at test as a question to revisit once the later calibration result is known. The handbook quantifies it as a 10.1308% false-accept risk and makes recall conditional on that risk being unacceptable. The engine flags it for review only under the illustrative guarded rule.

What does not match, and must not be claimed:

- The engine does not compute CFAR and its verdict is not the handbook's 10.1308% reproduced.
- The engine uses the recorded -2.81 mV as the bias, not the handbook's posterior estimate -2.0324 mV with bias uncertainty 0.6710 mV.
- The engine's combined uncertainty uses 2.33 mV and 0.789 mV only. It does not use the MTE bias uncertainty at test (0.9239 mV) or the estimated UUT bias uncertainty (4.4826 mV), and it has no uncertainty-growth model for the 370 days.
- The engine's "indeterminate" is a decision-rule verdict, not a probability threshold. The guarded rule is an illustrative encoding choice; with the simple rule the engine would report still conforms and flag nothing.

## Reproduce in the app

Exact control labels come from `forge/ui/src/CaseImport.tsx`, `forge/ui/src/Panel.tsx`, `forge/ui/src/Lab.tsx`, `forge/ui/src/lookback.ts` and `forge/static/index.html`. The same path is exercised through the resolver and SQL adapter in [nasa-case.test.ts](../../forge/test/nasa-case.test.ts).

1. Open the app in a configured Jira space and open the **Lab** page. In **Configure**, set **Release status** and, under **Advanced settings**, **Additional release statuses (optional)** so that the status you want to test for closure (for example Done) is covered by the release gate. Then install or update the release gate as described in [docs/case-format.md](../case-format.md).
2. On the Lab page, open **Import case**. Under **Case file**, choose `forge/test/fixtures/cases/nasa-g3.json`, or paste its contents into **Case JSON**.
3. Select **Preview case**. The preview shows:
   - heading "Preview NASA-HDBK-8739.19-4 G.3 DMM out-of-tolerance look-back (illustrative encoding)" and case id `nasa-hdbk-8739-19-4-g3`;
   - "1 instruments, 2 calibrations, 1 lots, 1 measurements and 1 dated evidence records will be created.";
   - the calculated consequences table for failed calibration `G3-MTE-CAL-2008-04-19`: Still conforms 0, Now fails 0, Indeterminate 1, Shipped customers requiring review "G3 end item population (illustrative label) (G3-END-ITEM-LOT)". No unshipped lot is flagged.
4. Select **Import NASA-HDBK-8739.19-4 G.3 DMM out-of-tolerance look-back (illustrative encoding)** (the Import button carries the preview title). The status reads "Case imported. The saved Look-back is shown below." and the section heading is "Imported case: NASA-HDBK-8739.19-4 G.3 DMM out-of-tolerance look-back (illustrative encoding)".
5. Read the saved look-back:
   - heading "Look-back: G3-MTE-DMM";
   - "1 result needs review. Shipped to G3 end item population (illustrative label) (lot G3-END-ITEM-LOT).";
   - "Failed 19 Apr 2008 · as-found -2.81 ± 0.789 mV · k = 1", under **Show the detail**;
   - the line reporting 1 measurement and 1 result in scope (UI text "{n} measurements, {m} in scope."), and "Saved policy, Step change:" with one indeterminate result;
   - the uncertainty advisory note (U′ larger than the guard band, TUR below 4:1);
   - under **Show the detail**, "All three models agree on 1 of 1 result." Switching the **Explore onset** radio to **Gradual** or **Unknown timing** leaves the result indeterminate.
   - Select the result row `G3-UUT-TEST-2007-04-15` to see its facts and, under **Show the detail**, its arithmetic: Recorded v 4.81 mV, Measurement U 2.33 mV, Specification -10 to 8 mV, Agreed rule "Guard band 2.33 mV", and the onset table (Step change, Gradual, Unknown timing) with Correction −b, Corrected v − b, U′, Coverage interval and Model verdict. Under Step change the correction is 2.81 mV (bias -2.81 mV shown as the recorded as-found), corrected value 7.62 mV, U′ about 2.46 mV, coverage interval about 5.16 mV to 10.08 mV, model verdict indeterminate. The acceptance limits are -7.67 to 5.67 mV and the failure limits are -12.33 to 10.33 mV.
6. Under **Jira review**, tick **I acknowledge this saved evidence and its summary being shared in Jira for human review.** and select **Create Jira review**. A review issue is created as the requesting user; the row reads `G3-MTE-CAL-2008-04-19, revision <revision>, assessment <hash prefix> · Current` with the button **Open current Jira review**. Its description contains "Imported case: nasa-hdbk-8739-19-4-g3", "Failed calibration: G3-MTE-CAL-2008-04-19", "Saved policy: step", "Look-back verdicts: 0 still conforms, 0 not made worse, 0 not accepted at release, 1 indeterminate, 0 now fails.", "Affected lots: G3-END-ITEM-LOT.", "Affected measurements: G3-UUT-TEST-2007-04-15." and "Dated evidence IDs: G3-SOURCE-NOTE.". While this review is current, transitions into the configured release statuses, including Done, are allowed.
7. Under **Amend case measurements**, paste this two-row CSV into **Case measurement CSV** (header shown in the app as `id,instrumentId,at,value,lot`; the changed value 4.9 and the added row `G3-UUT-TEST-2007-04-20` with 5.2 are illustrative amendment inputs, not published data):

   ```csv
   id,instrumentId,at,value,lot
   G3-UUT-TEST-2007-04-15,G3-MTE-DMM,2007-04-15T00:00:00Z,4.9,G3-END-ITEM-LOT
   G3-UUT-TEST-2007-04-20,G3-MTE-DMM,2007-04-20T00:00:00Z,5.2,G3-END-ITEM-LOT
   ```

8. Select **Preview measurement amendment**. The **Measurement amendment preview** shows the proposed values table and the consequences table; the button reads **Save 2 case measurements**. Select it. The status reads "Case measurements saved. The Look-back shows the updated evidence." The look-back now shows two readings in scope and two indeterminate results; the review row changes to **Stale**, its button reads **Open stale Jira review**, and Lab attempts to add the `asfound-case-review-stale` label to the Jira issue.
9. Try to close the stale review, or move it to a configured release status. The release validator refuses the transition with: "This imported case review is stale. Open the saved case in Lab and use its current review, or choose Create Jira review if none exists." A current replacement review created for the amended evidence is accepted for Done and for release.

In the test, steps 2 to 9 run through the resolver and in-memory SQL adapter with the fake Jira transport from `case-review-fixture.ts`. After the two-row amendment, the test checks that closure (Done) and release (Released) of the old issue are refused with context `review-stale`, and that a replacement review for the amended evidence is allowed.

## Limits

- **CFAR is not computed.** The engine never produces 10.1308% or any other false-accept probability. Its verdict is its own decision under the configured policy and decision rule.
- **Calibration tolerance is an input, not a check.** The v1 format has no tolerance field on calibration rows. The fixture records the out-of-tolerance condition implied by -2.81 mV against the published ±2.5 mV limits as `result: "fail"`, and the test asserts arithmetically that `abs(-2.81) > 2.5`. The engine does not compare an as-found with ±2.5 mV; it takes the row marked `fail` as the failed calibration that starts the look-back.
- **Probabilities have no field.** "95% in tolerance at time of test" for the MTE and "95.00% in tolerance at test" for the UUT are quoted only in the case note. The engine has no prior or in-tolerance probability.
- **Posterior estimates are not encoded.** The estimated MTE bias -2.0324 mV, its uncertainty 0.6710 mV, the MTE bias uncertainty at test 0.9239 mV and the estimated UUT bias uncertainty 4.4826 mV have no v1 field. The engine uses the recorded -2.81 mV as-found as the bias and combines only the two uncertainties 2.33 mV and 0.789 mV.
- **No uncertainty growth.** The handbook's modified gamma reliability model (reference [G-7]; BOP 99%, EOP 85%) and the 370-day extrapolation are not modelled. The 370 days appear only as the interval between the test date and the calibration date.
- **The review flag depends on the illustrative decision rule.** Under a simple rule the engine says still conforms and flags nothing. The guarded rule with the 2.33 mV band is an encoding choice, though the band value itself is the published test process uncertainty.
- **The prior calibration is illustrative.** Its date and zero as-found set the start of the suspect window and feed the `Gradual` and `Unknown timing` models. Under the saved `step` policy the reading uses only the later failed calibration knot (-2.81 mV).
- **Dates have no published time of day.** UTC midnight and the note timestamp are conventions.
- **The customer label and shipment flag are illustrative.** The handbook speaks of recalling "the end item"; it names no customer or lot. "Shipped" is how the engine knows to put the lot on the shipped-customer review list.
- **G.3 is a handbook worked example.** The publication and numbers are real; the instrument and scenario are hypothetical teaching material, not a record of an actual failure.
- **No authority is created by import.** The flagged result is a review flag. Importing the case places no hold, drafts no notice and changes no Jira status; the handbook's recall remark is compared for context only. Nothing here is a compliance or savings claim.
