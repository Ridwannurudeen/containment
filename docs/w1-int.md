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
