# w2-hero-graphics Design

## Goal
Generate deterministic, engine-backed hero visuals and machine-checked census JSON from `docs/validation/reference/calculate.mjs` and `sample.mjs`, with zero hand-typed figures and zero runtime UI changes.

## Files
- `docs/validation/reference/generate-graphics.mjs`: Zero-dependency ESM script importing `scenarios`, `exchangeCensus` from `./calculate.mjs` and `amendment`, `failure`, `lots` from `./sample.mjs`. Supports `--write` and `--check` (default).
- `docs/validation/hero-ledger-census.json`: Machine-checked JSON of baseline vs. `GP-BAL01-03 ↔ GP-BAL01-20` ledger (`49/8/8`, `GP-26Q2 1→0`, `GP-26Q4 7→8`, `Fictional Customer B, Fictional Customer C → Fictional Customer C`) and the 151-swap census (`97 / 2 / 36 / 16`).
- `docs/validation/hero-ledger.svg`: Crisp 1200×760 Before/After consequence ledger SVG readable at 1920×1080 and 1080×1080.
- `docs/validation/swap-census.svg`: Crisp 1200×760 151-swap census breakdown SVG with caption `"Swaps cannot move totals; 16 of 151 change who must be told"`.
- `docs/validation/swap-experiment.md`: Link generated hero graphics.
- `forge/test/hero-graphics.test.ts`: Tests `--check`, exact figures, valid SVG structure, zero banned claims (`compliant`, `certified`, `first`, `only`), and mutation/tamper failure.

## Verification
1. Write `forge/test/hero-graphics.test.ts` first (confirming it fails before implementation).
2. Implement `generate-graphics.mjs`, run `--write`, and verify `--check` exits 0 with zero diff on re-run.
3. Confirm `hero-graphics.test.ts` passes and demonstrably fails when any emitted figure or banned claim check is mutated.
4. Run serial gates under `gate.lock`: forge `build`, `check:manifest`, `test`; bench-bridge `test`; `node scripts/check-notice.mjs`; reference `--check` & `--check-census`.
