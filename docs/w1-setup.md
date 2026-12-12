# W1 setup reliability

1. **One remote registration per sample.** Create used to queue and attempt a
   revocation on every step. Create invalidates stale Jira indexes before
   sample writes and coalesces remote revocations against the stored intent.
   Fresh creation submits one revision when the sample is complete. A retry
   after a lost final response reuses the saved registration and its receipt.
2. **Resumable sample setup.** Migrations 019 and 020 persist the chosen sample
   and creation marker before the first record. Bootstrap resumes that choice
   through the shared v2/v3 prefix and until publication completes. Existing
   Jira identity recovery prevents duplicate work items. Reset clears the choice
   and can resume after the last mapped work item disappears.
3. **Cold database in bounded steps.** The Forge adapter now runs its own
   resumable runner over the same `__migrations` table: it lists applied names
   through the DML endpoint and serializes workers through a short ledger lease.
   A page request reads readiness before doing lab work, with its probe cached
   only for the current invocation.
   When storage is pending, the admin page schedules `prepareStorage` in a
   separate invocation and can retry a failed step. The 5-minute reconcile
   also advances preparation. Each step starts at most 8 DDL statements,
   including the migration table, and starts none after 10 s. A serial cold
   install needs 20 DDL total, below Forge's 25 DDL-per-minute limit.
4. **Agent sync across the bridge.** Every reply that reports agent sync now
   says `agentSync: "pending"`, `"ready"` or `"unverified"`. The status read
   has a one-second deadline. Lab, Look-back and admin show pending or
   unverified state while honoring the saved native result.
5. **Core and optional readiness.** `checks` keeps the five core checks and
   `ok` covers only them. A separate `optional` list reports remote agent sync
   from SQL and checks the configured release validator with a read-only
   workflow request. Graph and MCP report that access is unverified. Optional
   probes have one-second deadlines and leave the core result independent.

Storage uses the existing schedule and separate admin invocations. A migration
error is shown with Retry, and a fresh Forge installation remains a live gate.
