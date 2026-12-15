import assert from "node:assert/strict";
import { test } from "node:test";
import { lookBack } from "../../shared/engine.js";
import { sampleLab, SAMPLE_FAILURE, SAMPLE_THERMAL_FAILURE, SAMPLE_V3_FAILURE, sampleLabThermal, sampleLabV3, } from "../../shared/sample-lab.js";
import { verifyFigures } from "../../shared/verify-figures.js";
import { verifyFigures as forgeVerifyFigures } from "../src/generated/shared/verify-figures.js";
const MODELS = ["step", "linear", "bounded"];
function allFigures(report) {
    const totals = {
        measurements: report.results.length,
        lots: report.lots.length,
        customers: report.customers.length,
        heldLots: report.held.length,
        instruments: new Set(report.exposures.map((scope) => scope.instrumentId))
            .size,
    };
    const figures = [
        ...Object.entries(report.counts).map(([verdict, value]) => ({
            kind: "overall-count",
            verdict,
            value,
        })),
        ...Object.entries(totals).map(([field, value]) => ({
            kind: "total",
            field,
            value,
        })),
    ];
    for (const model of MODELS)
        for (const verdict of ["conforms", "fails", "indeterminate"])
            figures.push({
                kind: "model-count",
                model,
                verdict,
                value: report.results.filter((row) => row.models[model].verdict === verdict).length,
            });
    for (const row of report.results) {
        const { measurementId, unit } = row;
        for (const field of ["value", "lower", "upper", "U"])
            figures.push({
                kind: "measurement",
                measurementId,
                field,
                unit,
                value: row[field],
            });
        figures.push({
            kind: "measurement",
            measurementId,
            field: "k",
            unit: "1",
            value: row.k,
        });
        if (row.decisionRule.kind === "guarded")
            figures.push({
                kind: "measurement",
                measurementId,
                field: "guardBand",
                unit,
                value: row.decisionRule.guardBand,
            });
        for (const model of MODELS)
            for (const field of ["bias", "corrected", "interval", "U"])
                for (const end of [0, 1])
                    figures.push({
                        kind: "model",
                        measurementId,
                        model,
                        field,
                        end,
                        unit,
                        value: row.models[model][field][end],
                    });
    }
    return figures;
}
test("shared and Forge-compiled figure verifiers agree on every sample, policy and request shape", () => {
    let reports = 0;
    let matches = 0;
    for (const [lab, failure] of [
        [sampleLab(), SAMPLE_FAILURE],
        [sampleLabV3(), SAMPLE_V3_FAILURE],
        [sampleLabThermal(), SAMPLE_THERMAL_FAILURE],
    ]) {
        for (const policy of MODELS) {
            const report = lookBack(lab, failure, policy);
            const figures = allFigures(report);
            const requests = [
                { hash: report.hash, policy, figures },
                {
                    hash: report.hash,
                    policy,
                    figures: figures.map((figure, index) => index % 7 === 0
                        ? { ...figure, value: figure.value + 1 }
                        : figure),
                },
                { hash: report.hash, policy, figures: [...figures, figures[0]] },
                { hash: "0".repeat(64), policy, figures },
                {
                    hash: report.hash,
                    policy: MODELS.find((model) => model !== policy),
                    figures,
                },
                { hash: report.hash, policy, figures: [] },
                { hash: report.hash, policy, figures: [{ ...figures[0], extra: 1 }] },
                { hash: report.hash, policy },
            ];
            for (const draft of requests)
                assert.deepEqual(forgeVerifyFigures(report, draft), verifyFigures(report, draft));
            const result = verifyFigures(report, requests[0]);
            assert.equal(result.ok, true);
            assert.equal(result.checked, figures.length);
            reports++;
            matches += result.checked;
        }
    }
    assert.deepEqual({ reports, matches }, { reports: 9, matches: 13_326 });
});
