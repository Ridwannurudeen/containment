import { APP_ERROR_CODE, appError } from "./app-error.ts";
import { createHash } from "node:crypto";
import {
  canonical,
  flagged,
  type Calibration,
  type Lab,
  type LookBackReport,
  type Model,
} from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import {
  evaluateImportedCase,
  extractCaseReviewRef,
  parseCase,
} from "./case-import.ts";
import {
  calculationUpgradeReason,
  causesFlaggingWithoutHold,
  changedEvidence,
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
  flaggedLots,
  HELD_LABEL,
  holdForSource,
  holdMarkerMatches,
  holdNeedsRepair,
  matchesFixtureCalibration,
  matchesFixtureEvidence,
  matchesHoldEvidence,
  matchesLotIssue,
  otherHoldIssue,
  type ContainmentRecord,
  type OtherHoldIssue,
} from "./containment.ts";
import { reportForCalibration } from "./core.ts";
import { StoragePendingError, type Database } from "./database.ts";
import {
  CASE_REVIEW_STALE_LABEL,
  JiraError,
  SAMPLE_LABEL,
  type Jira,
  type JiraIssue,
} from "./jira.ts";
import {
  authorizeLabRead,
  EvidenceUnavailable,
  readEvidenceIssue,
  requireEvidenceBrowse,
} from "./read-auth.ts";
import {
  LEGACY_RELEASE_STATUS,
  ONSET_REAPPROVAL,
  parseRecordId,
  parseWhatIf,
  type OnsetCalibration,
  type SiteSettings,
} from "./records.ts";
import { GUARD_BAND_REPAIR, type LabService, type LabSnapshot } from "./service.ts";

export type AgentTool =
  | "check_fit_for_use"
  | "run_lookback"
  | "list_suspect_results"
  | "explain_verdict";

export interface ActionDependencies {
  db: Pick<
    Database,
    "getSettings" | "listRecords" | "getContainment" | "getImportedCase"
  >;
  user: Pick<Jira, "issue" | "requirePermission">;
  service: Pick<LabService, "readSnapshot">;
  now(): string;
}

const evidenceNote = "computed evidence; disposition by a qualified person";
const nativeReviewRoute =
  "open the Look-back panel on the failed Calibration in Jira to explore or propose an onset change. For Hold, Repair hold or Approve release, open the Look-back panel on the failed Calibration or the Containment panel on the lot (marked Lot); for Clear stale hold, open the Containment panel on the lot (marked Lot) only.";
const evidenceChanged = "The evidence changed. Run run_lookback again before continuing.";

type ApprovalState =
  | "none"
  | "repair"
  | "different-source"
  | "expired"
  | "stale-hold"
  | "awaiting"
  | "approval-interrupted"
  | "current";

interface ReleaseConflict {
  code: string;
  detail: string;
  sourceCalibrationId?: string;
  sourceIssueKey?: string;
}

interface ReleaseHoldSummary {
  role: "primary" | "additional";
  sourceCalibrationId: string;
  sourceIssueKey?: string;
  holder: "fictional-sample-technician" | "jira-user";
  secondPersonApproval: "recorded" | "missing" | "same-person";
  ready: boolean;
  matchesCurrentEvidence: boolean;
  flagsLot?: boolean;
  recorded: { hash: string; revision: string; calculationSemanticsVersion: number };
  staleReason?: string;
}

interface ReleaseReviewChanges {
  basis: string;
  previous: {
    hash: string;
    revision: string;
    counts: LookBackReport["counts"];
    customers: LookBackReport["customers"];
    held: string[];
  };
  current: {
    hash: string;
    revision: string;
    counts: LookBackReport["counts"];
    customers: LookBackReport["customers"];
    held: string[];
  };
  totalsUnchanged: boolean;
  customersLeftReview: LookBackReport["customers"];
  customersJoinedReview: LookBackReport["customers"];
  customersStillOnReview: LookBackReport["customers"];
  lotsLeftReview: string[];
  lotsJoinedReview: string[];
  lotsWithChangedReviewCount: { lot: string; before: number; after: number }[];
}

interface ReleaseRequiredAction {
  code: string;
  outstanding: boolean;
  summary: string;
  steps: string[];
  whoMayApprove: string | null;
  approverGroup?: string;
  where: string;
  releaseTransition: string;
}

interface LotRelease {
  issueKey: string;
  held: boolean;
  sqlHoldRecorded: boolean;
  jiraHoldMarkerPresent: boolean;
  fictionalHolder: boolean;
  approvalState: ApprovalState;
  requirement: string;
  destination: string;
  approvalMatch: {
    recorded: {
      hash: string;
      revision: string;
      calculationSemanticsVersion: number;
    } | null;
    current: {
      hash: string;
      revision: string;
      calculationSemanticsVersion: number;
    };
    hashMatches: boolean;
    revisionMatches: boolean;
    calculationSemanticsMatches: boolean;
    staleReason?: string;
  };
  reviewChanges?: ReleaseReviewChanges;
  affectedBySource: boolean;
  holds: ReleaseHoldSummary[];
  conflicts: ReleaseConflict[];
  requiredAction: ReleaseRequiredAction;
}

/** Why a recorded hold or approval no longer matches the current evidence. */
function staleEvidenceReason(
  hold: {
    calibrationIssueId: string;
    hash: string;
    revision: string;
    calculationSemanticsVersion?: number;
  },
  report: LookBackReport,
  revision: string,
  subject = "The recorded approval covers earlier evidence",
): string {
  const upgrade = calculationUpgradeReason(hold);
  const changed = changedEvidence(hold, hold.calibrationIssueId, {
    report,
    revision,
  });
  return `${subject}: ${upgrade ? `${upgrade.trim()} ` : ""}${changed}`;
}

/**
 * The fictional mass-v3 evidence before the current readings, when its report
 * hash is the one a recorded hold or approval covers. Returns undefined for
 * any other lab or any hash that cannot be reconstructed from the sample.
 */
function approvalBaseline(
  snapshot: LabSnapshot,
  recordedHash: string,
): LookBackReport | undefined {
  const sample = SAMPLES["mass-v3"];
  const stored = snapshot.records.find(
    (entry) =>
      entry.record.kind === "calibration" && entry.record.data.id === sample.failureId,
  );
  // The snapshot attaches a saved onset to its working copy of the calibration.
  const active = snapshot.lab.calibrations.find(
    (entry) => entry.id === sample.failureId,
  );
  const source =
    active ??
    (stored?.record.kind === "calibration" ? stored.record.data : undefined);
  if (!source) return undefined;
  const current = source as OnsetCalibration;
  const { savedOnset, ...unpinned } = current;
  const candidates: Calibration[] = savedOnset ? [unpinned, current] : [unpinned];
  const original = sample.lab();
  const byId = (a: { id: string }, b: { id: string }) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const byTime = (a: { at: string; id: string }, b: { at: string; id: string }) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b);
  // Same deterministic order the lab snapshot uses, so the hash matches.
  const ordered: Lab = {
    ...original,
    instruments: [...original.instruments].sort(byId),
    calibrations: [...original.calibrations].sort(byTime),
    measurements: [...original.measurements].sort(byTime),
    ...(original.checks ? { checks: [...original.checks].sort(byTime) } : {}),
  };
  for (const calibration of candidates) {
    const baseline = reportForCalibration(
      ordered,
      calibration,
      snapshot.settings.policy,
    );
    if (baseline.hash === recordedHash) return baseline;
  }
  return undefined;
}

function identifier(input: unknown, name: string): string {
  if (
    typeof input !== "string" ||
    !input.trim() ||
    input !== input.trim() ||
    input.length > 200 ||
    /[\x00-\x1f\x7f]/.test(input)
  )
    throw appError(APP_ERROR_CODE, `Choose a valid ${name}.`);
  return input;
}

const numericIssueId = /^\d{1,128}$/;
const jiraKey = /^[a-z][a-z0-9_]*-\d+$/i;

function normalizeStatus(status: string): string {
  return status.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

const REFUSAL_STATUS_RE =
  /\b(?:fail(?:ed|ing|ure)?|suspect(?:ed)?|lapsed?|expired?|out of (?:tolerance|calibration|service)|oot|do not use|quarantin(?:e|ed|ing)?|held|hold|reject(?:ed|ing)?|non ?conform(?:ing|ance)?|withdrawn?|recall(?:ed|ing)?|suspend(?:ed|ing)?|block(?:ed|ing)?|overdue|due|retired?|damaged?|defective?|investigat(?:ion|ing|ed)|scrapp?ed|lost|inactive)\b/;
const KNOWN_CONFORMING_STATUS_RE =
  /^(?:to do|in progress|done|open|closed|active|calibrated|approved|passed|pass|released|valid|in calibration|in service|in tolerance|operational|backlog|in review|selected for development|current|ready|available|in use|verified|completed|complete)$/;

function parseCaseUriCandidates(
  input: string,
): { caseId: string; targetId: string }[] {
  if (!input.startsWith("case:")) return [];
  const rest = input.slice(5);
  const candidates: { caseId: string; targetId: string }[] = [];
  for (
    let idx = rest.lastIndexOf(":");
    idx > 0;
    idx = rest.lastIndexOf(":", idx - 1)
  ) {
    try {
      candidates.push({
        caseId: parseRecordId(rest.slice(0, idx), "caseId"),
        targetId: parseRecordId(rest.slice(idx + 1), "targetId"),
      });
    } catch {
      // Skip splits that do not yield valid identifiers.
    }
  }
  return candidates;
}

function advisoriesFor(
  rows: LookBackReport["results"],
  policy: Model,
  instruments: Lab["instruments"],
) {
  const byInstrument = new Map(instruments.map((inst) => [inst.id, inst]));
  let needsUncertaintyAdvisory = false;
  let hasResolution = false;
  let lowReadability = false;
  for (const row of rows) {
    const uPrime = row.models[policy].U[1];
    const tur = uPrime > 0 ? (row.upper - row.lower) / (2 * uPrime) : Infinity;
    if (
      (row.decisionRule.kind === "guarded" && uPrime > row.decisionRule.guardBand) ||
      tur < 4
    ) {
      needsUncertaintyAdvisory = true;
    }
    const inst = byInstrument.get(row.instrumentId);
    if (inst?.resolution !== undefined) {
      hasResolution = true;
      if (row.U / row.k < inst.resolution / (2 * Math.sqrt(3))) {
        lowReadability = true;
      }
    }
  }
  return {
    ...(needsUncertaintyAdvisory
      ? {
          uncertaintyAdvisory:
            "Verdicts compare bias-corrected values with the limits and any fixed release guard band w; combined uncertainty U′ exceeds the guard band or TUR < 4:1 for one or more readings.",
        }
      : {}),
    ...(hasResolution
      ? {
          resolutionNote: lowReadability
            ? "Instrument resolution is recorded metadata, not re-added to U′ (to avoid double-counting); note that one or more readings have measurement standard uncertainty U/k below resolution/(2√3)."
            : "Instrument resolution is recorded metadata, not re-added to U′, to avoid double-counting readability already included in measurement U.",
        }
      : {}),
  };
}

function evaluateFitForUse(
  lab: Lab,
  instrumentId: string,
  at: string,
  failureIds: readonly string[],
  reportByCalibrationId: (calibrationId: string) => LookBackReport,
  jiraStatusOf?: (kind: "instrument" | "calibration", id: string) => string | undefined,
  settings?: SiteSettings,
  onsetReapprovalIds?: readonly string[],
  lookbackTargetOf?: (calibrationId: string) => string | undefined,
  importedCase = false,
) {
  const configuredRefusal = new Set(
    (settings?.refusalStatuses ?? []).flatMap((s) => {
      const raw = s.trim().toLowerCase();
      const norm = normalizeStatus(s);
      return raw ? [raw, norm] : [];
    }),
  );
  const reasons: string[] = [];
  const statusWarnings: string[] = [];
  const missingExpiry: string[] = [];
  const calibrations: string[] = [];
  const failedCalibrations: string[] = [];
  let onsetNeedsReapproval = false;
  const visited = new Set<string>();
  const classifyStatus = (status: string | undefined, reasonText: string, warnText: string) => {
    if (!status) return;
    const trimmed = status.trim();
    const normalized = normalizeStatus(trimmed);
    if (
      REFUSAL_STATUS_RE.test(normalized) ||
      configuredRefusal.has(trimmed.toLowerCase()) ||
      configuredRefusal.has(normalized)
    ) {
      reasons.push(reasonText);
    } else if (!KNOWN_CONFORMING_STATUS_RE.test(normalized)) {
      statusWarnings.push(warnText);
    }
  };
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const status = jiraStatusOf?.("instrument", id);
    classifyStatus(
      status,
      `${id} has Jira status ${status}.`,
      `Unrecognized Jira status "${status}" on instrument ${id}; verify fitness manually or add it to refusalStatuses.`,
    );
    const history = lab.calibrations.filter(
      (entry) => entry.instrumentId === id && Date.parse(entry.at) <= Date.parse(at),
    );
    const latestAt = Math.max(...history.map((entry) => Date.parse(entry.at)));
    const latest = history.filter((entry) => Date.parse(entry.at) === latestAt);
    if (!latest.length)
      reasons.push(`${id} has no calibration recorded at or before ${at}.`);
    if (latest.length > 1)
      reasons.push(`${id} has ambiguous simultaneous calibrations.`);
    for (const calibration of latest) {
      calibrations.push(calibration.id);
      const state = jiraStatusOf?.("calibration", calibration.id);
      classifyStatus(
        state,
        `${id} calibration ${calibration.id} has Jira status ${state}.`,
        `Unrecognized Jira status "${state}" on ${id} calibration ${calibration.id}; verify fitness manually or add it to refusalStatuses.`,
      );
      if (calibration.result === "fail") {
        failedCalibrations.push(calibration.id);
        reasons.push(`${id} failed calibration ${calibration.id}.`);
      }
      if (calibration.validUntil === undefined) missingExpiry.push(id);
      else if (Date.parse(calibration.validUntil) <= Date.parse(at))
        reasons.push(
          `${id} calibration ${calibration.id} lapsed at ${calibration.validUntil}.`,
        );
      if (calibration.standardId) visit(calibration.standardId);
    }
  };
  visit(instrumentId);
  for (const failureId of failureIds) {
    const calibration = lab.calibrations.find((entry) => entry.id === failureId);
    if (!calibration || Date.parse(calibration.at) > Date.parse(at)) continue;
    const evidence = reportByCalibrationId(failureId);
    const exposed = evidence.exposures.some(
      (entry) =>
        entry.instrumentId === instrumentId &&
        entry.path.length > 1 &&
        (!entry.from || Date.parse(entry.from) <= Date.parse(at)) &&
        (!entry.to || Date.parse(entry.to) >= Date.parse(at)),
    );
    if (exposed) {
      failedCalibrations.push(calibration.id);
      reasons.push(
        `${instrumentId} remains in the traceability window of failed calibration ${calibration.id}.`,
      );
    }
    if ((exposed || calibrations.includes(failureId)) && onsetReapprovalIds?.includes(failureId))
      onsetNeedsReapproval = true;
  }
  const failedTargets = [
    ...new Set(
      failedCalibrations
        .map((id) => lookbackTargetOf?.(id))
        .filter((target): target is string => !!target),
    ),
  ];
  const nextStep = failedCalibrations.length
    ? failedTargets.length
      ? `Run run_lookback with issueId ${failedTargets.join(" or ")} for the failed Calibration to review affected results.`
      : "Run run_lookback with the failed Calibration Jira key from Jira to review affected results, or open the Look-back panel in Jira."
    : reasons.length
      ? importedCase
        ? "Review the recorded refusal conditions listed in reasons against the saved case in Lab and its imported calibration records; a qualified person decides whether the instrument may be used. This imported case carries no release authority."
        : "Review the recorded refusal conditions listed in reasons against this instrument's calibration records in Jira, and record a current calibration there if one is missing or lapsed; a qualified person decides whether the instrument may be used."
      : statusWarnings.length
        ? importedCase
          ? "Review the recorded refusal conditions and calibration records for this instrument in the saved case in Lab; this imported case carries no release authority."
          : "Verify the instrument manually in Jira or add its Jira status to refusalStatuses, then open the Look-back panel in Jira to review recorded evidence."
        : importedCase
          ? "Open the saved case in Lab to review this imported instrument's recorded calibration evidence; a missing expiry is not a statement of validity. This imported case carries no release authority."
          : "Open the Look-back panel in Jira to review this instrument's recorded calibration evidence; a missing expiry is not a statement of validity.";
  return {
    instrumentId,
    at,
    refused: reasons.length > 0,
    reasons: [...new Set(reasons)],
    missingExpiry: [...new Set(missingExpiry)],
    calibrations: [...new Set(calibrations)],
    ...(onsetNeedsReapproval ? { onsetNote: ONSET_REAPPROVAL } : {}),
    ...(statusWarnings.length
      ? {
          statusWarning: [...new Set(statusWarnings)].join(" "),
          needsManualReview: true as const,
        }
      : {}),
    limitation:
      "Recorded refusal conditions only; missing expiry does not establish a calibration interval or fitness for a particular measurement.",
    nextStep,
  };
}

function toolInput(tool: AgentTool, input: unknown) {
  const fields = {
    check_fit_for_use: ["instrumentId", "at"],
    run_lookback: ["issueId"],
    list_suspect_results: ["issueId", "hash", "offset"],
    explain_verdict: ["issueId", "hash", "measurementId", "lotId"],
  }[tool];
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !fields.includes(key))
  )
    throw appError(APP_ERROR_CODE, "Invalid tool inputs.");
  const value = input as Record<string, unknown>;
  if (tool === "check_fit_for_use") {
    identifier(value.instrumentId, "instrument");
    if (value.at !== undefined) parseWhatIf({ pinnedOnset: value.at });
  } else {
    const target = identifier(value.issueId, "Calibration Jira key");
    if (!numericIssueId.test(target) && !jiraKey.test(target) && !parseCaseUriCandidates(target).length)
      throw appError(APP_ERROR_CODE, "Choose a valid Calibration Jira key.");
    if (
      (tool === "explain_verdict" || value.hash !== undefined) &&
      (typeof value.hash !== "string" || !/^[a-f0-9]{64}$/.test(value.hash))
    )
      throw appError(APP_ERROR_CODE, "Use the evidence hash returned by run_lookback.");
    if (tool === "list_suspect_results" && value.offset !== undefined) {
      if (
        typeof value.offset !== "string" ||
        !/^(0|[1-9]\d{0,6})$/.test(value.offset) ||
        (value.offset !== "0" && value.hash === undefined)
      )
        throw appError(APP_ERROR_CODE, "Use a result offset and its current evidence hash.");
    }
    if (tool === "explain_verdict") {
      if ((value.measurementId === undefined) === (value.lotId === undefined))
        throw appError(APP_ERROR_CODE, "Choose one measurement or lot to explain.");
      identifier(value.measurementId ?? value.lotId, "measurement or lot");
    }
  }
  return value;
}

const reportCache = new WeakMap<LabSnapshot, Map<string, LookBackReport>>();

function report(snapshot: LabSnapshot, issueId: string): LookBackReport {
  let cached = reportCache.get(snapshot);
  if (!cached) {
    cached = new Map();
    reportCache.set(snapshot, cached);
  }
  const existing = cached.get(issueId);
  if (existing) return existing;
  const failure = snapshot.failures.find((entry) => entry.issueId === issueId);
  const calibration = snapshot.lab.calibrations.find(
    (entry) => entry.id === failure?.id,
  );
  if (!calibration || snapshot.records.some((entry) => !entry.ready))
    throw appError(APP_ERROR_CODE, "Choose a ready failed Calibration from this lab.");
  const computed = reportForCalibration(
    snapshot.lab,
    calibration,
    snapshot.settings.policy,
  );
  cached.set(issueId, computed);
  return computed;
}

const causeReportsCache = new WeakMap<LabSnapshot, Map<string, LookBackReport>>();

/** Current reports for every failed Calibration source, cached per snapshot. */
function causeReports(snapshot: LabSnapshot): ReadonlyMap<string, LookBackReport> {
  let cached = causeReportsCache.get(snapshot);
  if (!cached) {
    cached = new Map(
      snapshot.failures.map((failure) => [
        failure.issueId,
        report(snapshot, failure.issueId),
      ]),
    );
    causeReportsCache.set(snapshot, cached);
  }
  return cached;
}

async function resolveReviewIssue(
  user: Pick<Jira, "issue">,
  projectId: string,
  target: string,
  numericTarget: string | undefined,
): Promise<JiraIssue> {
  if (numericTarget) return readEvidenceIssue(user, projectId, numericTarget);
  let fetched: JiraIssue;
  try {
    fetched = await user.issue(target);
  } catch (error: unknown) {
    if (error instanceof JiraError && error.status === 429) throw error;
    throw new EvidenceUnavailable(error);
  }
  if (fetched.key.toUpperCase() !== target.toUpperCase())
    throw new EvidenceUnavailable();
  return readEvidenceIssue(user, projectId, fetched.id);
}

function respondSuspects(
  assessment: Record<string, unknown>,
  evidence: LookBackReport,
  offsetRaw: unknown,
  continuationHash: string,
  imported = false,
  reviewAvailable = false,
) {
  const results = evidence.results.filter((entry) =>
    ["now fails", "indeterminate", "not accepted at release"].includes(
      entry.overall,
    ),
  );
  const offset = Number(offsetRaw ?? "0");
  if (offset > results.length)
    throw appError(APP_ERROR_CODE, "The result offset is outside this evidence.");
  const nextOffset =
    offset + 100 < results.length ? String(offset + 100) : null;
  const first = results[0];
  const hasEvidenceRows = evidence.results.length > 0;
  const importedRoute = reviewAvailable
    ? "open the case review in Jira"
    : "open the saved case in Lab";
  const nextStep = nextOffset
    ? `Call list_suspect_results again with offset ${nextOffset} and hash set to continuationHash for the next page.`
    : imported
      ? !hasEvidenceRows
        ? `No evidence rows are returned for this imported case; inspect the saved case in Lab${reviewAvailable ? " or open the case review in Jira" : ""}; this imported case carries no release authority.`
        : first
          ? `Pass continuationHash to explain_verdict with a measurementId or lotId (for example measurementId ${first.measurementId} in lot ${first.lot}) to read one result's verdict or a lot's recorded results; inspect the returned evidence or ${importedRoute}; this imported case carries no release authority.`
          : `No suspect results are returned for this evidence; pass continuationHash to explain_verdict with a lotId to read the lot's recorded results; inspect the returned evidence or ${importedRoute}; this imported case carries no release authority.`
      : !hasEvidenceRows
        ? "No evidence rows are returned for this evidence; open the Look-back panel on the failed Calibration in Jira to review its recorded evidence."
        : first
          ? `Pass continuationHash to explain_verdict with a measurementId or lotId (for example measurementId ${first.measurementId} in lot ${first.lot}) to read one result's verdict or a lot's recorded approval state; ${nativeReviewRoute}`
          : `No suspect results are returned for this evidence; pass continuationHash to explain_verdict with a lotId to read the lot's recorded approval state; ${nativeReviewRoute}`;
  return {
    ...assessment,
    hash: evidence.hash,
    continuationHash,
    policy: evidence.policy,
    assumptions: evidence.assumptions,
    total: results.length,
    results: results.slice(offset, offset + 100),
    nextOffset,
    nextStep,
  };
}

export function createAgentActions(dependencies: ActionDependencies) {
  return async (tool: AgentTool, input: unknown, site: string) => {
    const value = toolInput(tool, input);
    const settings = await dependencies.db.getSettings(site);
    if (!settings) throw new EvidenceUnavailable();

    const importedLookback = async (
      caseId: string,
      calibrationId: string,
      extraAssessment: Record<string, unknown>,
      continuationKeyParts: unknown[],
      reviewInfo?: {
        revision?: string;
        reportHash?: string;
        entryRevision: string;
        entryReportHash: string;
        jiraStale?: boolean;
        hasStaleLabel: boolean;
      },
      preloaded?: Awaited<ReturnType<typeof dependencies.db.getImportedCase>>,
    ) => {
      const saved =
        preloaded ??
        (await dependencies.db.getImportedCase(
          site,
          settings.projectId,
          caseId,
        ));
      if (!saved) throw new EvidenceUnavailable();
      const evaluated = evaluateImportedCase(
        parseCase(saved.json),
        saved.policy,
        calibrationId,
      );
      if (!evaluated.report) throw new EvidenceUnavailable();
      const evidence = evaluated.report;
      const continuationHash = createHash("sha256")
        .update(canonical(continuationKeyParts.concat([saved.revision, evidence.hash])))
        .digest("hex");
      if (value.hash !== undefined && value.hash !== continuationHash)
        throw appError(APP_ERROR_CODE, evidenceChanged);
      const reviewState = reviewInfo
        ? reviewInfo.entryRevision !== saved.revision ||
          reviewInfo.entryReportHash !== evidence.hash ||
          (reviewInfo.revision !== undefined &&
            reviewInfo.revision !== saved.revision) ||
          (reviewInfo.reportHash !== undefined &&
            reviewInfo.reportHash !== evidence.hash) ||
          reviewInfo.jiraStale ||
          reviewInfo.hasStaleLabel
          ? ("stale" as const)
          : ("current" as const)
        : undefined;
      const reviewAvailable =
        !!reviewInfo || saved.reviews.some((entry) => !!entry.issueId);
      const assessment = {
        saved: false,
        evidenceNote,
        revision: saved.revision,
        source: "imported-case" as const,
        releaseAuthority: false as const,
        caseId,
        calibrationId,
        ...(reviewState ? { reviewState } : {}),
        ...extraAssessment,
      };
      if (tool === "list_suspect_results")
        return respondSuspects(
          assessment,
          evidence,
          value.offset,
          continuationHash,
          true,
          reviewAvailable,
        );
      if (tool === "run_lookback")
        return {
          ...assessment,
          continuationHash,
          nextStep:
            evidence.results.length === 0
              ? `No evidence rows are returned for this imported case; inspect the saved case in Lab${reviewAvailable ? " or open the case review in Jira" : ""}; this imported case is read-only and carries no release authority.`
              : "Pass continuationHash to list_suspect_results or explain_verdict with a measurementId or lotId from the current evidence; this imported case is read-only and carries no release authority.",
          ...advisoriesFor(evidence.results, evidence.policy, evaluated.lab.instruments),
          report: evidence,
        };
      const lotId = value.lotId as string | undefined;
      const rows = evidence.results.filter((entry) =>
        value.measurementId !== undefined
          ? entry.measurementId === value.measurementId
          : entry.lot === lotId,
      );
      if (!rows.length)
        throw appError(APP_ERROR_CODE, "Choose a measurement or lot from the current evidence.");
      return {
        ...assessment,
        ...advisoriesFor(rows, evidence.policy, evaluated.lab.instruments),
        hash: evidence.hash,
        policy: evidence.policy,
        assumptions: evidence.assumptions,
        results: rows,
        nextStep:
          value.measurementId !== undefined
            ? `This measurement explanation returns no release determination and cannot confirm release status. Pass continuationHash to explain_verdict with lotId ${rows[0].lot} to read the lot's recorded results; inspect the returned evidence or ${reviewAvailable ? "open the case review in Jira" : "open the saved case in Lab"}; this imported case carries no release authority.`
            : `This imported case returns no release determination or release authority; inspect the recorded results and ${reviewAvailable ? "open the case review in Jira or review the saved case in Lab" : "review the saved case in Lab"}.`,
      };
    };

    const resolveCaseUri = async (raw: string) => {
      const candidates = parseCaseUriCandidates(raw);
      if (!candidates.length) return undefined;
      await requireEvidenceBrowse(dependencies.user, settings.projectId);
      for (const candidate of candidates) {
        const saved = await dependencies.db.getImportedCase(
          site,
          settings.projectId,
          candidate.caseId,
        );
        if (saved) return { ...candidate, saved };
      }
      return { ...candidates[0], saved: undefined };
    };

    if (tool === "check_fit_for_use") {
      let resolvedCase:
        | Awaited<ReturnType<typeof resolveCaseUri>>
        | undefined;
      try {
        resolvedCase = await resolveCaseUri(value.instrumentId as string);
      } catch (error: unknown) {
        if (!(error instanceof StoragePendingError)) throw error;
      }
      if (resolvedCase?.saved) {
        const doc = parseCase(resolvedCase.saved.json);
        const evaluated = evaluateImportedCase(doc, resolvedCase.saved.policy);
        if (
          !evaluated.lab.instruments.some(
            (entry) => entry.id === resolvedCase.targetId,
          )
        )
          throw appError(APP_ERROR_CODE, "Choose a recorded instrument from this lab.");
        const at =
          value.at === undefined
            ? dependencies.now()
            : parseWhatIf({ pinnedOnset: value.at }).pinnedOnset!;
        const fit = evaluateFitForUse(
          evaluated.lab,
          resolvedCase.targetId,
          at,
          evaluated.failedCalibrationIds,
          (calId) => evaluated.reports.get(calId)!,
          undefined,
          undefined,
          undefined,
          (calId) => `case:${resolvedCase.caseId}:${calId}`,
          true,
        );
        return {
          saved: false,
          evidenceNote,
          revision: resolvedCase.saved.revision,
          source: "imported-case" as const,
          releaseAuthority: false as const,
          caseId: resolvedCase.caseId,
          ...fit,
        };
      }
    } else {
      const resolvedCase = await resolveCaseUri(value.issueId as string);
      if (resolvedCase) {
        if (!resolvedCase.saved) throw new EvidenceUnavailable();
        return importedLookback(
          resolvedCase.caseId,
          resolvedCase.targetId,
          {},
          ["imported-case", site, resolvedCase.caseId, resolvedCase.targetId],
          undefined,
          resolvedCase.saved,
        );
      }
    }

    const target = tool === "check_fit_for_use" ? "" : (value.issueId as string);
    const numericTarget = numericIssueId.test(target) ? target : undefined;
    const tryImportedReview = async () => {
      const issue = await resolveReviewIssue(
        dependencies.user,
        settings.projectId,
        target,
        numericTarget,
      );
      const ref = extractCaseReviewRef(issue);
      if (!ref) return undefined;
      const saved = await dependencies.db.getImportedCase(
        site,
        settings.projectId,
        ref.caseId,
      );
      const reviewEntry = saved?.reviews.find(
        (entry) =>
          entry.calibrationId === ref.calibrationId &&
          (entry.issueId === issue.id ||
            issue.fields.labels.includes(entry.label)),
      );
      if (!saved || !reviewEntry) return undefined;
      return importedLookback(
        ref.caseId,
        ref.calibrationId,
        { issueKey: issue.key },
        ["imported-case", site, issue.id, issue.key, ref.caseId, ref.calibrationId],
        {
          revision: ref.revision,
          reportHash: ref.reportHash,
          entryRevision: reviewEntry.revision,
          entryReportHash: reviewEntry.reportHash,
          jiraStale: reviewEntry.jiraStale,
          hasStaleLabel: issue.fields.labels.includes(CASE_REVIEW_STALE_LABEL),
        },
        saved,
      );
    };
    const tryImportedReviewOnFallback = async () => {
      if (tool === "check_fit_for_use") return undefined;
      try {
        return await tryImportedReview();
      } catch (error: unknown) {
        if (error instanceof EvidenceUnavailable) return undefined;
        throw error;
      }
    };

    let access: Awaited<ReturnType<typeof authorizeLabRead>>;
    let browseChecked = false;
    const authUser: ActionDependencies["user"] = {
      issue: (id) => dependencies.user.issue(id),
      requirePermission: async (projectId, permission) => {
        await dependencies.user.requirePermission(projectId, permission);
        if (permission === "BROWSE_PROJECTS") browseChecked = true;
      },
    };
    try {
      access = await authorizeLabRead(
        dependencies.db,
        authUser,
        site,
        settings,
        undefined,
        true,
      );
    } catch (error: unknown) {
      if (browseChecked && error instanceof EvidenceUnavailable) {
        const imported = await tryImportedReviewOnFallback();
        if (imported) return imported;
      }
      throw error;
    }

    if (tool !== "check_fit_for_use" && !access.mappedRecords.length) {
      const imported = await tryImportedReview();
      if (imported) return imported;
      throw new EvidenceUnavailable();
    }

    if (
      numericTarget &&
      !access.mappedRecords.some(
        (entry) =>
          entry.issueId === numericTarget && entry.record.kind === "calibration",
      )
    ) {
      const imported = await tryImportedReview();
      if (imported) return imported;
      throw new EvidenceUnavailable();
    }

    // The caller's read covers the ticket behind a saved onset too.
    let snapshot: LabSnapshot;
    try {
      snapshot = await dependencies.service.readSnapshot(
        site,
        access.issues,
        access.readIssue,
      );
      await access.verifySnapshot(snapshot);
    } catch (error: unknown) {
      const imported = await tryImportedReviewOnFallback();
      if (imported) return imported;
      throw error;
    }
    if (snapshot.guardBandRepairs?.length) throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
    if (snapshot.records.some((entry) => !entry.ready))
      throw appError(APP_ERROR_CODE, "Finish saving the lab before reading its evidence.");
    const base = { saved: false, evidenceNote, revision: snapshot.revision };
    if (tool === "check_fit_for_use") {
      const instrumentId = value.instrumentId as string;
      if (!snapshot.lab.instruments.some((entry) => entry.id === instrumentId))
        throw appError(APP_ERROR_CODE, "Choose a recorded instrument from this lab.");
      const at =
        value.at === undefined
          ? dependencies.now()
          : parseWhatIf({ pinnedOnset: value.at }).pinnedOnset!;
      const fit = evaluateFitForUse(
        snapshot.lab,
        instrumentId,
        at,
        snapshot.failures.map((failure) => failure.id),
        (calId) => {
          const failure = snapshot.failures.find((entry) => entry.id === calId)!;
          return report(snapshot, failure.issueId);
        },
        (kind, id) => {
          const mapping = snapshot.records.find(
            (entry) => entry.record.kind === kind && entry.record.data.id === id,
          );
          return mapping?.issueId
            ? access!.issues.get(mapping.issueId)?.fields.status.name
            : undefined;
        },
        snapshot.settings,
        snapshot.onsetReapprovalIds,
        (calibrationId) =>
          snapshot.failures.find((failure) => failure.id === calibrationId)
            ?.issueKey,
      );
      return {
        ...base,
        ...fit,
      };
    }
    const matches = numericTarget
      ? [access.issues.get(numericTarget)]
      : [...access.issues.values()].filter(
          (issue) => issue.key.toUpperCase() === target.toUpperCase(),
        );
    let calibrationItem = matches[0];
    if (
      matches.length !== 1 ||
      !calibrationItem ||
      !jiraKey.test(calibrationItem.key) ||
      !snapshot.failures.some((failure) => failure.issueId === calibrationItem!.id)
    ) {
      const imported = await tryImportedReview();
      if (imported) return imported;
      throw new EvidenceUnavailable();
    }

    const evidence = report(snapshot, calibrationItem.id);
    const continuationHash = createHash("sha256")
      .update(canonical([
        site,
        calibrationItem.id,
        calibrationItem.key,
        snapshot.revision,
        evidence.hash,
      ]))
      .digest("hex");
    const calibrationId = snapshot.failures.find(({ issueId }) => issueId === calibrationItem.id)?.id;
    const needsOnsetReapproval =
      !!calibrationId && !!snapshot.onsetReapprovalIds?.includes(calibrationId);
    const assessment = {
      ...base,
      issueKey: calibrationItem.key,
      ...(needsOnsetReapproval ? { onsetNote: ONSET_REAPPROVAL } : {}),
    };
    if (
      value.hash !== undefined &&
      value.hash !== continuationHash &&
      (!numericTarget || value.hash !== evidence.hash)
    )
      throw appError(APP_ERROR_CODE, evidenceChanged);
    if (tool === "list_suspect_results")
      return respondSuspects(
        assessment,
        evidence,
        value.offset,
        continuationHash,
      );
    const sample = SAMPLES["mass-v3"];
    const isMassV3 = snapshot.failures.some(
      (failure) =>
        failure.issueId === calibrationItem.id && failure.id === sample.failureId,
    );
    const hasSampleLabel = calibrationItem.fields.labels.includes(SAMPLE_LABEL);
    const verifiedMassV3 =
      isMassV3 &&
      hasSampleLabel &&
      matchesFixtureEvidence(snapshot, calibrationItem.id);
    const originalReadings = new Map(
      verifiedMassV3 ? sample.lab().measurements.map(({ id, value }) => [id, value] as const) : [],
    );
    const changedReadings = originalReadings.size
      ? evidence.results.flatMap(({ measurementId, lot, value, unit }) => {
          const before = originalReadings.get(measurementId);
          return before !== undefined && value !== before
            ? [{ measurementId, lot, before, after: value, unit }]
            : [];
        })
      : [];
    const readingComparison = changedReadings.length
      ? { changedReadings, comparisonBasis: "original fictional mass-v3 sample" }
      : { changedReadings };
    if (tool === "run_lookback") {
      const exampleLot = evidence.held[0] ?? evidence.customers[0]?.lots[0];
      const example = exampleLot
        ? `lotId ${exampleLot} (or another flagged lotId or a measurementId from list_suspect_results)`
        : "a lotId or a measurementId from list_suspect_results";
      return {
        ...assessment,
        continuationHash,
        nextStep: needsOnsetReapproval
          ? `The saved onset needs re-approval under the current approval rules: open the Look-back panel on the failed Calibration ${calibrationItem.key} in Jira to re-approve it, then run run_lookback again. To review current evidence now, pass continuationHash to list_suspect_results or explain_verdict with ${example}.`
          : `Pass continuationHash to explain_verdict with ${example} to read a result or a lot's recorded approval state and required action; open the Look-back panel on the failed Calibration ${calibrationItem.key} in Jira to review a hold, onset or release action.`,
        ...readingComparison,
        ...advisoriesFor(evidence.results, evidence.policy, snapshot.lab.instruments),
        report: evidence,
      };
    }

    const lotId = value.lotId as string | undefined;
    const rows = evidence.results.filter((entry) =>
      value.measurementId !== undefined
        ? entry.measurementId === value.measurementId
        : entry.lot === lotId,
    );
    if (!rows.length)
      throw appError(APP_ERROR_CODE, "Choose a measurement or lot from the current evidence.");
    let release: LotRelease | undefined;
    if (lotId !== undefined) {
      const mapped = snapshot.records.find(
        (entry) =>
          entry.record.kind === "lot" && entry.record.data.id === lotId,
      );
      if (!mapped?.issueId)
        throw appError(APP_ERROR_CODE, "Choose a mapped lot from this lab.");
      // Compare Jira evidence on both reads. The snapshot restores the private
      // customer from SQL, so its lot record has a different projection.
      const recordedLot = access.issues.get(mapped.issueId)?.properties?.asfound;
      const item = await access.readIssue(mapped.issueId);
      if (
        snapshot.settings.recordsMode === "jira" &&
        canonical(item.properties?.asfound) !== canonical(recordedLot)
      )
        throw appError(APP_ERROR_CODE, evidenceChanged);
      const state = await dependencies.db.getContainment(site, mapped.issueId);
      const primaryHold = state?.hold;
      const hold = holdForSource(state, calibrationItem.id);
      for (const entry of [primaryHold, ...(state?.additionalHolds ?? [])]) {
        if (entry && !access.issues.has(entry.calibrationIssueId))
          await access.readIssue(entry.calibrationIssueId);
      }
      const marked =
        item.fields.labels.includes(HELD_LABEL) ||
        Object.hasOwn(item.properties ?? {}, "asfound-containment");
      const anyHoldRecorded =
        !!primaryHold || !!(state?.additionalHolds?.length);
      let requirement =
        "No hold recorded; the workflow gate must check current release eligibility.";
      let approvalState: ApprovalState = "none";
      const conflicts: ReleaseConflict[] = [];
      const sourceKeyOf = (calibrationIssueId: string) =>
        snapshot.records.find(
          ({ issueId, record }) =>
            issueId === calibrationIssueId && record.kind === "calibration",
        )?.issueKey;
      const addConflict = (
        code: string,
        fragment: string,
        source?: { calibrationIssueId: string; issueKey?: string },
      ) => {
        conflicts.push({
          code,
          detail: fragment.trim(),
          ...(source ? { sourceCalibrationId: source.calibrationIssueId } : {}),
          ...(source?.issueKey ? { sourceIssueKey: source.issueKey } : {}),
        });
      };
      const reports = causeReports(snapshot);
      const affectedBySource = flaggedLots(evidence).has(lotId);
      const flaggingSources = [...reports.entries()]
        .filter(([, sourceReport]) => flaggedLots(sourceReport).has(lotId))
        .map(([source]) => source);
      const approvalSourceId = affectedBySource
        ? calibrationItem.id
        : flaggingSources[0] ?? calibrationItem.id;
      const approvalSourceKey =
        sourceKeyOf(approvalSourceId) ?? calibrationItem.key;
      const approvalReport = reports.get(approvalSourceId) ?? evidence;
      const approvalHold = holdForSource(state, approvalSourceId);
      const approvalUpgradeReason =
        approvalHold && calculationUpgradeReason(approvalHold);
      const currentEvidence = {
        hash: evidence.hash,
        revision: snapshot.revision,
        calculationSemanticsVersion: evidence.calculationSemanticsVersion,
      };
      const thisSource = {
        calibrationIssueId: approvalSourceId,
        issueKey: approvalSourceKey,
      };
      let staleReason: string | undefined;
      if (marked || anyHoldRecorded) {
        requirement =
          "Release needs second-person approval of current evidence by someone other than the person who placed the hold.";
        if (!primaryHold) {
          approvalState = "repair";
          const fragment =
            "The Jira hold marker has no authoritative SQL hold; repair containment before release.";
          requirement += ` ${fragment}`;
          addConflict("jira-marker-without-sql-hold", fragment, thisSource);
        } else if (
          state.lotId !== lotId ||
          state.lotIssueId !== mapped.issueId
        ) {
          approvalState = "repair";
          const fragment = "The recorded hold does not match this lot.";
          requirement += ` ${fragment}`;
          addConflict("hold-lot-mismatch", fragment, {
            calibrationIssueId: primaryHold.calibrationIssueId,
            issueKey: sourceKeyOf(primaryHold.calibrationIssueId),
          });
        } else if (!approvalHold) {
          approvalState = "different-source";
          const fragment =
            "The recorded hold belongs to a different Calibration.";
          requirement += ` ${fragment}`;
          addConflict("hold-other-source", fragment, {
            calibrationIssueId: primaryHold.calibrationIssueId,
            issueKey: sourceKeyOf(primaryHold.calibrationIssueId),
          });
        } else if (approvalUpgradeReason) {
          approvalState = approvalHold.signer ? "expired" : "stale-hold";
          const fragment = `${approvalUpgradeReason}Repair the hold and obtain a new second-person approval.`;
          requirement += ` ${fragment}`;
          staleReason = staleEvidenceReason(
            approvalHold,
            approvalReport,
            snapshot.revision,
          );
          addConflict("calculation-semantics-changed", fragment, thisSource);
        } else {
          let validLot = false;
          if (item.properties?.asfound !== undefined) {
            try {
              validLot = matchesLotIssue(item, snapshot.settings.projectId, lotId);
            } catch {
              // An incomplete or malformed Jira lot cannot support approval.
            }
          }
          const validFixtureFor = (
            entry: NonNullable<typeof primaryHold>,
            isPrimary: boolean,
          ) => {
            if (entry.by !== FIXTURE_HOLDER) return true;
            if (!isPrimary) return false;
            const calIssue = access.issues.get(entry.calibrationIssueId);
            const calIsMassV3 = snapshot.failures.some(
              (failure) =>
                failure.issueId === entry.calibrationIssueId &&
                failure.id === sample.failureId,
            );
            return (
              lotId === FIXTURE_HOLD_LOT &&
              !!calIssue &&
              matchesFixtureCalibration(
                calIssue,
                snapshot.settings.projectId,
                entry.calibrationIssueId,
              ) &&
              (entry.calibrationIssueId === approvalSourceId && calIsMassV3
                ? verifiedMassV3
                : matchesFixtureEvidence(snapshot, entry.calibrationIssueId))
            );
          };
          const validFixture = validFixtureFor(
            approvalHold,
            approvalHold === primaryHold,
          );
          const approvalMatching = matchesHoldEvidence(
            approvalHold,
            approvalSourceId,
            { report: approvalReport, revision: snapshot.revision },
          );
          if (
            !approvalHold.ready &&
            approvalHold.signer &&
            approvalHold.signer !== approvalHold.by &&
            approvalMatching &&
            validLot &&
            holdMarkerMatches(state, item, snapshot) &&
            validFixture
          ) {
            approvalState = "approval-interrupted";
            const fragment =
              "The reviewer who started this approval must resume it with Approve release.";
            requirement += ` ${fragment}`;
            addConflict("approval-interrupted", fragment, thisSource);
          } else if (holdNeedsRepair(approvalHold)) {
            approvalState = "repair";
            const fragment = "A completed, different-person approval is missing.";
            requirement += ` ${fragment}`;
            if (!approvalHold.ready) addConflict("hold-not-ready", fragment, thisSource);
            if (approvalHold.signer && approvalHold.signer === approvalHold.by)
              addConflict("self-approval-by-holder", fragment, thisSource);
          } else if (!validLot || !holdMarkerMatches(state, item, snapshot)) {
            approvalState = "repair";
            const fragment =
              "The Jira hold marker differs from the authoritative evidence; repair containment before release.";
            requirement += ` ${fragment}`;
            addConflict("jira-marker-differs", fragment, thisSource);
          } else if (!approvalMatching) {
            approvalState = approvalHold.signer ? "expired" : "stale-hold";
            const fragment =
              "The recorded hold is for different or stale evidence.";
            requirement += ` ${fragment}`;
            staleReason = staleEvidenceReason(
              approvalHold,
              approvalReport,
              snapshot.revision,
            );
            addConflict("evidence-changed", fragment, thisSource);
          } else if (!validFixture) {
            approvalState = "repair";
            const fragment =
              "The fictional hold no longer matches the sample evidence. A human hold is required.";
            requirement += ` ${fragment}`;
            addConflict("fixture-hold-invalid", fragment, thisSource);
          } else if (!approvalHold.signer) {
            approvalState = "awaiting";
            const fragment =
              "A completed, different-person approval is missing.";
            requirement += ` ${fragment}`;
            addConflict("second-person-approval-missing", fragment, thisSource);
            // An unsigned source does not hide a stale, clearable or repaired
            // hold on another source of the same lot.
            for (const cause of [primaryHold, ...(state.additionalHolds ?? [])]) {
              if (cause === approvalHold) continue;
              const causeReport = reports.get(cause.calibrationIssueId);
              const causeFlags =
                !!causeReport && flaggedLots(causeReport).has(lotId);
              const causeSource = {
                calibrationIssueId: cause.calibrationIssueId,
                issueKey: sourceKeyOf(cause.calibrationIssueId),
              };
              if (
                !causeFlags ||
                !matchesHoldEvidence(cause, cause.calibrationIssueId, {
                  report: causeReport ?? null,
                  revision: snapshot.revision,
                })
              ) {
                approvalState = cause.signer ? "expired" : "stale-hold";
                const staleFragment =
                  "Another Calibration hold on this lot is for different or stale evidence.";
                requirement += ` ${staleFragment}`;
                addConflict("other-hold-stale", staleFragment, causeSource);
                break;
              }
            }
          } else {
            approvalState = "current";
            const unheld = causesFlaggingWithoutHold(state, lotId, reports).filter(
              (source) => source !== approvalSourceId,
            );
            if (unheld.length) {
              approvalState = "awaiting";
              const fragment =
                "Another failed Calibration also flags this lot and lacks a hold and second-person approval.";
              requirement += ` ${fragment}`;
              const source = unheld[0];
              addConflict("other-calibration-unapproved", fragment, {
                calibrationIssueId: source,
                issueKey: sourceKeyOf(source),
              });
            }
            if (approvalState === "current") {
              for (const cause of [primaryHold, ...(state.additionalHolds ?? [])]) {
                if (cause === approvalHold) continue;
                const causeReport = reports.get(cause.calibrationIssueId);
                const causeFlags =
                  !!causeReport && flaggedLots(causeReport).has(lotId);
                const causeSource = {
                  calibrationIssueId: cause.calibrationIssueId,
                  issueKey: sourceKeyOf(cause.calibrationIssueId),
                };
                if (!causeFlags) {
                  approvalState = cause.signer ? "expired" : "stale-hold";
                  const fragment =
                    "Another Calibration hold on this lot is for different or stale evidence.";
                  requirement += ` ${fragment}`;
                  addConflict("other-hold-stale", fragment, causeSource);
                  break;
                }
                const causeMatching = matchesHoldEvidence(
                  cause,
                  cause.calibrationIssueId,
                  { report: causeReport ?? null, revision: snapshot.revision },
                );
                if (
                  causeMatching &&
                  !cause.ready &&
                  cause.signer &&
                  cause.signer !== cause.by &&
                  validFixtureFor(cause, cause === primaryHold)
                ) {
                  approvalState = "approval-interrupted";
                  const fragment =
                    "Another Calibration approval was interrupted; the reviewer who started it must resume it with Approve release.";
                  requirement += ` ${fragment}`;
                  addConflict("approval-interrupted", fragment, causeSource);
                  break;
                }
                let blocker: OtherHoldIssue | undefined = otherHoldIssue(
                  cause,
                  lotId,
                  causeReport,
                  snapshot.revision,
                  cause !== primaryHold &&
                    cause.calibrationIssueId === primaryHold.calibrationIssueId,
                );
                if (
                  blocker === "fictional-holder" &&
                  cause === primaryHold &&
                  validFixtureFor(cause, true)
                )
                  blocker = undefined;
                if (!blocker) continue;
                if (blocker === "stale") {
                  approvalState = cause.signer ? "expired" : "stale-hold";
                  const fragment =
                    "Another Calibration hold on this lot is for different or stale evidence.";
                  requirement += ` ${fragment}`;
                  addConflict("other-hold-stale", fragment, causeSource);
                } else if (blocker === "unsigned") {
                  approvalState = "awaiting";
                  const fragment =
                    "Another Calibration hold on this lot is awaiting second-person approval.";
                  requirement += ` ${fragment}`;
                  addConflict("other-hold-awaiting", fragment, causeSource);
                } else {
                  approvalState = "repair";
                  const fragment =
                    "A secondary hold on this lot requires containment repair.";
                  requirement += ` ${fragment}`;
                  addConflict("other-hold-repair", fragment, causeSource);
                }
                break;
              }
            }
            if (approvalState === "current") {
              requirement +=
                " Second-person approval is recorded; the workflow gate must still check current release eligibility.";
            }
          }
        }
      }
      const holds: ReleaseHoldSummary[] = [];
      const describeHold = (
        entry: NonNullable<ContainmentRecord["hold"]>,
        role: "primary" | "additional",
      ): ReleaseHoldSummary => {
        const sourceKey = sourceKeyOf(entry.calibrationIssueId);
        const sourceReport =
          entry.calibrationIssueId === calibrationItem.id
            ? evidence
            : reports.get(entry.calibrationIssueId);
        const matchesCurrentEvidence = matchesHoldEvidence(
          entry,
          entry.calibrationIssueId,
          { report: sourceReport ?? null, revision: snapshot.revision },
        );
        const holdStaleReason =
          sourceReport && !matchesCurrentEvidence
            ? staleEvidenceReason(
                entry,
                sourceReport,
                snapshot.revision,
                `The ${role} hold for ${sourceKey ?? entry.calibrationIssueId} covers earlier evidence`,
              )
            : undefined;
        const flagsLot = sourceReport
          ? flaggedLots(sourceReport).has(lotId)
          : undefined;
        return {
          role,
          sourceCalibrationId: entry.calibrationIssueId,
          ...(sourceKey ? { sourceIssueKey: sourceKey } : {}),
          holder:
            entry.by === FIXTURE_HOLDER
              ? "fictional-sample-technician"
              : "jira-user",
          secondPersonApproval: !entry.signer
            ? "missing"
            : entry.signer === entry.by
              ? "same-person"
              : "recorded",
          ready: entry.ready,
          matchesCurrentEvidence,
          ...(flagsLot === undefined ? {} : { flagsLot }),
          recorded: {
            hash: entry.hash,
            revision: entry.revision,
            calculationSemanticsVersion: entry.calculationSemanticsVersion ?? 1,
          },
          ...(holdStaleReason ? { staleReason: holdStaleReason } : {}),
        };
      };
      if (state?.hold) holds.push(describeHold(state.hold, "primary"));
      for (const entry of state?.additionalHolds ?? [])
        holds.push(describeHold(entry, "additional"));
      const baseline =
        verifiedMassV3 && hold
          ? approvalBaseline(snapshot, hold.hash)
          : undefined;
      let reviewChanges: ReleaseReviewChanges | undefined;
      if (baseline && hold) {
        const beforeFlagged = flaggedLots(baseline);
        const afterFlagged = flaggedLots(evidence);
        const reviewCount = (value: LookBackReport, lot: string) =>
          value.results.filter((row) => row.lot === lot && flagged(row)).length;
        const lots = [
          ...new Set([
            ...baseline.results.map((row) => row.lot),
            ...evidence.results.map((row) => row.lot),
          ]),
        ].sort();
        reviewChanges = {
          basis: "original fictional mass-v3 sample",
          previous: {
            hash: baseline.hash,
            revision: hold.revision,
            counts: baseline.counts,
            customers: baseline.customers,
            held: baseline.held,
          },
          current: {
            hash: evidence.hash,
            revision: snapshot.revision,
            counts: evidence.counts,
            customers: evidence.customers,
            held: evidence.held,
          },
          totalsUnchanged: canonical(baseline.counts) === canonical(evidence.counts),
          customersLeftReview: baseline.customers.filter(
            ({ customer }) =>
              !evidence.customers.some((entry) => entry.customer === customer),
          ),
          customersJoinedReview: evidence.customers.filter(
            ({ customer }) =>
              !baseline.customers.some((entry) => entry.customer === customer),
          ),
          customersStillOnReview: evidence.customers.filter(({ customer }) =>
            baseline.customers.some((entry) => entry.customer === customer),
          ),
          lotsLeftReview: [...beforeFlagged]
            .filter((lot) => !afterFlagged.has(lot))
            .sort(),
          lotsJoinedReview: [...afterFlagged]
            .filter((lot) => !beforeFlagged.has(lot))
            .sort(),
          lotsWithChangedReviewCount: lots
            .map((lot) => ({
              lot,
              before: reviewCount(baseline, lot),
              after: reviewCount(evidence, lot),
            }))
            .filter(({ before, after }) => before !== after),
        };
      }
      const destination =
        snapshot.settings.releaseStatus ?? LEGACY_RELEASE_STATUS;
      const approverGroup = snapshot.settings.approverGroup;
      const fictionalHolder = (hold ?? primaryHold)?.by === FIXTURE_HOLDER;
      const holderNamed =
        hold ?? primaryHold
          ? fictionalHolder
            ? "the fictional sample technician who placed the hold"
            : "the person who placed the hold"
          : "the person who places the hold";
      const approverWording = (holder: string) =>
        approverGroup
          ? `A member of the Jira group "${approverGroup}" other than ${holder}, with permission to edit and comment on lot ${item.key}`
          : `A Jira user other than ${holder}, with permission to edit and comment on lot ${item.key}`;
      const whoMayApprove = approverWording(holderNamed);
      const customerText = (entries: LookBackReport["customers"]) =>
        entries
          .map(({ customer, lots }) => `${customer} (${lots.join(", ")})`)
          .join(", ");
      const changes: string[] = [];
      if (reviewChanges) {
        if (reviewChanges.customersLeftReview.length)
          changes.push(
            `${customerText(reviewChanges.customersLeftReview)} left the customer review list`,
          );
        if (reviewChanges.customersJoinedReview.length)
          changes.push(
            `${customerText(reviewChanges.customersJoinedReview)} joined the customer review list`,
          );
        if (reviewChanges.lotsLeftReview.length)
          changes.push(
            `lots ${reviewChanges.lotsLeftReview.join(", ")} left the flagged lot list`,
          );
        if (reviewChanges.lotsJoinedReview.length)
          changes.push(
            `lots ${reviewChanges.lotsJoinedReview.join(", ")} joined the flagged lot list`,
          );
        if (changedReadings.length)
          changes.push(
            `changed readings: ${changedReadings
              .map(
                ({ measurementId, lot, before, after, unit }) =>
                  `${measurementId} (${lot}) ${before} to ${after} ${unit}`,
              )
              .join("; ")}`,
          );
        if (reviewChanges.totalsUnchanged)
          changes.push(
            `overall counts are unchanged (${Object.entries(reviewChanges.current.counts)
              .map(([name, count]) => `${name}: ${count}`)
              .join(", ")})`,
          );
      }
      const unique = (values: string[]) => [...new Set(values)];
      const lotPanel = `Containment panel on lot ${item.key} (marked Lot)`;
      const panelFor = (sourceKeys: string[]) => {
        const keys = unique(sourceKeys);
        return keys.length === 1
          ? `${lotPanel} or the Look-back panel on failed Calibration ${keys[0]}`
          : lotPanel;
      };
      const openPanelFor = (sourceKeys: string[]) => `Open the ${panelFor(sourceKeys)}.`;
      const openLotPanel = `Open the ${lotPanel}.`;
      const transitionStep = `Complete the actual Jira release transition on lot ${item.key} to ${destination}; Jira and the Containment release gate still apply.`;
      const conflictDetails = unique(conflicts.map(({ detail }) => detail)).join(" ");
      let requiredAction: ReleaseRequiredAction;
      if (approvalState === "current") {
        const anchoredElsewhere = approvalSourceId !== calibrationItem.id;
        requiredAction = {
          code: "none-outstanding",
          outstanding: false,
          summary: anchoredElsewhere
            ? `The recorded second-person approval under source calibration ${approvalSourceKey} matches the current evidence for that source (report hash ${approvalReport.hash}, Lab revision ${snapshot.revision}). No Containment approval step is outstanding; the Containment release gate and Jira's other workflow rules still decide the release transition to ${destination}.`
            : `The recorded second-person approval matches the current evidence (report hash ${evidence.hash}, Lab revision ${snapshot.revision}). No Containment approval step is outstanding; the Containment release gate and Jira's other workflow rules still decide the release transition to ${destination}.`,
          steps: [
            anchoredElsewhere
              ? `No hold repair or new approval is required under source calibration ${approvalSourceKey}; the queried calibration does not flag lot ${lotId}.`
              : "No hold repair or new approval is required by this source.",
            transitionStep,
          ],
          whoMayApprove: null,
          where: `Jira issue ${item.key}: complete the release transition to ${destination}.`,
          releaseTransition: destination,
        };
      } else if (approvalState === "none") {
        const unheld = causesFlaggingWithoutHold(state, lotId, reports);
        const otherUnheld = unheld.filter(
          (source) => source !== calibrationItem.id,
        );
        if (otherUnheld.length) {
          const fragment =
            "Another failed Calibration also flags this lot and lacks a hold and second-person approval.";
          for (const source of otherUnheld) {
            requirement += ` ${fragment}`;
            addConflict("other-calibration-unapproved", fragment, {
              calibrationIssueId: source,
              issueKey: sourceKeyOf(source),
            });
          }
        }
        if (!unheld.length) {
          requiredAction = {
            code: "not-flagged-by-source",
            outstanding: false,
            summary: `No failed Calibration flags lot ${lotId} on the current evidence: ${calibrationItem.key} does not flag it and no other failed Calibration flags it. No Containment hold or second-person approval applies on the current evidence; Jira's workflow gate decides the release transition to ${destination}.`,
            steps: [
              `No Containment approval action is required for lot ${lotId}: no failed Calibration flags it on the current evidence.`,
            ],
            whoMayApprove: null,
            where: `No Containment approval action is required on lot ${item.key}: no failed Calibration flags it on the current evidence.`,
            releaseTransition: destination,
          };
        } else {
          const unheldKeys = unique(
            unheld.map((source) => sourceKeyOf(source) ?? source),
          );
          const keyList = unheldKeys.join(", ");
          requiredAction = {
            code: "hold-and-approve",
            outstanding: true,
            summary: `Release is refused for lot ${lotId}: it is flagged by ${keyList} and no hold is recorded. A hold must be placed under source calibration ${keyList}, then a different person must approve the current evidence before release.`,
            steps: [
              openPanelFor(unheldKeys),
              ...unheld.flatMap((source) => {
                const key = sourceKeyOf(source) ?? source;
                return [
                  `Choose Hold under source calibration ${key}.`,
                  `A different person chooses Approve release under source calibration ${key}. Who may approve: ${whoMayApprove}.`,
                ];
              }),
              transitionStep,
            ],
            whoMayApprove,
            ...(approverGroup ? { approverGroup } : {}),
            where: `${panelFor(unheldKeys)}: choose Hold, then Approve release under source calibration ${keyList}.`,
            releaseTransition: destination,
          };
        }
      } else if (approvalState === "awaiting") {
        const onlyApprovalMissing = conflicts.every(
          ({ code }) => code === "second-person-approval-missing",
        );
        const sourceLabelOf = (conflict: ReleaseConflict) =>
          conflict.sourceIssueKey ??
          conflict.sourceCalibrationId ??
          approvalSourceKey;
        const pendingHold = unique(
          conflicts
            .filter(({ code }) => code === "other-calibration-unapproved")
            .map(sourceLabelOf),
        );
        const pendingApprove = unique(
          conflicts
            .filter(({ code }) =>
              [
                "second-person-approval-missing",
                "other-hold-awaiting",
                "other-calibration-unapproved",
              ].includes(code),
            )
            .map(sourceLabelOf),
        );
        const choices = [
          ...pendingHold.map(
            (source) => `Hold under source calibration ${source}`,
          ),
          ...pendingApprove.map(
            (source) => `Approve release under source calibration ${source}`,
          ),
        ];
        const pendingSources = unique([...pendingHold, ...pendingApprove]);
        requiredAction = {
          code: onlyApprovalMissing ? "approve" : "resolve-conflicts",
          outstanding: true,
          summary: `Release is refused for lot ${lotId} on the current evidence. ${conflictDetails} A different person must approve the current evidence under source calibration ${pendingApprove.join(", ")} before release. Who may approve: ${whoMayApprove}.`,
          steps: [
            openPanelFor(pendingSources),
            ...pendingHold.map(
              (source) => `Choose Hold under source calibration ${source}.`,
            ),
            ...pendingApprove.map(
              (source) =>
                `A different person chooses Approve release under source calibration ${source}. Who may approve: ${whoMayApprove}.`,
            ),
            transitionStep,
          ],
          whoMayApprove,
          ...(approverGroup ? { approverGroup } : {}),
          where: `${panelFor(pendingSources)}: choose ${choices.join(", then ")}.`,
          releaseTransition: destination,
        };
      } else if (approvalState === "approval-interrupted") {
        const targets = unique(
          conflicts
            .filter(({ code }) => code === "approval-interrupted")
            .map(
              ({ sourceIssueKey, sourceCalibrationId }) =>
                sourceIssueKey ?? sourceCalibrationId ?? approvalSourceKey,
            ),
        );
        const targetList = targets.join(", ") || approvalSourceKey;
        requiredAction = {
          code: "resume-approval",
          outstanding: true,
          summary: `Release is refused for lot ${lotId} on the current evidence. ${conflictDetails} The reviewer who started the interrupted approval must resume it with Approve release under source calibration ${targetList}; another person cannot finish an interrupted approval.`,
          steps: [
            openPanelFor(targets),
            ...targets.map(
              (target) =>
                `The reviewer who started the approval resumes Approve release under source calibration ${target}; Jira edit and comment permissions still apply.`,
            ),
            transitionStep,
          ],
          whoMayApprove: `The reviewer who started the approval, with permission to edit and comment on lot ${item.key}`,
          ...(approverGroup ? { approverGroup } : {}),
          where: `${panelFor(targets)}: the reviewer who started the approval resumes Approve release under source calibration ${targetList}.`,
          releaseTransition: destination,
        };
      } else if (approvalState === "expired" || approvalState === "stale-hold") {
        const staleDetails = unique([
          ...(staleReason ? [staleReason] : []),
          ...holds.flatMap(({ staleReason: value }) => (value ? [value] : [])),
          ...conflicts.map(({ detail }) => detail),
        ]);
        const holdTarget = (entry: ReleaseHoldSummary) =>
          entry.sourceIssueKey ?? entry.sourceCalibrationId;
        const clearTargets = unique(
          holds.filter(({ flagsLot }) => flagsLot !== true).map(holdTarget),
        );
        const flaggedHolds = holds.filter(({ flagsLot }) => flagsLot === true);
        const interruptedHold = (entry: ReleaseHoldSummary) =>
          entry.matchesCurrentEvidence &&
          !entry.ready &&
          entry.secondPersonApproval === "recorded";
        const resumeTargets = unique(
          flaggedHolds.filter(interruptedHold).map(holdTarget),
        );
        const approvalTargets = unique(
          flaggedHolds
            .filter(
              ({ matchesCurrentEvidence, ready, secondPersonApproval }) =>
                matchesCurrentEvidence &&
                ready &&
                secondPersonApproval === "missing",
            )
            .map(holdTarget),
        );
        const repairTargets = unique(
          flaggedHolds
            .filter(
              (entry) =>
                !interruptedHold(entry) &&
                (!entry.matchesCurrentEvidence ||
                  !entry.ready ||
                  entry.secondPersonApproval === "same-person"),
            )
            .map(holdTarget),
        );
        const repairList =
          repairTargets.join(", ") ||
          (clearTargets.length || approvalTargets.length || resumeTargets.length
            ? ""
            : approvalSourceKey);
        const approvalList = approvalTargets.join(", ");
        const resumeList = resumeTargets.join(", ");
        const clearList = clearTargets.join(", ");
        const activeTargets = unique([
          ...repairTargets,
          ...resumeTargets,
          ...approvalTargets,
        ]);
        const renewing = "the person who places the renewed hold";
        const whereParts: string[] = [];
        if (repairTargets.length)
          whereParts.push(
            `choose Repair hold under source calibration ${repairList}, then Approve release under the same source calibration`,
          );
        if (resumeTargets.length)
          whereParts.push(
            `the reviewer who started the approval resumes it with Approve release under source calibration ${resumeList}`,
          );
        if (approvalTargets.length)
          whereParts.push(
            `a different person chooses Approve release under source calibration ${approvalList}`,
          );
        if (clearTargets.length)
          whereParts.push(
            repairTargets.length || resumeTargets.length || approvalTargets.length
              ? `from the ${lotPanel}, choose Clear stale hold under source calibration ${clearList}`
              : `choose Clear stale hold under source calibration ${clearList}`,
          );
        if (!whereParts.length)
          whereParts.push("choose Repair hold, then Approve release");
        let summary = `Release is refused for lot ${lotId} on the current evidence. ${staleDetails.join(" ")}${changes.length ? ` What changed: ${changes.join("; ")}.` : ""} `;
        if (repairTargets.length) {
          summary += `The recorded hold and approval must be renewed: choose Repair hold under source calibration ${repairList}, then a different person chooses Approve release under the same source calibration before the Jira release transition to ${destination}.`;
          if (approvalTargets.length)
            summary += ` A different person must choose Approve release under source calibration ${approvalList} for the already recorded current hold.`;
          if (resumeTargets.length)
            summary += ` The reviewer who started the interrupted approval must resume it with Approve release under source calibration ${resumeList}.`;
          if (clearTargets.length)
            summary += ` Once that approval is current, choose Clear stale hold under source calibration ${clearList}.`;
        } else if (approvalTargets.length || resumeTargets.length) {
          if (approvalTargets.length)
            summary += `The current hold is already recorded and needs only second-person approval: a different person chooses Approve release under source calibration ${approvalList} before the Jira release transition to ${destination}.`;
          if (resumeTargets.length)
            summary += ` The interrupted approval must be resumed by the reviewer who started it with Approve release under source calibration ${resumeList} before the Jira release transition to ${destination}.`;
          if (clearTargets.length)
            summary += ` Once every other cause has current approval, choose Clear stale hold under source calibration ${clearList} from the ${lotPanel}.`;
        } else if (clearTargets.length) {
          summary += `A recorded hold is stale and its source no longer flags this lot: choose Clear stale hold under source calibration ${clearList} once every other cause has current approval before the Jira release transition to ${destination}.`;
        } else {
          summary += `The recorded hold and approval must be renewed before the Jira release transition to ${destination}.`;
        }
        requiredAction = {
          code: repairTargets.length
            ? "repair-hold-and-reapprove"
            : resumeTargets.length
              ? "resume-approval"
              : approvalTargets.length
                ? "approve"
                : clearTargets.length
                  ? "clear-stale-hold"
                  : "repair-hold-and-reapprove",
          outstanding: true,
          summary,
          steps: [
            activeTargets.length ? openPanelFor(activeTargets) : openLotPanel,
            ...repairTargets.map((target) =>
              target === approvalSourceKey
                ? `Choose Repair hold under source calibration ${target} to place a new hold on the current evidence.`
                : `Open the ${lotPanel} or the Look-back panel on failed Calibration ${target} and choose Repair hold under source calibration ${target} for the current evidence.`,
            ),
            ...(repairTargets.length
              ? [
                  `After the repair, a different person chooses Approve release under source calibration ${repairList}. Who may approve: ${approverWording(renewing)}.`,
                ]
              : []),
            ...resumeTargets.map(
              (target) =>
                `The reviewer who started the approval resumes Approve release under source calibration ${target}; Jira edit and comment permissions still apply.`,
            ),
            ...approvalTargets.map(
              (target) =>
                `A different person chooses Approve release under source calibration ${target}. Who may approve: ${whoMayApprove}.`,
            ),
            ...clearTargets.map(
              (target) =>
                `Open the ${lotPanel} and choose Clear stale hold under source calibration ${target} once every other cause has current approval.`,
            ),
            transitionStep,
          ],
          whoMayApprove: repairTargets.length
            ? approverWording(renewing)
            : resumeTargets.length
              ? `The reviewer who started the approval, with permission to edit and comment on lot ${item.key}`
              : approvalTargets.length
                ? whoMayApprove
                : null,
          ...((repairTargets.length || resumeTargets.length || approvalTargets.length) &&
          approverGroup
            ? { approverGroup }
            : {}),
          where: `${panelFor(activeTargets)}: ${whereParts.join("; then ")}.`,
          releaseTransition: destination,
        };
      } else if (approvalState === "repair") {
        const orphan = conflicts.some(
          ({ code }) => code === "jira-marker-without-sql-hold",
        );
        const targets = unique(
          conflicts.map(
            ({ sourceIssueKey, sourceCalibrationId }) =>
              sourceIssueKey ?? sourceCalibrationId ?? approvalSourceKey,
          ),
        );
        const targetList = targets.join(", ") || approvalSourceKey;
        if (orphan) {
          const placing = approverWording("the person who places the hold");
          requiredAction = {
            code: "repair-containment",
            outstanding: true,
            summary: `Release is refused for lot ${lotId}: containment must be repaired first. ${conflictDetails} Reconcile the existing unresolved Jira hold marker on lot ${item.key}, then choose Hold under source calibration ${approvalSourceKey}; after the hold is placed, a different person must approve the current evidence before the Jira release transition to ${destination}.`,
            steps: [
              openPanelFor([approvalSourceKey]),
              `Reconcile the existing unresolved Jira hold marker on lot ${item.key} before placing another hold.`,
              `Choose Hold under source calibration ${approvalSourceKey}.`,
              `After the hold is placed, a different person chooses Approve release under source calibration ${approvalSourceKey}. Who may approve: ${placing}.`,
              transitionStep,
            ],
            whoMayApprove: placing,
            ...(approverGroup ? { approverGroup } : {}),
            where: `${panelFor([approvalSourceKey])}: reconcile the existing unresolved Jira hold marker, then choose Hold under source calibration ${approvalSourceKey}, then Approve release.`,
            releaseTransition: destination,
          };
        } else {
          const renewing = "the person who places the renewed hold";
          const routeTargets = targets.length ? targets : [approvalSourceKey];
          requiredAction = {
            code: "repair-containment",
            outstanding: true,
            summary: `Release is refused for lot ${lotId}: containment must be repaired first. ${conflictDetails} After repair, a different person must approve the current evidence before the Jira release transition to ${destination}.`,
            steps: [
              openPanelFor(routeTargets),
              ...(targets.length
                ? targets.map((target) =>
                    target === approvalSourceKey
                      ? `Choose Repair hold under source calibration ${target} to repair containment.`
                      : `Open the ${lotPanel} or the Look-back panel on failed Calibration ${target} and choose Repair hold under source calibration ${target} to repair containment.`,
                  )
                : [
                    `Choose Repair hold under source calibration ${approvalSourceKey} to repair containment.`,
                  ]),
              `After the repair, a different person chooses Approve release under source calibration ${targetList}. Who may approve: ${approverWording(renewing)}.`,
              transitionStep,
            ],
            whoMayApprove: approverWording(renewing),
            ...(approverGroup ? { approverGroup } : {}),
            where: `${panelFor(routeTargets)}: choose Repair hold under source calibration ${targetList}, then Approve release.`,
            releaseTransition: destination,
          };
        }
      } else {
        const otherSource = primaryHold
          ? sourceKeyOf(primaryHold.calibrationIssueId) ??
            primaryHold.calibrationIssueId
          : "another Calibration";
        const placing = approverWording("the person who places the hold");
        requiredAction = {
          code: "hold-from-other-source",
          outstanding: true,
          summary: `Release is refused for lot ${lotId}: the recorded hold belongs to a different Calibration (${otherSource}), not to source calibration ${approvalSourceKey}. Place a hold under source calibration ${approvalSourceKey}, then a different person must approve the current evidence before the Jira release transition to ${destination}.`,
          steps: [
            openPanelFor([approvalSourceKey]),
            `Choose Hold under source calibration ${approvalSourceKey}.`,
            `A different person chooses Approve release under source calibration ${approvalSourceKey}. Who may approve: ${placing}.`,
            transitionStep,
          ],
          whoMayApprove: placing,
          ...(approverGroup ? { approverGroup } : {}),
          where: `${panelFor([approvalSourceKey])}: choose Hold, then Approve release under source calibration ${approvalSourceKey}.`,
          releaseTransition: destination,
        };
      }
      release = {
        issueKey: item.key,
        held: marked || anyHoldRecorded,
        sqlHoldRecorded: anyHoldRecorded,
        jiraHoldMarkerPresent: marked,
        fictionalHolder,
        approvalState,
        requirement,
        destination,
        approvalMatch: {
          recorded: hold
            ? {
                hash: hold.hash,
                revision: hold.revision,
                calculationSemanticsVersion:
                  hold.calculationSemanticsVersion ?? 1,
              }
            : null,
          current: currentEvidence,
          hashMatches: !!hold && hold.hash === evidence.hash,
          revisionMatches: !!hold && hold.revision === snapshot.revision,
          calculationSemanticsMatches:
            !!hold &&
            (hold.calculationSemanticsVersion ?? 1) ===
              evidence.calculationSemanticsVersion,
          ...(staleReason ? { staleReason } : {}),
        },
        ...(reviewChanges ? { reviewChanges } : {}),
        affectedBySource,
        holds,
        conflicts,
        requiredAction,
      };
    }
    return {
      ...assessment,
      ...readingComparison,
      ...advisoriesFor(rows, evidence.policy, snapshot.lab.instruments),
      hash: evidence.hash,
      policy: evidence.policy,
      assumptions: evidence.assumptions,
      results: rows,
      ...(release
        ? { release }
        : {
            nextStep: `This measurement explanation returns no release determination and cannot confirm release status. Pass continuationHash to explain_verdict with lotId ${rows[0].lot} to read the lot's recorded approval state and required action; ${nativeReviewRoute}`,
          }),
    };
  };
}
