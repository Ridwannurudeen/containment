# w9-thermal-lite design note: no-go

Lane thermal-lite (DeepSeek). Worktree `app-w3-thermal-lite`, branch `w3-thermal-lite`, base `a6dde56`.
Recorded 2026-12-20 03:47 UTC (04:47 WAT), before the Sun 12:00 WAT gate.

## Verdict

**NO-GO.** The change is not label-only. One of the three kill-switch checks fails on a rendered
thermal snapshot of Configure (the Lab settings admin page): it shows mass-v3-only surfaces and
visible text that names mass-v3 and GP-26Q4. Per the brief, the lane stops here and does not edit
the admin page logic or exceed the +150 gzip byte cap. Only this design note is committed; no
production, test, numbers or facts file is changed. `OPTIONAL_SAMPLES` and `SELECTABLE_SAMPLES` are
unchanged, so thermal stays off.

## Kill-switch checks

### 1. No edit needed in containment.ts or the optional-setup path: confirmed

- Lite adds no fictional-technician hold. A judge holds a lot themselves through the normal hold
  path. The fixture-holder special case in `forge/src/containment.ts` (`keepsFixtureHolder`, lines
  1553-1572, called at line 2713) only applies while `hold.by === FIXTURE_HOLDER`, so it does not
  trigger for a human hold on a thermal lot. No gate edit is needed for the lite journey.
- The optional-setup path is mass-v3 only (`forge/src/service.ts:954-973`). Lite does not use
  optional setup for thermal, so it needs no edit there.
- Create with `payload.sample: "thermal"` is already accepted once thermal is listed: the resolver
  accepts any id in `SELECTABLE_SAMPLES` (`forge/src/index.ts:443-445`, wired at `:1380`), and the
  service refuses thermal only when it is not the constructor sample and not in `optional`
  (`forge/src/service.ts:990-996`). R12 already built Create with a sample choice and Reset across
  samples (`docs/r12-thermal.md`).

### 2. Thermal render shows no mass-v3-only surface: FAILED on Configure

Probe method: jsdom render of the unmodified base tree (`a6dde56`), with fixture data built from
`SAMPLES.thermal`. Scripts and logs are in the scratch folder named below.

- **Panel: PASS.** Rendered `App` mode `panel` with the thermal snapshot; heading
  `Look-back: REF-PRT`. Body text length 11668 chars. Zero matches for `mass-v3`, `GP-26Q4`,
  `14 July`, `Test yourself`, `corrected export`, `exchange`, `census`, `walkthrough` or `guided`.
  The buttons and headings show no mass-v3-only control.
- **Lab: PASS.** Rendered `App` mode `lab` with the thermal snapshot. Body text length 11949 chars.
  Zero matches for the same terms. Tabs are Look-back, Record edit and CSV import. There is no
  `Load corrected export` button, no exchange look-back, and no swap atlas or census.
- **Configure: FAIL.** Rendered the `static/admin.ts` bundle against a thermal bootstrap
  (`id: "thermal"`, count 13, ready true, settings saved). Evidence:
  - `#verify-gate` (`Verify on held sample lot`) is in the DOM with `hidden === false` and
    `disabled === true`. `forge/static/admin.ts:208-217` only disables it when
    `state.sample.id !== "mass-v3"`, and `:218` shows the release gate section whenever settings
    exist. This is the mass-v3-only surface at `admin.ts:215` still rendering on thermal.
  - `#prepare-walkthrough` (`Run guided setup`) is visible and enabled (`hidden === false`,
    `disabled === false`). Clicking it shows the alert `Guided setup needs the mass-v3 sample. Use
    Reset sample lab to remove the current sample, then run guided setup again.` and the rail reads
    `Done | Stopped | Not started | Not started`. Source: `forge/static/admin.ts:897-915`. This is
    the surface at `admin.ts:898-912` rendering and naming mass-v3 on thermal.
  - Whole-page `textContent` matches `mass-v3` 3 times, `GP-26Q4` 5 times and `14 July` 2 times.
    Visible-only text (excluding the collapsed details) still matches `mass-v3` 3 times and
    `GP-26Q4` once:
    - `forge/static/index.html:22-25` preview help: "See the engine's look-back for the fictional
      mass-v3 sample without Jira or SQL writes."
    - `forge/static/index.html:171-174` setup rail help: "Runs these steps in order with the
      fictional mass-v3 sample ..."
    - `forge/static/index.html:175-186` setup rail steps: "Create mass-v3 sample & fictional
      hold", "Verify Jira refusal on held GP-26Q4".
  - The collapsed Start here guide (`forge/static/index.html:229-303`) is also in the DOM and
    names mass-v3 figures, GP-26Q4 and "Preview 14 July".
  - `Preview the investigation` stays visible and runs the mass-v3 preview (`admin.ts` preview
    rendering, starting near line 1200), so another mass-v3 surface is reachable on thermal.

Configure is therefore not sample-neutral today. Fixing it needs admin page logic and copy
changes: hide or rewrite the preview section, setup rail and Start here guide; hide `verifyGate`
and its help text; and hide `Run guided setup` or stop its refusal from naming mass-v3. Those are
edits to `forge/static/admin.ts` and `forge/static/index.html`, beyond the label change this lane is
allowed. The label-only production change would only have been two lines in
`shared/sample-lab.ts`:
- `:623-624`: set the thermal name constant to "Sterilisation temperature chain (fictional)".
- `:664`: add `"thermal"` to `OPTIONAL_SAMPLES`.

`forge/static/admin.ts` needs no edit for the label: it imports `THERMAL_SAMPLE_NAME` from
`shared/sample-lab.ts` (line 2) and uses it at line 292.

### 3. Reference calculator runs on thermal: not in the committed calculator yet; feasible

- The committed `docs/validation/reference/` calculator is mass-v3 only. `sample.mjs` transcribes
  mass-v3 (mg, REF-100G, balances); `calculate.mjs` propagates relative links through
  `standardNominals` and `observations[failure.instrument]`; `generate.mjs` checks the 5 mass-v3
  artifacts, pinned by `forge/test/v3-reference.test.ts:138-140` ("Verified 5 reference
  artifacts"). There is no unit or chain input for thermal, and the code assumes mass units.
- A prototype run in scratch (`scripts/thermal-reference-proto.mjs`) transcribed thermal's offset
  chain and degree Celsius unit and reproduced the engine's Step counts: 25 recorded readings,
  21 conform, 4 fail, 0 indeterminate. Flagged: AC2-02, AC2-03, AC2-05, AC2-08, in lots ST-2608
  (2) and ST-2609 (2); shipped customers A and B. Pinned at the 2 September deviation it gives
  25 conform, 0 fail, 0 indeterminate. The baseline matches `STEP_COUNTS.thermal` `[21, 4, 0]`
  (`forge/test/service.test.ts:4998`) and `docs/r12-thermal.md:89`.
- Landing it would extend `docs/validation/reference/{sample.mjs,calculate.mjs,generate.mjs}` with
  a thermal mode and a committed run artifact, then add the thermal blocks to `docs/numbers.md` and
  `scripts/submission-facts.json`. That work is feasible but was not started because check 2 stops
  the lane.

## What was not changed

- No commit edits `forge/src/containment.ts`, `forge/src/service.ts`, `forge/static/admin.ts`,
  `forge/static/index.html`, `shared/sample-lab.ts`, `docs/numbers.md`,
  `scripts/submission-facts.json`, any test, manifest, scopes, README, verify-site or refusal text.
- Mass-v3 figures are untouched: 49 conform, 8 fail, 8 indeterminate, 16 requiring review, 71 of
  71 reference rows. There is no diff in any production or test file.
- `OPTIONAL_SAMPLES` remains `["mass-v2"]` and `SELECTABLE_SAMPLES` remains `["mass-v3", "mass-v2"]`.
  The kill switch that turns thermal off is already the optional list.

## Path through, if the owner wants thermal

A follow-up lane needs owner approval to edit the admin page for non-mass-v3 sites (`admin.ts` and
`index.html` copy and gating). With that allowed, the rest of the lite spec can run as written:
`OPTIONAL_SAMPLES` plus the label, the reference calculator thermal mode with a committed run, the
thermal journey test and render tests, and the thermal blocks in `docs/numbers.md` and
`scripts/submission-facts.json`. A byte measurement of that admin change was not taken because the
brief says to stop rather than exceed the 150 B cap when the change is not label-only.

## Scratch evidence

Scratch folder: `C:\Users\gudma\AppData\Local\Temp\opencode\thermal-lite-20261220-4d1372`

- `logs/ui-thermal-probe.log`: Panel and Lab thermal render probe.
- `logs/admin-thermal-probe.log`: Configure thermal render probe.
- `scripts/thermal-reference-proto.mjs`: thermal reference prototype and its output.
