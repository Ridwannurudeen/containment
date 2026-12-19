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
import { agreement, summariseAgreement } from "../src/model-agreement.ts";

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

/**
 * A row whose three model verdicts are set by hand; everything else from the
 * hero. Rankings use only mixes the engine can produce: Unknown timing
 * (bounded) holds the Step change and Gradual ranges, so it conforms or fails
 * only when they do too, and is otherwise indeterminate.
 */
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

/** Results that fail under at least one model, with their Unknown timing verdicts. */
function boundedOnFailures(results: readonly MeasurementResult[]) {
  const failing = results.filter(
    (entry) =>
      entry.models.step.verdict === "fails" ||
      entry.models.linear.verdict === "fails" ||
      entry.models.bounded.verdict === "fails",
  );
  return {
    conforms: failing.filter((entry) => entry.models.bounded.verdict === "conforms").length,
    fails: failing.filter((entry) => entry.models.bounded.verdict === "fails").length,
    indeterminate: failing.filter((entry) => entry.models.bounded.verdict === "indeterminate").length,
  };
}

const HERO_LINE =
  "8 results fail under at least one drift model, and no saved model clears any of them: under Unknown timing all 8 are indeterminate, none conforms. " +
  "Whether they fail outright depends on when the drift began: 6 fail only under Step change; 2 fail only under Step change and Gradual. " +
  "All three models agree on 51 of 65 results. " +
  "Most onset-sensitive result: GP-BAL01-03 in lot GP-26Q2 (shipped to Fictional Customer B), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing.";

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
  assert.deepEqual(boundedOnFailures(report.results), {
    conforms: 0,
    fails: 0,
    indeterminate: 8,
  });
  assert.deepEqual(summary.boundedOnFailures, boundedOnFailures(report.results));
  assert.deepEqual(summary.failingUnder, [
    { models: ["step"], count: 6 },
    { models: ["step", "linear"], count: 2 },
  ]);
  assert.equal(modelAgreement(report), HERO_LINE);
});

test("the corrected export moves the most onset-sensitive result once BAL01-03 stops failing", () => {
  const original = heroReport();
  const report = heroReport("step", corrected);
  const summary = assertCounts(report);
  assert.deepEqual(countDirectly(report.results), countDirectly(original.results));
  const swapped = report.results.find((entry) => entry.measurementId === "GP-BAL01-03")!;
  assert.equal(agreement(swapped), "conforms");
  assert.equal(summary.largest?.measurementId, "GP-BAL01-08");
  assert.equal(
    modelAgreement(report),
    "8 results fail under at least one drift model, and no saved model clears any of them: under Unknown timing all 8 are indeterminate, none conforms. " +
      "Whether they fail outright depends on when the drift began: 6 fail only under Step change; 2 fail only under Step change and Gradual. " +
      "All three models agree on 51 of 65 results. " +
      "Most onset-sensitive result: GP-BAL01-08 in lot GP-26Q3 (shipped to Fictional Customer C), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing.",
  );
});

test("the pinned 14 July onset halves the results that fail under any model", () => {
  const report = heroReport("step", (rows) => rows, MASS_V3_JULY_ONSET);
  assert.equal(report.pinnedOnset, MASS_V3_JULY_ONSET);
  assertCounts(report);
  assert.deepEqual(countDirectly(report.results), {
    results: 65,
    robustFailures: 0,
    unanimousConform: 54,
    unanimousIndeterminate: 1,
    mixed: 10,
    failures: 4,
  });
  assert.equal(
    modelAgreement(report),
    "4 results fail under at least one drift model, and no saved model clears any of them: under Unknown timing all 4 are indeterminate, none conforms. " +
      "Whether they fail outright depends on when the drift began: 4 fail only under Step change. " +
      "All three models agree on 55 of 65 results. " +
      "Most onset-sensitive result: GP-BAL03-03 in lot GP-26Q3 (shipped to Fictional Customer C), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing.",
  );
});

test("no saved policy clears any result that fails under a drift model, and the line is the same under each", () => {
  const reports = (["step", "linear", "bounded"] as const).map((policy) =>
    heroReport(policy),
  );
  const failing = (report: LookBackReport) =>
    report.results.filter((entry) =>
      (["step", "linear", "bounded"] as const).some(
        (model) => entry.models[model].verdict === "fails",
      ),
    );
  for (const report of reports) {
    assert.equal(failing(report).length, 8);
    assert.deepEqual(
      [...new Set(failing(report).map((entry) => entry.overall))].filter(
        (overall) => overall !== "now fails" && overall !== "indeterminate",
      ),
      [],
    );
    assert.equal(report.counts["still conforms"], 49);
  }
  assert.deepEqual(
    reports.map((report) => report.counts["now fails"]),
    [8, 2, 0],
  );
  const summaries = reports.map((report) => summariseAgreement(report.results));
  assert.deepEqual(summaries[1], summaries[0]);
  assert.deepEqual(summaries[2], summaries[0]);
  assert.deepEqual(reports.map(modelAgreement), [HERO_LINE, HERO_LINE, HERO_LINE]);
  const before = consequence(reports[0]);
  modelAgreement(reports[0]);
  assert.equal(consequence(reports[0]), before);
});

for (const [name, fixture, counts, failingUnder, largest, line] of [
  [
    "pressure",
    pressureFixture,
    { results: 3, robustFailures: 0, unanimousConform: 1, unanimousIndeterminate: 0, mixed: 2, failures: 2 },
    [{ models: ["step"], count: 2 }],
    { measurementId: "PRS-READ-001", lot: "SEAL-2605-A", shipped: true, customer: "Harbor Components" },
    "2 results fail under at least one drift model, and no saved model clears either: under Unknown timing both are indeterminate, none conforms. " +
      "Whether they fail outright depends on when the drift began: 2 fail only under Step change. " +
      "All three models agree on 1 of 3 results. " +
      "Most onset-sensitive result: PRS-READ-001 in lot SEAL-2605-A (shipped to Harbor Components), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing.",
  ],
  [
    "torque",
    torqueFixture,
    { results: 2, robustFailures: 0, unanimousConform: 1, unanimousIndeterminate: 0, mixed: 1, failures: 1 },
    [{ models: ["step"], count: 1 }],
    { measurementId: "TRQ-READ-001", lot: "BOLT-2608-C", shipped: true, customer: "Northline Drives" },
    "1 result fails under at least one drift model, and no saved model clears it: under Unknown timing it is indeterminate, not conforming. " +
      "Whether it fails outright depends on when the drift began: 1 fails only under Step change. " +
      "All three models agree on 1 of 2 results. " +
      "Most onset-sensitive result: TRQ-READ-001 in lot BOLT-2608-C (shipped to Northline Drives), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing.",
  ],
] as const)
  test(`the imported ${name} case pins its summary from the engine's models`, () => {
    const { report } = evaluateImportedCase(parseCase(JSON.stringify(fixture)), "step");
    assert.ok(report);
    const summary = assertCounts(report);
    assert.deepEqual(countDirectly(report.results), counts);
    assert.deepEqual(summary.failingUnder, failingUnder);
    assert.deepEqual(
      {
        measurementId: summary.largest?.measurementId,
        lot: summary.largest?.lot,
        shipped: summary.largest?.shipped,
        customer: summary.largest?.customer,
      },
      largest,
    );
    assert.equal(modelAgreement(report), line);
  });

test("an originally rejected reading that fails under every model is labelled, not counted as onset-sensitive", () => {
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
  assert.equal(summary.robustNotAccepted, 1);
  assert.equal(summary.failures, 8);
  assert.equal(summary.mixed, 13);
  assert.equal(
    modelAgreement(report),
    "8 results fail under at least one drift model, and no saved model clears any of them: under Unknown timing 7 are indeterminate and 1 fails, none conforms. " +
      "Whether they fail outright depends on when the drift began: 5 fail only under Step change; 2 fail only under Step change and Gradual; 1 fails under every model (not accepted at release). " +
      "All three models agree on 52 of 65 results. " +
      "Most onset-sensitive result: GP-BAL01-03 in lot GP-26Q2 (shipped to Fictional Customer B), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing.",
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
    boundedOnFailures: { conforms: 0, fails: 0, indeterminate: 0 },
    robustNotAccepted: 0,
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

test("the most onset-sensitive result ranks the wider split first, whatever the shipment", () => {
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
  assert.equal(summariseAgreement(results.slice(0, 2)).largest?.measurementId, "M-2");
  assert.match(
    modelAgreement({ ...heroReport(), results }),
    /Most onset-sensitive result: M-3 in lot LOT-HELD \(not shipped\), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing\.$/,
  );
});

test("with the same split, a shipped lot outranks an earlier unshipped reading", () => {
  const template = heroReport().results[0];
  const held = row(template, "A-HELD", ["fails", "conforms", "indeterminate"], {
    shipped: false,
    at: "2026-03-01T09:00:00.000Z",
  });
  const shipped = row(template, "Z-SHIPPED", ["fails", "conforms", "indeterminate"], {
    shipped: true,
    at: "2026-09-01T09:00:00.000Z",
  });
  assert.equal(summariseAgreement([held, shipped]).largest?.measurementId, "Z-SHIPPED");
  assert.equal(summariseAgreement([shipped, held]).largest?.measurementId, "Z-SHIPPED");
});

test("with the same split and shipment, more failing models outrank an earlier reading", () => {
  const template = heroReport().results[0];
  const one = row(template, "A-ONE", ["fails", "indeterminate", "indeterminate"], {
    shipped: true,
    at: "2026-03-01T09:00:00.000Z",
  });
  const two = row(template, "Z-TWO", ["fails", "fails", "indeterminate"], {
    shipped: true,
    at: "2026-09-01T09:00:00.000Z",
  });
  assert.equal(summariseAgreement([one, two]).largest?.measurementId, "Z-TWO");
  assert.match(
    modelAgreement({ ...heroReport(), results: [one, two] }),
    /Most onset-sensitive result: Z-TWO in lot \S+ \(shipped to [^)]+\), which fails under Step change and Gradual and is indeterminate under Unknown timing\.$/,
  );
});

test("otherwise equal disagreements fall to the earlier reading before the measurement id", () => {
  const template = heroReport().results[0];
  const late = row(template, "A-LATE", ["fails", "conforms", "indeterminate"], {
    shipped: true,
    at: "2026-09-01T09:00:00.000Z",
  });
  const early = row(template, "Z-EARLY", ["fails", "conforms", "indeterminate"], {
    shipped: true,
    at: "2026-03-01T09:00:00.000Z",
  });
  assert.equal(summariseAgreement([late, early]).largest?.measurementId, "Z-EARLY");
  const same = { ...early, measurementId: "A-SAME" };
  assert.equal(summariseAgreement([early, same]).largest?.measurementId, "A-SAME");
});

test("the wording stays data driven if Unknown timing were ever to clear a failure", () => {
  // Hand-built guard: the current engine cannot produce this mix (see row()).
  const template = heroReport().results[0];
  const results = [row(template, "G-1", ["fails", "conforms", "conforms"])];
  assert.deepEqual(summariseAgreement(results).boundedOnFailures, {
    conforms: 1,
    fails: 0,
    indeterminate: 0,
  });
  assert.match(
    modelAgreement({ ...heroReport(), results }),
    /^1 result fails under at least one drift model; under Unknown timing 1 conforms and would be cleared\. /,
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
    boundedOnFailures: { conforms: 0, fails: 0, indeterminate: 0 },
    robustNotAccepted: 0,
  });
  assert.equal(
    modelAgreement({ ...heroReport(), results: [] }),
    "No result to compare across drift models.",
  );
});
