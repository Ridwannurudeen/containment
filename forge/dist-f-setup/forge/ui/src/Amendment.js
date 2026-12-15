import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useId, useRef, useState } from "react";
import { decimalSumText } from "../../../shared/decimal.js";
import { SAMPLES } from "../../../shared/sample-lab.js";
import { correctedValue, number, ONSETS } from "./Panel.js";
/** Mirrors MATERIALITY in forge/src/amend.ts; a test keeps the two identical. */
export const MATERIALITY = "the gate binds approval to evidence identity; it does not judge materiality";
const range = (values, format = number) => format(values[0]) === format(values[1])
    ? format(values[0])
    : `${format(values[0])} to ${format(values[1])}`;
const significant = (values) => {
    const format = (value) => value.toLocaleString("en-GB", { maximumSignificantDigits: 2 });
    return format(values[0]) === format(values[1])
        ? format(values[0])
        : `${format(values[0])} to ${format(values[1])}`;
};
const outcome = (side) => side ? side.result.overall : "outside the look-back";
const reading = (value) => Math.abs(value) >= 1e15 || (value !== 0 && Math.abs(value) < 1e-6)
    ? String(value)
    : value.toLocaleString("en-GB", { maximumSignificantDigits: 21 });
function Arithmetic({ saved, proposed, policy, }) {
    const row = proposed ?? saved;
    const cells = [
        ["Recorded v", (result) => `${reading(result.value)} ${result.unit}`],
        ["Timestamp", (result) => result.at],
        [
            "Calibration path",
            (result) => result.paths.map((path) => path.join(" → ")).join("; "),
        ],
        [
            "Correction −b",
            (result) => {
                const model = result.models[policy];
                const correction = range([-model.bias[1], -model.bias[0]], String);
                return `${model.arithmetic === "approximate" ? "≈" : ""}${correction}`;
            },
        ],
        ["Corrected v − b", (result) => correctedValue(result, result.models[policy])],
        [
            "Acceptance limits",
            (result) => {
                const band = result.decisionRule.kind === "guarded"
                    ? result.decisionRule.guardBand : 0;
                return `${decimalSumText(result.lower, band)} to ${decimalSumText(result.upper, -band)}`;
            },
        ],
        [
            "Failure limits",
            (result) => {
                const band = result.decisionRule.kind === "guarded"
                    ? result.decisionRule.guardBand : 0;
                return `${decimalSumText(result.lower, -band)} to ${decimalSumText(result.upper, band)}`;
            },
        ],
        ["U′", (result) => significant(result.models[policy].U)],
        ["Coverage interval", (result) => range(result.models[policy].interval)],
        [`Verdict, ${ONSETS[policy]}`, (result) => result.models[policy].verdict],
        ["Outcome", (result) => result.overall],
    ];
    return (_jsxs(_Fragment, { children: [_jsx("p", { className: "formula", children: "Correction = \u2212b; corrected = v \u2212 b; U\u2032 = k \u221A((U/k)\u00B2 + u\u1D66\u00B2)." }), _jsxs("table", { className: "amendment-table", children: [_jsxs("caption", { children: ["Engine arithmetic in ", row.unit, " under the saved policy,", " ", ONSETS[policy], "; U\u2032 to 2 significant figures."] }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Step" }), _jsx("th", { scope: "col", children: "Saved evidence" }), _jsx("th", { scope: "col", children: "Proposed evidence" })] }) }), _jsx("tbody", { children: cells.map(([label, cell]) => {
                            const before = saved ? cell(saved) : "Outside the look-back";
                            const after = proposed ? cell(proposed) : "Outside the look-back";
                            return (_jsxs("tr", { className: before !== after ? "amend-changed" : undefined, children: [_jsx("th", { scope: "row", children: label }), _jsx("td", { "data-label": "Saved evidence", children: before }), _jsx("td", { "data-label": "Proposed evidence", children: after })] }, label));
                        }) })] })] }));
}
function Detail({ entry, policy, incomplete, }) {
    const { unit, lower, upper, U, k, decisionRule } = entry.recorded;
    return (_jsxs("div", { className: "amend-detail", children: [_jsx("h4", { children: entry.id }), _jsxs("dl", { className: "measurement-facts", children: [_jsxs("div", { children: [_jsx("dt", { children: "Original reading" }), _jsx("dd", { children: entry.original
                                    ? `${reading(entry.original.value)} ${unit} at ${entry.original.at}`
                                    : "New measurement" })] }), _jsxs("div", { children: [_jsx("dt", { children: "Corrected reading" }), _jsxs("dd", { children: [reading(entry.corrected.value), " ", unit, " at ", entry.corrected.at] })] }), _jsxs("div", { children: [_jsx("dt", { children: "Instrument" }), _jsx("dd", { children: entry.instrumentId })] }), _jsxs("div", { children: [_jsx("dt", { children: "Lot" }), _jsx("dd", { children: entry.lot })] })] }), _jsxs("dl", { className: "measurement-facts", children: [_jsxs("div", { children: [_jsx("dt", { children: "Specification" }), _jsxs("dd", { children: [String(lower), " to ", String(upper), " ", unit] })] }), _jsxs("div", { children: [_jsx("dt", { children: "Measurement U" }), _jsxs("dd", { children: [number(U), " ", unit, ", k = ", number(k)] })] }), _jsxs("div", { children: [_jsx("dt", { children: "Agreed rule" }), _jsx("dd", { children: decisionRule.kind === "guarded"
                                    ? `Guarded, band ${String(decisionRule.guardBand)} ${unit}`
                                    : "Simple acceptance" })] })] }), entry.results.length === 0 ? (_jsx("p", { className: "muted", children: incomplete
                    ? "No result for this measurement in the computed look-backs."
                    : "Outside every failed look-back. Calibration path and arithmetic do not apply." })) : (entry.results.map((result) => (_jsxs("section", { children: [_jsxs("h5", { children: ["Failed calibration ", result.failureId] }), _jsx(Arithmetic, { saved: result.saved?.result, proposed: result.proposed?.result, policy: policy })] }, result.failureId))))] }));
}
function Consequences({ caption, rows, }) {
    return (_jsxs("table", { className: "amendment-table", children: [_jsx("caption", { children: caption }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Consequence" }), _jsx("th", { scope: "col", children: "Saved evidence" }), _jsx("th", { scope: "col", children: "Proposed evidence" })] }) }), _jsx("tbody", { children: rows.map((row) => (_jsxs("tr", { className: row.changed ? "amend-changed" : undefined, children: [_jsx("th", { scope: "row", children: row.label }), _jsx("td", { "data-label": "Saved evidence", children: row.saved }), _jsx("td", { "data-label": "Proposed evidence", children: row.proposed })] }, row.label))) })] }));
}
/** Saved evidence against proposed evidence, before anything is saved. */
export function Amendment({ comparison }) {
    const id = useId();
    const [selected, setSelected] = useState();
    const { policy, changed, exchanged } = comparison;
    const readings = exchanged ?? changed;
    const challengeFailure = SAMPLES["mass-v3"].failureId;
    const incomplete = comparison.failures.some((failure) => "error" in failure);
    const comparators = comparison.failures.flatMap((failure) => "rows" in failure &&
        failure.comparator &&
        failure.comparatorProposed &&
        (!exchanged || failure.failureId === challengeFailure)
        ? [
            {
                key: `comparator:${failure.failureId}`,
                entry: {
                    id: failure.comparator.measurementId,
                    instrumentId: failure.comparator.instrumentId,
                    lot: failure.comparator.lot,
                    recorded: failure.comparator,
                    original: {
                        value: failure.comparator.value,
                        at: failure.comparator.at,
                    },
                    corrected: {
                        value: failure.comparatorProposed.value,
                        at: failure.comparatorProposed.at,
                    },
                    results: [
                        {
                            failureId: failure.failureId,
                            saved: { result: failure.comparator, flagged: false },
                            proposed: {
                                result: failure.comparatorProposed,
                                flagged: false,
                            },
                        },
                    ],
                },
                unchanged: failure.unchanged,
            },
        ]
        : []);
    const chosen = readings.find((entry) => `changed:${entry.id}` === selected) ??
        comparators.find((entry) => entry.key === selected)?.entry;
    const readingDetails = (readings.length > 0 || comparators.length > 0) && (_jsxs(_Fragment, { children: [_jsx("h4", { children: exchanged ? "Exchanged readings" : "Changed measurements" }), _jsxs("ul", { className: "amend-list", children: [readings.map((entry) => {
                        const first = exchanged
                            ? entry.results.find(({ failureId }) => failureId === challengeFailure)
                            : entry.results[0];
                        return (_jsx("li", { children: _jsxs("button", { type: "button", "aria-controls": `${id}-detail`, "aria-pressed": selected === `changed:${entry.id}`, onClick: () => setSelected(`changed:${entry.id}`), children: [_jsx("strong", { children: entry.id }), " \u00B7 Lot ", entry.lot, " \u00B7", " ", entry.original ? reading(entry.original.value) : "new", " \u2192", " ", reading(entry.corrected.value), first &&
                                        ` · ${outcome(first.saved)} → ${outcome(first.proposed)}`, exchanged &&
                                        first?.proposed &&
                                        ` · Corrected result ${correctedValue(first.proposed.result, first.proposed.result.models[policy])} ${entry.recorded.unit}`, first?.saved &&
                                        first.proposed &&
                                        first.saved.result.overall ===
                                            first.proposed.result.overall &&
                                        first.saved.flagged !== first.proposed.flagged &&
                                        (first.proposed.flagged
                                            ? " · Now needs review"
                                            : " · Review flag cleared")] }) }, entry.id));
                    }), comparators.map(({ key, entry, unchanged }) => (_jsxs("li", { className: "amend-comparator", children: [_jsxs("button", { type: "button", "aria-controls": `${id}-detail`, "aria-pressed": selected === key, onClick: () => setSelected(key), children: ["Unchanged comparator: ", _jsx("strong", { children: entry.id }), " \u00B7 Lot", " ", entry.lot, " \u00B7 ", reading(entry.corrected.value), " \u00B7", " ", entry.results[0].proposed.result.overall] }), _jsxs("span", { className: "muted", children: [" ", "Same result in both; ", unchanged - 1, " other in-scope measurements are unchanged too."] })] }, key)))] }), _jsx("div", { id: `${id}-detail`, "aria-live": "polite", children: chosen && (_jsx(Detail, { entry: chosen, policy: policy, incomplete: incomplete })) })] }));
    return (_jsxs("section", { className: "amendment", "aria-labelledby": `${id}-title`, children: [_jsx("h3", { id: `${id}-title`, children: "Saved evidence vs Proposed evidence" }), _jsxs("p", { className: "muted", children: [exchanged
                        ? "Read-only exchange preview."
                        : "Preview only: nothing is saved until you import.", " ", "Saved policy, ", ONSETS[policy], ". ", changed.length, " changed measurements", comparison.identical > 0 &&
                        `; ${comparison.identical} rows match the saved evidence and change nothing`, "."] }), exchanged && readingDetails, comparison.failures.map((failure) => (_jsx("div", { className: "amend-failure", children: "error" in failure ? (_jsxs("p", { className: "problem", role: "alert", children: ["The saved look-back for ", failure.failureId, " cannot be computed:", " ", failure.error] })) : (_jsxs(_Fragment, { children: [_jsx(Consequences, { caption: `Consequences for ${failure.failureId}`, rows: failure.rows }), _jsx("p", { className: "amend-verdict", children: changed.length === 0
                                ? exchanged
                                    ? "Both readings have the same recorded value."
                                    : "The proposal matches the saved evidence; importing it changes nothing."
                                : failure.consequence
                                    ? failure.rows.some((row) => row.kind === "outcome" && row.changed)
                                        ? "This correction changes the consequences marked above."
                                        : "Individual measurement outcomes or review flags change."
                                    : "No consequence: the totals, lot counts and shipped customers needing review are unchanged." }), failure.renewal && (_jsxs("p", { className: "amend-verdict", children: [exchanged
                                    ? "If these values were imported, an approval bound to the saved evidence would require renewed review"
                                    : "An approval bound to the saved evidence requires renewed review after import", ": ", MATERIALITY, "."] })), failure.review && (_jsxs("details", { children: [_jsx("summary", { children: "Flagged measurement IDs" }), _jsxs("dl", { className: "measurement-facts", children: [_jsxs("div", { children: [_jsx("dt", { children: "Saved evidence" }), _jsx("dd", { children: failure.review.saved.join(", ") || "None" })] }), _jsxs("div", { children: [_jsx("dt", { children: "Proposed evidence" }), _jsx("dd", { children: failure.review.proposed.join(", ") || "None" })] })] })] })), failure.alsoChanged.length > 0 && (_jsxs("p", { className: "problem", children: ["Results also moved for measurements not in the", " ", exchanged ? "exchange" : "import", ":", " ", failure.alsoChanged.join(", "), "."] }))] })) }, failure.failureId))), comparison.unmatchedApprovals.length > 0 && (_jsx(Consequences, { caption: "Approval status without a current failed look-back", rows: comparison.unmatchedApprovals })), !exchanged && readingDetails] }));
}
const CHALLENGE_READING = "GP-BAL01-03";
const PRESETS = ["18", "14", "20"];
export function ExchangeChallenge({ results, client, revision, busy, }) {
    const id = useId();
    const [first, setFirst] = useState("");
    const [second, setSecond] = useState("");
    const [state, setState] = useState();
    const sequence = useRef(0);
    const readings = results.filter((row) => row.instrumentId === "BAL-01");
    const lots = new Map(readings.map((row) => [row.measurementId, row.lot]));
    const partners = readings.filter((row) => row.lot !== lots.get(first));
    if (new Set(lots.values()).size < 2)
        return null;
    function choose(left, right) {
        ++sequence.current;
        setFirst(left);
        setSecond(right);
        setState(undefined);
    }
    async function preview(left, right) {
        setFirst(left);
        setSecond(right);
        const request = ++sequence.current;
        setState({ kind: "pending" });
        try {
            const comparison = await client.request("previewAmendment", {
                revision,
                exchange: [left, right],
            });
            if (request !== sequence.current)
                return;
            if (comparison.revision !== revision)
                throw new Error("The lab changed. Reload before previewing the exchange.");
            setState({ kind: "ready", comparison });
        }
        catch (problem) {
            if (request === sequence.current)
                setState({
                    kind: "error",
                    message: problem instanceof Error
                        ? problem.message
                        : "The exchange could not be previewed. Try again.",
                });
        }
    }
    const options = (rows) => rows.map(({ measurementId, lot }) => (_jsxs("option", { value: measurementId, children: [measurementId, " \u00B7 ", lot] }, measurementId)));
    return (_jsxs("section", { className: "amendment", "aria-labelledby": id, children: [_jsx("h2", { id: id, children: "Preview a reading exchange" }), _jsx("p", { className: "muted", children: "Explore two BAL-01 readings from different lots in a read-only preview." }), _jsxs("fieldset", { disabled: busy, children: [_jsx("legend", { className: "sr-only", children: "BAL-01 readings" }), _jsx("div", { className: "actions", children: PRESETS.map((suffix) => {
                            const partner = `GP-BAL01-${suffix}`;
                            return lots.has(CHALLENGE_READING) &&
                                lots.has(partner) &&
                                lots.get(CHALLENGE_READING) !== lots.get(partner) ? (_jsxs("button", { type: "button", onClick: () => void preview(CHALLENGE_READING, partner), children: ["Preview 03 \u2194 ", suffix] }, partner)) : null;
                        }) }), _jsxs("label", { children: ["First reading", _jsxs("select", { value: first, onChange: (event) => {
                                    const left = event.target.value;
                                    choose(left, left && lots.get(left) !== lots.get(second) ? second : "");
                                }, children: [_jsx("option", { value: "", children: "Choose a reading" }), options(readings)] })] }), _jsxs("label", { children: ["Second reading", _jsxs("select", { disabled: !first, value: second, onChange: (event) => choose(first, event.target.value), children: [_jsx("option", { value: "", children: "Choose a reading from another lot" }), options(partners)] })] }), _jsx("button", { type: "button", disabled: !first || !second, onClick: () => void preview(first, second), children: "Preview exchange" })] }), _jsxs("div", { role: "status", children: [state?.kind === "pending" && (_jsx("p", { className: "muted", children: "Comparing with the saved evidence\u2026" })), state?.kind === "ready" && (_jsx("p", { className: "sr-only", children: "Exchange preview ready." }))] }), state?.kind === "error" && (_jsx("p", { className: "problem", role: "alert", children: state.message })), state?.kind === "ready" && (_jsx(Amendment, { comparison: state.comparison }, sequence.current))] }));
}
