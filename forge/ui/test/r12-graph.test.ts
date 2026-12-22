import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GRAPH_ITEMS,
  GRAPH_PAGES,
  GRAPH_QUERY_LIMIT,
  LINKED_WORK_ITEMS,
  discoverIssueIds,
  type TeamworkGraph,
} from "../src/graph.ts";

const CLOUD = "00000000-0000-4000-8000-000000000000";
const ARI = (id: string) => `ari:cloud:jira:${CLOUD}:issue/${id}`;
const issueOf = (value: unknown) => String(value).split(":issue/")[1];

/** The error reply Atlassian's endpoint gives for a query it fails to run, seen live. */
const unimplemented = () => ({
  data: { jiraWorkItemHierarchy: null },
  errors: [
    {
      message: "An operation is not implemented: In evaluation not implemented yet",
      extensions: { classification: "OperationNotSupported" },
    },
    { message: "The field was declared non null", extensions: { classification: "NullValueInNonNullableField" } },
  ],
});

function graph(
  reply: (query: string, variables: Record<string, unknown>) => unknown,
) {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  const waits: number[] = [];
  const value: TeamworkGraph = {
    async wait(ms) {
      waits.push(ms);
    },
    async cloudId() {
      return CLOUD;
    },
    async query(query, variables = {}) {
      calls.push({ query, variables });
      // Live since 15 December 2026: any kinds argument fails on the server.
      if (/\bkinds\b/.test(query)) return unimplemented() as Awaited<ReturnType<TeamworkGraph["query"]>>;
      return reply(query, variables) as Awaited<
        ReturnType<TeamworkGraph["query"]>
      >;
    },
  };
  return { value, calls, waits };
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
  assert.doesNotMatch(LINKED_WORK_ITEMS, /kinds/);
  assert.match(LINKED_WORK_ITEMS, /first: 25/);
  assert.doesNotMatch(LINKED_WORK_ITEMS, /customQuery|Confluence|owner/i);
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
    twoHopsPartial: false,
  });
  assert.deepEqual(
    calls.slice(0, 2).map((call) => call.variables),
    [{ id: ARI("10005") }, { id: ARI("10005"), after: "cursor-1" }],
  );
  assert.ok(calls.slice(0, 2).every((call) => call.query === LINKED_WORK_ITEMS));
  assert.ok(calls.every((call) => call.query === LINKED_WORK_ITEMS));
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

test("R12 graph discovery finds a sibling on the second hop through the parent, and keeps the nearest relation", async () => {
  const { value, calls } = graph((_query, variables) => {
    const id = issueOf(variables.id);
    // Unfiltered: the parent 40001 is a neighbour of the standard, and its children are its neighbours.
    if (id === "10005") return page(["30001", "30002", "40001"]);
    if (id === "30001") return page(["10005", "30020", "30010"]);
    if (id === "30002") return page(["30021", "30020"]);
    if (id === "40001") return page(["10005", "30002", "30010", "30011"]);
    throw new Error(`Unexpected linked query for ${id}`);
  });
  const result = await discoverIssueIds(value, "10005");
  assert.deepEqual(
    result.candidates.map(({ issueId, relation }) => [issueId, relation]),
    [
      ["30001", "linked"],
      ["30002", "linked"],
      ["40001", "linked"],
      ["30020", "two-hops"],
      ["30010", "two-hops"],
      ["30021", "two-hops"],
      ["30011", "two-hops"],
    ],
  );
  assert.deepEqual(
    calls.map((call) => issueOf(call.variables.id)),
    ["10005", "30001", "30002", "40001"],
  );
});

test("R12 graph discovery reaches the two-hop clue on an endpoint that refuses every kinds argument", async () => {
  const { value } = graph((_query, variables) =>
    issueOf(variables.id) === "10005" ? page(["2", "3"])
      : issueOf(variables.id) === "3" ? page(["30"]) : empty());
  assert.deepEqual(await discoverIssueIds(value, "10005"), {
    candidates: [
      { issueId: "2", relation: "linked" },
      { issueId: "3", relation: "linked" },
      { issueId: "30", relation: "two-hops" },
    ],
    twoHopsPartial: false,
  });
});

test("R12 graph discovery caps linked items at 200 and stops before second-hop queries", async () => {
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
});

test("R12 graph discovery enforces one 200-item cap across linked and second-hop results", async () => {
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
  const { value, calls } = graph((_query, variables) =>
    issueOf(variables.id) === "10005"
      ? pages[linkedPage++]
      : page(Array.from({ length: 25 }, (_, index) => String(70000 + index))),
  );
  const result = await discoverIssueIds(value, "10005");
  assert.equal(result.candidates.length, GRAPH_ITEMS);
  assert.equal(
    result.candidates.filter(({ relation }) => relation === "linked").length,
    190,
  );
  assert.equal(
    result.candidates.filter(({ relation }) => relation === "two-hops").length,
    10,
  );
  assert.equal(calls.length, GRAPH_PAGES + 1);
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
      return empty();
    });
    const result = await discoverIssueIds(value, "10005");
    assert.deepEqual(result, {
      candidates: [
        { issueId: "2", relation: "linked" },
        { issueId: "3", relation: "linked" },
        { issueId: "20", relation: "two-hops" },
      ],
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
    twoHopsPartial: false,
  });
  assert.deepEqual(
    calls.map((call) => call.query),
    [LINKED_WORK_ITEMS],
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

/** Linked 2 and 3, with the clue 30 behind 3. */
function sample(fail: (query: string, id: string, attempt: number) => unknown) {
  const attempts = new Map<string, number>();
  return graph((query, variables) => {
    const id = issueOf(variables.id);
    const key = `${query}:${id}`;
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    const failure = fail(query, id, attempt);
    if (failure) return failure;
    if (query === LINKED_WORK_ITEMS) {
      if (id === "10005") return page(["2", "3"]);
      if (id === "3") return page(["30"]);
    }
    return empty();
  });
}

test("R12 a graph query that fails at random is retried and loses nothing", async () => {
  const clean = await discoverIssueIds(sample(() => undefined).value, "10005");
  assert.ok(clean.candidates.some(({ issueId, relation }) => issueId === "30" && relation === "two-hops"));
  for (const [name, target, id] of [
    ["first linked query", LINKED_WORK_ITEMS, "10005"],
    ["second-hop query", LINKED_WORK_ITEMS, "3"],
  ])
    for (const failures of [1, 2])
      for (const outage of [false, true]) {
        const { value, calls, waits } = sample((query, issueId, attempt) => {
          if (query !== target || issueId !== id || attempt > failures) return undefined;
          if (outage) throw new Error("Fictional network failure");
          return unimplemented();
        });
        const label = `${name}, ${failures} failures, ${outage ? "thrown" : "reply"}`;
        assert.deepEqual(await discoverIssueIds(value, "10005"), clean, label);
        assert.equal(
          calls.filter((call) => call.query === target && issueOf(call.variables.id) === id).length,
          failures + 1,
          label,
        );
        assert.deepEqual(waits, [300, 700].slice(0, failures), label);
      }
});

test("R12 a graph query that fails three times keeps the outcome one failure had", async () => {
  const always = (target: string, id: string) =>
    sample((query, issueId) => (query === target && issueId === id ? unimplemented() : undefined));
  const linked = always(LINKED_WORK_ITEMS, "10005");
  await assert.rejects(discoverIssueIds(linked.value, "10005"), /refused the linked-item query/);
  assert.equal(linked.calls.length, 3);
  assert.deepEqual(linked.waits, [300, 700]);

  const second = await discoverIssueIds(always(LINKED_WORK_ITEMS, "3").value, "10005");
  assert.equal(second.twoHopsPartial, true);
  assert.ok(!second.candidates.some(({ issueId }) => issueId === "30"));
});

test("R12 an understood, malformed or clearly refused graph reply is not retried", async () => {
  const once = async (reply: () => unknown) => {
    const { value, calls, waits } = graph(reply);
    await discoverIssueIds(value, "10005").catch(() => {});
    assert.deepEqual(waits, []);
    return calls.length;
  };
  assert.equal(await once(() => empty()), 1, "empty is an answer");
  assert.equal(await once(() => ({ data: null })), 1);
  assert.equal(await once(() => undefined), 1);
  for (const error of [
    { message: "Forbidden" },
    { message: "Missing scope read:graph:issue:jira" },
    { message: "The user has not granted consent" },
    { message: "Request failed", extensions: { statusCode: 403 } },
    { message: "Request failed", extensions: { classification: "UNAUTHORIZED" } },
  ])
    assert.equal(await once(() => ({ errors: [error] })), 1, JSON.stringify(error));
  assert.equal(await once(() => { throw new Error("Consent required"); }), 1);
});

test("R12 every graph attempt counts toward the request limit, with no wait after the last one", async () => {
  const seeds = Array.from({ length: 25 }, (_, index) => String(80000 + index));
  const { value, calls, waits } = graph((_query, variables) => {
    return issueOf(variables.id) === "10005" ? page(seeds) : unimplemented();
  });
  const result = await discoverIssueIds(value, "10005");
  assert.equal(calls.length, GRAPH_QUERY_LIMIT);
  // One answered query, then 21 failing seeds of three attempts each.
  assert.deepEqual([waits.length, waits.reduce((sum, ms) => sum + ms, 0)], [42, 21_000]);
  assert.equal(result.twoHopsPartial, true);
  assert.equal(result.candidates.length, seeds.length);
});
