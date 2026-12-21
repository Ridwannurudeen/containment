import { auxiliaryReplies } from "./case-replies.ts";
import { canonical } from "./impact-record.ts";
import { lotReceipt, type Contract, type Decoder } from "./platform-reply.ts";
import {
  array, boolean, calibration, count, counts, either, empty, instrument, issue, lab,
  literal, lot, measurementResult, model, models, nonblank, nullable, number, optional,
  optBoolean, optNumber, optString, report, reportSummary, settings, shape, string,
  strings, type Checked,
} from "./reply-shapes.ts";

const recordFields = { version: literal(1), sample: literal(true) };
const labRecord = either(
  shape({ ...recordFields, kind: literal("instrument"), data: instrument }),
  either(
    shape({ ...recordFields, kind: literal("calibration"), data: calibration }),
    shape({ ...recordFields, kind: literal("lot"), data: lot }),
  ),
);
const snapshot = {
  lab, settings, revision: string,
  records: array(shape({ record: labRecord, ready: boolean, issueId: optString, issueKey: optString })),
  failures: array(shape({ ...issue, id: string })),
  guardBandRepairs: optional(array(shape({ lotId: string, instrumentId: string }))),
  unavailableOnsetIds: optional(strings), onsetReapprovalIds: optional(strings),
};
const labView = shape({
  ...snapshot, revision: nonblank,
  lookBacks: array(either(shape({ failureId: string, report }), shape({ failureId: string, error: string }))),
});
const savedRecord: Decoder<Checked<typeof labView>> = (value, payload): value is Checked<typeof labView> =>
  labView(value) && value.records.some(({ ready, record }) =>
    (ready || value.revision !== payload?.revision) && canonical(record) === canonical(payload?.record));
const measurementPending = shape({ measurementSave: literal("reconciling") });
const evidenceText = { headline: string, evidence: string };
const evidencePage = {
  evidence: array(shape({
    hash: string, computed: optString, computedShortened: optional(shape({ characters: count })),
    confirmers: strings,
    inputs: array(shape({
      ...evidenceText, shortened: optional(shape({ receipt: string, characters: count, headlineCharacters: optional(count) })),
    })),
  })),
  evidenceCursor: optString,
};
const page = shape(evidencePage);
const identity = shape({ calibrationIssueId: string, hash: string, revision: string });
const evidenceChange = { original: identity, superseding: identity };
const lotIdentity = { lotId: nonblank };
const heldLot = { ...lotIdentity, held: boolean };
const heldReceipt = { ...lotIdentity, held: literal(true), released: optional(literal(false)), hash: optString };
function evidenceReceipt<T extends { lotId: string; hash?: string }>(check: (value: unknown) => value is T): Decoder<T> {
  const receipt = lotReceipt(check);
  return (value, payload): value is T =>
    receipt(value, payload) && (value.hash === undefined || value.hash === payload?.hash);
}
const notice = { issueKey: string, customer: string };
const lotHold = shape({
  ...heldLot, approved: boolean, maySign: boolean,
  gate: optional(literal("clear", "no-hold", "awaiting-approval", "approved", "stale", "repair")),
  reason: optString, fictionalHolder: optBoolean, released: optBoolean,
  evidenceStale: optional(literal(true)), priorApproval: optional(literal(true)),
  markerMismatch: optional(literal(true)),
  hash: optString, generation: optString, noticeIssueId: optString, noticeIssueKey: optString,
  noticeUnresolved: optional(literal("interrupted", "unknown")),
  obsoleteNotice: optional(shape({
    ...issue, issueKey: string, mayWithdraw: boolean, withdrawalReason: optString,
    resumeRevision: optString,
  })),
  withdrawals: optional(array(shape({ ...notice, issueId: string, ...evidenceChange }))),
});
const proposal = shape({
  generation: string, date: string, issueKey: string, summary: string, rationale: optString,
  restore: optional(literal(true)), fictionalProposer: boolean, proposedByYou: boolean,
  maySign: boolean, reason: optString,
  effect: shape({
    reviewBefore: nullable(count), reviewAfter: count,
    customersBefore: strings, customersAfter: strings, heldBefore: strings, heldAfter: strings,
  }),
});
const pending = optional(literal(true));
const onset = shape({ pending, proposal: optional(proposal) });
const correctionSide = shape({
  hash: string, revision: string, counts, needingReview: count, customers: reportSummary.customers,
  held: strings, lots: array(shape({ lot: string, flagged: count, verdict: string })),
});
const actor = literal("fictional", "erased", "account");
const correction = shape({
  id: string, recordedAt: string, calibrationId: string, calibrationIssueId: string, policy: model,
  changes: array(shape({ id: string, lot: string, unit: string, before: optNumber, after: number })),
  before: correctionSide, after: correctionSide,
  staleApprovals: array(shape({
    ...lotIdentity, calibrationId: string, generation: string, holder: actor, approver: actor,
    approvedAt: optString, fictionalHolder: optional(literal(true)),
    approvedHash: string, approvedRevision: string,
  })),
  notices: shape({
    drafted: array(shape({ ...lotIdentity, ...notice })),
    withdrawn: array(shape({ ...lotIdentity, ...notice, ...evidenceChange })),
  }),
});
const approval = literal("none", "awaiting", "current", "stale", "repair", "resume-approval", "approval-interrupted");
const panel = shape({
  ...snapshot, ...evidencePage, calibrationId: optString,
  report: nullable(report), reports: nullable(models(report)),
  onsetRecovery: optional(literal(true)), onsetNeedsReapproval: optional(literal(true)),
  lots: array(shape({ id: string, issueId: optString, issueKey: optString })),
  lotContext: optional(shape({
    ...heldLot, status: string, statusId: optString,
    approval, holdRenewalAvailable: boolean, fictionalHolder: boolean, changes: strings,
    releaseBlocked: optBoolean, blocked: optString, revision: optString,
    sources: array(shape({
      ...issue, issueKey: string, calibrationId: string, readings: array(measurementResult),
      heldSource: boolean, approvedSource: boolean, onsetNeedsReapproval: optional(literal(true)),
      heroCorrectionApplied: optional(literal(true)), heroNoticeResolved: optional(literal(true)),
      priorApproval: optional(literal(true)), markerMismatch: optional(literal(true)),
      approval: optional(approval), readingsUnavailable: optBoolean, hash: optString,
      clearable: optional(literal(true)), maySign: optBoolean, signReason: optString,
      instruments: optional(array(instrument)),
    })),
  })),
  protection: optional(shape({
    coverageId: string, releaseStatus: string, transitionId: string,
    transition: string, status: string, checkedAt: string,
  })),
  containment: optional(shape({
    holds: array(lotHold), historicalNoticeLots: optional(strings),
    onset: optional(onset), corrections: optional(array(correction)), correctionsTruncated: optional(count),
  })),
});
type PanelReply = Checked<typeof panel> | Checked<typeof page>;
const panelReply: Decoder<PanelReply> = (value, payload): value is PanelReply =>
  payload?.evidenceCursor === undefined ? panel(value) : page(value);

export const labReplies = {
  ...auxiliaryReplies,
  prepareStorage: empty,
  labSnapshot: labView,
  panelSnapshot: panelReply,
  storedEvidence: (value: unknown, payload: Record<string, unknown> | undefined):
    value is Checked<typeof computed> | Checked<typeof storedInput> =>
    payload?.receipt === undefined ? computed(value) : storedInput(value),
  saveRecord: savedRecord,
  saveMeasurements: either(measurementPending, labView),
  holdLot: evidenceReceipt(shape({ ...heldReceipt, approved: boolean, gate: optional(literal("awaiting-approval", "approved")) })),
  signRelease: evidenceReceipt(shape({ ...heldReceipt, approved: literal(true), gate: optional(literal("approved")) })),
  draftNotice: lotReceipt((value): value is Checked<typeof lotHold> =>
    lotHold(value) && nonblank(value.noticeIssueId) && nonblank(value.noticeIssueKey)),
  recoverNotice: lotReceipt(shape(lotIdentity)),
  withdrawNotice: lotReceipt(shape(lotIdentity)),
  clearStaleHold: lotReceipt(shape(heldLot)),
  proposeOnset: either(empty, shape({ pending, proposal })),
  approveOnset: either(empty, shape({ pending: literal(true) })),
} satisfies Contract;

const computed = shape({ computed: string });
const storedInput = shape(evidenceText);
