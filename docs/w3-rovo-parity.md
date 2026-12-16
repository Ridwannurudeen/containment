# Lane w3-rovo-parity Design

1. **Settings schema (`forge/src/records.ts`)**:
   - Extend `SiteSettings` with optional `additionalReleaseStatuses?: string[]`, `approverGroup?: string`, and `refusalStatuses?: string[]`; validate them in `parseSettings` while keeping omitted fields backward-compatible.
   - Export pure `releaseStatusesOf(settings)` returning `[primary, ...additional]` (trimmed, case-insensitively deduplicated, defaulting primary to `LEGACY_RELEASE_STATUS`).

2. **Multi-cause `explain_verdict` (`forge/src/actions.ts`)**:
   - Look up `hold = holdForSource(state, calibrationItem.id)`, keeping `sqlHoldRecorded: anyHoldRecorded` and `fictionalHolder: (hold ?? primaryHold)?.by === FIXTURE_HOLDER` exact on `"different-source"`, and failing closed (`held: true`, `sqlHoldRecorded: true`, `approvalState: "repair"`) if `state.hold` is absent while `additionalHolds` is present.
   - Verify `state.hold` for Jira mirror parity, match `containment.ts` fixture-holder rules (`validFixtureFor` allows `FIXTURE_HOLDER` only on `primaryHold` with valid sample evidence, never in `additionalHolds`), and block `"current"` while any other cause lacks approval, is stale/expired, or needs repair.

3. **Fail-closed `check_fit_for_use` (`forge/src/actions.ts`)**:
   - Match refusal status tokens by word boundary on normalized separators (`Failed Calibration`, `OOT - Hold`, `Out of Calibration`, `Non-conformance`, `Out of Service`, `Do Not Use`, `On Hold`, `Overdue`, `Retired`, `Damaged`, etc.) plus `settings.refusalStatuses`.
   - Accept healthy statuses (`In Service`, `Backlog`, `In Calibration`, `Calibrated`, `Done`, `In Tolerance`, `Operational`, `In Review`, `Selected for Development`) without warning; emit `statusWarning` + `needsManualReview: true` only for genuinely unrecognized statuses.

4. **Read-only `CaseImport` parity (`forge/src/case-import.ts`, `forge/src/actions.ts`)**:
   - Export `evaluateImportedCase(document, policy, calibrationId?)` (returning `reports` map for O(F) `check_fit_for_use`) and `extractCaseReviewRef(issue)`.
   - Support colon-bearing `caseId`s (falling back to Jira lab in `check_fit_for_use` when no imported case matches), fast-fail unmapped numeric IDs before snapshot load, try review keys behind `BROWSE_PROJECTS` + `readEvidenceIssue` (propagating 429) even if lab records are unreadable, and report `reviewState: "current" | "stale"`.

5. **Non-mutating advisories (`forge/src/actions.ts`)**:
   - Include `uncertaintyAdvisory` in `run_lookback` and `explain_verdict` when `U′ > guardBand` (guarded rules) or `TUR < 4:1`, plus `resolutionNote` checking standard uncertainty `U / k < resolution / (2√3)`.
