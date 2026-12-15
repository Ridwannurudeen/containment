# Release manifest status

## Native release

K3 follows the owner's 15 December 2026 native-only decision. The manifest retains native Rovo, its skill and four actions, Atlassian MCP exposure, Jira panels and pages, SQL, the release validator, Jira update handling and scheduled reconciliation. The connector, external endpoint, remote origin and the `read:app-user-token` and `read:app-system-token` scopes are removed. The Forge source gate rejects remote transport and publication code. The retained `remote/` package is outside the judged release.

The native Rovo agent and MCP tools use `check_fit_for_use`, `run_lookback`, `list_suspect_results` and `explain_verdict`. They return caller-visible current evidence, including the hash needed for subsequent explanations. They save and post nothing. Holds, approval, notice drafts and saved assessment comments use the authorized Forge paths. See the [capability handoff](remote-keep-or-remove.md).

## Rovo metadata and validation

`app.rovo` supplies the native skill and MCP discovery metadata. Validate this exact manifest with a supported CLI and retain the actual schema and local scope results. Earlier candidates recorded a schema-support gap for `app.rovo`, so a successful wrapper command alone does not establish upstream schema acceptance. The final report records the installed validator and any remaining gap. Owner-run cloud validation and deployment are separate release gates. [Manifest metadata](https://developer.atlassian.com/platform/forge/manifest-reference/#rovo-metadata)

Verify native Rovo access and external MCP enablement with the administrator and authorized users on the exact installed build. The native tool definitions establish source capability. Live discovery, invocation and correct caller context require staging evidence.

## Privacy and upgrade

Configuration and actor-linked state belong in authorized Forge SQL. Jira containment markers omit holder and approver identities. The privacy account ledger records retrieval age and due reporting state. The hourly privacy worker reports accounts with the manifest's `report:personal-data` permission and processes account closure/update responses with erasure and release-safe invalidation. Check the final implementation and its populated-upgrade tests against the [data inventory](../data-flows.md). [Forge privacy guidelines](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)

Jira lot properties use a fixed customer marker, with the authoritative value protected in SQL and merged into authorized reads. Assessment properties contain only the evidence hash. On an upgrade, verify reconciliation of old notebook exports, indexes and chunks, evidence handoffs, customer copies and actor-bearing containment properties. Review older customer edits made directly in Jira before the worker replaces the property. Check interrupted retries before declaring cleanup complete. SQL-held configuration and records must remain readable only after the invoking person's Jira access checks. Review residual free-text properties before distribution. [Jira entity property guidance](https://developer.atlassian.com/cloud/jira/platform/jira-entity-properties/)

Retain `read:app-data:jira` and `write:app-data:jira` for cold SQL coordination. Their app-property values are boolean claim markers with a hashed installation/time-slot key. Confirm fresh grants, major-upgrade consent and list/create/prune behavior. Verify the privacy reporting grant and scheduled worker on the installed candidate. [Forge versions and consent](https://developer.atlassian.com/platform/forge/versions/)

## Remaining release proofs

- Keep Teamwork Graph and `read:graph:issue:jira` for the owner's separate [staging decision](graph-keep-or-drop.md). Confirm the installation role and consent while that scope ships.
- Verify fresh and populated native installations, restricted-user reads, current and stale approval, real Jira workflow refusal and recovery, native Rovo and MCP parity, and account lifecycle behavior in staging.
- Complete actual operator identity, policy and terms URLs, support, storage countries, agreement and prior-service retention handling before external distribution.
- Apply the owner's [README and site guide replacements](readme-proposed-changes.md), then rehearse the [judge guide](judge-guide.md) and [release checklist](checklist.md) against the exact build.
