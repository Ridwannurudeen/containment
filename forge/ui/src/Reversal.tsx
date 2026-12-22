import {
  CORRECTION_LIMIT,
  CORRECTION_OUTCOMES,
  affectedLots,
  customerReviewChanges,
  totalsEqual,
  type CorrectionActorKind,
  type CorrectionSide,
  type CorrectionView,
} from "../../src/reversal.ts";
import { DecisionDelta, type CurrentEvidence } from "./DecisionDelta.tsx";

const ACTOR_LABELS: Record<CorrectionActorKind, string> = {
  fictional: "the fictional sample technician (a fixture, not a real person)",
  erased: "an erased account",
  account: "an Atlassian account",
};
const who = (kind: CorrectionActorKind) => ACTOR_LABELS[kind];

const value = (amount: number) =>
  amount.toLocaleString("en-GB", { maximumSignificantDigits: 12 });

const POLICY_NAMES = {
  step: "Step change",
  linear: "Gradual",
  bounded: "Unknown timing",
} as const;

/** An ISO timestamp as a UTC date and time, e.g. "14 Dec 2026, 10:30 UTC". */
export function recordTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const day = date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `${day}, ${time} UTC`;
}

function totalRows(before: CorrectionSide, after: CorrectionSide) {
  return [
    ...CORRECTION_OUTCOMES.filter(
      ([verdict]) =>
        verdict === "still conforms" ||
        verdict === "now fails" ||
        verdict === "indeterminate" ||
        (before.counts[verdict] ?? 0) > 0 ||
        (after.counts[verdict] ?? 0) > 0,
    ).map(([verdict, label]) => ({
      label,
      before: before.counts[verdict] ?? 0,
      after: after.counts[verdict] ?? 0,
    })),
    {
      label: "Readings needing review",
      before: before.needingReview,
      after: after.needingReview,
    },
  ];
}

function CorrectionCard({
  correction,
  number,
  latest,
  current,
}: {
  correction: CorrectionView;
  number: number;
  latest: boolean;
  current?: CurrentEvidence;
}) {
  const { before, after, notices } = correction;
  const equal = totalsEqual(before, after);
  const lots = affectedLots(before, after);
  const review = customerReviewChanges(before, after);
  const rows = totalRows(before, after);
  const customerLines = [
    ...review.left.map((customer) => ({ customer, text: "left review." })),
    ...review.entered.map((customer) => ({ customer, text: "entered review." })),
    ...review.stayed.map((customer) => ({ customer, text: "stays in review." })),
  ];
  return (
    <article className="correction-card">
      <h3>
        Correction {number} {latest ? "(latest)" : "(earlier)"}
      </h3>
      <p className="muted">
        Saved {recordTime(correction.recordedAt)}. Look-back policy:{" "}
        {POLICY_NAMES[correction.policy]} ({correction.policy}).
      </p>

      <DecisionDelta correction={correction} current={current} />

      <div className="correction-compare">
        <div className="correction-totals">
          <h4>Totals</h4>
          <p className={equal ? "correction-equal" : "correction-changed"}>
            {equal
              ? "Totals are equal before and after."
              : "Totals differ before and after."}
          </p>
          <table className="correction-table">
            <thead>
              <tr>
                {["Total", "Before", "After", "Change"].map((label) => (
                  <th scope="col" key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className={row.after === row.before ? undefined : "moved"}>
                  <th scope="row">{row.label}</th>
                  <td data-label="Before">{row.before}</td>
                  <td data-label="After">{row.after}</td>
                  <td data-label="Change">
                    {row.after === row.before
                      ? "Same"
                      : row.after > row.before
                        ? `+${row.after - row.before}`
                        : `${row.after - row.before}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="correction-moved">
          <h4>Saved readings</h4>
          <table className="correction-table">
            <thead>
              <tr>
                {["Reading", "Lot", "Before", "After"].map((label) => (
                  <th scope="col" key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {correction.changes.map((change) => (
                <tr key={change.id}>
                  <th scope="row">{change.id}</th>
                  <td data-label="Lot">{change.lot}</td>
                  <td data-label="Before">
                    {change.before === undefined
                      ? "Not recorded"
                      : `${value(change.before)} ${change.unit}`}
                  </td>
                  <td data-label="After" className="moved">
                    {`${value(change.after)} ${change.unit}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <h4>Affected lots</h4>
          {lots.length === 0 ? (
            <p>No lot's readings needing review or verdict changed.</p>
          ) : (
            <table className="correction-table">
              <thead>
                <tr>
                  {["Lot", "Needing review before", "Needing review after", "Verdict before", "Verdict after"].map((label) => (
                    <th scope="col" key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lots.map((lot) => {
                  const cells = [
                    ["Needing review before", lot.beforeFlagged, false],
                    ["Needing review after", lot.afterFlagged, lot.afterFlagged !== lot.beforeFlagged],
                    ["Verdict before", lot.beforeVerdict ?? "Not listed", false],
                    ["Verdict after", lot.afterVerdict ?? "Not listed", lot.afterVerdict !== lot.beforeVerdict],
                  ] as const;
                  return (
                    <tr key={lot.lot}>
                      <th scope="row">{lot.lot}</th>
                      {cells.map(([label, value, moved]) => (
                        <td data-label={label} key={label} className={moved ? "moved" : undefined}>{value}</td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <h4>Customers in review</h4>
          {customerLines.length === 0 ? (
            <p>No customer was in the customer review list before or after this correction.</p>
          ) : (
            <ul className="correction-plain">
              {customerLines.map((line) => (
                <li key={`${line.customer}:${line.text}`}>
                  <strong>{line.customer}</strong> {line.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <h4>Approvals made stale</h4>
      {correction.staleApprovals.length === 0 ? (
        <p>No current second-person approval was made stale by this correction.</p>
      ) : (
        <ul className="correction-plain">
          {correction.staleApprovals.map((approval) => (
            <li key={`${approval.lotId}:${approval.generation}:${approval.approvedHash}`}>
              <strong>{approval.lotId}</strong>: approval by{" "}
              {who(approval.approver)}
              {approval.approvedAt
                ? ` recorded ${recordTime(approval.approvedAt)}`
                : " (approval time not recorded)"}
              {approval.fictionalHolder
                ? ", on the fictional sample technician's hold"
                : ""}
              . It covered look-back{" "}
              <span className="hash">{approval.approvedHash}</span> at Lab
              revision{" "}
              <span className="hash">{approval.approvedRevision}</span> and no
              longer covers the corrected evidence.
            </li>
          ))}
        </ul>
      )}

      <h4>Notices</h4>
      {notices.drafted.length === 0 && notices.withdrawn.length === 0 ? (
        <p>No notice draft was drafted for the corrected evidence or withdrawn after this correction.</p>
      ) : (
        <ul className="correction-plain">
          {notices.withdrawn.map((notice) => (
            <li key={`withdrawn:${notice.issueKey}`}>
              Draft {notice.issueKey} for {notice.customer} on {notice.lotId}{" "}
              was withdrawn. It covered the earlier look-back{" "}
              <span className="hash">{notice.original.hash}</span> and was
              replaced by the corrected look-back{" "}
              <span className="hash">{notice.superseding.hash}</span>.
            </li>
          ))}
          {notices.drafted.map((notice) => (
            <li key={`drafted:${notice.issueKey}`}>
              Draft {notice.issueKey} for {notice.customer} on {notice.lotId}{" "}
              was drafted for the corrected evidence.
            </li>
          ))}
        </ul>
      )}

      <h4>Evidence hashes</h4>
      <dl className="correction-hashes">
        <dt>Look-back evidence hash before</dt>
        <dd className="hash">{before.hash}</dd>
        <dt>Look-back evidence hash after</dt>
        <dd className="hash">{after.hash}</dd>
        <dt>Lab revision before</dt>
        <dd className="hash">{before.revision}</dd>
        <dt>Lab revision after</dt>
        <dd className="hash">{after.revision}</dd>
      </dl>
    </article>
  );
}

/**
 * "What the correction changed": each saved reading correction for this failed
 * calibration, newest first, read only from the saved correction record.
 */
export function CorrectionChanges({
  corrections,
  truncated = 0,
  current,
}: {
  corrections: CorrectionView[];
  truncated?: number;
  current?: CurrentEvidence;
}) {
  const ordered = [...corrections].reverse();
  return (
    <section
      id="correction-record"
      className="correction-record"
      aria-labelledby="correction-record-title"
    >
      <h2 id="correction-record-title" tabIndex={-1}>
        What the correction changed
      </h2>
      <p className="muted">
        A saved record of each reading correction for this failed calibration,
        newest first. It is built from the stored look-back, hold, approval and
        notice records. Viewing it makes no Jira changes.
      </p>
      {truncated > 0 ? (
        <p className="muted correction-truncated">
          {truncated} earlier correction{truncated === 1 ? " is" : "s are"} not
          kept; this record stores the newest {CORRECTION_LIMIT}.
        </p>
      ) : null}
      <ol className="correction-list">
        {ordered.map((correction, index) => (
          <li key={`${index}:${correction.after.hash}:${correction.recordedAt}`}>
            <CorrectionCard
              correction={correction}
              number={ordered.length - index}
              latest={index === 0}
              current={index === 0 ? current : undefined}
            />
          </li>
        ))}
      </ol>
    </section>
  );
}
