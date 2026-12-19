# R9 lane A: Done default, revert guard, second-person approval wording

Scope: section 3 "R9" lane A of `research/12-agreed-plan.md`, with section 7
(items 3 and 7) and the section 5 wording rules. Files: `forge/manifest.yml`,
`forge/src/{index,containment,jira,records}.ts`, `forge/static/{admin.ts,index.html}`,
their tests, and one sentence in `docs/r9-b.md`.

## 1. Release status "Done" by default

`records.ts` exports `DEFAULT_RELEASE_STATUS = "Done"`. It replaces the four
`"Released"` literals: `containment.ts` (`validateRelease`), `index.ts`
(`installGate`), `static/admin.ts` (saved settings without a status) and the
admin input's initial value in `static/index.html`. The guard below uses the
same constant. A site whose saved settings carry no `releaseStatus` (the admin
form always sends one, so only settings written another way) silently moves
from "Released" to "Done"; the report says so.

## 2. Setup choices preselected

Only when no settings are saved, and never saved automatically:

- software space: the first space Jira lists;
- work-item type: "Task" (case-insensitive), else the first type; also when
  the admin changes the space, unless a saved type is being restored;
- link type: "Relates", else the first type;
- policy (Worst case) and summary comment (Post as the app) already default
  to their first option; release status reads "Done".

Saved settings are restored exactly as before.

## 3. Revert guard in `issueUpdated`

The validator blocks the release transition on workflows that carry it. On a
workflow without it (a shared or default workflow), the guard undoes an
unapproved release after the fact.

**Pre-filter (no lease, no Jira call).** From the event: a `changelog.items`
entry for the status (`field` or `fieldId` `"status"`; the field names are an
assumed shape, parsed leniently), its `from` status id and its `toString`
name. Then the saved settings: the name must equal the release status
(case-insensitive); otherwise the guard is idle. `selfGenerated: true` events
are also skipped, as a secondary check only. The trigger gets no
`filter.ignoreSelf`, because `service.run` handles every update today.

**Decision, under the site lease.** `ContainmentService.revertRelease` takes
the lease once and calls the same unlocked check as `validateRelease` (now
`releaseAllowed`), so a concurrent approval cannot interleave. It then
re-reads the item and acts only if its current status is still the release
status. `service.run` and the guard run one after the other, never nested.

**Action, as the app.**

- A transition from the current status back to the event's `from` status
  exists: move the item back, then post one comment.
- None exists: post one comment and add the label
  `asfound-release-unapproved`.

The comment is plain text, matching the existing evidence comments. It says
the lot was "moved back" (or "could not be moved back"), why
(second-person approval of the current evidence is missing), and the Lab page
path `/jira/software/projects/<KEY>/apps/<appId>/<environmentId>` (the
documented project-page form; the key comes from the item key, the ids from
`getAppContext()` as `installGate` reads them). It names the Jira change id,
which is the dedupe key: a repeated delivery of the same event finds the same
comment (`findComment`) and posts nothing; a later, separate release attempt
gets its own comment.

**No loop, by state.** The app's own move back is a status change away from
the release status, so its event is idle. The label add has no status item,
so its event is idle. A repeated event after a move back finds the item no
longer in the release status. A repeated event after the fallback finds the
comment and the label already present.

**Errors.** A throw is never treated as "not approved", so an error never
moves an item. `issueUpdated` retries the guard up to three times, two
seconds apart (a busy lease throws), then lets the error propagate. Accepted
failure: if the move back succeeds and the comment then fails, the retry sees
the item out of the release status and stays idle, so the item is moved back
without its comment (Jira's history still shows the app's transition).

**Jira calls.** All existing `Jira` methods on the app (`asApp`) instance:
`issue`, `transitions`, `transition`, `findComment` (with `myself`),
`comment`. The only new shape is a label add, made by generalising
`addHeldLabel` into `addLabel(issueId, label)` (same `PUT /rest/api/3/issue/{id}`
with `update.labels`). Scopes: `read:jira-work` (reads) and
`write:jira-work` (transition, comment, label) are already in the manifest.
No new scope.

## 4. Wording: second-person approval

- `manifest.yml` validator description.
- `index.ts` validator messages.
- `containment.ts` approval errors and the approval audit comment ("Second-person
  approval recorded for lot ... This approval permits the configured release
  transition"). A retried approval after deploy posts the new text once.
- `static/index.html`: "Switch onset models" becomes lane C's "Explore onset"
  wording; "Policy onset model" becomes "Saved policy", with options "Worst
  case", "Gradual", "Unknown timing" (values unchanged).
- Internal names (`sign`, `signRelease`, `signer`, `signedBy`) are unchanged.

## 5. Carry-over (lane B review P3-C)

`docs/r9-b.md` "Limit" also states that a duplicate Jira item can result for
a shared id when search stays stale through Reset and the next Create after
reverting a flip.

## 6. Panel reply fields (lane C note)

Not dropped. `reports` is asserted by `forge/test/service.test.ts` and lane
C's component fixtures; `lots` is read by `ContainmentService.snapshot`.

## 7. Issue context lozenges (unproven, own commit)

Two `jira:issueContext` modules, `asfound-instrument-context` and
`asfound-lot-context`, shown by `entityPropertyEqualTo` on `asfound.kind`
(`instrument`, `lot`), the same condition pattern as the issue panel. Each has
the label "Containment", a static lozenge ("Instrument" or "Lot") and reuses
the `lab-lookback` resource and `lab-ui-resolver`. Manifest only: no new
function, no `dynamicProperties` (absent from the installed 13.7.0 schema),
no UI change. The body shows the panel's "No failed calibration on this item"
empty state on those items. The live module probe has not run, so whether
Jira renders them is unproven. Removal: revert that one commit.

## Tests (failing first)

`forge/test/guard.test.ts` (new): moves back an unapproved release on an
unwired workflow with one comment linking the Lab page; idle when approved;
idle on the app's own move-back event and on the label event (no loop);
idempotent on a repeated event; no-transition fallback adds the label and
one comment; idle for other statuses, other events and `selfGenerated`; an
error never moves the item. Done default: `containment.test.ts` and
`service.test.ts` release checks use the default; admin UI tests cover
preselection and "Done". The lozenge commit has no unit test (no test
reads the manifest); `check:manifest` validates it against the installed
schema and the client-side linters.

## Checks

`cd forge && npm test`, `cd remote && npm test`, Forge build,
`check:manifest`, `node scripts/check-notice.mjs`, remote `npm run simulate`,
Prettier, `git diff --check`. Live-only: the event payload shape, the move
back as the app, the Lab page path and the lozenges.

## Review fixes: fail-closed guard, legacy release status

From `codex-runs/r/R9-A-opus-review.md`, with the orchestrator's decisions.
These replace the "Errors" paragraph and the "Done" fallback above.

- **Legacy release status (P2-1).** Saved settings with no `releaseStatus`
  keep the old gate, "Released" (`LEGACY_RELEASE_STATUS`): the validator,
  `installGate`, the guard and the admin page all read it that way. "Done" is
  only the admin form's starting value, so new sites save it.
- **Fail closed (P1-1).** Under the lease, the approval check runs up to three
  times. Verified approval: idle. A definite "not approved": move back with
  one comment; if no transition leads back, or reading or making the
  transition fails, comment once and add `asfound-release-unapproved`. A check
  that still throws (for example the calibration is no longer failed, the lot
  left the report, or a record is unsaved): comment once and add the label,
  leaving the item in place, so a transient error never reverses an approved
  release yet nothing stays unflagged. An item deleted from Jira (404) is
  settled as gone.
- **Pending guard rows.** Before the first attempt, `issueUpdated` writes a
  row to the new table `asfound_release_guards` (migration 017; key site,
  work item, Jira change id or "" when absent; it also stores the previous
  status id). Settling the item deletes the row. A busy lease or another
  error leaves it, and the 5-minute `reconcile` re-runs every pending row
  before its own work, until each settles. Settling is idempotent (one
  comment per text, label added once), and the app's own move back and label
  are idle, so it never loops.
- **Cheap skip (P3-3).** Before any lease, an item is guarded only if it is a
  mapped lot, has containment state, or in Jira carries a lot `asfound`
  property, the held label or the containment property. Ordinary Done
  transitions in the space cost two SQL reads and one Jira read, and take no
  lock.
- **Test (P3-5).** The admin restore test saves values that preselection
  would not pick.
