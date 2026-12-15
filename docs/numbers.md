# Mass-v3 sample numbers

These are the figures for the fictional `mass-v3` sample, the sample Create recommends for a fresh install.
Every figure below is recomputed from the engine by `forge/test/numbers.test.ts`, which reads this file and
fails if a documented result disagrees.

Each scenario starts with the fictional sample and the saved Step policy. Measurements count recorded
weighings. Review counts follow the engine's flagged verdicts.

- **Baseline** runs the saved assessment.
- **July 14 preview** uses the asset-tag event as a hypothetical fault onset in a read-only preview.
- **Corrected export** applies the laboratory's corrected values before running the saved assessment.

## Assessment inputs

| Input | Value |
|---|---|
| Failed standard | REF-100G |
| Failed calibration (UTC) | 2026-11-18T09:00:00.000Z |
| As-found error (mg) | 80 |
| Policy | Step |
| Asset-tag event | EV-0714-TAG |
| Preview onset (UTC) | 2026-07-14T09:00:00.000Z |

## Results

| Figure | Baseline | July 14 preview | Corrected export |
|---|---:|---:|---:|
| Measurements | 71 | 71 | 71 |
| In scope | 65 | 65 | 65 |
| Still conform | 49 | 54 | 49 |
| Now fail | 8 | 4 | 8 |
| Indeterminate | 8 | 7 | 8 |
| Other verdicts | 0 | 0 | 0 |
| Require review | 16 | 11 | 16 |
| GP-26Q1 requiring review | 0 | 0 | 0 |
| GP-26Q2 requiring review | **1** | 0 | **0** |
| GP-26Q3 requiring review | 8 | 5 | 8 |
| GP-26Q4 requiring review | **7** | 6 | **8** |
| Shipped customers requiring review | **B, C** | C | **C** |
| Unshipped lots requiring review | GP-26Q4 | GP-26Q4 | GP-26Q4 |

The corrected export leaves the verdict totals unchanged. Customer B leaves the review list, and one
additional GP-26Q4 measurement requires review. The calculation identifies lots for review. A Jira hold
requires a separate action.

## Evidence hashes after the calculation upgrade

Calculation semantics version 2 preserves all 213 reference verdicts across the three scenarios,
including the out-of-scope rows. The hashes change because the calculation version is part of the
report identity and the engine keeps corrections exact through the decision. These hashes come from
the Forge Look-back calculation. The earlier values were recorded on `8321d64`.

| Scenario | Earlier hash | Version 2 hash |
|---|---|---|
| Baseline | `bb99cc31b589e882cc1baa526ed5f8c41ac8b9aa800957123067a8e91052ee21` | `d0ad6f47c2c4a6474efcaa93ecb956bdfb7b595d9788b5ae5560c0c88353efa8` |
| July 14 preview | `6be6523ff84d2fb197f7bca466a8db08b33cc5f33ce0af13cf2d687ee8454bfb` | `65613ffb78eb618d97cba0d9878b9a4d707b92db4564831219ef32357005b959` |
| Corrected export | `179bac82af1f4611b3ed3a47fb896d3b2d778437a86c9fc6412e11f4fc0f22ea` | `f1fd3e6a17685daf3a52f65862be31ecca9640dc4a8c8daed85b15b928f47d98` |

## Lots

| Lot | Customer | Shipment |
|---|---|---|
| GP-26Q1 | A | shipped |
| GP-26Q2 | B | shipped |
| GP-26Q3 | C | shipped |
| GP-26Q4 | A | unshipped |

## Corrected export

The export swaps the recorded values of two existing measurements. Their identities, timestamps and lots do
not change.

```csv
id,instrumentId,at,value,lot
GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100015,GP-26Q2
GP-BAL01-20,BAL-01,2026-10-22T09:00:00.000Z,100034,GP-26Q4
```

| Measurement | At | Lot | Recorded (mg) | Corrected (mg) |
|---|---|---|---:|---:|
| GP-BAL01-03 | 2026-06-25T09:00:00.000Z | GP-26Q2 | 100034 | 100015 |
| GP-BAL01-20 | 2026-10-22T09:00:00.000Z | GP-26Q4 | 100015 | 100034 |
