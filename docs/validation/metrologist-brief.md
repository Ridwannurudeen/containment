# Independent metrologist brief (G3)

This brief engages one paid, independent metrologist to give a signed written ruling on the calculation rules, uncertainty conventions, screening assumptions and on-screen wording described in the [G3 reviewer packet](../g3-reviewer-packet.md). Every lab, instrument, reading and customer in the materials is fictional.

## 1. Independence and fee

- The reviewer has not written Containment code, fixtures or reference files, and holds no share of any prize.
- The fee is fixed before the review and is the same whatever the ruling: approval, approval with conditions, or rejection.
- Disagreement is a useful result. A ruling that does not agree is published as described in section 6.

## 2. Scope

- **In scope:** the rules, assumptions, worked numbers and wording in the G3 packet; the reference calculator and the spreadsheet oracle that recompute the fictional `mass-v3` sample; and the two uncertainty questions in section 4.
- **Out of scope:** the software implementation, security, Jira workflow behaviour, any real laboratory data, and any release decision. The review is not an accreditation, certification or regulatory assessment, and is not presented as one.

## 3. Materials

1. **G3 reviewer packet:** [docs/g3-reviewer-packet.md](../g3-reviewer-packet.md). It covers the common arithmetic, the three features under review (A pinned onset, B stability since calibration, C "What each check would settle"), the exact on-screen wording, the stated limits, ten questions (section 6) and the sign-off table (section 7).
2. **Reference calculator:** [reference/calculate.mjs](reference/calculate.mjs) with the input transcription [reference/sample.mjs](reference/sample.mjs). Plain Node.js, separate code from the app engine, but written by the app's builders, as is the oracle below; treat neither as independent evidence. The fictional sample has 71 measurements, 65 in scope. REF-100G failed on 2026-11-18T09:00:00.000Z at +80 mg (U 0.1 mg, k = 2). Run `node docs/validation/reference/generate.mjs --check` from the repository root to reproduce the frozen files.
3. **Spreadsheet oracle:** [mass-v3-oracle.xlsx](mass-v3-oracle.xlsx), built by [reference/generate-oracle.mjs](reference/generate-oracle.mjs). It opens in Excel or Google Sheets and recomputes all four runs (Saved Step, July 14 preview, Corrected export, Onset amended export) with live formulas. The Practitioner Pack tab holds every input and an answer key that mirrors [docs/numbers.md](../numbers.md). Check it against the calculator with `node docs/validation/reference/generate-oracle.mjs --check`.
4. **Supporting records:** [README.md](README.md) (hand-calculation steps and worked checks), [expected-v3.md](expected-v3.md) and [v3-reference.csv](v3-reference.csv) (frozen row results), [comparison.md](comparison.md) (the uncertainty conventions behind Q10) and [swap-experiment.md](swap-experiment.md) (151 cross-lot swaps: 151 keep the verdict totals, 52 change which measurements require review, 16 change which shipped customers require review).

Headline figures the reviewer can recompute: the saved Step run gives 49 still conform, 8 now fail and 8 indeterminate, with 16 requiring review and shipped customers B and C. With the 14 July onset saved, the figures are 54, 4 and 7, with 11 requiring review and shipped customer C.

## 4. Questions to rule on

Answer every question in section 6 of the G3 packet with Yes or No and a short reason. Two of them bear on the core decision rule and need an explicit ruling.

### Q8: fixed guard band against advisory U′

Quoted from the G3 packet, question 8:

> **Guard band.** Verdicts use the fixed guard band g, not U′ (in the pin example U′ = 0.255 mg, g = 0.2 mg). Is that acceptable for screening when U′ is shown alongside?

Context. The packet writes the guard band as g. Under calculation semantics version 2, a verdict compares the bias-corrected value with the limits narrowed or widened by the fixed release guard band. U′, the combined expanded uncertainty, is shown as a coverage interval and is not added to the guard band (packet section 2). Once this brief is merged with integration commit `4c3d2fb` (the Rovo parity merge), the Rovo actions in `forge/src/actions.ts` add a text advisory, which writes the guard band as w, when U′ exceeds the guard band or the test uncertainty ratio is below 4:1; that advisory does not change any verdict. The advisory is not part of this brief's own base commit; re-check it is in the build before the brief is sent. In the fictional sample, BAL-01, BAL-02 and BAL-03 readings carry U 0.2 mg and guard band 0.2 mg; DOSE-01 readings carry U 15 mg and guard band 15 mg ([v3-reference.csv](v3-reference.csv)). To see the effect of a different rule, change the guard-band column of the tolerance table on the oracle's Practitioner Pack tab; column L of every scenario tab reads it and all verdicts recalculate.

Please rule: is the fixed guard band, with U′ shown alongside, acceptable as a screening decision rule? If not, state the rule you require (for example, which multiple of U′ the guard band must cover).

### Q10: span or additive as-left uncertainty

Quoted from the G3 packet, question 10:

> **Relative residual uncertainty.** Does the calibration evidence support treating the post-adjustment residual uncertainty as a span component at the comparison load? What would the certificate need to record to justify that choice?

Context, from [comparison.md](comparison.md#expanded-uncertainty). The frozen workbook adds the as-left uncertainty in mg at each adjustment. The app treats it as the uncertainty of a span coefficient measured at the calibration load `p`, contributing `(U/k)*(v/p)` at the final weighing `v`. Over the three original runs this gives 195 row-scenario differences, one per in-scope row (BAL-01 23, BAL-02 19, BAL-03 12, DOSE-01 11 per run). For `GP-DOSE01-03` the span convention gives 15.033441697 mg against 15.033462881 mg additive. The largest absolute difference is 0.000088913 mg, on `GP-DOSE01-05`. Under the current fixed-guard-band rule (Q8), none of these differences changes a verdict, lot or customer; under a rule that uses U′ they could. Please base the ruling on the certificate evidence, not on the sample outcome.

Please rule: does the calibration evidence support the span convention, the additive convention, or neither without further certificate data? What must a certificate record to justify the convention you accept?

### The other eight questions

Quoted from the G3 packet, section 6. Section numbers inside the quotes refer to the packet, not to this brief.

> 1. **Pin hold.** Is holding the last pre-pin state (here the 20 Apr check, about 12 weeks old) with its own U, and no drift allowance, until the pin acceptable?
> 2. **Pin wording.** Do the on-screen and evidence texts present a pin as a screening assumption, not a finding of cause?
> 3. **Lot cutoff.** Is "unaffected if the fault began after `<date>`", with the cutoff defined in section 3A, a correct statement for each lot?
> 4. **Stability conditions.** Do the conditions in section 3B justify projecting a check's error and full U backward, as screening guidance?
> 5. **Reference contribution.** Is it sound to treat the check's U as already containing the reference contribution and add nothing further?
> 6. **Worst case label.** Without stability, Step adopts a later good check for the earlier gap. Is "Worst case" still a fair name for Step in that case?
> 7. **Ranking measure.** Is the count of settled rows, kept in three separate populations, a fair way to rank candidate checks?

(Questions 8 and 10 are quoted above.)

> 9. **Screening label.** Where you do not approve a feature as stated, is the section 4 wording, labelled "screening guidance", enough for it to ship?

The packet's own text governs if any copy here differs from it.

## 5. What the signed verdict must contain

Return either a completed packet section 7 or a signed letter or PDF that contains all of the following:

1. **Identity and qualification:** name, qualifications and relevant calibration or metrology experience.
2. **Independence and fee:** relationship to the builders, and a statement that the fee did not depend on the ruling.
3. **Date and artifacts:** the date signed and the commit hash (or file hashes) of the packet, the oracle workbook and the reference calculator that were reviewed.
4. **Ten answers:** Yes or No with a short reason for each of Q1 to Q10, with explicit rulings on Q8 and Q10.
5. **Feature verdicts:** for each of A, B and C, one of the three section 7 options (approve as stated; approve as screening guidance; reject).
6. **Conditions:** any wording changes, certificate requirements (for Q10) or technical conditions attached to an approval.
7. **Signature:** a dated handwritten or verifiable digital signature.

## 6. Publishing a ruling that does not agree

If the reviewer answers No to any question, rejects any feature, or sets a condition that cannot be met before the code freeze:

1. **Published verbatim.** The complete signed ruling, with every disagreement and condition, is committed to `docs/validation/` without paraphrase, omission or softening. The judge guide and the Devpost entry quote each No answer and each rejected feature verbatim and link to the full ruling. Redactions are limited to personal contact details and the signature image, and each redaction is marked. The reviewer's name is published if they consent in writing; otherwise the published copy names their qualification, and the signed original is kept by the owner and offered to the Codegeist organizers on request.
2. **No claim of endorsement.** No feature, convention or figure the reviewer did not approve is described as reviewed, approved or endorsed. Calculation semantics stay at version 2 (`CALCULATION_SEMANTICS_VERSION = 2` in `shared/engine.ts`) through the freeze. Any change the ruling calls for is made later as a new semantics version, with the reference calculator, oracle and figures regenerated together, and the original ruling stays published beside it.

A ruling that agrees is published on the same terms, so readers see the full text either way.
