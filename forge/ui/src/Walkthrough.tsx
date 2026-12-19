import { useLayoutEffect, useRef, useState } from "react";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../../../shared/sample-lab.ts";
import type { OnsetCalibration } from "../../src/records.ts";
import type { LabView } from "../../src/service.ts";
import type { PanelData } from "./Panel.tsx";

type State = "done" | "current" | "next" | "unknown" | "earlier" | "elsewhere" | "check" | "checking";
type Fact = boolean | undefined;
type Step = { id: string; number: number; label: string; fact: Fact; action: string; earlier?: boolean; elsewhere?: boolean };
const labels: Record<State, string> = {
  done: "Done", current: "This step", next: "Next", unknown: "Unknown",
  earlier: "Earlier", elsewhere: "In failed calibration", check: "Check in Jira", checking: "Checking",
};
let dismissedInSession = false;

function walkthrough(data: LabView | PanelData, mode: "panel" | "lab") {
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
  const hold = "containment" in data
    ? data.containment?.holds.find(({ lotId }) => lotId === "GP-26Q4")
    : undefined;
  const notice = "containment" in data
    ? data.containment?.holds.find(({ lotId }) => lotId === "GP-26Q2")
    : undefined;
  const withdrawn = notice ? Boolean(notice.withdrawals?.length) : undefined;
  const mayWithdraw = notice?.obsoleteNotice?.mayWithdraw;
  const gate = hold?.gate;
  const held = source?.heldSource ?? hold?.held;
  const stale = source ? source.approval === "stale" : gate === "stale";
  const approved: Fact = source
    ? source.approval === undefined ? undefined :
      source.approval === "current" && source.approvedSource
    : gate === undefined ? undefined : Boolean(hold?.approved && gate === "approved");
  const original = sample.lab();
  const calibration = data.lab.calibrations.find(({ id }) => id === sample.failureId) as OnsetCalibration | undefined;
  const pair = MASS_V3_CORRECTIONS.map(([id, value]) => {
    const row = data.lab.measurements.find((entry) => entry.id === id);
    const before = original.measurements.find((entry) => entry.id === id)!;
    return { row, before, value };
  });
  const pairAvailable = !calibration?.savedOnset && !report?.pinnedOnset &&
    pair.every(({ row, before }) =>
      row && row.instrumentId === before.instrumentId && row.at === before.at &&
      row.lot === before.lot &&
      data.lab.instruments.find(({ id }) => id === row.instrumentId)?.unit === "mg",
    );
  const corrected: Fact = !pairAvailable ? undefined :
    pair.every(({ row, value }) => row!.value === value) ? true :
      pair.every(({ row, before }) => row!.value === before.value) ? false : undefined;
  const renewed = corrected === true && approved === true;
  const approvalAction = held === false
    ? "Under its source calibration, choose Hold. A second person then chooses Approve release."
    : source?.approval === "repair" || gate === "repair" || stale
      ? "Under its source calibration, choose Repair hold, then Approve release."
      : "Choose Approve release under the held source calibration.";
  const refusalAction = "Try the release transition on GP-26Q4 in Jira: it should be refused and the lot's status stays put.";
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
      action: mode === "lab" && corrected === true
        ? "Return to the failed calibration, then try the release transition on GP-26Q4 in Jira."
        : "Use Edit lab, CSV import, Load corrected export, Preview import, then Import 2 measurements.",
    },
    {
      id: "refused", number: 5, label: "Verify the refusal and withdraw the draft", fact: undefined,
      action: `${refusalAction} ${mayWithdraw
        ? "In the failed Calibration's Look-back, open B's obsolete draft on GP-26Q2, then choose Withdraw draft."
        : "Review B's draft and any withdrawal in the failed Calibration's Look-back. Then, under its source calibration, choose Repair hold, then Approve release."}`,
    },
    {
      id: "reapproved", number: 6, label: "Re-hold, approve and release",
      fact: mode === "lab" && approved === undefined ? false :
        corrected === undefined || approved === undefined ? undefined : renewed,
      action: renewed
        ? "Complete the actual Jira release transition, subject to Jira's other workflow rules. Then Preview 14 July: choose the 14 July marker in Linked onset candidates."
        : approvalAction,
    },
    {
      id: "preview", number: 7, label: "Preview 14 July", fact: false,
      action: "After the Jira release, choose the 14 July marker in Linked onset candidates, then Clear preview.",
    },
  ];
  const next = mode === "lab" ? "corrected" :
    (stale && !withdrawn) || mayWithdraw ? "refused" : corrected === true ? "reapproved" :
      notice && !notice.noticeIssueId ? "drafted" : approved ? "corrected" : "approved";
  const active = !report && !lot ? "lookback" : next;
  const current = steps.find(({ id }) => id === active)!;
  return {
    steps: steps.map((step) => ({
      ...step,
      state: (step.id === "refused" ? "check" : step.fact === true ? "done" :
        step.earlier ? "earlier" : step.elsewhere ? "elsewhere" : step.fact === undefined ? "unknown" :
          step.id === active ? "current" : "next") as State,
    })),
    active,
    current,
    withdrawalState: (withdrawn ? "done" : mayWithdraw ? "current" :
      withdrawn === undefined ? "elsewhere" : "next") as State,
  };
}

export function Walkthrough({
  data,
  available,
  busy,
  mode,
}: {
  data?: LabView | PanelData;
  available: boolean;
  busy: boolean;
  mode: "panel" | "lab";
}) {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.sessionStorage.getItem("asfound-walkthrough-dismissed") === "true";
    } catch {
      return dismissedInSession;
    }
  });
  const toggle = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const previous = useRef<ReturnType<typeof walkthrough>>();
  const progress = available && data ? walkthrough(data, mode) : busy ? previous.current : undefined;
  useLayoutEffect(() => {
    if (available && !busy) previous.current = progress;
  }, [available, busy, progress]);
  useLayoutEffect(() => {
    if (restoreFocus.current) {
      toggle.current?.focus();
      restoreFocus.current = false;
    }
  }, [dismissed]);
  if (!progress) return null;
  function toggleWalkthrough() {
    restoreFocus.current = true;
    dismissedInSession = !dismissed;
    try {
      window.sessionStorage.setItem("asfound-walkthrough-dismissed", String(dismissedInSession));
    } catch {
      setDismissed(dismissedInSession);
      return;
    }
    setDismissed(dismissedInSession);
  }
  if (dismissed)
    return <button type="button" ref={toggle} onClick={toggleWalkthrough}>Show walkthrough</button>;
  return (
    <section className="walkthrough" aria-label="Hero walkthrough" aria-busy={busy}>
      <div className="toolbar">
        <h2>Hero walkthrough</h2>
        <button type="button" ref={toggle} onClick={toggleWalkthrough}>Dismiss walkthrough</button>
      </div>
      <p className="walkthrough-action" aria-live="polite">Step {progress.current.number} of 7: {progress.current.label}. Next action: {progress.current.action}</p>
      <details>
        <summary>Show all steps</summary>
        <ol>
          {progress.steps.map((step) => (
            <li key={step.id} value={step.number} data-step={step.id} data-state={busy ? "checking" : step.state}
              aria-current={step.id === progress.active ? "step" : undefined}>
              <div>
                <strong>{step.label}</strong>
                <span>
                  {!busy && step.state === "done" &&
                    (step.id === "lookback" ? "Look-back: " : step.id === "reapproved" ? "Approval: " : "")}
                  {labels[busy ? "checking" : step.state]}
                </span>
              </div>
              <p>{step.action}</p>
              {step.id === "refused" && (
                <div data-step="withdrawn" data-state={busy ? "checking" : progress.withdrawalState}>
                  <strong>Withdraw draft</strong><span>{labels[busy ? "checking" : progress.withdrawalState]}</span>
                </div>
              )}
            </li>
          ))}
        </ol>
        <p className="muted">From the loaded evidence, not clicks. Earlier steps are not confirmed by this view. Unknown means evidence is unavailable. An approval is not a release.</p>
      </details>
    </section>
  );
}
