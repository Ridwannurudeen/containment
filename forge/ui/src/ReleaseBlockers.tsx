import { useId } from "react";
import type { LotContext } from "../../src/service.ts";

type Source = LotContext["sources"][number];

export type Readiness = "met" | "blocked" | "unchecked";

export interface ReleaseStep {
  key: string;
  status: "Done" | "To do" | "Not checked";
  action: string;
  who: string;
  detail?: string;
}

const EDITOR = "Someone who can edit this lot in Jira.";
const SECOND_PERSON = "A different person from the one who placed the hold.";

// What must happen first comes first: a hold cannot be placed over a damaged
// marker, approval needs a current hold, and a stale hold clears last.
const ORDER = ["unchecked", "marker", "repair", "hold", "stale", "resume", "interrupted", "approve", "clear", "outstanding", "done"] as const;
type Kind = (typeof ORDER)[number];

function sourceStep(lot: LotContext, source: Source): { kind: Kind; step: ReleaseStep } {
  const name = source.calibrationId;
  const key = source.issueId;
  const step = (kind: Kind, action: string, who: string, detail?: string) =>
    ({ kind, step: { key, status: kind === "done" ? "Done" as const : "To do" as const, action, who, ...(detail ? { detail } : {}) } });
  const approval = source.approval ??
    (source.approvedSource && lot.approval === "current" ? "current" : undefined);
  if (approval === "current")
    return step("done", `${name}: current second-person approval covers the current evidence.`, "No action needed.");
  if (source.clearable)
    return step(
      "clear",
      `Clear the stale hold from ${name}. It no longer flags lot ${lot.lotId}.`,
      EDITOR,
      "Clear it after every other cause that still flags the lot has current approval.",
    );
  switch (approval) {
    case "none":
      return step(
        "hold",
        `Place a hold for ${name}, which flags lot ${lot.lotId} with no hold recorded.`,
        EDITOR,
        "A different person then approves the current evidence.",
      );
    case "repair":
      return step("repair", `Repair the hold for ${name} before approval.`, EDITOR);
    case "stale":
      if (lot.revision === undefined)
        return step(
          "stale",
          `Review the hold for ${name}. It is for older evidence, or its source no longer flags lot ${lot.lotId}.`,
          "Someone who can view every source calibration for this lot.",
        );
      return step(
        "stale",
        `Repair the hold for ${name}. Its approval on lot ${lot.lotId} is for older evidence, not the current evidence.`,
        EDITOR,
        "A different person then approves the current evidence again.",
      );
    case "resume-approval":
      return step("resume", `Finish the interrupted approval for ${name}.`, "You, because you started it.");
    case "approval-interrupted":
      return step("interrupted", `Finish the interrupted approval for ${name}.`, "The reviewer who started it.");
    case "awaiting":
      return step(
        "approve",
        `Approve the hold for ${name}.`,
        source.maySign ? `${SECOND_PERSON} You can approve it.` : SECOND_PERSON,
        source.signReason,
      );
    default:
      return step(
        "outstanding",
        `Review the hold and approval for ${name} against the current evidence.`,
        "A qualified person, with approval from a different person.",
      );
  }
}

/** Every visible source calibration as one ordered checklist, and what it adds up to. */
export function releaseReadiness(lot: LotContext): { readiness: Readiness; steps: ReleaseStep[] } {
  const entries = lot.sources.map((source, index) => ({ index, ...sourceStep(lot, source) }));
  const unchecked = lot.revision === undefined || lot.sources.some(({ readingsUnavailable }) => readingsUnavailable);
  if (unchecked)
    entries.push({
      index: -1,
      kind: "unchecked",
      step: {
        key: "unchecked",
        status: "Not checked",
        action: "Some source calibrations could not be checked in this view, so readiness cannot be confirmed.",
        who: "Someone who can view every source calibration for this lot.",
      },
    });
  if (lot.approval === "repair" && !lot.sources.some(({ approval }) => approval === "repair"))
    entries.push({
      index: -1,
      kind: "marker",
      step: {
        key: "marker",
        status: "To do",
        action: `Repair the Jira hold marker on lot ${lot.lotId}. It does not match a recorded hold.`,
        who: EDITOR,
      },
    });
  const open = entries.some(({ kind }) => kind !== "done" && kind !== "unchecked");
  if (lot.releaseBlocked && !open)
    entries.push({
      index: -1,
      kind: "outstanding",
      step: {
        key: "outstanding",
        status: "To do",
        action: `Release requirements for lot ${lot.lotId} are outstanding beyond the sources listed here.`,
        who: "A qualified person reviewing the lot and its source calibrations.",
      },
    });
  entries.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.index - b.index);
  const blocked = lot.releaseBlocked === true || entries.some(({ kind }) => kind !== "done" && kind !== "unchecked");
  const readiness: Readiness = blocked
    ? "blocked"
    : unchecked || lot.releaseBlocked === undefined || lot.sources.some(({ approval }) => approval === undefined)
      ? "unchecked"
      : "met";
  return { readiness, steps: entries.map(({ step }) => step) };
}

const HEADLINE: Record<Readiness, { label: string; className: string; text: string }> = {
  met: {
    label: "Evidence requirements met.",
    className: "conforms",
    text: "Every source calibration that flags this lot has current second-person approval of the current evidence.",
  },
  blocked: {
    label: "Blocked.",
    className: "fails",
    text: "These steps stand between this lot and its evidence requirements, in the order they need to happen.",
  },
  unchecked: {
    label: "Not confirmed.",
    className: "indeterminate",
    text: "Some sources could not be checked, so this summary cannot say the evidence requirements are met.",
  },
};

const STATUS_CLASS: Record<ReleaseStep["status"], string> = {
  Done: "conforms",
  "To do": "fails",
  "Not checked": "indeterminate",
};

export function ReleaseBlockers({ lot }: { lot: LotContext }) {
  const id = useId();
  const { readiness, steps } = releaseReadiness(lot);
  const headline = HEADLINE[readiness];
  const summary = readiness === "met" && lot.sources.length === 0
    ? "No source calibration flags this lot, and no hold is recorded for it."
    : headline.text;
  return (
    <section className="advisory" aria-labelledby={id} data-readiness={readiness}>
      <h2 id={id}>Release readiness for lot {lot.lotId}</h2>
      <p>
        <strong className={headline.className}>{headline.label}</strong> {summary}
      </p>
      {steps.length > 0 && (
        <ol>
          {steps.map((step) => (
            <li key={step.key}>
              <strong className={STATUS_CLASS[step.status]}>{step.status}:</strong>{" "}
              {step.action} Who acts: {step.who}
              {step.detail && <span className="muted"> {step.detail}</span>}
            </li>
          ))}
        </ol>
      )}
      <p className="muted">
        Meeting the evidence requirements is not a Jira release. Jira status {lot.status}. This summary does not
        check whether the Jira workflow enforces the release rule.
      </p>
    </section>
  );
}
