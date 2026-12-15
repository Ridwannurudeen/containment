# Wave 2 C — Reading exchange challenge

- Add the challenge in Lab’s CSV import tab beside the existing amendment workflow. Use the existing form and comparison styles so the same evidence is legible on desktop and phone.
- Offer two reading selectors for the in-scope BAL-01 rows from different lots and buttons for exchanges 03 ↔ 18, 03 ↔ 14 and 03 ↔ 20. The results appear only after a preview runs.
- Have the authorized, revision-checked `previewAmendment` resolver take the two IDs and exchange only their saved values. The same comparison computes reading verdicts, totals, flagged IDs, customer review and prospective approval effects.
- Keep exchange selection and results local to the challenge. Discard outdated responses on a new selection, request or Lab revision. A challenge result has no save action. The existing corrected-export button, import preview and explicit save continue to use 03 ↔ 20.
- Extend the independent reference generator and comparison tests to reproduce and verify a row for each of the 151 in-scope cross-lot pairs. Document both verdicts, the unchanged totals, the flagged sets and customer effects.
- Test eligibility, approval and persistence boundaries, the three buttons, an arbitrary exchange, stale results and the canonical import path. Run focused tests during work and the full gates in sequence under the shared lock.
- Advance a Lab refresh generation in `App.load` and include it in the exchange challenge key. A refresh clears the result and disowns pending exchange replies even when the snapshot read fails. Keep the editor epoch tied to successful reads and saves so a failed refresh preserves drafts.
