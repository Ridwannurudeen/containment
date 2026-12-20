import { useId, useRef, useState } from "react";
import { decimalSumText } from "../../../shared/decimal.ts";
import type {
  MeasurementResult,
  Model,
  Overall,
} from "../../../shared/engine.ts";
import { MASS_V3_ORIGINAL_HASH, SAMPLES } from "../../../shared/sample-lab.ts";
import type {
  AmendmentComparison,
  ChangedMeasurement,
  ComparisonRow,
  SideResult,
} from "../../src/amend.ts";
import type { Client } from "./client.ts";
import { reviewChange } from "./lookback.ts";
import { correctedValue, number, ONSETS } from "./Panel.tsx";
import census from "./swap-census.json" with { type: "json" };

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

const VERDICT_ROWS = [
  "still conforms",
  "now fails",
  "indeterminate",
  "not made worse",
  "not accepted at release",
] as const;

/** The unchanged-totals sentence, matching the Lab status and Configure preview, or undefined when totals moved. */
function unchangedTotals(
  rows: ComparisonRow[],
  customers: { saved: readonly string[]; proposed: readonly string[] },
) {
  const verdicts = VERDICT_ROWS.map(
    (verdict) =>
      [
        verdict,
        rows.find(
          (row) =>
            row.kind === "outcome" &&
            row.label === `${verdict[0].toUpperCase()}${verdict.slice(1)}`,
        ),
      ] as const,
  );
  if (verdicts.slice(0, 3).some(([, row]) => !row)) return undefined;
  if (verdicts.some(([, row]) => row && row.saved !== row.proposed))
    return undefined;
  const review = rows.find((row) => row.label === "Measurements needing review");
  if (!review) return undefined;
  const counts = verdicts
    .flatMap(([verdict, row]) =>
      row && Number(row.proposed) > 0 ? [`${row.proposed} ${verdict}`] : [],
    )
    .join(", ");
  const totals =
    review.saved === review.proposed
      ? `Verdict totals are unchanged: ${counts}; ${review.proposed} ${review.proposed === "1" ? "result needs" : "results need"} review.`
      : `Verdict totals are unchanged: ${counts}; results needing review ${review.saved} → ${review.proposed}.`;
  const rises = rows.flatMap((row) => {
    const match = /^(.+) flagged \((?:shipped|unshipped)\)$/.exec(row.label);
    return match && row.changed && Number(row.proposed) > Number(row.saved)
      ? [`${match[1]} rises from ${row.saved} to ${row.proposed}.`]
      : [];
  });
  return [totals, reviewChange(customers).line, ...rises].join(" ");
}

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
  nested,
}: {
  entry: ChangedMeasurement;
  policy: Model;
  incomplete: boolean;
  nested: boolean;
}) {
  const { unit, lower, upper, U, k, decisionRule } = entry.recorded;
  const Heading = nested ? "h5" : "h4";
  const Subheading = nested ? "h6" : "h5";
  return (
    <div className="amend-detail">
      <Heading>{entry.id}</Heading>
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
            <Subheading>Failed calibration {result.failureId}</Subheading>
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
export function Amendment({
  comparison,
  nested = false,
}: {
  comparison: AmendmentComparison;
  /** Renders every heading one level lower, under an enclosing h3. */
  nested?: boolean;
}) {
  const id = useId();
  const Title = nested ? "h4" : "h3";
  const Subheading = nested ? "h5" : "h4";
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
      <Subheading>
        {exchanged ? "Exchanged readings" : "Changed measurements"}
      </Subheading>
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
          <Detail
            entry={chosen}
            policy={policy}
            incomplete={incomplete}
            nested={nested}
          />
        )}
      </div>
    </>
  );
  return (
    <section className="amendment" aria-labelledby={`${id}-title`}>
      <Title id={`${id}-title`}>Saved evidence vs Proposed evidence</Title>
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
                      ? (unchangedTotals(failure.rows, failure.customers) ??
                        "This correction changes the consequences marked above.")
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

type OutcomeState =
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "ready"; comparisons: AmendmentComparison[] };

const OUTCOME_HEADINGS: Partial<Record<Overall, string>> = {
  "now fails": "Fail",
  indeterminate: "Indeterminate",
  "still conforms": "Conform",
};

const TOTALS = [
  "Still conforms",
  "Now fails",
  "Indeterminate",
  "Measurements needing review",
];

function OutcomeColumn({
  comparison,
  headingId,
}: {
  comparison: AmendmentComparison;
  headingId: string;
}) {
  const exchanged = comparison.exchanged ?? [];
  const challenge =
    exchanged.find((entry) => entry.id === CHALLENGE_READING) ?? exchanged[0];
  const challengeFailure = SAMPLES["mass-v3"].failureId;
  const verdict =
    challenge?.results.find(({ failureId }) => failureId === challengeFailure) ??
    challenge?.results[0];
  const overall = verdict?.proposed?.result.overall;
  const heading = (overall && OUTCOME_HEADINGS[overall]) ?? overall ?? "Outcome";
  const tone =
    overall === "now fails"
      ? "fails"
      : overall === "indeterminate"
        ? "indeterminate"
        : overall === "still conforms"
          ? "conforms"
          : "";
  const pair = exchanged.map((entry) => entry.id).join(" ↔ ");
  const failure =
    comparison.failures.find((entry) => entry.failureId === challengeFailure) ??
    comparison.failures[0];
  if (!failure || !("rows" in failure)) {
    const message =
      failure && "error" in failure
        ? `The look-back for ${failure.failureId} cannot be computed: ${failure.error}`
        : "The outcome could not be computed for this exchange.";
    return (
      <article
        className={`three-outcome-column${tone ? ` three-outcome-column-${tone}` : ""}`}
        aria-labelledby={headingId}
      >
        <p className="three-outcome-pair">{pair}</p>
        <h3 id={headingId} className={`three-outcome-heading${tone ? ` ${tone}` : ""}`}>
          {heading}
        </h3>
        <p className="problem" role="alert">
          {message}
        </p>
      </article>
    );
  }
  const { rows } = failure;
  const rowFor = (label: string) => {
    const row = rows.find((entry) => entry.label === label);
    if (!row) throw new Error(`The comparison did not report "${label}".`);
    return row;
  };
  const change = reviewChange(failure.customers);
  const approvals = rows.filter(
    (row) =>
      row.kind === "approval" &&
      !(row.saved === "None recorded" && row.proposed === "None recorded"),
  );
  return (
    <article
      className={`three-outcome-column${tone ? ` three-outcome-column-${tone}` : ""}`}
      aria-labelledby={headingId}
    >
      <p className="three-outcome-pair">{pair}</p>
      <h3 id={headingId} className={`three-outcome-heading${tone ? ` ${tone}` : ""}`}>
        {heading}
      </h3>
      {overall && (
        <p className="three-outcome-verdict">
          {challenge?.id} after exchange: {overall}
        </p>
      )}
      <h4 className="three-outcome-label">Totals after exchange</h4>
      <dl className="three-outcome-totals">
        {TOTALS.map((label) => (
          <div key={label} className="three-outcome-stat">
            <dt>{label}</dt>
            <dd>{rowFor(label).proposed}</dd>
          </div>
        ))}
      </dl>
      <div
        className={`three-outcome-customers${change.changed ? " three-outcome-customers-changed" : ""}`}
      >
        <p className="three-outcome-customers-label">
          {change.changed
            ? "Customer review list changes"
            : "Customer review list unchanged"}
        </p>
        <p className="three-outcome-customers-line">{change.line}</p>
      </div>
      {approvals.length > 0 && (
        <ul className="three-outcome-approvals" aria-label="Approval after exchange">
          {approvals.map((row) => (
            <li
              key={row.label}
              className={row.changed ? "three-outcome-approval-changed" : undefined}
            >
              {row.changed
                ? `${row.label}: ${row.saved} → ${row.proposed}`
                : `${row.label}: ${row.proposed}`}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** The three preset exchanges side by side, each read from its engine preview. */
export function ThreeOutcomes({
  comparisons,
}: {
  comparisons: AmendmentComparison[];
}) {
  const id = useId();
  return (
    <div
      className="three-outcome"
      role="region"
      aria-label="Three exchange outcomes side by side"
    >
      <p className="three-outcome-caption">
        Each column previews one preset exchange from the saved evidence.
        Read-only: nothing is saved.
      </p>
      <ol className="three-outcome-grid" aria-label="Exchange outcomes">
        {comparisons.map((comparison, index) => (
          <li
            key={comparison.exchanged?.map((entry) => entry.id).join("↔") ?? index}
            className="three-outcome-item"
          >
            <OutcomeColumn comparison={comparison} headingId={`${id}-${index}`} />
          </li>
        ))}
      </ol>
    </div>
  );
}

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
  const [outcomes, setOutcomes] = useState<OutcomeState>();
  const sequence = useRef(0);
  const readings = results.filter((row) => row.instrumentId === "BAL-01");
  const lots = new Map(readings.map((row) => [row.measurementId, row.lot]));
  const partners = readings.filter((row) => row.lot !== lots.get(first));
  const presetPartners = PRESETS.map((suffix) => `GP-BAL01-${suffix}`).filter(
    (partner) =>
      lots.has(CHALLENGE_READING) &&
      lots.has(partner) &&
      lots.get(CHALLENGE_READING) !== lots.get(partner),
  );
  if (new Set(lots.values()).size < 2) return null;

  function choose(left: string, right: string) {
    ++sequence.current;
    setFirst(left);
    setSecond(right);
    setState(undefined);
    setOutcomes(undefined);
  }

  async function preview(left: string, right: string) {
    setFirst(left);
    setSecond(right);
    const request = ++sequence.current;
    setOutcomes(undefined);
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

  async function compareOutcomes() {
    setFirst(CHALLENGE_READING);
    setSecond("");
    const request = ++sequence.current;
    setState(undefined);
    setOutcomes({ kind: "pending" });
    try {
      const comparisons = await Promise.all(
        presetPartners.map((partner) =>
          client.request<AmendmentComparison>("previewAmendment", {
            revision,
            exchange: [CHALLENGE_READING, partner],
          }),
        ),
      );
      if (request !== sequence.current) return;
      if (comparisons.some((comparison) => comparison.revision !== revision))
        throw new Error(
          "The lab changed. Reload before previewing the exchange.",
        );
      setOutcomes({ kind: "ready", comparisons });
    } catch (problem: unknown) {
      if (request === sequence.current)
        setOutcomes({
          kind: "error",
          message:
            problem instanceof Error
              ? problem.message
              : "The three outcomes could not be previewed. Try again.",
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
        Compare the three presets side by side, or explore any two BAL-01
        readings from different lots in a read-only preview.
      </p>
      <fieldset disabled={busy}>
        <legend className="sr-only">BAL-01 readings</legend>
        <div className="actions">
          {presetPartners.length === PRESETS.length && (
            <button
              type="button"
              className="primary"
              onClick={() => void compareOutcomes()}
            >
              Compare all three outcomes side by side
            </button>
          )}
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
        {outcomes?.kind === "pending" && (
          <p className="muted">
            Comparing all three outcomes with the saved evidence…
          </p>
        )}
        {state?.kind === "ready" && (
          <p className="sr-only">Exchange preview ready.</p>
        )}
        {outcomes?.kind === "ready" && (
          <p className="sr-only">Three exchange outcomes ready side by side.</p>
        )}
      </div>
      {state?.kind === "error" && (
        <p className="problem" role="alert">
          {state.message}
        </p>
      )}
      {outcomes?.kind === "error" && (
        <p className="problem" role="alert">
          {outcomes.message}
        </p>
      )}
      {outcomes?.kind === "ready" && (
        <ThreeOutcomes comparisons={outcomes.comparisons} />
      )}
      {state?.kind === "ready" && (
        <Amendment key={sequence.current} comparison={state.comparison} />
      )}
    </section>
  );
}

type SwapCensusPair = {
  left: string;
  right: string;
  lots: string;
  category: string;
  verdictsChanged: boolean;
  reviewChanged: boolean;
  customersChanged: boolean;
};

type SwapFilter = "all" | "flagged" | "customers" | "none";

const SWAP_CENSUS = census.pairs as SwapCensusPair[];
const SWAP_TOTAL = SWAP_CENSUS.length;
const SWAP_FLAGGED_CHANGED = SWAP_CENSUS.filter(
  (pair) => pair.reviewChanged,
).length;
const SWAP_CUSTOMERS_CHANGED = SWAP_CENSUS.filter(
  (pair) => pair.customersChanged,
).length;

const SWAP_FILTERS: {
  value: SwapFilter;
  label: string;
  keep: (pair: SwapCensusPair) => boolean;
}[] = [
  { value: "all", label: "All", keep: () => true },
  {
    value: "flagged",
    label: "Changes flagged readings",
    keep: (pair) => pair.reviewChanged,
  },
  {
    value: "customers",
    label: "Changes shipped customers",
    keep: (pair) => pair.customersChanged,
  },
  {
    value: "none",
    label: "No change (negative controls)",
    keep: (pair) =>
      !pair.verdictsChanged && !pair.reviewChanged && !pair.customersChanged,
  },
];

const atlasKey = (pair: { left: string; right: string }) =>
  `${pair.left} ↔ ${pair.right}`;

type AtlasState =
  | { kind: "pending"; key: string }
  | { kind: "error"; key: string; message: string }
  | { kind: "ready"; key: string; comparison: AmendmentComparison };

/**
 * A collapsed, read-only census of every cross-lot exchange between in-scope
 * BAL-01 readings of the original mass-v3 sample; each keeps the verdict
 * totals. Choosing a pair reuses the engine-backed exchange preview on the
 * saved evidence; nothing is saved, held or released. The look-back evidence
 * hash covers the whole lab and the policy, so any saved edit shows the note.
 */
export function SwapAtlas({
  client,
  revision,
  hash,
  busy,
}: {
  client: Client;
  revision: string;
  /** The saved mass-v3 look-back's evidence hash. */
  hash: string;
  busy: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<SwapFilter>("all");
  const [selected, setSelected] = useState<string>();
  const [state, setState] = useState<AtlasState>();
  const sequence = useRef(0);
  const visible = SWAP_CENSUS.filter(
    (pair) => SWAP_FILTERS.find((entry) => entry.value === filter)!.keep(pair),
  );

  async function preview(pair: SwapCensusPair) {
    const key = atlasKey(pair);
    const request = ++sequence.current;
    setSelected(key);
    setState({ kind: "pending", key });
    try {
      const comparison = await client.request<AmendmentComparison>(
        "previewAmendment",
        { revision, exchange: [pair.left, pair.right] },
      );
      if (request !== sequence.current) return;
      if (comparison.revision !== revision)
        throw new Error(
          "The lab changed. Reload before previewing the exchange.",
        );
      setState({ kind: "ready", key, comparison });
    } catch (problem: unknown) {
      if (request === sequence.current)
        setState({
          kind: "error",
          key,
          message:
            problem instanceof Error
              ? problem.message
              : "The exchange could not be previewed. Try again.",
        });
    }
  }

  const failure =
    state?.kind === "ready"
      ? (state.comparison.failures.find(
          (entry) =>
            entry.failureId === SAMPLES["mass-v3"].failureId && "rows" in entry,
        ) ?? state.comparison.failures.find((entry) => "rows" in entry))
      : undefined;
  const change = failure && "rows" in failure ? reviewChange(failure.customers) : undefined;

  return (
    <details
      className="swap-atlas"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <h3>How often do totals hide the wrong decision?</h3> Of all{" "}
        {SWAP_TOTAL} cross-lot exchanges between in-scope BAL-01 readings in
        the original sample, every one keeps the verdict totals;{" "}
        {SWAP_FLAGGED_CHANGED} change which readings need review and{" "}
        {SWAP_CUSTOMERS_CHANGED} change which shipped customers need review.
      </summary>
      {open && (
        <div className="swap-atlas-body">
          {hash !== MASS_V3_ORIGINAL_HASH && (
            <p className="swap-atlas-note">
              Your saved evidence differs from the original sample. The
              consequence column and filters describe the original sample; each
              preview runs on your saved evidence, so the two can disagree. To
              see the original consequences, open this explorer on a freshly
              created sample before any record, correction, onset or policy
              change is saved.
            </p>
          )}
          <p className="muted">
            Census of the original fictional mass-v3 sample under the Step
            policy. Each exchange swaps the recorded values of two in-scope
            BAL-01 readings from different lots and keeps the verdict totals at
            49 conforming, 8 failing and 8 indeterminate. Pick a pair to preview
            it against the current saved evidence. Read-only: nothing is saved,
            held or released.
          </p>
          <fieldset className="swap-atlas-filter">
            <legend>Filter exchanges</legend>
            {SWAP_FILTERS.map(({ value, label }) => (
              <label key={value}>
                <input
                  type="radio"
                  name={`${id}-filter`}
                  value={value}
                  checked={filter === value}
                  disabled={busy}
                  onChange={() => setFilter(value)}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <p className="muted" role="status">
            Showing {visible.length} of {SWAP_TOTAL} exchanges.
          </p>
          <div className="table-scroll">
            <table className="swap-atlas-table">
              <caption>
                Fictional cross-lot exchanges between in-scope BAL-01 readings,
                each keeping the verdict totals on the original sample
              </caption>
              <thead>
                <tr>
                  <th scope="col">Exchange</th>
                  <th scope="col">Lots</th>
                  <th scope="col">Consequence on the original sample</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((pair) => {
                  const key = atlasKey(pair);
                  const active = selected === key;
                  return (
                    <tr
                      key={key}
                      className={active ? "swap-atlas-active" : undefined}
                    >
                      <th scope="row">
                        <button
                          type="button"
                          aria-pressed={active}
                          aria-controls={`${id}-preview`}
                          disabled={busy}
                          onClick={() => void preview(pair)}
                        >
                          {key}
                        </button>
                      </th>
                      <td>{pair.lots}</td>
                      <td>{pair.category}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div id={`${id}-preview`} className="swap-atlas-preview">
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
              <>
                {change && (
                  <div
                    className={`three-outcome-customers${change.changed ? " three-outcome-customers-changed" : ""}`}
                  >
                    <p className="three-outcome-customers-label">
                      {change.changed
                        ? "Customer review list changes"
                        : "Customer review list unchanged"}
                    </p>
                    <p className="three-outcome-customers-line">{change.line}</p>
                  </div>
                )}
                <Amendment
                  key={state.key}
                  comparison={state.comparison}
                  nested
                />
              </>
            )}
          </div>
        </div>
      )}
    </details>
  );
}
