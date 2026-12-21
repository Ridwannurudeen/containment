import type { LookBackReport } from "../../../shared/engine.ts";
import type { LotContainmentView, NoticeWithdrawal, WorkflowProtection } from "../../src/containment.ts";
import type { EvidenceText } from "../../src/evidence-comment.ts";
import type { StoredEvidence } from "../../src/service.ts";
import type { EvidenceLoader } from "./Panel.tsx";

export const RECORD_FORMAT = "asfound-impact-record/2";

/** One stored run with every text complete, as the record hashes it. */
export interface CompleteEvidence {
  hash: string;
  computed?: string;
  inputs: EvidenceText[];
  confirmers: string[];
}

/** Hold state that does not depend on who is viewing (`maySign` does). */
export interface RecordHold {
  lotId: string;
  held: boolean;
  approved: boolean;
  fictionalHolder?: true;
  /** Only a hold the gate does not accept: older evidence, or a hold needing repair. */
  gate?: "stale" | "repair";
}

type RecordWithdrawal = Pick<NoticeWithdrawal, "original" | "superseding">;

export interface ImpactRecordData {
  format: typeof RECORD_FORMAT;
  report: LookBackReport;
  /** The failed item's unit, shown with the as-found. */
  unit: string;
  holds: RecordHold[];
  evidence: CompleteEvidence[];
  protection?: WorkflowProtection;
  withdrawals?: (RecordWithdrawal | (NoticeWithdrawal & { lotId: string }))[];
}

/**
 * JSON with sorted keys, as `canonical` in shared/engine.ts. The engine module
 * imports node:crypto, so the browser bundle carries this copy; a test proves
 * both produce the same text.
 */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** `NO_CUSTOMER` in shared/engine.ts; a test proves both are the same. */
export const NO_CUSTOMER = "customer not recorded";

/** One lot's shipment, from every result counted for it. */
export interface LotShipment {
  measurements: number;
  shipped: number;
  /** Customers of the shipped measurements only, sorted. */
  customers: string[];
}

/**
 * Shipment truth per lot, from every result in the look-back. The report's
 * `customers` and `held` are review lists of flagged lots only, so they cannot
 * say whether a conforming lot shipped.
 */
export function lotShipments(report: LookBackReport): Map<string, LotShipment> {
  const lots = new Map<string, LotShipment>();
  for (const result of report.results) {
    const lot = lots.get(result.lot) ?? {
      measurements: 0,
      shipped: 0,
      customers: [],
    };
    lot.measurements++;
    if (result.shipped) {
      lot.shipped++;
      const who = result.customer ?? NO_CUSTOMER;
      if (!lot.customers.includes(who)) lot.customers.push(who);
    }
    lots.set(result.lot, lot);
  }
  for (const lot of lots.values())
    lot.customers.sort((a, b) => a.localeCompare(b));
  return lots;
}

const byCanonical = <T>(values: T[]) =>
  values
    .map((value) => [canonical(value), value] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, value]) => value);

/** The record's data in one order, whatever order storage returned. */
export function impactRecord(
  report: LookBackReport,
  unit: string,
  holds: (RecordHold | LotContainmentView)[],
  evidence: CompleteEvidence[],
  protection?: WorkflowProtection,
): ImpactRecordData {
  const withdrawals = holds.flatMap((hold) =>
    "withdrawals" in hold
      ? (hold.withdrawals ?? []).map((entry) => ({ ...entry, lotId: hold.lotId }))
      : [],
  );
  return {
    format: RECORD_FORMAT,
    report,
    unit,
    ...(protection ? { protection } : {}),
    holds: holds
      .map(({ lotId, held, approved, gate, fictionalHolder }) => ({
        lotId,
        held,
        approved,
        ...(fictionalHolder === true ? { fictionalHolder: true as const } : {}),
        ...(gate === "stale" || gate === "repair" ? { gate } : {}),
      }))
      .sort((a, b) => (a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0)),
    evidence: byCanonical(
      evidence.map((entry) => ({
        hash: entry.hash,
        ...(entry.computed === undefined ? {} : { computed: entry.computed }),
        inputs: byCanonical(
          entry.inputs.map(({ headline, evidence }) => ({
            headline,
            evidence,
          })),
        ),
        confirmers: [...entry.confirmers].sort(),
      })),
    ),
    ...(withdrawals.length ? { withdrawals: byCanonical(withdrawals) } : {}),
  };
}

/** A Jira attachment can reach readers outside the source tickets' audience. */
export function attachmentRecord(record: ImpactRecordData): ImpactRecordData {
  const { pinnedOnset, ...report } = record.report;
  return {
    ...record,
    report: {
      ...report,
      controlCharts: [],
      assumptions: report.assumptions.map((assumption) =>
        pinnedOnset && assumption.startsWith(`Onset pinned to ${pinnedOnset}:`)
          ? "This assessment uses an approved onset. Open the Look-back with access to its source ticket for details."
          : assumption,
      ),
    },
    evidence: [],
    ...(record.withdrawals && {
      withdrawals: byCanonical(record.withdrawals.map(({ original, superseding }) => ({
        original, superseding,
      }))),
    }),
  };
}

/**
 * Every stored run with its complete texts: a shortened computed text or input
 * is loaded in full. Rejects when any text cannot be completed, so a prefix is
 * never hashed.
 */
export async function completeEvidence(
  evidence: StoredEvidence[],
  load?: EvidenceLoader,
): Promise<CompleteEvidence[]> {
  const loader = (hash: string, receipt?: string) => {
    if (!load) throw new Error("Complete evidence cannot be loaded here.");
    return load(hash, receipt);
  };
  const complete: CompleteEvidence[] = [];
  for (const entry of evidence) {
    let computed = entry.computed;
    if (entry.computedShortened) {
      const full = await loader(entry.hash);
      if (!("computed" in full))
        throw new Error("The complete computed evidence was not returned.");
      computed = full.computed;
    }
    const inputs: EvidenceText[] = [];
    for (const input of entry.inputs) {
      if (!input.shortened) {
        inputs.push({ headline: input.headline, evidence: input.evidence });
        continue;
      }
      const full = await loader(entry.hash, input.shortened.receipt);
      if ("computed" in full)
        throw new Error("The complete remote input was not returned.");
      inputs.push({ headline: full.headline, evidence: full.evidence });
    }
    complete.push({
      hash: entry.hash,
      ...(computed === undefined ? {} : { computed }),
      inputs,
      confirmers: entry.confirmers,
    });
  }
  return complete;
}

/** SHA-256, as lowercase hex, of the record's canonical UTF-8 text. */
export async function recordHash(record: ImpactRecordData): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical(record)),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Styles of the downloaded document: system fonts only, nothing fetched. */
const RECORD_CSS = `body{margin:24px;font:14px/1.45 system-ui,sans-serif;color:#172b4d;background:#fff}
h1{font-size:20px;margin:0 0 8px}h2,h3{font-size:16px;margin:20px 0 6px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{text-align:left;vertical-align:top;border-bottom:1px solid #758195;padding:4px 8px 4px 0}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px}dt{color:#44546f}dd{margin:0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
.hash{overflow-wrap:anywhere;font-size:12px}`;

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * One self-contained HTML document: the record's rendered markup, then its
 * canonical JSON, so anyone can recompute the hash from the file alone.
 */
export function recordDocument(
  markup: string,
  record: ImpactRecordData,
): string {
  const documentMarkup = markup
    .replace("<h2>", "<h1>")
    .replace("</h2>", "</h1>")
    .replaceAll("<h3>", "<h2>")
    .replaceAll("</h3>", "</h2>");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Impact assessment record</title><style>${RECORD_CSS}</style></head><body>${documentMarkup}<h2>Canonical JSON</h2><p>The record evidence hash is the SHA-256 of the UTF-8 text of the canonical JSON below, exactly as shown (no added whitespace).</p><pre class="canonical">${escapeHtml(canonical(record))}</pre></body></html>`;
}

/** The Forge bridge `requestJira`, which runs as the current user. */
export type RequestJira = (
  path: string,
  init?: {
    method?: string;
    body?: FormData;
    headers?: Record<string, string>;
  },
) => Promise<Response>;

/** Our bound on the attached file; Jira's configured limit may be lower (HTTP 413). */
export const MAX_RECORD_BYTES = 10 * 1024 * 1024;

export const ALREADY_ATTACHED =
  "This record, with the same record evidence hash, is already attached to this work item.";

export const ATTACHMENTS_UNLISTED =
  "Jira did not list this work item's attachments, so a duplicate cannot be ruled out. Print or download the record instead.";

export const ATTACH_DENIED =
  "You cannot attach files to this work item: Browse projects and Create attachments are required. Print or download the record instead.";

export const ATTACH_FAILED = "The record could not be attached. Print or download it instead.";

const ATTACH_GUIDANCE =
  /^(?:The work item could not be identified\.|This view has no work item to attach the record to\.|The record is too large to attach \(|Jira did not (?:report your permissions|list this work item's attachments|attach the record) \(HTTP \d+\)\.|Jira refused the record as too large)/;

/** Shows only deliberate attachment guidance, never raw platform or decode text. */
export function attachErrorMessage(problem: unknown): string {
  const message = problem instanceof Error ? problem.message : "";
  return message === ATTACH_FAILED ||
    message === ATTACHMENTS_UNLISTED ||
    message === ALREADY_ATTACHED ||
    message === ATTACH_DENIED ||
    ATTACH_GUIDANCE.test(message)
    ? message
    : ATTACH_FAILED;
}

const attachCall = <T,>(run: () => Promise<T>): Promise<T> =>
  run().catch(() => {
    throw new Error(ATTACH_FAILED);
  });

/**
 * Attaches the record file to the work item as the current user, after
 * checking Browse projects and Create attachments on that item. Jira's own
 * permission check still applies to the upload.
 */
export async function attachRecord(
  requestJira: RequestJira,
  issueId: string,
  file: File,
): Promise<void> {
  if (!/^\d+$/.test(issueId))
    throw new Error("The work item could not be identified.");
  if (file.size > MAX_RECORD_BYTES)
    throw new Error(
      `The record is too large to attach (${file.size} bytes; at most ${MAX_RECORD_BYTES}). Download it instead.`,
    );
  const checked = await attachCall(() =>
    requestJira(
      `/rest/api/3/mypermissions?issueId=${issueId}&permissions=BROWSE_PROJECTS,CREATE_ATTACHMENTS`,
    ),
  );
  if (!checked.ok)
    throw new Error(
      `Jira did not report your permissions (HTTP ${checked.status}). Print or download the record instead.`,
    );
  const permissions = (await attachCall(() =>
    checked.json() as Promise<{
      permissions?: Record<string, { havePermission?: boolean }>;
    } | null>,
  ))?.permissions;
  if (
    permissions?.BROWSE_PROJECTS?.havePermission !== true ||
    permissions.CREATE_ATTACHMENTS?.havePermission !== true
  )
    throw new Error(ATTACH_DENIED);
  const item = await attachCall(() =>
    requestJira(`/rest/api/3/issue/${issueId}?fields=attachment`),
  );
  if (item.status === 403 || item.status === 404)
    throw new Error(ATTACH_DENIED);
  if (!item.ok)
    throw new Error(
      `Jira did not list this work item's attachments (HTTP ${item.status}). Print or download the record instead.`,
    );
  const fields = (await attachCall(() =>
    item.json() as Promise<{
      fields?: { attachment?: { filename?: string }[] };
    } | null>,
  ))?.fields;
  const listed = fields?.attachment;
  if (
    !Array.isArray(listed) ||
    listed.some(
      (entry) =>
        !entry ||
        typeof entry !== "object" ||
        typeof (entry as { filename?: unknown }).filename !== "string" ||
        (entry as { filename: string }).filename.trim().length === 0,
    )
  )
    throw new Error(ATTACHMENTS_UNLISTED);
  if (listed.some((entry) => (entry as { filename: string }).filename === file.name))
    throw new Error(ALREADY_ATTACHED);
  const form = new FormData();
  form.append("file", file);
  const response = await attachCall(() =>
    requestJira(`/rest/api/3/issue/${issueId}/attachments`, {
      method: "POST",
      body: form,
      headers: { Accept: "application/json", "X-Atlassian-Token": "no-check" },
    }),
  );
  if (response.status === 403) throw new Error(ATTACH_DENIED);
  if (response.status === 413)
    throw new Error(
      "Jira refused the record as too large for this site's attachment limits. Download it instead.",
    );
  if (!response.ok)
    throw new Error(
      `Jira did not attach the record (HTTP ${response.status}). Print or download it instead.`,
    );
  const uploaded: unknown = await attachCall(() => response.json());
  if (
    !Array.isArray(uploaded) ||
    !uploaded.some(
      (entry: unknown) =>
        entry !== null &&
        typeof entry === "object" &&
        "filename" in entry &&
        entry.filename === file.name,
    )
  )
    throw new Error(ATTACH_FAILED);
}
