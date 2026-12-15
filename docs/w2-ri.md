# Wave 2 RI integration

- Merge XI2 first. Keep the G2 review lifecycle and compose it with XI2's
  calculation-version and preview-digest checks before saving amended readings.
- Verify the checks refuse unverified input before changing the case or its Jira
  review, and that a reviewed amendment keeps the existing stale-label flow.
- Merge R second. Preserve XI2 guard-band and calculation-version checks, K3
  Jira marker corroboration, and R's lot, fixture and evidence-revision checks.
- Verify current, expired and renewed approvals through native action handlers.
  Keep the existing manifest bytes and verify the action contract at runtime
  and in the native prompt and skill.
- Run each merge's serial offline gates under the shared lock and verify the
  numbers against the independent reference generator.
