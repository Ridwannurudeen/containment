# Teamwork Graph release decision

**Decision (19 December 2026): keep Teamwork Graph and make it add value.** This replaces the earlier recommendation to drop it.

Teamwork Graph now surfaces onset clues that direct Jira links miss. It finds the failed standard's parent work item, sibling work items under the same parent, and items two links away, and labels each result with the source that found it (`Teamwork Graph: same parent`, `Teamwork Graph: linked`, `Teamwork Graph: two links away`). On the `mass-v3` sample it adds one clue that direct links do not: a fictional maintenance follow-up dated 14 July 2026 09:00 UTC, linked to the asset-tag ticket and two links from the failed standard. The line above the candidates reads `Jira links read. Teamwork Graph found 1 candidate that direct links did not.`, and choosing that marker shows the same preview as the asset-tag ticket. It is an exploration clue only and never offers to save an onset.

## Live check gate

Keeping Graph does not close the live check. Before release, run the Teamwork Graph steps on the release candidate as written in the [judge guide](judge-guide.md) (Optional section, Teamwork Graph paragraphs) and record the result against the Graph entries in the [release checklist](checklist.md). The build keeps `read:graph:issue:jira` (see [manifest truth](manifest-truth.md)). Installation and renewed consent need an organization administrator; verify **Administer Jira** separately for setup. Record the live candidate result, the source work item and its date, the outcomes for a permitted and a denied user, and the consent receipt in the checklist. If a Graph query is refused, the panel keeps everything already found and direct linked Jira evidence remains the fallback.

## History: earlier analysis (superseded)

The text below is the earlier keep or drop analysis, kept for history. It no longer states the decision.

**Earlier recommendation: drop unless staging proves an additional candidate.** On the exact candidate build, compare direct Jira links and Graph under the same user's access. Keep Graph if the user can verify at least one eligible dated onset candidate absent from the direct results. Record the source work item, its date, and the outcomes for a permitted and a denied user. A date is an input for exploration.

References below were verified at `d4a0d4e`; match named symbols after integration.

### Keep

- Retain `read:graph:issue:jira` at `forge/manifest.yml:249`, the optional Graph diagnostic in `forge/src/setup.ts:173-179`, and the paths in the table below. Use an organization administrator for fresh installation and renewed consent when introducing the scope. Verify **Administer Jira** separately for setup. [Teamwork Graph installation requirements](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/)
- Record the extra candidate, access result and consent receipt in `docs/release/checklist.md:16-17,21,33,38,42,68,75`. Update the Graph instructions in `docs/release/judge-guide.md:24,39,63,76,80,82,100` and `docs/release/readme-proposed-changes.md:24,65,87,89,110,143,153` for the owner-maintained README and site guide. Confirm the information sent to Graph remains accurate in `docs/data-flows.md:17`, `docs/privacy-policy-draft.md:9,17,49` and `docs/terms-draft.md:9,17`.

### Drop

| Files and ranges | Change |
| --- | --- |
| `forge/manifest.yml:249`; `forge/src/setup.ts:173-179` | Remove the Graph scope and optional Graph readiness entry. |
| `forge/ui/src/graph.ts:1-247`, `forge/ui/src/bridge.ts:4,81-88`, `forge/ui/src/client.ts:1,30`, `forge/ui/src/WhatIf.tsx:23,50-55,102-107,128-173,232-234`, `forge/ui/src/Panel.tsx:115-122,223-243,284-288,303-337,1193-1198` | Remove the Graph transport, call, and Graph-only source and failure indicators. Keep direct linked Jira evidence, manual onset preview and bench proposals. |
| `forge/src/index.ts:849-900`; `forge/src/service.ts:526-537,2026-2043,2098-2188,2221-2288` | Remove `graphIssueIds` validation and forwarding, Graph-derived candidates and Graph counts. Keep direct-link candidate extraction, caller-authorized Jira checks, sorting, and read-only previews. |
| `forge/test/agent.test.ts:109-126`, `forge/test/setup.test.ts:344-360`, `forge/test/lab-resolver.test.ts:53-132,478-494`, `forge/test/service.test.ts:5600-5876`; `forge/ui/test/bridge.test.ts:23`, `forge/ui/test/r10-components.test.tsx:29-30,1229-1619`, `forge/ui/test/r12-graph.test.ts:1-382` | Remove Graph-only fixtures and tests and update exact scope and response assertions. Retain tests for direct candidates, restricted linked items and virtual What-if. Verify the 14 July direct-link preview with the release build. |
| `docs/data-flows.md:17`, `docs/privacy-policy-draft.md:9,17,49`, `docs/terms-draft.md:9,17`, `docs/release/judge-guide.md:24,39,63,76,80,82,100`, `docs/release/checklist.md:16-17,21,33,38,42,68,75`, `docs/release/readme-proposed-changes.md:24,65,87,89,110,143,153` | Remove Graph access, feature and installer claims while keeping direct linked Jira evidence. Use the resulting wording when replacing `README.md` and `scripts/verify-site.md`. Verify the approved build's ordinary Jira admin installation and consent path. |
