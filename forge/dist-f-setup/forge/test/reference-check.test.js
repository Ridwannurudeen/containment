import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MASS_V3_REFERENCE, referenceAgreement } from "../src/reference-check.js";
const csv = readFileSync(new URL("../../../../docs/validation/v3-reference.csv", import.meta.url), "utf8");
function published() {
    const [header, ...lines] = csv.trim().split("\n");
    const names = header.split(",");
    return lines.map((line) => {
        const cells = [];
        let cell = "";
        let quoted = false;
        for (const character of line) {
            if (character === '"')
                quoted = !quoted;
            else if (character === "," && !quoted) {
                cells.push(cell);
                cell = "";
            }
            else
                cell += character;
        }
        cells.push(cell);
        const field = (name) => cells[names.indexOf(name)];
        return field("verdict") === "out of scope"
            ? [field("id"), "out of scope"]
            : [
                field("id"),
                field("verdict"),
                Number(field("step_corrected_mg")),
                Number(field("bounded_low_mg")),
                Number(field("bounded_high_mg")),
            ];
    });
}
test("the bundled reference rows are the published mass-v3 workbook", () => {
    assert.deepEqual(MASS_V3_REFERENCE, published());
});
test("the engine reproduces every published reference row", () => {
    const result = referenceAgreement();
    assert.deepEqual(result, {
        matched: published().length,
        total: published().length,
        mismatches: [],
    });
});
test("a changed verdict, value or scope counts as a mismatch, never as a match", () => {
    const rows = [...MASS_V3_REFERENCE];
    const verdict = rows.findIndex((row) => row[1] === "indeterminate");
    rows[verdict] = [rows[verdict][0], "conform", ...rows[verdict].slice(2)];
    const value = rows.findIndex((row) => row[1] === "conform");
    const original = rows[value];
    rows[value] = [original[0], "conform", original[2] + 0.001, original[3], original[4]];
    const scope = rows.findIndex((row) => row[1] === "out of scope");
    rows[scope] = [rows[scope][0], "conform", 0, 0, 0];
    const removed = rows.findIndex((row, index) => row[1] === "fail" && index !== verdict);
    const missing = rows[removed][0];
    rows.splice(removed, 1);
    const result = referenceAgreement(rows);
    assert.equal(result.total, rows.length);
    assert.equal(result.matched, rows.length - 3);
    assert.deepEqual([...result.mismatches].sort(), [rows[verdict > removed ? verdict - 1 : verdict][0], original[0], rows[scope][0], missing].sort());
});
