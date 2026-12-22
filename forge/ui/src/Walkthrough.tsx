import { useLayoutEffect, useRef, useState } from "react";
import { walkthroughState, type State } from "./walkthrough-state.ts";
import type { LabView } from "../../src/service.ts";
import type { PanelData } from "./Panel.tsx";

const labels: Record<State, string> = {
  done: "Done", current: "This step", next: "Next", unknown: "Unknown",
  earlier: "Earlier", elsewhere: "In failed calibration", check: "Check in Jira", checking: "Checking",
};
let dismissedInSession = false;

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
  const previous = useRef<ReturnType<typeof walkthroughState>>();
  const progress = available && data ? walkthroughState(data, mode) : busy ? previous.current : undefined;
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
    <section className="walkthrough" aria-label="Guided walkthrough" aria-busy={busy}>
      <div className="toolbar">
        <p>Guided walkthrough</p>
        <button type="button" ref={toggle} onClick={toggleWalkthrough}>Dismiss walkthrough</button>
      </div>
      <div aria-live="polite">
        <p className="walkthrough-action">
          {progress.headline ?? `Step ${progress.current.number} of 7: ${progress.current.label}. Next action: ${progress.current.action}`}
        </p>
        <div className="walkthrough-recovery">
          {progress.recoveries.map((recovery) => (
            <div key={recovery.deviation} role="note" data-deviation={recovery.deviation}>
              <p><strong>{recovery.title}.</strong> Still possible: {recovery.possible}</p>
              {recovery.next === progress.nextAction ? null : <p>Next: {recovery.next}</p>}
              <p>Not established by this view: {recovery.unknown}</p>
            </div>
          ))}
        </div>
      </div>
      <details>
        <summary>Show all steps</summary>
        <ol>
          {progress.steps.map((step) => (
            <li key={step.id} value={step.number} data-step={step.id} data-state={busy ? "checking" : step.state}
              aria-current={!progress.headline && step.id === progress.active ? "step" : undefined}>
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
