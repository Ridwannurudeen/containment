import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { flagged, type Measurement, type Overall } from "../../shared/engine.ts";
import { SAMPLE_V3_ONSET_AMENDMENT, SAMPLES } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import type { OnsetCalibration } from "../src/records.ts";
import { sampleRecords } from "../src/service.ts";
import { parseMeasurementCsv } from "../ui/src/csv.ts";

type Scenario = "baseline" | "july" | "corrected" | "onsetAmended";
type Verdict = "conform" | "fail" | "indeterminate" | "out of scope";
type ReferenceRow = {
  id: string;
  instrument: string;
  at: string;
  value: number;
  lot: string;
  customer: string;
  shipped: boolean;
  lower: number;
  upper: number;
  U: number;
  k: number;
  guard: number;
} & (
  | { inScope: false; verdict: "out of scope" }
  | {
      inScope: true;
      verdict: Exclude<Verdict, "out of scope">;
      stepBias: number;
      stepCorrected: number;
      stepSpanU: number;
      boundedLow: number;
      boundedHigh: number;
    }
);
interface ReferenceReport {
  rows: ReferenceRow[];
  counts: Record<Verdict, number>;
  byLot: Record<string, number>;
  flagged: string[];
  shippedCustomers: string[];
}
interface ReferencePackage {
  results: Record<Scenario | "onsetFirstPair", ReferenceReport>;
  failure: {
    id: string;
    instrument: string;
    at: string;
    deviation: number;
    U: number;
    k: number;
  };
  onset: { id: string; at: string };
  onsetAmendment: [string, string];
  observations: Record<string, [string, string, number, number][]>;
  adjustments: {
    id: string;
    instrument: string;
    at: string;
    standard: string;
    point: number;
    U: number;
    k: number;
  }[];
}
interface Pair {
  left: string;
  right: string;
  lots: string;
  bothInScope: boolean;
  crossLot: boolean;
  sameTotals: boolean;
  reviewChanged: boolean;
  customersChanged: boolean;
  removedCustomers: string[];
  addedCustomers: string[];
}
interface CensusPair extends Pair {
  verdictsChanged: boolean;
  removedFlagged: string[];
  addedFlagged: string[];
  category: string;
  report: ReferenceReport;
}

const directory = new URL("../../../../docs/validation/", import.meta.url);
const generate = fileURLToPath(new URL("reference/generate.mjs", directory));
const runReference = (mode: string) =>
  execFileSync(process.execPath, [generate, mode], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const reference: ReferencePackage = JSON.parse(runReference("--json"));
const sample = SAMPLES["mass-v3"];
const lab = sample.lab();
const records = sampleRecords(sample);
const calibration = records.find((row) => row.data.id === sample.failureId);
assert.ok(calibration?.kind === "calibration");
const event = sample.events.find((row) => row.kind === "asset tag");
assert.ok(event);
const amended = parseMeasurementCsv(
  readFileSync(new URL("corrected-export.csv", directory), "utf8"), records,
);
const onsetAmended = parseMeasurementCsv(
  readFileSync(new URL("onset-amended-export.csv", directory), "utf8"), records,
);
/** The failed calibration with the July onset saved, as a second person's approval leaves it. */
const savedCalibration: OnsetCalibration = {
  ...calibration.data,
  savedOnset: {
    date: event.at,
    issueId: "20001",
    issueKey: "FICTIONAL-1",
    proposedBy: "fictional-proposer",
    approvedBy: "fictional-approver",
  },
};

function referenceInput(row: ReferenceRow): Measurement {
  return {
    id: row.id,
    instrumentId: row.instrument,
    at: row.at,
    value: row.value,
    lot: row.lot,
    customer: row.customer,
    shipped: row.shipped,
    lower: row.lower,
    upper: row.upper,
    U: row.U,
    k: row.k,
    decisionRule: { kind: "guarded", guardBand: row.guard },
  };
}

test("the frozen mass-v3 reference renders byte-for-byte", () => {
  assert.match(runReference("--check"), /^Verified 5 reference artifacts/);
});

test("the reference inputs identify the same lab, calibration and export records", () => {
  const { failure, onset, observations, adjustments, results } = reference;
  assert.deepEqual(
    {
      id: calibration.data.id, instrument: calibration.data.instrumentId, at: calibration.data.at,
      deviation: calibration.data.asFound, U: calibration.data.asFoundU, k: calibration.data.k,
    },
    failure,
  );
  assert.deepEqual({ id: event.id, at: event.at }, onset);
  assert.equal(event.instrumentId, failure.instrument);
  let checkCount = 0;
  for (const [instrument, history] of Object.entries(observations)) {
    const standard = lab.instruments.find((item) => item.id === instrument);
    assert.equal(standard?.nominal, 100_000, instrument);
    assert.equal(standard?.unit, "mg", instrument);
    const [[id, date, deviation, U], ...checks] = history;
    const certificate = lab.calibrations.find((item) => item.id === id);
    assert.equal(certificate?.instrumentId, instrument, id);
    assert.equal(certificate.at, `${date}T09:00:00.000Z`, id);
    assert.equal(certificate.asFound, deviation, id);
    assert.equal(certificate.asFoundU, U, id);
    assert.equal(certificate.adjusted, false, id);
    assert.equal(certificate.k, 2, id);
    for (const [id, date, deviation, U] of checks) {
      const observed = lab.checks?.find((item) => item.id === id);
      assert.equal(observed?.instrumentId, instrument, id);
      assert.equal(observed.at, `${date}T09:00:00.000Z`, id);
      assert.equal(observed.value, deviation, id);
      assert.equal(observed.U, U, id);
      assert.equal(observed.k, 2, id);
      assert.equal(observed.point, standard?.nominal, id);
      checkCount++;
    }
  }
  assert.equal(checkCount, lab.checks?.length);
  assert.equal(adjustments.length, lab.calibrations.filter((item) => item.adjusted).length);
  for (const { id, instrument, at, standard, point, U, k } of adjustments) {
    const adjustment = lab.calibrations.find((item) => item.id === id);
    assert.equal(adjustment?.instrumentId, instrument, id);
    assert.equal(adjustment.at, at, id);
    assert.equal(adjustment.standardId, standard, id);
    assert.equal(adjustment.point ?? lab.instruments.find((item) => item.id === standard)?.nominal, point, id);
    assert.equal(adjustment.link, "relative", id);
    assert.equal(adjustment.adjusted, true, id);
    assert.equal(adjustment.asLeft, 0, id);
    assert.equal(adjustment.asLeftU, U, id);
    assert.equal(adjustment.k, k, id);
  }
  assert.deepEqual(lab.measurements, results.baseline.rows.map(referenceInput));
  assert.deepEqual(
    parseMeasurementCsv(readFileSync(new URL("original-export.csv", directory), "utf8"), records),
    lab.measurements,
  );
  const corrections = new Map([
    ["GP-BAL01-03", 100015],
    ["GP-BAL01-20", 100034],
  ]);
  assert.deepEqual(
    amended,
    lab.measurements.map((row) => ({ ...row, value: corrections.get(row.id) ?? row.value })),
    "corrected export changes only the two published values",
  );
});

const verdicts: Record<Overall, string> = {
  "still conforms": "conform",
  "now fails": "fail",
  indeterminate: "indeterminate",
  "not made worse": "not made worse",
  "not accepted at release": "not accepted at release",
};

for (const name of ["baseline", "july", "corrected", "onsetAmended"] as const) {
  test(`mass-v3 ${name} agrees with the independent reference for every row`, () => {
    const expected = reference.results[name];
    const measurements =
      name === "corrected" ? amended : name === "onsetAmended" ? onsetAmended : lab.measurements;
    assert.deepEqual(measurements, expected.rows.map(referenceInput));
    // The onset-amended run takes its onset from the saved calibration, the path the product uses.
    const report = name === "onsetAmended"
      ? reportForCalibration({ ...lab, measurements }, savedCalibration, "step")
      : reportForCalibration(
          { ...lab, measurements }, calibration.data, "step",
          name === "july" ? { pinnedOnset: event.at } : {},
        );
    if (name === "onsetAmended") assert.equal(report.pinnedOnset, event.at);
    const byId = new Map(report.results.map((row) => [row.measurementId, row]));
    assert.equal(byId.size, report.results.length, "report has unique measurement IDs");
    assert.deepEqual(
      [...byId.keys()].sort(),
      expected.rows.filter((row) => row.inScope).map((row) => row.id).sort(),
      "exact set of in-scope measurement IDs",
    );

    const differences: string[] = [];
    for (const row of expected.rows) {
      if (!row.inScope) continue;
      const actual = byId.get(row.id);
      assert.ok(actual, row.id);
      for (const field of ["lot", "customer", "shipped"] as const) {
        if (actual[field] !== row[field]) {
          differences.push(`${row.id} ${field}: engine ${actual[field]}, reference ${row[field]}`);
        }
      }
      if (verdicts[actual.overall] !== row.verdict) {
        differences.push(`${row.id} verdict: engine ${actual.overall}, reference ${row.verdict}`);
      }
      for (const [quantity, observed, predicted] of [
        ["Step bias low", actual.models.step.bias[0], row.stepBias],
        ["Step bias high", actual.models.step.bias[1], row.stepBias],
        ["Step corrected low", actual.models.step.corrected[0], row.stepCorrected],
        ["Step corrected high", actual.models.step.corrected[1], row.stepCorrected],
        ["Bounded corrected low", actual.models.bounded.corrected[0], row.boundedLow],
        ["Bounded corrected high", actual.models.bounded.corrected[1], row.boundedHigh],
        ["Step U low (relative span)", actual.models.step.U[0], row.stepSpanU],
        ["Step U high (relative span)", actual.models.step.U[1], row.stepSpanU],
        ["Step coverage low", actual.models.step.interval[0], row.stepCorrected - row.stepSpanU],
        ["Step coverage high", actual.models.step.interval[1], row.stepCorrected + row.stepSpanU],
      ] as const) {
        if (!(Math.abs(observed - predicted) <= 1e-8)) {
          differences.push(`${row.id} ${quantity}: engine ${observed}, reference ${predicted}`);
        }
      }
    }
    assert.equal(differences.length, 0, differences.join("\n"));

    assert.deepEqual(report.counts, {
      "still conforms": expected.counts.conform,
      "now fails": expected.counts.fail,
      indeterminate: expected.counts.indeterminate,
      "not made worse": 0,
      "not accepted at release": 0,
    });
    const flaggedRows = report.results.filter(flagged);
    assert.deepEqual(flaggedRows.map((row) => row.measurementId).sort(), expected.flagged);
    for (const [lot, count] of Object.entries(expected.byLot)) {
      assert.equal(flaggedRows.filter((row) => row.lot === lot).length, count, lot);
    }
    const flaggedReferenceRows = expected.rows.filter((row) => expected.flagged.includes(row.id));
    assert.deepEqual(report.customers, expected.shippedCustomers.map((customer) => ({
      customer,
      lots: [...new Set(flaggedReferenceRows
        .filter((row) => row.shipped && row.customer === customer).map((row) => row.lot))].sort(),
    })));
    assert.deepEqual(
      report.held,
      [...new Set(flaggedReferenceRows.filter((row) => !row.shipped).map((row) => row.lot))].sort(),
    );
  });
}

test("the independent swap census preserves the plan cohort and the wider counts", () => {
  const pairs: Pair[] = JSON.parse(runReference("--swaps"));
  const census = (population: Pair[]) => {
    const sameTotals = population.filter((pair) => pair.sameTotals);
    return [
      population.length, sameTotals.length,
      sameTotals.filter((pair) => pair.reviewChanged).length,
      sameTotals.filter((pair) => pair.customersChanged).length,
    ];
  };
  const plan = pairs.filter((pair) => pair.crossLot && pair.bothInScope);
  assert.deepEqual(census(plan), [151, 151, 52, 16]);
  assert.deepEqual(census(plan.filter((pair) => pair.lots === "GP-26Q2 / GP-26Q4")), [21, 21, 8, 6]);
  assert.deepEqual(census(pairs.filter((pair) => pair.bothInScope)), [253, 253, 90, 16]);
  assert.deepEqual(census(pairs.filter((pair) => pair.crossLot)), [289, 259, 52, 16]);
  assert.deepEqual(census(pairs), [406, 376, 90, 16]);
  for (const pair of plan.filter((pair) => pair.customersChanged)) {
    assert.deepEqual(pair.removedCustomers, ["Fictional Customer B"]);
    assert.deepEqual(pair.addedCustomers, []);
  }
  const control = plan.find((pair) => pair.left === "GP-BAL01-01" && pair.right === "GP-BAL01-17");
  assert.ok(control?.sameTotals);
  assert.equal(control.reviewChanged, false);
  assert.equal(control.customersChanged, false);
});

test("all 151 eligible exchanges match the independent reference row by row", () => {
  const pairs: CensusPair[] = JSON.parse(runReference("--census"));
  assert.equal(pairs.length, 151);
  assert.equal(new Set(pairs.map(({ left, right }) => `${left}/${right}`)).size, 151);
  const baselineReport = reportForCalibration(lab, calibration.data, "step");
  const eligible = baselineReport.results.filter((row) => row.instrumentId === "BAL-01");
  const pairKey = (left: string, right: string) => [left, right].sort().join("/");
  assert.deepEqual(
    pairs.map(({ left, right }) => pairKey(left, right)).sort(),
    eligible.flatMap((left, index) => eligible.slice(index + 1)
      .filter((right) => left.lot !== right.lot)
      .map((right) => pairKey(left.measurementId, right.measurementId))).sort(),
    "the reference enumerates the exact eligible unordered pair set from the engine baseline",
  );
  const categories: Record<string, number> = {};
  for (const pair of pairs) {
    assert.ok(pair.bothInScope && pair.crossLot, `${pair.left}/${pair.right}`);
    const expected = pair.report;
    const left = lab.measurements.find((row) => row.id === pair.left)!;
    const right = lab.measurements.find((row) => row.id === pair.right)!;
    const measurements = lab.measurements.map((row) => ({
      ...row,
      value: row.id === left.id ? right.value : row.id === right.id ? left.value : row.value,
    }));
    assert.deepEqual(measurements, expected.rows.map(referenceInput));
    const report = reportForCalibration({ ...lab, measurements }, calibration.data, "step");
    const byId = new Map(report.results.map((row) => [row.measurementId, row]));
    assert.deepEqual([...byId.keys()].sort(), expected.rows.filter((row) => row.inScope).map((row) => row.id).sort());
    for (const row of expected.rows) {
      if (!row.inScope) continue;
      const actual = byId.get(row.id)!;
      const label = `${pair.left}/${pair.right}: ${row.id}`;
      assert.equal(verdicts[actual.overall], row.verdict, label);
      assert.deepEqual([actual.lot, actual.customer, actual.shipped], [row.lot, row.customer, row.shipped], label);
      for (const [observed, predicted] of [
        [actual.models.step.bias[0], row.stepBias],
        [actual.models.step.bias[1], row.stepBias],
        [actual.models.step.corrected[0], row.stepCorrected],
        [actual.models.step.corrected[1], row.stepCorrected],
        [actual.models.step.U[0], row.stepSpanU],
        [actual.models.step.U[1], row.stepSpanU],
        [actual.models.bounded.corrected[0], row.boundedLow],
        [actual.models.bounded.corrected[1], row.boundedHigh],
      ]) assert.ok(Math.abs(observed - predicted) <= 1e-8, label);
    }
    assert.deepEqual(expected.counts, { conform: 49, fail: 8, indeterminate: 8, "out of scope": 6 });
    assert.deepEqual(report.counts, { "still conforms": 49, "now fails": 8, indeterminate: 8, "not made worse": 0, "not accepted at release": 0 });
    const flaggedRows = report.results.filter(flagged);
    assert.deepEqual(flaggedRows.map((row) => row.measurementId).sort(), expected.flagged);
    const flaggedReferenceRows = expected.rows.filter((row) => expected.flagged.includes(row.id));
    assert.deepEqual(report.customers, expected.shippedCustomers.map((customer) => ({
      customer,
      lots: [...new Set(flaggedReferenceRows
        .filter((row) => row.shipped && row.customer === customer).map((row) => row.lot))].sort(),
    })));
    assert.deepEqual(report.held, [...new Set(flaggedReferenceRows
      .filter((row) => !row.shipped).map((row) => row.lot))].sort());
    for (const [lot, count] of Object.entries(expected.byLot)) {
      assert.equal(flaggedRows.filter((row) => row.lot === lot).length, count);
    }
    const baseline = reference.results.baseline;
    const changedVerdicts = expected.rows.some((row, index) => row.verdict !== baseline.rows[index].verdict);
    assert.equal(pair.verdictsChanged, changedVerdicts);
    assert.deepEqual(pair.removedFlagged, baseline.flagged.filter((id) => !expected.flagged.includes(id)));
    assert.deepEqual(pair.addedFlagged, expected.flagged.filter((id) => !baseline.flagged.includes(id)));
    assert.equal(pair.sameTotals, true);
    assert.equal(pair.reviewChanged, baseline.flagged.join() !== expected.flagged.join());
    assert.equal(pair.customersChanged, baseline.shippedCustomers.join() !== expected.shippedCustomers.join());
    const category = pair.customersChanged ? "Different shipped customers"
      : pair.reviewChanged ? "Different flagged IDs, same customers"
        : changedVerdicts ? "Same flagged IDs, different verdicts" : "Same individual verdicts";
    assert.equal(pair.category, category);
    categories[category] = (categories[category] ?? 0) + 1;
  }
  assert.deepEqual(categories, {
    "Same individual verdicts": 97,
    "Different flagged IDs, same customers": 36,
    "Different shipped customers": 16,
    "Same flagged IDs, different verdicts": 2,
  });
});

test("the three named exchanges reproduce B's fail, indeterminate and conform outcomes", () => {
  const pairs: CensusPair[] = JSON.parse(runReference("--census"));
  for (const [right, corrected, verdict, customers] of [
    ["GP-BAL01-18", 100109.0232, "fail", ["Fictional Customer B", "Fictional Customer C"]],
    ["GP-BAL01-14", 100100.016, "indeterminate", ["Fictional Customer B", "Fictional Customer C"]],
    ["GP-BAL01-20", 100095.012, "conform", ["Fictional Customer C"]],
  ] as const) {
    const pair = pairs.find((row) => row.left === "GP-BAL01-03" && row.right === right)!;
    assert.ok(pair, right);
    const reading = pair.report.rows.find((row) => row.id === "GP-BAL01-03");
    assert.ok(reading?.inScope);
    assert.ok(Math.abs(reading.stepCorrected - corrected) <= 1e-8, right);
    assert.equal(reading.verdict, verdict, right);
    assert.deepEqual(pair.report.shippedCustomers, customers, right);
  }
  assert.match(runReference("--check-census"), /^Verified 151-exchange census/);
  const markdown = readFileSync(new URL("reference/swap-census.md", directory), "utf8");
  assert.equal(markdown.split("\n").filter((line) => /^\| GP-BAL01-\d\d ↔ GP-BAL01-\d\d \|/.test(line)).length, 151);
});

test("the saved-onset amendment pair keeps the verdict totals and moves a flagged result into the held lot", () => {
  const { onsetAmendment, results } = reference;
  assert.deepEqual(onsetAmendment, [...SAMPLE_V3_ONSET_AMENDMENT]);
  const [first, second] = onsetAmendment.map(
    (id) => lab.measurements.find((row) => row.id === id)!,
  );
  for (const row of [first, second]) assert.ok(row.at > event.at, row.id);
  assert.notEqual(first.lot, second.lot);
  assert.deepEqual(
    onsetAmended.filter((row, index) => !isDeepStrictEqual(row, lab.measurements[index]))
      .map((row) => [row.id, row.value]),
    [[first.id, second.value], [second.id, first.value]],
  );
  const saved = results.july;
  const after = results.onsetAmended;
  assert.deepEqual(after.counts, saved.counts, "verdict totals unchanged");
  assert.deepEqual(after.shippedCustomers, saved.shippedCustomers);
  assert.notDeepEqual(after.flagged, saved.flagged, "the review set moves");
  assert.deepEqual([saved.byLot["GP-26Q3"], saved.byLot["GP-26Q4"]], [5, 6]);
  assert.deepEqual([after.byLot["GP-26Q3"], after.byLot["GP-26Q4"]], [4, 7]);
  // The first pair changes no review set: every in-scope BAL-01 reading conforms.
  assert.deepEqual(results.onsetFirstPair.flagged, saved.flagged);
});
