import type { Calibration, Lab, Measurement } from "./engine.js";

/**
 * The demo lab every site starts with. Units are mg.
 * REF-100G (100 g reference mass) last passed on 4 May 2026. It calibrated
 * BAL-01 on 1 Jun and BAL-02 on 15 Jul; BAL-01 calibrated pipette rig PIP-01
 * gravimetrically at 1 g on 3 Jun. BAL-01 was calibrated against REF-B before
 * that, so its earlier weighings are outside any REF-100G window.
 */
const LOTS: Record<string, { customer: string; shipped: boolean }> = {
  "2289": { customer: "Acme Medical", shipped: true },
  "2290": { customer: "Nimbus Diagnostics", shipped: true },
  "2291": { customer: "Acme Medical", shipped: true },
  "2292": { customer: "Nimbus Diagnostics", shipped: false },
};
const LOT_KEYS = Object.keys(LOTS);

const BAL01_PART_A = [
  -0.3, 0.1, 0.4, -0.6, 0.2, 0.0, -0.2, 0.5, 0.3, -0.4, 0.1, -0.1, 0.6, -0.5,
  0.2, 0.3, -0.3, 0.0, 0.4, -0.2, 0.1, 1.55, 1.62, 1.2,
];
/** The three worked rows: still conforms, now fails, indeterminate. */
const BAL01_PART_B = [-0.5, 0.6, 0.1];
const BAL02 = [
  -0.2, 0.1, 0.3, -0.1, 0.0, 0.2, -0.3, 0.1, 0.25, -0.15, 0.05, 0.35, -0.05,
  0.15, 0.0, -0.25, 0.2, 0.1,
];
const PIP01 = [-3, 2, 1, -1, 4, 0, -2, 3, 1, -4, 2, 0];
const BAL01_BEFORE = [0.2, -0.1, 0.3, 0.0, -0.4, 0.1];

function at(month: number, dayOfMonth: number): string {
  return new Date(Date.UTC(2026, month - 1, dayOfMonth, 9)).toISOString();
}

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString();
}

function series(
  prefix: string,
  instrumentId: string,
  start: string,
  everyDays: number,
  nominal: number,
  offsets: number[],
  spec: { tolerance: number; u: number },
  lotOffset: number,
): Measurement[] {
  return offsets.map((offset, i) => {
    const lot = LOT_KEYS[(i + lotOffset) % LOT_KEYS.length];
    return {
      id: `${prefix}-${String(i + 1).padStart(2, "0")}`,
      instrumentId,
      at: addDays(start, i * everyDays),
      value: Number((nominal + offset).toFixed(4)),
      lower: nominal - spec.tolerance,
      upper: nominal + spec.tolerance,
      u: spec.u,
      lot,
      customer: LOTS[lot].customer,
      shipped: LOTS[lot].shipped,
    };
  });
}

function calibration(
  id: string,
  instrumentId: string,
  when: string,
  standardId: string | undefined,
  extra: Partial<Calibration> = {},
): Calibration {
  return {
    id,
    instrumentId,
    at: when,
    standardId,
    link: "relative",
    result: "pass",
    asFound: 0,
    asFoundU: 0,
    ...extra,
  };
}

export function sampleLab(): Lab {
  return {
    instruments: [
      { id: "REF-100G", kind: "standard", nominal: 100_000, unit: "mg" },
      { id: "REF-B", kind: "standard", nominal: 100_000, unit: "mg" },
      { id: "BAL-01", kind: "instrument", unit: "mg" },
      { id: "BAL-02", kind: "instrument", unit: "mg" },
      { id: "PIP-01", kind: "instrument", unit: "mg" },
    ],
    calibrations: [
      calibration("CAL-REFB-2026", "REF-B", at(1, 12), undefined, {
        asFound: 0.03,
        asFoundU: 0.1,
      }),
      calibration("CAL-REF100G-2026", "REF-100G", at(5, 4), undefined, {
        asFound: 0.05,
        asFoundU: 0.1,
      }),
      calibration("CAL-BAL01-MAR", "BAL-01", at(3, 2), "REF-B"),
      calibration("CAL-BAL01-JUN", "BAL-01", at(6, 1), "REF-100G"),
      calibration("CAL-PIP01-JUN", "PIP-01", at(6, 3), "BAL-01", {
        point: 1_000,
      }),
      calibration("CAL-BAL02-JUL", "BAL-02", at(7, 15), "REF-100G"),
    ],
    measurements: [
      ...series(
        "BAL01-PRE",
        "BAL-01",
        at(3, 10),
        12,
        100_000,
        BAL01_BEFORE,
        {
          tolerance: 2,
          u: 0.2,
        },
        0,
      ),
      ...series(
        "BAL01-A",
        "BAL-01",
        at(6, 2),
        5,
        100_000,
        BAL01_PART_A,
        {
          tolerance: 2,
          u: 0.2,
        },
        0,
      ),
      ...series(
        "BAL01-B",
        "BAL-01",
        at(10, 5),
        5,
        100_000,
        BAL01_PART_B,
        {
          tolerance: 1,
          u: 0.2,
        },
        2,
      ),
      ...series(
        "BAL02",
        "BAL-02",
        at(7, 16),
        6,
        50_000,
        BAL02,
        {
          tolerance: 1,
          u: 0.15,
        },
        1,
      ),
      ...series(
        "PIP01",
        "PIP-01",
        at(6, 4),
        10,
        1_000,
        PIP01,
        {
          tolerance: 10,
          u: 2,
        },
        3,
      ),
    ],
  };
}
