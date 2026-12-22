import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { decimalSumText } from "../../../shared/decimal.ts";
import type {
  Lab,
  LookBackReport,
  MeasurementResult,
  Model,
  ModelResult,
  Overall,
  Verdict,
} from "../../../shared/engine.ts";

import type { MappedRecord } from "../../src/database.ts";
import type {
  FullEvidence,
  PanelView,
  StoredEvidence,
} from "../../src/service.ts";
import type {
  ContainmentView,
  GateStatus,
  LotContainmentView,
  OnsetView,
  WorkflowProtection,
} from "../../src/containment.ts";
import { ONSET_REAPPROVAL, isReleaseStatus, releaseStatusesOf, type OnsetCalibration } from "../../src/records.ts";
import type { OnsetCandidate } from "../../src/service.ts";
import { Glossary, UncertaintyLines, UncertaintyNotes } from "./CaseImport.tsx";
import { ImpactRecord, protectionText } from "./Impact.tsx";
import { NO_CUSTOMER } from "./impact-record.ts";
import { Challenge, challengeApplies } from "./Challenge.tsx";
import { CorrectionChanges } from "./Reversal.tsx";
import {
  decisionDelta,
  type DecisionDeltaSummary,
  type CurrentEvidence,
} from "./DecisionDelta.tsx";
import { Chip, Dated, Icon, Plate, lotState, sourceState, type State } from "./Status.tsx";
import { RELEASE_ESCALATION, reportFlagsLot, reviewGuidance } from "./escalation.ts";
import { consequence, date, indeterminateMeaning, list, modelAgreement, needsReview, number, onsetMeaning, ONSETS, windowMeaning } from "./lookback.ts";
import {
  WhatIf,
  useInvestigation,
  type InvestigationProps,
} from "./WhatIf.tsx";

export { consequence, needsReview, number, ONSETS } from "./lookback.ts";

export type ContainmentAction =
  | "holdLot"
  | "draftNotice"
  | "recoverNotice"
  | "withdrawNotice"
  | "signRelease";
/** What the lot's own panel can do for one source calibration (one cause). */
export type LotAction = "holdLot" | "signRelease" | "clearStaleHold";
/** Loads a run's complete computed evidence, or one complete remote input when `receipt` is given. */
export type EvidenceLoader = (
  hash: string,
  receipt?: string,
) => Promise<FullEvidence>;
export type PanelData = PanelView & {
  containment?: ContainmentView;
  protection?: WorkflowProtection;
};
/** What the panel can ask for to save an onset from a linked ticket. */
export type OnsetAction = {
  proposal?: NonNullable<OnsetView["proposal"]>;
  pending?: OnsetView["pending"];
  busy: boolean;
  propose?(candidate: OnsetCandidate, rationale: string): void;
  restore?(rationale: string): void;
  approve?(generation: string): void;
};

export type OnsetActionInput = { issueKey?: string; generation?: string; rationale?: string; restore?: true; fingerprint?: string };
/** The sample's fictional technician: a fixture, not an account. */
const FIXTURE_ACCOUNT = "asfound-fixture-technician";
const who = (account: string, approval = false) => {
  if (account === FIXTURE_ACCOUNT)
    return "the fictional sample technician (a fixture, not a real person)";
  if (account === "asfound-erased-holder") return "Erased account";
  return approval ? "a different Jira user" : "a Jira user";
};

export const MODELS: Model[] = ["step", "linear", "bounded"];
/** Plain names for the onset models, shown with the engine name where both matter. */
/** What the saved evidence requires for the lot's disposition. */
const GATE_TEXT: Record<GateStatus, string> = {
  clear: "No hold needed for this look-back. The lot is not flagged.",
  "no-hold": "This flagged lot has no hold. Release requires a hold and a different person's approval.",
  "awaiting-approval":
    "A different person must approve the hold before release.",
  approved: "Approval applies to this evidence only.",
  stale:
    "The hold or approval is for older evidence. Renew the hold before release.",
  repair: "Repair the hold before release.",
};

/** A flagged lot whose flagged readings have all shipped: the customer decision comes first. */
const SHIPPED_GATE_TEXT =
  "Every flagged reading in this lot has already shipped. Decide whether customers need a notice. A hold is still available.";

/** What the saved evidence requires once the lot is already in a release status. */
const RELEASED_GATE_TEXT: Record<GateStatus, string> = {
  clear: GATE_TEXT.clear,
  "no-hold":
    "This flagged lot has no hold. Place a hold and have a different person approve the current evidence.",
  "awaiting-approval": "A different person must approve the hold.",
  approved: GATE_TEXT.approved,
  stale: RELEASE_ESCALATION,
  repair: "Repair the hold.",
};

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
/** Display only: U′ to 2 significant figures; computed values are unchanged. */
const significant = (value: number) =>
  value.toLocaleString("en-GB", { maximumSignificantDigits: 2 });
const range = (values: [number, number], format = number) =>
  format(values[0]) === format(values[1])
    ? format(values[0])
    : `${format(values[0])} to ${format(values[1])}`;

function onsetSourceLabel(candidate: OnsetCandidate): string {
  if (candidate.source === "jira-link") return "Direct Jira link";
  if (candidate.graphSource === "two-hops")
    return "Teamwork Graph: two links away";
  return "Teamwork Graph: linked";
}

export function correctedValue(
  row: MeasurementResult,
  result: ModelResult,
  format = number,
): string {
  if (result.arithmetic === "approximate")
    return `≈${range(result.corrected, format)}`;
  const low = decimalSumText(row.value, -result.bias[1]);
  const high = decimalSumText(row.value, -result.bias[0]);
  return low === high ? low : `${low} to ${high}`;
}

/** Supporting detail for one area, closed until someone asks for it. */
export function Detail({ about, children }: { about: string; children: ReactNode }) {
  return (
    <details className="detail">
      <summary>
        Show the detail<span className="muted">: {about}</span>
      </summary>
      {children}
    </details>
  );
}

function Chain({ report }: { report: LookBackReport }) {
  const headingId = useId();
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
    <section className="chain" aria-labelledby={headingId}>
      <h2 id={headingId}>Traceability chain</h2>
      <p className="muted">Every instrument that relies on {report.failure.instrumentId}, and how many readings depend on it.</p>
      <ul>{branch([report.failure.instrumentId])}</ul>
    </section>
  );
}

function OnsetReason({
  label,
  submit,
  disabled = false,
}: {
  label: string;
  submit(rationale: string): void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const formId = useId();
  return (
    <>
      <button type="button" className="text-button" aria-expanded={open} aria-controls={open ? formId : undefined} disabled={disabled} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <form id={formId} onSubmit={(event) => {
          event.preventDefault();
          if (disabled) return;
          const field = event.currentTarget.elements.namedItem("rationale") as HTMLTextAreaElement;
          const rationale = field.value.trim();
          if (!rationale) {
            field.setCustomValidity("Enter a written reason.");
            field.reportValidity();
            return;
          }
          submit(rationale);
          setOpen(false);
        }}>
          <label>
            Reason for the onset change{" "}
            <textarea name="rationale" required maxLength={500} onInput={(event) => event.currentTarget.setCustomValidity("")} />
          </label>
          <button type="submit" disabled={disabled}>Send onset proposal</button>
        </form>
      )}
    </>
  );
}

function markerKeys(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target as HTMLButtonElement;
  const key = event.key;
  const step =
    key === "ArrowRight" || key === "ArrowDown" ? 1
      : key === "ArrowLeft" || key === "ArrowUp" ? -1
        : 0;
  if (!step && key !== "Enter") return;
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
  ];
  const next = step
    ? buttons[(buttons.indexOf(target) + step + buttons.length) % buttons.length]
    : target;
  if (step && next === target) return;
  event.preventDefault();
  next.focus();
  next.click();
}

/** After a containment action settles, move focus to its confirmation status. */
function useConfirmationFocus(busy: boolean, blocked: boolean) {
  const state = useRef(0);
  const origin = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!state.current) return;
    if (busy) state.current = 2;
    else {
      const settled = state.current === 2;
      state.current = 0;
      const focused = document.activeElement;
      if (!settled || blocked || (focused !== origin.current && focused !== document.body)) return;
      const status = document.querySelector<HTMLElement>(".notebook-feedback .status");
      if (status?.textContent) status.focus({ preventScroll: true });
    }
  }, [busy, blocked]);
  return () => {
    if (busy || blocked) return;
    state.current = 1;
    origin.current = document.activeElement;
  };
}

function Timeline({
  report,
  model,
  selectedId,
  onSelect,
  candidates = [],
  graph,
  graphTwoHopsPartial,
  graphSkipped,
  pinned,
  onPin,
  saved,
  proposed,
  onPropose,
  proposeDisabled = false,
  openIssue,
}: {
  report: LookBackReport;
  model: Model;
  selectedId: string;
  onSelect(id: string): void;
  candidates?: OnsetCandidate[];
  graph?: "read" | "empty" | "unavailable" | "unchecked";
  graphTwoHopsPartial?: boolean;
  graphSkipped?: number;
  /** The candidate whose marker produced the current preview, if any. */
  pinned?: Pick<OnsetCandidate, "issueKey" | "date">;
  onPin?(candidate: OnsetCandidate): void;
  /** The ticket and date of the saved onset, if one is saved. */
  saved?: { issueKey: string; date: string };
  proposed?: Pick<NonNullable<OnsetView["proposal"]>, "issueKey" | "date" | "summary">;
  onPropose?(candidate: OnsetCandidate, rationale: string): void;
  /** True while linked context is refreshing, so stale proposals cannot be sent. */
  proposeDisabled?: boolean;
  openIssue(key: string): void;
}) {
  const headingId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    if (ref.current?.clientWidth) setWidth(ref.current.clientWidth);
  }, []);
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
    ...candidates.map((entry) => Date.parse(entry.date)),
    Date.parse(report.failure.at),
  );
  const to = Math.max(
    Date.parse(report.failure.at),
    ...times,
    ...candidates.map((entry) => Date.parse(entry.date)),
  );
  const share = (time: number) => (time - from) / (to - from || 1);
  const position = (time: number) =>
    share(time) * Math.max(0, width - 44);
  const left = (time: number, offset = 0) => {
    const ratio = share(time);
    const adjust = ratio * 44 - offset;
    return `calc(${ratio * 100}% ${adjust >= 0 ? "-" : "+"} ${Math.abs(adjust)}px)`;
  };
  const instruments = [
    ...new Set(report.exposures.map((entry) => entry.instrumentId)),
  ];
  const graphCount = candidates.filter(
    (entry) => entry.source === "teamwork-graph",
  ).length;
  const directCount = candidates.length - graphCount;
  const pinnedIndex = candidates.findIndex(
    (entry) => pinned?.issueKey === entry.issueKey && pinned.date === entry.date,
  );
  return (
    <section className="timeline" aria-labelledby={headingId}>
      <h2 id={headingId}>Measurement timeline</h2>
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
        {(candidates.length > 0 ||
          graph ||
          graphTwoHopsPartial) && (
          <div className="onset-events">
            <h3>Linked onset candidates</h3>
            {graph && (
              <p className="muted">
                {graph === "read"
                  ? `Jira links read. Teamwork Graph found ${graphCount} candidate${
                      graphCount === 1 ? "" : "s"
                    } that direct links did not.${
                      graphSkipped
                        ? ` ${graphSkipped} graph items not checked.`
                        : ""
                    } It can omit items without saying so.`
                  : graph === "empty"
                    ? `Teamwork Graph returned nothing, possibly because consent is missing. ${
                        directCount
                          ? "Direct Jira links still show."
                          : "No direct Jira link candidates are shown."
                      }`
                    : graph === "unchecked"
                      ? "Teamwork Graph items could not be checked; Jira links only."
                      : "The investigation is complete using Jira links. Teamwork Graph adds hierarchy context when available."}
              </p>
            )}
            {graphTwoHopsPartial && (
              <p className="muted">
                Some Graph items two links away were not read.
              </p>
            )}
            <div
              className="timeline-track"
              role="group"
              aria-label="Onset candidates"
              style={{ height: candidates.length * 44 }}
              onKeyDown={markerKeys}
            >
              {candidates.map((candidate, index) => (
                <button
                  type="button"
                  className="candidate-marker"
                  key={candidate.issueKey}
                  style={{
                    left: left(Date.parse(candidate.date)),
                    top: index * 44,
                  }}
                  aria-label={`Pin onset to ${candidate.issueKey}`}
                  aria-pressed={
                    pinned?.issueKey === candidate.issueKey &&
                    pinned.date === candidate.date
                  }
                  tabIndex={index === Math.max(0, pinnedIndex) ? 0 : -1}
                  disabled={!onPin}
                  onClick={() => onPin?.(candidate)}
                >
                  <span aria-hidden="true">{index + 1}</span>
                </button>
              ))}
            </div>
            <ol className="candidate-list">
              {candidates.map((candidate) => (
                <li key={candidate.issueKey}>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => openIssue(candidate.issueKey)}
                    aria-label={`Open context ${candidate.issueKey}`}
                  >
                    {candidate.issueKey}
                  </button>
                  : {candidate.summary}
                  <p className="muted">
                    <time dateTime={candidate.date}>{candidate.date}</time> ·{" "}
                    {candidate.dateSource} · {onsetSourceLabel(candidate)}
                  </p>
                  {saved?.issueKey === candidate.issueKey &&
                  saved.date === candidate.date ? (
                    <p className="muted">Saved onset.</p>
                  ) : proposed?.issueKey === candidate.issueKey &&
                    proposed.date === candidate.date &&
                    proposed.summary === candidate.summary ? (
                    <p className="muted">Proposed onset.</p>
                  ) : (
                    onPropose &&
                    candidate.source === "jira-link" &&
                    candidate.dateSource === "asfound-event" && (
                      <OnsetReason
                        key={candidate.fingerprint}
                        label={`Propose ${candidate.issueKey} as the saved onset`}
                        submit={(rationale) => onPropose(candidate, rationale)}
                        disabled={proposeDisabled}
                      />
                    )
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}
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
            return { row, left: left(Date.parse(row.at)), lane };
          });
          const selectedIndex = points.findIndex(
            ({ row }) => row.measurementId === selectedId,
          );
          const tabStop = Math.max(0, selectedIndex);
          return (
            <div className="timeline-instrument" key={id}>
              <strong>{id}</strong>
              <div
                className="timeline-track"
                role="group"
                aria-label={`${id} measurements`}
                style={{ height: Math.max(44, lanes.length * 44) }}
                onKeyDown={markerKeys}
              >
                <div
                  className="failure-marker"
                  aria-hidden="true"
                  style={{ left: left(Date.parse(report.failure.at), 22) }}
                />
                {points.map(({ row, left, lane }, index) => {
                  const verdict = row.models[model].verdict;
                  return (
                    <button
                      key={row.measurementId}
                      type="button"
                      className="measurement-dot"
                      style={{ left, top: lane * 44 }}
                      aria-label={`${row.measurementId}, ${date(row.at)}, ${verdict} under ${ONSETS[model]}`}
                      aria-pressed={row.measurementId === selectedId}
                      tabIndex={index === tabStop ? 0 : -1}
                      data-verdict={verdict}
                      onClick={() => onSelect(row.measurementId)}
                      title={`${row.measurementId}: ${verdict}`}
                    >
                      <i aria-hidden="true" className={`dot ${verdict}`} />
                    </button>
                  );
                })}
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
              {row.measurementId} · {date(row.at)} · {row.models[model].verdict}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}

function ControlCharts({ report }: { report: LookBackReport }) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-charts`}>
      <h2 id={`${id}-charts`}>Control chart</h2>
      <p className="muted">
        Recorded check errors with expanded uncertainty U. Dashed marks are each
        check's recorded limits, not statistical control limits. Points at
        different comparison loads are not joined.
      </p>
      {report.controlCharts.length === 0 && (
        <p>No interim checks recorded for this look-back.</p>
      )}
      {report.controlCharts.map((chart) => {
        const from = Math.min(
          ...chart.points.map((point) => Date.parse(point.at)),
        );
        const to = Math.max(
          ...chart.points.map((point) => Date.parse(point.at)),
        );
        const low = Math.min(
          ...chart.points.flatMap((point) => [
            point.lower,
            point.value - point.U,
          ]),
        );
        const high = Math.max(
          ...chart.points.flatMap((point) => [
            point.upper,
            point.value + point.U,
          ]),
        );
        const span = high - low || 1;
        const y = (value: number) => 155 - ((value - low) / span) * 130;
        const x = (at: string) =>
          30 + ((Date.parse(at) - from) / (to - from || 1)) * 540;
        return (
          <figure className="control-chart" key={chart.instrumentId}>
            <figcaption>
              {chart.instrumentId} · resolved error in {chart.unit}
            </figcaption>
            <svg
              viewBox="0 0 600 180"
              role="img"
              aria-label={`${chart.instrumentId} check errors and expanded uncertainty; exact readings in the table below`}
            >
              <text x="4" y="14">
                {number(high)}
              </text>
              <text x="4" y="176">
                {number(low)}
              </text>
              <path className="chart-axis" d="M20 20V160H580" />
              {chart.points.map((point) => (
                <g key={point.id}>
                  <title>
                    {point.id}: {point.at}, {number(point.value)} ±{" "}
                    {number(point.U)} {chart.unit}
                  </title>
                  <path
                    className="chart-limit"
                    d={`M${x(point.at) - 12} ${y(point.lower)}h24 M${x(point.at) - 12} ${y(point.upper)}h24`}
                  />
                  <path
                    className="chart-error"
                    d={`M${x(point.at)} ${y(point.value - point.U)}V${y(point.value + point.U)} M${x(point.at) - 5} ${y(point.value - point.U)}h10 M${x(point.at) - 5} ${y(point.value + point.U)}h10`}
                  />
                  <circle
                    className="chart-point"
                    cx={x(point.at)}
                    cy={y(point.value)}
                    r="4"
                  />
                </g>
              ))}
            </svg>
            <table className="check-table">
              <caption>
                Exact check readings in {chart.unit}; timestamps are ISO
                instants
              </caption>
              <thead>
                <tr>
                  {["Check", "Timestamp", "Reference", "Error ± U; k", "Recorded limits", "Comparison point"].map((label) => (
                    <th scope="col" key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {chart.points.map((point) => (
                  <tr key={point.id}>
                    <th scope="row">{point.id}</th>
                    <td data-label="Timestamp">{point.at}</td>
                    <td data-label="Reference">
                      {point.referenceId ?? "Not recorded"}
                    </td>
                    <td data-label="Error ± U; k">
                      {number(point.value)} ± {number(point.U)}; k ={" "}
                      {number(point.k ?? 2)}
                    </td>
                    <td data-label="Recorded limits">
                      {number(point.lower)} to {number(point.upper)}
                    </td>
                    <td data-label="Comparison point">
                      {point.point === undefined
                        ? "Not recorded"
                        : number(point.point)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </figure>
        );
      })}
    </section>
  );
}

function IntervalStrip({
  row,
  model,
  limits,
  format,
  correctedRange,
}: {
  row: MeasurementResult;
  model: Model;
  limits: number[];
  format(value: number): string;
  correctedRange(result: ModelResult): string;
}) {
  const caption = useId();
  const ends = MODELS.flatMap((entry) => row.models[entry].interval);
  const low = Math.min(...limits, ...ends);
  const high = Math.max(...limits, ...ends);
  const pad = (high - low) * 0.08 || 1;
  const at = (value: number) =>
    ((value - low + pad) / (high - low + 2 * pad)) * 100;
  const span = (values: [number, number]) => ({
    left: `${at(values[0])}%`,
    width: `${at(values[1]) - at(values[0])}%`,
  });
  return (
    <figure className="interval-strip" aria-labelledby={caption}>
      <figcaption id={caption}>
        Coverage interval against the limits, in {row.unit}. Shaded:
        specification {String(row.lower)} to {String(row.upper)}
        {limits.length === 4
          ? "; dashed: acceptance and failure limits with the guard band"
          : "; dashed: the specification limits"}
        . The verdict compares the corrected value (dark ticks) with the dashed
        limits; the bar is its coverage interval.
      </figcaption>
      {MODELS.map((entry) => {
        const result = row.models[entry];
        return (
          <div
            key={entry}
            className={`strip-row${entry === model ? " explored" : ""}`}
          >
            <span className="strip-label">{ONSETS[entry]}</span>
            <span className="sr-only">
              Corrected value {correctedRange(result)} {row.unit}; coverage interval{" "}
              {format(result.interval[0])} to{" "}
              {format(result.interval[1])} {row.unit}.
            </span>
            <div className="strip-track" aria-hidden="true">
              <div
                className="strip-zone"
                style={span([row.lower, row.upper])}
              />
              {limits.map((value, index) => (
                <div
                  key={index}
                  className="strip-limit"
                  style={{ left: `${at(value)}%` }}
                />
              ))}
              <div
                className={`strip-bar ${result.verdict}`}
                style={span(result.interval)}
              />
              <div className="strip-point" style={span(result.corrected)} />
            </div>
            <span className={`strip-verdict ${result.verdict}`}>
              {result.verdict}
            </span>
          </div>
        );
      })}
    </figure>
  );
}

export function Arithmetic({
  row,
  model,
  imported = false,
}: {
  row: MeasurementResult;
  model: Model;
  imported?: boolean;
}) {
  const headingId = useId();
  const rule = row.decisionRule;
  const band = rule.kind === "guarded" ? rule.guardBand : 0;
  const format = imported ? String : number;
  const limit = (value: number, offset: number) => {
    const exact = decimalSumText(value, offset);
    const position = Number(exact);
    return { position, label: exact };
  };
  const acceptanceLower = limit(row.lower, band);
  const acceptanceUpper = limit(row.upper, -band);
  const failureLower = limit(row.lower, -band);
  const failureUpper = limit(row.upper, band);
  const limits =
    band > 0
      ? [failureLower, acceptanceLower, acceptanceUpper, failureUpper].map(
          ({ position }) => position,
        )
      : [row.lower, row.upper];
  const correctedRange = (result: ModelResult) =>
    correctedValue(row, result, format);
  return (
    <section className="arithmetic" aria-labelledby={headingId}>
      <h2 id={headingId}>{row.measurementId}</h2>
      <p className="muted">
        {row.instrumentId} · {date(row.at)} · Lot {row.lot}
      </p>
      <dl className="measurement-facts">
        <div>
          <dt>Recorded v</dt>
          <dd>
            {String(row.value)} {row.unit}
          </dd>
        </div>
        <div>
          <dt>Measurement U</dt>
          <dd>
            {format(row.U)} {row.unit}, k = {format(row.k)}
          </dd>
        </div>
        <div>
          <dt>Specification</dt>
          <dd>
            {String(row.lower)} to {String(row.upper)} {row.unit}
          </dd>
        </div>
        <div>
          <dt>Agreed rule</dt>
          <dd>
            {rule.kind === "guarded"
              ? `Guarded, band ${band} ${row.unit}`
              : "Simple acceptance"}
          </dd>
        </div>
      </dl>
      <IntervalStrip
        row={row}
        model={model}
        limits={limits}
        format={format}
        correctedRange={correctedRange}
      />
      <Detail about="the arithmetic behind each verdict">
        <p className="formula">
          Correction = −b; corrected = v − b; U′ = k √((U/k)² + uᵦ²).
        </p>
        <table className="model-table">
          <caption>
            Engine arithmetic in {row.unit}; expanded coverage uses k ={" "}
            {format(row.k)}; U′ to 2 significant figures.
          </caption>
          <thead>
            <tr>
              {["Onset", "Correction −b", "Corrected v − b", "U′", "Coverage interval", "Model verdict"].map((label) => (
                <th scope="col" key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {MODELS.map((entry) => {
              const result = row.models[entry];
              return (
                <tr
                  key={entry}
                  className={entry === model ? "explored" : undefined}
                >
                  <th scope="row">
                    {ONSETS[entry]} ({entry})
                  </th>
                  <td data-label="Correction −b">
                    {result.arithmetic === "approximate" ? "≈" : ""}
                    {range([-result.bias[1], -result.bias[0]], String)}
                  </td>
                  <td data-label="Corrected v − b">
                    {correctedRange(result)}
                  </td>
                  <td data-label="U′">{range(result.U, significant)}</td>
                  <td data-label="Coverage interval">
                    {range(result.interval, format)}
                  </td>
                  <td data-label="Model verdict" className={result.verdict}>
                    {result.verdict}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="muted">
          Acceptance limits: {acceptanceLower.label} to{" "}
          {acceptanceUpper.label} {row.unit}. Failure limits:{" "}
          {failureLower.label} to {failureUpper.label} {row.unit}.
          Overall verdict also considers the bounded correction and the original
          release decision.
        </p>
      </Detail>
    </section>
  );
}

const characters = (text: string) => number([...text].length);

function StoredEvidenceList({
  evidence,
  currentHash,
  loadEvidence,
  history,
}: {
  evidence: StoredEvidence[];
  currentHash?: string;
  loadEvidence?: EvidenceLoader;
  history?: { incomplete: boolean; controls: ReactNode };
}) {
  const id = useId();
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
    const target = `${id}-${key}`;
    return (
      <>
        <p className="muted">
          <span>Shortened for the panel: {note}</span>{" "}
          <button
            type="button"
            disabled={!loadEvidence || loading.has(key)}
            aria-controls={target}
            onClick={(event) => {
              if (document.activeElement === event.currentTarget)
                document.getElementById(target)?.focus();
              void expand(hash, receipt);
            }}
          >
            Show complete evidence
          </button>
          <span aria-live="polite">
            {loading.has(key) && " Loading complete evidence…"}
          </span>
        </p>
        {failed[key] && <p role="alert">{failed[key]}</p>}
      </>
    );
  }
  if (evidence.length === 0 && !history) return null;
  return (
    <section
      className="stored-evidence"
      aria-labelledby="stored-evidence-title"
    >
      <h2 id="stored-evidence-title">Stored evidence</h2>
      <p className="muted">
        {history?.incomplete
          ? "Check Jira for evidence behind this work item's look-back comments."
          : evidence.length > 0
            ? "The evidence behind the look-back comments on this work item, with its confirmer count and every context and procedure citation."
            : ""}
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
              <pre
                className="evidence-text"
                id={`${id}-${entry.hash}:computed`}
                tabIndex={-1}
              >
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
                  <pre
                    className="evidence-text"
                    id={cut ? `${id}-${entry.hash}:${cut.receipt}` : undefined}
                    tabIndex={cut ? -1 : undefined}
                  >
                    {shown.evidence}
                  </pre>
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
              <p>
                Confirmed by {entry.confirmers.length} Jira{" "}
                {entry.confirmers.length === 1 ? "user" : "users"}
              </p>
            )}
          </details>
        );
      })}
      {history?.controls}
    </section>
  );
}

function OnsetProposal({ onset }: { onset: OnsetAction }) {
  const group = useId();
  if (!onset.proposal) return null;
  return (
    <section className="onset-proposal" aria-label={onset.pending ? "Onset approval" : "Proposed onset"}>
      {onset.pending ? (
        <p role="status">
          Updating the sample hold is still pending. Finish approval before
          exporting the impact record.
        </p>
      ) : (
        <>
          {onset.proposal.restore ? (
            <p>Proposed restoration of the unpinned assessment. A different person must approve it.</p>
          ) : <p>
            Proposed onset: <time dateTime={onset.proposal.date}>{onset.proposal.date}</time>, from{" "}
            {onset.proposal.issueKey}:{" "}
            {onset.proposal.summary.replace(/[.\s]+$/, "")}. Proposed by{" "}
            {onset.proposal.fictionalProposer
              ? who(FIXTURE_ACCOUNT)
              : onset.proposal.proposedByYou
                ? "you"
                : "another person"}
            . It is not saved: nothing on this page uses it until a different person
            approves it.
          </p>}
          {onset.proposal.rationale && <p>Reason: {onset.proposal.rationale}</p>}
          <p>
            {onset.proposal.effect.reviewBefore === null ? (
              <>
                The unpinned assessment would flag {onset.proposal.effect.reviewAfter} readings for review.
                Shipped customers requiring review: {onset.proposal.effect.customersAfter.join(", ") || "none"}.
              </>
            ) : (
              <>
                If approved, results needing review go from{" "}
                {onset.proposal.effect.reviewBefore} to{" "}
                {onset.proposal.effect.reviewAfter}; shipped customers from{" "}
                {onset.proposal.effect.customersBefore.join(", ") || "none"} to{" "}
                {onset.proposal.effect.customersAfter.join(", ") || "none"}.
              </>
            )} Holds and approvals made on the current evidence then need renewing.
          </p>
        </>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={
            onset.busy || !onset.approve || !onset.proposal.maySign
          }
          aria-describedby={
            onset.proposal.maySign || !onset.proposal.reason
              ? undefined
              : `${group}-onset-reason`
          }
          onClick={() => onset.approve?.(onset.proposal!.generation)}
        >
          {onset.pending ? "Resume onset approval" : onset.proposal.restore ? "Approve restoration" : "Approve onset"}
        </button>
      </div>
      {!onset.proposal.maySign && onset.proposal.reason && (
        <p className="muted" id={`${group}-onset-reason`}>
          {onset.proposal.reason}
        </p>
      )}
    </section>
  );
}

/** What the failure reaches, in one row: only counts the page already shows or lists. */
function ImpactStrip({ report }: { report: LookBackReport }) {
  const review = report.results.filter(needsReview).length;
  const lots = report.lots.filter(({ lot }) => reportFlagsLot(report, lot)).length;
  const named = report.customers.filter(({ customer }) => customer !== NO_CUSTOMER).length;
  const some = (count: number, one: string, many: string) => (count === 1 ? one : many);
  const steps = [
    ["instrument", report.failure.instrumentId, "failed calibration"],
    ["readings", report.results.length, some(report.results.length, "reading in scope", "readings in scope")],
    ["review", review, some(review, "result to review", "results to review")],
    ["lots", lots, some(lots, "lot flagged", "lots flagged")],
    ["customers", named, `${named === report.customers.length ? "" : "named "}${some(named, "shipped customer", "shipped customers")} in review`],
  ] as const;
  return (
    <ol className="impact-strip" aria-label="What the failure reaches">
      {steps.map(([icon, value, label]) => (
        <li key={icon} data-step={icon}>
          <Icon name={icon} />
          <span><strong>{value}</strong> {label}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The look-back of one failed calibration under the saved policy. Exploring an
 * onset recolours the dots and the caption only; the header counts, lots and
 * evidence stay the saved policy's.
 */
export function LookBack({
  report,
  calibrationId,
  lab,
  records,
  heading: Heading,
  openIssue,
  disposition,
  lotsNote,
  protection,
  investigation,
  imported = false,
  onset,
  decision,
  renewedNote,
  notice,
  detail,
  next,
  guide,
  correction,
}: {
  report: LookBackReport;
  calibrationId?: string;
  lab: Lab;
  records: MappedRecord[];
  heading: "h1" | "h2";
  openIssue(key: string): void;
  /** Disposition cell content per lot; the column is omitted without it. */
  disposition?(lotId: string): ReactNode;
  lotsNote: ReactNode;
  protection?: WorkflowProtection;
  investigation?: InvestigationProps;
  imported?: boolean;
  onset?: OnsetAction;
  /** Saved correction decision summary shown under the consequence line. */
  decision?: Pick<DecisionDeltaSummary, "headline" | "renew" | "escalation">;
  /** Says the approvals the decision summary calls outdated have since been renewed. */
  renewedNote?: string;
  /** Anything that must be read before the evidence is relied on. */
  notice?: ReactNode;
  /** Supporting notes shown in the header's closed detail. */
  detail?: ReactNode;
  /** What to do next, beside the consequence headline. */
  next?: ReactNode;
  /** The sample's guided walkthrough, after the header. */
  guide?: ReactNode;
  /** The saved correction record, after the lots it changed. */
  correction?: ReactNode;
}) {
  const group = useId();
  const savedOnset = (
    lab.calibrations.find(
      (entry) => entry.id === calibrationId,
    ) as OnsetCalibration | undefined
  )?.savedOnset;
  const lotsHeadingId = disposition ? "containment" : `${group}-lots`;
  const [model, setModel] = useState<Model>(report.policy);
  const investigationState = useInvestigation(
    investigation,
    records.find(
      (entry) =>
        entry.record.kind === "instrument" &&
        entry.record.data.id === report.failure.instrumentId,
    )?.issueId,
  );
  const exploredReport = investigationState.preview?.report ?? report;
  // Open on the first result the saved policy cannot decide, where the interval strip matters most.
  const firstOpen = (rows: LookBackReport["results"]) =>
    rows.find((row) => row.overall === "indeterminate") ??
    rows.find((row) => row.overall === "now fails") ??
    rows[0];
  const [selectedId, setSelectedId] = useState(
    firstOpen(report.results)?.measurementId ?? "",
  );
  const selected =
    exploredReport.results.find((row) => row.measurementId === selectedId) ??
    firstOpen(exploredReport.results);
  const instrument = lab.instruments.find(
    (item) => item.id === report.failure.instrumentId,
  )!;
  const format = imported ? String : number;
  const tally = (verdict: Verdict) =>
    exploredReport.results.filter(
      (row) => row.models[model].verdict === verdict,
    ).length;
  /** The customer of a lot whose measurements are recorded as shipped; undefined otherwise. */
  const shippedTo = (lot: string) => {
    const row = report.results.find(
      (entry) => entry.lot === lot && entry.shipped,
    );
    return row ? (row.customer ?? "Customer not recorded") : undefined;
  };
  const [lead, rest] = consequence(report).split(/(?<=\.) (.*)/s);
  return (
    <>
      <header className="failure-heading">
        <Heading>Look-back: {report.failure.instrumentId}</Heading>
        <div className="summary">
          <div>
            <p className="opener">
              {report.failure.instrumentId} failed calibration on{" "}
              {date(report.failure.at)}: it was off by{" "}
              {format(report.failure.asFound)} {instrument.unit}.{" "}
              {windowMeaning(report, lab, calibrationId)}
            </p>
            {notice}
            <p className="consequence">
              <strong>{lead}</strong>
              {rest && ` ${rest}`}
            </p>
            {decision && (
              <>
                <p className="decision-headline">
                  {decision.headline}
                  {decision.renew ? ` ${decision.renew}` : ""}
                  {renewedNote ? ` ${renewedNote}` : ""}{" "}
                  <a href="#correction-record">See what the correction changed</a>
                </p>
                {decision.escalation?.map((message) => (
                  <p
                    key={message}
                    className="decision-escalation advisory"
                    role="note"
                    data-state="released-stale"
                  >
                    {message}
                  </p>
                ))}
              </>
            )}
            <p className="verdict-counts">
              {VERDICTS.filter((verdict) => report.counts[verdict] > 0).map(
                (verdict) => (
                  <span className={classes[verdict]} key={verdict}>
                    <b>{report.counts[verdict]}</b>{" "}
                    <small>
                      <i aria-hidden="true" className={`dot ${classes[verdict]}`} />
                      {verdict}
                    </small>
                  </span>
                ),
              )}
              <i className="verdict-bar" aria-hidden="true">
                {VERDICTS.filter((verdict) => report.counts[verdict] > 0).map((verdict) => (
                  <i key={verdict} className={classes[verdict]} style={{ flexGrow: report.counts[verdict] }} />
                ))}
              </i>
              <span className="scope">
                {lab.measurements.length} measurements, {report.results.length} in scope.
              </span>
            </p>
            <p className="terms">
              {report.counts.indeterminate > 0 && (
                <>
                  <strong>Indeterminate:</strong>{" "}
                  {indeterminateMeaning(report.results, report.policy)}{" "}
                </>
              )}
              <strong>Saved policy, {ONSETS[report.policy]}:</strong> we assume{" "}
              {onsetMeaning(report.policy, report, lab, calibrationId)}.
            </p>
            {detail && <UncertaintyLines report={report} instruments={lab.instruments} />}
          </div>
          {next}
        </div>
        <ImpactStrip report={report} />
        <Detail about={detail ? "how the drift models compare, uncertainty and terms" : "how the drift models compare"}>
          <p>
            Failed {date(report.failure.at)} · as-found{" "}
            {format(report.failure.asFound)} ± {format(report.failure.asFoundU)}{" "}
            {instrument.unit} · k = {report.failure.k ?? 2}
          </p>
          <p className="model-agreement">{modelAgreement(report)}</p>
          {detail}
        </Detail>
      </header>
      {guide}
      <section className="card" aria-labelledby={lotsHeadingId}>
        <h2 id={lotsHeadingId} tabIndex={disposition ? -1 : undefined}>
          Lots and customers
        </h2>
        {disposition && <p className="muted">{protectionText(protection)}</p>}
        <table className="lots-table">
          <thead>
            <tr>
              {["Lot", "Customer", "Measurements", "Verdict", ...(disposition ? ["Disposition"] : [])].map((label) => (
                <th scope="col" key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.lots.map((lot) => {
              const mapped = records.find(
                (entry) =>
                  entry.record.kind === "lot" &&
                  entry.record.data.id === lot.lot,
              );
              return (
                <tr key={lot.lot} data-lot-id={lot.lot}>
                  <th scope="row">
                    {mapped?.issueKey ? (
                      <button
                        className="text-button"
                        aria-label={`Open lot ${lot.lot}`}
                        onClick={() => openIssue(mapped.issueKey!)}
                      >
                        {lot.lot}
                      </button>
                    ) : (
                      lot.lot
                    )}
                  </th>
                  <td data-label="Customer">
                    {shippedTo(lot.lot) ?? "Not recorded as shipped"}
                  </td>
                  <td data-label="Measurements">{lot.measurements}</td>
                  <td data-label="Verdict" className={classes[lot.verdict]}>
                    <span className="verdict">
                      <i aria-hidden="true" className={`dot ${classes[lot.verdict]}`} />
                      {lot.verdict}
                    </span>
                    {report.lotOnsets?.find((entry) => entry.lot === lot.lot)
                      ?.statement && (
                      <p className="muted lot-onset">
                        <Dated
                          text={report.lotOnsets.find((entry) => entry.lot === lot.lot)!.statement}
                        />
                      </p>
                    )}
                  </td>
                  {disposition && (
                    <td data-label="Disposition">{disposition(lot.lot)}</td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {lotsNote}
      </section>
      {savedOnset && (
        <>
          <p className="saved-onset" role="status">
            Onset saved: <time dateTime={savedOnset.date}>{savedOnset.date}</time>, from {savedOnset.issueKey}.
            Proposed by {who(savedOnset.proposedBy)}; approved by{" "}
            {who(savedOnset.approvedBy, true)}. The counts, lots, holds, notices and
            release gate on this page use it.
            {savedOnset.rationale && <> Reason: {savedOnset.rationale}</>}
          </p>
          {onset?.restore && !onset.busy && !onset.pending && !onset.proposal?.restore && (
            <OnsetReason
              label="Propose restoration"
              submit={onset.restore}
              disabled={investigationState.refreshing}
            />
          )}
        </>
      )}
      {onset?.proposal && <OnsetProposal onset={onset} />}
      {correction}
      <section className="explore" aria-labelledby={`${group}-explore`}>
        <h2 id={`${group}-explore`}>When did the fault begin?</h2>
        <p>
          That moment is called the onset. The verdicts depend on it, so try
          each assumption here.
        </p>
        <fieldset className="onset">
          <legend>Explore onset (when the fault began)</legend>
          {MODELS.map((entry) => (
            <label key={entry} className={entry === model ? "selected" : ""}>
              <input
                type="radio"
                name={group}
                value={entry}
                checked={model === entry}
                onChange={() => setModel(entry)}
              />
              {ONSETS[entry]}{" "}
              {entry === report.policy && (
                <span className="policy">Saved policy</span>
              )}
            </label>
          ))}
        </fieldset>
        <p className="explore-caption" aria-live="polite">
          Under this assumption alone: {tally("conforms")} conform,{" "}
          {tally("fails")} fail, {tally("indeterminate")} indeterminate
        </p>
        <p className="muted">{ONSETS[model]}: {onsetMeaning(model, exploredReport, lab, calibrationId)}.</p>
        {investigationState.preview && (
          <p className="preview-label" aria-live="polite">
            Requiring review: {report.results.filter(needsReview).length}
            {" to "}{investigationState.preview.report.results.filter(needsReview).length}.{" "}
            Timeline and arithmetic: preview, not saved. Saved lot decisions
            remain above.
          </p>
        )}
        <p className="muted">
          {imported
            ? "The counts above use the saved policy. Exploring leaves the saved assessment unchanged."
            : savedOnset
              ? "Exploring is not saved; the counts above, holds and notices use the saved policy and the saved onset."
              : "Exploring is not saved; the counts above, holds and notices use the saved policy."}
        </p>
        <div className="lookback-grid">
          <Chain report={report} />
          <Timeline
            report={exploredReport}
            model={model}
            selectedId={selected?.measurementId ?? ""}
            onSelect={setSelectedId}
            candidates={investigationState.context?.onsetCandidates}
            graph={
              investigationState.graph === "unavailable" &&
              (!investigationState.context ||
                investigationState.refreshing ||
                investigationState.contextError)
                ? undefined
                : investigationState.graph
            }
            graphTwoHopsPartial={investigationState.graphTwoHopsPartial}
            graphSkipped={investigationState.context?.graphSkipped}
            pinned={investigationState.preview?.citation}
            saved={savedOnset}
            proposed={onset?.proposal}
            onPropose={
              onset?.propose && !onset.busy && !onset.pending
                ? (candidate, rationale) =>
                    candidate.issueKey === savedOnset?.issueKey &&
                    candidate.date === savedOnset.date
                      ? undefined
                      : onset.propose!(candidate, rationale)
                : undefined
            }
            onPin={
              investigation && !investigation.busy && !investigationState.refreshing
                ? (candidate) =>
                    void investigationState.run(
                      { pinnedOnset: candidate.date },
                      candidate,
                    )
                : undefined
            }
            proposeDisabled={investigationState.refreshing}
            openIssue={openIssue}
          />
        </div>
        {selected ? (
          <Arithmetic row={selected} model={model} imported={imported} />
        ) : (
          <p>No measurements fall in this look-back window.</p>
        )}
      </section>
      {investigation && (
        <WhatIf
          key={`${investigation.issueId}:${investigation.revision}`}
          state={investigationState}
          config={investigation}
          report={report}
          lab={lab}
          openIssue={openIssue}
        />
      )}
      <ControlCharts report={report} />
      <details className="assumptions">
        <summary>Evidence and assumptions</summary>
        <ul>
          {report.assumptions.map((assumption, index) => (
            <li key={index}>{assumption}</li>
          ))}
        </ul>
        <p className="hash">Evidence hash: {report.hash}</p>
      </details>
    </>
  );
}

export function Panel({
  data,
  openIssue,
  busy = false,
  onContainment: rawContainment,
  onOnset,
  containmentFeedback,
  loadEvidence,
  evidenceHistory,
  investigation,
  attachRecord,
  impact,
  onLotAction: rawLotAction,
  onReview,
  guide,
  readiness,
}: {
  data: PanelData;
  openIssue(key: string): void;
  busy?: boolean;
  onContainment?(action: ContainmentAction, lotId: string, noticeIssueId?: string, resumeRevision?: string): void;
  /** Propose a linked ticket as the saved onset, or approve a proposal as a different person. */
  onOnset?(
    action: "proposeOnset" | "approveOnset",
    input: OnsetActionInput,
  ): void;
  containmentFeedback?: { lotId: string; content: ReactNode };
  loadEvidence?: EvidenceLoader;
  evidenceHistory?: {
    evidence?: StoredEvidence[];
    loadAll(): Promise<StoredEvidence[]>;
    controls: ReactNode;
  };
  investigation?: InvestigationProps;
  attachRecord?(file: File): Promise<void>;
  impact?: {
    blocked: boolean;
    containmentGeneration: number;
    refresh(button: HTMLButtonElement): void;
  };
  /** Hold, approve or clear one source calibration's hold from the lot's own panel. */
  onLotAction?(action: LotAction, calibrationIssueId: string): void;
  /** Jumps to Lots and customers. */
  onReview?(event: ReactMouseEvent<HTMLAnchorElement>): void;
  /** The sample's guided walkthrough, shown after the first answer. */
  guide?: ReactNode;
  /** The lot's ordered release checklist, shown after its source actions. */
  readiness?: ReactNode;
}) {
  const historyTitle = useId();
  const reasonId = useId();
  const armConfirmation = useConfirmationFocus(busy, Boolean(containmentFeedback));
  const onContainment: typeof rawContainment = rawContainment && ((...args) => {
    armConfirmation();
    rawContainment(...args);
  });
  const onLotAction: typeof rawLotAction = rawLotAction && ((...args) => {
    armConfirmation();
    rawLotAction(...args);
  });
  const historicalLots = data.containment?.historicalNoticeLots ?? [];
  const actionsBlocked = busy || Boolean(impact?.blocked);
  const onset = data.containment && onOnset ? {
    proposal: data.containment.onset?.proposal,
    pending: data.containment.onset?.pending,
    busy,
    propose: (candidate: OnsetCandidate, rationale: string) =>
      onOnset("proposeOnset", { issueKey: candidate.issueKey, rationale, fingerprint: candidate.fingerprint }),
    restore: (rationale: string) =>
      onOnset("proposeOnset", { rationale, restore: true }),
    approve: (generation: string) =>
      onOnset("approveOnset", { generation }),
  } : undefined;
  const noticesWithoutRows = data.containment?.holds.filter(
    ({ lotId, obsoleteNotice, withdrawals }) =>
      (obsoleteNotice || withdrawals?.length) &&
      !data.report?.lots.some((lot) => lot.lot === lotId),
  ) ?? [];
  function noticeHistory({ lotId, obsoleteNotice, withdrawals }: LotContainmentView) {
    return (
      <>
        {obsoleteNotice && (
          <>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => openIssue(obsoleteNotice.issueKey)}
            >
              Open obsolete draft {obsoleteNotice.issueKey}
            </button>
            {obsoleteNotice.resumeRevision && (
              <p>Earlier withdrawal revision <code className="hash">{obsoleteNotice.resumeRevision}</code></p>
            )}
            {(obsoleteNotice.mayWithdraw || obsoleteNotice.resumeRevision) && (
              <button
                type="button"
                disabled={!onContainment}
                aria-disabled={actionsBlocked || !onContainment}
                onClick={() => {
                  if (!actionsBlocked) onContainment?.("withdrawNotice", lotId, obsoleteNotice.issueId, obsoleteNotice.resumeRevision);
                }}
              >
                {obsoleteNotice.resumeRevision ? "Resume withdrawal for" : "Withdraw draft"} {obsoleteNotice.issueKey}
              </button>
            )}
            {obsoleteNotice.withdrawalReason && (
              <p className="muted">{obsoleteNotice.withdrawalReason}</p>
            )}
          </>
        )}
        {withdrawals?.map(({ issueId, issueKey }) => (
          <button
            key={issueId}
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => openIssue(issueKey)}
          >
            Open withdrawn draft {issueKey}
          </button>
        ))}
      </>
    );
  }
  // A failure for a lot with no row (a historical notice, or no current report) is shown on its own.
  const looseFeedback =
    containmentFeedback &&
    !data.report?.lots.some((lot) => lot.lot === containmentFeedback.lotId)
      ? containmentFeedback.content
      : undefined;
  const historicalNotices = (historicalLots.length > 0 || noticesWithoutRows.length > 0) && (
    <section aria-labelledby={historyTitle}>
      <h2 id={historyTitle}>Historical notices</h2>
      <div className="actions">
        {historicalLots.map((lotId) => (
          <button
            key={lotId}
            type="button"
            disabled={busy || !onContainment}
            onClick={() => onContainment?.("recoverNotice", lotId)}
          >
            Resume notice for {lotId}
          </button>
        ))}
        {noticesWithoutRows.map((state) => (
          <div key={state.lotId} className="actions">
            {noticeHistory(state)}
          </div>
        ))}
      </div>
    </section>
  );
  if (data.lotContext) {
    const lot = data.lotContext;
    const source = lot.sources.find((entry) => entry.heldSource);
    const several = lot.sources.length > 1;
    // Observed from the lot issue's current Jira status, by name or by stored status id.
    const released = isReleaseStatus(data.settings, lot.status, lot.statusId);
    const restricted = lot.revision === undefined ||
      lot.releaseBlocked === undefined ||
      lot.sources.some(({ readingsUnavailable, approval }) => readingsUnavailable || approval === undefined);
    // Missing or hidden sources leave a released lot's complete approval state unknown.
    const unknownReview = released && restricted;
    const review = released
      ? "Ask a qualified person to review the recorded hold against the corrected evidence."
      : lot.sources.some(({ readings }) => readings.length > 0)
        ? "Review the current sources below."
        : "Ask a qualified person to review the recorded hold before release.";
    // Actions bind to the displayed evidence, which only a viewer of every source receives.
    const actionable = Boolean(onLotAction && lot.revision);
    const staleGuidance = lot.blocked
      ? `Containment actions on this lot are blocked. ${review}`
      : !lot.holdRenewalAvailable
        ? `The evidence changed since the hold or approval was recorded. Renewal is unavailable from the historical source. ${review}`
        : actionable && lot.sources.some(({ heldSource, hash, clearable }) => heldSource && hash && !clearable)
          ? released
            ? "Review the current evidence below and use Repair hold to place a new hold."
            : "The evidence changed since the hold or approval was recorded. Review the current evidence below and use Repair hold before renewed approval."
          : actionable && lot.sources.some(({ clearable }) => clearable)
            ? "The held source no longer flags this lot. Use Clear stale hold below once every other cause that still flags the lot has current approval."
            : released
              ? "Ask someone who can view every source calibration for this lot to review the hold against the current evidence."
              : "The evidence changed since the hold or approval was recorded. Open the source calibration, review the current evidence and repair the hold before renewed approval.";
    const approval = {
      none: "No second-person approval is visible in this view.",
      awaiting: "The hold needs approval from a different person.",
      current:
        "Second-person approval is current for the held source calibration.",
      stale: staleGuidance,
      repair: lot.blocked
        ? undefined
        : actionable && lot.sources.some(({ heldSource, hash, clearable }) => heldSource && hash && !clearable)
          ? "The Jira hold needs repair. Use Repair hold below."
          : "The Jira hold needs repair. Open the source calibration and use Repair hold.",
      "resume-approval": actionable
        ? "Your approval was interrupted. Finish it: use Approve release below."
        : "Your approval was interrupted. Open the source calibration and use Approve release to finish.",
      "approval-interrupted": actionable
        ? "Approval was interrupted. The reviewer who started it must finish it."
        : "Approval was interrupted. The reviewer who started it must finish it from the source calibration.",
    }[lot.approval];
    const guidanceOf = (entry: (typeof lot.sources)[number]) => reviewGuidance({
      released,
      flagged: entry.readings.length > 0 && !entry.clearable,
      evidence: entry.approval === "stale" ? "stale" : "current",
      signed: entry.priorApproval === true,
      approved: entry.approval === "current",
      markerMismatch: entry.markerMismatch === true,
    });
    const overall = lotState(lot, released, restricted);
    // One source banner speaks for the lot only when it is the only source and both agree.
    const ownBanner = lot.sources.length !== 1 ||
      sourceState(lot, lot.sources[0], released, released && guidanceOf(lot.sources[0]).escalate).tone !== overall.tone;
    return (
      <>
        <header className="failure-heading">
          <h1>Lot {lot.lotId}</h1>
          <div className={ownBanner ? "lot-facts banner" : "lot-facts"} data-tone={ownBanner ? overall.tone : undefined}>
            {ownBanner && <Plate state={overall} />}
            <p className="consequence">
              Jira status {lot.status}.{" "}
              {lot.held
                ? "Hold recorded."
                : lot.approval === "repair"
                  ? "Jira hold marker needs repair."
                : lot.releaseBlocked
                  ? "Review required."
                  : "No hold is visible in this view."}
            </p>
            {lot.fictionalHolder && (
              <p>Held by the fictional sample technician.</p>
            )}
            {approval && (lot.approval !== "none" || (!lot.releaseBlocked && !lot.held)) && <p>{approval}</p>}
            {lot.releaseBlocked !== undefined && (
              <p className="gate">
                {released
                  ? lot.releaseBlocked
                    ? "The current evidence does not have valid approval for every source calibration."
                    : "The current evidence has valid approval for every source calibration."
                  : lot.releaseBlocked
                    ? "Release requirements are outstanding."
                    : "The current evidence satisfies the release requirements."}
              </p>
            )}
          </div>
          {lot.blocked && (
            <section className="advisory" role="note" data-state="blocked">
              <p>{lot.blocked}</p>
            </section>
          )}
          {unknownReview && (
            <section className="advisory" role="note" data-state="unknown">
              <p>
                <strong>This lot is already in {lot.status}.</strong> Some source
                calibrations could not be checked in this view, so whether every
                affected source has current approval cannot be confirmed.
              </p>
              <p>
                Ask someone who can view every source calibration for this lot
                to review the hold against the current evidence.
              </p>
            </section>
          )}
        </header>
        {lot.sources.length === 0 && !lot.releaseBlocked && (
          <p>
            No readings requiring review are visible under the saved policy,{" "}
            {ONSETS[data.settings.policy]}.
          </p>
        )}
        {lot.sources.map((entry) => {
          const sourceEscalates = released && guidanceOf(entry).escalate;
          const state = sourceState(lot, entry, released, sourceEscalates);
          const nextStep = !actionable || lot.blocked || entry.clearable
            ? undefined
            : entry.maySign
              ? "Next: check the readings below, then choose Approve release. You can approve this hold."
              : entry.approval === "stale" || entry.approval === "repair"
                ? "Next: someone who can edit this lot chooses Repair hold. A different person then approves."
                : entry.approval === "current" && lot.releaseBlocked === false
                  ? released
                    ? `The lot is in ${lot.status}. This source needs no further action.`
                    : `Next: move the lot to ${releaseStatusesOf(data.settings)[0]} in Jira when it is ready.`
                  : undefined;
          return (
          <section
            key={entry.issueId}
            className="lot-source"
            data-lot-id={lot.lotId}
            data-source-id={entry.issueId}
            aria-label={`Source calibration ${entry.calibrationId}`}
          >
            {several && <h2>{entry.calibrationId}</h2>}
            {entry.onsetNeedsReapproval && <p role="status">{ONSET_REAPPROVAL}</p>}
            <div className="source-now banner" data-tone={state.tone}>
              <Plate state={state} />
              <div>
                <p className="source-state">
                  {entry.clearable
                    ? lot.blocked
                      ? "This source no longer flags the lot, but its stale hold cannot be cleared while Containment actions on this lot are blocked."
                      : sourceEscalates
                        ? "This source no longer flags the lot, but its Jira hold marker differs from the saved hold or the lot is otherwise in release review."
                        : "This source no longer flags the lot. Clear its stale hold once every other cause that still flags the lot has current approval."
                    : released && entry.approval === "stale"
                    ? "Repair the hold on the current evidence, then a different person approves it."
                    : entry.approval ? {
                    none: "Place a hold and ask a different person to approve this source.",
                    awaiting: "A different person needs to approve this source.",
                    current: "Current approval covers this source.",
                    stale: "Review this source again. Its hold or approval is for older evidence.",
                    repair: lot.blocked ? "Actions on this lot are blocked. See the note above." : "Repair this source's hold before approval.",
                    "resume-approval": actionable
                      ? "Use Approve release to finish."
                      : "Open this source and use Approve release to finish.",
                    "approval-interrupted": "The person who started approving this source must finish.",
                  }[entry.approval] : entry.approvedSource && lot.approval === "current"
                    ? "Current approval covers this source."
                    : entry.readings.length
                      ? "This source requires current hold and approval review before release."
                      : "No readings require review from this source. Review the recorded hold before release."}
                </p>
                {nextStep && <p>{nextStep}</p>}
                {actionable && entry.signReason && (
                  <p className="muted gate-reason" id={`${reasonId}-${entry.issueId}`}>
                    {entry.signReason}
                  </p>
                )}
              </div>
              {actionable && !lot.blocked && (entry.clearable || entry.hash) && (
                <div className="actions">
                  {entry.clearable && !sourceEscalates ? (
                    <button
                      type="button"
                      className="primary"
                      aria-label={`Clear stale hold from ${entry.calibrationId} on lot ${lot.lotId}`}
                      aria-disabled={busy}
                      onClick={() => {
                        if (!busy) onLotAction!("clearStaleHold", entry.issueId);
                      }}
                    >
                      Clear stale hold
                    </button>
                  ) : (
                    <>
                      {(!entry.heldSource || entry.approval === "stale" || entry.approval === "repair") && (
                        <button
                          type="button"
                          className="primary"
                          aria-label={`${entry.heldSource ? "Repair hold" : "Hold"} for ${entry.calibrationId} on lot ${lot.lotId}`}
                          aria-disabled={busy}
                          onClick={() => {
                            if (!busy) onLotAction!("holdLot", entry.issueId);
                          }}
                        >
                          {entry.heldSource ? "Repair hold" : "Hold"}
                        </button>
                      )}
                      {entry.maySign !== undefined && (
                        <button
                          type="button"
                          aria-label={`Approve release for ${entry.calibrationId} on lot ${lot.lotId}`}
                          className={entry.maySign ? "primary" : undefined}
                          disabled={!entry.maySign}
                          aria-disabled={busy || !entry.maySign}
                          aria-describedby={entry.signReason ? `${reasonId}-${entry.issueId}` : undefined}
                          onClick={() => {
                            if (!busy && entry.maySign) onLotAction!("signRelease", entry.issueId);
                          }}
                        >
                          Approve release
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
            {!several && <h2>{entry.calibrationId}</h2>}
            <p>{entry.readingsUnavailable
              ? "Saved readings are unavailable in this view."
              : `${entry.readings.length} readings require review under the saved policy, ${ONSETS[data.settings.policy]}.`}</p>
            <UncertaintyLines
              report={{ results: entry.readings, policy: data.settings.policy }}
              instruments={entry.instruments ?? []}
            />
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => openIssue(entry.issueKey)}
            >
              Open source calibration {entry.issueKey}
            </button>
          </section>
          );
        })}
        {lot.changes.length > 0 && (
          <div className="lot-changes">
            <p>What changed since the hold or approval:</p>
            <ul>
              {lot.changes.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
          </div>
        )}
        {readiness}
        {guide}
        {lot.sources.filter(({ readings }) => readings.length > 0).map((entry) => (
          <section key={entry.issueId} className="card" aria-label={`Readings from ${entry.calibrationId}`}>
            <h2>Readings that need review{several ? `: ${entry.calibrationId}` : ""}</h2>
            <p className="muted">
              <strong>Now fails:</strong> outside its limits once corrected.{" "}
              <strong>Indeterminate:</strong>{" "}
              {indeterminateMeaning(entry.readings, data.settings.policy)}
            </p>
            <table className="lots-table">
              <thead>
                <tr>
                  {["Reading", "Timestamp", "Instrument", "Recorded value", "Saved verdict"].map((label) => (
                    <th scope="col" key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {entry.readings.map((row) => (
                  <tr key={row.measurementId}>
                    <th scope="row">{row.measurementId}</th>
                    <td data-label="Timestamp">{date(row.at)}</td>
                    <td data-label="Instrument">{row.instrumentId}</td>
                    <td data-label="Recorded value">
                      {number(row.value)} {row.unit}
                    </td>
                    <td
                      data-label="Saved verdict"
                      className={classes[row.overall]}
                    >
                      <span className="verdict">
                        <i aria-hidden="true" className={`dot ${classes[row.overall]}`} />
                        {row.overall}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Detail about="uncertainty notes and terms">
              <UncertaintyNotes
                report={{ results: entry.readings, policy: data.settings.policy }}
                instruments={entry.instruments ?? []}
              />
              <Glossary />
            </Detail>
          </section>
        ))}
        <section aria-label="How this lot is protected">
          <h2>Why a lot is held</h2>
          <p className="opener">
            A lot should be held when an instrument used to measure it later
            fails calibration, because its readings may carry that error. A
            person places each hold, and release needs a different person to
            approve the current evidence for every cause above that still flags
            the lot.
          </p>
          <p className="muted">{protectionText(data.protection)}</p>
          {source && lot.sources.length === 1 && <p>Hold source {source.calibrationId}.</p>}
        </section>
        {lot.releaseBlocked !== undefined && (
          <p className="muted">
            {released
              ? "Every source needing action needs current second-person approval on the corrected evidence. If the gate cannot verify a hold against current evidence, it needs manual review."
              : "Every outstanding cause needs current second-person approval. If the gate cannot verify a hold against current evidence, it refuses release pending manual review."}
          </p>
        )}
      </>
    );
  }
  if (data.onsetRecovery || data.unavailableOnsetIds?.length)
    return (
      <>
      {guide}
      <section className="empty">
        <h1>Saved assessment unavailable</h1>
        <p>Review the saved onset on its calibration panel before relying on this assessment.</p>
        {data.onsetRecovery && onset && (
          onset.proposal
            ? <OnsetProposal onset={onset} />
            : !busy && <OnsetReason label="Propose restoration" submit={onset.restore} />
        )}
      </section>
      </>
    );
  if (!data.report)
    return (
      <>
        {guide}
        <div className="empty">
          <h1>No failed calibration on this item</h1>
          <p>Open a Calibration item marked failed in the configured lab.</p>
        </div>
        {looseFeedback}
        {historicalNotices}
        <StoredEvidenceList
          evidence={evidenceHistory?.evidence ?? data.evidence}
          loadEvidence={loadEvidence}
          history={evidenceHistory && {
            incomplete: !evidenceHistory.evidence,
            controls: evidenceHistory.controls,
          }}
        />
      </>
    );
  const currentEvidence: CurrentEvidence = {
    hash: data.report.hash,
    revision: data.revision,
    staleHolds: (data.containment?.holds ?? [])
      .filter((hold) => hold.evidenceStale === true || hold.gate === "stale")
      .map(({ lotId, generation, released, priorApproval }) => ({
        lotId,
        generation,
        released,
        flagged: reportFlagsLot(data.report!, lotId),
        signed: priorApproval === true,
      })),
  };
  const latestCorrection = data.containment?.corrections?.at(-1);
  const latestDecision =
    latestCorrection && latestCorrection.after.hash === data.report.hash
      ? decisionDelta(latestCorrection, currentEvidence)
      : undefined;
  /** True when every flagged reading of the lot is recorded as shipped. */
  const allShipped = (lotId: string) =>
    data.report!.customers.some(({ lots }) => lots.includes(lotId)) &&
    !data.report!.held.includes(lotId);
  /** What a lot's hold still needs, in the words its Disposition cell uses. */
  function gateText(state: LotContainmentView | undefined, lotId: string) {
    const released = state?.released === true;
    const guidance = state && reviewGuidance({
      released,
      flagged: reportFlagsLot(data.report!, lotId),
      evidence: state.evidenceStale === true || state.gate === "stale" ? "stale" : "current",
      signed: state.priorApproval === true,
      approved: state.approved === true,
      markerMismatch: state.markerMismatch === true,
    });
    const releasedStale = released && guidance?.escalate === true;
    const staleClear = guidance?.clear === true;
    const text = state?.gate
      ? releasedStale
        ? RELEASE_ESCALATION
        : staleClear
          ? `This source no longer flags the lot. Clear its stale hold from lot ${lotId}.`
          : state.gate === "no-hold" && !released && allShipped(lotId)
            ? SHIPPED_GATE_TEXT
            : (released ? RELEASED_GATE_TEXT : GATE_TEXT)[state.gate]
      : undefined;
    const chip: State | undefined = !state?.gate
      ? undefined
      : releasedStale
        ? { tone: "danger", label: "Review needed" }
        : staleClear
          ? { tone: "danger", label: "Clear hold" }
          : text === SHIPPED_GATE_TEXT
            ? { tone: "info", label: "Already shipped" }
            : {
                clear: { tone: "neutral", label: "No hold needed" },
                "no-hold": { tone: "warning", label: "No hold yet" },
                "awaiting-approval": { tone: "warning", label: "Waiting for approval" },
                approved: { tone: "success", label: "Approval current" },
                stale: { tone: "danger", label: state.priorApproval ? "Approval out of date" : "Hold out of date" },
                repair: { tone: "warning", label: "Hold needs repair" },
              }[state.gate] as State;
    return { releasedStale, staleClear, text, chip };
  }
  const holdOf = (lotId: string) =>
    data.containment?.holds.find((entry) => entry.lotId === lotId);
  const lotDecisions = data.report.lots.map(({ lot }) => ({ lot, state: holdOf(lot), ...gateText(holdOf(lot), lot) }));
  // Every approval the correction left behind belongs to this calibration and is current again.
  const outdated = latestDecision && !latestDecision.renew ? latestCorrection!.staleApprovals : [];
  const renewedNote = outdated.length > 0 && outdated.every(({ lotId, calibrationId, generation }) =>
    calibrationId === data.calibrationId && holdOf(lotId)?.gate === "approved" &&
      holdOf(lotId)?.generation !== generation)
    ? outdated.length === 1
      ? "That approval has since been renewed."
      : "Those approvals have since been renewed."
    : undefined;
  const escalatedLots = lotDecisions.filter(({ releasedStale }) => releasedStale);
  const heldLots = lotDecisions.filter(({ state, releasedStale }) => state?.held && !releasedStale);
  const unheldLots = data.containment
    ? lotDecisions
        .filter(({ lot, state, releasedStale }) =>
          reportFlagsLot(data.report!, lot) && !state?.held && !releasedStale)
        .map(({ lot }) => lot)
    : [];
  const openLots = unheldLots.filter((lot) => !allShipped(lot));
  const shippedLots = unheldLots.filter(allShipped);
  return (
    <>
      <LookBack
        report={data.report}
        calibrationId={data.calibrationId}
        lab={data.lab}
        records={data.records}
        heading="h1"
        openIssue={openIssue}
        protection={data.protection}
        investigation={investigation}
        onset={onset}
        decision={latestDecision}
        renewedNote={renewedNote}
        notice={data.onsetNeedsReapproval && <p role="status">{ONSET_REAPPROVAL}</p>}
        detail={
          <>
            <UncertaintyNotes report={data.report} instruments={data.lab.instruments} />
            <Glossary />
          </>
        }
        next={
          <div className="next-action">
            <h2>What to do next</h2>
            {!data.containment && (
              <p>Hold and approval status is not loaded. Choose Refresh to read it.</p>
            )}
            {escalatedLots.map(({ lot, state, text }) => (
              <p key={lot}>
                <strong><Chip tone="danger">{state?.held ? "Review needed" : "No hold recorded"}</Chip><span className="sr-only">: </span>lot {lot}.</strong>{" "}
                {text}
              </p>
            ))}
            {heldLots.map(({ lot, state, staleClear, text, chip }) => {
              const lotKey = staleClear && data.lots.find(({ id }) => id === lot)?.issueKey;
              return (
                <Fragment key={lot}>
                  <p>
                    <strong><Chip tone={state!.gate === "approved" ? "info" : chip?.tone ?? "warning"}>{state!.released ? "In a release status" : "On hold"}</Chip><span className="sr-only">: </span>lot {lot}.</strong>{" "}
                    {state!.gate === "approved"
                      ? state!.released
                        ? "Approval from this calibration covers the current evidence, so this calibration needs nothing more on this lot."
                        : "Approval from this calibration covers the current evidence. Open the lot to check for other causes before release."
                      : text}
                  </p>
                  {lotKey && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={() => openIssue(lotKey)}
                    >
                      Open lot {lot}
                    </button>
                  )}
                </Fragment>
              );
            })}
            {openLots.length > 0 && (
              <p>
                <strong><Chip tone="warning">No hold yet</Chip><span className="sr-only">: </span>{openLots.length === 1 ? "lot" : "lots"} {list(openLots)}.</strong>{" "}
                Decide whether to hold {openLots.length === 1 ? "it" : "them"} and
                whether customers need a notice.
              </p>
            )}
            {shippedLots.length > 0 && (
              <p>
                <strong><Chip tone="info">Already shipped</Chip><span className="sr-only">: </span>{shippedLots.length === 1 ? "lot" : "lots"} {list(shippedLots)}.</strong>{" "}
                Decide whether customers need a notice.
              </p>
            )}
            {data.containment && !escalatedLots.length && !heldLots.length && !unheldLots.length && (
              <p>No lot needs a hold under the saved policy.</p>
            )}
            {onset?.proposal && !onset.pending && (
              <p>
                <strong>Onset proposal waiting for approval.</strong> It is under
                Lots and customers. If approved, holds and approvals on this
                evidence need renewing.
              </p>
            )}
            <a className="button primary" href="#containment" onClick={onReview}>
              Review containment
            </a>
          </div>
        }
        guide={guide}
        correction={data.containment?.corrections?.length ? (
          <CorrectionChanges
            corrections={data.containment.corrections}
            truncated={data.containment.correctionsTruncated}
            current={currentEvidence}
          />
        ) : null}
        disposition={(lotId) => {
          const state = holdOf(lotId);
          const { releasedStale, staleClear, text, chip } = gateText(state, lotId);
          const lotKey = staleClear && data.lots.find(({ id }) => id === lotId)?.issueKey;
          const clearedDraft = state?.obsoleteNotice?.mayWithdraw || state?.obsoleteNotice?.resumeRevision ||
            (!state?.noticeIssueId && state?.withdrawals?.length &&
              !data.report!.customers.some((group) => group.lots.includes(lotId)));
          return (
            <>
              {chip && <div className="lot-state"><Chip tone={chip.tone}>{chip.label}</Chip></div>}
              {state?.gate && (
                <p
                  className={releasedStale ? "gate advisory" : "gate"}
                  data-gate={state.gate}
                  data-state={releasedStale ? "released-stale" : undefined}
                >
                  {text}
                </p>
              )}
              {(releasedStale || staleClear) && (
                <>
                  {releasedStale && (
                    <p className="muted">Source needing action: {data.calibrationId}.</p>
                  )}
                  {state?.noticeIssueKey && (
                    <p className="muted">
                      Customer draft {state.noticeIssueKey} is on record. Review it
                      against the corrected evidence.
                    </p>
                  )}
                  {state?.obsoleteNotice && (
                    <p className="muted">
                      Customer draft {state.obsoleteNotice.issueKey} was written for older evidence.{" "}
                      {state.obsoleteNotice.mayWithdraw || state.obsoleteNotice.resumeRevision
                        ? "Review it and withdraw it if it no longer applies."
                        : "Review it."}
                    </p>
                  )}
                </>
              )}
              {state?.held && (
                <p>
                  {releasedStale
                    ? "Hold recorded."
                    : staleClear
                      ? "Held · source no longer flags this lot"
                      : state.approved
                        ? "Held · second-person approval recorded"
                        : state.gate === "stale"
                          ? "Held · older evidence, a new hold is needed"
                          : state.gate === "repair"
                            ? "Held · hold needs repair"
                            : "Held · awaiting second-person approval"}
                </p>
              )}
              {state?.fictionalHolder && (
                <p className="muted fixture-note">
                  This hold was placed by the fictional sample technician (a
                  fixture, not a real person).{" "}
                  {state.approved
                    ? "A different person approved it."
                    : state.gate === "awaiting-approval" || !state.gate
                      ? "A different person approves it; on sample data working alone, that is you."
                      : ""}{" "}
                  It is a walkthrough, not a real quality decision.
                </p>
              )}
              <div className="actions">
                {staleClear && lotKey && (
                  <button
                    type="button"
                    className="text-button"
                    aria-label={`Open lot ${lotId} to clear its stale hold`}
                    disabled={busy}
                    onClick={() => openIssue(lotKey)}
                  >
                    Open lot {lotId}
                  </button>
                )}
                {!staleClear && (
                  <button
                    type="button"
                    aria-label={`${state?.held ? "Repair hold on" : "Hold"} lot ${lotId}`}
                    disabled={!onContainment || !state}
                    aria-disabled={actionsBlocked || !onContainment || !state}
                    onClick={() => {
                      if (!actionsBlocked) onContainment?.("holdLot", lotId);
                    }}
                  >
                    {state?.held ? "Repair hold" : "Hold"}
                  </button>
                )}
                {!clearedDraft && state?.noticeUnresolved !== "unknown" && <button
                  type="button"
                  aria-label={`Draft notice for lot ${lotId}`}
                  disabled={!onContainment || !state}
                  aria-disabled={actionsBlocked || !onContainment || !state}
                  onClick={() => {
                    if (!actionsBlocked) onContainment?.("draftNotice", lotId);
                  }}
                >
                  Draft notice
                </button>}
                {state?.held && !staleClear && (
                  <button
                    type="button"
                    aria-label={`Approve release for lot ${lotId}`}
                    disabled={
                      !onContainment || (!state.maySign && !state.approved)
                    }
                    aria-disabled={actionsBlocked || !onContainment || !state.maySign}
                    aria-describedby={
                      !staleClear && !state.maySign && !state.approved && state.reason
                        ? `${reasonId}-${lotId}`
                        : undefined
                    }
                    onClick={() => {
                      if (!actionsBlocked && state.maySign)
                        onContainment?.("signRelease", lotId);
                    }}
                  >
                    Approve release
                  </button>
                )}
                {state?.noticeIssueKey && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => openIssue(state.noticeIssueKey!)}
                  >
                    Open draft {state.noticeIssueKey}
                  </button>
                )}
                {state && noticeHistory(state)}
              </div>
              {state?.held &&
                !staleClear &&
                !state.maySign &&
                !state.approved &&
                state.reason && (
                  <p className="muted gate-reason" id={`${reasonId}-${lotId}`}>
                    {state.reason}
                  </p>
                )}
              {containmentFeedback?.lotId === lotId && containmentFeedback.content}
            </>
          );
        }}
        lotsNote={
          <p className="muted">
            Holds and notices use the saved policy, {ONSETS[data.report.policy]}.
            A flagged lot needs a hold and a different person's approval of
            the current evidence before release. The app records the primary hold's
            approval in Jira and keeps only the current approval for each additional
            hold in private app storage. Renewing an additional hold clears its
            previous approval. A qualified person makes the quality decision.
            Notices are drafts for a human to send.
          </p>
        }
      />
      {looseFeedback}
      {historicalNotices}
      <StoredEvidenceList
        evidence={evidenceHistory?.evidence ?? data.evidence}
        currentHash={data.report.hash}
        loadEvidence={loadEvidence}
        history={evidenceHistory && {
          incomplete: !evidenceHistory.evidence,
          controls: evidenceHistory.controls,
        }}
      />
      {investigation && challengeApplies(data.report, data.calibrationId) && (
        <Challenge
          key={investigation.revision}
          client={investigation.client}
          revision={investigation.revision}
          issueId={investigation.issueId}
          busy={investigation.busy}
          report={data.report}
          calibrationId={data.calibrationId}
          heading="h1"
        />
      )}
      <ImpactRecord
        report={data.report}
        lab={data.lab}
        holds={data.containment?.holds ?? []}
        protection={data.protection}
        evidence={data.evidence}
        loadEvidence={loadEvidence}
        evidencePages={data.evidenceCursor && evidenceHistory ? {
          cursor: data.evidenceCursor,
          loadAll: evidenceHistory.loadAll,
        } : undefined}
        attach={attachRecord}
        snapshotEpoch={investigation?.snapshotEpoch}
        busy={busy}
        {...impact}
        // Without a fresh containment read the record cannot be exported.
        blocked={Boolean(impact?.blocked) || !data.containment}
      />
    </>
  );
}
