import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { Request } from "@forge/resolver";
import { FetchError, getAppContext, ProxyRequestError } from "@forge/api";
import { ForgeSQLAPIError } from "@forge/sql";
import { createAgentActions } from "../src/actions.ts";
import { compareAmendment, createAmendmentPreview } from "../src/amend.ts";
import { createCaseHandlers } from "../src/case-import.ts";
import {
  ContainmentService,
  FIXTURE_HOLD_LOT,
  RELEASE_APPROVAL_REQUIRED,
} from "../src/containment.ts";
import {
  Database,
  forgeSqlAdapter,
  StoragePendingError,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import {
  createAdminResolver,
  createLabResolver,
  createReleaseValidator,
} from "../src/index.ts";
import {
  Jira,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { createAgentHandler, readOnlyJira } from "../src/mcp.ts";
import { evidenceError, sanitizeReply } from "../src/read-auth.ts";
import { LabService, labView, sampleRecords, SETUP_REQUIRED } from "../src/service.ts";
import { SetupSelfTest } from "../src/setup.ts";
import { SELECTABLE_SAMPLES, SAMPLES, type SampleId } from "../../shared/sample-lab.ts";
import { parseRecord } from "../src/records.ts";
import { CalibrationError, PinnedOnsetError } from "../../shared/engine.ts";
import { appError, markDeliberate } from "../src/app-error.ts";

const SITE = "site-judge-integration";
const PROJECT_ID = "10000";
const ISSUE_TYPE_ID = "10001";
const LINK_TYPE_ID = "10002";
const RELEASED_STATUS_ID = "10003";
const MEMBER = "account-member";
const SIGNER = "account-signer";
const NOW = "2026-11-18T10:00:00.000Z";

export interface LatencyConfig {
  jiraMs: number;
  sqlMs: number;
}

export interface RecordedCall {
  kind: "jira" | "sql";
  label: string;
  start: number;
  end: number;
}

/**
 * Deterministic virtual clock for cold-path latency measurement. A call waits
 * until the clock jumps to the earliest pending timer. No real time passes.
 */
export class VirtualLatency {
  private current = 0;
  private config: LatencyConfig | undefined;
  private timers: Array<{ at: number; resolve: () => void }> = [];
  private scheduled = false;
  readonly recorded: RecordedCall[] = [];

  enable(config: LatencyConfig) {
    this.current = 0;
    this.recorded.length = 0;
    this.timers = [];
    this.scheduled = false;
    this.config = config;
  }

  disable() {
    this.config = undefined;
  }

  get now() {
    return this.current;
  }

  async wait(kind: "jira" | "sql", label: string): Promise<void> {
    const config = this.config;
    if (!config) return;
    const start = this.current;
    await this.delay(kind === "jira" ? config.jiraMs : config.sqlMs);
    this.recorded.push({ kind, label, start, end: this.current });
  }

  private delay(ms: number) {
    return new Promise<void>((resolve) => {
      this.timers.push({ at: this.current + ms, resolve });
      this.schedule();
    });
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (!this.timers.length) return;
      let next = this.timers[0].at;
      for (const timer of this.timers) if (timer.at < next) next = timer.at;
      this.current = Math.max(this.current, next);
      const due = this.timers.filter((timer) => timer.at <= this.current);
      this.timers = this.timers.filter((timer) => timer.at > this.current);
      for (const timer of due) timer.resolve();
      if (this.timers.length) this.schedule();
    });
  }
}

class MemorySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly migrations = new Set<string>();
  now = 1_800_000_000;
  statements = 0;
  ddl = 0;
  readonly log: string[] = [];

  constructor(private readonly latency?: VirtualLatency) {
    this.db.function("UNIX_TIMESTAMP", () => this.now);
  }

  async migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
  ): Promise<number> {
    for (const migration of migrations) {
      if (this.migrations.has(migration.name)) continue;
      if (!proceed()) break;
      this.ddl += 1;
      const column = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) /.exec(
        migration.statement,
      );
      if (
        !column ||
        !this.db
          .prepare(`PRAGMA table_info(${column[1]})`)
          .all()
          .some((row) => row.name === column[2])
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
    this.statements += 1;
    this.log.push(statement);
    if (this.latency)
      await this.latency.wait("sql", statement.replace(/\s+/g, " ").slice(0, 72));
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.migrations].map((name) => ({ name })) };
    const table = /(?:FROM|INTO) (asfound_schema|asfound_release_guards|asfound_settings)\b/.exec(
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

type FakeIssue = JiraIssue & {
  _comments: Array<{ id: string; author: { accountId: string }; body: unknown; created: string; updated: string }>;
  _props: Map<string, unknown>;
};

export function createWorld(options: { latency?: VirtualLatency } = {}) {
  const { latency } = options;
  const sql = new MemorySql(latency);
  let jiraRequests = 0;
  let appRequests = 0;
  let userRequests = 0;
  const paths: string[] = [];
  const db = new Database(sql);
  const issues = new Map<string, FakeIssue>();
  let nextId = 60000;
  let nextCommentId = 95000;
  let currentActor = "account-admin";
  let failCreateAfter: number | undefined;
  let createdCount = 0;
  let validateRelease: ReturnType<typeof createReleaseValidator>;
  let issueGate: ((id: string) => Promise<void> | void) | undefined;

  const json = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  });

  const makeTransport = (asApp: boolean): JiraTransport => async (path, init = { method: "GET", headers: {} }) => {
    jiraRequests += 1;
    if (asApp) appRequests += 1;
    else userRequests += 1;
    const method = (init.method ?? "GET").toUpperCase();
    paths.push(`${asApp ? "app" : "user"} ${method} ${path}`);
    if (latency) await latency.wait("jira", `${asApp ? "app" : "user"} ${method} ${path}`);
    const actor = asApp ? "app-asfound" : currentActor;
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;

    if (path === "/rest/api/3/myself") {
      return json(200, {
        accountId: actor,
        accountType: asApp ? "app" : "atlassian",
      });
    }
    if (path.startsWith("/rest/api/3/mypermissions?")) {
      const url = new URL(`https://example.test${path}`);
      const perms = (url.searchParams.get("permissions") ?? "").split(",").filter(Boolean);
      const result: Record<string, { havePermission: boolean }> = {};
      for (const p of perms) {
        result[p] = {
          havePermission: p === "ADMINISTER" ? actor === "account-admin" || asApp : true,
        };
      }
      return json(200, { permissions: result });
    }
    if (path.startsWith("/rest/api/3/project/search")) {
      return json(200, {
        isLast: true,
        values: [{ id: PROJECT_ID, key: "LAB", name: "Lab", projectTypeKey: "software" }],
      });
    }
    if (path === `/rest/api/3/project/${PROJECT_ID}`) {
      return json(200, {
        id: PROJECT_ID,
        key: "LAB",
        name: "Lab",
        projectTypeKey: "software",
        issueTypes: [{ id: ISSUE_TYPE_ID, name: "Task", subtask: false }],
      });
    }
    if (path.startsWith(`/rest/api/3/issue/createmeta/${PROJECT_ID}/issuetypes`)) {
      return json(200, {
        total: 1,
        issueTypes: [{ id: ISSUE_TYPE_ID, name: "Task", subtask: false }],
      });
    }
    if (path === "/rest/api/3/issueLinkType") {
      return json(200, { issueLinkTypes: [{ id: LINK_TYPE_ID, name: "Relates" }] });
    }
    if (path === "/rest/api/3/search/jql") {
      const jql = String(body?.jql ?? "");
      const match = /labels = "([^"]+)"/.exec(jql);
      const list = [...issues.values()].filter(
        (i) => !match || i.fields.labels?.includes(match[1]),
      );
      return json(200, { issues: list.map((i) => ({ id: i.id, key: i.key, fields: i.fields })), isLast: true });
    }
    if (path === "/rest/api/3/issue" && method === "POST") {
      createdCount++;
      if (failCreateAfter !== undefined && createdCount > failCreateAfter) {
        failCreateAfter = undefined;
        return json(400, { errorMessages: ["Simulated failure during setup"] });
      }
      const fields = body?.fields as Record<string, unknown>;
      const id = String(++nextId);
      const key = `LAB-${id}`;
      const issue: FakeIssue = {
        id,
        key,
        fields: {
          project: { id: (fields.project as { id: string }).id },
          summary: String(fields.summary ?? ""),
          description: fields.description as JiraIssue["fields"]["description"],
          labels: (fields.labels as string[]) ?? [],
          status: { name: "Open" },
          issuelinks: [],
          duedate: (fields.duedate as string | undefined) ?? null,
          created: "2026-07-14T09:00:00.000Z",
        },
        _comments: [],
        _props: new Map<string, unknown>(),
      };
      const props = (body?.properties as Array<{ key: string; value: unknown }>) ?? [];
      for (const p of props) issue._props.set(p.key, p.value);
      issues.set(id, issue);
      return json(201, { id, key });
    }
    if (path === "/rest/api/3/issueLink" && method === "POST") {
      const out = issues.get((body?.outwardIssue as { id: string }).id);
      const inn = issues.get((body?.inwardIssue as { id: string }).id);
      const type = body?.type as { id: string };
      if (out && inn) {
        out.fields.issuelinks = [...(out.fields.issuelinks ?? []), { type, inwardIssue: { id: inn.id } }];
        inn.fields.issuelinks = [...(inn.fields.issuelinks ?? []), { type, outwardIssue: { id: out.id } }];
      }
      return json(201, {});
    }

    const issueMatch = /^\/rest\/api\/3\/issue\/(\d+)(?:\?(.*))?$/.exec(path);
    if (issueMatch) {
      if (issueGate && !asApp && method === "GET") await issueGate(issueMatch[1]);
      const issue = issues.get(issueMatch[1]);
      if (!issue) return json(404, { errorMessages: ["Not found"] });
      if (method === "GET") {
        const properties: Record<string, unknown> = {};
        for (const [k, v] of issue._props) properties[k] = v;
        return json(200, { id: issue.id, key: issue.key, fields: issue.fields, properties });
      }
      if (method === "PUT") {
        const fields = (body?.fields as Record<string, unknown>) ?? {};
        if (fields.summary !== undefined) issue.fields.summary = String(fields.summary);
        if (fields.description !== undefined) issue.fields.description = fields.description as JiraIssue["fields"]["description"];
        if (fields.labels !== undefined) issue.fields.labels = fields.labels as string[];
        if (fields.duedate !== undefined) issue.fields.duedate = fields.duedate as string | null;
        const update = (body?.update as { labels?: Array<{ add?: string; remove?: string }> }) ?? {};
        if (update.labels) {
          const set = new Set(issue.fields.labels ?? []);
          for (const op of update.labels) {
            if (op.add) set.add(op.add);
            if (op.remove) set.delete(op.remove);
          }
          issue.fields.labels = [...set];
        }
        for (const p of (body?.properties as Array<{ key: string; value: unknown }>) ?? []) {
          issue._props.set(p.key, p.value);
        }
        return json(204, undefined);
      }
      if (method === "DELETE") {
        issues.delete(issueMatch[1]);
        return json(204, undefined);
      }
    }

    const propListMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties$/.exec(path);
    if (propListMatch) {
      const issue = issues.get(propListMatch[1]);
      if (!issue) return json(404, {});
      return json(200, { keys: [...issue._props.keys()].map((key) => ({ key })) });
    }
    const propMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties\/([^?]+)$/.exec(path);
    if (propMatch) {
      const [, id, key] = propMatch;
      const issue = issues.get(id);
      if (!issue) return json(404, {});
      if (method === "GET") return issue._props.has(key) ? json(200, { key, value: issue._props.get(key) }) : json(404, {});
      if (method === "PUT") { issue._props.set(key, body); return json(200, {}); }
      if (method === "DELETE") { issue._props.delete(key); return json(204, undefined); }
    }

    const commentListMatch = /^\/rest\/api\/3\/issue\/(\d+)\/comment(?:\?.*)?$/.exec(path);
    if (commentListMatch) {
      const issue = issues.get(commentListMatch[1]);
      if (!issue) return json(404, {});
      if (method === "GET") return json(200, { total: issue._comments.length, startAt: 0, maxResults: 100, comments: issue._comments });
      if (method === "POST") {
        const id = String(++nextCommentId);
        const comment = { id, author: { accountId: actor }, body: body?.body, created: NOW, updated: NOW };
        issue._comments.push(comment);
        return json(201, comment);
      }
    }

    const transMatch = /^\/rest\/api\/3\/issue\/(\d+)\/transitions$/.exec(path);
    if (transMatch) {
      const issue = issues.get(transMatch[1]);
      if (!issue) return json(404, {});
      if (method === "GET") {
        return json(200, {
          transitions: [
            { id: "21", name: "Held", to: { id: "10002", name: "Held" } },
            { id: "31", name: "Done", to: { id: "10001", name: "Done" } },
          ],
        });
      }
      if (method === "POST") {
        const id = (body?.transition as { id: string }).id;
        if (id === "31") {
          const verdict = await validateRelease({
            issue: { id: issue.id, key: issue.key },
            transition: { id, name: "Done", to: { id: "10001", name: "Done" } },
            context: { cloudId: SITE },
          });
          if (!verdict.result) return json(400, { errorMessages: [verdict.errorMessage] });
        }
        issue.fields.status = { name: id === "21" ? "Held" : "Done" };
        return json(204, undefined);
      }
    }

    const statusMatch = /^\/rest\/api\/3\/status\/(\d+)$/.exec(path);
    if (statusMatch) {
      return json(200, { id: statusMatch[1], name: statusMatch[1] === RELEASED_STATUS_ID ? "Released" : "Done" });
    }

    return json(404, { errorMessages: [`Unhandled ${method} ${path}`] });
  };

  const userTransport = makeTransport(false);
  const appJira = new Jira(makeTransport(true));
  const userJira = new Jira(userTransport);
  const service = new LabService(db, appJira, SAMPLES["mass-v3"]);
  const containment = new ContainmentService(db, appJira, service);
  const appContext = () => ({ installation: { contexts: [{ cloudId: SITE }] } }) as never;
  const selfTest = new SetupSelfTest(db, appJira, async () => ({
    ok: true,
    message: "OK",
    installed: true,
    transitionCount: 1,
  }));
  validateRelease = createReleaseValidator({
    appContext,
    jira: appJira,
    containment,
  });

  const admin = createAdminResolver({
    db,
    jira: userJira,
    user: userJira,
    service,
    appContext,
    recordsMode: "forge-storage",
    selectable: SELECTABLE_SAMPLES,
    prepareStorage: async () => { await db.ensureSchema("cases"); },
    preflightWorkflow: async () => ({ compatible: true, message: "Workflow is ready." }),
    installGate: async () => ({ message: "Installed" }),
    verifyGate: async (_site, access, target) => {
      const lot = access.records.find((r) => r.record.kind === "lot" && r.record.data.id === FIXTURE_HOLD_LOT);
      if (!lot?.issueId) return { verified: false, message: "Missing sample lot" };
      const v = await validateRelease({
        issue: { id: lot.issueId, key: lot.issueKey },
        transition: { id: "31", name: "Done", to: { id: "10001", name: target.releaseStatus } },
        context: { cloudId: SITE },
      });
      return { verified: !v.result, message: v.errorMessage ?? "Allowed" };
    },
    selfTest: (site, verify) => selfTest.run(site, verify),
  });

  const lab = createLabResolver({
    db,
    readDb: db.readOnly(),
    readService: new LabService(db.readOnly(), userJira, SAMPLES["mass-v3"]),
    user: userJira,
    service,
    appContext,
    containment,
  });

  const agentJira = new Jira(readOnlyJira(userTransport));
  const actions = createAgentActions({
    db: db.readOnly(),
    user: agentJira,
    service: new LabService(db.readOnly(), agentJira, SAMPLES["mass-v3"]),
    now: () => NOW,
  });

  const invokeAdmin = (name: string, payload: unknown = {}, actor = "account-admin") => {
    currentActor = actor;
    return admin({ call: { functionKey: name, payload }, context: { cloudId: SITE, accountId: actor } }) as Promise<{
      ok: boolean;
      error?: string;
      value?: Record<string, unknown>;
    }>;
  };
  const invokeLab = (
    name: string,
    payload: unknown = {},
    extension: Record<string, unknown> = { project: { id: PROJECT_ID } },
    actor = MEMBER,
  ) => {
    currentActor = actor;
    return lab(
      { call: { functionKey: name, payload }, context: { cloudId: SITE, accountId: actor, extension } },
      { principal: { accountId: actor } },
    ) as Promise<{ ok: boolean; error?: string; value?: Record<string, unknown> }>;
  };

  const createProdLab = () => {
    const invocationId = () => "cold-production-invocation";
    const prodDb = new Database(sql, undefined, { deferSchema: true, invocationId });
    const prodJira = new Jira(makeTransport(true));
    const prodService = new LabService(prodDb, prodJira, SAMPLES["mass-v3"]);
    const prodUser = new Jira(userTransport);
    return createLabResolver({
      db: prodDb,
      readDb: prodDb.readOnly(),
      readService: new LabService(prodDb.readOnly(), prodUser, SAMPLES["mass-v3"]),
      user: prodUser,
      service: prodService,
      appContext,
      containment: new ContainmentService(
        prodDb, prodJira, prodService, prodDb.releaseGuardIntake(),
      ),
    });
  };
  const invokeProdLab = (
    name: string,
    payload: unknown = {},
    extension: Record<string, unknown> = { project: { id: PROJECT_ID } },
    actor = MEMBER,
  ) => {
    currentActor = actor;
    return createProdLab()(
      { call: { functionKey: name, payload }, context: { cloudId: SITE, accountId: actor, extension } },
      { principal: { accountId: actor } },
    ) as Promise<{ ok: boolean; error?: string; value?: Record<string, unknown> }>;
  };
  const resetCounts = () => {
    sql.statements = 0;
    sql.ddl = 0;
    sql.log.length = 0;
    jiraRequests = 0;
    appRequests = 0;
    userRequests = 0;
    paths.length = 0;
  };
  const calls = () => [...paths];
  const counts = () => ({
    sql: sql.statements,
    ddl: sql.ddl,
    jira: jiraRequests,
    appJira: appRequests,
    userJira: userRequests,
  });


  return {
    sql,
    db,
    issues,
    resetCounts,
    counts,
    calls,
    appJira,
    userTransport,
    validateRelease,
    actions,
    invokeAdmin,
    invokeLab,
    invokeProdLab,
    setIssueReadGate: (gate?: (id: string) => Promise<void> | void) => {
      issueGate = gate;
    },
    setActor: (a: string) => { currentActor = a; },
    setFailCreateAfter: (n: number) => { failCreateAfter = n; createdCount = 0; },
  };
}
export async function prepareAndConfigure(w: ReturnType<typeof createWorld>) {
  for (let i = 0; i < 5; i++) {
    const prep = await w.invokeAdmin("prepareStorage");
    if (prep.ok) break;
  }
  const bootstrap = await w.invokeAdmin("bootstrap");
  if (!bootstrap.ok) throw new Error(bootstrap.error);
  const saved = await w.invokeAdmin("saveSettings", {
    settingsVersion: bootstrap.value!.settingsVersion,
    projectId: PROJECT_ID,
    issueTypeId: ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  });
  if (!saved.ok) throw new Error(saved.error);
}

export async function createSampleFully(w: ReturnType<typeof createWorld>, sample: SampleId = "mass-v3") {
  let res = await w.invokeAdmin("createSample", { sample, projectId: PROJECT_ID });
  if (!res.ok) throw new Error(res.error);
  while (res.value && !res.value.done && typeof res.value.operation === "string") {
    res = await w.invokeAdmin("createSample", { operation: res.value.operation });
    if (!res.ok) throw new Error(res.error);
  }
  if (res.value?.done !== true) throw new Error("sample not done");
}
export { SITE, PROJECT_ID, MEMBER, SIGNER, NOW };

const FIXED_SENTENCE =
  "Containment stopped on an unexpected reply from Jira or storage";

function expectedSentence(kind: string) {
  return `${FIXED_SENTENCE} (${kind}). Retry; if it repeats, open Configure and run Self-test.`;
}

async function coldWorld() {
  const w = createWorld();
  await prepareAndConfigure(w);
  await createSampleFully(w);
  return w;
}

function failedCalibration(
  records: Awaited<ReturnType<ReturnType<typeof createWorld>["db"]["listRecords"]>>,
) {
  return records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.result === "fail" &&
      entry.issueId,
  )!;
}

function withoutStatus(issue: JiraIssue | undefined) {
  assert.ok(issue, "the fake issue exists");
  delete (issue.fields as Partial<JiraIssue["fields"]>).status;
}


async function mapPassingCalibrationWithoutStatus(
  w: ReturnType<typeof createWorld>,
  records: Awaited<ReturnType<ReturnType<typeof createWorld>["db"]["listRecords"]>>,
) {
  const passing = records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.result !== "fail" &&
      !entry.issueId,
  )!;
  const id = "60020";
  const key = "LAB-60020";
  w.issues.set(id, {
    id,
    key,
    fields: { project: { id: PROJECT_ID }, labels: [], issuelinks: [] },
    _comments: [],
    _props: new Map(),
  } as never);
  await w.db.putRecord(SITE, passing.record, id, key, true);
}

function adminResolver(overrides: {
  user?: object;
  db?: Record<string, unknown>;
  appContext?: () => unknown;
} = {}) {
  return createAdminResolver({
    db: {
      ensureSchema: async () => {},
      getSettings: async () => undefined,
      ...overrides.db,
    } as never,
    jira: {
      projects: async () => [],
      linkTypes: async () => [],
    } as never,
    user: overrides.user as never,
    service: {} as never,
    appContext: (overrides.appContext ??
      (() =>
        ({ installation: { contexts: [{ cloudId: SITE }] } }) as never)) as never,
    recordsMode: "jira",
    selectable: [],
    prepareStorage: async () => {},
    preflightWorkflow: async () => ({ compatible: true, message: "ok" }) as never,
    installGate: async () => ({ message: "ok" }) as never,
    selfTest: async () =>
      ({ ok: true, sampleReady: true, checks: [] }) as never,
  });
}

async function invokeAdminWith(
  resolver: ReturnType<typeof adminResolver>,
  name: string,
  payload: unknown = {},
) {
  return (await resolver({
    call: { functionKey: name, payload },
    context: { cloudId: SITE, accountId: "account-admin" },
  })) as { ok: boolean; error?: string; value?: Record<string, unknown> };
}

test("panelSnapshot over a lot issue without fields.status replies with the fixed TypeError sentence", async () => {
  const w = await coldWorld();
  const records = await w.db.listRecords(SITE);
  const failure = failedCalibration(records);
  const lot = records.find(
    (entry) =>
      entry.record.kind === "lot" &&
      entry.record.data.id === FIXTURE_HOLD_LOT &&
      entry.issueId,
  )!;
  const state = await w.db.getContainment(SITE, lot.issueId!);
  assert.ok(state?.hold, "the sample lot has a saved hold");
  withoutStatus(w.issues.get(lot.issueId!));
  const reply = await w.invokeLab(
    "panelSnapshot",
    {},
    { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } },
    MEMBER,
  );
  assert.deepEqual(reply, { ok: false, error: expectedSentence("TypeError") });
  assert.match(reply.error!, /TypeError/);
  assert.doesNotMatch(reply.error!, /Cannot read properties/);
  assert.doesNotMatch(reply.error!, /reading 'name'/);
});

test("an admin handler returns the fixed TypeError sentence for the absent-status shape", async () => {
  const w = await coldWorld();
  const records = await w.db.listRecords(SITE);
  await mapPassingCalibrationWithoutStatus(w, records);
  const reply = await w.invokeAdmin("runLookBack");
  assert.deepEqual(reply, { ok: false, error: expectedSentence("TypeError") });
  assert.doesNotMatch(reply.error!, /Cannot read properties/);
});

test("an agent action returns the fixed TypeError sentence for the absent-status shape", async () => {
  const w = await coldWorld();
  const records = await w.db.listRecords(SITE);
  const failure = failedCalibration(records);
  await mapPassingCalibrationWithoutStatus(w, records);
  const handler = createAgentHandler("run_lookback", w.actions, () =>
    ({ installation: { contexts: [{ cloudId: SITE }] } }) as never,
  );
  const reply = await handler(
    { issueId: failure.issueId },
    {
      installContext: `ari:cloud:jira::site/${SITE}`,
      principal: { accountId: MEMBER },
    },
  );
  assert.deepEqual(reply, { ok: false, error: expectedSentence("TypeError") });
  assert.doesNotMatch((reply as { error: string }).error, /Cannot read properties/);
});

test("previewAmendment returns the fixed TypeError sentence for the absent-status shape", async () => {
  const w = await coldWorld();
  const records = await w.db.listRecords(SITE);
  await mapPassingCalibrationWithoutStatus(w, records);
  const user = new Jira(w.userTransport);
  const preview = createAmendmentPreview({
    readDb: w.db.readOnly(),
    readService: new LabService(w.db.readOnly(), user, SAMPLES["mass-v3"]),
    user,
    appContext: () =>
      ({ installation: { contexts: [{ cloudId: SITE }] } }) as never,
  });
  const reply = (await preview({
    payload: { revision: "a".repeat(64), rows: [{}] },
    context: {
      cloudId: SITE,
      accountId: MEMBER,
      extension: { project: { id: PROJECT_ID } },
    },
  } as unknown as Request<unknown>)) as { ok: boolean; error?: string };
  assert.deepEqual(reply, { ok: false, error: expectedSentence("TypeError") });
  assert.doesNotMatch(reply.error!, /Cannot read properties/);
});

test("built-in engine classes and JSON.parse failures each map to one fixed sentence with the class name only", async () => {
  const failures: [string, Error][] = [
    ["TypeError", new TypeError("secret type detail")],
    ["RangeError", new RangeError("secret range detail")],
    ["ReferenceError", new ReferenceError("secret reference detail")],
    ["EvalError", new EvalError("secret eval detail")],
    ["URIError", new URIError("secret uri detail")],
    ["AggregateError", new AggregateError([new Error("inner secret")], "secret aggregate detail")],
    ["DOMException", new DOMException("secret dom detail", "TimeoutError")],
  ];
  for (const [kind, error] of failures) {
    const resolver = adminResolver({
      user: { requireAdmin: async () => { throw error; } },
    });
    const reply = await invokeAdminWith(resolver, "bootstrap");
    assert.deepEqual(reply, { ok: false, error: expectedSentence(kind) });
    assert.doesNotMatch(reply.error!, /secret/);
  }
  const invalidJson = new Jira(async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => "{not json",
  }));
  const resolver = adminResolver({ user: invalidJson });
  const reply = await invokeAdminWith(resolver, "bootstrap");
  assert.deepEqual(reply, { ok: false, error: expectedSentence("SyntaxError") });
  assert.doesNotMatch(reply.error!, /Unexpected token|JSON/);
});

test("Forge SQL and Forge API error classes map to fixed sentences with the class name only", async () => {
  const sqlResolver = adminResolver({
    user: { requireAdmin: async () => {} },
    db: {
      ensureSchema: async () => {
        throw new ForgeSQLAPIError(
          { status: 400, statusText: "Bad Request" },
          { code: "SQL_EXECUTION_ERROR", message: "secret SQL table detail" },
        );
      },
    },
  });
  assert.deepEqual(await invokeAdminWith(sqlResolver, "bootstrap"), {
    ok: false,
    error: expectedSentence("ForgeSQLAPIError"),
  });

  for (const [kind, error] of [
    ["FetchError", new FetchError("secret socket detail")],
    ["ProxyRequestError", new ProxyRequestError(502, "secret gateway detail")],
  ] as const) {
    const resolver = adminResolver({
      user: { requireAdmin: async () => { throw error; } },
    });
    const reply = await invokeAdminWith(resolver, "bootstrap");
    assert.deepEqual(reply, { ok: false, error: expectedSentence(kind) });
    assert.doesNotMatch(reply.error!, /secret/);
  }

  const platformNamed = new Error("secret platform detail");
  platformNamed.name = "API_NOT_READY_ERR";
  const namedResolver = adminResolver({
    user: { requireAdmin: async () => { throw platformNamed; } },
  });
  assert.deepEqual(await invokeAdminWith(namedResolver, "bootstrap"), {
    ok: false,
    error: expectedSentence("API_NOT_READY_ERR"),
  });
});

test("the interactive database in index.ts keeps the options the cold counts are pinned with", () => {
  const source = readFileSync(new URL("../../../src/index.ts", import.meta.url), "utf8");
  assert.ok(
    source.includes(
      "const db = new Database(undefined, undefined, { deferSchema: true, invocationId });",
    ),
  );
  assert.match(source, /createLabResolver\(\{\n  db,\n  readDb: db\.readOnly\(\),/);
});

test("one cold production-configured panelSnapshot stays pinned to 35 SQL and 30 Jira calls", async (t) => {
  const w = await coldWorld();
  const records = await w.db.listRecords(SITE);
  const failure = failedCalibration(records);
  const mappedIds = new Set(
    records.flatMap((entry) => (entry.issueId ? [entry.issueId] : [])),
  );
  assert.equal(mappedIds.size, 11);
  w.resetCounts();
  const reply = await w.invokeProdLab(
    "panelSnapshot",
    {},
    { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } },
    MEMBER,
  );
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(w.counts(), {
    sql: 35,
    ddl: 0,
    jira: 30,
    appJira: 15,
    userJira: 15,
  });
  const issueReads = w
    .calls()
    .filter((line) => line.startsWith("user GET /rest/api/3/issue/"));
  assert.equal(issueReads.length, 14);
  t.diagnostic(`panelSnapshot counts ${JSON.stringify({ ...w.counts(), mapped: mappedIds.size, issueReads: issueReads.length })}`);
});

test("mapped authorization reads start the panel issue first, then batches of six and four", async () => {
  const w = await coldWorld();
  const records = await w.db.listRecords(SITE);
  const failure = failedCalibration(records);
  const mappedIds = [...new Set(
    records.flatMap((entry) => (entry.issueId ? [entry.issueId] : [])),
  )];
  assert.equal(mappedIds.length, 11);
  const panelId = failure.issueId!;
  const remaining = new Set(mappedIds);
  const started: string[] = [];
  const releases: (() => void)[] = [];
  w.setIssueReadGate((id) => {
    if (!remaining.delete(id)) return;
    started.push(id);
    return new Promise<void>((resolve) => {
      releases.push(resolve);
    });
  });
  const settle = async (expected: number) => {
    for (let index = 0; index < 500 && started.length < expected; index++)
      await Promise.resolve();
  };
  w.resetCounts();
  const pending = w.invokeProdLab(
    "panelSnapshot",
    {},
    { project: { id: PROJECT_ID }, issue: { id: panelId } },
    MEMBER,
  );
  await settle(1);
  assert.deepEqual(started, [panelId], "the panel issue is read before the pooled mapped order");
  releases[0]();
  await settle(7);
  assert.equal(started.length, 7, "the first pooled wave starts six reads");
  const firstWave = started.slice(1, 7);
  assert.equal(new Set(firstWave).size, 6);
  assert.equal(firstWave.includes(panelId), false);
  for (let index = 1; index <= 6; index++) releases[index]();
  await settle(11);
  assert.equal(started.length, 11, "the second pooled wave waits and starts the remaining four reads");
  const secondWave = started.slice(7);
  assert.equal(new Set(secondWave).size, 4);
  assert.equal(new Set([...firstWave, ...secondWave]).size, 10);
  for (let index = 7; index < 11; index++) releases[index]();
  const reply = await pending;
  assert.equal(reply.ok, true, reply.error);
});

type ColdPathResult = {
  reply: { ok: boolean; error?: string };
  wallMs: number;
  depth: number;
  counts: ReturnType<ReturnType<typeof createWorld>["counts"]>;
};

async function measureColdPath(
  invoke: (
    w: ReturnType<typeof createWorld>,
    failureIssueId: string,
  ) => Promise<{ ok: boolean; error?: string }>,
): Promise<ColdPathResult> {
  const latency = new VirtualLatency();
  const w = createWorld({ latency });
  await prepareAndConfigure(w);
  await createSampleFully(w);
  const failure = failedCalibration(await w.db.listRecords(SITE));
  const sample = async (config: LatencyConfig) => {
    latency.enable(config);
    w.resetCounts();
    const reply = await invoke(w, failure.issueId!);
    const elapsed = latency.now;
    const counts = w.counts();
    latency.disable();
    return { reply, elapsed, counts };
  };
  const weighted = await sample({ jiraMs: 300, sqlMs: 50 });
  const unit = await sample({ jiraMs: 1, sqlMs: 1 });
  return {
    reply: weighted.reply,
    wallMs: weighted.elapsed,
    depth: unit.elapsed,
    counts: weighted.counts,
  };
}

test("cold panelSnapshot and first Lab load shorten the critical path without raising call counts", async (t) => {
  const panel = await measureColdPath((w, issueId) =>
    w.invokeProdLab(
      "panelSnapshot",
      {},
      { project: { id: PROJECT_ID }, issue: { id: issueId } },
      MEMBER,
    ),
  );
  const lab = await measureColdPath((w) => w.invokeProdLab("labSnapshot"));
  const panelBaseline = { wallMs: 5050, depth: 51 };
  const labBaseline = { wallMs: 1650, depth: 18 };
  t.diagnostic(
    `cold path wall/depth panel ${panel.wallMs}/${panel.depth} (before ${panelBaseline.wallMs}/${panelBaseline.depth}), lab ${lab.wallMs}/${lab.depth} (before ${labBaseline.wallMs}/${labBaseline.depth}) counts panel ${panel.counts.sql}/${panel.counts.jira} lab ${lab.counts.sql}/${lab.counts.jira}`,
  );
  assert.equal(panel.reply.ok, true, panel.reply.error);
  assert.equal(lab.reply.ok, true, lab.reply.error);
  assert.deepEqual(panel.counts, {
    sql: 35,
    ddl: 0,
    jira: 30,
    appJira: 15,
    userJira: 15,
  });
  assert.deepEqual(lab.counts, {
    sql: 12,
    ddl: 0,
    jira: 12,
    appJira: 0,
    userJira: 12,
  });
  assert.ok(
    panel.wallMs <= 3250,
    `panelSnapshot fake wall ${panel.wallMs} ms must stay within the re-measured 3250 ms`,
  );
  assert.ok(
    panel.depth <= 27,
    `panelSnapshot critical-path depth ${panel.depth} must stay within the re-measured 27`,
  );
  assert.ok(
    lab.wallMs <= 1250,
    `first Lab load fake wall ${lab.wallMs} ms must stay within the re-measured 1250 ms`,
  );
  assert.ok(
    lab.depth <= 10,
    `first Lab load critical-path depth ${lab.depth} must stay within the re-measured 10`,
  );
});

test("a cold thermal sample without saved onsets stays pinned to 12 SQL on Lab and 32 on panel", async (t) => {
  const thermalWorld = async () => {
    const w = createWorld();
    await prepareAndConfigure(w);
    await createSampleFully(w, "thermal");
    const saved = w.sql.db
      .prepare("SELECT COUNT(*) AS count FROM asfound_containment WHERE lot_issue_id <> 'asfound-evidence-revision'")
      .get() as { count: number };
    assert.equal(saved.count, 0, "the thermal sample has no saved containment rows besides the revision mark");
    return w;
  };
  const labWorld = await thermalWorld();
  labWorld.resetCounts();
  const lab = await labWorld.invokeProdLab("labSnapshot");
  assert.equal(lab.ok, true, lab.error);
  const labSql = labWorld.counts().sql;
  const panelWorld = await thermalWorld();
  const failure = failedCalibration(await panelWorld.db.listRecords(SITE));
  panelWorld.resetCounts();
  const panel = await panelWorld.invokeProdLab(
    "panelSnapshot",
    {},
    { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } },
    MEMBER,
  );
  assert.equal(panel.ok, true, panel.error);
  const panelSql = panelWorld.counts().sql;
  t.diagnostic(`thermal cold SQL lab ${labSql} panel ${panelSql}`);
  assert.equal(labSql, 12, `thermal cold Lab load used ${labSql} SQL`);
  assert.equal(panelSql, 32, `thermal cold panelSnapshot used ${panelSql} SQL`);
});

async function invokeColdStateChange(
  name: "labSnapshot" | "panelSnapshot",
  change: (
    w: ReturnType<typeof createWorld>,
    records: Awaited<ReturnType<ReturnType<typeof createWorld>["db"]["listRecords"]>>,
  ) => Promise<void>,
  position: "first" | "middle" | "last" = "first",
) {
  const w = await coldWorld();
  const records = await w.db.listRecords(SITE);
  const failure = failedCalibration(records);
  const mapped = [...new Set(records.flatMap((entry) => (entry.issueId ? [entry.issueId] : [])))];
  const targetIndex = position === "first"
    ? 0
    : position === "middle"
      ? Math.floor(mapped.length / 2)
      : mapped.length - 1;
  const target = mapped[targetIndex];
  let changed = false;
  w.setIssueReadGate(async (id) => {
    if (changed || id !== target) return;
    changed = true;
    for (let tick = 0; tick < 4; tick++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    await change(w, records);
  });
  w.resetCounts();
  const reply = await w.invokeProdLab(
    name,
    {},
    name === "panelSnapshot"
      ? { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } }
      : { project: { id: PROJECT_ID } },
    MEMBER,
  );
  w.setIssueReadGate(undefined);
  assert.equal(changed, true, `the ${position} mapped read gate fired`);
  return { reply, w, records };
}

test("state changes during mapped reads keep the Lab and panel refusals equal to main", async () => {
  const checksGone = "Finish creating the sample measurements and checks before running a look-back.";
  for (const name of ["labSnapshot", "panelSnapshot"] as const) {
    for (const position of ["first", "middle", "last"] as const) {
      const reset = await invokeColdStateChange(name, async (w) => {
        await w.db.setResetting(SITE, true);
      }, position);
      assert.deepEqual(
        reset.reply,
        { ok: false, error: "Finish the sample reset before opening the lab." },
        `${name} after a reset starts at the ${position} mapped read`,
      );
    }
    const project = await invokeColdStateChange(name, async (w) => {
      const settings = (await w.db.getSettings(SITE))!;
      await w.db.saveSettings(SITE, { ...settings, projectId: "10099" });
    });
    assert.deepEqual(
      project.reply,
      { ok: false, error: "A lab record has moved. Repair its mapping before running." },
      `${name} after the project changes`,
    );
    const removed = await invokeColdStateChange(name, async (w, records) => {
      const instrument = records.find((entry) => entry.record.kind === "instrument")!;
      await w.db.deleteRecord(SITE, "instrument", instrument.record.data.id);
    });
    const instrument = removed.records.find((entry) => entry.record.kind === "instrument")!;
    const calibration = removed.records
      .filter(
        (entry) =>
          entry.record.kind === "calibration" &&
          entry.record.data.instrumentId === instrument.record.data.id,
      )
      .sort((a, b) =>
        a.record.kind === "calibration" && b.record.kind === "calibration"
          ? a.record.data.at.localeCompare(b.record.data.at)
          : 0,
      )[0]!;
    assert.deepEqual(
      removed.reply,
      {
        ok: false,
        error: `calibration ${calibration.record.data.id}: unknown instrument ${instrument.record.data.id}`,
      },
      `${name} after a record is removed`,
    );
    const checks = await invokeColdStateChange(name, async (w) => {
      for (const check of await w.db.listChecks(SITE))
        await w.db.deleteCheck(SITE, check.id);
    });
    assert.deepEqual(
      checks.reply,
      { ok: false, error: checksGone },
      `${name} after checks are deleted`,
    );
  }
});

test("the project guard in read-auth refuses after the project changes and the lab empties during mapped reads", async () => {
  const { reply } = await invokeColdStateChange("labSnapshot", async (w, records) => {
    const settings = (await w.db.getSettings(SITE))!;
    for (const entry of records)
      await w.db.deleteRecord(SITE, entry.record.kind, entry.record.data.id);
    await w.db.saveSettings(SITE, { ...settings, projectId: "10099" });
  });
  assert.deepEqual(reply, { ok: false, error: "The requested evidence is unavailable." });
});

test("refusal and empty Lab paths stay within main's SQL counts", async (t) => {
  const panelWorld = await coldWorld();
  panelWorld.resetCounts();
  const refused = await panelWorld.invokeProdLab(
    "panelSnapshot",
    {},
    { project: { id: PROJECT_ID }, issue: { id: "69999" } },
    MEMBER,
  );
  assert.deepEqual(refused, { ok: false, error: "The requested evidence is unavailable." });
  assert.ok(
    panelWorld.counts().sql <= 3,
    `panel on an unreadable issue used ${panelWorld.counts().sql} SQL`,
  );
  t.diagnostic(`panel on an unreadable issue SQL ${panelWorld.counts().sql}`);

  const emptyWorld = createWorld();
  await prepareAndConfigure(emptyWorld);
  emptyWorld.resetCounts();
  const empty = await emptyWorld.invokeProdLab("labSnapshot");
  assert.equal(empty.ok, true, empty.error);
  assert.ok(
    emptyWorld.counts().sql <= 8,
    `empty first Lab load used ${emptyWorld.counts().sql} SQL`,
  );
  t.diagnostic(`empty first Lab load SQL ${emptyWorld.counts().sql}`);

  const pendingWorld = createWorld();
  pendingWorld.resetCounts();
  const pending = await pendingWorld.invokeProdLab("labSnapshot");
  assert.equal(pending.ok, false);
  assert.match(
    pending.error ?? "",
    /^Preparing lab storage for first use: 0 of 23 steps are ready\./,
  );
  assert.equal(
    pendingWorld.counts().sql,
    2,
    `cold storage-pending Lab load used ${pendingWorld.counts().sql} SQL`,
  );
  t.diagnostic(`cold storage-pending Lab load SQL ${pendingWorld.counts().sql}`);
});

test("a moved-record refusal issues no measurement, check, onset, privacy or lot conflict reads", async () => {
  const { reply, w } = await invokeColdStateChange("labSnapshot", async (world) => {
    const settings = (await world.db.getSettings(SITE))!;
    await world.db.saveSettings(SITE, { ...settings, projectId: "10099" });
  });
  assert.deepEqual(reply, {
    ok: false,
    error: "A lab record has moved. Repair its mapping before running.",
  });
  const reads = w.sql.log.filter((statement) => /^SELECT\b/i.test(statement));
  assert.ok(
    !reads.some((statement) =>
      /FROM asfound_(measurements|checks|containment|lot_customer_conflicts|privacy_accounts)\b/.test(statement),
    ),
    `a late refusal issued guarded reads:\n${reads.join("\n")}`,
  );
});
function caseHandlersWith(readDb: Record<string, unknown>) {
  return createCaseHandlers({
    readDb: {
      getSettingsSnapshot: async () => ({
        settings: { projectId: PROJECT_ID, policy: "step" },
        json: "{}",
      }),
      listImportedCases: async () => ({ cases: [] }),
      getImportedCase: async () => undefined,
      ...readDb,
    } as never,
    db: {
      getImportedCase: async () => undefined,
      insertImportedCase: async () => assert.fail("listCases cannot insert a case"),
      updateImportedCase: async () => assert.fail("listCases cannot update a case"),
    } as never,
    user: { requirePermission: async () => {} } as never,
    reviewJira: {
      caseLabUrl: () => assert.fail("listCases cannot read a review URL"),
      createCaseReview: async () => assert.fail("listCases cannot create a review"),
      findCaseReview: async () => assert.fail("listCases cannot find a review"),
      issue: async () => assert.fail("listCases cannot read a review issue"),
      addLabel: async () => assert.fail("listCases cannot label a review"),
    } as never,
    labPath: () => "/lab",
    appContext: () => ({} as never),
  });
}

function invokeListCases(handlers: ReturnType<typeof caseHandlersWith>) {
  return handlers.listCases({
    context: {
      cloudId: SITE,
      accountId: "account-admin",
      extension: { project: { id: PROJECT_ID } },
    },
    payload: {},
  } as never) as Promise<{
    ok: boolean;
    error?: string;
    pending?: string;
    retryAfterSeconds?: number;
  }>;
}

test("listCases maps TypeError and ForgeSQLAPIError to the fixed sentence", async () => {
  const typed = await invokeListCases(caseHandlersWith({
    getSettingsSnapshot: async () => {
      throw new TypeError("RAW_CASE_TYPE_MARKER in getSettingsSnapshot");
    },
  }));
  assert.deepEqual(typed, { ok: false, error: expectedSentence("TypeError") });
  assert.doesNotMatch(typed.error!, /RAW_CASE_TYPE_MARKER|getSettingsSnapshot/);

  const sql = await invokeListCases(caseHandlersWith({
    getSettingsSnapshot: async () => {
      throw new ForgeSQLAPIError(
        { status: 400, statusText: "Bad Request" },
        { code: "SQL_EXECUTION_ERROR", message: "RAW_CASE_SQL_MARKER" },
      );
    },
  }));
  assert.deepEqual(sql, { ok: false, error: expectedSentence("ForgeSQLAPIError") });
  assert.doesNotMatch(sql.error!, /RAW_CASE_SQL_MARKER|SQL_EXECUTION_ERROR/);
});

test("listCases keeps setup guidance and storage pending metadata", async () => {
  const unconfigured = await invokeListCases(caseHandlersWith({
    getSettingsSnapshot: async () => undefined,
  }));
  assert.deepEqual(unconfigured, { ok: false, error: SETUP_REQUIRED });

  const waiting = "Preparing lab storage for first use: 3 of 22 steps are ready. Retry continues setup.";
  const pending = await invokeListCases(caseHandlersWith({
    getSettingsSnapshot: async () => {
      throw new StoragePendingError(waiting, 12);
    },
  }));
  assert.deepEqual(pending, {
    ok: false,
    pending: "storage",
    retryAfterSeconds: 12,
    error: waiting,
  });
});

function sampleSnapshot(resolveIssues: boolean) {
  const sample = SAMPLES["mass-v3"];
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    ...(resolveIssues
      ? { issueId: String(10000 + index), issueKey: `LAB-${index + 1}` }
      : {}),
    ready: true,
  }));
  const lab = sample.lab();
  lab.instruments = records.flatMap(({ record }) =>
    record.kind === "instrument" ? [record.data] : [],
  );
  lab.calibrations = records.flatMap(({ record }) =>
    record.kind === "calibration" ? [record.data] : [],
  );
  return {
    settings: { policy: "step" },
    lab,
    records,
    failures: [{ id: sample.failureId, issueId: records[0].issueId }],
    revision: "fixture-revision",
  };
}

test("labView maps malformed calculation input and keeps a deliberate calculation refusal", () => {
  const snapshot = () =>
    sampleSnapshot(false) as unknown as Parameters<typeof labView>[0];

  const malformed = snapshot();
  malformed.lab.checks = [null as never];
  const malformedView = labView(malformed);
  const malformedError = (malformedView.lookBacks[0] as { error?: string }).error;
  assert.equal(malformedError, expectedSentence("TypeError"));
  assert.doesNotMatch(malformedError!, /Cannot read properties|reading 'assessment'/);

  const refused = snapshot();
  const target = refused.lab.measurements[0];
  refused.lab.measurements = refused.lab.measurements.map((row) =>
    row.id === target.id
      ? { ...row, decisionRule: { kind: "bogus" } as never }
      : row,
  );
  const refusal = sanitizeReply(labView(refused));
  const refusalError = (refusal.lookBacks[0] as { error?: string }).error;
  assert.equal(
    refusalError,
    `measurement ${target.id}: invalid measurement or agreed decision rule`,
  );
});

test("preview comparison maps before-report failures and keeps a deliberate refusal", () => {
  const snapshot = () =>
    sampleSnapshot(true) as unknown as Parameters<typeof compareAmendment>[0];
  const target = snapshot().lab.measurements[0];
  const cleanRow = { ...target };

  const typedSnapshot = snapshot();
  typedSnapshot.lab.measurements = typedSnapshot.lab.measurements.map((row) =>
    row.id === target.id
      ? Object.defineProperty({ ...row }, "decisionRule", {
          get() {
            throw new TypeError("RAW_AMEND_TYPE_MARKER");
          },
          enumerable: true,
        })
      : row,
  );
  const typed = compareAmendment(typedSnapshot, [cleanRow], new Map());
  const typedError = (typed.failures[0] as { error?: string }).error;
  assert.equal(typedError, expectedSentence("TypeError"));
  assert.doesNotMatch(typedError!, /RAW_AMEND_TYPE_MARKER|Cannot read/);

  const refusedSnapshot = snapshot();
  refusedSnapshot.lab.measurements = refusedSnapshot.lab.measurements.map((row) =>
    row.id === target.id
      ? { ...row, decisionRule: { kind: "bogus" } as never }
      : row,
  );
  const refused = sanitizeReply(compareAmendment(refusedSnapshot, [cleanRow], new Map()));
  const refusedError = (refused.failures[0] as { error?: string }).error;
  assert.equal(
    refusedError,
    `measurement ${target.id}: invalid measurement or agreed decision rule`,
  );
});

test("verified platform error names omitted by isForgePlatformError map to fixed sentences", async () => {
  for (const name of [
    "FUNCTION_ERR",
    "INVALID_REMOTE_ERR",
    "INVALID_CONTAINER_SERVICE_ERR",
  ]) {
    const error = new Error(`RAW_PLATFORM_${name}_MARKER`);
    error.name = name;
    const resolver = adminResolver({
      user: { requireAdmin: async () => { throw error; } },
    });
    const reply = await invokeAdminWith(resolver, "bootstrap");
    assert.deepEqual(reply, { ok: false, error: expectedSentence(name) });
    assert.doesNotMatch(reply.error!, /RAW_PLATFORM|MARKER/);
  }
});

test("a real SDK runtime context failure becomes a fixed class sentence", async () => {
  const resolver = adminResolver({
    user: { requireAdmin: async () => {} },
    appContext: getAppContext,
  });
  const reply = await invokeAdminWith(resolver, "bootstrap");
  assert.equal(reply.ok, false);
  assert.equal(reply.error, expectedSentence("ForgeRuntimeError"));
  assert.doesNotMatch(reply.error!, /Forge runtime not found|runtime\.js/);
});

test("deliberate app messages pass through evidenceError unchanged", () => {
  for (const message of [
    RELEASE_APPROVAL_REQUIRED,
    SETUP_REQUIRED,
    "Jira administrator permission is required.",
    "The handler returned no look-back evidence.",
    "The work item could not be opened.",
  ]) {
    const error = markDeliberate(new Error(message));
    assert.equal(evidenceError(error), error);
  }
});


const FIXED_REPLY =
  "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.";

async function invokeCaseHandler(
  handlers: ReturnType<typeof caseHandlersWith>,
  name: string,
  payload: unknown,
) {
  return (await handlers[name]({
    context: {
      cloudId: SITE,
      accountId: "account-admin",
      extension: { project: { id: PROJECT_ID } },
    },
    payload,
  } as never)) as { ok: boolean; error?: string; value?: unknown };
}

test("previewCase and importCase reject invalid case JSON with fixed guidance and no parser detail", async () => {
  for (const name of ["previewCase", "importCase"] as const) {
    const handlers = caseHandlersWith({});
    const reply = await invokeCaseHandler(
      handlers,
      name,
      name === "importCase"
        ? { json: "RAW_JSON_MARKER", digest: "0".repeat(64) }
        : { json: "RAW_JSON_MARKER" },
    );
    assert.deepEqual(reply, {
      ok: false,
      error: "Invalid case JSON. Check the case file and choose it again.",
    });
    assert.doesNotMatch(
      reply.error!,
      /Unexpected token|RAW_JSON_MARKER|is not valid JSON|position \d/,
    );
  }
});

test("plain SQL transport Errors map to the fixed sentence through bootstrap and listCases", async () => {
  const marker = "RAW_FETCH_MARKER_sql password=hunter2";
  const statement = {
    bindParams() {
      return statement;
    },
    async execute(): Promise<{ rows: unknown }> {
      throw new Error(marker);
    },
  };
  const fakeSql = {
    prepare() {
      return statement;
    },
    async executeDDL(): Promise<unknown> {
      throw new Error(marker);
    },
  };
  const db = new Database(forgeSqlAdapter(fakeSql as never));
  const resolver = createAdminResolver({
    db,
    jira: {} as never,
    user: { requireAdmin: async () => {} } as never,
    service: {} as never,
    appContext: () =>
      ({ installation: { contexts: [{ cloudId: SITE }] } }) as never,
    recordsMode: "jira",
    selectable: [],
    prepareStorage: async () => {},
    preflightWorkflow: async () => ({ compatible: true, message: "ok" }) as never,
    installGate: async () => ({ message: "ok" }) as never,
    selfTest: async () =>
      ({ ok: true, sampleReady: false, checks: [] }) as never,
  });
  const boot = await invokeAdminWith(resolver, "bootstrap");
  assert.deepEqual(boot, { ok: false, error: FIXED_REPLY });
  assert.doesNotMatch(boot.error!, /RAW_FETCH_MARKER_sql|hunter2|SQL_EXECUTION/);

  const listed = await invokeListCases(
    caseHandlersWith({
      getSettingsSnapshot: async () => {
        throw new Error(marker);
      },
    }),
  );
  assert.deepEqual(listed, { ok: false, error: FIXED_REPLY });
  assert.doesNotMatch(listed.error!, /RAW_FETCH_MARKER_sql|hunter2/);
});

test("a rejected Jira body read maps to the fixed sentence in bootstrap", async () => {
  const marker = "RAW_BODY_MARKER_jira password=hunter2";
  const jira = new Jira(async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => {
      throw new Error(marker);
    },
  }));
  const resolver = adminResolver({ user: jira });
  const reply = await invokeAdminWith(resolver, "bootstrap");
  assert.deepEqual(reply, { ok: false, error: FIXED_REPLY });
  assert.doesNotMatch(reply.error!, /RAW_BODY_MARKER_jira|hunter2/);
});

const ADMIN_RESOLVER_NAMES = [
  "bootstrap",
  "prepareStorage",
  "projectDetails",
  "saveSettings",
  "preflightWorkflow",
  "previewInvestigation",
  "createSample",
  "installReleaseGate",
  "verifyReleaseGate",
  "selfTest",
  "resetSample",
  "runLookBack",
  "legacyLotCustomer",
] as const;

const LAB_RESOLVER_NAMES = [
  "labSnapshot",
  "panelSnapshot",
  "storedEvidence",
  "saveRecord",
  "saveMeasurements",
  "holdLot",
  "draftNotice",
  "recoverNotice",
  "withdrawNotice",
  "signRelease",
  "proposeOnset",
  "approveOnset",
  "whatIf",
  "onsetCandidates",
  "acceptCheckProposal",
  "clearStaleHold",
  "prepareStorage",
  "previewAmendment",
  "listCases",
  "previewCase",
  "importCase",
  "openCase",
  "previewCaseAmendment",
  "amendCaseMeasurements",
  "createCaseReview",
  "checkCaseReview",
  "resendCaseReview",
  "openCaseReview",
  "syncStaleCaseReview",
] as const;

test("every registered resolver sanitizes raw TypeError, SyntaxError, SQL, Jira and secret plain Errors", async () => {
  const rawErrors: { make: () => unknown; expected: string }[] = [
    {
      make: () => new TypeError("RAW_TYPE_SECRET at /var/task/handler.js password=hunter2"),
      expected: expectedSentence("TypeError"),
    },
    {
      make: () => new SyntaxError("RAW_SYNTAX_SECRET Unexpected token < in JSON"),
      expected: expectedSentence("SyntaxError"),
    },
    {
      make: () =>
        new ForgeSQLAPIError(
          { status: 400, statusText: "Bad Request" },
          {
            code: "SQL_EXECUTION_ERROR",
            message: "RAW_SQL_SECRET SELECT password FROM secrets",
          },
        ),
      expected: expectedSentence("ForgeSQLAPIError"),
    },
    {
      make: () => new FetchError("RAW_FETCH_SECRET https://internal.example/token=hunter2"),
      expected: expectedSentence("FetchError"),
    },
    {
      make: () => new Error("RAW_PLAIN_SECRET password=hunter2 sql=SELECT * FROM secrets"),
      expected: FIXED_REPLY,
    },
  ];
  const secret = /RAW_[A-Z_]+|hunter2|var\/task|internal\.example|SELECT password/;
  for (const { make, expected } of rawErrors) {
    const error = make();
    const admin = createAdminResolver({
      db: {} as never,
      jira: {} as never,
      user: {
        requireAdmin: async () => {
          throw error;
        },
      } as never,
      service: {} as never,
      appContext: () =>
        ({ installation: { contexts: [{ cloudId: SITE }] } }) as never,
      recordsMode: "jira",
      selectable: [],
      prepareStorage: async () => {},
      preflightWorkflow: async () => ({ compatible: true, message: "ok" }) as never,
      installGate: async () => ({ message: "ok" }) as never,
      selfTest: async () =>
        ({ ok: true, sampleReady: false, checks: [] }) as never,
    });
    for (const name of ADMIN_RESOLVER_NAMES) {
      const reply = await invokeAdminWith(admin, name);
      assert.equal(reply.ok, false, `admin ${name}`);
      assert.equal(reply.error, expected, `admin ${name}`);
      assert.doesNotMatch(JSON.stringify(reply), secret, `admin ${name}`);
    }
    const fail = async (): Promise<never> => {
      throw error;
    };
    const throwing = new Proxy(
      {},
      { get: () => fail },
    ) as never;
    const appContext = () =>
      ({ installation: { contexts: [{ cloudId: SITE }] } }) as never;
    const lab = createLabResolver({
      db: throwing,
      readDb: throwing,
      readService: throwing,
      user: throwing,
      service: throwing,
      appContext,
      containment: throwing,
      prepareStorage: fail,
      previewAmendment: createAmendmentPreview({
        readDb: throwing,
        readService: throwing,
        user: throwing,
        appContext,
      }),
      caseHandlers: createCaseHandlers({
        readDb: throwing,
        db: throwing,
        user: throwing,
        reviewJira: throwing,
        labPath: () => "/lab",
        appContext,
      }),
    });
    for (const name of LAB_RESOLVER_NAMES) {
      const reply = (await lab(
        {
          call: { functionKey: name, payload: {} },
          context: {
            cloudId: SITE,
            accountId: MEMBER,
            extension: { project: { id: PROJECT_ID }, issue: { id: "10001" } },
          },
        },
        { principal: { accountId: MEMBER } },
      )) as { ok: boolean; error?: string };
      assert.equal(reply.ok, false, `lab ${name}`);
      assert.equal(reply.error, expected, `lab ${name}`);
      assert.doesNotMatch(JSON.stringify(reply), secret, `lab ${name}`);
    }
    for (const tool of [
      "check_fit_for_use",
      "run_lookback",
      "list_suspect_results",
      "explain_verdict",
    ] as const) {
      const handler = createAgentHandler(
        tool,
        (async () => {
          throw error;
        }) as never,
        appContext,
      );
      const reply = await handler(
        {},
        {
          installContext: `ari:cloud:jira::site/${SITE}`,
          principal: { accountId: MEMBER },
        },
      );
      assert.equal(reply.ok, false, `agent ${tool}`);
      assert.equal(reply.error, expected, `agent ${tool}`);
      assert.doesNotMatch(JSON.stringify(reply), secret, `agent ${tool}`);
    }
  }
});

test("every allow-listed deliberate message still passes unchanged", () => {
  const deliberate = [
    RELEASE_APPROVAL_REQUIRED,
    "Release requirements are not verified for this lot. Verification reference LAB-7.",
    "This evidence requires a human hold. Use Repair hold.",
    "This evidence requires a human hold. In the lot panel, use Repair hold, then have a different person choose Approve release.",
    "This source still flags this lot on the current evidence. Use Repair hold and a second-person approval instead.",
    "This lot has an unresolved Jira hold. Reconcile its existing marker before placing another hold.",
    "Onset needs re-approval under the current approval rules.",
    "Reload Setup to confirm the current sample before checking release protection.",
    SETUP_REQUIRED,
    "Run guided setup (install) again to record the release status ids.",
    "Choose a Jira software space and save settings.",
    "Workflow protection is unverified. Run guided setup (install) again to record the release status ids.",
    "The app's Rovo/MCP handler probe could not finish. Run Self-test again to retry. Rovo chat and MCP Connected apps are tenant-gated and are not checked here.",
    "Forge SQL write, read or cleanup failed. Ask the installer to check that this environment's SQL database is provisioned and its schema migrations succeeded, then retry.",
    "The handler returned no look-back evidence.",
    "The requested evidence is unavailable.",
    "Choose a listed sample.",
    "Choose a valid timestamp.",
    "Reload the lab before saving your edit.",
    "Type RESET to confirm sample deletion.",
    "Enter a written reason of 1 to 500 characters.",
    "The lab changed. Reload before saving your edit.",
    "Measurement M-1 cannot move to another lot or instrument.",
    "Invalid case JSON. Check the case file and choose it again.",
    "The work item could not be opened.",
  ];
  for (const message of deliberate) {
    const error = markDeliberate(new Error(message));
    assert.equal(evidenceError(error), error, message);
    assert.equal((evidenceError(error) as Error).message, message);
  }
});

const FIXED_ROUND_3_REPLY =
  "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.";

const forgeSource = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const sharedSource = (path: string) =>
  readFileSync(new URL(`../../../../shared/${path}`, import.meta.url), "utf8");

function substituted(literal: string): string {
  return literal.replace(/\$\{[^}]*\}/g, "1").replace(/\s+/g, " ").trim();
}

test("FV-01 thermal saveRecord preserves the missing comparison load refusal", async () => {
  const w = createWorld();
  await prepareAndConfigure(w);
  await createSampleFully(w, "thermal");

  const snapshot = await w.invokeProdLab("labSnapshot");
  assert.equal(snapshot.ok, true, snapshot.error);
  const { records, revision } = snapshot.value!;
  assert.ok(Array.isArray(records));
  assert.equal(typeof revision, "string");
  const calibration = records.find(({ record }) =>
    record.kind === "calibration" && record.data.id === "CAL-TPAC1-JUN",
  );
  assert.ok(calibration);
  const record = parseRecord(calibration.record);
  assert.equal(record.kind, "calibration");

  const reply = await w.invokeProdLab("saveRecord", {
    revision,
    record: { ...record, data: { ...record.data, link: "relative", point: undefined } },
  });
  assert.deepEqual(reply, {
    ok: false,
    error:
      "calibration CAL-TPAC1-JUN needs a point, or REF-PRT a nominal, to carry its error over a relative link",
  });
  const after = await w.invokeProdLab("labSnapshot");
  assert.equal(after.ok, true, after.error);
  assert.equal(after.value!.revision, revision);
});

test("thermal labSnapshot preserves the incompatible legacy link refusal", async () => {
  const w = createWorld();
  await prepareAndConfigure(w);
  await createSampleFully(w, "thermal");

  // Normal edits cannot change a historical instrument's unit.
  const legacy = (await w.db.listRecords(SITE)).find(({ record }) =>
    record.kind === "instrument" && record.data.id === "TP-AC1",
  );
  assert.ok(legacy);
  assert.equal(legacy.record.kind, "instrument");
  await w.db.putRecord(
    SITE,
    { ...legacy.record, data: { ...legacy.record.data, unit: "g" } },
    legacy.issueId,
    legacy.issueKey,
    legacy.ready,
  );

  const reply = await w.invokeProdLab("labSnapshot");
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.value!.lookBacks, [{
    failureId: "CAL-PRT-OCT-FAILED",
    error: "calibration CAL-TPAC1-JUN links °C to g, which do not convert",
  }]);
});

test("R2-01 an out-of-window pinned onset refusal reaches the caller unchanged", async () => {
  const w = await coldWorld();
  const records = await w.db.listRecords(SITE);
  const failure = failedCalibration(records);
  const extension = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
  const snapshot = await w.invokeProdLab("panelSnapshot", {}, extension, MEMBER);
  assert.equal(snapshot.ok, true, snapshot.error);
  const reply = await w.invokeProdLab(
    "whatIf",
    { pinnedOnset: "2099-01-01T00:00:00.000Z", revision: snapshot.value!.revision },
    extension,
    MEMBER,
  );
  assert.deepEqual(reply, {
    ok: false,
    error:
      "pinned onset: choose a timestamp inside the suspect window, no later than the failure",
  });
});

test("R2-01 nested engine refusals remain unchanged after final reply handling", () => {
  const snapshot = () => sampleSnapshot(true) as unknown as Parameters<typeof labView>[0];
  const malformed = snapshot();
  const failureId = malformed.failures[0].id;
  malformed.lab.calibrations = malformed.lab.calibrations.map((calibration) =>
    calibration.id === failureId ? { ...calibration, asFoundU: -1 } : calibration,
  );
  const view = sanitizeReply(labView(malformed));
  assert.equal(
    (view.lookBacks[0] as { error?: string }).error,
    `calibration ${failureId}: invalid error, uncertainty, coverage factor or adjustment record`,
  );
  const before = snapshot();
  const target = before.lab.measurements[0];
  before.lab.measurements = before.lab.measurements.map((row) =>
    row.id === target.id ? { ...row, decisionRule: { kind: "bogus" } as never } : row,
  );
  const compared = sanitizeReply(compareAmendment(before, [{ ...target }], new Map()));
  assert.equal(
    (compared.failures[0] as { error?: string }).error,
    `measurement ${target.id}: invalid measurement or agreed decision rule`,
  );
});

test("R2-02 an app-like Jira body rejection shows the fixed sentence", async () => {
  const message = "Refresh the Look-back panel. RAW_JIRA_BODY";
  const rejections: Array<() => unknown> = [
    () => Object.assign(new Error(message), { name: "NetworkError" }),
    () => new DOMException(message, "NetworkError"),
    () => new Error(message),
  ];
  for (const make of rejections) {
    const rejection = make();
    const jira = new Jira(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw rejection;
      },
    }));
    const reply = await invokeAdminWith(adminResolver({ user: jira }), "bootstrap");
    assert.deepEqual(reply, { ok: false, error: FIXED_ROUND_3_REPLY });
  }
});

test("R2-03 the same unknown message stays fixed across calls in one process", async () => {
  const marker = "Unknown field RAW_FIELD_MARKER";
  for (const make of [Error, appError, Error]) {
    const resolver = adminResolver({
      user: {
        requireAdmin: async () => {
          throw make(marker);
        },
      },
    });
    assert.deepEqual(await invokeAdminWith(resolver, "bootstrap"), {
      ok: false,
      error: FIXED_ROUND_3_REPLY,
    });
  }
  const deliberate = markDeliberate(new Error(marker));
  const [kept, hidden] = await Promise.all([
    invokeAdminWith(
      adminResolver({
        user: {
          requireAdmin: async () => {
            throw deliberate;
          },
        },
      }),
      "bootstrap",
    ),
    invokeAdminWith(
      adminResolver({
        user: {
          requireAdmin: async () => {
            throw new Error(marker);
          },
        },
      }),
      "bootstrap",
    ),
  ]);
  assert.deepEqual(kept, { ok: false, error: marker });
  assert.deepEqual(hidden, { ok: false, error: FIXED_ROUND_3_REPLY });
  assert.deepEqual(
    await invokeAdminWith(
      adminResolver({
        user: {
          requireAdmin: async () => {
            throw new Error(marker);
          },
        },
      }),
      "bootstrap",
    ),
    { ok: false, error: FIXED_ROUND_3_REPLY },
  );
});

test("R2-04 a provider subclass or raw name never appears in the public sentence", async () => {
  class RAW_LABEL extends Error {
    constructor() {
      super("secret subclass detail");
      this.name = "FUNCTION_ERR";
    }
  }
  let reply = await invokeAdminWith(
    adminResolver({
      user: {
        requireAdmin: async () => {
          throw new RAW_LABEL();
        },
      },
    }),
    "bootstrap",
  );
  assert.equal(reply.error, expectedSentence("FUNCTION_ERR"));
  assert.doesNotMatch(reply.error!, /RAW_LABEL/);

  class RAW_NAME extends Error {
    constructor() {
      super("secret raw name detail");
      this.name = "RAW_NAME_MARKER";
    }
  }
  reply = await invokeAdminWith(
    adminResolver({
      user: {
        requireAdmin: async () => {
          throw new RAW_NAME();
        },
      },
    }),
    "bootstrap",
  );
  assert.deepEqual(reply, { ok: false, error: FIXED_ROUND_3_REPLY });

  class RAW_FETCH extends FetchError {
    constructor() {
      super("secret fetch detail");
      this.name = "RAW_FETCH_MARKER";
    }
  }
  reply = await invokeAdminWith(
    adminResolver({
      user: {
        requireAdmin: async () => {
          throw new RAW_FETCH();
        },
      },
    }),
    "bootstrap",
  );
  assert.equal(reply.error, expectedSentence("FetchError"));

  class RAW_HTTP extends ProxyRequestError {
    constructor() {
      super(502, "secret proxy detail");
      this.name = "RAW_HTTP_MARKER";
    }
  }
  reply = await invokeAdminWith(
    adminResolver({
      user: {
        requireAdmin: async () => {
          throw new RAW_HTTP();
        },
      },
    }),
    "bootstrap",
  );
  assert.equal(reply.error, expectedSentence("ProxyRequestError"));
  for (const raw of ["RAW_LABEL", "RAW_NAME_MARKER", "RAW_FETCH_MARKER", "RAW_HTTP_MARKER"])
    assert.doesNotMatch(reply.error!, new RegExp(raw));
});

test("every plain Error throw in the engine and sample has resolver coverage or is unreachable", () => {
  const throwsIn = (path: string) => {
    const source = sharedSource(path);
    return [...source.matchAll(/\bthrow\s+new\s+Error\s*\(/g)].map((match) => {
      const literal = /^\s*(["'`])([\s\S]*?)\1/.exec(source.slice(match.index + match[0].length));
      assert.ok(literal, `${path}: classify the new plain Error throw`);
      return literal[2];
    });
  };
  assert.deepEqual(throwsIn("engine.ts"), [
    // Unreachable: lookBack validates the supplied calibration and all lab
    // calibration, measurement and check references before instrumentFor.
    // Forge derives the failure instrument from that calibration. Case import checks
    // both IDs before calling calibrationComparisonLoad.
    "unknown instrument ${id}",
    // Covered through saveRecord in the FV-01 test above.
    "calibration ${cal.id} needs a point, or ${parent.id} a nominal, to carry its error over a ${cal.link} link",
    // Covered through labSnapshot in the incompatible legacy link test above.
    "calibration ${cal.id} links ${parent.unit} to ${child.unit}, which do not convert",
  ]);
  assert.deepEqual(throwsIn("sample-lab.ts"), []);
});

test("main deliberate messages enumerated from source pass unchanged", async () => {
  const engineMessages = [
    ...sharedSource("engine.ts").matchAll(/new (?:CalibrationError|PinnedOnsetError)\(\s*(["'`])([\s\S]*?)\1/g),
  ].map((match) => substituted(match[2]));
  assert.ok(
    engineMessages.includes("failure: invalid as-found, uncertainty, coverage factor or time"),
    "source enumeration finds the invalid calibration failure",
  );
  assert.ok(
    engineMessages.includes(
      "pinned onset: choose a timestamp inside the suspect window, no later than the failure",
    ),
  );
  for (const message of engineMessages) {
    for (const error of [new CalibrationError(message), new PinnedOnsetError(message)]) {
      const reply = await invokeAdminWith(
        adminResolver({
          user: {
            requireAdmin: async () => {
              throw error;
            },
          },
        }),
        "bootstrap",
      );
      assert.deepEqual(reply, { ok: false, error: message });
    }
  }

  const containment = forgeSource("src/containment.ts");
  const release = /export const RELEASE_APPROVAL_REQUIRED =\s*"([^"]+)"/.exec(containment)?.[1];
  assert.ok(release, "source enumeration finds RELEASE_APPROVAL_REQUIRED");
  const setupCheck = /`(Release requirements are not verified for this lot\. Verification reference [^`]*)`/.exec(containment)?.[1];
  assert.ok(setupCheck, "source enumeration finds the verification-reference form");
  const releaseMessages = [release, substituted(setupCheck)];

  const guided = new Set<string>();
  for (const file of ["src/service.ts", "src/setup.ts", "src/containment.ts", "src/index.ts", "src/workflow.ts"]) {
    const text = forgeSource(file);
    for (const match of text.matchAll(/`([^`]*guided setup[^`]*)`/g))
      guided.add(substituted(match[1]));
    for (const match of text.matchAll(/"([^"\n]*guided setup[^"\n]*)"/g))
      guided.add(match[1]);
  }
  assert.ok(guided.size >= 3, "source enumeration finds guided setup guidance");
  const setup = forgeSource("src/setup.ts");
  if (setup.includes("`Workflow protection is unverified. ${unverifiedMessage}`"))
    for (const message of [...guided])
      if (message.startsWith("Run guided setup")) guided.add(`Workflow protection is unverified. ${message}`);

  for (const message of [...releaseMessages, ...guided]) {
    const reply = await invokeAdminWith(
      adminResolver({
        user: {
          requireAdmin: async () => {
            throw markDeliberate(new Error(message));
          },
        },
      }),
      "bootstrap",
    );
    assert.deepEqual(reply, { ok: false, error: message });
  }
});
