import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  Instrument,
  LookBackReport,
  Measurement,
} from "../../../shared/engine.ts";
import type {
  CasePage,
  CasePreview,
  CaseSummary,
  CaseView,
} from "../../src/case-import.ts";
import {
  CASE_MAX_BYTES,
  CASE_REVIEW_ISSUE_GONE,
  CASE_REVIEW_ISSUE_MOVED,
} from "../../src/records.ts";
import pressureExample from "../../test/fixtures/cases/pressure.json" with { type: "json" };
import pressureReversal from "../../test/fixtures/cases/pressure-reversal.json" with { type: "json" };
import torqueExample from "../../test/fixtures/cases/torque.json" with { type: "json" };
import type { Client } from "./client.ts";
import { CSV_HEADER, parseMeasurementCsv } from "./csv.ts";
import { canonical } from "./impact-record.ts";
import { LookBack } from "./Panel.tsx";

const EXAMPLES = [
  { name: "pressure", label: "Load pressure example", data: pressureExample },
  {
    name: "pressure-reversal",
    label: "Load pressure reversal example",
    data: pressureReversal,
  },
  { name: "torque", label: "Load torque example", data: torqueExample },
] as const;
const matchesExampleId = (caseId: string) =>
  EXAMPLES.some((example) => example.data.caseId === caseId);

type AmendmentRow = Pick<
  Measurement,
  "id" | "instrumentId" | "at" | "value" | "lot"
>;
type CaseReview = NonNullable<CaseView["reviews"]>[number];
const PRESSURE_EXCHANGE = "Preview 001 ↔ 003 exchange";
const [pressureFirst, , pressureThird] = pressureReversal.measurements;
const pressureEvidence = canonical({
  title: pressureReversal.title,
  instruments: pressureReversal.instruments,
  calibrations: pressureReversal.calibrations.map(({ unit, ...row }) => row),
  lots: pressureReversal.lots.map((lot) => ({
    ...lot,
    instrumentIds: lot.specifications.map(({ instrumentId }) => instrumentId),
    specifications: lot.specifications.map(({ unit, ...spec }) => spec),
  })),
  measurements: pressureReversal.measurements,
  evidence: pressureReversal.evidence,
});

function matchesPressureEvidence({
  title, instruments, calibrations, lots, measurements, evidence,
}: CaseView) {
  return canonical({ title, instruments, calibrations, lots, measurements, evidence }) === pressureEvidence;
}

function pressureExchange(measurements: readonly AmendmentRow[]) {
  const first = measurements.find(({ id }) => id === pressureFirst.id);
  const third = measurements.find(({ id }) => id === pressureThird.id);
  if (first?.value !== pressureFirst.value || third?.value !== pressureThird.value)
    return;
  return [{ ...first, value: third.value }, { ...third, value: first.value }];
}

/** Mirrors the Rovo advisories: read-only notes that never change a verdict. */
export function uncertaintyNotes(
  report: Pick<LookBackReport, "results" | "policy">,
  instruments: Instrument[],
) {
  const resolutions = new Map(
    instruments.map(({ id, resolution }) => [id, resolution]),
  );
  let advisory = false;
  let recorded = false;
  let lowReadability = false;
  for (const row of report.results) {
    const uPrime = row.models[report.policy].U[1];
    const tur = uPrime > 0 ? (row.upper - row.lower) / (2 * uPrime) : Infinity;
    if (
      (row.decisionRule.kind === "guarded" &&
        uPrime > row.decisionRule.guardBand) ||
      tur < 4
    )
      advisory = true;
    const resolution = resolutions.get(row.instrumentId);
    if (resolution !== undefined) {
      recorded = true;
      if (row.U / row.k < resolution / (2 * Math.sqrt(3)))
        lowReadability = true;
    }
  }
  return { advisory, recorded, lowReadability };
}

export function UncertaintyNotes({
  report,
  instruments,
}: {
  report: Pick<LookBackReport, "results" | "policy">;
  instruments: Instrument[];
}) {
  const { advisory, recorded, lowReadability } = uncertaintyNotes(
    report,
    instruments,
  );
  return (
    <>
      {advisory && (
        <div className="advisory" role="note" aria-label="Uncertainty advisory">
          <p>
            <strong>Uncertainty advisory.</strong> For one or more readings the
            combined uncertainty <abbr title="combined expanded uncertainty">U′</abbr>{" "}
            is larger than the guard band <i>w</i>, or the{" "}
            <abbr title="test uncertainty ratio">TUR</abbr> is below 4:1.
          </p>
          <p>
            Verdicts still compare the corrected value with the limits and any
            fixed guard band agreed at release. This note changes no verdict.
          </p>
        </div>
      )}
      {recorded && (
        <p className="field-note readability-note" role="note" aria-label="Resolution note">
          Instrument resolution is recorded metadata. It is not added again to
          U′, because each measurement’s U is expected to include readability.
          {lowReadability &&
            " For one or more readings the measurement’s standard uncertainty (U/k) is below resolution ÷ (2√3), so check that U covers readability."}
        </p>
      )}
    </>
  );
}

/** The uncertainty notes' warnings in one visible line each, for views that keep the full notes in a disclosure. */
export function UncertaintyLines({
  report,
  instruments,
}: {
  report: Pick<LookBackReport, "results" | "policy">;
  instruments: Instrument[];
}) {
  const { advisory, lowReadability } = uncertaintyNotes(report, instruments);
  return (
    <>
      {advisory && (
        <p className="uncertainty-line">
          <strong>Uncertainty advisory:</strong> for one or more readings the
          measurement uncertainty is large compared with the limits or the
          safety margin. This changes no verdict. See Show the detail.
        </p>
      )}
      {lowReadability && (
        <p className="uncertainty-line">
          <strong>Resolution note:</strong> for one or more readings the
          recorded uncertainty looks too small for the instrument’s resolution.
          See Show the detail.
        </p>
      )}
    </>
  );
}

export function Glossary() {
  return (
    <dl className="glossary" aria-label="Terms used on this page">
      <div>
        <dt>As-found</dt>
        <dd>the instrument’s error as received for calibration, before any adjustment</dd>
      </div>
      <div>
        <dt>U′</dt>
        <dd>
          Combined expanded uncertainty: the uncertainty around a corrected
          reading, not a guaranteed bound
        </dd>
      </div>
      <div>
        <dt>
          Guard band <i>w</i>
        </dt>
        <dd>the fixed safety margin inside the limits, agreed at release</dd>
      </div>
      <div>
        <dt>TUR</dt>
        <dd>Test uncertainty ratio: tolerance width ÷ 2U′; below 4:1 is flagged</dd>
      </div>
      <div>
        <dt>Indeterminate</dt>
        <dd>too close to a limit to call pass or fail, or dependent on when the fault began</dd>
      </div>
    </dl>
  );
}

function CaseComparison({
  comparison,
}: {
  comparison: NonNullable<CasePreview["comparison"]>;
}) {
  const customers = (entries: typeof comparison.savedCustomers) =>
    entries.map(({ customer, lots }) => `${customer} (${lots.join(", ")})`).join(", ") || "None";
  type Side = NonNullable<(typeof comparison.measurements)[number]["saved"]>;
  const arithmetic: [string, (side: Side) => string][] = [
    ["Recorded reading", (side) => `${side.reading} ${side.unit}`],
    ["Recorded at", (side) => side.at],
    ["Instrument", (side) => side.instrumentId],
    ["Calibration paths", (side) => side.paths.map((path) => path.join(" → ")).join(", ")],
    ["Lot", (side) => side.lot],
    ["Customer", (side) => side.customer ?? "None"],
    ["Shipment", (side) => side.shipped ? "Shipped" : "Unshipped"],
    ["Reporting error b", (side) => `${side.bias} ${side.unit}`],
    ["Corrected v − b", (side) => `${side.corrected} ${side.unit}`],
    ["Expanded uncertainty U′", (side) => `${side.uncertainty} ${side.unit}`],
    ["Coverage interval", (side) => `${side.coverage} ${side.unit}`],
    ["Specification", (side) => `${side.limits} ${side.unit}`],
    ["Decision rule", (side) => side.rule],
    ["Policy verdict", (side) => side.verdict],
    ["Overall verdict", (side) => side.overall],
  ];
  return (
    <>
      <table className="case-table">
        <caption>Saved and proposed outcomes for {comparison.calibrationId}</caption>
        <thead>
          <tr><th scope="col">Outcome</th><th scope="col">Saved</th><th scope="col">Proposed</th></tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Failed measurements</th>
            <td data-label="Saved">{comparison.savedFailures.join(", ") || "None"}</td>
            <td data-label="Proposed">{comparison.proposedFailures.join(", ") || "None"}</td>
          </tr>
          <tr>
            <th scope="row">Shipped customers requiring review</th>
            <td data-label="Saved">{customers(comparison.savedCustomers)}</td>
            <td data-label="Proposed">{customers(comparison.proposedCustomers)}</td>
          </tr>
        </tbody>
      </table>
      {comparison.measurements.length ? (
        <>
          <h4>Changed measurement evidence</h4>
          {comparison.measurements.map(({ id, saved, proposed }) => (
            <details key={id}>
              <summary>{id}</summary>
              <table className="case-table">
                <caption>{id} arithmetic</caption>
                <thead>
                  <tr><th scope="col">Evidence</th><th scope="col">Saved</th><th scope="col">Proposed</th></tr>
                </thead>
                <tbody>
                  {arithmetic.map(([label, format]) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      <td data-label="Saved">{saved ? format(saved) : "Outside look-back"}</td>
                      <td data-label="Proposed">{proposed ? format(proposed) : "Outside look-back"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ))}
        </>
      ) : <p>No measurement evidence changed in this look-back.</p>}
    </>
  );
}

function Consequences({
  preview,
  before,
  exchange = false,
}: {
  preview: CasePreview;
  before?: CasePreview;
  exchange?: boolean;
}) {
  if (!preview.lookBacks.length)
    return <p>No failed calibration recorded in this case.</p>;
  const all = [...preview.lookBacks, ...(before?.lookBacks ?? [])];
  const madeWorse = all.some((entry) => entry.counts["not made worse"] > 0);
  const rejected = all.some(
    (entry) => entry.counts["not accepted at release"] > 0,
  );
  const held = all.some((entry) => entry.held.length > 0);
  const value = (original: string | number, after: string | number) =>
    before ? (
      <span>
        <span className="case-comparison-value">
          {exchange ? "Before exchange" : "Saved"} {original}
        </span>
        <span className="case-comparison-value">
          {exchange ? "After exchange" : "Proposed"} {after}
        </span>
      </span>
    ) : (
      after
    );
  return (
    <table className="case-table">
      <caption>
        {exchange
          ? "Before and after the pressure exchange"
          : before
            ? "Saved evidence against proposed measurement amendment"
            : "Calculated consequences"}{" "}
        under the {exchange ? "" : "saved "}{preview.policy} policy
      </caption>
      <thead>
        <tr>
          <th scope="col">Failed calibration</th>
          <th scope="col">Still conforms</th>
          <th scope="col">Now fails</th>
          <th scope="col">Indeterminate</th>
          {madeWorse && <th scope="col">Not made worse</th>}
          {rejected && <th scope="col">Not accepted at release</th>}
          <th scope="col">Shipped customers requiring review</th>
          {held && <th scope="col">Unshipped lots requiring review</th>}
        </tr>
      </thead>
      <tbody>
        {preview.lookBacks.map((entry) => {
          const original = before?.lookBacks.find(
            (row) => row.calibrationId === entry.calibrationId,
          );
          return (
            <tr key={entry.calibrationId}>
              <th scope="row">{entry.calibrationId}</th>
              <td data-label="Still conforms">
                {value(
                  original?.counts["still conforms"] ?? 0,
                  entry.counts["still conforms"],
                )}
              </td>
              <td data-label="Now fails">
                {value(
                  original?.counts["now fails"] ?? 0,
                  entry.counts["now fails"],
                )}
              </td>
              <td data-label="Indeterminate">
                {value(
                  original?.counts.indeterminate ?? 0,
                  entry.counts.indeterminate,
                )}
              </td>
              {madeWorse && (
                <td data-label="Not made worse">
                  {value(
                    original?.counts["not made worse"] ?? 0,
                    entry.counts["not made worse"],
                  )}
                </td>
              )}
              {rejected && (
                <td data-label="Not accepted at release">
                  {value(
                    original?.counts["not accepted at release"] ?? 0,
                    entry.counts["not accepted at release"],
                  )}
                </td>
              )}
              <td data-label="Shipped customers requiring review">
                {value(
                  original?.customers
                    .map(
                      ({ customer, lots }) =>
                        `${customer} (${lots.join(", ")})`,
                    )
                    .join(", ") || "None",
                  entry.customers
                    .map(
                      ({ customer, lots }) =>
                        `${customer} (${lots.join(", ")})`,
                    )
                    .join(", ") || "None",
                )}
              </td>
              {held && (
                <td data-label="Unshipped lots requiring review">
                  {value(
                    original?.held.join(", ") || "None",
                    entry.held.join(", ") || "None",
                  )}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function CaseRecords({ preview }: { preview: CasePreview }) {
  return (
    <details className="case-records">
      <summary>
        Instruments, calibrations, lots, measurements and dated evidence
      </summary>
      <h3>Instruments</h3>
      <ul>
        {preview.instruments.map((instrument) => (
          <li key={instrument.id}>
            {instrument.id} — {instrument.kind}, {instrument.unit}
            {instrument.nominal !== undefined &&
              `, nominal ${instrument.nominal} ${instrument.unit}`}
            {instrument.resolution !== undefined &&
              `, resolution ${instrument.resolution} ${instrument.unit}`}
          </li>
        ))}
      </ul>
      <table className="case-table">
        <caption>Calibration ancestry and recorded adjustments</caption>
        <thead>
          <tr>
            <th scope="col">Calibration</th>
            <th scope="col">Parent</th>
            <th scope="col">Instrument</th>
            <th scope="col">Recorded at</th>
            <th scope="col">Comparison</th>
            <th scope="col">As-found</th>
            <th scope="col">As-left</th>
            <th scope="col">Result</th>
            <th scope="col">Adjustment</th>
          </tr>
        </thead>
        <tbody>
          {preview.calibrations.map((calibration) => (
            <tr key={calibration.id}>
              <th scope="row">{calibration.id}</th>
              <td data-label="Parent">
                {calibration.standardId ?? "Unlinked"}
              </td>
              <td data-label="Instrument">{calibration.instrumentId}</td>
              <td data-label="Recorded at">
                {calibration.at}
                {calibration.validUntil && (
                  <span className="case-comparison-value">
                    Valid until {calibration.validUntil}
                  </span>
                )}
              </td>
              <td data-label="Comparison">
                {calibration.link === "offset" ? "Offset" : "Relative"}
                {calibration.point !== undefined && ` at ${calibration.point}`}
              </td>
              <td data-label="As-found">
                {calibration.asFound} ± {calibration.asFoundU}, k = {calibration.k}
              </td>
              <td data-label="As-left">
                {calibration.asLeft === undefined
                  ? "Not recorded"
                  : `${calibration.asLeft} ± ${calibration.asLeftU}`}
              </td>
              <td data-label="Result">
                {calibration.result === "pass" ? "Pass" : "Fail"}
              </td>
              <td data-label="Adjustment">
                {calibration.adjusted ? "Adjusted" : "No adjustment"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="case-table">
        <caption>Lots and recorded shipment status</caption>
        <thead>
          <tr>
            <th scope="col">Lot</th>
            <th scope="col">Customer</th>
            <th scope="col">Shipment</th>
          </tr>
        </thead>
        <tbody>
          {preview.lots.map((lot) => (
            <tr key={lot.id}>
              <th scope="row">{lot.id}</th>
              <td data-label="Customer">{lot.customer}</td>
              <td data-label="Shipment">
                {lot.shipped ? "Shipped" : "Not recorded as shipped"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="case-table">
        <caption>Recorded release specifications</caption>
        <thead>
          <tr>
            <th scope="col">Lot</th>
            <th scope="col">Instrument</th>
            <th scope="col">Lower</th>
            <th scope="col">Upper</th>
            <th scope="col">U</th>
            <th scope="col">k</th>
            <th scope="col">Decision rule</th>
          </tr>
        </thead>
        <tbody>
          {preview.lots.flatMap((lot) =>
            lot.specifications.map((spec) => (
              <tr key={`${lot.id}/${spec.instrumentId}`}>
                <th scope="row">{lot.id}</th>
                <td data-label="Instrument">{spec.instrumentId}</td>
                <td data-label="Lower">{spec.lower}</td>
                <td data-label="Upper">{spec.upper}</td>
                <td data-label="U">{spec.U}</td>
                <td data-label="k">{spec.k}</td>
                <td data-label="Decision rule">
                  {spec.decisionRule.kind === "simple"
                    ? "Simple"
                    : `Guarded, band ${spec.decisionRule.guardBand}`}
                </td>
              </tr>
            )),
          )}
        </tbody>
      </table>
      {preview.measurements.length > 0 && (
        <table className="case-table">
          <caption>Historical measurements</caption>
          <thead>
            <tr>
              <th scope="col">Measurement</th>
              <th scope="col">Instrument</th>
              <th scope="col">Recorded at</th>
              <th scope="col">Value</th>
              <th scope="col">Lot</th>
            </tr>
          </thead>
          <tbody>
            {preview.measurements.map((row) => (
              <tr key={row.id}>
                <th scope="row">{row.id}</th>
                <td data-label="Instrument">{row.instrumentId}</td>
                <td data-label="Recorded at">{row.at}</td>
                <td data-label="Value">
                  {row.value} {row.unit}
                </td>
                <td data-label="Lot">{row.lot}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>Dated evidence</h3>
      {preview.evidence.length ? (
        <dl className="case-evidence">
          {preview.evidence.map((entry) => (
            <div key={entry.id}>
              <dt>
                {entry.id} — {entry.kind}
              </dt>
              <dd>
                {entry.instrumentId} at {entry.at}
              </dd>
              <dd>{entry.reference}</dd>
              <dd>{entry.summary}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>No maintenance or deviation evidence recorded.</p>
      )}
    </details>
  );
}

export function CaseImport({
  client,
  refreshVersion = 0,
}: {
  client: Client;
  refreshVersion?: number;
}) {
  const ids = useId();
  const [expanded, setExpanded] = useState(false);
  const [acknowledged, setAcknowledged] = useState<CaseView>();
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<CasePage["nextCursor"]>();
  const [listingCases, setListingCases] = useState(false);
  const [json, setJson] = useState("");
  const [preview, setPreview] = useState<CasePreview>();
  const [exchangePreview, setExchangePreview] = useState<{
    before: CasePreview;
    after: CasePreview;
  }>();
  const [saved, setSaved] = useState<CaseView>();
  const [reviewKeys, setReviewKeys] = useState(() => new Map<CaseReview, string>());
  const [reviewKeyStates, setReviewKeyStates] = useState(() => new Map<CaseReview, string>());
  const [csv, setCsv] = useState("");
  const [amendment, setAmendment] = useState<{
    view: CaseView;
    rows: AmendmentRow[];
    revision: string;
  }>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [amendmentError, setAmendmentError] = useState("");
  const [status, setStatus] = useState("");
  const sequence = useRef(0);
  const listing = useRef(0);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const focusPreview = useRef(false);
  const lastRefresh = useRef(refreshVersion);
  useLayoutEffect(() => {
    setExpanded(false);
    setCases([]);
    setNextCursor(undefined);
    setListingCases(false);
    setJson("");
    setPreview(undefined);
    setSaved(undefined);
    setCsv("");
    setAmendment(undefined);
    setBusy("");
    setError("");
    setListError("");
    setRefreshError("");
    setAmendmentError("");
    setStatus("");
    focusPreview.current = false;
    return () => {
      sequence.current++;
      listing.current++;
    };
  }, [client]);

  useEffect(() => {
    if (!preview || !focusPreview.current) return;
    focusPreview.current = false;
    previewHeading.current?.focus();
  }, [preview]);

  useEffect(() => {
    let active = true;
    setReviewKeys(new Map());
    setReviewKeyStates(new Map());
    if (!saved?.report || !saved.calibrationId || !saved.reviews?.length) return;
    const { caseId, reviews } = saved;
    void (async () => {
      for (const review of reviews) {
        if (!active) break;
        if (!review.hasIssue) continue;
        const { revision, calibrationId, reportHash } = review;
        // Use the caller's Jira access; an unreadable issue has no display key.
        let key: string | undefined;
        try {
          key = await client.request<string>("openCaseReview", {
            caseId, revision, calibrationId, reportHash,
            ...(review.retained ? { retained: true } : {}),
          });
        } catch (error: unknown) {
          if (!active) break;
          setReviewKeyStates((states) =>
            new Map(states).set(review, error instanceof Error ? error.message : ""));
          continue;
        }
        if (active && key) setReviewKeys((keys) => new Map(keys).set(review, key));
      }
    })();
    return () => { active = false; };
  }, [client, saved]);

  async function listCases(cursor?: CasePage["nextCursor"]) {
    const request = ++listing.current;
    setListingCases(true);
    try {
      const page = await client.request<CasePage>(
        "listCases",
        cursor ? { cursor } : undefined,
      );
      if (request === listing.current) {
        setCases((current) =>
          cursor
            ? [
                ...current,
                ...page.cases.filter(
                  (entry) =>
                    !current.some(({ caseId }) => caseId === entry.caseId),
                ),
              ]
            : page.cases,
        );
        setNextCursor(page.nextCursor);
        setListError("");
      }
    } catch (problem: unknown) {
      if (request === listing.current) {
        setListError(
          problem instanceof Error
            ? problem.message
            : "Saved cases could not be loaded. Retry loading cases.",
        );
      }
    } finally {
      if (request === listing.current) setListingCases(false);
    }
  }

  async function request<T>(
    name: string,
    payload: Record<string, unknown>,
    message: string,
    apply: (value: T) => void | Promise<void>,
    fail = setError,
  ) {
    const current = ++sequence.current;
    setBusy(message);
    setError("");
    setStatus("");
    try {
      const value = await client.request<T>(name, payload);
      if (current === sequence.current) await apply(value);
    } catch (problem: unknown) {
      if (current === sequence.current) {
        fail(
          problem instanceof Error
            ? problem.message
            : "The case request failed. Retry after checking the fields.",
        );
        if (name === "createCaseReview" || name === "checkCaseReview") {
          try {
            const value = await client.request<CaseView>("openCase", {
              caseId: payload.caseId,
              calibrationId: payload.calibrationId,
            });
            if (current === sequence.current) applyReview(value);
          } catch (refreshProblem: unknown) {
            if (current === sequence.current)
              setRefreshError(refreshProblem instanceof Error
                ? refreshProblem.message
                : "The saved case could not be refreshed.");
          }
        }
      }
    } finally {
      if (current === sequence.current) setBusy("");
    }
  }

  function applyReview(value: CaseView) {
    if (saved && value.calibrationId !== saved.calibrationId) {
      selectCase(saved.caseId, saved.calibrationId, true);
      return;
    }
    setSaved(value);
    setAcknowledged(undefined);
    setRefreshError("");
    if (saved?.revision !== value.revision) {
      setPreview((current) =>
        current?.caseId === value.caseId ? undefined : current,
      );
      setAmendment(undefined);
    }
  }

  function editJson(value: string) {
    sequence.current++;
    setBusy("");
    setJson(value);
    setPreview(undefined);
    setError("");
    setStatus("");
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    editJson("");
    if (file.size > CASE_MAX_BYTES) {
      setError("Case JSON must be no larger than 256 KiB (UTF-8).");
      return;
    }
    const current = ++sequence.current;
    setBusy("Reading case file…");
    try {
      const bytes = await file.arrayBuffer();
      if (current !== sequence.current) return;
      try {
        setJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        setError("Case file must be valid UTF-8. Choose a UTF-8 JSON file.");
      }
    } catch {
      if (current === sequence.current)
        setError("Case file could not be read. Choose it again.");
    } finally {
      if (current === sequence.current) setBusy("");
    }
  }

  function selectCase(
    caseId: string,
    calibrationId?: string,
    keepDraft = false,
  ) {
    setPreview(undefined);
    setAcknowledged(undefined);
    setAmendment(undefined);
    setAmendmentError("");
    if (!keepDraft) {
      setCsv("");
    }
    void request<CaseView>(
      "openCase",
      { caseId, ...(calibrationId ? { calibrationId } : {}) },
      "Opening case…",
      (value) => {
        setSaved(value);
        setRefreshError("");
      },
      keepDraft ? setRefreshError : setError,
    );
  }

  function refreshCases() {
    void listCases();
    if (saved) selectCase(saved.caseId, saved.calibrationId, true);
    else setPreview(undefined);
  }

  useLayoutEffect(() => {
    if (lastRefresh.current === refreshVersion || busy) return;
    lastRefresh.current = refreshVersion;
    if (expanded || saved) refreshCases();
    else setPreview(undefined);
  }, [refreshVersion, busy]);

  function previewJson(
    source: string,
    onPreview?: (value: CasePreview) => void,
  ) {
    setPreview(undefined);
    if (new TextEncoder().encode(source).length > CASE_MAX_BYTES) {
      setError("Case JSON must be no larger than 256 KiB (UTF-8).");
      return;
    }
    if (
      new TextEncoder().encode(JSON.stringify({ json: source })).length >
      480_000
    ) {
      setError(
        "The case request is too large after JSON escaping. Reduce the file and preview again.",
      );
      return;
    }
    void request<CasePreview>(
      "previewCase",
      { json: source },
      "Previewing case…",
      (value) => {
        setPreview(value);
        focusPreview.current = true;
        onPreview?.(value);
      },
    );
  }

  function loadExample(example: (typeof EXAMPLES)[number]) {
    const source = JSON.stringify(example.data, null, 2);
    sequence.current++;
    setBusy("");
    setJson(source);
    setPreview(undefined);
    setError("");
    previewJson(source, (value) => {
      focusPreview.current = true;
      setStatus(
        value.existingCase === "same-source"
          ? `This fictional example is already saved. Open saved ${value.title} to review it.`
          : value.existingCase === "different-source"
            ? `A saved case with this case ID has different data from this fictional example. Nothing new is saved.`
            : `Fictional example previewed. Nothing is saved until you choose Import ${value.title}.`,
      );
    });
  }

  function previewPressureExchange(before: CasePreview) {
    const rows = pressureExchange(before.measurements);
    if (!rows) return;
    const source = {
      ...pressureReversal,
      measurements: pressureReversal.measurements.map((row) => ({
        ...row,
        value: rows.find(({ id }) => id === row.id)?.value ?? row.value,
      })),
    };
    void request<CasePreview>(
      "previewCase",
      { json: JSON.stringify(source) },
      "Previewing pressure exchange…",
      (after) => {
        if (after.existingCase || after.policy !== before.policy) {
          setPreview(undefined);
          setError("The case or its policy changed. Preview the original case again.");
          return;
        }
        setExchangePreview({ before, after });
        setStatus("Read-only exchange preview. Import saves the original readings.");
      },
    );
  }

  function previewMeasurements(source = csv) {
    if (!saved) return;
    setAmendment(undefined);
    setAmendmentError("");
    try {
      const records = [
        ...saved.instruments.map((data) => ({
          kind: "instrument" as const,
          data,
        })),
        ...saved.lots.map((data) => ({ kind: "lot" as const, data })),
      ];
      const rows = parseMeasurementCsv(source, records).map(
        ({ id, instrumentId, at, value, lot }) => ({
          id,
          instrumentId,
          at,
          value,
          lot,
        }),
      );
      const revision = saved.revision;
      void request<CaseView>(
        "previewCaseAmendment",
        {
          caseId: saved.caseId,
          revision,
          rows,
          ...(saved.calibrationId
            ? { calibrationId: saved.calibrationId }
            : {}),
        },
        "Previewing measurement amendment…",
        (view) => {
          setAmendment({ view, rows, revision });
          setStatus("Measurement amendment preview ready.");
        },
        setAmendmentError,
      );
    } catch (problem: unknown) {
      setAmendmentError(
        problem instanceof Error
          ? problem.message
          : "The CSV could not be read.",
      );
    }
  }

  const savedExchange = saved?.caseId === pressureReversal.caseId &&
    matchesPressureEvidence(saved)
    ? pressureExchange(saved.measurements)
    : undefined;

  return (
    <section
      className="case-import"
      aria-labelledby={`${ids}-heading`}
      aria-busy={!!busy}
    >
      <h2 id={`${ids}-heading`}>
        <button
          type="button"
          className="case-toggle"
          aria-expanded={expanded}
          aria-controls={`${ids}-body`}
          onClick={() => {
            setExpanded(!expanded);
            if (!expanded) void listCases();
          }}
        >
          Import case
        </button>
      </h2>
      <p className="opener">
        Import a version 1 laboratory case JSON file containing your own
        records: instruments, calibrations, lots and measurements. Containment
        recalculates every affected reading and shows the result before
        anything is saved.
      </p>
      <div id={`${ids}-body`} hidden={!expanded}>
        <details>
          <summary>Case format version 1</summary>
          <p>
            Required fields are version, caseId, title, instruments,
            calibrations, lots, measurements and evidence. Record units with
            calibrations, release specifications and measurements. Dates use
            full ISO timestamps with a timezone.
          </p>
        </details>
        {error && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
        {(busy || status) && (
          <p role="status" aria-live="polite">
            {busy || status}
          </p>
        )}
        <div className="case-inputs">
          <div
            className="case-examples"
            role="group"
            aria-labelledby={`${ids}-examples-heading`}
          >
            <h3 id={`${ids}-examples-heading`}>Fictional examples</h3>
            <p className="field-note" id={`${ids}-examples-note`}>
              Load a fictional laboratory case into Case JSON and run a
              read-only preview. Nothing is saved until you choose Import.
            </p>
            <div className="actions">
              {EXAMPLES.map((example) => (
                <button
                  key={example.name}
                  type="button"
                  disabled={!!busy}
                  aria-describedby={`${ids}-examples-note`}
                  onClick={() => loadExample(example)}
                >
                  {example.label}
                </button>
              ))}
            </div>
          </div>
          <label>
            Case file
            <input
              type="file"
              accept=".json,application/json"
              disabled={!!busy}
              onChange={(event) => {
                void readFile(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
          </label>
          <label>
            Case JSON
            <textarea
              rows={8}
              spellCheck={false}
              value={json}
              disabled={!!busy && busy !== "Previewing case…"}
              onChange={(event) => editJson(event.target.value)}
            />
          </label>
          <div className="actions">
            <button
              type="button"
              disabled={!!busy || !json.trim()}
              onClick={() => previewJson(json)}
            >
              Preview case
            </button>
          </div>
        </div>
        {preview && (
          <div className="case-preview">
            <h3 tabIndex={-1} ref={previewHeading}>Preview {preview.title}</h3>
            <p>
              <code>{preview.caseId}</code>
            </p>
            <p>
              {preview.counts.instruments} instruments,{" "}
              {preview.counts.calibrations} calibrations, {preview.counts.lots}{" "}
              lots, {preview.counts.measurements} measurements and{" "}
              {preview.counts.evidence} dated evidence records
              {preview.existingCase ? "." : " will be created."}
            </p>
            {preview.caseId === pressureReversal.caseId &&
              !preview.existingCase &&
              json === JSON.stringify(pressureReversal, null, 2) && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => previewPressureExchange(preview)}
                >
                  {PRESSURE_EXCHANGE}
                </button>
              )}
            {exchangePreview?.before === preview ? (
              <Consequences preview={exchangePreview.after} before={preview} exchange />
            ) : (
              <Consequences preview={preview} />
            )}
            {preview.comparison && <CaseComparison comparison={preview.comparison} />}
            <CaseRecords preview={preview} />
            {preview.existingCase === "same-source" ? (
              <>
                <p>This case was already imported. Open its saved evidence.</p>
                <button
                  type="button"
                  disabled={!!busy || !!csv}
                  onClick={() => selectCase(preview.caseId)}
                >
                  Open saved {preview.title}
                </button>
              </>
            ) : preview.existingCase === "different-source" ? (
              <p>
                This case ID already exists with different source data. Give the
                file a new case ID to import it separately.
              </p>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!!busy || !!csv}
                onClick={() =>
                  void request<CaseView>(
                    "importCase",
                    { json, digest: preview.digest },
                    "Importing case…",
                    (value) => {
                      setSaved(value);
                      setPreview(undefined);
                      setJson("");
                      setCsv("");
                      setAmendment(undefined);
                      setAmendmentError("");
                      setRefreshError("");
                      setListError("");
                      listing.current++;
                      setListingCases(false);
                      setCases((current) => [
                        ...current.filter(
                          (entry) => entry.caseId !== value.caseId,
                        ),
                        {
                          caseId: value.caseId,
                          title: value.title,
                          source: "imported",
                        },
                      ]);
                      const result = value.existingCase === "same-source"
                        ? "Existing case loaded."
                        : "Case imported.";
                      setStatus(value.report
                        ? `${result} The saved Look-back is shown below.`
                        : result);
                    },
                  )
                }
              >
                Import {preview.title}
              </button>
            )}
            {csv && (
              <p className="muted">
                Save or discard the case CSV before importing another case.
              </p>
            )}
          </div>
        )}
        <div className="case-library">
          <h3>Imported cases</h3>
          {listError && (
            <p className="problem" role="alert">
              {listError}
            </p>
          )}
          {cases.length ? (
            <ul className="case-list">
              {cases.map((entry) => (
                <li key={entry.caseId}>
                  <button
                    type="button"
                    disabled={!!busy || !!csv}
                    aria-pressed={saved?.caseId === entry.caseId}
                    onClick={() => selectCase(entry.caseId)}
                  >
                    Open {entry.title}
                  </button>
                  <code>{entry.caseId}</code>
                  {matchesExampleId(entry.caseId) && (
                    <span className="case-example-tag">Matches fictional example ID</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>No imported cases loaded.</p>
          )}
          <div className="actions">
            <button
              type="button"
              disabled={!!busy}
              onClick={refreshCases}
            >
              Reload cases
            </button>
            {nextCursor && (
              <button
                type="button"
                disabled={!!busy || listingCases}
                onClick={() => void listCases(nextCursor)}
              >
                Load more cases
              </button>
            )}
          </div>
        </div>
        {saved && (
          <div className="case-saved">
            <h2>Imported case: {saved.title}</h2>
            {matchesExampleId(saved.caseId) && (
              <p className="field-note">
                This case ID matches a built-in fictional example.
              </p>
            )}
            <p className="muted">
              {saved.caseId}. Sample reset preserves imported cases. Jira
              release checks use the sample workflow.
            </p>
            {refreshError && (
              <p className="problem" role="alert">
                Reload this case before relying on the last loaded evidence. {" "}
                {refreshError}
              </p>
            )}
            {saved.lookBacks.length > 1 && (
              <label>
                Case failed calibration
                <select
                  disabled={!!busy || !!csv}
                  value={saved.calibrationId ?? ""}
                  onChange={(event) =>
                    selectCase(saved.caseId, event.target.value)
                  }
                >
                  {saved.lookBacks.map((entry) => (
                    <option
                      key={entry.calibrationId}
                      value={entry.calibrationId}
                    >
                      {entry.calibrationId}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {saved.report && (
              <UncertaintyNotes
                report={saved.report}
                instruments={saved.lab.instruments}
              />
            )}
            {saved.report ? (
              <LookBack
                key={saved.report.hash}
                report={saved.report}
                lab={saved.lab}
                records={[]}
                imported
                heading="h2"
                openIssue={() => {}}
                lotsNote={null}
              />
            ) : (
              <p>No failed calibration recorded in this case.</p>
            )}
            {saved.report && saved.calibrationId && (
              <section aria-labelledby={`${ids}-jira-review`}>
                <h3 id={`${ids}-jira-review`}>Jira review</h3>
                <p className="field-note">
                  Rovo: ask with this case’s Jira review key. MCP and direct
                  tools:{" "}
                  <code>
                    case:{saved.caseId}:{saved.calibrationId}
                  </code>{" "}
                  (run_lookback, list_suspect_results, explain_verdict). Those
                  queries are read-only and carry no release authority.
                </p>
                {saved.reviews?.length ? (
                  <ul>
                    {saved.reviews.map((review, index) => {
                      const peers = (saved.reviews ?? []).filter((other) =>
                        !other.retained && other.hasIssue &&
                        other.revision === review.revision &&
                        other.calibrationId === review.calibrationId &&
                        other.reportHash === review.reportHash);
                      const currentPeer = peers.find((other) => other.state === "current");
                      const blockingPeer = peers.find((other) =>
                        other.state === "pending" &&
                        (reviewKeys.has(other) ||
                          (reviewKeyStates.get(other) !== CASE_REVIEW_ISSUE_GONE &&
                            reviewKeyStates.get(other) !== CASE_REVIEW_ISSUE_MOVED)));
                      const hasCurrentReview = !!currentPeer;
                      return (
                      <li key={`${review.revision}/${review.calibrationId}/${review.reportHash}/${index}`}>
                        <p>
                          {review.calibrationId}, revision {review.revision}, assessment {review.reportHash.slice(0, 12)}
                          {" · "}{review.state === "stale" ? "Stale" : review.state === "current" ? "Current" : review.retained ? "Awaiting Jira confirmation (earlier review attempt)" : "Awaiting Jira confirmation"}
                          {review.jiraStalePending && (review.hasIssue
                            ? " · Jira stale label pending"
                            : review.retained ? "" : " · Awaiting Jira confirmation")}
                        </p>
                        {review.retained && review.hasIssue && (
                          <>
                            <p className="field-note">
                              {hasCurrentReview
                                ? reviewKeys.has(review) || reviewKeyStates.get(review) === CASE_REVIEW_ISSUE_MOVED
                                  ? "This earlier review attempt is a late duplicate of the current review. It stays blocked on closure. Delete this duplicate in Jira."
                                  : "This earlier review attempt stays blocked on closure. Use the current Jira review instead."
                                : blockingPeer
                                  ? `This earlier review attempt stays blocked on closure. ${
                                      blockingPeer.canConfirm && reviewKeys.has(blockingPeer)
                                        ? `Confirm ${reviewKeys.get(blockingPeer)}`
                                        : "Check the other Jira review"} for closure instead.`
                                  : review.state === "pending"
                                    ? reviewKeys.has(review)
                                      ? `This earlier review attempt is the only saved review for this evidence. Confirm ${reviewKeys.get(review)} for closure.`
                                      : "This earlier review attempt is awaiting its Jira key before it can be confirmed."
                                    : "This earlier review attempt stays blocked on closure."}
                            </p>
                            <div className="actions">
                              {reviewKeys.has(review) && (
                                <span>Jira review key: <code>{reviewKeys.get(review)}</code></span>
                              )}
                              {!currentPeer && !blockingPeer && review.state === "pending" && reviewKeys.has(review) && (
                                <button
                                  type="button"
                                  disabled={!!busy || !!refreshError}
                                  onClick={() => void request<CaseView>(
                                    "checkCaseReview",
                                    { caseId: saved.caseId, revision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash, confirmIssueKey: reviewKeys.get(review) },
                                    "Confirming Jira review…",
                                    applyReview,
                                  )}
                                >
                                  Confirm {reviewKeys.get(review)} for closure
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={!!busy}
                                onClick={() => void request<string>(
                                  "openCaseReview",
                                  { caseId: saved.caseId, revision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash, retained: true },
                                  "Opening Jira review…",
                                  (key) => client.openIssue(key),
                                )}
                              >
                                {review.state === "pending" ? "Open Jira review" : `Open ${review.state} Jira review`}
                              </button>
                            </div>
                          </>
                        )}
                        {review.retained && !review.hasIssue && review.state === "pending" &&
                          (saved.reviews ?? []).some((other) =>
                            !other.retained && other.revision === review.revision &&
                            other.calibrationId === review.calibrationId && other.reportHash === review.reportHash) && (
                          <div className="actions">
                            <button
                              type="button"
                              disabled={!!busy || !!refreshError}
                              onClick={() => void request<CaseView>(
                                "checkCaseReview",
                                { caseId: saved.caseId, revision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash },
                                "Checking Jira review…",
                                applyReview,
                              )}
                            >
                              Check earlier Jira review
                            </button>
                          </div>
                        )}
                        {!review.retained && (
                          <div className="actions">
                            {reviewKeys.has(review) && (
                              <span>Jira review key: <code>{reviewKeys.get(review)}</code></span>
                            )}
                            {review.hasIssue && (
                              <button
                                type="button"
                                disabled={!!busy}
                                onClick={() => void request<string>(
                                  "openCaseReview",
                                  { caseId: saved.caseId, revision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash },
                                  "Opening Jira review…",
                                  (key) => client.openIssue(key),
                                )}
                              >
                                {review.state === "pending" ? "Open Jira review" : `Open ${review.state} Jira review`}
                              </button>
                            )}
                            {review.state === "stale" && (
                              <button
                                type="button"
                                disabled={!!busy || !!refreshError}
                                onClick={() => void request<CaseView>(
                                  "syncStaleCaseReview",
                                  { caseId: saved.caseId, revision: saved.revision, reviewRevision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash },
                                  "Updating stale review in Jira…",
                                  applyReview,
                                )}
                              >
                                {review.hasIssue
                                  ? review.jiraStalePending ? "Retry stale label" : "Check stale label"
                                  : "Check stale Jira review"}
                              </button>
                            )}
                            {review.state === "pending" && review.canConfirm && reviewKeys.has(review) ? (
                              <button
                                type="button"
                                disabled={!!busy || !!refreshError}
                                onClick={() => void request<CaseView>(
                                  "checkCaseReview",
                                  {
                                    caseId: saved.caseId, revision: review.revision,
                                    calibrationId: review.calibrationId, reportHash: review.reportHash,
                                    confirmIssueKey: reviewKeys.get(review),
                                  },
                                  "Confirming Jira review…",
                                  applyReview,
                                )}
                              >
                                Confirm {reviewKeys.get(review)} for closure
                              </button>
                            ) : review.state === "pending" && (
                              <>
                                <button
                                  type="button"
                                  disabled={!!busy || !!refreshError}
                                  onClick={() => void request<CaseView>(
                                    "checkCaseReview",
                                    { caseId: saved.caseId, revision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash },
                                    "Checking Jira review…",
                                    applyReview,
                                  )}
                                >
                                  Check Jira review
                                </button>
                                {review.canResend && (
                                  <button
                                    type="button"
                                    disabled={!!busy || !!refreshError}
                                    onClick={() => void request<CaseView>(
                                      "resendCaseReview",
                                      { caseId: saved.caseId, revision: review.revision, calibrationId: review.calibrationId, reportHash: review.reportHash },
                                      "Resending Jira review…",
                                      (value) => {
                                        applyReview(value);
                                        setStatus("Jira review resent.");
                                      },
                                    )}
                                  >
                                    Resend Jira review
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </li>
                      );
                    })}
                  </ul>
                ) : null}
                {!saved.reviews?.some((review) => !review.retained && review.state !== "stale" && review.calibrationId === saved.calibrationId) && (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={acknowledged === saved}
                        disabled={!!busy || !!refreshError || !!csv}
                        onChange={(event) => setAcknowledged(event.target.checked ? saved : undefined)}
                      />
                      I acknowledge this saved evidence and its summary being shared in Jira for human review.
                    </label>
                    <div className="actions">
                      <button
                        type="button"
                        disabled={!!busy || !!refreshError || !!csv || acknowledged !== saved}
                        onClick={() => {
                          setAcknowledged(undefined);
                          void request<CaseView>(
                            "createCaseReview",
                            {
                              caseId: saved.caseId,
                              revision: saved.revision,
                              calibrationId: saved.calibrationId,
                              reportHash: saved.report?.hash,
                              acknowledged: true,
                            },
                            "Confirming Jira review…",
                            (value) => {
                              applyReview(value);
                              const stale = value.reviews?.some((review) =>
                                review.revision === saved.revision &&
                                review.calibrationId === saved.calibrationId &&
                                review.reportHash === saved.report?.hash &&
                                review.state === "stale");
                              setStatus(stale
                                ? "Jira review confirmed as stale because the case changed."
                                : "Jira review confirmed.");
                            },
                          );
                        }}
                      >
                        Create Jira review
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}
            <CaseRecords preview={saved} />
            <div className="case-amendment">
              <h3>Amend case measurements</h3>
              <p>
                Use the measurement CSV header <code>{CSV_HEADER}</code>.
                Recorded lot specifications and shipment information apply.
              </p>
              {savedExchange && !csv && (
                <div className="actions">
                  <button
                    type="button"
                    disabled={!!busy || !!refreshError}
                    onClick={() => {
                      const source = [
                        CSV_HEADER,
                        ...savedExchange.map(({ id, instrumentId, at, value, lot }) =>
                          [id, instrumentId, at, value, lot].join(","),
                        ),
                      ].join("\n");
                      setCsv(source);
                      previewMeasurements(source);
                    }}
                  >
                    {PRESSURE_EXCHANGE}
                  </button>
                </div>
              )}
              <label>
                Case measurement CSV
                <textarea
                  rows={5}
                  spellCheck={false}
                  value={csv}
                  aria-describedby={
                    amendmentError ? `${ids}-amendment-error` : undefined
                  }
                  disabled={
                    !!busy && busy !== "Previewing measurement amendment…"
                  }
                  onChange={(event) => {
                    sequence.current++;
                    setBusy("");
                    setCsv(event.target.value);
                    setAmendment(undefined);
                    setAmendmentError("");
                    setStatus("");
                  }}
                />
              </label>
              {amendmentError && (
                <p
                  className="problem"
                  id={`${ids}-amendment-error`}
                  role="alert"
                >
                  {amendmentError}
                </p>
              )}
              <div className="actions">
                <button
                  type="button"
                  disabled={!!busy || !!refreshError || !csv.trim()}
                  onClick={() => previewMeasurements()}
                >
                  Preview measurement amendment
                </button>
                {csv && (
                  <>
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() => {
                        setCsv("");
                        setAmendment(undefined);
                        setAmendmentError("");
                        setStatus("");
                      }}
                    >
                      Discard case CSV
                    </button>
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() =>
                        selectCase(saved.caseId, saved.calibrationId, true)
                      }
                    >
                      Reload current case
                    </button>
                  </>
                )}
              </div>
              {amendment && (
                <div className="case-preview">
                  <h3>Measurement amendment preview</h3>
                  <Consequences preview={amendment.view} before={saved} />
                  {amendment.view.comparison && <CaseComparison comparison={amendment.view.comparison} />}
                  <table className="case-table">
                    <caption>Proposed measurement values</caption>
                    <thead>
                      <tr>
                        <th scope="col">Measurement</th>
                        <th scope="col">Instrument</th>
                        <th scope="col">Recorded at</th>
                        <th scope="col">Value</th>
                        <th scope="col">Lot</th>
                      </tr>
                    </thead>
                    <tbody>
                      {amendment.rows.map((row) => (
                        <tr key={row.id}>
                          <th scope="row">{row.id}</th>
                          <td data-label="Instrument">{row.instrumentId}</td>
                          <td data-label="Recorded at">{row.at}</td>
                          <td data-label="Value">{row.value}</td>
                          <td data-label="Lot">{row.lot}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <button
                    type="button"
                    className="primary"
                    disabled={!!busy || saved.revision !== amendment.revision}
                    onClick={() => {
                      setAmendment(undefined);
                      setAmendmentError("");
                      void request<CaseView>(
                        "amendCaseMeasurements",
                        {
                          caseId: saved.caseId,
                          revision: amendment.revision,
                          rows: amendment.rows,
                          digest: amendment.view.digest,
                          ...(saved.calibrationId
                            ? { calibrationId: saved.calibrationId }
                            : {}),
                        },
                        "Saving case measurements…",
                        (value) => {
                          setSaved(value);
                          if (saved.revision !== value.revision) {
                            setPreview((current) =>
                              current?.caseId === value.caseId
                                ? undefined
                                : current,
                            );
                          }
                          setCsv("");
                          setAmendment(undefined);
                          setStatus(value.report
                            ? "Case measurements saved. The Look-back shows the updated evidence."
                            : "Case measurements saved.");
                        },
                        setAmendmentError,
                      );
                    }}
                  >
                    Save {amendment.rows.length} case{" "}
                    {amendment.rows.length === 1
                      ? "measurement"
                      : "measurements"}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
