import {
  affectedLots,
  customerReviewChanges,
  totalsEqual,
  type CorrectionView,
} from "../../src/reversal.ts";
import { RELEASE_ESCALATION, reviewGuidance } from "./escalation.ts";
import { NO_CUSTOMER } from "./impact-record.ts";
import { number } from "./lookback.ts";

/** How many readings or lots the summary lists before pointing to the record below. */
const SHOWN = 5;
/** How many customers or lots the headline names before counting the rest. */
const NAMED = 3;

/**
 * The evidence the panel shows now: its look-back hash, Lab revision, and the
 * holds whose current hold or approval is for older evidence (gate `stale`),
 * with each hold's generation and whether its lot is already in a release status.
 */
export interface CurrentEvidence {
  hash: string;
  revision: string;
  staleHolds: readonly {
    lotId: string;
    generation?: string;
    /** True when the current evidence still flags the lot (flagged readings under review). */
    flagged: boolean;
    /** True when a recorded second-person signature covers the older evidence. */
    signed: boolean;
    /** True when the lot issue's observed Jira status is a configured release status. */
    released?: boolean;
  }[];
}

export interface DecisionDeltaSummary {
  /** Whether a customer, lot, approval or verdict total changed. */
  changed: boolean;
  headline: string;
  /** Present only when this correction is the evidence on screen and a lot it made stale is still stale. */
  renew?: string;
  /** One review message per lot whose matching stale approval is in a release status. */
  escalation?: string[];
  readings: string[];
  lots: string[];
  approvals: string[];
}

/** "A", "A and B", "A, B and C". */
function list(items: readonly string[]) {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const plural = (count: number, one: string, many: string) =>
  count === 1 ? one : many;

/** Up to `NAMED` names, then a count of the rest; the no-customer placeholder reads as shipments. */
function names(items: readonly string[]) {
  const shown = items.map((item) =>
    item === NO_CUSTOMER ? "shipments with no customer recorded" : item,
  );
  return shown.length > NAMED
    ? `${shown.slice(0, NAMED).join(", ")} and ${shown.length - NAMED} more`
    : list(shown);
}

/** The verb for `names(items)`: plural for several names or for the shipments placeholder. */
const verb = (items: readonly string[], one: string, many: string) =>
  items.length === 1 && items[0] !== NO_CUSTOMER ? one : many;

const amount = (value: number, unit: string) =>
  unit ? `${number(value)} ${unit}` : number(value);

/** Up to `SHOWN` lines, then one line pointing to the rest in the record below. */
function capped(lines: string[], rest: string) {
  return lines.length > SHOWN
    ? [...lines.slice(0, SHOWN), `${lines.length - SHOWN} more in ${rest} below.`]
    : lines;
}

/**
 * The decision this correction changed, read only from its saved record:
 * readings needing review before and after, customers entering, leaving or
 * staying in review, lots whose review count or verdict moved, and approvals
 * the correction left no longer covering the corrected evidence.
 */
export function decisionDelta(
  correction: CorrectionView,
  current?: CurrentEvidence,
): DecisionDeltaSummary {
  const { before, after } = correction;
  const review = customerReviewChanges(before, after);
  const lots = affectedLots(before, after);
  const staleLots = [
    ...new Set(correction.staleApprovals.map(({ lotId }) => lotId)),
  ];
  const totalsChanged = !totalsEqual(before, after);
  const customersMoved = review.left.length > 0 || review.entered.length > 0;
  const changed =
    totalsChanged ||
    customersMoved ||
    lots.length > 0 ||
    correction.staleApprovals.length > 0;

  const was = before.needingReview;
  const now = after.needingReview;
  const count =
    was !== now
      ? `Readings needing review go from ${was} to ${now}`
      : now === 0
        ? "No reading needs review before or after"
        : `${now} ${plural(now, "reading still needs", "readings still need")} review`;

  const clauses: string[] = [];
  if (review.left.length > 0)
    clauses.push(
      `${names(review.left)} ${verb(review.left, "leaves", "leave")} review`,
    );
  if (review.entered.length > 0)
    clauses.push(
      `${names(review.entered)} ${verb(review.entered, "enters", "enter")} review`,
    );
  if (customersMoved && review.stayed.length > 0)
    clauses.push(
      `${names(review.stayed)} ${verb(review.stayed, "remains", "remain")} in review`,
    );
  if (!customersMoved && lots.length > 0)
    clauses.push(
      `${plural(lots.length, "lot", "lots")} ${names(lots.map(({ lot }) => lot))} ${plural(lots.length, "changes", "change")} review count or verdict`,
    );
  if (staleLots.length > 0)
    clauses.push(
      correction.staleApprovals.length === 1
        ? `${staleLots[0]}'s approval no longer covers the corrected evidence`
        : `the approvals on ${names(staleLots)} no longer cover the corrected evidence`,
    );
  if (clauses.length === 0 && totalsChanged)
    clauses.push("the verdict totals change");

  const headline = !changed
    ? `${count}. No customer's review status, lot review count or verdict, verdict total or approval on a lot you can view changed.`
    : was === now
      ? `${count}. But ${list(clauses)}.`
      : `${count}; ${list(clauses)}.`;

  const onScreen =
    current !== undefined &&
    current.hash === after.hash &&
    current.revision === after.revision;
  const currentHolds = onScreen && current ? current.staleHolds : [];
  // Only the approval generation this correction made stale, still stale now.
  const stillStale = onScreen
    ? staleLots.filter((lot) =>
        correction.staleApprovals.some(
          (approval) =>
            approval.lotId === lot &&
            currentHolds.some(
              (hold) =>
                hold.lotId === lot && hold.generation === approval.generation,
            ),
        ),
      )
    : [];
  // Escalation, renewal and stale hold clearance come from the one review decision.
  const escalation: string[] = [];
  const pendingNow: string[] = [];
  for (const lot of stillStale) {
    const hold = currentHolds.find(
      (entry) =>
        entry.lotId === lot &&
        correction.staleApprovals.some(
          (approval) =>
            approval.lotId === lot && approval.generation === entry.generation,
        ),
    );
    if (!hold) continue;
    const guidance = reviewGuidance({
      released: hold.released === true,
      flagged: hold.flagged,
      evidence: "stale",
      signed: hold.signed,
      approved: false,
    });
    if (guidance.escalate) escalation.push(`${lot}: ${RELEASE_ESCALATION}`);
    else if (guidance.renew) pendingNow.push(lot);
  }
  const renew =
    pendingNow.length > 0
      ? `On the evidence shown now, ${pendingNow.length === 1 ? `${pendingNow[0]}'s hold or approval is` : `the holds or approvals on ${names(pendingNow)} are`} still for older evidence: renew the hold and approval before release.`
      : undefined;

  return {
    changed,
    headline,
    ...(renew ? { renew } : {}),
    ...(escalation.length > 0 ? { escalation } : {}),
    readings: capped(
      correction.changes.map((change) =>
        change.before === undefined
          ? `${change.id} on ${change.lot}: not recorded before, now ${amount(change.after, change.unit)}`
          : `${change.id} on ${change.lot}: ${amount(change.before, change.unit)} to ${amount(change.after, change.unit)}`,
      ),
      "Saved readings",
    ),
    lots: capped(
      lots.map((lot) => {
        const verdict =
          lot.beforeVerdict === lot.afterVerdict
            ? ""
            : `, ${lot.beforeVerdict ?? "not listed"} to ${lot.afterVerdict ?? "not listed"}`;
        return `${lot.lot}: ${lot.beforeFlagged} to ${lot.afterFlagged} needing review${verdict}`;
      }),
      "Affected lots",
    ),
    approvals: correction.staleApprovals.map(
      (approval) =>
        `${approval.lotId}: the approval covered the earlier evidence${approval.fictionalHolder ? " (on the fictional sample technician's hold)" : ""}`,
    ),
  };
}

/**
 * A compact summary of what one saved correction changed for the release
 * decision, shown above its detailed record.
 */
export function DecisionDelta({
  correction,
  current,
}: {
  correction: CorrectionView;
  current?: CurrentEvidence;
}) {
  const summary = decisionDelta(correction, current);
  const columns = [
    {
      title: "Readings changed",
      lines: summary.readings,
      empty: "No saved reading value changed.",
    },
    {
      title: "Lots affected",
      lines: summary.lots,
      empty: "No lot's review count or verdict changed.",
    },
    {
      title: "Approvals no longer covering the evidence",
      lines: summary.approvals,
      empty: "No approval on a lot you can view was made stale.",
    },
  ];
  return (
    <div
      className="decision-delta"
      data-changed={summary.changed ? "true" : "false"}
    >
      <h4>Decision summary</h4>
      <p className="decision-delta-headline">{summary.headline}</p>
      {summary.renew ? (
        <p className="decision-delta-renew">{summary.renew}</p>
      ) : null}
      {summary.escalation?.map((message) => (
        <p
          key={message}
          className="advisory decision-delta-escalation"
          role="note"
          data-state="released-stale"
        >
          {message}
        </p>
      ))}
      <dl className="decision-delta-grid">
        {columns.map((column) => (
          <div key={column.title}>
            <dt>{column.title}</dt>
            <dd>
              {column.lines.length === 0 ? (
                column.empty
              ) : (
                <ul className="correction-plain">
                  {column.lines.map((line, index) => (
                    <li key={`${index}:${line}`}>{line}</li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
