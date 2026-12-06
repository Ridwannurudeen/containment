# R9 lane C: Look-back first, explore onset switch, interval strip

Scope: section 3 "R9" lane C of `research/12-agreed-plan.md`, with section 7
(checkpoint 7 local gates; "second-person approval" wording) and the section 5
wording rules. Files: `forge/ui/src/{App,Lab,Panel}.tsx`, `styles.css`,
`forge/ui/DESIGN.md`, `forge/ui/test/components.test.tsx`, plus one minimal
backend field (below) in `forge/src/{service,index}.ts` and
`forge/test/lab-resolver.test.ts`.

## Why the Lab page needs one backend field

The Lab project page reads `labSnapshot`, which carries no look-back. The
engine imports `node:crypto`, so the browser cannot compute a report; the UI
may only import engine types. The page therefore needs a server field.

- `service.ts` exports `LabView extends LabSnapshot` with
  `lookBacks: { failureId: string; report: LookBackReport }[]` and a pure
  `labView(snapshot)`: one saved-policy report per entry of
  `snapshot.failures`, through the existing `reportForCalibration`. When any
  record is unready it returns `lookBacks: []` and never throws, so the
  existing "Finish CAL-..." recovery still loads. A failure the engine
  rejects gives `{ failureId, error }` instead of a report, so the page still
  loads to repair it. The issue panel refuses in both states; the Lab page
  must not.
- `index.ts` returns `labView(value)` for `labSnapshot`, `saveRecord` and
  `saveMeasurements`, because `App.save` replaces its data with the save
  reply. It is added after `verifySnapshot`, so it is outside the `revision`
  hash input. `LabSnapshot` is not widened, so other lanes' fixtures and the
  panel reply are unchanged.
- One saved-policy report is enough: `row.models[model]` already carries every
  model's verdict for every row, independent of the policy (engine
  `rejudge`). The explore switch derives dots and the caption from it.

## Look-back component (shared by the panel and the Lab page)

`Panel.tsx` gains an exported `LookBack` used by both pages:

1. **Header, constant.** Title, failure line, then the saved policy's
   overall counts, named: "Saved policy, Worst case: n now fails, ...". It
   reads only the saved-policy report and does not depend on the explore
   state, so it never changes while exploring.
2. **Explore onset switch.** Fieldset legend "Explore onset"; native radios
   "Worst case" (step), "Gradual" (linear), "Unknown timing" (bounded); the
   saved one keeps its "Saved policy" badge (accessible name "Worst case
   (policy)"). Initial value: the saved policy.
3. **Caption,** `aria-live="polite"`: "Under this assumption alone: n
   conform, n fail, n undetermined", counted over `row.models[model].verdict`
   of every result, then "Exploring is not saved; the counts above, holds and
   notices use the saved policy."
4. **Timeline dots** take `row.models[model].verdict`
   (conforms/fails/indeterminate) for colour, shape, `data-verdict`,
   accessible name ("..., fails under Worst case") and the picker options.
   The verdict-count row moves out of the timeline into the header.
5. **Arithmetic.** The model table row headers read "Worst case (step)" and
   so on; the explored row is emphasised. **U′ is shown to 2 significant
   figures** (`maximumSignificantDigits: 2`, display only); bias, corrected
   value and coverage interval keep full precision. The caption says so.
6. **Interval-against-limits strip,** per selected result: one row per onset
   model, the coverage interval as a bar coloured by that model's verdict,
   the corrected range between two dark ticks, over the shaded specification zone, with
   acceptance and failure limits marked when a guard band applies. The scale
   spans every limit and interval with a margin. The track is decorative
   (`aria-hidden`); each row's onset name and verdict are text, and the exact
   numbers are in the table above it.
7. **Lots and customers** table: identical columns. The Disposition column is
   rendered only when a disposition renderer is given (the panel); the Lab
   page has no issue context, so Hold, Draft notice, approval and Stored
   evidence (all issue-scoped resolvers) are omitted there and a note points
   to the failed calibration's work item.
8. Evidence and assumptions details, unchanged.

The panel keeps its `h1`, containment actions and the R8-D "Stored evidence"
section after the look-back, unchanged. The panel no longer reads
`data.reports` or `data.lots` (lot keys come from `records`, as in
`panelSnapshot`). Those backend fields stay (lane A owns `service.ts`; tests
assert them); removing them to shrink the panel payload is a lane A follow-up.

## Lab page

- Header ("Lab", record counts), the failure "Open ..." buttons, the Forge SQL
  fallback note and unfinished-record problems stay above the tabs.
- Tabs (`role="tablist"`): **Look-back** (first, selected on load), **Record
  edit**, **CSV import**. Arrow Left/Right, Home and End move and select
  (automatic activation, roving `tabIndex`). All three panels stay mounted and
  inactive ones are `hidden`, so drafts and the existing dirty guards survive
  a tab switch. "Finish CAL-..." switches to Record edit. The selected tab
  persists across refresh and save.
- Look-back tab: one failure shows directly; several get a "Failed
  calibration" picker. No failure: an empty state that points to Record edit.
  Unready records: a message to finish the pending save first (the problem
  block above has the button).
- The Lab error alert moves above the tabs, so a CSV or record error is
  visible from any tab.
- Save status becomes "Saved. The Look-back tab shows the updated evidence."

## Wording (section 5 and 7.7)

Visible "sign"/"signature" copy in `App.tsx` and `Panel.tsx` becomes
"second-person approval": button "Approve release"; "Held · awaiting
second-person approval"; "Held · second-person approval recorded"; status
"Lot held. Release needs second-person approval." and "Second-person approval
recorded. The lot remains held until its release transition."; note "Release
requires second-person approval." The `signRelease` resolver name is
unchanged. `manifest.yml` and `forge/src/index.ts` copy remain lane A's.

## Removed, moved or renamed (itemised)

- Moved: verdict counts from the timeline to the look-back header (now
  always the saved policy's overall counts).
- Renamed: onset legend "Onset model" to "Explore onset"; radio labels
  Step/Linear/Bounded to Worst case/Gradual/Unknown timing; badge "Policy" to
  "Saved policy"; model-table row headers as above; the sign copy above.
- Changed: dots show the explored model's verdict, not the policy report's
  overall verdict of the explored model.
- Moved: Lab "Edit a record" and "Import measurements" sections into the
  Record edit and CSV import tabs (content unchanged).
- Nothing else is removed. The 160 ms verdict-colour transition and its
  reduced-motion removal are kept and also apply to the strip bars.

## Tests (failing first)

Component tests: constant header while exploring; recolouring to
`row.models[model].verdict` with no resolver request; exact caption counts
derived from the fixture report (no hard-coded sample counts, because lane B's
flip changes them); U′ to 2 significant figures with full-precision
corrected/interval cells and an unchanged row object; one strip row per model
with its verdict; Look-back first on the Lab page, tab keyboard access,
drafts surviving a tab switch, "Finish" switching to Record edit; Lab empty
and unready states; panel Stored evidence unchanged. Existing Lab tests gain
one tab click; existing panel tests follow the renamed copy and the
model-verdict dots. Resolver tests: `labSnapshot` and both save replies carry
the saved-policy look-back with an unchanged revision; an unready record
gives `lookBacks: []`.

## Checks

`cd forge && npm test`, `cd remote && npm test`, Forge build,
`check:manifest`, `node scripts/check-notice.mjs`, Prettier 3.8.3,
`git diff --check`. Layout at 320 to 1440 px and both themes: a production
Vite build with a local mocked bridge if it can be rendered here; otherwise
reported as unverified.
