import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { JSDOM } from "jsdom";
import { ForgeSQLAPIError } from "@forge/sql";
import {
  flagged,
  type LookBackReport,
  type Measurement,
} from "../../shared/engine.ts";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  MASS_V3_ORIGINAL_HASH,
  SAMPLES,
} from "../../shared/sample-lab.ts";
import { createAgentActions } from "../src/actions.ts";
import {
  ContainmentService,
  draftNoticeText,
  evidenceLinkOf,
  FIXTURE_HOLD_LOT,
  NATIVE_RELEASE_REFUSAL_MESSAGES,
  type ContainmentView,
  type WorkflowProtection,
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
  createIssueUpdated,
  createReleaseValidator,
} from "../src/index.ts";
import {
  Jira,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { readOnlyJira } from "../src/mcp.ts";
import {
  LabService,
  type FullEvidence,
  type LabView,
  type StoredEvidence,
} from "../src/service.ts";
import { SetupSelfTest } from "../src/setup.ts";
import { decisionDelta, type DecisionDeltaSummary, type CurrentEvidence } from "../ui/src/DecisionDelta.tsx";
import { App } from "../ui/src/App.tsx";
import type { Client } from "../ui/src/client.ts";
import { correctedExport } from "../ui/src/corrected-export.ts";
import { parseMeasurementCsv } from "../ui/src/csv.ts";
import {
  attachmentRecord,
  completeEvidence,
  impactRecord,
} from "../ui/src/impact-record.ts";
import { Panel, type PanelData } from "../ui/src/Panel.tsx";
import { reviewScope, type ReviewScope } from "../ui/src/review-scope.ts";
import { Walkthrough } from "../ui/src/Walkthrough.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://judge-integration.test",
});
class TestResizeObserver implements ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
  FormData: { value: dom.window.FormData, configurable: true },
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react");

const SITE = "site-judge-integration";
const PROJECT_ID = "10000";
const ISSUE_TYPE_ID = "10001";
const LINK_TYPE_ID = "10002";
const RELEASED_STATUS_ID = "10003";
const MEMBER = "account-member";
const SIGNER = "account-signer";
const NOW = "2026-11-18T10:00:00.000Z";

const BASELINE_COUNTS = {
  "still conforms": 49,
  "now fails": 8,
  indeterminate: 8,
  "not made worse": 0,
  "not accepted at release": 0,
} as const;

const BASELINE_SCOPE: ReviewScope = {
  blanket: { measurements: 65, lots: 4, shippedCustomers: 3, unidentifiedShipped: 0 },
  evidenceDirected: { measurements: 16, lots: 3, shippedCustomers: 2, unidentifiedShipped: 0 },
};
const CORRECTED_SCOPE: ReviewScope = {
  blanket: { measurements: 65, lots: 4, shippedCustomers: 3, unidentifiedShipped: 0 },
  evidenceDirected: { measurements: 16, lots: 2, shippedCustomers: 1, unidentifiedShipped: 0 },
};
const JULY_SCOPE: ReviewScope = {
  blanket: { measurements: 65, lots: 4, shippedCustomers: 3, unidentifiedShipped: 0 },
  evidenceDirected: { measurements: 11, lots: 2, shippedCustomers: 1, unidentifiedShipped: 0 },
};

const GATE_TEXT: Record<string, string> = {
  // The first unheld lot shown is GP-26Q2, which has shipped.
  "no-hold":
    "Every flagged reading in this lot has already shipped. Decide whether customers need a notice. A hold is still available.",
  "awaiting-approval": "A different person must approve the hold before release.",
  approved: "Approval applies to this evidence only.",
  stale: "The hold or approval is for older evidence. Renew the hold before release.",
};

const BASELINE_HEADLINE =
  "16 results need review. Shipped to Fictional Customer B (lot GP-26Q2) and Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 7 results.";
const CORRECTED_HEADLINE =
  "16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results.";
const SCOPE_BLANKET =
  "Blanket review: 65 measurements in scope, 4 distinct lots, 3 identifiable shipped customers.";
const SCOPE_BASELINE =
  "Evidence-directed review: 16 results needing review, 3 lots needing review, 2 shipped customers needing review.";
const SCOPE_CORRECTED =
  "Evidence-directed review: 16 results needing review, 2 lots needing review, 1 shipped customer needing review.";

class MemorySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly migrations = new Set<string>();
  now = 1_800_000_000;
  beforeQuery?: (statement: string) => Promise<void>;
  beforeExecute?: (statement: string) => void;
  afterExecute?: (statement: string, parameters: SqlValue[]) => void | Promise<void>;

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
    await this.beforeQuery?.(statement);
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
    this.beforeExecute?.(statement);
    const handle = this.db.prepare(translated);
    const rows = translated.startsWith("UPDATE asfound_imported_cases")
      ? { affectedRows: Number(handle.run(...parameters).changes) }
      : handle.all(...parameters);
    if (this.afterExecute) await this.afterExecute(statement, parameters);
    return { rows };
  }
}

type FakeIssue = JiraIssue & {
  _comments: Array<{ id: string; author: { accountId: string }; body: unknown; created: string; updated: string }>;
  _props: Map<string, unknown>;
};

function createWorld() {
  const sql = new MemorySql();
  const db = new Database(sql);
  const issues = new Map<string, FakeIssue>();
  const hiddenFromUser = new Set<string>();
  let nextId = 60000;
  let nextCommentId = 95000;
  let currentActor = "account-admin";
  let failCreateAfter: number | undefined;
  let createdCount = 0;
  let validateRelease: ReturnType<typeof createReleaseValidator>;
  let beforeReleaseCommit: (() => Promise<boolean>) | undefined;

  const json = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  });

  const makeTransport = (asApp: boolean): JiraTransport => async (path, init = { method: "GET", headers: {} }) => {
    const method = (init.method ?? "GET").toUpperCase();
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
      const issue = issues.get(issueMatch[1]);
      if (!issue || (!asApp && method === "GET" && hiddenFromUser.has(issue.id)))
        return json(404, { errorMessages: ["Not found"] });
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
          if (beforeReleaseCommit && !(await beforeReleaseCommit())) return json(503, {});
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

  const issueUpdated = createIssueUpdated({
    appContext,
    releaseIntake: db.releaseGuardIntake(),
    prepareStorage: async () => { await db.ensureSchema("core"); },
    service,
    containment,
    labPath: (projectKey) => `/lab/${projectKey}`,
    pause: async () => {},
  });

  const admin = createAdminResolver({
    db,
    jira: userJira,
    user: userJira,
    service,
    appContext,
    recordsMode: "forge-storage",
    selectable: ["mass-v3", "mass-v2"],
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

  return {
    sql,
    db,
    issues,
    hiddenFromUser,
    appJira,
    userTransport,
    validateRelease,
    issueUpdated,
    setBeforeReleaseCommit: (hook: () => Promise<boolean>) => { beforeReleaseCommit = hook; },
    actions,
    invokeAdmin,
    invokeLab,
    setActor: (a: string) => { currentActor = a; },
    setFailCreateAfter: (n: number) => { failCreateAfter = n; createdCount = 0; },
  };
}

type World = ReturnType<typeof createWorld>;

async function prepareAndConfigure(w: World) {
  for (let i = 0; i < 5; i++) {
    const prep = await w.invokeAdmin("prepareStorage");
    if (prep.ok) break;
  }
  const bootstrap = await w.invokeAdmin("bootstrap");
  assert.equal(bootstrap.ok, true, bootstrap.error);
  const saved = await w.invokeAdmin("saveSettings", {
    settingsVersion: bootstrap.value!.settingsVersion,
    projectId: PROJECT_ID,
    issueTypeId: ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  });
  assert.equal(saved.ok, true, saved.error);
}

async function createSampleFully(w: World) {
  let res = await w.invokeAdmin("createSample", {
    sample: "mass-v3",
    projectId: PROJECT_ID,
  });
  assert.equal(res.ok, true, res.error);
  while (res.value && !res.value.done && typeof res.value.operation === "string") {
    res = await w.invokeAdmin("createSample", { operation: res.value.operation });
    assert.equal(res.ok, true, res.error);
  }
  assert.equal(res.value!.done, true);
}

interface JourneyPanel extends PanelData {
  report: LookBackReport;
  revision: string;
  containment: ContainmentView;
  evidence: StoredEvidence[];
  evidenceCursor?: string;
  protection?: WorkflowProtection;
  failures: { id: string; issueId: string; issueKey?: string }[];
}

async function panelSnapshot(
  w: World,
  ext: Record<string, unknown>,
  actor = MEMBER,
): Promise<JourneyPanel> {
  const reply = await w.invokeLab("panelSnapshot", {}, ext, actor);
  assert.equal(reply.ok, true, reply.error);
  const value = reply.value as unknown as JourneyPanel;
  assert.ok(value.report, "the panel has a saved-policy report");
  return value;
}

async function labSnapshot(w: World): Promise<LabView> {
  const reply = await w.invokeLab("labSnapshot");
  assert.equal(reply.ok, true, reply.error);
  return reply.value as unknown as LabView;
}

interface ExplainView {
  hash: string;
  revision: string;
  results: LookBackReport["results"];
  release: {
    approvalState: string;
    approvalMatch: {
      hashMatches: boolean;
      revisionMatches: boolean;
      current: { hash: string; revision: string };
      recorded: { hash: string; revision: string } | null;
    };
    reviewChanges?: {
      totalsUnchanged: boolean;
      customersLeftReview: { customer: string }[];
      customersJoinedReview: { customer: string }[];
      customersStillOnReview: { customer: string }[];
      lotsLeftReview: string[];
      lotsJoinedReview: string[];
      lotsWithChangedReviewCount: { lot: string; before: number; after: number }[];
    };
  };
}

interface RunLookbackView {
  revision: string;
  continuationHash: string;
  report: LookBackReport;
}

interface SuspectsView {
  revision: string;
  hash: string;
  total: number;
  results: LookBackReport["results"];
}

interface FitView {
  revision: string;
  refused: boolean;
  reasons: string[];
}

type ReviewChangesExpectation =
  | { kind: "baseline" }
  | { kind: "corrected" }
  | { kind: "none" };

interface AgreementExpectation {
  reviewChanges: ReviewChangesExpectation;
  approvalState: string;
  hashMatches: boolean;
  scope: ReviewScope;
  balanceValue: number;
  withdrawals?: {
    issueId: string;
    originalHash: string;
    originalRevision: string;
    supersedingHash: string;
    supersedingRevision: string;
  };
  recordNotices?: {
    drafted: { lotId: string; customer: string; issueKey: string }[];
    withdrawn: { lotId: string; customer: string; issueKey: string; originalHash: string; supersedingHash: string }[];
  };
}

async function assertAgreement(
  w: World,
  ext: Record<string, unknown>,
  failureKey: string,
  panel: JourneyPanel,
  expected: AgreementExpectation,
) {
  const report = panel.report;
  const flaggedRows = report.results.filter(flagged);

  // Rovo run_lookback and list_suspect_results read the same hash, revision and report.
  w.setActor(MEMBER);
  const run = (await w.actions("run_lookback", { issueId: failureKey }, SITE)) as unknown as RunLookbackView;
  assert.equal(run.revision, panel.revision);
  assert.equal(run.report.hash, report.hash);
  assert.deepEqual(run.report.counts, report.counts);
  assert.deepEqual(run.report.customers, report.customers);
  assert.equal(run.report.results.filter(flagged).length, flaggedRows.length);

  const suspects = (await w.actions("list_suspect_results", { issueId: failureKey }, SITE)) as unknown as SuspectsView;
  assert.equal(suspects.revision, panel.revision);
  assert.equal(suspects.hash, report.hash);
  assert.equal(suspects.total, flaggedRows.length);
  assert.equal(suspects.results.length, suspects.total);

  const explain = (await w.actions("explain_verdict", {
    issueId: failureKey,
    hash: run.continuationHash,
    lotId: "GP-26Q4",
  }, SITE)) as unknown as ExplainView;
  assert.equal(explain.revision, panel.revision);
  assert.equal(explain.hash, report.hash);
  assert.equal(explain.release.approvalState, expected.approvalState);
  assert.equal(explain.release.approvalMatch.current.hash, report.hash);
  assert.equal(explain.release.approvalMatch.current.revision, panel.revision);
  assert.equal(explain.release.approvalMatch.revisionMatches, expected.hashMatches);
  assert.equal(explain.release.approvalMatch.hashMatches, expected.hashMatches);
  assert.deepEqual(
    explain.results,
    report.results.filter((row) => row.lot === "GP-26Q4"),
  );

  const explainedReading = (await w.actions("explain_verdict", {
    issueId: failureKey,
    hash: run.continuationHash,
    measurementId: "GP-BAL01-03",
  }, SITE)) as unknown as ExplainView;
  assert.equal(explainedReading.hash, report.hash);
  assert.equal(explainedReading.revision, panel.revision);
  assert.equal(explainedReading.results.length, 1);
  assert.equal(explainedReading.results[0].measurementId, "GP-BAL01-03");
  assert.equal(explainedReading.results[0].value, expected.balanceValue);
  assert.deepEqual(
    explainedReading.results[0],
    report.results.find((row) => row.measurementId === "GP-BAL01-03"),
  );

  const fit = (await w.actions("check_fit_for_use", {
    instrumentId: "BAL-01",
    at: NOW,
  }, SITE)) as unknown as FitView;
  assert.equal(fit.revision, panel.revision);
  assert.equal(fit.refused, true);

  const changes = explain.release.reviewChanges;
  if (expected.reviewChanges.kind === "none") {
    assert.equal(changes, undefined);
  } else if (expected.reviewChanges.kind === "baseline") {
    assert.ok(changes, "the baseline hold exposes the review comparison");
    assert.equal(changes.totalsUnchanged, true);
    assert.deepEqual(changes.customersLeftReview, []);
    assert.deepEqual(changes.customersJoinedReview, []);
    assert.deepEqual(changes.lotsLeftReview, []);
    assert.deepEqual(changes.lotsJoinedReview, []);
    assert.deepEqual(changes.lotsWithChangedReviewCount, []);
  } else {
    assert.ok(changes, "the stale hold exposes the review comparison");
    assert.equal(changes.totalsUnchanged, true);
    assert.deepEqual(changes.customersLeftReview.map(({ customer }) => customer), ["Fictional Customer B"]);
    assert.deepEqual(changes.customersJoinedReview, []);
    assert.deepEqual(changes.customersStillOnReview.map(({ customer }) => customer), ["Fictional Customer C"]);
    assert.deepEqual(changes.lotsLeftReview, ["GP-26Q2"]);
    assert.deepEqual(changes.lotsJoinedReview, []);
    assert.deepEqual(changes.lotsWithChangedReviewCount, [
      { lot: "GP-26Q2", before: 1, after: 0 },
      { lot: "GP-26Q4", before: 7, after: 8 },
    ]);
  }

  // The impact record is built from the panel's report, holds and complete stored evidence.
  const evidence = [...panel.evidence];
  let cursor = panel.evidenceCursor;
  while (cursor) {
    const page = await w.invokeLab("panelSnapshot", { evidenceCursor: cursor }, ext, MEMBER);
    assert.equal(page.ok, true, page.error);
    evidence.push(...(page.value!.evidence as StoredEvidence[]));
    cursor = page.value!.evidenceCursor as string | undefined;
  }
  const complete = await completeEvidence(evidence, async (hash, receipt) => {
    const full = await w.invokeLab("storedEvidence", receipt === undefined ? { hash } : { hash, receipt }, ext, MEMBER);
    assert.equal(full.ok, true, full.error);
    return full.value as unknown as FullEvidence;
  });
  const unit = panel.lab.instruments.find((entry) => entry.id === report.failure.instrumentId)!.unit;
  assert.equal(unit, "mg");
  const record = impactRecord(report, unit, panel.containment.holds, complete, panel.protection);
  assert.equal(record.report.hash, report.hash);
  assert.deepEqual(record.report.counts, report.counts);
  assert.deepEqual(record.report.customers, report.customers);
  assert.equal(record.report.results.filter(flagged).length, flaggedRows.length);
  assert.deepEqual(
    record.holds,
    panel.containment.holds
      .map(({ lotId, held, approved, gate, fictionalHolder }) => ({
        lotId,
        held,
        approved,
        ...(fictionalHolder ? { fictionalHolder: true } : {}),
        ...(gate === "stale" || gate === "repair" ? { gate } : {}),
      }))
      .sort((a, b) => a.lotId.localeCompare(b.lotId)),
  );
  assert.deepEqual(
    record.evidence.map(({ hash }) => hash),
    complete.map(({ hash }) => hash).sort(),
  );
  const currentStored = record.evidence.find(({ hash }) => hash === report.hash);
  assert.ok(currentStored, "the current evidence run is in the record");
  const computed = await w.invokeLab("storedEvidence", { hash: report.hash }, ext, MEMBER);
  assert.equal(computed.ok, true, computed.error);
  assert.equal(currentStored.computed, (computed.value as { computed: string }).computed);

  const shared = attachmentRecord(record);
  assert.equal(shared.report.hash, report.hash);
  assert.deepEqual(shared.holds, record.holds);
  assert.deepEqual(shared.evidence, []);
  const failureIssueId = panel.failures.find(({ id }) => id === SAMPLES["mass-v3"].failureId)!.issueId;
  if (expected.withdrawals) {
    assert.deepEqual(record.withdrawals, [{
      issueId: expected.withdrawals.issueId,
      issueKey: w.issues.get(expected.withdrawals.issueId)!.key,
      customer: "Fictional Customer B",
      lotId: "GP-26Q2",
      original: {
        calibrationIssueId: failureIssueId,
        hash: expected.withdrawals.originalHash,
        revision: expected.withdrawals.originalRevision,
      },
      superseding: {
        calibrationIssueId: failureIssueId,
        hash: expected.withdrawals.supersedingHash,
        revision: expected.withdrawals.supersedingRevision,
      },
    }]);
    assert.deepEqual(shared.withdrawals, [{
      original: {
        calibrationIssueId: failureIssueId,
        hash: expected.withdrawals.originalHash,
        revision: expected.withdrawals.originalRevision,
      },
      superseding: {
        calibrationIssueId: failureIssueId,
        hash: expected.withdrawals.supersedingHash,
        revision: expected.withdrawals.supersedingRevision,
      },
    }]);
  } else {
    assert.equal(record.withdrawals, undefined);
    assert.equal(shared.withdrawals, undefined);
  }

  // Review-scope comparison comes from the same report.
  assert.deepEqual(reviewScope(report), expected.scope);

  // Saved correction notices derive from the same stored containment state.
  if (expected.recordNotices && panel.containment.corrections?.length) {
    const notices = panel.containment.corrections.at(-1)!.notices;
    assert.deepEqual(
      notices.drafted.map(({ lotId, customer, issueKey }) => ({ lotId, customer, issueKey })),
      expected.recordNotices.drafted,
    );
    assert.deepEqual(
      notices.withdrawn.map(({ lotId, customer, issueKey, original, superseding }) => ({
        lotId,
        customer,
        issueKey,
        originalHash: original.hash,
        supersedingHash: superseding.hash,
      })),
      expected.recordNotices.withdrawn.map(({ lotId, customer, issueKey, originalHash, supersedingHash }) => ({
        lotId,
        customer,
        issueKey,
        originalHash,
        supersedingHash,
      })),
    );
  }
  return { record, complete, shared };
}

function flaggedByLot(report: LookBackReport): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of report.results) {
    if (!flagged(row)) continue;
    counts[row.lot] = (counts[row.lot] ?? 0) + 1;
  }
  return counts;
}

function customers(report: LookBackReport): string[] {
  return report.customers.map(({ customer }) => customer);
}

function railState(data: PanelData | LabView, mode: "panel" | "lab" = "panel") {
  const markup = renderToStaticMarkup(createElement(Walkthrough, {
    data,
    available: true,
    busy: false,
    mode,
  }));
  const dom = new JSDOM(markup);
  const document = dom.window.document;
  const ids = ["lookback", "drafted", "approved", "corrected", "refused", "withdrawn", "reapproved", "preview"];
  const states = ids.map((id) =>
    document.querySelector(`[data-step="${id}"]`)?.getAttribute("data-state") ?? null,
  );
  const current = document.querySelector('[aria-current="step"]')?.getAttribute("data-step") ?? null;
  const action = document.querySelector(".walkthrough-action")?.textContent ?? null;
  dom.window.close();
  return { states, current, action };
}

interface PanelExpectation {
  headline: string;
  gate: string;
  reviewScope?: [string, string];
  decision?: {
    headline: string;
    renew?: string;
    lines: string[];
  };
}

function assertPanelView(panel: JourneyPanel, expected: PanelExpectation) {
  const markup = renderToStaticMarkup(createElement(Panel, {
    data: panel,
    openIssue() {},
    onContainment() {},
    onLotAction() {},
    onOnset() {},
  }));
  const dom = new JSDOM(markup);
  try {
    const document = dom.window.document;
    assert.equal(document.querySelector("p.consequence")?.textContent, expected.headline);
    const gate = document.querySelector(`p.gate[data-gate="${expected.gate}"]`);
    assert.ok(gate, `the rendered panel shows the ${expected.gate} gate`);
    assert.equal(gate.textContent, GATE_TEXT[expected.gate]);
    if (expected.reviewScope) {
      assert.deepEqual(
        [...document.querySelectorAll(".review-scope li")].map((entry) => entry.textContent),
        expected.reviewScope,
      );
    }
    if (expected.decision) {
      assert.equal(
        document.querySelector(".decision-delta-headline")?.textContent,
        expected.decision.headline,
      );
      assert.equal(
        document.querySelector(".decision-delta-renew")?.textContent ?? undefined,
        expected.decision.renew,
      );
      assert.deepEqual(
        [...document.querySelectorAll(".decision-delta-grid li")].map((entry) => entry.textContent),
        expected.decision.lines,
      );
    } else {
      assert.ok(!document.querySelector(".decision-delta"));
    }
  } finally {
    dom.window.close();
  }
}

async function releaseValidation(w: World, lotIssueId: string) {
  return w.validateRelease({
    issue: { id: lotIssueId, key: w.issues.get(lotIssueId)!.key },
    transition: { id: "31", name: "Done", to: { id: "10001", name: "Done" } },
    context: { cloudId: SITE },
  });
}

function postRelease(w: World, lotIssueId: string) {
  return w.userTransport(`/rest/api/3/issue/${lotIssueId}/transitions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transition: { id: "31" } }),
  });
}

async function completeTransition(w: World, lotIssueId: string) {
  const response = await postRelease(w, lotIssueId);
  assert.equal(response.status, 204);
  assert.equal(w.issues.get(lotIssueId)!.fields.status.name, "Done");
}

async function refusedTransition(w: World, lotIssueId: string, expectedMessage: string) {
  const recorded = w.issues.get(lotIssueId)!.fields.status.name;
  const response = await postRelease(w, lotIssueId);
  assert.equal(response.status, 400);
  assert.deepEqual(JSON.parse(await response.text()).errorMessages, [expectedMessage]);
  assert.equal(w.issues.get(lotIssueId)!.fields.status.name, recorded);
  assert.notEqual(w.issues.get(lotIssueId)!.fields.status.name, "Done");
}

async function importCorrectedExport(w: World) {
  const snap = await labSnapshot(w);
  const csv = correctedExport(snap.lab);
  assert.ok(csv, "the corrected export is available from the original sample readings");
  const rows: Measurement[] = parseMeasurementCsv(
    csv,
    snap.records.map(({ record }) => record),
  );
  assert.deepEqual(
    rows.map(({ id, value }) => [id, value]),
    MASS_V3_CORRECTIONS.map(([id, value]) => [id, value]),
  );
  const saved = await w.invokeLab("saveMeasurements", { revision: snap.revision, rows });
  assert.equal(saved.ok, true, saved.error);
  return { rows, revision: snap.revision, lab: saved.value as unknown as LabView };
}

async function runLookBack(w: World) {
  const reply = await w.invokeAdmin("runLookBack");
  assert.equal(reply.ok, true, reply.error);
  return reply.value as { hash: string; counts: LookBackReport["counts"]; policy: string };
}

function decisionForCorrection(
  correction: NonNullable<ContainmentView["corrections"]>[number],
  panel: JourneyPanel,
): { summary: DecisionDeltaSummary; current: CurrentEvidence } {
  const current: CurrentEvidence = {
    hash: panel.report.hash,
    revision: panel.revision,
    staleHolds: panel.containment.holds
      .filter((hold) => hold.evidenceStale === true || hold.gate === "stale")
      .map(({ lotId, generation, released, priorApproval }) => ({
        lotId,
        generation,
        released,
        flagged: panel.report.held.includes(lotId) ||
          panel.report.customers.some(({ lots }) => lots.includes(lotId)),
        signed: priorApproval === true,
      })),
  };
  return { summary: decisionDelta(correction, current), current };
}

function assertHeroCorrection(correction: NonNullable<ContainmentView["corrections"]>[number]) {
  assert.equal(correction.before.needingReview, 16);
  assert.equal(correction.after.needingReview, 16);
  assert.deepEqual(correction.before.counts, BASELINE_COUNTS);
  assert.deepEqual(correction.after.counts, BASELINE_COUNTS);
  assert.deepEqual(correction.before.customers.map(({ customer }) => customer), [
    "Fictional Customer B",
    "Fictional Customer C",
  ]);
  assert.deepEqual(correction.after.customers.map(({ customer }) => customer), [
    "Fictional Customer C",
  ]);
  const beforeLot = (lot: string) => correction.before.lots.find((entry) => entry.lot === lot);
  const afterLot = (lot: string) => correction.after.lots.find((entry) => entry.lot === lot);
  assert.deepEqual(beforeLot("GP-26Q2") && {
    flagged: beforeLot("GP-26Q2")!.flagged,
    verdict: beforeLot("GP-26Q2")!.verdict,
  }, { flagged: 1, verdict: "now fails" });
  assert.deepEqual(afterLot("GP-26Q2") && {
    flagged: afterLot("GP-26Q2")!.flagged,
    verdict: afterLot("GP-26Q2")!.verdict,
  }, { flagged: 0, verdict: "still conforms" });
  assert.equal(beforeLot("GP-26Q4")!.flagged, 7);
  assert.equal(afterLot("GP-26Q4")!.flagged, 8);
  assert.deepEqual(correction.changes, [
    { id: "GP-BAL01-03", lot: "GP-26Q2", unit: "mg", before: 100034, after: 100015 },
    { id: "GP-BAL01-20", lot: "GP-26Q4", unit: "mg", before: 100015, after: 100034 },
  ]);
}

const HERO_CORRECTION_LINES = [
  "GP-BAL01-03 on GP-26Q2: 100,034 mg to 100,015 mg",
  "GP-BAL01-20 on GP-26Q4: 100,015 mg to 100,034 mg",
  "GP-26Q2: 1 to 0 needing review, now fails to still conforms",
  "GP-26Q4: 7 to 8 needing review",
  "GP-26Q4: the approval covered the earlier evidence (on the fictional sample technician's hold)",
];
const HERO_STALE_HEADLINE =
  "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.";
const HERO_RENEW =
  "On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release.";
const NO_APPROVAL_HEADLINE =
  "16 readings still need review. But Fictional Customer B leaves review and Fictional Customer C remains in review.";

function assertHeroDecision(summary: DecisionDeltaSummary, expected: { headline: string; renew?: string; approvals: string[] }) {
  assert.equal(summary.changed, true);
  assert.equal(summary.headline, expected.headline);
  assert.equal(summary.renew, expected.renew);
  assert.deepEqual(summary.readings, HERO_CORRECTION_LINES.slice(0, 2));
  assert.deepEqual(summary.lots, HERO_CORRECTION_LINES.slice(2, 4));
  assert.deepEqual(summary.approvals, expected.approvals);
}

test("IE-01 and IE-04 native GP-26Q4 skips imported reads and refuses a concurrent correction", async () => {
  const w = createWorld();
  await prepareAndConfigure(w);
  await createSampleFully(w);
  const baseline = await runLookBack(w);
  const records = await w.db.listRecords(SITE);
  const lot = records.find(({ record }) => record.kind === "lot" && record.data.id === "GP-26Q4")!;
  const failure = records.find(({ record }) =>
    record.kind === "calibration" && record.data.id === SAMPLES["mass-v3"].failureId,
  )!;
  const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
  const panel = await panelSnapshot(w, ext);
  const signed = await w.invokeLab("signRelease", {
    lotId: "GP-26Q4", hash: baseline.hash, revision: panel.revision,
  }, ext, SIGNER);
  assert.equal(signed.ok, true, signed.error);

  await new Database(w.sql).ensureSchema("cases");
  const corrupt = w.sql.db.prepare(
    "INSERT INTO asfound_imported_cases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (let i = 0; i < 51; i++)
    corrupt.run(SITE, PROJECT_ID, `case-${i}`, `case-${i}`, "Unrelated", "step", "", panel.revision, "{");

  let reads = 0;
  w.sql.beforeQuery = async (statement) => {
    if (statement.includes("FROM asfound_imported_cases")) {
      reads++;
      throw new Error("Unrelated imported SQL unavailable");
    }
  };
  const unavailable = await releaseValidation(w, lot.issueId!);
  w.sql.beforeQuery = undefined;
  const malformed = await releaseValidation(w, lot.issueId!);

  let correctedOnImportedRead = false;
  w.sql.beforeQuery = async (statement) => {
    if (!statement.includes("FROM asfound_imported_cases")) return;
    reads++;
    w.sql.beforeQuery = undefined;
    await importCorrectedExport(w);
    correctedOnImportedRead = true;
  };
  w.sql.db.exec("DELETE FROM asfound_imported_cases");
  const probe = await w.userTransport(`/rest/api/3/issue/${lot.issueId}/transitions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transition: { id: "31" } }),
  });
  assert.equal(correctedOnImportedRead && probe.status === 204, false,
    "the original approval must never finish a transition after the correction committed");
  assert.deepEqual({ unavailable, malformed, reads }, {
    unavailable: { result: true }, malformed: { result: true }, reads: 0,
  });

  // Replay from Held. Inject at the native validator's first containment read,
  // before the sample lease and evidence decision.
  w.issues.get(lot.issueId!)!.fields.status = { name: "Held" };
  let correctedBeforeNativeDecision = false;
  w.sql.beforeQuery = async (statement) => {
    if (!statement.includes("SELECT state_json FROM asfound_containment")) return;
    w.sql.beforeQuery = undefined;
    await importCorrectedExport(w);
    correctedBeforeNativeDecision = true;
  };
  await refusedTransition(w, lot.issueId!, NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"]);
  assert.equal(correctedBeforeNativeDecision, true);
});

describe("release lease handoff", () => {
  async function signedOriginalHold() {
    const w = createWorld();
    await prepareAndConfigure(w);
    await createSampleFully(w);
    const records = await w.db.listRecords(SITE);
    const failure = records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId);
    const lot = records.find(({ record }) => record.data.id === FIXTURE_HOLD_LOT);
    assert.ok(failure?.issueId && lot?.issueId);
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId } };
    const baseline = await panelSnapshot(w, ext);
    const signed = await w.invokeLab("signRelease", {
      lotId: FIXTURE_HOLD_LOT,
      hash: baseline.report.hash,
      revision: baseline.revision,
    }, ext, SIGNER);
    assert.equal(signed.ok, true, signed.error);
    assert.equal(w.issues.get(lot.issueId)?.fields.status.name, "Held");
    assert.deepEqual(await releaseValidation(w, lot.issueId), { result: true });
    return { w, ext, lotIssueId: lot.issueId, baseline };
  }

  for (const disconnect of [false, true]) {
    test(`refuses a correction saved after lease deletion with a ${disconnect ? "lost" : "delayed"} SQL reply`, { timeout: 15_000 }, async () => {
      const { w, ext, lotIssueId, baseline } = await signedOriginalHold();
      let notifyDeleted!: () => void;
      const deleted = new Promise<void>((resolve) => { notifyDeleted = resolve; });
      let returnReply!: () => void;
      const reply = new Promise<void>((resolve) => { returnReply = resolve; });
      w.sql.afterExecute = async (statement, parameters) => {
        const unlock = statement.startsWith("DELETE FROM asfound_leases") ||
          statement.startsWith("UPDATE asfound_leases SET expires_at = 0");
        if (!unlock || parameters[1] !== "sample") return;
        w.sql.afterExecute = undefined;
        notifyDeleted();
        await reply;
        if (disconnect) throw new Error("SQL lease deletion reply lost");
      };

      const transition = postRelease(w, lotIssueId);
      try {
        await Promise.race([
          deleted,
          transition.then(() => assert.fail("Jira replied before the lease deletion barrier")),
        ]);
        assert.equal(await w.db.leaseSecondsRemaining(SITE, "sample"), 0);
        await importCorrectedExport(w);
        const measurements = await w.db.listMeasurements(SITE);
        for (const [id, value] of MASS_V3_CORRECTIONS) {
          assert.equal(measurements.find((row) => row.id === id)?.value, value);
        }
        assert.equal(w.issues.get(lotIssueId)?.fields.status.name, "Held");
      } finally {
        returnReply();
      }
      const response = await transition;
      assert.equal(response.status, 400);
      assert.equal(w.issues.get(lotIssueId)?.fields.status.name, "Held");
      assert.equal(await w.db.leaseSecondsRemaining(SITE, "sample"), 0);
      const corrected = await panelSnapshot(w, ext);
      assert.notEqual(corrected.revision, baseline.revision);
      assert.notEqual(corrected.report.hash, baseline.report.hash);
      await refusedTransition(w, lotIssueId, NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"]);
    });
  }

  test("an interrupted Jira transition leaves Held and correction is refused on retry", async () => {
    const { w, lotIssueId } = await signedOriginalHold();
    w.setBeforeReleaseCommit(async () => false);
    assert.equal((await postRelease(w, lotIssueId)).status, 503);
    assert.equal(w.issues.get(lotIssueId)?.fields.status.name, "Held");
    assert.equal(await w.db.leaseSecondsRemaining(SITE, "sample"), 0);
    await importCorrectedExport(w);
    await refusedTransition(w, lotIssueId, NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"]);
  });

  test("a failed expiry write releases the validator's lease for a clean retry", async () => {
    const { w, lotIssueId } = await signedOriginalHold();
    w.sql.beforeExecute = (statement) => {
      if (!statement.startsWith("UPDATE asfound_leases SET expires_at = 0")) return;
      w.sql.beforeExecute = undefined;
      throw new Error("SQL lease expiry failed before writing");
    };
    assert.equal((await postRelease(w, lotIssueId)).status, 400);
    assert.equal(w.issues.get(lotIssueId)?.fields.status.name, "Held");
    assert.equal(await w.db.leaseSecondsRemaining(SITE, "sample"), 0);
    await completeTransition(w, lotIssueId);
  });

  test("a lost final ownership read refuses and leaves the next attempt usable", async () => {
    const { w, lotIssueId } = await signedOriginalHold();
    w.sql.afterExecute = (statement) => {
      if (statement.includes("AND expires_at = 0")) {
        w.sql.afterExecute = undefined;
        throw new Error("SQL ownership read reply lost");
      }
    };
    assert.equal((await postRelease(w, lotIssueId)).status, 400);
    assert.equal(w.issues.get(lotIssueId)?.fields.status.name, "Held");
    assert.equal(await w.db.leaseSecondsRemaining(SITE, "sample"), 0);
    await completeTransition(w, lotIssueId);
  });

  for (const boundary of ["after the final SQL read", "after the validator reply"]) {
    test(`the issue update guard catches a correction committed ${boundary}`, async () => {
      const { w, lotIssueId } = await signedOriginalHold();
      if (boundary === "after the final SQL read") {
        w.sql.afterExecute = async (statement) => {
          if (!statement.includes("AND expires_at = 0")) return;
          w.sql.afterExecute = undefined;
          await importCorrectedExport(w);
        };
      } else {
        w.setBeforeReleaseCommit(async () => {
          await importCorrectedExport(w);
          return true;
        });
      }
      await completeTransition(w, lotIssueId);
      assert.equal(w.sql.afterExecute, undefined, "the SQL barrier must be reached");
      await w.issueUpdated({
        issue: { id: lotIssueId, fields: { project: { id: PROJECT_ID } } },
        changelog: {
          id: "90001",
          items: [{ field: "status", from: "10002", to: "10001", toString: "Done" }],
        },
      }, { cloudId: SITE });
      assert.equal(w.issues.get(lotIssueId)?.fields.status.name, "Held");
      assert.deepEqual(await w.db.listReleaseGuards(SITE), []);
      await refusedTransition(w, lotIssueId, NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"]);
    });
  }
});

describe("seven-step judge journey integration", () => {
  test("the full walkthrough keeps every feature on one evidence identity from setup to clearing the July preview", async () => {
    const w = createWorld();
    await prepareAndConfigure(w);
    await createSampleFully(w);

    // Step 1: the sample lab and its first look-back.
    const baselineRun = await runLookBack(w);
    assert.deepEqual(baselineRun.counts, BASELINE_COUNTS);
    const records = await w.db.listRecords(SITE);
    const failure = records.find(
      (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES["mass-v3"].failureId,
    )!;
    const lotQ2 = records.find((entry) => entry.record.kind === "lot" && entry.record.data.id === "GP-26Q2")!;
    const lotQ4 = records.find((entry) => entry.record.kind === "lot" && entry.record.data.id === "GP-26Q4")!;
    assert.equal(lotQ4.record.data.id, FIXTURE_HOLD_LOT);
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
    const failureKey = failure.issueKey!;

    const boot = await w.invokeAdmin("bootstrap");
    assert.equal(boot.ok, true, boot.error);
    const generation = (boot.value!.sample as { generation: string }).generation;
    const gate = await w.invokeAdmin("installReleaseGate");
    assert.equal(gate.ok, true, gate.error);
    const verified = await w.invokeAdmin("verifyReleaseGate", {
      generation,
      projectId: PROJECT_ID,
      issueTypeId: ISSUE_TYPE_ID,
      releaseStatus: "Done",
    });
    assert.equal(verified.ok, true, verified.error);
    assert.equal((verified.value as { verified: boolean }).verified, true);

    let panel = await panelSnapshot(w, ext);
    const baseHash = panel.report.hash;
    const baseRev = panel.revision;
    assert.equal(baseHash, baselineRun.hash);
    assert.deepEqual(panel.report.counts, BASELINE_COUNTS);
    assert.equal(panel.lab.measurements.length, 71);
    assert.equal(panel.report.results.length, 65);
    assert.equal(panel.report.results.filter(flagged).length, 16);
    assert.deepEqual(customers(panel.report), ["Fictional Customer B", "Fictional Customer C"]);
    assert.deepEqual(flaggedByLot(panel.report), { "GP-26Q2": 1, "GP-26Q3": 8, "GP-26Q4": 7 });
    assert.deepEqual(panel.report.held, ["GP-26Q4"]);
    const baseQ2 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q2")!;
    const baseQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(baseQ2.held, false);
    assert.equal(baseQ2.gate, "no-hold");
    assert.equal(baseQ4.held, true);
    assert.equal(baseQ4.approved, false);
    assert.equal(baseQ4.maySign, true);
    assert.equal(baseQ4.gate, "awaiting-approval");
    assert.equal(baseQ4.fictionalHolder, true);
    assert.equal(baseQ4.hash, baseHash);
    const baseHoldGeneration = baseQ4.generation;
    assert.ok(baseHoldGeneration);

    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
    });
    assert.deepEqual(railState(panel).states, [
      "done", "current", "next", "next", "check", "next", "next", "next",
    ]);
    assert.equal(railState(panel).current, "drafted");
    assert.match(railState(panel).action!, /^Step 2 of 7: Draft Customer B's notice\. Next action: In the failed Calibration's Look-back, choose Review containment, then Draft notice on GP-26Q2\./);
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "baseline" },
      approvalState: "awaiting",
      hashMatches: true,
      scope: BASELINE_SCOPE,
      balanceValue: 100034,
    });
    assertPanelView(panel, {
      headline: BASELINE_HEADLINE,
      gate: "awaiting-approval",
      reviewScope: [SCOPE_BLANKET, SCOPE_BASELINE],
    });

    // Step 2: draft Customer B's notice on GP-26Q2.
    const drafted = await w.invokeLab("draftNotice", {
      lotId: "GP-26Q2",
      hash: baseHash,
      revision: baseRev,
    }, ext);
    assert.equal(drafted.ok, true, drafted.error);
    const noticeId = (drafted.value as { noticeIssueId: string }).noticeIssueId;
    const noticeKey = (drafted.value as { noticeIssueKey: string }).noticeIssueKey;
    assert.ok(noticeId);
    assert.ok(noticeKey);
    const noticeIssue = w.issues.get(noticeId)!;
    assert.ok(noticeIssue.fields.labels.includes(SAMPLE_LABEL));
    const noticeState = await w.db.getContainment(SITE, lotQ2.issueId!);
    assert.ok(noticeState?.notice);
    assert.equal(noticeState.notice.hash, baseHash);
    assert.equal(noticeState.notice.revision, baseRev);
    const expectedNoticeText = draftNoticeText(
      panel.report,
      "GP-26Q2",
      evidenceLinkOf(failureKey),
      panel.lab.instruments.find(({ id }) => id === panel.report.failure.instrumentId)!.unit,
    );
    assert.ok(expectedNoticeText.includes("As-found 80 mg, U 0.1 mg, k 2."));
    assert.equal(noticeState.notice.text, expectedNoticeText);
    assert.ok(!noticeState.notice.text.includes("Fictional Customer B"));
    assert.ok(!JSON.stringify(noticeIssue).includes("Fictional Customer B"));
    assert.ok(noticeState.notice.text.includes(`Look-back ${baseHash}.`));
    const noticeHash = /Look-back ([0-9a-f]{64})\./.exec(noticeState.notice.text)?.[1];
    assert.equal(noticeHash, baseHash);
    assert.ok(JSON.stringify(noticeIssue.fields.description).includes(baseHash));

    const earlyWithdrawal = await w.invokeLab("withdrawNotice", { lotId: "GP-26Q2", noticeIssueId: noticeId, hash: baseHash, revision: baseRev }, ext);
    assert.equal(earlyWithdrawal.ok, false);
    assert.equal(earlyWithdrawal.error, "This draft's shipment still needs review on the current evidence.");
    assert.ok(!noticeIssue.fields.labels.includes("asfound-notice-withdrawn"));

    panel = await panelSnapshot(w, ext);
    assert.equal(panel.report.hash, baseHash);
    assert.equal(panel.revision, baseRev);
    const draftedQ2 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q2")!;
    assert.equal(draftedQ2.noticeIssueId, noticeId);
    assert.equal(draftedQ2.noticeIssueKey, noticeKey);
    assert.equal(railState(panel).states.join(","), "done,done,current,next,check,next,next,next");
    assert.equal(railState(panel).current, "approved");
    assert.match(railState(panel).action!, /^Step 3 of 7: Approve the original hold\. Next action: In lot GP-26Q4's Containment panel, choose Approve release\.$/);
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "baseline" },
      approvalState: "awaiting",
      hashMatches: true,
      scope: BASELINE_SCOPE,
      balanceValue: 100034,
    });

    // Step 3: second-person approval of the original GP-26Q4 hold.
    const signed = await w.invokeLab("signRelease", {
      lotId: "GP-26Q4",
      hash: baseHash,
      revision: baseRev,
    }, ext, SIGNER);
    assert.equal(signed.ok, true, signed.error);
    panel = await panelSnapshot(w, ext);
    assert.equal(panel.report.hash, baseHash);
    assert.equal(panel.revision, baseRev);
    const approvedQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(approvedQ4.held, true);
    assert.equal(approvedQ4.approved, true);
    assert.equal(approvedQ4.gate, "approved");
    assert.equal(approvedQ4.fictionalHolder, true);
    assert.equal(approvedQ4.hash, baseHash);
    assert.equal(approvedQ4.generation, baseHoldGeneration);
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), { result: true });
    assert.equal(railState(panel).states.join(","), "done,done,done,current,check,next,next,next");
    assert.equal(railState(panel).current, "corrected");
    assert.match(railState(panel).action!, /^Step 4 of 7: Correct two values\. Next action: Use Edit lab, CSV import, Load corrected export, Preview import, then Import 2 measurements\.$/);
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "baseline" },
      approvalState: "current",
      hashMatches: true,
      scope: BASELINE_SCOPE,
      balanceValue: 100034,
    });
    assertPanelView(panel, {
      headline: BASELINE_HEADLINE,
      gate: "approved",
      reviewScope: [SCOPE_BLANKET, SCOPE_BASELINE],
    });

    // Step 4: import the corrected export that exchanges GP-BAL01-03 and GP-BAL01-20.
    await importCorrectedExport(w);
    const correctedRun = await runLookBack(w);
    assert.deepEqual(correctedRun.counts, BASELINE_COUNTS);
    panel = await panelSnapshot(w, ext);
    const corrHash = panel.report.hash;
    const corrRev = panel.revision;
    assert.equal(correctedRun.hash, corrHash);
    assert.notEqual(corrHash, baseHash);
    assert.notEqual(corrRev, baseRev);
    assert.deepEqual(panel.report.counts, BASELINE_COUNTS);
    assert.equal(panel.report.results.filter(flagged).length, 16);
    assert.deepEqual(customers(panel.report), ["Fictional Customer C"]);
    assert.deepEqual(flaggedByLot(panel.report), { "GP-26Q3": 8, "GP-26Q4": 8 });
    assert.deepEqual(panel.report.held, ["GP-26Q4"]);
    const corrQ2 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q2")!;
    const corrQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(corrQ2.gate, "clear");
    assert.equal(corrQ2.noticeIssueId, undefined);
    assert.equal(corrQ2.obsoleteNotice?.issueId, noticeId);
    assert.equal(corrQ2.obsoleteNotice?.mayWithdraw, true);
    assert.equal(corrQ4.held, true);
    assert.equal(corrQ4.approved, false);
    assert.equal(corrQ4.gate, "stale");
    assert.equal(corrQ4.fictionalHolder, true);
    assert.equal(corrQ4.hash, baseHash);
    assert.equal(corrQ4.generation, baseHoldGeneration);

    assert.equal(panel.containment.corrections?.length, 1);
    const correction = panel.containment.corrections![0];
    assertHeroCorrection(correction);
    assert.equal(correction.before.hash, baseHash);
    assert.equal(correction.before.revision, baseRev);
    assert.equal(correction.after.hash, corrHash);
    assert.equal(correction.after.revision, corrRev);
    assert.equal(correction.staleApprovals.length, 1);
    assert.equal(correction.staleApprovals[0].lotId, "GP-26Q4");
    assert.equal(correction.staleApprovals[0].calibrationId, SAMPLES["mass-v3"].failureId);
    assert.equal(correction.staleApprovals[0].generation, baseHoldGeneration);
    assert.equal(correction.staleApprovals[0].holder, "fictional");
    assert.equal(correction.staleApprovals[0].approver, "account");
    assert.equal(correction.staleApprovals[0].fictionalHolder, true);
    assert.equal(correction.staleApprovals[0].approvedHash, baseHash);
    assert.equal(correction.staleApprovals[0].approvedRevision, baseRev);
    assert.deepEqual(correction.notices, { drafted: [], withdrawn: [] });
    assert.equal(noticeHash, correction.before.hash);
    assert.notEqual(noticeHash, corrHash);
    assert.equal(noticeState.notice.hash, correction.before.hash);
    assert.equal(noticeState.notice.revision, correction.before.revision);
    const { summary } = decisionForCorrection(correction, panel);
    assertHeroDecision(summary, {
      headline: HERO_STALE_HEADLINE,
      renew: HERO_RENEW,
      approvals: [HERO_CORRECTION_LINES[4]],
    });

    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
    });
    await refusedTransition(w, lotQ4.issueId!, NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"]);
    assert.equal(railState(panel).states.join(","), "done,earlier,earlier,done,check,current,next,next");
    assert.equal(railState(panel).current, "refused");
    assert.match(railState(panel).action!, /^Step 5 of 7: Check release and review Customer B's notice\. Next action: Try the release transition on GP-26Q4 in Jira\. Check whether Jira refuses it and whether the lot's status changes\. In the failed Calibration's Look-back, open B's obsolete draft on GP-26Q2, then choose Withdraw draft\.$/);
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "corrected" },
      approvalState: "expired",
      hashMatches: false,
      scope: CORRECTED_SCOPE,
      balanceValue: 100015,
      recordNotices: { drafted: [], withdrawn: [] },
    });
    assertPanelView(panel, {
      headline: CORRECTED_HEADLINE,
      gate: "stale",
      reviewScope: [SCOPE_BLANKET, SCOPE_CORRECTED],
      decision: {
        headline: HERO_STALE_HEADLINE,
        renew: HERO_RENEW,
        lines: HERO_CORRECTION_LINES,
      },
    });

    // Step 5: withdraw Customer B's obsolete draft on GP-26Q2.
    const withdrawn = await w.invokeLab("withdrawNotice", {
      lotId: "GP-26Q2",
      noticeIssueId: noticeId,
      hash: corrHash,
      revision: corrRev,
    }, ext);
    assert.equal(withdrawn.ok, true, withdrawn.error);
    assert.deepEqual(withdrawn.value, { lotId: "GP-26Q2" });
    assert.ok(noticeIssue.fields.labels.includes("asfound-notice-withdrawn"));
    panel = await panelSnapshot(w, ext);
    assert.equal(panel.report.hash, corrHash);
    assert.equal(panel.revision, corrRev);
    assert.equal(panel.report.results.filter(flagged).length, 16);
    const withdrawnQ2 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q2")!;
    assert.equal(withdrawnQ2.noticeIssueId, undefined);
    assert.equal(withdrawnQ2.obsoleteNotice, undefined);
    assert.deepEqual(withdrawnQ2.withdrawals, [{
      issueId: noticeId,
      issueKey: noticeKey,
      customer: "Fictional Customer B",
      original: { calibrationIssueId: failure.issueId!, hash: baseHash, revision: baseRev },
      superseding: { calibrationIssueId: failure.issueId!, hash: corrHash, revision: corrRev },
    }]);
    const withdrawnCorrection = panel.containment.corrections![0];
    assert.equal(noticeHash, withdrawnCorrection.before.hash);
    assert.notEqual(noticeHash, panel.report.hash);
    assert.deepEqual(withdrawnCorrection.notices, {
      drafted: [],
      withdrawn: [{
        lotId: "GP-26Q2",
        issueKey: noticeKey,
        customer: "Fictional Customer B",
        original: { calibrationIssueId: failure.issueId!, hash: baseHash, revision: baseRev },
        superseding: { calibrationIssueId: failure.issueId!, hash: corrHash, revision: corrRev },
      }],
    });
    const afterWithdrawal = decisionForCorrection(withdrawnCorrection, panel).summary;
    assertHeroDecision(afterWithdrawal, {
      headline: HERO_STALE_HEADLINE,
      renew: HERO_RENEW,
      approvals: [HERO_CORRECTION_LINES[4]],
    });
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
    });
    await refusedTransition(w, lotQ4.issueId!, NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"]);
    assert.equal(railState(panel).states.join(","), "done,earlier,earlier,done,check,done,current,next");
    assert.equal(railState(panel).current, "reapproved");
    assert.match(railState(panel).action!, /^Step 6 of 7: Re-hold, approve and release\. Next action: In lot GP-26Q4's Containment panel, choose Repair hold, then Approve release\.$/);
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "corrected" },
      approvalState: "expired",
      hashMatches: false,
      scope: CORRECTED_SCOPE,
      balanceValue: 100015,
      withdrawals: {
        issueId: noticeId,
        originalHash: baseHash,
        originalRevision: baseRev,
        supersedingHash: corrHash,
        supersedingRevision: corrRev,
      },
      recordNotices: {
        drafted: [],
        withdrawn: [{
          lotId: "GP-26Q2",
          customer: "Fictional Customer B",
          issueKey: noticeKey,
          originalHash: baseHash,
          supersedingHash: corrHash,
        }],
      },
    });
    assertPanelView(panel, {
      headline: CORRECTED_HEADLINE,
      gate: "stale",
      reviewScope: [SCOPE_BLANKET, SCOPE_CORRECTED],
      decision: {
        headline: HERO_STALE_HEADLINE,
        renew: HERO_RENEW,
        lines: HERO_CORRECTION_LINES,
      },
    });

    // Step 6: repair the hold on the corrected evidence, approve again and release.
    const repaired = await w.invokeLab("holdLot", {
      lotId: "GP-26Q4",
      hash: corrHash,
      revision: corrRev,
    }, ext);
    assert.equal(repaired.ok, true, repaired.error);
    panel = await panelSnapshot(w, ext);
    assert.equal(panel.report.hash, corrHash);
    assert.equal(panel.revision, corrRev);
    const repairedQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(repairedQ4.held, true);
    assert.equal(repairedQ4.approved, false);
    assert.equal(repairedQ4.gate, "awaiting-approval");
    assert.equal(repairedQ4.fictionalHolder, true);
    assert.equal(repairedQ4.hash, corrHash);
    assert.notEqual(repairedQ4.generation, baseHoldGeneration);
    const repairedGeneration = repairedQ4.generation;
    assert.ok(repairedGeneration);
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
    });
    assert.equal(railState(panel).states.join(","), "done,earlier,earlier,done,check,done,current,next");
    assert.equal(railState(panel).current, "reapproved");
    assert.match(railState(panel).action!, /^Step 6 of 7: Re-hold, approve and release\. Next action: In lot GP-26Q4's Containment panel, choose Approve release\.$/);
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "none" },
      approvalState: "awaiting",
      hashMatches: true,
      scope: CORRECTED_SCOPE,
      balanceValue: 100015,
      withdrawals: {
        issueId: noticeId,
        originalHash: baseHash,
        originalRevision: baseRev,
        supersedingHash: corrHash,
        supersedingRevision: corrRev,
      },
      recordNotices: {
        drafted: [],
        withdrawn: [{
          lotId: "GP-26Q2",
          customer: "Fictional Customer B",
          issueKey: noticeKey,
          originalHash: baseHash,
          supersedingHash: corrHash,
        }],
      },
    });
    assertPanelView(panel, {
      headline: CORRECTED_HEADLINE,
      gate: "awaiting-approval",
      reviewScope: [SCOPE_BLANKET, SCOPE_CORRECTED],
      decision: {
        headline: HERO_STALE_HEADLINE,
        lines: HERO_CORRECTION_LINES,
      },
    });

    const resigned = await w.invokeLab("signRelease", {
      lotId: "GP-26Q4",
      hash: corrHash,
      revision: corrRev,
    }, ext, SIGNER);
    assert.equal(resigned.ok, true, resigned.error);
    panel = await panelSnapshot(w, ext);
    assert.equal(panel.report.hash, corrHash);
    assert.equal(panel.revision, corrRev);
    const releasedQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(releasedQ4.held, true);
    assert.equal(releasedQ4.approved, true);
    assert.equal(releasedQ4.gate, "approved");
    assert.equal(releasedQ4.fictionalHolder, true);
    assert.equal(releasedQ4.hash, corrHash);
    assert.equal(releasedQ4.generation, repairedGeneration);
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), { result: true });
    await completeTransition(w, lotQ4.issueId!);
    const lotExtension = { project: { id: PROJECT_ID }, issue: { id: lotQ4.issueId! } };
    const lotReply = await w.invokeLab("panelSnapshot", {}, lotExtension);
    assert.equal(lotReply.ok, true, lotReply.error);
    const lotPanel = lotReply.value as unknown as PanelData;
    assert.equal(lotPanel.lotContext?.status, "Done");
    assert.equal(lotPanel.lotContext?.sources[0]?.approval, "current");
    assert.deepEqual(lotPanel.lab.measurements, []);
    const releasedLotRail = railState(lotPanel);
    assert.equal(releasedLotRail.current, "preview", "WE-04: refreshed lot reaches Step 7");
    assert.equal(releasedLotRail.states[6], "done");
    assert.match(releasedLotRail.action!, /Open source calibration.*14 July marker/);

    const otherLot = (await w.db.listRecords(SITE)).find(({ record }) => record.data.id === "GP-26Q2");
    assert.ok(otherLot?.issueId);
    w.hiddenFromUser.add(otherLot.issueId);
    const restrictedReply = await w.invokeLab("panelSnapshot", {}, lotExtension);
    w.hiddenFromUser.delete(otherLot.issueId);
    assert.equal(restrictedReply.ok, true, restrictedReply.error);
    const restrictedLot = restrictedReply.value as unknown as PanelData;
    const restrictedSource = restrictedLot.lotContext?.sources[0];
    assert.ok(restrictedSource?.readingsUnavailable);
    assert.equal(Object.hasOwn(restrictedSource, "heroCorrectionApplied"), false);
    const restrictedRail = railState(restrictedLot);
    assert.equal(restrictedRail.states[3], "unknown");
    assert.equal(restrictedRail.states[6], "unknown");
    assert.notEqual(restrictedRail.current, "preview");

    const renewedSummary = decisionForCorrection(panel.containment.corrections![0], panel).summary;
    assertHeroDecision(renewedSummary, {
      headline: HERO_STALE_HEADLINE,
      approvals: [HERO_CORRECTION_LINES[4]],
    });
    assert.equal(railState(panel).states.join(","), "done,earlier,earlier,done,check,done,done,next");
    assert.equal(railState(panel).current, "reapproved");
    assert.match(railState(panel).action!, /^Step 6 of 7: Re-hold, approve and release\. Next action: Complete the actual Jira release transition.*Then Preview 14 July: choose the 14 July marker in Linked onset candidates\.$/);
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "none" },
      approvalState: "current",
      hashMatches: true,
      scope: CORRECTED_SCOPE,
      balanceValue: 100015,
      withdrawals: {
        issueId: noticeId,
        originalHash: baseHash,
        originalRevision: baseRev,
        supersedingHash: corrHash,
        supersedingRevision: corrRev,
      },
      recordNotices: {
        drafted: [],
        withdrawn: [{
          lotId: "GP-26Q2",
          customer: "Fictional Customer B",
          issueKey: noticeKey,
          originalHash: baseHash,
          supersedingHash: corrHash,
        }],
      },
    });
    assertPanelView(panel, {
      headline: CORRECTED_HEADLINE,
      gate: "approved",
      reviewScope: [SCOPE_BLANKET, SCOPE_CORRECTED],
      decision: {
        headline: HERO_STALE_HEADLINE,
        lines: HERO_CORRECTION_LINES,
      },
    });

    // Step 7: preview the 14 July onset, then clear the preview.
    const candidatesReply = await w.invokeLab("onsetCandidates", {}, ext, MEMBER);
    assert.equal(candidatesReply.ok, true, candidatesReply.error);
    const julyCandidate = (candidatesReply.value!.onsetCandidates as Array<{ date: string; issueKey: string; source: string }>)
      .find((entry) => entry.date === MASS_V3_JULY_ONSET);
    assert.ok(julyCandidate, "the 14 July onset candidate is linked");
    assert.equal(julyCandidate.date, "2026-07-14T09:00:00.000Z");

    const previewReply = await w.invokeLab("whatIf", {
      revision: corrRev,
      pinnedOnset: MASS_V3_JULY_ONSET,
    }, ext);
    assert.equal(previewReply.ok, true, previewReply.error);
    const preview = previewReply.value as unknown as { saved: boolean; report: LookBackReport };
    assert.equal(preview.saved, false);
    assert.equal(preview.report.pinnedOnset, MASS_V3_JULY_ONSET);
    assert.notEqual(preview.report.hash, corrHash);
    assert.deepEqual(preview.report.counts, {
      "still conforms": 54,
      "now fails": 4,
      indeterminate: 7,
      "not made worse": 0,
      "not accepted at release": 0,
    });
    assert.equal(preview.report.results.filter(flagged).length, 11);
    assert.deepEqual(reviewScope(preview.report), JULY_SCOPE);
    const afterPreviewPanel = await panelSnapshot(w, ext);
    assert.equal(afterPreviewPanel.report.hash, corrHash);
    assert.equal(afterPreviewPanel.revision, corrRev);
    assert.equal(afterPreviewPanel.report.pinnedOnset, undefined);
    assert.equal(afterPreviewPanel.report.results.filter(flagged).length, 16);
    assert.equal(railState(afterPreviewPanel).states.join(","), "done,earlier,earlier,done,check,done,done,current");
    assert.equal(railState(afterPreviewPanel).current, "preview");
    assert.match(railState(afterPreviewPanel).action!, /^Step 7 of 7: Preview 14 July\. Next action: After the Jira release, choose the 14 July marker in Linked onset candidates, then Clear preview\.$/);

    const clearedReply = await w.invokeLab("whatIf", { revision: corrRev }, ext);
    assert.equal(clearedReply.ok, true, clearedReply.error);
    const cleared = clearedReply.value as unknown as { saved: boolean; report: LookBackReport };
    assert.equal(cleared.saved, false);
    assert.equal(cleared.report.pinnedOnset, undefined);
    assert.equal(cleared.report.hash, corrHash);
    assert.deepEqual(cleared.report.counts, BASELINE_COUNTS);
    assert.equal(cleared.report.results.filter(flagged).length, 16);
    assert.deepEqual(reviewScope(cleared.report), CORRECTED_SCOPE);
    const finalPanel = await panelSnapshot(w, ext);
    assert.equal(finalPanel.report.hash, corrHash);
    assert.equal(finalPanel.report.pinnedOnset, undefined);
    assert.equal(finalPanel.report.results.filter(flagged).length, 16);
    assert.equal(railState(finalPanel).states.join(","), "done,earlier,earlier,done,check,done,done,current");
    assert.equal(railState(finalPanel).current, "preview");
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), { result: true });
    await assertAgreement(w, ext, failureKey, finalPanel, {
      reviewChanges: { kind: "none" },
      approvalState: "current",
      hashMatches: true,
      scope: CORRECTED_SCOPE,
      balanceValue: 100015,
      withdrawals: {
        issueId: noticeId,
        originalHash: baseHash,
        originalRevision: baseRev,
        supersedingHash: corrHash,
        supersedingRevision: corrRev,
      },
      recordNotices: {
        drafted: [],
        withdrawn: [{
          lotId: "GP-26Q2",
          customer: "Fictional Customer B",
          issueKey: noticeKey,
          originalHash: baseHash,
          supersedingHash: corrHash,
        }],
      },
    });

    const requested: string[] = [];
    const client: Client = {
      request: async <T,>(name: string, payload?: Record<string, unknown>) => {
        requested.push(name);
        const reply = await w.invokeLab(name, payload ?? {}, ext);
        if (!reply.ok) throw new Error(reply.error);
        return reply.value as T;
      },
      watch: async () => async () => {},
      notify: async () => {},
      openIssue: async () => {},
      openLab: async () => {},
    };
    const view = render(createElement(App, { mode: "panel", client }));
    try {
      fireEvent.click(await view.findByRole("button", { name: `Pin onset to ${julyCandidate.issueKey}` }, { timeout: 5000 }));
      const clearPreview = await view.findByRole("button", { name: "Clear preview" });
      assert.match(view.container.textContent!, /Requiring review: 16 to 11/);
      fireEvent.click(clearPreview);
      await waitFor(() => assert.ok(!view.queryByRole("button", { name: "Clear preview" })));
      assert.doesNotMatch(view.container.textContent!, /Requiring review: 16 to 11/);
      assert.ok(requested.includes("whatIf"));
      assert.ok(!requested.some((name) => ["saveMeasurements", "proposeOnset", "approveOnset"].includes(name)));
    } finally {
      cleanup();
    }
  });

  test("an actual early release stays Done when the correction makes its approval stale", async () => {
    const w = createWorld();
    await prepareAndConfigure(w);
    await createSampleFully(w);
    await runLookBack(w);

    const gate = await w.invokeAdmin("installReleaseGate");
    assert.equal(gate.ok, true, gate.error);
    const records = await w.db.listRecords(SITE);
    const failure = records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId);
    const lot = records.find(({ record }) => record.data.id === FIXTURE_HOLD_LOT);
    assert.ok(failure?.issueId && lot?.issueId);
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId } };
    const original = await panelSnapshot(w, ext);
    const evidence = { revision: original.revision, hash: original.report.hash };
    const draft = await w.invokeLab("draftNotice", { ...evidence, lotId: "GP-26Q2" }, ext);
    assert.equal(draft.ok, true, draft.error);
    const sign = await w.invokeLab("signRelease", { ...evidence, lotId: FIXTURE_HOLD_LOT }, ext, SIGNER);
    assert.equal(sign.ok, true, sign.error);
    assert.deepEqual(await releaseValidation(w, lot.issueId), { result: true });
    await completeTransition(w, lot.issueId);
    const lotExtension = { project: { id: PROJECT_ID }, issue: { id: lot.issueId } };
    const originalLot = await w.invokeLab("panelSnapshot", {}, lotExtension);
    assert.equal(originalLot.ok, true, originalLot.error);
    const originalPanel = originalLot.value as unknown as PanelData;
    assert.equal(originalPanel.lotContext?.sources[0]?.approval, "current");
    assert.equal(originalPanel.lotContext?.sources[0]?.heroCorrectionApplied, undefined);
    const originalRail = railState(originalPanel);
    assert.notEqual(originalRail.current, "preview");
    assert.notEqual(originalRail.states[6], "done");

    const { lab } = await importCorrectedExport(w);
    const panel = await panelSnapshot(w, ext);
    assert.equal(w.issues.get(lot.issueId)!.fields.status.name, "Done");
    const q4 = panel.containment.holds.find(({ lotId }) => lotId === FIXTURE_HOLD_LOT);
    assert.equal(q4?.released, true);
    assert.equal(q4?.approved, false);
    assert.equal(q4?.gate, "stale");
    assert.equal(panel.containment.holds.find(({ lotId }) => lotId === "GP-26Q2")?.obsoleteNotice?.mayWithdraw, true);
    assert.deepEqual(await releaseValidation(w, lot.issueId), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
    });

    const rail = railState(panel);
    assert.notEqual(rail.states[6], "done");
    assert.equal(rail.states[5], "current");
    assert.notEqual(rail.current, "preview");
    assert.match(rail.action!, /Approval is stale on the current evidence.*Withdraw draft/);

    const editLab = railState(lab, "lab");
    assert.equal(editLab.states[3], "done");
    assert.match(editLab.action!, /Return to the failed calibration to check GP-26Q4's Jira status and review Customer B's notice/);
    assert.doesNotMatch(editLab.action!, /Try the release transition|it should be refused/i);
    assert.equal(editLab.states[6], "unknown");
  });

  for (const [assessment, expected] of [["untouched", "done"], ["edited", "unknown"]] as const) {
    test(`WE-11: approval of the ${assessment} calibration leaves the original approval ${expected}`, async () => {
      const w = createWorld();
      await prepareAndConfigure(w);
      await createSampleFully(w);
      await runLookBack(w);

      const records = await w.db.listRecords(SITE);
      const failure = records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId);
      assert.ok(failure?.issueId);
      const failed = failure.record;
      assert.equal(failed.kind, "calibration");
      const project = { id: PROJECT_ID };
      const ext = { project, issue: { id: failure.issueId } };
      const original = await panelSnapshot(w, ext);
      assert.equal(original.report.hash, MASS_V3_ORIGINAL_HASH);
      assert.equal(original.report.failure.asFound, 80);
      assert.equal(original.containment.holds.find(({ lotId }) => lotId === FIXTURE_HOLD_LOT)?.approved, false);

      let current = original;
      if (assessment === "edited") {
        const saved = await w.invokeLab("saveRecord", {
          revision: original.revision,
          record: { ...failed, data: { ...failed.data, asFound: 81 } },
        }, { project }, SIGNER);
        assert.equal(saved.ok, true, saved.error);
        current = await panelSnapshot(w, ext);
        assert.equal(current.report.failure.asFound, 81);
        assert.notEqual(current.report.hash, original.report.hash);
        assert.notEqual(current.revision, original.revision);
        assert.deepEqual(current.lab.measurements, original.lab.measurements);
        const held = await w.invokeLab("holdLot", {
          lotId: FIXTURE_HOLD_LOT, hash: current.report.hash, revision: current.revision,
        }, ext, MEMBER);
        assert.equal(held.ok, true, held.error);
      }

      const signed = await w.invokeLab("signRelease", {
        lotId: FIXTURE_HOLD_LOT, hash: current.report.hash, revision: current.revision,
      }, ext, SIGNER);
      assert.equal(signed.ok, true, signed.error);
      const refreshed = await panelSnapshot(w, ext);
      const hold = refreshed.containment.holds.find(({ lotId }) => lotId === FIXTURE_HOLD_LOT);
      assert.equal(hold?.gate, "approved");
      assert.equal(hold?.approved, true);
      assert.equal(hold?.hash, current.report.hash);
      assert.equal(refreshed.containment.corrections?.length ?? 0, 0);

      const client: Client = {
        request: async <T,>(name: string, payload?: Record<string, unknown>) => {
          const reply = await w.invokeLab(name, payload ?? {}, ext);
          if (!reply.ok) throw new Error(reply.error);
          return reply.value as T;
        },
        watch: async () => async () => {},
        notify: async () => {},
        openIssue: async () => {},
        openLab: async () => {},
      };
      const view = render(createElement(App, { mode: "panel", client }));
      try {
        const rendered = await waitFor(() => {
          const step = view.container.querySelector('[data-step="approved"]:not([data-state="checking"])');
          assert.ok(step);
          return step.getAttribute("data-state");
        });
        assert.deepEqual(
          [railState(refreshed).states[2], rendered],
          [expected, expected],
          "Step 3 must reflect approval of the original evidence in both the resolver reply's walkthrough and the App",
        );
      } finally {
        cleanup();
      }
    });
  }

  test("interrupted setup resumes and a correction imported before approval still needs a renewed hold and approval (WE-10)", async () => {
    const w = createWorld();
    await prepareAndConfigure(w);

    // Setup is interrupted part way, then resumed from the recorded operation.
    const first = await w.invokeAdmin("createSample", { sample: "mass-v3", projectId: PROJECT_ID });
    assert.equal(first.ok, true, first.error);
    assert.equal(first.value!.done, false);
    assert.equal(typeof first.value!.operation, "string");
    w.setFailCreateAfter(0);
    const failed = await w.invokeAdmin("createSample", { operation: first.value!.operation });
    assert.equal(failed.ok, false);
    const midBoot = await w.invokeAdmin("bootstrap");
    assert.equal(midBoot.ok, true, midBoot.error);
    const midSample = midBoot.value!.sample as { creating?: boolean; ready: boolean; operation?: string };
    assert.equal(midSample.ready, false);
    assert.equal(midSample.creating, true);
    assert.equal(typeof midSample.operation, "string");
    let resumed = await w.invokeAdmin("createSample", { operation: midSample.operation! });
    assert.equal(resumed.ok, true, resumed.error);
    while (resumed.value && !resumed.value.done && typeof resumed.value.operation === "string") {
      resumed = await w.invokeAdmin("createSample", { operation: resumed.value.operation });
      assert.equal(resumed.ok, true, resumed.error);
    }
    assert.equal(resumed.value!.done, true);
    const doneBoot = await w.invokeAdmin("bootstrap");
    assert.equal(doneBoot.ok, true, doneBoot.error);
    const doneSample = doneBoot.value!.sample as { ready: boolean; count: number };
    assert.equal(doneSample.ready, true);
    const records = await w.db.listRecords(SITE);
    const recordIds = records.map((entry) => `${entry.record.kind}:${entry.record.data.id}`);
    assert.equal(new Set(recordIds).size, recordIds.length);
    assert.equal(doneSample.count, records.length);

    const failure = records.find(
      (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES["mass-v3"].failureId,
    )!;
    const lotQ4 = records.find((entry) => entry.record.kind === "lot" && entry.record.data.id === "GP-26Q4")!;
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
    const failureKey = failure.issueKey!;

    await runLookBack(w);
    let panel = await panelSnapshot(w, ext);
    const baseHash = panel.report.hash;
    const baseRev = panel.revision;
    assert.deepEqual(panel.report.counts, BASELINE_COUNTS);
    assert.equal(panel.report.results.filter(flagged).length, 16);
    const baseQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(baseQ4.held, true);
    assert.equal(baseQ4.approved, false);
    assert.equal(baseQ4.gate, "awaiting-approval");
    assert.equal(baseQ4.fictionalHolder, true);
    assert.equal(baseQ4.hash, baseHash);
    const baseGeneration = baseQ4.generation;
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
    });
    assert.equal(railState(panel).states.join(","), "done,current,next,next,check,next,next,next");
    assert.equal(railState(panel).current, "drafted");
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "baseline" },
      approvalState: "awaiting",
      hashMatches: true,
      scope: BASELINE_SCOPE,
      balanceValue: 100034,
    });

    // The correction is imported before any approval of the original hold.
    await importCorrectedExport(w);
    const correctedRun = await runLookBack(w);
    assert.deepEqual(correctedRun.counts, BASELINE_COUNTS);
    panel = await panelSnapshot(w, ext);
    const corrHash = panel.report.hash;
    const corrRev = panel.revision;
    assert.equal(correctedRun.hash, corrHash);
    assert.notEqual(corrHash, baseHash);
    assert.equal(panel.report.results.filter(flagged).length, 16);
    assert.deepEqual(customers(panel.report), ["Fictional Customer C"]);
    assert.deepEqual(flaggedByLot(panel.report), { "GP-26Q3": 8, "GP-26Q4": 8 });
    const correctedQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(correctedQ4.held, true);
    assert.equal(correctedQ4.approved, false);
    assert.equal(correctedQ4.gate, "stale");
    assert.equal(correctedQ4.fictionalHolder, true);
    assert.equal(correctedQ4.hash, baseHash);
    assert.equal(correctedQ4.generation, baseGeneration);
    assert.equal(panel.containment.corrections?.length, 1);
    const correction = panel.containment.corrections![0];
    assertHeroCorrection(correction);
    assert.equal(correction.before.revision, baseRev);
    assert.deepEqual(correction.staleApprovals, []);
    assert.deepEqual(correction.notices, { drafted: [], withdrawn: [] });
    const { summary } = decisionForCorrection(correction, panel);
    assertHeroDecision(summary, {
      headline: NO_APPROVAL_HEADLINE,
      approvals: [],
    });
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
    });
    await refusedTransition(w, lotQ4.issueId!, NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]);
    assert.equal(railState(panel).states.join(","), "done,earlier,earlier,done,check,next,next,next");
    assert.equal(railState(panel).current, "refused");
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "corrected" },
      approvalState: "stale-hold",
      hashMatches: false,
      scope: CORRECTED_SCOPE,
      balanceValue: 100015,
      recordNotices: { drafted: [], withdrawn: [] },
    });
    assertPanelView(panel, {
      headline: CORRECTED_HEADLINE,
      gate: "stale",
      reviewScope: [SCOPE_BLANKET, SCOPE_CORRECTED],
      decision: {
        headline: NO_APPROVAL_HEADLINE,
        lines: HERO_CORRECTION_LINES.slice(0, 4),
      },
    });

    // Renew the hold on the corrected evidence, approve it, then release.
    const repaired = await w.invokeLab("holdLot", {
      lotId: "GP-26Q4",
      hash: corrHash,
      revision: corrRev,
    }, ext);
    assert.equal(repaired.ok, true, repaired.error);
    panel = await panelSnapshot(w, ext);
    const repairedQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(repairedQ4.held, true);
    assert.equal(repairedQ4.approved, false);
    assert.equal(repairedQ4.gate, "awaiting-approval");
    assert.equal(repairedQ4.fictionalHolder, true);
    assert.equal(repairedQ4.hash, corrHash);
    assert.notEqual(repairedQ4.generation, baseGeneration);
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
    });
    assert.equal(railState(panel).states.join(","), "done,earlier,earlier,done,check,next,current,next");
    assert.equal(railState(panel).current, "reapproved");
    assert.match(railState(panel).action!, /^Step 6 of 7: Re-hold, approve and release\. Next action: In lot GP-26Q4's Containment panel, choose Approve release\.$/);
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "none" },
      approvalState: "awaiting",
      hashMatches: true,
      scope: CORRECTED_SCOPE,
      balanceValue: 100015,
      recordNotices: { drafted: [], withdrawn: [] },
    });

    const signed = await w.invokeLab("signRelease", {
      lotId: "GP-26Q4",
      hash: corrHash,
      revision: corrRev,
    }, ext, SIGNER);
    assert.equal(signed.ok, true, signed.error);
    panel = await panelSnapshot(w, ext);
    const approvedQ4 = panel.containment.holds.find((hold) => hold.lotId === "GP-26Q4")!;
    assert.equal(approvedQ4.held, true);
    assert.equal(approvedQ4.approved, true);
    assert.equal(approvedQ4.gate, "approved");
    assert.equal(approvedQ4.fictionalHolder, true);
    assert.equal(approvedQ4.hash, corrHash);
    assert.deepEqual(await releaseValidation(w, lotQ4.issueId!), { result: true });
    await completeTransition(w, lotQ4.issueId!);
    assert.equal(railState(panel).states.join(","), "done,earlier,earlier,done,check,next,done,next");
    assert.equal(railState(panel).current, "reapproved");
    await assertAgreement(w, ext, failureKey, panel, {
      reviewChanges: { kind: "none" },
      approvalState: "current",
      hashMatches: true,
      scope: CORRECTED_SCOPE,
      balanceValue: 100015,
      recordNotices: { drafted: [], withdrawn: [] },
    });
    assertPanelView(panel, {
      headline: CORRECTED_HEADLINE,
      gate: "approved",
      reviewScope: [SCOPE_BLANKET, SCOPE_CORRECTED],
      decision: {
        headline: NO_APPROVAL_HEADLINE,
        lines: HERO_CORRECTION_LINES.slice(0, 4),
      },
    });

    // The lot has a current signature on the corrected evidence only.
    const lotExtension = { project: { id: PROJECT_ID }, issue: { id: lotQ4.issueId! } };
    const lotReply = await w.invokeLab("panelSnapshot", {}, lotExtension);
    assert.equal(lotReply.ok, true, lotReply.error);
    const lotPanel = lotReply.value as unknown as PanelData;
    assert.equal(lotPanel.lotContext?.status, "Done");
    assert.equal(lotPanel.lotContext?.sources[0]?.heroCorrectionApplied, true);
    assert.equal(railState(lotPanel).states[2], "earlier");

    const lotQ2 = records.find(({ record }) => record.kind === "lot" && record.data.id === "GP-26Q2");
    assert.ok(lotQ2?.issueId);
    w.hiddenFromUser.add(lotQ2.issueId);
    const restrictedReply = await w.invokeLab("panelSnapshot", {}, lotExtension);
    assert.equal(restrictedReply.ok, true, restrictedReply.error);
    const restrictedLot = restrictedReply.value as unknown as PanelData;
    assert.equal(restrictedLot.lotContext?.status, "Done");
    const restrictedSource = restrictedLot.lotContext?.sources[0];
    assert.ok(restrictedSource?.readingsUnavailable);
    assert.equal(Object.hasOwn(restrictedSource, "heroCorrectionApplied"), false);
    assert.equal(restrictedSource.approval, "current");
    assert.equal(restrictedSource.approvedSource, true);
    const restrictedRail = railState(restrictedLot);
    assert.equal(restrictedRail.states[3], "unknown");
    assert.equal(restrictedRail.states[6], "unknown");
    assert.equal(restrictedRail.states[2], "unknown", "WE-10: current approval cannot establish an original signature");
  });
});
