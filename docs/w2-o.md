# Lane o: a saved onset adopted from a linked Jira ticket

Jira already knew: a ticket linked to the failed standard records the 14 July asset-label event. Adopting its date as the onset turns 16 results needing review into 11 and clears customer B. Until now the pin was a preview only.

## Rules
- Propose: a person picks a Jira-linked candidate ticket. The server re-derives the date from the ticket as that caller, so a client cannot supply a date. A ticket the caller cannot read, a ticket that is not linked, and a ticket that does not exist all get the same refusal, which names nothing.
- Approve: a different person approves the exact proposal they saw. The proposer is refused ("a different person must approve it"). The approver must also be able to read the ticket, and the ticket must still carry the proposed date.
- Only an approved onset is saved. It applies to the saved look-back (every reader of `reportForCalibration`), to holds, notices and the release gate.
- A proposal alone changes no evidence. Approving a new onset replaces the old one.

## Storage and evidence identity
- State is one row in the existing `asfound_containment` table under the key `asfound-onset:<calibration id>` (type `OnsetState` in `records.ts`: an optional `proposal` and an optional `applied`). No schema change and no new Forge scope. Sample reset already deletes every non-guard containment row, so it removes saved onsets.
- `LabService.notebook` attaches the applied onset to a copy of the failed calibration as `savedOnset` (`date`, `issueKey`, `issueId`, `proposedBy`, `approvedBy`). The stored record is never mutated.
- `core.ts` turns `savedOnset.date` into `pinnedOnset` (an explicit preview option still wins). The look-back hash covers that effective onset date. The Lab revision binds the saved calibration's source ticket and attribution too. Replacing the source at the same instant preserves the report hash and changes the revision, so every hold, approval and notice bound to the old identity stops matching (lane E rule: the messages name both identities).
- Caller access (lane J): `readSnapshot` reads the saved ticket as the caller whenever a caller transport is given (panel, Lab, agent actions, amendment preview), `ContainmentService` reads it after `verifySnapshot`, and the preview and context resolvers read it in `index.ts`. Replies are refused as a whole when the ticket is hidden, with the neutral lane J message. A proposal whose ticket the caller cannot read is not shown to them.

## Sample
- Create adds one step after the fixture hold (one Jira read: the ticket the event ledger recorded): the fictional sample technician (`asfound-fixture-technician`, lane S) proposes the EV-0714-TAG ticket as the onset. A lone judge is the genuine second person.
- When the judge approves a fixture proposal, the fixture hold on GP-26Q4 is rebound to the new evidence (a person's hold is never replaced), so the solo path to release stays open.
- `SAMPLE_V3_ONSET_AMENDMENT` in `shared/sample-lab.ts`: swap the values of GP-BAL03-03 (Q3, a failing 100055 mg) and GP-BAL03-06 (Q4, a conforming 99964 mg). Both are after 14 July. Verdict totals stay 54 / 4 / 7 under the saved onset; GP-26Q3 drops from 5 to 4 flagged results and held lot GP-26Q4 rises from 6 to 7. The earlier BAL-01 pair (03 and 20) preserves totals trivially once the onset is saved, because BAL-01 was adjusted before the label and every in-scope BAL-01 reading conforms, so it changes no review set.
## Panel
`Panel.tsx` says "Saved onset: <date>, from <ticket>, approved by <person>" when one exists, and keeps "preview" wording otherwise. A proposal shows its effect (review count and customers, before and after) and an Approve button for a different person.

## Numbers
`docs/numbers.md` gains two columns (July 14 saved, saved and amended). No existing figure moved. The reference package (`docs/validation`) gains the same two scenarios and one export, reproduced by the independent calculator.

## Tests
`forge/test/containment.test.ts` (propose, approve, self-approval, hidden ticket, stale approvals, gate, fixture, solo path), `numbers.test.ts`, `v3-reference.test.ts`, `forge/ui/test/components.test.tsx`.

## Outside the listed files (smallest additive changes)
- `forge/src/core.ts`: a saved onset on the calibration becomes `pinnedOnset`.
- `forge/src/index.ts`: two resolvers (`proposeOnset`, `approveOnset`) on the existing access contract; the saved ticket is checked on preview and context reads.
- `forge/src/actions.ts`, `forge/src/amend.ts`: pass the caller's `readIssue` to `readSnapshot`.
- `forge/ui/src/App.tsx`: one handler that calls the two resolvers and reloads.
- No manifest change. The resolvers are on the existing `resolver` function; no new scope.
## Review fixes (Neon)
- The saved-onset ticket is now checked inside `authorizeLabRead.verifySnapshot`, so every snapshot path (run look-back, check proposals, record and measurement saves) refuses a caller who cannot read it.
- `proposeOnset` and `approveOnset` require a 64-hex revision and accept only their own action's keys.
- Approving validates the date against the engine first, authorizes the sample lot's edit (and transition when it is not held) only when a sample hold needs to move, and keeps the proposal if the hold move is interrupted, so the same approval can be retried and resumes it.
- Proposing and approving pass the lab already read under the lease to the ticket scan instead of reading it again.
- The onset row key is hashed when a calibration id would not fit the 128-character column (`forge/src/onset-key.ts`, outside `records.ts` because the browser bundle imports that file).
- Panel: the proposer sees "Proposed by you"; the Propose button hides only for the same ticket and the same date; a failed reload after a change shows no success message.
