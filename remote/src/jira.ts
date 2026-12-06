import {
  evidenceHash,
  renderEvidenceComment,
  FULL_COMMENT_LIMIT,
  renderEvidenceSummary,
  TASK_REPLY_POINTER,
} from "../../forge/src/evidence-comment.ts";
import {
  handoffProperties,
  type EvidenceHandoff,
} from "../../forge/src/evidence-handoff.ts";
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
  // The complete evidence is always in the task reply; the comment carries
  // it only while it fits, and otherwise a bounded summary with its marker.
  let comment = renderEvidenceComment({ headline, evidence, confirmedBy });
  if (JSON.stringify(comment).length > FULL_COMMENT_LIMIT)
    comment = renderEvidenceSummary({
      headline,
      evidence,
      confirmers: confirmedBy ? [confirmedBy] : [],
      pointer: TASK_REPLY_POINTER,
    });
  const body = { body: comment };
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

export function createEvidenceCommentFinder(
  fetchImpl: typeof fetch,
  apiBaseUrl: string,
  systemToken: string,
): (issueKey: string, marker: string) => Promise<boolean> {
  let identity: Promise<string> | undefined;
  return async (issueKey, marker) => {
    identity ??= (async () => {
      const response = await fetchImpl(
        `${apiBaseUrl.replace(/\/$/, "")}/rest/api/3/myself`,
        {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${systemToken}`,
          },
        },
      );
      if (!response.ok)
        throw new Error(
          `Jira app identity lookup returned HTTP ${response.status}. Retry with a fresh system token.`,
        );
      const self = (await response.json()) as {
        accountId?: unknown;
        accountType?: unknown;
      } | null;
      if (
        !self ||
        self.accountType !== "app" ||
        typeof self.accountId !== "string" ||
        !self.accountId.trim() ||
        self.accountId === "unknown"
      )
        throw new Error(
          "Jira app identity is unavailable. Retry with a fresh system token.",
        );
      return self.accountId;
    })().catch((error: unknown) => {
      identity = undefined;
      throw error;
    });
    const ownAccountId = await identity;
    const hash = /^look-back ([a-f0-9]{64})$/.exec(marker)?.[1];
    let startAt = 0;
    for (;;) {
      const response = await fetchImpl(
        `${apiBaseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?startAt=${startAt}&maxResults=100`,
        {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${systemToken}`,
          },
        },
      );
      if (!response.ok)
        throw new Error(
          `Jira comment recovery returned HTTP ${response.status}.`,
        );
      const page = (await response.json()) as {
        comments: { author?: { accountId?: string }; body?: AdfNode }[];
        total: number;
      };
      if (!Array.isArray(page.comments) || !Number.isInteger(page.total))
        throw new Error("Invalid Jira comment page.");
      if (
        page.comments.some(
          (comment) =>
            comment.author?.accountId === ownAccountId &&
            (hash
              ? evidenceHash(comment.body) === hash
              : adfText(comment.body).split("\n").includes(marker)),
        )
      )
        return true;
      startAt += page.comments.length;
      if (startAt >= page.total || page.comments.length === 0) return false;
    }
  };
}

export async function putEvidenceHandoff(
  fetchImpl: typeof fetch,
  apiBaseUrl: string,
  token: string,
  payload: EvidenceHandoff,
): Promise<void> {
  // Chunks first and the receipt-keyed manifest last, so Forge never reads a
  // manifest whose chunks are missing.
  for (const { key, value } of handoffProperties(payload)) {
    const response = await fetchImpl(
      `${apiBaseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(payload.issueId)}/properties/${key}`,
      {
        method: "PUT",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(value),
      },
    );
    if (!response.ok)
      throw new Error(
        `Jira evidence handoff returned HTTP ${response.status}. Retry with a fresh system token.`,
      );
  }
}
