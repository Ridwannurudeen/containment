import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { reportForCalibration } from "../../forge/src/core.ts";
import { canonical } from "../../shared/engine.ts";
import { Jira } from "../../forge/src/jira.ts";
import { readNotebook } from "../src/notebook.js";
import {
  assignmentRequest,
  chatReply,
  eventState,
  eventText,
  makeKeys,
  pinNotebook as pin,
  startHarness,
  parseSse,
  sseEvents,
  type Harness,
  type JsonRpcEnvelope,
} from "./helpers.js";
import { notebookFixture } from "./notebook-fixture.js";

const text = (response: JsonRpcEnvelope) =>
  String(response.result?.task?.status?.message?.parts?.[0]?.text ?? "");
const call = async (
  harness: Harness,
  request: object,
  headers?: Record<string, string>,
) => (await (await harness.rpc(request, headers)).json()) as JsonRpcEnvelope;
function file(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".cp4-test-"));
  const path = join(dir, "state.db");
  t.after(() => {
    rmSync(path, { force: true });
    rmdirSync(dir);
  });
  return path;
}

test("structured assignment without text computes the current linked Jira notebook with the site's policy", async () => {
  const fixture = notebookFixture("linear");
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    assert.equal((await pin(harness, fixture)).status, 204);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts.splice(0, 1);
    const result = await call(harness, request);
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(result),
    );
    assert.match(
      text(result),
      /^REF-100G look-back: 42 still conform, 0 now fail, 15 indeterminate/,
    );
    const notebook = await readNotebook(
      fixture.fetchImpl,
      "https://jira.invalid",
      "system-token",
      fixture.failure.issueKey,
    );
    assert.ok(notebook?.calibration);
    const report = reportForCalibration(
      notebook.lab,
      notebook.calibration.data,
      "linear",
    );
    assert.ok(text(result).includes(report.hash));
    assert.ok(
      fixture.requests.every((entry) =>
        entry.token?.startsWith("Bearer system-token"),
      ),
    );
    assert.equal(fixture.comments.length, 1);
    await call(harness, request);
    assert.equal(
      fixture.comments.length,
      1,
      "same hash recovers the app comment",
    );
  } finally {
    await harness.close();
  }
});

test("export authenticity is checked before any exported record or chunk is followed", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    const response = await call(
      harness,
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    assert.match(text(response), /has not been authenticated by Forge/);
    assert.equal(fixture.comments.length, 0);
    assert.ok(
      !fixture.requests.some((entry) =>
        /properties\/asfound-notebook-[a-f0-9]/.test(entry.path),
      ),
    );
    assert.equal((await pin(harness, fixture, "a2a-json-rpc")).status, 403);
  } finally {
    await harness.close();
  }
});

test("task-time reads reject a deleted link and a changed release specification", async () => {
  for (const change of ["link", "specification"] as const) {
    const fixture = notebookFixture();
    if (change === "link")
      fixture.issues.get(fixture.failure.issueId)!.fields.issuelinks = [];
    else {
      const lot = [...fixture.issues.values()].find(
        (issue) => issue.properties.asfound.kind === "lot",
      )!;
      if (lot.properties.asfound.kind === "lot")
        lot.properties.asfound.data.specifications[0].upper += 1;
    }
    await assert.rejects(
      readNotebook(
        fixture.fetchImpl,
        "https://jira.invalid",
        "system-token",
        fixture.failure.issueKey,
      ),
      change === "link"
        ? /Missing issue link/
        : /conflicts with recorded release evidence/,
    );
  }
});

test("incomplete chunks fail closed instead of returning partial measurement rows", async () => {
  const fixture = notebookFixture();
  const index = fixture.properties.get("asfound-notebook") as {
    chunks: string[];
  };
  fixture.properties.delete(index.chunks[0]);
  await assert.rejects(
    readNotebook(
      fixture.fetchImpl,
      "https://jira.invalid",
      "system-token",
      fixture.failure.issueKey,
    ),
    /HTTP 404/,
  );
});

test("SQL fallback reads unmirrored instruments and calibrations from the authenticated transport", async () => {
  const fixture = notebookFixture();
  const normal = await readNotebook(
    fixture.fetchImpl,
    "https://jira.invalid",
    "system-token",
    fixture.failure.issueKey,
  );
  const records = fixture.records.map(({ record, ready, issueId, issueKey }) =>
    record.kind === "lot" ||
    (record.kind === "calibration" && record.data.result === "fail")
      ? { record, ready, issueId, issueKey }
      : { record, ready },
  );
  const serialized = canonical({
    settings: { ...fixture.settings, recordsMode: "forge-storage" },
    records,
    measurements: fixture.lab.measurements,
    checks: fixture.lab.checks,
  });
  const revision = createHash("sha256").update(serialized).digest("hex");
  const key = `asfound-notebook-${revision}-0`;
  fixture.properties.set(key, {
    version: 1,
    revision,
    index: 0,
    data: serialized,
  });
  fixture.properties.set("asfound-notebook", {
    version: 1,
    ready: true,
    revision,
    chunks: [key],
  });
  const fallback = await readNotebook(
    fixture.fetchImpl,
    "https://jira.invalid",
    "system-token",
    fixture.failure.issueKey,
    (_project, actual) => assert.equal(actual, revision),
  );
  assert.ok(normal?.calibration && fallback?.calibration);
  assert.equal(fallback.lab.instruments.length, 5);
  assert.equal(fallback.lab.calibrations.length, 7);
  for (const policy of ["step", "linear", "bounded"] as const)
    assert.equal(
      reportForCalibration(fallback.lab, fallback.calibration.data, policy)
        .hash,
      reportForCalibration(normal.lab, normal.calibration.data, policy).hash,
    );
});

test("Space Instructions pause for review, Relevant Context is cited, and the confirmer is mentioned only in Jira", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts[0].text =
      "## Space Instructions\nReview procedure before computation.\n## Relevant Context for This Task\n[Procedure](https://example.invalid/procedure)\n[Certificate](https://example.invalid/certificate)";
    const first = await call(harness, request);
    assert.equal(first.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(fixture.comments.length, 0);
    const reply = chatReply("SendMessage", first.result?.task.contextId, "yes");
    const done = await call(harness, {
      ...reply,
      params: {
        message: {
          ...reply.params.message,
          parts: [
            ...reply.params.message.parts,
            { data: { userAccountId: "fictional-confirmer" } },
          ],
        },
      },
    });
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    assert.match(text(done), /https:\/\/example.invalid\/certificate/);
    assert.match(
      JSON.stringify(fixture.comments[0]),
      /"type":"mention","attrs":\{"id":"fictional-confirmer"\}/,
    );
  } finally {
    await harness.close();
  }
});

test("follow-up context preserves earlier Space Instructions and citations", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts[0].text =
      "## Space Instructions\nDo not post comments.\n## Relevant Context for This Task\nhttps://example.invalid/original-procedure";
    const started = await call(harness, request);
    const contextId = started.result?.task.contextId;
    const addition =
      "## Relevant Context for This Task\nhttps://example.invalid/additional-certificate";
    const paused = await call(
      harness,
      chatReply("SendMessage", contextId, addition),
    );
    assert.equal(paused.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    const done = await call(
      harness,
      chatReply("SendMessage", contextId, "yes"),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      JSON.stringify(done),
    );
    assert.equal(
      fixture.comments.length,
      0,
      "additional context cannot remove a write restriction",
    );
    assert.match(text(done), /Do not post comments/);
    assert.match(text(done), /https:\/\/example.invalid\/original-procedure/);
    assert.match(
      text(done),
      /https:\/\/example.invalid\/additional-certificate/,
    );
  } finally {
    await harness.close();
  }
});

for (const depth of [2, 3])
  test(`Space Instructions retain descendant headings at level ${depth + 1} until the enclosing section ends`, async () => {
    const fixture = notebookFixture();
    const harness = await startHarness({
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    try {
      await pin(harness, fixture);
      const request = assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      );
      const heading = "#".repeat(depth);
      request.params.message.parts[0].text = `${heading} Space Instructions\nReview procedure.\n${heading}# Confidentiality\nDo not post comments.\n${heading} Relevant Context for This Task\nhttps://example.invalid/procedure\n${heading}# Certificates\nhttps://example.invalid/certificate\n${heading} Other task material\nexcluded-context-sentinel`;
      const started = await call(harness, request);
      assert.match(text(started), /Do not post comments/);
      const done = await call(
        harness,
        chatReply("SendMessage", started.result?.task.contextId, "yes"),
      );
      assert.equal(
        done.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        JSON.stringify(done),
      );
      assert.equal(fixture.comments.length, 0);
      assert.match(text(done), /Do not post comments/);
      assert.match(text(done), /https:\/\/example.invalid\/certificate/);
      assert.doesNotMatch(text(done), /excluded-context-sentinel/);
    } finally {
      await harness.close();
    }
  });

for (const method of ["SendMessage", "SendStreamingMessage"] as const)
  test(`a reconstructed terminal task is returned on ${method} after the calibration is corrected while offline`, async (t) => {
    const path = file(t);
    const fixture = notebookFixture();
    const keys = await makeKeys();
    let harness = await startHarness({
      keys,
      dbFile: path,
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts[0].text =
      "## Space Instructions\nReview procedure.";
    const started = await call(harness, request);
    const task = started.result?.task;
    assert.equal(task.status.state, "TASK_STATE_INPUT_REQUIRED");
    await harness.close();
    const issue = fixture.issues.get(fixture.failure.issueId)!;
    if (issue.properties.asfound.kind === "calibration")
      issue.properties.asfound.data.result = "pass";
    issue.fields.status.name = "To Do";
    harness = await startHarness({
      keys,
      dbFile: path,
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    try {
      const response = await harness.rpc(
        chatReply(method, task.contextId, "yes"),
      );
      const events =
        method === "SendMessage"
          ? [(await response.json()) as JsonRpcEnvelope]
          : parseSse(await response.text());
      assert.ok(events.length > 0);
      for (const event of events)
        assert.equal(event.error, undefined, JSON.stringify(event));
      assert.equal(
        eventState(events.at(-1)!),
        "TASK_STATE_COMPLETED",
        JSON.stringify(events),
      );
      assert.equal(events[0].result?.task.id, task.id);
      assert.match(eventText(events.at(-1)!) ?? "", /not a failed calibration/);
      assert.equal(fixture.comments.length, 0);
    } finally {
      await harness.close();
    }
  });

test("a nested Relevant Context heading does not end its enclosing Space Instructions", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts[0].text =
      "## Space Instructions\nReview procedure.\n### Relevant Context for This Task\nhttps://example.invalid/procedure\n### Confidentiality\nDo not post comments.";
    const first = await call(harness, request);
    assert.match(text(first), /Do not post comments/);
    const done = await call(
      harness,
      chatReply("SendMessage", first.result?.task.contextId, "yes"),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      JSON.stringify(done),
    );
    assert.match(text(done), /Do not post comments/);
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("a paused structured task survives restart without storing its instructions, context links, tokens, or account ids", async (t) => {
  const path = file(t);
  const fixture = notebookFixture();
  const keys = await makeKeys();
  let harness = await startHarness({
    keys,
    dbFile: path,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  await pin(harness, fixture);
  const instructions =
    "## Space Instructions\nDo not post comments. private-procedure-sentinel\n## Relevant Context for This Task\nhttps://example.invalid/private-certificate";
  const request = assignmentRequest(
    "SendMessage",
    "ISSUE_ASSIGNMENT",
    fixture.failure.issueKey,
  );
  request.params.message.parts[0].text = instructions;
  const started = await call(harness, request);
  const task = started.result?.task;
  assert.equal(task.status.state, "TASK_STATE_INPUT_REQUIRED");
  await harness.close();
  const bytes = readFileSync(path).toString("utf8");
  for (const value of [
    "private-procedure-sentinel",
    "private-certificate",
    "system-token",
    "22222",
    "REF-100G",
    "Fictional Customer",
  ])
    assert.equal(bytes.includes(value), false, value);
  harness = await startHarness({
    keys,
    dbFile: path,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    const missingToken = await call(
      harness,
      {
        jsonrpc: "2.0",
        id: "poll",
        method: "GetTask",
        params: { id: task.id },
      },
      { "x-forge-oauth-system": "" },
    );
    assert.equal(
      missingToken.result?.status.state,
      "TASK_STATE_INPUT_REQUIRED",
    );
    const bare = await call(
      harness,
      chatReply("SendMessage", task.contextId, "yes"),
    );
    assert.equal(bare.result?.task.id, task.id);
    assert.match(text(bare), /Re-send the same context/);
    const restored = await call(
      harness,
      chatReply("SendMessage", task.contextId, instructions),
    );
    assert.match(text(restored), /Context restored/);
    const done = await call(
      harness,
      chatReply("SendMessage", task.contextId, "yes"),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    assert.equal(
      fixture.comments.length,
      0,
      "read-only instruction survives service restart",
    );
  } finally {
    await harness.close();
  }
});

for (const method of ["GetTask", "SendMessage", "SubscribeToTask"] as const)
  test(`a persisted running task resumes on ${method} with fresh credentials`, async (t) => {
    const path = file(t);
    const fixture = notebookFixture();
    const keys = await makeKeys();
    let harness = await startHarness({
      keys,
      dbFile: path,
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts[0].text =
      "## Space Instructions\nReview procedure.";
    const first = await call(harness, request);
    const task = first.result?.task;
    await harness.close();
    // The committed running descriptor is the recovery boundary, independent of a socket's lifetime.
    const db = new DatabaseSync(path);
    const row = db
      .prepare("SELECT descriptor FROM continuations WHERE task_id = ?")
      .get(task.id) as { descriptor: string };
    const descriptor = JSON.parse(row.descriptor) as Record<string, unknown>;
    descriptor.phase = "running";
    descriptor.contextHash = createHash("sha256").update("").digest("hex");
    db.prepare("UPDATE continuations SET descriptor = ? WHERE task_id = ?").run(
      JSON.stringify(descriptor),
      task.id,
    );
    db.prepare("UPDATE tasks SET state = 2 WHERE id = ?").run(task.id);
    db.close();
    harness = await startHarness({
      keys,
      dbFile: path,
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    try {
      if (method === "SubscribeToTask") {
        const events = parseSse(
          await (
            await harness.rpc({
              jsonrpc: "2.0",
              id: "subscribe",
              method,
              params: { id: task.id },
            })
          ).text(),
        );
        assert.ok(events.length > 1, JSON.stringify(events));
        for (const event of events)
          assert.equal(event.error, undefined, JSON.stringify(event));
        assert.equal(events[0].result?.task.id, task.id);
        assert.equal(eventState(events.at(-1)!), "TASK_STATE_COMPLETED");
        assert.match(eventText(events.at(-1)!) ?? "", /^REF-100G look-back:/);
      } else {
        const polled =
          method === "GetTask"
            ? await call(harness, {
                jsonrpc: "2.0",
                id: "poll",
                method,
                params: { id: task.id },
              })
            : await call(
                harness,
                chatReply("SendMessage", task.contextId, "continue"),
              );
        assert.equal(
          polled.result?.task?.status.state ?? polled.result?.status.state,
          "TASK_STATE_COMPLETED",
          JSON.stringify(polled),
        );
      }
      assert.equal(fixture.comments.length, 1);
    } finally {
      await harness.close();
    }
  });

test("reset in chat directs the caller to the admin page without mutating Jira", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    const result = await call(
      harness,
      chatReply("SendMessage", undefined, "reset lab"),
    );
    assert.match(
      text(result),
      /only in the Jira administrator configuration page/,
    );
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("chat fallback computes the requested instrument rather than the calibration used to discover the notebook", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    const first = await call(
      harness,
      chatReply(
        "SendMessage",
        undefined,
        "BAL-02 failed calibration on 2026-11-18, as-found +0.5 mg ± 0.1 mg",
      ),
    );
    assert.match(text(first), /^BAL-02 failed calibration/);
    const done = await call(
      harness,
      chatReply("SendMessage", first.result?.task.contextId, "yes"),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    assert.match(text(done), /^BAL-02 look-back:/);
  } finally {
    await harness.close();
  }
});

test("a calibration corrected to pass between reads cannot start a structured failure", async () => {
  const fixture = notebookFixture();
  const issue = fixture.issues.get(fixture.failure.issueId)!;
  let reads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    if (
      [
        `/rest/api/3/issue/${fixture.failure.issueId}`,
        `/rest/api/3/issue/${fixture.failure.issueKey}`,
      ].includes(new URL(String(input)).pathname) &&
      ++reads === 2
    ) {
      if (issue.properties.asfound.kind === "calibration")
        issue.properties.asfound.data.result = "pass";
      issue.fields.status.name = "To Do";
    }
    return fixture.fetchImpl(input, init);
  };
  await assert.rejects(
    readNotebook(
      fetchImpl,
      "https://jira.invalid",
      "system-token",
      fixture.failure.issueKey,
    ),
    /current Calibration is not failed/,
  );
});

test("a lost comment response is recovered from Jira without duplicate evidence", async () => {
  const fixture = notebookFixture();
  let lose = true;
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await fixture.fetchImpl(input, init);
    if (
      lose &&
      init?.method === "POST" &&
      new URL(String(input)).pathname.endsWith("/comment")
    ) {
      lose = false;
      throw new Error("simulated lost response");
    }
    return response;
  };
  const harness = await startHarness({ loadNotebook: readNotebook, fetchImpl });
  try {
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    const failed = await call(harness, request);
    assert.equal(failed.result?.task.status.state, "TASK_STATE_FAILED");
    assert.equal(fixture.comments.length, 1);
    const retried = await call(harness, request);
    assert.equal(
      retried.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(retried),
    );
    assert.equal(fixture.comments.length, 1);
  } finally {
    await harness.close();
  }
});

test("a paused chat task survives restart and re-enters its request under the same task id", async (t) => {
  const path = file(t);
  const fixture = notebookFixture();
  const keys = await makeKeys();
  let harness = await startHarness({
    keys,
    dbFile: path,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  await pin(harness, fixture);
  const request =
    "BAL-02 failed calibration on 2026-11-18, as-found +0.5 mg ± 0.1 mg";
  const first = await call(
    harness,
    chatReply("SendMessage", undefined, request),
  );
  const task = first.result?.task;
  await harness.close();
  harness = await startHarness({
    keys,
    dbFile: path,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    const resumed = await call(
      harness,
      chatReply("SendMessage", task.contextId, request),
    );
    assert.equal(resumed.result?.task.id, task.id);
    assert.match(text(resumed), /^BAL-02 failed calibration/);
    const done = await call(
      harness,
      chatReply("SendMessage", task.contextId, "yes"),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    assert.match(text(done), /^BAL-02 look-back:/);
  } finally {
    await harness.close();
  }
});

test("concurrent structured assignments publish one remote evidence comment", async () => {
  const fixture = notebookFixture();
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await fixture.fetchImpl(input, init);
    if (
      (!init?.method || init.method === "GET") &&
      new URL(String(input)).pathname.endsWith("/comment")
    )
      await new Promise((resolve) => setTimeout(resolve, 30));
    return response;
  };
  const harness = await startHarness({ loadNotebook: readNotebook, fetchImpl });
  try {
    await pin(harness, fixture);
    const responses = await Promise.all(
      [1, 2].map(() =>
        call(
          harness,
          assignmentRequest(
            "SendMessage",
            "ISSUE_ASSIGNMENT",
            fixture.failure.issueKey,
          ),
        ),
      ),
    );
    for (const result of responses)
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        text(result),
      );
    assert.equal(fixture.comments.length, 1);
  } finally {
    await harness.close();
  }
});

test("canceling a structured task during comment recovery prevents a later write", async () => {
  const fixture = notebookFixture();
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = () => {};
  const reached = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await fixture.fetchImpl(input, init);
    if (
      (!init?.method || init.method === "GET") &&
      new URL(String(input)).pathname.endsWith("/comment")
    ) {
      waiting();
      await released;
    }
    return response;
  };
  const harness = await startHarness({ loadNotebook: readNotebook, fetchImpl });
  try {
    await pin(harness, fixture);
    const response = await harness.rpc(
      assignmentRequest(
        "SendStreamingMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    const events = sseEvents(response);
    const first = await events.next();
    const task = first.value?.result?.task;
    await reached;
    const canceled = await call(harness, {
      jsonrpc: "2.0",
      id: "cancel",
      method: "CancelTask",
      params: { id: task.id },
    });
    assert.equal(canceled.result?.status.state, "TASK_STATE_CANCELED");
    release();
    for await (const _event of events) {
      /* Drain the canceled stream. */
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.comments.length, 0);
    const polled = await call(harness, {
      jsonrpc: "2.0",
      id: "poll",
      method: "GetTask",
      params: { id: task.id },
    });
    assert.equal(polled.result?.status.state, "TASK_STATE_CANCELED");
  } finally {
    release();
    await harness.close();
  }
});

test("two simultaneous confirmations complete one task without duplicate work", async () => {
  const fixture = notebookFixture();
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await fixture.fetchImpl(input, init);
    if (
      (!init?.method || init.method === "GET") &&
      new URL(String(input)).pathname.endsWith("/comment")
    )
      await new Promise((resolve) => setTimeout(resolve, 30));
    return response;
  };
  const harness = await startHarness({ loadNotebook: readNotebook, fetchImpl });
  try {
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts[0].text =
      "## Space Instructions\nReview the procedure.";
    const first = await call(harness, request);
    const responses = await Promise.all(
      [1, 2].map(() =>
        call(
          harness,
          chatReply("SendMessage", first.result?.task.contextId, "yes"),
        ),
      ),
    );
    for (const result of responses)
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        JSON.stringify(result),
      );
    assert.equal(fixture.comments.length, 1);
  } finally {
    await harness.close();
  }
});

test("canceling GetTask recovery preserves the canceled state and prevents write-back", async (t) => {
  const path = file(t);
  const fixture = notebookFixture();
  const keys = await makeKeys();
  let harness = await startHarness({
    keys,
    dbFile: path,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  await pin(harness, fixture);
  const request = assignmentRequest(
    "SendMessage",
    "ISSUE_ASSIGNMENT",
    fixture.failure.issueKey,
  );
  request.params.message.parts[0].text =
    "## Space Instructions\nReview procedure.";
  const first = await call(harness, request);
  const task = first.result?.task;
  await harness.close();
  const db = new DatabaseSync(path);
  const row = db
    .prepare("SELECT descriptor FROM continuations WHERE task_id = ?")
    .get(task.id) as { descriptor: string };
  const descriptor = JSON.parse(row.descriptor) as Record<string, unknown>;
  descriptor.phase = "running";
  descriptor.contextHash = createHash("sha256").update("").digest("hex");
  db.prepare("UPDATE continuations SET descriptor = ? WHERE task_id = ?").run(
    JSON.stringify(descriptor),
    task.id,
  );
  db.prepare("UPDATE tasks SET state = 2 WHERE id = ?").run(task.id);
  db.close();
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = () => {};
  const reached = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await fixture.fetchImpl(input, init);
    if (
      (!init?.method || init.method === "GET") &&
      new URL(String(input)).pathname.endsWith("/comment")
    ) {
      waiting();
      await released;
    }
    return response;
  };
  harness = await startHarness({
    keys,
    dbFile: path,
    loadNotebook: readNotebook,
    fetchImpl,
  });
  try {
    const pending = call(harness, {
      jsonrpc: "2.0",
      id: "poll",
      method: "GetTask",
      params: { id: task.id },
    });
    await reached;
    const canceled = await call(harness, {
      jsonrpc: "2.0",
      id: "cancel",
      method: "CancelTask",
      params: { id: task.id },
    });
    assert.equal(canceled.result?.status.state, "TASK_STATE_CANCELED");
    release();
    const recovered = await pending;
    assert.equal(recovered.result?.status.state, "TASK_STATE_CANCELED");
    assert.equal(fixture.comments.length, 0);
  } finally {
    release();
    await harness.close();
  }
});

test("a context reply waits for in-flight GetTask recovery of the same task", async (t) => {
  const path = file(t);
  const fixture = notebookFixture();
  const keys = await makeKeys();
  let harness = await startHarness({
    keys,
    dbFile: path,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  await pin(harness, fixture);
  const request = assignmentRequest(
    "SendMessage",
    "ISSUE_ASSIGNMENT",
    fixture.failure.issueKey,
  );
  request.params.message.parts[0].text =
    "## Space Instructions\nReview procedure.";
  const first = await call(harness, request);
  const task = first.result?.task;
  await harness.close();
  const db = new DatabaseSync(path);
  const row = db
    .prepare("SELECT descriptor FROM continuations WHERE task_id = ?")
    .get(task.id) as { descriptor: string };
  const descriptor = JSON.parse(row.descriptor) as Record<string, unknown>;
  descriptor.phase = "running";
  descriptor.contextHash = createHash("sha256").update("").digest("hex");
  db.prepare("UPDATE continuations SET descriptor = ? WHERE task_id = ?").run(
    JSON.stringify(descriptor),
    task.id,
  );
  db.prepare("UPDATE tasks SET state = 2 WHERE id = ?").run(task.id);
  db.close();
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = () => {};
  const reached = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  let gated = false;
  harness = await startHarness({
    keys,
    dbFile: path,
    fetchImpl: fixture.fetchImpl,
    loadNotebook: async (...args) => {
      const result = await readNotebook(...args);
      if (!gated) {
        gated = true;
        waiting();
        await released;
      }
      return result;
    },
  });
  try {
    const pending = call(harness, {
      jsonrpc: "2.0",
      id: "poll",
      method: "GetTask",
      params: { id: task.id },
    });
    await reached;
    const reply = call(
      harness,
      chatReply("SendMessage", task.contextId, "yes"),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    release();
    const [recovered, resumed] = await Promise.all([pending, reply]);
    assert.equal(
      recovered.result?.status.state,
      "TASK_STATE_COMPLETED",
      JSON.stringify(recovered),
    );
    assert.equal(
      resumed.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      JSON.stringify(resumed),
    );
    assert.equal(fixture.comments.length, 1);
  } finally {
    release();
    await harness.close();
  }
});

async function restartFixture(
  t: TestContext,
  running: boolean | "with-context" = false,
) {
  const path = file(t);
  const fixture = notebookFixture();
  const keys = await makeKeys();
  const harness = await startHarness({
    keys,
    dbFile: path,
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  const instructions = "## Space Instructions\nReview procedure.";
  let taskId: string;
  let contextId: string;
  try {
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts[0].text = instructions;
    const result = await call(harness, request);
    assert.equal(result.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    taskId = result.result?.task.id;
    contextId = result.result?.task.contextId;
  } finally {
    await harness.close();
  }
  if (running) {
    const db = new DatabaseSync(path);
    const row = db
      .prepare("SELECT descriptor FROM continuations WHERE task_id = ?")
      .get(taskId) as { descriptor: string };
    const descriptor = JSON.parse(row.descriptor) as Record<string, unknown>;
    descriptor.phase = "running";
    if (running === true)
      descriptor.contextHash = createHash("sha256").update("").digest("hex");
    db.prepare("UPDATE continuations SET descriptor = ? WHERE task_id = ?").run(
      JSON.stringify(descriptor),
      taskId,
    );
    db.prepare("UPDATE tasks SET state = 2 WHERE id = ?").run(taskId);
    db.close();
  }
  return { path, fixture, keys, taskId, contextId, instructions };
}

for (const running of [false, "with-context"] as const)
  test(`a paused GetTask recovery (${running ? "running with context" : "confirm"}) does not answer a concurrent context-restoration reply`, async (t) => {
    const { path, fixture, keys, taskId, contextId, instructions } =
      await restartFixture(t, running);
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = () => {};
    const reached = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const harness = await startHarness({
      keys,
      dbFile: path,
      fetchImpl: fixture.fetchImpl,
      loadNotebook: async (...args) => {
        const notebook = await readNotebook(...args);
        waiting();
        await released;
        return notebook;
      },
    });
    try {
      const pending = call(harness, {
        jsonrpc: "2.0",
        id: "poll",
        method: "GetTask",
        params: { id: taskId },
      });
      await reached;
      const reply = call(
        harness,
        chatReply("SendMessage", contextId, instructions),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      release();
      const [polled, restored] = await Promise.all([pending, reply]);
      assert.equal(polled.result?.id, taskId, JSON.stringify(polled));
      assert.equal(restored.result?.task.id, taskId, JSON.stringify(restored));
      assert.match(text(restored), /Context restored/);
      const done = await call(
        harness,
        chatReply("SendMessage", contextId, "yes"),
      );
      assert.equal(
        done.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        JSON.stringify(done),
      );
      assert.equal(fixture.comments.length, 1);
    } finally {
      release();
      await harness.close();
    }
  });

test(
  "SubscribeToTask shares in-flight GetTask recovery and streams progress before a blocked write, then cancellation",
  { timeout: 10000 },
  async (t) => {
    const { path, fixture, keys, taskId } = await restartFixture(t, true);
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = () => {};
    const reached = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const harness = await startHarness({
      keys,
      dbFile: path,
      loadNotebook: readNotebook,
      fetchImpl: async (input, init) => {
        const response = await fixture.fetchImpl(input, init);
        if (
          (!init?.method || init.method === "GET") &&
          new URL(String(input)).pathname.endsWith("/comment")
        ) {
          waiting();
          await released;
        }
        return response;
      },
    });
    try {
      const pending = call(harness, {
        jsonrpc: "2.0",
        id: "poll",
        method: "GetTask",
        params: { id: taskId },
      });
      await reached;
      const response = await harness.rpc({
        jsonrpc: "2.0",
        id: "subscribe",
        method: "SubscribeToTask",
        params: { id: taskId },
      });
      assert.match(
        response.headers.get("content-type") ?? "",
        /text\/event-stream/,
      );
      const events = sseEvents(response);
      const first = await events.next();
      assert.equal(first.value?.result?.task.id, taskId);
      const canceled = await call(harness, {
        jsonrpc: "2.0",
        id: "cancel",
        method: "CancelTask",
        params: { id: taskId },
      });
      assert.equal(canceled.result?.status.state, "TASK_STATE_CANCELED");
      release();
      const received = [first.value!];
      for await (const event of events) received.push(event);
      assert.equal(
        eventState(received.at(-1)!),
        "TASK_STATE_CANCELED",
        JSON.stringify(received),
      );
      assert.equal((await pending).result?.status.state, "TASK_STATE_CANCELED");
      assert.equal(fixture.comments.length, 0);
    } finally {
      release();
      await harness.close();
    }
  },
);

test(
  "a tokenless restart subscription closes with a snapshot and leaves credentialed recovery possible",
  { timeout: 10000 },
  async (t) => {
    const { path, fixture, keys, taskId } = await restartFixture(t, true);
    const harness = await startHarness({
      keys,
      dbFile: path,
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    try {
      const request = {
        jsonrpc: "2.0",
        id: "subscribe",
        method: "SubscribeToTask",
        params: { id: taskId },
      };
      const events = parseSse(
        await (
          await harness.rpc(request, { "x-forge-oauth-system": "" })
        ).text(),
      );
      assert.equal(events.length, 1, JSON.stringify(events));
      assert.equal(eventState(events[0]), "TASK_STATE_WORKING");
      assert.equal(fixture.comments.length, 0);
      const recovered = parseSse(await (await harness.rpc(request)).text());
      assert.equal(
        eventState(recovered.at(-1)!),
        "TASK_STATE_COMPLETED",
        JSON.stringify(recovered),
      );
      assert.equal(fixture.comments.length, 1);
      const terminal = await call(harness, request);
      assert.equal(terminal.error?.code, -32004);
      const unknown = await call(harness, {
        ...request,
        params: { id: crypto.randomUUID() },
      });
      assert.equal(unknown.error?.code, -32001);
    } finally {
      await harness.close();
    }
  },
);

for (const method of ["GetTask", "SubscribeToTask"] as const)
  test(`a second paused subscription waits for in-flight ${method} reconstruction`, async (t) => {
    const { path, fixture, keys, taskId } = await restartFixture(t);
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = () => {};
    const reached = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const harness = await startHarness({
      keys,
      dbFile: path,
      fetchImpl: fixture.fetchImpl,
      loadNotebook: async (...args) => {
        const notebook = await readNotebook(...args);
        waiting();
        await released;
        return notebook;
      },
    });
    try {
      const request = {
        jsonrpc: "2.0",
        id: "first",
        method,
        params: { id: taskId },
      };
      const pending = harness.rpc(request);
      await reached;
      const second = harness.rpc({
        ...request,
        id: "second",
        method: "SubscribeToTask",
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      release();
      const [, raw] = await Promise.all([
        pending.then((response) => response.text()),
        second.then((response) => response.text()),
      ]);
      const events = parseSse(raw);
      assert.equal(
        eventState(events.at(-1)!),
        "TASK_STATE_INPUT_REQUIRED",
        JSON.stringify(events),
      );
      assert.match(eventText(events.at(-1)!) ?? "", /task survived a restart/);
      assert.equal(fixture.comments.length, 0);
    } finally {
      release();
      await harness.close();
    }
  });

test("the notebook index is read only from the pinned anchor and the anchor must be the lowest-id Calibration", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    assert.equal((await pin(harness, fixture)).status, 204);
    const done = await call(
      harness,
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    const reads = fixture.requests.filter((entry) =>
      /properties\/asfound-notebook/.test(entry.path),
    );
    assert.ok(reads.length >= 3);
    assert.ok(
      reads.every((entry) =>
        entry.path.startsWith(
          `/rest/api/3/issue/${fixture.anchorIssueId}/properties/`,
        ),
      ),
      JSON.stringify(reads.map((entry) => entry.path)),
    );
    const other = fixture.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.issueId !== fixture.anchorIssueId,
    )!;
    for (const anchorIssueId of [other.issueId, null, "999999"]) {
      assert.equal(
        (await pin(harness, { revision: fixture.revision, anchorIssueId }))
          .status,
        204,
      );
      const refused = await call(
        harness,
        assignmentRequest(
          "SendMessage",
          "ISSUE_ASSIGNMENT",
          fixture.failure.issueKey,
        ),
      );
      assert.equal(refused.result?.task.status.state, "TASK_STATE_FAILED");
      assert.match(
        text(refused),
        /not been authenticated by Forge|anchor/,
        String(anchorIssueId),
      );
    }
  } finally {
    await harness.close();
  }
});

test("a Forge summary with the shared look-back line suppresses the agent comment", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    const notebook = await readNotebook(
      fixture.fetchImpl,
      "https://jira.invalid",
      "system-token",
      fixture.failure.issueKey,
    );
    const hash = reportForCalibration(
      notebook!.lab,
      notebook!.calibration!.data,
      "step",
    ).hash;
    fixture.comments.push({
      body: {
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Computed evidence." },
              { type: "hardBreak" },
              { type: "text", text: `look-back ${hash}` },
            ],
          },
        ],
      },
    });
    const done = await call(
      harness,
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    assert.equal(fixture.comments.length, 1);
    assert.match(text(done), /Already posted/);
  } finally {
    await harness.close();
  }
});

test("the agent comment carries the look-back line so Forge reuses it", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    await call(
      harness,
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    assert.equal(fixture.comments.length, 1);
    const jira = new Jira(async (path, options) =>
      fixture.fetchImpl(`https://jira.invalid${path}`, options),
    );
    const notebook = await readNotebook(
      fixture.fetchImpl,
      "https://jira.invalid",
      "system-token",
      fixture.failure.issueKey,
    );
    const hash = reportForCalibration(
      notebook!.lab,
      notebook!.calibration!.data,
      "step",
    ).hash;
    assert.equal(
      await jira.findLookBackComment(fixture.failure.issueId, hash),
      "1",
    );
  } finally {
    await harness.close();
  }
});

async function evidenceHash(fixture: ReturnType<typeof notebookFixture>) {
  const notebook = await readNotebook(
    fixture.fetchImpl,
    "https://jira.invalid",
    "system-token",
    fixture.failure.issueKey,
  );
  return reportForCalibration(
    notebook!.lab,
    notebook!.calibration!.data,
    "step",
  ).hash;
}

function countLine(fixture: ReturnType<typeof notebookFixture>, line: string) {
  return JSON.stringify(fixture.comments).split(line).length - 1;
}

test("Forge posting between the agent's search and its post leaves exactly one evidence comment", async () => {
  const fixture = notebookFixture();
  let raced = false;
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (!raced && init?.method === "POST" && url.endsWith("/comment")) {
        raced = true;
        const forge = new Jira(async (path, options) =>
          fixture.fetchImpl(`https://jira.invalid${path}`, options),
        );
        assert.equal(
          await forge.findLookBackComment(
            fixture.failure.issueId,
            await evidenceHash(fixture),
          ),
          undefined,
        );
        await forge.comment(
          fixture.failure.issueId,
          `Computed evidence.\nlook-back ${await evidenceHash(fixture)}`,
        );
      }
      return fixture.fetchImpl(input, init);
    },
  });
  try {
    await pin(harness, fixture);
    const done = await call(
      harness,
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    assert.equal(raced, true);
    assert.equal(fixture.comments.length, 1);
    // The lowest id (Forge's) survives, completed with the agent's richer evidence.
    assert.equal((fixture.comments[0] as { id: string }).id, "1");
    assert.match(
      JSON.stringify(fixture.comments[0]),
      /report hash \(sha256 of lab and result\)/,
    );
    assert.equal(countLine(fixture, `look-back ${await evidenceHash(fixture)}`), 1);
  } finally {
    await harness.close();
  }
});

test("Forge finishing after the agent removes its own later duplicate", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    await call(
      harness,
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    assert.equal(fixture.comments.length, 1);
    const hash = await evidenceHash(fixture);
    const forge = new Jira(async (path, options) =>
      fixture.fetchImpl(`https://jira.invalid${path}`, options),
    );
    // A stale Forge search found nothing, so it posts anyway.
    await forge.comment(fixture.failure.issueId, `Summary\nlook-back ${hash}`);
    assert.equal(fixture.comments.length, 2);
    assert.equal(
      await forge.reconcileLookBackComments(fixture.failure.issueId, hash),
      "1",
    );
    assert.equal(fixture.comments.length, 1);
    assert.equal(countLine(fixture, `look-back ${hash}`), 1);
    assert.doesNotMatch(JSON.stringify(fixture.comments), /Summary/);
  } finally {
    await harness.close();
  }
});

test("a repeat run repairs duplicates left by an interrupted post", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pin(harness, fixture);
    const hash = await evidenceHash(fixture);
    for (const name of ["first", "second"])
      fixture.comments.push({
        body: {
          type: "doc",
          version: 1,
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: name },
                { type: "hardBreak" },
                { type: "text", text: `look-back ${hash}` },
              ],
            },
          ],
        },
      });
    const done = await call(
      harness,
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        fixture.failure.issueKey,
      ),
    );
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    assert.equal(fixture.comments.length, 1);
    assert.match(JSON.stringify(fixture.comments[0]), /first/);
  } finally {
    await harness.close();
  }
});

test("Forge posting first keeps the confirmer and context links in the surviving comment", async () => {
  const fixture = notebookFixture();
  let raced = false;
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: async (input, init) => {
      if (
        !raced &&
        init?.method === "POST" &&
        String(input).endsWith("/comment")
      ) {
        raced = true;
        const forge = new Jira(async (path, options) =>
          fixture.fetchImpl(`https://jira.invalid${path}`, options),
        );
        await forge.postEvidenceComment(
          fixture.failure.issueId,
          "Forge summary",
          `Computed evidence.\nlook-back ${await evidenceHash(fixture)}`,
        );
      }
      return fixture.fetchImpl(input, init);
    },
  });
  try {
    await pin(harness, fixture);
    const request = assignmentRequest(
      "SendMessage",
      "ISSUE_ASSIGNMENT",
      fixture.failure.issueKey,
    );
    request.params.message.parts[0].text =
      "## Space Instructions\nReview procedure before computation.\n## Relevant Context for This Task\n[Procedure](https://example.invalid/procedure)\n[Certificate](https://example.invalid/certificate)";
    const first = await call(harness, request);
    const reply = chatReply("SendMessage", first.result?.task.contextId, "yes");
    const done = await call(harness, {
      ...reply,
      params: {
        message: {
          ...reply.params.message,
          parts: [
            ...reply.params.message.parts,
            { data: { userAccountId: "fictional-confirmer" } },
          ],
        },
      },
    });
    assert.equal(
      done.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(done),
    );
    assert.equal(raced, true);
    assert.equal(fixture.comments.length, 1);
    const survivor = JSON.stringify(fixture.comments[0]);
    assert.match(survivor, /"id":"1"/);
    assert.match(survivor, /"type":"mention","attrs":\{"id":"fictional-confirmer"\}/);
    assert.match(survivor, /https:\/\/example.invalid\/procedure/);
    assert.match(survivor, /https:\/\/example.invalid\/certificate/);
  } finally {
    await harness.close();
  }
});
