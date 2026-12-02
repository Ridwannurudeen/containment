import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { NOTHING_TO_DO } from "../src/agent.js";
import { AGENT_NAME } from "../src/brand.js";
import {
  assignmentRequest,
  chatReply,
  FAILED_REF,
  type Harness,
  type JsonRpcEnvelope,
  startHarness,
} from "./helpers.js";

const SUMMARY =
  "REF-100G look-back: 42 still conform, 4 now fail, 11 indeterminate.";

describe("JSON-RPC handler (SendMessage, GetTask, CancelTask)", () => {
  let harness: Harness;
  before(async () => {
    harness = await startHarness();
  });
  after(() => harness.close());

  const call = async (body: object, headers?: Record<string, string>) => {
    const response = await harness.rpc(body, headers);
    assert.equal(response.status, 200);
    return (await response.json()) as JsonRpcEnvelope;
  };

  test("failed-calibration work item -> confirm -> yes -> look-back posted on the work item", async () => {
    const started = Date.now();
    const first = await call(assignmentRequest("SendMessage"));
    assert.ok(Date.now() - started < 2000, "ack must be fast");
    const task = first.result?.task;
    assert.ok(task, JSON.stringify(first));
    assert.equal(task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(task.status.message.role, "ROLE_AGENT");
    assert.match(
      task.status.message.parts[0].text,
      /^REF-100G failed calibration on 2026-11-18 \(work item created\): as-found \+80 mg ± 0\.1 mg, so REF-100G is 80 mg above its assigned value and instruments adjusted against it read low\. Window: from its last calibration on 2026-05-04 and still open\. .* You wrote: "REF-100G failed calibration, as-found \+80\.00 mg ± 0\.10 mg"\. Run the look-back .*\(policy: step\)\? \(yes\/no\)$/,
    );
    assert.deepEqual(harness.jira.reads, ["CAL-7"]);

    const invocation = harness.logs.find(
      (record) =>
        record.event === "invocation" && record.method === "SendMessage",
    );
    assert.ok(invocation);
    assert.equal(invocation.invocationType, "ISSUE_ASSIGNMENT");
    assert.equal(invocation.issueKey, "CAL-7");
    assert.equal(invocation.hasSystemToken, true);
    assert.ok(
      !JSON.stringify(harness.logs).includes("token-for-test"),
      "tokens must never be logged",
    );

    const resumed = await call(
      chatReply("SendMessage", task.contextId, "yes"),
      { "a2a-version": "1.0" },
    );
    const done = resumed.result?.task;
    assert.ok(done, JSON.stringify(resumed));
    assert.equal(done.id, task.id, "resume continues the same task");
    assert.equal(done.status.state, "TASK_STATE_COMPLETED");
    const finalText: string = done.status.message.parts[0].text;
    assert.ok(finalText.startsWith(SUMMARY), finalText);
    assert.match(
      finalText,
      /Shipped lots needing review: Fictional Customer A \(lots? [\d, ]+\); Fictional Customer B \(lots? [\d, ]+\)\./,
    );
    assert.match(
      finalText,
      /<details>\n<summary>Evidence<\/summary>[\s\S]*report hash \(sha256 of lab and result\): [0-9a-f]{64}[\s\S]*<\/details>/,
    );
    assert.match(
      finalText,
      /DOSE01-03 on DOSE-01 \(REF-100G -> BAL-01 -> DOSE-01\)[^\n]*step:[^;\n]* -> fails[^\n]*Overall: NOW FAILS\./,
    );
    assert.ok(
      finalText.includes(
        `Posted on CAL-7 as ${AGENT_NAME} (app) (system token)`,
      ),
    );

    assert.equal(harness.jira.comments.length, 1);
    assert.equal(
      harness.jira.comments[0].authorization,
      "Bearer system-token-for-test",
    );
    assert.equal(
      harness.jira.comments[0].path,
      "/rest/api/3/issue/CAL-7/comment",
    );
    const comment = JSON.stringify(harness.jira.comments[0].body);
    assert.ok(comment.includes(`${AGENT_NAME}: ${SUMMARY}`));
    assert.match(comment, /BAL01-B-02 on BAL-01/);

    const polled = await call({
      jsonrpc: "2.0",
      id: "poll",
      method: "GetTask",
      params: { id: task.id },
    });
    assert.equal(polled.result?.status.state, "TASK_STATE_COMPLETED");
  });

  test("running the same work item again replays the stored look-back", async () => {
    const first = await call(assignmentRequest("SendMessage"));
    const done = await call(
      chatReply("SendMessage", first.result?.task.contextId, "yes"),
    );
    const text: string = done.result?.task.status.message.parts[0].text;
    assert.ok(text.startsWith(SUMMARY));
    assert.match(text, /Replayed the look-back already recorded for CAL-7/);
    assert.match(text, /Already posted on CAL-7, so not posted again\./);
    assert.equal(harness.jira.comments.length, 1);
  });

  test("a second failure of the same standard under another work item asks replace or add", async () => {
    harness.jira.issues["CAL-21"] = {
      summary: "REF-100G failed calibration, as-found +0.08 mg ± 0.10 mg",
    };
    const first = await call(
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-21"),
    );
    const contextId = first.result?.task.contextId;
    const question: string = first.result?.task.status.message.parts[0].text;
    assert.match(
      question,
      /REF-100G already has a failure recorded under CAL-7 \(as-found \+80 mg on 2026-11-18\) and has not been recalibrated since\. Reply "replace" .* "add" .* or "no" to stop \(policy: step\)\.$/,
    );
    assert.doesNotMatch(question, /Also recorded in this window/);
    const yes = await call(chatReply("SendMessage", contextId, "yes"));
    assert.equal(yes.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    const done = await call(chatReply("SendMessage", contextId, "replace"));
    const text: string = done.result?.task.status.message.parts[0].text;
    assert.match(text, /^REF-100G look-back: 57 still conform, 0 now fail/);
    assert.match(
      text,
      /This replaces the failure recorded under CAL-7 \(REF-100G as-found \+80 on 2026-11-18\), which stays on record as superseded; any comment already posted on CAL-7 still shows the old result\./,
    );
    const last = JSON.stringify(harness.jira.comments.at(-1)?.body);
    assert.match(last, /This replaces the failure recorded under CAL-7/);
  });

  test("an edited work item supersedes its earlier look-back and says so", async () => {
    harness.jira.issues["CAL-21"] = { summary: FAILED_REF };
    const first = await call(
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-21"),
    );
    const question: string = first.result?.task.status.message.parts[0].text;
    assert.match(question, /This replaces the look-back recorded for CAL-21/);
    assert.match(question, /\(yes\/no\)$/);
    const done = await call(
      chatReply("SendMessage", first.result?.task.contextId, "yes"),
    );
    const text: string = done.result?.task.status.message.parts[0].text;
    assert.ok(text.startsWith(SUMMARY), text);
    assert.match(text, /supersedes the earlier look-back for CAL-21/);
    const last = JSON.stringify(harness.jira.comments.at(-1)?.body);
    assert.match(last, /supersedes the earlier look-back/);
  });

  test("a work item that cannot be read is reported as unread, not as empty", async () => {
    harness.jira.issues["CAL-22"] = { summary: FAILED_REF, status: 403 };
    const reply = await call(
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-22"),
    );
    assert.equal(reply.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(
      reply.result?.task.status.message.parts[0].text,
      /^Could not read CAL-22 \(HTTP 403: You do not have permission\)/,
    );
  });

  test("a sign given in words is asked for again, not guessed", async () => {
    const reply = await call(
      chatReply(
        "SendMessage",
        undefined,
        "REF-100G failed calibration, as-found: light by 0.80 mg ± 0.10 mg",
      ),
    );
    assert.equal(reply.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(
      reply.result?.task.status.message.parts[0].text,
      /I could not tell the sign of the as-found/,
    );
  });

  test("a line that mentions a failure but does not parse gets a format hint", async () => {
    const reply = await call(
      chatReply(
        "SendMessage",
        undefined,
        "REF-100G failed its calibration today",
      ),
    );
    assert.match(
      reply.result?.task.status.message.parts[0].text,
      /^I could not read a failed calibration in/,
    );
  });

  test("an ordinary work item completes at once with no question and no comment", async () => {
    const before = harness.jira.comments.length;
    const reply = await call(
      assignmentRequest("SendMessage", "ISSUE_WORKFLOW_ASSIGNMENT", "CAL-8"),
    );
    assert.equal(reply.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.equal(
      reply.result?.task.status.message.parts[0].text,
      NOTHING_TO_DO,
    );
    assert.equal(harness.jira.comments.length, before);
  });

  test("a 'no' answer completes without running the look-back", async () => {
    harness.jira.issues["CAL-9"] = { summary: FAILED_REF };
    const before = harness.jira.comments.length;
    const first = await call(
      assignmentRequest("SendMessage", "ISSUE_COMMENT_MENTION", "CAL-9"),
    );
    const no = await call(
      chatReply("SendMessage", first.result?.task.contextId, "no"),
    );
    assert.equal(no.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(no.result?.task.status.message.parts[0].text, /not run/);
    assert.equal(harness.jira.comments.length, before);
  });

  test("an unclear answer asks again and keeps the task paused", async () => {
    const first = await call(assignmentRequest("SendMessage"));
    const again = await call(
      chatReply("SendMessage", first.result?.task.contextId, "maybe"),
    );
    assert.equal(again.result?.task.id, first.result?.task.id);
    assert.equal(again.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
  });

  test("a failure written in Rovo chat runs without a work item and posts nothing", async () => {
    const before = harness.jira.comments.length;
    const first = await call(
      chatReply(
        "SendMessage",
        undefined,
        "BAL-02 failed calibration, as-found +0.5 mg ± 0.1 mg",
      ),
    );
    assert.equal(first.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    const done = await call(
      chatReply("SendMessage", first.result?.task.contextId, "Yes"),
    );
    const text: string = done.result?.task.status.message.parts[0].text;
    assert.match(
      text,
      /^BAL-02 look-back: 18 still conform, 0 now fail, 0 indeterminate\./,
    );
    assert.match(text, /No work item in this context/);
    assert.equal(harness.jira.comments.length, before);
  });

  test("an instrument that is not in the lab is named", async () => {
    harness.jira.issues["CAL-10"] = {
      summary: "GAUGE-9 failed calibration, as-found 1 mg ± 0.1 mg",
    };
    const reply = await call(
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-10"),
    );
    assert.equal(reply.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(
      reply.result?.task.status.message.parts[0].text,
      /GAUGE-9 is not in this site's lab\. Known instruments: BAL-01/,
    );
  });

  test("'reset lab' only inside a sentence does not reset anything", async () => {
    const reply = await call(
      chatReply("SendMessage", undefined, "please don't reset lab yet"),
    );
    assert.doesNotMatch(
      reply.result?.task.status.message.parts[0].text,
      /Sample lab reset|Reset\?/,
    );
  });

  test("two failures in one chat conversation each get their own look-back", async () => {
    const first = await call(
      chatReply(
        "SendMessage",
        undefined,
        "BAL-02 failed calibration, as-found +0.5 mg ± 0.1 mg",
      ),
    );
    const contextId = first.result?.task.contextId;
    assert.match(
      first.result?.task.status.message.parts[0].text,
      /already has a failure recorded under an earlier Rovo chat \(as-found \+0\.5 mg/,
    );
    await call(chatReply("SendMessage", contextId, "add"));
    const second = await call(chatReply("SendMessage", contextId, FAILED_REF));
    assert.equal(second.result?.task.contextId, contextId);
    assert.match(
      second.result?.task.status.message.parts[0].text,
      /already has a failure recorded under CAL-21/,
    );
    const done = await call(chatReply("SendMessage", contextId, "add"));
    const text: string = done.result?.task.status.message.parts[0].text;
    assert.match(text, /^REF-100G look-back: /);
    assert.doesNotMatch(text, /Replayed/);
  });

  test("'reset lab' in chat asks first, then re-seeds the site's lab", async () => {
    const ask = await call(chatReply("SendMessage", undefined, "reset lab"));
    assert.equal(ask.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.match(
      ask.result?.task.status.message.parts[0].text,
      /Reset\? \(yes\/no\)$/,
    );
    const reset = await call(
      chatReply("SendMessage", ask.result?.task.contextId, "yes"),
    );
    assert.equal(reset.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(
      reset.result?.task.status.message.parts[0].text,
      /Sample lab reset/,
    );
    const first = await call(assignmentRequest("SendMessage"));
    const done = await call(
      chatReply("SendMessage", first.result?.task.contextId, "yes"),
    );
    assert.doesNotMatch(
      done.result?.task.status.message.parts[0].text,
      /Replayed/,
    );
  });

  test("CancelTask cancels a paused task", async () => {
    const first = await call(assignmentRequest("SendMessage"));
    const canceled = await call({
      jsonrpc: "2.0",
      id: "c",
      method: "CancelTask",
      params: { id: first.result?.task.id },
    });
    assert.equal(
      canceled.result?.status.state,
      "TASK_STATE_CANCELED",
      JSON.stringify(canceled),
    );
  });

  test("GetTask for an unknown task returns TaskNotFoundError (-32001)", async () => {
    const missing = await call({
      jsonrpc: "2.0",
      id: "m",
      method: "GetTask",
      params: { id: crypto.randomUUID() },
    });
    assert.equal(missing.error?.code, -32001);
  });
});

describe("write-back with both tokens", () => {
  let harness: Harness;
  before(async () => {
    harness = await startHarness({ writeBackMode: "both" });
  });
  after(() => harness.close());

  test("WRITE_BACK_MODE=both posts one comment per token", async () => {
    const first = (await (
      await harness.rpc(assignmentRequest("SendMessage"))
    ).json()) as JsonRpcEnvelope;
    const done = (await (
      await harness.rpc(
        chatReply("SendMessage", first.result?.task.contextId, "yes"),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(done.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.deepEqual(
      harness.jira.comments.map((comment) => comment.authorization),
      ["Bearer user-token-for-test", "Bearer system-token-for-test"],
    );
  });
});

describe("JSON-RPC: questions about repeated failures", () => {
  let harness: Harness;
  before(async () => {
    harness = await startHarness();
  });
  after(() => harness.close());

  const call = async (body: object) => {
    const response = await harness.rpc(body);
    assert.equal(response.status, 200);
    return (await response.json()) as JsonRpcEnvelope;
  };
  const text = (reply: JsonRpcEnvelope): string =>
    reply.result?.task.status.message.parts[0].text;

  test("a question left open while the same item fails elsewhere is asked again", async () => {
    harness.jira.issues["CAL-201"] = { summary: FAILED_REF };
    harness.jira.issues["CAL-202"] = {
      summary: "REF-100G failed calibration, as-found -0.80 mg ± 0.10 mg",
    };
    const a = await call(
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-201"),
    );
    const b = await call(
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-202"),
    );
    assert.match(text(b), /\(yes\/no\)$/);
    await call(chatReply("SendMessage", a.result?.task.contextId, "yes"));
    const stale = await call(
      chatReply("SendMessage", b.result?.task.contextId, "yes"),
    );
    assert.equal(stale.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.match(
      text(stale),
      /^The lab's records changed while this question was open, so please answer again\. .*already has a failure recorded under CAL-201/,
    );
    const helped = await call(
      chatReply("SendMessage", b.result?.task.contextId, "yes"),
    );
    assert.match(
      text(helped),
      /^I need "replace", "add" or "no" here, because another failure of the same item is on record\./,
    );
    const done = await call(
      chatReply("SendMessage", b.result?.task.contextId, '"replace"'),
    );
    assert.match(
      text(done),
      /^REF-100G look-back: 57 still conform, 0 now fail, 0 indeterminate\./,
    );
  });

  test("after add, the reply names the other as-founds the result rests on", async () => {
    const first = await call(
      chatReply(
        "SendMessage",
        undefined,
        "REF-100G failed calibration, as-found +0.08 mg ± 0.10 mg",
      ),
    );
    const done = await call(
      chatReply("SendMessage", first.result?.task.contextId, "add"),
    );
    assert.match(
      text(done),
      /This result also rests on as-founds recorded elsewhere, which govern the readings up to their dates: CAL-202 \(REF-100G as-found -0\.8 on 2026-11-18\)\./,
    );
  });

  test("a stale look-back recorded in chat is named so a person can act on it", async () => {
    await call(chatReply("SendMessage", undefined, "reset lab")).then((ask) =>
      call(chatReply("SendMessage", ask.result?.task.contextId, "yes")),
    );
    const bal = await call(
      chatReply(
        "SendMessage",
        undefined,
        "BAL-01 failed calibration, as-found +0.5 mg ± 0.1 mg",
      ),
    );
    await call(chatReply("SendMessage", bal.result?.task.contextId, "yes"));
    harness.jira.issues["CAL-203"] = { summary: FAILED_REF };
    const ref = await call(
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-203"),
    );
    const today = new Date().toISOString().slice(0, 10);
    assert.ok(
      text(ref).includes(
        `Failures recorded for other items are used as known states and change this result: an earlier Rovo chat (BAL-01 as-found +0.5 on ${today}).`,
      ),
    );
    const done = await call(
      chatReply("SendMessage", ref.result?.task.contextId, "yes"),
    );
    assert.match(
      text(done),
      /should be run again: an earlier Rovo chat \(enter it again in chat and reply replace\)\./,
    );
    assert.doesNotMatch(text(done), /chat-[0-9a-f]{8}-/);
  });

  test("a written date today is accepted and one two days ahead is refused", async () => {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const today = await call(
      chatReply(
        "SendMessage",
        undefined,
        `BAL-02 failed calibration on ${day(0)}, as-found +0.5 mg ± 0.1 mg`,
      ),
    );
    assert.equal(today.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    const ahead = await call(
      chatReply(
        "SendMessage",
        undefined,
        `BAL-02 failed calibration on ${day(2)}, as-found +0.5 mg ± 0.1 mg`,
      ),
    );
    assert.equal(ahead.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(text(ahead), /is in the future/);
  });
});
