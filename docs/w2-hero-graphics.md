# w2-hero-graphics Design

## Goal
Generate deterministic, engine-backed hero visuals and machine-checked census JSON from `docs/validation/reference/calculate.mjs` and `sample.mjs`, with zero hand-typed figures and zero runtime UI changes.

## Files
- `docs/validation/reference/generate-graphics.mjs`: Zero-dependency ESM script importing `scenarios`, `exchangeCensus` from `./calculate.mjs` and `amendment`, `failure`, `lots` from `./sample.mjs`. Supports `--write` and `--check` (default).
- `docs/validation/hero-ledger-census.json`: Machine-checked JSON of baseline vs. `GP-BAL01-03 ↔ GP-BAL01-20` ledger (`49/8/8`, `GP-26Q2 1→0`, `GP-26Q4 7→8`, `Fictional Customer B, Fictional Customer C → Fictional Customer C`) and the 151-swap census (`97 / 2 / 36 / 16`).
- `docs/validation/hero-ledger.svg` & `hero-ledger-1080.svg`: Crisp 1200×760 and 1080×1080 (min 14px text) Before/After consequence ledger SVGs.
- `docs/validation/swap-census.svg` & `swap-census-1080.svg`: Crisp 1200×760 and 1080×1080 (min 14px text) 151-swap census SVGs with engine-derived caption `"Swapping two readings under the same correction cannot move the totals; 16 of these 151 swaps change which shipped customers need review"`.
- `docs/validation/swap-experiment.md`: Link generated hero graphics.
- `forge/test/hero-graphics.test.ts`: Compares emitted JSON and all 4 SVGs directly against `shared/sample-lab.ts` + `forge/src/core.ts` engine outputs, exact `<text>` figures, badge alignment, min 14px square text, zero banned claims, and mutation/generator failure modes.

## Verification
1. Write/update `forge/test/hero-graphics.test.ts` first (confirming it fails before implementation).
2. Implement `generate-graphics.mjs`, run `--write`, and verify `--check` exits 0 with zero diff on re-run.
3. Measure all 4 rendered SVGs in headless Edge via `file://` for zero clipping/overflow and confirm `hero-graphics.test.ts` fails on temporary generator/figure/claim/layout alterations before restoring.
4. Run serial gates under `gate.lock`: forge `build`, `check:manifest`, `test`; bench-bridge `test`; `node scripts/check-notice.mjs`; reference `--check`, `--check-census`, and `generate-graphics.mjs --check`.
