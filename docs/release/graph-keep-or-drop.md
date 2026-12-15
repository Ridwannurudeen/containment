# Teamwork Graph release decision

**Recommended: drop unless staging proves an additional candidate.** On the exact candidate build, compare direct Jira links and Graph under the same user's access. Keep Graph if the user can verify at least one eligible dated onset candidate absent from the direct results. Record the source work item, its date, and the outcomes for a permitted and a denied user. A date is an input for exploration.

Ranges refer to K2. Match named sections after integration.

## Keep

- Retain `read:graph:issue:jira` at `forge/manifest.yml:285`, the optional Graph diagnostic in `forge/src/setup.ts:114–120`, and the paths in the table below. Use an organization administrator for fresh installation and renewed consent when introducing the scope. Verify **Administer Jira** separately for setup. [Teamwork Graph installation requirements](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/)
- Record the extra candidate, access result and consent receipt in `docs/release/checklist.md:10–11,16,30,56,63`. Update the Graph instructions in `docs/release/judge-guide.md:8,22` and `docs/release/readme-proposed-changes.md:25,45,47,98,108` for the owner-maintained README and site guide. Confirm the information sent to Graph remains accurate in `docs/data-flows.md:16`, `docs/privacy-policy-draft.md:9,15,40` and `docs/terms-draft.md:9`.

## Drop

| Files and ranges | Change |
| --- | --- |
| `forge/manifest.yml:285`; `forge/src/setup.ts:114–120` | Remove the Graph scope and optional Graph readiness entry. |
| `forge/ui/src/graph.ts:1–74`, `bridge.ts:4,66–73`, `client.ts:1,15`, `WhatIf.tsx:21,48,71–119,170`, `Panel.tsx:135–149,195–215,252–253,950–952` | Remove the Graph transport, call, and Graph-only source and failure indicators. Keep direct linked Jira evidence, manual onset preview and bench proposals. |
| `forge/src/index.ts:563–596`; `forge/src/service.ts:258–264,1454–1618` | Remove `graphIssueIds` validation and forwarding, Graph-derived candidates and Graph counts. Keep direct-link candidate extraction, caller-authorized Jira checks, sorting, and read-only previews. |
| `forge/test/agent.test.ts:108–135`, `setup.test.ts:306`, `lab-resolver.test.ts:46–86,429–434`, `service.test.ts:5978–6100`; `forge/ui/test/bridge.test.ts:23`, `r10-components.test.tsx:25,1154–1352`, `r12-graph.test.ts:1–98` | Remove Graph-only fixtures and tests and update exact scope and response assertions. Retain tests for direct candidates, restricted linked items and virtual What-if. Verify the 14 July direct-link preview with the release build. |
| `docs/data-flows.md:16`, `docs/privacy-policy-draft.md:9,15,40`, `docs/terms-draft.md:9`, `docs/release/judge-guide.md:8,22`, `checklist.md:10,16,30,56,63`, `readme-proposed-changes.md:25,45,47,98,108` | Remove Graph access, feature and installer claims while keeping direct linked Jira evidence. Use the resulting wording when replacing `README.md` and `scripts/verify-site.md`. Verify the approved build's ordinary Jira admin installation and consent path. |
