# w9-thermal-lite design note: phase 1 delivered, phase 2 open

Lane thermal-lite. Worktree `app-w3-thermal-lite`, branch `w3-thermal-lite`.
Recorded 2026-12-20. The advisor chose decision B: keep thermal, and split the work into two
phases. Phase 1 is delivered in this lane. The Configure gating is deferred to phase 2, which
runs after lanes first-load and second-run merge. Phase 2 is open and not started.

## Why there are two phases

The first design note (commit `50941e9`) recorded a no-go at the kill switch because a jsdom
render of Configure on a thermal snapshot showed mass-v3-only surfaces and text:

- `#verify-gate` (`Verify on held sample lot`) stayed visible and disabled on thermal
  (`forge/static/admin.ts:208-218`).
- `#prepare-walkthrough` (`Run guided setup`) stayed enabled and its refusal named mass-v3
  (`forge/static/admin.ts:897-915`).
- `forge/static/index.html` preview help, setup rail help and rail steps named mass-v3 and
  GP-26Q4, and the collapsed Start here guide named mass-v3 figures and Preview 14 July.

Panel and Lab were already clean on thermal. Fixing Configure needs admin page logic and copy
changes in `forge/static/admin.ts` and `forge/static/index.html`. Those changes are phase 2.
Phase 1 delivers everything else in the lite spec and does not touch `admin.ts` or `index.html`.

## Phase 1: delivered

### Sample label and the OPTIONAL_SAMPLES switch

- `shared/sample-lab.ts`: `THERMAL_SAMPLE_NAME` is `"Sterilisation temperature chain (fictional)"`.
  That label appears in the Sample lab picker and in the shared Panel and Lab header whenever
  the saved thermal calibration is present, including in Record edit and CSV import.
- `shared/sample-lab.ts`: `OPTIONAL_SAMPLES` is `["mass-v2", "thermal"]`, so
  `SELECTABLE_SAMPLES` is `["mass-v3", "mass-v2", "thermal"]`.
- The kill switch is the `OPTIONAL_SAMPLES` line: removing `"thermal"` turns it off for Create.
  A site that already holds thermal still reads, runs and resets.
- `forge/static/admin.ts` and `forge/static/index.html` are unchanged in phase 1.

### Reference calculator for thermal

- `docs/validation/reference/sample.mjs` transcribes the thermal inputs from `sampleLabThermal()`:
  REF-PRT certificate, April and July ice-point checks, the October failed calibration, the three
  offset probe calibrations, the two probe series and the five lots, in degrees Celsius.
- `docs/validation/reference/calculate.mjs` adds the thermal offset-chain assessment. Offset links
  carry the parent error unchanged and add the child as-left error and uncertainty; checks on
  REF-PRT bracket each probe calibration and reading with no load scaling. It also models the
  deviation pin at the 2 September deviation.
- `docs/validation/reference/generate.mjs` adds `--thermal-json`, `--check-thermal` and
  `--write-thermal`. The five mass-v3 artifacts and the 151-exchange census are verified by the
  existing modes and unchanged.
- The committed thermal run is `docs/validation/expected-thermal.md` and
  `docs/validation/thermal-reference.csv`.
- Pinned thermal counts, computed by the reference and matched by the engine for every row:
  - Saved Step: 25 recorded readings, 25 in the look-back, 21 conform, 4 fail, 0 indeterminate,
    4 requiring review. Flagged readings: AC2-02, AC2-03, AC2-05, AC2-08. By lot: ST-2606 0,
    ST-2607 0, ST-2608 2, ST-2609 1, ST-2610 1. Shipped customers requiring review: A and B.
    Unshipped lots requiring review: ST-2610.
  - September 2 deviation pinned: 25 conform, 0 fail, 0 indeterminate, 0 requiring review.
- `docs/numbers.md` gains a thermal section with the inputs and results tables.
- `scripts/submission-facts.json` gains only a top-level `thermal` block. Mass-v3 facts are
  unchanged.

### Tests added or updated

- New `forge/test/thermal-reference.test.ts`: committed thermal artifacts verify byte for byte;
  thermal inputs match the sample lab, failure and events; the reference and the engine agree for
  every row in both runs; the thermal counts and flagged readings are pinned; `docs/numbers.md`
  and the `thermal` facts block match the engine and reference.
- New `forge/test/thermal-journey.test.ts`:
  - Create thermal through the admin resolver, look-back counts equal the reference calculator,
    a human hold on ST-2610 (no fictional technician hold), the gate refuses the flagged unheld
    lot and allows a clear lot, the holder cannot approve their own hold, a second account
    approves, and the gate permits and completes the release transition.
  - Reset switches mass-v3 to thermal and back with no orphaned mapped issues in Jira and no
    rows left in records, measurements, checks, runs, results, containment or the event ledger.
  - The production `OPTIONAL_SAMPLES` switch drives the select list and the service. With thermal
    on, the admin resolver offers and creates it. With thermal off, the picker omits it, Create
    refuses it, and an existing thermal site still reads, runs and resets.
- `forge/ui/test/components.test.tsx`: a thermal snapshot rendered in Panel and in Lab (including
  the Record edit and CSV import tabs) shows no mass-v3, GP-26Q4, 14 July, Test yourself, Load
  corrected export, corrected export, exchange, census, walkthrough or guided text. Each
  view shows the approved fictional label once.
- `forge/test/service.test.ts`, `forge/test/admin.test.ts` and `forge/test/admin-ui.test.ts`:
  the production picker and bootstrap assertions follow the sample switch. The service tests
  also cover a hidden thermal sample with an explicit optional list.

### Hard limits held in phase 1

- Zero changes to `forge/src/containment.ts` (gate path), the optional-setup path in
  `forge/src/service.ts`, `forge/test/judge-integration.test.ts`, `forge/test/setup-chain.test.ts`,
  `forge/static/admin.ts` and `forge/static/index.html`.
- Mass-v3 figures untouched: 49 conform, 8 fail, 8 indeterminate, 16 requiring review, 71 of
  71 engine reference rows.
- UI budget: matched-path builds measured 193724 initial gzip bytes on the merged base and
  193773 with the phase 1 fixes. The 49-byte increase leaves 101 bytes under the lane cap.

## Phase 2: open, not started

Phase 2 runs after lanes first-load and second-run merge. It edits `forge/static/admin.ts` and
`forge/static/index.html` (plus Configure render tests) so that Configure on a thermal snapshot
is sample-neutral. It must:

- hide or neutralize the mass-v3-only Configure surfaces on a non-mass-v3 site: the release gate
  section and `verifyGate` help, Preview the investigation, the setup rail, the Start here guide,
  and Run guided setup (or its refusal text that names mass-v3);
- keep mass-v3 Configure behavior and guided setup exactly as they are on a mass-v3 site;
- add a Configure render test on a thermal snapshot with zero mass-v3, GP-26Q4 and 14 July text
  and zero mass-v3-only surfaces;
- remeasure after integration and stay within the +150 byte thermal lane cap.

Phase 2 is left open here. Nothing in phase 1 claims Configure is clean on thermal yet.
