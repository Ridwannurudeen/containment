# Lane w3-rovo-parity Design

1. **Settings schema (`forge/src/records.ts`)**:
   - Extend `SiteSettings` with optional `additionalReleaseStatuses?: string[]`, `approverGroup?: string`, and `refusalStatuses?: string[]`; validate them in `parseSettings` while keeping omitted fields backward-compatible.
   - Export pure `releaseStatusesOf(settings)` returning `[primary, ...additional]` (trimmed, case-insensitively deduplicated, defaulting primary to `LEGACY_RELEASE_STATUS`).

2. **Multi-cause `explain_verdict` (`forge/src/actions.ts`)**:
   - Look up `hold = holdForSource(state, calibrationItem.id)` instead of only `state?.hold`, so secondary holds in `additionalHolds` are not mislabeled `"different-source"`.
   - Verify `state.hold` for Jira mirror parity and check every other failing calibration flagging `lotId` plus every entry in `state.hold` / `state.additionalHolds`: never report `"current"` while another cause lacks approval, is stale/expired, or needs repair.

3. **Fail-closed `check_fit_for_use` (`forge/src/actions.ts`)**:
   - Expand Jira status refusal matching to cover `Out of Tolerance` / `OOT`, `Quarantined`, `Held`, `Rejected`, `Non-conforming`, `Withdrawn`, `Recalled`, `Suspended`, `Blocked`, plus `settings.refusalStatuses`.
   - Emit `statusWarning` when an instrument or calibration has an unrecognized non-standard Jira status.

4. **Read-only `CaseImport` parity (`forge/src/case-import.ts`, `forge/src/actions.ts`)**:
   - Export `evaluateImportedCase(document, policy, calibrationId?)` and `extractCaseReviewRef(issue)` from `case-import.ts`.
   - Accept `case:<caseId>:<calId>` (or `case:<caseId>:<instrumentId>` for `check_fit_for_use`) and `asfound-case-review` Jira keys in `actions.ts`, enforcing `BROWSE_PROJECTS` (plus `readEvidenceIssue` on review keys) with zero SQL/Jira writes and always returning `source: "imported-case"` and `releaseAuthority: false`.

5. **Non-mutating advisories (`forge/src/actions.ts`)**:
   - Include `uncertaintyAdvisory` in `run_lookback` and `explain_verdict` whenever `U′ > guardBand` (for guarded rules) or `TUR < 4:1`, plus `resolutionNote` clarifying `resolution` is metadata not added to `U′`.
