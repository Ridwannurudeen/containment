# One calculation for look-back decisions

All look-backs use one engine for release, Step, Linear and Bounded decisions.
Read metrology inputs as their round-trip decimal values. Keep calibration
offsets, span ratios, unit conversions and interpolation exact until the
decision is made. Both inner limits include equality. Only values strictly
beyond the outer limits fail. Use the same comparisons for the original
reading, the bounded correction and the made-worse test.

Use the existing uncertainty model. The fixed guard band determines the
verdict. The computed expanded uncertainty describes coverage and is combined
with the exact corrected value before converting the interval for display.
The arithmetic table uses the same decimal limits and marks corrected values
that cannot be reconstructed exactly from the displayed bias.

Include a calculation semantics version in each report and its evidence hash.
Recompute current reports from saved inputs when they are read. Keep historical
reports and holds as recorded. A hold written under earlier arithmetic needs
renewed review and a new second-person approval. The hold view and release
refusal identify the version change, as do amendment previews and the agent's
release explanation. This upgrade uses existing storage.

Include the version in imported preview digests so a previous preview expires.
Keep the saved case source digest stable for idempotent import.

Verify both entry points at the inner and outer limits using mass, pressure,
and voltage. Check the published baseline, July preview and corrected export
against their per-measurement reference verdicts and record their hash changes.
