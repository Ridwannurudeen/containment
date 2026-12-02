# Checkpoint 5: look-back panel and Lab page

Scope: checkpoint 5 only. Preserve the existing admin page, engine arithmetic, motion, connector identity and scopes. No removals. Hold and Draft notice remain disabled with an explicit explanation until checkpoint 6 supplies containment; they must never suggest that a lot has been held or a notice created.

## Direction contract

THESIS: a quality manager should read the traceability chain and inspect one result as easily as a calibration certificate. This is an Operate surface inside Jira, using the existing Atlassian visual language rather than a marketing layout.

OWN-WORLD: Atlassian surface, text, border, focus and semantic tokens, supplied by `@atlaskit/tokens`; light and dark follow Jira. System UI text with tabular measurement figures; 24/18/14 px hierarchy, 4/8 px spacing, restrained 3 px controls. Fallback light palette: white `#ffffff`, ink `#172b4d`, muted ink `#44546f`, blue `#0052cc`, danger `#ae2e24`, amber `#7f5f01`. No external fonts or images.

STORY: identify the failed reference, follow its affected descendants, compare onset assumptions, select a dated measurement, inspect the engine's arithmetic, then review the affected lots and customers. The separate Lab page changes authoritative records and imports measurement CSV.

FIRST VIEWPORT: a compact failure heading and Refresh action above a policy-marked three-way onset switch. A narrow chain column sits beside a dated measurement timeline on desktop and above it on a phone. Selecting a dot reveals a worked arithmetic table for all three models below. Lots and customers follow in one table. All content reflows at 320/375 px.

FORM: chain relationships become a nested tree; time becomes positioned, keyboard-operable measurement dots; model comparisons and lots become tables. Signature interaction: switching onset recolours the same dots immediately without a network request. A 160 ms colour transition expresses the change and respects reduced motion. The supplied certificate direction fixes the composition; no concept selection is pending.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance. This extension preserves the existing admin visual system; no raster assets or replacement visual world are needed.

## Data and authorization

- Add `jira:issuePanel` `asfound-lookback` on Calibration properties and `jira:projectPage` `asfound-lab`, sharing a React/Vite Custom UI resource inside `forge/`. Preserve `app.id`, `asfound-balance` and `a2a-json-rpc` exactly.
- `panelSnapshot` derives the issue from trusted resolver context and returns the current notebook plus three full `LookBackReport` objects computed by `reportForCalibration`, or a null report for a non-failed/non-Calibration item. No browser engine copy, rounding-based verdicts or comment writes on read. Counts, lot verdicts and arithmetic come directly from the selected engine report. The saved policy is marked separately from the exploratory model.
- `labSnapshot` derives the project from trusted context and returns `{settings, records, lab, failures, revision}`. Live Jira properties remain authoritative in normal mode; Forge SQL remains authoritative in fallback mode. Verify the viewer can browse the configured project and every mapped issue before returning the notebook. Recheck edit permission on the relevant issues for writes. Reset remains admin-only.
- `saveRecord({revision,record})` edits existing instruments/calibrations while keeping ids, kinds and linked targets fixed. `saveMeasurements({revision,rows})` validates edits/imports against existing lots, instruments and stored release specifications. Rules/uncertainty/limits are historical release evidence, never silently rewritten. CSV preview validates every row before sending a batch; quoted cells, duplicates, unknown columns, invalid values and spreadsheet-formula text are handled explicitly.
- Saves reuse the site `sample` lease and reject a stale revision before side effects. Validate the entire proposed lab using the existing parsers and engine, revoke remote notebook trust, invalidate exports, write the requested records, synchronize validated current Jira snapshots to SQL, and publish through checkpoint 4's existing revision-qualified transport. A saved value is returned in a refreshed snapshot. Tests cover invalid/conflicting edits, permissions, fallback, stale editors and publication failures.

## Live updates and verification

The installed `@forge/bridge` 7.4.0 exposes Realtime. Use its project-scoped `subscribe`/`publish` with matching `contextOverrides: [Jira.Project]` after a successful Lab save. Events carry only an invalidation signal; each receiver reloads through the authorized resolver. Realtime failure preserves the save and offers Refresh; the saving page refreshes immediately regardless. A dirty editor is preserved across notifications and a stale save is rejected. No new Realtime dependency or OAuth scope is needed.

Primary API reference: [authorizing Realtime channels](https://developer.atlassian.com/platform/forge/realtime/authorizing-realtime-channels/), checked against the installed bridge declarations. Manifest syntax is checked against the installed Forge schema and all offline client-side linters. Live channel delivery, Jira permissions and site writes remain orchestrator checks after separately authorized deployment.

Before each commit: remote tests and local simulation; Forge tests, UI component tests and build; three-policy shared-engine parity; TypeScript, YAML/schema and client-side lint. `forge lint deferred` under the owner's non-contributor decision; no login/settings/cloud lint. Final review covers arithmetic fidelity, scoped access, safe publication, responsive light/dark screenshots, keyboard and loading/empty/error states. No later checkpoint, deploy, push or submission.
