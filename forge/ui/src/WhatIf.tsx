import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type {
  CheckRanking,
  Lab,
  LookBackReport,
  MeasurementResult,
} from "../../../shared/engine.ts";
import { readingCalibrationChains, readingContributingObservations } from "../../../shared/reading-trace.ts";
import { parseWhatIf, type WhatIfInput } from "../../src/records.ts";
import type {
  CheckProposalView,
  LabService,
  OnsetCandidate,
} from "../../src/service.ts";
import type { Client } from "./client.ts";
import { discoverIssueIds } from "./graph.ts";
import { correctedValue, MODELS, needsReview, number, ONSETS } from "./Panel.tsx";

export interface InvestigationProps {
  client: Client;
  issueId?: string;
  revision: string;
  snapshotEpoch: number;
  busy: boolean;
  canAccept: boolean;
  onAccept(
    proposal: CheckProposalView,
    checkStability?: "since-calibration",
  ): Promise<void>;
}
type Context = Awaited<ReturnType<LabService["investigationContext"]>>;
type Preview = Awaited<ReturnType<LabService["whatIf"]>> & {
  input: WhatIfInput;
  citation?: OnsetCandidate;
};

export function useInvestigation(
  config: InvestigationProps | undefined,
  standardIssueId?: string,
) {
  const [context, setContext] = useState<Context>();
  const [contextError, setContextError] = useState("");
  const [graph, setGraph] = useState<
    "read" | "empty" | "unavailable" | "unchecked"
  >();
  const [graphHierarchyUnavailable, setGraphHierarchyUnavailable] =
    useState(false);
  const [graphTwoHopsPartial, setGraphTwoHopsPartial] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [comparison, setComparison] = useState<{ issueKey: string; report: LookBackReport }>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const sequence = useRef(0);
  const active = useRef(true);
  const source = useRef<{ client: Client; issueId?: string }>();
  useLayoutEffect(() => {
    active.current = true;
    sequence.current++;
    setPreview(undefined);
    setComparison(undefined);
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
    let pending = 0;
    const settle = () => {
      if (cancelled) return;
      pending -= 1;
      if (pending === 0) setRefreshing(false);
    };
    const previous = source.current;
    const sameSource =
      Boolean(config) &&
      previous?.client === config?.client &&
      previous?.issueId === config?.issueId;
    source.current = config
      ? { client: config.client, issueId: config.issueId }
      : undefined;
    setContextError("");
    // Keep the rendered context on an epoch or revision refresh; clear it only
    // when the linked issue or client changes.
    if (!sameSource) {
      setContext(undefined);
      setGraph(undefined);
      setGraphHierarchyUnavailable(false);
      setGraphTwoHopsPartial(false);
    }
    setRefreshing(Boolean(config) && sameSource);
    if (config) {
      const payload = config.issueId ? { issueId: config.issueId } : undefined;
      pending += 1;
      void config.client
        .request<Context>("onsetCandidates", payload)
        .then((value) => {
          if (!cancelled && !merged) setContext(value);
          settle();
        })
        .catch((problem: unknown) => {
          if (!cancelled && !merged) {
            setContextError(
              problem instanceof Error
                ? problem.message
                : "Context could not be loaded. Retry context.",
            );
          }
          settle();
        });
      const teamworkGraph = config.client.graph;
      if (teamworkGraph && standardIssueId) {
        pending += 1;
        void discoverIssueIds(teamworkGraph, standardIssueId).then(
          async (discovery) => {
            if (cancelled) return;
            const graphIssueIds = discovery.candidates.map(
              (candidate) => candidate.issueId,
            );
            const graphIssueSources = Object.fromEntries(
              discovery.candidates.map((candidate) => [
                candidate.issueId,
                candidate.relation,
              ]),
            );
            let value: Context | undefined;
            try {
              value = graphIssueIds.length
                ? await config.client.request<Context>("onsetCandidates", {
                    ...payload,
                    graphIssueIds,
                    graphIssueSources,
                  })
                : undefined;
            } catch {
              if (!cancelled) setGraph("unchecked");
              settle();
              return;
            }
            if (cancelled) return;
            if (value) {
              merged = true;
              setContext(value);
              setContextError("");
            }
            setGraph(value ? "read" : "empty");
            setGraphHierarchyUnavailable(discovery.hierarchyUnavailable);
            setGraphTwoHopsPartial(discovery.twoHopsPartial);
            settle();
          },
          () => {
            if (!cancelled) setGraph("unavailable");
            settle();
          },
        );
      }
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
    setComparison(undefined);
    setError("");
    setLoading(false);
  }
  async function run(
    input: WhatIfInput,
    citation?: OnsetCandidate,
    alternative?: OnsetCandidate,
  ) {
    if (!config || config.busy) return;
    const request = ++sequence.current;
    if (!alternative) setPreview(undefined);
    setComparison(undefined);
    setError("");
    setLoading(true);
    try {
      const checked = parseWhatIf(input);
      const value = await config.client.request<
        Awaited<ReturnType<LabService["whatIf"]>>
      >("whatIf", {
        ...(config.issueId ? { issueId: config.issueId } : {}),
        revision: config.revision,
        ...checked,
      });
      if (active.current && request === sequence.current) {
        if (alternative) setComparison({ issueKey: alternative.issueKey, report: value.report });
        else setPreview({ ...value, input: checked, citation });
      }
    } catch (problem: unknown) {
      if (active.current && request === sequence.current)
        setError(
          problem instanceof Error
            ? problem.message
            : "The preview could not be computed. Check the inputs and retry.",
        );
    } finally {
      if (active.current && request === sequence.current) setLoading(false);
    }
  }
  return {
    context,
    contextError,
    graph,
    graphHierarchyUnavailable,
    graphTwoHopsPartial,
    refreshing,
    preview,
    comparison,
    error,
    loading,
    run,
    clear,
    retry: () => setRefresh((value) => value + 1),
  };
}

const utcDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const shortDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", timeZone: "UTC",
});

function OnsetReading({ lab, report, row }: { lab: Lab; report: LookBackReport; row: MeasurementResult }) {
  const result = row.models[report.policy];
  const observations = readingContributingObservations(report, row);
  const range = ([low, high]: [number, number]) =>
    low === high ? String(low) : `${low} to ${high}`;
  return (
    <>
      {readingCalibrationChains(report, row).map(({ path, links }, index) => (
        <div key={index}>
          <p>{path.join(" → ")}</p>
          {links.map(({ from, instrumentId, calibrationId }) => {
            const calibration = lab.calibrations.find((entry) => entry.id === calibrationId);
            return (
              <p key={calibrationId ?? instrumentId}>
                {calibrationId ?? instrumentId} · <time dateTime={from} title={from}>{utcDate.format(new Date(from))}</time>
                {calibration ? calibration.adjusted === undefined
                  ? " · adjustment assumed (legacy default)"
                  : calibration.adjusted ? " · adjusted" : " · no adjustment"
                  : " · adjustment record unavailable"}
                {report.pinnedOnset && (
                  Date.parse(from) < Date.parse(report.pinnedOnset) ? " · before onset" : " · at or after onset"
                )}
              </p>
            );
          })}
        </div>
      ))}
      {observations.length > 0 && (
        <div>
          <h5>Contributing observations</h5>
          {observations.map((observation) => (
            <p key={`${observation.kind}:${observation.id}`}>
              {observation.id} · <time dateTime={observation.at} title={observation.at}>{utcDate.format(new Date(observation.at))}</time>
              {observation.kind === "check" ? " · check" : Date.parse(observation.at) > Date.parse(row.at)
                ? " · pre-adjustment" : " · calibration record"}
              {Date.parse(observation.at) > Date.parse(row.at) && " · after this reading"}
              {observation.standardId && ` · against ${observation.standardId}`}
              {report.pinnedOnset && (Date.parse(observation.at) < Date.parse(report.pinnedOnset)
                ? " · before onset" : " · at or after onset")}
            </p>
          ))}
        </div>
      )}
      <p>
        Correction −b: {result.arithmetic === "approximate" ? "≈" : ""}{range([-result.bias[1], -result.bias[0]])} {row.unit}<br />
        Corrected v − b: {correctedValue(row, result, String)} {row.unit}<br />
        Coverage interval: {result.interval.map(number).join(" to ")} {row.unit}
      </p>
      <p>{ONSETS[report.policy]} model verdict: <strong>{result.verdict}</strong></p>
      <p>Overall decision: <strong>{row.overall}</strong></p>
      {row.overall === "indeterminate" && result.verdict === "conforms" && (
        <p>Unknown timing (bounded) remains {row.models.bounded.verdict}. Its corrected range reaches beyond the decision limits.</p>
      )}
    </>
  );
}

function OnsetComparison({ lab, saved, preview, state, disabled }: {
  lab: Lab;
  saved: LookBackReport;
  preview: Preview;
  state: ReturnType<typeof useInvestigation>;
  disabled: boolean;
}) {
  const title = useId();
  const rows = saved.results;
  const [first, setFirst] = useState(rows.find((row) => row.measurementId === "GP-BAL03-08")?.measurementId ?? rows[0]?.measurementId);
  const [second, setSecond] = useState(rows.find((row) => row.measurementId === "GP-BAL01-20")?.measurementId ?? rows[1]?.measurementId);
  const candidates = (state.context?.onsetCandidates ?? []).filter(
    (candidate) => Date.parse(candidate.date) !== Date.parse(preview.report.pinnedOnset!),
  );
  const [alternativeKey, setAlternativeKey] = useState("");
  const alternative = candidates.find(({ issueKey }) => issueKey === alternativeKey) ??
    candidates.find(({ date }) => date === "2026-08-03T09:00:00.000Z") ??
    candidates.find(({ date }) => date === "2026-07-14T09:00:00.000Z") ??
    candidates[0];
  const comparison = state.comparison;
  const alternateReport = comparison && alternative &&
    comparison.issueKey === alternative.issueKey && comparison.report.pinnedOnset === alternative.date
    ? comparison.report : undefined;
  const flaggedIds = (report: LookBackReport) =>
    new Set(report.results.filter(needsReview).map(({ measurementId }) => measurementId));
  const primaryIds = flaggedIds(preview.report);
  const alternativeIds = alternateReport ? flaggedIds(alternateReport) : undefined;
  const savedIds = flaggedIds(saved);
  const same = alternativeIds && alternativeIds.size === primaryIds.size &&
    [...primaryIds].every((id) => alternativeIds.has(id));
  const sameAsSaved = alternativeIds && alternativeIds.size === savedIds.size &&
    [...savedIds].every((id) => alternativeIds.has(id));
  const primaryDate = shortDate.format(new Date(preview.report.pinnedOnset!));
  const alternativeDate = alternateReport && shortDate.format(new Date(alternateReport.pinnedOnset!));
  const day = (report: LookBackReport) => primaryDate === alternativeDate
    ? report.pinnedOnset
    : shortDate.format(new Date(report.pinnedOnset!));
  const pin = Date.parse(preview.report.pinnedOnset!);
  const allFlaggedAfterPin = savedIds.size > 0 &&
    saved.results.filter(needsReview).every((row) => Date.parse(row.at) > pin);
  return (
    <section aria-labelledby={title}>
      <h3 id={title}>Calibration chains and arithmetic</h3>
      <p>Calculation policy: {ONSETS[saved.policy]}.</p>
      {allFlaggedAfterPin && primaryIds.size < savedIds.size && (
        <p>All {savedIds.size} readings flagged in the saved assessment were taken after the proposed onset.
          Recalculating the evidence brings the review count to {primaryIds.size}.</p>
      )}
      {([
        ["First reading", first, setFirst],
        ["Second reading", second, setSecond],
      ] as const).map(([label, selected, select]) => {
        const row = rows.find(({ measurementId }) => measurementId === selected);
        if (!row) return null;
        const next = preview.report.results.find(({ measurementId }) => measurementId === selected);
        const guard = row.decisionRule;
        return (
          <fieldset key={label} aria-label={row.measurementId} style={{ minWidth: 0, marginBlock: "12px" }}>
            <legend>{row.measurementId} · {utcDate.format(new Date(row.at))} · {row.lot}</legend>
            <label>
              {label}{" "}
              <select value={selected} onChange={(event) => select(event.target.value)}>
                {rows.map(({ measurementId }) => <option key={measurementId}>{measurementId}</option>)}
              </select>
            </label>
            <p>Recorded {row.value} {row.unit}. Limits {row.lower} to {row.upper} {row.unit}.{" "}
              {guard.kind === "guarded" ? `Guard band ${guard.guardBand} ${row.unit}.` : "Simple acceptance."}
            </p>
            <div className="lookback-grid" style={{
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))",
              overflowWrap: "anywhere",
            }}>
              <div><h4>Saved assessment</h4><OnsetReading lab={lab} report={saved} row={row} /></div>
              <div>
                <h4>Onset preview</h4>
                {next ? <OnsetReading lab={lab} report={preview.report} row={next} /> : <p>Outside the preview scope.</p>}
              </div>
            </div>
          </fieldset>
        );
      })}
      {alternative && (
        <div>
          <label>
            Alternative onset{" "}
            <select
              value={alternative.issueKey}
              disabled={state.loading}
              onChange={(event) => setAlternativeKey(event.target.value)}
            >
              {candidates.map((candidate) => (
                <option key={candidate.issueKey} value={candidate.issueKey}>
                  {utcDate.format(new Date(candidate.date))} · {candidate.issueKey}
                  {candidate.dateSource === "asfound-event" ? "" : ` · ${candidate.dateSource}`}
                </option>
              ))}
            </select>
          </label>{" "}
          <p className="muted"><time dateTime={alternative.date}>{alternative.date.replace("T", " ").replace(".000Z", " UTC")}</time></p>
          <button type="button" disabled={disabled || state.loading} onClick={() => {
            void state.run({ ...preview.input, pinnedOnset: alternative.date }, undefined, alternative);
          }}>
            Compare hypotheses
          </button>
          {alternateReport && alternativeIds && (
            <div aria-live="polite">
              <p>{same
                ? `${day(preview.report)} and ${day(alternateReport)} flag the same ${primaryIds.size} measurement IDs. These results cannot establish which event caused the error or when the fault began.`
                : `${day(preview.report)} flags ${primaryIds.size} and ${day(alternateReport)} flags ${alternativeIds.size}. They flag different measurement IDs.`}
              </p>
              {sameAsSaved && <p>The alternative flags exactly the same IDs as the saved assessment.</p>}
              {same && <p>A dated independent check of {saved.failure.instrumentId} between the two events could distinguish the hypotheses.</p>}
              <details>
                <summary>Flagged measurement IDs</summary>
                <p>{day(preview.report)} · {[...primaryIds].join(", ") || "None"}</p>
                {!same && <p>{day(alternateReport)} · {[...alternativeIds].join(", ") || "None"}</p>}
              </details>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function WhatIf({
  state,
  config,
  report,
  lab,
  openIssue,
}: {
  state: ReturnType<typeof useInvestigation>;
  config: InvestigationProps;
  report: LookBackReport;
  lab: Lab;
  openIssue(key: string): void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [includeCheck, setIncludeCheck] = useState(false);
  const [instrumentId, setInstrumentId] = useState(report.failure.instrumentId);
  const [formError, setFormError] = useState("");
  const [acceptError, setAcceptError] = useState("");
  const [accepting, setAccepting] = useState(false);
  const [acceptStable, setAcceptStable] = useState(false);
  const [previewStable, setPreviewStable] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const savedStable = report.stableChecks !== undefined;
  const instrument = lab.instruments.find(
    (entry) => entry.id === instrumentId,
  )!;
  const disabled = config.busy || accepting || state.refreshing;
  useEffect(() => {
    if (open) drawer.current?.focus();
  }, [open]);
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function numeric(form: FormData, name: string, label: string) {
    const raw = String(form.get(name) ?? "").trim();
    if (!raw) throw new Error(`Enter a value for ${label}.`);
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`Enter a normal number for ${label}.`);
    return value;
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setFormError("");
    try {
      const error = String(form.get("error") ?? "").trim();
      const onset = String(form.get("pinnedOnset") ?? "").trim();
      const point = String(form.get("point") ?? "").trim();
      const input = parseWhatIf({
        ...(error ? { error: numeric(form, "error", "As-found error") } : {}),
        ...(onset ? { pinnedOnset: onset } : {}),
        ...(includeCheck
          ? {
              check: {
                id: "what-if-check",
                instrumentId,
                referenceId: form.get("referenceId"),
                at: form.get("at"),
                value: numeric(form, "value", "Check error"),
                U: numeric(form, "U", "Check U"),
                k: numeric(form, "k", "Coverage factor k"),
                lower: numeric(form, "lower", "Lower check limit"),
                upper: numeric(form, "upper", "Upper check limit"),
                ...(point ? { point: numeric(form, "point", "Comparison point") } : {}),
              },
            }
          : {}),
        ...(savedStable || previewStable
          ? { checkStability: "since-calibration" }
          : {}),
      });
      void state.run(input);
    } catch (problem: unknown) {
      state.clear();
      setFormError(
        problem instanceof Error
          ? problem.message
          : "Check the preview fields.",
      );
    }
  }
  async function accept(proposal: CheckProposalView) {
    if (disabled || !config.canAccept) return;
    setAccepting(true);
    setAcceptError("");
    state.clear();
    try {
      await config.onAccept(
        proposal,
        savedStable || acceptStable ? "since-calibration" : undefined,
      );
    } catch (problem: unknown) {
      setAcceptError(
        problem instanceof Error
          ? problem.message
          : "The check could not be accepted. Refresh and retry.",
      );
    } finally {
      setAccepting(false);
    }
  }
  const rankings = state.preview?.ranking ?? [];
  return (
    <>
      <div className="actions investigation-actions">
        <button
          type="button"
          ref={trigger}
          aria-expanded={open}
          aria-controls={`${id}-drawer`}
          onClick={() => (open ? close() : setOpen(true))}
          onKeyDown={(event) => {
            if (open && event.key === "Escape") {
              event.stopPropagation();
              close();
            }
          }}
        >
          What-if
        </button>
        {(state.preview || state.loading) && (
          <button type="button" onClick={state.clear}>
            Clear preview
          </button>
        )}
      </div>
      {state.contextError && (
        <div className="problem" role="alert">
          <p>{state.contextError}</p>
          <button type="button" onClick={state.retry}>
            Retry context
          </button>
        </div>
      )}
      {!state.context && !state.contextError && (
        <p className="muted" aria-live="polite">
          Loading linked context and proposed checks…
        </p>
      )}
      <p className="muted">
        Screening guidance. An independent check reference is assumed stable and
        unaffected by the fault; its identity alone does not establish this.
        Check errors and U already include the reference correction and
        uncertainty.
      </p>
      {savedStable && (
        <p className="muted">
          The saved assessment assumes check stability since calibration. This
          preview retains that assumption; it cannot remove it.
        </p>
      )}
      {open && (
        <aside
          className="whatif-drawer"
          id={`${id}-drawer`}
          role="region"
          aria-label="What-if — not saved"
          ref={drawer}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              close();
            }
          }}
        >
          <div className="toolbar">
            <h2>What-if — not saved</h2>
            <button type="button" onClick={close}>
              Close what-if
            </button>
          </div>
          <p>
            Preview changes to the evidence. This drawer saves nothing and does
            not change holds, notices or the saved policy.
          </p>
          <form
            onSubmit={submit}
            onChange={() => {
              state.clear();
              setFormError("");
            }}
          >
            <fieldset className="editor-fields" disabled={disabled}>
              <label>
                As-found error
                <input
                  name="error"
                  type="number"
                  step="any"
                  min={-1e12}
                  max={1e12}
                  placeholder={String(report.failure.asFound)}
                />
              </label>
              <label>
                Pinned onset (ISO timestamp, optional)
                <input
                  name="pinnedOnset"
                  defaultValue={state.preview?.input.pinnedOnset ?? ""}
                />
              </label>
              <label className="check-field field-note">
                <input
                  type="checkbox"
                  checked={includeCheck}
                  onChange={(event) => setIncludeCheck(event.target.checked)}
                />
                Preview a check
              </label>
              {includeCheck && (
                <>
                  <label>
                    Instrument
                    <select
                      name="instrumentId"
                      value={instrumentId}
                      onChange={(event) => setInstrumentId(event.target.value)}
                    >
                      {lab.instruments.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.id} ({entry.unit})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Reference
                    <input name="referenceId" required maxLength={128} />
                  </label>
                  <label>
                    Check timestamp (ISO)
                    <input name="at" required />
                  </label>
                  {[
                    ["value", "Check error"],
                    ["U", "Check U"],
                    ["k", "Coverage factor k"],
                    ["lower", "Lower check limit"],
                    ["upper", "Upper check limit"],
                    ["point", "Comparison point (optional)"],
                  ].map(([name, label]) => (
                    <label key={name}>
                      {label}
                      <input
                        name={name}
                        type="number"
                        step="any"
                        required={name !== "point"}
                        min={
                          name === "U"
                            ? 0
                            : name === "k" || name === "point"
                              ? 1e-12
                              : -1e12
                        }
                        max={1e12}
                      />
                    </label>
                  ))}
                  <p className="field-note">
                    Error, U, limits and comparison point are in{" "}
                    {instrument.unit}; k is dimensionless. Enter the resolved
                    error and U, including the reference contribution.
                  </p>
                </>
              )}
              <label className="check-field field-note">
                <input
                  type="checkbox"
                  checked={savedStable || previewStable}
                  disabled={savedStable}
                  onChange={(event) => setPreviewStable(event.target.checked)}
                />
                Assume the checked instrument was stable since calibration
              </label>
              <p className="field-note">
                This projects the check backward within its calibration
                interval. A reading alone does not establish that stability.
              </p>
              <button type="submit" disabled={state.loading}>
                Preview
              </button>
            </fieldset>
          </form>
          {formError && (
            <p role="alert" className="problem">
              {formError}
            </p>
          )}
        </aside>
      )}
      {state.loading && (
        <p aria-live="polite">Computing preview — not saved…</p>
      )}
      {state.error && (
        <p className="problem" role="alert">
          {state.error}
        </p>
      )}
      {state.preview && (
        <div className="preview-summary">
          <h2>Preview — not saved</h2>
          <p>
            Applied as-found error:{" "}
            {number(state.preview.report.failure.asFound)}{" "}
            {
              lab.instruments.find(
                (entry) => entry.id === report.failure.instrumentId,
              )!.unit
            }
            . Applied onset: {state.preview.report.pinnedOnset ?? "Unpinned"}.
          </p>
          {state.preview.input.check ? (
            <p>
              Applied check: {state.preview.input.check.instrumentId}, reference{" "}
              {state.preview.input.check.referenceId ?? "not recorded"},{" "}
              {state.preview.input.check.at}; error{" "}
              {number(state.preview.input.check.value)} ±{" "}
              {number(state.preview.input.check.U)}, k ={" "}
              {number(state.preview.input.check.k ?? 2)}; limits{" "}
              {number(state.preview.input.check.lower)} to{" "}
              {number(state.preview.input.check.upper)}
              {state.preview.input.check.point === undefined
                ? "; comparison point not recorded"
                : `; comparison point ${number(state.preview.input.check.point)}`}
              . Units:{" "}
              {lab.instruments.find(
                (entry) =>
                  entry.id === state.preview!.input.check!.instrumentId,
              )?.unit ?? "not in displayed notebook; refresh"}
              .
            </p>
          ) : (
            <p>No additional check is applied in this preview.</p>
          )}
          {state.preview.citation ? (
            <p>
              Onset pinned to{" "}
              <button
                type="button"
                className="text-button"
                onClick={() => openIssue(state.preview!.citation!.issueKey)}
                aria-label={`Open pinned context ${state.preview.citation.issueKey}`}
              >
                {state.preview.citation.issueKey}
              </button>{" "}
              for this preview: {state.preview.citation.summary}.{" "}
              {state.preview.citation.date} ({state.preview.citation.dateSource}
              ).
            </p>
          ) : (
            state.preview.report.pinnedOnset && (
              <p>
                Onset pinned for this preview:{" "}
                {state.preview.report.pinnedOnset}. No linked item is cited.
              </p>
            )
          )}
          <p>
            {Object.entries(state.preview.report.counts)
              .map(([verdict, count]) => `${count} ${verdict}`)
              .join(", ")}
            . Policy: {ONSETS[state.preview.report.policy]}.
          </p>
          {state.preview.input.pinnedOnset && state.preview.report.pinnedOnset && (
            <OnsetComparison lab={lab} saved={report} preview={state.preview} state={state} disabled={disabled} />
          )}
          <details>
            <summary>Preview evidence and assumptions</summary>
            <ul>
              {state.preview.report.assumptions.map((value, index) => (
                <li key={index}>{value}</li>
              ))}
            </ul>
            <p className="hash">
              Preview evidence hash: {state.preview.report.hash}
            </p>
          </details>
        </div>
      )}
      <section aria-labelledby={`${id}-ranking`}>
        <h2 id={`${id}-ranking`}>What each check would settle</h2>
        {rankings.length ? (
          rankings.map((ranking: CheckRanking) => (
            <div key={ranking.check.id}>
              <h3>
                {ranking.check.instrumentId}: {ranking.check.at}
              </h3>
              <p>
                Conditional on this reading and the preview assumptions.{" "}
                {ranking.checkStability === "since-calibration"
                  ? "Check stability since calibration is assumed."
                  : "No new backward stability assumption."}
              </p>
              <table className="ranking-table">
                <caption>
                  Previously indeterminate rows, counted separately for each
                  assessment
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Assessment</th>
                    <th scope="col">Conform</th>
                    <th scope="col">Fail</th>
                    <th scope="col">Remain unresolved</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ["Overall", ranking.overall],
                    ...MODELS.map(
                      (model) =>
                        [ONSETS[model], ranking.models[model]] as const,
                    ),
                  ].map(([label, counts]) => (
                    <tr key={String(label)}>
                      <th scope="row">{String(label)}</th>
                      <td data-label="Conform">
                        {typeof counts !== "string" && counts.conforms}
                      </td>
                      <td data-label="Fail">
                        {typeof counts !== "string" && counts.fails}
                      </td>
                      <td data-label="Remain unresolved">
                        {typeof counts !== "string" && counts.remaining}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                All previously flagged rows: {ranking.reviewed.conforms} still
                conform, {ranking.reviewed.fails} now fail,{" "}
                {ranking.reviewed.remaining} remain unresolved. These counts
                include existing failures.
              </p>
            </div>
          ))
        ) : (
          <p className="muted">
            Preview a proposed check or enter a hypothetical reading in What-if
            to see its conditional row counts.
          </p>
        )}
      </section>
      <section aria-labelledby={`${id}-proposals`} aria-busy={state.refreshing}>
        <h2 id={`${id}-proposals`}>Proposed checks</h2>
        {state.context?.checkProposals.length === 0 && (
          <p className="muted">
            No proposed checks on the lab instruments. A bench reading must be
            proposed before it can be accepted here.
          </p>
        )}
        {Boolean(
          state.context?.checkProposals.some((entry) => !entry.accepted),
        ) && (
          <>
            <label className="check-field">
              <input
                type="checkbox"
                checked={savedStable || acceptStable}
                disabled={disabled || savedStable}
                onChange={(event) => {
                  state.clear();
                  setAcceptStable(event.target.checked);
                }}
              />
              Assume stability since calibration when accepting a check
            </label>
            <p className="muted">
              Accept stores only the proposed reading and this assessment
              choice, then reruns the saved policy. Hypothetical errors and
              onset pins are not stored. Edit permission is checked when
              accepting. The stability assumption applies to every eligible
              independent check in this assessment.
            </p>
            {!config.canAccept && (
              <p className="muted">
                Save or discard record and CSV drafts before accepting a check.
              </p>
            )}
          </>
        )}
        {state.context?.checkProposals.map((entry) => {
          const check = entry.proposal;
          const instrument = lab.instruments.find(
            (item) => item.id === check.instrumentId,
          );
          const unit = instrument?.unit;
          return (
            <article className="check-proposal" key={entry.hash}>
              <h3>
                {check.instrumentId} · {entry.issueKey}
              </h3>
              <p>
                {check.at} · reference {check.referenceId} · source:{" "}
                {check.source}
              </p>
              {instrument ? (
                <p>
                  Resolved error {number(check.value)} ± {number(check.U)}{" "}
                  {unit}, k = {number(check.k ?? 2)}. Check limits{" "}
                  {number(check.lower)} to {number(check.upper)} {unit}.
                  {check.point !== undefined &&
                    ` Comparison point ${number(check.point)} ${unit}.`}
                </p>
              ) : (
                <p className="problem" role="alert">
                  Refresh the notebook before previewing or accepting this
                  proposal: {check.instrumentId} is not in the displayed
                  instrument list.
                </p>
              )}
              {entry.accepted ? (
                <p>Accepted in the saved notebook.</p>
              ) : (
                <div className="actions">
                  <button
                    type="button"
                    disabled={disabled || state.loading || !instrument}
                    onClick={() => {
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
                    }}
                  >
                    Preview check {entry.issueKey}
                  </button>
                  <button
                    type="button"
                    disabled={disabled || !config.canAccept || !instrument}
                    onClick={() => void accept(entry)}
                  >
                    Accept check {entry.issueKey}
                  </button>
                </div>
              )}
              <button
                type="button"
                className="text-button"
                onClick={() => openIssue(entry.issueKey)}
              >
                Open instrument {entry.issueKey}
              </button>
            </article>
          );
        })}
        {acceptError && (
          <p className="problem" role="alert">
            {acceptError}
          </p>
        )}
      </section>
    </>
  );
}
