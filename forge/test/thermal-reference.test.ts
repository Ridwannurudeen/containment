import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { flagged, type Measurement, type Overall } from "../../shared/engine.ts";
import {
  SAMPLE_THERMAL_EVENTS,
  SAMPLE_THERMAL_FAILURE,
  SAMPLES,
  THERMAL_SAMPLE_NAME,
} from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import { sampleRecords } from "../src/service.ts";

type ThermalVerdict =
  | "conform"
  | "fail"
  | "indeterminate"
  | "not made worse"
  | "not accepted at release"
  | "out of scope";

interface ThermalReferenceRow {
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
  inScope: boolean;
  calibrationIds: string[];
  rootObservations: string[];
  stepBias: number;
  stepCorrected: number;
  stepU: number;
  boundedLow: number;
  boundedHigh: number;
  stepVerdict: string;
  boundedVerdict: string;
  verdict: ThermalVerdict;
}

interface ThermalReferenceReport {
  rows: ThermalReferenceRow[];
  counts: Record<ThermalVerdict, number>;
  byLot: Record<string, number>;
  flagged: string[];
  shippedCustomers: string[];
}

interface ThermalReferencePackage {
  results: {
    baseline: ThermalReferenceReport;
    deviationPinned: ThermalReferenceReport;
  };
  failure: {
    id: string;
    instrument: string;
    at: string;
    deviation: number;
    U: number;
    k: number;
  };
  deviation: { id: string; at: string };
  history: [string, string, number, number][];
  probes: {
    id: string;
    instrument: string;
    at: string;
    standard: string;
    point: number;
    asFound: number;
    asLeft: number;
    asLeftU: number;
    k: number;
  }[];
  lots: { lot: string; customer: string; shipped: boolean }[];
}

const directory = new URL("../../../../docs/validation/", import.meta.url);
const generate = fileURLToPath(new URL("reference/generate.mjs", directory));
const runReference = (mode: string) =>
  execFileSync(process.execPath, [generate, mode], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
const reference: ThermalReferencePackage = JSON.parse(runReference("--thermal-json"));
const sample = SAMPLES.thermal;
const lab = sample.lab();
const records = sampleRecords(sample);
const calibration = records.find((row) => row.data.id === sample.failureId);
assert.ok(calibration?.kind === "calibration");
const calibrationData = calibration.data;
const deviation = sample.events.find((row) => row.kind === "deviation");
assert.ok(deviation);
const doc = readFileSync(new URL("../../../../docs/numbers.md", import.meta.url), "utf8");
const facts = JSON.parse(
  readFileSync(new URL("../../../../scripts/submission-facts.json", import.meta.url), "utf8"),
) as {
  thermal: {
    id: string;
    label: string;
    policy: string;
    unit: string;
    measurements: number;
    inScope: number;
    failedInstrument: string;
    failedCalibrationAt: string;
    asFoundErrorC: number;
    asFoundU: number;
    k: number;
    deviationEvent: string;
    deviationOnset: string;
    lots: Record<string, { customer: string; shipped: boolean }>;
    baseline: {
      verdicts: { stillConform: number; nowFail: number; indeterminate: number };
      requireReview: number;
      reviewByLot: Record<string, number>;
      flaggedIds: string[];
      shippedCustomers: string[];
      unshippedLots: string[];
    };
    deviationPinned: {
      verdicts: { stillConform: number; nowFail: number; indeterminate: number };
      requireReview: number;
      reviewByLot: Record<string, number>;
      flaggedIds: string[];
      shippedCustomers: string[];
      unshippedLots: string[];
    };
  };
};

const short = (customer: string) => customer.replace("Fictional Customer ", "");
const labels = ["ST-2606", "ST-2607", "ST-2608", "ST-2609", "ST-2610"];
const reversedVerdicts: Record<Overall, ThermalVerdict> = {
  "still conforms": "conform",
  "now fails": "fail",
  indeterminate: "indeterminate",
  "not made worse": "not made worse",
  "not accepted at release": "not accepted at release",
};
const modelVerdicts: Record<string, string> = {
  conforms: "conform",
  fails: "fail",
  indeterminate: "indeterminate",
};

function thermalInput(row: ThermalReferenceRow): Measurement {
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
    decisionRule: { kind: "simple" },
  };
}

function reportFor(name: "baseline" | "deviationPinned") {
  return reportForCalibration(
    lab,
    calibrationData,
    "step",
    name === "deviationPinned" ? { pinnedOnset: reference.deviation.at } : {},
  );
}

function factsOf(report: ReturnType<typeof reportForCalibration>, lotIds: string[]) {
  const rows = report.results.filter(flagged);
  return {
    verdicts: {
      stillConform: report.counts["still conforms"],
      nowFail: report.counts["now fails"],
      indeterminate: report.counts.indeterminate,
    },
    requireReview: rows.length,
    reviewByLot: Object.fromEntries(
      lotIds.map((lot) => [lot, rows.filter((row) => row.lot === lot).length]),
    ),
    flaggedIds: rows.map((row) => row.measurementId).sort(),
    shippedCustomers: [...new Set(rows
      .filter((row) => row.shipped)
      .map((row) => short(row.customer ?? "")))].sort(),
    unshippedLots: [...new Set(rows
      .filter((row) => !row.shipped)
      .map((row) => row.lot))].sort(),
  };
}

function tableUnder(heading: string, headers: string[]): Map<string, string[]> {
  const marker = `\n### ${heading}\n`;
  const start = doc.indexOf(marker);
  assert.notEqual(start, -1, `docs/numbers.md has no "### ${heading}"`);
  const body = doc.slice(start + marker.length);
  const next = /\n#{2,3} /.exec(body);
  const section = body.slice(0, next === null ? undefined : next.index);
  const [header, , ...rows] = section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim().replaceAll("*", "")),
    );
  assert.deepEqual(header, headers, `${heading} column headings`);
  const values = new Map(rows.map(([label, ...cells]) => [label, cells]));
  assert.equal(values.size, rows.length, `${heading} has duplicate row labels`);
  return values;
}

const FIGURE_LABELS = [
  "Recorded readings",
  "In the look-back",
  "Still conform",
  "Now fail",
  "Indeterminate",
  "Other verdicts",
  "Require review",
  ...labels.map((lot) => `${lot} requiring review`),
  "Shipped customers requiring review",
  "Unshipped lots requiring review",
];

function numberFigures(report: ReturnType<typeof reportForCalibration>, measured: number): string[] {
  const rows = report.results.filter(flagged);
  return [
    measured,
    report.results.length,
    report.counts["still conforms"],
    report.counts["now fails"],
    report.counts.indeterminate,
    report.counts["not made worse"] + report.counts["not accepted at release"],
    rows.length,
    ...labels.map((lot) => rows.filter((row) => row.lot === lot).length),
    [...new Set(rows.filter((row) => row.shipped).map((row) => short(row.customer ?? "")))]
      .sort().join(", ") || "none",
    [...new Set(rows.filter((row) => !row.shipped).map((row) => row.lot))]
      .sort().join(", ") || "none",
  ].map(String);
}

test("the frozen thermal reference renders byte-for-byte", () => {
  assert.match(runReference("--check-thermal"), /^Verified 2 thermal reference artifacts/);
  assert.match(runReference("--check"), /^Verified 5 reference artifacts/);
});

test("the thermal label and reference inputs match the sample lab, failure and events", () => {
  assert.equal(SAMPLES.thermal.name, THERMAL_SAMPLE_NAME);
  assert.equal(THERMAL_SAMPLE_NAME, "Sterilisation temperature chain (fictional)");
  assert.deepEqual(
    {
      id: calibrationData.id,
      instrument: calibrationData.instrumentId,
      at: calibrationData.at,
      deviation: calibrationData.asFound,
      U: calibrationData.asFoundU,
      k: calibrationData.k,
    },
    reference.failure,
  );
  assert.equal(calibrationData.asFound, SAMPLE_THERMAL_FAILURE.asFound);
  assert.deepEqual(
    { id: deviation.id, at: deviation.at },
    reference.deviation,
  );
  assert.equal(deviation.id, "EV-PRT-0902-DEV");
  assert.equal(deviation.at, "2026-09-02T09:00:00.000Z");
  assert.ok(SAMPLE_THERMAL_EVENTS.some((event) => event.id === deviation.id));

  const [certificate, ...checks] = reference.history;
  const [certificateId, certificateDate, certificateDeviation, certificateU] = certificate;
  const certificateRecord = lab.calibrations.find((item) => item.id === certificateId);
  assert.equal(certificateRecord?.instrumentId, "REF-PRT");
  assert.equal(certificateRecord?.at, `${certificateDate}T09:00:00.000Z`);
  assert.equal(certificateRecord?.asFound, certificateDeviation);
  assert.equal(certificateRecord?.asFoundU, certificateU);
  assert.equal(certificateRecord?.adjusted, false);
  for (const [id, date, value, U] of checks) {
    const observed = lab.checks?.find((item) => item.id === id);
    assert.equal(observed?.instrumentId, "REF-PRT", id);
    assert.equal(observed?.at, `${date}T09:00:00.000Z`, id);
    assert.equal(observed?.value, value, id);
    assert.equal(observed?.U, U, id);
    assert.equal(observed?.k, 2, id);
  }
  assert.equal(checks.length, lab.checks?.length);

  assert.equal(
    reference.probes.length,
    lab.calibrations.filter((item) => item.instrumentId !== "REF-PRT").length,
  );
  for (const { id, instrument, at, standard, point, asFound, asLeft, asLeftU, k } of reference.probes) {
    const probe = lab.calibrations.find((item) => item.id === id);
    assert.equal(probe?.instrumentId, instrument, id);
    assert.equal(probe?.at, at, id);
    assert.equal(probe?.standardId, standard, id);
    assert.equal(probe?.link, "offset", id);
    assert.equal(probe?.point, point, id);
    assert.equal(probe?.asFound, asFound, id);
    assert.equal(probe?.adjusted, true, id);
    assert.equal(probe?.asLeft, asLeft, id);
    assert.equal(probe?.asLeftU, asLeftU, id);
    assert.equal(probe?.k, k, id);
  }
  assert.deepEqual(
    lab.measurements,
    reference.results.baseline.rows.map(thermalInput),
  );
  assert.equal(lab.instruments.every((item) => item.unit === "°C"), true);
  assert.deepEqual(
    reference.lots,
    labels.map((lot) => {
      const row = lab.measurements.find((item) => item.lot === lot);
      assert.ok(row, lot);
      return { lot, customer: row.customer, shipped: row.shipped };
    }),
  );
});

for (const name of ["baseline", "deviationPinned"] as const) {
  test(`thermal ${name} agrees with the independent reference for every row`, () => {
    const expected = reference.results[name];
    const report = reportFor(name);
    if (name === "deviationPinned") assert.equal(report.pinnedOnset, reference.deviation.at);
    const byId = new Map(report.results.map((row) => [row.measurementId, row]));
    assert.equal(byId.size, report.results.length, "report has unique measurement IDs");
    assert.deepEqual(
      [...byId.keys()].sort(),
      expected.rows.filter((row) => row.inScope).map((row) => row.id).sort(),
      "exact set of in-scope measurement IDs",
    );

    const differences: string[] = [];
    for (const row of expected.rows) {
      const actual = byId.get(row.id);
      assert.ok(actual, row.id);
      for (const field of ["lot", "customer", "shipped"] as const) {
        if (actual[field] !== row[field]) {
          differences.push(`${row.id} ${field}: engine ${actual[field]}, reference ${row[field]}`);
        }
      }
      if (reversedVerdicts[actual.overall] !== row.verdict) {
        differences.push(`${row.id} verdict: engine ${actual.overall}, reference ${row.verdict}`);
      }
      if (modelVerdicts[actual.models.step.verdict] !== row.stepVerdict) {
        differences.push(`${row.id} step model verdict: engine ${actual.models.step.verdict}, reference ${row.stepVerdict}`);
      }
      if (modelVerdicts[actual.models.bounded.verdict] !== row.boundedVerdict) {
        differences.push(`${row.id} bounded model verdict: engine ${actual.models.bounded.verdict}, reference ${row.boundedVerdict}`);
      }
      for (const [quantity, observed, predicted] of [
        ["Step bias low", actual.models.step.bias[0], row.stepBias],
        ["Step bias high", actual.models.step.bias[1], row.stepBias],
        ["Step corrected low", actual.models.step.corrected[0], row.stepCorrected],
        ["Step corrected high", actual.models.step.corrected[1], row.stepCorrected],
        ["Bounded corrected low", actual.models.bounded.corrected[0], row.boundedLow],
        ["Bounded corrected high", actual.models.bounded.corrected[1], row.boundedHigh],
        ["Step U low", actual.models.step.U[0], row.stepU],
        ["Step U high", actual.models.step.U[1], row.stepU],
        ["Step coverage low", actual.models.step.interval[0], row.stepCorrected - row.stepU],
        ["Step coverage high", actual.models.step.interval[1], row.stepCorrected + row.stepU],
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
      "not made worse": expected.counts["not made worse"],
      "not accepted at release": expected.counts["not accepted at release"],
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

test("the thermal reference pins the computed counts and flagged readings", () => {
  const { baseline, deviationPinned } = reference.results;
  assert.deepEqual(baseline.counts, {
    conform: 21,
    fail: 4,
    indeterminate: 0,
    "not made worse": 0,
    "not accepted at release": 0,
    "out of scope": 0,
  });
  assert.deepEqual(deviationPinned.counts, {
    conform: 25,
    fail: 0,
    indeterminate: 0,
    "not made worse": 0,
    "not accepted at release": 0,
    "out of scope": 0,
  });
  assert.deepEqual(baseline.byLot, {
    "ST-2606": 0, "ST-2607": 0, "ST-2608": 2, "ST-2609": 1, "ST-2610": 1,
  });
  assert.deepEqual(deviationPinned.byLot, {
    "ST-2606": 0, "ST-2607": 0, "ST-2608": 0, "ST-2609": 0, "ST-2610": 0,
  });
  assert.deepEqual(baseline.flagged, ["AC2-02", "AC2-03", "AC2-05", "AC2-08"]);
  assert.deepEqual(deviationPinned.flagged, []);
  assert.deepEqual(baseline.shippedCustomers, ["Fictional Customer A", "Fictional Customer B"]);
  assert.deepEqual(deviationPinned.shippedCustomers, []);
});

test("docs/numbers.md and submission-facts.json thermal blocks match the engine and reference", () => {
  const baseline = reportFor("baseline");
  const pinned = reportFor("deviationPinned");

  const inputs = tableUnder("Thermal inputs", ["Input", "Value"]);
  assert.deepEqual([...inputs], [
    ["Sample", ["Sterilisation temperature chain (fictional)"]],
    ["Failed instrument", ["REF-PRT"]],
    ["Failed calibration (UTC)", [calibrationData.at]],
    ["As-found error (degrees Celsius)", [String(calibrationData.asFound)]],
    ["Policy", ["Step"]],
    ["Deviation event", [deviation.id]],
    ["Deviation date (UTC)", [deviation.at]],
  ]);

  const results = tableUnder("Thermal results", ["Figure", "Saved Step", "September 2 preview"]);
  assert.deepEqual([...results.keys()], FIGURE_LABELS);
  const columns = [
    numberFigures(baseline, lab.measurements.length),
    numberFigures(pinned, lab.measurements.length),
  ];
  FIGURE_LABELS.forEach((label, index) =>
    assert.deepEqual(
      results.get(label),
      columns.map((column) => column[index]),
      label,
    ),
  );
  assert.deepEqual(columns, [
    [
      "25", "25", "21", "4", "0", "0", "4",
      "0", "0", "2", "1", "1", "A, B", "ST-2610",
    ],
    [
      "25", "25", "25", "0", "0", "0", "0",
      "0", "0", "0", "0", "0", "none", "none",
    ],
  ]);

  assert.deepEqual(facts.thermal, {
    id: "thermal",
    label: "Sterilisation temperature chain (fictional)",
    policy: "step",
    unit: "°C",
    measurements: lab.measurements.length,
    inScope: baseline.results.length,
    failedInstrument: calibrationData.instrumentId,
    failedCalibrationAt: calibrationData.at,
    asFoundErrorC: calibrationData.asFound,
    asFoundU: calibrationData.asFoundU,
    k: calibrationData.k,
    deviationEvent: deviation.id,
    deviationOnset: deviation.at,
    lots: Object.fromEntries(reference.lots.map(({ lot, customer, shipped }) => [
      lot,
      { customer: short(customer), shipped },
    ])),
    baseline: factsOf(baseline, labels),
    deviationPinned: factsOf(pinned, labels),
  });
  assert.equal(facts.thermal.baseline.verdicts.stillConform, reference.results.baseline.counts.conform);
  assert.equal(facts.thermal.baseline.verdicts.nowFail, reference.results.baseline.counts.fail);
  assert.equal(facts.thermal.baseline.verdicts.indeterminate, reference.results.baseline.counts.indeterminate);
  assert.equal(facts.thermal.deviationPinned.verdicts.stillConform, reference.results.deviationPinned.counts.conform);
});
