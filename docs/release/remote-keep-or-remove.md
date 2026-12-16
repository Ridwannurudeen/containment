# Native-only release decision

The owner selected native Forge plus native Rovo on 15 December 2026. K3 removes the external agent connector, endpoint, remote declaration, app-token scopes, runtime registration and receipt callbacks, notebook export publication, and synchronization status.

`remote/` remains archived historical source outside the judged Forge release and is excluded from the release gates: under the native-only K3 decision, the Forge Notebook and evidence-receipt interfaces were removed, so `remote/test/r8-writer.test.ts` no longer compiles against `forge/src/`, and `remote/src/` is not built or shipped in the Forge release. Its service deployment, A2A tasks, streaming, recovery, remote chat, signed health monitor and bench acquisition are outside the release. See the [native judge guide](judge-guide.md) and [manifest status](manifest-truth.md).

## Native capabilities and claim changes

| Previous capability or claim | Native release path |
| --- | --- |
| Calculate a failed calibration's look-back and explain affected results | Look-back and Lab use the deterministic shared engine. Native Rovo and MCP call `run_lookback`, `list_suspect_results` and `explain_verdict` against caller-visible evidence. |
| Refuse an instrument with failed, suspect or expired calibration ancestry | `check_fit_for_use` returns recorded refusal reasons at an assessment time. Missing expiry cannot establish fitness. The action takes no physical reading. |
| Save evidence and post a Jira summary | Human-authorized Forge operations and platform reconciliation maintain the saved assessment and app-owned summary according to the saved write-back mode. Native Rovo actions are read-only. |
| Hold, approve, draft a notice, reject stale approval | Authorized human actions in the Forge panel and the Jira workflow validator. The actual transition requires staging proof. |
| Assignment, @mention or workflow-added external teammate | Removed from release instructions. Native agent availability must be demonstrated through its supported Rovo entry point on the exact candidate. Connector-specific invocation claims are withdrawn. |
| Context-confirmation conversation and confirmed remote Jira post | Removed from the judged feature claims. Historical evidence remains subject to access and privacy reconciliation. |
| A2A task polling, streaming and restart recovery | Removed from release claims. Native Rovo owns its platform conversation behavior. |
| Signed bench input or virtual reply in the external task | Removed from release claims. What-if offers a local hypothetical input. `bench-bridge/` is retained source and its tests continue. A shipping acquisition-to-acceptance path is unproven. |
| Existing structured check proposal acceptance | The separately authorized Forge path may review an existing supported Jira proposal. This establishes no native proposal generator or bench connection. |

## Upgrade and former service data

Verify populated upgrades preserve authorized notebook records, saved assessments, amendments and release safety while reconciling old notebook indexes, chunks and actor-bearing properties. Record interrupted cleanup and retry outcomes in the release evidence.

Removing the connector does not erase a previously deployed service's SQLite, process memory, logs, backups or user-held copies. Before retiring an earlier service, the owner must arrange its historical retention and deletion duties and record the outcome. K3 performs no operation on that service. Current release disclosures distinguish those prior-version records from the native application.

Teamwork Graph remains in this candidate. Its separate [staging decision](graph-keep-or-drop.md) still applies.
