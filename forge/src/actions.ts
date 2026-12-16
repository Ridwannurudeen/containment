import { createHash } from "node:crypto";
import {
  canonical,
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
  HELD_LABEL,
  holdForSource,
  matchesFixtureEvidence,
  matchesLotIssue,
  mirror,
} from "./containment.ts";
import { reportForCalibration } from "./core.ts";
import type { Database } from "./database.ts";
import { JiraError, SAMPLE_LABEL, type Jira, type JiraIssue } from "./jira.ts";
import {
  authorizeLabRead,
  EvidenceUnavailable,
  readEvidenceIssue,
  requireEvidenceBrowse,
} from "./read-auth.ts";
import {
  LEGACY_RELEASE_STATUS,
  parseRecordId,
  parseWhatIf,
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
const REFUSAL_STATUS_RE =
  /^(failed|fail|suspect|lapsed|expired|out[\s_-]*of[\s_-]*tolerance|oot|quarantined|quarantine|held|hold|rejected|non[\s_-]*conforming|withdrawn|recalled|suspended|blocked)$/i;
const KNOWN_CONFORMING_STATUS_RE =
  /^(to\s*do|in\s*progress|done|open|closed|active|calibrated|approved|passed|pass|released|valid|in\s*calibration|current|ready|available|in\s*use|verified|completed|complete)$/i;

function parseCaseUri(input: string): { caseId: string; targetId: string } | undefined {
  const match = /^case:([^:]+):(.+)$/.exec(input);
  if (!match) return undefined;
  try {
    return {
      caseId: parseRecordId(match[1], "caseId"),
      targetId: parseRecordId(match[2], "targetId"),
    };
  } catch {
    return undefined;
  }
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
      if (row.U < inst.resolution / (2 * Math.sqrt(3))) {
        lowReadability = true;
      }
    }
  }
  return {
    ...(needsUncertaintyAdvisory
      ? {
          uncertaintyAdvisory:
            "Verdicts compare bias-corrected values against the fixed release guard band w; combined uncertainty U′ exceeds the guard band or TUR < 4:1 for one or more readings.",
        }
      : {}),
    ...(hasResolution
      ? {
          resolutionNote: lowReadability
            ? "Instrument resolution is recorded metadata, not re-added to U′ (to avoid double-counting); note that one or more readings have measurement U below resolution/(2√3)."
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
) {
  const configuredRefusal = new Set(
    (settings?.refusalStatuses ?? [])
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const reasons: string[] = [];
  const statusWarnings: string[] = [];
  const missingExpiry: string[] = [];
  const calibrations: string[] = [];
  const visited = new Set<string>();
  const classifyStatus = (status: string | undefined, reasonText: string, warnText: string) => {
    if (!status) return;
    const trimmed = status.trim();
    if (REFUSAL_STATUS_RE.test(trimmed) || configuredRefusal.has(trimmed.toLowerCase())) {
      reasons.push(reasonText);
    } else if (!KNOWN_CONFORMING_STATUS_RE.test(trimmed)) {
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
    if (
      evidence.exposures.some(
        (entry) =>
          entry.instrumentId === instrumentId &&
          entry.path.length > 1 &&
          (!entry.from || Date.parse(entry.from) <= Date.parse(at)) &&
          (!entry.to || Date.parse(entry.to) >= Date.parse(at)),
      )
    )
      reasons.push(
        `${instrumentId} remains in the traceability window of failed calibration ${calibration.id}.`,
      );
  }
  return {
    instrumentId,
    at,
    refused: reasons.length > 0,
    reasons: [...new Set(reasons)],
    missingExpiry: [...new Set(missingExpiry)],
    calibrations: [...new Set(calibrations)],
    ...(statusWarnings.length
      ? { statusWarning: [...new Set(statusWarnings)].join(" ") }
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
    if (!numericIssueId.test(target) && !jiraKey.test(target) && !parseCaseUri(target))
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
    ) => {
      const saved = await dependencies.db.getImportedCase(
        site,
        settings.projectId,
        caseId,
      );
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
      const assessment = {
        saved: false,
        evidenceNote,
        revision: saved.revision,
        source: "imported-case" as const,
        releaseAuthority: false as const,
        caseId,
        calibrationId,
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

    if (tool === "check_fit_for_use") {
      const caseUri = parseCaseUri(value.instrumentId as string);
      if (caseUri) {
        await requireEvidenceBrowse(dependencies.user, settings.projectId);
        const saved = await dependencies.db.getImportedCase(
          site,
          settings.projectId,
          caseUri.caseId,
        );
        if (!saved) throw new EvidenceUnavailable();
        const doc = parseCase(saved.json);
        const evaluated = evaluateImportedCase(doc, saved.policy);
        if (
          !evaluated.lab.instruments.some(
            (entry) => entry.id === caseUri.targetId,
          )
        )
          throw new Error("Choose a recorded instrument from this lab.");
        const at =
          value.at === undefined
            ? dependencies.now()
            : parseWhatIf({ pinnedOnset: value.at }).pinnedOnset!;
        const reportCache = new Map<string, LookBackReport>();
        const fit = evaluateFitForUse(
          evaluated.lab,
          caseUri.targetId,
          at,
          evaluated.failedCalibrationIds,
          (calId) => {
            let cached = reportCache.get(calId);
            if (!cached) {
              cached = evaluateImportedCase(doc, saved.policy, calId).report!;
              reportCache.set(calId, cached);
            }
            return cached;
          },
        );
        return {
          saved: false,
          evidenceNote,
          revision: saved.revision,
          source: "imported-case" as const,
          releaseAuthority: false as const,
          caseId: caseUri.caseId,
          ...fit,
        };
      }
    } else {
      const caseUri = parseCaseUri(value.issueId as string);
      if (caseUri) {
        await requireEvidenceBrowse(dependencies.user, settings.projectId);
        return importedLookback(
          caseUri.caseId,
          caseUri.targetId,
          {},
          ["imported-case", site, caseUri.caseId, caseUri.targetId],
        );
      }
    }

    const target = tool === "check_fit_for_use" ? "" : (value.issueId as string);
    const numericTarget = numericIssueId.test(target) ? target : undefined;
    const access = await authorizeLabRead(
      dependencies.db,
      dependencies.user,
      site,
      settings,
      undefined,
      true,
    );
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
      if (
        !saved?.reviews.some(
          (entry) =>
            entry.calibrationId === ref.calibrationId &&
            (entry.issueId === issue.id ||
              issue.fields.labels.includes(entry.label)),
        )
      )
        return undefined;
      return importedLookback(
        ref.caseId,
        ref.calibrationId,
        { issueKey: issue.key },
        ["imported-case", site, issue.id, issue.key, ref.caseId, ref.calibrationId],
      );
    };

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
      if (tool !== "check_fit_for_use") {
        const imported = await tryImportedReview().catch(() => undefined);
        if (imported) return imported;
      }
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
    const assessment = { ...base, issueKey: calibrationItem.key };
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
    let release:
      | {
          issueKey: string;
          held: boolean;
          sqlHoldRecorded: boolean;
          jiraHoldMarkerPresent: boolean;
          fictionalHolder: boolean;
          approvalState:
            | "none"
            | "repair"
            | "different-source"
            | "expired"
            | "stale-hold"
            | "awaiting"
            | "current";
          requirement: string;
          destination: string;
        }
      | undefined;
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
      let approvalState: NonNullable<typeof release>["approvalState"] = "none";
      if (marked || anyHoldRecorded) {
        requirement =
          "Release needs second-person approval of current evidence by someone other than the person who placed the hold.";
        if (!primaryHold) {
          approvalState = "repair";
          requirement +=
            " The Jira hold marker has no authoritative SQL hold; repair containment before release.";
        } else if (
          state.lotId !== lotId ||
          state.lotIssueId !== mapped.issueId
        ) {
          approvalState = "repair";
          requirement += " The recorded hold does not match this lot.";
        } else if (!hold) {
          approvalState = "different-source";
          requirement += " The recorded hold belongs to a different Calibration.";
        } else if (upgradeReason) {
          approvalState = hold.signer ? "expired" : "stale-hold";
          requirement += ` ${upgradeReason}Repair the hold and obtain a new second-person approval.`;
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
          const validFixture =
            hold.by !== FIXTURE_HOLDER ||
            (lotId === FIXTURE_HOLD_LOT &&
              hasSampleLabel &&
              (isMassV3
                ? verifiedMassV3
                : matchesFixtureEvidence(snapshot, calibrationItem.id)));
          if (!hold.ready || (hold.signer && hold.signer === hold.by)) {
            approvalState = "repair";
            requirement += " A completed, different-person approval is missing.";
          } else if (
            !validLot ||
            !item.fields.labels.includes(HELD_LABEL) ||
            !primaryCalibration?.issueKey ||
            canonical(item.properties?.["asfound-containment"]) !==
              canonical(mirror(state, evidenceLinkOf(primaryCalibration.issueKey)))
          ) {
            approvalState = "repair";
            requirement += " The Jira hold marker differs from the authoritative evidence; repair containment before release.";
          } else if (hold.hash !== evidence.hash || hold.revision !== snapshot.revision) {
            approvalState = hold.signer ? "expired" : "stale-hold";
            requirement += " The recorded hold is for different or stale evidence.";
          } else if (!validFixture) {
            approvalState = "repair";
            requirement += " The fictional hold no longer matches the sample evidence. A human hold is required.";
          } else if (!hold.signer) {
            approvalState = "awaiting";
            requirement += " A completed, different-person approval is missing.";
          } else {
            approvalState = "current";
            for (const failure of snapshot.failures) {
              if (failure.issueId === calibrationItem.id) continue;
              const otherReport = report(snapshot, failure.issueId);
              const flagged =
                otherReport.held.includes(lotId) ||
                otherReport.customers.some(({ lots }) => lots.includes(lotId));
              if (flagged && !holdForSource(state, failure.issueId)) {
                approvalState = "awaiting";
                requirement +=
                  " Another failed Calibration also flags this lot and lacks a hold and second-person approval.";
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
                if (
                  (cause !== primaryHold &&
                    cause.calibrationIssueId === primaryHold.calibrationIssueId) ||
                  !causeReport?.lots.some(({ lot }) => lot === lotId) ||
                  !cause.ready ||
                  (cause.signer && cause.signer === cause.by) ||
                  cause.by === FIXTURE_HOLDER
                ) {
                  approvalState = "repair";
                  requirement +=
                    " A secondary hold on this lot requires containment repair.";
                  break;
                }
                if (
                  causeUpgrade ||
                  cause.hash !== causeReport.hash ||
                  cause.revision !== snapshot.revision
                ) {
                  approvalState = cause.signer ? "expired" : "stale-hold";
                  requirement +=
                    " Another Calibration hold on this lot is for different or stale evidence.";
                  break;
                }
                if (!cause.signer) {
                  approvalState = "awaiting";
                  requirement +=
                    " Another Calibration hold on this lot is awaiting second-person approval.";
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
      release = {
        issueKey: item.key,
        held: marked || anyHoldRecorded,
        sqlHoldRecorded: !!hold,
        jiraHoldMarkerPresent: marked,
        fictionalHolder: hold?.by === FIXTURE_HOLDER,
        approvalState,
        requirement,
        destination: snapshot.settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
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
