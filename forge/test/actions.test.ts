import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentActions } from "../src/actions.ts";
import { evidenceLinkOf, HELD_LABEL, mirror, type ContainmentRecord } from "../src/containment.ts";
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
  return { actions, service, items, containment };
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

  const extended = parseSettings({
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10003",
    policy: "step",
    writeBack: "none",
    recordsMode: "jira",
    releaseStatus: "Released",
    additionalReleaseStatuses: [" Shipped ", "released", "QA Sign-Off"],
    approverGroup: " qa-approvers ",
    refusalStatuses: [" Quarantined ", "Under Investigation"],
  });
  assert.deepEqual(releaseStatusesOf(extended), [
    "Released",
    "Shipped",
    "QA Sign-Off",
  ]);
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
  assert.notEqual(explain1A.release.approvalState, "current");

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
  assert.notEqual(explain1C.release.approvalState, "current");
});

test("check_fit_for_use refuses Out of Tolerance, Quarantined, Held, and configured refusalStatuses and warns on unknown custom statuses", async () => {
  for (const statusName of ["Out of Tolerance", "Quarantined", "Held"]) {
    const { actions, items } = makeFixture();
    items.get("101")!.fields.status.name = statusName;
    const fit = (await actions(
      "check_fit_for_use",
      { instrumentId: "BAL-01", at: "2026-08-15T00:00:00.000Z" },
      SITE,
    )) as { refused: boolean; reasons: string[] };
    assert.equal(fit.refused, true, `Expected refusal for ${statusName}`);
    assert(fit.reasons.some((r) => r.includes(statusName)));
  }

  const configured = makeFixture({ refusalStatuses: ["Under Investigation"] });
  configured.items.get("101")!.fields.status.name = "Under Investigation";
  const configuredFit = (await configured.actions(
    "check_fit_for_use",
    { instrumentId: "BAL-01", at: "2026-08-15T00:00:00.000Z" },
    SITE,
  )) as { refused: boolean; reasons: string[] };
  assert.equal(configuredFit.refused, true);
  assert(configuredFit.reasons.some((r) => r.includes("Under Investigation")));

  const unknown = makeFixture();
  // Make CAL-FAIL-1 pass so only the unknown custom status is under test
  const calRecord = unknown.items.get("201")!.properties!.asfound as {
    data: Calibration;
  };
  calRecord.data.result = "pass";
  unknown.items.get("101")!.fields.status.name = "Needs Metrology Review";
  const unknownFit = (await unknown.actions(
    "check_fit_for_use",
    { instrumentId: "BAL-01", at: "2026-08-15T00:00:00.000Z" },
    SITE,
  )) as { refused: boolean; statusWarning?: string };
  assert.match(unknownFit.statusWarning ?? "", /Needs Metrology Review/);
});

test("run_lookback and explain_verdict include non-mutating uncertaintyAdvisory when U' > guardBand or TUR < 4 and resolutionNote", async () => {
  const { actions } = makeFixture();
  const run = (await actions("run_lookback", { issueId: "LAB-3" }, SITE)) as {
    continuationHash: string;
    report: { hash: string; results: { measurementId: string }[] };
    uncertaintyAdvisory?: string;
    resolutionNote?: string;
  };
  assert.match(run.uncertaintyAdvisory ?? "", /U|TUR/i);
  assert.match(run.resolutionNote ?? "", /resolution/i);

  const explain = (await actions(
    "explain_verdict",
    {
      issueId: "LAB-3",
      hash: run.continuationHash,
      measurementId: "M-1",
    },
    SITE,
  )) as {
    uncertaintyAdvisory?: string;
    resolutionNote?: string;
  };
  assert.match(explain.uncertaintyAdvisory ?? "", /U|TUR/i);
  assert.match(explain.resolutionNote ?? "", /resolution/i);
});
