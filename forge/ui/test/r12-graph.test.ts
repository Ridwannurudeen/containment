import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHILD_WORK_ITEMS,
  GRAPH_ITEMS,
  GRAPH_PAGES,
  LINKED_WORK_ITEMS,
  PARENT_WORK_ITEMS,
  discoverIssueIds,
  type TeamworkGraph,
} from "../src/graph.ts";

const CLOUD = "00000000-0000-4000-8000-000000000000";
const ARI = (id: string) => `ari:cloud:jira:${CLOUD}:issue/${id}`;
const issueOf = (value: unknown) => String(value).split(":issue/")[1];

function graph(
  reply: (query: string, variables: Record<string, unknown>) => unknown,
) {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  const value: TeamworkGraph = {
    async cloudId() {
      return CLOUD;
    },
    async query(query, variables = {}) {
      calls.push({ query, variables });
      return reply(query, variables) as Awaited<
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

const empty = () => page([]);

test("R12 graph discovery uses curated queries as the user and pages linked items 25 at a time", async () => {
  assert.match(LINKED_WORK_ITEMS, /jiraWorkItemHierarchy\(/);
  assert.match(LINKED_WORK_ITEMS, /kinds: \[LINKED, BLOCKS, BLOCKED_BY\]/);
  assert.doesNotMatch(LINKED_WORK_ITEMS, /PARENT|CHILD/);
  assert.match(LINKED_WORK_ITEMS, /first: 25/);
  assert.doesNotMatch(LINKED_WORK_ITEMS, /customQuery|Confluence|owner/i);
  assert.match(PARENT_WORK_ITEMS, /jiraWorkItemHierarchy\(/);
  assert.match(PARENT_WORK_ITEMS, /kinds: \[PARENT\]/);
  assert.match(PARENT_WORK_ITEMS, /first: 25/);
  assert.match(CHILD_WORK_ITEMS, /jiraWorkItemHierarchy\(/);
  assert.match(CHILD_WORK_ITEMS, /kinds: \[CHILD\]/);
  assert.match(CHILD_WORK_ITEMS, /first: 25/);
  const { value, calls } = graph((query, variables) => {
    assert.notEqual(variables.id, undefined);
    if (query === LINKED_WORK_ITEMS && issueOf(variables.id) === "10005") {
      if (variables.after === undefined)
        return page(["30001", "30002", "10005"], "cursor-1");
      return page(["30002", "30003"]);
    }
    return empty();
  });
  const result = await discoverIssueIds(value, "10005");
  assert.deepEqual(result, {
    candidates: [
      { issueId: "30001", relation: "linked" },
      { issueId: "30002", relation: "linked" },
      { issueId: "30003", relation: "linked" },
    ],
    hierarchyUnavailable: false,
    twoHopsPartial: false,
  });
  assert.deepEqual(
    calls.slice(0, 2).map((call) => call.variables),
    [{ id: ARI("10005") }, { id: ARI("10005"), after: "cursor-1" }],
  );
  assert.ok(calls.slice(0, 2).every((call) => call.query === LINKED_WORK_ITEMS));
  assert.ok(
    calls.some(
      (call) =>
        call.query === PARENT_WORK_ITEMS && call.variables.id === ARI("10005"),
    ),
  );
  assert.ok(
    calls.every(
      (call) =>
        typeof call.variables.id === "string" &&
        call.variables.id.startsWith(`ari:cloud:jira:${CLOUD}:issue/`),
    ),
  );
  assert.deepEqual(
    calls
      .filter(
        (call) =>
          call.query === LINKED_WORK_ITEMS &&
          call.variables.id !== ARI("10005"),
      )
      .map((call) => call.variables.id),
    ["30001", "30002", "30003"].map(ARI),
  );
});

test("R12 graph discovery finds same-parent siblings and two-hop links with source precedence", async () => {
  const { value, calls } = graph((query, variables) => {
    const id = issueOf(variables.id);
    if (query === LINKED_WORK_ITEMS) {
      if (id === "10005") return page(["30001", "30002"]);
      if (id === "30001") return page(["10005", "30020", "30010"]);
      if (id === "30002") return page(["30021", "30020"]);
      throw new Error(`Unexpected linked query for ${id}`);
    }
    if (query === PARENT_WORK_ITEMS && id === "10005")
      return page(["40001"]);
    if (query === CHILD_WORK_ITEMS && id === "40001")
      return page(["10005", "30002", "30010", "30011"]);
    return empty();
  });
  const result = await discoverIssueIds(value, "10005");
  assert.equal(result.hierarchyUnavailable, false);
  assert.deepEqual(
    result.candidates.map(({ issueId, relation }) => [issueId, relation]),
    [
      ["30001", "linked"],
      ["30002", "linked"],
      ["40001", "same-parent"],
      ["30010", "same-parent"],
      ["30011", "same-parent"],
      ["30020", "two-hops"],
      ["30021", "two-hops"],
    ],
  );
  assert.deepEqual(
    calls
      .filter((call) => call.query === LINKED_WORK_ITEMS)
      .map((call) => issueOf(call.variables.id)),
    ["10005", "30001", "30002"],
  );
  assert.ok(
    calls.some(
      (call) =>
        call.query === CHILD_WORK_ITEMS && call.variables.id === ARI("40001"),
    ),
  );
});

test("R12 graph discovery caps linked items at 200 and stops before hierarchy and second-hop queries", async () => {
  const pages = Array.from({ length: GRAPH_PAGES + 1 }, (_, pageIndex) =>
    page(
      Array.from(
        { length: 25 },
        (_, index) => String(50000 + pageIndex * 25 + index),
      ),
      `cursor-${pageIndex}`,
    ),
  );
  let pageIndex = 0;
  const { value, calls } = graph((query) => {
    assert.equal(query, LINKED_WORK_ITEMS);
    return pages[pageIndex++];
  });
  const result = await discoverIssueIds(value, "10005");
  assert.equal(GRAPH_PAGES * 25, GRAPH_ITEMS);
  assert.equal(result.candidates.length, GRAPH_ITEMS);
  assert.ok(result.candidates.every(({ relation }) => relation === "linked"));
  assert.equal(calls.length, GRAPH_PAGES);
  assert.ok(
    !calls.some(
      (call) => call.query === PARENT_WORK_ITEMS || call.query === CHILD_WORK_ITEMS,
    ),
  );
});

test("R12 graph discovery enforces one 200-item cap across linked and hierarchy results", async () => {
  const pages = Array.from({ length: GRAPH_PAGES }, (_, pageIndex) =>
    page(
      Array.from(
        { length: pageIndex === GRAPH_PAGES - 1 ? 15 : 25 },
        (_, index) => String(60000 + pageIndex * 25 + index),
      ),
      pageIndex === GRAPH_PAGES - 1 ? undefined : `cursor-${pageIndex}`,
    ),
  );
  let linkedPage = 0;
  const { value, calls } = graph((query) => {
    if (query === LINKED_WORK_ITEMS) return pages[linkedPage++];
    if (query === PARENT_WORK_ITEMS) return page(["40001"]);
    if (query === CHILD_WORK_ITEMS)
      return page(Array.from({ length: 25 }, (_, index) => String(70000 + index)));
    throw new Error("Unexpected query");
  });
  const result = await discoverIssueIds(value, "10005");
  assert.equal(result.candidates.length, GRAPH_ITEMS);
  assert.equal(
    result.candidates.filter(({ relation }) => relation === "linked").length,
    190,
  );
  assert.equal(
    result.candidates.filter(({ relation }) => relation === "same-parent").length,
    10,
  );
  assert.equal(
    result.candidates.filter(({ relation }) => relation === "two-hops").length,
    0,
  );
  assert.equal(calls.length, GRAPH_PAGES + 2);
});

test("R12 graph hierarchy errors are caught while linked and two-hop results remain", async () => {
  for (const broken of [
    { errors: [{ message: "Fictional hierarchy scope error" }] },
    { data: { jiraWorkItemHierarchy: { edges: "none" } } },
    { data: null },
  ]) {
    const { value } = graph((query, variables) => {
      const id = issueOf(variables.id);
      if (query === PARENT_WORK_ITEMS) return broken;
      if (query === LINKED_WORK_ITEMS) {
        if (id === "10005") return page(["30001"]);
        if (id === "30001") return page(["30020"]);
        return empty();
      }
      return empty();
    });
    const result = await discoverIssueIds(value, "10005");
    assert.equal(result.hierarchyUnavailable, true);
    assert.deepEqual(
      result.candidates.map(({ issueId, relation }) => [issueId, relation]),
      [
        ["30001", "linked"],
        ["30020", "two-hops"],
      ],
    );
  }
  const childFailure = graph((query, variables) => {
    const id = issueOf(variables.id);
    if (query === PARENT_WORK_ITEMS) return page(["40001"]);
    if (query === CHILD_WORK_ITEMS)
      return { errors: [{ message: "Fictional child query error" }] };
    if (query === LINKED_WORK_ITEMS && id === "10005")
      return page(["30001"]);
    return empty();
  });
  const result = await discoverIssueIds(childFailure.value, "10005");
  assert.equal(result.hierarchyUnavailable, true);
  assert.deepEqual(
    result.candidates.map(({ issueId, relation }) => [issueId, relation]),
    [
      ["30001", "linked"],
      ["40001", "same-parent"],
    ],
  );
});

test("R12 graph discovery offers the standard's parent itself, after direct links", async () => {
  const { value } = graph((query, variables) => {
    const id = issueOf(variables.id);
    if (query === LINKED_WORK_ITEMS && id === "10005")
      return page(["30001"]);
    if (query === PARENT_WORK_ITEMS && id === "10005")
      return page(["40001", "30001", "10005"]);
    return empty();
  });
  const result = await discoverIssueIds(value, "10005");
  assert.deepEqual(
    result.candidates.map(({ issueId, relation }) => [issueId, relation]),
    [
      ["30001", "linked"],
      ["40001", "same-parent"],
    ],
  );
});

test("R12 a refused second-hop query keeps every item already found and marks the result partial", async () => {
  for (const refusal of [
    () => ({ errors: [{ message: "Fictional second-hop refusal" }] }),
    () => {
      throw new Error("Fictional second-hop outage");
    },
  ]) {
    const { value } = graph((query, variables) => {
      const id = issueOf(variables.id);
      if (query === LINKED_WORK_ITEMS) {
        if (id === "10005") return page(["2", "3"]);
        if (id === "2") return page(["20"]);
        if (id === "3") return refusal();
      }
      if (query === PARENT_WORK_ITEMS) return page(["40001"]);
      if (query === CHILD_WORK_ITEMS) return page(["30010"]);
      return empty();
    });
    const result = await discoverIssueIds(value, "10005");
    assert.deepEqual(result, {
      candidates: [
        { issueId: "2", relation: "linked" },
        { issueId: "3", relation: "linked" },
        { issueId: "40001", relation: "same-parent" },
        { issueId: "30010", relation: "same-parent" },
        { issueId: "20", relation: "two-hops" },
      ],
      hierarchyUnavailable: false,
      twoHopsPartial: true,
    });
  }
  let secondPage = false;
  const { value, calls } = graph((query, variables) => {
    const id = issueOf(variables.id);
    if (query !== LINKED_WORK_ITEMS) return empty();
    if (id === "10005") return page(["2", "3"]);
    if (id === "2") {
      if (variables.after === undefined) return page(["20"], "cursor-2");
      secondPage = true;
      return { data: null };
    }
    if (id === "3") return page(["30"]);
    return empty();
  });
  const result = await discoverIssueIds(value, "10005");
  assert.ok(secondPage);
  assert.equal(result.twoHopsPartial, true);
  assert.deepEqual(
    result.candidates.map(({ issueId, relation }) => [issueId, relation]),
    [
      ["2", "linked"],
      ["3", "linked"],
      ["20", "two-hops"],
      ["30", "two-hops"],
    ],
  );
  assert.ok(
    calls.some(
      (call) =>
        call.query === LINKED_WORK_ITEMS && call.variables.id === ARI("3"),
    ),
  );
});

test("R12 graph empty success is not an error and still queries as the user", async () => {
  const { value, calls } = graph(() => empty());
  assert.deepEqual(await discoverIssueIds(value, "10005"), {
    candidates: [],
    hierarchyUnavailable: false,
    twoHopsPartial: false,
  });
  assert.deepEqual(
    calls.map((call) => call.query),
    [LINKED_WORK_ITEMS, PARENT_WORK_ITEMS],
  );
  assert.ok(calls.every((call) => call.variables.id === ARI("10005")));
});

test("R12 graph linked errors, partial data and malformed replies throw so the Jira links stand alone", async () => {
  for (const reply of [
    { errors: [{ message: "Fictional scope error" }], data: page([]).data },
    { data: null },
    {},
    { data: { jiraWorkItemHierarchy: { edges: "none" } } },
    page(["ari:cloud:jira:x:issue/1"]),
  ]) {
    const { value } = graph(() => reply);
    await assert.rejects(discoverIssueIds(value, "10005"));
  }
  await assert.rejects(
    discoverIssueIds(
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
