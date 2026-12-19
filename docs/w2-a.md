# w2-a: native Rovo agent

Lane A. An agent that runs entirely inside Forge, so the Agents bonus does not depend on the remote A2A
service. Unproven until a staging deploy (owner step). Nothing here was deployed.

## Design
- `rovo:agent` `asfound-agent` ("Containment look-back"). Prompt is the resource file `forge/agent/prompt.md`
  (resource `asfound-agent-files`, referenced as `resource:asfound-agent-files;prompt.md`; Forge CLI 10.6.0+).
- `actions` lists the four existing `action` modules (`check_fit_for_use`, `run_lookback`,
  `list_suspect_results`, `explain_verdict`). They run `createAgentHandler` -> `createAgentActions` ->
  `authorizeLabRead`, unchanged: verified principal and site, Browse permission, per-issue visibility,
  SELECT-only SQL, GET-only Jira, nothing saved or posted.
- `rovo:skill` `asfound-lookback-review` (`forge/skills/asfound-lookback-review/SKILL.md`) holds the
  procedure over the same four actions; the prompt holds role and refusals. A lot question needs the failed
  Calibration's numeric issue ID and the `run_lookback` hash.
- `rovo:agentConnector`, endpoint, remote and scopes are untouched. No new scope.

## Prompt rules (tested in `forge/test/agent.test.ts`)
1. Never say a physical reading flows into Jira; values are what the lab recorded.
2. Hypotheticals are not saved; previews exist only in the Look-back panel.
3. Refuse rather than guess when a tool errors or evidence is hidden.
4. No hold, approval or release by the agent; evidence is for a qualified person.
5. Omit unused optional inputs (no null or empty string); pass the full 64-character hash.

## Staging checks (owner)
- Platform passes `principal.accountId` and `installContext` to agent-invoked actions; else every tool
  refuses ("The invoking Jira user could not be verified"), which fails closed.
- Payload has no keys beyond `context`, and the model omits unused optionals; extra keys or null are rejected.
- Rovo Skill (Preview) deploys. If cloud lint or Marketplace review rejects it, remove the `rovo:skill`
  block and the agent's `skills:` line; the agent works on actions alone. Needs `app.rovo` from 5 Jan 2027 (lane K).

## References (read 13 Dec 2026)
https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-agent/ ,
.../rovo-skill/ (Preview), .../rovo-action/
