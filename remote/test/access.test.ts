import assert from "node:assert/strict";
import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { NotebookAccessError, readNotebook } from "../src/notebook.js";
import {
  assignmentRequest,
  chatReply,
  pinNotebook,
  startHarness,
  type Harness,
  type JsonRpcEnvelope,
} from "./helpers.js";
import { notebookFixture } from "./notebook-fixture.js";

/** Principals: ALICE can see the project, BOB cannot, AGENT is the app with only its system token. */
const ALICE = { id: "22222", headers: { "x-forge-oauth-user": "user-22222" } };
const BOB = { id: "33333", headers: { "x-forge-oauth-user": "user-33333" } };
const AGENT = { id: "22222", headers: { "x-forge-oauth-user": "" } };
const SYSTEM = "system-token-for-test";

const text = (response: JsonRpcEnvelope) =>
  String(response.result?.task?.status?.message?.parts?.[0]?.text ?? "");
const state = (response: JsonRpcEnvelope) => response.result?.task?.status?.state;

async function call(
  harness: Harness,
  request: object,
  who: { id: string; headers: Record<string, string> },
) {
  return (await (
    await harness.rpc(request, who.headers, who.id)
  ).json()) as JsonRpcEnvelope;
}

async function open(options: { dbFile?: string } = {}) {
  const fixture = notebookFixture();
  fixture.hiddenFrom.add(BOB.id);
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
    dbFile: options.dbFile,
  });
  assert.equal((await pinNotebook(harness, fixture)).status, 204);
  return { fixture, harness };
}

const assign = (key: string) =>
  assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", key);

test("the user with project access is served, and every evidence read uses that user's token", async () => {
  const { fixture, harness } = await open();
  try {
    const result = await call(harness, assign(fixture.failure.issueKey), ALICE);
    assert.equal(state(result), "TASK_STATE_COMPLETED", text(result));
    const reads = fixture.requests.filter((request) => request.method === "GET");
    assert.ok(reads.length > 3);
    assert.deepEqual(
      [...new Set(reads.map((request) => request.token))],
      ["Bearer user-22222"],
    );
    assert.ok(
      fixture.requests.some(
        (request) => request.method === "PUT" && request.token === `Bearer ${SYSTEM}`,
      ),
    );
  } finally {
    await harness.close();
  }
});

test("a user without project access gets the same refusal as a missing work item and no evidence", async () => {
  const { fixture, harness } = await open();
  try {
    const hidden = await call(harness, assign(fixture.failure.issueKey), BOB);
    const missing = await call(harness, assign("LAB-9999"), BOB);
    assert.equal(state(hidden), "TASK_STATE_FAILED", text(hidden));
    assert.equal(
      text(hidden).replace(fixture.failure.issueKey, "KEY"),
      text(missing).replace("LAB-9999", "KEY"),
    );
    assert.doesNotMatch(text(hidden), /REF-|BAL-|look-back [a-f0-9]{64}|mg/);
    assert.equal(fixture.properties.has("asfound-check-proposal"), false);
    assert.equal(fixture.comments.length, 0);
    assert.equal(
      [...fixture.properties.keys()].some((key) =>
        key.startsWith("asfound-evidence-"),
      ),
      false,
    );
    assert.ok(
      fixture.requests.every((request) => request.token === "Bearer user-33333"),
    );
  } finally {
    await harness.close();
  }
});

test("an assigned work item the user cannot read is refused uniformly, whether or not they can see a notebook", async () => {
  const { fixture, harness } = await open();
  const refusal = new NotebookAccessError().message;
  try {
    // BOB sees nothing: Jira answers the unscoped search with 200 and no issues.
    const hidden = await call(harness, assign(fixture.failure.issueKey), BOB);
    assert.equal(state(hidden), "TASK_STATE_FAILED", text(hidden));
    assert.equal(text(hidden), refusal);
    // ALICE sees the notebook but not this one work item.
    fixture.hiddenIssues.add(`${ALICE.id}:${fixture.failure.issueKey}`);
    const partial = await call(harness, assign(fixture.failure.issueKey), ALICE);
    assert.equal(state(partial), "TASK_STATE_FAILED", text(partial));
    assert.equal(text(partial), refusal);
  } finally {
    await harness.close();
  }
});

test("an assigned agent holding only the system token reads nothing and refuses", async () => {
  const { fixture, harness } = await open();
  try {
    const result = await call(harness, assign(fixture.failure.issueKey), AGENT);
    assert.equal(state(result), "TASK_STATE_FAILED", text(result));
    assert.match(text(result), /as the person who/i);
    assert.equal(
      fixture.requests.filter((request) => request.token === `Bearer ${SYSTEM}`)
        .length,
      0,
    );
    assert.equal(fixture.requests.length, 0);
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("a user token that belongs to someone other than the signed principal is refused before any read", async () => {
  const { fixture, harness } = await open();
  try {
    const result = await call(
      harness,
      assign(fixture.failure.issueKey),
      { id: "22222", headers: { "x-forge-oauth-user": "user-33333" } },
    );
    assert.equal(state(result), "TASK_STATE_FAILED", text(result));
    assert.match(text(result), /as the person who/i);
    assert.equal(
      fixture.requests.filter((request) => request.path !== "/rest/api/3/myself")
        .length,
      0,
    );
  } finally {
    await harness.close();
  }
});

test("another person cannot poll, list or answer the task, and learns nothing about it", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pinNotebook(harness, fixture);
    const request = assign(fixture.failure.issueKey);
    request.params.message.parts[0] = {
      text: "## Space Instructions\nconfirm first\n",
    } as never;
    const started = await call(harness, request, ALICE);
    assert.equal(state(started), "TASK_STATE_INPUT_REQUIRED", text(started));
    const taskId = started.result?.task.id as string;
    const contextId = started.result?.task.contextId as string;
    const poll = (who: typeof ALICE, method: string, params: object) =>
      call(harness, { jsonrpc: "2.0", id: crypto.randomUUID(), method, params }, who);

    const own = await poll(ALICE, "GetTask", { id: taskId });
    assert.equal(own.result?.id ?? own.result?.task?.id, taskId);
    const other = await poll(BOB, "GetTask", { id: taskId });
    const unknown = await poll(BOB, "GetTask", { id: crypto.randomUUID() });
    assert.equal(other.result, undefined);
    assert.equal(other.error?.code, unknown.error?.code);
    assert.equal(other.error?.message.replace(taskId, "ID"), unknown.error?.message.replace(/[0-9a-f-]{36}/, "ID"));

    const listed = await poll(BOB, "ListTasks", {});
    assert.equal(JSON.stringify(listed).includes(taskId), false);
    const mine = await poll(ALICE, "ListTasks", {});
    assert.equal(JSON.stringify(mine).includes(taskId), true);

    const hijack = await call(
      harness,
      { ...chatReply("SendMessage", contextId, "yes"), params: {
        message: { ...chatReply("SendMessage", contextId, "yes").params.message, taskId },
      } },
      BOB,
    );
    assert.equal(JSON.stringify(hijack).includes("TASK_STATE_COMPLETED"), false);
    const unknownReply = await call(
      harness,
      { ...chatReply("SendMessage", contextId, "yes"), params: {
        message: { ...chatReply("SendMessage", contextId, "yes").params.message, taskId: crypto.randomUUID() },
      } },
      BOB,
    );
    assert.equal(hijack.error?.code, unknownReply.error?.code);
    assert.equal(
      hijack.error?.message.replace(taskId, "ID"),
      unknownReply.error?.message.replace(/[0-9a-f-]{36}/, "ID"),
    );
    assert.equal(
      [...fixture.properties.keys()].some((key) => key.startsWith("asfound-evidence-")),
      false,
    );
    const finished = await call(
      harness,
      { ...chatReply("SendMessage", contextId, "yes"), params: {
        message: { ...chatReply("SendMessage", contextId, "yes").params.message, taskId },
      } },
      ALICE,
    );
    assert.equal(state(finished), "TASK_STATE_COMPLETED", text(finished));
  } finally {
    await harness.close();
  }
});

test("a follow-up without the person's token does not reuse the token from the first turn", async () => {
  const { fixture, harness } = await open();
  try {
    const request = assign(fixture.failure.issueKey);
    request.params.message.parts[0] = {
      text: "## Space Instructions\nconfirm first\n",
    } as never;
    const started = await call(harness, request, ALICE);
    assert.equal(state(started), "TASK_STATE_INPUT_REQUIRED", text(started));
    const taskId = started.result?.task.id as string;
    const contextId = started.result?.task.contextId as string;
    const reads = fixture.requests.length;
    const reply = chatReply("SendMessage", contextId, "yes");
    const tokenless = await call(
      harness,
      { ...reply, params: { message: { ...reply.params.message, taskId } } },
      AGENT,
    );
    assert.notEqual(state(tokenless), "TASK_STATE_COMPLETED", text(tokenless));
    assert.equal(fixture.requests.length, reads);
    assert.equal(
      [...fixture.properties.keys()].some((key) => key.startsWith("asfound-evidence-")),
      false,
    );
  } finally {
    await harness.close();
  }
});

test("a restart keeps the task for its owner, resumes it once, and never for another person", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".w2d-restart-test-"));
  const file = join(directory, "state.db");
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(directory);
  });
  const fixture = notebookFixture();
  const request = assign(fixture.failure.issueKey);
  request.params.message.parts[0] = {
    text: "## Space Instructions\nconfirm first\n",
  } as never;
  let harness = await startHarness({
    dbFile: file,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  let taskId = "";
  try {
    await pinNotebook(harness, fixture);
    const started = await call(harness, request, ALICE);
    assert.equal(state(started), "TASK_STATE_INPUT_REQUIRED", text(started));
    taskId = started.result?.task.id as string;
  } finally {
    await harness.close();
  }
  harness = await startHarness({
    dbFile: file,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    const rpc = (who: typeof ALICE) =>
      call(
        harness,
        { jsonrpc: "2.0", id: crypto.randomUUID(), method: "GetTask", params: { id: taskId } },
        who,
      );
    const bob = await rpc(BOB);
    assert.equal(bob.result, undefined);
    const alice = await rpc(ALICE);
    assert.equal(alice.result?.id ?? alice.result?.task?.id, taskId);
    const handoffs = () =>
      [...fixture.properties.keys()].filter((key) =>
        key.startsWith("asfound-evidence-"),
      ).length;
    assert.equal(handoffs(), 0);
    const restored = chatReply("SendMessage", undefined, "## Space Instructions\nconfirm first\n");
    const context = await call(
      harness,
      { ...restored, params: { message: { ...restored.params.message, taskId } } },
      ALICE,
    );
    assert.equal(state(context), "TASK_STATE_INPUT_REQUIRED", text(context));
    assert.match(text(context), /Context restored/);
    const reply = chatReply("SendMessage", undefined, "yes");
    const message = { ...reply.params.message, taskId };
    const done = await call(
      harness,
      { ...reply, params: { message } },
      ALICE,
    );
    assert.equal(state(done), "TASK_STATE_COMPLETED", text(done));
    assert.equal(handoffs(), 1);
    const again = await call(
      harness,
      { jsonrpc: "2.0", id: crypto.randomUUID(), method: "GetTask", params: { id: taskId } },
      ALICE,
    );
    assert.equal(again.result?.status?.state ?? again.result?.task?.status?.state, "TASK_STATE_COMPLETED");
    assert.equal(handoffs(), 1);
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

for (const permission of ["EDIT_ISSUES", "ADD_COMMENTS"])
  test(`a person lacking only ${permission} gets no evidence handoff`, async () => {
    const { fixture, harness } = await open();
    try {
      fixture.lacking.add(`22222:${permission}`);
      const result = await call(harness, assign(fixture.failure.issueKey), ALICE);
      assert.equal(state(result), "TASK_STATE_FAILED", text(result));
      assert.equal(
        [...fixture.properties.keys()].some((key) => key.startsWith("asfound-evidence-")),
        false,
      );
    } finally {
      await harness.close();
    }
  });

test("a person who may read but lacks comment or edit permission gets no app write", async () => {
  const { fixture, harness } = await open();
  try {
    fixture.lacking.add("22222:EDIT_ISSUES");
    fixture.lacking.add("22222:ADD_COMMENTS");
    const result = await call(harness, assign(fixture.failure.issueKey), ALICE);
    assert.equal(state(result), "TASK_STATE_FAILED", text(result));
    assert.equal(
      [...fixture.properties.keys()].some((key) => key.startsWith("asfound-evidence-")),
      false,
    );
  } finally {
    await harness.close();
  }
});
