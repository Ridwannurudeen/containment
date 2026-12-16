import {
  lookBack,
  type Calibration,
  type Lab,
  type LookBackOptions,
  type LookBackReport,
  type Model,
} from "../../shared/engine.ts";
import type { AcceptedCheck, OnsetCalibration } from "./records.ts";

export function jiraEvidenceText(text: string): string {
  return text.replace(
    /^(?:- )?Onset pinned to \S+: .*$/gm,
    "This assessment uses an approved onset. Open the Look-back with access to its source ticket for details.",
  );
}

export function jiraEvidenceAssumptions(report: LookBackReport): string[] {
  return report.pinnedOnset ? report.assumptions.map(jiraEvidenceText) : report.assumptions;
}

function calculationCalibration(calibration: Calibration): Calibration {
  const { savedOnset: _saved, onsetRevision: _revision, ...input } =
    calibration as OnsetCalibration;
  return input;
}

export function reportForCalibration(
  lab: Lab,
  calibration: Calibration,
  policy: Model,
  options: LookBackOptions = {},
  context: { dateSource?: string; consume?: (work: number) => void } = {},
) {
  const storedStability = lab.checks?.some((check) => {
    const assessment = (check as AcceptedCheck).assessment;
    return (
      assessment?.calibrationId === calibration.id &&
      assessment.checkStability === "since-calibration"
    );
  });
  // A saved onset (approved by a second person) pins the look-back; an
  // explicit option, such as a preview, still wins.
  const savedOnset = (calibration as OnsetCalibration).savedOnset?.date;
  return lookBack(
    {
      ...lab,
      calibrations: lab.calibrations
        .filter((row) => row.id !== calibration.id)
        .map(calculationCalibration),
    },
    {
      instrumentId: calibration.instrumentId,
      at: calibration.at,
      asFound: calibration.asFound,
      asFoundU: calibration.asFoundU,
      k: calibration.k,
      point: calibration.point,
      dateSource: context.dateSource ?? "Jira calibration property",
    },
    policy,
    calculationCalibration(calibration),
    {
      ...(storedStability
        ? { checkStability: "since-calibration" as const }
        : {}),
      ...(savedOnset ? { pinnedOnset: savedOnset } : {}),
      ...options,
    },
    context.consume,
  );
}
