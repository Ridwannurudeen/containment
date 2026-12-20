import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  MASS_V3_ONSET_CORRECTIONS,
  MASS_V3_ORIGINAL_HASH,
  massV3CorrectionPair,
  SAMPLES,
} from "../../../shared/sample-lab.ts";
import { isReleaseStatus, type OnsetCalibration } from "../../src/records.ts";
import type { CorrectionView } from "../../src/reversal.ts";
import type { LabView } from "../../src/service.ts";
import { correctedExport } from "./corrected-export.ts";
import { reportFlagsLot, reviewGuidance } from "./escalation.ts";
import type { PanelData } from "./Panel.tsx";

export type State = "done" | "current" | "next" | "unknown" | "earlier" | "elsewhere" | "check" | "checking";
type Fact = boolean | undefined;
type StepId = "lookback" | "drafted" | "approved" | "corrected" | "refused" | "reapproved" | "preview";
type Step = { id: StepId; number: number; label: string; action: string };
type Draft = "none" | "open" | "withdrawn" | "interrupted";

export function walkthroughTable(input: {
  mode: "panel" | "lab";
  hasLotContext: boolean;
  lookback: Fact;
  released: Fact;
  approved: Fact;
  stale: boolean;
  restricted: boolean;
  corrected: Fact;
  originalEvidence: boolean;
  originalReport: Fact;
  draft: Draft;
  noticeEvidence: "readable" | "unavailable" | "unverified";
  draftVisible: boolean;
  obsolete: boolean;
  mayWithdraw: boolean;
  onset: "unpinned" | "exercise" | "applied" | "saved";
}) {
  const { mode, hasLotContext, lookback, released, approved, stale, restricted, corrected,
    originalEvidence, originalReport, noticeEvidence, draftVisible, obsolete, mayWithdraw, onset } = input;
  const draft = noticeEvidence === "readable" ? input.draft : "unknown";
  const withdrawable = draft === "open" && mayWithdraw;
  const noticeAction = draft === "interrupted" ? "reconcile" :
    draft === "unknown" ? "verify" : withdrawable ? "withdraw" : "review";
  const calibrationPanel = mode === "panel" && !hasLotContext;
  const renewed = corrected === true && approved === true;
  const noticeSettled = draft === "none" || draft === "withdrawn";
  const reviewNotice = draft === "interrupted" || obsolete ||
    (corrected !== false && !noticeSettled && (released === true || (calibrationPanel && draft === "unknown")));
  const preview = renewed && noticeSettled && onset === "unpinned" && released !== undefined
    ? hasLotContext ? "source" : "marker"
    : "defer";
  const transition = released === false
    ? approved === false ? "refusal" : renewed ? "release" : "none"
    : "none";
  const checkReleaseOutcome = transition === "refusal";
  const releasedNeedsReview = released === true && (!renewed || (reviewNotice && onset === "unpinned"));

  // The first matching row selects the current step. The final row covers original
  // evidence without approval and views that cannot confirm which readings are loaded.
  const routes: [boolean, StepId][] = [
    [!hasLotContext && lookback !== true, "lookback"],
    [mode === "lab", corrected === true ? "refused" : "corrected"],
    [reviewNotice, "refused"],
    [released === true && preview !== "defer", "preview"],
    [stale && draft !== "withdrawn", "refused"],
    [corrected === true, "reapproved"],
    [calibrationPanel && draft === "none" && corrected === false, "drafted"],
    [approved === true, "corrected"],
    [released === true, "reapproved"],
    [true, "approved"],
  ];
  const active = routes.find(([match]) => match)![1];

  // Facts for every display row and the withdrawal substep use the same inputs as routing.
  const steps: Record<StepId, State> = {
    lookback: lookback === true ? "done" : lookback === undefined ? "unknown" : "next",
    drafted: noticeEvidence === "unverified" && calibrationPanel ? "unknown" :
      noticeEvidence === "readable" && draftVisible ? "done" :
      !calibrationPanel ? "elsewhere" :
        corrected === true ? "earlier" : corrected === false ? "next" : "unknown",
    approved: restricted ? "unknown" : corrected === false && originalReport === true && originalEvidence && approved === true ? "done" :
      (mode !== "lab" && corrected === true) || stale ? "earlier" :
        mode === "lab" && approved === undefined ? "elsewhere" :
          approved === false ? "next" : "unknown",
    corrected: corrected === true ? "done" : corrected === false ? "next" : "unknown",
    refused: "check",
    reapproved: renewed ? "done" : mode === "lab" && corrected === false ? "next" :
      corrected === undefined || approved === undefined ? "unknown" : "next",
    preview: "next",
  };
  const withdrawal: Record<Draft | "unknown", State> = {
    none: calibrationPanel ? "next" : "elsewhere",
    open: withdrawable ? "current" : "next",
    withdrawn: "done",
    interrupted: "next",
    unknown: calibrationPanel ? "unknown" : "elsewhere",
  };
  return { active, steps, withdrawalState: withdrawal[draft], renewed, reviewNotice, preview,
    transition, checkReleaseOutcome, noticeAction, draft, releasedNeedsReview };
}
/** A departure from the seven-step script, read from the loaded evidence alone. */
export type Deviation =
  | "different-onset"
  | "newer-correction"
  | "corrected-before-approval"
  | "skipped-notice"
  | "reopened-corrected";
/** What the evidence still demonstrates, what to do next, and the past event this view cannot establish. */
export type Recovery = { deviation: Deviation; title: string; possible: string; next: string; unknown: string };

const IMPORT_ACTION = "Use Edit lab, CSV import, Load corrected export, Preview import, then Import 2 measurements.";
const LAB_IMPORT_ACTION = "Open CSV import, Load corrected export, Preview import, then Import 2 measurements.";
const list = (items: string[]) =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const reads = (pairs: readonly (readonly [string, number])[]) =>
  list(pairs.map(([id, value]) => `${id} reads ${value} mg`));

export function walkthroughState(data: LabView | PanelData, mode: "panel" | "lab") {
  const sample = SAMPLES["mass-v3"];
  const lot = "lotContext" in data ? data.lotContext : undefined;
  const source = lot?.sources.find(({ calibrationId }) => calibrationId === sample.failureId);
  if (mode === "panel" ? lot ? lot.lotId !== "GP-26Q4" || !source :
    !("calibrationId" in data) || data.calibrationId !== sample.failureId ||
      !data.failures.some(({ id }) => id === sample.failureId) :
    !data.failures.some(({ id }) => id === sample.failureId))
    return;
  const lookback = "lookBacks" in data
    ? data.lookBacks.find(({ failureId }) => failureId === sample.failureId)
    : undefined;
  const report = "report" in data ? data.report :
    lookback && "report" in lookback ? lookback.report : undefined;
  const containment = "containment" in data ? data.containment : undefined;
  const hold = containment?.holds.find(({ lotId }) => lotId === "GP-26Q4");
  const notice = containment?.holds.find(({ lotId }) => lotId === "GP-26Q2");
  const noticePending = containment?.historicalNoticeLots?.includes("GP-26Q2");
  const draft: Draft = noticePending || notice?.noticeUnresolved === "interrupted" ? "interrupted" :
    notice?.obsoleteNotice || notice?.noticeIssueId ? "open" :
      notice?.withdrawals?.length ? "withdrawn" : "none";
  const noticeEvidence = source ? source.heroNoticeResolved ? "readable" : "unavailable" :
    noticePending ? "readable" : notice?.noticeUnresolved === "unknown" ? "unverified" : notice ? "readable" : "unavailable";
  const releaseMatches = lot && isReleaseStatus(data.settings, lot.status, lot.statusId);
  const released: Fact = lot
    ? releaseMatches || lot.status.trim() ? releaseMatches : undefined
    : hold?.released;
  const mayWithdraw = notice?.obsoleteNotice?.mayWithdraw === true;
  const gate = hold?.gate;
  const held = source?.heldSource ?? hold?.held;
  const stale = source ? source.approval === "stale" : gate === "stale";
  const signed = source ? source.priorApproval === true : hold?.priorApproval === true;
  const approved: Fact = source
    ? source.approval === undefined ? undefined :
      source.approval === "current" && source.approvedSource
    : gate === undefined ? undefined : Boolean(hold?.approved && gate === "approved");
  const original = sample.lab();
  const inLab = mode === "lab";
  const editLabImport = inLab ? "Open CSV import" : "Use Edit lab, CSV import";
  const importSteps = `${editLabImport[0].toLowerCase()}${editLabImport.slice(1)}`;
  const calibration = data.lab.calibrations.find(({ id }) => id === sample.failureId) as OnsetCalibration | undefined;
  const { pair, corrected: pairCorrection } = massV3CorrectionPair(data.lab, original);
  const corrected: Fact = source?.readingsUnavailable || calibration?.savedOnset || report?.pinnedOnset ? undefined :
    pairCorrection ?? source?.heroCorrectionApplied;
  const approvalAction = held === false
    ? "Under its source calibration, choose Hold. A second person then chooses Approve release."
    : source?.approval === "repair" || gate === "repair" || stale
      ? "Under its source calibration, choose Repair hold, then Approve release."
      : "Choose Approve release under the held source calibration.";
  const checkRelease = "Try the release transition on GP-26Q4 in Jira. Check whether Jira refuses it and whether the lot's status changes.";
  const checkJira = "Return to the failed calibration to check GP-26Q4's Jira status and review Customer B's notice.";
  // Evidence for recovery: readings, the saved onset and saved correction records already in this reply.
  const reading = (id: string) => data.lab.measurements.find((entry) => entry.id === id)?.value;
  const readable = data.lab.measurements.length > 0;
  const onsetDate = calibration?.savedOnset?.date ?? report?.pinnedOnset;
  const onsetSaved = Boolean(onsetDate || source?.onsetNeedsReapproval);
  const july = onsetDate === MASS_V3_JULY_ONSET;
  const onsetApplied = july && MASS_V3_ONSET_CORRECTIONS.every(([id, value]) => reading(id) === value);
  const exportOffered = correctedExport(data.lab) !== undefined;
  const onset = onsetApplied ? "applied" : july && exportOffered ? "exercise" : onsetSaved ? "saved" : "unpinned";
  const heroOffered = exportOffered && !calibration?.savedOnset;
  const pairOriginal = pair.every(({ row, before }) => row?.value === before.value);
  const pairHero = pair.every(({ row, value }) => row?.value === value);
  const pairOther = pair.every(({ row }) => row) && !pairOriginal && !pairHero;
  const edited = original.measurements.flatMap((before) => {
    const row = data.lab.measurements.find((entry) => entry.id === before.id);
    if (!row || pair.some(({ before: { id } }) => id === before.id) ||
      (onsetApplied && MASS_V3_ONSET_CORRECTIONS.some(([id]) => id === before.id)))
      return [];
    return row.value !== before.value || row.at !== before.at || row.lot !== before.lot ||
      row.instrumentId !== before.instrumentId ? [before.id] : [];
  });
  const records = containment?.corrections ?? [];
  const changes = (record: CorrectionView, pairs: readonly (readonly [string, number])[]) =>
    pairs.every(([id, value]) => record.changes.some((change) => change.id === id && change.after === value));
  const heroIndex = records.findLastIndex((record) => changes(record, MASS_V3_CORRECTIONS));
  const heroRecord = heroIndex < 0 ? undefined : records[heroIndex];
  const newer = records.slice(heroIndex + 1).filter((record) =>
    !(july && record.changes.every(({ id }) => MASS_V3_ONSET_CORRECTIONS.some(([pairId]) => pairId === id)) &&
      changes(record, MASS_V3_ONSET_CORRECTIONS)));
  const originalEvidence = edited.length === 0 && records.length === 0 &&
    data.lab.measurements.length === original.measurements.length && original.measurements.every(({ id }) => reading(id) !== undefined);
  const decision = walkthroughTable({
    mode, hasLotContext: Boolean(lot), lookback: lot ? source?.hash ? true : undefined : Boolean(report),
    released, approved, stale, restricted: source?.readingsUnavailable === true,
    corrected, originalEvidence, originalReport: report ? report.hash === MASS_V3_ORIGINAL_HASH : undefined,
    draft, noticeEvidence, draftVisible: Boolean(notice?.noticeIssueId),
    obsolete: Boolean(notice?.obsoleteNotice), mayWithdraw, onset,
  });
  const { active, renewed, reviewNotice, preview, transition, checkReleaseOutcome, noticeAction, releasedNeedsReview } = decision;
  const releaseObserved = "GP-26Q4 already reached its Jira release status.";
  const calibrationPanel = mode === "panel" && !lot;
  const noticeReview = source && released
    ? "Choose Open source calibration, then open the failed Calibration's Look-back to review Customer B's notice before previewing."
    : noticeAction === "reconcile"
      ? noticePending
        ? "In the failed Calibration's Look-back, choose Resume notice for GP-26Q2."
        : "In the failed Calibration's Look-back, choose Draft notice on GP-26Q2 to reconcile the draft."
      : noticeAction === "withdraw"
        ? "In the failed Calibration's Look-back, open B's obsolete draft on GP-26Q2, then choose Withdraw draft."
        : noticeAction === "verify" && calibrationPanel
          ? notice?.obsoleteNotice?.withdrawalReason ??
            "Check Customer B's notice and its labels in Jira, then refresh the failed calibration."
          : "Review B's draft and any withdrawal in the failed Calibration's Look-back.";
  const checkApproval = "Open the failed calibration to check the readings and approval.";
  const releasedApprovalAction = approved === undefined || approved ? checkApproval : approvalAction;
  const reconcileNotice = noticeAction === "reconcile" || noticeEvidence === "unverified";
  const noticeStepAction = checkReleaseOutcome
    ? reconcileNotice ? `${noticeReview} ${checkRelease}` :
      `${checkRelease} ${noticeReview}${noticeAction === "withdraw"
        ? "" : " Then, under its source calibration, choose Repair hold, then Approve release."}`
    : reconcileNotice ? noticeReview :
      released === undefined ? checkJira :
        released && noticeAction !== "withdraw" && approved !== true ? `${noticeReview} ${releasedApprovalAction}` : noticeReview;
  const holdAndApproval = released === false
    ? "A current hold, a second-person approval and the release"
    : "A current hold and a second-person approval";
  const previewAction = "Then Preview 14 July: choose the 14 July marker in Linked onset candidates.";
  const releaseAction = "Complete the actual Jira release transition, subject to Jira's other workflow rules.";
  const steps: Step[] = [
    {
      id: "lookback", number: 1, label: "Configure",
      action: "Use Open failed calibration and open its Look-back panel. Review the computed Look-back.",
    },
    {
      id: "drafted", number: 2, label: "Draft Customer B's notice",
      action: noticeEvidence === "unverified" ? noticeReview :
        "In the failed Calibration's Look-back, choose Review containment, then Draft notice on GP-26Q2. Open the Jira draft and leave it unsent.",
    },
    {
      id: "approved", number: 3, label: "Approve the original hold",
      action: held === false && corrected === false
        ? "If GP-26Q4 is not yet held, return to the Configure page and choose Finish optional sample setup."
        : corrected === true || stale
          ? "This view shows current evidence. Impact record keeps both Lab revisions."
          : decision.steps.approved === "unknown" && approved === true
            ? "Approval is current on the loaded evidence. This view cannot confirm approval of the original hold."
            : approvalAction,
    },
    {
      id: "corrected", number: 4, label: "Correct two values",
      action: corrected === true
        ? pairCorrection === true
          ? `Applied: ${reads(MASS_V3_CORRECTIONS)}. Do not import the corrected export again.`
          : "The corrected export is applied. Choose Open source calibration to review the readings."
        : onsetApplied
          ? `Applied under the saved onset: ${reads(MASS_V3_ONSET_CORRECTIONS)}. Do not import the corrected export again.`
          : exportOffered
            ? inLab ? LAB_IMPORT_ACTION : IMPORT_ACTION
            : !readable
              ? "This view cannot see the readings. Open the failed calibration to check whether the two values are corrected before importing anything."
              : onsetSaved
                ? "Load corrected export is not offered under the saved onset. To run the hero exchange, first restore the unpinned assessment in the failed calibration."
                : `Load corrected export is offered only while ${reads(pair.map(({ before }) => [before.id, before.value]))}. ${editLabImport} to restore them first.`,
    },
    {
      id: "refused", number: 5,
      label: checkReleaseOutcome ? "Check release and review Customer B's notice" : "Review Customer B's notice",
      action: noticeStepAction,
    },
    {
      id: "reapproved", number: 6, label: released === false || (released && renewed)
        ? "Re-hold, approve and release" : "Review current approval",
      action: released === undefined ? checkApproval : released
        ? renewed
          ? `Released in Jira. ${preview !== "defer" ? previewAction : noticeReview}`
          : releasedApprovalAction
        : transition === "release"
          ? `${releaseAction} ${preview !== "defer" ? previewAction : noticeReview}`
          : approvalAction,
    },
    {
      id: "preview", number: 7, label: "Preview 14 July",
      action: preview === "defer"
        ? source && reviewNotice ? noticeReview : "Review the current evidence and Customer B's notice before previewing."
        : preview === "source"
          ? "Choose Open source calibration, then open Look-back and choose the 14 July marker in Linked onset candidates. Then Clear preview."
          : "After the Jira release, choose the 14 July marker in Linked onset candidates, then Clear preview.",
    },
  ];
  const current = steps.find(({ id }) => id === active)!;
  const resume = `Continue with step ${current.number}: ${current.label}.`;
  const approvalNow = released === undefined
    ? "Review of the current readings and approval in the failed calibration."
    : released
    ? approved === true ? "GP-26Q4 has a current approval." : "A current hold and second-person approval on the corrected evidence."
    : approved === true
    ? "The release on the corrected evidence, because GP-26Q4 has a current approval."
    : "Checking Jira's release response for GP-26Q4, then a hold and a second-person approval on the corrected evidence, and the release.";
  const restore = `${calibrationPanel ? "" : "open the failed calibration, then "}choose Propose restoring the unpinned assessment. A different person then chooses Approve restoration, and the walkthrough resumes from the restored evidence.`;
  const exercise = onset === "exercise";
  const recoveries: Recovery[] = [];
  if (onsetSaved)
    recoveries.push({
      deviation: "different-onset",
      title: july ? "The 14 July onset is saved" : onsetDate ? "A different onset is saved" : "An onset is saved",
      possible: onsetApplied
        ? `The saved-onset exchange is applied, so ${reads(MASS_V3_ONSET_CORRECTIONS)}. ${released === undefined
          ? "The failed calibration shows the Jira status and approval."
          : `${holdAndApproval} on this evidence remain possible.`}`
        : exercise
          ? "The saved-onset exercise, with 11 results needing review and Load corrected export offering GP-BAL03-03 and GP-BAL03-06. The hero exchange of GP-BAL01-03 and GP-BAL01-20 changes nothing under this onset."
          : `${holdAndApproval} on the saved onset's evidence. The hero figures assume the unpinned assessment.`,
      next: onsetApplied
        ? `The saved-onset exchange is applied. ${released === undefined
          ? "Return to the failed calibration to check GP-26Q4's Jira status and current approval."
          : `${released ? "Hold and approve" : "Hold, approve and release"} on this evidence if you want to show it.`} To return to the hero run, ${restore}`
        : exercise
          ? `Continue the saved-onset exercise. ${editLabImport}, Load corrected export, then Preview import, and check that the total stays at 11 and one flagged result moves from GP-26Q3 to GP-26Q4. To return to the hero run instead, ${restore}`
          : `${restore[0].toUpperCase()}${restore.slice(1)}`,
      unknown: "Whether GP-26Q4 was approved or released on the unpinned evidence before the onset was saved, because this view shows the saved onset's evidence.",
    });
  if (newer.length > 0 || edited.length > 0 || pairOther || (heroRecord && pairOriginal)) {
    const others = edited.length ? ` Also restore ${list(edited)} to the sample values.` : "";
    recoveries.push({
      deviation: "newer-correction",
      title: "A correction beyond the hero exchange",
      possible: pairHero
        ? `${holdAndApproval} on the current evidence. Approvals bind to the current evidence, so one made before the newer correction is stale. The guide's figures assume only the hero exchange.`
        : heroOffered
          ? "The hero exchange, because both readings hold their original values and Load corrected export is offered again."
          : `${holdAndApproval} on the current evidence. The hero exchange is not offered while GP-BAL01-03 and GP-BAL01-20 differ from their original values.`,
      next: pairHero
        ? edited.length
          ? `To match the guide's figures, ${importSteps} to restore ${list(edited)} to the sample values. Otherwise: ${resume}`
          : resume
        : heroOffered
          ? `${inLab ? LAB_IMPORT_ACTION : IMPORT_ACTION}${others}`
          : onsetSaved
            ? `First restore the unpinned assessment, then ${importSteps} to restore ${reads(pair.map(({ before }) => [before.id, before.value]))}.${others}`
            : `${editLabImport[0].toUpperCase()}${editLabImport.slice(1)} so that ${reads(pair.map(({ before }) => [before.id, before.value]))}, then Load corrected export.${others}`,
      unknown: `Which evidence an earlier hold or approval covered, because this view shows only the current readings${records.length ? " and the saved correction records" : ""}.`,
    });
  }
  if (calibrationPanel && corrected === true && hold && heroRecord &&
    !heroRecord.staleApprovals.some(({ lotId }) => lotId === "GP-26Q4"))
    recoveries.push({
      deviation: "corrected-before-approval",
      title: "Corrected before approval",
      possible: approvalNow,
      next: `${released === undefined ? checkJira : released
        ? approved === true ? releaseObserved : releasedApprovalAction
        : transition === "release" ? releaseAction
          : checkReleaseOutcome ? `${checkRelease} ${approvalAction}`
            : checkApproval} To show a correction making an approval stale, use a fresh sample and approve GP-26Q4 before you correct.`,
      unknown: "An approval of the original evidence that this correction made stale. The saved correction record lists none for GP-26Q4.",
    });
  if (calibrationPanel && corrected === true && decision.draft === "none" &&
    !heroRecord?.notices.drafted.length && !heroRecord?.notices.withdrawn.length)
    recoveries.push({
      deviation: "skipped-notice",
      title: "No draft notice for Customer B",
      possible: `${released === false ? "Checking Jira's release response, re-holding, approving and releasing" : "A current hold and approval"} on GP-26Q4. After the correction B leaves review, so a draft for B and its withdrawal are not part of this run.`,
      next: `Leave Withdraw draft aside. ${resume} To show the withdrawal, use a fresh sample and draft B's notice before you correct.`,
      unknown: "Whether B's notice was ever drafted. None is visible here, and a deleted or hidden draft would not show.",
    });
  if (calibrationPanel && containment && corrected === true && records.length === 0)
    recoveries.push({
      deviation: "reopened-corrected",
      title: "Correction already applied",
      possible: approvalNow,
      next: `Do not import the corrected export again. ${resume}`,
      unknown: `Whether GP-26Q4 was approved before the correction, because no saved correction record is ${containment.correctionsTruncated ? "still stored" : "loaded"} for this calibration.`,
    });
  const savedOnsetRecovery = recoveries.find(({ deviation }) => deviation === "different-onset");
  const nextAction = savedOnsetRecovery?.next ?? current.action;
  const flaggedNow = source
    ? source.readings.length > 0 && !source.clearable
    : report ? reportFlagsLot(report, "GP-26Q4") : false;
  const staleWording = stale
    ? reviewGuidance({ released: released === true, flagged: flaggedNow, evidence: "stale", signed }).stale
    : undefined;
  const approvalEvidence = staleWording ?? (approved === undefined ? "Approval is unknown in this view." :
    approved ? "Approval is current on the loaded evidence." : "Current evidence has no approval.");
  const headline = savedOnsetRecovery
    ? `${exercise ? "Saved-onset exercise" : "Saved onset"}: ${savedOnsetRecovery.title}. ${releasedNeedsReview
      ? `${releaseObserved} ${approvalEvidence} ` : ""}Next action: ${nextAction}`
    : releasedNeedsReview
      ? `${releaseObserved} ${approvalEvidence} ${nextAction}`
      : undefined;
  return {
    steps: steps.map((step) => ({
      ...step,
      state: decision.steps[step.id] === "next" && step.id === active && !headline
        ? "current" as const : decision.steps[step.id],
    })),
    active,
    current,
    headline,
    nextAction,
    withdrawalState: decision.withdrawalState,
    recoveries,
  };
}
