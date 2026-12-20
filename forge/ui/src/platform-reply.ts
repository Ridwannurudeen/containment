export const PLATFORM_READ_ERROR =
  "Forge did not return a reply. This can happen on the first open after install or an update.";
export const PLATFORM_WRITE_ERROR =
  "Forge did not confirm this action. Refresh to see whether it finished before trying again.";

export class PlatformReplyError extends Error {
  name = "PlatformReplyError";
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): boolean =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");
const checkRow = (value: unknown): boolean =>
  record(value) &&
  typeof value.name === "string" &&
  typeof value.ok === "boolean" &&
  typeof value.message === "string";
const settingsShape = (value: unknown): boolean =>
  record(value) &&
  typeof value.projectId === "string" &&
  typeof value.linkTypeId === "string" &&
  typeof value.policy === "string" &&
  typeof value.writeBack === "string" &&
  (value.issueTypeId === undefined || typeof value.issueTypeId === "string") &&
  (value.releaseStatus === undefined || typeof value.releaseStatus === "string") &&
  (value.approverGroup === undefined || typeof value.approverGroup === "string") &&
  (value.additionalReleaseStatuses === undefined || strings(value.additionalReleaseStatuses)) &&
  (value.refusalStatuses === undefined || strings(value.refusalStatuses));

/** Rejects malformed successful invoke values before any consumer reads them. */
export function validReply(
  name: string,
  value: unknown,
  payload?: Record<string, unknown>,
): boolean {
  if (name === "bootstrap")
    return (
      record(value) &&
      Array.isArray(value.projects) &&
      value.projects.every((entry) =>
        record(entry) &&
        typeof entry.id === "string" &&
        typeof entry.key === "string" &&
        typeof entry.name === "string") &&
      Array.isArray(value.linkTypes) &&
      value.linkTypes.every((entry) =>
        record(entry) &&
        typeof entry.id === "string" &&
        typeof entry.name === "string") &&
      Array.isArray(value.samples) &&
      value.samples.every((entry) =>
        record(entry) &&
        typeof entry.id === "string" &&
        typeof entry.name === "string") &&
      typeof value.defaultSample === "string" &&
      record(value.sample) &&
      typeof value.sample.count === "number" &&
      typeof value.sample.ready === "boolean" &&
      (value.settings === null || settingsShape(value.settings)) &&
      (value.settingsVersion === null || typeof value.settingsVersion === "string") &&
      (value.failure === null || record(value.failure)) &&
      (value.lotCustomerConflicts === undefined ||
        (Array.isArray(value.lotCustomerConflicts) &&
          value.lotCustomerConflicts.every((entry) =>
            record(entry) &&
            typeof entry.lotId === "string" &&
            typeof entry.issueId === "string")))
    );
  if (name === "panelSnapshot" && payload?.evidenceCursor !== undefined)
    return record(value) && Array.isArray(value.evidence);
  if (name === "panelSnapshot" || name === "labSnapshot")
    return (
      record(value) &&
      typeof value.revision === "string" &&
      record(value.lab) &&
      Array.isArray(value.lab.instruments) &&
      Array.isArray(value.lab.calibrations) &&
      Array.isArray(value.lab.measurements) &&
      Array.isArray(value.records) &&
      Array.isArray(value.failures) &&
      (name !== "labSnapshot" || Array.isArray(value.lookBacks))
    );
  if (name === "selfTest")
    return (
      record(value) &&
      Array.isArray(value.checks) &&
      value.checks.every(checkRow) &&
      (value.reference === undefined || checkRow(value.reference)) &&
      (value.optional === undefined ||
        (Array.isArray(value.optional) && value.optional.every(checkRow)))
    );
  if (name === "projectDetails")
    return (
      record(value) &&
      Array.isArray(value.issueTypes) &&
      value.issueTypes.every((entry) =>
        record(entry) &&
        typeof entry.id === "string" &&
        typeof entry.name === "string")
    );
  if (name === "preflightWorkflow")
    return (
      record(value) &&
      typeof value.compatible === "boolean" &&
      typeof value.message === "string"
    );
  if (name === "saveSettings" || name === "installReleaseGate")
    return record(value) && typeof value.message === "string";
  if (name === "verifyReleaseGate")
    return (
      record(value) &&
      typeof value.verified === "boolean" &&
      typeof value.message === "string"
    );
  if (name === "createSample" || name === "resetSample")
    return (
      record(value) &&
      typeof value.done === "boolean" &&
      typeof value.message === "string"
    );
  if (name === "runLookBack")
    return (
      record(value) &&
      record(value.counts) &&
      typeof value.policy === "string" &&
      typeof value.hash === "string"
    );
  if (name === "previewInvestigation")
    return record(value) && record(value.report);
  if (name === "legacyLotCustomer")
    return (
      value === null ||
      (record(value) &&
        (typeof value.version === "string" || value.resolved === true))
    );
  if (name === "listCases")
    return record(value) && Array.isArray(value.cases);
  if (name === "openCaseReview") return typeof value === "string";
  if (name === "storedEvidence")
    return (
      record(value) &&
      (typeof value.computed === "string" ||
        (typeof value.headline === "string" && typeof value.evidence === "string"))
    );
  return record(value);
}
