import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentActions } from "../src/actions.ts";
import {
  evidenceLinkOf,
  FIXTURE_HOLDER,
  HELD_LABEL,
  mirror,
  type ContainmentRecord,
} from "../src/containment.ts";
import { reportForCalibration } from "../src/core.ts";
import {
  Database,
  type MappedRecord,
  type SqlAdapter,
} from "../src/database.ts";
import { Jira, SAMPLE_LABEL, type JiraIssue } from "../src/jira.ts";
import { readOnlyJira } from "../src/mcp.ts";
import {
  LEGACY_RELEASE_STATUS,
  parseSettings,
  releaseStatusesOf,
  type SiteSettings,
} from "../src/records.ts";
import { LabService } from "../src/service.ts";
import {
  CALCULATION_SEMANTICS_VERSION,
  type Calibration,
  type Instrument,
  type Measurement,
} from "../../shared/engine.ts";
import type { Lot } from "../src/records.ts";

const SITE = "fictional-site";

function makeFixture(settingsOverrides: Partial<SiteSettings> = {}) {
  const settings: SiteSettings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10003",
    policy: "step",
    writeBack: "none",
    recordsMode: "jira",
    releaseStatus: "Released",
    ...settingsOverrides,
  };

  const inst1: Instrument = {
    id: "BAL-01",
    kind: "instrument",
    unit: "mg",
    resolution: 0.1,
  };
  const inst2: Instrument = {
    id: "REF-01",
    kind: "instrument",
    unit: "mg",
  };
  const cal1: Calibration = {
    id: "CAL-FAIL-1",
    instrumentId: "BAL-01",
    at: "2026-08-01T00:00:00.000Z",
    link: "offset",
    result: "fail",
    asFound: 8,
    asFoundU: 0.5,
    k: 2,
    adjusted: false,
    validUntil: "2027-08-01T00:00:00.000Z",
  };
  const cal2: Calibration = {
    id: "CAL-FAIL-2",
    instrumentId: "REF-01",
    at: "2026-08-02T00:00:00.000Z",
    link: "offset",
    result: "fail",
    asFound: 8,
    asFoundU: 0.5,
    k: 2,
    adjusted: false,
    validUntil: "2027-08-02T00:00:00.000Z",
  };
  const lot1: Lot = {
    id: "LOT-1",
    customer: "Customer A",
    shipped: false,
    instrumentIds: ["BAL-01", "REF-01"],
    specifications: [
      {
        instrumentId: "BAL-01",
        lower: 95,
        upper: 105,
        U: 2,
        k: 2,
        decisionRule: { kind: "guarded", guardBand: 1 },
      },
      {
        instrumentId: "REF-01",
        lower: 95,
        upper: 105,
        U: 1,
        k: 2,
        decisionRule: { kind: "simple" },
      },
    ],
  };
  const measurements: Measurement[] = [
    {
      id: "M-1",
      instrumentId: "BAL-01",
      at: "2026-08-10T00:00:00.000Z",
      value: 100,
      lower: 95,
      upper: 105,
      U: 2,
      k: 2,
      decisionRule: { kind: "guarded", guardBand: 1 },
      lot: "LOT-1",
      customer: "Customer A",
      shipped: false,
    },
    {
      id: "M-2",
      instrumentId: "REF-01",
      at: "2026-08-10T00:00:00.000Z",
      value: 100,
      lower: 95,
      upper: 105,
      U: 1,
      k: 2,
      decisionRule: { kind: "simple" },
      lot: "LOT-1",
      customer: "Customer A",
      shipped: false,
    },
  ];

  const records: MappedRecord[] = [
    { record: { version: 1, kind: "instrument", sample: true, data: inst1 }, issueId: "101", issueKey: "LAB-1", ready: true },
    { record: { version: 1, kind: "instrument", sample: true, data: inst2 }, issueId: "102", issueKey: "LAB-2", ready: true },
    { record: { version: 1, kind: "calibration", sample: true, data: cal1 }, issueId: "201", issueKey: "LAB-3", ready: true },
    { record: { version: 1, kind: "calibration", sample: true, data: cal2 }, issueId: "202", issueKey: "LAB-4", ready: true },
    { record: { version: 1, kind: "lot", sample: true, data: lot1 }, issueId: "301", issueKey: "LAB-5", ready: true },
  ];

  const items = new Map<string, JiraIssue>();
  for (const entry of records) {
    items.set(entry.issueId!, {
      id: entry.issueId!,
      key: entry.issueKey!,
      fields: {
        summary: entry.record.data.id,
        status: { name: "Done" },
        labels: [SAMPLE_LABEL],
        project: { id: settings.projectId },
        issuelinks: [],
      },
      properties: { asfound: structuredClone(entry.record) },
    });
  }
  items.get("201")!.fields.issuelinks.push({ type: { id: settings.linkTypeId }, outwardIssue: { id: "101" } });
  items.get("202")!.fields.issuelinks.push({ type: { id: settings.linkTypeId }, outwardIssue: { id: "102" } });
  items.get("301")!.fields.issuelinks.push(
    { type: { id: settings.linkTypeId }, outwardIssue: { id: "101" } },
    { type: { id: settings.linkTypeId }, outwardIssue: { id: "102" } },
  );

  const containment = new Map<string, ContainmentRecord>();
  const adapter: SqlAdapter = {
    async migrate() {
      return 0;
    },
    async execute(statement, parameters = []) {
      if (statement.includes("FROM asfound_schema"))
        return { rows: [{ version: parameters[0] }] };
      if (statement === "SELECT name FROM __migrations") return { rows: [] };
      if (statement.includes("settings_json"))
        return { rows: [{ settings_json: JSON.stringify(settings) }] };
      if (statement.includes("SELECT resetting"))
        return { rows: [{ resetting: false }] };
      if (statement.includes("FROM asfound_records"))
        return {
          rows: records.map((entry) => ({
            record_json: JSON.stringify(entry.record),
            issue_id: entry.issueId ?? null,
            issue_key: entry.issueKey ?? null,
            ready: entry.ready,
          })),
        };
      if (statement.includes("FROM asfound_measurements"))
        return {
          rows: measurements.map((row) => ({ row_json: JSON.stringify(row) })),
        };
      if (statement.includes("FROM asfound_checks")) return { rows: [] };
      if (statement.includes("FROM asfound_containment")) {
        const state = containment.get(String(parameters[1]));
        return { rows: state ? [{ state_json: JSON.stringify(state) }] : [] };
      }
      throw new Error(`Unexpected SQL: ${statement}`);
    },
  };

  const db = new Database(adapter).readOnly();
  const user = new Jira(
    readOnlyJira(async (path) => {
      const response = (status: number, value: unknown) => ({
        status,
        ok: status === 200,
        async text() {
          return JSON.stringify(value);
        },
      });
      if (path.startsWith("/rest/api/3/mypermissions?"))
        return response(200, {
          permissions: { BROWSE_PROJECTS: { havePermission: true } },
        });
      const id = /^\/rest\/api\/3\/issue\/([^?]+)/.exec(path)?.[1];
      if (!id) return response(404, {});
      const byId = items.get(id);
      if (byId) return response(200, byId);
      const byKey = [...items.values()].find(
        (issue) => issue.key.toUpperCase() === id.toUpperCase(),
      );
      return byKey ? response(200, byKey) : response(404, {});
    }),
  );
  const customSample = {
    name: "Two-failure test lab",
    lab: () => ({
      instruments: [inst1, inst2],
      calibrations: [cal1, cal2],
      measurements,
      checks: [],
    }),
    failure: {
      instrumentId: "BAL-01",
      at: "2026-08-01T00:00:00.000Z",
      asFound: 4,
      asFoundU: 0.5,
      k: 2,
      dateSource: "test",
    },
    failureId: "CAL-FAIL-1",
    failureLink: "offset" as const,
    events: [],
  };
  const service = new LabService(db, user, customSample);
  const actions = createAgentActions({
    db,
    user,
    service,
    now: () => "2026-08-15T00:00:00.000Z",
  });
  return { actions, service, items, containment, records, measurements };
}

test("parseSettings and releaseStatusesOf support additionalReleaseStatuses, approverGroup, and refusalStatuses backward-compatibly", () => {
  const legacy = parseSettings({
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10003",
    policy: "step",
    writeBack: "none",
    recordsMode: "jira",
  });
  assert.deepEqual(releaseStatusesOf(legacy), [LEGACY_RELEASE_STATUS]);
  assert.equal(legacy.additionalReleaseStatuses, undefined);
  assert.equal(legacy.approverGroup, undefined);
  assert.equal(legacy.refusalStatuses, undefined);
  assert.equal(legacy.releaseStatusIds, undefined);

  const extended = parseSettings({
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10003",
    policy: "step",
    writeBack: "none",
    recordsMode: "jira",
    releaseStatus: "Released",
    additionalReleaseStatuses: [" Shipped ", "released", "QA Sign-Off"],
    releaseStatusIds: [" 10001 ", "2", "10001"],
    approverGroup: " qa-approvers ",
    refusalStatuses: [" Quarantined ", "Under Investigation"],
  });
  assert.deepEqual(releaseStatusesOf(extended), [
    "Released",
    "Shipped",
    "QA Sign-Off",
  ]);
  assert.deepEqual(extended.releaseStatusIds, ["10001", "2"]);
  assert.equal(extended.approverGroup, "qa-approvers");
  assert.deepEqual(extended.refusalStatuses, [
    "Quarantined",
    "Under Investigation",
  ]);
});

test("explain_verdict checks additionalHolds and never reports current while a second failed standard lacks current approval", async () => {
  const { actions, service, items, containment } = makeFixture();
  const snapshot = await service.readSnapshot(SITE);
  const run1 = (await actions("run_lookback", { issueId: "LAB-3" }, SITE)) as {
    continuationHash: string;
    report: { hash: string };
  };
  const run2 = (await actions("run_lookback", { issueId: "LAB-4" }, SITE)) as {
    continuationHash: string;
    report: { hash: string };
  };

  // Case A: primary hold is current, secondary hold in additionalHolds is unsigned (awaiting).
  const stateA: ContainmentRecord = {
    version: 1,
    lotId: "LOT-1",
    lotIssueId: "301",
    hold: {
      calibrationIssueId: "201",
      hash: run1.report.hash,
      revision: snapshot.revision,
      generation: "g1",
      by: "holder-1",
      signer: "signer-1",
      ready: true,
      calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
    },
    additionalHolds: [
      {
        calibrationIssueId: "202",
        hash: run2.report.hash,
        revision: snapshot.revision,
        generation: "g2",
        by: "holder-1",
        ready: true,
        calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
      },
    ],
  };
  containment.set("301", stateA);
  const lotIssue = items.get("301")!;
  lotIssue.fields.labels.push(HELD_LABEL);
  lotIssue.properties!["asfound-containment"] = mirror(stateA, evidenceLinkOf("LAB-3"));

  const explain1A = (await actions(
    "explain_verdict",
    { issueId: "LAB-3", hash: run1.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as { release: { approvalState: string } };
  assert.equal(explain1A.release.approvalState, "awaiting");

  // Case B: both primary and secondary holds are current; explaining LAB-4 must return "current" (not "different-source").
  const stateB: ContainmentRecord = {
    ...stateA,
    additionalHolds: [
      {
        calibrationIssueId: "202",
        hash: run2.report.hash,
        revision: snapshot.revision,
        generation: "g2",
        by: "holder-1",
        signer: "signer-1",
        ready: true,
        calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
      },
    ],
  };
  containment.set("301", stateB);
  const explain2B = (await actions(
    "explain_verdict",
    { issueId: "LAB-4", hash: run2.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as { release: { approvalState: string } };
  assert.equal(explain2B.release.approvalState, "current");

  // Case C: primary hold is current, CAL-FAIL-2 flags LOT-1, but additionalHolds is empty.
  const stateC: ContainmentRecord = {
    ...stateA,
    additionalHolds: undefined,
  };
  containment.set("301", stateC);
  const explain1C = (await actions(
    "explain_verdict",
    { issueId: "LAB-3", hash: run1.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as { release: { approvalState: string } };
  assert.equal(explain1C.release.approvalState, "awaiting");

  // Case D: secondary hold has a stale hash (signed -> expired, unsigned -> stale-hold).
  containment.set("301", {
    ...stateA,
    additionalHolds: [
      {
        ...stateB.additionalHolds![0],
        hash: "0".repeat(64),
      },
    ],
  });
  const explain1D = (await actions(
    "explain_verdict",
    { issueId: "LAB-3", hash: run1.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as { release: { approvalState: string } };
  assert.equal(explain1D.release.approvalState, "expired");

  containment.set("301", {
    ...stateA,
    additionalHolds: [
      {
        ...stateA.additionalHolds![0],
        hash: "0".repeat(64),
      },
    ],
  });
  const explain1D2 = (await actions(
    "explain_verdict",
    { issueId: "LAB-3", hash: run1.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as { release: { approvalState: string } };
  assert.equal(explain1D2.release.approvalState, "stale-hold");

  // Case E: single-cause different-source keeps sqlHoldRecorded true and fictionalHolder from primary hold.
  const stateE: ContainmentRecord = {
    version: 1,
    lotId: "LOT-1",
    lotIssueId: "301",
    hold: {
      calibrationIssueId: "202",
      hash: run2.report.hash,
      revision: snapshot.revision,
      generation: "g2",
      by: "holder-1",
      signer: "signer-1",
      ready: true,
      calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
    },
  };
  containment.set("301", stateE);
  lotIssue.properties!["asfound-containment"] = mirror(stateE, evidenceLinkOf("LAB-4"));
  const explain1E = (await actions(
    "explain_verdict",
    { issueId: "LAB-3", hash: run1.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as {
    release: {
      held: boolean;
      sqlHoldRecorded: boolean;
      fictionalHolder: boolean;
      approvalState: string;
    };
  };
  assert.equal(explain1E.release.held, true);
  assert.equal(explain1E.release.sqlHoldRecorded, true);
  assert.equal(explain1E.release.fictionalHolder, false);
  assert.equal(explain1E.release.approvalState, "different-source");

  // Case F: single-cause different-source with fixture holder reports fictionalHolder true.
  const stateF: ContainmentRecord = {
    ...stateE,
    hold: { ...stateE.hold!, by: FIXTURE_HOLDER },
  };
  containment.set("301", stateF);
  lotIssue.properties!["asfound-containment"] = mirror(stateF, evidenceLinkOf("LAB-4"));
  const explain1F = (await actions(
    "explain_verdict",
    { issueId: "LAB-3", hash: run1.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as {
    release: {
      held: boolean;
      sqlHoldRecorded: boolean;
      fictionalHolder: boolean;
      approvalState: string;
    };
  };
  assert.equal(explain1F.release.held, true);
  assert.equal(explain1F.release.sqlHoldRecorded, true);
  assert.equal(explain1F.release.fictionalHolder, true);
  assert.equal(explain1F.release.approvalState, "different-source");

  // Case G: state.hold absent with additionalHolds present fails closed as repair with sqlHoldRecorded true.
  containment.set("301", {
    version: 1,
    lotId: "LOT-1",
    lotIssueId: "301",
    additionalHolds: [stateB.additionalHolds![0]],
  });
  lotIssue.properties!["asfound-containment"] = mirror(stateA, evidenceLinkOf("LAB-3"));
  const explain1G = (await actions(
    "explain_verdict",
    { issueId: "LAB-3", hash: run1.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as {
    release: {
      held: boolean;
      sqlHoldRecorded: boolean;
      approvalState: string;
    };
  };
  assert.equal(explain1G.release.held, true);
  assert.equal(explain1G.release.sqlHoldRecorded, true);
  assert.equal(explain1G.release.approvalState, "repair");

  // Case H: fixture holder in additionalHolds is refused as repair (mirror-image parity).
  containment.set("301", {
    ...stateA,
    additionalHolds: [
      {
        ...stateB.additionalHolds![0],
        by: FIXTURE_HOLDER,
      },
    ],
  });
  const explain2H = (await actions(
    "explain_verdict",
    { issueId: "LAB-4", hash: run2.continuationHash, lotId: "LOT-1" },
    SITE,
  )) as { release: { approvalState: string } };
  assert.equal(explain2H.release.approvalState, "repair");
});

test("check_fit_for_use refuses Out of Tolerance, Quarantined, Held, compound/token non-conforming statuses, and configured refusalStatuses, accepts healthy statuses without warning, and flags unknown statuses", async () => {
  const refusalStatuses = [
    "Out of Tolerance",
    "out-of-tolerance",
    "OOT",
    "Quarantined",
    "Held",
    "Failed Calibration",
    "OOT - Hold",
    "OOT_Hold",
    "Out of Calibration",
    "Non-conformance",
    "Nonconformance",
    "Out of Service",
    "Do Not Use",
    "On Hold",
    "Overdue",
    "Calibration Due",
    "Retired",
    "Damaged",
    "Defective",
    "Under Investigation",
    "Scrapped",
    "Lost",
    "Inactive",
  ];
  for (const statusName of refusalStatuses) {
    const { actions, items } = makeFixture();
    const calRecord = items.get("201")!.properties!.asfound as { data: Calibration };
    calRecord.data.result = "pass";
    items.get("101")!.fields.status.name = statusName;
    const fit = (await actions(
      "check_fit_for_use",
      { instrumentId: "BAL-01", at: "2026-08-15T00:00:00.000Z" },
      SITE,
    )) as { refused: boolean; reasons: string[]; statusWarning?: string };
    assert.equal(fit.refused, true, `Expected refusal for ${statusName}`);
    assert(fit.reasons.some((r) => r.includes(statusName)), `Missing reason for ${statusName}`);
    assert.equal(fit.statusWarning, undefined, `Unexpected warning for refused status ${statusName}`);
  }

  const configured = makeFixture({ refusalStatuses: ["Custom Lockout"] });
  const cfgCal = configured.items.get("201")!.properties!.asfound as { data: Calibration };
  cfgCal.data.result = "pass";
  configured.items.get("101")!.fields.status.name = "Custom Lockout";
  const configuredFit = (await configured.actions(
    "check_fit_for_use",
    { instrumentId: "BAL-01", at: "2026-08-15T00:00:00.000Z" },
    SITE,
  )) as { refused: boolean; reasons: string[]; statusWarning?: string };
  assert.equal(configuredFit.refused, true);
  assert(configuredFit.reasons.some((r) => r.includes("Custom Lockout")));
  assert.equal(configuredFit.statusWarning, undefined);

  const healthyStatuses = [
    "In Service",
    "Backlog",
    "In Calibration",
    "Calibrated",
    "Done",
    "In Tolerance",
    "Operational",
    "In Review",
    "Selected for Development",
  ];
  for (const statusName of healthyStatuses) {
    const healthy = makeFixture();
    const hCal = healthy.items.get("201")!.properties!.asfound as { data: Calibration };
    hCal.data.result = "pass";
    healthy.items.get("101")!.fields.status.name = statusName;
    healthy.items.get("201")!.fields.status.name = statusName;
    const fit = (await healthy.actions(
      "check_fit_for_use",
      { instrumentId: "BAL-01", at: "2026-08-15T00:00:00.000Z" },
      SITE,
    )) as { refused: boolean; statusWarning?: string; needsManualReview?: boolean };
    assert.equal(fit.refused, false, `Healthy status ${statusName} should not refuse`);
    assert.equal(fit.statusWarning, undefined, `Healthy status ${statusName} should not warn`);
    assert.equal(fit.needsManualReview, undefined, `Healthy status ${statusName} should not flag manual review`);
  }

  const unknown = makeFixture();
  const calRecord = unknown.items.get("201")!.properties!.asfound as {
    data: Calibration;
  };
  calRecord.data.result = "pass";
  unknown.items.get("101")!.fields.status.name = "Needs Metrology Review";
  const unknownFit = (await unknown.actions(
    "check_fit_for_use",
    { instrumentId: "BAL-01", at: "2026-08-15T00:00:00.000Z" },
    SITE,
  )) as { refused: boolean; statusWarning?: string; needsManualReview?: boolean };
  assert.equal(unknownFit.refused, false);
  assert.equal(unknownFit.needsManualReview, true);
  assert.match(unknownFit.statusWarning ?? "", /Needs Metrology Review/);
});

test("check_fit_for_use falls back to Jira lab for a colon-bearing instrument ID when no imported case matches", async () => {
  const { actions, items, records, measurements } = makeFixture();
  const inst = records[0].record.data as Instrument;
  inst.id = "case:BAL:01";
  (records[2].record.data as Calibration).instrumentId = "case:BAL:01";
  (records[2].record.data as Calibration).result = "pass";
  (records[4].record.data as Lot).instrumentIds = ["case:BAL:01", "REF-01"];
  (records[4].record.data as Lot).specifications[0].instrumentId = "case:BAL:01";
  measurements[0].instrumentId = "case:BAL:01";
  items.get("101")!.properties!.asfound = structuredClone(records[0].record);
  items.get("201")!.properties!.asfound = structuredClone(records[2].record);
  items.get("301")!.properties!.asfound = structuredClone(records[4].record);
  const fit = (await actions(
    "check_fit_for_use",
    { instrumentId: "case:BAL:01", at: "2026-08-15T00:00:00.000Z" },
    SITE,
  )) as { refused: boolean; instrumentId: string; source?: string };
  assert.equal(fit.instrumentId, "case:BAL:01");
  assert.equal(fit.source, undefined);
  assert.equal(fit.refused, false);
});

test("run_lookback and explain_verdict include non-mutating uncertaintyAdvisory when U' > guardBand or TUR < 4 and resolutionNote with U/k readability check", async () => {
  const { actions, service } = makeFixture();
  const snapshot = await service.readSnapshot(SITE);
  const expectedReport = reportForCalibration(
    snapshot.lab,
    snapshot.lab.calibrations.find((c) => c.id === "CAL-FAIL-1")!,
    snapshot.settings.policy,
  );
  const run = (await actions("run_lookback", { issueId: "LAB-3" }, SITE)) as {
    continuationHash: string;
    report: { hash: string; results: { measurementId: string }[] };
    uncertaintyAdvisory?: string;
    resolutionNote?: string;
  };
  assert.equal(run.report.hash, expectedReport.hash);
  assert.equal(
    run.uncertaintyAdvisory,
    "Verdicts compare bias-corrected values with the limits and any fixed release guard band w; combined uncertainty U′ exceeds the guard band or TUR < 4:1 for one or more readings.",
  );
  assert.equal(
    run.resolutionNote,
    "Instrument resolution is recorded metadata, not re-added to U′, to avoid double-counting readability already included in measurement U.",
  );

  const explain = (await actions(
    "explain_verdict",
    {
      issueId: "LAB-3",
      hash: run.continuationHash,
      measurementId: "M-1",
    },
    SITE,
  )) as {
    hash: string;
    uncertaintyAdvisory?: string;
    resolutionNote?: string;
  };
  assert.equal(explain.hash, expectedReport.hash);
  assert.equal(explain.uncertaintyAdvisory, run.uncertaintyAdvisory);
  assert.equal(explain.resolutionNote, run.resolutionNote);

  // Low-readability check compares standard uncertainty U/k (2/2 = 1) < 5/(2*sqrt(3)) = 1.443,
  // even though expanded U = 2 > 1.443.
  const lowRead = makeFixture();
  (lowRead.items.get("101")!.properties!.asfound as { data: Instrument }).data.resolution = 5;
  const lowRun = (await lowRead.actions("run_lookback", { issueId: "LAB-3" }, SITE)) as {
    resolutionNote?: string;
  };
  assert.match(lowRun.resolutionNote ?? "", /U\/k below resolution\/\(2√3\)/);

  // When U' <= guardBand, TUR >= 4, and no resolution metadata is present, both advisories are omitted.
  const clean = makeFixture();
  delete (clean.items.get("101")!.properties!.asfound as { data: Instrument }).data.resolution;
  const cleanCal = (clean.items.get("201")!.properties!.asfound as { data: Calibration }).data;
  cleanCal.asFoundU = 0.05;
  const cleanLot = (clean.items.get("301")!.properties!.asfound as { data: Lot }).data;
  cleanLot.specifications[0] = {
    instrumentId: "BAL-01",
    lower: 80,
    upper: 120,
    U: 0.4,
    k: 2,
    decisionRule: { kind: "guarded", guardBand: 2 },
  };
  clean.measurements[0] = {
    ...clean.measurements[0],
    lower: 80,
    upper: 120,
    U: 0.4,
    k: 2,
    decisionRule: { kind: "guarded", guardBand: 2 },
  };
  const cleanSnap = await clean.service.readSnapshot(SITE);
  const cleanExpected = reportForCalibration(
    cleanSnap.lab,
    cleanSnap.lab.calibrations.find((c) => c.id === "CAL-FAIL-1")!,
    cleanSnap.settings.policy,
  );
  const cleanRun = (await clean.actions("run_lookback", { issueId: "LAB-3" }, SITE)) as {
    report: { hash: string };
    uncertaintyAdvisory?: string;
    resolutionNote?: string;
  };
  assert.equal(cleanRun.report.hash, cleanExpected.hash);
  assert.equal(cleanRun.uncertaintyAdvisory, undefined);
  assert.equal(cleanRun.resolutionNote, undefined);
});
