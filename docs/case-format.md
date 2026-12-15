# As-Found case JSON, version 1

In the configured Jira space, open **Lab → Import case**. Choose a UTF-8 JSON file, select **Preview case**, and review the calibration paths, recorded lots and look-back results. Select **Import** with the case title to save. You can reopen an imported case from the list on the same page. Case access works before sample creation and when sample records are unavailable to you.

Start with the complete [pressure case](../forge/test/fixtures/cases/pressure.json) or [torque case](../forge/test/fixtures/cases/torque.json). Both are independently authored synthetic cases.

## Document schema

The named fields below are required unless marked `?`. Arrays can appear in any dependency order. Fields and enum values are case-sensitive. Unknown fields and duplicate JSON member names are rejected throughout the document.

```text
Case = {
  version: 1,
  caseId: Id,
  title: Text(200),
  instruments: Instrument[1..128],
  calibrations: Calibration[0..256],
  lots: Lot[0..128],
  measurements: Measurement[0..500],
  evidence: Evidence[0..256]
}

Instrument = {
  id: Id,
  kind: "standard" | "instrument",
  unit: Unit,
  nominal?: Number,
  resolution?: PositiveNumber
}

Calibration = {
  id: Id,
  instrumentId: Instrument.id,
  standardId?: Instrument.id,
  unit: Unit,
  at: Timestamp,
  validUntil?: Timestamp,
  link: "offset" | "relative",
  point?: PositiveNumber,
  result: "pass" | "fail",
  asFound: Number,
  asFoundU: NonNegativeNumber,
  k: PositiveNumber,
  adjusted: Boolean,
  asLeft?: Number,
  asLeftU?: NonNegativeNumber
}

Lot = {
  id: Id,
  customer: Text(200),
  shipped: Boolean,
  specifications: Specification[1..128]
}

Specification = {
  instrumentId: Instrument.id,
  unit: Unit,
  lower: Number,
  upper: Number,
  U: NonNegativeNumber,
  k: PositiveNumber,
  decisionRule: { kind: "simple" } | { kind: "guarded", guardBand: NonNegativeNumber }
}

Measurement = {
  id: Id,
  instrumentId: Instrument.id,
  unit: Unit,
  at: Timestamp,
  value: Number,
  lot: Lot.id
}

Evidence = {
  id: Id,
  instrumentId: Instrument.id,
  at: Timestamp,
  kind: "maintenance" | "deviation",
  reference: Text(512),
  summary: Text(2000)
}
```

- `Id` is 1–128 characters matching `[A-Za-z0-9][A-Za-z0-9._:-]*`. Entity IDs must be unique across the five collections within each case. `caseId` identifies the saved case within the Jira space. `Text(n)` is a nonblank string up to `n` UTF-16 code units. `Unit` is nonblank text up to 32 code units without surrounding whitespace.
- `Timestamp` is a real Gregorian date and time with a timezone, such as `2026-03-02T08:00:00Z` or `2026-03-02T09:00:00.125+01:00`. Timestamps are stored in UTC. A calibration must occur before its `validUntil` and each instrument has at most one calibration at an instant.
- Numbers are finite JSON numbers with magnitude at most `1e12` and use JavaScript Number precision when parsed. Coverage factors `k` and comparison loads `point` must be at least `1e-12`. Imported case decisions compare guard bands and decimal corrections without an acceptance tolerance. Recurring ratios and uncertainty propagation use numerical estimates. `U`, `asFoundU` and `asLeftU` are expanded uncertainties. The engine converts them to standard uncertainties using `U / k`.
- Every standard requires a nominal value. `standardId` is the recorded reference for that calibration and can refer to an instrument serving as a transfer reference. References must resolve within the case and the combined ancestry must be acyclic. A bare certificate observation omits `standardId`. Adjustment requires `standardId`, `asLeft` and `asLeftU`. Record the two as-left fields together whenever available.
- Calibration errors and uncertainties use the subject instrument's unit. Record actual minus assigned for a standard and indication minus true value for an instrument. A `point` uses the reference's unit on a linked row and the subject's unit on a bare row. Supply an explicit positive comparison load when the engine cannot derive one. Equal unit labels are supported across a reference link. The existing engine also converts its supported mass units (`µg`, `μg`, `ug`, `mg`, `g`, `kg`). Use one consistent unit label along pressure and torque chains.
- Each lot records one specification per permitted instrument. `lower < upper`. A guard band can narrow each edge by up to half the specification width. Measurements and specifications must use their instrument's exact unit label. The case derives release limits, measurement uncertainty and customer/shipment evidence from the named lot and instrument rather than duplicating them in measurement rows.
- Dated evidence links to an instrument through `instrumentId`. `reference` can hold a CMMS work order or QMS deviation identifier. Review these entries alongside the traceability chain. The engine derives its saved assessment from calibration observations and recorded release data. An event date alone establishes neither fault onset nor disposition.
- V1 accepts up to 16 failed calibrations per case and up to 256 KiB of UTF-8 JSON before and after normalization. Preview also checks the escaped request, calculation work and saved report size. Split independent chains into separate cases if the calculation or report exceeds its budget. Errors show collection rows starting at one, for example `lots[2].specifications[1].decisionRule.guardBand`.

## Saved cases and amendments

Preview uses the space's saved look-back policy for a new file. Import revalidates the file and checks that the preview matches. It stores the complete case and its policy together in Forge SQL. Previewing the original document again shows the saved case, including later CSV amendments. You can preview different content under the same ID. To save it as a separate investigation, set a new `caseId`.

Use **Amend case measurements** on a saved case for CSV amendments. The five columns are `id,instrumentId,at,value,lot`. The preview compares the current and recomputed outcomes. Save checks the case revision, and the original lot and instrument of an existing measurement stay fixed. If the revision changes, **Reload current case** retains the CSV for another preview. New readings require a recorded lot specification. Shipment status, limits and calibration changes belong in a new case document.

**Reload cases** and Lab **Refresh** retrieve the open case and its selected calibration. Use **Load more cases** to continue through the saved case list.

Imported cases are scoped to the configured Jira space. Browse permission gates reads and Edit permission gates writes. The saved case lives in Lab and produces computed evidence for qualified review. Jira holds, notices, releases and agent registration remain separate actions outside this import workflow. **Reset sample lab** applies only to the sample.

## Reproduce the file-only review

With Step selected in the space, the pressure fixture has two **Now fails** and one **Still conforms**, and puts **Harbor Components** on the shipped-customer review list. The torque fixture has one of each verdict and puts **Northline Drives** on that list.

On a copy of the pressure fixture, edit one input at a time and preview again.

| JSON edit | Expected Step result |
| --- | --- |
| Replace every `PRS-GAUGE-42` with `REVIEWER-GAUGE-900` | The renamed gauge appears in the chain, with the same verdicts. |
| Change `PRS-TRANSFER-MAR.at` to `2025-12-01T08:00:00.000Z` | No measurements fall in the suspect chain's window. |
| Set `SEAL-2605-A.shipped` to `false` | Both failures remain and the shipped-customer review list is empty. |
| Set each specification's `upper` to `103` | Three conform and none fail, with no shipped customer flagged. |

The expected results are asserted in [case-format.test.ts](../forge/test/case-format.test.ts). Import and reset isolation are exercised through the resolver and SQL adapter in [database.test.ts](../forge/test/database.test.ts).
