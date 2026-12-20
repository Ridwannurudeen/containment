import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  MASS_V3_ONSET_CORRECTIONS,
  massV3CorrectionPair,
  SAMPLES,
} from "../../../shared/sample-lab.ts";
import { isReleaseStatus, type OnsetCalibration } from "../../src/records.ts";
import type { CorrectionView } from "../../src/reversal.ts";
import type { LabView } from "../../src/service.ts";
import { correctedExport } from "./corrected-export.ts";
import type { PanelData } from "./Panel.tsx";

export type State = "done" | "current" | "next" | "unknown" | "earlier" | "elsewhere" | "check" | "checking";
type Fact = boolean | undefined;
type Step = { id: string; number: number; label: string; fact: Fact; action: string; earlier?: boolean; elsewhere?: boolean };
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
  const withdrawn = noticePending ? false : notice
    ? !notice.obsoleteNotice && !notice.noticeIssueId && Boolean(notice.withdrawals?.length)
    : undefined;
  const released = lot
    ? isReleaseStatus(data.settings, lot.status, lot.statusId)
    : hold ? Boolean(hold.released) : undefined;
  const mayWithdraw = notice?.obsoleteNotice?.mayWithdraw;
  const gate = hold?.gate;
  const held = source?.heldSource ?? hold?.held;
  const stale = source ? source.approval === "stale" : gate === "stale";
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
  const corrected: Fact = calibration?.savedOnset || report?.pinnedOnset ? undefined :
    pairCorrection ?? source?.heroCorrectionApplied;
  const renewed = corrected === true && approved === true;
  const approvalAction = held === false
    ? "Under its source calibration, choose Hold. A second person then chooses Approve release."
    : source?.approval === "repair" || gate === "repair" || stale
      ? "Under its source calibration, choose Repair hold, then Approve release."
      : "Choose Approve release under the held source calibration.";
  const refusalAction = "Try the release transition on GP-26Q4 in Jira: it should be refused and the lot's status stays put.";
  const checkJira = "Return to the failed calibration to check GP-26Q4's Jira status and review Customer B's notice.";
  // Evidence for recovery: readings, the saved onset and saved correction records already in this reply.
  const reading = (id: string) => data.lab.measurements.find((entry) => entry.id === id)?.value;
  const readable = data.lab.measurements.length > 0;
  const onsetDate = calibration?.savedOnset?.date ?? report?.pinnedOnset;
  const onsetSaved = Boolean(onsetDate || source?.onsetNeedsReapproval);
  const july = onsetDate === MASS_V3_JULY_ONSET;
  const onsetApplied = july && MASS_V3_ONSET_CORRECTIONS.every(([id, value]) => reading(id) === value);
  const exportOffered = correctedExport(data.lab) !== undefined;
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
  const releaseObserved = "GP-26Q4 already reached its Jira release status.";
  const noticeReview = noticePending
    ? "In the failed Calibration's Look-back, choose Resume notice for GP-26Q2."
    : mayWithdraw
      ? "In the failed Calibration's Look-back, open B's obsolete draft on GP-26Q2, then choose Withdraw draft."
      : "Review B's draft and any withdrawal in the failed Calibration's Look-back.";
  const releasedNeedsReview = released && (!renewed || noticePending || Boolean(notice?.obsoleteNotice));
  const releasedApprovalAction = approved === undefined || approved
    ? "Open the failed calibration to check the readings and approval."
    : approvalAction;
  const holdAndApproval = released
    ? "A current hold and a second-person approval"
    : "A current hold, a second-person approval and the release";
  const steps: Step[] = [
    {
      id: "lookback", number: 1, label: "Configure",
      fact: lot ? source?.hash ? true : undefined : Boolean(report),
      action: "Use Open failed calibration and open its Look-back panel. Review the computed Look-back.",
    },
    {
      id: "drafted", number: 2, label: "Draft Customer B's notice",
      fact: notice?.noticeIssueId ? true : notice && corrected === false ? false : undefined,
      earlier: Boolean(notice) && corrected === true,
      elsewhere: !notice,
      action: "In the failed Calibration's Look-back, choose Review containment, then Draft notice on GP-26Q2. Open the Jira draft and leave it unsent.",
    },
    {
      id: "approved", number: 3, label: "Approve the original hold",
      fact: corrected === true ? undefined : approved,
      earlier: (mode !== "lab" && corrected === true) || stale,
      elsewhere: mode === "lab" && approved === undefined,
      action: held === false && corrected === false
        ? "If GP-26Q4 is not yet held, return to the Configure page and choose Finish optional sample setup."
        : corrected === true || stale
          ? "This view shows current evidence. Impact record keeps both Lab revisions."
          : approvalAction,
    },
    {
      id: "corrected", number: 4, label: "Correct two values", fact: corrected,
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
      id: "refused", number: 5, label: released === false ? "Verify the refusal and withdraw the draft" : "Review Customer B's notice",
      fact: undefined,
      action: noticePending ? noticeReview : released === undefined ? checkJira : released
        ? `${noticeReview}${!mayWithdraw && approved !== true ? ` ${releasedApprovalAction}` : ""}`
        : `${refusalAction} ${noticeReview}${mayWithdraw
        ? "" : " Then, under its source calibration, choose Repair hold, then Approve release."}`,
    },
    {
      id: "reapproved", number: 6, label: released === false || (released && renewed)
        ? "Re-hold, approve and release" : "Review current approval",
      fact: inLab && corrected === false ? false :
        corrected === undefined || approved === undefined ? undefined : renewed,
      action: released === undefined ? "Open the failed calibration to check the readings and approval." : released
        ? renewed
          ? "Released in Jira. Then Preview 14 July: choose the 14 July marker in Linked onset candidates."
          : releasedApprovalAction
        : renewed
          ? "Complete the actual Jira release transition, subject to Jira's other workflow rules. Then Preview 14 July: choose the 14 July marker in Linked onset candidates."
          : approvalAction,
    },
    {
      id: "preview", number: 7, label: "Preview 14 July", fact: false,
      action: releasedNeedsReview
        ? "Review the current evidence and Customer B's notice before previewing."
        : source
          ? "Choose Open source calibration, then open Look-back and choose the 14 July marker in Linked onset candidates. Then Clear preview."
          : "After the Jira release, choose the 14 July marker in Linked onset candidates, then Clear preview.",
    },
  ];
  const next = releasedNeedsReview
    ? noticePending || notice?.obsoleteNotice || (corrected !== false && !withdrawn) ? "refused" :
      approved === true && corrected === false ? "corrected" : "reapproved"
    : inLab ? corrected === true ? "refused" : "corrected" :
    released ? "preview" :
      noticePending || (stale && !withdrawn) || mayWithdraw ? "refused" : corrected === true ? "reapproved" :
        notice && !notice.noticeIssueId ? "drafted" : approved ? "corrected" : "approved";
  const active = !report && !lot ? "lookback" : next;
  const current = steps.find(({ id }) => id === active)!;
  const resume = `Continue with step ${current.number}: ${current.label}.`;
  const calibrationPanel = mode === "panel" && !lot;
  const approvalNow = released === undefined
    ? "Review of the current readings and approval in the failed calibration."
    : released
    ? approved === true ? "GP-26Q4 has a current approval." : "A current hold and second-person approval on the corrected evidence."
    : approved === true
    ? "The release on the corrected evidence, because GP-26Q4 has a current approval."
    : "Jira's refusal on GP-26Q4 without a current approval, then a hold and a second-person approval on the corrected evidence, and the release.";
  const restore = `${calibrationPanel ? "" : "open the failed calibration, then "}choose Propose restoring the unpinned assessment. A different person then chooses Approve restoration, and the walkthrough resumes from the restored evidence.`;
  const exercise = july && exportOffered && !onsetApplied;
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
      next: `${released
        ? approved === true ? releaseObserved : releasedApprovalAction
        : approved === true
        ? "Complete the actual Jira release transition, subject to Jira's other workflow rules."
        : `Try the release transition on GP-26Q4 in Jira to see the refusal. ${approvalAction}`} To show a correction making an approval stale, use a fresh sample and approve GP-26Q4 before you correct.`,
      unknown: "An approval of the original evidence that this correction made stale. The saved correction record lists none for GP-26Q4.",
    });
  if (calibrationPanel && corrected === true && notice && !notice.noticeIssueId && !notice.obsoleteNotice &&
    !withdrawn && !noticePending &&
    !heroRecord?.notices.drafted.length && !heroRecord?.notices.withdrawn.length)
    recoveries.push({
      deviation: "skipped-notice",
      title: "No draft notice for Customer B",
      possible: `${released === false ? "The refusal, re-hold, approval and release" : "A current hold and approval"} on GP-26Q4. After the correction B leaves review, so a draft for B and its withdrawal are not part of this run.`,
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
  const approvalEvidence = stale ? "Approval is stale on the current evidence." :
    approved === undefined ? "Approval is unknown in this view." :
      approved ? "Approval is current on the loaded evidence." : "Current evidence has no approval.";
  const headline = savedOnsetRecovery
    ? `${exercise ? "Saved-onset exercise" : "Saved onset"}: ${savedOnsetRecovery.title}. ${releasedNeedsReview
      ? `${releaseObserved} ${approvalEvidence} ` : ""}Next action: ${nextAction}`
    : releasedNeedsReview
      ? `${releaseObserved} ${approvalEvidence} ${nextAction}`
      : undefined;
  return {
    steps: steps.map((step) => ({
      ...step,
      state: (step.id === "refused" ? "check" : step.fact === true ? "done" :
        step.earlier ? "earlier" : step.elsewhere ? "elsewhere" : step.fact === undefined ? "unknown" :
          step.id === active && !headline ? "current" : "next") as State,
    })),
    active,
    current,
    headline,
    nextAction,
    withdrawalState: (noticePending ? "next" : withdrawn ? "done" : mayWithdraw ? "current" :
      withdrawn === undefined ? "elsewhere" : "next") as State,
    recoveries,
  };
}
