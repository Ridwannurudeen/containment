import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CalibrationError,
  type Lab,
  lookBack,
  validateCalibrations,
} from "../../shared/engine.ts";
import { evidence } from "../src/report.js";
import { sampleLab } from "../../shared/sample-lab.ts";
import { LabStore } from "../src/store.js";
import { parseFailure } from "../src/request.js";
import {
  assignmentRequest,
  chatReply,
  FAILED_REF,
  type JsonRpcEnvelope,
  startHarness,
} from "./helpers.js";

const failure = {
  instrumentId: "REF-100G",
  at: "2026-11-02T00:00:00.000Z",
  dateSource: "as written",
  asFound: 0.8,
  asFoundU: 0.1,
  point: 100_000,
};

for (const wording of [
  "BAL-01 failed calibration on 2026-10-05, as-found +0.20 mg ± 0.10 mg\nREF-100G failed calibration on 2026-10-07, as-found +0.80 mg ± 0.10 mg",
  "BAL-01 failed calibration on 2026-10-05, as-found +0.20 mg ± 0.10 mg; REF-100G failed calibration on 2026-10-07, as-found +0.80 mg ± 0.10 mg",
  "BAL-01 failed calibration on 2026-10-05, as-found +0.20 mg ± 0.10 mg. REF-100G failed calibration on 2026-10-07, as-found +0.80 mg ± 0.10 mg",
  "BAL-01 failed calibration on 2026-10-05, as-found +0.20 mg ± 0.10 mg and REF-100G failed calibration on 2026-10-07, as-found +0.80 mg ± 0.10 mg",
  "BAL-01 failed calibration on 2026-10-05, as-found +0.20 mg ± 0.10 mg — failed calibration: REF-100G, as-found +0.80 mg ± 0.10 mg on 2026-10-07",
  "BAL-01 failed calibration on 2026-10-05\nas-found +0.20 mg ± 0.10 mg\nREF-100G failed calibration on 2026-10-07, as-found +0.80 mg ± 0.10 mg",
  "BAL-01 failed calibration, as-found +0.20 mg ± 0.10 mg; on 2026-10-07 REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg",
  "BAL-01 failed calibration, as-found +0.20 mg ± 0.10 mg\nOn 2026-10-07 REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg",
  "BAL-01 failed calibration, as-found +0.20 mg ± 0.10 mg and on 2026-10-07 REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg",
]) {
  test(`two failure clauses need a selection: ${wording.replaceAll("\n", " / ")}`, async () => {
    const harness = await startHarness();
    try {
      assert.deepEqual(parseFailure(wording, sampleLab().instruments), {
        kind: "ambiguous-instrument",
        ids: ["BAL-01", "REF-100G"],
      });
      const other = parseFailure(wording, sampleLab().instruments, "BAL-01");
      assert.equal(other.kind, "failure");
      assert.notEqual(other.request.date, "2026-10-07T00:00:00.000Z");
      const first = (await (
        await harness.rpc(chatReply("SendMessage", undefined, wording))
      ).json()) as JsonRpcEnvelope;
      assert.equal(
        first.result?.task.status.state,
        "TASK_STATE_INPUT_REQUIRED",
      );
      assert.match(
        first.result?.task.status.message.parts[0].text,
        /Which instrument failed\?/,
      );
      const choice = (await (
        await harness.rpc(
          chatReply("SendMessage", first.result?.task.contextId, "REF-100G"),
        )
      ).json()) as JsonRpcEnvelope;
      assert.match(
        choice.result?.task.status.message.parts[0].text,
        /^REF-100G failed calibration on 2026-10-07.*as-found \+0\.8 mg/,
      );
      assert.equal(harness.jira.comments.length, 0);
    } finally {
      await harness.close();
    }
  });
}

for (const [trailing, date] of [
  ["at 100 g", undefined],
  ["(k=2) at 100 g", undefined],
  ["on 2026-10-05 at 100 g", "2026-10-05T00:00:00.000Z"],
] as const) {
  test(`a qualifier written straight after a clause's numbers stays with that clause: ${trailing}`, () => {
    const wording = `BAL-01 failed calibration, as-found +0.20 mg ± 0.10 mg ${trailing} and REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg`;
    const instruments = sampleLab().instruments;
    const bal = parseFailure(wording, instruments, "BAL-01");
    assert.equal(bal.kind, "failure");
    assert.equal(bal.request.point, 100_000);
    assert.equal(bal.request.date, date);
    const ref = parseFailure(wording, instruments, "REF-100G");
    assert.equal(ref.kind, "failure");
    assert.equal(ref.request.point, undefined);
    assert.equal(ref.request.date, undefined);
  });
}

const TWO_VALUES =
  "REF-100G and BAL-01 failed calibration, as-found +0.8 mg ± 0.1 mg. BAL-01 failed calibration, as-found +0.3 mg ± 0.05 mg";

test("a chosen id in several clauses with different values is asked again, never guessed", () => {
  const instruments = sampleLab().instruments;
  assert.deepEqual(parseFailure(TWO_VALUES, instruments, "BAL-01"), {
    kind: "ambiguous-values",
    instrumentId: "BAL-01",
    clauses: [
      "REF-100G and BAL-01 failed calibration, as-found +0.8 mg ± 0.1 mg.",
      "BAL-01 failed calibration, as-found +0.3 mg ± 0.05 mg",
    ],
  });
  const same = parseFailure(
    "REF-100G and BAL-01 failed calibration, as-found +0.8 mg ± 0.1 mg. BAL-01 failed calibration, as-found +0.80 mg ± 0.10 mg",
    instruments,
    "BAL-01",
  );
  assert.equal(same.kind, "failure");
  assert.equal(same.request.asFound, 0.8);
});

test("the clause question lists the clauses verbatim and takes a number or no", async () => {
  const harness = await startHarness();
  try {
    const ask = async () => {
      const first = (await (
        await harness.rpc(chatReply("SendMessage", undefined, TWO_VALUES))
      ).json()) as JsonRpcEnvelope;
      const contextId = first.result?.task.contextId;
      const picked = (await (
        await harness.rpc(chatReply("SendMessage", contextId, "BAL-01"))
      ).json()) as JsonRpcEnvelope;
      assert.equal(
        picked.result?.task.status.state,
        "TASK_STATE_INPUT_REQUIRED",
      );
      const text = picked.result?.task.status.message.parts[0].text;
      assert.ok(
        text.includes(
          '1. "REF-100G and BAL-01 failed calibration, as-found +0.8 mg ± 0.1 mg."',
        ),
        text,
      );
      assert.ok(
        text.includes(
          '2. "BAL-01 failed calibration, as-found +0.3 mg ± 0.05 mg"',
        ),
        text,
      );
      return contextId as string;
    };
    const contextId = await ask();
    const unclear = (await (
      await harness.rpc(chatReply("SendMessage", contextId, "yes"))
    ).json()) as JsonRpcEnvelope;
    assert.equal(
      unclear.result?.task.status.state,
      "TASK_STATE_INPUT_REQUIRED",
    );
    const chosen = (await (
      await harness.rpc(chatReply("SendMessage", contextId, "2"))
    ).json()) as JsonRpcEnvelope;
    assert.equal(chosen.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.match(
      chosen.result?.task.status.message.parts[0].text,
      /^BAL-01 failed calibration .*as-found \+0\.3 mg ± 0\.05 mg/,
    );
    const stopped = (await (
      await harness.rpc(chatReply("SendMessage", await ask(), "no"))
    ).json()) as JsonRpcEnvelope;
    assert.equal(stopped.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(
      stopped.result?.task.status.message.parts[0].text,
      /Look-back not run/,
    );
    assert.equal(harness.jira.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("no at the instrument question ends the task like no at the confirmation", async () => {
  const harness = await startHarness();
  try {
    const first = (await (
      await harness.rpc(
        chatReply(
          "SendMessage",
          undefined,
          "BAL-01 and REF-100G failed calibration, as-found +0.8 mg ± 0.1 mg",
        ),
      )
    ).json()) as JsonRpcEnvelope;
    assert.match(
      first.result?.task.status.message.parts[0].text,
      /Which instrument failed\?/,
    );
    const stopped = (await (
      await harness.rpc(
        chatReply("SendMessage", first.result?.task.contextId, "no"),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(stopped.result?.task.id, first.result?.task.id);
    assert.equal(stopped.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.equal(
      stopped.result?.task.status.message.parts[0].text,
      "Look-back not run. Correct the work item and move it again to retry.",
    );
    assert.equal(harness.jira.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("an undated ambiguous request keeps its original time across a midnight selection", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.UTC(2026, 10, 30, 23, 59, 50),
  });
  const harness = await startHarness();
  try {
    const first = (await (
      await harness.rpc(
        chatReply(
          "SendMessage",
          undefined,
          "BAL-01 and REF-100G failed calibration, as-found +0.8 mg ± 0.1 mg",
        ),
      )
    ).json()) as JsonRpcEnvelope;
    assert.match(
      first.result?.task.status.message.parts[0].text,
      /Which instrument failed\?/,
    );
    t.mock.timers.tick(20_000);
    const choice = (await (
      await harness.rpc(
        chatReply("SendMessage", first.result?.task.contextId, "REF-100G"),
      )
    ).json()) as JsonRpcEnvelope;
    assert.match(
      choice.result?.task.status.message.parts[0].text,
      /^REF-100G failed calibration on 2026-11-30 \(time of the request\)/,
    );
  } finally {
    await harness.close();
  }
});

test("the written test load is carried into both the question and posted evidence", async () => {
  const harness = await startHarness();
  try {
    harness.jira.issues["CAL-LOAD"] = {
      summary:
        "REF-100G failed calibration on 2026-11-02, as-found +0.80 mg ± 0.10 mg at 100 g",
    };
    const first = (await (
      await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-LOAD"),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(first.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.match(
      first.result?.task.status.message.parts[0].text,
      /at load 100000 mg/,
    );
    const done = (await (
      await harness.rpc(
        chatReply("SendMessage", first.result?.task.contextId, "yes"),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(done.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(
      JSON.stringify(harness.jira.comments[0].body),
      /at load 100000\.0000 mg/,
    );
    assert.match(
      JSON.stringify(harness.jira.comments[0].body),
      /computed evidence; disposition by a qualified person/,
    );
    assert.match(
      evidence(lookBack(sampleLab(), failure), "mg"),
      /at load 100000\.0000 mg/,
    );
  } finally {
    await harness.close();
  }
});

for (const [field, expected] of [
  ["instrumentId", /unknown instrument MISSING/],
  ["standardId", /unknown standard MISSING/],
] as const) {
  test(`rejects a calibration with an unknown ${field} even when that link is outside the look-back`, () => {
    const lab = sampleLab();
    lab.calibrations[0][field] = "MISSING";
    assert.throws(() => lookBack(lab, failure), expected);
  });
}

test("accepts a link made before the standard's first recorded calibration: that is only missing paperwork", () => {
  const lab = sampleLab();
  const child = lab.calibrations.find((c) => c.id === "CAL-BAL01-JUN");
  assert.ok(child);
  child.at = "2026-01-01T00:00:00.000Z";
  assert.doesNotThrow(() => validateCalibrations(lab));
  const report = lookBack(lab, {
    ...failure,
    at: "2026-02-01T00:00:00.000Z",
  });
  assert.match(
    report.exposures[0].note,
    /no earlier calibration on record, so every earlier use is suspect/,
  );
  assert.deepEqual(
    report.exposures.map((e) => e.path.join(" -> ")),
    ["REF-100G", "REF-100G -> BAL-01"],
  );
});

test("a standard's earlier failed calibration remains a dated calibration for chronology", () => {
  const lab = sampleLab();
  lab.calibrations[0].result = "fail";
  lab.calibrations.push({
    ...lab.calibrations[0],
    id: "REFB-LATER-PASS",
    at: "2026-12-01T00:00:00.000Z",
    result: "pass",
  });
  assert.doesNotThrow(() => lookBack(lab, failure));
});

test("rejects invalid calibration timestamps with the record id", () => {
  const lab = sampleLab();
  lab.calibrations[0].at = "invalid";
  assert.throws(() => lookBack(lab, failure), /CAL-REFB-2026.*invalid.*time/);
});

test("rejects a calendar date which Date.parse silently normalizes", () => {
  const lab = sampleLab();
  lab.calibrations[0].at = "2026-02-30T00:00:00.000Z";
  assert.throws(() => lookBack(lab, failure), /CAL-REFB-2026.*invalid.*time/);
});

test("rejects a self-calibration outside the affected chain", () => {
  const lab = sampleLab();
  lab.calibrations[0].standardId = "REF-B";
  assert.throws(() => lookBack(lab, failure), /circular.*CAL-REFB-2026/);
});

test("rejects instruments calibrated from each other at the same instant", () => {
  const lab = sampleLab();
  const a = lab.calibrations.find((c) => c.id === "CAL-BAL01-JUN");
  const b = lab.calibrations.find((c) => c.id === "CAL-BAL02-JUL");
  assert.ok(a && b);
  a.standardId = "BAL-02";
  b.standardId = "BAL-01";
  b.at = a.at;
  assert.throws(() => lookBack(lab, failure), /circular.*calibration/);
});

/**
 * BAL-01 against REF-100G on 1 Jun, BAL-02 against BAL-01 on 15 Jul, then
 * BAL-01 against BAL-02 on 1 Aug: the as-found taken on 1 Aug depends on
 * BAL-02's state, which depends on the BAL-01 interval that 1 Aug closes.
 */
function cyclicLab(result: "pass" | "fail"): Lab {
  const lab = sampleLab();
  const bal02 = lab.calibrations.find((c) => c.id === "CAL-BAL02-JUL");
  assert.ok(bal02);
  bal02.standardId = "BAL-01";
  lab.calibrations.push({
    id: "CAL-BAL01-AUG",
    instrumentId: "BAL-01",
    at: "2026-08-01T09:00:00.000Z",
    standardId: "BAL-02",
    link: "relative",
    result,
    asFound: result === "fail" ? 0.4 : 0,
    asFoundU: 0.1,
  });
  return lab;
}

test("the validator rejects a chronological cycle through a failed recalibration exactly when the engine would loop", () => {
  assert.throws(
    () => validateCalibrations(cyclicLab("pass")),
    CalibrationError,
  );
  assert.throws(() => lookBack(cyclicLab("pass"), failure), CalibrationError);
  assert.throws(
    () => validateCalibrations(cyclicLab("fail")),
    (error) =>
      error instanceof CalibrationError &&
      /circular traceability through calibration CAL-BAL01-AUG/.test(
        error.message,
      ),
  );
  assert.throws(
    () => lookBack(cyclicLab("fail"), failure),
    (error) => error instanceof CalibrationError,
  );
});

for (const [when, cyclicFromCall, firstState] of [
  ["before the question", 0, "TASK_STATE_FAILED"],
  ["while the question is open", 1, "TASK_STATE_FAILED"],
  ["after the confirmation", 3, "TASK_STATE_INPUT_REQUIRED"],
] as const) {
  test(`a lab that is circular ${when} fails the task cleanly and a retry in the same context works`, async (t) => {
    const original = LabStore.prototype.labWithout;
    let calls = 0;
    t.mock.method(
      LabStore.prototype,
      "labWithout",
      function (this: LabStore, ...args: Parameters<LabStore["labWithout"]>) {
        const lab = original.call(this, ...args);
        return calls++ >= cyclicFromCall ? cyclicLab("fail") : lab;
      },
    );
    const harness = await startHarness();
    try {
      let response = (await (
        await harness.rpc(chatReply("SendMessage", undefined, FAILED_REF))
      ).json()) as JsonRpcEnvelope;
      let task = response.result?.task;
      assert.ok(task, JSON.stringify(response.error));
      assert.equal(task.status.state, firstState);
      if (firstState === "TASK_STATE_INPUT_REQUIRED") {
        response = (await (
          await harness.rpc(chatReply("SendMessage", task.contextId, "yes"))
        ).json()) as JsonRpcEnvelope;
        task = response.result?.task;
        assert.ok(task, JSON.stringify(response.error));
      }
      assert.equal(task.status.state, "TASK_STATE_FAILED");
      assert.match(
        task.status.message.parts[0].text,
        /Cannot run the look-back: circular traceability through calibration CAL-BAL01-AUG/,
      );
      assert.equal(harness.jira.comments.length, 0);
      t.mock.restoreAll();
      const retry = (await (
        await harness.rpc(chatReply("SendMessage", task.contextId, FAILED_REF))
      ).json()) as JsonRpcEnvelope;
      assert.equal(
        retry.result?.task.status.state,
        "TASK_STATE_INPUT_REQUIRED",
        JSON.stringify(retry.error),
      );
      assert.notEqual(retry.result?.task.id, task.id);
    } finally {
      await harness.close();
    }
  });
}

test("an invalid lab fails with the record details and a corrected retry starts a new task", async (t) => {
  const original = LabStore.prototype.labWithout;
  t.mock.method(
    LabStore.prototype,
    "labWithout",
    function (this: LabStore, ...args: Parameters<LabStore["labWithout"]>) {
      const lab = original.call(this, ...args);
      lab.calibrations[0].standardId = "MISSING";
      return lab;
    },
  );
  const harness = await startHarness();
  try {
    const ordinary = (await (
      await harness.rpc(
        chatReply("SendMessage", undefined, "Nothing to calibrate here"),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(ordinary.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.match(
      ordinary.result?.task.status.message.parts[0].text,
      /no failed calibration/,
    );
    harness.jira.issues["CAL-UNREAD"] = {
      summary: "Not readable",
      status: 403,
    };
    const unread = (await (
      await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-UNREAD"),
      )
    ).json()) as JsonRpcEnvelope;
    assert.match(
      unread.result?.task.status.message.parts[0].text,
      /Could not read CAL-UNREAD/,
    );
    const first = (await (
      await harness.rpc(assignmentRequest("SendMessage"))
    ).json()) as JsonRpcEnvelope;
    const task = first.result?.task;
    assert.ok(task);
    assert.equal(task.status.state, "TASK_STATE_FAILED");
    assert.match(
      task.status.message.parts[0].text,
      /Cannot run the look-back: calibration CAL-REFB-2026: unknown standard MISSING/,
    );
    assert.equal(harness.jira.comments.length, 0);
    t.mock.restoreAll();
    const retry = (await (
      await harness.rpc(
        chatReply(
          "SendMessage",
          task.contextId,
          "REF-100G failed calibration, as-found +0.8 mg ± 0.1 mg",
        ),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(retry.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.notEqual(retry.result?.task.id, task.id);
  } finally {
    await harness.close();
  }
});

test("two ids pause for one selection, keep the values and date, and never accept yes as a choice", async () => {
  const harness = await startHarness();
  try {
    harness.jira.issues["CAL-TWO"] = {
      summary:
        "During the BAL-01 daily check, REF-100G failed calibration on 2026-11-02, as-found +0.80 mg ± 0.10 mg at 100 g",
    };
    const first = (await (
      await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", "CAL-TWO"),
      )
    ).json()) as JsonRpcEnvelope;
    const task = first.result?.task;
    assert.ok(task);
    assert.equal(task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.match(
      task.status.message.parts[0].text,
      /Which instrument failed\?.*BAL-01.*REF-100G/,
    );
    assert.equal(harness.jira.comments.length, 0);
    const unclear = (await (
      await harness.rpc(chatReply("SendMessage", task.contextId, "yes"))
    ).json()) as JsonRpcEnvelope;
    assert.equal(
      unclear.result?.task.status.state,
      "TASK_STATE_INPUT_REQUIRED",
    );
    assert.equal(unclear.result?.task.id, task.id);
    const chosen = (await (
      await harness.rpc(chatReply("SendMessage", task.contextId, "ref-100g"))
    ).json()) as JsonRpcEnvelope;
    assert.equal(chosen.result?.task.id, task.id);
    assert.equal(chosen.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.match(
      chosen.result?.task.status.message.parts[0].text,
      /^REF-100G failed calibration on 2026-11-02.*as-found \+0\.8 mg ± 0\.1 mg.*at load 100000 mg/,
    );
    const done = (await (
      await harness.rpc(chatReply("SendMessage", task.contextId, "yes"))
    ).json()) as JsonRpcEnvelope;
    assert.equal(done.result?.task.status.state, "TASK_STATE_COMPLETED");
    assert.equal(harness.jira.comments.length, 1);
    assert.match(
      JSON.stringify(harness.jira.comments[0].body),
      /REF-100G look-back/,
    );
  } finally {
    await harness.close();
  }
});
