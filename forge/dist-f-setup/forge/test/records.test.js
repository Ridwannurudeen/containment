import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { lookBack } from "../../shared/engine.js";
import { sampleLab, SAMPLE_FAILURE } from "../../shared/sample-lab.js";
import { parseCheck, parseCheckProposal, parseEvidence, parseMeasurement, parseRecord, parseSettings, parseWhatIf, } from "../src/records.js";
import { onsetKey } from "../src/onset-key.js";
const lab = sampleLab();
const calibration = lab.calibrations.find((row) => row.standardId !== undefined);
const record = {
    version: 1,
    kind: "calibration",
    sample: true,
    data: calibration,
};
const lot = {
    version: 1,
    kind: "lot",
    sample: true,
    data: {
        id: "2289",
        customer: "Fictional Customer A",
        shipped: true,
        instrumentIds: ["BAL-01"],
        specifications: [
            {
                instrumentId: "BAL-01",
                lower: 99_900,
                upper: 100_100,
                U: 0.2,
                k: 2,
                decisionRule: { kind: "guarded", guardBand: 0.2 },
            },
        ],
    },
};
describe("versioned sample properties", () => {
    test("round trips every sample instrument and calibration with explicit metrology fields", () => {
        for (const data of lab.instruments) {
            const property = { version: 1, kind: "instrument", sample: true, data };
            assert.deepEqual(parseRecord(property), JSON.parse(JSON.stringify(property)));
        }
        for (const data of lab.calibrations) {
            const property = { ...record, data };
            assert.deepEqual(parseRecord(property), JSON.parse(JSON.stringify(property)));
        }
        assert.deepEqual(parseRecord(lot), lot);
    });
    test("rejects unsupported version, unknown kind and unowned properties", () => {
        assert.throws(() => parseRecord({ ...record, version: 2 }), /version/);
        assert.throws(() => parseRecord({ ...record, kind: "measurement" }), /kind/);
        assert.throws(() => parseRecord({ ...record, sample: false }), /sample lab/);
        assert.throws(() => parseRecord({ ...record, sample: undefined }), /sample lab/);
        assert.throws(() => parseRecord({ ...record, extra: true }), /Unknown field/);
        assert.throws(() => parseRecord({
            ...record,
            data: { ...calibration, secret: "not a field" },
        }), /Unknown field/);
        for (const input of [null, [], "property", 1])
            assert.throws(() => parseRecord(input));
    });
    test("requires explicit coverage, adjustment and post-adjustment observations", () => {
        for (const field of [
            "k",
            "adjusted",
            "asLeft",
            "asLeftU",
            "asFound",
            "asFoundU",
        ]) {
            assert.throws(() => parseRecord({
                ...record,
                data: { ...calibration, [field]: undefined },
            }));
        }
        assert.throws(() => parseRecord({
            ...record,
            data: { ...calibration, standardId: undefined },
        }), /standardId/);
        const observed = {
            ...calibration,
            adjusted: false,
            asLeft: undefined,
            asLeftU: undefined,
        };
        const parsed = parseRecord({ ...record, data: observed });
        assert.equal(parsed.kind, "calibration");
        if (parsed.kind === "calibration")
            assert.equal(parsed.data.adjusted, false);
    });
    test("rejects non-finite quantities, negative uncertainty and non-positive coverage", () => {
        for (const asFound of [NaN, Infinity, -Infinity, "1", null]) {
            assert.throws(() => parseRecord({ ...record, data: { ...calibration, asFound } }), /asFound/);
        }
        for (const [field, values] of [
            ["asFoundU", [-1, NaN]],
            ["asLeftU", [-1, Infinity]],
            ["k", [0, -2, Infinity]],
        ]) {
            for (const value of values)
                assert.throws(() => parseRecord({
                    ...record,
                    data: { ...calibration, [field]: value },
                }), new RegExp(field));
        }
    });
    test("rejects malformed, partial, missing-zone and impossible dates", () => {
        for (const at of [
            "2026-01-01",
            "2026-01-01T10:00:00",
            "2026-02-30T00:00:00.000Z",
            "2026-01-01T24:00:00Z",
            "yesterday",
        ]) {
            assert.throws(() => parseRecord({ ...record, data: { ...calibration, at } }), /at/);
        }
        for (const at of [
            "2026-01-01T10:00:00Z",
            "2026-01-01T10:00:00.000+01:00",
        ]) {
            const parsed = parseRecord({ ...record, data: { ...calibration, at } });
            if (parsed.kind === "calibration")
                assert.equal(parsed.data.at, at);
        }
    });
    test("validates stable ids and rejects self-references and inconsistent lot references", () => {
        for (const id of ["", " id", "../../record", "a b", "a".repeat(129)]) {
            assert.throws(() => parseRecord({ ...record, data: { ...calibration, id } }), /id/);
        }
        assert.throws(() => parseRecord({
            ...record,
            data: { ...calibration, standardId: calibration.instrumentId },
        }), /own standard/);
        assert.throws(() => parseRecord({
            ...lot,
            data: { ...lot.data, instrumentIds: ["BAL-02"] },
        }), /outside the lot/);
        assert.throws(() => parseRecord({
            ...lot,
            data: { ...lot.data, instrumentIds: ["BAL-01", "BAL-01"] },
        }), /Duplicate/);
        assert.throws(() => parseRecord({ ...lot, data: { ...lot.data, specifications: [] } }), /specification/);
    });
    test("retains a computed summary without accepting unknown result values", () => {
        const { hash, policy, counts, lots, customers, assumptions } = lookBack(lab, SAMPLE_FAILURE, "bounded");
        const lookBackSummary = {
            hash,
            policy,
            counts,
            lots,
            customers,
            assumptions,
        };
        assert.deepEqual(parseEvidence(lookBackSummary), lookBackSummary);
        const versioned = { ...lookBackSummary, calculationSemanticsVersion: 2 };
        assert.deepEqual(parseEvidence(versioned), versioned);
        for (const change of [
            { hash: "unverified" },
            { calculationSemanticsVersion: 0 },
            { calculationSemanticsVersion: 1.5 },
            { calculationSemanticsVersion: "2" },
            { calculationSemanticsVersion: Number.MAX_SAFE_INTEGER + 1 },
            { policy: "unknown" },
            { counts: { ...counts, "now fails": -1 } },
            { counts: { ...counts, "now fails": 0.5 } },
            { lots: [{ lot: "2289", verdict: "safe", measurements: 1 }] },
        ]) {
            assert.throws(() => parseEvidence({ ...lookBackSummary, ...change }));
        }
    });
});
describe("measurement and check boundaries", () => {
    test("round trips all sample measurements and checks", () => {
        for (const measurement of lab.measurements)
            assert.deepEqual(parseMeasurement(measurement), measurement);
        for (const check of lab.checks ?? [])
            assert.deepEqual(parseCheck(check), check);
    });
    test("keeps simple acceptance and the recorded guard band distinct", () => {
        const row = lab.measurements[0];
        assert.deepEqual(parseMeasurement({ ...row, decisionRule: { kind: "simple" } })
            .decisionRule, { kind: "simple" });
        for (const decisionRule of [
            { kind: "guarded", guardBand: -0.1 },
            { kind: "guarded" },
            { kind: "simple", guardBand: 0 },
            { kind: "unknown" },
        ]) {
            assert.throws(() => parseMeasurement({ ...row, decisionRule }));
        }
    });
    test("rejects reversed bounds, missing uncertainty, partial dates and unknown fields", () => {
        const row = lab.measurements[0];
        for (const change of [
            { lower: row.upper },
            { U: -1 },
            { k: 0 },
            { at: "2026-01-01" },
            { instrumentId: "" },
            { extra: true },
        ]) {
            assert.throws(() => parseMeasurement({ ...row, ...change }));
        }
        const check = lab.checks[0];
        assert.throws(() => parseCheck({ ...check, U: undefined }), /U/);
        assert.throws(() => parseCheck({ ...check, upper: check.lower }), /lower/);
        assert.throws(() => parseCheck({ ...check, point: Infinity }), /point/);
    });
});
test("site settings validate choices and require persisted storage mode", () => {
    const settings = {
        projectId: "10000",
        issueTypeId: "10001",
        linkTypeId: "10002",
        policy: "step",
        writeBack: "system",
        recordsMode: "jira",
    };
    assert.deepEqual(parseSettings(settings), settings);
    for (const change of [
        { recordsMode: undefined },
        { recordsMode: "remote" },
        { writeBack: "user" },
        { policy: "guess" },
        { projectId: "" },
        { unexpected: true },
    ]) {
        assert.throws(() => parseSettings({ ...settings, ...change }));
    }
});
test("calibration expiry is explicit, chronological and retained without inventing an interval", () => {
    const validUntil = "2027-01-01T00:00:00.000Z";
    const parsed = parseRecord({
        ...record,
        data: { ...calibration, validUntil },
    });
    assert.equal(parsed.kind, "calibration");
    assert.deepEqual(parsed.data, { ...calibration, validUntil });
    assert.equal(Object.hasOwn(parseRecord(record).data, "validUntil"), false);
    for (const invalid of [
        "tomorrow",
        "2027-02-30T00:00:00Z",
        calibration.at,
        "2020-01-01T00:00:00Z",
    ])
        assert.throws(() => parseRecord({ ...record, data: { ...calibration, validUntil: invalid } }));
});
test("release status is optional for existing settings and configurable without empty or oversized names", () => {
    const settings = {
        projectId: "10000",
        issueTypeId: "10001",
        linkTypeId: "10002",
        policy: "step",
        writeBack: "system",
        recordsMode: "jira",
    };
    assert.deepEqual(parseSettings({ ...settings, releaseStatus: "Approved for release" }), { ...settings, releaseStatus: "Approved for release" });
    assert.equal(Object.hasOwn(parseSettings(settings), "releaseStatus"), false);
    for (const releaseStatus of ["", "   ", "x".repeat(256), 1])
        assert.throws(() => parseSettings({ ...settings, releaseStatus }));
});
test("independent check identity and accepted provenance round trip strictly", () => {
    const check = {
        ...lab.checks[0],
        referenceId: "REFERENCE-1",
        source: "Independent reference certificate 42",
        assessment: {
            calibrationId: calibration.id,
            checkStability: "since-calibration",
        },
    };
    assert.deepEqual(parseCheck(check), check);
    for (const referenceId of ["", "a b", "../ref", "a".repeat(129), 1])
        assert.throws(() => parseCheck({ ...check, referenceId }), /referenceId/);
    assert.throws(() => parseCheck({ ...check, referenceId: check.instrumentId }), /own reference/);
    for (const source of ["", " ", "s".repeat(1001), 42])
        assert.throws(() => parseCheck({ ...check, source }), /source/);
    for (const assessment of [
        null,
        {},
        { calibrationId: "a b", checkStability: "since-calibration" },
        { calibrationId: calibration.id, checkStability: "stable" },
        { ...check.assessment, extra: true },
    ])
        assert.throws(() => parseCheck({ ...check, assessment }));
    assert.throws(() => parseCheck({ ...check, referenceId: undefined }), /referenceId/);
    assert.equal(Object.hasOwn(parseCheck(lab.checks[0]), "assessment"), false);
});
test("proposals require complete bounded metrology, independent identity and a source", () => {
    const proposal = {
        instrumentId: "BAL-01",
        referenceId: "REFERENCE-1",
        at: "2026-01-06T10:00:00.000Z",
        value: 0.2,
        U: 0.1,
        k: 2,
        lower: -1,
        upper: 1,
        point: 100_000,
        source: "Reference certificate 42",
    };
    assert.deepEqual(parseCheckProposal(proposal), proposal);
    assert.deepEqual(parseCheckProposal({ ...proposal, source: "s".repeat(1000) }), {
        ...proposal,
        source: "s".repeat(1000),
    });
    for (const field of Object.keys(proposal).filter((field) => field !== "point"))
        assert.throws(() => parseCheckProposal({ ...proposal, [field]: undefined }));
    for (const change of [
        { id: "client-controlled" },
        {
            assessment: {
                calibrationId: "failed",
                checkStability: "since-calibration",
            },
        },
        { referenceId: proposal.instrumentId },
        { source: "s".repeat(1001) },
        { source: " " },
        { at: "2026-02-30T10:00:00Z" },
        { lower: 1 },
        { U: -1 },
        { k: 0 },
    ])
        assert.throws(() => parseCheckProposal({ ...proposal, ...change }));
    for (const field of ["value", "U", "k", "lower", "upper", "point"])
        for (const value of [Infinity, NaN, 1e12 + 1, -1e12 - 1])
            assert.throws(() => parseCheckProposal({ ...proposal, [field]: value }));
    assert.equal(parseCheckProposal({ ...proposal, value: -1e12 }).value, -1e12);
    assert.equal(parseCheckProposal({ ...proposal, value: 1e12 }).value, 1e12);
});
test("what-if inputs are bounded complete observations and never accept persistence metadata", () => {
    const check = { ...lab.checks[0], referenceId: "REFERENCE-1" };
    const input = {
        error: -1e12,
        pinnedOnset: "2026-01-06T10:00:00+01:00",
        check,
        checkStability: "since-calibration",
    };
    assert.deepEqual(parseWhatIf({}), {});
    assert.deepEqual(parseWhatIf(input), input);
    assert.equal(parseWhatIf({ error: 1e12 }).error, 1e12);
    for (const change of [
        { error: 1e12 + 1 },
        { error: -1e12 - 1 },
        { error: Infinity },
        { error: "1" },
        { pinnedOnset: "2026-01-06" },
        { pinnedOnset: "2026-02-30T10:00:00Z" },
        { checkStability: "stable" },
        { unexpected: true },
        { check: { ...check, id: undefined } },
        { check: { ...check, k: undefined } },
        { check: { ...check, source: "client source" } },
        {
            check: {
                ...check,
                assessment: {
                    calibrationId: "failed",
                    checkStability: "since-calibration",
                },
            },
        },
    ])
        assert.throws(() => parseWhatIf({ ...input, ...change }));
    for (const field of ["value", "U", "k", "lower", "upper", "point"])
        for (const value of [1e12 + 1, -1e12 - 1])
            assert.throws(() => parseWhatIf({ check: { ...check, [field]: value } }));
});
test("preview and proposal denominators exclude subnormal coverage and nonpositive or subnormal loads", () => {
    const check = { ...lab.checks[0], referenceId: "REFERENCE-1" };
    const proposal = {
        instrumentId: check.instrumentId,
        referenceId: check.referenceId,
        at: check.at,
        value: check.value,
        U: check.U,
        k: check.k,
        lower: check.lower,
        upper: check.upper,
        point: check.point,
        source: "Reference certificate 42",
    };
    for (const k of [Number.MIN_VALUE, 1e-300, 1e-13]) {
        assert.throws(() => parseWhatIf({ check: { ...check, k } }), /k/);
        assert.throws(() => parseCheckProposal({ ...proposal, k }), /k/);
    }
    for (const point of [-1, 0, Number.MIN_VALUE, 1e-300, 1e-13]) {
        assert.throws(() => parseWhatIf({ check: { ...check, point } }), /point/);
        assert.throws(() => parseCheckProposal({ ...proposal, point }), /point/);
    }
    assert.equal(parseWhatIf({ check: { ...check, k: 1e-12, point: 1e-12 } }).check?.k, 1e-12);
    assert.equal(parseCheckProposal({ ...proposal, k: 1e-12, point: 1e-12 }).point, 1e-12);
});
test("the onset key fits the 128-character containment column for every calibration id", () => {
    for (const length of [1, 40, 114, 115, 128]) {
        const id = "c".repeat(length);
        const key = onsetKey(id);
        assert(key.length <= 128, String(length));
        assert(key.startsWith("asfound-onset:"));
        assert.equal(key, onsetKey(id));
    }
    assert.notEqual(onsetKey("c".repeat(127) + "a"), onsetKey("c".repeat(127) + "b"));
    assert.equal(onsetKey("CAL-1"), "asfound-onset:CAL-1");
});
