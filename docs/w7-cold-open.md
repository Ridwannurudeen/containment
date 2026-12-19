# Cold open measurement and UI budget

Date: 2026-12-19. Branch: w3-cold-open from 025e5b4.

## Outcome

One change was applied: cache the `Intl.NumberFormat` and `Intl.DateTimeFormat`
instances used by `number()` and `date()` in `forge/ui/src/lookback.ts`.
Median cold render dropped by about half in the calibration panel and Lab
contexts. Initial gzip size is unchanged within 0.1 percent. The budget check
and its test were added as requested.

## Bundle baseline

Measured from the final built output with `node scripts/check-ui-budget.mjs`
(Node 24.22.3, zlib gzip level 9). Raw and gzip bytes per asset:

| App | Asset | Class | Raw | Gzip |
| --- | --- | --- | ---: | ---: |
| lookback | assets/index-CWpimn_U.js | initial | 458624 | 127409 |
| lookback | assets/index-CpxfA_Dt.css | initial | 25663 | 5414 |
| lookback | assets/iframe-resizer-BKaHZOp-.js | deferred | 29171 | 10185 |
| admin | admin.js | initial | 133561 | 44886 |
| admin | admin.css | initial | 7228 | 1934 |

Initial totals: 625076 raw / 179643 gzip bytes (lookback 132823, admin 46820).
Deferred totals: 29171 raw / 10185 gzip bytes. The iframe-resizer chunk is
produced by Vite from the dynamic `import('iframe-resizer')` inside
`@forge/bridge`; it is not referenced by `index.html`.

Budget constants in `forge/scripts/check-ui-budget.mjs`:
`BASELINE_INITIAL_GZIP_BYTES = 179643` (measured 2026-12-19), budget
`Math.ceil(179643 * 1.05) = 188626` gzip bytes. The check prints every JS/CSS
asset under `forge/static/lookback/assets` and `forge/static/build`, classifies
it as initial (referenced by that app's `index.html`) or deferred (not
referenced by `index.html`, and verified to be named in an initial JS chunk),
and fails above the budget. A `--budget` flag exists only so the test can
exercise the failing path.

Before the formatter change the lookback entry JS was 458521 raw and 128.75 kB
gzip per Vite's report; after it, 458624 raw and 128.77 kB. Timing the change
with zlib level 9 gives the 179643 byte baseline above.

## Cold render method

Harness: a scratch Node script outside the repository, run from `forge` after
`node node_modules/typescript/bin/tsc` (the same compiled `dist/` layout that
`npm test` uses). Environment: Node 24.22.3, jsdom 31.0.1,
`@testing-library/react` 16.3.3, React development build.

Fixtures are built once from `SAMPLES["mass-v3"]` and `sampleRecords`, matching
`forge/ui/test/components.test.tsx` and `forge/ui/test/lot-context.test.tsx`:

- calibration: `mode="panel"`, a `PanelView` with `calibrationId` and `report`
  and `reports` for `step`, `linear`, `bounded`, and `containment.holds`.
- lot: `mode="panel"`, a `PanelView` with `lotContext` for `GP-26Q4` (held,
  approval `stale`, one source calibration with its flagged readings).
- Lab: `mode="lab"`, a `LabView` from `labView(snapshot)`.

Each run appends a fresh container, mounts `<App>` inside `act()` with a client
whose `request` resolves the fixture (and returns empty `onsetCandidates`),
waits for the context heading or tab, records `performance.now()` from before
`render` to the ready assertion, then unmounts. Ten runs per context; the first
run (200 to 330 ms, JIT warmup) is dropped by the median. Before and after
builds were interleaved over three rounds (base, optimised, base, optimised,
base, optimised), each round using fresh processes and 10 runs per context.

## Cold render before and after

Medians of 10 runs; "before" is the original `lookback.ts`, "after" is the
cached formatter version.

| Context | Before (3 round medians) | Before median | After (3 round medians) | After median | Change |
| --- | --- | ---: | --- | ---: | ---: |
| Calibration panel | 134.99, 119.84, 105.84 ms | 119.84 ms | 54.72, 51.87, 54.70 ms | 54.70 ms | -54.4% |
| Lot panel | 10.81, 9.97, 9.37 ms | 9.97 ms | 8.26, 7.67, 9.13 ms | 8.26 ms | -17.2% |
| Lab | 102.04, 101.47, 103.30 ms | 102.04 ms | 51.34, 49.36, 56.83 ms | 51.34 ms | -49.7% |

An earlier single batch on a quieter machine measured 103.31 ms, 6.43 ms and
93.54 ms before the change, and 62.55 to 73.34 ms, 6.27 to 6.47 ms and 50.09 to
64.50 ms after it, in the same direction. The lot panel only formats a handful
of dates and numbers, so its percentage change is small in absolute terms and
noisy.

## Root cause and applied change

A CPU profile of 10 calibration renders before the change showed four `date`
frames at the top of self time (about 359 ms combined, roughly 36 ms per
render), plus `number` frames. `date` called
`new Date(value).toLocaleDateString("en-GB", { ... })` and `number` called
`value.toLocaleString("en-GB", { ... })` for every row. Passing options to
those methods builds an `Intl.DateTimeFormat` or `Intl.NumberFormat` on each
call, and the same date and number are formatted repeatedly across the
timeline, result tables and look-back sections.

Change in `forge/ui/src/lookback.ts` (style follows the module-level `Intl`
formatters already used in `WhatIf.tsx`):

- Create one module-level `Intl.NumberFormat("en-GB", { maximumSignificantDigits: 12 })`
  and one `Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })`.
- `number(value)` returns `numberFormat.format(value)`.
- `date(value)` parses once and returns `"Invalid Date"` for an invalid date
  (matching the old `toLocaleDateString` output), otherwise formats the parsed
  date with the cached formatter.

Output strings were compared against the old implementations for sample dates
(including years 1 and 999) and edge numbers (`0`, `-0`, `NaN`, `Infinity`,
`1e21`); all matched. `lookback.ts` is also bundled into `admin.js`, whose raw
size grew by 98 bytes from the shared helper; visible formatting is unchanged.
Every existing test passed in the final gate run.

## Rejected or deferred

- `@atlaskit/tokens` in `forge/ui/src/theme.ts`: replacing `token(...)` calls
  with the literal `var(--ds-*, var(--fallback-*))` strings it resolves to
  removed the full token-name table. Trial build: entry JS went from 458.52 kB
  to 418.69 kB raw and from 128.75 kB to 122.57 kB gzip per Vite, about 6.2 kB
  gzip (4.8 percent of lookback initial gzip, 3.4 percent of the combined
  179.6 kB initial gzip), with no change to render time. Below the 10 percent
  bar, so reverted.
- Heavy components (`CaseImport`, `WhatIf`, `Challenge`, `Impact`,
  `Amendment`, `Reversal`) and `Walkthrough` are imported and rendered on first
  paint in at least one context; `CaseImport` also exports notes used by
  `Panel`. Lazy-loading them would either add a deferred chunk needed for the
  first paint or require restructuring state and tests close to submission.
- Fixture imports in `CaseImport.tsx` (`test/fixtures/cases/pressure.json` and
  `torque.json`, 4475 bytes minified together) and `shared/sample-lab.ts` data
  (7698 bytes minified in the lookback bundle): deferring them needs import or
  fixture-construction changes and, even combined with the token change, stays
  below 10 percent of initial gzip. Left alone.
- `iframe-resizer` is already a deferred chunk in the lookback build. Keeping
  it deferred is covered by the budget check's deferred classification.
- `correctedExport(data.lab)` in `Lab.tsx` and the walkthrough's sample
  construction were inspected. They did not dominate the profile once
  formatting was cached, and changing them was not needed to clear the 10
  percent bar.

## Reproduce

```
cd forge
npm run build
npm run check:ui-budget
node --test dist/forge/test/ui-budget.test.js
```

`npm run check:ui-budget` exits 0 when the initial gzip total is at or under
188626 bytes and exits 1 with the overage otherwise. `forge/ui/vite.config.ts`
still uses `base: "./"`, and the generated `static/lookback/index.html`
references `./assets/index-CWpimn_U.js` and `./assets/index-CpxfA_Dt.css`;
relative asset paths were not changed.
