import { APP_ERROR_CODE, appError } from "./app-error.ts";
import { createHash } from "node:crypto";
import { canonical } from "../../shared/engine.ts";
import { evidenceHash, type AdfNode } from "./evidence-comment.ts";

export interface EvidenceHandoff {
  version: 1;
  issueId: string;
  hash: string;
  revision: string;
  body: AdfNode;
}

/** One Jira entity property holds at most 32768 bytes. */
const PROPERTY_LIMIT = 32768;
/** Chunk values stay below the property limit with room for their envelope. */
const CHUNK_LIMIT = 30000;
export const MAX_HANDOFF_BYTES = 262144;
export const MAX_HANDOFF_CHUNKS = 16;

function parseBounded(input: unknown, limit: number): EvidenceHandoff {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw appError(APP_ERROR_CODE, "Invalid evidence handoff.");
  const value = input as Record<string, unknown>;
  const body = value.body;
  if (
    Object.keys(value).sort().join(",") !==
      "body,hash,issueId,revision,version" ||
    value.version !== 1 ||
    typeof value.issueId !== "string" ||
    !/^\d{1,20}$/.test(value.issueId) ||
    typeof value.hash !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.hash) ||
    typeof value.revision !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.revision) ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !("type" in body) ||
    body.type !== "doc" ||
    !("version" in body) ||
    body.version !== 1 ||
    !("content" in body) ||
    !Array.isArray(body.content) ||
    Buffer.byteLength(JSON.stringify(value), "utf8") > limit ||
    evidenceHash(body as AdfNode) !== value.hash
  )
    throw appError(APP_ERROR_CODE, "Invalid evidence handoff identity, body or size.");
  return value as unknown as EvidenceHandoff;
}

/** A handoff that fits one property. */
export function parseHandoff(input: unknown): EvidenceHandoff {
  return parseBounded(input, PROPERTY_LIMIT);
}

/** A complete handoff, possibly carried by several chunk properties. */
export function parseLargeHandoff(input: unknown): EvidenceHandoff {
  return parseBounded(input, MAX_HANDOFF_BYTES);
}

export function handoffReceipt(payload: EvidenceHandoff): string {
  return createHash("sha256").update(canonical(payload)).digest("hex");
}

export function handoffProperty(receipt: string): string {
  if (!/^[a-f0-9]{64}$/.test(receipt))
    throw appError(APP_ERROR_CODE, "Invalid evidence receipt.");
  return `asfound-evidence-${receipt}`;
}

export function handoffChunkProperty(receipt: string, index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_HANDOFF_CHUNKS)
    throw appError(APP_ERROR_CODE, "Invalid evidence chunk index.");
  return `${handoffProperty(receipt)}-${index}`;
}

interface Manifest {
  version: 2;
  receipt: string;
  chunks: number;
}

interface Chunk {
  version: 2;
  receipt: string;
  index: number;
  data: string;
}

const size = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

/**
 * The Jira properties to PUT, in order: chunks first, the manifest (or the
 * single complete value, when it fits) last under the receipt's key.
 */
export function handoffProperties(
  payload: EvidenceHandoff,
): { key: string; value: unknown }[] {
  const value = parseLargeHandoff(payload);
  const receipt = handoffReceipt(value);
  if (size(value) <= PROPERTY_LIMIT)
    return [{ key: handoffProperty(receipt), value }];
  const text = JSON.stringify(value);
  const chunks: Chunk[] = [];
  let at = 0;
  while (at < text.length) {
    const make = (end: number): Chunk => ({
      version: 2,
      receipt,
      index: chunks.length,
      data: text.slice(at, end),
    });
    let low = 1;
    let high = text.length - at;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (size(make(at + middle)) <= CHUNK_LIMIT) low = middle;
      else high = middle - 1;
    }
    let end = at + low;
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(make(end));
    at = end;
    if (chunks.length > MAX_HANDOFF_CHUNKS)
      throw appError(APP_ERROR_CODE, "Evidence handoff is too large.");
  }
  const manifest: Manifest = { version: 2, receipt, chunks: chunks.length };
  return [
    ...chunks.map((chunk) => ({
      key: handoffChunkProperty(receipt, chunk.index),
      value: chunk,
    })),
    { key: handoffProperty(receipt), value: manifest },
  ];
}

/** The chunk count when `value` is a chunk manifest for `receipt`. */
export function handoffChunkCount(
  receipt: string,
  value: unknown,
): number | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const manifest = value as Partial<Manifest>;
  if (manifest.version !== 2) return undefined;
  if (
    Object.keys(manifest).sort().join(",") !== "chunks,receipt,version" ||
    manifest.receipt !== receipt ||
    !Number.isInteger(manifest.chunks) ||
    manifest.chunks! < 1 ||
    manifest.chunks! > MAX_HANDOFF_CHUNKS
  )
    throw appError(APP_ERROR_CODE, "Invalid evidence chunk manifest.");
  return manifest.chunks;
}

/** Reassembles and authenticates a chunked handoff against its receipt. */
export function assembleHandoff(
  receipt: string,
  chunks: unknown[],
): EvidenceHandoff {
  let text = "";
  chunks.forEach((entry, index) => {
    const chunk = entry as Partial<Chunk> | undefined;
    if (
      !chunk ||
      typeof chunk !== "object" ||
      Object.keys(chunk).sort().join(",") !== "data,index,receipt,version" ||
      chunk.version !== 2 ||
      chunk.receipt !== receipt ||
      chunk.index !== index ||
      typeof chunk.data !== "string"
    )
      throw appError(APP_ERROR_CODE, "Invalid evidence chunk.");
    text += chunk.data;
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw appError(APP_ERROR_CODE, "Invalid evidence chunk data.");
  }
  const payload = parseLargeHandoff(parsed);
  if (handoffReceipt(payload) !== receipt)
    throw appError(APP_ERROR_CODE, "Evidence handoff identity or receipt does not match.");
  return payload;
}
