import assert from "node:assert/strict";
import { APP_ERROR_CODE, appError } from "../src/app-error.ts";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ForgeSQLAPIError } from "@forge/sql";
import { SAMPLES, SELECTABLE_SAMPLES } from "../../shared/sample-lab.ts";
import { createAgentActions, type AgentTool } from "../src/actions.ts";
import { createAmendmentPreview } from "../src/amend.ts";
import { ContainmentService } from "../src/containment.ts";
import {
  Database,
  claimMigrationLedger,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import {
  createAdminResolver,
  createLabResolver,
  createReconcile,
  createReleaseValidator,
  workflowInput,
} from "../src/index.ts";
import { Jira, type JiraResponse, type JiraTransport } from "../src/jira.ts";
import { createAgentHandler, readOnlyJira } from "../src/mcp.ts";
import { SETTINGS_CHANGED } from "../src/records.ts";
import { LabService, settingsVersion, WRITE_LEASE_SECONDS } from "../src/service.ts";
import { SetupSelfTest } from "../src/setup.ts";
import { WorkflowSetup, type WorkflowSetupInput } from "../src/workflow.ts";
import {
  ContractRecorder,
  forgeSqlBoundError,
  jiraSearchPage,
  rovoPayload,
} from "./platform-contract.ts";

export const SITE = "site-setup-chain";
export const PROJECT_ID = "10000";
export const TASK_ISSUE_TYPE_ID = "10001";
export const STORY_ISSUE_TYPE_ID = "102";
export const LINK_TYPE_ID = "10002";
export const RENAMED_LINK_TYPE_ID = "10001";
export const ADMIN_ACCOUNT = "account-admin";
export const MEMBER_ACCOUNT = "account-member";
const NOW = "2026-11-18T10:00:00.000Z";
export const HELD_STATUS_ID = "9002";
const HOLD_TRANSITION_ID = "9001";
export const FIXTURES = new URL("../../../test/fixtures/jira-shapes/", import.meta.url);

export class MemorySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly contract: ContractRecorder;
  readonly migrations = new Set<string>();
  now = 1_800_000_000;
  claim?: () => Promise<boolean>;
  private claimed = false;

  constructor(contract: ContractRecorder = new ContractRecorder()) {
    this.contract = contract;
    this.db.function("UNIX_TIMESTAMP", () => this.now);
  }

  async migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
  ): Promise<number> {
    if (!this.claimed && this.claim) {
      this.claimed = true;
      if (!(await this.claim())) return migrations.length;
    }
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
    const violation = this.contract.sql(statement);
    if (violation)
      throw forgeSqlBoundError(violation.message.endsWith("OFFSET") ? "OFFSET" : "LIMIT");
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

export interface WorkflowFixtureFile {
  kind: "workflow";
  label: string;
  source: string;
  description?: string;
  input: WorkflowSetupInput;
  inventory: unknown;
  usages: Record<string, unknown>;
  capabilities: unknown;
  validation: unknown;
}

export interface FixtureEnvelope {
  kind: string;
  label: string;
  source: string;
  description?: string;
  input?: WorkflowSetupInput;
  inventory?: unknown;
  usages?: Record<string, unknown>;
  capabilities?: unknown;
  validation?: unknown;
  payload?: unknown;
}

export function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")) as T;
}

export function basePath(path: string): string {
  return path.split("?")[0];
}

export function response(status: number, value?: unknown): JiraResponse {
  return {
    status,
    ok: status < 400,
    async text() {
      return value === undefined ? "" : JSON.stringify(value);
    },
  };
}

interface StatusEntry {
  id: string;
  name: string;
  category?: string;
  reference: string;
}

export function statusEntries(inventory: unknown): StatusEntry[] {
  const raw = (inventory as { statuses?: unknown } | null)?.statuses;
  if (!Array.isArray(raw)) return [];
  const entries: StatusEntry[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (record.id === undefined || record.id === null || typeof record.name !== "string")
      continue;
    entries.push({
      id: String(record.id),
      name: record.name,
      category:
        typeof record.statusCategory === "string" ? record.statusCategory : undefined,
      reference: String(record.statusReference ?? record.id),
    });
  }
  return entries;
}

function initialStatus(fixture: WorkflowFixtureFile): { id: string; name: string } {
  const inventory = fixture.inventory as {
    workflows?: Record<string, unknown>[];
    statuses?: unknown;
  };
  const entries = statusEntries(inventory);
  const byReference = new Map<string, StatusEntry>();
  for (const entry of entries)
    if (!byReference.has(entry.reference)) byReference.set(entry.reference, entry);
  const workflow = Array.isArray(inventory.workflows) ? inventory.workflows[0] : undefined;
  const ordered: StatusEntry[] = [];
  if (workflow && Array.isArray(workflow.statuses)) {
    for (const raw of workflow.statuses) {
      if (raw === null || typeof raw !== "object") continue;
      const record = raw as Record<string, unknown>;
      const key = String(record.statusReference ?? record.id ?? "");
      const entry = byReference.get(key);
      if (entry) ordered.push(entry);
    }
  }
  const all = ordered.length ? ordered : entries;
  const chosen =
    all.find((entry) => (entry.category ?? "").toLowerCase() !== "done") ?? all[0];
  return chosen ? { id: chosen.id, name: chosen.name } : { id: "1", name: "Open" };
}

export interface TransitionInfo {
  id: string;
  name: string;
  to: { id: string; name: string };
  guarded: boolean;
}

export function fixtureTransitions(
  fixture: WorkflowFixtureFile,
  releaseStatuses: string[],
): TransitionInfo[] {
  const inventory = fixture.inventory as {
    workflows?: Record<string, unknown>[];
    statuses?: unknown;
  };
  const workflow = Array.isArray(inventory.workflows) ? inventory.workflows[0] : undefined;
  if (!workflow || typeof workflow !== "object") return [];
  const byReference = new Map<string, StatusEntry>();
  for (const entry of statusEntries(inventory))
    if (!byReference.has(entry.reference)) byReference.set(entry.reference, entry);
  const wanted = releaseStatuses.map((status) => status.trim().toLowerCase());
  const transitions = Array.isArray(workflow.transitions) ? workflow.transitions : [];
  const result: TransitionInfo[] = [];
  for (const raw of transitions) {
    if (raw === null || typeof raw !== "object") continue;
    const transition = raw as Record<string, unknown>;
    if (
      transition.id === undefined ||
      transition.id === null ||
      transition.toStatusReference === undefined ||
      transition.toStatusReference === null
    )
      continue;
    const target = byReference.get(String(transition.toStatusReference));
    if (!target) continue;
    result.push({
      id: String(transition.id),
      name: typeof transition.name === "string" ? transition.name : target.name,
      to: { id: target.id, name: target.name },
      guarded: wanted.includes(target.name.trim().toLowerCase()),
    });
  }
  return result;
}

export function workflowExtension(input: WorkflowSetupInput): string {
  return `ari:cloud:ecosystem::extension/${input.appId}/${input.environmentId}/static/asfound-release-gate`;
}

export function hasNumericIds(fixture: WorkflowFixtureFile): boolean {
  const inventory = fixture.inventory as {
    workflows?: Record<string, unknown>[];
    statuses?: unknown;
  };
  const workflow = Array.isArray(inventory.workflows) ? inventory.workflows[0] : undefined;
  if (workflow && typeof workflow.id === "number") return true;
  const raw = inventory.statuses;
  if (!Array.isArray(raw)) return false;
  return raw.some(
    (item) =>
      item !== null && typeof item === "object" && typeof (item as { id?: unknown }).id === "number",
  );
}

function validatorTemplate(shape: "numeric" | "string"): Record<string, unknown> {
  const files = readdirSync(FIXTURES).filter((name) => name.endsWith(".json"));
  for (const file of files) {
    const data = loadFixture<FixtureEnvelope>(file);
    if (data.kind !== "payload" || data.label !== "recorded") continue;
    const payload = data.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) continue;
    const candidate = payload as Record<string, unknown>;
    const issue = candidate.issue;
    const transition = candidate.transition;
    if (!issue || typeof issue !== "object" || Array.isArray(issue)) continue;
    if (!transition || typeof transition !== "object" || Array.isArray(transition)) continue;
    const to = (transition as Record<string, unknown>).to;
    if (!to || typeof to !== "object" || Array.isArray(to)) continue;
    const numeric = typeof (issue as Record<string, unknown>).id === "number";
    if ((shape === "numeric") === numeric) return candidate;
  }
  const fallback =
    shape === "numeric" ? "payload-validator-numeric.json" : "payload-validator-string-ids.json";
  return loadFixture<{ payload: Record<string, unknown> }>(fallback).payload;
}

const NUMERIC_TEMPLATE = validatorTemplate("numeric");
const STRING_TEMPLATE = validatorTemplate("string");

export function typedId(value: string, shape: "numeric" | "string"): string | number {
  return shape === "numeric" ? Number(value) : value;
}

function buildValidatorPayload(
  template: Record<string, unknown>,
  shape: "numeric" | "string",
  issue: { id: string; key: string },
  transition: TransitionInfo,
): Record<string, unknown> {
  const base = structuredClone(template);
  const issueBase =
    base.issue && typeof base.issue === "object" && !Array.isArray(base.issue)
      ? (base.issue as Record<string, unknown>)
      : {};
  const transitionBase =
    base.transition && typeof base.transition === "object" && !Array.isArray(base.transition)
      ? (base.transition as Record<string, unknown>)
      : {};
  const toBase =
    transitionBase.to && typeof transitionBase.to === "object" && !Array.isArray(transitionBase.to)
      ? (transitionBase.to as Record<string, unknown>)
      : {};
  const contextBase =
    base.context && typeof base.context === "object" && !Array.isArray(base.context)
      ? (base.context as Record<string, unknown>)
      : {};
  return {
    ...base,
    context: { ...contextBase, cloudId: SITE },
    issue: { ...issueBase, id: typedId(issue.id, shape), key: issue.key },
    transition: {
      ...transitionBase,
      id: typedId(transition.id, shape),
      name: transition.name,
      to: { ...toBase, id: typedId(transition.to.id, shape), name: transition.to.name },
    },
  };
}

export interface WorldOptions {
  fixture: string;
  projectId: string;
  issueTypeId: string;
  projectShape: "standard" | "non-task";
  linkShape: "standard" | "renamed";
  releaseStatus: string;
  additionalReleaseStatuses?: string[];
  payloadShape: "numeric" | "string";
  twoContext?: boolean;
  clock?: () => string;
  fixtureData?: WorkflowFixtureFile;
  afterInstallGate?: (
    db: Database,
    site: string,
    result: { message: string; releaseStatusIds?: string[] },
  ) => Promise<void> | void;
}

export interface FakeIssue {
  id: string;
  key: string;
  fields: {
    project: { id: string };
    issuetype: { id: string };
    status: { id: string; name: string };
    summary: string;
    description?: unknown;
    labels: string[];
    issuelinks: {
      type: { id: string };
      outwardIssue?: { id: string };
      inwardIssue?: { id: string };
    }[];
    duedate?: string | null;
    created?: string;
  };
  _comments: {
    id: string;
    author: { accountId: string };
    body: unknown;
    created: string;
    updated: string;
  }[];
  _props: Map<string, unknown>;
}

export interface RecordedCall {
  asApp: boolean;
  method: string;
  path: string;
  body: unknown;
}

export type ResolverReply = {
  ok: boolean;
  error?: string;
  pending?: string;
  value?: Record<string, unknown>;
};

interface ReinstallState {
  issues: Map<string, FakeIssue>;
  workflowInventory: { workflows?: Record<string, unknown>[]; statuses?: unknown };
  template: Record<string, unknown>;
  calls: RecordedCall[];
  validatorPayloads: Record<string, unknown>[];
  validatorRef: { current?: ReturnType<typeof createReleaseValidator> };
  nextId: number;
  nextCommentId: number;
  currentActor: string;
}

export function createWorld(options: WorldOptions, previous?: ReinstallState) {
  const fixture = structuredClone(
    options.fixtureData ?? loadFixture<WorkflowFixtureFile>(options.fixture),
  );
  const appStatusNames = new Map<string, string>();
  if (options.twoContext) {
    const inventory = fixture.inventory as {
      workflows?: Record<string, unknown>[];
      statuses?: unknown;
    };
    const doneEntries = statusEntries(inventory).filter(
      (entry) => (entry.category ?? "").toLowerCase() === "done",
    );
    const doneReferences = new Set(doneEntries.map((entry) => entry.reference));
    for (const entry of doneEntries) appStatusNames.set(entry.id, "Done");
    if (Array.isArray(inventory.statuses)) {
      for (const raw of inventory.statuses) {
        if (raw === null || typeof raw !== "object") continue;
        const record = raw as Record<string, unknown>;
        if (doneReferences.has(String(record.statusReference ?? record.id)))
          record.name = "Fertig";
      }
    }
    const workflow = Array.isArray(inventory.workflows) ? inventory.workflows[0] : undefined;
    if (workflow && Array.isArray(workflow.transitions)) {
      for (const raw of workflow.transitions) {
        if (raw === null || typeof raw !== "object") continue;
        const record = raw as Record<string, unknown>;
        if (doneReferences.has(String(record.toStatusReference))) record.name = "Fertig";
      }
    }
  }
  const releaseStatuses = [
    options.releaseStatus,
    ...(options.additionalReleaseStatuses ?? []),
  ];
  const allTransitions = fixtureTransitions(fixture, releaseStatuses);
  const guardedTransitions = allTransitions.filter((transition) => transition.guarded);
  const workflowInventory = (previous?.workflowInventory ??
    structuredClone(fixture.inventory)) as {
    workflows?: Record<string, unknown>[];
    statuses?: unknown;
  };
  const usages = structuredClone(fixture.usages ?? {});
  const capabilities = structuredClone(fixture.capabilities ?? {});
  const validation = structuredClone(fixture.validation ?? { errors: [] });
  const template = options.payloadShape === "numeric" ? NUMERIC_TEMPLATE : STRING_TEMPLATE;
  const startStatus = initialStatus(fixture);
  const appInfo = {
    appId: fixture.input.appId,
    environmentId: fixture.input.environmentId,
  };
  const runtime = {
    installation: { contexts: [{ cloudId: SITE }] },
    installationAri: { toString: () => `ari:cloud:ecosystem::installation/${SITE}` },
    appAri: { appId: appInfo.appId },
    environmentAri: { environmentId: appInfo.environmentId },
  };
  const appContext = () => runtime as never;
  const nonTask =
    options.projectShape === "non-task"
      ? loadFixture<{ payload: { project: unknown; issueTypePages: Record<string, unknown> } }>(
          "payload-project-non-task.json",
        ).payload
      : undefined;
  const projectPayload = nonTask
    ? nonTask.project
    : {
        id: options.projectId,
        key: "OPS",
        name: "Operations",
        projectTypeKey: "software",
      };
  const issueTypePages = nonTask
    ? nonTask.issueTypePages
    : {
        "0": {
          total: 1,
          issueTypes: [{ id: options.issueTypeId, name: "Task", subtask: false }],
        },
      };
  const linkTypesPayload =
    options.linkShape === "renamed"
      ? loadFixture<{ payload: unknown }>("payload-link-types-without-relates.json").payload
      : {
          issueLinkTypes: [
            { id: "10000", name: "Blocks" },
            { id: LINK_TYPE_ID, name: "Relates" },
          ],
        };
  const projectKey =
    projectPayload && typeof projectPayload === "object" && "key" in projectPayload
      ? String((projectPayload as { key: unknown }).key)
      : "OPS";

  const installationId = `ari:cloud:ecosystem::installation/${SITE}`;
  const claimSlot = Math.floor(1_800_000_000 / 60);
  const claimPrefix = `asfound-sql-ledger-${createHash("sha256")
    .update(installationId)
    .digest("hex")
    .slice(0, 24)}-`;
  const appPropertyKeys = new Set([
    `${claimPrefix}${claimSlot - 3}`,
    `${claimPrefix}${claimSlot - 2}`,
    `${claimPrefix}${claimSlot - 1}`,
    "another-key",
  ]);
  let loseNoticeAck = false;
  let loseEventAck: string | undefined;
  let refuseSearch: number | undefined;
  const state: ReinstallState = previous ?? {
    issues: new Map<string, FakeIssue>(),
    workflowInventory,
    template,
    calls: [],
    validatorPayloads: [],
    validatorRef: {},
    nextId: 60000,
    nextCommentId: 95000,
    currentActor: ADMIN_ACCOUNT,
  };
  const { issues, calls, validatorPayloads, validatorRef } = state;
  const contract = new ContractRecorder();
  const sql = new MemorySql(contract);
  const storageDb = new Database(sql);
  const db = new Database(sql, undefined, { deferSchema: true });
  const clock = options.clock ?? (() => NOW);
  const syntheticHold = {
    id: HOLD_TRANSITION_ID,
    name: "Held",
    to: { id: HELD_STATUS_ID, name: "Held" },
  };
  const offeredTransitions = () => [
    syntheticHold,
    ...allTransitions.map(({ id, name, to }) => ({ id, name, to })),
  ];
  const installedGuardedTransition = (transitionId: string): TransitionInfo | undefined => {
    const inventory = workflowInventory as {
      workflows?: Record<string, unknown>[];
      statuses?: unknown;
    };
    const workflow = Array.isArray(inventory.workflows) ? inventory.workflows[0] : undefined;
    const transitions = workflow && Array.isArray(workflow.transitions) ? workflow.transitions : [];
    const transition = transitions.find(
      (raw): raw is Record<string, unknown> =>
        raw !== null &&
        typeof raw === "object" &&
        String((raw as { id?: unknown }).id) === transitionId,
    );
    if (!transition) return undefined;
    const validators = Array.isArray(transition.validators) ? transition.validators : [];
    const enabled = validators.some((raw) => {
      if (raw === null || typeof raw !== "object") return false;
      const validator = raw as {
        ruleKey?: unknown;
        parameters?: { key?: unknown; disabled?: unknown };
      };
      return (
        validator.ruleKey === "forge:expression-validator" &&
        validator.parameters?.key === workflowExtension(fixture.input) &&
        (validator.parameters?.disabled === undefined ||
          validator.parameters?.disabled === "false")
      );
    });
    if (!enabled) return undefined;
    const byReference = new Map<string, StatusEntry>();
    for (const entry of statusEntries(inventory))
      if (!byReference.has(entry.reference)) byReference.set(entry.reference, entry);
    const target = byReference.get(String(transition.toStatusReference));
    if (!target) return undefined;
    return {
      id: transitionId,
      name: typeof transition.name === "string" ? transition.name : target.name,
      to: { id: target.id, name: target.name },
      guarded: true,
    };
  };

  const makeTransport = (asApp: boolean): JiraTransport => async (path, init) => {
    const method = (init.method ?? "GET").toUpperCase();
    const actor = asApp ? "app-asfound" : state.currentActor;
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({
      asApp,
      method,
      path,
      body: body === undefined ? undefined : structuredClone(body),
    });
    const base = basePath(path);
    const json = (status: number, value?: unknown) => response(status, value);
    const violation = contract.jira(method, path, body);
    if (violation) return json(violation.status, { errorMessages: [violation.message] });

    if (base === "/rest/forge/1/app/properties") {
      if (method === "GET")
        return json(200, { keys: [...appPropertyKeys].map((key) => ({ key })) });
      return json(404, { errorMessages: ["Unhandled app property request"] });
    }
    if (base.startsWith("/rest/forge/1/app/properties/")) {
      const key = decodeURIComponent(base.slice("/rest/forge/1/app/properties/".length));
      if (method === "DELETE")
        return json(appPropertyKeys.delete(key) ? 204 : 404);
      if (method === "PUT") {
        const existed = appPropertyKeys.has(key);
        appPropertyKeys.add(key);
        return json(existed ? 200 : 201);
      }
    }

    if (method === "POST" && base === "/rest/api/3/workflows") {
      const requested: unknown = body?.projectAndIssueTypes;
      const first: unknown =
        Array.isArray(requested) && requested.length === 1 ? requested[0] : undefined;
      const matches =
        first !== null &&
        typeof first === "object" &&
        (first as { projectId?: unknown }).projectId === options.projectId &&
        (first as { issueTypeId?: unknown }).issueTypeId === options.issueTypeId;
      return matches
        ? json(200, structuredClone(workflowInventory))
        : json(200, { workflows: [] });
    }
    if (method === "GET" && /^\/rest\/api\/3\/workflow\/[^/]+\/projectUsages$/.test(base)) {
      const token = new URL(path, "https://fictional.invalid").searchParams.get("nextPageToken") ?? "";
      if (!(token in usages)) return json(404, { errorMessages: ["Unknown usage page"] });
      return json(200, structuredClone(usages[token]));
    }
    if (method === "GET" && base === "/rest/api/3/workflows/capabilities")
      return json(200, structuredClone(capabilities));
    if (method === "POST" && base === "/rest/api/3/workflows/update/validation")
      return json(200, structuredClone(validation));
    if (method === "POST" && base === "/rest/api/3/workflows/update") {
      const update = body as { workflows?: Record<string, unknown>[] } | undefined;
      const incoming = update?.workflows?.[0];
      if (
        Array.isArray(workflowInventory.workflows) &&
        workflowInventory.workflows[0] &&
        incoming
      ) {
        workflowInventory.workflows[0] = {
          ...workflowInventory.workflows[0],
          ...structuredClone(incoming),
          taskId: null,
        };
      }
      return json(200, { workflows: structuredClone(workflowInventory.workflows), taskId: null });
    }
    if (base === "/rest/api/3/myself")
      return json(200, { accountId: actor, accountType: asApp ? "app" : "atlassian" });
    if (base === "/rest/api/3/mypermissions") {
      const url = new URL(`https://example.test${path}`);
      const perms = (url.searchParams.get("permissions") ?? "").split(",").filter(Boolean);
      const result: Record<string, { havePermission: boolean }> = {};
      for (const permission of perms)
        result[permission] = {
          havePermission: permission === "ADMINISTER" ? asApp || actor === ADMIN_ACCOUNT : true,
        };
      return json(200, { permissions: result });
    }
    if (base === "/rest/api/3/project/search")
      return json(200, {
        isLast: true,
        values: [
          {
            id: (projectPayload as { id: string | number }).id,
            key: projectKey,
            name: (projectPayload as { name?: string }).name ?? "Operations",
            projectTypeKey: "software",
          },
        ],
      });
    if (base === `/rest/api/3/project/${options.projectId}`)
      return json(200, structuredClone(projectPayload));
    if (base === `/rest/api/3/issue/createmeta/${options.projectId}/issuetypes`) {
      const startAt =
        new URL(path, "https://fictional.invalid").searchParams.get("startAt") ?? "0";
      return json(200, structuredClone(issueTypePages[startAt] ?? { total: 0, issueTypes: [] }));
    }
    if (base === "/rest/api/3/issueLinkType")
      return json(200, structuredClone(linkTypesPayload));
    if (base === "/rest/api/3/search/jql") {
      const jql = String(body?.jql ?? "");
      const match = /labels = "([^"]+)"/.exec(jql);
      const list = [...issues.values()].filter(
        (issue) => !match || issue.fields.labels.includes(match[1]),
      );
      const requestedProperties = Array.isArray(body?.properties)
        ? (body.properties as unknown[]).filter((key): key is string => typeof key === "string")
        : [];
      if (refuseSearch !== undefined) {
        const status = refuseSearch;
        refuseSearch = undefined;
        return json(status, { errorMessages: ["Fictional search refusal."] });
      }
      const page = jiraSearchPage(list, body);
      return json(200, {
        issues: page.items.map((issue) => ({
          id: issue.id,
          key: issue.key,
          fields: issue.fields,
          properties: Object.fromEntries(
            requestedProperties
              .map((key) => [key, issue._props.get(key)] as const)
              .filter(([, value]) => value !== undefined),
          ),
        })),
        isLast: page.isLast,
        ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
      });
    }
    if (base === "/rest/api/3/issue" && method === "POST") {
      const fields = (body?.fields as Record<string, unknown>) ?? {};
      const id = String(++state.nextId);
      const project = fields.project as { id: string | number } | undefined;
      const issueType = fields.issuetype as { id?: string | number } | undefined;
      const issue: FakeIssue = {
        id,
        key: `${projectKey}-${id}`,
        fields: {
          project: { id: String(project?.id ?? options.projectId) },
          issuetype: { id: String(issueType?.id ?? options.issueTypeId) },
          status: { ...startStatus },
          summary: String(fields.summary ?? ""),
          description: fields.description,
          labels: Array.isArray(fields.labels) ? (fields.labels as string[]) : [],
          issuelinks: [],
          duedate: (fields.duedate as string | undefined) ?? null,
          created: "2026-07-14T09:00:00.000Z",
        },
        _comments: [],
        _props: new Map<string, unknown>(),
      };
      const props = (body?.properties as Array<{ key: string; value: unknown }>) ?? [];
      for (const property of props) issue._props.set(property.key, property.value);
      issues.set(id, issue);
      if (
        loseEventAck &&
        props.some(
          (property) =>
            property.key === "asfound-event" &&
            typeof property.value === "object" &&
            property.value !== null &&
            (property.value as { id?: unknown }).id === loseEventAck,
        )
      ) {
        loseEventAck = undefined;
        throw new Error("response interrupted");
      }
      if (
        loseNoticeAck &&
        typeof fields.summary === "string" &&
        fields.summary.startsWith("Draft customer notice:")
      ) {
        loseNoticeAck = false;
        throw new Error("response interrupted");
      }
      return json(201, { id, key: issue.key });
    }
    if (base === "/rest/api/3/issueLink" && method === "POST") {
      const outward = issues.get((body?.outwardIssue as { id: string }).id);
      const inward = issues.get((body?.inwardIssue as { id: string }).id);
      const type = body?.type as { id: string };
      if (outward && inward) {
        outward.fields.issuelinks = [
          ...outward.fields.issuelinks,
          { type: { id: String(type.id) }, inwardIssue: { id: inward.id } },
        ];
        inward.fields.issuelinks = [
          ...inward.fields.issuelinks,
          { type: { id: String(type.id) }, outwardIssue: { id: outward.id } },
        ];
      }
      return json(201, {});
    }
    if (base === "/rest/api/3/issue" && method === "POST")
      return json(400, { errorMessages: ["Unexpected issue create"] });

    const issueMatch = /^\/rest\/api\/3\/issue\/(\d+)(?:\?(.*))?$/.exec(path);
    if (issueMatch) {
      const issue = issues.get(issueMatch[1]);
      if (!issue) return json(404, { errorMessages: ["Not found"] });
      if (method === "GET") {
        const properties: Record<string, unknown> = {};
        for (const [key, value] of issue._props) properties[key] = value;
        return json(200, { id: issue.id, key: issue.key, fields: issue.fields, properties });
      }
      if (method === "PUT") {
        const fields = (body?.fields as Record<string, unknown>) ?? {};
        if (fields.summary !== undefined) issue.fields.summary = String(fields.summary);
        if (fields.description !== undefined) issue.fields.description = fields.description;
        if (fields.labels !== undefined) issue.fields.labels = fields.labels as string[];
        if (fields.duedate !== undefined) issue.fields.duedate = fields.duedate as string | null;
        const update =
          (body?.update as { labels?: Array<{ add?: string; remove?: string }> }) ?? {};
        if (update.labels) {
          const set = new Set(issue.fields.labels);
          for (const op of update.labels) {
            if (op.add) set.add(op.add);
            if (op.remove) set.delete(op.remove);
          }
          issue.fields.labels = [...set];
        }
        for (const property of (body?.properties as Array<{ key: string; value: unknown }>) ?? [])
          issue._props.set(property.key, property.value);
        return json(204, undefined);
      }
      if (method === "DELETE") {
        issues.delete(issueMatch[1]);
        return json(204, undefined);
      }
    }

    const propListMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties$/.exec(base);
    if (propListMatch) {
      const issue = issues.get(propListMatch[1]);
      if (!issue) return json(404, {});
      return json(200, { keys: [...issue._props.keys()].map((key) => ({ key })) });
    }
    const propMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties\/([^?]+)$/.exec(base);
    if (propMatch) {
      const [, id, key] = propMatch;
      const issue = issues.get(id);
      if (!issue) return json(404, {});
      if (method === "GET")
        return issue._props.has(key)
          ? json(200, { key, value: issue._props.get(key) })
          : json(404, {});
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
      if (!issue) return json(404, {});
      if (method === "GET")
        return json(200, {
          total: issue._comments.length,
          startAt: 0,
          maxResults: 100,
          comments: issue._comments,
        });
      if (method === "POST") {
        const id = String(++state.nextCommentId);
        const comment = {
          id,
          author: { accountId: actor },
          body: body?.body,
          created: NOW,
          updated: NOW,
        };
        issue._comments.push(comment);
        return json(201, comment);
      }
    }

    const transMatch = /^\/rest\/api\/3\/issue\/(\d+)\/transitions$/.exec(base);
    if (transMatch) {
      const issue = issues.get(transMatch[1]);
      if (!issue) return json(404, {});
      if (method === "GET")
        return json(200, {
          transitions: offeredTransitions().map((transition) => ({
            id: transition.id,
            name: transition.name,
            to: { id: transition.to.id, name: transition.to.name },
          })),
        });
      if (method === "POST") {
        const transitionId = String(
          (body?.transition as { id?: unknown } | undefined)?.id ?? "",
        );
        const choice = offeredTransitions().find((entry) => entry.id === transitionId);
        if (!choice) return json(400, { errorMessages: ["Unknown transition"] });
        const installed = installedGuardedTransition(transitionId);
        if (installed) {
          const payload = buildValidatorPayload(template, options.payloadShape, {
            id: issue.id,
            key: issue.key,
          }, installed);
          validatorPayloads.push(structuredClone(payload));
          const validate = validatorRef.current;
          if (!validate) throw new Error("Release validator is not wired.");
          const verdict = await validate(payload);
          if (!verdict.result)
            return json(400, { errorMessages: [verdict.errorMessage ?? ""] });
        }
        issue.fields.status = { id: choice.to.id, name: choice.to.name };
        return json(204, undefined);
      }
    }

    const statusMatch = /^\/rest\/api\/3\/status\/([^/]+)$/.exec(base);
    if (statusMatch) {
      const id = decodeURIComponent(statusMatch[1]);
      const inventoryName = statusEntries(fixture.inventory).find(
        (entry) => entry.id === id,
      )?.name;
      const override = asApp ? appStatusNames.get(id) : undefined;
      const name = override ?? (id === HELD_STATUS_ID ? "Held" : inventoryName);
      if (typeof name !== "string") return json(404, { errorMessages: ["Status not found"] });
      return json(200, { id, name });
    }

    return json(404, { errorMessages: [`Unhandled ${method} ${path}`] });
  };

  const userTransport = makeTransport(false);
  const appTransport = makeTransport(true);
  sql.claim = () => claimMigrationLedger(appTransport, installationId, claimSlot);
  const appJira = new Jira(appTransport, () => runtime.installationAri.toString());
  const userJira = new Jira(userTransport);
  const service = new LabService(db, appJira, SAMPLES["mass-v3"]);
  const releaseIntake = db.releaseGuardIntake();
  const containment = new ContainmentService(db, appJira, service, releaseIntake);
  const validateRelease = createReleaseValidator({ appContext, jira: appJira, containment });
  validatorRef.current = validateRelease;
  const workflows = new WorkflowSetup(userTransport);
  const agentJira = new Jira(readOnlyJira(userTransport));
  const actions = createAgentActions({
    db: db.readOnly(),
    user: agentJira,
    service: new LabService(db.readOnly(), agentJira, SAMPLES["mass-v3"]),
    now: () => clock(),
  });
  const invokeRovo = async (
    tool: AgentTool,
    input: Record<string, unknown>,
    actor = state.currentActor,
  ) => {
    const handler = createAgentHandler(tool, actions, appContext);
    const payload = rovoPayload(input);
    const started = Date.now();
    const reply = await handler(payload, {
      principal: { accountId: actor },
      installContext: `ari:cloud:jira::site/${SITE}`,
    });
    contract.action(payload, reply, Date.now() - started);
    return reply as { ok: boolean; value?: unknown; error?: string };
  };
  const setup = new SetupSelfTest(
    db,
    appJira,
    (settings) => workflows.inspect(workflowInput(settings, runtime as never)),
    undefined,
    (site, settings, records) => containment.workflowProtection(site, settings, records),
    async (_site, issueId) => {
      const reply = await invokeRovo("run_lookback", { issueId });
      if (!reply.ok)
        throw appError(APP_ERROR_CODE, reply.error ?? "The handler returned no look-back evidence.");
      const answer = reply.value as {
        issueKey?: unknown;
        report?: { results?: unknown; hash?: unknown };
      };
      if (
        typeof answer.issueKey !== "string" ||
        !answer.report ||
        !Array.isArray(answer.report.results) ||
        typeof answer.report.hash !== "string"
      )
        throw appError(APP_ERROR_CODE, "The handler returned no look-back evidence.");
      return {
        issueKey: answer.issueKey,
        results: answer.report.results.length,
        hash: answer.report.hash,
      };
    },
  );
  const adminResolver = createAdminResolver({
    db,
    jira: userJira,
    user: userJira,
    service,
    appContext,
    recordsMode: "jira",
    selectable: SELECTABLE_SAMPLES,
    prepareStorage: () => storageDb.ensureSchema(),
    preflightWorkflow: (settings) =>
      workflows.preflight(workflowInput(settings, runtime as never)),
    installGate: async (site, settings) => {
      const result = await workflows.install(
        workflowInput(settings, runtime as never),
        async (update) => {
          const owner = randomUUID();
          if (!(await db.acquireLease(site, "sample", owner, WRITE_LEASE_SECONDS)))
            throw appError(APP_ERROR_CODE, "Another lab operation is running. Retry shortly.");
          try {
            if (settingsVersion(settings) !== settingsVersion(await db.getSettings(site)))
              throw appError(APP_ERROR_CODE, SETTINGS_CHANGED);
            return await update();
          } finally {
            await db.releaseLease(site, "sample", owner);
          }
        },
      );
      await options.afterInstallGate?.(db, site, result);
      return result;
    },
    verifyGate: (site, access, target) =>
      containment.verifyWorkflowProtection(
        site,
        target,
        access,
        (settings) => workflows.inspect(workflowInput(settings, runtime as never)),
        (settings, issueId, coverage, beforePost) =>
          workflows.observeReleaseRefusal(
            workflowInput(settings, runtime as never),
            issueId,
            coverage,
            beforePost,
          ),
      ),
    selfTest: (site, verifyMappings) => setup.run(site, verifyMappings),
  });
  const labResolver = createLabResolver({
    db,
    readDb: db.readOnly(),
    readService: new LabService(db.readOnly(), userJira, SAMPLES["mass-v3"]),
    user: userJira,
    service,
    appContext,
    containment,
    previewAmendment: createAmendmentPreview({
      readDb: db.readOnly(),
      readService: new LabService(db.readOnly(), userJira),
      user: userJira,
      appContext,
    }),
  });

  const invokeAdmin = async (
    name: string,
    payload: unknown = {},
    actor = ADMIN_ACCOUNT,
  ): Promise<ResolverReply> => {
    state.currentActor = actor;
    const started = Date.now();
    const reply = await adminResolver({
      call: { functionKey: name, payload },
      context: { cloudId: SITE, accountId: actor },
    }) as ResolverReply;
    contract.resolver(payload, reply, Date.now() - started);
    return reply;
  };
  const invokeLab = async (
    name: string,
    payload: unknown = {},
    extension: Record<string, unknown> = { project: { id: options.projectId } },
    actor = MEMBER_ACCOUNT,
  ): Promise<ResolverReply> => {
    state.currentActor = actor;
    const started = Date.now();
    const reply = await labResolver(
      {
        call: { functionKey: name, payload },
        context: { cloudId: SITE, accountId: actor, extension },
      },
      { principal: { accountId: actor } },
    ) as ResolverReply;
    contract.resolver(payload, reply, Date.now() - started);
    return reply;
  };

  const labPathFor = (projectKey: string) =>
    `/jira/software/projects/${encodeURIComponent(projectKey)}/apps/${fixture.input.appId}/${fixture.input.environmentId}`;
  const reconcile = createReconcile({
    appContext,
    db,
    prepareStorage: (feature) => storageDb.ensureSchema(feature),
    containment,
    service,
    labPath: labPathFor,
  });

  return {
    options,
    close: () => sql.db.close(),
    advanceSql: (seconds: number) => { sql.now += seconds; },
    fixture,
    projectKey,
    startStatus,
    db,
    state,
    reconcile,
    loseNextNoticeAck: () => {
      loseNoticeAck = true;
    },
    loseNextEventAck: (eventId: string) => {
      loseEventAck = eventId;
    },
    refuseNextSearch: (status: number) => {
      refuseSearch = status;
    },
    calls,
    validatorPayloads,
    guardedTransitions,
    contract,
    invokeAdmin,
    invokeLab,
    invokeRovo,
    actions,
    userTransport,
    issues,
    issueStatus: (issueId: string) => {
      const issue = issues.get(issueId);
      assert.ok(issue, `issue ${issueId} exists`);
      return { ...issue.fields.status };
    },
    releasePost: (issueId: string, transitionId: string) =>
      userTransport(`/rest/api/3/issue/${issueId}/transitions`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ transition: { id: transitionId } }),
      }),
  };
}

export type World = ReturnType<typeof createWorld>;
