import { APP_ERROR_CODE, appError } from "./app-error.ts";
import { createHash } from "node:crypto";
import {
  canonical,
  flagged,
  type Calibration,
  type Lab,
  type LookBackReport,
  type Model,
} from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import {
  type CaseReview,
  evaluateImportedCase,
  extractCaseReviewRef,
  parseCase,
} from "./case-import.ts";
import {
  calculationUpgradeReason,
  changedEvidence,
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
  flaggedLots,
  holdApprovalRecorded,
  HELD_LABEL,
  holdForSource,
  holdMarkerMatches,
  matchesFixtureCalibration,
  matchesFixtureEvidence,
  matchesHoldEvidence,
  matchesLotIssue,
  type ContainmentRecord,
} from "./containment.ts";
import { reportForCalibration } from "./core.ts";
import { StoragePendingError, type Database } from "./database.ts";
import {
  CASE_REVIEW_STALE_LABEL,
  JiraError,
  SAMPLE_LABEL,
  type Jira,
  type JiraIssue,
} from "./jira.ts";
import {
  authorizeLabRead,
  EvidenceUnavailable,
  pooled,
  readEvidenceIssue,
  requireEvidenceBrowse,
} from "./read-auth.ts";
import {
  isReleaseStatus,
  LEGACY_RELEASE_STATUS,
  ONSET_REAPPROVAL,
  parseRecordId,
  parseWhatIf,
  type OnsetCalibration,
  type SiteSettings,
} from "./records.ts";
import { GUARD_BAND_REPAIR, type LabService, type LabSnapshot } from "./service.ts";

export type AgentTool =
  | "check_fit_for_use"
  | "run_lookback"
  | "list_suspect_results"
  | "explain_verdict"
  | "list_open_investigations";

export interface ActionDependencies {
  db: Pick<
    Database,
    | "getSettings"
    | "listRecords"
    | "getContainment"
    | "getImportedCase"
    | "listImportedCases"
  >;
  user: Pick<Jira, "issue" | "requirePermission">;
  service: Pick<LabService, "readSnapshot">;
  now(): string;
}

const evidenceNote = "computed evidence; disposition by a qualified person";
const calibrationReview =
  "open the Look-back panel on the failed Calibration in Jira to explore or propose an onset change.";
const nativeReviewRoute =
  `${calibrationReview} For Hold, Repair hold or Approve release, open the Look-back panel on the failed Calibration or the Containment panel on the lot (marked Lot); for Clear stale hold, open the Containment panel on the lot (marked Lot) only.`;
const evidenceChanged = "The evidence changed. Run run_lookback again before continuing.";

type ApprovalState =
  | "none"
  | "repair"
  | "different-source"
  | "expired"
  | "stale-hold"
  | "awaiting"
  | "approval-interrupted"
  | "current";

interface ReleaseConflict {
  code: string;
  detail: string;
  sourceCalibrationId?: string;
  sourceIssueKey?: string;
}

interface ReleaseHoldSummary {
  role: "primary" | "additional";
  sourceCalibrationId: string;
  sourceIssueKey?: string;
  holder: "fictional-sample-technician" | "jira-user";
  secondPersonApproval: "recorded" | "missing" | "same-person";
  ready: boolean;
  matchesCurrentEvidence: boolean;
  flagsLot?: boolean;
  recorded: { hash: string; revision: string; calculationSemanticsVersion: number };
  staleReason?: string;
}

interface ReleaseReviewChanges {
  basis: string;
  previous: {
    hash: string;
    revision: string;
    counts: LookBackReport["counts"];
    customers: LookBackReport["customers"];
    held: string[];
  };
  current: {
    hash: string;
    revision: string;
    counts: LookBackReport["counts"];
    customers: LookBackReport["customers"];
    held: string[];
  };
  totalsUnchanged: boolean;
  customersLeftReview: LookBackReport["customers"];
  customersJoinedReview: LookBackReport["customers"];
  customersStillOnReview: LookBackReport["customers"];
  lotsLeftReview: string[];
  lotsJoinedReview: string[];
  lotsWithChangedReviewCount: { lot: string; before: number; after: number }[];
}

interface ReleaseRequiredAction {
  code: string;
  outstanding: boolean;
  summary: string;
  steps: string[];
  whoMayApprove: string | null;
  approverGroup?: string;
  where: string;
  releaseTransition: string;
}


type DecisionTable<Input, Output> = {
  rows: readonly (readonly [(value: Input) => boolean, (value: Input) => Output])[];
  otherwise: (value: Input) => Output;
};

function chooseDirection<Input, Output>(table: DecisionTable<Input, Output>, input: Input): Output {
  return (table.rows.find(([matches]) => matches(input))?.[1] ?? table.otherwise)(input);
}

interface FitnessDirection {
  imported: boolean;
  failedTargets: string[];
  hasFailure: boolean;
  refused: boolean;
  warns: boolean;
}

interface EvidenceDirection {
  tool: "run" | "suspects" | "measurement" | "lot";
  imported: boolean;
  reviewAvailable?: boolean;
  first?: LookBackReport["results"][number];
  suspect?: LookBackReport["results"][number];
  nextOffset?: string | null;
  exampleLot?: string;
  calibrationKey?: string;
  needsOnsetReapproval?: boolean;
  calibrationPanelVisible?: boolean;
  lotPanelsVisible?: boolean;
  hasEvidenceLink?: boolean;
}

type RecordedHold = NonNullable<ContainmentRecord["hold"]>;
type SourceDirection = "clear" | "hold" | "renew" | "repair" | "resume" | "approve" | "current";

interface SourceObservation {
  flags: boolean;
  hold: RecordedHold | undefined;
  matches: boolean;
  fixtureValid: boolean;
  reportHasLot: boolean;
  markerMatches: boolean;
}

interface SourceWork {
  id: string;
  key: string;
  flags: boolean;
  kind: SourceDirection;
  hold?: RecordedHold;
  evidence?: LookBackReport;
  unfinishedByHolder: boolean;
  fixtureValid: boolean;
  calibrationPanelVisible: boolean;
}

interface LotDirection {
  lotId: string;
  lotKey: string;
  status: "unreleased" | "released" | "unknown";
  destination: string;
  revision: string;
  approverGroup?: string;
  primary?: SourceWork;
  sources: SourceWork[];
  work: SourceWork[];
  blocked?: string;
  orphan: boolean;
  markerMatches: boolean;
  lotPanelVisible: boolean;
  approvalState: ApprovalState;
  details: string[];
  changes: string[];
}

const releasedEscalation =
  "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.";
const resumeWording = "The reviewer who started the approval";
const placingHold = "the person who places the hold";
const renewedHold = "the person who places the renewed hold";
const savedCaseRoute = "open the saved case in Lab";
const importedReviewRoute = ({ reviewAvailable }: EvidenceDirection) =>
  reviewAvailable ? "open the case review in Jira" : savedCaseRoute;

function panelVisible(issue: JiraIssue | undefined, kind: "calibration" | "lot") {
  return (issue?.properties?.asfound as { kind?: unknown } | undefined)?.kind === kind;
}

function importedEmpty({ reviewAvailable, tool }: EvidenceDirection): string {
  return `No evidence rows are returned for this imported case; inspect the saved case in Lab${reviewAvailable ? " or open the case review in Jira" : ""}; this imported case${tool === "run" ? " is read-only and" : ""} carries no release authority.`;
}

function nativeRun(input: EvidenceDirection, review: string): string {
  if (!input.first) return `${review} No evidence rows are returned.`;
  const example = input.exampleLot
    ? `lotId ${input.exampleLot} (or another flagged lotId or a measurementId from list_suspect_results)`
    : `lotId ${input.first.lot} from report.results`;
  return `Pass continuationHash to explain_verdict with ${example} to read a result or a lot's recorded approval state and required action. ${review}`;
}

function lotPanelOf({ lotKey }: LotDirection) {
  return `Containment panel on lot ${lotKey} (marked Lot)`;
}

function approvalAuthority({ lotKey, approverGroup }: LotDirection, holder: string) {
  const person = approverGroup ? `A member of the Jira group "${approverGroup}"` : "A Jira user";
  return `${person} other than ${holder}, with permission to edit and comment on lot ${lotKey}`;
}

function resumeAuthority({ lotKey, approverGroup }: LotDirection) {
  return `${resumeWording}, with permission to edit and comment on lot ${lotKey}${approverGroup ? ` and membership in the Jira group "${approverGroup}"` : ""}`;
}

function lotAction(
  lot: LotDirection,
  code: string,
  summary: string,
  where: string,
  steps: string[],
  whoMayApprove: string | null = null,
  outstanding = true,
): ReleaseRequiredAction {
  return {
    code, outstanding, summary, where, steps, whoMayApprove,
    ...(whoMayApprove && lot.approverGroup ? { approverGroup: lot.approverGroup } : {}),
    releaseTransition: lot.destination,
  };
}

function transitionStep({ lotKey, destination }: LotDirection) {
  return `Complete the actual Jira release transition on lot ${lotKey} to ${destination}; Jira and the Containment release gate still apply.`;
}

function lotWorkDirection(lot: LotDirection, work: SourceWork[]): ReleaseRequiredAction {
  const { lotId, lotKey, approvalState, orphan, changes } = lot;
  const lotPanel = lotPanelOf(lot);
  const steps: string[] = [];
  const choices: string[] = [];
  const summaries: string[] = [];
  const authorities = new Set<string>();
  const active = work.filter(({ kind }) => kind !== "clear");
  const clear = work.filter(({ kind }) => kind === "clear");
  const panel = active.length === 1 && active[0].calibrationPanelVisible
    ? `${lotPanel} or the Look-back panel on failed Calibration ${active[0].key}`
    : lotPanel;
  if (orphan) {
    const reconcile = `Reconcile the existing unresolved Jira hold marker on lot ${lotKey}`;
    summaries.push(active.length
      ? `${reconcile}, then choose Hold under source calibration ${active.map(({ key }) => key).join(", ")} when the marker is reconciled.`
      : `${reconcile}, then refresh Containment and reassess the evidence.`);
    steps.push(`${reconcile} with a Jira administrator, then refresh Containment before continuing.`);
    choices.push("reconcile the existing unresolved Jira hold marker");
  }
  if (!orphan && active.some(({ kind }) => kind === "hold")) {
    for (const { key, hold } of lot.sources)
      if (hold) summaries.push(`A hold is recorded under source calibration ${key}.`);
  }
  for (const { key, kind, hold, unfinishedByHolder, fixtureValid } of active) {
    if (kind === "resume") {
      const authority = resumeAuthority(lot);
      authorities.add(authority);
      const resume = `${resumeWording} resumes Approve release under source calibration ${key}`;
      choices.push(resume);
      steps.push(`${resume}. Who may approve: ${authority}.`);
      summaries.push(`${resume}; another person cannot finish this approval.`);
      continue;
    }
    const source = `under source calibration ${key}`;
    const needsHold = kind === "hold";
    const needsRepair = kind === "renew" || kind === "repair";
    const { holder, actor, sentenceActor } = chooseDirection(rovoDirections.approval, {
      kind, hold, fixtureValid,
    });
    const authority = approvalAuthority(lot, holder);
    authorities.add(authority);
    const approval = `Approve release ${source}`;
    if (needsHold) {
      steps.push(`Choose Hold ${source}.`);
      if (approvalState !== "none" && !orphan)
        summaries.push(`Choose Hold ${source}, then a different person chooses Approve release under that source calibration.`);
    }
    if (needsRepair) {
      steps.push(`${unfinishedByHolder ? "The person who started the hold must choose" : "Choose"} Repair hold ${source} for the current evidence.`);
      summaries.push(`Choose Repair hold ${source}, then ${actor} chooses Approve release under the same source calibration. Who may approve: ${authority}.`);
    }
    if (kind === "approve")
      summaries.push(`Source calibration ${key} is awaiting second-person approval.`);
    choices.push(needsHold ? `choose Hold ${source}, then Approve release`
      : needsRepair ? `choose Repair hold ${source}, then Approve release under the same source calibration`
      : `${actor} chooses ${approval}`);
    steps.push(`${needsRepair ? `After the repair, ${actor}` : sentenceActor} chooses ${approval}. Who may approve: ${authority}.`);
  }
  if (clear.length) {
    const keys = clear.map(({ key }) => key).join(", ");
    const choice = `choose Clear stale hold under source calibration ${keys}`;
    choices.push(active.length ? `from the ${lotPanel}, ${choice}` : choice);
    const pending = lot.sources.filter(({ flags, kind }) => flags && kind !== "current");
    const prerequisite = pending.length
      ? ` after current approval is recorded for the still-flagging source${pending.length === 1 ? "" : "s"} ${pending.map(({ key }) => key).join(", ")}`
      : "";
    for (const { key } of clear) {
      const instruction = `choose Clear stale hold under source calibration ${key}${prerequisite}`;
      summaries.push(`From the ${lotPanel}, ${instruction}.`);
      steps.push(`Open the ${lotPanel} and ${instruction}.`);
    }
  }
  const code = orphan || approvalState === "repair" ? "repair-containment"
    : approvalState === "approval-interrupted" ? "resume-approval"
    : active.some(({ kind }) => kind === "renew") ? "repair-hold-and-reapprove"
    : !active.length ? "clear-stale-hold"
    : approvalState === "none" ? "hold-and-approve"
    : active.length === 1 && active[0].kind === "approve" && lot.sources.length === 1 ? "approve"
    : "resolve-conflicts";
  const releasedClear = lot.status === "released" && code === "clear-stale-hold";
  const prefix = releasedClear
    ? "Jira already shows this lot in a release status. Do not repeat the release transition."
    : code === "hold-and-approve"
      ? `Release is refused for lot ${lotId}: it is flagged by ${active.map(({ key }) => key).join(", ")} and no hold is recorded. A hold must be placed under source calibration ${active.map(({ key }) => key).join(", ")}, then a different person must approve the current evidence before release.`
      : `Release is refused for lot ${lotId} on the current evidence.`;
  const summary = [
    prefix, ...lot.details, ...(changes.length ? [`What changed: ${changes.join("; ")}.`] : []),
    ...summaries,
    ...(code === "repair-hold-and-reapprove" ? [`Complete the required approvals before the Jira release transition to ${lot.destination}.`] : []),
  ].join(" ");
  const refresh = releasedClear
    ? `Refresh the ${lotPanel} and reassess the evidence after clearing the stale hold.`
    : `Refresh the ${lotPanel} and reassess the remaining work before any Jira release transition.`;
  return lotAction(lot, code, summary, `${panel}: ${choices.join(", then ")}.`, [
    `Open the ${panel}.`, ...steps,
    orphan || active.length > 1 || clear.length || active.some(({ kind }) => kind === "resume")
      ? refresh
      : transitionStep(lot),
  ], authorities.size === 1 ? [...authorities][0]
    : authorities.size ? "Follow the approval authority for each source in the steps." : null);
}

function markerRepairDirection(lot: LotDirection): ReleaseRequiredAction {
  const panel = lotPanelOf(lot);
  const primary = lot.primary!;
  const repair = `Choose Repair hold under source calibration ${primary.key}`;
  const who = primary.unfinishedByHolder
    ? "The person who started the hold must finish its interrupted write. "
    : "";
  return lotAction(
    lot, "repair-containment",
    `Release is refused for lot ${lot.lotId} on the current evidence. The Jira hold marker differs from the authoritative evidence. ${who}${repair}, then refresh the lot before deciding if any approval is needed.`,
    `${panel}: Repair hold under source calibration ${primary.key}.`,
    [`Open the ${panel}.`, `${who}${repair}.`, "Refresh Containment and reassess every outstanding cause before any Jira release transition."],
  );
}

// Ordered rules. Access denial is an EvidenceUnavailable refusal before any
// observation is rendered. An inaccessible optional imported review falls back
// to the saved case. Each accessible observation selects exactly one row.
const rovoDirections = {
  fitness: {
    rows: [
      [({ failedTargets }) => failedTargets.length > 0,
        ({ failedTargets }) => `Run run_lookback with issueId ${failedTargets.join(" or ")} for the failed Calibration to review affected results.`],
      [({ hasFailure }) => hasFailure,
        () => "Ask for the visible Jira key of the failed Calibration, then run run_lookback with that key."],
      [({ imported, refused, warns }) => imported && (refused || warns),
        () => "Review the recorded refusal conditions listed in reasons against the saved case in Lab and its imported calibration records; a qualified person decides whether the instrument may be used. This imported case carries no release authority."],
      [({ imported }) => imported,
        () => "Open the saved case in Lab to review this imported instrument's recorded calibration evidence; a missing expiry is not a statement of validity. This imported case carries no release authority."],
      [({ refused }) => refused,
        () => "Review the recorded refusal conditions listed in reasons against this instrument's calibration records in Jira, and record a current calibration there if one is missing or lapsed; a qualified person decides whether the instrument may be used."],
      [({ warns }) => warns,
        () => "Verify the instrument manually in Jira and review its recorded evidence on the Lab page."],
    ],
    otherwise: () => "Open the Lab page to review this instrument's recorded calibration evidence; a missing expiry is not a statement of validity.",
  } satisfies DecisionTable<FitnessDirection, string>,
  evidence: {
    rows: [
      [({ nextOffset }) => !!nextOffset,
        ({ nextOffset }) => `Call list_suspect_results again with offset ${nextOffset} and hash set to continuationHash for the next page.`],
      [({ imported, first }) => imported && !first, importedEmpty],
      [({ imported, tool }) => imported && tool === "run",
        () => "Pass continuationHash to list_suspect_results or explain_verdict with a measurementId or lotId from the current evidence; this imported case is read-only and carries no release authority."],
      [({ imported, tool }) => imported && tool === "measurement",
        (input) => `This measurement explanation returns no release determination and cannot confirm release status. Pass continuationHash to explain_verdict with lotId ${input.first!.lot} to read the lot's recorded results; inspect the returned evidence or ${importedReviewRoute(input)}; this imported case carries no release authority.`],
      [({ imported, tool }) => imported && tool === "lot",
        ({ reviewAvailable }) => `This imported case returns no release determination or release authority; inspect the recorded results and ${reviewAvailable ? "open the case review in Jira or review the saved case in Lab" : "review the saved case in Lab"}.`],
      [({ imported }) => imported,
        (input) => input.suspect
          ? `Pass continuationHash to explain_verdict with a measurementId or lotId (for example measurementId ${input.suspect.measurementId} in lot ${input.suspect.lot}) to read one result's verdict or a lot's recorded results; inspect the returned evidence or ${importedReviewRoute(input)}; this imported case carries no release authority.`
          : `No suspect results are returned for this evidence; pass continuationHash to explain_verdict with a lotId from report.results (for example lotId ${input.first!.lot}) to read the lot's recorded results; inspect the returned evidence or ${importedReviewRoute(input)}; this imported case carries no release authority.`],
      [({ tool, calibrationPanelVisible }) => tool === "run" && !calibrationPanelVisible,
        (input) => nativeRun(input, input.needsOnsetReapproval
          ? "Review the evidence on the Lab page. Reconcile the failed Calibration's Jira mapping before re-approving the saved onset, then run run_lookback again."
          : "Open the Lab page to review the recorded evidence.")],
      [({ tool }) => tool === "run",
        (input) => nativeRun(input, input.needsOnsetReapproval
          ? `The saved onset needs re-approval under the current approval rules: open the Look-back panel on the failed Calibration ${input.calibrationKey} in Jira to re-approve it, then run run_lookback again.`
          : `Open the Look-back panel on the failed Calibration ${input.calibrationKey} in Jira to review its recorded evidence.`)],
      [({ tool }) => tool === "measurement",
        (input) => `This measurement explanation returns no release determination and cannot confirm release status. Pass continuationHash to explain_verdict with lotId ${input.first!.lot} to read the lot's recorded approval state and required action; ${nativeEvidenceReview(input)}`],
      [({ first }) => !first,
        (input) => `No evidence rows are returned for this evidence; ${nativeEvidenceReview(input)}`],
      [({ suspect }) => !!suspect,
        (input) => `Pass continuationHash to explain_verdict with a measurementId or lotId (for example measurementId ${input.suspect!.measurementId} in lot ${input.suspect!.lot}) to read one result's verdict or a lot's recorded approval state; ${nativeEvidenceReview(input)}`],
    ],
    otherwise: (input) => `No suspect results are returned for this evidence; pass continuationHash to explain_verdict with a lotId (for example lotId ${input.first!.lot}) to read the lot's recorded approval state; ${nativeEvidenceReview(input)}`,
  } satisfies DecisionTable<EvidenceDirection, string>,
  nativeEvidenceReview: {
    rows: [
      [({ calibrationPanelVisible, lotPanelsVisible, hasEvidenceLink }) =>
        !!calibrationPanelVisible && !!lotPanelsVisible && !!hasEvidenceLink,
        () => nativeReviewRoute],
      [({ calibrationPanelVisible, first }) => !!calibrationPanelVisible && !first,
        () => "open the Look-back panel on the failed Calibration in Jira to review its recorded evidence."],
      [({ calibrationPanelVisible }) => !!calibrationPanelVisible, () => calibrationReview],
    ],
    otherwise: () => "open the Lab page to review the recorded evidence.",
  } satisfies DecisionTable<EvidenceDirection, string>,
  source: {
    rows: [
      [({ flags, hold, matches, fixtureValid, reportHasLot, markerMatches }) =>
        !flags && matches && fixtureValid && reportHasLot && markerMatches &&
          !!hold && holdApprovalRecorded(hold),
        () => "current"],
      [({ flags }) => !flags, () => "clear"],
      [({ hold }) => !hold, () => "hold"],
      [({ matches }) => !matches, () => "renew"],
      [({ fixtureValid }) => !fixtureValid, () => "repair"],
      [({ hold }) => !hold!.ready && !!hold!.signer && hold!.signer !== hold!.by, () => "resume"],
      [({ hold }) => !hold!.ready || hold!.signer === hold!.by, () => "repair"],
      [({ hold }) => !hold!.signer, () => "approve"],
    ],
    otherwise: () => "current",
  } satisfies DecisionTable<SourceObservation, SourceDirection>,
  approval: {
    rows: [
      [({ kind }) => kind === "hold",
        () => ({ holder: placingHold, actor: "a different person", sentenceActor: "A different person" })],
      [({ hold, fixtureValid }) => hold?.by === FIXTURE_HOLDER && fixtureValid,
        () => ({ holder: "the fictional sample technician who placed the hold", actor: "an eligible Jira user", sentenceActor: "An eligible Jira user" })],
      [({ kind, hold }) => kind === "renew" || (kind === "repair" && !!hold &&
          (hold.by === FIXTURE_HOLDER || hold.by === "asfound-erased-holder" || hold.signer === hold.by)),
        () => ({ holder: renewedHold, actor: "a different person", sentenceActor: "A different person" })],
    ],
    otherwise: () => ({ holder: "the person who placed the hold", actor: "a different person", sentenceActor: "A different person" }),
  } satisfies DecisionTable<Pick<SourceWork, "kind" | "hold" | "fixtureValid">, {
    holder: string; actor: string; sentenceActor: string;
  }>,
  lot: {
    rows: [
      [({ status, lotPanelVisible }) => status === "released" && !lotPanelVisible,
        (lot) => lotAction(lot, "escalate-release-review", releasedEscalation, `Jira issue ${lot.lotKey}`,
          [`Review the mapping of Jira issue ${lot.lotKey} with a Jira administrator and use the Lab page to review the source evidence.`])],
      [({ status, work, blocked, orphan, primary, markerMatches }) =>
        status === "released" && work.length > 0 && work.every(({ kind }) => kind === "clear") &&
          !blocked && !orphan && (!primary || markerMatches),
        (lot) => lotWorkDirection(lot, lot.work)],
      [({ status, work, blocked, orphan, primary, markerMatches }) =>
        status === "released" && (!!blocked || orphan || work.some(({ kind }) => kind !== "clear") || (!!primary && !markerMatches)),
        (lot) => lotAction(lot, "escalate-release-review", releasedEscalation, lotPanelOf(lot),
          [`Open the ${lotPanelOf(lot)} to review the recorded hold and source evidence.`])],
      [({ status }) => status === "released",
        (lot) => lotAction(lot, "none-outstanding",
          "Jira already shows this lot in a release status. No Containment approval step is outstanding on the current evidence. Do not repeat the release transition.",
          lotPanelOf(lot), [`Review the recorded evidence in the ${lotPanelOf(lot)}.`], null, false)],
      [({ status }) => status === "unknown",
        (lot) => lotAction(lot, "verify-jira-status",
          "The current Jira status could not be verified. Check it before any hold or release action.",
          `Jira issue ${lot.lotKey}`, ["Verify the lot's current Jira status, then refresh the evidence."])],
      [({ blocked }) => !!blocked,
        (lot) => lotAction(lot, "repair-containment", lot.blocked!,
          `Jira issue ${lot.lotKey}`,
          ["Review the lot in Jira with a Jira administrator and refresh the evidence before taking another action."])],
      [({ orphan }) => orphan, (lot) => lotWorkDirection(lot, lot.work.filter(({ kind }) => kind === "hold"))],
      [({ primary, markerMatches }) => !markerMatches && primary?.kind === "resume",
        (lot) => lotWorkDirection(lot, [lot.primary!])],
      [({ primary, markerMatches, work }) => !!primary && !markerMatches &&
        (primary.kind !== "clear" || work.some(({ kind }) => kind !== "clear")),
        (lot) => lot.primary!.kind !== "clear"
          ? markerRepairDirection(lot)
          : lotAction(lot, "repair-containment", "The historical primary hold's Jira marker must be reconciled before another source can be held or approved.",
            lotPanelOf(lot), [`Review the ${lotPanelOf(lot)} with a Jira administrator, then refresh the evidence.`])],
      [({ work }) => work.length > 0, (lot) => lotWorkDirection(lot, lot.work)],
      [({ sources }) => sources.length > 0,
        (lot) => {
          const approvals = lot.sources.map(({ key, evidence }) =>
            `The recorded second-person approval under source calibration ${key} matches the current evidence (report hash ${evidence!.hash}, Lab revision ${lot.revision}).`);
          return lotAction(lot, "none-outstanding",
            `${approvals.join(" ")} No Containment approval step is outstanding; the Containment release gate and Jira's other workflow rules still decide the release transition to ${lot.destination}.`,
            `Jira issue ${lot.lotKey}: complete the release transition to ${lot.destination}.`,
            ["No hold repair or new approval is required by the current sources.", transitionStep(lot)], null, false);
        }],
    ],
    otherwise: (lot) => lotAction(lot, "not-flagged-by-source",
      `No failed Calibration flags lot ${lot.lotId} on the current evidence: the queried Calibration does not flag it and no other failed Calibration flags it. No Containment hold or second-person approval applies on the current evidence; Jira's workflow gate decides the release transition to ${lot.destination}.`,
      `No Containment approval action is required on lot ${lot.lotKey}: no failed Calibration flags it on the current evidence.`,
      [`No Containment approval action is required for lot ${lot.lotId}: no failed Calibration flags it on the current evidence.`], null, false),
  } satisfies DecisionTable<LotDirection, ReleaseRequiredAction>,
};

function nativeEvidenceReview(input: EvidenceDirection): string {
  return chooseDirection(rovoDirections.nativeEvidenceReview, input);
}

interface LotRelease {
  issueKey: string;
  observedStatus: { name?: string; id?: string } | null;
  inReleaseStatus: boolean | null;
  held: boolean;
  sqlHoldRecorded: boolean;
  jiraHoldMarkerPresent: boolean;
  fictionalHolder: boolean;
  approvalState: ApprovalState;
  requirement: string;
  destination: string;
  approvalMatch: {
    recorded: {
      hash: string;
      revision: string;
      calculationSemanticsVersion: number;
    } | null;
    current: {
      hash: string;
      revision: string;
      calculationSemanticsVersion: number;
    };
    hashMatches: boolean;
    revisionMatches: boolean;
    calculationSemanticsMatches: boolean;
    staleReason?: string;
  };
  reviewChanges?: ReleaseReviewChanges;
  affectedBySource: boolean;
  holds: ReleaseHoldSummary[];
  conflicts: ReleaseConflict[];
  requiredAction: ReleaseRequiredAction;
}

/** Why a recorded hold or approval no longer matches the current evidence. */
function staleEvidenceReason(
  hold: RecordedHold,
  report: LookBackReport,
  revision: string,
  subject = holdApprovalRecorded(hold)
    ? "The recorded approval covers earlier evidence"
    : "The recorded hold covers earlier evidence",
): string {
  const upgrade = calculationUpgradeReason(hold);
  const changed = changedEvidence(hold, hold.calibrationIssueId, {
    report,
    revision,
  });
  return `${subject}: ${upgrade ? `${upgrade.trim()} ` : ""}${changed}`;
}

/**
 * The fictional mass-v3 evidence before the current readings, when its report
 * hash is the one a recorded hold or approval covers. Returns undefined for
 * any other lab or any hash that cannot be reconstructed from the sample.
 */
function approvalBaseline(
  snapshot: LabSnapshot,
  recordedHash: string,
): LookBackReport | undefined {
  const sample = SAMPLES["mass-v3"];
  const stored = snapshot.records.find(
    (entry) =>
      entry.record.kind === "calibration" && entry.record.data.id === sample.failureId,
  );
  // The snapshot attaches a saved onset to its working copy of the calibration.
  const active = snapshot.lab.calibrations.find(
    (entry) => entry.id === sample.failureId,
  );
  const source =
    active ??
    (stored?.record.kind === "calibration" ? stored.record.data : undefined);
  if (!source) return undefined;
  const current = source as OnsetCalibration;
  const { savedOnset, ...unpinned } = current;
  const candidates: Calibration[] = savedOnset ? [unpinned, current] : [unpinned];
  const original = sample.lab();
  const byId = (a: { id: string }, b: { id: string }) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const byTime = (a: { at: string; id: string }, b: { at: string; id: string }) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b);
  // Same deterministic order the lab snapshot uses, so the hash matches.
  const ordered: Lab = {
    ...original,
    instruments: [...original.instruments].sort(byId),
    calibrations: [...original.calibrations].sort(byTime),
    measurements: [...original.measurements].sort(byTime),
    ...(original.checks ? { checks: [...original.checks].sort(byTime) } : {}),
  };
  for (const calibration of candidates) {
    const baseline = reportForCalibration(
      ordered,
      calibration,
      snapshot.settings.policy,
    );
    if (baseline.hash === recordedHash) return baseline;
  }
  return undefined;
}

function identifier(input: unknown, name: string): string {
  if (
    typeof input !== "string" ||
    !input.trim() ||
    input !== input.trim() ||
    input.length > 200 ||
    /[\x00-\x1f\x7f]/.test(input)
  )
    throw appError(APP_ERROR_CODE, `Choose a valid ${name}.`);
  return input;
}

const numericIssueId = /^\d{1,128}$/;
const jiraKey = /^[a-z][a-z0-9_]*-\d+$/i;

function normalizeStatus(status: string): string {
  return status.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

const REFUSAL_STATUS_RE =
  /\b(?:fail(?:ed|ing|ure)?|suspect(?:ed)?|lapsed?|expired?|out of (?:tolerance|calibration|service)|oot|do not use|quarantin(?:e|ed|ing)?|held|hold|reject(?:ed|ing)?|non ?conform(?:ing|ance)?|withdrawn?|recall(?:ed|ing)?|suspend(?:ed|ing)?|block(?:ed|ing)?|overdue|due|retired?|damaged?|defective?|investigat(?:ion|ing|ed)|scrapp?ed|lost|inactive)\b/;
const KNOWN_CONFORMING_STATUS_RE =
  /^(?:to do|in progress|done|open|closed|active|calibrated|approved|passed|pass|released|valid|in calibration|in service|in tolerance|operational|backlog|in review|selected for development|current|ready|available|in use|verified|completed|complete)$/;

function parseCaseUriCandidates(
  input: string,
): { caseId: string; targetId: string }[] {
  if (!input.startsWith("case:")) return [];
  const rest = input.slice(5);
  const candidates: { caseId: string; targetId: string }[] = [];
  for (
    let idx = rest.lastIndexOf(":");
    idx > 0;
    idx = rest.lastIndexOf(":", idx - 1)
  ) {
    try {
      candidates.push({
        caseId: parseRecordId(rest.slice(0, idx), "caseId"),
        targetId: parseRecordId(rest.slice(idx + 1), "targetId"),
      });
    } catch {
      // Skip splits that do not yield valid identifiers.
    }
  }
  return candidates;
}

function advisoriesFor(
  rows: LookBackReport["results"],
  policy: Model,
  instruments: Lab["instruments"],
) {
  const byInstrument = new Map(instruments.map((inst) => [inst.id, inst]));
  let needsUncertaintyAdvisory = false;
  let hasResolution = false;
  let lowReadability = false;
  for (const row of rows) {
    const uPrime = row.models[policy].U[1];
    const tur = uPrime > 0 ? (row.upper - row.lower) / (2 * uPrime) : Infinity;
    if (
      (row.decisionRule.kind === "guarded" && uPrime > row.decisionRule.guardBand) ||
      tur < 4
    ) {
      needsUncertaintyAdvisory = true;
    }
    const inst = byInstrument.get(row.instrumentId);
    if (inst?.resolution !== undefined) {
      hasResolution = true;
      if (row.U / row.k < inst.resolution / (2 * Math.sqrt(3))) {
        lowReadability = true;
      }
    }
  }
  return {
    ...(needsUncertaintyAdvisory
      ? {
          uncertaintyAdvisory:
            "Verdicts compare bias-corrected values with the limits and any fixed release guard band w; combined uncertainty U′ exceeds the guard band or TUR < 4:1 for one or more readings.",
        }
      : {}),
    ...(hasResolution
      ? {
          resolutionNote: lowReadability
            ? "Instrument resolution is recorded metadata, not re-added to U′ (to avoid double-counting); note that one or more readings have measurement standard uncertainty U/k below resolution/(2√3)."
            : "Instrument resolution is recorded metadata, not re-added to U′, to avoid double-counting readability already included in measurement U.",
        }
      : {}),
  };
}

function evaluateFitForUse(
  lab: Lab,
  instrumentId: string,
  at: string,
  failureIds: readonly string[],
  reportByCalibrationId: (calibrationId: string) => LookBackReport,
  jiraStatusOf?: (kind: "instrument" | "calibration", id: string) => string | undefined,
  settings?: SiteSettings,
  onsetReapprovalIds?: readonly string[],
  lookbackTargetOf?: (calibrationId: string) => string | undefined,
  importedCase = false,
) {
  const configuredRefusal = new Set(
    (settings?.refusalStatuses ?? []).flatMap((s) => {
      const raw = s.trim().toLowerCase();
      const norm = normalizeStatus(s);
      return raw ? [raw, norm] : [];
    }),
  );
  const reasons: string[] = [];
  const statusWarnings: string[] = [];
  const missingExpiry: string[] = [];
  const calibrations: string[] = [];
  const failedCalibrations: string[] = [];
  let onsetNeedsReapproval = false;
  const visited = new Set<string>();
  const classifyStatus = (status: string | undefined, reasonText: string, warnText: string) => {
    if (!status) return;
    const trimmed = status.trim();
    const normalized = normalizeStatus(trimmed);
    if (
      REFUSAL_STATUS_RE.test(normalized) ||
      configuredRefusal.has(trimmed.toLowerCase()) ||
      configuredRefusal.has(normalized)
    ) {
      reasons.push(reasonText);
    } else if (!KNOWN_CONFORMING_STATUS_RE.test(normalized)) {
      statusWarnings.push(warnText);
    }
  };
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const status = jiraStatusOf?.("instrument", id);
    classifyStatus(
      status,
      `${id} has Jira status ${status}.`,
      `Unrecognized Jira status "${status}" on instrument ${id}; verify fitness manually or add it to refusalStatuses.`,
    );
    const history = lab.calibrations.filter(
      (entry) => entry.instrumentId === id && Date.parse(entry.at) <= Date.parse(at),
    );
    const latestAt = Math.max(...history.map((entry) => Date.parse(entry.at)));
    const latest = history.filter((entry) => Date.parse(entry.at) === latestAt);
    if (!latest.length)
      reasons.push(`${id} has no calibration recorded at or before ${at}.`);
    if (latest.length > 1)
      reasons.push(`${id} has ambiguous simultaneous calibrations.`);
    for (const calibration of latest) {
      calibrations.push(calibration.id);
      const state = jiraStatusOf?.("calibration", calibration.id);
      classifyStatus(
        state,
        `${id} calibration ${calibration.id} has Jira status ${state}.`,
        `Unrecognized Jira status "${state}" on ${id} calibration ${calibration.id}; verify fitness manually or add it to refusalStatuses.`,
      );
      if (calibration.result === "fail") {
        failedCalibrations.push(calibration.id);
        reasons.push(`${id} failed calibration ${calibration.id}.`);
      }
      if (calibration.validUntil === undefined) missingExpiry.push(id);
      else if (Date.parse(calibration.validUntil) <= Date.parse(at))
        reasons.push(
          `${id} calibration ${calibration.id} lapsed at ${calibration.validUntil}.`,
        );
      if (calibration.standardId) visit(calibration.standardId);
    }
  };
  visit(instrumentId);
  for (const failureId of failureIds) {
    const calibration = lab.calibrations.find((entry) => entry.id === failureId);
    if (!calibration || Date.parse(calibration.at) > Date.parse(at)) continue;
    const evidence = reportByCalibrationId(failureId);
    const exposed = evidence.exposures.some(
      (entry) =>
        entry.instrumentId === instrumentId &&
        entry.path.length > 1 &&
        (!entry.from || Date.parse(entry.from) <= Date.parse(at)) &&
        (!entry.to || Date.parse(entry.to) >= Date.parse(at)),
    );
    if (exposed) {
      failedCalibrations.push(calibration.id);
      reasons.push(
        `${instrumentId} remains in the traceability window of failed calibration ${calibration.id}.`,
      );
    }
    if ((exposed || calibrations.includes(failureId)) && onsetReapprovalIds?.includes(failureId))
      onsetNeedsReapproval = true;
  }
  const failedTargets = [
    ...new Set(
      failedCalibrations
        .map((id) => lookbackTargetOf?.(id))
        .filter((target): target is string => !!target),
    ),
  ];
  const nextStep = chooseDirection(rovoDirections.fitness, {
    imported: importedCase,
    failedTargets,
    hasFailure: failedCalibrations.length > 0,
    refused: reasons.length > 0,
    warns: statusWarnings.length > 0,
  });
  return {
    instrumentId,
    at,
    refused: reasons.length > 0,
    reasons: [...new Set(reasons)],
    missingExpiry: [...new Set(missingExpiry)],
    calibrations: [...new Set(calibrations)],
    ...(onsetNeedsReapproval ? { onsetNote: ONSET_REAPPROVAL } : {}),
    ...(statusWarnings.length
      ? {
          statusWarning: [...new Set(statusWarnings)].join(" "),
          needsManualReview: true as const,
        }
      : {}),
    limitation:
      "Recorded refusal conditions only; missing expiry does not establish a calibration interval or fitness for a particular measurement.",
    nextStep,
  };
}

function toolInput(tool: AgentTool, input: unknown) {
  const fields: readonly string[] = {
    check_fit_for_use: ["instrumentId", "at"],
    run_lookback: ["issueId"],
    list_suspect_results: ["issueId", "hash", "offset"],
    explain_verdict: ["issueId", "hash", "measurementId", "lotId"],
    list_open_investigations: [],
  }[tool];
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw appError(APP_ERROR_CODE, "Invalid tool inputs.");
  const unexpected = Object.keys(input).find((key) => !fields.includes(key));
  if (unexpected !== undefined)
    throw appError(APP_ERROR_CODE, /^[A-Za-z0-9_.-]{1,40}$/.test(unexpected)
      ? `Invalid tool inputs: unexpected field "${unexpected}".`
      : "Invalid tool inputs: unexpected field.");
  const value = input as Record<string, unknown>;
  if (tool === "list_open_investigations") return value;
  if (tool === "check_fit_for_use") {
    identifier(value.instrumentId, "instrument");
    if (value.at !== undefined) parseWhatIf({ pinnedOnset: value.at });
  } else {
    const target = identifier(value.issueId, "Calibration Jira key");
    if (!numericIssueId.test(target) && !jiraKey.test(target) && !parseCaseUriCandidates(target).length)
      throw appError(APP_ERROR_CODE, "Choose a valid Calibration Jira key.");
    if (
      (tool === "explain_verdict" || value.hash !== undefined) &&
      (typeof value.hash !== "string" || !/^[a-f0-9]{64}$/.test(value.hash))
    )
      throw appError(APP_ERROR_CODE, "Use the evidence hash returned by run_lookback.");
    if (tool === "list_suspect_results" && value.offset !== undefined) {
      if (
        typeof value.offset !== "string" ||
        !/^(0|[1-9]\d{0,6})$/.test(value.offset) ||
        (value.offset !== "0" && value.hash === undefined)
      )
        throw appError(APP_ERROR_CODE, "Use a result offset and its current evidence hash.");
    }
    if (tool === "explain_verdict") {
      if ((value.measurementId === undefined) === (value.lotId === undefined))
        throw appError(APP_ERROR_CODE, "Choose one measurement or lot to explain.");
      identifier(value.measurementId ?? value.lotId, "measurement or lot");
    }
  }
  return value;
}

const reportCache = new WeakMap<LabSnapshot, Map<string, LookBackReport>>();

function report(snapshot: LabSnapshot, issueId: string): LookBackReport {
  let cached = reportCache.get(snapshot);
  if (!cached) {
    cached = new Map();
    reportCache.set(snapshot, cached);
  }
  const existing = cached.get(issueId);
  if (existing) return existing;
  const failure = snapshot.failures.find((entry) => entry.issueId === issueId);
  const calibration = snapshot.lab.calibrations.find(
    (entry) => entry.id === failure?.id,
  );
  if (!calibration || snapshot.records.some((entry) => !entry.ready))
    throw appError(APP_ERROR_CODE, "Choose a ready failed Calibration from this lab.");
  const computed = reportForCalibration(
    snapshot.lab,
    calibration,
    snapshot.settings.policy,
  );
  cached.set(issueId, computed);
  return computed;
}

const causeReportsCache = new WeakMap<LabSnapshot, Map<string, LookBackReport>>();

/** Current reports for every failed Calibration source, cached per snapshot. */
function causeReports(snapshot: LabSnapshot): ReadonlyMap<string, LookBackReport> {
  let cached = causeReportsCache.get(snapshot);
  if (!cached) {
    cached = new Map(
      snapshot.failures.map((failure) => [
        failure.issueId,
        report(snapshot, failure.issueId),
      ]),
    );
    causeReportsCache.set(snapshot, cached);
  }
  return cached;
}

async function resolveReviewIssue(
  user: Pick<Jira, "issue">,
  projectId: string,
  target: string,
  numericTarget: string | undefined,
): Promise<JiraIssue> {
  if (numericTarget) return readEvidenceIssue(user, projectId, numericTarget);
  let fetched: JiraIssue;
  try {
    fetched = await user.issue(target);
  } catch (error: unknown) {
    if (error instanceof JiraError && error.status === 429) throw error;
    throw new EvidenceUnavailable(error);
  }
  if (fetched.key.toUpperCase() !== target.toUpperCase())
    throw new EvidenceUnavailable();
  return readEvidenceIssue(user, projectId, fetched.id);
}

function respondSuspects(
  assessment: Record<string, unknown>,
  evidence: LookBackReport,
  offsetRaw: unknown,
  continuationHash: string,
  direction: Pick<EvidenceDirection, "imported" | "reviewAvailable" | "calibrationPanelVisible" | "lotPanelsVisible" | "hasEvidenceLink">,
) {
  const results = evidence.results.filter((entry) =>
    ["now fails", "indeterminate", "not accepted at release"].includes(
      entry.overall,
    ),
  );
  const offset = Number(offsetRaw ?? "0");
  if (offset > results.length)
    throw appError(APP_ERROR_CODE, "The result offset is outside this evidence.");
  const nextOffset =
    offset + 100 < results.length ? String(offset + 100) : null;
  const nextStep = chooseDirection(rovoDirections.evidence, {
    tool: "suspects",
    ...direction,
    first: evidence.results[0],
    suspect: results[0],
    nextOffset,
  });
  return {
    ...assessment,
    hash: evidence.hash,
    continuationHash,
    policy: evidence.policy,
    assumptions: evidence.assumptions,
    total: results.length,
    results: results.slice(offset, offset + 100),
    nextOffset,
    nextStep,
  };
}

const approvalStateOrder: ApprovalState[] = [
  "repair",
  "approval-interrupted",
  "different-source",
  "expired",
  "stale-hold",
  "awaiting",
  "current",
  "none",
];

function combineApprovalStates(states: ApprovalState[]): ApprovalState {
  if (!states.length) return "none";
  return approvalStateOrder.find((state) => states.includes(state)) ?? "none";
}

const MAX_OPEN_INVESTIGATIONS = 20;

interface OpenInvestigationLot {
  lotId: string;
  approvalState: ApprovalState;
}

interface OpenInvestigation {
  kind: "calibration" | "imported-case-review";
  issueKey: string;
  revision: string;
  counts: LookBackReport["counts"];
  flaggedLots: string[];
  lots: OpenInvestigationLot[];
  approvalState: ApprovalState;
  releaseAuthority?: false;
  reviewState?: "current" | "stale";
}

async function heldLotApprovalState(
  dependencies: ActionDependencies,
  site: string,
  snapshot: LabSnapshot,
  access: Awaited<ReturnType<typeof authorizeLabRead>>,
  failureIssue: JiraIssue,
  evidence: LookBackReport,
  lotId: string,
): Promise<ApprovalState> {
  const mapped = snapshot.records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === lotId,
  );
  const item = mapped?.issueId ? access.issues.get(mapped.issueId) : undefined;
  if (!mapped?.issueId || !item) return "none";
  const state = await dependencies.db.getContainment(site, mapped.issueId);
  if (!state) return "none";
  const hold = holdForSource(state, failureIssue.id);
  const primaryHold = state.hold;
  const flags = flaggedLots(evidence).has(lotId);
  const fixtureValid =
    hold?.by !== FIXTURE_HOLDER ||
    (hold === primaryHold && lotId === FIXTURE_HOLD_LOT &&
      matchesFixtureCalibration(failureIssue, snapshot.settings.projectId, failureIssue.id) &&
      matchesFixtureEvidence(snapshot, failureIssue.id));
  const matches = matchesHoldEvidence(hold, failureIssue.id, {
    report: evidence,
    revision: snapshot.revision,
  });
  const kind = chooseDirection(rovoDirections.source, {
    flags,
    hold,
    matches,
    fixtureValid,
    reportHasLot: evidence.lots.some(({ lot }) => lot === lotId),
    markerMatches: holdMarkerMatches(state, item, snapshot),
  });
  if (kind === "current") return "current";
  if (kind === "approve") return "awaiting";
  if (kind === "resume") return "approval-interrupted";
  if (kind === "renew") return hold?.signer ? "expired" : "stale-hold";
  if (kind === "repair") return "repair";
  return "none";
}

async function listOpenInvestigations(
  dependencies: ActionDependencies,
  site: string,
  settings: SiteSettings,
) {
  await requireEvidenceBrowse(dependencies.user, settings.projectId);
  const items: OpenInvestigation[] = [];
  let truncated = false;
  try {
    const access = await authorizeLabRead(
      dependencies.db,
      dependencies.user,
      site,
      settings,
      undefined,
      true,
    );
    if (access.mappedRecords.length) {
      const snapshot = await dependencies.service.readSnapshot(
        site,
        access.issues,
        access.readIssue,
      );
      await access.verifySnapshot(snapshot);
      if (snapshot.guardBandRepairs?.length)
        throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
      if (snapshot.records.some((entry) => !entry.ready))
        throw appError(APP_ERROR_CODE, "Finish saving the lab before reading its evidence.");
      for (const failure of snapshot.failures) {
        let issue: JiraIssue;
        try {
          issue = access.issues.get(failure.issueId) ??
            await readEvidenceIssue(dependencies.user, settings.projectId, failure.issueId);
        } catch (error: unknown) {
          if (error instanceof EvidenceUnavailable) continue;
          throw error;
        }
        if (!jiraKey.test(issue.key)) continue;
        if (items.length >= MAX_OPEN_INVESTIGATIONS) {
          truncated = true;
          break;
        }
        const evidence = report(snapshot, failure.issueId);
        const flagged = [...evidence.held];
        const lots: OpenInvestigationLot[] = [];
        for (const lotId of flagged)
          lots.push({
            lotId,
            approvalState: await heldLotApprovalState(
              dependencies,
              site,
              snapshot,
              access,
              issue,
              evidence,
              lotId,
            ),
          });
        items.push({
          kind: "calibration",
          issueKey: issue.key,
          revision: snapshot.revision,
          counts: evidence.counts,
          flaggedLots: flagged,
          lots,
          approvalState: combineApprovalStates(lots.map(({ approvalState }) => approvalState)),
        });
      }
    }
  } catch (error: unknown) {
    if (!(error instanceof EvidenceUnavailable)) throw error;
    items.length = 0;
    truncated = false;
  }

  if (!truncated) {
    const seenReviewIssues = new Set<string>();
    let cursor: { caseId: string; caseKey: string } | undefined;
    try {
      while (!truncated) {
        const page = await dependencies.db.listImportedCases(site, settings.projectId, cursor);
        for (const entry of page.cases) {
          if (truncated) break;
          const saved = await dependencies.db.getImportedCase(site, settings.projectId, entry.caseId);
          if (!saved) continue;
          const pending: (CaseReview & { issueId: string })[] = [];
          for (const review of saved.reviews) {
            if (!review.issueId || seenReviewIssues.has(review.issueId)) continue;
            seenReviewIssues.add(review.issueId);
            pending.push({ ...review, issueId: review.issueId });
          }
          const issues = new Map<string, JiraIssue>();
          await pooled(
            pending.map((review) => review.issueId),
            async (issueId) => {
              try {
                issues.set(issueId, await readEvidenceIssue(dependencies.user, settings.projectId, issueId));
              } catch (error: unknown) {
                if (!(error instanceof EvidenceUnavailable)) throw error;
              }
            },
          );
          for (const review of pending) {
            if (truncated) break;
            const issue = issues.get(review.issueId);
            if (!issue || !jiraKey.test(issue.key)) continue;
            const ref = extractCaseReviewRef(issue);
            if (!ref || ref.caseId !== entry.caseId || ref.calibrationId !== review.calibrationId) continue;
            const evaluated = evaluateImportedCase(
              parseCase(saved.json),
              saved.policy,
              review.calibrationId,
            );
            if (!evaluated.report) continue;
            if (items.length >= MAX_OPEN_INVESTIGATIONS) {
              truncated = true;
              break;
            }
            const evidence = evaluated.report;
            const reviewState =
              review.revision !== saved.revision ||
              review.reportHash !== evidence.hash ||
              (ref.revision !== undefined && ref.revision !== saved.revision) ||
              (ref.reportHash !== undefined && ref.reportHash !== evidence.hash) ||
              review.jiraStale ||
              issue.fields.labels.includes(CASE_REVIEW_STALE_LABEL)
                ? ("stale" as const)
                : ("current" as const);
            const flagged = [...evidence.held];
            items.push({
              kind: "imported-case-review",
              issueKey: issue.key,
              revision: saved.revision,
              counts: evidence.counts,
              flaggedLots: flagged,
              lots: flagged.map((lotId) => ({ lotId, approvalState: "none" })),
              approvalState: "none",
              releaseAuthority: false,
              reviewState,
            });
          }
        }
        if (!page.nextCursor || truncated) break;
        cursor = page.nextCursor;
      }
    } catch (error: unknown) {
      if (!(error instanceof StoragePendingError)) throw error;
    }
  }

  const nextStep = items.length === 0
    ? "No visible failed Calibration or imported case review was returned for this Jira user. Ask for the visible Jira key if the person or their Jira page shows one, or open the Lab page to review saved cases."
    : items.length === 1
      ? `Call run_lookback with issueId ${items[0].issueKey} to read its current evidence.`
      : "Ask which investigation the person means, then call run_lookback with its issueKey in issueId.";
  return {
    saved: false,
    evidenceNote,
    total: items.length,
    truncated,
    investigations: items,
    nextStep,
  };
}

export function createAgentActions(dependencies: ActionDependencies) {
  return async (tool: AgentTool, input: unknown, site: string) => {
    const value = toolInput(tool, input);
    const settings = await dependencies.db.getSettings(site);
    if (!settings) throw new EvidenceUnavailable();
    if (tool === "list_open_investigations")
      return listOpenInvestigations(dependencies, site, settings);

    const importedLookback = async (
      caseId: string,
      calibrationId: string,
      extraAssessment: Record<string, unknown>,
      continuationKeyParts: unknown[],
      reviewInfo?: {
        revision?: string;
        reportHash?: string;
        entryRevision: string;
        entryReportHash: string;
        jiraStale?: boolean;
        hasStaleLabel: boolean;
      },
      preloaded?: Awaited<ReturnType<typeof dependencies.db.getImportedCase>>,
    ) => {
      const saved =
        preloaded ??
        (await dependencies.db.getImportedCase(
          site,
          settings.projectId,
          caseId,
        ));
      if (!saved) throw new EvidenceUnavailable();
      const evaluated = evaluateImportedCase(
        parseCase(saved.json),
        saved.policy,
        calibrationId,
      );
      if (!evaluated.report) throw new EvidenceUnavailable();
      const evidence = evaluated.report;
      const continuationHash = createHash("sha256")
        .update(canonical(continuationKeyParts.concat([saved.revision, evidence.hash])))
        .digest("hex");
      if (value.hash !== undefined && value.hash !== continuationHash)
        throw appError(APP_ERROR_CODE, evidenceChanged);
      const reviewState = reviewInfo
        ? reviewInfo.entryRevision !== saved.revision ||
          reviewInfo.entryReportHash !== evidence.hash ||
          (reviewInfo.revision !== undefined &&
            reviewInfo.revision !== saved.revision) ||
          (reviewInfo.reportHash !== undefined &&
            reviewInfo.reportHash !== evidence.hash) ||
          reviewInfo.jiraStale ||
          reviewInfo.hasStaleLabel
          ? ("stale" as const)
          : ("current" as const)
        : undefined;
      let reviewAvailable = !!reviewInfo;
      for (const entry of saved.reviews) {
        if (reviewAvailable) break;
        if (entry.calibrationId !== calibrationId || !entry.issueId) continue;
        try {
          const issue = await readEvidenceIssue(dependencies.user, settings.projectId, entry.issueId);
          const ref = extractCaseReviewRef(issue);
          reviewAvailable = jiraKey.test(issue.key) &&
            ref?.caseId === caseId && ref.calibrationId === calibrationId;
        } catch (error: unknown) {
          if (!(error instanceof EvidenceUnavailable)) throw error;
        }
      }
      const assessment = {
        saved: false,
        evidenceNote,
        revision: saved.revision,
        source: "imported-case" as const,
        releaseAuthority: false as const,
        caseId,
        calibrationId,
        ...(reviewState ? { reviewState } : {}),
        ...extraAssessment,
      };
      if (tool === "list_suspect_results")
        return respondSuspects(
          assessment,
          evidence,
          value.offset,
          continuationHash,
          { imported: true, reviewAvailable },
        );
      if (tool === "run_lookback")
        return {
          ...assessment,
          continuationHash,
          nextStep: chooseDirection(rovoDirections.evidence, {
            tool: "run", imported: true, reviewAvailable, first: evidence.results[0],
          }),
          ...advisoriesFor(evidence.results, evidence.policy, evaluated.lab.instruments),
          report: evidence,
        };
      const lotId = value.lotId as string | undefined;
      const rows = evidence.results.filter((entry) =>
        value.measurementId !== undefined
          ? entry.measurementId === value.measurementId
          : entry.lot === lotId,
      );
      if (!rows.length)
        throw appError(APP_ERROR_CODE, "Choose a measurement or lot from the current evidence.");
      return {
        ...assessment,
        ...advisoriesFor(rows, evidence.policy, evaluated.lab.instruments),
        hash: evidence.hash,
        policy: evidence.policy,
        assumptions: evidence.assumptions,
        results: rows,
        nextStep: chooseDirection(rovoDirections.evidence, {
          tool: value.measurementId === undefined ? "lot" : "measurement",
          imported: true,
          reviewAvailable,
          first: rows[0],
        }),
      };
    };

    const resolveCaseUri = async (raw: string) => {
      const candidates = parseCaseUriCandidates(raw);
      if (!candidates.length) return undefined;
      await requireEvidenceBrowse(dependencies.user, settings.projectId);
      for (const candidate of candidates) {
        const saved = await dependencies.db.getImportedCase(
          site,
          settings.projectId,
          candidate.caseId,
        );
        if (saved) return { ...candidate, saved };
      }
      return { ...candidates[0], saved: undefined };
    };

    if (tool === "check_fit_for_use") {
      let resolvedCase:
        | Awaited<ReturnType<typeof resolveCaseUri>>
        | undefined;
      try {
        resolvedCase = await resolveCaseUri(value.instrumentId as string);
      } catch (error: unknown) {
        if (!(error instanceof StoragePendingError)) throw error;
      }
      if (resolvedCase?.saved) {
        const doc = parseCase(resolvedCase.saved.json);
        const evaluated = evaluateImportedCase(doc, resolvedCase.saved.policy);
        if (
          !evaluated.lab.instruments.some(
            (entry) => entry.id === resolvedCase.targetId,
          )
        )
          throw appError(APP_ERROR_CODE, "Choose a recorded instrument from this lab.");
        const at =
          value.at === undefined
            ? dependencies.now()
            : parseWhatIf({ pinnedOnset: value.at }).pinnedOnset!;
        const fit = evaluateFitForUse(
          evaluated.lab,
          resolvedCase.targetId,
          at,
          evaluated.failedCalibrationIds,
          (calId) => evaluated.reports.get(calId)!,
          undefined,
          undefined,
          undefined,
          (calId) => `case:${resolvedCase.caseId}:${calId}`,
          true,
        );
        return {
          saved: false,
          evidenceNote,
          revision: resolvedCase.saved.revision,
          source: "imported-case" as const,
          releaseAuthority: false as const,
          caseId: resolvedCase.caseId,
          ...fit,
        };
      }
    } else {
      const resolvedCase = await resolveCaseUri(value.issueId as string);
      if (resolvedCase) {
        if (!resolvedCase.saved) throw new EvidenceUnavailable();
        return importedLookback(
          resolvedCase.caseId,
          resolvedCase.targetId,
          {},
          ["imported-case", site, resolvedCase.caseId, resolvedCase.targetId],
          undefined,
          resolvedCase.saved,
        );
      }
    }

    const target = tool === "check_fit_for_use" ? "" : (value.issueId as string);
    const numericTarget = numericIssueId.test(target) ? target : undefined;
    const tryImportedReview = async () => {
      const issue = await resolveReviewIssue(
        dependencies.user,
        settings.projectId,
        target,
        numericTarget,
      );
      const ref = extractCaseReviewRef(issue);
      if (!ref) return undefined;
      const saved = await dependencies.db.getImportedCase(
        site,
        settings.projectId,
        ref.caseId,
      );
      const reviewEntry = saved?.reviews.find(
        (entry) =>
          entry.calibrationId === ref.calibrationId &&
          (entry.issueId === issue.id ||
            issue.fields.labels.includes(entry.label)),
      );
      if (!saved || !reviewEntry) return undefined;
      return importedLookback(
        ref.caseId,
        ref.calibrationId,
        { issueKey: issue.key },
        ["imported-case", site, issue.id, issue.key, ref.caseId, ref.calibrationId],
        {
          revision: ref.revision,
          reportHash: ref.reportHash,
          entryRevision: reviewEntry.revision,
          entryReportHash: reviewEntry.reportHash,
          jiraStale: reviewEntry.jiraStale,
          hasStaleLabel: issue.fields.labels.includes(CASE_REVIEW_STALE_LABEL),
        },
        saved,
      );
    };
    const tryImportedReviewOnFallback = async () => {
      if (tool === "check_fit_for_use") return undefined;
      try {
        return await tryImportedReview();
      } catch (error: unknown) {
        if (error instanceof EvidenceUnavailable) return undefined;
        throw error;
      }
    };

    let access: Awaited<ReturnType<typeof authorizeLabRead>>;
    let browseChecked = false;
    const authUser: ActionDependencies["user"] = {
      issue: (id) => dependencies.user.issue(id),
      requirePermission: async (projectId, permission) => {
        await dependencies.user.requirePermission(projectId, permission);
        if (permission === "BROWSE_PROJECTS") browseChecked = true;
      },
    };
    try {
      access = await authorizeLabRead(
        dependencies.db,
        authUser,
        site,
        settings,
        undefined,
        true,
      );
    } catch (error: unknown) {
      if (browseChecked && error instanceof EvidenceUnavailable) {
        const imported = await tryImportedReviewOnFallback();
        if (imported) return imported;
      }
      throw error;
    }

    if (tool !== "check_fit_for_use" && !access.mappedRecords.length) {
      const imported = await tryImportedReview();
      if (imported) return imported;
      throw new EvidenceUnavailable();
    }

    if (
      numericTarget &&
      !access.mappedRecords.some(
        (entry) =>
          entry.issueId === numericTarget && entry.record.kind === "calibration",
      )
    ) {
      const imported = await tryImportedReview();
      if (imported) return imported;
      throw new EvidenceUnavailable();
    }

    // The caller's read covers the ticket behind a saved onset too.
    let snapshot: LabSnapshot;
    try {
      snapshot = await dependencies.service.readSnapshot(
        site,
        access.issues,
        access.readIssue,
      );
      await access.verifySnapshot(snapshot);
    } catch (error: unknown) {
      const imported = await tryImportedReviewOnFallback();
      if (imported) return imported;
      throw error;
    }
    if (snapshot.guardBandRepairs?.length) throw appError(APP_ERROR_CODE, GUARD_BAND_REPAIR);
    if (snapshot.records.some((entry) => !entry.ready))
      throw appError(APP_ERROR_CODE, "Finish saving the lab before reading its evidence.");
    const base = { saved: false, evidenceNote, revision: snapshot.revision };
    if (tool === "check_fit_for_use") {
      const instrumentId = value.instrumentId as string;
      if (!snapshot.lab.instruments.some((entry) => entry.id === instrumentId))
        throw appError(APP_ERROR_CODE, "Choose a recorded instrument from this lab.");
      const at =
        value.at === undefined
          ? dependencies.now()
          : parseWhatIf({ pinnedOnset: value.at }).pinnedOnset!;
      const fit = evaluateFitForUse(
        snapshot.lab,
        instrumentId,
        at,
        snapshot.failures.map((failure) => failure.id),
        (calId) => {
          const failure = snapshot.failures.find((entry) => entry.id === calId)!;
          return report(snapshot, failure.issueId);
        },
        (kind, id) => {
          const mapping = snapshot.records.find(
            (entry) => entry.record.kind === kind && entry.record.data.id === id,
          );
          return mapping?.issueId
            ? access!.issues.get(mapping.issueId)?.fields.status.name
            : undefined;
        },
        snapshot.settings,
        snapshot.onsetReapprovalIds,
        (calibrationId) =>
          snapshot.failures.find((failure) => failure.id === calibrationId)
            ?.issueKey,
      );
      return {
        ...base,
        ...fit,
      };
    }
    const matches = numericTarget
      ? [access.issues.get(numericTarget)]
      : [...access.issues.values()].filter(
          (issue) => issue.key.toUpperCase() === target.toUpperCase(),
        );
    let calibrationItem = matches[0];
    if (
      matches.length !== 1 ||
      !calibrationItem ||
      !jiraKey.test(calibrationItem.key) ||
      !snapshot.failures.some((failure) => failure.issueId === calibrationItem!.id)
    ) {
      const imported = await tryImportedReview();
      if (imported) return imported;
      throw new EvidenceUnavailable();
    }

    const evidence = report(snapshot, calibrationItem.id);
    const calibrationPanelVisible = panelVisible(calibrationItem, "calibration");
    const hasEvidenceLink = snapshot.records.some(({ issueId, issueKey, record }) =>
      issueId === calibrationItem.id && record.kind === "calibration" && !!issueKey);
    const visibleLotPanels = new Set(snapshot.records.flatMap(({ issueId, record }) =>
      record.kind === "lot" && issueId && panelVisible(access.issues.get(issueId), "lot")
        ? [record.data.id] : []));
    const continuationHash = createHash("sha256")
      .update(canonical([
        site,
        calibrationItem.id,
        calibrationItem.key,
        snapshot.revision,
        evidence.hash,
      ]))
      .digest("hex");
    const calibrationId = snapshot.failures.find(({ issueId }) => issueId === calibrationItem.id)?.id;
    const needsOnsetReapproval =
      !!calibrationId && !!snapshot.onsetReapprovalIds?.includes(calibrationId);
    const assessment = {
      ...base,
      issueKey: calibrationItem.key,
      ...(needsOnsetReapproval ? { onsetNote: ONSET_REAPPROVAL } : {}),
    };
    if (
      value.hash !== undefined &&
      value.hash !== continuationHash &&
      (!numericTarget || value.hash !== evidence.hash)
    )
      throw appError(APP_ERROR_CODE, evidenceChanged);
    if (tool === "list_suspect_results")
      return respondSuspects(
        assessment,
        evidence,
        value.offset,
        continuationHash,
        {
          imported: false,
          calibrationPanelVisible,
          hasEvidenceLink,
          lotPanelsVisible: evidence.results.length > 0 &&
            evidence.results.every(({ lot }) => visibleLotPanels.has(lot)),
        },
      );
    const sample = SAMPLES["mass-v3"];
    const isMassV3 = snapshot.failures.some(
      (failure) =>
        failure.issueId === calibrationItem.id && failure.id === sample.failureId,
    );
    const hasSampleLabel = calibrationItem.fields.labels.includes(SAMPLE_LABEL);
    const verifiedMassV3 =
      isMassV3 &&
      hasSampleLabel &&
      matchesFixtureEvidence(snapshot, calibrationItem.id);
    const originalReadings = new Map(
      verifiedMassV3 ? sample.lab().measurements.map(({ id, value }) => [id, value] as const) : [],
    );
    const changedReadings = originalReadings.size
      ? evidence.results.flatMap(({ measurementId, lot, value, unit }) => {
          const before = originalReadings.get(measurementId);
          return before !== undefined && value !== before
            ? [{ measurementId, lot, before, after: value, unit }]
            : [];
        })
      : [];
    const readingComparison = changedReadings.length
      ? { changedReadings, comparisonBasis: "original fictional mass-v3 sample" }
      : { changedReadings };
    if (tool === "run_lookback") {
      return {
        ...assessment,
        continuationHash,
        nextStep: chooseDirection(rovoDirections.evidence, {
          tool: "run",
          imported: false,
          first: evidence.results[0],
          exampleLot: evidence.held[0] ?? evidence.customers[0]?.lots[0],
          calibrationKey: calibrationItem.key,
          needsOnsetReapproval,
          calibrationPanelVisible,
        }),
        ...readingComparison,
        ...advisoriesFor(evidence.results, evidence.policy, snapshot.lab.instruments),
        report: evidence,
      };
    }

    const lotId = value.lotId as string | undefined;
    const rows = evidence.results.filter((entry) =>
      value.measurementId !== undefined
        ? entry.measurementId === value.measurementId
        : entry.lot === lotId,
    );
    if (!rows.length)
      throw appError(APP_ERROR_CODE, "Choose a measurement or lot from the current evidence.");
    let release: LotRelease | undefined;
    if (lotId !== undefined) {
      const mapped = snapshot.records.find(
        (entry) =>
          entry.record.kind === "lot" && entry.record.data.id === lotId,
      );
      if (!mapped?.issueId)
        throw appError(APP_ERROR_CODE, "Choose a mapped lot from this lab.");
      // Compare Jira evidence on both reads. The snapshot restores the private
      // customer from SQL, so its lot record has a different projection.
      const recordedLot = access.issues.get(mapped.issueId)?.properties?.asfound;
      const item = await access.readIssue(mapped.issueId);
      if (
        snapshot.settings.recordsMode === "jira" &&
        canonical(item.properties?.asfound) !== canonical(recordedLot)
      )
        throw appError(APP_ERROR_CODE, evidenceChanged);
      const state = await dependencies.db.getContainment(site, mapped.issueId);
      const primaryHold = state?.hold;
      const hold = holdForSource(state, calibrationItem.id);
      for (const entry of [primaryHold, ...(state?.additionalHolds ?? [])]) {
        if (entry && !access.issues.has(entry.calibrationIssueId))
          await access.readIssue(entry.calibrationIssueId);
      }
      const marked =
        item.fields.labels.includes(HELD_LABEL) ||
        Object.hasOwn(item.properties ?? {}, "asfound-containment");
      const anyHoldRecorded =
        !!primaryHold || !!(state?.additionalHolds?.length);

      const sourceKeyOf = (calibrationIssueId: string) =>
        access.issues.get(calibrationIssueId)?.key;
      const status = item.fields.status;
      const statusName = status?.name?.trim();
      const statusId = status?.id;
      const released = isReleaseStatus(snapshot.settings, statusName ?? "", statusId);
      const observedStatus = statusName || statusId
        ? { ...(statusName ? { name: statusName } : {}), ...(statusId ? { id: statusId } : {}) }
        : null;
      const inReleaseStatus = released ? true : statusName ? false : null;
      const reports = causeReports(snapshot);
      const affectedBySource = flaggedLots(evidence).has(lotId);
      const flaggingSources = [...reports.entries()]
        .filter(([, sourceReport]) => flaggedLots(sourceReport).has(lotId))
        .map(([source]) => source);
      const recordedHolds = [primaryHold, ...(state?.additionalHolds ?? [])]
        .filter((entry) => !!entry);
      const markerMatches = !!state && holdMarkerMatches(state, item, snapshot);
      const sources = [...new Set([
        ...flaggingSources, ...recordedHolds.map(({ calibrationIssueId }) => calibrationIssueId),
      ])].map((id): SourceWork => {
        const source = holdForSource(state, id);
        const flags = flaggingSources.includes(id);
        const sourceReport = reports.get(id);
        const calIssue = access.issues.get(id);
        const fixtureValid = source?.by !== FIXTURE_HOLDER ||
          (source === primaryHold && lotId === FIXTURE_HOLD_LOT && !!calIssue &&
            matchesFixtureCalibration(calIssue, snapshot.settings.projectId, id) &&
            matchesFixtureEvidence(snapshot, id));
        const matches = matchesHoldEvidence(source, id, {
          report: sourceReport ?? null, revision: snapshot.revision,
        });
        return {
          id, key: sourceKeyOf(id) ?? id, flags, hold: source, evidence: sourceReport, fixtureValid,
          calibrationPanelVisible: panelVisible(calIssue, "calibration"),
          unfinishedByHolder: matches && !!source && !source.ready && !source.signer &&
            source.by !== FIXTURE_HOLDER && source.by !== "asfound-erased-holder",
          kind: chooseDirection(rovoDirections.source, {
            flags, hold: source, matches, fixtureValid,
            reportHasLot: !!sourceReport?.lots.some(({ lot }) => lot === lotId),
            markerMatches,
          }),
        };
      });
      const work = sources.filter(({ kind }) => kind !== "current");
      const primary = primaryHold && sources.find(({ id }) => id === primaryHold.calibrationIssueId);
      const orphan = !primaryHold && marked;
      let validLot = false;
      try {
        validLot = matchesLotIssue(item, snapshot.settings.projectId, lotId);
      } catch {
        // A malformed lot cannot support a Containment action.
      }
      const invalidInterruption = work.some(({ kind, hold: source, evidence: sourceReport }) =>
        (kind === "resume" && source === primaryHold && !item.fields.labels.includes(HELD_LABEL)) ||
        (kind === "repair" && source?.by === FIXTURE_HOLDER && !source.ready &&
          !!source.signer && source.signer !== source.by &&
          matchesHoldEvidence(source, source.calibrationIssueId, {
            report: sourceReport ?? null, revision: snapshot.revision,
          })));
      const remainingHolds = recordedHolds.slice(1);
      const promotedHold = remainingHolds.find(({ calibrationIssueId }) => flaggingSources.includes(calibrationIssueId)) ??
        remainingHolds[0];
      const unmapped = sources.some(({ id, key, kind }) => {
        const mapping = snapshot.records.find(({ issueId, record }) => issueId === id && record.kind === "calibration");
        const needsEvidenceLink =
          (kind !== "clear" && (kind !== "current" || id === primary?.id)) ||
          (primary?.kind === "clear" && id === promotedHold?.calibrationIssueId);
        return !jiraKey.test(key) || !mapping || (needsEvidenceLink && !mapping.issueKey);
      });
      const blocked =
        !validLot || (state && (state.lotId !== lotId || state.lotIssueId !== mapped.issueId))
          ? "The hold or work item does not match this lot. Verify its Containment mapping before changing it."
          : state?.releaseCheck
            ? "A workflow protection check is unconfirmed. Verify the lot's workflow protection before changing it."
            : invalidInterruption || unmapped || (!primaryHold && anyHoldRecorded) ||
              new Set(recordedHolds.map(({ calibrationIssueId }) => calibrationIssueId)).size !== recordedHolds.length
              ? "The lot's recorded hold or source mapping requires reconciliation before any Containment action."
              : undefined;
      const renewal = work.find(({ kind }) => kind === "renew");
      const historical = work.find(({ kind }) => kind === "clear");
      const resumable = work.some(({ kind }) => kind === "resume");
      const otherHold = !blocked && !orphan && affectedBySource && !hold && primary &&
        (work.length === 1 || (primary.kind === "clear" && !markerMatches)) ? primary : undefined;
      const stale = renewal ?? historical;
      const lotApprovalState: ApprovalState =
        blocked || orphan ? "repair"
        : !markerMatches && primary?.kind === "resume" ? "approval-interrupted"
        : primary && !markerMatches && (primary.kind !== "clear" || work.some(({ kind }) => kind !== "clear")) ? "repair"
        : stale ? (stale.hold?.signer ? "expired" : "stale-hold")
        : resumable ? "approval-interrupted"
        : work.some(({ kind }) => kind === "repair") ? "repair"
        : !primary ? "none"
        : work.length ? "awaiting"
        : "current";
      const approvalState = otherHold ? "different-source" : lotApprovalState;
      const conflicts: ReleaseConflict[] = [];
      const addConflict = (code: string, detail: string, source?: SourceWork) => {
        conflicts.push({
          code, detail,
          ...(source ? { sourceCalibrationId: source.id, sourceIssueKey: source.key } : {}),
        });
      };
      const evidenceOnly = inReleaseStatus !== false || !!blocked;
      if (orphan)
        addConflict("jira-marker-without-sql-hold",
          evidenceOnly ? "The Jira hold marker has no authoritative SQL hold."
            : "The Jira hold marker has no authoritative SQL hold; repair containment before release.",
          sources.find(({ kind }) => kind === "hold"));
      if (blocked) {
        const mismatch = state && (state.lotId !== lotId || state.lotIssueId !== mapped.issueId);
        addConflict(mismatch ? "hold-lot-mismatch" : "containment-unavailable",
          mismatch ? "The recorded hold does not match this lot." : blocked, primary);
      }
      if (!blocked && !orphan && primary && !markerMatches && primary.kind !== "resume" && primary.kind !== "clear")
        addConflict("jira-marker-differs",
          evidenceOnly ? "The Jira hold marker differs from the authoritative evidence."
            : "The Jira hold marker differs from the authoritative evidence; repair containment before release.", primary);
      if (!orphan) {
        for (const source of work) {
          const { id, kind, hold: recorded } = source;
          const queried = id === calibrationItem.id;
          if (kind === "clear" || kind === "renew") {
            const upgrade = kind === "renew" && recorded && calculationUpgradeReason(recorded);
            if (upgrade) {
              addConflict("calculation-semantics-changed", upgrade.trim(), source);
            } else if (queried && kind === "clear") {
              addConflict("historical-hold", "This source no longer flags the lot, and its historical hold is still recorded.", source);
            } else if (queried && kind === "renew") {
              addConflict("evidence-changed", "The recorded hold is for different or stale evidence.", source);
            } else {
              addConflict("other-hold-stale", "Another Calibration hold on this lot is for different or stale evidence.", source);
            }
          } else if (kind === "resume") {
            addConflict("approval-interrupted",
              "A second-person approval was started but has not finished.", source);
          } else if (kind === "repair") {
            const secondary = source.id !== primary?.id;
            const detail = secondary ? "A secondary hold on this lot requires containment repair."
              : "A completed, different-person approval is missing.";
            if (recorded?.by === FIXTURE_HOLDER && recorded.ready && recorded.signer !== recorded.by) {
              const anotherRecordedHold = !queried && !!hold;
              addConflict(secondary || anotherRecordedHold ? "other-hold-repair" : "fixture-hold-invalid", secondary
                ? detail : "The fictional hold no longer matches the sample evidence. A human hold is required.", source);
            } else if (secondary && !queried) {
              addConflict("other-hold-repair", detail, source);
            } else {
              if (!recorded?.ready) addConflict("hold-not-ready", detail, source);
              if (recorded?.signer && recorded.signer === recorded.by)
                addConflict("self-approval-by-holder", detail, source);
            }
          } else if (kind === "approve") {
            addConflict(queried ? "second-person-approval-missing" : "other-hold-awaiting",
              queried ? "A completed, different-person approval is missing."
                : "Another Calibration hold on this lot is awaiting second-person approval.", source);
          } else if (kind === "hold" && queried && otherHold) {
            addConflict("hold-other-source", "The recorded hold belongs to a different Calibration.", otherHold);
          } else if (kind === "hold" && !queried) {
            addConflict("other-calibration-unapproved",
              "Another failed Calibration also flags this lot and lacks a hold and second-person approval.", source);
          }
        }
      }
      const requirement = [
        marked || anyHoldRecorded
          ? flaggingSources.length
            ? "Release needs second-person approval of current evidence by someone other than the person who placed the hold."
            : "No failed Calibration currently flags this lot."
          : "No hold recorded; the workflow gate must check current release eligibility.",
        ...new Set(conflicts.map(({ detail }) => detail)),
        ...(approvalState === "current"
          ? ["Second-person approval is recorded; the workflow gate must still check current release eligibility."]
          : []),
      ].join(" ");
      const currentEvidence = {
        hash: evidence.hash,
        revision: snapshot.revision,
        calculationSemanticsVersion: evidence.calculationSemanticsVersion,
      };
      const staleReason = hold && !matchesHoldEvidence(hold, calibrationItem.id, {
        report: evidence, revision: snapshot.revision,
      }) ? staleEvidenceReason(hold, evidence, snapshot.revision) : undefined;
      const holds: ReleaseHoldSummary[] = [];
      const describeHold = (
        entry: NonNullable<ContainmentRecord["hold"]>,
        role: "primary" | "additional",
      ): ReleaseHoldSummary => {
        const sourceKey = sourceKeyOf(entry.calibrationIssueId);
        const sourceReport =
          entry.calibrationIssueId === calibrationItem.id
            ? evidence
            : reports.get(entry.calibrationIssueId);
        const matchesCurrentEvidence = matchesHoldEvidence(
          entry,
          entry.calibrationIssueId,
          { report: sourceReport ?? null, revision: snapshot.revision },
        );
        const holdStaleReason =
          sourceReport && !matchesCurrentEvidence
            ? staleEvidenceReason(
                entry,
                sourceReport,
                snapshot.revision,
                `The ${role} hold for ${sourceKey ?? entry.calibrationIssueId} covers earlier evidence`,
              )
            : undefined;
        const flagsLot = sourceReport
          ? flaggedLots(sourceReport).has(lotId)
          : undefined;
        return {
          role,
          sourceCalibrationId: entry.calibrationIssueId,
          ...(sourceKey ? { sourceIssueKey: sourceKey } : {}),
          holder:
            entry.by === FIXTURE_HOLDER
              ? "fictional-sample-technician"
              : "jira-user",
          secondPersonApproval: !entry.signer
            ? "missing"
            : entry.signer === entry.by
              ? "same-person"
              : "recorded",
          ready: entry.ready,
          matchesCurrentEvidence,
          ...(flagsLot === undefined ? {} : { flagsLot }),
          recorded: {
            hash: entry.hash,
            revision: entry.revision,
            calculationSemanticsVersion: entry.calculationSemanticsVersion ?? 1,
          },
          ...(holdStaleReason ? { staleReason: holdStaleReason } : {}),
        };
      };
      if (state?.hold) holds.push(describeHold(state.hold, "primary"));
      for (const entry of state?.additionalHolds ?? [])
        holds.push(describeHold(entry, "additional"));
      const baseline =
        verifiedMassV3 && hold
          ? approvalBaseline(snapshot, hold.hash)
          : undefined;
      let reviewChanges: ReleaseReviewChanges | undefined;
      if (baseline && hold) {
        const beforeFlagged = flaggedLots(baseline);
        const afterFlagged = flaggedLots(evidence);
        const reviewCount = (value: LookBackReport, lot: string) =>
          value.results.filter((row) => row.lot === lot && flagged(row)).length;
        const lots = [
          ...new Set([
            ...baseline.results.map((row) => row.lot),
            ...evidence.results.map((row) => row.lot),
          ]),
        ].sort();
        reviewChanges = {
          basis: "original fictional mass-v3 sample",
          previous: {
            hash: baseline.hash,
            revision: hold.revision,
            counts: baseline.counts,
            customers: baseline.customers,
            held: baseline.held,
          },
          current: {
            hash: evidence.hash,
            revision: snapshot.revision,
            counts: evidence.counts,
            customers: evidence.customers,
            held: evidence.held,
          },
          totalsUnchanged: canonical(baseline.counts) === canonical(evidence.counts),
          customersLeftReview: baseline.customers.filter(
            ({ customer }) =>
              !evidence.customers.some((entry) => entry.customer === customer),
          ),
          customersJoinedReview: evidence.customers.filter(
            ({ customer }) =>
              !baseline.customers.some((entry) => entry.customer === customer),
          ),
          customersStillOnReview: evidence.customers.filter(({ customer }) =>
            baseline.customers.some((entry) => entry.customer === customer),
          ),
          lotsLeftReview: [...beforeFlagged]
            .filter((lot) => !afterFlagged.has(lot))
            .sort(),
          lotsJoinedReview: [...afterFlagged]
            .filter((lot) => !beforeFlagged.has(lot))
            .sort(),
          lotsWithChangedReviewCount: lots
            .map((lot) => ({
              lot,
              before: reviewCount(baseline, lot),
              after: reviewCount(evidence, lot),
            }))
            .filter(({ before, after }) => before !== after),
        };
      }
      const destination = snapshot.settings.releaseStatus ?? LEGACY_RELEASE_STATUS;
      const fictionalHolder = (hold ?? primaryHold)?.by === FIXTURE_HOLDER;
      const customerText = (entries: LookBackReport["customers"]) =>
        entries
          .map(({ customer, lots }) => `${customer} (${lots.join(", ")})`)
          .join(", ");
      const changes: string[] = [];
      if (reviewChanges) {
        if (reviewChanges.customersLeftReview.length)
          changes.push(
            `${customerText(reviewChanges.customersLeftReview)} left the customer review list`,
          );
        if (reviewChanges.customersJoinedReview.length)
          changes.push(
            `${customerText(reviewChanges.customersJoinedReview)} joined the customer review list`,
          );
        if (reviewChanges.lotsLeftReview.length)
          changes.push(
            `lots ${reviewChanges.lotsLeftReview.join(", ")} left the flagged lot list`,
          );
        if (reviewChanges.lotsJoinedReview.length)
          changes.push(
            `lots ${reviewChanges.lotsJoinedReview.join(", ")} joined the flagged lot list`,
          );
        if (changedReadings.length)
          changes.push(
            `changed readings: ${changedReadings
              .map(
                ({ measurementId, lot, before, after, unit }) =>
                  `${measurementId} (${lot}) ${before} to ${after} ${unit}`,
              )
              .join("; ")}`,
          );
        if (reviewChanges.totalsUnchanged)
          changes.push(
            `overall counts are unchanged (${Object.entries(reviewChanges.current.counts)
              .map(([name, count]) => `${name}: ${count}`)
              .join(", ")})`,
          );
      }

      const lotDetails = [
        ...(sources.length === 1 && primary?.hold && primary.evidence && holds[0]?.staleReason
          ? [staleEvidenceReason(primary.hold, primary.evidence, snapshot.revision)]
          : holds.flatMap(({ staleReason: reason }) => reason ? [reason] : [])),
        ...work.flatMap(({ kind, id, key }) => kind === "repair" && id !== primary?.id
          ? [`The secondary hold for ${key} requires containment repair.`] : []),
      ];
      const requiredAction = chooseDirection(rovoDirections.lot, {
        lotId, lotKey: item.key,
        status: inReleaseStatus === true ? "released" : inReleaseStatus === false ? "unreleased" : "unknown",
        destination, revision: snapshot.revision,
        ...(snapshot.settings.approverGroup ? { approverGroup: snapshot.settings.approverGroup } : {}),
        primary, sources, work, blocked, orphan, markerMatches, approvalState: lotApprovalState,
        lotPanelVisible: panelVisible(item, "lot"),
        details: [...new Set(lotDetails)], changes,
      });
      release = {
        issueKey: item.key,
        observedStatus,
        inReleaseStatus,
        held: marked || anyHoldRecorded,
        sqlHoldRecorded: anyHoldRecorded,
        jiraHoldMarkerPresent: marked,
        fictionalHolder,
        approvalState,
        requirement,
        destination,
        approvalMatch: {
          recorded: hold
            ? {
                hash: hold.hash,
                revision: hold.revision,
                calculationSemanticsVersion:
                  hold.calculationSemanticsVersion ?? 1,
              }
            : null,
          current: currentEvidence,
          hashMatches: !!hold && hold.hash === evidence.hash,
          revisionMatches: !!hold && hold.revision === snapshot.revision,
          calculationSemanticsMatches:
            !!hold &&
            (hold.calculationSemanticsVersion ?? 1) ===
              evidence.calculationSemanticsVersion,
          ...(staleReason ? { staleReason } : {}),
        },
        ...(reviewChanges ? { reviewChanges } : {}),
        affectedBySource,
        holds,
        conflicts,
        requiredAction,
      };
    }
    return {
      ...assessment,
      ...readingComparison,
      ...advisoriesFor(rows, evidence.policy, snapshot.lab.instruments),
      hash: evidence.hash,
      policy: evidence.policy,
      assumptions: evidence.assumptions,
      results: rows,
      ...(release
        ? { release }
        : {
            nextStep: chooseDirection(rovoDirections.evidence, {
              tool: "measurement", imported: false, first: rows[0],
              calibrationPanelVisible,
              hasEvidenceLink,
              lotPanelsVisible: visibleLotPanels.has(rows[0].lot),
            }),
          }),
    };
  };
}
