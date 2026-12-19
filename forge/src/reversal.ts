import type {
  LookBackReport,
  Measurement,
  MeasurementResult,
  Model,
  Overall,
} from "../../shared/engine.ts";

/**
 * The lasting record of a saved reading correction: what the look-back showed
 * before and after, which lots and customers moved, which current approvals
 * the correction made stale, and the evidence hashes on both sides. Confirmed
 * records are stored oldest first on the containment row keyed by
 * `correctionKey` (newest 50 kept), staged first on the outbox row keyed by
 * `correctionOutboxKey`, and built only from stored snapshots and containment
 * state, never from UI state.
 */

/** How many confirmed corrections are kept per failed calibration. */
export const CORRECTION_LIMIT = 50;

/** The verdict totals in the order the panel and the amendment preview show them. */
export const CORRECTION_OUTCOMES: readonly (readonly [Overall, string])[] = [
  ["still conforms", "Still conforms"],
  ["now fails", "Now fails"],
  ["indeterminate", "Indeterminate"],
  ["not made worse", "Not made worse"],
  ["not accepted at release", "Not accepted at release"],
];

/** One side of a correction, as the failed Calibration panel reports it. */
export interface CorrectionSide {
  /** Look-back evidence hash (`report.hash`). */
  hash: string;
  /** Lab revision the look-back was computed at. */
  revision: string;
  counts: Record<Overall, number>;
  /** Readings whose result needs review under this look-back. */
  needingReview: number;
  /** Customers with flagged shipped lots, with those lots. */
  customers: { customer: string; lots: string[] }[];
  /** Lots with a flagged measurement not shipped. */
  held: string[];
  lots: { lot: string; flagged: number; verdict: Overall }[];
}

/** A saved reading whose recorded value changed. */
export interface CorrectionChange {
  id: string;
  lot: string;
  unit: string;
  before?: number;
  after: number;
}

/** A current second-person approval that covered the earlier evidence. */
export interface StaleApproval {
  lotId: string;
  lotIssueId: string;
  calibrationId: string;
  generation: string;
  heldBy: string;
  approvedBy: string;
  /** When the approval was recorded, when the hold row carries it. */
  approvedAt?: string;
  fictionalHolder?: true;
  approvedHash: string;
  approvedRevision: string;
}

export interface CorrectionRecord {
  /** Stable identity of this stored record, used to confirm it at most once. */
  id: string;
  recordedAt: string;
  calibrationId: string;
  calibrationIssueId: string;
  policy: Model;
  changes: CorrectionChange[];
  before: CorrectionSide;
  after: CorrectionSide;
  staleApprovals: StaleApproval[];
}

/** One staged correction waiting on the outbox row for its save to land. */
export interface PendingCorrection {
  /** The save that staged this record. */
  batchId: string;
  record: CorrectionRecord;
  /** Lab revision the staged save expects once its measurement write has landed. */
  afterRevision: string;
  /** Stored measurement values that show the staged save landed. */
  landed: { id: string; value: number; at: string }[];
}

/** A staged correction before its save batch is attached. */
export type CorrectionJob = Omit<PendingCorrection, "batchId">;

/** How an approval's account is shown without sending its account id to the panel. */
export type CorrectionActorKind = "fictional" | "erased" | "account";

export interface CorrectionEvidence {
  calibrationIssueId: string;
  hash: string;
  revision: string;
}

export interface DraftedNotice {
  lotId: string;
  issueKey: string;
  customer: string;
}

export interface WithdrawnNotice {
  lotId: string;
  issueKey: string;
  customer: string;
  original: CorrectionEvidence;
  superseding: CorrectionEvidence;
}

export interface CorrectionNotices {
  drafted: DraftedNotice[];
  withdrawn: WithdrawnNotice[];
}

/** A stale approval as the panel shows it, without the holder or approver account ids. */
export interface StaleApprovalView extends Omit<StaleApproval, "heldBy" | "approvedBy" | "lotIssueId"> {
  holder: CorrectionActorKind;
  approver: CorrectionActorKind;
}

/** A stored correction with the notices derived from current containment records. */
export interface CorrectionView extends Omit<CorrectionRecord, "staleApprovals"> {
  staleApprovals: StaleApprovalView[];
  notices: CorrectionNotices;
}

/**
 * Appends confirmed records, skipping ids already stored, and keeps only the
 * newest `CORRECTION_LIMIT` records. `truncated` counts records dropped.
 */
export function addCorrectionRecords(
  current: readonly CorrectionRecord[],
  added: readonly CorrectionRecord[],
  truncated = 0,
): { corrections: CorrectionRecord[]; truncated: number; changed: boolean } {
  const corrections = [...current];
  let changed = false;
  for (const record of added) {
    if (corrections.some((entry) => entry.id === record.id)) continue;
    corrections.push(record);
    changed = true;
  }
  let nextTruncated = truncated;
  if (corrections.length > CORRECTION_LIMIT) {
    const drop = corrections.length - CORRECTION_LIMIT;
    corrections.splice(0, drop);
    nextTruncated += drop;
    changed = true;
  }
  return { corrections, truncated: nextTruncated, changed };
}

/** `flagged` in shared/engine.ts, copied so the browser bundle avoids node:crypto. */
export function flaggedForReview(
  result: Pick<MeasurementResult, "overall" | "madeWorse">,
): boolean {
  return (
    result.overall === "now fails" ||
    result.overall === "indeterminate" ||
    (result.overall === "not accepted at release" && result.madeWorse)
  );
}

/** The before or after side of a correction, from one computed look-back. */
export function correctionSide(
  report: LookBackReport,
  revision: string,
): CorrectionSide {
  const flagged = new Map<string, number>();
  let needingReview = 0;
  for (const result of report.results) {
    if (!flaggedForReview(result)) continue;
    needingReview++;
    flagged.set(result.lot, (flagged.get(result.lot) ?? 0) + 1);
  }
  return {
    hash: report.hash,
    revision,
    counts: { ...report.counts },
    needingReview,
    customers: report.customers.map(({ customer, lots }) => ({
      customer,
      lots: [...lots],
    })),
    held: [...report.held],
    lots: report.lots.map((lot) => ({
      lot: lot.lot,
      flagged: flagged.get(lot.lot) ?? 0,
      verdict: lot.verdict,
    })),
  };
}

/** Saved readings whose value or timestamp differs from the snapshot before the save. */
export function changedMeasurements(
  before: readonly Measurement[],
  after: readonly Measurement[],
): {
  id: string;
  lot: string;
  instrumentId: string;
  before?: number;
  after: number;
}[] {
  const prior = new Map(before.map((row) => [row.id, row]));
  return after.flatMap((row) => {
    const old = prior.get(row.id);
    if (old && old.value === row.value && old.at === row.at) return [];
    return [
      {
        id: row.id,
        lot: row.lot,
        instrumentId: row.instrumentId,
        ...(old ? { before: old.value } : {}),
        after: row.value,
      },
    ];
  });
}

/** Whether every displayed verdict total and the needing-review count are unchanged. */
export function totalsEqual(
  before: CorrectionSide,
  after: CorrectionSide,
): boolean {
  return (
    before.needingReview === after.needingReview &&
    CORRECTION_OUTCOMES.every(
      ([verdict]) => (before.counts[verdict] ?? 0) === (after.counts[verdict] ?? 0),
    )
  );
}

export interface CustomerReviewChanges {
  left: string[];
  entered: string[];
  stayed: string[];
}

/** Who left the customer review list, who entered it, and who stayed. */
export function customerReviewChanges(
  before: Pick<CorrectionSide, "customers">,
  after: Pick<CorrectionSide, "customers">,
): CustomerReviewChanges {
  const beforeNames = before.customers.map(({ customer }) => customer);
  const afterNames = after.customers.map(({ customer }) => customer);
  return {
    left: beforeNames.filter((name) => !afterNames.includes(name)),
    entered: afterNames.filter((name) => !beforeNames.includes(name)),
    stayed: afterNames.filter((name) => beforeNames.includes(name)),
  };
}

export interface LotChange {
  lot: string;
  beforeFlagged: number;
  afterFlagged: number;
  beforeVerdict?: Overall;
  afterVerdict?: Overall;
}

/** Lots whose readings needing review or verdict differ between the two sides. */
export function affectedLots(
  before: CorrectionSide,
  after: CorrectionSide,
): LotChange[] {
  const names = [
    ...new Set([...before.lots.map(({ lot }) => lot), ...after.lots.map(({ lot }) => lot)]),
  ].sort();
  return names.flatMap((lot) => {
    const was = before.lots.find((entry) => entry.lot === lot);
    const now = after.lots.find((entry) => entry.lot === lot);
    const beforeFlagged = was?.flagged ?? 0;
    const afterFlagged = now?.flagged ?? 0;
    if (was && now && beforeFlagged === afterFlagged && was.verdict === now.verdict)
      return [];
    return [
      {
        lot,
        beforeFlagged,
        afterFlagged,
        ...(was ? { beforeVerdict: was.verdict } : {}),
        ...(now ? { afterVerdict: now.verdict } : {}),
      },
    ];
  });
}
