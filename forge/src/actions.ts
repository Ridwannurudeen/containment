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
  evidenceLinkOf,
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
  flaggedLots,
  HELD_LABEL,
  holdForSource,
  matchesFixtureEvidence,
  matchesLotIssue,
  mirror,
  type ContainmentRecord,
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
const evidenceChanged = "The evidence changed. Run run_lookback again before continuing.";
const SAMPLE_COMPARISON_BASIS = "original fictional mass-v3 sample";

type ApprovalState =
  | "none"
  | "repair"
  | "different-source"
  | "expired"
  | "stale-hold"
  | "awaiting"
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
    calibrationIssueId?: string;
    hash: string;
    revision: string;
    calculationSemanticsVersion?: number;
  },
  current: { hash: string; revision: string; calculationSemanticsVersion: number },
  subject = "The recorded approval covers earlier evidence",
): string {
  const upgrade = calculationUpgradeReason({
    calibrationIssueId: hold.calibrationIssueId ?? "",
    hash: hold.hash,
    revision: hold.revision,
    calculationSemanticsVersion: hold.calculationSemanticsVersion,
  });
  const changes: string[] = [];
  if (upgrade) changes.push(upgrade.trim().replace(/\.$/, ""));
  if (hold.hash !== current.hash)
    changes.push(`report hash changed from ${hold.hash} to ${current.hash}`);
  if (hold.revision !== current.revision)
    changes.push(`Lab revision changed from ${hold.revision} to ${current.revision}`);
  return changes.length
    ? `${subject}: ${changes.join("; ")}.`
    : `${subject} does not match the current evidence.`;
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
  const { savedOnset, onsetRevision: _onsetRevision, ...unpinned } = current;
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
    throw new Error(`Choose a valid ${name}.`);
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
      if (calibration.result === "fail")
        reasons.push(`${id} failed calibration ${calibration.id}.`);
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
    if (exposed)
      reasons.push(
        `${instrumentId} remains in the traceability window of failed calibration ${calibration.id}.`,
      );
    if ((exposed || calibrations.includes(failureId)) && onsetReapprovalIds?.includes(failureId))
      onsetNeedsReapproval = true;
  }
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
    throw new Error("Invalid tool inputs.");
  const value = input as Record<string, unknown>;
  if (tool === "check_fit_for_use") {
    identifier(value.instrumentId, "instrument");
    if (value.at !== undefined) parseWhatIf({ pinnedOnset: value.at });
  } else {
    const target = identifier(value.issueId, "Calibration Jira key");
    if (!numericIssueId.test(target) && !jiraKey.test(target) && !parseCaseUriCandidates(target).length)
      throw new Error("Choose a valid Calibration Jira key.");
    if (
      (tool === "explain_verdict" || value.hash !== undefined) &&
      (typeof value.hash !== "string" || !/^[a-f0-9]{64}$/.test(value.hash))
    )
      throw new Error("Use the evidence hash returned by run_lookback.");
    if (tool === "list_suspect_results" && value.offset !== undefined) {
      if (
        typeof value.offset !== "string" ||
        !/^(0|[1-9]\d{0,6})$/.test(value.offset) ||
        (value.offset !== "0" && value.hash === undefined)
      )
        throw new Error("Use a result offset and its current evidence hash.");
    }
    if (tool === "explain_verdict") {
      if ((value.measurementId === undefined) === (value.lotId === undefined))
        throw new Error("Choose one measurement or lot to explain.");
      identifier(value.measurementId ?? value.lotId, "measurement or lot");
    }
  }
  return value;
}

function report(snapshot: LabSnapshot, issueId: string): LookBackReport {
  const failure = snapshot.failures.find((entry) => entry.issueId === issueId);
  const calibration = snapshot.lab.calibrations.find(
    (entry) => entry.id === failure?.id,
  );
  if (!calibration || snapshot.records.some((entry) => !entry.ready))
    throw new Error("Choose a ready failed Calibration from this lab.");
  return reportForCalibration(
    snapshot.lab,
    calibration,
    snapshot.settings.policy,
  );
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
) {
  const results = evidence.results.filter((entry) =>
    ["now fails", "indeterminate", "not accepted at release"].includes(
      entry.overall,
    ),
  );
  const offset = Number(offsetRaw ?? "0");
  if (offset > results.length)
    throw new Error("The result offset is outside this evidence.");
  return {
    ...assessment,
    hash: evidence.hash,
    policy: evidence.policy,
    assumptions: evidence.assumptions,
    total: results.length,
    results: results.slice(offset, offset + 100),
    nextOffset: offset + 100 < results.length ? String(offset + 100) : null,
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
        throw new Error(evidenceChanged);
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
        return respondSuspects(assessment, evidence, value.offset);
      if (tool === "run_lookback")
        return {
          ...assessment,
          continuationHash,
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
        throw new Error("Choose a measurement or lot from the current evidence.");
      return {
        ...assessment,
        ...advisoriesFor(rows, evidence.policy, evaluated.lab.instruments),
        hash: evidence.hash,
        policy: evidence.policy,
        assumptions: evidence.assumptions,
        results: rows,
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
          throw new Error("Choose a recorded instrument from this lab.");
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
    if (snapshot.guardBandRepairs?.length) throw new Error(GUARD_BAND_REPAIR);
    if (snapshot.records.some((entry) => !entry.ready))
      throw new Error("Finish saving the lab before reading its evidence.");
    const base = { saved: false, evidenceNote, revision: snapshot.revision };
    if (tool === "check_fit_for_use") {
      const instrumentId = value.instrumentId as string;
      if (!snapshot.lab.instruments.some((entry) => entry.id === instrumentId))
        throw new Error("Choose a recorded instrument from this lab.");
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
    const assessment = {
      ...base,
      issueKey: calibrationItem.key,
      ...(calibrationId && snapshot.onsetReapprovalIds?.includes(calibrationId)
        ? { onsetNote: ONSET_REAPPROVAL } : {}),
    };
    if (
      value.hash !== undefined &&
      value.hash !== continuationHash &&
      (!numericTarget || value.hash !== evidence.hash)
    )
      throw new Error(evidenceChanged);
    if (tool === "list_suspect_results")
      return respondSuspects(assessment, evidence, value.offset);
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
    if (tool === "run_lookback")
      return {
        ...assessment,
        continuationHash,
        ...readingComparison,
        ...advisoriesFor(evidence.results, evidence.policy, snapshot.lab.instruments),
        report: evidence,
      };

    const lotId = value.lotId as string | undefined;
    const rows = evidence.results.filter((entry) =>
      value.measurementId !== undefined
        ? entry.measurementId === value.measurementId
        : entry.lot === lotId,
    );
    if (!rows.length)
      throw new Error("Choose a measurement or lot from the current evidence.");
    let release: LotRelease | undefined;
    if (lotId !== undefined) {
      const mapped = snapshot.records.find(
        (entry) =>
          entry.record.kind === "lot" && entry.record.data.id === lotId,
      );
      if (!mapped?.issueId)
        throw new Error("Choose a mapped lot from this lab.");
      // Compare Jira evidence on both reads. The snapshot restores the private
      // customer from SQL, so its lot record has a different projection.
      const recordedLot = access.issues.get(mapped.issueId)?.properties?.asfound;
      const item = await access.readIssue(mapped.issueId);
      if (
        snapshot.settings.recordsMode === "jira" &&
        canonical(item.properties?.asfound) !== canonical(recordedLot)
      )
        throw new Error(evidenceChanged);
      const state = await dependencies.db.getContainment(site, mapped.issueId);
      const primaryHold = state?.hold;
      const hold = holdForSource(state, calibrationItem.id);
      const upgradeReason = hold && calculationUpgradeReason(hold);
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
      const currentEvidence = {
        hash: evidence.hash,
        revision: snapshot.revision,
        calculationSemanticsVersion: evidence.calculationSemanticsVersion,
      };
      const thisSource = {
        calibrationIssueId: calibrationItem.id,
        issueKey: calibrationItem.key,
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
        } else if (!hold) {
          approvalState = "different-source";
          const fragment =
            "The recorded hold belongs to a different Calibration.";
          requirement += ` ${fragment}`;
          addConflict("hold-other-source", fragment, {
            calibrationIssueId: primaryHold.calibrationIssueId,
            issueKey: sourceKeyOf(primaryHold.calibrationIssueId),
          });
        } else if (upgradeReason) {
          approvalState = hold.signer ? "expired" : "stale-hold";
          const fragment = `${upgradeReason}Repair the hold and obtain a new second-person approval.`;
          requirement += ` ${fragment}`;
          staleReason = staleEvidenceReason(hold, currentEvidence);
          addConflict("calculation-semantics-changed", fragment, thisSource);
        } else {
          const primaryCalibration = snapshot.records.find(
            (entry) => entry.issueId === primaryHold.calibrationIssueId,
          );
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
              !!calIssue?.fields.labels.includes(SAMPLE_LABEL) &&
              (entry.calibrationIssueId === calibrationItem.id && calIsMassV3
                ? verifiedMassV3
                : matchesFixtureEvidence(snapshot, entry.calibrationIssueId))
            );
          };
          const validFixture = validFixtureFor(hold, hold === primaryHold);
          if (!hold.ready || (hold.signer && hold.signer === hold.by)) {
            approvalState = "repair";
            const fragment = "A completed, different-person approval is missing.";
            requirement += ` ${fragment}`;
            if (!hold.ready) addConflict("hold-not-ready", fragment, thisSource);
            if (hold.signer && hold.signer === hold.by)
              addConflict("self-approval-by-holder", fragment, thisSource);
          } else if (
            !validLot ||
            !item.fields.labels.includes(HELD_LABEL) ||
            !primaryCalibration?.issueKey ||
            canonical(item.properties?.["asfound-containment"]) !==
              canonical(mirror(state, evidenceLinkOf(primaryCalibration.issueKey)))
          ) {
            approvalState = "repair";
            const fragment =
              "The Jira hold marker differs from the authoritative evidence; repair containment before release.";
            requirement += ` ${fragment}`;
            addConflict("jira-marker-differs", fragment, thisSource);
          } else if (hold.hash !== evidence.hash || hold.revision !== snapshot.revision) {
            approvalState = hold.signer ? "expired" : "stale-hold";
            const fragment =
              "The recorded hold is for different or stale evidence.";
            requirement += ` ${fragment}`;
            staleReason = staleEvidenceReason(hold, currentEvidence);
            addConflict("evidence-changed", fragment, thisSource);
          } else if (!validFixture) {
            approvalState = "repair";
            const fragment =
              "The fictional hold no longer matches the sample evidence. A human hold is required.";
            requirement += ` ${fragment}`;
            addConflict("fixture-hold-invalid", fragment, thisSource);
          } else if (!hold.signer) {
            approvalState = "awaiting";
            const fragment =
              "A completed, different-person approval is missing.";
            requirement += ` ${fragment}`;
            addConflict("second-person-approval-missing", fragment, thisSource);
          } else {
            approvalState = "current";
            for (const failure of snapshot.failures) {
              if (failure.issueId === calibrationItem.id) continue;
              const otherReport = report(snapshot, failure.issueId);
              const otherFlagsLot =
                otherReport.held.includes(lotId) ||
                otherReport.customers.some(({ lots }) => lots.includes(lotId));
              if (otherFlagsLot && !holdForSource(state, failure.issueId)) {
                approvalState = "awaiting";
                const fragment =
                  "Another failed Calibration also flags this lot and lacks a hold and second-person approval.";
                requirement += ` ${fragment}`;
                addConflict("other-calibration-unapproved", fragment, {
                  calibrationIssueId: failure.issueId,
                  issueKey: failure.issueKey,
                });
                break;
              }
            }
            if (approvalState === "current") {
              for (const cause of [primaryHold, ...(state.additionalHolds ?? [])]) {
                if (cause === hold) continue;
                const causeFailure = snapshot.failures.find(
                  (failure) => failure.issueId === cause.calibrationIssueId,
                );
                const causeReport = causeFailure
                  ? report(snapshot, cause.calibrationIssueId)
                  : undefined;
                const causeUpgrade = calculationUpgradeReason(cause);
                const causeSource = {
                  calibrationIssueId: cause.calibrationIssueId,
                  issueKey: sourceKeyOf(cause.calibrationIssueId),
                };
                if (
                  (cause !== primaryHold &&
                    cause.calibrationIssueId === primaryHold.calibrationIssueId) ||
                  !causeReport?.lots.some(({ lot }) => lot === lotId) ||
                  !cause.ready ||
                  (cause.signer && cause.signer === cause.by) ||
                  !validFixtureFor(cause, cause === primaryHold)
                ) {
                  approvalState = "repair";
                  const fragment =
                    "A secondary hold on this lot requires containment repair.";
                  requirement += ` ${fragment}`;
                  addConflict("other-hold-repair", fragment, causeSource);
                  break;
                }
                if (
                  causeUpgrade ||
                  cause.hash !== causeReport.hash ||
                  cause.revision !== snapshot.revision
                ) {
                  approvalState = cause.signer ? "expired" : "stale-hold";
                  const fragment =
                    "Another Calibration hold on this lot is for different or stale evidence.";
                  requirement += ` ${fragment}`;
                  addConflict("other-hold-stale", fragment, causeSource);
                  break;
                }
                if (!cause.signer) {
                  approvalState = "awaiting";
                  const fragment =
                    "Another Calibration hold on this lot is awaiting second-person approval.";
                  requirement += ` ${fragment}`;
                  addConflict("other-hold-awaiting", fragment, causeSource);
                  break;
                }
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
        const sourceIsFailure = snapshot.failures.some(
          ({ issueId: id }) => id === entry.calibrationIssueId,
        );
        const sourceReport =
          entry.calibrationIssueId === calibrationItem.id
            ? evidence
            : sourceIsFailure
              ? report(snapshot, entry.calibrationIssueId)
              : undefined;
        const matchesCurrentEvidence =
          !!sourceReport &&
          calculationUpgradeReason(entry) === "" &&
          entry.hash === sourceReport.hash &&
          entry.revision === snapshot.revision;
        const holdStaleReason =
          sourceReport && !matchesCurrentEvidence
            ? staleEvidenceReason(
                entry,
                {
                  hash: sourceReport.hash,
                  revision: snapshot.revision,
                  calculationSemanticsVersion: sourceReport.calculationSemanticsVersion,
                },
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
      const affectedBySource = flaggedLots(evidence).has(lotId);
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
          basis: SAMPLE_COMPARISON_BASIS,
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
      const whoMayApprove = approverGroup
        ? `A member of the Jira group "${approverGroup}" other than ${holderNamed}`
        : `A Jira user other than ${holderNamed}, with permission to edit and comment on lot ${item.key}`;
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
      const openPanel = `Open the Look-back panel on lot ${item.key} (or on the failed Calibration ${calibrationItem.key}).`;
      const transitionStep = `Complete the actual Jira release transition on lot ${item.key} to ${destination}; Jira and the As-Found release gate still apply.`;
      const conflictDetails = unique(conflicts.map(({ detail }) => detail)).join(" ");
      let requiredAction: ReleaseRequiredAction;
      if (approvalState === "current") {
        requiredAction = {
          code: "none-outstanding",
          outstanding: false,
          summary: `The recorded second-person approval matches the current evidence (report hash ${evidence.hash}, Lab revision ${snapshot.revision}). No As-Found approval step is outstanding; the As-Found release gate and Jira's other workflow rules still decide the release transition to ${destination}.`,
          steps: [
            "No hold repair or new approval is required by this source.",
            transitionStep,
          ],
          whoMayApprove: null,
          where: `Jira issue ${item.key}: complete the release transition to ${destination}.`,
          releaseTransition: destination,
        };
      } else if (approvalState === "none") {
        if (!affectedBySource) {
          requiredAction = {
            code: "not-flagged-by-source",
            outstanding: false,
            summary: `The current evidence for ${calibrationItem.key} does not flag lot ${lotId}. No hold or second-person approval is required for it from this source; Jira's workflow gate and any other recorded holds still govern release.`,
            steps: [
              `No As-Found approval action is required for lot ${lotId} from source calibration ${calibrationItem.key}.`,
            ],
            whoMayApprove: null,
            where: `No As-Found approval action is required on lot ${item.key} from source calibration ${calibrationItem.key}.`,
            releaseTransition: destination,
          };
        } else {
          requiredAction = {
            code: "hold-and-approve",
            outstanding: true,
            summary: `Release is refused for lot ${lotId}: it is flagged by ${calibrationItem.key} and no hold is recorded. A hold must be placed under source calibration ${calibrationItem.key}, then a different person must approve the current evidence before release.`,
            steps: [
              openPanel,
              `Choose Hold under source calibration ${calibrationItem.key}.`,
              `A different person chooses Approve release under the same source calibration. Who may approve: ${whoMayApprove}.`,
              transitionStep,
            ],
            whoMayApprove,
            ...(approverGroup ? { approverGroup } : {}),
            where: `Look-back panel on lot ${item.key} (or failed Calibration ${calibrationItem.key}): choose Hold, then Approve release under source calibration ${calibrationItem.key}.`,
            releaseTransition: destination,
          };
        }
      } else if (approvalState === "awaiting") {
        const onlyApprovalMissing = conflicts.every(
          ({ code }) => code === "second-person-approval-missing",
        );
        requiredAction = {
          code: onlyApprovalMissing ? "approve" : "resolve-conflicts",
          outstanding: true,
          summary: `Release is refused for lot ${lotId} on the current evidence. ${conflictDetails} ${whoMayApprove} must approve the current evidence before release.`,
          steps: [
            openPanel,
            ...(onlyApprovalMissing
              ? []
              : [
                  "Resolve each listed conflict under its named source calibration, including a hold and a different person's Approve release where one is missing.",
                ]),
            `A different person chooses Approve release under source calibration ${calibrationItem.key}. Who may approve: ${whoMayApprove}.`,
            transitionStep,
          ],
          whoMayApprove,
          ...(approverGroup ? { approverGroup } : {}),
          where: `Look-back panel on lot ${item.key} (or failed Calibration ${calibrationItem.key}): choose Approve release under source calibration ${calibrationItem.key}.`,
          releaseTransition: destination,
        };
      } else if (approvalState === "expired" || approvalState === "stale-hold") {
        const staleDetails = unique([
          ...(staleReason ? [staleReason] : []),
          ...holds.flatMap(({ staleReason: value }) => (value ? [value] : [])),
          ...conflicts.map(({ detail }) => detail),
        ]);
        const targets = unique(
          holds
            .filter(
              ({ matchesCurrentEvidence, secondPersonApproval, ready }) =>
                !matchesCurrentEvidence ||
                secondPersonApproval !== "recorded" ||
                !ready,
            )
            .map(
              ({ sourceIssueKey, sourceCalibrationId }) =>
                sourceIssueKey ?? sourceCalibrationId,
            ),
        );
        const targetList = targets.length
          ? targets.join(", ")
          : calibrationItem.key;
        requiredAction = {
          code: "repair-hold-and-reapprove",
          outstanding: true,
          summary: `Release is refused for lot ${lotId} on the current evidence. ${staleDetails.join(" ")}${changes.length ? ` What changed: ${changes.join("; ")}.` : ""} The recorded hold and approval must be renewed: choose Repair hold under source calibration ${targetList}, then a different person chooses Approve release under the same source calibration before the Jira release transition to ${destination}.`,
          steps: [
            openPanel,
            ...targets.map((target) =>
              target === calibrationItem.key
                ? `Choose Repair hold under source calibration ${target} to place a new hold on the current evidence.`
                : `Open the failed Calibration ${target} (or this lot's Look-back panel) and choose Repair hold under source calibration ${target} for the current evidence.`,
            ),
            `After the repair, a different person chooses Approve release under the same source calibration. Who may approve: ${whoMayApprove}.`,
            transitionStep,
          ],
          whoMayApprove,
          ...(approverGroup ? { approverGroup } : {}),
          where: `Look-back panel on lot ${item.key} (or failed Calibration ${calibrationItem.key}): choose Repair hold, then Approve release under source calibration ${targetList}.`,
          releaseTransition: destination,
        };
      } else if (approvalState === "repair") {
        const targetList =
          unique(
            conflicts.map(
              ({ sourceIssueKey, sourceCalibrationId }) =>
                sourceIssueKey ?? sourceCalibrationId ?? calibrationItem.key,
            ),
          ).join(", ") || calibrationItem.key;
        requiredAction = {
          code: "repair-containment",
          outstanding: true,
          summary: `Release is refused for lot ${lotId}: containment must be repaired first. ${conflictDetails} After repair, a different person must approve the current evidence before the Jira release transition to ${destination}.`,
          steps: [
            openPanel,
            `Choose Repair hold under source calibration ${targetList} to repair containment.`,
            `After the repair, a different person chooses Approve release under the same source calibration. Who may approve: ${whoMayApprove}.`,
            transitionStep,
          ],
          whoMayApprove,
          ...(approverGroup ? { approverGroup } : {}),
          where: `Look-back panel on lot ${item.key} (or failed Calibration ${calibrationItem.key}): choose Repair hold under source calibration ${targetList}, then Approve release.`,
          releaseTransition: destination,
        };
      } else {
        const otherSource = primaryHold
          ? sourceKeyOf(primaryHold.calibrationIssueId) ??
            primaryHold.calibrationIssueId
          : "another Calibration";
        requiredAction = {
          code: "hold-from-other-source",
          outstanding: true,
          summary: `Release is refused for lot ${lotId}: the recorded hold belongs to a different Calibration (${otherSource}), not to source calibration ${calibrationItem.key}. Place a hold under source calibration ${calibrationItem.key}, then a different person must approve the current evidence before the Jira release transition to ${destination}.`,
          steps: [
            openPanel,
            `Choose Hold under source calibration ${calibrationItem.key}.`,
            `A different person chooses Approve release under the same source calibration. Who may approve: ${whoMayApprove}.`,
            transitionStep,
          ],
          whoMayApprove,
          ...(approverGroup ? { approverGroup } : {}),
          where: `Look-back panel on lot ${item.key}: choose Hold, then Approve release under source calibration ${calibrationItem.key}.`,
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
      ...(release ? { release } : {}),
    };
  };
}
