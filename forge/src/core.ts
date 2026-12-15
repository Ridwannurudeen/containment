import {
  lookBack,
  type Calibration,
  type Lab,
  type LookBackOptions,
  type Model,
} from "../../shared/engine.ts";
import type { AcceptedCheck } from "./records.ts";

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
  return lookBack(
    {
      ...lab,
      calibrations: lab.calibrations.filter((row) => row.id !== calibration.id),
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
    calibration,
    {
      ...(storedStability
        ? { checkStability: "since-calibration" as const }
        : {}),
      ...options,
    },
    context.consume,
  );
}
