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
  /** Account id of the person who confirmed the run, named only in Jira. */
  confirmedBy?: string;
  confirmedByIds?: string[];
  supplements?: EvidenceText[];
}

export function renderEvidenceComment(input: EvidenceCommentInput) {
  const content: AdfNode[] = [];
  const known = new Set<string>();
  for (const record of [input, ...(input.supplements ?? [])]) {
    const key = JSON.stringify([record.headline, record.evidence]);
    if (known.has(key)) continue;
    known.add(key);
    const evidence = content.length
      ? withoutTerminalMarker(record.evidence)
      : record.evidence;
    content.push(
      { type: "paragraph", content: [{ type: "text", text: record.headline }] },
      ...(evidence
        ? [{ type: "codeBlock", content: [{ type: "text", text: evidence }] }]
        : []),
    );
  }
  const confirmers = new Set([
    ...(input.confirmedBy ? [input.confirmedBy] : []),
    ...(input.confirmedByIds ?? []),
  ]);
  content.push(...[...confirmers].map(confirmerParagraph));
  const body = { type: "doc", version: 1, content };
  assertValidEvidenceBody(body);
  return body;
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

function withoutTerminalMarker(evidence: string): string {
  const lines = evidence.split(/\r?\n/);
  while (lines.length && lines.at(-1)?.trim() === "") lines.pop();
  if (MARKERS.some((pattern) => pattern.test(lines.at(-1) ?? ""))) lines.pop();
  return lines.join("\n").trimEnd();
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
    throw new Error("Invalid stored evidence input.");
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
    throw new Error(
      "Evidence renderer would produce an invalid Jira document.",
    );
}
