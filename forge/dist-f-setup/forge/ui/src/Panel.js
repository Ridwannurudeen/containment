import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useId, useRef, useState } from "react";
import { decimalSumText } from "../../../shared/decimal.js";
import { ImpactRecord, protectionText } from "./Impact.js";
import { WhatIf, useInvestigation, } from "./WhatIf.js";
/** The sample's fictional technician: a fixture, not an account. */
const FIXTURE_ACCOUNT = "asfound-fixture-technician";
const who = (account) => {
    if (account === FIXTURE_ACCOUNT)
        return "the fictional sample technician (a fixture, not a real person)";
    if (account === "asfound-erased-holder")
        return "Erased account";
    return `Atlassian account ${account}`;
};
export const MODELS = ["step", "linear", "bounded"];
/** Plain names for the onset models, shown with the engine name where both matter. */
/** What the saved evidence requires for the lot's disposition. */
const GATE_TEXT = {
    clear: "No hold needed for this look-back. The lot is not flagged.",
    "no-hold": "This flagged lot has no hold. Release requires a hold and a different person's approval.",
    "awaiting-approval": "A different person must approve the hold before release.",
    approved: "Approval applies to this evidence only.",
    stale: "The hold or approval is for older evidence. Renew the hold before release.",
    repair: "Repair the hold before release.",
};
export const ONSETS = {
    step: "Step change",
    linear: "Gradual",
    bounded: "Unknown timing",
};
const VERDICTS = [
    "still conforms",
    "now fails",
    "indeterminate",
    "not made worse",
    "not accepted at release",
];
const classes = {
    "still conforms": "conforms",
    "now fails": "fails",
    indeterminate: "indeterminate",
    "not made worse": "unchanged",
    "not accepted at release": "rejected",
};
export const number = (value) => value.toLocaleString("en-GB", { maximumSignificantDigits: 12 });
/** Display only: U′ to 2 significant figures; computed values are unchanged. */
const significant = (value) => value.toLocaleString("en-GB", { maximumSignificantDigits: 2 });
const date = (value) => new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
});
const range = (values, format = number) => format(values[0]) === format(values[1])
    ? format(values[0])
    : `${format(values[0])} to ${format(values[1])}`;
export function correctedValue(row, result, format = number) {
    if (result.arithmetic === "approximate")
        return `≈${range(result.corrected, format)}`;
    const low = decimalSumText(row.value, -result.bias[1]);
    const high = decimalSumText(row.value, -result.bias[0]);
    return low === high ? low : `${low} to ${high}`;
}
function Chain({ report }) {
    const headingId = useId();
    function branch(path) {
        const id = path.at(-1);
        const children = [
            ...new Set(report.exposures
                .filter((entry) => path.every((part, i) => entry.path[i] === part) &&
                entry.path.length > path.length)
                .map((entry) => entry.path[path.length])),
        ];
        const count = report.results.filter((row) => row.paths.some((route) => path.every((part, index) => route[index] === part))).length;
        return (_jsxs("li", { children: [_jsxs("div", { className: "chain-node", children: [_jsx("strong", { children: id }), _jsxs("span", { children: [count, " measurements"] })] }), children.length > 0 && (_jsx("ul", { children: children.map((child) => branch([...path, child])) }))] }, path.join("/")));
    }
    return (_jsxs("section", { className: "chain", "aria-labelledby": headingId, children: [_jsx("h2", { id: headingId, children: "Traceability chain" }), _jsx("ul", { children: branch([report.failure.instrumentId]) })] }));
}
function Timeline({ report, model, selectedId, onSelect, candidates = [], graph, graphSkipped, pinnedOnset, onPin, saved, proposed, onPropose, openIssue, }) {
    const headingId = useId();
    const ref = useRef(null);
    const [width, setWidth] = useState(600);
    useEffect(() => {
        const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
        if (ref.current)
            observer.observe(ref.current);
        return () => observer.disconnect();
    }, []);
    const times = report.results.map((row) => Date.parse(row.at));
    const from = Math.min(...report.exposures.flatMap((entry) => entry.from ? [Date.parse(entry.from)] : []), ...times, ...candidates.map((entry) => Date.parse(entry.date)), Date.parse(report.failure.at));
    const to = Math.max(Date.parse(report.failure.at), ...times, ...candidates.map((entry) => Date.parse(entry.date)));
    const position = (time) => ((time - from) / (to - from || 1)) * Math.max(0, width - 44);
    const instruments = [
        ...new Set(report.exposures.map((entry) => entry.instrumentId)),
    ];
    return (_jsxs("section", { className: "timeline", "aria-labelledby": headingId, children: [_jsx("h2", { id: headingId, children: "Measurement timeline" }), _jsxs("div", { className: "timeline-axis", children: [_jsx("time", { dateTime: new Date(from).toISOString(), children: date(new Date(from).toISOString()) }), _jsxs("span", { children: ["Failure ", date(report.failure.at)] }), to > Date.parse(report.failure.at) && (_jsx("time", { dateTime: new Date(to).toISOString(), children: date(new Date(to).toISOString()) }))] }), _jsxs("div", { ref: ref, children: [(candidates.length > 0 || graph) && (_jsxs("div", { className: "onset-events", children: [_jsx("h3", { children: "Linked onset candidates" }), graph && (_jsx("p", { className: "muted", children: graph === "read"
                                    ? `Jira links read. Teamwork Graph added ${candidates.filter((entry) => entry.source === "teamwork-graph").length}${graphSkipped
                                        ? `; ${graphSkipped} graph items not checked`
                                        : ""}; it can omit items without saying so.`
                                    : graph === "unchecked"
                                        ? "Teamwork Graph items could not be checked; Jira links only."
                                        : "Teamwork Graph unavailable; Jira links only." })), _jsx("div", { className: "timeline-track", style: { height: candidates.length * 44 }, children: candidates.map((candidate, index) => (_jsx("button", { type: "button", className: "candidate-marker", style: {
                                        left: position(Date.parse(candidate.date)),
                                        top: index * 44,
                                    }, "aria-label": `Pin onset to ${candidate.issueKey}`, "aria-pressed": pinnedOnset === candidate.date, disabled: !onPin, onClick: () => onPin?.(candidate), children: _jsx("span", { "aria-hidden": "true", children: index + 1 }) }, candidate.issueKey))) }), _jsx("ol", { className: "candidate-list", children: candidates.map((candidate) => (_jsxs("li", { children: [_jsx("button", { type: "button", className: "text-button", onClick: () => openIssue(candidate.issueKey), "aria-label": `Open context ${candidate.issueKey}`, children: candidate.issueKey }), ": ", candidate.summary, _jsxs("p", { className: "muted", children: [_jsx("time", { dateTime: candidate.date, children: candidate.date }), " \u00B7", " ", candidate.dateSource, candidate.source === "teamwork-graph" &&
                                                    " · Teamwork Graph"] }), saved?.issueKey === candidate.issueKey &&
                                            saved.date === candidate.date ? (_jsx("p", { className: "muted", children: "Saved onset." })) : proposed?.issueKey === candidate.issueKey &&
                                            proposed.date === candidate.date &&
                                            proposed.summary === candidate.summary ? (_jsx("p", { className: "muted", children: "Proposed onset." })) : (onPropose &&
                                            candidate.source === "jira-link" && (_jsxs("button", { type: "button", className: "text-button", onClick: () => onPropose(candidate), children: ["Propose ", candidate.issueKey, " as the saved onset"] })))] }, candidate.issueKey))) })] })), instruments.map((id) => {
                        const rows = report.results
                            .filter((row) => row.instrumentId === id)
                            .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) ||
                            a.measurementId.localeCompare(b.measurementId));
                        const lanes = [];
                        const points = rows.map((row) => {
                            const x = position(Date.parse(row.at));
                            let lane = lanes.findIndex((last) => x - last >= 44);
                            if (lane < 0)
                                lane = lanes.length;
                            lanes[lane] = x;
                            return { row, x, lane };
                        });
                        return (_jsxs("div", { className: "timeline-instrument", children: [_jsx("strong", { children: id }), _jsxs("div", { className: "timeline-track", style: { height: Math.max(44, lanes.length * 44) }, children: [_jsx("div", { className: "failure-marker", "aria-hidden": "true", style: { left: position(Date.parse(report.failure.at)) + 22 } }), points.map(({ row, x, lane }) => {
                                            const verdict = row.models[model].verdict;
                                            return (_jsx("button", { type: "button", className: "measurement-dot", style: { left: x, top: lane * 44 }, "aria-label": `${row.measurementId}, ${date(row.at)}, ${verdict} under ${ONSETS[model]}`, "aria-pressed": row.measurementId === selectedId, "data-verdict": verdict, onClick: () => onSelect(row.measurementId), title: `${row.measurementId}: ${verdict}`, children: _jsx("i", { "aria-hidden": "true", className: `dot ${verdict}` }) }, row.measurementId));
                                        }), rows.length === 0 && (_jsx("span", { className: "no-measurements", children: "No direct measurements" }))] })] }, id));
                    })] }), _jsxs("label", { className: "measurement-picker", children: ["Inspect measurement", _jsx("select", { value: selectedId, onChange: (event) => onSelect(event.target.value), children: report.results.map((row) => (_jsxs("option", { value: row.measurementId, children: [row.measurementId, " \u00B7 ", date(row.at), " \u00B7 ", row.models[model].verdict] }, row.measurementId))) })] })] }));
}
function ControlCharts({ report }) {
    const id = useId();
    return (_jsxs("section", { "aria-labelledby": `${id}-charts`, children: [_jsx("h2", { id: `${id}-charts`, children: "Control chart" }), _jsx("p", { className: "muted", children: "Recorded check errors with expanded uncertainty U. Dashed marks are each check's recorded limits, not statistical control limits. Points at different comparison loads are not joined." }), report.controlCharts.length === 0 && (_jsx("p", { children: "No interim checks recorded for this look-back." })), report.controlCharts.map((chart) => {
                const from = Math.min(...chart.points.map((point) => Date.parse(point.at)));
                const to = Math.max(...chart.points.map((point) => Date.parse(point.at)));
                const low = Math.min(...chart.points.flatMap((point) => [
                    point.lower,
                    point.value - point.U,
                ]));
                const high = Math.max(...chart.points.flatMap((point) => [
                    point.upper,
                    point.value + point.U,
                ]));
                const span = high - low || 1;
                const y = (value) => 155 - ((value - low) / span) * 130;
                const x = (at) => 30 + ((Date.parse(at) - from) / (to - from || 1)) * 540;
                return (_jsxs("figure", { className: "control-chart", children: [_jsxs("figcaption", { children: [chart.instrumentId, " \u00B7 resolved error in ", chart.unit] }), _jsxs("svg", { viewBox: "0 0 600 180", role: "img", "aria-label": `${chart.instrumentId} check errors and expanded uncertainty; exact readings in the table below`, children: [_jsx("text", { x: "4", y: "14", children: number(high) }), _jsx("text", { x: "4", y: "176", children: number(low) }), _jsx("path", { className: "chart-axis", d: "M20 20V160H580" }), chart.points.map((point) => (_jsxs("g", { children: [_jsxs("title", { children: [point.id, ": ", point.at, ", ", number(point.value), " \u00B1", " ", number(point.U), " ", chart.unit] }), _jsx("path", { className: "chart-limit", d: `M${x(point.at) - 12} ${y(point.lower)}h24 M${x(point.at) - 12} ${y(point.upper)}h24` }), _jsx("path", { className: "chart-error", d: `M${x(point.at)} ${y(point.value - point.U)}V${y(point.value + point.U)} M${x(point.at) - 5} ${y(point.value - point.U)}h10 M${x(point.at) - 5} ${y(point.value + point.U)}h10` }), _jsx("circle", { className: "chart-point", cx: x(point.at), cy: y(point.value), r: "4" })] }, point.id)))] }), _jsxs("table", { className: "check-table", children: [_jsxs("caption", { children: ["Exact check readings in ", chart.unit, "; timestamps are ISO instants"] }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Check" }), _jsx("th", { scope: "col", children: "Timestamp" }), _jsx("th", { scope: "col", children: "Reference" }), _jsx("th", { scope: "col", children: "Error \u00B1 U; k" }), _jsx("th", { scope: "col", children: "Recorded limits" }), _jsx("th", { scope: "col", children: "Comparison point" })] }) }), _jsx("tbody", { children: chart.points.map((point) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: point.id }), _jsx("td", { "data-label": "Timestamp", children: point.at }), _jsx("td", { "data-label": "Reference", children: point.referenceId ?? "Not recorded" }), _jsxs("td", { "data-label": "Error \u00B1 U; k", children: [number(point.value), " \u00B1 ", number(point.U), "; k =", " ", number(point.k ?? 2)] }), _jsxs("td", { "data-label": "Recorded limits", children: [number(point.lower), " to ", number(point.upper)] }), _jsx("td", { "data-label": "Comparison point", children: point.point === undefined
                                                    ? "Not recorded"
                                                    : number(point.point) })] }, point.id))) })] })] }, chart.instrumentId));
            })] }));
}
function IntervalStrip({ row, model, limits, format, correctedRange, }) {
    const caption = useId();
    const ends = MODELS.flatMap((entry) => row.models[entry].interval);
    const low = Math.min(...limits, ...ends);
    const high = Math.max(...limits, ...ends);
    const pad = (high - low) * 0.08 || 1;
    const at = (value) => ((value - low + pad) / (high - low + 2 * pad)) * 100;
    const span = (values) => ({
        left: `${at(values[0])}%`,
        width: `${at(values[1]) - at(values[0])}%`,
    });
    return (_jsxs("figure", { className: "interval-strip", "aria-labelledby": caption, children: [_jsxs("figcaption", { id: caption, children: ["Coverage interval against the limits, in ", row.unit, ". Shaded: specification ", String(row.lower), " to ", String(row.upper), limits.length === 4
                        ? "; dashed: acceptance and failure limits with the guard band"
                        : "; dashed: the specification limits", ". The verdict compares the corrected value (dark ticks) with the dashed limits; the bar is its coverage interval."] }), MODELS.map((entry) => {
                const result = row.models[entry];
                return (_jsxs("div", { className: `strip-row${entry === model ? " explored" : ""}`, children: [_jsx("span", { className: "strip-label", children: ONSETS[entry] }), _jsxs("span", { className: "sr-only", children: ["Corrected value ", correctedRange(result), " ", row.unit, "; coverage interval", " ", format(result.interval[0]), " to", " ", format(result.interval[1]), " ", row.unit, "."] }), _jsxs("div", { className: "strip-track", "aria-hidden": "true", children: [_jsx("div", { className: "strip-zone", style: span([row.lower, row.upper]) }), limits.map((value, index) => (_jsx("div", { className: "strip-limit", style: { left: `${at(value)}%` } }, index))), _jsx("div", { className: `strip-bar ${result.verdict}`, style: span(result.interval) }), _jsx("div", { className: "strip-point", style: span(result.corrected) })] }), _jsx("span", { className: `strip-verdict ${result.verdict}`, children: result.verdict })] }, entry));
            })] }));
}
export function Arithmetic({ row, model, imported = false, }) {
    const headingId = useId();
    const rule = row.decisionRule;
    const band = rule.kind === "guarded" ? rule.guardBand : 0;
    const format = imported ? String : number;
    const limit = (value, offset) => {
        const exact = decimalSumText(value, offset);
        const position = Number(exact);
        return { position, label: exact };
    };
    const acceptanceLower = limit(row.lower, band);
    const acceptanceUpper = limit(row.upper, -band);
    const failureLower = limit(row.lower, -band);
    const failureUpper = limit(row.upper, band);
    const limits = band > 0
        ? [failureLower, acceptanceLower, acceptanceUpper, failureUpper].map(({ position }) => position)
        : [row.lower, row.upper];
    const correctedRange = (result) => correctedValue(row, result, format);
    return (_jsxs("section", { className: "arithmetic", "aria-labelledby": headingId, children: [_jsx("h2", { id: headingId, children: row.measurementId }), _jsxs("p", { className: "muted", children: [row.instrumentId, " \u00B7 ", date(row.at), " \u00B7 Lot ", row.lot] }), _jsxs("dl", { className: "measurement-facts", children: [_jsxs("div", { children: [_jsx("dt", { children: "Recorded v" }), _jsxs("dd", { children: [String(row.value), " ", row.unit] })] }), _jsxs("div", { children: [_jsx("dt", { children: "Measurement U" }), _jsxs("dd", { children: [format(row.U), " ", row.unit, ", k = ", format(row.k)] })] }), _jsxs("div", { children: [_jsx("dt", { children: "Specification" }), _jsxs("dd", { children: [String(row.lower), " to ", String(row.upper), " ", row.unit] })] }), _jsxs("div", { children: [_jsx("dt", { children: "Agreed rule" }), _jsx("dd", { children: rule.kind === "guarded"
                                    ? `Guarded, band ${band} ${row.unit}`
                                    : "Simple acceptance" })] })] }), _jsx("p", { className: "formula", children: "Correction = \u2212b; corrected = v \u2212 b; U\u2032 = k \u221A((U/k)\u00B2 + u\u1D66\u00B2)." }), _jsxs("table", { className: "model-table", children: [_jsxs("caption", { children: ["Engine arithmetic in ", row.unit, "; expanded coverage uses k =", " ", format(row.k), "; U\u2032 to 2 significant figures."] }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Onset" }), _jsx("th", { scope: "col", children: "Correction \u2212b" }), _jsx("th", { scope: "col", children: "Corrected v \u2212 b" }), _jsx("th", { scope: "col", children: "U\u2032" }), _jsx("th", { scope: "col", children: "Coverage interval" }), _jsx("th", { scope: "col", children: "Model verdict" })] }) }), _jsx("tbody", { children: MODELS.map((entry) => {
                            const result = row.models[entry];
                            return (_jsxs("tr", { className: entry === model ? "explored" : undefined, children: [_jsxs("th", { scope: "row", children: [ONSETS[entry], " (", entry, ")"] }), _jsxs("td", { "data-label": "Correction \u2212b", children: [result.arithmetic === "approximate" ? "≈" : "", range([-result.bias[1], -result.bias[0]], String)] }), _jsx("td", { "data-label": "Corrected v \u2212 b", children: correctedRange(result) }), _jsx("td", { "data-label": "U\u2032", children: range(result.U, significant) }), _jsx("td", { "data-label": "Coverage interval", children: range(result.interval, format) }), _jsx("td", { "data-label": "Model verdict", className: result.verdict, children: result.verdict })] }, entry));
                        }) })] }), _jsxs("p", { className: "muted", children: ["Acceptance limits: ", acceptanceLower.label, " to", " ", acceptanceUpper.label, " ", row.unit, ". Failure limits:", " ", failureLower.label, " to ", failureUpper.label, " ", row.unit, ". Overall verdict also considers the bounded correction and the original release decision."] }), _jsx(IntervalStrip, { row: row, model: model, limits: limits, format: format, correctedRange: correctedRange })] }));
}
const characters = (text) => number([...text].length);
function StoredEvidenceList({ evidence, currentHash, loadEvidence, history, }) {
    const id = useId();
    const [complete, setComplete] = useState({});
    const inFlight = useRef(new Set());
    const [loading, setLoading] = useState(new Set());
    const [failed, setFailed] = useState({});
    async function expand(hash, receipt) {
        const key = `${hash}:${receipt ?? "computed"}`;
        if (inFlight.current.has(key))
            return;
        inFlight.current.add(key);
        setLoading(new Set(inFlight.current));
        setFailed(({ [key]: _, ...rest }) => rest);
        try {
            const value = await loadEvidence(hash, receipt);
            setComplete((current) => ({ ...current, [key]: value }));
        }
        catch (problem) {
            setFailed((current) => ({
                ...current,
                [key]: problem instanceof Error
                    ? problem.message
                    : "The complete evidence could not be loaded. Retry.",
            }));
        }
        finally {
            inFlight.current.delete(key);
            setLoading(new Set(inFlight.current));
        }
    }
    function shortenedNote(note, hash, receipt) {
        const key = `${hash}:${receipt ?? "computed"}`;
        const target = `${id}-${key}`;
        return (_jsxs(_Fragment, { children: [_jsxs("p", { className: "muted", children: [_jsxs("span", { children: ["Shortened for the panel: ", note] }), " ", _jsx("button", { type: "button", disabled: !loadEvidence || loading.has(key), "aria-controls": target, onClick: (event) => {
                                if (document.activeElement === event.currentTarget)
                                    document.getElementById(target)?.focus();
                                void expand(hash, receipt);
                            }, children: "Show complete evidence" }), _jsx("span", { "aria-live": "polite", children: loading.has(key) && " Loading complete evidence…" })] }), failed[key] && _jsx("p", { role: "alert", children: failed[key] })] }));
    }
    if (evidence.length === 0 && !history)
        return null;
    return (_jsxs("section", { className: "stored-evidence", "aria-labelledby": "stored-evidence-title", children: [_jsx("h2", { id: "stored-evidence-title", children: "Stored evidence" }), _jsxs("p", { className: "muted", children: [history?.incomplete
                        ? "More stored evidence is available for this work item."
                        : "The evidence behind the look-back comments on this work item, with every confirmer and every context and procedure citation.", evidence.some((entry) => entry.computedShortened ||
                        entry.inputs.some((input) => input.shortened))
                        ? " Long evidence is shortened here and opens in full on request."
                        : ""] }), evidence.map((entry) => {
                const computed = complete[`${entry.hash}:computed`];
                return (_jsxs("details", { open: entry.hash === currentHash, children: [_jsxs("summary", { children: ["Run ", entry.hash.slice(0, 12), entry.hash === currentHash ? " (current policy)" : "", " \u00B7", " ", entry.confirmers.length, " confirmer", entry.confirmers.length === 1 ? "" : "s"] }), _jsxs("p", { className: "hash", children: ["Evidence hash: ", entry.hash] }), entry.computed !== undefined && (_jsx("pre", { className: "evidence-text", id: `${id}-${entry.hash}:computed`, tabIndex: -1, children: computed && "computed" in computed
                                ? computed.computed
                                : entry.computed })), entry.computedShortened &&
                            !computed &&
                            shortenedNote(`showing ${characters(entry.computed ?? "")} of ${number(entry.computedShortened.characters)} characters.`, entry.hash), entry.inputs.map((input, index) => {
                            const cut = input.shortened;
                            const full = cut && complete[`${entry.hash}:${cut.receipt}`];
                            const shown = full && !("computed" in full) ? full : input;
                            return (_jsxs("figure", { children: [_jsx("figcaption", { children: shown.headline }), _jsx("pre", { className: "evidence-text", id: cut ? `${id}-${entry.hash}:${cut.receipt}` : undefined, tabIndex: cut ? -1 : undefined, children: shown.evidence }), cut &&
                                        !full &&
                                        shortenedNote(cut.headlineCharacters === undefined
                                            ? `showing ${characters(input.evidence)} of ${number(cut.characters)} characters.`
                                            : `showing ${characters(input.headline)} of ${number(cut.headlineCharacters)} headline characters and ${characters(input.evidence)} of ${number(cut.characters)} evidence characters.`, entry.hash, cut.receipt)] }, index));
                        }), entry.confirmers.length > 0 && (_jsxs(_Fragment, { children: [_jsx("h3", { children: "Confirmed by (Atlassian account ids)" }), _jsx("ul", { children: entry.confirmers.map((id) => (_jsx("li", { children: id }, id))) })] }))] }, entry.hash));
            }), history?.controls] }));
}
/**
 * The look-back of one failed calibration under the saved policy. Exploring an
 * onset recolours the dots and the caption only; the header counts, lots and
 * evidence stay the saved policy's.
 */
/** "A", "A and B", "A, B and C". */
function list(items) {
    return items.length < 2
        ? (items[0] ?? "")
        : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
/**
 * The engine's `flagged`: a result that needs review. The engine module
 * imports node:crypto, so the browser bundle carries this copy; a test proves
 * the two agree.
 */
export function needsReview(row) {
    return (row.overall === "now fails" ||
        row.overall === "indeterminate" ||
        (row.overall === "not accepted at release" && Boolean(row.madeWorse)));
}
/** What the saved-policy look-back means for customers and lots, in one sentence group. */
export function consequence(report) {
    const review = report.results.filter(needsReview);
    if (review.length === 0)
        return "No result needs review under the saved policy.";
    const lots = (names) => `${names.length === 1 ? "lot" : "lots"} ${list(names)}`;
    return [
        `${review.length} ${review.length === 1 ? "result needs" : "results need"} review.`,
        report.customers.length > 0 &&
            `Shipped to ${list(report.customers.map((group) => `${group.customer} (${lots(group.lots)})`))}.`,
        report.held.length > 0 &&
            `Not shipped: ${list(report.held.map((lot) => {
                const count = review.filter((row) => row.lot === lot && !row.shipped).length;
                return `lot ${lot}, ${count} ${count === 1 ? "result" : "results"}`;
            }))}.`,
    ]
        .filter(Boolean)
        .join(" ");
}
export function LookBack({ report, lab, records, heading: Heading, openIssue, disposition, lotsNote, protection, investigation, imported = false, onset, }) {
    const group = useId();
    const savedOnset = lab.calibrations.find((entry) => entry.instrumentId === report.failure.instrumentId &&
        entry.at === report.failure.at)?.savedOnset;
    const lotsHeadingId = disposition ? "containment" : `${group}-lots`;
    const [model, setModel] = useState(report.policy);
    const investigationState = useInvestigation(investigation, records.find((entry) => entry.record.kind === "instrument" &&
        entry.record.data.id === report.failure.instrumentId)?.issueId);
    const exploredReport = investigationState.preview?.report ?? report;
    // Open on the first result the saved policy cannot decide, where the interval strip matters most.
    const firstOpen = (rows) => rows.find((row) => row.overall === "indeterminate") ??
        rows.find((row) => row.overall === "now fails") ??
        rows[0];
    const [selectedId, setSelectedId] = useState(firstOpen(report.results)?.measurementId ?? "");
    const selected = exploredReport.results.find((row) => row.measurementId === selectedId) ??
        firstOpen(exploredReport.results);
    const instrument = lab.instruments.find((item) => item.id === report.failure.instrumentId);
    const format = imported ? String : number;
    const tally = (verdict) => exploredReport.results.filter((row) => row.models[model].verdict === verdict).length;
    /** The customer of a lot whose measurements are recorded as shipped; undefined otherwise. */
    const shippedTo = (lot) => {
        const row = report.results.find((entry) => entry.lot === lot && entry.shipped);
        return row ? (row.customer ?? "Customer not recorded") : undefined;
    };
    return (_jsxs(_Fragment, { children: [_jsxs("header", { className: "failure-heading", children: [_jsxs(Heading, { children: ["Look-back: ", report.failure.instrumentId] }), _jsx("p", { className: "consequence", children: consequence(report) }), _jsxs("p", { children: ["Failed ", date(report.failure.at), " \u00B7 as-found", " ", format(report.failure.asFound), " \u00B1 ", format(report.failure.asFoundU), " ", instrument.unit, " \u00B7 k = ", report.failure.k ?? 2] }), _jsxs("p", { className: "verdict-counts", children: [_jsxs("span", { className: "saved-policy", children: ["Saved policy, ", ONSETS[report.policy], ":"] }), VERDICTS.filter((verdict) => report.counts[verdict] > 0).map((verdict) => (_jsxs("span", { className: classes[verdict], children: [_jsx("i", { "aria-hidden": "true", className: `dot ${classes[verdict]}` }), report.counts[verdict], " ", verdict] }, verdict)))] })] }), savedOnset && (_jsxs("p", { className: "saved-onset", role: "status", children: ["Onset saved: ", _jsxs("time", { dateTime: savedOnset.date, children: [savedOnset.date, " UTC"] }), ", from ", savedOnset.issueKey, ". Proposed by ", who(savedOnset.proposedBy), "; approved by", " ", who(savedOnset.approvedBy), ". The counts, lots, holds, notices and release gate below use it."] })), onset?.proposal && (_jsxs("section", { className: "onset-proposal", "aria-label": onset.pending ? "Onset approval" : "Proposed onset", children: [onset.pending ? (_jsx("p", { role: "status", children: "Updating the sample hold is still pending. Finish approval before exporting the impact record." })) : (_jsxs(_Fragment, { children: [_jsxs("p", { children: ["Proposed onset: ", _jsxs("time", { dateTime: onset.proposal.date, children: [onset.proposal.date, " UTC"] }), ", from", " ", onset.proposal.issueKey, ":", " ", onset.proposal.summary.replace(/[.\s]+$/, ""), ". Proposed by", " ", onset.proposal.fictionalProposer
                                        ? who(FIXTURE_ACCOUNT)
                                        : onset.proposal.proposedByYou
                                            ? "you"
                                            : "another person", ". It is not saved: nothing below uses it until a different person approves it."] }), _jsxs("p", { children: ["If approved, results needing review go from", " ", onset.proposal.effect.reviewBefore, " to", " ", onset.proposal.effect.reviewAfter, "; shipped customers from", " ", onset.proposal.effect.customersBefore.join(", ") || "none", " to", " ", onset.proposal.effect.customersAfter.join(", ") || "none", ". Holds and approvals made on the current evidence then need renewing."] })] })), _jsx("div", { className: "actions", children: _jsx("button", { type: "button", disabled: onset.busy || !onset.approve || !onset.proposal.maySign, "aria-describedby": onset.proposal.maySign || !onset.proposal.reason
                                ? undefined
                                : `${group}-onset-reason`, onClick: () => onset.approve?.(onset.proposal.generation), children: onset.pending ? "Resume onset approval" : "Approve onset" }) }), !onset.proposal.maySign && onset.proposal.reason && (_jsx("p", { className: "muted", id: `${group}-onset-reason`, children: onset.proposal.reason }))] })), _jsxs("fieldset", { className: "onset", children: [_jsx("legend", { children: "Explore onset" }), MODELS.map((entry) => (_jsxs("label", { className: entry === model ? "selected" : "", children: [_jsx("input", { type: "radio", name: group, value: entry, checked: model === entry, onChange: () => setModel(entry) }), ONSETS[entry], " ", entry === report.policy && (_jsx("span", { className: "policy", children: "Saved policy" }))] }, entry)))] }), _jsxs("p", { className: "explore-caption", "aria-live": "polite", children: ["Under this assumption alone: ", tally("conforms"), " conform,", " ", tally("fails"), " fail, ", tally("indeterminate"), " undetermined"] }), investigationState.preview && (_jsxs("p", { className: "preview-label", "aria-live": "polite", children: ["Requiring review: ", report.results.filter(needsReview).length, " to ", investigationState.preview.report.results.filter(needsReview).length, ".", " ", "Timeline and arithmetic: preview, not saved. Saved lot decisions remain below."] })), _jsx("p", { className: "muted", children: imported
                    ? "The counts above use the saved policy. Exploring leaves the saved assessment unchanged."
                    : savedOnset
                        ? "Exploring is not saved; the counts above, holds and notices use the saved policy and the saved onset."
                        : "Exploring is not saved; the counts above, holds and notices use the saved policy." }), _jsxs("div", { className: "lookback-grid", children: [_jsx(Chain, { report: report }), _jsx(Timeline, { report: exploredReport, model: model, selectedId: selected?.measurementId ?? "", onSelect: setSelectedId, candidates: investigationState.context?.onsetCandidates, graph: investigationState.graph, graphSkipped: investigationState.context?.graphSkipped, pinnedOnset: investigationState.preview?.report.pinnedOnset, saved: savedOnset, proposed: onset?.proposal, onPropose: onset?.propose && !onset.busy && !onset.pending
                            ? (candidate) => candidate.issueKey === savedOnset?.issueKey &&
                                candidate.date === savedOnset.date
                                ? undefined
                                : onset.propose(candidate)
                            : undefined, onPin: investigation && !investigation.busy
                            ? (candidate) => void investigationState.run({ pinnedOnset: candidate.date }, candidate)
                            : undefined, openIssue: openIssue })] }), selected ? (_jsx(Arithmetic, { row: selected, model: model, imported: imported })) : (_jsx("p", { children: "No measurements fall in this look-back window." })), investigation && (_jsx(WhatIf, { state: investigationState, config: investigation, report: report, lab: lab, openIssue: openIssue }, `${investigation.issueId}:${investigation.revision}`)), _jsx(ControlCharts, { report: report }), _jsxs("section", { "aria-labelledby": lotsHeadingId, children: [_jsx("h2", { id: lotsHeadingId, tabIndex: disposition ? -1 : undefined, children: "Lots and customers" }), disposition && _jsx("p", { className: "muted", children: protectionText(protection) }), _jsxs("table", { className: "lots-table", children: [_jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Lot" }), _jsx("th", { scope: "col", children: "Customer" }), _jsx("th", { scope: "col", children: "Measurements" }), _jsx("th", { scope: "col", children: "Verdict" }), disposition && _jsx("th", { scope: "col", children: "Disposition" })] }) }), _jsx("tbody", { children: report.lots.map((lot) => {
                                    const mapped = records.find((entry) => entry.record.kind === "lot" &&
                                        entry.record.data.id === lot.lot);
                                    return (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: mapped?.issueKey ? (_jsx("button", { className: "text-button", onClick: () => openIssue(mapped.issueKey), children: lot.lot })) : (lot.lot) }), _jsx("td", { "data-label": "Customer", children: shippedTo(lot.lot) ?? "Not recorded as shipped" }), _jsx("td", { "data-label": "Measurements", children: lot.measurements }), _jsxs("td", { "data-label": "Verdict", className: classes[lot.verdict], children: [lot.verdict, report.lotOnsets?.find((entry) => entry.lot === lot.lot)
                                                        ?.statement && (_jsx("p", { className: "muted lot-onset", children: report.lotOnsets.find((entry) => entry.lot === lot.lot).statement }))] }), disposition && (_jsx("td", { "data-label": "Disposition", children: disposition(lot.lot) }))] }, lot.lot));
                                }) })] }), lotsNote] }), _jsxs("details", { className: "assumptions", children: [_jsx("summary", { children: "Evidence and assumptions" }), _jsx("ul", { children: report.assumptions.map((assumption, index) => (_jsx("li", { children: assumption }, index))) }), _jsxs("p", { className: "hash", children: ["Evidence hash: ", report.hash] })] })] }));
}
export function Panel({ data, openIssue, busy = false, onContainment, onOnset, containmentFeedback, loadEvidence, evidenceHistory, investigation, attachRecord, impact, }) {
    const historyTitle = useId();
    const reasonId = useId();
    const historicalLots = data.containment?.historicalNoticeLots ?? [];
    const actionsBlocked = busy || Boolean(impact?.blocked);
    const noticesWithoutRows = data.containment?.holds.filter(({ lotId, obsoleteNotice, withdrawals }) => (obsoleteNotice || withdrawals?.length) &&
        !data.report?.lots.some((lot) => lot.lot === lotId)) ?? [];
    function noticeHistory({ lotId, obsoleteNotice, withdrawals }) {
        return (_jsxs(_Fragment, { children: [obsoleteNotice && (_jsxs(_Fragment, { children: [_jsxs("button", { type: "button", className: "text-button", disabled: busy, onClick: () => openIssue(obsoleteNotice.issueKey), children: ["Open obsolete draft ", obsoleteNotice.issueKey] }), obsoleteNotice.resumeRevision && (_jsxs("p", { children: ["Earlier withdrawal revision ", _jsx("code", { className: "hash", children: obsoleteNotice.resumeRevision })] })), (obsoleteNotice.mayWithdraw || obsoleteNotice.resumeRevision) && (_jsxs("button", { type: "button", disabled: !onContainment, "aria-disabled": actionsBlocked || !onContainment, onClick: () => {
                                if (!actionsBlocked)
                                    onContainment?.("withdrawNotice", lotId, obsoleteNotice.issueId, obsoleteNotice.resumeRevision);
                            }, children: [obsoleteNotice.resumeRevision ? "Resume withdrawal for" : "Withdraw draft", " ", obsoleteNotice.issueKey] })), obsoleteNotice.withdrawalReason && (_jsx("p", { className: "muted", children: obsoleteNotice.withdrawalReason }))] })), withdrawals?.map(({ issueId, issueKey }) => (_jsxs("button", { type: "button", className: "text-button", disabled: busy, onClick: () => openIssue(issueKey), children: ["Open withdrawn draft ", issueKey] }, issueId)))] }));
    }
    // A failure for a lot with no row (a historical notice, or no current report) is shown on its own.
    const looseFeedback = containmentFeedback &&
        !data.report?.lots.some((lot) => lot.lot === containmentFeedback.lotId)
        ? containmentFeedback.content
        : undefined;
    const historicalNotices = (historicalLots.length > 0 || noticesWithoutRows.length > 0) && (_jsxs("section", { "aria-labelledby": historyTitle, children: [_jsx("h2", { id: historyTitle, children: "Historical notices" }), _jsxs("div", { className: "actions", children: [historicalLots.map((lotId) => (_jsxs("button", { type: "button", disabled: busy || !onContainment, onClick: () => onContainment?.("recoverNotice", lotId), children: ["Resume notice for ", lotId] }, lotId))), noticesWithoutRows.map((state) => (_jsx("div", { className: "actions", children: noticeHistory(state) }, state.lotId)))] })] }));
    if (data.lotContext) {
        const lot = data.lotContext;
        const source = lot.sources.find((entry) => entry.heldSource);
        const review = lot.sources.some(({ readings }) => readings.length > 0)
            ? "Review the current sources below."
            : "Ask a qualified person to review the recorded hold before release.";
        const approval = {
            none: "No hold or second-person approval is recorded.",
            awaiting: "The hold needs approval from a different person.",
            current: "Second-person approval is current for the held source calibration.",
            stale: lot.holdRenewalAvailable
                ? "The evidence changed since the hold or approval was recorded. Open the source calibration, review the current evidence and repair the hold before renewed approval."
                : `The evidence changed since the hold or approval was recorded. Renewal is unavailable from the historical source. ${review}`,
            repair: "The Jira hold needs repair. Open the source calibration and use Repair hold.",
            "resume-approval": "Your approval was interrupted. Open the source calibration and use Approve release to finish.",
            "approval-interrupted": "Approval was interrupted. The reviewer who started it must finish it from the source calibration.",
        }[lot.approval];
        return (_jsxs(_Fragment, { children: [_jsxs("header", { className: "failure-heading", children: [_jsxs("h1", { children: ["Lot ", lot.lotId] }), _jsxs("p", { className: "consequence", children: ["Jira status ", lot.status, ".", " ", lot.held
                                    ? "Hold recorded."
                                    : lot.approval === "repair"
                                        ? "Jira hold marker needs repair."
                                        : "No hold recorded."] }), lot.fictionalHolder && (_jsx("p", { children: "Held by the fictional sample technician." })), _jsx("p", { children: approval }), lot.changes.length > 0 && (_jsx("ul", { children: lot.changes.map((change) => (_jsx("li", { children: change }, change))) })), _jsx("p", { className: "muted", children: protectionText(data.protection) }), source && _jsxs("p", { children: ["Hold source ", source.calibrationId, "."] })] }), lot.sources.length === 0 && (_jsxs("p", { children: ["No readings require review under the saved policy,", " ", ONSETS[data.settings.policy], "."] })), lot.sources.map((entry) => (_jsxs("section", { "aria-label": `Source calibration ${entry.calibrationId}`, children: [_jsx("h2", { children: entry.calibrationId }), _jsxs("p", { children: [entry.readings.length, " readings require review under the saved policy, ", ONSETS[data.settings.policy], "."] }), _jsx("p", { children: entry.approvedSource && lot.approval === "current"
                                ? "Current approval covers this source."
                                : entry.readings.length
                                    ? "This source requires current hold and approval review before release."
                                    : "No readings require review from this source. Review the recorded hold before release." }), _jsxs("button", { type: "button", className: "text-button", disabled: busy, onClick: () => openIssue(entry.issueKey), children: ["Open source calibration ", entry.issueKey] }), entry.readings.length > 0 && (_jsxs("table", { className: "lots-table", children: [_jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Reading" }), _jsx("th", { scope: "col", children: "Timestamp" }), _jsx("th", { scope: "col", children: "Instrument" }), _jsx("th", { scope: "col", children: "Recorded value" }), _jsx("th", { scope: "col", children: "Saved verdict" })] }) }), _jsx("tbody", { children: entry.readings.map((row) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: row.measurementId }), _jsx("td", { "data-label": "Timestamp", children: date(row.at) }), _jsx("td", { "data-label": "Instrument", children: row.instrumentId }), _jsxs("td", { "data-label": "Recorded value", children: [number(row.value), " ", row.unit] }), _jsx("td", { "data-label": "Saved verdict", className: classes[row.overall], children: row.overall })] }, row.measurementId))) })] }))] }, entry.issueId)))] }));
    }
    if (!data.report)
        return (_jsxs(_Fragment, { children: [_jsxs("div", { className: "empty", children: [_jsx("h1", { children: "No failed calibration on this item" }), _jsx("p", { children: "Open a Calibration item marked failed in the configured lab." })] }), looseFeedback, historicalNotices, _jsx(StoredEvidenceList, { evidence: evidenceHistory?.evidence ?? data.evidence, loadEvidence: loadEvidence, history: evidenceHistory && {
                        incomplete: !evidenceHistory.evidence,
                        controls: evidenceHistory.controls,
                    } })] }));
    return (_jsxs(_Fragment, { children: [_jsx(LookBack, { report: data.report, lab: data.lab, records: data.records, heading: "h1", openIssue: openIssue, protection: data.protection, investigation: investigation, onset: data.containment && onOnset
                    ? {
                        proposal: data.containment.onset?.proposal,
                        pending: data.containment.onset?.pending,
                        busy,
                        propose: (candidate) => onOnset("proposeOnset", { issueKey: candidate.issueKey }),
                        approve: (generation) => onOnset("approveOnset", { generation }),
                    }
                    : undefined, disposition: (lotId) => {
                    const state = data.containment?.holds.find((entry) => entry.lotId === lotId);
                    const clearedDraft = state?.obsoleteNotice?.mayWithdraw || state?.obsoleteNotice?.resumeRevision ||
                        (!state?.noticeIssueId && state?.withdrawals?.length &&
                            !data.report.customers.some((group) => group.lots.includes(lotId)));
                    return (_jsxs(_Fragment, { children: [state?.gate && (_jsx("p", { className: "gate", "data-gate": state.gate, children: GATE_TEXT[state.gate] })), state?.held && (_jsx("p", { children: state.approved
                                    ? "Held · second-person approval recorded"
                                    : state.gate === "stale"
                                        ? "Held · older evidence, a new hold is needed"
                                        : state.gate === "repair"
                                            ? "Held · hold needs repair"
                                            : "Held · awaiting second-person approval" })), state?.fictionalHolder && (_jsxs("p", { className: "muted fixture-note", children: ["This hold was placed by the fictional sample technician (a fixture, not a real person).", " ", state.approved
                                        ? "A different person approved it."
                                        : state.gate === "awaiting-approval" || !state.gate
                                            ? "A different person approves it; on sample data working alone, that is you."
                                            : "", " ", "It is a walkthrough, not a real quality decision."] })), _jsxs("div", { className: "actions", children: [_jsx("button", { type: "button", "aria-label": `${state?.held ? "Repair hold on" : "Hold"} lot ${lotId}`, disabled: !onContainment || !state, "aria-disabled": actionsBlocked || !onContainment || !state, onClick: () => {
                                            if (!actionsBlocked)
                                                onContainment?.("holdLot", lotId);
                                        }, children: state?.held ? "Repair hold" : "Hold" }), !clearedDraft && _jsx("button", { type: "button", "aria-label": `Draft notice for lot ${lotId}`, disabled: !onContainment || !state, "aria-disabled": actionsBlocked || !onContainment || !state, onClick: () => {
                                            if (!actionsBlocked)
                                                onContainment?.("draftNotice", lotId);
                                        }, children: "Draft notice" }), state?.held && (_jsx("button", { type: "button", "aria-label": `Approve release for lot ${lotId}`, disabled: !onContainment || (!state.maySign && !state.approved), "aria-disabled": actionsBlocked || !onContainment || !state.maySign, "aria-describedby": !state.maySign && !state.approved && state.reason
                                            ? `${reasonId}-${lotId}`
                                            : undefined, onClick: () => {
                                            if (!actionsBlocked && state.maySign)
                                                onContainment?.("signRelease", lotId);
                                        }, children: "Approve release" })), state?.noticeIssueKey && (_jsxs("button", { type: "button", className: "text-button", disabled: busy, onClick: () => openIssue(state.noticeIssueKey), children: ["Open draft ", state.noticeIssueKey] })), state && noticeHistory(state)] }), state?.held &&
                                !state.maySign &&
                                !state.approved &&
                                state.reason && (_jsx("p", { className: "muted gate-reason", id: `${reasonId}-${lotId}`, children: state.reason })), containmentFeedback?.lotId === lotId && containmentFeedback.content] }));
                }, lotsNote: _jsxs("p", { className: "muted", children: ["Holds and notices use the saved policy, ", ONSETS[data.report.policy], ". A flagged lot needs a hold and a different person's approval of the current evidence before release. The approval records who checked the evidence in Jira; the app does not make the quality decision. Notices are drafts for a human to send."] }) }), looseFeedback, historicalNotices, _jsx(StoredEvidenceList, { evidence: evidenceHistory?.evidence ?? data.evidence, currentHash: data.report.hash, loadEvidence: loadEvidence, history: evidenceHistory && {
                    incomplete: !evidenceHistory.evidence,
                    controls: evidenceHistory.controls,
                } }), _jsx(ImpactRecord, { report: data.report, lab: data.lab, holds: data.containment?.holds ?? [], protection: data.protection, evidence: data.evidence, loadEvidence: loadEvidence, evidencePages: data.evidenceCursor && evidenceHistory ? {
                    cursor: data.evidenceCursor,
                    loadAll: evidenceHistory.loadAll,
                } : undefined, attach: attachRecord, snapshotEpoch: investigation?.snapshotEpoch, busy: busy, ...impact, 
                // Without a fresh containment read the record cannot be exported.
                blocked: Boolean(impact?.blocked) || !data.containment })] }));
}
