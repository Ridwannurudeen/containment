# R8 lane D: remote anchor contract and comment de-duplication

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
