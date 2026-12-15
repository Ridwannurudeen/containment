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
export async function linkedIssueIds(graph, issueId) {
    const id = `ari:cloud:jira:${await graph.cloudId()}:issue/${issueId}`;
    const found = new Set();
    let after;
    for (let page = 0; page < GRAPH_PAGES; page++) {
        const reply = await graph.query(LINKED_WORK_ITEMS, after === undefined ? { id } : { id, after });
        if (reply.errors?.length)
            throw new Error("The Teamwork Graph refused the linked-item query.");
        const hierarchy = reply.data?.jiraWorkItemHierarchy;
        if (!hierarchy || !Array.isArray(hierarchy.edges))
            throw new Error("The Teamwork Graph reply was not understood.");
        for (const edge of hierarchy.edges) {
            const value = edge?.node?.issueId;
            if (value === undefined || value === null)
                continue;
            if (typeof value !== "string" || !/^\d+$/.test(value))
                throw new Error("The Teamwork Graph reply was not understood.");
            if (value !== issueId)
                found.add(value);
        }
        const next = hierarchy.pageInfo?.endCursor;
        if (hierarchy.pageInfo?.hasNextPage !== true || typeof next !== "string")
            break;
        after = next;
    }
    return [...found];
}
