# w2-a: native Rovo agent

Lane A. As-Found gets an agent that runs entirely inside Forge, so the Agents bonus does not depend on the
remote A2A service. Status: unproven until a staging deploy (owner step). Nothing here was deployed.

## Design
- `rovo:agent` `asfound-agent` ("As-Found look-back", 30 characters or fewer). Its prompt is a resource:
  `forge/agent/prompt.md`, declared as resource `asfound-agent-files` (path `agent`) and referenced as
  `resource:asfound-agent-files;prompt.md`. Needs Forge CLI 10.6.0 or later; the installed CLI is 14.2.0.
- `actions` lists the four existing `action` modules (`check_fit_for_use`, `run_lookback`,
  `list_suspect_results`, `explain_verdict`). They already point at the `lab-agent-*` functions, which run
  `createAgentHandler` -> `createAgentActions` -> `authorizeLabRead`. No handler was copied or changed, so the
  agent gets the same caller checks as the MCP server: verified principal and site, Browse permission,
  per-issue visibility, SELECT-only SQL, GET-only Jira, nothing saved or posted.
- `rovo:skill` `asfound-lookback-review` (`forge/skills/asfound-lookback-review/SKILL.md`) carries the
  step-by-step playbook (look-back, suspects paging, lot containment question, fit-for-use). Its
  `dependencies.tools` are the same four actions. The agent also lists the actions directly, so the floor works
  if the skill preview is unavailable on the site. The agent prompt holds role and refusals; the skill holds
  procedure.
- `rovo:agentConnector`, its endpoint, remote and scopes are untouched. The native agent never calls them.
- No new scope. The actions already run with the scopes the MCP path uses.

## Prompt rules (tested in `forge/test/agent.test.ts`)
1. Never say a physical reading flows into Jira. As-Found records no readings; values are what the lab recorded.
2. Hypotheticals are not saved. The tools have no onset or policy input; `at` on the fit check is a read.
3. Refuse rather than guess when a tool returns an error, which includes hidden or unreadable evidence.
4. No hold, approval or release by the agent. It reports the recorded requirement and points to the panel.
5. Evidence is for qualified-person disposition; no fitness claim beyond recorded refusal conditions.

## Tests
- Manifest: agent, skill and action wiring, prompt resource exists, connector/endpoint/remote/scopes unchanged.
- Prompt and SKILL.md contain the required statements and the four action keys.
- Every agent action, called through the real handler path, returns evidence for a permitted caller and nothing
  but an error (no lot, measurement or customer text) for a caller without Browse, a hidden mapped item, a moved
  item, a missing principal and a forged payload context.

## Manifest references (read 13 Dec 2026)
- rovo:agent: https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-agent/
- rovo:skill (Preview): https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/
- action: https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/

## Open
- Live proof needs a staging deploy and a Rovo chat run by the owner. Unproven: that the platform passes
  `principal.accountId` and `installContext` to action functions invoked by an agent as it does for MCP.
  If it does not, every tool refuses with "The invoking Jira user could not be verified", which fails closed.
- Rovo Skill requires `app.rovo` metadata from 5 Jan 2027 (lane K). Skill name is 24 characters, under 55.
