// Fictional mass-v3 inputs transcribed from shared/sample-lab.ts and docs/numbers.md.
// All masses and expanded uncertainties are in mg. Dates are at 09:00 UTC.
const at = (date) => `${date}T09:00:00.000Z`;

export const lots = [
  { lot: "GP-26Q1", customer: "Fictional Customer A", shipped: true },
  { lot: "GP-26Q2", customer: "Fictional Customer B", shipped: true },
  { lot: "GP-26Q3", customer: "Fictional Customer C", shipped: true },
  { lot: "GP-26Q4", customer: "Fictional Customer A", shipped: false },
];

export const failure = {
  id: "CAL-REF100G-NOV-FAILED",
  instrument: "REF-100G",
  at: at("2026-11-18"),
  deviation: 80,
  U: 0.1,
  k: 2,
};

export const onset = { id: "EV-0714-TAG", at: at("2026-07-14") };
export const amendment = ["GP-BAL01-03", "GP-BAL01-20"];
// After the onset is saved: two BAL-03 weighings, both after 14 July (lots Q3 and Q4).
export const onsetAmendment = ["GP-BAL03-03", "GP-BAL03-06"];

export const standardNominals = { "REF-B": 100_000, "REF-100G": 100_000 };

// For each standard, the certificate followed by its interim observations.
export const observations = {
  "REF-B": [["CAL-REFB-2026", "2026-01-12", 0.03, 0.1]],
  "REF-100G": [
    ["CAL-REF100G-2025", "2025-11-17", 0.05, 0.1],
    ["CHECK-REF-DEC", "2025-12-15", 0.03, 0.15],
    ["CHECK-REF-JAN", "2026-01-26", 0.05, 0.15],
    ["CHECK-REF-FEB", "2026-02-23", 0.04, 0.15],
    ["CHECK-REF-MAR", "2026-03-23", 0.06, 0.15],
    ["CHECK-REF-APR", "2026-04-20", 0.05, 0.15],
  ],
};

// All five links are relative adjustments with as-left error zero and k = 2.
export const adjustments = [
  ["CAL-BAL01-JAN", "BAL-01", "2026-01-19", "REF-B", 100_000, 0.05],
  ["CAL-BAL02-MAR", "BAL-02", "2026-03-02", "REF-100G", 100_000, 0.05],
  ["CAL-BAL01-0608", "BAL-01", "2026-06-08", "REF-100G", 100_000, 0.05],
  ["CAL-BAL03-AUG", "BAL-03", "2026-08-31", "REF-100G", 100_000, 0.05],
  ["CAL-DOSE01-SEP", "DOSE-01", "2026-09-02", "BAL-03", 50_000, 1],
].map(([id, instrument, date, standard, point, U]) => ({
  id, instrument, at: at(date), standard, point, U, k: 2,
}));

const series = [
  ["GP-BAL01-PRE", "BAL-01", "2026-01-20", 7, [-12, 7, 18, -25, 3, -6]],
  ["GP-BAL02", "BAL-02", "2026-03-03", 14, [
    14, -22, 35, -8, 41, -30, 5, 26, -17, 9, -44, 31, -3, 48, -21, 12, 37, -9, 22,
  ]],
  ["GP-BAL01", "BAL-01", "2026-06-11", 7, [
    -14, 9, 34, -27, 5, 18, -41, 27, 2, -9, 46, 13, -33, 20, 7, -18, 11, 29, -6,
    15, -22, 3, 16,
  ]],
  ["GP-BAL03", "BAL-03", "2026-09-01", 7, [12, -19, 55, 4, 28, -36, 9, 62, -11, 17, -4, 20]],
  ["GP-DOSE01", "DOSE-01", "2026-09-03", 7, [6, -12, 31, 3, -20, 14, 22, -7, 9, -15, 1]],
];

export const measurements = series.flatMap(([prefix, instrument, start, days, offsets]) => {
  const specification = instrument === "DOSE-01"
    ? { nominal: 50_000, lower: 49_950, upper: 50_050, U: 15, guard: 15 }
    : { nominal: 100_000, lower: 99_900, upper: 100_100, U: 0.2, guard: 0.2 };
  return offsets.map((offset, index) => {
    const time = new Date(Date.parse(at(start)) + index * days * 86_400_000);
    const quarter = Math.floor(time.getUTCMonth() / 3);
    return {
      id: `${prefix}-${String(index + 1).padStart(2, "0")}`,
      instrument,
      at: time.toISOString(),
      value: specification.nominal + offset,
      ...lots[quarter],
      ...specification,
      k: 2,
    };
  });
});
