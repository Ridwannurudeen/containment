import { APP_ERROR_CODE, appError, engineCalculation, markDeliberate } from "./app-error.ts";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { guardBandFits } from "../../shared/decimal.ts";
import type {
  Instrument,
  Lab,
  LookBackReport,
  Measurement,
  Model,
  CheckRanking,
  LookBackOptions,
} from "../../shared/engine.ts";
import {
  CALCULATION_SEMANTICS_VERSION,
  canonical,
  flagged,
  PinnedOnsetError,
  rankChecks,
  validateCalibrations,
} from "../../shared/engine.ts";
import {
  DEFAULT_SAMPLE,
  massV3CorrectionPair,
  SAMPLES,
  OPTIONAL_SAMPLES,
  type Sample,
  type SampleId,
} from "../../shared/sample-lab.ts";
import { jiraEvidenceAssumptions, reportForCalibration } from "./core.ts";
import type {
  Database,
  EvidenceRendererInput,
  MappedRecord,
} from "./database.ts";
import {
  Jira,
  JiraError,
  PRIVATE_LOT_CUSTOMER,
  SAMPLE_LABEL,
  CHECK_PROPOSAL_LABEL,
  eventSetupMirror,
  sampleEventProperty,
  verifiedEventIssue,
  normalizeJiraGroupName,
  type EventSetup,
  type JiraIssue,
  type SampleStep,
} from "./jira.ts";
import {
  calculationUpgradeReason,
  completePendingCorrections,
  enqueuePendingCorrections,
  FIXTURE_HOLD_LOT,
  FIXTURE_HOLDER,
  finishFixtureHold,
  placeFixtureOnsetProposal,
  reconcilePendingCorrections,
  replacePendingCorrections,
  startFixtureHold,
  HELD_LABEL,
  approvedLotEvidence,
  matchesFixtureCalibration,
  matchesFixtureEvidence,
  matchesLotIssue,
  holdForSource,
  holdApprovalRecorded,
  holdMarkerMatches,
  lotCauseReports,
  flaggedLots,
  noticeReviewResolved,
  recordEvidenceRevision,
  type ContainmentRecord,
} from "./containment.ts";
import {
  evidenceCommentHasLinks,
  evidenceHash,
  evidenceConfirmers,
  evidenceInput,
  PANEL_POINTER,
  renderEvidenceSummary,
  type EvidenceCommentRef,
  type EvidenceText,
} from "./evidence-comment.ts";
import { handoffReceipt } from "./evidence-handoff.ts";
import { evidenceError, EvidenceUnavailable, unavailableOnsets, verifyOnsetSources } from "./read-auth.ts";
import { onsetKey } from "./onset-key.ts";
import {
  correctionSide,
  type CorrectionChange,
  type CorrectionJob,
  type StaleApproval,
} from "./reversal.ts";
import {
  SETTINGS_CHANGED,
  isReleaseStatus,
  parseRecord,
  parseMeasurement,
  parseSettings,
  parseCheckProposal,
  parseWhatIf,
  releaseStatusesOf,
  type AcceptedCheck,
  type CheckProposal,
  type LabRecord,
  type OnsetCalibration,
  type SiteSettings,
} from "./records.ts";

/** The failure item id of the sample this build seeds. */
export const SAMPLE_FAILURE_ID = DEFAULT_SAMPLE.failureId;
/**
 * Lifetime of the site-wide "sample" write lease. A Forge invocation ends
 * within 25 s, so a crashed holder frees the lab within a minute.
 */
export const WRITE_LEASE_SECONDS = 60;
/**
 * How long a user-initiated action waits for a held sample write lease
 * before returning its existing busy message.
 */
export const LEASE_WAIT_MS = 8_000;
const SAMPLE_LEASE_POLL_MS = 250;

/** Acquires the site-wide sample lease, polling up to waitMs while another holder finishes. */
export async function acquireSampleLease(
  db: Pick<Database, "acquireLease">,
  site: string,
  owner: string,
  ttlSeconds: number,
  waitMs: number,
): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (await db.acquireLease(site, "sample", owner, ttlSeconds)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.min(SAMPLE_LEASE_POLL_MS, remaining)),
    );
  }
}
/**
 * How far into a user-initiated invocation the sample write lease may still be
 * acquired, leaving time for the leased work within the 25 s invocation limit.
 */
export const LEASE_ACQUIRE_BY_MS = 10_000;
/** Reconcile stops starting new calibrations after this much of its invocation. */
const RECONCILE_BUDGET_MS = 12_000;
/** Each five-minute tick starts with the next calibration so slow ones cannot starve later ones. */
const RECONCILE_ROTATE_MS = 300_000;

/** Bounds a user action's wait so acquiring starts by 10 s into its invocation. */
export function userLeaseWaitMs(
  started: number,
  maxWaitMs: number = LEASE_WAIT_MS,
): number {
  return Math.max(
    0,
    Math.min(maxWaitMs, started + LEASE_ACQUIRE_BY_MS - Date.now()),
  );
}

/** Shown when a site has no saved settings yet; a Jira admin finishes setup in Configure. */
export const SETUP_REQUIRED =
  "Containment is not set up yet. A Jira admin can finish setup in Apps > Manage apps > Containment > Configure.";

function errorSummary(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : typeof error;
}

/** Version of the settings shown in Configure; null identifies a new installation. */
export function settingsVersion(settings: SiteSettings | undefined): string | null {
  if (!settings) return null;
  // Stored gate status ids do not change Configure; install leaves its version unchanged.
  const versioned = { ...settings };
  delete versioned.releaseStatusIds;
  return createHash("sha256").update(canonical(versioned)).digest("hex");
}

const releaseStatusNames = (settings: SiteSettings) =>
  releaseStatusesOf(settings).map((status) => status.toLowerCase()).sort().join("\n");

/** Whether two settings keep the same space, work type and release status names. */
export function sameReleaseScope(previous: SiteSettings, settings: SiteSettings): boolean {
  return (
    previous.projectId === settings.projectId &&
    previous.issueTypeId === settings.issueTypeId &&
    releaseStatusNames(previous) === releaseStatusNames(settings)
  );
}

const identity = (record: LabRecord) => `${record.kind}:${record.data.id}`;
/** Every record identity any known sample seeds: what Reset may remove. */
const sampleIdentities = () =>
  new Set(
    Object.values(SAMPLES).flatMap((sample) =>
      sampleRecords(sample).map(identity),
    ),
  );
/** The records of `existing` that `sample` does not seed. */
const outside = (existing: MappedRecord[], sample: Sample) => {
  const target = new Set(sampleRecords(sample).map(identity));
  return existing.filter((entry) => !target.has(identity(entry.record)));
};

/**
 * Infer a sample when no choice is stored. The shared mass prefix belongs to
 * mass-v2 on legacy sites. An empty notebook uses the preferred sample.
 */
export function sampleOf(
  records: MappedRecord[],
  preferred: Sample = DEFAULT_SAMPLE,
): Sample {
  if (!records.length) return preferred;
  const legacy = SAMPLES["mass-v2"];
  if (!outside(records, legacy).length) return legacy;
  return (
    [preferred, ...Object.values(SAMPLES)].find(
      (sample) => !outside(records, sample).length,
    ) ?? preferred
  );
}
const identityLabel = (record: LabRecord) =>
  `asfound-${createHash("sha256").update(identity(record)).digest("hex").slice(0, 20)}`;
const RECORD_IDENTITY_LABEL = /^asfound-[0-9a-f]{20}$/;
const EVENT_IDENTITY_LABEL = /^asfound-event-[0-9a-f]{24}$/;
const NOTICE_IDENTITY_LABEL = /^asfound-notice-[0-9a-f]{24}$/;

function nonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function exactObjectKeys(value: unknown, expected: string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index]))
    return undefined;
  return record;
}

function noticeDraftProperty(value: unknown) {
  const record = exactObjectKeys(value, [
    "calibrationIssueId",
    "draft",
    "hash",
    "lotId",
    "lotIssueId",
    "revision",
    "version",
  ]);
  if (!record || record.version !== 1 || record.draft !== true) return undefined;
  if (
    ![
      record.lotId,
      record.lotIssueId,
      record.calibrationIssueId,
      record.hash,
      record.revision,
    ].every(nonEmptyText)
  )
    return undefined;
  return {
    calibrationIssueId: record.calibrationIssueId as string,
    hash: record.hash as string,
    revision: record.revision as string,
  };
}

function evidenceIdentity(value: unknown) {
  const record = exactObjectKeys(value, ["calibrationIssueId", "hash", "revision"]);
  if (
    !record ||
    ![record.calibrationIssueId, record.hash, record.revision].every(nonEmptyText)
  )
    return undefined;
  return {
    calibrationIssueId: record.calibrationIssueId as string,
    hash: record.hash as string,
    revision: record.revision as string,
  };
}

function noticeWithdrawalProperty(
  value: unknown,
  draft: { calibrationIssueId: string; hash: string; revision: string },
): boolean {
  const record = exactObjectKeys(value, ["original", "superseding", "version"]);
  if (!record || record.version !== 1) return false;
  const original = evidenceIdentity(record.original);
  const superseding = evidenceIdentity(record.superseding);
  if (!original || !superseding) return false;
  return (
    original.calibrationIssueId === draft.calibrationIssueId &&
    original.hash === draft.hash &&
    original.revision === draft.revision
  );
}

/** Bind a pre-upgrade lab without a persisted generation to its saved mappings. */
export function legacyResetGeneration(records: MappedRecord[]): string {
  return createHash("sha256")
    .update(canonical(records.map(({ record, issueId }) => [
      identity(record),
      issueId ?? null,
    ])))
    .digest("hex");
}

export interface LabSnapshot {
  revision: string;
  settings: SiteSettings;
  records: MappedRecord[];
  lab: Lab;
  failures: { id: string; issueId: string; issueKey?: string }[];
  guardBandRepairs?: { lotId: string; instrumentId: string }[];
  unavailableOnsetIds?: string[];
  onsetReapprovalIds?: string[];
}

export interface MeasurementSavePending {
  measurementSave: "reconciling";
}

interface MeasurementConfirmation {
  deadline: number;
  expired: boolean;
  cacheWrite?: Promise<void>;
  /** Secondary correction confirmation; waits for the records write and never decides the save result. */
  correctionWrite?: Promise<void>;
  validation?: MeasurementValidation;
}

interface MeasurementValidation {
  key: string;
  inputs: ReturnType<typeof measurementValidationInputs>;
  reports: ReadonlyMap<string, LookBackReport>;
}

const measurementViews = new WeakMap<LabSnapshot, MeasurementValidation>();

function measurementValidationInputs({ lab, settings, records, failures }: LabSnapshot) {
  return [lab, settings.policy, records, failures] as const;
}

function measurementValidationKey(inputs: MeasurementValidation["inputs"]): string {
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

function matchesMeasurementValidation(
  prior: MeasurementValidation,
  inputs: MeasurementValidation["inputs"],
  key: string,
): boolean {
  // The hash checks byte order; strict equality also distinguishes values
  // that JSON can collapse (for example -0 and 0).
  return prior.key === key && isDeepStrictEqual(prior.inputs, inputs);
}

function invalidGuardBand(
  value: Pick<Measurement, "lower" | "upper" | "decisionRule">,
): boolean {
  return (
    value.decisionRule.kind === "guarded" &&
    Number.isFinite(value.decisionRule.guardBand) &&
    value.decisionRule.guardBand >= 0 &&
    !guardBandFits(value.lower, value.upper, value.decisionRule.guardBand)
  );
}

/** Whether a reading at this instrument and time falls in a look-back's exposure windows. */
function inCorrectionLookBack(
  report: LookBackReport,
  instrumentId: string,
  at: string,
): boolean {
  const time = Date.parse(at);
  return report.exposures.some((exposure) => {
    if (exposure.instrumentId !== instrumentId) return false;
    if (exposure.from !== null) {
      const from = Date.parse(exposure.from);
      // The failed calibration's own window excludes its start; every
      // traceability window derived from a calibration includes it.
      if (exposure.path.length > 1 ? time < from : time <= from) return false;
    }
    return exposure.to === null || time <= Date.parse(exposure.to);
  });
}

export const GUARD_BAND_REPAIR =
  "The agreed guard band exceeds half the recorded limits. Open Record edit to correct the lot specification and its matching measurements before running or approving evidence.";

export function snapshotRevision({
  settings,
  lab,
  records,
  failures,
}: Omit<LabSnapshot, "revision">): string {
  // Gate status ids do not change the evidence or its computed verdicts.
  const evidenceSettings = { ...settings };
  delete evidenceSettings.releaseStatusIds;
  return createHash("sha256")
    .update(
      canonical({
        settings: evidenceSettings,
        lab,
        records,
        failures,
        calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
      }),
    )
    .digest("hex");
}

function calculationReportIdentity(report: LookBackReport): string {
  const { readingTraces: _traces, exposures, ...calculation } = report;
  return canonical({
    ...calculation,
    exposures: exposures.map(({ calibrationId: _calibrationId, ...entry }) => entry),
  });
}

/**
 * The Lab page reply: the saved-policy look-back of every failed calibration,
 * or why it cannot be computed.
 */
export interface LabView extends LabSnapshot {
  lookBacks: ({ failureId: string } & (
    | { report: LookBackReport }
    | { error: string }
  ))[];
}

/**
 * Empty while a record is unready, and an error per failure the engine
 * rejects, so the Lab page still loads to repair the records.
 */
export function labView(snapshot: LabSnapshot): LabView {
  const ready = snapshot.records.every((entry) => entry.ready);
  const validation = measurementViews.get(snapshot);
  measurementViews.delete(snapshot);
  let reports: MeasurementValidation["reports"] | undefined;
  if (validation) {
    const inputs = measurementValidationInputs(snapshot);
    if (matchesMeasurementValidation(validation, inputs, measurementValidationKey(inputs)))
      reports = validation.reports;
  }
  return {
    ...snapshot,
    lookBacks: ready
      ? snapshot.failures.flatMap<LabView["lookBacks"][number]>((failure) => {
          if (snapshot.unavailableOnsetIds?.includes(failure.id))
            return [{ failureId: failure.id, error: "The saved onset is unavailable. Open its calibration panel to propose restoration." }];
          if (snapshot.guardBandRepairs?.length)
            return [{ failureId: failure.id, error: GUARD_BAND_REPAIR }];
          const calibration = snapshot.lab.calibrations.find(
            (entry) => entry.id === failure.id,
          );
          if (!calibration) return [];
          try {
            return [
              {
                failureId: failure.id,
                report: reports?.get(failure.id) ?? engineCalculation(
                  reportForCalibration,
                  snapshot.lab,
                  calibration,
                  snapshot.settings.policy,
                ),
              },
            ];
          } catch (error: unknown) {
            const mapped = evidenceError(error);
            return [
              {
                failureId: failure.id,
                error:
                  mapped instanceof Error
                    ? mapped.message
                    : "The look-back could not be computed.",
              },
            ];
          }
        })
      : [],
  };
}

export interface PanelSnapshot extends LabSnapshot {
  calibrationId?: string;
  onsetRecovery?: true;
  onsetNeedsReapproval?: true;
  report: LookBackReport | null;
  reports: Record<Model, LookBackReport> | null;
  lots: { id: string; issueId?: string; issueKey?: string }[];
}

/**
 * Serialized UTF-8 bytes of evidence text (computed and remote) that one panel
 * response carries: the size of one complete remote handoff.
 */
export const PANEL_EVIDENCE_BYTES = 262_144;
const PANEL_RECEIPTS_PER_PAGE = 8;
const PANEL_RECEIPT_CONCURRENCY = 4;
const PANEL_EVIDENCE_TIMEOUT_MS = 8_000;

/** A stored remote input as the panel carries it. */
export interface PanelEvidenceInput extends EvidenceText {
  /**
   * Present when only a prefix is carried; the `storedEvidence` resolver
   * returns the complete input. Counts are in characters (code points);
   * `headlineCharacters` is present when the headline is cut too.
   */
  shortened?: {
    receipt: string;
    characters: number;
    headlineCharacters?: number;
  };
}

/** The stored evidence for one run hash of a work item, as the panel carries it. */
export interface StoredEvidence {
  hash: string;
  /** Forge's computed evidence for its saved run; whole for the current run when it fits. */
  computed?: string;
  /** Present when `computed` is a prefix; the `storedEvidence` resolver without a receipt returns it whole. */
  computedShortened?: { characters: number };
  /** Authenticated remote evidence with its context and citations, verbatim or marked as shortened. */
  inputs: PanelEvidenceInput[];
  confirmers: string[];
}

/** One complete stored text fetched on demand: a remote input, or a run's computed evidence. */
export type FullEvidence = EvidenceText | { computed: string };

const serializedBytes = (text: string) =>
  Buffer.byteLength(JSON.stringify(text), "utf8") - 2;

/** The longest prefix whose serialized text fits in `bytes`, never ending inside a surrogate pair. */
function prefixWithin(text: string, bytes: number): string {
  const whole = (length: number) =>
    /[\uD800-\uDBFF]/.test(text.charAt(length - 1)) ? length - 1 : length;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (serializedBytes(text.slice(0, whole(middle))) <= bytes) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, whole(low));
}

export interface EvidencePage {
  evidence: StoredEvidence[];
  evidenceCursor?: string;
}

export interface LotContext {
  lotId: string;
  status: string;
  statusId?: string;
  held: boolean;
  approval:
    | "none"
    | "awaiting"
    | "current"
    | "stale"
    | "repair"
    | "resume-approval"
    | "approval-interrupted";
  holdRenewalAvailable: boolean;
  fictionalHolder: boolean;
  changes: string[];
  releaseBlocked?: boolean;
  /** Why every Containment action on this lot is blocked, when it is. */
  blocked?: string;
  /** The Lab revision that lot actions bind to; present only when every source is visible. */
  revision?: string;
  sources: {
    issueId: string;
    issueKey: string;
    calibrationId: string;
    readings: LookBackReport["results"];
    heldSource: boolean;
    approvedSource: boolean;
    onsetNeedsReapproval?: true;
    /** The authorized sample evidence confirms the unpinned two-reading exchange. */
    heroCorrectionApplied?: true;
    /** A completed second-person signature is recorded on this source's hold. */
    priorApproval?: true;
    /** The lot's Jira hold marker no longer matches this source's primary hold. */
    markerMismatch?: true;
    /** The authorized sample notice is absent or its latest draft was withdrawn. */
    heroNoticeResolved?: true;
    approval?: LotContext["approval"];
    readingsUnavailable?: boolean;
    /** The source's saved-policy look-back hash that Hold and Approve bind to. */
    hash?: string;
    /** The source no longer flags the lot, so its hold can only be cleared. */
    clearable?: true;
    maySign?: boolean;
    /** Why the viewer cannot approve this source's hold. */
    signReason?: string;
    /** The instruments behind the readings, for the resolution note. */
    instruments?: Instrument[];
  }[];
}

export interface PanelView extends PanelSnapshot, EvidencePage {
  lotContext?: LotContext;
}

export interface EvidenceVisibility {
  actor?: string;
  issues: ReadonlyMap<string, JiraIssue>;
  readIssue(id: string): Promise<JiraIssue>;
  verifySnapshot(value: LabSnapshot): Promise<void>;
  jira: Pick<Jira, "evidenceHandoff" | "evidenceComment" | "evidenceReceipts">;
}

export type LotVisibility = Pick<EvidenceVisibility, "actor" | "readIssue">;

export type GraphRelation = "linked" | "same-parent" | "two-hops";

export interface OnsetCandidate {
  issueKey: string;
  date: string;
  dateSource: "asfound-event" | "due date" | "created";
  summary: string;
  source: "jira-link" | "teamwork-graph";
  /** How Teamwork Graph reached a graph-only item; absent when directly linked. */
  graphSource?: GraphRelation;
  fingerprint?: string;
}

function onsetFingerprint({ issueId, issueKey, date, summary }: OnsetCandidate & { issueId: string }) {
  return createHash("sha256").update(canonical({ issueId, issueKey, date, summary })).digest("hex");
}

export interface CheckProposalView {
  issueId: string;
  issueKey: string;
  hash: string;
  proposal: CheckProposal;
  accepted: boolean;
}

const proposalHash = (proposal: CheckProposal) =>
  createHash("sha256").update(canonical(proposal)).digest("hex");

export function assertFiniteEvidence(value: unknown): void {
  if (typeof value === "number" && !Number.isFinite(value))
    throw appError(APP_ERROR_CODE,
      "The proposed metrology produces non-finite evidence. Check its uncertainty, coverage and comparison load.",
    );
  if (value && typeof value === "object")
    for (const entry of Object.values(value)) assertFiniteEvidence(entry);
}

export function validateLabEdit({
  lab,
  settings,
  records = [],
}: Pick<LabSnapshot, "lab" | "settings"> &
  Partial<Pick<LabSnapshot, "records">>,
  keepReportsFor?: ReadonlySet<string>,
): Map<string, LookBackReport> {
  if (
    records.some(
      ({ record }) =>
        record.kind === "lot" &&
        record.data.specifications.some(invalidGuardBand),
    )
  )
    throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
  engineCalculation(validateCalibrations, lab);
  const validationLab = keepReportsFor ? labWithDistinctReadings(lab) : lab;
  const reports = new Map<string, LookBackReport>();
  for (const calibration of lab.calibrations) {
    const keep = !keepReportsFor || keepReportsFor.has(calibration.id);
    const report = engineCalculation(reportForCalibration, keep ? lab : validationLab, calibration, settings.policy);
    assertFiniteEvidence(report);
    if (keep) reports.set(calibration.id, report);
  }
  return reports;
}

function labWithDistinctReadings(lab: Lab): Lab {
  const ids = new Set<string>();
  const readings = new Map<string, Measurement>();
  for (const row of lab.measurements) {
    if (ids.has(row.id)) return lab; // The engine uses ids to collect scope hits.
    ids.add(row.id);
    const { id: _id, ...reading } = row;
    const key = canonical(reading);
    if (!readings.has(key)) readings.set(key, row);
  }
  // For finite-evidence checks only: lookBack matches rows independently by
  // instrument and time and rejudge uses no other readings or the row id for
  // metrology. Counts and membership can differ, so never retain these reports.
  return readings.size === lab.measurements.length
    ? lab
    : { ...lab, measurements: [...readings.values()] };
}

function validateMeasurementEdit(
  snapshot: LabSnapshot,
  confirmation?: MeasurementConfirmation,
): MeasurementValidation {
  const inputs = measurementValidationInputs(snapshot);
  const key = measurementValidationKey(inputs);
  const prior = confirmation?.validation;
  if (prior && matchesMeasurementValidation(prior, inputs, key)) return prior;
  const failures = new Set(snapshot.failures.map(({ id }) => id));
  // A changed authoritative snapshot takes the original full validation path.
  const reports = validateLabEdit(snapshot, confirmation ? undefined : failures);
  for (const id of reports.keys())
    if (!failures.has(id)) reports.delete(id);
  return { key, inputs, reports };
}

function byTime(a: { at: string; id: string }, b: { at: string; id: string }): number {
  return a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b);
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

class NotebookConflictError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    markDeliberate(this);
  }
}

/** Orders a lab's records for calculation, so report hashes do not depend on storage order. */
export function orderForCalculation(lab: Lab): void {
  lab.instruments.sort(byId);
  lab.calibrations.sort(byTime);
  lab.measurements.sort(byTime);
  lab.checks?.sort(byTime);
}

export function sampleRecords(sample: Sample = DEFAULT_SAMPLE): LabRecord[] {
  const lab = sample.lab();
  const { failure } = sample;
  const records: LabRecord[] = [
    ...lab.instruments.map(
      (data): LabRecord => ({
        version: 1,
        kind: "instrument",
        sample: true,
        data,
      }),
    ),
    ...lab.calibrations.map(
      (data): LabRecord => ({
        version: 1,
        kind: "calibration",
        sample: true,
        data,
      }),
    ),
    {
      version: 1,
      kind: "calibration",
      sample: true,
      data: {
        id: sample.failureId,
        instrumentId: failure.instrumentId,
        at: failure.at,
        asFound: failure.asFound,
        asFoundU: failure.asFoundU,
        k: failure.k,
        link: sample.failureLink,
        result: "fail",
        adjusted: false,
      },
    },
  ];
  for (const id of [...new Set(lab.measurements.map((row) => row.lot))]) {
    const rows = lab.measurements.filter((row) => row.lot === id);
    const instrumentIds = [...new Set(rows.map((row) => row.instrumentId))];
    records.push({
      version: 1,
      kind: "lot",
      sample: true,
      data: {
        id,
        customer: rows[0].customer!,
        shipped: rows[0].shipped ?? false,
        instrumentIds,
        specifications: instrumentIds.map((instrumentId) => {
          const row = rows.find(
            (measurement) => measurement.instrumentId === instrumentId,
          )!;
          return {
            instrumentId,
            lower: row.lower,
            upper: row.upper,
            U: row.U,
            k: row.k ?? 2,
            decisionRule: row.decisionRule,
          };
        }),
      },
    });
  }
  return records.map(parseRecord);
}

type Notebook = Pick<
  Database,
  | "getSettings"
  | "saveSettings"
  | "getSampleChoice"
  | "getSampleOperation"
  | "setSampleChoice"
  | "isSampleCreating"
  | "finishSampleCreation"
  | "isResetting"
  | "setResetting"
  | "listRecords"
  | "putRecord"
  | "deleteRecord"
  | "listMeasurements"
  | "putMeasurements"
  | "listChecks"
  | "putChecks"
  | "deleteCheck"
  | "getRun"
  | "listRuns"
  | "saveRun"
  | "claimEvidencePost"
  | "acknowledgeEvidencePost"
  | "releaseEvidencePost"
  | "listRunComments"
  | "listEvidenceClaims"
  | "listEvidenceInputs"
  | "getEvidenceInput"
  | "saveEvidenceConfirmers"
  | "listEvidenceConfirmers"
  | "deleteEvidence"
  | "lotCustomerConflicts"
  | "preserveLotCustomerConflict"
  | "clearLotCustomerConflict"
  | "putResults"
  | "leaseSecondsRemaining"
  | "acquireLease"
  | "releaseLease"
  | "reset"
> &
  Partial<
    Pick<
      Database,
      | "getSampleEvents"
      | "putSampleEvents"
      | "getContainment"
      | "putContainment"
      | "getContainments"
      | "reconcileProbe"
      | "saveReconcileStamp"
    >
  >;

function targets(record: LabRecord): string[] {
  if (record.kind === "calibration")
    return [
      record.data.instrumentId,
      ...(record.data.standardId ? [record.data.standardId] : []),
    ];
  if (record.kind === "lot") return record.data.instrumentIds;
  return [];
}

/** Names the sample setup step on a Jira refusal, so the admin reply says where Create stopped. */
async function sampleStep<T>(step: SampleStep, run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (error: unknown) {
    if (error instanceof JiraError) error.step ??= step;
    throw error;
  }
}

function pendingMirror(entry: MappedRecord, settings: SiteSettings): boolean {
  return (
    settings.recordsMode === "forge-storage" &&
    !entry.ready &&
    !entry.issueId &&
    entry.record.kind === "calibration" &&
    entry.record.data.result === "fail"
  );
}

export class LabService {
  constructor(
    private readonly db: Notebook,
    private readonly jira: Jira,
    private readonly sample: Sample = DEFAULT_SAMPLE,
    private readonly optional: readonly SampleId[] = OPTIONAL_SAMPLES,
    private readonly leaseWaitMs = LEASE_WAIT_MS,
  ) {}

  private eventStore(site: string) {
    const get = this.db.getSampleEvents?.bind(this.db);
    const put = this.db.putSampleEvents?.bind(this.db);
    if (!get || !put)
      throw appError(APP_ERROR_CODE,
        "SQL event ownership storage is unavailable. No event work items were changed.",
      );
    return {
      get: (issueId: string) => get(site, issueId),
      put: (issueId: string, setup: unknown) => put(site, issueId, setup),
    };
  }

  /** The containment store, when this notebook provides one (the Forge database does). */
  private containmentStore() {
    const get = this.db.getContainment?.bind(this.db);
    const put = this.db.putContainment?.bind(this.db);
    return get && put ? { getContainment: get, putContainment: put } : undefined;
  }

  async settings(site: string): Promise<SiteSettings> {
    const settings = await this.db.getSettings(site);
    if (!settings) throw appError(APP_ERROR_CODE, SETUP_REQUIRED);
    return settings;
  }

  async configure(
    site: string,
    value: unknown,
    recordsMode: SiteSettings["recordsMode"],
    expectedVersion: string | null,
    started = Date.now(),
  ): Promise<void> {
    const owner = randomUUID();
    if (
      !(await acquireSampleLease(
        this.db,
        site,
        owner,
        WRITE_LEASE_SECONDS,
        userLeaseWaitMs(started, this.leaseWaitMs),
      ))
    )
      throw appError(APP_ERROR_CODE,
        "Lab setup or another operation is running; retry shortly.",
      );
    try {
      if (await this.db.isResetting(site))
        throw appError(APP_ERROR_CODE, "Finish the sample reset before changing settings.");
      const previous = await this.db.getSettings(site);
      // Check under the same lease that serializes settings writes.
      if (expectedVersion !== settingsVersion(previous))
        throw appError(APP_ERROR_CODE, SETTINGS_CHANGED);
      const input =
        value !== null && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).filter(([key]) => key !== "releaseStatusIds"),
            )
          : value;
      const settings = parseSettings(input);
      settings.recordsMode = recordsMode;
      if (
        previous?.releaseStatusIds !== undefined &&
        sameReleaseScope(previous, settings)
      )
        settings.releaseStatusIds = previous.releaseStatusIds;
      const project = await this.jira.project(settings.projectId);
      if (project.projectTypeKey !== "software")
        throw appError(APP_ERROR_CODE,
          "Choose a Jira software space.",
        );
      if (
        !project.issueTypes?.some(
          (type) => type.id === settings.issueTypeId && !type.subtask,
        )
      )
        throw appError(APP_ERROR_CODE,
          "Choose an existing non-subtask work-item type in this software space.",
        );
      if (
        !(await this.jira.linkTypes()).some(
          (type) => type.id === settings.linkTypeId,
        )
      )
        throw appError(APP_ERROR_CODE, "Choose an existing work-item link type.");
      const records = await this.db.listRecords(site);
      if (
        (records.length || (await this.db.isSampleCreating(site))) &&
        previous &&
        (previous.projectId !== settings.projectId ||
          previous.issueTypeId !== settings.issueTypeId ||
          previous.linkTypeId !== settings.linkTypeId ||
          previous.recordsMode !== settings.recordsMode)
      )
        throw appError(APP_ERROR_CODE,
          "Reset the existing sample before changing its space, types or record storage mode.",
        );
      // The sample hold is bound to the evidence in between its two Create
      // steps; a change of policy or release status would make it stale.
      if (
        previous &&
        (await this.db.isSampleCreating(site)) &&
        (previous.policy !== settings.policy ||
          previous.releaseStatus !== settings.releaseStatus)
      )
        throw appError(APP_ERROR_CODE,
          "Finish creating the sample lab before changing the policy or release status.",
        );
      await this.db.saveSettings(site, settings);
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async createSample(
    site: string,
    requested?: Sample,
    request?: (
      | { operation: string; optionalSetup?: boolean }
      | { projectId: string; repair?: boolean }
    ) & { pauseAfterEvidence?: boolean },
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    expectedSettingsVersion?: string | null,
  ): Promise<
    | { done: false; message: string; operation: string }
    | { done: true; message: string; failureIssueKey?: string }
  > {
    const owner = randomUUID();
    const cooldownLease = "sample-create-rate-limit";
    if (!(await this.db.acquireLease(site, "sample", owner, WRITE_LEASE_SECONDS)))
      throw appError(APP_ERROR_CODE,
        "Sample setup is already running. Retry after it finishes.",
      );
    try {
      const settings = await this.settings(site);
      if (expectedSettingsVersion !== undefined && expectedSettingsVersion !== settingsVersion(settings))
        throw appError(APP_ERROR_CODE, SETTINGS_CHANGED);
      if (await this.db.isResetting(site))
        throw appError(APP_ERROR_CODE, "Finish the sample reset before creating it again.");
      const activeOperation = await this.db.getSampleOperation(site);
      const optionalSetup = request && "operation" in request && request.optionalSetup;
      if (
        request &&
        "operation" in request &&
        (optionalSetup
          ? activeOperation || request.operation !== await this.db.getSampleOperation(site, true)
          : request.operation !== activeOperation)
      )
        throw appError(APP_ERROR_CODE,
          "This sample setup is no longer active. Reload to check the current sample.",
        );
      if (
        request &&
        "projectId" in request &&
        request.projectId !== settings.projectId
      )
        throw appError(APP_ERROR_CODE,
          "The saved software space changed. Reload before creating the sample lab.",
        );
      const cooldown = await this.db.leaseSecondsRemaining(site, cooldownLease);
      if (cooldown > 0)
        throw appError(APP_ERROR_CODE,
          `Jira's rate limit is still active. Retry Create sample lab in ${cooldown} seconds.`,
        );
      const existing = await this.db.listRecords(site);
      const savedChoice = await this.db.getSampleChoice(site);
      if (optionalSetup) {
        const sample = SAMPLES["mass-v3"];
        if (savedChoice !== "mass-v3")
          throw appError(APP_ERROR_CODE, "Reload Setup to confirm the current mass-v3 sample.");
        const snapshot = await this.readSnapshot(site);
        await verifySnapshot?.(snapshot);
        const failure = snapshot.failures.find(({ id }) => id === sample.failureId);
        if (
          !failure || !matchesFixtureEvidence(snapshot, failure.issueId) ||
          !matchesFixtureCalibration(await this.jira.issue(failure.issueId), settings.projectId, failure.issueId)
        )
          throw appError(APP_ERROR_CODE, "Only the fictional mass-v3 sample supports optional setup. Review the current evidence in Look-back.");
        const message = await this.advanceSampleFixtures(site, settings, existing, sample, snapshot);
        return message
          ? { done: false, message, operation: request.operation }
          : { done: true, message: "Optional sample setup complete." };
      }
      if (savedChoice && !Object.hasOwn(SAMPLES, savedChoice))
        throw appError(APP_ERROR_CODE,
          "The saved sample is unavailable. Reset the sample lab before choosing another.",
        );
      const savedSample = savedChoice
        ? SAMPLES[savedChoice as SampleId]
        : sampleOf(existing, this.sample);
      if (
        request &&
        "repair" in request &&
        request.repair &&
        (!existing.length || requested !== savedSample)
      )
        throw appError(APP_ERROR_CODE, "This saved sample is no longer available to repair.");
      const sample = requested ?? savedSample;
      const sampleId = Object.entries(SAMPLES).find(
        ([, value]) => value.failureId === sample.failureId,
      )?.[0];
      if (!sampleId) throw appError(APP_ERROR_CODE, "Choose a registered sample lab.");
      if (
        sampleId === "thermal" &&
        this.sample !== SAMPLES.thermal &&
        !this.optional.includes("thermal")
      )
        throw appError(APP_ERROR_CODE,
          "This sample is no longer available for Create. Use Reset sample lab to choose an available sample.",
        );
      if (
        ((activeOperation || existing.length) &&
          savedSample.failureId !== sample.failureId) ||
        this.holdsAnotherSample(existing, sample)
      ) {
        await this.recoverLostCreates(site, settings, existing);
        throw appError(APP_ERROR_CODE,
          "The notebook holds records of another sample. Reset sample lab, then create it again.",
        );
      }
      if (existing.length === 0) {
        const earlierRefusal = await sampleStep("earlier-sample check", this.earlierSampleRefusal(settings));
        if (earlierRefusal) throw appError(APP_ERROR_CODE, earlierRefusal);
      }
      const operationId = activeOperation ?? owner;
      if (!activeOperation)
        await this.db.setSampleChoice(site, sampleId, operationId);
      const records = sampleRecords(sample).map(
        (record) =>
          existing.find((entry) => identity(entry.record) === identity(record))
            ?.record ?? record,
      );
      const next = records.find(
        (record) =>
          !existing.some(
            (entry) =>
              identity(entry.record) === identity(record) &&
              entry.ready &&
              (record.kind !== "instrument" || entry.issueId),
          ),
      );
      if (next) {
        const previous = existing.find(
          (entry) => identity(entry.record) === identity(next),
        );
        const mirror =
          settings.recordsMode === "jira" ||
          next.kind === "lot" ||
          next.kind === "instrument" ||
          (next.kind === "calibration" && next.data.result === "fail");
        let issueId = previous?.issueId;
        let issueKey = previous?.issueKey;
        if (previous && pendingMirror(previous, settings)) {
          const recovered = await this.failureMirror(
            site,
            settings,
            previous,
            previous.record,
          );
          issueId = recovered.issueId;
          issueKey = recovered.issueKey;
        }
        if (mirror && !issueId) {
          const found = await sampleStep("sample search", this.findSampleItem(settings, next));
          if (found) {
            issueId = found.id;
            issueKey = found.key;
          } else {
            if (previous && !previous.ready)
              throw appError(APP_ERROR_CODE,
                "A previous work-item create has an unknown outcome. Wait for Jira search to index it and retry Create sample lab before resetting.",
              );
            // A definitive Jira refusal has no Jira side effect: release the
            // pending claim (or restore the previous record) even when SQL
            // drops an acknowledgement, so a refused create cannot strand it.
            const releaseClaim = async () => {
              for (let attempt = 0; ; attempt++) {
                try {
                  if (previous)
                    await this.db.putRecord(
                      site,
                      previous.record,
                      previous.issueId,
                      previous.issueKey,
                      previous.ready,
                    );
                  else
                    await this.db.deleteRecord(site, next.kind, next.data.id);
                  return;
                } catch (error: unknown) {
                  if (attempt >= 3) throw error;
                }
              }
            };
            try {
              await this.db.putRecord(site, next);
            } catch (error: unknown) {
              const claim = (await this.db.listRecords(site)).find(
                (entry) => identity(entry.record) === identity(next),
              );
              if (
                claim &&
                !claim.ready &&
                !claim.issueId &&
                canonical(claim.record) === canonical(next)
              )
                await releaseClaim();
              throw error;
            }
            let created: { id: string; key: string };
            try {
              created = await sampleStep("work-item create", this.jira.create(
                settings.projectId,
                settings.issueTypeId,
                next,
                identityLabel(next),
              ));
            } catch (error: unknown) {
              if (
                error instanceof JiraError &&
                [400, 401, 403, 422, 429].includes(error.status)
              )
                await releaseClaim();
              throw error;
            }
            issueId = created.id;
            issueKey = created.key;
          }
          await this.db.putRecord(site, next, issueId, issueKey);
        }
        if (issueId && settings.recordsMode === "jira") {
          const issue = await sampleStep("work-item read", this.jira.issue(issueId));
          for (const target of targets(next)) {
            const mapped = existing.find(
              (entry) =>
                entry.record.kind === "instrument" &&
                entry.record.data.id === target,
            );
            if (!mapped?.issueId)
              throw appError(APP_ERROR_CODE,
                `Create the instrument ${target} before its calibration or lot.`,
              );
            await sampleStep("work-item link", this.jira.link(issue, mapped.issueId, settings.linkTypeId));
          }
        }
        await this.db.putRecord(
          site,
          previous?.record ?? next,
          issueId,
          issueKey,
          true,
        );
        return {
          done: false,
          message: `Created ${next.kind} ${next.data.id}.`,
          operation: operationId,
        };
      }
      const lab = sample.lab();
      for (const instrumentId of new Set(
        sample.events.map((event) => event.instrumentId),
      )) {
        const standard = existing.find(
          (entry) =>
            entry.record.kind === "instrument" &&
            entry.record.data.id === instrumentId,
        );
        if (!standard?.issueId)
          throw appError(APP_ERROR_CODE,
            "The event standard has no work item. Retry sample setup.",
          );
        const event = await sampleStep("sample events", this.jira.seedEvents(
          standard.issueId,
          settings.projectId,
          settings.issueTypeId,
          settings.linkTypeId,
          sample.events.filter((event) => event.instrumentId === instrumentId),
          this.eventStore(site),
        ));
        if (event)
          return {
            done: false,
            message: `Linked dated sample event: ${event.summary}.`,
            operation: operationId,
          };
      }
      const stored = new Set(
        (await this.db.listMeasurements(site)).map((row) => row.id),
      );
      await this.db.putMeasurements(
        site,
        lab.measurements
          .filter((row) => !stored.has(row.id))
          .map((row) => {
            const lot = existing.find(
              (entry) =>
                entry.record.kind === "lot" && entry.record.data.id === row.lot,
            );
            if (!lot?.issueId)
              throw appError(APP_ERROR_CODE, `Lot ${row.lot} has no work item.`);
            return { lotIssueId: lot.issueId, row };
          }),
      );
      const checks = new Set(
        (await this.db.listChecks(site)).map((row) => row.id),
      );
      await this.db.putChecks(
        site,
        (lab.checks ?? []).filter((row) => !checks.has(row.id)),
      );
      if (request?.pauseAfterEvidence && sampleId === "mass-v3") {
        const snapshot = await this.readSnapshot(site);
        await verifySnapshot?.(snapshot);
        await this.db.finishSampleCreation(site);
        const store = this.containmentStore();
        if (store) {
          try {
            await recordEvidenceRevision(store, site, snapshot.revision);
          } catch (error: unknown) {
            console.error(
              "Evidence revision time mark failed; the sample is ready:",
              errorSummary(error),
            );
          }
        }
        return {
          done: true,
          message: "Investigation ready. Open it now or finish the optional sample setup.",
        };
      }
      const message = await this.advanceSampleFixtures(site, settings, existing, sample);
      if (message) return { done: false, message, operation: operationId };
      await this.db.finishSampleCreation(site);
      const store = this.containmentStore();
      if (store) {
        try {
          const snapshot = await this.readSnapshot(site);
          await recordEvidenceRevision(store, site, snapshot.revision);
        } catch (error: unknown) {
          console.error(
            "Evidence revision time mark failed; the sample is ready:",
            errorSummary(error),
          );
        }
      }
      return {
        done: true,
        message: `${records.length} records and ${lab.measurements.length} measurements ready. The failed calibration is ready for look-back.`,
        failureIssueKey: existing.find((entry) => entry.record.data.id === sample.failureId)?.issueKey,
      };
    } catch (error: unknown) {
      if (
        error instanceof JiraError &&
        error.retryAfterSeconds !== undefined &&
        error.retryAfterSeconds > 0
      ) {
        // UNIX_TIMESTAMP() truncates to seconds. Round the lease up so that
        // it cannot expire before the end of Jira's promised backoff.
        await this.db.acquireLease(
          site,
          cooldownLease,
          owner,
          error.retryAfterSeconds + 1,
        );
      }
      throw error;
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  private async advanceSampleFixtures(
    site: string,
    settings: SiteSettings,
    existing: MappedRecord[],
    sample: Sample,
    snapshot?: LabSnapshot,
  ): Promise<string | undefined> {
    const failure = existing.find(
      (entry) => entry.record.data.id === sample.failureId,
    );
    // Bind and publish on separate calls. An intervening edit must never
    // publish the earlier evidence, even when both versions are sample data.
    const fixtureLot = existing.find(
      (entry) =>
        entry.record.kind === "lot" &&
        entry.record.data.id === FIXTURE_HOLD_LOT,
    );
    const store = this.containmentStore();
    if (store && failure?.issueId && failure.issueKey && fixtureLot?.issueId) {
      const saved = await store.getContainment(site, fixtureLot.issueId);
      const deps = { db: store, jira: this.jira };
      const hold = saved?.hold;
      const unfinishedFixture = hold?.by === FIXTURE_HOLDER && !hold.ready;
      const upgradeReason = unfinishedFixture
        ? calculationUpgradeReason(hold)
        : "";
      if (!hold || unfinishedFixture) {
        if (hold?.signer)
          throw appError(APP_ERROR_CODE, "The person who started approving this hold must finish its interrupted approval.");
        const current = await startFixtureHold(
          deps,
          site,
          this.panelSnapshot(snapshot ?? await this.readSnapshot(site), failure.issueId),
          failure.issueId,
          sample.failureId,
        );
        if (current && (!hold || upgradeReason))
          return `Bound the sample hold on lot ${FIXTURE_HOLD_LOT} to the current look-back.`;
        if (unfinishedFixture) {
          if (!current || !(await finishFixtureHold(deps, site, current, failure.issueKey, settings.projectId)))
            throw appError(APP_ERROR_CODE,
              `${upgradeReason}Open the source Look-back and use Repair hold on lot ${FIXTURE_HOLD_LOT}, then resume sample setup.`,
            );
          return `Placed the hold on lot ${FIXTURE_HOLD_LOT} as the fictional sample technician, so you can approve it.`;
        }
      }
    }
    // The sample ticket that dates the onset is proposed by the same
    // fictional technician; the judge approves it as the second person.
    // One Jira read: the ticket the event ledger recorded for the event.
    const onsetEvent = sample.events.find((entry) => entry.kind === "asset tag");
    const eventStandard = existing.find(
      (entry) =>
        entry.record.kind === "instrument" &&
        entry.record.data.id === onsetEvent?.instrumentId,
    );
    if (store && failure?.issueId && onsetEvent && eventStandard?.issueId) {
      const saved = await store.getContainment(
        site,
        onsetKey(sample.failureId),
      );
      const ledger = saved?.onset
        ? undefined
        : ((await this.eventStore(site).get(eventStandard.issueId)) as
            | { events?: { event?: { id?: string }; issueId?: string }[] }
            | undefined);
      const ticketId = ledger?.events?.find(
        (entry) => entry.event?.id === onsetEvent.id,
      )?.issueId;
      const ticket = ticketId ? await this.jira.issue(ticketId) : undefined;
      const at = (ticket?.properties?.["asfound-event"] as { at?: unknown })
        ?.at;
      if (
        ticket &&
        ticket.id === ticketId &&
        ticket.fields.project.id === settings.projectId &&
        at === onsetEvent.at &&
        typeof ticket.fields.summary === "string" &&
        (await placeFixtureOnsetProposal(store, site, sample.failureId, {
          date: onsetEvent.at,
          issueId: ticket.id,
          issueKey: ticket.key,
          summary: ticket.fields.summary,
        }))
      )
        return "Proposed the dated sample ticket as the onset, as the fictional sample technician, so you can approve it.";
    }
  }

  async resetSample(
    site: string,
    request?: { generation: string } | { operation: string },
    verify?: (settings: SiteSettings, records: MappedRecord[]) => Promise<boolean>,
  ): Promise<
    | { done: false; message: string; operation: string }
    | { done: true; message: string }
  > {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, WRITE_LEASE_SECONDS)))
      throw appError(APP_ERROR_CODE, "Sample setup or reset is already running.");
    try {
      const settings = await this.settings(site);
      let existing = await this.db.listRecords(site);
      const missingMapping = await verify?.(settings, existing);
      const [resetting, generation] = await Promise.all([
        this.db.isResetting(site),
        this.db.getSampleOperation(site, true),
      ]);
      if (request && "operation" in request) {
        if (!resetting || request.operation !== generation)
          throw appError(APP_ERROR_CODE,
            "This sample reset is no longer active. Reload to check the current sample.",
          );
      } else if (
        request &&
        ((resetting && generation) ||
          (!resetting && !generation && !existing.length) ||
          request.generation !== (generation ?? legacyResetGeneration(existing)))
      ) {
        throw appError(APP_ERROR_CODE,
          "The sample lab changed. Reload and confirm Reset for the current sample lab.",
        );
      }
      const operation = (resetting && generation) || owner;
      const expected = sampleIdentities();
      if (existing.some((entry) => !expected.has(identity(entry.record))))
        throw appError(APP_ERROR_CODE,
          "Reset stopped: the notebook contains records outside the app's samples.",
        );
      if (existing.some((entry) => !entry.issueId && !entry.ready)) {
        const recover = missingMapping || [this.sample, ...this.optional.map((id) => SAMPLES[id])].every(
          (sample) => this.holdsAnotherSample(existing, sample),
        );
        if (recover)
          existing = await this.recoverLostCreates(site, settings, existing,
            verify && (async (entry) => { await verify(settings, [entry]); }),
          );
        if (existing.some((entry) => !entry.issueId && !entry.ready))
          throw appError(APP_ERROR_CODE,
            recover
              ? "Reset stopped: a work-item create has an unknown outcome. Wait for Jira search to index it, then retry Reset sample lab."
              : "Reset stopped: a work-item create has an unknown outcome. Retry Create sample lab to recover its issue id before resetting.",
          );
      }
      if (!resetting || !generation)
        await this.db.setResetting(site, true, operation);
      const next = existing.at(-1);
      if (next) {
        if (next.issueId) {
          if (next.record.kind === "instrument")
            await this.jira.removeEvents(
              next.issueId,
              settings.projectId,
              this.eventStore(site),
            );
          const removed = await this.jira.removeSample(next.issueId, next.record);
          await this.db.deleteEvidence(
            site, next.issueId, removed ? undefined : settings.projectId,
          );
        }
        await this.db.deleteRecord(site, next.record.kind, next.record.data.id);
        return {
          done: false,
          message: `Reset ${next.record.kind} ${next.record.data.id}.`,
          operation,
        };
      }
      await this.db.reset(site);
      return { done: true, message: "Sample lab reset. Settings retained." };
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  /** The notebook holds records of a registered sample other than `sample`. */
  private holdsAnotherSample(
    existing: MappedRecord[],
    sample: Sample,
  ): boolean {
    const known = sampleIdentities();
    return outside(existing, sample).some((entry) =>
      known.has(identity(entry.record)),
    );
  }

  /**
   * Refuse Create when the space holds sample work items that the notebook
   * does not map and that carry state from an earlier installation.
   */
  private async earlierSampleRefusal(
    settings: SiteSettings,
  ): Promise<string | undefined> {
    const unknown = await this.jira.findSampleItems(settings.projectId);
    if (!unknown.length) return undefined;
    const eventSetups: EventSetup[] = [];
    for (const issue of unknown) {
      const setup = eventSetupMirror(issue, settings.projectId);
      if (setup) eventSetups.push(setup);
    }
    const blocking: { issue: JiraIssue; stateful: boolean }[] = [];
    const ambiguous: JiraIssue[] = [];
    for (const issue of unknown) {
      const keys = await this.jira.propertyKeys(issue.id);
      const verdict = this.classifySampleItem(issue, keys, settings, eventSetups);
      if (verdict === "notice") continue;
      if (verdict === "ambiguous") {
        ambiguous.push(issue);
        continue;
      }
      blocking.push({ issue, stateful: verdict.stateful });
    }
    if (blocking.some((entry) => entry.stateful)) {
      const example = blocking[0].issue;
      let message = `This space holds Containment sample work items from an earlier installation (${blocking.length}, for example ${example.key || example.id}). Delete them or choose an empty software space, then run guided setup again.`;
      if (ambiguous.length)
        message += ` ${ambiguous.length} other sample-labeled ${ambiguous.length === 1 ? "work item" : "work items"} could not be verified; inspect ${ambiguous.length === 1 ? "it" : "them"} in Jira or choose another space.`;
      return message;
    }
    if (ambiguous.length) {
      const example = ambiguous[0];
      return `This space holds ${ambiguous.length} sample-labeled ${ambiguous.length === 1 ? "work item" : "work items"} whose Containment identity could not be verified (for example ${example.key || example.id}). Inspect ${ambiguous.length === 1 ? "it" : "them"} in Jira or choose another space, then run guided setup again.`;
    }
    return undefined;
  }

  private classifySampleItem(
    issue: JiraIssue,
    keys: readonly string[],
    settings: SiteSettings,
    eventSetups: readonly EventSetup[],
  ): { stateful: boolean } | "notice" | "ambiguous" {
    const labels = issue.fields.labels;
    const properties = issue.properties ?? {};
    const hasKey = (key: string) =>
      keys.includes(key) || Object.hasOwn(properties, key);
    const held = labels.includes(HELD_LABEL);
    const recordLabels = labels.filter((label) => RECORD_IDENTITY_LABEL.test(label));
    const eventLabels = labels.filter((label) => EVENT_IDENTITY_LABEL.test(label));
    const noticeLabels = labels.filter((label) => NOTICE_IDENTITY_LABEL.test(label));
    const eventMarker = labels.includes("asfound-event");
    const draftLabel = labels.includes("asfound-draft-notice");
    const withdrawnLabel = labels.includes("asfound-notice-withdrawn");
    const hasRecord = hasKey("asfound");
    const hasNotice = hasKey("asfound-notice");
    const hasWithdrawal = hasKey("asfound-notice-withdrawal");
    const hasEvent = hasKey("asfound-event");
    const hasEventSetup = hasKey("asfound-event-setup");
    const hasLookback = hasKey("asfound-lookback");
    const hasContainment = hasKey("asfound-containment");
    const hasCheckProposal = hasKey("asfound-check-proposal");
    const noticeLike =
      hasNotice ||
      hasWithdrawal ||
      draftLabel ||
      noticeLabels.length > 0 ||
      withdrawnLabel ||
      labels.includes("asfound-notice-superseded");
    const conflictingNoticeIdentity =
      hasRecord ||
      recordLabels.length > 0 ||
      hasEvent ||
      eventMarker ||
      eventLabels.length > 0 ||
      hasEventSetup ||
      hasLookback ||
      hasContainment ||
      hasCheckProposal ||
      held;
    if (noticeLike) {
      const draft = noticeDraftProperty(properties["asfound-notice"]);
      if (
        draftLabel &&
        noticeLabels.length === 1 &&
        hasNotice &&
        draft &&
        !conflictingNoticeIdentity
      ) {
        const history =
          !hasWithdrawal && !withdrawnLabel
            ? true
            : hasWithdrawal &&
              withdrawnLabel &&
              noticeWithdrawalProperty(properties["asfound-notice-withdrawal"], draft);
        if (history) return "notice";
      }
      return "ambiguous";
    }
    if (hasRecord) {
      let record: LabRecord;
      try {
        record = parseRecord(properties.asfound);
      } catch {
        return "ambiguous";
      }
      const expectedLabel = identityLabel(record);
      if (
        recordLabels.length !== 1 ||
        recordLabels[0] !== expectedLabel ||
        hasEvent ||
        eventMarker ||
        eventLabels.length > 0
      )
        return "ambiguous";
      const status = issue.fields.status;
      const releasedLot =
        record.kind === "lot" &&
        !!status &&
        isReleaseStatus(
          settings,
          typeof status.name === "string" ? status.name : "",
          status.id,
        );
      return {
        stateful:
          hasLookback ||
          hasContainment ||
          hasEventSetup ||
          hasCheckProposal ||
          held ||
          releasedLot,
      };
    }
    if (
      hasEvent ||
      eventMarker ||
      eventLabels.length > 0 ||
      recordLabels.length > 0
    ) {
      if (
        hasEvent &&
        eventMarker &&
        eventLabels.length === 1 &&
        recordLabels.length === 0 &&
        sampleEventProperty(properties["asfound-event"]) &&
        !held &&
        !hasLookback &&
        !hasContainment &&
        !hasEventSetup &&
        !hasCheckProposal &&
        verifiedEventIssue(issue, eventSetups)
      )
        return { stateful: true };
      return "ambiguous";
    }
    return "ambiguous";
  }

  /** The sample work item carrying this record's identity label, if Jira search finds it. */
  private async findSampleItem(settings: SiteSettings, record: LabRecord) {
    const found = await this.jira.findSample(
      settings.projectId,
      identityLabel(record),
    );
    if (
      found &&
      (identity(parseRecord(found.properties?.asfound)) !== identity(record) ||
        found.fields.project.id !== settings.projectId ||
        !found.fields.labels.includes(SAMPLE_LABEL))
    )
      throw appError(APP_ERROR_CODE,
        "A sample identity is already used by another work item. Resolve it before retrying setup.",
      );
    return found;
  }

  /**
   * Recover a lost create by its identity label. Search can be stale, so keep
   * the pending record until the issue can be identified.
   */
  private async recoverLostCreates(
    site: string,
    settings: SiteSettings,
    existing: MappedRecord[],
    verify?: (entry: MappedRecord) => Promise<void>,
  ): Promise<MappedRecord[]> {
    const recovered: MappedRecord[] = [];
    for (const entry of existing) {
      if (entry.issueId || entry.ready) {
        recovered.push(entry);
        continue;
      }
      const found = await this.findSampleItem(settings, entry.record);
      if (found) {
        const mapped = { ...entry, issueId: found.id, issueKey: found.key };
        await verify?.(mapped);
        await this.db.putRecord(site, entry.record, found.id, found.key);
        recovered.push(mapped);
      } else recovered.push(entry);
    }
    return recovered;
  }

  private async notebook(
    site: string,
    settings: SiteSettings,
    allowPendingMirrors = false,
    issues?: ReadonlyMap<string, JiraIssue>,
    readIssue: (id: string) => Promise<JiraIssue> = (id) => this.jira.issue(id),
    allowEmpty = false,
    readyMappings?: MappedRecord[],
  ) {
    const mappings = readyMappings ?? await this.db.listRecords(site);
    if (allowEmpty && !mappings.length && !(await this.db.isSampleCreating(site))) {
      const lab: Lab = {
        instruments: [],
        calibrations: [],
        measurements: [],
        checks: [],
      };
      return { lab, records: [], failures: [] };
    }
    if (
      !mappings.length ||
      mappings.some(
        (entry) =>
          !entry.ready &&
          !(allowPendingMirrors && pendingMirror(entry, settings)),
      )
    )
      throw appError(APP_ERROR_CODE,
        "Finish creating the sample lab before running a look-back.",
      );
    const items = await Promise.all(
      mappings.map(async (entry) => {
        if (settings.recordsMode === "forge-storage") {
          const issue = entry.issueId
            ? (issues?.get(entry.issueId) ?? (await readIssue(entry.issueId)))
            : undefined;
          if (issue && issue.fields.project.id !== settings.projectId)
            throw appError(APP_ERROR_CODE,
              "A lab record has moved. Repair its mapping before running.",
            );
          return { record: entry.record, issue };
        }
        if (!entry.issueId)
          throw appError(APP_ERROR_CODE, "A lab record has no Jira work item.");
        const issue =
          issues?.get(entry.issueId) ?? (await readIssue(entry.issueId));
        const record = parseRecord(issue.properties?.asfound);
        if (
          issue.fields.project.id !== settings.projectId ||
          identity(record) !== identity(entry.record)
        )
          throw appError(APP_ERROR_CODE,
            "A lab record has moved or its identity changed. Repair its mapping before running.",
          );
        if (record.kind === "lot" && entry.record.kind === "lot" &&
          record.data.customer !== PRIVATE_LOT_CUSTOMER && record.data.customer !== entry.record.data.customer)
          throw appError(APP_ERROR_CODE, "Resolve the legacy Jira lot customer conflict before opening current evidence.");
        return {
          record:
            record.kind === "lot" && entry.record.kind === "lot"
              ? { ...record, data: { ...record.data, customer: entry.record.data.customer } }
              : record,
          issue,
        };
      }),
    );
    const conflictsPending = this.db.lotCustomerConflicts(site);
    conflictsPending.catch(() => {});
    let linkError: unknown;
    try {
      if (settings.recordsMode === "jira") {
        for (const { record, issue } of items) {
          for (const target of targets(record)) {
            const parent = items.find(
              (item) =>
                item.record.kind === "instrument" &&
                item.record.data.id === target,
            );
            if (
              !parent?.issue ||
              !issue?.fields.issuelinks.some(
                (link) =>
                  link.type.id === settings.linkTypeId &&
                  link.outwardIssue?.id === parent.issue!.id,
              )
            )
              throw appError(APP_ERROR_CODE,
                `Missing issue link from ${record.data.id} to instrument ${target}. Repair the link before running.`,
              );
          }
        }
      }
    } catch (error: unknown) {
      linkError = error;
    }
    const measurementsPending = linkError ? Promise.resolve([]) : this.db.listMeasurements(site);
    const checksPending = linkError ? Promise.resolve([]) : this.db.listChecks(site);
    const onsetStatesPending = linkError ? Promise.resolve(undefined) : this.prefetchOnsetStates(site, mappings);
    measurementsPending.catch(() => {});
    checksPending.catch(() => {});
    onsetStatesPending.catch(() => {});
    const conflicts = await conflictsPending;
    if (items.some(({ record, issue }) => record.kind === "lot" && issue && conflicts.has(issue.id)))
      throw appError(APP_ERROR_CODE, "Resolve the legacy Jira lot customer conflict before opening current evidence.");
    if (linkError) throw linkError;
    const lab: Lab = {
      instruments: [],
      calibrations: [],
      measurements: await measurementsPending,
      checks: await checksPending,
    };
    for (const { record } of items) {
      if (record.kind === "instrument") lab.instruments.push(record.data);
      if (record.kind === "calibration") {
        lab.calibrations.push(record.data);
      }
    }
    for (const row of lab.measurements) {
      const lot = items.find(
        (item) => item.record.kind === "lot" && item.record.data.id === row.lot,
      );
      if (
        !lot ||
        lot.record.kind !== "lot" ||
        !lot.record.data.instrumentIds.includes(row.instrumentId)
      )
        throw appError(APP_ERROR_CODE,
          `Measurement ${row.id} has no matching lot/instrument record.`,
        );
      const specification = lot.record.data.specifications.find(
        (entry) => entry.instrumentId === row.instrumentId,
      );
      if (
        !specification ||
        specification.lower !== row.lower ||
        specification.upper !== row.upper ||
        specification.U !== row.U ||
        specification.k !== (row.k ?? 2) ||
        (canonical(specification.decisionRule) !== canonical(row.decisionRule) &&
          !(
            specification.decisionRule.kind === "guarded" &&
            row.decisionRule.kind === "guarded" &&
            (invalidGuardBand(specification) || invalidGuardBand(row))
          ))
      )
        throw appError(APP_ERROR_CODE,
          `Lot ${row.lot} specification conflicts with recorded release evidence. Repair the lot specification or its measurement records before running.`,
        );
      row.customer = lot.record.data.customer;
      row.shipped = lot.record.data.shipped;
    }
    const sample = sampleOf(mappings, this.sample).lab();
    if (
      sample.measurements.some(
        (expected) => !lab.measurements.some((row) => row.id === expected.id),
      ) ||
      sample.checks?.some(
        (expected) => !lab.checks?.some((row) => row.id === expected.id),
      )
    )
      throw appError(APP_ERROR_CODE,
        "Finish creating the sample measurements and checks before running a look-back.",
      );
    orderForCalculation(lab);
    const failures = items.flatMap(({ record, issue }) =>
      record.kind === "calibration" &&
      issue &&
      (record.data.result === "fail" ||
        issue.fields.status.name.toLowerCase() === "failed")
        ? [{ id: record.data.id, issueId: issue.id, issueKey: issue.key }]
        : [],
    );
    const onsetReapprovalIds = await this.attachSavedOnsets(
      site,
      lab,
      failures,
      settings.approverGroup,
      await onsetStatesPending,
    );
    return {
      lab,
      records: mappings.map((entry, index) => ({
        ...entry,
        record: items[index].record,
      })),
      failures,
      ...(onsetReapprovalIds?.length ? { onsetReapprovalIds } : {}),
    };
  }

  private async prefetchOnsetStates(
    site: string,
    mappings: MappedRecord[],
  ): Promise<Map<string, ContainmentRecord | undefined> | undefined> {
    const store = this.containmentStore();
    if (!store) return undefined;
    const ids = mappings.flatMap((entry) =>
      entry.record.kind === "calibration" ? [entry.record.data.id] : [],
    );
    if (this.db.getContainments) {
      const saved = await this.db.getContainments(site, ids.map(onsetKey));
      return new Map(ids.map((id) => [id, saved.get(onsetKey(id))]));
    }
    const states = new Map<string, ContainmentRecord | undefined>();
    const concurrency = 5;
    for (let offset = 0; offset < ids.length; offset += concurrency) {
      await Promise.all(ids.slice(offset, offset + concurrency).map(async (id) => {
        states.set(id, await store.getContainment(site, onsetKey(id)));
      }));
    }
    return states;
  }

  /**
   * Attach only onsets approved under the current QA group. All calculations
   * then use the unpinned window for approvals that need renewal.
   */
  private async attachSavedOnsets(
    site: string,
    lab: Lab,
    failures: { id: string }[],
    approverGroup: string | undefined,
    onsetStates?: ReadonlyMap<string, ContainmentRecord | undefined>,
  ): Promise<string[] | undefined> {
    const store = this.containmentStore();
    if (!store && !onsetStates) return;
    const active = new Set(failures.map(({ id }) => id));
    const needsReapproval: string[] = [];
    const concurrency = 5;
    for (let offset = 0; offset < lab.calibrations.length; offset += concurrency) {
      await Promise.all(lab.calibrations.slice(offset, offset + concurrency).map(async (calibration, index) => {
        const onset = (onsetStates
          ? onsetStates.get(calibration.id)
          : await store!.getContainment(site, onsetKey(calibration.id)))?.onset;
        if (!onset?.applied && !onset?.revision) return;
        const applied = active.has(calibration.id) ? onset.applied : undefined;
        const groupMismatch = !!applied &&
          normalizeJiraGroupName(applied.approverGroup) !== normalizeJiraGroupName(approverGroup);
        if (groupMismatch) needsReapproval.push(calibration.id);
        lab.calibrations[offset + index] = {
          ...calibration,
          ...(applied && !groupMismatch ? { savedOnset: { ...applied } } : {}),
          ...(onset.revision ? { onsetRevision: onset.revision } : {}),
        } as OnsetCalibration;
      }));
    }
    return needsReapproval.sort();
  }

  async readSnapshot(
    site: string,
    issues?: ReadonlyMap<string, JiraIssue>,
    readIssue?: (id: string) => Promise<JiraIssue>,
    allowEmpty = false,
    display = false,
  ): Promise<LabSnapshot> {
    const resettingPending = this.db.isResetting(site);
    const settingsPending = this.settings(site);
    const mappingsPending = this.db.listRecords(site);
    resettingPending.catch(() => {});
    settingsPending.catch(() => {});
    mappingsPending.catch(() => {});
    if (await resettingPending)
      throw appError(APP_ERROR_CODE, "Finish the sample reset before opening the lab.");
    const settings = await settingsPending;
    const mappings = await mappingsPending;
    const notebook = await this.notebook(
      site,
      settings,
      true,
      issues,
      readIssue,
      allowEmpty,
      mappings,
    );
    // Calculation and mutation paths require the saved sources. Display paths
    // can withhold an assessment and expose its restoration controls.
    if (readIssue && !display) await verifyOnsetSources(notebook.lab, readIssue);
    const guardBandRepairs = notebook.records.flatMap(({ record }) =>
      record.kind === "lot"
        ? record.data.specifications.flatMap((specification) =>
            invalidGuardBand(specification) ||
            notebook.lab.measurements.some(
              (row) =>
                row.lot === record.data.id &&
                row.instrumentId === specification.instrumentId &&
                invalidGuardBand(row),
            )
              ? [{
                  lotId: record.data.id,
                  instrumentId: specification.instrumentId,
                }]
              : [],
          )
        : [],
    );
    engineCalculation(
      validateCalibrations,
      guardBandRepairs.length
        ? {
            ...notebook.lab,
            measurements: notebook.lab.measurements.filter(
              (row) => !invalidGuardBand(row),
            ),
          }
        : notebook.lab,
    );
    notebook.records.sort((a, b) =>
      identity(a.record).localeCompare(identity(b.record)),
    );
    notebook.failures.sort((a, b) => a.id.localeCompare(b.id));
    const value = { settings, ...notebook };
    const snapshot = {
      ...value,
      revision: snapshotRevision(value),
      ...(guardBandRepairs.length ? { guardBandRepairs } : {}),
    };
    if (!display || !readIssue) return snapshot;
    const unavailableOnsetIds = await unavailableOnsets(snapshot, readIssue);
    return unavailableOnsetIds.length ? {
      ...snapshot,
      unavailableOnsetIds,
      lab: {
        ...snapshot.lab,
        calibrations: snapshot.lab.calibrations.map((entry) => {
          if (!unavailableOnsetIds.includes(entry.id)) return entry;
          const { savedOnset: _saved, ...record } = entry as OnsetCalibration;
          return record;
        }),
      },
    } : snapshot;
  }

  async snapshot(
    site: string,
    access?: Pick<EvidenceVisibility, "issues" | "readIssue">,
    allowEmpty = false,
    display = false,
  ): Promise<LabSnapshot> {
    // Read-only: writes recheck the revision under their own lease.
    return this.readSnapshot(
      site,
      access?.issues,
      access?.readIssue,
      allowEmpty,
      display,
    );
  }

  async panel(
    site: string,
    issueId: string,
    access?: EvidenceVisibility,
    cursor?: string,
    lotAccess?: LotVisibility,
    deferEvidence = false,
  ): Promise<PanelView> {
    const snapshot = cursor
      ? await this.readSnapshot(site, access?.issues, access?.readIssue)
      : await this.snapshot(site, access, false, true);
    await access?.verifySnapshot(snapshot);
    const firstPage = cursor?.startsWith("0.");
    if (firstPage && cursor !== `0.${snapshot.revision}`)
      throw appError(APP_ERROR_CODE, "Stored evidence changed. Refresh the panel and retry.");
    const view = this.panelSnapshot(snapshot, issueId, true);
    if (snapshot.unavailableOnsetIds?.length || view.onsetRecovery)
      return {
        ...view,
        lab: {
          ...view.lab,
          calibrations: view.onsetRecovery ? view.lab.calibrations.map((entry) => {
            if (entry.id !== view.calibrationId) return entry;
            const { savedOnset: _saved, ...record } = entry as OnsetCalibration;
            return record;
          }) : view.lab.calibrations,
        },
        evidence: [],
      };
    const lot = snapshot.records.find(
      (entry) => entry.issueId === issueId && entry.record.kind === "lot",
    );
    if (lot?.record.kind === "lot") {
      const lotId = lot.record.data.id;
      const state = await this.db.getContainment?.(site, issueId);
      if (state && (state.lotId !== lotId || state.lotIssueId !== issueId))
        throw new EvidenceUnavailable();
      const visibility = lotAccess ?? access;
      const issue = visibility
        ? await visibility.readIssue(issueId)
        : await this.jira.issue(issueId);
      if (
        issue.id !== issueId ||
        issue.fields.project.id !== snapshot.settings.projectId
      )
        throw new EvidenceUnavailable();
      const sources: LotContext["sources"] = [];
      const sourceReports = lotCauseReports(view);
      const sourceIssues = new Map<string, JiraIssue>();
      const hidden = new Set<string>();
      if (lotAccess) {
        const ids = [...new Set(snapshot.records.flatMap(({ issueId }) => issueId ? [issueId] : []))];
        const onsetIds = (snapshot.lab.calibrations as OnsetCalibration[]).flatMap(
          ({ savedOnset }) => savedOnset ? [savedOnset.issueId] : [],
        );
        const evidenceIds = [...new Set([...ids, ...onsetIds])].filter((id) => id !== issueId);
        for (let offset = 0; offset < evidenceIds.length; offset += 5) {
          await Promise.all(evidenceIds.slice(offset, offset + 5).map(async (id) => {
            try {
              const authorized = await lotAccess.readIssue(id);
              sourceIssues.set(id, authorized);
            } catch (error: unknown) {
              if (!(error instanceof EvidenceUnavailable)) throw error;
              hidden.add(id);
            }
          }));
        }
      }
      const openSource = async (id: string) => {
        if (hidden.has(id)) return undefined;
        try {
          const source = sourceIssues.get(id) ?? (visibility
            ? await visibility.readIssue(id)
            : await this.jira.issue(id));
          if (source.id !== id || source.fields.project.id !== snapshot.settings.projectId)
            throw new EvidenceUnavailable();
          sourceIssues.set(id, source);
          return source;
        } catch (error: unknown) {
          if (lotAccess && error instanceof EvidenceUnavailable) return undefined;
          throw error;
        }
      };
      const holds = [state?.hold, ...(state?.additionalHolds ?? [])].filter((hold) => !!hold);
      const heldLabel = issue.fields.labels.includes(HELD_LABEL);
      const hasMarker = heldLabel || Object.hasOwn(issue.properties ?? {}, "asfound-containment");
      const validMappedLot = (item: JiraIssue | undefined, id: string) => {
        try {
          return !!item && matchesLotIssue(item, snapshot.settings.projectId, id);
        } catch {
          // A malformed Jira lot marker cannot support evidence claims.
          return false;
        }
      };
      const validLot = validMappedLot(issue, lotId);
      const marker = !!state && holdMarkerMatches(state, issue, snapshot);
      const fixtureId = state?.hold?.by === FIXTURE_HOLDER ? state.hold.calibrationIssueId : undefined;
      const fixtureIssue = fixtureId
        ? await this.jira.issue(fixtureId).catch((error: unknown) => {
          if (error instanceof JiraError && error.status === 404) return undefined;
          throw error;
        })
        : undefined;
      const approvalFor = (
        hold: (typeof holds)[number],
        report: LookBackReport | undefined,
      ): LotContext["approval"] => {
        if (
          hold.calculationSemanticsVersion !== CALCULATION_SEMANTICS_VERSION ||
          !report?.lots.some((lot) => lot.lot === lotId) ||
          hold.revision !== snapshot.revision || report.hash !== hold.hash
        ) return "stale";
        const fixture = hold.by !== FIXTURE_HOLDER ||
          (hold === state?.hold && lotId === FIXTURE_HOLD_LOT &&
            matchesFixtureEvidence(snapshot, hold.calibrationIssueId) &&
            !!fixtureIssue &&
            matchesFixtureCalibration(fixtureIssue, snapshot.settings.projectId, hold.calibrationIssueId));
        if (!validLot || !heldLabel || !fixture || state?.releaseCheck) return "repair";
        const secondPerson = hold.signer && hold.signer !== hold.by;
        if (!hold.ready && secondPerson)
          return hold.signer === visibility?.actor ? "resume-approval" : "approval-interrupted";
        if (!hold.ready || !marker) return "repair";
        if (hold.signer && hold.signer === hold.by) return "repair";
        return secondPerson ? "current" : "awaiting";
      };
      let releaseBlocked = !validLot || (hasMarker && !state?.hold) || (!!holds.length && !marker);
      const markerMismatch = !!state?.hold && !marker;
      const blocked = !validLot
        ? "The hold or work item does not match this lot. Verify its Containment mapping before changing it."
        : state?.releaseCheck
          ? "A workflow protection check is unconfirmed. Review the fictional lot's history, then reset the fictional sample before changing this lot."
          : undefined;
      const actions = (
        hold: (typeof holds)[number] | undefined,
        approval: LotContext["approval"],
        report?: LookBackReport,
        readings: LookBackReport["results"] = [],
      ): Partial<LotContext["sources"][number]> => {
        if (hidden.size) return {};
        const signing = approval === "resume-approval"
          ? { maySign: true }
          : approval !== "awaiting" ? {}
          : !visibility?.actor
            ? { maySign: false, signReason: "Approval needs a signed-in person." }
            : hold?.signer
              ? { maySign: false, signReason: "This hold already has second-person approval from someone else." }
              : hold?.by === visibility.actor
                ? { maySign: false, signReason: "You placed this hold, so a different person must approve it." }
                : { maySign: true };
        return {
          ...(report ? { hash: report.hash } : {}),
          ...(hold && !(report && flaggedLots(report).has(lotId)) ? { clearable: true as const } : {}),
          ...signing,
          ...(readings.length
            ? { instruments: snapshot.lab.instruments.filter(({ id }) => readings.some((row) => row.instrumentId === id)) }
            : {}),
        };
      };
      for (const failure of snapshot.failures) {
        const calibration = snapshot.lab.calibrations.find(
          ({ id }) => id === failure.id,
        ) as OnsetCalibration;
        const report = sourceReports.get(failure.issueId)!;
        const readings = report.results.filter(
          (row) => row.lot === lotId && flagged(row),
        );
        const hold = holdForSource(state, failure.issueId);
        if (!readings.length && !hold) continue;
        const approval = hold ? approvalFor(hold, report) : "none";
        if (approval !== "current") releaseBlocked = true;
        const source = await openSource(failure.issueId);
        if (!source || (calibration.savedOnset && hidden.has(calibration.savedOnset.issueId))) continue;
        const hero = SAMPLES["mass-v3"];
        const heroCorrectionApplied = lotAccess && !hidden.size && lotId === FIXTURE_HOLD_LOT &&
          calibration.id === hero.failureId && !calibration.savedOnset && !report.pinnedOnset &&
          massV3CorrectionPair(snapshot.lab, hero.lab()).corrected === true;
        const noticeLot = heroCorrectionApplied ? view.lots.find(({ id }) => id === "GP-26Q2") : undefined;
        let heroNoticeResolved = false;
        if (lotAccess && noticeLot?.issueId && this.db.getContainment &&
          validMappedLot(sourceIssues.get(noticeLot.issueId), noticeLot.id)) {
          const noticeState = await this.db.getContainment(site, noticeLot.issueId);
          if (!noticeState || (noticeState.lotIssueId === noticeLot.issueId && noticeState.lotId === noticeLot.id))
            heroNoticeResolved = await noticeReviewResolved(
              noticeState, failure.issueId, snapshot.settings.projectId, lotAccess.readIssue,
            );
        }
        sources.push({
          issueId: source.id,
          issueKey: source.key,
          calibrationId: calibration.id,
          readings: hidden.size ? [] : readings,
          ...(hidden.size ? { readingsUnavailable: true } : {}),
          heldSource: !!hold,
          approvedSource: approval === "current",
          ...(hold && holdApprovalRecorded(hold) ? { priorApproval: true as const } : {}),
          ...(markerMismatch && state?.hold?.calibrationIssueId === source.id
            ? { markerMismatch: true as const } : {}),
          ...(heroCorrectionApplied ? { heroCorrectionApplied: true as const } : {}),
          ...(heroNoticeResolved ? { heroNoticeResolved: true as const } : {}),
          ...(!hidden.size && snapshot.onsetReapprovalIds?.includes(calibration.id)
            ? { onsetNeedsReapproval: true as const } : {}),
          approval,
          ...actions(hold, approval, report, readings),
        });
      }
      for (const hold of holds) {
        if (sourceReports.has(hold.calibrationIssueId)) continue;
        releaseBlocked = true;
        const source = await openSource(hold.calibrationIssueId);
        if (!source) continue;
        const record = parseRecord(source.properties?.asfound);
        if (
          source.id !== hold.calibrationIssueId ||
          source.fields.project.id !== snapshot.settings.projectId ||
          record.kind !== "calibration"
        )
          throw new EvidenceUnavailable();
        sources.push({
          issueId: source.id,
          issueKey: source.key,
          calibrationId: record.data.id,
          readings: [],
          heldSource: true,
          approvedSource: false,
          ...(holdApprovalRecorded(hold) ? { priorApproval: true as const } : {}),
          ...(markerMismatch && state?.hold?.calibrationIssueId === hold.calibrationIssueId
            ? { markerMismatch: true as const } : {}),
          approval: "stale",
          ...actions(hold, "stale"),
        });
      }
      const hold = state?.hold && sources.some(({ issueId }) => issueId === state.hold?.calibrationIssueId)
        ? state.hold : undefined;
      const heldReport = hold && sourceReports.get(hold.calibrationIssueId);
      const holdRenewalAvailable = !!heldReport?.lots.some((lot) => lot.lot === lotId);
      const approval = sources.find(({ issueId }) => issueId === hold?.calibrationIssueId)?.approval ??
        (hasMarker && !state?.hold ? "repair" : "none");
      const changes: string[] = [];
      if (hold?.signer && !hidden.size) {
        const upgrade = calculationUpgradeReason(hold);
        if (upgrade) changes.push(upgrade.trimEnd());
        if (!heldReport)
          changes.push("The source is no longer a failed calibration.");
        else if (hold.hash !== heldReport.hash)
          changes.push("The saved-policy look-back changed.");
        if (hold.revision !== snapshot.revision)
          changes.push("The notebook records or settings changed.");
        if (hold.ready && hold.reviewedLot && heldReport && hold.hash !== heldReport.hash) {
          const evidence = approvedLotEvidence({ ...view, report: heldReport }, lotId);
          if (hold.reviewedLot.sources === evidence.sources) {
            const reviewed = new Map(hold.reviewedLot.rows.map((row) => [row.id, row]));
            const current = new Map(evidence.rows.map((row) => [row.id, row]));
            for (const { id, requiresReview, fingerprint } of evidence.rows) {
              const prior = reviewed.get(id);
              if (requiresReview && !prior?.requiresReview)
                changes.push(`${id} now requires review.`);
              else if (!requiresReview && prior?.requiresReview)
                changes.push(`${id} no longer requires review under this calibration.`);
              else if (requiresReview && prior?.fingerprint !== fingerprint)
                changes.push(`${id} still requires review and its saved result changed.`);
            }
            for (const row of snapshot.lab.measurements)
              if (row.lot === lotId && reviewed.get(row.id)?.requiresReview && !current.has(row.id))
                changes.push(`${row.id} is now outside this calibration's look-back.`);
          }
        }
      }
      const { onsetReapprovalIds: _onsetReapprovalIds, ...lotView } = view;
      return {
        ...(lotAccess ? lotView : view),
        ...(lotAccess ? {
          revision: "",
          lab: { instruments: [], calibrations: [], measurements: [] },
          records: [],
          failures: [],
          lots: [],
          report: null,
          reports: null,
        } : {}),
        evidence: [],
        lotContext: {
          lotId,
          status: issue.fields.status.name,
          ...(issue.fields.status.id === undefined ? {} : { statusId: issue.fields.status.id }),
          held: sources.some(({ heldSource }) => heldSource),
          approval,
          holdRenewalAvailable,
          fictionalHolder: hold?.by === FIXTURE_HOLDER,
          changes,
          releaseBlocked,
          ...(blocked ? { blocked } : {}),
          ...(hidden.size ? {} : { revision: snapshot.revision }),
          sources,
        },
      };
    }
    if (lotAccess) throw new EvidenceUnavailable();
    if (deferEvidence)
      return {
        ...view,
        evidence: [],
        ...(view.report ? { evidenceCursor: `0.${view.revision}` } : {}),
      };
    return {
      ...view,
      ...(await this.storedEvidence(site, issueId, view, access, firstPage ? undefined : cursor)),
    };
  }

  /**
   * The Jira-linked and graph-found tickets that could date the onset, read
   * as the caller. A ticket the caller cannot read is skipped without a trace.
   */
  private async onsetScan(
    site: string,
    issueId: string,
    readIssue: (id: string) => Promise<JiraIssue>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    graphIssueIds: string[] = [],
    loaded?: LabSnapshot,
    linkedIssueId?: string,
    graphSources: Partial<Record<string, GraphRelation>> = {},
  ): Promise<{
    snapshot: LabSnapshot;
    onsetCandidates: (OnsetCandidate & { issueId: string })[];
    graphSkipped: number;
  }> {
    // A caller that already read and verified the lab under its lease passes
    // it in, so one invocation does not read every lab item again.
    const snapshot = loaded ?? (await this.readSnapshot(site));
    if (!loaded) await verifySnapshot?.(snapshot);
    // Candidates are dated against the unpinned look-back, so the ticket a
    // saved onset came from stays a candidate after it is saved.
    const report = this.panelSnapshot(
      {
        ...snapshot,
        lab: {
          ...snapshot.lab,
          calibrations: snapshot.lab.calibrations.map((entry) => {
            const { savedOnset: _saved, ...rest } = entry as OnsetCalibration;
            return rest;
          }),
        },
      },
      issueId,
    ).report;
    if (!report)
      throw appError(APP_ERROR_CODE, "Open a failed Calibration to investigate it.");
    const standard = snapshot.records.find(
      (entry) =>
        entry.record.kind === "instrument" &&
        entry.record.data.id === report.failure.instrumentId,
    );
    const onsetCandidates: (OnsetCandidate & { issueId: string })[] = [];
    let graphSkipped = 0;
    if (standard?.issueId) {
      const root = await readIssue(standard.issueId);
      if (
        root.id !== standard.issueId ||
        root.fields.project.id !== snapshot.settings.projectId
      )
        throw appError(APP_ERROR_CODE,
          "The standard moved outside the configured software space.",
        );
      const links = [
        ...new Set(
          root.fields.issuelinks.flatMap((link) => {
            const id = link.outwardIssue?.id ?? link.inwardIssue?.id;
            return id && !snapshot.records.some((entry) => entry.issueId === id)
              ? [id]
              : [];
          }),
        ),
      ];
      if (links.length > 200)
        throw appError(APP_ERROR_CODE,
          "The standard has too many context links. Narrow its linked context before investigating.",
        );
      const from = report.exposures.find(
        (entry) => entry.path.length === 1,
      )?.from;
      const graphNew = graphIssueIds.filter(
        (id) =>
          !links.includes(id) &&
          !snapshot.records.some((entry) => entry.issueId === id),
      );
      const graphOnly = graphNew.slice(0, Math.max(0, 200 - links.length));
      graphSkipped = graphNew.length - graphOnly.length;
      const candidates = linkedIssueId === undefined
        ? [...links, ...graphOnly]
        : links.filter((id) => id === linkedIssueId);
      const items = new Map<string, JiraIssue>();
      for (let i = 0; i < candidates.length; i += 10)
        await Promise.all(
          candidates.slice(i, i + 10).map(async (id) => {
            try {
              items.set(id, await readIssue(id));
            } catch (error: unknown) {
              if (
                !(error instanceof EvidenceUnavailable) &&
                !(
                  error instanceof JiraError &&
                  [403, 404].includes(error.status)
                )
              )
                throw error;
              if (graphIssueIds.includes(id)) graphSkipped++;
            }
          }),
        );
      for (const id of candidates) {
        const item = items.get(id);
        if (
          !item ||
          item.id !== id ||
          item.fields.project.id !== snapshot.settings.projectId ||
          item.properties?.asfound !== undefined
        )
          continue;
        const event = item.properties?.["asfound-event"];
        const explicit = event !== undefined;
        const rawDate =
          explicit && event && typeof event === "object" && "at" in event
            ? event.at
            : explicit
              ? undefined
              : item.fields.duedate
                ? `${item.fields.duedate}T00:00:00.000Z`
                : item.fields.created;
        const raw =
          !explicit && !item.fields.duedate && typeof rawDate === "string"
            ? rawDate.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
            : rawDate;
        let date: string;
        try {
          date = parseWhatIf({ pinnedOnset: raw }).pinnedOnset!;
          if (!date) continue;
        } catch (error: unknown) {
          if (!(error instanceof Error)) throw error;
          continue;
        }
        if (
          (from && Date.parse(date) <= Date.parse(from)) ||
          Date.parse(date) > Date.parse(report.failure.at)
        )
          continue;
        if (
          typeof item.fields.summary !== "string" ||
          item.fields.summary.length > 1000 ||
          !item.fields.summary.trim() ||
          onsetCandidates.some((entry) => entry.issueKey === item.key)
        )
          continue;
        onsetCandidates.push({
          issueId: item.id,
          issueKey: item.key,
          date,
          dateSource: explicit
            ? "asfound-event"
            : item.fields.duedate
              ? "due date"
              : "created",
          summary: item.fields.summary,
          source: links.includes(id) ? "jira-link" : "teamwork-graph",
          ...(links.includes(id)
            ? {}
            : { graphSource: graphSources[id] ?? "linked" }),
        });
      }
    }

    return { snapshot, onsetCandidates, graphSkipped };
  }

  /**
   * One Jira-linked candidate by key, as the caller sees it, with the id of
   * its work item. Undefined for a ticket that is hidden, unlinked, undated or
   * absent: the four cases are not told apart.
   */
  async onsetSource(
    site: string,
    issueId: string,
    issueKey: string,
    readIssue: (id: string) => Promise<JiraIssue>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    loaded?: LabSnapshot,
    linkedIssueId?: string,
  ): Promise<(OnsetCandidate & { issueId: string }) | undefined> {
    const { onsetCandidates } = await this.onsetScan(
      site,
      issueId,
      readIssue,
      verifySnapshot,
      [],
      loaded,
      linkedIssueId,
    );
    const source = onsetCandidates.find(
      (entry) => entry.issueKey === issueKey &&
        entry.source === "jira-link" && entry.dateSource === "asfound-event",
    );
    return source && { ...source, fingerprint: onsetFingerprint(source) };
  }

  async investigationContext(
    site: string,
    issueId: string,
    readIssue: (id: string) => Promise<JiraIssue>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    graphIssueIds: string[] = [],
    graphSources: Partial<Record<string, GraphRelation>> = {},
  ): Promise<{
    onsetCandidates: OnsetCandidate[];
    checkProposals: CheckProposalView[];
    graphSkipped?: number;
  }> {
    const { snapshot, onsetCandidates, graphSkipped } = await this.onsetScan(
      site,
      issueId,
      readIssue,
      verifySnapshot,
      graphIssueIds,
      undefined,
      undefined,
      graphSources,
    );
    const checkProposals: CheckProposalView[] = [];
    for (const mapped of snapshot.records.filter(
      (entry) => entry.record.kind === "instrument" && entry.issueId,
    )) {
      const item = await readIssue(mapped.issueId!);
      if (
        item.id !== mapped.issueId ||
        item.fields.project.id !== snapshot.settings.projectId
      )
        throw appError(APP_ERROR_CODE,
          "A proposal item is outside the configured software space.",
        );
      if (!item.fields.labels.includes(CHECK_PROPOSAL_LABEL)) continue;
      const proposal = parseCheckProposal(
        item.properties?.["asfound-check-proposal"],
      );
      if (proposal.instrumentId !== mapped.record.data.id)
        throw appError(APP_ERROR_CODE,
          "The check proposal identifies a different instrument.",
        );
      const hash = proposalHash(proposal);
      checkProposals.push({
        issueId: item.id,
        issueKey: item.key,
        hash,
        proposal,
        accepted:
          snapshot.lab.checks?.some((check) => check.id === `check-${hash}`) ??
          false,
      });
    }
    return {
      onsetCandidates: onsetCandidates
        .sort(
          (a, b) =>
            a.date.localeCompare(b.date) ||
            a.issueKey.localeCompare(b.issueKey),
        )
        .map(({ issueId, ...entry }) =>
          entry.source === "jira-link" && entry.dateSource === "asfound-event"
            ? { ...entry, fingerprint: onsetFingerprint({ issueId, ...entry }) }
            : entry,
        ),
      checkProposals,
      ...(graphIssueIds.length ? { graphSkipped } : {}),
    };
  }

  async whatIf(
    site: string,
    issueId: string,
    input: unknown,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
  ): Promise<{
    saved: false;
    report: LookBackReport;
    ranking: CheckRanking[];
  }> {
    const options = parseWhatIf(input);
    const snapshot = await this.readSnapshot(site);
    await verifySnapshot?.(snapshot);
    if (snapshot.guardBandRepairs?.length) throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
    const failure = snapshot.failures.find(
      (entry) => entry.issueId === issueId,
    );
    const original = snapshot.lab.calibrations.find(
      (entry) => entry.id === failure?.id,
    );
    if (!original || snapshot.records.some((entry) => !entry.ready))
      throw appError(APP_ERROR_CODE,
        "Open a ready failed Calibration to preview its evidence.",
      );
    const calibration = {
      ...original,
      ...(options.error === undefined ? {} : { asFound: options.error }),
    };
    const lab = {
      ...snapshot.lab,
      calibrations: snapshot.lab.calibrations.map((entry) =>
        entry.id === calibration.id ? calibration : entry,
      ),
    };
    const baseline = engineCalculation(
      reportForCalibration,
      lab,
      calibration,
      snapshot.settings.policy,
      options,
    );
    const savedStability = (
      snapshot.lab.checks as AcceptedCheck[] | undefined
    )?.some((check) => check.assessment?.calibrationId === calibration.id);
    const ranking = options.check
      ? engineCalculation(
          rankChecks,
          {
            ...lab,
            calibrations: lab.calibrations.filter(
              (entry) => entry.id !== calibration.id,
            ),
          },
          baseline.failure,
          [options.check],
          snapshot.settings.policy,
          calibration,
          {
            ...options,
            pinnedOnset: baseline.pinnedOnset,
            ...(savedStability && options.checkStability === undefined
              ? { checkStability: "since-calibration" as const }
              : {}),
          },
        )
      : [];
    const report = options.check
      ? engineCalculation(
          reportForCalibration,
          { ...lab, checks: [...(lab.checks ?? []), options.check] },
          calibration,
          snapshot.settings.policy,
          options,
        )
      : baseline;
    assertFiniteEvidence({ report, ranking });
    return { saved: false, report, ranking };
  }

  async acceptCheckProposal(
    site: string,
    issueId: string,
    instrumentIssueId: string,
    revision: string,
    hash: string,
    checkStability: LookBackOptions["checkStability"],
    authorize: (id: string) => Promise<void>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    started = Date.now(),
  ): Promise<{ report: LookBackReport; revision: string }> {
    const owner = randomUUID();
    if (
      !(await acquireSampleLease(
        this.db,
        site,
        owner,
        WRITE_LEASE_SECONDS,
        userLeaseWaitMs(started, this.leaseWaitMs),
      ))
    )
      throw appError(APP_ERROR_CODE, "Another lab operation is running. Retry shortly.");
    try {
      if (await this.db.isSampleCreating(site))
        throw appError(APP_ERROR_CODE,
          "Finish creating the sample lab before accepting its proposal.",
        );
      const snapshot = await this.readSnapshot(site);
      await verifySnapshot?.(snapshot);
      const failure = snapshot.failures.find(
        (entry) => entry.issueId === issueId,
      );
      const instrument = snapshot.records.find(
        (entry) =>
          entry.issueId === instrumentIssueId &&
          entry.record.kind === "instrument",
      );
      if (!failure || !instrument)
        throw appError(APP_ERROR_CODE,
          "Choose a mapped instrument proposal and failed Calibration.",
        );
      await authorize(issueId);
      await authorize(instrumentIssueId);
      const item = await this.jira.issue(instrumentIssueId);
      if (
        item.id !== instrumentIssueId ||
        item.fields.project.id !== snapshot.settings.projectId ||
        !item.fields.labels.includes(CHECK_PROPOSAL_LABEL)
      )
        throw appError(APP_ERROR_CODE,
          "Reload the current instrument proposal before accepting it.",
        );
      const proposal = parseCheckProposal(
        item.properties?.["asfound-check-proposal"],
      );
      if (
        proposal.instrumentId !== instrument.record.data.id ||
        proposalHash(proposal) !== hash
      )
        throw appError(APP_ERROR_CODE, "The proposal changed. Reload before accepting it.");
      const check: AcceptedCheck = {
        id: `check-${hash}`,
        ...proposal,
        ...(checkStability
          ? { assessment: { calibrationId: failure.id, checkStability } }
          : {}),
      };
      const existing = snapshot.lab.checks?.find(
        (entry) => entry.id === check.id,
      );
      if (existing && canonical(existing) !== canonical(check))
        throw appError(APP_ERROR_CODE,
          "This reading was accepted with a different assessment choice. Reload its evidence.",
        );
      if (!existing && snapshot.revision !== revision)
        throw appError(APP_ERROR_CODE,
          "The lab changed. Reload before accepting the proposal.",
        );
      if (!existing)
        snapshot.lab.checks = [...(snapshot.lab.checks ?? []), check].sort(
          (a, b) =>
            a.at < b.at
              ? -1
              : a.at > b.at
                ? 1
                : a.id < b.id
                  ? -1
                  : a.id > b.id
                    ? 1
                    : 0,
        );
      validateLabEdit(snapshot);
      const fresh = await this.persistEdit(
        site,
        snapshot,
        verifySnapshot,
        undefined,
        undefined,
        undefined,
        existing ? [] : [check],
        async () => {
          await authorize(issueId);
          await authorize(instrumentIssueId);
          const current = await this.jira.issue(instrumentIssueId);
          if (
            current.id !== instrumentIssueId ||
            current.fields.project.id !== snapshot.settings.projectId ||
            !current.fields.labels.includes(CHECK_PROPOSAL_LABEL) ||
            proposalHash(
              parseCheckProposal(
                current.properties?.["asfound-check-proposal"],
              ),
            ) !== hash
          )
            throw appError(APP_ERROR_CODE,
              "The proposal changed. Reload before accepting it.",
            );
        },
      );
      await verifySnapshot?.(fresh);
      const report = await this.runUnderLease(site, issueId, verifySnapshot);
      if (!report)
        throw appError(APP_ERROR_CODE, "The failed Calibration changed. Reload its evidence.");
      const confirmed = await this.readSnapshot(site);
      await verifySnapshot?.(confirmed);
      return { report, revision: confirmed.revision };
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  private async visibleHandoff(
    access: EvidenceVisibility,
    projectId: string,
    issueId: string,
    receipt: string,
    readInput: (hash: string) => Promise<EvidenceText | undefined>,
    controller?: AbortController,
  ) {
    const signal = controller?.signal;
    let proof: { hash: string; source: EvidenceText; accounts: string[] };
    try {
      const payload = await access.jira.evidenceHandoff(
        issueId,
        receipt,
        projectId,
        controller,
      );
      if (
        !payload ||
        payload.issueId !== issueId ||
        payload.revision === "0".repeat(64) ||
        handoffReceipt(payload) !== receipt
      )
        return undefined;
      proof = {
        hash: payload.hash,
        source: evidenceInput(payload.body),
        accounts: evidenceConfirmers(payload.body),
      };
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 429) throw error;
      signal?.throwIfAborted();
      if (error instanceof JiraError && (error.status === 408 || error.status >= 500))
        throw appError(APP_ERROR_CODE, "Jira could not verify stored evidence. Retry stored evidence.");
      // An unreadable or malformed Jira source cannot authorize a stored copy.
      return undefined;
    }
    signal?.throwIfAborted();
    const input = await readInput(proof.hash);
    if (
      !input ||
      proof.source.headline !== input.headline ||
      proof.source.evidence !== input.evidence
    )
      return undefined;
    return {
      input: { hash: proof.hash, receipt, ...input },
      accounts: proof.accounts,
    };
  }

  private async verifiedEvidenceRows(
    site: string,
    issueId: string,
    view: PanelSnapshot,
    access: EvidenceVisibility,
    cursor: string | undefined,
    controller: AbortController,
  ) {
    const { signal } = controller;
    const current = new Map(
      Object.values(view.reports ?? {}).map((report) => [report.hash, report]),
    );
    const runs: LookBackReport[] = [];
    const inputs: EvidenceRendererInput[] = [];
    const visible = new Map(
      [...current.keys()].map((hash) => [hash, new Set<string>()]),
    );
    if (!current.size && !cursor) return { runs, inputs, confirmers: [] };
    let receipts: string[];
    try {
      receipts = await access.jira.evidenceReceipts(issueId);
    } catch (error: unknown) {
      if (error instanceof JiraError && [403, 404].includes(error.status))
        throw new EvidenceUnavailable();
      throw error;
    }
    const version = createHash("sha256")
      .update(canonical([site, issueId, view.revision, receipts]))
      .digest("hex");
    const start = cursor ? Number(cursor.split(".")[0]) : 0;
    if (
      cursor &&
      (cursor !== `${start}.${version}` ||
        start < PANEL_RECEIPTS_PER_PAGE ||
        start >= receipts.length ||
        start % PANEL_RECEIPTS_PER_PAGE !== 0 ||
        !current.size)
    )
      throw appError(APP_ERROR_CODE, "Stored evidence changed. Refresh the panel and retry.");
    const end = Math.min(start + PANEL_RECEIPTS_PER_PAGE, receipts.length);
    for (let offset = start; offset < end; offset += PANEL_RECEIPT_CONCURRENCY) {
      signal.throwIfAborted();
      const proofs = await Promise.all(
        receipts
          .slice(offset, Math.min(end, offset + PANEL_RECEIPT_CONCURRENCY))
          .map((receipt) =>
            this.visibleHandoff(
              access,
              view.settings.projectId,
              issueId,
              receipt,
              async (hash) => current.has(hash)
                ? this.db.getEvidenceInput(site, issueId, hash, receipt)
                : undefined,
              controller,
            ),
          ),
      );
      for (const proof of proofs) {
        if (!proof) continue;
        inputs.push(proof.input);
        for (const id of proof.accounts) visible.get(proof.input.hash)!.add(id);
      }
    }
    signal.throwIfAborted();
    const confirmers = await this.db.listEvidenceConfirmers(site, issueId);
    if (!cursor) {
      const saved = await Promise.all(
        [...current.keys()].map((hash) => this.db.getRun(site, issueId, hash)),
      );
      for (const row of saved) {
        const report = row && current.get(row.report.hash);
        if (row && report && calculationReportIdentity(report) === calculationReportIdentity(row.report))
          runs.push(row.report);
      }
      const pending = new Set(confirmers.flatMap(({ hash, accountId }) => {
        const ids = visible.get(hash);
        return ids && !ids.has(accountId) ? [hash] : [];
      }));
      if (pending.size) {
        const [claims, legacy] = await Promise.all([
          this.db.listEvidenceClaims(site, issueId),
          this.db.listRunComments(site, issueId),
        ]);
        for (const hash of pending) {
          const commentId = [...claims, ...legacy].find(
            (entry) => entry.hash === hash && entry.commentId,
          )?.commentId;
          if (!commentId) continue;
          signal.throwIfAborted();
          try {
            const body = await access.jira.evidenceComment(issueId, commentId);
            if (evidenceHash(body) === hash)
              for (const id of evidenceConfirmers(body)) visible.get(hash)!.add(id);
          } catch (error: unknown) {
            if (error instanceof JiraError && error.status === 429) throw error;
            if (error instanceof JiraError && (error.status === 408 || error.status >= 500))
              throw appError(APP_ERROR_CODE, "Jira could not verify stored evidence. Retry stored evidence.");
            // Restricted and absent comments grant no access to SQL identities.
          }
        }
      }
    }
    return {
      runs,
      inputs,
      confirmers: confirmers.filter(({ hash, accountId }) =>
        visible.get(hash)?.has(accountId),
      ),
      ...(end < receipts.length ? { evidenceCursor: `${end}.${version}` } : {}),
    };
  }

  private async storedEvidence(
    site: string,
    issueId: string,
    view: PanelSnapshot,
    access?: EvidenceVisibility,
    cursor?: string,
  ): Promise<EvidencePage> {
    const currentHash = view.report?.hash;
    let rows: Awaited<ReturnType<LabService["verifiedEvidenceRows"]>>;
    if (access) {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        rows = await Promise.race([
          this.verifiedEvidenceRows(
            site, issueId, view, access, cursor, controller,
          ),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              const error = appError(APP_ERROR_CODE, "Stored evidence took too long to verify. Refresh the panel and retry.");
              controller.abort(error);
              reject(error);
            }, PANEL_EVIDENCE_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    } else {
      const [runs, inputs, confirmers] = await Promise.all([
        this.db.listRuns(site, issueId, currentHash),
        this.db.listEvidenceInputs(site, issueId),
        this.db.listEvidenceConfirmers(site, issueId),
      ]);
      rows = { runs, inputs, confirmers };
    }
    const { runs, inputs, confirmers, evidenceCursor } = rows;
    const hashes = [
      ...new Set([
        ...runs.map((report) => report.hash),
        ...inputs.map((input) => input.hash),
        ...confirmers.map((entry) => entry.hash),
      ]),
    ].sort();
    const computed = runs.map((report) => ({
      hash: report.hash,
      text: summary(report),
    }));
    const texts = [
      ...computed.map(({ hash, text }) => ({
        hash,
        headline: "",
        evidence: text,
      })),
      ...inputs,
    ];
    const sizes = texts.map(
      ({ headline, evidence }) =>
        serializedBytes(headline) + serializedBytes(evidence),
    );
    // The current run's computed evidence comes first, whole if it fits; every
    // other text shares the rest, so smaller ones stay complete and larger ones
    // get equal prefixes.
    const first = computed.findIndex((entry) => entry.hash === currentHash);
    const allowances: number[] = [];
    let remaining = PANEL_EVIDENCE_BYTES;
    if (first >= 0) {
      allowances[first] = Math.min(sizes[first], remaining);
      remaining -= allowances[first];
    }
    const rest = sizes
      .map((_, i) => i)
      .filter((i) => i !== first)
      .sort((a, b) => sizes[a] - sizes[b]);
    let left = rest.length;
    for (const index of rest) {
      allowances[index] = Math.min(sizes[index], Math.floor(remaining / left));
      remaining -= allowances[index];
      left--;
    }
    const characters = (text: string) => [...text].length;
    const shown = texts.map(({ headline, evidence }, index) => {
      if (allowances[index] === sizes[index]) return undefined;
      const title = prefixWithin(headline, allowances[index]);
      return {
        headline: title,
        evidence: prefixWithin(
          evidence,
          allowances[index] - serializedBytes(title),
        ),
      };
    });
    const evidence = hashes.map((hash) => {
      const run = computed.findIndex((entry) => entry.hash === hash);
      const cut = shown[run];
      return {
        hash,
        ...(run < 0
          ? {}
          : cut
            ? {
                computed: cut.evidence,
                computedShortened: {
                  characters: characters(computed[run].text),
                },
              }
            : { computed: computed[run].text }),
        inputs: inputs.flatMap(
          ({ hash: inputHash, receipt, headline, evidence }, i) => {
            if (inputHash !== hash) return [];
            const part = shown[computed.length + i];
            if (!part) return [{ headline, evidence }];
            return [
              {
                ...part,
                shortened: {
                  receipt,
                  characters: characters(evidence),
                  ...(part.headline === headline
                    ? {}
                    : { headlineCharacters: characters(headline) }),
                },
              },
            ];
          },
        ),
        confirmers: confirmers
          .filter((entry) => entry.hash === hash)
          .map((entry) => entry.accountId),
      };
    });
    return { evidence, ...(evidenceCursor ? { evidenceCursor } : {}) };
  }

  private async currentEvidence(
    site: string,
    issueId: string,
    hash: string,
    access: EvidenceVisibility,
  ) {
    const snapshot = await this.readSnapshot(
      site,
      access.issues,
      access.readIssue,
    );
    await access.verifySnapshot(snapshot);
    const { reports } = this.panelSnapshot(snapshot, issueId);
    const report =
      reports && Object.values(reports).find((run) => run.hash === hash);
    if (!report) throw new EvidenceUnavailable();
    return { report, projectId: snapshot.settings.projectId };
  }

  async storedInput(
    site: string,
    issueId: string,
    hash: string,
    receipt: string,
    access?: EvidenceVisibility,
  ): Promise<EvidenceText> {
    const current =
      access && (await this.currentEvidence(site, issueId, hash, access));
    const input = await this.db.getEvidenceInput(site, issueId, hash, receipt);
    if (
      access &&
      (!input ||
        !(await this.visibleHandoff(access, current!.projectId, issueId, receipt,
          async (sourceHash) => sourceHash === hash ? input : undefined,
        )))
    )
      throw new EvidenceUnavailable();
    if (!input)
      throw appError(APP_ERROR_CODE,
        "This stored evidence is no longer available. Refresh the panel.",
      );
    return input;
  }

  async storedComputed(
    site: string,
    issueId: string,
    hash: string,
    access?: EvidenceVisibility,
  ): Promise<string> {
    const current =
      access && (await this.currentEvidence(site, issueId, hash, access));
    const run = await this.db.getRun(site, issueId, hash);
    if (
      current &&
      (!run || calculationReportIdentity(current.report) !== calculationReportIdentity(run.report))
    )
      throw new EvidenceUnavailable();
    if (!run)
      throw appError(APP_ERROR_CODE,
        "This stored evidence is no longer available. Refresh the panel.",
      );
    return summary(run.report);
  }

  async panelUnderLease(site: string, issueId: string, allowOnsetRecovery = false): Promise<PanelSnapshot> {
    return this.panelSnapshot(await this.readSnapshot(site), issueId, allowOnsetRecovery);
  }

  private panelSnapshot(snapshot: LabSnapshot, issueId: string, allowOnsetRecovery = false): PanelSnapshot {
    if (snapshot.guardBandRepairs?.length) throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
    if (snapshot.records.some((entry) => !entry.ready))
      throw appError(APP_ERROR_CODE,
        "Finish saving the pending failed calibration on the Lab page before opening its look-back.",
      );
    const failure = snapshot.failures.find(
      (entry) => entry.issueId === issueId,
    );
    const calibration = failure
      ? snapshot.lab.calibrations.find((entry) => entry.id === failure.id)
      : undefined;
    let onsetRecovery = !!calibration && !!snapshot.unavailableOnsetIds?.includes(calibration.id);
    let reports: PanelSnapshot["reports"] = null;
    try {
      if (calibration && !snapshot.unavailableOnsetIds?.length)
        reports = Object.fromEntries(
          (["step", "linear", "bounded"] as Model[]).map((policy) => [
            policy,
            engineCalculation(reportForCalibration, snapshot.lab, calibration, policy),
          ]),
        ) as Record<Model, LookBackReport>;
    } catch (error) {
      if (!allowOnsetRecovery || !(error instanceof PinnedOnsetError)) throw error;
      onsetRecovery = true;
    }
    return {
      ...snapshot,
      ...(calibration ? { calibrationId: calibration.id } : {}),
      ...(onsetRecovery ? { onsetRecovery: true as const } : {}),
      ...(calibration && snapshot.onsetReapprovalIds?.includes(calibration.id)
        ? { onsetNeedsReapproval: true as const } : {}),
      report: reports?.[snapshot.settings.policy] ?? null,
      reports,
      lots: snapshot.records.flatMap((entry) =>
        entry.record.kind === "lot"
          ? [
              {
                id: entry.record.data.id,
                issueId: entry.issueId,
                issueKey: entry.issueKey,
              },
            ]
          : [],
      ),
    };
  }

  private async failureMirror(
    site: string,
    settings: SiteSettings,
    previous: MappedRecord,
    record: LabRecord,
    authorize?: (issueId: string) => Promise<void>,
  ): Promise<MappedRecord> {
    const found = await this.jira.findSample(
      settings.projectId,
      identityLabel(record),
    );
    let issueId = found?.id;
    let issueKey = found?.key;
    if (!found) {
      if (pendingMirror(previous, settings))
        throw appError(APP_ERROR_CODE,
          "A previous work-item create has an unknown outcome. Wait for Jira search to index it and save this pending calibration again.",
        );
      await this.db.putRecord(site, record, undefined, undefined, false);
      try {
        const created = await this.jira.create(
          settings.projectId,
          settings.issueTypeId,
          record,
          identityLabel(record),
        );
        issueId = created.id;
        issueKey = created.key;
      } catch (error: unknown) {
        if (
          error instanceof JiraError &&
          [400, 401, 403, 422].includes(error.status)
        )
          await this.db.putRecord(
            site,
            previous.record,
            previous.issueId,
            previous.issueKey,
            previous.ready,
          );
        throw error;
      }
    }
    await authorize?.(issueId!);
    const issue = await this.jira.issue(issueId!);
    const property = parseRecord(issue.properties?.asfound);
    if (
      identity(property) !== identity(record) ||
      issue.fields.project.id !== settings.projectId ||
      !issue.fields.labels.includes(SAMPLE_LABEL)
    )
      throw appError(APP_ERROR_CODE,
        "The new failure item does not identify this lab record. Repair it before retrying the save.",
      );
    if (canonical(property) !== canonical(record))
      await this.jira.setRecord(issue.id, record);
    const mapped = {
      record,
      issueId: issue.id,
      issueKey: issueKey!,
      ready: true,
    };
    await this.db.putRecord(
      site,
      record,
      mapped.issueId,
      mapped.issueKey,
      true,
    );
    return mapped;
  }

  private async persistEdit(
    site: string,
    snapshot: LabSnapshot,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    record?: LabRecord,
    rows?: Measurement[],
    authorizeMirror?: (issueId: string) => Promise<void>,
    checks?: AcceptedCheck[],
    beforeChecks?: () => Promise<void>,
    onMeasurementsSaved?: () => MeasurementConfirmation,
    proposedValidation?: MeasurementValidation,
    correctionReports?: ReadonlyMap<string, LookBackReport>,
  ): Promise<LabSnapshot> {
    await verifySnapshot?.(snapshot);
    await beforeChecks?.();
    const current = await this.readSnapshot(site);
    await verifySnapshot?.(current);
    if (current.revision !== snapshot.revision)
      throw new NotebookConflictError(
        "The lab changed. Reload before saving your edit.",
      );
    // Stamped before the first write of this save, so the revision history
    // records when the save began writing (the race tie rule uses this time).
    const revisionWrittenAt = new Date().toISOString();
    const store = this.containmentStore();
    // A correction is secondary to the edit: none of its work may decide the
    // save result, so failures below are contained here and in the outbox.
    if (store) {
      try {
        await reconcilePendingCorrections(site, store, current);
      } catch (error: unknown) {
        // The outbox keeps the record for the next save or panel load.
        console.error(
          "Pending correction reconcile failed; the outbox keeps the record:",
          errorSummary(error),
        );
      }
    }
    if (record) {
      const mapped = snapshot.records.find(
        (entry) => identity(entry.record) === identity(record),
      )!;
      if (
        !mapped.issueId &&
        snapshot.settings.recordsMode === "forge-storage" &&
        record.kind === "calibration" &&
        record.data.result === "fail"
      )
        await this.failureMirror(
          site,
          snapshot.settings,
          current.records.find(
            (entry) => identity(entry.record) === identity(record),
          )!,
          record,
          authorizeMirror,
        );
      else if (mapped.issueId)
        await this.jira.setRecord(mapped.issueId, record);
      if (
        snapshot.settings.recordsMode === "forge-storage" &&
        (mapped.issueId ||
          record.kind !== "calibration" ||
          record.data.result !== "fail")
      )
        await this.db.putRecord(
          site,
          record,
          mapped.issueId,
          mapped.issueKey,
          mapped.ready,
        );
    }
    const initialReports = proposedValidation?.reports ?? correctionReports;
    const correctionBatch =
      rows && onMeasurementsSaved && initialReports && store
        ? randomUUID()
        : undefined;
    let correctionJobs: CorrectionJob[] = [];
    let correctionReady = false;
    let correctionStaged = false;
    let correctionReplace = false;
    if (correctionBatch && rows && store && initialReports) {
      try {
        const lab = this.proposedMeasurementLab(current, rows);
        correctionJobs = await this.correctionJobs(
          site,
          store,
          current,
          { ...current, lab, revision: "" },
          initialReports,
          () =>
            snapshotRevision({
              settings: current.settings,
              lab: {
                ...lab,
                measurements: [...lab.measurements].sort(byTime),
              },
              records: current.records,
              failures: current.failures,
            }),
          revisionWrittenAt,
        );
        correctionReady = true;
      } catch (error: unknown) {
        // The save proceeds without the secondary correction record.
        console.error(
          "Correction record build failed; the save proceeds without it:",
          errorSummary(error),
        );
        correctionJobs = [];
      }
      if (correctionJobs.length) {
        try {
          await enqueuePendingCorrections(
            site,
            store,
            correctionBatch,
            correctionJobs,
          );
          correctionStaged = true;
        } catch (error: unknown) {
          // Confirmation retries the stage write and still writes the record.
          console.error(
            "Correction outbox stage failed; confirmation will retry it:",
            errorSummary(error),
          );
        }
      }
    }
    if (rows) {
      await this.db.putMeasurements(
        site,
        rows.map((row) => {
          const lot = snapshot.records.find(
            (entry) =>
              entry.record.kind === "lot" && entry.record.data.id === row.lot,
          )!;
          return { lotIssueId: lot.issueId!, row };
        }),
      );
    }
    const confirmation = rows && onMeasurementsSaved?.();
    const checkDeadline = () => {
      if (confirmation && (confirmation.expired || Date.now() >= confirmation.deadline))
        throw appError(APP_ERROR_CODE, "Measurement confirmation timed out.");
    };
    let fresh: LabSnapshot;
    try {
      checkDeadline();
      if (checks?.length) await this.db.putChecks(site, checks);
      fresh = await this.readSnapshot(site);
      checkDeadline();
      await verifySnapshot?.(fresh);
      if (
        beforeChecks &&
        canonical({ ...fresh, revision: snapshot.revision }) !==
          canonical(snapshot)
      )
        throw new NotebookConflictError(
          "The lab changed. Reload before saving your edit.",
        );
      if (confirmation)
        confirmation.validation = validateMeasurementEdit(fresh, confirmation);
      else if (record?.kind !== "lot" || !fresh.guardBandRepairs?.length)
        validateLabEdit(fresh);
      for (const entry of fresh.records) {
        checkDeadline();
        const write = this.db.putRecord(
          site,
          entry.record,
          entry.issueId,
          entry.issueKey,
          entry.ready,
        );
        if (confirmation) confirmation.cacheWrite = write;
        await write;
      }
    } catch (error: unknown) {
      for (const check of checks ?? [])
        await this.db.deleteCheck(site, check.id);
      throw error;
    }
    try {
      let confirmed: LabSnapshot;
      try {
        checkDeadline();
        confirmed = await this.readSnapshot(site);
        checkDeadline();
        await verifySnapshot?.(confirmed);
      } catch (cause: unknown) {
        throw new NotebookConflictError(
          "The lab changed or could not be rechecked. Reload before saving your edit.",
          { cause },
        );
      }
      if (confirmed.revision !== fresh.revision)
        throw new NotebookConflictError(
          "The lab changed. Reload before saving your edit.",
        );
      if (store) {
        try {
          await recordEvidenceRevision(
            store,
            site,
            confirmed.revision,
            revisionWrittenAt,
          );
        } catch (error: unknown) {
          console.error(
            "Evidence revision time mark failed; the save continues:",
            errorSummary(error),
          );
        }
      }
      if (confirmation && correctionBatch && store) {
        let jobs = correctionJobs;
        if (
          !correctionReady ||
          proposedValidation === undefined ||
          confirmation.validation !== proposedValidation
        ) {
          // An authoritative change during the write made validation recompute:
          // build the record from the confirmed snapshot instead.
          const stagedIds = new Map(
            correctionJobs.map((job) => [
              job.record.calibrationIssueId,
              job.record.id,
            ]),
          );
          try {
            jobs = await this.correctionJobs(
              site,
              store,
              current,
              fresh,
              confirmation.validation?.reports ?? new Map(),
              undefined,
              revisionWrittenAt,
            );
            for (const job of jobs) {
              const id = stagedIds.get(job.record.calibrationIssueId);
              if (id) job.record.id = id;
            }
          } catch (error: unknown) {
            console.error(
              "Correction rebuild failed; the staged record stays for reconcile:",
              errorSummary(error),
            );
            jobs = [];
          }
          if (correctionReady) {
            // Replace the phase-one staged batch so a failed confirmation or a
            // later reconcile never stores the pre-change record.
            correctionReplace = true;
            try {
              await replacePendingCorrections(
                site,
                store,
                correctionBatch,
                jobs,
              );
              correctionReplace = false;
              correctionStaged = jobs.length > 0;
            } catch (error: unknown) {
              correctionStaged = false;
              console.error(
                "Staged correction rewrite failed; confirmation will try again:",
                errorSummary(error),
              );
            }
          }
        }
        const confirm = async () => {
          checkDeadline();
          if (!correctionStaged && jobs.length) {
            try {
              if (correctionReplace) {
                await replacePendingCorrections(
                  site,
                  store,
                  correctionBatch,
                  jobs,
                );
                correctionReplace = false;
              } else {
                await enqueuePendingCorrections(
                  site,
                  store,
                  correctionBatch,
                  jobs,
                );
              }
              correctionStaged = true;
            } catch (error: unknown) {
              // Confirmation still writes the record itself.
              console.error(
                "Correction outbox stage failed before confirmation:",
                errorSummary(error),
              );
            }
          }
          await completePendingCorrections(site, store, correctionBatch, jobs);
        };
        confirmation.correctionWrite = (
          confirmation.cacheWrite ?? Promise.resolve()
        )
          .then(confirm)
          .catch((error: unknown) => {
            // The outbox keeps the staged record for reconcile.
            console.error(
              "Correction confirmation failed; the outbox keeps the staged record:",
              errorSummary(error),
            );
          });
      }
      return confirmed;
    } catch (error: unknown) {
      if (error instanceof NotebookConflictError)
        for (const check of checks ?? [])
          await this.db.deleteCheck(site, check.id);
      throw error;
    }
  }

  /**
   * The notebook's measurements after this save writes its rows. Order does
   * not matter to change detection or look-back membership; the revision
   * callback sorts them only if a record is actually built.
   */
  private proposedMeasurementLab(
    before: LabSnapshot,
    rows: readonly Measurement[],
  ): Lab {
    const proposed = new Map(before.lab.measurements.map((row) => [row.id, row]));
    for (const row of rows) proposed.set(row.id, row);
    return { ...before.lab, measurements: [...proposed.values()] };
  }

  /**
   * Builds the correction records a measurement save should leave behind.
   * The after-side look-back is the validation report the save already
   * computed; the before-side look-back runs only when a changed existing
   * reading lies inside that failed calibration's look-back or a current
   * second-person approval was bound to the earlier evidence. New readings
   * are not corrections. Records are staged on the outbox row before the
   * measurement write and confirmed only after the save lands.
   */
  private async correctionJobs(
    site: string,
    store: Pick<Database, "getContainment" | "putContainment">,
    before: LabSnapshot,
    after: LabSnapshot,
    reports: ReadonlyMap<string, LookBackReport>,
    afterRevision: () => string = () => after.revision,
    recordedAt = new Date().toISOString(),
  ): Promise<CorrectionJob[]> {
    const priorRows = new Map(before.lab.measurements.map((row) => [row.id, row]));
    // New readings are not corrections; only existing readings changed in place.
    const modified: {
      id: string;
      lot: string;
      instrumentId: string;
      before: number;
      after: number;
      oldAt: string;
      newAt: string;
    }[] = [];
    // What the measurement write stored, for reconcile to verify it landed.
    const landed: { id: string; value: number; at: string }[] = [];
    for (const now of after.lab.measurements) {
      const was = priorRows.get(now.id);
      if (was && was.value === now.value && was.at === now.at) continue;
      landed.push({ id: now.id, value: now.value, at: now.at });
      if (was)
        modified.push({
          id: now.id,
          lot: now.lot,
          instrumentId: now.instrumentId,
          before: was.value,
          after: now.value,
          oldAt: was.at,
          newAt: now.at,
        });
    }
    if (!landed.length) return [];
    const failures = after.failures.filter((failure) =>
      before.failures.some(
        (entry) => entry.id === failure.id && entry.issueId === failure.issueId,
      ),
    );
    if (!failures.length) return [];
    const lots = after.records.flatMap((entry) =>
      entry.record.kind === "lot" && entry.issueId
        ? [{ lotId: entry.record.data.id, issueId: entry.issueId }]
        : [],
    );
    // One containment read per lot for the whole save, shared by every failure.
    const lotStates = new Map(
      await Promise.all(
        lots.map(
          async (lot) =>
            [
              lot.issueId,
              await store.getContainment(site, lot.issueId),
            ] as const,
        ),
      ),
    );
    const jobs: CorrectionJob[] = [];
    for (const failure of failures) {
      const priorCalibration = before.lab.calibrations.find(
        (entry) => entry.id === failure.id,
      );
      const nextCalibration = after.lab.calibrations.find(
        (entry) => entry.id === failure.id,
      );
      if (!priorCalibration || !nextCalibration) continue;
      const afterReport = reports.get(failure.id);
      if (!afterReport) continue;
      // A changed existing reading is inside the look-back when its old or new
      // timestamp falls in one of this look-back's exposure windows.
      const touches = modified.some(
        (row) =>
          inCorrectionLookBack(afterReport, row.instrumentId, row.oldAt) ||
          inCorrectionLookBack(afterReport, row.instrumentId, row.newAt),
      );
      const candidates: {
        lotId: string;
        lotIssueId: string;
        hold: NonNullable<ContainmentRecord["hold"]>;
      }[] = [];
      for (const lot of lots) {
        const state = lotStates.get(lot.issueId);
        if (!state) continue;
        for (const hold of [state.hold, ...(state.additionalHolds ?? [])]) {
          if (!hold || hold.calibrationIssueId !== failure.issueId) continue;
          if (
            (hold.calculationSemanticsVersion ?? 1) !==
            afterReport.calculationSemanticsVersion
          )
            continue;
          // Only a current second-person approval can be made stale.
          if (!hold.ready || !hold.signer || hold.signer === hold.by) continue;
          if (hold.revision !== before.revision) continue;
          candidates.push({ lotId: lot.lotId, lotIssueId: lot.issueId, hold });
        }
      }
      if (!touches && candidates.length === 0) continue;
      let priorReport: LookBackReport;
      try {
        priorReport = reportForCalibration(
          before.lab,
          priorCalibration,
          before.settings.policy,
        );
      } catch {
        continue;
      }
      const staleApprovals: StaleApproval[] = [];
      for (const { lotId, lotIssueId, hold } of candidates) {
        if (hold.hash !== priorReport.hash || hold.revision !== before.revision)
          continue;
        if (!priorReport.lots.some((lot) => lot.lot === lotId)) continue;
        if (
          hold.hash === afterReport.hash &&
          hold.revision === afterRevision()
        )
          continue;
        staleApprovals.push({
          lotId,
          lotIssueId,
          calibrationId: failure.id,
          generation: hold.generation,
          heldBy: hold.by,
          approvedBy: hold.signer!,
          ...(hold.signedAt ? { approvedAt: hold.signedAt } : {}),
          ...(hold.by === FIXTURE_HOLDER
            ? { fictionalHolder: true as const }
            : {}),
          approvedHash: hold.hash,
          approvedRevision: hold.revision,
        });
      }
      // A save that changes no look-back reading records only when it makes a
      // current approval stale; a changed reading outside the look-back is
      // listed only alongside such a stale approval.
      if (!touches && staleApprovals.length === 0) continue;
      const changes: CorrectionChange[] = modified.map((row) => ({
        id: row.id,
        lot: row.lot,
        unit:
          afterReport.results.find((entry) => entry.measurementId === row.id)
            ?.unit ??
          priorReport.results.find((entry) => entry.measurementId === row.id)
            ?.unit ??
          after.lab.instruments.find((entry) => entry.id === row.instrumentId)
            ?.unit ??
          "",
        before: row.before,
        after: row.after,
      }));
      const revision = afterRevision();
      jobs.push({
        record: {
          id: randomUUID(),
          recordedAt,
          calibrationId: failure.id,
          calibrationIssueId: failure.issueId,
          policy: after.settings.policy,
          changes,
          before: correctionSide(priorReport, before.revision),
          after: correctionSide(afterReport, revision),
          staleApprovals,
        },
        afterRevision: revision,
        landed,
      });
    }
    return jobs;
  }

  async saveRecord(
    site: string,
    revision: string,
    input: unknown,
    authorizeMirror?: (issueId: string) => Promise<void>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    started = Date.now(),
  ): Promise<LabSnapshot> {
    const owner = randomUUID();
    if (
      !(await acquireSampleLease(
        this.db,
        site,
        owner,
        WRITE_LEASE_SECONDS,
        userLeaseWaitMs(started, this.leaseWaitMs),
      ))
    )
      throw appError(APP_ERROR_CODE,
        "Lab setup or another operation is running; retry shortly.",
      );
    try {
      const snapshot = await this.readSnapshot(site);
      await verifySnapshot?.(snapshot);
      const record = parseRecord(input);
      const mapped = snapshot.records.find(
        (entry) => identity(entry.record) === identity(record),
      );
      if (!mapped)
        throw appError(APP_ERROR_CODE,
          "Choose an existing lab record; its identity cannot change.",
        );
      if (record.kind === "lot") {
        if (revision !== snapshot.revision)
          throw appError(APP_ERROR_CODE, "The lab changed. Reload before saving your edit.");
        if (
          mapped.record.kind !== "lot" ||
          !snapshot.guardBandRepairs?.some(
            (repair) => repair.lotId === record.data.id,
          )
        )
          throw appError(APP_ERROR_CODE, "Edit an instrument or calibration on the Lab page.");
        const permitted = structuredClone(mapped.record);
        for (const specification of permitted.data.specifications) {
          if (
            !snapshot.guardBandRepairs.some(
              (repair) =>
                repair.lotId === record.data.id &&
                repair.instrumentId === specification.instrumentId,
            )
          ) continue;
          const proposed = record.data.specifications.find(
            (entry) => entry.instrumentId === specification.instrumentId,
          );
          if (proposed?.decisionRule.kind !== "guarded")
            throw appError(APP_ERROR_CODE,
              "Repair the affected guard band while retaining the recorded limits and guarded decision rule.",
            );
          specification.decisionRule = proposed.decisionRule;
        }
        if (canonical(permitted) !== canonical(record))
          throw appError(APP_ERROR_CODE,
            "Repair only the affected guard band. Retain the lot identity, shipment, customer, instruments and other release specifications.",
          );
        const rows = snapshot.lab.measurements
          .filter((row) => row.lot === record.data.id)
          .map((row) => ({
            ...row,
            decisionRule: record.data.specifications.find(
              (specification) => specification.instrumentId === row.instrumentId,
            )!.decisionRule,
          }));
        const replacements = new Map(rows.map((row) => [row.id, row]));
        mapped.record = record;
        snapshot.lab.measurements = snapshot.lab.measurements.map(
          (row) => replacements.get(row.id) ?? row,
        );
        validateLabEdit({
          ...snapshot,
          records: snapshot.records.filter(
            (entry) =>
              entry.record.kind !== "lot" ||
              entry.record.data.id === record.data.id,
          ),
          lab: {
            ...snapshot.lab,
            measurements: snapshot.lab.measurements.filter(
              (row) => row.lot === record.data.id || !invalidGuardBand(row),
            ),
          },
        });
        return await this.persistEdit(
          site, snapshot, verifySnapshot, record, rows, authorizeMirror,
        );
      }
      if (snapshot.guardBandRepairs?.length) throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
      if (pendingMirror(mapped, snapshot.settings)) {
        if (canonical(record) !== canonical(mapped.record))
          throw appError(APP_ERROR_CODE,
            "Finish saving the exact pending calibration before changing its data.",
          );
      } else if (revision !== snapshot.revision)
        throw appError(APP_ERROR_CODE, "The lab changed. Reload before saving your edit.");
      if (canonical(targets(mapped.record)) !== canonical(targets(record)))
        throw appError(APP_ERROR_CODE,
          "Calibration instrument and standard links cannot change in this editor.",
        );
      if (
        record.kind === "instrument" &&
        mapped.record.kind === "instrument" &&
        record.data.unit !== mapped.record.data.unit &&
        (snapshot.lab.calibrations.some(
          (entry) =>
            entry.instrumentId === record.data.id ||
            entry.standardId === record.data.id,
        ) ||
          snapshot.lab.measurements.some(
            (entry) => entry.instrumentId === record.data.id,
          ) ||
          snapshot.lab.checks?.some(
            (entry) => entry.instrumentId === record.data.id,
          ) ||
          snapshot.records.some(
            (entry) =>
              entry.record.kind === "lot" &&
              entry.record.data.instrumentIds.includes(record.data.id),
          ))
      )
        throw appError(APP_ERROR_CODE,
          `Cannot change unit for ${record.data.id}: historical evidence uses ${mapped.record.data.unit}.`,
        );
      mapped.record = record;
      if (record.kind === "instrument")
        snapshot.lab.instruments = snapshot.lab.instruments.map((entry) =>
          entry.id === record.data.id ? record.data : entry,
        );
      else {
        const calibrationId = record.data.id;
        const index = snapshot.lab.calibrations.findIndex(
          (entry) => entry.id === calibrationId,
        );
        const prior = snapshot.lab.calibrations[index] as OnsetCalibration;
        snapshot.lab.calibrations[index] = record.data;
        if (
          record.data.result === "fail" ||
          (prior.savedOnset && mapped.issueId &&
            (await this.jira.issue(mapped.issueId)).fields.status.name.toLowerCase() === "failed")
        ) {
          await this.attachSavedOnsets(site, snapshot.lab, [{ id: calibrationId }], snapshot.settings.approverGroup);
          const candidate = snapshot.lab.calibrations[index] as OnsetCalibration;
          // A dormant onset was absent from the caller's original snapshot.
          if (!prior.savedOnset && candidate.savedOnset)
            await verifySnapshot?.(snapshot);
        }
      }
      validateLabEdit(snapshot);
      return await this.persistEdit(
        site,
        snapshot,
        verifySnapshot,
        record,
        undefined,
        authorizeMirror,
      );
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async legacyLotCustomer(
    site: string,
    issueId: string,
    authorize: (projectId: string, issueId: string) => Promise<JiraIssue>,
    resolution?: { use: "jira" | "sql"; version: string },
    started = Date.now(),
  ) {
    const owner = randomUUID();
    if (
      !(await acquireSampleLease(
        this.db,
        site,
        owner,
        WRITE_LEASE_SECONDS,
        userLeaseWaitMs(started, this.leaseWaitMs),
      ))
    )
      throw appError(APP_ERROR_CODE, "Another lab operation is running. Retry shortly.");
    try {
      const settings = await this.settings(site);
      const issue = await authorize(settings.projectId, issueId);
      if (issue.id !== issueId || issue.fields.project.id !== settings.projectId || !issue.fields.labels.includes(SAMPLE_LABEL))
        throw new EvidenceUnavailable();
      const mapped = (await this.db.listRecords(site)).find((entry) => entry.issueId === issueId && entry.ready);
      const record = parseRecord(issue.properties?.asfound);
      if (mapped?.record.kind !== "lot" || record.kind !== "lot" || record.data.id !== mapped.record.data.id)
        throw new EvidenceUnavailable();
      const saved = (await this.db.lotCustomerConflicts(site)).get(issueId);
      if (saved && (saved.projectId !== settings.projectId || saved.lotId !== record.data.id))
        throw new EvidenceUnavailable();
      const rawCustomer = record.data.customer !== PRIVATE_LOT_CUSTOMER ? record.data.customer : undefined;
      const current = rawCustomer !== undefined && (saved ||
        (settings.recordsMode === "jira" && rawCustomer !== mapped.record.data.customer))
        ? { projectId: settings.projectId, lotId: record.data.id, jiraCustomer: rawCustomer,
          sqlCustomer: saved?.sqlCustomer ?? mapped.record.data.customer }
        : saved;
      if (!current) {
        if (resolution) throw appError(APP_ERROR_CODE, "The lot customer conflict changed. Reload before resolving it.");
        return;
      }
      const previous = saved && saved.jiraCustomer !== current.jiraCustomer ? saved : null;
      const version = createHash("sha256").update(canonical({ current, previous })).digest("hex");
      if (!resolution) return { ...current, previous, version };
      if (resolution.version !== version) throw appError(APP_ERROR_CODE, "The lot customer conflict changed. Reload before resolving it.");
      if (rawCustomer !== undefined) {
        const fresh = await this.jira.issue(issueId);
        if (fresh.id !== issueId || fresh.fields.project.id !== settings.projectId ||
          !fresh.fields.labels.includes(SAMPLE_LABEL) || canonical(parseRecord(fresh.properties?.asfound)) !== canonical(record))
          throw appError(APP_ERROR_CODE, "The lot customer conflict changed. Reload before resolving it.");
        await this.db.preserveLotCustomerConflict(site, issueId, current, previous ?? undefined);
        await this.jira.setRecord(issueId, settings.recordsMode === "jira" ? record : mapped.record);
      }
      const customer = resolution.use === "jira" ? current.jiraCustomer : current.sqlCustomer;
      await this.db.putRecord(site, { ...mapped.record, data: { ...mapped.record.data, customer } }, issueId, mapped.issueKey, true);
      await this.db.clearLotCustomerConflict(site, issueId);
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async saveMeasurements(
    site: string,
    revision: string,
    input: unknown,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    started = Date.now(),
  ): Promise<LabSnapshot | MeasurementSavePending> {
    const owner = randomUUID();
    if (
      !(await acquireSampleLease(
        this.db,
        site,
        owner,
        WRITE_LEASE_SECONDS,
        userLeaseWaitMs(started, this.leaseWaitMs),
      ))
    )
      throw appError(APP_ERROR_CODE,
        "Lab setup or another operation is running; retry shortly.",
      );
    // Include resolver authorization in the 25-second budget. Only arm the
    // receipt timeout once SQL has acknowledged the measurement write.
    const confirmation: MeasurementConfirmation = {
      deadline: started + 22_000,
      expired: false,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let acknowledge!: () => MeasurementConfirmation;
    const timeout = new Promise<never>((_resolve, reject) => {
      acknowledge = () => {
        timer = setTimeout(() => {
          confirmation.expired = true;
          reject(appError(APP_ERROR_CODE, "Measurement confirmation timed out."));
        }, Math.max(0, confirmation.deadline - Date.now()));
        return confirmation;
      };
    });
    let result: LabSnapshot | MeasurementSavePending;
    try {
      const snapshot = await this.readSnapshot(site);
      await verifySnapshot?.(snapshot);
      if (snapshot.guardBandRepairs?.length) throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
      if (revision !== snapshot.revision)
        throw appError(APP_ERROR_CODE, "The lab changed. Reload before saving your edit.");
      if (!Array.isArray(input) || input.length === 0 || input.length > 1000)
        throw appError(APP_ERROR_CODE,
          "Import at least one measurement and at most 1000 rows per batch.",
        );
      const rows = input.map(parseMeasurement);
      if (new Set(rows.map((row) => row.id)).size !== rows.length)
        throw appError(APP_ERROR_CODE, "Duplicate measurement ids in the import batch.");
      const proposed = new Map(
        snapshot.lab.measurements.map((row) => [row.id, row]),
      );
      const uniqueIds = proposed.size === snapshot.lab.measurements.length;
      for (const row of rows) {
        const previous = uniqueIds
          ? proposed.get(row.id)
          : snapshot.lab.measurements.find((entry) => entry.id === row.id);
        if (
          previous &&
          (previous.lot !== row.lot ||
            previous.instrumentId !== row.instrumentId)
        )
          throw appError(APP_ERROR_CODE,
            `Measurement ${row.id} cannot move to another lot or instrument.`,
          );
        const lot = snapshot.records.find(
          (entry) =>
            entry.record.kind === "lot" && entry.record.data.id === row.lot,
        );
        if (!lot?.issueId || lot.record.kind !== "lot")
          throw appError(APP_ERROR_CODE, `Measurement ${row.id} needs a mapped lot.`);
        const specification = lot.record.data.specifications.find(
          (entry) => entry.instrumentId === row.instrumentId,
        );
        if (
          !specification ||
          specification.lower !== row.lower ||
          specification.upper !== row.upper ||
          specification.U !== row.U ||
          specification.k !== (row.k ?? 2) ||
          canonical(specification.decisionRule) !== canonical(row.decisionRule)
        )
          throw appError(APP_ERROR_CODE,
            `Measurement ${row.id} must retain the lot's recorded release limits, uncertainty and decision rule.`,
          );
        row.customer = lot.record.data.customer;
        row.shipped = lot.record.data.shipped;
      }
      for (const row of rows) proposed.set(row.id, row);
      snapshot.lab.measurements = [...proposed.values()];
      let correctionReports: ReadonlyMap<string, LookBackReport> | undefined;
      try {
        // Match notebook order so validation produces the exact reports the
        // saved snapshot needs, including its order-sensitive report hashes.
        confirmation.validation = validateMeasurementEdit({
          ...snapshot,
          lab: { ...snapshot.lab, measurements: snapshot.lab.measurements.toSorted(byTime) },
        });
      } catch (error: unknown) {
        // Report the original first refusal if several readings fail.
        console.error(
          "Measurement validation preflight failed; retrying in proposal order:",
          errorSummary(error),
        );
        // The fallback reports still let a correction be staged for this save.
        correctionReports = validateLabEdit(snapshot);
      }
      const confirmed = await Promise.race([
        this.persistEdit(
          site, snapshot, verifySnapshot, undefined, rows,
          undefined, undefined, undefined, acknowledge, confirmation.validation,
          correctionReports,
        ),
        timeout,
      ]);
      const byId = new Map(confirmed.lab.measurements.map((row) => [row.id, row]));
      result = rows.every(({ id, at, value }) => {
        const saved = byId.get(id);
        return saved?.at === at && saved.value === value;
      }) ? confirmed : { measurementSave: "reconciling" };
      if (result === confirmed && confirmation.validation)
        measurementViews.set(confirmed, confirmation.validation);
    } catch (error: unknown) {
      if (timer === undefined) throw error;
      result = { measurementSave: "reconciling" };
    } finally {
      let priorDone = confirmation.cacheWrite === undefined;
      let correctionDone = confirmation.correctionWrite === undefined;
      try {
        // Cache writes already issued must finish before another owner enters.
        // The lease also waits for a staged correction, but a slow correction
        // never turns a confirmed receipt into reconciling.
        const release = () => this.db.releaseLease(site, "sample", owner);
        const priorTracked = (confirmation.cacheWrite ?? Promise.resolve()).then(
          () => {
            priorDone = true;
          },
          () => {
            priorDone = true;
          },
        );
        const correctionTracked = (
          confirmation.correctionWrite ?? Promise.resolve()
        ).then(
          () => {
            correctionDone = true;
          },
          () => {
            correctionDone = true;
          },
        );
        const cleanup = Promise.all([priorTracked, correctionTracked]).then(
          release,
        );
        await Promise.race([cleanup, timeout]);
      } catch (error: unknown) {
        if (timer === undefined) throw error;
        // A timeout caused only by the secondary correction write keeps the
        // save's own result; every other stalled stage still reconciles.
        if (!priorDone || correctionDone) result = { measurementSave: "reconciling" };
      } finally {
        clearTimeout(timer);
      }
    }
    return result;
  }

  async run(
    site: string,
    issueId: string,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    background = false,
    started = Date.now(),
  ): Promise<LookBackReport | undefined> {
    return this.runWork(site, issueId, verifySnapshot, background, started);
  }

  private async runWork(
    site: string,
    issueId: string,
    verifySnapshot: ((value: LabSnapshot) => Promise<void>) | undefined,
    background: boolean,
    started: number,
    outcome?: { leaseBusy: boolean },
  ): Promise<LookBackReport | undefined> {
    const owner = randomUUID();
    const waitMs = background ? 0 : userLeaseWaitMs(started, this.leaseWaitMs);
    // Background triggers take no lease and give up quietly; a later reconcile converges.
    if (background) {
      const mappings = await this.db.listRecords(site);
      if (
        !mappings.some(
          (entry) =>
            entry.issueId === issueId &&
            entry.record.kind === "calibration" &&
            entry.ready,
        )
      )
        return undefined;
    }
    if (
      !(await acquireSampleLease(
        this.db,
        site,
        owner,
        WRITE_LEASE_SECONDS,
        waitMs,
      ))
    ) {
      if (background) {
        if (outcome) outcome.leaseBusy = true;
        return undefined;
      }
      throw appError(APP_ERROR_CODE,
        "Lab setup or another look-back is running; retry shortly.",
      );
    }
    try {
      return await this.runUnderLease(site, issueId, verifySnapshot);
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  private async runUnderLease(
    site: string,
    issueId: string,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
  ): Promise<LookBackReport | undefined> {
    const settings = await this.db.getSettings(site);
    if (
      !settings ||
      (await this.db.isResetting(site)) ||
      (await this.db.isSampleCreating(site))
    )
      return undefined;
    const mappings = await this.db.listRecords(site);
    const mapped = mappings.find(
      (entry) =>
        entry.issueId === issueId && entry.record.kind === "calibration",
    );
    if (!mapped || mappings.some((entry) => !entry.ready)) return undefined;
    const issue = await this.jira.issue(issueId);
    if (issue.fields.project.id !== settings.projectId) return undefined;
    const property =
      settings.recordsMode === "jira"
        ? parseRecord(issue.properties?.asfound)
        : mapped.record;
    if (
      property.kind !== "calibration" ||
      identity(property) !== identity(mapped.record)
    )
      return undefined;
    if (
      property.data.result !== "fail" &&
      issue.fields.status.name.toLowerCase() !== "failed"
    ) {
      await this.recoverEvidence(site, settings, issueId);
      return undefined;
    }
    const notebook = await this.notebook(site, settings);
    if (
      notebook.records.some(
        ({ record }) =>
          record.kind === "lot" &&
          record.data.specifications.some(invalidGuardBand),
      ) || notebook.lab.measurements.some(invalidGuardBand)
    )
      throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
    if (verifySnapshot) {
      const snapshot = { settings, ...notebook };
      await verifySnapshot({
        ...snapshot,
        revision: snapshotRevision(snapshot),
      });
    }
    const { lab } = notebook;
    const calibration = lab.calibrations.find(
      (entry) => entry.id === property.data.id,
    );
    if (!calibration)
      throw appError(APP_ERROR_CODE,
        "The failed calibration is missing from the loaded notebook.",
      );
    if (
      calibration.result !== "fail" &&
      issue.fields.status.name.toLowerCase() !== "failed"
    ) {
      await this.recoverEvidence(site, settings, issueId);
      return undefined;
    }
    const report = engineCalculation(reportForCalibration, lab, calibration, settings.policy);
    const previous = await this.db.getRun(site, issueId, report.hash);
    if (!previous) {
      await this.db.putResults(site, issueId, report);
      await this.db.saveRun(site, issueId, report);
    }
    const evidence = {
      hash: report.hash,
    };
    if (
      canonical(issue.properties?.["asfound-lookback"]) !== canonical(evidence)
    )
      await this.jira.setEvidence(issueId, evidence);
    if (settings.writeBack === "system") {
      const commentId = await this.writeEvidence(site, issueId, report);
      if (commentId && commentId !== previous?.commentId)
        await this.db.saveRun(site, issueId, report, commentId);
    }
    return report;
  }

  /** Reconcile previously published evidence even after the failure was corrected. */
  private async recoverEvidence(
    site: string,
    settings: SiteSettings,
    issueId: string,
  ): Promise<void> {
    if (settings.writeBack === "system")
      await this.writeEvidence(site, issueId);
  }

  private async writeEvidence(
    site: string,
    issueId: string,
    report?: LookBackReport,
  ): Promise<string | undefined> {
    const comments = await this.jira.evidenceComments(issueId);
    const groups = new Map<string, EvidenceCommentRef[]>();
    for (const comment of comments) {
      const hash = evidenceHash(comment.body)!;
      groups.set(hash, [...(groups.get(hash) ?? []), comment]);
    }
    // Every confirmer in an owned comment is stored before any comment is
    // rewritten or deleted, so recovery never depends on comment text.
    for (const comment of comments)
      await this.db.saveEvidenceConfirmers(
        site,
        issueId,
        evidenceHash(comment.body)!,
        evidenceConfirmers(comment.body),
      );
    const savedConfirmers = await this.db.listEvidenceConfirmers(site, issueId);
    // Comment ids saved by earlier versions become acknowledged claims, so an
    // invisible comment is pending rather than a licence to post again.
    const acknowledged = await this.db.listEvidenceClaims(site, issueId);
    for (const run of await this.db.listRunComments(site, issueId))
      if (
        !acknowledged.some(
          (claim) => claim.hash === run.hash && claim.commentId,
        )
      )
        await this.db.acknowledgeEvidencePost(
          site,
          issueId,
          run.hash,
          run.commentId,
        );
    const claims = await this.db.listEvidenceClaims(site, issueId);
    const hashes = new Set([
      ...groups.keys(),
      ...claims.map((claim) => claim.hash),
      ...(report ? [report.hash] : []),
    ]);
    let activeId: string | undefined;
    let activePending = false;
    for (const hash of hashes) {
      const entries = groups.get(hash) ?? [];
      const claim = claims.find((entry) => entry.hash === hash);
      const preserveOriginals = entries.some(
        ({ body, visibility }) => visibility !== undefined || evidenceCommentHasLinks(body),
      );
      let body: ReturnType<typeof renderEvidenceSummary> | undefined;
      if (entries.length !== 1 && !preserveOriginals) {
        const saved = await this.db.getRun(site, issueId, hash);
        if (saved) {
          const [headline, ...rest] = summary(saved.report, jiraEvidenceAssumptions(saved.report)).split("\n");
          const visible = new Set(entries.flatMap(({ body }) => evidenceConfirmers(body)));
          body = renderEvidenceSummary({
            headline,
            evidence: rest.join("\n"),
            confirmers: savedConfirmers
              .filter((entry) => entry.hash === hash && visible.has(entry.accountId))
              .map((entry) => entry.accountId),
            pointer: PANEL_POINTER,
          });
        } else if (entries.length > 1)
          throw appError(APP_ERROR_CODE,
            "Stored evidence records are missing. Restore them before duplicate recovery.",
          );
      }
      let commentId: string | undefined;
      if (entries.length) {
        const primary = entries[0];
        if (body && canonical(body) !== canonical(primary.body))
          await this.jira.updateEvidenceComment(issueId, primary.id, body);
        if (!preserveOriginals)
          for (const duplicate of entries.slice(1))
            await this.jira.removeEvidenceComment(issueId, duplicate.id);
        commentId = preserveOriginals ? claim?.commentId ?? primary.id : primary.id;
        if (!claim || claim.owner === "legacy" || claim.commentId !== commentId)
          await this.db.acknowledgeEvidencePost(site, issueId, hash, commentId);
      } else {
        // Invisible acknowledged comments and unknown POSTs never permit a create.
        if (claim) {
          if (hash === report?.hash) activePending = true;
          continue;
        }
        if (!body) continue;
        const owner = randomUUID();
        let claimed: boolean;
        try {
          claimed = await this.db.claimEvidencePost(site, issueId, hash, owner);
        } catch (error: unknown) {
          // A lost SQL acknowledgement is confirmed by reading back this
          // call's own claim; another writer's claim is never taken over.
          // A failed read-back keeps failing closed and stays on the error.
          let readbackError: unknown;
          const confirmed = await this.db
            .listEvidenceClaims(site, issueId)
            .catch((cause: unknown) => {
              readbackError = cause;
              return [];
            })
            .then((claims) =>
              claims.some(
                (entry) =>
                  entry.hash === hash &&
                  entry.owner === owner &&
                  entry.commentId === undefined,
              ),
            );
          if (!confirmed) {
            if (readbackError !== undefined && error instanceof Error)
              error.cause = readbackError;
            throw error;
          }
          claimed = true;
        }
        if (!claimed) {
          if (hash === report?.hash) activePending = true;
          continue;
        }
        try {
          commentId = await this.jira.postEvidenceBody(issueId, body);
        } catch (error: unknown) {
          if (
            error instanceof JiraError &&
            error.status >= 400 &&
            error.status < 500 &&
            error.status !== 408
          )
            await this.db.releaseEvidencePost(site, issueId, hash, owner);
          throw error;
        }
        await this.db.acknowledgeEvidencePost(site, issueId, hash, commentId);
      }
      if (hash === report?.hash) activeId = commentId;
    }
    if (activePending)
      throw appError(APP_ERROR_CODE,
        "The evidence POST has an unknown outcome or is pending visibility. Retry recovery later.",
      );
    return activeId;
  }

  async reconcile(site: string, started = Date.now()): Promise<void> {
    if (Date.now() - started > RECONCILE_BUDGET_MS) return;
    const probe = this.db.reconcileProbe?.bind(this.db);
    const saveStamp = this.db.saveReconcileStamp?.bind(this.db);
    // Probe before listing: a record mapped after the probe differs from the stamp.
    // A probe that fails must never stop the work, so it falls back to a full tick.
    const state = probe && saveStamp ? await probe(site).catch((error: unknown) => {
      console.error("Reconcile probe failed; running a full tick:", errorSummary(error));
      return undefined;
    }) : undefined;
    const records = await this.db.listRecords(site);
    const calibrations = records.filter(
      (entry): entry is MappedRecord & { issueId: string } =>
        entry.record.kind === "calibration" && Boolean(entry.issueId),
    );
    if (!calibrations.length) return;
    if (!state || !saveStamp) {
      await this.reconcileCalibrations(site, calibrations, started, false);
      return;
    }
    if (Date.now() - started > RECONCILE_BUDGET_MS) return;
    const jira = await this.reconcileJiraStamp(
      state.issueIds,
      state.calibrationIssueIds,
    );
    const stored = state.stamp;
    if (jira !== undefined && stored === state.fingerprint + jira) return;
    // Invalidate first so an interrupted or partial tick retries next time.
    if (stored !== undefined) await saveStamp(site, null);
    if (!(await this.reconcileCalibrations(site, calibrations, started, true))) return;
    // The pre work state: anything changed during the tick, including this
    // tick's own writes, differs from it and forces the next tick to run.
    if (jira !== undefined) await saveStamp(site, state.fingerprint + jira);
  }

  /**
   * Hash of every Jira value the calibration reconcile reads. Undefined when
   * any read fails, so the caller falls back to the full reconcile.
   */
  private async reconcileJiraStamp(
    issueIds: readonly string[],
    calibrationIssueIds: readonly string[],
  ): Promise<string | undefined> {
    try {
      const [issues, comments] = await Promise.all([
        Promise.all(
          issueIds.map(async (id) => [id, await this.jira.issue(id)] as const),
        ),
        Promise.all(
          calibrationIssueIds.map(
            async (id) => [id, await this.jira.evidenceComments(id)] as const,
          ),
        ),
      ]);
      return createHash("sha256")
        .update(canonical({ issues, comments }))
        .digest("hex");
    } catch {
      return undefined;
    }
  }

  private async reconcileCalibrations(
    site: string,
    calibrations: readonly (MappedRecord & { issueId: string })[],
    started: number,
    tracked: boolean,
  ): Promise<boolean> {
    const offset = Math.floor(started / RECONCILE_ROTATE_MS) % calibrations.length;
    const failures: unknown[] = [];
    const outcome = tracked ? { leaseBusy: false } : undefined;
    let complete = true;
    for (let index = 0; index < calibrations.length; index++) {
      if (Date.now() - started > RECONCILE_BUDGET_MS) {
        complete = false;
        break;
      }
      const entry = calibrations[(offset + index) % calibrations.length];
      try {
        if (outcome)
          await this.runWork(site, entry.issueId, undefined, true, Date.now(), outcome);
        else await this.run(site, entry.issueId, undefined, true);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
    return complete && !outcome?.leaseBusy;
  }
}

function summary(report: LookBackReport, assumptions = report.assumptions): string {
  return [
    `Computed evidence; disposition by a qualified person. Policy: ${report.policy}.`,
    `${report.counts["still conforms"]} still conform; ${report.counts["now fails"]} now fail; ${report.counts.indeterminate} indeterminate.`,
    `Failure: ${report.failure.instrumentId}, ${report.failure.at}, as-found ${report.failure.asFound}, U ${report.failure.asFoundU}, k ${report.failure.k ?? 2}.`,
    `Lots: ${report.lots.map((lot) => `${lot.lot}: ${lot.verdict} (${lot.measurements})`).join("; ")}.`,
    ...assumptions,
    `look-back ${report.hash}`,
  ].join("\n");
}

export function eventIssueId(event: unknown): string | undefined {
  if (!event || typeof event !== "object" || !("issue" in event))
    return undefined;
  const issue = event.issue;
  if (
    !issue ||
    typeof issue !== "object" ||
    !("id" in issue) ||
    typeof issue.id !== "string" ||
    !/^\d+$/.test(issue.id)
  )
    return undefined;
  return issue.id;
}
