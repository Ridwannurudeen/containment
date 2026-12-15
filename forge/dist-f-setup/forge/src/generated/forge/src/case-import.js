import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decimalSumText, guardBandFits } from "../../shared/decimal.js";
import { CALCULATION_SEMANTICS_VERSION, calibrationComparisonLoad, canonical, flagged, validateCalibrations, } from "../../shared/engine.js";
import { convert } from "../../shared/units.js";
import { reportForCalibration } from "./core.js";
import { StoragePendingError } from "./database.js";
import { assertValidEvidenceBody } from "./evidence-comment.js";
import { CASE_REVIEW_STALE_LABEL, JiraError, commentBody } from "./jira.js";
import { readEvidenceIssue, trustedSite } from "./read-auth.js";
import { CASE_MAX_BYTES, parseBoolean, parseCalibration, parseDecisionRule, parseInstrument, parseLimits, parseNumber, parseObject, parseRecordId, parseText, parseTimestamp, } from "./records.js";
import { assertFiniteEvidence } from "./service.js";
const MAX_INSTRUMENTS = 128;
const MAX_CALIBRATIONS = 256;
const MAX_FAILURES = 16;
const MAX_LOTS = 128;
const MAX_MEASUREMENTS = 500;
const MAX_EVIDENCE = 256;
const MAX_CALCULATION_WORK = 60_000;
const MAX_CASE_RESPONSE_BYTES = 4_500_000;
const STALE_SYNC_BUDGET_MS = 10_000;
function field(path, operation) {
    try {
        return operation();
    }
    catch (error) {
        if (!(error instanceof Error))
            throw error;
        throw new Error(`${path}: ${error.message}`);
    }
}
function rows(input, name, min, max, parse) {
    if (!Array.isArray(input) || input.length < min || input.length > max)
        throw new Error(`${name}: expected an array with ${min} to ${max} rows`);
    return input.map((row, index) => parse(row, `${name}[${index + 1}]`));
}
function timestamp(input, path) {
    return field(path, () => {
        const utc = new Date(parseTimestamp(input)).toISOString();
        if (utc.length !== 24)
            throw new Error("UTC year must be within 0000–9999");
        return utc;
    });
}
function metrology(input, path, minimum = -1e12) {
    const value = field(path, () => parseNumber(input, "number", minimum));
    if (value > 1e12)
        throw new Error(`${path}: maximum magnitude is 1e12`);
    return value;
}
function parseDocument(input) {
    const value = field("case", () => parseObject(input, [
        "version",
        "caseId",
        "title",
        "instruments",
        "calibrations",
        "lots",
        "measurements",
        "evidence",
    ]));
    if (value.version !== 1)
        throw new Error("version: expected case format version 1");
    const caseId = field("caseId", () => parseRecordId(value.caseId, "caseId"));
    const title = field("title", () => parseText(value.title, "title"));
    const seen = new Map();
    function claim(id, path) {
        const previous = seen.get(id);
        if (previous !== undefined)
            throw new Error(`${path}.id: duplicate id ${id}; first used at ${previous}.id`);
        seen.set(id, path);
    }
    const instruments = rows(value.instruments, "instruments", 1, MAX_INSTRUMENTS, (row, path) => {
        const instrument = field(path, () => parseInstrument(row));
        for (const key of ["nominal", "resolution"])
            if (instrument[key] !== undefined)
                metrology(instrument[key], `${path}.${key}`);
        if (instrument.unit.trim() !== instrument.unit)
            throw new Error(`${path}.unit: remove surrounding whitespace`);
        claim(instrument.id, path);
        return instrument;
    });
    const byInstrument = new Map(instruments.map((instrument) => [instrument.id, instrument]));
    function instrumentFor(id, path) {
        const key = field(path, () => parseRecordId(id, "instrument id"));
        const instrument = byInstrument.get(key);
        if (!instrument)
            throw new Error(`${path}: unknown instrument ${key}`);
        return instrument;
    }
    function unitFor(input, instrument, path) {
        if (input !== instrument.unit)
            throw new Error(`${path}: expected ${instrument.unit} for ${instrument.id}`);
        return instrument.unit;
    }
    const ancestry = new Map();
    const calibrationTimes = new Set();
    let failures = 0;
    const calibrations = rows(value.calibrations, "calibrations", 0, MAX_CALIBRATIONS, (row, path) => {
        const { unit, ...fields } = field(path, () => parseObject(row, [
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
        ]));
        const instrument = instrumentFor(fields.instrumentId, `${path}.instrumentId`);
        const standardPath = `${path}.standardId`;
        const standard = fields.standardId === undefined
            ? undefined
            : instrumentFor(fields.standardId, standardPath);
        if (standard) {
            if (standard.id === instrument.id)
                throw new Error(`${standardPath}: circular ancestry through ${instrument.id}`);
            if (convert(1, standard.unit, instrument.unit) === undefined)
                throw new Error(`${standardPath}: unit ${standard.unit} does not convert to ${instrument.unit}`);
            const parents = ancestry.get(instrument.id) ?? [];
            parents.push({ parent: standard.id, path: standardPath });
            ancestry.set(instrument.id, parents);
        }
        const at = timestamp(fields.at, `${path}.at`);
        const validUntil = fields.validUntil === undefined
            ? undefined
            : timestamp(fields.validUntil, `${path}.validUntil`);
        if (validUntil !== undefined && validUntil <= at)
            throw new Error(`${path}.validUntil: must be after at`);
        const distinctTime = `${instrument.id}/${at}`;
        if (calibrationTimes.has(distinctTime))
            throw new Error(`${path}.at: duplicate calibration timestamp for ${instrument.id}`);
        calibrationTimes.add(distinctTime);
        for (const key of [
            "asFound",
            "asFoundU",
            "asLeft",
            "asLeftU",
            "k",
            "point",
        ]) {
            if (fields[key] === undefined &&
                ["asLeft", "asLeftU", "point"].includes(key))
                continue;
            const minimum = key === "asFound" || key === "asLeft"
                ? -1e12
                : key === "k" || key === "point"
                    ? 1e-12
                    : 0;
            metrology(fields[key], `${path}.${key}`, minimum);
        }
        const calibration = field(path, () => parseCalibration({ ...fields, at, validUntil }));
        if (calibration.result === "fail" && ++failures > MAX_FAILURES)
            throw new Error(`${path}.result: at most ${MAX_FAILURES} failed calibrations per case`);
        claim(calibration.id, path);
        return {
            ...calibration,
            unit: unitFor(unit, instrument, `${path}.unit`),
        };
    });
    const visiting = new Set();
    const visited = new Set();
    function visit(id) {
        if (visited.has(id))
            return;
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
        if (calibration.link !== "relative" ||
            (!calibration.standardId &&
                byInstrument.get(calibration.instrumentId)?.kind === "standard"))
            return;
        const point = calibrationComparisonLoad(calibrationLab, calibration);
        if (point === undefined || point < 1e-12)
            throw new Error(`calibrations[${index + 1}].point: supply a positive comparison load for this relative link`);
    });
    const lots = rows(value.lots, "lots", 0, MAX_LOTS, (row, path) => {
        const lot = field(path, () => parseObject(row, ["id", "customer", "shipped", "specifications"]));
        const id = field(`${path}.id`, () => parseRecordId(lot.id, "id"));
        claim(id, path);
        const customer = field(`${path}.customer`, () => parseText(lot.customer, "customer"));
        const shipped = field(`${path}.shipped`, () => parseBoolean(lot.shipped, "shipped"));
        const specified = new Set();
        const specifications = rows(lot.specifications, `${path}.specifications`, 1, MAX_INSTRUMENTS, (row, path) => {
            const spec = field(path, () => parseObject(row, [
                "instrumentId",
                "unit",
                "lower",
                "upper",
                "U",
                "k",
                "decisionRule",
            ]));
            const instrument = instrumentFor(spec.instrumentId, `${path}.instrumentId`);
            if (specified.has(instrument.id))
                throw new Error(`${path}.instrumentId: duplicate specification for ${instrument.id}`);
            specified.add(instrument.id);
            for (const key of ["lower", "upper", "U", "k"])
                metrology(spec[key], `${path}.${key}`, key === "U" ? 0 : key === "k" ? 1e-12 : -1e12);
            const limits = field(path, () => parseLimits(spec));
            const decisionRule = field(`${path}.decisionRule`, () => parseDecisionRule(spec.decisionRule));
            if (decisionRule.kind === "guarded" &&
                !guardBandFits(limits.lower, limits.upper, decisionRule.guardBand))
                throw new Error(`${path}.decisionRule.guardBand: exceeds half the specification width`);
            return {
                instrumentId: instrument.id,
                unit: unitFor(spec.unit, instrument, `${path}.unit`),
                ...limits,
                decisionRule,
            };
        });
        return { id, customer, shipped, specifications };
    });
    const byLot = new Map(lots.map((lot) => [lot.id, lot]));
    const measurements = rows(value.measurements, "measurements", 0, MAX_MEASUREMENTS, (row, path) => {
        const measurement = field(path, () => parseObject(row, ["id", "instrumentId", "at", "value", "lot", "unit"]));
        const id = field(`${path}.id`, () => parseRecordId(measurement.id, "id"));
        claim(id, path);
        const instrument = instrumentFor(measurement.instrumentId, `${path}.instrumentId`);
        const lot = field(`${path}.lot`, () => parseRecordId(measurement.lot, "lot"));
        const recorded = byLot.get(lot);
        if (!recorded)
            throw new Error(`${path}.lot: unknown lot ${lot}`);
        if (!recorded.specifications.some((specification) => specification.instrumentId === instrument.id))
            throw new Error(`${path}.instrumentId: no release specification for ${instrument.id} in lot ${lot}`);
        return {
            id,
            instrumentId: instrument.id,
            at: timestamp(measurement.at, `${path}.at`),
            value: metrology(measurement.value, `${path}.value`),
            lot,
            unit: unitFor(measurement.unit, instrument, `${path}.unit`),
        };
    });
    const evidence = rows(value.evidence, "evidence", 0, MAX_EVIDENCE, (row, path) => {
        const event = field(path, () => parseObject(row, [
            "id",
            "instrumentId",
            "at",
            "kind",
            "reference",
            "summary",
        ]));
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
            reference: field(`${path}.reference`, () => parseText(event.reference, "reference", 512)),
            summary: field(`${path}.summary`, () => parseText(event.summary, "summary", 2000)),
        };
    });
    const document = {
        version: 1,
        caseId,
        title,
        instruments,
        calibrations,
        lots,
        measurements,
        evidence,
    };
    if (Buffer.byteLength(JSON.stringify(document)) > CASE_MAX_BYTES)
        throw new Error("Case data must be no larger than 256 KiB (UTF-8) after normalization.");
    return document;
}
function rejectDuplicateMembers(json) {
    const containers = [];
    // JSON.parse checks the grammar. Scan the original tokens because the parsed
    // object retains only the last occurrence of each decoded member name.
    const tokens = /("(?:[^"\\]|\\.)*")([ \t\r\n]*:)?|[{}\[\],]/g;
    const memberPath = (name) => /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
    for (const [token, quoted, colon] of json.matchAll(tokens)) {
        const current = containers.at(-1);
        if (token === "{") {
            containers.push({ kind: "object", names: new Set(), member: "" });
        }
        else if (token === "[") {
            containers.push({ kind: "array", row: 1 });
        }
        else if (token === "}" || token === "]") {
            containers.pop();
        }
        else if (token === "," && current?.kind === "array") {
            current.row++;
        }
        else if (colon && current?.kind === "object") {
            const name = JSON.parse(quoted);
            if (current.names.has(name)) {
                const path = containers
                    .slice(0, -1)
                    .map((parent) => parent.kind === "array"
                    ? `[${parent.row}]`
                    : memberPath(parent.member))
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
export function parseCase(json) {
    if (typeof json !== "string")
        throw new Error("Choose a case JSON file.");
    if (Buffer.byteLength(json) > CASE_MAX_BYTES)
        throw new Error("Case file must be no larger than 256 KiB (UTF-8).");
    const source = json.replace(/^\uFEFF/, "");
    const input = field("Invalid case JSON", () => JSON.parse(source));
    rejectDuplicateMembers(source);
    return parseDocument(input);
}
function evaluate(document, policy, requested) {
    const calibrations = document.calibrations.map(({ unit: _unit, ...calibration }) => calibration);
    const lots = document.lots.map((lot) => ({
        ...lot,
        instrumentIds: lot.specifications.map((spec) => spec.instrumentId),
        specifications: lot.specifications.map(({ unit: _unit, ...spec }) => spec),
    }));
    const byLot = new Map(lots.map((lot) => [lot.id, lot]));
    const lab = {
        instruments: document.instruments,
        calibrations,
        measurements: document.measurements.map(({ unit: _unit, ...row }) => {
            const lot = byLot.get(row.lot);
            const { instrumentId, ...specification } = lot.specifications.find((spec) => spec.instrumentId === row.instrumentId);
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
    const failures = calibrations.filter((calibration) => calibration.result === "fail");
    const calibrationId = requested ?? failures[0]?.id;
    if (requested !== undefined && !failures.some(({ id }) => id === requested))
        throw new Error(`calibrationId: ${requested} is not a failed calibration in this case`);
    let report;
    const reportHashes = new Map();
    let largestReportBytes = 0;
    let remainingWork = MAX_CALCULATION_WORK;
    const consume = (work) => {
        remainingWork -= work;
        if (remainingWork < 0)
            throw new Error("Case exceeds the traceability calculation budget. Split independent chains into separate cases.");
    };
    const lookBacks = failures.map((calibration) => {
        const { id } = calibration;
        const result = field(`calibrations[${calibrations.indexOf(calibration) + 1}] (${id})`, () => {
            const result = reportForCalibration(lab, calibration, policy, {}, {
                dateSource: "Imported case calibration",
                consume,
            });
            assertFiniteEvidence(result);
            largestReportBytes = Math.max(largestReportBytes, Buffer.byteLength(JSON.stringify({ report: result, calibrationId: id })));
            return result;
        });
        if (id === calibrationId)
            report = result;
        reportHashes.set(id, result.hash);
        return {
            calibrationId: id,
            counts: result.counts,
            customers: result.customers,
            lots: result.lots,
            held: result.held,
        };
    });
    const preview = {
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
        throw new Error("The saved case report exceeds the response size budget. Split independent chains into separate cases.");
    return { preview, lab, report, calibrationId, reportHashes };
}
function previewDigest(document, policy) {
    return createHash("sha256")
        .update(canonical({
        document,
        policy,
        calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
    }))
        .digest("hex");
}
export function previewCase(document, policy) {
    return evaluate(document, policy).preview;
}
function viewCase(evaluated, revision, reviews = []) {
    const { preview, lab, report, calibrationId } = evaluated;
    return {
        ...preview,
        lab,
        revision,
        ...(report ? { report, calibrationId } : {}),
        ...(reviews.length ? {
            reviews: reviews.slice().reverse().map(({ revision: reviewed, calibrationId, reportHash, issueId, jiraStale }) => {
                const stale = reviewed !== revision || evaluated.reportHashes.get(calibrationId) !== reportHash;
                return {
                    revision: reviewed, calibrationId, reportHash,
                    state: stale ? "stale" : issueId ? "current" : "pending",
                    hasIssue: !!issueId,
                    jiraStalePending: stale && !jiraStale,
                };
            }),
        } : {}),
    };
}
function compareCases(before, after, calibrationId) {
    const saved = new Map(before.results.map((row) => [row.measurementId, row]));
    const proposed = new Map(after.results.map((row) => [row.measurementId, row]));
    const failures = (report) => report.results
        .filter(({ overall }) => overall === "now fails")
        .map(({ measurementId }) => measurementId).sort();
    const side = (row, policy) => {
        const model = row.models[policy];
        const range = ([low, high]) => low === high ? String(low) : `${low} to ${high}`;
        const corrected = model.arithmetic === "approximate" ? model.corrected : [
            decimalSumText(row.value, -model.bias[1]),
            decimalSumText(row.value, -model.bias[0]),
        ];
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
function checkedResponse(value) {
    if (Buffer.byteLength(JSON.stringify(value)) + 256 > MAX_CASE_RESPONSE_BYTES)
        throw new Error("The comparison or case review history exceeds the response size budget. Split independent chains into separate cases.");
    return value;
}
function amend(document, input) {
    const instruments = new Map(document.instruments.map(({ id, unit }) => [id, unit]));
    const measurements = new Map(document.measurements.map((row) => [row.id, row]));
    const amended = new Set();
    const recordIds = new Set([
        document.instruments,
        document.calibrations,
        document.lots,
        document.evidence,
    ].flatMap((records) => records.map(({ id }) => id)));
    rows(input, "rows", 1, MAX_MEASUREMENTS, (input, path) => {
        const row = field(path, () => parseObject(input, ["id", "instrumentId", "at", "value", "lot"]));
        const id = field(`${path}.id`, () => parseRecordId(row.id, "id"));
        if (amended.has(id))
            throw new Error(`${path}.id: duplicate measurement id ${id}`);
        if (recordIds.has(id))
            throw new Error(`${path}.id: id ${id} belongs to another case record`);
        amended.add(id);
        const instrumentId = field(`${path}.instrumentId`, () => parseRecordId(row.instrumentId, "instrumentId"));
        const lot = field(`${path}.lot`, () => parseRecordId(row.lot, "lot"));
        const unit = instruments.get(instrumentId);
        if (unit === undefined)
            throw new Error(`${path}.instrumentId: unknown instrument ${instrumentId}`);
        const previous = measurements.get(id);
        if (previous &&
            (previous.lot !== lot || previous.instrumentId !== instrumentId))
            throw new Error(`${path}: measurement ${id} cannot move to another lot or instrument`);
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
export function createCaseHandlers({ readDb, db, user, reviewJira, labPath, appContext, }) {
    const names = [
        "listCases",
        "previewCase",
        "importCase",
        "openCase",
        "previewCaseAmendment",
        "amendCaseMeasurements",
        "createCaseReview",
        "checkCaseReview",
        "openCaseReview",
        "syncStaleCaseReview",
    ];
    const fields = {
        listCases: ["cursor"],
        previewCase: ["json"],
        importCase: ["json", "digest"],
        openCase: ["caseId", "calibrationId"],
        previewCaseAmendment: ["caseId", "calibrationId", "revision", "rows"],
        amendCaseMeasurements: ["caseId", "calibrationId", "revision", "rows", "digest"],
        createCaseReview: ["caseId", "calibrationId", "revision", "reportHash", "acknowledged"],
        checkCaseReview: ["caseId", "calibrationId", "revision", "reportHash"],
        openCaseReview: ["caseId", "calibrationId", "revision", "reportHash"],
        syncStaleCaseReview: ["caseId", "calibrationId", "revision", "reviewRevision", "reportHash"],
    };
    return Object.fromEntries(names.map((name) => [
        name,
        async ({ context, payload }) => {
            const startedAt = Date.now();
            try {
                const site = trustedSite(context, appContext());
                const projectId = context.extension?.project?.id;
                const settings = (await readDb.getSettingsSnapshot(site))?.settings;
                if (!settings)
                    throw new Error("Choose a software space and save the lab settings first.");
                if (projectId !== settings.projectId ||
                    typeof context.accountId !== "string" ||
                    !context.accountId.trim())
                    throw new Error("Open the lab in its configured software space.");
                const verifySpace = async () => {
                    const current = await readDb.getSettingsSnapshot(site);
                    if (!current || current.settings.projectId !== projectId)
                        throw new Error("The configured software space changed. Reload the page.");
                    return current;
                };
                const write = name === "importCase" || name === "amendCaseMeasurements" ||
                    name === "createCaseReview" || name === "checkCaseReview" || name === "syncStaleCaseReview";
                await user.requirePermission(projectId, "BROWSE_PROJECTS");
                if (write)
                    await user.requirePermission(projectId, "EDIT_ISSUES");
                const input = field("request", () => parseObject(payload, fields[name]));
                if (name === "listCases") {
                    const cursor = input.cursor === undefined
                        ? undefined
                        : field("cursor", () => {
                            const parsed = parseObject(input.cursor, ["caseId", "caseKey"]);
                            const caseId = parseRecordId(parsed.caseId, "caseId");
                            const caseKey = createHash("sha256").update(caseId).digest("hex");
                            if (parsed.caseKey !== caseKey)
                                throw new Error("Invalid caseKey");
                            return { caseId, caseKey };
                        });
                    const page = await readDb.listImportedCases(site, projectId, cursor);
                    await verifySpace();
                    return {
                        ok: true,
                        value: page,
                    };
                }
                if (name === "previewCase" || name === "importCase") {
                    const document = parseCase(input.json);
                    const sourceDigest = createHash("sha256")
                        .update(canonical(document))
                        .digest("hex");
                    const existing = await readDb.getImportedCase(site, projectId, document.caseId);
                    const { settings: { policy }, json: settingsJson, } = await verifySpace();
                    const sameSource = existing?.sourceDigest === sourceDigest;
                    if (name === "previewCase") {
                        const prior = existing ? parseCase(existing.json) : undefined;
                        if (!prior || !existing)
                            return { ok: true, value: previewCase(document, policy) };
                        if (sameSource)
                            return {
                                ok: true,
                                value: { ...previewCase(prior, existing.policy), existingCase: "same-source" },
                            };
                        const sharedFailure = prior.calibrations.find(({ id, result }) => result === "fail" && document.calibrations.some((entry) => entry.id === id && entry.result === "fail"));
                        const proposed = evaluate(document, existing.policy, sharedFailure?.id);
                        const before = sharedFailure
                            ? evaluate(prior, existing.policy, sharedFailure.id).report
                            : undefined;
                        return {
                            ok: true,
                            value: checkedResponse({
                                ...proposed.preview,
                                existingCase: "different-source",
                                ...(before && proposed.report && sharedFailure ? {
                                    comparison: compareCases(before, proposed.report, sharedFailure.id),
                                } : {}),
                            }),
                        };
                    }
                    if (existing) {
                        if (!sameSource)
                            throw new Error(`Case ${document.caseId} already exists with different content. Use a new caseId for a separate case.`);
                        const saved = evaluate(parseCase(existing.json), existing.policy);
                        if (input.digest !== previewDigest(document, existing.policy) &&
                            input.digest !== saved.preview.digest)
                            throw new Error("The case file, saved policy, or calculation semantics changed. Preview the current file before importing.");
                        return {
                            ok: true,
                            value: {
                                ...viewCase(saved, existing.revision, existing.reviews),
                                existingCase: "same-source",
                            },
                        };
                    }
                    const evaluated = evaluate(document, policy);
                    if (input.digest !== evaluated.preview.digest)
                        throw new Error("The case file, saved policy, or calculation semantics changed. Preview the current file before importing.");
                    const revision = randomUUID();
                    await db.insertImportedCase(site, projectId, document, policy, sourceDigest, revision, settingsJson);
                    const saved = await db.getImportedCase(site, projectId, document.caseId);
                    const current = await verifySpace();
                    if (!saved) {
                        if (current.json !== settingsJson)
                            throw new Error("The lab settings or saved policy changed. Preview again.");
                        throw new Error("SQL did not confirm the import. Reload imported cases and retry.");
                    }
                    if (saved.sourceDigest !== sourceDigest)
                        throw new Error(`Case ${document.caseId} already exists with different content. Use a new caseId for a separate case.`);
                    return {
                        ok: true,
                        value: saved.revision === revision
                            ? viewCase(evaluated, revision)
                            : {
                                ...viewCase(evaluate(parseCase(saved.json), saved.policy), saved.revision, saved.reviews),
                                existingCase: "same-source",
                            },
                    };
                }
                const caseId = parseRecordId(input.caseId, "caseId");
                const calibrationId = input.calibrationId === undefined
                    ? undefined
                    : parseRecordId(input.calibrationId, "calibrationId");
                const saved = await readDb.getImportedCase(site, projectId, caseId);
                const { json: settingsJson, settings: { issueTypeId } } = await verifySpace();
                if (!saved)
                    throw new Error(`Imported case ${caseId} was not found in this space.`);
                const document = parseCase(saved.json);
                if (name === "openCase")
                    return {
                        ok: true,
                        value: checkedResponse(viewCase(evaluate(document, saved.policy, calibrationId), saved.revision, saved.reviews)),
                    };
                if (name === "openCaseReview") {
                    const review = saved.reviews.find((entry) => entry.revision === input.revision && entry.calibrationId === calibrationId &&
                        entry.reportHash === input.reportHash);
                    if (!review?.issueId)
                        throw new Error("This Jira review is unavailable.");
                    const issue = await readEvidenceIssue(reviewJira, projectId, review.issueId);
                    await verifySpace();
                    return { ok: true, value: issue.key };
                }
                if (input.revision !== saved.revision)
                    throw new Error("The case changed. Open the saved case again before continuing.");
                const replace = async (previous, next, revision, reviews) => {
                    if (!await db.updateImportedCase(site, projectId, next, previous, revision, settingsJson, reviews))
                        throw new Error("The case or configured space changed. Open the saved case again before continuing.");
                };
                const refreshSaved = async () => {
                    const current = await readDb.getImportedCase(site, projectId, caseId);
                    if (!current)
                        throw new Error("The imported case is unavailable.");
                    await verifySpace();
                    return current;
                };
                const recoverReviewIssue = async (review) => {
                    const candidate = await reviewJira.findCaseReview(projectId, review.label);
                    if (!candidate)
                        throw new Error("Jira has yet to confirm this review. Check again if the work item appears.");
                    if (typeof candidate.id !== "string" || !/^\d+$/.test(candidate.id))
                        throw new Error("The Jira review claim could not be verified.");
                    const issue = await readEvidenceIssue(reviewJira, projectId, candidate.id);
                    const description = issue.fields.description;
                    const lines = Array.isArray(description?.content) ? description.content.flatMap((node) => node?.type === "paragraph" && Array.isArray(node.content) &&
                        node.content.every((part) => part?.type === "text" && typeof part.text === "string")
                        ? [node.content.map(({ text }) => text).join("")]
                        : []) : [];
                    if (![
                        `Imported case: ${caseId}`,
                        `Case revision: ${review.revision}`,
                        `Failed calibration: ${review.calibrationId}`,
                        `Assessment evidence: ${review.reportHash}`,
                    ].every((line) => lines.includes(line)) ||
                        !Array.isArray(issue.fields.labels) ||
                        !issue.fields.labels.includes("asfound-case-review") ||
                        !issue.fields.labels.includes(review.label))
                        throw new Error("The Jira work item does not match the saved review evidence.");
                    return issue;
                };
                const syncStale = async (review, current) => {
                    const issue = review.issueId
                        ? await readEvidenceIssue(reviewJira, projectId, review.issueId)
                        : await recoverReviewIssue(review);
                    await user.requirePermission(projectId, "EDIT_ISSUES", issue.id);
                    await verifySpace();
                    if (!issue.fields.labels.includes(CASE_REVIEW_STALE_LABEL))
                        await reviewJira.addLabel(issue.id, CASE_REVIEW_STALE_LABEL);
                    if (review.jiraStale)
                        return;
                    await replace(current, parseCase(current.json), current.revision, current.reviews.map((entry) => entry.label === review.label ? { ...entry, issueId: issue.id, jiraStale: true } : entry));
                };
                if (name === "syncStaleCaseReview") {
                    const review = saved.reviews.find((entry) => entry.revision === input.reviewRevision && entry.calibrationId === calibrationId &&
                        entry.reportHash === input.reportHash);
                    if (!review || (review.revision === saved.revision &&
                        evaluate(document, saved.policy, calibrationId).report?.hash === review.reportHash))
                        throw new Error("Choose a stale Jira review to sync.");
                    await syncStale(review, saved);
                    const current = await refreshSaved();
                    return { ok: true, value: checkedResponse(viewCase(evaluate(parseCase(current.json), current.policy, calibrationId), current.revision, current.reviews)) };
                }
                if (name === "createCaseReview" || name === "checkCaseReview") {
                    if (name === "createCaseReview" && input.acknowledged !== true)
                        throw new Error("Acknowledge this saved evidence before creating a Jira review.");
                    if (!calibrationId)
                        throw new Error("Select the failed calibration to review.");
                    const evaluated = evaluate(document, saved.policy, calibrationId);
                    const { report } = evaluated;
                    if (!report || input.reportHash !== report.hash)
                        throw new Error("The reviewed evidence changed. Reload the case before acknowledging it.");
                    if (name === "createCaseReview")
                        await user.requirePermission(projectId, "CREATE_ISSUES");
                    let claim = saved.reviews.find((entry) => entry.revision === saved.revision && entry.calibrationId === calibrationId &&
                        entry.reportHash === report.hash);
                    if (claim?.issueId)
                        return { ok: true, value: checkedResponse(viewCase(evaluated, saved.revision, saved.reviews)) };
                    if (name === "checkCaseReview" && !claim)
                        throw new Error("This review claim is no longer available. Reload the case before creating a new review.");
                    let issueId;
                    if (claim) {
                        ({ id: issueId } = await recoverReviewIssue(claim));
                    }
                    else {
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
                                            type: "text", text: "Open As-Found Lab",
                                            marks: [{ type: "link", attrs: { href } }],
                                        }],
                                }],
                        };
                        assertValidEvidenceBody(description);
                        claim = { revision: saved.revision, calibrationId, reportHash: report.hash, label: `asfound-case-review-${randomUUID()}` };
                        const claimLabel = claim.label;
                        const reviews = [...saved.reviews, claim];
                        checkedResponse(viewCase(evaluated, saved.revision, reviews));
                        try {
                            await replace(saved, document, saved.revision, reviews);
                        }
                        catch (error) {
                            // This invocation has not called Jira yet. Only its own claim can authorize the create.
                            const current = await refreshSaved();
                            if (!current.reviews.some((entry) => entry.label === claimLabel))
                                throw error;
                        }
                        const discardClaim = async () => {
                            for (let attempt = 0; attempt < 3; attempt++) {
                                const current = await readDb.getImportedCase(site, projectId, caseId);
                                if (!current)
                                    return;
                                const reviews = current.reviews.filter((entry) => entry.label !== claimLabel || entry.issueId);
                                if (reviews.length === current.reviews.length)
                                    return;
                                const { json } = await verifySpace();
                                if (await db.updateImportedCase(site, projectId, parseCase(current.json), current, current.revision, json, reviews))
                                    return;
                            }
                            throw new Error("The case kept changing after Jira rejected the review. Reload the case before retrying.");
                        };
                        try {
                            ({ id: issueId } = await reviewJira.createCaseReview(projectId, issueTypeId, `Imported case review: ${caseId}`, description, claim.label));
                        }
                        catch (error) {
                            if (error instanceof JiraError && [400, 401, 403, 404, 422, 429].includes(error.status))
                                await discardClaim();
                            throw error;
                        }
                    }
                    if (typeof issueId !== "string" || !/^\d+$/.test(issueId))
                        throw new Error("Jira did not confirm the review work item. Check for the existing review before retrying.");
                    const claimLabel = claim.label;
                    let current = await refreshSaved();
                    let confirmed = current.reviews.find((entry) => entry.label === claimLabel);
                    if (!confirmed || (confirmed.issueId && confirmed.issueId !== issueId))
                        throw new Error("The saved Jira review claim changed. Reload the case before continuing.");
                    if (!confirmed.issueId) {
                        const reviews = current.reviews.map((entry) => entry.label === claimLabel ? { ...entry, issueId } : entry);
                        await replace(current, parseCase(current.json), current.revision, reviews);
                        current = await refreshSaved();
                        confirmed = current.reviews.find((entry) => entry.label === claimLabel);
                    }
                    if (confirmed && confirmed.revision !== current.revision && !confirmed.jiraStale) {
                        await syncStale(confirmed, current);
                        current = await refreshSaved();
                    }
                    return { ok: true, value: checkedResponse(viewCase(current.revision === saved.revision ? evaluated : evaluate(parseCase(current.json), current.policy, calibrationId), current.revision, current.reviews)) };
                }
                const next = amend(document, input.rows);
                const evaluated = evaluate(next, saved.policy, calibrationId);
                if (name === "previewCaseAmendment") {
                    const before = evaluate(document, saved.policy, calibrationId).report;
                    return {
                        ok: true,
                        value: checkedResponse({
                            ...viewCase(evaluated, saved.revision, saved.reviews),
                            ...(before && evaluated.report && evaluated.calibrationId ? {
                                comparison: compareCases(before, evaluated.report, evaluated.calibrationId),
                            } : {}),
                        }),
                    };
                }
                if (input.digest !== evaluated.preview.digest)
                    throw new Error("The amendment or calculation semantics changed. Preview the measurements again before saving.");
                const revision = randomUUID();
                checkedResponse(viewCase(evaluated, revision, saved.reviews));
                await replace(saved, next, revision, saved.reviews);
                let current = saved.reviews.some((entry) => entry.revision === saved.revision)
                    ? await refreshSaved()
                    : { ...saved, revision };
                for (const { label } of saved.reviews.filter((entry) => entry.revision === saved.revision)) {
                    if (Date.now() - startedAt >= STALE_SYNC_BUDGET_MS)
                        break;
                    const review = current.reviews.find((entry) => entry.label === label);
                    if (!review || review.jiraStale)
                        continue;
                    try {
                        await syncStale(review, current);
                    }
                    catch (error) {
                        // The new revision already makes the review stale. Retry remains available in Lab.
                        if (error instanceof JiraError && error.status === 429)
                            break;
                    }
                    current = await refreshSaved();
                }
                await verifySpace();
                return {
                    ok: true,
                    value: checkedResponse(viewCase(current.revision === revision ? evaluated : evaluate(parseCase(current.json), current.policy, calibrationId), current.revision, current.reviews)),
                };
            }
            catch (error) {
                return {
                    ok: false,
                    ...(error instanceof StoragePendingError
                        ? { pending: "storage" }
                        : {}),
                    error: error instanceof Error
                        ? error.message
                        : "The case operation failed. Retry the action.",
                };
            }
        },
    ]));
}
//# sourceMappingURL=case-import.js.map
