# Lane w3-oracle: formula-driven spreadsheet oracle

Goal: a metrologist can open one `.xlsx` in Excel or Sheets and recompute every mass-v3 verdict with live formulas.

## Generator (`docs/validation/reference/generate-oracle.mjs`)

- Zero dependencies. Reads `calculate.mjs` and `sample.mjs` read-only.
- Writes the OOXML parts as strings and packs them into a deflated zip (`node:zlib` deflate level 9 and CRC32,
  fixed 1980-01-01 timestamps, fixed entry order). Two runs on one machine give identical bytes.
- Every formula is written as Excel text and evaluated by a small evaluator in the generator. The cached `<v>`
  is the formula's result, not a copied answer. The generator then asserts these values against `scenarios()`
  (verdicts exact, masses and uncertainties to 9 dp, counts exact). It refuses to write if they disagree.
- `--check` regenerates the parts and compares them, inflated and in order, with the committed workbook. It
  also rejects any bytes outside the zip entries. A different zlib build may pack the same XML into different
  bytes, which `--check` still accepts. `--write` rewrites the file.

## Workbook

- **Practitioner Pack** (cover and answer key): failed REF-100G calibration, REF-100G history, the five
  adjustments, tolerances, the guard-band rule, saved onset, lot-to-customer map, the answer key that mirrors
  `docs/numbers.md`, and the original, corrected and saved-onset amended export CSVs. Inputs use defined names
  (`ObsAt`, `AdjPoint`, `TolGuard`, `LotShipped` and others), so formulas read like the method.
- **Saved Step, July 14 preview, Corrected export, Onset amended export**: 71 rows each. Columns A to W follow
  `v3-reference.csv`, so the verdict formula in `docs/validation/README.md` step 5 is the formula in column M.
  Helper columns X to AO show the calibration path, the bracketing observation indices, the July pin rule, the
  propagated uncertainty and the review flag. The value column is a constant on Saved Step and a reference to
  Saved Step on the others, so the exchanged pairs are visible as cross-row references. The only other
  difference between scenarios is the pinned-onset cell `AR2`. Summary counts in `AQ:AR` use COUNTIF/COUNTIFS.
- Only long-standing functions: IF, AND, OR, NOT, MIN, MAX, SQRT, INDEX, MATCH, COUNTA, COUNTIF, COUNTIFS, MID.
  `fullCalcOnLoad` makes Excel recompute on open.

## Test (`forge/test/oracle.test.ts`)

- Its own unzip (CRC checked) and its own formula parser and evaluator, independent of the generator.
- Checks: every computed cell, summary count and answer is a formula; evaluated == cached; values match
  `v3-reference.csv`, the `generate.mjs --json` reference and the `docs/numbers.md` inputs and results tables;
  the pinned tabs carry the saved onset; the export CSVs on the cover match the files.
- Mutation tests prove each failure mode: altered formula, altered cached value, hard-coded verdict or count,
  edits re-saved with fresh cached values, a moved onset, an altered answer key, and a corrupted zip entry.
