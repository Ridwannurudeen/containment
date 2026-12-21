# Containment case JSON, version 1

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
- Calibration errors and uncertainties use the subject instrument's unit. Record actual minus assigned for a standard and indication minus true value for an instrument. A `point` uses the reference's unit on a linked row and the subject's unit on a bare row. Supply an explicit positive comparison load when the engine cannot derive one. Equal unit labels are supported across a reference link. Reference links also convert between linear units of one physical dimension, with case-sensitive labels: mass (`µg`, `μg`, `ug`, `mg`, `g`, `kg`), pressure (`Pa`, `hPa`, `kPa`, `MPa`, `bar`, `mbar`), torque (`mNm`, `mN·m`, `cNm`, `cN·m`, `Nm`, `N·m`, `kNm`, `kN·m`), length (`µm`, `μm`, `um`, `mm`, `cm`, `m`), force (`mN`, `N`, `kN`) and electrical (`µV`, `μV`, `uV`, `mV`, `V`, `kV`; `µA`, `μA`, `uA`, `mA`, `A`; `mΩ`, `mOhm`, `Ω`, `Ohm`, `kΩ`, `kOhm`, `MΩ`, `MOhm`). Units of different dimensions, unknown units and affine temperature (`°C`, `K`, `°F`) do not convert across a link; use one consistent unit label for those chains.
- Each lot records one specification per permitted instrument. `lower < upper`. A guard band can narrow each edge by up to half the specification width. Measurements and specifications must use their instrument's exact unit label. The case derives release limits, measurement uncertainty and customer/shipment evidence from the named lot and instrument rather than duplicating them in measurement rows.
- Dated evidence links to an instrument through `instrumentId`. `reference` can hold a CMMS work order or QMS deviation identifier. Review these entries alongside the traceability chain. The engine derives its saved assessment from calibration observations and recorded release data. An event date alone establishes neither fault onset nor disposition.
- V1 accepts up to 16 failed calibrations per case and up to 256 KiB of UTF-8 JSON before and after normalization. Preview also checks the escaped request, calculation work and saved report size. Split independent chains into separate cases if the calculation or report exceeds its budget. Errors show collection rows starting at one, for example `lots[2].specifications[1].decisionRule.guardBand`.

## Saved cases and amendments

Preview uses the space's saved look-back policy for a new file. Import revalidates the file and checks that the preview matches. It stores the complete case and its policy together in Forge SQL. Previewing the original document again shows the saved case, including later CSV amendments. You can preview different content under the same ID. To save it as a separate investigation, set a new `caseId`.

Use **Amend case measurements** on a saved case for CSV amendments. The five columns are `id,instrumentId,at,value,lot`. The preview compares the current and recomputed outcomes. Expand a changed measurement ID to see the saved and proposed readings, customer assignment, shipment status, reporting error, corrected values, uncertainty, coverage intervals and verdicts. Save checks the case revision, and the original lot and instrument of an existing measurement stay fixed. If the revision changes, **Reload current case** retains the CSV for another preview. New readings require a recorded lot specification. Shipment status, limits and calibration changes belong in a new case document. Preview an edited file with the same case ID to compare it against the saved evidence for the first shared failed calibration. Use a new case ID to save that file separately.

**Reload cases** and Lab **Refresh** retrieve the open case and its selected calibration. Use **Load more cases** to continue through the saved case list.

## Review in Jira

Open the saved case, choose the failed calibration, acknowledge sharing the saved evidence, and select **Create Jira review**. Browse, Edit and Create permissions apply in the configured space. Jira creates one work item per case revision, calibration and assessment hash as the requesting user. Its description links back to Lab and records the case ID, revision, calibration ID, policy, verdict counts, affected lot and measurement IDs, dated evidence IDs and assessment hash. Customer names and original evidence notes stay in Lab.

An amendment makes earlier reviews stale in Lab. Jira keeps the review issue and its description, and Lab attempts to add the `asfound-case-review-stale` label. An authorized issue editor can select **Retry stale label** after a failed label update or **Check stale label** to restore a removed label. If creation stopped before sending to Jira and Lab offers **Create Jira review**, retry that action. If the request may have reached Jira, use **Check Jira review** or **Check stale Jira review** to locate the existing work item. These checks never send a create request. A recovered issue without a confirmed identity remains pending. For a newly marked review with unchanged evidence, open the displayed Jira item, verify its evidence and select **Confirm [Jira key] for closure**. This associates the existing item with the saved review. Use a confirmed replacement review for amended evidence.

If **Check Jira review** searches for the claim label and finds no work item, Lab waits about two minutes after the create was sent before offering **Resend Jira review** for unchanged evidence. A sending claim saved without a timestamp starts that wait at its first Check. Until then Check tells you how many seconds remain. A resend checks again for an existing work item before sending. If one exists, it recovers that item without creating another. If none exists, Lab keeps the earlier unresolved attempt as a pending earlier review entry and sends one new create request for that explicit resend. A late original carrying the earlier review attempt's marker stays blocked on closure. Check also searches the earlier review attempt's label. When the late original appears, Lab shows it on the earlier review row with **Open**. When another review for the same evidence, not an earlier review attempt, has a receipt or a readable Jira issue, the earlier review attempt stays blocked on closure. If that review is current, open the current Jira review or delete the duplicate in Jira. If that review is pending, confirm the other review instead. Otherwise it offers **Confirm [Jira key] for closure** on the earlier review row so that the sole Jira item can become the current review. Confirming an earlier review item makes any unresolved live attempt for the same evidence the earlier review entry, so Lab offers no second Resend for that evidence. Unrelated issues continue to follow the ordinary release checks.

For closure protection, add every review closure destination, such as **Done**, to the release statuses in **Configure**. Install or update the release gate and verify the validator is attached to every transition into those destinations for the review work-item type. Setup verifies the destinations you configure. A transition without the validator has no imported-review protection.

On an attached transition, the validator uses the installation's saved Jira issue binding to find the original case. A confirmed review can proceed when its revision and the recomputed report hash match. A stale review stays blocked after its replacement is created. An identified review stays blocked when its binding or saved evidence is unavailable. During recovery, a marker written when Jira created the issue can identify an unresolved review even after its description is edited. Older issues use retained references and matching Jira evidence. Search alone leaves the identity unconfirmed. A saved review created by an earlier release that has a Jira issue ID but no receipt or marker appears pending in Lab with **Confirm [Jira key] for closure**. Open the matched Jira item, verify that its description records the same case, revision, calibration and assessment evidence and that its labels include `asfound-case-review` and the saved claim label, then select that action. Confirmation records the issue receipt and binding after those checks. A changed description or missing label cannot be confirmed this way. Labels do not decide whether a review is current. **Reset sample lab** retains imported cases, their issue bindings and their review items. Review work items support human follow-up and carry no lot hold or release authority.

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

### Compare the pressure decisions in Lab

Import the untouched pressure fixture under Step. Preview this CSV through **Amend case measurements**.

```csv
id,instrumentId,at,value,lot
PRS-READ-001,PRS-GAUGE-42,2026-05-04T10:00:00.000Z,98,SEAL-2605-A
PRS-READ-002,PRS-GAUGE-42,2026-05-04T10:15:00.000Z,100,SEAL-2605-A
```

Failures move from `PRS-READ-001` and `PRS-READ-003` to `PRS-READ-002` and `PRS-READ-003`. **Harbor Components** stays on the shipped-customer list. Expand `PRS-READ-001` to see its corrected value move from 102 to 100 kPa, and `PRS-READ-002` for the reverse.

Discard the CSV and preview a copy of the original JSON with `SEAL-2605-A.shipped` set to `false`. The two original failures and their arithmetic remain as recorded. **Harbor Components** leaves the shipped-customer list. In the changed rows for `PRS-READ-001` and `PRS-READ-002`, shipment changes from Shipped to Unshipped.
