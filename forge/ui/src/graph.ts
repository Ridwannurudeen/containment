import type { requestTeamworkGraph } from "@forge/bridge";

/** Teamwork Graph reads, always as the current user (Preview). */
export interface TeamworkGraph {
  cloudId(): Promise<string>;
  query: typeof requestTeamworkGraph;
}

/**
 * Curated query; curated queries cap `first` at 25. Link relations only, as
 * R10's "linked to the failed standard"; parent and child are excluded.
 */
export const LINKED_WORK_ITEMS = `query asfound_linkedWorkItems($id: ID!, $after: String) {
  jiraWorkItemHierarchy(id: $id, kinds: [LINKED, BLOCKS, BLOCKED_BY], first: 25, after: $after) {
    edges {
      node {
        ... on JiraWorkItem {
          issueId
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}`;

/** 8 pages of 25: the same 200-item bound as the standard's Jira links. */
export const GRAPH_PAGES = 8;

/**
 * Numeric ids of work items the graph relates to `issueId`. A missing or
 * disabled scope returns success with rows omitted, so an empty or short
 * result never means the item has no other context.
 */
export async function linkedIssueIds(
  graph: TeamworkGraph,
  issueId: string,
): Promise<string[]> {
  const id = `ari:cloud:jira:${await graph.cloudId()}:issue/${issueId}`;
  const found = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < GRAPH_PAGES; page++) {
    const reply = await graph.query(
      LINKED_WORK_ITEMS,
      after === undefined ? { id } : { id, after },
    );
    if (reply.errors?.length)
      throw new Error("The Teamwork Graph refused the linked-item query.");
    const hierarchy = reply.data?.jiraWorkItemHierarchy as
      | {
          edges?: unknown;
          pageInfo?: { hasNextPage?: unknown; endCursor?: unknown };
        }
      | undefined;
    if (!hierarchy || !Array.isArray(hierarchy.edges))
      throw new Error("The Teamwork Graph reply was not understood.");
    for (const edge of hierarchy.edges as {
      node?: { issueId?: unknown } | null;
    }[]) {
      const value = edge?.node?.issueId;
      if (value === undefined || value === null) continue;
      if (typeof value !== "string" || !/^\d+$/.test(value))
        throw new Error("The Teamwork Graph reply was not understood.");
      if (value !== issueId) found.add(value);
    }
    const next = hierarchy.pageInfo?.endCursor;
    if (hierarchy.pageInfo?.hasNextPage !== true || typeof next !== "string")
      break;
    after = next;
  }
  return [...found];
}
