import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { Measurement } from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import {
  parseMeasurement,
  parseRecord,
  type LabRecord,
} from "../../src/records.ts";
import type { AmendmentComparison } from "../../src/amend.ts";
import type { CheckProposalView, LabView } from "../../src/service.ts";
import { Amendment, ExchangeChallenge, SwapAtlas } from "./Amendment.tsx";
import { CaseImport, Glossary, UncertaintyNotes } from "./CaseImport.tsx";
import type { Client } from "./client.ts";
import { correctedExport } from "./corrected-export.ts";
import { CSV_HEADER, parseMeasurementCsv } from "./csv.ts";
import { Detail, LookBack, number } from "./Panel.tsx";

type Kind = "instrument" | "calibration" | "measurement" | "lot";
type Tab = "lookback" | "edit" | "csv";
const TABS: [Tab, string][] = [
  ["lookback", "Look-back"],
  ["edit", "Record edit"],
  ["csv", "CSV import"],
];
/** How an empty Lab card names the one setup path. */
export const EMPTY_LAB_GUIDANCE =
  "A Jira admin opens Apps > Manage apps > Containment > Configure and chooses Run guided setup. To use your own records, open Import case below.";

const KEYS: Record<string, (index: number) => number> = {
  ArrowRight: (index) => (index + 1) % TABS.length,
  ArrowLeft: (index) => (index + TABS.length - 1) % TABS.length,
  Home: () => 0,
  End: () => TABS.length - 1,
};
interface Props {
  data: LabView;
  busy: boolean;
  epoch: number;
  exchangeRefreshVersion?: number;
  onDirty(value: boolean): void;
  saveRecord(record: LabRecord): Promise<void>;
  saveMeasurements(rows: Measurement[]): Promise<void>;
  openIssue(key: string): void;
  client?: Client;
  canAccept?: boolean;
  acceptCheck?(
    issueId: string,
    proposal: CheckProposalView,
    stability?: "since-calibration",
  ): Promise<void>;
}

function numeric(
  form: FormData,
  name: string,
  optional = false,
  label = name,
): number | undefined {
  const raw = String(form.get(name) ?? "").trim();
  if (!raw) {
    if (optional) return undefined;
    throw new Error(`Enter a value for ${label}.`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`Enter a normal number for ${label}.`);
  return value;
}

function NumericField({
  name,
  label,
  value,
  optional = false,
  min,
}: {
  name: string;
  label: string;
  value?: number;
  optional?: boolean;
  min?: number;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        step="any"
        name={name}
        defaultValue={value ?? ""}
        required={!optional}
        min={min}
      />
    </label>
  );
}

export function Lab({
  data,
  loading,
  caseRefreshVersion,
  focusHeading = false,
  ...props
}: Omit<Props, "data"> & {
  data?: LabView;
  loading?: boolean;
  caseRefreshVersion?: number;
  focusHeading?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading) heading.current?.focus({ preventScroll: true });
  }, [focusHeading]);
  const emptyLab = data?.lab.instruments.length === 0;
  const caseImport = props.client && (
    <CaseImport client={props.client} refreshVersion={caseRefreshVersion} />
  );
  return (
    <>
      <header>
        <h1 ref={heading} tabIndex={-1}>Lab</h1>
        <p className="opener">
          When a calibration finds an instrument out of tolerance, every
          reading that depends on it since its last passing calibration may
          carry that error. This Lab recalculates each of those readings, shows
          which lots and customers need review, and lets you correct the
          records behind them.
        </p>
        <Detail about="terms used on this page">
          <Glossary />
        </Detail>
        {data && (
          <p className="muted">
            {data.lab.instruments.length} instruments ·{" "}
            {data.lab.calibrations.length} calibrations ·{" "}
            {data.lab.measurements.length} measurements
          </p>
        )}
      </header>
      {!emptyLab && caseImport}
      {data ? (
        <SampleLab {...props} data={data} />
      ) : loading ? (
        <div className="loading-layout" aria-hidden="true">
          <div />
          <div />
          <div />
        </div>
      ) : null}
      {emptyLab && caseImport}
    </>
  );
}

function SampleLab({
  data,
  busy,
  epoch,
  exchangeRefreshVersion = 0,
  onDirty,
  saveRecord,
  saveMeasurements,
  openIssue,
  client,
  canAccept = false,
  acceptCheck,
}: Props) {
  const ids = useId();
  const [tab, setTab] = useState<Tab>("lookback");
  const [failureId, setFailureId] = useState("");
  const [kind, setKind] = useState<Kind>("measurement");
  const [selectedId, setSelectedId] = useState("");
  const [error, setError] = useState("");
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<Measurement[]>();
  const [comparison, setComparison] = useState<AmendmentComparison>();
  const [recordDirty, setRecordDirty] = useState(false);
  const [csvDirty, setCsvDirty] = useState(false);
  const [formVersion, setFormVersion] = useState(0);
  const [readingFile, setReadingFile] = useState(false);
  const fileRequest = useRef(0);
  const previewButton = useRef<HTMLButtonElement>(null);
  const editForm = useRef<HTMLFormElement>(null);
  const focusRepair = useRef(false);
  const corrected = correctedExport(data.lab);
  const exchangeLookBack = data.lookBacks.find(
    ({ failureId }) => failureId === SAMPLES["mass-v3"].failureId,
  );
  const [focusPreview, setFocusPreview] = useState(0);
  useEffect(() => {
    // After Load corrected export, continue at Preview import. Only that button starts it.
    if (focusPreview > 0) previewButton.current?.focus();
  }, [focusPreview]);
  const compareRequest = useRef(0);
  useLayoutEffect(() => {
    fileRequest.current++;
    compareRequest.current++;
    setCsv("");
    setPreview(undefined);
    setComparison(undefined);
    setError("");
    setRecordDirty(false);
    setCsvDirty(false);
    setReadingFile(false);
    return () => {
      fileRequest.current++;
    };
  }, [epoch]);
  const rows =
    kind === "measurement"
      ? data.lab.measurements
      : data.records
          .filter(
            (entry) =>
              entry.record.kind === kind &&
              (kind !== "lot" || data.guardBandRepairs?.some(
                (repair) => repair.lotId === entry.record.data.id,
              )),
          )
          .map((entry) => entry.record.data);
  const selected = rows.find((row) => row.id === selectedId) ?? rows[0];
  useEffect(() => {
    if (kind === "lot" && !data.guardBandRepairs?.length) {
      setKind("measurement");
      setSelectedId("");
    }
  }, [kind, data.guardBandRepairs]);
  useLayoutEffect(() => {
    if (focusRepair.current) {
      editForm.current?.querySelector("input")?.focus();
      focusRepair.current = false;
    }
  }, [kind, selected?.id, tab]);
  const mapped = data.records.find(
    (entry) =>
      entry.record.kind === kind && entry.record.data.id === selected?.id,
  );
  const record = mapped?.record;
  const measurement =
    kind === "measurement"
      ? data.lab.measurements.find((row) => row.id === selected?.id)
      : undefined;
  const lookBack =
    data.lookBacks.find((entry) => entry.failureId === failureId) ??
    data.lookBacks[0];
  const failure = data.failures.find(
    (entry) => entry.id === lookBack?.failureId,
  );

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const target = KEYS[event.key];
    if (!target) return;
    event.preventDefault();
    const next = target(index);
    setTab(TABS[next][0]);
    (event.currentTarget.parentElement!.children[next] as HTMLElement).focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    try {
      if (measurement) {
        const row = parseMeasurement({
          ...measurement,
          at: form.get("at"),
          value: numeric(form, "value", false, "Recorded value"),
        });
        await saveMeasurements([row]);
      } else if (record?.kind === "instrument") {
        const nominal = numeric(
          form,
          "nominal",
          record.data.kind !== "standard",
          "Nominal value",
        );
        const resolution = numeric(form, "resolution", true, "Resolution");
        await saveRecord(
          parseRecord({
            ...record,
            data: {
              ...record.data,
              unit: form.get("unit"),
              nominal,
              resolution,
            },
          }),
        );
      } else if (record?.kind === "calibration") {
        const point = numeric(form, "point", true, "Comparison load");
        const asLeft = numeric(form, "asLeft", true, "As-left residual");
        const asLeftU = numeric(form, "asLeftU", true, "As-left U");
        const validUntil = String(form.get("validUntil") ?? "").trim();
        await saveRecord(
          parseRecord({
            ...record,
            data: {
              ...record.data,
              at: form.get("at"),
              result: form.get("result"),
              link: form.get("link"),
              adjusted: form.has("adjusted"),
              asFound: numeric(form, "asFound", false, "As-found"),
              asFoundU: numeric(form, "asFoundU", false, "As-found U"),
              k: numeric(form, "k", false, "Coverage factor k"),
              point,
              asLeft,
              asLeftU,
              validUntil: validUntil || undefined,
            },
          }),
        );
      } else if (record?.kind === "lot") {
        await saveRecord(
          parseRecord({
            ...record,
            data: {
              ...record.data,
              specifications: record.data.specifications.map((specification) =>
                data.guardBandRepairs?.some(
                  (repair) =>
                    repair.lotId === record.data.id &&
                    repair.instrumentId === specification.instrumentId,
                )
                  ? {
                      ...specification,
                      decisionRule: {
                        kind: "guarded",
                        guardBand: numeric(
                          form,
                          `guardBand-${specification.instrumentId}`,
                          false,
                          `Guard band for ${specification.instrumentId}`,
                        ),
                      },
                    }
                  : specification,
              ),
            },
          }),
        );
      }
    } catch (problem: unknown) {
      setError(
        problem instanceof Error
          ? problem.message
          : "The change could not be saved. Retry after checking the fields.",
      );
    }
  }

  function choose(nextKind: Kind, id: string) {
    setKind(nextKind);
    setSelectedId(id);
    setError("");
    onDirty(csvDirty);
  }

  function clearPreview() {
    compareRequest.current++;
    setPreview(undefined);
    setComparison(undefined);
  }

  function previewCsv() {
    setError("");
    clearPreview();
    let rows: Measurement[];
    try {
      rows = parseMeasurementCsv(
        csv,
        data.records.map((entry) => entry.record),
      );
    } catch (problem: unknown) {
      setError(
        problem instanceof Error
          ? problem.message
          : "The CSV could not be read.",
      );
      return;
    }
    if (!client) {
      setError("The comparison with the saved evidence is unavailable here.");
      return;
    }
    setPreview(rows);
    const request = ++compareRequest.current;
    void client
      .request<AmendmentComparison>("previewAmendment", {
        revision: data.revision,
        rows,
      })
      .then((value) => {
        if (request === compareRequest.current) setComparison(value);
      })
      .catch((problem: unknown) => {
        if (request !== compareRequest.current) return;
        setPreview(undefined);
        setError(
          problem instanceof Error
            ? problem.message
            : "The comparison could not be computed. Preview again.",
        );
      });
  }
  const comparisonCurrent = comparison?.revision === data.revision;
  const comparisonFailed = comparison?.failures.some(
    (failure) => "error" in failure,
  );
  const comparisonReady = comparisonCurrent && !comparisonFailed;

  return (
    <>
      <div className="actions failure-links">
        {data.failures.map((failure) => (
          <button
            type="button"
            key={failure.id}
            onClick={() => openIssue(failure.issueKey ?? failure.issueId)}
          >
            Open {failure.issueKey ?? failure.id}
          </button>
        ))}
      </div>
      {data.settings.recordsMode === "forge-storage" && (
        <p className="muted">
          Lab records are kept in app storage. Only failed calibrations and
          lots are copied to Jira.
        </p>
      )}
      {data.records
        .filter((entry) => !entry.ready)
        .map((entry) => (
          <div className="problem" key={entry.record.data.id}>
            <p>
              Saving {entry.record.data.id} is unfinished. Save this record
              again to finish creating its Jira item.
            </p>
            <button
              type="button"
              disabled={busy || recordDirty || csvDirty}
              onClick={() => {
                choose("calibration", entry.record.data.id);
                setTab("edit");
              }}
            >
              Finish {entry.record.data.id}
            </button>
          </div>
        ))}
      {data.records.filter(
        (entry) =>
          entry.record.kind === "lot" && data.guardBandRepairs?.some(
            (repair) => repair.lotId === entry.record.data.id,
          ),
      ).map(({ record }) => (
        <div className="problem" key={record.data.id}>
          <p role="alert">
            Correct the agreed guard band for {data.guardBandRepairs!
              .filter((repair) => repair.lotId === record.data.id)
              .map((repair) => repair.instrumentId).join(", ")} in lot{" "}
            {record.data.id} before running or approving evidence.
          </p>
          <button
            type="button"
            disabled={busy || recordDirty || csvDirty}
            onClick={() => {
              focusRepair.current = true;
              choose("lot", record.data.id);
              setTab("edit");
            }}
          >
            Repair lot {record.data.id}
          </button>
        </div>
      ))}
      {error && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}
      <div className="tabs" role="tablist" aria-label="Lab views">
        {TABS.map(([key, label], index) => (
          <button
            type="button"
            role="tab"
            key={key}
            id={`${ids}-${key}-tab`}
            aria-controls={`${ids}-${key}`}
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            onKeyDown={(event) => move(event, index)}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        className="tabpanel"
        role="tabpanel"
        id={`${ids}-lookback`}
        aria-labelledby={`${ids}-lookback-tab`}
        hidden={tab !== "lookback"}
      >
        {data.lab.instruments.length === 0 ? (
          <div className="empty">
            <h2>No sample lab is set up</h2>
            <p>{EMPTY_LAB_GUIDANCE}</p>
          </div>
        ) : data.failures.length === 0 ? (
          <div className="empty">
            <h2>No failed calibration in this lab</h2>
            <p>
              Record a failed calibration in Record edit; its look-back opens
              here.
            </p>
            <button type="button" onClick={() => setTab("edit")}>
              Open Record edit
            </button>
          </div>
        ) : lookBack ? (
          <>
            {data.lookBacks.length > 1 && (
              <label className="record-picker">
                Failed calibration
                <select
                  value={lookBack.failureId}
                  onChange={(event) => setFailureId(event.target.value)}
                >
                  {data.lookBacks.map((entry) => (
                    <option value={entry.failureId} key={entry.failureId}>
                      {entry.failureId}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {"report" in lookBack ? (
              <LookBack
                key={lookBack.failureId}
                calibrationId={lookBack.failureId}
                report={lookBack.report}
                lab={data.lab}
                records={data.records}
                heading="h2"
                openIssue={openIssue}
                investigation={
                  client && failure && acceptCheck
                    ? {
                        client,
                        issueId: failure.issueId,
                        revision: data.revision,
                        snapshotEpoch: epoch,
                        busy,
                        canAccept,
                        onAccept: (proposal, stability) =>
                          acceptCheck(failure.issueId, proposal, stability),
                      }
                    : undefined
                }
                detail={
                  <UncertaintyNotes
                    report={lookBack.report}
                    instruments={data.lab.instruments}
                  />
                }
                lotsNote={
                  <p className="muted">
                    Holds, customer notices and second-person approval are on
                    the failed calibration's work item; open it with the button
                    above.
                  </p>
                }
              />
            ) : (
              <p className="problem" role="alert">
                The look-back for {lookBack.failureId} cannot be computed:{" "}
                {lookBack.error} Correct the records in Record edit.
              </p>
            )}
          </>
        ) : (
          <p className="muted">
            Finish saving the pending record to see its look-back.
          </p>
        )}
      </div>
      <section
        className="editor tabpanel"
        role="tabpanel"
        id={`${ids}-edit`}
        aria-labelledby={`${ids}-edit-tab`}
        hidden={tab !== "edit"}
      >
        <h2>Edit a record</h2>
        <div className="record-kinds" aria-label="Record type">
          {(["measurement", "calibration", "instrument"] as Kind[]).map(
            (item) => (
              <button
                type="button"
                key={item}
                disabled={busy || recordDirty}
                aria-pressed={kind === item}
                onClick={() => choose(item, "")}
              >
                {item[0].toUpperCase() + item.slice(1) + "s"}
              </button>
            ),
          )}
        </div>
        <label className="record-picker">
          Record
          <select
            disabled={busy || recordDirty || rows.length === 0}
            value={selected?.id ?? ""}
            onChange={(event) => choose(kind, event.target.value)}
          >
            {rows.map((row) => (
              <option value={row.id} key={row.id}>
                {row.id}
              </option>
            ))}
          </select>
        </label>
        {csvDirty && (
          <p className="muted">
            Import or discard the CSV before editing a record.
          </p>
        )}
        {selected ? (
          <form
            ref={editForm}
            key={`${kind}:${selected.id}:${epoch}:${formVersion}`}
            onSubmit={(event) => void submit(event)}
            onChange={() => {
              setRecordDirty(true);
              onDirty(true);
            }}
          >
            <fieldset disabled={busy || csvDirty} className="editor-fields">
              <legend className="sr-only">Edit {selected.id}</legend>
              {record?.kind === "instrument" && (
                <>
                  <p className="field-note">
                    {record.data.id} · {record.data.kind}
                  </p>
                  <label>
                    Unit
                    <input
                      name="unit"
                      defaultValue={record.data.unit}
                      required
                      maxLength={32}
                    />
                  </label>
                  <NumericField
                    name="nominal"
                    label="Nominal value"
                    value={record.data.nominal}
                    optional={record.data.kind !== "standard"}
                  />
                  <NumericField
                    name="resolution"
                    label="Resolution"
                    value={record.data.resolution}
                    min={0}
                    optional
                  />
                  <p className="field-note">
                    Resolution is recorded metadata. It is not added again to
                    U′, because each measurement’s U is expected to include
                    readability.
                  </p>
                </>
              )}
              {record?.kind === "calibration" && (
                <>
                  <p className="field-note">
                    Instrument {record.data.instrumentId}
                    {record.data.standardId
                      ? ` · Standard ${record.data.standardId}`
                      : " · No reference link"}
                  </p>
                  <label>
                    Timestamp (ISO, with timezone)
                    <input name="at" defaultValue={record.data.at} required />
                  </label>
                  <label>
                    Calibration valid until (ISO, optional)
                    <input
                      name="validUntil"
                      defaultValue={record.data.validUntil ?? ""}
                    />
                  </label>
                  <label>
                    Result
                    <select name="result" defaultValue={record.data.result}>
                      <option value="pass">Pass</option>
                      <option value="fail">Fail</option>
                    </select>
                  </label>
                  <NumericField
                    name="asFound"
                    label="As-found"
                    value={record.data.asFound}
                  />
                  <NumericField
                    name="asFoundU"
                    label="As-found U"
                    value={record.data.asFoundU}
                    min={0}
                  />
                  <NumericField
                    name="k"
                    label="Coverage factor k"
                    value={record.data.k ?? 2}
                    min={0}
                  />
                  <NumericField
                    name="point"
                    label="Comparison load (parent unit; item unit for an unlinked failure)"
                    value={record.data.point}
                    min={0}
                    optional
                  />
                  <label>
                    Link scale
                    <select name="link" defaultValue={record.data.link}>
                      <option value="relative">Relative (span)</option>
                      <option value="offset">Offset</option>
                    </select>
                  </label>
                  <label className="check-field">
                    <input
                      name="adjusted"
                      type="checkbox"
                      defaultChecked={record.data.adjusted}
                    />
                    Adjusted to the reference
                  </label>
                  <NumericField
                    name="asLeft"
                    label="As-left residual"
                    value={record.data.asLeft}
                    optional
                  />
                  <NumericField
                    name="asLeftU"
                    label="As-left U"
                    value={record.data.asLeftU}
                    min={0}
                    optional
                  />
                </>
              )}
              {record?.kind === "lot" && (
                <>
                  <p className="field-note">
                    Saving corrects this source specification and every matching
                    measurement. Evidence requires renewed review and
                    second-person approval.
                  </p>
                  {record.data.specifications
                    .filter((specification) =>
                      data.guardBandRepairs?.some(
                        (repair) =>
                          repair.lotId === record.data.id &&
                          repair.instrumentId === specification.instrumentId,
                      ),
                    )
                    .map((specification) => (
                      <div key={specification.instrumentId}>
                        <p>
                          Recorded limits {String(specification.lower)} to{" "}
                          {String(specification.upper)}
                        </p>
                        <NumericField
                          name={`guardBand-${specification.instrumentId}`}
                          label={`Guard band for ${specification.instrumentId}`}
                          value={specification.decisionRule.kind === "guarded"
                            ? specification.decisionRule.guardBand
                            : undefined}
                          min={0}
                        />
                      </div>
                    ))}
                </>
              )}
              {measurement && (
                <>
                  <p className="field-note">
                    {measurement.instrumentId} · Lot {measurement.lot}
                  </p>
                  <NumericField
                    name="value"
                    label="Recorded value"
                    value={measurement.value}
                  />
                  <label>
                    Timestamp (ISO, with timezone)
                    <input name="at" defaultValue={measurement.at} required />
                  </label>
                  <p className="field-note">
                    Release evidence: {number(measurement.lower)} to{" "}
                    {number(measurement.upper)}; U {number(measurement.U)}, k{" "}
                    {measurement.k ?? 2};{" "}
                    {measurement.decisionRule.kind === "guarded"
                      ? `guarded, band ${number(measurement.decisionRule.guardBand)}`
                      : "simple acceptance"}
                    . The stored release agreement is retained.
                  </p>
                </>
              )}
              <div className="actions field-note">
                <button type="submit" className="primary">
                  {record?.kind === "lot" ? "Save guard band" : "Save changes"}
                </button>
                {recordDirty && (
                  <button
                    type="button"
                    onClick={() => {
                      setRecordDirty(false);
                      setFormVersion((value) => value + 1);
                      onDirty(csvDirty);
                    }}
                  >
                    Discard record edits
                  </button>
                )}
                {mapped?.issueKey && (
                  <button
                    type="button"
                    onClick={() => openIssue(mapped.issueKey!)}
                  >
                    Open {mapped.issueKey}
                  </button>
                )}
              </div>
            </fieldset>
          </form>
        ) : (
          <p>No {kind} records in this lab.</p>
        )}
      </section>
      <section
        className="csv-import tabpanel"
        role="tabpanel"
        id={`${ids}-csv`}
        aria-labelledby={`${ids}-csv-tab`}
        hidden={tab !== "csv"}
      >
        {client &&
          !recordDirty &&
          !csvDirty &&
          !readingFile &&
          exchangeLookBack &&
          "report" in exchangeLookBack && (
            <>
              <ExchangeChallenge
                key={`${data.revision}:${epoch}:${exchangeRefreshVersion}`}
                client={client}
                revision={data.revision}
                results={exchangeLookBack.report.results}
                busy={busy}
              />
              <SwapAtlas
                key={`swap-atlas:${data.revision}:${epoch}:${exchangeRefreshVersion}`}
                client={client}
                revision={data.revision}
                hash={exchangeLookBack.report.hash}
                busy={busy}
              />
            </>
          )}
        <h2>Import measurements</h2>
        <p>
          CSV columns: <code>{CSV_HEADER}</code>. New rows inherit the lot’s
          saved limits, U, k and release rule. Maximum 500 rows, 256 KiB.
        </p>
        <fieldset disabled={busy || recordDirty || readingFile}>
          <label>
            CSV file
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                setError("");
                clearPreview();
                if (file.size > 256 * 1024) {
                  setError("CSV must be no larger than 256 KiB (UTF-8).");
                  return;
                }
                const sequence = ++fileRequest.current;
                const previousCsvDirty = csvDirty;
                setReadingFile(true);
                setCsvDirty(true);
                onDirty(true);
                void file
                  .text()
                  .then((text) => {
                    if (sequence !== fileRequest.current) return;
                    setCsv(text);
                    setCsvDirty(true);
                    onDirty(true);
                  })
                  .catch(() => {
                    if (sequence !== fileRequest.current) return;
                    setCsvDirty(previousCsvDirty);
                    onDirty(previousCsvDirty || recordDirty);
                    setError(
                      "The CSV file could not be read. Choose it again or paste its contents.",
                    );
                  })
                  .finally(() => {
                    if (sequence === fileRequest.current) setReadingFile(false);
                  });
              }}
            />
          </label>
          <label>
            CSV contents
            <textarea
              value={csv}
              rows={6}
              onChange={(event) => {
                setCsv(event.target.value);
                setCsvDirty(Boolean(event.target.value));
                clearPreview();
                setError("");
                onDirty(Boolean(event.target.value) || recordDirty);
              }}
              spellCheck={false}
            />
          </label>
          <div className="actions">
            {corrected && (
              <button
                type="button"
                onClick={() => {
                  setCsv(corrected);
                  setCsvDirty(true);
                  clearPreview();
                  setError("");
                  onDirty(true);
                  setFocusPreview((count) => count + 1);
                }}
              >
                Load corrected export
              </button>
            )}
            <button
              type="button"
              ref={previewButton}
              onClick={previewCsv}
              disabled={!csv}
            >
              Preview import
            </button>
            {csvDirty && (
              <button
                type="button"
                onClick={() => {
                  setCsv("");
                  setCsvDirty(false);
                  clearPreview();
                  setError("");
                  onDirty(recordDirty);
                }}
              >
                Discard CSV
              </button>
            )}
          </div>
        </fieldset>
        {readingFile && (
          <p className="muted" aria-live="polite">
            Reading CSV…
          </p>
        )}
        {preview && (
          <div className="import-preview">
            <div aria-live="polite">
              <h3>
                {comparisonReady
                  ? `${preview.length} measurements ready to import`
                  : comparison
                    ? "Import unavailable"
                    : "Import preview"}
              </h3>
              {!comparison && (
                <p className="muted">Comparing with the saved evidence…</p>
              )}
            </div>
            {comparison && <Amendment comparison={comparison} />}
            {comparison && !comparisonCurrent && (
              <p className="problem">
                The lab changed after this comparison. Preview the import again.
              </p>
            )}
            <button
              type="button"
              className="primary"
              disabled={busy || recordDirty || !comparisonReady}
              onClick={() => {
                setError("");
                void saveMeasurements(preview).catch((problem: unknown) =>
                  setError(
                    problem instanceof Error
                      ? problem.message
                      : "The import could not be saved. Retry after checking the rows.",
                  ),
                );
              }}
            >
              Import {preview.length} measurements
            </button>
          </div>
        )}
      </section>
    </>
  );
}
