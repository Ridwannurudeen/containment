import {
  lookBack,
  type Calibration,
  type Lab,
  type Model,
} from "../../shared/engine.ts";

export function reportForCalibration(
  lab: Lab,
  calibration: Calibration,
  policy: Model,
) {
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
      dateSource: "Jira calibration property",
    },
    policy,
    calibration,
  );
}
