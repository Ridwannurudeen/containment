import {
  commentLines,
  planReconcile,
  renderEvidenceComment,
  type EvidenceCommentRef,
} from "../../forge/src/evidence-comment.ts";
export type TokenKind = "user" | "system";

export interface CommentResult {
  tokenKind: TokenKind;
  status: number;
  ok: boolean;
  commentId?: string;
  authorAccountId?: string;
  authorDisplayName?: string;
  error?: string;
}

interface CommentResponse {
  id?: string;
  author?: { accountId?: string; displayName?: string };
  errorMessages?: string[];
}

export async function postComment(
  fetchImpl: typeof fetch,
  apiBaseUrl: string,
  token: string,
  tokenKind: TokenKind,
  issueKey: string,
  headline: string,
  evidence: string,
  confirmedBy?: string,
): Promise<CommentResult> {
  const url = `${apiBaseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`;
  const body = {
    body: renderEvidenceComment({ headline, evidence, confirmedBy }),
  };
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: CommentResponse = {};
    try {
      parsed = JSON.parse(text) as CommentResponse;
    } catch {
      parsed = { errorMessages: [text.slice(0, 300)] };
    }
    return {
      tokenKind,
      status: response.status,
      ok: response.ok,
      commentId: parsed.id,
      authorAccountId: parsed.author?.accountId,
      authorDisplayName: parsed.author?.displayName,
      error: response.ok
        ? undefined
        : (parsed.errorMessages ?? []).join("; ") || text.slice(0, 300),
    };
  } catch (error) {
    return {
      tokenKind,
      status: 0,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface IssueText {
  ok: boolean;
  status: number;
  summary?: string;
  description?: string;
  created?: string;
  statusName?: string;
  projectId?: string;
  asfound?: unknown;
  error?: string;
}

interface AdfNode {
  type?: string;
  text?: string;
  content?: AdfNode[];
}

interface IssueResponse {
  fields?: {
    summary?: string;
    description?: AdfNode | string | null;
    created?: string;
    status?: { name?: string };
    project?: { id?: string };
  };
  properties?: { asfound?: unknown };
  errorMessages?: string[];
}

const BLOCKS = new Set([
  "paragraph",
  "heading",
  "listItem",
  "codeBlock",
  "blockquote",
]);

/** Flattens an Atlassian Document Format tree to plain text, one line per block. */
export function adfText(node: AdfNode | string | null | undefined): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "hardBreak") return "\n";
  const inner = (node.content ?? []).map(adfText).join("");
  const own = node.text ?? "";
  return BLOCKS.has(node.type ?? "") ? `${own}${inner}\n` : `${own}${inner}`;
}

export async function getIssue(
  fetchImpl: typeof fetch,
  apiBaseUrl: string,
  token: string,
  issueKey: string,
): Promise<IssueText> {
  const url = `${apiBaseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=summary,description,created,status,project&properties=asfound`;
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    });
    const text = await response.text();
    let parsed: IssueResponse = {};
    try {
      parsed = JSON.parse(text) as IssueResponse;
    } catch {
      parsed = { errorMessages: [text.slice(0, 300)] };
    }
    return {
      ok: response.ok,
      status: response.status,
      summary: parsed.fields?.summary,
      description: adfText(parsed.fields?.description).trim(),
      created: parsed.fields?.created,
      statusName:
        typeof parsed.fields?.status?.name === "string"
          ? parsed.fields.status.name
          : undefined,
      projectId: parsed.fields?.project?.id,
      asfound: parsed.properties?.asfound,
      error: response.ok
        ? undefined
        : (parsed.errorMessages ?? []).join("; ") || text.slice(0, 300),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function findEvidenceComment(
  fetchImpl: typeof fetch,
  apiBaseUrl: string,
  token: string,
  issueKey: string,
  marker: string,
): Promise<boolean> {
  let startAt = 0;
  for (;;) {
    const response = await fetchImpl(
      `${apiBaseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?startAt=${startAt}&maxResults=100`,
      {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (!response.ok)
      throw new Error(
        `Jira comment recovery returned HTTP ${response.status}.`,
      );
    const page = (await response.json()) as {
      comments: { author?: { accountType?: string }; body?: AdfNode }[];
      total: number;
    };
    if (!Array.isArray(page.comments) || !Number.isInteger(page.total))
      throw new Error("Invalid Jira comment page.");
    if (
      page.comments.some(
        (comment) =>
          comment.author?.accountType === "app" &&
          adfText(comment.body).split("\n").includes(marker),
      )
    )
      return true;
    startAt += page.comments.length;
    if (startAt >= page.total || page.comments.length === 0) return false;
  }
}

/**
 * Jira offers no compare-and-set for comments, so two writers (Forge and this
 * agent) can both post before either sees the other. Every writer calls this
 * after posting or finding, and Forge calls its twin on every run: all app
 * comments carrying the exact evidence line are listed, the lowest id stays,
 * is completed with any confirmer or links a duplicate held (shared rule in
 * forge/src/evidence-comment.ts), and only then are the rest deleted. It is
 * idempotent, so an interrupted run is repaired by the next one.
 */
export async function reconcileEvidenceComments(
  fetchImpl: typeof fetch,
  apiBaseUrl: string,
  token: string,
  issueKey: string,
  line: string,
): Promise<string | undefined> {
  const base = `${apiBaseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`;
  const matches: EvidenceCommentRef[] = [];
  let startAt = 0;
  for (;;) {
    const response = await fetchImpl(
      `${base}?startAt=${startAt}&maxResults=100`,
      {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (!response.ok)
      throw new Error(
        `Jira comment recovery returned HTTP ${response.status}.`,
      );
    const page = (await response.json()) as {
      comments: {
        id?: string;
        author?: { accountType?: string };
        body?: AdfNode;
      }[];
      total: number;
    };
    if (!Array.isArray(page.comments) || !Number.isInteger(page.total))
      throw new Error("Invalid Jira comment page.");
    for (const comment of page.comments)
      if (
        typeof comment.id === "string" &&
        comment.author?.accountType === "app" &&
        commentLines(comment.body).includes(line)
      )
        matches.push({ id: comment.id, body: comment.body });
    startAt += page.comments.length;
    if (startAt >= page.total || page.comments.length === 0) break;
  }
  const plan = planReconcile(matches);
  if (!plan) return undefined;
  if (plan.update) {
    const response = await fetchImpl(`${base}/${encodeURIComponent(plan.keep)}`, {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ body: plan.update }),
    });
    if (!response.ok)
      throw new Error(
        `Jira evidence comment update returned HTTP ${response.status}.`,
      );
  }
  for (const id of plan.remove) {
    const response = await fetchImpl(`${base}/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok && response.status !== 404)
      throw new Error(
        `Jira duplicate comment removal returned HTTP ${response.status}.`,
      );
  }
  return plan.keep;
}