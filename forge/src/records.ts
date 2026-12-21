import { APP_ERROR_CODE, appError } from "./app-error.ts";
import type {
  Calibration,
  DecisionRule,
  Instrument,
  InterimCheck,
  LookBackOptions,
  LookBackReport,
  Measurement,
  Model,
  Overall,
} from "../../shared/engine.ts";

export interface Lot {
  id: string;
  customer: string;
  shipped: boolean;
  instrumentIds: string[];
  specifications: {
    instrumentId: string;
    lower: number;
    upper: number;
    U: number;
    k: number;
    decisionRule: DecisionRule;
  }[];
}

export type LookBackSummary = Pick<
  LookBackReport,
  "hash" | "policy" | "counts" | "lots" | "customers" | "assumptions"
> & Partial<Pick<LookBackReport, "calculationSemanticsVersion">>;

export type AcceptedCheck = InterimCheck & {
  source?: string;
  assessment?: {
    calibrationId: string;
    checkStability: "since-calibration";
  };
};

export interface CheckProposal extends Omit<
  InterimCheck,
  "id" | "referenceId"
> {
  referenceId: string;
  source: string;
}

/**
 * A saved onset of one failed calibration: the date and the Jira ticket it
 * was adopted from, with the two different people who proposed and approved
 * it. Attached to a copy of the calibration while it is current. Its
 * effective date is part of the look-back hash. The Lab revision also
 * binds the source ticket and attribution.
 */
export interface SavedOnset {
  date: string;
  issueId: string;
  issueKey: string;
  proposedBy: string;
  approvedBy: string;
  rationale?: string;
  /** Omitted for approvals made with no QA group, including legacy approvals. */
  approverGroup?: string;
}

export const ONSET_REAPPROVAL = "Onset needs re-approval under the current approval rules.";

/** An onset waiting for a second person. It changes no evidence. */
export interface OnsetProposal {
  generation: string;
  date: string;
  issueId: string;
  issueKey: string;
  summary: string;
  by: string;
  rationale?: string;
  restore?: true;
  baseRevision?: string;
}

export interface OnsetState {
  proposal?: OnsetProposal;
  applied?: SavedOnset;
  revision?: string;
  reversal?: Pick<SavedOnset, "proposedBy" | "approvedBy" | "rationale" | "approverGroup">;
  approval?: {
    generation: string;
    baseRevision: string;
    fixtureRevision?: string;
    phase: "hold" | "complete";
  };
}

export type OnsetCalibration = Calibration & { savedOnset?: SavedOnset; onsetRevision?: string };

export interface WhatIfInput extends LookBackOptions {
  error?: number;
  check?: InterimCheck;
}

export type LabRecord =
  | { version: 1; kind: "instrument"; sample: true; data: Instrument }
  | { version: 1; kind: "calibration"; sample: true; data: Calibration }
  | { version: 1; kind: "lot"; sample: true; data: Lot };

export interface SiteSettings {
  projectId: string;
  issueTypeId: string;
  linkTypeId: string;
  policy: Model;
  writeBack: "system" | "none";
  recordsMode: "jira" | "forge-storage";
  releaseStatus?: string;
  additionalReleaseStatuses?: string[];
  /** Status ids resolved for the configured release statuses at install. */
  releaseStatusIds?: string[];
  approverGroup?: string;
  refusalStatuses?: string[];
}

/**
 * The release status of settings saved before it was configurable. New
 * settings name one; the admin form starts at "Done".
 */
export const LEGACY_RELEASE_STATUS = "Released";
export const SETTINGS_CHANGED = "Settings changed in another tab. Reload before saving.";

/**
 * Returns the deduplicated list of release destination statuses for a site,
 * starting with the primary releaseStatus (or LEGACY_RELEASE_STATUS).
 */
export function releaseStatusesOf(
  settings?: Pick<
    SiteSettings,
    "releaseStatus" | "additionalReleaseStatuses"
  > | null,
): string[] {
  const primary = settings?.releaseStatus?.trim() || LEGACY_RELEASE_STATUS;
  const seen = new Set<string>([primary.toLowerCase()]);
  const result = [primary];
  for (const status of settings?.additionalReleaseStatuses ?? []) {
    const trimmed = status.trim();
    if (trimmed && !seen.has(trimmed.toLowerCase())) {
      seen.add(trimmed.toLowerCase());
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * The target status is a release status when its id is one of the stored
 * release status ids, or its name matches the configured release statuses.
 * A missing stored id list falls back to the name match only.
 */
type ReleaseStatusSettings = Pick<
  SiteSettings,
  "releaseStatus" | "additionalReleaseStatuses" | "releaseStatusIds"
>;

export function isReleaseStatus(
  settings: ReleaseStatusSettings | undefined,
  status: string,
  statusId?: string,
): boolean {
  return (
    (statusId !== undefined && (settings?.releaseStatusIds ?? []).includes(statusId)) ||
    releaseStatusesOf(settings).some(
      (entry) => entry.toLowerCase() === status.trim().toLowerCase(),
    )
  );
}
export const CASE_MAX_BYTES = 256 * 1024;
export const CASE_REVIEW_ISSUE_GONE = "The requested evidence is unavailable.";
export const CASE_REVIEW_ISSUE_MOVED = "This Jira review is in another project.";
export const CASE_REVIEW_ISSUE_UNREADABLE =
  "This Jira review could not be read. Retry after Jira responds.";

const OVERALL: Overall[] = [
  "still conforms",
  "not made worse",
  "not accepted at release",
  "indeterminate",
  "now fails",
];

function object(input: unknown, fields: string[]): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw appError(APP_ERROR_CODE, "Expected a record object");
  const value = input as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw appError(APP_ERROR_CODE, `Unknown field ${key}`);
  }
  return value;
}

function text(input: unknown, field: string, maximum = 200): string {
  if (
    typeof input !== "string" ||
    input.trim().length === 0 ||
    input.length > maximum
  )
    throw appError(APP_ERROR_CODE, `Invalid ${field}`);
  return input;
}

function id(input: unknown, field: string): string {
  const value = text(input, field, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value))
    throw appError(APP_ERROR_CODE, `Invalid ${field}`);
  return value;
}

/** A Jira id from the Configure payload: a string or a positive whole number. */
function jiraId(input: unknown, field: string): string {
  if (typeof input === "number" && Number.isSafeInteger(input) && input > 0)
    return String(input);
  return id(input, field);
}

function number(input: unknown, field: string, minimum?: number): number {
  if (
    typeof input !== "number" ||
    !Number.isFinite(input) ||
    (minimum !== undefined && input < minimum)
  )
    throw appError(APP_ERROR_CODE, `Invalid ${field}`);
  return input;
}

function positive(input: unknown, field: string): number {
  const value = number(input, field, 0);
  if (value === 0) throw appError(APP_ERROR_CODE, `Invalid ${field}`);
  return value;
}

function boolean(input: unknown, field: string): boolean {
  if (typeof input !== "boolean") throw appError(APP_ERROR_CODE, `Invalid ${field}`);
  return input;
}

function choice<T extends string>(
  input: unknown,
  choices: readonly T[],
  field: string,
): T {
  if (typeof input !== "string" || !choices.includes(input as T))
    throw appError(APP_ERROR_CODE, `Invalid ${field}`);
  return input as T;
}

function at(input: unknown): string {
  const value = text(input, "at");
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!match || !Number.isFinite(Date.parse(value)))
    throw appError(APP_ERROR_CODE, "Invalid at: use a full ISO timestamp with timezone");
  const [, year, month, day, hour, minute, second] = match;
  if (
    Number(month) < 1 ||
    Number(month) > 12 ||
    Number(day) < 1 ||
    Number(day) >
      new Date(Date.UTC(Number(year) + 400, Number(month), 0)).getUTCDate() ||
    Number(hour) > 23 ||
    Number(minute) > 59 ||
    Number(second) > 59
  )
    throw appError(APP_ERROR_CODE, "Invalid at: impossible calendar date or time");
  return value;
}

function list<T>(
  input: unknown,
  field: string,
  parse: (value: unknown) => T,
): T[] {
  if (!Array.isArray(input)) throw appError(APP_ERROR_CODE, `Invalid ${field}`);
  return input.map(parse);
}

function unique(values: string[], field: string): string[] {
  if (new Set(values).size !== values.length)
    throw appError(APP_ERROR_CODE, `Duplicate ${field}`);
  return values;
}

function rule(input: unknown): DecisionRule {
  const value = object(input, ["kind", "guardBand"]);
  if (value.kind === "simple") {
    if (Object.hasOwn(value, "guardBand"))
      throw appError(APP_ERROR_CODE, "Simple decision rule has no guardBand");
    return { kind: "simple" };
  }
  if (value.kind === "guarded")
    return {
      kind: "guarded",
      guardBand: number(value.guardBand, "guardBand", 0),
    };
  throw appError(APP_ERROR_CODE, "Invalid decision rule");
}

function limits(value: Record<string, unknown>) {
  const lower = number(value.lower, "lower");
  const upper = number(value.upper, "upper");
  if (lower >= upper) throw appError(APP_ERROR_CODE, "lower must be less than upper");
  return {
    lower,
    upper,
    U: number(value.U, "U", 0),
    k: positive(value.k, "k"),
  };
}

function instrument(input: unknown): Instrument {
  const value = object(input, ["id", "kind", "nominal", "unit", "resolution"]);
  const kind = choice(
    value.kind,
    ["standard", "instrument"],
    "instrument kind",
  );
  if (kind === "standard" && value.nominal === undefined)
    throw appError(APP_ERROR_CODE, "A standard requires nominal");
  return {
    id: id(value.id, "id"),
    kind,
    unit: text(value.unit, "unit", 32),
    ...(value.nominal === undefined
      ? {}
      : { nominal: number(value.nominal, "nominal") }),
    ...(value.resolution === undefined
      ? {}
      : { resolution: positive(value.resolution, "resolution") }),
  };
}

export function parseEvidence(input: unknown): LookBackSummary {
  const value = object(input, [
    "hash",
    "calculationSemanticsVersion",
    "policy",
    "counts",
    "lots",
    "customers",
    "assumptions",
  ]);
  const hash = text(value.hash, "hash", 64);
  if (!/^[a-f0-9]{64}$/.test(hash)) throw appError(APP_ERROR_CODE, "Invalid hash");
  const calculationSemanticsVersion =
    value.calculationSemanticsVersion === undefined
      ? undefined
      : number(value.calculationSemanticsVersion, "calculation semantics version", 1);
  if (
    calculationSemanticsVersion !== undefined &&
    !Number.isSafeInteger(calculationSemanticsVersion)
  )
    throw appError(APP_ERROR_CODE, "Invalid calculation semantics version");
  const countsValue = object(value.counts, OVERALL);
  const counts = Object.fromEntries(
    OVERALL.map((verdict) => {
      const count = number(countsValue[verdict], verdict, 0);
      if (!Number.isSafeInteger(count))
        throw appError(APP_ERROR_CODE, `Invalid count ${verdict}`);
      return [verdict, count];
    }),
  ) as Record<Overall, number>;
  const lots = list(value.lots, "lots", (inputLot) => {
    const lot = object(inputLot, ["lot", "verdict", "measurements"]);
    const measurements = number(lot.measurements, "measurements", 0);
    if (!Number.isSafeInteger(measurements))
      throw appError(APP_ERROR_CODE, "Invalid measurements count");
    return {
      lot: id(lot.lot, "lot"),
      verdict: choice(lot.verdict, OVERALL, "verdict"),
      measurements,
    };
  });
  unique(
    lots.map((lot) => lot.lot),
    "lots",
  );
  const customers = list(value.customers, "customers", (inputCustomer) => {
    const customer = object(inputCustomer, ["customer", "lots"]);
    return {
      customer: text(customer.customer, "customer"),
      lots: unique(
        list(customer.lots, "customer lots", (lot) => id(lot, "lot")),
        "customer lots",
      ),
    };
  });
  unique(
    customers.map((customer) => customer.customer),
    "customers",
  );
  return {
    hash,
    ...(calculationSemanticsVersion === undefined
      ? {}
      : { calculationSemanticsVersion }),
    policy: choice(value.policy, ["step", "linear", "bounded"], "policy"),
    counts,
    lots,
    customers,
    assumptions: list(value.assumptions, "assumptions", (assumption) =>
      text(assumption, "assumption", 4000),
    ),
  };
}

function calibration(input: unknown): Calibration {
  const value = object(input, [
    "id",
    "instrumentId",
    "at",
    "standardId",
    "link",
    "point",
    "result",
    "asFound",
    "asFoundU",
    "k",
    "adjusted",
    "asLeft",
    "asLeftU",
    "validUntil",
  ]);
  const instrumentId = id(value.instrumentId, "instrumentId");
  const standardId =
    value.standardId === undefined
      ? undefined
      : id(value.standardId, "standardId");
  if (standardId === instrumentId)
    throw appError(APP_ERROR_CODE, "An instrument cannot be its own standard");
  const adjusted = boolean(value.adjusted, "adjusted");
  if (adjusted && standardId === undefined)
    throw appError(APP_ERROR_CODE, "An adjusted calibration requires standardId");
  if ((value.asLeft === undefined) !== (value.asLeftU === undefined))
    throw appError(APP_ERROR_CODE, "asLeft and asLeftU must be recorded together");
  if (adjusted && value.asLeft === undefined)
    throw appError(APP_ERROR_CODE, "An adjusted calibration requires asLeft and asLeftU");
  const timestamp = at(value.at);
  const validUntil =
    value.validUntil === undefined ? undefined : at(value.validUntil);
  if (
    validUntil !== undefined &&
    Date.parse(validUntil) <= Date.parse(timestamp)
  )
    throw appError(APP_ERROR_CODE, "Calibration validUntil must be after its timestamp");
  return {
    id: id(value.id, "id"),
    instrumentId,
    at: timestamp,
    link: choice(value.link, ["relative", "offset"], "link"),
    result: choice(value.result, ["pass", "fail"], "result"),
    asFound: number(value.asFound, "asFound"),
    asFoundU: number(value.asFoundU, "asFoundU", 0),
    k: positive(value.k, "k"),
    adjusted,
    ...(validUntil === undefined ? {} : { validUntil }),
    ...(standardId === undefined ? {} : { standardId }),
    ...(value.point === undefined
      ? {}
      : { point: number(value.point, "point") }),
    ...(value.asLeft === undefined
      ? {}
      : {
          asLeft: number(value.asLeft, "asLeft"),
          asLeftU: number(value.asLeftU, "asLeftU", 0),
        }),
  };
}

function lot(input: unknown): Lot {
  const value = object(input, [
    "id",
    "customer",
    "shipped",
    "instrumentIds",
    "specifications",
  ]);
  const instrumentIds = unique(
    list(value.instrumentIds, "instrumentIds", (item) =>
      id(item, "instrumentId"),
    ),
    "instrumentIds",
  );
  if (instrumentIds.length === 0) throw appError(APP_ERROR_CODE, "A lot requires instruments");
  const specifications = list(
    value.specifications,
    "specifications",
    (inputSpec) => {
      const spec = object(inputSpec, [
        "instrumentId",
        "lower",
        "upper",
        "U",
        "k",
        "decisionRule",
      ]);
      const instrumentId = id(spec.instrumentId, "instrumentId");
      if (!instrumentIds.includes(instrumentId))
        throw appError(APP_ERROR_CODE,
          "Specification references an instrument outside the lot",
        );
      return {
        instrumentId,
        ...limits(spec),
        decisionRule: rule(spec.decisionRule),
      };
    },
  );
  unique(
    specifications.map((spec) => spec.instrumentId),
    "specifications",
  );
  if (specifications.length !== instrumentIds.length)
    throw appError(APP_ERROR_CODE, "Every lot instrument requires a specification");
  return {
    id: id(value.id, "id"),
    customer: text(value.customer, "customer"),
    shipped: boolean(value.shipped, "shipped"),
    instrumentIds,
    specifications,
  };
}

export function parseRecord(input: unknown): LabRecord {
  const value = object(input, ["version", "kind", "sample", "data"]);
  if (value.version !== 1)
    throw appError(APP_ERROR_CODE, "Unsupported asfound property version");
  if (value.sample !== true)
    throw appError(APP_ERROR_CODE, "Record does not belong to the sample lab");
  switch (value.kind) {
    case "instrument":
      return {
        version: 1,
        kind: "instrument",
        sample: true,
        data: instrument(value.data),
      };
    case "calibration":
      return {
        version: 1,
        kind: "calibration",
        sample: true,
        data: calibration(value.data),
      };
    case "lot":
      return { version: 1, kind: "lot", sample: true, data: lot(value.data) };
    default:
      throw appError(APP_ERROR_CODE, "Unsupported asfound property kind");
  }
}

export function parseMeasurement(input: unknown): Measurement {
  const value = object(input, [
    "id",
    "instrumentId",
    "at",
    "value",
    "lower",
    "upper",
    "U",
    "k",
    "decisionRule",
    "lot",
    "customer",
    "shipped",
  ]);
  return {
    id: id(value.id, "id"),
    instrumentId: id(value.instrumentId, "instrumentId"),
    at: at(value.at),
    value: number(value.value, "value"),
    ...limits(value),
    decisionRule: rule(value.decisionRule),
    lot: id(value.lot, "lot"),
    ...(value.customer === undefined
      ? {}
      : { customer: text(value.customer, "customer") }),
    ...(value.shipped === undefined
      ? {}
      : { shipped: boolean(value.shipped, "shipped") }),
  };
}

export function parseCheck(input: unknown): AcceptedCheck {
  const value = object(input, [
    "id",
    "instrumentId",
    "referenceId",
    "at",
    "value",
    "U",
    "k",
    "lower",
    "upper",
    "point",
    "source",
    "assessment",
  ]);
  const instrumentId = id(value.instrumentId, "instrumentId");
  const referenceId =
    value.referenceId === undefined
      ? undefined
      : id(value.referenceId, "referenceId");
  if (instrumentId === referenceId)
    throw appError(APP_ERROR_CODE, "An instrument cannot be its own reference");
  let assessment: AcceptedCheck["assessment"];
  if (value.assessment !== undefined) {
    if (referenceId === undefined)
      throw appError(APP_ERROR_CODE, "An accepted assessment requires referenceId");
    const recorded = object(value.assessment, [
      "calibrationId",
      "checkStability",
    ]);
    assessment = {
      calibrationId: id(recorded.calibrationId, "calibrationId"),
      checkStability: choice(
        recorded.checkStability,
        ["since-calibration"],
        "checkStability",
      ),
    };
  }
  return {
    id: id(value.id, "id"),
    instrumentId,
    ...(referenceId === undefined ? {} : { referenceId }),
    at: at(value.at),
    value: number(value.value, "value"),
    ...limits(value),
    ...(value.point === undefined
      ? {}
      : { point: number(value.point, "point") }),
    ...(value.source === undefined
      ? {}
      : { source: text(value.source, "source", 1000) }),
    ...(assessment === undefined ? {} : { assessment }),
  };
}

function boundedCheck(check: Omit<InterimCheck, "id">): void {
  for (const field of ["value", "U", "k", "lower", "upper", "point"] as const) {
    const value = check[field];
    if (value !== undefined && Math.abs(value) > 1e12)
      throw appError(APP_ERROR_CODE, `Invalid ${field}: maximum magnitude is 1e12`);
  }
  if (check.k !== undefined && check.k < 1e-12)
    throw appError(APP_ERROR_CODE, "Invalid k: minimum coverage factor is 1e-12");
  if (check.point !== undefined && check.point < 1e-12)
    throw appError(APP_ERROR_CODE, "Invalid point: minimum comparison load is 1e-12");
}

export function parseCheckProposal(input: unknown): CheckProposal {
  const value = object(input, [
    "instrumentId",
    "referenceId",
    "at",
    "value",
    "U",
    "k",
    "lower",
    "upper",
    "point",
    "source",
  ]);
  const instrumentId = id(value.instrumentId, "instrumentId");
  const referenceId = id(value.referenceId, "referenceId");
  if (instrumentId === referenceId)
    throw appError(APP_ERROR_CODE, "An instrument cannot be its own reference");
  const proposal = {
    instrumentId,
    referenceId,
    at: at(value.at),
    value: number(value.value, "value"),
    ...limits(value),
    source: text(value.source, "source", 1000),
    ...(value.point === undefined
      ? {}
      : { point: number(value.point, "point") }),
  };
  boundedCheck(proposal);
  return proposal;
}

export function parseWhatIf(input: unknown): WhatIfInput {
  const value = object(input, [
    "error",
    "pinnedOnset",
    "check",
    "checkStability",
  ]);
  const error =
    value.error === undefined ? undefined : number(value.error, "error");
  if (error !== undefined && Math.abs(error) > 1e12)
    throw appError(APP_ERROR_CODE, "Invalid error: maximum magnitude is 1e12");
  let check: InterimCheck | undefined;
  if (value.check !== undefined) {
    const row = object(value.check, [
      "id",
      "instrumentId",
      "referenceId",
      "at",
      "value",
      "U",
      "k",
      "lower",
      "upper",
      "point",
    ]);
    check = parseCheck(row);
    boundedCheck(check);
  }
  return {
    ...(error === undefined ? {} : { error }),
    ...(value.pinnedOnset === undefined
      ? {}
      : { pinnedOnset: at(value.pinnedOnset) }),
    ...(check === undefined ? {} : { check }),
    ...(value.checkStability === undefined
      ? {}
      : {
          checkStability: choice(
            value.checkStability,
            ["since-calibration"] as const,
            "checkStability",
          ),
        }),
  };
}

function statusList(input: unknown, field: string): string[] {
  if (!Array.isArray(input) || input.length > 50)
    throw appError(APP_ERROR_CODE, `Invalid ${field}`);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of input) {
    const trimmed = text(item, field, 255).trim();
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

export function parseSettings(input: unknown): SiteSettings {
  const value = object(input, [
    "projectId",
    "issueTypeId",
    "linkTypeId",
    "policy",
    "writeBack",
    "recordsMode",
    "releaseStatus",
    "additionalReleaseStatuses",
    "releaseStatusIds",
    "approverGroup",
    "refusalStatuses",
  ]);
  return {
    projectId: jiraId(value.projectId, "projectId"),
    issueTypeId: jiraId(value.issueTypeId, "issueTypeId"),
    linkTypeId: jiraId(value.linkTypeId, "linkTypeId"),
    policy: choice(value.policy, ["step", "linear", "bounded"], "policy"),
    writeBack: choice(value.writeBack, ["system", "none"], "writeBack"),
    recordsMode: choice(
      value.recordsMode,
      ["jira", "forge-storage"],
      "recordsMode",
    ),
    ...(value.releaseStatus == null
      ? {}
      : {
          releaseStatus: text(value.releaseStatus, "releaseStatus", 255).trim(),
        }),
    ...(value.additionalReleaseStatuses == null
      ? {}
      : {
          additionalReleaseStatuses: statusList(
            value.additionalReleaseStatuses,
            "additionalReleaseStatuses",
          ),
        }),
    ...(value.releaseStatusIds == null
      ? {}
      : {
          releaseStatusIds: statusList(
            value.releaseStatusIds,
            "releaseStatusIds",
          ),
        }),
    ...(value.approverGroup == null
      ? {}
      : {
          approverGroup: text(value.approverGroup, "approverGroup", 255).trim(),
        }),
    ...(value.refusalStatuses == null
      ? {}
      : {
          refusalStatuses: statusList(value.refusalStatuses, "refusalStatuses"),
        }),
  };
}

export {
  at as parseTimestamp,
  boolean as parseBoolean,
  calibration as parseCalibration,
  id as parseRecordId,
  instrument as parseInstrument,
  limits as parseLimits,
  number as parseNumber,
  object as parseObject,
  rule as parseDecisionRule,
  text as parseText,
};
