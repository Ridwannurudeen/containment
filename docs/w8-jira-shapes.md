# w8-jira-shapes design note

Lane: `jira-shapes` (worktree `app-w3-jira-shapes`, branch `w3-jira-shapes`, base `e36fe9a`).
Goal: every strict read of a Jira payload on the judge path either accepts every documented shape or fails with an error that names the step and the field path (and, outside the workflow response error, the next action). Loosen reads only. Never loosen the write payload. Keep the `/rest/api/3/workflows/update/validation` round-trip before every update.

## Why

Install Test 1 found two live blockers that were both Jira response shapes staging had never produced:
- `projectUsages.projects.nextPageToken: null` on a team-managed space (fixed in `w3-nulltoken`);
- numeric validator ids in the release validator payload (candidate 3).

Both arrived through the same catch-all in `forge/src/workflow.ts` (`text()`, `object()`, `objects()`). Every failure produced `Jira returned an invalid workflow response. Open the workflow editor to configure the release gate manually.`, which hid the team-managed root cause for two install tests. A judge's Jira is the one environment nobody has tested, so the parse is made tolerant by type class first and strict by field name second.

## Strict read inventory on the judge path

Type classes: R = required, O = optional (absent or null is the same), ID = string or positive whole number, normalised to a string.

### forge/src/workflow.ts (23 `text(` matches: definition, 2 `response.text()`, 20 reads)

| Step | Field | Class | Base behaviour | Change |
| --- | --- | --- | --- | --- |
| inventory | response object | R object | bare catch-all | field-named |
| inventory | `workflows` | R array of objects | bare catch-all | field-named |
| inventory | `statuses` | O array (absent or null means none) | `?? []` then bare catch-all | field-named when present and wrong type |
| workflow | `id` | R ID | string only | numeric or string, normalised |
| workflow | `name` | O string | fallback to id | null as absent |
| workflow | `taskId` | O nullable string | truthy means pending | unchanged |
| workflow | `isEditable` | O boolean or null | strict boolean checks | unchanged, null is "not reported" |
| workflow | `version.id` | R ID | string only | numeric or string, normalised |
| workflow | `version.versionNumber` | R non-negative safe integer | bare `invalid workflow response` | field-named |
| workflow.statuses[] | `statusReference` | ID, falls back to entry `id` | string only, required | `statusReference` then `id`, numeric or string |
| workflow.transitions[] | `toStatusReference` | R ID | returned undefined on missing | field-named on wrong type, normalised |
| workflow.transitions[].links[] | `fromStatusReference` | O ID | ignored unless string | normalised |
| workflow.transitions[] | `id` | R ID | string only | numeric or string, normalised |
| workflow.transitions[].validators | array | O (absent or null means none) | `?? []` | field-named entries, `parameters` null as absent |
| statuses[] | `id` | R ID | string only | numeric or string, normalised |
| statuses[] | `name` | R string | bare catch-all in update payload | field-named |
| statuses[] | `statusCategory` | R string | bare catch-all in update payload | field-named |
| statuses[] | `statusReference` | ID, falls back to `id` | string only, required | same fallback rule as workflow statuses |
| statuses[] | `description` | O nullable string | copied even when null | null omitted |
| projectUsages | response object | R object | bare catch-all | field-named |
| projectUsages | `workflowId` | R ID | strict string equality | normalised; mismatch keeps the identity-changed message and names the field |
| projectUsages.projects | object | R object | bare catch-all | field-named |
| projectUsages.projects.values | R array | bare catch-all | field-named |
| projectUsages.projects.values[].id | R ID | string only | numeric or string, normalised |
| projectUsages.projects.nextPageToken | O nullable string | absent or null ends; number and empty string threw | absent, null or empty string ends; any other non-string is field-named |
| capabilities | response object, `forgeRules` | O array (null as absent) | bare catch-all | field-named |
| capabilities.forgeRules[] | `ruleKey` | R string when matched | text() | constant after exact match |
| validation | response object, `errors` | O array (null as absent means no errors) | bare catch-all | field-named |
| update | response object, `taskId` | O nullable string | truthy | unchanged |
| verify read | inventory shape again | same as inventory | bare catch-all | same readers |
| issue (refusal check) | `id` | R ID | strict string equality | normalised |
| issue | `fields`, `fields.project`, `fields.issuetype`, `fields.status` | R objects | bare catch-all | field-named |
| issue | `fields.project.id`, `fields.issuetype.id` | R ID | strict string equality | normalised |
| issue | `fields.status.id`, `fields.status.name` | R ID, R string | string only | normalised, field-named |
| transitions | response object, `transitions` | R object, R array | bare catch-all | field-named |
| transitions.transitions[] | `id`, `to.id` | R ID | string only | numeric or string, normalised |
| transitions.transitions[] | `name` | R string | string only | field-named |

Only the `statusReference` fallback to `id` and the null and empty `nextPageToken` handling and the numeric id normalisation change what is accepted. The update payload is still built from validated reads only, keeps the same fields and values as before for string-shaped responses, and still runs `/workflows/update/validation` and the fresh reread before `/workflows/update`.

### forge/src/records.ts (14 `text(` matches: definition plus 13 reads)

| Reader | Field | Class | Change |
| --- | --- | --- | --- |
| `parseSettings` | `projectId`, `issueTypeId`, `linkTypeId` | R ID | accept numeric or string Jira ids, normalised to string |
| `parseSettings` | `releaseStatus`, `approverGroup` | O string | null as absent; empty string still invalid |
| `parseSettings` | `additionalReleaseStatuses`, `refusalStatuses` | O list of strings | null as absent; empty string item still invalid |
| `parseRecord`, `parseCalibration`, `parseMeasurement`, `parseCheck`, `parseEvidence` | app-owned record fields | strict | unchanged: these validate data the app itself wrote, not Jira shapes |

### forge/src/jira.ts

| Method | Field | Class | Change |
| --- | --- | --- | --- |
| `projects()` | `values` | R array | field-named; `isLast` optional (missing or null falls back to `total` or an empty page); project ids numeric or string |
| `projects()` / `project()` | `id`, `key`, `name`, `projectTypeKey` | id R ID; rest O strings | normalised; issue-types pages tolerate missing `total` |
| `project()` | `issueTypes[].id`, `name`, `subtask` | id R ID; name O string; subtask O boolean | numeric or string ids; `subtask` absent means false |
| `linkTypes()` | `issueLinkTypes[].id`, `name` | R ID, R string | field-named; numeric ids normalised |
| `requirePermission()` | `permissions` | R object, entry optional | missing object is a field-named error instead of a TypeError; `havePermission` still must be `true` |
| `requireAdmin()` | `permissions.ADMINISTER` | optional | missing map is a field-named error instead of a TypeError |
| `issue()` | `id`, `fields.project.id` | R ID | numeric or string, normalised |
| `issue()` | `key`, `fields.description`, `summary`, `duedate`, `created` | O | null as absent |
| `issue()` | `fields.status.name` | O string | null or absent becomes empty name; present wrong type is field-named |
| `issue()` | `fields.labels`, `fields.issuelinks` | O arrays | null or absent becomes `[]`; type ids and linked issue ids normalised |
| `transitions()` | `transitions[].id`, `name`, `to.id`, `to.name` | R | field-named, numeric ids normalised |
| `status()` | `name` | R string | field-named, numeric id tolerated |

All normalisation happens at the `Jira` class boundary so callers (`setup.ts`, `service.ts`, `containment.ts`, `read-auth.ts`) compare strings consistently without changing their equality checks.

### forge/src/setup.ts

`SetupSelfTest` reads only through `Jira` (`project`, `linkTypes`, `issue`, `requirePermission`). Its comparisons (`project.id`, `project.issueTypes[].id`, `linkType.id`, `issue.id`, `issue.fields.project.id`, `labels`, `issuelinks`) are exact string comparisons and stay exact. Numeric ids and missing optional arrays are normalised by the `Jira` boundary. Tests drive `SetupSelfTest` through a real `Jira` over a fake transport for numeric ids, a renamed link type and a configured work type that is not `Task`.

### forge/src/index.ts (`createReleaseValidator` payload parse)

The payload parse helpers (`validatorId` and the `payloadObject` calls for `issue` and `transition.to`) move to `forge/src/jira-shapes.ts` (`releaseValidatorIds` and `ReleaseValidatorPayloadError`). Accepted shapes are unchanged: string of 1 to 32 digits or a positive safe JSON integer for `issue.id` and `transition.to.id`. A missing, empty, non-numeric or out-of-range field now throws a fixed field-named message that carries no payload value, for example `Invalid workflow invocation: issue.id was missing.` or `Invalid workflow invocation: transition.to.id was not a positive whole number.` The validator still returns the fixed fail-closed refusal text, and `validatorErrorDetail` allow-lists only those fixed field-named messages. `step` values and log format are unchanged.

## Renamed, localized and several Done statuses

Configure stores the release status as a name, not an id:
- `forge/static/index.html:74-82` has a free text input `releaseStatus` with default value `Done`.
- `admin.ts:687` sends `releaseStatus: releaseStatus.value` and `parseSettings` trims it; `releaseStatusesOf` (`records.ts`) trims the primary and additional statuses and deduplicates case-insensitively.
- `releaseTransitions` (`workflow.ts`) matches the configured names against `status.name.trim().toLowerCase()` from the inventory `statuses[]` entries. It never looks at `statusCategory`.

Consequences, pinned by tests in `forge/test/jira-shapes.test.ts`:
- A workflow whose Done-category status is renamed or localized (for example `Termine` or `Erledigt`) works when Configure names that status. Preflight, install and inspect pass.
- Leaving the default `Done` against such a workflow is refused with `Workflow "..." has no status named "Done". In Configure, choose release statuses that exist in this workflow. Nothing was changed.` The administrator can type the actual name, so nobody is blocked; matching is not widened to the `DONE` category because that would guard or release statuses the administrator did not configure.
- Several statuses in the `DONE` category (for example `Done`, `Released`, `Cancelled`): each one that should be guarded must be named as the primary release status or in `additionalReleaseStatuses`. Unlisted `DONE` statuses are not treated as release statuses.
- A GLOBAL transition into the configured status counts as incoming (team-managed workflows use GLOBAL transitions with empty `links`). A DIRECTED transition counts only when some link starts at a different status reference of the same workflow. A configured status reached only from itself or with no transition fails with the existing no-transition guidance.

## Variants and fixtures

All fixtures live in `forge/test/fixtures/jira-shapes/`. Each file is a wrapper `{ "label": "recorded" | "synthesized", "source": "...", "payload": ... }`.

No recorded workflow, project usage, transition or validator payload from staging exists in this worktree outside `remote/logs` and `remote/deploy`, which this lane must not read, and the owner's company-managed capture (owner gap 3) has not been saved yet. Therefore **every fixture in this lane is labelled `synthesized`**, built from the Atlassian Jira Cloud REST API v3 shapes as the builder knows them and from the shapes named in the nulltoken brief (team-managed `scope: {type: "PROJECT"}`, `GLOBAL` transitions with `links: []`, `nextPageToken: null`, version 0; numeric validator ids). The design note says so here; once the owner saves the raw company-managed payloads, those files should be added with the `recorded` label and this lane's synthesized company-managed fixtures replaced or checked against them.

| Variant | Fixture | Label | Expected |
| --- | --- | --- | --- |
| team-managed workflow | `team-managed-workflow.json` | synthesized | preflight compatible, install updates once, inspect installed |
| company-managed workflow | `company-managed-workflow.json` | synthesized | preflight compatible, install updates once |
| shared through a workflow scheme | `shared-scheme-usages.json` | synthesized | not gated: shared refusal, zero writes; gated: installed with only inventory read |
| read-only system workflow | `read-only-system-workflow.json` | synthesized | copy-and-associate guidance from preflight, install and inspect, zero writes |
| several Done-category statuses | `several-done-statuses.json` | synthesized | configured names guarded; unlisted Done status untouched |
| renamed or localized Done | `localized-done-workflow.json` | synthesized | passes when configured with that name; default Done refused with the named-status guidance |
| global transitions | `global-transitions.json` | synthesized | incoming transition counts; install succeeds |
| release status with no incoming transition | `no-incoming-transition.json` | synthesized | no-transition guidance, zero writes |
| nextPageToken absent, null, empty | `usage-pages.json` | synthesized | all three end pagination; empty page with token still refused |
| numeric ids and string ids | `numeric-ids-workflow.json` | synthesized | preflight, install, inspect pass; coverage ids are strings |
| statusReference absent | `absent-status-reference.json` | synthesized | falls back to status id; preflight, install, inspect pass |
| missing or renamed Relates link type | `link-types-without-relates.json` | synthesized | Configure can save another existing link type; self-test uses the configured id |
| work type not Task | `non-task-work-types.json` | synthesized | configure, preflight, install and self-test pass |

Invalid variants (each must return a field-named `WorkflowResponseError` message, never the bare catch-all): non-object inventory, non-array `workflows`, missing `workflow.id`, non-integer `workflow.version.versionNumber`, non-array `workflow.transitions`, non-object transition, non-array `workflow.statuses`, status entry with neither `statusReference` nor `id`, non-object `projectUsages`, missing `projects.values`, non-string non-null `nextPageToken`, numeric `nextPageToken`, non-array `capabilities.forgeRules`, non-array `validation.errors`, non-object issue, missing `fields.project.id`, non-numeric transition id, non-array transitions. HTTP 429 and 503 are simulated at every workflow step: inventory, projectUsages, capabilities, validation, update, verify read, issue read, transitions read and transition post.

## Still unverified live (for Install Test 2)

1. Company-managed workflow read shape: real `workflows`, `statuses`, `projectUsages`, transitions and validator payload (owner gap 3).
2. Read-only system workflow response from `/rest/api/3/workflows` and its `projectUsages` payload.
3. `statusReference` absent from one or both status lists in a real tenant response.
4. Numeric workflow, status, transition or project ids in a real tenant response (only numeric validator ids and `nextPageToken: null` have been seen live).
5. `nextPageToken: ""` from a real projectUsages page.
6. Renamed or localized Done status on a non-English site, and a site with several Done-category statuses.
7. Missing or renamed `Relates` link type on a fresh site (the app prefers `Relates` and falls back to the first available link type in Configure).
8. A software space whose default work-item type is not `Task`.
9. 429 and 503 at each workflow step on live Jira.

## Conflicts

- `forge/src/index.ts`: `w3-trigger-lease` edits the same file. The lane merges `codex/m2-m3` before gates and before editing `index.ts`.
- No manifest, scope, `shared/engine.ts`, verdict, release rule, `README.md` or `scripts/verify-site.md` change.
