import { APP_ERROR_CODE, appError } from "./app-error.ts";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Request } from "@forge/resolver";
import { decimalSumText, guardBandFits } from "../../shared/decimal.ts";
import {
  CALCULATION_SEMANTICS_VERSION,
  calibrationComparisonLoad,
  canonical,
  flagged,
  validateCalibrations,
  type Calibration,
  type Instrument,
  type Lab,
  type LookBackReport,
  type MeasurementResult,
  type Model,
} from "../../shared/engine.ts";
import { convert } from "../../shared/units.ts";
import { reportForCalibration } from "./core.ts";
import { StoragePendingError, type Database, type SqlValue } from "./database.ts";
import { assertValidEvidenceBody, type AdfNode } from "./evidence-comment.ts";
import { CASE_REVIEW_STALE_LABEL, JiraError, commentBody, type Jira, type JiraIssue } from "./jira.ts";
import {
  EvidenceUnavailable,
  evidenceError,
  readAppContext,
  readEvidenceIssue,
  trustedSite,
  type InstallationContext,
} from "./read-auth.ts";
import {
  CASE_MAX_BYTES,
  CASE_REVIEW_ISSUE_MOVED,
  CASE_REVIEW_ISSUE_UNREADABLE,
  parseBoolean,
  parseCalibration,
  parseDecisionRule,
  parseInstrument,
  parseLimits,
  parseNumber,
  parseObject,
  parseRecordId,
  parseText,
  parseTimestamp,
  type Lot,
} from "./records.ts";
import { assertFiniteEvidence, SETUP_REQUIRED } from "./service.ts";

const MAX_INSTRUMENTS = 128;
const MAX_CALIBRATIONS = 256;
const MAX_FAILURES = 16;
const MAX_LOTS = 128;
const MAX_MEASUREMENTS = 500;
const MAX_EVIDENCE = 256;
const MAX_CALCULATION_WORK = 60_000;
const MAX_CASE_RESPONSE_BYTES = 4_500_000;
const STALE_SYNC_BUDGET_MS = 10_000;
/** Wait after a create was sent before an empty Check can offer a resend. */
export const CASE_REVIEW_RESEND_SETTLE_MS = 120_000;

export interface CaseEvidence {
  id: string;
  instrumentId: string;
  at: string;
  kind: "maintenance" | "deviation";
  reference: string;
  summary: string;
}

type CaseCalibration = Calibration & { unit: string };
type CaseSpecification = Lot["specifications"][number] & { unit: string };
type CaseLot = Omit<Lot, "instrumentIds" | "specifications"> & {
  specifications: CaseSpecification[];
};
type CaseMeasurement = {
  id: string;
  instrumentId: string;
  at: string;
  value: number;
  lot: string;
  unit: string;
};

export interface CaseDocument {
  version: 1;
  caseId: string;
  title: string;
  instruments: Instrument[];
  calibrations: CaseCalibration[];
  lots: CaseLot[];
  measurements: CaseMeasurement[];
  evidence: CaseEvidence[];
}

export interface CaseSummary {
  caseId: string;
  title: string;
  source: "imported";
}

export interface CaseCursor {
  caseId: string;
  caseKey: string;
}

export interface CasePage {
  cases: CaseSummary[];
  nextCursor?: CaseCursor;
}

export interface CasePreview extends CaseSummary {
  digest: string;
  policy: Model;
  existingCase?: "same-source" | "different-source";
  comparison?: CaseComparison;
  counts: Record<
    "instruments" | "calibrations" | "lots" | "measurements" | "evidence",
    number
  >;
  instruments: Instrument[];
  calibrations: Calibration[];
  lots: Lot[];
  measurements: CaseMeasurement[];
  evidence: CaseEvidence[];
  lookBacks: ({ calibrationId: string } & Pick<
    LookBackReport,
    "counts" | "customers" | "lots" | "held"
  >)[];
}

export interface CaseView extends CasePreview {
  revision: string;
  lab: Lab;
  report?: LookBackReport;
  calibrationId?: string;
  reviews?: CaseReviewView[];
}

export interface CaseReview {
  revision: string;
  calibrationId: string;
  reportHash: string;
  label: string;
  issueId?: string;
  jiraIdentityUnverified?: true;
  jiraCreation?: "prepared" | "sending";
  jiraSendOwner?: string;
  jiraMarker?: string;
  jiraAdopted?: true;
  jiraReceipt?: true;
  jiraResendReady?: true;
  jiraSentAt?: string;
  jiraSuperseded?: true;
  jiraStale?: true;
}

interface CaseReviewView {
  revision: string;
  calibrationId: string;
  reportHash: string;
  state: "pending" | "current" | "stale";
  hasIssue: boolean;
  canConfirm?: true;
  canResend?: true;
  retained?: true;
  jiraStalePending: boolean;
}

export type CaseReviewLifecycleFlow = "create" | "confirm" | "check" | "resend";

export interface CaseReviewLifecycleStep {
  step: string;
  flows: readonly CaseReviewLifecycleFlow[];
  matches(statement: string, parameters: readonly SqlValue[]): boolean;
  recovery: string;
}

const importedCaseUpdate = (statement: string) =>
  statement.startsWith("UPDATE asfound_imported_cases");
const sqlContains = (parameters: readonly SqlValue[], field: string) =>
  parameters.some((value) => typeof value === "string" && value.includes(field));
const reviewBindingInsert = (statement: string, parameters: readonly SqlValue[], key: string) =>
  statement.startsWith("INSERT IGNORE INTO asfound_case_review_bindings") &&
  typeof parameters[1] === "string" && parameters[1].startsWith(key);

/** The single review lifecycle model consumed by the handlers and the committed matrix. */
export const CASE_REVIEW_LIFECYCLE: readonly CaseReviewLifecycleStep[] = [
  {
    step: "prepare",
    flows: ["create"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) && sqlContains(parameters.slice(0, 1), '"jiraCreation":"prepared"'),
    recovery: "Read back this invocation's exact prepared claim; Create may retry before a send is reserved.",
  },
  {
    step: "claim index",
    flows: ["create", "confirm", "resend"],
    matches: (statement, parameters) => reviewBindingInsert(statement, parameters, "claim:"),
    recovery: "Rewrite the claim index from the saved case before sending or confirming.",
  },
  {
    step: "reserve send",
    flows: ["create", "resend"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) && sqlContains(parameters.slice(0, 1), '"jiraCreation":"sending"'),
    recovery: "Only the exact owner token may return its reservation to prepared; a committed send recovers by Check and explicit resend.",
  },
  {
    step: "mark resend ready",
    flows: ["resend"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) && sqlContains(parameters.slice(0, 1), '"jiraResendReady":true'),
    recovery: "Retry Check after the settling window to record that a resend is safe.",
  },
  {
    step: "timestamp stamp",
    flows: ["check"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) && sqlContains(parameters.slice(0, 1), '"jiraSentAt":"'),
    recovery: "Retry Check to record the first observed send time; the settling window starts from that stamp and does not restart.",
  },
  {
    step: "retain attempt",
    flows: ["resend"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) && sqlContains(parameters.slice(0, 1), '"jiraSuperseded":true'),
    recovery: "Reload the case and use the offered action; an earlier review attempt or prepared claim recovers without an implicit second create.",
  },
  {
    step: "record receipt",
    flows: ["create", "confirm", "resend"],
    matches: (statement, parameters) => reviewBindingInsert(statement, parameters, "receipt:"),
    recovery: "Retry Check to rewrite the receipt and binding from the saved case, or confirm the displayed key.",
  },
  {
    step: "write binding",
    flows: ["create", "confirm", "resend"],
    matches: (statement) =>
      statement.startsWith("UPDATE asfound_case_review_bindings SET issue_id"),
    recovery: "Retry Check to verify and rewrite the binding for the acknowledged or confirmed issue.",
  },
  {
    step: "confirm case",
    flows: ["create", "confirm", "resend"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) && sqlContains(parameters, '"jiraReceipt":true'),
    recovery: "Retry Check or confirmation to write receipt provenance onto the saved review.",
  },
  {
    step: "adopt flag",
    flows: ["confirm"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) &&
      sqlContains(parameters, '"jiraAdopted":true') &&
      !sqlContains(parameters, '"jiraReceipt":true'),
    recovery: "Retry confirmation of the displayed key; the retained origin stays refused until the receipt is written.",
  },
  {
    step: "retained confirm",
    flows: ["confirm"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) &&
      sqlContains(parameters.slice(0, 1), '"jiraReceipt":true') &&
      sqlContains(parameters.slice(0, 1), '"jiraSuperseded":true'),
    recovery: "Retry confirmation of the displayed key; the confirmed review becomes current and any unresolved live attempt becomes the retained one.",
  },
  {
    step: "legacy reference",
    flows: ["check"],
    matches: (statement, parameters) => reviewBindingInsert(statement, parameters, "legacy:"),
    recovery: "Retry Check to restore the provisional reference, then confirm the displayed key for closure.",
  },
  {
    step: "case provisional",
    flows: ["check"],
    matches: (statement, parameters) =>
      importedCaseUpdate(statement) && sqlContains(parameters, '"jiraIdentityUnverified":true'),
    recovery: "Retry Check to show the marked candidate as pending; confirm its key to establish the receipt.",
  },
];

interface CaseArithmetic {
  instrumentId: string;
  paths: string[][];
  reading: number;
  unit: string;
  lot: string;
  customer?: string;
  shipped: boolean;
  at: string;
  bias: string;
  corrected: string;
  uncertainty: string;
  coverage: string;
  limits: string;
  rule: string;
  verdict: string;
  overall: string;
}

interface CaseComparison {
  calibrationId: string;
  savedFailures: string[];
  proposedFailures: string[];
  savedCustomers: LookBackReport["customers"];
  proposedCustomers: LookBackReport["customers"];
  measurements: { id: string; saved?: CaseArithmetic; proposed?: CaseArithmetic }[];
}

function field<T>(path: string, operation: () => T): T {
  try {
    return operation();
  } catch (error: unknown) {
    const mapped = evidenceError(error);
    if (mapped !== error) throw mapped;
    if (!(error instanceof Error)) throw error;
    throw appError(APP_ERROR_CODE, `${path}: ${error.message}`);
  }
}

function rows<T>(
  input: unknown,
  name: string,
  min: number,
  max: number,
  parse: (row: unknown, path: string) => T,
): T[] {
  if (!Array.isArray(input) || input.length < min || input.length > max)
    throw appError(APP_ERROR_CODE, `${name}: expected an array with ${min} to ${max} rows`);
  return input.map((row, index) => parse(row, `${name}[${index + 1}]`));
}

function timestamp(input: unknown, path: string): string {
  return field(path, () => {
    const utc = new Date(parseTimestamp(input)).toISOString();
    if (utc.length !== 24) throw appError(APP_ERROR_CODE, "UTC year must be within 0000–9999");
    return utc;
  });
}

function metrology(input: unknown, path: string, minimum = -1e12): number {
  const value = field(path, () => parseNumber(input, "number", minimum));
  if (value > 1e12) throw appError(APP_ERROR_CODE, `${path}: maximum magnitude is 1e12`);
  return value;
}

function parseDocument(input: unknown): CaseDocument {
  const value = field("case", () =>
    parseObject(input, [
      "version",
      "caseId",
      "title",
      "instruments",
      "calibrations",
      "lots",
      "measurements",
      "evidence",
    ]),
  );
  if (value.version !== 1)
    throw appError(APP_ERROR_CODE, "version: expected case format version 1");
  const caseId = field("caseId", () => parseRecordId(value.caseId, "caseId"));
  const title = field("title", () => parseText(value.title, "title"));
  const seen = new Map<string, string>();
  function claim(id: string, path: string) {
    const previous = seen.get(id);
    if (previous !== undefined)
      throw appError(APP_ERROR_CODE,
        `${path}.id: duplicate id ${id}; first used at ${previous}.id`,
      );
    seen.set(id, path);
  }
  const instruments = rows(
    value.instruments,
    "instruments",
    1,
    MAX_INSTRUMENTS,
    (row, path) => {
      const instrument = field(path, () => parseInstrument(row));
      for (const key of ["nominal", "resolution"] as const)
        if (instrument[key] !== undefined)
          metrology(instrument[key], `${path}.${key}`);
      if (instrument.unit.trim() !== instrument.unit)
        throw appError(APP_ERROR_CODE, `${path}.unit: remove surrounding whitespace`);
      claim(instrument.id, path);
      return instrument;
    },
  );
  const byInstrument = new Map(
    instruments.map((instrument) => [instrument.id, instrument]),
  );
  function instrumentFor(id: unknown, path: string): Instrument {
    const key = field(path, () => parseRecordId(id, "instrument id"));
    const instrument = byInstrument.get(key);
    if (!instrument) throw appError(APP_ERROR_CODE, `${path}: unknown instrument ${key}`);
    return instrument;
  }
  function unitFor(input: unknown, instrument: Instrument, path: string) {
    if (input !== instrument.unit)
      throw appError(APP_ERROR_CODE,
        `${path}: expected ${instrument.unit} for ${instrument.id}`,
      );
    return instrument.unit;
  }
  const ancestry = new Map<string, { parent: string; path: string }[]>();
  const calibrationTimes = new Set<string>();
  let failures = 0;
  const calibrations = rows(
    value.calibrations,
    "calibrations",
    0,
    MAX_CALIBRATIONS,
    (row, path) => {
      const { unit, ...fields } = field(path, () =>
        parseObject(row, [
          "unit",
          "id",
          "instrumentId",
          "standardId",
          "at",
          "validUntil",
          "link",
          "result",
          "point",
          "asFound",
          "asFoundU",
          "k",
          "adjusted",
          "asLeft",
          "asLeftU",
        ]),
      );
      const instrument = instrumentFor(
        fields.instrumentId,
        `${path}.instrumentId`,
      );
      const standardPath = `${path}.standardId`;
      const standard =
        fields.standardId === undefined
          ? undefined
          : instrumentFor(fields.standardId, standardPath);
      if (standard) {
        if (standard.id === instrument.id)
          throw appError(APP_ERROR_CODE,
            `${standardPath}: circular ancestry through ${instrument.id}`,
          );
        if (convert(1, standard.unit, instrument.unit) === undefined)
          throw appError(APP_ERROR_CODE,
            `${standardPath}: unit ${standard.unit} does not convert to ${instrument.unit}`,
          );
        const parents = ancestry.get(instrument.id) ?? [];
        parents.push({ parent: standard.id, path: standardPath });
        ancestry.set(instrument.id, parents);
      }
      const at = timestamp(fields.at, `${path}.at`);
      const validUntil =
        fields.validUntil === undefined
          ? undefined
          : timestamp(fields.validUntil, `${path}.validUntil`);
      if (validUntil !== undefined && validUntil <= at)
        throw appError(APP_ERROR_CODE, `${path}.validUntil: must be after at`);
      const distinctTime = `${instrument.id}/${at}`;
      if (calibrationTimes.has(distinctTime))
        throw appError(APP_ERROR_CODE,
          `${path}.at: duplicate calibration timestamp for ${instrument.id}`,
        );
      calibrationTimes.add(distinctTime);
      for (const key of [
        "asFound",
        "asFoundU",
        "asLeft",
        "asLeftU",
        "k",
        "point",
      ] as const) {
        if (
          fields[key] === undefined &&
          ["asLeft", "asLeftU", "point"].includes(key)
        )
          continue;
        const minimum =
          key === "asFound" || key === "asLeft"
            ? -1e12
            : key === "k" || key === "point"
              ? 1e-12
              : 0;
        metrology(fields[key], `${path}.${key}`, minimum);
      }
      const calibration = field(path, () =>
        parseCalibration({ ...fields, at, validUntil }),
      );
      if (calibration.result === "fail" && ++failures > MAX_FAILURES)
        throw appError(APP_ERROR_CODE,
          `${path}.result: at most ${MAX_FAILURES} failed calibrations per case`,
        );
      claim(calibration.id, path);
      return {
        ...calibration,
        unit: unitFor(unit, instrument, `${path}.unit`),
      };
    },
  );
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    visiting.add(id);
    for (const { parent, path } of ancestry.get(id) ?? []) {
      if (visiting.has(parent))
        throw appError(APP_ERROR_CODE, `${path}: circular ancestry through ${parent}`);
      visit(parent);
    }
    visiting.delete(id);
    visited.add(id);
  }
  instruments.forEach(({ id }) => visit(id));
  const calibrationLab = { instruments, calibrations, measurements: [] };
  calibrations.forEach((calibration, index) => {
    if (
      calibration.link !== "relative" ||
      (!calibration.standardId &&
        byInstrument.get(calibration.instrumentId)?.kind === "standard")
    )
      return;
    const point = calibrationComparisonLoad(calibrationLab, calibration);
    if (point === undefined || point < 1e-12)
      throw appError(APP_ERROR_CODE,
        `calibrations[${index + 1}].point: supply a positive comparison load for this relative link`,
      );
  });

  const lots = rows(value.lots, "lots", 0, MAX_LOTS, (row, path) => {
    const lot = field(path, () =>
      parseObject(row, ["id", "customer", "shipped", "specifications"]),
    );
    const id = field(`${path}.id`, () => parseRecordId(lot.id, "id"));
    claim(id, path);
    const customer = field(`${path}.customer`, () =>
      parseText(lot.customer, "customer"),
    );
    const shipped = field(`${path}.shipped`, () =>
      parseBoolean(lot.shipped, "shipped"),
    );
    const specified = new Set<string>();
    const specifications = rows(
      lot.specifications,
      `${path}.specifications`,
      1,
      MAX_INSTRUMENTS,
      (row, path) => {
        const spec = field(path, () =>
          parseObject(row, [
            "instrumentId",
            "unit",
            "lower",
            "upper",
            "U",
            "k",
            "decisionRule",
          ]),
        );
        const instrument = instrumentFor(
          spec.instrumentId,
          `${path}.instrumentId`,
        );
        if (specified.has(instrument.id))
          throw appError(APP_ERROR_CODE,
            `${path}.instrumentId: duplicate specification for ${instrument.id}`,
          );
        specified.add(instrument.id);
        for (const key of ["lower", "upper", "U", "k"] as const)
          metrology(
            spec[key],
            `${path}.${key}`,
            key === "U" ? 0 : key === "k" ? 1e-12 : -1e12,
          );
        const limits = field(path, () => parseLimits(spec));
        const decisionRule = field(`${path}.decisionRule`, () =>
          parseDecisionRule(spec.decisionRule),
        );
        if (
          decisionRule.kind === "guarded" &&
          !guardBandFits(limits.lower, limits.upper, decisionRule.guardBand)
        )
          throw appError(APP_ERROR_CODE,
            `${path}.decisionRule.guardBand: exceeds half the specification width`,
          );
        return {
          instrumentId: instrument.id,
          unit: unitFor(spec.unit, instrument, `${path}.unit`),
          ...limits,
          decisionRule,
        };
      },
    );
    return { id, customer, shipped, specifications };
  });
  const byLot = new Map(lots.map((lot) => [lot.id, lot]));
  const measurements = rows(
    value.measurements,
    "measurements",
    0,
    MAX_MEASUREMENTS,
    (row, path) => {
      const measurement = field(path, () =>
        parseObject(row, ["id", "instrumentId", "at", "value", "lot", "unit"]),
      );
      const id = field(`${path}.id`, () => parseRecordId(measurement.id, "id"));
      claim(id, path);
      const instrument = instrumentFor(
        measurement.instrumentId,
        `${path}.instrumentId`,
      );
      const lot = field(`${path}.lot`, () =>
        parseRecordId(measurement.lot, "lot"),
      );
      const recorded = byLot.get(lot);
      if (!recorded) throw appError(APP_ERROR_CODE, `${path}.lot: unknown lot ${lot}`);
      if (
        !recorded.specifications.some(
          (specification) => specification.instrumentId === instrument.id,
        )
      )
        throw appError(APP_ERROR_CODE,
          `${path}.instrumentId: no release specification for ${instrument.id} in lot ${lot}`,
        );
      return {
        id,
        instrumentId: instrument.id,
        at: timestamp(measurement.at, `${path}.at`),
        value: metrology(measurement.value, `${path}.value`),
        lot,
        unit: unitFor(measurement.unit, instrument, `${path}.unit`),
      };
    },
  );
  const evidence = rows<CaseEvidence>(
    value.evidence,
    "evidence",
    0,
    MAX_EVIDENCE,
    (row, path) => {
      const event = field(path, () =>
        parseObject(row, [
          "id",
          "instrumentId",
          "at",
          "kind",
          "reference",
          "summary",
        ]),
      );
      const id = field(`${path}.id`, () => parseRecordId(event.id, "id"));
      claim(id, path);
      if (event.kind !== "maintenance" && event.kind !== "deviation")
        throw appError(APP_ERROR_CODE, `${path}.kind: expected maintenance or deviation`);
      return {
        id,
        instrumentId: instrumentFor(event.instrumentId, `${path}.instrumentId`)
          .id,
        at: timestamp(event.at, `${path}.at`),
        kind: event.kind,
        reference: field(`${path}.reference`, () =>
          parseText(event.reference, "reference", 512),
        ),
        summary: field(`${path}.summary`, () =>
          parseText(event.summary, "summary", 2000),
        ),
      };
    },
  );
  const document = {
    version: 1 as const,
    caseId,
    title,
    instruments,
    calibrations,
    lots,
    measurements,
    evidence,
  };
  if (Buffer.byteLength(JSON.stringify(document)) > CASE_MAX_BYTES)
    throw appError(APP_ERROR_CODE,
      "Case data must be no larger than 256 KiB (UTF-8) after normalization.",
    );
  return document;
}

function rejectDuplicateMembers(json: string) {
  const containers: (
    | { kind: "object"; names: Set<string>; member: string }
    | { kind: "array"; row: number }
  )[] = [];
  // JSON.parse checks the grammar. Scan the original tokens because the parsed
  // object retains only the last occurrence of each decoded member name.
  const tokens = /("(?:[^"\\]|\\.)*")([ \t\r\n]*:)?|[{}\[\],]/g;
  const memberPath = (name: string) =>
    /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
  for (const [token, quoted, colon] of json.matchAll(tokens)) {
    const current = containers.at(-1);
    if (token === "{") {
      containers.push({ kind: "object", names: new Set(), member: "" });
    } else if (token === "[") {
      containers.push({ kind: "array", row: 1 });
    } else if (token === "}" || token === "]") {
      containers.pop();
    } else if (token === "," && current?.kind === "array") {
      current.row++;
    } else if (colon && current?.kind === "object") {
      const name = JSON.parse(quoted) as string;
      if (current.names.has(name)) {
        const path = containers
          .slice(0, -1)
          .map((parent) =>
            parent.kind === "array"
              ? `[${parent.row}]`
              : memberPath(parent.member),
          )
          .concat(memberPath(name))
          .join("")
          .replace(/^\./, "");
        throw appError(APP_ERROR_CODE, `${path}: duplicate JSON member`);
      }
      current.names.add(name);
      current.member = name;
    }
  }
}

export function parseCase(json: unknown): CaseDocument {
  if (typeof json !== "string") throw appError(APP_ERROR_CODE, "Choose a case JSON file.");
  if (Buffer.byteLength(json) > CASE_MAX_BYTES)
    throw appError(APP_ERROR_CODE, "Case file must be no larger than 256 KiB (UTF-8).");
  const source = json.replace(/^\uFEFF/, "");
  let input: unknown;
  try {
    input = JSON.parse(source);
  } catch {
    throw appError(APP_ERROR_CODE, "Invalid case JSON. Check the case file and choose it again.");
  }
  rejectDuplicateMembers(source);
  return parseDocument(input);
}

function evaluate(document: CaseDocument, policy: Model, requested?: string) {
  const calibrations = document.calibrations.map(
    ({ unit: _unit, ...calibration }) => calibration,
  );
  const lots: Lot[] = document.lots.map((lot) => ({
    ...lot,
    instrumentIds: lot.specifications.map((spec) => spec.instrumentId),
    specifications: lot.specifications.map(({ unit: _unit, ...spec }) => spec),
  }));
  const byLot = new Map(lots.map((lot) => [lot.id, lot]));
  const lab: Lab = {
    instruments: document.instruments,
    calibrations,
    measurements: document.measurements.map(({ unit: _unit, ...row }) => {
      const lot = byLot.get(row.lot)!;
      const { instrumentId, ...specification } = lot.specifications.find(
        (spec) => spec.instrumentId === row.instrumentId,
      )!;
      return {
        ...row,
        instrumentId,
        ...specification,
        customer: lot.customer,
        shipped: lot.shipped,
      };
    }),
  };
  field("calibrations", () => validateCalibrations(lab));
  const failures = calibrations.filter(
    (calibration) => calibration.result === "fail",
  );
  const calibrationId = requested ?? failures[0]?.id;
  if (requested !== undefined && !failures.some(({ id }) => id === requested))
    throw appError(APP_ERROR_CODE,
      `calibrationId: ${requested} is not a failed calibration in this case`,
    );
  let report: LookBackReport | undefined;
  const reports = new Map<string, LookBackReport>();
  const reportHashes = new Map<string, string>();
  let largestReportBytes = 0;
  let remainingWork = MAX_CALCULATION_WORK;
  const consume = (work: number) => {
    remainingWork -= work;
    if (remainingWork < 0)
      throw appError(APP_ERROR_CODE,
        "Case exceeds the traceability calculation budget. Split independent chains into separate cases.",
      );
  };
  const lookBacks = failures.map((calibration) => {
    const { id } = calibration;
    const result = field(
      `calibrations[${calibrations.indexOf(calibration) + 1}] (${id})`,
      () => {
        const result = reportForCalibration(lab, calibration, policy, {}, {
          dateSource: "Imported case calibration",
          consume,
        });
        assertFiniteEvidence(result);
        largestReportBytes = Math.max(
          largestReportBytes,
          Buffer.byteLength(
            JSON.stringify({ report: result, calibrationId: id }),
          ),
        );
        return result;
      },
    );
    if (id === calibrationId) report = result;
    reports.set(id, result);
    reportHashes.set(id, result.hash);
    return {
      calibrationId: id,
      counts: result.counts,
      customers: result.customers,
      lots: result.lots,
      held: result.held,
    };
  });
  const preview: CasePreview = {
    caseId: document.caseId,
    title: document.title,
    source: "imported",
    digest: previewDigest(document, policy),
    policy,
    counts: {
      instruments: lab.instruments.length,
      calibrations: calibrations.length,
      lots: lots.length,
      measurements: lab.measurements.length,
      evidence: document.evidence.length,
    },
    instruments: lab.instruments,
    calibrations,
    lots,
    measurements: document.measurements,
    evidence: document.evidence,
    lookBacks,
  };
  const viewBytes = Buffer.byteLength(JSON.stringify({ ...preview, lab }));
  // Reserve space for the resolver envelope, revision and retry marker.
  if (viewBytes + largestReportBytes + 256 > MAX_CASE_RESPONSE_BYTES)
    throw appError(APP_ERROR_CODE,
      "The saved case report exceeds the response size budget. Split independent chains into separate cases.",
    );
  return { preview, lab, report, reports, calibrationId, reportHashes };
}

function previewDigest(document: CaseDocument, policy: Model): string {
  return createHash("sha256")
    .update(
      canonical({
        document,
        policy,
        calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
      }),
    )
    .digest("hex");
}

export function previewCase(
  document: CaseDocument,
  policy: Model,
): CasePreview {
  return evaluate(document, policy).preview;
}

function jiraReviewMarker(issue: JiraIssue): string | undefined {
  const value = issue.properties?.["asfound-case-review"];
  if (value && typeof value === "object" && "marker" in value &&
      typeof value.marker === "string" && /^[0-9a-f-]{36}$/.test(value.marker))
    return value.marker;
}

export type CaseReviewDecision = "current" | "stale" | "unavailable" | "native-refusal";

export async function caseReviewDecision(
  store: Pick<Database, "getCaseReviewTarget" | "getImportedCase"> &
    Partial<Pick<Database, "hasUnresolvedCaseReview">>,
  site: string,
  issueId: string,
  readIssue: () => Promise<JiraIssue>,
  hasNativeHold?: (issue: JiraIssue) => boolean,
): Promise<CaseReviewDecision | undefined> {
  try {
    let target: Awaited<ReturnType<Database["getCaseReviewTarget"]>>;
    try {
      target = await store.getCaseReviewTarget(site, issueId);
    } catch {
      // The exact receipt and saved history can identify the transitioning
      // review without the index query. Unknown items use the ordinary gate.
      if (await store.hasUnresolvedCaseReview?.(site, issueId)) return "unavailable";
      target = "pending";
    }
    if (!target) return undefined;
    if (target === "unavailable") return "unavailable";
    if (target === "unindexed" && await store.hasUnresolvedCaseReview?.(site, issueId))
      return "unavailable";
    if (target === "pending" || target === "unindexed") {
      // Mutable Jira fields can narrow the scope of a refusal. They cannot
      // turn a search result into an acknowledged Jira identity.
      const issue = await readIssue();
      if (issue.id !== issueId) return "unavailable";
      const marker = jiraReviewMarker(issue);
      if (marker && await store.hasUnresolvedCaseReview?.(site, issueId, { marker }))
        return "unavailable";
      const ref = caseReviewDescription(issue);
      if (!ref?.revision || !ref.reportHash) return undefined;
      if (!store.hasUnresolvedCaseReview || await store.hasUnresolvedCaseReview(
        site, issueId, { ...ref, revision: ref.revision, reportHash: ref.reportHash },
      )) return "unavailable";
      return undefined;
    }
    if (hasNativeHold) {
      const issue = await readIssue();
      if (issue.id !== issueId || hasNativeHold(issue)) return "native-refusal";
    }

    const { projectId, caseId, claimLabel } = target;
    const saved = await store.getImportedCase(site, projectId, caseId);
    if (!saved) return "unavailable";
    const matches = saved.reviews.filter((review) => review?.issueId === issueId);
    if (matches.length !== 1) return "unavailable";
    const [review] = matches;
    if (
      review.label !== claimLabel ||
      typeof review.revision !== "string" || !review.revision ||
      typeof review.calibrationId !== "string" || !review.calibrationId ||
      typeof review.reportHash !== "string" || !/^[a-f0-9]{64}$/.test(review.reportHash)
    ) return "unavailable";

    const document = parseCase(saved.json);
    if (document.caseId !== caseId) return "unavailable";
    const hash = evaluate(document, saved.policy).reportHashes.get(review.calibrationId);
    if (!hash) return "unavailable";

    const confirmed = await store.getImportedCase(site, projectId, caseId);
    if (!confirmed || confirmed.revision !== saved.revision ||
        confirmed.storageJson !== saved.storageJson || confirmed.policy !== saved.policy)
      return "unavailable";
    return review.revision === saved.revision && review.reportHash === hash ? "current" : "stale";
  } catch {
    return "unavailable";
  }
}

/**
 * Evaluates a saved imported case read-only for Rovo/MCP parity without
 * asserting release or hold authority.
 */
export function evaluateImportedCase(
  document: CaseDocument,
  policy: Model,
  calibrationId?: string,
) {
  const evaluated = evaluate(document, policy, calibrationId);
  return {
    lab: evaluated.lab,
    report: evaluated.report,
    reports: evaluated.reports,
    calibrationId: evaluated.calibrationId,
    failedCalibrationIds: [...evaluated.reportHashes.keys()],
  };
}

/**
 * Extracts the imported caseId and calibrationId from a Jira
 * asfound-case-review issue description, returning undefined if absent.
 */
export function extractCaseReviewRef(
  issue: Pick<JiraIssue, "fields">,
): { caseId: string; calibrationId: string; revision?: string; reportHash?: string } | undefined {
  if (!Array.isArray(issue.fields.labels) || !issue.fields.labels.includes("asfound-case-review"))
    return undefined;
  return caseReviewDescription(issue);
}

function caseReviewDescription(issue: Pick<JiraIssue, "fields">) {
  const description = issue.fields.description as AdfNode | undefined;
  const lines = Array.isArray(description?.content)
    ? description.content.flatMap((node) =>
        node?.type === "paragraph" &&
        Array.isArray(node.content) &&
        node.content.every((part) => part?.type === "text" && typeof part.text === "string")
          ? [node.content.map(({ text }) => text).join("")]
          : [],
      )
    : [];
  const fieldLine = (prefix: string) => {
    const match = lines.find((line) => line.startsWith(prefix));
    return match ? match.slice(prefix.length).trim() : undefined;
  };
  const caseId = fieldLine("Imported case: ");
  const calibrationId = fieldLine("Failed calibration: ");
  if (!caseId || !calibrationId) return undefined;
  return {
    caseId,
    calibrationId,
    revision: fieldLine("Case revision: "),
    reportHash: fieldLine("Assessment evidence: "),
  };
}

function resendSettleRemaining(review: Pick<CaseReview, "jiraSentAt">, now = Date.now()): number {
  const sentAt = review.jiraSentAt ? Date.parse(review.jiraSentAt) : Number.NaN;
  if (!Number.isFinite(sentAt)) return CASE_REVIEW_RESEND_SETTLE_MS;
  return Math.max(0, Math.min(sentAt, now) + CASE_REVIEW_RESEND_SETTLE_MS - now);
}

const resendWaitMessage = (remaining: number) =>
  `Jira has yet to confirm this review. Check again in ${Math.max(1, Math.ceil(remaining / 1000))} s before resending it.`;

function viewCase(
  evaluated: ReturnType<typeof evaluate>,
  revision: string,
  reviews: CaseReview[] = [],
): CaseView {
  const { preview, lab, report, calibrationId } = evaluated;
  const visibleReviews = reviews.filter(({ jiraCreation }) => jiraCreation !== "prepared");
  return {
    ...preview,
    lab,
    revision,
    ...(report ? { report, calibrationId } : {}),
    ...(visibleReviews.length ? {
      reviews: visibleReviews.reverse().map(({
        revision: reviewed, calibrationId, reportHash, issueId, jiraStale, jiraReceipt, jiraMarker,
        jiraCreation, jiraIdentityUnverified, jiraResendReady, jiraSuperseded, jiraSentAt,
      }) => {
        const stale = reviewed !== revision || evaluated.reportHashes.get(calibrationId) !== reportHash;
        const retained = jiraSuperseded === true;
        return {
          revision: reviewed, calibrationId, reportHash,
          state: stale ? "stale" : issueId && jiraReceipt ? "current" : "pending",
          hasIssue: !!issueId,
          ...(!stale && issueId && !jiraReceipt && !retained &&
            (jiraMarker || (jiraCreation === undefined && jiraIdentityUnverified === undefined))
            ? { canConfirm: true as const } : {}),
          ...(!stale && !issueId && !jiraReceipt && !retained &&
            jiraCreation === "sending" && jiraResendReady === true && jiraMarker &&
            resendSettleRemaining({ jiraSentAt }) === 0
            ? { canResend: true as const } : {}),
          ...(retained ? { retained: true as const } : {}),
          jiraStalePending: stale && !jiraStale,
        };
      }),
    } : {}),
  };
}

function compareCases(
  before: LookBackReport,
  after: LookBackReport,
  calibrationId: string,
): CaseComparison {
  const saved = new Map(before.results.map((row) => [row.measurementId, row]));
  const proposed = new Map(after.results.map((row) => [row.measurementId, row]));
  const failures = (report: LookBackReport) => report.results
    .filter(({ overall }) => overall === "now fails")
    .map(({ measurementId }) => measurementId).sort();
  const side = (row: MeasurementResult, policy: Model): CaseArithmetic => {
    const model = row.models[policy];
    const range = ([low, high]: [number | string, number | string]) =>
      low === high ? String(low) : `${low} to ${high}`;
    const corrected = model.arithmetic === "approximate" ? model.corrected : [
      decimalSumText(row.value, -model.bias[1]),
      decimalSumText(row.value, -model.bias[0]),
    ] as const;
    return {
      instrumentId: row.instrumentId, paths: row.paths,
      reading: row.value, unit: row.unit, lot: row.lot, customer: row.customer, shipped: row.shipped,
      at: row.at, bias: range(model.bias), corrected: range([...corrected]),
      uncertainty: range(model.U), coverage: range(model.interval),
      limits: range([row.lower, row.upper]),
      rule: row.decisionRule.kind === "simple" ? "Simple" : `Guard band ${row.decisionRule.guardBand} ${row.unit}`,
      verdict: model.verdict, overall: row.overall,
    };
  };
  return {
    calibrationId,
    savedFailures: failures(before),
    proposedFailures: failures(after),
    savedCustomers: before.customers,
    proposedCustomers: after.customers,
    measurements: [...new Set([...saved.keys(), ...proposed.keys()])].sort()
      .flatMap((id) => {
        const left = saved.get(id);
        const right = proposed.get(id);
        return isDeepStrictEqual(left, right) ? [] : [{
          id,
          ...(left ? { saved: side(left, before.policy) } : {}),
          ...(right ? { proposed: side(right, after.policy) } : {}),
        }];
      }),
  };
}

function checkedResponse<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value)) + 256 > MAX_CASE_RESPONSE_BYTES)
    throw appError(APP_ERROR_CODE, "The comparison or case review history exceeds the response size budget. Split independent chains into separate cases.");
  return value;
}

function amend(document: CaseDocument, input: unknown): CaseDocument {
  const instruments = new Map(
    document.instruments.map(({ id, unit }) => [id, unit]),
  );
  const measurements = new Map(
    document.measurements.map((row) => [row.id, row]),
  );
  const amended = new Set<string>();
  const recordIds = new Set(
    [
      document.instruments,
      document.calibrations,
      document.lots,
      document.evidence,
    ].flatMap((records) => records.map(({ id }) => id)),
  );
  rows(input, "rows", 1, MAX_MEASUREMENTS, (input, path) => {
    const row = field(path, () =>
      parseObject(input, ["id", "instrumentId", "at", "value", "lot"]),
    );
    const id = field(`${path}.id`, () => parseRecordId(row.id, "id"));
    if (amended.has(id))
      throw appError(APP_ERROR_CODE, `${path}.id: duplicate measurement id ${id}`);
    if (recordIds.has(id))
      throw appError(APP_ERROR_CODE, `${path}.id: id ${id} belongs to another case record`);
    amended.add(id);
    const instrumentId = field(`${path}.instrumentId`, () =>
      parseRecordId(row.instrumentId, "instrumentId"),
    );
    const lot = field(`${path}.lot`, () => parseRecordId(row.lot, "lot"));
    const unit = instruments.get(instrumentId);
    if (unit === undefined)
      throw appError(APP_ERROR_CODE,
        `${path}.instrumentId: unknown instrument ${instrumentId}`,
      );
    const previous = measurements.get(id);
    if (
      previous &&
      (previous.lot !== lot || previous.instrumentId !== instrumentId)
    )
      throw appError(APP_ERROR_CODE,
        `${path}: measurement ${id} cannot move to another lot or instrument`,
      );
    measurements.set(id, {
      id,
      instrumentId,
      lot,
      unit,
      at: timestamp(row.at, `${path}.at`),
      value: metrology(row.value, `${path}.value`),
    });
  });
  return parseDocument({
    ...document,
    measurements: [...measurements.values()],
  });
}

interface CaseDependencies {
  readDb: Pick<
    Database,
    "getSettingsSnapshot" | "listImportedCases" | "getImportedCase"
  > & Partial<Pick<Database, "getCaseReviewTarget">>;
  db: Pick<
    Database,
    "getImportedCase" | "insertImportedCase" | "updateImportedCase"
  > & Partial<Pick<Database, "writeCaseReviewClaim" | "bindCaseReview" | "clearCaseReviewClaim" | "getVerifiedCaseReviewIssue" | "rememberUnverifiedCaseReview" | "hasNativeLot">>;
  user: Pick<Jira, "requirePermission">;
  reviewJira: Pick<Jira, "caseLabUrl" | "createCaseReview" | "findCaseReview" | "issue" | "addLabel">;
  labPath(projectKey: string): string;
  appContext(): InstallationContext;
}

export function createCaseHandlers({
  readDb,
  db,
  user,
  reviewJira,
  labPath,
  appContext,
}: CaseDependencies) {
  const names = [
    "listCases",
    "previewCase",
    "importCase",
    "openCase",
    "previewCaseAmendment",
    "amendCaseMeasurements",
    "createCaseReview",
    "checkCaseReview",
    "resendCaseReview",
    "openCaseReview",
    "syncStaleCaseReview",
  ] as const;
  const fields: Record<(typeof names)[number], string[]> = {
    listCases: ["cursor"],
    previewCase: ["json"],
    importCase: ["json", "digest"],
    openCase: ["caseId", "calibrationId"],
    previewCaseAmendment: ["caseId", "calibrationId", "revision", "rows"],
    amendCaseMeasurements: ["caseId", "calibrationId", "revision", "rows", "digest"],
    createCaseReview: ["caseId", "calibrationId", "revision", "reportHash", "acknowledged"],
    checkCaseReview: ["caseId", "calibrationId", "revision", "reportHash", "confirmIssueKey"],
    resendCaseReview: ["caseId", "calibrationId", "revision", "reportHash"],
    openCaseReview: ["caseId", "calibrationId", "revision", "reportHash", "retained"],
    syncStaleCaseReview: ["caseId", "calibrationId", "revision", "reviewRevision", "reportHash"],
  };
  return Object.fromEntries(
    names.map((name) => [
      name,
      async ({ context, payload }: Request<unknown>) => {
        const startedAt = Date.now();
        try {
          const site = trustedSite(context, readAppContext(appContext));
          const projectId = context.extension?.project?.id;
          const settings = (await readDb.getSettingsSnapshot(site))?.settings;
          if (!settings) throw appError(APP_ERROR_CODE, SETUP_REQUIRED);
          if (
            projectId !== settings.projectId ||
            typeof context.accountId !== "string" ||
            !context.accountId.trim()
          )
            throw appError(APP_ERROR_CODE, "Open the lab in its configured software space.");
          const verifySpace = async () => {
            const current = await readDb.getSettingsSnapshot(site);
            if (!current || current.settings.projectId !== projectId)
              throw appError(APP_ERROR_CODE,
                "The configured software space changed. Reload the page.",
              );
            return current;
          };
          const viewSavedCase = async (
            evaluated: ReturnType<typeof evaluate>,
            saved: { revision: string; reviews: CaseReview[] },
          ) => {
            const reviews = await Promise.all(saved.reviews.map(async (review, index): Promise<CaseReview> => {
              if (review.revision !== saved.revision || !review.issueId || !review.jiraReceipt ||
                  !readDb.getCaseReviewTarget) return review;
              if (saved.reviews.some((entry, other) => other !== index && entry.issueId === review.issueId))
                return { ...review, jiraReceipt: undefined, jiraMarker: undefined };
              try {
                const target = await readDb.getCaseReviewTarget(site, review.issueId);
                if (target && typeof target !== "string" && target.projectId === projectId &&
                    target.caseId === evaluated.preview.caseId && target.claimLabel === review.label)
                  return review;
              } catch {
                // Show the saved reference as pending until SQL can confirm it.
              }
              return { ...review, jiraReceipt: undefined, jiraMarker: undefined };
            }));
            return checkedResponse(viewCase(evaluated, saved.revision, reviews));
          };
          const write =
            name === "importCase" || name === "amendCaseMeasurements" ||
            name === "createCaseReview" || name === "checkCaseReview" ||
            name === "resendCaseReview" || name === "syncStaleCaseReview";
          await user.requirePermission(projectId, "BROWSE_PROJECTS");
          if (write) await user.requirePermission(projectId, "EDIT_ISSUES");
          const input = field("request", () =>
            parseObject(payload, fields[name]),
          );
          if (name === "listCases") {
            const cursor = input.cursor === undefined
              ? undefined
              : field("cursor", () => {
                  const parsed = parseObject(input.cursor, ["caseId", "caseKey"]);
                  const caseId = parseRecordId(parsed.caseId, "caseId");
                  const caseKey = createHash("sha256").update(caseId).digest("hex");
                  if (parsed.caseKey !== caseKey) throw appError(APP_ERROR_CODE, "Invalid caseKey");
                  return { caseId, caseKey };
                });
            const page = await readDb.listImportedCases(site, projectId, cursor);
            await verifySpace();
            return {
              ok: true as const,
              value: page,
            };
          }
          if (name === "previewCase" || name === "importCase") {
            const document = parseCase(input.json);
            const sourceDigest = createHash("sha256")
              .update(canonical(document))
              .digest("hex");
            const existing = await readDb.getImportedCase(
              site,
              projectId,
              document.caseId,
            );
            const {
              settings: { policy },
              json: settingsJson,
            } = await verifySpace();
            const sameSource = existing?.sourceDigest === sourceDigest;
            if (name === "previewCase") {
              const prior = existing ? parseCase(existing.json) : undefined;
              if (!prior || !existing)
                return { ok: true as const, value: previewCase(document, policy) };
              if (sameSource)
                return {
                  ok: true as const,
                  value: { ...previewCase(prior, existing.policy), existingCase: "same-source" as const },
                };
              const sharedFailure = prior.calibrations.find(({ id, result }) =>
                result === "fail" && document.calibrations.some(
                  (entry) => entry.id === id && entry.result === "fail",
                ),
              );
              const proposed = evaluate(document, existing.policy, sharedFailure?.id);
              const before = sharedFailure
                ? evaluate(prior, existing.policy, sharedFailure.id).report
                : undefined;
              return {
                ok: true as const,
                value: checkedResponse({
                  ...proposed.preview,
                  existingCase: "different-source" as const,
                  ...(before && proposed.report && sharedFailure ? {
                    comparison: compareCases(before, proposed.report, sharedFailure.id),
                  } : {}),
                }),
              };
            }
            if (existing) {
              if (!sameSource)
                throw appError(APP_ERROR_CODE,
                  `Case ${document.caseId} already exists with different content. Use a new case ID for a separate case.`,
                );
              const saved = evaluate(parseCase(existing.json), existing.policy);
              if (
                input.digest !== previewDigest(document, existing.policy) &&
                input.digest !== saved.preview.digest
              )
                throw appError(APP_ERROR_CODE,
                  "The case file, saved policy, or calculation semantics changed. Preview the current file before importing.",
                );
              return {
                ok: true as const,
                value: {
                  ...await viewSavedCase(saved, existing),
                  existingCase: "same-source" as const,
                },
              };
            }
            const evaluated = evaluate(document, policy);
            if (input.digest !== evaluated.preview.digest)
              throw appError(APP_ERROR_CODE,
                "The case file, saved policy, or calculation semantics changed. Preview the current file before importing.",
              );
            const revision = randomUUID();
            await db.insertImportedCase(
              site,
              projectId,
              document,
              policy,
              sourceDigest,
              revision,
              settingsJson,
            );
            const saved = await db.getImportedCase(
              site,
              projectId,
              document.caseId,
            );
            const current = await verifySpace();
            if (!saved) {
              if (current.json !== settingsJson)
                throw appError(APP_ERROR_CODE,
                  "The lab settings or saved policy changed. Preview again.",
                );
              throw appError(APP_ERROR_CODE,
                "SQL did not confirm the import. Reload imported cases and retry.",
              );
            }
            if (saved.sourceDigest !== sourceDigest)
              throw appError(APP_ERROR_CODE,
                `Case ${document.caseId} already exists with different content. Use a new case ID for a separate case.`,
              );
            return {
              ok: true as const,
              value:
                saved.revision === revision
                  ? viewCase(evaluated, revision)
                  : {
                      ...await viewSavedCase(evaluate(parseCase(saved.json), saved.policy), saved),
                      existingCase: "same-source" as const,
                    },
            };
          }
          const caseId = parseRecordId(input.caseId, "caseId");
          const calibrationId =
            input.calibrationId === undefined
              ? undefined
              : parseRecordId(input.calibrationId, "calibrationId");
          const saved = await readDb.getImportedCase(site, projectId, caseId);
          const { json: settingsJson, settings: { issueTypeId } } = await verifySpace();
          if (!saved)
            throw appError(APP_ERROR_CODE,
              `Imported case ${caseId} was not found in this space.`,
            );
          const document = parseCase(saved.json);
          if (name === "openCase")
            return {
              ok: true as const,
              value: await viewSavedCase(evaluate(document, saved.policy, calibrationId), saved),
            };
          if (name === "openCaseReview") {
            if (input.retained !== undefined && input.retained !== true)
              throw appError(APP_ERROR_CODE, "The Jira review request is invalid.");
            const matching = saved.reviews.filter((entry) =>
              entry.revision === input.revision && entry.calibrationId === calibrationId &&
              entry.reportHash === input.reportHash);
            const review = input.retained === true
              ? matching.find((entry) => entry.jiraSuperseded === true && entry.issueId)
              : matching.find((entry) => !entry.jiraSuperseded && entry.issueId) ??
                matching.find((entry) => entry.issueId);
            if (!review?.issueId) throw appError(APP_ERROR_CODE, "This Jira review is unavailable.");
            let issue: JiraIssue;
            try {
              issue = await reviewJira.issue(review.issueId);
            } catch (error: unknown) {
              if (error instanceof JiraError && error.status === 404)
                throw new EvidenceUnavailable(error);
              if (error instanceof JiraError && error.status === 429) throw error;
              throw appError(APP_ERROR_CODE, CASE_REVIEW_ISSUE_UNREADABLE);
            }
            const issueProject = issue?.fields?.project?.id;
            if (issue?.id !== review.issueId || typeof issueProject !== "string")
              throw appError(APP_ERROR_CODE, CASE_REVIEW_ISSUE_UNREADABLE);
            if (issueProject !== projectId)
              throw appError(APP_ERROR_CODE, CASE_REVIEW_ISSUE_MOVED);
            await verifySpace();
            return { ok: true as const, value: issue.key };
          }
          if (input.revision !== saved.revision)
            throw appError(APP_ERROR_CODE,
              "The case changed. Open the saved case again before continuing.",
            );
          const replace = async (
            previous: typeof saved,
            next: CaseDocument,
            revision: string,
            reviews: CaseReview[],
          ) => {
            if (!await db.updateImportedCase(site, projectId, next, previous, revision, settingsJson, reviews))
              throw appError(APP_ERROR_CODE, "The case or configured space changed. Open the saved case again before continuing.");
          };
          const refreshSaved = async () => {
            const current = await readDb.getImportedCase(site, projectId, caseId);
            if (!current) throw appError(APP_ERROR_CODE, "The imported case is unavailable.");
            await verifySpace();
            return current;
          };
          const markResendReady = async (label: string) => {
            const latest = await refreshSaved();
            if (latest.revision !== saved.revision)
              throw appError(APP_ERROR_CODE, "The case changed. Open the saved case again before continuing.");
            const current = latest.reviews.find((entry) => entry.label === label);
            if (!current || current.jiraCreation !== "sending" || current.issueId ||
                current.jiraReceipt || current.jiraSuperseded)
              throw appError(APP_ERROR_CODE, "The saved Jira review claim changed. Reload the case before continuing.");
            const now = Date.now();
            const existingSentAt = current.jiraSentAt;
            const parsedSentAt = existingSentAt ? Date.parse(existingSentAt) : Number.NaN;
            const sentAt = existingSentAt && Number.isFinite(parsedSentAt) && parsedSentAt <= now
              ? existingSentAt
              : new Date(now).toISOString();
            const remaining = resendSettleRemaining({ jiraSentAt: sentAt }, now);
            if (remaining > 0) {
              if (sentAt !== current.jiraSentAt) {
                const reviews = latest.reviews.map((entry) =>
                  entry.label === label ? { ...entry, jiraSentAt: sentAt } : entry);
                try {
                  await replace(latest, parseCase(latest.json), latest.revision, reviews);
                } catch (error: unknown) {
                  const again = await refreshSaved();
                  if (!again.reviews.some((entry) => entry.label === label && entry.jiraSentAt === sentAt))
                    throw error;
                }
              }
              throw appError(APP_ERROR_CODE, resendWaitMessage(remaining));
            }
            if (!current.jiraResendReady) {
              const reviews = latest.reviews.map((entry) =>
                entry.label === label ? { ...entry, jiraResendReady: true as const } : entry);
              try {
                await replace(latest, parseCase(latest.json), latest.revision, reviews);
              } catch (error: unknown) {
                const again = await refreshSaved();
                if (!again.reviews.some((entry) => entry.label === label &&
                    entry.jiraResendReady === true && entry.jiraCreation === "sending")) throw error;
              }
            }
            return refreshSaved();
          };
          const recoverReviewIssue = async (
            review: CaseReview,
            confirming = false,
            prefetched?: Pick<JiraIssue, "id">,
          ) => {
            if (!db.getVerifiedCaseReviewIssue)
              throw appError(APP_ERROR_CODE, "Jira review identity storage is unavailable.");
            const acknowledged = await db.getVerifiedCaseReviewIssue(site, projectId, caseId, review.label) ??
              (review.jiraReceipt ? review.issueId : undefined);
            if (acknowledged) {
              if (!db.writeCaseReviewClaim || !db.bindCaseReview)
                throw appError(APP_ERROR_CODE, "Jira review identity storage is unavailable.");
              await db.writeCaseReviewClaim(site, projectId, caseId, review.label);
              await db.bindCaseReview(site, projectId, caseId, review.label, acknowledged);
              return readEvidenceIssue(reviewJira, projectId, acknowledged);
            }
            // Search can restore a provisional reference. Closure requires a
            // create acknowledgement or an explicit association in Lab.
            const candidate = prefetched ?? (confirming && review.issueId
              ? { id: review.issueId }
              : await reviewJira.findCaseReview(projectId, review.label));
            if (!candidate) throw appError(APP_ERROR_CODE, "Jira has yet to confirm this review. Check again if the work item appears.");
            if (typeof candidate.id !== "string" || !/^\d+$/.test(candidate.id))
              throw appError(APP_ERROR_CODE, "The Jira review claim could not be verified.");
            const issue = await readEvidenceIssue(reviewJira, projectId, candidate.id);
            const ref = caseReviewDescription(issue);
            const matches = review.jiraMarker
              ? jiraReviewMarker(issue) === review.jiraMarker
              : ref?.caseId === caseId && ref.calibrationId === review.calibrationId &&
                ref.revision === review.revision && ref.reportHash === review.reportHash;
            const labelled = Array.isArray(issue.fields.labels) &&
              issue.fields.labels.includes("asfound-case-review") &&
              issue.fields.labels.includes(review.label);
            if (!matches || ((!confirming || !review.jiraMarker) && !labelled))
              throw appError(APP_ERROR_CODE, "The Jira work item does not match the saved review evidence.");
            return issue;
          };
          const confirmReview = async (label: string, issueId: string, current: typeof saved) => {
            const claim = current.reviews.find((entry) => entry.label === label);
            if (!claim || !db.getVerifiedCaseReviewIssue)
              throw appError(APP_ERROR_CODE, "The saved Jira review claim changed. Reload the case before continuing.");
            const verified = await db.getVerifiedCaseReviewIssue(site, projectId, caseId, label);
            if ((verified !== undefined && verified !== issueId) ||
              (!verified && claim.issueId && claim.issueId !== issueId))
              throw appError(APP_ERROR_CODE, "The Jira review identity could not be verified.");
            if (claim.issueId === issueId && (!verified || claim.jiraReceipt)) return current;
            if (!verified) {
              if (!db.rememberUnverifiedCaseReview)
                throw appError(APP_ERROR_CODE, "Jira review identity storage is unavailable.");
              await db.rememberUnverifiedCaseReview(site, projectId, caseId, label, issueId);
            }
            const reviews = current.reviews.map((entry) => {
              if (entry.label !== label) {
                if (claim.jiraSuperseded !== true || entry.jiraSuperseded || entry.jiraReceipt ||
                    entry.revision !== claim.revision || entry.calibrationId !== claim.calibrationId ||
                    entry.reportHash !== claim.reportHash) return entry;
                const { jiraResendReady: _resendReady, jiraSendOwner: _sendOwner, ...rest } = entry;
                return { ...rest, jiraSuperseded: true as const };
              }
              const {
                jiraIdentityUnverified: _unverified, jiraCreation: _creation,
                jiraSendOwner: _owner, jiraResendReady: _ready, jiraSentAt: _sentAt,
                jiraSuperseded: _superseded, ...previous
              } = entry;
              return {
                ...previous, issueId,
                ...(verified ? { jiraReceipt: true as const } : { jiraIdentityUnverified: true as const }),
                ...(entry.issueId === issueId ? {} : { jiraStale: undefined }),
              };
            });
            try {
              await replace(current, parseCase(current.json), current.revision, reviews);
            } catch (error: unknown) {
              // An amendment may already have saved this reference. The SQL
              // receipt still authorizes it if the optional provenance update
              // loses its acknowledgement or races another case write.
              if (!verified || claim.issueId !== issueId) throw error;
              const latest = await refreshSaved();
              if (!latest.reviews.some((entry) => entry.label === label && entry.issueId === issueId)) throw error;
              return latest;
            }
            return refreshSaved();
          };
          const discoverRetainedOriginal = async () => {
            const latest = await refreshSaved();
            const candidates = latest.reviews.filter((entry) =>
              entry.jiraSuperseded === true && !entry.issueId && entry.jiraReceipt !== true &&
              typeof entry.label === "string" && typeof entry.jiraMarker === "string");
            if (!candidates.length) return latest;
            const found: { label: string; issue: JiraIssue }[] = [];
            for (const entry of candidates) {
              const candidate = await reviewJira.findCaseReview(projectId, entry.label);
              if (!candidate) continue;
              const issue = await recoverReviewIssue(entry, false, candidate);
              found.push({ label: entry.label, issue });
            }
            if (!found.length) return latest;
            const attach = (current: typeof latest) => current.reviews.map((entry) => {
              const match = found.find(({ label }) => label === entry.label);
              return match && !entry.issueId ? { ...entry, issueId: match.issue.id } : entry;
            });
            try {
              await replace(latest, parseCase(latest.json), latest.revision, attach(latest));
            } catch (error: unknown) {
              const current = await refreshSaved();
              const missing = found.some(({ label, issue }) =>
                !current.reviews.some((entry) => entry.label === label && entry.issueId === issue.id));
              if (missing) {
                await replace(current, parseCase(current.json), current.revision, attach(current));
              }
            }
            return refreshSaved();
          };
          const syncStale = async (review: CaseReview, current: typeof saved) => {
            if (review.jiraCreation === "prepared") return;
            const acknowledged = await db.getVerifiedCaseReviewIssue?.(site, projectId, caseId, review.label);
            const issue = !review.issueId || (acknowledged && !review.jiraReceipt)
              ? await recoverReviewIssue(review)
              : await readEvidenceIssue(reviewJira, projectId, review.issueId);
            await user.requirePermission(projectId, "EDIT_ISSUES", issue.id);
            await verifySpace();
            current = await confirmReview(review.label, issue.id, current);
            if (!issue.fields.labels.includes(CASE_REVIEW_STALE_LABEL))
              await reviewJira.addLabel(issue.id, CASE_REVIEW_STALE_LABEL);
            if (current.reviews.find((entry) => entry.label === review.label)?.jiraStale) return;
            await replace(
              current, parseCase(current.json), current.revision,
              current.reviews.map((entry) => entry.label === review.label ? { ...entry, jiraStale: true } : entry),
            );
          };
          if (name === "syncStaleCaseReview") {
            const review = saved.reviews.find((entry) =>
              !entry.jiraSuperseded &&
              entry.revision === input.reviewRevision && entry.calibrationId === calibrationId &&
              entry.reportHash === input.reportHash);
            if (!review || (review.revision === saved.revision &&
                evaluate(document, saved.policy, calibrationId).report?.hash === review.reportHash))
              throw appError(APP_ERROR_CODE, "Choose a stale Jira review to sync.");
            await syncStale(review, saved);
            const current = await refreshSaved();
            return { ok: true as const, value: await viewSavedCase(
              evaluate(parseCase(current.json), current.policy, calibrationId), current,
            ) };
          }
          if (name === "createCaseReview" || name === "checkCaseReview" || name === "resendCaseReview") {
            if (name === "createCaseReview" && input.acknowledged !== true)
              throw appError(APP_ERROR_CODE, "Acknowledge this saved evidence before creating a Jira review.");
            if (!calibrationId) throw appError(APP_ERROR_CODE, "Select the failed calibration to review.");
            const evaluated = evaluate(document, saved.policy, calibrationId);
            const { report } = evaluated;
            if (!report || input.reportHash !== report.hash)
              throw appError(APP_ERROR_CODE, "The reviewed evidence changed. Reload the case before acknowledging it.");
            if (name === "createCaseReview" || name === "resendCaseReview")
              await user.requirePermission(projectId, "CREATE_ISSUES");
            const evidenceReviews = saved.reviews.filter((entry) =>
              entry.revision === saved.revision && entry.calibrationId === calibrationId &&
              entry.reportHash === report.hash);
            let claim = evidenceReviews.filter((entry) => !entry.jiraSuperseded).at(-1);
            const confirmKey = input.confirmIssueKey === undefined
              ? undefined : parseText(input.confirmIssueKey, "Jira review key", 128);
            if (confirmKey) {
              for (const candidate of evidenceReviews) {
                if (!candidate.issueId) continue;
                try {
                  if ((await readEvidenceIssue(reviewJira, projectId, candidate.issueId)).key === confirmKey) {
                    claim = candidate;
                    break;
                  }
                } catch (error: unknown) {
                  // An unreadable saved reference cannot match the displayed key.
                  if (!(error instanceof EvidenceUnavailable)) throw error;
                }
              }
            }
            if (confirmKey && claim?.jiraSuperseded) {
              for (const entry of evidenceReviews) {
                if (entry === claim || entry.jiraSuperseded) continue;
                if (entry.jiraReceipt) throw appError(APP_ERROR_CODE,
                  "Confirm the current Jira review instead. This earlier review attempt stays blocked on closure.");
                if (!entry.issueId) continue;
                let gone = false;
                try {
                  const issue = await reviewJira.issue(entry.issueId);
                  gone = issue.id === entry.issueId &&
                    typeof issue.fields.project?.id === "string" &&
                    issue.fields.project.id !== projectId;
                } catch (error: unknown) {
                  gone = error instanceof JiraError && error.status === 404;
                }
                if (!gone) throw appError(APP_ERROR_CODE,
                  "Confirm the other Jira review instead. This earlier review attempt stays blocked on closure.");
              }
            }
            if (name !== "resendCaseReview" && claim?.issueId && !confirmKey &&
                ((claim.jiraReceipt && name === "createCaseReview") ||
                  (!claim.jiraReceipt &&
                    !await db.getVerifiedCaseReviewIssue?.(site, projectId, caseId, claim.label))))
              return { ok: true as const, value: await viewSavedCase(evaluated, saved) };
            if (confirmKey && (!claim?.issueId ||
                (!claim.jiraMarker && claim.jiraCreation !== undefined)))
              throw appError(APP_ERROR_CODE, "Check the existing Jira review before confirming its key.");
            if (name === "checkCaseReview" && (!claim || claim.jiraCreation === "prepared"))
              throw appError(APP_ERROR_CODE, "This review claim is no longer available. Reload the case before creating a new review.");
            if (name === "checkCaseReview" && !confirmKey) {
              const latest = await discoverRetainedOriginal();
              if ((claim?.issueId || claim?.jiraReceipt) &&
                  latest.reviews.some((entry) => entry.jiraSuperseded === true && entry.issueId)) {
                return { ok: true as const, value: await viewSavedCase(
                  latest.revision === saved.revision ? evaluated
                    : evaluate(parseCase(latest.json), latest.policy, calibrationId),
                  latest,
                ) };
              }
            }
            let issueId: string;
            if (name === "resendCaseReview") {
              if (!claim || claim.issueId || claim.jiraReceipt || claim.jiraCreation !== "sending" ||
                  !claim.jiraMarker || claim.jiraSuperseded)
                throw appError(APP_ERROR_CODE, "Check the Jira review before resending it.");
              if (!claim.jiraResendReady)
                throw appError(APP_ERROR_CODE, "Check the existing Jira review before resending it.");
              const remaining = resendSettleRemaining(claim);
              if (remaining > 0) throw appError(APP_ERROR_CODE, resendWaitMessage(remaining));
              const existing = await reviewJira.findCaseReview(projectId, claim.label);
              if (existing) {
                // A work item appeared before the resend. Recover it instead of posting a duplicate.
                const issue = await recoverReviewIssue(claim, false, existing);
                const current = await confirmReview(claim.label, issue.id, await refreshSaved());
                return { ok: true as const, value: await viewSavedCase(
                  current.revision === saved.revision ? evaluated
                    : evaluate(parseCase(current.json), current.policy, calibrationId),
                  current,
                ) };
              }
              const retainedLabel = claim.label;
              const nextClaim: CaseReview = {
                revision: saved.revision, calibrationId, reportHash: report.hash,
                label: `asfound-case-review-${randomUUID()}`, jiraCreation: "prepared",
                jiraMarker: randomUUID(),
              };
              const reviews = saved.reviews.map((entry): CaseReview => {
                if (entry.label !== retainedLabel) return entry;
                const { jiraResendReady: _ready, jiraSendOwner: _owner, ...retained } = entry;
                return { ...retained, jiraCreation: "sending", jiraSuperseded: true };
              });
              reviews.push(nextClaim);
              try {
                await replace(saved, document, saved.revision, reviews);
              } catch (error: unknown) {
                const current = await refreshSaved();
                if (!current.reviews.some((entry) =>
                    entry.label === nextClaim.label && !entry.jiraSuperseded)) throw error;
              }
              claim = nextClaim;
            }
            if (name !== "resendCaseReview" && claim && claim.jiraCreation !== "prepared") {
              let issue: JiraIssue;
              if (name === "checkCaseReview" && !confirmKey && !claim.issueId &&
                  !claim.jiraReceipt && claim.jiraCreation === "sending") {
                const verified = await db.getVerifiedCaseReviewIssue?.(site, projectId, caseId, claim.label);
                if (verified) {
                  issue = await recoverReviewIssue(claim, false);
                } else {
                  const candidate = await reviewJira.findCaseReview(projectId, claim.label);
                  if (!candidate) {
                    await markResendReady(claim.label);
                    throw appError(APP_ERROR_CODE,
                      "Jira has yet to confirm this review. Check again if the work item appears, or resend it to create a new work item.");
                  }
                  issue = await recoverReviewIssue(claim, false, candidate);
                }
              } else {
                issue = await recoverReviewIssue(claim, !!confirmKey);
              }
              issueId = issue.id;
              if (confirmKey) {
                if (issue.key !== confirmKey || claim.issueId !== issueId)
                  throw appError(APP_ERROR_CODE, "The Jira review changed. Check its key again before confirming.");
                if (!db.bindCaseReview || !db.writeCaseReviewClaim || !db.hasNativeLot ||
                    issue.properties?.asfound !== undefined ||
                    issue.properties?.["asfound-containment"] !== undefined ||
                    issue.fields.labels?.includes("asfound-held") || await db.hasNativeLot(site, issueId))
                  throw appError(APP_ERROR_CODE, "The Jira work item could not be confirmed as an imported review.");
                await user.requirePermission(projectId, "EDIT_ISSUES", issueId);
                const latest = await refreshSaved();
                if (latest.storageJson !== saved.storageJson)
                  throw appError(APP_ERROR_CODE, "The case or Jira review changed. Reload the case before confirming.");
                if (!claim.jiraReceipt) {
                  // Keep the unresolved create origin even after associating a
                  // specific issue. A different original can still surface.
                  const { label, jiraAdopted } = claim;
                  if (!jiraAdopted && claim.jiraMarker)
                    await replace(latest, document, latest.revision, latest.reviews.map((entry) =>
                      entry.label === label ? { ...entry, jiraAdopted: true } : entry));
                  await db.writeCaseReviewClaim(site, projectId, caseId, label);
                  await db.bindCaseReview(site, projectId, caseId, label, issueId);
                }
              }
            } else {
              const href = await reviewJira.caseLabUrl(projectId, labPath);
              const affected = report.results.filter(flagged);
              const body = commentBody([
                `Imported case: ${caseId}`,
                `Case revision: ${saved.revision}`,
                `Failed calibration: ${calibrationId}`,
                `Saved policy: ${report.policy}`,
                `Assessment evidence: ${report.hash}`,
                `Look-back verdicts: ${Object.entries(report.counts).map(([verdict, count]) => `${count} ${verdict}`).join(", ")}.`,
                `Affected lots: ${[...new Set(affected.map(({ lot }) => lot))].join(", ") || "none"}.`,
                `Affected measurements: ${affected.map(({ measurementId }) => measurementId).join(", ") || "none"}.`,
                `Dated evidence IDs: ${document.evidence.map(({ id }) => id).join(", ") || "none"}.`,
                "The requester acknowledged this saved evidence for human review. Review issues carry no release or hold authority.",
              ].join("\n"));
              const description = {
                ...body,
                content: [...body.content, {
                  type: "paragraph",
                  content: [{
                    type: "text", text: "Open Containment Lab",
                    marks: [{ type: "link", attrs: { href } }],
                  }],
                }],
              };
              assertValidEvidenceBody(description);
              if (!claim) {
                claim = {
                  revision: saved.revision, calibrationId, reportHash: report.hash,
                  label: `asfound-case-review-${randomUUID()}`, jiraCreation: "prepared",
                  jiraMarker: randomUUID(),
                };
                const preparedLabel = claim.label;
                const reviews = [...saved.reviews, claim];
                checkedResponse(viewCase(evaluated, saved.revision,
                  [...saved.reviews, { ...claim, jiraCreation: "sending" }]));
                try {
                  await replace(saved, document, saved.revision, reviews);
                } catch (error: unknown) {
                  // If the SQL reply was lost, only this invocation's retained
                  // prepared claim can authorize advancing to the send phase.
                  const current = await refreshSaved();
                  if (!current.reviews.some((entry) => entry.label === preparedLabel)) throw error;
                }
              }
              const claimLabel = claim.label;
              if (!db.writeCaseReviewClaim || !db.clearCaseReviewClaim || !db.bindCaseReview)
                throw appError(APP_ERROR_CODE, "Jira review identity storage is unavailable.");
              const prepared = await refreshSaved();
              if (prepared.revision !== saved.revision ||
                !prepared.reviews.some((entry) => entry.label === claimLabel && entry.jiraCreation === "prepared"))
                throw appError(APP_ERROR_CODE, "The saved Jira review claim changed. Reload the case before continuing.");
              await db.writeCaseReviewClaim(site, projectId, caseId, claimLabel, prepared.storageJson);
              // Only the invocation that moves the claim out of prepared can
              // send the create. Once sending, an interrupted request is uncertain.
              const owner = randomUUID();
              const marker = claim.jiraMarker ?? randomUUID();
              const sending = prepared.reviews.map((entry): CaseReview =>
                entry.label === claimLabel ? {
                  ...entry, jiraCreation: "sending", jiraSendOwner: owner, jiraMarker: marker,
                  jiraSentAt: new Date().toISOString(),
                } : entry);
              checkedResponse(viewCase(evaluated, prepared.revision, sending));
              try {
                await replace(prepared, document, prepared.revision, sending);
              } catch (error: unknown) {
                // This invocation has not called Jira. Only its exact owner
                // token proves that the stored sending attempt can be undone.
                const current = await refreshSaved();
                if (current.reviews.some((entry) => entry.label === claimLabel && entry.jiraSendOwner === owner)) {
                  const reviews = current.reviews.map((entry): CaseReview => {
                    if (entry.label !== claimLabel) return entry;
                    const { jiraSendOwner: _owner, jiraSentAt: _sentAt, ...rest } = entry;
                    return { ...rest, jiraCreation: "prepared" };
                  });
                  await replace(current, parseCase(current.json), current.revision, reviews);
                }
                throw error;
              }
              const discardClaim = async () => {
                for (let attempt = 0; attempt < 3; attempt++) {
                  const current = await readDb.getImportedCase(site, projectId, caseId);
                  if (!current) return;
                  const reviews = current.reviews.filter((entry) => entry.label !== claimLabel || entry.issueId);
                  if (reviews.length === current.reviews.length) return;
                  const { json } = await verifySpace();
                  if (await db.updateImportedCase(
                    site, projectId, parseCase(current.json), current, current.revision, json, reviews,
                  )) return;
                }
                throw appError(APP_ERROR_CODE, "The case kept changing after Jira rejected the review. Reload the case before retrying.");
              };
              try {
                ({ id: issueId } = await reviewJira.createCaseReview(
                  projectId, issueTypeId, `Imported case review: ${caseId}`, description, claimLabel, marker,
                ));
              } catch (error: unknown) {
                if (error instanceof JiraError && [400, 401, 403, 404, 422, 429].includes(error.status)) {
                  await discardClaim();
                  await db.clearCaseReviewClaim(site, claimLabel);
                }
                throw error;
              }
              if (typeof issueId === "string" && /^\d+$/.test(issueId))
                await db.bindCaseReview(site, projectId, caseId, claimLabel, issueId);
            }
            if (typeof issueId !== "string" || !/^\d+$/.test(issueId))
              throw appError(APP_ERROR_CODE, "Jira did not confirm the review work item. Check for the existing review before retrying.");
            const claimLabel = claim.label;
            let current = await confirmReview(claimLabel, issueId, await refreshSaved());
            const confirmed = current.reviews.find((entry) => entry.label === claimLabel);
            if (confirmed && confirmed.revision !== current.revision && !confirmed.jiraStale) {
              await syncStale(confirmed, current);
              current = await refreshSaved();
            }
            return { ok: true as const, value: await viewSavedCase(
              current.revision === saved.revision ? evaluated : evaluate(parseCase(current.json), current.policy, calibrationId),
              current,
            ) };
          }
          const next = amend(document, input.rows);
          const evaluated = evaluate(next, saved.policy, calibrationId);
          if (name === "previewCaseAmendment") {
            const before = evaluate(document, saved.policy, calibrationId).report;
            return {
              ok: true as const,
              value: checkedResponse({
                ...await viewSavedCase(evaluated, saved),
                ...(before && evaluated.report && evaluated.calibrationId ? {
                  comparison: compareCases(before, evaluated.report, evaluated.calibrationId),
                } : {}),
              }),
            };
          }
          if (input.digest !== evaluated.preview.digest)
            throw appError(APP_ERROR_CODE,
              "The amendment or calculation semantics changed. Preview the measurements again before saving.",
            );
          const revision = randomUUID();
          checkedResponse(viewCase(evaluated, revision, saved.reviews));
          await replace(saved, next, revision, saved.reviews);
          let current = saved.reviews.some((entry) => entry.revision === saved.revision)
            ? await refreshSaved()
            : { ...saved, revision };
          for (const { label } of saved.reviews.filter((entry) =>
            !entry.jiraSuperseded && entry.revision === saved.revision)) {
            if (Date.now() - startedAt >= STALE_SYNC_BUDGET_MS) break;
            const review = current.reviews.find((entry) => entry.label === label);
            if (!review || review.jiraStale) continue;
            try {
              await syncStale(review, current);
            } catch (error: unknown) {
              // The new revision already makes the review stale. Retry remains available in Lab.
              if (error instanceof JiraError && error.status === 429) break;
            }
            current = await refreshSaved();
          }
          await verifySpace();
          return {
            ok: true as const,
            value: await viewSavedCase(
              current.revision === revision ? evaluated : evaluate(parseCase(current.json), current.policy, calibrationId),
              current,
            ),
          };
        } catch (error: unknown) {
          const mapped = evidenceError(error);
          return {
            ok: false as const,
            ...(mapped instanceof StoragePendingError
              ? {
                  pending: "storage",
                  ...(mapped.retryAfterSeconds !== undefined
                    ? { retryAfterSeconds: mapped.retryAfterSeconds }
                    : {}),
                }
              : {}),
            error:
              mapped instanceof Error
                ? mapped.message
                : "The case operation failed. Retry the action.",
          };
        }
      },
    ]),
  );
}
