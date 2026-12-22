# Manifest and platform notes

## Native release

The release runs only on Forge and Jira. `forge/manifest.yml` declares native Rovo with its skill and five actions, Atlassian MCP exposure, Jira panels and pages, SQL, the release validator, Jira update handling and scheduled reconciliation. It declares no connector, external endpoint or remote origin, and no `read:app-user-token` or `read:app-system-token` scope. `npm run check:manifest` rejects remote transport and publication code.

The native Rovo agent and MCP tools use `check_fit_for_use`, `run_lookback`, `list_suspect_results`, `explain_verdict` and `list_open_investigations`. They return caller-visible current evidence, including the hash needed for subsequent explanations. They save and post nothing. Holds, approval, notice drafts and saved assessment comments use the authorized Forge paths.

## Rovo metadata and validation

`app.rovo` supplies the native skill and MCP discovery metadata. Atlassian requires it for new deployments with either module starting 5 January 2027. The installed Forge CLI 16.1.0 uses schema 13.10.0, which rejects this documented field. The locally installed schema 13.9.1 also rejects it. [Manifest metadata](https://developer.atlassian.com/platform/forge/manifest-reference/#rovo-metadata) · [Rovo Skill](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/) · [Rovo MCP](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/)

`node scripts/check-manifest-schema.mjs`, run from `forge/` with a CLI that accepts the field, validates the exact manifest against that CLI's bundled schema, reports the manifest SHA-256 and schema version, and exits nonzero on rejection. That check is pending. The local wrapper skips direct schema validation.

The native tool definitions establish source capability. Self-test's optional **Rovo/MCP handlers** row invokes the app's own read-only `run_lookback` handler on the sample failure; it does not check Rovo chat or MCP Connected apps. On the judged build a Rovo agent answer was seen, an outside MCP client read the evidence, and Jira refused that client's attempts to release the held lot, before approval and on a stale approval ([live receipts](live-receipts.md), `L5-rovo-answer`, `L8-mcp-read`, `L9-mcp-refusal`, `L15-mcp-stale-refusal`).

## Release settings and approval limits

Configure exposes **Additional release statuses (optional)**, **QA approver group (optional)** and **Extra fit-for-use refusal statuses (optional)** (under **Advanced settings**). Each status list accepts up to 50 entries, one per line. Install and inspection require every transition into every configured release status to carry this installation's enabled validator. If any status has no incoming transition, complete coverage is refused and install changes nothing. Reinstall after changing release statuses. **Workflow protection** combines one recorded Jira refusal and unchanged lot status with separately inspected coverage of all configured release transitions; it does not attempt every transition.

Changing settings makes outstanding release approvals stale until a fresh hold on current evidence is approved. Stale Configure saves, including a **Run guided setup** run with an edit to save, are refused with "Settings changed in another tab. Reload before saving." A Configure page that sends no settings version is refused with "Configure was updated. Reload the page before saving." **Reload** fetches current settings without saving the old draft or resuming the walkthrough; a clean **Run guided setup** skips the save step. Extra fit-for-use refusal statuses affect the read-only fitness check, not the release gate.

The optional QA group takes the Jira group name (case and surrounding spaces ignored), not its ID; a misspelled name refuses every approval. Release approvals from both the Calibration and lot panels, and onset approvals, refuse callers outside that group. Group membership is not re-checked after approval of current evidence. When the panel confirms the viewer is outside the group, it disables otherwise available release and onset approval buttons and shows the reason. If the panel lookup fails, approval buttons keep their usual state and the server checks membership independently when approval is attempted. A saved onset whose approval group differs from the current setting stops narrowing the suspect window, and the gate assesses lots against the unpinned window until the onset is proposed again and a different person approves it under the current rules (a member of the current QA group when one is set). An unstamped approval remains valid while no group is configured. Leave **QA approver group (optional)** blank (under **Advanced settings**) for the one-person fictional sample.

The lot panel offers **Hold**, **Repair hold**, **Approve release** and **Clear stale hold** per source as applicable. Clearance checks the displayed revision and requires lot Edit and Add comments, but no second person. It refuses while the source still flags the lot or any other flagging cause lacks current approval. Other stale holds must be cleared separately. It never moves Jira status. Notice actions remain on the failed Calibration's panel.

## Privacy and upgrade

Configuration and actor-linked state belong in authorized Forge SQL. Jira containment markers omit holder and approver identities. The privacy account ledger records retrieval age and due reporting state. The hourly privacy worker reports accounts with the manifest's `report:personal-data` permission and processes account closure/update responses with erasure and release-safe invalidation. The [data inventory](../data-flows.md) lists every store. [Forge privacy guidelines](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)

Saved-onset approval and draft withdrawal use existing Forge SQL and Jira grants. Saved onset stays in protected SQL and uses the privacy account ledger for both real participants. Calculation semantics version 2 requires renewed review and approval for version-1 holds, including cases with matching evidence identifiers.

Jira lot properties use a fixed customer marker. For a Jira-mode conflict, the worker stores the two customer values, the original project and lot identity, and the observation time in protected SQL before redacting the Jira property. Current reports and notice drafts stop until an administrator resolves the conflict. Assessment properties contain only the evidence hash. Pause direct Jira property edits during the upgrade because Jira reads and writes are separate requests. [Jira entity property guidance](https://developer.atlassian.com/cloud/jira/platform/jira-entity-properties/)

Configure's **Lot customer conflicts** lists affected lots without loading customer names. **Review customer** calls `legacyLotCustomer` with `{ issueId }` and displays **Jira value**, **Lab record value** and any **Earlier Jira value**, plus a version token held by the page. Review alone writes nothing. **Keep Jira value** or **Keep lab value** submits `{ issueId, version, use: "jira" }` or `{ issueId, version, use: "sql" }`. The caller needs Administer Jira, Browse Projects, access to the mapped lot and Edit Issues on it. The resolver rejects stale versions and records the selected customer in Forge SQL. Reload and review a changed conflict again before choosing.

The privacy function has a 25-second Forge timeout. Its worker reserves time for lease release and checkpoints comment scans between invocations. When Reset encounters an ambiguous 404, the original issue and project IDs stay in protected SQL so later visibility can permit cleanup of the surviving item. [Forge scheduled function timeout](https://developer.atlassian.com/platform/forge/manifest-reference/modules/function/) · [Jira comment access](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/#api-rest-api-3-issue-issueidorkey-comment-get)

`read:app-data:jira` and `write:app-data:jira` serve cold SQL coordination. Their app-property values are boolean claim markers with a hashed installation/time-slot key. [Forge versions and consent](https://developer.atlassian.com/platform/forge/versions/)

## Still pending live proof

- Teamwork Graph uses `read:graph:issue:jira`, so an organization administrator has to install and consent. Self-test runs a browser probe as the current user only with a ready sample in Jira records mode. An empty answer leaves Graph **not confirmed**; Preview availability, consent and graph access can differ by user. Direct linked Jira evidence remains the fallback.
- Populated upgrades, restricted-user reads, release refusal for people outside the QA group, full parity of all five tools for an external MCP client and account lifecycle behavior are covered by offline tests and pending live proof.
- The full list is under Pending live proof in the [README](../../README.md).
