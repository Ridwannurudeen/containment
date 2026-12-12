# W1 setup reliability

1. **One remote registration per sample.** Create invalidates stale Jira
   indexes before sample writes and coalesces remote revocations. Final
   publication and retries reuse the saved registration and its receipt.
2. **Resumable sample setup.** The chosen sample and operation persist before
   the first record. Create continues the saved operation under the sample lease.
   Reset invalidates its token and can resume at zero records. Retargeting an
   active operation requires Reset. Repair can resume existing retired samples.
   Definitive Jira 429 responses clear the rejected create intent in both sample
   paths and save Jira's retry delay. Ambiguous outcomes still use identity
   recovery. The admin page rereads saved progress after a failed step.
3. **Cold database in bounded steps.** The Forge adapter now runs its own
   resumable runner over the same `__migrations` table: it lists applied names
   through the DML endpoint and serializes workers through a short ledger lease.
   Version 5 is written after the evidence posting-state and operation backfills.
   Jira app properties elect the initial ledger creator across Forge runtimes.
   The shared SQL budget counts attempts, including failures and lost replies.
   When storage is pending, the admin page schedules `prepareStorage` in a
   separate invocation and can retry a failed step. The 5-minute reconcile
   also advances preparation. Each step starts at most 8 DDL statements,
   including the migration table, and starts none after 10 s. A serial cold
   install needs 21 DDL total. The rolling budget reserves room for ledger
   creation attempts within Forge's 25-per-minute limit.
4. **Agent sync across the bridge.** Every reply that reports agent sync now
   says `agentSync: "pending"`, `"ready"` or `"unverified"`. The status read
   has a one-second deadline. Lab, Look-back and admin show pending or
   unverified state while honoring the saved native result. Unfinished Jira
   publication keeps sync pending and blocks proposal acceptance before writes.
5. **Core and optional readiness.** `checks` keeps the five core checks and
   `ok` covers only them. A separate `optional` list reports remote agent sync
   from SQL and checks the configured release validator with a read-only
   workflow request. Graph and MCP report that access is unverified. Optional
   probes have one-second deadlines and supply the admin banner's sync state.
6. **Release intake during upgrades.** Known releases queue against compatible
   tables before waiting for storage. Older schemas record the event in reserved
   containment rows for the same reconciliation path.

Fresh Forge installation and Jira app-data scope approval remain live checks.
