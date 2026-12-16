import type { ExposureSummary, LookBackReport, MeasurementResult } from "./engine.ts";

/** Dated calibration uses along each exposed path, from the failed standard to the reading. */
export function readingCalibrationChains(report: LookBackReport, row: MeasurementResult) {
  type CalibrationUse = ExposureSummary & { from: string };
  const paths = new Map(row.paths.map((path) => [JSON.stringify(path), path]));
  const chains = new Map<string, { path: string[]; links: CalibrationUse[] }>();
  for (const path of paths.values()) {
    function uses(length: number, at: string): CalibrationUse[][] {
      if (length === 1) return [[]];
      return report.exposures.flatMap((entry) =>
        entry.path.length === length &&
        entry.path.every((id, index) => id === path[index]) &&
        entry.from && Date.parse(entry.from) <= Date.parse(at) &&
        (entry.to === null || Date.parse(at) <= Date.parse(entry.to))
          ? uses(length - 1, entry.from).map((links) => [...links, { ...entry, from: entry.from! }])
          : [],
      );
    }
    for (const links of uses(path.length, row.at))
      chains.set(JSON.stringify({ path, links }), { path, links });
  }
  return [...chains.values()];
}

/** Observations selected by the policy arithmetic and the bounded overall assessment. */
export function readingContributingObservations(report: LookBackReport, row: MeasurementResult) {
  const trace = report.readingTraces?.find(({ measurementId }) => measurementId === row.measurementId);
  const observations = new Map([
    ...(trace?.models[report.policy] ?? []),
    ...(trace?.models.bounded ?? []),
  ].map((entry) => [JSON.stringify(entry), entry]));
  return [...observations.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
}
