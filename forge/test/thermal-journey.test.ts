import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ForgeSQLAPIError } from "@forge/sql";
import { flagged } from "../../shared/engine.ts";
import {
  DEFAULT_SAMPLE_ID,
  OPTIONAL_SAMPLES,
  SAMPLES,
  SELECTABLE_SAMPLES,
  type SampleId,
} from "../../shared/sample-lab.ts";
import {
  ContainmentService,
  FIXTURE_HOLD_LOT,
  NATIVE_RELEASE_REFUSAL_MESSAGES,
  type ContainmentView,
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
  workflowInput,
} from "../src/index.ts";
import { Jira, type JiraIssue, type JiraTransport } from "../src/jira.ts";
import { LabService, sampleOf, type PanelView } from "../src/service.ts";
import { WorkflowSetup, type WorkflowSetupResult } from "../src/workflow.ts";

const SITE = "site-thermal-journey";
const PROJECT_ID = "10000";
const ISSUE_TYPE_ID = "10001";
const LINK_TYPE_ID = "10002";
const MEMBER = "account-member";
const SIGNER = "account-signer";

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

type FakeIssue = JiraIssue & {
  _comments: Array<{ id: string; author: { accountId: string }; body: unknown; created: string; updated: string }>;
  _props: Map<string, unknown>;
};

interface WorldOptions {
  selectable?: readonly SampleId[];
  optional?: readonly SampleId[];
}

const thermalEnabledWorld: WorldOptions = {
  selectable: ["mass-v3", "mass-v2", "thermal"],
  optional: ["mass-v2", "thermal"],
};

function createWorld({
  selectable = SELECTABLE_SAMPLES,
  optional,
}: WorldOptions = {}) {
  const sql = new MemorySql();
  const db = new Database(sql);
  const issues = new Map<string, FakeIssue>();
  let nextId = 60000;
  let nextCommentId = 95000;
  let currentActor = "account-admin";
  let validateRelease: ReturnType<typeof createReleaseValidator>;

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
          status: { id: "10003", name: "Open" },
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
      if (!issue) return json(404, { errorMessages: ["Not found"] });
      if (method === "GET") {
        const properties: Record<string, unknown> = {};
        for (const [k, v] of issue._props) properties[k] = v;
        return json(200, { id: issue.id, key: issue.key, fields: { ...issue.fields, issuetype: { id: ISSUE_TYPE_ID } }, properties });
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
        const comment = { id, author: { accountId: actor }, body: body?.body, created: "2026-11-18T10:00:00.000Z", updated: "2026-11-18T10:00:00.000Z" };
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
        issue.fields.status = id === "21" ? { id: "10002", name: "Held" } : { id: "10001", name: "Done" };
        return json(204, undefined);
      }
    }

    const statusMatch = /^\/rest\/api\/3\/status\/(\d+)$/.exec(path);
    if (statusMatch) {
      return json(200, { id: statusMatch[1], name: "Done" });
    }

    return json(404, { errorMessages: [`Unhandled ${method} ${path}`] });
  };

  const userTransport = makeTransport(false);
  const appJira = new Jira(makeTransport(true));
  const userJira = new Jira(userTransport);
  const service = new LabService(db, appJira, undefined, optional);
  const containment = new ContainmentService(db, appJira, service);
  const appContext = () => ({
    installation: { contexts: [{ cloudId: SITE }] },
    appAri: { appId: "fixture-app" },
    environmentAri: { environmentId: "fixture-environment" },
  }) as never;
  const workflows = new WorkflowSetup(userTransport);
  const installed: WorkflowSetupResult = {
    installed: true,
    message: "Installed",
    transitionCount: 1,
    releaseStatusIds: ["10001"],
    coverage: { id: "fixture-coverage", transitions: [{ id: "31", statusId: "10001" }] },
  };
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
    selectable,
    prepareStorage: async () => { await db.ensureSchema("cases"); },
    preflightWorkflow: async () => ({ compatible: true, message: "Workflow is ready." }),
    installGate: async () => installed,
    verifyGate: (site, access, target) =>
      containment.verifyWorkflowProtection(
        site,
        target,
        access,
        async () => installed,
        (settings, issueId, coverage, beforePost) =>
          workflows.observeReleaseRefusal(
            workflowInput(settings, appContext()), issueId, coverage, beforePost,
          ),
      ),
    selfTest: async () => ({
      ok: true,
      sampleReady: true,
      checks: [],
      reference: { name: "Reference arithmetic", ok: true, message: "OK" },
      optional: [],
    }),
  });

  const lab = createLabResolver({
    db,
    readDb: db.readOnly(),
    readService: new LabService(db.readOnly(), userJira, undefined, optional),
    user: userJira,
    service,
    appContext,
    containment,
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
    appJira,
    service,
    userTransport,
    validateRelease,
    invokeAdmin,
    invokeLab,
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

async function createSampleFully(w: World, sample: "mass-v3" | "thermal") {
  let res = await w.invokeAdmin("createSample", { sample, projectId: PROJECT_ID });
  assert.equal(res.ok, true, res.error);
  while (res.value && !res.value.done && typeof res.value.operation === "string") {
    res = await w.invokeAdmin("createSample", { operation: res.value.operation });
    assert.equal(res.ok, true, res.error);
  }
  assert.equal(res.value!.done, true, res.error);
}

async function resetSampleFully(w: World) {
  const bootstrap = await w.invokeAdmin("bootstrap");
  assert.equal(bootstrap.ok, true, bootstrap.error);
  const generation = (bootstrap.value!.sample as { generation: string }).generation;
  let res = await w.invokeAdmin("resetSample", { confirmation: "RESET", generation });
  assert.equal(res.ok, true, res.error);
  while (res.value && !res.value.done && typeof res.value.operation === "string") {
    res = await w.invokeAdmin("resetSample", { operation: res.value.operation });
    assert.equal(res.ok, true, res.error);
  }
  assert.equal(res.value!.done, true, res.error);
}

async function runLookBack(w: World) {
  const reply = await w.invokeAdmin("runLookBack");
  assert.equal(reply.ok, true, reply.error);
  return reply.value as {
    hash: string;
    counts: Record<string, number>;
    policy: string;
  };
}

type ThermalPanel = PanelView & { containment: ContainmentView };

async function panelSnapshot(w: World, ext: Record<string, unknown>, actor = MEMBER) {
  const reply = await w.invokeLab("panelSnapshot", {}, ext, actor);
  assert.equal(reply.ok, true, reply.error);
  const value = reply.value as unknown as ThermalPanel;
  assert.ok(value.report, "the panel has a saved-policy report");
  return value;
}

function flaggedByLot(report: NonNullable<PanelView["report"]>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of report.results) {
    if (!flagged(row)) continue;
    counts[row.lot] = (counts[row.lot] ?? 0) + 1;
  }
  return counts;
}

function releaseFor(w: World, lotIssueId: string) {
  return w.validateRelease({
    issue: { id: lotIssueId, key: w.issues.get(lotIssueId)!.key },
    transition: { id: "31", name: "Done", to: { id: "10001", name: "Done" } },
    context: { cloudId: SITE },
  });
}

function assertResetClean(w: World) {
  assert.equal(w.issues.size, 0, "every sample and event work item is deleted");
  for (const name of [
    "asfound_records",
    "asfound_measurements",
    "asfound_checks",
    "asfound_runs",
    "asfound_results",
    "asfound_sample_events",
  ]) {
    const exists = w.sql.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name);
    if (!exists) continue;
    const row = w.sql.db.prepare(`SELECT COUNT(*) AS count FROM ${name} WHERE site_id = ?`).get(SITE) as { count: number };
    assert.equal(Number(row.count), 0, `${name} has rows for the reset site`);
  }
  const containment = w.sql.db
    .prepare("SELECT COUNT(*) AS count FROM asfound_containment WHERE site_id = ? AND lot_issue_id NOT LIKE 'release-guard:%'")
    .get(SITE) as { count: number };
  assert.equal(Number(containment.count), 0, "asfound_containment has lot rows for the reset site");
}

function eventLedgerRows(w: World): number {
  const exists = w.sql.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'asfound_sample_events'")
    .get();
  if (!exists) return 0;
  const row = w.sql.db
    .prepare("SELECT COUNT(*) AS count FROM asfound_sample_events WHERE site_id = ?")
    .get(SITE) as { count: number };
  return Number(row.count);
}

const referenceDirectory = new URL("../../../../docs/validation/", import.meta.url);
const generate = fileURLToPath(new URL("reference/generate.mjs", referenceDirectory));
const thermalReference = JSON.parse(
  execFileSync(process.execPath, [generate, "--thermal-json"], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  }),
) as {
  results: {
    baseline: { counts: Record<string, number>; flagged: string[]; byLot: Record<string, number> };
    deviationPinned: { counts: Record<string, number>; flagged: string[]; byLot: Record<string, number> };
  };
};

test("a human-hold journey on the thermal sample passes through the same release gate", async () => {
  const w = createWorld(thermalEnabledWorld);
  await prepareAndConfigure(w);
  await createSampleFully(w, "thermal");

  const expected = thermalReference.results.baseline;
  const baselineRun = await runLookBack(w);
  assert.deepEqual(baselineRun.counts, {
    "still conforms": expected.counts.conform,
    "now fails": expected.counts.fail,
    indeterminate: expected.counts.indeterminate,
    "not made worse": expected.counts["not made worse"],
    "not accepted at release": expected.counts["not accepted at release"],
  });
  assert.deepEqual(baselineRun.counts, {
    "still conforms": 21,
    "now fails": 4,
    indeterminate: 0,
    "not made worse": 0,
    "not accepted at release": 0,
  });

  const records = await w.db.listRecords(SITE);
  assert.equal(sampleOf(records), SAMPLES.thermal);
  const failure = records.find(
    (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES.thermal.failureId,
  );
  assert.ok(failure?.record.kind === "calibration");
  const lot = (id: string) => {
    const entry = records.find((row) => row.record.kind === "lot" && row.record.data.id === id);
    assert.ok(entry?.issueId, id);
    return entry;
  };
  const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };

  let panel = await panelSnapshot(w, ext);
  const baseHash = panel.report!.hash;
  const baseRev = panel.revision;
  assert.equal(baseHash, baselineRun.hash);
  assert.equal(panel.report!.results.length, 25);
  assert.equal(panel.report!.results.filter(flagged).length, expected.flagged.length);
  assert.deepEqual(panel.report!.results.filter(flagged).map((row) => row.measurementId).sort(), expected.flagged);
  for (const [lotId, count] of Object.entries(expected.byLot)) {
    assert.equal(flaggedByLot(panel.report!)[lotId] ?? 0, count, lotId);
  }
  assert.deepEqual(flaggedByLot(panel.report!), {
    "ST-2608": 2, "ST-2609": 1, "ST-2610": 1,
  });
  assert.deepEqual(panel.report!.customers.map((row) => row.customer), [
    "Fictional Customer A", "Fictional Customer B",
  ]);
  assert.deepEqual(panel.report!.held, ["ST-2610"]);
  assert.equal(panel.containment.holds.some((hold) => hold.fictionalHolder), false);
  for (const id of ["ST-2608", "ST-2609", "ST-2610"]) {
    const view = panel.containment.holds.find((hold) => hold.lotId === id);
    assert.equal(view?.held, false, id);
    assert.equal(view?.approved, false, id);
    assert.equal(view?.gate, "no-hold", id);
  }
  assert.equal(panel.containment.holds.find((hold) => hold.lotId === "ST-2606")?.gate, "clear");

  // The same gate allows a clear lot and refuses the flagged, unheld lot.
  assert.deepEqual(await releaseFor(w, lot("ST-2606").issueId!), { result: true });
  assert.deepEqual(await releaseFor(w, lot("ST-2610").issueId!), {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
  });

  // A judge holds the flagged lot themselves; there is no fictional technician hold.
  const held = await w.invokeLab("holdLot", {
    lotId: "ST-2610",
    hash: baseHash,
    revision: baseRev,
  }, ext, MEMBER);
  assert.equal(held.ok, true, held.error);
  panel = await panelSnapshot(w, ext);
  const awaiting = panel.containment.holds.find((hold) => hold.lotId === "ST-2610")!;
  assert.equal(awaiting.held, true);
  assert.equal(awaiting.approved, false);
  assert.equal(awaiting.gate, "awaiting-approval");
  assert.equal(awaiting.fictionalHolder, false);
  assert.equal(awaiting.hash, baseHash);
  assert.ok(awaiting.generation);
  assert.equal(awaiting.maySign, false);
  assert.match(awaiting.reason ?? "", /placed this hold/);
  assert.equal((await panelSnapshot(w, ext, SIGNER)).containment.holds
    .find((hold) => hold.lotId === "ST-2610")?.maySign, true);
  assert.deepEqual(await releaseFor(w, lot("ST-2610").issueId!), {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
  });

  // The holder cannot approve their own hold.
  const selfApproval = await w.invokeLab("signRelease", {
    lotId: "ST-2610",
    hash: baseHash,
    revision: baseRev,
  }, ext, MEMBER);
  assert.equal(selfApproval.ok, false);
  assert.match(selfApproval.error ?? "", /different person/i);
  panel = await panelSnapshot(w, ext);
  assert.equal(panel.containment.holds.find((hold) => hold.lotId === "ST-2610")?.approved, false);
  assert.equal(panel.containment.holds.find((hold) => hold.lotId === "ST-2610")?.gate, "awaiting-approval");
  assert.deepEqual(await releaseFor(w, lot("ST-2610").issueId!), {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
  });

  // A second account approves the hold; the gate now permits the release.
  const signed = await w.invokeLab("signRelease", {
    lotId: "ST-2610",
    hash: baseHash,
    revision: baseRev,
  }, ext, SIGNER);
  assert.equal(signed.ok, true, signed.error);
  panel = await panelSnapshot(w, ext);
  assert.equal(panel.report!.hash, baseHash);
  const approved = panel.containment.holds.find((hold) => hold.lotId === "ST-2610")!;
  assert.equal(approved.held, true);
  assert.equal(approved.approved, true);
  assert.equal(approved.gate, "approved");
  assert.equal(approved.fictionalHolder, false);
  assert.equal(approved.hash, baseHash);
  assert.deepEqual(await releaseFor(w, lot("ST-2610").issueId!), { result: true });

  const lotIssueId = lot("ST-2610").issueId!;
  const transition = await w.userTransport(`/rest/api/3/issue/${lotIssueId}/transitions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transition: { id: "31" } }),
  });
  assert.equal(transition.status, 204);
  assert.equal(w.issues.get(lotIssueId)!.fields.status.name, "Done");
});

test("Reset switches between mass-v3 and thermal in both directions with no orphaned mappings or events", async () => {
  const w = createWorld(thermalEnabledWorld);
  await prepareAndConfigure(w);

  await createSampleFully(w, "mass-v3");
  assert.equal(sampleOf(await w.db.listRecords(SITE)), SAMPLES["mass-v3"]);
  assert.deepEqual((await runLookBack(w)).counts, {
    "still conforms": 49,
    "now fails": 8,
    indeterminate: 8,
    "not made worse": 0,
    "not accepted at release": 0,
  });
  await resetSampleFully(w);
  assertResetClean(w);

  await createSampleFully(w, "thermal");
  assert.equal(sampleOf(await w.db.listRecords(SITE)), SAMPLES.thermal);
  assert.ok(eventLedgerRows(w) > 0, "thermal Create records its linked events in the SQL ledger");
  assert.deepEqual((await runLookBack(w)).counts, {
    "still conforms": 21,
    "now fails": 4,
    indeterminate: 0,
    "not made worse": 0,
    "not accepted at release": 0,
  });
  await resetSampleFully(w);
  assertResetClean(w);

  const settings = await w.db.getSettings(SITE);
  assert.ok(settings);
  const preflight = await w.invokeAdmin("preflightWorkflow", settings);
  assert.equal(preflight.value?.compatible, true, preflight.error);
  await createSampleFully(w, "mass-v3");
  assert.equal(sampleOf(await w.db.listRecords(SITE)), SAMPLES["mass-v3"]);
  assert.deepEqual((await runLookBack(w)).counts, {
    "still conforms": 49,
    "now fails": 8,
    indeterminate: 8,
    "not made worse": 0,
    "not accepted at release": 0,
  });
  const heldLot = (await w.db.listRecords(SITE)).find(
    ({ record }) => record.kind === "lot" && record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(heldLot?.issueId);
  const before = w.issues.get(heldLot.issueId)!.fields.status;
  assert.equal(before.name, "Held");
  const installation = await w.invokeAdmin("installReleaseGate");
  assert.equal(installation.value?.installed, true, installation.error);
  const bootstrap = await w.invokeAdmin("bootstrap");
  assert.equal(bootstrap.ok, true, bootstrap.error);
  const generation = (bootstrap.value!.sample as { generation: string }).generation;
  const verification = await w.invokeAdmin("verifyReleaseGate", {
    generation, projectId: PROJECT_ID, issueTypeId: ISSUE_TYPE_ID, releaseStatus: "Done",
  });
  assert.equal(verification.value?.verified, true, JSON.stringify(verification));
  assert.match(String(verification.value?.message), /refused "Done".*status stayed "Held"/);
  assert.deepEqual(w.issues.get(heldLot.issueId)!.fields.status, before);
});

const thermalEnabled = OPTIONAL_SAMPLES.includes("thermal");
test(`production sample lists govern thermal Create (${thermalEnabled ? "on" : "off"})`, async () => {
  assert.deepEqual(OPTIONAL_SAMPLES, thermalEnabled ? ["mass-v2", "thermal"] : ["mass-v2"]);
  assert.deepEqual(SELECTABLE_SAMPLES, [DEFAULT_SAMPLE_ID, ...OPTIONAL_SAMPLES]);
  assert.equal(SAMPLES.thermal.name, "Sterilisation temperature chain (fictional)");

  const w = createWorld();
  await prepareAndConfigure(w);
  const bootstrap = await w.invokeAdmin("bootstrap");
  assert.equal(bootstrap.ok, true, bootstrap.error);
  assert.deepEqual(
    bootstrap.value!.samples,
    SELECTABLE_SAMPLES.map((id) => ({ id, name: SAMPLES[id].name })),
  );
  assert.equal(bootstrap.value!.defaultSample, "mass-v3");
  if (thermalEnabled) {
    await createSampleFully(w, "thermal");
  } else {
    assert.deepEqual(
      await w.invokeAdmin("createSample", { sample: "thermal", projectId: PROJECT_ID }),
      { ok: false, error: "Choose a listed sample." },
    );
    await assert.rejects(
      w.service.createSample(SITE, SAMPLES.thermal),
      /no longer available for Create/,
    );
    assert.equal(w.issues.size, 0);
    assert.deepEqual(await w.db.listRecords(SITE), []);

    // Provision an existing thermal site, then use the real off configuration to read and reset it.
    const previous = new LabService(w.db, w.appJira, SAMPLES.thermal);
    let progress = await previous.createSample(SITE);
    while (!progress.done) {
      progress = await previous.createSample(SITE, undefined, { operation: progress.operation });
    }
  }

  assert.equal(sampleOf(await w.db.listRecords(SITE)), SAMPLES.thermal);
  const { counts } = await runLookBack(w);
  assert.deepEqual([counts["still conforms"], counts["now fails"], counts.indeterminate], [21, 4, 0]);
  await resetSampleFully(w);
  assertResetClean(w);
});
