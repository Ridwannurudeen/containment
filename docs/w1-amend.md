# W1 amend: Saved evidence vs Proposed evidence

Goal: before a corrected measurement CSV is saved, show what the correction changes.

**Where it runs.** The brief assumed the engine already runs in the browser. It does not. `shared/engine.ts` imports `node:crypto`, and `impact-record.ts` carries its own `canonical` for the same reason. So the comparison is computed on the backend by a read-only resolver, `previewAmendment`, in the new `forge/src/amend.ts`. The CSV is still parsed and checked in the browser first.

**Resolver.**
- Same read path as `whatIf`: `readDb`, `authorizeLabRead`, `verifySnapshot`, the project context check, and a 64-hex revision that must equal the snapshot's revision.
- Approval state comes from `readDb.getContainment`, never from `ContainmentService.snapshot`, which takes a lease.
- It writes nothing.
- It is wired into `createLabResolver` through one optional dependency, so existing resolver fixtures are untouched.

**Comparison** (`compareAmendment(snapshot, rows, holds)`, a pure function):
- Rows are validated as `saveMeasurements` validates them: unique ids, no change of lot or instrument, and the lot's recorded limits, U, k and rule. Customer and shipped status are inherited from the lot record.
- The proposed lab upserts rows by id, exactly as a save would.
- Each failed calibration is computed twice with `reportForCalibration` under the saved policy: the saved lab and the proposed lab.
- **Accounting.** Every CSV row is accounted for exactly once:
  - changed (value or timestamp differs, or the row is new);
  - or identical to the saved row, which changes nothing.
- **Totals.** Still conforms, now fails, indeterminate, and the other two outcomes when either side is non-zero. Also the number of measurements needing review (`flagged`).
- **Shipped customers.** These come from the lot records' shipment data for each flagged row. The flagged-only customer list in `report.customers` is not used.
- **Per lot.** Flagged count for each lot in scope, with the lot's shipped status.
- **Approval.** For each lot holding a recorded hold for this failure:
  - Saved side: "Current" only when the hold is signed, ready and bound to the saved hash and revision.
  - Proposed side: when any row changes, the revision and the evidence hash both change, so it reads "Requires renewed review".
  - Wording, exactly: the gate binds approval to evidence identity; it does not judge materiality.
- **Zero consequence.** When totals, lots and shipped customers all match, the result says so plainly. It still names any approval that needs renewal.
- **Unchanged comparator.** My reading of the brief: one unchanged in-scope measurement, from the instrument of the first changed row and nearest to it in time, shown with its saved and proposed results side by side. It proves the correction moved only the rows it touched. A count of the other unchanged in-scope rows sits beside it. Any untouched row whose result changed anyway is listed separately; none is expected.

**UI.**
- `Amendment.tsx` renders a three-column table: Consequence, Saved evidence, Proposed evidence.
- Below it, a list of changed rows with one entry each. Selecting a row shows:
  - original and corrected reading, timestamp and lot;
  - calibration path and rule;
  - the saved-policy arithmetic on both sides: correction, corrected value, U′, interval and verdict.
- `Lab.tsx` requests the comparison on "Preview import". It drops the comparison when the lab revision moves. Import is enabled only for a comparison computed at the current revision, and the save still checks that revision on the server.

**Rename.** The Step label changes from "Worst case" to "Step change" in `ONSETS` and the admin policy select.

**Tests.**
- `forge/test/amend.test.ts`:
  - the v3 reference swap (03↔20: 49/8/8, 16 needing review, B leaves, Q2 1→0, Q4 7→8);
  - the zero-consequence control (01↔17);
  - the approval states;
  - zero writes at the resolver;
  - stale-revision refusal.
- `forge/ui/test/amend.test.tsx`: the same reference case through the Lab UI, the detail view, and import bound to the revision.
