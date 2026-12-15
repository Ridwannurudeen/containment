import type { Lab } from "../../../shared/engine.ts";
import type { OnsetCalibration } from "../../src/records.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import { CSV_HEADER } from "./csv.ts";

/**
 * The laboratory's corrected export for the fictional mass-v3 sample: the two
 * recorded values it exchanges (docs/numbers.md, "Corrected export").
 */
const MASS_V3_CORRECTIONS: readonly (readonly [id: string, value: number])[] = [
  ["GP-BAL01-03", 100015],
  ["GP-BAL01-20", 100034],
];
const MASS_V3_ONSET_CORRECTIONS: readonly (readonly [id: string, value: number])[] = [
  ["GP-BAL03-03", 99964],
  ["GP-BAL03-06", 100055],
];

/**
 * The corrected export as CSV import text, built from this lab's own rows, or
 * undefined unless the original sample readings and documented onset match.
 */
export function correctedExport(lab: Lab): string | undefined {
  const savedOnset = (lab.calibrations.find(
    (row) => row.id === "CAL-REF100G-NOV-FAILED",
  ) as OnsetCalibration | undefined)?.savedOnset;
  if (savedOnset && savedOnset.date !== "2026-07-14T09:00:00.000Z")
    return undefined;
  const corrections = savedOnset ? MASS_V3_ONSET_CORRECTIONS : MASS_V3_CORRECTIONS;
  const instrument = savedOnset ? "BAL-03" : "BAL-01";
  const original = SAMPLES["mass-v3"].lab();
  const rows = corrections.map(([id, value]) => {
    const row = lab.measurements.find((entry) => entry.id === id);
    const sample = original.measurements.find((entry) => entry.id === id)!;
    return row && row.instrumentId === instrument &&
      row.value === sample.value && row.at === sample.at && row.lot === sample.lot
      ? { ...row, value } : undefined;
  });
  if (rows.some((row) => !row)) return undefined;
  return [
    CSV_HEADER,
    ...rows.map((row) =>
      [row!.id, row!.instrumentId, row!.at, row!.value, row!.lot].join(","),
    ),
  ].join("\n");
}
