# Compound case: two failed references on one shipped lot

`forge/test/fixtures/cases/compound.json` is a fictional valve actuator case with 6 instruments, 8 calibrations, 2 lots, 10 measurements and 2 deviation records. It imports unchanged through Lab, Import case under the Step policy. `forge/test/compound-case.test.ts` checks every figure on this page through the existing case import and measurement amendment handlers, using an independent calculation from the recorded tolerances, guard bands and as-found errors.

## Case design

- Pressure chain: primary standard `PRS-REF-01` (nominal 100 kPa) failed on 19 October 2026 with as-found +2 kPa. Its reporting error is -2 kPa. The adjusted offset links at 100 kPa with as-left 0, `PRS-XFER-MAR` on 2 March and `PRS-GAUGE-APR` on 6 April, carry -2 kPa to `PRS-GAUGE-03`.
- Torque chain: reference standard `TRQ-REF-01` (nominal 100 Nm) failed on 9 November 2026 with as-found +0.5 Nm. Its reporting error is -0.5 Nm. `TRQ-XFER-MAR` on 9 March is an adjusted relative link at 100 Nm, so the error becomes a span of -0.5 / 100 = -0.005 per Nm. `TRQ-WRENCH-APR` on 13 April is an adjusted relative link at 50 Nm, which keeps that -0.005 span for `TRQ-WRENCH-03`.

`VALVE-2605-A` (customer Kestrel Hydraulics, shipped) has three readings on `PRS-GAUGE-03` and three on `TRQ-WRENCH-03` in May 2026. `VALVE-2603-B` (customer Bramwell Assemblies, shipped) is the control lot. Its two pressure readings (25 March) and two torque readings (27 March) were taken on the same gauges before their April calibrations against the suspect chains, so neither engine exposure window, which starts at the April calibration, contains them. All four recorded control values are inside their limits: 98.0 and 98.6 kPa, and 49.5 and 49.8 Nm. The control lot readings conform even after correcting for the inherited pre-April errors, -2.1 kPa on the pressure gauge and -0.45 Nm on the torque wrench.

## Import result under Step

| Failed calibration | Source | In window | Still conforms | Now fails | Indeterminate | Other | Customer on review | Held |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `PRS-REF-FAIL` | Pressure | 3 | 2 | 1 | 0 | 0 | Kestrel Hydraulics (`VALVE-2605-A`) | none |
| `TRQ-REF-FAIL` | Torque | 3 | 1 | 1 | 1 | 0 | Kestrel Hydraulics (`VALVE-2605-A`) | none |

Both reports put the same shipped lot `VALVE-2605-A` on the review list. The control lot `VALVE-2603-B` appears in neither report and has no review.

### Hand calculations

Pressure limits: 97 to 101 kPa, simple rule. Bias is -2 kPa, so corrected = reading + 2.

| Measurement | Reading (kPa) | Bias (kPa) | Corrected (kPa) | Step verdict | Overall |
| --- | ---: | ---: | ---: | --- | --- |
| `PRS-READ-01` | 100 | -2 | 102 | fails (102 > 101) | now fails |
| `PRS-READ-02` | 98 | -2 | 100 | conforms | still conforms |
| `PRS-READ-03` | 97.5 | -2 | 99.5 | conforms | still conforms |

Torque limits: 48 to 50.5 Nm, guarded with guard band 0.1. Conform inside 48.1 to 50.4; fail beyond 47.9 or 50.6. Bias is -0.005 times the reading.

| Measurement | Reading (Nm) | Bias (Nm) | Corrected (Nm) | Step verdict | Overall |
| --- | ---: | ---: | ---: | --- | --- |
| `TRQ-READ-01` | 50.38 | -0.2519 | 50.6319 | fails (50.6319 > 50.6) | now fails |
| `TRQ-READ-02` | 50.3 | -0.2515 | 50.5515 | indeterminate (between 50.4 and 50.6) | indeterminate |
| `TRQ-READ-03` | 50 | -0.25 | 50.25 | conforms | still conforms |

## Measurement amendment

Import the fixture under Step, then preview this CSV in Amend case measurements:

```csv
id,instrumentId,at,value,lot
PRS-READ-01,PRS-GAUGE-03,2026-05-04T10:00:00.000Z,98.5,VALVE-2605-A
```

Preview at `PRS-REF-FAIL` shows `PRS-READ-01` corrected from 102 to 100.5 kPa, so it conforms. The pressure report then has 3 still conforms, 0 now fails, and no customer on review. Previewing does not save. Saving the amendment creates a new case revision.

After saving, the torque report is unchanged: `TRQ-REF-FAIL` still gives 1 still conforms, 1 now fails, 1 indeterminate, and keeps Kestrel Hydraulics (`VALVE-2605-A`) on the review list because `TRQ-READ-01` and `TRQ-READ-02` still need review. The lot stays on review through the surviving torque cause after the pressure finding is cleared.

Imported-case review is not live Jira release enforcement. This review list is a Lab record for human follow-up. Release validation, holds, notices and agent registration use their separate sample workflow.

## Reproduce locally

Run from `forge`:

```text
npm run build
npx tsc && node --test dist/forge/test/compound-case.test.js
```

The test compiles from `forge/test/compound-case.test.ts`. The build also prepares generated files needed by the test compiler; `npm test` runs the whole Forge suite.
