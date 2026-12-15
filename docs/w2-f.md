# First evidence and measurement save recovery

- In `App`, publish the first authorized panel snapshot immediately. Load further
  stored evidence, including the first receipt page, only on request, with retry local to the history and no merging
  across snapshot generations. Keep the existing evidence list, full-text reads,
  and complete Impact Record exports. Pass the deferred loader through `Panel`
  and `ImpactRecord` so exports never hash a partial receipt set.
- In `LabService.saveMeasurements`, distinguish an acknowledged SQL write whose
  verification is pending from a rejected write. Carry the pending receipt through
  the save resolver. The Lab recovers through a fresh authorized read without
  resubmitting the CSV. Bound post-commit confirmation, recover from an unknown
  bridge outcome, and allow adoption of the current readings after a discrepancy.
- In Setup, require explicit space selection and settings confirmation before
  sample creation. Open the saved space's populated Lab once the inputs are
  ready. Keep the failed calibration as a direct route to containment. Pause
  mass-v3 before preparing the fictional hold. Complete core creation first
  and revalidate the evidence under the lease when optional setup resumes. Workflow, Rovo and Graph
  checks stay optional. Identify the tested transition by name and Jira ID,
  separately from inspected workflow coverage, even when the outcome is inconclusive.
- Keep the Jira surface, copy, existing sections and motion. Add focused
  tests for delayed/stale history, complete export, committed-save recovery,
  pre-write rejection, and the sample route without optional readiness.
