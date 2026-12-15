import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { parseCase, previewCase } from "../src/case-import.js";
function fixture(name = "pressure") {
    return JSON.parse(readFileSync(new URL(`../../../../forge/test/fixtures/cases/${name}.json`, import.meta.url), "utf8"));
}
function decimalCase(value, asFound) {
    const instrumentId = "DMM-X";
    const unit = "V";
    const lot = "CELL-Y";
    const calibration = {
        instrumentId,
        unit,
        link: "offset",
        k: 2,
        asFoundU: 0,
        adjusted: false,
    };
    return {
        version: 1,
        caseId: "dc-voltage-01",
        title: "DC voltage",
        instruments: [{ id: instrumentId, kind: "instrument", unit }],
        calibrations: [
            {
                ...calibration,
                id: "JAN",
                at: "2026-01-01T00:00:00Z",
                result: "pass",
                asFound: 0,
            },
            {
                ...calibration,
                id: "MAR",
                at: "2026-03-01T00:00:00Z",
                result: "fail",
                asFound,
            },
        ],
        lots: [
            {
                id: lot,
                customer: "Cell test",
                shipped: true,
                specifications: [
                    {
                        instrumentId,
                        unit,
                        lower: 0,
                        upper: 0.3,
                        U: 0,
                        k: 2,
                        decisionRule: { kind: "simple" },
                    },
                ],
            },
        ],
        measurements: [
            { instrumentId, unit, id: "V1", lot, at: "2026-02-01T00:00:00Z", value },
        ],
        evidence: [],
    };
}
describe("independent case format", () => {
    test("a corrected decimal at the inclusive limit does not flag a shipped customer", () => {
        const input = decimalCase(0.1, -0.2);
        const spec = input.lots[0].specifications[0];
        for (const upper of [0.3, 0.30000000000000004]) {
            spec.upper = upper;
            const result = previewCase(parseCase(JSON.stringify(input)), "step")
                .lookBacks[0];
            assert.equal(result.counts["now fails"], 0);
            assert.deepEqual(result.customers, []);
        }
        spec.upper = 0.29999999999999993;
        const result = previewCase(parseCase(JSON.stringify(input)), "step")
            .lookBacks[0];
        assert.equal(result.counts["now fails"], 1);
        assert.deepEqual(result.customers, [
            { customer: "Cell test", lots: ["CELL-Y"] },
        ]);
    });
    test("accepts the exact half-width guard band but rejects a slightly wider band", () => {
        const input = decimalCase(0.2, 0);
        const spec = input.lots[0].specifications[0];
        spec.lower = 0.1;
        spec.decisionRule = { kind: "guarded", guardBand: 0.1 };
        const result = previewCase(parseCase(JSON.stringify(input)), "step")
            .lookBacks[0];
        assert.equal(result.counts["still conforms"], 1);
        spec.decisionRule.guardBand = 0.10000000000000002;
        assert.throws(() => parseCase(JSON.stringify(input)), /lots\[1\]\.specifications\[1\]\.decisionRule\.guardBand: exceeds half/);
    });
    const duplicateMembers = [
        [
            '"shipped":true',
            '"shipped":true,"\\u0073hipped":false',
            /lots\[1\]\.shipped/,
        ],
        [
            '"id":"PRS-READ-001"',
            '"id":"PRS-CERT-JAN","id":"PRS-READ-001"',
            /measurements\[1\]\.id/,
        ],
        [
            '"upper":101',
            '"upper":101,"upper":103',
            /lots\[1\]\.specifications\[1\]\.upper/,
        ],
        [
            '"guardBand":0.1',
            '"guardBand":0.2,"guardBand":0.1',
            /lots\[2\]\.specifications\[1\]\.decisionRule\.guardBand/,
        ],
        ['"version":1', '"version":2,"version":1', /version/],
    ];
    for (const [from, to, path] of duplicateMembers) {
        test(`rejects duplicate JSON member ${path.source}`, () => {
            const json = JSON.stringify(fixture());
            const duplicate = json.replace(from, to);
            assert.notEqual(duplicate, json);
            assert.throws(() => parseCase(duplicate), new RegExp(`${path.source}: duplicate JSON member`));
        });
    }
    test("accepts escaped quotes and JSON punctuation inside customer identifiers", () => {
        const input = fixture();
        const customer = 'Harbor "Components": \\ [1,2] {"shipped":false}';
        input.lots[0].customer = customer;
        const parsed = parseCase(`\uFEFF\n${JSON.stringify(input, null, 2)}`);
        assert.equal(parsed.lots[0].customer, customer);
    });
    test("previews an unseen pressure chain with recorded release and shipment evidence", () => {
        const input = fixture();
        const before = structuredClone(input);
        const preview = previewCase(parseCase(JSON.stringify(input)), "step");
        assert.equal(preview.caseId, "pressure-seal-2026");
        assert.equal(preview.source, "imported");
        assert.deepEqual(preview.counts, {
            instruments: 3,
            calibrations: 4,
            lots: 2,
            measurements: 3,
            evidence: 2,
        });
        assert.equal(preview.lookBacks.length, 1);
        assert.equal(preview.lookBacks[0].calibrationId, "PRS-FAILED-OCT");
        assert.equal(preview.lookBacks[0].counts["now fails"], 2);
        assert.equal(preview.lookBacks[0].counts["still conforms"], 1);
        assert.deepEqual(preview.lookBacks[0].customers, [
            { customer: "Harbor Components", lots: ["SEAL-2605-A"] },
        ]);
        assert.deepEqual(input, before);
    });
    test("previews a second unseen relative torque chain without source changes", () => {
        const preview = previewCase(parseCase(JSON.stringify(fixture("torque"))), "step");
        assert.deepEqual(preview.counts, {
            instruments: 3,
            calibrations: 4,
            lots: 2,
            measurements: 2,
            evidence: 2,
        });
        assert.equal(preview.lookBacks[0].counts["now fails"], 1);
        assert.equal(preview.lookBacks[0].counts["still conforms"], 1);
        assert.deepEqual(preview.lookBacks[0].customers, [
            { customer: "Northline Drives", lots: ["BOLT-2608-C"] },
        ]);
    });
    test("relative links can derive a comparison load from a reference nominal or earlier relative calibration", () => {
        const input = fixture("torque");
        delete input.calibrations[1].point;
        delete input.calibrations[2].point;
        const preview = previewCase(parseCase(JSON.stringify(input)), "step");
        assert.equal(preview.lookBacks[0].counts["now fails"], 1);
        assert.equal(preview.lookBacks[0].counts["still conforms"], 1);
    });
    test("rejects a case whose saved view would exceed the response budget", () => {
        const input = fixture();
        const transfer = input.calibrations[1];
        let parent = transfer.standardId;
        for (let index = 0; index < 78; index++) {
            const id = `LONG-REFERENCE-${index}-`.padEnd(128, "X");
            input.instruments.push({ id, kind: "instrument", unit: "kPa" });
            input.calibrations.push({
                ...transfer,
                id: `LONG-CAL-${index}`,
                standardId: parent,
                instrumentId: id,
                at: new Date(Date.UTC(2026, 2, index + 2, 8)).toISOString(),
            });
            parent = id;
        }
        input.lots[0].specifications[0].instrumentId = parent;
        input.measurements = Array.from({ length: 500 }, (_, index) => ({
            ...input.measurements[0],
            id: `LONG-READ-${index}`,
            instrumentId: parent,
            at: "2026-07-01T10:00:00.000Z",
        }));
        assert.throws(() => previewCase(parseCase(JSON.stringify(input)), "step"), /response size|calculation budget/i);
    });
    test("a reviewer changes an instrument identity through the file alone", () => {
        const original = JSON.stringify(fixture());
        const changed = JSON.parse(original.replaceAll("PRS-GAUGE-42", "REVIEWER-GAUGE-900"));
        const preview = previewCase(parseCase(JSON.stringify(changed)), "step");
        assert.equal(preview.instruments[2].id, "REVIEWER-GAUGE-900");
        assert.equal(preview.lookBacks[0].counts["now fails"], 2);
        assert.notEqual(preview.digest, previewCase(parseCase(JSON.stringify(fixture())), "step").digest);
    });
    test("a reviewer changes the calibration date and removes the chain from the suspect window", () => {
        const input = fixture();
        input.calibrations[1].at = "2025-12-01T08:00:00.000Z";
        const preview = previewCase(parseCase(JSON.stringify(input)), "step");
        assert.equal(Object.values(preview.lookBacks[0].counts).reduce((sum, count) => sum + count, 0), 0);
        assert.deepEqual(preview.lookBacks[0].customers, []);
    });
    test("a reviewer changes shipment status and recomputes the customer review list", () => {
        const input = fixture();
        input.lots[0].shipped = false;
        const preview = previewCase(parseCase(JSON.stringify(input)), "step");
        assert.equal(preview.lookBacks[0].counts["now fails"], 2);
        assert.deepEqual(preview.lookBacks[0].customers, []);
    });
    test("a reviewer changes release thresholds and obtains the expected recomputed verdicts", () => {
        const input = fixture();
        for (const lot of input.lots)
            lot.specifications[0].upper = 103;
        const preview = previewCase(parseCase(JSON.stringify(input)), "step");
        assert.equal(preview.lookBacks[0].counts["now fails"], 0);
        assert.equal(preview.lookBacks[0].counts["still conforms"], 3);
        assert.deepEqual(preview.lookBacks[0].customers, []);
    });
    test("all four reviewer edits compose in a single JSON file", () => {
        const input = JSON.parse(JSON.stringify(fixture()).replaceAll("PRS-GAUGE-42", "QA-GAUGE-300"));
        input.calibrations[1].at = "2026-03-03T08:00:00.000Z";
        input.lots[0].shipped = false;
        for (const lot of input.lots)
            lot.specifications[0].upper = 103;
        const preview = previewCase(parseCase(JSON.stringify(input)), "step");
        assert.equal(preview.instruments[2].id, "QA-GAUGE-300");
        assert.equal(preview.lookBacks[0].counts["still conforms"], 3);
        assert.equal(preview.lookBacks[0].counts["now fails"], 0);
        assert.deepEqual(preview.lookBacks[0].customers, []);
    });
    test("rejects branch-heavy evaluation and accepts the same chain with staggered calibrations", () => {
        const input = fixture();
        const transfer = input.calibrations[1];
        for (let index = 0; index < 14; index++) {
            const id = `REPEATED-REF-${index}`;
            input.instruments.push({ id, kind: "instrument", unit: "kPa" });
            input.calibrations.push({
                ...transfer,
                id: `REPEATED-CAL-${index}`,
                standardId: index ? `REPEATED-REF-${index - 1}` : transfer.standardId,
                instrumentId: id,
            });
        }
        const last = "REPEATED-REF-13";
        input.lots[0].specifications[0].instrumentId = last;
        input.measurements = Array.from({ length: 10 }, (_, index) => ({
            ...input.measurements[0],
            id: `CHAIN-READ-${index}`,
            instrumentId: last,
        }));
        assert.throws(() => previewCase(parseCase(JSON.stringify(input)), "step"), /(?:calibrations|measurements)\[\d+\].*calculation budget/i);
        for (let index = 0; index < 14; index++) {
            input.calibrations[4 + index].at =
                `2026-03-${String(index + 2).padStart(2, "0")}T08:00:00.000Z`;
        }
        const report = previewCase(parseCase(JSON.stringify(input)), "step")
            .lookBacks[0];
        assert.equal(Object.values(report.counts).reduce((sum, count) => sum + count, 0), 10);
    });
    const invalid = [
        [
            "unknown calibration instrument",
            (input) => {
                input.calibrations[1].instrumentId = "UNKNOWN";
            },
            /calibrations\[2\]\.instrumentId/,
        ],
        [
            "unknown parent",
            (input) => {
                input.calibrations[1].standardId = "UNKNOWN";
            },
            /calibrations\[2\]\.standardId/,
        ],
        [
            "cyclic ancestry",
            (input) => {
                input.calibrations[0].standardId = "PRS-GAUGE-42";
            },
            /calibrations\[\d+\].*(?:standardId|cycl|circular)/i,
        ],
        [
            "mismatched ancestry units",
            (input) => {
                input.instruments[0].unit = "Nm";
                input.calibrations[0].unit = "Nm";
                input.calibrations[3].unit = "Nm";
            },
            /calibrations\[2\].*(?:unit|standardId)/,
        ],
        [
            "mismatched measurement unit",
            (input) => {
                input.measurements[0].unit = "bar";
            },
            /measurements\[1\]\.unit/,
        ],
        [
            "mismatched specification unit",
            (input) => {
                input.lots[0].specifications[0].unit = "bar";
            },
            /lots\[1\]\.specifications\[1\]\.unit/,
        ],
        [
            "impossible calibration date",
            (input) => {
                input.calibrations[0].at = "2026-02-30T08:00:00.000Z";
            },
            /calibrations\[1\].*at/,
        ],
        [
            "impossible measurement date",
            (input) => {
                input.measurements[0].at = "2026-04-31T10:00:00.000Z";
            },
            /measurements\[1\].*at/,
        ],
        [
            "impossible evidence date",
            (input) => {
                input.evidence[0].at = "2026-11-31T13:00:00.000Z";
            },
            /evidence\[1\].*at/,
        ],
        [
            "duplicate measurement identity",
            (input) => {
                input.measurements[1].id = input.measurements[0].id;
            },
            /measurements\[2\].*id/,
        ],
        [
            "cross-collection duplicate identity",
            (input) => {
                input.evidence[0].id = input.instruments[0].id;
            },
            /evidence\[1\].*id/,
        ],
        [
            "missing as-left uncertainty",
            (input) => {
                delete input.calibrations[1].asLeftU;
            },
            /calibrations\[2\].*asLeft/,
        ],
        [
            "invalid guard band",
            (input) => {
                input.lots[1].specifications[0].decisionRule.guardBand = 3;
            },
            /lots\[2\]\.specifications\[1\].*guardBand/,
        ],
        [
            "relative calibration without a recorded comparison load",
            (input) => {
                input.calibrations[2].link = "relative";
                delete input.calibrations[2].point;
                input.calibrations.pop();
            },
            /calibrations\[3\]\.point/,
        ],
        [
            "bare relative instrument calibration without a comparison load",
            (input) => {
                input.calibrations[2].link = "relative";
                delete input.calibrations[2].standardId;
                input.calibrations[2].adjusted = false;
                delete input.calibrations[2].point;
            },
            /calibrations\[3\]\.point/,
        ],
        [
            "relative calibration with a negative derived comparison load",
            (input) => {
                input.instruments[0].nominal = -100;
                input.calibrations[1].link = "relative";
                delete input.calibrations[1].point;
            },
            /calibrations\[2\]\.point/,
        ],
        [
            "unknown measurement lot",
            (input) => {
                input.measurements[0].lot = "UNKNOWN";
            },
            /measurements\[1\]\.lot/,
        ],
        [
            "unknown evidence instrument",
            (input) => {
                input.evidence[0].instrumentId = "UNKNOWN";
            },
            /evidence\[1\]\.instrumentId/,
        ],
        [
            "unknown document field",
            (input) => {
                input.unrecognized = true;
            },
            /unrecognized/,
        ],
    ];
    for (const [label, change, message] of invalid) {
        test(`rejects ${label} with its collection row and field`, () => {
            const input = fixture();
            change(input);
            assert.throws(() => parseCase(JSON.stringify(input)), message);
        });
    }
});
