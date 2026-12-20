# Frozen thermal reference answers

These are the independent reference figures for the fictional thermal sample,
"Sterilisation temperature chain (fictional)". Both runs use Step. The second run assumes
the 2 September deviation on REF-PRT as a hypothetical fault onset in a read-only preview.
The probes are in degrees Celsius and adjust against REF-PRT by offset links, so the
reference adds the parent error without load scaling. Inputs are transcribed in
[reference/sample.mjs](reference/sample.mjs) and the sample is described in
[docs/numbers.md](../numbers.md). Verify with
`node docs/validation/reference/generate.mjs --check-thermal`.

| Figure | Saved Step | September 2 preview |
| --- | ---: | ---: |
| Recorded readings | 25 | 25 |
| In the look-back | 25 | 25 |
| conform | 21 | 25 |
| fail | 4 | 0 |
| indeterminate | 0 | 0 |
| out of scope | 0 | 0 |
| Other verdicts | 0 | 0 |
| Require review | 4 | 0 |
| ST-2606 requiring review | 0 | 0 |
| ST-2607 requiring review | 0 | 0 |
| ST-2608 requiring review | 2 | 0 |
| ST-2609 requiring review | 1 | 0 |
| ST-2610 requiring review | 1 | 0 |
| Shipped customers requiring review | A, B | none |
| Unshipped lots requiring review | ST-2610 | none |

The four flagged readings are AC2-02, AC2-03, AC2-05 and AC2-08. The first two are in lot
ST-2608, AC2-05 is in lot ST-2609 and AC2-08 is in the unshipped lot ST-2610. With the
2 September deviation pinned, the August probe calibration reads against the July ice point
instead of the October failure and every reading conforms. Lot ST-2610 is the unshipped lot
in both runs.

| Measurement | Instrument | At (UTC) | Recorded (degrees Celsius) | Saved Step | Step corrected | Step expanded U | September 2 preview | Lot |
| --- | --- | --- | ---: | --- | ---: | ---: | --- | --- |
| AC1-01 | TP-AC1 | 2026-06-11T09:00:00.000Z | 121.62 | conform | 121.614 | 0.269443872 | conform | ST-2606 |
| AC1-02 | TP-AC1 | 2026-06-18T09:00:00.000Z | 121.48 | conform | 121.474 | 0.269443872 | conform | ST-2606 |
| AC1-03 | TP-AC1 | 2026-06-25T09:00:00.000Z | 121.85 | conform | 121.844 | 0.269443872 | conform | ST-2606 |
| AC1-04 | TP-AC1 | 2026-07-02T09:00:00.000Z | 121.37 | conform | 121.364 | 0.269443872 | conform | ST-2607 |
| AC1-05 | TP-AC1 | 2026-07-09T09:00:00.000Z | 121.56 | conform | 121.554 | 0.269443872 | conform | ST-2607 |
| AC1-06 | TP-AC1 | 2026-07-16T09:00:00.000Z | 121.71 | conform | 121.704 | 0.269443872 | conform | ST-2607 |
| AC1-07 | TP-AC1 | 2026-07-23T09:00:00.000Z | 121.29 | conform | 121.284 | 0.269443872 | conform | ST-2607 |
| AC1-08 | TP-AC1 | 2026-07-30T09:00:00.000Z | 121.64 | conform | 121.634 | 0.269443872 | conform | ST-2607 |
| AC1-09 | TP-AC1 | 2026-08-06T09:00:00.000Z | 121.52 | conform | 121.514 | 0.269443872 | conform | ST-2608 |
| AC1-10 | TP-AC1 | 2026-08-13T09:00:00.000Z | 121.9 | conform | 121.894 | 0.269443872 | conform | ST-2608 |
| AC1-11 | TP-AC1 | 2026-08-20T09:00:00.000Z | 121.43 | conform | 121.424 | 0.269443872 | conform | ST-2608 |
| AC1-12 | TP-AC1 | 2026-08-27T09:00:00.000Z | 121.67 | conform | 121.664 | 0.269443872 | conform | ST-2608 |
| AC1-13 | TP-AC1 | 2026-09-03T09:00:00.000Z | 121.35 | conform | 121.344 | 0.269443872 | conform | ST-2609 |
| AC1-14 | TP-AC1 | 2026-09-10T09:00:00.000Z | 121.58 | conform | 121.574 | 0.269443872 | conform | ST-2609 |
| AC1-15 | TP-AC1 | 2026-09-17T09:00:00.000Z | 121.76 | conform | 121.754 | 0.269443872 | conform | ST-2609 |
| AC1-16 | TP-AC1 | 2026-09-24T09:00:00.000Z | 121.41 | conform | 121.404 | 0.269443872 | conform | ST-2609 |
| AC1-17 | TP-AC1 | 2026-10-01T09:00:00.000Z | 121.6 | conform | 121.594 | 0.269443872 | conform | ST-2610 |
| AC2-01 | TP-AC2 | 2026-08-13T09:00:00.000Z | 121.62 | conform | 121.12 | 0.273861279 | conform | ST-2608 |
| AC2-02 | TP-AC2 | 2026-08-20T09:00:00.000Z | 121.38 | fail | 120.88 | 0.273861279 | conform | ST-2608 |
| AC2-03 | TP-AC2 | 2026-08-27T09:00:00.000Z | 121.15 | fail | 120.65 | 0.273861279 | conform | ST-2608 |
| AC2-04 | TP-AC2 | 2026-09-03T09:00:00.000Z | 121.71 | conform | 121.21 | 0.273861279 | conform | ST-2609 |
| AC2-05 | TP-AC2 | 2026-09-10T09:00:00.000Z | 121.44 | fail | 120.94 | 0.273861279 | conform | ST-2609 |
| AC2-06 | TP-AC2 | 2026-09-17T09:00:00.000Z | 121.83 | conform | 121.33 | 0.273861279 | conform | ST-2609 |
| AC2-07 | TP-AC2 | 2026-09-24T09:00:00.000Z | 121.56 | conform | 121.06 | 0.273861279 | conform | ST-2609 |
| AC2-08 | TP-AC2 | 2026-10-01T09:00:00.000Z | 121.27 | fail | 120.77 | 0.273861279 | conform | ST-2610 |
