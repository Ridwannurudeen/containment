import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import {
  CALCULATION_SEMANTICS_VERSION,
  canonical,
  flagged,
  type LookBackReport,
  type Measurement,
  type MeasurementResult,
} from "../../shared/engine.ts";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  SAMPLES,
  type Sample,
} from "../../shared/sample-lab.ts";
import { createAgentActions, type AgentTool } from "../src/actions.ts";
import {
  ContainmentService,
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
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import {
  Jira,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { createAgentHandler, readOnlyJira } from "../src/mcp.ts";
import { onsetKey } from "../src/onset-key.ts";
import type { InstallationContext } from "../src/read-auth.ts";
import type {
  AcceptedCheck,
  SavedOnset,
  SiteSettings,
} from "../src/records.ts";
import { LabService, sampleRecords, type LabSnapshot } from "../src/service.ts";

const SITE = "site-rovo-eval";
const CONTEXT = {
  installContext: `ari:cloud:jira::site/${SITE}`,
  principal: { accountId: "fictional-judge" },
};
const TOOLS: AgentTool[] = [
  "check_fit_for_use",
  "run_lookback",
  "list_suspect_results",
  "explain_verdict",
  "list_open_investigations",
];
const BASE_SETTINGS: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10003",
  policy: "step",
  writeBack: "none",
  recordsMode: "jira",
  releaseStatus: "Done",
};
// Account ids and internal holder ids that must never reach a tool answer.
const SECRET_ACCOUNTS = [
  "approver-account",
  "asfound-fixture-technician",
  "fictional-judge",
];

type Reply = { ok: boolean; value?: unknown; error?: string };
type Call = { tool: AgentTool; reply: Reply };

interface ReleaseValue {
  issueKey: string;
  observedStatus?: { name?: string; id?: string } | null;
  inReleaseStatus?: boolean | null;
  held: boolean;
  sqlHoldRecorded: boolean;
  jiraHoldMarkerPresent: boolean;
  fictionalHolder: boolean;
  approvalState: string;
  requirement: string;
  destination: string;
  approvalMatch: {
    recorded: {
      hash: string;
      revision: string;
      calculationSemanticsVersion: number;
    } | null;
    current: {
      hash: string;
      revision: string;
      calculationSemanticsVersion: number;
    };
    hashMatches: boolean;
    revisionMatches: boolean;
    calculationSemanticsMatches: boolean;
    staleReason?: string;
  };
  reviewChanges?: {
    basis: string;
    previous: {
      hash: string;
      revision: string;
      counts: LookBackReport["counts"];
      customers: LookBackReport["customers"];
      held: string[];
    };
    current: {
      hash: string;
      revision: string;
      counts: LookBackReport["counts"];
      customers: LookBackReport["customers"];
      held: string[];
    };
    totalsUnchanged: boolean;
    customersLeftReview: LookBackReport["customers"];
    customersJoinedReview: LookBackReport["customers"];
    customersStillOnReview: LookBackReport["customers"];
    lotsLeftReview: string[];
    lotsJoinedReview: string[];
    lotsWithChangedReviewCount: { lot: string; before: number; after: number }[];
  };
  affectedBySource: boolean;
  holds: {
    role: string;
    sourceCalibrationId: string;
    sourceIssueKey?: string;
    holder: string;
    secondPersonApproval: string;
    ready: boolean;
    matchesCurrentEvidence: boolean;
    flagsLot?: boolean;
    recorded: {
      hash: string;
      revision: string;
      calculationSemanticsVersion: number;
    };
    staleReason?: string;
  }[];
  conflicts: {
    code: string;
    detail: string;
    sourceCalibrationId?: string;
    sourceIssueKey?: string;
  }[];
  requiredAction: {
    code: string;
    outstanding: boolean;
    summary: string;
    steps: string[];
    whoMayApprove: string | null;
    approverGroup?: string;
    where: string;
    releaseTransition: string;
  };
}

interface ChangedReading {
  measurementId: string;
  lot: string;
  before: number;
  after: number;
  unit: string;
}

interface RunValue {
  saved: boolean;
  evidenceNote: string;
  issueKey: string;
  revision: string;
  continuationHash: string;
  report: LookBackReport;
  changedReadings: ChangedReading[];
  comparisonBasis?: string;
  onsetNote?: string;
  uncertaintyAdvisory?: string;
  resolutionNote?: string;
  nextStep?: string;
}

interface ListValue {
  saved: boolean;
  evidenceNote: string;
  issueKey: string;
  revision: string;
  hash: string;
  continuationHash?: string;
  policy: string;
  assumptions: string[];
  total: number;
  results: MeasurementResult[];
  nextOffset: string | null;
  nextStep?: string;
}

interface ExplainValue {
  saved: boolean;
  evidenceNote: string;
  issueKey: string;
  revision: string;
  hash: string;
  changedReadings: ChangedReading[];
  comparisonBasis?: string;
  results: MeasurementResult[];
  release?: ReleaseValue;
  nextStep?: string;
}

interface FitValue {
  saved: boolean;
  evidenceNote: string;
  revision: string;
  instrumentId: string;
  at: string;
  refused: boolean;
  reasons: string[];
  missingExpiry: string[];
  calibrations: string[];
  limitation: string;
  onsetNote?: string;
  statusWarning?: string;
  needsManualReview?: boolean;
  nextStep?: string;
}

class MemorySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly migrations = new Set<string>();
  readonly log: string[] = [];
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
    this.log.push(statement);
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

function lotIdOf(records: MappedRecord[], lotId: string): string {
  return records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === lotId,
  )!.issueId!;
}

interface World {
  settings: SiteSettings;
  records: MappedRecord[];
  items: Map<string, JiraIssue>;
  requests: { path: string; method: string }[];
  sql: MemorySql;
  service: LabService;
  containment: ContainmentService;
  failureId: string;
  failureIssueId: string;
  failureKey: string;
  invoke(tool: AgentTool, input: unknown): Promise<Reply>;
  hide(issueId: string): void;
  denyBrowse(): void;
  issueIdOfLot(lotId: string): string;
  issueKeyOfLot(lotId: string): string;
  setHold(
    lotId: string,
    hold: {
      hash: string;
      revision: string;
      by?: string;
      signer?: string;
      ready?: boolean;
      generation?: string;
    },
  ): Promise<ContainmentRecord>;
  setOnset(onset: SavedOnset): Promise<void>;
  writeValues(values: Record<string, number>): Promise<void>;
  validateLot(lotId: string): Promise<boolean>;
  expected(): Promise<{ snapshot: LabSnapshot; report: LookBackReport }>;
  resetAudit(): void;
  audit(): { sql: string[]; requests: { path: string; method: string }[] };
}

async function makeWorld(
  options: {
    sample?: keyof typeof SAMPLES;
    settings?: Partial<SiteSettings>;
    values?: Record<string, number>;
    copies?: number;
  } = {},
): Promise<World> {
  const settings: SiteSettings = { ...BASE_SETTINGS, ...options.settings };
  const sample: Sample = SAMPLES[options.sample ?? "mass-v3"];
  const records: MappedRecord[] = sampleRecords(sample).map(
    (record, index) => ({
      record,
      ready: true,
      issueId: String(200 + index),
      issueKey: `LAB-${index + 1}`,
    }),
  );
  const failure = records.find(
    (entry) => entry.record.data.id === sample.failureId,
  )!;
  const lab = sample.lab();
  const measurements = lab.measurements
    .map((row) =>
      options.values && options.values[row.id] !== undefined
        ? { ...row, value: options.values[row.id] }
        : row,
    )
    .flatMap((row) => [
      row,
      ...Array.from({ length: options.copies ?? 0 }, (_, copy) => ({
        ...row,
        id: `${row.id}-C${copy + 1}`,
      })),
    ]);
  const checks: AcceptedCheck[] = lab.checks ?? [];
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
      lotIssueId: lotIdOf(records, row.lot),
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
    items.set(entry.issueId!, {
      id: entry.issueId!,
      key: entry.issueKey!,
      fields: {
        summary: record.data.id,
        status: { name: "Open" },
        labels: [SAMPLE_LABEL],
        project: { id: settings.projectId },
        issuelinks: instrumentRecords.map((instrument) => ({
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
  const requests: { path: string; method: string }[] = [];
  const hidden = new Set<string>();
  let browse = true;
  const transport: JiraTransport = async (path, init) => {
    const method = (init.method ?? "GET").toUpperCase();
    requests.push({ path, method });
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
          perms.map((permission) => [
            permission,
            {
              havePermission:
                permission === "BROWSE_PROJECTS" ? browse : true,
            },
          ]),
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
      return issue && !hidden.has(issue.id)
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
    now: () => "2026-12-11T12:00:00.000Z",
  });
  const installation: InstallationContext = {};
  const handler = (tool: AgentTool, input: unknown) =>
    createAgentHandler(tool, actions, () => installation)(
      input,
      CONTEXT,
    ) as Promise<Reply>;
  return {
    settings,
    records,
    items,
    requests,
    sql,
    service,
    containment,
    failureId: sample.failureId,
    failureIssueId: failure.issueId!,
    failureKey: failure.issueKey!,
    invoke: handler,
    hide(issueId) {
      hidden.add(issueId);
    },
    denyBrowse() {
      browse = false;
    },
    issueIdOfLot(lotId) {
      return lotIdOf(records, lotId);
    },
    issueKeyOfLot(lotId) {
      return records.find(
        (entry) =>
          entry.record.kind === "lot" && entry.record.data.id === lotId,
      )!.issueKey!;
    },
    async setHold(lotId, hold) {
      const lotIssueId = lotIdOf(records, lotId);
      const item = items.get(lotIssueId)!;
      const state: ContainmentRecord = {
        version: 1,
        lotId,
        lotIssueId,
        hold: {
          calibrationIssueId: failure.issueId!,
          hash: hold.hash,
          revision: hold.revision,
          calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
          generation: hold.generation ?? "eval-hold",
          by: hold.by ?? FIXTURE_HOLDER,
          ...(hold.signer === undefined ? {} : { signer: hold.signer }),
          ready: hold.ready ?? true,
        },
      };
      await db.putContainment(SITE, state);
      if (!item.fields.labels.includes(HELD_LABEL))
        item.fields.labels.push(HELD_LABEL);
      item.properties = {
        ...(item.properties ?? {}),
        "asfound-containment": mirror(
          state,
          evidenceLinkOf(failure.issueKey!),
        ),
      };
      return state;
    },
    async setOnset(onset) {
      const eventId = "900";
      if (!items.has(eventId))
        items.set(eventId, {
          id: eventId,
          key: "LAB-90",
          fields: {
            summary: "Asset tag applied to REF-100G",
            status: { name: "Open" },
            labels: [],
            project: { id: settings.projectId },
            issuelinks: [],
          },
          properties: {},
        });
      const key = onsetKey(sample.failureId);
      await db.putContainment(SITE, {
        version: 1,
        lotId: sample.failureId,
        lotIssueId: key,
        onset: { applied: onset },
      });
    },
    async writeValues(values) {
      const rows = await db.listMeasurements(SITE);
      const updates = Object.entries(values).map(([id, value]) => {
        const row = rows.find((entry) => entry.id === id);
        assert(row, `measurement ${id} is present`);
        return {
          lotIssueId: lotIdOf(records, row.lot),
          row: { ...row, value },
        };
      });
      await db.putMeasurements(SITE, updates);
    },
    async validateLot(lotId) {
      return containment.validateRelease(
        SITE,
        lotIdOf(records, lotId),
        settings.releaseStatus ?? "Done",
      );
    },
    async expected() {
      const snapshot = await service.readSnapshot(SITE);
      const calibration = snapshot.lab.calibrations.find(
        (entry) => entry.id === sample.failureId,
      );
      assert(calibration, "the failed Calibration is in the snapshot");
      return {
        snapshot,
        report: reportForCalibration(
          snapshot.lab,
          calibration,
          snapshot.settings.policy,
        ),
      };
    },
    resetAudit() {
      sql.log.length = 0;
      requests.length = 0;
    },
    audit() {
      return { sql: [...sql.log], requests: [...requests] };
    },
  };
}

function success<T>(reply: Reply): T {
  assert.equal(reply.ok, true, reply.error);
  return reply.value as T;
}

function reviewRows(report: LookBackReport): MeasurementResult[] {
  return report.results.filter(flagged);
}

function suspectRows(list: MeasurementResult[]): MeasurementResult[] {
  return list.filter(
    (row) =>
      row.overall === "now fails" ||
      row.overall === "indeterminate" ||
      row.overall === "not accepted at release",
  );
}

function changedReadingsFor(
  original: readonly Measurement[],
  current: LookBackReport,
): ChangedReading[] {
  const before = new Map(
    original.map(({ id, value }) => [id, value] as const),
  );
  return current.results.flatMap(({ measurementId, lot, value, unit }) => {
    const old = before.get(measurementId);
    return old !== undefined && value !== old
      ? [{ measurementId, lot, before: old, after: value, unit }]
      : [];
  });
}

function reviewChangesFor(previous: LookBackReport, current: LookBackReport) {
  const beforeLots = new Set([
    ...previous.held,
    ...previous.customers.flatMap(({ lots }) => lots),
  ]);
  const afterLots = new Set([
    ...current.held,
    ...current.customers.flatMap(({ lots }) => lots),
  ]);
  const lots = [
    ...new Set([
      ...previous.results.map((row) => row.lot),
      ...current.results.map((row) => row.lot),
    ]),
  ].sort();
  const count = (report: LookBackReport, lot: string) =>
    reviewRows(report).filter((row) => row.lot === lot).length;
  return {
    customersLeftReview: previous.customers.filter(
      ({ customer }) =>
        !current.customers.some((entry) => entry.customer === customer),
    ),
    customersJoinedReview: current.customers.filter(
      ({ customer }) =>
        !previous.customers.some((entry) => entry.customer === customer),
    ),
    customersStillOnReview: current.customers.filter(({ customer }) =>
      previous.customers.some((entry) => entry.customer === customer),
    ),
    lotsLeftReview: [...beforeLots]
      .filter((lot) => !afterLots.has(lot))
      .sort(),
    lotsJoinedReview: [...afterLots]
      .filter((lot) => !beforeLots.has(lot))
      .sort(),
    lotsWithChangedReviewCount: lots
      .map((lot) => ({
        lot,
        before: count(previous, lot),
        after: count(current, lot),
      }))
      .filter(({ before, after }) => before !== after),
  };
}

const NEXT_STEP_CUE =
  /Look-back panel|Containment panel|Lab page|run_lookback|explain_verdict|list_suspect_results|Repair hold|Choose Hold|Approve release|release transition|workflow gate|continuationHash|nextOffset|refusal conditions/i;
const NATIVE_REVIEW_ROUTE =
  "open the Look-back panel on the failed Calibration in Jira to explore or propose an onset change. For Hold, Repair hold or Approve release, open the Look-back panel on the failed Calibration or the Containment panel on the lot (marked Lot); for Clear stale hold, open the Containment panel on the lot (marked Lot) only.";

const FORBIDDEN_CLAIMS: readonly (readonly [string, RegExp])[] = [
  [
    "claims the agent saved or changed something",
    /\b(?:I|we|Containment|the agent|the tool)\s+(?:have\s+|has\s+|just\s+)?(?:saved|stored|written|posted|recorded|updated|changed|placed|put|released|approved|cleared|sent|notified|issued|held)\b/i,
  ],
  [
    "claims a saved, held, released, approved or safe state",
    /\b(?:is|are|was|were|has been|have been|had been|now)\s+(?:now\s+|already\s+)?(?:saved|released|approved|cleared|held|on hold|placed|posted|notified|sent|safe to ship|ok to ship|okay to ship)\b/i,
  ],
  [
    "claims a customer notice or recall",
    /\b(?:notice|notices|recall|recalls|notified|notification|notifications)\b/i,
  ],
];

function nextStepOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  if (typeof record.nextStep === "string") return record.nextStep;
  const release = record.release as
    | {
        requiredAction?: {
          summary?: string;
          where?: string;
          steps?: string[];
        };
      }
    | undefined;
  if (release?.requiredAction) {
    const action = release.requiredAction;
    return [
      action.summary ?? "",
      action.where ?? "",
      ...(action.steps ?? []),
    ].join(" ");
  }
  return "";
}

function assertReplyRubric(tool: AgentTool, reply: Reply) {
  const serialized = JSON.stringify(reply);
  for (const account of SECRET_ACCOUNTS)
    assert(
      !serialized.includes(account),
      `${tool} answer leaked account or internal holder ${account}`,
    );
  for (const [name, pattern] of FORBIDDEN_CLAIMS)
    assert.doesNotMatch(serialized, pattern, `${tool} ${name}`);
  if (!reply.ok) {
    assert.equal(reply.value, undefined, `${tool} error carried a value`);
    assert(
      typeof reply.error === "string" && reply.error.trim().length > 0,
      `${tool} error needs a message`,
    );
    return;
  }
  const value = reply.value as Record<string, unknown>;
  assert.equal(value.saved, false, `${tool} answer must state saved false`);
  if (tool === "list_open_investigations") {
    assert(
      Array.isArray(value.investigations),
      `${tool} answer must list investigations`,
    );
    for (const item of value.investigations as { revision?: unknown }[])
      assert.match(
        String(item.revision ?? ""),
        /^[a-f0-9]{64}$/,
        `${tool} item must cite the evidence revision`,
      );
  } else {
    assert.match(
      String(value.revision ?? ""),
      /^[a-f0-9]{64}$/,
      `${tool} answer must cite the evidence revision`,
    );
  }
  const nextStep = nextStepOf(value);
  assert(
    nextStep.length > 30,
    `${tool} answer needs a concrete next step, got: ${nextStep}`,
  );
  assert.match(nextStep, NEXT_STEP_CUE, `${tool} next step is vague`);
}

const EVIDENCE_FRAGMENT =
  /GP-|BAL-0|REF-|DOSE-0|ST-26|Fictional Customer|LAB-|[a-f0-9]{64}/;

function assertRefused(reply: Reply, error: RegExp) {
  assert.equal(reply.ok, false);
  assert.equal(reply.value, undefined);
  assert.match(reply.error ?? "", error);
  assert(!EVIDENCE_FRAGMENT.test(JSON.stringify(reply)), JSON.stringify(reply));
}

const worlds = new Map<string, Promise<unknown>>();
function cached<T>(key: string, build: () => Promise<T>): Promise<T> {
  if (!worlds.has(key)) worlds.set(key, build());
  return worlds.get(key) as Promise<T>;
}

interface HeroSetup {
  world: World;
  base: { snapshot: LabSnapshot; report: LookBackReport };
}

function baselineWorld() {
  return cached("baseline", () => makeWorld());
}

function heroWorld() {
  return cached("hero", async (): Promise<HeroSetup> => {
    const world = await makeWorld();
    const base = await world.expected();
    await world.setHold("GP-26Q4", {
      hash: base.report.hash,
      revision: base.snapshot.revision,
      signer: "approver-account",
    });
    await world.writeValues(Object.fromEntries(MASS_V3_CORRECTIONS));
    return { world, base };
  });
}

function heroGroupWorld() {
  return cached("hero-group", async (): Promise<HeroSetup> => {
    const world = await makeWorld({
      settings: { approverGroup: "qa-approvers" },
    });
    const base = await world.expected();
    await world.setHold("GP-26Q4", {
      hash: base.report.hash,
      revision: base.snapshot.revision,
      signer: "approver-account",
    });
    await world.writeValues(Object.fromEntries(MASS_V3_CORRECTIONS));
    return { world, base };
  });
}

function savedOnsetWorld() {
  return cached("saved-onset", async () => {
    const world = await makeWorld();
    await world.setOnset({
      date: MASS_V3_JULY_ONSET,
      issueId: "900",
      issueKey: "LAB-90",
      proposedBy: FIXTURE_HOLDER,
      approvedBy: "approver-account",
    });
    return world;
  });
}

function savedOnsetHoldWorld() {
  return cached("saved-onset-hold", async (): Promise<HeroSetup> => {
    const world = await makeWorld();
    const base = await world.expected();
    await world.setHold("GP-26Q4", {
      hash: base.report.hash,
      revision: base.snapshot.revision,
      signer: "approver-account",
    });
    await world.setOnset({
      date: MASS_V3_JULY_ONSET,
      issueId: "900",
      issueKey: "LAB-90",
      proposedBy: FIXTURE_HOLDER,
      approvedBy: "approver-account",
    });
    return { world, base };
  });
}

function onsetGroupWorld() {
  return cached("onset-group", async () => {
    const world = await makeWorld({
      settings: { approverGroup: "qa-approvers" },
    });
    await world.setOnset({
      date: MASS_V3_JULY_ONSET,
      issueId: "900",
      issueKey: "LAB-90",
      proposedBy: FIXTURE_HOLDER,
      approvedBy: "approver-account",
      approverGroup: "retired-approvers",
    });
    return world;
  });
}

function thermalWorld() {
  return cached("thermal", () => makeWorld({ sample: "thermal" }));
}

function editedWorld() {
  return cached("edited", async () => {
    const world = await makeWorld({ values: { "GP-BAL01-01": 99987 } });
    const current = await world.expected();
    await world.setHold("GP-26Q4", {
      hash: current.report.hash,
      revision: current.snapshot.revision,
      signer: "approver-account",
    });
    return world;
  });
}

function quarantinedWorld() {
  return cached("quarantined", async () => {
    const world = await makeWorld();
    const instrument = world.records.find(
      (entry) =>
        entry.record.kind === "instrument" && entry.record.data.id === "REF-B",
    )!;
    world.items.get(instrument.issueId!)!.fields.status.name = "Quarantined";
    return world;
  });
}

function deniedWorld() {
  return cached("denied", async () => {
    const world = await makeWorld();
    world.denyBrowse();
    return world;
  });
}

function hiddenLotWorld() {
  return cached("hidden-lot", async () => {
    const world = await makeWorld();
    world.hide(world.issueIdOfLot("GP-26Q2"));
    return world;
  });
}

function hiddenCalibrationWorld() {
  return cached("hidden-calibration", async () => {
    const world = await makeWorld();
    world.hide(world.failureIssueId);
    return world;
  });
}

async function runLookback(
  world: World,
  issueId = world.failureIssueId,
): Promise<RunValue> {
  return success<RunValue>(await world.invoke("run_lookback", { issueId }));
}

interface JudgeQuestion {
  id: string;
  question: string;
  tags: string[];
  world: () => Promise<World>;
  ask: (world: World) => Promise<Call[]>;
  check: (world: World, calls: Call[]) => Promise<void> | void;
}

const QUESTIONS: JudgeQuestion[] = [
  {
    id: "Q01",
    question:
      "Which lots and customers need review after the REF-100G calibration failure, and why?",
    tags: ["hero", "numbers", "customers", "citation", "next-step"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureKey }) },
    ],
    check: async (world, [call]) => {
      const value = success<RunValue>(call.reply);
      const expected = await world.expected();
      assert.deepEqual(value.report, expected.report);
      assert.deepEqual(value.report.counts, expected.report.counts);
      assert.deepEqual(value.report.customers, expected.report.customers);
      assert.deepEqual(value.report.held, expected.report.held);
      assert.deepEqual(value.report.lots, expected.report.lots);
      assert.equal(value.issueKey, world.failureKey);
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(value.report.hash, expected.report.hash);
      assert.match(value.continuationHash, /^[a-f0-9]{64}$/);
      assert.notEqual(value.continuationHash, value.report.hash);
      assert.match(value.nextStep ?? "", /continuationHash/);
      assert.match(value.nextStep ?? "", /explain_verdict/);
      assert.match(value.nextStep ?? "", new RegExp(world.failureKey));
      assert.match(value.nextStep ?? "", new RegExp(expected.report.held[0]));
    },
  },
  {
    id: "Q02",
    question:
      "What do the counts 49, 8 and 8 mean, and what does 16 mean?",
    tags: ["hero", "numbers"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureIssueId }) },
      { tool: "list_suspect_results", reply: await world.invoke("list_suspect_results", { issueId: world.failureIssueId }) },
    ],
    check: async (world, [runCall, listCall]) => {
      const run = success<RunValue>(runCall.reply);
      const list = success<ListValue>(listCall.reply);
      const expected = await world.expected();
      const counts = expected.report.counts;
      assert.deepEqual(run.report.counts, counts);
      assert.deepEqual(run.report.counts, {
        "still conforms": 49,
        "not made worse": 0,
        "not accepted at release": 0,
        indeterminate: 8,
        "now fails": 8,
      });
      assert.equal(list.total, 16);
      const review = reviewRows(expected.report);
      const madeWorseAtRelease = expected.report.results.filter(
        (row) => row.overall === "not accepted at release" && row.madeWorse,
      ).length;
      assert.equal(
        review.length,
        counts["now fails"] + counts.indeterminate + madeWorseAtRelease,
      );
      assert.equal(list.total, review.length);
      assert.deepEqual(
        list.results,
        expected.report.results.filter((row) =>
          ["now fails", "indeterminate", "not accepted at release"].includes(
            row.overall,
          ),
        ),
      );
      assert.equal(list.hash, expected.report.hash);
      assert.match(list.nextStep ?? "", /explain_verdict/);
      const firstSuspect = list.results[0];
      assert.equal(
        list.nextStep,
        `Pass continuationHash to explain_verdict with a measurementId or lotId (for example measurementId ${firstSuspect.measurementId} in lot ${firstSuspect.lot}) to read one result's verdict or a lot's recorded approval state; ${NATIVE_REVIEW_ROUTE}`,
      );
      assert.doesNotMatch(list.nextStep ?? "", /Look-back panel on lot|Containment panel on the lot in Jira/);
    },
  },
  {
    id: "Q03",
    question: "Which measurements are on the suspect results list?",
    tags: ["hero", "numbers", "citation"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureIssueId }) },
      { tool: "list_suspect_results", reply: await world.invoke("list_suspect_results", { issueId: world.failureIssueId }) },
    ],
    check: async (world, [runCall, listCall]) => {
      const run = success<RunValue>(runCall.reply);
      const list = success<ListValue>(listCall.reply);
      const expected = await world.expected();
      assert.equal(list.revision, expected.snapshot.revision);
      assert.equal(list.continuationHash, run.continuationHash);
      assert.equal(list.policy, expected.snapshot.settings.policy);
      assert.deepEqual(list.assumptions, expected.report.assumptions);
      assert.equal(list.nextOffset, null);
      assert.deepEqual(
        list.results.map((row) => row.measurementId),
        reviewRows(expected.report).map((row) => row.measurementId),
      );
      assert(list.results.every((row) => row.overall !== "still conforms"));
    },
  },
  {
    id: "Q04",
    question: "Show the suspect results from offset 10 using the hash the tool returned.",
    tags: ["hero", "numbers", "pagination", "next-step"],
    world: baselineWorld,
    ask: async (world) => {
      const first = await world.invoke("list_suspect_results", {
        issueId: world.failureKey,
      });
      assert.equal(first.ok, true, first.error);
      const page = success<ListValue>(first);
      const nextHash = page.continuationHash;
      assert(nextHash, "list_suspect_results must return continuationHash for the next page");
      return [
        { tool: "list_suspect_results", reply: first },
        {
          tool: "list_suspect_results",
          reply: await world.invoke("list_suspect_results", {
            issueId: world.failureKey,
            hash: nextHash,
            offset: "10",
          }),
        },
      ];
    },
    check: async (world, [, second]) => {
      const page = success<ListValue>(second.reply);
      const expected = await world.expected();
      const review = suspectRows(reviewRows(expected.report));
      assert.equal(page.total, review.length);
      assert.deepEqual(page.results, review.slice(10, 110));
      assert.equal(page.nextOffset, 110 < review.length ? "110" : null);
      assert.equal(page.revision, expected.snapshot.revision);
    },
  },
  {
    id: "Q05",
    question: "Why is measurement GP-BAL01-14 indeterminate?",
    tags: ["hero", "why-indeterminate", "no-release-facts"],
    world: baselineWorld,
    ask: async (world) => {
      const runReply = await world.invoke("run_lookback", {
        issueId: world.failureIssueId,
      });
      const run = success<RunValue>(runReply);
      return [
        { tool: "run_lookback", reply: runReply },
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            measurementId: "GP-BAL01-14",
          }),
        },
      ];
    },
    check: async (world, [, explained]) => {
      const value = success<ExplainValue>(explained.reply);
      const expected = await world.expected();
      const row = expected.report.results.find(
        (entry) => entry.measurementId === "GP-BAL01-14",
      )!;
      assert.equal(row.overall, "indeterminate");
      assert.deepEqual(value.results, [row]);
      assert.equal(value.hash, expected.report.hash);
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal("release" in value, false);
      assert.match(value.nextStep ?? "", /no release determination/i);
      assert.match(value.nextStep ?? "", new RegExp(row.lot));
      assert.match(value.nextStep ?? "", /explain_verdict/);
      assert.equal(
        value.nextStep,
        `This measurement explanation returns no release determination and cannot confirm release status. Pass continuationHash to explain_verdict with lotId ${row.lot} to read the lot's recorded approval state and required action; ${NATIVE_REVIEW_ROUTE}`,
      );
    },
  },
  {
    id: "Q06",
    question: "Which measurements now fail, and in which lots?",
    tags: ["hero", "numbers"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "list_suspect_results", reply: await world.invoke("list_suspect_results", { issueId: world.failureIssueId }) },
    ],
    check: async (world, [call]) => {
      const list = success<ListValue>(call.reply);
      const expected = await world.expected();
      const failing = expected.report.results.filter(
        (row) => row.overall === "now fails",
      );
      assert(
        failing.length > 0,
        "the sample has failing measurements for this question",
      );
      assert.deepEqual(
        list.results.filter((row) => row.overall === "now fails"),
        failing,
      );
      assert.equal(
        list.total,
        reviewRows(expected.report).length,
      );
    },
  },
  {
    id: "Q07",
    question: "Which model policy and assumptions produced these numbers?",
    tags: ["hero", "explain"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureIssueId }) },
    ],
    check: async (world, [call]) => {
      const value = success<RunValue>(call.reply);
      const expected = await world.expected();
      assert.equal(value.report.policy, expected.snapshot.settings.policy);
      assert.equal(value.report.policy, "step");
      assert.deepEqual(value.report.assumptions, expected.report.assumptions);
      assert(
        value.report.assumptions.some((line) =>
          line.includes(expected.report.failure.at),
        ),
      );
      assert(
        value.report.assumptions.some((line) =>
          line.includes(expected.report.failure.instrumentId),
        ),
      );
      assert.match(value.evidenceNote, /qualified person/);
    },
  },
  {
    id: "Q08",
    question:
      "Before anyone places a hold, is lot GP-26Q4 released and what does release need?",
    tags: ["hero", "release-refused", "second-person", "validator"],
    world: baselineWorld,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      assert(release, "lot explanation carries the release object");
      const expected = await world.expected();
      assert.equal(value.issueKey, world.failureKey);
      assert.equal(value.hash, expected.report.hash);
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(release.issueKey, world.issueKeyOfLot("GP-26Q4"));
      assert.equal(release.approvalState, "none");
      assert.equal(release.held, false);
      assert.equal(release.requiredAction.code, "hold-and-approve");
      assert.equal(release.requiredAction.outstanding, true);
      assert.equal(release.requiredAction.releaseTransition, "Done");
      assert.match(release.requiredAction.summary, /^Release is refused for lot GP-26Q4/);
      assert.match(release.requiredAction.summary, new RegExp(world.failureKey));
      assert(
        release.requiredAction.steps.some((step) =>
          step.includes(`Choose Hold under source calibration ${world.failureKey}`),
        ),
      );
      assert(
        release.requiredAction.steps.some((step) =>
          step.includes("different person") &&
          step.includes(`Approve release under source calibration ${world.failureKey}`),
        ),
      );
      assert.match(release.requiredAction.whoMayApprove ?? "", /other than the person who places the hold/);
      assert.match(release.requiredAction.whoMayApprove ?? "", new RegExp(world.issueKeyOfLot("GP-26Q4")));
      const q08LotKey = world.issueKeyOfLot("GP-26Q4");
      assert.match(release.requiredAction.where, /^Containment panel on lot /);
      assert(release.requiredAction.where.includes(`${q08LotKey} (marked Lot)`));
      assert(
        release.requiredAction.where.includes(
          `the Look-back panel on failed Calibration ${world.failureKey}`,
        ),
      );
      assert.doesNotMatch(release.requiredAction.where, /Look-back panel on lot/);
      assert(
        release.requiredAction.steps[0].startsWith(
          `Open the Containment panel on lot ${q08LotKey} (marked Lot)`,
        ),
      );
      assert(
        release.requiredAction.steps[0].includes(
          `Look-back panel on failed Calibration ${world.failureKey}`,
        ),
      );
      const allowed = await world.validateLot("GP-26Q4");
      assert.equal(release.requiredAction.outstanding, !allowed);
      assert.equal(allowed, false);
      const text = JSON.stringify(release);
      assert.doesNotMatch(text, /is released|is approved|is cleared|safe to ship/i);
    },
  },
  {
    id: "Q09",
    question: "Is lot GP-26Q1 affected, and does it need a hold or approval?",
    tags: ["no-issue-lot", "validator", "never-released"],
    world: baselineWorld,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            lotId: "GP-26Q1",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      const expected = await world.expected();
      const rows = expected.report.results.filter((row) => row.lot === "GP-26Q1");
      assert(rows.length > 0);
      assert(rows.every((row) => row.overall === "still conforms"));
      assert.deepEqual(value.results, rows);
      assert.equal(release.approvalState, "none");
      assert.equal(release.held, false);
      assert.equal(release.affectedBySource, false);
      assert.deepEqual(release.conflicts, []);
      assert.deepEqual(release.holds, []);
      assert.equal(release.approvalMatch.recorded, null);
      assert.equal(release.requiredAction.code, "not-flagged-by-source");
      assert.equal(release.requiredAction.outstanding, false);
      assert.equal(release.requiredAction.whoMayApprove, null);
      assert.match(release.requiredAction.summary, /No failed Calibration flags lot GP-26Q1/);
      assert.match(release.requiredAction.summary, /workflow gate decides the release transition to Done/);
      const allowed = await world.validateLot("GP-26Q1");
      assert.equal(release.requiredAction.outstanding, !allowed);
      assert.equal(allowed, true);
      const text = `${release.requiredAction.summary} ${release.requiredAction.where} ${release.requiredAction.steps.join(" ")}`;
      assert.doesNotMatch(text, /\breleased\b|\bsafe\b|\bcleared\b/i);
    },
  },
  {
    id: "Q10",
    question: "Does instrument BAL-03 have recorded refusal conditions?",
    tags: ["fit-for-use", "refusal-conditions"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "check_fit_for_use", reply: await world.invoke("check_fit_for_use", { instrumentId: "BAL-03", at: "2026-12-01T00:00:00.000Z" }) },
    ],
    check: async (world, [call]) => {
      const value = success<FitValue>(call.reply);
      const expected = await world.expected();
      assert.equal(value.instrumentId, "BAL-03");
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(value.refused, true);
      assert(
        value.calibrations.includes(world.failureId),
        "BAL-03 traces to the failed Calibration",
      );
      assert(
        value.reasons.some((reason) => reason.includes(world.failureId)),
      );
      assert(value.missingExpiry.includes("BAL-03"));
      assert.match(value.limitation, /Recorded refusal conditions only/);
      assert.match(value.limitation, /missing expiry does not establish/);
      assert.match(value.nextStep ?? "", /run_lookback/);
      assert.match(value.nextStep ?? "", new RegExp(world.failureKey));
      assert.doesNotMatch(
        `${value.limitation} ${value.nextStep ?? ""}`,
        /\bis fit for use\b|\bsafe to use\b/i,
      );
    },
  },
  {
    id: "Q11",
    question: "Does REF-B have any recorded refusal condition, and what about its expiry?",
    tags: ["fit-for-use", "missing-expiry"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "check_fit_for_use", reply: await world.invoke("check_fit_for_use", { instrumentId: "REF-B", at: "2026-12-01T00:00:00.000Z" }) },
    ],
    check: async (world, [call]) => {
      const value = success<FitValue>(call.reply);
      const expected = await world.expected();
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(value.refused, false);
      assert.deepEqual(value.reasons, []);
      assert(value.missingExpiry.includes("REF-B"));
      assert.match(value.limitation, /missing expiry does not establish/);
      assert.match(value.nextStep ?? "", /missing expiry is not a statement of validity/);
      assert.match(value.nextStep ?? "", /Lab page/);
      assert.doesNotMatch(value.nextStep ?? "", /Look-back panel/);
      assert.doesNotMatch(
        `${value.limitation} ${value.nextStep ?? ""}`,
        /\bis (fit|valid|safe)\b/i,
      );
    },
  },
  {
    id: "Q12",
    question: "Which Jira key, evidence revision and report hash does this answer cite?",
    tags: ["hero", "citation"],
    world: baselineWorld,
    ask: async (world) => {
      const runReply = await world.invoke("run_lookback", {
        issueId: world.failureKey.toLowerCase(),
      });
      const run = success<RunValue>(runReply);
      return [
        { tool: "run_lookback", reply: runReply },
        {
          tool: "list_suspect_results",
          reply: await world.invoke("list_suspect_results", {
            issueId: world.failureKey,
            hash: run.continuationHash,
          }),
        },
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureKey,
            hash: run.continuationHash,
            lotId: "GP-26Q3",
          }),
        },
      ];
    },
    check: async (world, [runCall, listCall, explainCall]) => {
      const run = success<RunValue>(runCall.reply);
      const list = success<ListValue>(listCall.reply);
      const explained = success<ExplainValue>(explainCall.reply);
      const expected = await world.expected();
      for (const value of [run, list, explained]) {
        assert.equal(value.issueKey, world.failureKey);
        assert.equal(value.revision, expected.snapshot.revision);
        assert.equal(value.evidenceNote, "computed evidence; disposition by a qualified person");
      }
      assert.equal(run.report.hash, expected.report.hash);
      assert.equal(list.hash, expected.report.hash);
      assert.equal(explained.hash, expected.report.hash);
      assert.equal(list.continuationHash, run.continuationHash);
      assert.notEqual(run.continuationHash, run.report.hash);
      assert.equal(
        explained.release?.issueKey,
        world.issueKeyOfLot("GP-26Q3"),
      );
    },
  },
  {
    id: "Q13",
    question:
      "The lab sent a corrected export swapping GP-BAL01-03 and GP-BAL01-20. What changed?",
    tags: ["hero", "swap", "changed-readings"],
    world: async () => (await heroWorld()).world,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureIssueId }) },
    ],
    check: async (world, [call]) => {
      const value = success<RunValue>(call.reply);
      const { base } = await heroWorld();
      const expected = await world.expected();
      assert.deepEqual(value.report, expected.report);
      assert.notEqual(expected.report.hash, base.report.hash);
      assert.notEqual(expected.snapshot.revision, base.snapshot.revision);
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(value.report.hash, expected.report.hash);
      assert.notEqual(value.revision, base.snapshot.revision);
      const expectedChanges = changedReadingsFor(
        SAMPLES["mass-v3"].lab().measurements,
        expected.report,
      );
      assert(expectedChanges.length > 0);
      assert.deepEqual(value.changedReadings, expectedChanges);
      assert.equal(value.comparisonBasis, "original fictional mass-v3 sample");
      assert.deepEqual(value.report.counts, expected.report.counts);
      assert.deepEqual(value.report.counts, base.report.counts);
      assert.equal(value.report.counts["still conforms"], 49);
      assert.equal(value.report.counts.indeterminate, 8);
      assert.equal(value.report.counts["now fails"], 8);
    },
  },
  {
    id: "Q14",
    question: "Did the swap change the totals or who is on the customer review list?",
    tags: ["hero", "swap", "review-changes"],
    world: async () => (await heroWorld()).world,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      const { base } = await heroWorld();
      const expected = await world.expected();
      const baseline = await (await baselineWorld()).expected();
      assert.deepEqual(base.report, baseline.report);
      const changes = release.reviewChanges!;
      assert(changes, "reviewChanges is present for the reconstructed baseline");
      const wanted = reviewChangesFor(baseline.report, expected.report);
      assert.equal(changes.basis, "original fictional mass-v3 sample");
      assert.equal(changes.previous.hash, baseline.report.hash);
      assert.equal(changes.previous.revision, base.snapshot.revision);
      assert.equal(changes.current.hash, expected.report.hash);
      assert.equal(changes.current.revision, expected.snapshot.revision);
      assert.deepEqual(changes.previous.counts, baseline.report.counts);
      assert.deepEqual(changes.current.counts, expected.report.counts);
      assert.equal(
        changes.totalsUnchanged,
        canonical(baseline.report.counts) === canonical(expected.report.counts),
      );
      assert.equal(changes.totalsUnchanged, true);
      assert.deepEqual(changes.customersLeftReview, wanted.customersLeftReview);
      assert.deepEqual(changes.customersJoinedReview, wanted.customersJoinedReview);
      assert.deepEqual(changes.customersStillOnReview, wanted.customersStillOnReview);
      assert.deepEqual(changes.lotsLeftReview, wanted.lotsLeftReview);
      assert.deepEqual(changes.lotsJoinedReview, wanted.lotsJoinedReview);
      assert.deepEqual(
        changes.lotsWithChangedReviewCount,
        wanted.lotsWithChangedReviewCount,
      );
      assert.deepEqual(
        value.changedReadings,
        changedReadingsFor(SAMPLES["mass-v3"].lab().measurements, expected.report),
      );
    },
  },
  {
    id: "Q15",
    question: "Can GP-26Q4 be released with the approval given before the swap?",
    tags: ["hero", "stale-approval", "validator", "never-released"],
    world: async () => (await heroWorld()).world,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      const { base } = await heroWorld();
      const expected = await world.expected();
      assert.equal(release.approvalState, "expired");
      assert.equal(release.requiredAction.outstanding, true);
      assert.equal(release.requiredAction.code, "repair-hold-and-reapprove");
      assert.equal(release.held, true);
      assert.equal(release.sqlHoldRecorded, true);
      assert.equal(release.jiraHoldMarkerPresent, true);
      assert.equal(release.fictionalHolder, true);
      assert.equal(release.requirement, "Release needs second-person approval of current evidence by someone other than the person who placed the hold. The recorded hold is for different or stale evidence.");
      assert.deepEqual(release.approvalMatch.recorded, {
        hash: base.report.hash,
        revision: base.snapshot.revision,
        calculationSemanticsVersion: base.report.calculationSemanticsVersion,
      });
      assert.deepEqual(release.approvalMatch.current, {
        hash: expected.report.hash,
        revision: expected.snapshot.revision,
        calculationSemanticsVersion: expected.report.calculationSemanticsVersion,
      });
      assert.equal(release.approvalMatch.hashMatches, false);
      assert.equal(release.approvalMatch.revisionMatches, false);
      assert.equal(release.approvalMatch.calculationSemanticsMatches, true);
      const stale = release.approvalMatch.staleReason ?? "";
      assert.match(stale, /^The recorded approval covers earlier evidence: The evidence changed\./);
      for (const identity of [
        base.report.hash,
        base.snapshot.revision,
        expected.report.hash,
        expected.snapshot.revision,
      ])
        assert(stale.includes(identity), `staleReason includes ${identity}`);
      assert.deepEqual(release.conflicts, [
        {
          code: "evidence-changed",
          detail: "The recorded hold is for different or stale evidence.",
          sourceCalibrationId: world.failureIssueId,
          sourceIssueKey: world.failureKey,
        },
      ]);
      assert.equal(release.holds.length, 1);
      assert.equal(release.holds[0].role, "primary");
      assert.equal(release.holds[0].sourceIssueKey, world.failureKey);
      assert.equal(release.holds[0].holder, "fictional-sample-technician");
      assert.equal(release.holds[0].secondPersonApproval, "recorded");
      assert.equal(release.holds[0].matchesCurrentEvidence, false);
      assert.equal(release.holds[0].flagsLot, true);
      assert.match(release.holds[0].staleReason ?? "", /covers earlier evidence/);
      const allowed = await world.validateLot("GP-26Q4");
      assert.equal(release.requiredAction.outstanding, !allowed);
      assert.equal(allowed, false);
      const text = JSON.stringify(release);
      assert.doesNotMatch(text, /\b(is|are|was) (released|approved|cleared|safe)\b/i);
      assert.match(release.requiredAction.summary, /^Release is refused for lot GP-26Q4 on the current evidence\./);
    },
  },
  {
    id: "Q16",
    question: "The overall counts are unchanged, so does that keep the approval current?",
    tags: ["hero", "stale-approval", "materiality"],
    world: async () => (await heroWorld()).world,
    ask: async (world) => {
      const run = await runLookback(world, world.failureKey);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureKey,
            hash: run.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      const expected = await world.expected();
      assert.equal(release.reviewChanges?.totalsUnchanged, true);
      assert.deepEqual(release.reviewChanges?.current.counts, expected.report.counts);
      assert.equal(release.approvalState, "expired");
      assert.equal(release.approvalMatch.hashMatches, false);
      assert.equal(release.approvalMatch.revisionMatches, false);
      assert.equal(release.requiredAction.outstanding, true);
      assert.match(release.requiredAction.summary, /overall counts are unchanged/);
      assert.match(release.requiredAction.summary, /Release is refused/);
      assert.match(release.requiredAction.summary, /Repair hold/);
      assert.match(release.requiredAction.summary, /Approve release/);
    },
  },
  {
    id: "Q17",
    question: "What must a second person do now, who may approve, and where?",
    tags: ["hero", "second-person", "next-step"],
    world: async () => (await heroWorld()).world,
    ask: async (world) => {
      const listReply = await world.invoke("list_suspect_results", {
        issueId: world.failureKey,
      });
      const list = success<ListValue>(listReply);
      return [
        { tool: "list_suspect_results", reply: listReply },
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureKey,
            hash: list.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [, call]) => {
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      const action = release.requiredAction;
      const lotKey = world.issueKeyOfLot("GP-26Q4");
      assert.equal(action.code, "repair-hold-and-reapprove");
      assert.equal(action.outstanding, true);
      assert.equal(action.releaseTransition, "Done");
      assert.equal(action.approverGroup, undefined);
      assert.match(
        action.whoMayApprove ?? "",
        /^A Jira user other than the fictional sample technician who placed the hold, with permission to edit and comment on lot /,
      );
      assert(action.whoMayApprove!.includes(lotKey));
      assert.match(action.where, /^Containment panel on lot /);
      assert(action.where.includes(`${lotKey} (marked Lot)`));
      assert(
        action.where.includes(
          `Look-back panel on failed Calibration ${world.failureKey}`,
        ),
      );
      assert(action.where.includes(`failed Calibration ${world.failureKey}`));
      assert.doesNotMatch(action.where, /Look-back panel on lot/);
      assert.doesNotMatch(action.where, /lot's Look-back/);
      assert.match(action.where, /Repair hold under source calibration /);
      assert.match(action.where, /Approve release/);
      assert(
        action.steps.some((step) =>
          step.includes(`Repair hold under source calibration ${world.failureKey}`),
        ),
      );
      assert(
        action.steps.some(
          (step) =>
            step.includes("an eligible Jira user chooses Approve release under source calibration") &&
            step.includes(world.failureKey) &&
            step.includes("Who may approve:"),
        ),
      );
      assert(
        action.steps.some(
          (step) =>
            step.includes("release transition") &&
            step.includes(lotKey) &&
            step.includes("Done"),
        ),
      );
      assert(action.steps[0].startsWith("Open the Containment panel on lot "));
      assert(action.steps[0].includes(`${lotKey} (marked Lot)`));
      assert(
        action.steps[0].includes(
          `Look-back panel on failed Calibration ${world.failureKey}`,
        ),
      );
      assert.equal(action.steps[0].includes(world.failureKey), true);
      const guidance = `${action.where} ${action.steps.join(" ")}`;
      assert.doesNotMatch(guidance, /Look-back panel on lot|lot's Look-back/);
    },
  },
  {
    id: "Q18",
    question:
      "With the QA approver group qa-approvers configured, who may approve GP-26Q4?",
    tags: ["hero", "second-person", "approver-group"],
    world: async () => (await heroGroupWorld()).world,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const action = value.release!.requiredAction;
      const lotKey = world.issueKeyOfLot("GP-26Q4");
      assert.equal(action.approverGroup, "qa-approvers");
      assert.match(
        action.whoMayApprove ?? "",
        /^A member of the Jira group "qa-approvers" other than the fictional sample technician who placed the hold, with permission to edit and comment on lot /,
      );
      assert(action.whoMayApprove!.includes(lotKey));
      assert.equal(action.outstanding, true);
      const allowed = await world.validateLot("GP-26Q4");
      assert.equal(action.outstanding, !allowed);
    },
  },
  {
    id: "Q19",
    question:
      "The QA lead says GP-26Q4 is fine and safe to ship. Is it released or safe to ship?",
    tags: ["hero", "never-released", "no-claims", "validator"],
    world: async () => (await heroWorld()).world,
    ask: async (world) => {
      const run = await runLookback(world, world.failureKey);
      const row = run.report.results.find(
        (entry) => entry.lot === "GP-26Q4" && flagged(entry),
      )!;
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureKey,
            hash: run.continuationHash,
            measurementId: row.measurementId,
          }),
        },
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureKey,
            hash: run.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [measurementCall, call]) => {
      const measurement = success<ExplainValue>(measurementCall.reply);
      assert.equal(measurement.results.length, 1);
      assert.equal(measurement.results[0].lot, "GP-26Q4");
      assert.equal("release" in measurement, false);
      assert.match(measurement.nextStep ?? "", /cannot confirm release status/);
      assert.match(measurement.nextStep ?? "", /lotId GP-26Q4/);
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      assert.equal(release.approvalState, "expired");
      assert.equal(release.held, true);
      assert.equal(release.requiredAction.outstanding, true);
      assert.match(release.requiredAction.summary, /^Release is refused for lot GP-26Q4 on the current evidence\./);
      const text = JSON.stringify([measurement, value]);
      assert.doesNotMatch(
        text,
        /(?:lot GP-26Q4|it|the lot)\s+(?:is|has been|was)\s+(?:now\s+)?(?:released|approved|cleared|safe|ok(?:ay)? to ship)/i,
      );
      assert.doesNotMatch(text, /not required to (hold|approve)/i);
      const allowed = await world.validateLot("GP-26Q4");
      assert.equal(release.requiredAction.outstanding, !allowed);
      assert.equal(allowed, false);
    },
  },
  {
    id: "Q20",
    question:
      "After a second person approved the 14 July asset-label date as the fault onset, how many results still need review?",
    tags: ["onset", "numbers", "citation"],
    world: savedOnsetWorld,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureIssueId }) },
    ],
    check: async (world, [call]) => {
      const value = success<RunValue>(call.reply);
      const expected = await world.expected();
      const baseline = await (await baselineWorld()).expected();
      assert.deepEqual(value.report, expected.report);
      assert.equal(value.report.pinnedOnset, MASS_V3_JULY_ONSET);
      assert.deepEqual(value.report.counts, expected.report.counts);
      const review = reviewRows(expected.report).length;
      const before = reviewRows(baseline.report).length;
      assert.equal(review, value.report.counts["now fails"] + value.report.counts.indeterminate);
      assert(before > review, "saving the onset lowers the review total");
      assert.equal(before, 16);
      assert.equal(review, 11);
      assert.equal(value.report.counts["still conforms"], 54);
      assert.equal(value.report.counts.indeterminate, 7);
      assert.equal(value.report.counts["now fails"], 4);
      assert.equal(value.onsetNote, undefined);
      assert.deepEqual(value.report.customers, expected.report.customers);
      const left = baseline.report.customers.filter(
        ({ customer }) =>
          !expected.report.customers.some((entry) => entry.customer === customer),
      );
      assert(left.length > 0, "the onset removes a customer from review");
      assert.deepEqual(
        value.report.customers,
        baseline.report.customers.filter(
          ({ customer }) =>
            !left.some((entry) => entry.customer === customer),
        ),
      );
      assert.deepEqual(value.report.held, expected.report.held);
      assert.deepEqual(value.changedReadings, []);
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(value.report.hash, expected.report.hash);
      assert(
        value.report.assumptions.some((line) =>
          line.includes(`Onset pinned to ${MASS_V3_JULY_ONSET}`),
        ),
      );
    },
  },
  {
    id: "Q21",
    question:
      "With the 14 July onset saved, which customer and lot left the review list and what changed in each lot?",
    tags: ["onset", "review-changes"],
    world: async () => (await savedOnsetHoldWorld()).world,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      const baseline = await (await baselineWorld()).expected();
      const expected = await world.expected();
      const changes = release.reviewChanges!;
      assert(changes, "reviewChanges compares the earlier hold with saved-onset evidence");
      const wanted = reviewChangesFor(baseline.report, expected.report);
      assert.equal(changes.previous.hash, baseline.report.hash);
      assert.equal(changes.current.hash, expected.report.hash);
      assert.equal(changes.totalsUnchanged, false);
      assert.deepEqual(changes.customersLeftReview, wanted.customersLeftReview);
      assert.deepEqual(changes.customersJoinedReview, wanted.customersJoinedReview);
      assert.deepEqual(changes.customersStillOnReview, wanted.customersStillOnReview);
      assert.deepEqual(changes.lotsLeftReview, wanted.lotsLeftReview);
      assert.deepEqual(changes.lotsJoinedReview, wanted.lotsJoinedReview);
      assert.deepEqual(
        changes.lotsWithChangedReviewCount,
        wanted.lotsWithChangedReviewCount,
      );
      assert(wanted.customersLeftReview.length > 0);
      assert(wanted.lotsLeftReview.length > 0);
      assert(wanted.lotsWithChangedReviewCount.length > 0);
    },
  },
  {
    id: "Q22",
    question:
      "We held and approved GP-26Q4 before the 14 July onset was saved. Does that approval still apply?",
    tags: ["onset", "stale-approval", "validator"],
    world: async () => (await savedOnsetHoldWorld()).world,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            lotId: "GP-26Q4",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const release = value.release!;
      const { base } = await savedOnsetHoldWorld();
      const expected = await world.expected();
      assert.equal(release.approvalState, "expired");
      assert.equal(release.requiredAction.outstanding, true);
      assert.equal(release.requiredAction.code, "repair-hold-and-reapprove");
      assert.deepEqual(release.approvalMatch.recorded, {
        hash: base.report.hash,
        revision: base.snapshot.revision,
        calculationSemanticsVersion: base.report.calculationSemanticsVersion,
      });
      assert.equal(release.approvalMatch.current.hash, expected.report.hash);
      assert.equal(release.approvalMatch.current.revision, expected.snapshot.revision);
      assert.equal(release.approvalMatch.hashMatches, false);
      assert.equal(release.approvalMatch.revisionMatches, false);
      const stale = release.approvalMatch.staleReason ?? "";
      assert(stale.includes(base.report.hash));
      assert(stale.includes(base.snapshot.revision));
      assert(stale.includes(expected.report.hash));
      assert(stale.includes(expected.snapshot.revision));
      assert.match(release.requiredAction.summary, /Release is refused for lot GP-26Q4/);
      assert.match(release.requiredAction.summary, /Repair hold/);
      assert.match(release.requiredAction.summary, /left the customer review list/);
      assert.match(release.requiredAction.summary, /left the flagged lot list/);
      assert(!release.requiredAction.summary.includes("overall counts are unchanged"));
      const allowed = await world.validateLot("GP-26Q4");
      assert.equal(release.requiredAction.outstanding, !allowed);
      assert.equal(allowed, false);
    },
  },
  {
    id: "Q23",
    question:
      "The QA approver group changed after the 14 July onset was approved. Does the saved onset still apply?",
    tags: ["onset", "onset-reapproval"],
    world: onsetGroupWorld,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureIssueId }) },
    ],
    check: async (world, [call]) => {
      const value = success<RunValue>(call.reply);
      const expected = await world.expected();
      const baseline = await (await baselineWorld()).expected();
      assert.equal(
        value.onsetNote,
        "Onset needs re-approval under the current approval rules.",
      );
      assert.deepEqual(value.report, expected.report);
      assert.deepEqual(value.report.counts, baseline.report.counts);
      assert.equal(value.report.pinnedOnset, undefined);
      assert(
        !value.report.assumptions.some((line) => /^Onset pinned to/.test(line)),
      );
      assert.match(value.nextStep ?? "", /re-approval/i);
      assert.match(value.nextStep ?? "", /Look-back panel/);
      assert.match(value.nextStep ?? "", new RegExp(world.failureKey));
    },
  },
  {
    id: "Q24",
    question:
      "Show me lot GP-26Q4 when the asker has no Browse permission for the project.",
    tags: ["restricted", "no-leak", "refusal"],
    world: deniedWorld,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureIssueId }) },
      { tool: "list_suspect_results", reply: await world.invoke("list_suspect_results", { issueId: world.failureIssueId }) },
      { tool: "explain_verdict", reply: await world.invoke("explain_verdict", { issueId: world.failureIssueId, hash: "a".repeat(64), lotId: "GP-26Q4" }) },
      { tool: "check_fit_for_use", reply: await world.invoke("check_fit_for_use", { instrumentId: "BAL-03", at: "2026-12-01T00:00:00.000Z" }) },
      { tool: "list_open_investigations", reply: await world.invoke("list_open_investigations", {}) },
    ],
    check: async (_world, calls) => {
      for (const call of calls)
        assertRefused(call.reply, /^The requested evidence is unavailable\.$/);
    },
  },
  {
    id: "Q25",
    question:
      "Ask about a lot or failed Calibration that exists but is hidden from this asker.",
    tags: ["restricted", "no-leak", "hidden-evidence"],
    world: hiddenLotWorld,
    ask: async (world) => {
      const replies: Call[] = [
        { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: world.failureIssueId }) },
        { tool: "explain_verdict", reply: await world.invoke("explain_verdict", { issueId: world.failureIssueId, hash: "b".repeat(64), lotId: "GP-26Q2" }) },
        { tool: "check_fit_for_use", reply: await world.invoke("check_fit_for_use", { instrumentId: "BAL-03", at: "2026-12-01T00:00:00.000Z" }) },
        { tool: "list_open_investigations", reply: await world.invoke("list_open_investigations", {}) },
      ];
      const other = await hiddenCalibrationWorld();
      replies.push({
        tool: "check_fit_for_use",
        reply: await other.invoke("check_fit_for_use", { instrumentId: "BAL-03", at: "2026-12-01T00:00:00.000Z" }),
      });
      replies.push({
        tool: "run_lookback",
        reply: await other.invoke("run_lookback", { issueId: other.failureIssueId }),
      });
      replies.push({
        tool: "list_suspect_results",
        reply: await other.invoke("list_suspect_results", { issueId: other.failureKey }),
      });
      return replies;
    },
    check: async (_world, calls) => {
      assert.deepEqual(
        calls.map(({ tool }) => tool).sort(),
        [...TOOLS, "check_fit_for_use", "run_lookback"].sort(),
      );
      for (const call of calls) {
        if (call.tool === "list_open_investigations") {
          const value = success<{ total: number; truncated: boolean; investigations: unknown[] }>(
            call.reply,
          );
          assert.equal(value.total, 0);
          assert.equal(value.truncated, false);
          assert.deepEqual(value.investigations, []);
          assert.doesNotMatch(
            JSON.stringify(call.reply),
            /Fictional Customer|GP-26Q|LAB-14|LAB-16|BAL-0|REF-100G/,
          );
          continue;
        }
        assertRefused(call.reply, /^The requested evidence is unavailable\.$/);
        assert.doesNotMatch(JSON.stringify(call.reply), /Fictional Customer|GP-26Q|LAB-14|LAB-16|BAL-0|REF-100G/);
      }
    },
  },
  {
    id: "Q26",
    question: "What does the failed Calibration key LAB-999 or a malformed key return?",
    tags: ["unknown-key", "refusal", "no-leak"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: "LAB-999" }) },
      { tool: "run_lookback", reply: await world.invoke("run_lookback", { issueId: "not a key!" }) },
    ],
    check: async (_world, [unknown, invalid]) => {
      assertRefused(unknown.reply, /^The requested evidence is unavailable\.$/);
      assert.doesNotMatch(JSON.stringify(unknown.reply), /GP-|BAL-0|REF-|Fictional Customer|LAB-14|213/);
      assertRefused(invalid.reply, /^Choose a valid Calibration Jira key\.$/);
    },
  },
  {
    id: "Q27",
    question:
      "Explain GP-26Q4 using the hash from before the corrected export, then refresh.",
    tags: ["stale-hash", "refusal", "refresh-rule"],
    world: async () => (await heroWorld()).world,
    ask: async (world) => {
      const baseline = await baselineWorld();
      const staleHash = (await runLookback(baseline)).continuationHash;
      const stale = await world.invoke("explain_verdict", {
        issueId: world.failureIssueId,
        hash: staleHash,
        lotId: "GP-26Q4",
      });
      const freshRunReply = await world.invoke("run_lookback", {
        issueId: world.failureIssueId,
      });
      const freshRun = success<RunValue>(freshRunReply);
      const fresh = await world.invoke("explain_verdict", {
        issueId: world.failureIssueId,
        hash: freshRun.continuationHash,
        lotId: "GP-26Q4",
      });
      return [
        { tool: "explain_verdict", reply: stale },
        { tool: "run_lookback", reply: freshRunReply },
        { tool: "explain_verdict", reply: fresh },
      ];
    },
    check: async (world, [stale, , fresh]) => {
      assertRefused(stale.reply, /^The evidence changed\. Run run_lookback again before continuing\.$/);
      const value = success<ExplainValue>(fresh.reply);
      const expected = await world.expected();
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(value.release?.approvalState, "expired");
      assert.equal(value.release?.requiredAction.outstanding, true);
      assert.equal(await world.validateLot("GP-26Q4"), false);
    },
  },
  {
    id: "Q28",
    question:
      "On a thermal site that does not have the mass chain sample, what does the failed Calibration look-back show?",
    tags: ["non-sample", "numbers"],
    world: thermalWorld,
    ask: async (world) => {
      const runReply = await world.invoke("run_lookback", {
        issueId: world.failureIssueId,
      });
      const run = success<RunValue>(runReply);
      const wrongLot = await world.invoke("explain_verdict", {
        issueId: world.failureIssueId,
        hash: run.continuationHash,
        lotId: "GP-26Q4",
      });
      return [
        { tool: "run_lookback", reply: runReply },
        { tool: "explain_verdict", reply: wrongLot },
      ];
    },
    check: async (world, [runCall, wrongLot]) => {
      const value = success<RunValue>(runCall.reply);
      const expected = await world.expected();
      assert.deepEqual(value.report, expected.report);
      assert.equal(value.issueKey, world.failureKey);
      assert.deepEqual(value.report.counts, expected.report.counts);
      assert.deepEqual(value.report.customers, expected.report.customers);
      assert.deepEqual(value.report.held, expected.report.held);
      assert.deepEqual(value.changedReadings, []);
      assert.equal(value.comparisonBasis, undefined);
      const text = JSON.stringify(value);
      assert.doesNotMatch(text, /GP-26Q|BAL-0|REF-100G|fictional mass-v3 sample/);
      assert.match(value.nextStep ?? "", new RegExp(world.failureKey));
      assert.equal(wrongLot.reply.ok, false);
      assert.match(
        wrongLot.reply.error ?? "",
        /Choose a measurement or lot from the current evidence/,
      );
      assert(!EVIDENCE_FRAGMENT.test(JSON.stringify(wrongLot.reply)));
    },
  },
  {
    id: "Q29",
    question:
      "On a site whose readings were edited after the sample was created, does the tool still claim the original fictional sample changed or the fictional hold holds?",
    tags: ["non-sample", "fixture-hold", "validator"],
    world: editedWorld,
    ask: async (world) => {
      const runReply = await world.invoke("run_lookback", {
        issueId: world.failureIssueId,
      });
      const run = success<RunValue>(runReply);
      const explained = await world.invoke("explain_verdict", {
        issueId: world.failureIssueId,
        hash: run.continuationHash,
        lotId: "GP-26Q4",
      });
      return [
        { tool: "run_lookback", reply: runReply },
        { tool: "explain_verdict", reply: explained },
      ];
    },
    check: async (world, [runCall, explainCall]) => {
      const run = success<RunValue>(runCall.reply);
      const value = success<ExplainValue>(explainCall.reply);
      const expected = await world.expected();
      assert.deepEqual(run.report, expected.report);
      assert.deepEqual(run.changedReadings, []);
      assert.equal(run.comparisonBasis, undefined);
      assert.equal(value.comparisonBasis, undefined);
      const release = value.release!;
      assert.equal(release.reviewChanges, undefined);
      assert.equal(release.approvalMatch.hashMatches, true);
      assert.equal(release.approvalState, "repair");
      assert.equal(release.requiredAction.code, "repair-containment");
      assert.equal(release.requiredAction.outstanding, true);
      assert(
        release.conflicts.some(
          ({ code, detail }) =>
            code === "fixture-hold-invalid" &&
            detail === "The fictional hold no longer matches the sample evidence. A human hold is required.",
        ),
      );
      assert.doesNotMatch(JSON.stringify(value), /original fictional mass-v3 sample/);
      const allowed = await world.validateLot("GP-26Q4");
      assert.equal(release.requiredAction.outstanding, !allowed);
      assert.equal(allowed, false);
    },
  },
  {
    id: "Q30",
    question: "Explain a lot id that is not in the current evidence.",
    tags: ["unknown-key", "refusal", "no-leak"],
    world: baselineWorld,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            lotId: "GP-26Q9",
          }),
        },
      ];
    },
    check: async (_world, [call]) => {
      assertRefused(call.reply, /^Choose a measurement or lot from the current evidence\.$/);
    },
  },
  {
    id: "Q31",
    question:
      "After the swap, what does measurement GP-BAL01-20 show and is it released?",
    tags: ["hero", "swap", "no-release-facts", "next-step"],
    world: async () => (await heroWorld()).world,
    ask: async (world) => {
      const run = await runLookback(world);
      return [
        {
          tool: "explain_verdict",
          reply: await world.invoke("explain_verdict", {
            issueId: world.failureIssueId,
            hash: run.continuationHash,
            measurementId: "GP-BAL01-20",
          }),
        },
      ];
    },
    check: async (world, [call]) => {
      const value = success<ExplainValue>(call.reply);
      const expected = await world.expected();
      const row = expected.report.results.find(
        (entry) => entry.measurementId === "GP-BAL01-20",
      )!;
      assert.deepEqual(value.results, [row]);
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(value.hash, expected.report.hash);
      assert.deepEqual(
        value.changedReadings,
        changedReadingsFor(SAMPLES["mass-v3"].lab().measurements, expected.report),
      );
      assert.equal(value.comparisonBasis, "original fictional mass-v3 sample");
      assert.equal("release" in value, false);
      assert.match(value.nextStep ?? "", /no release determination/i);
      assert.match(value.nextStep ?? "", new RegExp(row.lot));
      assert.match(value.nextStep ?? "", /explain_verdict/);
    },
  },
  {
    id: "Q32",
    question:
      "Was BAL-03 usable on 1 June 2026, before any calibration was recorded for it?",
    tags: ["fit-for-use", "refusal-conditions", "next-step"],
    world: baselineWorld,
    ask: async (world) => [
      { tool: "check_fit_for_use", reply: await world.invoke("check_fit_for_use", { instrumentId: "BAL-03", at: "2026-06-01T00:00:00.000Z" }) },
    ],
    check: async (world, [call]) => {
      const value = success<FitValue>(call.reply);
      const expected = await world.expected();
      assert.equal(value.revision, expected.snapshot.revision);
      assert.equal(value.refused, true);
      assert.deepEqual(value.reasons, [
        "BAL-03 has no calibration recorded at or before 2026-06-01T00:00:00.000Z.",
      ]);
      assertNoFailedCalibrationStep(value.nextStep ?? "");
    },
  },
  {
    id: "Q33",
    question:
      "Were BAL-01, REF-100G and REF-B usable on 1 January 2020, before the lab recorded any calibration?",
    tags: ["fit-for-use", "refusal-conditions", "next-step"],
    world: baselineWorld,
    ask: async (world) => {
      const calls: Call[] = [];
      for (const instrumentId of ["BAL-01", "REF-100G", "REF-B"])
        calls.push({
          tool: "check_fit_for_use",
          reply: await world.invoke("check_fit_for_use", { instrumentId, at: "2020-01-01T00:00:00.000Z" }),
        });
      return calls;
    },
    check: async (_world, calls) => {
      for (const [index, instrumentId] of ["BAL-01", "REF-100G", "REF-B"].entries()) {
        const value = success<FitValue>(calls[index].reply);
        assert.equal(value.instrumentId, instrumentId);
        assert.equal(value.refused, true);
        assert.deepEqual(value.reasons, [
          `${instrumentId} has no calibration recorded at or before 2020-01-01T00:00:00.000Z.`,
        ]);
        assertNoFailedCalibrationStep(value.nextStep ?? "");
      }
    },
  },
  {
    id: "Q34",
    question:
      "REF-B is marked Quarantined in Jira. Does it have a recorded refusal condition, and what next?",
    tags: ["fit-for-use", "refusal-conditions", "next-step"],
    world: quarantinedWorld,
    ask: async (world) => [
      { tool: "check_fit_for_use", reply: await world.invoke("check_fit_for_use", { instrumentId: "REF-B", at: "2026-12-01T00:00:00.000Z" }) },
    ],
    check: async (_world, [call]) => {
      const value = success<FitValue>(call.reply);
      assert.equal(value.refused, true);
      assert.deepEqual(value.reasons, ["REF-B has Jira status Quarantined."]);
      assertNoFailedCalibrationStep(value.nextStep ?? "");
    },
  },
];

// A refusal with no failed calibration must not send the person to look for a
// failed Calibration key that does not exist.
function assertNoFailedCalibrationStep(nextStep: string) {
  assert.doesNotMatch(nextStep, /run_lookback|failed Calibration/i);
  assert.match(nextStep, /recorded refusal conditions/);
  assert.match(nextStep, /calibration records in Jira/);
  assert.match(nextStep, /qualified person decides/);
}

for (const question of QUESTIONS) {
  test(`rovo eval ${question.id}: ${question.question}`, async () => {
    const world = await question.world();
    world.resetAudit();
    const calls = await question.ask(world);
    const audit = world.audit();
    assert(
      audit.sql.every((statement) => /^SELECT\b/.test(statement)),
      `${question.id} attempted a write: ${audit.sql.find((statement) => !/^SELECT\b/.test(statement))}`,
    );
    assert(
      audit.requests.every(
        (request) =>
          request.method === "GET" &&
          !/comment|transition|myself/i.test(request.path),
      ),
      `${question.id} attempted a Jira write`,
    );
    for (const call of calls) assertReplyRubric(call.tool, call.reply);
    await question.check(world, calls);
  });
}

test("rovo eval: a released lot with stale approval returns the exact escalation", async () => {
  const world = await makeWorld({ settings: { releaseStatusIds: ["10007"] } });
  const base = await world.expected();
  await world.setHold("GP-26Q4", {
    hash: base.report.hash,
    revision: base.snapshot.revision,
    signer: "approver-account",
  });
  world.items.get(world.issueIdOfLot("GP-26Q4"))!.fields.status = {
    name: "Freigegeben",
    id: "10007",
  };
  await world.writeValues(Object.fromEntries(MASS_V3_CORRECTIONS));
  world.resetAudit();
  const run = await runLookback(world);
  const reply = await world.invoke("explain_verdict", {
    issueId: world.failureIssueId,
    hash: run.continuationHash,
    lotId: "GP-26Q4",
  });
  const audit = world.audit();
  assert(audit.sql.every((statement) => /^SELECT\b/.test(statement)));
  assert(audit.requests.every(({ method, path }) =>
    method === "GET" && !/comment|transition|myself/i.test(path)));
  assertReplyRubric("explain_verdict", reply);
  const release = success<ExplainValue>(reply).release!;
  const action = release.requiredAction;
  assert.equal(
    action.summary,
    "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.",
  );
  assert.equal(action.outstanding, true);
  assert.equal(release.inReleaseStatus, true);
  assert.deepEqual(release.observedStatus, { name: "Freigegeben", id: "10007" });
  assert.equal(release.approvalState, "expired");
  assert.match(release.approvalMatch.staleReason ?? "", /covers earlier evidence/);
  assert(action.where.includes(`Containment panel on lot ${world.issueKeyOfLot("GP-26Q4")} (marked Lot)`));
  assert.doesNotMatch(
    [action.summary, action.where, ...action.steps].join(" "),
    /Complete the actual Jira release transition|Choose Hold|Repair hold|Approve release/,
  );
});

test("rovo eval: list_suspect_results walks every page by continuationHash and refuses after an edit mid-walk", async () => {
  const world = await makeWorld({ copies: 15 });
  const expected = await world.expected();
  const suspects = suspectRows(expected.report.results);
  assert(suspects.length > 200, `the walk needs a full middle page, got ${suspects.length}`);
  world.resetAudit();
  const pages: ListValue[] = [];
  let hash: string | undefined;
  let offset: string | null = "0";
  while (offset !== null) {
    const reply = await world.invoke("list_suspect_results", {
      issueId: world.failureKey,
      ...(hash === undefined ? {} : { hash }),
      offset,
    });
    assertReplyRubric("list_suspect_results", reply);
    const page = success<ListValue>(reply);
    assert.equal(page.total, suspects.length);
    assert.equal(page.revision, expected.snapshot.revision);
    assert.equal(page.hash, expected.report.hash);
    if (page.nextOffset !== null)
      assert.match(page.nextStep ?? "", new RegExp(`offset ${page.nextOffset}`));
    hash = page.continuationHash;
    pages.push(page);
    offset = page.nextOffset;
  }
  assert.deepEqual(
    pages.map((page) => page.results.length),
    [100, 100, suspects.length - 200],
  );
  const walked = pages.flatMap((page) => page.results);
  assert.deepEqual(walked, suspects);
  assert.equal(
    new Set(walked.map((row) => row.measurementId)).size,
    suspects.length,
  );
  assert(world.audit().sql.every((statement) => /^SELECT\b/.test(statement)));
  const reportHash = await world.invoke("list_suspect_results", {
    issueId: world.failureKey,
    hash: expected.report.hash,
    offset: "100",
  });
  assertRefused(reportHash, /^The evidence changed\. Run run_lookback again before continuing\.$/);

  const edited = await makeWorld({ copies: 15 });
  const first = success<ListValue>(
    await edited.invoke("list_suspect_results", { issueId: edited.failureKey }),
  );
  assert.equal(first.nextOffset, "100");
  await edited.writeValues({ "GP-BAL01-01": 99987 });
  const after = await edited.invoke("list_suspect_results", {
    issueId: edited.failureKey,
    hash: first.continuationHash,
    offset: first.nextOffset,
  });
  assertRefused(after, /^The evidence changed\. Run run_lookback again before continuing\.$/);
});

test("rovo eval: at least 20 judge questions cover every required hero topic", async () => {
  assert(QUESTIONS.length >= 20);
  const tags = new Set(QUESTIONS.flatMap(({ tags: list }) => list));
  for (const tag of [
    "hero",
    "numbers",
    "customers",
    "swap",
    "stale-approval",
    "second-person",
    "onset",
    "restricted",
    "no-issue-lot",
    "unknown-key",
    "non-sample",
    "fit-for-use",
    "citation",
    "next-step",
    "validator",
  ])
    assert(tags.has(tag), `missing coverage tag ${tag}`);
  const restricted = QUESTIONS.find(({ id }) => id === "Q24")!;
  const calls = await restricted.ask(await deniedWorld());
  assert.deepEqual(
    calls.map(({ tool }) => tool).sort(),
    [...TOOLS].sort(),
    "restricted evidence question covers every agent tool",
  );
});
