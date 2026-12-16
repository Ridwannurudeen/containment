import assert from "node:assert/strict";
import { test } from "node:test";
import type { Overall } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import { sampleRecords } from "../src/service.ts";

function code(overall: Overall): string {
  if (overall === "still conforms") return "c";
  if (overall === "now fails") return "f";
  if (overall === "indeterminate") return "i";
  return "?";
}

test("mass-v3 reference hash and all 71 verdicts remain bit-identical after multi-domain unit extension", () => {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const calibration = sampleRecords(sample).find(
    (row) => row.data.id === sample.failureId,
  );
  assert.ok(calibration?.kind === "calibration");
  const report = reportForCalibration(lab, calibration.data, "step");
  assert.equal(report.calculationSemanticsVersion, 2);
  assert.equal(
    report.hash,
    "d0ad6f47c2c4a6474efcaa93ecb956bdfb7b595d9788b5ae5560c0c88353efa8",
  );
  const inScope = new Map(
    report.results.map((row) => [row.measurementId, row.overall]),
  );
  const verdicts = lab.measurements.map((row) => {
    const overall = inScope.get(row.id);
    return overall === undefined ? "o" : code(overall);
  });
  assert.equal(verdicts.length, 71);
  assert.equal(
    verdicts.join(""),
    "oooooocccccccccccccccccccccfccccfccfccicccfcccccccfcfccfccciicficiicici",
  );
  assert.deepEqual(report.counts, {
    "still conforms": 49,
    "now fails": 8,
    indeterminate: 8,
    "not made worse": 0,
    "not accepted at release": 0,
  });
});
