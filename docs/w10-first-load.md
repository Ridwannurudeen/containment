# w10-first-load: fixed sentences for engine and platform failures, automatic read retry, slow-load line, offline cost pin

Lane: `w3-first-load` on base `a6dde56` (codex/m2-m3). Local only.

## Goal

1. Engine exceptions and platform rejections never reach a judge as raw text. Each becomes one fixed sentence.
2. A failed first open of the Look-back panel or the Lab retries by itself instead of showing an error box.
3. Plain `Error` messages from Forge SQL or `@forge/api` are inventoried here, and only the ones the lane can trigger in a test are mapped.
4. The panel shows a slow-load line after 8 s with no data yet.
5. One cold `panelSnapshot` on the sample is pinned by counted Jira requests, SQL statements and serial read waves.

## Server mapping: `evidenceError` in `forge/src/read-auth.ts`

`evidenceError` stays the single choke point used by `failureReply` (admin and lab resolvers), `mcp.ts` and `amend.ts`. The Jira 429 pass-through and `JiraError` to `EvidenceUnavailable` rule are unchanged.

Built-in engine errors map to one app error whose message is a fixed sentence plus the class name only:

`Containment stopped on an unexpected reply from Jira or storage (<ClassName>). Retry; if it repeats, open Configure and run Self-test.`

Mapped classes: `TypeError`, `SyntaxError`, `RangeError`, `ReferenceError`, `EvalError`, `URIError`, `AggregateError`, `DOMException`. Control flow is unchanged: every mapped error still fails closed with `ok: false`.

### Inventory of plain `Error` messages on reply paths

| Source | Class or message | Can trigger in a test? | Disposition |
| --- | --- | --- | --- |
| `JSON.parse` (`Jira.json`, Forge SQL JSON columns, property reads) | `SyntaxError` | Yes: Jira fake returns a non-JSON body | Mapped through the engine class list |
| Built-in property, range and reference failures in consumers or storage parsing | `TypeError`, `RangeError`, `ReferenceError`, `EvalError`, `URIError`, `AggregateError`, `DOMException` | Yes: absent `fields.status` on a lot issue (`TypeError`) | Mapped through the engine class list |
| `@forge/sql` query and DDL failures | `ForgeSQLAPIError` (extends `ForgeSQLError` extends `Error`) | Yes: counting SQL adapter throws `ForgeSQLAPIError` | Mapped, class name `ForgeSQLAPIError` |
| `@forge/sql` migration helpers | `MigrationExecutionError`, `MigrationCheckPointError`, base `ForgeSQLError` (`name === "ForgeSQLError"`) | No: not exported from the package root and not raised by this app's resumable adapter, which calls `prepare` and `executeDDL` directly | Not mapped; listed here |
| `@forge/api` Jira proxy and authentication rejections | `HttpError` and its exported subclasses (`NotAllowedError`, `ExternalEndpointNotAllowedError`, `ProductEndpointNotAllowedError`, `RequestProductNotAllowedError`, `InvalidWorkspaceRequestedError`, `NeedsAuthenticationError`, `InvalidRemoteError`, `InvalidContainerServiceError`, `ProxyRequestError`, `SendEmailError`) | Yes: Jira transport rejects with `ProxyRequestError` | Mapped, report the concrete subclass class name |
| `@forge/api` fetch and platform failures | `FetchError`; platform error names (`FUNCTION_ERR`, `REQUEST_EGRESS_ALLOWLIST_ERR`, `FUNCTION_FETCH_ERR`, `NEEDS_AUTHENTICATION_ERR`, `INVALID_REMOTE_ERR`, `INVALID_CONTAINER_SERVICE_ERR`, `PROXY_ERR`, `SEND_EMAIL_ERR`, `API_NOT_READY_ERR`) | Yes: Jira transport rejects with `FetchError` | Mapped through `FetchError` and `isForgePlatformError` |
| `@forge/api` direct request code | `ApiNotReadyError` (`API_NOT_READY_ERR`), not exported from the package root | No direct construction through the root export | Mapped by `isForgePlatformError` name check |
| App guidance text (`Jira returned an invalid ... response`, `Jira could not reserve storage preparation`, `SQL did not return a clock ...`, `StoragePendingError`, `JiraError`, `EvidenceUnavailable`) | App-owned sentences | Yes | Not mapped; these are app messages and keep their existing text |

No resolver test outside the named service-level `jira-shapes.test.ts` cases pins a raw built-in message; those two tests (`revertRelease` and `lab.run`) call the services directly and stay green, so fail-closed is kept.

## Client mapping: `PlatformReplyError`

A rejected `invoke` is wrapped in `PlatformReplyError` with fixed text in `forge/ui/src/bridge.ts` and `forge/static/admin.ts` `request`:

- Reads: `Forge did not return a reply. This can happen on the first open after install or an update.`
- Writes and actions: `Forge did not confirm this action. Refresh to see whether it finished before trying again.`

`saveMeasurements` keeps `MeasurementSaveOutcomeUnknown` for every rejection and its 30 s timeout. A reply with `ok: false` keeps its existing text and is not wrapped. In the bridge, a read request is one whose name ends with `Snapshot` (`panelSnapshot`, `labSnapshot`) or begins with `stored`, `whatIf`, `onset`, `preview`, `list` or `openC` (`storedEvidence`, `whatIf`, `onsetCandidates`, `previewAmendment`, `previewCase`, `previewCaseAmendment`, `listCases`, `openCase`, `openCaseReview`); every other request uses the write sentence. In admin, reads begin with `boot`, `proj`, `preflight` or `preview` (`bootstrap`, `projectDetails`, `preflightWorkflow`, `previewInvestigation`); every other request uses the write sentence.

## Automatic retry for reads only

`App.tsx` `load` retries `panelSnapshot` and `labSnapshot` when the failure is a `PlatformReplyError`, using the existing `PANEL_RETRY_DELAYS` (2 s, 4 s, 8 s; four attempts in total). The setup-lease busy sentence stays panel-only exactly as before. Mutations do not pass through the retry path and are never repeated. `holdLot` and the other writes show the fixed write sentence on the first rejection.

## Design-note gate: writes a snapshot call can make

| Path | Write possible | Duplicate-call safety |
| --- | --- | --- |
| Storage preparation (`Database.ensureSchema`, `prepareStorage`) | Migration DDL and `asfound_schema` / `asfound_settings` repair rows | Idempotent. Applied migrations are tracked by name in `__migrations`; the runner reserves with `INSERT IGNORE`, checks `__migrations`, and writes `INSERT IGNORE INTO asfound_schema`. A second call finds every migration applied and returns. Snapshot reads only probe the prepared schema and never run DDL themselves. |
| Stored runs and summary comment (`service.run`, `putResults`, `saveRun`, `setEvidence`, `writeEvidence`) | Run rows, Jira evidence property, summary comment | Not reachable from `panelSnapshot` or `labSnapshot`. `service.run` is called only by admin `runLookBack`, the issue-updated trigger and reconcile. `LabService.panel` and `LabService.snapshot` are read-only. |
| Onset recovery (`onsetRecovery`, `onsetNeedsReapproval` views) | None during the snapshot | Read-only. Saved onset writes happen only in the explicit `proposeOnset` and `approveOnset` resolvers, which take the sample lease and check the revision. |
| Containment sample lease (`ContainmentService.locked`) | Lease row acquire and release around the snapshot's containment read | Guarded: a random owner acquires the lease; a concurrent duplicate waits for the lease or gets the existing retry-shortly refusal; the owner releases in `finally`. |
| Pending correction reconciliation (`reconcilePendingCorrections`) | Correction records and clearing the correction outbox | Idempotent and lease-guarded: every `containment.snapshot` runs inside `locked`; `writeCorrectionRecords` skips records already present (`addCorrectionRecords` reports unchanged), and clearing an already empty outbox is a no-op. |
| Workflow protection, authorization reads, issue reads | None | Read-only. |

Conclusion: a duplicate `panelSnapshot` or `labSnapshot` is lease-guarded or idempotent on every write it can reach, so the read retry ships for both panel and Lab.

## Slow-load line

After 8 s with no data yet and a load still waiting or auto-retrying, the existing status paragraph reads `Still loading. The first open after install or an update can take up to 30 seconds.` It disappears as soon as data arrives or the load stops waiting. The existing `Loading Look-back…`, `Loading lab…`, `Updating evidence…` and storage countdown strings are unchanged while inside the first 7.9 s or during storage recovery waits.

## Offline cost pin

Measured on the mass-v3 sample through the real lab resolver over counting fakes (same harness style as `judge-integration.test.ts`; counts are identical before and after the admin run look-back):

| Measure | Pinned count |
| --- | --- |
| SQL statements (`adapter.execute`) in one cold `panelSnapshot` | 54 |
| DDL statements during that snapshot | 0 |
| Jira requests total | 28 |
| Jira requests as the app | 13 |
| Jira requests as the user | 15 |
| Mapped Jira issue reads for authorization | 11 (panel issue first, then remaining 10 in the pooled reader) |
| Serial read waves at `ISSUE_READ_CONCURRENCY = 6` | 2 (6 then 4 of the remaining 10) |

Read order is not changed.

## UI budget

Cap for this lane: +450 gzip bytes. The new UI text is one read sentence, one write sentence, the slow-load line and the small retry/state logic. Final measured growth: 433 gzip bytes (`193,725` baseline to `194,158` on Node 24.22.3, zlib level 9). `check:ui-budget` passes 1,243 bytes under its budget.

## Judge guide strings

Every string the judge guide (`docs/release/judge-guide-final.md`) quotes in its `If you see X` table still exists verbatim. Grep over `forge/src`, `forge/ui/src`, `forge/static/admin.ts`, `forge/static/index.html` and `shared` after this lane's edits:

```
OK  Preparing lab storage for first use:                                   forge/src/database.ts:473, forge/src/index.ts:620
OK  steps are ready. Retry continues setup.                                forge/src/database.ts:473
OK  Finishing lab storage setup. Retry continues setup.                    forge/src/database.ts:474
OK  Retrying in                                                            forge/ui/src/App.tsx:647, forge/static/admin.ts:515
OK  Updating evidence…                                                     forge/ui/src/App.tsx:228
OK  This workflow is read-only.                                            forge/src/workflow.ts:526
OK  Statuses in this workflow (Done-category first):                       forge/src/workflow.ts:636
OK  No sample lab is set up                                                forge/ui/src/App.tsx:1267, forge/ui/src/Lab.tsx:496
OK  A Jira admin opens Apps > Manage apps > Containment > Configure and chooses Run guided setup. To use your own records, open Import case below.  forge/ui/src/Lab.tsx:28
OK  Rovo access is not checked here. The investigation opens in Lab with Jira access.  forge/src/setup.ts:191
OK  Teamwork Graph returned nothing, possibly because consent is missing.  forge/ui/src/Panel.tsx:320
OK  Containment is not set up yet. A Jira admin can finish setup in Apps > Manage apps > Containment > Configure.  forge/src/service.ts:154
```

The templated workflow fragments (`has no status named`, `has no statuses named`, `and N more`) stay in `forge/src/workflow.ts:625`, which this lane did not touch.

## Files

- `forge/src/read-auth.ts`: engine, Forge SQL and platform error mapping in `evidenceError`.
- `forge/ui/src/platform-reply.ts`: `PlatformReplyError` and the two fixed sentences.
- `forge/ui/src/bridge.ts`: wrap rejected `invoke`; keep `MeasurementSaveOutcomeUnknown`.
- `forge/static/admin.ts`: wrap rejected `invoke` in `request` with read/write classification.
- `forge/ui/src/App.tsx`: read retry on `PlatformReplyError` for panel and Lab; 8 s slow-load line.
- `forge/test/error-surface.test.ts`: resolver-level fixed sentences, plain error inventory tests, offline cost pin.
- `forge/ui/test/bridge.test.ts`: bridge wrap, read/write sentences, `MeasurementSaveOutcomeUnknown` unchanged.
- `forge/test/admin-ui.test.ts`: rejected Configure invoke assertions now expect the fixed write and read sentences.
- `forge/ui/test/first-load.test.tsx`: end-to-end bridge plus App UI tests for retry, write no-retry, Lab retry and the slow-load line.
