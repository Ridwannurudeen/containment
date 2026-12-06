# R8 lane D: single evidence writer and durable posting claims

## Owner-approved round-ten redesign: evidence in Forge SQL, bounded summary comment

This section supersedes every earlier rule that keeps evidence or confirmers
only in a Jira comment, including round seven's "no confirmer account id is
stored in SQL" and "confirmations remain only in Jira". Root cause of nine
review rounds: the evidence comment was the only home of some evidence
(confirmers, complete remote inputs, context and procedure citations), so
every comment rule (format, duplicates, Jira's 32,767-character limit) could
lose data. The comment is now a pointer; the evidence lives in Forge SQL.

1. **Store everything in Forge SQL.** Forge's own report stays in
   `asfound_runs`/`asfound_results`; authenticated remote inputs (complete
   evidence, context and procedure citations) stay in `asfound_evidence_inputs`.
   New named migration `asfound_016_evidence_confirmers` adds
   `asfound_evidence_confirmers (site_id, issue_id, run_hash, account_id)`,
   one row per distinct confirmer, exact and uncapped. DDL runs only through
   the installed `@forge/sql` 4.0.11 `migrationRunner` (`executeDDL`, the DDL
   endpoint); every read and write is a prepared `execute` (`INSERT IGNORE`,
   `SELECT ... ORDER BY`). The migration is `CREATE TABLE IF NOT EXISTS`, so
   it is lock-free and idempotent from every earlier schema prefix and after a
   lost checkpoint. Account ids are validated (non-blank, at most 128
   characters) and an invalid one fails closed before any comment changes.
   Sample reset deletes each sample work item, and so its comments; once that
   DELETE succeeds (or the item is already gone) it deletes the item's
   `asfound_evidence_inputs` and `asfound_evidence_confirmers` rows before the
   record itself (see "Follow-up" below). Hash-only posting claims and source
   receipts stay as guards.
2. **Confirmers come from stored data.** Before any PUT or DELETE, Forge
   imports into SQL every exact confirmer from every authenticated handoff
   (including zero-revision ones) and from every owned evidence comment
   (survivor, duplicates and lone comments), and awaits the writes. The
   summary and the panel read confirmers from SQL only. A failed import stops
   recovery with every comment intact; retry is safe because inserts are
   idempotent.
3. **Bounded summary comment.** `renderEvidenceSummary` in
   `forge/src/evidence-comment.ts` renders, from stored data only: a headline
   (at most 300 serialized characters), at most 12 evidence lines of at most
   300 serialized characters each, cut on a code-point boundary, a pointer line naming the Look-back panel on the work
   item as the home of the complete evidence, every confirmer and all
   citations, then `look-back <hash>` as the terminal line of the primary code
   block, so `evidenceHash`, lane A's and the remote's marker checks still
   work. At most 10 confirmer mentions follow, then a count of the rest in
   the panel. The rendered ADF is schema-validated and asserted to serialize
   to at most 16,000 characters (`SUMMARY_LIMIT`), half of Jira's limit.
   Every Forge evidence POST and PUT also enforces Jira's 32,767-character
   limit (`assertCommentWithinLimit`) before sending. Rendering is
   deterministic, so a repeat run writes nothing.
4. **Panel shows the complete evidence.** `LabService.panel` adds
   `evidence: StoredEvidence[]` for the verified panel issue only, one entry
   per stored hash: Forge's complete computed evidence text, every stored
   remote input verbatim and every confirmer. The Look-back panel renders it
   as plain text, also when the item no longer fails or the policy changed.
   The panel response is size-bounded (see "Follow-up" below); a shortened
   remote input loads in full on request.
5. **Duplicate recovery** keeps the existing order: import confirmers, store
   authenticated inputs, rebuild one canonical summary from the saved run or
   the stored inputs, PUT it on the lowest owned comment, then delete owned
   duplicates. Because no evidence lives only in a comment, deleting cannot
   lose it. A hash with neither a saved run nor a stored input still fails
   closed for duplicates. A lone owned comment is rewritten only when a new
   handoff or a stored input exists for its hash; otherwise it is left as it
   is (its confirmers are still imported), even when a run is saved, so a
   legacy comment is never rewritten without a reason. Donor text is never
   parsed or copied beyond exact top-level confirmers.

Unchanged guarantees: ownership only by the app account id from
`GET /rest/api/3/myself` (fail closed), identity lookup retries after failure,
durable posting claims, valid ADF from our renderers only, no donor ADF
copying, lock-free idempotent migrations with explicit run posting states.

**Remote mirror.** The remote never stores confirmers or evidence text on the
VPS. Its handoff stays complete and uncapped (it is a property, not a
comment), carrying the confirmer to Forge, which stores it. Its own comment
writes (measurement refusals and chat-only look-backs) go through
`postComment`, which now renders the full evidence only while it serializes
to at most 30,000 characters (`FULL_COMMENT_LIMIT`, a margin below Jira's
limit, so today's chat comments are unchanged); otherwise it renders the same
bounded summary (at most `SUMMARY_LIMIT`), keeping the terminal marker line
that refusal recovery matches, with a pointer to the complete evidence in the
agent's task reply. No remote comment can reach Jira's limit.

Tests first: 101 confirmers across owned comments and a handoff survive
recovery, appear in SQL and in `panel()` data, and survive a retry; a failed
confirmer import leaves every comment undeleted; a 154-row handoff yields a
comment under the cap that names the hash and the panel while the panel data
holds the full evidence; legacy comment confirmers are in SQL before the
DELETE request; migration 016 from earlier prefixes; the remote mock rejects
oversized comments and an oversized refusal posts a bounded summary. Tests
that asserted full evidence inside the comment are adapted to assert it in
the panel data instead.

### Follow-up: reset deletes evidence; bounded panel evidence

This supersedes every earlier statement that stored inputs or confirmers
survive sample reset.

- **Reset.** `resetSample` deletes one sample work item per call through
  `Jira.removeSample` (identity check, then DELETE; a 404 counts as deleted).
  Only then it calls `Database.deleteEvidence(site, issueId)`: two prepared,
  site- and issue-scoped DML statements, `DELETE FROM asfound_evidence_inputs`
  and `DELETE FROM asfound_evidence_confirmers WHERE site_id = ? AND issue_id
= ?`. The record row is deleted last, so an interrupted evidence delete
  leaves the record, and the next reset call finds the item gone (404) and
  deletes the evidence again. `Database.reset` is unchanged: rows of work items
  the reset never deleted stay, and the hash-only `asfound_evidence_posts`
  claims and `asfound_evidence_sources` receipts stay as duplicate-post guards
  (no text, no account ids).
- **Panel size (review fix).** `PANEL_EVIDENCE_BYTES` = 262,144 bytes (the
  size of one complete remote handoff) bounds all evidence text in one panel
  response: every run's computed evidence plus every remote input's headline
  and evidence, measured as `JSON.stringify` output in UTF-8 (without the
  quotes), so escapes and multi-byte characters count at their real size. The
  current run's computed evidence (the hash of the panel's current report) is
  allocated first and stays whole when it fits the budget; every other text
  (older runs' computed evidence and all remote inputs) shares the rest,
  smallest first, so small texts stay complete and large ones get equal
  prefixes. Cuts fall on code-point boundaries; an input's headline is cut
  before its evidence. A shortened computed text carries
  `computedShortened: { characters }`; a shortened input carries
  `shortened: { receipt, characters, headlineCharacters? }`
  (`headlineCharacters` only when the headline is cut). Counts are characters
  (code points). The panel says "Shortened for the panel: showing N of M
  characters." (or "showing H of T headline characters and N of M evidence
  characters." for a cut headline) with a "Show complete evidence" button;
  each text loads independently and only once at a time. Texts that fit keep
  their exact earlier shape. SQL keeps every run and input complete.
- **On-demand text.** The lab resolver's `storedEvidence` operation takes
  `{ hash, receipt? }` (64 lowercase hex characters each). Without a receipt
  it returns `{ computed }`, the run's complete computed evidence rebuilt
  from the stored report (`getRun`, keyed by site, issue and hash); with one,
  it returns one complete input from a prepared `SELECT` keyed by site,
  issue, hash and receipt. It runs the same checks as `panelSnapshot`: the
  issue id comes only from the trusted `context.extension.issue`, the
  invoking user must read that issue in the configured software space and
  hold `BROWSE_PROJECTS`, and every mapped lab item is re-read as the user.
- **Limit source.** Forge's resolver response limit is not stated in the
  installed `@forge/bridge`, `@forge/resolver`, `@forge/api` or the global
  `@forge/cli` packages (the only size found is the local tunnel's 6 MB
  request-body parser, which says nothing about responses). Atlassian's
  documentation could not be consulted offline. The limit is unverified; the
  budget is chosen so that one panel response carries no more evidence text
  than one complete handoff, which the on-demand reply already carries.
- **Not bounded.** Only the evidence text above is budgeted. Per-run
  metadata (hashes, confirmer ids, the shortening markers) grows with the
  number of stored runs and inputs, the panel's own lab and three reports
  grow with the lab, and the panel still reads every stored run and input
  from SQL to size them.

## Round-eight correction: lock-free legacy backfill and SQL endpoint parity

This section supersedes the migration lease and the insert/select backfill in
migration 013. Remove the global lease, its bootstrap DDL, wait loop and cleanup
from `forge/src/database.ts`. Retire 013 from the active migration list; retain
all other historical names and add an idempotent named migration for a nullable
run posting-state column, including installations that already completed 013.
Migration 015 uses `ADD COLUMN IF NOT EXISTS`, verified against the official
[TiDB grammar](https://docs.pingcap.com/tidb/stable/sql-statement-add-column/)
and [Forge schema guidance](https://developer.atlassian.com/platform/forge/storage-reference/sql-api-schema/).

After supported migrations, perform one idempotent `UPDATE` of runs whose
posting state is NULL. Mark unacknowledged historical runs as legacy uncertain
outcomes. `saveRun` explicitly inserts a non-NULL state for every new run and
never resets an existing legacy state on upsert. Claim acquisition and claim
inventory must honor legacy runs without an insert/select backfill. A delayed
or repeated backfill therefore cannot suppress a new run's first POST. Existing
durable claims, acknowledgements and definitive-rejection recovery remain.
Before reset deletes reports, persist guards for explicitly legacy runs into
the durable claim table; failure stops reset and a lost acknowledgement retries
safely. This transfer cannot match an upgraded run's explicit `unposted` state.

The installed `@forge/sql` 4.0.11 routes prepared execution to `/api/v1/execute`
and named migrations through `executeDDL` to `/api/v1/execute/ddl`. Its runner
also uses DDL execution to read history and ordinary execution to insert
checkpoints. The official [SQL endpoint contract](https://developer.atlassian.com/platform/forge/rest/v2/api-group-forge-sql/)
limits ordinary execution to SELECT, INSERT, UPDATE and DELETE; the DDL endpoint
has schema-wide permissions. All application DDL must use named migrations.

First add failing tests for delayed backfill after an upgraded worker inserts
a run (including the first actual comment), and for DDL rejection on the DML
path. Make both SQLite adapters in `forge/test/database.test.ts` and
`forge/test/setup.test.ts` enforce the real endpoint's verb restriction and
translate the supported TiDB column syntax only on the migration path.
Cover actual schema 1–4 prefixes, completed 013/014 histories, lost migration
and backfill acknowledgements, concurrent migrations, and repeated cold starts.
Preserve stored-data reconstruction, no donor ADF, exact app-account ownership,
fail-closed identity and identity lookup retries. Run both literal `npm test`
commands and required offline gates; record evidence in `docs/r-report.md`.
No cloud lint, login, deployment, protected-file edits, scope or dependency change.

## Owner-approved round-seven redesign: render stored data, never donor ADF

This section supersedes all donor-body copying, quoting and archival designs
below. Duplicate comments supply only exact, top-level `Confirmed by ` entries
with mention ids; quoted text, quoted mentions and marker-like substrings are
never parsed as confirmations. Every distinct confirmer survives recovery.

- `forge/src/evidence-comment.ts` removes the donor-block merger and renders
  canonical evidence from plain stored inputs plus parsed confirmer data. Every
  rendered document is checked with the installed Atlassian ADF JSON schema.
  Trusted remote inputs retain separate complete evidence/citation strings;
  prefix URLs and different context records never cover one another.
- `forge/src/service.ts` reconstructs each hash from its saved SQL report and
  trusted remote evidence records, never from a duplicate's report text or
  formatting. Store authenticated handoff text inputs in Forge SQL before
  updating the survivor; delete duplicates only after a valid canonical update.
  Earlier archived donor bodies provide confirmations only. Missing own records
  fail closed without deleting evidence. Preserve durable posting claims,
  all-hash recovery and exact app-account ownership.
- Named migration `asfound_014_evidence_inputs` stores renderer headline/evidence
  text by site, issue, hash and receipt. Inputs survive reset alongside durable
  posting claims and source receipts so historical recovery remains possible.
  It is idempotent; earlier
  schema prefixes still run all pending migrations by name. No confirmer account
  id is stored in SQL or on the VPS. Remote evidence continues to be rendered
  from its own computed/stored report and context, with Forge as sole structured
  comment writer.
- `forge/src/jira.ts` and the remote identity finder evict failed identity
  promises, while concurrent callers still share a pending lookup and successful
  lookups stay scoped to their installation/session.

Jira's evidence POST/PUT boundaries also validate against the installed schema;
the existing plain-text comment/notice renderer validates every return. The
unused donor-archive writer is removed. A lone comment without a new trusted
source needs no rewrite; duplicate reconstruction requires its own saved report
or authenticated stored renderer input. Confirmations remain only in Jira.

First run failing regressions for same-hash donors containing a horizontal rule,
a wide code block and a centred paragraph: recovery must leave one valid comment
with all exact confirmers and none of the donor content. Replace copying-only
tests with stored-data reconstruction tests; preserve unrelated assertions.
Run 503-then-200 identity regressions, both complete `npm test` commands, local
build/manifest/NOTICE gates and independent diff review. Record results in
`docs/r-report.md`. Cloud lint, login, deployment and protected-file edits remain
out of scope. Commit with the owner's exact subject and leave tracked files clean.

## Final root-cause fix: platform ownership and migration history

This section supersedes every earlier ownership inference. A comment is ours
only when its `author.accountId` equals the app account returned by the
system-token `GET /rest/api/3/myself`. Forge resolves once per trusted
installation and caches successful/pending promises, evicting failures. Remote recovery keeps
the same cache within its task session and discards it when the system token
changes. Missing, blank, `unknown`, non-app, unreadable or malformed platform
identity fails closed before comment recovery, archival, update, deletion or
creation. Markers identify evidence only after exact author verification;
saved ids, one author, comment counts and display names establish no ownership.

Scope change: `read:jira-user` is required by the official
[Get current user endpoint](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/#api-rest-api-3-myself-get).
It enables platform identity verification and will require administrator
re-consent during the owner's later rollout. The offline permission snapshot
records the official operation metadata and its source digest. No account id
is written to remote storage or logs.

Schema markers are advisory. Every cold database instance submits the complete
ordered migration list to the installed SQL migration runner; its per-name
history decides which statements are pending. Schema 4 cannot skip migration 013. Its NULL-comment backfill is idempotent, also if the statement succeeds
but its checkpoint response is lost. A same-instance initialization promise
still coalesces callers. Completed backfills do not run against new in-flight
runs created by the current writer.

The whole-path audit also closes refusal-comment response loss: remote refusal
posting now atomically claims a hash in the existing privacy-safe hash table
before POST. A lost response, 408, 5xx, restart or invisible comment keeps the
claim pending. Only a definitive 4xx other than 408 releases an unobserved claim. Discovering a
verified own legacy refusal also records the claim before reporting recovery,
so later invisibility cannot grant another POST. Observation atomically records
the claim and a separate hashed acknowledgement; a delayed rejection from
another worker cannot erase either a recovered or successfully posted claim.
Structured remote evidence
continues to use the authenticated handoff and sole Forge writer.

Regressions start from real schema 1–4 migration prefixes, leaving schema 4's
marker intact; cover interrupted backfill replay, foreign comments sharing a
hash, previously saved foreign ids, missing identity, warm-installation cache
isolation, edited own markers, and refusal visibility/restart/worker races.
Historical remote-only writes that left neither a Forge run nor a durable
remote claim cannot be reconstructed from current storage. The existing
cutover requirement remains: quiesce the retired remote writer and verify its
legacy evidence before activating the paired versions. No automatic proof of
absence is claimed for those unrecorded historical outcomes.

## Third review redesign (supersedes the writer design below)

The two reviews are accepted. Searching, posting and deleting afterwards cannot
enforce uniqueness across two writers or recover an unknown POST outcome safely.

1. **One creator.** Only `LabService` creates structured look-back comments.
   The remote agent computes the same report but hands its complete rendered
   evidence to Forge in an immutable Jira issue property keyed by its SHA-256
   receipt. The payload includes numeric issue id, report hash, notebook revision and
   the ADF body, including every instruction, citation and confirmer. Repeating
   a handoff uses PUT against the same property; concurrent different evidence
   uses different keys. The task says evidence is queued for Forge, not posted.
   Refusal and free-text chat comments are separate and retain their behavior.
2. **Authenticated handoff.** Jira properties are user-editable, so their digest
   alone does not establish origin. Before handing off, the remote records only
   the payload digest in its existing privacy-whitelisted hash table, scoped to
   the verified installation. Forge verifies that receipt over `invokeRemote`
   using a FIT-authenticated `/evidence-receipts` endpoint returning only that
   issue's registered digests. No context text or
   account ids are stored on the VPS. Missing/unavailable receipt verification
   leaves the property pending; Forge's autonomous summary still works.
3. **Durable permission to POST once.** Forge SQL schema 4 adds a non-expiring
   claim keyed by site, issue id and hash, with a random owner and optional
   comment id. Atomic INSERT IGNORE grants exactly one owner the permission to
   issue one POST. The claim is never stolen on lease expiry, restart, timeout,
   a missing search result or a policy change. An uncertain POST is recovered
   by reading app comments with the exact anchored hash; if not yet visible,
   it stays pending and never triggers another POST. A definitely unsent crash
   also stays pending: safety takes precedence over inventing a second create.
   The existing sample lease serializes routine merges; the claim independently
   protects creation if an old invocation outlives that lease.
4. **Recovery across policies.** Every Forge run scans the issue's app evidence
   comments and authenticated receipt inventory for all hashes, not just the current policy.
   It repairs legacy duplicate groups, preserving all evidence before deleting
   donors, recovers pending claims and merges authenticated handoffs into their
   own hash. Historical evidence retains one comment per hash. Old-hash
   duplicates cannot escape recovery after switching policy. Claims survive
   sample reset so an ambiguous old POST never gains a fresh create permission.
   Before deleting a legacy donor, Forge archives its full body in a
   content-addressed Jira property and records only its digest/hash in SQL's
   evidence-source table. Sources remain available across restart, policy
   changes and interrupted/concurrent merges; text and confirmer ids stay in
   Jira. Property reads use the existing issue GET with `properties=<key>`.
5. **Exact markers.** Shared parsing recognizes `look-back` followed by exactly
   64 lowercase hexadecimal characters only at the end of the primary top-level evidence code block,
   or a terminal top-level paragraph for historical bodies. Nested quotations,
   prefixes, suffixes and earlier quoted marker lines never identify a report.
   Both Jira adapters use this parser. Generic refusal recovery remains exact.
6. **Lossless merges.** The primary evidence body stays with its own hash.
   Donor instruction/context blocks and all distinct confirmer mentions are
   retained structurally, with duplicate blocks omitted. URL comparison is by
   complete URL identity, never substring coverage. Supplemental evidence is
   nested so its quoted markers cannot become a primary report marker.
7. **Remove the old two-writer machinery.** Delete remote post-then-dedupe and
   its Jira reconciliation helper. Replace Forge's per-current-hash cleanup
   loop with issue-wide legacy recovery plus claim-backed creation and handoff
   merging. No unused search/dedupe exports remain.

Recovery attempts all hashes before reporting a current pending claim, and
scheduled reconciliation attempts all mapped Calibrations before rethrowing a
failure. A permanently pending create cannot starve other evidence recovery.

### Test and verification sequence

Write and run failing regressions before implementation for both review files:
overlapping actual remote/Forge paths, accepted POST with lost response followed
by policy change and restart, an invisible/in-flight POST past lease expiry,
quoted step markers in a linear report through both adapters, and merging two
confirmed bodies with distinct instructions and `/procedure` versus
`/procedure-v2`. Add SQL atomic-claim/isolation/restart coverage and receipt
authentication/tampering/privacy coverage. Existing tests are retained and
adapted to the single-writer contract where their old behavior is superseded.

Run both complete `npm test` commands and checkpoint 7 local gates. No deploy,
login, cloud Forge lint, live tests, push, dependency or scope change. Notes and
results go in `docs/r-report.md`; protected documents remain untouched.

## Historical anchor work and superseded reconciliation rounds

Scope: agreed plan section 3, R8 D, with section 7 items 2 and 4. Lane A's
committed contract is matched exactly: `POST /notebook-trust` carries
`{projectId, revision: string | null, anchorIssueId: string | null}`, both
nullable fields present. The anchor is the lowest-id Calibration item with a
Jira `issueId`. Lane D owns `remote/src/{notebook,server,agent,task-store}.ts`,
the remote tests, and this note. No Forge, shared, UI, manifest, scope or
dependency change.

## Design

- `server.ts` requires `anchorIssueId` to be present, either `null` or a decimal
  Jira id of at most 20 digits; anything else is a 400. The existing Forge
  function module check, FIT verification and 1 kb body limit are unchanged.
- `task-store.ts` stores the anchor in the existing `lookback_hashes` table under a
  hashed `notebook-anchor:<project>` key, so the table whitelist is unchanged.
  The only stored value is the validated numeric id: no free text, no project
  id, no site data. `setNotebookRevision(namespace, projectId, revision,
anchorIssueId?)` writes both in one transaction; a null anchor removes it,
  an omitted argument leaves it as it was, and revocation keeps a supplied
  anchor. `getNotebookAnchor` reads it.
- `notebook.ts`: `readNotebook` gains an optional trailing `anchorFor(projectId)`
  callback. When supplied, the index and chunks are read only from that anchor
  issue; a missing anchor fails closed with the existing "not authenticated"
  message. With a project id and no work item key the anchor is fetched
  directly and the search is skipped. After records load, the anchor must be a
  mapped Calibration with an issue id and the lowest numeric id among those, or
  the read fails. The final index re-read also uses the anchor. Without the
  callback (direct calls in tests) the old behaviour is kept.
- `agent.ts` passes `anchorFor` from the task store. Evidence comments carry a
  shared `look-back <hash>` line. Before posting, the agent looks for either its
  own marker or any app comment containing that line, so Forge's summary
  suppresses the agent's comment and the reverse. Lane A's
  `Jira.findLookBackComment` already performs the reciprocal check. The refusal
  comment for measurements is separate and unchanged.
- Consequence: one evidence comment per hash. A second request with different
  Space Instructions context but the same hash no longer adds a comment.

## Tests

Failing first: server validation of the anchor; store round trip, restart,
revocation and absence of the sentinel in the database file; anchor-only reads
(no property request against another issue); refusal of a wrong or missing
anchor and of an unready index or unregistered revision; de-duplication both
ways. Existing tests keep their assertions: pin helpers pass the fixture's
anchor.

Local gates: checkpoint 7's complete gates in parallel shards, including
`node scripts/check-notice.mjs`. Cloud forge lint deferred. No deployment,
login, cloud lint, live test, VPS or Marketplace access.

## Review fix: concurrent writers

Finding: Forge and the remote agent each search before posting under separate
locks, so overlapping runs can both post one hash (plan section 7 item 4).

Jira has no compare-and-set for comments and the two writers run in different
systems, so no shared lock or claim record exists that both could take
atomically. The invariant is enforced after the fact instead. Each writer, after
posting or after finding an existing comment, lists the app's comments that carry
the exact `look-back <hash>` line, keeps the lowest comment id and deletes the
others (a 404 on delete counts as done). The rule is deterministic and
idempotent, so two overlapping writers converge on the same survivor, and an
interrupted run leaves at most a transient duplicate that the next run of either
writer removes. Forge stores the surviving id as the run's comment id.

Tests (failing first): the agent loses a race to Forge, Forge loses to the agent
(both id orders), and a repeat run repairs duplicates left by an interruption.
Cloud forge lint deferred.

## Second review fix: scan on every run, never lose evidence

Findings (review 2): cleanup only ran when no comment id was saved, so a
remote comment landing after Forge finished stayed a duplicate forever; and the
lowest-id Forge summary survived while the richer remote comment (confirmer,
procedure and certificate links) was deleted.

- `forge/src/evidence-comment.ts` (lane A file, imported by the remote agent
  like `core.ts` already is) holds one renderer, `renderEvidenceComment`, used by
  Forge's post and the remote `postComment`, and one pure rule, `planReconcile`.
- Rule: the lowest id survives. If any duplicate has a confirmer mention or a
  link the survivor lacks, the survivor is first updated (PUT) to the most
  complete body, with any missing confirmer and links appended, and only then
  are the duplicates deleted. A lone comment yields no write, so the scan is
  idempotent and cheap.
- Forge `run` now scans for the hash on every run when write-back is `system`,
  with or without a saved comment id, so scheduled `reconcile` converges an
  interrupted remote post. It posts only when nothing is found and no id was
  saved; the surviving id is saved when it changes.
- The Jira comment update call is recorded in the scope snapshot (PUT, needs
  `write:jira-work`, already declared); no manifest change.
- Tests (failing first): Forge saved id with Forge-then-remote duplicates,
  `reconcile` then `run`, one comment holding confirmer and both links; remote
  Forge-first confirmed run, survivor id 1 holding confirmer and links; the
  original overlap tests stay. The first remote overlap test now asserts the
  surviving lowest id holds the full evidence instead of Forge's plain text.
- Limit: Forge's own summary lines are replaced by the richer remote body when
  that body survives; the agent's evidence already contains the same figures.

Cloud forge lint deferred.

## Review fix: fourth round (`R8-D-review.md`, six findings)

All six are confirmed against the code; none is rejected.

1. Upgrade claims: before any create, every stored run with a comment id
   (including historical hashes) is written to the claim table as acknowledged
   (`listRunComments` then `acknowledgeEvidencePost`). An invisible comment is
   then pending, never re-posted.
2. Definitive rejection: a Jira 4xx (except 408) on the POST releases only this
   owner's unacknowledged claim (`releaseEvidencePost`, conditional delete).
   Network errors and 5xx keep the claim as an unknown outcome.
3. Queued evidence recovery no longer depends on a current failure: when the
   calibration is mapped and in the project but no longer failing, `run` still
   drains handoffs and merges them (`writeEvidence` without a current report).
4. The retired writer's terminal line `asfound-agent <hash> context <digest>` is
   recognised by `evidenceHash` as well as `look-back <hash>`, so those comments
   take part in migration, merging and de-duplication.
5. Merging flattens donor blockquotes before re-quoting, converts headings to
   paragraphs, and `assertValidEvidenceBody` rejects nested or empty
   blockquotes before any PUT/POST.
6. Handoffs above one property (32768 bytes) are split into at most 16 chunk
   properties `asfound-evidence-<receipt>-<n>` plus a manifest written last. The
   receipt is the SHA-256 of the whole payload, so reassembly is authenticated;
   chunk values carry the receipt and index. `parseHandoff` keeps its single
   property limit; `parseLargeHandoff` (256 KiB) is used for assembled payloads.

Failing tests first. Cloud forge lint deferred.
