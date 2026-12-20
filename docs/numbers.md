# Mass-v3 sample numbers

These are the figures for the fictional `mass-v3` sample, the sample Create recommends for a fresh install.
Every figure below is recomputed from the engine by `forge/test/numbers.test.ts`, which reads this file and
fails if a documented result disagrees. `forge/test/containment.test.ts` checks the saved Lab evidence hashes.

Each scenario starts with the fictional sample and the saved Step policy. Measurements count recorded
weighings. Review counts follow the engine's flagged verdicts.

- **Baseline** runs the saved assessment.
- **July 14 preview** uses the asset-tag event as a hypothetical fault onset in a read-only preview.
- **Corrected export** applies the laboratory's corrected values before running the saved assessment.
- **July 14 saved** is the saved assessment after a second person approves the linked ticket's date as the
  onset. It gives the same figures as the preview, because the preview is what saving applies.
- **Saved, amended export** starts from the saved onset and applies the post-July amendment pair.

## Assessment inputs

| Input | Value |
|---|---|
| Failed standard | REF-100G |
| Failed calibration (UTC) | 2026-11-18T09:00:00.000Z |
| As-found error (mg) | 80 |
| Policy | Step |
| Asset-tag event | EV-0714-TAG |
| Preview onset (UTC) | 2026-07-14T09:00:00.000Z |
| Saved onset (UTC) | 2026-07-14T09:00:00.000Z |

## Results

| Figure | Baseline | July 14 preview | Corrected export | July 14 saved | Saved, amended export |
|---|---:|---:|---:|---:|---:|
| Measurements | 71 | 71 | 71 | 71 | 71 |
| In scope | 65 | 65 | 65 | 65 | 65 |
| Still conform | 49 | 54 | 49 | 54 | 54 |
| Now fail | 8 | 4 | 8 | 4 | 4 |
| Indeterminate | 8 | 7 | 8 | 7 | 7 |
| Other verdicts | 0 | 0 | 0 | 0 | 0 |
| Require review | 16 | 11 | 16 | 11 | 11 |
| GP-26Q1 requiring review | 0 | 0 | 0 | 0 | 0 |
| GP-26Q2 requiring review | **1** | 0 | **0** | 0 | 0 |
| GP-26Q3 requiring review | 8 | 5 | 8 | 5 | **4** |
| GP-26Q4 requiring review | **7** | 6 | **8** | 6 | **7** |
| Shipped customers requiring review | **B, C** | C | **C** | C | C |
| Unshipped lots requiring review | GP-26Q4 | GP-26Q4 | GP-26Q4 | GP-26Q4 | GP-26Q4 |

The corrected export leaves the verdict totals unchanged. Customer B leaves the review list, and one
additional GP-26Q4 measurement requires review. The calculation identifies lots for review. A Jira hold
requires a separate action.

## Evidence hashes after the calculation upgrade

Calculation semantics version 2 preserves all 213 reference verdicts across the three scenarios,
including the out-of-scope rows. These hashes come from Forge's saved Lab, read-only July preview and
saved CSV correction. The Lab orders records for calculation before computing their report hashes.

| Scenario | Version 2 hash |
|---|---|
| Baseline | `054dcd29d3942b943cd35800f0279d401660c7f912d99b9e31b2516afb0e521f` |
| July 14 preview | `8660c075fa2dd9f738fd32fc09bc3417660786f9f5fde520caa7d02f92736856` |
| Corrected export | `5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72` |

## Raw fixture evidence hashes

The engine test also records hashes using the original fixture input order. The earlier raw fixture
hashes were recorded on `8321d64`.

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

## Saved onset

The 14 July event is a fixed-asset audit ticket linked to REF-100G. A person proposes it; a different person
approves it. Once saved, the look-back, holds, notices and the release gate use 14 July. Review falls from 16 to
11 and customer B leaves the list. A hold or approval made before the onset was saved no longer matches the
evidence and needs renewing. In the sample the fictional sample technician proposes it, so a judge working
alone is the second person.

## Saved-onset amendment

With the onset saved, every in-scope BAL-01 reading conforms, so the exchange of `GP-BAL01-03` and `GP-BAL01-20` no
longer changes any review set. The amendment pair for the saved onset exchanges the recorded values of two
BAL-03 weighings, both after 14 July, in lots GP-26Q3 and GP-26Q4. Verdict totals stay 54, 4 and 7. One
flagged result moves from GP-26Q3 into the held lot GP-26Q4.

```csv
id,instrumentId,at,value,lot
GP-BAL03-03,BAL-03,2026-09-15T09:00:00.000Z,99964,GP-26Q3
GP-BAL03-06,BAL-03,2026-10-06T09:00:00.000Z,100055,GP-26Q4
```

| Measurement | At | Lot | Recorded (mg) | Amended (mg) |
|---|---|---|---:|---:|
| GP-BAL03-03 | 2026-09-15T09:00:00.000Z | GP-26Q3 | 100055 | 99964 |
| GP-BAL03-06 | 2026-10-06T09:00:00.000Z | GP-26Q4 | 99964 | 100055 |

## Numbers that moved

None. Every earlier figure keeps its value; the two columns and the amendment tables are new.

## Thermal sample: sterilisation temperature chain (fictional)

The fictional thermal sample is offered at Create as "Sterilisation temperature chain (fictional)",
beside mass-v3 and mass-v2. It is a separate chain in degrees Celsius through the same look-back and
gate, with no fictional technician hold. Every figure below is recomputed from the engine by
`forge/test/thermal-reference.test.ts` and matches the independent reference calculator run in
[expected-thermal.md](validation/expected-thermal.md).

### Thermal inputs

| Input | Value |
|---|---|
| Sample | Sterilisation temperature chain (fictional) |
| Failed instrument | REF-PRT |
| Failed calibration (UTC) | 2026-10-07T09:00:00.000Z |
| As-found error (degrees Celsius) | 0.5 |
| Policy | Step |
| Deviation event | EV-PRT-0902-DEV |
| Deviation date (UTC) | 2026-09-02T09:00:00.000Z |

### Thermal results

| Figure | Saved Step | September 2 preview |
|---|---:|---:|
| Recorded readings | 25 | 25 |
| In the look-back | 25 | 25 |
| Still conform | 21 | 25 |
| Now fail | 4 | 0 |
| Indeterminate | 0 | 0 |
| Other verdicts | 0 | 0 |
| Require review | 4 | 0 |
| ST-2606 requiring review | 0 | 0 |
| ST-2607 requiring review | 0 | 0 |
| ST-2608 requiring review | 2 | 0 |
| ST-2609 requiring review | 1 | 0 |
| ST-2610 requiring review | 1 | 0 |
| Shipped customers requiring review | A, B | none |
| Unshipped lots requiring review | ST-2610 | none |

The four flagged readings are AC2-02, AC2-03, AC2-05 and AC2-08. REF-PRT reads 0.5 degrees Celsius
high from its October recalibration, and the probes adjusted against it read high at the 121 to 124
degrees Celsius hold band, so their recorded hold minima overstate the chamber temperature.
Lots ST-2606, ST-2607, ST-2608 and ST-2609 are shipped; lot ST-2610 is unshipped.

With the 2 September deviation saved as the onset (proposed by one person and approved by another),
the August probe calibration reads against the July ice point (+0.006 degrees Celsius) instead of
the October failure (+0.5 degrees Celsius), and every one of the 25 readings conforms.
