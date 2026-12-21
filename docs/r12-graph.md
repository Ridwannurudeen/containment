# R12 item 1, lanes A and C: graph onset candidates

Scope: agreed plan section 3, R12 item 1: `requestTeamworkGraph()` with the
Jira-link fallback, no page-owner query. Optional; proven on a fresh site by
Sun 13 Dec or removed in one revert (below). The R10 Jira-link candidates
stay the full fallback and are always read.

## What the primary sources confirm (read 11 Dec 2026)

- Installed `forge/node_modules/@forge/bridge` **7.4.0**,
  `out/requestTeamworkGraph/index.d.ts`:
  `requestTeamworkGraph(query: string, variables?: Record<string, unknown>):
Promise<TeamworkGraphResult>`, where `TeamworkGraphResult` is
  `{ data?: Record<string, unknown> | null; errors?: Array<Record<string, unknown>> }`
  (`out/types.d.ts`). It is exported from the package root.
- https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestTeamworkGraph/ :
  Preview; Custom UI or UI Kit; "Calls always run as the current user";
  `data` may be partial when `errors` is present, so both must be checked.
- https://developer.atlassian.com/platform/teamwork-graph/curated-queries/ :
  curated field `jiraWorkItemHierarchy(id: ID!, kinds: [JiraWorkItemHierarchyKind!])`
  with kinds `CHILD`, `PARENT`, `BLOCKS`, `BLOCKED_BY`, `LINKED`; every curated
  field takes `first` and `after`; "Curated queries cap `first` at 25";
  Relay `edges { node }` and `pageInfo { hasNextPage endCursor }`. No query
  registration is needed for curated fields.
- https://developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/JiraWorkItem :
  `issueId: ID` (numeric issue id), `key`, `summary`, `createdAt`, `dueAt`.
- https://developer.atlassian.com/platform/teamwork-graph/understanding-aris/ :
  `ari:cloud:jira:{siteId}:issue/{issueId}`; site id is the cloud id
  (`view.getContext().cloudId`, `FullContext.cloudId` in the installed types).
- https://developer.atlassian.com/platform/teamwork-graph/scopes/ :
  `read:graph:issue:jira` for `JiraWorkItem`. The query starts from and
  returns only work items, so this is the one scope. "A query that reads an
  object type you weren't granted comes back successful and empty"; admins can
  toggle scopes; new scopes need every installation to consent again.
- https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/ :
  "Installing apps with the Teamwork Graph scopes requires organization
  administrator permissions"; Preview may change with one month's notice;
  data accessed through the API is not to be egressed.

## Design

1. `forge/manifest.yml`: add `read:graph:issue:jira`. No other module,
   scope or egress. No user, page-owner or Confluence query.
2. `forge/ui/src/graph.ts` (new): the curated query, read as the current user
   from the standard's ARI with the link kinds only (`LINKED`, `BLOCKS`,
   `BLOCKED_BY`; review fix: parent and child excluded), `first: 25`,
   following `endCursor` for at most 8 pages (200 items, the existing
   link cap). Only `issueId` is taken from each node; key, summary and dates
   are never trusted from the graph. Any `errors`, a missing cloud id or a
   malformed reply throws. The result never claims completeness: a silently
   missing scope looks exactly like no links.
3. `forge/ui/src/{client,bridge}.ts`: an optional `graph` capability on the
   client (`cloudId()`, `query()`), wired to `view.getContext()` and
   `requestTeamworkGraph`. Clients without it never call the graph.
4. `forge/ui/src/WhatIf.tsx`: the Jira-link context request is unchanged and
   shown as soon as it returns. In parallel the graph is read for the
   failure's standard; if it returns item ids, `onsetCandidates` is requested
   again with `graphIssueIds`. Only a successful merged reply replaces the
   context. A graph or merged-request failure keeps the Jira-link context and
   marks the graph unavailable. Stale replies are discarded as today.
5. `forge/src/index.ts`: `onsetCandidates` accepts optional `graphIssueIds`,
   at most 200 unique numeric ids, else it refuses with a reload message.
   `whatIf` is unchanged.
6. `forge/src/service.ts`: `investigationContext` takes the graph ids, reads
   each through the same user-scoped `readIssue`, and applies the same R10
   rules: configured software space, not a lab record, inside the suspect
   window, dated by `asfound-event`, then due date, then created. Candidates
   are deduplicated by issue key; the contract stays
   `{issueKey, date, dateSource, summary}` plus `source`:
   `"jira-link"` when the standard links it (also found by the graph), else
   `"teamwork-graph"`. Nothing is written or sent off the platform.
7. `forge/ui/src/Panel.tsx`: graph-only candidates are marked "Teamwork
   Graph". A successful Graph read reports any additional candidates and notes
   that Graph can omit items. A Graph read failure after a successful Jira-link
   read shows "The investigation is complete using Jira links. Teamwork Graph
   adds hierarchy context when available." A failed merged request shows
   "Teamwork Graph items could not be checked; Jira links only."

## Tests first

Failing tests before code: service (merge, dedupe, source marker, same filters
for graph ids, Jira links still read with no graph ids); resolver (bounded,
numeric, unique `graphIssueIds`); `graph.ts` (query, variables, ARI,
pagination cap, `errors`, malformed and missing-scope-empty replies); UI
(merged candidates marked, Jira links shown when the graph throws or the
merged request fails, exact fallback wording, no graph call without the client
capability).

## Removal

Everything lands in one implementation commit, after this note. Removing it:
`git revert <that commit>` restores the R10 behaviour and drops the scope.
`docs/r-report.md` records the hash.

## Owner-only and open

Not proven live: whether `jiraWorkItemHierarchy` `LINKED` returns the seeded
event links on a demo site (a live bug thread reports seeded demo data
missing from the graph), the org-admin install, and admin re-consent for the
new scope on existing installs (a major version). The fresh-site proof by
13 Dec is the owner's. **forge lint deferred.** No cloud lint, login,
deployment, push, live test, VPS or Marketplace action.
