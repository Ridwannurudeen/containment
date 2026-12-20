# w9-setup-chain design note

Lane: `w9-setup-chain` (worktree `app-w3-setup-chain`, branch `w3-setup-chain`, base `c6c474f`).
Goal: one stateful test per Jira shape that drives the judge's real first ten minutes through real code: `admin.ts` in jsdom, the real admin resolver handlers, real `WorkflowSetup`, `Jira`, `LabService`, `ContainmentService`, `SetupSelfTest` and `createReleaseValidator`, over one fake Jira transport serving the `jira-shapes` fixtures and accepting workflow updates. Each successful chain starts at pending storage, runs all four guided-setup steps to Done, refuses a real release transition with the exact `RELEASE_APPROVAL_REQUIRED`, runs Self-test with 71 of 71 reference rows, and opens the step-1 panel snapshot with 49 / 8 / 8, 16 needing review, 65 in scope and 71 measurements.

## Why

Both live blockers so far were Jira-shape bugs at a seam that unit tests of the separate parts could not see (`nextPageToken: null` on a team-managed space, numeric validator ids in the validator payload). A third blocker at guided setup stops a judge at step 1. `jira-shapes.test.ts` tested `WorkflowSetup`, `observeReleaseRefusal` and the validator apart; `judge-integration.test.ts` drove the journey over doubles for preflight, gate install and Jira verify; `admin-ui.test.ts` used fake resolvers. This lane covers that seam with real classes only.

## Chain shape

`forge/test/setup-chain.test.ts`:

- `createWorld` builds one fake Jira transport for both identities (`asApp` and the current user), backed by one in-memory SQLite adapter. Two `Database` instances share the adapter like `forge/src/index.ts`: a deferred `db` for the resolvers and services (first reads throw `StoragePendingError`) and a preparing `storageDb` behind `prepareStorage` that advances the schema in 8-statement steps. Every admin page therefore begins with the real storage-pending retry loop (3 second waits shortened to 0 in jsdom, delays recorded).
- The admin page is `static/admin.ts` bundled by esbuild with a local `@forge/bridge` fixture (same approach as `admin-ui.test.ts`). `window.testBridge.invoke` calls the resolver returned by the real `createAdminResolver`, wired with the real `LabService`, `ContainmentService`, `WorkflowSetup`, `SetupSelfTest` (including the real Rovo/MCP `run_lookback` probe) and `createReleaseValidator`.
- The fake transport serves `/rest/api/3/workflows` from the fixture only when the request body's `projectAndIssueTypes` is exactly the chain's configured space and work type; any other body returns `{ workflows: [] }`. It also serves `projectUsages`, `capabilities`, `update/validation` and `update` from the fixture. `update` merges the submitted workflow back into the inventory, so the verify reread and `inspect` see the installed gate. Every other endpoint is the same fake Jira used by `judge-integration.test.ts` (issues, properties, comments, links, transitions, statuses, permissions, projects, work types, link types).
- The fake `/issue/{id}/transitions` POST invokes the real `createReleaseValidator` only when the workflow inventory stored by the install (the merged `POST /rest/api/3/workflows/update` result, served back on every `POST /rest/api/3/workflows` read) has an enabled `forge:expression-validator` with this installation's extension key and `disabled: "false"` on that transition; otherwise it allows the POST with 204. It does not decide from release status names. Payloads are shaped per chain: `payload-validator-numeric.json` (numeric ids) for the numeric fixture, `payload-validator-string-ids.json` (string ids) otherwise. The test asserts the exact id types and values for every invocation. A refused verdict becomes the Jira 400 `errorMessages`; an allowed verdict moves the lot to the transition target.
- The guided-setup chain drives the real DOM controls: choose the space, work type, link type and release status, click **Run guided setup**, then assert the rail reads Done / Done / Done / Done, the `gate-protection` text names the refused transition and transition count, exactly the expected number of workflow updates and validations ran, the validator payload shape is exact, and every guarded transition then refuses a fresh POST with `[RELEASE_APPROVAL_REQUIRED]` while the lot stays `Held`. Every standard chain also asserts that each `POST /rest/api/3/workflows` read body is exactly `{ projectAndIssueTypes: [{ projectId, issueTypeId }] }` for its configured pair, so the non-Task chain pins every workflow lookup to work type 102. **Self-test** is clicked in the page and must show `Reference arithmetic: passed`, `71 of 71 reference rows match`, all five core checks passed, and `Workflow protection: ready`. The step-1 panel snapshot comes from the real lab resolver.
- The judging-window clock test runs the whole chain at both `2027-01-05T00:00:00.000Z` and `2027-02-03T23:59:00.000Z` inside one test, with `node:test` `mock.timers.enable({ apis: ["Date"], now })` for the entire chain (reset in `finally`; `setTimeout` stays real so lease-wait loops still run) and the action clock set to the same date. Each date independently pins step 1 (panel snapshot and the default-now `check_fit_for_use` answer for `BAL-01`) and the gate refusal; the two answers are then deep-equal in the same test. The sample records no `validUntil`, so the fit answer and hash are identical across the judging window; the only field that changes is the echoed `at`. While `Date` is frozen, the harness wraps the world's `db.acquireLease`: on a failed acquire it advances the mocked clock by `LEASE_WAIT_MS`, so a contended lease reaches its deadline and fails fast with the lease busy message instead of polling forever.

## Shapes covered

Successful chains (each reaches all four guided-setup steps Done, a real validator refusal, Self-test 71 of 71, and step 1's 49 / 8 / 8 and 16):

1. team-managed workflow (`team-managed-workflow.json`, string validator payload)
2. company-managed workflow (`company-managed-workflow.json`)
3. numeric ids everywhere (`numeric-ids-workflow.json`, numeric validator payload)
4. several Done-category statuses (`several-done-statuses.json`, Done plus Released, three guarded transitions)
5. localized Done status (`localized-done-workflow.json`, configured as Erledigt)
6. non-Task work type (Story id 102 with `payload-project-non-task.json`)
7. renamed link type (Relacionado id 10001 with `payload-link-types-without-relates.json`)
8. GLOBAL transitions (`global-transitions.json`)
9. team-managed workflow with empty status descriptions (`team-managed-empty-description.json`)
10. company-managed workflow with empty status descriptions (`company-managed-empty-description.json`)
11. already gated shared workflow (`shared-scheme-gated-workflow.json`, zero workflow updates)

Other chains:

- read-only system workflow (`read-only-system-workflow.json`): stops at rail step 1 (**Save settings**) with the full copy-and-associate guidance, `preflightWorkflow` is the last resolver called (asserted with `actionCalls.at(-1)`), no `saveSettings`, `createSample`, `installReleaseGate`, `verifyReleaseGate` or `selfTest` call happens, no Jira write or workflow update is sent, and no settings are saved.
- two read contexts (user read `Fertig`, app read `Done`), see the outcome below.
- recorded fixtures: any `kind: "workflow"` fixture labelled `recorded` that is a single editable workflow, exclusive to its configured space, with the validator capability and a guarded release transition is discovered at test time and added as a full chain. Recorded `kind: "payload"` fixtures whose ids match the chain shape are preferred as validator payload templates. No recorded fixtures were present in the worktree when this ran.
- status-list message test pins the exact new wording, the Done-category ordering, the eight-name cap, truncation (`and 3 more`), and the absence of status ids and customer data.

## Missing release status wording

`forge/src/workflow.ts` (`readInstallation`, missing-status branch) now appends the workflow's status names as the workflow read returns them, Done-category first, at most 8, names only, followed by `and N more` when truncated:

`Workflow "Workflow lokalisiert" has no status named "Done". Statuses in this workflow (Done-category first): "Erledigt", "Offen". In Configure, choose release statuses that exist in this workflow. Nothing was changed.`

No ids, categories or customer data appear. Tests updated for the wording: `forge/test/jira-shapes.test.ts` line 441 expectation only, plus three existing expectations in `forge/test/workflow.test.ts` (`Shipped`, the plural `Shipped` and `Archived` case, and the partial-coverage case whose old `doesNotMatch /"Shipped"/` asserted the old wording; it now asserts `Shipped` is not named as missing while the status list names it, and `inspect` still does not list it).

## Two read contexts: outcome

Setup: `localized-done-workflow.json` patched in memory so the workflow read returns the Done status as `Fertig` for the user while the app read (`GET /rest/api/3/status/{id}`) returns `Done`; Configure saves `Fertig`.

Outcome: **released (fail-open).**

- Guided setup reports all four steps Done, including step 4 (`Workflow protection verified in Jira...`). Reason: `ContainmentService.validateRelease` checks its setup-check shortcut by `targetStatusId` before the name check, so the fictional hold's correlated refusal still fires during the verify attempt.
- A real user release transition POST after setup is **accepted** (HTTP 204) and the fictional lot moves from `Held` to `Fertig`. Reason: the validator resolves the destination name through the app read (`Done`) and `isReleaseStatus` compares names only against the saved `Fertig`, so `validateRelease` returns `true`.
- This lane does not change the gate. Per the lane spec this is the fail-open case for orchestrator decision 7: gate by resolved release status id (treat `targetStatusId` in the install-resolved release status ids as a release) and get an Opus high review plus a live staging re-check before the merge cutoff. The chain test pins the current fail-open behaviour and names it in the test title.

## Bugs found

None found in the setup chain code. No edits were needed in `setup.ts`, `jira.ts`, `jira-shapes.ts`, `containment.ts` or `admin.ts`. The only production change is the missing-status message in `workflow.ts`; the two-context fail-open is a reported risk, not fixed here.

Mutation evidence (each source restored byte for byte afterwards; SHA-256 of restored files: `jira-shapes.ts` `7c1289bffe97b0b24246cfa1450608996acf8a30684ee1b25a3183dc5ae67131`, `workflow.ts` `3c0b1f0f2598c3dea34d0aa015890dfeb6d0505f86c21756cf868561637f1da7`, `admin.ts` `045322f903c2c92f8974e0b71d1a0082031bbd50e125f56fe9b44195df040a6c`):

- `releaseValidatorIds` rejects numeric ids: numeric chain fails (`Done, Done, Done, Stopped` instead of four Done); 15 of 16 pass.
- old `nextPageToken` handling (`null` no longer ends pagination): team-managed chain fails with `projectUsages.nextPageToken was null`, and 14 of 16 fail in total.
- `prepareStorage` removed from the admin retry loop: every one of the 13 admin-driven chains fails (3 of 16 pass: the message test and the two clock cases, which do not use the admin page).

## Chain follow-ups

- SC-1: the fake transition POST reads the stored workflow inventory written by the install and calls the real validator only for a transition carrying an enabled `forge:expression-validator` with this installation's extension key, not from release status names. A dedicated chain posts the release transition through the real resolver path and pins the 400 `[RELEASE_APPROVAL_REQUIRED]` refusal. Mutation check: writing the new validator with `disabled: "true"` in `workflow.ts` makes 19 of 23 tests fail: the standard chains stop at rail step 3 (`Stopped` for the installed-gate check), the dedicated chain fails at the transition (`204 !== 400`), and the clock chain fails at install verification. The four passes are the read-only chain, the already gated shared workflow, the status-list wording test, and the edited re-run whose second install re-enables the existing validator.
- SC-2 and SC-2b: `Date` is mocked with `node:test` `mock.timers` (`apis: ["Date"]` only) for the whole clock chain; nothing stalled because lease waits are uncontended and timers stay real. Both judging-window dates run in one test and the cross-date deep-equal is unconditional and independent of test order.
- SC-3: the test wiring now mirrors `forge/src/index.ts`: `ContainmentService` receives `db.releaseGuardIntake()` and the app `Jira` receives the installation identity scope.
- R2-1: when the gate is installed and `settings.releaseStatusIds` is undefined, the Self-test Workflow protection row stays not ready and reads "Workflow protection is unverified. Run guided setup (install) again to record the release status ids." Tests: the setup chain that removes stored ids asserts the exact row text; `setup.test.ts` adds a focused Self-test case, and the slow-Jira timing test stores ids so its missing-receipt assertion still pins the inspection message.

## Chain hardening

- CF-1: the clock chain harness wraps the world's `db.acquireLease`. With `Date` frozen, a failed acquire advances the mocked clock by `LEASE_WAIT_MS`, so the wait loop reaches its deadline and fails fast with the lease busy message instead of polling forever. Probe: holding the sample lease before settings save in the clock chain makes the clock test fail in 0.8 s with `Lab setup or another operation is running; retry shortly.` under a 30 s shell timeout; the probe edit was removed and the test file restored byte for byte. No `src` change.
- SC-4: the fake `POST /rest/api/3/workflows` read honours the request body's `projectAndIssueTypes`: it returns the fixture inventory only for the configured space and work type, otherwise `{ workflows: [] }`. Every standard chain asserts all its workflow read bodies equal `{ projectAndIssueTypes: [{ projectId, issueTypeId }] }`; the non-Task chain sends work type 102 throughout. Mutation: making both production lookup bodies in `forge/src/workflow.ts` (`inspect` and `prepareInstall`) ignore the configured work type by sending `issueTypeId: "10001"` fails only `setup chain: non-Task work type` (22 pass, 1 fail) at rail step 1 with `Stopped: Jira did not identify one workflow for work-item type 102 in space 10000`. `workflow.ts` was restored byte for byte (SHA-256 `b37f5fede051a66a815ed750cd516b2ed12dceba6ac40bfce6e52e349d792223`, unchanged in the diff).
- SC-5: the read-only chain now asserts `preflightWorkflow` is the last resolver call (`actionCalls.at(-1)`), matching the sentence in this note.

## Verification

- Focused run after restoring sources: `node --test dist/forge/test/setup-chain.test.js` -> 23 tests, 23 pass.
- Locked gates and final commit details are recorded in `codex-runs/w2/REPORT-setup-chain.md`.
