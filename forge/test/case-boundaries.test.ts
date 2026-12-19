import assert from "node:assert/strict";
import { test } from "node:test";
import { decimalSumText } from "../../shared/decimal.ts";
import {
  lookBack,
  type Calibration,
  type Lab,
  type Measurement,
  type Model,
  type Overall,
  type Verdict,
} from "../../shared/engine.ts";
import { sampleLabV3, SAMPLE_V3_FAILURE } from "../../shared/sample-lab.ts";
import { createCaseHandlers, type CaseDocument, type CaseView } from "../src/case-import.ts";
import { reportForCalibration } from "../src/core.ts";
import type { SiteSettings } from "../src/records.ts";
import { SETUP_REQUIRED } from "../src/service.ts";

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
        adjusted: false,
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
  return reportForCalibration(lab, failure, policy);
}

async function throughBothPaths(lab: Lab, asFound: number) {
  const [reset] = lab.calibrations;
  const [measurement] = lab.measurements;
  const { id, instrumentId, at, value, lot, lower, upper, U, decisionRule } =
    measurement;
  const { customer, shipped } = measurement;
  assert.ok(customer);
  assert.equal(shipped, true);
  const unit = lab.instruments.find(({ id }) => id === instrumentId)!.unit;
  const failure: Calibration = {
    ...reset,
    id: "FAILED-CALIBRATION",
    at: "2026-03-01T00:00:00.000Z",
    result: "fail",
    asFound,
    adjusted: false,
  };
  const document: CaseDocument = {
    version: 1,
    caseId: "release-boundary",
    title: "Release boundary",
    instruments: lab.instruments,
    calibrations: [...lab.calibrations, failure].map((row) => ({
      ...row,
      unit: lab.instruments.find(({ id }) => id === row.instrumentId)!.unit,
      k: row.k ?? 2,
      adjusted: row.adjusted ?? false,
    })),
    lots: [
      {
        id: lot,
        shipped,
        customer,
        specifications: [{ instrumentId, unit, lower, upper, U, k: 2, decisionRule }],
      },
    ],
    measurements: [{ id, instrumentId, unit, at, value, lot }],
    evidence: [],
  };
  const settings: SiteSettings = {
    projectId: "100",
    issueTypeId: "101",
    linkTypeId: "102",
    policy: "step",
    writeBack: "none",
    recordsMode: "forge-storage",
  };
  const storageJson = JSON.stringify(document);
  const getImportedCase = async () => ({
    json: storageJson,
    storageJson,
    reviews: [],
    policy: settings.policy,
    sourceDigest: "fixture-source",
    revision: "saved-revision",
  });
  const handlers = createCaseHandlers({
    readDb: {
      getImportedCase,
      getSettingsSnapshot: async () => ({
        settings,
        json: JSON.stringify(settings),
      }),
      listImportedCases: async () => ({ cases: [] }),
    },
    db: {
      getImportedCase,
      async insertImportedCase() {
        assert.fail("opening a case cannot insert it");
      },
      async updateImportedCase() {
        assert.fail("opening a case cannot update it");
      },
    },
    user: { requirePermission: async () => {} },
    reviewJira: {
      async caseLabUrl() { assert.fail("opening a case cannot read the Lab URL"); },
      async createCaseReview() { assert.fail("opening a case cannot create a review"); },
      async findCaseReview() { assert.fail("opening a case cannot search for a review"); },
      async issue() { assert.fail("opening a case cannot read a Jira review"); },
      async addLabel() { assert.fail("opening a case cannot label a review"); },
    },
    labPath: () => assert.fail("opening a case cannot compute the Lab path"),
    appContext: () => ({}),
  });
  const opened = await handlers.openCase({
    context: {
      cloudId: "boundary-site",
      accountId: "test-reviewer",
      extension: { project: { id: settings.projectId } },
    },
    payload: { caseId: document.caseId },
  });
  assert.ok(opened.ok, !opened.ok ? opened.error : undefined);
  const { report: imported } = opened.value as CaseView;
  assert.ok(imported);
  const native = reportForCalibration(lab, failure, settings.policy);
  return { imported, native };
}

test("case operations report the shared setup message before settings are saved", async () => {
  const handlers = createCaseHandlers({
    readDb: {
      getSettingsSnapshot: async () => undefined,
      listImportedCases: async () => assert.fail("an unconfigured site cannot list cases"),
      getImportedCase: async () => assert.fail("an unconfigured site cannot read a case"),
    },
    db: {
      getImportedCase: async () => assert.fail("an unconfigured site cannot read a case"),
      async insertImportedCase() {
        assert.fail("an unconfigured site cannot insert a case");
      },
      async updateImportedCase() {
        assert.fail("an unconfigured site cannot update a case");
      },
    },
    user: { requirePermission: async () => assert.fail("an unconfigured site cannot check permissions") },
    reviewJira: {
      async caseLabUrl() { assert.fail("an unconfigured site cannot read the Lab URL"); },
      async createCaseReview() { assert.fail("an unconfigured site cannot create a review"); },
      async findCaseReview() { assert.fail("an unconfigured site cannot search for a review"); },
      async issue() { assert.fail("an unconfigured site cannot read a Jira review"); },
      async addLabel() { assert.fail("an unconfigured site cannot label a review"); },
    },
    labPath: () => assert.fail("an unconfigured site cannot compute the Lab path"),
    appContext: () => ({}),
  });
  const result = await handlers.listCases({
    context: {
      cloudId: "boundary-site",
      accountId: "test-reviewer",
      extension: { project: { id: "100" } },
    },
    payload: {},
  });
  assert.deepEqual(result, { ok: false, error: SETUP_REQUIRED });
});

// Integer thousandths place each fixture input exactly.
const boundaryFixtures = [
  ["mass", "mg", 100_000_000, 99_900_000, 100_100_000, 200],
  ["pressure", "kPa", 100_000, 97_000, 101_000, 100],
  ["voltage", "V", 100, 0, 300, 25],
] as const satisfies readonly (
  readonly [name: string, unit: string, reading: number, lower: number, upper: number, band: number]
)[];

const overallByStep: Record<Verdict, Overall> = {
  conforms: "still conforms",
  fails: "now fails",
  indeterminate: "indeterminate",
};

for (const [name, unit, reading, lower, upper, band] of boundaryFixtures) {
  const boundaries = [
    ["simple lower", lower, 0, ["fails", "conforms", "conforms"]],
    ["simple upper", upper, 0, ["conforms", "conforms", "fails"]],
    ["guarded outer lower", lower - band, band, ["fails", "indeterminate", "indeterminate"]],
    ["guarded inner lower", lower + band, band, ["indeterminate", "conforms", "conforms"]],
    ["guarded inner upper", upper - band, band, ["conforms", "conforms", "indeterminate"]],
    ["guarded outer upper", upper + band, band, ["indeterminate", "indeterminate", "fails"]],
  ] as const;
  for (const [label, limit, guardBand, expected] of boundaries) {
    const positions = ["just below", "exactly at", "just above"];
    for (const [index, position] of positions.entries()) {
      test(`${name} ${position} the ${label} limit agrees through both paths`, async () => {
        const corrected = limit + index - 1;
        const lab = boundaryLab({
          value: reading / 1000,
          lower: lower / 1000,
          upper: upper / 1000,
          U: 0.05,
          decisionRule: guardBand
            ? { kind: "guarded", guardBand: guardBand / 1000 }
            : { kind: "simple" },
        });
        lab.instruments[0].unit = unit;
        const { imported, native } = await throughBothPaths(
          lab,
          (reading - corrected) / 1000,
        );
        const [row] = imported.results;
        const verdict = expected[index];
        assert.equal(row.originallyConforming, true);
        assert.equal(row.models.step.verdict, verdict);
        assert.deepEqual(row.models.step.corrected, [
          corrected / 1000,
          corrected / 1000,
        ]);
        assert.deepEqual(row.models.step.interval, [
          (corrected - 50) / 1000,
          (corrected + 50) / 1000,
        ]);
        assert.equal(row.overall, overallByStep[verdict]);
        assert.deepEqual(native.results[0].models.step, row.models.step);
        assert.equal(native.results[0].overall, row.overall);
        assert.deepEqual(native.customers, imported.customers);
      });
    }
  }
}

test("a recurring span correction above the inclusive limit fails through both paths", async () => {
  const lab = boundaryLab({ value: 1, upper: 1.3333333333333333 });
  lab.calibrations[0].link = "relative";
  lab.calibrations[0].point = 3;
  const { imported, native } = await throughBothPaths(lab, -1);
  for (const report of [imported, native]) {
    const [row] = report.results;
    // The rounded display is at the limit, but the exact correction is 4/3.
    assert.deepEqual(row.models.step.corrected, [
      1.3333333333333333,
      1.3333333333333333,
    ]);
    assert.equal(row.models.step.verdict, "fails");
    assert.equal(row.madeWorse, true);
    assert.equal(row.overall, "now fails");
    assert.deepEqual(report.customers, [
      { customer: "Voltage Works", lots: ["VOLT-01"] },
    ]);
  }
});

test("an offset converted from grams retains the displacement after adding the milligram residual", async () => {
  const lab = boundaryLab({ value: 100, lower: 98, upper: 100 });
  const [reset] = lab.calibrations;
  lab.instruments = [
    { id: "MASS-REFERENCE", unit: "g", nominal: 1, kind: "standard" },
    { id: reset.instrumentId, unit: "mg", kind: "instrument" },
  ];
  lab.calibrations = [
    { ...reset, id: "REFERENCE-PASS", instrumentId: "MASS-REFERENCE" },
    {
      ...reset,
      at: "2026-01-15T00:00:00.000Z",
      standardId: "MASS-REFERENCE",
      adjusted: true,
      asLeft: 1.0000000000000004,
      asLeftU: 0,
    },
  ];
  // Exact conversion gives 1.0000000000000005 mg before the signed residual.
  const { imported, native } = await throughBothPaths(lab, 0.0010000000000000005);
  for (const report of [imported, native]) {
    const [row] = report.results;
    assert.deepEqual(row.models.step.bias, [-1e-16, -1e-16]);
    assert.deepEqual(row.models.step.corrected, [100, 100]);
    assert.equal(row.models.step.verdict, "fails");
    assert.equal(row.overall, "now fails");
  }
});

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

test("mass-v3 evidence uses a new identity after the arithmetic upgrade", () => {
  const report = lookBack(sampleLabV3(), SAMPLE_V3_FAILURE);
  assert.equal(report.calculationSemanticsVersion, 2);
  assert.notEqual(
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
