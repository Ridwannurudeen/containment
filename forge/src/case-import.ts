import { createHash, randomUUID } from "node:crypto";
import type { Request } from "@forge/resolver";
import { guardBandFits } from "../../shared/decimal.ts";
import {
  CALCULATION_SEMANTICS_VERSION,
  calibrationComparisonLoad,
  canonical,
  validateCalibrations,
  type Calibration,
  type Instrument,
  type Lab,
  type LookBackReport,
  type Model,
} from "../../shared/engine.ts";
import { convert } from "../../shared/units.ts";
import { reportForCalibration } from "./core.ts";
import { StoragePendingError, type Database } from "./database.ts";
import type { Jira } from "./jira.ts";
import { trustedSite, type InstallationContext } from "./read-auth.ts";
import {
  CASE_MAX_BYTES,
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
import { assertFiniteEvidence } from "./service.ts";

const MAX_INSTRUMENTS = 128;
const MAX_CALIBRATIONS = 256;
const MAX_FAILURES = 16;
const MAX_LOTS = 128;
const MAX_MEASUREMENTS = 500;
const MAX_EVIDENCE = 256;
const MAX_CALCULATION_WORK = 60_000;
const MAX_CASE_RESPONSE_BYTES = 4_500_000;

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
}

function field<T>(path: string, operation: () => T): T {
  try {
    return operation();
  } catch (error: unknown) {
    if (!(error instanceof Error)) throw error;
    throw new Error(`${path}: ${error.message}`);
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
    throw new Error(`${name}: expected an array with ${min} to ${max} rows`);
  return input.map((row, index) => parse(row, `${name}[${index + 1}]`));
}

function timestamp(input: unknown, path: string): string {
  return field(path, () => {
    const utc = new Date(parseTimestamp(input)).toISOString();
    if (utc.length !== 24) throw new Error("UTC year must be within 0000–9999");
    return utc;
  });
}

function metrology(input: unknown, path: string, minimum = -1e12): number {
  const value = field(path, () => parseNumber(input, "number", minimum));
  if (value > 1e12) throw new Error(`${path}: maximum magnitude is 1e12`);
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
    throw new Error("version: expected case format version 1");
  const caseId = field("caseId", () => parseRecordId(value.caseId, "caseId"));
  const title = field("title", () => parseText(value.title, "title"));
  const seen = new Map<string, string>();
  function claim(id: string, path: string) {
    const previous = seen.get(id);
    if (previous !== undefined)
      throw new Error(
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
        throw new Error(`${path}.unit: remove surrounding whitespace`);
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
    if (!instrument) throw new Error(`${path}: unknown instrument ${key}`);
    return instrument;
  }
  function unitFor(input: unknown, instrument: Instrument, path: string) {
    if (input !== instrument.unit)
      throw new Error(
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
          throw new Error(
            `${standardPath}: circular ancestry through ${instrument.id}`,
          );
        if (convert(1, standard.unit, instrument.unit) === undefined)
          throw new Error(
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
        throw new Error(`${path}.validUntil: must be after at`);
      const distinctTime = `${instrument.id}/${at}`;
      if (calibrationTimes.has(distinctTime))
        throw new Error(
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
        throw new Error(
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
        throw new Error(`${path}: circular ancestry through ${parent}`);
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
      throw new Error(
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
          throw new Error(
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
          throw new Error(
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
      if (!recorded) throw new Error(`${path}.lot: unknown lot ${lot}`);
      if (
        !recorded.specifications.some(
          (specification) => specification.instrumentId === instrument.id,
        )
      )
        throw new Error(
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
        throw new Error(`${path}.kind: expected maintenance or deviation`);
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
    throw new Error(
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
        throw new Error(`${path}: duplicate JSON member`);
      }
      current.names.add(name);
      current.member = name;
    }
  }
}

export function parseCase(json: unknown): CaseDocument {
  if (typeof json !== "string") throw new Error("Choose a case JSON file.");
  if (Buffer.byteLength(json) > CASE_MAX_BYTES)
    throw new Error("Case file must be no larger than 256 KiB (UTF-8).");
  const source = json.replace(/^\uFEFF/, "");
  const input: unknown = field("Invalid case JSON", () => JSON.parse(source));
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
    throw new Error(
      `calibrationId: ${requested} is not a failed calibration in this case`,
    );
  let report: LookBackReport | undefined;
  let largestReportBytes = 0;
  let remainingWork = MAX_CALCULATION_WORK;
  const consume = (work: number) => {
    remainingWork -= work;
    if (remainingWork < 0)
      throw new Error(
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
    throw new Error(
      "The saved case report exceeds the response size budget. Split independent chains into separate cases.",
    );
  return { preview, lab, report, calibrationId };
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

function viewCase(
  evaluated: ReturnType<typeof evaluate>,
  revision: string,
): CaseView {
  const { preview, lab, report, calibrationId } = evaluated;
  return {
    ...preview,
    lab,
    revision,
    ...(report ? { report, calibrationId } : {}),
  };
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
      throw new Error(`${path}.id: duplicate measurement id ${id}`);
    if (recordIds.has(id))
      throw new Error(`${path}.id: id ${id} belongs to another case record`);
    amended.add(id);
    const instrumentId = field(`${path}.instrumentId`, () =>
      parseRecordId(row.instrumentId, "instrumentId"),
    );
    const lot = field(`${path}.lot`, () => parseRecordId(row.lot, "lot"));
    const unit = instruments.get(instrumentId);
    if (unit === undefined)
      throw new Error(
        `${path}.instrumentId: unknown instrument ${instrumentId}`,
      );
    const previous = measurements.get(id);
    if (
      previous &&
      (previous.lot !== lot || previous.instrumentId !== instrumentId)
    )
      throw new Error(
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
  >;
  db: Pick<
    Database,
    "getImportedCase" | "insertImportedCase" | "updateImportedCase"
  >;
  user: Pick<Jira, "requirePermission">;
  appContext(): InstallationContext;
}

export function createCaseHandlers({
  readDb,
  db,
  user,
  appContext,
}: CaseDependencies) {
  const names = [
    "listCases",
    "previewCase",
    "importCase",
    "openCase",
    "previewCaseAmendment",
    "amendCaseMeasurements",
  ] as const;
  const fields: Record<(typeof names)[number], string[]> = {
    listCases: ["cursor"],
    previewCase: ["json"],
    importCase: ["json", "digest"],
    openCase: ["caseId", "calibrationId"],
    previewCaseAmendment: ["caseId", "calibrationId", "revision", "rows"],
    amendCaseMeasurements: [
      "caseId",
      "calibrationId",
      "revision",
      "rows",
      "digest",
    ],
  };
  return Object.fromEntries(
    names.map((name) => [
      name,
      async ({ context, payload }: Request<unknown>) => {
        try {
          const site = trustedSite(context, appContext());
          const projectId = context.extension?.project?.id;
          const settings = (await readDb.getSettingsSnapshot(site))?.settings;
          if (!settings)
            throw new Error(
              "Choose a software space and save the lab settings first.",
            );
          if (
            projectId !== settings.projectId ||
            typeof context.accountId !== "string" ||
            !context.accountId.trim()
          )
            throw new Error("Open the lab in its configured software space.");
          const verifySpace = async () => {
            const current = await readDb.getSettingsSnapshot(site);
            if (!current || current.settings.projectId !== projectId)
              throw new Error(
                "The configured software space changed. Reload the page.",
              );
            return current;
          };
          const write =
            name === "importCase" || name === "amendCaseMeasurements";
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
                  if (parsed.caseKey !== caseKey) throw new Error("Invalid caseKey");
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
              const preview =
                existing && sameSource
                  ? previewCase(parseCase(existing.json), existing.policy)
                  : previewCase(document, policy);
              return {
                ok: true as const,
                value: existing
                  ? {
                      ...preview,
                      existingCase: sameSource
                        ? ("same-source" as const)
                        : ("different-source" as const),
                    }
                  : preview,
              };
            }
            if (existing) {
              if (!sameSource)
                throw new Error(
                  `Case ${document.caseId} already exists with different content. Use a new caseId for a separate case.`,
                );
              const saved = evaluate(parseCase(existing.json), existing.policy);
              if (
                input.digest !== previewDigest(document, existing.policy) &&
                input.digest !== saved.preview.digest
              )
                throw new Error(
                  "The case file, saved policy, or calculation semantics changed. Preview the current file before importing.",
                );
              return {
                ok: true as const,
                value: {
                  ...viewCase(saved, existing.revision),
                  existingCase: "same-source" as const,
                },
              };
            }
            const evaluated = evaluate(document, policy);
            if (input.digest !== evaluated.preview.digest)
              throw new Error(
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
                throw new Error(
                  "The lab settings or saved policy changed. Preview again.",
                );
              throw new Error(
                "SQL did not confirm the import. Reload imported cases and retry.",
              );
            }
            if (saved.sourceDigest !== sourceDigest)
              throw new Error(
                `Case ${document.caseId} already exists with different content. Use a new caseId for a separate case.`,
              );
            return {
              ok: true as const,
              value:
                saved.revision === revision
                  ? viewCase(evaluated, revision)
                  : {
                      ...viewCase(
                        evaluate(parseCase(saved.json), saved.policy),
                        saved.revision,
                      ),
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
          const { json: settingsJson } = await verifySpace();
          if (!saved)
            throw new Error(
              `Imported case ${caseId} was not found in this space.`,
            );
          const document = parseCase(saved.json);
          if (name === "openCase")
            return {
              ok: true as const,
              value: viewCase(
                evaluate(document, saved.policy, calibrationId),
                saved.revision,
              ),
            };
          if (input.revision !== saved.revision)
            throw new Error(
              "The case changed. Open the saved case again before amending measurements.",
            );
          const next = amend(document, input.rows);
          const evaluated = evaluate(next, saved.policy, calibrationId);
          if (name === "previewCaseAmendment")
            return {
              ok: true as const,
              value: viewCase(evaluated, saved.revision),
            };
          if (input.digest !== evaluated.preview.digest)
            throw new Error(
              "The amendment or calculation semantics changed. Preview the measurements again before saving.",
            );
          const revision = randomUUID();
          if (
            !(await db.updateImportedCase(
              site,
              projectId,
              next,
              saved.revision,
              revision,
              settingsJson,
            ))
          )
            throw new Error(
              "The case or configured space changed. Open the saved case again before amending measurements.",
            );
          await verifySpace();
          return { ok: true as const, value: viewCase(evaluated, revision) };
        } catch (error: unknown) {
          return {
            ok: false as const,
            ...(error instanceof StoragePendingError
              ? { pending: "storage" }
              : {}),
            error:
              error instanceof Error
                ? error.message
                : "The case operation failed. Retry the action.",
          };
        }
      },
    ]),
  );
}
