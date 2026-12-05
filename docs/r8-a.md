# R8 lane A: independent Forge notebook and fast saves

Scope: agreed plan section 3, R8 A, with section 7 items 3 and 4. Lane A
owns Forge backend/tests and `forge/static/{admin.*,index.html}`. The release
status and copy changes belong to R9 and are not part of this step. No remote,
shared-engine, Custom UI, dependency, scope or manifest changes are planned.

## Verified design

- `forge/src/notebook.ts` selects the lowest numeric Jira issue id among mapped
  Calibration records. `forge/src/jira.ts` invalidates and publishes only that
  anchor. Chunks remain hash-bound; incomplete/invalidated indexes stay unreadable.
- The remote registration contract is
  `{projectId, revision: string | null, anchorIssueId: string | null}`. The
  remote lane will persist the anchor and continue refusing unready indexes and
  unregistered revisions. This lane sends both nullable fields explicitly.
- `forge/src/database.ts` adds a migration and bumps the schema marker for a
  durable registration outbox keyed by site and project. A generation identifies
  the desired revision/anchor; acknowledgement clears only that generation's
  pending flag. Retain the latest acknowledged desired state so reconciliation
  can repair an older timed-out request's late remote side effect.
  Reset preserves pending revocations and changing project retains both projects'
  pending entries.
- `forge/src/service.ts` records intent before attempting registration, bounds
  each attempt with `Promise.race` at 3 seconds, handles remote errors/timeouts as
  pending and clears timers. No detached continuation writes SQL after timeout.
  Reconciliation reasserts all desired states; the next authorized Lab load
  retries pending intents. Independent projects retry concurrently under the
  existing sample lease. All workers settle before a SQL failure propagates and
  releases that lease. Genuine Jira/SQL failures continue to fail closed.
- `forge/src/index.ts` sends the new contract and returns `agentSync: "pending"`
  when the remote has not acknowledged the desired state. Existing administrator,
  user/item permission and trusted-site checks remain in force.
- `persistEdit` reuses loaded state and limits full snapshot passes to four,
  with a pre-write comparison, a fresh snapshot after writes and before
  staging, a comparison after registration before readiness, and a final
  comparison after the ready index. A detected late
  conflict invalidates the anchor. External raw property writes remain
  non-atomic: the final comparison-to-PUT race is detected after the ready
  write. A sample save writes at most notebook chunks plus three
  sequential Jira PUTs: invalidation, edited record and ready index.
- `Jira.findComment` retains exact-text matching for containment recovery. A
  separate app-authored `look-back <hash>` marker lookup lets Forge reuse a remote
  summary; lane D implements the reciprocal check. Human quotations do not count.

## Verification and handoff

Write failing regressions first for refused, 503 and hanging remote registration;
durable retries including reset/project changes; anchor ordering in both record
modes; snapshot/PUT limits; concurrent edits; and marker de-duplication. Preserve
every existing test, updating assertions only where the agreed contract replaces
the previous remote-dependent or every-calibration publication behavior.

Before each commit run checkpoint 7 local gates in parallel shards: both complete
test suites, local simulation, TypeScript, actual NodeBundler/Vite/admin build,
generated-source hashes, three-policy SQL-backed parity, offline manifest/schema
and client linters, `node scripts/check-notice.mjs`, formatting and diff checks.
Record results and changed expectations in `docs/r-report.md`.

Cloud forge lint deferred. No deployment, login, cloud lint, live testing,
tenant/VPS/Marketplace access or push. Runtime timing/healing and the lane D
anchor reader remain unverified here and require the separate owner gate.

## R8-A review-fix design

Both findings in `../codex-runs/r/R8-A-review.md` are confirmed. The following
changes supersede the publication ordering described above:

- Restore a verification callback in `Jira.publishNotebook`, invoked after chunk
  staging and remote registration but before the ready-index PUT. `persistEdit`
  compares the authoritative revision there and retains its comparison after
  the ready PUT. A conflict follows the existing revocation/invalidation path.
  Regressions record every ready-index write during chunk/registration conflicts,
  including a refused registration, and assert that none occurred before recovery.
- Those two checks plus the existing pre-write and post-write reads require four
  complete snapshot passes inside `persistEdit`, five including the editor load.
  The agreed three-pass cap cannot retain all four barriers with the adapter's
  unconditional Jira PUTs. The orchestrator approved four persistence snapshots:
  correctness takes precedence over the three-pass cap. The chunks-plus-three
  PUT limit remains in force. A deterministic save-budget regression uses the
  16-item sample, 25 ms per awaited notebook operation, 200 ms per Jira request
  and both 30-second remote hangs, bounded at 3 seconds each. It requires all
  five save snapshots, four within persistence, and completion under the agreed
  plan's 10-second G1 target. This models latency; actual G1 timing remains an
  owner check.
- The registration-order test captures callback arguments, a cloned anchor index,
  saved policy and staged chunk keys, then asserts them after `configure` returns.
  No assertion remains in the best-effort registration callback. A temporary
  mutation of ignored compiled output must demonstrate that registration after
  readiness or before chunk staging makes this test fail. Restore the compiled
  file in `finally`; keep every original test.

Only `forge/src/{jira,service}.ts`, `forge/test/service.test.ts`, this design note
and `docs/r-report.md` are in scope. Run checkpoint 7's complete local gates in
parallel shards before the final commit. Cloud forge lint deferred.
