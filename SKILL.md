---
name: containment-evidence
description: Read calibration look-back evidence from Containment, a Jira app, through Atlassian MCP. Use when someone asks what a failed calibration affects, which lots or customers need review, why Jira refuses a release, or whether an instrument has recorded reasons not to use it.
---

# Read Containment evidence with your own agent

Containment is a Jira app for labs and regulated manufacturers. When a calibration fails, it shows which readings, lots and customers need another look. Its five tools let an agent read that evidence as the person who signed in. They save and post nothing.

## Turn it on (site administrator, once)

1. Open Atlassian Administration > Apps > Sites, then choose the site.
2. Open Connected apps > Containment > Details > Tools.
3. Choose Enable tools.

## Connect

- Address: `https://mcp.atlassian.com/forge/9b3a3d1a-3898-4fa6-b7b0-84d8d622eb52`
- Sign in with Atlassian. The tools show only what that person may see in Jira.

## The five tools

Leave out any optional input you do not use. Never send null or an empty string.

| Tool | Inputs | Use it to |
| --- | --- | --- |
| `list_open_investigations` | none | List failed calibrations the person can open, with flagged unshipped lots and approval state |
| `run_lookback` | `issueId` (required) | Work out the current evidence for one failed calibration |
| `list_suspect_results` | `issueId` (required), `hash`, `offset` | List the affected readings, at most 100 a page |
| `explain_verdict` | `issueId` and `hash` (required), then exactly one of `measurementId` or `lotId` | Explain one reading, or one lot and its approval |
| `check_fit_for_use` | `instrumentId` (required), `at` (ISO 8601 time) | Read recorded reasons not to use an instrument |

`issueId` is the Jira key of the failed calibration, such as `LAB-7`, never the key of a lot.

## Order of use

1. Call `list_open_investigations`. If it returns several, ask which one the person means. If it returns none, ask for the Jira key. Never guess a key.
2. Call `run_lookback` with that `issueKey` as `issueId`. Keep `continuationHash` from the reply.
3. Call `explain_verdict` with the same `issueId`, the full `continuationHash` as `hash`, and one `lotId` or `measurementId`.
4. For the full list, call `list_suspect_results` with the same `issueId` and `hash`. Pass `nextOffset` as `offset` until it is null.
5. If a tool says the evidence changed, call `run_lookback` once more and drop the earlier answer.

## What approvalState means

| Value | Meaning |
| --- | --- |
| `none` | No hold for this failed calibration is recorded that you can see. Another calibration may still hold the lot |
| `awaiting` | Second-person approval is still missing for at least one cause. Follow `release.requiredAction` from `explain_verdict` |
| `current` | A second person approved the current evidence. Jira still checks the release |
| `stale-hold` | The hold covers earlier evidence and was not approved. Renew or clear it, as `release.requiredAction` says |
| `expired` | The approval covers earlier evidence, so it no longer counts. Renew or clear the hold, as `release.requiredAction` says |
| `approval-interrupted` | An approval was started and not finished. The person who started it must finish |
| `repair` | The hold, its Jira marker or its mapping does not match. It needs repair first |
| `different-source` | The recorded hold belongs to a different failed calibration |

For a lot, `explain_verdict` also returns `release.requiredAction`: who may act, where, and the steps. Repeat it as given.

## Hard rules

- These tools never hold, approve or release. People do that in Jira.
- Never tell anyone that a lot is safe, cleared or ready to ship. Report the evidence and its approval state.
- If Jira refuses the move to Done, report the reason word for word and stop. Do not try another status or another route.
- No recorded reason against an instrument does not mean it is fit for a measurement.
- Quote the Jira key and the evidence revision you read. Equal totals can hide a different lot or customer.
- If a tool refuses or returns nothing, say so. Do not fill the gap from memory.
