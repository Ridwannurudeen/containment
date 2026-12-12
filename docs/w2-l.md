# Wave 2 L — Reference evidence

- Transcribe the fictional mass-v3 inputs into `validation/reference/sample.mjs`. Keep the reference on plain Node.js ESM with only built-ins.
- Derive the correction sign, calibration-time spans, uncertainty, and Step/Bounded decision from `m2-metrology.md` and the arithmetic and onset rules in `g3-reviewer-packet.md`.
- Generate `validation/expected-v3.md` with every row's scope and verdict in the saved, July preview and corrected scenarios. Commit the reference inputs, calculator and rendered answers before running the engine comparison.
- Enumerate unordered BAL-01 pairs and document the plan's cross-lot cohort, the wider cohort, and the exact changed review sets. Include the low-reading negative control.
- Generate the original and corrected measurement exports and a 71-row reference CSV that includes the intermediate arithmetic for hand checks.
- Add one runner test to compare inputs, every row, and lot and customer rollups. Record any differences and their disposition. Keep all product code untouched.
- Link the package from the G3 packet and keep technical sign-off with an independent human reviewer. Run the required gates in sequence under the shared lock.
