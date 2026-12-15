# Checkpoint 4: the remote door

Historical checkpoint. See [current data flows](data-flows.md) for notebook registration, retained identifiers, write-back and Reset.

The remote service reads the current Jira notebook for each task. Assignment and workflow assignment take the Calibration's `asfound` property, including its recorded value, uncertainty, coverage, comparison point and adjustment boundary. A sentence is parsed only in chat. Both doors call the shared `reportForCalibration`/engine source; no metrology arithmetic changes here.

## Reading the notebook

Forge SQL remains authoritative for observation rows, record mappings and site settings. The installed SQL SDK has an internal Forge-runtime transport, not a verified remote SQL endpoint. Forge therefore exports its settings, mappings, measurement rows and checks into version-1, revision-qualified Calibration issue properties. The complete canonical payload has a SHA-256 revision. Each serialized chunk is at most 24 KiB; the ready index is published last. Normal mode reloads every mapped Instrument, Calibration and Lot property and validates their current identities, software-space membership, links and lot release specifications. SQL fallback supplies unmirrored records from the authenticated export and reads the mirrored Jira items. Missing/incomplete exports, changed revisions or conflicting evidence stop computation.

An issue-property digest proves consistency, not origin. Before publishing a ready index, the Forge function calls `invokeRemote("asfound-remote", { path: "/notebook-trust", ... })` with its FIT. The service accepts only an allowed app and a notebook function module key, and retains only the current revision digest per installation and space. Setup/configuration/reset revoke the previous revision before changing SQL. The reader checks the authenticated revision before following any exported chunks or mappings, then checks it again after loading. It never trusts a Jira editor's self-consistent replacement settings or a prior revision. No new scopes, manifest modules or dependencies are needed.

This registration makes notebook setup/settings changes depend on remote availability. Once configured, Forge look-back computation, results and app summaries still run without the VPS. Saving settings or finishing Create sample lab re-registers a snapshot if the service's state database was replaced. Future SQL editing paths must publish through the same transport before acknowledging a save.

## Durable state and privacy

The file SQLite database contains three tables only: redacted A2A tasks, whitelisted continuation descriptors and hashes. Its namespace hashes the verified app id, installation id, cloud id and environment id. Task/context ids must be UUIDs; descriptors retain the issue reference, site, timestamp, fixed phase and optional question/context hashes. No message/history/artifact, account id, API address/token, lab row, report, customer or procedure text is serialized. Legacy lab/report tables are removed with secure deletion and vacuum on opening; do not rely on an old VPS database as a lab archive. Authoritative evidence stays in Jira and Forge SQL.

The SDK store restores task state and lists after restart. A running structured task reloads Jira and continues when a poll supplies fresh system credentials. A paused structured task rebuilds its review question. A context-only reply finds the original durable task. A tokenless poll leaves recovery pending. Terminal status and removal of its continuation commit together; an orphan continuation never routes a reply to an unacknowledged task.

Chat text is deliberately absent from disk: a resumed chat asks for the original failure request again under the same task id. If a task had Space Instructions or Relevant Context, their hash requires the same context to be supplied again before continuing. This preserves read-only restrictions and citations without keeping personal prose. Terminal tasks retain their state after restart; their evidence is retrieved from the Jira app comment rather than stored on the service.

## Context and write-back

The deterministic agent presents supplied **Space Instructions** for human confirmation; it does not pretend to interpret arbitrary laboratory procedures. Evidence includes those instructions and the **Relevant Context for This Task** procedure/certificate links. Explicit read-only/no-comment instructions suppress write-back even when site settings enable it. Original decision rules and metrology assumptions remain authoritative. Where a person confirms, an ADF mention names the confirmer in the Jira comment only. Remote evidence has an app-authored hash/context marker; retries recover a posted comment even when its response was lost.

Context supplied on later turns accumulates with earlier instructions and citations. Descendant headings, including nested Relevant Context, stay within the enclosing section. The continuation hash covers this cumulative context. On restart, subscriptions attach before automatically resumable work runs on the same scoped bus as poll recovery. Paused/context-dependent reconstruction stays off reply buses and returns a fresh snapshot; concurrent recovery callers await the same reconstruction. A terminal result discovered during detached reply reconstruction is forwarded to the caller's bus.

`ALLOWED_APP_IDS` is a comma-separated UUID/ARI allow-list. The legacy single `FORGE_APP_ID` is used only when the list is unset. FIT signature/issuer, an allowed `app.id`, and the matching JWT audience are all required. Tasks and trusted revisions remain isolated between twins and installations. Production policy/write-back come from the Forge configuration, never global policy/write-back environment variables. Chat reset directs users to the existing administrator-only Forge configuration page.

## Verification boundary

All tests use fictional records, local keys and mocked Jira transport. The installed `@forge/api` 8.5.1 source verifies the `invokeRemote` API, but the live FIT function-module key shape, system-token grants, export writes and poll-token delivery require the separately approved site checklist. No tenant/VPS request, deployment, Forge login/settings change or cloud lint is part of this checkpoint. **forge lint deferred** under the owner's non-contributor-account decision.
