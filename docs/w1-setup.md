# W1 setup lane: install and sample creation never stall or half-fail

1. **One remote registration per sample.** Create used to queue and attempt a
   revocation on every step (about 19 attempts at 3 s each for v3). Now a step
   revokes only when the stored intent for the project still trusts a revision:
   it first invalidates the anchor index in Jira, then queues the null intent
   and makes one attempt. Later steps see the stored null intent and skip both.
   The finished sample publishes and registers once. Stale-evidence refusal is
   unchanged: the remote never trusts a revision until the complete sample is
   published, and a stale index is invalidated before the intent is withdrawn.
2. **Persisted sample choice.** Migration 019 adds `asfound_settings.sample_id`.
   Create writes the chosen sample before its first record and refuses another
   sample while records exist; Reset clears it. Bootstrap reports the stored
   choice, so a reload with only shared v2/v3 records (the first four
   instruments) resumes the chosen sample instead of the default. Records are
   found by identity and Jira identity label, so a resumed step never
   duplicates a work item.
3. **Cold database in bounded steps.** The Forge adapter now runs its own
   resumable runner over the same `__migrations` table: it lists applied names
   through the DML endpoint (no DDL when nothing is pending), creates the table
   only when missing, and runs at most 8 DDL statements and starts none after
   10 s in one invocation. When migrations remain, `ensureSchema` throws
   `StoragePendingError` ("n of 18 ready"), the resolvers return
   `pending: "storage"`, and the admin page continues automatically after 3 s
   (Retry stays available). A fresh install needs 19 DDL across about three
   invocations, under Forge's 25 DDL per minute and well inside 25 s each.
   The 5-minute reconcile also advances it in the background.
4. **Agent sync across the bridge.** Every reply that reports agent sync now
   says `agentSync: "pending"` or `"ready"`. `bridge.ts` forwards it to
   listeners; Lab and the Look-back panel show a pending notice, and the admin
   page shows the state under its status line.
5. **Core and optional readiness.** `checks` keeps the five core checks and
   `ok` covers only them. A separate `optional` list reports remote agent sync
   (from SQL, no probe), the release validator (read-only workflow check),
   Teamwork Graph and MCP (not observable from the backend, so "not checked
   here" with the fallback). An optional failure never turns the core red.

Not done here: an install lifecycle trigger or async-events queue would need
`manifest.yml` and `@forge/events`; Forge's DDL rate-limit error code is not
documented in the SDK, so any migration error is shown with Retry.
