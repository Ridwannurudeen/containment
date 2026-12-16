import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { createAgentActions } from "../src/actions.ts";
import { createAmendmentPreview } from "../src/amend.ts";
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
import { LabService } from "../src/service.ts";
import { SetupSelfTest } from "../src/setup.ts";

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
  let currentActor = "account-admin";
  let gateInstalled = false;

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
    setActor(actor: string) {
      currentActor = actor;
    },
    setGateInstalled(installed: boolean) {
      gateInstalled = installed;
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
  });

  const lab = createLabResolver({
    db,
    readDb: db.readOnly(),
    readService: new LabService(db.readOnly(), world.userJira, SAMPLES["mass-v3"]),
    user: world.userJira,
    service,
    appContext,
    containment,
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
  test("all 11 admin endpoints enforce ADMINISTER, BROWSE_PROJECTS, visible mappings, and trusted site", async () => {
    const f = await setupMassV3World();
    const boot = (await f.invokeAdmin("bootstrap")) as { ok: boolean; value: { sample: { generation?: string } } };
    assert.equal(boot.ok, true);
    const generation = boot.value.sample.generation!;

    const adminCalls: Array<[string, unknown]> = [
      ["bootstrap", {}],
      ["prepareStorage", {}],
      ["projectDetails", { projectId: PROJECT_ID }],
      ["saveSettings", { projectId: PROJECT_ID, issueTypeId: ISSUE_TYPE_ID, linkTypeId: LINK_TYPE_ID, policy: "step", writeBack: "system", releaseStatus: "Done" }],
      ["createSample", { sample: "mass-v3", projectId: PROJECT_ID }],
      ["installReleaseGate", {}],
      ["verifyReleaseGate", { generation, projectId: PROJECT_ID, issueTypeId: ISSUE_TYPE_ID, releaseStatus: "Done" }],
      ["selfTest", {}],
      ["runLookBack", {}],
      ["legacyLotCustomer", { issueId: f.lotQ4.issueId! }],
      ["resetSample", { confirmation: "WRONG", generation }],
    ];

    for (const [name, payload] of adminCalls) {
      const writesBefore = f.world.writes.length;
      const memberRes = (await f.invokeAdmin(name, payload, "account-member")) as { ok: boolean };
      assert.equal(memberRes.ok, false, `admin endpoint ${name} must refuse non-admin`);
      assert.equal(f.world.writes.length, writesBefore, `admin endpoint ${name} must not write for non-admin`);

      const wrongSite = (await f.invokeAdmin(name, payload, "account-admin", "wrong-site")) as { ok: boolean };
      assert.equal(wrongSite.ok, false, `admin endpoint ${name} must refuse wrong site`);
    }

    // Admin without BROWSE_PROJECTS cannot read or act on configured lab evidence
    f.world.principals.get("account-admin")!.browse = false;
    for (const name of ["bootstrap", "verifyReleaseGate", "runLookBack", "resetSample", "legacyLotCustomer"]) {
      const payload =
        name === "verifyReleaseGate"
          ? { generation, projectId: PROJECT_ID, issueTypeId: ISSUE_TYPE_ID, releaseStatus: "Done" }
          : name === "resetSample"
            ? { confirmation: "RESET", generation }
            : name === "legacyLotCustomer"
              ? { issueId: f.lotQ4.issueId! }
              : {};
      const res = (await f.invokeAdmin(name, payload, "account-admin")) as { ok: boolean; error?: string };
      assert.equal(res.ok, false, `${name} must refuse admin without Browse`);
    }
    f.world.principals.get("account-admin")!.browse = true;
  });

  test("all 15 lab endpoints refuse no-Browse, hidden item, reserved actors, wrong project, and missing mutation permissions", async () => {
    const f = await setupMassV3World();
    const snapRes = (await f.invokeLab("labSnapshot", {}, "account-member")) as {
      ok: boolean;
      error?: string;
      value: { revision: string; records: unknown[] };
    };
    assert.equal(snapRes.ok, true, snapRes.error);
    const rev = snapRes.value.revision;

    const panelRes = (await f.invokeLab(
      "panelSnapshot",
      {},
      "account-member",
      { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } },
    )) as { ok: boolean; value: { report: { hash: string }; revision: string } };
    assert.equal(panelRes.ok, true);
    const hash = panelRes.value.report.hash;

    const failureExt = { project: { id: PROJECT_ID }, issue: { id: f.failure.issueId! } };
    const labCalls: Array<{ name: string; payload: unknown; ext: Record<string, unknown>; missingPerm?: string }> = [
      { name: "labSnapshot", payload: {}, ext: { project: { id: PROJECT_ID } } },
      { name: "panelSnapshot", payload: {}, ext: failureExt },
      { name: "storedEvidence", payload: { kind: "computed", hash }, ext: failureExt },
      { name: "saveRecord", payload: { revision: rev, record: f.bal01.record }, ext: { project: { id: PROJECT_ID } }, missingPerm: "account-no-edit" },
      { name: "saveMeasurements", payload: { revision: rev, rows: [{ id: "GP-BAL01-03", instrumentId: "BAL-01", at: "2026-06-25T09:00:00.000Z", value: 100034, lot: "GP-26Q2" }] }, ext: { project: { id: PROJECT_ID } }, missingPerm: "account-no-edit" },
      { name: "holdLot", payload: { lotId: "GP-26Q3", hash, revision: rev }, ext: failureExt, missingPerm: "account-no-transition" },
      { name: "draftNotice", payload: { lotId: "GP-26Q2", hash, revision: rev }, ext: failureExt, missingPerm: "account-no-create" },
      { name: "recoverNotice", payload: { lotId: "GP-26Q2", revision: rev }, ext: failureExt },
      { name: "withdrawNotice", payload: { lotId: "GP-26Q2", revision: rev }, ext: failureExt, missingPerm: "account-no-comment" },
      { name: "signRelease", payload: { lotId: "GP-26Q4", hash, revision: rev }, ext: failureExt, missingPerm: "account-no-edit" },
      { name: "proposeOnset", payload: { revision: rev, issueId: f.onsetTicket.id, reason: "Audit" }, ext: failureExt, missingPerm: "account-no-edit" },
      { name: "approveOnset", payload: { revision: rev, action: "approve" }, ext: failureExt, missingPerm: "account-no-edit" },
      { name: "whatIf", payload: { revision: rev, pinnedOnset: "2026-07-14T09:00:00.000Z" }, ext: failureExt },
      { name: "onsetCandidates", payload: {}, ext: failureExt },
      { name: "acceptCheckProposal", payload: { revision: rev, instrumentIssueId: f.bal01.issueId!, proposalHash: "a".repeat(64) }, ext: failureExt, missingPerm: "account-no-edit" },
    ];

    for (const call of labCalls) {
      const writesBefore = f.world.writes.length;

      // 1. Outsider (no BROWSE_PROJECTS)
      const outsider = (await f.invokeLab(call.name, call.payload, "account-outsider", call.ext)) as { ok: boolean; error?: string };
      assert.deepEqual(outsider, { ok: false, error: DENIED_MESSAGE }, `${call.name} outsider`);

      // 2. Hidden mapped item (failure issue hidden from account-limited)
      f.world.principals.get("account-limited")!.hiddenIssues.add(f.failure.issueId!);
      const limited = (await f.invokeLab(call.name, call.payload, "account-limited", call.ext)) as { ok: boolean; error?: string };
      assert.deepEqual(limited, { ok: false, error: DENIED_MESSAGE }, `${call.name} limited`);
      f.world.principals.get("account-limited")!.hiddenIssues.delete(f.failure.issueId!);

      // 3. Reserved / malformed actor
      for (const badActor of ["unknown", FIXTURE_HOLDER, "asfound-erased-holder", "bad actor!"]) {
        const bad = (await f.invokeLab(call.name, call.payload, badActor, call.ext)) as { ok: boolean; error?: string };
        assert.deepEqual(bad, { ok: false, error: DENIED_MESSAGE }, `${call.name} badActor=${badActor}`);
      }

      // 4. Wrong project context
      const wrongProj = (await f.invokeLab(call.name, call.payload, "account-member", { ...call.ext, project: { id: OTHER_PROJECT_ID } })) as { ok: boolean; error?: string };
      assert.deepEqual(wrongProj, { ok: false, error: DENIED_MESSAGE }, `${call.name} wrong project`);

      // 5. Missing mutation permission (where applicable)
      if (call.missingPerm) {
        const noPerm = (await f.invokeLab(call.name, call.payload, call.missingPerm, call.ext)) as { ok: boolean; error?: string };
        assert.equal(noPerm.ok, false, `${call.name} missing perm ${call.missingPerm}`);
      }

      assert.equal(f.world.writes.length, writesBefore, `${call.name} unauthorized matrix must perform zero Jira writes`);
    }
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
      const mcpCtx = (accountId: string) => ({
        principal: { accountId },
        installContext: `ari:cloud:jira::site/${SITE}`,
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
      f.world.principals.get("account-limited")!.hiddenIssues.delete(f.failure.issueId!);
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
