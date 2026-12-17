# w3 multi-cause closure: design

Scope: `forge/src/containment.ts`, `forge/src/amend.ts`, one additive method in `forge/src/jira.ts`, with tests in `containment.test.ts` and `amend.test.ts`.

1. **Decision sources.** `verifyDecisionSources` also reads every `additionalHolds[].calibrationIssueId`, so a caller who cannot read a secondary cause's calibration is refused before any view or write. This applies to the snapshot, hold, sign, draft, withdraw and recover paths.
2. **Release statuses.** The gate filters in `validateRelease`, `settleRelease` and `releaseAllowed` match any status in `releaseStatusesOf(settings)`. `protectionScope` appends any additional statuses after the primary one, so stored receipts stay byte-identical when there are none. The setup check target stays on the primary status.
3. **Secondary audit comments.** Hold and approval of an additional cause post an idempotent lot comment through `findComment`. The comment carries only the hold generation. The Jira containment mirror is still written only for the primary hold.
4. **`clearStaleHold(site, lotIssueId, calibrationIssueId, actor, authorize, access)`.** This closes the `NoCurrentFailure` trap: the gate refuses forever once the primary source stops failing.
   - It calls `authorize(lotIssueId, "edit")` first, then reads the Lab under the lease. It does not use `current()`, which throws on exactly this case.
   - Any unavailable onset fails closed with `EvidenceUnavailable`.
   - It verifies the snapshot, the onset tickets and every decision source.
   - It refuses an in-flight release check, a missing hold, and a mismatched lot.
   - Staleness comes from `snapshot.failures` plus `lotCauseReports`, never from a null report. It refuses while the named source still flags the lot.
   - It refuses while any other failure flags the lot without a current, different-person approval held for that source. A fixture hold counts only as the primary.
   - Other recorded holds whose sources no longer flag the lot do not block the clearance. They stay recorded, still block release, and can be cleared next. This avoids a deadlock between two stale holds.
   - **Clearing an additional hold:** it removes that hold and posts an audit comment.
   - **Clearing the primary while others remain:** it promotes one remaining hold, preferring a currently approved hold for a flagging cause. Signer and ready state are kept. The Jira mirror is rewritten for the new primary (private v2 marker) before SQL changes. An interruption leaves the lot held and fails closed, and a retry repeats the same steps.
   - **No hold remains:** it removes the `asfound-held` label and the containment property in Jira, posts the audit comment, then deletes the hold in SQL.
   - Jira text names only the lot and the hold generation, never evidence identities. `RELEASE_APPROVAL_REQUIRED` is unchanged.
   - The Jira status (for example Held) is not moved. A person decides the next status.
5. **Amendment parity.** `compareAmendment` evaluates every hold on a lot per source through `holdForSource`. Unmatched rows are tracked per lot and source, so a matched primary no longer hides an unmatched secondary. A fixture hold is never "Current" as a secondary. The preview resolver also passes secondary holds whose calibrations are mapped.
6. **Draft redaction.** New notice drafts print `Customer: [held in protected Forge SQL — review in Look-back]. Lot: <lot>.` The flagged customer stays authoritative in SQL (`notice.flaggedCustomer`). The legacy fallback accepts either the original customer line or the redacted line. It still needs the saved report whose hash matches the draft, so obsolete-notice detection keeps working.
