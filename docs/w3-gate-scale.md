# w3-gate-scale design

Six parts, no new scopes, no new Jira routes, no manifest edits.
1. Multi-status workflow (`workflow.ts`). `WorkflowSetupInput` gains optional
   `additionalReleaseStatuses`; the guarded list is `releaseStatusesOf(input)`.
   `releaseTransitions` returns the matching transitions plus the configured
   statuses no transition reaches. `inspect` reports `installed: false` and
   `install` changes nothing while any configured status is unreached (partial
   coverage is refused). When several statuses are configured and none is
   reachable, both messages name every configured status. With one status the
   messages and the coverage hash are byte-identical to before. `observeReleaseRefusal` treats every configured
   status as "already released". `index.ts` passes the saved list through.
2. Optional QA approver group. `Jira.callerInGroup(name)` reads
   `GET /rest/api/3/myself?expand=groups` (route already in
   `forge/scripts/jira-openapi.json`, scope `read:jira-user` already declared)
   and returns false unless `groups.items` is an array containing the group by
   name (case-insensitive); a group ID alone never matches. `index.ts` refuses
   `signRelease` and `approveOnset` when it is false (or the method is absent),
   only when `settings.approverGroup` is set; unset leaves the solo-judge
   walkthrough untouched.
   At release time: settings, the group included, are hashed into the Lab
   revision, so setting, changing or clearing the group makes every outstanding
   hold stale. The validator refuses until a fresh hold on the current revision
    is approved, and that approval passes the group check. Onset approval also
    records the QA group in force. If the recorded group differs from the
    current setting, the saved onset stops narrowing the suspect window and
    the gate assesses lots against the unpinned window. The Look-back and Rovo
     say “Onset needs re-approval under the current approval rules.” Clearing
     the QA group also makes an onset approved under a group stop narrowing
     the suspect window. Narrowing resumes only after the onset is proposed
     again and a different person approves it (a member of the current QA group
     when one is set).
     An unstamped approval remains valid while no group is configured.
    Group membership is not re-checked after signing. Checking another
    account's groups at release time needs a Jira route absent from
    `jira-openapi.json`. Configure explains both behaviors.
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

Merge dependency on multi-cause-closure (merged into this branch): that lane
switched `validateRelease`, `settleRelease` and `releaseAllowed` to
`releaseStatusesOf` and made the `issueUpdated` revert-guard trigger fire on every
configured status. Without it, inspect and the protection receipt would cover an
additional status the validator still let through. A cross-lane test in
`containment.test.ts` drives `createReleaseValidator`, `WorkflowSetup` built from
the app's own `workflowInput`, and `verifyWorkflowProtection` together: an
unapproved move into an additional status is refused until approved, and no
receipt is recorded unless every configured status is reached and gated.
