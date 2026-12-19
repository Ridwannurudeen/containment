import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  LookBackReport,
  Measurement,
  MeasurementResult,
  Model,
  Verdict,
} from "../../../shared/engine.ts";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  SAMPLES,
} from "../../../shared/sample-lab.ts";
import { evaluateImportedCase, parseCase } from "../../src/case-import.ts";
import { reportForCalibration } from "../../src/core.ts";
import { sampleRecords } from "../../src/service.ts";
import pressureFixture from "../../test/fixtures/cases/pressure.json" with { type: "json" };
import torqueFixture from "../../test/fixtures/cases/torque.json" with { type: "json" };
import { consequence, modelAgreement } from "../src/lookback.ts";
import {
  agreement,
  compareDisagreements,
  summariseAgreement,
} from "../src/model-agreement.ts";

const hero = SAMPLES["mass-v3"];

function heroReport(
  policy: Model = "step",
  edit: (rows: Measurement[]) => Measurement[] = (rows) => rows,
  pinnedOnset?: string,
) {
  const lab = hero.lab();
  const calibration = sampleRecords(hero).find(
    (row) => row.kind === "calibration" && row.data.id === hero.failureId,
  );
  assert.ok(calibration?.kind === "calibration");
  return reportForCalibration(
    { ...lab, measurements: edit(lab.measurements) },
    calibration.data,
    policy,
    pinnedOnset ? { pinnedOnset } : {},
  );
}

const corrected = (rows: Measurement[]) => {
  const values = new Map(MASS_V3_CORRECTIONS);
  return rows.map((row) =>
    values.has(row.id) ? { ...row, value: values.get(row.id)! } : row,
  );
};

/** Counted straight from engine output, without the module under test. */
function countDirectly(results: readonly MeasurementResult[]) {
  const all = (row: MeasurementResult, verdict: Verdict) =>
    row.models.step.verdict === verdict &&
    row.models.linear.verdict === verdict &&
    row.models.bounded.verdict === verdict;
  const robustFailures = results.filter((row) => all(row, "fails")).length;
  const unanimousConform = results.filter((row) => all(row, "conforms")).length;
  const unanimousIndeterminate = results.filter((row) =>
    all(row, "indeterminate"),
  ).length;
  return {
    results: results.length,
    robustFailures,
    unanimousConform,
    unanimousIndeterminate,
    mixed:
      results.length - robustFailures - unanimousConform - unanimousIndeterminate,
    failures: results.filter(
      (row) =>
        row.models.step.verdict === "fails" ||
        row.models.linear.verdict === "fails" ||
        row.models.bounded.verdict === "fails",
    ).length,
  };
}

function assertCounts(report: LookBackReport) {
  const summary = summariseAgreement(report.results);
  const direct = countDirectly(report.results);
  assert.deepEqual(
    {
      results: summary.results,
      robustFailures: summary.robustFailures,
      unanimousConform: summary.unanimousConform,
      unanimousIndeterminate: summary.unanimousIndeterminate,
      mixed: summary.mixed,
      failures: summary.failures,
    },
    direct,
  );
  assert.equal(
    summary.robustFailures +
      summary.unanimousConform +
      summary.unanimousIndeterminate +
      summary.mixed,
    report.results.length,
  );
  assert.equal(
    summary.failures,
    summary.robustFailures +
      summary.failingUnder.reduce((total, group) => total + group.count, 0),
  );
  return summary;
}

/** A row whose three model verdicts are set by hand; everything else from the hero. */
function row(
  template: MeasurementResult,
  id: string,
  [step, linear, bounded]: [Verdict, Verdict, Verdict],
  extra: Partial<MeasurementResult> = {},
): MeasurementResult {
  return {
    ...template,
    measurementId: id,
    models: {
      step: { ...template.models.step, verdict: step },
      linear: { ...template.models.linear, verdict: linear },
      bounded: { ...template.models.bounded, verdict: bounded },
    },
    ...extra,
  };
}

test("the hero pins its agreement counts, counted straight from the engine", () => {
  const report = heroReport();
  const summary = assertCounts(report);
  assert.deepEqual(countDirectly(report.results), {
    results: 65,
    robustFailures: 0,
    unanimousConform: 49,
    unanimousIndeterminate: 2,
    mixed: 14,
    failures: 8,
  });
  assert.equal(
    report.results.filter((entry) => entry.overall === "now fails").length,
    summary.failures,
  );
  assert.deepEqual(summary.failingUnder, [
    { models: ["step"], count: 6 },
    { models: ["step", "linear"], count: 2 },
  ]);
  assert.equal(
    modelAgreement(report),
    "0 of 8 failures hold under every drift model; 6 fail only under Step change; 2 fail only under Step change and Gradual. " +
      "All three models agree on 51 of 65 results. " +
      "Largest disagreement: GP-BAL01-03 in lot GP-26Q2 (shipped to Fictional Customer B), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing.",
  );
});

test("the corrected export moves the largest disagreement once BAL01-03 stops failing", () => {
  const original = heroReport();
  const report = heroReport("step", corrected);
  const summary = assertCounts(report);
  assert.deepEqual(countDirectly(report.results), countDirectly(original.results));
  const swapped = report.results.find((entry) => entry.measurementId === "GP-BAL01-03")!;
  assert.equal(agreement(swapped), "conforms");
  assert.equal(summary.largest?.measurementId, "GP-BAL01-08");
  assert.equal(summary.largest?.lot, "GP-26Q3");
  assert.equal(summary.largest?.shipped, true);
  assert.match(
    modelAgreement(report),
    /Largest disagreement: GP-BAL01-08 in lot GP-26Q3 \(shipped to Fictional Customer C\), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing\.$/,
  );
});

test("the pinned 14 July onset halves the failures, none of them robust", () => {
  const report = heroReport("step", (rows) => rows, MASS_V3_JULY_ONSET);
  assert.equal(report.pinnedOnset, MASS_V3_JULY_ONSET);
  const summary = assertCounts(report);
  assert.deepEqual(countDirectly(report.results), {
    results: 65,
    robustFailures: 0,
    unanimousConform: 54,
    unanimousIndeterminate: 1,
    mixed: 10,
    failures: 4,
  });
  assert.equal(summary.largest?.measurementId, "GP-BAL03-03");
  assert.equal(
    modelAgreement(report).split(". ")[0],
    "0 of 4 failures hold under every drift model; 4 fail only under Step change",
  );
});

test("the summary is the same under every saved policy and never touches the overall verdicts", () => {
  const reports = (["step", "linear", "bounded"] as const).map((policy) =>
    heroReport(policy),
  );
  const overall = reports.map((report) => report.results.map((entry) => entry.overall));
  const summaries = reports.map((report) => summariseAgreement(report.results));
  const lines = reports.map(modelAgreement);
  assert.deepEqual(summaries[1], summaries[0]);
  assert.deepEqual(summaries[2], summaries[0]);
  assert.equal(lines[1], lines[0]);
  assert.equal(lines[2], lines[0]);
  assert.notDeepEqual(overall[0], overall[2]);
  const before = consequence(reports[0]);
  modelAgreement(reports[0]);
  assert.equal(consequence(reports[0]), before);
});

for (const [name, fixture] of [
  ["pressure", pressureFixture],
  ["torque", torqueFixture],
] as const)
  test(`the imported ${name} case derives its summary from the engine's models`, () => {
    const { report } = evaluateImportedCase(parseCase(JSON.stringify(fixture)), "step");
    assert.ok(report);
    const summary = assertCounts(report);
    assert.ok(summary.results > 0);
    const top = report.results.filter((entry) => agreement(entry) === "mixed")
      .sort(compareDisagreements)[0];
    assert.equal(summary.largest?.measurementId, top.measurementId);
    assert.match(
      modelAgreement(report),
      new RegExp(
        `^${summary.robustFailures} of ${summary.failures} failures? holds? under every drift model; .*All three models agree on ${
          summary.results - summary.mixed
        } of ${summary.results} results?\\. Largest disagreement: ${top.measurementId} in lot ${top.lot} `,
      ),
    );
  });

test("an originally rejected reading that fails under every model counts as a robust failure", () => {
  const report = heroReport("step", (rows) =>
    rows.map((entry) =>
      entry.id === "GP-BAL01-08" ? { ...entry, value: entry.upper + 300 } : entry,
    ),
  );
  const rejected = report.results.find((entry) => entry.measurementId === "GP-BAL01-08")!;
  assert.equal(rejected.overall, "not accepted at release");
  assert.equal(rejected.originallyConforming, false);
  assert.deepEqual(
    [rejected.models.step.verdict, rejected.models.linear.verdict, rejected.models.bounded.verdict],
    ["fails", "fails", "fails"],
  );
  const summary = assertCounts(report);
  assert.equal(summary.robustFailures, 1);
  assert.equal(summary.failures, 8);
  assert.equal(summary.mixed, 13);
  assert.match(
    modelAgreement(report),
    /^1 of 8 failures holds under every drift model; 5 fail only under Step change; 2 fail only under Step change and Gradual\./,
  );
});

test("unanimous conformity and unanimous indeterminacy say every model agrees", () => {
  const template = heroReport().results[0];
  const conform = [
    row(template, "C-1", ["conforms", "conforms", "conforms"]),
    row(template, "C-2", ["conforms", "conforms", "conforms"]),
  ];
  assert.deepEqual(summariseAgreement(conform), {
    results: 2,
    robustFailures: 0,
    unanimousConform: 2,
    unanimousIndeterminate: 0,
    mixed: 0,
    failures: 0,
    failingUnder: [],
  });
  const results = [
    ...conform,
    row(template, "I-1", ["indeterminate", "indeterminate", "indeterminate"]),
  ];
  const summary = summariseAgreement(results);
  assert.equal(summary.unanimousIndeterminate, 1);
  assert.equal(summary.largest, undefined);
  assert.equal(
    modelAgreement({ ...heroReport(), results }),
    "All three models agree on 3 of 3 results.",
  );
});

test("mixed verdicts rank fails against conforms first, then shipped, then more failing models", () => {
  const template = heroReport().results[0];
  const results = [
    row(template, "M-1", ["conforms", "indeterminate", "indeterminate"], { shipped: true }),
    row(template, "M-2", ["fails", "indeterminate", "indeterminate"], { shipped: true }),
    row(template, "M-3", ["fails", "conforms", "indeterminate"], { shipped: false, lot: "LOT-HELD" }),
    row(template, "M-4", ["fails", "fails", "fails"], { shipped: true }),
  ];
  const summary = summariseAgreement(results);
  assert.equal(summary.mixed, 3);
  assert.equal(summary.robustFailures, 1);
  assert.equal(summary.failures, 3);
  assert.equal(summary.largest?.measurementId, "M-3");
  assert.deepEqual(
    [...results].filter((entry) => agreement(entry) === "mixed")
      .sort(compareDisagreements)
      .map((entry) => entry.measurementId),
    ["M-3", "M-2", "M-1"],
  );
  assert.match(
    modelAgreement({ ...heroReport(), results }),
    /Largest disagreement: M-3 in lot LOT-HELD \(not shipped\), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing\.$/,
  );

  const shipped = row(template, "S-1", ["fails", "conforms", "conforms"], { shipped: true });
  const twoFail = row(template, "S-2", ["fails", "fails", "conforms"], { shipped: true });
  assert.equal(
    summariseAgreement([shipped, twoFail, results[2]]).largest?.measurementId,
    "S-2",
  );
  assert.match(
    modelAgreement({ ...heroReport(), results: [twoFail] }),
    /which fails under Step change and Gradual and conforms under Unknown timing\.$/,
  );
});

test("an empty result set summarises to zero and says so", () => {
  assert.deepEqual(summariseAgreement([]), {
    results: 0,
    robustFailures: 0,
    unanimousConform: 0,
    unanimousIndeterminate: 0,
    mixed: 0,
    failures: 0,
    failingUnder: [],
  });
  assert.equal(
    modelAgreement({ ...heroReport(), results: [] }),
    "No result to compare across drift models.",
  );
});
