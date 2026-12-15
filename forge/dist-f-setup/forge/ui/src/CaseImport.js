import { jsxs as _jsxs, jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { CASE_MAX_BYTES } from "../../src/records.js";
import { CSV_HEADER, parseMeasurementCsv } from "./csv.js";
import { LookBack } from "./Panel.js";
function CaseComparison({ comparison, }) {
    const customers = (entries) => entries.map(({ customer, lots }) => `${customer} (${lots.join(", ")})`).join(", ") || "None";
    const arithmetic = [
        ["Recorded reading", (side) => `${side.reading} ${side.unit}`],
        ["Recorded at", (side) => side.at],
        ["Instrument", (side) => side.instrumentId],
        ["Calibration paths", (side) => side.paths.map((path) => path.join(" → ")).join(", ")],
        ["Lot", (side) => side.lot],
        ["Customer", (side) => side.customer ?? "None"],
        ["Shipment", (side) => side.shipped ? "Shipped" : "Unshipped"],
        ["Reporting error b", (side) => `${side.bias} ${side.unit}`],
        ["Corrected v − b", (side) => `${side.corrected} ${side.unit}`],
        ["Expanded uncertainty U′", (side) => `${side.uncertainty} ${side.unit}`],
        ["Coverage interval", (side) => `${side.coverage} ${side.unit}`],
        ["Specification", (side) => `${side.limits} ${side.unit}`],
        ["Decision rule", (side) => side.rule],
        ["Policy verdict", (side) => side.verdict],
        ["Overall verdict", (side) => side.overall],
    ];
    return (_jsxs(_Fragment, { children: [_jsxs("table", { className: "case-table", children: [_jsxs("caption", { children: ["Saved and proposed outcomes for ", comparison.calibrationId] }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Outcome" }), _jsx("th", { scope: "col", children: "Saved" }), _jsx("th", { scope: "col", children: "Proposed" })] }) }), _jsxs("tbody", { children: [_jsxs("tr", { children: [_jsx("th", { scope: "row", children: "Failed measurements" }), _jsx("td", { "data-label": "Saved", children: comparison.savedFailures.join(", ") || "None" }), _jsx("td", { "data-label": "Proposed", children: comparison.proposedFailures.join(", ") || "None" })] }), _jsxs("tr", { children: [_jsx("th", { scope: "row", children: "Shipped customers requiring review" }), _jsx("td", { "data-label": "Saved", children: customers(comparison.savedCustomers) }), _jsx("td", { "data-label": "Proposed", children: customers(comparison.proposedCustomers) })] })] })] }), comparison.measurements.length ? (_jsxs(_Fragment, { children: [_jsx("h4", { children: "Changed measurement evidence" }), comparison.measurements.map(({ id, saved, proposed }) => (_jsxs("details", { children: [_jsx("summary", { children: id }), _jsxs("table", { className: "case-table", children: [_jsxs("caption", { children: [id, " arithmetic"] }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Evidence" }), _jsx("th", { scope: "col", children: "Saved" }), _jsx("th", { scope: "col", children: "Proposed" })] }) }), _jsx("tbody", { children: arithmetic.map(([label, format]) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: label }), _jsx("td", { "data-label": "Saved", children: saved ? format(saved) : "Outside look-back" }), _jsx("td", { "data-label": "Proposed", children: proposed ? format(proposed) : "Outside look-back" })] }, label))) })] })] }, id)))] })) : _jsx("p", { children: "No measurement evidence changed in this look-back." })] }));
}
function Consequences({ preview, saved, }) {
    if (!preview.lookBacks.length)
        return _jsx("p", { children: "No failed calibration recorded in this case." });
    const all = [...preview.lookBacks, ...(saved?.lookBacks ?? [])];
    const madeWorse = all.some((entry) => entry.counts["not made worse"] > 0);
    const rejected = all.some((entry) => entry.counts["not accepted at release"] > 0);
    const held = all.some((entry) => entry.held.length > 0);
    const value = (before, after) => saved ? (_jsxs("span", { children: [_jsxs("span", { className: "case-comparison-value", children: ["Saved ", before] }), _jsxs("span", { className: "case-comparison-value", children: ["Proposed ", after] })] })) : (after);
    return (_jsxs("table", { className: "case-table", children: [_jsxs("caption", { children: [saved
                        ? "Saved evidence against proposed measurement amendment"
                        : "Calculated consequences", " ", "under the saved ", preview.policy, " policy"] }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Failed calibration" }), _jsx("th", { scope: "col", children: "Still conforms" }), _jsx("th", { scope: "col", children: "Now fails" }), _jsx("th", { scope: "col", children: "Indeterminate" }), madeWorse && _jsx("th", { scope: "col", children: "Not made worse" }), rejected && _jsx("th", { scope: "col", children: "Not accepted at release" }), _jsx("th", { scope: "col", children: "Shipped customers requiring review" }), held && _jsx("th", { scope: "col", children: "Unshipped lots requiring review" })] }) }), _jsx("tbody", { children: preview.lookBacks.map((entry) => {
                    const before = saved?.lookBacks.find((row) => row.calibrationId === entry.calibrationId);
                    return (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: entry.calibrationId }), _jsx("td", { "data-label": "Still conforms", children: value(before?.counts["still conforms"] ?? 0, entry.counts["still conforms"]) }), _jsx("td", { "data-label": "Now fails", children: value(before?.counts["now fails"] ?? 0, entry.counts["now fails"]) }), _jsx("td", { "data-label": "Indeterminate", children: value(before?.counts.indeterminate ?? 0, entry.counts.indeterminate) }), madeWorse && (_jsx("td", { "data-label": "Not made worse", children: value(before?.counts["not made worse"] ?? 0, entry.counts["not made worse"]) })), rejected && (_jsx("td", { "data-label": "Not accepted at release", children: value(before?.counts["not accepted at release"] ?? 0, entry.counts["not accepted at release"]) })), _jsx("td", { "data-label": "Shipped customers requiring review", children: value(before?.customers
                                    .map(({ customer, lots }) => `${customer} (${lots.join(", ")})`)
                                    .join(", ") || "None", entry.customers
                                    .map(({ customer, lots }) => `${customer} (${lots.join(", ")})`)
                                    .join(", ") || "None") }), held && (_jsx("td", { "data-label": "Unshipped lots requiring review", children: value(before?.held.join(", ") || "None", entry.held.join(", ") || "None") }))] }, entry.calibrationId));
                }) })] }));
}
function CaseRecords({ preview }) {
    return (_jsxs("details", { className: "case-records", children: [_jsx("summary", { children: "Instruments, calibrations, lots, measurements and dated evidence" }), _jsx("h3", { children: "Instruments" }), _jsx("ul", { children: preview.instruments.map((instrument) => (_jsxs("li", { children: [instrument.id, " \u2014 ", instrument.kind, ", ", instrument.unit, instrument.nominal !== undefined &&
                            `, nominal ${instrument.nominal} ${instrument.unit}`, instrument.resolution !== undefined &&
                            `, resolution ${instrument.resolution} ${instrument.unit}`] }, instrument.id))) }), _jsxs("table", { className: "case-table", children: [_jsx("caption", { children: "Calibration ancestry and recorded adjustments" }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Calibration" }), _jsx("th", { scope: "col", children: "Parent" }), _jsx("th", { scope: "col", children: "Instrument" }), _jsx("th", { scope: "col", children: "Recorded at" }), _jsx("th", { scope: "col", children: "Comparison" }), _jsx("th", { scope: "col", children: "As-found" }), _jsx("th", { scope: "col", children: "As-left" }), _jsx("th", { scope: "col", children: "Result" }), _jsx("th", { scope: "col", children: "Adjustment" })] }) }), _jsx("tbody", { children: preview.calibrations.map((calibration) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: calibration.id }), _jsx("td", { "data-label": "Parent", children: calibration.standardId ?? "Unlinked" }), _jsx("td", { "data-label": "Instrument", children: calibration.instrumentId }), _jsxs("td", { "data-label": "Recorded at", children: [calibration.at, calibration.validUntil && (_jsxs("span", { className: "case-comparison-value", children: ["Valid until ", calibration.validUntil] }))] }), _jsxs("td", { "data-label": "Comparison", children: [calibration.link === "offset" ? "Offset" : "Relative", calibration.point !== undefined && ` at ${calibration.point}`] }), _jsxs("td", { "data-label": "As-found", children: [calibration.asFound, " \u00B1 ", calibration.asFoundU, ", k = ", calibration.k] }), _jsx("td", { "data-label": "As-left", children: calibration.asLeft === undefined
                                        ? "Not recorded"
                                        : `${calibration.asLeft} ± ${calibration.asLeftU}` }), _jsx("td", { "data-label": "Result", children: calibration.result === "pass" ? "Pass" : "Fail" }), _jsx("td", { "data-label": "Adjustment", children: calibration.adjusted ? "Adjusted" : "No adjustment" })] }, calibration.id))) })] }), _jsxs("table", { className: "case-table", children: [_jsx("caption", { children: "Lots and recorded shipment status" }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Lot" }), _jsx("th", { scope: "col", children: "Customer" }), _jsx("th", { scope: "col", children: "Shipment" })] }) }), _jsx("tbody", { children: preview.lots.map((lot) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: lot.id }), _jsx("td", { "data-label": "Customer", children: lot.customer }), _jsx("td", { "data-label": "Shipment", children: lot.shipped ? "Shipped" : "Not recorded as shipped" })] }, lot.id))) })] }), _jsxs("table", { className: "case-table", children: [_jsx("caption", { children: "Recorded release specifications" }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Lot" }), _jsx("th", { scope: "col", children: "Instrument" }), _jsx("th", { scope: "col", children: "Lower" }), _jsx("th", { scope: "col", children: "Upper" }), _jsx("th", { scope: "col", children: "U" }), _jsx("th", { scope: "col", children: "k" }), _jsx("th", { scope: "col", children: "Decision rule" })] }) }), _jsx("tbody", { children: preview.lots.flatMap((lot) => lot.specifications.map((spec) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: lot.id }), _jsx("td", { "data-label": "Instrument", children: spec.instrumentId }), _jsx("td", { "data-label": "Lower", children: spec.lower }), _jsx("td", { "data-label": "Upper", children: spec.upper }), _jsx("td", { "data-label": "U", children: spec.U }), _jsx("td", { "data-label": "k", children: spec.k }), _jsx("td", { "data-label": "Decision rule", children: spec.decisionRule.kind === "simple"
                                        ? "Simple"
                                        : `Guarded, band ${spec.decisionRule.guardBand}` })] }, `${lot.id}/${spec.instrumentId}`)))) })] }), preview.measurements.length > 0 && (_jsxs("table", { className: "case-table", children: [_jsx("caption", { children: "Historical measurements" }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Measurement" }), _jsx("th", { scope: "col", children: "Instrument" }), _jsx("th", { scope: "col", children: "Recorded at" }), _jsx("th", { scope: "col", children: "Value" }), _jsx("th", { scope: "col", children: "Lot" })] }) }), _jsx("tbody", { children: preview.measurements.map((row) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: row.id }), _jsx("td", { "data-label": "Instrument", children: row.instrumentId }), _jsx("td", { "data-label": "Recorded at", children: row.at }), _jsxs("td", { "data-label": "Value", children: [row.value, " ", row.unit] }), _jsx("td", { "data-label": "Lot", children: row.lot })] }, row.id))) })] })), _jsx("h3", { children: "Dated evidence" }), preview.evidence.length ? (_jsx("dl", { className: "case-evidence", children: preview.evidence.map((entry) => (_jsxs("div", { children: [_jsxs("dt", { children: [entry.id, " \u2014 ", entry.kind] }), _jsxs("dd", { children: [entry.instrumentId, " at ", entry.at] }), _jsx("dd", { children: entry.reference }), _jsx("dd", { children: entry.summary })] }, entry.id))) })) : (_jsx("p", { children: "No maintenance or deviation evidence recorded." }))] }));
}
export function CaseImport({ client, refreshVersion = 0, }) {
    const ids = useId();
    const [expanded, setExpanded] = useState(false);
    const [acknowledged, setAcknowledged] = useState();
    const [cases, setCases] = useState([]);
    const [nextCursor, setNextCursor] = useState();
    const [listingCases, setListingCases] = useState(false);
    const [json, setJson] = useState("");
    const [preview, setPreview] = useState();
    const [saved, setSaved] = useState();
    const [csv, setCsv] = useState("");
    const [amendment, setAmendment] = useState();
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [listError, setListError] = useState("");
    const [refreshError, setRefreshError] = useState("");
    const [amendmentError, setAmendmentError] = useState("");
    const [status, setStatus] = useState("");
    const sequence = useRef(0);
    const listing = useRef(0);
    const lastRefresh = useRef(refreshVersion);
    useLayoutEffect(() => {
        setExpanded(false);
        setCases([]);
        setNextCursor(undefined);
        setListingCases(false);
        setJson("");
        setPreview(undefined);
        setSaved(undefined);
        setCsv("");
        setAmendment(undefined);
        setBusy("");
        setError("");
        setListError("");
        setRefreshError("");
        setAmendmentError("");
        setStatus("");
        return () => {
            sequence.current++;
            listing.current++;
        };
    }, [client]);
    async function listCases(cursor) {
        const request = ++listing.current;
        setListingCases(true);
        try {
            const page = await client.request("listCases", cursor ? { cursor } : undefined);
            if (request === listing.current) {
                setCases((current) => cursor
                    ? [
                        ...current,
                        ...page.cases.filter((entry) => !current.some(({ caseId }) => caseId === entry.caseId)),
                    ]
                    : page.cases);
                setNextCursor(page.nextCursor);
                setListError("");
            }
        }
        catch (problem) {
            if (request === listing.current) {
                setListError(problem instanceof Error
                    ? problem.message
                    : "Saved cases could not be loaded. Retry loading cases.");
            }
        }
        finally {
            if (request === listing.current)
                setListingCases(false);
        }
    }
    async function request(name, payload, message, apply, fail = setError) {
        const current = ++sequence.current;
        setBusy(message);
        setError("");
        setStatus("");
        try {
            const value = await client.request(name, payload);
            if (current === sequence.current)
                await apply(value);
        }
        catch (problem) {
            if (current === sequence.current) {
                fail(problem instanceof Error
                    ? problem.message
                    : "The case request failed. Retry after checking the fields.");
                if (name === "createCaseReview") {
                    try {
                        const value = await client.request("openCase", {
                            caseId: payload.caseId,
                            calibrationId: payload.calibrationId,
                        });
                        if (current === sequence.current)
                            applyReview(value);
                    }
                    catch (refreshProblem) {
                        if (current === sequence.current)
                            setRefreshError(refreshProblem instanceof Error
                                ? refreshProblem.message
                                : "The saved case could not be refreshed.");
                    }
                }
            }
        }
        finally {
            if (current === sequence.current)
                setBusy("");
        }
    }
    function applyReview(value) {
        if (saved && value.calibrationId !== saved.calibrationId) {
            selectCase(saved.caseId, saved.calibrationId, true);
            return;
        }
        setSaved(value);
        setAcknowledged(undefined);
        setRefreshError("");
        if (saved?.revision !== value.revision) {
            setPreview((current) => current?.caseId === value.caseId ? undefined : current);
            setAmendment(undefined);
        }
    }
    function editJson(value) {
        sequence.current++;
        setBusy("");
        setJson(value);
        setPreview(undefined);
        setError("");
        setStatus("");
    }
    async function readFile(file) {
        if (!file)
            return;
        editJson("");
        if (file.size > CASE_MAX_BYTES) {
            setError("Case JSON must be no larger than 256 KiB (UTF-8).");
            return;
        }
        const current = ++sequence.current;
        setBusy("Reading case file…");
        try {
            const bytes = await file.arrayBuffer();
            if (current !== sequence.current)
                return;
            try {
                setJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
            }
            catch {
                setError("Case file must be valid UTF-8. Choose a UTF-8 JSON file.");
            }
        }
        catch {
            if (current === sequence.current)
                setError("Case file could not be read. Choose it again.");
        }
        finally {
            if (current === sequence.current)
                setBusy("");
        }
    }
    function selectCase(caseId, calibrationId, keepDraft = false) {
        setPreview(undefined);
        setAcknowledged(undefined);
        setAmendment(undefined);
        setAmendmentError("");
        if (!keepDraft) {
            setCsv("");
        }
        void request("openCase", { caseId, ...(calibrationId ? { calibrationId } : {}) }, "Opening case…", (value) => {
            setSaved(value);
            setRefreshError("");
        }, keepDraft ? setRefreshError : setError);
    }
    function refreshCases() {
        void listCases();
        if (saved)
            selectCase(saved.caseId, saved.calibrationId, true);
        else
            setPreview(undefined);
    }
    useLayoutEffect(() => {
        if (lastRefresh.current === refreshVersion || busy)
            return;
        lastRefresh.current = refreshVersion;
        if (expanded || saved)
            refreshCases();
        else
            setPreview(undefined);
    }, [refreshVersion, busy]);
    function previewMeasurements() {
        if (!saved)
            return;
        setAmendment(undefined);
        setAmendmentError("");
        try {
            const records = [
                ...saved.instruments.map((data) => ({
                    kind: "instrument",
                    data,
                })),
                ...saved.lots.map((data) => ({ kind: "lot", data })),
            ];
            const rows = parseMeasurementCsv(csv, records).map(({ id, instrumentId, at, value, lot }) => ({
                id,
                instrumentId,
                at,
                value,
                lot,
            }));
            const revision = saved.revision;
            void request("previewCaseAmendment", {
                caseId: saved.caseId,
                revision,
                rows,
                ...(saved.calibrationId
                    ? { calibrationId: saved.calibrationId }
                    : {}),
            }, "Previewing measurement amendment…", (view) => setAmendment({ view, rows, revision }), setAmendmentError);
        }
        catch (problem) {
            setAmendmentError(problem instanceof Error
                ? problem.message
                : "The CSV could not be read.");
        }
    }
    return (_jsxs("section", { className: "case-import", "aria-labelledby": `${ids}-heading`, "aria-busy": !!busy, children: [_jsx("h2", { id: `${ids}-heading`, children: _jsx("button", { type: "button", className: "case-toggle", "aria-expanded": expanded, "aria-controls": `${ids}-body`, onClick: () => {
                        setExpanded(!expanded);
                        if (!expanded)
                            void listCases();
                    }, children: "Import case" }) }), _jsxs("div", { id: `${ids}-body`, hidden: !expanded, children: [_jsx("p", { children: "Import a version 1 laboratory case JSON file. Preview the full case before saving." }), _jsxs("details", { children: [_jsx("summary", { children: "Case format version 1" }), _jsx("p", { children: "Required fields are version, caseId, title, instruments, calibrations, lots, measurements and evidence. Record units with calibrations, release specifications and measurements. Dates use full ISO timestamps with a timezone." })] }), error && (_jsx("p", { className: "problem", role: "alert", children: error })), (busy || status) && (_jsx("p", { role: "status", "aria-live": "polite", children: busy || status })), _jsxs("div", { className: "case-inputs", children: [_jsxs("label", { children: ["Case file", _jsx("input", { type: "file", accept: ".json,application/json", disabled: !!busy, onChange: (event) => {
                                            void readFile(event.currentTarget.files?.[0]);
                                            event.currentTarget.value = "";
                                        } })] }), _jsxs("label", { children: ["Case JSON", _jsx("textarea", { rows: 8, spellCheck: false, value: json, disabled: !!busy && busy !== "Previewing case…", onChange: (event) => editJson(event.target.value) })] }), _jsx("div", { className: "actions", children: _jsx("button", { type: "button", disabled: !!busy || !json.trim(), onClick: () => {
                                        setPreview(undefined);
                                        if (new TextEncoder().encode(json).length > CASE_MAX_BYTES) {
                                            setError("Case JSON must be no larger than 256 KiB (UTF-8).");
                                            return;
                                        }
                                        if (new TextEncoder().encode(JSON.stringify({ json })).length >
                                            480_000) {
                                            setError("The case request is too large after JSON escaping. Reduce the file and preview again.");
                                            return;
                                        }
                                        void request("previewCase", { json }, "Previewing case…", setPreview);
                                    }, children: "Preview case" }) })] }), preview && (_jsxs("div", { className: "case-preview", children: [_jsxs("h3", { children: ["Preview ", preview.title] }), _jsx("p", { children: _jsx("code", { children: preview.caseId }) }), _jsxs("p", { children: [preview.counts.instruments, " instruments,", " ", preview.counts.calibrations, " calibrations, ", preview.counts.lots, " ", "lots, ", preview.counts.measurements, " measurements and", " ", preview.counts.evidence, " dated evidence records", preview.existingCase ? "." : " will be created."] }), _jsx(Consequences, { preview: preview }), preview.comparison && _jsx(CaseComparison, { comparison: preview.comparison }), _jsx(CaseRecords, { preview: preview }), preview.existingCase === "same-source" ? (_jsxs(_Fragment, { children: [_jsx("p", { children: "This case was already imported. Open its saved evidence." }), _jsxs("button", { type: "button", disabled: !!busy || !!csv, onClick: () => selectCase(preview.caseId), children: ["Open saved ", preview.title] })] })) : preview.existingCase === "different-source" ? (_jsx("p", { children: "This caseId already exists with different source data. Give the file a new caseId to import it separately." })) : (_jsxs("button", { type: "button", className: "primary", disabled: !!busy || !!csv, onClick: () => void request("importCase", { json, digest: preview.digest }, "Importing case…", (value) => {
                                    setSaved(value);
                                    setPreview(undefined);
                                    setJson("");
                                    setCsv("");
                                    setAmendment(undefined);
                                    setAmendmentError("");
                                    setRefreshError("");
                                    setListError("");
                                    listing.current++;
                                    setListingCases(false);
                                    setCases((current) => [
                                        ...current.filter((entry) => entry.caseId !== value.caseId),
                                        {
                                            caseId: value.caseId,
                                            title: value.title,
                                            source: "imported",
                                        },
                                    ]);
                                    const result = value.existingCase === "same-source"
                                        ? "Existing case loaded."
                                        : "Case imported.";
                                    setStatus(value.report
                                        ? `${result} The saved Look-back is shown below.`
                                        : result);
                                }), children: ["Import ", preview.title] })), csv && (_jsx("p", { className: "muted", children: "Save or discard the case CSV before importing another case." }))] })), _jsxs("div", { className: "case-library", children: [_jsx("h3", { children: "Imported cases" }), listError && (_jsx("p", { className: "problem", role: "alert", children: listError })), cases.length ? (_jsx("ul", { className: "case-list", children: cases.map((entry) => (_jsxs("li", { children: [_jsxs("button", { type: "button", disabled: !!busy || !!csv, "aria-pressed": saved?.caseId === entry.caseId, onClick: () => selectCase(entry.caseId), children: ["Open ", entry.title] }), _jsx("code", { children: entry.caseId })] }, entry.caseId))) })) : (_jsx("p", { children: "No imported cases loaded." })), _jsxs("div", { className: "actions", children: [_jsx("button", { type: "button", disabled: !!busy, onClick: refreshCases, children: "Reload cases" }), nextCursor && (_jsx("button", { type: "button", disabled: !!busy || listingCases, onClick: () => void listCases(nextCursor), children: "Load more cases" }))] })] }), saved && (_jsxs("div", { className: "case-saved", children: [_jsxs("h2", { children: ["Imported case: ", saved.title] }), _jsxs("p", { className: "muted", children: [saved.caseId, ". Sample reset preserves imported cases. Jira release checks use the sample workflow."] }), refreshError && (_jsxs("p", { className: "problem", role: "alert", children: ["Reload this case before relying on the last loaded evidence. ", " ", refreshError] })), saved.lookBacks.length > 1 && (_jsxs("label", { children: ["Case failed calibration", _jsx("select", { disabled: !!busy || !!csv, value: saved.calibrationId ?? "", onChange: (event) => selectCase(saved.caseId, event.target.value), children: saved.lookBacks.map((entry) => (_jsx("option", { value: entry.calibrationId, children: entry.calibrationId }, entry.calibrationId))) })] })), saved.report ? (_jsx(LookBack, { report: saved.report, lab: saved.lab, records: [], imported: true, heading: "h2", openIssue: () => { }, lotsNote: null }, saved.report.hash)) : (_jsx("p", { children: "No failed calibration recorded in this case." })), saved.report && saved.calibrationId && (_jsxs("section", { "aria-labelledby": `${ids}-jira-review`, children: [_jsx("h3", { id: `${ids}-jira-review`, children: "Jira review" }), saved.reviews?.length ? (_jsx("ul", { children: saved.reviews.map((review) => (_jsxs("li", { children: [_jsxs("p", { children: [review.calibrationId, ", revision ", review.revision, ", assessment ", review.reportHash.slice(0, 12), " · ", review.state === "stale" ? "Stale" : review.state === "current" ? "Current" : "Awaiting Jira confirmation", review.jiraStalePending && (review.hasIssue
                                                            ? " · Jira stale label pending"
                                                            : " · Awaiting Jira confirmation")] }), _jsxs("div", { className: "actions", children: [review.hasIssue && (_jsxs("button", { type: "button", disabled: !!busy, onClick: () => void request("openCaseReview", { caseId: saved.caseId, revision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash }, "Opening Jira review…", (key) => client.openIssue(key)), children: ["Open ", review.state, " Jira review"] })), review.state === "stale" && (_jsx("button", { type: "button", disabled: !!busy || !!refreshError, onClick: () => void request("syncStaleCaseReview", { caseId: saved.caseId, revision: saved.revision, reviewRevision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash }, "Updating stale review in Jira…", applyReview), children: review.hasIssue
                                                                ? review.jiraStalePending ? "Retry Jira stale label" : "Check Jira stale label"
                                                                : "Check stale Jira review" })), review.state === "pending" && (_jsx("button", { type: "button", disabled: !!busy || !!refreshError, onClick: () => void request("checkCaseReview", { caseId: saved.caseId, revision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash }, "Checking Jira review…", applyReview), children: "Check Jira review" }))] })] }, `${review.revision}/${review.calibrationId}/${review.reportHash}`))) })) : null, !saved.reviews?.some((review) => review.state !== "stale" && review.calibrationId === saved.calibrationId) && (_jsxs(_Fragment, { children: [_jsxs("label", { children: [_jsx("input", { type: "checkbox", checked: acknowledged === saved, disabled: !!busy || !!refreshError || !!csv, onChange: (event) => setAcknowledged(event.target.checked ? saved : undefined) }), "I acknowledge this saved evidence and its summary being shared in Jira for human review."] }), _jsx("div", { className: "actions", children: _jsx("button", { type: "button", disabled: !!busy || !!refreshError || !!csv || acknowledged !== saved, onClick: () => {
                                                        setAcknowledged(undefined);
                                                        void request("createCaseReview", {
                                                            caseId: saved.caseId,
                                                            revision: saved.revision,
                                                            calibrationId: saved.calibrationId,
                                                            reportHash: saved.report?.hash,
                                                            acknowledged: true,
                                                        }, "Confirming Jira review…", (value) => {
                                                            applyReview(value);
                                                            const stale = value.reviews?.some((review) => review.revision === saved.revision &&
                                                                review.calibrationId === saved.calibrationId &&
                                                                review.reportHash === saved.report?.hash &&
                                                                review.state === "stale");
                                                            setStatus(stale
                                                                ? "Jira review confirmed as stale because the case changed."
                                                                : "Jira review confirmed.");
                                                        });
                                                    }, children: "Create Jira review" }) })] }))] })), _jsx(CaseRecords, { preview: saved }), _jsxs("div", { className: "case-amendment", children: [_jsx("h3", { children: "Amend case measurements" }), _jsxs("p", { children: ["Use the measurement CSV header ", _jsx("code", { children: CSV_HEADER }), ". Recorded lot specifications and shipment information apply."] }), _jsxs("label", { children: ["Case measurement CSV", _jsx("textarea", { rows: 5, spellCheck: false, value: csv, "aria-describedby": amendmentError ? `${ids}-amendment-error` : undefined, disabled: !!busy && busy !== "Previewing measurement amendment…", onChange: (event) => {
                                                    sequence.current++;
                                                    setBusy("");
                                                    setCsv(event.target.value);
                                                    setAmendment(undefined);
                                                    setAmendmentError("");
                                                    setStatus("");
                                                } })] }), amendmentError && (_jsx("p", { className: "problem", id: `${ids}-amendment-error`, role: "alert", children: amendmentError })), _jsxs("div", { className: "actions", children: [_jsx("button", { type: "button", disabled: !!busy || !!refreshError || !csv.trim(), onClick: previewMeasurements, children: "Preview measurement amendment" }), csv && (_jsxs(_Fragment, { children: [_jsx("button", { type: "button", disabled: !!busy, onClick: () => {
                                                            setCsv("");
                                                            setAmendment(undefined);
                                                            setAmendmentError("");
                                                        }, children: "Discard case CSV" }), _jsx("button", { type: "button", disabled: !!busy, onClick: () => selectCase(saved.caseId, saved.calibrationId, true), children: "Reload current case" })] }))] }), amendment && (_jsxs("div", { className: "case-preview", children: [_jsx("h3", { children: "Measurement amendment preview" }), _jsx(Consequences, { preview: amendment.view, saved: saved }), amendment.view.comparison && _jsx(CaseComparison, { comparison: amendment.view.comparison }), _jsxs("table", { className: "case-table", children: [_jsx("caption", { children: "Proposed measurement values" }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Measurement" }), _jsx("th", { scope: "col", children: "Instrument" }), _jsx("th", { scope: "col", children: "Recorded at" }), _jsx("th", { scope: "col", children: "Value" }), _jsx("th", { scope: "col", children: "Lot" })] }) }), _jsx("tbody", { children: amendment.rows.map((row) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: row.id }), _jsx("td", { "data-label": "Instrument", children: row.instrumentId }), _jsx("td", { "data-label": "Recorded at", children: row.at }), _jsx("td", { "data-label": "Value", children: row.value }), _jsx("td", { "data-label": "Lot", children: row.lot })] }, row.id))) })] }), _jsxs("button", { type: "button", className: "primary", disabled: !!busy || saved.revision !== amendment.revision, onClick: () => {
                                                    setAmendment(undefined);
                                                    setAmendmentError("");
                                                    void request("amendCaseMeasurements", {
                                                        caseId: saved.caseId,
                                                        revision: amendment.revision,
                                                        rows: amendment.rows,
                                                        digest: amendment.view.digest,
                                                        ...(saved.calibrationId
                                                            ? { calibrationId: saved.calibrationId }
                                                            : {}),
                                                    }, "Saving case measurements…", (value) => {
                                                        setSaved(value);
                                                        if (saved.revision !== value.revision) {
                                                            setPreview((current) => current?.caseId === value.caseId
                                                                ? undefined
                                                                : current);
                                                        }
                                                        setCsv("");
                                                        setAmendment(undefined);
                                                        setStatus(value.report
                                                            ? "Case measurements saved. The Look-back shows the updated evidence."
                                                            : "Case measurements saved.");
                                                    }, setAmendmentError);
                                                }, children: ["Save ", amendment.rows.length, " case", " ", amendment.rows.length === 1
                                                        ? "measurement"
                                                        : "measurements"] })] }))] })] }))] })] }));
}
