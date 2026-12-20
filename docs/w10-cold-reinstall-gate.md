# Cold reinstall release gate

Source pin: `d4a0d4e` on `w3-cold-reinstall-gate`. The app merge marker was absent and `git merge codex/m2-m3` reported "Already up to date" at the same commit.

## Problem

Finding SR-7 in `codex-runs/w2/REVIEW-second-run-FINDINGS.json` reports that on a reinstalled site where Jira kept the release validator, an ordinary status transition such as Done is refused with the generic gate verification message while Forge SQL storage is still cold. After storage preparation the same transition is allowed.

`ContainmentService.validateRelease` reads containment state through `db.getContainment` before it checks whether the destination status is guarded. On cold storage `getContainment` raises the pending-storage error through `ensureSchema`. The validator catch in `forge/src/index.ts` turns any thrown error into the fail-closed verification message. A fresh installation has no saved settings, so only the legacy Released status can be a release destination, and an ordinary Done transition has nothing stored to protect. The item's retained Jira properties can still carry a hold marker from the earlier installation, so the item must be read before Done is allowed.

## Change

The release intake view already exists for reading stable tables while newer migrations run (`forge/src/database.ts:790-803`). Its `getSettings` returns `undefined` when the settings table is missing (`forge/src/database.ts:931-937`) and propagates every other SQL error.

- Add `getSettings` to the `releaseIntake` Pick in the `ContainmentService` constructor.
- In `validateRelease`, inside the `targetStatusId` branch and before `db.getContainment`, read settings through `releaseIntake.getSettings`.
- Only when that read returns `undefined` and `isReleaseStatus(undefined, targetStatus, targetStatusId)` is false (the legacy Released name rule with no configured release statuses), read the item with `jira.issue(lotIssueId)` and return true only if the returned item id matches and `hasLotHoldMarker` finds neither the `asfound-held` label nor the `asfound-containment` property.
- A matching hold marker returns false, which the validator reports with the existing `RELEASE_APPROVAL_REQUIRED` message. A failed or malformed item read throws to the validator catch and returns the existing fail-closed verification message. A response without a `properties` object also returns false.

No refusal text, verdict string, manifest, scope, shared engine or validator output shape changes. The validator still performs one `jira.status` lookup for the target status on every call; on the short-circuit path it now also performs one `jira.issue` lookup for the item.

## Why it stays fail closed

- Legacy Released with absent settings is still guarded by `isReleaseStatus(undefined, ...)`, so it proceeds to containment reads and fails closed while storage is cold.
- Any saved settings, including settings that configure a different release status, take the existing path. The short-circuit never runs when settings are present, so correlated setup proof checks and configured filters stay unchanged.
- On the short-circuit path the item's retained hold marker is checked before Done is allowed. A retained `asfound-containment` property with no held label is refused with the exact `RELEASE_APPROVAL_REQUIRED` message. An item read failure is refused with the existing generic verification message.
- SQL read failures other than the missing settings table propagate to the validator catch and keep the generic verification refusal.
- The check performs no schema migration and no Jira write.

## Tests

New tests live in `forge/test/release-regression.test.ts` and use the real `Database`, its `releaseGuardIntake` view, `ContainmentService` and `createReleaseValidator` over the SQLite-backed `MemorySql` adapter. They establish:

- an ordinary non-held item and an item carrying only the retained `asfound-containment` property, with the same labels, destination Done, validator and cold storage state, get different results: the held item is refused with the exact `RELEASE_APPROVAL_REQUIRED` message and the ordinary item is allowed Done, with no Jira writes and no migrations;
- the same ordinary non-held item on a cold reinstall is allowed for Done before and after storage preparation, reading the target status and the item once per transition, with no Jira writes and no migrations;
- a partial schema with only the empty settings table present still allows that ordinary Done;
- when the item read fails on the short-circuit path, Done is refused with the existing fail-closed verification message;
- a held lot on a cold reinstall targeting legacy Released is refused with the existing fail-closed verification message;
- a held lot on a partially prepared core schema targeting Released is refused with the exact `RELEASE_APPROVAL_REQUIRED` message;
- warm configured storage allows an unheld ordinary Done, refuses a held Done whose item carries the held label, and refuses an unapproved saved hold on Done with the exact `RELEASE_APPROVAL_REQUIRED` message;
- cold storage with configured settings refuses an ordinary non-release target fail-closed, and a settings read failure keeps the generic verification refusal.

The regression suite does not establish cold held behavior for configured release destinations, and it tests only Done and legacy Released as destinations. It does not verify live Jira or hosted SQL.

## Mutations

Each mutation runs against the compiled `forge/dist/forge/src/containment.js`, restored from the original bytes after each run with SHA-256 equality checked. The scratch folder is removed afterward:

- remove the held-marker check on the short-circuit path: the retained-property held test fails because the held item is allowed;
- make the item property read throw: every Done attempt on the short-circuit path returns the existing fail-closed verification refusal instead of allowed.
