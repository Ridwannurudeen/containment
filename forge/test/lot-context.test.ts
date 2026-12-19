import assert from "node:assert/strict";
import { test } from "node:test";
import { CALCULATION_SEMANTICS_VERSION } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import {
  mirror,
  HELD_LABEL,
  type ContainmentRecord,
} from "../src/containment.ts";
import { Jira, SAMPLE_LABEL, type JiraIssue } from "../src/jira.ts";
import { EvidenceUnavailable } from "../src/read-auth.ts";
import {
  LabService,
  sampleRecords,
  snapshotRevision,
  type EvidenceVisibility,
  type LabSnapshot,
} from "../src/service.ts";

function fixture() {
  const sample = SAMPLES["mass-v3"];
  const records = sampleRecords(sample).map((record, i) => ({
    record,
    issueId: String(10000 + i),
    issueKey: `LAB-${i + 1}`,
    ready: true,
  }));
  const lab = sample.lab();
  lab.calibrations = records.flatMap(({ record }) =>
    record.kind === "calibration" ? [record.data] : [],
  );
  const failure = records.find(
    ({ record }) => record.data.id === sample.failureId,
  )!;
  const snapshot: LabSnapshot = {
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      writeBack: "system",
      recordsMode: "jira",
    },
    records,
    lab,
    failures: [
      {
        id: sample.failureId,
        issueId: failure.issueId,
        issueKey: failure.issueKey,
      },
    ],
    revision: "",
  };
  snapshot.revision = snapshotRevision(snapshot);
  const issues = new Map<string, JiraIssue>(
    records.map((entry) => [
      entry.issueId,
      {
        id: entry.issueId,
        key: entry.issueKey,
        fields: {
          project: { id: "10000" },
          status: { name: "Held" },
          labels: [SAMPLE_LABEL],
          issuelinks: [],
        },
        properties: { asfound: entry.record },
      },
    ]),
  );
  const states = new Map<string, ContainmentRecord>();
  const db = {
    async getContainment(_site: string, id: string) {
      return structuredClone(states.get(id));
    },
  } as unknown as ConstructorParameters<typeof LabService>[0];
  const jira = new Jira(async (path) => {
    const id = /\/issue\/(\d+)/.exec(path)?.[1];
    const issue = id && issues.get(id);
    assert.ok(issue, path);
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify(issue);
      },
    };
  });
  const service = new LabService(db, jira);
  service.snapshot = async () => structuredClone(snapshot);
  const reads: string[] = [];
  const access: EvidenceVisibility = {
    issues,
    async readIssue(id) {
      reads.push(id);
      const issue = issues.get(id);
      if (!issue) throw new EvidenceUnavailable();
      return issue;
    },
    async verifySnapshot() {},
    jira,
  };
  const lot = records.find(
    ({ record }) => record.kind === "lot" && record.data.id === "GP-26Q4",
  )!;
  function approve() {
    const report = reportForCalibration(
      snapshot.lab,
      snapshot.lab.calibrations.find(({ id }) => id === sample.failureId)!,
      "step",
    );
    const state: ContainmentRecord = {
      version: 1,
      lotId: "GP-26Q4",
      lotIssueId: lot.issueId,
      hold: {
        calibrationIssueId: failure.issueId,
        calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
        hash: report.hash,
        revision: snapshot.revision,
        generation: "hold-1",
        by: "holder",
        signer: "reviewer",
        ready: true,
      },
    };
    states.set(lot.issueId, state);
    const issue = issues.get(lot.issueId)!;
    issue.fields.labels.push(HELD_LABEL);
    issue.properties!["asfound-containment"] = mirror(
      state,
      `/browse/${failure.issueKey}`,
    );
  }
  return {
    service,
    snapshot,
    states,
    issues,
    access,
    reads,
    failure,
    lot,
    approve,
  };
}

test("lot panel explains its saved-policy readings and source calibration", async () => {
  const f = fixture();
  const panel = await f.service.panel("site", f.lot.issueId, f.access);
  assert.equal(panel.report, null);
  assert.equal(panel.lotContext?.lotId, "GP-26Q4");
  assert.equal(panel.lotContext?.sources.length, 1);
  assert.equal(panel.lotContext?.sources[0].issueKey, f.failure.issueKey);
  assert.equal(panel.lotContext?.sources[0].readings.length, 7);
  assert.ok(
    panel.lotContext?.sources[0].readings.every(({ lot }) => lot === "GP-26Q4"),
  );
  assert.equal(panel.lotContext?.approval, "none");
});

test("lot panel distinguishes current approval, changed evidence and a damaged held marker", async () => {
  const f = fixture();
  f.approve();
  assert.equal(
    (await f.service.panel("site", f.lot.issueId, f.access)).lotContext
      ?.approval,
    "current",
  );
  f.snapshot.lab.measurements[0].value += 1;
  f.snapshot.revision = snapshotRevision(f.snapshot);
  const changed = (await f.service.panel("site", f.lot.issueId, f.access))
    .lotContext;
  assert.equal(changed?.approval, "stale");
  assert.equal(changed?.holdRenewalAvailable, true);
  assert.deepEqual(changed?.changes, [
    "The saved-policy look-back changed.",
    "The notebook records or settings changed.",
  ]);
  f.approve();
  f.issues.get(f.lot.issueId)!.fields.labels = [SAMPLE_LABEL];
  assert.equal(
    (await f.service.panel("site", f.lot.issueId, f.access)).lotContext
      ?.approval,
    "repair",
  );
});

test("lot panel validates a renewed marker against the mapped key and links to the live source key", async () => {
  const f = fixture();
  const source = f.issues.get(f.failure.issueId)!;
  source.key = "RENAMED-17";
  f.snapshot.failures[0].issueKey = source.key;
  f.snapshot.revision = snapshotRevision(f.snapshot);
  f.approve();

  const lot = (await f.service.panel("site", f.lot.issueId, f.access)).lotContext;
  assert.equal(lot?.approval, "current");
  assert.equal(lot?.sources[0].approvedSource, true);
  assert.equal(lot?.sources[0].issueId, f.failure.issueId);
  assert.equal(lot?.sources[0].issueKey, "RENAMED-17");
});

for (const version of [1, undefined]) {
  test(`lot panel expires a signed version ${version ?? "unversioned"} hold even with matching evidence`, async () => {
    const f = fixture();
    f.approve();
    const state = f.states.get(f.lot.issueId)!;
    if (version === undefined) delete state.hold!.calculationSemanticsVersion;
    else state.hold!.calculationSemanticsVersion = version;
    const upgrade = "Calculation semantics changed from version 1 to version 2. Review the recalculated evidence.";
    for (const changed of [false, true]) {
      if (changed) {
        f.snapshot.lab.measurements[0].value += 1;
        f.snapshot.revision = snapshotRevision(f.snapshot);
      }
      const { lotContext } = await f.service.panel("site", f.lot.issueId, f.access);
      assert.equal(lotContext?.approval, "stale");
      assert.equal(lotContext?.sources[0].approvedSource, false);
      assert.equal(lotContext?.holdRenewalAvailable, true);
      assert.deepEqual(lotContext?.changes, changed
        ? [upgrade, "The saved-policy look-back changed.", "The notebook records or settings changed."]
        : [upgrade]);
    }
  });
}

test("an interrupted approval belongs to its reviewer even before Jira confirms the updated marker", async () => {
  const f = fixture();
  f.approve();
  const state = f.states.get(f.lot.issueId)!;
  const issue = f.issues.get(f.lot.issueId)!;
  state.hold!.ready = false;
  issue.properties!["asfound-containment"] = {};
  const reviewer = await f.service.panel("site", f.lot.issueId, {
    ...f.access,
    actor: "reviewer",
  });
  const other = await f.service.panel("site", f.lot.issueId, {
    ...f.access,
    actor: "other",
  });
  assert.equal(reviewer.lotContext?.approval, "resume-approval");
  assert.equal(other.lotContext?.approval, "approval-interrupted");
  assert.equal(reviewer.lotContext?.sources[0].approvedSource, false);
  assert.equal(other.lotContext?.sources[0].approvedSource, false);
  issue.fields.labels = [SAMPLE_LABEL];
  assert.equal((await f.service.panel("site", f.lot.issueId, {
    ...f.access,
    actor: "reviewer",
  })).lotContext?.approval, "repair");
});

test("lot panel preserves the authorized held source after it stops failing", async () => {
  const f = fixture();
  f.approve();
  f.snapshot.failures = [];
  f.snapshot.revision = snapshotRevision(f.snapshot);
  const lot = (await f.service.panel("site", f.lot.issueId, f.access))
    .lotContext;
  assert.equal(lot?.sources[0].issueKey, f.failure.issueKey);
  assert.equal(lot?.sources[0].readings.length, 0);
  assert.equal(lot?.approval, "stale");
  assert.equal(lot?.holdRenewalAvailable, false);
  const readIssue = f.access.readIssue;
  f.reads.length = 0;
  f.access.readIssue = async (id) => {
    if (id === f.failure.issueId) {
      f.reads.push(id);
      throw new EvidenceUnavailable();
    }
    return readIssue(id);
  };
  await assert.rejects(
    f.service.panel("site", f.lot.issueId, f.access),
    /requested evidence is unavailable/,
  );
  assert.deepEqual(f.reads, [f.lot.issueId, f.failure.issueId]);
});

test("lot panel cannot renew a hold when its source still fails but the lot leaves its report", async () => {
  const f = fixture();
  f.approve();
  f.snapshot.lab.measurements = f.snapshot.lab.measurements.filter(({ lot }) => lot !== "GP-26Q4");
  f.snapshot.revision = snapshotRevision(f.snapshot);

  const lot = (await f.service.panel("site", f.lot.issueId, f.access)).lotContext;
  assert.equal(lot?.approval, "stale");
  assert.equal(lot?.holdRenewalAvailable, false);
  assert.equal(lot?.sources[0].issueKey, f.failure.issueKey);
  assert.equal(lot?.sources[0].readings.length, 0);
});

test("lot panel requires repair when the native lot identity changes despite a current human approval", async () => {
  const f = fixture();
  f.approve();
  f.issues.get(f.lot.issueId)!.fields.labels = [HELD_LABEL];
  const lot = (await f.service.panel("site", f.lot.issueId, f.access)).lotContext;
  assert.equal(lot?.approval, "repair");
  assert.equal(lot?.sources[0].approvedSource, false);
});

test("lot panel requires repair when a held marker has no saved hold", async () => {
  const f = fixture();
  f.approve();
  f.states.clear();
  const lot = (await f.service.panel("site", f.lot.issueId, f.access)).lotContext;
  assert.equal(lot?.approval, "repair");
});

test("lot panel requires repair when a hold is signed by the person who placed it", async () => {
  const f = fixture();
  f.approve();
  const state = f.states.get(f.lot.issueId)!;
  state.hold!.signer = state.hold!.by;
  f.issues.get(f.lot.issueId)!.properties!["asfound-containment"] = mirror(
    state,
    `/browse/${f.failure.issueKey}`,
  );
  for (const actor of ["holder", "reviewer", "other"]) {
    const lot = (await f.service.panel("site", f.lot.issueId, { ...f.access, actor })).lotContext;
    assert.equal(lot?.approval, "repair", actor);
    assert.equal(lot?.sources[0].approval, "repair", actor);
    assert.equal(lot?.sources[0].approvedSource, false, actor);
    assert.equal(lot?.sources[0].maySign, undefined, actor);
    assert.equal(lot?.sources[0].signReason, undefined, actor);
    assert.equal(lot?.releaseBlocked, true, actor);
  }
});

test("lot panel refuses a snapshot whose caller visibility cannot be verified", async () => {
  const f = fixture();
  f.access.verifySnapshot = async () => {
    throw new EvidenceUnavailable();
  };
  await assert.rejects(
    f.service.panel("site", f.lot.issueId, f.access),
    /requested evidence is unavailable/,
  );
});

test("lot panel lists each blocking calibration and scopes the approval to its source", async () => {
  const f = fixture();
  const original = f.snapshot.lab.calibrations.find(
    ({ id }) => id === SAMPLES["mass-v3"].failureId,
  )!;
  const calibration = {
    ...original,
    id: "SECOND-FAILURE",
    asFound: original.asFound + 1,
  };
  f.snapshot.lab.calibrations.push(calibration);
  const record = {
    version: 1 as const,
    kind: "calibration" as const,
    sample: true as const,
    data: calibration,
  };
  f.snapshot.records.push({
    record,
    issueId: "20000",
    issueKey: "LAB-SECOND",
    ready: true,
  });
  f.snapshot.failures.push({
    id: calibration.id,
    issueId: "20000",
    issueKey: "LAB-SECOND",
  });
  f.issues.set("20000", {
    id: "20000",
    key: "LAB-SECOND",
    fields: {
      project: { id: "10000" },
      status: { name: "Failed" },
      labels: [SAMPLE_LABEL],
      issuelinks: [],
    },
    properties: { asfound: record },
  });
  f.snapshot.revision = snapshotRevision(f.snapshot);
  f.approve();
  const lot = (await f.service.panel("site", f.lot.issueId, f.access))
    .lotContext;
  assert.equal(lot?.sources.length, 2);
  assert.equal(
    lot?.sources.filter(({ approvedSource }) => approvedSource).length,
    1,
  );
  assert.ok(lot?.sources.every(({ readings }) => readings.length > 0));
});

test("lot panel rejects a historical hold source outside the authorized project", async () => {
  const f = fixture();
  f.approve();
  f.snapshot.failures = [];
  f.issues.get(f.failure.issueId)!.fields.project.id = "99999";
  await assert.rejects(
    f.service.panel("site", f.lot.issueId, f.access),
    /requested evidence is unavailable/,
  );
});

test("lot panel requires repair for a fictional holder outside the recognized fixture evidence", async () => {
  const f = fixture();
  f.snapshot.lab.measurements[0].value += 10;
  f.snapshot.revision = snapshotRevision(f.snapshot);
  f.approve();
  const state = f.states.get(f.lot.issueId)!;
  state.hold!.by = "asfound-fixture-technician";
  f.issues.get(f.lot.issueId)!.properties!["asfound-containment"] = mirror(
    state,
    `/browse/${f.failure.issueKey}`,
  );
  const lot = (await f.service.panel("site", f.lot.issueId, f.access))
    .lotContext;
  assert.equal(lot?.approval, "repair");
  assert.equal(lot?.sources[0].approvedSource, false);
});

test("lot panel requires the fictional hold source to retain its sample marker", async () => {
  const f = fixture();
  f.approve();
  const state = f.states.get(f.lot.issueId)!;
  state.hold!.by = "asfound-fixture-technician";
  f.issues.get(f.lot.issueId)!.properties!["asfound-containment"] = mirror(
    state,
    `/browse/${f.failure.issueKey}`,
  );
  f.issues.get(f.failure.issueId)!.fields.labels = [];
  const lot = (await f.service.panel("site", f.lot.issueId, f.access))
    .lotContext;
  assert.equal(lot?.approval, "repair");
});
