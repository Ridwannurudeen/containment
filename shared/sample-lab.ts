import type { Calibration, Failure, Lab, Measurement } from "./engine.ts";

/**
 * Fictional lab: all masses are mg. The dates, readings, process U and customer
 * tolerances below are illustrative internal specifications, not legal limits.
 * Analytical balances with 0.1 mg readability exist:
 * https://www.sartorius.com/en/products/weighing/laboratory-balances/analytical-lab-balance
 * Gravimetric fill controllers support 0.1% tolerances and 0.1 mg readability:
 * https://www.mt.com/dam/product_organizations/laboratory_weighing/quantos/documentation/en/OI_Quantos_11781172K_EN_May2013.pdf
 * (sections 8.3.2 and 9.3). DOSE-01's 50 g ±50 mg contract is 0.1%;
 * its illustrative process U=15 mg gives tolerance/U about 3.3, so depth matters.
 * REF-100G +80 mg represents gross contamination/a wrong weight, not routine
 * drift. At 50 g its inherited span error is about -40 mg, readily resolvable.
 * REF-B's earlier BAL-01 calibration keeps the pre-June rows outside this run.
 */
export const SAMPLE_FAILURE: Failure = {
  instrumentId: "REF-100G",
  at: "2026-11-18T00:00:00.000Z",
  asFound: 80,
  asFoundU: 0.1,
  k: 2,
  dateSource: "fictional calibration certificate",
};

const LOTS: Record<string, { customer: string; shipped: boolean }> = {
  "2289": { customer: "Fictional Customer A", shipped: true },
  "2290": { customer: "Fictional Customer B", shipped: true },
  "2291": { customer: "Fictional Customer A", shipped: true },
  "2292": { customer: "Fictional Customer B", shipped: false },
};
const LOT_KEYS = Object.keys(LOTS);

const BAL01_PART_A = [
  -3, 1, 4, -6, 2, 0, -2, 5, 3, -4, 1, -1, 6, -5, 2, 3, -3, 0, 4, -2, 1, 55, 62,
  20,
];
/** Worked rows: still conforms, now fails, indeterminate under step. */
const BAL01_PART_B = [-50, 60, 20];
const BAL02 = [
  -2, 1, 3, -1, 0, 2, -3, 1, 2.5, -1.5, 0.5, 3.5, -0.5, 1.5, 0, -2.5, 2, 1,
];
const DOSE01 = [-10, 20, 30, -5, 4, 0, -2, 3, 1, -4, 2, 0];
const BAL01_BEFORE = [2, -1, 3, 0, -4, 1];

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
  spec: { tolerance: number; U: number; guardBand: number },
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
      U: spec.U,
      k: 2,
      decisionRule: { kind: "guarded", guardBand: spec.guardBand },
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
    asFoundU: 0.1,
    k: 2,
    adjusted: true,
    asLeft: 0,
    asLeftU: 0.05,
    ...extra,
  };
}

export function sampleLab(): Lab {
  return {
    instruments: [
      { id: "REF-100G", kind: "standard", nominal: 100_000, unit: "mg" },
      { id: "REF-B", kind: "standard", nominal: 100_000, unit: "mg" },
      { id: "BAL-01", kind: "instrument", unit: "mg", resolution: 0.1 },
      { id: "BAL-02", kind: "instrument", unit: "mg", resolution: 0.1 },
      { id: "DOSE-01", kind: "instrument", unit: "mg", resolution: 0.1 },
    ],
    calibrations: [
      calibration("CAL-REFB-2026", "REF-B", at(1, 12), undefined, {
        asFound: 0.03,
        asFoundU: 0.1,
        adjusted: false,
        asLeft: undefined,
        asLeftU: undefined,
      }),
      calibration("CAL-REF100G-2026", "REF-100G", at(5, 4), undefined, {
        asFound: 0.05,
        asFoundU: 0.1,
        adjusted: false,
        asLeft: undefined,
        asLeftU: undefined,
      }),
      calibration("CAL-BAL01-MAR", "BAL-01", at(3, 2), "REF-B"),
      calibration("CAL-BAL01-JUN", "BAL-01", at(6, 1), "REF-100G"),
      calibration("CAL-DOSE01-JUN", "DOSE-01", at(6, 3), "BAL-01", {
        point: 50_000,
      }),
      calibration("CAL-BAL02-JUL", "BAL-02", at(7, 15), "REF-100G"),
    ],
    checks: [
      {
        id: "CHECK-REF-MAY",
        instrumentId: "REF-100G",
        at: at(5, 20),
        value: 0.1,
        U: 0.1,
        k: 2,
        lower: -0.5,
        upper: 0.5,
        point: 100_000,
      },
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
          tolerance: 100,
          U: 0.2,
          guardBand: 0.2,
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
          tolerance: 100,
          U: 0.2,
          guardBand: 0.2,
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
          tolerance: 100,
          U: 0.2,
          guardBand: 0.2,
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
          tolerance: 50,
          U: 0.2,
          guardBand: 0.2,
        },
        1,
      ),
      ...series(
        "DOSE01",
        "DOSE-01",
        at(6, 4),
        10,
        50_000,
        DOSE01,
        {
          tolerance: 50,
          U: 15,
          guardBand: 15,
        },
        3,
      ),
    ],
  };
}
