import { canonical, type LookBackReport } from "../../shared/engine.ts";
import { calculationUpgradeReason, HELD_LABEL } from "./containment.ts";
import { reportForCalibration } from "./core.ts";
import type { Database } from "./database.ts";
import type { Jira } from "./jira.ts";
import { authorizeLabRead, EvidenceUnavailable } from "./read-auth.ts";
import { LEGACY_RELEASE_STATUS, parseWhatIf } from "./records.ts";
import type { LabService, LabSnapshot } from "./service.ts";

export type AgentTool =
  | "check_fit_for_use"
  | "run_lookback"
  | "list_suspect_results"
  | "explain_verdict";

export interface ActionDependencies {
  db: Pick<Database, "getSettings" | "listRecords" | "getContainment">;
  user: Pick<Jira, "issue" | "requirePermission">;
  service: Pick<LabService, "readSnapshot">;
  now(): string;
}

const evidenceNote = "computed evidence; disposition by a qualified person";

function identifier(input: unknown, name: string, numeric = false): string {
  if (
    typeof input !== "string" ||
    !input.trim() ||
    input !== input.trim() ||
    input.length > 200 ||
    /[\x00-\x1f\x7f]/.test(input) ||
    (numeric && !/^\d{1,128}$/.test(input))
  )
    throw new Error(`Choose a valid ${name}.`);
  return input;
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
    identifier(value.issueId, "Calibration work-item id", true);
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

export function createAgentActions(dependencies: ActionDependencies) {
  return async (tool: AgentTool, input: unknown, site: string) => {
    const value = toolInput(tool, input);
    const settings = await dependencies.db.getSettings(site);
    if (!settings) throw new EvidenceUnavailable();
    const access = await authorizeLabRead(
      dependencies.db,
      dependencies.user,
      site,
      settings,
      tool === "check_fit_for_use" ? undefined : (value.issueId as string),
      tool !== "check_fit_for_use",
    );
    // The caller's read covers the ticket behind a saved onset too.
    const snapshot = await dependencies.service.readSnapshot(
      site,
      access.issues,
      access.readIssue,
    );
    await access.verifySnapshot(snapshot);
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
      const reasons: string[] = [];
      const missingExpiry: string[] = [];
      const calibrations: string[] = [];
      const visited = new Set<string>();
      const visit = (id: string) => {
        if (visited.has(id)) return;
        visited.add(id);
        const mapping = snapshot.records.find(
          (entry) =>
            entry.record.kind === "instrument" && entry.record.data.id === id,
        );
        const status = mapping?.issueId
          ? access.issues.get(mapping.issueId)?.fields.status.name
          : undefined;
        if (status && /^(failed|suspect|lapsed|expired)$/i.test(status))
          reasons.push(`${id} has Jira status ${status}.`);
        const history = snapshot.lab.calibrations.filter(
          (entry) =>
            entry.instrumentId === id && Date.parse(entry.at) <= Date.parse(at),
        );
        const latestAt = Math.max(
          ...history.map((entry) => Date.parse(entry.at)),
        );
        const latest = history.filter(
          (entry) => Date.parse(entry.at) === latestAt,
        );
        if (!latest.length)
          reasons.push(`${id} has no calibration recorded at or before ${at}.`);
        if (latest.length > 1)
          reasons.push(`${id} has ambiguous simultaneous calibrations.`);
        for (const calibration of latest) {
          calibrations.push(calibration.id);
          const mapped = snapshot.records.find(
            (entry) =>
              entry.record.kind === "calibration" &&
              entry.record.data.id === calibration.id,
          );
          const state = mapped?.issueId
            ? access.issues.get(mapped.issueId)?.fields.status.name
            : undefined;
          if (state && /^(failed|suspect|lapsed|expired)$/i.test(state))
            reasons.push(
              `${id} calibration ${calibration.id} has Jira status ${state}.`,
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
      for (const failure of snapshot.failures) {
        const calibration = snapshot.lab.calibrations.find(
          (entry) => entry.id === failure.id,
        );
        if (!calibration || Date.parse(calibration.at) > Date.parse(at))
          continue;
        const evidence = report(snapshot, failure.issueId);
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
        ...base,
        instrumentId,
        at,
        refused: reasons.length > 0,
        reasons: [...new Set(reasons)],
        missingExpiry: [...new Set(missingExpiry)],
        calibrations: [...new Set(calibrations)],
        limitation:
          "Recorded refusal conditions only; missing expiry does not establish a calibration interval or fitness for a particular measurement.",
      };
    }
    const evidence = report(snapshot, value.issueId as string);
    if (value.hash !== undefined && value.hash !== evidence.hash)
      throw new Error(
        "The evidence changed. Run run_lookback again before continuing.",
      );
    if (tool === "run_lookback") return { ...base, report: evidence };
    if (tool === "list_suspect_results") {
      const results = evidence.results.filter((entry) =>
        ["now fails", "indeterminate", "not accepted at release"].includes(
          entry.overall,
        ),
      );
      const offset = Number(value.offset ?? "0");
      if (offset > results.length)
        throw new Error("The result offset is outside this evidence.");
      return {
        ...base,
        hash: evidence.hash,
        policy: evidence.policy,
        assumptions: evidence.assumptions,
        total: results.length,
        results: results.slice(offset, offset + 100),
        nextOffset: offset + 100 < results.length ? String(offset + 100) : null,
      };
    }
    const rows = evidence.results.filter((entry) =>
      value.measurementId !== undefined
        ? entry.measurementId === value.measurementId
        : entry.lot === value.lotId,
    );
    if (!rows.length)
      throw new Error("Choose a measurement or lot from the current evidence.");
    let release:
      | { held: boolean; requirement: string; destination: string }
      | undefined;
    if (value.lotId !== undefined) {
      const mapped = snapshot.records.find(
        (entry) =>
          entry.record.kind === "lot" && entry.record.data.id === value.lotId,
      );
      if (!mapped?.issueId)
        throw new Error("Choose a mapped lot from this lab.");
      const item = await access.readIssue(mapped.issueId);
      const state = await dependencies.db.getContainment(site, mapped.issueId);
      const hold = state?.hold;
      if (hold && !access.issues.has(hold.calibrationIssueId))
        await access.readIssue(hold.calibrationIssueId);
      const marked =
        item.fields.labels.includes(HELD_LABEL) ||
        Object.hasOwn(item.properties ?? {}, "asfound-containment");
      let requirement =
        "No hold recorded; the workflow gate must check current release eligibility.";
      if (marked || hold) {
        requirement =
          "Release needs second-person approval of current evidence by someone other than the person who placed the hold.";
        const sameLotAndCalibration =
          state?.lotId === value.lotId &&
          state.lotIssueId === mapped.issueId &&
          hold?.calibrationIssueId === value.issueId;
        const upgradeReason = hold && sameLotAndCalibration
          ? calculationUpgradeReason(hold)
          : "";
        if (!hold)
          requirement +=
            " The Jira hold marker has no authoritative SQL hold; repair containment before release.";
        else if (upgradeReason)
          requirement += ` ${upgradeReason}Repair the hold and obtain a new second-person approval.`;
        else if (
          !sameLotAndCalibration ||
          hold.hash !== evidence.hash ||
          hold.revision !== snapshot.revision
        )
          requirement +=
            " The recorded hold is for different or stale evidence.";
        else if (!hold.ready || !hold.signer || hold.signer === hold.by)
          requirement += " A completed, different-person approval is missing.";
        else {
          const calibration = snapshot.records.find(
            (entry) => entry.issueId === hold.calibrationIssueId,
          );
          const mirror = {
            version: 1,
            held: true,
            lotId: state.lotId,
            calibrationIssueId: hold.calibrationIssueId,
            hash: hold.hash,
            revision: hold.revision,
            generation: hold.generation,
            heldBy: hold.by,
            signedBy: hold.signer,
            evidenceLink: `/browse/${encodeURIComponent(calibration?.issueKey ?? "")}`,
          };
          requirement +=
            item.fields.labels.includes(HELD_LABEL) &&
            calibration?.issueKey &&
            canonical(item.properties?.["asfound-containment"]) ===
              canonical(mirror)
              ? " Second-person approval is recorded; the workflow gate must still check current release eligibility."
              : " The Jira hold marker differs from the authoritative evidence; repair containment before release.";
        }
      }
      release = {
        held: marked || !!hold,
        requirement,
        destination: settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
      };
    }
    return {
      ...base,
      hash: evidence.hash,
      policy: evidence.policy,
      assumptions: evidence.assumptions,
      results: rows,
      ...(release ? { release } : {}),
    };
  };
}
