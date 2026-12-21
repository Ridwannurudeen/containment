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

## R8-D third review fix: single writer and durable claims

Both review files are accepted in full. The prior post-then-dedupe design is
superseded. The third-round design was written in [r8-d.md](r8-d.md) before the
new regression tests and implementation.

### Changes

- Forge is the sole structured look-back comment creator. The remote sends its
  complete evidence, context, citations and confirmer in a content-addressed
  Jira issue property. It reports evidence as queued for Forge. Concurrent
  distinct confirmations have distinct properties; retries reuse one property.
- A FIT-authenticated `/evidence-receipts` inventory binds each handoff digest
  to its verified app, installation, environment, cloud and numeric issue id.
  The VPS stores only digests in the existing privacy-whitelisted hash table.
  Forge validates the entire payload against its authenticated digest before
  accepting any confirmer. User-edited properties alone cannot forge a receipt.
- Forge SQL schema **4** adds non-expiring posting claims, keyed by site, issue
  and hash. An atomic claim grants one invocation permission to issue one POST;
  lease expiry, restart, a policy change and an empty comment search cannot
  grant that permission again. Accepted POSTs whose responses are lost recover
  from the app comment's anchored hash. Claims survive reset.
- Recovery scans all evidence hashes on the issue, including old policies.
  Legacy donors are archived in Jira and registered by digest in SQL before
  any donor is deleted. SQL stores no evidence text or confirmer ids. Retained
  sources repair interrupted merges and survive unavailable remote inventory.
  Every hash and every mapped Calibration is attempted before a pending-current
  failure is reported, so one uncertain create cannot starve other recovery.
- Both Jira adapters match only an exact terminal hash in the primary top-level
  evidence block, with terminal-paragraph support for legacy comments. Quoted,
  nested, prefixed, suffixed and earlier context markers do not identify a report.
- The shared merge retains all distinct instructions, confirmer nodes and full
  URLs. `/procedure` and `/procedure-v2` remain separate citations. Supplemental
  evidence is nested and never changes the primary report's hash or policy.
- Removed the remote structured comment writer, its post-then-dedupe helper,
  structured writer lock/search, the old reconciliation planner, obsolete Forge
  search/post wrappers and the unused `asfound-agent` marker. Refusal and chat
  behavior, anchor trust, read-only instructions and cancellation remain covered.

No dependency, scope, manifest, engine, UI or workflow change. Protected
documents were not edited. Existing tests were retained; assertions for direct
remote comments now require a complete handoff and zero remote comment writes.
Legacy embedded-but-nonterminal marker tests now require a new correctly
identified report. A hidden/non-app comment after an uncertain POST now remains
pending rather than authorizing another POST. The SQL parity fixture now models
Jira's actual app author and unwrapped ADF body.

### Failing-first evidence

Before production fixes, all **four** new service regressions failed: a lost
accepted POST followed by policy change left **3 instead of 2** comments;
an expired lease allowed a second writer instead of a pending rejection;
a linear report quoting a step hash left **1 instead of 2** distinct reports;
and merging dropped the second confirmer. Four focused marker/merge regressions
also failed against the prior implementations, including loss of the exact
`/procedure` URL. The initial actual-remote no-comment regression failed before
the handoff implementation. SQL claim tests failed because no claim API existed.

Independent review found scheduled recovery starvation after a permanent pending
claim. A two-Calibration regression failed with **2 instead of 1** legacy comments
on the later Calibration; it passes after all Calibrations are attempted before
rethrowing. The same-issue loop likewise processes historical hashes before
reporting the current pending claim.

Additional coverage passes for actual remote/Forge overlap with Forge's POST
delayed, accepted POST response loss, invisible in-flight POST past lease expiry,
handoff response loss and restart, receipt tampering and app isolation, privacy
bytes on disk, both marker adapters, all confirmer/context unions, idempotent
merges, archive and SQL-source failures before deletion, and restoring a stale
overwritten merge from retained sources.

### Final local gates

Node **24.22.3**, TypeScript **5.9.3**, unchanged exact dependency pins.

| Gate                                   | Result                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| Remote `npm test`                      | **344 passed**, 20 suites                                                                  |
| Forge `npm test`, including UI         | **366 passed**, 12 suites                                                                  |
| Failed / cancelled / skipped / todo    | **0 / 0 / 0 / 0** in both suites                                                           |
| Both TypeScript checks                 | Passed through the full test commands                                                      |
| Forge production build                 | NodeBundler **7.3.0**, Vite **8.4.1**, admin and shared-source hashes passed               |
| Local simulation                       | All checks passed; `SIM_TARGET` removed, temporary log deleted                             |
| NOTICE                                 | **67 + 142 + 3** runtime/helper entries; **124** retained texts                            |
| Offline manifest/schema/client linters | **16** linters, **41** transport calls, current source-map hashes, **0** outbound requests |
| Independent review                     | Passed after the recovery-starvation fix                                                   |

Prettier **3.8.3** and `git diff --check` pass. No tests were skipped or deleted.

### Limits and owner follow-up

An uncertain POST is never automatically reissued. If a process stops after
claiming but before it sends, the claim remains pending: absence in Jira cannot
prove the original request will never arrive. If Jira accepted it, visibility
allows automatic recovery without another POST. The task/error text exposes
this pending state. Historical reports retain one comment per evidence hash.

Remote evidence reaches the comment on the next Forge run or scheduled pass;
an unavailable inventory leaves it pending while Forge's autonomous summary
continues. The paired Forge and remote versions must be used together; the
retired remote writer must be stopped before enabling the new writer during
the owner's later rollout. Actual runtime behavior remains an owner G1 check.

**forge lint deferred**. No deploy, login, cloud lint, live test, push, tenant/VPS
request or Marketplace action occurred. Pre-existing untracked verification
folders were left untouched. Commit subject:
`R8-D: review fixes (redesign); forge lint deferred`.

## R8-D: review fixes (fourth round)

All six findings in `../codex-runs/r/R8-D-review.md` were real; none rejected.
Design committed first (57ed6df) in [r8-d.md](r8-d.md). Tests were written with
the fixes in the same pass, not shown failing beforehand.

1. **Upgrade claims**: `run` backfills acknowledged claims from every stored run
   comment id (all hashes) before any create.
2. **Rejection recovery**: a Jira 4xx other than 408 releases only the owner's
   unacknowledged claim; network errors and 5xx keep it.
3. **Corrected calibration**: queued handoffs are drained and merged even when the
   calibration no longer fails.
4. **Pre-R8 comments**: `asfound-agent <hash> context <digest>` is recognised as a
   terminal marker, so those comments are merged and de-duplicated.
5. **ADF validity**: donor blockquotes are flattened and headings become
   paragraphs; `assertValidEvidenceBody` rejects nested/empty blockquotes before
   any write.
6. **Large handoffs**: above one property they are split into at most 16
   chunk properties plus a receipt-keyed manifest written last; reassembly is
   checked against the SHA-256 receipt. `parseHandoff` keeps its single
   property limit (existing test unchanged); the remote agent and Forge use
   `parseLargeHandoff` (256 KiB) and `handoffProperties`.

Gates: remote 344 and Forge 377 passed, 0 failed/skipped; Forge build, manifest
linters (42 transport calls, was 41: the chunk read), `check-notice` (67 + 142 +
3, 124 texts), Prettier and `git diff --check` passed. **forge lint deferred.**
No deploy, login, cloud lint, live test, VPS or Marketplace action.

## R8-D: final review fix (ADF block marks)

Accepted the sole finding in `../codex-runs/r/R8-D-review2-round4.md`.
Supplemental paragraphs and headings converted to paragraphs now lose their
block marks before entering a blockquote. Inline marks, links, mentions and
text remain intact; primary formatting and evidence identity are preserved.
The normalization also participates in duplicate detection, keeping retries
idempotent without mutating either input.

`assertValidEvidenceBody` now compiles the installed
`@atlaskit/adf-schema/json-schema/v1/full.json` with its draft-04 validator,
replacing the handwritten block allow-list. Both merge return paths validate,
including an unchanged primary. Other schema-invalid content fails before a
comment update. Remote source inspection found no separate merge implementation:
it imports the shared renderer/identity module, and its compiled imports were
checked with the same dependencies installed locally.

Three new tests ran **0 passed / 3 failed** before the production change: a
centred donor retained alignment, its merged output failed the installed schema,
and the local validator accepted schema-invalid documents. All now pass.
Coverage checks centred paragraphs and headings against the installed schema,
inline preservation, confirmer retention, immutability, hash identity and retry
idempotence. Invalid quoted alignment, missing document version, empty text and
top-level inline nodes are rejected, including unchanged merges. Legacy merge
fixtures now include the schema-required `version: 1`; the nested-quote rejection
fixture also includes it so that assertion specifically exercises nesting.
No tests or assertions were removed.

Direct dependencies pinned in both packages: **@atlaskit/adf-schema 56.7.3
(Apache-2.0)**, **ajv 8.20.0 (MIT)** and **ajv-draft-04 1.0.0 (MIT)**. The schema
and Ajv were already in Forge's installed dependency tree. Remote needs the same
runtime dependencies because its emitted shared module also loads validation.
Remote mirrors Forge's existing **prosemirror-view 1.42.3** override to resolve
the dependency's reported paste-handling advisory. `NOTICE` was regenerated:
**132 remote + 143 Forge + 3 helper entries; 125 retained texts**. Its large diff
includes deterministic notice-reference renumbering after the new remote entries.
Both npm installations report zero vulnerabilities. No scope or manifest change.

Gates: remote **344/344** (20 suites), Forge/UI **380/380** (12 suites), zero
failed/cancelled/skipped/todo; both TypeScript checks, actual Forge build
(NodeBundler **7.3.0**, Vite **8.4.1**, generated shared-source hashes), local
simulation, offline manifest/schema and **16** client linters (**42** transport
calls, **0** outbound requests), NOTICE, Prettier **3.8.3** and diff checks pass.
Independent read-only review approved and reran all **14** evidence-comment
tests, also verifying remote dependency resolution and bundled schema inclusion.
The simulation's appended synthetic log entries were removed, preserving prior
log bytes. Pre-existing untracked verification folders were left untouched.

**forge lint deferred.** No cloud lint, login, deploy, push, live Jira/VPS call
or Marketplace action. Protected documents were not edited. Actual Jira runtime
acceptance remains an owner G1 check. Commit subject:
`R8-D: review fixes (ADF block marks); forge lint deferred`.

## R8-D: review fixes (post-review)

Two findings, both real, fixed test first.

1. **Upgrade could post duplicate evidence.** Earlier versions saved the run
   before posting, so a run with no comment id can be an accepted POST whose
   response was lost. New migration `asfound_013_legacy_evidence_claims` turns
   those runs into pending claims once, at upgrade. It runs once per install, so
   later in-flight runs of the current version are not affected. Regression:
   `database.test.ts` upgrade test (claim refused for the legacy run, allowed
   for another issue). Migration-count assertions went from 12 to 13.
2. **Recovery targeted other apps' comments.** Comments are now filtered by
   author identity before merging, rewriting or deleting. `/myself` would need
   the new `read:jira-user` scope, which the scope rule says to avoid, so the
   app identity is taken from the author of a comment this app is known to own
   (acknowledged claim or saved run comment id). With no known own comment, one
   author is trusted and several distinct app authors are refused with nothing
   changed. Tests: foreign marker comment left untouched with no write calls;
   two identities without an anchor rejected untouched. The fake Jira now sets
   `accountId` on posted comments. No scope or manifest change.

Gates: Forge/UI 383/383, `node scripts/check-notice.mjs` passes. **forge lint
deferred.** No tests were removed or skipped.

## R8-D: final root-cause fixes (ownership and migrations)

Both findings in `R8-D-review2-round6.md` and their original causes in
`R8-D-review.md` are accepted. Design: [r8-d.md](r8-d.md), current first section.

- Forge and remote comment recovery now resolve the app's account from
  system-token `GET /rest/api/3/myself`. Ownership requires exact
  `author.accountId` equality. Forge caches by trusted installation; remote
  caches per session and resets on token rotation. A failed or malformed identity
  stops recovery before comment writes. Removed saved-id, marker, author-count
  and single-author ownership inference, including the unused returned author
  field. Evidence markers still identify a report after ownership verification.
- Cold Forge database instances always consult the named migration ledger.
  Schema 4 no longer bypasses pending migration 013. Tests build the actual
  schema 1–4 migration prefixes; schema 4 retains its original marker and a
  legacy NULL-comment run. Backfill refuses another POST claim and survives
  lost migration-checkpoint acknowledgement without duplicate rows. Completed
  migrations remain skipped by name, protecting current in-flight runs.
- The whole-path audit added regressions for foreign ids saved by an earlier
  version, warm-installation identity isolation and an edited own marker.
  It also found and fixed remote refusal duplication after unknown POST outcomes:
  durable hash-only claims survive restart, invisibility and worker races.
  Verified legacy recovery and successful POSTs atomically add an observation
  acknowledgement. Conditional release cannot erase that acknowledgement when
  another worker's delayed POST receives a definitive rejection. Structured
  remote look-backs remain handoff-only.

### Failing-first evidence

All nine initial Forge ownership regressions failed before production changes;
the separate warm-installation regression also failed before the scoped cache.
The schema-4 legacy NULL run incorrectly granted its POST claim (`true` instead
of `false`); marker-preserving migration consultation and interrupted-backfill
tests also failed before removing the early return. Remote's initial focused
run had 21 failures, including foreign-comment adoption and unresolved identity.
The visible-legacy-then-invisible refusal and the controlled rejection/recovery
race each failed before their corresponding durable-claim changes.

### Local verification

- Remote full serialized suite: **381 passed**, 20 suites. Forge/UI `npm test`:
  **399 passed**, 12 suites. Both successful full runs had zero failed,
  cancelled, skipped or todo. TypeScript **5.9.3** compilation passes on Node
  **24.22.3**. Subsequent literal remote `npm test` runs still intermittently
  failed the unchanged parser wall-clock assertions; this is a remaining
  verification limitation, not a green literal-command result. The last literal
  run passed **379/381**; its two parser checks took **332.1 ms** against 100 ms
  and **1363.3 ms** against 1000 ms. All ownership, migration and worker-race
  regressions passed in that run.
- Remote `npm test` now runs test files with `--test-concurrency=1`, before the
  file arguments. Loaded-host runs intermittently exceeded the unchanged parser
  timing limits (179.8 ms against 100 ms; 1041 ms against 1000 ms). The parser
  passed all 71 checks in isolation and its 100 ms check ran at 37 ms in the
  full isolated run. A later literal run exceeded both limits again, despite
  starting after a reported CPU-load drop from 90% to 15%. No time limit or
  assertion was weakened. Concurrency tests
  still launch independent workers and SQLite connections inside each test.
- Forge production build, generated shared-source hashes and three-policy SQL
  parity pass. Offline manifest/schema and **16** client linters pass:
  **43** transport calls, **0** outbound requests. Full cloud lint is deferred.
- Local simulation passes with `SIM_TARGET` unset and an isolated log. NOTICE
  verifies **132 remote + 143 Forge + 3 helper entries**, **125** retained texts.
  Source formatting and `git diff --check` pass. No dependency was added.
- Independent review approved the final ownership, migrations and atomic
  acknowledgement/release changes after reproducing the worker race.

**Scope change:** added `read:jira-user`, required by the official
[Get current user endpoint](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/#api-rest-api-3-myself-get)
to verify the app identity. The new scope requires administrator re-consent
during the owner's later rollout. Existing app id and connector/endpoint keys
are unchanged. The official permission snapshot includes the endpoint and
its retrieval digest without regenerating unrelated operations.

Historical boundary: remote-only writes from the retired pre-ledger writer
that left no Forge run or remote claim cannot be reconstructed from current
storage. The existing cutover requirement to stop that writer and verify its
legacy evidence remains; absence from a comment scan is not proof of absence.
Once a legacy own comment is observed, its durable protection is retained.

**forge lint deferred.** No cloud lint, login, deploy, push, live tenant/VPS call
or submission occurred. Protected documents and pre-existing untracked folders
were left untouched; this run's temporary verification files were removed.
Commit subject:
`R8-D: review fixes (ownership by app account, idempotent migrations); forge lint deferred`.

## R8-D review fixes (fifth round)

Finding 1 (P2, valid Jira formatting blocks duplicate recovery) was real.
`mergeEvidenceBodies` wrapped every donor block in one `blockquote`, but the
installed Atlassian schema allows only paragraphs, lists, code blocks, media
and extensions inside a quote. A donor holding a `rule` (or a panel, table)
produced a merged document that failed validation, so reconcile threw twice and
left both comments in place.

Fix (`forge/src/evidence-comment.ts`): donor blocks stay in order, consecutive
quote-permitted blocks share a `blockquote`, and other blocks sit top-level
between quotes. The primary block and its terminal marker are untouched, and
re-merging is still idempotent.

Failing tests first, both confirmed red without the fix and green with it:
`evidence-comment.test.ts` (rule and panel donor, schema-valid, hash kept,
idempotent) and `service.test.ts` (duplicate with a rule reconciles to exactly
one comment that keeps the rule and one `look-back` line).

Gates: Forge/UI 137 + 264 in two shards, remote 381, build, `check:manifest`
and `node scripts/check-notice.mjs` pass; 0 failed. **forge lint deferred.**

## R8-D: owner-approved stored-data reconstruction (round seven)

Accepted both `R8-D-review-round7.md` and `R8-D-review2-round7.md`. Updated
[r8-d.md](r8-d.md) before implementation. The owner approved replacing donor
formatting preservation with reconstruction from our own stored evidence.

- Deleted `mergeEvidenceBodies`, donor normalization/quoting/marker-stripping
  helpers, duplicate-body archival and the unused Forge archive writer.
  Recovery renders a fresh canonical body from the hash's saved SQL report and
  authenticated remote text inputs saved in SQL. Duplicate comments contribute
  only exact top-level `Confirmed by ` mention entries, including multiple
  confirmers in one entry. Quoted entries, bare mentions and prefix/suffix text
  contribute nothing. Rebuild and update precede duplicate deletion.
- Named migration `asfound_014_evidence_inputs` stores only renderer headline
  and evidence text, keyed by site, issue, hash and receipt. It stores no
  confirmer field or ADF. Inputs remain alongside durable posting claims and
  source receipts through reset for historical recovery. Earlier schema 1–4
  upgrades and interrupted migrations remain idempotent. Revision-zero archives
  created by earlier versions contribute only exact confirmer data; their text
  never enters the SQL inputs or canonical evidence. Missing own historical
  records stop duplicate recovery without deleting comments.
- The renderer preserves complete trusted context records and distinct
  `/procedure` and `/procedure-v2` citations. It emits its own paragraphs, code
  blocks and mention nodes; every return validates against installed
  `@atlaskit/adf-schema` **56.7.3** using **ajv-draft-04 1.0.0**. Evidence POST/PUT
  boundaries and the existing plain-text comment/notice renderer validate too.
  The remote structured path still computes its own evidence and hands it to
  the sole Forge writer; it never copies duplicate comment bodies. The remote
  persistence privacy whitelist is unchanged.
- Both identity adapters evict rejected lookup promises. The same adapter
  retries after failure, shares pending requests and retains successful
  installation/session-scoped results. Exact platform app-account ownership
  remains mandatory and unresolved identity still fails closed.

### Failing-first evidence and test changes

The same-hash service regression containing a valid horizontal rule, wide code
block and centred paragraph failed before implementation with
`Evidence merge would produce an invalid Jira document.` It now produces one
schema-valid canonical comment retaining Alice, Bob and Carol, with no donor
content and no quoted/substr confirmer injection. Three renderer regressions
first failed on lost additional confirmers, lost trusted citations and missing
schema validation. The invalid-ADF write-boundary regression first failed with
`Missing expected rejection.` Both Forge and remote 503-then-200 identity tests
first failed by reusing the cached 503, then passed after eviction.

Copying-only tests were replaced with stored-data, complete-citation and
confirmer-retention coverage, including interrupted input persistence, canonical
PUT and duplicate DELETE, stale legacy overwrite, missing historical records,
SQL isolation, reset retention and lost migration acknowledgement. Existing
marker, receipt-authentication, foreign-ownership, posting-claim and migration
assertions remain. Only superseded failed-cache expectations changed to require
a fresh lookup. The remote writer's typed notebook mock now implements the two
SQL-input methods and asserts persistence; its original assertions remain.

### Local verification

- Literal remote `npm test`: **382/382 passed**, 20 suites; literal Forge/UI
  `npm test`: **405/405 passed**, 12 suites. Both have zero failures,
  cancellations, skips or todo tests. Both TypeScript compiles pass. The first
  remote compile exposed its typed writer mock's missing SQL-input methods;
  the corrected mock passed focused and complete runs. Unrelated parser timing
  limits and assertions were unchanged; this full remote run passes them.
- Forge production build passes with NodeBundler **7.3.0**, Vite **8.4.1**,
  admin build and generated/shared-source hashes. Three-policy SQL-backed
  Forge/remote parity passes in the complete suite.
- Offline manifest/schema and **16** client linters pass: **42** transport
  calls, **0** outbound requests. Removing the archive writer removes one
  transport call. NOTICE verifies **132 remote + 143 Forge + 3 helper** entries
  and **125** retained texts.
- Local simulation passes all **12** checks with `SIM_TARGET` unset and an
  isolated ignored log, removed afterwards. Prettier **3.8.3** and
  `git diff --check` pass.
- Independent final diff review passes, including **184/184** independently
  rerun database, service, renderer and Forge Jira tests. The later remote
  notebook-mock adjustment preserves its original assertions and adds the
  stored-input check.

No dependency, scope, manifest, engine or UI change. Protected documents and
pre-existing untracked verification folders remain untouched. Cloud lint, login,
deploy, push, tenant/VPS calls and submission remain unrun. **forge lint deferred.**
Commit subject:
`R8-D: rebuild duplicate evidence from stored data; forge lint deferred`.

## R8-D: review fixes (concurrent upgrade backfill)

Finding (P2) was real: two cold workers could both see migration 013 pending, and
the slower one's backfill gave a newer, unposted run a `legacy` claim, which
refused its first comment. `Database.initializeSchema` now takes a shared lease
(`asfound_leases`, site `""`, name `schema-migration`, 120 s TTL, up to 60 s wait)
around the migration runner and schema marker. A waiting worker therefore reads
migration history only after the holder has finished, so 013 runs once, before
any run saved by the upgraded code. The lease is released in `finally`.
Regression: "overlapping cold upgrades never give a new run a legacy claim"
(the fake runner now snapshots history at call start like the real one; it failed
before the fix). The site-parameter query test exempts the global lock and
`CREATE TABLE` statements. `forge lint` deferred.

## R8-D round eight: lock-free legacy backfill, supported DDL only

Both round-eight reviews are accepted. The lease fix above is superseded.
Updated [r8-d.md](r8-d.md) before implementation.

- Removed the migration lease, bootstrap CREATE, timeout/retry loop and cleanup.
  Existing stale lease rows are ignored; initialization never accesses them.
- Retired active migration 013 without deleting existing history. Retained
  001–012 and 014, and appended `asfound_015_run_posting_state`, an idempotent
  nullable-column ALTER. The original schema markers remain advisory.
- Every new `saveRun` INSERT supplies `unposted` or `posted`; its upsert cannot
  overwrite an existing legacy state. After migrations, one DML UPDATE assigns
  legacy/posted states only where `posting_state IS NULL`. Concurrent, delayed
  and repeated updates cannot touch new runs. Legacy uncertain rows appear in
  claim inventory and atomically prevent a fresh posting claim. Existing
  durable owners and acknowledgements take precedence.
- Before reset removes report rows, an idempotent insert preserves only
  explicitly legacy uncertain guards in the durable claim table. This is a
  reset transfer, not an initialization backfill; it cannot match `unposted`
  rows. A failed or lost acknowledgement stops deletion, and retry is safe.
- Both SQLite adapters enforce the DML endpoint's four allowed verbs. TiDB's
  idempotent ADD COLUMN syntax is translated only inside their migration path.
  Historical-schema fixtures insert actual old rows without the new column;
  they no longer call upgraded `saveRun` against an incomplete schema.

### Endpoint verification and failing-first evidence

Installed and lockfile-pinned `@forge/sql` **4.0.11** was read directly:
`out/sql-statement.js` forwards the statement and bound parameters;
`out/sql.js` routes default `prepare().execute()` to `/api/v1/execute` and
`executeDDL()` to `/api/v1/execute/ddl`. `out/migration.js` runs each named
statement through `executeDDL`, reads history through that endpoint and records
checkpoints with a prepared INSERT. Application migration statements are now
only CREATE/ALTER; application ordinary execution uses only SELECT, INSERT,
UPDATE or DELETE, including the backfill and schema marker.
This matches the official [endpoint permissions](https://developer.atlassian.com/platform/forge/rest/v2/api-group-forge-sql/).
The ALTER's `IF NOT EXISTS` is supported by the official
[TiDB ADD COLUMN grammar](https://docs.pingcap.com/tidb/stable/sql-statement-add-column/),
which [Forge's schema guidance](https://developer.atlassian.com/platform/forge/storage-reference/sql-api-schema/)
references for its supported dialect. No live tenant execution is claimed.

Before production changes, DDL rejection failed with `Missing expected rejection`.
Replaying the old backfill after a new insert produced an unwanted `legacy`
claim. The SQL-backed service regressions for all three policies failed with
`The evidence POST has an unknown outcome or is pending visibility. Retry recovery later.`
After enabling the adapter restriction, initialization failed at the lease
bootstrap with `DML endpoint accepts only SELECT, INSERT, UPDATE and DELETE`.
All these regressions now pass; the service checks require one actual first
comment, its saved id, unchanged report/results parity and no duplicate on retry.

Additional passing coverage: schema 1–4 prefixes; already-completed 013/014;
stale migration lease; overlapping cold workers; interrupted 014/015 checkpoints;
lost UPDATE acknowledgement; legacy-state preservation on upsert; reset guard
persistence failures both before and after execution; and site isolation.
No test was deleted or skipped. The old checkpoint-specific backfill test now
interrupts the separate DML UPDATE acknowledgement instead.

### Local verification

- Literal remote `npm test`: **382/382 passed**, 20 suites.
- Literal Forge/UI `npm test`: **412/412 passed**, 12 suites.
  Both have zero failures, cancellations, skips or todo tests; both compile.
  The first Forge run exposed the second SQLite adapter's unsupported raw ALTER
  syntax; updating its dialect translation restored all diagnostic tests.
- Forge build passes: NodeBundler **7.3.0**, Vite **8.4.1**, admin bundle and
  generated/shared-source hashes. Three-policy SQL-backed engine parity passes.
- Offline manifest/schema and **16** client linters pass: **42** transport
  operations, **0** outbound requests. NOTICE: **132 remote + 143 Forge + 3
  helper** entries, **125** retained texts. Local simulation passes all **12**
  checks with `SIM_TARGET` unset; its isolated synthetic log was removed.
- Independent final review: **PASS**, including independently rerun database
  **47/47** and service/Jira/evidence-comment suites. Main database/setup run:
  **112/112** passed. Prettier **3.8.3** and `git diff --check` pass.

Stored-data reconstruction, no donor ADF, exact platform app-account ownership,
fail-closed identity and retryable identity lookups remain covered by the full
suites. No dependency, scope, manifest, engine or UI change. Protected documents
and pre-existing untracked folders remain untouched. No cloud lint, login,
deploy, push, tenant/VPS call or submission. **forge lint deferred.** Owner G1
and paired-version rollout checks remain. Commit subject:
`R8-D: lock-free legacy backfill, DDL only via migrations; forge lint deferred`.

### R8-D: review fixes (comment length)

Finding 1 was real. A merged evidence comment could exceed Jira's 32,767-character limit, so every retry returned HTTP 400. The test mock now rejects oversized POST and PUT bodies, which made the 154-measurement test fail first. When the merged body passes 30,000 characters, Forge now writes one bounded summary instead. It keeps the headline, the first lines of evidence, a note and the look-back marker. The full evidence stays in the authenticated stored inputs and handoff properties. The test also checks that a second run leaves one comment. forge lint (cloud) is deferred.

## R8-D round ten: evidence in Forge SQL, bounded summary comment

Owner-approved redesign (`../codex-runs/r/R8-D-fix10-note.txt`) for both
round-nine findings: oversized recovery dropped confirmer 101 and deleted its
source comment, and the shortened comment pointed nowhere. [r8-d.md](r8-d.md)
was updated first. It supersedes round seven's "no confirmer account id in
SQL": confirmer ids now live in Forge SQL (Atlassian-hosted), never on the
VPS. GOAL "Privacy" line 60 ("not stored by us") predates this owner
decision and is left for the orchestrator; `docs/privacy-policy-draft.md`
now lists the evidence tables and the confirmer ids.

- `forge/src/database.ts`: named migration `asfound_016_evidence_confirmers`
  (`CREATE TABLE IF NOT EXISTS`, run only by the installed `@forge/sql`
  4.0.11 `migrationRunner`, which sends it through `executeDDL`);
  `saveEvidenceConfirmers` (prepared `INSERT IGNORE`, ids validated, invalid
  ids fail closed), `listEvidenceConfirmers` and `listRuns` (prepared
  `SELECT`s with `site_id`). Confirmers survive sample reset, like inputs.
- `forge/src/evidence-comment.ts`: `renderEvidenceSummary` (headline and
  lines clipped to 300 serialized characters on a code-point boundary, at most 12 lines, pointer, terminal
  marker, at most 10 mentions and a count of the rest; asserted at most
  `SUMMARY_LIMIT` 16,000 characters) and `assertCommentWithinLimit` (32,767).
  The handoff renderer keeps one complete document; its unused
  `supplements`/`confirmedByIds` merging and `withoutTerminalMarker` are gone.
- `forge/src/service.ts`: every handoff and owned-comment confirmer is
  written to SQL before any PUT or DELETE; every new or rebuilt comment is the
  summary rendered from the saved run or stored input plus SQL confirmers (a
  lone owned comment is rebuilt only when a handoff or stored input exists
  for its hash, as before); the old
  `boundedEvidenceComment`/`COMMENT_BUDGET` path is removed. `panel()` returns
  `evidence: StoredEvidence[]` for the verified issue (computed evidence,
  verbatim remote inputs, every confirmer), for every stored hash.
- `forge/src/jira.ts`: evidence POST and PUT enforce Jira's limit.
- `forge/ui/src/{Panel,App}.tsx`, `styles.css`: the Look-back panel shows a
  "Stored evidence" section, also when the item no longer fails.
- `remote/src/jira.ts`: `postComment` (refusals and chat look-backs) keeps
  the complete comment up to `FULL_COMMENT_LIMIT` 30,000 characters and
  otherwise posts the same bounded summary with its terminal marker and a
  pointer to the task reply. Nothing new is stored on the VPS; the handoff
  still carries the complete evidence and confirmer to Forge.

### Tests

Failing first, as observed: the UI test failed before the Panel change
(no "Stored evidence" region), the remote test failed before the `postComment`
change (the mock rejected the oversized comment with HTTP 400), the
escaped-character summary test failed before the serialized-length clip, and
the resolver pass-through test failed on its first run. The renderer and SQL
tests were written before their code but first ran after it. For the service
behaviour, the new tests were run against the previous `service.ts`
(HEAD~1, emitted despite its type errors): the 154-row and 101-confirmer
tests failed with no "Look-back panel" pointer, the import-before-write test
failed on missing SQL confirmers, the failed-import test got "Missing expected
rejection", and the policy-switch test had no panel evidence. A mutation that
removes only the owned-comment confirmer import also fails the three recovery
tests.

New: 101 confirmers across two owned comments and a 154-row chunked handoff
survive recovery, are exact in SQL and in `panel()` data, survive a retry with
no comment write, and the comment is under `SUMMARY_LIMIT` with the hash and
the panel pointer; confirmers are in SQL before the PUT and DELETE; a failed
confirmer import leaves both comments untouched and retries; stored evidence
stays in the panel after a policy switch; migration 016 replays after a lost
checkpoint; confirmer storage is exact, uncapped, site-isolated, reset-proof
and validated; the summary stays bounded for a 40,000-character headline,
770 rows and 101 confirmers, and for quotes, backslashes, control characters
and an emoji at the cut; the limit check rejects 32,768+; the resolver passes
stored evidence through with and without a current failure; the panel lists
101 confirmers and citations without a current failure; an oversized remote
refusal posts a bounded summary that keeps its marker.

Adapted, not weakened: six service test definitions (nine cases) and
`remote/test/r8-writer.test.ts`
that asserted remote instructions or citations inside the comment now assert
them in the stored panel data, and that the comment points to the panel;
confirmer assertions on the comment remain. Full-schema migration counts rise
by one (14 to 15, 15 to 16); the completed-013 test checks the last two
migrations. Deleted only the two renderer tests for the removed merge inputs
(distinct `confirmedByIds`, `supplements` citations); their behaviour is now
covered by SQL confirmer and stored-input tests. The remote harness mock now
rejects comments over 32,767 characters.

### Verification

- Literal Forge/UI `npm test`: **412 → 422**, 0 failures, skips or todo.
- Literal remote `npm test`: **382 → 383**, 0 failures, skips or todo.
- Forge build (NodeBundler 7.3.0, Vite 8.4.1, shared-source hashes),
  `npm run check:manifest` (16 linters, 42 transport calls, 0 outbound),
  `node scripts/check-notice.mjs` (132 remote + 143 Forge + 3 helper, 125
  texts), remote `npm run simulate`, Prettier 3.8.3 and `git diff --check`
  pass. No dependency, scope or manifest change.

Unverified: the panel reply carries every stored input (each handoff up to
256 KiB) with no size bound; Forge's resolver response limit was not checked
offline.

Not done: legacy comment text other than exact confirmers is still not
archived (round seven's rule; every hash with a saved run or stored input is
rebuilt from SQL, and duplicates without one still fail closed). No cloud
lint, login, deploy, push, tenant or VPS call. **forge lint deferred.**

## LINT: forge lint with generated handlers

Design and source evidence: `docs/r-lint.md`. Root cause: the installed
`@forge/lint` 6.3.1 parses every `.js` under `forge/src` (minus `forge/.gitignore`
entries, of which there are none) with the typed parser bound to
`forge/tsconfig.json`, and that program excluded `src/generated`, the backend
output the manifest handlers point to. It parses no `.ts` file, because the
`include` entries are directories, so the generated JavaScript is all that
cloud lint inspects.

Fix: `forge/tsconfig.json` gets `allowJs` and stops excluding `src/generated`
(it now excludes only the front-end bundles `static/build` and
`static/lookback`); `forge/scripts/check-manifest.mjs` selects JavaScript the
way the CLI does and parses it with the default parser options instead of
`{ project: null }`, which had hidden the failure.

Evidence after `npm run build` with `src/generated` present: the installed
`lint()` called as `LintService` calls it aborted before the change
(`ESLint was configured to run on <tsconfigRootDir>/src\generated\shared\sample-lab.js ...`)
and now parses 15 generated files with 0 errors, warnings and approvals.
`check:manifest` fails with the old `tsconfig.json` (same ESLint error) and
passes with the new one.

Local gates: Forge `npm test` 422/422, remote `npm test` 383/383 (one earlier
baseline run failed the timing assertion "bounds matching time on repeated
failure wording" at 222 ms under load; it passed on rerun), Forge build from
a clean `src/generated`, `check:manifest`, `check-notice`, remote `simulate`,
Prettier and `git diff --check` pass. No dependency, scope or manifest change.

Owner follow-up: run cloud `forge lint` from `forge/` after `npm run build`;
only the server-side `SYSTEM_USER_CHANGE_RULE` approval is expected.

## R8-D follow-up: reset deletes evidence; bounded panel evidence

Two P3s from the independent R8-D review. Design: "Follow-up" in
`docs/r8-d.md`.

- **Reset.** `resetSample` now calls `Database.deleteEvidence(site, issueId)`
  after each sample work item's DELETE succeeds (or returns 404) and before
  its record row is deleted: prepared, site- and issue-scoped `DELETE`s on
  `asfound_evidence_inputs` and `asfound_evidence_confirmers`. Hash-only
  claims and source receipts stay as guards. `docs/r8-d.md` and
  `docs/privacy-policy-draft.md` no longer claim the Jira comments survive the
  reset.
- **Panel size.** The panel carries at most `PANEL_EVIDENCE_BYTES` (262,144)
  serialized UTF-8 bytes of evidence text. Computed evidence stays whole;
  remote inputs share the rest, smallest first; a shortened input carries
  `shortened: { receipt, characters }` and the panel shows "Shortened for the
  panel: showing N of M characters" with "Show complete evidence", which calls
  the new lab resolver operation `storedEvidence` (`{ hash, receipt }`, same
  trusted-issue, issue-read and `BROWSE_PROJECTS` checks as `panelSnapshot`).
  SQL keeps every input complete.

Failing-first evidence: the service reset test failed on its assertions
(evidence rows of deleted sample items were still listed) and the panel bound
test failed its total-size assertion before the change; both pass after it.
The resolver, `Database.deleteEvidence`, `Database.getEvidenceInput` and UI tests need the new API, so they
were written with it. New tests: reset deletes evidence of deleted items only
(other issue, other site kept); an interrupted evidence delete keeps the
record and the next reset finishes; `deleteEvidence` scoping, guards and
retry on real SQL statements; the exact single-input SQL read; the panel bound with control characters,
quotes, backslashes, emoji and a 300,000-character headline; `storedEvidence`
access and validation; shortened input UI, failed load, no loader, and the
App wiring. Adapted, not weakened: the remote `r8-writer` notebook fake gained
the two new notebook methods (`deleteEvidence` is an unexpected mutation
there).

Local gates: Forge `npm test` **422 → 431**, remote `npm test` **383 → 383**,
0 failures, skips or todo. Forge build, `check:manifest` (now linting all
generated JavaScript), the installed `lint()` as the CLI calls it (15 files,
0 problems), `check-notice`, remote `simulate`, Prettier and
`git diff --check` pass. No dependency, scope or manifest change.

Unverified: Forge's resolver response limit (not in the installed packages;
Atlassian documentation is off-limits for this run). Per-run metadata is not
budgeted, and the panel still reads every stored input from SQL to size it.
No cloud lint, login, deploy, push, tenant or VPS call. **forge lint
deferred.**

## LINT and R8-D follow-up: review fixes

Independent review of 12a8437 and 1fc0818 (verdict FIX). Earlier sections
and commit subjects that say cloud lint is deferred are history: the owner
ran cloud `forge lint` from `forge/` as the app owner on 6 Dec after
`npm run build` and got 0 errors, 0 warnings and 1 approval
(`SYSTEM_USER_CHANGE_RULE`).

1. **P2, handler exports.** `check-manifest.mjs` now fails on lint warnings
   as well as errors and approvals, and self-checks that the installed
   linters report each of the five manifest handlers when its export is
   renamed in a copy of the generated `index.js`. Failing first: with
   `releaseValidator` renamed in the built output, the old script printed the
   warning and exited 0; the new one exits 1. Its closing message now states
   the owner's cloud result.
2. **P3, whole evidence budget.** The 262,144-byte budget now covers every
   run's computed evidence as well as remote inputs. The current run's
   computed evidence is allocated first (whole when it fits); older runs'
   computed text shares the rest with the inputs, marked
   `computedShortened: { characters }` and fetched whole through
   `storedEvidence` without a receipt (`LabService.storedComputed`, from the
   stored run, same access checks). Failing first: 200 older runs made the
   total exceed the budget. `docs/r8-d.md` states exactly what is and is not
   bounded.
3. **P3, per-text loading.** `StoredEvidenceList` tracks in-flight loads per
   text (a ref set plus state), so a second expand neither re-enables another
   button early nor sends a duplicate request. A mutation back to one shared
   loading key fails the new test.
4. **P3, wording.** Counts are characters (code points), so an emoji counts
   once; a cut headline reads "showing H of T headline characters and N of M
   evidence characters." Adapted, not weakened: the earlier bound test now
   expects code-point counts and `headlineCharacters`, and the UI tests use
   the new intro wording.

Local gates: Forge `npm test` **431 → 433**, remote `npm test` **383 → 383**,
0 failures, skips or todo. Forge build, `check:manifest` (with the export
self-check), `check-notice`, remote `simulate`, Prettier and
`git diff --check` pass. No dependency, scope or manifest change.

Still unverified: Forge's resolver response limit; the panel UI outside
jsdom. Not budgeted: per-run metadata and the panel's lab and reports.

# R9 lane B: sampleLabV3 and sampleLabThermal candidates

Design note: `docs/r9-b.md` (committed before code). The default sample is
unchanged; the flip stays an orchestrator-scheduled commit.

- `shared/sample-lab.ts` adds `sampleLabV3()`, `SAMPLE_V3_FAILURE` and
  `SAMPLE_V3_EVENTS`. This is the mass chain: an adhesive asset label on
  REF-100G after its checks lapsed, quarterly gravimetric preparation lots
  and three dated events linked to the standard (maintenance, asset tag,
  deviation). It also adds `sampleLabThermal()` and
  `SAMPLE_THERMAL_FAILURE`: a reference PRT with quarterly ice-point checks,
  autoclave record probes and the 121 to 124 °C hold band. No engine change.
- Model-only counts (conforms/fails/indeterminate):
  - V3: step 49/8/8, linear 60/2/3, bounded 49/0/16.
  - Thermal: step 21/4/0, linear 24/1/0, bounded 21/0/4.
- Overall counts (still conforms/now fails/indeterminate):
  - V3: step 49/8/8, linear 49/2/14, bounded 49/0/16.
  - Thermal: step 21/4/0, linear 21/1/3, bounded 21/0/4.
- Failing first: the 16 new engine tests failed to compile against the
  missing exports before the data was added.
- Local gates: remote `npm test` **383 → 399**, Forge `npm test`
  **433 → 433**, 0 failures, skips or todo. Forge build (shared source
  hashes), `check:manifest`, `check-notice`, remote `simulate`, Prettier and
  `git diff --check` pass. Before the change, both remote baseline runs
  (383 tests) had 382 passing: the pre-existing 100 ms timing test in
  `request.test.ts` failed both times (100.04 ms in the full-output run).
  After the change, the remote suite passed 399/399.
- Unverified (see the design note): the label mass, the gravity spread, the
  IEC 60751 coefficients behind the 1.04 to 1.52 ice-point scaling, ice-point
  U, the size of the R0 shift and the probe U. No paid review yet.

## R9 lane B: review fixes

Fixes for `codex-runs/r/R9-B-opus-review.md`; details in `docs/r9-b.md`.

- **P2-1, ids at the flip.**
  - `shared/sample-lab.ts` registers `SAMPLES` (`mass-v2`, `mass-v3`,
    `thermal`) and `DEFAULT_SAMPLE`, so the flip is one line plus counts.
  - V3 keeps an id only where its content is identical to the current
    sample's. Changed records are renamed (`CAL-REF100G-2025`,
    `CAL-BAL01-0608`, `GP-` measurement ids).
  - `LabService` takes the target sample. Reset accepts every registered
    sample's records. Create refuses, before any write, when the notebook
    holds another sample's records, and tells the owner to reset first.
- **P3-1 to P3-3, the story.**
  - Routine balance checks use built-in weights, so they cannot test
    REF-100G. The monthly REF-B comparisons stopped when their owner left.
  - REF-100G's certificate moves to 17 Nov 2025, so 18 Nov 2026 is its
    scheduled annual calibration. The 29 Sep lapse deviation, which would
    have triggered a check, is replaced by a 3 Aug temperature-excursion
    deviation (a decoy onset candidate). Two earlier monthly checks are
    added.
  - Thermal loads are released one by one; the held unit is the
    manufacturer's monthly finished-goods lot.
  - No count changed.
- **P3-4.** Failure item ids are per sample (`CAL-REF100G-FAILED`,
  `CAL-REF100G-NOV-FAILED`, `CAL-PRT-OCT-FAILED`), as is the failure link
  (thermal `offset`). `SAMPLE_FAILURE_ID` is the default sample's id.
- **P3-5.** `series()` is removed; `rows()` builds every sample.
  `sampleLab()`'s canonical content hash is unchanged.
- **Failing first.** The new Forge tests failed to compile against the old
  API. With the sample plumbed through but no guard, both switch tests failed
  with "Missing expected rejection". Both passed after the guard.
- **Local gates.** Remote `npm test` stays at **399/399**. The first full
  run had two failures, both in `request.test.ts`, which this change does not
  touch (275 ms and 1150 ms against their limits, with the machine under
  load). The file passed alone twice (71/71), and a full rerun passed
  399/399. Forge `npm test` went **433 → 437**, 0 failures. Forge build,
  `check:manifest`, `check-notice`, remote `simulate`, Prettier and
  `git diff --check` pass.

## R9 lane B: review fixes (pending-record recovery)

Fixes for `codex-runs/r/R9-B-opus-review2.md`.

- **P2-A.** A create of an old-sample record whose response was lost no
  longer deadlocks Create and Reset after the flip.
  - `LabService` looks each such record up by its identity label
    (`findSample`, with the existing ownership checks) and saves the issue
    id. Create does this before it refuses, and Reset before it deletes.
  - If search finds nothing and the notebook holds another sample, Reset
    drops the record.
  - Within one sample, the existing refusal stands. "Reset retains an
    unknown create intent" and "ambiguous create is never blindly repeated"
    pass unmodified.
  - Deviation from the brief: a not-found record is dropped only after a
    switch of sample, not always. An unconditional drop would break those
    two tests under stale search: Create would then repeat the Jira create,
    or Reset would orphan the item. Making it unconditional is a one-line
    change, `this.holdsAnotherSample(existing)` to `true` in `resetSample`,
    plus updating those tests.
  - Limit, pinned by a test: when search is stale after a switch, the
    dropped record's item stays in the space.
  - Failing first: the three new tests (found, absent, stale) failed before
    `service.ts` changed.
- **P3-A.** The dataset docblock and `docs/r9-b.md` state that commissioning
  adjusts new balances directly against REF-100G, with no internal
  adjustment first.
- **P3-B, noted for R12.** `bootstrap` in `index.ts`, `setup.ts` and
  `SAMPLE_FAILURE_ID` describe `DEFAULT_SAMPLE`. A sample selectable at
  Create must make them read the chosen sample.
- **Local gates.** Forge `npm test` went **437 → 440**, 0 failures. Forge
  build, `check:manifest`, `check-notice`, remote `simulate`, Prettier and
  `git diff --check` pass. Remote `npm test` passed **399/399** on its third
  full run. The two earlier runs each failed only the 100 ms timing test in
  `request.test.ts` (123 ms), with about 50 other node processes running;
  that file passed 2 of 3 solo runs.

## R9 lane C: Look-back first, explore onset switch, interval strip

Design note: [r9-c.md](r9-c.md), committed before code. Commit subject:
`R9 lane C: Look-back first, explore onset switch, interval strip; forge lint deferred`.

- The Lab project page opens on the saved-policy Look-back; Record edit and
  CSV import are keyboard tabs (arrows, Home, End) whose panels stay mounted.
  The look-back header names the saved policy with its overall counts and
  never changes while exploring. "Explore onset: Worst case / Gradual /
  Unknown timing" recolours dots with `row.models[model].verdict` and recounts
  the caption "Under this assumption alone: n conform, n fail, n undetermined".
  Each selected result has an interval-against-limits strip per onset model.
  U′ is shown to 2 significant figures, display only.
- Backend (minimal): `labView` in `forge/src/service.ts` adds
  `lookBacks` (one saved-policy report per failure; empty while a record is
  unready) to the `labSnapshot`, `saveRecord` and `saveMeasurements` replies,
  outside the revision hash. The panel reply is unchanged; its `reports` and
  `lots` fields are no longer read by the UI (lane A may drop them).
- Visible "sign"/"signature" copy in the UI is now "second-person approval";
  the `signRelease` resolver name is unchanged.
- Failing first: the new resolver test failed with `lookBacks` undefined; the
  component module failed to load on the missing `ONSETS` export before the
  UI existed. Tests: Forge/UI **433 → 439** (components 30 → 35, resolver +1),
  remote **383 → 383**, 0 failures/skips/deletions. Existing Lab tests gained
  one tab click; panel tests follow the renamed copy and model-verdict dots.
- Gates: both suites, Forge build, `check:manifest` (16 linters, 42 transport
  calls, 0 outbound), `check-notice`, Prettier 3.8.3 and `git diff --check`
  pass. **forge lint deferred** (cloud, owner).
- Visual: a production Vite build with a local mocked bridge and fictional
  sample data, in a local browser. Overflow probe (document scroll width
  against client width) on the Lab Look-back, Record edit and CSV import tabs
  and the issue panel, at 320, 375, 768, 1024 and 1440 px in light and dark:
  0 px overflow in all 40 cases. Keyboard tab movement with visible focus;
  exploring changes only the caption, dots and explored row. At 320 px the
  third tab wraps to a second row. Captures were not kept. Real Jira host
  theme tokens and the live iframe remain site checks.

### R9 lane C: review fixes

- `labView` catches an engine error per failure and returns
  `{ failureId, error }`, so data the engine rejects (for example a record
  edited in Jira) no longer stops the Lab page, the only page that can repair
  it. The Look-back tab shows the message as an alert and Record edit stays
  usable. Two regressions ran red first: the resolver reply was `ok: false`;
  the component found no alert. Tests: Forge/UI **439 → 441**.
- `forge/ui/DESIGN.md` no longer says "signature"/"Signing".
- For lane A and the orchestrator, outside lane C files: `forge/static/index.html`
  ("Switch onset models", "Policy onset model"), `forge/src/containment.ts`
  and `forge/src/index.ts:731` (signing/second signature messages, also shown
  by the UI as errors), and `scripts/verify-site.md` sections 4 and 45 (onset
  and sign wording) predate the renamed controls.

### R9 lane C: review notes

From the independent review (`codex-runs/r/R9-C-opus-review.md`), P3-1, P3-2
and P3-4; P3-3 (reply size) and P3-5 (lane A wording) are left as instructed.

- P3-1: the strip caption now says the verdict compares the corrected value
  (dark ticks) with the dashed limits and the bar is its coverage interval;
  the bar is drawn at half opacity so the ticks read as the decision. Each
  row carries a screen-reader sentence with its corrected value and coverage
  interval.
- P3-2: the onset radios have no `aria-label`; the visible label, including
  the "Saved policy" badge, names them ("Worst case Saved policy").
- P3-4: the resolver test gives each call a distinct revision and covers two
  failures in order; component tests cover the several-failure picker
  (heading, policy badge and explore state switch with it) and its absence
  for one failure.
- Failing first: 4 component tests failed (radio name, caption and text
  alternative, picker). Forge/UI **441 → 443**, all pass. Remote: two
  wall-clock bounds in `request.test.ts` failed while a Forge build ran in
  parallel on a loaded machine; `remote/` and `shared/` are unchanged, and
  `request.test.js` alone passes **71/71**.
- Forge build, `check:manifest`, `check-notice`, Prettier and
  `git diff --check` pass. **forge lint deferred**.

## R9 lane A: Done default, revert guard, second-person approval wording

Design note: [r9-a.md](r9-a.md), committed before code. Commit subject:
`R9 lane A: Done default, revert guard, second-person approval wording; forge lint deferred`.

- **Done default.** `DEFAULT_RELEASE_STATUS = "Done"` in `records.ts`
  replaces the four "Released" literals (`containment.ts`, `index.ts`
  `installGate`, `static/admin.ts`, `static/index.html`). A site whose saved
  settings carry no `releaseStatus` (the admin form always sends one) now
  gates "Done" instead of "Released".
- **Setup preselected.** With no saved settings, the admin page selects the
  first software space Jira lists, "Task" (else the first type) and
  "Relates" (else the first link type); policy, summary comment and "Done"
  were already defaults. Nothing is saved until the admin chooses Save.
  With several spaces the first one is preselected, so the admin must check
  it.
- **Revert guard.** `issueUpdated` (now `createIssueUpdated`) reads the
  status change from the event's changelog and, when it enters the release
  status in the configured space, calls `ContainmentService.revertRelease`
  before the existing look-back run. Under the site lease that re-reads the
  item and uses the same check as the validator (`releaseAllowed`). Without
  current second-person approval, the app moves the item back to its
  previous status and posts one comment; with no transition back, it posts
  one comment and adds `asfound-release-unapproved`. The comment says "moved
  back" or "could not be moved back", carries the Lab page path and the Jira
  change id. No loop: the app's move back leaves the release status and its
  label event has no status change, so both are idle; a repeated event finds
  the item moved back, or the comment (same change id) and the label
  present. `selfGenerated` events are skipped as a secondary check. A thrown
  check never moves an item; the guard retries three times, 2 s apart, then
  the error propagates.
- **Jira calls added (all on the app instance, existing methods):**
  `GET /rest/api/3/issue/{id}` (`read:jira-work`),
  `GET /rest/api/3/issue/{id}/transitions` (`read:jira-work`),
  `POST /rest/api/3/issue/{id}/transitions` (`write:jira-work`),
  `GET /rest/api/3/myself` and `GET /rest/api/3/issue/{id}/comment` through
  `findComment` (`read:jira-user`, `read:jira-work`),
  `POST /rest/api/3/issue/{id}/comment` (`write:jira-work`) and the label add
  `PUT /rest/api/3/issue/{id}` with `update.labels` (`write:jira-work`;
  `addHeldLabel` became `addLabel(issueId, label)`). Every scope was already
  in the manifest; **no scope was added**. `check:manifest` still counts 42
  transport calls, all mapped to existing scopes.
- **Wording.** "sign"/"signature" copy is now "second-person approval" in the
  validator description (`manifest.yml`), both validator messages
  (`index.ts`), the approval errors and the approval audit comment
  (`containment.ts`: "Second-person approval recorded for lot ..."), and the
  admin page: "Explore onset" in Start here, "Saved policy" with "Worst case /
  Gradual / Unknown timing" (values unchanged). Internal names (`sign`,
  `signRelease`, `signer`, `signedBy`) are unchanged. After deploy, a retried
  approval on an already-approved hold posts the new comment text once.
- **Lane B carry-over (P3-C).** `docs/r9-b.md` "Limit" now states the
  duplicate-item case for a shared id under stale search after reverting a
  flip.
- **Panel reply fields (lane C note): kept.** `reports` is asserted by
  `forge/test/service.test.ts` and lane C's component fixtures; `lots` is read
  by `ContainmentService.snapshot`.
- **Failing first.** The new and changed tests failed to compile against the
  old source (`revertRelease`, `createIssueUpdated`, `UNAPPROVED_LABEL`,
  `DEFAULT_RELEASE_STATUS` missing). The first run after the change failed
  one test: a fixture default parameter hid the "no settings" case; the test
  was fixed, not the code.
- **Tests.** Forge/UI **450 → 464** (`guard.test.ts` +5; containment +6:
  Done default, move back, approved idle, no-transition fallback, no hold and
  busy lease, approval wording; admin UI +3: preselection, restore, Saved
  policy wording; validator assertions extended). Release checks that relied
  on the old default now pass "Done". Remote **399 → 399**. 0 failures,
  skips or todo.
- **Gates.** Forge build, `check:manifest` (16 linters, 42 transport calls,
  0 outbound), `check-notice`, remote `simulate`, Prettier 3.8.3 and
  `git diff --check` pass. **forge lint deferred** (cloud, owner).
- **Live-only, unverified.** (1) The changelog item field names (`field`,
  `fieldId`) and `from` as a status id: the Forge events reference documents
  `changelog`, `selfGenerated` and the status `toString`, not the item
  fields; the parser accepts either name. (2) The app can transition the lot
  back (app account permissions, workflow conditions). (3) The Lab page path
  `/jira/software/projects/<KEY>/apps/<appId>/<environmentId>` (documented
  project-page form) for both space types, and that a plain-text path is
  useful in the comment (existing evidence comments use the same style).
  (4) Trigger delivery can take up to 3 minutes, so a lot can sit in the
  release status that long. (5) Every status change into the release status
  in the configured space takes the site lease briefly, so a concurrent lab
  action may see "another operation is running" and need a retry.

### R9 lane A: issue context lozenges (unproven)

Commit subject: `R9 lane A: issue context lozenges (unproven; revert this commit to remove)`.
Two `jira:issueContext` modules, `asfound-instrument-context` and
`asfound-lot-context`, shown on items whose `asfound` property has kind
`instrument` or `lot`, each with the label "Containment" and a static lozenge
("Instrument" or "Lot"). They reuse the `lab-lookback` resource and
`lab-ui-resolver`; the expanded body shows the panel's "No failed
calibration on this item" empty state. Manifest only: no function, no
`dynamicProperties` (absent from the installed 13.7.0 schema), no UI change.
**The live module probe has not run**, so whether Jira renders them is
unproven. To remove them, revert that one commit (`git revert <sha>`); it
touches only `forge/manifest.yml`.

### R9 lane A: review fixes

Commit subject: `R9 lane A: review fixes`. `manifest.yml` is untouched, so
reverting the lozenge commit stays clean.

- **Space scope.** `revertRelease` compares the re-read item's space with the
  saved `projectId` (as `service.run` does), so it never acts outside the
  configured space even if the event payload carries no
  `issue.fields.project.id`.
- **Changelog shape.** The status item is found in `changelog.items` or in a
  bare `changelog` list; the change id is optional. Without an id, the
  fallback comment carries no "Jira change" line and is posted once per
  item (the move back needs no id, because a repeated event finds the item
  out of the release status).
- **Failing first.** The three new tests (other space, no id, bare list)
  failed before the change. Forge/UI **464 → 467**, 0 failures. One full
  run, made while the build and remote suites ran on a loaded machine,
  failed lane C's 4.5 s `waitFor` in "a calibration edit refreshes another
  mounted panel"; `components.test.js` alone passed 39/39 twice, and a full
  rerun passed 467/467. Remote **399/399**, Forge build, `check:manifest`,
  `check-notice`, remote `simulate`, Prettier and `git diff --check` pass at
  the final commit.
- **For the orchestrator, not changed here.**
  - The guard is weaker than the validator when the approval check throws
    instead of returning false: a busy lease, but also deterministic cases
    (the held lot is no longer in the report, the calibration is no longer
    failed, a record is unready). The validator blocks in all of these; the
    guard retries three times and then leaves the item in the release status
    with no comment or label, and nothing sweeps it later. Moving items on a
    throw, or a reconcile sweep, is a design decision.
  - `scripts/verify-site.md` line 43 still says the default destination is
    **Released**. `forge/ui` and `README.md` have no "Released" hit.
- **Live-only, added.** The changelog container shape (object with `items`
  or a list) and whether the payload carries `issue.fields.project.id`.
  Owner check: on an unwired workflow, hold a lot, move it to Done by hand,
  and expect it moved back with one app comment within 3 minutes; then
  remove the transition back and expect one comment plus the label
  `asfound-release-unapproved`.
- **Disclosure.** One early recursive search for "sign" wording ran over all
  of `remote/`, which includes `remote/deploy` and `remote/logs`; only lines
  from `remote/dist` (build output) matched and were printed. No file under
  `remote/deploy` or `remote/logs` was opened or copied.

### R9 lane A: review fixes (fail-closed guard, legacy release status)

Commit subject: `R9 lane A: review fixes (fail-closed guard, legacy release status)`.
Review: `codex-runs/r/R9-A-opus-review.md` (VERDICT FIX). Design: "Review
fixes" in `docs/r9-a.md`. `manifest.yml` is untouched, so `c8e898b` stays the
only commit that touches the lozenge modules.

- **P2-1, legacy release status.** Settings saved without `releaseStatus`
  mean "Released" again (`LEGACY_RELEASE_STATUS` replaces
  `DEFAULT_RELEASE_STATUS`), in the validator, `installGate`, the guard
  pre-filter and the admin page. "Done" is only the admin form's starting
  value for new sites. This supersedes the "Done default" note above: a site
  without a saved status no longer switches gates.
- **P1-1, fail closed.** The guard never leaves an item in the release status
  silently where the validator would block it:
  - not approved: moved back with one comment;
  - no transition back, or the transitions cannot be read, or the move back
    is refused: one comment and `asfound-release-unapproved`;
  - the approval check still throws after three tries (calibration no longer
    failed, lot no longer in the report, unsaved record, Jira or SQL error):
    one comment and the label, item left in place.
  - A busy lease or any other error leaves a pending row in the new table
    `asfound_release_guards` (migration `asfound_017_release_guards`), which
    `reconcile` re-runs every 5 minutes until the item settles; settling
    deletes the row. A deleted item (Jira 404) settles as gone.
- **P3-3, cheap skip.** Only lab lot items (mapped lot, containment state, or
  a lot `asfound` property, held label or containment property in Jira) are
  queued and locked. Other items moved to Done take no lease.
- **P3-5.** The admin restore test now saves space 5, type 6, link 7, Unknown
  timing, no comment and "Quality released", none of which preselection
  picks; a second test shows "Released" for saved settings without a status.
- **Jira calls.** No new endpoint or scope; the guard still uses only the
  calls listed above. **No new scope.** New SQL table (Forge SQL, no scope
  change); `check:manifest` still counts 42 transport calls.
- **Failing first.** Before the change the containment tests failed to
  compile (`LEGACY_RELEASE_STATUS`, `queueReleaseGuard`, `reconcileReleases`
  missing), and 5 guard and admin tests failed on their assertions (legacy
  "Released", the queue step, the skip).
- **Tests.** Forge/UI **467 → 477**: containment +6 (three evidence-drift
  cases, refused move back, busy lease to reconcile, cheap skip; the old
  "error never moves an item" test and the "defaults to Done" test were
  replaced by the legacy-status and no-hold tests), guard +2, admin UI +1,
  database +1. Eleven migration-count assertions in `database.test.ts` moved
  up by one for migration 017. The containment and service release checks
  that rely on settings without a status assert "Released" again, as before
  this lane. Remote **399/399**.
- **Open notes (review P3-1, P3-2, P3-4) for the owner checklist.**
  - P3-1: the Lab path in the guard comment is plain text, as in the
    existing evidence comments; check at G2 whether Jira makes it clickable.
    A `link` mark is the fix if not.
  - P3-2: if live events carry no `changelog.id`, the fallback comment is
    identical across separate release attempts of the same item, so a second
    attempt posts no new comment (the label stays). Confirm the payload at
    G2, together with `field`/`fieldId`, `toString` and `selfGenerated`.
  - P3-4: if the move back succeeds and the comment then fails, the item is
    moved back without its comment, and the pending row is retried.
    The retry finds the item outside the release status and settles. Also: a
    move back whose success response is lost is treated as refused, so the
    item gets the label and a "could not be moved back" comment while
    already moved back.
  - Owner check: on a workflow without the validator, hold a lot, move it to
    Done, expect it moved back with one comment within 3 minutes; remove the
    transition back and expect one comment plus the label; with a Lab save
    running at the same moment, expect the result within the next reconcile
    (5 minutes).

## R10 lane B: pinned onset and conditional check rankings

Design note [r10-b.md](r10-b.md) was committed before code as **89290a5**.
Implementation: the commit containing this section, subject
`R10 lane B: onset pins and conditional check rankings; forge lint deferred`.
Scope is agreed-plan R10 B and section 7 item 5 only.

### Changes and verified behavior

- `shared/engine.ts`: `InterimCheck.referenceId` is optional for legacy data;
  a supplied identity must be known, different and dimensionally compatible.
  Its value is the resolved observed error in the checked item's unit and its
  U already includes the reference uncertainty. Identity is evidence of which
  reference was used, not proof of its stability or independence.
- `lookBack` accepts a fifth `LookBackOptions` argument. `pinnedOnset` is a
  full, real timestamp with timezone, inside `(last reset, failure]`. Within
  the failed item's interval, pre-pin observations and their uncertainty are
  retained; subsequent error does not propagate back through the pin. From
  the pin, step, linear and bounded keep their separate meanings. Actual
  observations at the pin remain authoritative. Rows and paths are retained.
  Pinning v3 to its asset-tag event makes `GP-BAL01-03` still conform while
  the later `GP-BAL03-03` remains a step failure.
- `checkStability: "since-calibration"` explicitly opts into unchanged
  offset/span coefficient before a named independent descendant check, within
  its current reset interval. A known earlier reset, no intervening observation
  and no competing same-time observation are required. The check's complete
  error/U is projected backward and reaches deeper children; it is never
  interpolated against itself or zeroed. References anywhere in this fault's
  subtree are refused for that inference. Without the option, existing
  check-knot behavior and sample counts are unchanged. Evidence calls this
  screening guidance pending technical review and lists applied check ids.
- `lotOnsets[] = {lot, unaffectedAfter, statement}` supplies the conditional
  wording "unaffected if the fault began after <date>". It includes every root
  use contributing to that lot, including later comparisons used to infer a
  pre-adjustment state; deep paths use the root link, not the product's date.
  Equality remains potentially affected. Statements concern this fault only.
  The existing `lots` schema is unchanged, and each lot's statement is also an
  assumption retained by the existing persisted-summary parser and renderer.
- Pure `rankChecks` evaluates complete hypothetical checks separately, with
  their value, reference, U/k, limits and optional comparison point. It invents
  no reading/specification and mutates no input. `overall` counts initially
  indeterminate rows, `models` counts them separately per onset model, and
  `reviewed` covers all previously flagged rows. Counts are conditional on the
  supplied reading/options; results echo the stability choice and applied ids.
  Ordering uses settled overall count, model counts and id, deterministically.
- Verified on the existing sample: a BAL-01 check against REF-B at the failure
  date, resolved error **+0.1 mg**, **U 0.1 mg**, **k 2**, **100,000 mg** point,
  under the explicit stability assumption makes **all 15 previously flagged
  rows conform**. This includes **11 initially indeterminate** under step.
  Without that assumption, the earlier bounded ambiguity remains. This is a
  fictional local calculation, not an observed check or technical sign-off.

Normal sample verdicts remain **42/4/11 step**, **42/0/15 linear/bounded**.
Both R9 candidate datasets retain all their asserted counts. Evidence hashes
intentionally change because new assumptions and lot statements enter the
evidence; pin/reference/stability choices also bind the hash. No dataset or
default flip, dependency, scope, manifest, UI, resolver or remote service change.

### Failing-first evidence and independent review

The new contract tests initially failed compilation against the missing API,
fields and fifth argument. **25** tests were added (engine **81 to 106**), with
no existing test, assertion or time limit removed or weakened.

Independent review reproduced three P2 defects, each then reproduced by a new
failing regression and fixed: a no-reset pin ignored linear interpolation;
a named reference's later suspect comparison escaped the independence check;
and a calibration id resembling a check id bypassed intervening-observation
protection. The last fix tracks actual observation-object provenance rather
than inferring it from a synthetic id. Main verification also caught normalized
24:00 timestamps and missing named-reference wording; both regressions ran red
before correction. All **106/106** engine tests pass independently and in the
main run; final independent code review has no outstanding P1/P2 findings.

The first full Forge gate failed four tests with `Unknown field unaffectedAfter`:
the initial nested lot metadata violated the existing strict summary schema.
Moving it to `lotOnsets` fixed all four without editing Forge files. A new
regression round-trips the actual six-field summary through `parseEvidence`
for all three datasets and verifies the lot statements survive in assumptions.

### Final checkpoint-7 local gates

Node **24.22.3**, TypeScript **5.9.3**. Both projects compiled before four
concurrent serialized-file shards, using their complete unchanged file globs
with `--test-shard=1/2` and `2/2`. Build, simulation, NOTICE and formatting
ran concurrently; offline manifest validation followed the completed build.

| Gate                                    | Result                                                                                                                        |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Remote suites                           | **252 + 172 = 424 passed**, baseline 399                                                                                      |
| Forge/UI suites                         | **309 + 168 = 477 passed**, unchanged                                                                                         |
| Failed / cancelled / skipped / todo     | **0 / 0 / 0 / 0**                                                                                                             |
| Both TypeScript checks                  | Passed                                                                                                                        |
| Local-only simulation                   | **12 PASS checks**, all checks passed                                                                                         |
| Actual Forge build                      | NodeBundler **7.3.0**, Vite **8.4.1**, admin build passed                                                                     |
| Shared/generated backend source hashes  | Passed; emitted Forge/remote engine bytes also match                                                                          |
| Engine parity                           | Existing three-policy SQL-backed suite plus **12** compiled-copy comparisons for pin, reference, stability and ranking passed |
| Offline manifest/schema/client linters  | **16** linters, **42** transport calls, **0** outbound requests; missing-export self-check passed                             |
| `node scripts/check-notice.mjs`         | **132 remote + 143 Forge + 3 helper entries**, **125** retained texts                                                         |
| Prettier **3.8.3** / `git diff --check` | Passed                                                                                                                        |
| Independent final code review           | Passed, including separate engine and counterfactual-cutoff probes                                                            |

Simulation forcibly removed `SIM_TARGET` and used isolated ignored logs.
Automatic execution approval rejected removal of this lane's temporary
`dist/r10-b-verify` folder with the reason `blocked by policy`; no cleanup ran.
That ignored folder retains fictional simulation and local gate logs for
owner cleanup. Pre-existing untracked verification folders are preserved.
Protected documents have no diff. All work for this lane is committed, with
no tracked modification left behind.

### Unverified and downstream handoff

**forge lint deferred.** No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred. Owner G3 technical review,
onset issue/person provenance and real installed-site behavior remain unverified.

Lanes A/D must carry the complete check proposal fields required by section 7
item 5. Lane A must extend its strict `parseCheck` for `referenceId`, preserve
the accepted stability choice in authoritative Forge data and supply it on
every accepted rerun; otherwise a narrowed preview correctly returns to the
ordinary wider envelope. Lane D must carry the fields without storing lab data
on the remote host. The engine's same-input preview/rerun parity passes, but
no acceptance resolver, parser migration or persistence path is implemented
by lane B. Lane C joins `lotOnsets` by lot id and must keep the ranking's
conditional assumptions and distinct row populations visible. Only this lane
is complete; later lanes and live proof are not claimed.

## R10-B: review fixes

The sole P2 finding in `../codex-runs/r/R10-B-review.md` is real and fixed;
none is rejected. Review-correction design was committed before test/code
changes as **c956af2**, in [r10-b.md](r10-b.md). Final commit subject:
`R10-B: review fixes`, with **forge lint deferred** in its body.

### Fix and failing-first evidence

Forward exposure scopes omit J in the reported offset chain: R fails on
21 January, L compares against R on 20 January, J against L on 19 January,
and B against R on 11 January and J on 18 January. Nevertheless J's inferred
17 January state depends recursively on R through those later pre-adjustment
knots. The ordinary 13 January B row retains bounded bias **[0, 10]** and is
indeterminate under the bounded policy.

Two new regressions first failed with **`Missing expected exception.`**:
look-back accepted B's 17 January check naming J as independent, and ranking
accepted the same candidate. The two initial independent-reference/reset
controls passed before the fix. After the fix, both rejection regressions and
all controls pass. No existing test, assertion or time limit was changed,
skipped or deleted.

`shared/engine.ts:stateDependsOn` walks the reference's containing reset
intervals, their start records and every pre-adjustment knot, recursively
following each recorded standard at that calibration's own instant. Exact
reset boundaries include both adjacent intervals, matching `stateAt`.
Calibration-object visitation bounds repeated traversal without collapsing
different times for the same instrument. Before any backward projection,
the guard rejects a dependency reaching the failed item, in addition to the
existing forward-subtree rejection. `rankChecks` inherits the same refusal.
Ordinary check behavior is unchanged.

Independent advisory review improved the initial approach: evaluating the
reference's numeric error would impose extra comparison-load requirements on
an already resolved check. Structural dependency tracing avoids that change.
Five new tests cover the recursive look-back refusal under all three policies,
ranking refusal, a genuinely independent multi-level reference, a later
dependency outside the reference's containing interval, and an independent
resolved reference whose numeric calibration history lacks a comparison load.
Engine tests increased from **106 to 111**, all passing. Existing default and
candidate sample counts remain covered and unchanged.

### Checkpoint-7 local gates

Node **24.22.3**, installed/lockfile-matched TypeScript **5.9.3**.
Both projects compiled before four parallel serialized-file shards over the
complete unchanged test globs (`--test-shard=1/2` and `2/2`). Build, NOTICE
and formatting ran concurrently; simulation used only local fictional APIs
with `SIM_TARGET` removed. Offline manifest validation followed the build.

| Gate                                    | Result                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Remote suites                           | **257 + 172 = 429 passed**                                                                              |
| Forge/UI suites                         | **309 + 168 = 477 passed**                                                                              |
| Failed / cancelled / skipped / todo     | **0 / 0 / 0 / 0**                                                                                       |
| Both TypeScript checks                  | Passed                                                                                                  |
| Local simulation                        | **12 PASS checks**, all checks passed                                                                   |
| Actual Forge build                      | NodeBundler **7.3.0**, Vite **8.4.1**, admin build passed                                               |
| Shared/generated backend hashes         | Passed; compiled Forge/remote engine bytes match                                                        |
| Three-policy SQL-backed engine parity   | Passed in the complete Forge suite                                                                      |
| Offline manifest/schema/client linters  | **16** linters, **42** transport calls, **0** outbound requests; five missing-export self-checks passed |
| `node scripts/check-notice.mjs`         | **132 remote + 143 Forge + 3 helper entries**, **125** retained texts                                   |
| Prettier **3.8.3** / `git diff --check` | Passed                                                                                                  |

Independent final review passed with no actionable findings. It separately
reran **111/111** engine tests and seven source-only probes covering recursive
refusal, unchanged opt-in behavior, exact reset boundaries, one millisecond
before a reset, distinct-time ancestor visits, reversed record order and
isolated later intervals with ranking/input immutability. It changed no files.

The simulation's isolated `remote/dist/r10-b-review-simulate.jsonl` was removed
and its absence verified. No other temporary files were created. Pre-existing
untracked verification folders remain untouched. Only the engine, its tests,
lane design note and this report changed; protected documents have no diff.

**forge lint deferred.** No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred. Owner G3 technical review,
installed-site behavior and other lanes' acceptance/persistence integration
remain unverified and outside this correction.

## R10-B: second-round review fixes

The P2 in `../codex-runs/r/R10-B-review2-round1.md` is real; none is
rejected. The earlier recursive fix rejected references to every historical
state of the failed item, including a closed interval before this fault.
The correction design was committed before tests/code as **2e3ad90** in
[r10-b.md](r10-b.md). Final commit subject: `R10-B: review fixes`, with
**forge lint deferred** in its body.

### Fix and failing-first evidence

`stateDependsOn` now receives this failure's root exposure scope. Reaching
the failed instrument establishes dependence only when that recursive
comparison's own timestamp is inside the scope. The existing `inside`
predicate retains the exclusive last-reset boundary and inclusive next-reset
boundary. The walk still follows interval starts and later pre-adjustment
knots, with calibration-object visitation; the forward-subtree refusal stays
intact. Resolved check values and uncertainties are not recalculated.

Eight new historical/boundary tests first ran against the previous engine:
**6 failed / 2 passed**, with the unexpected error
`check independent: stability requires an independent reference outside the suspect subtree`.
Both direct and multi-level historical references failed in look-back and
ranking, along with the exact last reset and one millisecond after the next
reset. The in-window rejection controls already passed. After the correction,
all eight pass. The multi-level fixture follows J's later comparison against
L, whose state comes from R's closed 1-10 January interval; it accepts the
17 January check and conditionally settles the previously indeterminate row.

Independent advice identified a necessary control: an out-of-window visit to
R can itself depend on an in-window R state through another instrument's
later pre-adjustment knot. Therefore an out-of-window visit continues the
walk instead of returning false immediately. A ninth regression preserves
refusal in both look-back and ranking for this re-entry case. It passed
against the previous engine and the final correction. Independent read-only
probes reproduced the unsafe alternative and verified 42 API/policy cases.

Engine tests increased from **111 to 120**, all passing. The historical
acceptance cases cover all three policies, all three model biases, applied
check ids and input immutability. Boundary tests exercise both direct and
multi-level references in both APIs. The original recursive rejection tests
and every existing test/assertion remain unchanged; none was skipped,
deleted or weakened. Default and candidate sample counts remain covered and
unchanged.

### Checkpoint-7 local gates

Node **24.22.3**, installed/lockfile-matched TypeScript **5.9.3** in both
projects. Both compiled before four parallel serialized-file shards over the
complete unchanged test globs (`--test-shard=1/2` and `2/2`).

- Remote: **266 + 172 = 438 passed**.
- Forge/UI: **309 + 168 = 477 passed**, including three-policy SQL-backed
  engine parity.
- All suites: **0 failed, cancelled, skipped or todo**.
- Actual Forge NodeBundler **7.3.0**, Vite **8.4.1** and admin build passed;
  shared/generated backend source hashes passed. Compiled remote and Forge
  engine bytes match.
- Offline YAML/schema and **16** client-side linters passed: **42** transport
  calls, **0** outbound requests, **5** missing-export self-checks.
- `node scripts/check-notice.mjs` passed: **132 remote + 143 Forge + 3 helper
  entries**, **125** retained texts.
- Local simulation passed all **12** checks with `SIM_TARGET` removed and an
  isolated ignored log. That log was removed and its absence verified.
- Source/design formatting with Prettier **3.8.3** and `git diff --check`
  passed. Independent final review approved with no actionable findings and
  separately reran **120/120** engine tests without file changes.

Only the engine, its tests, lane design note and this report changed.
Protected documents and pre-existing untracked verification folders remain
untouched. No dependency, scope, manifest, UI or other lane change.

**forge lint deferred.** No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred. Owner G3 review,
installed-site behavior and downstream acceptance/persistence integration
remain unverified and outside this correction.

## R10 lane A: linked onset context and accepted checks

Implemented agreed-plan section 3 R10 A and section 7 item 5 only. Design
commits precede implementation: **c7a3df0**, atomic acceptance refinement
**e3be20b**, and independent-review correction design **c2be97c**. The final
implementation commit contains this report, with subject
`R10 lane A: linked onset context and accepted checks; forge lint deferred`.

### Verified behavior

- Mass-v3 Create seeds its three dated event work items, each carrying
  `asfound-event` and a link to REF-100G. The default remains mass-v2. In
  forge-storage mode only the event-target standard gains the required mirror.
  Create and Reset use authoritative SQL create intents/mappings; the Jira
  setup property is a mirror. Unknown create outcomes wait for search recovery,
  and copied/rewritten Jira metadata cannot replace a recorded event issue id.
  Lost create, link, ledger, delete and SQL acknowledgements have recovery tests.
  A search-recovered event remains explicitly unconfirmed for deletion: Create
  can finish without duplicating it, but Reset refuses while that item exists.
  A person must verify ownership and remove the confirmed sample item, or repair
  its mapping; Reset then verifies absence before clearing the ledger. A missing
  standard with unresolved events also refuses cleanup and preserves recovery
  state. No unverified Jira history/creator guarantee is assumed.
- `onsetCandidates` returns `{onsetCandidates, checkProposals}`. Candidates are
  non-lab work items linked to the failed instrument/standard, strictly after
  its last reset and no later than failure. Dates prefer the explicit event
  property, then due date, then created; compact Jira timezone offsets normalize
  before strict calendar validation. Invalid explicit event dates do not fall
  back to a different source. Context is read as the invoking Jira user.
- `whatIf` accepts `{error?, pinnedOnset?, check?, checkStability?}` and returns
  `{saved:false, report, ranking}`. Its read-only SQL view performs SELECT only,
  even on a cold instance; it never initializes schema, takes a lease, retries
  registration, writes Jira/SQL, posts evidence or calls the remote. Six real
  SQL resolver cases cover both storage modes and allowed, Browse-denied and
  hidden-item access. Preview error replaces the actual selected observation.
  Complete check metrology and finite derived evidence are required.
- `acceptCheckProposal` accepts `{instrumentIssueId, revision, proposalHash,
checkStability?}`. It requires a backend-verified person and Edit permission
  on both the proposal instrument and failed Calibration. It reads the stored
  labeled property, checks the notebook revision and canonical proposal digest,
  rechecks the proposal before storing, and reauthorizes the lease-held and
  refreshed snapshots. It stores the complete reading, reference id and source,
  republishes and reruns. Deterministic check ids make interrupted publication
  retryable without a second check. It leaves the proposal property intact,
  preserving any newer proposal.
- All three resolvers work from an issue panel or the Lab project page. On
  the project page add `issueId` for the selected mapped failed Calibration;
  issue-panel context remains authoritative and rejects target substitution.
  Installation, configured-space, Browse and per-item visibility checks apply.
- An accepted stability choice is stored atomically with the check as
  `assessment: {calibrationId, checkStability: "since-calibration"}`. The shared
  core applies it only for that assessment, in Forge and the existing remote
  reader. It applies assessment-wide to eligible reference checks, never merely
  because a reference id exists. Ordinary acceptance retains the wider envelope.
  Tests compare preview/accepted arithmetic, Panel, rerun and authenticated
  remote-notebook hashes after interrupted publication. Source/assessment
  provenance participates in accepted evidence hashes.

### Contract for the UI and proposal writer

The instrument label and property are both `asfound-check-proposal`. The
property contains `{instrumentId, referenceId, at, value, source, U, k, lower,
upper, point?}`; uncertainty is never invented. `value` is the resolved error
in the checked instrument's unit, and U includes the independent reference's
correction uncertainty. `at` is a full ISO timestamp. `source` is bounded text.
Preview checks additionally need an `id`; they carry no accepted metadata.
Proposal and preview magnitudes are at most 1e12; coverage factors and supplied
comparison loads are at least 1e-12. Derived non-finite evidence is refused.

Proposal views provide `{issueId, issueKey, hash, proposal, accepted}`. Use the
returned hash as `proposalHash`; do not submit replacement metrology to Accept.
The optional stability control must state its assessment-wide assumption.
Onset pins remain unsaved screening assumptions; candidate provenance is not
a root-cause finding. Lane C owns the drawer/timeline/Accept UI; lane D owns
writing the proposal. Neither lane was modified here.

### Tests and review

Baseline: **438 remote / 477 Forge/UI**, all passing. New service and resolver
paths ran red before implementation. Independent review reproduced the editable
event-ledger deletion risk and non-finite numerical inputs; their regressions
ran red before correction. The two project-page/acceptance-auth regressions also
ran red. No test was skipped, deleted or weakened. Existing v3 issue-count tests
now expect 21 rather than 18 because its three required events are real items;
all existing measurement/verdict assertions remain. Migration-history assertions
include the new migration rather than omitting a check.

Latest complete checkpoint-7 local gates, run in parallel serialized-file shards:

- Remote: **266 + 172 = 438 passed**.
- Forge/UI: **221 + 312 = 533 passed**.
- Both complete suites: **0 failed, cancelled, skipped or todo**.
- Both TypeScript compilers passed, installed/lockfile TypeScript **5.9.3**;
  Node **24.22.3**. Three-policy SQL-backed engine parity remains in the suite.
- Actual Forge NodeBundler **7.3.0**, Vite **8.4.1** and admin build passed.
  Generated/shared source hashes passed; compiled remote and Forge engine
  SHA-256 bytes match.
- Offline manifest/schema and **16** client-side linters passed: **45** transport
  calls, **0** outbound requests, **5** missing-export self-checks.
- `node scripts/check-notice.mjs` passed: **132 remote + 143 Forge + 3 helper
  entries**, **125** retained texts. Local simulation passed all **12** checks
  with `SIM_TARGET` removed and an isolated fictional-data log.

Independent final review passed with no remaining actionable findings, and
separately ran all **20** current Jira event regressions with zero failures or
skips. Prettier **3.8.3** and `git diff --check` pass. The six task-specific
ignored log paths were checked inside the workspace, removed and verified
absent. Generated build outputs remain available; pre-existing untracked
verification folders are untouched.

### Scope and owner gates

Files: Forge `src/{core,database,index,jira,records,service}.ts`, their affected
tests and new `test/r10-jira.test.ts`, `docs/r10-a.md`, and this report. SQL
migration **018** adds the site/standard-scoped event-ownership ledger. No
dependency, scope, manifest, UI, engine, shared dataset or remote-source change. Existing
untracked verification folders and protected documents are preserved.

**forge lint deferred.** No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred. Unverified/owner-only: actual
Jira/SQL/property behavior, upgrade migration on an installed site, event search
indexing and permissions, and G3 technical review of onset/stability/ranking.
This local lane does not establish those gates or implement the other R10 lanes.

## R10-A: external review fixes

Both P2 findings in `../codex-runs/r/R10-A-review.md` are confirmed and fixed;
none rejected. Design commit **0b46dde** updated `docs/r10-a.md` before code.
The implementation commit has subject **`R10-A: review fixes`**, with
**forge lint deferred** in its body.

### Acceptance conflicts

The final authorization and stored-proposal reads now precede the authoritative
revision recheck. After insertion, the complete resulting notebook, including
failure membership and ordered checks, must match the proposed snapshot before
publication. Changes to a reading, a pass/fail result, or other notebook inputs
refuse acceptance. A newly inserted check and its atomic stability choice are
removed on an insertion, verification, validation or SQL cache-write failure.
Existing accepted checks are retained on retry conflicts.

The existing publication recheck also classifies a changed or unreadable
notebook as a conflict and rolls back a new acceptance before revoking the
registration and invalidating the anchor. Read failures preserve their original
cause. Ordinary chunk/index transport failures retain an otherwise verified
check for idempotent retry. The existing persistence snapshot/PUT budgets and
modeled **9175 ms** save test still pass.

`Database.deleteCheck(site, id)` deletes only that bound site/id row. Its real
SQLite regression covers another accepted check, the same id on another site,
literal SQL-looking inputs, a lost DELETE acknowledgement and cold retry.
Read-only views reject it before a mutation reaches the adapter. No migration
is required.

### Fallback proposal instruments

Sample Create maps instrument records in both storage modes. It also revisits
ready SQL-only instrument records from existing installations, preserves their
edited metrology, journals create intent before POST, and recovers the existing
checked sample identity. Unknown outcomes never permit another create while
search is stale. A definite create rejection restores the original ready SQL
record; changed identity, project or sample ownership refuses recovery.

BAL-01 proposal discovery, full acceptance, saved assessment, rerun hash,
idempotent Create and Reset are covered for both mass samples and both storage
modes. Seven existing fallback tests now assert instrument mappings and their
resulting counts, retaining all original export/edit/recovery checks. The
default mass-v2 fallback has **10** mapped items rather than **5**; six passing
calibrations remain SQL-only. No measurement or verdict expectation changed.

### Failing-first evidence and final gates

- Initial service regressions: **6 passed / 16 failed**, then **22/22 passed**.
  Wrong acceptance, retained check/stability and missing BAL-01 mappings were
  observed before the first production correction.
- Supplementary upgrade/lost-acknowledgement cases were checked against
  pre-fix production from **adcbb00** through an ignored emitted-service overlay:
  **2 passed / 18 failed** across 20 cases. The emitted service was restored
  byte-for-byte in `finally`; tracked production files were never reverted.
- Independent review reproduced two additional prepublication gaps. Cache-write
  regressions first ran **0/3**, and invalid publication-read regressions **0/2**;
  all pass after correction. The final **43/43** service review regressions pass.
- SQL rollback first ran **62/64** with two missing-method failures; the final
  database suite passes **64/64**. No test was skipped, deleted or weakened.
- Main ran the complete unchanged test globs in parallel serialized-file
  shards: remote **266 + 172 = 438**, Forge/UI **221 + 356 = 577**. Both suites
  have **0 failed, cancelled, skipped or todo**. This includes all three-policy
  SQL-backed Forge/remote engine parity tests.
- Both TypeScript compilers pass with installed/lockfile **5.9.3**, Node
  **24.22.3**. Actual NodeBundler **7.3.0**, Vite **8.4.1**, admin build and
  generated-source hashes pass; compiled Forge/remote engine SHA-256 bytes match.
- Offline YAML/schema and **16** client-side linters pass: **45** transports,
  **0** outbound requests and **5** missing-export self-checks.
- `node scripts/check-notice.mjs` passes: **132 remote + 143 Forge + 3 helper
  entries**, **125** retained texts. Forced-local simulation passes all **12**
  checks with `SIM_TARGET` removed and an isolated fictional-data log.
- Independent final review approved the diff and separately passed five
  in-memory adversarial probes for cache failure, invalid/missing calibration,
  status-only changes and revoked access. Main ran all final gates independently.
  Prettier **3.8.3** and `git diff --check` pass.

Only the lane design note, this report, Forge service/database and their tests
changed. No dependencies, scopes, manifest, engine, dataset, UI or remote-source
changes. Task-specific ignored logs were removed; pre-existing untracked
verification folders and all protected documents remain untouched.

**forge lint deferred.** No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred. Installed-site Jira/SQL and
permission behavior, migration/runtime verification and G3 remain owner-only
and unverified by this local correction.

## R10-A: second-round final snapshot review fix

The remaining P2 in `../codex-runs/r/R10-A-review2-round1.md` is confirmed
and fixed; no finding is rejected. Design commit **db05f8f** updates
`docs/r10-a.md` before tests or code. The implementation commit has subject
**`R10-A: review fixes`**, with **forge lint deferred** in its body.

`persistEdit` now classifies failures of the final snapshot read or its
authorization check as notebook conflicts, preserving the original cause.
The existing conflict cleanup removes only newly inserted checks, including
their atomic stability assessment, revokes registration and invalidates the
anchor. Previously accepted readings survive. Publication transport errors
remain outside this classification and retain the existing idempotent retry.

Six new regressions ran **0 passed / 6 failed** before production changes.
Removing the required calibration link, making its uncertainty invalid, or
denying final snapshot access during/after the ready-index PUT retained each
new check and stability choice. Existing-acceptance controls also exposed the
missing conflict classification and cause preservation. All six now pass,
including unchanged evidence, revocation, lease release, repaired rerun/preview
equality with the original report, and a subsequent acceptance without duplication.
The existing publication-503 recovery test remains unchanged and passes.

Baseline remote TypeScript compilation separately exposed **TS2322** in
`remote/test/r8-writer.test.ts`: its typed database fixture lacked `deleteCheck`,
required by the first review fix. Binding that method to the fixture's existing
unexpected-mutation assertion restores compilation without permitting a new
mutation. No runtime remote source changes.

Final checkpoint-7 gates used four parallel serialized-file shards over the
complete unchanged test globs, with no test skipped, deleted or weakened:

- Remote: **266 + 172 = 438 passed**; Forge/UI: **221 + 362 = 583 passed**.
- Both complete suites: **0 failed, cancelled, skipped or todo**. The complete
  service suite passes **208/208**; SQL-backed three-policy engine parity passes.
- Both TypeScript **5.9.3** compilers pass on Node **24.22.3**.
- Actual Forge NodeBundler **7.3.0**, Vite **8.4.1**, admin build and generated
  source hashes pass; compiled Forge/remote shared-engine bytes match.
- Offline YAML/schema and **16** client-side linters pass: **45** transports,
  **0** outbound requests and **5** missing-export self-checks.
- `node scripts/check-notice.mjs` passes: **132 remote + 143 Forge + 3 helper
  entries**, **125** retained texts. Forced-local simulation passes all **12**
  checks with `SIM_TARGET` removed and an isolated fictional-data log.
- Independent final review passes with no findings; it separately ran **50**
  R10 service cases and the remote writer test, all passing with no skips.
- Prettier **3.8.3** and `git diff --check` pass.

Changed files: the lane design note, this report, Forge service and its tests,
and the remote writer test fixture. No dependency, scope, manifest, UI, engine
or dataset change. Protected documents and pre-existing untracked verification
folders are untouched. This run's temporary logs are removed before commit.

**forge lint deferred.** No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred. Installed-site behavior and
G3 technical review remain owner-only and unverified by this local correction.

## R10 lane C: onset investigation and proposed checks

Design [r10-c.md](r10-c.md) was committed before code as **a326e02**.
Implementation: the commit containing this section, subject
`R10 lane C: investigate onset and proposed checks; forge lint deferred`.
Resolve its hash with `git log -1 --format=%H --grep='^R10 lane C: investigate onset and proposed checks; forge lint deferred$'`.
Scope is agreed-plan section 3 R10 C, with section 7's complete check fields.

### Implemented behavior and review fixes

- The existing Panel and Lab Look-back show dated linked onset candidates on
  the timeline; selecting one pins and cites that item in an unsaved preview.
  The nonmodal **What-if - not saved** drawer accepts an error, ISO onset and
  complete check/reference/U/k/limits/optional point. The shared parser bounds
  inputs. Applied inputs and screening assumptions are shown beside the result,
  including when a candidate or proposal replaces an older drawer draft.
- Preview changes timeline/arithmetic only. Saved-policy header counts, lot
  decisions, containment hashes, stored evidence and the control chart remain
  saved evidence. The chart shows recorded errors, expanded U, reference,
  timestamp, k, limits and comparison point in an exact table; its marks are
  recorded limits, not statistical control limits. Per-lot onset statements
  retain the engine's conditional wording.
- **What each check would settle** shows conditional overall and per-model
  populations separately, with all previously flagged rows identified separately.
  Proposal source and all metrology are visible. Accept submits only the current
  proposal digest/revision and explicit stability choice, then refreshes saved
  evidence and notifies other panels. Existing permission checks remain server
  enforced; record/CSV drafts exclude acceptance. Accepted checks are not offered
  as new hypothetical readings.
- Panel investigation requests omit `issueId`, relying on trusted resolver item
  context. Lab requests use the exact selected failure's numeric issue id.
  Two failures sharing an instrument and timestamp cannot substitute identity.
  Saved stability comes from the report's `stableChecks` property, including an
  empty applied-check list, rather than inferring calibration identity from time.
- Test-first review fixes clear preview/ranking when proposal stability changes
  in either direction; retain explicit saved stability; refuse a separately read
  proposal whose instrument is absent from the displayed notebook with a refresh
  message and disabled actions; discard late preview/context responses; and keep
  context retries independent of preview completion. The latter regression first
  reproduced a permanent Computing preview state. Missing-instrument rendering
  first reproduced a `reading 'unit'` exception. All are now green.

Files: `forge/ui/src/{App,Lab,Panel,WhatIf}.tsx`, `styles.css`, existing and new
UI tests, the design note, this report and five local evidence captures. No
backend, engine, dataset, manifest, dependency or scope change. Existing content,
tabs, containment controls and both 160 ms animations are retained.

### Final checkpoint-7 local gates

Main verification compiled both projects, then ran four parallel serialized-file
shards over the complete unchanged test globs, including SQL-backed three-policy
engine parity. No test was skipped, deleted or weakened.

- Remote: **266 + 172 = 438 passed**, unchanged.
- Forge/UI: **241 + 362 = 603 passed**, baseline **583**. UI: **59/59**,
  comprising **39 existing + 20 new R10 regressions**. All suites have **0 failed,
  cancelled, skipped or todo**. The v3 asset-tag pin settles a formerly flagged
  row with saved decisions unchanged; full check payloads and ranking counts use
  the real engine.
- Both TypeScript **5.9.3** checks pass on Node **24.22.3**. Actual Forge
  NodeBundler **7.3.0**, Vite **8.4.1**, admin build and generated/shared-source
  hashes pass. Local simulation passes **12** checks with `SIM_TARGET` removed
  and a temporary fictional log.
- Offline YAML/schema and **16** client-side linters pass: **45** transport
  operations, **0** outbound requests, **5** missing-export self-checks.
  `node scripts/check-notice.mjs` passes: **132 remote + 143 Forge + 3 helper
  entries**, **125** retained texts. Prettier **3.8.3** and diff checks pass.
- Independent final review: **PASS** on the current source. The review fixes
  above were reproduced before correction; final main verification reran all
  gates independently.

### Local visual and interaction evidence

Actual production assets, a local mocked bridge and fictional v3 records were
checked in light/dark at **320, 375, 768 and 1440 px**: all eight combinations
have no horizontal overflow, zero browser-console errors and no non-loopback
requests. Keyboard drawer focus and Escape restoration pass. Both existing
motions remain **160 ms** and become **0** under reduced motion. Minimum fallback
text contrast is **5.257 light / 7.022 dark**; minimum control-boundary contrast
across surface/sunken/selected is **3.491 light / 4.438 dark**. The detector's tabs
3 px border warning is inherited from the unchanged pre-R10 rule; no new warning.
Mocked browser acceptance refreshes the snapshot and adds a recorded chart row;
preview alone issues read operations and cannot add one.

Captures: [desktop](../forge/ui/evidence/r10-c/desktop.png),
[pinned onset](../forge/ui/evidence/r10-c/desktop-pin.png),
[375 px drawer](../forge/ui/evidence/r10-c/light-375-drawer.png),
[dark 320 px drawer](../forge/ui/evidence/r10-c/dark-320-drawer.png),
[dark drawer detail](../forge/ui/evidence/r10-c/dark-320-drawer-detail.png).

The browser returned to `about:blank` and the local preview server is stopped.
Automatic approval review rejected the verified bulk deletion of this run's
`forge/ui/.r10c-verify/` and prefix-specific TEMP `asfound-r10c-*` logs with the
reason **blocked by policy**. No retry or bypass was attempted; those scratch
artifacts remain untracked/uncommitted. Pre-existing untracked folders are
untouched. Protected documents have no changes.

**forge lint deferred.** No cloud lint, login, deployment, push, live test,
VPS/tenant request or Marketplace action occurred. G3 technical review and real
installed-site/cloud behavior remain owner-only and unverified. This lane adds
no claim of a root cause, technical approval or release disposition.

## R10-C: review fixes

Both P2 findings in `../codex-runs/r/R10-C-review.md` are confirmed and fixed;
none is rejected. Review-correction design was committed before tests/code as
**27b9230**, in `docs/r10-c.md`. Implementation is the commit containing this
section, subject **`R10-C: review fixes`**, with **forge lint deferred** in its
body.

- Preview requests now carry the displayed notebook revision. The resolver
  requires a valid revision and compares it with the exact snapshot used for
  computation, after the existing read authorization. Missing, malformed or
  mismatched revisions return a refresh error and no preview. The transport
  revision is removed before strict metrology parsing. Successful preview
  calculations and the displayed instrument units therefore share a snapshot;
  a dirty Lab draft cannot label a newer g calculation as mg.
- Both views pass the existing successful-snapshot generation to investigation
  effects. Every successful reload clears pending/completed previews and
  rankings and fetches proposals and linked events again, including when the
  revision is unchanged. Old context/preview replies cannot overwrite a newer
  generation. Context Retry remains independent of preview completion.

Failing first: the complete resolver/R10 UI files ran **46 passed / 12 failed**
before production edits. Stale revisions were accepted, two existing request
assertions lacked the required revision, and unchanged-revision context fetches
remained **1** instead of **2**. After correction these files pass **58/58**.
Seven new UI tests cover dirty-draft unit changes, both views' pending/completed
previews, newly added proposals and late context. Three new resolver tests cover
missing/malformed/stale revisions, a revision changed during the service read,
and authorized read-only inputs. Existing tests are retained.

The first broad run exposed two older SQL integration callers sending no
revision: `The lab changed or its revision is missing. Refresh before previewing.`
Their request fixtures now use a separate read-only displayed snapshot's actual
revision, preserving a cold resolver service. Permission-denied fixtures still
avoid reading lab data. All original SQL/Jira zero-mutation, migration, permission
and engine-parity assertions remain intact; **64/64** database tests pass.
The new unit-change test also reopens the existing revision-keyed drawer after
Refresh before re-entering its hypothetical error; no drawer behavior changed.

Final checkpoint-7 local gates run in parallel shards over every original glob:

- Remote **266 + 172 = 438 passed**, unchanged. Forge/UI **240 + 373 = 613
  passed**, baseline **603**; UI **66**, baseline **59**. No failed, cancelled,
  skipped or todo tests. Three-policy SQL-backed shared-engine parity passes.
- Both TypeScript **5.9.3** checks, local simulation (**12** checks), actual
  Forge NodeBundler **7.3.0** / Vite **8.4.1** production and admin builds,
  and generated/shared-source hash verification pass on Node **24.22.3**.
- Offline manifest/schema and **16** client-side linters pass: **45** transport
  operations, **0** outbound requests, **5** missing-export self-checks.
  `node scripts/check-notice.mjs` passes: **132 + 143 + 3** entries and
  **125** retained texts. Formatting and `git diff --check` pass.
- Independent production/test diff review passes. The mechanical UI detector
  returns no findings. Production-build Playwright with fictional local APIs
  verifies preview revision transport, changed proposals/events after Refresh,
  and preview invalidation. Panel and Lab at **1440 px light / 375 px dark**
  have no horizontal overflow, page errors or non-loopback requests.

Captures: [desktop refreshed context](../forge/ui/evidence/r10-c/review-desktop.png)
and [dark 375 px drawer](../forge/ui/evidence/r10-c/review-dark-375.png).
No layout, content, motion, engine, service API, stored schema, manifest, scope
or dependency changes. The necessary backend exception is limited to the
resolver and its request fixtures. Protected documents and pre-existing
untracked verification folders remain untouched. The local preview server is
stopped and its browser returned to `about:blank`.

Automatic approval review rejected deletion of this run's
`forge/ui/.r10c-review-verify/` and prefix-specific TEMP
`asfound-r10c-review-*` logs as **blocked by policy**. No retry or bypass was
attempted. These scratch artifacts remain untracked and outside the commit.

**forge lint deferred.** No cloud lint, login, deployment, push, live test,
tenant/VPS request or Marketplace action occurred. G3 technical review and
installed-site/cloud behavior remain owner-only and unverified.

# R10 lane D: bench readings and unaccepted check proposals

Design note [r10-d.md](r10-d.md) was committed before code in **a044daa**.
Scope is agreed-plan R10 D with section 7 item 5. All other lanes and protected
documents are unchanged. Implementation commit subject:
**`R10 lane D: bench readings and check proposals; forge lint deferred`**.

## Verified behavior

- `as-found check BAL-01`, in an assigned task or chat, loads the authenticated
  Jira notebook and enters INPUT_REQUIRED. The question declares the fictional
  independent REF-B check spec, U, k, error limits and comparison point. Reply
  `virtual` uses the deterministic fictional 100000.0 mg instrument. No secret
  is needed for this internal simulation; its provenance remains explicit in
  both the preview and proposal.
- The local [bridge CLI](../bench-bridge/USAGE.md) defaults to virtual and can
  read one captured MT-SICS stable `S S` or generic stable `ST,` line. The eight
  fixtures are invented offline protocol examples, not hardware captures.
  The CLI makes no network call and adds no serial driver or dependency.
- External input is an exact-body JSON envelope pasted into the authenticated
  A2A follow-up. HMAC-SHA256 covers body, timestamp and nonce; the key comes only
  from `BENCH_BRIDGE_SECRET`. Short keys fail closed. Both the signing timestamp
  and reading timestamp have a 120-second window and at most five seconds of
  future skew. A per-question random challenge prevents cross-task use and
  invalidates old envelopes after restart. A bounded 2048-entry in-memory cache
  refuses replay and refuses new input while full rather than evicting live
  nonces. Missing configuration refuses external envelopes.
- Stable-line parsers reject unstable/overload status, extra lines, nonfinite
  values, unknown units, extra fields and oversized inputs. CLI stdin strips
  one terminal newline; duplicate flags and explicit virtual overrides fail
  with exit 1 and a fixed message that does not echo input or the key.
- Indications convert through existing mass units, then subtract the declared
  100000 mg assigned load to obtain observed error. For example, 100.0002 g
  becomes +0.2 mg. Sub-resolution indications are rejected, never rounded into
  plausible BAL-01 readings. Known failed, suspect, expired or lapsed REF-B
  records refuse the proposal; existing notebook validation rejects circular
  traceability. Missing reference expiry is disclosed without inventing an
  interval. U 0.1 mg, k 2, limits -0.5/+0.5 mg and point 100000 mg remain an
  explicit fictional screening spec, also when parsing a recorded line.
- The agent reloads the notebook and compares the complete in-memory snapshot
  before using the reading. Drift asks for another reading and a new challenge.
  Each failed calibration gets real before/after engine counts, full assumptions
  and a count of rows whose coverage intervals actually shrink. The preview is
  marked **not saved**; it never promises fewer indeterminate rows.
- Verified instrument issue ids come from the authenticated notebook mapping.
  The agent rechecks the target's project/record, registration and cancellation,
  then PUTs `asfound-check-proposal` and adds `asfound-check-proposed` using the
  app token. The property contains exactly
  `{instrumentId, referenceId, at, value, source, U, k, lower, upper, point}`.
  Disabled write-back and read-only Space Instructions return the preview with
  no property/label writes. Authoritative `asfound`, notebook exports and checks
  are untouched; there is no evidence-comment POST.
- Property or label failure is reported as failure, with any partial property
  explicitly unaccepted. A fresh task/reading retries the PUT and idempotent
  label addition. The agent never accepts the proposal. Forge acceptance with
  fresh Edit permission, authoritative storage and rerun belong to lane A.
- Readings, proposals, challenges and previews remain memory-only. The existing
  durable whitelist is unchanged. Assigned tasks and chats recover after restart
  with reloaded evidence and fresh input; old challenges cannot be reused.
  SQLite-byte and logger assertions confirm check data is absent at rest/logs.

## Failing-first evidence and local gates

The initial six integration tests all failed against the original implementation:
the task completed with the calibration-only response. Review reproduced and
fixed chat restart misrouting, four known bad-reference statuses and an
indication finer than the declared 0.1 mg resolution. CLI duplicate flags and
empty virtual `--line` also failed first before correction. Every original test
is retained; none was skipped, deleted or weakened. **32 new tests** cover the
bridge and executor boundaries. Independent final review cleared the entire
scoped diff and independently reran all 32 with no failures or skips.

Node **24.22.3**, TypeScript **5.9.3**. The unchanged complete remote and Forge/UI
test globs ran in parallel local shards (`--test-shard=1/2` and `2/2`, with one
test file at a time in each shard). Final results:

| Gate                                                                | Result                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Remote suites                                                       | **246 + 185 = 431 passed**; baseline 399                           |
| Forge/UI suites                                                     | **309 + 168 = 477 passed**, unchanged                              |
| Failed / cancelled / skipped / todo                                 | **0 / 0 / 0 / 0**                                                  |
| Both TypeScript checks and standalone CLI type check                | Passed                                                             |
| Forge NodeBundler / Vite / admin builds and generated source hashes | Passed                                                             |
| Three-policy SQL-backed Forge/remote parity                         | Passed in full suites                                              |
| Offline manifest/schema/client linters                              | **16 linters, 42 transport calls, 0 outbound requests**            |
| NOTICE                                                              | **132 remote + 143 Forge + 3 browser helpers; 125 retained texts** |
| Local simulation                                                    | **12 PASS checks**, then `all checks passed`                       |
| Prettier **3.8.3** and `git diff --check`                           | Passed on changed source/new documents and this appendix           |

The first offline manifest attempt correctly refused missing generated files in
this fresh worktree; it passed after the local build generated them. Formatting
exposed an unstable method-chain layout in the new test; a local variable made
formatting stable. Running the new restart tests from the repository root also
exposed scratch paths relative to the working directory; module-relative paths
fixed that failure and all 32 focused tests passed from the root as well.
No gate was bypassed. Simulation ran only fictional local APIs
with `SIM_TARGET` removed and an isolated ignored log. This run's verification
logs are removed before commit. No scope, dependency, manifest, Forge, engine,
UI or workflow implementation change was made.

## Unverified and owner-only

**forge lint deferred**. No push, cloud lint, login, deployment, live test,
tenant/VPS request or Marketplace action occurred. Actual hardware capture,
physical acquisition, production shared-key provisioning, A2A delivery through
Jira and property/label behavior on a real site remain unverified. The bridge
requires an authenticated follow-up carrying its printed envelope; it does not
send readings autonomously. Real metrology specifications and the R10 wording
remain subject to G3. A current check can leave a verdict indeterminate even
when its interval narrows. Raw Jira property writers have no atomic cross-system
comparison here; lane A must revalidate current evidence and permission when a
person accepts a proposal. R10 A/B/C and later steps are outside this commit.

# R10-D: review fixes

The single P1 in `../codex-runs/r/R10-D-review.md` is confirmed and fixed;
no finding was rejected. Review design commits `408e13e` and `eff993e` precede
the implementation. Final implementation commit subject: `R10-D: review fixes`,
with **forge lint deferred** in its body.

## Calibrated reference and uncertainty

- The agent selects the unique latest direct, unadjusted REF-B calibration at
  or before the reading time. Error is indication minus (nominal plus recorded
  material-standard deviation). Passing calibration deviations remain nonzero.
  Reference id, certificate id/date, calibrated load, deviation, U/k and the
  stability assumption to the reading time appear in the proposal source.
- The earlier implementation's fixed total U 0.1 mg was unsupported. The
  corrected fictional specification declares indication-side expanded U 0.1 mg
  at k=2, including display resolution, and independent reference uncertainty.
  Total U is `2 * hypot(0.1 / 2, reference U / reference k)` at k=2. This changes
  the default proposal U to **0.1414213562 mg**; it is a simulation/screening
  budget, not evidence that a physical balance meets those specifications.
- Total U above **0.5 mg**, the declared fictional screening capability ceiling
  equal to the error-limit halfwidth, refuses before any preview, property or
  label write. The review's +0.4 mg reference deviation and 100.0004 g indication
  would give zero corrected error, but reference U=2 mg at k=2 gives combined
  U **2.0024984395 mg**; the task now fails without any narrowed-interval claim.
- Linked/adjusted references, simultaneous latest calibrations, future reference
  calibrations and reference checks at/after the selected calibration refuse
  because this path cannot resolve their state. The notebook schema requires
  parent links and as-left values for adjusted certificates; those states are
  not treated as unadjusted root certificates. Status, expiry, traceability,
  challenge, replay, permission and privacy boundaries remain intact.
- On the existing sample, virtual indication 100000 mg now gives **-0.03 mg**
  observed error, and recorded 100.0002 g gives **+0.17 mg**, because REF-B is
  calibrated at 100000.03 mg. Two old nominal-only assertions now require that
  corrected arithmetic and the combined U. No shared engine, sample, scope,
  dependency, manifest, Forge, UI or authoritative acceptance code changed.

## Failing-first evidence and local gates

The exact reported P1 ran red before production code changed: the original
agent completed, wrote the under-budget proposal and reported narrowed
intervals; the new regression requires failure and zero writes/previews.
Positive/negative deviation, unequal coverage factors, latest-certificate
selection and unresolved-history cases also ran red before the fix. Ten new
lifecycle tests cover these boundaries; all original tests remain present.
Initial adjusted-root and missing-k test fixtures were corrected after the
notebook schema refused them, rather than weakening that schema.

Node **24.22.3**, TypeScript **5.9.3**. Full unchanged test globs ran as parallel
local shards with `--test-concurrency=1`, `--test-shard=1/2` and `2/2`:

| Gate                                                        | Result                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------ |
| Remote suites                                               | **256 + 185 = 441 passed** (previously 431)                        |
| Forge/UI suites                                             | **309 + 168 = 477 passed**, unchanged                              |
| Failed / cancelled / skipped / todo                         | **0 / 0 / 0 / 0**                                                  |
| Focused bench lifecycle/parser/auth/CLI tests               | **42 passed**                                                      |
| Remote/Forge TypeScript and standalone CLI type check       | Passed                                                             |
| Forge NodeBundler / Vite / admin build and generated hashes | Passed                                                             |
| Three-policy SQL-backed Forge/remote parity                 | Passed in full suites                                              |
| Offline manifest/schema/client linters                      | **16 linters, 42 transport calls, 0 outbound requests**            |
| `node scripts/check-notice.mjs`                             | **132 remote + 143 Forge + 3 browser helpers; 125 retained texts** |
| Local simulation                                            | **12 PASS checks**, then `all checks passed`                       |
| Prettier **3.8.3** and `git diff --check`                   | Passed                                                             |

Simulation removed `SIM_TARGET` and used fictional local APIs and an isolated
ignored log. Verification logs are removed before commit. No test was skipped,
deleted or bypassed. The notice checker ran explicitly alongside the other
local gates. Independent final review: **PASS, no blocking correctness or
security findings**; its separate focused rerun passed all **42** tests.
Five independent in-memory probes also passed: U exactly 0.5 mg accepted,
larger U refused, an older reference check accepted, a same-time reference check
refused, and a healthy linked reference refused. The design note's original
specification now reflects the correction, resolving the review's doc comment.

## Unverified and owner-only

**forge lint deferred**. No push, cloud lint, login, deployment, live test,
tenant/VPS request or Marketplace action occurred. Protected documentation was
untouched. Actual hardware, real uncertainty budgets, production key setup,
real Jira delivery/writes and G3 technical review remain owner-only. Broader
reference histories need a resolved calibration state before this screening
path can use them; refusal does not establish that the reference is faulty.

## R11 lane A: read-only agent tools and Jira-only MCP server

Implementation commit **35bdbf7** on `codex/r11-a-candidate` (branched at
ec4b3ea, the same commit as `codex/m2-m3`), after the design note
`docs/r11-a.md`.

- `forge/src/read-auth.ts`: `trustedSite` and the Lab read checks (configured
  project, Browse, every mapped item, snapshot recheck) moved out of
  `labHandler`, which now calls the shared helper. The UI keeps its extension
  and project checks; `lab-resolver` tests pass unchanged.
- `forge/src/actions.ts`: `check_fit_for_use`, `run_lookback`,
  `list_suspect_results` (pages of 100, bound to the evidence hash) and
  `explain_verdict` (one measurement or lot; for a lot, the recorded hold and
  second-person approval requirement). Strict inputs; nothing is saved, posted
  or released.
- `forge/src/mcp.ts`: handler adapter. Identity and site come only from the
  function context (`principal.accountId`, a Jira `installContext`); the
  payload's `context` is discarded. Jira is read as the invoking user through
  a GET-only transport; SQL through `Database.readOnly()`.
- `forge/manifest.yml`: four `action` modules (`actionVerb: GET`), four
  functions and one `rovo:mcp` server listing exactly those tools. No new
  scope; `app.id`, `asfound-balance` and `a2a-json-rpc` unchanged. Optional
  `rovo:agent` / `rovo:skill` certificate intake was not built.

### `app.rovo` is not in the manifest

No manifest schema we could check has `app.rovo`. The installed CLI 14.2.0
(`@forge/manifest` 13.7.0) rejects it in local lint as an additional property.
The repo's 13.9.1 schema, read directly, has no such property. The published
13.10.0 (`latest`), 13.11.0-next.4 (`next`) and
13.10.0-next.3-experimental-f9cb552 (`experimental`) schemas were read only
partly, through their `AppSchema` property list, which has no `rovo`. Adding it
fails `npm run check:manifest`, and the validator was not weakened. Owner, at
G4: try the block below in cloud `forge lint`. Add it only if lint passes, and
add a matching assertion to `test/mcp.test.ts`.

**Unverified until cloud lint passes at G4.** No primary source is cited for
the `tag`/`description`/`keywords` shape below or for an enforcement date
(earlier drafts said 5 Jan 2027). Both were not checked here: the hard rules
forbid network calls to Atlassian sites from this build.

```yaml
app:
  rovo:
    tag: asfound
    description: Read calibration fitness, look-back evidence and suspect measurement results in Jira.
    keywords:
      - calibration
      - lookback
      - metrology
```

### Failing-first evidence

The tools and tests came from an interrupted build. Before commit, each guard
was broken in turn and the suite run against it:

| Mutation                                   | Result                |
| ------------------------------------------ | --------------------- |
| Browse permission check removed            | 6 tests red           |
| GET-only Jira transport removed            | 1 red                 |
| Stale evidence-hash check removed          | 2 red                 |
| Snapshot item recheck reduced to new items | 1 red (superseded)    |
| Jira `installContext` check removed        | **0 red** (gap found) |

The last gap was closed with a new test: a single installed site never stands
in for a missing or Confluence function installation. It ran red against the
mutation and passes on the real code.

### Gates

| Gate                            | Result                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| Forge `npm run build`           | Passed                                                                               |
| Forge `npm run check:manifest`  | Passed; 16 linters, 45 transport calls, 0 outbound; self-check covers all 9 handlers |
| Forge `npm test`                | **631 passed** (previously 613; 18 new), 0 failed or skipped                         |
| Remote `npm test`               | **480 passed**, 0 failed or skipped                                                  |
| `node scripts/check-notice.mjs` | Passed                                                                               |

### Review P3 fixes

- Each tool call now reads every mapped Jira issue once: the snapshot reuses
  the issues the read check just verified (same project, Browse, every mapped
  item, mapped Calibration), and only items new to the snapshot are read and
  checked again. A new test counts the GETs in both record modes (one per
  mapped issue plus one permission call); it ran red on the old code.
  Changed behaviour: a status change between the read check and the snapshot
  is no longer seen by that call. Fitness and its snapshot now come from one
  consistent read, and the next call sees the change. The fitness test was
  retargeted to assert exactly that, which supersedes the mutation row above.
- The read-only SQL view also refuses any `;` and `FOR UPDATE`, `FOR SHARE`
  and `LOCK IN SHARE MODE` before the adapter runs. No internal SQL uses them.
  The new test ran red first.
- The manifest test asserts each action's `handler` string names its exported
  function.
- Gates: Forge build, `check:manifest` and `npm test` (634 passed, 0 failed or
  skipped), remote `npm test` (497 passed) and `check-notice` all passed.

### Removal if G4 fails

`git revert 35bdbf7` removes every R11 module, the manifest entries and their
tests, and restores the previous `labHandler` code. This report and the design
note stay. If later `index.ts` edits make the revert conflict, remove by hand
in one commit: delete `forge/src/actions.ts`, `forge/src/mcp.ts` and
`forge/test/mcp.test.ts`; delete the `rovo:mcp` and `action` blocks and the
four `lab-agent-*` functions from `manifest.yml`; delete the agent wiring block
after `labHandler` in `index.ts` and its two imports. `read-auth.ts` can stay.

### Unverified (G4, owner only)

**forge lint deferred.** Not verified locally: cloud lint of the `action` and
`rovo:mcp` blocks; the runtime `(payload, context)` shape for action and MCP
calls; whether `api.asUser()` works there; and the outside-client
held-release refusal. No push, deploy, login, live test or VPS/Marketplace
action occurred.

# R11 lane B: figures checked against engine output

Design [r11-b.md](r11-b.md) was committed before code in **0c33da4**.
Scope is agreed-plan section 3 R11 B, with section 7 taking precedence.
Implementation commit subject:
**`R11 lane B: verify report figures and document agent use; forge lint deferred`**.

## Verified behavior

- Added pure `verifyFigures(report: LookBackReport, draft: unknown)` in
  `shared/verify-figures.ts`. A strict hash/policy-bound envelope identifies
  each numerical claim by its engine meaning. Five overall verdict categories
  stay separate from the three per-model categories. Totals cover report rows,
  all reported lots, shipped flagged customer groups, flagged unshipped lots
  and distinct exposed instruments, never overlapping exposure-entry totals.
- Recorded measurement values, limits, expanded U, dimensionless k and guarded
  rule bands are selectable, as are individual endpoints of bias, corrected,
  interval and combined expanded-U ranges under each onset model. Exact unit
  strings are required; k uses `1`. A simple rule has no guard-band claim.
- Raw numbers compare exactly. Dimensional scalars can explicitly request
  0 through 12 decimal places, compared to the same `Number(toFixed(...))`
  display value without epsilon. Counts and k cannot request rounding. No
  engine arithmetic, verdict, sample data, default selection or renderer changed.
- Missing/extra keys, invalid selectors, nonfinite values, wrong units,
  unknown/unreported rows, sparse lists and stale context withhold the success
  statement. Duplicate selector identity ignores the claimed value, unit and
  precision; repetition cannot increase N. `checked` reports successful unique
  scalar matches, while `statement` exists only for a nonempty list where every
  claim passes. Indexed diagnostics do not echo arbitrary draft content.
- Added [SKILL.md](SKILL.md) with the verified pure API, exact claim schema and
  a runnable fictional three-figure example. Instructions require fresh
  authorized output, policy/hash/assumptions, explicit hypothetical provenance,
  and "computed evidence; disposition by a qualified person". They distinguish
  planned actions from installed tools and numerical agreement from disposition.

## Failing-first evidence and local gates

The tests preceded implementation: TypeScript first failed with
`TS2307: Cannot find module '../../shared/verify-figures.ts' or its corresponding type declarations.`
The first 16 new cases passed after implementation. A further sparse-array
regression then failed with `true !== false`: an inherited numeric array entry
could fill a missing own claim. Requiring an own array element fixes that case.
The complete engine file now passes **137/137**, previously **120/120**.
All 17 additions retain every original test/assertion unchanged.

Node **24.22.3**, both installed TypeScript versions **5.9.3**. Checkpoint-7
local gates ran against the final code in parallel shards using the unchanged
complete test globs, `--test-concurrency=1`, and `--test-shard=1/2` and `2/2`:

| Gate                                                | Result                                                                                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Remote suites                                       | **312 + 185 = 497 passed**, baseline **480**                                                                                                                       |
| Forge/UI suites                                     | **251 + 362 = 613 passed**, unchanged                                                                                                                              |
| Failed / cancelled / skipped / todo                 | **0 / 0 / 0 / 0**                                                                                                                                                  |
| Remote and Forge TypeScript checks                  | Passed                                                                                                                                                             |
| Forge NodeBundler / Vite / admin builds             | Passed; bundler **7.3.0**, Vite **8.4.1**                                                                                                                          |
| Generated shared/backend source hashes              | Passed, including the new verifier's source map                                                                                                                    |
| Three-policy SQL-backed shared-engine parity        | Passed in full suites                                                                                                                                              |
| Verifier parity across remote and Forge compilation | **9 reports / 13,326 scalar matches** in [forge/test/verify-figures.test.ts](../forge/test/verify-figures.test.ts); stale/duplicate/mismatched requests also agree |
| Actual code example extracted from `docs/SKILL.md`  | Passed; **3 figures checked against engine output**                                                                                                                |
| Offline manifest/schema/client linters              | **16 linters, 45 transport calls, 0 outbound requests, 5 missing-export self-checks**                                                                              |
| `node scripts/check-notice.mjs`                     | **132 remote + 143 Forge runtime entries + 3 browser helpers; 125 retained texts**                                                                                 |
| Local simulation                                    | **12 PASS checks**, then `all checks passed`                                                                                                                       |
| Prettier **3.8.3** and `git diff --check`           | Passed                                                                                                                                                             |

The simulation explicitly removed `SIM_TARGET`, used fictional loopback APIs,
and wrote only this lane's isolated ignored simulation log. No browser or UI
code changed, so no new visual captures were required. No test was skipped,
deleted, weakened or bypassed. No dependency, scope or manifest change.

Independent final review **PASS**, with no blocking correctness, security,
numerical-honesty or scope findings. Its separate run passes **137 engine
tests**, both TypeScript checks and `git diff --check`; source/remote/Forge
parity passes **9 reports / 13,155 scalar claims**, including guarded bands,
precision, duplicate handling and zero-row/nonzero-exposure totals. That larger
claim count includes guard bands omitted from the main parity probe. This lane's
isolated simulation log was removed after verifying its resolved path stayed
inside the current worktree. No temporary script or verification folder was
created; pre-existing artifacts remain untouched.

## Unverified and owner-only

The helper requires a trusted report: it does not authenticate or recompute the
report hash, check notebook freshness itself, parse prose, establish completeness
of a declared claim list, or verify verdict text, dates, citations or metrology.
Failure-level physical quantities have no report unit and are outside its
schema; ranking counts are also outside this selector set. These limits are
explicit in the agent instructions. Correct numbers alone authorize no release,
check acceptance, posting or notice delivery.

Lane A's shared read-auth helper and action/MCP transport integration, public
SKILL location, G3 technical review and G4 fresh-site acceptance remain outside
this lane. This commit adds no transport or installed tool and makes no live
readiness claim. **forge lint deferred.** No cloud lint, login, deployment,
push, live test, tenant/VPS request or Marketplace action occurred. Protected
documents and all other lanes remain untouched.

## R12 item 5: real serial balance (optional)

Design note `docs/r12-serial.md` was committed before code. The code commit
adds an opt-in serial transport to `bench-bridge/` (`serial.ts`, `run.ts`
flags, `serial.test.ts`, its own pinned `package.json`/`package-lock.json`)
and one line in `remote/test/bench.test.ts` so existing CLI tests ignore an
inherited `BENCH_BRIDGE_SERIAL`. `remote/src`, Forge, the manifest, scopes,
both app lockfiles and `NOTICE` are unchanged. forge lint deferred.

- Virtual stays the default. `--serial <port>` or `BENCH_BRIDGE_SERIAL` opts
  in; ports are allowlisted (`COM1`-`COM255`, `/dev/tty{USB,ACM,S}<n>`) and
  baud, data bits, parity, stop bits, handshake and timeout are enumerated,
  defaulting to 9600 8N1, no flow control, 5 s.
- MT-SICS sends `S\r\n` and accepts only a stable `S S` reply parsed by the
  existing `parseWeightLine`; generic listens, skips `US,` lines and needs
  a stable `ST,` line. Unstable, overload, error and garbage replies, timeouts,
  `end`/`close`/`error` disconnects and over-long lines are refused with no
  retry; the port is destroyed on every path. The reading is stamped with its
  arrival time and signed by the unchanged `signBenchReading`.
- The driver is imported dynamically only in the serial branch, so the virtual
  path and every test run without `bench-bridge/node_modules` (verified by
  moving it aside: 15/15 pass).

**Dependencies** (bridge only, exact pins, lockfile committed; all MIT):
`@serialport/stream` 13.0.0, `@serialport/bindings-cpp` 13.0.0, and
transitively `@serialport/bindings-interface` 1.2.2,
`@serialport/parser-readline` 12.0.0, `@serialport/parser-delimiter` 12.0.0,
`debug` 4.4.0, `ms` 2.1.3, `node-addon-api` 8.3.0, `node-gyp-build` 4.8.4.
All are in `check-notice.mjs`'s allowed set, but that script covers only
`remote` and `forge`, so `NOTICE` excludes the bridge; ship the packages' own
licence files if the bridge is distributed. The native binding loads from the
package's N-API prebuilds (win32/linux/darwin); its install script was not run.

**Failing-first.** `serial.test.ts` failed before `serial.ts` existed. Nine
mutations of the transport (no `US,` skip, 10x timeout, no length cap, no
`end`/`close`/`error` handler, no `S` request, no CR strip, no destroy) each
fail or cancel tests; one redundant write-callback branch whose mutation no
test caught was removed (a failed write already emits `error`).

| Gate                                                    | Result                                          |
| ------------------------------------------------------- | ----------------------------------------------- |
| Remote `npm test`                                       | **480 passed**, 0 failed/cancelled/skipped      |
| Bench-bridge `npm test`                                 | **15 passed**, with and without `node_modules`  |
| Forge `npm run build` then `npm test`                   | **613 passed**, 0 failed/cancelled/skipped      |
| `node scripts/check-notice.mjs`                         | Passed, `NOTICE` unchanged                      |
| Strict `tsc --noEmit` on `bench-bridge/*.ts`            | Passed                                          |
| Driver smoke: open missing `COM254` through the binding | Refused by the OS ("File not found"), no output |
| Prettier **3.8.3** and `git diff --check`               | Passed                                          |

**Unverified and owner-only.** No balance was connected: real open/read/close
behaviour on Windows and Linux, the instrument's actual interface defaults and
handshake, and reply framing on real hardware remain unproven. Per plan R12,
prove it on a fresh setup by Sun 13 Dec or remove it.

**Removal.** `git revert <code-commit>` (subject `R12 serial balance: opt-in
serial transport for the bench bridge`) removes the transport, its tests,
dependencies, USAGE section, the test-helper line and this section in one
commit; optionally also revert the design-note commit. Then delete the
untracked `bench-bridge/node_modules`. The virtual and captured-line bridge
returns exactly to its R10 lane D state.

## R12-5: review fixes

All five findings of the independent review were real and are fixed in
`R12-5: review fixes; forge lint deferred`. Each fix had a failing test first
(6 of 20 bench-bridge tests failed before the code change; the licence check
failed as "NOTICE is stale" before regeneration).

- **P1, port never closed.** Confirmed: `@serialport/stream` 13.0.0 has no
  `_destroy`; only `close()` calls `binding.close`. The transport now takes a
  `SerialPort` (Duplex plus `flush`/`close`) and every outcome calls
  `close()` then `destroy()`. A fake-port test records exactly one `close` after
  success, refusal, timeout and disconnect.
- **P2, stale reading.** The port is flushed before listening; input already
  buffered in the stream is discarded; only then is `S` sent. Generic mode
  drops the first line after the flush. A flush failure refuses without
  sending. Tests cover a stale MT-SICS line, a stale generic line and a failed
  flush. Residual: a balance left in continuous MT-SICS auto-print (`SIR`)
  could still send a fresh unsolicited `S S` line just before the reply; the
  bridge does not reset the balance.
- **P2, licences.** `scripts/check-notice.mjs` now also covers
  `bench-bridge/package-lock.json`. `NOTICE` was regenerated: 132 remote + 143
  Forge + 9 bench-bridge entries, 129 retained texts. `bench-bridge/package.json`
  declares `UNLICENSED` like the app manifests. This supersedes the earlier
  "NOTICE excludes the bridge" statement. The notice check now needs
  `bench-bridge/node_modules` installed (`npm ci` there), like remote and forge.
- **P3.** Challenge and IDs are validated before the device is opened
  (`serialReading` takes an opener; a test asserts it is never called). An empty
  `BENCH_BRIDGE_SERIAL` is treated as unset (CLI test signs the virtual
  reading). The missing-port test now calls the installed driver directly and
  asserts the OS refusal (`Opening COM254: File not found` on Windows), never
  a module-load failure; bench-bridge tests therefore need its `npm ci`.

Four mutations (destroy without close, no stale-buffer drain, no generic
first-line drop, ignored flush error) are each caught.

| Gate                                         | Result                           |
| -------------------------------------------- | -------------------------------- |
| Remote `npm test`                            | **480 passed**, 0 failed/skipped |
| Bench-bridge `npm test`                      | **20 passed**, 0 failed/skipped  |
| Forge `npm run build` then `npm test`        | **613 passed**, 0 failed/skipped |
| `node scripts/check-notice.mjs`              | Passed (129 retained texts)      |
| Strict `tsc --noEmit` on `bench-bridge/*.ts` | Passed                           |
| Prettier **3.8.3** and `git diff --check`    | Passed                           |

Hardware remains unverified. **Removal** is now `git revert` of this commit,
then of `9ea4cc2`, optionally also of `8680350`, and deleting
`bench-bridge/node_modules`. Reverting this commit also restores
`check-notice.mjs` and `NOTICE`.

# R12 lane D: A2UI cards (optional item 3)

Historical checkpoint. K2 removed this feature. The current connector uses typed text replies. See the [release manifest status](release/manifest-truth.md).

Design note: `docs/r12-a2ui.md`, committed before code. Sources: the A2UI
v0.9 extension spec (`a2ui-project/a2ui`), Atlassian's
`explore-forge-remote-agent` at `5bddc12` and the `@atlaskit/a2ui-catalog`
2.9.0 Jira catalog. Where the spec and the starter differ, the starter's
wire shape is used (one `application/json+a2ui` data part per message).

## Verified behavior

- Cards are offered only when the request declares A2UI: the `A2A-Extensions`
  (or `X-A2A-Extensions`) header, or `a2uiClientCapabilities` listing
  `com.atlassian.agentic-jira/v0_9/v1`. They are evaluated per turn and never
  stored. Capabilities without that catalog mean plain text only.
- Every question keeps its full text as part 0. A `ToolApproval` card covers
  the look-back, the Space Instructions confirmation, the measurement check and
  the sample-lab reset. A `MultipleChoice` card covers the bench check
  (virtual or stop), replace/add/stop, the instrument and the clause.
- A click maps to the typed answer and takes the existing path. A valid action
  for the open surface wins over accompanying text and is matched on the
  surface id, not the media tag; otherwise typed text is used. A stale surface,
  an unknown event or an unoffered value answers nothing, and a tagged click
  that matches nothing re-asks the open question. `invocationData` skips A2UI
  parts. The agent card advertises the extension with `required: false`.
- No dependency, scope, manifest, persistent field or log field was added.

## Failing-first evidence and local gates

`remote/test/a2ui.test.ts` (15 tests): 12 ran red before the code (10 failed;
the two plain-text fallback tests passed, as intended). The review's
precedence test failed before its fix; its re-ask test already passed in that
phase and now guards it; a clause-card test was added after the code. Remote
suite **495 passed**; Forge `npm run build` then `npm test` **613 passed**;
failed, cancelled, skipped and todo all 0. `node scripts/check-notice.mjs`
passed (132 remote + 143 Forge + 3 browser helpers; 125 retained texts).
Changed source, test and note files pass Prettier 3.10.2 (run via `npx`;
earlier lanes used 3.8.3); `docs/r-report.md` already failed that check at
base. `git diff --check` passed. No test was skipped or deleted.

## R12-3: review fixes

- P2 (real): a click that matches no open card now answers nothing even when
  it carries label text, so a stale "Replace the earlier record" or old
  instrument click re-asks instead of answering a question the user never saw.
  A part counts as a click when it has an A2UI media type or an `action`.
- P3 (real): `X-A2A-Extensions` in the request's `params.metadata` now also
  declares A2UI. `invocationData` skips untagged parts carrying an `action`,
  so `confirmedBy` keeps the real invocation's account.
- P3 media type: already handled. Input accepts both `application/json+a2ui`
  (starter) and `application/a2ui+json` (spec); output stays the starter's.
- Three failing-first tests, all red before the fix. `a2ui.test.ts` 18 tests.
  Remote **498 passed**, Forge **613 passed**, 0 failed or skipped; the notice
  check passed. The removal range below is unchanged and still covers this
  commit.

## Removal in one commit

On branch `r12-a2ui`: `git revert --no-commit f93f16d..r12-a2ui && git commit`
reverts every commit after the design note, newest first, as one commit; after
a merge, use the lane tip's hash in place of `r12-a2ui`. Checked in a scratch
clone: it applies cleanly and leaves only `docs/r12-a2ui.md` changed against
`724cc5a`. The structural path is the same: delete `remote/src/a2ui.ts` and
`remote/test/a2ui.test.ts`, then drop the `./a2ui.js` import and its uses in
`remote/src/agent.ts` (the `a2ui`/`card` session fields, `cardFor`, three
lines in `setStatus`, the answer and re-ask lines, the `invocationData`
filter), `remote/src/server.ts` (the card extension) and this section.

## Unverified and owner-only

**forge lint deferred.** The starter says Jira needs the extension declared on
the connector in `forge/manifest.yml` (lane A's file, unchanged here). Until
the owner adds it, lints and deploys, Jira sends no declaration and the cards
stay dormant. What Jira sends on a click is not shown by any source read; the
parser follows the spec's `action` message. Rendering on non-EAP sites is
unproven. The activation echo header is tested on `SendMessage` only, not on
streaming. No push, deployment, login, live test, VPS or Marketplace action
took place.

# R12 item 1, lanes A and C: graph onset candidates

Design: [docs/r12-graph.md](r12-graph.md) (commit `8916e9b`, before code).
Implementation: one commit, `bfbb7d1`, including the manifest scope.

## Verified behavior

- The Custom UI reads the curated `jiraWorkItemHierarchy` query
  (`LINKED`, `BLOCKS`, `BLOCKED_BY`; parent and child excluded after review) through
  `@forge/bridge` 7.4.0 `requestTeamworkGraph(query, variables)`, as the
  current user, from the standard's ARI, 25 a page, at most 8 pages. Only
  numeric `issueId` values are taken from the graph.
- The Jira-link context request is unchanged and shows first. Graph ids go
  back to `onsetCandidates` as `graphIssueIds` (at most 200, unique, numeric;
  anything else is refused). Each is read through the invoking user's Jira
  access under the R10 rules (configured space, not a lab record, suspect
  window, event/due/created dating). Candidates are deduplicated by issue key
  and carry `source: "jira-link" | "teamwork-graph"`.
- Graph errors, partial data, malformed replies or a missing cloud id keep the
  Jira-link candidates. When the Jira-link read succeeds, the panel shows
  "The investigation is complete using Jira links. Teamwork Graph adds
  hierarchy context when available." A failed merged request retains the
  Jira-link candidates and shows the separate message below in P2-1. A
  successful Graph read reports any additional candidates and notes that
  Graph can omit items. No page-owner, user or Confluence query; no egress.

## Scope changes

- `read:graph:issue:jira`: the only object type the query starts from and
  returns (Teamwork Graph scopes page). Installing needs an organisation admin;
  existing installs must consent again (a major version).

## Dependencies

None added. `@forge/bridge` 7.4.0 was already pinned.

## Failing-first evidence and local gates

The 9 new tests (service merge/dedupe/source, resolver bounds, three `graph.ts`
cases, four UI cases) failed to compile before the implementation (missing
`graph.ts`, `source`, `graph` client member, fifth service parameter). One
existing UI fixture gained `source: "jira-link"` on its candidates.

| Gate                            | Result                                          |
| ------------------------------- | ----------------------------------------------- |
| Forge `npm run build`           | Passed                                          |
| Forge `npm run check:manifest`  | Passed; 45 transport calls, 0 outbound requests |
| Forge `npm test`                | **641/641** (baseline 632), 0 skipped           |
| Remote `npm test`               | **497/497** (baseline 497), 0 skipped           |
| `node scripts/check-notice.mjs` | Passed                                          |
| Prettier and `git diff --check` | Passed on changed files                         |

## Review fixes (R12-1, verdict FIX)

Failing tests first (Forge **643/643**, remote **497/497**, 0 skipped; build,
manifest check, NOTICE, prettier and `git diff --check` pass).

- P2-1: total item reads capped at 200 (graph-only items fill what the links
  leave); graph-only reads run 10 at a time. A merged-request failure now says
  "Teamwork Graph items could not be checked; Jira links only." Tested with a
  read count, peak concurrency and a time budget.
- P2-2: a graph-only item returning 403 or 404 is skipped and counted
  (`graphSkipped`, which also counts items over the cap); the line reads
  "Teamwork Graph added N; M graph items not checked; ...". Other errors still
  fail safe to the Jira-link list.
- P3: the status line shows whenever the graph was attempted, even with zero
  candidates. The query uses link relations only (`LINKED`, `BLOCKS`,
  `BLOCKED_BY`), matching R10's "linked to the failed standard".
- P2-3, accepted without code change: `read:graph:issue:jira` makes every
  install need an organisation admin and existing installs re-consent. Keeping
  it is the owner's call at the fresh-site proof; removal is the revert below.

No finding rejected.

## Removal

`git revert <review-fix commit> bfbb7d1` (newest first) removes the scope,
`forge/ui/src/graph.ts`, the client member, the merge path and its tests, and
restores R10 behavior exactly. The design note and this section may stay as
history.

## Unverified and owner-only

Not proven live: that `LINKED` returns the seeded event links on a demo site
(a live thread reports seeded demo data missing from the graph), the org-admin
install, and the re-consent. Linked plus graph-only reads stay at 200 items,
graph-only ones 10 at a time; real Jira latency on a dense standard is
unmeasured. Preview API: may
change with one month's notice. **forge lint deferred.** No cloud lint, login,
deployment, push, live test, VPS or Marketplace action.

# R12 item 6: thermal sample selectable at Create (lanes B and A)

Design [r12-thermal.md](r12-thermal.md) was committed before code in
**181f6cb**. Implementation commit subject:
**`R12 item 6: thermal sample selectable at Create; forge lint deferred`** (e5a9ab1).
The metrology review has not happened: mass (`mass-v2`) stays the default and
thermal is offered as "Sterilisation temperature chain (°C), unreviewed
sample". Nothing claims a review.

## Verified behavior

- Create takes the admin's choice (`{ sample }`, strict allowlist, absent
  means the default). A default-constructed service seeds thermal end to end
  in both record modes: 13 records, 25 rows, two checks, two dated event items
  on REF-PRT, one published anchor, step counts 21/4/0, linear 21/1/3 after a
  settings save.
- Every other path resolves the site's sample from its stored records
  (`sampleOf`): notebook publication, look-back, panel, what-if, onset
  candidates, admin bootstrap, `runLookBack` and Self-test. A second default
  instance (standing in for the read-only and agent services) reads a thermal
  site; its candidates are exactly the two events, and pinning onset at the
  2 September deviation moves AC2-03 to "still conforms" (preview not saved).
- No collision: thermal shares no record identity, identity label, row, check,
  lot, event or failure id with either mass sample (tested). Event labels and
  the SQL event ledger are keyed by the standard's own issue id.
- Mixing is refused both ways with nothing written. After a run and a held,
  second-person-signed lot, Reset clears either sample with no Jira item and
  no residue in the test notebook (records, rows, checks, runs, results,
  containment, event ledger, evidence inputs and confirmers); the other
  sample then creates with its counts.
  A lost thermal create blocks Reset until Create with thermal recovers it.
  R9's flip tests (a v3 build resetting a v2 site) are unchanged and pass.
- Create with no choice still seeds mass-v2 with its existing counts and hash.
- Self-test passes on a thermal site in both record modes and probes thermal's
  failed calibration.
- `jira.ts` accepts any sample instrument record as the event anchor (REF-PRT
  is `instrument` kind; changing it would flip the engine's sign convention).
- Admin page: a Sample select outside the settings form, preselected with the
  default, showing and locked to the site's sample while records exist.

## Switching the default and removal

- **Default:** `shared/sample-lab.ts`, the line
  `export const DEFAULT_SAMPLE_ID: SampleId = "mass-v2";`. Setting it to
  `"thermal"` makes thermal the default and only offered sample; adding
  `"mass-v2"` to `OPTIONAL_SAMPLES` on the next line keeps mass on offer.
  Probe (run, then restored): with `"thermal"` both projects compile,
  but **141 of 645 Forge tests fail** (remote tests not run). They rely on the
  default being mass (`SAMPLE_FAILURE_ID`, `sampleRecords()`, BAL-01 and
  REF-100G fixtures). The code switch is one line; the flip commit must also
  pin those fixtures to `SAMPLES["mass-v2"]` explicitly. R9's planned v3
  flip now edits `DEFAULT_SAMPLE_ID`; `r9-b.md` still names `DEFAULT_SAMPLE`.
  A seeded site keeps its own sample across any flip until Reset.
- **Review label:** the `name` line of `SAMPLES.thermal` in the same file.
- **Removal (supported, one line):** set
  `export const OPTIONAL_SAMPLES: readonly SampleId[] = [];` in
  `shared/sample-lab.ts`. Create then offers mass only and refuses
  `thermal`; `sampleOf`, Reset and the relaxed `jira.ts` event anchor stay,
  so an already seeded thermal site still runs and resets cleanly, with or
  without a lost create (tested by injecting an empty list into the admin
  resolver and `LabService`). Nothing needs resetting before deploy.
- **Full code revert (not recommended):** `git revert --no-commit e5a9ab1
d91021e <"R12-6: review fixes" commit>`, then `git checkout HEAD -- forge/src/jira.ts`
  before committing, so the instrument-kind event anchor survives. Without
  that hunk, Reset on a missed thermal site sets the resetting flag, deletes
  other records, then stops at REF-PRT's event ledger and neither Create nor
  Reset can finish.

## Failing-first evidence and local gates

Tests were written first. TypeScript failed in both projects, for example
`TS2305: Module '"../../shared/sample-lab.ts"' has no exported member
'SAMPLE_THERMAL_EVENTS'`, `... 'SELECTABLE_SAMPLES'`, `'"../src/service.ts"'
has no exported member 'sampleOf'` and `TS2554: Expected 1 arguments, but got
2` for `createSample(SITE, SAMPLES.thermal)`. After the registry change alone,
the existing R9 thermal test failed with "The sample event standard no longer
identifies this lab's standard", which led to the anchor change above.

Local gates on the final code (Node 24.22.3, TypeScript 5.9.3):

| Gate                                   | Result                                                     |
| -------------------------------------- | ---------------------------------------------------------- |
| Forge `npm run build`                  | Passed; shared source hashes match generated artifacts     |
| Forge `npm run check:manifest`         | 16 linters, 45 transport calls, 0 outbound requests        |
| Forge `npm test`                       | **649 passed** after review fixes, baseline **632**        |
| Remote `npm test`                      | **499 passed**, baseline **497** (+2 engine)               |
| Failed / cancelled / skipped / todo    | **0 / 0 / 0 / 0**                                          |
| `node scripts/check-notice.mjs`        | 132 remote + 143 Forge runtime entries + 3 browser helpers |
| Prettier **3.8.3**, `git diff --check` | Passed                                                     |

No test was skipped, deleted or weakened; one existing admin-page fixture
gained the new bootstrap fields. No dependency, scope or manifest change.

## Unverified and owner-only

- The thermal metrology and its two events are fictional and unreviewed; the
  R9-B list of unverified values (IEC 60751 coefficients, ice-point U, shift
  size, probe U) stands.
- `remote/src/agent.ts` and the bench path (lane D) stay mass-only: the BAL-01
  bench check and the agent's example text do not apply to a thermal site.
  The Lab UI (lane C) was not changed or captured with thermal data.
- Thermal end to end ran on the in-memory notebook; the SQL-backed test
  covers `reset` on a thermal site's records, rows, checks and event ledger
  (and leaves another site intact), not a full SQL Create.
- Lane D parser: `remote/src/request.ts` does not read the degree sign, so
  "+0.60 °C ± 0.05 °C" is `unreadable` and the agent's reply suggests the mass
  example. Not changed (lane D; the bench gate stays mass-only).
- Prettier 3.8.3 was fetched with `npx`; it is not a pinned dependency.
- Fresh-site proof by Sun 13 Dec (plan R12) is owner-only. **forge lint
  deferred.** No cloud lint, login, deployment, push, live test, VPS or
  Marketplace action occurred.

# R12 item 2, lane C: impact assessment record

Design note: [r12-impact.md](r12-impact.md), committed before code (`4e37150`).
Commits: `21e25b6` record, evidence hash, print and download; `35f6af0`
attach to the Calibration item; `66d5edf` review fixes (complete evidence
loads only on request, print waits for the hash, print hides the rest of the
panel, "No hold placed" wording).

## Verified behavior

- The Look-back panel on a failed Calibration item gains an "Impact assessment
  record" section below the stored evidence: Print, Download and (attach
  commit) "Attach to this work item". The record is a closed disclosure and
  complete evidence loads only once it is opened or an action is pressed;
  actions wait until the hash settles. The record shows the failure, saved onset
  model, counts under that model, look-back window, per-lot verdicts with onset
  statements, unshipped lots with a flagged measurement and their hold and
  second-person approval state, customers,
  assumptions, the complete stored evidence with confirmers, and "Computed
  evidence; disposition by a qualified person."
- "Record evidence hash (SHA-256)" is Web Crypto SHA-256 over the canonical
  JSON of `{format: "asfound-impact-record/2", report, holds, evidence}`,
  with holds, runs, inputs and confirmers sorted and the viewer-dependent
  `maySign` excluded. Shortened texts are loaded in full first; a failed load
  shows no hash, says so inside the record (so a printout says so too) and
  disables download and attach. The engine's value stays
  labelled "Look-back evidence hash".
- The download is one HTML document: inline system-font CSS, no script, link,
  image, `src`, `href`, `url()` or `@import`. No new network call exists
  except the attach.
- Attach runs in the Custom UI as the current user: `GET mypermissions`
  (BROWSE_PROJECTS, CREATE_ATTACHMENTS) on the issue id from the trusted
  Forge context, then `POST /rest/api/3/issue/{id}/attachments` with one
  `file` field. A missing permission or a 403 shows a plain refusal and keeps
  Print and Download; success is reported only after Jira accepts it.

## Primary sources

Official Jira OpenAPI (`swagger-v3.v3.json`, retrieved 11 Dec 2026, SHA-256
`1b096ebd…eccf7`), `addAttachment`: current scope `write:jira-work` (already in
the manifest, so **no scope change**); Browse Projects and Create attachments
project permissions; field `file`; `X-Atlassian-Token: no-check`; 403 for a
missing permission. Installed `@forge/bridge` 7.4.0 `out/fetch/fetch.js` sends
`FormData` as multipart with the `file` field and sets the token header.
Atlassian's bridge `requestJira` page: front-end calls run with the current
user's permissions and return 403 without them. The Custom UI iframe page
lists `allow-downloads` and `allow-modals` as default sandbox attributes.

## Offline permission check

`npm run check:manifest` runs Forge's permission linter on `ui/src` against
`scripts/jira-openapi.json`, which silently skips paths it does not hold. The
attach commit adds `addAttachment`'s official `operationId`, `security` and
`x-atlassian-oauth2-scopes`, with provenance. Negative proof: with that
path's scope changed to one the manifest lacks, the check failed with
`ui\src\impact-record.ts:192:4 Jira endpoint: POST
/rest/api/3/issue/{issueIdOrKey}/attachments requires
"write:attachment-proof:jira" scope` and `1 local lint errors`; restored, it
passes. A unit test pins the snapshot scope, the manifest scope and the call.

## Failing-first evidence and local gates

Red first: the record tests failed to compile with `TS2307: Cannot find
module '../src/impact.ts'`; the attach tests with `TS2305: ... has no exported
member 'ATTACH_DENIED'` and `'attachRecord'`. The first green run exposed two
existing panel tests failing on duplicated text, so the record now renders
only while opened. Review then found eager evidence loading, a print that
could run before the hash settled, and "Not held" under "Held lots"; the four
regressions for these failed against `35f6af0` (4 of 20) and pass at `66d5edf`.
`impact.ts` was renamed `impact-record.ts` because it and
`Impact.tsx` compile to one `Impact.js` on a case-insensitive file system.

| Gate                                    | Result                                                        |
| --------------------------------------- | ------------------------------------------------------------- |
| Forge/UI `npm test`                     | **652 passed**, baseline **632** (+20); 0 failed or skipped   |
| Remote `npm test`                       | **497 passed**, unchanged                                     |
| Forge `npm run build`                   | Passed; shared source hashes match                            |
| `npm run check:manifest`                | 16 linters, 45 transport calls, 0 outbound requests           |
| `node scripts/check-notice.mjs`         | 132 remote + 143 Forge entries + 3 browser helpers; 125 texts |
| Prettier on changed sources, diff check | Passed (the snapshot keeps its existing JSON layout)          |

The 20 tests cover canonical parity with the engine, a pinned hex recomputed
with `node:crypto` from a literal canonical string, order independence,
one-character sensitivity, full loading of shortened evidence, no hash after a
failed load, no evidence load before the record is requested, print only
after the hash settles, "No hold placed", rendered contents and banned
wording, print, the no-egress
download and sources, and attach: denied, 403, success, bad id, panel refusal
and the offline metadata. No test was skipped, deleted or weakened; no
dependency, manifest, backend, engine or remote change.

## Unverified and owner-only

Fresh-site checks: print and download in the Jira iframe, the attach upload and
its 403 path with a user lacking Create attachments, and the print layout in
both themes (no visual capture was taken). The OpenAPI fetch was read-only
public documentation on developer.atlassian.com, nothing from a tenant.
**forge lint deferred.** No cloud lint, login, deploy, push, live test, VPS or
Marketplace action.

## R12-2 review fixes (`5af301c`)

An independent review returned FIX; every finding was accepted, none
rejected. Red first: TypeScript failed with `TS2305: ... no exported member
'ALREADY_ATTACHED'` and `'MAX_RECORD_BYTES'`, `TS2554: Expected 3 arguments,
but got 4` (unit) and `TS2339: Property 'unit' does not exist`.

- P2-1: the unit is part of the hashed record and the article renders only
  from the hashed record; a unit change gives a new hash and figure together.
- P2-2: the file carries the escaped canonical JSON and the recipe ("SHA-256
  of the UTF-8 text of the canonical JSON"); tests recompute the hash from the
  downloaded file alone, including evidence containing `</pre><script>`.
- P2-3: attach lists the item's attachments first (`GET issue?fields=attachment`,
  `read:jira-work`, in the snapshot) and refuses a file of the same
  full-hash name; the button stays disabled after success.
- P3: the record states that the hash covers containment and approval state
  when the record was made and is not timestamped; actions wait until the
  hash was made from the current inputs; attach refuses files over 10 MiB
  before any request and explains Jira's 413; the download has a
  `default-src 'none'; style-src 'unsafe-inline'` CSP meta.

One new assertion first ran out of memory: `assert.equal(element, null)` on
a found DOM node made Node inspect the whole jsdom tree. It now asserts a
boolean.

Gates, run one at a time: Forge build passed; `check:manifest` 16 linters, 45
transport calls, 0 outbound; Forge/UI **657/657** (+5, r12 file 25 tests);
remote **497/497**; NOTICE 132 + 143 + 3, 125 texts; Prettier and diff check
passed. Nothing skipped.

**Doc reads.** The earlier rounds fetched developer.atlassian.com pages and the
public Jira OpenAPI document, read-only, while GOAL line 41 forbade calls to
any Atlassian site (the brief conflicted with it). This round, under the owner's
updated rule (public docs and specs read-only allowed), one more read of the
public OpenAPI confirmed `Attachment.filename` and the issue `fields`
parameter. No tenant, login, VPS or Marketplace call was made.

## R12-2 second review fixes (`a1d8e4f`)

Re-review confirmed the fixes and found three gaps; all accepted.

- The stale-hash test could not fail. It now changes the data and clicks
  Download in one commit (`flushSync`) and asserts that the file shows the new
  approval state. It fails with the source guard removed and passes with it.
- A 200 reply with no `attachment` field (hidden field) passed the duplicate
  check. Attach now refuses with "a duplicate cannot be ruled out" and posts
  nothing.
- Attach stayed disabled after the record changed. It is disabled only for
  the hash it attached; a new record re-enables it, and the hash-named
  duplicate check still applies.

Red first: the two new tests failed (`ATTACHMENTS_UNLISTED` not refused;
button still disabled); the race test failed without the guard. Gates, one
at a time: build passed; `check:manifest` 0 outbound; Forge/UI **659/659**
(r12 file 27); remote **497/497**; NOTICE passed. Nothing skipped.

## Removal

All of R12 item 2, one commit, clean (checked in a throwaway worktree; the
forge tree then equals `23e6eaa`):
`git revert --no-commit a1d8e4f 5af301c 66d5edf 35f6af0 21e25b6 && git commit` (add
`4e37150` and this report's commits to drop the notes). It removes
`forge/ui/src/{Impact.tsx,impact-record.ts}`, `forge/ui/test/r12-impact.test.tsx`,
the hook lines in `Panel.tsx`, `App.tsx`, `bridge.ts`, `client.ts` and
`styles.css`, and the snapshot entry in `forge/scripts/jira-openapi.json`.

Attach alone, keeping print and download: `git revert 35f6af0` now conflicts
in three files because `66d5edf`, `5af301c` and `a1d8e4f` edited the same
lines. Revert
it and resolve by removing the `attach` prop and the `attachRecord` wiring in
`Panel.tsx`, `App.tsx`, `bridge.ts` and `client.ts`, plus `attached`,
`attachFile`, the Attach button and the attach tests, and keep everything
else. Prefer the full revert if R12 item 2 is cut.
