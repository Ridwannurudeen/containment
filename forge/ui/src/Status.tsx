import { type ReactNode } from "react";
import type { LotContext } from "../../src/service.ts";
import { date } from "./lookback.ts";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";
/** A short state label and the colour and icon that carry it. */
export interface State {
  tone: Tone;
  label: string;
}

const PATHS = {
  success: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm3.7 5.1-4.6 5-2.9-2.9 1.1-1.1 1.8 1.8 3.5-3.8z",
  warning: "M8 1.2 15.3 14H.7L8 1.2ZM7.2 5.8v4h1.6v-4H7.2Zm0 5v1.6h1.6v-1.6H7.2Z",
  danger: "M5.1 1h5.8L15 5.1v5.8L10.9 15H5.1L1 10.9V5.1L5.1 1ZM6 5 5 6l2 2-2 2 1 1 2-2 2 2 1-1-2-2 2-2-1-1-2 2-2-2Z",
  info: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.8 3h1.6v1.6H7.2V4Zm0 3h1.6v5H7.2V7Z",
  neutral: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1ZM4.5 7.2h7v1.6h-7V7.2Z",
  instrument: "M8 1a2.5 2.5 0 0 0-2.3 3.5H3.2L1.5 15h13L12.8 4.5h-2.5A2.5 2.5 0 0 0 8 1Zm0 1.5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z",
  readings: "M2 2.5h12V4H2V2.5Zm0 4.7h12v1.6H2V7.2ZM2 12h12v1.5H2V12Z",
  review: "M7 1.5a5.5 5.5 0 1 0 3.3 9.9l3.1 3.1 1.1-1.1-3.1-3.1A5.5 5.5 0 0 0 7 1.5ZM7 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z",
  lots: "M8 1 14.5 4v8L8 15 1.5 12V4L8 1Zm0 1.7L4.4 4.3 8 6l3.6-1.7L8 2.7ZM3 5.3V11l4.2 2V7.2L3 5.3Zm10 0L8.8 7.2V13l4.2-2V5.3Z",
  customers: "M8 1.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM2 14.5C2 11 4.5 9 8 9s6 2 6 5.5H2Z",
};

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path fillRule="evenodd" d={PATHS[name]} />
    </svg>
  );
}

/** A small status label: colour, icon and words together. */
export function Chip({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="chip" data-tone={tone}>
      <Icon name={tone} />
      {children}
    </span>
  );
}

/** The solid end of a state banner: the state in large type beside its icon. */
export function Plate({ state }: { state: State }) {
  return (
    <div className="plate">
      <Icon name={state.tone} />
      <strong>{state.label}</strong>
    </div>
  );
}

const outdated = (signed: boolean): State => ({
  tone: "danger",
  label: signed ? "Approval out of date" : "Hold out of date",
});

type Source = LotContext["sources"][number];

/** The state of one source calibration on its lot. */
export function sourceState(lot: LotContext, source: Source, released: boolean, escalates: boolean): State {
  const approval = source.approval ??
    (source.approvedSource && lot.approval === "current" ? "current" : undefined);
  if (approval === "stale") return outdated(source.priorApproval === true);
  if (escalates) return { tone: "danger", label: "No valid approval" };
  if (source.clearable) return { tone: "warning", label: "Hold to clear" };
  switch (approval) {
    case "current":
      return lot.releaseBlocked === false && lot.sources.length === 1
        ? { tone: "success", label: released ? "Approved and released" : "Approved" }
        : { tone: "success", label: "Approval current" };
    case "none":
      return { tone: "warning", label: "No hold yet" };
    case "repair":
      return { tone: "warning", label: "Hold needs repair" };
    case "awaiting":
      return { tone: "warning", label: "Waiting for approval" };
    case "resume-approval":
    case "approval-interrupted":
      return { tone: "warning", label: "Approval not finished" };
    default:
      return { tone: "warning", label: "Review needed" };
  }
}

/** The state of the whole lot across its sources, for lots one source banner cannot speak for. */
export function lotState(lot: LotContext, released: boolean, restricted: boolean): State {
  if (released && lot.releaseBlocked) return { tone: "danger", label: "No valid approval" };
  const stale = lot.sources.filter(({ approval }) => approval === "stale");
  if (lot.approval === "stale" || stale.length > 0)
    return outdated(stale.some(({ priorApproval }) => priorApproval === true));
  if (restricted) return { tone: "warning", label: "Not confirmed" };
  if (lot.approval === "repair") return { tone: "warning", label: "Hold needs repair" };
  if (lot.releaseBlocked) return { tone: "warning", label: "Not ready for release" };
  if (lot.sources.length > 0 || lot.held)
    return { tone: "success", label: released ? "Approved and released" : "Approved" };
  return { tone: "neutral", label: "No hold needed" };
}

/** Text with each raw timestamp shown as a date; the exact time stays in the element and its title. */
export function Dated({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\d{4}-\d\d-\d\dT[\d:.]+Z)/).map((part, index) =>
        index % 2 ? <time key={index} dateTime={part} title={part}>{date(part)}</time> : part,
      )}
    </>
  );
}
