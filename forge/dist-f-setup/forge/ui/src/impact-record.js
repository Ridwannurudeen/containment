export const RECORD_FORMAT = "asfound-impact-record/2";
/**
 * JSON with sorted keys, as `canonical` in shared/engine.ts. The engine module
 * imports node:crypto, so the browser bundle carries this copy; a test proves
 * both produce the same text.
 */
export function canonical(value) {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
    }
    return JSON.stringify(value);
}
/** `NO_CUSTOMER` in shared/engine.ts; a test proves both are the same. */
export const NO_CUSTOMER = "customer not recorded";
/**
 * Shipment truth per lot, from every result in the look-back. The report's
 * `customers` and `held` are review lists of flagged lots only, so they cannot
 * say whether a conforming lot shipped.
 */
export function lotShipments(report) {
    const lots = new Map();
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
            if (!lot.customers.includes(who))
                lot.customers.push(who);
        }
        lots.set(result.lot, lot);
    }
    for (const lot of lots.values())
        lot.customers.sort((a, b) => a.localeCompare(b));
    return lots;
}
const byCanonical = (values) => values
    .map((value) => [canonical(value), value])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, value]) => value);
/** The record's data in one order, whatever order storage returned. */
export function impactRecord(report, unit, holds, evidence, protection) {
    const withdrawals = holds.flatMap((hold) => "withdrawals" in hold
        ? (hold.withdrawals ?? []).map((entry) => ({ ...entry, lotId: hold.lotId }))
        : []);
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
            ...(fictionalHolder === true ? { fictionalHolder: true } : {}),
            ...(gate === "stale" || gate === "repair" ? { gate } : {}),
        }))
            .sort((a, b) => (a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0)),
        evidence: byCanonical(evidence.map((entry) => ({
            hash: entry.hash,
            ...(entry.computed === undefined ? {} : { computed: entry.computed }),
            inputs: byCanonical(entry.inputs.map(({ headline, evidence }) => ({
                headline,
                evidence,
            }))),
            confirmers: [...entry.confirmers].sort(),
        }))),
        ...(withdrawals.length ? { withdrawals: byCanonical(withdrawals) } : {}),
    };
}
/** A Jira attachment can reach readers outside the source tickets' audience. */
export function attachmentRecord(record) {
    const { pinnedOnset, ...report } = record.report;
    return {
        ...record,
        report: {
            ...report,
            controlCharts: [],
            assumptions: report.assumptions.map((assumption) => pinnedOnset && assumption.startsWith(`Onset pinned to ${pinnedOnset}:`)
                ? "This assessment uses an approved onset. Open the Look-back with access to its source ticket for details."
                : assumption),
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
export async function completeEvidence(evidence, load) {
    const loader = (hash, receipt) => {
        if (!load)
            throw new Error("Complete evidence cannot be loaded here.");
        return load(hash, receipt);
    };
    const complete = [];
    for (const entry of evidence) {
        let computed = entry.computed;
        if (entry.computedShortened) {
            const full = await loader(entry.hash);
            if (!("computed" in full))
                throw new Error("The complete computed evidence was not returned.");
            computed = full.computed;
        }
        const inputs = [];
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
export async function recordHash(record) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(record)));
    return [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}
/** Styles of the downloaded document: system fonts only, nothing fetched. */
const RECORD_CSS = `body{margin:24px;font:14px/1.45 system-ui,sans-serif;color:#172b4d;background:#fff}
h2{font-size:20px;margin:0 0 8px}h3{font-size:16px;margin:20px 0 6px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{text-align:left;vertical-align:top;border-bottom:1px solid #758195;padding:4px 8px 4px 0}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px}dt{color:#44546f}dd{margin:0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
.hash{overflow-wrap:anywhere;font-size:12px}`;
const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/**
 * One self-contained HTML document: the record's rendered markup, then its
 * canonical JSON, so anyone can recompute the hash from the file alone.
 */
export function recordDocument(markup, record) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Impact assessment record</title><style>${RECORD_CSS}</style></head><body>${markup}<h3>Canonical JSON</h3><p>The record evidence hash is the SHA-256 of the UTF-8 text of the canonical JSON below, exactly as shown (no added whitespace).</p><pre class="canonical">${escapeHtml(canonical(record))}</pre></body></html>`;
}
/** Our bound on the attached file; Jira's configured limit may be lower (HTTP 413). */
export const MAX_RECORD_BYTES = 10 * 1024 * 1024;
export const ALREADY_ATTACHED = "This record, with the same record evidence hash, is already attached to this work item.";
export const ATTACHMENTS_UNLISTED = "Jira did not list this work item's attachments, so a duplicate cannot be ruled out. Print or download the record instead.";
export const ATTACH_DENIED = "You cannot attach files to this work item: Browse projects and Create attachments are required. Print or download the record instead.";
/**
 * Attaches the record file to the work item as the current user, after
 * checking Browse projects and Create attachments on that item. Jira's own
 * permission check still applies to the upload.
 */
export async function attachRecord(requestJira, issueId, file) {
    if (!/^\d+$/.test(issueId))
        throw new Error("The work item could not be identified.");
    if (file.size > MAX_RECORD_BYTES)
        throw new Error(`The record is too large to attach (${file.size} bytes; at most ${MAX_RECORD_BYTES}). Download it instead.`);
    const checked = await requestJira(`/rest/api/3/mypermissions?issueId=${issueId}&permissions=BROWSE_PROJECTS,CREATE_ATTACHMENTS`);
    if (!checked.ok)
        throw new Error(`Jira did not report your permissions (HTTP ${checked.status}). Print or download the record instead.`);
    const { permissions } = (await checked.json());
    if (!permissions?.BROWSE_PROJECTS?.havePermission ||
        !permissions.CREATE_ATTACHMENTS?.havePermission)
        throw new Error(ATTACH_DENIED);
    const item = await requestJira(`/rest/api/3/issue/${issueId}?fields=attachment`);
    if (item.status === 403 || item.status === 404)
        throw new Error(ATTACH_DENIED);
    if (!item.ok)
        throw new Error(`Jira did not list this work item's attachments (HTTP ${item.status}). Print or download the record instead.`);
    const { fields } = (await item.json());
    if (!Array.isArray(fields?.attachment))
        throw new Error(ATTACHMENTS_UNLISTED);
    if (fields.attachment.some((entry) => entry.filename === file.name))
        throw new Error(ALREADY_ATTACHED);
    const form = new FormData();
    form.append("file", file);
    const response = await requestJira(`/rest/api/3/issue/${issueId}/attachments`, {
        method: "POST",
        body: form,
        headers: { Accept: "application/json", "X-Atlassian-Token": "no-check" },
    });
    if (response.status === 403)
        throw new Error(ATTACH_DENIED);
    if (response.status === 413)
        throw new Error("Jira refused the record as too large for this site's attachment limits. Download it instead.");
    if (!response.ok)
        throw new Error(`Jira did not attach the record (HTTP ${response.status}). Print or download it instead.`);
}
