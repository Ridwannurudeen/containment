# R12 item 3 lane D: A2UI cards

Historical checkpoint. K2 removed this feature. The current connector uses typed text replies. See the [release manifest status](release/manifest-truth.md).

Scope: agreed plan section 3 R12 item 3 and section 7. Optional: proven on a
fresh site by Sun 13 Dec or removed in one commit. Only `remote/src/*`,
`remote/test/*`, this note and `docs/r-report.md` change. No cloud lint,
login, deployment, live test, VPS or Marketplace access. forge lint deferred.

## Sources checked before code

- A2UI extension spec v0.9, `a2ui-project/a2ui`,
  `specification/v0_9/docs/a2ui_extension_specification.md` (read 11 Dec via
  the GitHub API; `https://a2ui.org/a2a-extension/a2ui/v0.9` itself answers 404).
  URI `https://a2ui.org/a2a-extension/a2ui/v0.9`; activation by the
  extensions header or `message.metadata.a2uiClientCapabilities["v0.9"]
.supportedCatalogIds`; A2UI travels in data parts; client events are
  `{version: "v0.9", action: {name, surfaceId, sourceComponentId, timestamp,
context}}`.
- Atlassian's starter `atlassian-labs/explore-forge-remote-agent` at
  `5bddc125bb22d4b8f97e12d78029a0fbcb06ca68`: `apps/remote/src/scenario-runner.ts`
  (`agentMessage`), `apps/remote/test/scenario-runner.test.ts`,
  `apps/scenarios/demo-a2ui*.yaml`, `apps/forge/manifest.yml`. Catalog
  `com.atlassian.agentic-jira/v0_9/v1`; components `MultipleChoice` (options,
  `value: {path}`, `onChange.event`) and `ToolApproval` (tools, `value:
{path}`, `onSubmit.event`).
- `@atlaskit/a2ui-catalog@2.9.0` `catalogs/agentic-jira-v0_9-v1/catalog.json`
  (read, not installed): `MultipleChoice` value is a string array;
  `ToolApproval` value is `Record<toolId, "ALLOW" | "REJECT">`.

Where the spec and the starter differ, the starter wins because Jira is the
renderer: one data part per A2UI message (not one array part), `mediaType` and
`metadata.mimeType` `application/json+a2ui` (spec: `application/a2ui+json`),
`metadata.extensionUri` set, the text part first. Incoming parts are accepted
under either media type, as one message or an array.

## Contract

- New `remote/src/a2ui.ts` holds every A2UI constant, the declaration check,
  card payloads and reply parsing. `agent.ts` has thin seams only; `server.ts`
  advertises the extension (`required: false`) on the agent card. No new
  dependency; payloads are hand-written.
- **Declared** per turn, never stored: the `A2A-Extensions` (or legacy
  `X-A2A-Extensions`) header names the URI, or `a2uiClientCapabilities`
  lists the Jira catalog under `v0.9`. Capabilities present without that
  catalog mean no card. Restart recovery has no client request, so it is
  plain text. Nothing enters the continuation whitelist or the task store.
- **Fallback.** The full plain-text question stays part 0, unchanged, on every
  status. Cards are extra parts after it; typed replies work exactly as now.
- **Cards for existing INPUT_REQUIRED moments only**, chosen from the same
  session state `executeTurn` dispatches on:
  - bench check: `MultipleChoice` "Virtual reading (fictional simulation)" /
    "Stop" -> `virtual` / `no`; the signed envelope stays a pasted reply;
  - run the look-back, Space Instructions confirmation, measurement check,
    sample-lab reset: `ToolApproval`, one tool, ALLOW -> `yes`, REJECT -> `no`;
  - another failure on record: `MultipleChoice` replace / add / stop;
  - ambiguous instrument: `MultipleChoice` of the ids plus stop;
  - ambiguous clause: `MultipleChoice` numbered clauses plus stop.
    No card while context must be re-sent or a chat request re-entered. A click
    never accepts a check proposal: acceptance stays in Forge with a person who
    has Edit permission.
- **Replies.** A card action maps to the canonical text answer and feeds the
  existing text path; there is no second decision path. Each question gets a
  fresh `surfaceId`; actions for any other surface, unknown events or values
  outside the offered set are ignored, so a stale click cannot answer a
  re-asked question. Review change: a valid action for the open surface wins
  over accompanying text (Jira may send a label with the click) and is matched
  on the surface id, not the part's media tag; otherwise typed text is used. A
  click (an A2UI media type or an `action` part) that matches nothing re-asks
  the open question, even with label text (R12-3 review fix). The request
  metadata `X-A2A-Extensions` also declares A2UI. `invocationData`
  skips A2UI parts.
- The agent marks the extension activated on the call context when it sends a
  card, so the response echoes it.

## Removal

All code and report text land in the commits after `f93f16d`. On this
branch, `git revert --no-commit f93f16d..r12-a2ui && git commit` reverts them
newest first in one commit; after a merge, use the lane tip's hash for
`r12-a2ui`. Structurally: delete `remote/src/a2ui.ts` and
`remote/test/a2ui.test.ts`, the seams marked by the `a2ui` import in
`agent.ts` and `server.ts`, and the R12 lane D section of `docs/r-report.md`.

## Open, owner-only

- The starter says Jira needs the extension declared on the connector in the
  Forge manifest. Added at merge under the connector's `agent2Agent` (beside
  `jsonRpcTransport`; the installed 14.2.0 schema rejects it inside the
  transport): `extensions: [{uri: https://a2ui.org/a2a-extension/a2ui/v0.9,
description: A2UI, required: false}]`. Cloud lint and a deploy remain the
  owner's; removing the A2UI lane also removes these four manifest lines.
- What Jira sends on a click is not shown by any source read; the parser
  follows the spec's `action` message. Rendering on non-EAP sites is unproven.

## Verification

Failing-first tests in `remote/test/a2ui.test.ts` over the real JSON-RPC
harness: declared vs not (header, capabilities, wrong catalog), card payloads
and part order, click replies for each card, stale surface and unknown value
fallback, typed reply still working with cards on, restart recovery as plain
text. Gates: remote `npm test`; forge `npm run build` then `npm test`;
`node scripts/check-notice.mjs`.
