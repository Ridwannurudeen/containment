import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import {
  CALCULATION_SEMANTICS_VERSION,
  type Calibration,
  type Instrument,
  type LookBackReport,
  type Measurement,
} from "../../shared/engine.ts";
import { SAMPLES, type Sample } from "../../shared/sample-lab.ts";
import { createAgentActions } from "../src/actions.ts";
import {
  ContainmentService,
  evidenceLinkOf,
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
  HELD_LABEL,
  mirror,
  type ContainmentRecord,
} from "../src/containment.ts";
import {
  Database,
  type MappedRecord,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import {
  Jira,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { readOnlyJira } from "../src/mcp.ts";
import type { AcceptedCheck, Lot, SiteSettings } from "../src/records.ts";
import { LabService, sampleRecords } from "../src/service.ts";

const SITE = "site-xexam-parity";
const settings: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10003",
  policy: "step",
  writeBack: "none",
  recordsMode: "jira",
  releaseStatus: "Done",
};

class MemorySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly migrations = new Set<string>();
  now = 1_800_000_000;

  constructor() {
    this.db.function("UNIX_TIMESTAMP", () => this.now);
  }

  async migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
  ): Promise<number> {
    for (const migration of migrations) {
      if (this.migrations.has(migration.name)) continue;
      if (!proceed()) break;
      const column = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) /.exec(
        migration.statement,
      );
      if (
        !column ||
        !this.db
          .prepare(`PRAGMA table_info(${column[1]})`)
          .all()
          .some((row) => (row as { name: string }).name === column[2])
      ) {
        this.db.exec(
          migration.statement
            .replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (")
            .replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"),
        );
      }
      this.migrations.add(migration.name);
    }
    return migrations.filter((m) => !this.migrations.has(m.name)).length;
  }

  async execute(
    statement: string,
    parameters: SqlValue[],
  ): Promise<{ rows: unknown }> {
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.migrations].map((name) => ({ name })) };
    const table =
      /(?:FROM|INTO) (asfound_schema|asfound_release_guards|asfound_settings)\b/.exec(
        statement,
      )?.[1];
    if (
      table &&
      !this.db
        .prepare("SELECT name FROM sqlite_master WHERE name = ?")
        .get(table)
    ) {
      throw new ForgeSQLAPIError(
        { status: 400, statusText: "Bad Request" },
        {
          code: "SQL_EXECUTION_ERROR",
          message: "Table does not exist",
          context: {
            debug: { code: "ER_NO_SUCH_TABLE", errno: 1146, sqlState: "42S02" },
          },
        },
      );
    }
    const translated = statement
      .replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO")
      .replace("ON DUPLICATE KEY UPDATE", "ON CONFLICT DO UPDATE SET")
      .replace(/VALUES\((\w+)\)/g, "excluded.$1");
    const handle = this.db.prepare(translated);
    const rows = translated.startsWith("UPDATE asfound_imported_cases")
      ? { affectedRows: Number(handle.run(...parameters).changes) }
      : handle.all(...parameters);
    return { rows };
  }
}

interface World {
  db: Database;
  actions: ReturnType<typeof createAgentActions>;
  containment: ContainmentService;
  items: Map<string, JiraIssue>;
  records: MappedRecord[];
  setHold(state: ContainmentRecord, primaryKey: string): Promise<void>;
  writeMeasurement(
    lotId: string,
    rowId: string,
    update: (row: Measurement) => Measurement,
  ): Promise<void>;
}

function lotIssueIdOf(records: MappedRecord[], lotId: string): string {
  return records.find(
    (entry) =>
      entry.record.kind === "lot" && entry.record.data.id === lotId,
  )!.issueId!;
}

async function makeWorld(
  sample: Sample,
  records: MappedRecord[],
  measurements: Measurement[],
  checks: AcceptedCheck[],
): Promise<World> {
  const sql = new MemorySql();
  const db = new Database(sql);
  for (let attempt = 0; ; attempt++) {
    try {
      await db.ensureSchema();
      break;
    } catch (error) {
      if (attempt >= 30) throw error;
    }
  }
  await db.saveSettings(SITE, settings);
  for (const entry of records)
    await db.putRecord(
      SITE,
      entry.record,
      entry.issueId,
      entry.issueKey,
      entry.ready,
    );
  await db.putMeasurements(
    SITE,
    measurements.map((row) => ({
      lotIssueId: lotIssueIdOf(records, row.lot),
      row,
    })),
  );
  if (checks.length) await db.putChecks(SITE, checks);

  const items = new Map<string, JiraIssue>();
  const instrumentRecords = records.filter(
    (entry) => entry.record.kind === "instrument",
  );
  for (const entry of records) {
    const record = entry.record;
    const linkedInstruments = instrumentRecords;
    items.set(entry.issueId!, {
      id: entry.issueId!,
      key: entry.issueKey!,
      fields: {
        summary: record.data.id,
        status: { name: "Open" },
        labels: [SAMPLE_LABEL],
        project: { id: settings.projectId },
        issuelinks: linkedInstruments.map((instrument) => ({
          type: { id: settings.linkTypeId },
          outwardIssue: { id: instrument.issueId! },
        })),
      },
      properties: { asfound: structuredClone(entry.record) },
    });
  }

  const json = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => JSON.stringify(body),
  });
  const transport: JiraTransport = async (path, init) => {
    const method = (init.method ?? "GET").toUpperCase();
    assert.equal(method, "GET", `unexpected Jira write ${method} ${path}`);
    if (path === "/rest/api/3/myself")
      return json(200, { accountId: "account-member", accountType: "atlassian" });
    if (path.startsWith("/rest/api/3/mypermissions?")) {
      const url = new URL(`https://example.test${path}`);
      const perms = (url.searchParams.get("permissions") ?? "")
        .split(",")
        .filter(Boolean);
      return json(200, {
        permissions: Object.fromEntries(
          perms.map((permission) => [permission, { havePermission: true }]),
        ),
      });
    }
    const target = /^\/rest\/api\/3\/issue\/([^?]+)/.exec(path)?.[1];
    if (target) {
      const id = decodeURIComponent(target);
      const issue =
        items.get(id) ??
        [...items.values()].find(
          (entry) => entry.key.toUpperCase() === id.toUpperCase(),
        );
      return issue
        ? json(200, {
            id: issue.id,
            key: issue.key,
            fields: issue.fields,
            properties: issue.properties ?? {},
          })
        : json(404, { errorMessages: ["Not found"] });
    }
    return json(404, { errorMessages: [`Unhandled ${path}`] });
  };
  const appJira = new Jira(transport);
  const readJira = new Jira(readOnlyJira(transport));
  const service = new LabService(db, appJira, sample);
  const containment = new ContainmentService(db, appJira, service);
  const actions = createAgentActions({
    db: db.readOnly(),
    user: readJira,
    service: new LabService(db.readOnly(), readJira, sample),
    now: () => "2026-11-18T10:00:00.000Z",
  });

  return {
    db,
    actions,
    containment,
    items,
    records,
    async setHold(state, primaryKey) {
      await db.putContainment(SITE, state);
      const item = items.get(state.lotIssueId)!;
      if (!item.fields.labels.includes(HELD_LABEL))
        item.fields.labels.push(HELD_LABEL);
      item.properties = {
        ...(item.properties ?? {}),
        "asfound-containment": mirror(state, evidenceLinkOf(primaryKey)),
      };
    },
    async writeMeasurement(lotId, rowId, update) {
      const row = (
        await db.listMeasurements(SITE)
      ).find((entry) => entry.lot === lotId && entry.id === rowId);
      assert(row, `measurement ${rowId} in ${lotId}`);
      await db.putMeasurements(SITE, [
        { lotIssueId: lotIssueIdOf(records, lotId), row: update(row) },
      ]);
    },
  };
}

function mappedFromSample(sample: Sample): {
  records: MappedRecord[];
  measurements: Measurement[];
  checks: AcceptedCheck[];
} {
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    ready: true,
    issueId: String(200 + index),
    issueKey: `LAB-${index + 1}`,
  }));
  const lab = sample.lab();
  return { records, measurements: lab.measurements, checks: lab.checks ?? [] };
}

function twoCauseDefinition(clearLimit?: "BAL-01" | "REF-01"): {
  sample: Sample;
  measurements: Measurement[];
} {
  const inst1: Instrument = {
    id: "BAL-01",
    kind: "instrument",
    unit: "mg",
    resolution: 0.1,
  };
  const inst2: Instrument = { id: "REF-01", kind: "instrument", unit: "mg" };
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
  const measurements: Measurement[] = [
    {
      id: "M-1",
      instrumentId: "BAL-01",
      at: "2026-08-10T00:00:00.000Z",
      value: 100,
      lower: clearLimit === "BAL-01" ? 80 : 95,
      upper: clearLimit === "BAL-01" ? 120 : 105,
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
      lower: clearLimit === "REF-01" ? 80 : 95,
      upper: clearLimit === "REF-01" ? 120 : 105,
      U: 1,
      k: 2,
      decisionRule: { kind: "simple" },
      lot: "LOT-1",
      customer: "Customer A",
      shipped: false,
    },
  ];
  const sample: Sample = {
    name: "Two-failure parity lab",
    lab: () => ({
      instruments: [inst1, inst2],
      calibrations: [cal1, cal2],
      measurements,
      checks: [] as AcceptedCheck[],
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
    failureLink: "offset",
    events: [],
  };
  return { sample, measurements };
}

function twoCauseRecords(): MappedRecord[] {
  return [
    { record: { version: 1, kind: "instrument", sample: true, data: { id: "BAL-01", kind: "instrument", unit: "mg", resolution: 0.1 } }, issueId: "101", issueKey: "LAB-1", ready: true },
    { record: { version: 1, kind: "instrument", sample: true, data: { id: "REF-01", kind: "instrument", unit: "mg" } }, issueId: "102", issueKey: "LAB-2", ready: true },
    { record: { version: 1, kind: "calibration", sample: true, data: { id: "CAL-FAIL-1", instrumentId: "BAL-01", at: "2026-08-01T00:00:00.000Z", link: "offset", result: "fail", asFound: 8, asFoundU: 0.5, k: 2, adjusted: false, validUntil: "2027-08-01T00:00:00.000Z" } }, issueId: "201", issueKey: "LAB-3", ready: true },
    { record: { version: 1, kind: "calibration", sample: true, data: { id: "CAL-FAIL-2", instrumentId: "REF-01", at: "2026-08-02T00:00:00.000Z", link: "offset", result: "fail", asFound: 8, asFoundU: 0.5, k: 2, adjusted: false, validUntil: "2027-08-02T00:00:00.000Z" } }, issueId: "202", issueKey: "LAB-4", ready: true },
    { record: { version: 1, kind: "lot", sample: true, data: { id: "LOT-1", customer: "Customer A", shipped: false, instrumentIds: ["BAL-01", "REF-01"], specifications: [{ instrumentId: "BAL-01", lower: 95, upper: 105, U: 2, k: 2, decisionRule: { kind: "guarded", guardBand: 1 } }, { instrumentId: "REF-01", lower: 95, upper: 105, U: 1, k: 2, decisionRule: { kind: "simple" } }] } }, issueId: "301", issueKey: "LAB-5", ready: true },
  ];
}

async function twoCauseWorld(clearLimit?: "BAL-01" | "REF-01"): Promise<World> {
  const { sample, measurements } = twoCauseDefinition(clearLimit);
  const records = twoCauseRecords();
  if (clearLimit) {
    const lotRecord = records.find((entry) => entry.issueId === "301")!.record;
    assert.equal(lotRecord.kind, "lot");
    const lot = lotRecord.data as Lot;
    lot.specifications = lot.specifications.map((spec) =>
      spec.instrumentId === clearLimit
        ? { ...spec, lower: 80, upper: 120 }
        : spec,
    );
  }
  return makeWorld(sample, records, measurements, []);
}

async function v3World(): Promise<World> {
  const sample = SAMPLES["mass-v3"];
  const { records, measurements, checks } = mappedFromSample(sample);
  return makeWorld(sample, records, measurements, checks);
}

async function explainLot(
  world: World,
  issueId: string,
  lotId: string,
): Promise<{
  release: {
    approvalState: string;
    requiredAction: { code: string; outstanding: boolean };
    conflicts: { code: string; sourceIssueKey?: string }[];
  };
}> {
  const run = (await world.actions("run_lookback", { issueId }, SITE)) as {
    continuationHash: string;
  };
  return (await world.actions(
    "explain_verdict",
    { issueId, hash: run.continuationHash, lotId },
    SITE,
  )) as {
    release: {
      approvalState: string;
      requiredAction: { code: string; outstanding: boolean };
      conflicts: { code: string; sourceIssueKey?: string }[];
    };
  };
}

test("xexam parity: explain_verdict outstanding agrees with the release validator on each state", async () => {
  const rows: {
    name: string;
    state: string;
    code: string;
    outstanding: boolean;
    allowed: boolean;
  }[] = [];
  const record = async (
    name: string,
    world: World,
    issueId: string,
    lotId: string,
    expected: { state: string; code: string; allowed: boolean },
    after?: (explained: Awaited<ReturnType<typeof explainLot>>) => void,
  ) => {
    const explained = await explainLot(world, issueId, lotId);
    const allowed = await world.containment.validateRelease(
      SITE,
      lotIssueIdOf(world.records, lotId),
      "Done",
    );
    const { release } = explained;
    assert.equal(allowed, expected.allowed, `${name}: validator verdict`);
    assert.equal(release.approvalState, expected.state, `${name}: approvalState`);
    assert.equal(
      release.requiredAction.outstanding,
      !allowed,
      `${name}: explain_verdict outstanding ${release.requiredAction.outstanding} disagrees with validateRelease allowed=${allowed}`,
    );
    assert.equal(release.requiredAction.code, expected.code, `${name}: action code`);
    after?.(explained);
    rows.push({
      name,
      state: release.approvalState,
      code: release.requiredAction.code,
      outstanding: release.requiredAction.outstanding,
      allowed,
    });
  };

  const v3Failure = (world: World) =>
    world.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === SAMPLES["mass-v3"].failureId,
    )!;

  // 1. Hero current: the signed hold matches the current evidence.
  {
    const world = await v3World();
    const failure = v3Failure(world);
    const run = (await world.actions(
      "run_lookback",
      { issueId: failure.issueId! },
      SITE,
    )) as { report: LookBackReport; revision: string };
    const lotId = "GP-26Q4";
    await world.setHold(
      {
        version: 1,
        lotId,
        lotIssueId: lotIssueIdOf(world.records, lotId),
        hold: {
          calibrationIssueId: failure.issueId!,
          hash: run.report.hash,
          revision: run.revision,
          calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
          generation: "g-current",
          by: "holder-1",
          signer: "signer-1",
          ready: true,
        },
      },
      failure.issueKey!,
    );
    await record(
      "hero current",
      world,
      failure.issueId!,
      lotId,
      { state: "current", code: "none-outstanding", allowed: true },
    );
  }

  // 2. Hero expired: the signed hold covers the evidence before the swap.
  {
    const world = await v3World();
    const failure = v3Failure(world);
    const run = (await world.actions(
      "run_lookback",
      { issueId: failure.issueId! },
      SITE,
    )) as { report: LookBackReport; revision: string };
    const lotId = "GP-26Q4";
    await world.setHold(
      {
        version: 1,
        lotId,
        lotIssueId: lotIssueIdOf(world.records, lotId),
        hold: {
          calibrationIssueId: failure.issueId!,
          hash: run.report.hash,
          revision: run.revision,
          calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
          generation: "g-expired",
          by: "holder-1",
          signer: "signer-1",
          ready: true,
        },
      },
      failure.issueKey!,
    );
    await world.writeMeasurement("GP-26Q2", "GP-BAL01-03", (row) => ({
      ...row,
      value: 100015,
    }));
    await world.writeMeasurement("GP-26Q4", "GP-BAL01-20", (row) => ({
      ...row,
      value: 100034,
    }));
    await record(
      "hero expired",
      world,
      failure.issueId!,
      lotId,
      { state: "expired", code: "repair-hold-and-reapprove", allowed: false },
    );
  }

  // 3. Two-cause H1: LAB-3 does not flag LOT-1, LAB-4 flags it with no hold.
  {
    const world = await twoCauseWorld("BAL-01");
    await record(
      "two-cause H1 other cause flags without hold",
      world,
      "201",
      "LOT-1",
      { state: "none", code: "hold-and-approve", allowed: false },
      (explained) => {
        assert.deepEqual(
          explained.release.conflicts.map(({ code, sourceIssueKey }) => ({
            code,
            sourceIssueKey,
          })),
          [{ code: "other-calibration-unapproved", sourceIssueKey: "LAB-4" }],
        );
      },
    );
  }

  // 4. Unflagged lot: no failed Calibration flags it and the validator allows.
  {
    const world = await v3World();
    const failure = v3Failure(world);
    await record(
      "unflagged lot",
      world,
      failure.issueId!,
      "GP-26Q1",
      { state: "none", code: "not-flagged-by-source", allowed: true },
    );
  }

  // 5. Hold awaiting approval at another source.
  {
    const world = await twoCauseWorld();
    const run1 = (await world.actions("run_lookback", { issueId: "201" }, SITE)) as {
      report: LookBackReport;
      revision: string;
    };
    const run2 = (await world.actions("run_lookback", { issueId: "202" }, SITE)) as {
      report: LookBackReport;
      revision: string;
    };
    await world.setHold(
      {
        version: 1,
        lotId: "LOT-1",
        lotIssueId: "301",
        hold: {
          calibrationIssueId: "201",
          hash: run1.report.hash,
          revision: run1.revision,
          calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
          generation: "g1",
          by: "holder-1",
          signer: "signer-1",
          ready: true,
        },
        additionalHolds: [
          {
            calibrationIssueId: "202",
            hash: run2.report.hash,
            revision: run2.revision,
            calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
            generation: "g2",
            by: "holder-2",
            ready: true,
          },
        ],
      },
      "LAB-3",
    );
    await record(
      "hold awaiting approval at another source",
      world,
      "201",
      "LOT-1",
      { state: "awaiting", code: "resolve-conflicts", allowed: false },
      (explained) => {
        assert.deepEqual(
          explained.release.conflicts.map(({ code, sourceIssueKey }) => ({
            code,
            sourceIssueKey,
          })),
          [{ code: "other-hold-awaiting", sourceIssueKey: "LAB-4" }],
        );
      },
    );
  }

  // 6. Orphan Jira hold marker with no SQL hold.
  {
    const world = await twoCauseWorld();
    world.items.get("301")!.fields.labels.push(HELD_LABEL);
    await record(
      "orphan Jira hold marker",
      world,
      "201",
      "LOT-1",
      { state: "repair", code: "repair-containment", allowed: false },
      (explained) => {
        assert.deepEqual(
          explained.release.conflicts.map(({ code, sourceIssueKey }) => ({
            code,
            sourceIssueKey,
          })),
          [{ code: "jira-marker-without-sql-hold", sourceIssueKey: "LAB-3" }],
        );
      },
    );
  }

  // 7. Stale hold whose source no longer flags the lot.
  {
    const world = await twoCauseWorld("REF-01");
    const run1 = (await world.actions("run_lookback", { issueId: "201" }, SITE)) as {
      report: LookBackReport;
      revision: string;
    };
    const run2 = (await world.actions("run_lookback", { issueId: "202" }, SITE)) as {
      report: LookBackReport;
      revision: string;
    };
    await world.setHold(
      {
        version: 1,
        lotId: "LOT-1",
        lotIssueId: "301",
        hold: {
          calibrationIssueId: "201",
          hash: run1.report.hash,
          revision: run1.revision,
          calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
          generation: "g1",
          by: "holder-1",
          signer: "signer-1",
          ready: true,
        },
        additionalHolds: [
          {
            calibrationIssueId: "202",
            hash: "0".repeat(64),
            revision: run2.revision,
            calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
            generation: "g2",
            by: "holder-2",
            signer: "signer-2",
            ready: true,
          },
        ],
      },
      "LAB-3",
    );
    await record(
      "stale hold whose source no longer flags",
      world,
      "201",
      "LOT-1",
      { state: "expired", code: "clear-stale-hold", allowed: false },
    );
  }

  // 8. Fictional primary hold with a valid additional hold, explained from
  // the additional source. The two-cause records are not the fixture sample,
  // so both the validator and explain_verdict refuse it. The valid fictional
  // primary counterpart is covered by the separate parity test below.
  {
    const world = await twoCauseWorld();
    const run1 = (await world.actions(
      "run_lookback",
      { issueId: "201" },
      SITE,
    )) as { report: LookBackReport; revision: string };
    const run2 = (await world.actions(
      "run_lookback",
      { issueId: "202" },
      SITE,
    )) as { report: LookBackReport; revision: string };
    await world.setHold(
      {
        version: 1,
        lotId: "LOT-1",
        lotIssueId: "301",
        hold: {
          calibrationIssueId: "201",
          hash: run1.report.hash,
          revision: run1.revision,
          calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
          generation: "g-fixture",
          by: FIXTURE_HOLDER,
          signer: "signer-1",
          ready: true,
        },
        additionalHolds: [
          {
            calibrationIssueId: "202",
            hash: run2.report.hash,
            revision: run2.revision,
            calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
            generation: "g-other",
            by: "holder-2",
            signer: "signer-2",
            ready: true,
          },
        ],
      },
      "LAB-3",
    );
    await record(
      "fictional primary hold with an additional hold, explained from the additional source",
      world,
      "202",
      "LOT-1",
      { state: "repair", code: "repair-containment", allowed: false },
      (explained) => {
        assert.deepEqual(
          explained.release.conflicts.map(({ code, sourceIssueKey }) => ({
            code,
            sourceIssueKey,
          })),
          [{ code: "other-hold-repair", sourceIssueKey: "LAB-3" }],
        );
      },
    );
  }

  assert.equal(rows.length, 8);
  assert.deepEqual(
    rows.map(({ state, code, outstanding, allowed }) => ({
      state,
      code,
      outstanding,
      allowed,
    })),
    [
      { state: "current", code: "none-outstanding", outstanding: false, allowed: true },
      { state: "expired", code: "repair-hold-and-reapprove", outstanding: true, allowed: false },
      { state: "none", code: "hold-and-approve", outstanding: true, allowed: false },
      { state: "none", code: "not-flagged-by-source", outstanding: false, allowed: true },
      { state: "awaiting", code: "resolve-conflicts", outstanding: true, allowed: false },
      { state: "repair", code: "repair-containment", outstanding: true, allowed: false },
      { state: "expired", code: "clear-stale-hold", outstanding: true, allowed: false },
      { state: "repair", code: "repair-containment", outstanding: true, allowed: false },
    ],
  );
  for (const row of rows)
    assert.equal(
      row.outstanding,
      !row.allowed,
      `${row.name}: outstanding ${row.outstanding} vs allowed ${row.allowed}`,
    );
});
test("xexam parity: a valid fictional primary hold with a valid additional hold is allowed by explain_verdict and validateRelease", async () => {
  const inst1: Instrument = {
    id: "BAL-01",
    kind: "instrument",
    unit: "mg",
    resolution: 0.1,
  };
  const inst2: Instrument = { id: "REF-01", kind: "instrument", unit: "mg" };
  const failureId = "CAL-ROVO-FIXTURE-A";
  const otherFailureId = "CAL-ROVO-FIXTURE-B";
  const additionalCalibration: Calibration = {
    id: otherFailureId,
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
      lot: FIXTURE_HOLD_LOT,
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
      lot: FIXTURE_HOLD_LOT,
      customer: "Customer A",
      shipped: false,
    },
  ];
  const sample: Sample = {
    name: "Fictional primary parity lab",
    lab: () => ({
      instruments: [inst1, inst2],
      calibrations: [additionalCalibration],
      measurements,
      checks: [] as AcceptedCheck[],
    }),
    failure: {
      instrumentId: "BAL-01",
      at: "2026-08-01T00:00:00.000Z",
      asFound: 8,
      asFoundU: 0.5,
      k: 2,
      dateSource: "test",
    },
    failureId,
    failureLink: "offset",
    events: [],
  };
  // The shipped samples cannot reach this state: only the mass-v3 failure
  // flags GP-26Q4, and any second failed source would change the records that
  // matchesFixtureEvidence compares. Registering the sample for this test
  // makes the fictional primary hold valid while a human additional hold
  // covers a second failed source on the same lot.
  const registry = SAMPLES as unknown as Record<string, Sample>;
  const sampleKey = "rovo-fixture-parity";
  assert.equal(Object.hasOwn(registry, sampleKey), false);
  registry[sampleKey] = sample;
  try {
    const { records, measurements: rows, checks } = mappedFromSample(sample);
    const world = await makeWorld(sample, records, rows, checks);
    const primary = records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === failureId,
    )!;
    const additional = records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === otherFailureId,
    )!;
    const run1 = (await world.actions(
      "run_lookback",
      { issueId: primary.issueId! },
      SITE,
    )) as { report: LookBackReport; revision: string };
    const run2 = (await world.actions(
      "run_lookback",
      { issueId: additional.issueId! },
      SITE,
    )) as { report: LookBackReport; revision: string };
    await world.setHold(
      {
        version: 1,
        lotId: FIXTURE_HOLD_LOT,
        lotIssueId: lotIssueIdOf(records, FIXTURE_HOLD_LOT),
        hold: {
          calibrationIssueId: primary.issueId!,
          hash: run1.report.hash,
          revision: run1.revision,
          calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
          generation: "g-fixture-primary",
          by: FIXTURE_HOLDER,
          signer: "signer-1",
          ready: true,
        },
        additionalHolds: [
          {
            calibrationIssueId: additional.issueId!,
            hash: run2.report.hash,
            revision: run2.revision,
            calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
            generation: "g-additional",
            by: "holder-2",
            signer: "signer-2",
            ready: true,
          },
        ],
      },
      primary.issueKey!,
    );
    const explained = await explainLot(
      world,
      additional.issueId!,
      FIXTURE_HOLD_LOT,
    );
    const allowed = await world.containment.validateRelease(
      SITE,
      lotIssueIdOf(records, FIXTURE_HOLD_LOT),
      "Done",
    );
    assert.equal(
      allowed,
      true,
      "validator allows a valid fictional primary with a valid additional hold",
    );
    assert.equal(
      explained.release.approvalState,
      "current",
      "explain_verdict approvalState",
    );
    assert.equal(
      explained.release.requiredAction.outstanding,
      false,
      "explain_verdict outstanding",
    );
    assert.equal(
      explained.release.requiredAction.code,
      "none-outstanding",
      "explain_verdict action code",
    );
    assert.deepEqual(explained.release.conflicts, []);
  } finally {
    delete registry[sampleKey];
  }
});


test("xexam parity: list_open_investigations matches run_lookback and explain_verdict for counts, flagged lots, revision and approval state", async () => {
  const world = await v3World();
  const failure = world.records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.id === SAMPLES["mass-v3"].failureId,
  )!;
  const run = (await world.actions(
    "run_lookback",
    { issueId: failure.issueId! },
    SITE,
  )) as {
    report: LookBackReport;
    revision: string;
    continuationHash: string;
  };
  type Listed = {
    total: number;
    investigations: {
      kind: string;
      issueKey: string;
      revision: string;
      counts: Record<string, number>;
      flaggedLots: string[];
      lots: { lotId: string; approvalState: string }[];
      approvalState: string;
    }[];
  };
  const list = async () =>
    (await world.actions("list_open_investigations", {}, SITE)) as unknown as Listed;
  const before = await list();
  assert.equal(before.total, 1);
  assert.deepEqual(
    before.investigations.map(({ kind, issueKey }) => ({ kind, issueKey })),
    [{ kind: "calibration", issueKey: failure.issueKey! }],
  );
  assert.equal(before.investigations[0].revision, run.revision);
  assert.deepEqual(before.investigations[0].counts, run.report.counts);
  assert.deepEqual(before.investigations[0].flaggedLots, run.report.held);
  assert.deepEqual(run.report.held, ["GP-26Q4"]);
  assert.deepEqual(before.investigations[0].lots, [{ lotId: "GP-26Q4", approvalState: "none" }]);
  assert.equal(before.investigations[0].approvalState, "none");

  const lotId = "GP-26Q4";
  for (const [signer, expected] of [
    [undefined, "awaiting"],
    ["signer-2", "current"],
  ] as const) {
    await world.setHold(
      {
        version: 1,
        lotId,
        lotIssueId: lotIssueIdOf(world.records, lotId),
        hold: {
          calibrationIssueId: failure.issueId!,
          hash: run.report.hash,
          revision: run.revision,
          calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
          generation: `g-${expected}`,
          by: FIXTURE_HOLDER,
          ...(signer ? { signer } : {}),
          ready: true,
        },
      },
      failure.issueKey!,
    );
    const listed = await list();
    assert.deepEqual(listed.investigations[0].flaggedLots, ["GP-26Q4"]);
    assert.deepEqual(listed.investigations[0].lots, [{ lotId, approvalState: expected }]);
    assert.equal(listed.investigations[0].approvalState, expected);
    const explained = (await world.actions(
      "explain_verdict",
      { issueId: failure.issueId!, hash: run.continuationHash, lotId },
      SITE,
    )) as { release: { approvalState: string } };
    assert.equal(explained.release.approvalState, expected);
  }
});
