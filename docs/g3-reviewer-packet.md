# Containment: technical review packet (G3)

For an independent metrology reviewer: please answer section 6 in writing and complete section 7. Every lab, instrument, reading and customer here is fictional.

**Status.** No technical review has taken place. Until a reviewer signs off, the product presents the three features below as screening guidance. A qualified person makes every disposition; the app supplies computed evidence.

The [mass-v3 reference package](validation/README.md) includes the raw fictional inputs, original and amended exports, a hand-checkable workbook, and a swap census. Its calculator uses the published rules independently of the app engine. The [comparison record](validation/comparison.md) explains the uncertainty conventions found during verification. A qualified human reviewer independent of the app's builders is still required for true independence and G3 sign-off.

## 1. What the app does

Containment is an out-of-tolerance impact assessment for Jira. When a reference fails calibration, it finds every measurement that depended on it through the calibration chain and re-judges each under three onset models. Under review:

- **A. Pinned onset.** A person pins the fault onset to a dated event linked to the failed item.
- **B. Stability since calibration.** An optional assumption that lets an independent interim check of a downstream instrument stand for that instrument's earlier state.
- **C. "What each check would settle".** A ranking of candidate checks by how many unresolved rows each would resolve.

## 2. Common arithmetic (already in use; context only)

- **Sign convention.** Errors are reporting errors, r = indication minus true value. A material standard's as-found deviation d (actual minus assigned) gives r = −d, so a standard 80 mg heavy makes items adjusted against it read 80 mg low.
- **Error state.** An item's error at a load v is b = a + s·v, with offset a and span coefficient s. A relative link from a 100 g standard carries s = r / 100 000 mg.
- **Uncertainty.** u = U/k for each component. Independent components combine in quadrature: U′ = k_m · √((U_m/k_m)² + u_a² + (u_s·v)²). Correlation is not estimated.
- **Onset models between two observations** (labels on screen in brackets). Step ("Worst case") uses the next observation for the whole gap. Linear ("Gradual") interpolates in time. Bounded ("Unknown timing") keeps the envelope of both ends.
- **Decision rule.** Corrected value = v − b. Under a guarded rule with guard band g and limits [L, H], a model's verdict is: conforms if the whole corrected range lies in [L + g, H − g]; fails if it lies wholly above H + g or below L − g; otherwise indeterminate. U′ is displayed as a coverage interval; it is not added to g.
- **Row outcome.** "Not accepted at release" if the original value failed its rule; "still conforms" if Bounded conforms; "not made worse" if the Bounded corrected range, widened by g, stays within min(L, v − g) to max(H, v + g); "now fails" if the saved policy's model fails; otherwise "indeterminate". Flagged rows are "now fails", "indeterminate", and "not accepted at release" rows that were made worse.

## 3. The three features

### A. Pinned onset

**Rule.** The pin is a timestamp strictly after the failed item's last reset and no later than the failure. It applies only to the failed item's reset interval that contains the failure. Before the pin, only observations made before it count, and the latest measured state and its uncertainty are held until the pin. From the pin, Step uses the next observation, Linear interpolates from the held state at the pin, and Bounded keeps their envelope. An observation exactly at the pin wins. A link exactly at the pin is treated as potentially affected. Every row stays in the report. Pins are made only in an unsaved preview and are never stored.

**Assumption (exact evidence text).** "Onset pinned to `<date>`: the last measured pre-pin state and its uncertainty are assumed to persist until this instant. From the pin, step uses the next observation, linear interpolates from that retained state, and bounded keeps their envelope. Actual observations remain evidence; this is screening guidance, not a root-cause finding."

**Lot statement.** Each lot carries "unaffected if the fault began after `<date>`". The date is the latest root use feeding any of that lot's rows: the link directly out of the failed item on each path, or a direct measurement on it, plus any later root observation used in that row's calculation. "After" is strict. The statement concerns this fault only, not the lot's release decision.

**Worked example (sample "Mass chain, version 3").** REF-100G, a 100 g weight, failed on 18 Nov 2026 at +80 mg (U 0.1 mg, k = 2). Its last observation before the label was a monthly check on 20 Apr: +0.05 mg, U 0.15 mg, with no reference identity recorded. BAL-01 was adjusted against REF-100G on 8 Jun (as-left U 0.05 mg). Linked events: case replaced 12 May; adhesive asset label applied to the weight 14 Jul (EV-0714-TAG); air conditioning failure 1 to 2 Aug.

Row GP-BAL01-03, 25 Jun, value 100 034 mg, limits 99 900 to 100 100 mg, U 0.2 mg, guard band 0.2 mg, saved policy Step:

| | Step bias | Linear bias | Bounded bias | Outcome |
|---|---|---|---|---|
| Unpinned | −80.027 mg | −18.535 mg | −80.027 to −0.050 mg | now fails |
| Pinned 14 Jul | −0.050 mg | −0.050 mg | −0.050 mg | still conforms |

Pinned arithmetic: the 20 April state is held about 12 weeks to the pin, so BAL-01 inherits b = −0.05 × 100 034 / 100 000 = −0.050 mg. Corrected value 100 034.05 mg lies inside 99 900.2 to 100 099.8 mg. U′ = 2 · √(0.1² + 0.075² + 0.025²) = 0.255 mg. Unpinned Step: corrected 100 114.03 mg exceeds 100 100.2 mg, so it fails.

Across all 65 rows, counts move from 49 still conform / 8 indeterminate / 8 now fail to 54 / 7 / 4. Five BAL-01 rows change to "still conforms". The four that still fail (GP-BAL03-03, -05, -08 and GP-DOSE01-03) depend on BAL-03, commissioned against the labelled weight on 31 Aug. The lot statements are GP-26Q1 after 2 Mar, GP-26Q2 after 8 Jun, and GP-26Q3 and GP-26Q4 after 31 Aug.

### B. Stability since calibration

**Rule.** An interim check may name an independent reference. Its value is the checked item's resolved error in that item's unit, and its U already includes the reference correction and uncertainty, which are not added again. The stability option is off by default. When chosen, a check replaces the inferred state of the checked item before the check only if all of these hold:

- the check names a reference;
- the checked item is not the failed item, and is inside the exposure;
- a known reset precedes the check, no other observation of the item lies between them, and no other observation shares the check's instant;
- the time judged lies after the reset and before the check;
- the reference is outside the suspect subtree, and its state at the check instant does not depend on the failed item within this fault's window. A reference that fails this test is refused, not used.

The check's error and full U are then held constant back to the reset and passed down to children, for every eligible check in the assessment. A person with Edit permission chooses this when accepting a check; the choice is saved with the reading.

**Assumptions (exact evidence text).**

- "An independent check reference is assumed stable and unaffected by the fault; its identity alone does not establish this. Check values are resolved errors in the checked item's unit; their U already includes the reference correction uncertainty, which is not added again. Legacy checks have no recorded reference identity."
- "Check stability since calibration: unchanged offset/span coefficient, with no intervening adjustment, damage or drift, is assumed before an independent check within the same calibration interval and without an intervening observation. The observed error and full U are projected backward, never zeroed. Applied checks: `<ids>`. Screening guidance pending technical review."

**Worked example (default sample "Mass chain", hypothetical reading).** No such check exists in either sample. Suppose BAL-01, adjusted against REF-100G on 1 Jun, is checked against REF-B on 18 Nov and reads +0.1 mg (U 0.1 mg, k = 2).

Row BAL01-A-22, 15 Sep, value 100 055 mg, limits 99 900 to 100 100 mg, U 0.2 mg, guard band 0.2 mg:

| | Step bias | Bounded bias | Outcome |
|---|---|---|---|
| No check | −80.044 mg | −80.044 to −0.100 mg | now fails |
| Check, no stability | +0.100 mg | −80.044 to +0.100 mg | indeterminate |
| Check, stability assumed | +0.100 mg | +0.100 mg | still conforms |

With stability: b = 0.1 × 100 055 / 100 000 = 0.100 mg. Corrected value 100 054.90 mg. U′ = 2 · √(0.1² + 0.05²) = 0.224 mg. Without the assumption, Step adopts the later good check but Bounded keeps the earlier −80 mg end, so the row stays unresolved. For all 57 rows, the counts are 42 / 11 / 4 (still conform / indeterminate / now fail) with no check, 42 / 15 / 0 with the check alone, and 57 / 0 / 0 with stability assumed.

### C. "What each check would settle"

**Rule.** Each candidate check is complete: instrument, reference, time, error, U, k, check limits and optional comparison load. The app never invents a reading. Each candidate is evaluated alone on a copy of the lab, under the same onset and stability choices, and nothing is saved. Three populations are counted separately and never summed:

- **Overall:** rows whose outcome was "indeterminate", split into now "still conforms", now "now fails", or still unresolved;
- **Per model:** for each onset model, rows that model judged indeterminate, and their new verdict;
- **All previously flagged rows**, including existing failures.

Candidates are ordered by settled overall rows, then the total settled across the three models, then check id.

**Worked example (same hypothetical reading).** The default sample has 11 indeterminate rows and 15 flagged rows.

| | Overall settled | Step | Linear | Bounded | Flagged rows |
|---|---|---|---|---|---|
| No stability | 0 of 11 | 11 of 11 conform | none indeterminate | 0 of 15 | 0 conform, 0 fail, 15 unresolved |
| Stability assumed | 11 of 11 conform | 11 of 11 conform | none indeterminate | 15 of 15 conform | 15 conform, 0 fail, 0 unresolved |

These populations overlap: without stability, 4 rows move from "now fails" to "indeterminate", while the overall column shows 0 settled.

## 4. Exact on-screen wording

**Pinned onset.** Heading "Linked onset candidates"; each marker "Pin onset to `<KEY>`". The drawer is titled "What-if — not saved": "Preview changes to the evidence. This drawer saves nothing and does not change holds, notices or the saved policy." The result is headed "Preview — not saved", with "Applied onset: `<date or Unpinned>`" and "Onset pinned to `<KEY>` for this preview: `<summary>`. `<date>` (`<date source>`)." (without a linked item: "Onset pinned for this preview: `<date>`. No linked item is cited."). Look-back note: "Timeline and arithmetic: preview, not saved. Saved lot decisions remain below." After an accept: "Check accepted. The saved policy was rerun; hypothetical errors and onset pins were not saved." Each lot shows "unaffected if the fault began after `<date>`".

**Stability.** Card note: "Screening guidance. An independent check reference is assumed stable and unaffected by the fault; its identity alone does not establish this. Check errors and U already include the reference correction and uncertainty." Preview box: "Assume the checked instrument was stable since calibration", followed by "This projects the check backward within its calibration interval. A reading alone does not establish that stability." Accept box: "Assume stability since calibration when accepting a check", followed by "Accept stores only the proposed reading and this assessment choice, then reruns the saved policy. Hypothetical errors and onset pins are not stored. Edit permission is checked when accepting. The stability assumption applies to every eligible independent check in this assessment." Once saved: "The saved assessment assumes check stability since calibration. This preview retains that assumption; it cannot remove it."

**Ranking.** Heading "What each check would settle"; "Conditional on this reading and the preview assumptions." followed by either "Check stability since calibration is assumed." or "No new backward stability assumption." Table caption "Previously indeterminate rows, counted separately for each assessment", with columns Conform, Fail, Remain unresolved. Footer "All previously flagged rows: n still conform, n now fail, n remain unresolved. These counts include existing failures." Proposed checks from the agent read "A person with Edit permission must accept it in Forge; the check is not saved in the notebook."

## 5. Limits

The app estimates no correlation, confirms no stability, reads no cause from a linked event and never accepts a check by itself. References: ISO/IEC 17025:2017, ILAC G8:09/2019, JCGM 100:2008; none is claimed to endorse these features.

## 6. Questions (answer yes or no, with a short reason for each)

1. **Pin hold.** Is holding the last pre-pin state (here the 20 Apr check, about 12 weeks old) with its own U, and no drift allowance, until the pin acceptable?
2. **Pin wording.** Do the on-screen and evidence texts present a pin as a screening assumption, not a finding of cause?
3. **Lot cutoff.** Is "unaffected if the fault began after `<date>`", with the cutoff defined in section 3A, a correct statement for each lot?
4. **Stability conditions.** Do the conditions in section 3B justify projecting a check's error and full U backward, as screening guidance?
5. **Reference contribution.** Is it sound to treat the check's U as already containing the reference contribution and add nothing further?
6. **Worst case label.** Without stability, Step adopts a later good check for the earlier gap. Is "Worst case" still a fair name for Step in that case?
7. **Ranking measure.** Is the count of settled rows, kept in three separate populations, a fair way to rank candidate checks?
8. **Guard band.** Verdicts use the fixed guard band g, not U′ (in the pin example U′ = 0.255 mg, g = 0.2 mg). Is that acceptable for screening when U′ is shown alongside?
9. **Screening label.** Where you do not approve a feature as stated, is the section 4 wording, labelled "screening guidance", enough for it to ship?
10. **Relative residual uncertainty.** Does the calibration evidence support treating the post-adjustment residual uncertainty as a span component at the comparison load? What would the certificate need to record to justify that choice? See the [worked comparison](validation/comparison.md#expanded-uncertainty).

## 7. Sign-off

| | |
|---|---|
| Reviewer name | |
| Qualification and relevant experience | |
| Relationship to the app's builders and compensation, if any | |
| Date | |
| Verdict for A, pinned onset | approve as stated / approve as screening guidance only / reject |
| Verdict for B, stability since calibration | approve as stated / approve as screening guidance only / reject |
| Verdict for C, what each check would settle | approve as stated / approve as screening guidance only / reject |
| Conditions or wording changes required | |
| Signature | |

Scope of this review: the rules, assumptions, worked numbers and wording in this packet. It does not cover the software's implementation, any real laboratory or any release decision.
