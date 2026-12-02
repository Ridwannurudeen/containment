import { createHash } from "node:crypto";
import { canonical } from "../../shared/engine.ts";
import type { InterimCheck, Measurement } from "../../shared/engine.ts";
import type { MappedRecord } from "./database.ts";
import type { SiteSettings } from "./records.ts";

export const MAX_NOTEBOOK_CHUNKS = 100;

export interface NotebookSnapshot {
  settings: SiteSettings;
  records: MappedRecord[];
  measurements: Measurement[];
  checks: InterimCheck[];
}

export function notebookAnchor(records: MappedRecord[]): string | null {
  return (
    records
      .flatMap((entry) =>
        entry.record.kind === "calibration" && entry.issueId
          ? [entry.issueId]
          : [],
      )
      .sort((a, b) =>
        BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
      )[0] ?? null
  );
}

export type NotebookIndex =
  | { version: 1; ready: false }
  | { version: 1; ready: true; revision: string; chunks: string[] };

export interface NotebookChunk {
  version: 1;
  revision: string;
  index: number;
  data: string;
}

export function notebookExport(snapshot: NotebookSnapshot) {
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const content = canonical({
    settings: snapshot.settings,
    records: [...snapshot.records].sort((a, b) =>
      compare(
        `${a.record.kind}:${a.record.data.id}`,
        `${b.record.kind}:${b.record.data.id}`,
      ),
    ),
    measurements: [...snapshot.measurements].sort((a, b) =>
      compare(a.id, b.id),
    ),
    checks: [...snapshot.checks].sort((a, b) => compare(a.id, b.id)),
  });
  const revision = createHash("sha256").update(content).digest("hex");
  const limit = 24 * 1024;
  const chunks: NotebookChunk[] = [];
  let chunk: NotebookChunk = { version: 1, revision, index: 0, data: "" };
  let size = Buffer.byteLength(JSON.stringify(chunk), "utf8");
  for (const point of content) {
    const length = Buffer.byteLength(JSON.stringify(point), "utf8") - 2;
    if (size + length > limit) {
      chunks.push(chunk);
      if (chunks.length === MAX_NOTEBOOK_CHUNKS)
        throw new Error(
          `Notebook export exceeds ${MAX_NOTEBOOK_CHUNKS} chunks. Reduce the import or record size before saving.`,
        );
      chunk = { version: 1, revision, index: chunks.length, data: "" };
      size = Buffer.byteLength(JSON.stringify(chunk), "utf8");
    }
    chunk.data += point;
    size += length;
  }
  chunks.push(chunk);
  const index: Extract<NotebookIndex, { ready: true }> = {
    version: 1,
    ready: true,
    revision,
    chunks: chunks.map((part) => `asfound-notebook-${revision}-${part.index}`),
  };
  if (Buffer.byteLength(JSON.stringify(index), "utf8") > limit)
    throw new Error("Notebook index exceeds Jira's entity-property limit.");
  return { index, chunks };
}
