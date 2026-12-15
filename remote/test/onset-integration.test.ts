import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { reportForCalibration } from "../../forge/src/core.ts";
import { parseHandoff } from "../../forge/src/evidence-handoff.ts";
import type { JiraIssue } from "../../forge/src/jira.ts";
import type { NotebookSavedOnsets } from "../../forge/src/notebook.ts";
import {
  parseCheck,
  parseMeasurement,
  parseRecord,
  type OnsetCalibration,
} from "../../forge/src/records.ts";
import { flagged } from "../../shared/engine.ts";
import { MASS_V3_JULY_ONSET } from "../../shared/sample-lab.ts";
import { adfText } from "../src/jira.js";
import {
  assignmentRequest,
  PRINCIPAL,
  signFit,
  startHarness,
  type Harness,
  type JsonRpcEnvelope,
} from "./helpers.js";
import { notebookFixture } from "./notebook-fixture.js";

async function register(harness: Harness, body: object) {
  return fetch(`${harness.url}/notebook-trust`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${await signFit(harness.keys.privateKey, { moduleKey: "lab-reconcile" })}`,
    },
    body: JSON.stringify(body),
  });
}

function approvedFixture() {
  const fixture = notebookFixture("step", "mass-v3");
  assert.equal(fixture.failure.record.kind, "calibration");
  const source: JiraIssue = {
    id: "999",
    key: "LAB-999",
    fields: {
      project: { id: fixture.settings.projectId },
      status: { name: "To Do" },
      labels: [],
      issuelinks: [],
    },
    properties: { "asfound-event": { at: MASS_V3_JULY_ONSET } },
  };
  assert(!fixture.records.some(({ issueId }) => issueId === source.id));
  fixture.linkedIssues.set(source.id, source);
  fixture.issues.get(fixture.failure.issueId)!.fields.issuelinks.push({
    type: { id: fixture.settings.linkTypeId },
    outwardIssue: { id: source.id },
  });
  const savedOnsets: NotebookSavedOnsets = [
    {
      calibrationId: fixture.failure.record.data.id,
      onset: {
        date: MASS_V3_JULY_ONSET,
        issueId: source.id,
        issueKey: source.key,
        proposedBy: "private-proposer-sentinel",
        approvedBy: "private-approver-sentinel",
      },
    },
  ];
  fixture.publish(savedOnsets);
  return { fixture, source, savedOnsets };
}

test("ordered registrations survive restart and refuse delayed replacement and Reset writes", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".onset-integration-test-"));
  const file = join(directory, "state.db");
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(directory);
  });
  const { fixture, savedOnsets } = approvedFixture();
  let harness = await startHarness({
    dbFile: file,
    loadNotebook: null,
    fetchImpl: fixture.fetchImpl,
  });
  const keys = harness.keys;
  const older = {
    projectId: "10",
    revision: "a".repeat(64),
    anchorIssueId: fixture.anchorIssueId,
    savedOnsets,
    sequence: 1,
  };
  const current = { ...older, revision: fixture.revision, sequence: 2 };
  try {
    assert.equal((await register(harness, current)).status, 204);
    assert.equal(
      (await register(harness, current)).status,
      204,
      "an exact retry is idempotent",
    );
    for (const stale of [
      older,
      { ...older, sequence: 2 },
      { ...older, sequence: undefined },
    ])
      assert.equal((await register(harness, stale)).status, 409);
    const result = (await (
      await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", fixture.failure.issueKey),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(
      result.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      JSON.stringify(result),
    );
    const request = assignmentRequest(
      "SendMessage", "ISSUE_ASSIGNMENT", fixture.failure.issueKey,
    );
    request.params.message.parts[0].text = "## Space Instructions\nconfirm first\n";
    const paused = (await (await harness.rpc(request)).json()) as JsonRpcEnvelope;
    assert.equal(paused.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(
      (await register(harness, { ...older, revision: null, savedOnsets: [] })).status,
      409,
    );
    const unchanged = (await (
      await harness.rpc({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "GetTask",
        params: { id: paused.result?.task.id },
      })
    ).json()) as JsonRpcEnvelope;
    assert.equal(
      unchanged.result?.status.state,
      "TASK_STATE_INPUT_REQUIRED",
      "a stale Reset cannot cancel current tasks",
    );
    assert.equal(
      (await register(harness, {
        ...current, revision: null, savedOnsets: [], sequence: 3,
      })).status,
      204,
    );
    await harness.close();
    for (const privateValue of [
      savedOnsets[0].onset.date,
      "private-proposer-sentinel",
      "private-approver-sentinel",
    ])
      assert.equal(readFileSync(file).includes(Buffer.from(privateValue)), false);
    harness = await startHarness({
      keys, dbFile: file, loadNotebook: null, fetchImpl: fixture.fetchImpl,
    });
    const stale = await register(harness, current);
    assert.equal(stale.status, 409);
    assert.equal(stale.headers.get("X-AsFound-Notebook-Onsets"), null);
    const refused = (await (
      await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", fixture.failure.issueKey),
      )
    ).json()) as JsonRpcEnvelope;
    assert.match(
      String(refused.result?.task.status.message.parts[0].text),
      /not been authenticated by Forge/,
    );
    assert.equal((await register(harness, { ...current, sequence: 4 })).status, 204);
    const erase = await fetch(`${harness.url}/data-deletion`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await signFit(keys.privateKey, { moduleKey: "lab-resolver" })}`,
      },
      body: JSON.stringify({ scope: "installation" }),
    });
    assert.equal(erase.status, 200);
    assert.equal(
      (await register(harness, { ...current, sequence: 4 })).status,
      409,
      "erase retains the ordering fence and revokes equal retries",
    );
    assert.equal((await register(harness, current)).status, 409);
    assert.equal((await register(harness, { ...current, sequence: 5 })).status, 204);
    for (const sequence of [0, -1, 1.1, "6", Number.MAX_SAFE_INTEGER + 1])
      assert.equal((await register(harness, { ...current, sequence })).status, 400);
  } finally {
    await harness.close();
  }
});

test("authenticated durable onset registration reaches the production agent with Forge parity and a safe Jira handoff", async (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".onset-integration-test-"));
  const file = join(directory, "state.db");
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(directory);
  });
  const { fixture, source, savedOnsets } = approvedFixture();
  let harness = await startHarness({
    dbFile: file, loadNotebook: null, fetchImpl: fixture.fetchImpl,
  });
  const keys = harness.keys;
  try {
    const registered = await register(harness, {
      projectId: fixture.settings.projectId,
      revision: fixture.revision,
      anchorIssueId: fixture.anchorIssueId,
      savedOnsets,
      sequence: 1,
    });
    assert.equal(registered.status, 204);
    assert.equal(registered.headers.get("X-AsFound-Notebook-Onsets"), "2");
    await harness.close();
    harness = await startHarness({
      keys, dbFile: file, loadNotebook: null, fetchImpl: fixture.fetchImpl,
    });
    assert.equal(fixture.failure.record.kind, "calibration");
    if (fixture.failure.record.kind !== "calibration")
      throw new Error("Expected calibration fixture");
    const calibration: OnsetCalibration = {
      ...fixture.failure.record.data,
      savedOnset: savedOnsets[0].onset,
    };
    const records = fixture.records.map(({ record }) => parseRecord(record));
    const byId = (a: { id: string }, b: { id: string }) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    const byTime = (
      a: { at: string; id: string },
      b: { at: string; id: string },
    ) => a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b);
    const lab = {
      instruments: records
        .flatMap((record) => record.kind === "instrument" ? [record.data] : [])
        .sort(byId),
      calibrations: records
        .flatMap((record) => record.kind === "calibration" ? [record.data] : [])
        .sort(byTime),
      measurements: fixture.lab.measurements.map(parseMeasurement).sort(byTime),
      checks: (fixture.lab.checks ?? []).map(parseCheck).sort(byTime),
    };
    const report = reportForCalibration(lab, calibration, fixture.settings.policy);
    assert.equal(report.results.filter(flagged).length, 11);
    assert.deepEqual(report.customers.map((row) => row.customer), [
      "Fictional Customer C",
    ]);
    const response = (await (
      await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", fixture.failure.issueKey),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(
      response.result?.task.status.state,
      "TASK_STATE_COMPLETED",
      JSON.stringify(response),
    );
    const reply = String(response.result?.task.status.message.parts[0].text);
    assert.match(reply, /54 still conform, 4 now fail, 7 indeterminate/);
    assert.match(reply, new RegExp(`look-back ${report.hash}`));
    assert.ok(
      reply.includes(savedOnsets[0].onset.date),
      "the authorized task retains its full assumptions",
    );
    const handoffs = [...fixture.properties.entries()].filter(([key]) =>
      key.startsWith("asfound-evidence-"),
    );
    assert.equal(handoffs.length, 1);
    const payload = parseHandoff(handoffs[0][1]);
    assert.equal(payload.hash, report.hash);
    const shared = JSON.stringify(payload);
    for (const privateValue of [
      savedOnsets[0].onset.date,
      source.key,
      "private-proposer-sentinel",
      "private-approver-sentinel",
    ])
      assert.equal(shared.includes(privateValue), false, privateValue);
    assert.match(adfText(payload.body), /saved onset.*access|authorized.*onset/i);
    assert.match(adfText(payload.body), new RegExp(`look-back ${report.hash}`));
    fixture.hiddenIssues.add(`${PRINCIPAL}:${source.id}`);
    const requestStart = fixture.requests.length;
    const denied = (await (
      await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", fixture.failure.issueKey),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(denied.result?.task.status.state, "TASK_STATE_FAILED");
    const sourcePath = `/rest/api/3/issue/${source.id}`;
    assert.deepEqual(fixture.requests.slice(requestStart).filter(({ path }) => path === sourcePath), [
      { path: sourcePath, method: "GET", token: "Bearer user-token-for-test" },
    ]);
    assert.match(
      String(denied.result?.task.status.message.parts[0].text),
      /No Jira lab notebook is available/,
    );
    assert.equal(
      [...fixture.properties.keys()].filter((key) =>
        key.startsWith("asfound-evidence-"),
      ).length,
      1,
    );
    assert.equal(fixture.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("the production agent refuses a version-one notebook with registered saved onsets", async () => {
  const { fixture, savedOnsets } = approvedFixture();
  fixture.publish();
  const harness = await startHarness({
    loadNotebook: null,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    assert.equal(
      (await register(harness, {
        projectId: fixture.settings.projectId,
        revision: fixture.revision,
        anchorIssueId: fixture.anchorIssueId,
        savedOnsets,
        sequence: 1,
      })).status,
      204,
    );
    const response = (await (
      await harness.rpc(
        assignmentRequest("SendMessage", "ISSUE_ASSIGNMENT", fixture.failure.issueKey),
      )
    ).json()) as JsonRpcEnvelope;
    assert.equal(response.result?.task.status.state, "TASK_STATE_FAILED");
    assert.match(
      String(response.result?.task.status.message.parts[0].text),
      /saved onset.*version|version.*saved onset/i,
    );
    assert.equal(
      [...fixture.properties.keys()].some((key) => key.startsWith("asfound-evidence-")),
      false,
    );
  } finally {
    await harness.close();
  }
});
