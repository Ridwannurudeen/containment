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

export function parseHandoff(input: unknown): EvidenceHandoff {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid evidence handoff.");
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
    Buffer.byteLength(JSON.stringify(value), "utf8") > 32768 ||
    evidenceHash(body as AdfNode) !== value.hash
  )
    throw new Error("Invalid evidence handoff identity, body or size.");
  return value as unknown as EvidenceHandoff;
}

export function handoffReceipt(payload: EvidenceHandoff): string {
  return createHash("sha256").update(canonical(payload)).digest("hex");
}

export function handoffProperty(receipt: string): string {
  if (!/^[a-f0-9]{64}$/.test(receipt))
    throw new Error("Invalid evidence receipt.");
  return `asfound-evidence-${receipt}`;
}
