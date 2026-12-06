# R9 lane B: two dataset candidates beside the current sample

Scope: agreed plan section 3, R9 B (with section 7). Lane B owns
`shared/sample-lab.ts` and `remote/test/engine.test.ts`. This step adds two
candidates, `sampleLabV3()` and `sampleLabThermal()`, beside `sampleLab()`.
The default stays `sampleLab()` / `SAMPLE_FAILURE`; every existing count
(step 42/4/11, linear and bounded 42/0/15) and hash is unchanged. The flip is
one orchestrator-scheduled commit. No engine change.

## Why the data must change

Model-only linear on the current sample is 57/0/0 (REPORT:73), so "Gradual"
shows every dot green. Under linear onset, an item inherits its parent's
error **at the item's own calibration time**. BAL-01 was adjusted against
REF-100G on 1 June, 12 days after its last passing check (20 May) in a
182-day window, so it inherits about 5 mg of the 80 mg and nothing fails.
A chain only separates the three onset models if some children were adjusted
late in the window and some early. Both candidates are built that way.

## Candidate 1: `sampleLabV3()`, the labelled mass chain (mg)

**Stated cause.** REF-100G is a 100 g class F1 weight. OIML R111-1:2004
Table 1 gives its MPE as ±0.5 mg, and 5.2 requires U ≤ MPE/3 (0.167 mg).
Class F weights are marked by burnishing or engraving (13.3), markings must
not affect surface quality or stability (13.1), and surface quality must keep
any mass change negligible against the MPE (11.1). R111 does not mention adhesive
labels, so this note does not claim that it prohibits them. REF-100G is
calibrated externally every November. Its monthly checks against the check
standard REF-B stopped after 20 April, when their owner left and the task
was not reassigned; nothing in the lab flagged the gap, and it was found only
after the failure. On 14 July a fixed-asset audit put an adhesive asset label
on the weight itself rather than its case. On 18 November the scheduled
annual calibration found the weight 80 mg heavy with the label still on it. The 80 mg (a label of a few square centimetres on
adhesive-backed film) is an illustrative estimate, not a measured label
mass. **[unverified]**

**Timeline (2026 unless stated, 09:00 UTC, all weekdays).**

| Date                  | Record                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| 12 Jan                | REF-B certificate, d = +0.03 ± 0.10 mg, not adjusted                                                           |
| 19 Jan                | BAL-01 adjusted against REF-B: rows before June stay outside the window                                        |
| 17 Nov 2025           | REF-100G certificate, d = +0.05 ± 0.10 mg, not adjusted (window opens)                                         |
| 15 Dec 2025 to 20 Apr | REF-100G monthly checks against REF-B: +0.03, +0.05, +0.04, +0.06, +0.05 mg, U 0.15 mg (k = 2), limits ±0.5 mg |
| 2 Mar                 | BAL-02 adjusted against REF-100G, between two passing checks                                                   |
| 12 May                | event: maintenance (case replaced, weights wiped)                                                              |
| 8 Jun                 | BAL-01 adjusted against REF-100G, before the label, as-found +0.1 mg                                           |
| 14 Jul                | event: asset tag (adhesive label applied)                                                                      |
| 3 Aug                 | event: deviation (balance-room air conditioning failed 1 to 2 Aug; room reached 29 °C)                         |
| 31 Aug                | BAL-03 commissioned: first on-site adjustment against REF-100G                                                 |
| 2 Sep                 | DOSE-01 commissioned at 50 g against BAL-03                                                                    |
| 18 Nov                | failure: scheduled annual calibration, REF-100G as-found +80 mg, U 0.1 mg, k = 2                               |

The check U is 0.15 mg. It cannot be below REF-B's certificate U (0.10 mg),
and it stays within R111 5.2's MPE/3 bound.

**Why nobody noticed.** Only a comparison of REF-100G against another
weight could reveal the label, and the REF-B comparisons had stopped. The
balances' routine checks use each balance's built-in weight, whose value is
set at the external adjustment, so they track drift since that adjustment
but cannot test the weight used for it (how a built-in weight is assigned
depends on the balance model **[unverified]**). They are therefore not
interim checks of REF-100G and are not recorded as checks. BAL-01 and
BAL-02 were adjusted while the weight was clean, so their as-founds agree
with the truth; their built-in-weight checks would read normally whether or
not REF-100G was later labelled. BAL-03 and DOSE-01 are new equipment, and
the lab's commissioning procedure adjusts a new balance directly against
REF-100G, with no internal adjustment first. A commissioning as-found has no prior state of use, so
it is not an out-of-tolerance finding. BAL-03's as-received span error,
+57.2 mg at 100 g, mixes the factory-to-site gravity difference with the
label, and a balance must be adjusted at its place of use anyway. Gravity
differences between sites reach several hundred ppm (tens of mg at 100 g).
**[unverified estimate]**

**Measurand and lots.** The rows are absolute masses, not ratios, so a span
error in the balance reaches the product. (A ratio of two weighings on the
same balance would cancel it.) Each row on BAL-01, BAL-02 or BAL-03 is the
gravimetric make-up mass of one 100 g unit of calibration solution, limits
100 g ± 100 mg (0.1%), U 0.2 mg, guarded with w = 0.2 mg. Each DOSE-01 row is
a dosed 50 g aliquot, ±50 mg, process U 15 mg, w = 15 mg; these specs are
the ones the current sample uses. Lots are quarterly preparation campaigns
`GP-26Q1` to `GP-26Q4`, each released at its quarter's end, so Q4 is held.
Every row of a lot shares its customer and shipped state, and each
instrument has one specification per lot, which is what Forge's
`sampleRecords()` needs to build lot items.

**Events.** `SAMPLE_V3_EVENTS` lists three dated items, each linked to REF-100G
and inside its suspect window: `EV-0512-MAINT`, `EV-0714-TAG` and
`EV-0803-DEV`. The deviation is a decoy candidate: a temperature excursion
does not change a stainless-steel weight's mass, though it is the kind of
item a reviewer must rule out. No event asks for a REF-100G check, so none
contradicts the lapse. They are data for R10 (onset candidates). Nothing reads them
yet. R10 lane A writes them as Jira items. The asset tag falls after BAL-01's
8 June adjustment and before BAL-03's commissioning. Pinning the onset there
(R10) should therefore clear BAL-01 and leave BAL-03 and DOSE-01 at risk.

**Asserted counts** (65 rows in scope; the 6 pre-June BAL-01 rows are
excluded).

| Model   | Model-only conforms / fails / indeterminate | Overall under that policy (still conforms / now fails / indeterminate) |
| ------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| step    | 49 / **8** / 8                              | 49 / 8 / 8                                                             |
| linear  | 60 / **2** / 3                              | 49 / 2 / 14                                                            |
| bounded | 49 / **0** / 16                             | 49 / 0 / 16                                                            |

These meet the plan's contract: step ≥ 4, 1 ≤ linear < step, bounded 0.
Worked rows:

- GP-BAL03-03 (100 055 mg): step bias −80·100 055/10⁵ = −80.044 mg, corrected
  100 135.044 mg, which fails.
- GP-BAL03-03 under linear: f = 133/212 (20 Apr to 31 Aug over 20 Apr to
  18 Nov), so the weight's error is −0.05 − 79.95·f = −50.207 mg. The bias
  is −50.235 mg and the row fails.
- GP-BAL01-03 (100 034 mg): fails under step. Linear uses f = 49/212, a bias of
  −18.535 mg, and the row conforms.

## Candidate 2: `sampleLabThermal()`, sterilisation temperature chain (°C)

**Chain.** REF-PRT is a reference platinum resistance thermometer with its
readout, certificate on 14 January (+0.012 ± 0.03 °C, coefficients kept).
Autoclave record probes are adjusted against it in a stirred bath at 121 °C,
an offset link at point 121. TP-AC1 was adjusted on 9 December 2025, before
the window, and again on 10 June. TP-AC2 is a replacement probe installed and
adjusted on 12 August.

**Ice-point checks.** These are quarterly: 8 April (+0.004 °C) and 8 July
(+0.006 °C), U 0.01 °C, limits ±0.02 °C. On 7 October the ice-point check
read high. That same day a comparison at 121 °C against a second reference
PRT found +0.50 °C (U 0.05 °C). That comparison is the failure, consistent
with an R0 shift from mechanical shock.

The October ice-point reading is deliberately not in `checks`, for two
reasons:

- An ice point sees only an R0 shift, at 0 °C. The engine applies a check
  value unscaled as the offset at every reading, so a 0 °C reading of a
  large shift would under-correct use at 121 °C.
- At the failure instant it would merge with the failure into two ends.

**Approximation.** The passing April and July values are applied unscaled as
121 °C offsets. For a pure R0 (multiplicative) shift, the error at 121 °C is
R(121)/R0 · A/(A + 2B·121) ≈ 1.52 times the error at 0 °C. For an additive
resistance shift the factor is about 1.04. Both use the IEC 60751
Callendar–Van Dusen coefficients A = 3.9083·10⁻³ and B = −5.775·10⁻⁷.
**[coefficients from memory, not re-checked against the standard text]** At
≤ 0.006 °C, scaling by 1.52 is below the checks' U, and a test asserts the
counts do not change.

**Measurand.** Each row is the hold-phase minimum temperature of one cycle.
HTM 01-01 Part C, Table 1, sets the 121 °C band as 121 °C to a maximum of
124 °C, with a minimum hold of 15 min. A hold minimum is tested in
practice only against the 121 °C lower limit. The 124 °C upper limit belongs
to the hold maximum and is kept so that the row's band is the real one.
Release uses simple acceptance (no guard band); U 0.25 °C is illustrative.
**[unverified]** A probe that reads high overstates the chamber temperature,
so the correction lowers every reading by the inherited error.

**Lots.** Each load is released on its own cycle record (parametric
release of the load). The fictional manufacturer then builds the sterilised
parts into a monthly finished-goods lot, `ST-2606` to `ST-2610`, released
after that month's batch-record review, so the October lot is still held on
7 October. Customers alternate by month. This release practice is the
fictional manufacturer's, not a claim about HTM 01-01.

**Asserted counts** (25 rows).

| Model   | Model-only conforms / fails / indeterminate | Overall under that policy |
| ------- | ------------------------------------------- | ------------------------- |
| step    | 21 / **4** / 0                              | 21 / 4 / 0                |
| linear  | 24 / **1** / 0                              | 21 / 1 / 3                |
| bounded | 21 / **0** / 4                              | 21 / 0 / 4                |

TP-AC1 (17 rows) is bracketed by the passing April and July checks, so every
row still conforms. AC2-03 (121.15 °C) has a step bias of +0.50 °C, giving
120.65 °C, which fails. Under linear, f = 35/91 and the bias is
0.006 + 0.494·f = 0.196 °C, giving 120.954 °C, which also fails.

## Forge at the flip (review fix P2-1)

**Samples are registered.** `SAMPLES` in `shared/sample-lab.ts` lists
`mass-v2` (the current `sampleLab()`), `mass-v3` and `thermal`, each with its
lab, failure, failure item id and failure link. `DEFAULT_SAMPLE` is the one
Create seeds; the flip changes that one line (plus the asserted counts).
Failure item ids are per sample: `CAL-REF100G-FAILED`, `CAL-REF100G-NOV-FAILED`
and `CAL-PRT-OCT-FAILED` (thermal's failure link is `offset`).
`SAMPLE_FAILURE_ID` in `forge/src/service.ts` is the default sample's id.

**Changed content never reuses an id.** V3 keeps an id only where the record
is identical to the current sample's (the five shared instruments and
`CAL-REFB-2026`). Changed or new records have new ids: `CAL-REF100G-2025`,
`CAL-BAL01-0608`, checks `CHECK-REF-DEC` to `-APR`, measurements prefixed
`GP-`. A Forge test asserts that any id two samples share names identical
content.

**Create and Reset.** `LabService` takes the target sample (default
`DEFAULT_SAMPLE`). Reset accepts records of every registered sample, so it
works on a site seeded with any of them. Create refuses when the notebook
holds another sample's records: "The notebook holds records of another
sample. Reset sample lab, then create it again." Before refusing it writes
nothing to Jira or the notebook export; its only write is the recovery
below. Tests seed the old sample, refuse Create for V3, Reset, Create V3 and
get V3's counts, and the reverse.

**Lost creates across the switch (review fix P2-A).** A create whose
response was lost leaves a record with no issue id. Before the switch,
Create recovers it by its identity label. After the switch, Create can no
longer reach that record, so both Create (before it refuses) and Reset look
each such record up with `findSample` and save the issue id they find; Reset
then deletes the item as usual. If search finds nothing and the notebook
holds another sample, Reset drops the record, since retrying Create is no
longer a route. Limit: if Jira search is merely stale, the dropped record's
item stays in the space as an orphan sample item (a test pins this). For an
id two samples share, a duplicate Jira item can result: if search stays stale
through Reset and through the next Create after the flip is reverted, that
Create cannot find the orphan and creates the item again. Within
one sample nothing changes: Reset still refuses and points to Create, which
recovers once search catches up.

**Operational step.** Reset is covered by the code above, so no manual reset
is needed before deploying the flip build. After the flip, an already seeded
staging or twin site shows Create's refusal message; the owner runs Reset
sample lab, then Create, as part of G2's steps.

**Item counts.** The Create sample writes instruments, calibrations, the
failure item and one item per lot. Current: 5 + 6 + 1 + 4 = 16. V3: 6 + 7 +
1 + 4 = 18, plus the three event items R10 writes. Thermal: 3 + 4 + 1 + 5 = 13. The unit "°C" is within Forge's 32-character unit text. All new ids match
Forge's id pattern.

**One measurement helper.** `rows()` now builds every sample's measurements;
`series()` is gone. `sampleLab()`'s content is byte-identical (same canonical
hash), so the default counts and hashes do not move.

## Tests (failing first, `remote/test/engine.test.ts`, `forge/test/service.test.ts`)

Both candidates run through the real `lookBack` under all three policies.
The tests assert:

- exact model-only and overall counts, plus the plan's inequalities;
- worked rows, the cleared children (BAL-02, TP-AC1) and the excluded
  pre-window rows;
- held lots and customers, and the per-lot consistency Forge relies on;
- events linked to the standard, inside the window, in the order above;
- the ice-point scaling robustness;
- that `evidence()` renders both reports;
- in Forge, the sample switch both ways, thermal's own failure item, and
  identical content behind shared ids.

## Sources

- OIML R111-1:2004, Table 1 and sections 5.2, 11.1, 13.1 and 13.3:
  https://www.oiml.org/en/files/pdf_r/r111-1-e04.pdf (read 6 Dec 2026).
- HTM 01-01 Part C, Table 1:
  https://www.england.nhs.uk/wp-content/uploads/2021/05/HTM0101PartC.pdf
  (read 6 Dec 2026).
- ILAC G8:09/2019 decision rules: as already cited by the engine's
  assumptions. Guarded acceptance with w = U is unchanged.
- JCGM 100:2008 (GUM): u = U/k and root-sum-square combination, as already
  implemented. No new uncertainty method.

Still unverified: the label mass, the gravity spread, how built-in balance
weights are assigned, the IEC 60751
coefficients, ice-point U, the size of a shock-induced R0 shift, and the
probe U. Nothing here has been reviewed by a paid reviewer.
