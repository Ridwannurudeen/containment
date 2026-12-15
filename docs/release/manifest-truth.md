# Manifest changes for the release integrator

Source baseline `b88400d`. Validate the proposed blocks against the final merged code, supported Forge CLI and cloud environment.

## Declare storage and diagnostics at the existing remote

In `forge/manifest.yml:223–233`, replace the `operations` list for `asfound-remote` and add `storage` immediately before `auth`.

```yaml
    operations:
      - compute
      - storage
      - other
    storage:
      inScopeEUD: true
```

- `compute` covers processing the Jira notebook and calculating agent responses. `invokeRemote` also requires this operation for `/notebook-trust` and `/evidence-receipts` (`forge/src/index.ts:814–845`).
- `storage` covers persisted task/context identifiers, timestamps and status, continuations with raw cloud ID and work-item key, and work-item anchor IDs and fingerprints used for trust, recovery and deduplication. It also covers approved onset timestamps, source ticket IDs and keys, and proposer and approver IDs on the active revision, plus scope hashes and sequences retained after acknowledged Reset or operator purge (`remote/src/task-store.ts`). Treat that linkable Jira and task data as in-scope end-user data, including where values are hashed. Review actual proxy, system and backup practices against this declaration before release.
- `other` covers correlated operational diagnostics and logging (`remote/src/server.ts:145–184,444–465,513,533–554`, `remote/src/log.ts:7–19`). Keep the existing remote origin, endpoint and token declarations. A single global origin provides no basis for a regional remote pinning or Runs on Atlassian claim.

[Forge remote operation and residency declarations](https://developer.atlassian.com/platform/forge/manifest-reference/remotes/)

## Keep app-property permissions and obtain upgrade consent

`forge/manifest.yml:239–240` already declares `read:app-data:jira` and `write:app-data:jira`. Keep both. The app lists Jira app entity properties, writes SQL bootstrap claim markers, and deletes selected older claim markers using the app identity (`forge/src/database.ts:314–403`, `forge/scripts/jira-openapi.json:35–65`). Verify these operations on an approved fresh install and on an administrator-consented upgrade from the existing installed version. Record the actual permission prompt and result. Test storage and remote declaration together in the final consent comparison.

[Forge major versions and scope consent](https://developer.atlassian.com/platform/forge/versions/)

## Add Rovo discovery metadata before the deployment cutoff

Under `app` in `forge/manifest.yml:1–4`, add:

```yaml
  rovo:
    tag: asfound
    description: Read calibration look-back evidence, suspect results and fitness refusal conditions.
    keywords:
      - calibration
      - look-back
      - suspect results
```

The current four MCP actions are declared at `forge/manifest.yml:6–88`. Atlassian documents the requirement from 5 January 2027 for future deployments. The proposed tag is 7 characters, description 84 and combined keywords 35. The installed Forge CLI 14.2.0 resolves manifest schema 13.7.0 for the local gate, and that schema rejects `app.rovo`. See `forge/scripts/check-manifest.mjs:22–33` and `docs/r-report.md:2425–2450`. Validate on a supporting CLI and in staging before the release freeze. Verify optional external MCP exposure with the site administrator and an authorized client.

[Rovo MCP requirement](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/) · [Metadata fields](https://developer.atlassian.com/platform/forge/manifest-reference/#rovo-metadata)

## Personal-data reporting needs implementation and consent

Add `- report:personal-data` under `permissions.scopes` with the reporting and erasure implementation if the release retains the account IDs. The baseline already stores holder, approver and evidence confirmer Atlassian IDs (`forge/src/containment.ts:96–109,273–438`, `forge/src/database.ts:238–246`) and has no reporting handler or scope. Enumerate accounts with the age of their oldest recorded personal data, follow the API's cycle, and handle refresh and erasure responses. Verify erasure or refresh across app-controlled records, mentions and evidence copies and test that recovery cannot reintroduce erased data.

[Forge personal-data reporting and lifecycle](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)

## Correct stale product copy with the source owners

- In `forge/static/index.html:119–122` and `forge/ui/src/Lab.tsx:307–311`, replace the storage help text with “Forge SQL is the authoritative notebook. Sample setup creates Jira work items for instruments, lots, failed calibrations and dated events.” See `forge/src/service.ts:725–742,847–874`.
- In the public agent card at `remote/src/server.ts:104–108`, use “Reads a failed Calibration and computes look-back evidence using recorded decision rules and the saved policy. Where configured and permitted, the agent queues evidence for Forge to post in Jira.” If the A2UI declaration is kept, in the A2UI approval card at `remote/src/agent.ts:2279–2283` use “Compute the look-back. Forge can post the evidence when this site's settings and instructions allow it.” The structured path asks for confirmation when required by Space Instructions and queues the Jira handoff only under permitted system write-back. See `remote/src/agent.ts:1745–1776,1797–1850`.
- In `remote/src/agent.ts:734,1103`, use “This task survived a restart. Send the original failure request again to continue.” At `remote/src/agent.ts:629`, use “Send the same Space Instructions or Relevant Context again to continue this restored task.” The restart database omits chat and context bodies. Live task objects can retain full text in memory. See `remote/src/task-store.ts:144–180,279–352,493–522`.
- Mark superseded checkpoint descriptions with “Historical checkpoint. See `docs/data-flows.md` for current notebook registration, retained identifiers, write-back and Reset, and `NOTICE` for the bench bridge's dependencies.” Apply to `docs/m2-remote.md:9–23`, which describes synchronous dependence, digest-only trust and comment-only confirmation, and `docs/r12-serial.md:48–55`, which predates the bench-bridge NOTICE inventory. The exact README and judge-guide replacements are in [owner-applied edits](readme-proposed-changes.md).

## Remove the A2UI extension declaration

Delete `forge/manifest.yml:204-207` (the `extensions` list with `https://a2ui.org/a2a-extension/a2ui/v0.9`). Rovo does not render A2UI cards today, so the declaration advertises a capability a judge cannot see. In the same change remove the A2UI entry from the `extensions` block of the public agent card (`remote/src/server.ts:89-96`, import at line 19) and the A2UI wording in `docs/data-flows.md:46,50-51` and `docs/privacy-policy-draft.md:17` (the "optional choice cards" text). The README proposals contain no A2UI wording. Disable or delete the card construction in `remote/src/agent.ts:2272-2358` together with `remote/src/a2ui.ts`. The text fallback already carries every question, so behaviour is unchanged, and the card-copy edit above then applies to the text fallback only. Source owners apply this with the card change, because the manifest and card should agree.

## Decide whether to keep the Teamwork Graph scope

`forge/manifest.yml:249` declares `read:graph:issue:jira`. Atlassian documents that installing or upgrading with a Graph scope needs an organization administrator and fresh consent (see `docs/r12-graph.md:30-38`). That raises the bar for a judge who only has Jira site admin rights, even if the judge never opens Graph.

- **Drop it** unless a live run on the production build shows Graph returns at least one onset candidate that direct linked Jira evidence does not. Dropping removes `forge/ui/src/graph.ts` use from What-if (`forge/ui/src/WhatIf.tsx:71-119`), the Graph paragraphs in the policy and data-flow inventory, and the organization-administrator requirement in the judge guide and checklist. Also delete `- read:graph:issue:jira` at `forge/manifest.yml:249`, the `graph` helper at `forge/ui/src/bridge.ts:66-73` and `forge/ui/src/graph.ts`, and remove the Teamwork Graph and organization-administrator text from `docs/terms-draft.md:9`, `docs/release/readme-proposed-changes.md:25,45,47,97,107`, `docs/privacy-policy-draft.md`, `docs/data-flows.md`, `docs/release/judge-guide.md` and `docs/release/checklist.md`.
- **Keep it** only with that live evidence. Then the judge guide must say an organization administrator installs the app, and every upgrade needs renewed consent.

Owner decision, due before the production candidate is frozen. The proposed README and guide text assume the scope is kept.
## Fallback: remove the remote if the remote-agent proof gate fails

The declaration at the top of this file applies only if the release keeps the remote. If the live remote-agent proof does not pass, remove it in one change (re-verify line numbers after merges):

- In `forge/manifest.yml`, delete the `rovo:agentConnector` module with its A2UI extension (lines 189-207), the `endpoint` module `a2a-json-rpc` (208-217) and the `remotes` entry `asfound-remote` (223-233). Delete `read:app-user-token` and `read:app-system-token` (247-248).
- In `forge/src/index.ts`, remove the two `invokeRemote` callbacks (lines 811-846) and the `/notebook-trust` and `/evidence-receipts` callers in `forge/src/service.ts`.
- Remove the off-Atlassian disclosures (VPS storage, logging, sub-processors) from `docs/privacy-policy-draft.md`, `docs/terms-draft.md`, `docs/data-flows.md`, `docs/release/judge-guide.md`, `docs/release/readme-proposed-changes.md` and `docs/release/checklist.md`.
- The storage and diagnostics declaration at the top of this file is then not needed.
