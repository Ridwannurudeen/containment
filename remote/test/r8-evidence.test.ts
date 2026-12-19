import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  handoffProperty,
  handoffReceipt,
  parseHandoff,
} from "../../forge/src/evidence-handoff.ts";
import {
  type AdfNode,
  evidenceConfirmers,
  JIRA_COMMENT_LIMIT,
  renderEvidenceComment,
  SUMMARY_LIMIT,
  TASK_REPLY_POINTER,
} from "../../forge/src/evidence-comment.ts";
import {
  adfText,
  createEvidenceCommentFinder,
  postComment,
} from "../src/jira.js";
import { readNotebook } from "../src/notebook.js";
import {
  APP_ARI,
  assignmentRequest,
  chatReply,
  pinNotebook,
  signFit,
  startHarness,
  type JsonRpcEnvelope,
} from "./helpers.js";
import { notebookFixture } from "./notebook-fixture.js";

test("R8 structured evidence hands off to Forge without any remote comment mutation", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: async (input, init) => {
      if (
        init?.method &&
        init.method !== "GET" &&
        String(input).includes("/comment")
      )
        throw new Error("Remote comment mutation is forbidden");
      return fixture.fetchImpl(input, init);
    },
  });
  try {
    assert.equal((await pinNotebook(harness, fixture)).status, 204);
    const response = await harness.rpc(
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    const result = await response.json();
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      JSON.stringify(result),
    );
    assert.match(
      result.result.task.status.message.parts[0].text,
      /queued for Forge/,
    );
    assert.equal(fixture.comments.length, 0);
    assert.equal(
      [...fixture.properties.keys()].filter((key) =>
        key.startsWith("asfound-evidence-"),
      ).length,
      1,
    );
  } finally {
    await harness.close();
  }
});

test("R8 authenticated receipt inventory retains every confirmed proof across restart and policy invalidation", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".r8-evidence-test-"));
  const file = join(directory, "state.db");
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(directory);
  });
  const fixture = notebookFixture();
  const twin = "ari:cloud:ecosystem::app/99999999-2222-4333-8444-555555555555";
  let harness = await startHarness({
    dbFile: file,
    appAris: [APP_ARI, twin],
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  const keys = harness.keys;
  try {
    await pinNotebook(harness, fixture);
    for (const name of ["first", "second"]) {
      const request = assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      );
      request.params.message.parts[0].text = `## Space Instructions\n${name}-instruction-sentinel\n## Relevant Context for This Task\nhttps://example.invalid/${name}-procedure`;
      const started = (await (
        await harness.rpc(request)
      ).json()) as JsonRpcEnvelope;
      const reply = chatReply(
        "SendMessage",
        started.result?.task.contextId,
        "yes",
      );
      const done = (await (
        await harness.rpc({
          ...reply,
          params: {
            message: {
              ...reply.params.message,
              parts: [
                ...reply.params.message.parts,
                { data: { userAccountId: `${name}-confirmer-sentinel` } },
              ],
            },
          },
        })
      ).json()) as JsonRpcEnvelope;
      assert.equal(
        done.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        JSON.stringify(done),
      );
    }
    const handoffs = [...fixture.properties.entries()].filter(([key]) =>
      key.startsWith("asfound-evidence-"),
    );
    assert.equal(handoffs.length, 2);
    const expected = handoffs
      .map(([key, input]) => {
        const payload = parseHandoff(input);
        const receipt = handoffReceipt(payload);
        assert.equal(handoffProperty(receipt), key);
        assert.equal(payload.issueId, fixture.failure.issueId);
        return receipt;
      })
      .sort();
    await pinNotebook(harness, null);
    await harness.close();
    const bytes = readFileSync(file).toString("utf8");
    for (const value of [
      "first-instruction-sentinel",
      "second-instruction-sentinel",
      "first-confirmer-sentinel",
      "second-confirmer-sentinel",
      "example.invalid",
      "system-token",
    ])
      assert.equal(bytes.includes(value), false, value);
    harness = await startHarness({
      keys,
      dbFile: file,
      appAris: [APP_ARI, twin],
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    const inventory = async (issueId: string, appId = APP_ARI) =>
      fetch(`${harness.url}/evidence-receipts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${await signFit(keys.privateKey, { moduleKey: "lab-reconcile", appId, audience: appId })}`,
        },
        body: JSON.stringify({ issueId }),
      });
    assert.deepEqual(await (await inventory(fixture.failure.issueId)).json(), {
      receipts: expected,
    });
    assert.deepEqual(await (await inventory("99999")).json(), { receipts: [] });
    assert.deepEqual(
      await (await inventory(fixture.failure.issueId, twin)).json(),
      { receipts: [] },
    );
    const tampered = structuredClone(parseHandoff(handoffs[0][1]));
    tampered.body.content!.push({
      type: "paragraph",
      content: [{ type: "text", text: "forged-confirmation" }],
    });
    assert.equal(expected.includes(handoffReceipt(tampered)), false);
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("R8 receipt inventory rejects unsigned, connector, malformed and oversized requests", async () => {
  const harness = await startHarness();
  try {
    const request = async (body: unknown, token?: string) =>
      fetch(`${harness.url}/evidence-receipts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    assert.equal((await request({ issueId: "100" })).status, 401);
    assert.equal(
      (await request({ issueId: "100" }, await harness.token())).status,
      403,
    );
    const token = await signFit(harness.keys.privateKey, {
      moduleKey: "lab-reconcile",
    });
    for (const input of [
      null,
      [],
      {},
      { issueId: null },
      { issueId: "" },
      { issueId: "1 OR 1" },
      { issueId: "1".repeat(21) },
      { issueId: "1", extra: true },
    ])
      assert.equal(
        (await request(input, token)).status,
        400,
        JSON.stringify(input),
      );
    assert.equal(
      (await request({ issueId: "100", padding: "x".repeat(2000) }, token))
        .status,
      413,
    );
    assert.deepEqual(await (await request({ issueId: "100" }, token)).json(), {
      receipts: [],
    });
  } finally {
    await harness.close();
  }
});

test("R8 handoff parsing rejects forged hash, issue identity, body shape and oversized evidence", () => {
  const hash = "a".repeat(64);
  const payload = {
    version: 1,
    issueId: "100",
    hash,
    revision: "b".repeat(64),
    body: {
      type: "doc",
      version: 1,
      content: [
        {
          type: "codeBlock",
          content: [{ type: "text", text: `look-back ${hash}` }],
        },
      ],
    },
  };
  assert.equal(parseHandoff(payload).hash, hash);
  for (const invalid of [
    { ...payload, hash: "c".repeat(64) },
    { ...payload, issueId: "LAB-100" },
    { ...payload, issueKey: "LAB-100" },
    { ...payload, body: { type: "doc", content: [] } },
    {
      ...payload,
      body: {
        ...payload.body,
        content: [
          {
            type: "codeBlock",
            content: [
              { type: "text", text: `${"x".repeat(32768)}\nlook-back ${hash}` },
            ],
          },
        ],
      },
    },
  ])
    assert.throws(() => parseHandoff(invalid), /Invalid evidence handoff/);
});

test("R8 an accepted handoff whose response is lost retries the same property after restart", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".r8-evidence-test-"));
  const file = join(directory, "state.db");
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(directory);
  });
  const fixture = notebookFixture();
  let lose = true;
  let harness = await startHarness({
    dbFile: file,
    loadNotebook: readNotebook,
    fetchImpl: async (input, init) => {
      const response = await fixture.fetchImpl(input, init);
      if (
        lose &&
        init?.method === "PUT" &&
        String(input).includes("/properties/asfound-evidence-")
      ) {
        lose = false;
        throw new Error("accepted handoff response lost");
      }
      return response;
    },
  });
  const keys = harness.keys;
  try {
    await pinNotebook(harness, fixture);
    const first = (await (
      await harness.rpc(
        assignmentRequest(
          "SendMessage",
          "ISSUE_ASSIGNMENT",
          fixture.failure.issueKey,
        ),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(first.result?.task.status.state, "TASK_STATE_FAILED");
    const properties = [...fixture.properties.keys()].filter((key) =>
      key.startsWith("asfound-evidence-"),
    );
    assert.equal(properties.length, 1);
    await harness.close();
    harness = await startHarness({
      keys,
      dbFile: file,
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    const retry = (await (
      await harness.rpc(
        assignmentRequest(
          "SendMessage",
          "ISSUE_ASSIGNMENT",
          fixture.failure.issueKey,
        ),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(
      retry.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      JSON.stringify(retry),
    );
    assert.deepEqual(
      [...fixture.properties.keys()].filter((key) =>
        key.startsWith("asfound-evidence-"),
      ),
      properties,
    );
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("R8 remote comment recovery ignores a quoted hash in a different report", async () => {
  const fixture = notebookFixture();
  const step = "a".repeat(64);
  const linear = "b".repeat(64);
  fixture.comments.push({
    body: renderEvidenceComment({
      headline: "Linear evidence",
      evidence: `Policy: linear.\nRelevant Context quotes earlier evidence:\nlook-back ${step}\nCurrent evidence:\nlook-back ${linear}`,
    }),
  });
  const findEvidenceComment = createEvidenceCommentFinder(
    fixture.fetchImpl,
    "https://jira.invalid",
    "system-token",
  );
  assert.equal(
    await findEvidenceComment(fixture.failure.issueKey, `look-back ${step}`),
    false,
  );
  assert.equal(
    await findEvidenceComment(fixture.failure.issueKey, `look-back ${linear}`),
    true,
  );
});

test("R8 remote recovery rejects two matching comments from a lone foreign app author", async () => {
  const hash = "c".repeat(64);
  const body = renderEvidenceComment({
    headline: "Foreign evidence",
    evidence: `look-back ${hash}`,
  });
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      "Bearer system-token",
    );
    if (url.pathname === "/rest/api/3/myself")
      return Response.json({ accountId: "asfound-app", accountType: "app" });
    const startAt = Number(url.searchParams.get("startAt"));
    return Response.json({
      comments:
        startAt < 2
          ? [
              {
                id: String(startAt + 1),
                body,
                author: { accountId: "foreign-app", accountType: "app" },
              },
            ]
          : [],
      total: 2,
    });
  };
  const findEvidenceComment = createEvidenceCommentFinder(
    fetchImpl,
    "https://jira.invalid",
    "system-token",
  );
  assert.equal(
    await findEvidenceComment("LAB-100", `look-back ${hash}`),
    false,
  );
  assert.equal(
    requests.filter((path) => path === "/rest/api/3/myself").length,
    1,
  );
  assert.equal(requests.length, 3);
});

test("R8 remote recovery resolves its exact own account once across concurrent searches", async () => {
  const hash = "e".repeat(64);
  const body = renderEvidenceComment({
    headline: "Own evidence",
    evidence: `look-back ${hash}`,
  });
  let identityReads = 0;
  const fetchImpl: typeof fetch = async (input) => {
    if (new URL(String(input)).pathname === "/rest/api/3/myself") {
      identityReads++;
      return Response.json({ accountId: "asfound-app", accountType: "app" });
    }
    return Response.json({
      comments: [{ body, author: { accountId: "asfound-app" } }],
      total: 1,
    });
  };
  const findEvidenceComment = createEvidenceCommentFinder(
    fetchImpl,
    "https://jira.invalid",
    "system-token",
  );
  const results = await Promise.all(
    [1, 2].map(() => findEvidenceComment("LAB-100", `look-back ${hash}`)),
  );
  assert.deepEqual(results, [true, true]);
  assert.equal(identityReads, 1);
});

test("R8 remote recovery isolates cached identity between app credentials and API bases", async () => {
  const hash = "f".repeat(64);
  let identityReads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/api/3/myself") {
      identityReads++;
      return Response.json({
        accountId:
          url.hostname === "jira.invalid" &&
          new Headers(init?.headers).get("authorization") ===
            "Bearer own-system-token"
            ? "asfound-app"
            : "other-app",
        accountType: "app",
      });
    }
    return Response.json({
      comments: [
        {
          author: { accountId: "asfound-app", accountType: "app" },
          body: renderEvidenceComment({
            headline: "Own evidence",
            evidence: `look-back ${hash}`,
          }),
        },
      ],
      total: 1,
    });
  };
  for (const [base, token, expected] of [
    ["https://jira.invalid", "own-system-token", true],
    ["https://jira.invalid", "other-system-token", false],
    ["https://other.invalid", "own-system-token", false],
  ] as const) {
    const findEvidenceComment = createEvidenceCommentFinder(
      fetchImpl,
      base,
      token,
    );
    assert.equal(
      await findEvidenceComment("LAB-100", `look-back ${hash}`),
      expected,
    );
    assert.equal(
      await findEvidenceComment("LAB-101", `look-back ${hash}`),
      expected,
    );
  }
  assert.equal(identityReads, 3);
});

test("R8 remote recovery does not accept missing comment author identity or a matching display name", async () => {
  const fixture = notebookFixture();
  const hash = "9".repeat(64);
  const body = renderEvidenceComment({
    headline: "Unowned",
    evidence: `look-back ${hash}`,
  });
  for (const author of [
    {},
    { accountType: "app" },
    { accountId: "", accountType: "app" },
    { accountId: "foreign-app", accountType: "app", displayName: "Containment" },
  ])
    fixture.comments.push({ body, author });
  const findEvidenceComment = createEvidenceCommentFinder(
    fixture.fetchImpl,
    "https://jira.invalid",
    "system-token",
  );
  assert.equal(
    await findEvidenceComment(fixture.failure.issueKey, `look-back ${hash}`),
    false,
  );
});

for (const failure of ["401", "503", "network", "json"])
  test(`R8 remote recovery retries a failed identity resolution without reading comments (${failure})`, async () => {
    let identityReads = 0;
    let commentReads = 0;
    const fetchImpl: typeof fetch = async (input) => {
      if (new URL(String(input)).pathname === "/rest/api/3/myself") {
        identityReads++;
        if (failure === "network") throw new Error("identity network failure");
        if (failure === "json") return new Response("invalid JSON");
        return new Response(null, { status: Number(failure) });
      }
      commentReads++;
      return Response.json({ comments: [], total: 0 });
    };
    const findEvidenceComment = createEvidenceCommentFinder(
      fetchImpl,
      "https://jira.invalid",
      "system-token",
    );
    await assert.rejects(
      findEvidenceComment("LAB-100", `look-back ${"7".repeat(64)}`),
    );
    await assert.rejects(
      findEvidenceComment("LAB-101", `look-back ${"7".repeat(64)}`),
    );
    assert.equal(identityReads, 2);
    assert.equal(commentReads, 0);
  });

for (const value of [
  null,
  [],
  {},
  { accountType: "app" },
  { accountId: "", accountType: "app" },
  { accountId: "  ", accountType: "app" },
  { accountId: "unknown", accountType: "app" },
  { accountId: 100, accountType: "app" },
  { accountId: "asfound-app", accountType: "atlassian" },
])
  test(`R8 remote recovery fails closed for unresolved self (${JSON.stringify(value)})`, async () => {
    const hash = "d".repeat(64);
    let commentReads = 0;
    const fetchImpl: typeof fetch = async (input) => {
      if (new URL(String(input)).pathname === "/rest/api/3/myself")
        return Response.json(value);
      commentReads++;
      return Response.json({
        comments: [
          {
            author: { accountId: "asfound-app", accountType: "app" },
            body: renderEvidenceComment({
              headline: "Unverified",
              evidence: `look-back ${hash}`,
            }),
          },
        ],
        total: 1,
      });
    };
    const findEvidenceComment = createEvidenceCommentFinder(
      fetchImpl,
      "https://jira.invalid",
      "system-token",
    );
    await assert.rejects(
      findEvidenceComment("LAB-100", `look-back ${hash}`),
      /app identity/,
    );
    assert.equal(commentReads, 0);
  });

test("R8-D round ten: an oversized remote comment posts a bounded summary that keeps its marker and points to the task reply", async () => {
  const bodies: AdfNode[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const { body } = JSON.parse(String(init?.body)) as { body: AdfNode };
    if (JSON.stringify(body).length > JIRA_COMMENT_LIMIT)
      return Response.json({ errorMessages: ["too long"] }, { status: 400 });
    bodies.push(body);
    return Response.json({ id: String(bodies.length) }, { status: 201 });
  };
  const marker = `asfound-refusal ${"a".repeat(64)} context ${"b".repeat(64)}`;
  const rows = Array.from(
    { length: 154 },
    (_, i) =>
      `M-${i} on BAL-01 reading 0.${String(i).padStart(6, "0")} mg, limits 99900..100100, still conforms`,
  );
  const long = await postComment(
    fetchImpl,
    "https://fictional.invalid",
    "token",
    "system",
    "CAL-1",
    "Measurement declined",
    [...rows, ...rows, ...rows, ...rows, ...rows, marker].join("\n"),
    "fictional-confirmer",
  );
  assert.equal(long.ok, true, long.error);
  assert.ok(JSON.stringify(bodies[0]).length <= SUMMARY_LIMIT);
  const lines = adfText(bodies[0]).split("\n");
  assert.ok(lines.includes(marker));
  assert.ok(lines.includes(TASK_REPLY_POINTER));
  assert.deepEqual(evidenceConfirmers(bodies[0]), ["fictional-confirmer"]);
  const short = await postComment(
    fetchImpl,
    "https://fictional.invalid",
    "token",
    "system",
    "CAL-1",
    "Measurement declined",
    `One line\n${marker}`,
    "fictional-confirmer",
  );
  assert.equal(short.ok, true, short.error);
  assert.deepEqual(
    bodies[1],
    renderEvidenceComment({
      headline: "Measurement declined",
      evidence: `One line\n${marker}`,
      confirmedBy: "fictional-confirmer",
    }),
  );
});
