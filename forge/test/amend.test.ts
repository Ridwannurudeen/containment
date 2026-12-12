import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request } from "@forge/resolver";
import type { Measurement } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import {
  compareAmendment,
  createAmendmentPreview,
  MATERIALITY,
  type AmendmentComparison,
  type FailureComparison,
} from "../src/amend.ts";
import type { ContainmentRecord } from "../src/containment.ts";
import type { MappedRecord } from "../src/database.ts";
import { createLabResolver } from "../src/index.ts";
import type { JiraIssue } from "../src/jira.ts";
import type { SiteSettings } from "../src/records.ts";
import { sampleRecords, type LabSnapshot } from "../src/service.ts";
import { reportForCalibration } from "../src/core.ts";

const V3 = SAMPLES["mass-v3"];
const SETTINGS: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10002",
  policy: "step",
  writeBack: "system",
  recordsMode: "jira",
};

/** The mass-v3 notebook, selected explicitly, as readSnapshot returns it. */
function v3Snapshot(): LabSnapshot {
  const records: MappedRecord[] = sampleRecords(V3).map((record, index) => ({
    record,
    ready: true,
    issueId: String(20000 + index),
    issueKey: `LAB-${index + 1}`,
  }));
  const base = V3.lab();
  const failure = records.find(
    (entry) => entry.record.data.id === V3.failureId,
  )!;
  return {
    revision: "a".repeat(64),
    settings: SETTINGS,
    records,
    lab: {
      instruments: records.flatMap(({ record }) =>
        record.kind === "instrument" ? [record.data] : [],
      ),
      calibrations: records.flatMap(({ record }) =>
        record.kind === "calibration" ? [record.data] : [],
      ),
      measurements: [...base.measurements].sort(byTime),
      checks: base.checks,
    },
    failures: [{ id: V3.failureId, issueId: failure.issueId! }],
  };
}

function byTime(a: Measurement, b: Measurement) {
  return a.at < b.at
    ? -1
    : a.at > b.at
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;
}

function swapped(snapshot: LabSnapshot, a: string, b: string): Measurement[] {
  const first = snapshot.lab.measurements.find((row) => row.id === a)!;
  const second = snapshot.lab.measurements.find((row) => row.id === b)!;
  return [
    { ...first, value: second.value },
    { ...second, value: first.value },
  ];
}

function lotIssue(snapshot: LabSnapshot, lotId: string) {
  return snapshot.records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === lotId,
  )!.issueId!;
}

/** A signed, current Q4 hold bound to the saved evidence. */
function approvedQ4(snapshot: LabSnapshot): Map<string, ContainmentRecord> {
  const calibration = snapshot.lab.calibrations.find(
    (row) => row.id === V3.failureId,
  )!;
  const report = reportForCalibration(snapshot.lab, calibration, "step");
  const issueId = lotIssue(snapshot, "GP-26Q4");
  return new Map([
    [
      issueId,
      {
        version: 1,
        lotId: "GP-26Q4",
        lotIssueId: issueId,
        hold: {
          calibrationIssueId: snapshot.failures[0].issueId,
          hash: report.hash,
          revision: snapshot.revision,
          generation: "g1",
          by: "person-a",
          signer: "person-b",
          ready: true,
        },
      },
    ],
  ]);
}

type Computed = Extract<FailureComparison, { rows: unknown }>;
const failuresOf = (value: AmendmentComparison) => value.failures as Computed[];
const row = (failure: Computed, label: string) =>
  failure.rows.find((entry) => entry.label === label)!;

test("mass-v3 swap of GP-BAL01-03 and GP-BAL01-20 keeps totals but moves Customer B and the Q2/Q4 counts", () => {
  const snapshot = v3Snapshot();
  const value = compareAmendment(
    snapshot,
    swapped(snapshot, "GP-BAL01-03", "GP-BAL01-20"),
    approvedQ4(snapshot),
  );
  assert.equal(value.revision, snapshot.revision);
  assert.equal(value.policy, "step");
  assert.deepEqual(
    value.changed.map((entry) => entry.id),
    ["GP-BAL01-03", "GP-BAL01-20"],
  );
  assert.equal(value.identical, 0);
  const [failure] = failuresOf(value);
  assert.equal(failure.failureId, V3.failureId);
  const table = Object.fromEntries(
    failure.rows.map((entry) => [entry.label, [entry.saved, entry.proposed]]),
  );
  assert.deepEqual(table["Still conforms"], ["49", "49"]);
  assert.deepEqual(table["Now fails"], ["8", "8"]);
  assert.deepEqual(table.Indeterminate, ["8", "8"]);
  assert.deepEqual(table["Measurements needing review"], ["16", "16"]);
  assert.deepEqual(table["Shipped customers needing review"], [
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer C",
  ]);
  assert.deepEqual(table["GP-26Q1 flagged (shipped)"], ["0", "0"]);
  assert.deepEqual(table["GP-26Q2 flagged (shipped)"], ["1", "0"]);
  assert.deepEqual(table["GP-26Q3 flagged (shipped)"], ["8", "8"]);
  assert.deepEqual(table["GP-26Q4 flagged (unshipped)"], ["7", "8"]);
  assert.deepEqual(table["Existing GP-26Q4 approval"], [
    "Current",
    "Requires renewed review",
  ]);
  assert.equal(row(failure, "Still conforms").changed, false);
  assert.equal(row(failure, "GP-26Q2 flagged (shipped)").changed, true);
  assert.equal(failure.consequence, true);
  assert.equal(failure.renewal, true);
  assert.deepEqual(failure.alsoChanged, []);
  assert.equal(failure.unchanged, 63);
  assert.notEqual(failure.savedHash, failure.proposedHash);

  const [low, high] = value.changed;
  assert.equal(low.original!.value, 100034);
  assert.equal(low.corrected.value, 100015);
  assert.equal(low.corrected.at, "2026-06-25T09:00:00.000Z");
  assert.equal(low.lot, "GP-26Q2");
  const lowResult = low.results[0];
  assert.equal(lowResult.saved!.flagged, true);
  assert.equal(lowResult.proposed!.flagged, false);
  assert.deepEqual(
    lowResult.proposed!.result.paths,
    lowResult.saved!.result.paths,
  );
  assert.equal(high.results[0].saved!.flagged, false);
  assert.equal(high.results[0].proposed!.flagged, true);
  assert.equal(high.lot, "GP-26Q4");

  const comparator = failure.comparator!;
  assert.equal(comparator.instrumentId, "BAL-01");
  assert(!value.changed.some((entry) => entry.id === comparator.measurementId));
  assert.deepEqual(failure.comparatorProposed, comparator);
});

test("Customer A is never a shipped customer needing review: its flagged Q4 lot is unshipped", () => {
  const snapshot = v3Snapshot();
  const value = compareAmendment(
    snapshot,
    swapped(snapshot, "GP-BAL01-03", "GP-BAL01-20"),
    new Map(),
  );
  for (const entry of failuresOf(value)[0].rows)
    if (entry.label === "Shipped customers needing review") {
      assert.doesNotMatch(entry.saved, /Customer A/);
      assert.doesNotMatch(entry.proposed, /Customer A/);
    }
});

test("zero-consequence control: swapping GP-BAL01-01 and GP-BAL01-17 changes no outcome yet still expires the approval", () => {
  const snapshot = v3Snapshot();
  const value = compareAmendment(
    snapshot,
    swapped(snapshot, "GP-BAL01-01", "GP-BAL01-17"),
    approvedQ4(snapshot),
  );
  const [failure] = failuresOf(value);
  assert.equal(value.changed.length, 2);
  assert.equal(failure.consequence, false);
  assert.equal(failure.renewal, true);
  assert(
    failure.rows
      .filter((entry) => entry.kind === "outcome")
      .every((entry) => !entry.changed),
  );
  assert.deepEqual(
    [
      row(failure, "Existing GP-26Q4 approval").saved,
      row(failure, "Existing GP-26Q4 approval").proposed,
    ],
    ["Current", "Requires renewed review"],
  );
  assert.equal(
    MATERIALITY,
    "the gate binds approval to evidence identity; it does not judge materiality",
  );
});

test("rows identical to the saved evidence change nothing and leave an approval current", () => {
  const snapshot = v3Snapshot();
  const same = snapshot.lab.measurements.find((r) => r.id === "GP-BAL01-03")!;
  const value = compareAmendment(snapshot, [same], approvedQ4(snapshot));
  assert.equal(value.changed.length, 0);
  assert.equal(value.identical, 1);
  const [failure] = failuresOf(value);
  assert.equal(failure.consequence, false);
  assert.equal(failure.renewal, false);
  assert.equal(failure.savedHash, failure.proposedHash);
  assert.deepEqual(
    [
      row(failure, "Existing GP-26Q4 approval").saved,
      row(failure, "Existing GP-26Q4 approval").proposed,
    ],
    ["Current", "Current"],
  );
});

test("moving a reading out of scope previews the persisted evidence hash and retains a comparator", () => {
  const snapshot = v3Snapshot();
  const saved = snapshot.lab.measurements.find(
    (entry) => entry.id === "GP-BAL01-03",
  )!;
  const edited = { ...saved, at: "2022-10-25T09:00:00.000Z" };
  const result = compareAmendment(snapshot, [edited], new Map());
  const [failure] = failuresOf(result);
  const persistedLab = {
    ...snapshot.lab,
    measurements: snapshot.lab.measurements
      .map((entry) => (entry.id === edited.id ? edited : entry))
      .sort(byTime),
  };
  const calibration = persistedLab.calibrations.find(
    (entry) => entry.id === V3.failureId,
  )!;
  assert.equal(
    failure.proposedHash,
    reportForCalibration(persistedLab, calibration, "step").hash,
  );
  assert.equal(
    result.changed[0].results[0].saved?.result.measurementId,
    edited.id,
  );
  assert.equal(result.changed[0].results[0].proposed, undefined);
  assert.equal(failure.unchanged, 64);
  assert(failure.comparator);
});

test("equal aggregate counts can conceal a change in which measurements need review", () => {
  const snapshot = v3Snapshot();
  const result = compareAmendment(
    snapshot,
    swapped(snapshot, "GP-BAL01-01", "GP-BAL01-03"),
    new Map(),
  );
  const [failure] = failuresOf(result);
  assert(
    failure.rows
      .filter((entry) => entry.kind === "outcome")
      .every((entry) => !entry.changed),
  );
  assert.deepEqual(
    result.changed.map((entry) => entry.results[0].proposed?.flagged),
    [true, false],
  );
  assert.equal(failure.consequence, true);
});

test("finite input that produces non-finite arithmetic yields a comparison error", () => {
  const snapshot = v3Snapshot();
  const saved = snapshot.lab.measurements.find(
    (entry) => entry.id === "GP-BAL01-03",
  )!;
  const result = compareAmendment(
    snapshot,
    [{ ...saved, value: Number.MAX_VALUE }],
    new Map(),
  );
  assert.match((result.failures[0] as { error: string }).error, /finite/i);
});

test("review flags can change without changing individual verdict labels or totals", () => {
  const snapshot = v3Snapshot();
  snapshot.lab.measurements.find((entry) => entry.id === "GP-BAL01-01")!.value =
    99899;
  snapshot.lab.measurements.find((entry) => entry.id === "GP-BAL01-03")!.value =
    100101;
  const result = compareAmendment(
    snapshot,
    swapped(snapshot, "GP-BAL01-01", "GP-BAL01-03"),
    new Map(),
  );
  const [failure] = failuresOf(result);
  assert(
    failure.rows
      .filter((entry) => entry.kind === "outcome")
      .every((entry) => !entry.changed),
  );
  for (const {
    results: [{ saved, proposed }],
  } of result.changed) {
    assert.equal(saved?.result.overall, "not accepted at release");
    assert.equal(proposed?.result.overall, saved?.result.overall);
    assert.notEqual(proposed?.flagged, saved?.flagged);
  }
  assert.equal(failure.consequence, true);
});

test("no recorded approval reads as none, and a hold bound to older evidence is not current", () => {
  const snapshot = v3Snapshot();
  const rows = swapped(snapshot, "GP-BAL01-03", "GP-BAL01-20");
  const none = compareAmendment(snapshot, rows, new Map());
  assert.deepEqual(
    [
      row(failuresOf(none)[0], "Existing approval").saved,
      row(failuresOf(none)[0], "Existing approval").proposed,
    ],
    ["None recorded", "None recorded"],
  );
  assert.equal(failuresOf(none)[0].renewal, false);
  const holds = approvedQ4(snapshot);
  const [state] = holds.values();
  state.hold!.revision = "b".repeat(64);
  const stale = compareAmendment(snapshot, rows, holds);
  assert.equal(
    row(failuresOf(stale)[0], "Existing GP-26Q4 approval").saved,
    "Requires renewed review",
  );
  state.hold!.revision = snapshot.revision;
  state.hold!.signer = undefined;
  const awaiting = compareAmendment(snapshot, rows, holds);
  assert.deepEqual(
    [
      row(failuresOf(awaiting)[0], "Existing GP-26Q4 approval").saved,
      row(failuresOf(awaiting)[0], "Existing GP-26Q4 approval").proposed,
    ],
    ["Held, awaiting approval", "Requires renewed review"],
  );
  assert.equal(failuresOf(awaiting)[0].renewal, false);
  state.hold!.signer = state.hold!.by;
  assert.equal(
    row(
      failuresOf(compareAmendment(snapshot, rows, holds))[0],
      "Existing GP-26Q4 approval",
    ).saved,
    "Requires renewed review",
  );
});

test("a proposal must keep each measurement's lot, instrument and the lot's recorded release terms", () => {
  const snapshot = v3Snapshot();
  const saved = snapshot.lab.measurements.find((r) => r.id === "GP-BAL01-03")!;
  assert.throws(
    () => compareAmendment(snapshot, [{ ...saved, lot: "GP-26Q4" }], new Map()),
    /cannot move to another lot or instrument/,
  );
  assert.throws(
    () => compareAmendment(snapshot, [{ ...saved, U: 9 }], new Map()),
    /must retain the lot's recorded release limits/,
  );
  assert.throws(
    () => compareAmendment(snapshot, [saved, saved], new Map()),
    /Duplicate measurement ids/,
  );
  assert.throws(
    () => compareAmendment(snapshot, [], new Map()),
    /at least one measurement/,
  );
});

function resolverFixture() {
  const snapshot = v3Snapshot();
  const calls: string[] = [];
  const holds = approvedQ4(snapshot);
  let browse = true;
  const labels = new Set(["asfound-held", "asfound-sample-v1"]);
  let lotProperty = snapshot.records.find(
    (entry) => entry.record.data.id === "GP-26Q4",
  )!.record as unknown;
  const readDb = new Proxy(
    {
      async getSettings() {
        return SETTINGS;
      },
      async listRecords() {
        return snapshot.records;
      },
      async getContainment(_site: string, issueId: string) {
        return holds.get(issueId);
      },
    },
    {
      get(target, name: string) {
        calls.push(`readDb.${name}`);
        return target[name as keyof typeof target];
      },
    },
  );
  const handler = createAmendmentPreview({
    readDb,
    readService: {
      async readSnapshot() {
        calls.push("readSnapshot");
        return structuredClone(snapshot);
      },
    },
    user: {
      async requirePermission(_project, permission) {
        calls.push(permission);
        if (!browse) throw new Error("Browse denied");
      },
      async issue(id) {
        const hold = holds.get(id)?.hold;
        const calibration = snapshot.records.find(
          (entry) => entry.issueId === hold?.calibrationIssueId,
        );
        return {
          id,
          key: snapshot.records.find((entry) => entry.issueId === id)?.issueKey,
          fields: {
            project: { id: SETTINGS.projectId },
            labels: hold ? [...labels] : [],
          },
          properties: hold && {
            asfound: lotProperty,
            "asfound-containment": {
              version: 1,
              held: true,
              lotId: "GP-26Q4",
              calibrationIssueId: hold.calibrationIssueId,
              hash: hold.hash,
              revision: hold.revision,
              generation: hold.generation,
              heldBy: hold.by,
              signedBy: hold.signer,
              evidenceLink: `/browse/${calibration!.issueKey}`,
            },
          },
        } as JiraIssue;
      },
    },
    appContext: () => ({}),
  });
  const invoke = (
    payload: unknown,
    extension: Record<string, unknown> = {
      project: { id: SETTINGS.projectId },
    },
  ) =>
    handler({
      payload,
      context: { cloudId: "site-a", extension },
    } as unknown as Request<unknown>) as Promise<
      { ok: true; value: AmendmentComparison } | { ok: false; error: string }
    >;
  return {
    snapshot,
    calls,
    invoke,
    removeLabel: (label: string) => {
      labels.delete(label);
    },
    removeLotProperty: () => {
      lotProperty = undefined;
    },
    deny: () => {
      browse = false;
    },
  };
}

test("previewAmendment reads only, checks the revision and returns the comparison", async () => {
  const app = resolverFixture();
  const rows = swapped(app.snapshot, "GP-BAL01-03", "GP-BAL01-20");
  const reply = await app.invoke({ revision: app.snapshot.revision, rows });
  assert.equal(reply.ok, true);
  const value = (reply as { value: AmendmentComparison }).value;
  assert.equal(
    row(failuresOf(value)[0], "Existing GP-26Q4 approval").saved,
    "Current",
  );
  assert(app.calls.includes("BROWSE_PROJECTS"));
  assert(!app.calls.includes("EDIT_ISSUES"));
  assert.deepEqual(
    [...new Set(app.calls.filter((name) => name.startsWith("readDb.")))].sort(),
    ["readDb.getContainment", "readDb.getSettings", "readDb.listRecords"],
  );
  assert.deepEqual(await app.invoke({ revision: "b".repeat(64), rows }), {
    ok: false,
    error: "The lab changed. Reload before previewing the amendment.",
  });
  for (const payload of [
    { rows },
    { revision: "x", rows },
    { revision: app.snapshot.revision },
    { revision: app.snapshot.revision, rows: [] },
  ])
    assert.equal((await app.invoke(payload)).ok, false);
  assert.deepEqual(
    await app.invoke(
      { revision: app.snapshot.revision, rows },
      { project: { id: "99999" } },
    ),
    { ok: false, error: "Open the lab in its configured software space." },
  );
  app.deny();
  assert.deepEqual(
    await app.invoke({ revision: app.snapshot.revision, rows }),
    { ok: false, error: "Browse denied" },
  );
});

test("the stored approval requires renewed review when Jira's held marker is missing", async () => {
  const app = resolverFixture();
  app.removeLabel("asfound-held");
  const rows = swapped(app.snapshot, "GP-BAL01-03", "GP-BAL01-20");
  const reply = await app.invoke({ revision: app.snapshot.revision, rows });
  assert(reply.ok);
  assert.equal(
    row(failuresOf(reply.value)[0], "Existing GP-26Q4 approval").saved,
    "Requires renewed review",
  );
});

test("the stored approval requires renewed review when Jira's lot identity is incomplete", async () => {
  for (const invalidate of [
    (app: ReturnType<typeof resolverFixture>) =>
      app.removeLabel("asfound-sample-v1"),
    (app: ReturnType<typeof resolverFixture>) => app.removeLotProperty(),
  ]) {
    const app = resolverFixture();
    invalidate(app);
    const rows = swapped(app.snapshot, "GP-BAL01-03", "GP-BAL01-20");
    const reply = await app.invoke({ revision: app.snapshot.revision, rows });
    assert(reply.ok);
    assert.equal(
      row(failuresOf(reply.value)[0], "Existing GP-26Q4 approval").saved,
      "Requires renewed review",
    );
  }
});

test("the Lab resolver registers previewAmendment when it is supplied", async () => {
  const app = resolverFixture();
  const handler = createAmendmentPreview({
    readDb: {
      async getSettings() {
        return SETTINGS;
      },
      async listRecords() {
        return app.snapshot.records;
      },
      async getContainment() {
        return undefined;
      },
    },
    readService: { readSnapshot: async () => structuredClone(app.snapshot) },
    user: {
      async requirePermission() {},
      async issue(id) {
        return {
          id,
          fields: { project: { id: SETTINGS.projectId } },
        } as JiraIssue;
      },
    },
    appContext: () => ({}),
  });
  const resolver = createLabResolver({
    previewAmendment: handler,
  } as unknown as Parameters<typeof createLabResolver>[0]);
  const reply = (await resolver(
    {
      call: {
        functionKey: "previewAmendment",
        payload: {
          revision: app.snapshot.revision,
          rows: swapped(app.snapshot, "GP-BAL01-03", "GP-BAL01-20"),
        },
      },
      context: {
        cloudId: "site-a",
        extension: { project: { id: SETTINGS.projectId } },
      },
    },
    {},
  )) as { ok: boolean };
  assert.equal(reply.ok, true);
});
