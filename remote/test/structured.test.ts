import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLE_FAILURE } from "../../shared/sample-lab.ts";
import { LabStore } from "../src/store.js";
import { readNotebook } from "../src/notebook.js";
import { notebookFixture, readsOnlyAsPerson } from "./notebook-fixture.js";
import {
  assignmentRequest,
  eventState,
  eventText,
  type JsonRpcEnvelope,
  parseSse,
  pinNotebook,
  startHarness,
} from "./helpers.js";

const calibration = {
  version: 1,
  kind: "calibration",
  sample: true,
  data: {
    id: "CAL-REF100G-FAILED",
    instrumentId: SAMPLE_FAILURE.instrumentId,
    at: SAMPLE_FAILURE.at,
    asFound: SAMPLE_FAILURE.asFound,
    asFoundU: SAMPLE_FAILURE.asFoundU,
    k: 2,
    link: "relative",
    result: "fail",
    adjusted: false,
  },
};

for (const [method, result, statusName] of [
  ["SendMessage", "fail", "To Do"],
  ["SendStreamingMessage", "pass", "Failed"],
] as const) {
  test(`structured calibration ${result}/${statusName} computes Jira evidence without touching legacy lab queries (${method})`, async (t) => {
    for (const method of [
      "labFor",
      "labWithout",
      "recordFailure",
      "openFailures",
      "knownStates",
      "recorded",
      "lookBackCount",
      "resetLab",
    ] as const) {
      t.mock.method(LabStore.prototype, method, () => {
        throw new Error("Structured assignment accessed the legacy lab");
      });
    }
    const fixture = notebookFixture();
    const issue = fixture.issues.get(fixture.failure.issueId)!;
    if (issue.properties.asfound.kind === "calibration")
      issue.properties.asfound.data.result = result;
    issue.fields.status.name = statusName;
    fixture.publish();
    const harness = await startHarness({
      loadNotebook: readNotebook,
      fetchImpl: fixture.fetchImpl,
    });
    try {
      assert.equal((await pinNotebook(harness, fixture)).status, 204);
      const response = await harness.rpc(
        assignmentRequest(method, "ISSUE_ASSIGNMENT", fixture.failure.issueKey),
      );
      const envelope =
        method === "SendMessage"
          ? ((await response.json()) as JsonRpcEnvelope)
          : undefined;
      const events = envelope ? [] : parseSse(await response.text());
      const state =
        envelope?.result?.task.status.state ?? eventState(events.at(-1)!);
      const text: string =
        envelope?.result?.task.status.message.parts[0].text ??
        eventText(events.at(-1)!) ??
        "";
      assert.equal(state, "TASK_STATE_COMPLETED", text);
      assert.match(text, /REF-100G look-back:/);
      assert.match(
        text,
        /computed evidence; disposition by a qualified person/,
      );
      // Evidence is read as the person; the app token only writes the handoff.
      assert.ok(readsOnlyAsPerson(fixture.requests));
      assert.equal(fixture.comments.length, 0);
      const handoffs = [...fixture.properties.entries()].filter(([key]) =>
        key.startsWith("asfound-evidence-"),
      );
      assert.equal(handoffs.length, 1);
      assert.match(
        JSON.stringify(handoffs[0][1]),
        /computed evidence; disposition by a qualified person/,
      );
    } finally {
      await harness.close();
    }
  });
}

test("malformed or non-failed structured records never fall back to the title parser or legacy lab", async (t) => {
  for (const method of [
    "labFor",
    "labWithout",
    "recordFailure",
    "openFailures",
    "knownStates",
    "recorded",
    "lookBackCount",
    "resetLab",
  ] as const) {
    t.mock.method(LabStore.prototype, method, () => {
      throw new Error("Structured assignment accessed the legacy lab");
    });
  }
  let jiraBaseUrl: string | undefined;
  let property: unknown;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (async (input, init) => {
    if (
      jiraBaseUrl &&
      typeof input === "string" &&
      input.startsWith(`${jiraBaseUrl}/rest/api/3/issue/`)
    ) {
      return Response.json({
        fields: {
          summary: "REF-100G failed calibration, as-found +80 mg ± 0.1 mg",
          description: null,
          status: { name: "To Do" },
        },
        properties: { asfound: property },
      });
    }
    return realFetch(input, init);
  }) satisfies typeof fetch);
  const harness = await startHarness();
  jiraBaseUrl = harness.jira.baseUrl;
  try {
    for (const [value, state, pattern] of [
      [{ ...calibration, version: 2 }, "TASK_STATE_FAILED", /property version/],
      [{ ...calibration, sample: false }, "TASK_STATE_FAILED", /sample lab/],
      [
        { ...calibration, data: { ...calibration.data, k: 0 } },
        "TASK_STATE_FAILED",
        /Invalid k/,
      ],
      [
        { ...calibration, data: { ...calibration.data, asFoundU: -1 } },
        "TASK_STATE_FAILED",
        /Invalid asFoundU/,
      ],
      [
        { ...calibration, data: { ...calibration.data, at: "2026-11-18" } },
        "TASK_STATE_FAILED",
        /Invalid at/,
      ],
      [null, "TASK_STATE_FAILED", /record object/],
      [
        { ...calibration, data: { ...calibration.data, result: "pass" } },
        "TASK_STATE_COMPLETED",
        /not a failed calibration/,
      ],
      [
        {
          version: 1,
          kind: "instrument",
          sample: true,
          data: { id: "BAL-01", kind: "instrument", unit: "mg" },
        },
        "TASK_STATE_COMPLETED",
        /not a failed calibration/,
      ],
    ] as const) {
      property = value;
      const response = await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "LAB-12"),
      );
      const envelope = (await response.json()) as JsonRpcEnvelope;
      assert.equal(envelope.result?.task.status.state, state);
      assert.match(envelope.result?.task.status.message.parts[0].text, pattern);
    }
    assert.equal(harness.jira.comments.length, 0);
  } finally {
    await harness.close();
  }
});
