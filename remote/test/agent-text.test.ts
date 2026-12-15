import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignmentRequest,
  chatReply,
  FAILED_REF,
  startHarness,
  type JsonRpcEnvelope,
} from "./helpers.js";

test("the public agent card only advertises the text interaction", async () => {
  const harness = await startHarness();
  try {
    const response = await fetch(`${harness.url}/.well-known/agent-card.json`);
    assert.equal(response.status, 200);
    const card = (await response.json()) as {
      capabilities: { extensions?: unknown[] };
      defaultInputModes: string[];
      defaultOutputModes: string[];
      skills: { description: string }[];
    };
    assert.deepEqual(card.capabilities.extensions ?? [], []);
    assert.deepEqual(card.defaultInputModes, ["text/plain"]);
    assert.deepEqual(card.defaultOutputModes, ["text/markdown"]);
    assert.match(card.skills[0].description, /queues evidence for Forge to post/);
  } finally {
    await harness.close();
  }
});

test("a legacy client gets a text question and can confirm it by typing", async () => {
  const harness = await startHarness();
  try {
    const headers = {
      "a2a-version": "1.0",
      "A2A-Extensions": "https://a2ui.org/a2a-extension/a2ui/v0.9",
    };
    const opened = await harness.rpc(
      chatReply("SendMessage", undefined, FAILED_REF),
      headers,
    );
    assert.equal(opened.status, 200);
    const question = ((await opened.json()) as JsonRpcEnvelope).result?.task;
    assert.equal(question.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(question.status.message.parts.length, 1);
    assert.match(question.status.message.parts[0].text, /\(yes\/no\)$/);
    assert.equal(opened.headers.get("a2a-extensions"), null);

    const request = chatReply("SendMessage", question.contextId, "");
    for (const parts of [
      [{ data: { answer: "yes" } }],
      [{ text: "yes" }, { data: { action: { name: "toolsDecided" } } }],
      [
        { text: "yes" },
        { data: { userAccountId: "fixture-user", action: { name: "toolsDecided" } } },
      ],
    ]) {
      const ignored = await harness.rpc({
        ...request,
        params: { message: { ...request.params.message, parts } },
      }, headers);
      assert.equal(ignored.status, 200);
      const waiting = ((await ignored.json()) as JsonRpcEnvelope).result?.task;
      assert.equal(waiting.id, question.id);
      assert.equal(waiting.status.state, "TASK_STATE_INPUT_REQUIRED");
      assert.equal(waiting.status.message.parts[0].text, question.status.message.parts[0].text);
    }

    const reply = chatReply("SendMessage", question.contextId, "yes");
    const confirmed = await harness.rpc({
      ...reply,
      params: {
        message: {
          ...reply.params.message,
          parts: [
            ...reply.params.message.parts,
            { data: { userAccountId: "fixture-user", extra: true } },
          ],
        },
      },
    }, headers);
    assert.equal(confirmed.status, 200);
    const done = ((await confirmed.json()) as JsonRpcEnvelope).result?.task;
    assert.equal(done.id, question.id);
    assert.equal(done.status.state, "TASK_STATE_COMPLETED");
    assert.match(done.status.message.parts[0].text, /^REF-100G look-back: /);
  } finally {
    await harness.close();
  }
});

test("Jira assignment still uses its work item when another data part precedes it", async () => {
  const harness = await startHarness();
  try {
    const request = assignmentRequest("SendMessage");
    const response = await harness.rpc({
      ...request,
      params: {
        message: {
          ...request.params.message,
          parts: [{ data: { action: { name: "toolsDecided" } } }, ...request.params.message.parts],
        },
      },
    });
    assert.equal(response.status, 200);
    const task = ((await response.json()) as JsonRpcEnvelope).result?.task;
    assert.equal(task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.deepEqual(harness.jira.reads, ["CAL-7"]);
    const log = harness.logs.find((entry) => entry.event === "invocation");
    assert.equal(log?.invocationType, "ISSUE_ASSIGNMENT");
    assert.equal(log.issueKey, "CAL-7");
  } finally {
    await harness.close();
  }
});

test("a complete Jira assignment takes precedence over partial metadata", async (t) => {
  const harness = await startHarness();
  t.after(harness.close);
  const request = assignmentRequest("SendMessage");
  const message = request.params.message;
  const [instruction, assignment] = message.parts;
  assert.ok(assignment.data);
  const response = await harness.rpc({
    ...request,
    params: {
      message: {
        ...message,
        parts: [
          instruction,
          { data: { invocationType: "ISSUE_ASSIGNMENT" } },
          { data: { ...assignment.data, extra: true } },
        ],
      },
    },
  });
  assert.equal(response.status, 200);
  const task = ((await response.json()) as JsonRpcEnvelope).result?.task;
  assert.equal(task.status.state, "TASK_STATE_INPUT_REQUIRED");
  assert.deepEqual(harness.jira.reads, ["CAL-7"]);
});

test("conflicting Jira assignments fail before reading either work item", async (t) => {
  const harness = await startHarness();
  t.after(harness.close);
  const request = assignmentRequest("SendMessage");
  const message = request.params.message;
  const other = assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-8");
  const response = await harness.rpc({
    ...request,
    params: {
      message: {
        ...message,
        parts: [...message.parts, other.params.message.parts[1]],
      },
    },
  });
  assert.equal(response.status, 200);
  const task = ((await response.json()) as JsonRpcEnvelope).result?.task;
  assert.equal(task.status.state, "TASK_STATE_FAILED");
  assert.match(task.status.message.parts[0].text, /conflicting work item details/);
  assert.deepEqual(harness.jira.reads, []);
  const log = harness.logs.find((entry) => entry.event === "invocation");
  assert.ok(log);
  assert.equal(log.invocationType, undefined);
  assert.equal(log.issueKey, undefined);
});
