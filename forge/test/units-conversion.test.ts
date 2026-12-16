import assert from "node:assert/strict";
import { test } from "node:test";
import { Decimal } from "../../shared/decimal.ts";
import type { Calibration, Lab } from "../../shared/engine.ts";
import { convert } from "../../shared/units.ts";
import { reportForCalibration } from "../src/core.ts";

/** Exact decimal factor of each linear unit relative to the dimension's smallest unit. */
const LINEAR: Record<string, Record<string, string>> = {
  pressure: {
    Pa: "1",
    hPa: "100",
    kPa: "1000",
    MPa: "1000000",
    bar: "100000",
    mbar: "100",
  },
  torque: {
    mNm: "1",
    "mN·m": "1",
    cNm: "10",
    "cN·m": "10",
    Nm: "1000",
    "N·m": "1000",
    kNm: "1000000",
    "kN·m": "1000000",
  },
  length: {
    µm: "1",
    μm: "1",
    um: "1",
    mm: "1000",
    cm: "10000",
    m: "1000000",
  },
  force: { mN: "1", N: "1000", kN: "1000000" },
  voltage: { µV: "1", μV: "1", uV: "1", mV: "1000", V: "1000000", kV: "1000000000" },
  current: { µA: "1", μA: "1", uA: "1", mA: "1000", A: "1000000" },
  resistance: {
    mΩ: "1",
    mOhm: "1",
    Ω: "1000",
    Ohm: "1000",
    kΩ: "1000000",
    kOhm: "1000000",
    MΩ: "1000000000",
    MOhm: "1000000000",
  },
};

function decimalRatio(text: string): [bigint, bigint] {
  const [mantissa, exponent = "0"] = text.split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = BigInt(whole + fraction);
  const power = Number(exponent) - fraction.length;
  return power >= 0
    ? [digits * 10n ** BigInt(power), 1n]
    : [digits, 10n ** BigInt(-power)];
}

test("converts pressure (bar to kPa), torque (Nm to cNm), length, force and electrical links exactly", () => {
  // Pressure, relative to Pa.
  assert.equal(convert(1, "bar", "kPa"), 100);
  assert.equal(convert(100, "kPa", "bar"), 1);
  assert.equal(convert(2.5, "bar", "hPa"), 2500);
  assert.equal(convert(1013.25, "mbar", "hPa"), 1013.25);
  assert.equal(convert(1, "MPa", "kPa"), 1000);
  assert.equal(convert(1, "Pa", "MPa"), 1e-6);
  assert.equal(convert(1, "bar", "Pa"), 100_000);
  assert.equal(convert(1, "kPa", "mbar"), 10);

  // Torque, relative to N·m, with the dot spellings.
  assert.equal(convert(1, "Nm", "cNm"), 100);
  assert.equal(convert(2.5, "kNm", "Nm"), 2500);
  assert.equal(convert(1, "N·m", "cN·m"), 100);
  assert.equal(convert(1, "kN·m", "mN·m"), 1_000_000);
  assert.equal(convert(500, "mN·m", "N·m"), 0.5);
  assert.equal(convert(3, "mNm", "mN·m"), 3);

  // Length, relative to m.
  assert.equal(convert(1, "m", "mm"), 1000);
  assert.equal(convert(1, "cm", "mm"), 10);
  assert.equal(convert(2500, "µm", "mm"), 2.5);
  assert.equal(convert(2500, "μm", "mm"), 2.5);
  assert.equal(convert(1, "um", "mm"), 0.001);
  assert.equal(convert(1, "m", "um"), 1_000_000);

  // Force, relative to N.
  assert.equal(convert(1, "kN", "N"), 1000);
  assert.equal(convert(1, "kN", "mN"), 1_000_000);
  assert.equal(convert(500, "mN", "N"), 0.5);

  // Voltage, current and resistance, including the micro and ohm spellings.
  assert.equal(convert(1, "kV", "V"), 1000);
  assert.equal(convert(1, "V", "mV"), 1000);
  assert.equal(convert(1, "mV", "µV"), 1000);
  assert.equal(convert(1, "mV", "μV"), 1000);
  assert.equal(convert(1, "V", "uV"), 1_000_000);
  assert.equal(convert(1, "A", "mA"), 1000);
  assert.equal(convert(1, "mA", "µA"), 1000);
  assert.equal(convert(1, "mA", "μA"), 1000);
  assert.equal(convert(1, "A", "uA"), 1_000_000);
  assert.equal(convert(1, "kΩ", "Ω"), 1000);
  assert.equal(convert(1, "MΩ", "kΩ"), 1000);
  assert.equal(convert(1, "MOhm", "kOhm"), 1000);
  assert.equal(convert(1, "mΩ", "Ohm"), 0.001);
  assert.equal(convert(1, "mOhm", "Ω"), 0.001);
  assert.equal(convert(1, "MΩ", "mΩ"), 1e9);
});

test("rejects cross-dimension, affine temperature and unknown units", () => {
  for (const [from, to] of [
    ["kPa", "Nm"],
    ["bar", "mm"],
    ["Pa", "N"],
    ["N", "Nm"],
    ["m", "mN"],
    ["V", "A"],
    ["A", "Ω"],
    ["mV", "mA"],
    ["kg", "kPa"],
    ["g", "mm"],
    ["°C", "K"],
    ["K", "°C"],
    ["°C", "°F"],
    ["°F", "°C"],
    ["K", "°F"],
    ["psi", "kPa"],
    ["kPa", "psi"],
    ["furlong", "m"],
    ["stone", "kg"],
    ["kpa", "bar"],
    ["constructor", "mg"],
    ["Pa", "constructor"],
    ["__proto__", "mV"],
    ["toString", "valueOf"],
    ["mV", "__proto__"],
  ])
    assert.equal(convert(1, from, to), undefined, `${from} to ${to}`);

  // Equal labels still convert only to themselves, affine temperature included.
  assert.equal(convert(37, "°C", "°C"), 37);
  assert.equal(convert(37, "unknown", "unknown"), 37);
});

test("every linear unit pair reaches the engine's Decimal path as an exact finite decimal", () => {
  for (const [dimension, units] of Object.entries(LINEAR)) {
    for (const [from, fromText] of Object.entries(units)) {
      for (const [to, toText] of Object.entries(units)) {
        const [fn, fd] = decimalRatio(fromText);
        const [tn, td] = decimalRatio(toText);
        const factor = convert(1, from, to);
        assert.notEqual(factor, undefined, `${dimension}: ${from} to ${to}`);
        const exact = Decimal.from(factor!);
        assert.ok(
          exact.numerator * (fd * tn) === fn * td * exact.denominator,
          `${dimension}: ${from} to ${to} gave ${factor}, not the exact decimal ${fromText}/${toText}`,
        );
      }
    }
  }
});

test("mass conversions remain bit-identical to the original mg table", () => {
  const original: Record<string, number> = {
    µg: 0.001,
    μg: 0.001,
    ug: 0.001,
    mg: 1,
    g: 1000,
    kg: 1_000_000,
  };
  const values = [0, 1, -2.5, 3.7, 0.1, 1e-7, 123_456.789];
  for (const from of Object.keys(original))
    for (const to of Object.keys(original))
      for (const value of values)
        assert.ok(
          Object.is(
            convert(value, from, to),
            (value * original[from]) / original[to],
          ),
          `${value} ${from} to ${to}`,
        );
});

test("a bar parent to kPa child calibration link resolves through the engine with the exact converted load and correction", () => {
  const calibration: Calibration = {
    id: "GAUGE-FAIL",
    instrumentId: "GAUGE",
    standardId: "REF-BAR",
    at: "2026-03-01T00:00:00.000Z",
    link: "offset",
    point: 1,
    result: "fail",
    asFound: 1.2,
    asFoundU: 0.1,
    k: 2,
    adjusted: true,
    asLeft: 0,
    asLeftU: 0.05,
  };
  const lab: Lab = {
    instruments: [
      { id: "REF-BAR", kind: "standard", nominal: 1, unit: "bar" },
      { id: "GAUGE", kind: "instrument", unit: "kPa" },
    ],
    calibrations: [
      {
        id: "REF-CERT",
        instrumentId: "REF-BAR",
        at: "2026-01-01T00:00:00.000Z",
        link: "offset",
        result: "pass",
        asFound: 0.01,
        asFoundU: 0.002,
        k: 2,
        adjusted: false,
      },
      {
        id: "GAUGE-PREV",
        instrumentId: "GAUGE",
        standardId: "REF-BAR",
        at: "2026-01-15T00:00:00.000Z",
        link: "offset",
        point: 1,
        result: "pass",
        asFound: 0.5,
        asFoundU: 0.05,
        k: 2,
        adjusted: true,
        asLeft: 0,
        asLeftU: 0.05,
      },
    ],
    measurements: [
      {
        id: "BEFORE-FAIL",
        instrumentId: "GAUGE",
        at: "2026-02-01T00:00:00.000Z",
        value: 100,
        lower: 98,
        upper: 102,
        U: 0.1,
        decisionRule: { kind: "simple" },
        lot: "LOT-1",
      },
    ],
  };
  const report = reportForCalibration(lab, calibration, "step");
  // The 1 bar comparison load is 100 kPa; the bar standard's -0.01 bar error
  // carries as -1 kPa, so the gauge's +1.2 kPa as-found leaves +0.2 kPa bias.
  assert.equal(report.failure.point, 100);
  assert.equal(report.results.length, 1);
  assert.deepEqual(report.results[0].models.step.bias, [0.2, 0.2]);
  assert.deepEqual(report.results[0].models.step.corrected, [99.8, 99.8]);
  assert.equal(report.results[0].overall, "still conforms");
});
