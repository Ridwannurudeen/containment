# w3-gate-scale design

Six parts, no new scopes, no new Jira routes, no manifest edits.
1. Multi-status workflow (`workflow.ts`). `WorkflowSetupInput` gains optional
   `additionalReleaseStatuses`; the guarded list is `releaseStatusesOf(input)`.
   `releaseTransitions` returns the matching transitions plus the configured
   statuses no transition reaches. `inspect` reports `installed: false` and
   `install` changes nothing while any configured status is unreached (partial
   coverage is refused). With one status the messages and the coverage hash are
   byte-identical to before. `observeReleaseRefusal` treats every configured
   status as "already released". `index.ts` passes the saved list through.
2. Optional QA approver group. `Jira.callerInGroup(name)` reads
   `GET /rest/api/3/myself?expand=groups` (route already in
   `scripts/jira-openapi.json`, scope `read:jira-user` already declared) and
   throws unless `groups.items` is an array containing the group by name
   (case-insensitive) or group ID. `index.ts` calls it before `signRelease` and
   `approveOnset` only when `settings.approverGroup` is set; unset leaves the
   solo-judge walkthrough untouched.
3. `bootstrap` returns `lotCustomerConflicts: [{ issueId, issueKey, lotId }]`
   (saved SQL conflicts plus Jira-mode lots whose Jira property carries a raw
   customer that differs from SQL). No customer names leave the
   `legacyLotCustomer` resolver, which still requires `EDIT_ISSUES`.
4. `authorizeLabRead` reads mapped issues through a fail-fast pool of 6.
5. `LabService.snapshot()` no longer takes the `"sample"` write lease. Every
   mutation still takes it; TTL drops from 300 s to 60 s in `service.ts`,
   `setup.ts` and `index.ts` (Forge invocations end at 25 s). `containment.ts`
   and `database.ts` defaults are out of scope and stay at 300 s.
6. Self-test adds an optional "Rovo/MCP handlers" row: the app's own read-only
   `run_lookback` action runs against the sample failure within the optional
   probe budget. It states that Rovo chat and MCP Connected apps are
   tenant-gated and not checked; the "MCP" and "Rovo agent" rows stay unchecked.

Pool cost: +2 s per slow (1 s/call) solo approval step pushed it to 25 s; the
EDIT_ISSUES and ADD_COMMENTS checks in `authorizeTarget` now run together (23 s).

Open, unowned: `containment.validateRelease` (containment.ts ~1761),
`revertRelease` (~1874) and the `issueUpdated` guard (index.ts ~1300) match only
the primary status (multi-cause-closure lists only 274, 1952-1956). Until they use
`releaseStatusesOf`, an additional-status transition passes the validator.
