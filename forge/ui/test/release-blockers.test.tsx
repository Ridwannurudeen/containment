import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import { JSDOM } from "jsdom";
import {
  CALCULATION_SEMANTICS_VERSION,
  type Calibration,
  type Instrument,
  type LookBackReport,
  type Measurement,
} from "../../../shared/engine.ts";
import { SAMPLES, type Sample } from "../../../shared/sample-lab.ts";
import { createAgentActions } from "../../src/actions.ts";
import {
  ContainmentService,
  evidenceLinkOf,
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
  HELD_LABEL,
  mirror,
  type ContainmentRecord,
} from "../../src/containment.ts";
import {
  Database,
  type MappedRecord,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../../src/database.ts";
import { Jira, SAMPLE_LABEL, type JiraIssue, type JiraTransport } from "../../src/jira.ts";
import { readOnlyJira } from "../../src/mcp.ts";
import { EvidenceUnavailable } from "../../src/read-auth.ts";
import type { AcceptedCheck, Lot, SiteSettings } from "../../src/records.ts";
import { LabService, sampleRecords, type LotContext } from "../../src/service.ts";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import { ReleaseBlockers, releaseReadiness } from "../src/ReleaseBlockers.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>");
class TestResizeObserver implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback([{ contentRect: { width: 600 } } as ResizeObserverEntry], this);
  }
  unobserve() {}
  disconnect() {}
}
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { cleanup, render, within } = await import("@testing-library/react");
afterEach(cleanup);

type Source = LotContext["sources"][number];

function source(id: string, approval: Source["approval"], extra: Partial<Source> = {}): Source {
  return {
    issueId: id,
    issueKey: `LAB-${id}`,
    calibrationId: `CAL-${id}`,
    readings: [],
    heldSource: approval !== "none",
    approvedSource: approval === "current",
    approval,
    ...extra,
  };
}

function lot(sources: Source[], extra: Partial<LotContext> = {}): LotContext {
  return {
    lotId: "LOT-9",
    status: "Held",
    held: sources.some(({ heldSource }) => heldSource),
    approval: sources[0]?.approval ?? "none",
    holdRenewalAvailable: true,
    fictionalHolder: false,
    changes: [],
    releaseBlocked: sources.some(({ approval }) => approval !== "current"),
    revision: "r".repeat(64),
    sources,
    ...extra,
  };
}

const text = (context: LotContext) =>
  releaseReadiness(context).steps.map(({ status, action }) => `${status}: ${action}`);

test("approving one source does not clear another source on the same lot", () => {
  const before = lot([source("1", "current"), source("2", "awaiting")]);
  const view = render(<ReleaseBlockers lot={before} />);
  const region = view.getByRole("region", { name: "Release readiness for lot LOT-9" });
  assert.equal(within(region).getByText("Release readiness for lot LOT-9").tagName, "H2");
  assert.match(region.textContent!, /Blocked\./);
  const items = within(region).getAllByRole("listitem").map((item) => item.textContent!);
  assert.equal(items.length, 2);
  assert.match(items[0], /^To do: Approve the hold for CAL-2\. Who acts: A different person from the one who placed the hold\./);
  assert.match(items[1], /^Done: CAL-1: current second-person approval/);
  view.unmount();

  const after = lot([source("1", "current"), source("2", "current")]);
  assert.equal(releaseReadiness(after).readiness, "met");
  const met = render(<ReleaseBlockers lot={after} />);
  assert.match(met.container.textContent!, /Evidence requirements met\./);
  assert.equal(met.getAllByRole("listitem").length, 2);
});

test("the checklist puts what must happen first at the top and names who acts in role words", () => {
  const context = lot([
    source("1", "stale", { clearable: true }),
    source("2", "awaiting", { maySign: false, signReason: "You placed this hold, so a different person must approve it." }),
    source("3", "approval-interrupted"),
    source("4", "stale"),
    source("5", "none"),
    source("6", "resume-approval", { maySign: true }),
    source("7", "repair"),
    source("8", "current"),
  ]);
  assert.deepEqual(text(context), [
    "To do: Repair the hold for CAL-7 before approval.",
    "To do: Place a hold for CAL-5, which flags lot LOT-9 with no hold recorded.",
    "To do: Repair the hold for CAL-4. It covers older evidence.",
    "To do: Finish the interrupted approval for CAL-6.",
    "To do: Finish the interrupted approval for CAL-3.",
    "To do: Approve the hold for CAL-2.",
    "To do: Clear the stale hold from CAL-1. It no longer flags lot LOT-9.",
    "Done: CAL-8: current second-person approval covers the current evidence.",
  ]);
  const { steps } = releaseReadiness(context);
  assert.deepEqual(steps.map(({ who }) => who), [
    "Someone who can edit this lot in Jira.",
    "Someone who can edit this lot in Jira.",
    "Someone who can edit this lot in Jira.",
    "You, because you started it.",
    "The reviewer who started it.",
    "A different person from the one who placed the hold.",
    "Someone who can edit this lot in Jira.",
    "No action needed.",
  ]);
  assert.equal(steps[5].detail, "You placed this hold, so a different person must approve it.");
  assert.equal(steps[6].detail, "Clear it after every other cause that still flags the lot has current approval.");
  assert.doesNotMatch(steps[6].detail!, /every other cause has current approval/);
  for (const step of steps) assert.doesNotMatch(`${step.action} ${step.who} ${step.detail ?? ""}`, /account|[\u2013\u2014]/);
  const view = render(<ReleaseBlockers lot={context} />);
  assert.match(view.container.textContent!, /Clear it after every other cause that still flags the lot has current approval\./);
  assert.doesNotMatch(view.container.textContent!, /every other cause has current approval/);
  assert.equal(view.getAllByRole("list").length, 1);
  assert.equal(view.getAllByRole("listitem").length, 8);
});

test("sources the viewer cannot see or check never produce a green ready", () => {
  const hidden = lot([source("1", "current")], { revision: undefined, releaseBlocked: false });
  assert.equal(releaseReadiness(hidden).readiness, "unchecked");
  const view = render(<ReleaseBlockers lot={hidden} />);
  const content = view.container.textContent!;
  assert.match(content, /Not confirmed\. Some sources could not be checked/);
  assert.match(content, /Not checked: Some source calibrations could not be checked in this view/);
  assert.doesNotMatch(content, /Evidence requirements met/);
  view.unmount();

  const unreadable = lot([source("1", "current", { readingsUnavailable: true })], { releaseBlocked: false });
  assert.equal(releaseReadiness(unreadable).readiness, "unchecked");
  const unknown = lot([source("1", "current")], { releaseBlocked: undefined });
  assert.equal(releaseReadiness(unknown).readiness, "unchecked");
  const untyped = lot([source("1", undefined, { approvedSource: true })], { approval: "current", releaseBlocked: false });
  assert.equal(releaseReadiness(untyped).readiness, "unchecked");

  const hiddenBlocker = lot([source("1", "current")], { revision: undefined, releaseBlocked: true });
  assert.equal(releaseReadiness(hiddenBlocker).readiness, "blocked");
  assert.deepEqual(text(hiddenBlocker), [
    "Not checked: Some source calibrations could not be checked in this view, so readiness cannot be confirmed.",
    "To do: Release requirements for lot LOT-9 are outstanding beyond the sources listed here.",
    "Done: CAL-1: current second-person approval covers the current evidence.",
  ]);
});

test("a stale hold in a hidden-source view is reviewed rather than called repairable", () => {
  const hiddenStale = lot([source("1", "stale")], { revision: undefined });
  assert.equal(releaseReadiness(hiddenStale).readiness, "blocked");
  assert.deepEqual(text(hiddenStale), [
    "Not checked: Some source calibrations could not be checked in this view, so readiness cannot be confirmed.",
    "To do: Review the hold for CAL-1. It is for older evidence, or its source no longer flags lot LOT-9.",
  ]);
  assert.equal(releaseReadiness(hiddenStale).steps[1].who, "Someone who can view every source calibration for this lot.");
  assert.equal(
    text(lot([source("1", "stale")]))[0],
    "To do: Repair the hold for CAL-1. It covers older evidence.",
  );
});

test("a damaged lot marker or an unexplained blocker is listed rather than left as an empty checklist", () => {
  const marker = lot([source("1", "none")], { approval: "repair" });
  assert.deepEqual(text(marker), [
    "To do: Repair the Jira hold marker on lot LOT-9. It does not match a recorded hold.",
    "To do: Place a hold for CAL-1, which flags lot LOT-9 with no hold recorded.",
  ]);
  const empty = lot([], { releaseBlocked: true, approval: "none" });
  assert.equal(releaseReadiness(empty).readiness, "blocked");
  assert.deepEqual(text(empty), [
    "To do: Release requirements for lot LOT-9 are outstanding beyond the sources listed here.",
  ]);
  const clear = lot([], { releaseBlocked: false, approval: "none", held: false });
  assert.equal(releaseReadiness(clear).readiness, "met");
  const view = render(<ReleaseBlockers lot={clear} />);
  assert.match(view.container.textContent!, /Evidence requirements met\. No source calibration flags this lot, and no hold is recorded for it\./);
  assert.doesNotMatch(view.container.textContent!, /has current second-person approval/);
});

test("met evidence requirements are worded apart from a Jira release or verified workflow enforcement", () => {
  const view = render(<ReleaseBlockers lot={lot([source("1", "current")], { status: "In Review" })} />);
  const content = view.container.textContent!;
  assert.match(content, /Evidence requirements met\./);
  assert.match(content, /Meeting the evidence requirements is not a Jira release\. Jira status In Review\./);
  assert.match(content, /does not check whether the Jira workflow enforces the release rule/);
  view.rerender(
    <ReleaseBlockers
      lot={lot([source("1", "current")], { status: "In Review" })}
      protection={{ coverageId: "c", releaseStatus: "Done", transitionId: "31", transition: "Done", status: "To Do", checkedAt: "2026-12-22T10:00:00.000Z" }}
    />,
  );
  const verified = view.container.textContent!;
  assert.match(verified, /Workflow protection was verified in a sample check on 2026-12-22\. Jira refused “Done”/);
  assert.doesNotMatch(verified, /does not check whether/);
  assert.match(verified, /Meeting the evidence requirements is not a Jira release\./);
  assert.doesNotMatch(content, /\breleased\b|will allow|ready for release|can be released|[\u2013\u2014]/i);
  assert.ok(view.container.querySelector("[role=status], [aria-live]") === null);
  assert.ok(view.container.querySelector("button") === null);
});

test("App mounts the release readiness summary under the lot heading and its source actions", async () => {
  const data = {
    lab: { instruments: [], calibrations: [], measurements: [] },
    records: [],
    revision: "",
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step" as const,
      recordsMode: "jira" as const,
      writeBack: "system" as const,
    },
    failures: [],
    lots: [],
    report: null,
    reports: null,
    evidence: [],
    lotContext: lot([source("1", "current"), source("2", "none")]),
  };
  const client: Client = {
    async request<T>(name: string) {
      assert.equal(name, "panelSnapshot");
      return data as T;
    },
    async watch() {
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  const view = render(<App mode="panel" client={client} />);
  const summary = await view.findByRole("region", { name: "Release readiness for lot LOT-9" });
  const heading = view.getByRole("heading", { level: 1, name: "Lot LOT-9" });
  assert.ok(heading.compareDocumentPosition(summary) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  const action = view.getByRole("region", { name: "Source calibration CAL-2" });
  assert.ok(action.compareDocumentPosition(summary) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.match(summary.textContent!, /To do: Place a hold for CAL-2/);
});

// Parity with the release validator, on the lot context the service delivers.

const SITE = "site-release-blockers";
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

  async migrate(migrations: readonly SqlMigration[], proceed: () => boolean): Promise<number> {
    for (const migration of migrations) {
      if (this.migrations.has(migration.name)) continue;
      if (!proceed()) break;
      const column = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) /.exec(migration.statement);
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

  async execute(statement: string, parameters: SqlValue[]): Promise<{ rows: unknown }> {
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.migrations].map((name) => ({ name })) };
    const table = /(?:FROM|INTO) (asfound_schema|asfound_release_guards|asfound_settings)\b/.exec(statement)?.[1];
    if (table && !this.db.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(table)) {
      throw new ForgeSQLAPIError(
        { status: 400, statusText: "Bad Request" },
        {
          code: "SQL_EXECUTION_ERROR",
          message: "Table does not exist",
          context: { debug: { code: "ER_NO_SUCH_TABLE", errno: 1146, sqlState: "42S02" } },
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
  service: LabService;
  sql: MemorySql;
  actions: ReturnType<typeof createAgentActions>;
  containment: ContainmentService;
  items: Map<string, JiraIssue>;
  records: MappedRecord[];
  setHold(state: ContainmentRecord, primaryKey: string): Promise<void>;
  writeMeasurement(lotId: string, rowId: string, update: (row: Measurement) => Measurement): Promise<void>;
}

function lotIssueIdOf(records: MappedRecord[], lotId: string): string {
  return records.find((entry) => entry.record.kind === "lot" && entry.record.data.id === lotId)!.issueId!;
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
  for (const entry of records) await db.putRecord(SITE, entry.record, entry.issueId, entry.issueKey, entry.ready);
  await db.putMeasurements(
    SITE,
    measurements.map((row) => ({ lotIssueId: lotIssueIdOf(records, row.lot), row })),
  );
  if (checks.length) await db.putChecks(SITE, checks);
  const items = new Map<string, JiraIssue>();
  const instruments = records.filter((entry) => entry.record.kind === "instrument");
  for (const entry of records)
    items.set(entry.issueId!, {
      id: entry.issueId!,
      key: entry.issueKey!,
      fields: {
        summary: entry.record.data.id,
        status: { name: "Open" },
        labels: [SAMPLE_LABEL],
        project: { id: settings.projectId },
        issuelinks: instruments.map((instrument) => ({
          type: { id: settings.linkTypeId },
          outwardIssue: { id: instrument.issueId! },
        })),
      },
      properties: { asfound: structuredClone(entry.record) },
    });
  const json = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => JSON.stringify(body),
  });
  const transport: JiraTransport = async (path, init) => {
    const method = (init.method ?? "GET").toUpperCase();
    assert.equal(method, "GET", `unexpected Jira write ${method} ${path}`);
    if (path === "/rest/api/3/myself") return json(200, { accountId: "account-member", accountType: "atlassian" });
    if (path.startsWith("/rest/api/3/mypermissions?")) {
      const permissions = (new URL(`https://example.test${path}`).searchParams.get("permissions") ?? "")
        .split(",")
        .filter(Boolean);
      return json(200, {
        permissions: Object.fromEntries(permissions.map((permission) => [permission, { havePermission: true }])),
      });
    }
    const target = /^\/rest\/api\/3\/issue\/([^?]+)/.exec(path)?.[1];
    if (target) {
      const id = decodeURIComponent(target);
      const issue = items.get(id) ?? [...items.values()].find((entry) => entry.key.toUpperCase() === id.toUpperCase());
      return issue
        ? json(200, { id: issue.id, key: issue.key, fields: issue.fields, properties: issue.properties ?? {} })
        : json(404, { errorMessages: ["Not found"] });
    }
    return json(404, { errorMessages: [`Unhandled ${path}`] });
  };
  const appJira = new Jira(transport);
  const readJira = new Jira(readOnlyJira(transport));
  const service = new LabService(db, appJira, sample);
  return {
    service,
    sql,
    containment: new ContainmentService(db, appJira, service),
    actions: createAgentActions({
      db: db.readOnly(),
      user: readJira,
      service: new LabService(db.readOnly(), readJira, sample),
      now: () => "2026-11-18T10:00:00.000Z",
    }),
    items,
    records,
    async setHold(state, primaryKey) {
      await db.putContainment(SITE, state);
      const item = items.get(state.lotIssueId)!;
      if (!item.fields.labels.includes(HELD_LABEL)) item.fields.labels.push(HELD_LABEL);
      item.properties = { ...(item.properties ?? {}), "asfound-containment": mirror(state, evidenceLinkOf(primaryKey)) };
    },
    async writeMeasurement(lotId, rowId, update) {
      const row = (await db.listMeasurements(SITE)).find((entry) => entry.lot === lotId && entry.id === rowId);
      assert(row, `measurement ${rowId} in ${lotId}`);
      await db.putMeasurements(SITE, [{ lotIssueId: lotIssueIdOf(records, lotId), row: update(row) }]);
    },
  };
}

function mappedFromSample(sample: Sample) {
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    ready: true,
    issueId: String(200 + index),
    issueKey: `LAB-${index + 1}`,
  }));
  const lab = sample.lab();
  return { records, measurements: lab.measurements, checks: lab.checks ?? [] };
}

const instrumentA: Instrument = { id: "BAL-01", kind: "instrument", unit: "mg", resolution: 0.1 };
const instrumentB: Instrument = { id: "REF-01", kind: "instrument", unit: "mg" };
const failedCalibration = (id: string, instrumentId: string, day: string): Calibration => ({
  id,
  instrumentId,
  at: `2026-08-${day}T00:00:00.000Z`,
  link: "offset",
  result: "fail",
  asFound: 8,
  asFoundU: 0.5,
  k: 2,
  adjusted: false,
  validUntil: `2027-08-${day}T00:00:00.000Z`,
});
const reading = (
  id: string,
  instrumentId: string,
  lotId: string,
  wide: boolean,
  U: number,
  guarded: boolean,
): Measurement => ({
  id,
  instrumentId,
  at: "2026-08-10T00:00:00.000Z",
  value: 100,
  lower: wide ? 80 : 95,
  upper: wide ? 120 : 105,
  U,
  k: 2,
  decisionRule: guarded ? { kind: "guarded", guardBand: 1 } : { kind: "simple" },
  lot: lotId,
  customer: "Customer A",
  shipped: false,
});

async function twoCauseWorld(clearLimit?: "BAL-01" | "REF-01"): Promise<World> {
  const calibrations = [
    failedCalibration("CAL-FAIL-1", "BAL-01", "01"),
    failedCalibration("CAL-FAIL-2", "REF-01", "02"),
  ];
  const measurements = [
    reading("M-1", "BAL-01", "LOT-1", clearLimit === "BAL-01", 2, true),
    reading("M-2", "REF-01", "LOT-1", clearLimit === "REF-01", 1, false),
  ];
  const sample: Sample = {
    name: "Two-failure release readiness lab",
    lab: () => ({ instruments: [instrumentA, instrumentB], calibrations, measurements, checks: [] as AcceptedCheck[] }),
    failure: { instrumentId: "BAL-01", at: "2026-08-01T00:00:00.000Z", asFound: 4, asFoundU: 0.5, k: 2, dateSource: "test" },
    failureId: "CAL-FAIL-1",
    failureLink: "offset",
    events: [],
  };
  const lotRecord: Lot = {
    id: "LOT-1",
    customer: "Customer A",
    shipped: false,
    instrumentIds: ["BAL-01", "REF-01"],
    specifications: [
      { instrumentId: "BAL-01", lower: 95, upper: 105, U: 2, k: 2, decisionRule: { kind: "guarded" as const, guardBand: 1 } },
      { instrumentId: "REF-01", lower: 95, upper: 105, U: 1, k: 2, decisionRule: { kind: "simple" as const } },
    ].map((spec) => (spec.instrumentId === clearLimit ? { ...spec, lower: 80, upper: 120 } : spec)),
  };
  const records: MappedRecord[] = [
    { record: { version: 1, kind: "instrument", sample: true, data: instrumentA }, issueId: "101", issueKey: "LAB-1", ready: true },
    { record: { version: 1, kind: "instrument", sample: true, data: instrumentB }, issueId: "102", issueKey: "LAB-2", ready: true },
    { record: { version: 1, kind: "calibration", sample: true, data: calibrations[0] }, issueId: "201", issueKey: "LAB-3", ready: true },
    { record: { version: 1, kind: "calibration", sample: true, data: calibrations[1] }, issueId: "202", issueKey: "LAB-4", ready: true },
    { record: { version: 1, kind: "lot", sample: true, data: lotRecord }, issueId: "301", issueKey: "LAB-5", ready: true },
  ];
  return makeWorld(sample, records, measurements, []);
}

async function v3World(): Promise<World> {
  const { records, measurements, checks } = mappedFromSample(SAMPLES["mass-v3"]);
  return makeWorld(SAMPLES["mass-v3"], records, measurements, checks);
}

async function run(world: World, issueId: string) {
  return (await world.actions("run_lookback", { issueId }, SITE)) as { report: LookBackReport; revision: string };
}

type Hold = NonNullable<ContainmentRecord["hold"]>;
function holdFrom(
  calibrationIssueId: string,
  evidence: { report: LookBackReport; revision: string },
  extra: Partial<Hold> = {},
): Hold {
  return {
    calibrationIssueId,
    hash: evidence.report.hash,
    revision: evidence.revision,
    calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
    generation: `g-${calibrationIssueId}`,
    by: "holder-1",
    signer: "signer-1",
    ready: true,
    ...extra,
  };
}

async function readiness(world: World, lotId: string, lotAccess?: Parameters<LabService["panel"]>[4]) {
  const view = await world.service.panel(SITE, lotIssueIdOf(world.records, lotId), undefined, undefined, lotAccess);
  assert.ok(view.lotContext, `${lotId}: lot context`);
  return { context: view.lotContext, ...releaseReadiness(view.lotContext) };
}

async function heroWorld(): Promise<World> {
  const world = await v3World();
  const failure = world.records.find(
    (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES["mass-v3"].failureId,
  )!;
  await world.setHold(
    {
      version: 1,
      lotId: "GP-26Q4",
      lotIssueId: lotIssueIdOf(world.records, "GP-26Q4"),
      hold: holdFrom(failure.issueId!, await run(world, failure.issueId!)),
    },
    failure.issueKey!,
  );
  return world;
}

async function correctHero(world: World) {
  await world.writeMeasurement("GP-26Q2", "GP-BAL01-03", (row) => ({ ...row, value: 100015 }));
  await world.writeMeasurement("GP-26Q4", "GP-BAL01-20", (row) => ({ ...row, value: 100034 }));
}

async function twoHolds(world: World, primary: Partial<Hold>, additional: Partial<Hold>): Promise<void> {
  await world.setHold(
    {
      version: 1,
      lotId: "LOT-1",
      lotIssueId: "301",
      hold: holdFrom("201", await run(world, "201"), primary),
      additionalHolds: [
        holdFrom("202", await run(world, "202"), { by: "holder-2", signer: "signer-2", ...additional }),
      ],
    },
    "LAB-3",
  );
}

test("release readiness agrees with validateRelease on each parity state", async () => {
  const rows: string[] = [];
  const check = async (name: string, world: World, lotId: string, expected: { allowed: boolean; steps: RegExp[] }) => {
    const result = await readiness(world, lotId);
    const allowed = await world.containment.validateRelease(SITE, lotIssueIdOf(world.records, lotId), "Done");
    assert.equal(allowed, expected.allowed, `${name}: validator verdict`);
    assert.equal(
      result.readiness === "met",
      allowed,
      `${name}: readiness ${result.readiness} disagrees with validateRelease allowed=${allowed}`,
    );
    assert.equal(result.readiness, allowed ? "met" : "blocked", `${name}: readiness`);
    const steps = result.steps.map(({ status, action }) => `${status}: ${action}`);
    assert.equal(steps.length, expected.steps.length, `${name}: steps ${JSON.stringify(steps)}`);
    expected.steps.forEach((pattern, index) => assert.match(steps[index], pattern, `${name}: step ${index}`));
    rows.push(`${name}: ${result.readiness} ${allowed}`);
  };

  await check("hero current", await heroWorld(), "GP-26Q4", { allowed: true, steps: [/^Done: CAL-/] });
  {
    const world = await heroWorld();
    await correctHero(world);
    await check("hero expired", world, "GP-26Q4", {
      allowed: false,
      steps: [/^To do: Repair the hold for CAL-\S+\. It covers older evidence/],
    });
  }
  await check("other cause flags without hold", await twoCauseWorld("BAL-01"), "LOT-1", {
    allowed: false,
    steps: [/^To do: Place a hold for CAL-FAIL-2, which flags lot LOT-1/],
  });
  await check("unflagged lot", await v3World(), "GP-26Q1", { allowed: true, steps: [] });
  {
    const unflagged = await readiness(await v3World(), "GP-26Q1");
    const view = render(<ReleaseBlockers lot={unflagged.context} />);
    assert.match(view.container.textContent!, /No source calibration flags this lot, and no hold is recorded for it\./);
    view.unmount();
  }
  {
    const world = await twoCauseWorld();
    await twoHolds(world, {}, { signer: undefined });
    await check("hold awaiting approval at another source", world, "LOT-1", {
      allowed: false,
      steps: [/^To do: Approve the hold for CAL-FAIL-2\.$/, /^Done: CAL-FAIL-1: current/],
    });
  }
  {
    const world = await twoCauseWorld();
    world.items.get("301")!.fields.labels.push(HELD_LABEL);
    await check("orphan Jira hold marker", world, "LOT-1", {
      allowed: false,
      steps: [
        /^To do: Repair the Jira hold marker on lot LOT-1/,
        /^To do: Place a hold for CAL-FAIL-1/,
        /^To do: Place a hold for CAL-FAIL-2/,
      ],
    });
  }
  {
    const world = await twoCauseWorld();
    await world.setHold(
      {
        version: 1,
        lotId: "LOT-1",
        lotIssueId: "301",
        hold: holdFrom("201", await run(world, "201")),
      },
      "LAB-3",
    );
    const lotIssue = world.items.get("301")!;
    lotIssue.fields.labels = lotIssue.fields.labels.filter((label) => label !== HELD_LABEL);
    await check("broken primary hold with an unheld second source", world, "LOT-1", {
      allowed: false,
      steps: [
        /^To do: Repair the hold for CAL-FAIL-1/,
        /^To do: Place a hold for CAL-FAIL-2/,
      ],
    });
  }
  {
    const world = await twoCauseWorld("REF-01");
    await twoHolds(world, {}, { hash: "0".repeat(64) });
    await check("stale hold whose source no longer flags", world, "LOT-1", {
      allowed: false,
      steps: [/^To do: Clear the stale hold from CAL-FAIL-2\. It no longer flags lot LOT-1\.$/, /^Done: CAL-FAIL-1: current/],
    });
  }
  {
    const world = await twoCauseWorld();
    await twoHolds(world, { by: FIXTURE_HOLDER }, {});
    await check("fictional primary outside the fixture evidence", world, "LOT-1", {
      allowed: false,
      steps: [/^To do: Repair the hold for CAL-FAIL-1 before approval\.$/, /^Done: CAL-FAIL-2: current/],
    });
  }
  {
    const world = await twoCauseWorld();
    await twoHolds(world, { signer: "holder-1" }, {});
    await check("self-approved primary hold", world, "LOT-1", {
      allowed: false,
      steps: [/^To do: Repair the hold for CAL-FAIL-1 before approval\.$/, /^Done: CAL-FAIL-2: current/],
    });
  }
  {
    const world = await twoCauseWorld();
    await twoHolds(world, { ready: false }, {});
    await check("interrupted primary approval", world, "LOT-1", {
      allowed: false,
      steps: [/^To do: Finish the interrupted approval for CAL-FAIL-1\.$/, /^Done: CAL-FAIL-2: current/],
    });
  }
  {
    const failureId = "CAL-READINESS-FIXTURE-A";
    const otherFailureId = "CAL-READINESS-FIXTURE-B";
    const sample: Sample = {
      name: "Fictional primary readiness lab",
      lab: () => ({
        instruments: [instrumentA, instrumentB],
        calibrations: [failedCalibration(otherFailureId, "REF-01", "02")],
        measurements: [
          reading("M-1", "BAL-01", FIXTURE_HOLD_LOT, false, 2, true),
          reading("M-2", "REF-01", FIXTURE_HOLD_LOT, false, 1, false),
        ],
        checks: [] as AcceptedCheck[],
      }),
      failure: { instrumentId: "BAL-01", at: "2026-08-01T00:00:00.000Z", asFound: 8, asFoundU: 0.5, k: 2, dateSource: "test" },
      failureId,
      failureLink: "offset",
      events: [],
    };
    // Registered so the fictional primary hold matches the fixture evidence, as in the Rovo parity test.
    const registry = SAMPLES as unknown as Record<string, Sample>;
    const sampleKey = "release-readiness-fixture";
    assert.equal(Object.hasOwn(registry, sampleKey), false);
    registry[sampleKey] = sample;
    try {
      const { records, measurements, checks } = mappedFromSample(sample);
      const world = await makeWorld(sample, records, measurements, checks);
      const issueOf = (id: string) =>
        records.find((entry) => entry.record.kind === "calibration" && entry.record.data.id === id)!;
      const primary = issueOf(failureId);
      const additional = issueOf(otherFailureId);
      await world.setHold(
        {
          version: 1,
          lotId: FIXTURE_HOLD_LOT,
          lotIssueId: lotIssueIdOf(records, FIXTURE_HOLD_LOT),
          hold: holdFrom(primary.issueId!, await run(world, primary.issueId!), { by: FIXTURE_HOLDER }),
          additionalHolds: [
            holdFrom(additional.issueId!, await run(world, additional.issueId!), { by: "holder-2", signer: "signer-2" }),
          ],
        },
        primary.issueKey!,
      );
      await check("valid fictional primary with a valid additional hold", world, FIXTURE_HOLD_LOT, {
        allowed: true,
        steps: [/^Done: CAL-READINESS-FIXTURE-A: current/, /^Done: CAL-READINESS-FIXTURE-B: current/],
      });
    } finally {
      delete registry[sampleKey];
    }
  }

  assert.deepEqual(rows, [
    "hero current: met true",
    "hero expired: blocked false",
    "other cause flags without hold: blocked false",
    "unflagged lot: met true",
    "hold awaiting approval at another source: blocked false",
    "orphan Jira hold marker: blocked false",
    "broken primary hold with an unheld second source: blocked false",
    "stale hold whose source no longer flags: blocked false",
    "fictional primary outside the fixture evidence: blocked false",
    "self-approved primary hold: blocked false",
    "interrupted primary approval: blocked false",
    "valid fictional primary with a valid additional hold: met true",
  ]);
});

test("a released lot flagged with no hold escalates with the exact council sentence", async () => {
  const world = await v3World();
  const lotId = "GP-26Q4";
  world.items.get(lotIssueIdOf(world.records, lotId))!.fields.status = { name: "Done" };
  const { context } = await readiness(world, lotId);
  const view = render(<ReleaseBlockers released lot={context} />);
  const content = view.container.textContent!;
  assert.equal(
    Array.from(view.getByRole("region").querySelectorAll("p")).find((p) => p.textContent?.includes("Escalate to Quality"))?.textContent,
    "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.",
  );
  assert.match(content, /To do: Place a hold for CAL-\S+, which flags lot GP-26Q4 with no hold recorded\./);
});

test("the hero correction visibly turns lot GP-26Q4 from met to blocked by its stale approval", async () => {
  const world = await heroWorld();
  const before = await readiness(world, "GP-26Q4");
  const first = render(<ReleaseBlockers lot={before.context} />);
  assert.match(first.container.textContent!, /Evidence requirements met\./);
  assert.ok(first.container.querySelector("[data-readiness=met]") !== null);
  first.unmount();

  await correctHero(world);
  assert.equal(await world.containment.validateRelease(SITE, lotIssueIdOf(world.records, "GP-26Q4"), "Done"), false);
  const after = await readiness(world, "GP-26Q4");
  const second = render(<ReleaseBlockers lot={after.context} />);
  const content = second.container.textContent!;
  assert.match(content, /Blocked\./);
  assert.match(
    content,
    /To do: Repair the hold for CAL-\S+\. It covers older evidence\./,
  );
  assert.doesNotMatch(content, /Evidence requirements met|Escalate to Quality/);
});

test("a lot viewer who cannot see a source calibration never sees the evidence requirements met", async () => {
  const world = await twoCauseWorld();
  await twoHolds(world, {}, {});
  assert.equal(await world.containment.validateRelease(SITE, "301", "Done"), true);
  assert.equal((await readiness(world, "LOT-1")).readiness, "met");
  const hidden = await readiness(world, "LOT-1", {
    actor: "viewer-1",
    async readIssue(id: string) {
      const issue = world.items.get(id);
      if (id === "202" || !issue) throw new EvidenceUnavailable();
      return issue;
    },
  });
  assert.equal(hidden.context.releaseBlocked, false);
  assert.ok(hidden.context.revision === undefined);
  assert.equal(hidden.readiness, "unchecked");
  const view = render(<ReleaseBlockers lot={hidden.context} />);
  assert.match(view.container.textContent!, /Not confirmed\. Some sources could not be checked/);
  assert.doesNotMatch(view.container.textContent!, /Evidence requirements met/);
});

test("a settled Done lot escalates stale evidence without changing the Jira issue or hold history", async () => {
  const world = await heroWorld();
  const lotId = "GP-26Q4";
  const issueId = lotIssueIdOf(world.records, lotId);
  const issue = world.items.get(issueId)!;
  assert.equal(await world.containment.validateRelease(SITE, issueId, "Done"), true);
  issue.fields.status = { name: "Done", id: "10005" };
  const transition = { id: "1", from: "10003" };
  assert.equal(await world.containment.queueReleaseGuard(SITE, issueId, transition), true);
  await world.containment.revertRelease(SITE, issueId, transition, () => "/lab");
  assert.equal(issue.fields.status.name, "Done");

  const approved = await readiness(world, lotId);
  const view = render(<ReleaseBlockers released lot={approved.context} />);
  assert.match(view.container.textContent!, /Evidence requirements met/);
  assert.doesNotMatch(view.container.textContent!, /Escalate to Quality/);

  await correctHero(world);
  const before = world.sql.db.prepare("SELECT total_changes() AS count").get();
  const after = await readiness(world, lotId);
  view.rerender(<ReleaseBlockers released lot={after.context} />);
  const content = view.container.textContent!;
  assert.match(content, /Jira status Done\./);
  assert.equal(
    Array.from(view.getByRole("region").querySelectorAll("p")).find((p) => p.textContent?.includes("Escalate to Quality"))?.textContent,
    "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.",
  );
  assert.match(content, /withdraw obsolete drafts/i);
  assert.match(content, /Repair the hold for CAL-\S+/);
  assert.doesNotMatch(content, /Evidence requirements met|already shipped|recalled|after release|stand between this lot/i);
  assert.equal(view.getAllByRole("listitem").length, 1);
  assert.deepEqual(world.sql.db.prepare("SELECT total_changes() AS count").get(), before);
  assert.equal(issue.fields.status.name, "Done");

  issue.fields.status = { name: "Held", id: "10003" };
  await world.containment.queueReleaseGuard(SITE, issueId, transition);
  await world.containment.revertRelease(SITE, issueId, transition, () => "/lab");
  const held = await readiness(world, lotId);
  assert.equal(held.context.status, "Held");
  view.rerender(<ReleaseBlockers lot={held.context} />);
  assert.match(view.container.textContent!, /Jira status Held/);
  assert.doesNotMatch(view.container.textContent!, /Escalate to Quality|moved back|reopened/i);
});

test("an incomplete Done snapshot reports unknown approval without attributing a hidden source", async () => {
  const world = await twoCauseWorld();
  await twoHolds(world, {}, {});
  world.items.get("301")!.fields.status = { name: "Done" };
  await world.writeMeasurement("LOT-1", "M-2", (row) => ({ ...row, value: 101 }));
  const { context } = await readiness(world, "LOT-1", {
    actor: "viewer-1",
    async readIssue(id: string) {
      const issue = world.items.get(id);
      if (id === "202" || !issue) throw new EvidenceUnavailable();
      return issue;
    },
  });
  assert.equal(context.revision, undefined);
  assert.equal(context.releaseBlocked, true);
  const view = render(<ReleaseBlockers released lot={context} />);
  assert.equal(view.getByRole("region").dataset.readiness, "unchecked");
  assert.match(view.container.textContent!, /Jira status Done/);
  assert.match(view.container.textContent!, /Not confirmed\. Ask a qualified reviewer to verify approval against the current evidence/);
  assert.doesNotMatch(view.container.textContent!, /CAL-FAIL-2|LAB-4|Escalate to Quality|approval covers older evidence|Repair the hold/i);
});

test("Done evidence review keeps independent causes and does not invent an earlier approval for an unsigned hold", async () => {
  const world = await twoCauseWorld();
  await twoHolds(world, { signer: undefined }, {});
  world.items.get("301")!.fields.status = { name: "Done" };
  await world.writeMeasurement("LOT-1", "M-2", (row) => ({ ...row, value: 101 }));
  const { context } = await readiness(world, "LOT-1");
  const view = render(<ReleaseBlockers released lot={context} />);
  assert.ok(view.container.textContent!.includes("This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold."));
  const steps = view.getAllByRole("listitem");
  assert.equal(steps.length, 2);
  assert.match(steps[0].textContent!, /Repair the hold for CAL-FAIL-1/);
  assert.doesNotMatch(steps[0].textContent!, /its approval|approve.*again/i);
  assert.match(steps[1].textContent!, /Repair the hold for CAL-FAIL-2/);
  assert.doesNotMatch(view.container.textContent!, /Its approval covers older evidence/);

  view.rerender(<ReleaseBlockers lot={{ ...context, status: "Held" }} />);
  const heldStep = view.getAllByRole("listitem")[0].textContent!;
  assert.match(heldStep, /Repair the hold for CAL-FAIL-1/);
  assert.doesNotMatch(heldStep, /its approval|approve.*again/i);
});

test("Done evidence review follows restoration, a new hold generation and renewed approval", async () => {
  const world = await heroWorld();
  const lotId = "GP-26Q4";
  const issueId = lotIssueIdOf(world.records, lotId);
  world.items.get(issueId)!.fields.status = { name: "Done" };
  await correctHero(world);
  const view = render(<ReleaseBlockers released lot={(await readiness(world, lotId)).context} />);
  assert.match(view.container.textContent!, /Escalate to Quality/);

  const originals = SAMPLES["mass-v3"].lab().measurements;
  for (const id of ["GP-BAL01-03", "GP-BAL01-20"]) {
    const original = originals.find((row) => row.id === id)!;
    await world.writeMeasurement(original.lot, id, () => original);
  }
  view.rerender(<ReleaseBlockers released lot={(await readiness(world, lotId)).context} />);
  assert.match(view.container.textContent!, /Evidence requirements met/);
  assert.doesNotMatch(view.container.textContent!, /Escalate to Quality/);

  await correctHero(world);
  const failure = world.records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId)!;
  const replacement = holdFrom(failure.issueId!, await run(world, failure.issueId!), {
    generation: "replacement", signer: undefined,
  });
  await world.setHold({ version: 1, lotId, lotIssueId: issueId, hold: replacement }, failure.issueKey!);
  view.rerender(<ReleaseBlockers released lot={(await readiness(world, lotId)).context} />);
  assert.match(view.container.textContent!, /Escalate to Quality/);
  assert.match(view.container.textContent!, /Approve the hold for/);
  assert.doesNotMatch(view.container.textContent!, /older evidence|Evidence requirements met/);

  await world.setHold({ version: 1, lotId, lotIssueId: issueId, hold: { ...replacement, signer: "signer-2" } }, failure.issueKey!);
  view.rerender(<ReleaseBlockers released lot={(await readiness(world, lotId)).context} />);
  assert.match(view.container.textContent!, /Evidence requirements met/);
  assert.doesNotMatch(view.container.textContent!, /Escalate to Quality|older evidence/);
});

test("a released lot whose stale source no longer flags it stops escalating and keeps the clear step", () => {
  const context = lot([source("1", "stale", { clearable: true })], { status: "Done", approval: "stale" });
  const view = render(<ReleaseBlockers lot={context} released />);
  const content = view.container.textContent!;
  assert.match(content, /Blocked\./);
  assert.match(content, /To do: Clear the stale hold from CAL-1\. It no longer flags lot LOT-9\./);
  assert.doesNotMatch(content, /Escalate to Quality|This lot is in a release status/);
});

test("a released lot with no hold and no flagged readings never escalates", () => {
  const context = lot([], { status: "Done", held: false, approval: "none", releaseBlocked: false });
  const view = render(<ReleaseBlockers released lot={context} />);
  assert.match(view.container.textContent!, /Evidence requirements met\. No source calibration flags this lot, and no hold is recorded for it\./);
  assert.doesNotMatch(view.container.textContent!, /Escalate to Quality/);
});

test("a damaged held label on a released flagged lot escalates and still asks for the hold repair", async () => {
  const world = await heroWorld();
  const lotId = "GP-26Q4";
  const issueId = lotIssueIdOf(world.records, lotId);
  const issue = world.items.get(issueId)!;
  assert.equal(await world.containment.validateRelease(SITE, issueId, "Done"), true);
  issue.fields.status = { name: "Done", id: "10005" };
  issue.fields.labels = issue.fields.labels.filter((label) => label !== HELD_LABEL);
  const after = await readiness(world, lotId);
  const view = render(<ReleaseBlockers lot={after.context} released />);
  assert.equal(
    Array.from(view.getByRole("region").querySelectorAll("p")).find((p) => p.textContent?.includes("Escalate to Quality"))?.textContent,
    "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.",
  );
  assert.match(view.container.textContent!, /Repair the hold for CAL-\S+ before approval\./);
});
