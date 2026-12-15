# Release manifest status

## Remote data declaration applied

`forge/manifest.yml:255–269` declares `compute` for notebook processing, look-back and Forge remote calls, `storage` for retained task, actor, anchor, continuation and receipt data, and `other` for operational diagnostics. The app declares `storage.inScopeEUD: true` for the linkable Jira and task records. The existing origin is a single URL, so the release has no evidence of remote realm pinning. See the [data flows](../data-flows.md) and [Forge remote reference](https://developer.atlassian.com/platform/forge/manifest-reference/remotes/).

- `compute` covers processing the Jira notebook and calculating agent responses. `invokeRemote` also requires this operation for `/notebook-trust` and `/evidence-receipts` (`forge/src/index.ts:814–845`).
- `storage` covers persisted task/context identifiers, timestamps and status, continuations with raw cloud ID and work-item key, and work-item anchor IDs and fingerprints used for trust, recovery and deduplication. It also covers approved onset timestamps, source ticket IDs and keys, and proposer and approver IDs on the active revision, plus scope hashes and sequences retained after acknowledged Reset or operator purge (`remote/src/task-store.ts`). Treat that linkable Jira and task data as in-scope end-user data, including where values are hashed. Review actual proxy, system and backup practices against this declaration before release.
- `other` covers correlated operational diagnostics and logging (`remote/src/server.ts:145–184,444–465,513,533–554`, `remote/src/log.ts:7–19`). Keep the existing remote origin, endpoint and token declarations. A single global origin provides no basis for a regional remote pinning or Runs on Atlassian claim.

The connector asks questions and takes replies in text. Its manifest and public A2A metadata advertise no card extension. Public skill copy reflects that the agent queues eligible evidence for Forge to post in Jira. Recovered tasks can ask for the original request or context again because persisted task state omits the conversation and context bodies.

## Rovo discovery metadata applied

`forge/manifest.yml:5–12` declares `app.rovo` for the native skill and MCP tools. The tag has 7 characters, the description 84, and the keyword strings total 35 characters. Atlassian documents an 8-character tag limit, a 100-character description limit and a 50-character combined keyword limit. The new metadata applies to future deployments from 5 January 2027. [Manifest metadata](https://developer.atlassian.com/platform/forge/manifest-reference/#rovo-metadata) · [Rovo Skill](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/) · [Rovo MCP](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/)

Direct validation rejects `app.rovo` with schema 13.10.0 bundled in CLI 16.1.0 and with project schema 13.9.1. The unchanged `npm run check:manifest` passes on CLI 16.1.0 because its client-side manifest linters skip schema validation. The release still needs an upstream validator that accepts the exact manifest with schema checking enabled and staging validation. Verify external MCP tool enablement with the administrator and an authorized client.

## Account data and consent

`forge/manifest.yml:275–276,286` retains `read:app-data:jira` and `write:app-data:jira` for cold SQL claims and adds `report:personal-data` for the Forge Personal Data Reporting API. Verify a fresh grant and a consented major upgrade from the installed version. Record both permissions prompts, storage classification, and the cold SQL claim list, create and prune results. [Forge versions and consent](https://developer.atlassian.com/platform/forge/versions/)

The new scope grants API access. The reporting and erasure lifecycle still needs implementation before release. Account holders, signers and confirmers persist across SQL records and Jira evidence. Remote task digests can also be linked to an account within a site. Record the oldest retrieval time per account (the confirmer table currently has no timestamp), exclude the fictional technician marker and unknown accounts, batch at most 90 accounts, and durably track cycles using the returned reporting interval. Handle closed and updated responses across app-controlled holds, approvals, confirmers, evidence comments and mentions, remote state and recovery. Prove that recovery cannot restore erased personal data. The existing remote deletion endpoint is installation-wide and has no Forge uninstall caller. [Forge personal-data reporting and lifecycle](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)

The lifecycle implementation needs a coordinated Forge and remote change. In `forge/src/database.ts`, add timestamped account inventory and durable reporting and response state, including populated installations. Connect the scheduled worker in `forge/src/index.ts` and handle response intervals and retry timing. In `forge/src/service.ts`, `containment.ts` and the Jira evidence paths, preserve release safety when updating or erasing identifiers and prevent archived comments or handoffs from repopulating erased confirmers. In `remote/src/task-store.ts`, `agent.ts` and `server.ts`, add authenticated account-scoped cleanup of task state and continuations, including writes in flight. Verify historical upgrades, partial failures, replay and fresh writes in separate tenants before closing this release item.

## Integration handoff

- The owner decides whether to keep [the remote agent](remote-keep-or-remove.md) and [Teamwork Graph](graph-keep-or-drop.md) after staging.
- In the next UI lane, update the SQL-mode help text in `forge/static/index.html:156–157` and `forge/ui/src/Lab.tsx:317–318` to “Forge SQL is the authoritative notebook. Sample setup creates Jira work items for instruments, lots, failed calibrations and dated events.” The current source creates those mirrors in `forge/src/service.ts:773–818,853–928`.
- See the [judge rehearsal](judge-guide.md), [README and site guide proposals](readme-proposed-changes.md) and [release checklist](checklist.md).
