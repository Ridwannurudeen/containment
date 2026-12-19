# Lane s: solo judge path and gate truth

A judge usually works alone. The person who holds a lot cannot approve it, so a solo judge could never finish the approval. This lane fixes that without pretending anyone else exists.

## 1. Fixture hold at sample creation
- Two Create steps after the measurements and checks are saved, before the notebook publish: `startFixtureHold` reads the look-back and binds the hold to its hash and revision in saved state (no Jira write); `finishFixtureHold` writes the Jira marker, label, Held status and comment, then marks it ready. Two steps keep each Create step inside the 25 s budget (a single step read 20 issues and ran 32 s in the slow-Jira test). `placeFixtureHold` runs both for callers that hold a snapshot.
- The holder is the fixture actor `asfound-fixture-technician`, shown as a "fictional sample technician (a fixture, not a real person)" in the panel and comments. It is not a Jira account. Its Jira comment has no mention and says it is fictional.
- It runs only inside `createSample`, only when the sample's own failed calibration and lot record are mapped and `GP-26Q4` is flagged in the saved report. Imported data never goes through it.
- Idempotent: an existing ready hold (any holder) is left alone; an interrupted fixture hold is resumed; a hold by a person is never replaced. Reset deletes the containment rows, so the next Create places one new hold.
- Repair hold on the registered fixture evidence renews the hold under the fictional technician with a new generation and no prior approval (see docs/w2-s2.md). On real data, a same-evidence marker repair keeps the original holder. A new hold on changed evidence belongs to the person placing it and needs another person's approval. `configure` refuses a policy or release-status change between the two Create steps.
- The supported corrected export keeps the sample eligible for a fictional re-hold. A solo judge can approve the current evidence and Containment then permits release, subject to the other Jira workflow rules. Unrelated imports and changes require a human holder.

## 2. Release ratchet
- `releaseAllowed` no longer lets a flagged lot with no hold through. A lot is flagged when the saved-policy report of any failed calibration lists it in `held` or `customers`.
- A flagged lot needs a current approval: a ready hold with a different signer, bound to the current calibration, hash and revision (lane E), on the lot's own Jira mirror. Any other state refuses.
- The saved-policy reports of all failed calibrations are computed in memory from one lab read (the held branch reuses the read it already has).
- A lot that is not flagged, and has no hold marker, still releases. J's caller-access checks are untouched (they run in `current()` before evidence identity).

## 3. Filter before lease
- `validateRelease` reads settings and compares the target status before taking the lease. A transition to another status returns true without a lease request.

## 4. Panel truth
- `LotContainmentView` gains optional `gate`, `reason`, `fictionalHolder`. The panel shows the gate status per lot, the reason Approve is disabled, and names the fixture holder as fictional.
- The approval comment on a fixture hold says the hold is sample data and the approval is not a real quality decision. The lot note no longer promises a gate it does not enforce when no hold is needed.

## Tests
`forge/test/containment.test.ts` (fixture hold, solo approve, self-approve refusal, flagged release, amendment, reset once, imported data, lease order) and `forge/ui/test/components.test.tsx` (gate status, reason, wording).
