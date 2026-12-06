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

/** A dated work item linked to a standard: a candidate for when its fault began. */
export interface SampleEvent {
  id: string;
  instrumentId: string;
  at: string;
  kind: "asset tag" | "maintenance" | "deviation";
  summary: string;
}

function rows(
  prefix: string,
  instrumentId: string,
  start: string,
  everyDays: number,
  values: number[],
  spec: Pick<Measurement, "lower" | "upper" | "U" | "decisionRule">,
  lotOf: (at: string) => { lot: string; customer: string; shipped: boolean },
): Measurement[] {
  return values.map((value, i) => {
    const when = addDays(start, i * everyDays);
    return {
      id: `${prefix}-${String(i + 1).padStart(2, "0")}`,
      instrumentId,
      at: when,
      value,
      ...spec,
      k: 2,
      ...lotOf(when),
    };
  });
}

/**
 * Mass chain, version 3. Fictional lab, all masses mg. REF-100G is an OIML
 * R111 class F1 100 g weight (MPE ±0.5 mg). Its monthly checks against REF-B
 * lapsed after 20 April; on 14 July an adhesive asset label went on it, and on
 * 18 November an early external calibration found it +80 mg heavy with the
 * label still attached. Rows are absolute masses from quarterly gravimetric
 * preparation lots: 100 g solutions (±100 mg) and 50 g dosed aliquots (±50 mg).
 * See docs/r9-b.md.
 */
export const SAMPLE_V3_FAILURE: Failure = {
  instrumentId: "REF-100G",
  at: at(11, 18),
  asFound: 80,
  asFoundU: 0.1,
  k: 2,
  dateSource: "fictional calibration certificate",
};

export const SAMPLE_V3_EVENTS: SampleEvent[] = [
  {
    id: "EV-0512-MAINT",
    instrumentId: "REF-100G",
    at: at(5, 12),
    kind: "maintenance",
    summary:
      "Weight case of REF-100G and REF-B replaced; both weights inspected and wiped with a lint-free cloth.",
  },
  {
    id: "EV-0714-TAG",
    instrumentId: "REF-100G",
    at: at(7, 14),
    kind: "asset tag",
    summary:
      "Fixed-asset audit: an adhesive asset label was applied to REF-100G.",
  },
  {
    id: "EV-0929-DEV",
    instrumentId: "REF-100G",
    at: at(9, 29),
    kind: "deviation",
    summary:
      "Internal audit: monthly REF-100G checks against REF-B lapsed after 20 April; corrective action brings its external calibration forward.",
  },
];

const V3_CUSTOMERS = [
  "Fictional Customer A",
  "Fictional Customer B",
  "Fictional Customer C",
];

/** Quarterly preparation lots, each released at the end of its quarter. */
function gravimetricLot(when: string) {
  const quarter = Math.floor(new Date(when).getUTCMonth() / 3) + 1;
  return {
    lot: `GP-26Q${quarter}`,
    customer: V3_CUSTOMERS[(quarter - 1) % V3_CUSTOMERS.length],
    shipped: quarter < 4,
  };
}

const V3_SOLUTION = {
  lower: 99_900,
  upper: 100_100,
  U: 0.2,
  decisionRule: { kind: "guarded", guardBand: 0.2 },
} as const;
/** BAL-01 before its June calibration against REF-100G: outside the window. */
const V3_BAL01_BEFORE = [-12, 7, 18, -25, 3, -6];
/** BAL-02, adjusted on 2 March between two passing checks. */
const V3_BAL02 = [
  14, -22, 35, -8, 41, -30, 5, 26, -17, 9, -44, 31, -3, 48, -21, 12, 37, -9, 22,
];
/** BAL-01, adjusted on 8 June: before the label, inside the lapsed checks. */
const V3_BAL01 = [
  -14, 9, 34, -27, 5, 18, -41, 27, 2, -9, 46, 13, -33, 20, 7, -18, 11, 29, -6,
  15, -22, 3, 16,
];
/** BAL-03, commissioned on 31 August against the labelled weight. */
const V3_BAL03 = [12, -19, 55, 4, 28, -36, 9, 62, -11, 17, -4, 20];
/** DOSE-01, commissioned on 2 September at 50 g against BAL-03. */
const V3_DOSE01 = [6, -12, 31, 3, -20, 14, 22, -7, 9, -15, 1];

export function sampleLabV3(): Lab {
  const solution = (offsets: number[]) => offsets.map((o) => 100_000 + o);
  return {
    instruments: [
      { id: "REF-100G", kind: "standard", nominal: 100_000, unit: "mg" },
      { id: "REF-B", kind: "standard", nominal: 100_000, unit: "mg" },
      { id: "BAL-01", kind: "instrument", unit: "mg", resolution: 0.1 },
      { id: "BAL-02", kind: "instrument", unit: "mg", resolution: 0.1 },
      { id: "BAL-03", kind: "instrument", unit: "mg", resolution: 0.1 },
      { id: "DOSE-01", kind: "instrument", unit: "mg", resolution: 0.1 },
    ],
    calibrations: [
      calibration("CAL-REFB-2026", "REF-B", at(1, 12), undefined, {
        asFound: 0.03,
        adjusted: false,
        asLeft: undefined,
        asLeftU: undefined,
      }),
      calibration("CAL-REF100G-2026", "REF-100G", at(2, 9), undefined, {
        asFound: 0.05,
        adjusted: false,
        asLeft: undefined,
        asLeftU: undefined,
      }),
      calibration("CAL-BAL01-JAN", "BAL-01", at(1, 19), "REF-B", {
        asFound: 0.2,
      }),
      calibration("CAL-BAL02-MAR", "BAL-02", at(3, 2), "REF-100G", {
        asFound: -0.1,
      }),
      calibration("CAL-BAL01-JUN", "BAL-01", at(6, 8), "REF-100G", {
        asFound: 0.1,
      }),
      // Commissioning: the as-received span error mixes site gravity and the label.
      calibration("CAL-BAL03-AUG", "BAL-03", at(8, 31), "REF-100G", {
        asFound: 57.2,
      }),
      calibration("CAL-DOSE01-SEP", "DOSE-01", at(9, 2), "BAL-03", {
        point: 50_000,
        asFound: 12,
        asFoundU: 1,
        asLeftU: 1,
      }),
    ],
    checks: (
      [
        ["FEB", at(2, 23), 0.04],
        ["MAR", at(3, 23), 0.06],
        ["APR", at(4, 20), 0.05],
      ] as const
    ).map(([month, when, value]) => ({
      id: `CHECK-REF-${month}`,
      instrumentId: "REF-100G",
      at: when,
      value,
      U: 0.15,
      k: 2,
      lower: -0.5,
      upper: 0.5,
      point: 100_000,
    })),
    measurements: [
      ...rows(
        "BAL01-PRE",
        "BAL-01",
        at(1, 20),
        7,
        solution(V3_BAL01_BEFORE),
        V3_SOLUTION,
        gravimetricLot,
      ),
      ...rows(
        "BAL02",
        "BAL-02",
        at(3, 3),
        14,
        solution(V3_BAL02),
        V3_SOLUTION,
        gravimetricLot,
      ),
      ...rows(
        "BAL01",
        "BAL-01",
        at(6, 11),
        7,
        solution(V3_BAL01),
        V3_SOLUTION,
        gravimetricLot,
      ),
      ...rows(
        "BAL03",
        "BAL-03",
        at(9, 1),
        7,
        solution(V3_BAL03),
        V3_SOLUTION,
        gravimetricLot,
      ),
      ...rows(
        "DOSE01",
        "DOSE-01",
        at(9, 3),
        7,
        V3_DOSE01.map((o) => 50_000 + o),
        {
          lower: 49_950,
          upper: 50_050,
          U: 15,
          decisionRule: { kind: "guarded", guardBand: 15 },
        },
        gravimetricLot,
      ),
    ],
  };
}

/**
 * Sterilisation temperature chain. Fictional lab, all temperatures °C.
 * REF-PRT is a reference platinum resistance thermometer with its readout.
 * Quarterly ice-point checks passed in April and July. The October ice point
 * read high; a comparison at 121 °C that day against a second reference PRT
 * in a stirred bath found +0.50 °C (an R0 shift, consistent with mechanical
 * shock). That ice-point reading is not entered as a check: the engine would
 * apply its 0 °C value unscaled at 121 °C. Probes adjusted against REF-PRT
 * read high, so a recorded hold minimum overstates the chamber temperature;
 * only the 121 °C lower limit of the 121 to 124 °C band tests a minimum.
 */
export const SAMPLE_THERMAL_FAILURE: Failure = {
  instrumentId: "REF-PRT",
  at: at(10, 7),
  asFound: 0.5,
  asFoundU: 0.05,
  k: 2,
  dateSource: "fictional in-house comparison at 121 °C",
};

/** Hold-phase minimum temperatures of AC-1 cycles, probe adjusted on 10 June. */
const THERMAL_AC1 = [
  121.62, 121.48, 121.85, 121.37, 121.56, 121.71, 121.29, 121.64, 121.52, 121.9,
  121.43, 121.67, 121.35, 121.58, 121.76, 121.41, 121.6,
];
/** Hold-phase minimum temperatures of AC-2 cycles, probe installed on 12 August. */
const THERMAL_AC2 = [
  121.62, 121.38, 121.15, 121.71, 121.44, 121.83, 121.56, 121.27,
];

const THERMAL_CUSTOMERS = ["Fictional Customer A", "Fictional Customer B"];

/** Monthly sterilised batches, released after the month closes. */
function sterilisedBatch(when: string) {
  const month = new Date(when).getUTCMonth() + 1;
  return {
    lot: `ST-26${String(month).padStart(2, "0")}`,
    customer: THERMAL_CUSTOMERS[month % THERMAL_CUSTOMERS.length],
    shipped: month < 10,
  };
}

export function sampleLabThermal(): Lab {
  const hold = {
    lower: 121,
    upper: 124,
    U: 0.25,
    decisionRule: { kind: "simple" },
  } as const;
  const probe = (
    id: string,
    instrumentId: string,
    when: string,
    asFound: number,
  ) =>
    calibration(id, instrumentId, when, "REF-PRT", {
      link: "offset",
      point: 121,
      asFound,
      asLeftU: 0.1,
    });
  return {
    instruments: [
      { id: "REF-PRT", kind: "instrument", unit: "°C", resolution: 0.001 },
      { id: "TP-AC1", kind: "instrument", unit: "°C", resolution: 0.01 },
      { id: "TP-AC2", kind: "instrument", unit: "°C", resolution: 0.01 },
    ],
    calibrations: [
      calibration("CAL-PRT-2026", "REF-PRT", at(1, 14), undefined, {
        link: "offset",
        asFound: 0.012,
        asFoundU: 0.03,
        adjusted: false,
        asLeft: undefined,
        asLeftU: undefined,
      }),
      probe("CAL-TPAC1-DEC", "TP-AC1", "2025-12-09T09:00:00.000Z", 0.06),
      probe("CAL-TPAC1-JUN", "TP-AC1", at(6, 10), -0.04),
      // Commissioning of a replacement probe: no prior state of use.
      probe("CAL-TPAC2-AUG", "TP-AC2", at(8, 12), 0.18),
    ],
    checks: (
      [
        ["APR", at(4, 8), 0.004],
        ["JUL", at(7, 8), 0.006],
      ] as const
    ).map(([month, when, value]) => ({
      id: `ICE-PRT-${month}`,
      instrumentId: "REF-PRT",
      at: when,
      value,
      U: 0.01,
      k: 2,
      lower: -0.02,
      upper: 0.02,
    })),
    measurements: [
      ...rows(
        "AC1",
        "TP-AC1",
        at(6, 11),
        7,
        THERMAL_AC1,
        hold,
        sterilisedBatch,
      ),
      ...rows(
        "AC2",
        "TP-AC2",
        at(8, 13),
        7,
        THERMAL_AC2,
        hold,
        sterilisedBatch,
      ),
    ],
  };
}
