import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GRAPH_PAGES,
  LINKED_WORK_ITEMS,
  linkedIssueIds,
  type TeamworkGraph,
} from "../src/graph.ts";

const CLOUD = "00000000-0000-4000-8000-000000000000";

function graph(pages: unknown[]) {
  const calls: { query: string; variables?: Record<string, unknown> }[] = [];
  const value: TeamworkGraph = {
    async cloudId() {
      return CLOUD;
    },
    async query(query, variables) {
      calls.push({ query, variables });
      return pages[calls.length - 1] as Awaited<
        ReturnType<TeamworkGraph["query"]>
      >;
    },
  };
  return { value, calls };
}

function page(ids: (string | null)[], next?: string) {
  return {
    data: {
      jiraWorkItemHierarchy: {
        edges: ids.map((issueId) => ({ node: { issueId } })),
        pageInfo: { hasNextPage: next !== undefined, endCursor: next ?? null },
      },
    },
  };
}

test("R12 graph reads the curated hierarchy query as the user from the standard's ARI, 25 a page", async () => {
  assert.match(LINKED_WORK_ITEMS, /jiraWorkItemHierarchy\(/);
  assert.match(LINKED_WORK_ITEMS, /kinds: \[LINKED, BLOCKS, BLOCKED_BY\]/);
  assert.doesNotMatch(LINKED_WORK_ITEMS, /PARENT|CHILD/);
  assert.match(LINKED_WORK_ITEMS, /first: 25/);
  assert.doesNotMatch(LINKED_WORK_ITEMS, /customQuery|Confluence|owner/i);
  const { value, calls } = graph([
    page(["30001", "30002"], "cursor-1"),
    page(["30002", "30003", "10005", null]),
  ]);
  assert.deepEqual(await linkedIssueIds(value, "10005"), [
    "30001",
    "30002",
    "30003",
  ]);
  assert.deepEqual(
    calls.map((call) => call.variables),
    [
      { id: `ari:cloud:jira:${CLOUD}:issue/10005` },
      { id: `ari:cloud:jira:${CLOUD}:issue/10005`, after: "cursor-1" },
    ],
  );
  assert.ok(calls.every((call) => call.query === LINKED_WORK_ITEMS));
});

test("R12 graph stops after the page cap and never treats an empty reply as an error", async () => {
  const pages = Array.from({ length: GRAPH_PAGES + 2 }, (_, i) =>
    page([String(40000 + i)], `cursor-${i}`),
  );
  const { value, calls } = graph(pages);
  assert.equal((await linkedIssueIds(value, "10005")).length, GRAPH_PAGES);
  assert.equal(calls.length, GRAPH_PAGES);
  assert.equal(GRAPH_PAGES * 25, 200);
  assert.deepEqual(await linkedIssueIds(graph([page([])]).value, "10005"), []);
});

test("R12 graph errors, partial data and malformed replies throw so the Jira links stand alone", async () => {
  for (const reply of [
    { errors: [{ message: "Fictional scope error" }], data: page([]).data },
    { data: null },
    {},
    { data: { jiraWorkItemHierarchy: { edges: "none" } } },
    page(["ari:cloud:jira:x:issue/1"]),
  ])
    await assert.rejects(linkedIssueIds(graph([reply]).value, "10005"));
  await assert.rejects(
    linkedIssueIds(
      {
        async cloudId() {
          throw new Error("No site id");
        },
        async query() {
          throw new Error("unreachable");
        },
      },
      "10005",
    ),
    /No site id/,
  );
});
