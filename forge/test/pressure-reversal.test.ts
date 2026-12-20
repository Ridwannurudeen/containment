import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { MeasurementResult } from "../../shared/engine.ts";
import { evaluateImportedCase, parseCase } from "../src/case-import.ts";

test("the original pressure fixture is byte identical and keeps the Valley lot unshipped", () => {
  const original = readFileSync("test/fixtures/cases/pressure.json");
  assert.equal(
    createHash("sha256").update(original).digest("hex"),
    "d57cbb4f10d2bf9bd4a0c0de0dd7ab1a039ac9e3e3d37627258579b856f42d1c",
  );
  assert.equal(parseCase(original.toString()).lots.find(({ id }) => id === "SEAL-2606-B")?.shipped, false);
});

test("the separate pressure reversal agrees with direct arithmetic before and after the exchange", () => {
  const source = parseCase(readFileSync("test/fixtures/cases/pressure-reversal.json", "utf8"));
  assert.notEqual(source.caseId, "pressure-seal-2026");
  assert.ok(source.lots.length === 2 && source.lots.every(({ shipped }) => shipped));
  const first = source.measurements.find(({ id }) => id === "PRS-READ-001");
  const third = source.measurements.find(({ id }) => id === "PRS-READ-003");
  assert.ok(first && third);
  assert.equal(third.value, 98);

  const exchanged = {
    ...source,
    measurements: source.measurements.map((row) =>
      row === first ? { ...row, value: third.value } :
      row === third ? { ...row, value: first.value } : row,
    ),
  };
  for (const [document, expectedId, expectedCustomer] of [
    [source, first.id, "Harbor Components"],
    [exchanged, third.id, "Valley Assemblies"],
  ] as const) {
    // At step onset, the +2 kPa error in the standard reaches the gauge as
    // a -2 kPa reporting error through the two zero-as-left offset links.
    const expected = document.measurements.map(({ id, value, lot }) => {
      const corrected = value + 2;
      const rule = lot === "SEAL-2606-B" ? 0.1 : 0;
      assert.ok(value >= 97 + rule && value <= 101 - rule);
      const fails = corrected > 101 + rule || corrected < 97 - rule;
      assert.ok(fails || (corrected >= 97 + rule && corrected <= 101 - rule));
      return { id, corrected, fails };
    });
    assert.equal(expected.length, 3);
    assert.deepEqual(expected.filter(({ fails }) => fails).map(({ id }) => id), [expectedId]);

    const { report } = evaluateImportedCase(document, "step");
    assert.ok(report);
    assert.equal(report.counts["still conforms"], 2);
    assert.equal(report.counts["now fails"], 1);
    assert.deepEqual(report.customers.map(({ customer }) => customer), [expectedCustomer]);
    assert.deepEqual(report.held, []);
    assert.deepEqual(report.results.filter(({ overall }) => overall === "now fails")
      .map(({ measurementId }) => measurementId), [expectedId]);
    for (const row of expected) {
      const result: MeasurementResult | undefined = report.results.find(({ measurementId }) => measurementId === row.id);
      assert.deepEqual(result?.models.step.corrected, [row.corrected, row.corrected]);
      assert.equal(result?.overall, row.fails ? "now fails" : "still conforms");
    }
  }
});
