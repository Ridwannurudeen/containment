import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { flagged } from "../../shared/engine.js";
import { SAMPLE_V3_ONSET_AMENDMENT, SAMPLES } from "../../shared/sample-lab.js";
import { reportForCalibration } from "../src/core.js";
import { sampleRecords } from "../src/service.js";
import { parseMeasurementCsv } from "../ui/src/csv.js";
const doc = readFileSync(new URL("../../../../docs/numbers.md", import.meta.url), "utf8");
const sample = SAMPLES["mass-v3"];
const records = sampleRecords(sample);
const failure = records.find((record) => record.data.id === sample.failureId);
assert.ok(failure?.kind === "calibration");
const event = sample.events.find((entry) => entry.kind === "asset tag");
assert.ok(event);
const policy = "step";
/** The failed calibration as a second person's approval leaves it: the July ticket's date saved. */
const savedFailure = {
    ...failure.data,
    savedOnset: {
        date: event.at,
        issueId: "10001",
        issueKey: "FICTIONAL-1",
        proposedBy: "fictional-proposer",
        approvedBy: "fictional-approver",
    },
};
const LOTS = ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"];
const short = (customer) => customer.replace("Fictional Customer ", "");
/** The table under `heading`: first cell to the remaining cells. */
function table(heading, headers) {
    const start = doc.indexOf(`\n## ${heading}\n`);
    assert.notEqual(start, -1, `docs/numbers.md has no "## ${heading}"`);
    const end = doc.indexOf("\n## ", start + 1);
    const [header, , ...rows] = doc
        .slice(start, end === -1 ? undefined : end)
        .split("\n")
        .filter((line) => line.startsWith("|"))
        .map((line) => line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim().replaceAll("*", "")));
    assert.deepEqual(header, headers, `${heading} column headings`);
    const values = new Map(rows.map(([label, ...cells]) => [label, cells]));
    assert.equal(values.size, rows.length, `${heading} has duplicate row labels`);
    return values;
}
/** The exact export under `heading`, read from the document's csv block. */
function exportUnder(heading) {
    const start = doc.indexOf(`\n## ${heading}\n`);
    assert.notEqual(start, -1, `docs/numbers.md has no "## ${heading}"`);
    const match = /```csv\n([\s\S]*?)```/.exec(doc.slice(start));
    assert.ok(match, `docs/numbers.md has no csv block under "${heading}"`);
    return match[1].trim();
}
const correctedExport = () => exportUnder("Corrected export");
function figures(report, measurements) {
    const rows = report.results.filter(flagged);
    return [
        measurements,
        report.results.length,
        report.counts["still conforms"],
        report.counts["now fails"],
        report.counts.indeterminate,
        report.counts["not made worse"] + report.counts["not accepted at release"],
        rows.length,
        ...LOTS.map((lot) => rows.filter((row) => row.lot === lot).length),
        report.customers.map((entry) => short(entry.customer)).join(", ") || "none",
        report.held.join(", ") || "none",
    ].map(String);
}
const LABELS = [
    "Measurements",
    "In scope",
    "Still conform",
    "Now fail",
    "Indeterminate",
    "Other verdicts",
    "Require review",
    ...LOTS.map((lot) => `${lot} requiring review`),
    "Shipped customers requiring review",
    "Unshipped lots requiring review",
];
function corrected(csv = correctedExport()) {
    const lab = sample.lab();
    const rows = parseMeasurementCsv(csv, records);
    for (const row of rows) {
        const index = lab.measurements.findIndex((entry) => entry.id === row.id);
        assert.notEqual(index, -1, `${row.id} amends an existing measurement`);
        lab.measurements[index] = row;
    }
    return { lab, rows };
}
describe("authoritative mass-v3 numbers", () => {
    test("the documented inputs match the seeded calibration and preview event", () => {
        assert.deepEqual([...table("Assessment inputs", ["Input", "Value"])], [
            ["Failed standard", [failure.data.instrumentId]],
            ["Failed calibration (UTC)", [failure.data.at]],
            ["As-found error (mg)", [String(failure.data.asFound)]],
            ["Policy", ["Step"]],
            ["Asset-tag event", [event.id]],
            ["Preview onset (UTC)", [event.at]],
            ["Saved onset (UTC)", [event.at]],
        ]);
        assert.equal(event.id, "EV-0714-TAG");
        assert.equal(event.at, "2026-07-14T09:00:00.000Z");
        assert.equal(event.instrumentId, failure.data.instrumentId);
    });
    test("every figure in the table is recomputed from the engine", () => {
        const baseLab = sample.lab();
        const amended = corrected().lab;
        const saved = corrected(exportUnder("Saved-onset amendment")).lab;
        const columns = [
            figures(reportForCalibration(baseLab, failure.data, policy), baseLab.measurements.length),
            figures(reportForCalibration(baseLab, failure.data, policy, {
                pinnedOnset: event.at,
            }), baseLab.measurements.length),
            figures(reportForCalibration(amended, failure.data, policy), amended.measurements.length),
            // The saved onset reaches the report through the calibration, not an option.
            figures(reportForCalibration(baseLab, savedFailure, policy), baseLab.measurements.length),
            figures(reportForCalibration(saved, savedFailure, policy), saved.measurements.length),
        ];
        const rows = table("Results", [
            "Figure",
            "Baseline",
            "July 14 preview",
            "Corrected export",
            "July 14 saved",
            "Saved, amended export",
        ]);
        assert.deepEqual([...rows.keys()], LABELS);
        LABELS.forEach((label, index) => assert.deepEqual(rows.get(label), columns.map((column) => column[index]), label));
    });
    test("the lot table matches the sample's customers and shipments", () => {
        const lots = table("Lots", ["Lot", "Customer", "Shipment"]);
        assert.deepEqual([...lots.keys()], LOTS);
        const measurements = sample.lab().measurements;
        assert.deepEqual([...new Set(measurements.map((row) => row.lot))].sort(), LOTS);
        for (const lot of LOTS) {
            for (const row of measurements.filter((entry) => entry.lot === lot))
                assert.deepEqual(lots.get(lot), [
                    short(row.customer),
                    row.shipped ? "shipped" : "unshipped",
                ]);
        }
    });
    test("the raw fixture evidence hashes match the versioned reports", () => {
        const baseLab = sample.lab();
        const reports = new Map([
            ["Baseline", reportForCalibration(baseLab, failure.data, policy)],
            [
                "July 14 preview",
                reportForCalibration(baseLab, failure.data, policy, {
                    pinnedOnset: event.at,
                }),
            ],
            [
                "Corrected export",
                reportForCalibration(corrected().lab, failure.data, policy),
            ],
        ]);
        const hashes = table("Raw fixture evidence hashes", ["Scenario", "Earlier hash", "Version 2 hash"]);
        assert.deepEqual([...hashes.keys()], [...reports.keys()]);
        for (const [scenario, report] of reports) {
            const [earlier, current] = hashes.get(scenario);
            assert.match(earlier, /^`[a-f0-9]{64}`$/);
            assert.notEqual(earlier, current);
            assert.equal(current, `\`${report.hash}\``);
            assert.equal(report.calculationSemanticsVersion, 2);
        }
    });
    test("the corrected export swaps the recorded values of GP-BAL01-03 and GP-BAL01-20 only", () => {
        const original = sample.lab().measurements;
        const { lab, rows } = corrected();
        assert.deepEqual(rows.map((row) => row.id), ["GP-BAL01-03", "GP-BAL01-20"]);
        const [first, second] = rows.map((row) => original.find((entry) => entry.id === row.id));
        assert.deepEqual(rows.map((row) => row.value), [second.value, first.value]);
        const before = table("Corrected export", [
            "Measurement",
            "At",
            "Lot",
            "Recorded (mg)",
            "Corrected (mg)",
        ]);
        assert.deepEqual([...before.keys()], ["GP-BAL01-03", "GP-BAL01-20"]);
        for (const [index, row] of rows.entries()) {
            const was = [first, second][index];
            assert.deepEqual(before.get(row.id), [
                was.at,
                was.lot,
                String(was.value),
                String(row.value),
            ]);
            assert.deepEqual(row, { ...was, value: row.value });
        }
        assert.equal(lab.measurements.filter((row, index) => JSON.stringify(row) !== JSON.stringify(original[index])).length, 2);
    });
});
describe("saved-onset amendment pair", () => {
    test("the documented export exchanges the values of the sample pair, both after the saved onset", () => {
        const original = sample.lab().measurements;
        const { lab, rows } = corrected(exportUnder("Saved-onset amendment"));
        assert.deepEqual(rows.map((row) => row.id), [...SAMPLE_V3_ONSET_AMENDMENT]);
        const [first, second] = rows.map((row) => original.find((entry) => entry.id === row.id));
        assert.deepEqual(rows.map((row) => row.value), [second.value, first.value]);
        for (const row of [first, second])
            assert.ok(row.at > event.at, row.id);
        assert.notEqual(first.lot, second.lot);
        const exported = table("Saved-onset amendment", [
            "Measurement",
            "At",
            "Lot",
            "Recorded (mg)",
            "Amended (mg)",
        ]);
        assert.deepEqual([...exported.keys()], rows.map((row) => row.id));
        for (const [index, row] of rows.entries())
            assert.deepEqual(exported.get(row.id), [
                [first, second][index].at,
                [first, second][index].lot,
                String([first, second][index].value),
                String(row.value),
            ]);
        assert.equal(lab.measurements.filter((row, index) => JSON.stringify(row) !== JSON.stringify(original[index])).length, 2);
    });
    test("under the saved onset the pair keeps the totals and moves a flagged result into the held lot", () => {
        const base = reportForCalibration(sample.lab(), savedFailure, policy);
        const swapped = reportForCalibration(corrected(exportUnder("Saved-onset amendment")).lab, savedFailure, policy);
        assert.deepEqual(swapped.counts, base.counts);
        const flaggedIds = (report) => report.results.filter(flagged).map((row) => row.measurementId).sort();
        assert.notDeepEqual(flaggedIds(swapped), flaggedIds(base));
        assert.deepEqual(flaggedIds(swapped).filter((id) => !flaggedIds(base).includes(id)), ["GP-BAL03-06"]);
        assert.deepEqual(flaggedIds(base).filter((id) => !flaggedIds(swapped).includes(id)), ["GP-BAL03-03"]);
    });
    test("the earlier BAL-01 pair changes nothing once the onset is saved, which is why a new pair exists", () => {
        const base = reportForCalibration(sample.lab(), savedFailure, policy);
        const swapped = reportForCalibration(corrected().lab, savedFailure, policy);
        assert.deepEqual(swapped.counts, base.counts);
        assert.deepEqual(swapped.results.filter(flagged).map((row) => row.measurementId).sort(), base.results.filter(flagged).map((row) => row.measurementId).sort());
    });
});
