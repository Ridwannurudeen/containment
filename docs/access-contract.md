# Containment evidence access

Each Forge request uses the trusted installation and the invoking person’s Jira identity. A Rovo action or MCP call uses the person represented by the Forge runtime principal. Text, input fields and model-supplied context carry no identity or permission. Forge tool calls without a verified principal or Jira installation fail closed.

## Projects, issues and stored evidence

| Data | Rule |
| --- | --- |
| Project and settings | The caller must have Browse Projects in the configured Jira software project. Lab and issue views bind to their trusted Jira context. The admin setup inventory uses the caller’s Jira project view. Jira administration also applies to every admin resolver. |
| Issues and issue properties | The caller must be able to read each mapped work item through Jira. Its returned ID and project must match the requested ID and configured project. This applies to every source of a notebook calculation, including calibrations, instruments and lots, and to additional issue-backed context and notices before disclosure. |
| SQL notebook rows | Storage is scoped to the installation. The entire notebook, including SQL-only rows, requires configured-project Browse and visibility of all mapped sources. SQL-only rows have the configured notebook’s visibility. A denied source blocks the calculation, its counts, hashes, customer details and every page of results. Unreadable records are excluded before optional context is returned. |
| Computed SQL evidence | The selected calibration must be visible and mapped. A saved computed row must match a report hash computed from the currently authorized notebook. That hash binds the notebook inputs and the report body. History whose source access cannot be proved remains in storage. |
| Remote handoff text and comments | A stored handoff requires current evidence and the exact caller-readable Jira property, including its validated issue, project, hash, digest and body. Confirmers require current evidence and matching text from that property or a caller-readable comment. Jira applies issue security and any group or role restriction to the comment read. Panel continuations check the notebook revision and the caller-readable property list again. Each page verifies up to eight handoffs before sizing it. Jira rate limits stop evidence assembly and retain retry guidance. |
| Containment | The resolver checks current notebook visibility and the source of each returned hold or notice. Write operations also enforce their Jira edit, create, link, transition and comment permissions as applicable. Release validation returns a workflow decision for the transition target. |

Permission checks run per invocation. Missing, inaccessible and out-of-project evidence share the same refusal. Input-validation errors and stale revision guidance are independent of hidden evidence. Jira retains its own access rules for content already published to native work items. [Jira issue properties](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-properties/) · [Jira comments](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/)

## Entry points

| Entry point | Enforcement |
| --- | --- |
| `check_fit_for_use`, `run_lookback`, `list_suspect_results`, `explain_verdict` | The Rovo action and MCP entries share the same Forge handler and computation. Its Jira transport is GET-only `asUser()` and its SQL adapter is read-only. Each call checks Browse and all mapped sources before computing. Lot explanations also verify the lot and underlying hold source. |
| `labSnapshot`, `panelSnapshot`, `storedEvidence` | Trusted Jira context and the common notebook check apply before data is returned. Snapshot reads use caller-authorized Jira data. Panel and expanded stored evidence apply the same historical proof checks. |
| `whatIf`, `onsetCandidates`, `previewAmendment` | Preview services read Jira under `asUser()`. The selected failure, mapped inputs and preview revision are checked where applicable. Linked evidence must be caller-visible in the configured project. Unmatched amendment approvals cannot expose an unmapped calibration. |
| `saveRecord`, `saveMeasurements`, `acceptCheckProposal`, `holdLot`, `signRelease`, `draftNotice`, `recoverNotice` | Each requires a verified person, notebook visibility and its existing write authorization. Snapshot responses are verified. Containment also checks the snapshot held by the service lease and prior decision sources before disclosure. |
| Admin `bootstrap`, `projectDetails`, `selfTest`, `runLookBack`, `createSample`, `resetSample`, `saveSettings`, `installReleaseGate`, `prepareStorage` | Jira `ADMINISTER` is checked per call. Project details and selected settings require Browse. Configured lab evidence and diagnostics also require mapped issue visibility. For reset recovery, an issue that returns Jira 404 to both the caller and app is excluded from bootstrap evidence. Confirmation still binds to the full saved generation. Starting or continuing reset rechecks access against the mappings held under the sample lease. Unconfigured bootstrap returns only setup choices, and storage preparation returns storage readiness. |

## Assigned remote agent and native Jira publication

The assigned A2A connector is a separate remote entry point. Full assignment and resume parity requires lane D’s caller and tenant authorization for notebook reads and task delivery. The local Forge tests exercise runtime-principal parity for the registered action and MCP functions. Atlassian requires the agent to prove that the assigning user can view the data used on that task. [Remote agent authorization and tenancy](https://developer.atlassian.com/platform/forge/remote-agents-in-jira/#authorization---tenancy-considerations)

The background publisher can place notebook chunks, summaries, handoffs or comments on a Jira work item. Direct access to those copies follows the destination’s Jira permissions. Release evidence must verify the visibility of those destinations against all upstream evidence sources, including legacy chunks and comments.
