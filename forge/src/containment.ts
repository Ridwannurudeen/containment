import { APP_ERROR_CODE, appError, markDeliberate } from "./app-error.ts";
import { caseReviewDecision } from "./case-import.ts";
import { createHash, randomUUID } from "node:crypto";
import { decimalSumText } from "../../shared/decimal.ts";
import {
  CALCULATION_SEMANTICS_VERSION,
  canonical,
  flagged,
  NO_CUSTOMER,
  PinnedOnsetError,
  type LookBackReport,
  type MeasurementResult,
} from "../../shared/engine.ts";
import { MASS_V3_CORRECTIONS, massV3Correction, SAMPLES } from "../../shared/sample-lab.ts";
import { StoragePendingError, type Database, type MappedRecord } from "./database.ts";
import { JIRA_COMMENT_LIMIT } from "./evidence-comment.ts";
import {
  Jira,
  JiraError,
  SAMPLE_LABEL,
  commentBody,
  normalizeJiraGroupName,
  type JiraIssue,
} from "./jira.ts";
import { jiraEvidenceAssumptions, reportForCalibration } from "./core.ts";
import { correctionKey, correctionOutboxKey, evidenceRevisionKey, onsetKey } from "./onset-key.ts";
import {
  addCorrectionRecords,
  type CorrectionActorKind,
  type CorrectionJob,
  type CorrectionRecord,
  type CorrectionView,
  type PendingCorrection,
} from "./reversal.ts";
import {
  isReleaseStatus,
  LEGACY_RELEASE_STATUS,
  ONSET_REAPPROVAL,
  parseCheck,
  parseMeasurement,
  parseRecord,
  releaseStatusesOf,
  type OnsetCalibration,
  type OnsetProposal,
  type OnsetState,
  type SiteSettings,
} from "./records.ts";
import { EvidenceUnavailable, unavailableOnsets } from "./read-auth.ts";
import type { ReleaseObservation, WorkflowSetupResult } from "./workflow.ts";
import {
  acquireSampleLease,
  LEASE_WAIT_MS,
  legacyResetGeneration,
  sampleRecords,
  snapshotRevision,
  userLeaseWaitMs,
  type LabService,
  type LabSnapshot,
  type PanelSnapshot,
} from "./service.ts";

export const HELD_LABEL = "asfound-held";
export const UNAPPROVED_LABEL = "asfound-release-unapproved";
const SUPERSEDED_NOTICE_LABEL = "asfound-notice-superseded";
const WITHDRAWN_NOTICE_LABEL = "asfound-notice-withdrawn";
const STALE_WITHDRAWAL = "A withdrawal started against previous evidence. Reconcile it from the current Look-back panel.";
const UNVERIFIED_WITHDRAWAL = "The saved withdrawal could not be verified. Reconcile the draft in Jira, then refresh Look-back.";

/**
 * The fixture holder of the sample lot hold. It is not a Jira account: the
 * sample places the first hold under this name so that a lone judge is the
 * genuine second person. Every view and comment labels it fictional.
 */
export const FIXTURE_HOLDER = "asfound-fixture-technician";
export const FIXTURE_HOLD_LOT = "GP-26Q4";
export type ReleaseRefusalContext =
  | "setup-check"
  | "review-stale"
  | "review-unavailable"
  | "awaiting-approval"
  | "approval-stale"
  | "human-hold"
  | "other-source"
  | "hold-marker"
  | "source-cleared"
  | "unverifiable";

const CASE_REVIEW_REFUSALS = {
  "review-stale": "This imported case review is stale. Open the saved case in Lab and use its current review, or choose Create Jira review if none exists.",
  "review-unavailable": "The imported case review could not be verified. Retry, or open the saved case in Lab and use the Jira review action shown there.",
} as const;

export const RELEASE_APPROVAL_REQUIRED =
  "Release requirements are not verified for this lot. Check the lot panel, then use Hold, Repair hold or Approve release as shown.";
const HUMAN_HOLD_REQUIRED = "This evidence requires a human hold. Use Repair hold.";
const HUMAN_HOLD_REFUSAL =
  "This evidence requires a human hold. In the lot panel, use Repair hold, then have a different person choose Approve release.";
const AWAITING_APPROVAL_REFUSAL =
  "No current approval covers this lot. If the lot panel shows Hold or Repair hold, use it. Then a different person chooses Approve release.";
const STALE_APPROVAL_REFUSAL =
  "The recorded approval covers earlier evidence. Use Repair hold, then a different person approves, or Clear stale hold if the panel shows it.";
const OTHER_SOURCE_REFUSAL =
  "Another source holds or flags this lot without current approval. Use the lot panel's Hold, Repair hold, Approve release or Clear stale hold.";
const HOLD_MARKER_REFUSAL =
  "This lot still carries a Jira hold marker. Ask a Jira administrator to check and reconcile the marker before release.";
const SOURCE_CLEARED_REFUSAL =
  "The held source has no current failure report. Review it in the lot panel and use Clear stale hold if it no longer flags this lot.";

export const NATIVE_RELEASE_REFUSAL_MESSAGES = {
  "awaiting-approval": AWAITING_APPROVAL_REFUSAL,
  "approval-stale": STALE_APPROVAL_REFUSAL,
  "human-hold": HUMAN_HOLD_REFUSAL,
  "other-source": OTHER_SOURCE_REFUSAL,
  "hold-marker": HOLD_MARKER_REFUSAL,
  "source-cleared": SOURCE_CLEARED_REFUSAL,
  "unverifiable": RELEASE_APPROVAL_REQUIRED,
} as const;

export function caseReviewRefusalMessage(context: ReleaseRefusalContext | undefined): string | undefined {
  if (!context || context === "setup-check") return undefined;
  if (context === "review-stale" || context === "review-unavailable")
    return CASE_REVIEW_REFUSALS[context];
  return NATIVE_RELEASE_REFUSAL_MESSAGES[context];
}

const STILL_FLAGGED =
  "This source still flags this lot on the current evidence. Use Repair hold and a second-person approval instead.";
/** Notice drafts name no customer: the name stays in protected Forge SQL. */
const REDACTED_CUSTOMER = "[held in protected Forge SQL: review in Look-back]";
/** Earlier releases wrote a dash between SQL and review; existing drafts still match. */
const LEGACY_REDACTED_CUSTOMER = "[held in protected Forge SQL \u2014 review in Look-back]";

/** Exact sample content, independent of the order returned by storage. */
const sampleContent = (rows: readonly unknown[]) =>
  canonical(rows.map(canonical).sort());

export function matchesFixtureEvidence(
  snapshot: LabSnapshot,
  calibrationIssueId: string,
): boolean {
  const failure = snapshot.failures.find(
    ({ issueId }) => issueId === calibrationIssueId,
  );
  const sample = Object.values(SAMPLES).find(
    ({ failureId }) => failureId === failure?.id,
  );
  if (!sample) return false;
  const lab = sample.lab();
  if (
    sampleContent(snapshot.records.map(({ record }) => parseRecord(record))) !==
      sampleContent(sampleRecords(sample).map(parseRecord)) ||
    sampleContent((snapshot.lab.checks ?? []).map(parseCheck)) !==
      sampleContent((lab.checks ?? []).map(parseCheck))
  )
    return false;
  const current = sampleContent(snapshot.lab.measurements.map(parseMeasurement));
  if (current === sampleContent(lab.measurements.map(parseMeasurement))) return true;
  if (sample !== SAMPLES["mass-v3"]) return false;
  const savedOnset = (snapshot.lab.calibrations.find(
    ({ id }) => id === failure?.id,
  ) as OnsetCalibration | undefined)?.savedOnset;
  return [MASS_V3_CORRECTIONS, savedOnset && massV3Correction(savedOnset.date)].some((entries) => {
    if (!entries) return false;
    const corrections = new Map(entries);
    const corrected = lab.measurements.map((row) =>
      parseMeasurement({ ...row, value: corrections.get(row.id) ?? row.value }),
    );
    return current === sampleContent(corrected);
  });
}

/** Lots with a flagged measurement in the report, shipped or not. */
export function flaggedLots(report: LookBackReport): Set<string> {
  return new Set([
    ...report.held,
    ...report.customers.flatMap(({ lots }) => lots),
  ]);
}

interface EvidenceIdentity {
  calibrationIssueId: string;
  hash: string;
  revision: string;
}

interface HoldIdentity extends EvidenceIdentity {
  calculationSemanticsVersion?: number;
}

export interface NoticeWithdrawal {
  issueId: string;
  issueKey: string;
  customer: string;
  original: EvidenceIdentity;
  superseding: EvidenceIdentity;
}

interface StoredWithdrawal extends NoticeWithdrawal {
  label: string;
  ready: boolean;
}

class NoCurrentFailure extends Error {
  constructor(readonly snapshot: PanelSnapshot) {
    super("Open a failed calibration with current engine evidence.");
    markDeliberate(this);
  }
}

interface NoticeIdentity extends EvidenceIdentity {
  label: string;
}

type NoticeReference = NoticeIdentity & { issueId: string };

interface NoticeDraft extends NoticeIdentity {
  text: string;
  pending: boolean;
  ready: boolean;
  issueId?: string;
  supersedes?: NoticeReference;
  /** Shipped customer named in the draft and flagged for this lot at creation. */
  flaggedCustomer?: string;
}

function flagsShipment(report: LookBackReport, lotId: string, customer: string) {
  return report.customers.some((group) => group.customer === customer && group.lots.includes(lotId));
}

const UNVERIFIED_NOTICE_ASSOCIATION =
  "The draft's original flagged shipment association could not be verified. Open the draft and reconcile it manually in Jira.";

type OriginalNoticeRun = (issueId: string, hash: string) => ReturnType<Database["getRun"]>;

/** A missing association is unverified. Null means the original report confirms it was unflagged. */
async function noticeCustomer(
  notice: NoticeDraft,
  lotId: string,
  originalRun?: OriginalNoticeRun,
): Promise<string | null | undefined> {
  if (notice.flaggedCustomer !== undefined) return notice.flaggedCustomer;
  const saved = await originalRun?.(notice.calibrationIssueId, notice.hash);
  if (!saved || saved.report.hash !== notice.hash) return undefined;
  const customer = saved.report.results.find((row) => row.lot === lotId)?.customer;
  if (
    customer === undefined ||
    ![
      `Customer: ${customer}. Lot: ${lotId}.`,
      `Customer: ${REDACTED_CUSTOMER}. Lot: ${lotId}.`,
      `Customer: ${LEGACY_REDACTED_CUSTOMER}. Lot: ${lotId}.`,
    ].includes(notice.text.split("\n", 3)[2])
  )
    return undefined;
  return flagsShipment(saved.report, lotId, customer) ? customer : null;
}

function matchesEvidence(
  identity: EvidenceIdentity | undefined,
  calibrationIssueId: string,
  snapshot: { report: LookBackReport | null; revision: string },
): boolean {
  return (
    identity?.calibrationIssueId === calibrationIssueId &&
    identity.hash === snapshot.report?.hash &&
    identity.revision === snapshot.revision
  );
}

export function matchesHoldEvidence(
  hold: HoldIdentity | undefined,
  calibrationIssueId: string,
  snapshot: { report: LookBackReport | null; revision: string },
): boolean {
  return (
    hold?.calculationSemanticsVersion === CALCULATION_SEMANTICS_VERSION &&
    matchesEvidence(hold, calibrationIssueId, snapshot)
  );
}

export function calculationUpgradeReason(hold: HoldIdentity): string {
  const version = hold.calculationSemanticsVersion ?? 1;
  return version === CALCULATION_SEMANTICS_VERSION
    ? ""
    : `Calculation semantics changed from version ${version} to version ${CALCULATION_SEMANTICS_VERSION}. Review the recalculated evidence. `;
}

export function changedEvidence(
  reviewed: EvidenceIdentity,
  calibrationIssueId: string,
  snapshot: { report: LookBackReport | null; revision: string },
): string {
  return [
    "The evidence changed.",
    `Reviewed evidence: calibration ${reviewed.calibrationIssueId}, look-back ${reviewed.hash}, Lab revision ${reviewed.revision}.`,
    snapshot.report
      ? `Current evidence: calibration ${calibrationIssueId}, look-back ${snapshot.report.hash}, Lab revision ${snapshot.revision}.`
      : `Current evidence: no current failed calibration on item ${calibrationIssueId} at Lab revision ${snapshot.revision}.`,
  ].join(" ");
}

function staleApproval(
  reviewed: EvidenceIdentity,
  calibrationIssueId: string,
  snapshot: PanelSnapshot,
  upgradeReason = "",
): string {
  return `${upgradeReason}${staleApprovalGuidance(snapshot)} ${changedEvidence(reviewed, calibrationIssueId, snapshot)}`;
}

function staleApprovalGuidance(snapshot: PanelSnapshot): string {
  const next = snapshot.report
    ? "Reload the source Look-back and confirm a current hold before second-person approval."
    : "Review the source calibration and the held lot before attempting release again.";
  return `${next} The gate binds approval to evidence identity and does not judge materiality.`;
}

type Coverage = NonNullable<WorkflowSetupResult["coverage"]>;

export interface WorkflowProtection extends ReleaseObservation {
  coverageId: string;
  releaseStatus: string;
}

export interface ReleaseCheckTarget {
  generation: string;
  projectId: string;
  issueTypeId: string;
  releaseStatus: string;
}

export const REFRESH_RELEASE_CHECK =
  "Reload Setup to confirm the current sample before checking release protection.";

const refusalWithReference = (reference: string) =>
  `Release requirements are not verified for this lot. Verification reference ${reference}.`;

const UNCONFIRMED_RELEASE_CHECK =
  "Jira did not confirm the check outcome. Review the fictional lot's history, then reset the fictional sample before checking release again.";

export function approvedLotEvidence(snapshot: PanelSnapshot, lotId: string) {
  return {
    sources: createHash("sha256").update(canonical(
      snapshot.records.map(({ issueId, record }) =>
        canonical([issueId ?? null, record.kind, record.data.id]),
      ).sort(),
    )).digest("hex"),
    rows: (snapshot.report?.results ?? []).filter((row) => row.lot === lotId).map((row) => ({
      id: row.measurementId,
      requiresReview: flagged(row),
      fingerprint: createHash("sha256").update(canonical(row)).digest("hex"),
    })),
  };
}

const releaseStatusOf = (settings: SiteSettings) =>
  (settings.releaseStatus ?? LEGACY_RELEASE_STATUS).trim().toLowerCase();

const protectionScope = (settings: SiteSettings) =>
  canonical([
    settings.projectId,
    settings.issueTypeId,
    releaseStatusOf(settings),
    ...releaseStatusesOf(settings).slice(1).map((status) => status.toLowerCase()),
  ]);

export interface ContainmentRecord {
  version: 1;
  lotId: string;
  lotIssueId: string;
  hold?: HoldIdentity & {
    generation: string;
    by: string;
    signer?: string;
    /** When the second-person approval was recorded. */
    signedAt?: string;
    ready: boolean;
    privateEvidence?: true;
    reviewedLot?: ReturnType<typeof approvedLotEvidence>;
  };
  additionalHolds?: NonNullable<ContainmentRecord["hold"]>[];
  notice?: NoticeDraft;
  workflowProtection?: { scope: string; receipt: WorkflowProtection; correlated?: true };
  releaseCheck?: {
    reference: string;
    statusId: string;
    holdGeneration: string;
  };
  withdrawals?: StoredWithdrawal[];
  /** Present only on the row keyed by `onsetKey`: a calibration's onset state. */
  onset?: OnsetState;
  /** Present only on the row keyed by `correctionKey`: newest 50 saved corrections, oldest first. */
  corrections?: CorrectionRecord[];
  /** Saved corrections dropped from the front once more than the newest 50 were kept. */
  correctionsTruncated?: number;
  /** Present only on the outbox row keyed by `correctionOutboxKey`: staged corrections waiting to be confirmed. */
  pendingCorrections?: PendingCorrection[];
  /**
   * The transition into a release status that Containment checked for this
   * lot: the evidence it verified, when it recorded the check, and the hold
   * generation then in effect ("" when the lot had no hold row). A guard pass
   * over a real issue-update event also stores the entry time it covered, and
   * the scheduled sweep then matches only that exact Jira changelog entry time.
   * Without a stored entry time the sweep matches the recorded time within
   * RELEASE_ENTRY_SKEW_MS, and only for the current hold generation.
   */
  verifiedRelease?: {
    hash: string;
    revision: string;
    at: string;
    generation: string;
    /** Jira changelog entry time (epoch ms) covered by a guard pass of a real update event. */
    enteredAt?: number;
  };
  /** Present only on the row keyed by `evidenceRevisionKey`: the latest evidence revision and when it was written. */
  evidenceRevision?: EvidenceRevisionMark;
  /** Present on the same row: bounded history, oldest first, of revision marks. */
  evidenceRevisions?: EvidenceRevisionMark[];
}

export interface EvidenceRevisionMark {
  revision: string;
  at: string;
}

/** Bounded revision history kept on the evidence revision mark row. */
export const EVIDENCE_REVISION_HISTORY_LIMIT = 100;

/**
 * Records when an evidence revision was written, on the containment row keyed
 * by `evidenceRevisionKey`, keeping a bounded history. The time is stamped
 * before the write it describes. The scheduled release sweep uses the history
 * to tell whether a revision other than the verified one was recorded around
 * a release entry.
 */
export async function recordEvidenceRevision(
  db: Pick<Store, "getContainment" | "putContainment">,
  site: string,
  revision: string,
  at = new Date().toISOString(),
): Promise<void> {
  if (!revision) return;
  const key = evidenceRevisionKey();
  const current = await db.getContainment(site, key);
  const history =
    current?.evidenceRevisions?.length
      ? current.evidenceRevisions
      : current?.evidenceRevision
        ? [current.evidenceRevision]
        : [];
  if (history.at(-1)?.revision === revision) return;
  const next = [...history, { revision, at }].slice(
    -EVIDENCE_REVISION_HISTORY_LIMIT,
  );
  await db.putContainment(site, {
    version: 1,
    lotId: "evidence-revision",
    lotIssueId: key,
    evidenceRevision: next[next.length - 1],
    evidenceRevisions: next,
  });
}

export function holdForSource(state: ContainmentRecord | undefined, source: string) {
  return state?.hold?.calibrationIssueId === source
    ? state.hold
    : state?.additionalHolds?.find((hold) => hold.calibrationIssueId === source);
}

type RecordedHold = NonNullable<ContainmentRecord["hold"]>;

/** True when a hold carries a completed second-person approval. */
export function holdApprovalRecorded(
  hold: Pick<RecordedHold, "ready" | "by" | "signer">,
): boolean {
  return hold.ready && !!hold.signer && hold.signer !== hold.by;
}

/** True when a hold needs repair: an interrupted write or a self-approval. */
export function holdNeedsRepair(
  hold: Pick<RecordedHold, "ready" | "by" | "signer">,
): boolean {
  return !hold.ready || (!!hold.signer && hold.signer === hold.by);
}

/**
 * The failed Calibration sources whose current report flags the lot and that
 * have no recorded hold on it. `reports` is keyed by calibration issue id.
 */
export function causesFlaggingWithoutHold(
  state: ContainmentRecord | undefined,
  lotId: string,
  reports: ReadonlyMap<string, LookBackReport>,
): string[] {
  const sources: string[] = [];
  for (const [source, report] of reports)
    if (flaggedLots(report).has(lotId) && !holdForSource(state, source))
      sources.push(source);
  return sources;
}

export type OtherHoldIssue =
  | "missing-from-report"
  | "stale"
  | "not-ready"
  | "unsigned"
  | "self-approved"
  | "fictional-holder"
  | "duplicate-source";

/**
 * Why a hold recorded for another failed Calibration on the lot cannot
 * support release, or undefined when it does. Same checks and order as the
 * release validator's secondary-hold loop.
 */
export function otherHoldIssue(
  cause: RecordedHold,
  lotId: string,
  report: LookBackReport | undefined,
  revision: string,
  duplicateSource = false,
): OtherHoldIssue | undefined {
  if (!report?.lots.some(({ lot }) => lot === lotId))
    return "missing-from-report";
  if (!matchesHoldEvidence(cause, cause.calibrationIssueId, { report, revision }))
    return "stale";
  if (!cause.ready) return "not-ready";
  if (!cause.signer) return "unsigned";
  if (cause.by === cause.signer) return "self-approved";
  if (cause.by === FIXTURE_HOLDER) return "fictional-holder";
  if (duplicateSource) return "duplicate-source";
  return undefined;
}

const hasLotHoldMarker = (issue: JiraIssue) =>
  issue.fields.labels.includes(HELD_LABEL) ||
  Object.hasOwn(issue.properties ?? {}, "asfound-containment");

const ORPHAN_HOLD = "This lot has an unresolved Jira hold. Reconcile its existing marker before placing another hold.";

export function holdMarkerMatches(
  state: ContainmentRecord,
  issue: JiraIssue,
  snapshot: LabSnapshot,
) {
  const key = snapshot.records.find(({ issueId, record }) =>
    issueId === state.hold?.calibrationIssueId && record.kind === "calibration",
  )?.issueKey;
  return !!state.hold && !!key && issue.fields.labels.includes(HELD_LABEL) &&
    canonical(issue.properties?.["asfound-containment"]) === canonical(mirror(state, evidenceLinkOf(key)));
}

function noticeProperty(state: ContainmentRecord, notice: NoticeIdentity) {
  return {
    version: 1,
    draft: true,
    lotId: state.lotId,
    lotIssueId: state.lotIssueId,
    calibrationIssueId: notice.calibrationIssueId,
    hash: notice.hash,
    revision: notice.revision,
  };
}

function matchesNoticeIssue(
  issue: JiraIssue,
  state: ContainmentRecord,
  notice: NoticeReference,
  projectId: string,
): boolean {
  return (
    issue.id === notice.issueId &&
    issue.fields.project?.id === projectId &&
    Array.isArray(issue.fields.labels) &&
    issue.fields.labels.includes(notice.label) &&
    issue.fields.labels.includes(SAMPLE_LABEL) &&
    canonical(issue.properties?.["asfound-notice"]) ===
      canonical(noticeProperty(state, notice))
  );
}

function withdrawalEvidence({ original, superseding }: NoticeWithdrawal) {
  return { version: 1, original, superseding };
}

function matchesWithdrawalProperty(issue: JiraIssue, entry: StoredWithdrawal) {
  return canonical(issue.properties?.["asfound-notice-withdrawal"]) === canonical(withdrawalEvidence(entry));
}

function matchesWithdrawal(issue: JiraIssue, state: ContainmentRecord, entry: StoredWithdrawal, projectId: string) {
  return matchesNoticeIssue(issue, state, { ...entry.original, issueId: entry.issueId, label: entry.label }, projectId) &&
    issue.fields.labels.includes(WITHDRAWN_NOTICE_LABEL) && matchesWithdrawalProperty(issue, entry);
}

function withdrawalReconciliation(issue: JiraIssue, entry: StoredWithdrawal) {
  return !issue.fields.labels.includes(WITHDRAWN_NOTICE_LABEL) &&
    !issue.fields.labels.includes(SUPERSEDED_NOTICE_LABEL) && matchesWithdrawalProperty(issue, entry)
    ? `Open the draft in Jira, restore its ${WITHDRAWN_NOTICE_LABEL} label, then refresh Look-back.`
    : UNVERIFIED_WITHDRAWAL;
}

function latestNoticeWithdrawal(state: ContainmentRecord, notice: NoticeDraft) {
  return state.withdrawals?.find(({ issueId, label, original }) =>
    issueId === notice.issueId && label === notice.label &&
    original.calibrationIssueId === notice.calibrationIssueId &&
    original.hash === notice.hash && original.revision === notice.revision);
}

async function pendingNoticeMatches(state: ContainmentRecord, notice: NoticeDraft, jira: Jira, projectId: string) {
  if (!notice.issueId) return notice.pending === true;
  try {
    const issue = await jira.issue(notice.issueId);
    return matchesNoticeIssue(issue, state, { ...notice, issueId: notice.issueId }, projectId) &&
      !issue.fields.labels.includes(SUPERSEDED_NOTICE_LABEL) && !issue.fields.labels.includes(WITHDRAWN_NOTICE_LABEL);
  } catch (error: unknown) {
    if (error instanceof JiraError && [403, 404].includes(error.status)) return false;
    throw error;
  }
}

/** Proves notice review complete without projecting the draft into a different lot's panel. */
export async function noticeReviewResolved(
  state: ContainmentRecord | undefined,
  calibrationIssueId: string,
  projectId: string,
  readIssue: (id: string) => Promise<JiraIssue>,
): Promise<boolean> {
  const notice = state?.notice;
  if (!state || !notice) return !state?.withdrawals?.length;
  if (notice.calibrationIssueId !== calibrationIssueId) return false;
  if (!notice.ready) return !notice.pending && !notice.issueId && !state.withdrawals?.length;
  const withdrawal = latestNoticeWithdrawal(state, notice);
  if (!withdrawal) return false;
  try {
    return matchesWithdrawal(await readIssue(withdrawal.issueId), state, withdrawal, projectId);
  } catch (error: unknown) {
    if (error instanceof EvidenceUnavailable) return false;
    throw error;
  }
}

/**
 * Where a lot stands at the release gate for the evidence on screen.
 * `clear`: not flagged, no hold. `no-hold`: flagged, release refused until a
 * hold is placed and approved. `awaiting-approval`: a current hold needs a
 * different person. `approved`: current approval recorded. `stale`: the hold
 * is for other evidence. `repair`: the hold write or its Jira marker is
 * incomplete.
 */
export type GateStatus =
  | "clear"
  | "no-hold"
  | "awaiting-approval"
  | "approved"
  | "stale"
  | "repair";

export interface LotContainmentView {
  lotId: string;
  held: boolean;
  approved: boolean;
  maySign: boolean;
  gate?: GateStatus;
  /** Whether the verified Jira lot is in a release status. Omitted when unobserved. */
  released?: boolean;
  /** The saved hold covers older evidence, independently of a damaged Jira hold marker. */
  evidenceStale?: true;
  /** A completed second-person signature is recorded on this hold generation. */
  priorApproval?: true;
  /** The lot's Jira hold marker no longer matches its recorded hold. */
  markerMismatch?: true;
  /** Why Approve is unavailable, when it is. */
  reason?: string;
  /** The hold was placed by the fictional fixture technician. */
  fictionalHolder?: boolean;
  hash?: string;
  generation?: string;
  noticeIssueId?: string;
  noticeIssueKey?: string;
  /** The latest draft has no exposed issue or confirmed withdrawal. */
  noticeUnresolved?: "interrupted" | "unknown";
  obsoleteNotice?: { issueId: string; issueKey: string; mayWithdraw: boolean; withdrawalReason?: string; resumeRevision?: string };
  withdrawals?: NoticeWithdrawal[];
}

export interface OnsetEffect {
  reviewBefore: number | null;
  reviewAfter: number;
  customersBefore: string[];
  customersAfter: string[];
  heldBefore: string[];
  heldAfter: string[];
}

/** The onset of one failed calibration as the panel shows it. */
export interface OnsetView {
  pending?: true;
  proposal?: {
    generation: string;
    date: string;
    issueKey: string;
    summary: string;
    rationale?: string;
    restore?: true;
    /** The sample's fictional technician proposed it (a fixture, not a person). */
    fictionalProposer: boolean;
    /** The caller proposed it, so a different person must approve it. */
    proposedByYou: boolean;
    maySign: boolean;
    /** Why Approve is unavailable, when it is. */
    reason?: string;
    effect: OnsetEffect;
  };
}

export interface ContainmentView {
  holds: LotContainmentView[];
  historicalNoticeLots?: string[];
  onset?: OnsetView;
  /** Saved reading corrections for this failed calibration, oldest first (newest 50 kept). */
  corrections?: CorrectionView[];
  /** Earlier corrections no longer stored once more than the newest 50 were kept. */
  correctionsTruncated?: number;
}

/** Said for a hidden, unlinked, undated or absent ticket alike. */
export const ONSET_UNAVAILABLE =
  "That ticket is not available as an onset source for this calibration.";

async function visibleTo(
  access: EvidenceAccess | undefined,
  issueId: string,
): Promise<boolean> {
  if (!access) return true;
  try {
    await access.readIssue(issueId);
    return true;
  } catch (error: unknown) {
    if (
      error instanceof EvidenceUnavailable ||
      (error instanceof JiraError && [403, 404].includes(error.status))
    )
      return false;
    throw error;
  }
}

/** The ticket behind a saved onset must be readable by the caller. */
async function verifyOnsetTicket(
  access: EvidenceAccess | undefined,
  snapshot: LabSnapshot,
) {
  if (!access) return;
  for (const entry of snapshot.lab.calibrations) {
    const saved = (entry as OnsetCalibration).savedOnset;
    if (saved) await access.readIssue(saved.issueId);
  }
}

function failureOf(snapshot: PanelSnapshot, calibrationIssueId: string) {
  const failure = snapshot.failures.find(
    (entry) => entry.issueId === calibrationIssueId,
  );
  const calibration = failure
    ? snapshot.lab.calibrations.find((entry) => entry.id === failure.id)
    : undefined;
  return failure && calibration ? { failure, calibration } : undefined;
}

function onsetEffect(
  snapshot: PanelSnapshot,
  calibrationIssueId: string,
  date: string | undefined,
): OnsetEffect {
  const report = snapshot.report;
  const { calibration } = failureOf(snapshot, calibrationIssueId)!;
  const after = reportForCalibration(
    snapshot.lab,
    calibration,
    snapshot.settings.policy,
    { pinnedOnset: date },
  );
  const customers = (value: LookBackReport) =>
    value.customers.map((entry) => entry.customer);
  return {
    reviewBefore: report ? report.results.filter(flagged).length : null,
    reviewAfter: after.results.filter(flagged).length,
    customersBefore: report ? customers(report) : [],
    customersAfter: customers(after),
    heldBefore: report ? [...report.held] : [],
    heldAfter: [...after.held],
  };
}

async function historicalNotice(
  snapshot: PanelSnapshot,
  calibrationIssueId: string,
  lotId: string,
  notice: NoticeDraft | undefined,
  originalRun?: OriginalNoticeRun,
) {
  if (notice?.calibrationIssueId !== calibrationIssueId || (!notice.pending && !notice.issueId))
    return undefined;
  const customer = !notice.ready && snapshot.report && !matchesEvidence(notice, calibrationIssueId, snapshot)
    ? await noticeCustomer(notice, lotId, originalRun)
    : undefined;
  const shipmentCleared = typeof customer === "string" && snapshot.report !== null &&
    !flagsShipment(snapshot.report, lotId, customer);
  if (!snapshot.report?.lots.some((lot) => lot.lot === lotId) || shipmentCleared)
    return { notice, shipmentCleared };
}

type Store = Pick<
  Database,
  | "getSettings"
  | "getSampleOperation"
  | "isResetting"
  | "listRecords"
  | "getContainment"
  | "putContainment"
  | "acquireLease"
  | "releaseLease"
  | "releaseLeaseAndCheckOwner"
  | "queueReleaseGuard"
  | "listReleaseGuards"
  | "completeReleaseGuard"
> & Partial<Pick<Database, "getRun" | "getCaseReviewTarget" | "getImportedCase" | "hasNativeLot" | "hasCaseReviewHistory" | "hasUnresolvedCaseReview" | "forgetReleaseSweepDecision" | "reconcileReleaseWork">>;
type Authorize = (
  issueId: string,
  action: "edit" | "transition" | "link",
) => Promise<void>;
type EvidenceAccess = {
  verifySnapshot(snapshot: LabSnapshot): Promise<void>;
  verifyMappedSnapshot?(snapshot: LabSnapshot): Promise<void>;
  readIssue(id: string): Promise<JiraIssue>;
};

async function verifyDecisionSources(
  access: EvidenceAccess | undefined,
  state: ContainmentRecord | undefined,
  currentSource: string,
) {
  if (!access || !state) return;
  const sources = new Set([
    state.hold?.calibrationIssueId,
    state.notice?.calibrationIssueId,
    state.notice?.supersedes?.calibrationIssueId,
    ...(state.additionalHolds ?? []).map(({ calibrationIssueId }) => calibrationIssueId),
  ]);
  for (const id of sources)
    if (id && id !== currentSource) await access.readIssue(id);
}

const NOTICE_BRIEF_SHORTENED =
  "Note: the investigation brief was shortened to fit Jira's size limit.";

function noticeIds(rows: readonly MeasurementResult[]): string {
  return rows.map(({ measurementId }) => measurementId).join(", ");
}

type NoticeBriefDetail = "ids" | "list" | "summary" | "plain" | "counts" | "prompt";

/**
 * The brief's lines at a given detail. "list" names at most `listed` of the
 * measurements needing attention, failures first, and says how many more there are.
 */
function noticeBriefLines(
  report: LookBackReport,
  rows: readonly MeasurementResult[],
  unit: string,
  detail: NoticeBriefDetail,
  shortened: boolean,
  listed = Infinity,
): string[] {
  const attention = rows.filter(flagged);
  const fails = attention.filter(({ overall }) => overall === "now fails");
  const indeterminate = attention.filter(
    ({ overall }) => overall === "indeterminate",
  );
  const worse = attention.filter(
    ({ overall }) => overall === "not accepted at release",
  );
  const prompt =
    `Investigation brief: calibration of ${report.failure.instrumentId} failed at ${report.failure.at}; ` +
    `the as-found deviation was ${report.failure.asFound} ${unit} (U ${report.failure.asFoundU} ${unit}, k ${report.failure.k ?? 2}). ` +
    "Measurements in this lot exposed to it were reassessed on the current evidence.";
  if (detail === "prompt")
    return [prompt, ...(shortened ? [NOTICE_BRIEF_SHORTENED] : [])];
  const counts = [
    `now fails: ${fails.length}`,
    `indeterminate: ${indeterminate.length}`,
    ...(worse.length
      ? [`already not accepted at release and made worse: ${worse.length}`]
      : []),
  ];
  const countLine =
    attention.length === 0
      ? `Measurements needing attention in this lot: 0 of ${rows.length}; no measurement now fails or is now indeterminate.`
      : `Measurements needing attention in this lot: ${attention.length} of ${rows.length} (${counts.join("; ")}).`;
  const listedFails = fails.slice(0, listed);
  const listedIndeterminate = indeterminate.slice(0, Math.max(0, listed - fails.length));
  const listedWorse = worse.slice(
    0,
    Math.max(0, listed - fails.length - indeterminate.length),
  );
  const unlisted =
    attention.length -
    listedFails.length -
    listedIndeterminate.length -
    listedWorse.length;
  const clauses = [
    ...(listedFails.length
      ? [`${noticeIds(listedFails)} ${listedFails.length === 1 ? "now fails" : "now fail"}`]
      : []),
    ...(listedIndeterminate.length
      ? [`${noticeIds(listedIndeterminate)} ${listedIndeterminate.length === 1 ? "is" : "are"} now indeterminate`]
      : []),
    ...(listedWorse.length
      ? [`${noticeIds(listedWorse)} ${listedWorse.length === 1 ? "was" : "were"} already not accepted at release and the fault made the result worse`]
      : []),
    ...(unlisted
      ? [`${unlisted} more ${unlisted === 1 ? "measurement needs" : "measurements need"} attention and ${unlisted === 1 ? "is" : "are"} listed in Look-back`]
      : []),
  ];
  if (detail === "list")
    return [
      countLine,
      ...(attention.length ? [`${clauses.join("; ")}.`] : []),
      NOTICE_BRIEF_SHORTENED,
    ];
  const lines = [prompt, countLine];
  if (attention.length > 0) {
    if (detail === "ids") {
      lines.push(`${clauses.join("; ")}.`);
    } else if (detail === "summary") {
      lines.push("Measurement IDs and arithmetic are in the evidence lines below.");
    }
    const shipped = attention.filter(({ shipped }) => shipped).length;
    if (detail !== "counts") {
      lines.push(
        `Shipment status of the measurements needing attention: ${shipped} recorded as shipped, ${attention.length - shipped} recorded as not shipped.`,
      );
    }
  }
  if (detail === "ids" || detail === "summary") {
    lines.push(
      "Before deciding disposition, establish whether the failed calibration's error reached each measurement needing attention, how each corrected result compares with its acceptance limits, and which affected measurements were shipped. A qualified person decides disposition.",
    );
  }
  if (shortened) lines.push(NOTICE_BRIEF_SHORTENED);
  return lines;
}

function noticeBriefCandidates(
  report: LookBackReport,
  rows: readonly MeasurementResult[],
  unit: string,
): string[][] {
  return [
    noticeBriefLines(report, rows, unit, "ids", false),
    noticeBriefLines(report, rows, unit, "summary", true),
    noticeBriefLines(report, rows, unit, "plain", true),
    noticeBriefLines(report, rows, unit, "counts", true),
    noticeBriefLines(report, rows, unit, "prompt", true),
    [NOTICE_BRIEF_SHORTENED],
    [],
  ];
}

const noticeTextSize = (text: string) =>
  JSON.stringify(commentBody(text)).length;

/** `unit` is the failed reference or instrument's unit, which the report does not carry. */
export function draftNoticeText(
  report: LookBackReport,
  lotId: string,
  evidenceLink: string,
  unit: string,
): string {
  const lot = report.lots.find((entry) => entry.lot === lotId);
  const rows = report.results.filter((entry) => entry.lot === lotId);
  if (!lot || !rows.length)
    throw appError(APP_ERROR_CODE, "This lot is not in the current engine evidence.");
  const header = [
    "DRAFT CUSTOMER NOTICE: human review and sending required.",
    "Computed evidence; disposition by a qualified person.",
    `Customer: ${REDACTED_CUSTOMER}. Lot: ${lot.lot}.`,
  ];
  const opening = [
    `Policy: ${report.policy}. Lot verdict: ${lot.verdict}. Measurements: ${lot.measurements}.`,
    `Failed reference or instrument: ${report.failure.instrumentId}. Failure at ${report.failure.at}. As-found ${report.failure.asFound} ${unit}, U ${report.failure.asFoundU} ${unit}, k ${report.failure.k ?? 2}.`,
  ];
  const evidence = [
    ...rows.map((row) => {
      const model = row.models[report.policy];
      const approximate = model.arithmetic === "approximate" ? "≈" : "";
      const corrected = approximate
        ? model.corrected.map(String)
        : [
            decimalSumText(row.value, -model.bias[1]),
            decimalSumText(row.value, -model.bias[0]),
          ];
      return `${row.measurementId}: ${row.value} ${row.unit}; limits [${row.lower}, ${row.upper}]; original U ${row.U}, k ${row.k}; rule ${row.decisionRule.kind}${row.decisionRule.kind === "guarded" ? `, guard band ${row.decisionRule.guardBand}` : ""}; correction ${approximate}[${-model.bias[1]}, ${-model.bias[0]}]; corrected ${approximate}[${corrected.join(", ")}]; U′ [${model.U.join(", ")}]; interval [${model.interval.join(", ")}]; ${model.verdict}; ${row.overall}.`;
    }),
    ...jiraEvidenceAssumptions(report),
  ];
  const closing = [
    `Evidence: ${evidenceLink}. Look-back ${report.hash}.`,
    "Review the evidence and agree disposition before sending this draft to the customer.",
  ];
  for (const brief of noticeBriefCandidates(report, rows, unit)) {
    const text = [...header, ...brief, ...opening, ...evidence, ...closing].join(
      "\n",
    );
    if (noticeTextSize(text) <= JIRA_COMMENT_LIMIT) return text;
  }
  // The arithmetic alone exceeds Jira's size limit. Keep the identity header,
  // a brief that names the measurements needing attention (all of them if it
  // fits, else as many as fit, failures first), the policy and failure lines
  // and the closing evidence reference, and omit later evidence lines until
  // the draft fits.
  const shortened = (brief: readonly string[], kept: number) => {
    const omitted = evidence.length - kept;
    return [
      ...header,
      ...brief,
      ...opening,
      ...evidence.slice(0, kept),
      ...(omitted > 0
        ? [
            `Draft shortened to fit Jira's size limit: ${omitted} later evidence ${omitted === 1 ? "line was" : "lines were"} omitted.`,
          ]
        : []),
      ...closing,
    ].join("\n");
  };
  const fits = (brief: readonly string[], kept: number) =>
    noticeTextSize(shortened(brief, kept)) <= JIRA_COMMENT_LIMIT;
  let brief = noticeBriefLines(report, rows, unit, "ids", false);
  if (!fits(brief, 0)) {
    brief = [];
    let low = 1;
    let high = rows.filter(flagged).length;
    while (low <= high) {
      const listed = Math.floor((low + high) / 2);
      const candidate = noticeBriefLines(report, rows, unit, "list", true, listed);
      if (fits(candidate, 0)) {
        brief = candidate;
        low = listed + 1;
      } else high = listed - 1;
    }
  }
  let low = 0;
  let high = evidence.length;
  let fitted: string | undefined;
  while (low <= high) {
    const kept = Math.floor((low + high) / 2);
    const text = shortened(brief, kept);
    if (noticeTextSize(text) <= JIRA_COMMENT_LIMIT) {
      fitted = text;
      low = kept + 1;
    } else high = kept - 1;
  }
  if (fitted !== undefined) return fitted;
  for (const text of [[...header, ...closing].join("\n"), header.join("\n")])
    if (noticeTextSize(text) <= JIRA_COMMENT_LIMIT) return text;
  return header.join("\n");
}

export function mirror(state: ContainmentRecord, evidenceLink: string) {
  const hold = state.hold!;
  if (hold.privateEvidence)
    return { version: 2, held: true, generation: hold.generation };
  return {
    version: 1,
    held: true,
    lotId: state.lotId,
    calibrationIssueId: hold.calibrationIssueId,
    hash: hold.hash,
    revision: hold.revision,
    generation: hold.generation,
    evidenceLink,
  };
}

export function matchesLotIssue(
  issue: JiraIssue,
  projectId: string,
  lotId: string,
) {
  const record = parseRecord(issue.properties?.asfound);
  return (
    issue.fields.project.id === projectId &&
    issue.fields.labels.includes(SAMPLE_LABEL) &&
    record.kind === "lot" &&
    record.data.id === lotId
  );
}

export function matchesFixtureCalibration(
  issue: JiraIssue,
  projectId: string,
  calibrationIssueId: string,
): boolean {
  return issue.id === calibrationIssueId &&
    issue.fields.project.id === projectId &&
    issue.fields.labels.includes(SAMPLE_LABEL);
}

async function view(
  state: ContainmentRecord | undefined,
  lotId: string,
  calibrationIssueId: string,
  snapshot: PanelSnapshot,
  jira: Jira,
  actor?: string,
  access?: EvidenceAccess,
  originalRun?: OriginalNoticeRun,
): Promise<LotContainmentView> {
  const hold = holdForSource(state, calibrationIssueId);
  const current = matchesHoldEvidence(hold, calibrationIssueId, snapshot);
  const value: LotContainmentView = {
    lotId,
    held: !!hold,
    approved: !!(
      hold?.ready &&
      hold.signer &&
      hold.by !== hold.signer &&
      current
    ),
    maySign: !!(
      actor &&
      hold &&
      hold.by !== actor &&
      current &&
      ((hold.ready && !hold.signer) || (!hold.ready && hold.signer === actor))
    ),
    ...(hold ? { hash: hold.hash, generation: hold.generation } : {}),
  };
  if (hold && !current) value.evidenceStale = true;
  if (hold && holdApprovalRecorded(hold)) value.priorApproval = true;
  const flaggedNow = !!snapshot.report && flaggedLots(snapshot.report).has(lotId);
  if (!hold) value.gate = flaggedNow ? "no-hold" : "clear";
  else {
    value.fictionalHolder = hold.by === FIXTURE_HOLDER;
    if (value.approved) value.gate = "approved";
    else if (!current) {
      value.gate = "stale";
      value.reason = `${calculationUpgradeReason(hold)}The evidence changed after this hold was placed. Use Repair hold to place a new hold on the current evidence.`;
    } else if (!hold.ready && !hold.signer) {
      value.gate = "repair";
      value.reason =
        "The hold write was interrupted. Use Repair hold.";
    } else {
      value.gate = "awaiting-approval";
      if (!value.maySign)
        value.reason = !actor
          ? "Approval needs a signed-in person."
          : !hold.ready
            ? "Another person started approving this hold and must finish that interrupted approval."
            : hold.by === actor
              ? "You placed this hold, so a different person must approve it."
              : "This hold already has second-person approval from someone else.";
    }
  }
  const notice = state?.notice?.calibrationIssueId === calibrationIssueId ? state.notice : undefined;
  const latestWithdrawal = state && notice?.ready ? latestNoticeWithdrawal(state, notice) : undefined;
  const withdrawals = (await Promise.all(
    (state?.withdrawals ?? []).map(async (entry) => {
      if (entry.original.calibrationIssueId !== calibrationIssueId || !(await visibleTo(access, entry.issueId)))
        return undefined;
      if (!entry.ready || entry === latestWithdrawal) {
        try {
          if (!matchesWithdrawal(await jira.issue(entry.issueId), state!, entry, snapshot.settings.projectId))
            return undefined;
        } catch (error: unknown) {
          if (error instanceof JiraError && error.status === 404) return undefined;
          throw error;
        }
      }
      const { label: _label, ready: _ready, ...receipt } = entry;
      return receipt;
    }),
  )).filter((entry) => entry !== undefined);
  if (withdrawals.length) value.withdrawals = withdrawals;
  if (!state || !notice) {
    if (withdrawals.length) value.noticeUnresolved = "unknown";
    return value;
  }
  if (!notice.ready) {
    if (notice.pending || notice.issueId) {
      const recoverable = (!notice.issueId || await visibleTo(access, notice.issueId)) &&
        await pendingNoticeMatches(state, notice, jira, snapshot.settings.projectId);
      value.noticeUnresolved = recoverable ? "interrupted" : "unknown";
    } else if (withdrawals.length) value.noticeUnresolved = "unknown";
    return value;
  }
  if (latestWithdrawal && withdrawals.some(({ issueId }) => issueId === latestWithdrawal.issueId))
    return value;
  value.noticeUnresolved = "unknown";
  if (!notice.issueId || !(await visibleTo(access, notice.issueId))) return value;
  const pending = state.withdrawals?.find(({ issueId }) => issueId === notice.issueId);
  const active = !pending && matchesEvidence(notice, calibrationIssueId, snapshot);
  try {
    const issue = await jira.issue(notice.issueId);
    if (
      matchesNoticeIssue(
        issue,
        state,
        { ...notice, issueId: notice.issueId },
        snapshot.settings.projectId,
      ) && !issue.fields.labels.includes(SUPERSEDED_NOTICE_LABEL)
    ) {
      if (pending?.ready) {
        value.obsoleteNotice = {
          issueId: issue.id,
          issueKey: issue.key,
          mayWithdraw: false,
          withdrawalReason: pending === latestWithdrawal
            ? withdrawalReconciliation(issue, pending)
            : UNVERIFIED_WITHDRAWAL,
        };
      } else if (active && !issue.fields.labels.includes(WITHDRAWN_NOTICE_LABEL)) {
        delete value.noticeUnresolved;
        value.noticeIssueId = issue.id;
        value.noticeIssueKey = issue.key;
      } else if (snapshot.report && !active) {
        const marked = issue.fields.labels.includes(WITHDRAWN_NOTICE_LABEL);
        const stale = !marked && pending && !matchesEvidence(pending.superseding, calibrationIssueId, snapshot);
        const customer = pending?.customer ?? await noticeCustomer(notice, lotId, originalRun);
        const shipmentCleared = typeof customer === "string" && !flagsShipment(snapshot.report, lotId, customer);
        delete value.noticeUnresolved;
        value.obsoleteNotice = {
          issueId: issue.id,
          issueKey: issue.key,
          mayWithdraw: marked
            ? pending !== undefined
            : !stale && shipmentCleared,
          ...(stale && shipmentCleared ? { resumeRevision: pending.superseding.revision } : {}),
          ...(stale && shipmentCleared ? { withdrawalReason: STALE_WITHDRAWAL }
            : !marked && customer === undefined ? { withdrawalReason: UNVERIFIED_NOTICE_ASSOCIATION } : {}),
        };
      }
    }
  } catch (error: unknown) {
    if (!(error instanceof JiraError && error.status === 404)) throw error;
  }
  return value;
}

type CorrectionStore = Pick<Store, "getContainment" | "putContainment">;

function correctionActorKind(account: string): CorrectionActorKind {
  if (account === FIXTURE_HOLDER) return "fictional";
  if (account === "asfound-erased-holder") return "erased";
  return "account";
}

/**
 * Saved corrections for one failed calibration, with notices derived from the
 * lot containment records: a draft withdrawn after this correction's evidence
 * (its superseding hash and revision) or a draft made for the corrected
 * evidence. Reads storage only; callers have already filtered visibility.
 * Account ids stay in storage: each stale approval carries actor kinds, and
 * approvals on lots without a lot view are omitted.
 */
async function correctionViews(
  db: Pick<Store, "getContainment">,
  site: string,
  calibrationIssueId: string,
  snapshot: PanelSnapshot,
  holds: LotContainmentView[],
  states: ReadonlyMap<string, ContainmentRecord>,
): Promise<{ corrections: CorrectionView[]; truncated?: number }> {
  if (!snapshot.report) return { corrections: [] };
  const saved = await db.getContainment(site, correctionKey(calibrationIssueId));
  const records = saved?.corrections;
  const truncated = saved?.correctionsTruncated ?? 0;
  if (!records?.length)
    return { corrections: [], ...(truncated ? { truncated } : {}) };
  const visibleLots = new Set(holds.map((hold) => hold.lotId));
  const withdrawn = holds.flatMap((hold) =>
    (hold.withdrawals ?? []).flatMap((entry) =>
      entry.original.calibrationIssueId === calibrationIssueId
        ? [{ lotId: hold.lotId, ...entry }]
        : [],
    ),
  );
  const corrections = records.map(({ staleApprovals, ...record }) => ({
    ...record,
    staleApprovals: staleApprovals
      .filter((approval) => visibleLots.has(approval.lotId))
      .map(({ lotIssueId: _lotIssueId, heldBy, approvedBy, ...approval }) => ({
        ...approval,
        holder: correctionActorKind(heldBy),
        approver: correctionActorKind(approvedBy),
      })),
    notices: {
      drafted: [...states].flatMap(([lotId, state]) => {
        const notice = state.notice;
        if (
          !notice?.issueId ||
          notice.calibrationIssueId !== calibrationIssueId ||
          notice.hash !== record.after.hash ||
          notice.revision !== record.after.revision
        )
          return [];
        const hold = holds.find((entry) => entry.lotId === lotId);
        const issueKey =
          hold?.noticeIssueId === notice.issueId
            ? hold.noticeIssueKey
            : hold?.obsoleteNotice?.issueId === notice.issueId
              ? hold.obsoleteNotice.issueKey
              : hold?.withdrawals?.find((entry) => entry.issueId === notice.issueId)
                  ?.issueKey;
        if (!issueKey) return [];
        // A withdrawn draft is history, not a draft on the corrected evidence.
        if (
          hold?.withdrawals?.some((entry) => entry.issueId === notice.issueId)
        )
          return [];
        const customer =
          notice.flaggedCustomer ??
          snapshot.report?.results.find((row) => row.lot === lotId)?.customer ??
          NO_CUSTOMER;
        return [{ lotId, issueKey, customer }];
      }),
      withdrawn: withdrawn
        .filter(
          (entry) =>
            entry.original.calibrationIssueId === calibrationIssueId &&
            entry.superseding.hash === record.after.hash &&
            entry.superseding.revision === record.after.revision,
        )
        .map(({ lotId, issueKey, customer, original, superseding }) => ({
          lotId,
          issueKey,
          customer,
          original,
          superseding,
        })),
    },
  }));
  return { corrections, ...(truncated ? { truncated } : {}) };
}

function errorSummary(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : typeof error;
}

/** Appends confirmed records per correction row, keeping the newest 50. */
async function writeCorrectionRecords(
  site: string,
  db: CorrectionStore,
  records: readonly CorrectionRecord[],
): Promise<void> {
  const byCalibration = new Map<string, CorrectionRecord[]>();
  for (const record of records) {
    const key = correctionKey(record.calibrationIssueId);
    const list = byCalibration.get(key);
    if (list) list.push(record);
    else byCalibration.set(key, [record]);
  }
  for (const [key, list] of byCalibration) {
    const state: ContainmentRecord = (await db.getContainment(site, key)) ?? {
      version: 1,
      lotId: "correction",
      lotIssueId: key,
    };
    const next = addCorrectionRecords(
      state.corrections ?? [],
      list,
      state.correctionsTruncated ?? 0,
    );
    if (!next.changed) continue;
    state.corrections = next.corrections;
    if (next.truncated) state.correctionsTruncated = next.truncated;
    await db.putContainment(site, state);
  }
}

/**
 * Confirms staged corrections whose save landed: either the snapshot is the
 * revision the save expected, or the measurements the save wrote are stored.
 * Unlanded staged records are dropped. Callers hold the sample lease.
 */
export async function reconcilePendingCorrections(
  site: string,
  db: CorrectionStore,
  snapshot: Pick<LabSnapshot, "revision" | "lab">,
): Promise<void> {
  const key = correctionOutboxKey();
  const outbox = await db.getContainment(site, key);
  const pending = outbox?.pendingCorrections;
  if (!outbox || !pending?.length) return;
  const readings = new Map(snapshot.lab.measurements.map((row) => [row.id, row]));
  const batches = new Map<string, PendingCorrection[]>();
  for (const job of pending) {
    const list = batches.get(job.batchId);
    if (list) list.push(job);
    else batches.set(job.batchId, [job]);
  }
  const landed: CorrectionRecord[] = [];
  for (const jobs of batches.values()) {
    // A rebuilt batch confirms only the records built at the current revision.
    const exact = jobs.filter((job) => job.afterRevision === snapshot.revision);
    if (exact.length) {
      landed.push(...exact.map((job) => job.record));
      continue;
    }
    for (const job of jobs) {
      const reached =
        job.landed.length > 0 &&
        job.landed.every((expected) => {
          const row = readings.get(expected.id);
          return row?.value === expected.value && row.at === expected.at;
        });
      if (reached) landed.push(job.record);
    }
  }
  await writeCorrectionRecords(site, db, landed);
  const cleared: ContainmentRecord = { ...outbox };
  delete cleared.pendingCorrections;
  await db.putContainment(site, cleared);
}

/** Stages corrections on the outbox row before the measurement write. */
export async function enqueuePendingCorrections(
  site: string,
  db: CorrectionStore,
  batchId: string,
  jobs: readonly CorrectionJob[],
): Promise<void> {
  if (!jobs.length) return;
  const key = correctionOutboxKey();
  const outbox: ContainmentRecord = (await db.getContainment(site, key)) ?? {
    version: 1,
    lotId: "correction-outbox",
    lotIssueId: key,
  };
  await db.putContainment(site, {
    ...outbox,
    pendingCorrections: [
      ...(outbox.pendingCorrections ?? []),
      ...jobs.map((job) => ({ batchId, ...job })),
    ],
  });
}

/**
 * Rewrites a save's staged corrections after validation recomputed during the
 * write, so a failed confirmation or a later reconcile stores only the record
 * built from the confirmed snapshot.
 */
export async function replacePendingCorrections(
  site: string,
  db: CorrectionStore,
  batchId: string,
  jobs: readonly CorrectionJob[],
): Promise<void> {
  const key = correctionOutboxKey();
  const outbox = await db.getContainment(site, key);
  const pending = outbox?.pendingCorrections ?? [];
  const hasBatch = pending.some((job) => job.batchId === batchId);
  if (!jobs.length && (!outbox || !hasBatch)) return;
  const remaining = pending.filter((job) => job.batchId !== batchId);
  const next: ContainmentRecord = outbox
    ? { ...outbox }
    : { version: 1, lotId: "correction-outbox", lotIssueId: key };
  const staged = [...remaining, ...jobs.map((job) => ({ batchId, ...job }))];
  if (staged.length) next.pendingCorrections = staged;
  else delete next.pendingCorrections;
  await db.putContainment(site, next);
}

/**
 * Confirms a save's corrections: appends the authoritative records, then
 * drops the save's staged records from the outbox. A failed append leaves the
 * outbox intact for reconcile; a repeated append skips records already stored.
 */
export async function completePendingCorrections(
  site: string,
  db: CorrectionStore,
  batchId: string,
  jobs: readonly CorrectionJob[],
): Promise<void> {
  const key = correctionOutboxKey();
  const outbox = await db.getContainment(site, key);
  await writeCorrectionRecords(
    site,
    db,
    jobs.map((job) => job.record),
  );
  const pending = outbox?.pendingCorrections;
  if (!outbox || !pending?.length) return;
  const remaining = pending.filter((job) => job.batchId !== batchId);
  if (remaining.length === pending.length) return;
  const next: ContainmentRecord = { ...outbox };
  if (remaining.length) next.pendingCorrections = remaining;
  else delete next.pendingCorrections;
  await db.putContainment(site, next);
}

export class ContainmentService {
  constructor(
    private readonly db: Store,
    private readonly jira: Jira,
    private readonly lab: Pick<LabService, "panelUnderLease"> &
      Partial<Pick<LabService, "onsetSource">>,
    private readonly releaseIntake: Pick<
      Store,
      "getSettings" | "listRecords" | "getContainment" | "queueReleaseGuard"
    > = db,
    private readonly leaseWaitMs = LEASE_WAIT_MS,
  ) {}

  private async locked<T>(
    site: string,
    action: () => Promise<T>,
    ttlSeconds = 300,
    waitMs = this.leaseWaitMs,
  ): Promise<T> {
    const owner = randomUUID();
    if (!(await acquireSampleLease(this.db, site, owner, ttlSeconds, waitMs)))
      throw appError(APP_ERROR_CODE,
        "Lab setup or another operation is running; retry shortly.",
      );
    try {
      return await action();
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  private async current(
    site: string,
    calibrationIssueId: string,
    lotId?: string,
    expectedHash?: string,
    allowUnaffectedLot = false,
    expectedRevision?: string,
    access?: EvidenceAccess,
  ) {
    const snapshot = await this.lab.panelUnderLease(site, calibrationIssueId);
    // The caller's Jira access comes first; evidence identity is checked after.
    await access?.verifySnapshot(snapshot);
    await verifyOnsetTicket(access, snapshot);
    if (!snapshot.report) throw new NoCurrentFailure(snapshot);
    if (expectedHash !== undefined && expectedRevision !== undefined) {
      const displayed = {
        calibrationIssueId,
        hash: expectedHash,
        revision: expectedRevision,
      };
      if (!matchesEvidence(displayed, calibrationIssueId, snapshot))
        throw appError(APP_ERROR_CODE,
          `Refresh the Look-back panel. ${changedEvidence(displayed, calibrationIssueId, snapshot)}`,
        );
    }
    if (expectedHash !== undefined && expectedHash !== snapshot.report.hash)
      throw appError(APP_ERROR_CODE, "The evidence changed. Reload before continuing.");
    if (
      lotId !== undefined &&
      !allowUnaffectedLot &&
      !snapshot.report.lots.some((lot) => lot.lot === lotId)
    )
      throw appError(APP_ERROR_CODE, "Choose a mapped lot from the current engine evidence.");
    const calibration = snapshot.records.find(
      (entry) => entry.issueId === calibrationIssueId,
    );
    if (!calibration?.issueKey)
      throw appError(APP_ERROR_CODE, "The calibration has no evidence work-item link.");
    const evidenceLink = evidenceLinkOf(calibration.issueKey);
    const issue =
      lotId === undefined ? undefined : await this.lotIssue(snapshot, lotId);
    return { snapshot, report: snapshot.report, issue, evidenceLink };
  }

  private async lotIssue(snapshot: PanelSnapshot, lotId: string) {
    const mapped = snapshot.records.find(
      (entry) => entry.record.kind === "lot" && entry.record.data.id === lotId,
    );
    if (!mapped?.issueId)
      throw appError(APP_ERROR_CODE, "Choose a mapped lot from the current engine evidence.");
    const issue = await this.jira.issue(mapped.issueId);
    if (!matchesLotIssue(issue, snapshot.settings.projectId, lotId))
      throw appError(APP_ERROR_CODE, "The lot work item no longer identifies this lab record.");
    return issue;
  }

  async snapshot(
    site: string,
    calibrationIssueId: string,
    actor?: string,
    displayedRevision?: string,
    access?: EvidenceAccess,
    started = Date.now(),
  ): Promise<ContainmentView> {
    return this.locked(site, async () => {
      const snapshot = access
        ? await this.onsetSnapshot(site, calibrationIssueId, access)
        : await this.lab.panelUnderLease(site, calibrationIssueId);
      if (
        displayedRevision !== undefined &&
        displayedRevision !== snapshot.revision
      )
        throw appError(APP_ERROR_CODE,
          "The Lab revision changed while loading containment. Refresh the Look-back panel.",
        );
      if (snapshot.onsetRecovery || snapshot.unavailableOnsetIds?.length)
        return {
          holds: [],
          onset: snapshot.onsetRecovery
            ? await this.onsetView(site, snapshot, calibrationIssueId, actor, access)
            : undefined,
        };
      const reconcilePending = reconcilePendingCorrections(site, this.db, snapshot)
        .catch((error: unknown) => {
          // A saved correction is secondary to showing the panel; the outbox keeps it.
          console.error(
            "Pending correction reconcile on panel load failed; the outbox keeps the record:",
            errorSummary(error),
          );
        });
      const states = new Map<string, ContainmentRecord>();
      const lotsPending = Promise.all(
        snapshot.lots.map(async (lot) => {
          const state = lot.issueId
            ? await this.db.getContainment(site, lot.issueId)
            : undefined;
          if (state) states.set(lot.id, state);
          await verifyDecisionSources(access, state, calibrationIssueId);
          const historical = await historicalNotice(
            snapshot,
            calibrationIssueId,
            lot.id,
            state?.notice,
            this.db.getRun?.bind(this.db, site),
          );
          const pendingHistorical = historical && !historical.notice.ready ? historical.notice : undefined;
          if (pendingHistorical?.issueId) await access?.readIssue(pendingHistorical.issueId);
          if (!snapshot.report) return {
            historicalLot: state && pendingHistorical &&
              await pendingNoticeMatches(state, pendingHistorical, this.jira, snapshot.settings.projectId)
              ? lot.id : undefined,
          };
          const value = await view(
            state,
            lot.id,
            calibrationIssueId,
            snapshot,
            this.jira,
            actor,
            access,
            this.db.getRun?.bind(this.db, site),
          );
          const historicalLot = pendingHistorical && value.noticeUnresolved === "interrupted" ? lot.id : undefined;
          const hold = holdForSource(state, calibrationIssueId);
          const observesStatus = !!state || (!!snapshot.report && (
            snapshot.report.held.includes(lot.id) ||
            snapshot.report.customers.some(({ lots }) => lots.includes(lot.id))
          ));
          if (observesStatus && lot.issueId) {
            const issue = await this.jira.issue(lot.issueId).catch((error: unknown) => {
              if (error instanceof JiraError && error.status === 404) return undefined;
              throw error;
            });
            if (!state || !hold) {
              if (issue && issue.id === lot.issueId) {
                const statusName = issue.fields.status.name ?? "";
                const released = isReleaseStatus(snapshot.settings, statusName, issue.fields.status.id);
                if (released || statusName.trim()) value.released = released;
              }
              return { value, historicalLot };
            }
            let validLot: boolean;
            try {
              validLot = !!issue && issue.id === lot.issueId &&
                state.lotIssueId === lot.issueId && state.lotId === lot.id &&
                matchesLotIssue(issue, snapshot.settings.projectId, lot.id);
            } catch {
              // A malformed Jira lot record cannot support approval.
              validLot = false;
            }
            if (!issue || !validLot) {
              value.approved = false;
              value.maySign = false;
              value.gate = "repair";
              value.reason = "The Jira lot work item no longer identifies this lab record. Check the lot work item before approving.";
              return { value, historicalLot };
            }
            const statusName = issue.fields.status.name ?? "";
            const released = isReleaseStatus(snapshot.settings, statusName, issue.fields.status.id);
            if (released || statusName.trim()) value.released = released;
            const matching = matchesHoldEvidence(hold, calibrationIssueId, snapshot);
            const labeled = issue.fields.labels.includes(HELD_LABEL);
            if (!holdMarkerMatches(state, issue, snapshot)) {
              value.approved = false;
              value.markerMismatch = true;
              if (!labeled || hold !== state.hold || !matching || hold.ready || !hold.signer || hold.signer === hold.by) {
                value.gate = "repair";
                value.maySign = false;
                value.reason = `${calculationUpgradeReason(hold)}The Jira held marker no longer matches the saved hold. Use Repair hold.`;
              }
            }
            const fixture = await this.keepsFixtureHolder(
              hold, issue, snapshot, lot.id, calibrationIssueId,
            );
            if (hold.by === FIXTURE_HOLDER && matching && !fixture) {
              value.approved = false;
              value.maySign = false;
              value.gate = "repair";
              value.reason = HUMAN_HOLD_REQUIRED;
            }
            if (value.gate === "stale" || value.gate === "repair") {
              if (fixture) {
                value.reason += " You can then approve the fictional sample technician's hold.";
              } else if (hold.by === FIXTURE_HOLDER || !matching) {
                value.reason += " A different person must approve the new hold.";
              } else if (!hold.signer) {
                value.reason += " A different person from the holder must approve it.";
              }
            }
            if (state.releaseCheck) {
              value.maySign = false;
              value.reason = UNCONFIRMED_RELEASE_CHECK;
            }
          }
          return { value, historicalLot };
        }),
      );
      const onsetPending = this.onsetView(
        site,
        snapshot,
        calibrationIssueId,
        actor,
        access,
      );
      reconcilePending.catch(() => {});
      lotsPending.catch(() => {});
      onsetPending.catch(() => {});
      await reconcilePending;
      const lots = await lotsPending;
      const historicalNoticeLots = lots.flatMap(({ historicalLot }) =>
        historicalLot ? [historicalLot] : [],
      );
      const onset = await onsetPending;
      const holds = lots.flatMap(({ value }) => (value ? [value] : []));
      const correctionView = await correctionViews(
        this.db,
        site,
        calibrationIssueId,
        snapshot,
        holds,
        states,
      );
      return {
        holds,
        ...(historicalNoticeLots.length ? { historicalNoticeLots } : {}),
        ...(onset ? { onset } : {}),
        ...(correctionView.corrections.length
          ? { corrections: correctionView.corrections }
          : {}),
        ...(correctionView.truncated
          ? { correctionsTruncated: correctionView.truncated }
          : {}),
      };
    }, 300, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  private async keepsFixtureHolder(
    hold: ContainmentRecord["hold"],
    lotIssue: JiraIssue,
    snapshot: PanelSnapshot,
    lotId: string,
    calibrationIssueId: string,
  ): Promise<boolean> {
    const { projectId } = snapshot.settings;
    if (
      hold?.by !== FIXTURE_HOLDER ||
      hold.calibrationIssueId !== calibrationIssueId ||
      lotId !== FIXTURE_HOLD_LOT ||
      !matchesLotIssue(lotIssue, projectId, lotId) ||
      !matchesFixtureEvidence(snapshot, calibrationIssueId)
    )
      return false;
    const calibration = await this.jira.issue(calibrationIssueId);
    return matchesFixtureCalibration(calibration, projectId, calibrationIssueId);
  }

  async hold(
    site: string,
    calibrationIssueId: string,
    lotId: string,
    expectedHash: string,
    actor: string,
    authorize?: Authorize,
    expectedRevision?: string,
    access?: EvidenceAccess,
    started = Date.now(),
  ): Promise<LotContainmentView> {
    return this.locked(site, async () => {
      const current = await this.current(
        site,
        calibrationIssueId,
        lotId,
        expectedHash,
        false,
        expectedRevision,
        access,
      );
      const { snapshot, report, issue, evidenceLink } = current;
      await authorize?.(issue!.id, "edit");
      const state = (await this.db.getContainment(site, issue!.id)) ?? {
        version: 1,
        lotId,
        lotIssueId: issue!.id,
      };
      if (!state.hold && hasLotHoldMarker(issue!)) throw appError(APP_ERROR_CODE, ORPHAN_HOLD);
      const transitions = await this.jira.transitions(issue!.id);
      const target = transitions.find((entry) =>
        ["held", "hold"].includes(entry.to.name.trim().toLowerCase()),
      );
      if (
        target &&
        !["held", "hold"].includes(
          issue!.fields.status.name.trim().toLowerCase(),
        )
      )
        await authorize?.(issue!.id, "transition");
      await verifyDecisionSources(access, state, calibrationIssueId);
      let hold = holdForSource(state, calibrationIssueId);
      const additional = !!state.hold && state.hold.calibrationIssueId !== calibrationIssueId;
      if (additional && !holdMarkerMatches(state, issue!, snapshot))
        throw appError(APP_ERROR_CODE, "Repair the Jira lot hold before adding or renewing a source hold.");
      const fixtureHold = await this.keepsFixtureHolder(
        hold, issue!, snapshot, lotId, calibrationIssueId,
      );
      const matching = matchesHoldEvidence(
        hold,
        calibrationIssueId,
        snapshot,
      );
      if (matching && hold?.signer && hold.signer !== hold.by && !hold.ready)
        throw appError(APP_ERROR_CODE, "The reviewer must finish the interrupted approval before repairing the hold.");
      // The fixture is not a Jira account: only an interrupted write on the same
      // evidence is resumed. A finished hold gets a new generation and no approval.
      if (
        !hold ||
        (!!hold.signer && hold.signer === hold.by) ||
        hold.by === "asfound-erased-holder" ||
        !matching ||
        (hold.by === FIXTURE_HOLDER &&
          (!fixtureHold || hold.ready || hold.signer))
      ) {
        const renewed: NonNullable<ContainmentRecord["hold"]> = {
          calibrationIssueId,
          hash: expectedHash,
          revision: snapshot.revision,
          calculationSemanticsVersion: report.calculationSemanticsVersion,
          generation: randomUUID(),
          by: fixtureHold ? FIXTURE_HOLDER : actor,
          ready: false,
          privateEvidence: true,
        };
        if (additional)
          state.additionalHolds = [
            ...(state.additionalHolds ?? []).filter((entry) => entry !== hold),
            renewed,
          ];
        else state.hold = renewed;
        hold = renewed;
      }
      if (
        hold.by !== actor &&
        hold.by !== FIXTURE_HOLDER &&
        !hold.ready
      )
        throw appError(APP_ERROR_CODE,
          "The person who started the hold must finish its interrupted write.",
        );
      hold.ready = false;
      if (!additional) hold.privateEvidence = true;
      await this.db.putContainment(site, state);
      if (!additional) await this.jira.setContainment(issue!.id, mirror(state, evidenceLink));
      if (!issue!.fields.labels.includes(HELD_LABEL))
        await this.jira.addLabel(issue!.id, HELD_LABEL);
      if (
        target &&
        !["held", "hold"].includes(
          issue!.fields.status.name.trim().toLowerCase(),
        )
      )
        await this.jira.transition(issue!.id, target.id);
      if (!additional) {
        const fictional = hold.by === FIXTURE_HOLDER;
        const holdComment = (evidence = "") => fictional
          ? fixtureHoldComment(lotId, hold.generation, evidence)
          : `Lot ${lotId} held for review. Computed evidence; disposition by a qualified person.${evidence} Hold ${hold.generation}.`;
        const author = fictional ? undefined : hold.by;
        const text = holdComment();
        const historical = holdComment(` Evidence: ${evidenceLink}. Look-back ${expectedHash}.`);
        if (!(await this.jira.findComment(issue!.id, [text, historical], author)))
          await this.jira.comment(issue!.id, text, author);
      } else {
        const text = `Lot ${lotId} held for review for an additional cause. Computed evidence; disposition by a qualified person. Hold ${hold.generation}.`;
        if (!(await this.jira.findComment(issue!.id, text, hold.by)))
          await this.jira.comment(issue!.id, text, hold.by);
      }
      const fresh = await this.current(
        site,
        calibrationIssueId,
        lotId,
        expectedHash,
        false,
        undefined,
        access,
      );
      if (fresh.snapshot.revision !== snapshot.revision)
        throw appError(APP_ERROR_CODE,
          "The evidence changed during the hold. Place a new hold from the refreshed evidence.",
        );
      if (
        !holdMarkerMatches(state, fresh.issue!, fresh.snapshot)
      )
        throw appError(APP_ERROR_CODE,
          "The held state changed during the hold. Repair the hold before approving.",
        );
      hold.ready = true;
      await this.db.putContainment(site, state);
      return view(state, lotId, calibrationIssueId, snapshot, this.jira, actor, access, this.db.getRun?.bind(this.db, site));
    }, 300, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  async sign(
    site: string,
    calibrationIssueId: string,
    lotId: string,
    expectedHash: string,
    actor: string,
    authorize?: Authorize,
    expectedRevision?: string,
    access?: EvidenceAccess,
    started = Date.now(),
  ): Promise<LotContainmentView> {
    return this.locked(site, async () => {
      const { snapshot, issue, evidenceLink } = await this.current(
        site,
        calibrationIssueId,
        lotId,
        undefined,
        true,
        undefined,
        access,
      );
      await authorize?.(issue!.id, "edit");
      const state = await this.db.getContainment(site, issue!.id);
      await verifyDecisionSources(access, state, calibrationIssueId);
      if (state?.releaseCheck) throw appError(APP_ERROR_CODE, UNCONFIRMED_RELEASE_CHECK);
      const hold = holdForSource(state, calibrationIssueId);
      if (!state || !hold)
        throw appError(APP_ERROR_CODE,
          "Place a hold before requesting second-person approval.",
        );
      const additional = hold !== state.hold;
      if (hold.by === actor)
        throw appError(APP_ERROR_CODE,
          "A different person must give the second-person approval.",
        );
      const upgradeReason = calculationUpgradeReason(hold);
      if (upgradeReason)
        throw appError(APP_ERROR_CODE,
          staleApproval(hold, calibrationIssueId, snapshot, upgradeReason),
        );
      if (expectedRevision !== undefined) {
        const reviewed = {
          calibrationIssueId,
          hash: expectedHash,
          revision: expectedRevision,
        };
        if (!matchesEvidence(reviewed, calibrationIssueId, snapshot))
          throw appError(APP_ERROR_CODE,
            staleApproval(reviewed, calibrationIssueId, snapshot),
          );
      }
      if (!matchesHoldEvidence(hold, calibrationIssueId, snapshot))
        throw appError(APP_ERROR_CODE, staleApproval(hold, calibrationIssueId, snapshot));
      if (expectedHash !== snapshot.report?.hash)
        throw appError(APP_ERROR_CODE, "The evidence changed. Reload before approving.");
      if (
        hold.by === FIXTURE_HOLDER &&
        !(await this.keepsFixtureHolder(hold, issue!, snapshot, lotId, calibrationIssueId))
      )
        throw appError(APP_ERROR_CODE, HUMAN_HOLD_REQUIRED);
      if (!snapshot.report?.lots.some((lot) => lot.lot === lotId))
        throw appError(APP_ERROR_CODE,
          "Choose a mapped lot from the current engine evidence.",
        );
      if (!hold.ready && !hold.signer)
        throw appError(APP_ERROR_CODE, "Finish the interrupted hold before approving.");
      if (hold.signer && hold.signer !== actor)
        throw appError(APP_ERROR_CODE, "This hold already has second-person approval.");
      if (
        hold.ready &&
        !hold.signer &&
        !holdMarkerMatches(state, issue!, snapshot)
      )
        throw appError(APP_ERROR_CODE,
          "The held state changed. Repair the hold before approving.",
        );
      hold.signer = actor;
      hold.signedAt ??= new Date().toISOString();
      hold.reviewedLot = approvedLotEvidence(snapshot, lotId);
      hold.ready = false;
      if (!additional) hold.privateEvidence = true;
      await this.db.putContainment(site, state);
      if (!additional)
        await this.jira.setContainment(issue!.id, mirror(state, evidenceLink));
      const prefix = `Second-person approval recorded for lot ${lotId}. Computed evidence; disposition by a qualified person.`;
      const reference = ` Hold ${hold.generation}.`;
      const fixture = hold.by === FIXTURE_HOLDER ? " The hold was placed by a fictional sample technician on sample data. This approval is part of the sample walkthrough, not a real quality decision." : "";
      const scope = ` This approval covers this source only. Release requires current approval of every outstanding cause.${fixture}`;
      const text = `${prefix}${reference}${scope}`;
      const historical = `${prefix} Evidence: ${evidenceLink}. Look-back ${expectedHash}.${reference}`;
      if (!(await this.jira.findComment(issue!.id, [
        text,
        `${historical}${scope}`,
        `${historical} This approval permits the configured release transition; it does not send a customer notice.${fixture}`,
      ], actor)))
        await this.jira.comment(issue!.id, text, actor);
      const fresh = await this.current(
        site,
        calibrationIssueId,
        lotId,
        undefined,
        true,
        undefined,
        access,
      );
      if (!matchesHoldEvidence(hold, calibrationIssueId, fresh.snapshot))
        throw appError(APP_ERROR_CODE,
          staleApproval(hold, calibrationIssueId, fresh.snapshot),
        );
      if (
        !holdMarkerMatches(state, fresh.issue!, fresh.snapshot)
      )
        throw appError(APP_ERROR_CODE,
          "The held state changed during approval. Repair the hold before approving.",
        );
      hold.ready = true;
      await this.db.putContainment(site, state);
      return view(state, lotId, calibrationIssueId, snapshot, this.jira, actor, access, this.db.getRun?.bind(this.db, site));
    }, 300, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  async draftNotice(
    site: string,
    calibrationIssueId: string,
    lotId: string,
    expectedHash: string,
    actor: string,
    authorize?: Authorize,
    expectedRevision?: string,
    access?: EvidenceAccess,
    started = Date.now(),
  ): Promise<LotContainmentView> {
    return this.locked(site, async () => {
      const { snapshot, report, issue, evidenceLink } = await this.current(
        site,
        calibrationIssueId,
        lotId,
        expectedHash,
        false,
        expectedRevision,
        access,
      );
      await authorize?.(issue!.id, "edit");
      await authorize?.(issue!.id, "link");
      const state = (await this.db.getContainment(site, issue!.id)) ?? {
        version: 1,
        lotId,
        lotIssueId: issue!.id,
      };
      await verifyDecisionSources(access, state, calibrationIssueId);
      const confirmCurrent = async () => {
        const fresh = await this.current(
          site,
          calibrationIssueId,
          lotId,
          expectedHash,
          true,
          undefined,
          access,
        );
        if (fresh.snapshot.revision !== snapshot.revision)
          throw appError(APP_ERROR_CODE,
            "The evidence changed while drafting. Reload and create a draft from the current evidence.",
          );
      };
      const prior = state.notice;
      const withdrawal = state.withdrawals?.find(({ issueId }) => issueId === prior?.issueId);
      let withdrawn = withdrawal?.ready;
      if (withdrawal && !withdrawn) {
        await access?.readIssue(withdrawal.issueId);
        withdrawn = matchesWithdrawal(await this.jira.issue(withdrawal.issueId), state, withdrawal, snapshot.settings.projectId);
      }
      const customer = report.results.find((row) => row.lot === lotId)?.customer ?? NO_CUSTOMER;
      const flaggedCustomer = flagsShipment(report, lotId, customer) ? customer : undefined;
      const priorCustomer = prior?.calibrationIssueId === calibrationIssueId && !matchesEvidence(prior, calibrationIssueId, snapshot)
        ? await noticeCustomer(prior, lotId, this.db.getRun?.bind(this.db, site))
        : prior?.flaggedCustomer;
      if (
        prior?.calibrationIssueId === calibrationIssueId &&
        typeof priorCustomer === "string" &&
        !flagsShipment(report, lotId, priorCustomer) &&
        (!withdrawn || flaggedCustomer === undefined)
      )
        throw appError(APP_ERROR_CODE, "Review the obsolete draft from the Look-back panel.");
      if (withdrawal || !matchesEvidence(prior, calibrationIssueId, snapshot)) {
        if (prior && !prior.ready && (prior.pending || prior.issueId)) {
          // A potentially successful Jira write keeps its original evidence and target.
          await this.writeNotice(site, state, prior, snapshot, authorize);
          prior.ready = true;
          prior.pending = false;
          await this.db.putContainment(site, state);
          await confirmCurrent();
        }
        const supersedes = prior?.issueId
          ? {
              issueId: prior.issueId,
              calibrationIssueId: prior.calibrationIssueId,
              hash: prior.hash,
              revision: prior.revision,
              label: prior.label,
            }
          : prior?.supersedes;
        const label = `asfound-notice-${createHash("sha256")
          .update(
            canonical({
              lotId,
              calibrationIssueId,
              hash: expectedHash,
              revision: snapshot.revision,
              ...(supersedes ? { predecessor: supersedes.issueId } : {}),
            }),
          )
          .digest("hex")
          .slice(0, 24)}`;
        state.notice = {
          calibrationIssueId,
          hash: expectedHash,
          revision: snapshot.revision,
          label,
          text: draftNoticeText(
            report,
            lotId,
            evidenceLink,
            snapshot.lab.instruments.find(
              ({ id }) => id === report.failure.instrumentId,
            )!.unit,
          ),
          pending: false,
          ready: false,
          ...(flaggedCustomer === undefined ? {} : { flaggedCustomer }),
          ...(supersedes ? { supersedes } : {}),
        };
      }
      const notice = state.notice!;
      const readyPredecessor = prior?.ready && prior.issueId && prior !== notice ? prior : undefined;
      await this.writeNotice(site, state, notice, snapshot, authorize, false, readyPredecessor);
      await confirmCurrent();
      notice.ready = true;
      notice.pending = false;
      await this.db.putContainment(site, state);
      return view(state, lotId, calibrationIssueId, snapshot, this.jira, actor, access, this.db.getRun?.bind(this.db, site));
    }, 300, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  async withdrawNotice(
    site: string,
    calibrationIssueId: string,
    lotId: string,
    noticeIssueId: string,
    expectedHash: string,
    expectedRevision: string,
    authorize: (issueId: string) => Promise<void>,
    access: EvidenceAccess,
    resumeRevision?: string,
    started = Date.now(),
  ): Promise<{ lotId: string }> {
    return this.locked(site, async () => {
      const { snapshot, report, issue } = await this.current(
        site, calibrationIssueId, lotId, expectedHash, true, expectedRevision, access,
      );
      await authorize(issue!.id);
      const state = await this.db.getContainment(site, issue!.id);
      await verifyDecisionSources(access, state, calibrationIssueId);
      const notice = state?.notice;
      let withdrawal = state?.withdrawals?.find(({ issueId }) => issueId === noticeIssueId);
      if (
        !state ||
        (withdrawal?.original.calibrationIssueId !== calibrationIssueId &&
          (notice?.issueId !== noticeIssueId || notice.calibrationIssueId !== calibrationIssueId || !notice.ready))
      )
        throw appError(APP_ERROR_CODE, "Choose the obsolete draft from the current Look-back panel.");
      await authorize(noticeIssueId);
      if (resumeRevision !== undefined && withdrawal?.superseding.revision !== resumeRevision)
        throw appError(APP_ERROR_CODE, "The pending withdrawal changed. Refresh the Look-back panel.");
      const reference = withdrawal
        ? { ...withdrawal.original, label: withdrawal.label, issueId: noticeIssueId }
        : { ...notice!, issueId: noticeIssueId };
      const draft = await this.noticeIssue(state, reference, snapshot.settings.projectId);
      if (withdrawal?.ready) {
        if (!matchesWithdrawal(draft, state, withdrawal, snapshot.settings.projectId))
          throw appError(APP_ERROR_CODE, withdrawalReconciliation(draft, withdrawal));
        return { lotId };
      }
      const marked = draft.fields.labels.includes(WITHDRAWN_NOTICE_LABEL);
      const customer = withdrawal?.customer ?? await noticeCustomer(notice!, lotId, this.db.getRun?.bind(this.db, site));
      if (customer === undefined)
        throw appError(APP_ERROR_CODE, UNVERIFIED_NOTICE_ASSOCIATION);
      if (customer === null)
        throw appError(APP_ERROR_CODE, "The original evidence does not flag this draft's shipment.");
      if (!marked) {
        if (notice?.issueId !== noticeIssueId || draft.fields.labels.includes(SUPERSEDED_NOTICE_LABEL))
          throw appError(APP_ERROR_CODE, "This draft has a replacement. Refresh the Look-back panel.");
        if (withdrawal && resumeRevision === undefined && !matchesEvidence(withdrawal.superseding, calibrationIssueId, snapshot))
          throw appError(APP_ERROR_CODE, STALE_WITHDRAWAL);
        if (matchesEvidence(notice, calibrationIssueId, snapshot) || flagsShipment(report, lotId, customer))
          throw appError(APP_ERROR_CODE, "This draft's shipment still needs review on the current evidence.");
      }
      const starting = !withdrawal;
      if (!withdrawal) {
        if (marked) throw appError(APP_ERROR_CODE, "This draft is marked withdrawn without a Containment withdrawal record.");
        withdrawal = {
          issueId: draft.id,
          issueKey: draft.key,
          label: reference.label,
          customer,
          original: { calibrationIssueId, hash: reference.hash, revision: reference.revision },
          superseding: { calibrationIssueId, hash: report.hash, revision: snapshot.revision },
          ready: false,
        };
        (state.withdrawals ??= []).push(withdrawal);
        await this.db.putContainment(site, state);
      }
      // Keep the Jira projection usable after sample Reset. Only opaque evidence
      // identifiers leave app storage, and the edit never includes draft text.
      if (marked && !matchesWithdrawal(draft, state, withdrawal, snapshot.settings.projectId))
        throw appError(APP_ERROR_CODE, "The Jira withdrawal evidence does not match the saved withdrawal.");
      if (!marked) {
        try {
          await this.jira.markNoticeWithdrawn(draft.id, withdrawalEvidence(withdrawal));
        } catch (error: unknown) {
          // A confirmed refusal of the first edit has no Jira side effect.
          // An uncertain write retains the identity so a retry can reconcile it.
          if (starting && error instanceof JiraError && [400, 401, 403, 404, 422, 429].includes(error.status)) {
            state.withdrawals = state.withdrawals!.filter(({ issueId }) => issueId !== draft.id);
            if (!state.withdrawals.length) delete state.withdrawals;
            await this.db.putContainment(site, state);
          }
          throw error;
        }
        const saved = await this.jira.issue(draft.id);
        if (!matchesWithdrawal(saved, state, withdrawal, snapshot.settings.projectId))
          throw appError(APP_ERROR_CODE, "Could not verify the Jira withdrawal. Refresh and retry.");
      }
      withdrawal.ready = true;
      await this.db.putContainment(site, state);
      return { lotId };
    }, 300, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  async recoverNotice(
    site: string,
    calibrationIssueId: string,
    lotId: string,
    expectedRevision: string,
    authorize: Authorize,
    access?: EvidenceAccess,
    started = Date.now(),
  ): Promise<{ lotId: string }> {
    return this.locked(site, async () => {
      const snapshot = await this.lab.panelUnderLease(site, calibrationIssueId);
      await access?.verifySnapshot(snapshot);
      if (snapshot.revision !== expectedRevision)
        throw appError(APP_ERROR_CODE, "The Lab revision changed. Refresh the Look-back panel.");
      if (
        !snapshot.records.some(
          (entry) =>
            entry.issueId === calibrationIssueId &&
            entry.record.kind === "calibration",
        )
      )
        throw appError(APP_ERROR_CODE,
          "Open the source calibration to resume its historical notice.",
        );
      const issue = await this.lotIssue(snapshot, lotId);
      await authorize(issue.id, "edit");
      await authorize(issue.id, "link");
      const state = await this.db.getContainment(site, issue.id);
      await verifyDecisionSources(access, state, calibrationIssueId);
      const historical = await historicalNotice(
        snapshot,
        calibrationIssueId,
        lotId,
        state?.notice,
        this.db.getRun?.bind(this.db, site),
      );
      if (!state || !historical)
        throw appError(APP_ERROR_CODE,
          "There is no interrupted historical notice for this lot. Refresh the Look-back panel.",
        );
      const { notice, shipmentCleared } = historical;
      if (!notice.ready) {
        if (notice.issueId) await access?.readIssue(notice.issueId);
        await this.writeNotice(site, state, notice, snapshot, authorize, shipmentCleared);
        // Post-write verification: the evidence must still be readable and unchanged.
        const fresh = await this.lab.panelUnderLease(site, calibrationIssueId);
        await access?.verifySnapshot(fresh);
        if (fresh.revision !== expectedRevision)
          throw appError(APP_ERROR_CODE, "The Lab revision changed. Refresh the Look-back panel.");
        notice.ready = true;
        notice.pending = false;
        await this.db.putContainment(site, state);
      }
      return { lotId };
    }, 300, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  /**
   * Clears the hold of a source that no longer flags the lot, which the gate
   * can never verify again. Refused while that source still flags the lot, or
   * while another failure flags it without current second-person approval of
   * its own hold. Another remaining hold is promoted to the Jira marker; with
   * none left the marker is removed. Jira is written before SQL, so an
   * interruption leaves the lot held and a retry repeats the same steps.
   */
  async clearStaleHold(
    site: string,
    lotIssueId: string,
    calibrationIssueId: string,
    actor: string,
    authorize: Authorize,
    access: EvidenceAccess,
    expectedRevision?: string,
    started = Date.now(),
  ): Promise<{ lotId: string; held: boolean }> {
    return this.locked(site, async () => {
      await authorize(lotIssueId, "edit");
      const snapshot = await this.lab.panelUnderLease(site, calibrationIssueId);
      await access.verifySnapshot(snapshot);
      if (expectedRevision !== undefined && snapshot.revision !== expectedRevision)
        throw appError(APP_ERROR_CODE, "The Lab revision changed. Refresh the lot panel.");
      await verifyOnsetTicket(access, snapshot);
      if (snapshot.unavailableOnsetIds?.length || (await unavailableOnsets(snapshot, access.readIssue)).length)
        throw new EvidenceUnavailable();
      const mapped = snapshot.records.find(
        (entry) => entry.issueId === lotIssueId && entry.record.kind === "lot",
      );
      if (!mapped) throw appError(APP_ERROR_CODE, "Choose a mapped lot from the current engine evidence.");
      const lotId = mapped.record.data.id;
      const issue = await this.lotIssue(snapshot, lotId);
      const state = await this.db.getContainment(site, lotIssueId);
      await verifyDecisionSources(access, state, calibrationIssueId);
      if (state?.releaseCheck) throw appError(APP_ERROR_CODE, UNCONFIRMED_RELEASE_CHECK);
      const hold = holdForSource(state, calibrationIssueId);
      if (!state || !hold || issue.id !== lotIssueId || state.lotIssueId !== lotIssueId || state.lotId !== lotId)
        throw appError(APP_ERROR_CODE, "There is no hold for this source on this lot. Refresh the lot panel.");
      // Staleness comes from the failures themselves, never from a missing report.
      const reports = lotCauseReports(snapshot, calibrationIssueId);
      const flags = (source: string) => {
        const report = reports.get(source);
        return !!report && flaggedLots(report).has(lotId);
      };
      if (flags(calibrationIssueId)) throw appError(APP_ERROR_CODE, STILL_FLAGGED);
      const remaining = [state.hold, ...(state.additionalHolds ?? [])].filter(
        (entry): entry is NonNullable<ContainmentRecord["hold"]> => !!entry && entry !== hold,
      );
      for (const [source, report] of reports) {
        if (source === calibrationIssueId || !flags(source)) continue;
        const cause = remaining.find((entry) => entry.calibrationIssueId === source);
        if (
          !cause ||
          !cause.ready || !cause.signer || cause.by === cause.signer ||
          (cause.by === FIXTURE_HOLDER && cause !== state.hold) ||
          !matchesHoldEvidence(cause, source, { ...snapshot, report })
        )
          throw appError(APP_ERROR_CODE, RELEASE_APPROVAL_REQUIRED);
      }
      const generation = hold.generation;
      if (hold === state.hold || !state.hold) {
        const next = remaining.find((entry) => flags(entry.calibrationIssueId)) ?? remaining[0];
        if (next) {
          const key = snapshot.records.find((entry) => entry.issueId === next.calibrationIssueId)?.issueKey;
          if (!key) throw appError(APP_ERROR_CODE, "The calibration has no evidence work-item link.");
          next.privateEvidence = true;
          state.hold = next;
          state.additionalHolds = remaining.filter((entry) => entry !== next);
          await this.jira.setContainment(issue.id, mirror(state, evidenceLinkOf(key)));
        } else {
          delete state.hold;
          state.additionalHolds = remaining;
          if (issue.fields.labels.includes(HELD_LABEL)) await this.jira.removeLabel(issue.id, HELD_LABEL);
          if (Object.hasOwn(issue.properties ?? {}, "asfound-containment")) await this.jira.deleteContainment(issue.id);
        }
      } else state.additionalHolds = remaining.filter((entry) => entry !== state.hold);
      if (!state.additionalHolds?.length) delete state.additionalHolds;
      const outcome = state.hold
        ? "Another cause still holds this lot; release requires current approval of every outstanding cause."
        : "No hold remains.";
      const text = `Stale hold cleared for lot ${lotId}: its source no longer flags this lot on the current evidence. ${outcome} Computed evidence; disposition by a qualified person. Hold ${generation}.`;
      if (!(await this.jira.findComment(issue.id, text, actor)))
        await this.jira.comment(issue.id, text, actor);
      await this.db.putContainment(site, state);
      return { lotId, held: !!state.hold };
    }, 300, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  private async noticeIssue(
    state: ContainmentRecord,
    notice: NoticeReference,
    projectId: string,
  ): Promise<JiraIssue> {
    const issue = await this.jira.issue(notice.issueId);
    if (!matchesNoticeIssue(issue, state, notice, projectId))
      throw appError(APP_ERROR_CODE,
        "The notice work item no longer identifies this engine draft. Repair it before retrying.",
      );
    return issue;
  }

  private async writeNotice(
    site: string,
    state: ContainmentRecord,
    notice: NoticeDraft,
    { settings }: PanelSnapshot,
    authorize?: Authorize,
    allowEditedText = false,
    readyPredecessor?: NoticeDraft,
  ): Promise<void> {
    const previous = notice.supersedes;
    if (previous) {
      await authorize?.(previous.issueId, "edit");
      await authorize?.(previous.issueId, "link");
      await this.noticeIssue(state, previous, settings.projectId);
    }
    let issueId = notice.issueId;
    if (!issueId) {
      const found = await this.jira.findSample(
        settings.projectId,
        notice.label,
      );
      if (found) {
        issueId = found.id;
      } else {
        if (notice.pending)
          throw appError(APP_ERROR_CODE,
            "The previous notice create has an unknown outcome. Wait for Jira search to index it and retry.",
          );
        notice.pending = true;
        await this.db.putContainment(site, state);
        try {
          const created = await this.jira.createNotice(
            settings.projectId,
            settings.issueTypeId,
            state.lotId,
            notice.label,
            notice.text,
            noticeProperty(state, notice),
          );
          issueId = created.id;
          notice.issueId = issueId;
        } catch (error: unknown) {
          if (
            error instanceof JiraError &&
            [400, 401, 403, 422, 429].includes(error.status)
          ) {
            notice.pending = false;
            if (readyPredecessor) state.notice = readyPredecessor;
            await this.db.putContainment(site, state);
          }
          throw error;
        }
        await this.db.putContainment(site, state);
      }
    }
    await authorize?.(issueId, "edit");
    await authorize?.(issueId, "link");
    const issue = await this.noticeIssue(
      state,
      { ...notice, issueId },
      settings.projectId,
    );
    if (issue.fields.labels.includes(SUPERSEDED_NOTICE_LABEL) || issue.fields.labels.includes(WITHDRAWN_NOTICE_LABEL))
      throw appError(APP_ERROR_CODE,
        "This notice was superseded. Refresh the Look-back panel before drafting.",
      );
    if (
      !notice.ready &&
      !allowEditedText &&
      canonical(issue.fields.description) !==
        canonical(commentBody(notice.text))
    )
      throw appError(APP_ERROR_CODE,
        "The recovered notice text differs from the engine draft. Review and repair it before retrying.",
      );
    if (!notice.issueId) {
      notice.issueId = issueId;
      await this.db.putContainment(site, state);
    }
    await this.jira.link(issue, state.lotIssueId, settings.linkTypeId);
    if (previous) {
      const predecessor = await this.noticeIssue(
        state,
        previous,
        settings.projectId,
      );
      await this.jira.link(issue, predecessor.id, settings.linkTypeId);
      if (!predecessor.fields.labels.includes(SUPERSEDED_NOTICE_LABEL))
        await this.jira.addLabel(predecessor.id, SUPERSEDED_NOTICE_LABEL);
    }
  }

  async workflowProtection(
    site: string,
    settings: SiteSettings,
    records: MappedRecord[],
  ): Promise<WorkflowProtection | undefined> {
    const fixture = records.find(({ record }) =>
      record.kind === "lot" && record.data.id === FIXTURE_HOLD_LOT,
    );
    if (!fixture?.ready || !fixture.issueId) return;
    const recorded = (await this.db.getContainment(site, fixture.issueId))?.workflowProtection;
    if (
      recorded?.correlated &&
      settings.releaseStatusIds !== undefined &&
      recorded.scope === protectionScope(settings)
    )
      return recorded.receipt;
  }

  async verifyWorkflowProtection(
    site: string,
    target: ReleaseCheckTarget,
    access: EvidenceAccess,
    inspect: (settings: SiteSettings) => Promise<WorkflowSetupResult>,
    observe: (
      settings: SiteSettings,
      issueId: string,
      coverage: Coverage,
      beforePost: (transition: Coverage["transitions"][number] & { name: string }) => Promise<string>,
    ) => Promise<ReleaseObservation | string>,
  ): Promise<{ verified: boolean; message: string }> {
    let attempted = "";
    const unverified = (reason: string) => ({
      verified: false,
      message: `Workflow protection is unverified. ${attempted}${reason}`,
    });
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      return unverified("Lab setup or another operation is running; retry shortly.");
    let awaitingJira = false;
    let candidate: ContainmentRecord | undefined;
    try {
      const [settings, records, generation, creating, resetting] = await Promise.all([
        this.db.getSettings(site),
        this.db.listRecords(site),
        this.db.getSampleOperation(site, true),
        this.db.getSampleOperation(site),
        this.db.isResetting(site),
      ]);
      if (
        !settings || creating || resetting ||
        target.generation !== (generation ?? legacyResetGeneration(records)) ||
        target.projectId !== settings.projectId ||
        target.issueTypeId !== settings.issueTypeId ||
        target.releaseStatus !== (settings.releaseStatus ?? LEGACY_RELEASE_STATUS)
      ) return unverified(REFRESH_RELEASE_CHECK);
      if (settings.releaseStatusIds === undefined)
        return unverified("Run guided setup (install) again to record the release status ids.");

      const inspection = await inspect(settings);
      const coverage = inspection.coverage;
      if (!inspection.installed || !coverage) return unverified(inspection.message);
      const ineligible = unverified("Open the fictional mass-v3 lot and repair its current, unapproved sample hold before testing release.");
      const mapped = records.find(({ record }) =>
        record.kind === "lot" && record.data.id === FIXTURE_HOLD_LOT,
      );
      if (!mapped?.ready || !mapped.issueId) return ineligible;
      const state = await this.db.getContainment(site, mapped.issueId);
      if (state?.releaseCheck) return unverified(UNCONFIRMED_RELEASE_CHECK);
      if (!state?.hold?.ready || state.hold.signer || state.hold.by !== FIXTURE_HOLDER)
        return ineligible;
      const { hold } = state;
      const { snapshot, evidenceLink } = await this.current(
        site, hold.calibrationIssueId, FIXTURE_HOLD_LOT, undefined, false, undefined, access,
      );
      const issue = await access.readIssue(mapped.issueId);
      if (
        !snapshot.failures.some(({ id, issueId }) =>
          id === SAMPLES["mass-v3"].failureId && issueId === hold.calibrationIssueId,
        ) ||
        !matchesHoldEvidence(hold, hold.calibrationIssueId, snapshot) ||
        protectionScope(snapshot.settings) !== protectionScope(settings) ||
        !issue.fields.labels.includes(HELD_LABEL) ||
        !matchesLotIssue(issue, settings.projectId, FIXTURE_HOLD_LOT) ||
        canonical(issue.properties?.["asfound-containment"]) !== canonical(mirror(state, evidenceLink)) ||
        !await this.keepsFixtureHolder(hold, issue, snapshot, FIXTURE_HOLD_LOT, hold.calibrationIssueId)
      ) return ineligible;

      candidate = state;
      // The validator reads this private check without acquiring the sample lease.
      const observation = await observe(settings, issue.id, coverage, async ({ id, name, statusId }) => {
        const reference = randomUUID();
        state.releaseCheck = { reference, statusId, holdGeneration: hold.generation };
        delete state.workflowProtection;
        await this.db.putContainment(site, state);
        attempted = `Attempted "${name}" (Jira transition ID ${id}). `;
        awaitingJira = true;
        return refusalWithReference(reference);
      });
      awaitingJira = false;
      if (typeof observation === "string") return unverified(observation);
      const currentWorkflow = await inspect(settings);
      if (!currentWorkflow.installed || currentWorkflow.coverage?.id !== coverage.id)
        return unverified("The workflow changed during the check. Inspect the current configuration before retrying.");
      state.workflowProtection = {
        correlated: true,
        scope: protectionScope(settings),
        receipt: { ...observation, coverageId: coverage.id, releaseStatus: target.releaseStatus },
      };
      delete state.releaseCheck;
      await this.db.putContainment(site, state);
      return {
        verified: true,
        message: `Workflow protection verified in Jira. The validator refused "${observation.transition}" (Jira transition ID ${observation.transitionId}) on the fictional lot, and its status stayed "${observation.status}". Validator coverage inspected separately on all ${coverage.transitions.length} configured release transitions.`,
      };
    } catch (error: unknown) {
      if (!attempted) throw error;
      if (!awaitingJira)
        return unverified("The final workflow check could not be confirmed. Review the workflow and the fictional lot before retrying.");
      // Leave the issue-specific refusal in place until Reset removes the issue.
      return unverified(`${UNCONFIRMED_RELEASE_CHECK} Sample operations may be paused for up to five minutes.`);
    } finally {
      if (!awaitingJira) {
        try {
          if (candidate?.releaseCheck) {
            delete candidate.releaseCheck;
            await this.db.putContainment(site, candidate);
          }
        } finally {
          await this.db.releaseLease(site, "sample", owner);
        }
      }
    }
  }

  async validateRelease(
    site: string,
    lotIssueId: string,
    targetStatus: string,
    onStale?: (reason: string, context?: ReleaseRefusalContext) => void,
    targetStatusId?: string,
    started = Date.now(),
  ): Promise<boolean> {
    let native = false;
    if (targetStatusId) {
      const intakeSettings = await this.releaseIntake.getSettings(site);
      // No saved settings means only the legacy Released status is guarded.
      if (
        intakeSettings === undefined &&
        !isReleaseStatus(undefined, targetStatus, targetStatusId)
      ) {
        // The item's retained Jira hold marker is the only gate evidence on a
        // cold reinstall. Refuse a held item and any item whose marker read
        // cannot be verified.
        const issue = await this.jira.issue(lotIssueId);
        if (issue.id !== lotIssueId || !issue.properties) {
          onStale?.(RELEASE_APPROVAL_REQUIRED, "unverifiable");
          return false;
        }
        if (hasLotHoldMarker(issue)) {
          onStale?.(RELEASE_APPROVAL_REQUIRED, "hold-marker");
          return false;
        }
        if (await this.db.hasCaseReviewHistory?.() && !(await this.db.hasNativeLot?.(site, lotIssueId)))
          return (await this.importedReviewAllowed(site, lotIssueId, onStale, () => Promise.resolve(issue))) ?? true;
        return true;
      }
      const state = await this.db.getContainment(site, lotIssueId);
      native = state !== undefined;
      const check = state?.releaseCheck;
      if (check?.statusId === targetStatusId) {
        const hold = state?.hold;
        const correlated = hold?.ready && !hold.signer && hold.by === FIXTURE_HOLDER &&
          hold.generation === check.holdGeneration;
        onStale?.(
          correlated ? refusalWithReference(check.reference) : UNCONFIRMED_RELEASE_CHECK,
          correlated ? "setup-check" : "unverifiable",
        );
        return false;
      }
    }
    const settings = await this.db.getSettings(site);
    const release = isReleaseStatus(settings, targetStatus, targetStatusId);
    if (!native && this.db.getCaseReviewTarget &&
        (settings || await this.db.hasCaseReviewHistory?.()) &&
        !(await this.db.hasNativeLot?.(site, lotIssueId))) {
      const review = await this.importedReviewAllowed(
        site, lotIssueId, onStale, () => this.jira.issue(lotIssueId), release ? hasLotHoldMarker : undefined,
      );
      if (review !== undefined) return review;
    }
    if (!release) return true;
    const owner = randomUUID();
    if (!(await acquireSampleLease(this.db, site, owner, 300, userLeaseWaitMs(started, this.leaseWaitMs))))
      throw appError(APP_ERROR_CODE,
        "Lab setup or another operation is running; retry shortly.",
      );
    let allowed = false;
    let verified: { hash: string; revision: string } | undefined;
    try {
      allowed = await this.releaseAllowed(site, lotIssueId, targetStatus, {
        onStale,
        statusId: targetStatusId,
        onVerified: (evidence) => {
          verified = evidence;
        },
      });
      // Record the verified release while the sample lease is held and before
      // the final SQL owner check, so that fence stays the last read.
      if (allowed && verified)
        await this.recordVerifiedRelease(site, lotIssueId, verified);
    } catch (error: unknown) {
      allowed = false;
      throw error;
    } finally {
      if (!allowed) await this.db.releaseLease(site, "sample", owner);
    }
    // A DELETE before replying leaves no evidence of an intervening writer.
    // Re-reading the Lab after unlock can mix separate reads across a save.
    // Instead fence the locked verdict with one SQL read, without keeping the
    // Lab locked on interrupted Jira transitions. After that read Jira can
    // still commit later. The issue update guard checks the committed status.
    if (allowed && !(await this.db.releaseLeaseAndCheckOwner(site, "sample", owner)))
      throw appError(APP_ERROR_CODE, "The lab changed during release verification. Retry shortly.");
    return allowed;
  }

  private async importedReviewAllowed(
    site: string,
    issueId: string,
    onStale: ((reason: string, context?: ReleaseRefusalContext) => void) | undefined,
    readIssue: () => Promise<JiraIssue>,
    verifyHold?: (issue: JiraIssue) => boolean,
  ): Promise<boolean | undefined> {
    const getCaseReviewTarget = this.db.getCaseReviewTarget?.bind(this.db);
    const getImportedCase = this.db.getImportedCase?.bind(this.db);
    const hasUnresolvedCaseReview = this.db.hasUnresolvedCaseReview?.bind(this.db);
    if (!getCaseReviewTarget || !getImportedCase) return undefined;
    let marked = false;
    const decision = await caseReviewDecision(
      { getCaseReviewTarget, getImportedCase, hasUnresolvedCaseReview },
      site,
      issueId,
      readIssue,
      verifyHold && ((issue) => (marked = verifyHold(issue))),
    );
    if (!decision) return undefined;
    if (decision === "current") return true;
    if (decision === "native-refusal") {
      onStale?.(RELEASE_APPROVAL_REQUIRED, marked ? "hold-marker" : "unverifiable");
      return false;
    }
    const context = decision === "stale" ? "review-stale" : "review-unavailable";
    onStale?.(CASE_REVIEW_REFUSALS[context], context);
    return false;
  }

  /**
   * Records the transition into a release status that Containment checked.
   * The validator calls it before its final SQL read; a guard pass over a real
   * issue-update event also stores the changelog entry time it covered. A
   * missing containment row is created for a mapped lot so the record can
   * still bind that transition (for example a no-hold release).
   */
  private async recordVerifiedRelease(
    site: string,
    lotIssueId: string,
    evidence: { hash: string; revision: string },
    enteredAt?: number,
  ): Promise<void> {
    let state = await this.db.getContainment(site, lotIssueId);
    if (!state) {
      const mapped = (await this.db.listRecords(site)).find(
        (entry) => entry.issueId === lotIssueId && entry.record.kind === "lot",
      );
      if (!mapped) return;
      state = {
        version: 1,
        lotId: mapped.record.data.id,
        lotIssueId,
      };
    }
    state.verifiedRelease = {
      hash: evidence.hash,
      revision: evidence.revision,
      at: new Date().toISOString(),
      generation: state.hold?.generation ?? "",
      ...(enteredAt !== undefined && Number.isFinite(enteredAt)
        ? { enteredAt }
        : {}),
    };
    await this.db.putContainment(site, state).catch((error: unknown) => {
      if (!(error instanceof StoragePendingError)) throw error;
    });
  }

  /** Records a release a real issue-update guard allowed, bound to its Jira entry time when known. */
  private async recordGuardVerifiedRelease(
    site: string,
    lotIssueId: string,
    evidence: { hash: string; revision: string },
  ): Promise<void> {
    let enteredAt: number | undefined;
    try {
      const entry = await this.jira.previousStatusChange(lotIssueId);
      if (typeof entry?.at === "number" && Number.isFinite(entry.at))
        enteredAt = entry.at;
    } catch {
      // Without a readable entry time the record still carries its own time;
      // the sweep matches that within the skew window.
    }
    await this.recordVerifiedRelease(site, lotIssueId, evidence, enteredAt);
  }

  /**
   * Records a pending revert guard for a lab lot item, without the lab lease:
   * an item with no mapping, no containment state, no Containment lot property
   * and no held marker is not guarded. The row stays until `revertRelease`
   * settles the item, so `reconcileReleases` finishes a guard the lease kept
   * waiting.
   */
  async queueReleaseGuard(
    site: string,
    issueId: string,
    change: { id?: string; from: string },
  ): Promise<boolean> {
    const [records, state] = await Promise.all([
      this.releaseIntake.listRecords(site),
      this.releaseIntake.getContainment(site, issueId),
    ]);
    if (
      !state &&
      !records.some(
        (entry) => entry.issueId === issueId && entry.record.kind === "lot",
      )
    ) {
      const issue = await this.jira.issue(issueId);
      const record = issue.properties?.asfound;
      if (
        !issue.fields.labels.includes(HELD_LABEL) &&
        !Object.hasOwn(issue.properties ?? {}, "asfound-containment") &&
        !(
          record &&
          typeof record === "object" &&
          "kind" in record &&
          record.kind === "lot"
        )
      )
        return false;
    }
    await this.releaseIntake.queueReleaseGuard(site, {
      issueId,
      changeId: change.id ?? "",
      from: change.from,
    });
    // A real transition into a release status (re)opens the sweep's check for
    // this lot, so an earlier confirmation or review flag cannot hide a new entry.
    // It is secondary: a failure here must not stop the guard, and the hourly
    // recheck compares entry times, so a kept decision cannot cover a new entry.
    try {
      await this.db.forgetReleaseSweepDecision?.(site, issueId);
    } catch (error: unknown) {
      console.error(
        "Release sweep decision was not cleared; the guard continues:",
        errorSummary(error),
      );
    }
    return true;
  }

  /**
   * The revert guard for workflows without the release validator. It fails
   * closed like the validator: an item still in the release status without
   * verified, current second-person approval is moved back as the app; when
   * the approval cannot be verified, or the item cannot be moved back, it is
   * labelled instead. One comment per Jira change. An item outside the
   * configured space or the release status is left alone, so the app's own
   * move back and label never act again. Settling removes the pending row.
   */
  async revertRelease(
    site: string,
    lotIssueId: string,
    change: { id?: string; from: string },
    labPath: (projectKey: string) => string,
  ): Promise<void> {
    await this.locked(site, async () => {
      await this.settleRelease(site, lotIssueId, change, labPath);
      await this.db.completeReleaseGuard(site, lotIssueId, change.id ?? "");
    }, 300, 0);
  }

  /**
   * Re-runs every pending revert guard; the first failure is rethrown.
   * Returns whether another reconcile source (mapped calibrations) still has
   * work when the store can answer in one probe, otherwise undefined.
   */
  async reconcileReleases(
    site: string,
    labPath: (projectKey: string) => string,
  ): Promise<boolean | undefined> {
    const work = await this.db.reconcileReleaseWork?.(site).catch((error: unknown) => {
      console.error(
        "Release work probe failed; the plain guard list is read instead:",
        errorSummary(error),
      );
      return undefined;
    });
    const failures: unknown[] = [];
    for (const guard of work?.guards ?? await this.db.listReleaseGuards(site)) {
      try {
        await this.revertRelease(
          site,
          guard.issueId,
          {
            ...(guard.changeId ? { id: guard.changeId } : {}),
            from: guard.from,
          },
          labPath,
        );
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
    return work?.otherWork;
  }

  private async settleRelease(
    site: string,
    lotIssueId: string,
    change: { id?: string; from: string },
    labPath: (projectKey: string) => string,
  ): Promise<void> {
    const settings = await this.db.getSettings(site);
    let issue: JiraIssue;
    try {
      issue = await this.jira.issue(lotIssueId);
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 404) return;
      throw error;
    }
    if (
      !settings ||
      issue.fields.project.id !== settings.projectId ||
      !isReleaseStatus(settings, issue.fields.status.name, issue.fields.status.id)
    )
      return;
    // A check that keeps failing is handled below as unverified (fail closed).
    let verified: boolean | undefined;
    let verifiedEvidence: { hash: string; revision: string } | undefined;
    let approvalReason: string | undefined;
    for (let attempt = 0; attempt < 3 && verified === undefined; attempt++) {
      approvalReason = undefined;
      verifiedEvidence = undefined;
      verified = await this.releaseAllowed(
        site,
        lotIssueId,
        issue.fields.status.name,
        {
          onCalculationUpgrade: (reason) => {
            approvalReason = reason;
          },
          onVerified: (evidence) => {
            verifiedEvidence = evidence;
          },
          statusId: issue.fields.status.id,
        },
      ).catch(() => undefined);
    }
    if (verified) {
      if (verifiedEvidence) {
        try {
          await this.recordGuardVerifiedRelease(
            site,
            lotIssueId,
            verifiedEvidence,
          );
        } catch (error: unknown) {
          // The guard's allow verdict stands; recording is secondary.
          console.error(
            "Guard verified release record failed; the guard outcome stands:",
            errorSummary(error),
          );
        }
      }
      return;
    }
    const requirement = "Release needs second-person approval of the current evidence.";
    const details = `Computed evidence; disposition by a qualified person. Lab: ${labPath(issue.key.slice(0, issue.key.lastIndexOf("-")))}.${change.id === undefined ? "" : ` Jira change ${change.id}.`}`;
    const postGuardComment = async (outcome: string) => {
      const text = `${outcome} ${requirement} ${details}`;
      if (!(await this.jira.findComment(lotIssueId, approvalReason
        ? [text, `${outcome} ${requirement} ${approvalReason} ${details}`]
        : text)))
        await this.jira.comment(lotIssueId, text);
    };
    const flag = async (cause: string) => {
      await postGuardComment(`Lot ${issue.key} ${cause} Label ${UNAPPROVED_LABEL} added.`);
      if (!issue.fields.labels.includes(UNAPPROVED_LABEL))
        await this.jira.addLabel(lotIssueId, UNAPPROVED_LABEL);
    };
    if (verified === undefined)
      return flag(
        "is in the release status, but Containment could not verify current second-person approval of its evidence, so it was left in place.",
      );
    let cause =
      "is in the release status without approval of its current evidence and could not be moved back: no transition leads to its previous status.";
    let back: { id: string; to: { id: string; name: string } } | undefined;
    let moved = false;
    try {
      back = (await this.jira.transitions(lotIssueId)).find(
        (entry) => entry.to.id === change.from,
      );
      if (back && !isReleaseStatus(settings, back.to.name, back.to.id)) {
        await this.jira.transition(lotIssueId, back.id);
        moved = true;
      }
    } catch {
      // Refused or unreadable: fail closed with the label below.
      cause = back
        ? `is in the release status without approval of its current evidence and could not be moved back: Jira refused the move back to ${back.to.name}.`
        : "is in the release status without approval of its current evidence and could not be moved back: its transitions could not be read.";
    }
    if (back && isReleaseStatus(settings, back.to.name, back.to.id))
      return flag(
        "is in the release status without approval of its current evidence and was left in place: its previous status is also a release status.",
      );
    if (!moved || !back) return flag(cause);
    await postGuardComment(`Lot ${issue.key} moved back to ${back.to.name} by Containment.`);
  }

  private async releaseAllowed(
    site: string,
    lotIssueId: string,
    targetStatus: string,
    {
      onStale,
      onCalculationUpgrade,
      onVerified,
      statusId,
    }: {
      onStale?: (reason: string, context?: ReleaseRefusalContext) => void;
      onCalculationUpgrade?: (reason: string) => void;
      onVerified?: (evidence: { hash: string; revision: string }) => void;
      statusId?: string;
    } = {},
  ): Promise<boolean> {
    const settings = await this.db.getSettings(site);
    if (!isReleaseStatus(settings, targetStatus, statusId)) return true;
    const state = await this.db.getContainment(site, lotIssueId);
    if (!state?.hold) {
      if (state?.additionalHolds?.length) {
        onStale?.(unapprovedFlagged, "other-source");
        return false;
      }
      const issue = await this.jira.issue(lotIssueId);
      if (hasLotHoldMarker(issue)) {
        onStale?.(RELEASE_APPROVAL_REQUIRED, "hold-marker");
        return false;
      }
      // No hold, so no approval: a lot flagged in the saved report is refused.
      let panelRevision: string | undefined;
      if (
        await this.flaggedWithoutHold(site, lotIssueId, (panel) => {
          panelRevision = panel.revision;
        })
      ) {
        onStale?.(unapprovedFlagged, "awaiting-approval");
        return false;
      }
      const confirmed = await this.db.getContainment(site, lotIssueId);
      const allowed =
        !confirmed?.hold && !confirmed?.additionalHolds?.length;
      if (allowed && panelRevision !== undefined)
        onVerified?.({ hash: "", revision: panelRevision });
      return allowed;
    }
    const hold = state.hold;
    if (!holdApprovalRecorded(hold)) {
      onStale?.(unapprovedFlagged, "awaiting-approval");
      return false;
    }
    const mappings = await this.db.listRecords(site);
    if (
      !mappings.some(
        (entry) =>
          entry.issueId === lotIssueId &&
          entry.record.kind === "lot" &&
          entry.record.data.id === state.lotId,
      )
    ) {
      onStale?.(RELEASE_APPROVAL_REQUIRED, "unverifiable");
      return false;
    }
    const upgradeReason = calculationUpgradeReason(hold);
    if (upgradeReason) onCalculationUpgrade?.(upgradeReason.trim());
    const current = await this.current(
      site,
      hold.calibrationIssueId,
      state.lotId,
      undefined,
      true,
    ).catch((error: unknown) => {
      if (!onStale || !(error instanceof NoCurrentFailure)) throw error;
      onStale(`${upgradeReason}${staleApprovalGuidance(error.snapshot)}`, "source-cleared");
    });
    if (!current) return false;
    const { snapshot, issue } = current;
    if (!matchesHoldEvidence(hold, hold.calibrationIssueId, snapshot)) {
      onStale?.(`${upgradeReason}${staleApprovalGuidance(snapshot)}`, "approval-stale");
      return false;
    }
    if (!snapshot.report?.lots.some((lot) => lot.lot === state.lotId))
      throw appError(APP_ERROR_CODE,
        "The held lot is missing from its current engine evidence.",
      );
    if (
      !(
        issue?.id === lotIssueId &&
        holdMarkerMatches(state, issue, snapshot)
      )
    ) {
      onStale?.(RELEASE_APPROVAL_REQUIRED, "unverifiable");
      return false;
    }
    if (
      hold.by === FIXTURE_HOLDER &&
      !(await this.keepsFixtureHolder(hold, issue, snapshot, state.lotId, hold.calibrationIssueId))
    ) {
      onStale?.(HUMAN_HOLD_REFUSAL, "human-hold");
      return false;
    }
    const reports = lotCauseReports(snapshot, hold.calibrationIssueId);
    if (causesFlaggingWithoutHold(state, state.lotId, reports).length) {
      onStale?.(unapprovedFlagged, "other-source");
      return false;
    }
    for (const cause of state.additionalHolds ?? []) {
      const report = reports.get(cause.calibrationIssueId);
      if (
        otherHoldIssue(
          cause,
          state.lotId,
          report,
          snapshot.revision,
          cause.calibrationIssueId === hold.calibrationIssueId,
        )
      ) {
        onStale?.(unapprovedFlagged, "other-source");
        return false;
      }
    }
    const confirmed = await this.db.getContainment(site, lotIssueId);
    const allowed =
      canonical(confirmed?.hold) === canonical(hold) &&
      canonical(confirmed?.additionalHolds ?? []) === canonical(state.additionalHolds ?? []);
    if (allowed)
      onVerified?.({ hash: snapshot.report?.hash ?? "", revision: snapshot.revision });
    return allowed;
  }

  /**
   * The failed calibrations whose saved-policy report flags this lot item.
   * Empty for an item that is not a mapped lot. Any unreadable lab throws, so
   * the gate fails closed.
   */
  private async onsetState(site: string, calibrationId: string) {
    const key = onsetKey(calibrationId);
    return (
      (await this.db.getContainment(site, key)) ?? {
        version: 1 as const,
        lotId: "onset",
        lotIssueId: key,
      }
    );
  }

  private async eligibleFixtureOnset(
    snapshot: PanelSnapshot,
    calibrationIssueId: string,
    access?: EvidenceAccess,
  ): Promise<boolean> {
    if (!matchesFixtureEvidence(snapshot, calibrationIssueId)) return false;
    const issue = await (access ? access.readIssue(calibrationIssueId) : this.jira.issue(calibrationIssueId));
    return matchesFixtureCalibration(issue, snapshot.settings.projectId, calibrationIssueId);
  }

  private async onsetSnapshot(site: string, issueId: string, access: EvidenceAccess) {
    const snapshot = await this.lab.panelUnderLease(site, issueId, true);
    await (access.verifyMappedSnapshot ?? access.verifySnapshot)(snapshot);
    const unavailableOnsetIds = await unavailableOnsets(snapshot, access.readIssue);
    const unavailable = unavailableOnsetIds.includes(failureOf(snapshot, issueId)?.failure.id ?? "");
    return unavailableOnsetIds.length ? {
      ...snapshot,
      unavailableOnsetIds,
      ...(unavailable ? { report: null, reports: null, onsetRecovery: true as const } : {}),
    } : snapshot;
  }

  private async onsetView(
    site: string,
    snapshot: PanelSnapshot,
    calibrationIssueId: string,
    actor: string | undefined,
    access: EvidenceAccess | undefined,
  ): Promise<OnsetView | undefined> {
    const found = failureOf(snapshot, calibrationIssueId);
    if (!found || (!snapshot.report && !snapshot.onsetRecovery)) return undefined;
    const onset = (await this.db.getContainment(
      site,
      onsetKey(found.failure.id),
    ))?.onset;
    const proposal = onset?.proposal;
    // A proposal whose ticket the caller cannot read is not shown to them.
    if (!proposal) return undefined;
    if (snapshot.onsetRecovery && !proposal.restore) return undefined;
    const resuming = !proposal.restore && onset?.approval && onset.approval.phase !== "complete";
    if (resuming && snapshot.onsetNeedsReapproval) return undefined;
    if (!resuming && !proposal.rationale) return undefined;
    if (resuming) {
      if (!(await visibleTo(access, proposal.issueId))) return undefined;
    } else if (proposal.restore) {
      if (onset?.applied?.issueId !== proposal.issueId ||
          onset.applied.date !== proposal.date ||
          proposal.baseRevision !== snapshot.revision) return undefined;
    } else {
      if (proposal.by === FIXTURE_HOLDER &&
          !(await this.eligibleFixtureOnset(snapshot, calibrationIssueId, access)))
        return undefined;
      const source = await this.lab.onsetSource?.(
        site,
        calibrationIssueId,
        proposal.issueKey,
        (id) => access ? access.readIssue(id) : this.jira.issue(id),
        undefined,
        snapshot,
        proposal.issueId,
      );
      if (!source || source.date !== proposal.date || source.summary !== proposal.summary)
        return undefined;
    }
    let effect: OnsetEffect;
    try {
      effect = onsetEffect(snapshot, calibrationIssueId, proposal.restore ? undefined : proposal.date);
    } catch (error) {
      if (error instanceof PinnedOnsetError) return undefined;
      throw error;
    }
    const maySign = !!actor && proposal.by !== actor &&
      (!resuming || onset.applied?.approvedBy === actor);
    return {
      ...(resuming ? { pending: true as const } : {}),
      proposal: {
        generation: proposal.generation,
        date: proposal.restore ? "" : proposal.date,
        issueKey: proposal.restore ? "" : proposal.issueKey,
        summary: proposal.summary,
        ...(proposal.rationale ? { rationale: proposal.rationale } : {}),
        ...(proposal.restore ? { restore: true as const } : {}),
        fictionalProposer: proposal.by === FIXTURE_HOLDER,
        proposedByYou: !!actor && proposal.by === actor,
        maySign,
        ...(maySign
          ? {}
          : {
              reason: !actor
                ? "Approval needs a signed-in person."
                : proposal.by === actor
                  ? "You proposed this onset, so a different person must approve it."
                  : "The person who approved this onset must finish applying it.",
            }),
        effect,
      },
    };
  }

  /**
   * Propose an explicit linked event time or restoration of the unpinned
   * assessment. The proposal changes no evidence before a second signature.
   */
  async proposeOnset(
    site: string,
    calibrationIssueId: string,
    issueKey: string | undefined,
    actor: string,
    expectedRevision: string | undefined,
    access: EvidenceAccess,
    reason?: string,
    restore?: true,
    fingerprint?: string,
    started = Date.now(),
  ): Promise<OnsetView> {
    const rationale = typeof reason === "string" ? reason.trim() : "";
    if (!rationale || rationale.length > 500)
      throw appError(APP_ERROR_CODE, "Enter a written reason of 1 to 500 characters.");
    const onsetSource = this.lab.onsetSource?.bind(this.lab);
    if (!onsetSource) throw appError(APP_ERROR_CODE, "Saved onsets are unavailable.");
    return this.locked(site, async () => {
      const snapshot = restore
        ? await this.onsetSnapshot(site, calibrationIssueId, access)
        : await this.lab.panelUnderLease(site, calibrationIssueId);
      if (!restore) {
        await access.verifySnapshot(snapshot);
        await verifyOnsetTicket(access, snapshot);
      }
      const found = failureOf(snapshot, calibrationIssueId);
      if (!found || (!snapshot.report && !snapshot.onsetRecovery)) throw new NoCurrentFailure(snapshot);
      if (
        expectedRevision !== undefined &&
        expectedRevision !== snapshot.revision
      )
        throw appError(APP_ERROR_CODE,
          "The Lab revision changed. Refresh the Look-back panel before proposing an onset.",
        );
      const saved = (found.calibration as OnsetCalibration).savedOnset;
      const source = restore
        ? saved && { ...saved, summary: "Restore the unpinned assessment." }
        : issueKey && await onsetSource(
            site,
            calibrationIssueId,
            issueKey,
            (id) => access.readIssue(id),
            (value) => access.verifySnapshot(value),
            snapshot,
          );
      if (!source) throw appError(APP_ERROR_CODE, ONSET_UNAVAILABLE);
      if (!restore && fingerprint !== undefined &&
          (!("fingerprint" in source) || source.fingerprint !== fingerprint))
        throw appError(APP_ERROR_CODE, "The linked event changed. Refresh and review it before proposing the onset.");
      if (!restore && saved?.issueId === source.issueId && saved.date === source.date)
        throw appError(APP_ERROR_CODE, "This ticket and date are already the saved onset.");
      // Check the proposed calculation before anyone is asked to approve it.
      reportForCalibration(
        snapshot.lab,
        found.calibration,
        snapshot.settings.policy,
        { pinnedOnset: restore ? undefined : source.date },
      );
      const state = await this.onsetState(site, found.failure.id);
      const interrupted = state.onset?.approval && state.onset.approval.phase !== "complete";
      if (interrupted && !snapshot.onsetNeedsReapproval &&
          !(restore && snapshot.onsetRecovery))
        throw appError(APP_ERROR_CODE, "Finish applying the approved onset before proposing another.");
      const replaceInterrupted = interrupted && snapshot.onsetNeedsReapproval;
      const proposal = replaceInterrupted ? undefined : state.onset?.proposal;
      if (
        proposal?.issueId === source.issueId &&
        proposal.issueKey === source.issueKey &&
        proposal.date === source.date &&
        proposal.summary === source.summary &&
        proposal.restore === restore &&
        (!restore || proposal.baseRevision === snapshot.revision) &&
        ((proposal.by === actor && proposal.rationale === rationale) ||
          (proposal.by === FIXTURE_HOLDER && !!proposal.rationale &&
            await this.eligibleFixtureOnset(snapshot, calibrationIssueId, access)))
      )
        return (await this.onsetView(site, snapshot, calibrationIssueId, actor, access)) ?? {};
      if (replaceInterrupted) delete state.onset?.approval;
      state.onset = {
        ...state.onset,
        proposal: {
          generation: randomUUID(),
          date: source.date,
          issueId: source.issueId,
          issueKey: source.issueKey,
          summary: source.summary,
          by: actor,
          rationale,
          ...(restore ? { restore, baseRevision: snapshot.revision } : {}),
        },
      };
      await this.db.putContainment(site, state);
      const view = await this.onsetView(
        site,
        snapshot,
        calibrationIssueId,
        actor,
        access,
      );
      return view ?? {};
    }, 300, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  /**
   * A different person approves the exact proposal they reviewed. The onset
   * then becomes part of the saved evidence: holds and approvals bound to the
   * old identity stop matching.
   */
  async approveOnset(
    site: string,
    calibrationIssueId: string,
    generation: string,
    actor: string,
    authorize: Authorize | undefined,
    expectedRevision: string | undefined,
    access: EvidenceAccess,
    approverGroup?: string,
    started = Date.now(),
  ): Promise<OnsetView> {
    const onsetSource = this.lab.onsetSource?.bind(this.lab);
    if (!onsetSource) throw appError(APP_ERROR_CODE, "Saved onsets are unavailable.");
    return this.locked(site, async () => {
      const snapshot = await this.onsetSnapshot(site, calibrationIssueId, access);
      // The resolver verified membership before the lease; bind that check to
      // the settings read under the same lease as the approval write.
      if (normalizeJiraGroupName(approverGroup) !== normalizeJiraGroupName(snapshot.settings.approverGroup))
        throw appError(APP_ERROR_CODE, "The QA approver group changed. Refresh the Look-back panel before approving the onset.");
      const found = failureOf(snapshot, calibrationIssueId);
      if (!found || (!snapshot.report && !snapshot.onsetRecovery)) throw new NoCurrentFailure(snapshot);
      const state = await this.onsetState(site, found.failure.id);
      const approval = state.onset?.approval;
      const proposal = state.onset?.proposal;
      const restored = approval?.generation === generation &&
        state.onset?.reversal && !state.onset.applied;
      if (!proposal?.restore && !restored) {
        await access.verifySnapshot(snapshot);
        await verifyOnsetTicket(access, snapshot);
        if (snapshot.onsetRecovery) throw new NoCurrentFailure(snapshot);
      }
      if (approval && ((!proposal?.restore && approval.phase !== "complete") || approval.generation === generation)) {
        if (snapshot.onsetNeedsReapproval) throw appError(APP_ERROR_CODE, ONSET_REAPPROVAL);
        if (approval.generation !== generation ||
            (state.onset?.applied?.approvedBy ?? state.onset?.reversal?.approvedBy) !== actor)
          throw appError(APP_ERROR_CODE, "The person who approved this onset must finish applying it.");
        if (expectedRevision !== undefined && expectedRevision !== approval.baseRevision && expectedRevision !== snapshot.revision)
          throw appError(APP_ERROR_CODE, "The Lab revision changed. Refresh the Look-back panel before approving the onset.");
        if (approval.phase === "complete") return {};
        if (snapshot.revision === approval.fixtureRevision &&
            await this.eligibleFixtureOnset(snapshot, calibrationIssueId, access) &&
            await this.authorizeFixtureRebind(site, snapshot, authorize, access)) {
          await this.rebindFixtureHold(site, calibrationIssueId, snapshot);
        }
        approval.phase = "complete";
        delete state.onset?.proposal;
        await this.db.putContainment(site, state);
        return {};
      }
      if (
        expectedRevision !== undefined &&
        expectedRevision !== snapshot.revision
      )
        throw appError(APP_ERROR_CODE,
          "The Lab revision changed. Refresh the Look-back panel before approving the onset.",
        );
      if (!proposal || proposal.generation !== generation)
        throw appError(APP_ERROR_CODE,
          "This onset proposal is no longer current. Refresh the Look-back panel.",
        );
      if (proposal.by === actor)
        throw appError(APP_ERROR_CODE,
          "You proposed this onset, so a different person must approve it.",
        );
      if (!proposal.rationale)
        throw appError(APP_ERROR_CODE, "Propose the onset again with a written reason.");
      const signature = {
        proposedBy: proposal.by,
        approvedBy: actor,
        rationale: proposal.rationale,
        ...(approverGroup === undefined ? {} : { approverGroup }),
      };
      if (proposal.restore) {
        if (proposal.baseRevision !== snapshot.revision)
          throw appError(APP_ERROR_CODE, "The Lab revision changed. Propose restoration again.");
        const applied = state.onset?.applied;
        if (!applied || applied.issueId !== proposal.issueId || applied.date !== proposal.date)
          throw appError(APP_ERROR_CODE, "The saved onset changed. Propose restoration again.");
        reportForCalibration(snapshot.lab, found.calibration, snapshot.settings.policy, { pinnedOnset: undefined });
        state.onset = {
          revision: generation,
          reversal: signature,
          approval: { generation, baseRevision: snapshot.revision, phase: "complete" },
        };
        const revisionWrittenAt = new Date().toISOString();
        await this.db.putContainment(site, state);
        try {
          await recordEvidenceRevision(
            this.db,
            site,
            snapshotRevision({
              settings: snapshot.settings,
              lab: {
                ...snapshot.lab,
                calibrations: snapshot.lab.calibrations.map((entry) => {
                  if (entry.id !== found.failure.id) return entry;
                  const { savedOnset: _saved, onsetRevision: _old, ...base } =
                    entry as OnsetCalibration;
                  return { ...base, onsetRevision: generation };
                }),
              },
              records: snapshot.records,
              failures: snapshot.failures,
            }),
            revisionWrittenAt,
          );
        } catch (error: unknown) {
          console.error(
            "Evidence revision time mark failed; the save continues:",
            errorSummary(error),
          );
        }
        return {};
      }
      // The approver must read the same ticket, and it must still say the same.
      const source = await onsetSource(
        site,
        calibrationIssueId,
        proposal.issueKey,
        (id) => access.readIssue(id),
        (value) => access.verifySnapshot(value),
        snapshot,
        proposal.issueId,
      );
      if (!source || source.issueId !== proposal.issueId)
        throw appError(APP_ERROR_CODE, ONSET_UNAVAILABLE);
      if (source.date !== proposal.date || source.summary !== proposal.summary)
        throw appError(APP_ERROR_CODE,
          "The ticket's date or description changed after this onset was proposed. Propose it again.",
        );
      // The engine must still accept the date for the evidence as it is now.
      reportForCalibration(
        snapshot.lab,
        found.calibration,
        snapshot.settings.policy,
        { pinnedOnset: proposal.date },
      );
      if (proposal.by === FIXTURE_HOLDER &&
          !(await this.eligibleFixtureOnset(snapshot, calibrationIssueId, access)))
        throw appError(APP_ERROR_CODE, "A person must propose this onset on the current evidence.");
      // The sample hold moves with the onset, so the approver needs the
      // permissions that move needs, and only when such a hold exists.
      const fixture = proposal.by === FIXTURE_HOLDER &&
        await this.authorizeFixtureRebind(site, snapshot, authorize, access);
      const applied = {
        date: proposal.date,
        issueId: proposal.issueId,
        issueKey: proposal.issueKey,
        ...signature,
      };
      const phase = fixture ? "hold" : "complete";
      const fixtureRevision = fixture ? snapshotRevision({
        ...snapshot,
        lab: {
          ...snapshot.lab,
          calibrations: snapshot.lab.calibrations.map((entry) =>
            entry.id === found.failure.id ? { ...entry, savedOnset: applied, onsetRevision: generation } : entry,
          ),
        },
      }) : undefined;
      state.onset = {
        ...(phase === "complete" ? {} : { proposal }),
        applied,
        revision: generation,
        ...(state.onset?.reversal ? { reversal: state.onset.reversal } : {}),
        approval: { generation, baseRevision: snapshot.revision, fixtureRevision, phase },
      };
      // This row commits the authorized onset and the work still to do.
      // Failures after this write resume without reverting saved evidence.
      const revisionWrittenAt = new Date().toISOString();
      await this.db.putContainment(site, state);
      try {
        await recordEvidenceRevision(
          this.db,
          site,
          snapshotRevision({
            settings: snapshot.settings,
            lab: {
              ...snapshot.lab,
              calibrations: snapshot.lab.calibrations.map((entry) => {
                if (entry.id !== found.failure.id) return entry;
                const { savedOnset: _saved, onsetRevision: _old, ...base } =
                  entry as OnsetCalibration;
                return { ...base, savedOnset: applied, onsetRevision: generation };
              }),
            },
            records: snapshot.records,
            failures: snapshot.failures,
          }),
          revisionWrittenAt,
        );
      } catch (error: unknown) {
        console.error(
          "Evidence revision time mark failed; the save continues:",
          errorSummary(error),
        );
      }
      return phase === "complete" ? {} : { pending: true };
    }, 30, userLeaseWaitMs(started, this.leaseWaitMs));
  }

  /**
   * After the sample's own fictional onset is approved, the sample's fictional
   * hold moves to the new evidence so a lone judge can still approve it. A
   * hold placed by a person is never replaced, and the fixture signs nothing.
   */
  private async authorizeFixtureRebind(
    site: string, snapshot: PanelSnapshot, authorize: Authorize | undefined, access: EvidenceAccess,
  ) {
    const lot = snapshot.lots.find((entry) => entry.id === FIXTURE_HOLD_LOT);
    const hold = lot?.issueId ? (await this.db.getContainment(site, lot.issueId))?.hold : undefined;
    if (!lot?.issueId || hold?.by !== FIXTURE_HOLDER) return false;
    const issue = await access.readIssue(lot.issueId);
    if (!matchesLotIssue(issue, snapshot.settings.projectId, lot.id)) return false;
    await authorize?.(lot.issueId, "edit");
    const status = issue.fields.status.name;
    if (!["held", "hold"].includes(status.trim().toLowerCase()))
      await authorize?.(lot.issueId, "transition");
    return true;
  }

  private async rebindFixtureHold(site: string, calibrationIssueId: string, fresh: PanelSnapshot) {
    const lot = fresh.records.find(
      (entry) =>
        entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
    );
    const calibration = fresh.records.find(
      (entry) => entry.issueId === calibrationIssueId,
    );
    if (!fresh.report || !lot?.issueId || !calibration?.issueKey) return;
    const saved = await this.db.getContainment(site, lot.issueId);
    if (
      !saved?.hold ||
      saved.hold.by !== FIXTURE_HOLDER ||
      !flaggedLots(fresh.report).has(FIXTURE_HOLD_LOT)
    )
      return;
    if (matchesHoldEvidence(saved.hold, calibrationIssueId, fresh)) {
      // Already moved by an interrupted approval: finish the write.
      await finishFixtureHold(
        { db: this.db, jira: this.jira },
        site,
        saved,
        calibration.issueKey,
        fresh.settings.projectId,
      );
      return;
    }
    saved.hold = {
      calibrationIssueId,
      hash: fresh.report.hash,
      revision: fresh.revision,
      calculationSemanticsVersion: fresh.report.calculationSemanticsVersion,
      generation: randomUUID(),
      by: FIXTURE_HOLDER,
      ready: false,
      privateEvidence: true,
    };
    await this.db.putContainment(site, saved);
    await finishFixtureHold(
      { db: this.db, jira: this.jira },
      site,
      saved,
      calibration.issueKey,
      fresh.settings.projectId,
    );
  }
  private async flaggedWithoutHold(
    site: string,
    lotIssueId: string,
    onPanel?: (panel: PanelSnapshot) => void,
  ): Promise<boolean> {
    const mapped = (await this.db.listRecords(site)).find(
      (entry) => entry.issueId === lotIssueId && entry.record.kind === "lot",
    );
    if (!mapped) return false;
    const base = await this.lab.panelUnderLease(site, lotIssueId);
    onPanel?.(base);
    if ((await unavailableOnsets(base, (id) => this.jira.issue(id))).length)
      throw new EvidenceUnavailable();
    return (
      causesFlaggingWithoutHold(
        undefined,
        mapped.record.data.id,
        lotCauseReports(base),
      ).length > 0
    );
  }
}

export function lotCauseReports(
  snapshot: Pick<PanelSnapshot, "failures" | "lab" | "settings"> & {
    report?: LookBackReport | null;
  },
  loadedSource?: string,
) {
  return new Map(snapshot.failures.map((failure) => {
    const calibration = snapshot.lab.calibrations.find(({ id }) => id === failure.id);
    if (!calibration) throw new EvidenceUnavailable();
    const report = failure.issueId === loadedSource && snapshot.report
      ? snapshot.report
      : reportForCalibration(snapshot.lab, calibration, snapshot.settings.policy);
    return [failure.issueId, report] as const;
  }));
}

const unapprovedFlagged =
  "Review the lot and its available sources, then ask a different person to approve the current evidence for every outstanding cause.";

/** The comment of a hold placed by the fictional sample technician. */
function fixtureHoldComment(
  lotId: string,
  generation: string,
  evidence = "",
): string {
  return `Lot ${lotId} held for review by the fictional sample technician (a fixture on sample data, not a real person). Computed evidence; disposition by a qualified person.${evidence} Hold ${generation}.`;
}

/** The Jira link to the calibration that holds the evidence of a lot hold. */
export const evidenceLinkOf = (issueKey: string) =>
  `/browse/${encodeURIComponent(issueKey)}`;

/**
 * Step one of the sample lot hold: bind it to the current evidence in saved
 * state, with no Jira write. Returns the unfinished fixture state, or
 * undefined when there is nothing to do. Only an unfinished, unsigned
 * fixture hold for this sample may be rebound after a calculation upgrade.
 */
export async function startFixtureHold(
  { db, jira }: { db: Pick<Store, "getContainment" | "putContainment">; jira: Jira },
  site: string,
  snapshot: PanelSnapshot,
  calibrationIssueId: string,
  sampleFailureId: string,
): Promise<ContainmentRecord | undefined> {
  const report = snapshot.report;
  const failure = snapshot.failures.find(
    (entry) => entry.issueId === calibrationIssueId,
  );
  if (
    !report ||
    failure?.id !== sampleFailureId ||
    !matchesFixtureEvidence(snapshot, calibrationIssueId)
  ) return undefined;
  if (!flaggedLots(report).has(FIXTURE_HOLD_LOT)) return undefined;
  const calibration = snapshot.records.find(
    (entry) => entry.issueId === calibrationIssueId,
  );
  const mapped = snapshot.records.find(
    (entry) =>
      entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  if (!calibration?.issueKey || !mapped?.issueId) return undefined;
  const state = (await db.getContainment(site, mapped.issueId)) ?? {
    version: 1 as const,
    lotId: FIXTURE_HOLD_LOT,
    lotIssueId: mapped.issueId,
  };
  const hold = state.hold;
  if (!hold && hasLotHoldMarker(await jira.issue(mapped.issueId)))
    throw appError(APP_ERROR_CODE, ORPHAN_HOLD);
  if (hold) {
    if (hold.by !== FIXTURE_HOLDER || hold.ready) return undefined;
    if (matchesHoldEvidence(hold, calibrationIssueId, snapshot)) return state;
    if (
      hold.signer ||
      (hold.calculationSemanticsVersion ?? 1) >= CALCULATION_SEMANTICS_VERSION ||
      hold.calibrationIssueId !== calibrationIssueId ||
      state.lotId !== FIXTURE_HOLD_LOT
    ) return undefined;
  }
  state.hold = {
    calibrationIssueId,
    hash: report.hash,
    revision: snapshot.revision,
    calculationSemanticsVersion: report.calculationSemanticsVersion,
    generation: randomUUID(),
    by: FIXTURE_HOLDER,
    ready: false,
    privateEvidence: true,
  };
  await db.putContainment(site, state);
  return state;
}

/**
 * Step two: write the hold to the lot work item (marker, label, status,
 * comment), then mark it ready. Safe to repeat after an interruption. The
 * lot item must still be a sample lot of the configured space.
 */
export async function finishFixtureHold(
  deps: { db: Pick<Store, "getContainment" | "putContainment">; jira: Jira },
  site: string,
  state: ContainmentRecord,
  calibrationIssueKey: string,
  projectId: string,
): Promise<boolean> {
  const { db, jira } = deps;
  const hold = state.hold;
  if (
    !hold ||
    hold.by !== FIXTURE_HOLDER ||
    hold.ready ||
    hold.signer ||
    hold.calculationSemanticsVersion !== CALCULATION_SEMANTICS_VERSION
  )
    return false;
  const issue = await jira.issue(state.lotIssueId);
  if (!matchesLotIssue(issue, projectId, state.lotId))
    throw appError(APP_ERROR_CODE,
      "The sample lot work item no longer identifies this lab record. Reset the sample lab.",
    );
  const evidenceLink = evidenceLinkOf(calibrationIssueKey);
  if (!hold.privateEvidence) {
    hold.privateEvidence = true;
    await db.putContainment(site, state);
  }
  await jira.setContainment(issue.id, mirror(state, evidenceLink));
  if (!issue.fields.labels.includes(HELD_LABEL))
    await jira.addLabel(issue.id, HELD_LABEL);
  const heldNames = ["held", "hold"];
  const text = fixtureHoldComment(state.lotId, hold.generation);
  const historical = fixtureHoldComment(state.lotId, hold.generation, ` Evidence: ${evidenceLink}. Look-back ${hold.hash}.`);
  // Independent reads, so one round trip: the writes keep their order.
  const [target, commented] = await Promise.all([
    heldNames.includes(issue.fields.status.name.trim().toLowerCase())
      ? undefined
      : jira.transitions(issue.id).then((transitions) => transitions.find((entry) =>
          heldNames.includes(entry.to.name.trim().toLowerCase()),
        )),
    jira.findComment(issue.id, [text, historical]),
  ]);
  if (target) await jira.transition(issue.id, target.id);
  if (!commented) await jira.comment(issue.id, text);
  const fresh = await jira.issue(issue.id);
  if (
    !fresh.fields.labels.includes(HELD_LABEL) ||
    canonical(fresh.properties?.["asfound-containment"]) !==
      canonical(mirror(state, evidenceLink))
  )
    throw appError(APP_ERROR_CODE,
      "The held state changed while placing the sample hold. Retry Create sample lab.",
    );
  hold.ready = true;
  await db.putContainment(site, state);
  return true;
}

/**
 * Both steps at once, for a caller that has the snapshot. Idempotent: a ready
 * hold is left as it is, an interrupted fixture hold is resumed, and a hold
 * placed by a person is never replaced. Returns whether a ready fixture hold
 * is in place.
 */
export async function placeFixtureHold(
  deps: { db: Pick<Store, "getContainment" | "putContainment">; jira: Jira },
  site: string,
  snapshot: PanelSnapshot,
  calibrationIssueId: string,
  sampleFailureId: string,
): Promise<boolean> {
  const state = await startFixtureHold(
    deps,
    site,
    snapshot,
    calibrationIssueId,
    sampleFailureId,
  );
  if (!state) {
    const mapped = snapshot.records.find(
      (entry) =>
        entry.record.kind === "lot" &&
        entry.record.data.id === FIXTURE_HOLD_LOT,
    );
    const saved =
      mapped?.issueId && (await deps.db.getContainment(site, mapped.issueId));
    return !!saved && saved.hold?.by === FIXTURE_HOLDER && !!saved.hold.ready;
  }
  const calibration = snapshot.records.find(
    (entry) => entry.issueId === calibrationIssueId,
  );
  return finishFixtureHold(
    deps,
    site,
    state,
    calibration!.issueKey!,
    snapshot.settings.projectId,
  );
}

/**
 * Sample creation only: the fictional technician proposes the dated sample
 * ticket as the onset, so a lone judge is the genuine second person. Nothing
 * is written to Jira and no evidence changes until the judge approves. Returns
 * whether it placed a proposal; an existing proposal or saved onset (by anyone)
 * is left alone.
 */
export async function placeFixtureOnsetProposal(
  db: Pick<Store, "getContainment" | "putContainment">,
  site: string,
  calibrationId: string,
  source: Pick<OnsetProposal, "date" | "issueId" | "issueKey" | "summary">,
): Promise<boolean> {
  const key = onsetKey(calibrationId);
  const state = (await db.getContainment(site, key)) ?? {
    version: 1 as const,
    lotId: "onset",
    lotIssueId: key,
  };
  if (state.onset) return false;
  state.onset = {
    proposal: {
      generation: randomUUID(),
      date: source.date,
      issueId: source.issueId,
      issueKey: source.issueKey,
      summary: source.summary,
      by: FIXTURE_HOLDER,
      rationale: "The dated asset audit records a label added to the standard. Its timing supports screening this hypothesis.",
    },
  };
  await db.putContainment(site, state);
  return true;
}
