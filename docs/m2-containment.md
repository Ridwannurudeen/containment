# Checkpoint 6: containment and release

Scope: checkpoint 6 only. Preserve the checkpoint 5 certificate layout, timeline motion, engine arithmetic, connector identity and existing scopes. The existing Hold and Draft notice controls become functional; their temporary unavailable explanation becomes the actual containment state. No section or motion is removed.

## Record and authorization contract

- Add `forge/src/containment.ts` and a site/lot keyed Forge SQL table. Hold records bind the lot, source calibration, current policy report hash, notebook revision and a unique hold generation. Holder and second signer identities stay in Forge SQL and Jira audit comments; they never enter the remote notebook export or VPS database/logs. Jira's held property and `asfound-held` label are visible mirrors, not signature authority.
- Mutations derive site, project, source issue and actor from trusted resolver context. Recheck Browse, issue visibility and Edit on relevant items; notice creation also requires Create. A status change requires the invoking user's Transition permission. Use the existing site lease to serialize containment with Lab saves/reset. Recompute the policy report and reject stale displayed evidence before writes. An exploratory onset switch never changes the policy used for containment.
- Hold records SQL intent before Jira side effects. Preserve unrelated labels, add the evidence link and use a transition to Held/Hold only when one is available. Retrying the same evidence repairs unfinished effects without replacing the original holder. A changed investigation or explicit new hold invalidates the previous signature.
- Draft notices are ordinary work items of the configured existing type, linked to their lot. Their deterministic text contains engine results and assumptions, the source evidence link and hash, and an explicit human-send draft label. No LLM or outbound customer message. Store/recover create intent so a lost acknowledgement cannot blindly create duplicates.
- A separate person signs the current hold after reviewing its evidence. Same-person signing, stale evidence and unverified identities fail closed. Signing authorizes the release transition; it does not automatically remove the hold or transition the lot.

## Workflow gate and setup

Add a function-backed `jira:workflowValidator`. At transition time, reload authoritative SQL containment and current evidence. A held lot cannot enter the configured release status (default `Released`) without a distinct second signer for that hold and evidence. Missing, forged or stale Jira mirrors cannot supply an approval. Infrastructure errors block the guarded transition with an actionable message.

The existing admin page configures the release status. The public workflow bulk-read, capabilities, validation and update APIs support Forge rules. Add only their granular `read:workflow:jira` and `write:workflow:jira` scopes, with their admin re-consent requirement recorded in the report. Resolve the installed rule through capabilities, preserve the complete workflow and version, validate before updating, and add the gate to every transition to the release status. Do not add `manage:jira-configuration` or `manage:jira-project`. If the space/editor does not expose a compatible installed rule, give the manual workflow-editor step in the admin page and `scripts/verify-site.md`; checkpoint 7 will incorporate it in Start here. Installation and actual workflow execution remain live orchestrator checks. Sources: [workflow APIs](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-workflows/) and [validator module](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/).

## Instrument refusal

`remote/` recognizes assigned measurement intent separately from failed-calibration look-back and future daily checks. Read the authenticated Jira notebook and current instrument/reference statuses at task time. Decline expired calibration or a failed/suspect traceability chain, complete with the concrete reason and post as the app. Add optional `Calibration.validUntil` (full ISO timestamp), validated in Forge and editable on the Lab page. Absence does not invent an expiry interval. No measurement is fabricated; hardware execution belongs to checkpoint 8.

## Verification

Baseline: 290 remote and 177 Forge/UI tests, all passing. Add integration coverage for missing/distinct/repeated signers, stale/forged evidence, permissions and tenant boundaries, retry behavior, deterministic notice values, lapsed calibration and suspect ancestry. Keep all earlier tests; replace only checkpoint 5's assertion that containment is unavailable with assertions for actual behavior and explain that change in the implementation commit.

Before each commit: remote tests and local simulation; Forge/UI tests and actual builds; shared-engine parity and source hashes; TypeScript; manifest YAML/schema and client-side lint. `forge lint deferred` by the owner's non-contributor decision; no cloud lint, login or settings changes. Review independently and inspect production-build desktop/375 px screenshots before the checkpoint commit. No later checkpoint, push, deployment, tenant/VPS access or submission.
