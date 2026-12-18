import { useLayoutEffect, useRef, useState } from "react";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../../../shared/sample-lab.ts";
import type { OnsetCalibration } from "../../src/records.ts";
import type { LabView } from "../../src/service.ts";
import type { PanelData } from "./Panel.tsx";

type State = "done" | "current" | "next" | "unknown";
type Fact = boolean | undefined;
type Step = { id: string; label: string; fact: Fact; action: string };
const labels: Record<State, string> = {
  done: "Done", current: "Current", next: "Next", unknown: "Unknown",
};

function walkthrough(data: LabView | PanelData) {
  const sample = SAMPLES["mass-v3"];
  const lot = "lotContext" in data ? data.lotContext : undefined;
  const source = lot?.sources.find(({ calibrationId }) => calibrationId === sample.failureId);
  if (lot ? lot.lotId !== "GP-26Q4" || !source :
    !data.failures.some(({ id }) => id === sample.failureId) ||
      ("calibrationId" in data && data.calibrationId !== sample.failureId))
    return;
  const lookback = "lookBacks" in data
    ? data.lookBacks.find(({ failureId }) => failureId === sample.failureId)
    : undefined;
  const report = "report" in data ? data.report :
    lookback && "report" in lookback ? lookback.report : undefined;
  const hold = "containment" in data
    ? data.containment?.holds.find(({ lotId }) => lotId === "GP-26Q4")
    : undefined;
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
    ? "Under its source calibration, choose Hold, then Approve release."
    : source?.approval === "repair" || gate === "repair" || stale
      ? "Under its source calibration, choose Repair hold, then Approve release."
      : "Choose Approve release under the held source calibration.";
  const steps: Step[] = [
    {
      id: "lookback", label: "Look-back computed",
      fact: report ? true : lot ? undefined : false,
      action: "Use Open failed calibration and open its Look-back panel.",
    },
    {
      id: "held", label: "GP-26Q4 held", fact: held,
      action: "If GP-26Q4 is not yet held, choose Finish optional sample setup in Setup.",
    },
    {
      id: "proposed", label: "Approval proposed", fact: undefined,
      action: "Use Approve release; no separate release-approval proposal is exposed.",
    },
    {
      id: "approved", label: "Approval current", fact: approved,
      action: approvalAction,
    },
    {
      id: "corrected", label: "Two values corrected", fact: corrected,
      action: "Use Edit lab, CSV import, Load corrected export, Preview import, then Import 2 measurements.",
    },
    {
      id: "stale", label: "Hold or approval stale",
      fact: stale ? true : corrected === false ? false : undefined,
      action: "Review the changed evidence on GP-26Q4 before renewed approval.",
    },
    {
      id: "refused", label: "Jira release refused", fact: undefined,
      action: "Try the same release transition on GP-26Q4; this view has no receipt for that attempt.",
    },
    {
      id: "reapproved", label: "Corrected evidence approved",
      fact: corrected === undefined || approved === undefined ? undefined : renewed,
      action: renewed
        ? "Complete the actual Jira release transition, subject to Jira's other workflow rules."
        : approvalAction,
    },
  ];
  const next = stale ? "refused" : corrected === true
    ? "reapproved" : approved ? "corrected" : held ? "approved" : "held";
  const active = !report && !lot ? "lookback" : next;
  const unknown = steps.find(({ id }) => id === active)?.fact === undefined;
  return {
    steps: steps.map((step) => ({
      ...step,
      state: (step.fact === undefined ? "unknown" : step.fact ? "done" :
        step.id === active ? "current" : "next") as State,
    })),
    active,
    action: unknown && active !== "refused"
      ? "Open the failed Calibration's Look-back, select GP-26Q4 and review its current evidence."
      : steps.find(({ id }) => id === active)!.action,
  };
}

export function Walkthrough({
  data,
  available,
}: {
  data?: LabView | PanelData;
  available: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (restoreFocus.current) {
      toggle.current?.focus();
      restoreFocus.current = false;
    }
  }, [dismissed]);
  const progress = available && data ? walkthrough(data) : undefined;
  if (!progress) return null;
  function toggleWalkthrough() {
    restoreFocus.current = true;
    setDismissed(!dismissed);
  }
  if (dismissed)
    return <button type="button" ref={toggle} onClick={toggleWalkthrough}>Show walkthrough</button>;
  return (
    <section className="walkthrough" aria-label="Hero walkthrough">
      <div className="toolbar">
        <h2>Hero walkthrough</h2>
        <button type="button" ref={toggle} onClick={toggleWalkthrough}>Dismiss walkthrough</button>
      </div>
      <p className="walkthrough-action" aria-live="polite">Next action: {progress.action}</p>
      <ol>
        {progress.steps.map((step) => (
          <li key={step.id} data-step={step.id} data-state={step.state}
            aria-current={step.id === progress.active ? "step" : undefined}>
            <div><strong>{step.label}</strong><span>{labels[step.state]}</span></div>
            <p>{step.action}</p>
          </li>
        ))}
      </ol>
      <p className="muted">From the loaded evidence, not clicks. Unknown means this view cannot confirm the step. An approval is not a release.</p>
    </section>
  );
}
