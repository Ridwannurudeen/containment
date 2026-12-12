# Wave 1 integration

- Merge setup into the recommended mass-v3 path. Keep mass-v2 selectable.
- Keep the thermal name, disclosure and look-back for existing thermal labs.
  An unfinished thermal lab can only resume through Reset. Keep setup
  progress, storage preparation, agent synchronization and self-test intact.
- Use persisted sample choice when available. Resolve inferred legacy mass
  prefixes to v2 and refuse changes to the identity of a started lab.
- Keep pending Jira mappings across inconclusive searches during Reset.
  Retry Reset until the owned issue is identified and deletion is confirmed.
- Use the existing event ledger to complete one dated event per Create
  step, then publish the complete notebook and register it once.
- Reproduce the two reported UI failures and synchronize tests on the
  specific result each one checks. Keep default test concurrency.
- Verify with focused regressions followed by the four locked local gates.

## Integration review follow-up

- Bind `resetSample` starts to the generation shown by admin bootstrap and
  continuations to a persisted reset token, checked under the sample lease.
  Reuse the SQL operation column and support legacy labs without a token.
- In admin `load`, refresh the settings form and work-item types when saved
  settings change. Start Create with the project visible in the form.
- In `Database.initializeSchema`, reduce serial ledger reads before the first
  DDL while preserving the database-clock lease and rolling reservation cap.
- In `SetupSelfTest`, read owned issues in bounded groups and keep the fresh
  ownership check immediately before the diagnostic property probe.
- In `Jira.seedEvents`, keep the first ledger PUT throttle and recover using
  the SQL intent or mapping, without issuing Jira requests during the backoff.
- Verify workflow destinations before reporting release coverage. Keep the
  admin banner specific to agent synchronization.
