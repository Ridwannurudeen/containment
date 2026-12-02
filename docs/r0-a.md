# R0 lane A: checkpoint 6 notice recovery

Scope: plan section 7 item 1, P2 in `../codex-runs/cp6-review.md` only.
Complete the existing changes in `forge/src/containment.ts`,
`forge/test/containment.test.ts` and `docs/m2-containment.md`.

Retain an unfinished notice's original deterministic text, label, calibration,
hash and revision in Forge SQL. Recover and validate that original draft before
replacing its intent with current evidence. An unknown create outcome waits for
the stored label to become searchable and never creates another work item.
An interrupted link resumes idempotently. Validate identity, original text and
current permissions on every unfinished retry; preserve later human edits to a
completed draft. A subsequent request may create the current-evidence draft.

Prove the existing recovery regressions fail against the committed implementation
using an emitted-code overlay, without discarding the partial working-tree fixes.
Cover changed revisions/hashes, indexing delay, interrupted links and repeated
rejection of altered unfinished text. Keep all existing tests. No engine,
manifest, scope, dependency, UI or workflow changes.

Run checkpoint 7's local gates in parallel shards: both complete test suites
(including UI and shared-engine parity), simulation, TypeScript, actual local
builds, generated hashes, offline manifest/schema/client linters, NOTICE and diff
checks. Record results in `docs/r-report.md`. Cloud forge lint deferred. No live
testing, login, deployment, host or Marketplace access. Protected files remain
untouched. This note is committed before further code changes.
