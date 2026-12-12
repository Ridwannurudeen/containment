import type { Request } from "@forge/resolver";
import {
  canonical,
  flagged,
  type LookBackReport,
  type Measurement,
  type MeasurementResult,
  type Model,
  type Overall,
} from "../../shared/engine.ts";
import type { ContainmentRecord } from "./containment.ts";
import { reportForCalibration } from "./core.ts";
import type { Database } from "./database.ts";
import type { Jira } from "./jira.ts";
import {
  authorizeLabRead,
  trustedSite,
  type InstallationContext,
} from "./read-auth.ts";
import { parseMeasurement, type Lot } from "./records.ts";
import type { LabService, LabSnapshot } from "./service.ts";

/** What the approval gate checks, stated exactly. */
export const MATERIALITY =
  "the gate binds approval to evidence identity; it does not judge materiality";

export type ApprovalState =
  | "Current"
  | "Held, awaiting approval"
  | "Requires renewed review"
  | "None recorded";

export interface ComparisonRow {
  kind: "outcome" | "approval" | "identity";
  label: string;
  saved: string;
  proposed: string;
  changed: boolean;
}

export interface SideResult {
  result: MeasurementResult;
  flagged: boolean;
}

/** One proposed row that differs from the saved evidence, listed once. */
export interface ChangedMeasurement {
  id: string;
  instrumentId: string;
  lot: string;
  /** Absent for a new measurement. */
  original?: { value: number; at: string };
  corrected: { value: number; at: string };
  /** Saved and proposed results per failed calibration; absent outside its look-back. */
  results: { failureId: string; saved?: SideResult; proposed?: SideResult }[];
}

export type FailureComparison =
  | { failureId: string; error: string }
  | {
      failureId: string;
      rows: ComparisonRow[];
      /** An outcome, lot or shipped customer differs. */
      consequence: boolean;
      /** An existing hold or approval would need renewed review. */
      renewal: boolean;
      /** In-scope measurements not in the proposal whose results are identical. */
      unchanged: number;
      /** In-scope measurements not in the proposal whose results moved anyway. */
      alsoChanged: string[];
      comparator?: MeasurementResult;
      comparatorProposed?: MeasurementResult;
      savedHash: string;
      proposedHash: string;
    };

export interface AmendmentComparison {
  revision: string;
  policy: Model;
  changed: ChangedMeasurement[];
  /** Proposed rows identical to the saved rows: they change nothing. */
  identical: number;
  failures: FailureComparison[];
}

const OUTCOMES: [Overall, string, boolean][] = [
  ["still conforms", "Still conforms", true],
  ["now fails", "Now fails", true],
  ["indeterminate", "Indeterminate", true],
  ["not made worse", "Not made worse", false],
  ["not accepted at release", "Not accepted at release", false],
];
const ms = (value: string) => Date.parse(value);

/** Validates rows as saveMeasurements does, inheriting customer and shipment from the lot. */
function proposedRows(snapshot: LabSnapshot, input: unknown): Measurement[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 1000)
    throw new Error(
      "Import at least one measurement and at most 1000 rows per batch.",
    );
  const rows = input.map(parseMeasurement);
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw new Error("Duplicate measurement ids in the import batch.");
  for (const row of rows) {
    const previous = snapshot.lab.measurements.find(
      (entry) => entry.id === row.id,
    );
    if (
      previous &&
      (previous.lot !== row.lot || previous.instrumentId !== row.instrumentId)
    )
      throw new Error(
        `Measurement ${row.id} cannot move to another lot or instrument.`,
      );
    const lot = snapshot.records.find(
      (entry) =>
        entry.record.kind === "lot" && entry.record.data.id === row.lot,
    );
    if (!lot?.issueId || lot.record.kind !== "lot")
      throw new Error(`Measurement ${row.id} needs a mapped lot.`);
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
      throw new Error(
        `Measurement ${row.id} must retain the lot's recorded release limits, uncertainty and decision rule.`,
      );
    row.customer = lot.record.data.customer;
    row.shipped = lot.record.data.shipped;
  }
  return rows;
}

function approval(
  hold: NonNullable<ContainmentRecord["hold"]>,
  hash: string,
  revision: string,
): ApprovalState {
  if (hold.hash !== hash || hold.revision !== revision)
    return "Requires renewed review";
  return hold.ready && hold.signer ? "Current" : "Held, awaiting approval";
}

/**
 * Saved evidence against proposed evidence for every failed calibration, under
 * the saved policy. Pure: it reads the snapshot and saves nothing.
 */
export function compareAmendment(
  snapshot: LabSnapshot,
  input: unknown,
  /** Stored containment by lot issue id. */
  holds: ReadonlyMap<string, ContainmentRecord>,
): AmendmentComparison {
  if (snapshot.records.some((entry) => !entry.ready))
    throw new Error(
      "Finish saving the pending record before previewing an amendment.",
    );
  const rows = proposedRows(snapshot, input);
  const saved = new Map(snapshot.lab.measurements.map((row) => [row.id, row]));
  const edited = rows.filter((row) => {
    const previous = saved.get(row.id);
    return !previous || previous.value !== row.value || previous.at !== row.at;
  });
  const editedIds = new Set(edited.map((row) => row.id));
  const merged = new Map(saved);
  for (const row of rows) merged.set(row.id, row);
  const proposedLab = { ...snapshot.lab, measurements: [...merged.values()] };
  const lots = new Map(
    snapshot.records.flatMap(({ record, issueId }) =>
      record.kind === "lot"
        ? [[record.data.id, { lot: record.data, issueId }] as const]
        : [],
    ),
  );
  const changed: ChangedMeasurement[] = edited.map((row) => {
    const previous = saved.get(row.id);
    return {
      id: row.id,
      instrumentId: row.instrumentId,
      lot: row.lot,
      ...(previous
        ? { original: { value: previous.value, at: previous.at } }
        : {}),
      corrected: { value: row.value, at: row.at },
      results: [],
    };
  });

  const failures = snapshot.failures.flatMap<FailureComparison>((failure) => {
    const calibration = snapshot.lab.calibrations.find(
      (entry) => entry.id === failure.id,
    );
    if (!calibration) return [];
    let before: LookBackReport;
    let after: LookBackReport;
    try {
      before = reportForCalibration(
        snapshot.lab,
        calibration,
        snapshot.settings.policy,
      );
      after = reportForCalibration(
        proposedLab,
        calibration,
        snapshot.settings.policy,
      );
    } catch (error: unknown) {
      return [
        {
          failureId: failure.id,
          error:
            error instanceof Error
              ? error.message
              : "The look-back could not be computed.",
        },
      ];
    }
    const byId = (report: LookBackReport) =>
      new Map(report.results.map((row) => [row.measurementId, row]));
    const savedResults = byId(before);
    const proposedResults = byId(after);
    const side = (result?: MeasurementResult) =>
      result ? { result, flagged: flagged(result) } : undefined;
    for (const entry of changed) {
      const savedResult = savedResults.get(entry.id);
      const proposedResult = proposedResults.get(entry.id);
      if (savedResult || proposedResult)
        entry.results.push({
          failureId: failure.id,
          saved: side(savedResult),
          proposed: side(proposedResult),
        });
    }

    const rows: ComparisonRow[] = [];
    const add = (
      kind: ComparisonRow["kind"],
      label: string,
      savedText: string,
      proposedText: string,
    ) =>
      rows.push({
        kind,
        label,
        saved: savedText,
        proposed: proposedText,
        changed: savedText !== proposedText,
      });
    for (const [overall, label, always] of OUTCOMES)
      if (always || before.counts[overall] || after.counts[overall])
        add(
          "outcome",
          label,
          String(before.counts[overall]),
          String(after.counts[overall]),
        );
    const review = (report: LookBackReport) => report.results.filter(flagged);
    add(
      "outcome",
      "Measurements needing review",
      String(review(before).length),
      String(review(after).length),
    );
    /** Shipment truth from the lot records, not the flagged-only customer list. */
    const shipped = (report: LookBackReport) =>
      [
        ...new Set(
          review(report).flatMap((row) => {
            const lot: Lot | undefined = lots.get(row.lot)?.lot;
            return lot?.shipped ? [lot.customer] : [];
          }),
        ),
      ]
        .sort()
        .join(", ") || "None";
    add(
      "outcome",
      "Shipped customers needing review",
      shipped(before),
      shipped(after),
    );
    const lotIds = [
      ...new Set([...before.results, ...after.results].map((row) => row.lot)),
    ].sort();
    for (const lotId of lotIds) {
      const count = (report: LookBackReport) =>
        String(review(report).filter((row) => row.lot === lotId).length);
      const isShipped =
        lots.get(lotId)?.lot.shipped ??
        before.results.some((row) => row.lot === lotId && row.shipped);
      add(
        "outcome",
        `${lotId} flagged (${isShipped ? "shipped" : "unshipped"})`,
        count(before),
        count(after),
      );
    }
    let held = false;
    for (const lotId of [...lots.keys()].sort()) {
      const issueId = lots.get(lotId)!.issueId;
      const hold = issueId ? holds.get(issueId)?.hold : undefined;
      if (!hold || hold.calibrationIssueId !== failure.issueId) continue;
      held = true;
      const current = approval(hold, before.hash, snapshot.revision);
      add(
        "approval",
        `Existing ${lotId} approval`,
        current,
        edited.length ? "Requires renewed review" : current,
      );
    }
    if (!held)
      add("approval", "Existing approval", "None recorded", "None recorded");
    add(
      "identity",
      "Evidence identity",
      before.hash.slice(0, 12),
      after.hash.slice(0, 12),
    );

    const untouched = after.results.filter(
      (row) => !editedIds.has(row.measurementId),
    );
    const alsoChanged = untouched
      .filter(
        (row) =>
          canonical(savedResults.get(row.measurementId)) !== canonical(row),
      )
      .map((row) => row.measurementId);
    const stable = untouched.filter(
      (row) => !alsoChanged.includes(row.measurementId),
    );
    const anchor = edited.find((row) => proposedResults.has(row.id));
    const comparator = anchor
      ? [...stable].sort(
          (a, b) =>
            Number(b.instrumentId === anchor.instrumentId) -
              Number(a.instrumentId === anchor.instrumentId) ||
            Math.abs(ms(a.at) - ms(anchor.at)) -
              Math.abs(ms(b.at) - ms(anchor.at)) ||
            a.measurementId.localeCompare(b.measurementId),
        )[0]
      : undefined;
    return [
      {
        failureId: failure.id,
        rows,
        consequence: rows.some((row) => row.kind === "outcome" && row.changed),
        renewal: rows.some((row) => row.kind === "approval" && row.changed),
        unchanged: stable.length,
        alsoChanged,
        ...(comparator
          ? {
              comparator: savedResults.get(comparator.measurementId),
              comparatorProposed: comparator,
            }
          : {}),
        savedHash: before.hash,
        proposedHash: after.hash,
      },
    ];
  });
  return {
    revision: snapshot.revision,
    policy: snapshot.settings.policy,
    changed,
    identical: rows.length - edited.length,
    failures,
  };
}

export interface AmendmentDependencies {
  readDb: Pick<Database, "getSettings" | "listRecords" | "getContainment">;
  readService: Pick<LabService, "readSnapshot">;
  user: Pick<Jira, "issue" | "requirePermission">;
  appContext(): InstallationContext;
}

/** The read-only `previewAmendment` resolver: the Lab page's comparison before import. */
export function createAmendmentPreview(dependencies: AmendmentDependencies) {
  return async ({ context, payload }: Request<unknown>) => {
    try {
      const site = trustedSite(context, dependencies.appContext());
      const settings = await dependencies.readDb.getSettings(site);
      if (!settings)
        throw new Error(
          "Choose a software space and save the lab settings first.",
        );
      const extension = (context as { extension?: unknown }).extension;
      const project =
        extension && typeof extension === "object" && "project" in extension
          ? (extension.project as { id?: unknown } | undefined)?.id
          : undefined;
      if (project !== settings.projectId)
        throw new Error("Open the lab in its configured software space.");
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        throw new Error("Invalid request.");
      const input = payload as { revision?: unknown; rows?: unknown };
      if (
        typeof input.revision !== "string" ||
        !/^[a-f0-9]{64}$/.test(input.revision)
      )
        throw new Error(
          "The lab changed or its revision is missing. Refresh before previewing.",
        );
      if (!Array.isArray(input.rows) || input.rows.length === 0)
        throw new Error(
          "Import at least one measurement and at most 1000 rows per batch.",
        );
      const { verifySnapshot } = await authorizeLabRead(
        dependencies.readDb,
        dependencies.user,
        site,
        settings,
      );
      const snapshot = await dependencies.readService.readSnapshot(site);
      await verifySnapshot(snapshot);
      if (snapshot.revision !== input.revision)
        throw new Error(
          "The lab changed. Reload before previewing the amendment.",
        );
      const holds = new Map<string, ContainmentRecord>();
      for (const { record, issueId } of snapshot.records) {
        if (record.kind !== "lot" || !issueId) continue;
        const state = await dependencies.readDb.getContainment(site, issueId);
        if (state) holds.set(issueId, state);
      }
      return {
        ok: true,
        value: compareAmendment(snapshot, input.rows, holds),
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "The comparison could not be computed. Retry the preview.",
      };
    }
  };
}
