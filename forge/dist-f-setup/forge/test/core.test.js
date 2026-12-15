import assert from "node:assert/strict";
import { test } from "node:test";
import { reportForCalibration } from "../src/core.js";
const START = "2026-01-01T00:00:00.000Z";
const BEFORE = "2026-01-06T00:00:00.000Z";
const FAILED = "2026-01-10T00:00:00.000Z";
const AFTER = "2026-01-11T00:00:00.000Z";
function calibrationLab() {
    const calibration = {
        id: "failed",
        instrumentId: "B",
        at: FAILED,
        standardId: "R50",
        link: "relative",
        result: "fail",
        asFound: 1,
        asFoundU: 0.2,
        k: 2,
        adjusted: true,
        asLeft: 0,
        asLeftU: 0.1,
    };
    const lab = {
        instruments: [
            { id: "R100", kind: "standard", nominal: 100_000, unit: "mg" },
            { id: "R50", kind: "standard", nominal: 50_000, unit: "mg" },
            { id: "B", kind: "instrument", unit: "mg" },
        ],
        calibrations: [
            ...["R100", "R50"].map((instrumentId) => ({
                id: instrumentId,
                instrumentId,
                at: START,
                link: "offset",
                result: "pass",
                asFound: 0,
                asFoundU: 0,
            })),
            {
                ...calibration,
                id: "previous",
                at: START,
                standardId: "R100",
                result: "pass",
                asFound: 0,
            },
            calibration,
        ],
        measurements: [
            {
                id: "before",
                instrumentId: "B",
                at: BEFORE,
                value: 100_000,
                lower: 99_998.5,
                upper: 100_001.5,
                U: 0.1,
                decisionRule: { kind: "simple" },
                lot: "LOT-1",
            },
        ],
    };
    return { lab, calibration };
}
test("selected comparison load converts parent g to instrument mg", () => {
    const { lab, calibration } = calibrationLab();
    lab.instruments[1].unit = "g";
    lab.instruments[1].nominal = 100;
    calibration.point = 100;
    const report = reportForCalibration(lab, calibration, "step");
    assert.equal(report.failure.point, 100_000);
    // +1 mg at 100 g remains +1 mg at a 100,000 mg reading, not +1,000 mg.
    assert.deepEqual(report.results[0].models.step.bias, [1, 1]);
    assert.ok(report.results[0].models.linear.bias.every((bias) => Math.abs(bias - 5 / 9) < 1e-12));
    assert.deepEqual(report.results[0].models.bounded.bias, [0, 1]);
    assert.equal(report.results[0].overall, "still conforms");
    assert.match(report.assumptions.join("\n"), /comparison load 100 g \(explicit\)/);
});
for (const source of [
    "parent nominal",
    "child nominal",
    "parent calibration load",
]) {
    test(`selected comparison load uses its own ${source} default instead of the previous calibration`, () => {
        const { lab, calibration } = calibrationLab();
        if (source !== "parent nominal") {
            lab.instruments[1] = { id: "R50", kind: "instrument", unit: "g" };
            if (source === "child nominal")
                lab.instruments[2].nominal = 50_000;
            else {
                Object.assign(lab.calibrations[1], {
                    standardId: "R100",
                    link: "relative",
                    point: 50_000,
                    adjusted: true,
                    asLeft: 0,
                    asLeftU: 0,
                });
            }
        }
        const report = reportForCalibration(lab, calibration, "step");
        assert.equal(report.failure.point, 50_000);
        // The failed comparison is at 50 g; +1 mg scales to +2 mg at 100 g.
        assert.deepEqual(report.results[0].models.step.bias, [2, 2]);
        assert.ok(report.results[0].models.linear.bias.every((bias) => Math.abs(bias - 10 / 9) < 1e-12));
        assert.deepEqual(report.results[0].models.bounded.bias, [0, 2]);
        assert.equal(report.results[0].overall, "now fails");
        assert.match(report.assumptions.join("\n"), new RegExp(`defaulted from ${source === "child nominal" ? "B nominal" : `R50 ${source === "parent nominal" ? "nominal" : "calibration load"}`}`));
    });
}
test("selected failed adjustment closes its suspect window and retains as-left evidence", () => {
    const { lab, calibration } = calibrationLab();
    calibration.asFound = 10;
    lab.measurements.push({ ...lab.measurements[0], id: "after", at: AFTER });
    const before = structuredClone(lab);
    const report = reportForCalibration(lab, calibration, "step");
    assert.equal(report.exposures[0].to, FAILED);
    assert.deepEqual(report.results.map((row) => row.measurementId), ["before"]);
    assert.equal(report.results[0].overall, "now fails");
    assert.match(report.assumptions.join("\n"), /failed:.*adjusted: true; as-left 0 ± 0\.1/);
    assert.doesNotMatch(report.exposures[0].note, /another as-found/);
    assert.deepEqual(lab, before);
});
test("selected comparison retains its reference error and uncertainty as a single observation", () => {
    const { lab, calibration } = calibrationLab();
    lab.calibrations[1].asFound = 2;
    lab.calibrations[1].asFoundU = 0.3;
    calibration.link = "offset";
    lab.calibrations[2].link = "offset";
    const report = reportForCalibration(lab, calibration, "step");
    const row = report.results[0];
    // R50 reports -2 mg; +1 mg against it is -1 mg, with independent U components.
    assert.deepEqual(row.models.step.bias, [-1, -1]);
    assert.ok(Math.abs(row.models.step.U[0] - Math.hypot(0.1, 0.2, 0.3)) < 1e-12);
    assert.deepEqual(row.models.bounded.bias, [-1, 0]);
});
test("a workflow failure retains a passing row's reset boundary without a reference link", () => {
    const { lab, calibration } = calibrationLab();
    calibration.standardId = undefined;
    calibration.result = "pass";
    calibration.adjusted = false;
    calibration.asLeft = undefined;
    calibration.asLeftU = undefined;
    calibration.point = 50_000;
    lab.measurements.push({ ...lab.measurements[0], id: "after", at: AFTER });
    const report = reportForCalibration(lab, calibration, "step");
    assert.equal(report.exposures[0].to, FAILED);
    assert.deepEqual(report.results.map((row) => row.measurementId), ["before"]);
    assert.deepEqual(report.results[0].models.step.bias, [2, 2]);
});
test("the preserved post-adjustment residual and uncertainty participate in the hash", () => {
    const { lab, calibration } = calibrationLab();
    const original = reportForCalibration(lab, calibration, "step");
    calibration.asLeft = 0.4;
    const residual = reportForCalibration(lab, calibration, "step");
    assert.notEqual(residual.hash, original.hash);
    calibration.asLeftU = 0.5;
    assert.notEqual(reportForCalibration(lab, calibration, "step").hash, residual.hash);
});
test("the selected calibration is validated before its comparison is evaluated", () => {
    for (const change of [
        { standardId: "unknown" },
        { asLeftU: -1 },
        { point: 0 },
    ]) {
        const { lab, calibration } = calibrationLab();
        Object.assign(calibration, change);
        assert.throws(() => reportForCalibration(lab, calibration, "step"), /calibration failed:/);
    }
});
test("a selected comparison whose parent and instrument units cannot convert is rejected", () => {
    const { lab, calibration } = calibrationLab();
    lab.instruments[1].unit = "mm";
    calibration.point = 100;
    assert.throws(() => reportForCalibration(lab, calibration, "step"), /calibration failed.*mm.*mg.*convert/);
});
test("accepted stability applies only to its assessment and explicit preview options override without mutation", () => {
    const { lab, calibration } = calibrationLab();
    lab.instruments.push({ id: "C", kind: "instrument", unit: "mg" });
    lab.calibrations.push({
        id: "child",
        instrumentId: "C",
        standardId: "B",
        at: "2026-01-04T00:00:00.000Z",
        link: "relative",
        point: 100_000,
        result: "pass",
        asFound: 0,
        asFoundU: 0.1,
        k: 2,
        adjusted: true,
        asLeft: 0,
        asLeftU: 0.1,
    });
    lab.measurements[0].instrumentId = "C";
    lab.checks = [
        {
            id: "accepted",
            instrumentId: "C",
            referenceId: "R100",
            at: "2026-01-08T00:00:00.000Z",
            value: 0,
            U: 0.1,
            k: 2,
            lower: -1,
            upper: 1,
            point: 100_000,
        },
    ];
    Object.assign(lab.checks[0], {
        source: "Independent reference certificate",
        assessment: {
            calibrationId: "another",
            checkStability: "since-calibration",
        },
    });
    const ordinary = reportForCalibration(lab, calibration, "bounded");
    assert.doesNotMatch(ordinary.assumptions.join("\n"), /Check stability since calibration/);
    Object.assign(lab.checks[0], {
        assessment: {
            calibrationId: calibration.id,
            checkStability: "since-calibration",
        },
    });
    const before = structuredClone(lab);
    const stored = reportForCalibration(lab, calibration, "bounded");
    assert.match(stored.assumptions.join("\n"), /Check stability since calibration/);
    assert.deepEqual(stored.stableChecks, ["accepted"]);
    assert.deepEqual(reportForCalibration(lab, calibration, "bounded", {}), stored);
    const overridden = reportForCalibration(lab, calibration, "bounded", {
        checkStability: undefined,
        pinnedOnset: BEFORE,
    });
    assert.equal(overridden.pinnedOnset, BEFORE);
    assert.doesNotMatch(overridden.assumptions.join("\n"), /Check stability since calibration/);
    assert.notEqual(overridden.hash, stored.hash);
    assert.deepEqual(lab, before);
    assert.deepEqual(reportForCalibration(lab, calibration, "bounded"), stored);
});
