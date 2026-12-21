import { useEffect, useRef, useState } from "react";
import type { Lab, LookBackReport } from "../../../shared/engine.ts";
import type { LotContainmentView, WorkflowProtection } from "../../src/containment.ts";
import type { StoredEvidence } from "../../src/service.ts";
import {
  attachmentRecord,
  canonical,
  completeEvidence,
  impactRecord,
  lotShipments,
  recordDocument,
  recordHash,
  type ImpactRecordData,
  type LotShipment,
  type RecordHold,
  attachErrorMessage,
} from "./impact-record.ts";
import { number, ONSETS, type EvidenceLoader } from "./Panel.tsx";
import { reviewScope } from "./review-scope.ts";

type HashedRecord = { record: ImpactRecordData; hash: string };

type Hashed =
  | { status: "idle" | "loading" }
  | (HashedRecord & {
      status: "ready";
      attachment: HashedRecord;
      /** The panel inputs the record was made from. */
      source: string;
      containmentGeneration: number;
    })
  | { status: "failed"; source: string };

export function protectionText(protection?: WorkflowProtection): string {
  return protection
    ? `Workflow protection was verified in a sample check on ${protection.checkedAt.slice(0, 10)}. Jira refused “${protection.transition}” and the fictional lot stayed “${protection.status}”. Check current workflow coverage in Setup.`
    : "Workflow protection is unverified. Setup can record a Jira refusal and confirm the held sample lot's status stays unchanged.";
}

function approval(
  hold: RecordHold | undefined,
  flaggedLot: boolean,
) {
  if (!hold?.held)
    return flaggedLot
      ? "No hold placed · hold and approval required"
      : "No hold needed · not flagged in this look-back";
  const held = hold.fictionalHolder ? "Held by the fictional sample technician" : "Held";
  if (hold.approved)
    return `${held} · ${hold.fictionalHolder ? "sample approval recorded" : "second-person approval recorded"}`;
  if (hold.gate === "stale") return `${held} · older evidence, a new hold is needed`;
  if (hold.gate === "repair") return `${held} · hold needs repair`;
  return `${held} · ${hold.fictionalHolder ? "awaiting sample approval" : "awaiting second-person approval"}`;
}

function shipment(lot?: LotShipment) {
  if (!lot?.shipped) return "Not recorded as shipped";
  return lot.shipped < lot.measurements
    ? `${lot.shipped} of ${lot.measurements} measurements shipped`
    : "Shipped";
}

function review(report: LookBackReport, lot: string) {
  const status = [
    ...(report.customers.some((group) => group.lots.includes(lot))
      ? ["Flagged measurement shipped: customer review"]
      : []),
    ...(report.held.includes(lot) ? ["Flagged measurement not shipped"] : []),
  ];
  return status.join("; ") || "No flagged measurement";
}

/**
 * Blanket against evidence-directed review counts, from the look-back report
 * only: no stored evidence or extra request is needed.
 */
function ReviewScopeComparison({
  report,
}: {
  report: Pick<LookBackReport, "results" | "policy">;
}) {
  const { blanket, evidenceDirected } = reviewScope(report);
  const model = `${ONSETS[report.policy]} (${report.policy})`;
  return (
    <div className="review-scope">
      <h2>Blanket review vs evidence-directed review</h2>
      <p>
        A blanket review would examine every measurement in the look-back
        window. The evidence-directed review examines only the results the
        saved assessment flags for review under {model}: now fails,
        indeterminate, or not accepted at release and made worse.
      </p>
      <ul>
        <li>
          Blanket review: {blanket.measurements}{" "}
          {blanket.measurements === 1 ? "measurement" : "measurements"} in
          scope, {blanket.lots} distinct{" "}
          {blanket.lots === 1 ? "lot" : "lots"}, {blanket.shippedCustomers}{" "}
          identifiable shipped{" "}
          {blanket.shippedCustomers === 1 ? "customer" : "customers"}.
        </li>
        <li>
          Evidence-directed review: {evidenceDirected.measurements}{" "}
          {evidenceDirected.measurements === 1 ? "result" : "results"} needing
          review, {evidenceDirected.lots}{" "}
          {evidenceDirected.lots === 1 ? "lot" : "lots"} needing review,{" "}
          {evidenceDirected.shippedCustomers} shipped{" "}
          {evidenceDirected.shippedCustomers === 1 ? "customer" : "customers"}{" "}
          needing review.
        </li>
      </ul>
      {(blanket.unidentifiedShipped > 0 ||
        evidenceDirected.unidentifiedShipped > 0) && (
        <p>
          Shipped results with no recorded customer are not counted as
          identifiable customers: {blanket.unidentifiedShipped} in scope,{" "}
          {evidenceDirected.unidentifiedShipped} needing review.
        </p>
      )}
      {evidenceDirected.measurements === 0 ? (
        <p>
          No result is flagged for review under the saved policy, so the
          evidence-directed review is empty. Every in-scope result is outside
          that review, per the current evidence. This comparison counts review
          work only; it does not establish that product outside the
          evidence-directed review is unaffected.
        </p>
      ) : (
        <p>
          Results outside the evidence-directed review are not flagged by this
          assessment, per the current evidence. This comparison counts review
          work only; it does not establish that product outside the
          evidence-directed review is unaffected.
        </p>
      )}
    </div>
  );
}

/**
 * A printable impact assessment record of the saved-policy look-back, with a
 * SHA-256 evidence hash over its canonical data. The download is one
 * self-contained HTML document.
 */
export function ImpactRecord({
  report,
  lab,
  holds,
  protection,
  evidence,
  loadEvidence,
  evidencePages,
  attach,
  blocked = false,
  busy = false,
  containmentGeneration = 0,
  snapshotEpoch,
  refresh,
  heading: Heading = "h1",
}: {
  report: LookBackReport;
  lab: Lab;
  holds: LotContainmentView[];
  protection?: WorkflowProtection;
  evidence: StoredEvidence[];
  loadEvidence?: EvidenceLoader;
  evidencePages?: { cursor: string; loadAll(): Promise<StoredEvidence[]> };
  /** Attaches the record file to this work item; absent where that is not possible. */
  attach?(file: File): Promise<void>;
  blocked?: boolean;
  busy?: boolean;
  containmentGeneration?: number;
  snapshotEpoch?: number;
  refresh?(button: HTMLButtonElement): void;
  /** Heading level for the record section; the panel supplies h2 under its h1. */
  heading?: "h1" | "h2";
}) {
  const article = useRef<HTMLElement>(null);
  const attachmentArticle = useRef<HTMLElement>(null);
  const summary = useRef<HTMLElement>(null);
  const loader = useRef(loadEvidence);
  loader.current = loadEvidence;
  const [hashed, setHashed] = useState<Hashed>({ status: "idle" });
  const [open, setOpen] = useState(false);
  // Complete evidence loads on request only: once the record is opened or an action is pressed.
  const [requested, setRequested] = useState(false);
  const [pending, setPending] = useState<{
    action: "print" | "download" | "attach";
    containmentGeneration: number;
  }>();
  const [attached, setAttached] = useState<
    | { status: "busy" }
    | { status: "done"; hash: string }
    | { status: "failed"; message: string }
  >();
  const source = canonical({
    report,
    unit: lab.instruments.find(
      (item) => item.id === report.failure.instrumentId,
    )?.unit,
    holds,
    protection,
    evidence,
    evidencePageSnapshot: evidencePages && [evidencePages.cursor, snapshotEpoch],
  });
  const failed = !blocked && hashed.status === "failed" && hashed.source === source;
  const ready =
    !blocked &&
    hashed.status === "ready" &&
    hashed.source === source &&
    hashed.containmentGeneration === containmentGeneration
      ? hashed
      : undefined;
  // The panel summary stands in until the opened record itself is shown.
  const recordShown = open && !blocked && Boolean(ready);
  useEffect(() => {
    // A successful snapshot refresh (a new epoch) retries a failed request even for
    // identical inputs; a record that is already ready is never rebuilt.
    if (!requested || blocked || ready) return;
    let current = true;
    setHashed({ status: "loading" });
    void (async () => {
      try {
        const record = impactRecord(
          report,
          lab.instruments.find(
            (item) => item.id === report.failure.instrumentId,
          )!.unit,
          holds,
          await completeEvidence(evidencePages ? await evidencePages.loadAll() : evidence, loader.current),
          protection,
        );
        const shared = attachmentRecord(record);
        const hash = await recordHash(record);
        const attachment = { record: shared, hash: await recordHash(shared) };
        if (current)
          setHashed({ status: "ready", record, hash, attachment, source, containmentGeneration });
      } catch {
        if (current) {
          setPending(undefined);
          setHashed({ status: "failed", source });
        }
      }
    })();
    return () => {
      current = false;
    };
    // `source` is the canonical text of every input, so identity changes alone do not recompute.
  }, [source, requested, snapshotEpoch, blocked, containmentGeneration]);
  // The record is rendered only while open, and actions wait for the hash to settle.
  useEffect(() => {
    if (!pending) return;
    if (blocked || failed || pending.containmentGeneration !== containmentGeneration) {
      setPending(undefined);
      return;
    }
    const attaching = pending.action === "attach";
    const output = attaching ? ready?.attachment : ready;
    const document = attaching ? attachmentArticle.current : article.current;
    if (!output || !document) return;
    setPending(undefined);
    if (pending.action === "print") window.print();
    else if (pending.action === "download") download(recordFile(output, document));
    else void attachFile(recordFile(output, document), output.hash);
  });

  function queue(action: "print" | "download" | "attach") {
    setOpen(true);
    setRequested(true);
    setPending({ action, containmentGeneration });
  }

  function recordFile({ record, hash }: HashedRecord, document: HTMLElement) {
    return new File(
      [recordDocument(document.outerHTML, record)],
      `impact-record-${record.report.failure.instrumentId.replace(/[^A-Za-z0-9-]/g, "-")}-${hash}.html`,
      { type: "text/html;charset=utf-8" },
    );
  }

  function download(file: File) {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function attachFile(file: File, hash: string) {
    if (!attach) return;
    setAttached({ status: "busy" });
    try {
      await attach(file);
      setAttached({ status: "done", hash });
    } catch (problem: unknown) {
      setAttached({
        status: "failed",
        message: attachErrorMessage(problem),
      });
    }
  }

  // Only this record counts as attached; a changed record may be attached too.
  const attachedNow =
    attached?.status === "done" &&
    attached.hash === ready?.attachment.hash;
  return (
    <section
      className="impact-record"
      aria-labelledby="impact-record"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          setPending(undefined);
          summary.current?.focus();
        }
      }}
    >
      <Heading id="impact-record" tabIndex={-1}>
        Impact assessment record
      </Heading>
      <p className="muted">
        A printable record of this look-back under the saved policy, with an
        evidence hash over the complete stored evidence. It is built in the
        panel; nothing leaves Jira.
      </p>
      {!recordShown && <ReviewScopeComparison report={report} />}
      <div className="actions">
        <button
          type="button"
          disabled={blocked || failed}
          onClick={() => queue("print")}
        >
          Print
        </button>
        <button
          type="button"
          disabled={blocked || failed}
          onClick={() => queue("download")}
        >
          Download
        </button>
        {attach && (
          <button
            type="button"
            disabled={
              blocked ||
              failed ||
              attached?.status === "busy" ||
              attachedNow
            }
            onClick={() => queue("attach")}
          >
            Attach to this work item
          </button>
        )}
      </div>
      <p className="muted status" aria-live="polite">
        {attached?.status === "busy" && "Attaching impact record…"}
      </p>
      {attachedNow && (
        <p role="status">
          Attached to this work item as an HTML file. The shared file omits
          stored evidence, saved onset details and draft details.{" "}
          Attachment evidence hash (SHA-256){" "}
          <span className="hash">{attached.hash}</span>
        </p>
      )}
      {attached?.status === "failed" && <p role="alert">{attached.message}</p>}
      {blocked && (
        <p className="muted" aria-live="polite">
          The impact record is waiting for refreshed containment.
        </p>
      )}
      {(blocked || failed) && refresh && (
        <button
          type="button"
          aria-disabled={busy}
          onClick={(event) => refresh(event.currentTarget)}
        >
          Refresh Look-back
        </button>
      )}
      <details
        open={open}
        onToggle={(event) => {
          if (event.target !== event.currentTarget) return;
          setOpen(event.currentTarget.open);
          if (event.currentTarget.open) setRequested(true);
          else setPending(undefined);
        }}
      >
        <summary ref={summary}>Show the record</summary>
        {open && !blocked && (
          <article ref={article} className="impact-document">
            {ready ? (
              <RecordBody
                key={ready.hash}
                record={ready.record}
                hash={ready.hash}
                downloading={pending?.action === "download"}
              />
            ) : (
              <>
                <h2>Impact assessment record</h2>
                {hashed.status === "loading" && (
                  <p className="muted" aria-live="polite">
                    Computing the record evidence hash…
                  </p>
                )}
                {failed && (
                  <p role="alert">
                    The complete stored evidence could not be loaded. Refresh
                    to build the impact record, then choose an export.
                  </p>
                )}
              </>
            )}
          </article>
        )}
      </details>
      {pending?.action === "attach" && ready && (
        <div hidden>
          <article ref={attachmentArticle} className="impact-document">
            <RecordBody {...ready.attachment} shared />
          </article>
        </div>
      )}
    </section>
  );
}

async function confirmerDisplayName(accountId: string): Promise<string | null> {
  try {
    const { requestJira } = await import("@forge/bridge");
    const response = await requestJira(
      `/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`,
    );
    if (!response.ok) return null;
    const user: unknown = await response.json();
    if (
      user && typeof user === "object" &&
      "accountId" in user && user.accountId === accountId &&
      "displayName" in user && typeof user.displayName === "string"
    ) {
      return user.displayName.trim() || null;
    }
  } catch {
    // The audit ID remains available when Jira cannot provide a name.
    return null;
  }
  return null;
}

/** The record's content and current display labels for its stored confirmer IDs. */
function RecordBody({
  record: { report, unit, holds, evidence, protection, withdrawals },
  hash,
  shared = false,
  downloading = false,
}: {
  record: ImpactRecordData;
  hash: string;
  shared?: boolean;
  downloading?: boolean;
}) {
  const [names, setNames] = useState(new Map<string, string | null>());
  useEffect(() => {
    if (shared) return;
    const confirmers = new Set(evidence.flatMap((entry) => entry.confirmers));
    if (confirmers.size === 0) return;
    let current = true;
    const deadline = setTimeout(() => {
      setNames((names) => {
        if (names.size === confirmers.size) return names;
        const fallback = new Map(names);
        for (const id of confirmers) {
          if (!fallback.has(id)) fallback.set(id, null);
        }
        return fallback;
      });
    }, 3_000);
    for (const id of confirmers) {
      void confirmerDisplayName(id).then((name) => {
        if (current) setNames((names) => new Map(names).set(id, name));
      });
    }
    return () => {
      current = false;
      clearTimeout(deadline);
    };
  }, [evidence, shared]);
  const model = `${ONSETS[report.policy]} (${report.policy})`;
  const shipments = lotShipments(report);
  // Lots with a flagged measurement, shipped or not.
  const flaggedLots = new Set([
    ...report.customers.flatMap((group) => group.lots),
    ...report.held,
  ]);
  return (
    <>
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
        <dt>Workflow protection</dt>
        <dd>{protectionText(protection)}</dd>
        {report.pinnedOnset && (
          <>
            <dt>Pinned onset</dt>
            <dd>{report.pinnedOnset}</dd>
          </>
        )}
        <dt>Look-back evidence hash</dt>
        <dd className="hash">{report.hash}</dd>
        <dt>Record evidence hash (SHA-256)</dt>
        <dd className="hash">{hash}</dd>
      </dl>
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
      <ReviewScopeComparison report={report} />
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
              <td data-label="Path">{exposure.path.join(" → ")}</td>
              <td data-label="From">{exposure.from ?? "Not bounded"}</td>
              <td data-label="To">{exposure.to ?? "Not bounded"}</td>
              <td data-label="Measurements">{exposure.measurements}</td>
              <td data-label="Note">{exposure.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Lots</h3>
      <table>
        <thead>
          <tr>
            <th scope="col">Lot</th>
            <th scope="col">Customer (shipped)</th>
            <th scope="col">Shipment</th>
            <th scope="col">Measurements</th>
            <th scope="col">Verdict ({model})</th>
            <th scope="col">Review</th>
            <th scope="col">Containment</th>
          </tr>
        </thead>
        <tbody>
          {report.lots.map((lot) => (
            <tr key={lot.lot}>
              <th scope="row">{lot.lot}</th>
              <td data-label="Customer (shipped)">
                {shipments.get(lot.lot)?.customers.join(", ") || "None"}
              </td>
              <td data-label="Shipment">{shipment(shipments.get(lot.lot))}</td>
              <td data-label="Measurements">{lot.measurements}</td>
              <td data-label={`Verdict (${model})`}>
                {lot.verdict}
                {report.lotOnsets?.find((entry) => entry.lot === lot.lot)
                  ?.statement && (
                  <>
                    {" "}
                    (
                    {
                      report.lotOnsets.find((entry) => entry.lot === lot.lot)!
                        .statement
                    }
                    )
                  </>
                )}
              </td>
              <td data-label="Review">{review(report, lot.lot)}</td>
              <td data-label="Containment">
                {approval(
                  holds.find((hold) => hold.lotId === lot.lot),
                  flaggedLots.has(lot.lot),
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Lots with a flagged measurement not shipped</h3>
      {report.held.length === 0 ? (
        <p>No lot holds a flagged measurement that was not shipped.</p>
      ) : (
        <ul>
          {report.held.map((lot) => (
            <li key={lot}>
              {lot}:{" "}
              {approval(
                holds.find((hold) => hold.lotId === lot),
                true,
              )}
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
      {withdrawals && (
        <section>
          <h3>Withdrawn customer drafts</h3>
          {withdrawals.map((withdrawal, index) => (
            <div key={"issueId" in withdrawal ? withdrawal.issueId : index}>
              {"issueId" in withdrawal && (
                <p>{withdrawal.customer} · {withdrawal.lotId} · {withdrawal.issueKey}</p>
              )}
              <dl>
                <dt>Original Lab revision</dt>
                <dd className="hash">{withdrawal.original.revision}</dd>
                <dt>Original look-back hash</dt>
                <dd className="hash">{withdrawal.original.hash}</dd>
                <dt>Superseding Lab revision</dt>
                <dd className="hash">{withdrawal.superseding.revision}</dd>
                <dt>Superseding look-back hash</dt>
                <dd className="hash">{withdrawal.superseding.hash}</dd>
              </dl>
            </div>
          ))}
        </section>
      )}
      <h3>Assumptions</h3>
      <ul>
        {report.assumptions.map((assumption, index) => (
          <li key={index}>{assumption}</li>
        ))}
      </ul>
      {!shared && (
        <>
          <h3>Stored evidence</h3>
          {evidence.length === 0 && (
            <p>No evidence is stored for this work item yet.</p>
          )}
          {evidence.map((entry) => (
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
                  <p>{downloading ? "Confirmed by (Atlassian account IDs)" : "Confirmed by"}</p>
                  <ul className={downloading ? undefined : "impact-confirmers"} role="list">
                    {entry.confirmers.map((confirmer) => {
                      if (downloading)
                        return <li className="hash" key={confirmer}>{confirmer}</li>;
                      const name = names.get(confirmer);
                      const label = name === undefined ? "Looking up Jira name" : name ?? confirmer;
                      return (
                        <li key={confirmer}>
                          <details className="impact-confirmer">
                            <summary aria-label={`${label}, Atlassian account ID`}>
                              {label}
                            </summary>
                            <div className="hash">Atlassian account ID: {confirmer}</div>
                          </details>
                          <span className="impact-confirmer-print hash" hidden>
                            Atlassian account ID: {confirmer}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </section>
          ))}
        </>
      )}
      <p>
        {shared
          ? "The record evidence hash covers the information included in this shared file. Caller-visible stored evidence, saved onset details and draft details are omitted."
          : "The record evidence hash covers the look-back, the containment and second-person approval state, and the stored evidence as they were when this record was made."}{" "}
        The record is not timestamped.
      </p>
      <p>Computed evidence; disposition by a qualified person.</p>
    </>
  );
}
