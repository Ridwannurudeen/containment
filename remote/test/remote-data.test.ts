import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readNotebook } from "../src/notebook.js";
import { trimLog } from "../src/retention.js";
import {
  assignmentRequest,
  chatReply,
  pinNotebook,
  signFit,
  startHarness,
  type Harness,
  type JsonRpcEnvelope,
} from "./helpers.js";
import { notebookFixture } from "./notebook-fixture.js";

const text = (response: JsonRpcEnvelope) =>
  String(response.result?.task?.status?.message?.parts?.[0]?.text ?? "");
const state = (response: JsonRpcEnvelope) =>
  response.result?.task?.status?.state ?? response.result?.status?.state;
const rpc = async (harness: Harness, body: object) =>
  (await (await harness.rpc(body)).json()) as JsonRpcEnvelope;
const handoffs = (fixture: ReturnType<typeof notebookFixture>) =>
  [...fixture.properties.keys()].filter((key) =>
    key.startsWith("asfound-evidence-"),
  ).length;

/** A task paused on its confirmation question, ready for "yes". */
async function paused(
  onPermissions?: (harness: Harness, fixture: ReturnType<typeof notebookFixture>) => Promise<void>,
) {
  const fixture = notebookFixture();
  let current: Harness | undefined;
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: async (input, init) => {
      const response = await fixture.fetchImpl(input, init);
      if (onPermissions && new URL(String(input)).pathname === "/rest/api/3/mypermissions")
        await onPermissions(current!, fixture);
      return response;
    },
  });
  current = harness;
  assert.equal((await pinNotebook(harness, fixture)).status, 204);
  const request = assignmentRequest(
    "SendMessage",
    "ISSUE_ASSIGNMENT",
    fixture.failure.issueKey,
  );
  request.params.message.parts[0] = {
    text: "## Space Instructions\nconfirm first\n",
  } as never;
  const started = await rpc(harness, request);
  assert.equal(state(started), "TASK_STATE_INPUT_REQUIRED", text(started));
  const task = started.result!.task as { id: string; contextId: string };
  const yes = () => {
    const reply = chatReply("SendMessage", task.contextId, "yes");
    return rpc(harness, {
      ...reply,
      params: { message: { ...reply.params.message, taskId: task.id } },
    });
  };
  return { fixture, harness, task, yes };
}

async function erase(harness: Harness, body: object, moduleKey = "lab-resolver") {
  return fetch(`${harness.url}/data-deletion`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${await signFit(harness.keys.privateKey, { moduleKey })}`,
    },
    body: JSON.stringify(body),
  });
}

test("a notebook revision pinned after the question opened is refused and nothing is written", async () => {
  const { fixture, harness, yes } = await paused();
  try {
    const moved = { revision: "0".repeat(64), anchorIssueId: fixture.anchorIssueId };
    assert.equal((await pinNotebook(harness, moved)).status, 204);
    const answer = await yes();
    assert.notEqual(state(answer), "TASK_STATE_COMPLETED", text(answer));
    assert.match(text(answer), /not been authenticated by Forge/);
    assert.equal(handoffs(fixture), 0);
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("a notebook that moves while the permission check is in flight writes nothing", async () => {
  let moved = false;
  const { fixture, harness, yes } = await paused(async (current, source) => {
    if (moved) return;
    moved = true;
    const next = { revision: "1".repeat(64), anchorIssueId: source.anchorIssueId };
    assert.equal((await pinNotebook(current, next)).status, 204);
  });
  try {
    const answer = await yes();
    assert.equal(moved, true);
    assert.notEqual(state(answer), "TASK_STATE_COMPLETED", text(answer));
    assert.equal(handoffs(fixture), 0);
  } finally {
    await harness.close();
  }
});

test("the reset signal drops a paused task so a late yes after re-pinning writes nothing", async () => {
  const { fixture, harness, yes } = await paused();
  try {
    assert.equal((await pinNotebook(harness, null)).status, 204);
    assert.equal((await pinNotebook(harness, fixture)).status, 204);
    const answer = await yes();
    assert.notEqual(state(answer), "TASK_STATE_COMPLETED", text(answer));
    assert.equal(handoffs(fixture), 0);
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("the erase signal deletes the installation's tasks and is open only to Forge functions", async () => {
  const { fixture, harness, task } = await paused();
  try {
    assert.equal(
      (await erase(harness, { scope: "installation" }, "a2a-json-rpc")).status,
      403,
    );
    assert.equal((await erase(harness, { scope: "everything" })).status, 400);
    assert.equal(
      (await erase(harness, { scope: "installation", extra: 1 })).status,
      400,
    );
    const before = await rpc(harness, {
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "GetTask",
      params: { id: task.id },
    });
    assert.equal(before.result?.id, task.id);

    const response = await erase(harness, { scope: "installation" });
    assert.equal(response.status, 200);
    const { deleted } = (await response.json()) as {
      deleted: { tasks: number; continuations: number; hashes: number };
    };
    assert.ok(deleted.tasks >= 1);
    assert.ok(deleted.continuations >= 1);
    assert.ok(deleted.hashes >= 1, "the notebook pin goes too");

    const after = await rpc(harness, {
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "GetTask",
      params: { id: task.id },
    });
    assert.equal(after.result, undefined);
    const listed = await rpc(harness, {
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "ListTasks",
      params: {},
    });
    assert.equal(JSON.stringify(listed).includes(task.id), false);
    const again = await rpc(
      harness,
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", fixture.failure.issueKey),
    );
    assert.match(text(again), /not been authenticated by Forge/);
    assert.equal(handoffs(fixture), 0);
  } finally {
    await harness.close();
  }
});

test("the log trim keeps recent lines and drops old or unreadable ones", (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".w2d-log-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "invocations.jsonl");
  const now = Date.parse("2026-12-13T12:00:00.000Z");
  const line = (days: number) =>
    JSON.stringify({ ts: new Date(now - days * 86_400_000).toISOString(), event: "x" });
  writeFileSync(file, [line(20), line(15), "not json", line(3), line(0)].join("\n") + "\n");
  assert.equal(trimLog(file, 14, now), 3);
  assert.deepEqual(readFileSync(file, "utf8").trim().split("\n"), [line(3), line(0)]);
  assert.equal(trimLog(file, 14, now), 0);
  assert.equal(trimLog(join(directory, "missing.jsonl"), 14, now), 0);
});
