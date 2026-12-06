import { useEffect, useRef, useState } from "react";
import type {
  LookBackReport,
  MeasurementResult,
  Model,
  Overall,
} from "../../../shared/engine.ts";
import type {
  FullEvidence,
  PanelView,
  StoredEvidence,
} from "../../src/service.ts";
import type { LotContainmentView } from "../../src/containment.ts";

export type ContainmentAction = "holdLot" | "draftNotice" | "signRelease";
/** Loads a run's complete computed evidence, or one complete remote input when `receipt` is given. */
export type EvidenceLoader = (
  hash: string,
  receipt?: string,
) => Promise<FullEvidence>;
export type PanelData = PanelView & {
  containment?: { holds: LotContainmentView[] };
};

export const MODELS: Model[] = ["step", "linear", "bounded"];
const VERDICTS: Overall[] = [
  "still conforms",
  "now fails",
  "indeterminate",
  "not made worse",
  "not accepted at release",
];
const classes: Record<Overall, string> = {
  "still conforms": "conforms",
  "now fails": "fails",
  indeterminate: "indeterminate",
  "not made worse": "unchanged",
  "not accepted at release": "rejected",
};
export const number = (value: number) =>
  value.toLocaleString("en-GB", { maximumSignificantDigits: 12 });
const date = (value: string) =>
  new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const range = (values: [number, number]) =>
  values[0] === values[1]
    ? number(values[0])
    : `${number(values[0])} to ${number(values[1])}`;

function Chain({ report }: { report: LookBackReport }) {
  function branch(path: string[]) {
    const id = path.at(-1)!;
    const children = [
      ...new Set(
        report.exposures
          .filter(
            (entry) =>
              path.every((part, i) => entry.path[i] === part) &&
              entry.path.length > path.length,
          )
          .map((entry) => entry.path[path.length]),
      ),
    ];
    const count = report.results.filter((row) =>
      row.paths.some((route) =>
        path.every((part, index) => route[index] === part),
      ),
    ).length;
    return (
      <li key={path.join("/")}>
        <div className="chain-node">
          <strong>{id}</strong>
          <span>{count} measurements</span>
        </div>
        {children.length > 0 && (
          <ul>{children.map((child) => branch([...path, child]))}</ul>
        )}
      </li>
    );
  }
  return (
    <section className="chain" aria-labelledby="chain-title">
      <h2 id="chain-title">Traceability chain</h2>
      <ul>{branch([report.failure.instrumentId])}</ul>
    </section>
  );
}

function Timeline({
  report,
  selectedId,
  onSelect,
}: {
  report: LookBackReport;
  selectedId: string;
  onSelect(id: string): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const times = report.results.map((row) => Date.parse(row.at));
  const from = Math.min(
    ...report.exposures.flatMap((entry) =>
      entry.from ? [Date.parse(entry.from)] : [],
    ),
    ...times,
    Date.parse(report.failure.at),
  );
  const to = Math.max(Date.parse(report.failure.at), ...times);
  const position = (time: number) =>
    ((time - from) / (to - from || 1)) * Math.max(0, width - 44);
  const instruments = [
    ...new Set(report.exposures.map((entry) => entry.instrumentId)),
  ];
  return (
    <section className="timeline" aria-labelledby="timeline-title">
      <h2 id="timeline-title">Measurement timeline</h2>
      <div className="verdict-counts" aria-live="polite">
        {VERDICTS.filter((verdict) => report.counts[verdict] > 0).map(
          (verdict) => (
            <span className={classes[verdict]} key={verdict}>
              <i aria-hidden="true" className={`dot ${classes[verdict]}`} />
              {report.counts[verdict]} {verdict}
            </span>
          ),
        )}
      </div>
      <div className="timeline-axis">
        <time dateTime={new Date(from).toISOString()}>
          {date(new Date(from).toISOString())}
        </time>
        <span>Failure {date(report.failure.at)}</span>
        {to > Date.parse(report.failure.at) && (
          <time dateTime={new Date(to).toISOString()}>
            {date(new Date(to).toISOString())}
          </time>
        )}
      </div>
      <div ref={ref}>
        {instruments.map((id) => {
          const rows = report.results
            .filter((row) => row.instrumentId === id)
            .sort(
              (a, b) =>
                Date.parse(a.at) - Date.parse(b.at) ||
                a.measurementId.localeCompare(b.measurementId),
            );
          const lanes: number[] = [];
          const points = rows.map((row) => {
            const x = position(Date.parse(row.at));
            let lane = lanes.findIndex((last) => x - last >= 44);
            if (lane < 0) lane = lanes.length;
            lanes[lane] = x;
            return { row, x, lane };
          });
          return (
            <div className="timeline-instrument" key={id}>
              <strong>{id}</strong>
              <div
                className="timeline-track"
                style={{ height: Math.max(44, lanes.length * 44) }}
              >
                <div
                  className="failure-marker"
                  aria-hidden="true"
                  style={{ left: position(Date.parse(report.failure.at)) + 22 }}
                />
                {points.map(({ row, x, lane }) => (
                  <button
                    key={row.measurementId}
                    type="button"
                    className="measurement-dot"
                    style={{ left: x, top: lane * 44 }}
                    aria-label={`${row.measurementId}, ${date(row.at)}, ${row.overall} under ${report.policy} policy`}
                    aria-pressed={row.measurementId === selectedId}
                    data-verdict={row.overall}
                    onClick={() => onSelect(row.measurementId)}
                    title={`${row.measurementId}: ${row.overall}`}
                  >
                    <i
                      aria-hidden="true"
                      className={`dot ${classes[row.overall]}`}
                    />
                  </button>
                ))}
                {rows.length === 0 && (
                  <span className="no-measurements">
                    No direct measurements
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <label className="measurement-picker">
        Inspect measurement
        <select
          value={selectedId}
          onChange={(event) => onSelect(event.target.value)}
        >
          {report.results.map((row) => (
            <option key={row.measurementId} value={row.measurementId}>
              {row.measurementId} · {date(row.at)} · {row.overall}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}

export function Arithmetic({ row }: { row: MeasurementResult }) {
  const rule = row.decisionRule;
  const band = rule.kind === "guarded" ? rule.guardBand : 0;
  return (
    <section className="arithmetic" aria-labelledby="arithmetic-title">
      <h2 id="arithmetic-title">{row.measurementId}</h2>
      <p className="muted">
        {row.instrumentId} · {date(row.at)} · Lot {row.lot}
      </p>
      <dl className="measurement-facts">
        <div>
          <dt>Recorded v</dt>
          <dd>
            {number(row.value)} {row.unit}
          </dd>
        </div>
        <div>
          <dt>Measurement U</dt>
          <dd>
            {number(row.U)} {row.unit}, k = {number(row.k)}
          </dd>
        </div>
        <div>
          <dt>Specification</dt>
          <dd>
            {number(row.lower)} to {number(row.upper)} {row.unit}
          </dd>
        </div>
        <div>
          <dt>Agreed rule</dt>
          <dd>
            {rule.kind === "guarded"
              ? `Guarded, band ${number(band)} ${row.unit}`
              : "Simple acceptance"}
          </dd>
        </div>
      </dl>
      <p className="formula">
        Correction = −b; corrected = v − b; U′ = k √((U/k)² + uᵦ²).
      </p>
      <table className="model-table">
        <caption>
          Engine arithmetic in {row.unit}; expanded coverage uses k ={" "}
          {number(row.k)}.
        </caption>
        <thead>
          <tr>
            <th scope="col">Onset</th>
            <th scope="col">Correction −b</th>
            <th scope="col">Corrected v − b</th>
            <th scope="col">U′</th>
            <th scope="col">Coverage interval</th>
            <th scope="col">Model verdict</th>
          </tr>
        </thead>
        <tbody>
          {MODELS.map((model) => {
            const result = row.models[model];
            return (
              <tr key={model}>
                <th scope="row">{model}</th>
                <td data-label="Correction −b">
                  {range([-result.bias[1], -result.bias[0]])}
                </td>
                <td data-label="Corrected v − b">{range(result.corrected)}</td>
                <td data-label="U′">{range(result.U)}</td>
                <td data-label="Coverage interval">{range(result.interval)}</td>
                <td data-label="Model verdict" className={result.verdict}>
                  {result.verdict}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted">
        Acceptance limits: {number(row.lower + band)} to{" "}
        {number(row.upper - band)} {row.unit}. Failure limits:{" "}
        {number(row.lower - band)} to {number(row.upper + band)} {row.unit}.
        Overall verdict also considers bounded coverage and the original release
        decision.
      </p>
    </section>
  );
}

const characters = (text: string) => number([...text].length);

function StoredEvidenceList({
  evidence,
  currentHash,
  loadEvidence,
}: {
  evidence: StoredEvidence[];
  currentHash?: string;
  loadEvidence?: EvidenceLoader;
}) {
  const [complete, setComplete] = useState<Record<string, FullEvidence>>({});
  const inFlight = useRef(new Set<string>());
  const [loading, setLoading] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<Record<string, string>>({});
  async function expand(hash: string, receipt?: string) {
    const key = `${hash}:${receipt ?? "computed"}`;
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setLoading(new Set(inFlight.current));
    setFailed(({ [key]: _, ...rest }) => rest);
    try {
      const value = await loadEvidence!(hash, receipt);
      setComplete((current) => ({ ...current, [key]: value }));
    } catch (problem: unknown) {
      setFailed((current) => ({
        ...current,
        [key]:
          problem instanceof Error
            ? problem.message
            : "The complete evidence could not be loaded. Retry.",
      }));
    } finally {
      inFlight.current.delete(key);
      setLoading(new Set(inFlight.current));
    }
  }
  function shortenedNote(note: string, hash: string, receipt?: string) {
    const key = `${hash}:${receipt ?? "computed"}`;
    return (
      <>
        <p className="muted">
          <span>Shortened for the panel: {note}</span>{" "}
          <button
            type="button"
            disabled={!loadEvidence || loading.has(key)}
            onClick={() => void expand(hash, receipt)}
          >
            Show complete evidence
          </button>
        </p>
        {failed[key] && <p role="alert">{failed[key]}</p>}
      </>
    );
  }
  if (evidence.length === 0) return null;
  return (
    <section
      className="stored-evidence"
      aria-labelledby="stored-evidence-title"
    >
      <h2 id="stored-evidence-title">Stored evidence</h2>
      <p className="muted">
        The evidence behind the look-back comments on this work item, with every
        confirmer and every context and procedure citation.
        {evidence.some(
          (entry) =>
            entry.computedShortened ||
            entry.inputs.some((input) => input.shortened),
        )
          ? " Long evidence is shortened here and opens in full on request."
          : ""}
      </p>
      {evidence.map((entry) => {
        const computed = complete[`${entry.hash}:computed`];
        return (
          <details key={entry.hash} open={entry.hash === currentHash}>
            <summary>
              Run {entry.hash.slice(0, 12)}
              {entry.hash === currentHash ? " (current policy)" : ""} ·{" "}
              {entry.confirmers.length} confirmer
              {entry.confirmers.length === 1 ? "" : "s"}
            </summary>
            <p className="hash">Evidence hash: {entry.hash}</p>
            {entry.computed !== undefined && (
              <pre className="evidence-text">
                {computed && "computed" in computed
                  ? computed.computed
                  : entry.computed}
              </pre>
            )}
            {entry.computedShortened &&
              !computed &&
              shortenedNote(
                `showing ${characters(entry.computed ?? "")} of ${number(entry.computedShortened.characters)} characters.`,
                entry.hash,
              )}
            {entry.inputs.map((input, index) => {
              const cut = input.shortened;
              const full = cut && complete[`${entry.hash}:${cut.receipt}`];
              const shown = full && !("computed" in full) ? full : input;
              return (
                <figure key={index}>
                  <figcaption>{shown.headline}</figcaption>
                  <pre className="evidence-text">{shown.evidence}</pre>
                  {cut &&
                    !full &&
                    shortenedNote(
                      cut.headlineCharacters === undefined
                        ? `showing ${characters(input.evidence)} of ${number(cut.characters)} characters.`
                        : `showing ${characters(input.headline)} of ${number(cut.headlineCharacters)} headline characters and ${characters(input.evidence)} of ${number(cut.characters)} evidence characters.`,
                      entry.hash,
                      cut.receipt,
                    )}
                </figure>
              );
            })}
            {entry.confirmers.length > 0 && (
              <>
                <h3>Confirmed by (Atlassian account ids)</h3>
                <ul>
                  {entry.confirmers.map((id) => (
                    <li key={id}>{id}</li>
                  ))}
                </ul>
              </>
            )}
          </details>
        );
      })}
    </section>
  );
}

export function Panel({
  data,
  openIssue,
  busy = false,
  onContainment,
  loadEvidence,
}: {
  data: PanelData;
  openIssue(key: string): void;
  busy?: boolean;
  onContainment?(action: ContainmentAction, lotId: string): void;
  loadEvidence?: EvidenceLoader;
}) {
  const [selectedModel, setSelectedModel] = useState<Model>(
    data.settings.policy,
  );
  const [selectedId, setSelectedId] = useState(
    data.report?.results.find((row) => row.overall === "now fails")
      ?.measurementId ??
      data.report?.results[0]?.measurementId ??
      "",
  );
  if (!data.report || !data.reports)
    return (
      <>
        <div className="empty">
          <h1>No failed calibration on this item</h1>
          <p>Open a Calibration item marked failed in the configured lab.</p>
        </div>
        <StoredEvidenceList
          evidence={data.evidence}
          loadEvidence={loadEvidence}
        />
      </>
    );
  const report = data.reports[selectedModel];
  const selected =
    report.results.find((row) => row.measurementId === selectedId) ??
    report.results.find((row) => row.overall === "now fails") ??
    report.results[0];
  const instrument = data.lab.instruments.find(
    (item) => item.id === report.failure.instrumentId,
  )!;
  return (
    <>
      <header className="failure-heading">
        <h1>Look-back: {report.failure.instrumentId}</h1>
        <p>
          Failed {date(report.failure.at)} · as-found{" "}
          {number(report.failure.asFound)} ± {number(report.failure.asFoundU)}{" "}
          {instrument.unit} · k = {report.failure.k ?? 2}
        </p>
      </header>
      <fieldset className="onset">
        <legend>Onset model</legend>
        {MODELS.map((model) => (
          <label
            key={model}
            className={model === selectedModel ? "selected" : ""}
          >
            <input
              type="radio"
              name="onset"
              value={model}
              checked={selectedModel === model}
              aria-label={`${model[0].toUpperCase() + model.slice(1)}${model === data.settings.policy ? " (policy)" : ""}`}
              onChange={() => setSelectedModel(model)}
            />
            {model[0].toUpperCase() + model.slice(1)}
            {model === data.settings.policy && (
              <span className="policy">Policy</span>
            )}
          </label>
        ))}
      </fieldset>
      <div className="lookback-grid">
        <Chain report={report} />
        <Timeline
          report={report}
          selectedId={selected?.measurementId ?? ""}
          onSelect={setSelectedId}
        />
      </div>
      {selected ? (
        <Arithmetic row={selected} />
      ) : (
        <p>No measurements fall in this look-back window.</p>
      )}
      <section aria-labelledby="lots-title">
        <h2 id="lots-title">Lots and customers</h2>
        <table className="lots-table">
          <thead>
            <tr>
              <th scope="col">Lot</th>
              <th scope="col">Customer</th>
              <th scope="col">Measurements</th>
              <th scope="col">Verdict</th>
              <th scope="col">Disposition</th>
            </tr>
          </thead>
          <tbody>
            {report.lots.map((lot) => {
              const mapped = data.lots.find((entry) => entry.id === lot.lot);
              const state = data.containment?.holds.find(
                (entry) => entry.lotId === lot.lot,
              );
              const record = data.records.find(
                (entry) =>
                  entry.record.kind === "lot" &&
                  entry.record.data.id === lot.lot,
              )?.record;
              return (
                <tr key={lot.lot}>
                  <th scope="row">
                    {mapped?.issueKey ? (
                      <button
                        className="text-button"
                        onClick={() => openIssue(mapped.issueKey!)}
                      >
                        {lot.lot}
                      </button>
                    ) : (
                      lot.lot
                    )}
                  </th>
                  <td data-label="Customer">
                    {record?.kind === "lot"
                      ? record.data.customer
                      : "Customer not recorded"}
                  </td>
                  <td data-label="Measurements">{lot.measurements}</td>
                  <td data-label="Verdict" className={classes[lot.verdict]}>
                    {lot.verdict}
                  </td>
                  <td data-label="Disposition">
                    {state?.held && (
                      <p>
                        {state.approved
                          ? "Held · second signature recorded"
                          : "Held · awaiting second signature"}
                      </p>
                    )}
                    <div className="actions">
                      <button
                        type="button"
                        disabled={busy || !onContainment || !state}
                        onClick={() => onContainment?.("holdLot", lot.lot)}
                      >
                        {state?.held ? "Repair hold" : "Hold"}
                      </button>
                      <button
                        type="button"
                        disabled={busy || !onContainment || !state}
                        onClick={() => onContainment?.("draftNotice", lot.lot)}
                      >
                        Draft notice
                      </button>
                      {state?.held && (
                        <button
                          type="button"
                          disabled={busy || !onContainment || !state.maySign}
                          onClick={() =>
                            onContainment?.("signRelease", lot.lot)
                          }
                        >
                          Sign release
                        </button>
                      )}
                      {state?.noticeIssueKey && (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => openIssue(state.noticeIssueKey!)}
                        >
                          Open draft {state.noticeIssueKey}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="muted">
          Holds and notices use the saved {data.settings.policy} policy. Release
          requires a second person's signature. Notices are drafts for a human
          to send.
        </p>
      </section>
      <details className="assumptions">
        <summary>Evidence and assumptions</summary>
        <ul>
          {report.assumptions.map((assumption, index) => (
            <li key={index}>{assumption}</li>
          ))}
        </ul>
        <p className="hash">Evidence hash: {report.hash}</p>
      </details>
      <StoredEvidenceList
        evidence={data.evidence}
        currentHash={data.report.hash}
        loadEvidence={loadEvidence}
      />
    </>
  );
}
