import { APP_ERROR_CODE, appError } from "./app-error.ts";
import { createRequire } from "node:module";
import Ajv from "ajv-draft-04";

/** Shared evidence rendering, identity and confirmation parsing. Pure functions, no I/O. */

export interface AdfNode {
  type?: string;
  version?: number;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: AdfNode[];
}

export interface EvidenceText {
  headline: string;
  /** Plain computed evidence and complete context/citation text, ending in the report marker. */
  evidence: string;
}

export interface EvidenceCommentInput extends EvidenceText {
  /** Account id of the person who confirmed the run. */
  confirmedBy?: string;
}

/** The complete evidence document carried by a remote handoff property. */
export function renderEvidenceComment(input: EvidenceCommentInput) {
  const content: AdfNode[] = [
    { type: "paragraph", content: [{ type: "text", text: input.headline }] },
    ...(input.evidence
      ? [
          {
            type: "codeBlock",
            content: [{ type: "text", text: input.evidence }],
          },
        ]
      : []),
    ...(input.confirmedBy ? [confirmerParagraph(input.confirmedBy)] : []),
  ];
  const body = { type: "doc", version: 1, content };
  assertValidEvidenceBody(body);
  return body;
}

/** Jira Cloud rejects a comment body longer than this many characters. */
export const JIRA_COMMENT_LIMIT = 32767;
/** Every summary serializes to at most half of Jira's limit. */
export const SUMMARY_LIMIT = 16000;
/** A complete remote comment is posted only up to this size, a margin below Jira's limit. */
export const FULL_COMMENT_LIMIT = 30000;
export const PANEL_POINTER =
  "Open the Look-back panel on this work item to view evidence available under your Jira access.";
export const TASK_REPLY_POINTER =
  "Shortened to fit Jira's comment limit. The complete evidence is in the Containment agent's task reply.";

const LINE_LIMIT = 300;
const SUMMARY_LINES = 12;
const SUMMARY_CONFIRMERS = 10;

const serialized = (text: string) => JSON.stringify(text).length;

/** Shortens text to at most LINE_LIMIT serialized characters, on a code-point boundary. */
function clip(text: string): string {
  if (serialized(text) <= LINE_LIMIT) return text;
  let kept = "";
  for (const point of text) {
    if (serialized(`${kept}${point}…`) > LINE_LIMIT) break;
    kept += point;
  }
  return `${kept}…`;
}

/**
 * A bounded comment rendered from stored data: the headline, the first
 * evidence lines, a pointer to the complete evidence, the evidence's terminal
 * marker line, and the first confirmers with a count of the rest.
 */
export function renderEvidenceSummary(
  input: EvidenceText & { confirmers: string[]; pointer: string },
) {
  const lines = input.evidence.split(/\r?\n/);
  while (lines.length && lines.at(-1)?.trim() === "") lines.pop();
  const marker = lines.pop() ?? "";
  const kept = lines.slice(0, SUMMARY_LINES).map(clip);
  const omitted = lines.length - kept.length;
  const more = input.confirmers.length - SUMMARY_CONFIRMERS;
  const body = {
    type: "doc",
    version: 1,
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: clip(input.headline) }],
      },
      {
        type: "codeBlock",
        content: [
          {
            type: "text",
            text: [
              ...kept,
              ...(omitted > 0 ? [`… ${omitted} further evidence lines.`] : []),
              input.pointer,
              clip(marker),
            ].join("\n"),
          },
        ],
      },
      ...input.confirmers.slice(0, SUMMARY_CONFIRMERS).map(confirmerParagraph),
      ...(more > 0
        ? [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: `${more} further confirmers were omitted from this comment.`,
                },
              ],
            },
          ]
        : []),
    ],
  };
  assertValidEvidenceBody(body);
  if (JSON.stringify(body).length > SUMMARY_LIMIT)
    throw appError(APP_ERROR_CODE, "Evidence summary exceeds its length bound.");
  return body;
}

/** Rejects a comment Jira would refuse for its length, before it is sent. */
export function assertCommentWithinLimit(body: AdfNode): void {
  assertValidEvidenceBody(body);
  if (JSON.stringify(body).length > JIRA_COMMENT_LIMIT)
    throw appError(APP_ERROR_CODE,
      "Evidence comment exceeds Jira's 32,767-character comment limit.",
    );
}

function confirmerParagraph(accountId: string): AdfNode {
  return {
    type: "paragraph",
    content: [
      { type: "text", text: "Confirmed by " },
      { type: "mention", attrs: { id: accountId } },
    ],
  };
}

const BLOCKS = new Set(["paragraph", "codeBlock", "heading", "listItem"]);

export function commentText(node: AdfNode | undefined | null): string {
  if (!node) return "";
  if (node.type === "hardBreak") return "\n";
  const inner = (node.content ?? []).map(commentText).join("");
  const own = node.text ?? "";
  return BLOCKS.has(node.type ?? "") ? `${own}${inner}\n` : `${own}${inner}`;
}

export interface EvidenceCommentRef {
  id: string;
  body: AdfNode | undefined;
  visibility?: unknown;
}

export function evidenceCommentHasLinks(body: AdfNode | undefined): boolean {
  if (!body) return false;
  return (
    /\bhttps?:\/\//i.test(body.text ?? "") ||
    body.marks?.some(({ type }) => type === "link") === true ||
    ["inlineCard", "blockCard", "embedCard"].includes(body.type ?? "") ||
    body.content?.some(evidenceCommentHasLinks) === true
  );
}

function primaryBlock(body: AdfNode | undefined | null): AdfNode | undefined {
  const blocks = body?.content ?? [];
  const code = blocks.find((node) => node.type === "codeBlock");
  if (code) return code;
  const last = blocks.at(-1);
  return last?.type === "paragraph" ? last : undefined;
}

const MARKERS = [
  /^look-back ([a-f0-9]{64})$/,
  // The retired remote writer's exact terminal line: hash, then a context digest.
  /^asfound-agent ([a-f0-9]{64}) context [a-f0-9]{64}$/,
];

export function evidenceHash(
  body: AdfNode | undefined | null,
): string | undefined {
  const block = primaryBlock(body);
  if (
    block?.content?.some(
      (node) => node.type !== "text" && node.type !== "hardBreak",
    )
  )
    return undefined;
  const lines = commentText(block).split(/\r?\n/);
  while (lines.length && lines.at(-1)?.trim() === "") lines.pop();
  const marker = lines.at(-1) ?? "";
  for (const pattern of MARKERS) {
    const hash = pattern.exec(marker)?.[1];
    if (hash) return hash;
  }
  return undefined;
}

/** Only a complete, top-level confirmation paragraph is a confirmation entry. */
export function evidenceConfirmers(body: AdfNode | undefined | null): string[] {
  const confirmers = new Set<string>();
  for (const node of body?.content ?? []) {
    if (node.type !== "paragraph") continue;
    const content = node.content ?? [];
    if (content.length < 2 || content.length % 2 !== 0) continue;
    const ids: string[] = [];
    for (let index = 0; index < content.length; index += 2) {
      const label = content[index];
      const mention = content[index + 1];
      if (
        label.type !== "text" ||
        label.text !== (index === 0 ? "Confirmed by " : " and ") ||
        label.marks?.length ||
        label.content ||
        mention.type !== "mention" ||
        typeof mention.attrs?.id !== "string" ||
        !mention.attrs.id.trim() ||
        mention.content
      )
        break;
      ids.push(mention.attrs.id);
    }
    if (ids.length * 2 === content.length)
      for (const id of ids) confirmers.add(id);
  }
  return [...confirmers];
}

/** Reads data only from the exact document shape emitted for a remote handoff. */
export function evidenceInput(body: AdfNode): EvidenceText {
  assertValidEvidenceBody(body);
  const [headline, evidence, ...confirmations] = body.content ?? [];
  const text = (
    node: AdfNode | undefined,
    type: string,
  ): string | undefined => {
    if (
      node?.type !== type ||
      Object.keys(node).some((key) => key !== "type" && key !== "content") ||
      node.content?.length !== 1
    )
      return undefined;
    const leaf = node.content[0];
    return leaf.type === "text" &&
      Object.keys(leaf).every((key) => key === "type" || key === "text")
      ? leaf.text
      : undefined;
  };
  const title = text(headline, "paragraph");
  const proof = text(evidence, "codeBlock");
  if (
    Object.keys(body).some(
      (key) => !["type", "version", "content"].includes(key),
    ) ||
    title === undefined ||
    proof === undefined ||
    confirmations.some(
      (node) => evidenceConfirmers({ content: [node] }).length === 0,
    )
  )
    throw appError(APP_ERROR_CODE, "Invalid stored evidence input.");
  return { headline: title, evidence: proof };
}

const validateAdf = new Ajv.default({ strict: false }).compile(
  createRequire(import.meta.url)(
    "@atlaskit/adf-schema/json-schema/v1/full.json",
  ),
);

/** Rejects a document the installed Atlassian schema would refuse before it is written. */
export function assertValidEvidenceBody(body: AdfNode): void {
  if (!validateAdf(body))
    throw appError(APP_ERROR_CODE,
      "Evidence renderer would produce an invalid Jira document.",
    );
}
