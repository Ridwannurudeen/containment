import assert from "node:assert/strict";
import { test } from "node:test";
import { decimalSumText } from "../../shared/decimal.ts";
import {
  lookBack,
  type Calibration,
  type Lab,
  type Measurement,
  type Model,
} from "../../shared/engine.ts";
import { sampleLabV3, SAMPLE_V3_FAILURE } from "../../shared/sample-lab.ts";

function boundaryLab(overrides: Partial<Measurement> = {}): Lab {
  return {
    instruments: [{ id: "VOLTMETER", unit: "V", kind: "instrument" }],
    calibrations: [
      {
        id: "VOLT-PASS",
        instrumentId: "VOLTMETER",
        at: "2026-01-01T00:00:00.000Z",
        link: "offset",
        result: "pass",
        asFound: 0,
        asFoundU: 0,
      },
    ],
    measurements: [
      {
        id: "VOLT-READ",
        instrumentId: "VOLTMETER",
        at: "2026-02-01T00:00:00.000Z",
        lower: 0,
        upper: 0.3,
        value: 0.1,
        U: 0,
        decisionRule: { kind: "simple" },
        lot: "VOLT-01",
        customer: "Voltage Works",
        shipped: true,
        ...overrides,
      },
    ],
  };
}

function assess(
  lab: Lab,
  asFound: number,
  instrumentId = "VOLTMETER",
  policy: Model = "step",
) {
  const reset = lab.calibrations.find((row) => row.instrumentId === instrumentId)!;
  const failure: Calibration = {
    id: "VOLT-FAIL",
    instrumentId,
    at: "2026-03-01T00:00:00.000Z",
    link: reset.link,
    point: reset.point,
    result: "fail",
    asFound,
    asFoundU: 0,
  };
  return lookBack(
    lab,
    { ...failure, dateSource: "test" },
    policy,
    failure,
    { decisionArithmetic: "decimal" },
  );
}

test("decimal correction accepts the inclusive limit and distinguishes adjacent specifications", () => {
  for (const [upper, verdict] of [
    [0.3, "still conforms"],
    [0.29999999999999993, "now fails"],
    [0.30000000000000004, "still conforms"],
  ] as const) {
    const report = assess(boundaryLab({ upper }), -0.2);
    const [row] = report.results;
    assert.equal(row.overall, verdict, `upper ${upper}`);
    assert.deepEqual(row.models.step.corrected, [0.3, 0.3]);
    assert.deepEqual(row.models.step.interval, [0.3, 0.3]);
    assert.equal(row.madeWorse, verdict === "now fails");
    assert.equal(report.customers.length, verdict === "now fails" ? 1 : 0);
  }
});

test("a small outward correction remains significant at an exact release limit", () => {
  const [row] = assess(boundaryLab({ value: 0.3 }), -1e-18).results;
  assert.equal(row.originallyConforming, true);
  assert.equal(row.models.step.verdict, "fails");
  assert.equal(row.madeWorse, true);
  assert.equal(row.overall, "now fails");
});

test("a decimal guard band at half-width leaves one inclusive midpoint", () => {
  const spec: Partial<Measurement> = {
    value: 0.2,
    lower: 0.1,
    upper: 0.3,
    decisionRule: { kind: "guarded", guardBand: 0.1 },
  };
  const [row] = assess(boundaryLab(spec), 0).results;
  assert.equal(row.originallyConforming, true);
  assert.equal(row.overall, "still conforms");
  assert.equal(row.models.step.verdict, "conforms");
  assert.throws(
    () =>
      assess(
        boundaryLab({
          ...spec,
          decisionRule: { kind: "guarded", guardBand: 0.10000000000000002 },
        }),
        0,
      ),
    /measurement VOLT-READ: invalid measurement or agreed decision rule/,
  );
});

test("guarded correction reaching an inclusive limit neither fails nor makes a reading worse", () => {
  const [row] = assess(
    boundaryLab({ decisionRule: { kind: "guarded", guardBand: 0.1 } }),
    -0.1,
  ).results;
  assert.equal(row.models.step.verdict, "conforms");
  assert.equal(row.overall, "still conforms");
  assert.equal(row.madeWorse, false);
});

test("inherited offset plus the child's reported residual retains the inclusive limit", () => {
  const lab = boundaryLab({ upper: 0.4 });
  lab.instruments.push({ id: "REFERENCE", unit: "V", kind: "instrument" });
  const [child] = lab.calibrations;
  lab.calibrations = [
    { ...child, id: "REFERENCE-PASS", instrumentId: "REFERENCE" },
    {
      ...child,
      at: "2026-01-15T00:00:00.000Z",
      standardId: "REFERENCE",
      adjusted: true,
      asLeft: -0.1,
      asLeftU: 0,
    },
  ];
  const [row] = assess(lab, -0.2, "REFERENCE").results;
  assert.deepEqual(row.models.step.bias, [-0.3, -0.3]);
  assert.deepEqual(row.models.step.corrected, [0.4, 0.4]);
  assert.equal(row.overall, "still conforms");
});

test("a scaled error at an inclusive decimal limit retains the verdict", () => {
  const lab = boundaryLab({ upper: 0.11 });
  lab.calibrations[0].link = "relative";
  lab.calibrations[0].point = 1;
  const [row] = assess(lab, -0.1).results;
  assert.deepEqual(row.models.step.bias, [-0.01, -0.01]);
  assert.deepEqual(row.models.step.corrected, [0.11, 0.11]);
  assert.equal(row.overall, "still conforms");
});

test("a terminating decimal span ratio does not move the result outside the limit", () => {
  for (const [point, asFound, upper, bias] of [
    [0.1, -0.07, 1.7, -0.7],
    [0.7, -0.14, 1.2, -0.2],
  ]) {
    const lab = boundaryLab({ value: 1, upper });
    lab.calibrations[0].link = "relative";
    lab.calibrations[0].point = point;
    const [row] = assess(lab, asFound).results;
    assert.equal(row.overall, "still conforms");
    assert.deepEqual(row.models.step.bias, [bias, bias]);
    assert.deepEqual(row.models.step.corrected, [upper, upper]);
  }
});

test("recurring span ratios retain the model's multiplication at the comparison load", () => {
  for (const [point, asFound, upper] of [
    [93, -1, 94],
    [41, -7, 48],
    [43, -7, 50],
  ]) {
    const lab = boundaryLab({ value: point, upper });
    lab.calibrations[0].link = "relative";
    lab.calibrations[0].point = point;
    const report = assess(lab, asFound);
    const [row] = report.results;
    assert.equal(row.overall, "still conforms", `comparison load ${point}`);
    assert.deepEqual(row.models.step.bias, [asFound, asFound]);
    assert.deepEqual(report.customers, []);
  }
});

test("an inherited offset carried over a relative link uses its terminating ratio", () => {
  const lab = boundaryLab({ value: 1, upper: 1.7 });
  lab.instruments.push({ id: "REFERENCE", unit: "V", kind: "instrument" });
  const [child] = lab.calibrations;
  lab.calibrations = [
    { ...child, id: "REFERENCE-PASS", instrumentId: "REFERENCE" },
    {
      ...child,
      at: "2026-01-15T00:00:00.000Z",
      standardId: "REFERENCE",
      link: "relative",
      point: 0.1,
      adjusted: true,
    },
  ];
  const [row] = assess(lab, -0.07, "REFERENCE").results;
  assert.equal(row.overall, "still conforms");
  assert.deepEqual(row.models.step.bias, [-0.7, -0.7]);
});

test("the linear midpoint of two decimal errors accepts the exact limit", () => {
  const lab = boundaryLab({ upper: 0.25, at: "2026-01-30T12:00:00.000Z" });
  lab.calibrations[0].asFound = -0.1;
  const [row] = assess(lab, -0.2, "VOLTMETER", "linear").results;
  assert.equal(row.models.linear.verdict, "conforms");
  assert.deepEqual(row.models.linear.bias, [-0.15, -0.15]);
  assert.deepEqual(row.models.linear.corrected, [0.25, 0.25]);
  assert.equal(row.overall, "indeterminate");
});

test("linear interpolation recovers a terminating bias from a recurring time fraction", () => {
  const lab = boundaryLab({
    upper: 100.7,
    value: 100,
    at: "2026-02-15T21:20:00.000Z",
  });
  const [row] = assess(lab, -0.9, "VOLTMETER", "linear").results;
  assert.equal(row.models.linear.verdict, "conforms");
  assert.deepEqual(row.models.linear.bias, [-0.7, -0.7]);
  assert.equal(row.overall, "indeterminate");
});

test("the established mass-v3 route retains its evidence identity", () => {
  const report = lookBack(sampleLabV3(), SAMPLE_V3_FAILURE);
  assert.equal(
    report.hash,
    "67bae0f42988dd7d692f02ad1cb14e5f74f0f523318f2d00bc7c4601fd66c15f",
  );
});

test("arithmetic text exposes a corrected endpoint beyond the display number's precision", () => {
  assert.equal(decimalSumText(0.3, 1e-18), "0.300000000000000001");
  assert.equal(decimalSumText(-1e20, 0.1), "-99999999999999999999.9");
  assert.equal(decimalSumText(-1e-7, -1e-9), "-1.01e-7");
  assert.equal(decimalSumText(1e22, 1e20), "1.01e+22");
  assert.equal(decimalSumText(0.2, -0.2), "0");
});
