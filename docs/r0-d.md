# R0 lane D: checkpoint 6 historical refusal

Scope: plan section 7 item 1, P1 in `../codex-runs/cp6-review.md` only.
Complete the existing changes in `remote/src/agent.ts` and
`remote/test/checkpoint6.test.ts`.

The historical exposure scan must recognize a calibration whose Jira status is
Failed even when its record property still says pass. Restoring the parent alone
must not clear an unrecalibrated child's inherited exposure. Recalibrating the
child after the restoration must still clear it. Use the existing report and
traceability-window calculation; do not change engine arithmetic or persist lab
data on the remote.

Prove the regression fails against the committed implementation using an
emitted-code overlay, preserving the partial working-tree fixes. Verify the
matching child-restoration control and all existing refusal tests. Keep all tests
and their assertions. No scope, dependency, task-protocol or later-checkpoint work.

Run checkpoint 7's local gates in parallel shards, including all remote/Forge/UI
tests, simulation, parity, builds, offline lint and NOTICE. Record results in
`docs/r-report.md`. Cloud forge lint deferred. No live testing, login, deployment,
host or Marketplace access; protected files remain untouched. This note is
committed before further code changes.
