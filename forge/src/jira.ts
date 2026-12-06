import { isDeepStrictEqual } from "node:util";
import {
  notebookExport,
  type NotebookIndex,
  type NotebookSnapshot,
} from "./notebook.ts";
import type { LabRecord, LookBackSummary } from "./records.ts";
import { parseRecord } from "./records.ts";
import {
  type AdfNode,
  type EvidenceCommentRef,
  evidenceHash,
} from "./evidence-comment.ts";
import {
  assembleHandoff,
  handoffChunkCount,
  handoffChunkProperty,
  handoffProperties,
  handoffProperty,
  parseHandoff,
  type EvidenceHandoff,
} from "./evidence-handoff.ts";

export interface JiraResponse {
  status: number;
  ok: boolean;
  text(): Promise<string>;
}

export type JiraTransport = (
  path: string,
  options: { method: string; headers: Record<string, string>; body?: string },
) => Promise<JiraResponse>;

export interface JiraIssue {
  id: string;
  key: string;
  fields: {
    project: { id: string };
    status: { name: string };
    labels: string[];
    description?: unknown;
    issuelinks: {
      type: { id: string };
      outwardIssue?: { id: string };
      inwardIssue?: { id: string };
    }[];
  };
  properties?: {
    asfound?: unknown;
    "asfound-lookback"?: LookBackSummary;
    "asfound-containment"?: unknown;
    "asfound-notice"?: unknown;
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
const segment = (id: string) => encodeURIComponent(id);

export class JiraError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class Jira {
  private readonly ownAccountIds = new Map<string, Promise<string>>();

  constructor(
    private readonly request: JiraTransport,
    private readonly identityScope: () => string = () => "",
  ) {}

  private appAccountId(): Promise<string> {
    const scope = this.identityScope();
    const cached = this.ownAccountIds.get(scope);
    if (cached) return cached;
    const identity = this.json<unknown>("/rest/api/3/myself").then((value) => {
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
        throw new Error(
          "The app account identity could not be resolved. No comments were changed or posted.",
        );
      return value.accountId;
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
    if (!response.ok)
      throw new JiraError(
        response.status,
        `Jira ${method} ${path.split("?")[0]} returned ${response.status}. Check the app permissions and space configuration, then retry.`,
      );
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async requireAdmin(): Promise<void> {
    const value = await this.json<{
      permissions: { ADMINISTER?: { havePermission: boolean } };
    }>("/rest/api/3/mypermissions?permissions=ADMINISTER");
    if (value.permissions.ADMINISTER?.havePermission !== true)
      throw new Error("Jira administrator permission is required.");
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
    const value = await this.json<{
      permissions: Record<string, { havePermission: boolean } | undefined>;
    }>(`/rest/api/3/mypermissions?${query}`);
    if (value.permissions[permission]?.havePermission !== true)
      throw new Error(
        permission === "EDIT_ISSUES"
          ? "Edit work items permission is required for this lab."
          : permission === "CREATE_ISSUES"
            ? "Create work items permission is required to mirror this failed calibration."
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
    const projects: Project[] = [];
    let startAt = 0;
    for (;;) {
      const page = await this.json<{ values: Project[]; isLast: boolean }>(
        `/rest/api/3/project/search?typeKey=software&maxResults=50&startAt=${startAt}`,
      );
      projects.push(
        ...page.values.filter((p) => p.projectTypeKey === "software"),
      );
      if (page.isLast || page.values.length === 0) return projects;
      startAt += page.values.length;
    }
  }

  async project(id: string): Promise<Project> {
    const project = await this.json<Project>(
      `/rest/api/3/project/${segment(id)}`,
    );
    const issueTypes: NonNullable<Project["issueTypes"]> = [];
    let startAt = 0;
    for (;;) {
      const page = await this.json<{
        issueTypes: NonNullable<Project["issueTypes"]>;
        total: number;
      }>(
        `/rest/api/3/issue/createmeta/${segment(id)}/issuetypes?startAt=${startAt}&maxResults=50`,
      );
      issueTypes.push(...page.issueTypes.filter((type) => !type.subtask));
      startAt += page.issueTypes.length;
      if (startAt >= page.total || page.issueTypes.length === 0) break;
    }
    return { ...project, issueTypes };
  }

  async linkTypes(): Promise<{ id: string; name: string }[]> {
    const result = await this.json<{
      issueLinkTypes: { id: string; name: string }[];
    }>("/rest/api/3/issueLinkType");
    return result.issueLinkTypes;
  }

  issue(id: string): Promise<JiraIssue> {
    return this.json(
      `/rest/api/3/issue/${segment(id)}?fields=project,status,labels,issuelinks,description&properties=asfound,asfound-lookback,asfound-containment,asfound-notice`,
    );
  }

  async findSample(
    projectId: string,
    identityLabel: string,
  ): Promise<JiraIssue | undefined> {
    const result = await this.json<{ issues: JiraIssue[] }>(
      "/rest/api/3/search/jql",
      "POST",
      {
        jql: `project = ${Number(projectId)} AND labels = "${identityLabel}"`,
        fields: ["project", "status", "labels", "issuelinks"],
        properties: ["asfound", "asfound-notice"],
        maxResults: 2,
      },
    );
    if (result.issues.length > 1)
      throw new Error(
        "Duplicate sample records were found. Resolve the duplicate before retrying setup.",
      );
    return result.issues[0];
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
      properties: [{ key: "asfound", value: record }],
    });
  }

  async link(from: JiraIssue, to: string, typeId: string): Promise<void> {
    if (
      from.fields.issuelinks.some(
        (link) => link.type.id === typeId && link.outwardIssue?.id === to,
      )
    )
      return;
    await this.json("/rest/api/3/issueLink", "POST", {
      type: { id: typeId },
      inwardIssue: { id: from.id },
      outwardIssue: { id: to },
    });
  }

  async setEvidence(issueId: string, evidence: LookBackSummary): Promise<void> {
    if (Buffer.byteLength(JSON.stringify(evidence), "utf8") > 32768)
      throw new Error(
        "Calibration evidence exceeds Jira's entity-property limit.",
      );
    await this.json(
      `/rest/api/3/issue/${segment(issueId)}/properties/asfound-lookback`,
      "PUT",
      evidence,
    );
  }

  async setRecord(issueId: string, input: LabRecord): Promise<void> {
    const record = parseRecord(input);
    if (Buffer.byteLength(JSON.stringify(record), "utf8") > 32768)
      throw new Error("Lab record exceeds Jira's entity-property limit.");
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
        throw new Error(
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
        throw new Error(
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

  async addHeldLabel(issueId: string): Promise<void> {
    await this.json(`/rest/api/3/issue/${segment(issueId)}`, "PUT", {
      update: { labels: [{ add: "asfound-held" }] },
    });
  }

  async transitions(
    issueId: string,
  ): Promise<{ id: string; name: string; to: { id: string; name: string } }[]> {
    const result = await this.json<{
      transitions: {
        id: string;
        name: string;
        to: { id: string; name: string };
      }[];
    }>(`/rest/api/3/issue/${segment(issueId)}/transitions`);
    return result.transitions;
  }

  status(id: string): Promise<{ name: string }> {
    return this.json(`/rest/api/3/status/${segment(id)}`);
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

  async invalidateNotebook(anchorIssueId: string | null): Promise<void> {
    if (anchorIssueId) {
      try {
        await this.json(
          `/rest/api/3/issue/${segment(anchorIssueId)}/properties/asfound-notebook`,
          "PUT",
          { version: 1, ready: false } satisfies NotebookIndex,
        );
      } catch (error: unknown) {
        if (!(error instanceof JiraError && error.status === 404)) throw error;
      }
    }
  }

  async publishNotebook(
    anchorIssueId: string | null,
    snapshot: NotebookSnapshot,
    register?: (revision: string) => Promise<void>,
  ): Promise<void> {
    const { index, chunks } = notebookExport(snapshot);
    if (!anchorIssueId) return;
    for (const part of chunks)
      await this.json(
        `/rest/api/3/issue/${segment(anchorIssueId)}/properties/${segment(index.chunks[part.index])}`,
        "PUT",
        part,
      );
    await register?.(index.revision);
    await this.json(
      `/rest/api/3/issue/${segment(anchorIssueId)}/properties/asfound-notebook`,
      "PUT",
      index,
    );
  }

  async removeSample(issueId: string, expected: LabRecord): Promise<void> {
    let issue: JiraIssue;
    try {
      issue = await this.issue(issueId);
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 404) return;
      throw error;
    }
    const record = parseRecord(issue.properties?.asfound);
    if (
      !issue.fields.labels.includes(SAMPLE_LABEL) ||
      record.kind !== expected.kind ||
      record.data.id !== expected.data.id
    )
      throw new Error(
        "Reset stopped: the work item no longer identifies this sample record.",
      );
    await this.json(`/rest/api/3/issue/${segment(issueId)}`, "DELETE");
  }

  async findComment(
    issueId: string,
    text: string,
    actor?: string,
  ): Promise<string | undefined> {
    const accountId = await this.appAccountId();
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
          isDeepStrictEqual(c.body, commentBody(text, actor)),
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
        comments: {
          id: string;
          body: AdfNode;
          author?: { accountType: string; accountId?: string };
        }[];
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
  ): Promise<void> {
    await this.json(
      `/rest/api/3/issue/${segment(issueId)}/comment/${segment(id)}`,
      "PUT",
      { body },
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

  async evidenceHandoff(
    issueId: string,
    receipt: string,
  ): Promise<EvidenceHandoff | undefined> {
    const key = handoffProperty(receipt);
    const issue = await this.json<{ properties?: Record<string, unknown> }>(
      `/rest/api/3/issue/${segment(issueId)}?fields=project&properties=${segment(key)}`,
    );
    const value = issue.properties?.[key];
    if (value === undefined) return undefined;
    const count = handoffChunkCount(receipt, value);
    if (count === undefined) return parseHandoff(value);
    const keys = Array.from({ length: count }, (_, i) =>
      handoffChunkProperty(receipt, i),
    );
    const parts = await this.json<{ properties?: Record<string, unknown> }>(
      `/rest/api/3/issue/${segment(issueId)}?fields=project&properties=${keys.map(segment).join(",")}`,
    );
    return assembleHandoff(
      receipt,
      keys.map((name) => {
        const part = parts.properties?.[name];
        if (part === undefined)
          throw new Error("An evidence chunk is missing from Jira.");
        return part;
      }),
    );
  }

  async storeEvidenceHandoff(
    issueId: string,
    receipt: string,
    payload: EvidenceHandoff,
  ): Promise<void> {
    const properties = handoffProperties(payload);
    if (properties.at(-1)?.key !== handoffProperty(receipt))
      throw new Error("Evidence handoff receipt does not match.");
    for (const { key, value } of properties)
      await this.json(
        `/rest/api/3/issue/${segment(issueId)}/properties/${segment(key)}`,
        "PUT",
        value,
      );
  }

  async postEvidenceBody(issueId: string, body: AdfNode): Promise<string> {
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
  return {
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
}
