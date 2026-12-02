import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonical } from "../../shared/engine.ts";
import type {
  NotebookChunk,
  NotebookIndex,
  NotebookSnapshot,
} from "./notebook.ts";
import type { LabRecord, LookBackSummary } from "./records.ts";
import { parseRecord } from "./records.ts";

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
    issuelinks: {
      type: { id: string };
      outwardIssue?: { id: string };
      inwardIssue?: { id: string };
    }[];
  };
  properties?: { asfound?: unknown; "asfound-lookback"?: LookBackSummary };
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
  constructor(private readonly request: JiraTransport) {}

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
    permission: "BROWSE_PROJECTS" | "EDIT_ISSUES" | "CREATE_ISSUES",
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
      `/rest/api/3/issue/${segment(id)}?fields=project,status,labels,issuelinks&properties=asfound,asfound-lookback`,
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
        properties: ["asfound"],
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

  async invalidateNotebook(issueIds: string[]): Promise<void> {
    for (const issueId of issueIds) {
      try {
        await this.json(
          `/rest/api/3/issue/${segment(issueId)}/properties/asfound-notebook`,
          "PUT",
          { version: 1, ready: false } satisfies NotebookIndex,
        );
      } catch (error: unknown) {
        if (!(error instanceof JiraError && error.status === 404)) throw error;
      }
    }
  }

  async publishNotebook(
    issueIds: string[],
    snapshot: NotebookSnapshot,
    register?: (revision: string) => Promise<void>,
    verify?: () => Promise<void>,
  ): Promise<void> {
    const content = canonical(snapshot);
    const revision = createHash("sha256").update(content).digest("hex");
    const limit = 24 * 1024;
    const chunks: NotebookChunk[] = [];
    let chunk: NotebookChunk = { version: 1, revision, index: 0, data: "" };
    let size = Buffer.byteLength(JSON.stringify(chunk), "utf8");
    for (const point of content) {
      const length = Buffer.byteLength(JSON.stringify(point), "utf8") - 2;
      if (size + length > limit) {
        chunks.push(chunk);
        chunk = { version: 1, revision, index: chunks.length, data: "" };
        size = Buffer.byteLength(JSON.stringify(chunk), "utf8");
      }
      chunk.data += point;
      size += length;
    }
    chunks.push(chunk);
    const index: NotebookIndex = {
      version: 1,
      ready: true,
      revision,
      chunks: chunks.map(
        (part) => `asfound-notebook-${revision}-${part.index}`,
      ),
    };
    if (Buffer.byteLength(JSON.stringify(index), "utf8") > limit)
      throw new Error("Notebook index exceeds Jira's entity-property limit.");
    await verify?.();
    for (const issueId of issueIds) {
      for (const part of chunks)
        await this.json(
          `/rest/api/3/issue/${segment(issueId)}/properties/${segment(index.chunks[part.index])}`,
          "PUT",
          part,
        );
    }
    await verify?.();
    await register?.(revision);
    await verify?.();
    for (const issueId of issueIds)
      await this.json(
        `/rest/api/3/issue/${segment(issueId)}/properties/asfound-notebook`,
        "PUT",
        index,
      );
    await verify?.();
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
  ): Promise<string | undefined> {
    let startAt = 0;
    for (;;) {
      const page = await this.json<{
        comments: {
          id: string;
          body: unknown;
          author?: { accountType: string };
        }[];
        total: number;
      }>(
        `/rest/api/3/issue/${segment(issueId)}/comment?startAt=${startAt}&maxResults=100`,
      );
      const found = page.comments.find(
        (c) =>
          c.author?.accountType === "app" &&
          isDeepStrictEqual(c.body, commentBody(text)),
      );
      if (found) return found.id;
      startAt += page.comments.length;
      if (startAt >= page.total || page.comments.length === 0) return undefined;
    }
  }

  async comment(issueId: string, text: string): Promise<string> {
    const result = await this.json<{ id: string }>(
      `/rest/api/3/issue/${segment(issueId)}/comment`,
      "POST",
      {
        body: commentBody(text),
      },
    );
    return result.id;
  }
}

function commentBody(text: string) {
  return {
    type: "doc",
    version: 1,
    content: text.split("\n").map((line) => ({
      type: "paragraph",
      content: [{ type: "text", text: line || " " }],
    })),
  };
}
