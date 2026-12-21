import type { LookBackReport } from "../../../shared/engine.ts";

/** Headline of the exact council wording shown wherever a released lot's stale evidence still needs review. */
export const RELEASE_ESCALATION_LABEL =
  "This lot is in a release status. Its current evidence requires review.";
/** Action summary of the exact council wording. */
export const RELEASE_ESCALATION_SUMMARY =
  "Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.";
/** Exact council wording shown wherever a released lot's stale evidence still needs review. */
export const RELEASE_ESCALATION = `${RELEASE_ESCALATION_LABEL} ${RELEASE_ESCALATION_SUMMARY}`;

/** The facts that decide a lot's or source's review guidance. */
export interface ReviewFacts {
  /** The lot issue's observed Jira status is a configured release status. */
  released: boolean;
  /** Flagged readings are still under review for this lot on the current evidence. */
  flagged: boolean;
  /** Whether the hold or approval covers the current evidence or older evidence. */
  evidence: "current" | "stale";
  /** A completed second-person signature on the hold is recorded. */
  signed: boolean;
  /** A current second-person approval covers the current evidence. */
  approved: boolean;
  /** The lot's Jira hold marker no longer matches its recorded primary hold. */
  markerMismatch?: boolean;
}

export interface ReviewGuidance {
  /** Council escalation applies: released, still flagged and stale or unapproved evidence, or its marker differs. */
  escalate: boolean;
  /** Before release, flagged stale evidence needs its hold and approval renewed. */
  renew: boolean;
  /** Stale evidence with no flagged readings left only needs its stale hold cleared. */
  clear: boolean;
  /** What covers older evidence; present only when the evidence is stale. */
  stale?: string;
}

/** One decision for escalation, renewal, stale hold clearance and stale wording. */
export function reviewGuidance({ released, flagged, evidence, signed, approved, markerMismatch = false }: ReviewFacts): ReviewGuidance {
  const stale = evidence === "stale";
  return {
    escalate: released && ((flagged && (stale || !approved)) || markerMismatch),
    renew: stale && flagged && !released,
    clear: stale && !flagged && !(released && markerMismatch),
    ...(stale
      ? { stale: signed ? "Approval is stale on the current evidence." : "The hold covers older evidence." }
      : {}),
  };
}

/** True when the look-back still flags this lot (shipped customer or held lot). */
export function reportFlagsLot(
  report: Pick<LookBackReport, "held" | "customers">,
  lotId: string,
): boolean {
  return report.held.includes(lotId) ||
    report.customers.some(({ lots }) => lots.includes(lotId));
}
