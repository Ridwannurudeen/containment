import { APP_ERROR_CODE, appError } from "./app-error.ts";
import type { Request } from "@forge/resolver";
import {
  CALCULATION_SEMANTICS_VERSION,
  canonical,
  flagged,
  type Lab,
  type LookBackReport,
  type Measurement,
  type MeasurementResult,
  type Model,
  type Overall,
} from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import {
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
  HELD_LABEL,
  holdForSource,
  matchesFixtureCalibration,
  matchesFixtureEvidence,
  matchesLotIssue,
  mirror,
  type ContainmentRecord,
} from "./containment.ts";
import { reportForCalibration } from "./core.ts";
import type { Database } from "./database.ts";
import type { Jira, JiraIssue } from "./jira.ts";
import {
  authorizeLabRead,
  evidenceError,
  EvidenceUnavailable,
  readAppContext,
  trustedSite,
  type InstallationContext,
} from "./read-auth.ts";
import { parseMeasurement, type Lot, type SiteSettings } from "./records.ts";
import {
  assertFiniteEvidence,
  GUARD_BAND_REPAIR,
  snapshotRevision,
  validateLabEdit,
  type LabService,
  type LabSnapshot,
} from "./service.ts";

/** What the approval gate checks, stated exactly. */
export const MATERIALITY =
  "the gate binds approval to evidence identity; it does not judge materiality";

const STALE_CALCULATION_APPROVAL =
  "Requires renewed review (calculation semantics changed)";

export type ApprovalState =
  | "Current"
  | "Held, awaiting approval"
  | "Requires renewed review"
  | typeof STALE_CALCULATION_APPROVAL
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
  recorded: Pick<
    MeasurementResult,
    "unit" | "lower" | "upper" | "U" | "k" | "decisionRule"
  >;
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
      /** An individual outcome, aggregate count or shipped-customer list differs. */
      consequence: boolean;
      /** A current approval would need renewed review. */
      renewal: boolean;
      /** In-scope measurements not in the proposal whose results are identical. */
      unchanged: number;
      /** In-scope measurements not in the proposal whose results moved anyway. */
      alsoChanged: string[];
      comparator?: MeasurementResult;
      comparatorProposed?: MeasurementResult;
      savedHash: string;
      proposedHash: string;
      /** Shipped customers needing review, as names, in the order the row lists them. */
      customers: { saved: string[]; proposed: string[] };
      review?: { saved: string[]; proposed: string[] };
    };

export interface AmendmentComparison {
  revision: string;
  policy: Model;
  changed: ChangedMeasurement[];
  /** Both selected readings, including equal-valued exchanges. */
  exchanged?: ChangedMeasurement[];
  /** Proposed rows identical to the saved rows: they change nothing. */
  identical: number;
  failures: FailureComparison[];
  unmatchedApprovals: ComparisonRow[];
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
    throw appError(APP_ERROR_CODE,
      "Import at least one measurement and at most 1000 rows per batch.",
    );
  const rows = input.map(parseMeasurement);
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw appError(APP_ERROR_CODE, "Duplicate measurement ids in the import batch.");
  for (const row of rows) {
    const previous = snapshot.lab.measurements.find(
      (entry) => entry.id === row.id,
    );
    if (
      previous &&
      (previous.lot !== row.lot || previous.instrumentId !== row.instrumentId)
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
  return rows;
}

/** The lab, failures and policy a reading exchange preview reads. */
export interface ExchangeSource {
  lab: Lab;
  failures: readonly { id: string }[];
  settings: Pick<SiteSettings, "policy">;
}

function exchangeRows(snapshot: ExchangeSource, input: unknown): Measurement[] {
  const unavailable = () =>
    appError(APP_ERROR_CODE,
      "Choose two in-scope BAL-01 readings from different lots for the exchange.",
    );
  if (
    !Array.isArray(input) ||
    input.length !== 2 ||
    typeof input[0] !== "string" ||
    typeof input[1] !== "string"
  )
    throw unavailable();
  const [first, second] = input;
  const left = snapshot.lab.measurements.find((row) => row.id === first);
  const right = snapshot.lab.measurements.find((row) => row.id === second);
  const failureId = SAMPLES["mass-v3"].failureId;
  const calibration = snapshot.lab.calibrations.find(
    (row) => row.id === failureId,
  );
  if (
    !left ||
    !right ||
    left.instrumentId !== "BAL-01" ||
    right.instrumentId !== "BAL-01" ||
    left.lot === right.lot ||
    !calibration ||
    !snapshot.failures.some((failure) => failure.id === failureId)
  )
    throw unavailable();
  const report = reportForCalibration(
    snapshot.lab,
    calibration,
    snapshot.settings.policy,
  );
  if (
    ![first, second].every((id) =>
      report.results.some((row) => row.measurementId === id),
    )
  )
    throw unavailable();
  return [
    { ...left, value: right.value },
    { ...right, value: left.value },
  ];
}

/** Applies proposed rows to a lab, ordered as readSnapshot orders it for the engine hash. */
function labWithProposedRows(lab: Lab, rows: Measurement[]): Lab {
  const merged = new Map(lab.measurements.map((row) => [row.id, row]));
  for (const row of rows) merged.set(row.id, row);
  // Match readSnapshot's order because the engine hashes the measurement array.
  const measurements = [...merged.values()].sort((a, b) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  return { ...lab, measurements };
}

/**
 * The lab an exchange preview proposes. It shares the exchange rows and the
 * merge/sort with the amendment exchange preview, but skips proposedRows and
 * validateLabEdit. Pure: reads nothing.
 */
export function exchangedLab(snapshot: ExchangeSource, input: unknown): Lab {
  return labWithProposedRows(snapshot.lab, exchangeRows(snapshot, input));
}

function approval(
  hold: NonNullable<ContainmentRecord["hold"]>,
  hash: string,
  revision: string,
  mirrored: boolean,
): ApprovalState {
  if (hold.calculationSemanticsVersion !== CALCULATION_SEMANTICS_VERSION)
    return STALE_CALCULATION_APPROVAL;
  if (
    hold.hash !== hash ||
    hold.revision !== revision ||
    !mirrored ||
    hold.signer === hold.by
  )
    return "Requires renewed review";
  return hold.ready && hold.signer ? "Current" : "Held, awaiting approval";
}

const approvalLabel = (lotId: string, signer?: string) =>
  signer ? `Existing ${lotId} approval` : `${lotId} approval status`;

function approvalMirror(
  state: ContainmentRecord,
  lotId: string,
  projectId: string,
  issue?: JiraIssue,
  sourceKey?: string,
): boolean {
  if (
    !sourceKey ||
    state.lotId !== lotId ||
    !issue?.fields.labels.includes(HELD_LABEL) ||
    canonical(issue.properties?.["asfound-containment"]) !==
      canonical(mirror(state, `/browse/${encodeURIComponent(sourceKey)}`))
  )
    return false;
  try {
    return matchesLotIssue(issue, projectId, lotId);
  } catch {
    // A missing or malformed Jira lot record invalidates the approval mirror.
    return false;
  }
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
  /** The Jira items authorized by the resolver, when checking their approval mirrors. */
  issues?: ReadonlyMap<string, JiraIssue>,
  mode: "import" | "exchange" = "import",
): AmendmentComparison {
  if (snapshot.guardBandRepairs?.length) throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
  if (snapshot.records.some((entry) => !entry.ready))
    throw appError(APP_ERROR_CODE,
      "Finish saving the pending record before previewing an amendment.",
    );
  const rows = proposedRows(
    snapshot,
    mode === "exchange" ? exchangeRows(snapshot, input) : input,
  );
  const saved = new Map(snapshot.lab.measurements.map((row) => [row.id, row]));
  const edited = rows.filter((row) => {
    const previous = saved.get(row.id);
    return !previous || previous.value !== row.value || previous.at !== row.at;
  });
  const editedIds = new Set(edited.map((row) => row.id));
  const proposedLab = labWithProposedRows(snapshot.lab, rows);
  const proposedReports = validateLabEdit({
    lab: proposedLab,
    settings: snapshot.settings,
  });
  const proposedSnapshot = { ...snapshot, lab: proposedLab };
  const proposedRevision = snapshotRevision(proposedSnapshot);
  const lots = new Map(
    snapshot.records.flatMap(({ record, issueId }) =>
      record.kind === "lot"
        ? [[record.data.id, { lot: record.data, issueId }] as const]
        : [],
    ),
  );
  const comparedRows = mode === "exchange" ? rows : edited;
  const entries: ChangedMeasurement[] = comparedRows.map((row) => {
    const previous = saved.get(row.id);
    return {
      id: row.id,
      instrumentId: row.instrumentId,
      lot: row.lot,
      recorded: {
        unit: proposedLab.instruments.find(
          (item) => item.id === row.instrumentId,
        )!.unit,
        lower: row.lower,
        upper: row.upper,
        U: row.U,
        k: row.k ?? 2,
        decisionRule: row.decisionRule,
      },
      ...(previous
        ? { original: { value: previous.value, at: previous.at } }
        : {}),
      corrected: { value: row.value, at: row.at },
      results: [],
    };
  });
  const comparedIds = new Set(entries.map((entry) => entry.id));

  /** Holds matched to a current failure, by lot issue and source. */
  const matched = new Set<string>();
  const failures = snapshot.failures.flatMap<FailureComparison>((failure) => {
    const calibration = snapshot.lab.calibrations.find(
      (entry) => entry.id === failure.id,
    );
    if (!calibration) return [];
    const after = proposedReports.get(calibration.id)!;
    let before: LookBackReport;
    try {
      before = reportForCalibration(
        snapshot.lab,
        calibration,
        snapshot.settings.policy,
      );
      assertFiniteEvidence(before);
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
    const byId = (report: LookBackReport) =>
      new Map(report.results.map((row) => [row.measurementId, row]));
    const savedResults = byId(before);
    const proposedResults = byId(after);
    const side = (result?: MeasurementResult) =>
      result ? { result, flagged: flagged(result) } : undefined;
    for (const entry of entries) {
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
    const savedReview = before.results.filter(flagged);
    const proposedReview = after.results.filter(flagged);
    add(
      "outcome",
      "Measurements needing review",
      String(savedReview.length),
      String(proposedReview.length),
    );
    /** Shipment truth from the lot records, not the flagged-only customer list. */
    const shipped = (review: MeasurementResult[]) =>
      [
        ...new Set(
          review.flatMap((row) => {
            const lot: Lot | undefined = lots.get(row.lot)?.lot;
            return lot?.shipped ? [lot.customer] : [];
          }),
        ),
      ].sort();
    const savedShipped = shipped(savedReview);
    const proposedShipped = shipped(proposedReview);
    add(
      "outcome",
      "Shipped customers needing review",
      savedShipped.join(", ") || "None",
      proposedShipped.join(", ") || "None",
    );
    const lotIds = [
      ...new Set([...before.results, ...after.results].map((row) => row.lot)),
    ].sort();
    for (const lotId of lotIds) {
      const count = (review: MeasurementResult[]) =>
        String(review.filter((row) => row.lot === lotId).length);
      const isShipped =
        lots.get(lotId)?.lot.shipped ??
        before.results.some((row) => row.lot === lotId && row.shipped);
      add(
        "outcome",
        `${lotId} flagged (${isShipped ? "shipped" : "unshipped"})`,
        count(savedReview),
        count(proposedReview),
      );
    }
    let held = false;
    for (const lotId of [...lots.keys()].sort()) {
      const issueId = lots.get(lotId)!.issueId;
      if (!issueId) continue;
      const state = holds.get(issueId);
      const hold = holdForSource(state, failure.issueId);
      if (!state || !hold) continue;
      held = true;
      matched.add(`${issueId}:${failure.issueId}`);
      // The Jira marker mirrors the primary hold, whichever cause this is.
      const sourceKey = snapshot.records.find(
        (entry) => entry.issueId === state.hold?.calibrationIssueId,
      )?.issueKey;
      const mirrored =
        !issues ||
        approvalMirror(
          state,
          lotId,
          snapshot.settings.projectId,
          issues.get(issueId),
          sourceKey,
        );
      const fictional = hold.by === FIXTURE_HOLDER;
      const source = issues?.get(failure.issueId);
      const eligible = mirrored && (
        !fictional || (lotId === FIXTURE_HOLD_LOT && !!source &&
          matchesFixtureCalibration(source, snapshot.settings.projectId, failure.issueId))
      );
      add(
        "approval",
        approvalLabel(lotId, hold.signer),
        approval(
          hold,
          before.hash,
          snapshot.revision,
          eligible && before.lots.some((lot) => lot.lot === lotId) &&
            (!fictional || matchesFixtureEvidence(snapshot, failure.issueId)),
        ),
        approval(
          hold,
          after.hash,
          proposedRevision,
          eligible && after.lots.some((lot) => lot.lot === lotId) &&
            (!fictional || matchesFixtureEvidence(proposedSnapshot, failure.issueId)),
        ),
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
      (row) => !comparedIds.has(row.measurementId),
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
    const anchor =
      comparedRows.find(
        (row) => proposedResults.has(row.id) || savedResults.has(row.id),
      ) ?? comparedRows[0];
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
        consequence:
          rows.some((row) => row.kind === "outcome" && row.changed) ||
          before.results.some((row) => {
            const next = proposedResults.get(row.measurementId);
            return (
              !next ||
              next.overall !== row.overall ||
              flagged(next) !== flagged(row)
            );
          }) ||
          after.results.some((row) => !savedResults.has(row.measurementId)),
        renewal: rows.some(
          (row) =>
            row.kind === "approval" && row.saved === "Current" && row.changed,
        ),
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
        customers: { saved: savedShipped, proposed: proposedShipped },
        ...(mode === "exchange"
          ? {
              review: {
                saved: savedReview.map((row) => row.measurementId).sort(),
                proposed: proposedReview.map((row) => row.measurementId).sort(),
              },
            }
          : {}),
      },
    ];
  });
  const unmatchedApprovals: ComparisonRow[] = [...holds].flatMap(
    ([issueId, { hold: primary, additionalHolds, lotId }]) =>
      [primary, ...(additionalHolds ?? [])].flatMap((hold) => {
    if (!hold || matched.has(`${issueId}:${hold.calibrationIssueId}`)) return [];
    const source = snapshot.records.find(
      (entry) => entry.issueId === hold.calibrationIssueId,
    );
    const status =
      hold.calculationSemanticsVersion === CALCULATION_SEMANTICS_VERSION
        ? "Requires renewed review"
        : STALE_CALCULATION_APPROVAL;
    return [
      {
        kind: "approval",
        label: `${approvalLabel(lotId, hold.signer)} (${source?.issueKey ?? hold.calibrationIssueId})`,
        saved: status,
        proposed: status,
        changed: false,
      },
    ];
  }));
  return {
    revision: snapshot.revision,
    policy: snapshot.settings.policy,
    changed: entries.filter((entry) => editedIds.has(entry.id)),
    ...(mode === "exchange" ? { exchanged: entries } : {}),
    identical: rows.length - edited.length,
    failures,
    unmatchedApprovals,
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
      const site = trustedSite(context, readAppContext(dependencies.appContext));
      if (typeof context.accountId !== "string" || !context.accountId.trim())
        throw new EvidenceUnavailable();
      const settings = await dependencies.readDb.getSettings(site);
      if (!settings) throw new EvidenceUnavailable();
      const extension = (context as { extension?: unknown }).extension;
      const project =
        extension && typeof extension === "object" && "project" in extension
          ? (extension.project as { id?: unknown } | undefined)?.id
          : undefined;
      if (project !== settings.projectId)
        throw new EvidenceUnavailable();
      const { issues, readIssue, verifySnapshot } = await authorizeLabRead(
        dependencies.readDb,
        dependencies.user,
        site,
        settings,
      );
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        throw appError(APP_ERROR_CODE, "Invalid request.");
      const input = payload as {
        revision?: unknown;
        rows?: unknown;
        exchange?: unknown;
      };
      if (
        typeof input.revision !== "string" ||
        !/^[a-f0-9]{64}$/.test(input.revision)
      )
        throw appError(APP_ERROR_CODE,
          "The lab changed or its revision is missing. Refresh before previewing.",
        );
      const exchange = input.exchange !== undefined;
      if (exchange && input.rows !== undefined)
        throw appError(APP_ERROR_CODE, "Invalid request.");
      if (
        !exchange &&
        (!Array.isArray(input.rows) ||
          input.rows.length === 0 ||
          input.rows.length > 1000)
      )
        throw appError(APP_ERROR_CODE,
          "Import at least one measurement and at most 1000 rows per batch.",
        );
      // The caller's read covers the ticket behind a saved onset too.
      const snapshot = await dependencies.readService.readSnapshot(
        site,
        issues,
        readIssue,
      );
      await verifySnapshot(snapshot);
      if (snapshot.revision !== input.revision)
        throw appError(APP_ERROR_CODE,
          "The lab changed. Reload before previewing the amendment.",
        );
      const holds = new Map<string, ContainmentRecord>();
      const calibrations = new Set(snapshot.records.flatMap(({ record, issueId }) =>
        record.kind === "calibration" && issueId ? [issueId] : [],
      ));
      for (const { record, issueId } of snapshot.records) {
        if (record.kind !== "lot" || !issueId) continue;
        const state = await dependencies.readDb.getContainment(site, issueId);
        if (
          state?.hold &&
          state.lotIssueId === issueId &&
          state.lotId === record.data.id &&
          calibrations.has(state.hold.calibrationIssueId)
        )
          holds.set(issueId, {
            ...state,
            ...(state.additionalHolds
              ? { additionalHolds: state.additionalHolds.filter(({ calibrationIssueId }) => calibrations.has(calibrationIssueId)) }
              : {}),
          });
      }
      return {
        ok: true,
        value: compareAmendment(
          snapshot,
          exchange ? input.exchange : input.rows,
          holds,
          issues,
          exchange ? "exchange" : "import",
        ),
      };
    } catch (error: unknown) {
      const publicError = evidenceError(error);
      return {
        ok: false,
        error:
          publicError instanceof Error
            ? publicError.message
            : "The comparison could not be computed. Retry the preview.",
      };
    }
  };
}
