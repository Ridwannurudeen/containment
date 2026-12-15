import { lookBack, } from "../../shared/engine.js";
export function jiraEvidenceText(text) {
    return text.replace(/^(?:- )?Onset pinned to \S+: .*$/gm, "This assessment uses an approved onset. Open the Look-back with access to its source ticket for details.");
}
export function jiraEvidenceAssumptions(report) {
    return report.pinnedOnset ? report.assumptions.map(jiraEvidenceText) : report.assumptions;
}
export function reportForCalibration(lab, calibration, policy, options = {}, context = {}) {
    const storedStability = lab.checks?.some((check) => {
        const assessment = check.assessment;
        return (assessment?.calibrationId === calibration.id &&
            assessment.checkStability === "since-calibration");
    });
    // A saved onset (approved by a second person) pins the look-back; an
    // explicit option, such as a preview, still wins.
    const savedOnset = calibration.savedOnset?.date;
    return lookBack({
        ...lab,
        calibrations: lab.calibrations.filter((row) => row.id !== calibration.id),
    }, {
        instrumentId: calibration.instrumentId,
        at: calibration.at,
        asFound: calibration.asFound,
        asFoundU: calibration.asFoundU,
        k: calibration.k,
        point: calibration.point,
        dateSource: context.dateSource ?? "Jira calibration property",
    }, policy, calibration, {
        ...(storedStability
            ? { checkStability: "since-calibration" }
            : {}),
        ...(savedOnset ? { pinnedOnset: savedOnset } : {}),
        ...options,
    }, context.consume);
}
//# sourceMappingURL=core.js.map
