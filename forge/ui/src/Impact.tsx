import { useEffect, useId, useRef, useState } from "react";
import type { Lab, LookBackReport } from "../../../shared/engine.ts";
import type { LotContainmentView } from "../../src/containment.ts";
import type { StoredEvidence } from "../../src/service.ts";
import {
  canonical,
  completeEvidence,
  impactRecord,
  recordDocument,
  recordHash,
  type ImpactRecordData,
} from "./impact-record.ts";
import { number, ONSETS, type EvidenceLoader } from "./Panel.tsx";

type Hashed =
  | { status: "idle" | "loading" }
  | { status: "ready"; record: ImpactRecordData; hash: string }
  | { status: "failed" };

function approval(hold?: { held: boolean; approved: boolean }) {
  if (!hold?.held) return "No hold placed";
  return hold.approved
    ? "Held · second-person approval recorded"
    : "Held · awaiting second-person approval";
}

/**
 * A printable impact assessment record of the saved-policy look-back, with a
 * SHA-256 evidence hash over its canonical data. Nothing is fetched from
 * outside the app; the download is one self-contained HTML document.
 */
export function ImpactRecord({
  report,
  lab,
  holds,
  evidence,
  loadEvidence,
  attach,
}: {
  report: LookBackReport;
  lab: Lab;
  holds: LotContainmentView[];
  evidence: StoredEvidence[];
  loadEvidence?: EvidenceLoader;
  /** Attaches the record file to this work item; absent where that is not possible. */
  attach?(file: File): Promise<void>;
}) {
  const id = useId();
  const article = useRef<HTMLElement>(null);
  const loader = useRef(loadEvidence);
  loader.current = loadEvidence;
  const [hashed, setHashed] = useState<Hashed>({ status: "idle" });
  const [open, setOpen] = useState(false);
  // Complete evidence loads on request only: once the record is opened or an action is pressed.
  const [requested, setRequested] = useState(false);
  const [pending, setPending] = useState<"print" | "download" | "attach">();
  const [attached, setAttached] = useState<
    { status: "busy" | "done" } | { status: "failed"; message: string }
  >();
  const source = canonical({ report, holds, evidence });
  useEffect(() => {
    if (!requested) return;
    let current = true;
    setHashed({ status: "loading" });
    void (async () => {
      try {
        const record = impactRecord(
          report,
          holds,
          await completeEvidence(evidence, loader.current),
        );
        const hash = await recordHash(record);
        if (current) setHashed({ status: "ready", record, hash });
      } catch {
        if (current) setHashed({ status: "failed" });
      }
    })();
    return () => {
      current = false;
    };
    // `source` is the canonical text of every input, so identity changes alone do not recompute.
  }, [source, requested]);
  // The record is rendered only while open, and actions wait for the hash to settle.
  useEffect(() => {
    if (
      !pending ||
      !article.current ||
      hashed.status === "idle" ||
      hashed.status === "loading"
    )
      return;
    setPending(undefined);
    if (pending === "print") window.print();
    else if (pending === "download") download();
    else void attachFile();
  });

  function show() {
    setOpen(true);
    setRequested(true);
  }

  function recordFile() {
    if (hashed.status !== "ready" || !article.current) return;
    return new File(
      [recordDocument(article.current.outerHTML)],
      `impact-record-${report.failure.instrumentId.replace(/[^A-Za-z0-9-]/g, "-")}-${hashed.hash.slice(0, 12)}.html`,
      { type: "text/html;charset=utf-8" },
    );
  }

  function download() {
    const file = recordFile();
    if (!file) return;
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function attachFile() {
    const file = recordFile();
    if (!file || !attach) return;
    setAttached({ status: "busy" });
    try {
      await attach(file);
      setAttached({ status: "done" });
    } catch (problem: unknown) {
      setAttached({
        status: "failed",
        message:
          problem instanceof Error
            ? problem.message
            : "The record could not be attached. Print or download it instead.",
      });
    }
  }

  const unit = lab.instruments.find(
    (item) => item.id === report.failure.instrumentId,
  )?.unit;
  const model = `${ONSETS[report.policy]} (${report.policy})`;
  const shown = hashed.status === "ready" ? hashed.record.evidence : [];
  return (
    <section className="impact-record" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>Impact assessment record</h2>
      <p className="muted">
        A printable record of this look-back under the saved policy, with an
        evidence hash over the complete stored evidence. It is built in the
        panel; nothing leaves Jira.
      </p>
      <div className="actions">
        <button
          type="button"
          onClick={() => {
            show();
            setPending("print");
          }}
        >
          Print
        </button>
        <button
          type="button"
          disabled={hashed.status === "failed"}
          onClick={() => {
            show();
            setPending("download");
          }}
        >
          Download
        </button>
        {attach && (
          <button
            type="button"
            disabled={hashed.status === "failed" || attached?.status === "busy"}
            onClick={() => {
              show();
              setPending("attach");
            }}
          >
            Attach to this work item
          </button>
        )}
      </div>
      {attached?.status === "done" && (
        <p role="status">
          Attached to this work item as an HTML file holding the record and its
          record evidence hash.
        </p>
      )}
      {attached?.status === "failed" && <p role="alert">{attached.message}</p>}
      <details
        open={open}
        onToggle={(event) => {
          setOpen(event.currentTarget.open);
          if (event.currentTarget.open) setRequested(true);
        }}
      >
        <summary>Show the record</summary>
        {open && (
          <article ref={article} className="impact-document">
            <h2>Impact assessment record: {report.failure.instrumentId}</h2>
            <dl>
              <dt>Failed item</dt>
              <dd>{report.failure.instrumentId}</dd>
              <dt>Failing as-found</dt>
              <dd>
                {report.failure.at} · {number(report.failure.asFound)} ±{" "}
                {number(report.failure.asFoundU)} {unit} · k ={" "}
                {number(report.failure.k ?? 2)} · date from{" "}
                {report.failure.dateSource}
              </dd>
              <dt>Saved onset model</dt>
              <dd>{model}</dd>
              {report.pinnedOnset && (
                <>
                  <dt>Pinned onset</dt>
                  <dd>{report.pinnedOnset}</dd>
                </>
              )}
              <dt>Look-back evidence hash</dt>
              <dd className="hash">{report.hash}</dd>
              {hashed.status === "ready" && (
                <>
                  <dt>Record evidence hash (SHA-256)</dt>
                  <dd className="hash">{hashed.hash}</dd>
                </>
              )}
            </dl>
            {hashed.status === "loading" && (
              <p className="muted">Computing the record evidence hash…</p>
            )}
            {hashed.status === "failed" && (
              <p role="alert">
                The complete stored evidence could not be loaded, so this record
                has no record evidence hash and no stored evidence, and it
                cannot be downloaded or attached. Refresh and retry.
              </p>
            )}
            <h3>Counts under {model}</h3>
            <ul>
              {Object.entries(report.counts)
                .filter(([, count]) => count > 0)
                .map(([verdict, count]) => (
                  <li key={verdict}>
                    {count} {verdict}
                  </li>
                ))}
            </ul>
            <h3>Look-back window</h3>
            <table>
              <thead>
                <tr>
                  <th scope="col">Path</th>
                  <th scope="col">From</th>
                  <th scope="col">To</th>
                  <th scope="col">Measurements</th>
                  <th scope="col">Note</th>
                </tr>
              </thead>
              <tbody>
                {report.exposures.map((exposure) => (
                  <tr key={exposure.path.join("/")}>
                    <td>{exposure.path.join(" → ")}</td>
                    <td>{exposure.from ?? "Not bounded"}</td>
                    <td>{exposure.to ?? "Not bounded"}</td>
                    <td>{exposure.measurements}</td>
                    <td>{exposure.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>Lots</h3>
            <table>
              <thead>
                <tr>
                  <th scope="col">Lot</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Measurements</th>
                  <th scope="col">Verdict ({model})</th>
                  <th scope="col">Containment</th>
                </tr>
              </thead>
              <tbody>
                {report.lots.map((lot) => (
                  <tr key={lot.lot}>
                    <th scope="row">{lot.lot}</th>
                    <td>
                      {report.customers
                        .filter((group) => group.lots.includes(lot.lot))
                        .map((group) => group.customer)
                        .join(", ") || "None recorded as shipped"}
                    </td>
                    <td>{lot.measurements}</td>
                    <td>
                      {lot.verdict}
                      {report.lotOnsets?.find((entry) => entry.lot === lot.lot)
                        ?.statement && (
                        <>
                          {" "}
                          (
                          {
                            report.lotOnsets.find(
                              (entry) => entry.lot === lot.lot,
                            )!.statement
                          }
                          )
                        </>
                      )}
                    </td>
                    <td>
                      {approval(holds.find((hold) => hold.lotId === lot.lot))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>Unshipped lots with a flagged measurement</h3>
            {report.held.length === 0 ? (
              <p>No unshipped lot holds a flagged measurement.</p>
            ) : (
              <ul>
                {report.held.map((lot) => (
                  <li key={lot}>
                    {lot}: {approval(holds.find((hold) => hold.lotId === lot))}
                  </li>
                ))}
              </ul>
            )}
            <h3>Customers with flagged shipped lots</h3>
            {report.customers.length === 0 ? (
              <p>None.</p>
            ) : (
              <ul>
                {report.customers.map((group) => (
                  <li key={group.customer}>
                    {group.customer}: {group.lots.join(", ")}
                  </li>
                ))}
              </ul>
            )}
            <h3>Assumptions</h3>
            <ul>
              {report.assumptions.map((assumption, index) => (
                <li key={index}>{assumption}</li>
              ))}
            </ul>
            <h3>Stored evidence</h3>
            {hashed.status === "ready" && shown.length === 0 && (
              <p>No evidence is stored for this work item yet.</p>
            )}
            {shown.map((entry) => (
              <section key={entry.hash}>
                <p className="hash">Run {entry.hash}</p>
                {entry.computed !== undefined && <pre>{entry.computed}</pre>}
                {entry.inputs.map((input, index) => (
                  <figure key={index}>
                    <figcaption>{input.headline}</figcaption>
                    <pre>{input.evidence}</pre>
                  </figure>
                ))}
                {entry.confirmers.length > 0 && (
                  <>
                    <p>Confirmed by (Atlassian account ids)</p>
                    <ul>
                      {entry.confirmers.map((confirmer) => (
                        <li key={confirmer}>{confirmer}</li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            ))}
            <p>Computed evidence; disposition by a qualified person.</p>
          </article>
        )}
      </details>
    </section>
  );
}
