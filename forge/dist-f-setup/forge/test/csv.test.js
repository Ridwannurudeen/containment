import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sampleLab, SAMPLES, } from "../../shared/sample-lab.js";
import { sampleRecords as seedRecords } from "../src/service.js";
import { CSV_HEADER, parseMeasurementCsv } from "../ui/src/csv.js";
// These fixtures model a site created with mass-v2, the previous default sample.
const sampleRecords = (sample = SAMPLES["mass-v2"]) => seedRecords(sample);
const AT = "2026-10-05T09:00:00.000Z";
const ROW = `IMPORT-01,BAL-01,${AT},100001,2289`;
function csv(row = ROW) {
    return `${CSV_HEADER}\n${row}`;
}
describe("measurement CSV import", () => {
    test("imports the sample measurements with the original release agreement", () => {
        const records = sampleRecords();
        const before = structuredClone(records);
        const lab = sampleLab();
        const text = [
            CSV_HEADER,
            ...lab.measurements.map((row) => [row.id, row.instrumentId, row.at, row.value, row.lot].join(",")),
        ].join("\n");
        assert.deepEqual(parseMeasurementCsv(text, records), lab.measurements);
        assert.deepEqual(records, before);
    });
    test("inherits simple acceptance, coverage and shipment fields without defaults", () => {
        const records = sampleRecords();
        const lot = records.find((record) => record.kind === "lot" && record.data.id === "2289");
        assert.equal(lot.kind, "lot");
        if (lot.kind !== "lot")
            throw new Error("Expected a lot fixture");
        lot.data.customer = 'Fictional Customer "A", Example';
        lot.data.shipped = false;
        const spec = lot.data.specifications.find((item) => item.instrumentId === "BAL-01");
        Object.assign(spec, {
            lower: 99_800,
            upper: 100_200,
            U: 0.6,
            k: 3,
            decisionRule: { kind: "simple" },
        });
        const [row] = parseMeasurementCsv(csv(), records);
        assert.deepEqual(row, {
            id: "IMPORT-01",
            instrumentId: "BAL-01",
            at: AT,
            value: 100001,
            lower: 99_800,
            upper: 100_200,
            U: 0.6,
            k: 3,
            decisionRule: { kind: "simple" },
            lot: "2289",
            customer: lot.data.customer,
            shipped: false,
        });
    });
    test("accepts a BOM, CRLF, quoted cells and reordered exact headers", () => {
        const text = `\uFEFF"lot",value,at,instrumentId,id\r\n"2289","+1.00001e5","${AT}","BAL-01","IMPORT-01"\r\n`;
        assert.deepEqual(parseMeasurementCsv(text, sampleRecords()), parseMeasurementCsv(csv(), sampleRecords()));
    });
    test("accepts zero, signed and fractional finite decimal values", () => {
        for (const [source, value] of [
            ["0", 0],
            ["-0.25", -0.25],
            ["+.5", 0.5],
            ["1.", 1],
            [" 12.5 ", 12.5],
            ["1e-3", 0.001],
        ]) {
            const [row] = parseMeasurementCsv(csv(`IMPORT-01,BAL-01,${AT},${source},2289`), sampleRecords());
            assert.equal(row.value, value);
        }
    });
    test("rejects empty files and headers without measurement data", () => {
        for (const text of ["", "\uFEFF", CSV_HEADER, `${CSV_HEADER}\r\n`])
            assert.throws(() => parseMeasurementCsv(text, sampleRecords()), /Row [12]:.*(header|measurement row)/);
    });
    test("rejects missing, duplicate, extra and nonexact headers", () => {
        for (const header of [
            "id,instrumentId,at,value",
            "id,instrumentId,at,value,lot,customer",
            "id,instrumentId,at,value,value",
            "ID,instrumentId,at,value,lot",
            " id,instrumentId,at,value,lot",
            "id,instrumentId,at,value,decisionRule",
        ])
            assert.throws(() => parseMeasurementCsv(`${header}\n${ROW}`, sampleRecords()), /Row 1:.*header/);
    });
    test("rejects an invalid later row without returning partial results", () => {
        const records = sampleRecords();
        const before = structuredClone(records);
        assert.throws(() => parseMeasurementCsv(`${csv()}\nIMPORT-02,BAL-01,${AT},,2289`, records), /Row 3:.*value/);
        assert.deepEqual(records, before);
    });
    test("rejects duplicate measurement ids with the source row number", () => {
        assert.throws(() => parseMeasurementCsv(`${csv()}\n${ROW}`, sampleRecords()), /Row 3:.*[Dd]uplicate.*id/);
    });
    test("rejects inconsistent columns and blank records", () => {
        for (const row of [`IMPORT-01,BAL-01,${AT},100001`, `${ROW},extra`, ""])
            assert.throws(() => parseMeasurementCsv(`${csv()}\n${row}\n`, sampleRecords()), /Row 3:.*column/);
    });
    test("rejects malformed or unterminated CSV quoting", () => {
        for (const row of [
            `"IMPORT-01,BAL-01,${AT},100001,2289`,
            `IMP"ORT-01,BAL-01,${AT},100001,2289`,
            `"IMPORT-01"x,BAL-01,${AT},100001,2289`,
            `"IMPORT-01" ,BAL-01,${AT},100001,2289`,
        ])
            assert.throws(() => parseMeasurementCsv(csv(row), sampleRecords()), /Row 2:.*quot/);
    });
    test("parses escaped quotes and commas as one cell before rejecting unsafe ids", () => {
        for (const row of [
            `"IMPORT,""01""",BAL-01,${AT},100001,2289`,
            `"IMPORT,01",BAL-01,${AT},100001,2289`,
        ])
            assert.throws(() => parseMeasurementCsv(csv(row), sampleRecords()), /Row 2:.*[Ii]nvalid id/);
    });
    test("tracks physical row numbers through quoted line breaks", () => {
        const text = `${CSV_HEADER}\r\nIMPORT-01,BAL-01,"${AT}\r\n",100001,2289\r\n${ROW}`;
        assert.throws(() => parseMeasurementCsv(text, sampleRecords()), /Row 2:.*[Ii]nvalid at/);
        const header = `"id\r\n",instrumentId,at,value,lot\r\n${ROW}`;
        assert.throws(() => parseMeasurementCsv(header, sampleRecords()), /Row 1:.*header/);
        const continued = `${CSV_HEADER}\r\nIMPORT-01,BAL-01,${AT},"100001\r\n",2289\r\n${ROW}`;
        assert.throws(() => parseMeasurementCsv(continued, sampleRecords()), /Row 4:.*[Dd]uplicate.*id/);
    });
    test("rejects nonfinite, blank, nondecimal and formula values", () => {
        for (const value of [
            "",
            " ",
            "NaN",
            "Infinity",
            "-Infinity",
            "1e309",
            "0x10",
            "1_000",
            "=1+2",
            "@SUM(A1)",
            "+SUM(A1)",
            "-SUM(A1)",
            "1.5mg",
            '"1,000"',
        ])
            assert.throws(() => parseMeasurementCsv(csv(`IMPORT-01,BAL-01,${AT},${value},2289`), sampleRecords()), /Row 2:.*value/);
    });
    test("rejects formulas, whitespace, path fragments and oversized ids", () => {
        for (const id of [
            "=SUM(A1)",
            "+IMPORT-01",
            "-IMPORT-01",
            "@IMPORT-01",
            " IMPORT-01",
            "../IMPORT-01",
            "IMPORT/01",
            "IMPORT\t01",
            "x".repeat(129),
        ])
            assert.throws(() => parseMeasurementCsv(csv(`${id},BAL-01,${AT},100001,2289`), sampleRecords()), /Row 2:.*[Ii]nvalid id/);
    });
    test("rejects invalid full timestamps through the measurement schema", () => {
        for (const at of [
            "2026-10-05",
            "2026-10-05T09:00:00",
            "2026-02-30T09:00:00Z",
        ])
            assert.throws(() => parseMeasurementCsv(csv(`IMPORT-01,BAL-01,${at},100001,2289`), sampleRecords()), /Row 2:.*[Ii]nvalid at/);
    });
    test("rejects unknown instruments and lots instead of inventing release evidence", () => {
        for (const [row, message] of [
            [`IMPORT-01,UNKNOWN,${AT},100001,2289`, /instrument/],
            [`IMPORT-01,BAL-01,${AT},100001,UNKNOWN`, /lot/],
            [`IMPORT-01,=BAD,${AT},100001,2289`, /instrument/],
            [`IMPORT-01,BAL-01,${AT},100001,=BAD`, /lot/],
        ])
            assert.throws(() => parseMeasurementCsv(csv(row), sampleRecords()), (error) => error instanceof Error &&
                /Row 2:/.test(error.message) &&
                message.test(error.message));
    });
    test("rejects a known instrument without a specification for the selected lot", () => {
        const records = sampleRecords();
        const lot = records.find((record) => record.kind === "lot" && record.data.id === "2289");
        if (lot.kind !== "lot")
            throw new Error("Expected a lot fixture");
        lot.data.specifications = lot.data.specifications.filter((spec) => spec.instrumentId !== "BAL-01");
        assert.throws(() => parseMeasurementCsv(csv(), records), /Row 2:.*specification/);
        lot.data.instrumentIds = lot.data.instrumentIds.filter((id) => id !== "BAL-01");
        assert.throws(() => parseMeasurementCsv(csv(), records), /Row 2:.*(lot|specification)/);
    });
    test("rejects invalid stored release specifications rather than supplying defaults", () => {
        const records = sampleRecords();
        const lot = records.find((record) => record.kind === "lot" && record.data.id === "2289");
        if (lot.kind !== "lot")
            throw new Error("Expected a lot fixture");
        lot.data.specifications[0].k = 0;
        assert.throws(() => parseMeasurementCsv(csv(), records), /Row 2:.*[Ii]nvalid k/);
    });
    test("rejects ambiguous instrument, lot or specification records", () => {
        for (const kind of ["instrument", "lot", "specification"]) {
            const records = sampleRecords();
            if (kind === "specification") {
                const lot = records.find((record) => record.kind === "lot" && record.data.id === "2289");
                if (lot.kind !== "lot")
                    throw new Error("Expected a lot fixture");
                lot.data.specifications.push({ ...lot.data.specifications[0] });
            }
            else {
                const record = records.find((item) => item.kind === kind &&
                    item.data.id === (kind === "lot" ? "2289" : "BAL-01"));
                records.push(structuredClone(record));
            }
            assert.throws(() => parseMeasurementCsv(csv(), records), /Row 2:.*[Aa]mbiguous/);
        }
    });
    test("accepts exactly 500 rows and rejects row 501", () => {
        const rows = Array.from({ length: 501 }, (_, index) => `IMPORT-${index},BAL-01,${AT},100001,2289`);
        assert.equal(parseMeasurementCsv([CSV_HEADER, ...rows.slice(0, 500)].join("\n"), sampleRecords()).length, 500);
        assert.throws(() => parseMeasurementCsv([CSV_HEADER, ...rows].join("\n"), sampleRecords()), /500 measurement rows/);
    });
    test("bounds UTF-8 bytes before parsing, including multibyte input", () => {
        const text = csv();
        const remaining = 256 * 1024 - new TextEncoder().encode(text).length;
        const exact = text.replace("100001", `${" ".repeat(remaining)}100001`);
        assert.equal(new TextEncoder().encode(exact).length, 256 * 1024);
        assert.equal(parseMeasurementCsv(exact, sampleRecords()).length, 1);
        for (const oversized of [`${exact} `, "\u00e9".repeat(128 * 1024 + 1)])
            assert.throws(() => parseMeasurementCsv(oversized, sampleRecords()), /256 KiB/);
    });
});
