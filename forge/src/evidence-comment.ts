/**
 * The one renderer and reconciliation rule for the look-back evidence comment.
 * Forge and the remote agent both write this comment and both import this file,
 * so the layout, the line a reader can match, and the rule that decides which
 * duplicate survives are identical in both writers. Pure functions, no I/O.
 */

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

export function commentLines(node: AdfNode | undefined | null): string[] {
  return commentText(node).split("\n");
}

function mentions(node: AdfNode | undefined | null): AdfNode[] {
  if (!node) return [];
  return [
    ...(node.type === "mention" ? [node] : []),
    ...(node.content ?? []).flatMap(mentions),
  ];
}

function urls(node: AdfNode | undefined | null): string[] {
  const found = new Set<string>();
  const walk = (entry: AdfNode | undefined) => {
    if (!entry) return;
    for (const mark of entry.marks ?? []) {
      const href = mark.attrs?.href;
      if (mark.type === "link" && typeof href === "string") found.add(href);
    }
    for (const child of entry.content ?? []) walk(child);
  };
  walk(node ?? undefined);
  for (const match of commentText(node).matchAll(/https?:\/\/[^\s)>\]"']+/g))
    found.add(match[0]);
  return [...found];
}

export interface EvidenceCommentRef {
  id: string;
  body: AdfNode | undefined;
}

export interface ReconcilePlan {
  keep: string;
  /** Complete body to write to the survivor before any duplicate is deleted. */
  update?: unknown;
  remove: string[];
}

function earlier(a: string, b: string): boolean {
  return /^\d+$/.test(a) && /^\d+$/.test(b) ? BigInt(a) < BigInt(b) : a < b;
}

function richness(comment: EvidenceCommentRef): number[] {
  return [
    mentions(comment.body).length ? 1 : 0,
    urls(comment.body).length,
    commentLines(comment.body).length,
  ];
}

function richer(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * Lowest id survives. If any duplicate carries a confirmer or links the
 * survivor lacks, the survivor's body is replaced by the most complete body
 * with every missing confirmer and link added, so deleting the duplicates
 * never loses evidence. Idempotent: a lone comment yields no update.
 */
export function planReconcile(
  comments: EvidenceCommentRef[],
): ReconcilePlan | undefined {
  if (!comments.length) return undefined;
  const sorted = [...comments].sort((a, b) =>
    earlier(a.id, b.id) ? -1 : earlier(b.id, a.id) ? 1 : 0,
  );
  const survivor = sorted[0];
  const remove = sorted.slice(1).map((entry) => entry.id);
  if (!remove.length) return { keep: survivor.id, remove };
  const best = sorted.reduce((a, b) =>
    richer(richness(b), richness(a)) ? b : a,
  );
  const base = best.body as AdfNode;
  const content = [...(base?.content ?? [])];
  const text = commentText(base);
  const hasMention = mentions(base).length > 0;
  let changed = best !== survivor;
  if (!hasMention) {
    const donor = sorted.find((entry) => mentions(entry.body).length);
    const mention = donor ? mentions(donor.body)[0] : undefined;
    if (mention) {
      content.push({
        type: "paragraph",
        content: [{ type: "text", text: "Confirmed by " }, mention],
      });
      changed = true;
    }
  }
  const have = new Set(urls(base));
  const missing = [
    ...new Set(sorted.flatMap((entry) => urls(entry.body))),
  ].filter((url) => !have.has(url) && !text.includes(url));
  if (missing.length) {
    content.push({
      type: "paragraph",
      content: [{ type: "text", text: `Links: ${missing.join(" ")}` }],
    });
    changed = true;
  }
  return {
    keep: survivor.id,
    remove,
    ...(changed ? { update: { ...base, content } } : {}),
  };
}
