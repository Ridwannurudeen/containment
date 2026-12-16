import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type Calibration,
  type Lab,
  lookBack,
  type Measurement,
  type MeasurementResult,
  type Model,
  NO_CUSTOMER,
  type LookBackReport,
  type InterimCheck,
  rankChecks,
} from "../../shared/engine.ts";
import { readingCalibrationChains } from "../../shared/reading-trace.ts";
import {
  sampleLab,
  SAMPLE_FAILURE,
  SAMPLE_THERMAL_EVENTS,
  SAMPLE_THERMAL_FAILURE,
  SAMPLE_V3_EVENTS,
  SAMPLE_V3_FAILURE,
  sampleLabThermal,
  sampleLabV3,
} from "../../shared/sample-lab.ts";
import { evidence } from "../src/report.js";
import { parseEvidence } from "../../forge/src/records.ts";
import { verifyFigures } from "../../shared/verify-figures.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const T_MID = "2026-01-11T00:00:00.000Z";
const T_FAIL = "2026-01-21T00:00:00.000Z";

test("the reading trace shows both calibration uses at an inclusive changeover", () => {
  const lab = sampleLabV3();
  const original = lab.calibrations.find((calibration) => calibration.id === "CAL-BAL01-0608")!;
  const reading = lab.measurements.find((entry) => entry.id === "GP-BAL01-20")!;
  lab.calibrations.push({ ...original, id: "CAL-BAL01-OCT", at: reading.at });
  const report = lookBack(lab, SAMPLE_V3_FAILURE, "step");
  const row = report.results.find((entry) => entry.measurementId === reading.id)!;
  assert.deepEqual(readingCalibrationChains(report, row).map(({ links }) =>
    links.map(({ from }) => from),
  ), [[original.at], [reading.at]]);
});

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
    U: 0.2,
    decisionRule: { kind: "guarded", guardBand: 0.2 },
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
        U: 2,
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
    asLeft: standardId ? 0 : undefined,
    asLeftU: standardId ? 0 : undefined,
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

describe("look-back: the new sample lab worked rows", () => {
  const report = lookBack(sampleLab(), SAMPLE_FAILURE);

  test("a heavy reference transfers -80/100000 of each reading through adjusted span links", () => {
    const row = byId(report.results, "BAL01-B-02");
    // b=-80/100000*100060=-80.048 mg; v-b=100140.048 mg.
    near(row.models.step.bias[0], -80.048);
    near(row.models.step.corrected[0], 100140.048);
    assert.deepEqual(row.paths, [["REF-100G", "BAL-01"]]);
  });

  test("standard uncertainties combine, then expand with the measurement k", () => {
    const row = byId(report.results, "BAL01-B-02");
    // u_m=.2/2; reference u=.1/2 scaled by v/100000; as-left u=.05/2 scaled likewise.
    const expected =
      2 *
      Math.hypot(0.2 / 2, (Math.hypot(0.1 / 2, 0.05 / 2) * row.value) / 100000);
    near(row.models.step.U[0], expected);
  });

  test("BAL01-B-01 stays inside the agreed guarded limits under every onset", () => {
    // 99950 + 79.96 = 100029.96 mg, inside [99900.2,100099.8].
    const row = byId(report.results, "BAL01-B-01");
    assert.equal(row.models.step.verdict, "conforms");
    assert.equal(row.models.bounded.verdict, "conforms");
    assert.equal(row.overall, "still conforms");
  });

  test("BAL01-B-02 now fails under step, while linear passes its recorded rule", () => {
    // 100140.048 > outer guarded limit100100.2; linear's earlier calibration bias is much smaller.
    const row = byId(report.results, "BAL01-B-02");
    assert.equal(row.models.step.verdict, "fails");
    assert.equal(row.models.linear.verdict, "conforms");
    assert.equal(row.overall, "now fails");
    assert.equal(row.originallyConforming, true);
  });

  test("BAL01-B-03 lies in the fixed conditional zone under step", () => {
    // 100020 + 80.016 = 100100.016, between inner100099.8 and outer100100.2.
    const row = byId(report.results, "BAL01-B-03");
    assert.equal(row.models.step.verdict, "indeterminate");
    assert.equal(row.overall, "indeterminate");
  });

  test("measurements before the suspect calibration are excluded", () => {
    assert.ok(
      !report.results.some((r) => r.measurementId.startsWith("BAL01-PRE")),
    );
    assert.equal(report.results.length, 57);
  });

  test("depth changes the 50g dose verdict at a low accuracy ratio", () => {
    const row = byId(report.results, "DOSE01-03");
    // b=-.0008*50030=-40.024; corrected50070.024 exceeds outer50065.
    // Recorded50030 was within inner[49965,50035], with fixed w=15mg and process U=15mg.
    assert.deepEqual(row.paths, [["REF-100G", "BAL-01", "DOSE-01"]]);
    near(row.models.step.bias[0], -40.024);
    assert.equal(row.overall, "now fails");
    const noAdjustment = sampleLab();
    const link = noAdjustment.calibrations.find(
      (c) => c.instrumentId === "DOSE-01",
    );
    assert.ok(link);
    link.adjusted = false;
    assert.equal(
      byId(lookBack(noAdjustment, SAMPLE_FAILURE).results, "DOSE01-03").overall,
      "still conforms",
    );
  });

  test("counts, lots and customers roll up worst-first", () => {
    assert.deepEqual(report.counts, {
      "still conforms": 42,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 11,
      "now fails": 4,
    });
    assert.equal(
      report.lots.find((l) => l.lot === "2291")?.verdict,
      "now fails",
    );
    assert.ok(
      report.customers.some((c) => c.customer === "Fictional Customer A"),
    );
    assert.ok(report.held.includes("2292"));
  });

  test("lists every affected instrument with its window", () => {
    assert.deepEqual(
      report.exposures.map((e) => e.instrumentId),
      ["REF-100G", "BAL-01", "BAL-02", "DOSE-01"],
    );
  });
});

describe("look-back: signs, links and timing", () => {
  test("an indicating instrument that reads high has its readings corrected down", () => {
    const lab: Lab = {
      instruments: [{ id: "G-1", kind: "instrument", unit: "mm" }],
      calibrations: [cal("g", "G-1", day(1), undefined, { link: "offset" })],
      measurements: [
        measurement("x", "G-1", day(5), 0.2, { lower: -1, upper: 1, U: 0 }),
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
        measurement("y", "B", day(4), 0.5, { lower: -1, upper: 1, U: 0 }),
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
    lab.calibrations = lab.calibrations.filter((c) => c.id !== "c5");
    const report = lookBack(lab, { ...REF_FAILURE, asFound: -0.8 });
    const row = byId(report.results, "m-ok");
    assert.ok(row.models.step.bias[0] > 0);
    assert.equal(row.models.step.verdict, "fails");
  });

  test("inherited linear bias is the standard's error at the instrument's calibration time", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations
      .filter((c) => c.id !== "c5")
      .map((c) => (c.id === "c3" ? { ...c, at: day(16) } : c));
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
          U: 0,
          decisionRule: { kind: "guarded", guardBand: 0.5 },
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
          U: 0,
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
        measurement("xb", "B", day(5), 50_000, { lower: 0, upper: 1e6, U: 0 }),
        measurement("xp", "P", day(5), 1_000, { lower: 0, upper: 1e6, U: 0 }),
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

  test("a failed balance and its failed reference give the dosing controller the same span error", () => {
    const at = "2026-11-18T00:00:00.000Z";
    const pip = (instrumentId: string, asFound: number) =>
      lookBack(sampleLab(), {
        instrumentId,
        at,
        asFound,
        asFoundU: 0.1,
        dateSource: "test",
      }).results.find((r) => r.instrumentId === "DOSE-01")?.models.step
        .bias[0] as number;
    near(pip("REF-100G", 80), -39.992);
    near(pip("BAL-01", -80), -39.992);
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

  test("a value not accepted at release is labelled so, and listed only when the failure made it worse", () => {
    const worse = rowFor(100_001.3);
    assert.equal(worse.results[0].overall, "not accepted at release");
    assert.equal(worse.results[0].madeWorse, true);
    assert.equal(worse.customers.length, 1);
    const better = rowFor(100_001.3, -0.8);
    assert.equal(better.results[0].overall, "not accepted at release");
    assert.equal(better.results[0].madeWorse, false);
    assert.equal(better.customers.length, 0);
  });

  test("a guarded conditional release is recorded as not accepted even if correction moves inward", () => {
    const report = rowFor(99_999.1);
    assert.equal(report.results[0].overall, "not accepted at release");
    assert.equal(report.customers.length, 0);
  });

  test("a guarded conditional release is not relabelled as a new failure", () => {
    assert.equal(
      rowFor(100_000.9).results[0].overall,
      "not accepted at release",
    );
  });

  test("the as-left end carries only the measurement uncertainty (v = -0.78 still conforms)", () => {
    const report = rowFor(99_999.22);
    assert.equal(report.results[0].overall, "still conforms");
    near(report.results[0].models.bounded.interval[0], 99_999.22 - 0.2);
  });

  test("a zero as-found retains its uncertainty without silently changing the fixed decision rule", () => {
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
    assert.equal(report.results[0].overall, "still conforms");
    near(report.results[0].models.step.U[0], Math.hypot(0.2, 0.1));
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
    // The later pass as-found is now evidence too, exposing a recursive reference chain.
    assert.throws(
      () => lookBack(lab, { ...REF_FAILURE, instrumentId: "R" }),
      /circular traceability/,
    );
  });

  test("an earlier recorded failure of the same item widens bounded and sets step before it", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations.filter((c) => c.id !== "c5");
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
          measurement("m", "G", day(10), 0, { lower: -10, upper: 10, U: 0 }),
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
        measurement("m", "G", day(10), 0, { lower: -10, upper: 10, U: 0 }),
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
    near(
      row.models.step.bias[0],
      -0.3,
      "step: +0.5 against R, which read low by 0.8",
    );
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

describe("checkpoint 2 metrology regressions", () => {
  test("deep relative links retain fractional errors with inherited or unrecorded comparison loads", () => {
    for (const kind of ["standard", "instrument"] as const) {
      const lab: Lab = {
        instruments: [
          {
            id: "R",
            kind,
            nominal: kind === "standard" ? 100000 : undefined,
            unit: "mg",
          },
          ...["B", "C", "D"].map((id) => ({
            id,
            kind: "instrument" as const,
            unit: "mg",
          })),
        ],
        calibrations: [
          cal("r", "R", day(1), undefined),
          cal("b", "B", day(2), "R"),
          cal("c", "C", day(3), "B"),
          cal("d", "D", day(4), "C"),
        ],
        measurements: [
          measurement("deep", "D", day(5), 100000, {
            lower: 99999.5,
            upper: 100000.5,
            U: 0,
            decisionRule: { kind: "simple" },
          }),
        ],
      };
      const report = lookBack(lab, {
        instrumentId: "R",
        at: day(10),
        asFound: kind === "standard" ? 1 : -1,
        asFoundU: 0.1,
        point: kind === "instrument" ? 100000 : undefined,
        dateSource: "test",
      });
      const row = byId(report.results, "deep");
      // -1/100000 remains a fractional reporting error at every relative link.
      near(row.models.step.bias[0], -1);
      near(row.models.step.corrected[0], 100001);
      near(row.models.step.U[0], 0.1);
      assert.equal(row.overall, "now fails");
      assert.match(
        evidence(report, "mg"),
        kind === "standard"
          ? /d:.*comparison load 100000 mg \(defaulted from C calibration load\)/
          : /d:.*comparison load not recorded/,
      );
    }
  });

  test("a link-type change combines nonzero parent and child errors at the comparison load", () => {
    for (const link of ["relative", "offset"] as const)
      for (const result of ["pass", "fail"] as const)
        for (const unit of ["mg", "g"]) {
          const factor = unit === "mg" ? 1 : 1000;
          const lab: Lab = {
            instruments: [
              { id: "R", kind: "standard", nominal: 100000 / factor, unit },
              { id: "B", kind: "instrument", unit: "mg" },
            ],
            calibrations: [
              cal("r", "R", day(1), undefined),
              cal("before", "B", day(2), "R", { link }),
              cal("after", "B", day(10), "R", {
                link: link === "relative" ? "offset" : "relative",
                point: 50000 / factor,
                result,
                asFound: 0.5,
                asFoundU: 0.1,
              }),
            ],
            measurements: [
              measurement("mixed", "B", day(6), 100000, {
                lower: 99999.5,
                upper: 100000.5,
                U: 0,
                decisionRule: { kind: "simple" },
              }),
              measurement("after-adjustment", "B", day(11), 100000, { U: 0 }),
            ],
          };
          const report = lookBack(lab, {
            instrumentId: "R",
            at: day(20),
            asFound: 1 / factor,
            asFoundU: 0.2 / factor,
            dateSource: "test",
          });
          const row = byId(report.results, "mixed");
          // At 50g: +.5mg against R with reporting error -1mg gives -.5mg.
          // The previous span model doubles that at 100g; the offset model retains it.
          const scale = link === "relative" ? 2 : 1;
          near(row.models.step.bias[0], -0.5 * scale);
          near(row.models.step.bias[1], -0.5 * scale);
          near(row.models.step.U[0], Math.hypot(0.1, 0.2) * scale);
          const after = byId(report.results, "after-adjustment");
          const afterScale = link === "relative" ? 1 : 2;
          // The recorded zero as-left uses the new model after adjustment.
          near(after.models.step.bias[0], -afterScale);
          near(after.models.step.U[0], 0.2 * afterScale);
          if (link === "relative") {
            near(row.models.step.corrected[0], 100001);
            assert.equal(row.models.step.verdict, "fails");
            assert.equal(row.overall, "now fails");
          } else {
            near(row.models.step.corrected[0], 100000.5);
            assert.equal(row.models.step.verdict, "conforms");
          }
        }
  });

  test("evidence records an explicit numerical comparison load that changes the correction", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations.filter((c) => c.id !== "c5");
    lab.calibrations[2].point = 50000;
    const halfLoad = lookBack(lab, REF_FAILURE);
    assert.match(
      evidence(halfLoad, "mg"),
      /c3:.*relative link; comparison load 50000 mg \(explicit\)/,
    );
    lab.calibrations[2].point = 100000;
    const fullLoad = lookBack(lab, REF_FAILURE);
    near(
      byId(halfLoad.results, "m-fail").models.step.bias[0],
      2 * byId(fullLoad.results, "m-fail").models.step.bias[0],
    );
  });

  test("evidence names the source and parent unit of each defaulted comparison load", () => {
    const lab = workedLab();
    lab.instruments[0].unit = "g";
    lab.instruments[0].nominal = 100;
    lab.calibrations[3].point = undefined;
    let text = evidence(
      lookBack(lab, { ...REF_FAILURE, asFound: 0.0008, asFoundU: 0.0001 }),
      "g",
    );
    assert.match(
      text,
      /c3:.*comparison load 100 g \(defaulted from REF-100G nominal\)/,
    );
    assert.match(
      text,
      /c4:.*comparison load 100000 mg \(defaulted from BAL-01 calibration load\)/,
    );
    lab.instruments[3].nominal = 1000;
    text = evidence(
      lookBack(lab, { ...REF_FAILURE, asFound: 0.0008, asFoundU: 0.0001 }),
      "g",
    );
    assert.match(
      text,
      /c4:.*comparison load 1000 mg \(defaulted from PIP-01 nominal\)/,
    );
  });

  test("the failed instrument's load explanation uses the same resolved default source", () => {
    const lab = workedLab();
    lab.calibrations[3].point = undefined;
    lab.instruments[3].nominal = 1000;
    const failure = { ...REF_FAILURE, instrumentId: "PIP-01" };
    assert.match(
      evidence(lookBack(lab, failure), "mg"),
      /PIP-01's as-found.*load of 1000 mg \(defaulted from PIP-01 nominal\)/,
    );
    delete lab.instruments[3].nominal;
    assert.match(
      evidence(lookBack(lab, failure), "mg"),
      /PIP-01's as-found.*load of 100000 mg \(defaulted from BAL-01 calibration load\)/,
    );
  });

  test("a non-finite or non-positive comparison load cannot erase an error or its uncertainty", () => {
    for (const point of [0, -1, Infinity, NaN]) {
      assert.throws(
        () =>
          lookBack(sampleLab(), {
            ...SAMPLE_FAILURE,
            instrumentId: "BAL-01",
            point,
          }),
        /invalid/,
      );
      const lab = sampleLab();
      lab.calibrations[2].point = point;
      assert.throws(
        () => lookBack(lab, SAMPLE_FAILURE),
        /CAL-BAL01-MAR.*invalid/,
      );
    }
  });
  test("a pass as-found at a new offset comparison point still constrains the earlier span state at that load", () => {
    const lab: Lab = {
      instruments: [
        mgStandard("R"),
        { id: "B", kind: "instrument", unit: "mg" },
      ],
      calibrations: [
        cal("r", "R", day(1), undefined),
        cal("span", "B", day(2), "R", { point: 100000 }),
        cal("offset", "B", day(10), "R", {
          link: "offset",
          point: 50000,
          asFound: 0.5,
          asFoundU: 0.1,
        }),
      ],
      measurements: [measurement("point", "B", day(5), 100000)],
    };
    const row = lookBack(lab, {
      instrumentId: "R",
      at: day(20),
      asFound: 0,
      asFoundU: 0,
      dateSource: "test",
    }).results[0];
    // The pre-adjustment span error was .5mg at50g, thus1mg at100g.
    near(row.models.step.bias[0], 1);
  });
  test("a later passing calibration's as-found constrains earlier readings before its adjustment", () => {
    const lab = workedLab();
    const pass = lab.calibrations.find((c) => c.id === "c5");
    assert.ok(pass);
    pass.asFound = 0.3;
    pass.asFoundU = 0.1;
    const row = byId(lookBack(lab, REF_FAILURE).results, "m-fail");
    // The later comparison at 100g found +.3mg before adjustment against REF-B.
    near(row.models.step.bias[0], (0.3 * row.value) / 100000);
    near(row.models.step.U[0], Math.hypot(0.2, (0.1 * row.value) / 100000));
    assert.ok(row.models.bounded.bias[0] < -0.79);
  });

  test("recorded as-left values apply after adjustment while the pre-adjustment knot stays before it", () => {
    const lab: Lab = {
      instruments: [{ id: "G", kind: "instrument", unit: "mm" }],
      calibrations: [
        cal("start", "G", day(1), undefined, {
          link: "offset",
          asFound: 0.7,
          asFoundU: 0.1,
          adjusted: true,
          asLeft: 0.2,
          asLeftU: 0.05,
        }),
      ],
      measurements: [
        measurement("after", "G", day(6), 0, { lower: -2, upper: 2 }),
      ],
    };
    const row = lookBack(lab, {
      instrumentId: "G",
      at: day(11),
      asFound: 0.4,
      asFoundU: 0.1,
      dateSource: "test",
    }).results[0];
    // Halfway from recorded as-left .2 to as-found .4, rather than from .7 or zero.
    near(row.models.linear.bias[0], 0.3);
    assert.deepEqual(row.models.bounded.bias, [0.2, 0.4]);
  });

  test("legacy adjusted defaults to true and is named in the evidence", () => {
    const legacy = sampleLab();
    const link = legacy.calibrations.find((c) => c.id === "CAL-BAL01-JUN");
    assert.ok(link);
    delete link.adjusted;
    const report = lookBack(legacy, SAMPLE_FAILURE);
    near(byId(report.results, "BAL01-B-02").models.step.bias[0], -80.048);
    assert.ok(
      report.assumptions.some(
        (a) =>
          a.includes("CAL-BAL01-JUN") && a.includes("true (legacy default)"),
      ),
    );
  });

  test("the contracted guard band stays fixed even when U changes", () => {
    const lab: Lab = {
      instruments: [{ id: "G", kind: "instrument", unit: "mm" }],
      calibrations: [cal("g", "G", day(1), undefined, { link: "offset" })],
      measurements: [
        measurement("fixed", "G", day(5), 0.7, {
          lower: -1,
          upper: 1,
          U: 2,
          decisionRule: { kind: "guarded", guardBand: 0.1 },
        }),
        measurement("simple", "G", day(5), 0.95, {
          lower: -1,
          upper: 1,
          U: 2,
          decisionRule: { kind: "simple" },
        }),
      ],
    };
    const report = lookBack(lab, {
      instrumentId: "G",
      at: day(11),
      asFound: 0,
      asFoundU: 3,
      dateSource: "test",
    });
    for (const row of report.results) {
      assert.equal(row.originallyConforming, true);
      assert.equal(row.models.step.verdict, "conforms");
      assert.ok(row.models.step.interval[1] > 1);
    }
  });

  test("a check narrows all models at its time and afterwards, and returns a dated control series", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations.filter((c) => c.id !== "c5");
    lab.checks = [
      {
        id: "check",
        instrumentId: "BAL-01",
        at: day(13),
        value: 0.35,
        U: 0.05,
        k: 2,
        lower: -0.5,
        upper: 0.5,
        point: 100000,
      },
    ];
    const report = lookBack(lab, REF_FAILURE);
    for (const id of ["m-fail", "m-ind"]) {
      const row = byId(report.results, id);
      for (const model of ["step", "linear", "bounded"] as const) {
        near(row.models[model].bias[0], (0.35 * row.value) / 100000);
        near(row.models[model].bias[1], (0.35 * row.value) / 100000);
        near(
          row.models[model].U[0],
          Math.hypot(0.2, (0.05 * row.value) / 100000),
        );
      }
    }
    assert.deepEqual(report.controlCharts, [
      { instrumentId: "BAL-01", unit: "mg", points: lab.checks },
    ]);
    const firstHash = report.hash;
    lab.checks[0].value = 0.36;
    assert.notEqual(lookBack(lab, REF_FAILURE).hash, firstHash);
  });

  test("changing only the agreed rule changes the hash and original release decision", () => {
    const lab = workedLab();
    lab.measurements = [
      measurement("rule", "BAL-01", day(13), 100000.9, {
        decisionRule: { kind: "simple" },
      }),
    ];
    const simple = lookBack(lab, REF_FAILURE);
    lab.measurements[0].decisionRule = { kind: "guarded", guardBand: 0.2 };
    const guarded = lookBack(lab, REF_FAILURE);
    assert.notEqual(simple.hash, guarded.hash);
    assert.equal(simple.results[0].originallyConforming, true);
    assert.equal(guarded.results[0].originallyConforming, false);
    assert.equal(guarded.results[0].overall, "not accepted at release");
  });

  test("invalid new metrology records fail with their record id", () => {
    for (const kind of ["rule", "coverage", "check", "as-left"]) {
      const lab = sampleLab();
      if (kind === "rule")
        lab.measurements[0].decisionRule = { kind: "guarded", guardBand: -1 };
      if (kind === "coverage") lab.calibrations[0].k = 0;
      if (kind === "check") {
        assert.ok(lab.checks);
        lab.checks[0].U = -1;
      }
      if (kind === "as-left") lab.calibrations[2].asLeftU = undefined;
      assert.throws(
        () => lookBack(lab, SAMPLE_FAILURE),
        /measurement BAL01-PRE-01|calibration CAL-REFB-2026|check CHECK-REF-MAY|calibration CAL-BAL01-MAR/,
      );
    }
  });

  test("a passing reference retains its measured nonzero error and U in the bounded envelope", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations.filter((c) => c.id !== "c5");
    lab.calibrations[0] = {
      ...lab.calibrations[0],
      asFound: 0.25,
      asFoundU: 0.1,
    };
    const row = byId(lookBack(lab, REF_FAILURE).results, "m-fail");
    near(row.models.bounded.bias[1], (-0.25 * row.value) / 100_000);
  });

  test("a verify-only link keeps its own error and parent's U without inheriting signed parent bias", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations.filter((c) => c.id !== "c5");
    const verify = {
      ...lab.calibrations[2],
      adjusted: false,
      asFound: 0.3,
      asFoundU: 0.2,
    };
    lab.calibrations[2] = verify;
    const row = byId(lookBack(lab, REF_FAILURE).results, "m-fail");
    near(row.models.step.bias[0], (0.3 * row.value) / 100_000);
  });

  test("simple acceptance stays simple when the revised coverage interval crosses a limit", () => {
    const lab = workedLab();
    const simple = {
      ...measurement("simple", "BAL-01", day(13), 100_000.1),
      decisionRule: { kind: "simple" as const },
    };
    lab.measurements = [simple];
    assert.equal(
      lookBack(lab, REF_FAILURE).results[0].models.step.verdict,
      "conforms",
    );
  });

  test("an interim check anchors its observed error, never zero, without closing the suspect window", () => {
    const lab = {
      ...workedLab(),
      checks: [
        {
          id: "CHECK-1",
          instrumentId: "BAL-01",
          at: day(13),
          value: 0.35,
          U: 0.05,
          k: 2,
          lower: -0.5,
          upper: 0.5,
          point: 100_000,
        },
      ],
    };
    const row = byId(lookBack(lab, REF_FAILURE).results, "m-fail");
    near(row.models.step.bias[0], (0.35 * row.value) / 100_000);
    assert.ok(
      lookBack(lab, REF_FAILURE).results.some(
        (r) => r.measurementId === "m-ind",
      ),
    );
  });

  test("certificate k is converted to standard uncertainty before combining", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations.filter((c) => c.id !== "c5");
    const failure = { ...REF_FAILURE, k: 1 };
    const row = byId(lookBack(lab, failure).results, "m-fail");
    const halfWidth =
      (row.models.step.interval[1] - row.models.step.interval[0]) / 2;
    near(
      halfWidth,
      2 * Math.hypot(0.2 / 2, (0.1 * row.value) / 100_000),
      "expanded U at k=2",
    );
  });
});

function modelOnly(report: LookBackReport, model: Model) {
  const counts = { conforms: 0, fails: 0, indeterminate: 0 };
  for (const r of report.results) counts[r.models[model].verdict]++;
  return counts;
}

function overallCounts(lab: Lab, failure: typeof SAMPLE_FAILURE) {
  return Object.fromEntries(
    (["step", "linear", "bounded"] as const).map((policy) => {
      const { counts } = lookBack(lab, failure, policy);
      return [
        policy,
        [counts["still conforms"], counts["now fails"], counts.indeterminate],
      ];
    }),
  );
}

/** Forge builds one lot item per lot: one customer, one shipped state, one spec per instrument. */
function assertLotsConsistent(lab: Lab) {
  for (const lot of new Set(lab.measurements.map((m) => m.lot))) {
    const rows = lab.measurements.filter((m) => m.lot === lot);
    assert.equal(new Set(rows.map((m) => m.customer)).size, 1, lot);
    assert.equal(new Set(rows.map((m) => m.shipped)).size, 1, lot);
    for (const id of new Set(rows.map((m) => m.instrumentId)))
      assert.equal(
        new Set(
          rows
            .filter((m) => m.instrumentId === id)
            .map((m) =>
              JSON.stringify([m.lower, m.upper, m.U, m.k, m.decisionRule]),
            ),
        ).size,
        1,
        `${lot} ${id}`,
      );
  }
}

describe("R9 candidate: sampleLabV3, the labelled mass chain", () => {
  const report = lookBack(sampleLabV3(), SAMPLE_V3_FAILURE);

  test("model-only counts separate the three onset models", () => {
    const step = modelOnly(report, "step");
    const linear = modelOnly(report, "linear");
    const bounded = modelOnly(report, "bounded");
    assert.deepEqual(step, { conforms: 49, fails: 8, indeterminate: 8 });
    assert.deepEqual(linear, { conforms: 60, fails: 2, indeterminate: 3 });
    assert.deepEqual(bounded, { conforms: 49, fails: 0, indeterminate: 16 });
    assert.ok(step.fails >= 4);
    assert.ok(linear.fails >= 1 && linear.fails < step.fails);
    assert.equal(bounded.fails, 0);
  });

  test("overall counts per policy: still conforms, now fails, indeterminate", () => {
    assert.deepEqual(overallCounts(sampleLabV3(), SAMPLE_V3_FAILURE), {
      step: [49, 8, 8],
      linear: [49, 2, 14],
      bounded: [49, 0, 16],
    });
    assert.equal(report.results.length, 65);
  });

  test("BAL-03, commissioned against the labelled weight, fails under step and linear", () => {
    const row = byId(report.results, "GP-BAL03-03");
    assert.deepEqual(row.paths, [["REF-100G", "BAL-03"]]);
    // step: -80/100000*100055 = -80.044 mg; corrected 100135.044 > 100100.2.
    near(row.models.step.bias[0], -80.044);
    assert.equal(row.models.step.verdict, "fails");
    // linear at 31 Aug: f = 133/212 from the 20 Apr check (+0.05) to +80.
    near(
      row.models.linear.bias[0],
      ((-0.05 - (79.95 * 133) / 212) * 100_055) / 100_000,
    );
    assert.equal(row.models.linear.verdict, "fails");
    assert.equal(row.models.bounded.verdict, "indeterminate");
    assert.equal(row.overall, "now fails");
  });

  test("BAL-01, adjusted before the label, fails only under step", () => {
    const row = byId(report.results, "GP-BAL01-03");
    near(row.models.step.bias[0], (-80 * 100_034) / 100_000);
    assert.equal(row.models.step.verdict, "fails");
    // linear at 8 Jun: f = 49/212.
    near(
      row.models.linear.bias[0],
      ((-0.05 - (79.95 * 49) / 212) * 100_034) / 100_000,
    );
    assert.equal(row.models.linear.verdict, "conforms");
  });

  test("DOSE-01 inherits half the span error at its 50 g point through BAL-03", () => {
    const row = byId(report.results, "GP-DOSE01-03");
    assert.deepEqual(row.paths, [["REF-100G", "BAL-03", "DOSE-01"]]);
    near(row.models.step.bias[0], (-80 * 50_031) / 100_000);
    assert.equal(row.models.step.verdict, "fails");
    assert.equal(row.models.linear.verdict, "indeterminate");
  });

  test("BAL-02, adjusted between two passing checks, still conforms; pre-June BAL-01 rows are excluded", () => {
    const bal02 = report.results.filter((r) => r.instrumentId === "BAL-02");
    assert.equal(bal02.length, 19);
    assert.ok(bal02.every((r) => r.overall === "still conforms"));
    assert.ok(
      !report.results.some((r) => r.measurementId.startsWith("GP-BAL01-PRE")),
    );
  });

  test("the Q4 lot is held and shipped flagged lots reach their customers", () => {
    assert.deepEqual(report.held, ["GP-26Q4"]);
    assert.deepEqual(report.customers, [
      { customer: "Fictional Customer B", lots: ["GP-26Q2"] },
      { customer: "Fictional Customer C", lots: ["GP-26Q3"] },
    ]);
    assertLotsConsistent(sampleLabV3());
  });

  test("three dated events are linked to REF-100G inside its suspect window", () => {
    const lab = sampleLabV3();
    const cal = lab.calibrations.find((c) => c.id === "CAL-REF100G-2025");
    assert.ok(cal);
    assert.deepEqual(
      SAMPLE_V3_EVENTS.map((e) => e.kind),
      ["maintenance", "asset tag", "deviation"],
    );
    for (const e of SAMPLE_V3_EVENTS) {
      assert.equal(e.instrumentId, SAMPLE_V3_FAILURE.instrumentId);
      assert.ok(Date.parse(e.at) > Date.parse(cal.at), e.id);
      assert.ok(Date.parse(e.at) < Date.parse(SAMPLE_V3_FAILURE.at), e.id);
    }
    const tag = SAMPLE_V3_EVENTS.find((e) => e.kind === "asset tag");
    const at = (id: string) =>
      Date.parse(lab.calibrations.find((c) => c.id === id)?.at ?? "");
    assert.ok(tag);
    assert.ok(at("CAL-BAL01-0608") < Date.parse(tag.at));
    assert.ok(Date.parse(tag.at) < at("CAL-BAL03-AUG"));
  });

  test("evidence renders the report", () => {
    assert.match(evidence(report, "mg"), /REF-100G/);
  });
});

describe("R9 candidate: sampleLabThermal, sterilisation with ice-point checks", () => {
  const report = lookBack(sampleLabThermal(), SAMPLE_THERMAL_FAILURE);

  test("model-only counts per onset model", () => {
    assert.deepEqual(modelOnly(report, "step"), {
      conforms: 21,
      fails: 4,
      indeterminate: 0,
    });
    assert.deepEqual(modelOnly(report, "linear"), {
      conforms: 24,
      fails: 1,
      indeterminate: 0,
    });
    assert.deepEqual(modelOnly(report, "bounded"), {
      conforms: 21,
      fails: 0,
      indeterminate: 4,
    });
  });

  test("overall counts per policy: still conforms, now fails, indeterminate", () => {
    assert.deepEqual(
      overallCounts(sampleLabThermal(), SAMPLE_THERMAL_FAILURE),
      {
        step: [21, 4, 0],
        linear: [21, 1, 3],
        bounded: [21, 0, 4],
      },
    );
    assert.equal(report.results.length, 25);
  });

  test("a probe reading high overstates the hold temperature: AC2-03 fails under step and linear", () => {
    const row = byId(report.results, "AC2-03");
    assert.deepEqual(row.paths, [["REF-PRT", "TP-AC2"]]);
    near(row.models.step.bias[0], 0.5);
    near(row.models.step.corrected[0], 120.65);
    assert.equal(row.models.step.verdict, "fails");
    // linear at 12 Aug: f = 35/91 from the 8 Jul ice point (+0.006) to +0.5.
    near(row.models.linear.bias[0], 0.006 + (0.494 * 35) / 91);
    assert.equal(row.models.linear.verdict, "fails");
    assert.equal(row.models.bounded.verdict, "indeterminate");
  });

  test("passing ice-point checks bracket TP-AC1's June adjustment, so it still conforms", () => {
    const ac1 = report.results.filter((r) => r.instrumentId === "TP-AC1");
    assert.equal(ac1.length, 17);
    assert.ok(ac1.every((r) => r.overall === "still conforms"));
  });

  test("counts do not depend on scaling ice-point values to 121 °C (factor 1.04 to 1.52)", () => {
    for (const factor of [1.04, 1.52]) {
      const lab = sampleLabThermal();
      lab.checks = (lab.checks ?? []).map((c) => ({
        ...c,
        value: c.value * factor,
      }));
      assert.deepEqual(
        overallCounts(lab, SAMPLE_THERMAL_FAILURE),
        overallCounts(sampleLabThermal(), SAMPLE_THERMAL_FAILURE),
      );
    }
  });

  test("the October batch is held and lots are consistent", () => {
    assert.deepEqual(report.held, ["ST-2610"]);
    assert.deepEqual(
      report.customers.flatMap((c) => c.lots),
      ["ST-2608", "ST-2609"],
    );
    assertLotsConsistent(sampleLabThermal());
  });

  test("evidence renders the report", () => {
    assert.match(evidence(report, "°C"), /REF-PRT/);
  });

  test("R12: two dated events are linked to REF-PRT inside its suspect window", () => {
    const lab = sampleLabThermal();
    const at = (id: string) =>
      Date.parse(lab.calibrations.find((c) => c.id === id)?.at ?? "");
    const lastPass = Date.parse(
      lab.checks?.find((c) => c.id === "ICE-PRT-JUL")?.at ?? "",
    );
    assert.deepEqual(
      SAMPLE_THERMAL_EVENTS.map((e) => e.kind),
      ["maintenance", "deviation"],
    );
    for (const e of SAMPLE_THERMAL_EVENTS) {
      assert.equal(e.instrumentId, SAMPLE_THERMAL_FAILURE.instrumentId);
      assert.ok(Date.parse(e.at) > lastPass, e.id);
      assert.ok(Date.parse(e.at) < Date.parse(SAMPLE_THERMAL_FAILURE.at), e.id);
      assert.ok(e.summary.length <= 255, e.id);
      assert.ok(!SAMPLE_V3_EVENTS.some((v3) => v3.id === e.id), e.id);
    }
    const deviation = SAMPLE_THERMAL_EVENTS.find(
      (e) => e.kind === "deviation",
    )!;
    assert.ok(at("CAL-TPAC2-AUG") < Date.parse(deviation.at));
  });

  test("R12: pinning onset at the deviation clears AC2-03 and keeps every row", () => {
    const deviation = SAMPLE_THERMAL_EVENTS.find(
      (e) => e.kind === "deviation",
    )!;
    const pinned = lookBack(
      sampleLabThermal(),
      SAMPLE_THERMAL_FAILURE,
      "step",
      undefined,
      { pinnedOnset: deviation.at },
    );
    assert.equal(pinned.results.length, 25);
    assert.equal(byId(report.results, "AC2-03").overall, "now fails");
    assert.equal(byId(pinned.results, "AC2-03").overall, "still conforms");
  });
});

describe("R10: pinned onset", () => {
  const tag = SAMPLE_V3_EVENTS.find((event) => event.kind === "asset tag")!;

  test("the asset-tag pin clears pre-tag BAL-01 while retaining all rows and later exposure", () => {
    const lab = sampleLabV3();
    const before = structuredClone(lab);
    const report = lookBack(lab, SAMPLE_V3_FAILURE, "step", undefined, {
      pinnedOnset: tag.at,
    });
    assert.equal(report.pinnedOnset, tag.at);
    assert.equal(report.results.length, 65);
    const row = byId(report.results, "GP-BAL01-03");
    assert.equal(row.overall, "still conforms");
    for (const model of ["step", "linear", "bounded"] as const) {
      near(row.models[model].bias[0], (-0.05 * row.value) / 100000);
      near(row.models[model].bias[1], (-0.05 * row.value) / 100000);
      near(
        row.models[model].U[0],
        Math.hypot(0.2, (Math.hypot(0.15, 0.05) * row.value) / 100000),
      );
    }
    assert.equal(byId(report.results, "GP-BAL03-03").overall, "now fails");
    assert.deepEqual(lab, before);
    assert.match(report.assumptions.join("\n"), /pinned.*2026-07-14/i);
    assert.notEqual(report.hash, lookBack(lab, SAMPLE_V3_FAILURE).hash);
    assert.equal(
      report.hash,
      lookBack(lab, SAMPLE_V3_FAILURE, "step", undefined, {
        pinnedOnset: tag.at,
      }).hash,
    );
  });

  function directLab(): Lab {
    return {
      instruments: [{ id: "G", kind: "instrument", unit: "mm" }],
      calibrations: [
        cal("g0", "G", day(1), undefined, {
          link: "offset",
          adjusted: false,
          asFound: 0.2,
          asFoundU: 0.1,
        }),
      ],
      measurements: [10, 11, 12, 21].map((d) =>
        measurement(`m${d}`, "G", day(d), 0, { lower: -1, upper: 1, U: 0 }),
      ),
    };
  }
  const failure = {
    instrumentId: "G",
    at: day(21),
    asFound: 0.8,
    asFoundU: 0.2,
    dateSource: "fictional test",
  };

  test("pin boundaries preserve nonzero baseline, model meaning and the actual failure knot", () => {
    const report = lookBack(directLab(), failure, "step", undefined, {
      pinnedOnset: day(11),
    });
    for (const model of ["step", "linear", "bounded"] as const) {
      assert.deepEqual(
        byId(report.results, "m10").models[model].bias,
        [0.2, 0.2],
      );
      near(byId(report.results, "m10").models[model].U[0], 0.1);
      assert.deepEqual(
        byId(report.results, "m21").models[model].bias,
        [0.8, 0.8],
      );
    }
    const atPin = byId(report.results, "m11");
    assert.deepEqual(atPin.models.step.bias, [0.8, 0.8]);
    assert.deepEqual(atPin.models.linear.bias, [0.2, 0.2]);
    assert.deepEqual(atPin.models.bounded.bias, [0.2, 0.8]);
    near(byId(report.results, "m12").models.linear.bias[0], 0.26);
    const atFailure = lookBack(directLab(), failure, "step", undefined, {
      pinnedOnset: failure.at,
    });
    assert.deepEqual(
      byId(atFailure.results, "m21").models.linear.bias,
      [0.8, 0.8],
    );
  });

  test("a pin with no recorded reset still interpolates from the measured pre-pin check", () => {
    const lab = directLab();
    lab.calibrations = [];
    lab.checks = [
      {
        id: "known",
        instrumentId: "G",
        at: day(5),
        value: 0.2,
        U: 0.1,
        lower: -1,
        upper: 1,
      },
    ];
    const report = lookBack(lab, failure, "linear", undefined, {
      pinnedOnset: day(11),
    });
    near(byId(report.results, "m11").models.linear.bias[0], 0.2);
    near(byId(report.results, "m12").models.linear.bias[0], 0.26);
  });

  test("actual observations at the pin win, and a later reset is not pinned", () => {
    const lab = directLab();
    lab.checks = [
      {
        id: "at-pin",
        instrumentId: "G",
        at: day(11),
        value: 0.4,
        U: 0.05,
        lower: -1,
        upper: 1,
      },
    ];
    lab.calibrations.push(
      cal("g2", "G", day(23), undefined, {
        link: "offset",
        asFound: 0.8,
        adjusted: true,
        asLeft: 0.1,
        asLeftU: 0.02,
      }),
    );
    const report = lookBack(lab, failure, "step", undefined, {
      pinnedOnset: day(11),
    });
    for (const model of ["step", "linear", "bounded"] as const) {
      assert.deepEqual(
        byId(report.results, "m11").models[model].bias,
        [0.4, 0.4],
      );
    }
    assert.deepEqual(report.exposures[0].to, day(23));
  });

  test("invalid or out-of-window pins fail closed", () => {
    for (const pinnedOnset of [
      "",
      "not a date",
      "2026-02-30T00:00:00.000Z",
      "2026-01-11T00:00:00",
      "2026-01-11T24:00:00Z",
      day(1),
      day(-1),
      day(22),
    ]) {
      assert.throws(
        () =>
          lookBack(directLab(), failure, "step", undefined, { pinnedOnset }),
        /pinned onset/,
      );
    }
    assert.deepEqual(
      lookBack(directLab(), failure),
      lookBack(directLab(), failure, "step", undefined, {}),
    );
  });

  test("a link exactly at the pin remains potentially affected", () => {
    const lab = workedLab();
    lab.calibrations = lab.calibrations.filter((c) => c.id !== "c5");
    const report = lookBack(lab, REF_FAILURE, "step", undefined, {
      pinnedOnset: T_MID,
    });
    assert.equal(byId(report.results, "m-fail").overall, "now fails");
    assert.deepEqual(byId(report.results, "m-fail").models.bounded.bias, [
      -0.8 * 1.000006,
      0,
    ]);
  });

  test("lot cutoffs follow the first root link, take all paths and distinguish direct uses", () => {
    const lab = workedLab();
    lab.measurements = [
      measurement("deep", "PIP-01", day(15), 1000, {
        lot: "deep",
        lower: 990,
        upper: 1010,
      }),
      measurement("direct", "REF-100G", day(17), 100000, { lot: "direct" }),
    ];
    const report = lookBack(lab, REF_FAILURE);
    assert.equal(
      report.lotOnsets?.find((lot) => lot.lot === "deep")?.unaffectedAfter,
      T_MID,
    );
    assert.equal(
      report.lotOnsets?.find((lot) => lot.lot === "direct")?.unaffectedAfter,
      day(17),
    );
    assert.equal(
      report.lotOnsets?.find((lot) => lot.lot === "deep")?.statement,
      `unaffected if the fault began after ${T_MID}`,
    );
    lab.calibrations.push(cal("c3b", "BAL-01", day(16), "REF-100G"));
    lab.measurements.push(
      measurement("later", "BAL-01", day(17), 100000, { lot: "deep" }),
    );
    assert.equal(
      lookBack(lab, REF_FAILURE).lotOnsets?.find((lot) => lot.lot === "deep")
        ?.unaffectedAfter,
      day(16),
    );
  });

  test("lot cutoff includes a later comparison used as a pre-adjustment knot", () => {
    const lab = workedLab();
    lab.calibrations.find((c) => c.id === "c5")!.standardId = "REF-100G";
    lab.measurements = [measurement("early", "BAL-01", day(13), 100000)];
    const report = lookBack(lab, REF_FAILURE);
    assert.equal(report.lotOnsets?.[0].unaffectedAfter, day(18));
    const pinned = lookBack(lab, REF_FAILURE, "step", undefined, {
      pinnedOnset: day(19),
    });
    assert.equal(pinned.results[0].overall, "still conforms");
  });

  test("per-lot onset evidence preserves the persisted Forge summary schema", () => {
    for (const [lab, failure] of [
      [sampleLab(), SAMPLE_FAILURE],
      [sampleLabV3(), SAMPLE_V3_FAILURE],
      [sampleLabThermal(), SAMPLE_THERMAL_FAILURE],
    ] as const) {
      const report = lookBack(lab, failure);
      const { hash, policy, counts, lots, customers, assumptions } = report;
      const summary = { hash, policy, counts, lots, customers, assumptions };
      assert.deepEqual(parseEvidence(summary), summary);
      for (const onset of report.lotOnsets!) {
        assert.ok(
          assumptions.some((line) =>
            line.includes(`Lot ${onset.lot}: ${onset.statement}`),
          ),
        );
      }
    }
  });
});

describe("R10: independent checks and conditional ranking", () => {
  function check(extra: Partial<InterimCheck> = {}): InterimCheck {
    return {
      id: "independent",
      instrumentId: "BAL-01",
      referenceId: "REF-B",
      at: day(17),
      value: 0.1,
      U: 0.05,
      k: 2,
      lower: -0.5,
      upper: 0.5,
      point: 100000,
      ...extra,
    };
  }
  function labWithCheck(): Lab {
    return { ...workedLab(), checks: [check()] };
  }
  const stable = { checkStability: "since-calibration" } as const;

  test("a named check retains its full measured error/U and reference identity without double-counting", () => {
    const lab = labWithCheck();
    lab.calibrations[1].asFoundU = 100;
    const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
    const row = byId(report.results, "m-fail");
    for (const model of ["step", "linear", "bounded"] as const) {
      near(row.models[model].bias[0], (0.1 * row.value) / 100000);
      near(row.models[model].bias[1], (0.1 * row.value) / 100000);
      near(
        row.models[model].U[0],
        Math.hypot(0.2, (0.05 * row.value) / 100000),
      );
    }
    assert.equal(row.overall, "still conforms");
    assert.deepEqual(report.stableChecks, ["independent"]);
    assert.equal(report.controlCharts[0].points[0].referenceId, "REF-B");
    assert.match(evidence(report, "mg"), /independent: reference REF-B/);
    assert.match(
      report.assumptions.join("\n"),
      /stability.*since.*calibration/i,
    );
    assert.match(report.assumptions.join("\n"), /independent.*reference/i);
  });

  test("stability is opt-in and does not cross a recalibration or change the source lab", () => {
    const lab = labWithCheck();
    const before = structuredClone(lab);
    const ordinary = lookBack(lab, REF_FAILURE);
    assert.equal(
      byId(ordinary.results, "m-fail").models.bounded.verdict,
      "indeterminate",
    );
    assert.equal(ordinary.stableChecks, undefined);
    const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
    assert.notEqual(report.hash, ordinary.hash);
    assert.ok(
      !report.results.some((row) => row.measurementId === "m-after-recal"),
    );
    assert.deepEqual(lab, before);
    lab.checks![0].at = day(19);
    assert.equal(
      byId(
        lookBack(lab, REF_FAILURE, "step", undefined, stable).results,
        "m-fail",
      ).models.bounded.verdict,
      "indeterminate",
    );
  });

  test("a stable check propagates through a descendant calibrated before the check", () => {
    const lab = labWithCheck();
    const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
    const row = byId(report.results, "m-pip");
    for (const model of ["step", "linear", "bounded"] as const) {
      near(row.models[model].bias[0], 0.001);
      near(row.models[model].bias[1], 0.001);
      near(row.models[model].U[0], Math.hypot(2, 0.0005));
    }
  });

  test("projecting one observation never interpolates its uncertainty against itself", () => {
    const lab = labWithCheck();
    lab.measurements = [12, 14, 16].map((d) =>
      measurement(`m${d}`, "BAL-01", day(d), 100000),
    );
    const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
    for (const row of report.results)
      for (const model of ["step", "linear", "bounded"] as const) {
        near(row.models[model].bias[0], 0.1);
        near(row.models[model].U[0], Math.hypot(0.2, 0.05));
      }
  });

  test("the sample's independent BAL-01 check can conditionally settle all 15 reviewed rows", () => {
    const reading = check({ at: SAMPLE_FAILURE.at, U: 0.1 });
    const [ranking] = rankChecks(
      sampleLab(),
      SAMPLE_FAILURE,
      [reading],
      "step",
      undefined,
      stable,
    );
    assert.deepEqual(ranking.reviewed, {
      conforms: 15,
      fails: 0,
      remaining: 0,
    });
    assert.deepEqual(ranking.overall, { conforms: 11, fails: 0, remaining: 0 });
    assert.deepEqual(ranking.models.bounded, {
      conforms: 15,
      fails: 0,
      remaining: 0,
    });
    assert.equal(ranking.checkStability, "since-calibration");
    assert.deepEqual(ranking.stableChecks, [reading.id]);
    const input = { ...sampleLab(), checks: [...sampleLab().checks!, reading] };
    const preview = lookBack(input, SAMPLE_FAILURE, "step", undefined, stable);
    const acceptedRerun = lookBack(
      structuredClone(input),
      SAMPLE_FAILURE,
      "step",
      undefined,
      stable,
    );
    assert.deepEqual(preview, acceptedRerun);
    assert.notEqual(preview.hash, lookBack(input, SAMPLE_FAILURE).hash);
  });

  test("changing only a check's reference identity changes evidence and its hash", () => {
    const lab = labWithCheck();
    lab.instruments.push({
      id: "REF-C",
      kind: "standard",
      nominal: 100000,
      unit: "mg",
    });
    const first = lookBack(lab, REF_FAILURE);
    lab.checks![0].referenceId = "REF-C";
    const second = lookBack(lab, REF_FAILURE);
    assert.notEqual(first.hash, second.hash);
    assert.deepEqual(first.results, second.results);
  });

  test("an intervening observation prevents projecting a later check over it", () => {
    const lab = labWithCheck();
    lab.checks!.push(
      check({ id: "earlier", at: day(14), value: 0.3, referenceId: undefined }),
    );
    const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
    assert.equal(
      byId(report.results, "m-fail").models.bounded.verdict,
      "indeterminate",
    );
    assert.deepEqual(report.stableChecks, []);
  });

  test("a calibration id resembling a check cannot bypass an intervening observation", () => {
    const lab = labWithCheck();
    lab.calibrations.push(
      cal("check:independent", "BAL-01", day(14), undefined, {
        result: "fail",
        asFound: 0.9,
        asFoundU: 0.4,
      }),
    );
    const ordinary = lookBack(lab, REF_FAILURE);
    const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
    assert.deepEqual(report.stableChecks, []);
    assert.deepEqual(
      byId(report.results, "m-fail").models,
      byId(ordinary.results, "m-fail").models,
    );
  });

  test("competing observations at the same check instant stay an envelope", () => {
    const lab = labWithCheck();
    lab.checks!.push(check({ id: "conflicting", value: 0.9 }));
    const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
    assert.deepEqual(report.stableChecks, []);
    assert.ok(byId(report.results, "m-fail").models.bounded.bias[1] > 0.89);
  });

  test("reference validation rejects unknown, self and incompatible identities; legacy checks still work", () => {
    for (const referenceId of ["missing", "BAL-01", ""]) {
      const lab = labWithCheck();
      lab.checks![0].referenceId = referenceId;
      assert.throws(
        () => lookBack(lab, REF_FAILURE),
        /check independent.*reference/,
      );
    }
    const lab = labWithCheck();
    lab.instruments[1].unit = "mm";
    assert.throws(
      () => lookBack(lab, REF_FAILURE),
      /check independent.*reference/,
    );
    assert.doesNotThrow(() => lookBack(workedLab(), REF_FAILURE));
  });

  test("a reference inside the suspect subtree cannot support retrospective stability", () => {
    const lab = labWithCheck();
    lab.checks![0].referenceId = "REF-100G";
    assert.throws(
      () => lookBack(lab, REF_FAILURE, "step", undefined, stable),
      /independent.*reference/,
    );
  });

  test("a reference with a later suspect pre-adjustment knot is not independent before that link", () => {
    const lab = labWithCheck();
    lab.instruments.push({ id: "J", kind: "instrument", unit: "mg" });
    lab.calibrations.push(
      cal("j0", "J", day(-4), "REF-B"),
      cal("j1", "J", day(19), "REF-100G"),
    );
    lab.checks![0].referenceId = "J";
    assert.throws(
      () => lookBack(lab, REF_FAILURE, "step", undefined, stable),
      /independent.*reference/,
    );
  });

  test("a check without a reset or reference never gets retrospective stability", () => {
    for (const mode of ["no reset", "no reference", "at reset"]) {
      const lab = labWithCheck();
      if (mode === "no reset")
        lab.calibrations = lab.calibrations.filter(
          (c) => c.instrumentId !== "BAL-01",
        );
      if (mode === "no reference") delete lab.checks![0].referenceId;
      if (mode === "at reset") lab.checks![0].at = T_MID;
      const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
      assert.deepEqual(report.stableChecks, [], mode);
    }
  });

  function recursiveReferenceLab(): Lab {
    return {
      instruments: ["R", "L", "J", "B"].map((id) => ({
        id,
        kind: "instrument" as const,
        unit: "mg",
      })),
      calibrations: [
        cal("r0", "R", day(1), undefined, { link: "offset" }),
        cal("l0", "L", day(1), undefined, { link: "offset" }),
        cal("l1", "L", day(20), "R", { link: "offset" }),
        cal("j0", "J", day(1), undefined, { link: "offset" }),
        cal("j1", "J", day(19), "L", { link: "offset" }),
        cal("b0", "B", day(11), "R", { link: "offset" }),
        cal("b1", "B", day(18), "J", { link: "offset" }),
      ],
      measurements: [
        measurement("recursive", "B", day(13), 0, {
          lower: -5,
          upper: 5,
          U: 0,
          decisionRule: { kind: "simple" },
        }),
      ],
    };
  }
  const recursiveFailure = {
    instrumentId: "R",
    at: day(21),
    asFound: 10,
    asFoundU: 0,
    dateSource: "fictional test",
  };
  const recursiveCheck = check({
    instrumentId: "B",
    referenceId: "J",
    value: 0,
    U: 0,
    point: undefined,
  });

  test("recursive later pre-adjustment knots cannot make a check reference independent", () => {
    const lab = recursiveReferenceLab();
    const ordinary = lookBack(lab, recursiveFailure, "bounded");
    assert.ok(!ordinary.exposures.some((scope) => scope.instrumentId === "J"));
    assert.deepEqual(ordinary.results[0].models.bounded.bias, [0, 10]);
    assert.equal(ordinary.results[0].overall, "indeterminate");
    for (const policy of ["step", "linear", "bounded"] as const)
      assert.throws(
        () =>
          lookBack(
            { ...lab, checks: [recursiveCheck] },
            recursiveFailure,
            policy,
            undefined,
            stable,
          ),
        /check independent.*independent.*reference/,
      );
  });

  test("ranking refuses a check with recursive fault dependencies instead of claiming a settled row", () => {
    assert.throws(
      () =>
        rankChecks(
          recursiveReferenceLab(),
          recursiveFailure,
          [recursiveCheck],
          "bounded",
          undefined,
          stable,
        ),
      /check independent.*independent.*reference/,
    );
  });

  function faultIntervalReferenceLab(multiLevel: boolean, at: string): Lab {
    const lab = recursiveReferenceLab();
    lab.calibrations.push(
      cal("r-reset", "R", day(10), undefined, { link: "offset" }),
      cal("r-end", "R", day(23), undefined, { link: "offset" }),
    );
    const link = lab.calibrations.find(
      (c) => c.id === (multiLevel ? "l1" : "j1"),
    )!;
    link.at = at;
    link.standardId = "R";
    if (!multiLevel)
      lab.calibrations = lab.calibrations.filter((c) => c.instrumentId !== "L");
    return lab;
  }

  for (const multiLevel of [false, true]) {
    const depth = multiLevel ? "multi-level" : "direct";

    test(`a ${depth} reference to a closed historical fault-item interval permits stability`, () => {
      const lab = faultIntervalReferenceLab(multiLevel, day(2));
      const input = { ...lab, checks: [recursiveCheck] };
      const before = structuredClone(input);
      const ordinary = lookBack(lab, recursiveFailure, "bounded");
      assert.ok(
        !ordinary.exposures.some((scope) => scope.instrumentId === "J"),
      );
      assert.deepEqual(ordinary.results[0].models.bounded.bias, [0, 10]);
      assert.equal(ordinary.results[0].overall, "indeterminate");
      for (const policy of ["step", "linear", "bounded"] as const) {
        const report = lookBack(
          input,
          recursiveFailure,
          policy,
          undefined,
          stable,
        );
        assert.deepEqual(report.stableChecks, [recursiveCheck.id]);
        assert.equal(report.results[0].overall, "still conforms");
        for (const model of ["step", "linear", "bounded"] as const)
          assert.deepEqual(report.results[0].models[model].bias, [0, 0]);
      }
      assert.deepEqual(input, before);
    });

    test(`ranking accepts a ${depth} historical reference and settles the row`, () => {
      const lab = faultIntervalReferenceLab(multiLevel, day(2));
      const before = structuredClone(lab);
      const [ranking] = rankChecks(
        lab,
        recursiveFailure,
        [recursiveCheck],
        "bounded",
        undefined,
        stable,
      );
      assert.deepEqual(ranking.overall, {
        conforms: 1,
        fails: 0,
        remaining: 0,
      });
      assert.deepEqual(ranking.models.bounded, ranking.overall);
      assert.deepEqual(ranking.stableChecks, [recursiveCheck.id]);
      assert.deepEqual(lab, before);
    });
  }

  for (const [at, suspect] of [
    [day(10), false],
    ["2026-01-10T00:00:00.001Z", true],
    [day(23), true],
    ["2026-01-23T00:00:00.001Z", false],
  ] as const) {
    test(`recursive independence respects the fault interval at ${at}`, () => {
      for (const multiLevel of [false, true]) {
        const lab = faultIntervalReferenceLab(multiLevel, at);
        const report = () =>
          lookBack(
            { ...lab, checks: [recursiveCheck] },
            recursiveFailure,
            "bounded",
            undefined,
            stable,
          );
        const ranking = () =>
          rankChecks(
            lab,
            recursiveFailure,
            [recursiveCheck],
            "bounded",
            undefined,
            stable,
          );
        if (suspect) {
          assert.throws(report, /check independent.*independent.*reference/);
          assert.throws(ranking, /check independent.*independent.*reference/);
        } else {
          assert.deepEqual(report().stableChecks, [recursiveCheck.id]);
          assert.deepEqual(ranking()[0].overall, {
            conforms: 1,
            fails: 0,
            remaining: 0,
          });
        }
      }
    });
  }

  test("a genuinely independent recursive reference can still settle the row", () => {
    const lab = recursiveReferenceLab();
    delete lab.calibrations.find((c) => c.id === "l1")!.standardId;
    const [ranking] = rankChecks(
      lab,
      recursiveFailure,
      [recursiveCheck],
      "bounded",
      undefined,
      stable,
    );
    assert.deepEqual(ranking.overall, { conforms: 1, fails: 0, remaining: 0 });
    assert.deepEqual(ranking.stableChecks, [recursiveCheck.id]);
  });

  test("an outside-window root state still traces recursive dependencies back into this fault", () => {
    const lab = recursiveReferenceLab();
    lab.calibrations = [
      cal("r0", "R", day(1), undefined, { link: "offset" }),
      cal("r-end", "R", day(22), undefined, { link: "offset" }),
      cal("l0", "L", day(11), "R", { link: "offset" }),
      cal("r-later", "R", day(30), "L", { link: "offset" }),
      cal("j0", "J", day(23), "R", { link: "offset" }),
      cal("b0", "B", day(11), "R", { link: "offset" }),
    ];
    const reading = { ...recursiveCheck, at: day(27) };
    const ordinary = lookBack(lab, recursiveFailure, "bounded");
    assert.ok(!ordinary.exposures.some((scope) => scope.instrumentId === "J"));
    assert.deepEqual(ordinary.results[0].models.bounded.bias, [0, 10]);
    assert.throws(
      () =>
        lookBack(
          { ...lab, checks: [reading] },
          recursiveFailure,
          "bounded",
          undefined,
          stable,
        ),
      /check independent.*independent.*reference/,
    );
    assert.throws(
      () =>
        rankChecks(
          lab,
          recursiveFailure,
          [reading],
          "bounded",
          undefined,
          stable,
        ),
      /check independent.*independent.*reference/,
    );
  });

  test("reference dependencies after its containing reset interval do not prevent stability", () => {
    const lab = recursiveReferenceLab();
    lab.calibrations.push(
      cal("j-end", "J", day(18), undefined, { link: "offset" }),
    );
    const report = lookBack(
      { ...lab, checks: [recursiveCheck] },
      recursiveFailure,
      "bounded",
      undefined,
      stable,
    );
    assert.deepEqual(report.stableChecks, [recursiveCheck.id]);
    assert.deepEqual(report.results[0].models.bounded.bias, [0, 0]);
  });

  test("independence tracing does not require recalculating a resolved check reference's numeric error", () => {
    const lab = labWithCheck();
    lab.instruments.push(
      { id: "J", kind: "instrument", unit: "mg" },
      { id: "K", kind: "instrument", unit: "mg" },
    );
    lab.calibrations.push(
      cal("k0", "K", day(1), undefined, { link: "offset", asFound: 1 }),
      cal("j0", "J", day(2), "K"),
    );
    lab.checks![0].referenceId = "J";
    const report = lookBack(lab, REF_FAILURE, "step", undefined, stable);
    assert.deepEqual(report.stableChecks, ["independent"]);
    assert.equal(byId(report.results, "m-fail").overall, "still conforms");
  });

  test("rankings count actual per-row outcomes for separate proposed readings, not pass labels", () => {
    const lab = workedLab();
    const before = structuredClone(lab);
    const checks = [
      check({ id: "z-pass" }),
      check({ id: "a-fail", value: 1.5 }),
      check({
        id: "unrelated",
        instrumentId: "REF-B",
        referenceId: "REF-100G",
      }),
    ];
    const rankings = rankChecks(
      lab,
      REF_FAILURE,
      checks,
      "bounded",
      undefined,
      stable,
    );
    const base = lookBack(lab, REF_FAILURE, "bounded");
    for (const ranking of rankings) {
      const projected = lookBack(
        { ...lab, checks: [ranking.check] },
        REF_FAILURE,
        "bounded",
        undefined,
        stable,
      );
      const unresolved = base.results.filter(
        (row) => row.overall === "indeterminate",
      );
      const counts = { conforms: 0, fails: 0, remaining: 0 };
      for (const row of unresolved) {
        const after = byId(projected.results, row.measurementId);
        if (after.overall === "still conforms") counts.conforms++;
        else if (after.overall === "now fails") counts.fails++;
        else counts.remaining++;
      }
      assert.deepEqual(ranking.overall, counts);
      assert.deepEqual(ranking.stableChecks, projected.stableChecks);
      for (const model of ["step", "linear", "bounded"] as const) {
        const outcomes = { conforms: 0, fails: 0, remaining: 0 };
        for (const row of base.results.filter(
          (r) => r.models[model].verdict === "indeterminate",
        )) {
          const verdict = byId(projected.results, row.measurementId).models[
            model
          ].verdict;
          if (verdict === "indeterminate") outcomes.remaining++;
          else outcomes[verdict]++;
        }
        assert.deepEqual(ranking.models[model], outcomes);
      }
    }
    assert.ok(rankings[0].overall.conforms + rankings[0].overall.fails > 0);
    assert.equal(rankings.at(-1)?.check.id, "unrelated");
    assert.deepEqual(lab, before);
    assert.deepEqual(
      rankChecks(
        lab,
        REF_FAILURE,
        checks.toReversed(),
        "bounded",
        undefined,
        stable,
      ),
      rankings,
    );
  });

  test("without stability the ranking preserves earlier bounded ambiguity", () => {
    const [ranking] = rankChecks(
      workedLab(),
      REF_FAILURE,
      [check()],
      "bounded",
    );
    assert.equal(ranking.overall.conforms + ranking.overall.fails, 0);
    assert.deepEqual(ranking.stableChecks, []);
  });

  test("ranking refuses duplicate candidate ids, existing ids and malformed metrology", () => {
    assert.throws(
      () => rankChecks(workedLab(), REF_FAILURE, [check(), check()]),
      /duplicate.*check/i,
    );
    assert.throws(
      () => rankChecks(labWithCheck(), REF_FAILURE, [check()]),
      /duplicate.*check/i,
    );
    for (const extra of [
      { U: -1 },
      { U: NaN },
      { k: 0 },
      { lower: 1, upper: -1 },
      { point: 0 },
      { at: "not a date" },
    ]) {
      assert.throws(
        () => rankChecks(workedLab(), REF_FAILURE, [check(extra)]),
        /check independent/,
      );
    }
    assert.deepEqual(rankChecks(workedLab(), REF_FAILURE, []), []);
  });
});

describe("R11: figures checked against engine output", () => {
  const report = lookBack(sampleLab(), SAMPLE_FAILURE);
  const row = byId(report.results, "BAL01-B-02");
  const count = { kind: "overall-count", verdict: "now fails", value: 4 };
  const bias = {
    kind: "model",
    measurementId: row.measurementId,
    model: "step",
    field: "bias",
    end: 0,
    unit: "mg",
    value: -80.048,
    decimals: 4,
  };
  const draft = (figures: unknown[]) => ({
    hash: report.hash,
    policy: report.policy,
    figures,
  });

  test("the documented fictional example checks three distinct scalars", () => {
    assert.deepEqual(
      verifyFigures(
        report,
        draft([
          count,
          bias,
          {
            kind: "model",
            measurementId: row.measurementId,
            model: "step",
            field: "interval",
            end: 0,
            unit: "mg",
            value: 100139.819,
            decimals: 3,
          },
        ]),
      ),
      {
        ok: true,
        checked: 3,
        issues: [],
        statement: "3 figures checked against engine output",
      },
    );
  });

  test("all samples and policies retain separate overall and per-model populations", () => {
    for (const [lab, failure] of [
      [sampleLab(), SAMPLE_FAILURE],
      [sampleLabV3(), SAMPLE_V3_FAILURE],
      [sampleLabThermal(), SAMPLE_THERMAL_FAILURE],
    ] as const) {
      for (const policy of ["step", "linear", "bounded"] as const) {
        const current = lookBack(lab, failure, policy);
        const figures: unknown[] = Object.entries(current.counts).map(
          ([verdict, value]) => ({
            kind: "overall-count",
            verdict,
            value,
          }),
        );
        for (const model of ["step", "linear", "bounded"] as const)
          for (const [verdict, value] of Object.entries(
            modelOnly(current, model),
          ))
            figures.push({ kind: "model-count", model, verdict, value });
        assert.deepEqual(
          verifyFigures(current, { hash: current.hash, policy, figures }),
          {
            ok: true,
            checked: 14,
            issues: [],
            statement: "14 figures checked against engine output",
          },
        );
      }
    }
    const v3 = lookBack(sampleLabV3(), SAMPLE_V3_FAILURE, "linear");
    const swapped = verifyFigures(v3, {
      hash: v3.hash,
      policy: "linear",
      figures: [
        { kind: "overall-count", verdict: "still conforms", value: 60 },
        {
          kind: "model-count",
          model: "linear",
          verdict: "conforms",
          value: 49,
        },
      ],
    });
    assert.equal(swapped.ok, false);
    assert.equal(swapped.checked, 0);
    assert.equal(swapped.issues.length, 2);
    assert.equal(swapped.statement, undefined);
  });

  test("totals use unique exposed instruments rather than overlapping scope entries", () => {
    const lab = workedLab();
    lab.calibrations.push(cal("c3-more", "BAL-01", day(16), "REF-100G"));
    const current = lookBack(lab, REF_FAILURE);
    const instruments = new Set(current.exposures.map((e) => e.instrumentId))
      .size;
    assert.ok(current.exposures.length > instruments);
    const figures = Object.entries({
      measurements: current.results.length,
      lots: current.lots.length,
      customers: current.customers.length,
      heldLots: current.held.length,
      instruments,
    }).map(([field, value]) => ({ kind: "total", field, value }));
    assert.equal(
      verifyFigures(current, {
        hash: current.hash,
        policy: current.policy,
        figures,
      }).checked,
      5,
    );
    assert.equal(
      verifyFigures(current, {
        hash: current.hash,
        policy: current.policy,
        figures: [
          {
            kind: "total",
            field: "instruments",
            value: current.exposures.length,
          },
        ],
      }).ok,
      false,
    );
  });

  test("recorded scalars include the agreed guard band and dimensionless coverage factor", () => {
    const figures = Object.entries({
      value: row.value,
      lower: row.lower,
      upper: row.upper,
      U: row.U,
      k: row.k,
      guardBand:
        row.decisionRule.kind === "guarded" ? row.decisionRule.guardBand : NaN,
    }).map(([field, value]) => ({
      kind: "measurement",
      measurementId: row.measurementId,
      field,
      unit: field === "k" ? "1" : row.unit,
      value,
    }));
    const result = verifyFigures(report, draft(figures));
    assert.equal(result.ok, true);
    assert.equal(result.checked, 6);
    assert.equal(
      verifyFigures(report, draft([{ ...figures[4], unit: "mg" }])).ok,
      false,
    );
    assert.equal(
      verifyFigures(report, draft([{ ...figures[4], decimals: 0 }])).ok,
      false,
    );
  });

  test("all model ranges preserve their model, endpoint and combined uncertainty", () => {
    const figures = [];
    for (const model of ["step", "linear", "bounded"] as const)
      for (const field of ["bias", "corrected", "interval", "U"] as const)
        for (const end of [0, 1] as const)
          figures.push({
            kind: "model",
            measurementId: row.measurementId,
            model,
            field,
            end,
            unit: row.unit,
            value: row.models[model][field][end],
          });
    assert.equal(verifyFigures(report, draft(figures)).checked, 24);
    assert.equal(
      verifyFigures(report, draft([{ ...bias, model: "linear" }])).ok,
      false,
    );
    assert.equal(
      verifyFigures(report, draft([{ ...bias, field: "U", value: row.U }])).ok,
      false,
    );
    assert.equal(
      verifyFigures(
        report,
        draft([{ ...bias, field: "corrected", value: -bias.value }]),
      ).ok,
      false,
    );
    assert.equal(
      verifyFigures(report, draft([{ ...bias, model: "bounded", end: 1 }])).ok,
      false,
    );
  });

  test("exact and explicitly rounded scalars never gain a free tolerance", () => {
    const value = row.models.step.interval[0];
    const exact = { ...bias, field: "interval", value };
    delete (exact as { decimals?: number }).decimals;
    assert.equal(verifyFigures(report, draft([exact])).ok, true);
    assert.equal(
      verifyFigures(report, draft([{ ...exact, value: value + 1e-8 }])).ok,
      false,
    );
    assert.equal(
      verifyFigures(
        report,
        draft([{ ...exact, value: Number(value.toFixed(3)) }]),
      ).ok,
      false,
    );
    for (const decimals of [0, 3, 4, 12])
      assert.equal(
        verifyFigures(
          report,
          draft([
            { ...exact, decimals, value: Number(value.toFixed(decimals)) },
          ]),
        ).ok,
        true,
      );
    for (const decimals of [-1, 13, 0.5, NaN, Infinity, "3", null, undefined])
      assert.equal(
        verifyFigures(report, draft([{ ...exact, decimals }])).ok,
        false,
      );
    assert.equal(
      verifyFigures(report, draft([{ ...bias, value: -bias.value }])).ok,
      false,
    );
  });

  test("zero values are checked and counts cannot request rounding", () => {
    const zero = { kind: "overall-count", verdict: "not made worse", value: 0 };
    assert.equal(verifyFigures(report, draft([zero])).checked, 1);
    for (const claim of [
      zero,
      { kind: "model-count", model: "bounded", verdict: "fails", value: 0 },
      { kind: "total", field: "measurements", value: report.results.length },
    ])
      assert.equal(
        verifyFigures(report, draft([{ ...claim, decimals: 0 }])).ok,
        false,
      );
    assert.equal(
      verifyFigures(report, draft([{ ...count, value: 4.01 }])).ok,
      false,
    );
  });

  test("stale hashes and wrong policies fail even when the numeric claims match", () => {
    for (const extra of [
      { hash: "0".repeat(64) },
      { policy: "linear" },
      { policy: "gradual" },
      { hash: report.hash.toUpperCase() },
      { hash: "" },
    ]) {
      const result = verifyFigures(report, { ...draft([count]), ...extra });
      assert.equal(result.ok, false);
      assert.equal(result.checked, 0);
      assert.equal(result.statement, undefined);
    }
    const tag = SAMPLE_V3_EVENTS.find((event) => event.kind === "asset tag")!;
    const ordinary = lookBack(sampleLabV3(), SAMPLE_V3_FAILURE);
    const pinned = lookBack(
      sampleLabV3(),
      SAMPLE_V3_FAILURE,
      "step",
      undefined,
      { pinnedOnset: tag.at },
    );
    assert.equal(
      verifyFigures(pinned, {
        hash: ordinary.hash,
        policy: "step",
        figures: [
          {
            kind: "total",
            field: "measurements",
            value: pinned.results.length,
          },
        ],
      }).ok,
      false,
    );
  });

  test("malformed envelopes, inherited fields and extra keys cannot receive a statement", () => {
    const inherited = Object.create({
      hash: report.hash,
      policy: report.policy,
      figures: [count],
    }) as object;
    for (const input of [
      null,
      undefined,
      true,
      3,
      "draft",
      [],
      {},
      inherited,
      { hash: report.hash, figures: [count] },
      { ...draft([count]), figures: {} },
      { ...draft([count]), extra: 1 },
      { ...draft([count]), [Symbol("extra")]: 1 },
    ]) {
      const result = verifyFigures(report, input);
      assert.equal(result.ok, false);
      assert.equal(result.checked, 0);
      assert.equal(result.statement, undefined);
      assert.ok(result.issues.length > 0);
    }
  });

  test("empty and sparse claim lists never pass vacuously", () => {
    for (const figures of [[], new Array(2)]) {
      const result = verifyFigures(report, draft(figures));
      assert.equal(result.ok, false);
      assert.equal(result.checked, 0);
      assert.equal(result.statement, undefined);
    }
    const figures: unknown[] = [count];
    figures.length = 2;
    const partial = verifyFigures(report, draft(figures));
    assert.equal(partial.ok, false);
    assert.equal(partial.checked, 1);
    assert.deepEqual(partial.issues, [{ index: 1, reason: "invalid figure" }]);
  });

  test("an inherited array entry cannot fill a missing own claim", () => {
    const figures = new Array(1);
    const prototype: unknown[] = [];
    prototype[0] = count;
    Object.setPrototypeOf(figures, prototype);
    const result = verifyFigures(report, draft(figures));
    assert.equal(result.ok, false);
    assert.equal(result.checked, 0);
    assert.equal(result.statement, undefined);
    assert.deepEqual(result.issues, [{ index: 0, reason: "invalid figure" }]);
  });

  test("unknown identities, fields, unit aliases, models, verdicts and endpoints fail closed", () => {
    for (const claim of [
      null,
      [],
      1,
      "4",
      {},
      { ...count, kind: "count" },
      { ...count, verdict: "conforms" },
      { ...count, verdict: "constructor" },
      { ...count, extra: 0 },
      { ...count, unit: "mg" },
      { kind: "model-count", model: "step", verdict: "now fails", value: 4 },
      { kind: "model-count", model: "constructor", verdict: "fails", value: 4 },
      { kind: "total", field: "exposures", value: report.exposures.length },
      { ...bias, measurementId: "missing" },
      { ...bias, measurementId: "BAL01-PRE-01" },
      { ...bias, unit: "g" },
      { ...bias, unit: "milligrams" },
      { ...bias, model: "gradual" },
      { ...bias, field: "verdict" },
      { ...bias, end: 2 },
      { ...bias, end: "0" },
      { ...bias, field: "__proto__" },
      { ...bias, measurementId: "" },
      {
        kind: "measurement",
        measurementId: row.measurementId,
        field: "unknown",
        unit: "mg",
        value: 0,
      },
    ]) {
      const result = verifyFigures(report, draft([claim]));
      assert.equal(result.ok, false, JSON.stringify(claim));
      assert.equal(result.checked, 0);
      assert.equal(result.statement, undefined);
    }
    for (const key of Object.keys(bias)) {
      if (key === "decimals") continue;
      const claim: Record<string, unknown> = { ...bias };
      delete claim[key];
      assert.equal(verifyFigures(report, draft([claim])).ok, false, key);
    }
  });

  test("a simple rule has no numerical guard-band claim", () => {
    const lab = sampleLab();
    lab.measurements.find((m) => m.id === row.measurementId)!.decisionRule = {
      kind: "simple",
    };
    const current = lookBack(lab, SAMPLE_FAILURE);
    assert.equal(
      verifyFigures(current, {
        hash: current.hash,
        policy: current.policy,
        figures: [
          {
            kind: "measurement",
            measurementId: row.measurementId,
            field: "guardBand",
            unit: "mg",
            value: 0,
          },
        ],
      }).ok,
      false,
    );
  });

  test("nonfinite numbers and numeric strings never match", () => {
    for (const value of [NaN, Infinity, -Infinity, "4", null, undefined]) {
      assert.equal(
        verifyFigures(report, draft([{ ...count, value }])).ok,
        false,
      );
      assert.equal(
        verifyFigures(report, draft([{ ...bias, value }])).ok,
        false,
      );
    }
    const corrupted = structuredClone(report);
    byId(corrupted.results, row.measurementId).models.step.bias[0] = Infinity;
    assert.equal(
      verifyFigures(corrupted, draft([{ ...bias, value: Infinity }])).ok,
      false,
    );
    assert.equal(
      verifyFigures(corrupted, draft([{ ...bias, value: 0 }])).ok,
      false,
    );
  });

  test("duplicate selectors cannot inflate N by changing value, unit or precision", () => {
    for (const duplicate of [
      bias,
      { ...bias, value: 80.048 },
      { ...bias, unit: "g" },
      { ...bias, decimals: 3 },
      { ...bias, value: -80.048, decimals: undefined },
    ]) {
      const result = verifyFigures(report, draft([bias, duplicate]));
      assert.equal(result.ok, false);
      assert.equal(result.checked, 1);
      assert.equal(result.statement, undefined);
      assert.equal(result.issues.length, 1);
    }
    const failedFirst = verifyFigures(
      report,
      draft([{ ...count, value: 999 }, count]),
    );
    assert.equal(failedFirst.checked, 0);
    assert.equal(failedFirst.ok, false);
    assert.deepEqual(failedFirst.issues, [
      { index: 0, reason: "value mismatch" },
      { index: 1, reason: "duplicate figure" },
    ]);
  });

  test("partial matches report indexes without claiming whole-draft verification or echoing input", () => {
    const result = verifyFigures(
      report,
      draft([count, { ...bias, value: 123 }, { kind: "private draft text" }]),
    );
    assert.deepEqual(result, {
      ok: false,
      checked: 1,
      issues: [
        { index: 1, reason: "value mismatch" },
        { index: 2, reason: "invalid figure" },
      ],
    });
    assert.ok(!JSON.stringify(result).includes("private draft text"));
  });

  test("verification is deterministic and does not mutate reports or claims", () => {
    const input = draft([count, bias]);
    const before = structuredClone({ report, input });
    assert.deepEqual(
      verifyFigures(report, input),
      verifyFigures(report, input),
    );
    assert.deepEqual({ report, input }, before);
    const reordered = {
      ...report,
      results: report.results.toReversed(),
      exposures: report.exposures.toReversed(),
    };
    assert.deepEqual(
      verifyFigures(reordered, input),
      verifyFigures(report, input),
    );
  });
});
