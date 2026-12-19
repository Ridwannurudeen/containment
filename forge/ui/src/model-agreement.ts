import type { MeasurementResult, Model, Verdict } from "../../../shared/engine.ts";

/** The engine's drift models, in the order the engine evaluates them. */
export const MODELS: readonly Model[] = ["step", "linear", "bounded"];

/** One verdict every model shares, or "mixed" when any two differ. */
export type Agreement = Verdict | "mixed";

export interface Disagreement {
  measurementId: string;
  lot: string;
  shipped: boolean;
  customer?: string;
  verdicts: Record<Model, Verdict>;
}

/** How a set of results reads across every drift model, from MeasurementResult.models only. */
export interface AgreementSummary {
  results: number;
  /** Results that fail under every model. */
  robustFailures: number;
  unanimousConform: number;
  unanimousIndeterminate: number;
  mixed: number;
  /** Results that fail under at least one model. */
  failures: number;
  /** The Unknown timing (bounded) verdicts over those failures. */
  boundedOnFailures: Record<Verdict, number>;
  /** Robust failures whose recorded value did not pass at release. */
  robustNotAccepted: number;
  /** Failures that do not hold under every model, grouped by the models that fail them. */
  failingUnder: { models: Model[]; count: number }[];
  /** The mixed result ranked first by compareDisagreements; undefined when none is mixed. */
  largest?: Disagreement;
}

export function agreement(row: MeasurementResult): Agreement {
  const first = row.models[MODELS[0]].verdict;
  return MODELS.every((model) => row.models[model].verdict === first)
    ? first
    : "mixed";
}

function verdicts(row: MeasurementResult) {
  return Object.fromEntries(
    MODELS.map((model) => [model, row.models[model].verdict]),
  ) as Record<Model, Verdict>;
}

/**
 * How far apart the models sit on one result: 2 when one model says fails and
 * another says conforms, 1 for fails against indeterminate only, 0 for
 * conforms against indeterminate only (or no disagreement).
 */
export function split(row: MeasurementResult) {
  const seen = new Set(MODELS.map((model) => row.models[model].verdict));
  return seen.has("fails") ? (seen.has("conforms") ? 2 : seen.size > 1 ? 1 : 0) : 0;
}

/**
 * The most consequential disagreement comes first: the wider split (fails
 * against conforms before fails against indeterminate before conforms against
 * indeterminate), then a shipped lot before an unshipped one, then more
 * models saying fails, then the earlier reading, then the measurement id.
 */
export function compareDisagreements(a: MeasurementResult, b: MeasurementResult) {
  const fails = (row: MeasurementResult) =>
    MODELS.filter((model) => row.models[model].verdict === "fails").length;
  return (
    split(b) - split(a) ||
    Number(b.shipped) - Number(a.shipped) ||
    fails(b) - fails(a) ||
    Date.parse(a.at) - Date.parse(b.at) ||
    a.measurementId.localeCompare(b.measurementId)
  );
}

export function summariseAgreement(
  results: readonly MeasurementResult[],
): AgreementSummary {
  const counts: Record<Agreement, number> = {
    conforms: 0,
    fails: 0,
    indeterminate: 0,
    mixed: 0,
  };
  const groups = new Map<string, { models: Model[]; count: number }>();
  const mixed: MeasurementResult[] = [];
  const boundedOnFailures: Record<Verdict, number> = {
    conforms: 0,
    fails: 0,
    indeterminate: 0,
  };
  let robustNotAccepted = 0;
  for (const row of results) {
    const kind = agreement(row);
    counts[kind]++;
    if (MODELS.some((model) => row.models[model].verdict === "fails"))
      boundedOnFailures[row.models.bounded.verdict]++;
    if (kind === "fails" && !row.originallyConforming) robustNotAccepted++;
    if (kind !== "mixed") continue;
    mixed.push(row);
    const failing = MODELS.filter((model) => row.models[model].verdict === "fails");
    if (failing.length === 0) continue;
    const key = failing.join(",");
    const group = groups.get(key) ?? { models: failing, count: 0 };
    group.count++;
    groups.set(key, group);
  }
  const failingUnder = [...groups.values()].sort(
    (a, b) =>
      b.count - a.count ||
      b.models.length - a.models.length ||
      a.models.join(",").localeCompare(b.models.join(",")),
  );
  const top = [...mixed].sort(compareDisagreements)[0];
  return {
    results: results.length,
    robustFailures: counts.fails,
    unanimousConform: counts.conforms,
    unanimousIndeterminate: counts.indeterminate,
    mixed: counts.mixed,
    failures:
      counts.fails + failingUnder.reduce((total, group) => total + group.count, 0),
    failingUnder,
    boundedOnFailures,
    robustNotAccepted,
    ...(top
      ? {
          largest: {
            measurementId: top.measurementId,
            lot: top.lot,
            shipped: top.shipped,
            ...(top.customer !== undefined ? { customer: top.customer } : {}),
            verdicts: verdicts(top),
          },
        }
      : {}),
  };
}
