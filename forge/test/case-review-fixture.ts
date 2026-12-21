import { readFileSync } from "node:fs";
import { ForgeSQLAPIError } from "@forge/sql";
import { DatabaseSync } from "node:sqlite";
import {
  createCaseHandlers,
  type CaseDocument,
  type CasePreview,
  type CaseReview,
  type CaseView,
} from "../src/case-import.ts";
import { ContainmentService, type ReleaseRefusalContext } from "../src/containment.ts";
import {
  Database,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import { createLabResolver, createReleaseValidator } from "../src/index.ts";
import { Jira, type JiraTransport } from "../src/jira.ts";
import type { SiteSettings } from "../src/records.ts";
import { LabService, settingsVersion } from "../src/service.ts";
import {
  ContractRecorder,
  forgeSqlBoundError,
  jiraSearchPage,
} from "./platform-contract.ts";

export class MemorySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly contract: ContractRecorder;
  readonly calls: { statement: string; parameters: SqlValue[] }[] = [];
  readonly migrations = new Set<string>();
  readonly executedMigrations: string[] = [];
  migrationCalls = 0;
  failBeforeQuery?: string;
  beforeQuery?: (statement: string) => Promise<void>;

  constructor(contract: ContractRecorder = new ContractRecorder()) {
    this.contract = contract;
    this.db.function("UNIX_TIMESTAMP", () => 1_800_000_000);
  }

  async migrate(
    migrations: readonly SqlMigration[],
    _proceed: () => boolean,
  ): Promise<number> {
    this.migrationCalls++;
    for (const migration of migrations) {
      if (this.migrations.has(migration.name)) continue;
      const sql = migration.statement.replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (");
      this.db.exec(sql);
      this.executedMigrations.push(migration.name);
      this.migrations.add(migration.name);
      for (const implied of migration.impliedApplied ?? []) this.migrations.add(implied);
    }
    return migrations.filter((migration) => !this.migrations.has(migration.name)).length;
  }

  async execute(
    statement: string,
    parameters: SqlValue[],
  ): Promise<{ rows: unknown }> {
    this.calls.push({ statement, parameters: [...parameters] });
    const violation = this.contract.sql(statement);
    if (violation)
      throw forgeSqlBoundError(violation.message.endsWith("OFFSET") ? "OFFSET" : "LIMIT");
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.migrations].map((name) => ({ name })) };
    if (!/^\s*(SELECT|INSERT|UPDATE|DELETE)\b/i.test(statement))
      throw new Error("DML endpoint accepts only SELECT, INSERT, UPDATE and DELETE");
    await this.beforeQuery?.(statement);
    const table = /(?:FROM|INTO) (asfound_schema|asfound_release_guards|asfound_settings|asfound_case_review_bindings|asfound_imported_cases)(?:\s|$)/.exec(
      statement,
    )?.[1];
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
    if (this.failBeforeQuery && statement.includes(this.failBeforeQuery)) {
      this.failBeforeQuery = undefined;
      throw new Error("SQL request interrupted");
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

export interface FakeIssue {
  id: string;
  key: string;
  properties: Record<string, unknown>;
  fields: {
    project: { id: string };
    status: { id: string; name: string };
    labels: string[];
    description?: unknown;
    summary?: string;
    issuelinks: unknown[];
  };
}

export interface ReviewWorld {
  adapter: MemorySql;
  database: Database;
  contract: ContractRecorder;
  transport: JiraTransport;
  site: string;
  settings: SiteSettings;
  json: string;
  issues: Map<string, FakeIssue>;
  writes: { method: string; path: string; body: Record<string, unknown> }[];
  lastCreatedIssueId(): string | undefined;
  deny(permission: string): void;
  failLabelUpdateOnce(status: number): void;
  afterCreate(action: () => void): void;
  beforeJira(action: (path: string, request: Parameters<JiraTransport>[1]) => void): void;
  validateEvent(issueId: string, target?: string): Promise<{ result: boolean; errorMessage?: string }>;
  invoke<T>(functionKey: string, payload?: Record<string, unknown>): Promise<T>;
  savePressure(): Promise<CaseView>;
  createReview(view: CaseView): Promise<{ issueId: string; view: CaseView }>;
  amend(view: CaseView): Promise<CaseView>;
  validate(issueId: string, target?: string): Promise<{ allowed: boolean; reason?: string; context?: ReleaseRefusalContext }>;
  resetAndConfigure(projectId: string): Promise<void>;
  rewriteStoredCase(caseId: string, mutate: (document: CaseDocument) => void): void;
  corruptStoredCase(caseId: string, raw: string): void;
  storedRow(caseId: string): { case_json: string; revision: string; policy: string };
  storedReviews(caseId: string): CaseReview[];
}

export async function createReviewWorld(
  options: { settings?: Partial<SiteSettings> } = {},
): Promise<ReviewWorld> {
  const contract = new ContractRecorder();
  const adapter = new MemorySql(contract);
  const database = new Database(adapter);
  const site = "case-site";
  const settings: SiteSettings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10002",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
    releaseStatus: "Released",
    additionalReleaseStatuses: ["Done"],
    ...options.settings,
  };
  await database.saveSettings(site, settings);
  const json = readFileSync("test/fixtures/cases/pressure.json", "utf8");

  const issues = new Map<string, FakeIssue>();
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const denied = new Set<string>();
  let nextIssueId = 320;
  let lastId: string | undefined;
  let failLabelUpdate: number | undefined;
  let afterCreate: (() => void) | undefined;
  let beforeJira: Parameters<ReviewWorld["beforeJira"]>[0] | undefined;
  const reply = (value: unknown, status = 200) => ({
    status,
    ok: status < 400,
    text: async () => (value === undefined ? "" : JSON.stringify(value)),
  });
  const transport: JiraTransport = async (path, request) => {
    beforeJira?.(path, request);
    const method = request.method ?? "GET";
    const body = request.body ? JSON.parse(request.body) as Record<string, unknown> : undefined;
    const violation = contract.jira(method, path, body);
    if (violation) return reply({ errorMessages: [violation.message] }, violation.status);
    if (method === "GET" && path.startsWith("/rest/api/3/mypermissions")) {
      const url = new URL(`https://jira.example${path}`);
      const permission = url.searchParams.get("permissions") ?? "";
      return reply({ permissions: { [permission]: { havePermission: !denied.has(permission) } } });
    }
    if (method === "GET" && /^\/rest\/api\/3\/project\/\d+$/.test(path))
      return reply({
        id: path.split("/").at(-1),
        key: "LAB",
        projectTypeKey: "software",
        self: `https://jira.example${path}`,
      });
    if (method === "GET" && path.startsWith("/rest/api/3/issue/createmeta/"))
      return reply({ issueTypes: [{ id: settings.issueTypeId }] });
    if (method === "GET" && path === "/rest/api/3/issueLinkType")
      return reply({ issueLinkTypes: [{ id: settings.linkTypeId, name: "Relates" }] });
    if (method === "POST" && path === "/rest/api/3/search/jql") {
      const { jql, properties } = (body ?? {}) as { jql: string; properties?: unknown };
      const requested = Array.isArray(properties)
        ? properties.filter((key): key is string => typeof key === "string")
        : [];
      const matched = [...issues.values()].filter((item) =>
        item.fields.labels.some((label) => jql.includes(`"${label}"`)),
      );
      const page = jiraSearchPage(matched, body);
      return reply({
        issues: page.items.map((item) => ({
          id: item.id,
          key: item.key,
          fields: item.fields,
          properties: Object.fromEntries(
            requested
              .map((key) => [key, item.properties[key]] as const)
              .filter(([, value]) => value !== undefined),
          ),
        })),
        isLast: page.isLast,
        ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
      });
    }
    if (method === "POST" && path === "/rest/api/3/issue") {
      const issueBody = (body ?? {}) as {
        fields: { labels?: string[]; description?: unknown; summary?: string };
        properties?: { key: string; value: unknown }[];
      };
      const id = String(++nextIssueId);
      issues.set(id, {
        id,
        key: `LAB-${id}`,
        properties: Object.fromEntries((issueBody.properties ?? []).map(({ key, value }) => [key, value])),
        fields: {
          project: { id: settings.projectId },
          status: { id: "10", name: "To Do" },
          labels: [...(issueBody.fields.labels ?? [])],
          description: issueBody.fields.description,
          summary: issueBody.fields.summary,
          issuelinks: [],
        },
      });
      lastId = id;
      writes.push({ method, path, body: issueBody as Record<string, unknown> });
      const action = afterCreate;
      afterCreate = undefined;
      action?.();
      return reply({ id, key: `LAB-${id}` });
    }
    if (method === "GET" && path.startsWith("/rest/api/3/issue/")) {
      const id = path.slice("/rest/api/3/issue/".length).split("?")[0];
      const issue = issues.get(id);
      return issue ? reply(issue) : reply(undefined, 404);
    }
    if (method === "PUT" && path.startsWith("/rest/api/3/issue/")) {
      const id = path.slice("/rest/api/3/issue/".length).split(/[?/]/)[0];
      const issue = issues.get(id);
      if (!issue) return reply(undefined, 404);
      const updateBody = (body ?? {}) as {
        update?: { labels?: { add?: string; remove?: string }[] };
      };
      writes.push({ method, path, body: updateBody as Record<string, unknown> });
      if (failLabelUpdate !== undefined) {
        const status = failLabelUpdate;
        failLabelUpdate = undefined;
        return reply(undefined, status);
      }
      for (const entry of updateBody.update?.labels ?? []) {
        if (entry.add && !issue.fields.labels.includes(entry.add))
          issue.fields.labels.push(entry.add);
        if (entry.remove)
          issue.fields.labels = issue.fields.labels.filter((label) => label !== entry.remove);
      }
      return reply(undefined, 204);
    }
    throw new Error(`Unexpected Jira request ${method} ${path}`);
  };
  const workJira = new Jira(transport);
  const service = new LabService(database, workJira);
  const readDb = database.readOnly();
  const containment = new ContainmentService(database, workJira, service);
  const resolver = createLabResolver({
    db: database,
    readDb,
    user: workJira,
    service,
    readService: new LabService(readDb, workJira),
    appContext: () => ({}),
    containment,
    caseHandlers: createCaseHandlers({
      readDb,
      db: database,
      user: workJira,
      reviewJira: workJira,
      labPath: (key: string) => `/jira/software/projects/${key}/apps/test/env`,
      appContext: () => ({}),
    }),
  });
  async function invoke<T>(
    functionKey: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const started = Date.now();
    const response = (await resolver(
      {
        call: { functionKey, payload },
        context: {
          cloudId: site,
          accountId: "untrusted-reviewer",
          extension: { project: { id: settings.projectId } },
        },
      },
      { principal: { accountId: "reviewer" } },
    )) as { ok: true; value: T } | { ok: false; error: string };
    contract.resolver(payload, response, Date.now() - started);
    if (!response.ok) throw new Error(response.error);
    return response.value;
  }
  async function savePressure() {
    const preview = await invoke<CasePreview>("previewCase", { json });
    return invoke<CaseView>("importCase", { json, digest: preview.digest });
  }
  async function createReview(view: CaseView) {
    const before = lastId;
    const after = await invoke<CaseView>("createCaseReview", {
      caseId: view.caseId,
      revision: view.revision,
      calibrationId: view.calibrationId,
      reportHash: view.report!.hash,
      acknowledged: true,
    });
    if (!lastId || lastId === before) throw new Error("The review issue was not created.");
    return { issueId: lastId, view: after };
  }
  async function amend(view: CaseView) {
    const [row] = view.measurements;
    const payload = {
      caseId: view.caseId,
      revision: view.revision,
      rows: [{ id: row.id, instrumentId: row.instrumentId, at: row.at, value: row.value + 1, lot: row.lot }],
    };
    const preview = await invoke<CaseView>("previewCaseAmendment", payload);
    return invoke<CaseView>("amendCaseMeasurements", { ...payload, digest: preview.digest });
  }
  async function validate(issueId: string, target = "Released") {
    let reason: string | undefined;
    let context: ReleaseRefusalContext | undefined;
    const allowed = await containment.validateRelease(site, issueId, target, (why, kind) => {
      reason = why;
      context = kind;
    });
    return { allowed, reason, context };
  }
  function validateEvent(issueId: string, target = "Released") {
    const deferred = new Database(adapter, undefined, { deferSchema: true });
    const validator = createReleaseValidator({
      appContext: () => ({}),
      jira: { async status() { return { name: target }; } },
      containment: new ContainmentService(deferred, workJira, new LabService(deferred, workJira)),
    });
    return validator({
      context: { cloudId: site },
      issue: { id: issueId },
      transition: { to: { id: target === "Done" ? "20" : "30" } },
    });
  }
  function storedRow(caseId: string) {
    const row = adapter.db.prepare(
      "SELECT case_json, revision, policy FROM asfound_imported_cases WHERE case_id = ?",
    ).get(caseId) as { case_json: string; revision: string; policy: string } | undefined;
    if (!row) throw new Error(`Stored case ${caseId} not found`);
    return row;
  }
  function rewriteStoredCase(caseId: string, mutate: (document: CaseDocument) => void) {
    const row = storedRow(caseId);
    const stored = JSON.parse(row.case_json) as CaseDocument | {
      document: CaseDocument;
      reviews: CaseReview[];
    };
    const document = "document" in stored ? stored.document : stored;
    mutate(document);
    adapter.db.prepare(
      "UPDATE asfound_imported_cases SET case_json = ? WHERE case_id = ?",
    ).run(JSON.stringify(stored), caseId);
  }
  function corruptStoredCase(caseId: string, raw: string) {
    adapter.db.prepare(
      "UPDATE asfound_imported_cases SET case_json = ? WHERE case_id = ?",
    ).run(raw, caseId);
  }
  function storedReviews(caseId: string): CaseReview[] {
    const stored = JSON.parse(storedRow(caseId).case_json) as
      | CaseDocument
      | { document: CaseDocument; reviews: CaseReview[] };
    return "document" in stored ? stored.reviews : [];
  }
  return {
    adapter,
    database,
    contract,
    transport,
    site,
    settings,
    json,
    issues,
    writes,
    lastCreatedIssueId: () => lastId,
    deny: (permission: string) => denied.add(permission),
    failLabelUpdateOnce: (status: number) => {
      failLabelUpdate = status;
    },
    afterCreate: (action) => { afterCreate = action; },
    beforeJira: (action) => { beforeJira = action; },
    validateEvent,
    invoke,
    savePressure,
    createReview,
    amend,
    validate,
    async resetAndConfigure(projectId) {
      const previous = await database.getSettings(site);
      await database.reset(site);
      await service.configure(site, { ...settings, projectId }, settings.recordsMode, settingsVersion(previous));
    },
    rewriteStoredCase,
    corruptStoredCase,
    storedRow,
    storedReviews,
  };
}
