import { APP_ERROR_CODE, appError } from "./app-error.ts";
import { type Overall } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "./core.ts";
import { sampleRecords } from "./service.ts";

type Verdict = "conform" | "fail" | "indeterminate";
/** One row of docs/validation/v3-reference.csv: id, saved Step verdict, Step-corrected value and Bounded range (mg). */
export type ReferenceRow =
  | readonly [id: string, verdict: "out of scope"]
  | readonly [id: string, verdict: Verdict, stepCorrected: number, boundedLow: number, boundedHigh: number];

/**
 * The frozen mass-v3 reference workbook, produced by the separate plain-Node
 * calculator in docs/validation/reference. forge/test/reference-check.test.ts
 * keeps this copy identical to the published CSV.
 */
export const MASS_V3_REFERENCE: readonly ReferenceRow[] = [
  ["GP-BAL01-PRE-01", "out of scope"],
  ["GP-BAL01-PRE-02", "out of scope"],
  ["GP-BAL01-PRE-03", "out of scope"],
  ["GP-BAL01-PRE-04", "out of scope"],
  ["GP-BAL01-PRE-05", "out of scope"],
  ["GP-BAL01-PRE-06", "out of scope"],
  ["GP-BAL02-01", "conform", 100014.060008400, 100014.040005600, 100014.060008400],
  ["GP-BAL02-02", "conform", 99978.059986800, 99978.039991200, 99978.059986800],
  ["GP-BAL02-03", "conform", 100035.060021000, 100035.040014000, 100035.060021000],
  ["GP-BAL02-04", "conform", 99992.059995200, 99992.039996800, 99992.059995200],
  ["GP-BAL02-05", "conform", 100041.060024600, 100041.040016400, 100041.060024600],
  ["GP-BAL02-06", "conform", 99970.059982000, 99970.039988000, 99970.059982000],
  ["GP-BAL02-07", "conform", 100005.060003000, 100005.040002000, 100005.060003000],
  ["GP-BAL02-08", "conform", 100026.060015600, 100026.040010400, 100026.060015600],
  ["GP-BAL02-09", "conform", 99983.059989800, 99983.039993200, 99983.059989800],
  ["GP-BAL02-10", "conform", 100009.060005400, 100009.040003600, 100009.060005400],
  ["GP-BAL02-11", "conform", 99956.059973600, 99956.039982400, 99956.059973600],
  ["GP-BAL02-12", "conform", 100031.060018600, 100031.040012400, 100031.060018600],
  ["GP-BAL02-13", "conform", 99997.059998200, 99997.039998800, 99997.059998200],
  ["GP-BAL02-14", "conform", 100048.060028800, 100048.040019200, 100048.060028800],
  ["GP-BAL02-15", "conform", 99979.059987400, 99979.039991600, 99979.059987400],
  ["GP-BAL02-16", "conform", 100012.060007200, 100012.040004800, 100012.060007200],
  ["GP-BAL02-17", "conform", 100037.060022200, 100037.040014800, 100037.060022200],
  ["GP-BAL02-18", "conform", 99991.059994600, 99991.039996400, 99991.059994600],
  ["GP-BAL02-19", "conform", 100022.060013200, 100022.040008800, 100022.060013200],
  ["GP-BAL01-01", "conform", 100065.988800000, 99986.049993000, 100065.988800000],
  ["GP-BAL01-02", "conform", 100089.007200000, 100009.050004500, 100089.007200000],
  ["GP-BAL01-03", "fail", 100114.027200000, 100034.050017000, 100114.027200000],
  ["GP-BAL01-04", "conform", 100052.978400000, 99973.049986500, 100052.978400000],
  ["GP-BAL01-05", "conform", 100085.004000000, 100005.050002500, 100085.004000000],
  ["GP-BAL01-06", "conform", 100098.014400000, 100018.050009000, 100098.014400000],
  ["GP-BAL01-07", "conform", 100038.967200000, 99959.049979500, 100038.967200000],
  ["GP-BAL01-08", "fail", 100107.021600000, 100027.050013500, 100107.021600000],
  ["GP-BAL01-09", "conform", 100082.001600000, 100002.050001000, 100082.001600000],
  ["GP-BAL01-10", "conform", 100070.992800000, 99991.049995500, 100070.992800000],
  ["GP-BAL01-11", "fail", 100126.036800000, 100046.050023000, 100126.036800000],
  ["GP-BAL01-12", "conform", 100093.010400000, 100013.050006500, 100093.010400000],
  ["GP-BAL01-13", "conform", 100046.973600000, 99967.049983500, 100046.973600000],
  ["GP-BAL01-14", "indeterminate", 100100.016000000, 100020.050010000, 100100.016000000],
  ["GP-BAL01-15", "conform", 100087.005600000, 100007.050003500, 100087.005600000],
  ["GP-BAL01-16", "conform", 100061.985600000, 99982.049991000, 100061.985600000],
  ["GP-BAL01-17", "conform", 100091.008800000, 100011.050005500, 100091.008800000],
  ["GP-BAL01-18", "fail", 100109.023200000, 100029.050014500, 100109.023200000],
  ["GP-BAL01-19", "conform", 100073.995200000, 99994.049997000, 100073.995200000],
  ["GP-BAL01-20", "conform", 100095.012000000, 100015.050007500, 100095.012000000],
  ["GP-BAL01-21", "conform", 100057.982400000, 99978.049989000, 100057.982400000],
  ["GP-BAL01-22", "conform", 100083.002400000, 100003.050001500, 100083.002400000],
  ["GP-BAL01-23", "conform", 100096.012800000, 100016.050008000, 100096.012800000],
  ["GP-BAL03-01", "conform", 100092.009600000, 100012.050006000, 100092.009600000],
  ["GP-BAL03-02", "conform", 100060.984800000, 99981.049990500, 100060.984800000],
  ["GP-BAL03-03", "fail", 100135.044000000, 100055.050027500, 100135.044000000],
  ["GP-BAL03-04", "conform", 100084.003200000, 100004.050002000, 100084.003200000],
  ["GP-BAL03-05", "fail", 100108.022400000, 100028.050014000, 100108.022400000],
  ["GP-BAL03-06", "conform", 100043.971200000, 99964.049982000, 100043.971200000],
  ["GP-BAL03-07", "conform", 100089.007200000, 100009.050004500, 100089.007200000],
  ["GP-BAL03-08", "fail", 100142.049600000, 100062.050031000, 100142.049600000],
  ["GP-BAL03-09", "conform", 100068.991200000, 99989.049994500, 100068.991200000],
  ["GP-BAL03-10", "conform", 100097.013600000, 100017.050008500, 100097.013600000],
  ["GP-BAL03-11", "conform", 100075.996800000, 99996.049998000, 100075.996800000],
  ["GP-BAL03-12", "indeterminate", 100100.016000000, 100020.050010000, 100100.016000000],
  ["GP-DOSE01-01", "indeterminate", 50046.004800000, 50006.025003000, 50046.004800000],
  ["GP-DOSE01-02", "conform", 50027.990400000, 49988.024994000, 50027.990400000],
  ["GP-DOSE01-03", "fail", 50071.024800000, 50031.025015500, 50071.024800000],
  ["GP-DOSE01-04", "indeterminate", 50043.002400000, 50003.025001500, 50043.002400000],
  ["GP-DOSE01-05", "conform", 50019.984000000, 49980.024990000, 50019.984000000],
  ["GP-DOSE01-06", "indeterminate", 50054.011200000, 50014.025007000, 50054.011200000],
  ["GP-DOSE01-07", "indeterminate", 50062.017600000, 50022.025011000, 50062.017600000],
  ["GP-DOSE01-08", "conform", 50032.994400000, 49993.024996500, 50032.994400000],
  ["GP-DOSE01-09", "indeterminate", 50049.007200000, 50009.025004500, 50049.007200000],
  ["GP-DOSE01-10", "conform", 50024.988000000, 49985.024992500, 50024.988000000],
  ["GP-DOSE01-11", "indeterminate", 50041.000800000, 50001.025000500, 50041.000800000],
];

const VERDICTS: Record<Overall, string> = {
  "still conforms": "conform",
  "now fails": "fail",
  indeterminate: "indeterminate",
  "not made worse": "not made worse",
  "not accepted at release": "not accepted at release",
};
/** The CSV prints values to nine decimal places. */
const TOLERANCE = 1e-8;

export interface ReferenceAgreement {
  matched: number;
  total: number;
  mismatches: string[];
}

/**
 * Recomputes the fictional mass-v3 look-back with this build's engine and
 * counts the reference rows it reproduces: the same scope and verdict and, in
 * scope, the same Step-corrected value and Bounded range.
 */
export function referenceAgreement(
  reference: readonly ReferenceRow[] = MASS_V3_REFERENCE,
): ReferenceAgreement {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const failure = sampleRecords(sample).find(
    (record) => record.data.id === sample.failureId,
  );
  if (failure?.kind !== "calibration")
    throw appError(APP_ERROR_CODE, "The mass-v3 sample has no failed calibration.");
  const report = reportForCalibration(lab, failure.data, "step");
  const results = new Map(report.results.map((row) => [row.measurementId, row]));
  const mismatches: string[] = [];
  let matched = 0;
  for (const row of reference) {
    const [id, verdict] = row;
    const actual = results.get(id);
    results.delete(id);
    const ok =
      row.length === 2
        ? !actual && lab.measurements.some((entry) => entry.id === id)
        : Boolean(actual) &&
          VERDICTS[actual!.overall] === verdict &&
          [
            [actual!.models.step.corrected[0], row[2]],
            [actual!.models.step.corrected[1], row[2]],
            [actual!.models.bounded.corrected[0], row[3]],
            [actual!.models.bounded.corrected[1], row[4]],
          ].every(([observed, expected]) => Math.abs(observed - expected) <= TOLERANCE);
    if (ok) matched++;
    else mismatches.push(id);
  }
  // A result the reference does not list is a disagreement too.
  mismatches.push(...results.keys());
  return {
    matched,
    total: reference.length,
    mismatches,
  };
}