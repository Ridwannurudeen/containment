# Recheck the fictional mass-v3 look-back

[Frozen answers](expected-v3.md) show each recorded measurement across the saved Step policy, the July 14 preview, and the corrected export. The [reference workbook](v3-reference.csv) gives one row per weighing, with the original inputs and saved-policy arithmetic. The [original](original-export.csv) and [corrected](corrected-export.csv) exports contain the same 71 measurement identities. Only the values of `GP-BAL01-03` and `GP-BAL01-20` differ.

The [input transcription](reference/sample.mjs) comes from `sampleLabV3()` at base commit `b88400d` and the July date and correction in [docs/numbers.md](../numbers.md). The [calculator](reference/calculate.mjs) uses plain Node.js, the transcribed records and the published rules. Run `node docs/validation/reference/generate.mjs --check` from the repository root to reproduce and verify the four tracked artifacts.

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

Use the unrounded inputs for hand calculations. CSV arithmetic is shown to nine decimal places. The July 14 date is a screening assumption derived from a linked event. The calculator covers this fictional sample and the stated model. A qualified human reviewer who is independent of the builders is still required to assess the method, assumptions and limits and sign the [G3 packet](../g3-reviewer-packet.md).

Rules used in this package are in the [metrology note](../m2-metrology.md) and [G3 arithmetic and onset sections](../g3-reviewer-packet.md#2-common-arithmetic-already-in-use-context-only).
