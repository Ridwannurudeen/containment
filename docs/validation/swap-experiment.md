# BAL-01 value-swap experiment

The plan's cross-lot experiment reproduces **151 pairs preserving the verdict totals, 52 changing which measurements require review, and 16 changing which shipped customers require review**.

## Method

1. Start each trial with the original fictional mass-v3 inputs and the unpinned saved Step policy. Select the 23 BAL-01 readings that use the June adjustment against REF-100G. The six earlier BAL-01 readings depend on REF-B.
2. Visit every unordered pair from different lots once. Q2 contributes 3 readings, Q3 contributes 13, and Q4 contributes 7. There are `3×13 + 3×7 + 13×7 = 151` pairs.
3. Exchange only the two recorded mass values. Recalculate all 71 rows with the [reference calculator](reference/calculate.mjs). Compare the counts of conform, fail, indeterminate and out-of-scope rows with the baseline. For total-preserving pairs, compare the exact sets of flagged measurement IDs and of customers with at least one flagged shipped row.

Run `node docs/validation/reference/generate.mjs --swaps` from the repository root for the result of every pair. Filter to `bothInScope && crossLot` for the plan's cohort. The output shows total preservation, whether each set changed, and the names of any customers added or removed.

## Results

| Lot pairing | Eligible | Totals preserved | Flagged IDs changed | Shipped customers changed |
| --- | ---: | ---: | ---: | ---: |
| Q2 ↔ Q3 | 39 | 39 | 16 | 10 |
| Q2 ↔ Q4 | 21 | 21 | 8 | 6 |
| Q3 ↔ Q4 | 91 | 91 | 28 | 0 |
| All | **151** | **151** | **52** | **16** |

Q2 has one flagged reading, `GP-BAL01-03`. In all 16 customer-changing pairs, its high value moves to a previously conforming Q3 or Q4 reading, and a lower value moves to Q2. Customer B leaves the list. Customer C stays on the list because Q3 also has flagged readings from other instruments. The plan's six Q2/Q4 pairs count the customer-changing direction, from Q2 into Q4. Two other pairs move a flag in the reverse direction while B remains under review.

The [corrected export](corrected-export.csv) swaps `GP-BAL01-03` and `GP-BAL01-20`. Both runs have 49 conforming, 8 failing, and 8 indeterminate in-scope readings. Flagged counts in Q2 and Q4 change from 1 to 0 and 7 to 8, respectively. As a control, exchange `GP-BAL01-01` and `GP-BAL01-17`. The two values change while the verdict totals, flagged IDs, lot counts and shipped-customer set are identical.

## Wider census

| BAL-01 pairs considered | Pairs tested | Totals preserved | Preserving totals and changing flagged IDs | Preserving totals and changing shipped customers |
| --- | ---: | ---: | ---: | ---: |
| Any lot, both in scope | 253 | 253 | 90 | 16 |
| Different lots, including earlier REF-B readings | 289 | 259 | 52 | 16 |
| Any lot, including earlier REF-B readings | 406 | 376 | 90 | 16 |

Of the 138 mixed-epoch pairs, 30 move one of the five flagged post-adjustment values to an out-of-scope row and change the totals. Each of the six earlier values conforms when placed in a June-adjustment row. The 15 pairs of two out-of-scope rows leave the review results unchanged.
