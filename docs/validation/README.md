# Recheck the fictional mass-v3 look-back

[Frozen answers](expected-v3.md) show each recorded measurement across the saved Step policy, the July 14 preview, the corrected export, and the saved-onset run (the July 14 onset saved from a linked ticket, then an amended export). The [reference workbook](v3-reference.csv) gives one row per weighing, with the original inputs and saved-policy arithmetic. The [original](original-export.csv), [corrected](corrected-export.csv) and [saved-onset amended](onset-amended-export.csv) exports contain the same 71 measurement identities. Only the values of `GP-BAL01-03` and `GP-BAL01-20` differ in the corrected export, and only those of `GP-BAL03-03` and `GP-BAL03-06` in the saved-onset one.

The [input transcription](reference/sample.mjs) comes from `sampleLabV3()` at base commit `b88400d` and the July date and correction in [docs/numbers.md](../numbers.md). The [calculator](reference/calculate.mjs) uses plain Node.js, the transcribed records and the published rules. Run `node docs/validation/reference/generate.mjs --check` from the repository root to reproduce and verify the five tracked artifacts.

## Formula workbook

[mass-v3-oracle.xlsx](mass-v3-oracle.xlsx) recomputes all four runs with live spreadsheet formulas. Its Practitioner Pack tab holds the REF-100G history, the five adjustments, the tolerances and guard-band rule, the saved onset, the lot-to-customer map, an answer key that mirrors the results table in [docs/numbers.md](../numbers.md), and the original, corrected and saved-onset amended export CSVs. Each scenario tab (Saved Step, July 14 preview, Corrected export, Onset amended export) has the 71 measurements. Columns A to W follow the reference workbook, so column M holds the verdict formula from step 5 below. Columns X to AO show the calibration path, the bracketing observations, the onset pin, the propagated uncertainty and the review flag. On the corrected and amended tabs the value column refers back to Saved Step, so each exchange appears as a reference to the other row. The July 14 preview and Onset amended export tabs also take the saved onset in cell `AR2`. Change an input on the Practitioner Pack and every tab recalculates. The formulas use only IF, AND, OR, NOT, MIN, MAX, SQRT, INDEX, MATCH, COUNTA, COUNTIF, COUNTIFS and MID.

Run `node docs/validation/reference/generate-oracle.mjs --check` to rebuild the workbook from the calculator and compare it with the committed file. The generator refuses to write a workbook whose formulas disagree with the calculator. `forge/test/oracle.test.ts` reads the file with its own formula evaluator. It checks each cached value against its formula, every column of the reference workbook and the numbers.md answer key.

## Spreadsheet setup

1. Import the workbook as comma-delimited text. Keep IDs, lot codes and UTC timestamps as text. Use a locale that interprets the decimal point in the mass and uncertainty columns.
2. Read the calibration IDs from child to parent. Evaluate the parent's error at the child's adjustment time. `root_use_at` is the adjustment directly against REF-100G. If the path ends at REF-B, the measurement has no verdict for the REF-100G failure.
3. Use the two observations bracketing the root use. Step uses the later one and Bounded keeps both corrected endpoints. For the July preview, use the April reading at both endpoints for the June adjustment. Earlier completed gaps keep their own observations. After the pin, the August commissioning still uses the November failure for Step and the held April state for the earlier endpoint.
4. For a direct balance at reading `v`, use bias `-d*v/100000`, where `d` is the REF-100G deviation in mg. Subtract the bias from `v`. For DOSE-01, carry the BAL-03 bias at the 50,000 mg adjustment load, then multiply by `v/50000`. Store the smaller and larger corrected endpoints as the Bounded interval.
5. In the baseline worksheet, `H` and `I` are the lower and upper limits, `L` is the guard band, `T` the Step-corrected value, and `V:W` the Bounded endpoints. With the headers on row 1, use this formula and fill down. All mass-v3 readings originally met their inner guard limits, so the G3 “not made worse” condition reduces to the same Bounded check.

   ```text
   =IF(P2="","out of scope",IF(AND(V2>=H2+L2,W2<=I2-L2),"conform",IF(OR(T2<H2-L2,T2>I2+L2),"fail","indeterminate")))
   ```

6. To reproduce the frozen workbook's expanded Step uncertainty, use `u=U/k` at each source. Scale the inherited standard uncertainty by the same load ratio as the bias, combine it in quadrature with the local calibration residual and measurement components, then multiply by the measurement's `k`. This treats each as-left residual uncertainty as a local additive component. The product treats those components as span uncertainties measured at the calibration load. The [comparison](comparison.md) gives the formula and worked example for the workbook's span columns. Both conventions assume independent terms. The fixed guard band determines the verdict, while expanded uncertainty describes coverage.
7. Filter the verdict to `fail` or `indeterminate` and count IDs by lot. Filter those rows to `shipped=true` before taking unique customers. For the preview and correction use `july_verdict` and `corrected_verdict`, respectively. The [swap experiment](swap-experiment.md) tests how often the review lists can change with identical verdict totals.

## Worked checks

| Row | Hand calculation | Saved Step verdict |
| --- | --- | --- |
| `GP-BAL01-PRE-01` | January BAL-01 adjustment used REF-B. | Out of scope |
| `GP-BAL02-01` | On 2 March the root use was bracketed by February +0.04 mg and March +0.06 mg. Corrected Bounded range is 100014.0400056 to 100014.0600084 mg, within 99900.2 to 100099.8 mg. This earlier gap is complete before July 14. | Conform |
| `GP-BAL01-03` | `100034 + 80*100034/100000 = 100114.0272` mg, above 100100.2 mg. July holds +0.05 mg from April, giving 100034.050017 mg at both endpoints. In the corrected export the reading is 100015 mg and even the saved Step correction gives 100095.012 mg. | Fail, then conform in each alternate run |
| `GP-BAL01-14` | `100020 + 80*100020/100000 = 100100.016` mg, between 100099.8 and 100100.2 mg. | Indeterminate |
| `GP-DOSE01-03` | BAL-03's Step error at the 50 g adjustment load was −40 mg. At 50031 mg the propagated error is −40.0248 mg, so the correction gives 50071.0248 mg, above the 50065 mg outer limit. Expanded Step uncertainty is `SQRT(15^2+1^2+((50031/50000)^2)*(0.05^2+(0.1/2)^2))` ≈ 15.033462881 mg. | Fail |

Use the unrounded inputs for hand calculations. CSV arithmetic is shown to nine decimal places. The July 14 date is a screening assumption derived from a linked event. Once a second person approves it as the saved onset, the saved look-back uses it and the 16 results needing review become 11 (customer B is cleared). BAL-01 was adjusted before the label, so every in-scope BAL-01 reading then conforms and the `GP-BAL01-03` and `GP-BAL01-20` exchange preserves every verdict. The saved-onset export exchanges two BAL-03 weighings after the label, in lots GP-26Q3 and GP-26Q4. The verdict totals stay 54, 4 and 7, one flagged result moves from GP-26Q3 (5 to 4) into the held GP-26Q4 (6 to 7), and the two flagged ID sets differ by those two measurements. In the spreadsheet, filter on `onset_amended_verdict`. The calculator covers this fictional sample and the stated model. No technical review by an independent metrologist has taken place; one is still needed to assess the method, assumptions and limits.

## Rules used

- **Sign convention.** Errors are reporting errors, r = indication minus true value. A standard's as-found deviation d (actual minus assigned) gives r = -d, so a standard 80 mg heavy makes items adjusted against it read 80 mg low.
- **Error state.** An item's error at a load v is b = a + s·v, with offset a and span coefficient s. A relative link from a 100 g standard carries s = r / 100 000 mg.
- **Uncertainty.** u = U/k for each component. Independent components combine in quadrature: U′ = k_m · √((U_m/k_m)² + u_a² + (u_s·v)²). Correlation is not estimated.
- **Onset models between two observations** (labels on screen in brackets). Step ("Worst case") uses the next observation for the whole gap. Linear ("Gradual") interpolates in time. Bounded ("Unknown timing") keeps the envelope of both ends.
- **Decision rule.** Corrected value = v - b. Under a guarded rule with guard band g and limits L to H, a reading conforms if the whole corrected range lies from L + g to H - g, fails if it lies wholly above H + g or below L - g, and is otherwise indeterminate. U′ is displayed as a coverage interval; it is not added to g.
- **Row outcome.** "Not accepted at release" if the original value failed its rule; "still conforms" if Bounded conforms; "not made worse" if the Bounded corrected range, widened by g, stays within min(L, v - g) to max(H, v + g); "now fails" if the saved policy's model fails; otherwise "indeterminate". Flagged rows are "now fails", "indeterminate", and "not accepted at release" rows that were made worse.
- **Pinned onset.** Before the pin, only observations made before it count, and the latest measured state and its uncertainty are held until the pin. From the pin, Step uses the next observation, Linear interpolates from the held state and Bounded keeps their envelope. An observation exactly at the pin wins. A link exactly at the pin is treated as potentially affected.

The coverage terms follow the [GUM, sections 5 and 6](https://www.bipm.org/documents/20126/2071204/JCGM_100_2008_E.pdf/cb0ef43f-baa5-11cf-3f85-4dcd86f77bd6), and the guarded rule follows [ILAC G8:09/2019, sections 4.2 to 5.2](https://www.iasonline.org/wp-content/uploads/2021/03/ILAC_G8_09_2019.pdf). These references do not validate the computed disposition.
