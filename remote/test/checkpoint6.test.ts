import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { Calibration } from "../../shared/engine.ts";
import { adfText } from "../src/jira.js";
import { readNotebook } from "../src/notebook.js";
import {
  assignmentRequest,
  pinNotebook,
  startHarness,
  type Harness,
  type JsonRpcEnvelope,
} from "./helpers.js";
import { notebookFixture, readsOnlyAsPerson } from "./notebook-fixture.js";

const taskKey = "LAB-900";
const taskText = (response: JsonRpcEnvelope) =>
  String(response.result?.task?.status?.message?.parts?.[0]?.text ?? "");
const call = async (harness: Harness, request: object) =>
  (await (await harness.rpc(request)).json()) as JsonRpcEnvelope;

function measurementFixture(summary = "Measure the fill using BAL-01") {
  const fixture = notebookFixture();
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === `/rest/api/3/issue/${taskKey}`) {
      fixture.requests.push({
        path,
        token: new Headers(init?.headers).get("authorization"),
      });
      return Response.json({
        id: "900",
        key: taskKey,
        fields: {
          summary,
          description: "private-measurement-description-sentinel",
          project: { id: fixture.settings.projectId },
          status: { name: "To Do" },
        },
      });
    }
    if (path === `/rest/api/3/issue/${taskKey}/comment`) {
      fixture.requests.push({
        path,
        token: new Headers(init?.headers).get("authorization"),
      });
      if (init?.method === "POST") {
        fixture.comments.push(JSON.parse(String(init.body)) as unknown);
        return Response.json(
          { id: String(fixture.comments.length) },
          { status: 201 },
        );
      }
      return Response.json({
        comments: fixture.comments.map((comment) => ({
          ...(comment as object),
          author: (comment as { author?: unknown }).author ?? {
            accountId: "asfound-app",
            accountType: "app",
          },
        })),
        total: fixture.comments.length,
      });
    }
    return fixture.fetchImpl(input, init);
  };
  return { fixture, fetchImpl };
}

function currentCalibration(
  fixture: ReturnType<typeof notebookFixture>,
  id: string,
) {
  const entry = fixture.records.find(
    ({ record }) => record.kind === "calibration" && record.data.id === id,
  );
  assert.ok(entry?.record.kind === "calibration");
  return entry.record.data;
}

function instrumentIssue(
  fixture: ReturnType<typeof notebookFixture>,
  id: string,
) {
  const entry = fixture.records.find(
    ({ record }) => record.kind === "instrument" && record.data.id === id,
  );
  assert.ok(entry);
  return fixture.issues.get(entry.issueId)!;
}

function addCalibration(
  fixture: ReturnType<typeof notebookFixture>,
  data: Calibration,
) {
  const record = {
    version: 1 as const,
    kind: "calibration" as const,
    sample: true as const,
    data,
  };
  const issueId = String(800 + fixture.records.length);
  const issueKey = `LAB-${issueId}`;
  fixture.records.push({ record, issueId, issueKey, ready: true });
  fixture.issues.set(issueId, {
    id: issueId,
    key: issueKey,
    fields: {
      summary: "",
      description: null,
      project: { id: "10" },
      status: { name: "To Do" },
      labels: ["asfound-sample-v1"],
      issuelinks: [
        data.instrumentId,
        ...(data.standardId ? [data.standardId] : []),
      ].map((id) => ({
        type: { id: "12" },
        outwardIssue: {
          id: fixture.records.find(
            (entry) =>
              entry.record.kind === "instrument" && entry.record.data.id === id,
          )!.issueId,
        },
      })),
    },
    properties: { asfound: record },
  });
  fixture.publish();
}

async function assigned(
  source: ReturnType<typeof measurementFixture>,
  dbFile?: string,
) {
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
    dbFile,
  });
  try {
    await pinNotebook(harness, source.fixture);
    return {
      response: await call(
        harness,
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
      ),
      logs: harness.logs,
    };
  } finally {
    await harness.close();
  }
}

test("an assigned measurement completes with a posted app refusal for a recorded calibration expiry", async () => {
  const source = measurementFixture();
  currentCalibration(source.fixture, "CAL-BAL01-JUN").validUntil =
    "2026-07-01T00:00:00.000Z";
  const { response } = await assigned(source);
  assert.equal(
    response.result?.task.status.state,
    "TASK_STATE_COMPLETED",
    taskText(response),
  );
  assert.match(
    taskText(response),
    /Measurement declined:.*BAL-01.*lapsed.*2026-07-01/s,
  );
  assert.equal(source.fixture.comments.length, 1);
  assert.match(
    JSON.stringify(source.fixture.comments[0]),
    /Measurement declined/,
  );
  assert.match(taskText(response), /Posted on LAB-900 as the app/);
  // Evidence is read as the person; only the app's own comment lookup and post use the system token.
  assert.ok(readsOnlyAsPerson(source.fixture.requests));
});

test("a person without ADD_COMMENTS gets no measurement refusal comment", async () => {
  const source = measurementFixture();
  currentCalibration(source.fixture, "CAL-BAL01-JUN").validUntil =
    "2026-07-01T00:00:00.000Z";
  source.fixture.lacking.add("22222:ADD_COMMENTS");
  const { response } = await assigned(source);
  assert.equal(source.fixture.comments.length, 0);
  assert.doesNotMatch(taskText(response), /Posted on LAB-900 as the app/);
});

for (const status of ["Lapsed", "Expired", "Failed", "Suspect"])
  test(`an authoritative instrument ${status} status refuses a new measurement`, async () => {
    const source = measurementFixture();
    instrumentIssue(source.fixture, "BAL-01").fields.status.name = status;
    const { response } = await assigned(source);
    assert.match(
      taskText(response),
      new RegExp(`Measurement declined:.*BAL-01.*${status}`, "s"),
    );
    assert.equal(source.fixture.comments.length, 1);
  });

test("a failed ancestor refuses a depth-three measurement with the recorded chain", async () => {
  const source = measurementFixture("Weigh the next lot with DOSE-01");
  const { response } = await assigned(source);
  assert.match(
    taskText(response),
    /Measurement declined:.*REF-100G.*failed.*DOSE-01/s,
  );
  assert.equal(source.fixture.comments.length, 1);
});

test("a suspect ancestor status refuses even when its calibration property still says pass", async () => {
  const source = measurementFixture("Measure with DOSE-01");
  assert.ok(source.fixture.failure.record.kind === "calibration");
  source.fixture.failure.record.data.result = "pass";
  source.fixture.issues.get(
    source.fixture.failure.issueId,
  )!.fields.status.name = "To Do";
  instrumentIssue(source.fixture, "REF-100G").fields.status.name = "Suspect";
  const { response } = await assigned(source);
  assert.match(taskText(response), /Measurement declined:.*REF-100G.*Suspect/s);
});

test("a healthy instrument is not refused and no expiry interval or reading is invented", async () => {
  const source = measurementFixture("Measure with REF-B");
  const { response } = await assigned(source);
  assert.doesNotMatch(taskText(response), /Measurement declined/);
  assert.match(taskText(response), /No refusal condition/);
  assert.match(taskText(response), /No expiry recorded.*REF-B/);
  assert.match(taskText(response), /No measurement was taken/);
  assert.equal(source.fixture.comments.length, 0);
});

test("the newest passing calibration clears an old expiry but a future calibration cannot clear it", async () => {
  for (const future of [false, true]) {
    const source = measurementFixture("Measure with REF-B");
    const original = currentCalibration(source.fixture, "CAL-REFB-2026");
    original.validUntil = "2026-02-01T00:00:00.000Z";
    addCalibration(source.fixture, {
      ...original,
      id: "CAL-REFB-RENEWED",
      at: future ? "2099-01-01T00:00:00.000Z" : "2026-11-01T00:00:00.000Z",
      validUntil: "2099-02-01T00:00:00.000Z",
    });
    const { response } = await assigned(source);
    if (future)
      assert.match(taskText(response), /Measurement declined:.*lapsed/s);
    else assert.match(taskText(response), /No refusal condition/);
  }
});

test("a recalibrated reference is no longer refused for an old failed certificate", async () => {
  const source = measurementFixture("Measure with REF-100G");
  addCalibration(source.fixture, {
    ...currentCalibration(source.fixture, "CAL-REF100G-2026"),
    id: "CAL-REF-RESTORED",
    at: "2026-11-20T00:00:00.000Z",
    validUntil: "2099-01-01T00:00:00.000Z",
  });
  const { response } = await assigned(source);
  assert.match(taskText(response), /No refusal condition/);
  assert.equal(source.fixture.comments.length, 0);
});

test("restoring a parent does not clear an inherited failure until the child is recalibrated", async () => {
  for (const restoreChild of [false, true]) {
    const source = measurementFixture();
    addCalibration(source.fixture, {
      ...currentCalibration(source.fixture, "CAL-REF100G-2026"),
      id: "CAL-REF-RESTORED",
      at: "2026-11-20T00:00:00.000Z",
    });
    if (restoreChild)
      addCalibration(source.fixture, {
        ...currentCalibration(source.fixture, "CAL-BAL01-JUN"),
        id: "CAL-BAL-RESTORED",
        at: "2026-11-21T00:00:00.000Z",
      });
    const { response } = await assigned(source);
    if (restoreChild) assert.match(taskText(response), /No refusal condition/);
    else
      assert.match(
        taskText(response),
        /Measurement declined:.*REF-100G.*remains in its traceability window/s,
      );
  }
});

for (const restoreChild of [false, true])
  test(`a historical Jira Failed calibration ${restoreChild ? "clears after child recalibration" : "refuses an unrecalibrated child"} when its property says pass`, async () => {
    const source = measurementFixture();
    assert.ok(source.fixture.failure.record.kind === "calibration");
    source.fixture.failure.record.data.result = "pass";
    source.fixture.issues.get(
      source.fixture.failure.issueId,
    )!.fields.status.name = "Failed";
    addCalibration(source.fixture, {
      ...currentCalibration(source.fixture, "CAL-REF100G-2026"),
      id: "CAL-REF-RESTORED",
      at: "2026-11-20T00:00:00.000Z",
    });
    if (restoreChild)
      addCalibration(source.fixture, {
        ...currentCalibration(source.fixture, "CAL-BAL01-JUN"),
        id: "CAL-BAL-RESTORED",
        at: "2026-11-21T00:00:00.000Z",
      });
    const { response } = await assigned(source);
    assert.equal(
      response.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      taskText(response),
    );
    if (restoreChild) {
      assert.match(taskText(response), /No refusal condition/);
      assert.equal(source.fixture.comments.length, 0);
    } else {
      assert.match(
        taskText(response),
        /Measurement declined:.*REF-100G failed calibration CAL-REF100G-FAILED; BAL-01 remains in its traceability window \(REF-100G -> BAL-01\)/s,
      );
      assert.match(taskText(response), /Posted on LAB-900 as the app/);
      assert.equal(source.fixture.comments.length, 1);
    }
  });

test("the current certificate status can lapse without an invented expiry date", async () => {
  const source = measurementFixture("Measure with REF-B");
  const calibration = source.fixture.records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.instrumentId === "REF-B",
  )!;
  source.fixture.issues.get(calibration.issueId)!.fields.status.name = "Lapsed";
  const { response } = await assigned(source);
  assert.match(
    taskText(response),
    /Measurement declined:.*REF-B.*calibration.*Lapsed/s,
  );
});

test("the authenticated Forge-storage transport retains calibration expiry metadata", async () => {
  const source = measurementFixture();
  source.fixture.settings.recordsMode = "forge-storage";
  currentCalibration(source.fixture, "CAL-BAL01-JUN").validUntil =
    "2026-07-01T00:00:00.000Z";
  source.fixture.publish();
  const notebook = await readNotebook(
    source.fetchImpl,
    "https://jira.invalid",
    "system-token",
    undefined,
    undefined,
    "10",
  );
  assert.equal(
    notebook?.lab.calibrations.find(
      (calibration) => calibration.id === "CAL-BAL01-JUN",
    )?.validUntil,
    "2026-07-01T00:00:00.000Z",
  );
  const { response } = await assigned(source);
  assert.match(taskText(response), /Measurement declined:.*lapsed/s);
});

test("concurrent measurement assignments post only one app refusal for the same evidence", async () => {
  const source = measurementFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
  });
  try {
    await pinNotebook(harness, source.fixture);
    const results = await Promise.all(
      [1, 2].map(() =>
        call(
          harness,
          assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
        ),
      ),
    );
    for (const result of results)
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        taskText(result),
      );
    assert.equal(source.fixture.comments.length, 1);
  } finally {
    await harness.close();
  }
});

test("a lost refusal response is recovered from the app comment instead of posting twice", async () => {
  const source = measurementFixture();
  let lost = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await source.fetchImpl(input, init);
    if (
      !lost &&
      init?.method === "POST" &&
      new URL(String(input)).pathname.endsWith("/comment")
    ) {
      lost = true;
      throw new Error("local response-loss fixture");
    }
    return response;
  };
  const harness = await startHarness({ loadNotebook: readNotebook, fetchImpl });
  try {
    await pinNotebook(harness, source.fixture);
    const first = await call(
      harness,
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
    );
    assert.equal(
      first.result?.task.status.state,
      "TASK_STATE_FAILED",
      taskText(first),
    );
    const second = await call(
      harness,
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
    );
    assert.equal(
      second.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      taskText(second),
    );
    assert.match(taskText(second), /Already posted/);
    assert.equal(source.fixture.comments.length, 1);
  } finally {
    await harness.close();
  }
});

test("two foreign app refusals with the same evidence do not suppress this app's refusal", async () => {
  const source = measurementFixture();
  const first = await assigned(source);
  assert.equal(
    first.response.result?.task.status.state,
    "TASK_STATE_COMPLETED",
  );
  const foreign = {
    ...(source.fixture.comments[0] as object),
    author: { accountId: "foreign-app", accountType: "app" },
  };
  source.fixture.comments.splice(0, 1, foreign, structuredClone(foreign));
  const before = structuredClone(source.fixture.comments);
  const second = await assigned(source);
  assert.equal(
    second.response.result?.task.status.state,
    "TASK_STATE_COMPLETED",
    taskText(second.response),
  );
  assert.match(taskText(second.response), /Posted on LAB-900 as the app/);
  assert.equal(source.fixture.comments.length, 3);
  assert.deepEqual(source.fixture.comments.slice(0, 2), before);
});

for (const self of [
  { status: 401 },
  { status: 503 },
  { value: { accountType: "app" } },
  { value: { accountId: "unknown", accountType: "app" } },
  { value: { accountId: "asfound-app", accountType: "atlassian" } },
])
  test(`unresolved app identity prevents a measurement refusal POST (${JSON.stringify(self)})`, async () => {
    const source = measurementFixture();
    let mutations = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (
        path === "/rest/api/3/myself" &&
        new Headers(init?.headers).get("authorization")?.includes("system")
      )
        return "status" in self
          ? new Response(null, { status: self.status })
          : Response.json(self.value);
      if (path.endsWith("/comment") && init?.method && init.method !== "GET")
        mutations++;
      return source.fetchImpl(input, init);
    };
    const harness = await startHarness({
      loadNotebook: readNotebook,
      fetchImpl,
    });
    try {
      await pinNotebook(harness, source.fixture);
      const result = await call(
        harness,
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
      );
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_FAILED",
        taskText(result),
      );
      assert.match(taskText(result), /app identity/);
      assert.equal(mutations, 0);
      assert.equal(source.fixture.comments.length, 0);
    } finally {
      await harness.close();
    }
  });

test("a visible matching refusal cannot bypass unresolved app identity", async () => {
  const source = measurementFixture();
  await assigned(source);
  const before = structuredClone(source.fixture.comments);
  let mutations = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (
      path === "/rest/api/3/myself" &&
      new Headers(init?.headers).get("authorization")?.includes("system")
    )
      return Response.json({ accountType: "app" });
    if (path.endsWith("/comment") && init?.method && init.method !== "GET")
      mutations++;
    return source.fetchImpl(input, init);
  };
  const harness = await startHarness({ loadNotebook: readNotebook, fetchImpl });
  try {
    await pinNotebook(harness, source.fixture);
    const result = await call(
      harness,
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
    );
    assert.equal(result.result?.task.status.state, "TASK_STATE_FAILED");
    assert.match(taskText(result), /app identity/);
    assert.equal(mutations, 0);
    assert.deepEqual(source.fixture.comments, before);
  } finally {
    await harness.close();
  }
});

for (const outcome of ["lost", "500", "408"])
  test(`an uncertain refusal POST is not repeated while its accepted comment is invisible after restart (${outcome})`, async (t) => {
    const directory = mkdtempSync(join(process.cwd(), ".cp6-test-"));
    const dbFile = join(directory, "state.db");
    t.after(() => {
      rmSync(dbFile, { force: true });
      rmdirSync(directory);
    });
    const source = measurementFixture();
    let posts = 0;
    let hide = true;
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/comment") && init?.method !== "POST" && hide)
        return Response.json({ comments: [], total: 0 });
      const response = await source.fetchImpl(input, init);
      if (path.endsWith("/comment") && init?.method === "POST") {
        posts++;
        if (posts === 1) {
          if (outcome === "lost") throw new Error("accepted response lost");
          return new Response(null, { status: Number(outcome) });
        }
      }
      return response;
    };
    const first = await assigned({ ...source, fetchImpl }, dbFile);
    assert.equal(first.response.result?.task.status.state, "TASK_STATE_FAILED");
    assert.equal(source.fixture.comments.length, 1);
    const second = await assigned({ ...source, fetchImpl }, dbFile);
    assert.equal(
      second.response.result?.task.status.state,
      "TASK_STATE_FAILED",
    );
    assert.match(taskText(second.response), /pending.*recovery/i);
    assert.equal(posts, 1);
    assert.equal(source.fixture.comments.length, 1);
    const foreign = {
      ...(source.fixture.comments[0] as object),
      author: { accountId: "foreign-app", accountType: "app" },
    };
    const foreignFetch: typeof fetch = async (input, init) =>
      new URL(String(input)).pathname.endsWith("/comment") &&
      init?.method !== "POST"
        ? Response.json({
            comments: [foreign, structuredClone(foreign)],
            total: 2,
          })
        : fetchImpl(input, init);
    const third = await assigned(
      { ...source, fetchImpl: foreignFetch },
      dbFile,
    );
    assert.equal(third.response.result?.task.status.state, "TASK_STATE_FAILED");
    assert.match(taskText(third.response), /pending.*recovery/i);
    assert.equal(posts, 1);
    hide = false;
    const recovered = await assigned({ ...source, fetchImpl }, dbFile);
    assert.equal(
      recovered.response.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      taskText(recovered.response),
    );
    assert.match(taskText(recovered.response), /Already posted/);
    assert.equal(posts, 1);
  });

for (const status of [400, 401, 403, 404, 429])
  test(`a definitive refusal POST rejection permits a corrected retry (${status})`, async () => {
    const source = measurementFixture();
    let posts = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      if (
        new URL(String(input)).pathname.endsWith("/comment") &&
        init?.method === "POST"
      ) {
        posts++;
        if (posts === 1) return new Response(null, { status });
      }
      return source.fetchImpl(input, init);
    };
    const harness = await startHarness({
      loadNotebook: readNotebook,
      fetchImpl,
    });
    try {
      await pinNotebook(harness, source.fixture);
      const first = await call(
        harness,
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
      );
      assert.equal(first.result?.task.status.state, "TASK_STATE_FAILED");
      const retry = await call(
        harness,
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
      );
      assert.equal(
        retry.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        taskText(retry),
      );
      assert.equal(posts, 2);
      assert.equal(source.fixture.comments.length, 1);
    } finally {
      await harness.close();
    }
  });

test("independent remote workers sharing durable state cannot both POST the same refusal", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".cp6-test-"));
  const dbFile = join(directory, "state.db");
  t.after(() => {
    rmSync(dbFile, { force: true });
    rmdirSync(directory);
  });
  const source = measurementFixture();
  let scans = 0;
  let release = () => {};
  const scanned = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetchImpl: typeof fetch = async (input, init) => {
    if (
      new URL(String(input)).pathname.endsWith("/comment") &&
      init?.method !== "POST"
    ) {
      if (++scans === 2) release();
      await scanned;
      return Response.json({ comments: [], total: 0 });
    }
    return source.fetchImpl(input, init);
  };
  const first = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl,
    dbFile,
  });
  const second = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl,
    dbFile,
  });
  try {
    await pinNotebook(first, source.fixture);
    await pinNotebook(second, source.fixture);
    const results = await Promise.all(
      [first, second].map((harness) =>
        call(
          harness,
          assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
        ),
      ),
    );
    assert.equal(source.fixture.comments.length, 1);
    assert.deepEqual(
      results.map((result) => result.result?.task.status.state).sort(),
      ["TASK_STATE_COMPLETED", "TASK_STATE_FAILED"],
    );
    assert.match(results.map(taskText).join("\n"), /pending.*recovery/i);
  } finally {
    release();
    await first.close();
    await second.close();
  }
});

test("recovering a legacy own refusal records a durable claim before its next visibility gap", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".cp6-test-"));
  const dbFile = join(directory, "state.db");
  t.after(() => {
    rmSync(dbFile, { force: true });
    rmdirSync(directory);
  });
  const source = measurementFixture();
  await assigned(source);
  const recovered = await assigned(source, dbFile);
  assert.match(taskText(recovered.response), /Already posted/);
  const fetchImpl: typeof fetch = async (input, init) =>
    new URL(String(input)).pathname.endsWith("/comment") &&
    init?.method !== "POST"
      ? Response.json({ comments: [], total: 0 })
      : source.fetchImpl(input, init);
  const invisible = await assigned({ ...source, fetchImpl }, dbFile);
  assert.equal(
    invisible.response.result?.task.status.state,
    "TASK_STATE_FAILED",
  );
  assert.match(taskText(invisible.response), /pending.*recovery/i);
  assert.equal(source.fixture.comments.length, 1);
});

test("a rejecting worker cannot erase another worker's observed own refusal claim", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".cp6-test-"));
  const dbFile = join(directory, "state.db");
  t.after(() => {
    rmSync(dbFile, { force: true });
    rmdirSync(directory);
  });
  const source = measurementFixture();
  await assigned(source);
  const original = structuredClone(source.fixture.comments);
  let posts = 0;
  let enter = () => {};
  let release = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const rejectingFetch: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname.endsWith("/comment")) {
      if (init?.method !== "POST")
        return Response.json({ comments: [], total: 0 });
      posts++;
      enter();
      await blocked;
      return new Response(null, { status: 403 });
    }
    return source.fetchImpl(input, init);
  };
  const rejecting = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: rejectingFetch,
    dbFile,
  });
  const observing = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
    dbFile,
  });
  try {
    await pinNotebook(rejecting, source.fixture);
    await pinNotebook(observing, source.fixture);
    const pending = call(
      rejecting,
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
    );
    await entered;
    const recovered = await call(
      observing,
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
    );
    release();
    const rejected = await pending;
    assert.equal(
      recovered.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      taskText(recovered),
    );
    assert.match(taskText(recovered), /Already posted/);
    assert.equal(rejected.result?.task.status.state, "TASK_STATE_FAILED");
    assert.match(taskText(rejected), /HTTP 403/);
    assert.equal(posts, 1);
    assert.deepEqual(source.fixture.comments, original);
  } finally {
    release();
    await rejecting.close();
    await observing.close();
  }
  const hiddenFetch: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname.endsWith("/comment")) {
      if (init?.method !== "POST")
        return Response.json({ comments: [], total: 0 });
      posts++;
    }
    return source.fetchImpl(input, init);
  };
  const hidden = await assigned({ ...source, fetchImpl: hiddenFetch }, dbFile);
  assert.equal(hidden.response.result?.task.status.state, "TASK_STATE_FAILED");
  assert.match(taskText(hidden.response), /pending.*recovery/i);
  assert.equal(posts, 1);
  assert.deepEqual(source.fixture.comments, original);
});

test("a measurement task cannot borrow a different space's lab", async () => {
  const source = measurementFixture();
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await source.fetchImpl(input, init);
    if (new URL(String(input)).pathname === `/rest/api/3/issue/${taskKey}`) {
      const task = (await response.json()) as {
        fields: { project: { id: string } };
      };
      task.fields.project.id = "20";
      return Response.json(task);
    }
    return response;
  };
  const harness = await startHarness({ loadNotebook: readNotebook, fetchImpl });
  try {
    await pinNotebook(harness, source.fixture);
    const result = await call(
      harness,
      assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", taskKey),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_FAILED",
      taskText(result),
    );
    assert.equal(source.fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("measurement refusal honours read-only instructions and disabled site write-back", async () => {
  for (const restriction of ["instructions", "settings"]) {
    const source = measurementFixture();
    if (restriction === "settings") {
      source.fixture.settings.writeBack = "none";
      source.fixture.publish();
    }
    const harness = await startHarness({
      loadNotebook: readNotebook,
      fetchImpl: source.fetchImpl,
    });
    try {
      await pinNotebook(harness, source.fixture);
      const request = assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        taskKey,
      );
      if (restriction === "instructions")
        request.params.message.parts[0].text =
          "## Space Instructions\nDo not post comments.";
      const result = await call(harness, request);
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        taskText(result),
      );
      assert.match(taskText(result), /Measurement declined/);
      assert.match(taskText(result), /No work item comment written/);
      assert.equal(source.fixture.comments.length, 0);
    } finally {
      await harness.close();
    }
  }
});

test("ambiguous measurement instruments complete without choosing or taking a reading", async () => {
  const source = measurementFixture("Measure with BAL-01 or BAL-02");
  const { response } = await assigned(source);
  assert.match(taskText(response), /Name exactly one known instrument/);
  assert.equal(source.fixture.comments.length, 0);
});

test("daily checks and look-back investigations are not classified as production measurement requests", async () => {
  for (const summary of [
    "Daily check BAL-01: weigh the check weight",
    "Investigate failed calibration of BAL-01",
  ]) {
    const source = measurementFixture(summary);
    instrumentIssue(source.fixture, "BAL-01").fields.status.name = "Lapsed";
    const { response } = await assigned(source);
    assert.doesNotMatch(taskText(response), /Measurement declined/);
    assert.equal(source.fixture.comments.length, 0);
  }
});

test("a failed Calibration assignment still runs its look-back despite suspect instrument status", async () => {
  const source = measurementFixture();
  instrumentIssue(source.fixture, "REF-100G").fields.status.name = "Suspect";
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
  });
  try {
    await pinNotebook(harness, source.fixture);
    const result = await call(
      harness,
      assignmentRequest(
        "SendMessage",
        "ISSUE_ASSIGNMENT",
        source.fixture.failure.issueKey,
      ),
    );
    assert.match(taskText(result), /^REF-100G look-back:/);
    assert.equal(source.fixture.comments.length, 0);
    const handoffs = [...source.fixture.properties.entries()].filter(([key]) =>
      key.startsWith("asfound-evidence-"),
    );
    assert.equal(handoffs.length, 1);
    assert.match(JSON.stringify(handoffs[0][1]), /REF-100G look-back:/);
  } finally {
    await harness.close();
  }
});

test("refusal task and log persistence retain no personal data, task text, lab data or tokens", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".cp6-test-"));
  const dbFile = join(directory, "state.db");
  t.after(() => {
    rmSync(dbFile);
    rmdirSync(directory);
  });
  const source = measurementFixture(
    "Measure with BAL-01 for private-customer-sentinel",
  );
  instrumentIssue(source.fixture, "BAL-01").fields.status.name = "Lapsed";
  const { response, logs } = await assigned(source, dbFile);
  assert.match(taskText(response), /Measurement declined/);
  const bytes = readFileSync(dbFile).toString("utf8");
  const serializedLogs = JSON.stringify(logs);
  for (const value of [
    "private-customer-sentinel",
    "private-measurement-description-sentinel",
    "22222",
    "11111",
    "asfound-app",
    "asfound-refusal",
    "refusal-post",
    "system-token",
    "user-token",
    "BAL-01",
    "Fictional Customer",
  ])
    for (const stored of [bytes, serializedLogs])
      assert.equal(stored.includes(value), false, value);
  const database = new DatabaseSync(dbFile);
  assert.equal(
    database.prepare("SELECT count(*) AS count FROM continuations").get()!
      .count,
    0,
  );
  database.close();
  const body = source.fixture.comments[0] as {
    body: Parameters<typeof adfText>[0];
  };
  assert.match(
    adfText(body.body),
    /computed evidence; disposition by a qualified person/,
  );
});
