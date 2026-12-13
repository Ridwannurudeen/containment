import assert from "node:assert/strict";
import { test } from "node:test";
import { readNotebook } from "../src/notebook.js";
import { signBenchReading, virtualReading } from "../src/bench.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assignmentRequest,
  chatReply,
  pinNotebook,
  startHarness,
  type Harness,
  type JsonRpcEnvelope,
} from "./helpers.js";
import { notebookFixture } from "./notebook-fixture.js";

const text = (response: JsonRpcEnvelope) =>
  String(response.result?.task?.status?.message?.parts?.[0]?.text ?? "");
const call = async (harness: Harness, request: object) =>
  (await (await harness.rpc(request)).json()) as JsonRpcEnvelope;

function benchFixture() {
  const fixture = notebookFixture();
  const writes: { path: string; body: unknown }[] = [];
  let writeStatus = 204;
  let labelStatus = 204;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === "/rest/api/3/issue/LAB-900")
      return Response.json({
        id: "900",
        fields: {
          summary: "As-found check BAL-01",
          project: { id: fixture.settings.projectId },
          status: { name: "To Do" },
        },
      });
    if (init?.method === "PUT") {
      writes.push({ path, body: JSON.parse(String(init.body)) as unknown });
      return new Response(null, {
        status: path.endsWith("asfound-check-proposal")
          ? writeStatus
          : labelStatus,
      });
    }
    return fixture.fetchImpl(input, init);
  };
  return {
    fixture,
    writes,
    fetchImpl,
    refuseWrites() {
      writeStatus = 403;
    },
    refuseLabel() {
      labelStatus = 403;
    },
  };
}

const testSecret = "fictional-bench-integration-test-key-only";

/** A signed recorded line, the only kind of reading that may become a proposal. */
function recorded(response: JsonRpcEnvelope) {
  const challenge = /Challenge: ([a-f0-9-]+)\./.exec(text(response))![1];
  return chatReply(
    "SendMessage",
    response.result?.task.contextId,
    signBenchReading(
      {
        ...virtualReading(challenge, new Date().toISOString()),
        protocol: "mt-sics" as const,
        line: "S S 100.0002 g",
      },
      testSecret,
    ),
  );
}
async function open(source: ReturnType<typeof benchFixture>, dbFile?: string) {
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
    benchSecret: testSecret,
    dbFile,
  });
  await pinNotebook(harness, source.fixture);
  const response = await call(
    harness,
    assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "LAB-900"),
  );
  return { harness, response };
}

test("as-found task asks for BAL-01 check before any reading or proposal write", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    assert.equal(
      response.result?.task.status.state,
      "TASK_STATE_INPUT_REQUIRED",
      text(response),
    );
    assert.match(text(response), /BAL-01.*REF-B/s);
    assert.match(text(response), /virtual.*fictional/s);
    assert.match(text(response), /U.*0\.1.*k.*2/s);
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});

test("a virtual reading is a preview only and never becomes a proposal", async () => {
  const source = benchFixture();
  const original = JSON.stringify(source.fixture.lab);
  const { harness, response } = await open(source);
  try {
    const result = await call(
      harness,
      chatReply("SendMessage", response.result?.task.contextId, "virtual"),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(result),
    );
    assert.match(text(result), /not saved/);
    assert.match(text(result), /Before.*After/s);
    assert.match(text(result), /preview only.*never be accepted as evidence/s);
    assert.deepEqual(source.writes, []);
    assert.equal(JSON.stringify(source.fixture.lab), original);
    assert.equal(source.fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("a signed recorded reading proposes a complete check on the instrument with an unsaved preview", async () => {
  const source = benchFixture();
  const original = JSON.stringify(source.fixture.lab);
  const { harness, response } = await open(source);
  try {
    const result = await call(harness, recorded(response));
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(result),
    );
    assert.match(text(result), /not saved/);
    assert.match(text(result), /Before.*After/s);
    assert.match(text(result), /qualified person/);
    const instrument = source.fixture.records.find(
      (e) => e.record.kind === "instrument" && e.record.data.id === "BAL-01",
    )!;
    assert.deepEqual(
      source.writes.map((w) => w.path),
      [
        `/rest/api/3/issue/${instrument.issueId}/properties/asfound-check-proposal`,
        `/rest/api/3/issue/${instrument.issueId}`,
      ],
    );
    const proposal = source.writes[0].body as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(proposal).sort(),
      [
        "instrumentId",
        "referenceId",
        "at",
        "value",
        "source",
        "U",
        "k",
        "lower",
        "upper",
        "point",
      ].sort(),
    );
    assert.equal(proposal.instrumentId, "BAL-01");
    assert.equal(proposal.referenceId, "REF-B");
    assert.equal(proposal.value, 0.17);
    assert.ok(Math.abs(Number(proposal.U) - Math.sqrt(0.02)) < 1e-12);
    assert.equal(proposal.k, 2);
    assert.equal(proposal.lower, -0.5);
    assert.equal(proposal.upper, 0.5);
    assert.equal(proposal.point, 100000);
    assert.match(String(proposal.source), /mt-sics stable recorded line/);
    assert.deepEqual(source.writes[1].body, {
      update: { labels: [{ add: "asfound-check-proposed" }] },
    });
    assert.equal(JSON.stringify(source.fixture.lab), original);
    assert.equal(source.fixture.comments.length, 0);
    assert.doesNotMatch(
      JSON.stringify(harness.logs),
      /100000|fictional|REF-B|virtual/,
    );
  } finally {
    await harness.close();
  }
});

test("invalid external reading stays input-required and writes nothing", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    const result = await call(
      harness,
      chatReply(
        "SendMessage",
        response.result?.task.contextId,
        "ST, 100000 mg",
      ),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_INPUT_REQUIRED",
      text(result),
    );
    assert.equal(source.writes.length, 0);
    const cancel = await call(
      harness,
      chatReply("SendMessage", response.result?.task.contextId, "no"),
    );
    assert.equal(cancel.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});

test("site write-back none returns preview without a proposal property", async () => {
  const source = benchFixture();
  source.fixture.settings.writeBack = "none";
  source.fixture.publish();
  const { harness, response } = await open(source);
  try {
    const result = await call(
      harness,
      chatReply("SendMessage", response.result?.task.contextId, "virtual"),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(result),
    );
    assert.match(text(result), /not saved/);
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});

test("notebook drift invalidates a waiting reading before any proposal write", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    source.fixture.lab.measurements[0].value += 0.1;
    source.fixture.publish();
    await pinNotebook(harness, source.fixture);
    const result = await call(
      harness,
      chatReply("SendMessage", response.result?.task.contextId, "virtual"),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_INPUT_REQUIRED",
      text(result),
    );
    assert.match(text(result), /changed/);
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});

test("a person without EDIT_ISSUES on the instrument gets no proposal write", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    source.fixture.lacking.add("22222:EDIT_ISSUES");
    const result = await call(harness, recorded(response));
    assert.notEqual(result.result?.task.status.state, "TASK_STATE_COMPLETED", text(result));
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});

test("proposal write denial is reported without completing or accepting the check", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    source.refuseWrites();
    const result = await call(harness, recorded(response));
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_FAILED",
      text(result),
    );
    assert.match(text(result), /403/);
    assert.equal(source.writes.length, 1);
  } finally {
    await harness.close();
  }
});

test("signed stable reading converts grams to observed error in mg", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    const challenge = /Challenge: ([a-f0-9-]+)\./.exec(text(response))![1];
    const reading = {
      ...virtualReading(challenge, new Date().toISOString()),
      protocol: "mt-sics" as const,
      line: "S S 100.0002 g",
    };
    const result = await call(
      harness,
      chatReply(
        "SendMessage",
        response.result?.task.contextId,
        signBenchReading(reading, testSecret),
      ),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(result),
    );
    assert.equal((source.writes[0].body as { value: number }).value, 0.17);
    assert.match(text(result), /mt-sics stable recorded line/);
  } finally {
    await harness.close();
  }
});

for (const scenario of [
  {
    name: "positive unadjusted deviation",
    deviation: 0.4,
    U: 0.2,
    k: 4,
    line: "100.0004",
    value: 0,
  },
  {
    name: "negative unadjusted deviation",
    deviation: -0.4,
    U: 0.2,
    k: 1,
    line: "99.9996",
    value: 0,
  },
  {
    name: "capable non-default uncertainty",
    deviation: 0.4,
    U: 0.2,
    k: 2,
    line: "100.0004",
    value: 0,
  },
  {
    name: "zero reference uncertainty",
    deviation: 0.4,
    U: 0,
    k: 2,
    line: "100.0004",
    value: 0,
  },
]) {
  test(`recorded check uses REF-B ${scenario.name} and propagates reference U/k`, async () => {
    const source = benchFixture();
    const entry = source.fixture.records.find(
      (row) =>
        row.record.kind === "calibration" &&
        row.record.data.instrumentId === "REF-B",
    )!;
    assert.ok(entry.record.kind === "calibration");
    Object.assign(entry.record.data, {
      asFound: scenario.deviation,
      asFoundU: scenario.U,
      k: scenario.k,
      adjusted: false,
    });
    source.fixture.publish();
    const original = JSON.stringify(source.fixture.records);
    const { harness, response } = await open(source);
    try {
      const challenge = /Challenge: ([a-f0-9-]+)\./.exec(text(response))![1];
      const reading = {
        ...virtualReading(challenge, new Date().toISOString()),
        protocol: "mt-sics" as const,
        line: `S S ${scenario.line} g`,
      };
      const result = await call(
        harness,
        chatReply(
          "SendMessage",
          response.result?.task.contextId,
          signBenchReading(reading, testSecret),
        ),
      );
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        text(result),
      );
      const proposal = source.writes[0].body as {
        value: number;
        U: number;
        k: number;
        source: string;
      };
      assert.equal(proposal.value, scenario.value);
      assert.ok(
        Math.abs(
          proposal.U - 2 * Math.hypot(0.1 / 2, scenario.U / (scenario.k ?? 2)),
        ) < 1e-12,
      );
      assert.equal(proposal.k, 2);
      assert.match(proposal.source, /CAL-REFB-2026/);
      assert.match(proposal.source, /independent|independence/);
      assert.match(proposal.source, /stability|stable/);
      assert.equal(JSON.stringify(source.fixture.records), original);
      assert.equal(source.fixture.comments.length, 0);
    } finally {
      await harness.close();
    }
  });
}

test("REF-B U=2 mg refuses the reported +0.4 mg reading before preview or proposal", async () => {
  const source = benchFixture();
  const entry = source.fixture.records.find(
    (row) =>
      row.record.kind === "calibration" &&
      row.record.data.instrumentId === "REF-B",
  )!;
  assert.ok(entry.record.kind === "calibration");
  Object.assign(entry.record.data, {
    asFound: 0.4,
    asFoundU: 2,
    k: 2,
    adjusted: false,
  });
  source.fixture.publish();
  const { harness, response } = await open(source);
  try {
    const challenge = /Challenge: ([a-f0-9-]+)\./.exec(text(response))![1];
    const result = await call(
      harness,
      chatReply(
        "SendMessage",
        response.result?.task.contextId,
        signBenchReading(
          {
            ...virtualReading(challenge, new Date().toISOString()),
            protocol: "mt-sics",
            line: "S S 100.0004 g",
          },
          testSecret,
        ),
      ),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_FAILED",
      text(result),
    );
    assert.match(text(result), /uncertainty.*0\.5 mg/i);
    assert.doesNotMatch(text(result), /Before:|After:|Intervals narrowed/);
    assert.equal(source.writes.length, 0);
    assert.equal(source.fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

for (const scenario of [
  "simultaneous calibrations",
  "future calibration",
  "later reference check",
  "future reference check",
] as const) {
  test(`unresolved REF-B ${scenario} cannot support a narrowed preview`, async () => {
    const source = benchFixture();
    const entry = source.fixture.records.find(
      (row) =>
        row.record.kind === "calibration" &&
        row.record.data.instrumentId === "REF-B",
    )!;
    assert.ok(entry.record.kind === "calibration");
    if (
      scenario === "simultaneous calibrations" ||
      scenario === "future calibration"
    ) {
      const duplicate = {
        ...entry,
        issueId: "999",
        issueKey: "LAB-999",
        record: {
          ...entry.record,
          data: {
            ...entry.record.data,
            id: "CAL-REFB-OTHER",
            asFound: 0.4,
            at:
              scenario === "future calibration"
                ? new Date(Date.now() + 86400000).toISOString()
                : entry.record.data.at,
          },
        },
      };
      source.fixture.records.push(duplicate);
      const issue = structuredClone(source.fixture.issues.get(entry.issueId)!);
      source.fixture.issues.set(duplicate.issueId, {
        ...issue,
        id: duplicate.issueId,
        key: duplicate.issueKey,
        properties: { asfound: duplicate.record },
      });
    } else {
      source.fixture.lab.checks!.push({
        id: "CHECK-REFB-LATER",
        instrumentId: "REF-B",
        at:
          scenario === "future reference check"
            ? new Date(Date.now() + 86400000).toISOString()
            : "2026-02-01T00:00:00.000Z",
        value: 0.4,
        U: 2,
        k: 2,
        lower: -0.5,
        upper: 0.5,
        point: 100000,
      });
    }
    source.fixture.publish();
    const { harness, response } = await open(source);
    try {
      const result = await call(
        harness,
        chatReply("SendMessage", response.result?.task.contextId, "virtual"),
      );
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_FAILED",
        text(result),
      );
      assert.match(text(result), /reference.*(?:calibration|check)/i);
      assert.doesNotMatch(text(result), /Before:|Intervals narrowed/);
      assert.equal(source.writes.length, 0);
    } finally {
      await harness.close();
    }
  });
}

test("the latest direct REF-B certificate replaces older error and uncertainty", async () => {
  const source = benchFixture();
  const entry = source.fixture.records.find(
    (row) =>
      row.record.kind === "calibration" &&
      row.record.data.instrumentId === "REF-B",
  )!;
  assert.ok(entry.record.kind === "calibration");
  Object.assign(entry.record.data, { asFound: 0.9, asFoundU: 2 });
  const latest = {
    ...entry,
    issueId: "999",
    issueKey: "LAB-999",
    record: {
      ...entry.record,
      data: {
        ...entry.record.data,
        id: "CAL-REFB-LATEST",
        at: "2026-02-01T00:00:00.000Z",
        asFound: 0.4,
        asFoundU: 0.1,
      },
    },
  };
  source.fixture.records.push(latest);
  const issue = structuredClone(source.fixture.issues.get(entry.issueId)!);
  source.fixture.issues.set(latest.issueId, {
    ...issue,
    id: latest.issueId,
    key: latest.issueKey,
    properties: { asfound: latest.record },
  });
  source.fixture.publish();
  const { harness, response } = await open(source);
  try {
    const challenge = /Challenge: ([a-f0-9-]+)\./.exec(text(response))![1];
    const result = await call(
      harness,
      chatReply(
        "SendMessage",
        response.result?.task.contextId,
        signBenchReading(
          {
            ...virtualReading(challenge, new Date().toISOString()),
            protocol: "generic",
            line: "ST, 100000.4 mg",
          },
          testSecret,
        ),
      ),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(result),
    );
    const proposal = source.writes[0].body as {
      value: number;
      U: number;
      source: string;
    };
    assert.equal(proposal.value, 0);
    assert.ok(Math.abs(proposal.U - Math.sqrt(0.02)) < 1e-12);
    assert.match(proposal.source, /CAL-REFB-LATEST/);
  } finally {
    await harness.close();
  }
});

test("fresh signature cannot backdate the check or cross a task challenge", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    const challenge = /Challenge: ([a-f0-9-]+)\./.exec(text(response))![1];
    for (const reading of [
      virtualReading(challenge, "2026-07-14T09:00:00.000Z"),
      virtualReading(crypto.randomUUID(), new Date().toISOString()),
    ]) {
      const result = await call(
        harness,
        chatReply(
          "SendMessage",
          response.result?.task.contextId,
          signBenchReading(reading, testSecret),
        ),
      );
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_INPUT_REQUIRED",
        text(result),
      );
      assert.equal(source.writes.length, 0);
    }
  } finally {
    await harness.close();
  }
});

test("label failure reports the unaccepted partial proposal, without claiming success", async () => {
  const source = benchFixture();
  source.refuseLabel();
  const { harness, response } = await open(source);
  try {
    const result = await call(harness, recorded(response));
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_FAILED",
      text(result),
    );
    assert.match(text(result), /403.*unaccepted/s);
    assert.equal(source.writes.length, 2);
  } finally {
    await harness.close();
  }
});

test("Space Instructions read-only prevents proposal writes", async () => {
  const source = benchFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
  });
  try {
    await pinNotebook(harness, source.fixture);
    const response = await call(
      harness,
      chatReply(
        "SendMessage",
        undefined,
        "As-found check BAL-01\n# Space Instructions\nread-only",
      ),
    );
    const result = await call(
      harness,
      chatReply("SendMessage", response.result?.task.contextId, "virtual"),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      text(result),
    );
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});

test("canceled waiting task never writes a proposal", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    await call(harness, {
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "CancelTask",
      params: { id: response.result?.task.id },
    });
    const request = chatReply(
      "SendMessage",
      response.result?.task.contextId,
      "virtual",
    );
    Object.assign(request.params.message, { taskId: response.result?.task.id });
    await call(harness, request);
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});

test("restart replaces the challenge and SQLite contains no check data", async () => {
  const directory = mkdtempSync(
    fileURLToPath(new URL("./bench-privacy-", import.meta.url)),
  );
  const dbFile = join(directory, "state.db");
  const source = benchFixture();
  const first = await open(source, dbFile);
  const challenge = /Challenge: ([a-f0-9-]+)\./.exec(text(first.response))![1];
  await first.harness.close();
  const harness = await startHarness({
    dbFile,
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
    benchSecret: testSecret,
    keys: first.harness.keys,
  });
  try {
    const old = signBenchReading(
      virtualReading(challenge, new Date().toISOString()),
      testSecret,
    );
    const request = chatReply(
      "SendMessage",
      first.response.result?.task.contextId,
      old,
    );
    Object.assign(request.params.message, {
      taskId: first.response.result?.task.id,
    });
    const result = await call(harness, request);
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_INPUT_REQUIRED",
      text(result),
    );
    assert.doesNotMatch(text(result), new RegExp(challenge));
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
    try {
      assert.doesNotMatch(
        readFileSync(dbFile).toString("utf8"),
        /BAL-01|REF-B|100000|fictional simulation|asfound-check-proposal/,
      );
    } finally {
      rmSync(directory, { recursive: true });
    }
  }
});

test("a restarted bench chat accepts the re-entered check request", async () => {
  const directory = mkdtempSync(
    fileURLToPath(new URL("./bench-chat-", import.meta.url)),
  );
  const dbFile = join(directory, "state.db");
  const source = benchFixture();
  const first = await startHarness({
    dbFile,
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
  });
  await pinNotebook(first, source.fixture);
  const initial = await call(
    first,
    chatReply("SendMessage", undefined, "As-found check BAL-01"),
  );
  await first.close();
  const harness = await startHarness({
    dbFile,
    loadNotebook: readNotebook,
    fetchImpl: source.fetchImpl,
    keys: first.keys,
  });
  try {
    const request = chatReply(
      "SendMessage",
      initial.result?.task.contextId,
      "yes",
    );
    Object.assign(request.params.message, { taskId: initial.result?.task.id });
    const restored = await call(harness, request);
    assert.match(text(restored), /Re-enter/);
    const result = await call(
      harness,
      chatReply(
        "SendMessage",
        initial.result?.task.contextId,
        "As-found check BAL-01",
      ),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_INPUT_REQUIRED",
      text(result),
    );
    assert.match(text(result), /Challenge:/);
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
    rmSync(directory, { recursive: true });
  }
});

for (const state of ["Failed", "Suspect", "Lapsed", "Expired"]) {
  test(`a known ${state} reference cannot support a check proposal`, async () => {
    const source = benchFixture();
    const entry = source.fixture.records.find(
      (e) => e.record.kind === "instrument" && e.record.data.id === "REF-B",
    )!;
    source.fixture.issues.get(entry.issueId)!.fields.status.name = state;
    const { harness, response } = await open(source);
    try {
      const result = await call(
        harness,
        chatReply("SendMessage", response.result?.task.contextId, "virtual"),
      );
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_FAILED",
        text(result),
      );
      assert.match(text(result), /reference.*REF-B/i);
      assert.equal(source.writes.length, 0);
    } finally {
      await harness.close();
    }
  });
}

test("a REF-B adjustment against BAL-01 cannot supply an independent check", async () => {
  const source = benchFixture();
  const calibration = source.fixture.records.find(
    (e) =>
      e.record.kind === "calibration" && e.record.data.instrumentId === "REF-B",
  )!;
  assert.ok(calibration.record.kind === "calibration");
  calibration.record.data.standardId = "BAL-01";
  const instrument = source.fixture.records.find(
    (e) => e.record.kind === "instrument" && e.record.data.id === "BAL-01",
  )!;
  const calibrationIssue = source.fixture.issues.get(calibration.issueId)!;
  calibrationIssue.fields.issuelinks.push({
    type: { id: "12" },
    outwardIssue: { id: instrument.issueId },
  });
  source.fixture.publish();
  const { harness, response } = await open(source);
  try {
    const result = await call(
      harness,
      chatReply("SendMessage", response.result?.task.contextId, "virtual"),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_FAILED",
      text(result),
    );
    assert.match(text(result), /independent|circular traceability/i);
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});

test("a recorded indication cannot exceed BAL-01 display precision", async () => {
  const source = benchFixture();
  const { harness, response } = await open(source);
  try {
    const challenge = /Challenge: ([a-f0-9-]+)\./.exec(text(response))![1];
    const reading = {
      ...virtualReading(challenge, new Date().toISOString()),
      protocol: "mt-sics" as const,
      line: "S S 100.00001 g",
    };
    const result = await call(
      harness,
      chatReply(
        "SendMessage",
        response.result?.task.contextId,
        signBenchReading(reading, testSecret),
      ),
    );
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_FAILED",
      text(result),
    );
    assert.match(text(result), /resolution/);
    assert.equal(source.writes.length, 0);
  } finally {
    await harness.close();
  }
});
