# Comparison with the application

The first three reference runs were frozen in `cc89553` before the application comparison. The saved-onset amendment was added in `231fe30`. [The Forge test](../../forge/test/v3-reference.test.ts) checks both exports through the product CSV parser and compares the saved, July preview, amended and saved-onset amended Step assessments (the last takes its July onset from the saved calibration, the path the product uses). Across the four runs it matches 284 row positions, including 24 out-of-scope positions, plus every flagged ID, lot count and shipped-customer and lot association. Step error and corrected mass and the two Bounded corrected endpoints agree within 0.00000001 mg.

## Expanded uncertainty

The initial comparison found one numerical difference per in-scope row in each run, 195 row-scenario differences in all. Both ends of the Step uncertainty pair carry the same value in this sample. The [frozen workbook](v3-reference.csv) used an additive as-left uncertainty in mg at each adjustment, combined in quadrature before transferring the parent contribution onward. The product treats the as-left residual uncertainty for a relative calibration as the uncertainty of a span coefficient. [The G3 formula](../g3-reviewer-packet.md#2-common-arithmetic-already-in-use-context-only) gives separate offset and span terms. Its rounded worked example does not specify which term carries that residual.

If the as-left result is a span observation made at calibration load `p`, divide its standard uncertainty by `p` to obtain the span coefficient's standard uncertainty. Then multiply by the measured load `v` before combining. In this v3 chain each relative link carries the upstream coefficient to the next item, so the scale ratios telescope. A source at comparison load `p` contributes `(U/k)*(v/p)` at the final weighing. The workbook shows both conventions for all three scenarios. The test compares the application's uncertainty to the independently calculated span value.

| Scope of difference | In scope per scenario | Different from additive convention |
| --- | ---: | ---: |
| BAL-01 | 23 | 23 |
| BAL-02 | 19 | 19 |
| BAL-03 | 12 | 12 |
| DOSE-01 | 11 | 11 |

For `GP-DOSE01-03`, the span convention gives `SQRT(15^2+(1*50031/50000)^2+(0.05*50031/100000)^2+(0.1*50031/100000)^2)` = **15.033441697 mg**, compared with **15.033462881 mg** under the additive convention. The largest absolute difference is **0.000088913 mg** on `GP-DOSE01-05` in each scenario. The two values can be compared row by row in the workbook. The fixed guard band determines these verdicts, so none of the uncertainty differences changes which results, lots or customers require review.

A qualified human reviewer still needs to confirm which uncertainty convention the fictional certificates support and which assumptions are appropriate in practice. The uncertainty comparison covers the displayed Step interval.
