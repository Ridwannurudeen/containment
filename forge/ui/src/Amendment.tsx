import { useId, useRef, useState } from "react";
import { decimalSumText } from "../../../shared/decimal.ts";
import type { MeasurementResult, Model } from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import type {
  AmendmentComparison,
  ChangedMeasurement,
  ComparisonRow,
  SideResult,
} from "../../src/amend.ts";
import type { Client } from "./client.ts";
import { correctedValue, number, ONSETS } from "./Panel.tsx";

/** Mirrors MATERIALITY in forge/src/amend.ts; a test keeps the two identical. */
export const MATERIALITY =
  "the gate binds approval to evidence identity; it does not judge materiality";

const range = (values: [number, number], format = number) =>
  format(values[0]) === format(values[1])
    ? format(values[0])
    : `${format(values[0])} to ${format(values[1])}`;
const significant = (values: [number, number]) => {
  const format = (value: number) =>
    value.toLocaleString("en-GB", { maximumSignificantDigits: 2 });
  return format(values[0]) === format(values[1])
    ? format(values[0])
    : `${format(values[0])} to ${format(values[1])}`;
};
const outcome = (side?: SideResult) =>
  side ? side.result.overall : "outside the look-back";
const reading = (value: number) =>
  Math.abs(value) >= 1e15 || (value !== 0 && Math.abs(value) < 1e-6)
    ? String(value)
    : value.toLocaleString("en-GB", { maximumSignificantDigits: 21 });

function Arithmetic({
  saved,
  proposed,
  policy,
}: {
  saved?: MeasurementResult;
  proposed?: MeasurementResult;
  policy: Model;
}) {
  const row = proposed ?? saved!;
  const cells: [string, (result: MeasurementResult) => string][] = [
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
  return (
    <>
      <p className="formula">
        Correction = −b; corrected = v − b; U′ = k √((U/k)² + uᵦ²).
      </p>
      <table className="amendment-table">
        <caption>
          Engine arithmetic in {row.unit} under the saved policy,{" "}
          {ONSETS[policy]}; U′ to 2 significant figures.
        </caption>
        <thead>
          <tr>
            <th scope="col">Step</th>
            <th scope="col">Saved evidence</th>
            <th scope="col">Proposed evidence</th>
          </tr>
        </thead>
        <tbody>
          {cells.map(([label, cell]) => {
            const before = saved ? cell(saved) : "Outside the look-back";
            const after = proposed ? cell(proposed) : "Outside the look-back";
            return (
              <tr
                key={label}
                className={before !== after ? "amend-changed" : undefined}
              >
                <th scope="row">{label}</th>
                <td data-label="Saved evidence">{before}</td>
                <td data-label="Proposed evidence">{after}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

function Detail({
  entry,
  policy,
  incomplete,
}: {
  entry: ChangedMeasurement;
  policy: Model;
  incomplete: boolean;
}) {
  const { unit, lower, upper, U, k, decisionRule } = entry.recorded;
  return (
    <div className="amend-detail">
      <h4>{entry.id}</h4>
      <dl className="measurement-facts">
        <div>
          <dt>Original reading</dt>
          <dd>
            {entry.original
              ? `${reading(entry.original.value)} ${unit} at ${entry.original.at}`
              : "New measurement"}
          </dd>
        </div>
        <div>
          <dt>Corrected reading</dt>
          <dd>
            {reading(entry.corrected.value)} {unit} at {entry.corrected.at}
          </dd>
        </div>
        <div>
          <dt>Instrument</dt>
          <dd>{entry.instrumentId}</dd>
        </div>
        <div>
          <dt>Lot</dt>
          <dd>{entry.lot}</dd>
        </div>
      </dl>
      <dl className="measurement-facts">
        <div>
          <dt>Specification</dt>
          <dd>
            {String(lower)} to {String(upper)} {unit}
          </dd>
        </div>
        <div>
          <dt>Measurement U</dt>
          <dd>
            {number(U)} {unit}, k = {number(k)}
          </dd>
        </div>
        <div>
          <dt>Agreed rule</dt>
          <dd>
            {decisionRule.kind === "guarded"
              ? `Guarded, band ${String(decisionRule.guardBand)} ${unit}`
              : "Simple acceptance"}
          </dd>
        </div>
      </dl>
      {entry.results.length === 0 ? (
        <p className="muted">
          {incomplete
            ? "No result for this measurement in the computed look-backs."
            : "Outside every failed look-back. Calibration path and arithmetic do not apply."}
        </p>
      ) : (
        entry.results.map((result) => (
          <section key={result.failureId}>
            <h5>Failed calibration {result.failureId}</h5>
            <Arithmetic
              saved={result.saved?.result}
              proposed={result.proposed?.result}
              policy={policy}
            />
          </section>
        ))
      )}
    </div>
  );
}

function Consequences({
  caption,
  rows,
}: {
  caption: string;
  rows: ComparisonRow[];
}) {
  return (
    <table className="amendment-table">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Consequence</th>
          <th scope="col">Saved evidence</th>
          <th scope="col">Proposed evidence</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr
            key={row.label}
            className={row.changed ? "amend-changed" : undefined}
          >
            <th scope="row">{row.label}</th>
            <td data-label="Saved evidence">{row.saved}</td>
            <td data-label="Proposed evidence">{row.proposed}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Saved evidence against proposed evidence, before anything is saved. */
export function Amendment({ comparison }: { comparison: AmendmentComparison }) {
  const id = useId();
  const [selected, setSelected] = useState<string>();
  const { policy, changed, exchanged } = comparison;
  const readings = exchanged ?? changed;
  const challengeFailure = SAMPLES["mass-v3"].failureId;
  const incomplete = comparison.failures.some((failure) => "error" in failure);
  const comparators = comparison.failures.flatMap((failure) =>
    "rows" in failure &&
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
            } satisfies ChangedMeasurement,
            unchanged: failure.unchanged,
          },
        ]
      : [],
  );
  const chosen =
    readings.find((entry) => `changed:${entry.id}` === selected) ??
    comparators.find((entry) => entry.key === selected)?.entry;
  const readingDetails = (readings.length > 0 || comparators.length > 0) && (
    <>
      <h4>{exchanged ? "Exchanged readings" : "Changed measurements"}</h4>
      <ul className="amend-list">
        {readings.map((entry) => {
          const first = exchanged
            ? entry.results.find(({ failureId }) => failureId === challengeFailure)
            : entry.results[0];
          return (
            <li key={entry.id}>
              <button
                type="button"
                aria-controls={`${id}-detail`}
                aria-pressed={selected === `changed:${entry.id}`}
                onClick={() => setSelected(`changed:${entry.id}`)}
              >
                <strong>{entry.id}</strong> · Lot {entry.lot} ·{" "}
                {entry.original ? reading(entry.original.value) : "new"} →{" "}
                {reading(entry.corrected.value)}
                {first &&
                  ` · ${outcome(first.saved)} → ${outcome(first.proposed)}`}
                {exchanged &&
                  first?.proposed &&
                  ` · Corrected result ${correctedValue(first.proposed.result, first.proposed.result.models[policy])} ${entry.recorded.unit}`}
                {first?.saved &&
                  first.proposed &&
                  first.saved.result.overall ===
                    first.proposed.result.overall &&
                  first.saved.flagged !== first.proposed.flagged &&
                  (first.proposed.flagged
                    ? " · Now needs review"
                    : " · Review flag cleared")}
              </button>
            </li>
          );
        })}
        {comparators.map(({ key, entry, unchanged }) => (
          <li key={key} className="amend-comparator">
            <button
              type="button"
              aria-controls={`${id}-detail`}
              aria-pressed={selected === key}
              onClick={() => setSelected(key)}
            >
              Unchanged comparator: <strong>{entry.id}</strong> · Lot{" "}
              {entry.lot} · {reading(entry.corrected.value)} ·{" "}
              {entry.results[0].proposed!.result.overall}
            </button>
            <span className="muted">
              {" "}
              Same result in both; {unchanged - 1} other in-scope measurements
              are unchanged too.
            </span>
          </li>
        ))}
      </ul>
      <div id={`${id}-detail`} aria-live="polite">
        {chosen && (
          <Detail entry={chosen} policy={policy} incomplete={incomplete} />
        )}
      </div>
    </>
  );
  return (
    <section className="amendment" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>Saved evidence vs Proposed evidence</h3>
      <p className="muted">
        {exchanged
          ? "Read-only exchange preview."
          : "Preview only: nothing is saved until you import."}{" "}
        Saved policy, {ONSETS[policy]}. {changed.length} changed measurements
        {comparison.identical > 0 &&
          `; ${comparison.identical} rows match the saved evidence and change nothing`}
        .
      </p>
      {exchanged && readingDetails}
      {comparison.failures.map((failure) => (
        <div className="amend-failure" key={failure.failureId}>
          {"error" in failure ? (
            <p className="problem" role="alert">
              The saved look-back for {failure.failureId} cannot be computed:{" "}
              {failure.error}
            </p>
          ) : (
            <>
              <Consequences
                caption={`Consequences for ${failure.failureId}`}
                rows={failure.rows}
              />
              <p className="amend-verdict">
                {changed.length === 0
                  ? exchanged
                    ? "Both readings have the same recorded value."
                    : "The proposal matches the saved evidence; importing it changes nothing."
                  : failure.consequence
                    ? failure.rows.some(
                        (row) => row.kind === "outcome" && row.changed,
                      )
                      ? "This correction changes the consequences marked above."
                      : "Individual measurement outcomes or review flags change."
                    : "No consequence: the totals, lot counts and shipped customers needing review are unchanged."}
              </p>
              {failure.renewal && (
                <p className="amend-verdict">
                  {exchanged
                    ? "If these values were imported, an approval bound to the saved evidence would require renewed review"
                    : "An approval bound to the saved evidence requires renewed review after import"}
                  : {MATERIALITY}.
                </p>
              )}
              {failure.review && (
                <details>
                  <summary>Flagged measurement IDs</summary>
                  <dl className="measurement-facts">
                    <div>
                      <dt>Saved evidence</dt>
                      <dd>{failure.review.saved.join(", ") || "None"}</dd>
                    </div>
                    <div>
                      <dt>Proposed evidence</dt>
                      <dd>{failure.review.proposed.join(", ") || "None"}</dd>
                    </div>
                  </dl>
                </details>
              )}
              {failure.alsoChanged.length > 0 && (
                <p className="problem">
                  Results also moved for measurements not in the{" "}
                  {exchanged ? "exchange" : "import"}:{" "}
                  {failure.alsoChanged.join(", ")}.
                </p>
              )}
            </>
          )}
        </div>
      ))}
      {comparison.unmatchedApprovals.length > 0 && (
        <Consequences
          caption="Approval status without a current failed look-back"
          rows={comparison.unmatchedApprovals}
        />
      )}
      {!exchanged && readingDetails}
    </section>
  );
}

const CHALLENGE_READING = "GP-BAL01-03";
const PRESETS = ["18", "14", "20"];

type ExchangeState =
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "ready"; comparison: AmendmentComparison };

export function ExchangeChallenge({
  results,
  client,
  revision,
  busy,
}: {
  results: MeasurementResult[];
  client: Client;
  revision: string;
  busy: boolean;
}) {
  const id = useId();
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [state, setState] = useState<ExchangeState>();
  const sequence = useRef(0);
  const readings = results.filter((row) => row.instrumentId === "BAL-01");
  const lots = new Map(readings.map((row) => [row.measurementId, row.lot]));
  const partners = readings.filter((row) => row.lot !== lots.get(first));
  if (new Set(lots.values()).size < 2) return null;

  function choose(left: string, right: string) {
    ++sequence.current;
    setFirst(left);
    setSecond(right);
    setState(undefined);
  }

  async function preview(left: string, right: string) {
    setFirst(left);
    setSecond(right);
    const request = ++sequence.current;
    setState({ kind: "pending" });
    try {
      const comparison = await client.request<AmendmentComparison>(
        "previewAmendment",
        {
          revision,
          exchange: [left, right],
        },
      );
      if (request !== sequence.current) return;
      if (comparison.revision !== revision)
        throw new Error(
          "The lab changed. Reload before previewing the exchange.",
        );
      setState({ kind: "ready", comparison });
    } catch (problem: unknown) {
      if (request === sequence.current)
        setState({
          kind: "error",
          message:
            problem instanceof Error
              ? problem.message
              : "The exchange could not be previewed. Try again.",
        });
    }
  }

  const options = (rows: MeasurementResult[]) =>
    rows.map(({ measurementId, lot }) => (
      <option key={measurementId} value={measurementId}>
        {measurementId} · {lot}
      </option>
    ));
  return (
    <section className="amendment" aria-labelledby={id}>
      <h2 id={id}>Preview a reading exchange</h2>
      <p className="muted">
        Explore two BAL-01 readings from different lots in a read-only preview.
      </p>
      <fieldset disabled={busy}>
        <legend className="sr-only">BAL-01 readings</legend>
        <div className="actions">
          {PRESETS.map((suffix) => {
            const partner = `GP-BAL01-${suffix}`;
            return lots.has(CHALLENGE_READING) &&
              lots.has(partner) &&
              lots.get(CHALLENGE_READING) !== lots.get(partner) ? (
              <button
                type="button"
                key={partner}
                onClick={() => void preview(CHALLENGE_READING, partner)}
              >
                Preview 03 ↔ {suffix}
              </button>
            ) : null;
          })}
        </div>
        <label>
          First reading
          <select
            value={first}
            onChange={(event) => {
              const left = event.target.value;
              choose(
                left,
                left && lots.get(left) !== lots.get(second) ? second : "",
              );
            }}
          >
            <option value="">Choose a reading</option>
            {options(readings)}
          </select>
        </label>
        <label>
          Second reading
          <select
            disabled={!first}
            value={second}
            onChange={(event) => choose(first, event.target.value)}
          >
            <option value="">Choose a reading from another lot</option>
            {options(partners)}
          </select>
        </label>
        <button
          type="button"
          disabled={!first || !second}
          onClick={() => void preview(first, second)}
        >
          Preview exchange
        </button>
      </fieldset>
      <div role="status">
        {state?.kind === "pending" && (
          <p className="muted">Comparing with the saved evidence…</p>
        )}
        {state?.kind === "ready" && (
          <p className="sr-only">Exchange preview ready.</p>
        )}
      </div>
      {state?.kind === "error" && (
        <p className="problem" role="alert">
          {state.message}
        </p>
      )}
      {state?.kind === "ready" && (
        <Amendment key={sequence.current} comparison={state.comparison} />
      )}
    </section>
  );
}
