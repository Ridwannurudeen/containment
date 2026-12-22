import type { requestTeamworkGraph } from "@forge/bridge";

/** Teamwork Graph reads, always as the current user (Preview). */
export interface TeamworkGraph {
  cloudId(): Promise<string>;
  query: typeof requestTeamworkGraph;
  /** Waits between attempts; tests replace it. */
  wait?(ms: number): Promise<void>;
}

/**
 * Curated query; curated queries cap `first` at 25. Link relations only, as
 * R10's "linked to the failed standard"; parent and child are separate queries.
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

/** The standard's parent work item, queried separately so schema refusal degrades. */
export const PARENT_WORK_ITEMS = `query asfound_parentWorkItems($id: ID!, $after: String) {
  jiraWorkItemHierarchy(id: $id, kinds: [PARENT], first: 25, after: $after) {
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

/** Other children of that parent work item, queried separately for the same reason. */
export const CHILD_WORK_ITEMS = `query asfound_childWorkItems($id: ID!, $after: String) {
  jiraWorkItemHierarchy(id: $id, kinds: [CHILD], first: 25, after: $after) {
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
/** One combined discovery cap across linked, hierarchy and second-hop items. */
export const GRAPH_ITEMS = 200;
/** Bound on Graph requests across all discovery passes, retries included. */
export const GRAPH_QUERY_LIMIT = 64;
/** Waits before the second and third attempt: the endpoint fails valid queries at random. */
const RETRY_DELAYS = [300, 700] as const;

export type GraphRelation = "linked" | "same-parent" | "two-hops";

export interface GraphCandidate {
  issueId: string;
  relation: GraphRelation;
}

export interface GraphDiscovery {
  candidates: GraphCandidate[];
  hierarchyUnavailable: boolean;
  /** A second-hop query failed; items found before it are kept. */
  twoHopsPartial: boolean;
}

type GraphReply = Awaited<ReturnType<TeamworkGraph["query"]>>;

interface HierarchyPage {
  ids: string[];
  next?: string;
}

/** A refusal that another attempt cannot change: missing consent, scope or permission. */
function isPermanent(problem: unknown): boolean {
  const { message, extensions, statusCode } = (problem ?? {}) as {
    message?: unknown;
    extensions?: Record<string, unknown>;
    statusCode?: unknown;
  };
  const status = Number(extensions?.statusCode ?? statusCode);
  return (
    status === 401 ||
    status === 403 ||
    /consent|scope|permission|forbidden|unauthori[sz]ed|unauthenticated|not authori[sz]ed/i.test(
      [message, extensions?.classification, extensions?.errorType, extensions?.code].join(" "),
    )
  );
}

function hierarchyPage(reply: GraphReply): HierarchyPage {
  if (reply?.errors?.length)
    throw new Error("The Teamwork Graph refused the linked-item query.");
  const hierarchy = reply?.data?.jiraWorkItemHierarchy as
    | {
        edges?: unknown;
        pageInfo?: { hasNextPage?: unknown; endCursor?: unknown };
      }
    | undefined;
  if (!hierarchy || !Array.isArray(hierarchy.edges))
    throw new Error("The Teamwork Graph reply was not understood.");
  const ids: string[] = [];
  for (const edge of hierarchy.edges as {
    node?: { issueId?: unknown } | null;
  }[]) {
    const value = edge?.node?.issueId;
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !/^\d+$/.test(value))
      throw new Error("The Teamwork Graph reply was not understood.");
    ids.push(value);
  }
  const next = hierarchy.pageInfo?.endCursor;
  return {
    ids,
    ...(hierarchy.pageInfo?.hasNextPage === true && typeof next === "string"
      ? { next }
      : {}),
  };
}

/**
 * Numeric ids the graph relates to `issueId`, as the current user: linked
 * items, the standard's parent and its other children (siblings) and, unless
 * `secondHop` is false, items linked to those linked items. A missing or
 * disabled linked scope returns success with rows omitted, so an empty or
 * short result never means no other context. Hierarchy and second-hop errors
 * are contained and reported without hiding results already found.
 */
export async function discoverIssueIds(
  graph: TeamworkGraph,
  issueId: string,
  { secondHop = true }: { secondHop?: boolean } = {},
): Promise<GraphDiscovery> {
  const cloudId = await graph.cloudId();
  const ari = (id: string) => `ari:cloud:jira:${cloudId}:issue/${id}`;
  const found = new Map<string, GraphRelation>();
  const wait =
    graph.wait ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let pages = 0;

  async function read(
    query: string,
    id: string,
    after?: string,
  ): Promise<HierarchyPage | undefined> {
    if (pages >= GRAPH_QUERY_LIMIT) return undefined;
    for (let attempt = 0; ; attempt++) {
      pages++;
      const last =
        attempt === RETRY_DELAYS.length || pages >= GRAPH_QUERY_LIMIT;
      let reply: { value: GraphReply } | undefined;
      try {
        reply = {
          value: await graph.query(
            query,
            after === undefined ? { id: ari(id) } : { id: ari(id), after },
          ),
        };
      } catch (problem: unknown) {
        if (last || isPermanent(problem)) throw problem;
      }
      if (reply) {
        const errors = reply.value?.errors;
        if (last || !errors?.length || errors.some(isPermanent))
          return hierarchyPage(reply.value);
      }
      await wait(RETRY_DELAYS[attempt]);
    }
  }

  function take(id: string, relation: GraphRelation): boolean {
    if (id === issueId || found.has(id) || found.size >= GRAPH_ITEMS)
      return false;
    found.set(id, relation);
    return true;
  }

  const linkedSeeds = new Set<string>();
  let after: string | undefined;
  for (
    let page = 0;
    page < GRAPH_PAGES && found.size < GRAPH_ITEMS;
    page++
  ) {
    const reply = await read(LINKED_WORK_ITEMS, issueId, after);
    if (!reply) break;
    for (const id of reply.ids) {
      if (id === issueId) continue;
      linkedSeeds.add(id);
      take(id, "linked");
    }
    if (reply.next === undefined) break;
    after = reply.next;
  }

  let hierarchyUnavailable = false;
  if (found.size < GRAPH_ITEMS) {
    try {
      const parents = new Set<string>();
      let parentAfter: string | undefined;
      for (
        let page = 0;
        page < GRAPH_PAGES && parents.size < GRAPH_ITEMS;
        page++
      ) {
        const reply = await read(PARENT_WORK_ITEMS, issueId, parentAfter);
        if (!reply) break;
        for (const id of reply.ids) {
          if (id === issueId) continue;
          parents.add(id);
          take(id, "same-parent");
        }
        if (reply.next === undefined) break;
        parentAfter = reply.next;
      }
      for (const parent of parents) {
        if (found.size >= GRAPH_ITEMS) break;
        let childAfter: string | undefined;
        for (
          let page = 0;
          page < GRAPH_PAGES && found.size < GRAPH_ITEMS;
          page++
        ) {
          const reply = await read(CHILD_WORK_ITEMS, parent, childAfter);
          if (!reply) break;
          for (const id of reply.ids) take(id, "same-parent");
          if (reply.next === undefined) break;
          childAfter = reply.next;
        }
      }
    } catch {
      hierarchyUnavailable = true;
    }
  }

  let twoHopsPartial = false;
  for (const seed of secondHop ? linkedSeeds : []) {
    if (found.size >= GRAPH_ITEMS || pages >= GRAPH_QUERY_LIMIT) break;
    let seedAfter: string | undefined;
    try {
      for (
        let page = 0;
        page < GRAPH_PAGES && found.size < GRAPH_ITEMS;
        page++
      ) {
        const reply = await read(LINKED_WORK_ITEMS, seed, seedAfter);
        if (!reply) break;
        for (const id of reply.ids) take(id, "two-hops");
        if (reply.next === undefined) break;
        seedAfter = reply.next;
      }
    } catch {
      twoHopsPartial = true;
    }
  }

  return {
    candidates: [...found.entries()].map(([issueId, relation]) => ({
      issueId,
      relation,
    })),
    hierarchyUnavailable,
    twoHopsPartial,
  };
}
