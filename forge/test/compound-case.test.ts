import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type {
  DecisionRule,
  LookBackReport,
  Model,
  Overall,
  Verdict,
} from "../../shared/engine.ts";
import {
  createCaseHandlers,
  parseCase,
  type CaseDocument,
  type CaseReview,
  type CasePreview,
  type CaseView,
} from "../src/case-import.ts";
import type { SiteSettings } from "../src/records.ts";

const FIXTURE_URL = new URL(
  "../../../../forge/test/fixtures/cases/compound.json",
  import.meta.url,
);

interface SpecPlan {
  lower: number;
  upper: number;
  U: number;
  k: number;
  decisionRule: DecisionRule;
}

interface LotPlan {
  customer: string;
  shipped: boolean;
  specs: Record<string, SpecPlan>;
}

interface MeasurementPlan {
  id: string;
  instrumentId: string;
  at: string;
  value: number;
  lot: string;
}

interface LinkPlan {
  link: "offset" | "relative";
  /** Comparison load recorded on the adjusted pass calibration. */
  point: number;
  /** Recorded as-left residual after adjustment. */
  asLeft: number;
  /** Expanded uncertainty recorded with the as-left residual. */
  asLeftU: number;
}

interface CausePlan {
  calibrationId: string;
  instrumentId: string;
  /** First instant the gauge is calibrated against the suspect chain. */
  windowFrom: string;
  /** As-found of the failed reference standard, in the standard's unit. */
  failureAsFound: number;
  /** Expanded uncertainty of the failed reference standard as-found. */
  failureAsFoundU: number;
  /** Expanded uncertainty of the previous pass certificate as-found. */
  certificateAsFoundU: number;
  /** Fraction of the certificate-to-failure span at which the first link ran. */
  linearFraction: number;
  /** Adjusted pass calibrations from the failed standard down to the gauge. */
  links: LinkPlan[];
}

// Independent first-principles inputs for the fictional compound fixture.
// A failed standard records as-found = actual - assigned, so its reporting
// error is assigned - actual = -as-found. An offset link carries the parent
// error as a constant at the comparison load; a relative link turns the
// parent's constant error at that load into a span error per unit. Each
// calibration's own as-left residual is then added (constant for offset,
// residual / load as span for relative).
function stepBiasFor(value: number, cause: CausePlan): number {
  let constant = -cause.failureAsFound;
  let span = 0;
  for (const cal of cause.links) {
    if (cal.link === "relative") {
      const carriedSpan = span + constant / cal.point;
      span = carriedSpan + cal.asLeft / cal.point;
      constant = 0;
    } else {
      constant = constant + span * cal.point + cal.asLeft;
      span = 0;
    }
  }
  return constant + span * value;
}

interface BiasEnd {
  a: number;
  s: number;
  ua: number;
  us: number;
}

// Propagates the failed standard's error and standard uncertainty down the
// planned links for each model. Step uses the failure as-found, bounded keeps
// the zero-error certificate end as well, and linear interpolates the
// standard's error between its certificate and the failure date.
function gaugeEnds(cause: CausePlan, model: Model): BiasEnd[] {
  const certificate: BiasEnd = {
    a: 0,
    s: 0,
    ua: cause.certificateAsFoundU / 2,
    us: 0,
  };
  const failure: BiasEnd = {
    a: -cause.failureAsFound,
    s: 0,
    ua: cause.failureAsFoundU / 2,
    us: 0,
  };
  const linear: BiasEnd = {
    a: -cause.failureAsFound * cause.linearFraction,
    s: 0,
    ua: Math.hypot(
      (1 - cause.linearFraction) * certificate.ua,
      cause.linearFraction * failure.ua,
    ),
    us: 0,
  };
  let ends =
    model === "step"
      ? [failure]
      : model === "bounded"
        ? [certificate, failure]
        : [linear];
  for (const link of cause.links) {
    const own: BiasEnd =
      link.link === "relative"
        ? {
            a: 0,
            s: link.asLeft / link.point,
            ua: 0,
            us: link.asLeftU / 2 / link.point,
          }
        : {
            a: link.asLeft,
            s: 0,
            ua: link.asLeftU / 2,
            us: 0,
          };
    ends = ends.map((parent) =>
      link.link === "relative"
        ? {
            a: 0,
            s: parent.s + parent.a / link.point + own.s,
            ua: 0,
            us: Math.hypot(parent.us, parent.ua / link.point, own.us),
          }
        : {
            a: parent.a + parent.s * link.point + own.a,
            s: 0,
            ua: Math.hypot(parent.ua, parent.us * link.point, own.ua),
            us: 0,
          },
    );
  }
  return ends;
}

function modelEstimate(ends: BiasEnd[], value: number, spec: SpecPlan) {
  const points = ends.map((end) => {
    const bias = end.a + end.s * value;
    const corrected = value - bias;
    const U = spec.k * Math.hypot(spec.U / spec.k, end.ua, end.us * value);
    return { bias, corrected, U };
  });
  const low = Math.min(...points.map((point) => point.corrected));
  const high = Math.max(...points.map((point) => point.corrected));
  return {
    bias: [
      Math.min(...points.map((point) => point.bias)),
      Math.max(...points.map((point) => point.bias)),
    ] as [number, number],
    corrected: [low, high] as [number, number],
    U: [
      Math.min(...points.map((point) => point.U)),
      Math.max(...points.map((point) => point.U)),
    ] as [number, number],
    interval: [
      Math.min(...points.map((point) => point.corrected - point.U)),
      Math.max(...points.map((point) => point.corrected + point.U)),
    ] as [number, number],
    verdict: judgeFirst(low, high, spec),
  };
}

const CAUSES = {
  // PRS-REF-01 failed as-found +2 kPa. PRS-XFER-MAR and PRS-GAUGE-APR are
  // adjusted offset links at 100 kPa with as-left 0, so -2 kPa carries to
  // PRS-GAUGE-03 from its 6 April calibration onward.
  pressure: {
    calibrationId: "PRS-REF-FAIL",
    instrumentId: "PRS-GAUGE-03",
    windowFrom: "2026-04-06T08:00:00.000Z",
    failureAsFound: 2,
    failureAsFoundU: 0.02,
    certificateAsFoundU: 0.01,
    // 56 days from the 2026-01-05 certificate to the 2026-03-02 transfer
    // over 287 days to the 2026-10-19 failure.
    linearFraction: 56 / 287,
    links: [
      { link: "offset", point: 100, asLeft: 0, asLeftU: 0.01 },
      { link: "offset", point: 100, asLeft: 0, asLeftU: 0.02 },
    ],
  },
  // TRQ-REF-01 failed as-found +0.5 Nm. TRQ-XFER-MAR is an adjusted relative
  // link at 100 Nm, giving span -0.5 / 100 = -0.005 per Nm. TRQ-WRENCH-APR is
  // an adjusted relative link at 50 Nm; the parent has no constant term, so
  // the same -0.005 span reaches TRQ-WRENCH-03 from 13 April onward.
  torque: {
    calibrationId: "TRQ-REF-FAIL",
    instrumentId: "TRQ-WRENCH-03",
    windowFrom: "2026-04-13T08:00:00.000Z",
    failureAsFound: 0.5,
    failureAsFoundU: 0.02,
    certificateAsFoundU: 0.01,
    // 35 days from the 2026-02-02 certificate to the 2026-03-09 transfer
    // over 280 days to the 2026-11-09 failure.
    linearFraction: 35 / 280,
    links: [
      { link: "relative", point: 100, asLeft: 0, asLeftU: 0.02 },
      { link: "relative", point: 50, asLeft: 0, asLeftU: 0.02 },
    ],
  },
} satisfies Record<string, CausePlan>;

const LOTS: Record<string, LotPlan> = {
  "VALVE-2605-A": {
    customer: "Kestrel Hydraulics",
    shipped: true,
    specs: {
      "PRS-GAUGE-03": {
        lower: 97,
        upper: 101,
        U: 0.05,
        k: 2,
        decisionRule: { kind: "simple" },
      },
      "TRQ-WRENCH-03": {
        lower: 48,
        upper: 50.5,
        U: 0.08,
        k: 2,
        decisionRule: { kind: "guarded", guardBand: 0.1 },
      },
    },
  },
  "VALVE-2603-B": {
    customer: "Bramwell Assemblies",
    shipped: true,
    specs: {
      "PRS-GAUGE-03": {
        lower: 97,
        upper: 101,
        U: 0.05,
        k: 2,
        decisionRule: { kind: "simple" },
      },
      "TRQ-WRENCH-03": {
        lower: 48,
        upper: 50.5,
        U: 0.08,
        k: 2,
        decisionRule: { kind: "guarded", guardBand: 0.1 },
      },
    },
  },
};

const MEASUREMENTS: MeasurementPlan[] = [
  {
    id: "PRS-CTRL-01",
    instrumentId: "PRS-GAUGE-03",
    at: "2026-03-25T10:00:00.000Z",
    value: 98.0,
    lot: "VALVE-2603-B",
  },
  {
    id: "PRS-CTRL-02",
    instrumentId: "PRS-GAUGE-03",
    at: "2026-03-25T10:10:00.000Z",
    value: 98.6,
    lot: "VALVE-2603-B",
  },
  {
    id: "TRQ-CTRL-01",
    instrumentId: "TRQ-WRENCH-03",
    at: "2026-03-27T10:00:00.000Z",
    value: 49.5,
    lot: "VALVE-2603-B",
  },
  {
    id: "TRQ-CTRL-02",
    instrumentId: "TRQ-WRENCH-03",
    at: "2026-03-27T10:10:00.000Z",
    value: 49.8,
    lot: "VALVE-2603-B",
  },
  {
    id: "PRS-READ-01",
    instrumentId: "PRS-GAUGE-03",
    at: "2026-05-04T10:00:00.000Z",
    value: 100,
    lot: "VALVE-2605-A",
  },
  {
    id: "PRS-READ-02",
    instrumentId: "PRS-GAUGE-03",
    at: "2026-05-04T10:10:00.000Z",
    value: 98,
    lot: "VALVE-2605-A",
  },
  {
    id: "PRS-READ-03",
    instrumentId: "PRS-GAUGE-03",
    at: "2026-05-04T10:20:00.000Z",
    value: 97.5,
    lot: "VALVE-2605-A",
  },
  {
    id: "TRQ-READ-01",
    instrumentId: "TRQ-WRENCH-03",
    at: "2026-05-05T10:00:00.000Z",
    value: 50.38,
    lot: "VALVE-2605-A",
  },
  {
    id: "TRQ-READ-02",
    instrumentId: "TRQ-WRENCH-03",
    at: "2026-05-05T10:10:00.000Z",
    value: 50.3,
    lot: "VALVE-2605-A",
  },
  {
    id: "TRQ-READ-03",
    instrumentId: "TRQ-WRENCH-03",
    at: "2026-05-05T10:20:00.000Z",
    value: 50,
    lot: "VALVE-2605-A",
  },
];

const CONTROL_IDS = [
  "PRS-CTRL-01",
  "PRS-CTRL-02",
  "TRQ-CTRL-01",
  "TRQ-CTRL-02",
];

type CaseCalibration = CaseDocument["calibrations"][number];

function fixtureCalibration(document: CaseDocument, id: string): CaseCalibration {
  const calibration = document.calibrations.find((entry) => entry.id === id);
  assert.ok(calibration, `${id} is in the fixture`);
  return calibration;
}

// Independent control-lot check derived from the fixture, not engine output.
// The control readings predate the April calibrations, so each gauge carried
// the error inherited through its suspect chain plus its own recorded as-found
// at that April calibration.
function preAprilControlBias(
  failure: CaseCalibration,
  transfer: CaseCalibration,
  april: CaseCalibration,
): number {
  assert.equal(failure.result, "fail");
  assert.equal(transfer.adjusted, true);
  assert.equal(april.adjusted, true);
  assert.equal(transfer.standardId, failure.instrumentId);
  assert.equal(april.standardId, transfer.instrumentId);
  assert.equal(failure.unit, transfer.unit);
  assert.equal(transfer.unit, april.unit);
  assert.ok(transfer.point && april.point);
  // A failed standard's reporting error is the reverse of its as-found. An
  // adjusted link carries that error to the comparison load and adds its
  // as-left residual; a relative link turns the error into a per-unit span.
  const failureError = -failure.asFound;
  const residual = transfer.asLeft ?? 0;
  const [offset, span] =
    transfer.link === "relative"
      ? [0, failureError / transfer.point + residual / transfer.point]
      : [failureError + residual, 0];
  // The April as-found was measured against the transfer, so the transfer's
  // error at that comparison point is added to the gauge's own as-found.
  return offset + span * april.point + april.asFound;
}

function controlChecks(document: CaseDocument) {
  const aprilPressure = fixtureCalibration(document, "PRS-GAUGE-APR");
  const aprilTorque = fixtureCalibration(document, "TRQ-WRENCH-APR");
  assert.equal(aprilPressure.unit, "kPa");
  assert.equal(aprilPressure.asFound, -0.1);
  assert.equal(aprilTorque.unit, "Nm");
  assert.equal(aprilTorque.asFound, -0.2);
  const pressureBias = preAprilControlBias(
    fixtureCalibration(document, "PRS-REF-FAIL"),
    fixtureCalibration(document, "PRS-XFER-MAR"),
    aprilPressure,
  );
  const torqueBias = preAprilControlBias(
    fixtureCalibration(document, "TRQ-REF-FAIL"),
    fixtureCalibration(document, "TRQ-XFER-MAR"),
    aprilTorque,
  );
  assert.ok(Math.abs(pressureBias - -2.1) < 1e-9, `pressure control bias ${pressureBias}`);
  assert.ok(Math.abs(torqueBias - -0.45) < 1e-9, `torque control bias ${torqueBias}`);
  const rows = [
    { id: "PRS-CTRL-01", value: 98.0, bias: pressureBias },
    { id: "PRS-CTRL-02", value: 98.6, bias: pressureBias },
    { id: "TRQ-CTRL-01", value: 49.5, bias: torqueBias },
    { id: "TRQ-CTRL-02", value: 49.8, bias: torqueBias },
  ];
  return rows.map((row) => ({ ...row, corrected: row.value - row.bias }));
}

// Designed outcomes, independent of the engine run.
const PINNED = {
  pressure: {
    counts: {
      "still conforms": 2,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 0,
      "now fails": 1,
    },
    customers: [{ customer: "Kestrel Hydraulics", lots: ["VALVE-2605-A"] }],
    held: [],
    lots: [{ lot: "VALVE-2605-A", verdict: "now fails", measurements: 3 }],
    flagged: ["PRS-READ-01"],
  },
  torque: {
    counts: {
      "still conforms": 1,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 1,
      "now fails": 1,
    },
    customers: [{ customer: "Kestrel Hydraulics", lots: ["VALVE-2605-A"] }],
    held: [],
    lots: [{ lot: "VALVE-2605-A", verdict: "now fails", measurements: 3 }],
    flagged: ["TRQ-READ-01", "TRQ-READ-02"],
  },
  amendedPressure: {
    counts: {
      "still conforms": 3,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 0,
      "now fails": 0,
    },
    customers: [],
    held: [],
    lots: [{ lot: "VALVE-2605-A", verdict: "still conforms", measurements: 3 }],
    flagged: [],
  },
  linearVerdicts: {
    pressure: {
      "PRS-READ-01": "conforms",
      "PRS-READ-02": "conforms",
      "PRS-READ-03": "conforms",
    },
    torque: {
      "TRQ-READ-01": "indeterminate",
      "TRQ-READ-02": "conforms",
      "TRQ-READ-03": "conforms",
    },
  },
} as const;

function judgeFirst(low: number, high: number, spec: SpecPlan): Verdict {
  const band =
    spec.decisionRule.kind === "guarded" ? spec.decisionRule.guardBand : 0;
  const innerLower = spec.lower + band;
  const innerUpper = spec.upper - band;
  const outerLower = spec.lower - band;
  const outerUpper = spec.upper + band;
  if (low >= innerLower && high <= innerUpper) return "conforms";
  if (low > outerUpper || high < outerLower) return "fails";
  return "indeterminate";
}

const SEVERITY: Record<Overall, number> = {
  "still conforms": 0,
  "not made worse": 1,
  "not accepted at release": 2,
  indeterminate: 3,
  "now fails": 4,
};

function isFlagged(overall: Overall, madeWorse: boolean): boolean {
  return (
    overall === "now fails" ||
    overall === "indeterminate" ||
    (overall === "not accepted at release" && madeWorse)
  );
}

function expectedReport(cause: CausePlan, rows: MeasurementPlan[] = MEASUREMENTS) {
  const expectedRows = rows
    .filter(
      (row) =>
        row.instrumentId === cause.instrumentId &&
        Date.parse(row.at) >= Date.parse(cause.windowFrom),
    )
    .map((row) => {
      const lot = LOTS[row.lot];
      const spec = lot.specs[row.instrumentId];
      const band =
        spec.decisionRule.kind === "guarded" ? spec.decisionRule.guardBand : 0;
      const models = {
        step: modelEstimate(gaugeEnds(cause, "step"), row.value, spec),
        linear: modelEstimate(gaugeEnds(cause, "linear"), row.value, spec),
        bounded: modelEstimate(gaugeEnds(cause, "bounded"), row.value, spec),
      };
      const bias = stepBiasFor(row.value, cause);
      assert.ok(
        Math.abs(bias - models.step.bias[0]) < 1e-12,
        `${row.id} step bias agrees with the link propagation`,
      );
      const corrected = row.value - bias;
      const originalVerdict = judgeFirst(row.value, row.value, spec);
      const stepVerdict = models.step.verdict;
      // Bounded also retains the prior zero-bias state before the failed
      // as-found, so its bias and corrected ranges span the recorded value
      // and the Step-corrected value.
      const biasLow = models.bounded.bias[0];
      const biasHigh = models.bounded.bias[1];
      const correctedLow = models.bounded.corrected[0];
      const correctedHigh = models.bounded.corrected[1];
      const boundedVerdict = models.bounded.verdict;
      const madeWorse =
        (biasHigh > 0 && correctedLow < spec.lower + band) ||
        (biasLow < 0 && correctedHigh > spec.upper - band);
      const overall: Overall =
        originalVerdict !== "conforms"
          ? "not accepted at release"
          : boundedVerdict === "conforms"
            ? "still conforms"
            : !madeWorse
              ? "not made worse"
              : stepVerdict === "fails"
                ? "now fails"
                : "indeterminate";
      return {
        id: row.id,
        instrumentId: row.instrumentId,
        at: row.at,
        lot: row.lot,
        customer: lot.customer,
        shipped: lot.shipped,
        value: row.value,
        spec,
        bias,
        biasLow,
        biasHigh,
        corrected,
        correctedLow,
        correctedHigh,
        originalVerdict,
        stepVerdict,
        boundedVerdict,
        models,
        madeWorse,
        overall,
        flagged: isFlagged(overall, madeWorse),
      };
    })
    .sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id),
    );
  const counts: Record<Overall, number> = {
    "still conforms": 0,
    "not made worse": 0,
    "not accepted at release": 0,
    indeterminate: 0,
    "now fails": 0,
  };
  const customers = new Map<string, Set<string>>();
  const held = new Set<string>();
  const lots = new Map<string, { verdict: Overall; measurements: number }>();
  for (const row of expectedRows) {
    counts[row.overall]++;
    const current = lots.get(row.lot) ?? {
      verdict: "still conforms" as Overall,
      measurements: 0,
    };
    current.measurements++;
    if (SEVERITY[row.overall] > SEVERITY[current.verdict])
      current.verdict = row.overall;
    lots.set(row.lot, current);
    if (!row.flagged) continue;
    if (row.shipped) {
      const set = customers.get(row.customer) ?? new Set<string>();
      set.add(row.lot);
      customers.set(row.customer, set);
    } else held.add(row.lot);
  }
  return {
    calibrationId: cause.calibrationId,
    rows: expectedRows,
    flagged: expectedRows.filter((row) => row.flagged).map((row) => row.id),
    counts,
    customers: [...customers.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([customer, set]) => ({ customer, lots: [...set].sort() })),
    held: [...held].sort(),
    lots: [...lots.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([lot, entry]) => ({
        lot,
        verdict: entry.verdict,
        measurements: entry.measurements,
      })),
  };
}

function summaryOf(expected: ReturnType<typeof expectedReport>) {
  return {
    counts: expected.counts,
    customers: expected.customers,
    held: expected.held,
    lots: expected.lots,
    flagged: expected.flagged,
  };
}

function assertReportMatches(
  report: LookBackReport,
  expected: ReturnType<typeof expectedReport>,
) {
  assert.deepEqual(report.counts, expected.counts);
  assert.deepEqual(report.customers, expected.customers);
  assert.deepEqual(report.held, expected.held);
  assert.deepEqual(report.lots, expected.lots);
  assert.deepEqual(
    report.results.map((row) => row.measurementId),
    expected.rows.map((row) => row.id),
  );
  const actualById = new Map(
    report.results.map((row) => [row.measurementId, row]),
  );
  const close = (actual: number, wanted: number, label: string) =>
    assert.ok(
      Math.abs(actual - wanted) < 1e-9,
      `${label}: engine ${actual} vs expected ${wanted}`,
    );
  for (const row of expected.rows) {
    const actual = actualById.get(row.id)!;
    assert.equal(actual.instrumentId, row.instrumentId, `${row.id} instrument`);
    assert.equal(actual.at, row.at, `${row.id} at`);
    assert.equal(actual.lot, row.lot, `${row.id} lot`);
    assert.equal(actual.customer, row.customer, `${row.id} customer`);
    assert.equal(actual.shipped, row.shipped, `${row.id} shipped`);
    assert.equal(actual.value, row.value, `${row.id} value`);
    assert.equal(actual.lower, row.spec.lower, `${row.id} lower`);
    assert.equal(actual.upper, row.spec.upper, `${row.id} upper`);
    assert.equal(actual.U, row.spec.U, `${row.id} U`);
    assert.equal(actual.k, row.spec.k, `${row.id} k`);
    assert.deepEqual(
      actual.decisionRule,
      row.spec.decisionRule,
      `${row.id} rule`,
    );
    assert.equal(
      actual.originallyConforming,
      row.originalVerdict === "conforms",
      `${row.id} originally conforming`,
    );
    for (const model of ["step", "linear", "bounded"] as const) {
      const actualModel = actual.models[model];
      const expectedModel = row.models[model];
      assert.equal(
        actualModel.verdict,
        expectedModel.verdict,
        `${row.id} ${model} verdict`,
      );
      close(
        actualModel.bias[0],
        expectedModel.bias[0],
        `${row.id} ${model} bias low`,
      );
      close(
        actualModel.bias[1],
        expectedModel.bias[1],
        `${row.id} ${model} bias high`,
      );
      close(
        actualModel.corrected[0],
        expectedModel.corrected[0],
        `${row.id} ${model} corrected low`,
      );
      close(
        actualModel.corrected[1],
        expectedModel.corrected[1],
        `${row.id} ${model} corrected high`,
      );
      close(actualModel.U[0], expectedModel.U[0], `${row.id} ${model} U low`);
      close(actualModel.U[1], expectedModel.U[1], `${row.id} ${model} U high`);
      close(
        actualModel.interval[0],
        expectedModel.interval[0],
        `${row.id} ${model} interval low`,
      );
      close(
        actualModel.interval[1],
        expectedModel.interval[1],
        `${row.id} ${model} interval high`,
      );
    }
    assert.equal(actual.overall, row.overall, `${row.id} overall`);
    assert.equal(actual.madeWorse, row.madeWorse, `${row.id} made worse`);
    assert.equal(
      isFlagged(actual.overall, actual.madeWorse),
      row.flagged,
      `${row.id} flagged`,
    );
  }
}

interface StoredCase {
  caseId: string;
  json: string;
  storageJson: string;
  policy: Model;
  sourceDigest: string;
  revision: string;
  reviews: CaseReview[];
}

function compoundFixture() {
  const settings: SiteSettings = {
    projectId: "10000",
    issueTypeId: "10100",
    linkTypeId: "10200",
    policy: "step",
    writeBack: "none",
    recordsMode: "forge-storage",
  };
  const settingsJson = JSON.stringify(settings);
  let stored: StoredCase | undefined;
  const getImportedCase = async (
    _site: string,
    _projectId: string,
    caseId: string,
  ) => (stored?.caseId === caseId ? stored : undefined);
  const handlers = createCaseHandlers({
    readDb: {
      getSettingsSnapshot: async (_site: string) => ({
        settings,
        json: settingsJson,
      }),
      getImportedCase,
      listImportedCases: async () => ({ cases: [] }),
    },
    db: {
      getImportedCase,
      async insertImportedCase(
        _site,
        _projectId,
        document,
        policy,
        sourceDigest,
        revision,
        writtenSettings,
      ) {
        assert.equal(writtenSettings, settingsJson);
        assert.equal(stored, undefined);
        const json = JSON.stringify(document);
        stored = {
          caseId: document.caseId,
          json,
          storageJson: json,
          policy,
          sourceDigest,
          revision,
          reviews: [],
        };
      },
      async updateImportedCase(
        _site,
        _projectId,
        document,
        expected,
        revision,
        writtenSettings,
        reviews,
      ) {
        assert.equal(writtenSettings, settingsJson);
        if (
          !stored ||
          expected.revision !== stored.revision ||
          expected.storageJson !== stored.storageJson
        )
          return false;
        const json = JSON.stringify(document);
        stored = {
          ...stored,
          json,
          storageJson: reviews.length
            ? JSON.stringify({ document, reviews })
            : json,
          revision,
          reviews,
        };
        return true;
      },
    },
    user: { requirePermission: async () => {} },
    reviewJira: {
      async caseLabUrl() {
        assert.fail("case import does not read a Lab URL");
      },
      async createCaseReview() {
        assert.fail("case import does not create a review");
      },
      async findCaseReview() {
        assert.fail("case import does not search for reviews");
      },
      async issue() {
        assert.fail("case import does not read a Jira issue");
      },
      async addLabel() {
        assert.fail("case import does not label a Jira issue");
      },
    },
    labPath: () => assert.fail("case import does not build a Lab path"),
    appContext: () => ({}),
  });
  const context = {
    cloudId: "compound-site",
    accountId: "compound-reviewer",
    extension: { project: { id: settings.projectId } },
  };
  return { handlers, context, getStored: () => stored };
}

type HandlerReply<T> = { ok: true; value: T } | { ok: false; error: string };

async function ok<T>(request: Promise<unknown>): Promise<T> {
  const reply = (await request) as HandlerReply<T>;
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

test("two independent reference failures each flag the shared shipped lot while the control lot still conforms after the inherited error correction", async () => {
  const { handlers, context, getStored } = compoundFixture();
  const json = readFileSync(FIXTURE_URL, "utf8");
  const document = parseCase(json);
  const controls = controlChecks(document);
  const pressureExpected = expectedReport(CAUSES.pressure);
  const torqueExpected = expectedReport(CAUSES.torque);
  assert.deepEqual(summaryOf(pressureExpected), PINNED.pressure);
  assert.deepEqual(summaryOf(torqueExpected), PINNED.torque);
  assert.deepEqual(
    Object.fromEntries(
      pressureExpected.rows.map((row) => [row.id, row.models.linear.verdict]),
    ),
    PINNED.linearVerdicts.pressure,
  );
  assert.deepEqual(
    Object.fromEntries(
      torqueExpected.rows.map((row) => [row.id, row.models.linear.verdict]),
    ),
    PINNED.linearVerdicts.torque,
  );
  assert.equal(document.measurements.length, 10);
  assert.deepEqual(
    document.measurements
      .filter((row) => row.lot === "VALVE-2603-B")
      .map((row) => row.id)
      .sort(),
    CONTROL_IDS,
  );
  assert.equal(
    document.measurements.find((row) => row.id === "PRS-READ-01")?.value,
    100,
  );
  assert.equal(
    document.measurements.find((row) => row.id === "TRQ-READ-01")?.value,
    50.38,
  );
  for (const expected of controls) {
    const row = document.measurements.find((entry) => entry.id === expected.id);
    assert.ok(row, `${expected.id} is in the fixture`);
    assert.equal(row.value, expected.value, `${expected.id} fixture value`);
    assert.equal(row.lot, "VALVE-2603-B", `${expected.id} lot`);
    assert.equal(
      MEASUREMENTS.find((entry) => entry.id === expected.id)?.value,
      expected.value,
      `${expected.id} plan value`,
    );
    const spec = LOTS[row.lot].specs[row.instrumentId];
    assert.equal(
      judgeFirst(row.value, row.value, spec),
      "conforms",
      `${expected.id} recorded value conforms`,
    );
    assert.equal(
      judgeFirst(expected.corrected, expected.corrected, spec),
      "conforms",
      `${expected.id} still conforms after the inherited pre-April error correction`,
    );
  }

  const preview = await ok<CasePreview>(
    handlers.previewCase({ context, payload: { json } }),
  );
  assert.equal(preview.caseId, "compound-valve-2026");
  assert.equal(preview.source, "imported");
  assert.deepEqual(preview.counts, {
    instruments: 6,
    calibrations: 8,
    lots: 2,
    measurements: 10,
    evidence: 2,
  });
  assert.deepEqual(
    preview.lookBacks.map((entry) => entry.calibrationId),
    ["PRS-REF-FAIL", "TRQ-REF-FAIL"],
  );
  for (const [index, expected] of [pressureExpected, torqueExpected].entries()) {
    const summary = preview.lookBacks[index];
    assert.deepEqual(summary.counts, expected.counts);
    assert.deepEqual(summary.customers, expected.customers);
    assert.deepEqual(summary.held, expected.held);
    assert.deepEqual(summary.lots, expected.lots);
  }
  assert.equal(getStored(), undefined);

  const saved = await ok<CaseView>(
    handlers.importCase({ context, payload: { json, digest: preview.digest } }),
  );
  assert.equal(saved.caseId, "compound-valve-2026");
  assert.ok(saved.revision.length > 0);
  assert.ok(saved.report);
  assertReportMatches(saved.report, pressureExpected);

  const openedPressure = await ok<CaseView>(
    handlers.openCase({
      context,
      payload: { caseId: saved.caseId, calibrationId: "PRS-REF-FAIL" },
    }),
  );
  const openedTorque = await ok<CaseView>(
    handlers.openCase({
      context,
      payload: { caseId: saved.caseId, calibrationId: "TRQ-REF-FAIL" },
    }),
  );
  assertReportMatches(openedPressure.report!, pressureExpected);
  assertReportMatches(openedTorque.report!, torqueExpected);

  // Both failure reports independently put the same shipped lot and customer on review.
  assert.deepEqual(openedPressure.report!.customers, [
    { customer: "Kestrel Hydraulics", lots: ["VALVE-2605-A"] },
  ]);
  assert.deepEqual(openedTorque.report!.customers, [
    { customer: "Kestrel Hydraulics", lots: ["VALVE-2605-A"] },
  ]);
  assert.deepEqual(openedPressure.report!.held, []);
  assert.deepEqual(openedTorque.report!.held, []);
  assert.deepEqual(pressureExpected.flagged, ["PRS-READ-01"]);
  assert.deepEqual(torqueExpected.flagged, ["TRQ-READ-01", "TRQ-READ-02"]);
  assert.deepEqual(
    pressureExpected.flagged.filter((id) => torqueExpected.flagged.includes(id)),
    [],
  );

  // The control lot readings predate each gauge's April calibration, so neither engine exposure window contains them and they are in neither report.
  for (const report of [openedPressure.report!, openedTorque.report!]) {
    const ids = report.results.map((row) => row.measurementId);
    assert.deepEqual(ids.filter((id) => CONTROL_IDS.includes(id)), []);
    assert.deepEqual(ids.filter((id) => id.includes("CTRL")), []);
    assert.deepEqual(
      report.results.filter((row) => row.lot === "VALVE-2603-B"),
      [],
    );
    assert.deepEqual(
      report.results.filter((row) => row.customer === "Bramwell Assemblies"),
      [],
    );
    assert.deepEqual(
      report.lots.filter((row) => row.lot === "VALVE-2603-B"),
      [],
    );
  }
});

test("a measurement amendment clears the pressure finding while the torque cause keeps the lot on review", async () => {
  const { handlers, context, getStored } = compoundFixture();
  const json = readFileSync(FIXTURE_URL, "utf8");
  const preview = await ok<CasePreview>(
    handlers.previewCase({ context, payload: { json } }),
  );
  const saved = await ok<CaseView>(
    handlers.importCase({ context, payload: { json, digest: preview.digest } }),
  );
  assert.ok(saved.report);
  assertReportMatches(saved.report, expectedReport(CAUSES.pressure));

  const amendedMeasurements = MEASUREMENTS.map((row) =>
    row.id === "PRS-READ-01" ? { ...row, value: 98.5 } : row,
  );
  const amendedPressure = expectedReport(CAUSES.pressure, amendedMeasurements);
  const unchangedTorque = expectedReport(CAUSES.torque);
  assert.deepEqual(summaryOf(amendedPressure), PINNED.amendedPressure);
  assert.deepEqual(summaryOf(unchangedTorque), PINNED.torque);

  const rows = [
    {
      id: "PRS-READ-01",
      instrumentId: "PRS-GAUGE-03",
      at: "2026-05-04T10:00:00.000Z",
      value: 98.5,
      lot: "VALVE-2605-A",
    },
  ];
  const payload = {
    caseId: saved.caseId,
    calibrationId: "PRS-REF-FAIL",
    revision: saved.revision,
    rows,
  };
  const previewAmendment = await ok<CaseView>(
    handlers.previewCaseAmendment({ context, payload }),
  );
  assert.equal(previewAmendment.revision, saved.revision);
  assertReportMatches(previewAmendment.report!, amendedPressure);
  assert.deepEqual(
    previewAmendment.lookBacks.map((entry) => entry.calibrationId),
    ["PRS-REF-FAIL", "TRQ-REF-FAIL"],
  );
  assert.deepEqual(previewAmendment.lookBacks[0].counts, amendedPressure.counts);
  assert.deepEqual(previewAmendment.lookBacks[0].customers, []);
  assert.deepEqual(previewAmendment.lookBacks[0].held, []);
  assert.deepEqual(previewAmendment.lookBacks[1].counts, unchangedTorque.counts);
  assert.deepEqual(previewAmendment.lookBacks[1].customers, [
    { customer: "Kestrel Hydraulics", lots: ["VALVE-2605-A"] },
  ]);
  assert.deepEqual(previewAmendment.comparison?.savedFailures, [
    "PRS-READ-01",
  ]);
  assert.deepEqual(previewAmendment.comparison?.proposedFailures, []);
  assert.deepEqual(previewAmendment.comparison?.savedCustomers, [
    { customer: "Kestrel Hydraulics", lots: ["VALVE-2605-A"] },
  ]);
  assert.deepEqual(previewAmendment.comparison?.proposedCustomers, []);

  // Previewing the CSV leaves the saved revision and its original pressure finding untouched.
  assert.equal(getStored()?.revision, saved.revision);
  const beforeSave = await ok<CaseView>(
    handlers.openCase({
      context,
      payload: { caseId: saved.caseId, calibrationId: "PRS-REF-FAIL" },
    }),
  );
  assert.equal(beforeSave.revision, saved.revision);
  assertReportMatches(beforeSave.report!, expectedReport(CAUSES.pressure));

  const amended = await ok<CaseView>(
    handlers.amendCaseMeasurements({
      context,
      payload: { ...payload, digest: previewAmendment.digest },
    }),
  );
  assert.notEqual(amended.revision, saved.revision);
  assert.equal(amended.caseId, saved.caseId);
  assert.equal(
    amended.lab.measurements.find((row) => row.id === "PRS-READ-01")?.value,
    98.5,
  );
  assertReportMatches(amended.report!, amendedPressure);
  assert.deepEqual(amended.lookBacks[0].counts, amendedPressure.counts);
  assert.deepEqual(amended.lookBacks[0].customers, []);
  assert.deepEqual(amended.lookBacks[0].held, []);
  assert.deepEqual(amended.lookBacks[0].lots, amendedPressure.lots);
  assert.deepEqual(amended.lookBacks[1].counts, unchangedTorque.counts);
  assert.deepEqual(amended.lookBacks[1].customers, [
    { customer: "Kestrel Hydraulics", lots: ["VALVE-2605-A"] },
  ]);
  assert.deepEqual(amended.lookBacks[1].lots, unchangedTorque.lots);

  const pressureAfter = await ok<CaseView>(
    handlers.openCase({
      context,
      payload: { caseId: saved.caseId, calibrationId: "PRS-REF-FAIL" },
    }),
  );
  const surviving = await ok<CaseView>(
    handlers.openCase({
      context,
      payload: { caseId: saved.caseId, calibrationId: "TRQ-REF-FAIL" },
    }),
  );
  assert.equal(pressureAfter.revision, amended.revision);
  assert.equal(surviving.revision, amended.revision);
  assertReportMatches(pressureAfter.report!, amendedPressure);
  assertReportMatches(surviving.report!, unchangedTorque);
  assert.deepEqual(pressureAfter.report!.customers, []);
  assert.equal(pressureAfter.report!.counts["now fails"], 0);
  assert.deepEqual(surviving.report!.customers, [
    { customer: "Kestrel Hydraulics", lots: ["VALVE-2605-A"] },
  ]);
  assert.equal(surviving.report!.counts["now fails"], 1);
  assert.equal(surviving.report!.counts.indeterminate, 1);
  const survivingFlagged = surviving.report!.results
    .filter((row) => isFlagged(row.overall, row.madeWorse))
    .map((row) => row.measurementId);
  assert.deepEqual(survivingFlagged, ["TRQ-READ-01", "TRQ-READ-02"]);
  const lotsStillNeedingReview = [
    ...new Set(
      surviving.report!.results
        .filter(
          (row) =>
            isFlagged(row.overall, row.madeWorse) &&
            row.shipped &&
            row.lot === "VALVE-2605-A",
        )
        .map((row) => row.lot),
    ),
  ];
  assert.deepEqual(lotsStillNeedingReview, ["VALVE-2605-A"]);
});
