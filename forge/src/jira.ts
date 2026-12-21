import { APP_ERROR_CODE, appError, markDeliberate, responseText } from "./app-error.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { SampleEvent } from "../../shared/sample-lab.ts";
import type { LabRecord, LookBackSummary } from "./records.ts";
import { parseRecord } from "./records.ts";
import { ShapeReader } from "./jira-shapes.ts";
import {
  type AdfNode,
  type EvidenceCommentRef,
  assertCommentWithinLimit,
  assertValidEvidenceBody,
  evidenceHash,
} from "./evidence-comment.ts";
import {
  assembleHandoff,
  handoffChunkCount,
  handoffChunkProperty,
  handoffProperty,
  parseHandoff,
  type EvidenceHandoff,
} from "./evidence-handoff.ts";

export interface JiraResponse {
  status: number;
  ok: boolean;
  headers?: Pick<Headers, "get">;
  text(): Promise<string>;
}

export type JiraTransport = (
  path: string,
  options: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<JiraResponse>;

export function normalizeJiraGroupName(name: string | undefined): string | undefined {
  return name?.trim().toLowerCase();
}

export interface JiraIssue {
  id: string;
  key: string;
  fields: {
    project: { id: string };
    status: { id?: string; name: string };
    labels: string[];
    description?: unknown;
    summary?: string;
    duedate?: string | null;
    created?: string;
    issuelinks: {
      type: { id: string };
      outwardIssue?: { id: string };
      inwardIssue?: { id: string };
    }[];
  };
  properties?: {
    asfound?: unknown;
    "asfound-lookback"?: Pick<LookBackSummary, "hash">;
    "asfound-containment"?: unknown;
    "asfound-notice"?: unknown;
    "asfound-notice-withdrawal"?: unknown;
    "asfound-event"?: unknown;
    "asfound-event-setup"?: unknown;
    "asfound-check-proposal"?: unknown;
    "asfound-case-review"?: unknown;
  };
}

export interface Project {
  id: string;
  key: string;
  name: string;
  projectTypeKey: string;
  issueTypes?: { id: string; name: string; subtask: boolean }[];
}

export const SAMPLE_LABEL = "asfound-sample-v1";
export const CHECK_PROPOSAL_LABEL = "asfound-check-proposal";
export const PRIVATE_LOT_CUSTOMER = "asfound-private-customer";
export const CASE_REVIEW_STALE_LABEL = "asfound-case-review-stale";
const segment = (id: string) => encodeURIComponent(id);

function jiraReader(step: string, action: string): ShapeReader {
  return new ShapeReader(
    (path, problem) =>
      appError(APP_ERROR_CODE, `Jira returned an invalid ${step} response: ${path} ${problem}. ${action}`),
  );
}

function recordProperty(record: LabRecord): LabRecord {
  return record.kind === "lot"
    ? { ...record, data: { ...record.data, customer: PRIVATE_LOT_CUSTOMER } }
    : record;
}

export interface EventSetupEntry {
  event: SampleEvent;
  label: string;
  pending: boolean;
  issueId?: string;
  removed?: true;
  recovered?: true;
}

export interface EventSetup {
  version: 1;
  standardIssueId: string;
  projectId: string;
  instrumentId: string;
  events: EventSetupEntry[];
}

export interface EventSetupStore {
  get(standardIssueId: string): Promise<unknown | undefined>;
  put(standardIssueId: string, setup: unknown): Promise<void>;
}

const eventLabel = (standardIssueId: string, event: SampleEvent) =>
  `asfound-event-${createHash("sha256")
    .update(JSON.stringify([standardIssueId, event.instrumentId, event.id]))
    .digest("hex")
    .slice(0, 24)}`;

function eventObject(
  input: unknown,
  fields: string[],
): Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !fields.includes(key))
  )
    throw appError(APP_ERROR_CODE,
      "The sample event ledger is invalid. Repair it before retrying.",
    );
  return input as Record<string, unknown>;
}

function sampleEvent(input: unknown): SampleEvent {
  const value = eventObject(input, [
    "id",
    "instrumentId",
    "at",
    "kind",
    "summary",
    "linkedTo",
  ]);
  const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  if (
    typeof value.id !== "string" ||
    !identifier.test(value.id) ||
    typeof value.instrumentId !== "string" ||
    !identifier.test(value.instrumentId) ||
    typeof value.at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value.at,
    ) ||
    !Number.isFinite(Date.parse(value.at)) ||
    (value.kind !== "asset tag" &&
      value.kind !== "maintenance" &&
      value.kind !== "deviation") ||
    typeof value.summary !== "string" ||
    !value.summary.trim() ||
    value.summary.length > 255 ||
    (value.linkedTo !== undefined &&
      (typeof value.linkedTo !== "string" ||
        !identifier.test(value.linkedTo) ||
        value.linkedTo === value.id))
  )
    throw appError(APP_ERROR_CODE, "The sample event ledger contains an invalid event.");
  return value as unknown as SampleEvent;
}

export function sampleEventProperty(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  if (payload.version !== 1) return false;
  const event: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(payload))
    if (key !== "version") event[key] = item;
  try {
    sampleEvent(event);
    return true;
  } catch {
    return false;
  }
}

function eventSetup(
  issue: JiraIssue,
  projectId: string,
  input: unknown,
): EventSetup {
  const record = parseRecord(issue.properties?.asfound);
  if (
    issue.fields.project.id !== projectId ||
    !issue.fields.labels.includes(SAMPLE_LABEL) ||
    record.kind !== "instrument"
  )
    throw appError(APP_ERROR_CODE,
      "The sample event standard no longer identifies this lab's standard.",
    );
  if (input === undefined)
    return {
      version: 1,
      standardIssueId: issue.id,
      projectId,
      instrumentId: record.data.id,
      events: [],
    };
  const setup = storedEventSetup(input, issue.id, projectId);
  if (setup.instrumentId !== record.data.id)
    throw appError(APP_ERROR_CODE, "The sample event ledger does not identify this standard.");
  return setup;
}

function storedEventSetup(
  input: unknown,
  standardIssueId: string,
  projectId: string,
): EventSetup {
  const value = eventObject(input, [
    "version",
    "standardIssueId",
    "projectId",
    "instrumentId",
    "events",
  ]);
  if (
    value.version !== 1 ||
    value.standardIssueId !== standardIssueId ||
    value.projectId !== projectId ||
    typeof value.instrumentId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.instrumentId) ||
    !Array.isArray(value.events)
  )
    throw appError(APP_ERROR_CODE, "The sample event ledger does not identify this standard.");
  const instrumentId = value.instrumentId;
  const events = value.events.map((input): EventSetupEntry => {
    const entry = eventObject(input, [
      "event",
      "label",
      "pending",
      "issueId",
      "removed",
      "recovered",
    ]);
    const event = sampleEvent(entry.event);
    if (
      event.instrumentId !== instrumentId ||
      entry.label !== eventLabel(standardIssueId, event) ||
      typeof entry.pending !== "boolean" ||
      (entry.issueId !== undefined &&
        (typeof entry.issueId !== "string" ||
          !entry.issueId.trim() ||
          entry.issueId === standardIssueId ||
          entry.pending)) ||
      (entry.removed !== undefined &&
        (entry.removed !== true || !entry.issueId)) ||
      (entry.recovered !== undefined &&
        (entry.recovered !== true || !entry.issueId))
    )
      throw appError(APP_ERROR_CODE,
        "The sample event ledger contains an invalid event identity.",
      );
    return {
      event,
      label: entry.label,
      pending: entry.pending,
      ...(entry.issueId === undefined
        ? {}
        : { issueId: entry.issueId as string }),
      ...(entry.removed === undefined ? {} : { removed: true }),
      ...(entry.recovered === undefined ? {} : { recovered: true }),
    };
  });
  const mapped = events.flatMap((entry) =>
    entry.issueId ? [entry.issueId] : [],
  );
  if (
    new Set(events.map((entry) => entry.event.id)).size !== events.length ||
    new Set(mapped).size !== mapped.length
  )
    throw appError(APP_ERROR_CODE,
      "The sample event ledger contains duplicate event identities.",
    );
  return {
    version: 1,
    standardIssueId,
    projectId,
    instrumentId,
    events,
  };
}

function eventOwnershipMatches(
  issue: JiraIssue,
  setup: EventSetup,
  entry: EventSetupEntry,
): boolean {
  return (
    issue.id !== setup.standardIssueId &&
    (entry.issueId === undefined || issue.id === entry.issueId) &&
    issue.properties?.asfound === undefined &&
    issue.fields.project.id === setup.projectId &&
    issue.fields.labels.includes(SAMPLE_LABEL) &&
    issue.fields.labels.includes("asfound-event") &&
    issue.fields.labels.includes(entry.label) &&
    isDeepStrictEqual(issue.properties?.["asfound-event"], {
      version: 1,
      ...entry.event,
    })
  );
}

function assertEventOwnership(
  issue: JiraIssue,
  setup: EventSetup,
  entry: EventSetupEntry,
): void {
  if (!eventOwnershipMatches(issue, setup, entry))
    throw appError(APP_ERROR_CODE,
      "The sample event work item no longer identifies this owned event.",
    );
}

export function eventSetupMirror(
  standard: JiraIssue,
  projectId: string,
): EventSetup | undefined {
  const input = standard.properties?.["asfound-event-setup"];
  if (input === undefined) return undefined;
  try {
    return eventSetup(standard, projectId, input);
  } catch {
    // A malformed mirror cannot verify any event identity.
    return undefined;
  }
}

export function verifiedEventIssue(
  issue: JiraIssue,
  setups: readonly EventSetup[],
): boolean {
  let matches = 0;
  for (const setup of setups)
    for (const entry of setup.events)
      if (
        !entry.pending &&
        !entry.removed &&
        !entry.recovered &&
        entry.issueId !== undefined &&
        eventOwnershipMatches(issue, setup, entry)
      )
        matches += 1;
  return matches === 1;
}

/** A fixed name for the sample setup step a Jira refusal stopped. */
export type SampleStep =
  | "earlier-sample check"
  | "sample search"
  | "work-item create"
  | "work-item read"
  | "work-item link"
  | "sample events";

export class JiraError extends Error {
  step?: SampleStep;

  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    markDeliberate(this);
  }
}

export class Jira {
  private readonly ownAccountIds = new Map<string, Promise<string>>();

  constructor(
    private readonly request: JiraTransport,
    private readonly identityScope: () => string = () => "",
  ) {}

  withPrivacyDeadline(deadline: number, now: () => number): Jira {
    return new Jira((path, options) => {
      const remaining = deadline - now();
      if (remaining <= 0) throw new DOMException("Privacy work slice ended.", "TimeoutError");
      return this.request(path, { ...options, signal: AbortSignal.timeout(remaining) });
    }, this.identityScope);
  }

  private appAccountId(): Promise<string> {
    const scope = this.identityScope();
    const cached = this.ownAccountIds.get(scope);
    if (cached) return cached;
    const identity = this.json<unknown>("/rest/api/3/myself")
      .then((value) => {
        if (
          !value ||
          typeof value !== "object" ||
          !("accountType" in value) ||
          value.accountType !== "app" ||
          !("accountId" in value) ||
          typeof value.accountId !== "string" ||
          !value.accountId.trim() ||
          value.accountId === "unknown"
        )
          throw appError(APP_ERROR_CODE,
            "The app account identity could not be resolved. No comments were changed or posted.",
          );
        return value.accountId;
      })
      .catch((error: unknown) => {
        this.ownAccountIds.delete(scope);
        throw error;
      });
    this.ownAccountIds.set(scope, identity);
    return identity;
  }

  private async json<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const response = await this.request(path, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === 429) {
      const after = response.headers?.get("Retry-After")?.trim();
      const delay = after && /^\d+$/.test(after) ? Number(after) : NaN;
      const reset = Date.parse(
        response.headers?.get("X-RateLimit-Reset") ?? "",
      );
      const seconds =
        Number.isSafeInteger(delay) && delay < Number.MAX_SAFE_INTEGER
          ? delay
          : Number.isFinite(reset)
            ? Math.max(0, Math.ceil((reset - Date.now()) / 1000))
            : 2;
      throw new JiraError(
        429,
        `Jira reached its rate limit (HTTP 429). Wait at least ${seconds} seconds before retrying.`,
        seconds,
      );
    }
    if (!response.ok)
      throw new JiraError(
        response.status,
        `Jira ${method} ${path.split("?")[0]} returned ${response.status}. Check the app permissions and space configuration, then retry.`,
      );
    const text = await responseText(response);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async requireAdmin(): Promise<void> {
    const read = jiraReader("permission", "Reload Configure and retry.");
    const value = read.object(
      await this.json<unknown>("/rest/api/3/mypermissions?permissions=ADMINISTER"),
      "mypermissions",
    );
    const permissions = read.optionalObject(value.permissions, "mypermissions.permissions") ?? {};
    const admin = read.optionalObject(
      permissions.ADMINISTER,
      "mypermissions.permissions.ADMINISTER",
    );
    if (admin?.havePermission !== true)
      throw appError(APP_ERROR_CODE, "Jira administrator permission is required.");
  }

  /**
   * Whether the calling user belongs to the named Jira group. Fails closed:
   * a response without a groups list, or without that group, is false.
   */
  async callerInGroup(groupName: string): Promise<boolean> {
    const value = await this.json<{ groups?: { items?: unknown } }>(
      "/rest/api/3/myself?expand=groups",
    );
    const name = normalizeJiraGroupName(groupName);
    const items = value?.groups?.items;
    return (
      !!name &&
      Array.isArray(items) &&
      items.some(
        (group: unknown) =>
          !!group &&
          typeof group === "object" &&
          "name" in group &&
          typeof group.name === "string" &&
          normalizeJiraGroupName(group.name) === name,
      )
    );
  }

  async requirePermission(
    projectId: string,
    permission:
      | "BROWSE_PROJECTS"
      | "EDIT_ISSUES"
      | "CREATE_ISSUES"
      | "LINK_ISSUES"
      | "TRANSITION_ISSUES"
      | "ADD_COMMENTS",
    issueId?: string,
  ): Promise<void> {
    const query = new URLSearchParams({ permissions: permission, projectId });
    if (issueId) query.set("issueId", issueId);
    const read = jiraReader("permission", "Reload Configure and retry.");
    const value = read.object(
      await this.json<unknown>(`/rest/api/3/mypermissions?${query}`),
      "mypermissions",
    );
    const permissions = read.object(value.permissions, "mypermissions.permissions");
    const entry = read.optionalObject(
      permissions[permission],
      `mypermissions.permissions.${permission}`,
    );
    if (entry?.havePermission !== true)
      throw appError(APP_ERROR_CODE,
        permission === "EDIT_ISSUES"
          ? "Edit work items permission is required for this lab."
          : permission === "CREATE_ISSUES"
            ? "Create work items permission is required for this lab."
            : permission === "LINK_ISSUES"
              ? "Link work items permission is required."
              : permission === "ADD_COMMENTS"
                ? "Add comments permission is required."
                : permission === "TRANSITION_ISSUES"
                  ? "Transition work items permission is required."
                  : "Browse space permission is required for this lab.",
      );
  }

  async projects(): Promise<Project[]> {
    const read = jiraReader("project search", "Reload Configure and retry.");
    const projects: Project[] = [];
    let startAt = 0;
    for (;;) {
      const page = read.object(
        await this.json<unknown>(
          `/rest/api/3/project/search?typeKey=software&maxResults=50&startAt=${startAt}`,
        ),
        "projectSearch",
      );
      const values = read.objects(page.values, "projectSearch.values");
      values.forEach((entry, index) => {
        const path = `projectSearch.values[${index}]`;
        const id = read.identifier(entry.id, `${path}.id`);
        const key = read.optionalText(entry.key, `${path}.key`) ?? "";
        const name = read.optionalText(entry.name, `${path}.name`) ?? "";
        const projectTypeKey =
          read.optionalText(entry.projectTypeKey, `${path}.projectTypeKey`) ?? "";
        if (projectTypeKey === "software")
          projects.push({ ...entry, id, key, name, projectTypeKey });
      });
      const isLast = read.optionalBoolean(page.isLast, "projectSearch.isLast");
      const total = page.total;
      if (
        isLast === true ||
        values.length === 0 ||
        (typeof total === "number" && Number.isFinite(total) && startAt + values.length >= total)
      )
        return projects;
      startAt += values.length;
    }
  }

  async freshSpaceLead(): Promise<string> {
    const read = jiraReader("current user", "Reload Configure and retry.");
    const raw = read.object(await this.json<unknown>("/rest/api/3/myself"), "myself");
    const accountId = read.text(raw.accountId, "myself.accountId");
    if (!accountId.trim() || accountId.length > 128)
      throw appError(APP_ERROR_CODE, "Jira could not identify the administrator creating the software space.");
    return accountId;
  }

  async createSoftwareSpace(input: {
    key: string;
    name: string;
    description: string;
    leadAccountId: string;
  }): Promise<string> {
    const read = jiraReader("create project", "Retry to recover the software space.");
    const raw = read.object(
      await this.json<unknown>("/rest/api/3/project", "POST", {
        ...input,
        projectTypeKey: "software",
        projectTemplateKey: "com.pyxis.greenhopper.jira:gh-simplified-agility-kanban",
      }),
      "createProject",
    );
    const id = read.identifier(raw.id, "createProject.id");
    if (!/^[1-9]\d{0,19}$/.test(id) || raw.key !== input.key)
      throw appError(APP_ERROR_CODE, "Jira did not confirm the requested software space. Retry to recover it.");
    return id;
  }

  async freshSpaceProject(idOrKey: string): Promise<{
    id: string;
    key: string;
    name: string;
    description?: string;
    projectTypeKey?: string;
    style?: string;
  } | undefined> {
    const read = jiraReader("project", "Reload Configure and retry.");
    try {
      const raw = read.object(
        await this.json<unknown>(`/rest/api/3/project/${segment(idOrKey)}`),
        "project",
      );
      return {
        id: read.identifier(raw.id, "project.id"),
        key: read.text(raw.key, "project.key"),
        name: read.text(raw.name, "project.name"),
        description: read.textOrNull(raw.description ?? null, "project.description") ?? undefined,
        projectTypeKey: read.optionalText(raw.projectTypeKey, "project.projectTypeKey"),
        style: read.optionalText(raw.style, "project.style"),
      };
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 404) return undefined;
      throw error;
    }
  }

  async project(id: string): Promise<Project> {
    const read = jiraReader("project", "Reload Configure and retry.");
    const raw = read.object(
      await this.json<unknown>(`/rest/api/3/project/${segment(id)}`),
      "project",
    );
    const project: Project = {
      ...raw,
      id: read.identifier(raw.id, "project.id"),
      key: read.optionalText(raw.key, "project.key") ?? "",
      name: read.optionalText(raw.name, "project.name") ?? "",
      projectTypeKey: read.optionalText(raw.projectTypeKey, "project.projectTypeKey") ?? "",
    };
    const issueTypes: NonNullable<Project["issueTypes"]> = [];
    let startAt = 0;
    for (;;) {
      const page = read.object(
        await this.json<unknown>(
          `/rest/api/3/issue/createmeta/${segment(id)}/issuetypes?startAt=${startAt}&maxResults=50`,
        ),
        "createmeta",
      );
      const pageTypes = read.optionalObjects(page.issueTypes, "createmeta.issueTypes");
      pageTypes.forEach((entry, index) => {
        const path = `createmeta.issueTypes[${index}]`;
        const issueType = {
          id: read.identifier(entry.id, `${path}.id`),
          name: read.optionalText(entry.name, `${path}.name`) ?? "",
          subtask: read.optionalBoolean(entry.subtask, `${path}.subtask`) ?? false,
        };
        if (!issueType.subtask) issueTypes.push(issueType);
      });
      startAt += pageTypes.length;
      if (pageTypes.length === 0) break;
      const total = page.total;
      if (typeof total === "number" && Number.isFinite(total)) {
        if (startAt >= total) break;
      } else if (pageTypes.length < 50) break;
    }
    return { ...project, issueTypes };
  }

  async linkTypes(): Promise<{ id: string; name: string }[]> {
    const read = jiraReader("link type", "Open Configure and retry.");
    const result = read.object(
      await this.json<unknown>("/rest/api/3/issueLinkType"),
      "issueLinkType",
    );
    return read.objects(result.issueLinkTypes, "issueLinkTypes").map((entry, index) => ({
      id: read.identifier(entry.id, `issueLinkTypes[${index}].id`),
      name: read.text(entry.name, `issueLinkTypes[${index}].name`),
    }));
  }

  async issue(id: string): Promise<JiraIssue> {
    const read = jiraReader("issue", "Reload the work item and retry.");
    const raw = read.object(
      await this.json<unknown>(
        `/rest/api/3/issue/${segment(id)}?fields=project,status,labels,issuelinks,description,summary,duedate,created&properties=asfound,asfound-lookback,asfound-containment,asfound-notice,asfound-notice-withdrawal,asfound-event,asfound-event-setup,asfound-check-proposal,asfound-case-review`,
      ),
      "issue",
    );
    const fields = read.object(raw.fields, "issue.fields");
    const project = read.optionalObject(fields.project, "issue.fields.project");
    const status = read.optionalObject(fields.status, "issue.fields.status");
    const statusName =
      status === undefined
        ? undefined
        : read.optionalText(status.name, "issue.fields.status.name");
    const statusId =
      status === undefined
        ? undefined
        : read.optionalIdentifier(status.id, "issue.fields.status.id");
    const labels =
      fields.labels === undefined || fields.labels === null
        ? undefined
        : read
            .array(fields.labels, "issue.fields.labels")
            .map((label, index) => read.text(label, `issue.fields.labels[${index}]`));
    const issuelinks =
      fields.issuelinks === undefined || fields.issuelinks === null
        ? undefined
        : read
            .array(fields.issuelinks, "issue.fields.issuelinks")
            .map((value, index) => {
              const path = `issue.fields.issuelinks[${index}]`;
              const link = read.object(value, path);
              const type = read.optionalObject(link.type, `${path}.type`);
              const outward = read.optionalObject(link.outwardIssue, `${path}.outwardIssue`);
              const inward = read.optionalObject(link.inwardIssue, `${path}.inwardIssue`);
              return {
                ...(type === undefined
                  ? {}
                  : { type: { id: read.identifier(type.id, `${path}.type.id`) } }),
                ...(outward === undefined
                  ? {}
                  : { outwardIssue: { id: read.identifier(outward.id, `${path}.outwardIssue.id`) } }),
                ...(inward === undefined
                  ? {}
                  : { inwardIssue: { id: read.identifier(inward.id, `${path}.inwardIssue.id`) } }),
              };
            });
    const properties = read.optionalObject(raw.properties, "issue.properties");
    const issueId = raw.id === undefined ? undefined : read.identifier(raw.id, "issue.id");
    const remainingFields: Record<string, unknown> = { ...fields };
    delete remainingFields.status;
    delete remainingFields.labels;
    delete remainingFields.issuelinks;
    const normalized = {
      ...raw,
      ...(issueId === undefined ? {} : { id: issueId }),
      key: read.optionalText(raw.key, "issue.key") ?? "",
      fields: {
        ...remainingFields,
        ...(project === undefined
          ? {}
          : {
              project: {
                ...project,
                id: read.identifier(project.id, "issue.fields.project.id"),
              },
            }),
        ...(status === undefined
          ? {}
          : {
              status: {
                ...status,
                ...(statusId === undefined ? {} : { id: statusId }),
                ...(statusName === undefined ? {} : { name: statusName }),
              },
            }),
        ...(labels === undefined ? {} : { labels }),
        ...(issuelinks === undefined ? {} : { issuelinks }),
      },
      ...(properties === undefined ? {} : { properties }),
    };
    return normalized as unknown as JiraIssue;
  }

  /**
   * The status transition Jira's changelog records into the work item's
   * current status: the status id it moved from and, when Jira recorded one,
   * the transition time in epoch milliseconds. Used by the scheduled release
   * sweep when the issue-updated event was not delivered.
   */
  async previousStatusChange(
    issueId: string,
  ): Promise<{ from: string; at?: number } | undefined> {
    const read = jiraReader("issue history", "Reload the work item and retry.");
    const raw = read.object(
      await this.json<unknown>(
        `/rest/api/3/issue/${segment(issueId)}?fields=status&expand=changelog`,
      ),
      "issue",
    );
    const fields = read.object(raw.fields, "issue.fields");
    const status = read.optionalObject(fields.status, "issue.fields.status");
    const currentName =
      status === undefined
        ? undefined
        : read.optionalText(status.name, "issue.fields.status.name");
    const currentId =
      status === undefined
        ? undefined
        : read.optionalIdentifier(status.id, "issue.fields.status.id");
    const changelog = read.optionalObject(raw.changelog, "issue.changelog");
    if (!changelog) return undefined;
    let histories = read.optionalObjects(
      changelog.histories,
      "issue.changelog.histories",
    );
    const totalValue = changelog.total;
    const total =
      typeof totalValue === "number" &&
      Number.isSafeInteger(totalValue) &&
      totalValue >= 0
        ? totalValue
        : typeof totalValue === "string" && /^\d+$/.test(totalValue)
          ? Number(totalValue)
          : histories.length;
    let timestampsTrusted = true;
    if (total > histories.length) {
      // The expanded changelog returned only its first page. Read the last page
      // of the changelog endpoint for the newest histories; a malformed or
      // empty page omits the transition time so the sweep fails closed.
      const pageSize = 100;
      const startAt = Math.max(0, total - pageSize);
      const rawPage = await this.json<unknown>(
        `/rest/api/3/issue/${segment(issueId)}/changelog?startAt=${startAt}&maxResults=${pageSize}`,
      );
      try {
        const page = read.object(rawPage, "issue.changelogPage");
        const values = read.objects(page.values, "issue.changelogPage.values");
        if (values.length > 0) histories = values;
        else timestampsTrusted = false;
      } catch {
        timestampsTrusted = false;
      }
    }
    const statusId = (value: unknown) => {
      if (typeof value === "string" && value.length > 0 && value.length <= 128)
        return value;
      if (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value > 0
      )
        return String(value);
      return undefined;
    };
    const matches: {
      from: string;
      created?: number;
      current: boolean;
      order: number;
    }[] = [];
    for (const [historyIndex, history] of histories.entries()) {
      const created =
        typeof history.created === "string"
          ? Date.parse(history.created)
          : NaN;
      const items = read.optionalObjects(
        history.items,
        `issue.changelog.histories[${historyIndex}].items`,
      );
      for (const item of items) {
        if (item.field !== "status" && item.fieldId !== "status") continue;
        const from = statusId(item.from);
        if (from === undefined) continue;
        const to = statusId(item.to);
        const toString =
          Object.hasOwn(item, "toString") &&
          typeof item["toString"] === "string"
            ? item["toString"].trim()
            : undefined;
        const current =
          (currentId !== undefined && to === currentId) ||
          (currentName !== undefined &&
            toString !== undefined &&
            toString.toLowerCase() === currentName.trim().toLowerCase());
        matches.push({
          from,
          ...(Number.isFinite(created) ? { created } : {}),
          current,
          order: matches.length,
        });
      }
    }
    if (!matches.length) return undefined;
    const ordered = [...matches].sort((left, right) => {
      if (
        left.created !== undefined &&
        right.created !== undefined &&
        left.created !== right.created
      )
        return right.created - left.created;
      return right.order - left.order;
    });
    const chosen = ordered.find((entry) => entry.current);
    // The entry time is returned only for a transition into the current status.
    if (!chosen) return { from: ordered[0].from };
    return {
      from: chosen.from,
      ...(timestampsTrusted && chosen.created !== undefined
        ? { at: chosen.created }
        : {}),
    };
  }

  /** The status id the work item moved from into its current status. */
  async previousStatusId(issueId: string): Promise<string | undefined> {
    return (await this.previousStatusChange(issueId))?.from;
  }

  async findSample(
    projectId: string,
    identityLabel: string,
  ): Promise<JiraIssue | undefined> {
    const read = jiraReader("search", "Reload the sample and retry.");
    const result = read.object(
      await this.json<unknown>(
        "/rest/api/3/search/jql",
        "POST",
        {
          jql: `project = ${Number(projectId)} AND labels = "${identityLabel}"`,
          fields: ["project", "status", "labels", "issuelinks"],
          properties: [
            "asfound",
            "asfound-notice",
            "asfound-event",
            "asfound-event-setup",
          ],
          maxResults: 2,
        },
      ),
      "search",
    );
    const issues = read.objects(result.issues, "search.issues");
    if (issues.length > 1)
      throw appError(APP_ERROR_CODE,
        "Duplicate sample records were found. Resolve the duplicate before retrying setup.",
      );
    if (!issues[0]) return undefined;
    return {
      ...issues[0],
      id: read.identifier(issues[0].id, "search.issues[0].id"),
    } as unknown as JiraIssue;
  }

  /** Every work item in the space carrying the sample label, across search pages. */
  async findSampleItems(projectId: string): Promise<JiraIssue[]> {
    const read = jiraReader("search", "Reload the sample and retry.");
    const issues: JiraIssue[] = [];
    let nextPageToken: string | undefined;
    for (;;) {
      const result = read.object(
        await this.json<unknown>("/rest/api/3/search/jql", "POST", {
          jql: `project = ${Number(projectId)} AND labels = "${SAMPLE_LABEL}"`,
          fields: ["project", "status", "labels"],
          // Jira returns at most five properties per search. These are the
          // values the check reads; propertyKeys reports every other key.
          properties: [
            "asfound",
            "asfound-notice",
            "asfound-notice-withdrawal",
            "asfound-event",
            "asfound-event-setup",
          ],
          maxResults: 100,
          ...(nextPageToken === undefined ? {} : { nextPageToken }),
        }),
        "search",
      );
      for (const [index, raw] of read.objects(result.issues, "search.issues").entries()) {
        issues.push({
          ...raw,
          id: read.identifier(raw.id, `search.issues[${index}].id`),
        } as unknown as JiraIssue);
      }
      if (read.optionalBoolean(result.isLast, "search.isLast") === true) break;
      const next = result.nextPageToken;
      if (next === undefined || next === null) break;
      if (typeof next !== "string" || next.length === 0 || next === nextPageToken)
        throw appError(
          APP_ERROR_CODE,
          "Jira returned an invalid sample search page. Reload the sample and retry.",
        );
      nextPageToken = next;
    }
    return issues;
  }

  /** All property keys set on a work item. */
  async propertyKeys(issueId: string): Promise<string[]> {
    const read = jiraReader("issue properties", "Reload the work item and retry.");
    const result = read.object(
      await this.json<unknown>(`/rest/api/3/issue/${segment(issueId)}/properties`),
      "issue.properties",
    );
    return read
      .objects(result.keys, "issue.properties.keys")
      .map((entry, index) =>
        read.text(entry.key, `issue.properties.keys[${index}].key`),
      );
  }

  private async setEventSetup(
    setup: EventSetup,
    store: EventSetupStore,
    updateJira = true,
  ): Promise<void> {
    if (Buffer.byteLength(JSON.stringify(setup), "utf8") > 32768)
      throw appError(APP_ERROR_CODE,
        "The sample event ledger exceeds Jira's entity-property limit.",
      );
    try {
      await store.put(setup.standardIssueId, setup);
    } catch (error: unknown) {
      if (!isDeepStrictEqual(await store.get(setup.standardIssueId), setup))
        throw error;
    }
    if (!updateJira) return;
    try {
      await this.json(
        `/rest/api/3/issue/${segment(setup.standardIssueId)}/properties/asfound-event-setup`,
        "PUT",
        setup,
      );
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 429) throw error;
      const current = await this.issue(setup.standardIssueId);
      if (
        !isDeepStrictEqual(current.properties?.["asfound-event-setup"], setup)
      )
        throw error;
    }
  }

  /** Seed or repair at most one dated event before yielding to the caller. */
  async seedEvents(
    standardIssueId: string,
    projectId: string,
    issueTypeId: string,
    linkTypeId: string,
    events: SampleEvent[],
    store: EventSetupStore,
  ): Promise<SampleEvent | undefined> {
    const standard = await this.issue(standardIssueId);
    const stored = await store.get(standardIssueId);
    if (
      stored === undefined &&
      standard.properties?.["asfound-event-setup"] !== undefined
    )
      throw appError(APP_ERROR_CODE,
        "The authoritative sample event ledger is missing. Editable Jira metadata cannot establish event ownership.",
      );
    const setup = eventSetup(standard, projectId, stored);
    const requested = events.map(sampleEvent);
    if (
      new Set(requested.map((event) => event.id)).size !== requested.length ||
      requested.some((event) => event.instrumentId !== setup.instrumentId) ||
      requested.some(
        (event) =>
          event.linkedTo !== undefined &&
          !requested.some((target) => target.id === event.linkedTo),
      ) ||
      setup.events.some(
        (entry) =>
          entry.removed ||
          !requested.some((event) => isDeepStrictEqual(event, entry.event)),
      )
    )
      throw appError(APP_ERROR_CODE,
        "The sample events changed or their reset is unfinished. Repair the event ledger before retrying.",
      );
    for (const event of requested) {
      let entry = setup.events.find((entry) => entry.event.id === event.id);
      if (!entry) {
        entry = {
          event,
          label: eventLabel(standardIssueId, event),
          pending: false,
        };
        setup.events.push(entry);
      }
      const hadIssue = entry.issueId !== undefined;
      if (!entry.issueId) {
        const found = await this.findSample(projectId, entry.label);
        if (found) {
          if (!entry.pending)
            throw appError(APP_ERROR_CODE,
              "The event has no authoritative pending create intent. Editable Jira metadata cannot establish event ownership.",
            );
          assertEventOwnership(found, setup, entry);
          entry.issueId = found.id;
          entry.pending = false;
          entry.recovered = true;
        } else {
          if (entry.pending)
            throw appError(APP_ERROR_CODE,
              "The previous sample event create has an unknown outcome. Wait for Jira search to index it and retry.",
            );
          entry.pending = true;
          try {
            await this.setEventSetup(setup, store);
          } catch (error: unknown) {
            try {
              if (isDeepStrictEqual(await store.get(standardIssueId), setup)) {
                entry.pending = false;
                await this.setEventSetup(setup, store, false);
              }
            } catch (cleanupError: unknown) {
              if (!(error instanceof JiraError && error.status === 429))
                throw cleanupError;
              error.cause = cleanupError;
            }
            throw error;
          }
          let created: { id: string; key: string };
          try {
            created = await this.json("/rest/api/3/issue", "POST", {
              fields: {
                project: { id: projectId },
                issuetype: { id: issueTypeId },
                summary: event.summary,
                labels: [SAMPLE_LABEL, "asfound-event", entry.label],
              },
              properties: [
                { key: "asfound-event", value: { version: 1, ...event } },
              ],
            });
          } catch (error: unknown) {
            if (
              error instanceof JiraError &&
              [400, 401, 403, 422, 429].includes(error.status)
            ) {
              entry.pending = false;
              // During throttling, clear the authoritative intent without
              // another Jira request that could replace the retry window.
              await this.setEventSetup(setup, store, error.status !== 429);
            }
            throw error;
          }
          if (
            typeof created?.id !== "string" ||
            !created.id.trim() ||
            created.id === standardIssueId
          )
            throw appError(APP_ERROR_CODE,
              "The sample event create acknowledgement is invalid and its outcome is unknown. Retry recovery after Jira search indexes it.",
            );
          entry.issueId = created.id;
          entry.pending = false;
        }
        await this.setEventSetup(setup, store);
      } else if (
        !isDeepStrictEqual(standard.properties?.["asfound-event-setup"], setup)
      ) {
        // SQL may have persisted the issue before Jira throttled the mirror.
        await this.setEventSetup(setup, store);
        standard.properties = {
          ...standard.properties,
          "asfound-event-setup": structuredClone(setup),
        };
      }
      const issue = await this.issue(entry.issueId);
      assertEventOwnership(issue, setup, entry);
      const linkTarget =
        event.linkedTo === undefined
          ? standardIssueId
          : setup.events.find((target) => target.event.id === event.linkedTo)
              ?.issueId;
      if (!linkTarget)
        throw appError(APP_ERROR_CODE,
          "The linked sample event has no work item. Retry sample setup.",
        );
      const linked = await this.link(issue, linkTarget, linkTypeId);
      if (!hadIssue || linked) return event;
    }
  }

  async removeEvents(
    standardIssueId: string,
    projectId: string,
    store: EventSetupStore,
  ): Promise<void> {
    const stored = await store.get(standardIssueId);
    let standard: JiraIssue;
    try {
      standard = await this.issue(standardIssueId);
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 404) {
        if (
          stored !== undefined &&
          storedEventSetup(stored, standardIssueId, projectId).events.some(
            (entry) =>
              !entry.removed && (entry.pending || entry.issueId !== undefined),
          )
        )
          throw appError(APP_ERROR_CODE,
            "Reset stopped: the standard is missing while sample event ownership is unresolved. The authoritative ledger has been retained.",
          );
        return;
      }
      throw error;
    }
    if (stored === undefined) {
      if (standard.properties?.["asfound-event-setup"] !== undefined)
        throw appError(APP_ERROR_CODE,
          "The authoritative sample event ledger is missing. Reset cannot establish event ownership from editable Jira metadata.",
        );
      return;
    }
    const setup = eventSetup(standard, projectId, stored);
    for (const entry of setup.events) {
      if (entry.removed) continue;
      if (!entry.issueId) {
        if (!entry.pending) continue;
        const found = await this.findSample(projectId, entry.label);
        if (!found)
          throw appError(APP_ERROR_CODE,
            "Reset stopped: a sample event create has an unknown outcome. Wait for Jira search to index it and retry.",
          );
        assertEventOwnership(found, setup, entry);
        entry.issueId = found.id;
        entry.pending = false;
        entry.recovered = true;
        await this.setEventSetup(setup, store);
      }
      let issue: JiraIssue | undefined;
      try {
        issue = await this.issue(entry.issueId);
      } catch (error: unknown) {
        if (!(error instanceof JiraError && error.status === 404)) throw error;
      }
      if (issue) {
        assertEventOwnership(issue, setup, entry);
        if (entry.recovered)
          throw appError(APP_ERROR_CODE,
            `Reset stopped: recovered event ownership is unconfirmed for ${issue.key}. Verify ownership and remove only a confirmed sample event manually, or repair the mapping, then retry.`,
          );
        try {
          await this.json(`/rest/api/3/issue/${segment(issue.id)}`, "DELETE");
        } catch (error: unknown) {
          if (!(error instanceof JiraError && error.status === 404)) {
            try {
              await this.issue(issue.id);
            } catch (readError: unknown) {
              if (!(readError instanceof JiraError && readError.status === 404))
                throw readError;
              entry.removed = true;
            }
            if (!entry.removed) throw error;
          }
        }
      }
      entry.removed = true;
      await this.setEventSetup(setup, store);
    }
  }

  create(
    projectId: string,
    issueTypeId: string,
    record: LabRecord,
    identityLabel: string,
  ): Promise<{ id: string; key: string }> {
    return this.json("/rest/api/3/issue", "POST", {
      fields: {
        project: { id: projectId },
        issuetype: { id: issueTypeId },
        summary: `${record.kind === "calibration" && record.data.result === "fail" ? "Failed calibration" : record.kind[0].toUpperCase() + record.kind.slice(1)}: ${record.data.id}`,
        labels: [SAMPLE_LABEL, identityLabel],
      },
      properties: [{ key: "asfound", value: recordProperty(record) }],
    });
  }

  async caseLabUrl(projectId: string, labPath: (projectKey: string) => string) {
    const project = await this.json<Pick<Project, "id" | "key"> & { self: string }>(
      `/rest/api/3/project/${segment(projectId)}`,
    );
    const origin = new URL(project.self);
    if (origin.protocol !== "https:" || origin.username || origin.password ||
      project.id !== projectId || typeof project.key !== "string" || !project.key.trim())
      throw appError(APP_ERROR_CODE, "The Jira space link could not be verified.");
    return new URL(labPath(project.key), origin.origin).href;
  }

  createCaseReview(
    projectId: string,
    issueTypeId: string,
    summary: string,
    description: AdfNode,
    claimLabel: string,
    marker: string,
  ): Promise<{ id: string }> {
    return this.json("/rest/api/3/issue", "POST", {
      fields: {
        project: { id: projectId },
        issuetype: { id: issueTypeId },
        summary,
        description,
        labels: ["asfound-case-review", claimLabel],
      },
      properties: [{ key: "asfound-case-review", value: { marker } }],
    });
  }

  async findCaseReview(projectId: string, claimLabel: string) {
    if (!/^\d+$/.test(projectId) || !/^asfound-case-review-[0-9a-f-]{36}$/.test(claimLabel))
      throw appError(APP_ERROR_CODE, "The Jira review claim could not be verified.");
    const read = jiraReader("search", "Reload the review claim and retry.");
    const result = read.object(
      await this.json<unknown>(
        "/rest/api/3/search/jql",
        "POST",
        {
          jql: `project = ${projectId} AND labels = "${claimLabel}"`,
          fields: ["project"],
          maxResults: 2,
        },
      ),
      "search",
    );
    const issues = read.objects(result.issues, "search.issues");
    if (issues.length > 1)
      throw appError(APP_ERROR_CODE, "Multiple Jira work items match this review claim.");
    if (!issues[0]) return undefined;
    return {
      ...issues[0],
      id: read.identifier(issues[0].id, "search.issues[0].id"),
    } as unknown as Pick<JiraIssue, "id">;
  }

  async link(from: JiraIssue, to: string, typeId: string): Promise<boolean> {
    if (
      from.fields.issuelinks.some(
        (link) => link.type.id === typeId && link.outwardIssue?.id === to,
      )
    )
      return false;
    await this.json("/rest/api/3/issueLink", "POST", {
      type: { id: typeId },
      inwardIssue: { id: from.id },
      outwardIssue: { id: to },
    });
    return true;
  }

  async setEvidence(issueId: string, evidence: Pick<LookBackSummary, "hash">): Promise<void> {
    if (Buffer.byteLength(JSON.stringify(evidence), "utf8") > 32768)
      throw appError(APP_ERROR_CODE,
        "Calibration evidence exceeds Jira's entity-property limit.",
      );
    await this.json(
      `/rest/api/3/issue/${segment(issueId)}/properties/asfound-lookback`,
      "PUT",
      { hash: evidence.hash },
    );
  }

  async setRecord(issueId: string, input: LabRecord): Promise<void> {
    const record = recordProperty(parseRecord(input));
    if (Buffer.byteLength(JSON.stringify(record), "utf8") > 32768)
      throw appError(APP_ERROR_CODE, "Lab record exceeds Jira's entity-property limit.");
    await this.json(
      `/rest/api/3/issue/${segment(issueId)}/properties/asfound`,
      "PUT",
      record,
    );
  }

  async probeProperty(issueId: string, nonce: string): Promise<void> {
    const value = { version: 1, probe: nonce };
    const receipt = { version: 1, probe: null };
    try {
      await this.json(
        `/rest/api/3/issue/${segment(issueId)}/properties/asfound-self-test`,
        "PUT",
        value,
      );
      const property = await this.json<{
        properties?: { "asfound-self-test"?: unknown };
      }>(
        `/rest/api/3/issue/${segment(issueId)}?fields=project&properties=asfound-self-test`,
      );
      if (!isDeepStrictEqual(property.properties?.["asfound-self-test"], value))
        throw appError(APP_ERROR_CODE,
          "The diagnostic property read did not match its write.",
        );
    } finally {
      await this.json(
        `/rest/api/3/issue/${segment(issueId)}/properties/asfound-self-test`,
        "PUT",
        receipt,
      );
      const cleared = await this.json<{
        properties?: { "asfound-self-test"?: unknown };
      }>(
        `/rest/api/3/issue/${segment(issueId)}?fields=project&properties=asfound-self-test`,
      );
      if (
        !isDeepStrictEqual(cleared.properties?.["asfound-self-test"], receipt)
      )
        throw appError(APP_ERROR_CODE,
          "The diagnostic property cleanup could not be verified.",
        );
    }
  }

  async setContainment(issueId: string, value: unknown): Promise<void> {
    await this.json(
      `/rest/api/3/issue/${segment(issueId)}/properties/asfound-containment`,
      "PUT",
      value,
    );
  }

  async deleteContainment(issueId: string): Promise<void> {
    try {
      await this.json(
        `/rest/api/3/issue/${segment(issueId)}/properties/asfound-containment`,
        "DELETE",
      );
    } catch (error: unknown) {
      if (!(error instanceof JiraError && error.status === 404)) throw error;
    }
  }

  async reconcilePrivateProperties(issueId: string, projectId: string, verifiedIssue?: JiraIssue): Promise<boolean> {
    const issue = verifiedIssue ?? await this.issue(issueId);
    if (issue.id !== issueId || issue.fields.project.id !== projectId || !issue.fields.labels.includes(SAMPLE_LABEL))
      throw appError(APP_ERROR_CODE, "Privacy cleanup requires a verified, owned sample work item.");
    const marker = issue.properties?.["asfound-containment"];
    if (marker !== undefined) {
      const object = marker && typeof marker === "object" && !Array.isArray(marker) ? marker as Record<string, unknown> : {};
      const valid = object.version === 1 && object.held === true &&
        typeof object.lotId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(object.lotId) &&
        typeof object.calibrationIssueId === "string" && /^\d{1,20}$/.test(object.calibrationIssueId) &&
        typeof object.hash === "string" && /^[a-f0-9]{64}$/.test(object.hash) &&
        typeof object.revision === "string" && /^[a-f0-9]{64}$/.test(object.revision) &&
        typeof object.generation === "string" && /^[A-Za-z0-9-]{1,128}$/.test(object.generation) &&
        typeof object.evidenceLink === "string" && /^\/browse\/[A-Za-z][A-Za-z0-9_]*-\d+$/.test(object.evidenceLink);
      const privateMarker = object.version === 2 && object.held === true &&
        typeof object.generation === "string" && /^[A-Za-z0-9-]{1,128}$/.test(object.generation);
      const kept = privateMarker ? { version: 2, held: true, generation: object.generation }
        : valid ? Object.fromEntries(Object.entries(object).filter(([key]) => [
        "version", "held", "lotId", "calibrationIssueId", "hash", "revision", "generation", "evidenceLink",
      ].includes(key))) : { version: 1, held: true };
      if (!isDeepStrictEqual(marker, kept)) await this.setContainment(issueId, kept);
    }
    const evidence = issue.properties?.["asfound-lookback"];
    if (evidence && typeof evidence.hash === "string" && /^[a-f0-9]{64}$/.test(evidence.hash) && !isDeepStrictEqual(evidence, { hash: evidence.hash }))
      await this.setEvidence(issueId, evidence);
    const { keys } = await this.json<{ keys: { key: string }[] }>(
      `/rest/api/3/issue/${segment(issueId)}/properties`,
    );
    const remove = keys.filter(({ key }) =>
      /^asfound-notebook(?:-[a-f0-9]{64}-\d+)?$|^asfound-evidence-[a-f0-9]{64}(?:-\d+)?$/.test(key) ||
      (key === "asfound-lookback" && (!evidence || typeof evidence.hash !== "string" || !/^[a-f0-9]{64}$/.test(evidence.hash))),
    );
    for (const { key } of remove.slice(0, 10)) {
      try {
        await this.json(`/rest/api/3/issue/${segment(issueId)}/properties/${segment(key)}`, "DELETE");
      } catch (error: unknown) {
        if (error instanceof JiraError && error.status === 404) return false;
        throw error;
      }
    }
    return remove.length <= 10;
  }

  async privacyCommentPage(
    issueId: string, offset: number, accountId?: string, previousId?: string,
  ): Promise<{ accounts: string[]; nextOffset?: number; previousId?: string }> {
    const ownAccountId = await this.appAccountId();
    const start = previousId === undefined ? offset : offset - 1;
    const page = await this.json<{
      comments: { id: string; body: AdfNode; author?: { accountId?: string }; visibility?: unknown }[];
      total: number;
    }>(`/rest/api/3/issue/${segment(issueId)}/comment?startAt=${start}&maxResults=${previousId === undefined ? 10 : 11}&orderBy=created`);
    if (previousId !== undefined && page.comments[0]?.id !== previousId)
      return { accounts: [], nextOffset: 0 };
    const accounts = new Set<string>();
    const nextOffset = start + page.comments.length;
    const lastId = page.comments.at(-1)?.id;
    if (nextOffset < page.total && (nextOffset <= offset || !lastId))
      throw appError(APP_ERROR_CODE, "Jira returned an incomplete privacy comment page.");
    const visit = (node: AdfNode): AdfNode => {
      if (node.type === "mention" && typeof node.attrs?.id === "string") {
        if (accountId === node.attrs.id) return { type: "text", text: "Former user" };
        accounts.add(node.attrs.id);
      }
      return node.content ? { ...node, content: node.content.map(visit) } : node;
    };
    for (const comment of page.comments.slice(previousId === undefined ? 0 : 1)) {
      if (comment.author?.accountId !== ownAccountId) continue;
      const body = visit(comment.body);
      if (accountId !== undefined && !isDeepStrictEqual(body, comment.body))
        await this.updateEvidenceComment(
          issueId,
          comment.id,
          body,
          comment.visibility,
        );
    }
    return { accounts: [...accounts].sort(), ...(nextOffset < page.total ? { nextOffset, previousId: lastId } : {}) };
  }

  async addLabel(issueId: string, label: string): Promise<void> {
    await this.json(`/rest/api/3/issue/${segment(issueId)}`, "PUT", {
      update: { labels: [{ add: label }] },
    });
  }

  async removeLabel(issueId: string, label: string): Promise<void> {
    await this.json(`/rest/api/3/issue/${segment(issueId)}`, "PUT", {
      update: { labels: [{ remove: label }] },
    });
  }

  async markNoticeWithdrawn(issueId: string, evidence: unknown): Promise<void> {
    await this.json(`/rest/api/3/issue/${segment(issueId)}`, "PUT", {
      update: { labels: [{ add: "asfound-notice-withdrawn" }] },
      properties: [{ key: "asfound-notice-withdrawal", value: evidence }],
    });
  }

  async transitions(
    issueId: string,
  ): Promise<{ id: string; name: string; to: { id: string; name: string } }[]> {
    const read = jiraReader("issue transitions", "Reload the work item and retry.");
    const result = read.object(
      await this.json<unknown>(`/rest/api/3/issue/${segment(issueId)}/transitions`),
      "transitions",
    );
    return read
      .objects(result.transitions, "transitions.transitions")
      .map((entry, index) => {
        const path = `transitions.transitions[${index}]`;
        const to = read.object(entry.to, `${path}.to`);
        return {
          id: read.identifier(entry.id, `${path}.id`),
          name: read.text(entry.name, `${path}.name`),
          to: {
            id: read.identifier(to.id, `${path}.to.id`),
            name: read.text(to.name, `${path}.to.name`),
          },
        };
      });
  }

  async status(id: string): Promise<{ name: string }> {
    const read = jiraReader("status", "Retry the release check.");
    const value = read.object(
      await this.json<unknown>(`/rest/api/3/status/${segment(id)}`),
      "status",
    );
    if (value.id !== undefined && value.id !== null)
      read.identifier(value.id, "status.id");
    return {
      ...value,
      name: read.text(value.name, "status.name"),
    } as { name: string };
  }

  async transition(issueId: string, transitionId: string): Promise<void> {
    await this.json(
      `/rest/api/3/issue/${segment(issueId)}/transitions`,
      "POST",
      { transition: { id: transitionId } },
    );
  }

  createNotice(
    projectId: string,
    issueTypeId: string,
    lotId: string,
    label: string,
    text: string,
    property: unknown,
  ): Promise<{ id: string; key: string }> {
    return this.json("/rest/api/3/issue", "POST", {
      fields: {
        project: { id: projectId },
        issuetype: { id: issueTypeId },
        summary: `Draft customer notice: ${lotId}`,
        description: commentBody(text),
        labels: [SAMPLE_LABEL, label, "asfound-draft-notice"],
      },
      properties: [{ key: "asfound-notice", value: property }],
    });
  }

  async removeSample(issueId: string, expected: LabRecord): Promise<boolean> {
    let issue: JiraIssue;
    try {
      issue = await this.issue(issueId);
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 404) return false;
      throw error;
    }
    const record = parseRecord(issue.properties?.asfound);
    if (
      !issue.fields.labels.includes(SAMPLE_LABEL) ||
      record.kind !== expected.kind ||
      record.data.id !== expected.data.id
    )
      throw appError(APP_ERROR_CODE,
        "Reset stopped: the work item no longer identifies this sample record.",
      );
    await this.json(`/rest/api/3/issue/${segment(issueId)}`, "DELETE");
    return true;
  }

  async findComment(
    issueId: string,
    text: string | string[],
    actor?: string,
  ): Promise<string | undefined> {
    const accountId = await this.appAccountId();
    const bodies = [text].flat().map((entry) => commentBody(entry, actor));
    let startAt = 0;
    for (;;) {
      const page = await this.json<{
        comments: {
          id: string;
          body: unknown;
          author?: { accountId?: string };
        }[];
        total: number;
      }>(
        `/rest/api/3/issue/${segment(issueId)}/comment?startAt=${startAt}&maxResults=100`,
      );
      const found = page.comments.find(
        (c) =>
          c.author?.accountId === accountId &&
          bodies.some((body) => isDeepStrictEqual(c.body, body)),
      );
      if (found) return found.id;
      startAt += page.comments.length;
      if (startAt >= page.total || page.comments.length === 0) return undefined;
    }
  }

  async evidenceComments(issueId: string): Promise<EvidenceCommentRef[]> {
    const accountId = await this.appAccountId();
    const found: EvidenceCommentRef[] = [];
    let startAt = 0;
    for (;;) {
      const page = await this.json<{
        comments: (EvidenceCommentRef & {
          author?: { accountType: string; accountId?: string };
        })[];
        total: number;
      }>(
        `/rest/api/3/issue/${segment(issueId)}/comment?startAt=${startAt}&maxResults=100`,
      );
      for (const comment of page.comments)
        if (
          comment.author?.accountId === accountId &&
          evidenceHash(comment.body) !== undefined
        )
          found.push({
            id: comment.id,
            body: comment.body,
            ...(comment.visibility === undefined
              ? {}
              : { visibility: comment.visibility }),
          });
      startAt += page.comments.length;
      if (startAt >= page.total || page.comments.length === 0)
        return found.sort((a, b) =>
          /^\d+$/.test(a.id) && /^\d+$/.test(b.id)
            ? BigInt(a.id) < BigInt(b.id)
              ? -1
              : BigInt(a.id) > BigInt(b.id)
                ? 1
                : 0
            : a.id.localeCompare(b.id),
        );
    }
  }

  async updateEvidenceComment(
    issueId: string,
    id: string,
    body: AdfNode,
    visibility?: unknown,
  ): Promise<void> {
    assertCommentWithinLimit(body);
    if (visibility !== undefined) {
      const audience = visibility && typeof visibility === "object"
        ? visibility as Record<string, unknown>
        : {};
      if (
        (audience.type !== "group" && audience.type !== "role") ||
        ![audience.identifier, audience.value].some(
          (entry) => typeof entry === "string" && entry.trim(),
        )
      )
        throw appError(APP_ERROR_CODE, "The Jira comment audience could not be verified.");
    }
    await this.json(
      `/rest/api/3/issue/${segment(issueId)}/comment/${segment(id)}`,
      "PUT",
      { body, ...(visibility === undefined ? {} : { visibility }) },
    );
  }

  async removeEvidenceComment(issueId: string, id: string): Promise<void> {
    try {
      await this.json(
        `/rest/api/3/issue/${segment(issueId)}/comment/${segment(id)}`,
        "DELETE",
      );
    } catch (error: unknown) {
      if (!(error instanceof JiraError && error.status === 404)) throw error;
    }
  }

  async evidenceComment(
    issueId: string,
    commentId: string,
  ): Promise<AdfNode | undefined> {
    const comment = await this.json<EvidenceCommentRef>(
      `/rest/api/3/issue/${segment(issueId)}/comment/${segment(commentId)}`,
    );
    return comment.id === commentId ? comment.body : undefined;
  }

  async evidenceReceipts(issueId: string): Promise<string[]> {
    const { keys } = await this.json<{ keys: { key: string }[] }>(
      `/rest/api/3/issue/${segment(issueId)}/properties`,
    );
    return [...new Set(keys.flatMap(({ key }) => {
      const receipt = /^asfound-evidence-([a-f0-9]{64})$/.exec(key)?.[1];
      return receipt ? [receipt] : [];
    }))].sort();
  }

  async evidenceHandoff(
    issueId: string,
    receipt: string,
    projectId?: string,
    controller?: AbortController,
  ): Promise<EvidenceHandoff | undefined> {
    const read = async (keys: string[]) => {
      controller?.signal.throwIfAborted();
      const issue = await this.json<{
        id: string;
        fields: Pick<JiraIssue["fields"], "project">;
        properties?: Record<string, unknown>;
      }>(
        `/rest/api/3/issue/${segment(issueId)}?fields=project&properties=${keys.map(segment).join(",")}`,
      ).catch((error: unknown) => {
        if (error instanceof JiraError && error.status === 429)
          controller?.abort(error);
        throw error;
      });
      if (
        projectId !== undefined &&
        (issue.id !== issueId || issue.fields.project.id !== projectId)
      )
        return undefined;
      return issue.properties;
    };
    const key = handoffProperty(receipt);
    const value = (await read([key]))?.[key];
    if (value === undefined) return undefined;
    const count = handoffChunkCount(receipt, value);
    if (count === undefined) return parseHandoff(value);
    const keys = Array.from({ length: count }, (_, i) =>
      handoffChunkProperty(receipt, i),
    );
    const parts = await read(keys);
    return assembleHandoff(
      receipt,
      keys.map((name) => {
        const part = parts?.[name];
        if (part === undefined)
          throw appError(APP_ERROR_CODE, "An evidence chunk is missing from Jira.");
        return part;
      }),
    );
  }

  async postEvidenceBody(issueId: string, body: AdfNode): Promise<string> {
    assertCommentWithinLimit(body);
    const result = await this.json<{ id: string }>(
      `/rest/api/3/issue/${segment(issueId)}/comment`,
      "POST",
      { body },
    );
    return result.id;
  }

  async comment(
    issueId: string,
    text: string,
    actor?: string,
  ): Promise<string> {
    const result = await this.json<{ id: string }>(
      `/rest/api/3/issue/${segment(issueId)}/comment`,
      "POST",
      {
        body: commentBody(text, actor),
      },
    );
    return result.id;
  }
}

export function commentBody(text: string, actor?: string) {
  const body = {
    type: "doc",
    version: 1,
    content: [
      ...text.split("\n").map((line) => ({
        type: "paragraph",
        content: [{ type: "text", text: line || " " }],
      })),
      ...(actor
        ? [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Action by " },
                { type: "mention", attrs: { id: actor, text: "Jira user" } },
              ],
            },
          ]
        : []),
    ],
  };
  assertValidEvidenceBody(body);
  return body;
}
