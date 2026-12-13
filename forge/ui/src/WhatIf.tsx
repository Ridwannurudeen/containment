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
} from "../../../shared/engine.ts";
import { parseWhatIf, type WhatIfInput } from "../../src/records.ts";
import type {
  CheckProposalView,
  LabService,
  OnsetCandidate,
} from "../../src/service.ts";
import type { Client } from "./client.ts";
import { linkedIssueIds } from "./graph.ts";
import { MODELS, number, ONSETS } from "./Panel.tsx";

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
  const [graph, setGraph] = useState<"read" | "unavailable" | "unchecked">();
  const [preview, setPreview] = useState<Preview>();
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
        .request<Context>("onsetCandidates", payload)
        .then((value) => {
          if (!cancelled && !merged) setContext(value);
        })
        .catch((problem: unknown) => {
          if (!cancelled && !merged)
            setContextError(
              problem instanceof Error
                ? problem.message
                : "Context could not be loaded. Retry context.",
            );
        });
      const teamworkGraph = config.client.graph;
      if (teamworkGraph && standardIssueId)
        void linkedIssueIds(teamworkGraph, standardIssueId).then(
          async (graphIssueIds) => {
            let value: Context | undefined;
            try {
              value = graphIssueIds.length
                ? await config.client.request<Context>("onsetCandidates", {
                    ...payload,
                    graphIssueIds,
                  })
                : undefined;
            } catch {
              if (!cancelled) setGraph("unchecked");
              return;
            }
            if (cancelled) return;
            if (value) {
              merged = true;
              setContext(value);
              setContextError("");
            }
            setGraph("read");
          },
          () => {
            if (!cancelled) setGraph("unavailable");
          },
        );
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
  async function run(input: WhatIfInput, citation?: OnsetCandidate) {
    if (!config || config.busy) return;
    const request = ++sequence.current;
    setPreview(undefined);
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
      if (active.current && request === sequence.current)
        setPreview({ ...value, input: checked, citation });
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
    preview,
    error,
    loading,
    run,
    clear,
    retry: () => setRefresh((value) => value + 1),
  };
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
  const disabled = config.busy || accepting;
  useEffect(() => {
    if (open) drawer.current?.focus();
  }, [open]);
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function numeric(form: FormData, name: string) {
    const raw = String(form.get(name) ?? "").trim();
    if (!raw) throw new Error(`Enter ${name}.`);
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`Enter a finite ${name}.`);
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
        {state.preview && (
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
        <div className="preview-summary" aria-live="polite">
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
      <section aria-labelledby={`${id}-proposals`}>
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
