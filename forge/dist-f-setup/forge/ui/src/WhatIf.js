import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useId, useRef, useState, } from "react";
import { parseWhatIf } from "../../src/records.js";
import { linkedIssueIds } from "./graph.js";
import { MODELS, number, ONSETS } from "./Panel.js";
export function useInvestigation(config, standardIssueId) {
    const [context, setContext] = useState();
    const [contextError, setContextError] = useState("");
    const [graph, setGraph] = useState();
    const [preview, setPreview] = useState();
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const sequence = useRef(0);
    const active = useRef(true);
    useLayoutEffect(() => {
        active.current = true;
        sequence.current++;
        setPreview(undefined);
        setLoading(false);
        setError("");
        return () => {
            active.current = false;
            sequence.current++;
        };
    }, [
        config?.client,
        config?.issueId,
        config?.revision,
        config?.snapshotEpoch,
    ]);
    useEffect(() => {
        let cancelled = false;
        let merged = false;
        setContext(undefined);
        setContextError("");
        setGraph(undefined);
        if (config) {
            const payload = config.issueId ? { issueId: config.issueId } : undefined;
            void config.client
                .request("onsetCandidates", payload)
                .then((value) => {
                if (!cancelled && !merged)
                    setContext(value);
            })
                .catch((problem) => {
                if (!cancelled && !merged)
                    setContextError(problem instanceof Error
                        ? problem.message
                        : "Context could not be loaded. Retry context.");
            });
            const teamworkGraph = config.client.graph;
            if (teamworkGraph && standardIssueId)
                void linkedIssueIds(teamworkGraph, standardIssueId).then(async (graphIssueIds) => {
                    let value;
                    try {
                        value = graphIssueIds.length
                            ? await config.client.request("onsetCandidates", {
                                ...payload,
                                graphIssueIds,
                            })
                            : undefined;
                    }
                    catch {
                        if (!cancelled)
                            setGraph("unchecked");
                        return;
                    }
                    if (cancelled)
                        return;
                    if (value) {
                        merged = true;
                        setContext(value);
                        setContextError("");
                    }
                    setGraph("read");
                }, () => {
                    if (!cancelled)
                        setGraph("unavailable");
                });
        }
        return () => {
            cancelled = true;
        };
    }, [
        config?.client,
        config?.issueId,
        config?.revision,
        config?.snapshotEpoch,
        standardIssueId,
        refresh,
    ]);
    function clear() {
        sequence.current++;
        setPreview(undefined);
        setError("");
        setLoading(false);
    }
    async function run(input, citation) {
        if (!config || config.busy)
            return;
        const request = ++sequence.current;
        setPreview(undefined);
        setError("");
        setLoading(true);
        try {
            const checked = parseWhatIf(input);
            const value = await config.client.request("whatIf", {
                ...(config.issueId ? { issueId: config.issueId } : {}),
                revision: config.revision,
                ...checked,
            });
            if (active.current && request === sequence.current)
                setPreview({ ...value, input: checked, citation });
        }
        catch (problem) {
            if (active.current && request === sequence.current)
                setError(problem instanceof Error
                    ? problem.message
                    : "The preview could not be computed. Check the inputs and retry.");
        }
        finally {
            if (active.current && request === sequence.current)
                setLoading(false);
        }
    }
    return {
        context,
        contextError,
        graph,
        preview,
        error,
        loading,
        run,
        clear,
        retry: () => setRefresh((value) => value + 1),
    };
}
export function WhatIf({ state, config, report, lab, openIssue, }) {
    const id = useId();
    const [open, setOpen] = useState(false);
    const [includeCheck, setIncludeCheck] = useState(false);
    const [instrumentId, setInstrumentId] = useState(report.failure.instrumentId);
    const [formError, setFormError] = useState("");
    const [acceptError, setAcceptError] = useState("");
    const [accepting, setAccepting] = useState(false);
    const [acceptStable, setAcceptStable] = useState(false);
    const [previewStable, setPreviewStable] = useState(false);
    const trigger = useRef(null);
    const drawer = useRef(null);
    const savedStable = report.stableChecks !== undefined;
    const instrument = lab.instruments.find((entry) => entry.id === instrumentId);
    const disabled = config.busy || accepting;
    useEffect(() => {
        if (open)
            drawer.current?.focus();
    }, [open]);
    function close() {
        setOpen(false);
        trigger.current?.focus();
    }
    function numeric(form, name) {
        const raw = String(form.get(name) ?? "").trim();
        if (!raw)
            throw new Error(`Enter ${name}.`);
        const value = Number(raw);
        if (!Number.isFinite(value))
            throw new Error(`Enter a finite ${name}.`);
        return value;
    }
    function submit(event) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setFormError("");
        try {
            const error = String(form.get("error") ?? "").trim();
            const onset = String(form.get("pinnedOnset") ?? "").trim();
            const point = String(form.get("point") ?? "").trim();
            const input = parseWhatIf({
                ...(error ? { error: numeric(form, "error") } : {}),
                ...(onset ? { pinnedOnset: onset } : {}),
                ...(includeCheck
                    ? {
                        check: {
                            id: "what-if-check",
                            instrumentId,
                            referenceId: form.get("referenceId"),
                            at: form.get("at"),
                            value: numeric(form, "value"),
                            U: numeric(form, "U"),
                            k: numeric(form, "k"),
                            lower: numeric(form, "lower"),
                            upper: numeric(form, "upper"),
                            ...(point ? { point: numeric(form, "point") } : {}),
                        },
                    }
                    : {}),
                ...(savedStable || previewStable
                    ? { checkStability: "since-calibration" }
                    : {}),
            });
            void state.run(input);
        }
        catch (problem) {
            state.clear();
            setFormError(problem instanceof Error
                ? problem.message
                : "Check the preview fields.");
        }
    }
    async function accept(proposal) {
        if (disabled || !config.canAccept)
            return;
        setAccepting(true);
        setAcceptError("");
        state.clear();
        try {
            await config.onAccept(proposal, savedStable || acceptStable ? "since-calibration" : undefined);
        }
        catch (problem) {
            setAcceptError(problem instanceof Error
                ? problem.message
                : "The check could not be accepted. Refresh and retry.");
        }
        finally {
            setAccepting(false);
        }
    }
    const rankings = state.preview?.ranking ?? [];
    return (_jsxs(_Fragment, { children: [_jsxs("div", { className: "actions investigation-actions", children: [_jsx("button", { type: "button", ref: trigger, "aria-expanded": open, "aria-controls": `${id}-drawer`, onClick: () => (open ? close() : setOpen(true)), onKeyDown: (event) => {
                            if (open && event.key === "Escape") {
                                event.stopPropagation();
                                close();
                            }
                        }, children: "What-if" }), state.preview && (_jsx("button", { type: "button", onClick: state.clear, children: "Clear preview" }))] }), state.contextError && (_jsxs("div", { className: "problem", role: "alert", children: [_jsx("p", { children: state.contextError }), _jsx("button", { type: "button", onClick: state.retry, children: "Retry context" })] })), !state.context && !state.contextError && (_jsx("p", { className: "muted", "aria-live": "polite", children: "Loading linked context and proposed checks\u2026" })), _jsx("p", { className: "muted", children: "Screening guidance. An independent check reference is assumed stable and unaffected by the fault; its identity alone does not establish this. Check errors and U already include the reference correction and uncertainty." }), savedStable && (_jsx("p", { className: "muted", children: "The saved assessment assumes check stability since calibration. This preview retains that assumption; it cannot remove it." })), open && (_jsxs("aside", { className: "whatif-drawer", id: `${id}-drawer`, role: "region", "aria-label": "What-if \u2014 not saved", ref: drawer, tabIndex: -1, onKeyDown: (event) => {
                    if (event.key === "Escape") {
                        event.stopPropagation();
                        close();
                    }
                }, children: [_jsxs("div", { className: "toolbar", children: [_jsx("h2", { children: "What-if \u2014 not saved" }), _jsx("button", { type: "button", onClick: close, children: "Close what-if" })] }), _jsx("p", { children: "Preview changes to the evidence. This drawer saves nothing and does not change holds, notices or the saved policy." }), _jsx("form", { onSubmit: submit, onChange: () => {
                            state.clear();
                            setFormError("");
                        }, children: _jsxs("fieldset", { className: "editor-fields", disabled: disabled, children: [_jsxs("label", { children: ["As-found error", _jsx("input", { name: "error", type: "number", step: "any", min: -1e12, max: 1e12, placeholder: String(report.failure.asFound) })] }), _jsxs("label", { children: ["Pinned onset (ISO timestamp, optional)", _jsx("input", { name: "pinnedOnset", defaultValue: state.preview?.input.pinnedOnset ?? "" })] }), _jsxs("label", { className: "check-field field-note", children: [_jsx("input", { type: "checkbox", checked: includeCheck, onChange: (event) => setIncludeCheck(event.target.checked) }), "Preview a check"] }), includeCheck && (_jsxs(_Fragment, { children: [_jsxs("label", { children: ["Instrument", _jsx("select", { name: "instrumentId", value: instrumentId, onChange: (event) => setInstrumentId(event.target.value), children: lab.instruments.map((entry) => (_jsxs("option", { value: entry.id, children: [entry.id, " (", entry.unit, ")"] }, entry.id))) })] }), _jsxs("label", { children: ["Reference", _jsx("input", { name: "referenceId", required: true, maxLength: 128 })] }), _jsxs("label", { children: ["Check timestamp (ISO)", _jsx("input", { name: "at", required: true })] }), [
                                            ["value", "Check error"],
                                            ["U", "Check U"],
                                            ["k", "Coverage factor k"],
                                            ["lower", "Lower check limit"],
                                            ["upper", "Upper check limit"],
                                            ["point", "Comparison point (optional)"],
                                        ].map(([name, label]) => (_jsxs("label", { children: [label, _jsx("input", { name: name, type: "number", step: "any", required: name !== "point", min: name === "U"
                                                        ? 0
                                                        : name === "k" || name === "point"
                                                            ? 1e-12
                                                            : -1e12, max: 1e12 })] }, name))), _jsxs("p", { className: "field-note", children: ["Error, U, limits and comparison point are in", " ", instrument.unit, "; k is dimensionless. Enter the resolved error and U, including the reference contribution."] })] })), _jsxs("label", { className: "check-field field-note", children: [_jsx("input", { type: "checkbox", checked: savedStable || previewStable, disabled: savedStable, onChange: (event) => setPreviewStable(event.target.checked) }), "Assume the checked instrument was stable since calibration"] }), _jsx("p", { className: "field-note", children: "This projects the check backward within its calibration interval. A reading alone does not establish that stability." }), _jsx("button", { type: "submit", disabled: state.loading, children: "Preview" })] }) }), formError && (_jsx("p", { role: "alert", className: "problem", children: formError }))] })), state.loading && (_jsx("p", { "aria-live": "polite", children: "Computing preview \u2014 not saved\u2026" })), state.error && (_jsx("p", { className: "problem", role: "alert", children: state.error })), state.preview && (_jsxs("div", { className: "preview-summary", "aria-live": "polite", children: [_jsx("h2", { children: "Preview \u2014 not saved" }), _jsxs("p", { children: ["Applied as-found error:", " ", number(state.preview.report.failure.asFound), " ", lab.instruments.find((entry) => entry.id === report.failure.instrumentId).unit, ". Applied onset: ", state.preview.report.pinnedOnset ?? "Unpinned", "."] }), state.preview.input.check ? (_jsxs("p", { children: ["Applied check: ", state.preview.input.check.instrumentId, ", reference", " ", state.preview.input.check.referenceId ?? "not recorded", ",", " ", state.preview.input.check.at, "; error", " ", number(state.preview.input.check.value), " \u00B1", " ", number(state.preview.input.check.U), ", k =", " ", number(state.preview.input.check.k ?? 2), "; limits", " ", number(state.preview.input.check.lower), " to", " ", number(state.preview.input.check.upper), state.preview.input.check.point === undefined
                                ? "; comparison point not recorded"
                                : `; comparison point ${number(state.preview.input.check.point)}`, ". Units:", " ", lab.instruments.find((entry) => entry.id === state.preview.input.check.instrumentId)?.unit ?? "not in displayed notebook; refresh", "."] })) : (_jsx("p", { children: "No additional check is applied in this preview." })), state.preview.citation ? (_jsxs("p", { children: ["Onset pinned to", " ", _jsx("button", { type: "button", className: "text-button", onClick: () => openIssue(state.preview.citation.issueKey), "aria-label": `Open pinned context ${state.preview.citation.issueKey}`, children: state.preview.citation.issueKey }), " ", "for this preview: ", state.preview.citation.summary, ".", " ", state.preview.citation.date, " (", state.preview.citation.dateSource, ")."] })) : (state.preview.report.pinnedOnset && (_jsxs("p", { children: ["Onset pinned for this preview:", " ", state.preview.report.pinnedOnset, ". No linked item is cited."] }))), _jsxs("p", { children: [Object.entries(state.preview.report.counts)
                                .map(([verdict, count]) => `${count} ${verdict}`)
                                .join(", "), ". Policy: ", ONSETS[state.preview.report.policy], "."] }), _jsxs("details", { children: [_jsx("summary", { children: "Preview evidence and assumptions" }), _jsx("ul", { children: state.preview.report.assumptions.map((value, index) => (_jsx("li", { children: value }, index))) }), _jsxs("p", { className: "hash", children: ["Preview evidence hash: ", state.preview.report.hash] })] })] })), _jsxs("section", { "aria-labelledby": `${id}-ranking`, children: [_jsx("h2", { id: `${id}-ranking`, children: "What each check would settle" }), rankings.length ? (rankings.map((ranking) => (_jsxs("div", { children: [_jsxs("h3", { children: [ranking.check.instrumentId, ": ", ranking.check.at] }), _jsxs("p", { children: ["Conditional on this reading and the preview assumptions.", " ", ranking.checkStability === "since-calibration"
                                        ? "Check stability since calibration is assumed."
                                        : "No new backward stability assumption."] }), _jsxs("table", { className: "ranking-table", children: [_jsx("caption", { children: "Previously indeterminate rows, counted separately for each assessment" }), _jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: "Assessment" }), _jsx("th", { scope: "col", children: "Conform" }), _jsx("th", { scope: "col", children: "Fail" }), _jsx("th", { scope: "col", children: "Remain unresolved" })] }) }), _jsx("tbody", { children: [
                                            ["Overall", ranking.overall],
                                            ...MODELS.map((model) => [ONSETS[model], ranking.models[model]]),
                                        ].map(([label, counts]) => (_jsxs("tr", { children: [_jsx("th", { scope: "row", children: String(label) }), _jsx("td", { "data-label": "Conform", children: typeof counts !== "string" && counts.conforms }), _jsx("td", { "data-label": "Fail", children: typeof counts !== "string" && counts.fails }), _jsx("td", { "data-label": "Remain unresolved", children: typeof counts !== "string" && counts.remaining })] }, String(label)))) })] }), _jsxs("p", { children: ["All previously flagged rows: ", ranking.reviewed.conforms, " still conform, ", ranking.reviewed.fails, " now fail,", " ", ranking.reviewed.remaining, " remain unresolved. These counts include existing failures."] })] }, ranking.check.id)))) : (_jsx("p", { className: "muted", children: "Preview a proposed check or enter a hypothetical reading in What-if to see its conditional row counts." }))] }), _jsxs("section", { "aria-labelledby": `${id}-proposals`, children: [_jsx("h2", { id: `${id}-proposals`, children: "Proposed checks" }), state.context?.checkProposals.length === 0 && (_jsx("p", { className: "muted", children: "No proposed checks on the lab instruments. A bench reading must be proposed before it can be accepted here." })), Boolean(state.context?.checkProposals.some((entry) => !entry.accepted)) && (_jsxs(_Fragment, { children: [_jsxs("label", { className: "check-field", children: [_jsx("input", { type: "checkbox", checked: savedStable || acceptStable, disabled: disabled || savedStable, onChange: (event) => {
                                            state.clear();
                                            setAcceptStable(event.target.checked);
                                        } }), "Assume stability since calibration when accepting a check"] }), _jsx("p", { className: "muted", children: "Accept stores only the proposed reading and this assessment choice, then reruns the saved policy. Hypothetical errors and onset pins are not stored. Edit permission is checked when accepting. The stability assumption applies to every eligible independent check in this assessment." }), !config.canAccept && (_jsx("p", { className: "muted", children: "Save or discard record and CSV drafts before accepting a check." }))] })), state.context?.checkProposals.map((entry) => {
                        const check = entry.proposal;
                        const instrument = lab.instruments.find((item) => item.id === check.instrumentId);
                        const unit = instrument?.unit;
                        return (_jsxs("article", { className: "check-proposal", children: [_jsxs("h3", { children: [check.instrumentId, " \u00B7 ", entry.issueKey] }), _jsxs("p", { children: [check.at, " \u00B7 reference ", check.referenceId, " \u00B7 source:", " ", check.source] }), instrument ? (_jsxs("p", { children: ["Resolved error ", number(check.value), " \u00B1 ", number(check.U), " ", unit, ", k = ", number(check.k ?? 2), ". Check limits", " ", number(check.lower), " to ", number(check.upper), " ", unit, ".", check.point !== undefined &&
                                            ` Comparison point ${number(check.point)} ${unit}.`] })) : (_jsxs("p", { className: "problem", role: "alert", children: ["Refresh the notebook before previewing or accepting this proposal: ", check.instrumentId, " is not in the displayed instrument list."] })), entry.accepted ? (_jsx("p", { children: "Accepted in the saved notebook." })) : (_jsxs("div", { className: "actions", children: [_jsxs("button", { type: "button", disabled: disabled || state.loading || !instrument, onClick: () => {
                                                void state.run({
                                                    check: {
                                                        id: `check-${entry.hash}`,
                                                        instrumentId: check.instrumentId,
                                                        referenceId: check.referenceId,
                                                        at: check.at,
                                                        value: check.value,
                                                        U: check.U,
                                                        k: check.k,
                                                        lower: check.lower,
                                                        upper: check.upper,
                                                        ...(check.point === undefined
                                                            ? {}
                                                            : { point: check.point }),
                                                    },
                                                    ...(savedStable || acceptStable
                                                        ? { checkStability: "since-calibration" }
                                                        : {}),
                                                });
                                            }, children: ["Preview check ", entry.issueKey] }), _jsxs("button", { type: "button", disabled: disabled || !config.canAccept || !instrument, onClick: () => void accept(entry), children: ["Accept check ", entry.issueKey] })] })), _jsxs("button", { type: "button", className: "text-button", onClick: () => openIssue(entry.issueKey), children: ["Open instrument ", entry.issueKey] })] }, entry.hash));
                    }), acceptError && (_jsx("p", { className: "problem", role: "alert", children: acceptError }))] })] }));
}
