import type { Contract, Decoder } from "./platform-reply.ts";
import {
  array, boolean, count, counts, either, empty, hash, idName, literal, message,
  mode, model, nonblank, nullable, optional, optBoolean, optString, pair,
  report, settings, shape, string, strings, uuid, type Checked,
} from "./reply-shapes.ts";

const sample = shape({
  id: optString, count, ready: boolean, creating: optBoolean, resetting: optBoolean,
  resetRequired: optBoolean, optionalSetup: optBoolean, operation: optional(uuid),
  generation: optional(either(uuid, hash)), resetOperation: optional(uuid),
});
const freshProject = shape({
  id: (value: unknown): value is string => string(value) && /^[1-9]\d{0,19}$/.test(value),
  key: (value: unknown): value is string => string(value) && /^[A-Z][A-Z0-9]{1,9}$/.test(value),
  name: nonblank,
});
const bootstrap = shape({
  settings: nullable(settings), settingsVersion: nullable(string), recordsMode: mode,
  projects: array(shape({ id: string, key: string, name: string })),
  recoveredProject: optional(freshProject),
  linkTypes: array(idName), samples: array(idName), defaultSample: string, sample,
  failure: nullable(shape({ id: string, key: optString })),
  lotCustomerConflicts: optional(array(shape({
    issueId: string, issueKey: optString, lotId: string,
  }))),
});
export type Bootstrap = Checked<typeof bootstrap>;

const check = shape({ name: string, ok: boolean, ...message, checked: optBoolean });
const selfTest = shape({
  ok: boolean, sampleReady: boolean, checks: array(check),
  reference: check, optional: array(check),
});
const progress = either(
  shape({ ...message, done: literal(false), operation: uuid }),
  shape({ ...message, done: literal(true), failureIssueKey: optString }),
);
const conflict = nullable(shape({
  jiraCustomer: string, sqlCustomer: string, version: nonblank,
  previous: nullable(shape({ jiraCustomer: string })),
}));
const resolved = shape({ resolved: literal(true) });
const customer: Decoder<Checked<typeof conflict> | Checked<typeof resolved>> =
  (value, payload): value is Checked<typeof conflict> | Checked<typeof resolved> =>
    payload?.use === undefined && payload?.version === undefined ? conflict(value) : resolved(value);

export const adminReplies = {
  bootstrap: (value: unknown): value is Bootstrap => {
    if (!bootstrap(value)) return false;
    const { operation, generation, resetOperation, creating, ready, resetting, resetRequired, optionalSetup } = value.sample;
    return !(ready && (creating || resetting || resetRequired)) &&
      (!optionalSetup || !!(ready && uuid(generation))) &&
      (!resetOperation || (resetting === true && !operation)) &&
      (!operation || !!(value.settings && creating && operation === generation && !resetting && !resetRequired));
  },
  selfTest: (value: unknown): value is Checked<typeof selfTest> =>
    selfTest(value) && value.ok === (value.reference.ok && value.checks.every((row) => row.ok)),
  prepareStorage: empty,
  projectDetails: shape({ issueTypes: array(idName) }),
  createProject: shape({ project: freshProject }),
  preflightWorkflow: shape({ compatible: boolean, ...message }),
  saveSettings: shape(message),
  installReleaseGate: shape({
    ...message, installed: boolean, transitionCount: count, workflowId: optString,
    releaseStatusIds: optional(strings),
    coverage: optional(shape({
      id: string, transitions: array(shape({ id: string, statusId: string })),
    })),
  }),
  verifyReleaseGate: shape({ ...message, verified: boolean }),
  createSample: progress,
  resetSample: progress,
  runLookBack: shape({ counts, policy: model, hash: nonblank }),
  previewInvestigation: shape({
    sample: literal("mass-v3"), measurements: count, unit: string, report,
    correction: shape({ exchange: pair(nonblank), report }),
  }),
  legacyLotCustomer: customer,
} satisfies Contract;
