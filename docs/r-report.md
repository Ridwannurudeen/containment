# R0: checkpoint 6 review fixes

Scope: section 7 item 1 of the agreed plan and both findings in
`../codex-runs/cp6-review.md`. Design notes `r0-a.md` and `r0-d.md` were committed
before code in `e814298`. Implementation commit subject: `Checkpoint 6: review fixes`.

## Changes

- P1: the remote historical-exposure scan includes a calibration whose Jira
  status is Failed while its property says pass. Restoring the parent alone
  leaves an unrecalibrated child's refusal intact; restoring the child clears it.
  Existing report arithmetic and traceability windows are preserved.
- P2: Forge SQL retains the unfinished notice's original deterministic text,
  label, calibration, hash and revision. Retry recovers and validates that draft
  before replacing its intent with current evidence. Search-index delays never
  cause another create; interrupted links remain idempotent. Every unfinished
  retry checks original text, identity and current permissions. Completed drafts
  preserve subsequent human edits.
- Recovery also works when edited measurement dates remove a still-mapped lot
  from the current report. Current evidence/hash, lot identity and permissions
  remain required. Hold still rejects that unaffected lot, and a new notice
  requires affected rows in the current report.

## Failing-first evidence

The new tests ran against committed production sources through a TypeScript
compiler-host overlay. Only ignored emitted JavaScript changed temporarily; it
was restored byte-for-byte in `finally`, preserving the partial tracked fixes.

- Remote: **22 passed / 1 failed**. The unrecalibrated child incorrectly returned
  `No refusal condition found in the current records for BAL-01.` The restoration
  control passed. Restoring the working-tree implementation gives **23/23**.
- Forge containment: **13 passed / 4 failed**. Lost-create recovery rejected with
  `Recover the notice create with an unknown outcome before changing the evidence.`
  Lost-link recovery created a replacement; altered unfinished text was not
  consistently rejected after edits. The partial fix gives **17/17**.
- Two additional date-removal regressions first failed against the partial fix
  with `Choose a mapped lot from the current engine evidence.` The completed fix
  gives **19/19**, including stale-hash, denied-link, unaffected-hold and fresh-draft
  refusal assertions. No existing test or assertion was removed or weakened.

## Final local gates

Node **24.22.3**, installed TypeScript **5.9.3**. Both projects compiled before
four concurrent Node test shards, using `--test-shard=1/2` and `2/2` with every
existing test-file glob, including Custom UI and SQL-backed engine parity.

| Gate                                         | Result                                                                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Remote shards                                | 208 + 118 = **326 passed**                                                                     |
| Forge/UI shards                              | 176 + 130 = **306 passed**                                                                     |
| Failed / cancelled / skipped / todo tests    | **0 / 0 / 0 / 0**                                                                              |
| Remote `npm run simulate`, forced local mode | **13 checks passed**                                                                           |
| Both TypeScript checks                       | Passed                                                                                         |
| Forge `npm run build`                        | Actual NodeBundler **7.3.0**, Vite production and admin builds passed                          |
| Shared-source/generated-backend hashes       | Passed                                                                                         |
| SQL-backed Forge/remote parity               | Step, linear and bounded passed in the full suite                                              |
| `npm run check:manifest`                     | YAML/schema, **16** client-side linters, **35** permission operations, **0** outbound requests |
| `node scripts/check-notice.mjs`              | **67** remote + **142** Forge + **3** browser helpers; **124** retained texts                  |
| Prettier **3.8.3** and `git diff --check`    | Passed                                                                                         |
| Independent lane reviews                     | Passed; notice review also checked two separate recovery probes                                |

Build, simulation, notice and formatting gates also ran concurrently. Simulation
used fictional local APIs with `SIM_TARGET` removed and an isolated ignored log;
that log was deleted afterward. Pre-existing untracked verification folders were
left untouched. Protected tracked documents have no diff. No dependency, scope,
manifest, engine, UI or workflow changes were made.

## Unverified and follow-up

**forge lint deferred** by the owner's instruction. No cloud lint, login,
deployment, push, live test, tenant/VPS request or Marketplace action occurred.
Cloud/runtime behavior remains owner-only verification.

The exceptional unaffected-lot recovery is available through the existing
resolver/service; the UI still lists only current report lots
(`forge/ui/src/Panel.tsx`). Missing/unreadable source evidence, or a source no
longer producing a failed-calibration report, remains fail-closed. No UI or
source-repair behavior is added by R0.

Two pre-existing boundaries remain outside these fixes: the engine intentionally
keeps a property-pass row's reset boundary even when its workflow says Failed
(`forge/test/core.test.ts`); returning to an older completed notice after another
evidence revision may require repairing its subsequently edited text because
only the latest notice completion state is retained. Neither behavior was
changed. The owner should include original notice text retained in Forge SQL
when finalising the privacy draft; the remote persistence whitelist is unchanged.

R0 ends here. R8 and later work has not started.

# R8 lane A: independent Forge notebook and fast saves

Design note `r8-a.md` was committed before code in **824dcfe**. Implementation:
the commit containing this section, subject **`R8 lane A: independent notebook sync and fast saves; forge lint deferred`**.
Scope is R8 A with section 7 items 3 and 4. The static-file ownership correction
is retained; changing the release default to Done belongs to R9.

## Changes and review

- Forge SQL schema **3** adds a site/project registration outbox with nullable
  revision and anchor, a generation and pending flag. Reset retains revocations;
  changing projects preserves the previous project's revocation. Acknowledgement
  clears only the matching generation's pending flag.
- Each remote registration attempt uses a **3,000 ms** `Promise.race`; rejection,
  refusal and timeout leave pending intent and preserve successful Forge work.
  The remote receives `{projectId, revision, anchorIssueId}`, including explicit
  nulls. Resolvers expose `agentSync: "pending"` after existing authorization.
  Jira/SQL errors remain real failures. Self-test remains independent of the sync
  status read so storage diagnostics remain available.
- The next authorized Lab load retries pending registrations. Reconciliation
  reasserts the latest desired state, including acknowledged state: review proved
  an older timed-out revocation could otherwise apply after a newer successful
  registration and leave the remote permanently unregistered. Desired metadata
  therefore remains after acknowledgement. Independent projects retry together;
  all workers settle before propagating SQL errors and releasing the sample lease.
- Notebook invalidation, chunks and ready index use only the lowest numeric
  Calibration Jira issue id. Unmirrored calibrations cannot become anchors.
  Hash-bound exports, chunk limits, partial setup/reset refusal and exact-text
  containment recovery remain intact.
- A sample record save uses **chunks + 3 Jira PUTs**: invalidate, edited property,
  ready index. Before the review fixes below, `persistEdit` used **3** full snapshot passes, plus the editor's
  initial pass: compare before writing, reload/validate after writes before
  publication, compare after publication. All five external-edit race cases
  still reject and revoke the anchor.
- Forge reuses an app-authored exact `look-back <hash>` line even when the remote
  summary's other text differs. Paragraphs, multiline code blocks, split text,
  hard breaks and comment pagination are covered; human quotes, prefixes,
  suffixes and other hashes do not suppress a summary. Lane D supplies the
  reciprocal check.

Files: `forge/src/{database,index,jira,notebook,service}.ts`,
`forge/test/{admin,database,lab-resolver,service}.test.ts`, the design note and
this report. No dependencies, scopes, manifest, engine, UI or workflow changes.

## Failing-first evidence and final local gates

Initial runtime regressions passed **0/3** against the original implementation:
remote 503 aborted configuration, a different remote summary was duplicated and
the sample published **7** ready Calibration indexes instead of one. Both pending
resolver regressions failed with `undefined` instead of `pending`. Outbox API and
retained-acknowledgement regressions failed before implementation. Review added
and reproduced two further failures before correction: a late revocation
surviving reconciliation, and a SQL failure releasing the lease while a sibling
retry was still writing. All are green.

**33 new tests**: 22 service, 9 database and 2 resolver tests. Existing tests were
retained. Assertions requiring every Calibration to publish now require one
anchor; assertions requiring remote failures to abort now require saved evidence
and pending sync. Genuine Jira/SQL rejection, chunk/hash/payload checks, stale
editor refusal and all race assertions remain. Schema tests advance their
migration count and marker to version 3.

Node **24.22.3**, TypeScript **5.9.3**. Both projects compiled before four parallel
Node shards over the complete unchanged test-file globs (`--test-shard=1/2` and
`2/2`), including Custom UI and three-policy SQL-backed Forge/remote parity.

| Gate                                   | Result                                                                |
| -------------------------------------- | --------------------------------------------------------------------- |
| Remote suites                          | **208 + 118 = 326 passed**, unchanged                                 |
| Forge/UI suites                        | **199 + 140 = 339 passed**, previously 306                            |
| Failed / cancelled / skipped / todo    | **0 / 0 / 0 / 0**                                                     |
| Local simulation                       | **12 PASS checks**, then `all checks passed`                          |
| Both TypeScript checks                 | Passed                                                                |
| Forge build                            | NodeBundler **7.3.0**, Vite and admin builds passed                   |
| Generated backend/shared source hashes | Passed                                                                |
| Offline manifest/schema/client linters | **16** linters, **36** permission operations, **0** outbound requests |
| NOTICE                                 | **67 + 142 + 3** entries; **124** retained texts                      |
| Prettier **3.8.3** and diff checks     | Passed                                                                |
| Independent final review               | Passed; **152/152** backend/resolver tests independently rerun        |

Simulation ran with `SIM_TARGET` removed and an isolated ignored log that was
deleted. The earlier 13-count included the completion line; the simulation script
is unchanged. Build, tests, simulation, notice and format checks ran in parallel where
independent. Offline manifest validation follows the completed build because it
checks generated source hashes. Existing untracked verification folders remain
untouched. Protected documents have no changes.

## Unverified and next step

**forge lint deferred**. No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred.

Raw Jira property writers remain non-atomic. The review fixes below catch changes
during chunk staging or registration before readiness; a change after that
comparison, during the ready PUT, is detected afterward and invalidates the anchor.
`agentSync` reports pending acknowledgement, not continuous remote health; a late
remote side effect is repaired by the next reconciliation. Actual save latency,
registration healing within five minutes and installation behavior require the
owner's G1 gate.

R8 lane D remains next: persist/use the selected anchor, preserve refusal of
unready indexes and unregistered revisions, and add reciprocal summary marker
recovery. The existing remote authenticity tests pass; the new anchor reader is
not implemented by lane A. No R9/R11 module probe or later step was built.
Reviewer focus: timeout/late-side-effect repair, SQL generation and lease
ordering, single-anchor readiness, authorization and exact marker matching.

# R8-A: independent review fixes

Both P2 findings in `../codex-runs/r/R8-A-review.md` are valid; none is rejected.
Review-fix design committed before test/code edits as **7356b59** in `r8-a.md`.

## Verified before the fixes

- The complete baseline gates pass: remote **208 + 118 = 326**, Forge/UI
  **199 + 140 = 339**, with no failed, cancelled, skipped or todo tests. Both
  TypeScript compiles, local simulation, actual NodeBundler/Vite/admin build,
  generated hashes, three-policy SQL-backed parity, offline manifest/schema
  and client linters, NOTICE and diff/format checks pass. Manifest validation
  checks **36** transport operations with **0** outbound requests.
- Finding 1: the existing five-phase save-race tests asserted only rejection and
  eventual invalidation. Recording ready-index writes makes the chunk-staging
  and registration cases fail with **1 !== 0** before production changes.
  Two new measurement-import cases inject an unrelated instrument edit while
  registration refuses or times out; both fail with **1 !== 0** too.
- Finding 2: moving registration after the ready PUT in ignored compiled output
  still passes the original registration-order test (**1/1**). The corrected
  test captures callback observations and asserts after `configure` returns.
  The same mutation then fails on captured `ready:true`; moving registration
  before chunk staging fails on missing staged keys. Restoring compiled output
  gives **1/1**. Each mutation restores the original file byte-for-byte in
  `finally`; no tracked production source has been mutated for these probes.

## Snapshot-budget clarification

The original three-pass design leaves out the required post-staging,
prepublication barrier. Retaining the pre-write comparison, authoritative
post-write export, pre-ready comparison and post-ready comparison requires
four persistence snapshots (five with the editor load). The Jira adapter uses
unconditional PUTs and exposes no verified atomic comparison primitive to
combine these barriers. The orchestrator approved **four persistence snapshots**
(**five with the initial save load**), prioritising correctness over the
three-pass cap. The chunks-plus-three PUT limit and every original race test
are retained. The existing cap assertions now allow four/five; the new timing
test requires exactly four/five and all **80** sample issue GETs.

## Production fix and budget evidence

- `LabService.publishNotebook` awaits the existing bounded registration, then
  compares a fresh authoritative revision with the staged snapshot. Jira's
  existing callback already runs after every chunk and before the ready PUT,
  so `jira.ts` needs no change. The comparison remains outside the best-effort
  remote error handler, and rejection/timeout cannot suppress a local conflict.
  The existing post-ready comparison and revocation/invalidation path remain.
- The entire service suite reproduced **90 passed / 4 failed** before source
  changes, with no skips. Adding the budget test produced five failures: the
  four stale-ready assertions plus **4 !== 5** for snapshot count. After the
  fix, **95/95** service tests pass with zero failures or skips.
- The timing regression runs the **16-item sample**, with **25 ms per awaited
  in-memory Notebook operation**, **200 ms per Jira request**, and both remote
  registrations hanging for **30 seconds**, each bounded at **3 seconds**. It
  completes in **9,175 ms** and requires completion after at least **6 seconds**
  and before the agreed plan's **10-second** target, exactly four persistence snapshots, five total
  save snapshots, **80 GETs**, and exactly **chunks + 3 PUTs**. It checks the
  saved/exported value, desired pending revision/anchor, lease release, and that
  late acknowledgements cannot clear the pending intent.
- This is deterministic service-level latency evidence, not live G1 timing.
  Resolver authorization requests, SQL internal query multiplicity/cold setup,
  CPU time and variable network latency are outside this model. The owner must
  still measure a real fresh-site save at G1.
- Registration-order mutations were rerun this session in ignored emitted
  JavaScript: moving registration after readiness or before chunk staging both
  fail the captured-observation assertion. The original bytes were restored in
  `finally`, and the restored ordering control passes.

Files changed: `forge/src/service.ts`, `forge/test/service.test.ts`,
`docs/r8-a.md` and this report. No dependency, scope, manifest, UI, engine or
workflow changes. No existing test was skipped, deleted or weakened; only the
approved snapshot cap changed, with exact-count coverage added.

## Final checkpoint 7 local gates

Node **24.22.3**, installed TypeScript **5.9.3**. Both projects compiled before
four parallel Node test shards, using the unchanged complete test globs and
`--test-shard=1/2` / `2/2`, including every Custom UI test and SQL-backed parity.
Build, simulation and NOTICE ran concurrently with those shards.

| Gate                                      | Result                                                               |
| ----------------------------------------- | -------------------------------------------------------------------- |
| Remote shards                             | **208 + 118 = 326 passed**, unchanged                                |
| Forge/UI shards                           | **202 + 140 = 342 passed**, baseline 339                             |
| Failed / cancelled / skipped / todo       | **0 / 0 / 0 / 0**                                                    |
| Local simulation                          | **12 PASS checks**, then `all checks passed`                         |
| Both TypeScript checks                    | Passed                                                               |
| Actual Forge build                        | NodeBundler **7.3.0**, Vite **8.4.1** and admin builds passed        |
| Shared/generated backend source hashes    | Passed                                                               |
| SQL-backed Forge/remote parity            | Step, linear and bounded passed                                      |
| Offline manifest/schema/client linters    | **16** linters, **36** transport operations, **0** outbound requests |
| NOTICE                                    | **67 + 142 + 3** entries; **124** retained texts                     |
| Prettier **3.8.3** and `git diff --check` | Passed                                                               |
| Independent final review                  | Passed; **11/11** focused emitted tests independently rerun          |

Three tests were added to the original 339: refused/timeout import conflicts and
the four-snapshot budget regression. Existing registration-order and five-phase
race tests were strengthened. Offline manifest validation followed the completed
build, checking current generated hashes. Simulation used fictional local APIs
with `SIM_TARGET` removed and an isolated ignored log. Verification logs are
removed before commit; pre-existing untracked folders remain untouched. The
final commit subject is **`R8-A: review fixes; forge lint deferred`**.

Cloud **forge lint deferred**. No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred. Baseline simulation used
fictional local APIs with `SIM_TARGET` removed and an isolated ignored log;
the log was deleted. Protected documents and pre-existing untracked folders
remain untouched.

## R8 lane D: remote anchor contract and comment de-duplication

Design: [r8-d.md](r8-d.md), committed before code. Matches lane A's contract
`{projectId, revision: string | null, anchorIssueId: string | null}`.

- `POST /notebook-trust` requires `anchorIssueId` (null or a numeric id of at most
  20 digits); other values get 400. The anchor is stored with the revision pin in
  the existing `lookback_hashes` table under a hashed key, so the privacy table
  whitelist test is unchanged. It survives restart.
- With a durable task store, `readNotebook` reads the index and chunks only from
  the pinned anchor, refuses a missing anchor, an unreadable or other-space
  anchor, and an anchor that is not the lowest-id Calibration with an issue id.
  An unready index and an unregistered revision are still refused.
- Evidence comments carry a `look-back <hash>` line. Before posting, the agent
  skips if an app comment already has that line (Forge's summary) or its own
  marker. Lane A's `findLookBackComment` finds the agent's comment the same way.
  One consequence: a repeat with a different Space Instructions context and the
  same hash adds no second comment. The measurement-refusal comment is unchanged.
- Tests: remote 326 to 332 (anchor store round trip, endpoint validation,
  anchor-only reads and wrong/missing anchor refusal, de-duplication both ways).
  `pinNotebook` takes the fixture (revision and anchor); the fixture exposes
  `anchorIssueId` and comment ids. No test skipped, deleted or weakened.
- Gates (two shards each, parallel): remote 332 pass; Forge/UI 140 + 202 = 342
  pass; simulation all checks passed; both TypeScript checks, Forge build,
  manifest/linters (16, 36 transport calls, 0 outbound) and NOTICE pass.
- Cloud forge lint deferred. No deploy, login, live test, VPS or Marketplace
  access. Runtime behaviour against a real site is an owner check at G1.

## R8-D: review fixes

Review finding 1 (P2, concurrent runs can post duplicate evidence) is real and
fixed. Jira has no atomic claim for comments across Forge and the VPS agent, so
both writers now reconcile after posting or finding: the lowest comment id with
the exact `look-back <hash>` line survives and later app duplicates are deleted.
This also repairs duplicates left by an interrupted post. Design in
[r8-d.md](r8-d.md). New tests: remote 3 (race either way, repair), Forge 2
(remote id earlier or later than Forge's). A comment from the same hash with
different Space Instructions context is removed if it is not the earliest.
Cloud forge lint deferred. No deploy, login, live test, VPS or Marketplace access.

Gates for the fix (parallel shards): remote 208 + 127 = 335 pass; Forge/UI 204 + 140 = 344 pass; simulation, both TypeScript checks, Forge build, manifest/linters (37 transport calls, 0 outbound), NOTICE and Prettier pass. The new comment delete call is recorded in forge/scripts/jira-openapi.json from the official Jira metadata (needs write:jira-work, already declared); no manifest scope change.

### R8-D second review fix

Both review-2 findings were real. Cleanup now runs on every Forge run and
scheduled reconcile regardless of a saved comment id, and the survivor is
completed with any confirmer and links before duplicates are deleted. Shared
renderer and rule: `forge/src/evidence-comment.ts`. Design in [r8-d.md](r8-d.md).
Changed assertion: the first overlap test no longer expects Forge's plain text
to remain; it expects the lowest id to hold the full evidence. Gates (parallel):
remote 336 pass, Forge/UI 345 pass, both type checks, Forge build, manifest and
client linters (0 outbound), NOTICE pass. Cloud forge lint deferred. No deploy,
login, live test, VPS or Marketplace access.
