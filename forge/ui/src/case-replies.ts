import type { Contract, Decoder } from "./platform-reply.ts";
import {
  array, boolean, calibration, check, count, decisionRule, either, instrument, lab,
  literal, lot, measurementResult, model, models, nonblank, number, observation,
  optional, optString, report, reportSummary, shape, string, strings, type Checked,
} from "./reply-shapes.ts";

const caseSummary = { caseId: string, title: string, source: literal("imported") };
const reading = { instrumentId: string, at: string, lot: string, unit: string };
const caseSide = shape({
  ...reading, paths: array(strings), reading: number, customer: optString, shipped: boolean,
  bias: string, corrected: string, uncertainty: string, coverage: string, limits: string,
  rule: string, verdict: string, overall: string,
});
const caseFields = {
  ...caseSummary, digest: nonblank, policy: model,
  existingCase: optional(literal("same-source", "different-source")),
  comparison: optional(shape({
    calibrationId: string, savedFailures: strings, proposedFailures: strings,
    savedCustomers: reportSummary.customers, proposedCustomers: reportSummary.customers,
    measurements: array(shape({ id: string, saved: optional(caseSide), proposed: optional(caseSide) })),
  })),
  counts: shape({ instruments: count, calibrations: count, lots: count, measurements: count, evidence: count }),
  instruments: array(instrument), calibrations: array(calibration), lots: array(lot),
  measurements: array(shape({ ...reading, id: string, value: number })),
  evidence: array(shape({
    id: string, instrumentId: string, at: string, kind: literal("maintenance", "deviation"),
    reference: string, summary: string,
  })),
  lookBacks: array(shape({ ...reportSummary, calibrationId: string })),
};
const caseView = shape({
  ...caseFields, revision: nonblank, lab,
  report: optional(report), calibrationId: optString,
  reviews: optional(array(shape({
    revision: string, calibrationId: string, reportHash: string,
    state: literal("pending", "current", "stale"), hasIssue: boolean, jiraStalePending: boolean,
    canConfirm: optional(literal(true)), canResend: optional(literal(true)),
    retained: optional(literal(true)),
  }))),
});
const caseReply: Decoder<Checked<typeof caseView>> = (value, payload): value is Checked<typeof caseView> =>
  caseView(value) &&
  (payload?.caseId === undefined || value.caseId === payload.caseId) &&
  (value.report === undefined) === (value.calibrationId === undefined);

const comparisonRows = array(shape({
  kind: literal("outcome", "approval", "identity"), label: string,
  saved: string, proposed: string, changed: boolean,
}));
const readingValue = shape({ value: number, at: string });
const sideResult = optional(shape({ result: measurementResult, flagged: boolean }));
const changes = array(shape({
  id: string, instrumentId: string, lot: string,
  recorded: shape({ unit: string, lower: number, upper: number, U: number, k: number, decisionRule }),
  original: optional(readingValue), corrected: readingValue,
  results: array(shape({ failureId: string, saved: sideResult, proposed: sideResult })),
}));
const savedAndProposed = shape({ saved: strings, proposed: strings });
const failureComparison = either(
  shape({ failureId: string, error: string }),
  shape({
    failureId: string, rows: comparisonRows, consequence: boolean, renewal: boolean,
    unchanged: count, alsoChanged: strings, comparator: optional(measurementResult),
    comparatorProposed: optional(measurementResult), savedHash: string, proposedHash: string,
    customers: savedAndProposed, review: optional(savedAndProposed),
  }),
);
const settlements = shape({ conforms: count, fails: count, remaining: count });

export const auxiliaryReplies = {
  listCases: shape({
    cases: array(shape(caseSummary)), nextCursor: optional(shape({ caseId: string, caseKey: string })),
  }),
  previewCase: shape(caseFields),
  importCase: caseReply,
  openCase: caseReply,
  previewCaseAmendment: caseReply,
  amendCaseMeasurements: caseReply,
  createCaseReview: caseReply,
  checkCaseReview: caseReply,
  resendCaseReview: caseReply,
  openCaseReview: nonblank,
  syncStaleCaseReview: caseReply,
  previewAmendment: shape({
    revision: nonblank, policy: model, changed: changes, exchanged: optional(changes), identical: count,
    failures: array(failureComparison), unmatchedApprovals: comparisonRows,
  }),
  whatIf: shape({
    saved: literal(false), report,
    ranking: array(shape({
      check, overall: settlements, models: models(settlements), reviewed: settlements,
      checkStability: optional(literal("since-calibration")), stableChecks: strings,
    })),
  }),
  onsetCandidates: shape({
    onsetCandidates: array(shape({
      issueKey: string, date: string, summary: string, fingerprint: optString,
      dateSource: literal("asfound-event", "due date", "created"),
      source: literal("jira-link", "teamwork-graph"),
      graphSource: optional(literal("linked", "same-parent", "two-hops")),
    })),
    checkProposals: array(shape({
      issueId: string, issueKey: string, hash: string, accepted: boolean,
      proposal: shape({ ...observation, referenceId: string, source: string }),
    })),
    graphSkipped: optional(count),
  }),
  acceptCheckProposal: shape({ report, revision: nonblank }),
} satisfies Contract;
