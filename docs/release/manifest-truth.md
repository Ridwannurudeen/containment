# Release manifest status

## Native release

K3 follows the owner's 15 December 2026 native-only decision. The manifest retains native Rovo, its skill and four actions, Atlassian MCP exposure, Jira panels and pages, SQL, the release validator, Jira update handling and scheduled reconciliation. The connector, external endpoint, remote origin and the `read:app-user-token` and `read:app-system-token` scopes are removed. The Forge source gate rejects remote transport and publication code. The retained `remote/` package is outside the judged release.

The native Rovo agent and MCP tools use `check_fit_for_use`, `run_lookback`, `list_suspect_results` and `explain_verdict`. They return caller-visible current evidence, including the hash needed for subsequent explanations. They save and post nothing. Holds, approval, notice drafts and saved assessment comments use the authorized Forge paths. See the [capability handoff](remote-keep-or-remove.md).

## Rovo metadata and validation

`app.rovo` supplies the native skill and MCP discovery metadata. Atlassian requires it for new deployments with either module starting 5 January 2027. The installed Forge CLI 16.1.0 uses schema 13.10.0, which rejects this documented field. The locally installed schema 13.9.1 also rejects it. [Manifest metadata](https://developer.atlassian.com/platform/forge/manifest-reference/#rovo-metadata) · [Rovo Skill](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/) · [Rovo MCP](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/)

Run `node scripts/check-manifest-schema.mjs` from `forge/` with a supporting upstream CLI before release. It validates the exact manifest against that CLI's bundled schema, reports the manifest SHA-256 and schema version, and exits nonzero on rejection. Retain its own result alongside `npm run check:manifest` and the owner's cloud verification. The local wrapper skips direct schema validation.

Verify native Rovo access and external MCP enablement with the administrator and authorized users on the exact installed build. The native tool definitions establish source capability. Live discovery, invocation and correct caller context require staging evidence.

## Privacy and upgrade

Configuration and actor-linked state belong in authorized Forge SQL. Jira containment markers omit holder and approver identities. The privacy account ledger records retrieval age and due reporting state. The hourly privacy worker reports accounts with the manifest's `report:personal-data` permission and processes account closure/update responses with erasure and release-safe invalidation. Check the final implementation and its populated-upgrade tests against the [data inventory](../data-flows.md). [Forge privacy guidelines](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)

Saved-onset approval and draft withdrawal use existing Forge SQL and Jira grants. Saved onset stays in protected SQL and uses the privacy account ledger for both real participants. Verify caller access to the source ticket and account erasure through the saved and pending paths. Calculation semantics version 2 requires renewed review and approval for version-1 holds, including cases with matching evidence identifiers.

Jira lot properties use a fixed customer marker. For a Jira-mode conflict, the worker stores the two customer values, the original project and lot identity, and the observation time in protected SQL before redacting the Jira property. Current reports and notice drafts stop until an administrator resolves the conflict. Assessment properties contain only the evidence hash. Verify reconciliation of old notebook exports, evidence handoffs, and actor-bearing containment properties in a populated upgrade. Pause direct Jira property edits during the upgrade because Jira reads and writes are separate requests. [Jira entity property guidance](https://developer.atlassian.com/cloud/jira/platform/jira-entity-properties/)

The admin resolver operation `legacyLotCustomer` accepts `{ issueId }` and returns the review values and a version token when a conflict exists. Submit `{ issueId, version, use: "jira" }` or `{ issueId, version, use: "sql" }` through the same resolver after choosing the authority. The caller needs Administer Jira, Browse Projects, access to the mapped lot and Edit Issues on it. The resolver rejects stale versions and records the selected customer in Forge SQL. Integrate the operation into the administrator's upgrade workflow before a populated rollout. The current admin page has no conflict review control.

The privacy function has a 25-second Forge timeout. Its worker reserves time for lease release and checkpoints comment scans between invocations. Verify SDK cancellation and actual elapsed time with staged Jira and SQL traffic. Confirm the app account can see and update its restricted historical comments. When Reset encounters an ambiguous 404, the original issue and project IDs stay in protected SQL so later visibility can permit cleanup of the surviving item. [Forge scheduled function timeout](https://developer.atlassian.com/platform/forge/manifest-reference/modules/function/) · [Jira comment access](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/#api-rest-api-3-issue-issueidorkey-comment-get)

Retain `read:app-data:jira` and `write:app-data:jira` for cold SQL coordination. Their app-property values are boolean claim markers with a hashed installation/time-slot key. Confirm fresh grants, major-upgrade consent and list/create/prune behavior. Verify the privacy reporting grant and scheduled worker on the installed candidate. [Forge versions and consent](https://developer.atlassian.com/platform/forge/versions/)

## Remaining release proofs

- Keep Teamwork Graph and `read:graph:issue:jira` for the owner's separate [staging decision](graph-keep-or-drop.md). Confirm the installation role and consent while that scope ships.
- Verify fresh and populated native installations, restricted-user reads, current and stale approval, real Jira workflow refusal and recovery, native Rovo and MCP parity, and account lifecycle behavior in staging.
- Complete actual operator identity, policy and terms URLs, support, storage countries, agreement and prior-service retention handling before external distribution.
- Apply the owner's [README and site guide replacements](readme-proposed-changes.md), then rehearse the [judge guide](judge-guide.md) and [release checklist](checklist.md) against the exact build.
