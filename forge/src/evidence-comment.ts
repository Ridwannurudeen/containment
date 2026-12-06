import { isDeepStrictEqual } from "node:util";

/** Shared evidence rendering, identity and lossless merging. Pure functions, no I/O. */

export interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: AdfNode[];
}

export interface EvidenceCommentInput {
  headline: string;
  /** Plain text: the computed evidence, any cited context links and the `look-back <hash>` line. */
  evidence: string;
  /** Account id of the person who confirmed the run, named in the comment. */
  confirmedBy?: string;
}

export function renderEvidenceComment(input: EvidenceCommentInput) {
  return {
    type: "doc",
    version: 1,
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: input.headline }],
      },
      { type: "codeBlock", content: [{ type: "text", text: input.evidence }] },
      ...(input.confirmedBy ? [confirmerParagraph(input.confirmedBy)] : []),
    ],
  };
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

function terminalMarker(
  body: AdfNode | undefined | null,
): { hash: string; marker: string } | undefined {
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
    if (hash) return { hash, marker };
  }
  return undefined;
}

export function evidenceHash(
  body: AdfNode | undefined | null,
): string | undefined {
  return terminalMarker(body)?.hash;
}

function withoutMarker(block: AdfNode, marker: string): AdfNode {
  const text = commentText(block);
  const markerStart = text.lastIndexOf(marker);
  const end = markerStart + marker.length;
  const before = text.slice(0, markerStart);
  const start =
    markerStart - (before.endsWith("\r\n") ? 2 : before.endsWith("\n") ? 1 : 0);
  let offset = 0;
  const strip = (node: AdfNode): AdfNode | undefined => {
    if (node.type === "hardBreak") {
      const at = offset++;
      return at >= start && at < end ? undefined : node;
    }
    const own = node.text;
    const remaining =
      own === undefined
        ? undefined
        : own.slice(0, Math.max(0, start - offset)) +
          own.slice(Math.max(0, end - offset));
    offset += own?.length ?? 0;
    const content = node.content?.flatMap((child) => {
      const retained = strip(child);
      return retained ? [retained] : [];
    });
    if (BLOCKS.has(node.type ?? "")) offset += 1;
    if (node.type === "text" && remaining === "") return undefined;
    return {
      ...node,
      ...(remaining === undefined ? {} : { text: remaining }),
      ...(content === undefined ? {} : { content }),
    };
  };
  return strip(block)!;
}

const QUOTABLE = new Set([
  "paragraph",
  "codeBlock",
  "bulletList",
  "orderedList",
  "mediaSingle",
  "mediaGroup",
  "extension",
]);

function flatten(nodes: AdfNode[]): AdfNode[] {
  return nodes.flatMap((node) =>
    node.type === "blockquote" ? flatten(node.content ?? []) : [node],
  );
}

function supplementalBlocks(body: AdfNode): AdfNode[] {
  const found = terminalMarker(body);
  const block = primaryBlock(body);
  return flatten(
    (body.content ?? []).map((node) =>
      found && node === block ? withoutMarker(node, found.marker) : node,
    ),
  ).map((node) => {
    if (node.type !== "heading") return node;
    const { attrs: _attrs, ...rest } = node;
    return { ...rest, type: "paragraph" };
  });
}

/** Rejects a document the Atlassian schema would refuse, before it is written. */
export function assertValidEvidenceBody(body: AdfNode): void {
  const fail = (): never => {
    throw new Error("Evidence merge would produce an invalid Jira document.");
  };
  if (body.type !== "doc" || !body.content?.length) fail();
  const walk = (node: AdfNode, inQuote: boolean) => {
    if (node.type === "blockquote") {
      if (inQuote || !node.content?.length) fail();
      for (const child of node.content ?? [])
        if (!QUOTABLE.has(child.type ?? "")) fail();
    }
    for (const child of node.content ?? [])
      walk(child, inQuote || node.type === "blockquote");
  };
  for (const node of body.content ?? []) walk(node, false);
}

export function mergeEvidenceBodies(
  primary: AdfNode,
  donors: AdfNode[],
): AdfNode {
  const known: AdfNode[] = [];
  const remember = (node: AdfNode) => {
    known.push(node);
    for (const child of node.content ?? []) remember(child);
  };
  for (const block of supplementalBlocks(primary)) remember(block);
  const supplements: AdfNode[] = [];
  for (const donor of donors) {
    const additions: AdfNode[] = [];
    for (const block of supplementalBlocks(donor)) {
      if (known.some((existing) => isDeepStrictEqual(existing, block)))
        continue;
      additions.push(block);
      remember(block);
    }
    if (additions.length)
      supplements.push({ type: "blockquote", content: additions });
  }
  if (!supplements.length) return primary;
  const content = [...(primary.content ?? [])];
  const block = primaryBlock(primary);
  const insert =
    block?.type === "paragraph" ? content.indexOf(block) : content.length;
  content.splice(insert, 0, ...supplements);
  const merged = { ...primary, content };
  assertValidEvidenceBody(merged);
  return merged;
}
