# Lane ej: access contract (J) merged with containment (E)

Merge of `w2-j` into the branch holding lane E. Conflicts were in `forge/src/containment.ts`, `forge/src/index.ts` and `forge/test/lab-resolver.test.ts`.

## Rule when both lanes touch a function
1. J's caller access check runs first (`access.verifySnapshot`, `verifyDecisionSources`).
2. E's evidence-identity check runs second (`matchesEvidence`, stale approval message naming both identities).
A caller without project access gets "The requested evidence is unavailable." and never a message that contains a hash or revision.

## Resolution decisions
- `current()`: parameters are `(site, calibration, lotId, expectedHash, allowUnaffectedLot, expectedRevision, access)`. `access.verifySnapshot` runs right after the lease-held snapshot and before the no-current-failure and revision checks.
- `snapshot()`: takes `displayedRevision` then `access`. Access is verified before the revision comparison, and prior-decision sources are verified per lot.
- `hold`, `sign`, `draftNotice`: signature `(..., authorize, expectedRevision, access)`. Every `current()` call, including the post-write confirmation, passes `access`, so J's post-write verification holds (decision stays pending, retry adds no duplicate Jira effects). `sign` keeps E's `allowUnaffectedLot=true` with no hash so the stale-approval explanation comes from `matchesEvidence`. `draftNotice` keeps E's strict lot check and revision binding.
- `draftNotice`: E's supersession flow (`writeNotice`, `confirmCurrent`) replaces J's inline notice checks, which E had already moved into `writeNotice`. `verifyDecisionSources` runs on the stored state before any write. `confirmCurrent` carries `access`.
- `recoverNotice` (E only): takes `access`, verifies the snapshot and stored decision sources. The resolver passes `access`.
- `index.ts`: the unified missing-actor refusal (`EvidenceUnavailable`) covers every Lab resolver, so E's separate actor check was removed. E's later hash check stays (recoverNotice needs no hash). `access` is forwarded to hold, sign, draftNotice, recoverNotice and the panel containment snapshot, and every containment reply passes `settings.projectId` to agent sync.
- Review fixes: `recoverNotice` re-reads the lease-held evidence after its Jira write and stays pending if access or the revision changed; an unfinished historical notice's Jira item is read as the caller before its lot is disclosed or recovered; the calibration behind a superseded notice is a verified decision source.
- Tests: J's refusal contract replaces E's specific messages for hidden notices, hidden recovery and a wrong-project context; all return the identical access-denied reply. J's access matrix entries carry the displayed revision. J's service tests pass `undefined` for the new revision slots. The resolver stub gained the three evidence readers J's type requires.

## New test
`mass-v3 approval sequence: a principal without project access...` in `forge/test/containment.test.ts`. A member holds, approves, corrects the export, is refused with both evidence identities, renews and approves again. At every step an outsider calls snapshot, hold, sign, draft notice (stale, current and fabricated pairs) and recoverNotice. Each gets the same refusal with no identity in it, no Jira write and no state change. Removing the access check from `current()` fails this test.