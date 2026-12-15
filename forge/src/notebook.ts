import { createHash } from "node:crypto";
import { canonical } from "../../shared/engine.ts";
import type { InterimCheck, Measurement } from "../../shared/engine.ts";
import type { MappedRecord } from "./database.ts";
import { parseWhatIf, type SavedOnset, type SiteSettings } from "./records.ts";

export const MAX_NOTEBOOK_CHUNKS = 100;
export const NOTEBOOK_ONSETS_HEADER = "X-AsFound-Notebook-Onsets";
export type NotebookSavedOnsets = { calibrationId: string; onset: SavedOnset }[];
export type NotebookPublication = { revision: string; nextChunk: number };

export function notebookSequence(generation: string): number {
  return Number(/^notebook-(\d+):/.exec(generation)?.[1] ?? 0);
}

export function notebookReset(generation: string) {
  const marker = /^(.*):reset-(\d+)$/.exec(generation);
  return marker ? { generation: marker[1], sequence: Number(marker[2]) } : undefined;
}

export interface NotebookSnapshot {
  settings: SiteSettings;
  records: MappedRecord[];
  measurements: Measurement[];
  checks: InterimCheck[];
  savedOnsets?: NotebookSavedOnsets;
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
  | { version: 1 | 2; ready: true; revision: string; chunks: string[] };

export interface NotebookChunk {
  version: 1;
  revision: string;
  index: number;
  data: string;
}

export const onsetDigest = (onset: SavedOnset) =>
  createHash("sha256").update(canonical(onset)).digest("hex");

export function parseNotebookOnsets(input: unknown): NotebookSavedOnsets {
  const invalid = "Invalid saved notebook onsets.";
  if (!Array.isArray(input)) throw new Error(invalid);
  const seen = new Set<string>();
  const object = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error(invalid);
    return value as Record<string, unknown>;
  };
  const text = (value: unknown): value is string =>
    typeof value === "string" && value.length <= 255 && Boolean(value.trim());
  return input.map((entry: unknown) => {
    const { calibrationId, onset } = object(entry);
    const { date, issueId, issueKey, proposedBy, approvedBy } = object(onset);
    if (
      typeof calibrationId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(calibrationId) ||
      seen.has(calibrationId) ||
      typeof issueId !== "string" ||
      !/^\d{1,20}$/.test(issueId) ||
      typeof date !== "string" ||
      !text(issueKey) ||
      !text(proposedBy) ||
      !text(approvedBy) ||
      proposedBy === approvedBy
    )
      throw new Error(invalid);
    parseWhatIf({ pinnedOnset: date });
    seen.add(calibrationId);
    return { calibrationId, onset: { date, issueId, issueKey, proposedBy, approvedBy } };
  });
}

export function notebookExport(snapshot: NotebookSnapshot) {
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  // Jira properties carry the digest. Approved dates and attribution travel
  // separately over authenticated Forge-to-remote registration.
  const onsets = (snapshot.savedOnsets ?? [])
    .map(({ calibrationId, onset }) => ({
      calibrationId,
      digest: onsetDigest(onset),
    }))
    .sort((a, b) => compare(a.calibrationId, b.calibrationId));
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
    ...(onsets.length ? { savedOnsets: onsets } : {}),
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
    version: onsets.length ? 2 : 1,
    ready: true,
    revision,
    chunks: chunks.map((part) => `asfound-notebook-${revision}-${part.index}`),
  };
  if (Buffer.byteLength(JSON.stringify(index), "utf8") > limit)
    throw new Error("Notebook index exceeds Jira's entity-property limit.");
  return { index, chunks };
}
