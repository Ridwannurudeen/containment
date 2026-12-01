import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type Calibration,
  type Lab,
  lookBack,
  type Measurement,
  type MeasurementResult,
  NO_CUSTOMER,
} from "../src/engine.js";
import { sampleLab } from "../src/sample-lab.js";

const T0 = "2026-01-01T00:00:00.000Z";
const T_MID = "2026-01-11T00:00:00.000Z";
const T_FAIL = "2026-01-21T00:00:00.000Z";

function day(d: number, h = 0): string {
  return new Date(Date.UTC(2026, 0, d, h)).toISOString();
}

function measurement(
  id: string,
  instrumentId: string,
  at: string,
  value: number,
  extra: Partial<Measurement> = {},
): Measurement {
  return {
    id,
    instrumentId,
    at,
    value,
    lower: 99_999,
    upper: 100_001,
    u: 0.2,
    lot: "2291",
    ...extra,
  };
}

/** Units are mg. REF-100G (100 g) passes on 1 Jan and calibrates BAL-01 on 11 Jan (mid window). */
function workedLab(): Lab {
  return {
    instruments: [
      { id: "REF-100G", kind: "standard", nominal: 100_000, unit: "mg" },
      { id: "REF-B", kind: "standard", nominal: 100_000, unit: "mg" },
      { id: "BAL-01", kind: "instrument", unit: "mg" },
      { id: "PIP-01", kind: "instrument", unit: "mg" },
    ],
    calibrations: [
      cal("c1", "REF-100G", T0, undefined),
      cal("c2", "BAL-01", day(-5), "REF-B"),
      cal("c3", "BAL-01", T_MID, "REF-100G"),
      cal("c4", "PIP-01", day(12), "BAL-01", { point: 1_000 }),
      cal("c5", "BAL-01", day(18), "REF-B"),
    ],
    measurements: [
      measurement("m-before", "BAL-01", day(10), 100_000.6),
      measurement("m-ok", "BAL-01", day(12), 99_999.5, { customer: "Acme" }),
      measurement("m-fail", "BAL-01", day(13), 100_000.6, {
        customer: "Acme",
        shipped: true,
      }),
      measurement("m-ind", "BAL-01", day(14), 100_000.1, {
        lot: "2292",
        customer: "Borealis",
        shipped: true,
      }),
      measurement("m-after-recal", "BAL-01", day(19), 100_000.6),
      measurement("m-pip", "PIP-01", day(15), 1_000, {
        lower: 990,
        upper: 1_010,
        u: 2,
        lot: "2290",
      }),
    ],
  };
}

function cal(
  id: string,
  instrumentId: string,
  at: string,
  standardId: string | undefined,
  extra: Partial<Calibration> = {},
): Calibration {
  return {
    id,
    instrumentId,
    at,
    standardId,
    link: "relative",
    result: "pass",
    asFound: 0,
    asFoundU: 0,
    ...extra,
  };
}

const REF_FAILURE = {
  instrumentId: "REF-100G",
  at: T_FAIL,
  asFound: 0.8,
  asFoundU: 0.1,
  dateSource: "test",
};

function byId(results: MeasurementResult[], id: string): MeasurementResult {
  const found = results.find((r) => r.measurementId === id);
  assert.ok(found, `missing result ${id}`);
  return found;
}

describe("look-back: the three worked rows", () => {
  const report = lookBack(workedLab(), REF_FAILURE);

  test("a heavy standard makes the balance read low (bias is negative)", () => {
    const row = byId(report.results, "m-fail");
    assert.ok(row.models.step.bias[0] < 0);
    assert.ok(Math.abs(row.models.step.bias[0] - -0.8) < 1e-4);
    assert.deepEqual(row.paths, [["REF-100G", "BAL-01"]]);
  });

  test("U combines the measurement and as-found uncertainty in quadrature", () => {
    const [low, high] = byId(report.results, "m-ok").models.step.interval;
    assert.ok(Math.abs((high - low) / 2 - Math.sqrt(0.05)) < 1e-5);
  });

  test("v = -0.50 mg still conforms", () => {
    const row = byId(report.results, "m-ok");
    assert.equal(row.models.step.verdict, "conforms");
    assert.equal(row.models.bounded.verdict, "conforms");
    assert.equal(row.overall, "still conforms");
  });

  test("v = +0.60 mg now fails under step, linear is indeterminate", () => {
    const row = byId(report.results, "m-fail");
    assert.equal(row.models.step.verdict, "fails");
    assert.ok(Math.abs(row.models.linear.bias[0] - -0.4) < 1e-4);
    assert.equal(row.models.linear.verdict, "indeterminate");
    assert.equal(row.overall, "now fails");
    assert.equal(row.originallyConforming, true);
  });

  test("v = +0.10 mg is indeterminate", () => {
    const row = byId(report.results, "m-ind");
    assert.equal(row.models.step.verdict, "indeterminate");
    assert.equal(row.overall, "indeterminate");
  });

  test("measurements before the suspect calibration or after a good recalibration are excluded", () => {
    const ids = report.results.map((r) => r.measurementId);
    assert.ok(!ids.includes("m-before"));
    assert.ok(!ids.includes("m-after-recal"));
  });

  test("depth 2: the pipette inherits 8 ppm, about -0.008 mg at 1 g, and still conforms", () => {
    const row = byId(report.results, "m-pip");
    assert.deepEqual(row.paths, [["REF-100G", "BAL-01", "PIP-01"]]);
    assert.ok(Math.abs(row.models.step.bias[0] - -0.008) < 1e-6);
    assert.equal(row.overall, "still conforms");
  });

  test("counts, lots and customers roll up worst-first", () => {
    assert.deepEqual(report.counts, {
      "still conforms": 2,
      "not made worse": 0,
      "out of tolerance at release": 0,
      indeterminate: 1,
      "now fails": 1,
    });
    const lot2291 = report.lots.find((l) => l.lot === "2291");
    assert.equal(lot2291?.verdict, "now fails");
    const lot2290 = report.lots.find((l) => l.lot === "2290");
    assert.equal(lot2290?.verdict, "still conforms");
    assert.deepEqual(
      report.customers.map((c) => [c.customer, c.lots]),
      [
        ["Acme", ["2291"]],
        ["Borealis", ["2292"]],
      ],
    );
  });

  test("lists every affected instrument with its window", () => {
    assert.deepEqual(
      report.exposures.map((e) => e.instrumentId),
      ["REF-100G", "BAL-01", "PIP-01"],
    );
  });
});

describe("look-back: signs, links and timing", () => {
  test("an indicating instrument that reads high has its readings corrected down", () => {
    const lab: Lab = {
      instruments: [{ id: "G-1", kind: "instrument", unit: "mm" }],
      calibrations: [cal("g", "G-1", day(1), undefined, { link: "offset" })],
      measurements: [
        measurement("x", "G-1", day(5), 0.2, { lower: -1, upper: 1, u: 0 }),
      ],
    };
    const report = lookBack(lab, {
      instrumentId: "G-1",
      at: day(11),
      asFound: 0.5,
      asFoundU: 0,
      dateSource: "test",
    });
    const row = byId(report.results, "x");
    assert.deepEqual(row.models.step.corrected, [-0.3, -0.3]);
    assert.ok(Math.abs(row.models.linear.corrected[0] - -0.0) < 1e-9);
  });

  test("an offset link carries the absolute error; a standard calibrated from a standard keeps the sign", () => {
    const lab: Lab = {
      instruments: [
        { id: "R", kind: "standard", nominal: 10, unit: "g" },
        { id: "W", kind: "standard", nominal: 10, unit: "g" },
        { id: "B", kind: "instrument", unit: "g" },
      ],
      calibrations: [
        cal("r", "R", day(1), undefined),
        cal("w", "W", day(2), "R", { link: "offset" }),
        cal("b", "B", day(3), "W", { link: "offset" }),
      ],
      measurements: [
        measurement("y", "B", day(4), 0.5, { lower: -1, upper: 1, u: 0 }),
      ],
    };
    const report = lookBack(lab, {
      instrumentId: "R",
      at: day(11),
      asFound: 1,
      asFoundU: 0,
      dateSource: "test",
    });
    const row = byId(report.results, "y");
    assert.deepEqual(row.paths, [["R", "W", "B"]]);
    assert.deepEqual(row.models.step.bias, [-1, -1]);
    assert.deepEqual(row.models.step.corrected, [1.5, 1.5]);
    assert.equal(row.models.step.verdict, "fails");
  });

  test("a negative as-found deviation flips the correction", () => {
    const lab = workedLab();
    const report = lookBack(lab, { ...REF_FAILURE, asFound: -0.8 });
    const row = byId(report.results, "m-ok");
    assert.ok(row.models.step.bias[0] > 0);
    assert.equal(row.models.step.verdict, "fails");
  });

  test("inherited linear bias is the standard's error at the instrument's calibration time", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations.map((c) =>
      c.id === "c3" ? { ...c, at: day(16) } : c,
    );
    lab.measurements = [measurement("late", "BAL-01", day(17), 100_000)];
    const report = lookBack(lab, REF_FAILURE);
    const row = byId(report.results, "late");
    assert.ok(Math.abs(row.models.linear.bias[0] - -0.6) < 1e-4);
  });

  test("a measurement at exactly the last pass is outside the window; one after the failure stays in it until recalibration", () => {
    const lab: Lab = {
      instruments: [{ id: "G-1", kind: "instrument", unit: "mm" }],
      calibrations: [cal("g", "G-1", day(1), undefined, { link: "offset" })],
      measurements: [
        measurement("at-pass", "G-1", day(1), 0),
        measurement("after", "G-1", day(12), 0),
      ],
    };
    const report = lookBack(lab, {
      instrumentId: "G-1",
      at: day(11),
      asFound: 0.5,
      asFoundU: 0,
      dateSource: "test",
    });
    assert.deepEqual(
      report.results.map((r) => r.measurementId),
      ["after"],
    );
    assert.deepEqual(
      byId(report.results, "after").models.linear.bias,
      [0.5, 0.5],
    );
  });
});

describe("look-back: ILAC G8 boundaries (U' = 0.5 exactly, limits ±1, E = +0.5)", () => {
  function verdictFor(value: number) {
    const lab: Lab = {
      instruments: [{ id: "G-1", kind: "instrument", unit: "mm" }],
      calibrations: [cal("g", "G-1", day(1), undefined, { link: "offset" })],
      measurements: [
        measurement("x", "G-1", day(5), value, {
          lower: -1,
          upper: 1,
          u: 0,
        }),
      ],
    };
    const report = lookBack(lab, {
      instrumentId: "G-1",
      at: day(11),
      asFound: 0.5,
      asFoundU: 0.5,
      dateSource: "test",
    });
    return byId(report.results, "x").models.step.verdict;
  }

  test("touching the upper limit from inside conforms", () => {
    assert.equal(verdictFor(1.0), "conforms");
  });
  test("straddling the limit is indeterminate", () => {
    assert.equal(verdictFor(1.25), "indeterminate");
  });
  test("touching the limit from outside is still indeterminate", () => {
    assert.equal(verdictFor(2.0), "indeterminate");
  });
  test("entirely outside fails", () => {
    assert.equal(verdictFor(2.25), "fails");
  });
  test("touching the lower limit from inside conforms", () => {
    assert.equal(verdictFor(0), "conforms");
  });
});

describe("look-back: properties", () => {
  test("if a result conforms across the bounded range it conforms under step and linear", () => {
    for (let v = 99_998; v <= 100_002; v += 0.05) {
      const lab = workedLab();
      lab.measurements = [measurement("p", "BAL-01", day(12), v)];
      const row = byId(lookBack(lab, REF_FAILURE).results, "p");
      if (row.models.bounded.verdict === "conforms") {
        assert.equal(row.models.step.verdict, "conforms");
        assert.equal(row.models.linear.verdict, "conforms");
      }
    }
  });

  test("the hash is stable for the same input and changes with any value", () => {
    const a = lookBack(workedLab(), REF_FAILURE).hash;
    const b = lookBack(workedLab(), REF_FAILURE).hash;
    assert.equal(a, b);
    assert.match(a, /^[0-9a-f]{64}$/);
    const c = lookBack(workedLab(), { ...REF_FAILURE, asFound: 0.81 }).hash;
    assert.notEqual(a, c);
  });

  test("the policy model decides 'now fails'", () => {
    const report = lookBack(workedLab(), REF_FAILURE, "linear");
    assert.equal(byId(report.results, "m-fail").overall, "indeterminate");
    assert.equal(report.policy, "linear");
  });

  test("an unknown instrument is rejected", () => {
    assert.throws(
      () => lookBack(workedLab(), { ...REF_FAILURE, instrumentId: "NOPE" }),
      /unknown instrument NOPE/,
    );
  });
});
const near = (actual: number, expected: number, label = "") =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `${label} expected ${expected}, got ${actual}`,
  );

const mgStandard = (id: string, nominal = 100_000) => ({
  id,
  kind: "standard" as const,
  nominal,
  unit: "mg",
});

describe("look-back: link scaling and units", () => {
  const failR = {
    instrumentId: "R",
    at: day(20),
    asFound: 0.8,
    asFoundU: 0.1,
    dateSource: "test",
  };

  test("an offset link with no point carries the parent's error at its nominal", () => {
    const lab: Lab = {
      instruments: [
        mgStandard("R"),
        mgStandard("W"),
        { id: "B", kind: "instrument", unit: "mg" },
      ],
      calibrations: [
        cal("r", "R", day(1), undefined),
        cal("w", "W", day(2), "R"),
        cal("b", "B", day(3), "W", { link: "offset" }),
      ],
      measurements: [
        measurement("x", "B", day(4), 50_000, {
          lower: 49_990,
          upper: 50_010,
          u: 0,
        }),
      ],
    };
    const step = byId(lookBack(lab, failR).results, "x").models.step;
    near(step.bias[0], -0.8, "bias");
    near((step.interval[1] - step.interval[0]) / 2, 0.1, "U");
  });

  test("a relative link at a non-nominal point scales by that point", () => {
    const lab: Lab = {
      instruments: [
        mgStandard("R"),
        { id: "B", kind: "instrument", unit: "mg" },
      ],
      calibrations: [
        cal("r", "R", day(1), undefined),
        cal("b", "B", day(3), "R", { point: 200_000 }),
      ],
      measurements: [
        measurement("x", "B", day(4), 200_000, {
          lower: 199_990,
          upper: 200_010,
        }),
      ],
    };
    near(byId(lookBack(lab, failR).results, "x").models.step.bias[0], -0.8);
  });

  test("the as-found uncertainty scales with the reading on span links", () => {
    const lab: Lab = {
      instruments: [
        mgStandard("R"),
        { id: "B", kind: "instrument", unit: "mg" },
        { id: "P", kind: "instrument", unit: "mg" },
      ],
      calibrations: [
        cal("r", "R", day(1), undefined),
        cal("b", "B", day(3), "R"),
        cal("p", "P", day(4), "B", { point: 1_000 }),
      ],
      measurements: [
        measurement("xb", "B", day(5), 50_000, { lower: 0, upper: 1e6, u: 0 }),
        measurement("xp", "P", day(5), 1_000, { lower: 0, upper: 1e6, u: 0 }),
      ],
    };
    const report = lookBack(lab, failR);
    const half = (id: string) => {
      const [low, high] = byId(report.results, id).models.step.interval;
      return (high - low) / 2;
    };
    near(half("xb"), 0.05, "U at 50 g");
    near(half("xp"), 0.001, "U at 1 g");
  });

  test("an offset link converts the parent's unit to the child's", () => {
    const lab: Lab = {
      instruments: [
        { id: "R", kind: "standard", nominal: 100, unit: "g" },
        { id: "B", kind: "instrument", unit: "mg" },
      ],
      calibrations: [
        cal("r", "R", day(1), undefined),
        cal("b", "B", day(3), "R", { link: "offset" }),
      ],
      measurements: [measurement("x", "B", day(4), 100_000)],
    };
    const report = lookBack(lab, { ...failR, asFound: 0.0008, asFoundU: 0 });
    near(byId(report.results, "x").models.step.bias[0], -0.8);
  });

  test("a balance error carried through a working standard it assigned scales with the load", () => {
    const lab: Lab = {
      instruments: [
        mgStandard("REF"),
        { id: "BR", kind: "instrument", unit: "mg" },
        { id: "W", kind: "standard", nominal: 0.1, unit: "kg" },
        { id: "B", kind: "instrument", unit: "mg" },
      ],
      calibrations: [
        cal("br", "BR", day(1), "REF"),
        cal("w", "W", day(2), "BR"),
        cal("b", "B", day(3), "W"),
      ],
      measurements: [
        measurement("x", "B", day(4), 50_000, { lower: 0, upper: 1e6 }),
      ],
    };
    const report = lookBack(lab, {
      instrumentId: "BR",
      at: day(20),
      asFound: -0.8,
      asFoundU: 0,
      dateSource: "test",
    });
    near(byId(report.results, "x").models.step.bias[0], -0.4);
  });

  test("a failed balance and its failed reference give the pipette the same span error", () => {
    const at = "2026-11-18T00:00:00.000Z";
    const pip = (instrumentId: string, asFound: number) =>
      lookBack(sampleLab(), {
        instrumentId,
        at,
        asFound,
        asFoundU: 0.1,
        dateSource: "test",
      }).results.find((r) => r.instrumentId === "PIP-01")?.models.step
        .bias[0] as number;
    near(pip("REF-100G", 0.8), -0.007976);
    near(pip("BAL-01", -0.8), -0.007976);
  });
});

describe("look-back: release decision, roll-ups and the bounded envelope", () => {
  function rowFor(
    value: number,
    asFound = 0.8,
    extra: Partial<Measurement> = {},
  ) {
    const lab = workedLab();
    lab.measurements = [
      measurement("p", "BAL-01", day(12), value, {
        customer: "Acme",
        shipped: true,
        ...extra,
      }),
    ];
    return lookBack(lab, { ...REF_FAILURE, asFound });
  }

  test("a shipped flagged row with no customer is never an all-clear", () => {
    const report = rowFor(100_000.6, 0.8, { customer: undefined });
    assert.deepEqual(report.customers, [
      { customer: NO_CUSTOMER, lots: ["2291"] },
    ]);
  });

  test("a value out of tolerance at release is labelled so, and listed only when the failure made it worse", () => {
    const worse = rowFor(100_001.3);
    assert.equal(worse.results[0].overall, "out of tolerance at release");
    assert.equal(worse.results[0].madeWorse, true);
    assert.equal(worse.customers.length, 1);
    const better = rowFor(100_001.3, -0.8);
    assert.equal(better.results[0].overall, "out of tolerance at release");
    assert.equal(better.results[0].madeWorse, false);
    assert.equal(better.customers.length, 0);
  });

  test("a conditional pass that the failure moves toward the centre is not made worse", () => {
    const report = rowFor(99_999.1);
    assert.equal(report.results[0].overall, "not made worse");
    assert.equal(report.customers.length, 0);
  });

  test("a conditional pass pushed toward the limit now fails", () => {
    assert.equal(rowFor(100_000.9).results[0].overall, "now fails");
  });

  test("the as-left end carries only the measurement uncertainty (v = -0.78 still conforms)", () => {
    const report = rowFor(99_999.22);
    assert.equal(report.results[0].overall, "still conforms");
    near(report.results[0].models.bounded.interval[0], 99_999.22 - 0.2);
  });

  test("an as-found of zero is not read as the as-left end", () => {
    const lab: Lab = {
      instruments: [{ id: "G-1", kind: "instrument", unit: "mm" }],
      calibrations: [cal("g", "G-1", day(1), undefined, { link: "offset" })],
      measurements: [
        measurement("x", "G-1", day(5), 0.79, { lower: -1, upper: 1 }),
      ],
    };
    const report = lookBack(lab, {
      instrumentId: "G-1",
      at: day(11),
      asFound: 0,
      asFoundU: 0.1,
      dateSource: "test",
    });
    assert.notEqual(report.results[0].overall, "still conforms");
  });

  test("bounded conforming implies step and linear conform at every onset fraction", () => {
    for (const calDay of [2, 6, 11, 16, 20])
      for (let v = 99_998.5; v <= 100_001.5; v += 0.01) {
        const lab = workedLab();
        lab.calibrations = lab.calibrations.map((c) =>
          c.id === "c3" ? { ...c, at: day(calDay) } : c,
        );
        lab.measurements = [measurement("p", "BAL-01", day(calDay, 1), v)];
        const row = lookBack(lab, REF_FAILURE).results[0];
        if (row.models.bounded.verdict === "conforms") {
          assert.equal(row.models.step.verdict, "conforms", `v ${v}`);
          assert.equal(row.models.linear.verdict, "conforms", `v ${v}`);
        }
      }
  });
});

describe("look-back: windows, merging and recorded failures", () => {
  test("a reading at the instant of a recalibration against the same suspect standard stays in scope", () => {
    const lab = workedLab();
    lab.calibrations.push(cal("c3b", "BAL-01", day(16), "REF-100G"));
    lab.measurements = [measurement("edge", "BAL-01", day(16), 100_000.6)];
    const report = lookBack(lab, REF_FAILURE);
    assert.deepEqual(
      report.results.map((r) => r.measurementId),
      ["edge"],
    );
  });

  test("same-instant calibration records do not count a measurement twice", () => {
    const lab = workedLab();
    lab.calibrations.push(cal("c3-al", "BAL-01", T_MID, "REF-100G"));
    const report = lookBack(lab, REF_FAILURE);
    const ids = report.results.map((r) => r.measurementId);
    assert.equal(ids.length, new Set(ids).size);
    const total = Object.values(report.counts).reduce((a, b) => a + b, 0);
    assert.equal(total, ids.length);
  });

  test("each exposure reports the measurements in its own window", () => {
    const report = lookBack(workedLab(), REF_FAILURE);
    assert.deepEqual(
      report.exposures.map((e) => [e.instrumentId, e.measurements]),
      [
        ["REF-100G", 0],
        ["BAL-01", 3],
        ["PIP-01", 1],
      ],
    );
  });

  test("circular traceability is followed, not silently dropped", () => {
    const lab: Lab = {
      instruments: [
        mgStandard("R"),
        { id: "B", kind: "instrument", unit: "mg" },
        { id: "W", kind: "standard", nominal: 10_000, unit: "mg" },
      ],
      calibrations: [
        cal("r", "R", day(1), undefined),
        cal("b1", "B", day(2), "R"),
        cal("w", "W", day(3), "B"),
        cal("b2", "B", day(5), "W"),
      ],
      measurements: [measurement("late", "B", day(8), 100_000.6)],
    };
    const report = lookBack(lab, { ...REF_FAILURE, instrumentId: "R" });
    near(byId(report.results, "late").models.step.bias[0], -0.8 * 1.000006);
  });

  test("an earlier recorded failure of the same item widens bounded and sets step before it", () => {
    const lab = workedLab();
    lab.calibrations.push(
      cal("FAIL-1", "REF-100G", day(13, 12), undefined, {
        result: "fail",
        asFound: 0.8,
        asFoundU: 0.1,
      }),
    );
    const report = lookBack(lab, { ...REF_FAILURE, asFound: 0.3 });
    const late = byId(report.results, "m-ind");
    near(late.models.bounded.bias[0], -0.8 * 1.000001, "bounded low");
    near(
      late.models.step.bias[0],
      -0.8 * 1.000001,
      "step keeps the inherited error",
    );
    assert.match(
      report.exposures[0].note,
      /another as-found recorded on .* \(0\.8\)/,
    );
  });

  test("a recorded upstream failure sets the failed item's as-left error", () => {
    const lab = workedLab();
    lab.calibrations.push(
      cal("FAIL-REF", "REF-100G", T_FAIL, undefined, {
        result: "fail",
        asFound: 0.8,
        asFoundU: 0.1,
      }),
    );
    const report = lookBack(lab, {
      instrumentId: "BAL-01",
      at: day(17),
      asFound: 0.5,
      asFoundU: 0.1,
      dateSource: "test",
    });
    const row = byId(report.results, "m-fail");
    near(row.models.bounded.bias[0], -0.8 * 1.000006, "low");
    near(row.models.bounded.bias[1], 0.5 * 1.000006, "high");
    assert.equal(row.overall, "indeterminate");
  });

  test("a bare failure row never ends an inherited window", () => {
    const lab = workedLab();
    lab.calibrations.push(
      cal("FAIL-BAL", "BAL-01", day(12, 12), undefined, {
        result: "fail",
        asFound: 0.1,
        asFoundU: 0.1,
      }),
    );
    const report = lookBack(lab, REF_FAILURE);
    assert.ok(report.results.some((r) => r.measurementId === "m-ind"));
    assert.match(report.exposures[1].note, /recalibrated on .*-18T/);
  });

  test("as-founds recorded at the same instant all apply, whatever their row ids", () => {
    for (const id of ["FAIL-X-1", "zz-later"]) {
      const lab: Lab = {
        instruments: [{ id: "G", kind: "instrument", unit: "mm" }],
        calibrations: [
          cal("g0", "G", day(1), undefined, { link: "offset" }),
          cal(id, "G", day(21), undefined, {
            result: "fail",
            asFound: 0.2,
          }),
        ],
        measurements: [
          measurement("m", "G", day(10), 0, { lower: -10, upper: 10, u: 0 }),
        ],
      };
      const row = lookBack(lab, {
        instrumentId: "G",
        at: day(21),
        asFound: 1,
        asFoundU: 0,
        dateSource: "test",
      }).results[0];
      assert.deepEqual(row.models.step.bias, [0.2, 1], id);
    }
  });

  test("the as-found of a failed recalibration, plus its parent's error then, is a known state for the readings before it", () => {
    const lab: Lab = {
      instruments: [
        { id: "R", kind: "standard", nominal: 100_000, unit: "mg" },
        { id: "G", kind: "instrument", unit: "mg" },
      ],
      calibrations: [
        cal("r", "R", day(1), undefined),
        cal("g1", "G", day(2), "R", { link: "offset" }),
        cal("g2", "G", day(21), "R", {
          link: "offset",
          result: "fail",
          asFound: 0.5,
        }),
      ],
      measurements: [
        measurement("m", "G", day(10), 0, { lower: -10, upper: 10, u: 0 }),
      ],
    };
    const row = byId(
      lookBack(lab, {
        instrumentId: "R",
        at: day(30),
        asFound: 0.8,
        asFoundU: 0,
        dateSource: "test",
      }).results,
      "m",
    );
    near(row.models.step.bias[0], -0.3, "step: +0.5 against R, which read low by 0.8");
    near(row.models.bounded.bias[0], -0.8, "bounded low");
    near(row.models.bounded.bias[1], 0.5, "bounded high");
  });
  test("a failure dated exactly at a recalibration ends its window there", () => {
    const lab = workedLab();
    lab.calibrations.push(cal("c6", "REF-100G", T_FAIL, "REF-B"));
    lab.measurements.push(
      measurement("m-after-ref-recal", "BAL-01", day(25), 100_000.6),
    );
    lab.calibrations.push(cal("c7", "BAL-01", day(24), "REF-100G"));
    const report = lookBack(lab, REF_FAILURE);
    assert.equal(report.exposures[0].to, T_FAIL);
    assert.ok(
      !report.results.some((r) => r.measurementId === "m-after-ref-recal"),
    );
  });
});
