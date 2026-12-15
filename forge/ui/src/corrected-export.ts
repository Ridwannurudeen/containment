import type { Lab } from "../../../shared/engine.ts";
import { MASS_V3_CORRECTIONS } from "../../../shared/sample-lab.ts";
import { CSV_HEADER } from "./csv.ts";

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
