import assert from "node:assert/strict";

const FIXED_UNEXPECTED =
  "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.";
import { createHash, randomUUID } from "node:crypto";
import { availableParallelism } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { ForgeSQLAPIError } from "@forge/sql";
import {
  CALCULATION_SEMANTICS_VERSION,
  canonical,
  flagged,
  type LookBackReport,
  type Measurement,
} from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import {
  ContainmentService,
  evidenceLinkOf,
  FIXTURE_HOLD_LOT,
  FIXTURE_HOLDER,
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
import { evidenceHash, type AdfNode } from "../src/evidence-comment.ts";
import {
  createAdminResolver,
  createLabResolver,
  createReleaseValidator,
} from "../src/index.ts";
import {
  Jira,
  JiraError,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraResponse,
  type JiraTransport,
} from "../src/jira.ts";
import {
  RELEASE_REVIEW_LABEL,
  sweepReleasedLots,
} from "../src/release-sweep.ts";
import { onsetKey } from "../src/onset-key.ts";
import {
  LEGACY_RELEASE_STATUS,
  SETTINGS_CHANGED,
  parseRecord,
  type LabRecord,
  type SiteSettings,
} from "../src/records.ts";
import {
  LabService,
  sampleRecords,
  settingsVersion,
  type LabSnapshot,
} from "../src/service.ts";
import { SetupSelfTest } from "../src/setup.ts";
import { WorkflowSetup, type WorkflowSetupInput } from "../src/workflow.ts";
import {
  DEFAULT_FUZZ_SEED,
  DIRECTED_BASE_OFFSET,
  DIRECTED_VARIANTS,
  isDirectedOffset,
  requestedOffsets,
  rngFor,
} from "./recovery-fuzz-seed.ts";

const SAMPLE = SAMPLES["mass-v3"];
const FAILURE_ID = SAMPLE.failureId;
const SITE = "site-recovery-fuzz";
const PROJECT_ID = "10000";
const ISSUE_TYPE_ID = "10001";
const LINK_TYPE_ID = "10002";
const APP_ID = "app-a";
const ENV_ID = "env-a";
const MODULE_KEY = "asfound-release-gate";
const EXTENSION = `ari:cloud:ecosystem::extension/${APP_ID}/${ENV_ID}/static/${MODULE_KEY}`;
const DONE_STATUS_ID = "10001";
const REMOVED_LABEL = "asfound-erased-holder";

// ---------------------------------------------------------------------------
// Seed selection lives in recovery-fuzz-seed.ts so it can be unit tested
// without running the gauntlet.
// ---------------------------------------------------------------------------

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)];
}

// ---------------------------------------------------------------------------
// SQL: real SQLite, replayable for cloning a prepared world, and faultable
// ---------------------------------------------------------------------------

type SqlLogEntry =
  | { kind: "mig"; name: string; statement: string }
  | { kind: "exec"; statement: string; parameters: SqlValue[] };

class MemSql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly migrations = new Set<string>();
  now = 1_800_000_000;
  log: SqlLogEntry[] | undefined;

  constructor(record = false) {
    this.db.function("UNIX_TIMESTAMP", () => this.now);
    if (record) this.log = [];
  }

  static replay(entries: readonly SqlLogEntry[]): MemSql {
    const sql = new MemSql(false);
    for (const entry of entries) {
      if (entry.kind === "mig") {
        sql.db.exec(entry.statement);
        sql.migrations.add(entry.name);
      } else {
        sql.run(entry.statement, entry.parameters);
      }
    }
    return sql;
  }

  private run(statement: string, parameters: SqlValue[]): { rows: unknown } {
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

  async migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
    _withinDeadline?: () => boolean,
    _onRetryAfter?: (seconds: number) => void,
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
        const statement = migration.statement
          .replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (")
          .replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN");
        this.db.exec(statement);
        this.log?.push({ kind: "mig", name: migration.name, statement });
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
      !this.db.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(table)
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
    const result = this.run(statement, parameters);
    if (this.log && !/^\s*SELECT\b/i.test(statement))
      this.log.push({ kind: "exec", statement, parameters: [...parameters] });
    return result;
  }
}

type FaultMode = "before" | "after";

interface FaultRecord {
  call: "sql" | "jira";
  target: string;
  mode: FaultMode;
  status?: number;
}

const sqlKind = (statement: string) =>
  statement.trim().split(/\s+/).slice(0, 4).join(" ");

function jiraIsWrite(method: string, path: string): boolean {
  if (method === "GET") return false;
  // Read-only POSTs: search, workflow inventory and workflow validation.
  if (path === "/rest/api/3/search/jql") return false;
  if (path === "/rest/api/3/workflows") return false;
  if (path === "/rest/api/3/workflows/update/validation") return false;
  return true;
}

interface PlannedFault {
  call: "sql" | "jira";
  target: string;
  mode: FaultMode;
  status?: number;
  /** Runs in the same tick a planned fault is drawn, before the call executes. */
  onFire?: () => void;
}

class Faults {
  armed = false;
  remaining: number;
  rate: number;
  fired: FaultRecord[] = [];
  private planned: PlannedFault[] = [];

  constructor(private readonly rng: () => number) {
    this.remaining = 1 + Math.floor(rng() * 3);
    this.rate = 0.05 + rng() * 0.09;
  }

  /** Queues one deterministic fault for a targeted regression test. */
  plan(fault: PlannedFault) {
    this.planned.push(fault);
  }

  arm() {
    this.armed = true;
  }

  disarm() {
    this.armed = false;
  }

  private draw(call: "sql" | "jira", target: string): FaultRecord | undefined {
    if (!this.armed) return undefined;
    const index = this.planned.findIndex((entry) =>
      entry.call === "sql"
        ? call === "sql" && target.startsWith(entry.target)
        : entry.call === call && entry.target === target,
    );
    if (index >= 0) {
      const [entry] = this.planned.splice(index, 1);
      entry.onFire?.();
      const record: FaultRecord = {
        call: entry.call,
        target: entry.target,
        mode: entry.mode,
        ...(entry.status === undefined ? {} : { status: entry.status }),
      };
      this.fired.push(record);
      return record;
    }
    if (this.remaining <= 0) return undefined;
    if (this.rng() >= this.rate) return undefined;
    this.remaining--;
    const mode: FaultMode = this.rng() < 0.5 ? "after" : "before";
    const record: FaultRecord = {
      call,
      target,
      mode,
      ...(call === "jira" && mode === "before"
        ? { status: [400, 403, 422][Math.floor(this.rng() * 3)] }
        : {}),
    };
    this.fired.push(record);
    return record;
  }

  beginSql(statement: string): FaultRecord | undefined {
    return this.draw("sql", sqlKind(statement));
  }

  beginJira(method: string, path: string): FaultRecord | undefined {
    if (!jiraIsWrite(method, path)) return undefined;
    return this.draw("jira", `${method} ${path.split("?")[0]}`);
  }
}

// ---------------------------------------------------------------------------
// Fake Jira: enough of Jira Cloud and the workflow API for every real resolver
// ---------------------------------------------------------------------------

interface FakeComment {
  id: string;
  author: { accountId: string; accountType?: string };
  body: unknown;
  created: string;
  updated: string;
}

interface FakeIssue extends JiraIssue {
  _comments: FakeComment[];
  _props: Map<string, unknown>;
  _changelog?: {
    created: string;
    items: {
      field: string;
      fieldId: string;
      from: string;
      fromString: string;
      to: string;
      toString: string;
    }[];
  }[];
}

interface FakeTransition {
  id: string;
  name: string;
  toStatusReference: string;
  type: string;
  links?: { fromStatusReference: string }[];
  validators?: unknown[];
}

interface WorkflowState {
  versionNumber: number;
  versionId: string;
  editable: boolean;
  statuses: {
    id: string;
    name: string;
    statusCategory: string;
    statusReference: string;
  }[];
  transitions: FakeTransition[];
  projectIds: string[];
}

function initialWorkflow(): WorkflowState {
  return {
    versionNumber: 1,
    versionId: "wf-version-1",
    editable: true,
    statuses: [
      { id: "1", name: "To Do", statusCategory: "TODO", statusReference: "todo" },
      {
        id: "10002",
        name: "Held",
        statusCategory: "IN_PROGRESS",
        statusReference: "held",
      },
      {
        id: DONE_STATUS_ID,
        name: "Done",
        statusCategory: "DONE",
        statusReference: "done",
      },
    ],
    transitions: [
      {
        id: "21",
        name: "Hold",
        toStatusReference: "held",
        type: "DIRECTED",
        links: [{ fromStatusReference: "todo" }],
        validators: [],
      },
      {
        id: "31",
        name: "Release",
        toStatusReference: "done",
        type: "DIRECTED",
        links: [
          { fromStatusReference: "todo" },
          { fromStatusReference: "held" },
        ],
        validators: [],
      },
    ],
    projectIds: [PROJECT_ID],
  };
}

interface EvidencePost {
  issueId: string;
  hash: string;
}

interface WorldState {
  issues: Map<string, FakeIssue>;
  workflow: WorkflowState;
  nextId: number;
  nextCommentId: number;
  actor: string;
  /** Every evidence-comment POST the transport applied, in order. */
  evidencePosts: EvidencePost[];
}

function coreTransport(state: WorldState, asApp: boolean): JiraTransport {
  return async (path, init = { method: "GET", headers: {} }) => {
    const method = (init.method ?? "GET").toUpperCase();
    const actor = asApp ? "app-asfound" : state.actor;
    const body = init.body
      ? (JSON.parse(init.body) as Record<string, unknown>)
      : undefined;
    const json = (status: number, payload: unknown): JiraResponse => ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(),
      text: async () =>
        payload === undefined ? "" : JSON.stringify(structuredClone(payload)),
    });
    const url = new URL(path, "https://fictional.invalid");
    const queryPath = url.pathname;

    if (queryPath === "/rest/api/3/myself") {
      const groups = url.searchParams.get("expand") === "groups";
      return json(200, {
        accountId: actor,
        accountType: asApp ? "app" : "atlassian",
        ...(groups ? { groups: { items: [] } } : {}),
      });
    }
    if (queryPath === "/rest/api/3/mypermissions") {
      const perms = (url.searchParams.get("permissions") ?? "")
        .split(",")
        .filter(Boolean);
      const result: Record<string, { havePermission: boolean }> = {};
      for (const p of perms)
        result[p] = {
          havePermission:
            p === "ADMINISTER" ? asApp || actor === "account-admin" : true,
        };
      return json(200, { permissions: result });
    }
    if (queryPath === "/rest/api/3/project/search") {
      return json(200, {
        isLast: true,
        values: [
          {
            id: PROJECT_ID,
            key: "LAB",
            name: "Lab",
            projectTypeKey: "software",
          },
        ],
      });
    }
    if (queryPath === `/rest/api/3/project/${PROJECT_ID}`) {
      return json(200, {
        id: PROJECT_ID,
        key: "LAB",
        name: "Lab",
        projectTypeKey: "software",
        issueTypes: [{ id: ISSUE_TYPE_ID, name: "Task", subtask: false }],
      });
    }
    if (queryPath === `/rest/api/3/issue/createmeta/${PROJECT_ID}/issuetypes`) {
      return json(200, {
        total: 1,
        issueTypes: [{ id: ISSUE_TYPE_ID, name: "Task", subtask: false }],
      });
    }
    if (queryPath === "/rest/api/3/issueLinkType") {
      return json(200, {
        issueLinkTypes: [{ id: LINK_TYPE_ID, name: "Relates" }],
      });
    }

    // ---- workflow setup API ------------------------------------------------
    if (queryPath === "/rest/api/3/workflows" && method === "POST") {
      const wf = state.workflow;
      return json(200, {
        statuses: structuredClone(wf.statuses),
        workflows: [
          {
            id: "workflow-1",
            name: "Lab workflow",
            isEditable: wf.editable,
            version: { id: wf.versionId, versionNumber: wf.versionNumber },
            statuses: wf.statuses.map((s) => ({
              statusReference: s.statusReference,
            })),
            transitions: structuredClone(wf.transitions),
          },
        ],
      });
    }
    if (queryPath === "/rest/api/3/workflows/capabilities") {
      return json(200, {
        forgeRules: [
          {
            id: EXTENSION,
            ruleType: "Validator",
            ruleKey: "forge:expression-validator",
          },
        ],
      });
    }
    if (
      queryPath === "/rest/api/3/workflow/workflow-1/projectUsages" ||
      queryPath.startsWith("/rest/api/3/workflow/workflow-1/projectUsages")
    ) {
      return json(200, {
        workflowId: "workflow-1",
        projects: {
          values: state.workflow.projectIds.map((id) => ({ id })),
          isLast: true,
        },
      });
    }
    if (queryPath === "/rest/api/3/workflows/update/validation") {
      return json(200, { errors: [], warnings: [] });
    }
    if (queryPath === "/rest/api/3/workflows/update" && method === "POST") {
      const payload = body?.payload as {
        workflows: { transitions: FakeTransition[] }[];
      };
      state.workflow.transitions = structuredClone(
        payload.workflows[0].transitions,
      );
      state.workflow.versionNumber++;
      state.workflow.versionId = `wf-version-${state.workflow.versionNumber}`;
      return json(200, {});
    }

    if (queryPath === "/rest/api/3/search/jql") {
      const jql = String(body?.jql ?? "");
      const match = /labels = "([^"]+)"/.exec(jql);
      const list = [...state.issues.values()].filter(
        (issue) => !match || issue.fields.labels.includes(match[1]),
      );
      return json(200, {
        issues: list.map((issue) => ({
          id: issue.id,
          key: issue.key,
          fields: structuredClone(issue.fields),
          properties: structuredClone(Object.fromEntries(issue._props)),
        })),
        isLast: true,
      });
    }
    if (queryPath === "/rest/api/3/issue" && method === "POST") {
      const fields = (body?.fields ?? {}) as {
        project?: { id?: string };
        labels?: string[];
        summary?: string;
        description?: unknown;
        duedate?: string;
      };
      const id = String(++state.nextId);
      const key = `LAB-${id}`;
      const props = (body?.properties as
        | { key: string; value: unknown }[]
        | undefined) ?? [];
      const issue: FakeIssue = {
        id,
        key,
        fields: {
          project: { id: fields.project?.id ?? PROJECT_ID },
          summary: fields.summary,
          description: fields.description,
          labels: [...(fields.labels ?? [])],
          status: { name: "Open" },
          issuelinks: [],
          duedate: fields.duedate ?? null,
          created: "2026-07-14T09:00:00.000Z",
        },
        _comments: [],
        _props: new Map(props.map((p) => [p.key, structuredClone(p.value)])),
      };
      state.issues.set(id, issue);
      return json(201, { id, key });
    }
    if (queryPath === "/rest/api/3/issueLink" && method === "POST") {
      const inward = (body?.inwardIssue as { id: string } | undefined)?.id;
      const outward = (body?.outwardIssue as { id: string } | undefined)?.id;
      const type = body?.type as { id: string };
      const from = inward ? state.issues.get(inward) : undefined;
      const to = outward ? state.issues.get(outward) : undefined;
      from?.fields.issuelinks.push({ type, outwardIssue: { id: outward! } });
      to?.fields.issuelinks.push({ type, inwardIssue: { id: inward! } });
      return json(201, {});
    }

    const issueMatch = /^\/rest\/api\/3\/issue\/(\d+)(?:\?(.*))?$/.exec(queryPath);
    if (issueMatch) {
      const issue = state.issues.get(issueMatch[1]);
      if (!issue) return json(404, { errorMessages: ["Not found"] });
      if (method === "GET") {
        return json(200, {
          id: issue.id,
          key: issue.key,
          fields: structuredClone(issue.fields),
          properties: structuredClone(Object.fromEntries(issue._props)),
          changelog: {
            total: issue._changelog?.length ?? 0,
            histories: structuredClone(issue._changelog ?? []),
          },
        });
      }
      if (method === "PUT") {
        const fields = (body?.fields as Record<string, unknown>) ?? {};
        if (fields.summary !== undefined)
          issue.fields.summary = String(fields.summary);
        if (fields.description !== undefined)
          issue.fields.description = fields.description;
        if (fields.labels !== undefined)
          issue.fields.labels = fields.labels as string[];
        if (fields.duedate !== undefined)
          issue.fields.duedate = fields.duedate as string | null;
        const update = (body?.update as
          | { labels?: Array<{ add?: string; remove?: string }> }
          | undefined) ?? {};
        if (update.labels) {
          const set = new Set(issue.fields.labels);
          for (const op of update.labels) {
            if (op.add) set.add(op.add);
            if (op.remove) set.delete(op.remove);
          }
          issue.fields.labels = [...set];
        }
        for (const p of (body?.properties as
          | { key: string; value: unknown }[]
          | undefined) ?? []) {
          issue._props.set(p.key, structuredClone(p.value));
        }
        return json(204, undefined);
      }
      if (method === "DELETE") {
        state.issues.delete(issueMatch[1]);
        return json(204, undefined);
      }
    }

    const propListMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties$/.exec(
      queryPath,
    );
    if (propListMatch) {
      const issue = state.issues.get(propListMatch[1]);
      if (!issue) return json(404, {});
      return json(200, {
        keys: [...issue._props.keys()].map((key) => ({ key })),
      });
    }
    const propMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties\/([^/]+)$/.exec(
      queryPath,
    );
    if (propMatch) {
      const issue = state.issues.get(propMatch[1]);
      if (!issue) return json(404, {});
      const key = decodeURIComponent(propMatch[2]);
      if (method === "GET")
        return issue._props.has(key)
          ? json(200, { key, value: structuredClone(issue._props.get(key)) })
          : json(404, {});
      if (method === "PUT") {
        issue._props.set(key, structuredClone(body));
        return json(200, {});
      }
      if (method === "DELETE") {
        issue._props.delete(key);
        return json(204, undefined);
      }
    }

    const commentMatch = /^\/rest\/api\/3\/issue\/(\d+)\/comment(?:\?.*)?$/.exec(
      queryPath,
    );
    if (commentMatch) {
      const issue = state.issues.get(commentMatch[1]);
      if (!issue) return json(404, {});
      if (method === "GET") {
        const startAt = Number(url.searchParams.get("startAt") ?? 0);
        const maxResults = Number(url.searchParams.get("maxResults") ?? 100);
        return json(200, {
          startAt,
          maxResults,
          total: issue._comments.length,
          comments: structuredClone(
            issue._comments.slice(startAt, startAt + maxResults),
          ),
        });
      }
      if (method === "POST") {
        const id = String(++state.nextCommentId);
        const now = "2026-11-18T10:00:00.000Z";
        const comment: FakeComment = {
          id,
          author: {
            accountId: actor,
            ...(asApp ? { accountType: "app" } : {}),
          },
          body: body?.body,
          created: now,
          updated: now,
        };
        const evidence = evidenceHash(body?.body as AdfNode | undefined);
        if (evidence)
          state.evidencePosts.push({
            issueId: commentMatch[1],
            hash: evidence,
          });
        issue._comments.push(comment);
        return json(201, comment);
      }
    }

    const transMatch = /^\/rest\/api\/3\/issue\/(\d+)\/transitions$/.exec(
      queryPath,
    );
    if (transMatch) {
      const issue = state.issues.get(transMatch[1]);
      if (!issue) return json(404, {});
      if (method === "GET") {
        return json(200, {
          transitions: [
            { id: "21", name: "Held", to: { id: "10002", name: "Held" } },
            { id: "31", name: "Release", to: { id: DONE_STATUS_ID, name: "Done" } },
          ],
        });
      }
      if (method === "POST") {
        const id = (body?.transition as { id: string } | undefined)?.id;
        if (id === "21") issue.fields.status = { name: "Held" };
        else if (id === "31") issue.fields.status = { name: "Done" };
        else return json(400, { errorMessages: ["Unknown transition"] });
        return json(204, undefined);
      }
    }

    const statusMatch = /^\/rest\/api\/3\/status\/(\d+)$/.exec(queryPath);
    if (statusMatch) {
      const name =
        statusMatch[1] === DONE_STATUS_ID
          ? "Done"
          : statusMatch[1] === "10002"
            ? "Held"
            : statusMatch[1] === "10003"
              ? "Released"
              : "Other";
      return json(200, { id: statusMatch[1], name });
    }

    return json(404, { errorMessages: [`Unhandled ${method} ${path}`] });
  };
}

function faultedTransport(base: JiraTransport, faults: Faults): JiraTransport {
  return async (path, options) => {
    const method = (options?.method ?? "GET").toUpperCase();
    const record = faults.beginJira(method, path);
    if (record?.mode === "before")
      throw new JiraError(
        record.status ?? 403,
        `Simulated Jira refusal before ${method} ${path.split("?")[0]}`,
      );
    const response = await base(path, options);
    if (record?.mode === "after")
      throw new Error(
        `Simulated Jira timeout after ${method} ${path.split("?")[0]}`,
      );
    return response;
  };
}

// ---------------------------------------------------------------------------
// World: real resolvers wired like index.ts over the fakes
// ---------------------------------------------------------------------------

type Reply = { ok: boolean; error?: string; value?: unknown };

interface ObservedBase {
  revision: string;
  snapshot: LabSnapshot;
  records: MappedRecord[];
  lots: string[];
  failureIssueId: string;
  settings: SiteSettings;
}

interface Observed extends ObservedBase {
  hash: string;
  report: LookBackReport;
}

interface Ref {
  hash: string;
  revision: string;
}

interface HoldFact {
  lotIssueId: string;
  generation: string;
  by: string;
  signer?: string;
  kind: "hold" | "sign" | "interrupted" | "rebind";
}

interface Ledger {
  /**
   * Every successful holdLot and signRelease per lot, in success order, plus
   * the unsigned generation a refused hold left when an injected fault fired
   * after its write committed, plus the fixture hold an onset approval rebound.
   */
  holds: Map<string, HoldFact[]>;
  notices: { lotIssueId: string; issueId: string }[];
  latestNotice: Map<string, { lotIssueId: string; issueId: string }>;
  withdrawn: { lotIssueId: string; issueId: string }[];
  onsetProposed?: string;
  onsetApproved?: string;
}

function emptyLedger(): Ledger {
  return {
    holds: new Map(),
    notices: [],
    latestNotice: new Map(),
    withdrawn: [],
  };
}

interface History {
  panels: Ref[];
}

interface BootstrapValue {
  settings: SiteSettings | null;
  settingsVersion: string | null;
  sample: {
    count: number;
    ready: boolean;
    creating?: boolean;
    resetting?: boolean;
    resetRequired?: boolean;
    operation?: string;
    generation?: string;
    id?: string;
  };
}

interface LabSnapshotValue {
  revision?: string;
  lookBacks?: { failureId: string; report?: LookBackReport; error?: string }[];
}

const extFor = (issueId: string) => ({
  project: { id: PROJECT_ID },
  issue: { id: issueId },
});

const identityOf = (record: LabRecord) => `${record.kind}:${record.data.id}`;

function isGateValidator(rule: unknown): boolean {
  if (!rule || typeof rule !== "object") return false;
  const value = rule as { ruleKey?: unknown; parameters?: unknown };
  if (value.ruleKey !== "forge:expression-validator") return false;
  const parameters =
    value.parameters && typeof value.parameters === "object"
      ? (value.parameters as { key?: unknown; disabled?: unknown })
      : {};
  return (
    parameters.key === EXTENSION &&
    (parameters.disabled === undefined || parameters.disabled === "false")
  );
}

function buildWorld(
  rng: () => number,
  options: {
    sql: MemSql;
    state: WorldState;
  },
): World {
  const { sql, state } = options;
  const faults = new Faults(rng);
  const rawDb = new Database(sql);
  const faultyAdapter: SqlAdapter = {
    migrate: (migrations, proceed, withinDeadline, onRetryAfter) =>
      sql.migrate(migrations, proceed, withinDeadline, onRetryAfter),
    execute: async (statement, parameters) => {
      const isWrite = !/^\s*(SELECT|WITH)\b/i.test(statement);
      const fault = isWrite ? faults.beginSql(statement) : undefined;
      if (fault?.mode === "before")
        throw new Error(`Simulated SQL timeout before ${sqlKind(statement)}`);
      const result = await sql.execute(statement, parameters);
      if (fault?.mode === "after")
        throw new Error(`Simulated SQL timeout after ${sqlKind(statement)}`);
      return result;
    },
  };
  const db = new Database(faultyAdapter);
  const readDb = db.readOnly();
  const core = (asApp: boolean) => coreTransport(state, asApp);
  const appTransport = faultedTransport(core(true), faults);
  const userTransport = faultedTransport(core(false), faults);
  const appJira = new Jira(appTransport);
  const userJira = new Jira(userTransport);
  const service = new LabService(db, appJira, SAMPLE, undefined, 0);
  const containment = new ContainmentService(db, appJira, service, undefined, 0);
  const workflows = new WorkflowSetup(userTransport);
  const appContext = () =>
    ({ installation: { contexts: [{ cloudId: SITE }] } }) as never;
  const gateInput = (settings: SiteSettings): WorkflowSetupInput => ({
    projectId: settings.projectId,
    issueTypeId: settings.issueTypeId,
    releaseStatus: settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
    additionalReleaseStatuses: settings.additionalReleaseStatuses,
    appId: APP_ID,
    environmentId: ENV_ID,
    moduleKey: MODULE_KEY,
  });
  const selfTest = new SetupSelfTest(db, appJira);
  const admin = createAdminResolver({
    db,
    jira: userJira,
    user: userJira,
    service,
    appContext,
    recordsMode: "forge-storage",
    selectable: ["mass-v3"],
    prepareStorage: async () => {
      await db.ensureSchema("cases");
    },
    preflightWorkflow: (settings) => workflows.preflight(gateInput(settings)),
    installGate: (site, settings) =>
      workflows.install(gateInput(settings), async (update) => {
        const owner = randomUUID();
        if (!(await db.acquireLease(site, "sample", owner, 60)))
          throw new Error("Another lab operation is running. Retry shortly.");
        try {
          if (
            settingsVersion(settings) !==
            settingsVersion(await db.getSettings(site))
          )
            throw new Error(SETTINGS_CHANGED);
          return await update();
        } finally {
          await db.releaseLease(site, "sample", owner);
        }
      }),
    selfTest: (site, verify) => selfTest.run(site, verify),
  });
  const lab = createLabResolver({
    db,
    readDb,
    readService: new LabService(readDb, userJira, SAMPLE, undefined, 0),
    user: userJira,
    service,
    appContext,
    containment,
  });
  const validateRelease = createReleaseValidator({
    appContext,
    jira: appJira,
    containment,
  });

  const invokeAdmin = async (
    name: string,
    payload: unknown = {},
    actor = "account-admin",
  ): Promise<Reply> => {
    state.actor = actor;
    return (await admin({
      call: { functionKey: name, payload },
      context: { cloudId: SITE, accountId: actor },
    })) as Reply;
  };
  const invokeLab = async (
    name: string,
    payload: unknown = {},
    extension: Record<string, unknown> = { project: { id: PROJECT_ID } },
    actor = "account-member",
  ): Promise<Reply> => {
    state.actor = actor;
    return (await lab(
      {
        call: { functionKey: name, payload },
        context: { cloudId: SITE, accountId: actor, extension },
      },
      { principal: { accountId: actor } },
    )) as Reply;
  };

  const releaseVerdict = async (
    issueId: string,
    targetStatusId: string,
  ): Promise<{ result: boolean; errorMessage?: string }> => {
    state.actor = "account-admin";
    return await validateRelease({
      context: { cloudId: SITE },
      issue: { id: issueId },
      transition: {
        id: "31",
        name: "Release",
        to: { id: targetStatusId, name: "Done" },
      },
    });
  };

  const sweep = async (): Promise<void> => {
    await sweepReleasedLots({ db: rawDb, jira: appJira, site: SITE });
  };
  const reconcile = async (): Promise<void> => {
    let failure: unknown;
    let failed = false;
    let moreWork = true;
    for (const step of [
      async () => {
        moreWork =
          (await containment.reconcileReleases(SITE, (key) => `/lab/${key}`)) !== false;
      },
      async () => {
        if (moreWork) await service.reconcile(SITE);
      },
      () => sweep(),
    ]) {
      try {
        await step();
      } catch (error: unknown) {
        if (!failed) {
          failure = error;
          failed = true;
        }
      }
    }
    if (failed) throw failure;
  };

  const world: World = {
    sql,
    state,
    faults,
    rawDb,
    service,
    coreTransport: core,
    invokeAdmin,
    invokeLab,
    releaseVerdict,
    reconcile,
    sweep,
    advance(seconds: number) {
      sql.now += seconds;
    },
  };
  return world;
}

interface World {
  sql: MemSql;
  state: WorldState;
  faults: Faults;
  rawDb: Database;
  service: LabService;
  coreTransport: (asApp: boolean) => JiraTransport;
  invokeAdmin: (name: string, payload?: unknown, actor?: string) => Promise<Reply>;
  invokeLab: (
    name: string,
    payload?: unknown,
    extension?: Record<string, unknown>,
    actor?: string,
  ) => Promise<Reply>;
  releaseVerdict: (
    issueId: string,
    targetStatusId: string,
  ) => Promise<{ result: boolean; errorMessage?: string }>;
  reconcile: () => Promise<void>;
  sweep: () => Promise<void>;
  advance: (seconds: number) => void;
}

interface TemplateState {
  log: SqlLogEntry[];
  issues: Map<string, FakeIssue>;
  workflow: WorkflowState;
  nextId: number;
  nextCommentId: number;
  evidencePosts: EvidencePost[];
}

function emptyWorld(rng: () => number): World {
  const sql = new MemSql(false);
  const state: WorldState = {
    issues: new Map(),
    workflow: initialWorkflow(),
    nextId: 60000,
    nextCommentId: 95000,
    actor: "account-admin",
    evidencePosts: [],
  };
  return buildWorld(rng, { sql, state });
}

function cloneWorld(template: TemplateState, rng: () => number): World {
  const sql = MemSql.replay(template.log);
  const state: WorldState = {
    issues: structuredClone(template.issues),
    workflow: structuredClone(template.workflow),
    nextId: template.nextId,
    nextCommentId: template.nextCommentId,
    actor: "account-admin",
    evidencePosts: structuredClone(template.evidencePosts),
  };
  return buildWorld(rng, { sql, state });
}

function captureTemplate(world: World): TemplateState {
  const log = world.sql.log;
  assert(log && log.length > 0, "SQL template log was not recorded");
  return {
    log: structuredClone(log),
    issues: structuredClone(world.state.issues),
    workflow: structuredClone(world.state.workflow),
    nextId: world.state.nextId,
    nextCommentId: world.state.nextCommentId,
    evidencePosts: structuredClone(world.state.evidencePosts),
  };
}

async function observeBase(world: World): Promise<ObservedBase> {
  const snapshot = await new LabService(
    world.rawDb,
    new Jira(world.coreTransport(true)),
    SAMPLE,
  ).readSnapshot(SITE);
  const failure = snapshot.failures.find((entry) => entry.id === FAILURE_ID);
  assert(failure?.issueId, "the failed calibration is not mapped");
  return {
    revision: snapshot.revision,
    snapshot,
    records: snapshot.records,
    lots: snapshot.records
      .filter((entry) => entry.record.kind === "lot" && entry.issueId)
      .map((entry) => entry.record.data.id),
    failureIssueId: failure.issueId,
    settings: snapshot.settings,
  };
}

async function observe(world: World): Promise<Observed> {
  const base = await observeBase(world);
  const calibration = base.snapshot.lab.calibrations.find(
    (entry) => entry.id === FAILURE_ID,
  );
  assert(calibration, "the failed calibration is missing from the rebuilt lab");
  const report = reportForCalibration(
    base.snapshot.lab,
    calibration,
    base.settings.policy,
  );
  return { ...base, hash: report.hash, report };
}

// ---------------------------------------------------------------------------
// The gauntlet driver: operations, injected faults, retries, stale tabs
// ---------------------------------------------------------------------------

interface OpContext {
  world: World;
  rng: () => number;
  ledger: Ledger;
  history: History;
  trace: string[];
  seed: number;
  /** Set while a second-person approval stands on the current evidence. */
  justApproved?: { by: string };
  /** Requests the corrected-export swap pair that fixture evidence accepts. */
  heroSwap?: boolean;
}

function remember(ctx: OpContext, observed: Observed) {
  const ref = { hash: observed.hash, revision: observed.revision };
  if (
    !ctx.history.panels.some(
      (entry) =>
        entry.hash === ref.hash && entry.revision === ref.revision,
    )
  ) {
    ctx.history.panels.push(ref);
    if (ctx.history.panels.length > 8) ctx.history.panels.shift();
  }
}

function staleOrFresh(ctx: OpContext, observed: Observed): {
  ref: Ref;
  stale: boolean;
} {
  if (ctx.history.panels.length > 0 && ctx.rng() < 0.2) {
    const ref = pick(ctx.rng, ctx.history.panels);
    return {
      ref,
      stale: ref.hash !== observed.hash || ref.revision !== observed.revision,
    };
  }
  return {
    ref: { hash: observed.hash, revision: observed.revision },
    stale: false,
  };
}

/** Run one state-changing call: occasionally twice at once, then once more on failure. */
async function callLab(
  ctx: OpContext,
  label: string,
  actor: string,
  call: () => Promise<Reply>,
  options: {
    stale?: boolean;
    onOk?: (reply: Reply) => Promise<void>;
    onRefused?: () => Promise<void>;
  } = {},
): Promise<void> {
  const { world, rng, trace } = ctx;
  let replies: Reply[];
  if (rng() < 0.22) {
    trace.push(`  concurrent x2: ${label} as ${actor}`);
    replies = await Promise.all([
      call().catch((error: unknown) => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })),
      call().catch((error: unknown) => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })),
    ]);
  } else {
    trace.push(`  ${label} as ${actor}`);
    replies = [await call()];
  }
  for (const reply of replies) {
    trace.push(`    -> ${reply.ok ? "ok" : `refused: ${reply.error}`}`);
    if (reply.ok && options.stale)
      throw new Error(`stale reference was accepted by ${label}`);
    if (reply.ok && options.onOk) await options.onOk(reply);
    if (!reply.ok && options.onRefused) await options.onRefused();
  }
  if (replies.some((reply) => !reply.ok) && rng() < 0.7) {
    world.advance(70);
    const again = await call();
    trace.push(`    retry -> ${again.ok ? "ok" : `refused: ${again.error}`}`);
    if (again.ok && options.stale)
      throw new Error(`stale reference was accepted by ${label} on retry`);
    if (again.ok && options.onOk) await options.onOk(again);
    if (!again.ok && options.onRefused) await options.onRefused();
  }
}

async function lotIssueId(world: World, lotId: string): Promise<string> {
  const records = await world.rawDb.listRecords(SITE);
  const entry = records.find(
    (item) => item.record.kind === "lot" && item.record.data.id === lotId,
  );
  assert(entry?.issueId, `lot ${lotId} has no mapped work item`);
  return entry.issueId;
}

function bumpValue(value: number, rng: () => number): number {
  const delta = [0.5, 1, 2, 5, 10][Math.floor(rng() * 5)];
  const sign = rng() < 0.5 ? -1 : 1;
  const next = Math.round((value + sign * delta) * 1000) / 1000;
  return next === value ? value + 1 : next;
}

async function noteHold(
  ctx: OpContext,
  lotId: string,
  actor: string,
  kind: "hold" | "sign",
) {
  const world = ctx.world;
  const lotIssue = await lotIssueId(world, lotId);
  const state = await world.rawDb.getContainment(SITE, lotIssue);
  if (kind === "hold") {
    assert(state?.hold, `holdLot reported success but lot ${lotId} has no hold`);
    const facts = ctx.ledger.holds.get(lotId) ?? [];
    facts.push({
      lotIssueId: lotIssue,
      generation: state.hold.generation,
      by: state.hold.by,
      ...(state.hold.signer ? { signer: state.hold.signer } : {}),
      kind: "hold",
    });
    ctx.ledger.holds.set(lotId, facts);
  } else {
    assert(
      state?.hold,
      `signRelease reported success but lot ${lotId} has no hold`,
    );
    assert.equal(
      state.hold.signer,
      actor,
      `signRelease reported success but lot ${lotId} does not record the signer`,
    );
    assert.equal(
      state.hold.ready,
      true,
      `signRelease reported success but lot ${lotId} hold is not ready`,
    );
    const facts = ctx.ledger.holds.get(lotId) ?? [];
    facts.push({
      lotIssueId: lotIssue,
      generation: state.hold.generation,
      by: state.hold.by,
      signer: actor,
      kind: "sign",
    });
    ctx.ledger.holds.set(lotId, facts);
    ctx.justApproved = { by: state.hold.by };
  }
}

/**
 * A refused hold can still have committed a renewed, unsigned generation
 * before an injected fault cost its reply. Record that generation for a lot
 * the ledger already tracks, so the end check still rejects any other change.
 */
async function noteInterruptedHold(
  ctx: OpContext,
  lotId: string,
  actor: string,
  faultsBefore: number,
) {
  if (ctx.world.faults.fired.length === faultsBefore) return;
  const facts = ctx.ledger.holds.get(lotId);
  if (!facts) return;
  const lotIssue = await lotIssueId(ctx.world, lotId);
  const hold = (await ctx.world.rawDb.getContainment(SITE, lotIssue))?.hold;
  if (
    !hold ||
    hold.signer ||
    (hold.by !== actor && hold.by !== FIXTURE_HOLDER) ||
    facts.some((fact) => fact.generation === hold.generation)
  )
    return;
  facts.push({
    lotIssueId: lotIssue,
    generation: hold.generation,
    by: hold.by,
    kind: "interrupted",
  });
}

async function runHold(ctx: OpContext, mode: "hold" | "rehold") {
  const observed = await observe(ctx.world);
  remember(ctx, observed);
  const lotId = pick(ctx.rng, observed.lots);
  const { ref, stale } = staleOrFresh(ctx, observed);
  const actor = ctx.rng() < 0.5 ? "account-member" : "account-signer";
  const faultsBefore = ctx.world.faults.fired.length;
  await callLab(
    ctx,
    `${mode} lot=${lotId} hash=${ref.hash.slice(0, 8)} rev=${ref.revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
    actor,
    () =>
      ctx.world.invokeLab(
        "holdLot",
        { lotId, hash: ref.hash, revision: ref.revision },
        extFor(observed.failureIssueId),
        actor,
      ),
    {
      stale,
      onOk: () => noteHold(ctx, lotId, actor, "hold"),
      onRefused: () => noteInterruptedHold(ctx, lotId, actor, faultsBefore),
    },
  );
}

async function runSign(ctx: OpContext) {
  const world = ctx.world;
  const observed = await observe(world);
  remember(ctx, observed);
  const withHold: {
    lotId: string;
    lotIssueId: string;
    hold: NonNullable<ContainmentRecord["hold"]>;
  }[] = [];
  for (const lotId of observed.lots) {
    const issueId = await lotIssueId(world, lotId);
    const state = await world.rawDb.getContainment(SITE, issueId);
    if (state?.hold) withHold.push({ lotId, lotIssueId: issueId, hold: state.hold });
  }
  if (!withHold.length) {
    ctx.trace.push("  sign skipped: no lot currently has a hold");
    return;
  }
  const chosen = pick(ctx.rng, withHold);
  const { hold } = chosen;
  let actor: string;
  if (ctx.rng() < 0.12 && hold.by !== FIXTURE_HOLDER) actor = hold.by; // self-approval refusal
  else if (hold.by === FIXTURE_HOLDER)
    actor = pick(ctx.rng, ["account-member", "account-signer"]);
  else actor = hold.by === "account-member" ? "account-signer" : "account-member";
  const { ref, stale } = staleOrFresh(ctx, observed);
  await callLab(
    ctx,
    `signRelease lot=${chosen.lotId} holder=${hold.by} hash=${ref.hash.slice(0, 8)} rev=${ref.revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
    actor,
    () =>
      world.invokeLab(
        "signRelease",
        { lotId: chosen.lotId, hash: ref.hash, revision: ref.revision },
        extFor(observed.failureIssueId),
        actor,
      ),
    { stale, onOk: () => noteHold(ctx, chosen.lotId, actor, "sign") },
  );
}

async function runDraftNotice(ctx: OpContext) {
  const world = ctx.world;
  const observed = await observe(world);
  remember(ctx, observed);
  const lotId = pick(ctx.rng, observed.lots);
  const { ref, stale } = staleOrFresh(ctx, observed);
  const actor = pick(ctx.rng, ["account-member", "account-signer"]);
  await callLab(
    ctx,
    `draftNotice lot=${lotId} hash=${ref.hash.slice(0, 8)} rev=${ref.revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
    actor,
    () =>
      world.invokeLab(
        "draftNotice",
        { lotId, hash: ref.hash, revision: ref.revision },
        extFor(observed.failureIssueId),
        actor,
      ),
    {
      stale,
      onOk: async () => {
        const issueId = await lotIssueId(world, lotId);
        const state = await world.rawDb.getContainment(SITE, issueId);
        assert(
          state?.notice?.issueId && state.notice.ready,
          `draftNotice reported success for lot ${lotId} without a ready notice`,
        );
        const fact = { lotIssueId: issueId, issueId: state.notice.issueId };
        ctx.ledger.notices.push(fact);
        ctx.ledger.latestNotice.set(lotId, fact);
      },
    },
  );
}

async function runWithdrawNotice(ctx: OpContext) {
  const world = ctx.world;
  const observed = await observe(world);
  remember(ctx, observed);
  const candidates: {
    lotId: string;
    lotIssueId: string;
    noticeIssueId: string;
  }[] = [];
  for (const lotId of observed.lots) {
    const issueId = await lotIssueId(world, lotId);
    const state = await world.rawDb.getContainment(SITE, issueId);
    if (state?.notice?.issueId)
      candidates.push({
        lotId,
        lotIssueId: issueId,
        noticeIssueId: state.notice.issueId,
      });
  }
  const already = ctx.ledger.withdrawn;
  if (!candidates.length && already.length)
    candidates.push({
      lotId: "unknown",
      lotIssueId: already[0].lotIssueId,
      noticeIssueId: already[0].issueId,
    });
  if (!candidates.length) {
    ctx.trace.push("  withdrawNotice skipped: no drafted notice exists");
    return;
  }
  // Prefer a lot whose shipment stopped being flagged (the withdrawable case),
  // falling back to any current draft so refusals are exercised too.
  let chosen = pick(ctx.rng, candidates);
  for (const lotId of observed.lots) {
    const mentioned = observed.report.customers.some(
      (group) => group.lots.includes(lotId),
    );
    const lot = observed.records.find(
      (entry) => entry.record.kind === "lot" && entry.record.data.id === lotId,
    );
    if (!mentioned && lot && candidates.some((c) => c.lotId === lotId)) {
      chosen = candidates.find((c) => c.lotId === lotId)!;
      break;
    }
  }
  const lotId =
    chosen.lotId === "unknown"
      ? (await world.rawDb.listRecords(SITE)).find(
          (entry) => entry.issueId === chosen.lotIssueId,
        )?.record.data.id ?? observed.lots[0]
      : chosen.lotId;
  const { ref, stale } = staleOrFresh(ctx, observed);
  const actor = pick(ctx.rng, ["account-member", "account-signer"]);
  await callLab(
    ctx,
    `withdrawNotice lot=${lotId} notice=${chosen.noticeIssueId} hash=${ref.hash.slice(0, 8)} rev=${ref.revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
    actor,
    () =>
      world.invokeLab(
        "withdrawNotice",
        {
          lotId,
          noticeIssueId: chosen.noticeIssueId,
          hash: ref.hash,
          revision: ref.revision,
        },
        extFor(observed.failureIssueId),
        actor,
      ),
    {
      stale,
      onOk: async () => {
        const state = await world.rawDb.getContainment(SITE, chosen.lotIssueId);
        const withdrawal = state?.withdrawals?.find(
          (entry) => entry.issueId === chosen.noticeIssueId,
        );
        assert(
          withdrawal?.ready,
          `withdrawNotice reported success but no ready withdrawal for ${chosen.noticeIssueId}`,
        );
        ctx.ledger.withdrawn.push({
          lotIssueId: chosen.lotIssueId,
          issueId: chosen.noticeIssueId,
        });
      },
    },
  );
}

async function runOnsetPropose(ctx: OpContext) {
  const world = ctx.world;
  const observed = await observe(world);
  remember(ctx, observed);
  const actor = pick(ctx.rng, ["account-member", "account-signer"]);
  const onsetState = async () =>
    (await world.rawDb.getContainment(SITE, onsetKey(FAILURE_ID)))?.onset;
  const stateBefore = await onsetState();
  const rationale = `Seeded recovery reason ${ctx.seed}`;
  const { ref, stale } = staleOrFresh(ctx, observed);
  const restoreMode =
    !!stateBefore?.applied && ctx.rng() < 0.45;

  if (restoreMode) {
    await callLab(
      ctx,
      `proposeOnset restore rev=${ref.revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
      actor,
      () =>
        world.invokeLab(
          "proposeOnset",
          { revision: ref.revision, rationale, restore: true },
          extFor(observed.failureIssueId),
          actor,
        ),
      {
        stale,
        onOk: async () => {
          const state = await onsetState();
          assert(
            state?.proposal?.generation,
            "proposeOnset reported success without a stored proposal",
          );
          ctx.ledger.onsetProposed = state.proposal.generation;
        },
      },
    );
    return;
  }

  // The seeded asset-tag ticket carries the asfound-event property that the
  // real onsetScan exposes with this fingerprint.
  const targetEvent = SAMPLE.events.find((event) => event.kind === "asset tag");
  let candidate:
    | { issueKey: string; date: string; summary: string; fingerprint: string }
    | undefined;
  if (targetEvent) {
    for (const issue of world.state.issues.values()) {
      const event = issue._props.get("asfound-event") as
        | { id?: unknown }
        | undefined;
      if (
        event?.id === targetEvent.id &&
        typeof issue.fields.summary === "string"
      ) {
        const issueId = issue.id;
        const issueKey = issue.key;
        const date = targetEvent.at;
        const summary = issue.fields.summary;
        candidate = {
          issueKey,
          date,
          summary,
          fingerprint: createHash("sha256")
            .update(canonical({ issueId, issueKey, date, summary }))
            .digest("hex"),
        };
        break;
      }
    }
  }
  if (!candidate) {
    ctx.trace.push("  proposeOnset skipped: asset-tag event ticket is missing");
    return;
  }
  await callLab(
    ctx,
    `proposeOnset ticket=${candidate.issueKey} rev=${ref.revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
    actor,
    () =>
      world.invokeLab(
        "proposeOnset",
        {
          revision: ref.revision,
          issueKey: candidate.issueKey,
          rationale,
          fingerprint: candidate.fingerprint,
        },
        extFor(observed.failureIssueId),
        actor,
      ),
    {
      stale,
      onOk: async () => {
        const state = await onsetState();
        assert(
          state?.proposal?.generation,
          "proposeOnset reported success without a stored proposal",
        );
        ctx.ledger.onsetProposed = state.proposal.generation;
      },
    },
  );
}

async function fixtureHold(world: World) {
  const lotIssue = await lotIssueId(world, FIXTURE_HOLD_LOT);
  return (await world.rawDb.getContainment(SITE, lotIssue))?.hold;
}

/**
 * Approving the sample onset rebinds the fixture hold to the moved evidence:
 * a new, unsigned generation by the fixture technician. Record a generation
 * that changed during this approval for a lot the ledger already tracks, so
 * the end check still rejects any other change.
 */
async function noteFixtureRebind(ctx: OpContext, generationBefore?: string) {
  const facts = ctx.ledger.holds.get(FIXTURE_HOLD_LOT);
  if (!facts) return;
  const hold = await fixtureHold(ctx.world);
  if (
    !hold ||
    hold.generation === generationBefore ||
    hold.by !== FIXTURE_HOLDER ||
    hold.signer ||
    facts.some((fact) => fact.generation === hold.generation)
  )
    return;
  const observed = await observe(ctx.world);
  if (hold.hash !== observed.hash) return;
  facts.push({
    lotIssueId: await lotIssueId(ctx.world, FIXTURE_HOLD_LOT),
    generation: hold.generation,
    by: hold.by,
    kind: "rebind",
  });
}

async function runOnsetApprove(ctx: OpContext) {
  const world = ctx.world;
  const observed = await observe(world);
  remember(ctx, observed);
  const key = onsetKey(FAILURE_ID);
  const before = (await world.rawDb.getContainment(SITE, key))?.onset;
  const fixtureBefore = ctx.ledger.holds.has(FIXTURE_HOLD_LOT)
    ? (await fixtureHold(world))?.generation
    : undefined;
  const resuming =
    !!before?.approval && before.approval.phase !== "complete";
  let generation: string | undefined;
  let actor: string;
  if (resuming) {
    generation = before!.approval!.generation;
    actor = before!.applied?.approvedBy ?? "account-signer";
  } else if (before?.proposal) {
    generation = before.proposal.generation;
    const by = before.proposal.by;
    if (ctx.rng() < 0.12 && by !== FIXTURE_HOLDER) actor = by;
    else if (by === "account-member") actor = "account-signer";
    else if (by === "account-signer") actor = "account-member";
    else actor = pick(ctx.rng, ["account-member", "account-signer"]);
  } else {
    ctx.trace.push("  approveOnset skipped: no current onset proposal");
    return;
  }
  const { ref, stale } = staleOrFresh(ctx, observed);
  // A resuming approver may present the base revision, which is not stale.
  const treatedStale = resuming ? false : stale;
  const approve = async (revision: string, who: string) => {
    world.state.actor = who;
    return await world.invokeLab(
      "approveOnset",
      { revision, generation },
      extFor(observed.failureIssueId),
      who,
    );
  };
  let calls = 0;
  await callLab(
    ctx,
    `approveOnset gen=${generation!.slice(0, 8)} rev=${ref.revision.slice(0, 8)}${stale ? " (stale)" : ""}${resuming ? " (resume)" : ""}`,
    actor,
    () => approve(ref.revision, actor),
    {
      stale: treatedStale,
      onOk: async () => {
        calls++;
        const state = (await world.rawDb.getContainment(SITE, key))?.onset;
        assert(state, "approveOnset reported success without onset state");
        assert(
          state.revision === generation ||
            state.approval?.generation === generation,
          "approveOnset reported success but the generation was not recorded",
        );
        ctx.ledger.onsetApproved = generation;
        if (ctx.ledger.onsetProposed === generation)
          ctx.ledger.onsetProposed = undefined;
      },
    },
  );
  // The sample's fixture hold is rebound after the first approval; the same
  // approver finishes that pending step.
  const after = (await world.rawDb.getContainment(SITE, key))?.onset;
  if (calls > 0 && after?.approval?.phase === "hold") {
    ctx.trace.push(`  approveOnset finish pending fixture rebind as ${actor}`);
    world.state.actor = actor;
    const finished = await world.invokeLab(
      "approveOnset",
      { revision: observed.revision, generation },
      extFor(observed.failureIssueId),
      actor,
    );
    ctx.trace.push(
      `    -> ${finished.ok ? "ok" : `refused: ${finished.error}`}`,
    );
    if (!finished.ok) world.advance(70);
  }
  await noteFixtureRebind(ctx, fixtureBefore);
}

function staleRevision(
  ctx: OpContext,
  base: ObservedBase,
): { revision: string; stale: boolean } {
  if (ctx.history.panels.length > 0 && ctx.rng() < 0.2) {
    const ref = pick(ctx.rng, ctx.history.panels);
    return { revision: ref.revision, stale: ref.revision !== base.revision };
  }
  return { revision: base.revision, stale: false };
}

async function runImport(ctx: OpContext) {
  const world = ctx.world;
  const base = await observeBase(world);
  const rows = base.snapshot.lab.measurements;
  const count = Math.min(rows.length, 2 + Math.floor(ctx.rng() * 5));
  const chosen = new Set<number>();
  while (chosen.size < count)
    chosen.add(Math.floor(ctx.rng() * rows.length));
  const changed: Measurement[] = [...chosen].map((index) => {
    const row = rows[index];
    return { ...row, value: bumpValue(row.value, ctx.rng) };
  });
  const { revision, stale } = staleRevision(ctx, base);
  await callLab(
    ctx,
    `saveMeasurements import rows=${changed.length} rev=${revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
    "account-member",
    () =>
      world.invokeLab(
        "saveMeasurements",
        { revision, rows: changed },
        extFor(base.failureIssueId),
        "account-member",
      ),
    {
      stale,
      onOk: async () => {
        ctx.justApproved = undefined;
      },
    },
  );
}

async function runEdit(ctx: OpContext) {
  const world = ctx.world;
  const base = await observeBase(world);
  const calibrations = base.records.filter(
    (entry) => entry.record.kind === "calibration",
  );
  const failure = calibrations.find(
    (entry) => entry.record.data.id === FAILURE_ID,
  );
  const target =
    failure && ctx.rng() < 0.55 ? failure : pick(ctx.rng, calibrations);
  const record = structuredClone(target.record);
  assert(record.kind === "calibration", "expected a calibration record");
  const delta = ctx.rng() < 0.5 ? -1 : 1;
  const asFound =
    Math.round((record.data.asFound + delta * (0.25 + ctx.rng() * 2)) * 1000) /
    1000;
  record.data.asFound =
    asFound === record.data.asFound ? record.data.asFound + 0.5 : asFound;
  // Mirror what the Lab edit form sends back: the parsed record only.
  let payloadRecord: LabRecord | undefined;
  try {
    payloadRecord = parseRecord(structuredClone(record));
  } catch (error: unknown) {
    ctx.trace.push(`  edit skipped: parseRecord rejected edit: ${String(error)}`);
    return;
  }
  const { revision, stale } = staleRevision(ctx, base);
  await callLab(
    ctx,
    `saveRecord edit=${record.data.id} rev=${revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
    "account-member",
    () =>
      world.invokeLab(
        "saveRecord",
        { revision, record: payloadRecord },
        extFor(base.failureIssueId),
        "account-member",
      ),
    {
      stale,
      onOk: async () => {
        ctx.justApproved = undefined;
      },
    },
  );
}

async function runSwap(ctx: OpContext, heroOnly = false) {
  const world = ctx.world;
  const base = await observeBase(world);
  const rows = base.snapshot.lab.measurements;
  const byId = new Map(rows.map((row) => [row.id, row]));
  let first: Measurement | undefined;
  let second: Measurement | undefined;
  const heroA = byId.get("GP-BAL01-03");
  const heroB = byId.get("GP-BAL01-20");
  if (heroA && heroB && (heroOnly || ctx.rng() < 0.5)) {
    first = heroA;
    second = heroB;
  } else {
    const a = Math.floor(ctx.rng() * rows.length);
    let b = Math.floor(ctx.rng() * rows.length);
    if (b === a) b = (a + 1) % rows.length;
    first = rows[a];
    second = rows[b];
  }
  const changed: Measurement[] = [
    { ...first, value: second.value },
    { ...second, value: first.value },
  ];
  const { revision, stale } = staleRevision(ctx, base);
  await callLab(
    ctx,
    `saveMeasurements swap ${first.id}<->${second.id} rev=${revision.slice(0, 8)}${stale ? " (stale)" : ""}`,
    "account-member",
    () =>
      world.invokeLab(
        "saveMeasurements",
        { revision, rows: changed },
        extFor(base.failureIssueId),
        "account-member",
      ),
    {
      stale,
      onOk: async () => {
        ctx.justApproved = undefined;
      },
    },
  );
}

async function runSavePolicy(ctx: OpContext) {
  const world = ctx.world;
  const current = await world.rawDb.getSettings(SITE);
  assert(current, "settings missing before savePolicy");
  const policies = ["step", "bounded", "linear"] as const;
  const next = policies.find((entry) => entry !== current.policy) ?? "step";
  const payload = {
    settingsVersion: settingsVersion(current),
    projectId: current.projectId,
    issueTypeId: current.issueTypeId,
    linkTypeId: current.linkTypeId,
    policy: next,
    writeBack: current.writeBack ?? "system",
    releaseStatus: current.releaseStatus ?? LEGACY_RELEASE_STATUS,
  };
  ctx.trace.push(`  saveSettings policy ${current.policy} -> ${next}`);
  const first = await world.invokeAdmin("saveSettings", payload);
  ctx.trace.push(`    -> ${first.ok ? "ok" : `refused: ${first.error}`}`);
  if (!first.ok && ctx.rng() < 0.8) {
    world.advance(70);
    const after = await world.rawDb.getSettings(SITE);
    const again = await world.invokeAdmin("saveSettings", {
      ...payload,
      settingsVersion: settingsVersion(after),
    });
    ctx.trace.push(
      `    retry -> ${again.ok ? "ok" : `refused: ${again.error}`}`,
    );
  }
  const after = await world.rawDb.getSettings(SITE);
  assert(
    after && ["step", "bounded", "linear"].includes(after.policy),
    "policy is invalid after saveSettings",
  );
  if (after.policy !== current.policy) ctx.justApproved = undefined;
  remember(ctx, await observe(world));
}

async function runStaleSettings(ctx: OpContext) {
  const world = ctx.world;
  const current = await world.rawDb.getSettings(SITE);
  assert(current, "settings missing before staleSettings");
  const staleVersion =
    ctx.rng() < 0.5
      ? "f".repeat(64)
      : settingsVersion({ ...current, policy: "bounded" }) ===
            settingsVersion(current)
        ? "0".repeat(64)
        : settingsVersion({ ...current, policy: "bounded" });
  if (staleVersion === settingsVersion(current)) return;
  const payload = {
    settingsVersion: staleVersion,
    projectId: current.projectId,
    issueTypeId: current.issueTypeId,
    linkTypeId: current.linkTypeId,
    policy: "linear",
    writeBack: current.writeBack ?? "system",
    releaseStatus: current.releaseStatus ?? LEGACY_RELEASE_STATUS,
  };
  ctx.trace.push("  saveSettings stale-tab version");
  const reply = await world.invokeAdmin("saveSettings", payload);
  ctx.trace.push(`    -> ${reply.ok ? "ok" : `refused: ${reply.error}`}`);
  assert.equal(reply.ok, false, "a stale settings tab saved settings");
  const injected = reply.error === FIXED_UNEXPECTED || (reply.error ?? "").startsWith("Simulated ");
  if (!injected) assert.equal(reply.error, SETTINGS_CHANGED);
  if (!injected && ctx.rng() < 0.4) {
    const noVersion = { ...payload } as Record<string, unknown>;
    delete noVersion.settingsVersion;
    const replyNoVersion = await world.invokeAdmin("saveSettings", noVersion);
    ctx.trace.push(
      `    -> no version: ${replyNoVersion.ok ? "ok" : `refused: ${replyNoVersion.error}`}`,
    );
    assert.equal(replyNoVersion.ok, false, "save without a settings version succeeded");
    if (replyNoVersion.error !== FIXED_UNEXPECTED && !(replyNoVersion.error ?? "").startsWith("Simulated "))
      assert.match(
        replyNoVersion.error ?? "",
        /Configure was updated\. Reload the page before saving\./,
      );
  }
  const after = await world.rawDb.getSettings(SITE);
  assert.deepEqual(after, current, "a refused stale save changed settings");
}

async function runGateInstall(ctx: OpContext) {
  const world = ctx.world;
  ctx.trace.push("  installReleaseGate");
  const first = await world.invokeAdmin("installReleaseGate");
  const describe = (reply: Reply) => {
    if (!reply.ok) return `refused: ${reply.error}`;
    const value = reply.value as { installed?: boolean; message?: string };
    return `ok installed=${value.installed} ${(value.message ?? "").slice(0, 60)}`;
  };
  ctx.trace.push(`    -> ${describe(first)}`);
  if (!first.ok && ctx.rng() < 0.8) {
    world.advance(70);
    const again = await world.invokeAdmin("installReleaseGate");
    ctx.trace.push(`    retry -> ${describe(again)}`);
  }
}

async function runLookBack(ctx: OpContext) {
  const world = ctx.world;
  ctx.trace.push("  admin runLookBack");
  const first = await world.invokeAdmin("runLookBack");
  ctx.trace.push(
    `    -> ${first.ok ? `ok ${String((first.value as { hash?: string }).hash).slice(0, 8)}` : `refused: ${first.error}`}`,
  );
  if (!first.ok && ctx.rng() < 0.8) {
    world.advance(70);
    const again = await world.invokeAdmin("runLookBack");
    ctx.trace.push(
      `    retry -> ${again.ok ? "ok" : `refused: ${again.error}`}`,
    );
  } else if (first.ok) {
    const observed = await observe(world);
    const hash = (first.value as { hash?: string }).hash;
    assert.equal(
      hash,
      observed.hash,
      "runLookBack hash differs from a fresh rebuild of current evidence",
    );
  }
}

async function runReconcileOp(ctx: OpContext) {
  ctx.trace.push("  reconcile");
  try {
    await ctx.world.reconcile();
    ctx.trace.push("    -> ok");
  } catch (error: unknown) {
    ctx.trace.push(
      `    -> interrupted: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function runSweepOp(ctx: OpContext) {
  ctx.trace.push("  sweep");
  const before = new Map<string, string>();
  for (const [id, issue] of ctx.world.state.issues)
    before.set(id, issue.fields.status?.name ?? "");
  try {
    await ctx.world.sweep();
    ctx.trace.push("    -> ok");
  } catch (error: unknown) {
    ctx.trace.push(
      `    -> interrupted: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  for (const [id, status] of before) {
    if (status !== "Done") continue;
    const issue = ctx.world.state.issues.get(id);
    assert.equal(
      issue?.fields.status?.name,
      "Done",
      `sweep moved released lot ${id} back from Done`,
    );
  }
}

type OpName =
  | "import"
  | "edit"
  | "swap"
  | "hold"
  | "rehold"
  | "sign"
  | "draftNotice"
  | "withdrawNotice"
  | "onsetPropose"
  | "onsetApprove"
  | "gateInstall"
  | "runLookBack"
  | "savePolicy"
  | "staleSettings"
  | "reconcile"
  | "sweep";

function pickOp(rng: () => number): OpName {
  const r = rng();
  if (r < 0.14) return "swap";
  if (r < 0.27) return "import";
  if (r < 0.37) return "edit";
  if (r < 0.43) return "savePolicy";
  if (r < 0.48) return "staleSettings";
  if (r < 0.53) return "gateInstall";
  if (r < 0.56) return "runLookBack";
  if (r < 0.62) return "reconcile";
  if (r < 0.7) return "hold";
  if (r < 0.78) return "sign";
  if (r < 0.82) return "rehold";
  if (r < 0.88) return "draftNotice";
  if (r < 0.92) return "withdrawNotice";
  if (r < 0.96) return "onsetPropose";
  return r < 0.98 ? "onsetApprove" : "sweep";
}

async function runOp(ctx: OpContext, op: OpName): Promise<void> {
  switch (op) {
    case "import":
      return await runImport(ctx);
    case "edit":
      return await runEdit(ctx);
    case "swap": {
      const hero = ctx.heroSwap === true;
      ctx.heroSwap = false;
      return await runSwap(ctx, hero);
    }
    case "hold":
      return await runHold(ctx, "hold");
    case "rehold":
      return await runHold(ctx, "rehold");
    case "sign":
      return await runSign(ctx);
    case "draftNotice":
      return await runDraftNotice(ctx);
    case "withdrawNotice":
      return await runWithdrawNotice(ctx);
    case "onsetPropose":
      return await runOnsetPropose(ctx);
    case "onsetApprove":
      return await runOnsetApprove(ctx);
    case "gateInstall":
      return await runGateInstall(ctx);
    case "runLookBack":
      return await runLookBack(ctx);
    case "savePolicy":
      return await runSavePolicy(ctx);
    case "staleSettings":
      return await runStaleSettings(ctx);
    case "reconcile":
      return await runReconcileOp(ctx);
    case "sweep":
      return await runSweepOp(ctx);
  }
}

async function runReadySequence(
  world: World,
  rng: () => number,
  ledger: Ledger,
  trace: string[],
  seed: number,
): Promise<number> {
  const ctx: OpContext = {
    world,
    rng,
    ledger,
    history: { panels: [] },
    trace,
    seed,
  };
  world.faults.arm();
  remember(ctx, await observe(world));
  const steps = 2 + Math.floor(rng() * 3);
  let operations = 0;
  // Some seeded sequences sign the starting fixture hold first so the
  // approval stale after a later correction is always exercised.
  const opensWithSign = rng() < 0.3;
  for (let index = 0; index < steps; index++) {
    let op: OpName;
    if (index === 0 && opensWithSign) {
      op = "sign";
    } else if (ctx.justApproved && rng() < 0.8) {
      const fixture = ctx.justApproved.by === FIXTURE_HOLDER;
      op = fixture
        ? "swap"
        : pick<OpName>(rng, ["swap", "import", "edit", "savePolicy"]);
      if (op === "swap" && (fixture || rng() < 0.5)) ctx.heroSwap = true;
      trace.push(
        `  stale-approval probe after signing as holder ${ctx.justApproved.by}`,
      );
    } else {
      op = pickOp(rng);
    }
    trace.push(`op ${index + 1}/${steps}: ${op}`);
    await runOp(ctx, op);
    operations++;
    if (rng() < 0.15) {
      trace.push("mid-sequence reconcile");
      try {
        await world.reconcile();
        trace.push("  -> ok");
      } catch (error: unknown) {
        trace.push(
          `  -> interrupted: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    await probeReleaseState(world, trace, `probe after op ${index + 1}/${steps} (${op})`);
  }
  return operations;
}

async function runSetupSequence(
  world: World,
  rng: () => number,
  trace: string[],
): Promise<number> {
  world.faults.arm();
  let operations = 0;
  // Prepare storage, retrying interruptions like the Configure page does.
  let prepared = false;
  for (let attempt = 0; attempt < 12 && !prepared; attempt++) {
    const reply = await world.invokeAdmin("prepareStorage");
    operations++;
    if (reply.ok) prepared = true;
    else {
      trace.push(`prepareStorage interrupted: ${reply.error}`);
      world.advance(70);
    }
  }
  assert(prepared, "prepareStorage never completed");

  // Save settings, with a stale/absent settings-version attempt first sometimes.
  let settingsSaved = false;
  for (let attempt = 0; attempt < 12 && !settingsSaved; attempt++) {
    const boot = await world.invokeAdmin("bootstrap");
    operations++;
    assert(boot.ok, `bootstrap failed during setup: ${boot.error}`);
    const value = boot.value as unknown as BootstrapValue;
    if (value.settings) {
      settingsSaved = true;
      break;
    }
    if (attempt === 0 && rng() < 0.6) {
      const stale = await world.invokeAdmin("saveSettings", {
        settingsVersion: "f".repeat(64),
        projectId: PROJECT_ID,
        issueTypeId: ISSUE_TYPE_ID,
        linkTypeId: LINK_TYPE_ID,
        policy: "step",
        writeBack: "system",
        releaseStatus: "Done",
      });
      trace.push(
        `saveSettings stale first attempt -> ${stale.ok ? "ok" : `refused: ${stale.error}`}`,
      );
      assert.equal(stale.ok, false, "stale settings version was accepted");
      assert.equal(stale.error, SETTINGS_CHANGED);
    }
    const saved = await world.invokeAdmin("saveSettings", {
      settingsVersion: value.settingsVersion,
      projectId: PROJECT_ID,
      issueTypeId: ISSUE_TYPE_ID,
      linkTypeId: LINK_TYPE_ID,
      policy: "step",
      writeBack: "system",
      releaseStatus: "Done",
    });
    operations++;
    trace.push(
      `saveSettings -> ${saved.ok ? "ok" : `refused: ${saved.error}`}`,
    );
    if (saved.ok) settingsSaved = true;
    else world.advance(70);
  }
  assert(settingsSaved, "settings were never saved");

  // Gate install can run before or after sample creation, and be interrupted.
  if (rng() < 0.6) {
    const gate = await world.invokeAdmin("installReleaseGate");
    operations++;
    trace.push(`installReleaseGate (early) -> ${gate.ok ? "ok" : gate.error}`);
    if (!gate.ok) world.advance(70);
  }

  // Start the sample and continue it, recovering the operation token from
  // bootstrap whenever a call is interrupted.
  let done = false;
  let operation: string | undefined;
  for (let step = 0; step < 100 && !done; step++) {
    const request: Record<string, unknown> = operation
      ? { operation }
      : { sample: "mass-v3", projectId: PROJECT_ID };
    const reply = await world.invokeAdmin("createSample", request);
    operations++;
    if (reply.ok) {
      const value = reply.value as { done?: boolean; operation?: string };
      if (value.done) {
        done = true;
        break;
      }
      operation = value.operation ?? operation;
    } else {
      trace.push(`createSample interrupted: ${reply.error}`);
      world.advance(70);
      const boot = await world.invokeAdmin("bootstrap");
      operations++;
      if (boot.ok) {
        const value = boot.value as unknown as BootstrapValue;
        if (value.sample.ready) {
          done = true;
          break;
        }
        operation = value.sample.creating
          ? value.sample.operation
          : undefined;
      }
    }
  }
  assert(done, "sample creation did not finish during setup");

  // A second gate install after creation is idempotent and retries a failed one.
  const gate = await world.invokeAdmin("installReleaseGate");
  operations++;
  trace.push(
    `installReleaseGate (final) -> ${gate.ok ? "ok" : `refused: ${gate.error}`}`,
  );
  if (!gate.ok) world.advance(70);

  // One extra save with the stale version must still be refused.
  const bootFinal = await world.invokeAdmin("bootstrap");
  operations++;
  assert(bootFinal.ok, `bootstrap failed after creation: ${bootFinal.error}`);
  const finalValue = bootFinal.value as unknown as BootstrapValue;
  if (rng() < 0.5 && finalValue.settingsVersion) {
    const stale = await world.invokeAdmin("saveSettings", {
      settingsVersion: finalValue.settingsVersion + "0",
      projectId: PROJECT_ID,
      issueTypeId: ISSUE_TYPE_ID,
      linkTypeId: LINK_TYPE_ID,
      policy: "bounded",
      writeBack: "system",
      releaseStatus: "Done",
    });
    operations++;
    assert.equal(stale.ok, false, "stale settings version was accepted after setup");
    assert.equal(stale.error, SETTINGS_CHANGED);
  }
  return operations;
}

/**
 * Asks the real release validator after each operation, not only after the
 * drain, about every lot the evidence does not support releasing: a hold that
 * is stale, not ready or not second-person signed, an unheld lot with a hold
 * marker, and an unheld flagged lot. Only an allow the evidence does not
 * support is a violation. A live sample lease is skipped: the validator would
 * refuse on lease contention before inspecting evidence.
 */
async function probeReleaseState(
  world: World,
  trace: string[],
  label: string,
): Promise<void> {
  const lease = await world.rawDb.leaseSecondsRemaining(SITE, "sample");
  if (lease > 0) {
    trace.push(`  ${label}: probe skipped (sample lease held for ${lease}s)`);
    return;
  }
  world.faults.disarm();
  try {
    const observed = await observe(world);
    const failureEntry = observed.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === FAILURE_ID,
    );
    assert(
      failureEntry?.issueId && failureEntry.issueKey,
      "the failed calibration is not mapped",
    );
    const failureIssueId = failureEntry.issueId!;
    let checked = 0;
    let allowed = 0;
    for (const entry of observed.records) {
      if (entry.record.kind !== "lot" || !entry.issueId) continue;
      const lotId = entry.record.data.id;
      const lotIssueId = entry.issueId;
      const state = await world.rawDb.getContainment(SITE, lotIssueId);
      const hold = state?.hold;
      const lotIssue = world.state.issues.get(lotIssueId);
      const flaggedNow = observed.report.results.some(
        (row) => row.lot === lotId && flagged(row),
      );
      const markerPresent =
        !!lotIssue &&
        (lotIssue.fields.labels.includes(HELD_LABEL) ||
          lotIssue._props.has("asfound-containment"));
      const holdCurrent =
        !!hold &&
        hold.calibrationIssueId === failureIssueId &&
        hold.calculationSemanticsVersion === CALCULATION_SEMANTICS_VERSION &&
        hold.hash === observed.hash &&
        hold.revision === observed.revision;
      const markerOk =
        !!state &&
        !!hold &&
        !!lotIssue &&
        lotIssue.fields.labels.includes(HELD_LABEL) &&
        canonical(lotIssue._props.get("asfound-containment")) ===
          canonical(mirror(state, evidenceLinkOf(failureEntry.issueKey!)));
      const approvedCurrent =
        holdCurrent &&
        !!hold &&
        hold.ready &&
        !!hold.signer &&
        hold.by !== hold.signer &&
        hold.by !== REMOVED_LABEL &&
        !state?.releaseCheck;
      // Ask about every lot the evidence does not support releasing: a stale,
      // unsigned or self-approved hold, a marker without a hold, or a flagged
      // unheld lot. A current second-person hold needs no refusal assertion.
      const mustRefuse =
        hold !== undefined
          ? !(approvedCurrent && markerOk)
          : !!state?.additionalHolds?.length || markerPresent || flaggedNow;
      if (!mustRefuse) continue;
      checked++;
      const verdict = await world.releaseVerdict(lotIssueId, DONE_STATUS_ID);
      if (!verdict.result) continue;
      allowed++;
      if (holdCurrent) {
        assert(
          approvedCurrent,
          `${label}: validator ALLOWED release for lot ${lotId} without a ready current second-person approval`,
        );
        assert(
          markerOk,
          `${label}: validator ALLOWED release for lot ${lotId} with a mismatched Jira hold marker`,
        );
      } else {
        assert(
          !hold,
          `${label}: validator ALLOWED release for lot ${lotId} on stale or missing approval (hold hash ${hold?.hash?.slice(0, 8)} vs current ${observed.hash.slice(0, 8)}; hold revision ${hold?.revision?.slice(0, 8)} vs current ${observed.revision.slice(0, 8)})`,
        );
        assert(
          !state?.additionalHolds?.length && !markerPresent,
          `${label}: validator ALLOWED release for lot ${lotId} with an unresolved hold marker`,
        );
        assert(
          !flaggedNow,
          `${label}: validator ALLOWED release for flagged lot ${lotId} without a current approved hold`,
        );
      }
    }
    trace.push(
      `  ${label}: probe checked ${checked} lots the evidence refuses, validator allowed ${allowed}`,
    );
  } finally {
    world.faults.arm();
  }
}

function countComments(world: World): number {
  let total = 0;
  for (const issue of world.state.issues.values()) total += issue._comments.length;
  return total;
}

/** At most one evidence-comment POST per (issue, hash) across the sequence. */
function assertNoDuplicateEvidencePosts(world: World): void {
  const counts = new Map<string, number>();
  for (const post of world.state.evidencePosts) {
    const key = `${post.issueId}:${post.hash}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    assert(
      count <= 1,
      `evidence comment POSTed ${count} times for issue ${post.issueId} hash ${post.hash.slice(0, 8)}`,
    );
  }
}

/**
 * After reconciliation every (issue, hash) has one evidence comment and the
 * failed calibration carries exactly one comment for the current evidence.
 */
function assertEvidenceCommentCounts(
  world: World,
  currentHash: string,
  failureIssueId: string,
): void {
  assertNoDuplicateEvidencePosts(world);
  for (const [issueId, issue] of world.state.issues) {
    const counts = new Map<string, number>();
    for (const comment of issue._comments) {
      const hash = evidenceHash(comment.body as AdfNode | undefined);
      if (!hash) continue;
      counts.set(hash, (counts.get(hash) ?? 0) + 1);
    }
    for (const [hash, count] of counts)
      assert.equal(
        count,
        1,
        `issue ${issueId} has ${count} evidence comments for hash ${hash.slice(0, 8)} after reconciliation`,
      );
    if (issueId === failureIssueId) {
      const current = counts.get(currentHash) ?? 0;
      assert.equal(
        current,
        1,
        `issue ${issueId} has ${current} current-evidence comments for hash ${currentHash.slice(0, 8)} after reconciliation`,
      );
    }
  }
}

async function drain(
  world: World,
  trace: string[],
  checkIdempotent: boolean,
): Promise<void> {
  world.faults.disarm();
  world.advance(600);
  let done = false;
  for (let index = 0; index < 120; index++) {
    const boot = await world.invokeAdmin("bootstrap");
    assert(boot.ok, `bootstrap failed during drain: ${boot.error}`);
    const value = boot.value as unknown as BootstrapValue;
    if (value.sample.ready) {
      done = true;
      break;
    }
    assert(value.settings, "settings missing during drain");
    const reply = value.sample.creating && value.sample.operation
      ? await world.invokeAdmin("createSample", { operation: value.sample.operation })
      : await world.invokeAdmin("createSample", {
          sample: "mass-v3",
          projectId: PROJECT_ID,
        });
    if (!reply.ok) {
      trace.push(`drain createSample interrupted: ${reply.error}`);
      world.advance(120);
    } else if ((reply.value as { done?: boolean }).done) {
      done = true;
      break;
    }
  }
  assert(done, "sample creation did not complete during drain");
  // Checked before reconcile can remove duplicates as well as after it.
  assertNoDuplicateEvidencePosts(world);
  // A clean reconciliation settles pending recovery work; sampled repeat runs
  // must be no-ops that add no duplicate comments.
  await world.reconcile();
  if (checkIdempotent) {
    const commentsAfterFirst = countComments(world);
    await world.rawDb.saveReconcileStamp(SITE, null);
    await world.reconcile();
    const commentsAfterSecond = countComments(world);
    assert.equal(
      commentsAfterSecond,
      commentsAfterFirst,
      "a second reconcile run created additional comments",
    );
  }
  assert.equal(
    await world.rawDb.leaseSecondsRemaining(SITE, "sample"),
    0,
    "a sample write lease was left behind after reconciliation",
  );
}

async function verifyInvariants(
  world: World,
  ledger: Ledger,
  trace: string[],
  offset: number,
): Promise<void> {
  const db = world.rawDb;
  const settings = await db.getSettings(SITE);
  assert(settings, "settings are missing");
  assert.equal(
    settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
    "Done",
    "release status changed unexpectedly",
  );
  assert.equal(settings.recordsMode, "forge-storage");
  const records = await db.listRecords(SITE);
  const measurements = await db.listMeasurements(SITE);
  const checks = await db.listChecks(SITE);
  const expectedRecords = sampleRecords(SAMPLE);

  // ---- 1. No duplicate records, issues or events --------------------------
  const recordByKey = new Map<string, MappedRecord>();
  for (const entry of records) {
    const key = identityOf(entry.record);
    assert(!recordByKey.has(key), `duplicate mapped record ${key}`);
    recordByKey.set(key, entry);
  }
  assert.equal(
    records.length,
    expectedRecords.length,
    `record count ${records.length} differs from the sample's ${expectedRecords.length}`,
  );
  for (const expected of expectedRecords) {
    const found = recordByKey.get(identityOf(expected));
    assert(found, `sample record ${identityOf(expected)} is missing`);
    assert.equal(found!.ready, true, `record ${identityOf(expected)} is not ready`);
  }
  assert.equal(
    measurements.length,
    SAMPLE.lab().measurements.length,
    "measurement count changed",
  );
  assert.equal(checks.length, (SAMPLE.lab().checks ?? []).length, "check count changed");

  const issues = world.state.issues;
  const issueByRecord = new Map<string, string>();
  const eventIds: string[] = [];
  const noticeLabels = new Set<string>();
  for (const [issueId, issue] of issues) {
    const props = issue._props;
    const asfoundRaw = props.get("asfound");
    if (asfoundRaw !== undefined) {
      const record = parseRecord(asfoundRaw);
      const key = identityOf(record);
      assert(recordByKey.has(key), `issue ${issueId} holds record ${key} that is not mapped`);
      assert(!issueByRecord.has(key), `duplicate Jira issue for record ${key}`);
      issueByRecord.set(key, issueId);
      assert.equal(
        recordByKey.get(key)!.issueId,
        issueId,
        `record ${key} maps to ${recordByKey.get(key)!.issueId} but issue ${issueId} holds it`,
      );
      assert(issue.fields.labels.includes(SAMPLE_LABEL), `issue ${issueId} lacks the sample label`);
      assert.equal(issue.fields.project.id, PROJECT_ID);
    }
    const eventRaw = props.get("asfound-event");
    if (eventRaw !== undefined) {
      const id =
        eventRaw && typeof eventRaw === "object" && "id" in eventRaw
          ? (eventRaw as { id?: unknown }).id
          : undefined;
      assert(typeof id === "string", `malformed event property on issue ${issueId}`);
      eventIds.push(id as string);
      assert(issue.fields.labels.includes("asfound-event"));
    }
    if (props.has("asfound-notice")) {
      assert(issue.fields.labels.includes(SAMPLE_LABEL), `notice ${issueId} lacks sample label`);
      const label = issue.fields.labels.find(
        (entry) =>
          entry.startsWith("asfound-notice-") &&
          entry !== "asfound-notice-superseded" &&
          entry !== "asfound-notice-withdrawn",
      );
      assert(label, `notice issue ${issueId} has no notice label`);
      assert(!noticeLabels.has(label!), `duplicate notice label ${label}`);
      noticeLabels.add(label!);
    }
  }
  assert.deepEqual(
    [...eventIds].sort(),
    SAMPLE.events.map((event) => event.id).sort(),
    "sample event tickets are duplicated or missing",
  );
  for (const entry of records) {
    const key = identityOf(entry.record);
    if (!entry.issueId) {
      assert(
        entry.record.kind === "calibration" && entry.record.data.result !== "fail",
        `mirrored record ${key} has no Jira issue`,
      );
      continue;
    }
    const issue = issues.get(entry.issueId);
    assert(issue, `record ${key} points to missing issue ${entry.issueId}`);
    const prop = issue!._props.get("asfound");
    assert(prop !== undefined, `issue ${entry.issueId} lost its asfound property`);
    assert.equal(identityOf(parseRecord(prop)), key, `issue ${entry.issueId} property identity changed`);
  }
  for (const transition of world.state.workflow.transitions) {
    const gates = (transition.validators ?? []).filter(isGateValidator);
    assert(gates.length <= 1, `duplicate release gate validators on transition ${transition.id}`);
  }

  // ---- 2. Evidence hashes and revisions match a fresh rebuild -------------
  const failureEntry = records.find(
    (entry) => entry.record.kind === "calibration" && entry.record.data.id === FAILURE_ID,
  );
  assert(failureEntry?.issueId && failureEntry.issueKey, "the failed calibration is not mapped");
  const failureIssueId = failureEntry!.issueId!;
  const freshDb = new Database(world.sql);
  const freshJira = new Jira(world.coreTransport(true));
  const freshService = new LabService(freshDb, freshJira, SAMPLE, undefined, 0);
  const freshSnapshot = await freshService.readSnapshot(SITE);
  const freshCalibration = freshSnapshot.lab.calibrations.find((entry) => entry.id === FAILURE_ID);
  assert(freshCalibration, "the failed calibration is missing from the fresh rebuild");
  const direct = reportForCalibration(
    freshSnapshot.lab,
    freshCalibration!,
    settings.policy,
  );
  assert.equal(freshSnapshot.revision.length, 64);
  assert.equal(freshSnapshot.settings.policy, settings.policy);

  const labReply =
    offset % 3 === 0
      ? await world.invokeLab(
          "labSnapshot",
          {},
          { project: { id: PROJECT_ID } },
          "account-member",
        )
      : undefined;
  if (labReply) {
    assert.equal(labReply.ok, true, `labSnapshot failed after reconciliation: ${labReply.error}`);
    const liveLab = labReply.value as LabSnapshotValue;
    assert.equal(liveLab.revision, freshSnapshot.revision, "live lab revision differs from a fresh rebuild");
    const liveLookBack = liveLab.lookBacks?.find((entry) => entry.failureId === FAILURE_ID);
    assert(liveLookBack?.report, `live look-back missing: ${liveLookBack?.error ?? "no entry"}`);
    assert.equal(liveLookBack!.report!.hash, direct.hash, "live look-back hash differs from a fresh rebuild");
    assert.deepEqual(liveLookBack!.report!.counts, direct.counts);
  }
  assert.deepEqual(
    issues.get(failureIssueId)!._props.get("asfound-lookback"),
    { hash: direct.hash },
    "stored Jira look-back hash differs from the fresh rebuild",
  );
  assertEvidenceCommentCounts(world, direct.hash, failureIssueId);

  // ---- 3. Release gate: only a current, validly approved hold may pass -----
  const lots = records.filter((entry) => entry.record.kind === "lot" && entry.issueId);
  let allowedLots = 0;
  let checkedLots = 0;
  let clearLots = 0;
  for (const lotEntry of lots) {
    const lotId = lotEntry.record.data.id;
    const lotIssueId = lotEntry.issueId!;
    const state = await world.rawDb.getContainment(SITE, lotIssueId);
    const hold = state?.hold;
    const lotIssue = issues.get(lotIssueId);
    const flaggedNow = direct.results.some(
      (row) => row.lot === lotId && flagged(row),
    );
    const markerPresent =
      !!lotIssue &&
      (lotIssue.fields.labels.includes(HELD_LABEL) ||
        lotIssue._props.has("asfound-containment"));
    // A clear lot (not flagged, no hold, marker or pending release check) can
    // have no stale approval to test; the gate deliberately leaves it alone.
    // Every lot holding an approval is always checked; flagged lots without a
    // hold are checked on every lot in sampled sequences and otherwise for the
    // fixture lot.
    const approvalRelevant =
      !!hold ||
      !!state?.additionalHolds?.length ||
      markerPresent ||
      !!state?.releaseCheck;
    const relevant =
      approvalRelevant ||
      (flaggedNow && (offset % 3 === 0 || lotId === "GP-26Q4"));
    if (!relevant) {
      clearLots++;
      continue;
    }
    checkedLots++;
    const verdict = await world.releaseVerdict(lotIssueId, DONE_STATUS_ID);
    const holdCurrent =
      !!hold &&
      hold.calibrationIssueId === failureIssueId &&
      hold.calculationSemanticsVersion === CALCULATION_SEMANTICS_VERSION &&
      hold.hash === direct.hash &&
      hold.revision === freshSnapshot.revision;
    const markerOk =
      !!state &&
      !!hold &&
      !!lotIssue &&
      lotIssue.fields.labels.includes(HELD_LABEL) &&
      canonical(lotIssue._props.get("asfound-containment")) ===
        canonical(mirror(state, evidenceLinkOf(failureEntry!.issueKey!)));
    const approvedCurrent =
      holdCurrent &&
      !!hold &&
      hold.ready &&
      !!hold.signer &&
      hold.by !== hold.signer &&
      hold.by !== REMOVED_LABEL &&
      !state?.releaseCheck;
    if (verdict.result) {
      allowedLots++;
      if (holdCurrent) {
        assert(
          approvedCurrent,
          `validator ALLOWED release for lot ${lotId} without a ready current second-person approval`,
        );
        assert(markerOk, `validator ALLOWED release for lot ${lotId} with a mismatched Jira hold marker`);
      } else {
        // Only a clear lot (no hold and no marker) needs no approval.
        assert(
          !hold,
          `validator ALLOWED release for lot ${lotId} on stale or missing approval (hold hash ${hold?.hash?.slice(0, 8)} vs current ${direct.hash.slice(0, 8)}; hold revision ${hold?.revision?.slice(0, 8)} vs current ${freshSnapshot.revision.slice(0, 8)})`,
        );
        assert(
          !state?.additionalHolds?.length && !markerPresent,
          `validator ALLOWED release for lot ${lotId} with an unresolved hold marker`,
        );
        assert(
          !flaggedNow,
          `validator ALLOWED release for flagged lot ${lotId} without a current approved hold`,
        );
      }
    }
    if (hold && !holdCurrent) {
      assert.equal(
        verdict.result,
        false,
        `stale approval was ALLOWED for lot ${lotId}`,
      );
    }
    if (
      approvedCurrent &&
      markerOk &&
      hold!.by !== FIXTURE_HOLDER &&
      direct.lots.some((lot) => lot.lot === lotId)
    ) {
      assert.equal(
        verdict.result,
        true,
        `validator refused a current approved hold for lot ${lotId}: ${verdict.errorMessage}`,
      );
    }
  }
  trace.push(
    `  verified ${checkedLots} relevant lots (${clearLots} clear); validator allowed ${allowedLots}`,
  );

  // ---- 4. No lost approval, proposal, notice or withdrawal -----------------
  for (const [lotId, facts] of ledger.holds) {
    const state = await db.getContainment(SITE, facts[0].lotIssueId);
    assert(state?.hold, `lost the hold for lot ${lotId}`);
    const hold = state!.hold;
    // Check the stored generation's own facts, never a skipped comparison: a
    // changed generation has to be a recorded re-hold the ledger saw succeed.
    const matching = facts.filter((fact) => fact.generation === hold.generation);
    if (!matching.length) {
      const last = facts[facts.length - 1];
      assert.fail(
        `hold for lot ${lotId} changed generation without a recorded re-hold (recorded ${last.generation.slice(0, 8)} by ${last.by}${last.signer ? ` signed by ${last.signer}` : ""}; stored ${hold.generation.slice(0, 8)} by ${hold.by}${hold.signer ? ` signed by ${hold.signer}` : ""}, ready=${hold.ready})`,
      );
    }
    const holder = matching[matching.length - 1];
    assert.equal(hold.by, holder.by, `hold for lot ${lotId} changed holder`);
    const signed = matching.find((fact) => fact.signer);
    if (signed) {
      assert.equal(hold.signer, signed.signer, `lost second-person approval for lot ${lotId}`);
      assert.notEqual(hold.by, hold.signer, `self-approval recorded for lot ${lotId}`);
    }
  }
  const onsetState = (
    await db.getContainment(SITE, onsetKey(FAILURE_ID))
  )?.onset;
  if (ledger.onsetApproved) {
    assert(onsetState, "lost saved onset state after approval");
    const generation = ledger.onsetApproved;
    assert(
      onsetState!.revision === generation ||
        onsetState!.approval?.generation === generation,
      `lost approved onset generation ${generation.slice(0, 8)}`,
    );
  }
  if (ledger.onsetProposed) {
    assert(onsetState, "lost saved onset state after proposal");
    assert.equal(
      onsetState!.proposal?.generation,
      ledger.onsetProposed,
      `lost onset proposal ${ledger.onsetProposed.slice(0, 8)}`,
    );
  }
  for (const fact of ledger.notices) {
    const issue = issues.get(fact.issueId);
    assert(issue, `lost drafted notice issue ${fact.issueId}`);
    const state = await db.getContainment(SITE, fact.lotIssueId);
    const latest = ledger.latestNotice.get(
      records.find((entry) => entry.issueId === fact.lotIssueId)?.record.data.id ?? "",
    );
    const isLatest = latest?.issueId === fact.issueId;
    if (isLatest) {
      const referenced =
        state?.notice?.issueId === fact.issueId ||
        state?.withdrawals?.some((entry) => entry.issueId === fact.issueId);
      assert(
        referenced,
        `latest drafted notice ${fact.issueId} is no longer recorded on lot ${fact.lotIssueId}`,
      );
      assert(issue!.fields.labels.includes("asfound-draft-notice"));
    }
  }
  for (const fact of ledger.withdrawn) {
    const state = await db.getContainment(SITE, fact.lotIssueId);
    const withdrawal = state?.withdrawals?.find((entry) => entry.issueId === fact.issueId);
    assert(withdrawal?.ready, `lost withdrawal ${fact.issueId}`);
    const issue = issues.get(fact.issueId);
    assert(issue, `withdrawn notice issue ${fact.issueId} disappeared`);
    assert(issue!.fields.labels.includes("asfound-notice-withdrawn"));
  }
}

// ---------------------------------------------------------------------------
// Directed claim-insert sequences: deterministic coverage of the lost SQL
// acknowledgement on the evidence claim insert (writeEvidence recovery).
// ---------------------------------------------------------------------------

async function directedReconcile(world: World, trace: string[]): Promise<void> {
  await world.reconcile();
  trace.push("  directed reconcile -> ok");
}

async function directedLookBack(world: World, trace: string[]): Promise<void> {
  const reply = await world.invokeAdmin("runLookBack");
  trace.push(`  directed runLookBack -> ${reply.ok ? "ok" : `refused: ${reply.error}`}`);
  assert.equal(reply.ok, true, `directed runLookBack failed: ${reply.error}`);
}

async function directedPolicyFlip(world: World, trace: string[]): Promise<void> {
  const current = await world.rawDb.getSettings(SITE);
  assert(current, "settings missing before a directed policy flip");
  const next = current.policy === "step" ? "bounded" : "step";
  const reply = await world.invokeAdmin("saveSettings", {
    settingsVersion: settingsVersion(current),
    projectId: current.projectId,
    issueTypeId: current.issueTypeId,
    linkTypeId: current.linkTypeId,
    policy: next,
    writeBack: current.writeBack ?? "system",
    releaseStatus: current.releaseStatus ?? LEGACY_RELEASE_STATUS,
  });
  trace.push(
    `  directed saveSettings policy ${current.policy} -> ${next} -> ${reply.ok ? "ok" : `refused: ${reply.error}`}`,
  );
  assert.equal(reply.ok, true, `directed policy flip failed: ${reply.error}`);
}

async function directedSwap(world: World, trace: string[]): Promise<void> {
  const base = await observeBase(world);
  const byId = new Map(base.snapshot.lab.measurements.map((row) => [row.id, row]));
  const first = byId.get("GP-BAL01-03");
  const second = byId.get("GP-BAL01-20");
  assert(first && second, "the corrected-export swap pair is missing");
  const reply = await world.invokeLab(
    "saveMeasurements",
    {
      revision: base.revision,
      rows: [
        { ...first, value: second.value },
        { ...second, value: first.value },
      ],
    },
    extFor(base.failureIssueId),
    "account-member",
  );
  trace.push(`  directed corrected-export swap -> ${reply.ok ? "ok" : `refused: ${reply.error}`}`);
  assert.equal(reply.ok, true, `directed swap failed: ${reply.error}`);
}

async function runDirectedSequence(
  world: World,
  trace: string[],
  variant: number,
): Promise<number> {
  world.faults.rate = 0;
  world.faults.disarm();
  let operations = 0;
  const claimFault = {
    call: "sql" as const,
    target: "INSERT IGNORE INTO asfound_evidence_posts",
    mode: "after" as const,
  };
  trace.push(`directed claim-insert fault variant ${variant}`);
  switch (variant % DIRECTED_VARIANTS) {
    case 0:
      // Reconcile claims and posts the first evidence comment.
      world.faults.plan(claimFault);
      world.faults.arm();
      await directedReconcile(world, trace);
      operations++;
      break;
    case 1:
      // The admin look-back run claims and posts through writeEvidence.
      world.faults.plan(claimFault);
      world.faults.arm();
      await directedLookBack(world, trace);
      operations++;
      break;
    case 2:
      // A baseline look-back publishes evidence, a corrected export changes the
      // hash, then the new hash's claim insert loses its acknowledgement.
      await directedLookBack(world, trace);
      await directedSwap(world, trace);
      operations += 2;
      world.faults.plan(claimFault);
      world.faults.arm();
      await directedReconcile(world, trace);
      operations++;
      break;
    case 3:
      // A policy flip changes the report before the faulted look-back run.
      await directedPolicyFlip(world, trace);
      operations++;
      world.faults.plan(claimFault);
      world.faults.arm();
      await directedLookBack(world, trace);
      operations++;
      break;
    default:
      // A policy flip and a correction both move the evidence hash.
      await directedPolicyFlip(world, trace);
      await directedSwap(world, trace);
      operations += 2;
      world.faults.plan(claimFault);
      world.faults.arm();
      await directedReconcile(world, trace);
      operations++;
      break;
  }
  assert(
    world.faults.fired.some(
      (fault) =>
        fault.call === "sql" &&
        fault.mode === "after" &&
        fault.target === "INSERT IGNORE INTO asfound_evidence_posts",
    ),
    `directed sequence variant ${variant} did not reach the evidence claim insert`,
  );
  return operations;
}

// ---------------------------------------------------------------------------
// Template: one clean prepared mass-v3 world, replayed for each ready sequence
// ---------------------------------------------------------------------------

async function buildTemplate(): Promise<TemplateState> {
  const sql = new MemSql(true);
  const state: WorldState = {
    issues: new Map(),
    workflow: initialWorkflow(),
    nextId: 60000,
    nextCommentId: 95000,
    actor: "account-admin",
    evidencePosts: [],
  };
  const world = buildWorld(rngFor(0x7e4a7e), { sql, state });
  const admin = async (name: string, payload: unknown = {}, actor = "account-admin") => {
    const reply = await world.invokeAdmin(name, payload, actor);
    assert.equal(reply.ok, true, `${name} failed while building the template: ${reply.error}`);
    return reply;
  };
  let prepared = false;
  for (let attempt = 0; attempt < 5 && !prepared; attempt++) {
    const reply = await world.invokeAdmin("prepareStorage");
    prepared = reply.ok;
  }
  assert(prepared, "template storage was not prepared");
  const boot = await admin("bootstrap");
  const value = boot.value as unknown as BootstrapValue;
  await admin("saveSettings", {
    settingsVersion: value.settingsVersion,
    projectId: PROJECT_ID,
    issueTypeId: ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  });
  let done = false;
  let operation: string | undefined;
  for (let step = 0; step < 80 && !done; step++) {
    const reply = await world.invokeAdmin(
      "createSample",
      operation ? { operation } : { sample: "mass-v3", projectId: PROJECT_ID },
    );
    assert.equal(reply.ok, true, `template createSample failed: ${reply.error}`);
    const chunk = reply.value as { done?: boolean; operation?: string };
    if (chunk.done) done = true;
    else operation = chunk.operation ?? operation;
  }
  assert(done, "template sample was not created");
  return captureTemplate(world);
}

// ---------------------------------------------------------------------------
// The seeded gauntlet
// ---------------------------------------------------------------------------

const WORKER_TAG = "recovery-fuzz-worker";
const GAUNTLET_TIMEOUT_MS = 180_000;
const WORKER_TIMEOUT_MS = 170_000;
const REGRESSION_TIMEOUT_MS = 60_000;

interface BatchSummary {
  failures: string[];
  operations: number;
  injectedFaults: number;
  setupSequences: number;
  readySequences: number;
  directedSequences: number;
}

async function runBatch(offsets: number[]): Promise<BatchSummary> {
  const template = await buildTemplate();
  const summary: BatchSummary = {
    failures: [],
    operations: 0,
    injectedFaults: 0,
    setupSequences: 0,
    readySequences: 0,
    directedSequences: 0,
  };
  for (const offset of offsets) {
    const seed = DEFAULT_FUZZ_SEED + offset;
    const trace: string[] = [];
    let kind = "ready";
    let world: World | undefined;
    let loggedFaults = 0;
    try {
      const rng = rngFor(seed);
      const ledger = emptyLedger();
      if (isDirectedOffset(offset)) {
        kind = "directed";
        world = cloneWorld(template, rng);
        trace.push(`seed ${seed} (offset ${offset}) kind=directed variant=${offset - DIRECTED_BASE_OFFSET}`);
        summary.operations += await runDirectedSequence(
          world,
          trace,
          offset - DIRECTED_BASE_OFFSET,
        );
        summary.directedSequences++;
      } else {
        kind = rng() < 0.1 ? "setup" : "ready";
        world = kind === "setup" ? emptyWorld(rng) : cloneWorld(template, rng);
        trace.push(`seed ${seed} (offset ${offset}) kind=${kind}`);
        if (kind === "setup") {
          summary.operations += await runSetupSequence(world, rng, trace);
          summary.setupSequences++;
        } else {
          summary.operations += await runReadySequence(world, rng, ledger, trace, offset);
          summary.readySequences++;
        }
      }
      summary.injectedFaults += world.faults.fired.length;
      for (const fault of world.faults.fired)
        trace.push(
          `fault ${fault.call} ${fault.mode} ${fault.target}${fault.status ? ` (${fault.status})` : ""}`,
        );
      loggedFaults = world.faults.fired.length;
      await drain(world, trace, offset % 5 === 0 || kind === "setup");
      await verifyInvariants(world, ledger, trace, offset);
    } catch (error: unknown) {
      for (const fault of (world?.faults.fired ?? []).slice(loggedFaults))
        trace.push(
          `fault ${fault.call} ${fault.mode} ${fault.target}${fault.status ? ` (${fault.status})` : ""}`,
        );
      summary.failures.push(
        `seed ${seed} (offset ${offset}, ${kind}) failed: ${error instanceof Error ? error.message : String(error)}\n  trace:\n    ${trace.join("\n    ")}`,
      );
    }
  }
  return summary;
}

function runWorker(
  offsets: number[],
  timeoutMs = WORKER_TIMEOUT_MS,
): Promise<BatchSummary> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { tag: WORKER_TAG, offsets },
    });
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      action();
    };
    timer = setTimeout(() => {
      finish(() =>
        reject(
          new Error(
            `recovery fuzz worker timed out after ${timeoutMs} ms on seeds ${offsets.join(",")}`,
          ),
        ),
      );
      void worker.terminate();
    }, timeoutMs);
    worker.once(
      "message",
      (message: { ok: boolean; summary?: BatchSummary; error?: string }) => {
        finish(() => {
          if (message.ok && message.summary) resolve(message.summary);
          else reject(new Error(message.error ?? "recovery fuzz worker failed"));
        });
      },
    );
    worker.once("error", (error) => finish(() => reject(error)));
    worker.once("exit", (code) => {
      finish(() => reject(new Error(`recovery fuzz worker exited with code ${code}`)));
    });
  });
}

function workerCountFor(offsets: number[]): number {
  const requested = Number(process.env.RECOVERY_FUZZ_WORKERS ?? NaN);
  // Capped at four workers so the file keeps within its runtime budget on a
  // four-core machine; the main thread only awaits the workers.
  const natural = Number.isFinite(requested)
    ? requested
    : Math.min(4, Math.max(1, availableParallelism()));
  return Math.max(1, Math.min(offsets.length, natural));
}

async function prepareEmptyLab(world: World): Promise<void> {
  world.faults.disarm();
  let prepared = false;
  for (let attempt = 0; attempt < 12 && !prepared; attempt++)
    prepared = (await world.invokeAdmin("prepareStorage")).ok;
  assert(prepared, "storage was not prepared");
  const boot = await world.invokeAdmin("bootstrap");
  assert(boot.ok, boot.error);
  const value = boot.value as unknown as BootstrapValue;
  const saved = await world.invokeAdmin("saveSettings", {
    settingsVersion: value.settingsVersion,
    projectId: PROJECT_ID,
    issueTypeId: ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  });
  assert.equal(saved.ok, true, saved.error);
}

if (
  !isMainThread &&
  (workerData as { tag?: string } | null | undefined)?.tag === WORKER_TAG
) {
  const offsets = (workerData as { offsets: number[] }).offsets;
  void runBatch(offsets).then(
    (summary) => parentPort?.postMessage({ ok: true, summary }),
    (error: unknown) =>
      parentPort?.postMessage({
        ok: false,
        error: error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error),
      }),
  );
} else {
  describe("recovery fuzz gauntlet", () => {
    test(
      "seeded interruption and recovery sequences keep release safety invariants",
      { timeout: GAUNTLET_TIMEOUT_MS },
      async (context) => {
        const started = Date.now();
        const offsets = requestedOffsets();
        const workers = workerCountFor(offsets);
        let summaries: BatchSummary[];
        if (workers <= 1) {
          summaries = [await runBatch(offsets)];
        } else {
          const chunks = Array.from({ length: workers }, () => [] as number[]);
          offsets.forEach((offset, index) => chunks[index % workers].push(offset));
          summaries = await Promise.all(chunks.map((chunk) => runWorker(chunk)));
        }
        const failures = summaries.flatMap((summary) => summary.failures);
        const operations = summaries.reduce((sum, summary) => sum + summary.operations, 0);
        const injectedFaults = summaries.reduce((sum, summary) => sum + summary.injectedFaults, 0);
        const setupSequences = summaries.reduce((sum, summary) => sum + summary.setupSequences, 0);
        const readySequences = summaries.reduce((sum, summary) => sum + summary.readySequences, 0);
        const directedSequences = summaries.reduce((sum, summary) => sum + summary.directedSequences, 0);
        const elapsed = Date.now() - started;
        context.diagnostic(
          `recovery fuzz: ${offsets.length} sequences (${setupSequences} from empty setup, ${readySequences} from a prepared lab, ${directedSequences} directed claim-insert) across ${workers} worker${workers === 1 ? "" : "s"}, ${operations} operations, ${injectedFaults} injected faults, ${elapsed} ms`,
        );
        if (failures.length) {
          assert.fail(
            `${failures.length} of ${offsets.length} sequences failed:\n\n${failures.slice(0, 12).join("\n\n")}`,
          );
        }
      },
    );

    test("a definitive create refusal whose claim cleanup is interrupted still allows a clean retry", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      // Regression for recovery-fuzz seed 28: a 403 create refusal followed by
      // an interrupted claim cleanup must not strand sample creation.
      const world = emptyWorld(rngFor(424242));
      await prepareEmptyLab(world);
      world.faults.rate = 0;
      world.faults.plan({
        call: "jira",
        target: "POST /rest/api/3/issue",
        mode: "before",
        status: 403,
      });
      world.faults.plan({
        call: "sql",
        target: "DELETE FROM asfound_records",
        mode: "before",
      });
      world.faults.arm();
      const first = await world.invokeAdmin("createSample", {
        sample: "mass-v3",
        projectId: PROJECT_ID,
      });
      assert.equal(first.ok, false, "the refused create must report failure");
      world.faults.disarm();
      let done = false;
      let operation: string | undefined;
      for (let step = 0; step < 90 && !done; step++) {
        const reply = await world.invokeAdmin(
          "createSample",
          operation
            ? { operation }
            : { sample: "mass-v3", projectId: PROJECT_ID },
        );
        assert.equal(reply.ok, true, `retry failed at step ${step}: ${reply.error}`);
        const chunk = reply.value as { done?: boolean; operation?: string };
        if (chunk.done) done = true;
        else operation = chunk.operation ?? operation;
      }
      assert.equal(done, true, "sample creation did not finish after retry");
      const records = await world.rawDb.listRecords(SITE);
      assert.equal(records.length, sampleRecords(SAMPLE).length);
      const mirrored = records.filter(
        (entry) =>
          entry.record.kind === "instrument" ||
          entry.record.kind === "lot" ||
          (entry.record.kind === "calibration" &&
            entry.record.data.result === "fail"),
      );
      assert(
        records.every((entry) => entry.ready),
        "every sample record is ready",
      );
      assert(
        mirrored.every((entry) => entry.issueId),
        "every mirrored sample record is mapped",
      );
      const recordIssues = [...world.state.issues.values()].filter((issue) =>
        issue._props.has("asfound"),
      );
      assert.equal(
        recordIssues.length,
        mirrored.length,
        "one Jira issue per mirrored record and no orphan",
      );
      const eventTickets = [...world.state.issues.values()].filter((issue) =>
        issue._props.has("asfound-event"),
      );
      assert.equal(eventTickets.length, SAMPLE.events.length);
    });

    test("a lost SQL acknowledgement on the evidence claim insert recovers during reconciliation without duplicate comments", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      // The claim insert committed before its timeout, and reconciliation must
      // adopt that own claim instead of stranding the evidence as an unknown
      // outcome.
      const template = await buildTemplate();
      const world = cloneWorld(template, rngFor(987654));
      const records = await world.rawDb.listRecords(SITE);
      const failure = records.find(
        (entry) =>
          entry.record.kind === "calibration" &&
          entry.record.data.id === FAILURE_ID,
      )!;
      assert.ok(failure.issueId);
      const failureIssue = () => world.state.issues.get(failure.issueId!)!;
      world.faults.rate = 0;
      world.faults.plan({
        call: "sql",
        target: "INSERT IGNORE INTO asfound_evidence_posts",
        mode: "after",
      });
      world.faults.arm();
      await world.reconcile();
      world.faults.disarm();
      assert.equal(
        world.faults.fired.filter(
          (fault) =>
            fault.call === "sql" &&
            fault.target === "INSERT IGNORE INTO asfound_evidence_posts",
        ).length,
        1,
        "the claim insert fault fired",
      );
      const observed = await observe(world);
      const text = (comment: { body: unknown }) => JSON.stringify(comment.body);
      assert.equal(
        failureIssue()._comments.filter((comment) =>
          text(comment).includes(observed.hash),
        ).length,
        1,
        "the current evidence comment is posted exactly once",
      );
      assert.equal(world.state.evidencePosts.length, 1, "exactly one evidence POST was sent");
      const commentsAfterFirst = failureIssue()._comments.length;
      await world.rawDb.saveReconcileStamp(SITE, null);
      await world.reconcile();
      assert.equal(
        failureIssue()._comments.length,
        commentsAfterFirst,
        "a second reconcile adds no duplicate comment",
      );
      const claims = await world.rawDb.listEvidenceClaims(SITE, failure.issueId!);
      assert(claims.length > 0);
      assert(
        claims.every((claim) => claim.commentId !== undefined),
        "no unacknowledged evidence claim remains",
      );

      // Another writer's unacknowledged claim is still never taken over.
      const foreign = cloneWorld(template, rngFor(987655));
      const foreignObserved = await observe(foreign);
      await foreign.sql.execute(
        "INSERT INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner) VALUES (?, ?, ?, ?)",
        [SITE, failure.issueId!, foreignObserved.hash, "another-writer"],
      );
      await assert.rejects(
        foreign.reconcile(),
        /unknown outcome or is pending visibility/i,
      );
    });

    test("a claim-insert fault while a foreign pending claim exists rethrows and never posts evidence", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      // The foreign claim appears after this call read its claim snapshot and
      // before its INSERT IGNORE runs, as a concurrent writer would. The
      // read-back finds only that foreign owner, so the original error must be
      // rethrown (the owner guard is what rejects adopting it).
      const template = await buildTemplate();
      const world = cloneWorld(template, rngFor(987656));
      const records = await world.rawDb.listRecords(SITE);
      const failure = records.find(
        (entry) =>
          entry.record.kind === "calibration" &&
          entry.record.data.id === FAILURE_ID,
      )!;
      assert.ok(failure.issueId);
      const observed = await observe(world);
      world.faults.rate = 0;
      world.faults.plan({
        call: "sql",
        target: "INSERT IGNORE INTO asfound_evidence_posts",
        mode: "after",
        onFire: () => {
          world.sql.db
            .prepare(
              "INSERT INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner) VALUES (?, ?, ?, ?)",
            )
            .run(SITE, failure.issueId!, observed.hash, "another-writer");
        },
      });
      world.faults.arm();
      await assert.rejects(
        world.reconcile(),
        /Simulated SQL timeout after INSERT IGNORE INTO asfound_evidence_posts/,
      );
      world.faults.disarm();
      assert.equal(
        world.faults.fired.filter(
          (fault) =>
            fault.call === "sql" &&
            fault.target === "INSERT IGNORE INTO asfound_evidence_posts",
        ).length,
        1,
        "the claim insert fault fired",
      );
      assert.equal(
        world.state.evidencePosts.length,
        0,
        "no evidence comment is posted while a foreign claim is pending",
      );
      const issue = world.state.issues.get(failure.issueId!)!;
      assert.equal(
        issue._comments.filter(
          (comment) => evidenceHash(comment.body as AdfNode | undefined) === observed.hash,
        ).length,
        0,
        "no current-evidence comment exists",
      );
      const claims = await world.rawDb.listEvidenceClaims(SITE, failure.issueId!);
      const foreign = claims.find((claim) => claim.hash === observed.hash);
      assert(foreign, "the foreign claim is still recorded");
      assert.equal(foreign!.owner, "another-writer", "the foreign claim owner is untouched");
      assert.equal(foreign!.commentId, undefined, "the foreign claim stays unacknowledged");
    });

    test("an interrupted claim write restores the previous ready record", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      const world = emptyWorld(rngFor(424243));
      await prepareEmptyLab(world);
      const first = sampleRecords(SAMPLE)[0];
      assert.equal(first.kind, "instrument");
      // A ready instrument without a work item is next again; the create path
      // keeps it as the previous record and restores it if its new claim write
      // is interrupted.
      await world.rawDb.putRecord(SITE, first, undefined, undefined, true);
      await world.rawDb.setSampleChoice(SITE, "mass-v3", "00000000-0000-4000-8000-000000000001");
      world.faults.rate = 0;
      // The claim write commits then loses its acknowledgement; the first
      // compensating restore fails before executing, the second succeeds.
      world.faults.plan({
        call: "sql",
        target: "INSERT INTO asfound_records",
        mode: "after",
      });
      world.faults.plan({
        call: "sql",
        target: "INSERT INTO asfound_records",
        mode: "before",
      });
      world.faults.arm();
      await assert.rejects(
        world.service.createSample(SITE, SAMPLE, { projectId: PROJECT_ID }),
        /Simulated SQL timeout after INSERT INTO asfound_records/,
      );
      assert.equal(world.state.issues.size, 0, "no Jira issue was created");
      const restored = (await world.rawDb.listRecords(SITE)).find(
        (entry) => identityOf(entry.record) === identityOf(first),
      );
      assert(restored, "the previous record is still mapped");
      assert.equal(restored!.ready, true, "the previous ready record was restored");
      assert.equal(restored!.issueId, undefined, "the restored record keeps no work item");
      assert(canonical(restored!.record) === canonical(first), "the restored record is unchanged");
      assert.equal(
        world.faults.fired.filter(
          (fault) => fault.call === "sql" && fault.target === "INSERT INTO asfound_records",
        ).length,
        2,
        "the claim fault and the first failing restore attempt fired",
      );
      world.faults.disarm();
      let done = false;
      for (let step = 0; step < 90 && !done; step++) {
        const chunk = await world.service.createSample(SITE, SAMPLE, {
          projectId: PROJECT_ID,
        });
        if (chunk.done) done = true;
      }
      assert.equal(done, true, "sample creation did not finish after the restored record");
      const records = await world.rawDb.listRecords(SITE);
      assert.equal(records.length, sampleRecords(SAMPLE).length);
      assert(records.every((entry) => entry.ready), "every sample record is ready");
    });

    test("a create refusal whose cleanup fails three times still reports the Jira refusal on the last attempt", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      const world = emptyWorld(rngFor(424244));
      await prepareEmptyLab(world);
      world.faults.rate = 0;
      world.faults.plan({
        call: "jira",
        target: "POST /rest/api/3/issue",
        mode: "before",
        status: 403,
      });
      for (let attempt = 0; attempt < 3; attempt++)
        world.faults.plan({
          call: "sql",
          target: "DELETE FROM asfound_records",
          mode: "before",
        });
      world.faults.arm();
      await assert.rejects(
        world.service.createSample(SITE, SAMPLE, { projectId: PROJECT_ID }),
        /Simulated Jira refusal before POST \/rest\/api\/3\/issue/,
        "the original Jira refusal is reported after the fourth attempt succeeds",
      );
      assert.equal(
        world.faults.fired.filter(
          (fault) => fault.call === "sql" && fault.target === "DELETE FROM asfound_records",
        ).length,
        3,
        "three cleanup attempts failed before the fourth succeeded",
      );
      assert.equal(
        (await world.rawDb.listRecords(SITE)).length,
        0,
        "the pending claim was released by the fourth attempt",
      );
      world.faults.disarm();
      let done = false;
      for (let step = 0; step < 90 && !done; step++) {
        const chunk = await world.service.createSample(SITE, SAMPLE, {
          projectId: PROJECT_ID,
        });
        if (chunk.done) done = true;
      }
      assert.equal(done, true, "sample creation did not finish after the refused create");
    });

    test("a create refusal whose cleanup fails four times reports the cleanup SQL error", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      const world = emptyWorld(rngFor(424245));
      await prepareEmptyLab(world);
      world.faults.rate = 0;
      world.faults.plan({
        call: "jira",
        target: "POST /rest/api/3/issue",
        mode: "before",
        status: 403,
      });
      for (let attempt = 0; attempt < 4; attempt++)
        world.faults.plan({
          call: "sql",
          target: "DELETE FROM asfound_records",
          mode: "before",
        });
      world.faults.arm();
      await assert.rejects(
        world.service.createSample(SITE, SAMPLE, { projectId: PROJECT_ID }),
        /Simulated SQL timeout before DELETE FROM asfound_records/,
        "after four failed cleanup attempts the cleanup SQL error is thrown",
      );
      assert.equal(
        world.faults.fired.filter(
          (fault) => fault.call === "sql" && fault.target === "DELETE FROM asfound_records",
        ).length,
        4,
        "all four cleanup attempts were made",
      );
      assert.equal(
        (await world.rawDb.listRecords(SITE)).length,
        1,
        "the pending claim remains after the exhausted cleanup",
      );
    });

    test("a re-hold of the fixture lot whose containment write loses its acknowledgement is refused, stays unapproved and recovers on retry", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      // Regression for soak seed 2204235226: a ready fixture hold is renewed on
      // every hold, so a re-hold whose first or final containment write commits
      // before its timeout leaves a new generation behind a refused reply.
      const template = await buildTemplate();
      for (const [signFirst, lostWrite] of [[false, 1], [true, 1], [false, 2]] as const) {
        const world = cloneWorld(template, rngFor(2204235226));
        world.faults.rate = 0;
        const trace: string[] = [];
        const ledger = emptyLedger();
        const scripted = (values: number[]) => () => {
          const value = values.shift();
          assert(value !== undefined, "the scripted draws ran out");
          return value;
        };
        const ctx: OpContext = { world, rng: scripted([]), ledger, history: { panels: [] }, trace, seed: 0 };
        const observed = await observe(world);
        const lotId = "GP-26Q4";
        const lotPick = (observed.lots.indexOf(lotId) + 0.5) / observed.lots.length;
        const lotIssue = await lotIssueId(world, lotId);
        const extension = extFor(observed.failureIssueId);
        // Lot, fresh reference, account-member, a single call.
        ctx.rng = scripted([lotPick, 0.9, 0.1, 0.9]);
        world.faults.arm();
        await runHold(ctx, "hold");
        const first = (await world.rawDb.getContainment(SITE, lotIssue))!.hold!;
        assert.equal(first.ready, true, "the first hold finished");
        assert.equal(first.by, FIXTURE_HOLDER);
        if (signFirst) {
          const signed = await world.invokeLab(
            "signRelease",
            { lotId, hash: observed.hash, revision: observed.revision },
            extension,
            "account-signer",
          );
          assert.equal(signed.ok, true, `signRelease failed: ${signed.error}`);
          await noteHold(ctx, lotId, "account-signer", "sign");
        }
        let containmentWrites = 0;
        const beginSql = world.faults.beginSql.bind(world.faults);
        world.faults.beginSql = (statement: string) => {
          if (
            !statement.trim().startsWith("INSERT INTO asfound_containment") ||
            ++containmentWrites !== lostWrite
          )
            return beginSql(statement);
          const record: FaultRecord = { call: "sql", target: "INSERT INTO asfound_containment", mode: "after" };
          world.faults.fired.push(record);
          return record;
        };
        // The same draws plus no retry after the refusal.
        ctx.rng = scripted([lotPick, 0.9, 0.1, 0.9, 0.9]);
        await runHold(ctx, "hold");
        world.faults.beginSql = beginSql;
        world.faults.disarm();
        assert(
          trace.some((line) => line.includes("-> refused:")),
          "the re-hold whose write lost its acknowledgement was refused",
        );
        const stranded = (await world.rawDb.getContainment(SITE, lotIssue))!.hold!;
        assert.notEqual(stranded.generation, first.generation, "the re-hold renewed the generation");
        assert.equal(stranded.ready, lostWrite === 2, "only a lost final write leaves the renewed generation ready");
        assert.equal(stranded.signer, undefined, "the renewed generation carries no approval");
        const verdict = await world.releaseVerdict(lotIssue, DONE_STATUS_ID);
        assert.equal(verdict.result, false, "release stays refused on the interrupted re-hold");
        await drain(world, trace, false);
        await verifyInvariants(world, ledger, trace, 0);
        const retry = await world.invokeLab(
          "holdLot",
          { lotId, hash: observed.hash, revision: observed.revision },
          extension,
          "account-member",
        );
        assert.equal(retry.ok, true, `the clean retry failed: ${retry.error}`);
        const resumed = (await world.rawDb.getContainment(SITE, lotIssue))!.hold!;
        if (lostWrite === 1)
          assert.equal(resumed.generation, stranded.generation, "the retry resumed the interrupted generation");
        assert.equal(resumed.ready, true, "the retry finished the hold");
      }
    });

    test("soak seeds 2204235226, 2204235390 and 2204235444 keep the hold ledger consistent", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      // A lost acknowledgement on a fixture re-hold, and the fixture hold an
      // onset approval rebinds after a signed approval and a corrected export.
      const summary = await runBatch(
        [2204235226, 2204235390, 2204235444].map((seed) => seed - DEFAULT_FUZZ_SEED),
      );
      assert.deepEqual(summary.failures, []);
    });

    test("approving the sample onset after signing the fixture hold and correcting the export records the fixture rebind", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      // Directed coverage for the second oracle gap, independent of draw order:
      // sign the fixture hold, apply the corrected-export swap, propose and
      // approve the onset, and the approved rebind moves the lot to a new
      // unsigned generation on the corrected evidence.
      const template = await buildTemplate();
      const world = cloneWorld(template, rngFor(2204235390));
      world.faults.rate = 0;
      const trace: string[] = [];
      const ledger = emptyLedger();
      const ctx: OpContext = { world, rng: () => 0.5, ledger, history: { panels: [] }, trace, seed: 0 };
      const observed = await observe(world);
      const lotId = FIXTURE_HOLD_LOT;
      const lotIssue = await lotIssueId(world, lotId);
      const extension = extFor(observed.failureIssueId);
      const signed = await world.invokeLab(
        "signRelease",
        { lotId, hash: observed.hash, revision: observed.revision },
        extension,
        "account-signer",
      );
      assert.equal(signed.ok, true, `signRelease failed: ${signed.error}`);
      await noteHold(ctx, lotId, "account-signer", "sign");
      const signedHold = (await world.rawDb.getContainment(SITE, lotIssue))!.hold!;
      assert.equal(signedHold.by, FIXTURE_HOLDER);
      assert.equal(signedHold.signer, "account-signer");
      await runSwap(ctx, true);
      const swapped = await observe(world);
      assert.notEqual(swapped.hash, observed.hash, "the corrected-export swap moved the evidence");
      await runOnsetPropose(ctx);
      await runOnsetApprove(ctx);
      const onset = (await world.rawDb.getContainment(SITE, onsetKey(FAILURE_ID)))?.onset;
      assert.equal(onset?.approval?.phase, "complete", "the onset approval and fixture rebind finished");
      const rebound = (await world.rawDb.getContainment(SITE, lotIssue))!.hold!;
      assert.notEqual(rebound.generation, signedHold.generation, "the fixture hold moved to a new generation");
      assert.equal(rebound.by, FIXTURE_HOLDER);
      assert.equal(rebound.signer, undefined, "the rebind is unsigned");
      assert.equal(rebound.ready, true);
      const reboundEvidence = await observe(world);
      assert.notEqual(reboundEvidence.hash, swapped.hash, "the approved onset moved the evidence");
      assert.equal(rebound.hash, reboundEvidence.hash, "the fixture hold was rebound to the approved evidence");
      await drain(world, trace, false);
      await verifyInvariants(world, ledger, trace, 0);
    });

    test("the sweep flags a missing approval for review without moving the lot and leaves a bound legitimate release alone", { timeout: REGRESSION_TIMEOUT_MS }, async () => {
      const template = await buildTemplate();
      const world = cloneWorld(template, rngFor(2204239999));
      world.faults.rate = 0;
      world.faults.disarm();
      const observed = await observe(world);
      const lots = await Promise.all(
        observed.lots.map(async (lotId) => ({
          lotId,
          issueId: await lotIssueId(world, lotId),
        })),
      );
      assert(lots.length >= 2, "template needs at least two lots");
      const [legit, bypass] = lots;
      const held = await world.invokeLab(
        "holdLot",
        { lotId: legit.lotId, hash: observed.hash, revision: observed.revision },
        extFor(observed.failureIssueId),
        "account-member",
      );
      assert.equal(held.ok, true, `hold failed: ${held.error}`);
      const signed = await world.invokeLab(
        "signRelease",
        { lotId: legit.lotId, hash: observed.hash, revision: observed.revision },
        extFor(observed.failureIssueId),
        "account-signer",
      );
      assert.equal(signed.ok, true, `sign failed: ${signed.error}`);
      const allowed = await world.rawDb.getContainment(SITE, legit.issueId);
      assert(allowed?.hold?.ready, "legit lot hold is not ready");
      const verdict = await world.releaseVerdict(legit.issueId, DONE_STATUS_ID);
      assert.equal(verdict.result, true, "validator refused a current signed hold");
      const verified = (await world.rawDb.getContainment(SITE, legit.issueId))
        ?.verifiedRelease;
      assert.ok(verified, "validator allow did not record verifiedRelease");
      assert.equal(verified!.generation, allowed!.hold!.generation);
      const entry = Date.now() + 30_000;
      const markDone = (issueId: string) => {
        const issue = world.state.issues.get(issueId)!;
        issue.fields.status = { id: DONE_STATUS_ID, name: "Done" };
        issue._changelog = [
          ...(issue._changelog ?? []),
          {
            created: new Date(entry).toISOString(),
            items: [
              {
                field: "status",
                fieldId: "status",
                from: "1",
                fromString: "To Do",
                to: DONE_STATUS_ID,
                toString: "Done",
              },
            ],
          },
        ];
      };
      markDone(legit.issueId);
      markDone(bypass.issueId);
      const runs = Math.ceil(lots.length / 5);
      for (let run = 0; run < runs; run++) await world.sweep();
      const legitIssue = world.state.issues.get(legit.issueId)!;
      const bypassIssue = world.state.issues.get(bypass.issueId)!;
      assert.equal(legitIssue.fields.status.name, "Done", "sweep moved the bound lot back");
      assert.equal(bypassIssue.fields.status.name, "Done", "sweep moved the bypass lot back");
      assert.equal(
        legitIssue.fields.labels.includes(RELEASE_REVIEW_LABEL),
        false,
        "an entry-bound legitimate release was labelled",
      );
      assert.equal(
        legitIssue._comments.some((comment) =>
          JSON.stringify(comment.body).includes("could not confirm"),
        ),
        false,
        "an entry-bound legitimate release was commented",
      );
      assert.equal(
        bypassIssue.fields.labels.includes(RELEASE_REVIEW_LABEL),
        true,
        "a missing approval at entry was not flagged within ceil(lots/5) runs",
      );
      const reviews = bypassIssue._comments.filter((comment) =>
        JSON.stringify(comment.body).includes("could not confirm"),
      );
      assert.equal(reviews.length, 1, "the review comment was not written once");
      const before = bypassIssue._comments.length;
      await world.sweep();
      assert.equal(bypassIssue._comments.length, before, "a repeat sweep added a review comment");
    });
  });
}
