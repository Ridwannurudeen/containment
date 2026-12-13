import type { Lab } from "../../../shared/engine.ts";
import { CSV_HEADER } from "./csv.ts";

/**
 * The laboratory's corrected export for the fictional mass-v3 sample: the two
 * recorded values it exchanges (docs/numbers.md, "Corrected export").
 */
const MASS_V3_CORRECTIONS: readonly (readonly [id: string, value: number])[] = [
  ["GP-BAL01-03", 100015],
  ["GP-BAL01-20", 100034],
];

/**
 * The corrected export as CSV import text, built from this lab's own rows, or
 * undefined when the lab is not the mass-v3 sample or already holds the
 * corrected values.
 */
export function correctedExport(lab: Lab): string | undefined {
  const rows = MASS_V3_CORRECTIONS.map(([id, value]) => {
    const row = lab.measurements.find((entry) => entry.id === id);
    return row && row.instrumentId === "BAL-01" ? { ...row, value } : undefined;
  });
  if (
    rows.some((row) => !row) ||
    rows.every(
      (row) =>
        lab.measurements.find((entry) => entry.id === row!.id)!.value ===
        row!.value,
    )
  )
    return undefined;
  return [
    CSV_HEADER,
    ...rows.map((row) =>
      [row!.id, row!.instrumentId, row!.at, row!.value, row!.lot].join(","),
    ),
  ].join("\n");
}