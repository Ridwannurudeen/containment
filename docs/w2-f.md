# First evidence and measurement save recovery

- In `App`, publish the first authorized panel snapshot immediately. Load further
  stored evidence only on request, with retry local to the history and no merging
  across snapshot generations. Keep the existing evidence list, full-text reads,
  and complete Impact Record exports. Pass the deferred loader through `Panel`
  and `ImpactRecord` so exports never hash a partial receipt set.
- In `LabService.saveMeasurements`, distinguish an acknowledged SQL write whose
  verification is pending from a rejected write. Carry the pending receipt through
  the save resolver. The Lab recovers through a fresh authorized read without
  resubmitting the CSV, and blocks writes based on the earlier snapshot.
- In Setup, require explicit space selection and settings confirmation before
  sample creation. Open the saved space's populated Lab once the inputs are
  ready. Keep the failed calibration as a direct route to containment. Pause
  mass-v3 before the fictional hold writes to Jira. Workflow, Rovo and Graph
  checks stay optional. Identify the tested transition by name and Jira ID,
  separately from inspected workflow coverage.
- Keep the Jira surface, copy, existing sections and motion. Add focused
  tests for delayed/stale history, complete export, committed-save recovery,
  pre-write rejection, and the sample route without optional readiness.
