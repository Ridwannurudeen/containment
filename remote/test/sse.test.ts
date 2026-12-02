import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  assignmentRequest,
  chatReply,
  eventState,
  eventText,
  type Harness,
  type JsonRpcEnvelope,
  parseSse,
  startHarness,
} from "./helpers.js";

describe("SSE streaming (SendStreamingMessage, SubscribeToTask)", () => {
  let harness: Harness;
  before(async () => {
    harness = await startHarness();
  });
  after(() => harness.close());

  const openTask = async () => {
    const response = await harness.rpc(
      assignmentRequest("SendStreamingMessage"),
    );
    assert.equal(response.status, 200);
    assert.match(
      response.headers.get("content-type") ?? "",
      /^text\/event-stream/,
    );
    return parseSse(await response.text());
  };

  test("assignment streams a task in WORKING, then the confirm question, then closes", async () => {
    const events = await openTask();
    assert.equal(events.length, 2, JSON.stringify(events));
    assert.ok(events[0].result?.task, "first event must be a Task");
    assert.equal(eventState(events[0]), "TASK_STATE_WORKING");
    assert.ok(events[1].result?.statusUpdate);
    assert.equal(eventState(events[1]), "TASK_STATE_INPUT_REQUIRED");
    assert.match(eventText(events[1]) ?? "", /^REF-100G failed calibration/);
    assert.equal(
      events[1].result?.statusUpdate.taskId,
      events[0].result?.task.id,
    );
  });

  test("resume streams one update per affected instrument and closes on COMPLETED", async () => {
    const [first] = await openTask();
    const { id: taskId, contextId } = first.result?.task;
    const response = await harness.rpc(
      chatReply("SendStreamingMessage", contextId, "yes"),
    );
    const events = parseSse(await response.text());
    assert.equal(events[0].result?.task.id, taskId);
    assert.deepEqual(events.map(eventState), [
      "TASK_STATE_WORKING",
      "TASK_STATE_WORKING",
      "TASK_STATE_WORKING",
      "TASK_STATE_WORKING",
      "TASK_STATE_WORKING",
      "TASK_STATE_COMPLETED",
    ]);
    assert.deepEqual(
      events.slice(1, 5).map((e) => (eventText(e) ?? "").split(":")[0]),
      [
        "Re-judged REF-100G",
        "Re-judged REF-100G -> BAL-01",
        "Re-judged REF-100G -> BAL-02",
        "Re-judged REF-100G -> BAL-01 -> DOSE-01",
      ],
    );
    assert.match(
      eventText(events[5]) ?? "",
      /^REF-100G look-back: 42 still conform, 4 now fail, 11 indeterminate\./,
    );
    for (const event of events)
      assert.equal(
        event.result?.task?.contextId ?? event.result?.statusUpdate.contextId,
        contextId,
      );

    const chat = parseSse(
      await (
        await harness.rpc(
          chatReply(
            "SendStreamingMessage",
            undefined,
            "BAL-02 failed calibration, as-found +0.5 mg ± 0.1 mg",
          ),
        )
      ).text(),
    );
    const chatDone = parseSse(
      await (
        await harness.rpc(
          chatReply(
            "SendStreamingMessage",
            chat[0].result?.task.contextId,
            "yes",
          ),
        )
      ).text(),
    );
    assert.deepEqual(chatDone.map(eventState), [
      "TASK_STATE_WORKING",
      "TASK_STATE_WORKING",
      "TASK_STATE_COMPLETED",
    ]);
    assert.equal(eventText(chatDone[0]), 'Received "yes".');

    const again = (await (
      await harness.rpc({
        jsonrpc: "2.0",
        id: "s2",
        method: "SubscribeToTask",
        params: { id: taskId },
      })
    ).json()) as JsonRpcEnvelope;
    assert.equal(
      again.error?.code,
      -32004,
      "SubscribeToTask on a terminal task is UnsupportedOperationError",
    );
  });
});
