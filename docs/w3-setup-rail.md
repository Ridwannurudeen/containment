# Lane w3-setup-rail: one-click "Prepare hero walkthrough"

Scope: `forge/static/admin.ts`, `forge/static/index.html`, `forge/static/admin.css`,
`forge/test/admin-ui.test.ts`. No backend, manifest or Custom UI changes.

## Rail
- A `Prepare hero walkthrough` button sits beside `Save settings` and drives a 4-step
  status list: Save settings, Create mass-v3 sample & fictional hold, Install release
  gate, Verify Jira refusal on held GP-26Q4. Each step shows Not started, In progress,
  Done or Stopped as text.
- Space guard: the click handler refuses (no resolver call) unless `form.reportValidity()`
  passes and a space is chosen. The button is not disabled for an empty space, so the
  guard itself is what the safety test exercises. A fresh site never preselects a space.
- Each run derives its steps from the current bootstrap state, so Retry and resume
  share one path:
  - Save: skipped when the form is clean and matches the saved space.
  - Sample: complete mass-v3 skipped; `optionalSetup` pending resumes with
    `{ operation: generation, optionalSetup: true }`; an interrupted start resumes with
    `{ operation }`; otherwise `{ sample: "mass-v3", projectId }`. Never
    `pauseAfterEvidence`. Another sample, a reset in progress or a required reset stops.
  - Install: `installReleaseGate` replies `ok: true` with `installed: false` for shared,
    read-only or unresolved workflows. Anything but `installed === true` stops
    fail-closed with Jira's guidance; verify never runs.
  - Verify: only `verified === true` marks the step done and focuses
    `Open failed calibration <KEY>`. Any other reply stops with the unverified message.
    Retry after an attempted verify only reloads setup, like the manual button, so the
    release transition is never re-posted blindly.
- Any `ok: false` reply (including non-admin denial) throws in `request()` and aborts
  the rail at that step; later resolvers are not called.
- The rail display clears whenever the protection receipt does (`clearSelfTest()`: settings
  edits, Create, Reset, Install, Self-test, reloads), except mid-run reloads of the rail
  itself, so a stale "Done" never outlives the receipt.

## Contrast (L41)
- Dark-mode Reset hover was `#ff9c8f` on `#454f59` (4.14:1). Both dark token blocks gain
  `--danger-hover: #ffd5cf` and `--danger-hover-surface: #2c333a` (9.55:1). A
  `button.danger:hover, button.danger:active` rule uses them ahead of the Atlassian
  tokens in dark mode; light mode falls back to the existing token chain unchanged.
