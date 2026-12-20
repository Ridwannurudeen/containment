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
| `@forge/api` fetch and platform failures | `FetchError`; platform error names (`FUNCTION_ERR`, `REQUEST_EGRESS_ALLOWLIST_ERR`, `FUNCTION_FETCH_ERR`, `NEEDS_AUTHENTICATION_ERR`, `INVALID_REMOTE_ERR`, `INVALID_CONTAINER_SERVICE_ERR`, `PROXY_ERR`, `SEND_EMAIL_ERR`, `API_NOT_READY_ERR`) | Yes: Jira transport rejects with `FetchError`; plain Errors carrying those verified names | Mapped explicitly by a local name set covering all nine names; `@forge/api` 8.5.1 `isForgePlatformError` omits `FUNCTION_ERR`, `INVALID_REMOTE_ERR` and `INVALID_CONTAINER_SERVICE_ERR`, so the package helper is not used. `FetchError` and `HttpError` subclasses report their fixed class name. |
| `@forge/api` direct request code | `ApiNotReadyError` (`API_NOT_READY_ERR`) | Yes: plain Error with that name | Mapped by the explicit nine-name check with label `API_NOT_READY_ERR` |
| `@forge/api` runtime boundary | Plain `Error` such as "Forge runtime not found." from `out/api/runtime.js:111`, and other unnamed SDK failures | Yes: real `getAppContext` outside Forge through `bootstrap` | Normalized at the SDK boundary by `sdkFailure` in `read-auth.ts`: `readAppContext` wraps every context provider and `sdkCall` wraps `@forge/api` transports in `index.ts`, `database.ts` and `privacy.ts`. The reply uses the fixed sentence with label `ForgeRuntimeError`; deliberate app messages stay unchanged. |
| App guidance text (`Jira returned an invalid ... response`, `Jira could not reserve storage preparation`, `SQL did not return a clock ...`, `StoragePendingError`, `JiraError`, `EvidenceUnavailable`) | App-owned sentences | Yes | Not mapped; these are app messages and keep their existing text |

No resolver test outside the named service-level `jira-shapes.test.ts` cases pins a raw built-in message; those two tests (`revertRelease` and `lab.run`) call the services directly and stay green, so fail-closed is kept.

### Nested error surfaces

Three reply paths caught errors inside a successful reply or bypassed `failureReply`; each now applies `evidenceError` before serializing while keeping deliberate messages:

- `case-import.ts`: every case handler, including `listCases`, maps the caught error through `evidenceError`. `StoragePendingError` keeps `pending: "storage"` and `retryAfterSeconds`; setup guidance (`SETUP_REQUIRED`, space guidance) and case validation messages are plain app Errors and pass unchanged.
- `setup.ts`: the Configure Self-test Rovo/MCP handler probe catches its error, maps it through `evidenceError`, then builds the check message. Deliberate diagnostics such as `The handler returned no look-back evidence.` and `The requested evidence is unavailable.` pass unchanged; a `TypeError` or `ForgeSQLAPIError` becomes the fixed sentence in the check row.
- `service.ts` `labView` and `amend.ts` `compareAmendment`: caught calculation errors are mapped through `evidenceError` before filling the nested `lookBacks[].error` and `failures[].error` fields. Deliberate engine refusals (for example `CalibrationError` messages) pass unchanged.

## Client mapping: `PlatformReplyError`

A rejected `invoke` is wrapped in `PlatformReplyError` with fixed text in `forge/ui/src/bridge.ts` and `forge/static/admin.ts` `request`:

- Reads: `Forge did not return a reply. This can happen on the first open after install or an update.`
- Writes and actions: `Forge did not confirm this action. Refresh to see whether it finished before trying again.`

`saveMeasurements` keeps `MeasurementSaveOutcomeUnknown` for every rejection, its 30 s timeout, and any malformed reply. A reply with `ok: false` and a string `error` keeps its text verbatim and is not wrapped. Both clients validate the resolved envelope and body before reading properties: a null, primitive, missing or malformed body (including missing `value` on an ok reply or non-string error on a failed reply) becomes the fixed read or write sentence instead of a JavaScript decode TypeError.

The bridge also maps navigation, context and attachment failures:

- `router.open` and `router.navigate` rejections: the fixed write sentence (`PlatformReplyError`).
- `view.getContext` rejection in `cloudId`: the fixed read sentence (`PlatformReplyError`); a context without `cloudId` keeps `The site id is unavailable.`
- `view.getContext` rejection in `attachRecord`: `The record could not be attached. Print or download it instead.` (shared constant with the Impact view fallback).
- In `impact-record.ts` `attachRecord`, each `requestJira` call and each JSON decode is guarded separately and becomes `The record could not be attached. Print or download it instead.` Deliberate permission, size, HTTP status, listing and duplicate guidance pass unchanged. The attachment upload is never repeated.

In the bridge, a read request is one whose name ends with `Snapshot` (`panelSnapshot`, `labSnapshot`) or begins with `stored`, `whatIf`, `onset`, `preview`, `list` or `openC` (`storedEvidence`, `whatIf`, `onsetCandidates`, `previewAmendment`, `previewCase`, `previewCaseAmendment`, `listCases`, `openCase`, `openCaseReview`); every other request uses the write sentence. In admin, reads begin with `boot`, `proj`, `preflight` or `preview` (`bootstrap`, `projectDetails`, `preflightWorkflow`, `previewInvestigation`); every other request uses the write sentence.

## Automatic retry for reads only

`App.tsx` `load` retries `panelSnapshot` and `labSnapshot` when the caught error carries the structured `PlatformReplyError` name, using at most three attempts including the initial request (retry delays 2 s and 4 s). A resolved `ok: false` refusal whose text equals the read sentence is a plain `Error`, so it stops immediately and shows that refusal. The setup-lease busy rule stays separate and keeps its existing bounded schedule (2 s, 4 s, 8 s; four attempts in total). Mutations do not pass through the retry path and are never repeated. `holdLot` and the other writes show the fixed write sentence on the first rejection.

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

The slow-load timer starts once when the page first opens with no data and measures elapsed time across platform backoff and retry attempts, so an immediate platform rejection that is followed by a pending retry still shows the slow-load line at 8 s. When it fires, the existing status paragraph reads `Still loading. The first open after install or an update can take up to 30 seconds.` Storage countdown strings take priority over this line while storage recovery is counting down. The line clears when data arrives, on terminal failure (including the storage recovery cap), or on unmount; a setup-lease retry keeps its own separate schedule and cancels the slow-load timer. The existing `Loading Look-back…`, `Loading lab…` and `Updating evidence…` strings are unchanged before 8 s.

## Offline cost pin

Measured on the mass-v3 sample through a fresh production-configured lab resolver over counting fakes (same harness style as `judge-integration.test.ts`). The fixture seeds separately, then builds the measured dependencies like `index.ts`: `new Database(sql, undefined, { deferSchema: true, invocationId })`, read-only views, fresh service and containment. Because `database.ts` checks `__migrations` and `asfound_schema` on each invocation, the cold production start-up costs 2 more SQL statements than the shared warm fixture:

| Measure | Pinned count |
| --- | --- |
| SQL statements (`adapter.execute`) in one cold production-configured `panelSnapshot` | 56 |
| SQL statements in the shared warm fixture (retained as warm reference, not the gate pin) | 54 |
| DDL statements during that snapshot | 0 |
| Jira requests total | 28 |
| Jira requests as the app | 13 |
| Jira requests as the user | 15 |
| Mapped Jira issue reads for authorization | 11 (panel issue first, then remaining 10 in the pooled reader) |
| Serial read waves at `ISSUE_READ_CONCURRENCY = 6` | 2 (6 then 4 of the remaining 10) |

The read-wave test records the actual mapped authorization request starts behind completion barriers and asserts the panel issue is first, then a wave of six, then a wave of four. Setting `ISSUE_READ_CONCURRENCY` to 1 makes that test fail at the first wave assertion.

Read order is not changed.

## UI budget

Cap for this lane including fix round 1: +600 gzip bytes. The new UI text is one read sentence, one write sentence, the slow-load line and the small retry/state and reply-validation logic; navigation and context rejections reuse the fixed platform sentences and the attachment failure text is shared with the Impact view fallback. Final measured growth after fix round 1: 575 gzip bytes (`193,725` baseline to `194,300` on Node 24.22.3, zlib level 9; lookback initial 146,599 + admin initial 47,701). `check:ui-budget` passes 1,101 bytes under its budget.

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

- `forge/src/read-auth.ts`: engine, Forge SQL and explicit nine-name platform mapping in `evidenceError`; SDK boundary normalization in `sdkFailure`, `readAppContext` and `sdkCall`.
- `forge/src/index.ts`, `forge/src/database.ts`, `forge/src/privacy.ts`, `forge/src/mcp.ts`, `forge/src/amend.ts`, `forge/src/case-import.ts`: SDK context and transport boundaries wrapped; nested error surfaces mapped before serializing.
- `forge/src/case-import.ts`: case handler failures mapped through `evidenceError` while keeping storage pending metadata and deliberate case and setup guidance.
- `forge/src/setup.ts`: Self-test handler probe error mapped before building the check row.
- `forge/src/service.ts`: `labView` nested look-back error mapped; engine refusals unchanged.
- `forge/ui/src/platform-reply.ts`: `PlatformReplyError` and the two fixed sentences.
- `forge/ui/src/bridge.ts`: rejected `invoke` wrap; envelope and body validation; navigation, context and attachment failure mapping; `MeasurementSaveOutcomeUnknown` preserved; `saveMeasurements` uncertainty preserved.
- `forge/ui/src/impact-record.ts`: attachment Jira request and JSON decoding guards with fixed failure text; deliberate guidance unchanged; upload never repeated.
- `forge/static/admin.ts`: rejected `invoke` wrap, envelope and body validation with read/write classification.
- `forge/ui/src/App.tsx`: platform retry discriminator and three-attempt limit for panel and Lab; separate setup-lease schedule; slow-load line tracked across platform backoff and attempts.
- `forge/test/error-surface.test.ts`: resolver-level fixed sentences, nested surfaces, plain error inventory tests, case handler tests, production-configured cold cost pin and barrier-controlled read waves.
- `forge/test/setup.test.ts`: Self-test probe failure sanitization tests.
- `forge/ui/test/bridge.test.ts`: bridge wrap, malformed replies, navigation and context mapping, attachment guards, `MeasurementSaveOutcomeUnknown` unchanged.
- `forge/test/admin-ui.test.ts`: rejected Configure invoke assertions expect the fixed write and read sentences; malformed reply and sanitized Self-test row rendering tests.
- `forge/ui/test/first-load.test.tsx`: end-to-end bridge plus App UI tests for retry limits, malformed replies, navigation mapping, reject-then-hang slow-load line, resolved refusal stop and write no-retry.

## Fix round 2

- Reply sanitizer: `forge/src/reply-sanitizer.ts` is the single sanitizer for resolver, action/MCP and Self-test error text. `evidenceError` in `read-auth.ts` keeps the Jira 429, `EvidenceUnavailable`, `CalibrationError` and explicit class mappings and maps every other error through `sanitizeKnownError`. App-authored exceptions are tagged with `appError`/`markDeliberate` in `app-error.ts`; untagged plain errors pass only when their message is on the allow-list of deliberate gate, setup, Self-test and user-validation messages (static source messages plus anchored templates). Everything else becomes the fixed containment sentence, with a class label only for the existing inventory classes. `failureReply`, every registered resolver reply via `sanitizeHandlerReplies`, MCP returns and Self-test probe rows all use it.
- Transport boundaries: `forgeSqlAdapter` wraps prepare, bind, execute and DDL calls and converts plain SDK failures to `TransportFailureError`; Jira body reads (`Jira.json`, migration ledger, workflow and privacy response text) use `responseText`; `evidenceError` maps transport failures to the fixed sentence. Case JSON parsing catches syntax failures into the fixed invalid case JSON guidance and `field` maps engine errors before adding paths.
- UI shape validation: `validReply` in `platform-reply.ts` validates bootstrap, snapshot, selfTest, project and workflow values before bridge and admin return a successful value. Malformed successful replies throw `PlatformReplyError` and show the fixed read or write sentence. Attachment context in `bridge.ts` and every listed attachment entry in `impact-record.ts` are validated before duplicate checks or upload; malformed entries fail closed with `ATTACHMENTS_UNLISTED` and no POST. `Impact.tsx` shows only deliberate attachment guidance or `ATTACH_FAILED`.
- Slow-load line: `App.tsx` no longer cancels the mount slow-load timer on a setup-lease retry; mixed lease then platform retries keep the original 8 s deadline, while storage recovery still takes priority and terminal failure, data arrival and unmount clear it.
- UI budget: `theme.ts` now precompiles the 12 `@atlaskit/tokens` output strings exactly as `token(path, fallback)` returned them, dropping the unused token lookup table from the Lookback bundle. Final initial gzip total after fix round 2: 189,704 bytes (lookback 141,378 + admin 48,326), 4,021 bytes below the 193,725 base and 5,697 bytes under the check budget.
- Tests: `error-surface.test.ts` covers the Astra probes for invalid case JSON, SQL transport plain errors, rejected Jira body reads, the generic property test throwing raw TypeError, SyntaxError, ForgeSQLAPIError, FetchError and a secret-looking plain Error through every registered admin, lab, case, preview and MCP handler, and verifies every allow-listed deliberate message. `setup.test.ts` covers a plain transport Error in the Self-test probe row. `bridge.test.ts`, `r12-impact.test.tsx`, `first-load.test.tsx` and `admin-ui.test.ts` cover malformed successful values, attachment context/list validation and mixed retry slow-load timing.

## Fix round 3

- Provenance replaces message inference: `app-error.ts` brands deliberate app refusals with an explicit `code` and a fixed public call (`appError(APP_ERROR_CODE, message)`); a bare message argument is not trusted. `reply-sanitizer.ts` `publicError`/`evidenceError` converts at the catch point: deliberate app and engine refusals keep their code and message, Jira 429 passes, other `JiraError` becomes `EvidenceUnavailable`, and every unknown error becomes the fixed sentence. Diagnostic labels come only from a fixed `instanceof` table and fixed platform-name map in `reply-sanitizer.ts`; never from `error.name` or a constructor name.
- Transport boundaries: `transportFailure` keeps deliberate and recognised platform errors only; unknown Jira body rejections (including `NetworkError` with app-like text) become `TransportFailureError` and then the fixed sentence.
- The static allow-list, regex inference and global verified-message Set are removed. `sanitizeReply` only converts raw `Error` objects left in a reply; string messages are already public at their catch point. Nested error sites (`labView`, `compareAmendment`, Self-test probe, case handlers, MCP, `failureReply`) all convert via the same path.
- `NoCurrentFailure` is marked deliberate; the remaining plain `new Error` refusals in `service.ts` (earlier-installation/inspection guidance) and `jira.ts` (invalid sample search page) use the explicit app refusal code. Existing refusal semantics, storage-pending metadata and retry schedules are unchanged.
- Tests: R2-01 final `whatIf` refusal and nested engine refusals; R2-02 app-like Jira body rejection; R2-03 sequential and overlapping same-message calls; R2-04 provider subclass and raw names; source-enumerated main deliberate messages (engine refusals, `RELEASE_APPROVAL_REQUIRED`, guided setup guidance); R2-11 malformed attachment preflight with zero POSTs.

## Closed

The shared invoke decoder checks the success envelope and action-specific contract before returning to Look-back, Lab or Configure. The offline contract test compares decoder names with the registered Custom UI resolver actions.

- R2-05. Panel and Lab show the fixed read guidance for null record rows. The tests also exercise malformed failure, containment hold and Lab look-back rows, plus malformed bootstrap projects, customer conflicts and failure identity.
- R2-06. Configure refuses string-valued Self-test flags and success that conflicts with a failed core or reference check. Valid readiness and independent optional diagnostics still render.
- R2-07. Lab treats an empty successful receipt for a two-row measurement import as unconfirmed and reconciles by reading. An empty record-save receipt shows the fixed write guidance. Each regression observes one write.
- R2-08. An empty success receipt leaves the hold on GP-26Q4 unresolved. The regression checks for the fixed write guidance, one invocation and no saved confirmation.
- R2-09. Configure gives fixed read guidance for an empty preview report, a null result row or an empty correction report.
- R2-10. Configure issues zero Create calls for the tested invalid bootstrap operation shapes, invalid token strings, mismatched generation or string-valued creating flag.

### Write receipt follow-up

- RC-01. Hold and approval require a receipt for the requested lot with the expected state. Clearing a stale hold and withdrawing a notice confirm from the refreshed lot and the named source or draft. The regressions cover the unchanged ST-2610 and GP-26Q4 receipts, a refused refresh, and matching results.
- RC-02. Record edit requires a new revision for changed fields and a returned Lab view containing the submitted record. Unconfirmed outcomes prompt a reconciliation read. The calibration regression covers an unchanged readback, mismatched fields at a different revision, and changed fields returned at the old revision.
- RC-03. A full measurement save reply must contain every submitted reading with the same id, lot, instrument, timestamp and value. The two-row corrected export regression covers an unchanged snapshot and the saved readings.
- RC-04. Impact confirms attachment only when the Jira upload reply names the submitted HTML file. The regression exercises an empty upload result, an unrelated filename and the matching filename.
- RC-05. Record edit also confirms a same-revision save when the parsed record matches the ready record in both the starting snapshot and the returned Lab view. The mass-v3 and thermal tests cover equivalent resolutions, changed resolutions and repeated calibration dates.
- RC-06. Hold and approval receipts that include an evidence hash must match the submitted hash. Both sample tests reject the earlier approval after a correction and a refused refresh. Matching full and minimal receipts still confirm.
- RC-07. Draft notice receipts require a current draft id and key. Lots without drafts still load. The mass-v3 and thermal tests exercise the unchanged row and the successful draft receipt with a refused refresh.
- RC-08. On the lot panel, a successful refresh must verify the requested hold or approval against the lot revision and source evidence. Reusing an earlier minimal approval receipt for either action shows the fixed unconfirmed guidance when the refreshed source is still stale or awaiting approval, respectively. The mass-v3 and thermal regressions also confirm genuine holds, repairs and approvals, followed by a guarded release to Done.

The regression tests verify a single write per submission in these cases.

## Residual risk

- If the lot refresh fails, the panel still reports that the change was saved and asks the user to refresh before relying on the lot. Minimal receipts carry only the lot id, held and approved fields, so they cannot distinguish separate approvals of the same lot.
