import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useRef, useState } from "react";
import { attachmentRecord, canonical, completeEvidence, impactRecord, lotShipments, recordDocument, recordHash, } from "./impact-record.js";
import { number, ONSETS } from "./Panel.js";
export function protectionText(protection) {
    return protection
        ? `Workflow protection was verified in a sample check on ${protection.checkedAt.slice(0, 10)}. Jira refused “${protection.transition}” and the fictional lot stayed “${protection.status}”. Check current workflow coverage in Setup.`
        : "Workflow protection is unverified. Setup can record a Jira refusal and confirm the held sample lot's status stays unchanged.";
}
function approval(hold, flaggedLot) {
    if (!hold?.held)
        return flaggedLot
            ? "No hold placed · hold and approval required"
            : "No hold needed · not flagged in this look-back";
    const held = hold.fictionalHolder ? "Held by the fictional sample technician" : "Held";
    if (hold.approved)
        return `${held} · ${hold.fictionalHolder ? "sample approval recorded" : "second-person approval recorded"}`;
    if (hold.gate === "stale")
        return `${held} · older evidence, a new hold is needed`;
    if (hold.gate === "repair")
        return `${held} · hold needs repair`;
    return `${held} · ${hold.fictionalHolder ? "awaiting sample approval" : "awaiting second-person approval"}`;
}
function shipment(lot) {
    if (!lot?.shipped)
        return "Not recorded as shipped";
    return lot.shipped < lot.measurements
        ? `${lot.shipped} of ${lot.measurements} measurements shipped`
        : "Shipped";
}
function review(report, lot) {
    const status = [
        ...(report.customers.some((group) => group.lots.includes(lot))
            ? ["Flagged measurement shipped: customer review"]
            : []),
        ...(report.held.includes(lot) ? ["Flagged measurement not shipped"] : []),
    ];
    return status.join("; ") || "No flagged measurement";
}
/**
 * A printable impact assessment record of the saved-policy look-back, with a
 * SHA-256 evidence hash over its canonical data. Nothing is fetched from
 * outside the app; the download is one self-contained HTML document.
 */
export function ImpactRecord({ report, lab, holds, protection, evidence, loadEvidence, evidencePages, attach, blocked = false, busy = false, containmentGeneration = 0, snapshotEpoch, refresh, }) {
    const article = useRef(null);
    const attachmentArticle = useRef(null);
    const summary = useRef(null);
    const loader = useRef(loadEvidence);
    loader.current = loadEvidence;
    const [hashed, setHashed] = useState({ status: "idle" });
    const [open, setOpen] = useState(false);
    // Complete evidence loads on request only: once the record is opened or an action is pressed.
    const [requested, setRequested] = useState(false);
    const [pending, setPending] = useState();
    const [attached, setAttached] = useState();
    const source = canonical({
        report,
        unit: lab.instruments.find((item) => item.id === report.failure.instrumentId)?.unit,
        holds,
        protection,
        evidence,
        evidencePageSnapshot: evidencePages && [evidencePages.cursor, snapshotEpoch],
    });
    const failed = !blocked && hashed.status === "failed" && hashed.source === source;
    const ready = !blocked &&
        hashed.status === "ready" &&
        hashed.source === source &&
        hashed.containmentGeneration === containmentGeneration
        ? hashed
        : undefined;
    useEffect(() => {
        // A successful snapshot refresh (a new epoch) retries a failed request even for
        // identical inputs; a record that is already ready is never rebuilt.
        if (!requested || blocked || ready)
            return;
        let current = true;
        setHashed({ status: "loading" });
        void (async () => {
            try {
                const record = impactRecord(report, lab.instruments.find((item) => item.id === report.failure.instrumentId).unit, holds, await completeEvidence(evidencePages ? await evidencePages.loadAll() : evidence, loader.current), protection);
                const shared = attachmentRecord(record);
                const hash = await recordHash(record);
                const attachment = { record: shared, hash: await recordHash(shared) };
                if (current)
                    setHashed({ status: "ready", record, hash, attachment, source, containmentGeneration });
            }
            catch {
                if (current) {
                    setPending(undefined);
                    setHashed({ status: "failed", source });
                }
            }
        })();
        return () => {
            current = false;
        };
        // `source` is the canonical text of every input, so identity changes alone do not recompute.
    }, [source, requested, snapshotEpoch, blocked, containmentGeneration]);
    // The record is rendered only while open, and actions wait for the hash to settle.
    useEffect(() => {
        if (!pending)
            return;
        if (blocked || failed || pending.containmentGeneration !== containmentGeneration) {
            setPending(undefined);
            return;
        }
        const attaching = pending.action === "attach";
        const output = attaching ? ready?.attachment : ready;
        const document = attaching ? attachmentArticle.current : article.current;
        if (!output || !document)
            return;
        setPending(undefined);
        if (pending.action === "print")
            window.print();
        else if (pending.action === "download")
            download(recordFile(output, document));
        else
            void attachFile(recordFile(output, document), output.hash);
    });
    function queue(action) {
        setOpen(true);
        setRequested(true);
        setPending({ action, containmentGeneration });
    }
    function recordFile({ record, hash }, document) {
        return new File([recordDocument(document.outerHTML, record)], `impact-record-${record.report.failure.instrumentId.replace(/[^A-Za-z0-9-]/g, "-")}-${hash}.html`, { type: "text/html;charset=utf-8" });
    }
    function download(file) {
        const url = URL.createObjectURL(file);
        const link = document.createElement("a");
        link.href = url;
        link.download = file.name;
        link.click();
        URL.revokeObjectURL(url);
    }
    async function attachFile(file, hash) {
        if (!attach)
            return;
        setAttached({ status: "busy" });
        try {
            await attach(file);
            setAttached({ status: "done", hash });
        }
        catch (problem) {
            setAttached({
                status: "failed",
                message: problem instanceof Error
                    ? problem.message
                    : "The record could not be attached. Print or download it instead.",
            });
        }
    }
    // Only this record counts as attached; a changed record may be attached too.
    const attachedNow = attached?.status === "done" &&
        attached.hash === ready?.attachment.hash;
    return (_jsxs("section", { className: "impact-record", "aria-labelledby": "impact-record", onKeyDown: (event) => {
            if (open && event.key === "Escape") {
                event.stopPropagation();
                setOpen(false);
                setPending(undefined);
                summary.current?.focus();
            }
        }, children: [_jsx("h2", { id: "impact-record", tabIndex: -1, children: "Impact assessment record" }), _jsx("p", { className: "muted", children: "A printable record of this look-back under the saved policy, with an evidence hash over the complete stored evidence. It is built in the panel; nothing leaves Jira." }), _jsxs("div", { className: "actions", children: [_jsx("button", { type: "button", disabled: blocked || failed, onClick: () => queue("print"), children: "Print" }), _jsx("button", { type: "button", disabled: blocked || failed, onClick: () => queue("download"), children: "Download" }), attach && (_jsx("button", { type: "button", disabled: blocked ||
                            failed ||
                            attached?.status === "busy" ||
                            attachedNow, onClick: () => queue("attach"), children: "Attach to this work item" }))] }), _jsx("p", { className: "muted status", "aria-live": "polite", children: attached?.status === "busy" && "Attaching impact record…" }), attachedNow && (_jsxs("p", { role: "status", children: ["Attached to this work item as an HTML file. The shared file omits stored evidence, saved onset details and draft details.", " ", "Attachment evidence hash (SHA-256)", " ", _jsx("span", { className: "hash", children: attached.hash })] })), attached?.status === "failed" && _jsx("p", { role: "alert", children: attached.message }), blocked && (_jsx("p", { className: "muted", "aria-live": "polite", children: "The impact record is waiting for refreshed containment." })), (blocked || failed) && refresh && (_jsx("button", { type: "button", "aria-disabled": busy, onClick: (event) => refresh(event.currentTarget), children: "Refresh Look-back" })), _jsxs("details", { open: open, onToggle: (event) => {
                    setOpen(event.currentTarget.open);
                    if (event.currentTarget.open)
                        setRequested(true);
                    else
                        setPending(undefined);
                }, children: [_jsx("summary", { ref: summary, children: "Show the record" }), open && !blocked && (_jsx("article", { ref: article, className: "impact-document", children: ready ? (_jsx(RecordBody, { record: ready.record, hash: ready.hash })) : (_jsxs(_Fragment, { children: [_jsx("h2", { children: "Impact assessment record" }), hashed.status === "loading" && (_jsx("p", { className: "muted", "aria-live": "polite", children: "Computing the record evidence hash\u2026" })), failed && (_jsx("p", { role: "alert", children: "The complete stored evidence could not be loaded. Refresh to build the impact record, then choose an export." }))] })) }))] }), pending?.action === "attach" && ready && (_jsx("div", { hidden: true, children: _jsx("article", { ref: attachmentArticle, className: "impact-document", children: _jsx(RecordBody, { ...ready.attachment, shared: true }) }) }))] }));
}
/** The record's content, rendered only from the hashed data. */
function RecordBody({ record: { report, unit, holds, evidence, protection, withdrawals }, hash, shared = false, }) {
    const model = `${ONSETS[report.policy]} (${report.policy})`;
    const shipments = lotShipments(report);
    // Lots with a flagged measurement, shipped or not.
    const flaggedLots = new Set([
        ...report.customers.flatMap((group) => group.lots),
        ...report.held,
    ]);
    return (_jsxs(_Fragment, { children: [_jsxs("h2", { children: ["Impact assessment record: ", report.failure.instrumentId] }), _jsxs("dl", { children: [_jsx("dt", { children: "Failed item" }), _jsx("dd", { children: report.failure.instrumentId }), _jsx("dt", { children: "Failing as-found" }), _jsxs("dd", { children: [report.failure.at, " \u00B7 ", number(report.failure.asFound), " \u00B1", " ", number(report.failure.asFoundU), " ", unit, " \u00B7 k =", " ", number(report.failure.k ?? 2), " \u00B7 date from", " ", report.failure.dateSource] }), _jsx("dt", { children: "Saved onset model" }), _jsx("dd", { children: model }), _jsx("dt", { children: "Workflow protection" }), _jsx("dd", { children: protectionText(protection) }), report.pinnedOnset && (_jsxs(_Fragment, { children: [_jsx("dt", { children: "Pinned onset" }), _jsx("dd", { children: report.pinnedOnset })] })), _jsx("dt", { children: "Look-back evidence hash" }), _jsx("dd", { className: "hash", children: report.hash }), _jsx("dt", { children: "Record evidence hash (SHA-256)" }), _jsx("dd", { className: "hash", children: hash })] }), _jsxs("h3", { children: ["Counts under ", model] }), _jsx("ul", { children: Object.entries(report.counts)
                    .filter(([, count]) => count > 0)
                    .map(([verdict, count]) => (_jsxs("li", { children: [count, " ", verdict] }, verdict))) }), _jsx("h3", { children: "Look-back window" }), _jsxs("table", { children: [_jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Path" }), _jsx("th", { scope: "col", children: "From" }), _jsx("th", { scope: "col", children: "To" }), _jsx("th", { scope: "col", children: "Measurements" }), _jsx("th", { scope: "col", children: "Note" })] }) }), _jsx("tbody", { children: report.exposures.map((exposure) => (_jsxs("tr", { children: [_jsx("td", { "data-label": "Path", children: exposure.path.join(" → ") }), _jsx("td", { "data-label": "From", children: exposure.from ?? "Not bounded" }), _jsx("td", { "data-label": "To", children: exposure.to ?? "Not bounded" }), _jsx("td", { "data-label": "Measurements", children: exposure.measurements }), _jsx("td", { "data-label": "Note", children: exposure.note })] }, exposure.path.join("/")))) })] }), _jsx("h3", { children: "Lots" }), _jsxs("table", { children: [_jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Lot" }), _jsx("th", { scope: "col", children: "Customer (shipped)" }), _jsx("th", { scope: "col", children: "Shipment" }), _jsx("th", { scope: "col", children: "Measurements" }), _jsxs("th", { scope: "col", children: ["Verdict (", model, ")"] }), _jsx("th", { scope: "col", children: "Review" }), _jsx("th", { scope: "col", children: "Containment" })] }) }), _jsx("tbody", { children: report.lots.map((lot) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: lot.lot }), _jsx("td", { "data-label": "Customer (shipped)", children: shipments.get(lot.lot)?.customers.join(", ") || "None" }), _jsx("td", { "data-label": "Shipment", children: shipment(shipments.get(lot.lot)) }), _jsx("td", { "data-label": "Measurements", children: lot.measurements }), _jsxs("td", { "data-label": `Verdict (${model})`, children: [lot.verdict, report.lotOnsets?.find((entry) => entry.lot === lot.lot)
                                            ?.statement && (_jsxs(_Fragment, { children: [" ", "(", report.lotOnsets.find((entry) => entry.lot === lot.lot)
                                                    .statement, ")"] }))] }), _jsx("td", { "data-label": "Review", children: review(report, lot.lot) }), _jsx("td", { "data-label": "Containment", children: approval(holds.find((hold) => hold.lotId === lot.lot), flaggedLots.has(lot.lot)) })] }, lot.lot))) })] }), _jsx("h3", { children: "Lots with a flagged measurement not shipped" }), report.held.length === 0 ? (_jsx("p", { children: "No lot holds a flagged measurement that was not shipped." })) : (_jsx("ul", { children: report.held.map((lot) => (_jsxs("li", { children: [lot, ":", " ", approval(holds.find((hold) => hold.lotId === lot), true)] }, lot))) })), _jsx("h3", { children: "Customers with flagged shipped lots" }), report.customers.length === 0 ? (_jsx("p", { children: "None." })) : (_jsx("ul", { children: report.customers.map((group) => (_jsxs("li", { children: [group.customer, ": ", group.lots.join(", ")] }, group.customer))) })), withdrawals && (_jsxs("section", { children: [_jsx("h3", { children: "Withdrawn customer drafts" }), withdrawals.map((withdrawal, index) => (_jsxs("div", { children: ["issueId" in withdrawal && (_jsxs("p", { children: [withdrawal.customer, " \u00B7 ", withdrawal.lotId, " \u00B7 ", withdrawal.issueKey] })), _jsxs("dl", { children: [_jsx("dt", { children: "Original Lab revision" }), _jsx("dd", { className: "hash", children: withdrawal.original.revision }), _jsx("dt", { children: "Original look-back hash" }), _jsx("dd", { className: "hash", children: withdrawal.original.hash }), _jsx("dt", { children: "Superseding Lab revision" }), _jsx("dd", { className: "hash", children: withdrawal.superseding.revision }), _jsx("dt", { children: "Superseding look-back hash" }), _jsx("dd", { className: "hash", children: withdrawal.superseding.hash })] })] }, "issueId" in withdrawal ? withdrawal.issueId : index)))] })), _jsx("h3", { children: "Assumptions" }), _jsx("ul", { children: report.assumptions.map((assumption, index) => (_jsx("li", { children: assumption }, index))) }), !shared && (_jsxs(_Fragment, { children: [_jsx("h3", { children: "Stored evidence" }), evidence.length === 0 && (_jsx("p", { children: "No evidence is stored for this work item yet." })), evidence.map((entry) => (_jsxs("section", { children: [_jsxs("p", { className: "hash", children: ["Run ", entry.hash] }), entry.computed !== undefined && _jsx("pre", { children: entry.computed }), entry.inputs.map((input, index) => (_jsxs("figure", { children: [_jsx("figcaption", { children: input.headline }), _jsx("pre", { children: input.evidence })] }, index))), entry.confirmers.length > 0 && (_jsxs(_Fragment, { children: [_jsx("p", { children: "Confirmed by (Atlassian account ids)" }), _jsx("ul", { children: entry.confirmers.map((confirmer) => (_jsx("li", { children: confirmer }, confirmer))) })] }))] }, entry.hash)))] })), _jsxs("p", { children: [shared
                        ? "The record evidence hash covers the information included in this shared file. Caller-visible stored evidence, saved onset details and draft details are omitted."
                        : "The record evidence hash covers the look-back, the containment and second-person approval state, and the stored evidence as they were when this record was made.", " ", "The record is not timestamped."] }), _jsx("p", { children: "Computed evidence; disposition by a qualified person." })] }));
}
