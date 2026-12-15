import { massV3Correction, SAMPLES } from "../../../shared/sample-lab.js";
import { CSV_HEADER } from "./csv.js";
/**
 * The corrected export as CSV import text, built from this lab's own rows, or
 * undefined unless the original sample readings and documented onset match.
 */
export function correctedExport(lab) {
    const savedOnset = lab.calibrations.find((row) => row.id === "CAL-REF100G-NOV-FAILED")?.savedOnset;
    const corrections = massV3Correction(savedOnset?.date);
    if (!corrections)
        return undefined;
    const original = SAMPLES["mass-v3"].lab();
    const rows = corrections.map(([id, value]) => {
        const row = lab.measurements.find((entry) => entry.id === id);
        const sample = original.measurements.find((entry) => entry.id === id);
        return row && row.instrumentId === sample.instrumentId &&
            row.value === sample.value && row.at === sample.at && row.lot === sample.lot
            ? { ...row, value } : undefined;
    });
    if (rows.some((row) => !row))
        return undefined;
    return [
        CSV_HEADER,
        ...rows.map((row) => [row.id, row.instrumentId, row.at, row.value, row.lot].join(",")),
    ].join("\n");
}
