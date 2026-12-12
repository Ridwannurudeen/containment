# Amendment comparison

Lab previews a corrected measurement CSV alongside the saved evidence before import.

## Computation

- `Lab.tsx` validates the CSV, then sends its rows with the displayed notebook revision to `previewAmendment`.
- `forge/src/amend.ts` uses the shared engine under the saved policy. The browser build omits the engine because it imports `node:crypto`.
- The resolver authorizes the project and mapped Jira items, checks the expected revision, and uses the SELECT-only database adapter. It reads stored containment without taking a write lease.
- The proposed notebook inherits recorded release terms and shipment status, and orders measurements as a saved notebook does. The comparison hashes the exact proposed evidence, including timestamp edits and inserts.
- Totals, review counts, per-lot counts and shipped customers come from both reports and the authoritative lot records.
- Changed rows appear once. Selecting a row shows each side's reading, timestamp, lot, calibration path, rule and arithmetic. Include a stable in-scope comparator where available.
- Distinguish unchanged aggregate counts from changes in which individual measurements need review.
- Distinguish current second-person approvals, pending holds and stale evidence. The gate binds approval to evidence identity; it does not judge materiality.

## Save and presentation

- The existing save resolver checks the notebook revision under the sample lease. Lab offers import only at the preview revision and blocks import when the proposed look-back fails.
- Customer notice drafts retain the hash and revision of their original assessment through the existing containment flow.
- Use the existing table styles, theme tokens and narrow-screen labels. Step reads “Step change”. The Lots and customers column uses shipped results and reads “Not recorded as shipped” for other lots.

## Regression cases

- Explicit mass-v3 Step swap of 03 and 20 keeps 49 conforming, 8 failing, 8 indeterminate and 16 needing review. Customer B leaves the list and Q2/Q4 move from 1 to 0 and 7 to 8.
- The 01 and 17 swap is the zero-consequence control. It still changes the evidence identity and requires renewal of an existing approval.
- Exercise a timestamp edit, row-only outcome changes, invalid arithmetic, stale revision refusal and the shipment column in focused tests.

## Review follow-up

- Share `LabService.readSnapshot` revision hashing with `compareAmendment` and evaluate approval on both evidence identities. Replay the reference swap and its inverse against `ContainmentService.validateRelease`.
- Share save-time validation of every calibration with preview, reusing proposed reports. Keep holds visible when their source has no failed look-back.
- Show recorded units and rules in `Amendment.tsx` even outside a look-back. Use the same current-preview condition for the `Lab.tsx` heading and import action. Use approval-status wording for unsigned holds.
