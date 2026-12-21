import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { createAgentActions } from "../src/actions.ts";
import { createAmendmentPreview } from "../src/amend.ts";
import { createCaseHandlers } from "../src/case-import.ts";
import {
  ContainmentService,
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
} from "../src/containment.ts";
import {
  Database,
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
import { LabService, type LotContext } from "../src/service.ts";
import { SetupSelfTest } from "../src/setup.ts";
import { Panel, type PanelData } from "../ui/src/Panel.tsx";

const SITE = "site-matrix";
const PROJECT_ID = "10000";
const OTHER_PROJECT_ID = "20000";
const ISSUE_TYPE_ID = "10001";
const LINK_TYPE_ID = "10002";
const DENIED_MESSAGE = "The requested evidence is unavailable.";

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
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.migrations].map((name) => ({ name })) };
    const table = /(?:FROM|INTO) (asfound_schema|asfound_release_guards|asfound_settings|asfound_imported_cases)\b/.exec(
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

interface PrincipalRule {
  admin: boolean;
  browse: boolean;
  permissions: Set<string>;
  hiddenIssues: Set<string>;
}

const ALL_PERMS = [
  "BROWSE_PROJECTS",
  "EDIT_ISSUES",
  "CREATE_ISSUES",
  "LINK_ISSUES",
  "TRANSITION_ISSUES",
  "ADD_COMMENTS",
];

function createJiraWorld() {
  let nextId = 50000;
  let nextCommentId = 90000;
  const issues = new Map<string, JiraIssue & { _comments: Array<{ id: string; body: unknown; created: string; updated: string }>; _props: Map<string, unknown> }>();
  const writes: Array<{ method: string; path: string; actor: string }> = [];
  const groups = new Map<string, string[]>();
  const failedGroupReads = new Set<string>();
  let groupReads = 0;
  let currentActor = "account-admin";
  let gateInstalled = false;
  let failNextLink = false;

  const principals = new Map<string, PrincipalRule>([
    ["account-admin", { admin: true, browse: true, permissions: new Set(ALL_PERMS), hiddenIssues: new Set() }],
    ["account-member", { admin: false, browse: true, permissions: new Set(ALL_PERMS), hiddenIssues: new Set() }],
    ["account-signer", { admin: false, browse: true, permissions: new Set(ALL_PERMS), hiddenIssues: new Set() }],
    ["account-reader", { admin: false, browse: true, permissions: new Set(["BROWSE_PROJECTS"]), hiddenIssues: new Set() }],
    ["account-outsider", { admin: false, browse: false, permissions: new Set(), hiddenIssues: new Set() }],
    ["account-limited", { admin: false, browse: true, permissions: new Set(ALL_PERMS), hiddenIssues: new Set() }],
    ["account-no-edit", { admin: false, browse: true, permissions: new Set(ALL_PERMS.filter((p) => p !== "EDIT_ISSUES")), hiddenIssues: new Set() }],
    ["account-no-create", { admin: false, browse: true, permissions: new Set(ALL_PERMS.filter((p) => p !== "CREATE_ISSUES")), hiddenIssues: new Set() }],
    ["account-no-link", { admin: false, browse: true, permissions: new Set(ALL_PERMS.filter((p) => p !== "LINK_ISSUES")), hiddenIssues: new Set() }],
    ["account-no-transition", { admin: false, browse: true, permissions: new Set(ALL_PERMS.filter((p) => p !== "TRANSITION_ISSUES")), hiddenIssues: new Set() }],
    ["account-no-comment", { admin: false, browse: true, permissions: new Set(ALL_PERMS.filter((p) => p !== "ADD_COMMENTS")), hiddenIssues: new Set() }],
  ]);

  const json = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  });

  const makeTransport = (asApp: boolean): JiraTransport => async (path, init = { method: "GET", headers: {} }) => {
    const method = (init.method ?? "GET").toUpperCase();
    const actor = asApp ? "app" : currentActor;
    if (method !== "GET" && !path.startsWith("/rest/api/3/search/jql")) {
      writes.push({ method, path, actor });
    }
    const rule = asApp
      ? { admin: true, browse: true, permissions: new Set(ALL_PERMS), hiddenIssues: new Set<string>() }
      : (principals.get(currentActor) ?? { admin: false, browse: false, permissions: new Set<string>(), hiddenIssues: new Set<string>() });

    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;

    if (path === "/rest/api/3/myself") {
      return json(200, {
        accountId: asApp ? "app-asfound" : actor,
        accountType: asApp ? "app" : "atlassian",
      });
    }
    if (path === "/rest/api/3/myself?expand=groups") {
      groupReads++;
      if (failedGroupReads.has(actor)) return json(503, { errorMessages: ["Groups unavailable"] });
      const names = groups.get(actor) ?? [];
      return json(200, { accountId: actor, groups: { size: names.length, items: names.map((name) => ({ name })) } });
    }
    if (path.startsWith("/rest/api/3/mypermissions?")) {
      const url = new URL(`https://example.test${path}`);
      const perms = (url.searchParams.get("permissions") ?? "").split(",").filter(Boolean);
      const issueId = url.searchParams.get("issueId");
      if (issueId && rule.hiddenIssues.has(issueId)) return json(404, { errorMessages: ["Not found"] });
      const result: Record<string, { havePermission: boolean }> = {};
      for (const p of perms) {
        result[p] = {
          havePermission:
            p === "ADMINISTER"
              ? rule.admin
              : p === "BROWSE_PROJECTS"
                ? rule.browse
                : rule.browse && rule.permissions.has(p),
        };
      }
      return json(200, { permissions: result });
    }
    if (path.startsWith("/rest/api/3/project/search")) {
      return json(200, {
        isLast: true,
        values: [
          { id: PROJECT_ID, key: "LAB", name: "Lab", projectTypeKey: "software" },
          { id: OTHER_PROJECT_ID, key: "OTHER", name: "Other", projectTypeKey: "software" },
        ],
      });
    }
    if (path === `/rest/api/3/project/${PROJECT_ID}` || path === `/rest/api/3/project/${OTHER_PROJECT_ID}`) {
      if (!rule.browse) return json(404, { errorMessages: ["Not found"] });
      const id = path.endsWith(PROJECT_ID) ? PROJECT_ID : OTHER_PROJECT_ID;
      return json(200, {
        id,
        key: id === PROJECT_ID ? "LAB" : "OTHER",
        name: id === PROJECT_ID ? "Lab" : "Other",
        projectTypeKey: "software",
        self: `https://example.atlassian.net/rest/api/3/project/${id}`,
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
      const list = [...issues.values()].filter((issue) => {
        if (rule.hiddenIssues.has(issue.id)) return false;
        if (jql.includes(`project = ${PROJECT_ID}`) && issue.fields.project?.id !== PROJECT_ID) return false;
        if (jql.includes("labels =")) {
          const match = /labels = "([^"]+)"/.exec(jql);
          if (match && !issue.fields.labels?.includes(match[1])) return false;
        }
        return true;
      });
      return json(200, { issues: list.map((i) => ({ id: i.id, key: i.key, fields: i.fields })), isLast: true });
    }
    if (path === "/rest/api/3/issue" && method === "POST") {
      const fields = body?.fields as Record<string, unknown>;
      const proj = (fields.project as { id: string }).id;
      const id = String(++nextId);
      const key = `LAB-${id}`;
      const issue = {
        id,
        key,
        fields: {
          project: { id: proj },
          summary: String(fields.summary ?? ""),
          description: fields.description as JiraIssue["fields"]["description"],
          labels: (fields.labels as string[]) ?? [],
          status: { id: "10", name: "Open" },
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
      if (failNextLink) {
        failNextLink = false;
        return json(500, { errorMessages: ["Simulated link failure"] });
      }
      const outwardId = (body?.outwardIssue as { id: string }).id;
      const inwardId = (body?.inwardIssue as { id: string }).id;
      const type = body?.type as { id: string };
      const out = issues.get(outwardId);
      const inn = issues.get(inwardId);
      if (out && inn) {
        out.fields.issuelinks = [...(out.fields.issuelinks ?? []), { type, inwardIssue: { id: inn.id } }];
        inn.fields.issuelinks = [...(inn.fields.issuelinks ?? []), { type, outwardIssue: { id: out.id } }];
      }
      return json(201, {});
    }

    const issueMatch = /^\/rest\/api\/3\/issue\/(\d+)(?:\?(.*))?$/.exec(path);
    if (issueMatch) {
      const [, id] = issueMatch;
      const issue = issues.get(id);
      if (!issue || !rule.browse || rule.hiddenIssues.has(id)) return json(404, { errorMessages: ["Not found"] });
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
        const props = (body?.properties as Array<{ key: string; value: unknown }>) ?? [];
        for (const p of props) issue._props.set(p.key, p.value);
        return json(204, undefined);
      }
      if (method === "DELETE") {
        issues.delete(id);
        return json(204, undefined);
      }
    }

    const propListMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties$/.exec(path);
    if (propListMatch) {
      const issue = issues.get(propListMatch[1]);
      if (!issue || !rule.browse || rule.hiddenIssues.has(propListMatch[1])) return json(404, {});
      return json(200, { keys: [...issue._props.keys()].map((key) => ({ key })) });
    }
    const propMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties\/([^?]+)$/.exec(path);
    if (propMatch) {
      const [, id, key] = propMatch;
      const issue = issues.get(id);
      if (!issue || !rule.browse || rule.hiddenIssues.has(id)) return json(404, {});
      if (method === "GET") {
        return issue._props.has(key) ? json(200, { key, value: issue._props.get(key) }) : json(404, {});
      }
      if (method === "PUT") {
        issue._props.set(key, body);
        return json(200, {});
      }
      if (method === "DELETE") {
        issue._props.delete(key);
        return json(204, undefined);
      }
    }

    const commentListMatch = /^\/rest\/api\/3\/issue\/(\d+)\/comment(?:\?.*)?$/.exec(path);
    if (commentListMatch) {
      const issue = issues.get(commentListMatch[1]);
      if (!issue || !rule.browse || rule.hiddenIssues.has(commentListMatch[1])) return json(404, {});
      if (method === "GET") {
        return json(200, { total: issue._comments.length, startAt: 0, maxResults: 100, comments: issue._comments });
      }
      if (method === "POST") {
        const id = String(++nextCommentId);
        const now = "2026-11-18T10:00:00.000Z";
        const comment = {
          id,
          author: { accountId: asApp ? "app-asfound" : actor },
          body: body?.body,
          created: now,
          updated: now,
        };
        issue._comments.push(comment);
        return json(201, comment);
      }
    }
    const commentMatch = /^\/rest\/api\/3\/issue\/(\d+)\/comment\/(\d+)$/.exec(path);
    if (commentMatch) {
      const [, issueId, commentId] = commentMatch;
      const issue = issues.get(issueId);
      if (!issue || !rule.browse || rule.hiddenIssues.has(issueId)) return json(404, {});
      const idx = issue._comments.findIndex((c) => c.id === commentId);
      if (idx === -1) return json(404, {});
      if (method === "GET") return json(200, issue._comments[idx]);
      if (method === "PUT") {
        issue._comments[idx] = { ...issue._comments[idx], body: body?.body, updated: "2026-11-18T10:05:00.000Z" };
        return json(200, issue._comments[idx]);
      }
      if (method === "DELETE") {
        issue._comments.splice(idx, 1);
        return json(204, undefined);
      }
    }

    const transMatch = /^\/rest\/api\/3\/issue\/(\d+)\/transitions$/.exec(path);
    if (transMatch) {
      const issue = issues.get(transMatch[1]);
      if (!issue || !rule.browse || rule.hiddenIssues.has(transMatch[1])) return json(404, {});
      if (method === "GET") {
        return json(200, {
          transitions: [
            { id: "21", name: "Held", to: { id: "10002", name: "Held" } },
            { id: "31", name: "Done", to: { id: "10001", name: "Done" } },
          ],
        });
      }
      if (method === "POST") {
        const transitionId = (body?.transition as { id: string }).id;
        if (transitionId === "31" && gateInstalled) {
          // Run real release validator!
          return json(204, undefined);
        }
        issue.fields.status = { name: "Done" };
        return json(204, undefined);
      }
    }

    console.error("UNHANDLED JIRA:", method, path);
    return json(404, { errorMessages: [`Unhandled ${method} ${path}`] });
  };

  const userTransport = makeTransport(false);
  const appJira = new Jira(makeTransport(true));
  const userJira = new Jira(userTransport);
  return {
    appJira,
    userJira,
    makeUserTransport: () => userTransport,
    issues,
    writes,
    principals,
    groups,
    failedGroupReads,
    get groupReads() {
      return groupReads;
    },
    setActor(actor: string) {
      currentActor = actor;
    },
    setGateInstalled(installed: boolean) {
      gateInstalled = installed;
    },
    setFailNextLink(fail: boolean) {
      failNextLink = fail;
    },
  };
}

async function setupMassV3World() {
  const sql = new MemorySql();
  const db = new Database(sql);
  const world = createJiraWorld();
  const service = new LabService(db, world.appJira, SAMPLES["mass-v3"]);
  const containment = new ContainmentService(db, world.appJira, service);
  const selfTest = new SetupSelfTest(db, world.appJira, async () => ({ ok: true, message: "OK", installed: true, transitionCount: 1 }));
  const appContext = () => ({ installation: { contexts: [{ cloudId: SITE }] } }) as never;
  const validateRelease = createReleaseValidator({
    appContext,
    jira: world.appJira,
    containment,
  });

  const admin = createAdminResolver({
    db,
    jira: world.userJira,
    user: world.userJira,
    service,
    appContext,
    recordsMode: "forge-storage",
    selectable: ["mass-v3", "mass-v2"],
    prepareStorage: async () => { await db.ensureSchema("cases"); },
    preflightWorkflow: async () => ({ compatible: true, message: "Workflow is ready." }),
    installGate: async () => {
      world.setGateInstalled(true);
      return { message: "Installed" };
    },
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
    legacyLotCustomer: (site, issueId, authorize, resolution) =>
      service.legacyLotCustomer(site, issueId, authorize, resolution),
  });

  const lab = createLabResolver({
    db,
    readDb: db.readOnly(),
    readService: new LabService(db.readOnly(), world.userJira, SAMPLES["mass-v3"]),
    user: world.userJira,
    service,
    appContext,
    containment,
    caseHandlers: createCaseHandlers({
      readDb: db.readOnly(),
      db,
      user: world.userJira,
      reviewJira: world.userJira,
      labPath: (key) => `/jira/software/projects/${encodeURIComponent(key)}/apps/app-id/env-id`,
      appContext,
    }),
    previewAmendment: createAmendmentPreview({
      readDb: db.readOnly(),
      readService: new LabService(db.readOnly(), world.userJira, SAMPLES["mass-v3"]),
      user: world.userJira,
      appContext,
    }),
  });

  const agentJira = new Jira(readOnlyJira(world.makeUserTransport()));
  const actions = createAgentActions({
    db: db.readOnly(),
    user: agentJira,
    service: new LabService(db.readOnly(), agentJira, SAMPLES["mass-v3"]),
    now: () => new Date().toISOString(),
  });
  const agentHandlers = {
    run_lookback: createAgentHandler("run_lookback", actions, appContext),
    list_suspect_results: createAgentHandler("list_suspect_results", actions, appContext),
    explain_verdict: createAgentHandler("explain_verdict", actions, appContext),
    check_fit_for_use: createAgentHandler("check_fit_for_use", actions, appContext),
  };

  const invokeAdmin = (name: string, payload: unknown = {}, actor = "account-admin", site = SITE) => {
    world.setActor(actor);
    return admin({
      call: { functionKey: name, payload },
      context: { cloudId: site, accountId: actor },
    });
  };
  const invokeLab = (
    name: string,
    payload: unknown = {},
    actor = "account-member",
    extension: Record<string, unknown> = { project: { id: PROJECT_ID } },
    site = SITE,
  ) => {
    world.setActor(actor);
    return lab(
      {
        call: { functionKey: name, payload },
        context: { cloudId: site, accountId: actor, extension },
      },
      { principal: actor ? { accountId: actor } : undefined },
    );
  };

  // Seed mass-v3 as admin (cold SQL schema preparation is bounded per call)
  for (let i = 0; i < 5; i++) {
    const prep = (await invokeAdmin("prepareStorage")) as { ok: boolean };
    if (prep.ok) break;
  }
  const saved = (await invokeAdmin("saveSettings", {
    settingsVersion: null,
    projectId: PROJECT_ID,
    issueTypeId: ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  })) as { ok: boolean; error?: string };
  assert.equal(saved.ok, true, saved.error);
  let created = (await invokeAdmin("createSample", { sample: "mass-v3", projectId: PROJECT_ID })) as {
    ok: boolean;
    error?: string;
    value?: { done?: boolean; operation?: string };
  };
  assert.equal(created.ok, true, created.error);
  while (created.value && !created.value.done && created.value.operation) {
    created = (await invokeAdmin("createSample", { operation: created.value.operation })) as typeof created;
    assert.equal(created.ok, true, created.error);
  }

  // Add an asset-tag event ticket linked to REF-100G so onsetCandidates/proposeOnset/approveOnset have a real linked Jira issue
  const records = await db.listRecords(SITE);
  const failure = records.find((r) => r.record.kind === "calibration" && r.record.data.id === SAMPLES["mass-v3"].failureId)!;
  const lotQ2 = records.find((r) => r.record.kind === "lot" && r.record.data.id === "GP-26Q2")!;
  const lotQ4 = records.find((r) => r.record.kind === "lot" && r.record.data.id === "GP-26Q4")!;
  const stdCal = records.find((r) => r.record.kind === "calibration" && r.record.data.instrumentId === "REF-100G" && r.record.data.result === "pass")!;

  // Create an ordinary Jira issue linked to the failed calibration so onsetCandidates sees it
  const onsetTicketRes = await world.makeUserTransport()("/rest/api/3/issue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: {
        project: { id: PROJECT_ID },
        issuetype: { id: ISSUE_TYPE_ID },
        summary: "Asset-tag audit EV-0714-TAG",
        duedate: "2026-07-14",
      },
    }),
  }).then(async (r) => JSON.parse(await r.text()) as { id: string; key: string });
  await world.makeUserTransport()("/rest/api/3/issueLink", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: { id: LINK_TYPE_ID },
      inwardIssue: { id: failure.issueId! },
      outwardIssue: { id: onsetTicketRes.id },
    }),
  });

  const bal01 = records.find((r) => r.record.kind === "instrument" && r.record.data.id === "BAL-01")!;

  return {
    sql,
    db,
    world,
    service,
    containment,
    admin,
    lab,
    agentHandlers,
    actions,
    invokeAdmin,
    invokeLab,
    failure,
    lotQ2,
    lotQ4,
    stdCal,
    bal01,
    onsetTicket: onsetTicketRes,
  };
}

describe("full permission matrix through real resolvers", () => {
  test("all 12 admin endpoints enforce ADMINISTER, BROWSE_PROJECTS, visible mappings, and trusted site as applicable", async () => {
    const f = await setupMassV3World();
    const boot = (await f.invokeAdmin("bootstrap")) as { ok: boolean; value: { sample: { generation?: string } } };
    assert.equal(boot.ok, true);
    const generation = boot.value.sample.generation!;

    const adminCalls: Array<[string, unknown]> = [
      ["bootstrap", {}],
      ["prepareStorage", {}],
      ["projectDetails", { projectId: PROJECT_ID }],
      ["saveSettings", { projectId: PROJECT_ID, issueTypeId: ISSUE_TYPE_ID, linkTypeId: LINK_TYPE_ID, policy: "step", writeBack: "system", releaseStatus: "Done" }],
      ["preflightWorkflow", { projectId: PROJECT_ID, issueTypeId: ISSUE_TYPE_ID, linkTypeId: LINK_TYPE_ID, policy: "step", writeBack: "system", releaseStatus: "Done" }],
      ["createSample", { sample: "mass-v3", projectId: PROJECT_ID }],
      ["installReleaseGate", {}],
      ["verifyReleaseGate", { generation, projectId: PROJECT_ID, issueTypeId: ISSUE_TYPE_ID, releaseStatus: "Done" }],
      ["selfTest", {}],
      ["runLookBack", {}],
      ["legacyLotCustomer", { issueId: f.lotQ4.issueId! }],
      ["resetSample", { confirmation: "RESET", generation }],
    ];

    for (const [name, payload] of adminCalls) {
      const writesBefore = f.world.writes.length;
      const memberRes = (await f.invokeAdmin(name, payload, "account-member")) as { ok: boolean };
      assert.equal(memberRes.ok, false, `admin endpoint ${name} must refuse non-admin`);
      assert.equal(f.world.writes.length, writesBefore, `admin endpoint ${name} must not write for non-admin`);

      const wrongSite = (await f.invokeAdmin(name, payload, "account-admin", "wrong-site")) as { ok: boolean };
      assert.equal(wrongSite.ok, false, `admin endpoint ${name} must refuse wrong site`);
    }

    // Authorized admin passes input and permission checks on legacyLotCustomer
    const legacyOk = (await f.invokeAdmin("legacyLotCustomer", { issueId: f.lotQ4.issueId! }, "account-admin")) as { ok: boolean; error?: string };
    assert.equal(legacyOk.ok, true, legacyOk.error);

    // Every Browse-guarded admin endpoint refuses admin without BROWSE_PROJECTS; prepareStorage is DDL only.
    f.world.principals.get("account-admin")!.browse = false;
    for (const [name, payload] of adminCalls.filter(([n]) => n !== "prepareStorage")) {
      const res = (await f.invokeAdmin(name, payload, "account-admin")) as { ok: boolean; error?: string };
      assert.deepEqual(res, { ok: false, error: DENIED_MESSAGE }, `${name} must refuse admin without Browse`);
    }
    f.world.principals.get("account-admin")!.browse = true;

    // Issue-level visibility and EDIT_ISSUES checks on legacyLotCustomer
    f.world.principals.get("account-admin")!.hiddenIssues.add(f.lotQ4.issueId!);
    const legacyHidden = (await f.invokeAdmin("legacyLotCustomer", { issueId: f.lotQ4.issueId! }, "account-admin")) as { ok: boolean; error?: string };
    assert.deepEqual(legacyHidden, { ok: false, error: DENIED_MESSAGE }, "legacyLotCustomer must refuse hidden lot issue");
    f.world.principals.get("account-admin")!.hiddenIssues.delete(f.lotQ4.issueId!);

    f.world.principals.get("account-admin")!.permissions.delete("EDIT_ISSUES");
    const legacyNoEdit = (await f.invokeAdmin("legacyLotCustomer", { issueId: f.lotQ4.issueId! }, "account-admin")) as { ok: boolean; error?: string };
    assert.equal(legacyNoEdit.ok, false, "legacyLotCustomer must refuse admin without EDIT_ISSUES");
    assert.match(legacyNoEdit.error ?? "", /Edit work items permission/i);
    f.world.principals.get("account-admin")!.permissions.add("EDIT_ISSUES");
  });

  test("all mounted lab endpoints (15 core, lot-context panelSnapshot, previewAmendment, 10 caseHandlers) enforce access and mutation permissions", async () => {
    const f = await setupMassV3World();
    const snapRes = (await f.invokeLab("labSnapshot", {}, "account-member")) as {
      ok: boolean;
      error?: string;
      value: { revision: string; records: unknown[]; lab: { measurements: Array<Record<string, unknown> & { id: string; value: number }> } };
    };
    assert.equal(snapRes.ok, true, snapRes.error);
    const rev = snapRes.value.revision;
    const row03 = snapRes.value.lab.measurements.find((m) => m.id === "GP-BAL01-03")!;
    const row20 = snapRes.value.lab.measurements.find((m) => m.id === "GP-BAL01-20")!;

    const panelRes = (await f.invokeLab(
      "panelSnapshot",
      {},
      "account-member",
      { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } },
    )) as { ok: boolean; value: { report: { hash: string }; revision: string } };
    assert.equal(panelRes.ok, true);
    const hash = panelRes.value.report.hash;

    const failureExt = { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } };
    const lotExt = { project: { id: PROJECT_ID }, issue: { id: f.lotQ4.issueId! } };
    const candidatesRes = (await f.invokeLab("onsetCandidates", {}, "account-member", failureExt)) as {
      ok: boolean;
      error?: string;
      value: { onsetCandidates: Array<{ issueKey: string; dateSource: string; source: string; fingerprint?: string }> };
    };
    assert.equal(candidatesRes.ok, true, candidatesRes.error);
    const onsetCandidate = candidatesRes.value.onsetCandidates.find(
      (c) => c.source === "jira-link" && c.dateSource === "asfound-event" && typeof c.fingerprint === "string",
    )!;
    assert.ok(onsetCandidate, "mass-v3 world must provide a linked asfound-event onset candidate");

    const assertStandardRefusals = async (
      name: string,
      payload: unknown,
      ext: Record<string, unknown>,
      hiddenIssueId: string,
      missingPerms: Array<{ actor: string; errorPattern: RegExp }> = [],
    ) => {
      const writesBefore = f.world.writes.length;

      // 1. Outsider (no BROWSE_PROJECTS)
      const outsider = (await f.invokeLab(name, payload, "account-outsider", ext)) as { ok: boolean; error?: string };
      assert.deepEqual(outsider, { ok: false, error: DENIED_MESSAGE }, `${name} outsider`);

      // 2. Hidden mapped item
      f.world.principals.get("account-limited")!.hiddenIssues.add(hiddenIssueId);
      const limited = (await f.invokeLab(name, payload, "account-limited", ext)) as { ok: boolean; error?: string };
      assert.deepEqual(limited, { ok: false, error: DENIED_MESSAGE }, `${name} limited`);
      f.world.principals.get("account-limited")!.hiddenIssues.delete(hiddenIssueId);

      // 3. Reserved / malformed actor
      for (const badActor of ["unknown", FIXTURE_HOLDER, "asfound-erased-holder", "bad actor!"]) {
        const bad = (await f.invokeLab(name, payload, badActor, ext)) as { ok: boolean; error?: string };
        assert.deepEqual(bad, { ok: false, error: DENIED_MESSAGE }, `${name} badActor=${badActor}`);
      }

      // 4. Wrong project context
      const wrongProj = (await f.invokeLab(name, payload, "account-member", { ...ext, project: { id: OTHER_PROJECT_ID } })) as { ok: boolean; error?: string };
      assert.deepEqual(wrongProj, { ok: false, error: DENIED_MESSAGE }, `${name} wrong project`);

      // 5. Missing mutation permissions (verified by error message so validation never masks permission)
      for (const { actor, errorPattern } of missingPerms) {
        const noPerm = (await f.invokeLab(name, payload, actor, ext)) as { ok: boolean; error?: string };
        assert.equal(noPerm.ok, false, `${name} missing perm ${actor}`);
        assert.match(noPerm.error ?? "", errorPattern, `${name} missing perm ${actor} must fail on permission`);
      }

      assert.equal(f.world.writes.length, writesBefore, `${name} unauthorized matrix must perform zero Jira writes`);
    };

    const runLookBackOk = (await f.invokeAdmin("runLookBack", {}, "account-admin")) as { ok: boolean; error?: string };
    assert.equal(runLookBackOk.ok, true, runLookBackOk.error);

    // Read-only core endpoints + lot-context panelSnapshot
    const readCalls: Array<{ name: string; payload: unknown; ext: Record<string, unknown>; hiddenId?: string }> = [
      { name: "labSnapshot", payload: {}, ext: { project: { id: PROJECT_ID } } },
      { name: "panelSnapshot", payload: {}, ext: failureExt },
      { name: "panelSnapshot", payload: {}, ext: lotExt, hiddenId: f.lotQ4.issueId! },
      { name: "storedEvidence", payload: { hash }, ext: failureExt },
      { name: "whatIf", payload: { revision: rev, pinnedOnset: "2026-07-14T09:00:00.000Z" }, ext: failureExt },
      { name: "onsetCandidates", payload: {}, ext: failureExt },
    ];
    for (const call of readCalls) {
      const okRes = (await f.invokeLab(call.name, call.payload, "account-reader", call.ext)) as { ok: boolean; error?: string };
      assert.equal(okRes.ok, true, `${call.name} authorized reader: ${okRes.error}`);
      await assertStandardRefusals(call.name, call.payload, call.ext, call.hiddenId ?? f.failure.issueId!);
    }

    // previewAmendment (mounted directly on createLabResolver)
    const previewPayload = { revision: rev, exchange: ["GP-BAL01-03", "GP-BAL01-20"] };
    const previewOk = (await f.invokeLab("previewAmendment", previewPayload, "account-reader", { project: { id: PROJECT_ID } })) as { ok: boolean; error?: string };
    assert.equal(previewOk.ok, true, previewOk.error);
    {
      const writesBefore = f.world.writes.length;
      assert.deepEqual(await f.invokeLab("previewAmendment", previewPayload, "account-outsider", { project: { id: PROJECT_ID } }), { ok: false, error: DENIED_MESSAGE });
      f.world.principals.get("account-limited")!.hiddenIssues.add(f.failure.issueId!);
      assert.deepEqual(await f.invokeLab("previewAmendment", previewPayload, "account-limited", { project: { id: PROJECT_ID } }), { ok: false, error: DENIED_MESSAGE });
      f.world.principals.get("account-limited")!.hiddenIssues.delete(f.failure.issueId!);
      assert.deepEqual(await f.invokeLab("previewAmendment", previewPayload, "", { project: { id: PROJECT_ID } }), { ok: false, error: DENIED_MESSAGE });
      assert.deepEqual(await f.invokeLab("previewAmendment", previewPayload, "account-member", { project: { id: OTHER_PROJECT_ID } }), { ok: false, error: DENIED_MESSAGE });
      const previewWrongSite = (await f.invokeLab("previewAmendment", previewPayload, "account-member", { project: { id: PROJECT_ID } }, "wrong-site")) as { ok: boolean; error?: string };
      assert.equal(previewWrongSite.ok, false);
      assert.equal(f.world.writes.length, writesBefore);
    }

    // Mutating endpoints with valid payloads: refusal checks first, then authorized success
    const editPerm = { actor: "account-no-edit", errorPattern: /Edit work items permission/i };
    const commentPerm = { actor: "account-no-comment", errorPattern: /Add comments permission/i };
    const transitionPerm = { actor: "account-no-transition", errorPattern: /Transition work items permission/i };
    const createPerm = { actor: "account-no-create", errorPattern: /Create work items permission/i };

    await assertStandardRefusals("saveRecord", { revision: rev, record: f.bal01.record }, { project: { id: PROJECT_ID } }, f.failure.issueId!, [editPerm]);
    assert.equal(((await f.invokeLab("saveRecord", { revision: rev, record: f.bal01.record }, "account-member", { project: { id: PROJECT_ID } })) as { ok: boolean }).ok, true);

    await assertStandardRefusals("acceptCheckProposal", { revision: rev, instrumentIssueId: f.bal01.issueId!, proposalHash: "a".repeat(64) }, failureExt, f.bal01.issueId!, [editPerm]);

    await assertStandardRefusals("holdLot", { lotId: "GP-26Q3", hash, revision: rev }, failureExt, f.failure.issueId!, [transitionPerm, editPerm, commentPerm]);
    const heldQ3 = (await f.invokeLab("holdLot", { lotId: "GP-26Q3", hash, revision: rev }, "account-member", failureExt)) as { ok: boolean; error?: string };
    assert.equal(heldQ3.ok, true, heldQ3.error);

    await assertStandardRefusals("signRelease", { lotId: "GP-26Q3", hash, revision: rev }, failureExt, f.failure.issueId!, [editPerm, commentPerm]);
    const signedQ3 = (await f.invokeLab("signRelease", { lotId: "GP-26Q3", hash, revision: rev }, "account-signer", failureExt)) as { ok: boolean; error?: string };
    assert.equal(signedQ3.ok, true, signedQ3.error);

    await assertStandardRefusals("draftNotice", { lotId: "GP-26Q2", hash, revision: rev }, failureExt, f.failure.issueId!, [createPerm, editPerm, commentPerm]);
    const draftedQ2 = (await f.invokeLab("draftNotice", { lotId: "GP-26Q2", hash, revision: rev }, "account-member", failureExt)) as {
      ok: boolean;
      error?: string;
      value: { noticeIssueId?: string };
    };
    assert.equal(draftedQ2.ok, true, draftedQ2.error);
    const noticeIssueId = draftedQ2.value.noticeIssueId!;
    assert.ok(noticeIssueId);

    // Exchange GP-BAL01-03 and GP-BAL01-20 so GP-26Q2 is cleared and its drafted notice becomes withdrawable
    const exchangeRows = [
      { ...row03, value: row20.value },
      { ...row20, value: row03.value },
    ];
    await assertStandardRefusals("saveMeasurements", { revision: rev, rows: exchangeRows }, { project: { id: PROJECT_ID } }, f.failure.issueId!, [editPerm]);
    const savedMeas = (await f.invokeLab("saveMeasurements", { revision: rev, rows: exchangeRows }, "account-member", { project: { id: PROJECT_ID } })) as { ok: boolean; error?: string };
    assert.equal(savedMeas.ok, true, savedMeas.error);

    const panel2 = (await f.invokeLab("panelSnapshot", {}, "account-member", failureExt)) as {
      ok: boolean;
      value: { revision: string; report: { hash: string } };
    };
    assert.equal(panel2.ok, true);
    const rev2 = panel2.value.revision;
    const hash2 = panel2.value.report.hash;

    // withdrawNotice: valid obsolete drafted notice; checks EDIT_ISSUES (not ADD_COMMENTS)
    const withdrawPayload = { lotId: "GP-26Q2", noticeIssueId, hash: hash2, revision: rev2 };
    await assertStandardRefusals("withdrawNotice", withdrawPayload, failureExt, noticeIssueId, [editPerm]);
    const withdrawnOk = (await f.invokeLab("withdrawNotice", withdrawPayload, "account-no-comment", failureExt)) as { ok: boolean; error?: string };
    assert.equal(withdrawnOk.ok, true, `withdrawNotice must succeed without ADD_COMMENTS: ${withdrawnOk.error}`);

    // proposeOnset & approveOnset: valid linked onset candidate and pending generation
    const proposePayload = {
      revision: rev2,
      issueKey: onsetCandidate.issueKey,
      rationale: "Asset-tag audit",
      fingerprint: onsetCandidate.fingerprint!,
    };
    await assertStandardRefusals("proposeOnset", proposePayload, failureExt, f.failure.issueId!, [editPerm, commentPerm]);
    const proposed = (await f.invokeLab("proposeOnset", proposePayload, "account-member", failureExt)) as {
      ok: boolean;
      error?: string;
      value: { proposal?: { generation: string } };
    };
    assert.equal(proposed.ok, true, proposed.error);
    const onsetGen = proposed.value.proposal!.generation;
    assert.ok(onsetGen);

    const approvePayload = { revision: rev2, generation: onsetGen };
    await assertStandardRefusals("approveOnset", approvePayload, failureExt, f.failure.issueId!, [editPerm, commentPerm]);
    const approved = (await f.invokeLab("approveOnset", approvePayload, "account-signer", failureExt)) as { ok: boolean; error?: string };
    assert.equal(approved.ok, true, approved.error);

    // recoverNotice: real interrupted historical notice in a fresh world; enforces EDIT_ISSUES, ADD_COMMENTS, and LINK_ISSUES
    const fRec = await setupMassV3World();
    const recFailureExt = { project: { id: PROJECT_ID }, issue: { id: fRec.failure.issueId! } };
    const recStart = (await fRec.invokeLab("panelSnapshot", {}, "account-member", recFailureExt)) as {
      ok: boolean;
      value: { revision: string; report: { hash: string } };
    };
    assert.equal(recStart.ok, true);
    fRec.world.setFailNextLink(true);
    const interruptedDraft = (await fRec.invokeLab(
      "draftNotice",
      { lotId: "GP-26Q2", hash: recStart.value.report.hash, revision: recStart.value.revision },
      "account-member",
      recFailureExt,
    )) as { ok: boolean };
    assert.equal(interruptedDraft.ok, false, "simulated link failure leaves notice unready");

    const repaired = (await fRec.invokeLab(
      "saveRecord",
      {
        revision: recStart.value.revision,
        record: { ...fRec.failure.record, data: { ...fRec.failure.record.data, result: "pass", asFound: 0 } },
      },
      "account-member",
      { project: { id: PROJECT_ID } },
    )) as { ok: boolean; error?: string };
    assert.equal(repaired.ok, true, repaired.error);

    const recPending = (await fRec.invokeLab("panelSnapshot", {}, "account-member", recFailureExt)) as {
      ok: boolean;
      value: { revision: string; containment: { historicalNoticeLots?: string[] } };
    };
    assert.equal(recPending.ok, true);
    assert.deepEqual(recPending.value.containment.historicalNoticeLots, ["GP-26Q2"]);
    const recPayload = { lotId: "GP-26Q2", revision: recPending.value.revision };

    for (const [label, actor, expectedError] of [
      ["outsider", "account-outsider", new RegExp(DENIED_MESSAGE.replace(".", "\\."))],
      ["badActor", "unknown", new RegExp(DENIED_MESSAGE.replace(".", "\\."))],
      ["no-edit", "account-no-edit", /Edit work items permission/i],
      ["no-comment", "account-no-comment", /Add comments permission/i],
      ["no-link", "account-no-link", /Link work items permission/i],
    ] as const) {
      const writesBefore = fRec.world.writes.length;
      const res = (await fRec.invokeLab("recoverNotice", recPayload, actor, recFailureExt)) as { ok: boolean; error?: string };
      assert.equal(res.ok, false, `recoverNotice ${label}`);
      assert.match(res.error ?? "", expectedError, `recoverNotice ${label}`);
      assert.equal(fRec.world.writes.length, writesBefore, `recoverNotice ${label} zero writes`);
    }
    fRec.world.principals.get("account-limited")!.hiddenIssues.add(fRec.lotQ2.issueId!);
    assert.deepEqual(
      await fRec.invokeLab("recoverNotice", recPayload, "account-limited", recFailureExt),
      { ok: false, error: DENIED_MESSAGE },
    );
    fRec.world.principals.get("account-limited")!.hiddenIssues.delete(fRec.lotQ2.issueId!);
    assert.deepEqual(
      await fRec.invokeLab("recoverNotice", recPayload, "account-member", { ...recFailureExt, project: { id: OTHER_PROJECT_ID } }),
      { ok: false, error: DENIED_MESSAGE },
    );
    const recoveredOk = (await fRec.invokeLab("recoverNotice", recPayload, "account-member", recFailureExt)) as { ok: boolean; error?: string };
    assert.equal(recoveredOk.ok, true, recoveredOk.error);

    // All 10 caseHandlers mounted on createLabResolver
    const caseJson = readFileSync(new URL("../../../test/fixtures/cases/pressure.json", import.meta.url), "utf8");
    const caseExt = { project: { id: PROJECT_ID } };
    const assertCaseRefusals = async (
      name: string,
      payload: unknown,
      extraChecks: Array<{ actor: string; errorPattern: RegExp }> = [],
    ) => {
      const writesBefore = f.world.writes.length;
      const outsider = (await f.invokeLab(name, payload, "account-outsider", caseExt)) as { ok: boolean; error?: string };
      assert.equal(outsider.ok, false, `${name} outsider`);
      assert.match(outsider.error ?? "", /Browse space permission/i, `${name} outsider`);

      const wrongProj = (await f.invokeLab(name, payload, "account-member", { project: { id: OTHER_PROJECT_ID } })) as { ok: boolean; error?: string };
      assert.equal(wrongProj.ok, false, `${name} wrongProj`);

      const emptyActor = (await f.invokeLab(name, payload, "", caseExt)) as { ok: boolean; error?: string };
      assert.equal(emptyActor.ok, false, `${name} emptyActor`);

      const wrongSite = (await f.invokeLab(name, payload, "account-member", caseExt, "wrong-site")) as { ok: boolean; error?: string };
      assert.equal(wrongSite.ok, false, `${name} wrongSite`);

      for (const { actor, errorPattern } of extraChecks) {
        const res = (await f.invokeLab(name, payload, actor, caseExt)) as { ok: boolean; error?: string };
        assert.equal(res.ok, false, `${name} ${actor}`);
        assert.match(res.error ?? "", errorPattern, `${name} ${actor}`);
      }
      assert.equal(f.world.writes.length, writesBefore, `${name} unauthorized checks zero writes`);
    };

    const listOk = (await f.invokeLab("listCases", {}, "account-reader", caseExt)) as { ok: boolean; error?: string };
    assert.equal(listOk.ok, true, listOk.error);
    await assertCaseRefusals("listCases", {});

    const previewCaseRes = (await f.invokeLab("previewCase", { json: caseJson }, "account-reader", caseExt)) as {
      ok: boolean;
      error?: string;
      value: { digest: string };
    };
    assert.equal(previewCaseRes.ok, true, previewCaseRes.error);
    await assertCaseRefusals("previewCase", { json: caseJson });

    const importPayload = { json: caseJson, digest: previewCaseRes.value.digest };
    await assertCaseRefusals("importCase", importPayload, [editPerm]);
    const imported = (await f.invokeLab("importCase", importPayload, "account-member", caseExt)) as {
      ok: boolean;
      error?: string;
      value: { caseId: string; calibrationId: string; revision: string; report: { hash: string } };
    };
    assert.equal(imported.ok, true, imported.error);
    const { caseId, calibrationId, revision: caseRev, report: { hash: caseReportHash } } = imported.value;

    const openPayload = { caseId, calibrationId };
    const openOk = (await f.invokeLab("openCase", openPayload, "account-reader", caseExt)) as { ok: boolean; error?: string };
    assert.equal(openOk.ok, true, openOk.error);
    await assertCaseRefusals("openCase", openPayload);

    const caseAmendRows = [{
      id: "PRS-READ-001",
      instrumentId: "PRS-GAUGE-42",
      at: "2026-05-04T10:00:00.000Z",
      value: 99,
      lot: "SEAL-2605-A",
    }];
    const previewCaseAmendPayload = { caseId, calibrationId, revision: caseRev, rows: caseAmendRows };
    const previewCaseAmend = (await f.invokeLab("previewCaseAmendment", previewCaseAmendPayload, "account-reader", caseExt)) as {
      ok: boolean;
      error?: string;
      value: { digest: string };
    };
    assert.equal(previewCaseAmend.ok, true, previewCaseAmend.error);
    await assertCaseRefusals("previewCaseAmendment", previewCaseAmendPayload);

    const createReviewPayload = { caseId, calibrationId, revision: caseRev, reportHash: caseReportHash, acknowledged: true };
    await assertCaseRefusals("createCaseReview", createReviewPayload, [editPerm, createPerm]);
    const createdReview = (await f.invokeLab("createCaseReview", createReviewPayload, "account-member", caseExt)) as {
      ok: boolean;
      error?: string;
    };
    assert.equal(createdReview.ok, true, createdReview.error);
    const reviewIssue = [...f.world.issues.values()].find((issue) => issue.fields.labels.includes("asfound-case-review"))!;
    assert.ok(reviewIssue);

    const reviewRefPayload = { caseId, calibrationId, revision: caseRev, reportHash: caseReportHash };
    const openReviewOk = (await f.invokeLab("openCaseReview", reviewRefPayload, "account-reader", caseExt)) as { ok: boolean; error?: string };
    assert.equal(openReviewOk.ok, true, openReviewOk.error);
    await assertCaseRefusals("openCaseReview", reviewRefPayload);
    f.world.principals.get("account-limited")!.hiddenIssues.add(reviewIssue.id);
    assert.deepEqual(
      await f.invokeLab("openCaseReview", reviewRefPayload, "account-limited", caseExt),
      { ok: false, error: DENIED_MESSAGE },
    );
    f.world.principals.get("account-limited")!.hiddenIssues.delete(reviewIssue.id);

    await assertCaseRefusals("checkCaseReview", reviewRefPayload, [editPerm]);
    await assertCaseRefusals("resendCaseReview", reviewRefPayload, [editPerm, createPerm]);
    const checkReviewOk = (await f.invokeLab("checkCaseReview", reviewRefPayload, "account-member", caseExt)) as { ok: boolean; error?: string };
    assert.equal(checkReviewOk.ok, true, checkReviewOk.error);

    const amendCasePayload = { caseId, calibrationId, revision: caseRev, rows: caseAmendRows, digest: previewCaseAmend.value.digest };
    await assertCaseRefusals("amendCaseMeasurements", amendCasePayload, [editPerm]);
    // Hide the review issue during amendment so the review stays unsynced for syncStaleCaseReview permission tests
    f.world.principals.get("account-member")!.hiddenIssues.add(reviewIssue.id);
    const amendedCase = (await f.invokeLab("amendCaseMeasurements", amendCasePayload, "account-member", caseExt)) as {
      ok: boolean;
      error?: string;
      value: { revision: string };
    };
    f.world.principals.get("account-member")!.hiddenIssues.delete(reviewIssue.id);
    assert.equal(amendedCase.ok, true, amendedCase.error);

    const syncPayload = {
      caseId,
      calibrationId,
      revision: amendedCase.value.revision,
      reviewRevision: caseRev,
      reportHash: caseReportHash,
    };
    await assertCaseRefusals("syncStaleCaseReview", syncPayload, [editPerm]);
    f.world.principals.get("account-limited")!.hiddenIssues.add(reviewIssue.id);
    assert.deepEqual(
      await f.invokeLab("syncStaleCaseReview", syncPayload, "account-limited", caseExt),
      { ok: false, error: DENIED_MESSAGE },
    );
    f.world.principals.get("account-limited")!.hiddenIssues.delete(reviewIssue.id);
    const syncedOk = (await f.invokeLab("syncStaleCaseReview", syncPayload, "account-member", caseExt)) as { ok: boolean; error?: string };
    assert.equal(syncedOk.ok, true, syncedOk.error);
  });

  test("all 4 Rovo actions and 4 MCP tools enforce caller access and deny hidden/outsider/cross-site", async () => {
    const f = await setupMassV3World();
    const issueKey = f.failure.issueKey!;
    f.world.setActor("account-reader");
    const runRes = await f.agentHandlers.run_lookback(
      { issueId: issueKey },
      { principal: { accountId: "account-reader" }, installContext: `ari:cloud:jira::site/${SITE}` },
    ) as { ok: boolean; value: { continuationHash: string } };
    assert.equal(runRes.ok, true);
    const reportHash = runRes.value.continuationHash;

    const toolInputs: Array<[string, Record<string, unknown>]> = [
      ["run_lookback", { issueId: issueKey }],
      ["list_suspect_results", { issueId: issueKey }],
      ["explain_verdict", { issueId: issueKey, hash: reportHash, measurementId: "GP-BAL01-03" }],
      ["check_fit_for_use", { instrumentId: "BAL-01", at: "2026-11-18T10:00:00.000Z" }],
    ];

    for (const [toolName, args] of toolInputs) {
      const handler = f.agentHandlers[toolName as keyof typeof f.agentHandlers];
      const mcpCtx = (accountId: string, installContext = `ari:cloud:jira::site/${SITE}`) => ({
        principal: { accountId },
        installContext,
      });
      // Authorized reader succeeds
      f.world.setActor("account-reader");
      const mcpOk = await handler(args, mcpCtx("account-reader"));
      assert.equal(mcpOk.ok !== false, true, `MCP ${toolName} authorized: ${JSON.stringify(mcpOk)}`);

      const actionOk = await f.actions(toolName as never, args, SITE);
      assert.ok(actionOk, `Action ${toolName} authorized`);

      // Outsider (no Browse) denied
      f.world.setActor("account-outsider");
      const mcpDenied = await handler(args, mcpCtx("account-outsider"));
      assert.match(JSON.stringify(mcpDenied), /unavailable/i, `MCP ${toolName} outsider`);

      await assert.rejects(
        f.actions(toolName as never, args, SITE),
        /unavailable/i,
        `Action ${toolName} outsider`,
      );

      // Hidden item denied
      f.world.principals.get("account-limited")!.hiddenIssues.add(f.failure.issueId!);
      f.world.setActor("account-limited");
      const mcpHidden = await handler(args, mcpCtx("account-limited"));
      assert.match(JSON.stringify(mcpHidden), /unavailable/i, `MCP ${toolName} hidden`);
      await assert.rejects(
        f.actions(toolName as never, args, SITE),
        /unavailable/i,
        `Action ${toolName} hidden`,
      );
      f.world.principals.get("account-limited")!.hiddenIssues.delete(f.failure.issueId!);

      // Cross-site installContext / wrong-site action denied
      f.world.setActor("account-reader");
      const mcpCrossSite = await handler(args, mcpCtx("account-reader", "ari:cloud:jira::site/other-site")) as { ok: boolean; error?: string };
      assert.equal(mcpCrossSite.ok, false, `MCP ${toolName} cross-site`);
      assert.match(mcpCrossSite.error ?? "", /installation context/i, `MCP ${toolName} cross-site`);

      const mcpBadContext = await handler(args, mcpCtx("account-reader", "invalid-context")) as { ok: boolean; error?: string };
      assert.equal(mcpBadContext.ok, false, `MCP ${toolName} invalid installContext`);
      assert.match(mcpBadContext.error ?? "", /verified Jira installation/i, `MCP ${toolName} invalid installContext`);

      await assert.rejects(
        f.actions(toolName as never, args, "other-site"),
        /unavailable/i,
        `Action ${toolName} wrong site`,
      );
    }
  });

  test("EJ real-permission sequence through real createLabResolver and authorizeLabRead", async () => {
    const f = await setupMassV3World();
    const ext = { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } };
    const panelNow = async (actor = "account-member") => {
      const res = (await f.invokeLab("panelSnapshot", {}, actor, ext)) as {
        ok: boolean;
        error?: string;
        value: { revision: string; report: { hash: string } };
      };
      assert.equal(res.ok, true, res.error);
      return res.value;
    };

    const start = await panelNow();
    const oldHash = start.report.hash;
    const startRev = start.revision;

    const assertOutsiderRefusedAtEveryStep = async (current: { revision: string; report: { hash: string } }, label: string) => {
      const writesBefore = f.world.writes.length;
      const containmentBefore = await f.db.getContainment(SITE, f.lotQ4.issueId!);
      const hashPairs: Array<[string, string]> = [
        [current.report.hash, current.revision],
        [oldHash, startRev],
        ["f".repeat(64), "e".repeat(64)],
      ];
      const attempts: Array<() => Promise<unknown>> = [
        () => f.invokeLab("panelSnapshot", {}, "account-outsider", ext),
        ...hashPairs.flatMap(([h, r]) => [
          () => f.invokeLab("holdLot", { lotId: "GP-26Q4", hash: h, revision: r }, "account-outsider", ext),
          () => f.invokeLab("signRelease", { lotId: "GP-26Q4", hash: h, revision: r }, "account-outsider", ext),
          () => f.invokeLab("draftNotice", { lotId: "GP-26Q2", hash: h, revision: r }, "account-outsider", ext),
        ]),
        () => f.invokeLab("recoverNotice", { lotId: "GP-26Q2", revision: current.revision }, "account-outsider", ext),
        () => f.invokeLab("withdrawNotice", { lotId: "GP-26Q2", revision: current.revision }, "account-outsider", ext),
      ];
      for (const attempt of attempts) {
        const res = (await attempt()) as { ok: boolean; error?: string };
        assert.deepEqual(res, { ok: false, error: DENIED_MESSAGE }, `${label}: outsider refused identically`);
        for (const id of [oldHash, current.report.hash, startRev, current.revision]) {
          assert.equal(res.error?.includes(id), false, `${label}: no identity leaked`);
        }
      }
      assert.equal(f.world.writes.length, writesBefore, `${label}: zero Jira writes`);
      assert.deepEqual(await f.db.getContainment(SITE, f.lotQ4.issueId!), containmentBefore, `${label}: zero containment state change`);
    };

    await assertOutsiderRefusedAtEveryStep(start, "before hold");

    const held = (await f.invokeLab("holdLot", { lotId: "GP-26Q4", hash: oldHash, revision: startRev }, "account-member", ext)) as { ok: boolean };
    assert.equal(held.ok, true);
    await assertOutsiderRefusedAtEveryStep(await panelNow(), "after hold");

    const signed = (await f.invokeLab("signRelease", { lotId: "GP-26Q4", hash: oldHash, revision: startRev }, "account-signer", ext)) as { ok: boolean; error?: string };
    assert.equal(signed.ok, true, signed.error);
    await assertOutsiderRefusedAtEveryStep(await panelNow(), "after approval");

    // Save corrected export (GP-BAL01-03 <-> GP-BAL01-20)
    const snap = (await f.invokeLab("labSnapshot", {}, "account-member")) as {
      ok: boolean;
      value: { lab: { measurements: Array<Record<string, unknown> & { id: string; value: number }> } };
    };
    const row03 = snap.value.lab.measurements.find((m) => m.id === "GP-BAL01-03")!;
    const row20 = snap.value.lab.measurements.find((m) => m.id === "GP-BAL01-20")!;
    const amendedSave = (await f.invokeLab(
      "saveMeasurements",
      {
        revision: startRev,
        rows: [
          { ...row03, value: row20.value },
          { ...row20, value: row03.value },
        ],
      },
      "account-member",
      { project: { id: PROJECT_ID } },
    )) as { ok: boolean; error?: string };
    assert.equal(amendedSave.ok, true, amendedSave.error);
    const afterAmend = await panelNow();
    assert.notEqual(afterAmend.report.hash, oldHash);

    // Stale approval is refused with both evidence identities for authorized member, but outsider still gets DENIED_MESSAGE
    const staleSign = (await f.invokeLab(
      "signRelease",
      { lotId: "GP-26Q4", hash: afterAmend.report.hash, revision: afterAmend.revision },
      "account-signer",
      ext,
    )) as { ok: boolean; error?: string };
    assert.equal(staleSign.ok, false);
    assert.match(staleSign.error ?? "", new RegExp(oldHash));
    assert.match(staleSign.error ?? "", new RegExp(afterAmend.report.hash));

    await assertOutsiderRefusedAtEveryStep(afterAmend, "after amendment");
  });
});

describe("lot panel actions through real resolvers", () => {
  test("Hold, Approve and Clear stale hold from the lot panel bind to the displayed evidence and refuse every unauthorized or stale request", async () => {
    const f = await setupMassV3World();
    const records = await f.db.listRecords(SITE);
    const lotQ3 = records.find((r) => r.record.kind === "lot" && r.record.data.id === "GP-26Q3")!;
    const lotExt = { project: { id: PROJECT_ID }, issue: { id: lotQ3.issueId! } };
    const failureExt = { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } };
    type Reply = { ok: boolean; error?: string; value?: unknown };
    const call = (name: string, payload: unknown, actor = "account-member", ext: Record<string, unknown> = lotExt) =>
      f.invokeLab(name, payload, actor, ext) as Promise<Reply>;
    const lotPanel = async (actor = "account-member") => {
      const reply = (await call("panelSnapshot", {}, actor)) as Reply & { value: { lotContext?: LotContext } };
      assert.equal(reply.ok, true, reply.error);
      return reply.value.lotContext!;
    };
    const sourceOf = (lot: LotContext) => lot.sources.find(({ issueId }) => issueId === f.failure.issueId);
    const refused = async (name: string, payload: unknown, expected: RegExp | string, actor = "account-member", ext: Record<string, unknown> = lotExt) => {
      const writes = f.world.writes.length;
      const reply = await call(name, payload, actor, ext);
      assert.equal(reply.ok, false, `${name} by ${actor} must be refused`);
      if (typeof expected === "string") assert.equal(reply.error, expected, `${name} by ${actor}`);
      else assert.match(reply.error ?? "", expected, `${name} by ${actor}`);
      assert.equal(f.world.writes.length, writes, `${name} refusal must write nothing to Jira`);
    };
    const wrongSource = /^Choose a source calibration from the current lot panel\.$/;

    // The lot projection carries the calibration panel's own evidence binding.
    const calibration = (await call("panelSnapshot", {}, "account-member", failureExt)) as Reply & {
      value: { revision: string; report: { hash: string } };
    };
    assert.equal(calibration.ok, true, calibration.error);
    const before = await lotPanel();
    const unheld = sourceOf(before)!;
    assert.equal(before.revision, calibration.value.revision);
    assert.equal(unheld.hash, calibration.value.report.hash);
    assert.equal(unheld.heldSource, false);
    assert.equal(unheld.clearable, undefined);
    assert.equal(unheld.maySign, undefined);
    assert.deepEqual(
      unheld.instruments?.map(({ id }) => id).sort(),
      [...new Set(unheld.readings.map(({ instrumentId }) => instrumentId))].sort(),
    );
    // A viewer who cannot read every source gets no binding to act on.
    f.world.principals.get("account-limited")!.hiddenIssues.add(f.failure.issueId!);
    const restricted = await lotPanel("account-limited");
    assert.equal(restricted.revision, undefined);
    assert(restricted.sources.every(({ hash, clearable, maySign }) => !hash && !clearable && maySign === undefined));
    assert(!JSON.stringify(restricted).includes(calibration.value.revision), "restricted lot panel exposed the revision");
    f.world.principals.get("account-limited")!.hiddenIssues.delete(f.failure.issueId!);
    // The source stays visible, but another mapped item is hidden: still no binding.
    f.world.principals.get("account-limited")!.hiddenIssues.add(f.bal01.issueId!);
    const partial = await lotPanel("account-limited");
    const visibleSource = sourceOf(partial)!;
    assert.equal(visibleSource.readingsUnavailable, true);
    assert.equal(partial.revision, undefined);
    assert.deepEqual(
      [visibleSource.hash, visibleSource.clearable, visibleSource.maySign, visibleSource.instruments],
      [undefined, undefined, undefined, undefined],
    );
    await refused("holdLot", {
      lotId: "GP-26Q3", calibrationIssueId: f.failure.issueId!, hash: unheld.hash!, revision: before.revision!,
    }, DENIED_MESSAGE, "account-limited");
    f.world.principals.get("account-limited")!.hiddenIssues.delete(f.bal01.issueId!);
    f.world.principals.get("account-limited")!.hiddenIssues.add(f.failure.issueId!);

    const bound = {
      lotId: "GP-26Q3",
      calibrationIssueId: f.failure.issueId!,
      hash: unheld.hash!,
      revision: before.revision!,
    };
    await refused("holdLot", bound, DENIED_MESSAGE, "account-outsider");
    await refused("holdLot", bound, DENIED_MESSAGE, "account-limited");
    f.world.principals.get("account-limited")!.hiddenIssues.delete(f.failure.issueId!);
    await refused("holdLot", bound, /Edit work items permission/i, "account-no-edit");
    await refused("holdLot", bound, /Transition work items permission/i, "account-no-transition");
    await refused("holdLot", bound, wrongSource, "account-member", failureExt);
    await refused("holdLot", { ...bound, calibrationIssueId: lotQ3.issueId }, wrongSource);
    await refused("holdLot", { ...bound, calibrationIssueId: "99999999" }, wrongSource);
    await refused("holdLot", { ...bound, lotId: "GP-26Q2" }, wrongSource);
    await refused("holdLot", { ...bound, revision: undefined }, /revision is missing or invalid\. Refresh the lot panel/);
    await refused("holdLot", { ...bound, hash: undefined }, /evidence changed\. Refresh the lot panel/);
    await refused("holdLot", { ...bound, revision: "f".repeat(64) }, /^Refresh the Look-back panel\./);
    await refused("holdLot", { ...bound, hash: "f".repeat(64) }, /^Refresh the Look-back panel\./);
    // Drafts and notices stay on the calibration panel.
    await refused("draftNotice", bound, DENIED_MESSAGE);
    await refused("withdrawNotice", bound, DENIED_MESSAGE);

    const held = await call("holdLot", bound);
    assert.equal(held.ok, true, held.error);
    assert.deepEqual(held.value, { lotId: "GP-26Q3", held: true, approved: false }, "the lot route returns no notice identity");
    const holderView = sourceOf(await lotPanel())!;
    assert.equal(holderView.heldSource, true);
    assert.equal(holderView.approval, "awaiting");
    assert.equal(holderView.clearable, undefined, "a hold whose source still flags the lot is not clearable");
    assert.equal(holderView.maySign, false);
    assert.match(holderView.signReason ?? "", /You placed this hold, so a different person must approve it/);
    const signerView = sourceOf(await lotPanel("account-signer"))!;
    assert.equal(signerView.maySign, true);
    assert.equal(signerView.signReason, undefined);

    await refused("signRelease", bound, /A different person must give the second-person approval/);
    await refused("signRelease", bound, /Edit work items permission/i, "account-no-edit");
    await refused("signRelease", bound, wrongSource, "account-signer", failureExt);
    const staleApproval = /^Reload the source Look-back and confirm a current hold before second-person approval\. The gate binds approval to evidence identity and does not judge materiality\. The evidence changed\. /;
    await refused("signRelease", { ...bound, revision: "f".repeat(64) }, staleApproval, "account-signer");
    await refused("signRelease", { ...bound, hash: "f".repeat(64) }, staleApproval, "account-signer");
    await refused("signRelease", { ...bound, hash: undefined }, /evidence changed\. Refresh the lot panel/, "account-signer");
    assert.equal(sourceOf(await lotPanel())!.approvedSource, false, "a refused approval records nothing");
    const signed = await call("signRelease", bound, "account-signer");
    assert.equal(signed.ok, true, signed.error);
    assert.equal(f.world.groupReads, 0, "without a QA group no lot action reads group membership");
    assert.deepEqual(signed.value, { lotId: "GP-26Q3", held: true, approved: true });
    const approved = await lotPanel();
    assert.equal(sourceOf(approved)!.approvedSource, true);
    assert.equal(approved.releaseBlocked, false);

    // A hold whose source still flags the lot cannot be cleared.
    const clear = { calibrationIssueId: f.failure.issueId!, revision: approved.revision! };
    await refused("clearStaleHold", clear, /still flags this lot/);

    // The calibration stops failing: its hold can never verify again, so it can only be cleared.
    const failed = f.failure.record;
    assert.equal(failed.kind, "calibration");
    const passed = (await f.invokeLab(
      "saveRecord",
      { revision: approved.revision, record: { ...failed, data: { ...failed.data, result: "pass" } } },
      "account-member",
      { project: { id: PROJECT_ID } },
    )) as Reply;
    assert.equal(passed.ok, true, passed.error);
    const stale = await lotPanel();
    const staleSource = sourceOf(stale)!;
    assert.equal(staleSource.clearable, true);
    assert.equal(staleSource.hash, undefined);
    assert.equal(stale.releaseBlocked, true);
    const current = { calibrationIssueId: f.failure.issueId!, revision: stale.revision! };
    await refused("clearStaleHold", current, DENIED_MESSAGE, "account-outsider");
    await refused("clearStaleHold", current, /Edit work items permission/i, "account-no-edit");
    await refused("clearStaleHold", current, /Add comments permission/i, "account-no-comment");
    await refused("clearStaleHold", current, wrongSource, "account-member", failureExt);
    await refused("clearStaleHold", { ...current, calibrationIssueId: lotQ3.issueId }, wrongSource);
    await refused("clearStaleHold", { revision: stale.revision }, wrongSource);
    await refused("clearStaleHold", { ...current, revision: undefined }, /revision is missing or invalid/);
    await refused("clearStaleHold", { ...current, revision: approved.revision }, "The Lab revision changed. Refresh the lot panel.");
    await refused("holdLot", { ...bound, revision: stale.revision }, /Open a failed calibration|Refresh|changed/i);
    assert(f.world.issues.get(lotQ3.issueId!)!.fields.labels.includes("asfound-held"));

    const cleared = await call("clearStaleHold", current);
    assert.equal(cleared.ok, true, cleared.error);
    assert.deepEqual(cleared.value, { lotId: "GP-26Q3", held: false });
    assert(!f.world.issues.get(lotQ3.issueId!)!.fields.labels.includes("asfound-held"));
    const after = await lotPanel();
    assert.equal(sourceOf(after), undefined);
    assert.equal(after.held, false);
    assert.equal(after.releaseBlocked, false);
    await refused("clearStaleHold", { ...current, revision: after.revision }, /no hold for this source/i);
  });

  test("with a QA approver group set, only a group member can approve release from the lot panel", async () => {
    const f = await setupMassV3World();
    await f.db.saveSettings(SITE, { ...(await f.db.getSettings(SITE))!, approverGroup: "QA Approvers" });
    const records = await f.db.listRecords(SITE);
    const lotQ3 = records.find((r) => r.record.kind === "lot" && r.record.data.id === "GP-26Q3")!;
    const lotExt = { project: { id: PROJECT_ID }, issue: { id: lotQ3.issueId! } };
    type Reply = { ok: boolean; error?: string; value?: unknown };
    const call = (name: string, payload: unknown, actor: string) => f.invokeLab(name, payload, actor, lotExt) as Promise<Reply>;
    const sourceOf = async () => {
      const reply = (await call("panelSnapshot", {}, "account-member")) as Reply & { value: { lotContext: LotContext } };
      assert.equal(reply.ok, true, reply.error);
      return { revision: reply.value.lotContext.revision, source: reply.value.lotContext.sources.find(({ issueId }) => issueId === f.failure.issueId)! };
    };
    const before = await sourceOf();
    const readsBeforeHold = f.world.groupReads;
    const bound = { lotId: "GP-26Q3", calibrationIssueId: f.failure.issueId!, hash: before.source.hash!, revision: before.revision! };
    const held = await call("holdLot", bound, "account-member");
    assert.equal(held.ok, true, held.error);
    assert.equal(f.world.groupReads, readsBeforeHold, "placing a hold is not gated by the approver group");

    const notMember = /^Only members of the Jira group "QA Approvers" can approve releases and onsets\.$/;
    for (const memberships of [[], ["QA Approvers Backup"]]) {
      f.world.groups.set("account-signer", memberships);
      const writes = f.world.writes.length;
      const refused = await call("signRelease", bound, "account-signer");
      assert.equal(refused.ok, false, "a non-member must be refused");
      assert.match(refused.error ?? "", notMember);
      assert.equal(f.world.writes.length, writes, "a non-member's approval must write nothing to Jira");
    }
    assert.equal(f.world.groupReads - readsBeforeHold, 2);
    assert.equal((await sourceOf()).source.approvedSource, false, "a refused approval records nothing");

    f.world.groups.set("account-signer", ["qa approvers"]);
    const readsBeforeSign = f.world.groupReads;
    const signed = await call("signRelease", bound, "account-signer");
    assert.equal(signed.ok, true, signed.error);
    assert.deepEqual(signed.value, { lotId: "GP-26Q3", held: true, approved: true });
    assert.equal(f.world.groupReads - readsBeforeSign, 1);
    assert.equal((await sourceOf()).source.approvedSource, true);
  });

  for (const approverGroup of [undefined, "QA Approvers"]) {
    test(`approval controls on both panels ${approverGroup ? "reflect QA membership" : "need no group lookup without a QA group"}`, async () => {
      const f = await setupMassV3World();
      if (approverGroup)
        await f.db.saveSettings(SITE, { ...(await f.db.getSettings(SITE))!, approverGroup });
      const lot = (await f.db.listRecords(SITE)).find(
        ({ record }) => record.kind === "lot" && record.data.id === "GP-26Q3",
      )!;
      const extension = (issueId: string) => ({ project: { id: PROJECT_ID }, issue: { id: issueId } });
      const calibrationExt = extension(f.failure.issueId!);
      const lotExt = extension(lot.issueId!);
      const snapshot = async (context: typeof calibrationExt, actor: string) => {
        const before = f.world.groupReads;
        const reply = await f.invokeLab("panelSnapshot", {}, actor, context) as {
          ok: boolean; error?: string; value: PanelData;
        };
        assert.equal(reply.ok, true, reply.error);
        return { data: reply.value, reads: f.world.groupReads - before };
      };
      const { data: initial } = await snapshot(calibrationExt, "account-member");
      const hold = await f.invokeLab("holdLot", {
        lotId: "GP-26Q3", hash: initial.report!.hash, revision: initial.revision,
      }, "account-member", calibrationExt) as { ok: boolean; error?: string };
      assert.equal(hold.ok, true, hold.error);
      const candidates = await f.invokeLab("onsetCandidates", {}, "account-member", calibrationExt) as {
        ok: boolean; error?: string; value: {
          onsetCandidates: Array<{ issueKey: string; source: string; dateSource: string; fingerprint?: string }>;
        };
      };
      assert.equal(candidates.ok, true, candidates.error);
      const candidate = candidates.value.onsetCandidates.find(
        ({ source, dateSource, fingerprint }) => source === "jira-link" && dateSource === "asfound-event" && fingerprint,
      );
      assert.ok(candidate, "the seeded lab has a linked onset event");
      const proposal = await f.invokeLab("proposeOnset", {
        revision: initial.revision, issueKey: candidate.issueKey,
        rationale: "Asset-tag audit", fingerprint: candidate.fingerprint,
      }, "account-member", calibrationExt) as {
        ok: boolean; error?: string; value: { proposal: { generation: string } };
      };
      assert.equal(proposal.ok, true, proposal.error);

      const groupReason = 'Only members of the Jira group "QA Approvers" can approve releases and onsets.';
      const assertControls = async (reason?: string) => {
        for (const [context, labels] of [
          [calibrationExt, ["Approve release for lot GP-26Q3", "Approve onset"]],
          [lotExt, [`Approve release for ${initial.calibrationId} on lot GP-26Q3`]],
        ] as const) {
          const { data, reads } = await snapshot(context, "account-signer");
          const dom = new JSDOM(renderToStaticMarkup(createElement(Panel, {
            data, openIssue() {}, onContainment() {}, onLotAction() {}, onOnset() {},
          })));
          try {
            const document = dom.window.document;
            for (const label of labels) {
              const button = [...document.querySelectorAll("button")].find(
                (entry) => (entry.getAttribute("aria-label") ?? entry.textContent?.trim()) === label,
              );
              assert.ok(button, label);
              assert.equal(button.disabled, !!reason, label);
              const describedBy = button.getAttribute("aria-describedby");
              assert.equal(describedBy ? document.getElementById(describedBy)?.textContent : undefined, reason, label);
            }
            assert.equal(reads, approverGroup ? 1 : 0, `group reads for ${labels.join(" and ")}`);
          } finally {
            dom.window.close();
          }
        }
      };

      await assertControls(approverGroup ? groupReason : undefined);
      if (approverGroup) {
        f.world.groups.set("account-signer", ["qa approvers"]);
        await assertControls();
        f.world.groups.delete("account-signer");
        f.world.failedGroupReads.add("account-signer");
        await assertControls();
        const writes = f.world.writes.length;
        const release = { lotId: "GP-26Q3", hash: initial.report!.hash, revision: initial.revision };
        for (const [action, payload, context] of [
          ["signRelease", release, calibrationExt],
          ["signRelease", { ...release, calibrationIssueId: f.failure.issueId }, lotExt],
          ["approveOnset", { revision: initial.revision, generation: proposal.value.proposal.generation }, calibrationExt],
        ] as const) {
          const before = f.world.groupReads;
          const reply = await f.invokeLab(action, payload, "account-signer", context) as { ok: boolean };
          assert.equal(reply.ok, false, `${action} refuses when Jira cannot verify the group`);
          assert.equal(f.world.groupReads - before, 1, `${action} checks membership independently`);
          assert.equal(f.world.writes.length, writes, `${action} writes nothing`);
        }
      } else {
        assert.equal(f.world.groupReads, 0);
      }
    });
  }

  test("calibration approval checks QA membership when only an onset proposal is approvable", async () => {
    const f = await setupMassV3World();
    await f.db.saveSettings(SITE, { ...(await f.db.getSettings(SITE))!, approverGroup: "QA Approvers" });
    const calibrationExt = { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } };
    type Reply = { ok: boolean; error?: string };
    const start = await f.invokeLab("panelSnapshot", {}, "account-member", calibrationExt) as Reply & { value: PanelData };
    assert.equal(start.ok, true, start.error);
    const candidates = await f.invokeLab("onsetCandidates", {}, "account-member", calibrationExt) as Reply & {
      value: { onsetCandidates: Array<{ issueKey: string; source: string; dateSource: string; fingerprint?: string }> };
    };
    assert.equal(candidates.ok, true, candidates.error);
    const candidate = candidates.value.onsetCandidates.find(
      ({ source, dateSource, fingerprint }) => source === "jira-link" && dateSource === "asfound-event" && fingerprint,
    );
    assert.ok(candidate, "the seeded lab has a linked onset event");
    const proposal = await f.invokeLab("proposeOnset", {
      revision: start.value.revision, issueKey: candidate.issueKey,
      rationale: "Asset-tag audit", fingerprint: candidate.fingerprint,
    }, "account-member", calibrationExt) as Reply;
    assert.equal(proposal.ok, true, proposal.error);

    const groupReason = 'Only members of the Jira group "QA Approvers" can approve releases and onsets.';
    for (const isMember of [true, false]) {
      f.world.groups.set("account-signer", isMember ? ["QA Approvers"] : []);
      const before = f.world.groupReads;
      const reply = await f.invokeLab("panelSnapshot", {}, "account-signer", calibrationExt) as Reply & { value: PanelData };
      assert.equal(reply.ok, true, reply.error);
      assert.ok(reply.value.containment);
      assert.equal(reply.value.containment.holds.some((hold) => hold.maySign), false, "no hold is approvable");
      assert.equal(reply.value.containment.onset?.proposal?.maySign, isMember);
      assert.equal(reply.value.containment.onset?.proposal?.reason, isMember ? undefined : groupReason);
      assert.equal(f.world.groupReads - before, 1, "an onset-only approval needs exactly one group read");
      const dom = new JSDOM(renderToStaticMarkup(createElement(Panel, {
        data: reply.value, openIssue() {}, onContainment() {}, onOnset() {},
      })));
      try {
        const document = dom.window.document;
        const button = [...document.querySelectorAll("button")].find(
          (entry) => (entry.getAttribute("aria-label") ?? entry.textContent?.trim()) === "Approve onset",
        );
        assert.ok(button, "Approve onset");
        assert.equal(button.disabled, !isMember, "Approve onset");
        const describedBy = button.getAttribute("aria-describedby");
        assert.equal(describedBy ? document.getElementById(describedBy)?.textContent : undefined, isMember ? undefined : groupReason);
      } finally {
        dom.window.close();
      }
    }
  });

  test("calibration approval checks QA membership when only a hold is approvable", async () => {
    const f = await setupMassV3World();
    await f.db.saveSettings(SITE, { ...(await f.db.getSettings(SITE))!, approverGroup: "QA Approvers" });
    const calibrationExt = { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } };
    type Reply = { ok: boolean; error?: string };
    const seeded = await f.invokeLab("panelSnapshot", {}, "account-member", calibrationExt) as Reply & { value: PanelData };
    assert.equal(seeded.ok, true, seeded.error);
    assert.ok(seeded.value.containment?.onset?.proposal, "the seeded lab has a fictional onset proposal");
    f.world.groups.set("account-signer", ["QA Approvers"]);
    const applied = await f.invokeLab("approveOnset", {
      revision: seeded.value.revision, generation: seeded.value.containment.onset.proposal.generation,
    }, "account-signer", calibrationExt) as Reply;
    assert.equal(applied.ok, true, applied.error);
    const completed = await f.invokeLab("approveOnset", {
      revision: seeded.value.revision, generation: seeded.value.containment.onset.proposal.generation,
    }, "account-signer", calibrationExt) as Reply;
    assert.equal(completed.ok, true, completed.error);
    const start = await f.invokeLab("panelSnapshot", {}, "account-member", calibrationExt) as Reply & { value: PanelData };
    assert.equal(start.ok, true, start.error);
    const hold = await f.invokeLab("holdLot", {
      lotId: "GP-26Q3", hash: start.value.report!.hash, revision: start.value.revision,
    }, "account-member", calibrationExt) as Reply;
    assert.equal(hold.ok, true, hold.error);

    const groupReason = 'Only members of the Jira group "QA Approvers" can approve releases and onsets.';
    for (const isMember of [true, false]) {
      f.world.groups.set("account-signer", isMember ? ["QA Approvers"] : []);
      const before = f.world.groupReads;
      const reply = await f.invokeLab("panelSnapshot", {}, "account-signer", calibrationExt) as Reply & { value: PanelData };
      assert.equal(reply.ok, true, reply.error);
      assert.ok(reply.value.containment);
      assert.equal(reply.value.containment.onset?.proposal?.maySign ?? false, false, "no onset proposal is approvable");
      const heldLot = reply.value.containment.holds.find(({ lotId }) => lotId === "GP-26Q3");
      assert.ok(heldLot, "the calibration lists the held lot");
      assert.equal(heldLot.maySign, isMember);
      assert.equal(heldLot.reason, isMember ? undefined : groupReason);
      assert.equal(f.world.groupReads - before, 1, "a hold-only approval needs exactly one group read");
      const dom = new JSDOM(renderToStaticMarkup(createElement(Panel, {
        data: reply.value, openIssue() {}, onContainment() {}, onOnset() {},
      })));
      try {
        const document = dom.window.document;
        const label = "Approve release for lot GP-26Q3";
        const button = [...document.querySelectorAll("button")].find(
          (entry) => (entry.getAttribute("aria-label") ?? entry.textContent?.trim()) === label,
        );
        assert.ok(button, label);
        assert.equal(button.disabled, !isMember, label);
        const describedBy = button.getAttribute("aria-describedby");
        assert.equal(describedBy ? document.getElementById(describedBy)?.textContent : undefined, isMember ? undefined : groupReason);
      } finally {
        dom.window.close();
      }
    }
  });

  test("panel snapshots skip the QA group lookup when a group is set and nothing is approvable", async () => {
    const f = await setupMassV3World();
    await f.db.saveSettings(SITE, { ...(await f.db.getSettings(SITE))!, approverGroup: "QA Approvers" });
    const lot = (await f.db.listRecords(SITE)).find(
      ({ record }) => record.kind === "lot" && record.data.id === "GP-26Q3",
    )!;
    const extension = (issueId: string) => ({ project: { id: PROJECT_ID }, issue: { id: issueId } });
    const calibrationExt = extension(f.failure.issueId!);
    const lotExt = extension(lot.issueId!);
    type Reply = { ok: boolean; error?: string };
    const groupReason = 'Only members of the Jira group "QA Approvers" can approve releases and onsets.';
    const snapshot = async (context: typeof calibrationExt, actor = "account-signer") => {
      const before = f.world.groupReads;
      const reply = await f.invokeLab("panelSnapshot", {}, actor, context) as Reply & { value: PanelData };
      assert.equal(reply.ok, true, reply.error);
      return { data: reply.value, reads: f.world.groupReads - before };
    };
    const approvable = (data: PanelData) =>
      !!data.containment?.holds.some((hold) => hold.maySign) ||
      !!data.containment?.onset?.proposal?.maySign ||
      !!data.lotContext?.sources.some((source) => source.maySign);

    // A member places a hold on GP-26Q3 and proposes an onset so the signer can approve both.
    const start = (await snapshot(calibrationExt, "account-member")).data;
    const hold = await f.invokeLab("holdLot", {
      lotId: "GP-26Q3", hash: start.report!.hash, revision: start.revision,
    }, "account-member", calibrationExt) as Reply;
    assert.equal(hold.ok, true, hold.error);
    const candidates = await f.invokeLab("onsetCandidates", {}, "account-member", calibrationExt) as Reply & {
      value: { onsetCandidates: Array<{ issueKey: string; source: string; dateSource: string; fingerprint?: string }> };
    };
    assert.equal(candidates.ok, true, candidates.error);
    const candidate = candidates.value.onsetCandidates.find(
      ({ source, dateSource, fingerprint }) => source === "jira-link" && dateSource === "asfound-event" && fingerprint,
    );
    assert.ok(candidate, "the seeded lab has a linked onset event");
    const proposal = await f.invokeLab("proposeOnset", {
      revision: start.revision, issueKey: candidate.issueKey,
      rationale: "Asset-tag audit", fingerprint: candidate.fingerprint,
    }, "account-member", calibrationExt) as Reply & { value: { proposal: { generation: string } } };
    assert.equal(proposal.ok, true, proposal.error);

    // While controls are approvable, the member signer's snapshots read membership once per panel.
    f.world.groups.set("account-signer", ["QA Approvers"]);
    const beforeCalibration = await snapshot(calibrationExt);
    const beforeLot = await snapshot(lotExt);
    assert.equal(approvable(beforeCalibration.data), true, "the calibration hold and onset are approvable");
    assert.equal(approvable(beforeLot.data), true, "the lot source is approvable");
    assert.equal(beforeCalibration.reads, 1);
    assert.equal(beforeLot.reads, 1);

    const release = await f.invokeLab("signRelease", {
      lotId: "GP-26Q3", hash: start.report!.hash, revision: start.revision,
    }, "account-signer", calibrationExt) as Reply;
    assert.equal(release.ok, true, release.error);
    const applied = await f.invokeLab("approveOnset", {
      revision: start.revision, generation: proposal.value.proposal.generation,
    }, "account-signer", calibrationExt) as Reply;
    assert.equal(applied.ok, true, applied.error);

    // The hold is signed and the onset applied; a confirmed non-member still causes zero reads.
    f.world.groups.set("account-signer", []);
    const calibration = await snapshot(calibrationExt);
    assert.equal(calibration.data.containment?.holds.some((hold) => hold.maySign), false, "no calibration hold is approvable");
    assert.equal(calibration.data.containment?.holds.some((hold) => hold.reason === groupReason), false);
    assert.equal(calibration.data.containment?.onset?.proposal?.maySign ?? false, false, "no onset proposal is approvable");
    assert.equal(calibration.reads, 0, "an already-signed hold needs no group read");

    const lotPanel = await snapshot(lotExt);
    const sources = lotPanel.data.lotContext?.sources ?? [];
    assert.ok(sources.length > 0, "the lot panel lists its sources");
    assert.equal(sources.some((source) => source.maySign), false, "no lot source is approvable");
    assert.equal(sources.some((source) => source.signReason === groupReason), false);
    assert.equal(lotPanel.reads, 0, "a lot panel with nothing to approve needs no group read");
  });

  test("a viewer who can read every mapped item but not the saved-onset ticket cannot hold or approve from the lot panel", async () => {
    const f = await setupMassV3World();
    const records = await f.db.listRecords(SITE);
    const lotQ3 = records.find((r) => r.record.kind === "lot" && r.record.data.id === "GP-26Q3")!;
    const lotExt = { project: { id: PROJECT_ID }, issue: { id: lotQ3.issueId! } };
    const failureExt = { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } };
    type Reply = { ok: boolean; error?: string; value?: unknown };
    const candidates = (await f.invokeLab("onsetCandidates", {}, "account-member", failureExt)) as Reply & {
      value: { onsetCandidates: Array<{ issueKey: string; dateSource: string; source: string; fingerprint?: string }> };
    };
    assert.equal(candidates.ok, true, candidates.error);
    const candidate = candidates.value.onsetCandidates.find(
      (c) => c.source === "jira-link" && c.dateSource === "asfound-event" && typeof c.fingerprint === "string",
    )!;
    const onsetIssueId = [...f.world.issues.values()].find(({ key }) => key === candidate.issueKey)!.id;
    const start = (await f.invokeLab("panelSnapshot", {}, "account-member", failureExt)) as Reply & { value: { revision: string } };
    const proposed = (await f.invokeLab("proposeOnset", {
      revision: start.value.revision, issueKey: candidate.issueKey, rationale: "Asset-tag audit", fingerprint: candidate.fingerprint!,
    }, "account-member", failureExt)) as Reply & { value: { proposal: { generation: string } } };
    assert.equal(proposed.ok, true, proposed.error);
    const saved = (await f.invokeLab("approveOnset", {
      revision: start.value.revision, generation: proposed.value.proposal.generation,
    }, "account-signer", failureExt)) as Reply;
    assert.equal(saved.ok, true, saved.error);

    const lotPanel = async (actor: string) => {
      const reply = (await f.invokeLab("panelSnapshot", {}, actor, lotExt)) as Reply & { value: { lotContext: LotContext } };
      assert.equal(reply.ok, true, reply.error);
      return reply.value.lotContext;
    };
    const full = await lotPanel("account-member");
    const source = full.sources.find(({ issueId }) => issueId === f.failure.issueId)!;
    assert.ok(full.revision && source.hash, "a full viewer is bound to the saved-onset evidence");
    const bound = { lotId: "GP-26Q3", calibrationIssueId: f.failure.issueId!, hash: source.hash, revision: full.revision };

    f.world.principals.get("account-limited")!.hiddenIssues.add(onsetIssueId);
    const limited = await lotPanel("account-limited");
    assert.equal(limited.revision, undefined, "no binding without the saved-onset ticket");
    const refusedFor = async (name: string, actor: string) => {
      const writes = f.world.writes.length;
      const reply = (await f.invokeLab(name, bound, actor, lotExt)) as Reply;
      assert.equal(reply.ok, false, `${name} by ${actor} must be refused`);
      assert.equal(reply.error, DENIED_MESSAGE);
      assert.equal(f.world.writes.length, writes, `${name} refusal must write nothing`);
    };
    await refusedFor("holdLot", "account-limited");
    const held = (await f.invokeLab("holdLot", bound, "account-member", lotExt)) as Reply;
    assert.equal(held.ok, true, held.error);
    await refusedFor("signRelease", "account-limited");
  });
});
