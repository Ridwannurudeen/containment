import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { Request } from "@forge/resolver";
import { canonical, type Measurement } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import {
  compareAmendment,
  createAmendmentPreview,
  MATERIALITY,
  type AmendmentComparison,
  type FailureComparison,
} from "../src/amend.ts";
import {
  ContainmentService,
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
  HELD_LABEL,
  mirror,
  type ContainmentRecord,
} from "../src/containment.ts";
import type { MappedRecord } from "../src/database.ts";
import { createLabResolver } from "../src/index.ts";
import { SAMPLE_LABEL, type JiraIssue } from "../src/jira.ts";
import { LEGACY_RELEASE_STATUS, type SiteSettings } from "../src/records.ts";
import {
  LabService,
  sampleRecords,
  snapshotRevision,
  type LabSnapshot,
} from "../src/service.ts";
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
  const value = {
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
  return { ...value, revision: snapshotRevision(value) };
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

test("a legacy lot guard band requiring repair blocks the reading exchange", () => {
  const snapshot = v3Snapshot();
  const lot = snapshot.records.find(({ record }) =>
    record.kind === "lot" && record.data.specifications.some(({ decisionRule }) => decisionRule.kind === "guarded"),
  )!.record;
  assert(lot.kind === "lot");
  const spec = lot.data.specifications.find(({ decisionRule }) => decisionRule.kind === "guarded")!;
  spec.decisionRule = { kind: "guarded", guardBand: spec.upper - spec.lower };
  snapshot.guardBandRepairs = [{ lotId: lot.data.id, instrumentId: spec.instrumentId }];
  assert.throws(() => compareAmendment(snapshot, ["GP-BAL01-03", "GP-BAL01-20"], new Map(), undefined, "exchange"), /guard band exceeds/);
});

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
          calculationSemanticsVersion: report.calculationSemanticsVersion,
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

function savedNotebook() {
  const { lab, records } = v3Snapshot();
  const site = "site-a";
  const holds = new Map<string, ContainmentRecord>();
  const measurements = new Map(
    lab.measurements.map((entry) => [entry.id, entry]),
  );
  let lease: { owner: string; expiry: number } | undefined;
  const db = {
    getSettings: async () => SETTINGS,
    isSampleCreating: async () => false,
    isResetting: async () => false,
    listRecords: async () => structuredClone(records),
    lotCustomerConflicts: async () => new Map(),
    listMeasurements: async () => structuredClone([...measurements.values()]),
    listChecks: async () => structuredClone(lab.checks ?? []),
    getContainment: async (_site: string, issueId: string) =>
      holds.get(issueId),
    putContainment: async (_site: string, state: ContainmentRecord) => {
      holds.set(state.lotIssueId, structuredClone(state));
    },
    async leaseSecondsRemaining() {
      return lease ? Math.max(0, lease.expiry - Math.floor(Date.now() / 1000)) : 0;
    },
    async acquireLease(_site: string, _name: string, owner: string, ttl: number) {
      const now = Math.floor(Date.now() / 1000);
      if (lease && lease.expiry > now && lease.owner !== owner) return false;
      lease = { owner, expiry: now + ttl };
      return true;
    },
    async releaseLease(_site: string, _name: string, owner: string) {
      if (lease?.owner === owner) lease = undefined;
    },
    async releaseLeaseAndCheckOwner(_site: string, _name: string, owner: string) {
      if (lease?.owner !== owner || lease.expiry <= Math.floor(Date.now() / 1000))
        return false;
      lease.expiry = 0;
      return true;
    },
    putRecord: async () => {},
    async putMeasurements(_site: string, rows: { row: Measurement }[]) {
      for (const { row } of rows) measurements.set(row.id, row);
    },
  };
  const jira = {
    async issue(issueId: string): Promise<JiraIssue> {
      const entry = records.find((item) => item.issueId === issueId)!;
      const state = holds.get(issueId);
      const source = records.find(
        (item) => item.issueId === state?.hold?.calibrationIssueId,
      );
      return {
        id: issueId,
        key: entry.issueKey!,
        fields: {
          project: { id: SETTINGS.projectId },
          status: { name: "Open" },
          labels: state ? [SAMPLE_LABEL, HELD_LABEL] : [SAMPLE_LABEL],
          issuelinks: records.flatMap((item) =>
            item.record.kind === "instrument"
              ? [
                  {
                    type: { id: SETTINGS.linkTypeId },
                    outwardIssue: { id: item.issueId! },
                  },
                ]
              : [],
          ),
        },
        properties: {
          asfound: entry.record,
          ...(state && source
            ? {
                "asfound-containment": mirror(
                  state,
                  `/browse/${source.issueKey}`,
                ),
              }
            : {}),
        },
      };
    },
  };
  const service = new LabService(
    db as unknown as ConstructorParameters<typeof LabService>[0],
    jira as unknown as ConstructorParameters<typeof LabService>[1],
    V3,
  );
  const containment = new ContainmentService(
    db as unknown as ConstructorParameters<typeof ContainmentService>[0],
    jira as unknown as ConstructorParameters<typeof ContainmentService>[1],
    service,
  );
  return { site, service, containment, holds, jira, records, db };
}

test("a measurement write rejected by SQL remains a save failure", async (context) => {
  const { site, service, db } = savedNotebook();
  const original = await service.readSnapshot(site);
  const rows = swapped(original, "GP-BAL01-03", "GP-BAL01-20");
  context.mock.method(db, "putMeasurements", async () => {
    throw new Error("SQL write refused");
  });
  await assert.rejects(
    service.saveMeasurements(site, original.revision, rows),
    /SQL write refused/,
  );
  assert.equal((await service.readSnapshot(site)).revision, original.revision);
});

function measurementResolver() {
  const { site, service, db, jira, containment } = savedNotebook();
  const user = {
    ...jira,
    async requirePermission() {},
    async evidenceHandoff() { return undefined; },
    async evidenceComment() { return undefined; },
    async evidenceReceipts() { return []; },
  };
  const resolver = createLabResolver({
    db,
    readDb: db,
    service,
    readService: service,
    user,
    containment,
    appContext: () => ({}),
  });
  const invoke = (functionKey: string, payload: unknown) =>
    resolver(
      {
        call: { functionKey, payload },
        context: { cloudId: site, extension: { project: { id: SETTINGS.projectId } } },
      },
      { principal: { accountId: "ordinary-editor" } },
    );
  return { site, service, db, user, invoke };
}

for (const stage of ["first read", "record cache", "second read", "lease release"]) {
  test(`an acknowledged save returns a receipt before the resolver limit when ${stage} stalls`, async (context) => {
    const { site, service, db, user, invoke } = measurementResolver();
    const original = await service.readSnapshot(site);
    const rows = swapped(original, "GP-BAL01-03", "GP-BAL01-20");
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    let authorized = false;
    context.mock.method(user, "requirePermission", async () => {
      if (!authorized) context.mock.timers.tick(7_000);
      authorized = true;
    });
    let resume!: () => void;
    const delayed = new Promise<void>((resolve) => { resume = resolve; });
    const write = context.mock.method(db, "putMeasurements");
    const list = db.listMeasurements;
    let reads = 0;
    context.mock.method(db, "listMeasurements", async () => {
      if (write.mock.callCount()) reads++;
      if ((stage === "first read" && reads === 1) || (stage === "second read" && reads === 2))
        await delayed;
      return list();
    });
    const cache = context.mock.method(db, "putRecord", async () => {
      if (stage === "record cache") await delayed;
    });
    const releaseLease = db.releaseLease;
    const release = context.mock.method(db, "releaseLease", async (...args: Parameters<typeof releaseLease>) => {
      if (stage === "lease release") await delayed;
      await releaseLease(...args);
    });
    let reply: unknown;
    const pending = invoke("saveMeasurements", { revision: original.revision, rows })
      .then((value) => { reply = value; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(write.mock.callCount(), 1);
    assert.equal(reply, undefined);
    context.mock.timers.tick(16_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(reply, { ok: true, value: { measurementSave: "reconciling" } });
    assert.equal(release.mock.callCount(), stage === "record cache" ? 0 : 1);
    const writes = cache.mock.callCount();
    resume();
    await pending;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(cache.mock.callCount(), writes);
    assert.equal(release.mock.callCount(), 1);
    const recovered = await invoke("labSnapshot", {}) as
      { ok: true; value: LabSnapshot } | { ok: false; error: string };
    assert(recovered.ok);
    for (const row of rows)
      assert.equal(recovered.value.lab.measurements.find(({ id }) => id === row.id)?.value, row.value);
    assert.equal(write.mock.callCount(), 1);
  });
}

for (const interruption of ["read-back", "stale read-back", "lease release"] as const) {
  test(`an acknowledged measurement save recovers by reading after ${interruption}`, async (context) => {
    const { site, service, db, invoke } = measurementResolver();
    if (interruption === "lease release")
      context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const original = await service.readSnapshot(site);
    const rows = swapped(original, "GP-BAL01-03", "GP-BAL01-20");
    const putMeasurements = db.putMeasurements;
    let interrupted = false;
    const write = context.mock.method(db, "putMeasurements", async (
      ...args: Parameters<typeof putMeasurements>
    ) => {
      await putMeasurements(...args);
      interrupted = true;
    });
    const listMeasurements = db.listMeasurements;
    const previousRows = await listMeasurements();
    context.mock.method(db, "listMeasurements", async () => {
      if (interrupted && interruption === "read-back")
        throw new Error("Read-back failed");
      if (interrupted && interruption === "stale read-back")
        return structuredClone(previousRows);
      return listMeasurements();
    });
    const release = db.releaseLease;
    context.mock.method(db, "releaseLease", async (...args: Parameters<typeof release>) => {
      if (interrupted && interruption === "lease release")
        throw new Error("Lease release failed");
      await release(...args);
    });
    assert.deepEqual(
      await invoke("saveMeasurements", { revision: original.revision, rows }),
      { ok: true, value: { measurementSave: "reconciling" } },
    );
    interrupted = false;
    if (interruption === "lease release") {
      // Reads take no write lease; the stranded write lease lapses after 60 s.
      assert((await invoke("labSnapshot", {}) as { ok: boolean }).ok);
      assert.equal(await db.leaseSecondsRemaining(), 60);
      context.mock.timers.tick(60_000);
      assert.equal(await db.leaseSecondsRemaining(), 0);
    }
    const recovered = await invoke("labSnapshot", {}) as
      { ok: true; value: LabSnapshot } | { ok: false; error: string };
    assert(recovered.ok);
    assert.notEqual(recovered.value.revision, original.revision);
    for (const row of rows)
      assert.equal(
        recovered.value.lab.measurements.find(({ id }) => id === row.id)?.value,
        row.value,
      );
    assert.equal(write.mock.callCount(), 1);
  });
}

test("a native CSV preview from before the calculation upgrade requires renewed review before saving", async () => {
  const { site, service } = savedNotebook();
  const original = await service.readSnapshot(site);
  const { settings, lab, records, failures } = original;
  const legacyRevision = createHash("sha256")
    .update(canonical({ settings, lab, records, failures }))
    .digest("hex");
  const rows = swapped(original, "GP-BAL01-03", "GP-BAL01-20");
  await assert.rejects(
    service.saveMeasurements(site, legacyRevision, rows),
    /lab changed.*reload/i,
  );
  const current = await service.readSnapshot(site);
  assert.deepEqual(current.lab, original.lab);
  assert.notEqual(current.revision, legacyRevision);
  const reviewed = compareAmendment(current, rows, new Map());
  const saved = await service.saveMeasurements(site, reviewed.revision, rows);
  assert("revision" in saved);
  assert.notEqual(saved.revision, current.revision);
  assert.equal(
    saved.lab.measurements.find((row) => row.id === rows[0].id)?.value,
    rows[0].value,
  );
});

test("restoring the signed evidence predicts the same approval as the release gate", async () => {
  const { site, service, containment, holds, jira } = savedNotebook();
  const original = await service.readSnapshot(site);
  const issueId = lotIssue(original, "GP-26Q4");
  holds.set(issueId, approvedQ4(original).get(issueId)!);
  const issues = new Map([[issueId, await jira.issue(issueId)]]);
  const name = "Existing GP-26Q4 approval";
  const validate = () =>
    containment.validateRelease(site, issueId, LEGACY_RELEASE_STATUS);
  assert.equal(await validate(), true);

  const correction = swapped(original, "GP-BAL01-03", "GP-BAL01-20");
  const forward = failuresOf(
    compareAmendment(original, correction, holds, issues),
  )[0];
  assert.equal(row(forward, name).proposed, "Requires renewed review");
  const amended = await service.saveMeasurements(
    site,
    original.revision,
    correction,
  );
  assert("revision" in amended);
  assert.equal(await validate(), false);

  const inverse = swapped(amended, "GP-BAL01-03", "GP-BAL01-20");
  const reverse = failuresOf(
    compareAmendment(amended, inverse, holds, issues),
  )[0];
  assert.equal(reverse.proposedHash, forward.savedHash);
  assert.equal(row(reverse, name).saved, "Requires renewed review");
  const restored = await service.saveMeasurements(
    site,
    amended.revision,
    inverse,
  );
  assert("revision" in restored);
  assert.equal(restored.revision, original.revision);
  assert.equal(await validate(), true);
  assert.equal(row(reverse, name).proposed, "Current");
  assert.equal(reverse.renewal, false);
});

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
  assert.throws(
    () =>
      compareAmendment(
        snapshot,
        [{ ...saved, value: Number.MAX_VALUE }],
        new Map(),
      ),
    /non-finite/i,
  );
});

test("preview rejects the same non-finite edit as save outside the failed look-back", async () => {
  const { site, service } = savedNotebook();
  const saved = await service.readSnapshot(site);
  const pre = saved.lab.measurements.find(
    (entry) => entry.id === "GP-BAL01-PRE-01",
  )!;
  const rows = [{ ...pre, value: Number.MAX_VALUE }];
  const failure = saved.lab.calibrations.find(
    (entry) => entry.id === V3.failureId,
  )!;
  assert(
    !reportForCalibration(saved.lab, failure, "step").results.some(
      (result) => result.measurementId === pre.id,
    ),
  );
  let saveError: string | undefined;
  await assert.rejects(
    service.saveMeasurements(site, saved.revision, rows),
    (error: Error) => {
      saveError = error.message;
      return /non-finite/i.test(error.message);
    },
  );
  assert.equal((await service.readSnapshot(site)).revision, saved.revision);
  const app = resolverFixture();
  const reply = await app.invoke({ revision: app.snapshot.revision, rows });
  assert.equal(reply.ok, false);
  assert("error" in reply);
  assert.equal(reply.error, saveError);
});

test("the preview retains the signed lot hold when its source calibration passes", async () => {
  const { site, service, containment, holds, jira, records } = savedNotebook();
  const original = await service.readSnapshot(site);
  const lot = lotIssue(original, "GP-26Q4");
  holds.set(lot, approvedQ4(original).get(lot)!);
  const source = records.find(
    (entry) => entry.issueId === original.failures[0].issueId,
  );
  assert(source?.record.kind === "calibration");
  assert.equal(
    await containment.validateRelease(site, lot, LEGACY_RELEASE_STATUS),
    true,
  );
  source.record.data.result = "pass";
  const passed = await service.readSnapshot(site);
  assert.deepEqual(passed.failures, []);
  await assert.rejects(
    containment.validateRelease(site, lot, LEGACY_RELEASE_STATUS),
    /Open a failed calibration with current engine evidence/,
  );

  const result = compareAmendment(
    passed,
    swapped(passed, "GP-BAL01-03", "GP-BAL01-20"),
    holds,
    new Map([[lot, await jira.issue(lot)]]),
  );
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.unmatchedApprovals, [
    {
      kind: "approval",
      label: `Existing GP-26Q4 approval (${source.issueKey})`,
      saved: "Requires renewed review",
      proposed: "Requires renewed review",
      changed: false,
    },
  ]);
});

for (const version of [undefined, 1])
  test(`the preview expires a hold with calculation semantics ${version ?? "missing"}`, async () => {
    const { site, service, containment, holds, jira, records } = savedNotebook();
    const snapshot = await service.readSnapshot(site);
    const issueId = lotIssue(snapshot, "GP-26Q4");
    const state = approvedQ4(snapshot).get(issueId)!;
    const hold = state.hold!;
    if (version === undefined) delete hold.calculationSemanticsVersion;
    else hold.calculationSemanticsVersion = version;
    holds.set(issueId, state);
    const issues = new Map([[issueId, await jira.issue(issueId)]]);
    const saved = snapshot.lab.measurements.find(
      (row) => row.id === "GP-BAL01-03",
    )!;
    const preview = compareAmendment(snapshot, [saved], holds, issues);
    const [failure] = failuresOf(preview);
    assert.equal(failure.savedHash, hold.hash);
    assert.equal(failure.proposedHash, hold.hash);
    assert.equal(
      await containment.validateRelease(site, issueId, LEGACY_RELEASE_STATUS),
      false,
    );
    const stale = "Requires renewed review (calculation semantics changed)";
    assert.deepEqual(row(failure, "Existing GP-26Q4 approval"), {
      kind: "approval",
      label: "Existing GP-26Q4 approval",
      saved: stale,
      proposed: stale,
      changed: false,
    });
    assert.equal(failure.renewal, false);

    const source = records.find(
      (entry) => entry.issueId === snapshot.failures[0].issueId,
    )!;
    assert(source.record.kind === "calibration");
    source.record.data.result = "pass";
    const passed = await service.readSnapshot(site);
    const unmatched = compareAmendment(passed, [saved], holds, issues);
    assert.deepEqual(unmatched.unmatchedApprovals, [
      {
        kind: "approval",
        label: `Existing GP-26Q4 approval (${source.issueKey})`,
        saved: stale,
        proposed: stale,
        changed: false,
      },
    ]);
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
  assert.equal(
    failuresOf(awaiting)[0].rows.some(
      (entry) => entry.label === "Existing GP-26Q4 approval",
    ),
    false,
  );
  assert.deepEqual(
    [
      row(failuresOf(awaiting)[0], "GP-26Q4 approval status").saved,
      row(failuresOf(awaiting)[0], "GP-26Q4 approval status").proposed,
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

function resolverFixture(snapshot = v3Snapshot(), holds = approvedQ4(snapshot)) {
  const calls: string[] = [];
  let browse = true;
  const labels = new Set(["asfound-held", "asfound-sample-v1"]);
  const sourceLabels = new Set([SAMPLE_LABEL]);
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
        calls.push("issue");
        const hold = holds.get(id)?.hold;
        const calibration = snapshot.records.find(
          (entry) => entry.issueId === hold?.calibrationIssueId,
        );
        return {
          id,
          key: snapshot.records.find((entry) => entry.issueId === id)?.issueKey,
          fields: {
            project: { id: SETTINGS.projectId },
            labels: hold
              ? [...labels]
              : snapshot.failures.some((failure) => failure.issueId === id)
                ? [...sourceLabels]
                : [],
          },
          properties: hold && calibration && {
            asfound: lotProperty,
            "asfound-containment": {
              version: 1,
              held: true,
              lotId: "GP-26Q4",
              calibrationIssueId: hold.calibrationIssueId,
              hash: hold.hash,
              revision: hold.revision,
              generation: hold.generation,
              evidenceLink: `/browse/${calibration.issueKey}`,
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
    accountId: string | null = "ordinary-reader",
  ) =>
    handler({
      payload,
      context: { cloudId: "site-a", extension, accountId },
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
    removeSourceLabel: () => {
      sourceLabels.delete(SAMPLE_LABEL);
    },
    removeLotProperty: () => {
      lotProperty = undefined;
    },
    deny: () => {
      browse = false;
    },
    orphanHold: (issueId: string) => {
      holds.values().next().value!.hold!.calibrationIssueId = issueId;
    },
    clearHold: () => {
      holds.clear();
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
    { ok: false, error: "The requested evidence is unavailable." },
  );
  app.deny();
  assert.deepEqual(
    await app.invoke({ revision: app.snapshot.revision, rows }),
    { ok: false, error: "The requested evidence is unavailable." },
  );
});

test("exchange previews derive both readings from the saved evidence and compare the flagged sets", async () => {
  const app = resolverFixture();
  const saved = structuredClone(app.snapshot);
  const first = "GP-BAL01-03";
  for (const [other, expected, mass, customers] of [
    [
      "GP-BAL01-18",
      "now fails",
      100109.0232,
      "Fictional Customer B, Fictional Customer C",
    ],
    [
      "GP-BAL01-14",
      "indeterminate",
      100100.016,
      "Fictional Customer B, Fictional Customer C",
    ],
    ["GP-BAL01-20", "still conforms", 100095.012, "Fictional Customer C"],
  ] as const) {
    const reply = await app.invoke({
      revision: saved.revision,
      exchange: [first, other],
    });
    assert(reply.ok, JSON.stringify(reply));
    const [failure] = failuresOf(reply.value);
    for (const [label, count] of [
      ["Still conforms", "49"],
      ["Now fails", "8"],
      ["Indeterminate", "8"],
      ["Measurements needing review", "16"],
    ]) {
      assert.equal(row(failure, label).saved, count);
      assert.equal(row(failure, label).proposed, count);
    }
    assert.equal(
      row(failure, "Shipped customers needing review").proposed,
      customers,
    );
    assert.equal(row(failure, "Existing GP-26Q4 approval").saved, "Current");
    assert.equal(
      row(failure, "Existing GP-26Q4 approval").proposed,
      "Requires renewed review",
    );
    assert.deepEqual(
      reply.value.changed.map(({ id }) => id),
      [first, other],
    );
    const [reading, partner] = reply.value.changed;
    assert.deepEqual(reading.original, {
      value: 100034,
      at: reading.corrected.at,
    });
    assert.equal(reading.corrected.value, partner.original?.value);
    assert.equal(partner.corrected.value, reading.original?.value);
    const proposed = reading.results[0].proposed?.result;
    assert.equal(proposed?.overall, expected);
    assert.ok(
      proposed && Math.abs(proposed.models.step.corrected[0] - mass) < 1e-8,
    );
    assert(partner.results[0].proposed);
    if (other === "GP-BAL01-20") {
      assert.equal(row(failure, "GP-26Q2 flagged (shipped)").proposed, "0");
      assert.equal(row(failure, "GP-26Q4 flagged (unshipped)").proposed, "8");
      const { review } = failure;
      assert(review);
      assert.equal(review.saved.length, 16);
      assert.equal(review.proposed.length, 16);
      assert.deepEqual(
        review.saved.filter((id) => !review.proposed.includes(id)),
        [first],
      );
      assert.deepEqual(
        review.proposed.filter((id) => !review.saved.includes(id)),
        [other],
      );
    }
  }
  assert.deepEqual(app.snapshot, saved);
  assert(!app.calls.includes("EDIT_ISSUES"));
  const current = await app.invoke({
    revision: saved.revision,
    rows: [saved.lab.measurements[0]],
  });
  assert(current.ok);
  assert.equal(
    row(failuresOf(current.value)[0], "Existing GP-26Q4 approval").saved,
    "Current",
  );
});

test("an equal-value exchange retains both reading verdicts and the current approval", async () => {
  const snapshot = v3Snapshot();
  const exchange = ["GP-BAL01-03", "GP-BAL01-20"];
  const first = snapshot.lab.measurements.find(({ id }) => id === exchange[0])!;
  snapshot.lab.measurements.find(({ id }) => id === exchange[1])!.value =
    first.value;
  snapshot.revision = snapshotRevision(snapshot);
  const app = resolverFixture(snapshot);
  const reply = await app.invoke({ revision: snapshot.revision, exchange });
  assert(reply.ok, JSON.stringify(reply));
  assert.deepEqual(reply.value.changed, []);
  const { exchanged } = reply.value;
  assert(exchanged);
  assert.deepEqual(
    exchanged.map(({ id }) => id),
    exchange,
  );
  for (const {
    results: [reading],
  } of exchanged) {
    assert(reading.saved);
    assert.deepEqual(reading.saved, reading.proposed);
  }
  const [failure] = failuresOf(reply.value);
  assert.equal(failure.savedHash, failure.proposedHash);
  assert.equal(failure.renewal, false);
  assert.equal(row(failure, "Existing GP-26Q4 approval").proposed, "Current");
});

test("the exchange resolver refuses invalid, stale and unauthorized pairs", async () => {
  const app = resolverFixture();
  const revision = app.snapshot.revision;
  const first = "GP-BAL01-03";
  for (const exchange of [
    [first],
    [first, first],
    [first, 20],
    [first, "missing"],
    [first, "GP-BAL01-01"],
    [first, "GP-BAL01-PRE-01"],
    [first, "GP-BAL03-01"],
    [first, "GP-BAL01-20", "GP-BAL01-14"],
  ]) {
    const reply = await app.invoke({ revision, exchange });
    assert(!reply.ok);
    assert.match(reply.error, /exchange|different lots/i);
  }
  const exchange = [first, "GP-BAL01-20"];
  assert.equal(
    (
      await app.invoke({
        revision,
        exchange,
        rows: swapped(app.snapshot, first, exchange[1]),
      })
    ).ok,
    false,
  );
  assert.deepEqual(await app.invoke({ revision: "b".repeat(64), exchange }), {
    ok: false,
    error: "The lab changed. Reload before previewing the amendment.",
  });
  app.deny();
  assert.deepEqual(await app.invoke({ revision, exchange }), {
    ok: false,
    error: "The requested evidence is unavailable.",
  });
});

test("amendment callers receive the same visible evidence without an orphaned hold's source or status", async () => {
  const app = resolverFixture();
  const payload = {
    revision: app.snapshot.revision,
    rows: swapped(app.snapshot, "GP-BAL01-03", "GP-BAL01-20"),
  };
  const readable = await app.invoke(payload);
  assert(readable.ok);
  assert.deepEqual(
    await app.invoke(payload, undefined, "assigning-reader"),
    readable,
  );

  app.orphanHold("99998");
  const orphaned = await app.invoke(payload);
  assert(orphaned.ok);
  assert.deepEqual(
    await app.invoke(payload, undefined, "assigning-reader"),
    orphaned,
  );
  app.clearHold();
  assert.deepEqual(orphaned, await app.invoke(payload));

  const denial = { ok: false, error: "The requested evidence is unavailable." };
  const reads = app.calls.length;
  for (const accountId of [null, "   "]) {
    const reply = await app.invoke(payload, undefined, accountId);
    assert.equal(app.calls.length, reads);
    assert.deepEqual(reply, denial);
  }

  app.deny();
  assert.deepEqual(
    await app.invoke(payload, undefined, "unprivileged-reader"),
    denial,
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

for (const mode of ["import", "exchange"] as const) {
  test(`a fictional approval requires its Jira source sample label in the ${mode} preview`, async () => {
    const snapshot = v3Snapshot();
    const holds = approvedQ4(snapshot);
    holds.get(lotIssue(snapshot, FIXTURE_HOLD_LOT))!.hold!.by = FIXTURE_HOLDER;
    const app = resolverFixture(snapshot, holds);
    const payload = {
      revision: snapshot.revision,
      ...(mode === "import"
        ? { rows: [snapshot.lab.measurements[0]] }
        : { exchange: ["GP-BAL01-03", "GP-BAL01-20"] }),
    };
    const initial = await app.invoke(payload);
    assert(initial.ok);
    assert.equal(
      row(failuresOf(initial.value)[0], "Existing GP-26Q4 approval").saved,
      "Current",
    );
    app.removeSourceLabel();
    const reply = await app.invoke(payload);
    assert(reply.ok);
    const [failure] = failuresOf(reply.value);
    const approval = row(failure, "Existing GP-26Q4 approval");
    assert.equal(approval.saved, "Requires renewed review");
    assert.equal(approval.proposed, "Requires renewed review");
    assert.equal(failure.renewal, false);
  });
}

test("matching the signed revision cannot make non-fixture proposed evidence fictionally approved", async () => {
  const snapshot = v3Snapshot();
  const amended = structuredClone(snapshot);
  const changed = amended.lab.measurements.find((entry) => entry.id === "GP-BAL01-03")!;
  changed.value += 1;
  amended.revision = snapshotRevision(amended);
  const holds = approvedQ4(amended);
  const hold = holds.get(lotIssue(amended, FIXTURE_HOLD_LOT))!.hold!;
  hold.by = FIXTURE_HOLDER;
  const app = resolverFixture(snapshot, holds);
  const reply = await app.invoke({ revision: snapshot.revision, rows: [changed] });
  assert(reply.ok);
  const [failure] = failuresOf(reply.value);
  assert.equal(failure.proposedHash, hold.hash);
  assert.equal(row(failure, "Existing GP-26Q4 approval").proposed, "Requires renewed review");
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
    { principal: { accountId: "ordinary-reader" } },
  )) as { ok: boolean };
  assert.equal(reply.ok, true);
});

test("compareAmendment reports stale/active approval state for secondary additionalHolds", () => {
  const base = v3Snapshot();
  const first = base.records.find(({ issueId }) => issueId === base.failures[0].issueId)!;
  const second = structuredClone(first);
  assert(second.record.kind === "calibration");
  second.issueId = "29999";
  second.issueKey = "LAB-X";
  second.record.data.id = "CAL-SECOND";
  const unrevised = {
    ...base,
    records: [...base.records, second],
    lab: { ...base.lab, calibrations: [...base.lab.calibrations, second.record.data] },
    failures: [...base.failures, { id: "CAL-SECOND", issueId: second.issueId! }],
  };
  const snapshot: LabSnapshot = { ...unrevised, revision: snapshotRevision(unrevised) };
  const firstReport = reportForCalibration(snapshot.lab, snapshot.lab.calibrations.find(({ id }) => id === V3.failureId)!, "step");
  const secondReport = reportForCalibration(snapshot.lab, second.record.data, "step");
  const lotId = lotIssue(snapshot, "GP-26Q4");
  const hold = (calibrationIssueId: string, hash: string, generation: string) => ({
    calibrationIssueId,
    hash,
    revision: snapshot.revision,
    calculationSemanticsVersion: firstReport.calculationSemanticsVersion,
    generation,
    by: "person-a",
    signer: "person-b",
    ready: true,
  });
  const state: ContainmentRecord = {
    version: 1,
    lotId: "GP-26Q4",
    lotIssueId: lotId,
    hold: hold(first.issueId!, firstReport.hash, "g1"),
    additionalHolds: [hold(second.issueId!, secondReport.hash, "g2")],
  };
  const holds = new Map([[lotId, state]]);
  const lotRecord = snapshot.records.find(({ issueId }) => issueId === lotId)!.record;
  const issues = new Map<string, JiraIssue>([[lotId, {
    id: lotId,
    key: "LAB-LOT",
    fields: { project: { id: SETTINGS.projectId }, status: { name: "Held" }, labels: [SAMPLE_LABEL, HELD_LABEL], issuelinks: [] },
    properties: { asfound: lotRecord, "asfound-containment": mirror(state, `/browse/${first.issueKey}`) },
  }]]);
  const rows = swapped(snapshot, "GP-BAL01-03", "GP-BAL01-20");
  const secondFailure = () =>
    failuresOf(compareAmendment(snapshot, rows, holds, issues)).find(({ failureId }) => failureId === "CAL-SECOND")!;
  // The secondary cause is approved on the saved evidence and expires on the proposal.
  assert.deepEqual(row(secondFailure(), "Existing GP-26Q4 approval"), {
    kind: "approval",
    label: "Existing GP-26Q4 approval",
    saved: "Current",
    proposed: "Requires renewed review",
    changed: true,
  });
  assert.equal(secondFailure().renewal, true);
  // A secondary hold bound to older evidence is not current.
  state.additionalHolds![0].revision = "b".repeat(64);
  assert.equal(row(secondFailure(), "Existing GP-26Q4 approval").saved, "Requires renewed review");
  state.additionalHolds![0].revision = snapshot.revision;
  // An unsigned secondary hold awaits approval.
  delete state.additionalHolds![0].signer;
  assert.equal(row(secondFailure(), "GP-26Q4 approval status").saved, "Held, awaiting approval");
  state.additionalHolds![0].signer = "person-b";
  // A secondary source that no longer fails is listed alongside a matched primary.
  const passedUnrevised = { ...snapshot, failures: snapshot.failures.slice(0, 1) };
  const passed: LabSnapshot = { ...passedUnrevised, revision: snapshotRevision(passedUnrevised) };
  assert.deepEqual(compareAmendment(passed, rows, holds, issues).unmatchedApprovals, [{
    kind: "approval",
    label: `Existing GP-26Q4 approval (${second.issueKey})`,
    saved: "Requires renewed review",
    proposed: "Requires renewed review",
    changed: false,
  }]);
});
