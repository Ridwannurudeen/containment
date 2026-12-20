# w9-gate-by-id: fail-closed release status match by stored id

Lane: `w3-gate-by-id` on base `dcb4a78` (w3-setup-chain). Local only.

## Bug

`WorkflowSetup.install` resolves the configured release status names against the
workflow read as the user, while the release validator reads the transition
target status as the app. On a site where those two reads return different
status names, guided setup saves the user-read name (for example "Fertig") and
the validator sees the app-read name (for example "Done"). `isReleaseStatus`
in `forge/src/containment.ts` compared names only, so the held lot was treated
as outside the release gate and the transition was allowed without approval.

The setup-chain two-context test pinned that fail-open result. This lane closes
it with a fail-closed-only change: it may add refusals, never remove one.

## Rule

A target status is a release status when either clause is true:

1. its status id is in the stored release status ids that install resolved, or
2. its status name matches a configured release status as before.

When no release status id list is stored (sites installed before this change),
only the name match applies, exactly as before. A missing list is never treated
as "nothing is a release status".

The rule lives once in `isReleaseStatus(settings, status, statusId)` in
`forge/src/records.ts` and is used by every release check that has a status id
at hand:

- the release validator and release re-check (`validateRelease`, `releaseAllowed`);
- the release revert guard (`settleRelease`) and its issue update trigger;
- the lot snapshot `released` flag.

## Persistence

`SiteSettings` gains an optional `releaseStatusIds?: string[]`. When
`WorkflowSetup.install` resolves the release statuses and the gate is installed
or already installed, its result carries the resolved deduplicated status ids.
The admin resolver's `installReleaseGate` handler writes those ids beside the
saved settings when the settings are unchanged since the install began, under
the site's `sample` write lease. `parseSettings` accepts and validates the
optional id list for storage and loading. No manifest, scope or schema
migration is needed. It stores at most 50 ids; when install resolves more, the
overflow statuses stay protected by their configured release status names.

`snapshotRevision` and `settingsVersion` in `forge/src/service.ts` both exclude
`releaseStatusIds` from their settings hash. The ids do not change the evidence,
its computed verdicts or the Configure form, and install persists them after
the held sample exists, so including them would make an already placed hold
stale and would make the next Configure Save fail as stale.

Configure ignores any client-supplied `releaseStatusIds`. It carries the
previously stored ids forward only when the space, work type and lowercased
release status names are unchanged; any change clears them until the next
install resolves them again. The same test, `sameReleaseScope` in
`forge/src/service.ts`, lets the install persist store the freshly resolved ids
on a settings version mismatch caused by an unrelated save (for example an
approver group change) while still skipping the write when the space, work
type or release status names changed.

Sites installed before this change have no stored ids and keep today's
name-only behaviour in the validator until an install resolves and stores
them. Self-test and guided setup step 4 do not count such a site as verified:
`workflowProtection` returns a receipt only when ids are stored, and
`verifyWorkflowProtection` returns unverified with guidance to run guided setup
(install) again.

## Deployment rule (GBI-3)

An older build cannot read settings that contain `releaseStatusIds`:
`parseSettings` rejects unknown fields. Merge this lane into `codex/m2-m3`
before deploying it to any site, and never deploy an older build to a site that
ran install on this build.

## Files

- `forge/src/records.ts`: `releaseStatusIds` on `SiteSettings`, parser, shared
  `isReleaseStatus`.
- `forge/src/workflow.ts`: return resolved release status ids from install.
- `forge/src/containment.ts`: pass status ids to the shared rule in all callers.
- `forge/src/index.ts`: persist install-resolved ids in `installReleaseGate`;
  use the shared rule in the issue update trigger.
- `forge/src/jira.ts`: accept the optional issue status id.
- `forge/src/service.ts`: keep `releaseStatusIds` out of `snapshotRevision`.
- `forge/test/setup-chain.test.ts`: flip the two-context test to expect the
  exact `RELEASE_APPROVAL_REQUIRED` refusal and a lot left `Held`; assert the
  stored ids.
- `forge/test/containment.test.ts`: id-only match refuses, name-only match
  still refuses, neither matches is allowed, missing list falls back to name,
  revert guard and snapshot use the same rule.
- `forge/test/guard.test.ts`: guard trigger uses the id rule.

## Verification

Mutation: drop the stored-id clause from `isReleaseStatus`, confirm the
two-context setup-chain test fails, then restore the file byte for byte.

Gates: forge build, check:manifest, check:ui-budget, forge test, bench-bridge
test, check-notice. Expected UI budget change: 0 B gzip (no UI asset change).
