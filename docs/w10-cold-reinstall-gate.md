# Cold reinstall release gate

Source pin: `d4a0d4e` on `w3-cold-reinstall-gate`. The app merge marker was absent and `git merge codex/m2-m3` reported "Already up to date" at the same commit.

## Problem

Finding SR-7 in `codex-runs/w2/REVIEW-second-run-FINDINGS.json` reports that on a reinstalled site where Jira kept the release validator, an ordinary status transition such as Done is refused with the generic gate verification message while Forge SQL storage is still cold. After storage preparation the same transition is allowed.

`ContainmentService.validateRelease` reads containment state through `db.getContainment` before it checks whether the destination status is guarded. On cold storage `getContainment` raises the pending-storage error through `ensureSchema`. The validator catch in `forge/src/index.ts` turns any thrown error into the fail-closed verification message. A fresh installation has no saved settings, so only the legacy Released status can be a release destination, and an ordinary Done transition has nothing to protect.

## Change

The release intake view already exists for reading stable tables while newer migrations run (`forge/src/database.ts:790-803`). Its `getSettings` returns `undefined` when the settings table is missing (`forge/src/database.ts:931-937`) and propagates every other SQL error.

- Add `getSettings` to the `releaseIntake` Pick in the `ContainmentService` constructor.
- In `validateRelease`, inside the `targetStatusId` branch and before `db.getContainment`, read settings through `releaseIntake.getSettings`.
- Return `true` only when that read returns `undefined` and `isReleaseStatus(undefined, targetStatus, targetStatusId)` is false, which is the legacy Released name rule with no configured release statuses. This is the proven-safe case from SR-7.

No refusal text, verdict, manifest, scope, shared engine or validator output changes.

## Why it stays fail closed

- Legacy Released with absent settings is still guarded by `isReleaseStatus(undefined, ...)`, so it proceeds to containment reads and fails closed while storage is cold.
- Any saved settings, including settings that configure a different release status, take the existing path. The short-circuit never runs when settings are present, so correlated setup proof checks and configured filters stay unchanged.
- A held lot on a cold reinstall is not allowed. Release targets still fail closed and warm or partially prepared storage still runs the existing hold checks.
- SQL read failures other than the missing settings table propagate to the validator catch and keep the generic verification refusal.
- The check performs no schema migration and no Jira request. Warm storage behaves as before for both release and non-release destinations.

## Tests

New tests live in `forge/test/release-regression.test.ts` and use the real `Database`, its `releaseGuardIntake` view, `ContainmentService` and `createReleaseValidator` over the SQLite-backed `MemorySql` adapter:

- the same ordinary non-held lot on a cold reinstall is allowed for Done, before and after storage preparation, without migrations or Jira issue calls;
- a partial schema with only the empty settings table present still allows that ordinary Done;
- a held lot on a cold reinstall targeting legacy Released is refused with the existing fail-closed verification message;
- a held lot on a partially prepared core schema targeting Released is refused with the exact `RELEASE_APPROVAL_REQUIRED` message;
- warm configured storage allows an unheld ordinary lot, refuses a held Jira marker and refuses an unapproved saved hold with the exact approval message;
- cold storage with configured settings refuses an ordinary non-release target fail-closed, and a settings read failure keeps the generic verification refusal.

## Mutations

Each mutation runs against a private copy of the compiled JavaScript with SHA-256 equality checked after byte-for-byte restoration, and the scratch copy is removed afterward:

- remove the short-circuit: cold ordinary Done is refused and the cold and partial-schema allowance tests fail;
- widen the short-circuit to ignore the release status check: the cold held lot and legacy Released tests fail.
