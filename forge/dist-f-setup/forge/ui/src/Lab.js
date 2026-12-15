import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { SAMPLES } from "../../../shared/sample-lab.js";
import { parseMeasurement, parseRecord, } from "../../src/records.js";
import { Amendment, ExchangeChallenge } from "./Amendment.js";
import { CaseImport } from "./CaseImport.js";
import { correctedExport } from "./corrected-export.js";
import { CSV_HEADER, parseMeasurementCsv } from "./csv.js";
import { LookBack, number } from "./Panel.js";
const TABS = [
    ["lookback", "Look-back"],
    ["edit", "Record edit"],
    ["csv", "CSV import"],
];
const KEYS = {
    ArrowRight: (index) => (index + 1) % TABS.length,
    ArrowLeft: (index) => (index + TABS.length - 1) % TABS.length,
    Home: () => 0,
    End: () => TABS.length - 1,
};
function numeric(form, name, optional = false) {
    const raw = String(form.get(name) ?? "").trim();
    if (!raw) {
        if (optional)
            return undefined;
        throw new Error(`Enter ${name}.`);
    }
    const value = Number(raw);
    if (!Number.isFinite(value))
        throw new Error(`Enter a finite ${name}.`);
    return value;
}
function NumericField({ name, label, value, optional = false, min, }) {
    return (_jsxs("label", { children: [label, _jsx("input", { type: "number", step: "any", name: name, defaultValue: value ?? "", required: !optional, min: min })] }));
}
export function Lab({ data, loading, caseRefreshVersion, ...props }) {
    return (_jsxs(_Fragment, { children: [_jsxs("header", { children: [_jsx("h1", { children: "Lab" }), data && (_jsxs("p", { className: "muted", children: [data.lab.instruments.length, " instruments \u00B7", " ", data.lab.calibrations.length, " calibrations \u00B7", " ", data.lab.measurements.length, " measurements"] }))] }), props.client && (_jsx(CaseImport, { client: props.client, refreshVersion: caseRefreshVersion })), data ? (_jsx(SampleLab, { ...props, data: data })) : loading ? (_jsxs("div", { className: "loading-layout", "aria-hidden": "true", children: [_jsx("div", {}), _jsx("div", {}), _jsx("div", {})] })) : null] }));
}
function SampleLab({ data, busy, epoch, exchangeRefreshVersion = 0, onDirty, saveRecord, saveMeasurements, openIssue, client, canAccept = false, acceptCheck, }) {
    const ids = useId();
    const [tab, setTab] = useState("lookback");
    const [failureId, setFailureId] = useState("");
    const [kind, setKind] = useState("measurement");
    const [selectedId, setSelectedId] = useState("");
    const [error, setError] = useState("");
    const [csv, setCsv] = useState("");
    const [preview, setPreview] = useState();
    const [comparison, setComparison] = useState();
    const [recordDirty, setRecordDirty] = useState(false);
    const [csvDirty, setCsvDirty] = useState(false);
    const [formVersion, setFormVersion] = useState(0);
    const [readingFile, setReadingFile] = useState(false);
    const fileRequest = useRef(0);
    const previewButton = useRef(null);
    const editForm = useRef(null);
    const focusRepair = useRef(false);
    const corrected = correctedExport(data.lab);
    const exchangeLookBack = data.lookBacks.find(({ failureId }) => failureId === SAMPLES["mass-v3"].failureId);
    const [focusPreview, setFocusPreview] = useState(0);
    useEffect(() => {
        // After Load corrected export, continue at Preview import. Only that button starts it.
        if (focusPreview > 0)
            previewButton.current?.focus();
    }, [focusPreview]);
    const compareRequest = useRef(0);
    useLayoutEffect(() => {
        fileRequest.current++;
        compareRequest.current++;
        setCsv("");
        setPreview(undefined);
        setComparison(undefined);
        setError("");
        setRecordDirty(false);
        setCsvDirty(false);
        setReadingFile(false);
        return () => {
            fileRequest.current++;
        };
    }, [epoch]);
    const rows = kind === "measurement"
        ? data.lab.measurements
        : data.records
            .filter((entry) => entry.record.kind === kind &&
            (kind !== "lot" || data.guardBandRepairs?.some((repair) => repair.lotId === entry.record.data.id)))
            .map((entry) => entry.record.data);
    const selected = rows.find((row) => row.id === selectedId) ?? rows[0];
    useEffect(() => {
        if (kind === "lot" && !data.guardBandRepairs?.length) {
            setKind("measurement");
            setSelectedId("");
        }
    }, [kind, data.guardBandRepairs]);
    useLayoutEffect(() => {
        if (focusRepair.current) {
            editForm.current?.querySelector("input")?.focus();
            focusRepair.current = false;
        }
    }, [kind, selected?.id, tab]);
    const mapped = data.records.find((entry) => entry.record.kind === kind && entry.record.data.id === selected?.id);
    const record = mapped?.record;
    const measurement = kind === "measurement"
        ? data.lab.measurements.find((row) => row.id === selected?.id)
        : undefined;
    const lookBack = data.lookBacks.find((entry) => entry.failureId === failureId) ??
        data.lookBacks[0];
    const failure = data.failures.find((entry) => entry.id === lookBack?.failureId);
    function move(event, index) {
        const target = KEYS[event.key];
        if (!target)
            return;
        event.preventDefault();
        const next = target(index);
        setTab(TABS[next][0]);
        event.currentTarget.parentElement.children[next].focus();
    }
    async function submit(event) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setError("");
        try {
            if (measurement) {
                const row = parseMeasurement({
                    ...measurement,
                    at: form.get("at"),
                    value: numeric(form, "value"),
                });
                await saveMeasurements([row]);
            }
            else if (record?.kind === "instrument") {
                const nominal = numeric(form, "nominal", record.data.kind !== "standard");
                const resolution = numeric(form, "resolution", true);
                await saveRecord(parseRecord({
                    ...record,
                    data: {
                        ...record.data,
                        unit: form.get("unit"),
                        nominal,
                        resolution,
                    },
                }));
            }
            else if (record?.kind === "calibration") {
                const point = numeric(form, "point", true);
                const asLeft = numeric(form, "asLeft", true);
                const asLeftU = numeric(form, "asLeftU", true);
                const validUntil = String(form.get("validUntil") ?? "").trim();
                await saveRecord(parseRecord({
                    ...record,
                    data: {
                        ...record.data,
                        at: form.get("at"),
                        result: form.get("result"),
                        link: form.get("link"),
                        adjusted: form.has("adjusted"),
                        asFound: numeric(form, "asFound"),
                        asFoundU: numeric(form, "asFoundU"),
                        k: numeric(form, "k"),
                        point,
                        asLeft,
                        asLeftU,
                        validUntil: validUntil || undefined,
                    },
                }));
            }
            else if (record?.kind === "lot") {
                await saveRecord(parseRecord({
                    ...record,
                    data: {
                        ...record.data,
                        specifications: record.data.specifications.map((specification) => data.guardBandRepairs?.some((repair) => repair.lotId === record.data.id &&
                            repair.instrumentId === specification.instrumentId)
                            ? {
                                ...specification,
                                decisionRule: {
                                    kind: "guarded",
                                    guardBand: numeric(form, `guardBand-${specification.instrumentId}`),
                                },
                            }
                            : specification),
                    },
                }));
            }
        }
        catch (problem) {
            setError(problem instanceof Error
                ? problem.message
                : "The change could not be saved. Retry after checking the fields.");
        }
    }
    function choose(nextKind, id) {
        setKind(nextKind);
        setSelectedId(id);
        setError("");
        onDirty(csvDirty);
    }
    function clearPreview() {
        compareRequest.current++;
        setPreview(undefined);
        setComparison(undefined);
    }
    function previewCsv() {
        setError("");
        clearPreview();
        let rows;
        try {
            rows = parseMeasurementCsv(csv, data.records.map((entry) => entry.record));
        }
        catch (problem) {
            setError(problem instanceof Error
                ? problem.message
                : "The CSV could not be read.");
            return;
        }
        if (!client) {
            setError("The comparison with the saved evidence is unavailable here.");
            return;
        }
        setPreview(rows);
        const request = ++compareRequest.current;
        void client
            .request("previewAmendment", {
            revision: data.revision,
            rows,
        })
            .then((value) => {
            if (request === compareRequest.current)
                setComparison(value);
        })
            .catch((problem) => {
            if (request !== compareRequest.current)
                return;
            setPreview(undefined);
            setError(problem instanceof Error
                ? problem.message
                : "The comparison could not be computed. Preview again.");
        });
    }
    const comparisonCurrent = comparison?.revision === data.revision;
    const comparisonFailed = comparison?.failures.some((failure) => "error" in failure);
    const comparisonReady = comparisonCurrent && !comparisonFailed;
    return (_jsxs(_Fragment, { children: [_jsx("div", { className: "actions failure-links", children: data.failures.map((failure) => (_jsxs("button", { type: "button", onClick: () => openIssue(failure.issueKey ?? failure.issueId), children: ["Open ", failure.issueKey ?? failure.id] }, failure.id))) }), data.settings.recordsMode === "forge-storage" && (_jsx("p", { className: "muted", children: "Forge SQL fallback. Only failed calibrations and lots are mirrored into Jira." })), data.records
                .filter((entry) => !entry.ready)
                .map((entry) => (_jsxs("div", { className: "problem", children: [_jsxs("p", { children: ["Saving ", entry.record.data.id, " is unfinished. Save this record again to finish creating its Jira item."] }), _jsxs("button", { type: "button", disabled: busy || recordDirty || csvDirty, onClick: () => {
                            choose("calibration", entry.record.data.id);
                            setTab("edit");
                        }, children: ["Finish ", entry.record.data.id] })] }, entry.record.data.id))), data.records.filter((entry) => entry.record.kind === "lot" && data.guardBandRepairs?.some((repair) => repair.lotId === entry.record.data.id)).map(({ record }) => (_jsxs("div", { className: "problem", children: [_jsxs("p", { role: "alert", children: ["Correct the agreed guard band for ", data.guardBandRepairs
                                .filter((repair) => repair.lotId === record.data.id)
                                .map((repair) => repair.instrumentId).join(", "), " in lot", " ", record.data.id, " before running or approving evidence."] }), _jsxs("button", { type: "button", disabled: busy || recordDirty || csvDirty, onClick: () => {
                            focusRepair.current = true;
                            choose("lot", record.data.id);
                            setTab("edit");
                        }, children: ["Repair lot ", record.data.id] })] }, record.data.id))), error && (_jsx("p", { className: "problem", role: "alert", children: error })), _jsx("div", { className: "tabs", role: "tablist", "aria-label": "Lab views", children: TABS.map(([key, label], index) => (_jsx("button", { type: "button", role: "tab", id: `${ids}-${key}-tab`, "aria-controls": `${ids}-${key}`, "aria-selected": tab === key, tabIndex: tab === key ? 0 : -1, onClick: () => setTab(key), onKeyDown: (event) => move(event, index), children: label }, key))) }), _jsx("div", { className: "tabpanel", role: "tabpanel", id: `${ids}-lookback`, "aria-labelledby": `${ids}-lookback-tab`, hidden: tab !== "lookback", children: data.lab.instruments.length === 0 ? (_jsxs("div", { className: "empty", children: [_jsx("h2", { children: "No sample lab is set up" }), _jsx("p", { children: "Use Import case for your laboratory records, or create a fictional sample lab in configuration." })] })) : data.failures.length === 0 ? (_jsxs("div", { className: "empty", children: [_jsx("h2", { children: "No failed calibration in this lab" }), _jsx("p", { children: "Record a failed calibration in Record edit; its look-back opens here." }), _jsx("button", { type: "button", onClick: () => setTab("edit"), children: "Open Record edit" })] })) : lookBack ? (_jsxs(_Fragment, { children: [data.lookBacks.length > 1 && (_jsxs("label", { className: "record-picker", children: ["Failed calibration", _jsx("select", { value: lookBack.failureId, onChange: (event) => setFailureId(event.target.value), children: data.lookBacks.map((entry) => (_jsx("option", { value: entry.failureId, children: entry.failureId }, entry.failureId))) })] })), "report" in lookBack ? (_jsx(LookBack, { report: lookBack.report, lab: data.lab, records: data.records, heading: "h2", openIssue: openIssue, investigation: client && failure && acceptCheck
                                ? {
                                    client,
                                    issueId: failure.issueId,
                                    revision: data.revision,
                                    snapshotEpoch: epoch,
                                    busy,
                                    canAccept,
                                    onAccept: (proposal, stability) => acceptCheck(failure.issueId, proposal, stability),
                                }
                                : undefined, lotsNote: _jsx("p", { className: "muted", children: "Holds, customer notices and second-person approval are on the failed calibration's work item; open it with the button above." }) }, lookBack.failureId)) : (_jsxs("p", { className: "problem", role: "alert", children: ["The look-back for ", lookBack.failureId, " cannot be computed:", " ", lookBack.error, " Correct the records in Record edit."] }))] })) : (_jsx("p", { className: "muted", children: "Finish saving the pending record to see its look-back." })) }), _jsxs("section", { className: "editor tabpanel", role: "tabpanel", id: `${ids}-edit`, "aria-labelledby": `${ids}-edit-tab`, hidden: tab !== "edit", children: [_jsx("h2", { children: "Edit a record" }), _jsx("div", { className: "record-kinds", "aria-label": "Record type", children: ["measurement", "calibration", "instrument"].map((item) => (_jsx("button", { type: "button", disabled: busy || recordDirty, "aria-pressed": kind === item, onClick: () => choose(item, ""), children: item[0].toUpperCase() + item.slice(1) + "s" }, item))) }), _jsxs("label", { className: "record-picker", children: ["Record", _jsx("select", { disabled: busy || recordDirty || rows.length === 0, value: selected?.id ?? "", onChange: (event) => choose(kind, event.target.value), children: rows.map((row) => (_jsx("option", { value: row.id, children: row.id }, row.id))) })] }), csvDirty && (_jsx("p", { className: "muted", children: "Import or discard the CSV before editing a record." })), selected ? (_jsx("form", { ref: editForm, onSubmit: (event) => void submit(event), onChange: () => {
                            setRecordDirty(true);
                            onDirty(true);
                        }, children: _jsxs("fieldset", { disabled: busy || csvDirty, className: "editor-fields", children: [_jsxs("legend", { className: "sr-only", children: ["Edit ", selected.id] }), record?.kind === "instrument" && (_jsxs(_Fragment, { children: [_jsxs("p", { className: "field-note", children: [record.data.id, " \u00B7 ", record.data.kind] }), _jsxs("label", { children: ["Unit", _jsx("input", { name: "unit", defaultValue: record.data.unit, required: true, maxLength: 32 })] }), _jsx(NumericField, { name: "nominal", label: "Nominal value", value: record.data.nominal, optional: record.data.kind !== "standard" }), _jsx(NumericField, { name: "resolution", label: "Resolution", value: record.data.resolution, min: 0, optional: true })] })), record?.kind === "calibration" && (_jsxs(_Fragment, { children: [_jsxs("p", { className: "field-note", children: ["Instrument ", record.data.instrumentId, record.data.standardId
                                                    ? ` · Standard ${record.data.standardId}`
                                                    : " · No reference link"] }), _jsxs("label", { children: ["Timestamp (ISO, with timezone)", _jsx("input", { name: "at", defaultValue: record.data.at, required: true })] }), _jsxs("label", { children: ["Calibration valid until (ISO, optional)", _jsx("input", { name: "validUntil", defaultValue: record.data.validUntil ?? "" })] }), _jsxs("label", { children: ["Result", _jsxs("select", { name: "result", defaultValue: record.data.result, children: [_jsx("option", { value: "pass", children: "Pass" }), _jsx("option", { value: "fail", children: "Fail" })] })] }), _jsx(NumericField, { name: "asFound", label: "As-found", value: record.data.asFound }), _jsx(NumericField, { name: "asFoundU", label: "As-found U", value: record.data.asFoundU, min: 0 }), _jsx(NumericField, { name: "k", label: "Coverage factor k", value: record.data.k ?? 2, min: 0 }), _jsx(NumericField, { name: "point", label: "Comparison load (parent unit; item unit for an unlinked failure)", value: record.data.point, min: 0, optional: true }), _jsxs("label", { children: ["Link scale", _jsxs("select", { name: "link", defaultValue: record.data.link, children: [_jsx("option", { value: "relative", children: "Relative (span)" }), _jsx("option", { value: "offset", children: "Offset" })] })] }), _jsxs("label", { className: "check-field", children: [_jsx("input", { name: "adjusted", type: "checkbox", defaultChecked: record.data.adjusted }), "Adjusted to the reference"] }), _jsx(NumericField, { name: "asLeft", label: "As-left residual", value: record.data.asLeft, optional: true }), _jsx(NumericField, { name: "asLeftU", label: "As-left U", value: record.data.asLeftU, min: 0, optional: true })] })), record?.kind === "lot" && (_jsxs(_Fragment, { children: [_jsx("p", { className: "field-note", children: "Saving corrects this source specification and every matching measurement. Evidence requires renewed review and second-person approval." }), record.data.specifications
                                            .filter((specification) => data.guardBandRepairs?.some((repair) => repair.lotId === record.data.id &&
                                            repair.instrumentId === specification.instrumentId))
                                            .map((specification) => (_jsxs("div", { children: [_jsxs("p", { children: ["Recorded limits ", String(specification.lower), " to", " ", String(specification.upper)] }), _jsx(NumericField, { name: `guardBand-${specification.instrumentId}`, label: `Guard band for ${specification.instrumentId}`, value: specification.decisionRule.kind === "guarded"
                                                        ? specification.decisionRule.guardBand
                                                        : undefined, min: 0 })] }, specification.instrumentId)))] })), measurement && (_jsxs(_Fragment, { children: [_jsxs("p", { className: "field-note", children: [measurement.instrumentId, " \u00B7 Lot ", measurement.lot] }), _jsx(NumericField, { name: "value", label: "Recorded value", value: measurement.value }), _jsxs("label", { children: ["Timestamp (ISO, with timezone)", _jsx("input", { name: "at", defaultValue: measurement.at, required: true })] }), _jsxs("p", { className: "field-note", children: ["Release evidence: ", number(measurement.lower), " to", " ", number(measurement.upper), "; U ", number(measurement.U), ", k", " ", measurement.k ?? 2, ";", " ", measurement.decisionRule.kind === "guarded"
                                                    ? `guarded, band ${number(measurement.decisionRule.guardBand)}`
                                                    : "simple acceptance", ". The stored release agreement is retained."] })] })), _jsxs("div", { className: "actions field-note", children: [_jsx("button", { type: "submit", className: "primary", children: record?.kind === "lot" ? "Save corrected guard band" : "Save changes" }), recordDirty && (_jsx("button", { type: "button", onClick: () => {
                                                setRecordDirty(false);
                                                setFormVersion((value) => value + 1);
                                                onDirty(csvDirty);
                                            }, children: "Discard record edits" })), mapped?.issueKey && (_jsxs("button", { type: "button", onClick: () => openIssue(mapped.issueKey), children: ["Open ", mapped.issueKey] }))] })] }) }, `${kind}:${selected.id}:${epoch}:${formVersion}`)) : (_jsxs("p", { children: ["No ", kind, " records in this lab."] }))] }), _jsxs("section", { className: "csv-import tabpanel", role: "tabpanel", id: `${ids}-csv`, "aria-labelledby": `${ids}-csv-tab`, hidden: tab !== "csv", children: [client &&
                        !recordDirty &&
                        !csvDirty &&
                        !readingFile &&
                        exchangeLookBack &&
                        "report" in exchangeLookBack && (_jsx(ExchangeChallenge, { client: client, revision: data.revision, results: exchangeLookBack.report.results, busy: busy }, `${data.revision}:${epoch}:${exchangeRefreshVersion}`)), _jsx("h2", { children: "Import measurements" }), _jsxs("p", { children: ["CSV columns: ", _jsx("code", { children: CSV_HEADER }), ". New rows inherit the lot\u2019s saved limits, U, k and release rule. Maximum 500 rows, 256 KiB."] }), _jsxs("fieldset", { disabled: busy || recordDirty || readingFile, children: [_jsxs("label", { children: ["CSV file", _jsx("input", { type: "file", accept: ".csv,text/csv", onChange: (event) => {
                                            const file = event.target.files?.[0];
                                            if (!file)
                                                return;
                                            setError("");
                                            clearPreview();
                                            if (file.size > 256 * 1024) {
                                                setError("CSV must be no larger than 256 KiB (UTF-8).");
                                                return;
                                            }
                                            const sequence = ++fileRequest.current;
                                            const previousCsvDirty = csvDirty;
                                            setReadingFile(true);
                                            setCsvDirty(true);
                                            onDirty(true);
                                            void file
                                                .text()
                                                .then((text) => {
                                                if (sequence !== fileRequest.current)
                                                    return;
                                                setCsv(text);
                                                setCsvDirty(true);
                                                onDirty(true);
                                            })
                                                .catch(() => {
                                                if (sequence !== fileRequest.current)
                                                    return;
                                                setCsvDirty(previousCsvDirty);
                                                onDirty(previousCsvDirty || recordDirty);
                                                setError("The CSV file could not be read. Choose it again or paste its contents.");
                                            })
                                                .finally(() => {
                                                if (sequence === fileRequest.current)
                                                    setReadingFile(false);
                                            });
                                        } })] }), _jsxs("label", { children: ["CSV contents", _jsx("textarea", { value: csv, rows: 6, onChange: (event) => {
                                            setCsv(event.target.value);
                                            setCsvDirty(Boolean(event.target.value));
                                            clearPreview();
                                            setError("");
                                            onDirty(Boolean(event.target.value) || recordDirty);
                                        }, spellCheck: false })] }), _jsxs("div", { className: "actions", children: [corrected && (_jsx("button", { type: "button", onClick: () => {
                                            setCsv(corrected);
                                            setCsvDirty(true);
                                            clearPreview();
                                            setError("");
                                            onDirty(true);
                                            setFocusPreview((count) => count + 1);
                                        }, children: "Load corrected export" })), _jsx("button", { type: "button", ref: previewButton, onClick: previewCsv, disabled: !csv, children: "Preview import" }), csvDirty && (_jsx("button", { type: "button", onClick: () => {
                                            setCsv("");
                                            setCsvDirty(false);
                                            clearPreview();
                                            setError("");
                                            onDirty(recordDirty);
                                        }, children: "Discard CSV" }))] })] }), readingFile && (_jsx("p", { className: "muted", "aria-live": "polite", children: "Reading CSV\u2026" })), preview && (_jsxs("div", { className: "import-preview", children: [_jsx("h3", { children: comparisonReady
                                    ? `${preview.length} measurements ready to import`
                                    : comparison
                                        ? "Import unavailable"
                                        : "Import preview" }), comparison ? (_jsx(Amendment, { comparison: comparison })) : (_jsx("p", { className: "muted", "aria-live": "polite", children: "Comparing with the saved evidence\u2026" })), comparison && !comparisonCurrent && (_jsx("p", { className: "problem", children: "The lab changed after this comparison. Preview the import again." })), _jsxs("button", { type: "button", className: "primary", disabled: busy || recordDirty || !comparisonReady, onClick: () => {
                                    setError("");
                                    void saveMeasurements(preview).catch((problem) => setError(problem instanceof Error
                                        ? problem.message
                                        : "The import could not be saved. Retry after checking the rows."));
                                }, children: ["Import ", preview.length, " measurements"] })] }))] })] }));
}
