import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import { flagged, type LookBackReport } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { createAgentActions } from "../src/actions.ts";
import {
  ContainmentService,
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
import { readOnlyJira } from "../src/mcp.ts";
import { LabService } from "../src/service.ts";
import { SetupSelfTest } from "../src/setup.ts";
import { impactRecord } from "../ui/src/impact-record.ts";

const SITE = "site-regression";
const PROJECT_ID = "10000";
const ISSUE_TYPE_ID = "10001";
const LINK_TYPE_ID = "10002";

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

function createWorld(sampleId: "mass-v3" | "mass-v2" = "mass-v3") {
  const sql = new MemorySql();
  const db = new Database(sql);
  let nextId = 60000;
  let nextCommentId = 95000;
  let currentActor = "account-admin";
  let failCreateAfter: number | undefined;
  let createdCount = 0;

  const issues = new Map<
    string,
    JiraIssue & {
      _comments: Array<{ id: string; author: { accountId: string }; body: unknown; created: string; updated: string }>;
      _props: Map<string, unknown>;
    }
  >();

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
      const issue = {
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
        const now = "2026-11-18T10:00:00.000Z";
        const comment = { id, author: { accountId: actor }, body: body?.body, created: now, updated: now };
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
        issue.fields.status = { name: id === "21" ? "Held" : "Done" };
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
  const service = new LabService(db, appJira, SAMPLES[sampleId]);
  const containment = new ContainmentService(db, appJira, service);
  const appContext = () => ({ installation: { contexts: [{ cloudId: SITE }] } }) as never;
  const selfTest = new SetupSelfTest(db, appJira, async () => ({
    ok: true,
    message: "OK",
    installed: true,
    transitionCount: 1,
  }));
  const validateRelease = createReleaseValidator({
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
    selectable: ["mass-v3", "mass-v2"],
    prepareStorage: async () => { await db.ensureSchema("cases"); },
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
    readService: new LabService(db.readOnly(), userJira, SAMPLES[sampleId]),
    user: userJira,
    service,
    appContext,
    containment,
  });

  const agentJira = new Jira(readOnlyJira(userTransport));
  const actions = createAgentActions({
    db: db.readOnly(),
    user: agentJira,
    service: new LabService(db.readOnly(), agentJira, SAMPLES[sampleId]),
    now: () => "2026-11-18T10:00:00.000Z",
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
    actor = "account-member",
  ) => {
    currentActor = actor;
    return lab(
      { call: { functionKey: name, payload }, context: { cloudId: SITE, accountId: actor, extension } },
      { principal: { accountId: actor } },
    ) as Promise<{ ok: boolean; error?: string; value?: Record<string, unknown> }>;
  };

  return {
    db,
    issues,
    appJira,
    userTransport,
    validateRelease,
    actions,
    invokeAdmin,
    invokeLab,
    setActor: (a: string) => { currentActor = a; },
    setFailCreateAfter: (n: number) => { failCreateAfter = n; createdCount = 0; },
  };
}

async function prepareAndConfigure(
  w: ReturnType<typeof createWorld>,
  policy: "step" | "bounded" = "step",
  releaseStatus = "Done",
) {
  for (let i = 0; i < 5; i++) {
    const prep = await w.invokeAdmin("prepareStorage");
    if (prep.ok) break;
  }
  const saved = await w.invokeAdmin("saveSettings", {
    projectId: PROJECT_ID,
    issueTypeId: ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy,
    writeBack: "system",
    releaseStatus,
  });
  assert.equal(saved.ok, true, saved.error);
}

async function createSampleFully(
  w: ReturnType<typeof createWorld>,
  sample: "mass-v3" | "mass-v2" = "mass-v3",
  options: { pauseAfterEvidence?: boolean } = {},
) {
  let res = await w.invokeAdmin("createSample", {
    sample,
    projectId: PROJECT_ID,
    ...options,
  });
  assert.equal(res.ok, true, res.error);
  while (res.value && !res.value.done && typeof res.value.operation === "string") {
    res = await w.invokeAdmin("createSample", {
      operation: res.value.operation,
      ...options,
    });
    assert.equal(res.ok, true, res.error);
  }
  return res;
}

describe("release regression suite", () => {
  test("merged mass-v3 hero journey, release gate, withdrawal, July 14 preview, and saved-onset amendment", async () => {
    const w = createWorld("mass-v3");
    await prepareAndConfigure(w, "step", "Done");
    await createSampleFully(w, "mass-v3");

    const boot = await w.invokeAdmin("bootstrap");
    assert.equal(boot.ok, true);
    const generation = (boot.value!.sample as { generation: string }).generation;

    const gate = await w.invokeAdmin("installReleaseGate");
    assert.equal(gate.ok, true);
    const verified = await w.invokeAdmin("verifyReleaseGate", {
      generation,
      projectId: PROJECT_ID,
      issueTypeId: ISSUE_TYPE_ID,
      releaseStatus: "Done",
    });
    assert.equal(verified.ok, true, verified.error);
    assert.equal((verified.value as { verified: boolean }).verified, true);

    const records = await w.db.listRecords(SITE);
    const failure = records.find((r) => r.record.kind === "calibration" && r.record.data.id === SAMPLES["mass-v3"].failureId)!;
    const lotQ2 = records.find((r) => r.record.kind === "lot" && r.record.data.id === "GP-26Q2")!;
    const lotQ4 = records.find((r) => r.record.kind === "lot" && r.record.data.id === "GP-26Q4")!;
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };

    // Link a 14 July asset-tag ticket
    const tagRes = await w.userTransport("/rest/api/3/issue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fields: { project: { id: PROJECT_ID }, issuetype: { id: ISSUE_TYPE_ID }, summary: "EV-0714-TAG", duedate: "2026-07-14" },
      }),
    }).then(async (r) => JSON.parse(await r.text()) as { id: string; key: string });
    await w.userTransport("/rest/api/3/issueLink", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: { id: LINK_TYPE_ID }, inwardIssue: { id: failure.issueId! }, outwardIssue: { id: tagRes.id } }),
    });

    // 1. Baseline panel
    const basePanel = await w.invokeLab("panelSnapshot", {}, ext);
    assert.equal(basePanel.ok, true, basePanel.error);
    const baseReport = basePanel.value!.report as LookBackReport;
    const baseRev = basePanel.value!.revision as string;
    assert.equal(baseReport.results.length, 65);
    assert.deepEqual(baseReport.counts, {
      "still conforms": 49,
      "now fails": 8,
      indeterminate: 8,
      "not made worse": 0,
      "not accepted at release": 0,
    });
    assert.equal(baseReport.results.filter(flagged).length, 16);
    assert.deepEqual(baseReport.customers.map((c) => c.customer), ["Fictional Customer B", "Fictional Customer C"]);

    // 2. Draft Customer B notice on GP-26Q2
    const drafted = await w.invokeLab("draftNotice", { lotId: "GP-26Q2", hash: baseReport.hash, revision: baseRev }, ext);
    assert.equal(drafted.ok, true, drafted.error);
    const noticeId = (drafted.value as { noticeIssueId: string }).noticeIssueId;
    assert.ok(noticeId);

    // 3. Release gate refuses GP-26Q4 before approval, then permits after second-person signRelease
    const checkTransition = () =>
      w.validateRelease({
        issue: { id: lotQ4.issueId!, key: lotQ4.issueKey },
        transition: { id: "31", name: "Done", to: { id: "10001", name: "Done" } },
        context: { cloudId: SITE },
      });
    assert.equal((await checkTransition()).result, false);

    const signed1 = await w.invokeLab("signRelease", { lotId: "GP-26Q4", hash: baseReport.hash, revision: baseRev }, ext, "account-signer");
    assert.equal(signed1.ok, true, signed1.error);
    const allowed1 = await checkTransition();
    assert.equal(allowed1.result, true, allowed1.errorMessage);

    // 4. Save corrected export (GP-BAL01-03 <-> GP-BAL01-20)
    const snap = await w.invokeLab("labSnapshot");
    const rows = (snap.value!.lab as { measurements: Array<Record<string, unknown> & { id: string; value: number }> }).measurements;
    const m03 = rows.find((m) => m.id === "GP-BAL01-03")!;
    const m20 = rows.find((m) => m.id === "GP-BAL01-20")!;
    const savedAmend = await w.invokeLab("saveMeasurements", {
      revision: baseRev,
      rows: [{ ...m03, value: m20.value }, { ...m20, value: m03.value }],
    });
    assert.equal(savedAmend.ok, true, savedAmend.error);

    const amendPanel = await w.invokeLab("panelSnapshot", {}, ext);
    const amendReport = amendPanel.value!.report as LookBackReport;
    const amendRev = amendPanel.value!.revision as string;
    assert.deepEqual(amendReport.counts, baseReport.counts);
    assert.equal(amendReport.results.filter(flagged).length, 16);
    assert.deepEqual(amendReport.customers.map((c) => c.customer), ["Fictional Customer C"]);
    assert.equal(amendReport.results.filter(flagged).filter((r) => r.lot === "GP-26Q2").length, 0);
    assert.equal(amendReport.results.filter(flagged).filter((r) => r.lot === "GP-26Q4").length, 8);

    // 5. Stale approval is refused by release gate; withdraw Customer B's draft
    assert.equal((await checkTransition()).result, false);
    const withdrawn = await w.invokeLab("withdrawNotice", { lotId: "GP-26Q2", hash: amendReport.hash, noticeIssueId: noticeId, revision: amendRev }, ext);
    assert.equal(withdrawn.ok, true, withdrawn.error);
    assert.ok(w.issues.get(noticeId)!.fields.labels.includes("asfound-notice-withdrawn"));

    // 6. Repair hold on GP-26Q4, re-approve, and release succeeds
    const repaired = await w.invokeLab("holdLot", { lotId: "GP-26Q4", hash: amendReport.hash, revision: amendRev }, ext);
    assert.equal(repaired.ok, true, repaired.error);
    const signed2 = await w.invokeLab("signRelease", { lotId: "GP-26Q4", hash: amendReport.hash, revision: amendRev }, ext, "account-signer");
    assert.equal(signed2.ok, true, signed2.error);
    const allowed2 = await checkTransition();
    assert.equal(allowed2.result, true, allowed2.errorMessage);

    // 7. July 14 preview (read-only) shows 11 needing review; saved assessment remains 16
    const preview = await w.invokeLab("whatIf", { revision: amendRev, pinnedOnset: "2026-07-14T09:00:00.000Z" }, ext);
    assert.equal(preview.ok, true, preview.error);
    const previewReport = preview.value!.report as LookBackReport;
    assert.deepEqual(previewReport.counts, {
      "still conforms": 54,
      "now fails": 4,
      indeterminate: 7,
      "not made worse": 0,
      "not accepted at release": 0,
    });
    assert.equal(previewReport.results.filter(flagged).length, 11);
    const stillSaved = await w.invokeLab("panelSnapshot", {}, ext);
    assert.equal((stillSaved.value!.report as LookBackReport).results.filter(flagged).length, 16);

    // 8. Saved onset + BAL-03 amendment on fresh world
    const w2 = createWorld("mass-v3");
    await prepareAndConfigure(w2, "step", "Done");
    await createSampleFully(w2, "mass-v3");
    const r2 = await w2.db.listRecords(SITE);
    const f2 = r2.find((r) => r.record.kind === "calibration" && r.record.data.id === SAMPLES["mass-v3"].failureId)!;
    const ext2 = { project: { id: PROJECT_ID }, issue: { id: f2.issueId! } };
    const tag2 = await w2.userTransport("/rest/api/3/issue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fields: { project: { id: PROJECT_ID }, issuetype: { id: ISSUE_TYPE_ID }, summary: "EV-0714-TAG", duedate: "2026-07-14" },
      }),
    }).then(async (r) => JSON.parse(await r.text()) as { id: string; key: string });
    await w2.userTransport("/rest/api/3/issueLink", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: { id: LINK_TYPE_ID }, inwardIssue: { id: f2.issueId! }, outwardIssue: { id: tag2.id } }),
    });
    const p2Start = await w2.invokeLab("panelSnapshot", {}, ext2);
    const rev2 = p2Start.value!.revision as string;
    const candidatesRes = await w2.invokeLab("onsetCandidates", {}, ext2);
    assert.equal(candidatesRes.ok, true, candidatesRes.error);
    const candidate = (candidatesRes.value!.onsetCandidates as Array<{ issueKey: string; date: string; fingerprint?: string }>).find(
      (e) => e.date === "2026-07-14T09:00:00.000Z" && typeof e.fingerprint === "string",
    )!;
    assert.ok(candidate, "an onset candidate with fingerprint is present");
    const proposed = await w2.invokeLab("proposeOnset", {
      revision: rev2,
      issueKey: candidate.issueKey,
      rationale: "Audit date",
      fingerprint: candidate.fingerprint!,
    }, ext2, "account-member");
    assert.equal(proposed.ok, true, proposed.error);
    const onsetGen = (proposed.value as { proposal: { generation: string } }).proposal.generation;
    const approved = await w2.invokeLab("approveOnset", { revision: rev2, generation: onsetGen }, ext2, "account-signer");
    assert.equal(approved.ok, true, approved.error);
    const p2Saved = await w2.invokeLab("panelSnapshot", {}, ext2);
    assert.equal((p2Saved.value!.report as LookBackReport).results.filter(flagged).length, 11);
    const snap2 = await w2.invokeLab("labSnapshot");
    const rows2 = (snap2.value!.lab as { measurements: Array<Record<string, unknown> & { id: string; value: number }> }).measurements;
    const b03 = rows2.find((m) => m.id === "GP-BAL03-03")!;
    const b06 = rows2.find((m) => m.id === "GP-BAL03-06")!;
    const amend2 = await w2.invokeLab("saveMeasurements", {
      revision: p2Saved.value!.revision as string,
      rows: [{ ...b03, value: b06.value }, { ...b06, value: b03.value }],
    });
    assert.equal(amend2.ok, true, amend2.error);
    const p2Final = (await w2.invokeLab("panelSnapshot", {}, ext2)).value!.report as LookBackReport;
    assert.equal(p2Final.results.filter(flagged).length, 11);
    assert.equal(p2Final.results.filter(flagged).filter((r) => r.lot === "GP-26Q3").length, 4);
    assert.equal(p2Final.results.filter(flagged).filter((r) => r.lot === "GP-26Q4").length, 7);
    assert.ok(lotQ2.issueId);
  });

  test("reset requires typed confirmation, retires mapped Jira items, and allows clean re-create", async () => {
    const w = createWorld("mass-v3");
    await prepareAndConfigure(w, "step", "Done");
    await createSampleFully(w, "mass-v3");
    const boot = await w.invokeAdmin("bootstrap");
    const generation = (boot.value!.sample as { generation: string }).generation;
    assert.ok(w.issues.size > 0);

    const badReset = await w.invokeAdmin("resetSample", { confirmation: "nope", generation });
    assert.equal(badReset.ok, false);

    let reset = await w.invokeAdmin("resetSample", { confirmation: "RESET", generation });
    assert.equal(reset.ok, true, reset.error);
    while (reset.value && !reset.value.done && typeof reset.value.operation === "string") {
      reset = await w.invokeAdmin("resetSample", { operation: reset.value.operation });
      assert.equal(reset.ok, true, reset.error);
    }

    assert.equal(w.issues.size, 0, "all mapped sample Jira issues deleted");
    assert.equal((await w.db.listRecords(SITE)).length, 0);
    const afterBoot = await w.invokeAdmin("bootstrap");
    assert.equal((afterBoot.value!.sample as { ready: boolean; count: number }).ready, false);
    assert.equal((afterBoot.value!.sample as { count: number }).count, 0);

    await createSampleFully(w, "mass-v3");
    const recreatedBoot = await w.invokeAdmin("bootstrap");
    assert.equal((recreatedBoot.value!.sample as { ready: boolean }).ready, true);
  });

  test("upgrade from a populated older mass-v2 install preserves sample identity, legacy status, and evidence", async () => {
    const w = createWorld("mass-v2");
    await prepareAndConfigure(w, "bounded", "Released");
    await createSampleFully(w, "mass-v2");

    const boot = await w.invokeAdmin("bootstrap");
    assert.equal(boot.ok, true, boot.error);
    assert.equal((boot.value!.sample as { id: string; ready: boolean }).id, "mass-v2");
    assert.equal((boot.value!.sample as { ready: boolean }).ready, true);
    assert.equal((boot.value!.settings as { releaseStatus: string; policy: string }).releaseStatus, "Released");

    const snap = await w.invokeLab("labSnapshot");
    assert.equal(snap.ok, true, snap.error);
    assert.equal((snap.value!.lab as { measurements: unknown[] }).measurements.length, SAMPLES["mass-v2"].lab().measurements.length);
  });

  test("interrupted setup resumes cleanly without duplicate mapped issues or events", async () => {
    const w = createWorld("mass-v3");
    await prepareAndConfigure(w, "step", "Done");
    const first = await w.invokeAdmin("createSample", { sample: "mass-v3", projectId: PROJECT_ID });
    assert.equal(first.ok, true, first.error);
    assert.equal(first.value?.done, false);
    w.setFailCreateAfter(0);
    const failed = await w.invokeAdmin("createSample", { operation: first.value!.operation });
    assert.equal(failed.ok, false);

    const midBoot = await w.invokeAdmin("bootstrap");
    assert.equal(midBoot.ok, true);
    const sampleState = midBoot.value!.sample as { creating?: boolean; ready: boolean; operation?: string };
    assert.equal(sampleState.ready, false);
    assert.equal(sampleState.creating, true);
    assert.ok(sampleState.operation);

    let resumed = await w.invokeAdmin("createSample", { operation: sampleState.operation });
    assert.equal(resumed.ok, true, resumed.error);
    while (resumed.value && !resumed.value.done && typeof resumed.value.operation === "string") {
      resumed = await w.invokeAdmin("createSample", { operation: resumed.value.operation });
      assert.equal(resumed.ok, true, resumed.error);
    }

    const doneBoot = await w.invokeAdmin("bootstrap");
    assert.equal((doneBoot.value!.sample as { ready: boolean }).ready, true);
    const records = await w.db.listRecords(SITE);
    const recordIds = records.map((r) => `${r.record.kind}:${r.record.data.id}`);
    assert.equal(new Set(recordIds).size, recordIds.length, "no duplicate mapped records after resume");
  });

  test("evidence consistency across panel, impact record, Rovo actions, and docs/numbers.md", async () => {
    const w = createWorld("mass-v3");
    await prepareAndConfigure(w, "step", "Done");
    await createSampleFully(w, "mass-v3");

    const records = await w.db.listRecords(SITE);
    const failure = records.find((r) => r.record.kind === "calibration" && r.record.data.id === SAMPLES["mass-v3"].failureId)!;
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
    const panel = await w.invokeLab("panelSnapshot", {}, ext);
    assert.equal(panel.ok, true, panel.error);
    const report = panel.value!.report as LookBackReport;

    w.setActor("account-member");
    const rovoRun = (await w.actions("run_lookback", { issueId: failure.issueKey! }, SITE)) as {
      continuationHash: string;
      report: LookBackReport;
    };
    const rovoSuspects = (await w.actions("list_suspect_results", { issueId: failure.issueKey! }, SITE)) as {
      total: number;
      results: LookBackReport["results"];
    };
    const rovoExplain = (await w.actions("explain_verdict", {
      issueId: failure.issueKey!,
      hash: rovoRun.continuationHash,
      measurementId: "GP-BAL01-03",
    }, SITE)) as { results: LookBackReport["results"] };
    const rovoFit = (await w.actions("check_fit_for_use", {
      instrumentId: "BAL-01",
      at: "2026-11-18T10:00:00.000Z",
    }, SITE)) as { refused: boolean };

    assert.equal(rovoRun.report.hash, report.hash);
    assert.deepEqual(rovoRun.report.counts, report.counts);
    assert.deepEqual(rovoRun.report.customers, report.customers);
    assert.equal(rovoSuspects.total, report.results.filter(flagged).length);
    assert.equal(rovoExplain.results[0]?.measurementId, "GP-BAL01-03");
    assert.equal(
      rovoExplain.results[0]?.models.step.verdict,
      report.results.find((r) => r.measurementId === "GP-BAL01-03")?.models.step.verdict,
    );
    assert.equal(rovoFit.refused, true);

    const impact = impactRecord(report, "mg", [], []);
    assert.equal(impact.report.hash, report.hash);
    assert.equal(impact.report.results.filter(flagged).length, report.results.filter(flagged).length);
    assert.deepEqual(impact.report.customers, report.customers);

    const numbersDoc = readFileSync(new URL("../../../../docs/numbers.md", import.meta.url), "utf8");
    assert.ok(numbersDoc.includes(report.hash), "baseline panel/rovo/impact hash matches docs/numbers.md");
  });
});
