import type { Lab, LookBackReport, MeasurementResult, Model, Verdict } from "../../../shared/engine.ts";
import { MODELS, summariseAgreement } from "./model-agreement.ts";

export const ONSETS: Record<Model, string> = {
  step: "Step change",
  linear: "Gradual",
  bounded: "Unknown timing",
};

const numberFormat = new Intl.NumberFormat("en-GB", {
  maximumSignificantDigits: 12,
});
const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** Numbers as the Lab Panel shows them; shared with the Configure preview. */
export const number = (value: number) => numberFormat.format(value);

/** Reading dates as the Lab Panel shows them; shared with the Configure preview. */
export const date = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Date unavailable" : dateFormat.format(parsed);
};

/** True when the failed instrument has a calibration or check on record before its failure. */
function knownBefore({ failure }: LookBackReport, lab: Lab, calibrationId?: string) {
  const before = (entry: { instrumentId: string; at: string }) =>
    entry.instrumentId === failure.instrumentId && Date.parse(entry.at) < Date.parse(failure.at);
  return {
    calibration: lab.calibrations.some((entry) => entry.id !== calibrationId && before(entry)),
    check: (lab.checks ?? []).some(before),
  };
}

/** Which readings the look-back puts in doubt, from where its window starts. */
export function windowMeaning(report: LookBackReport, lab: Lab, calibrationId?: string) {
  if (report.exposures[0]?.from !== null)
    return "Readings that relied on it since its last calibration may carry that error.";
  return knownBefore(report, lab, calibrationId).calibration
    ? "Every earlier reading that relied on it may carry that error."
    : "No earlier calibration is on record, so every earlier reading that relied on it may carry that error.";
}

/** What a drift model assumes about the fault, in everyday words. */
export function onsetMeaning(model: Model, report: LookBackReport, lab: Lab, calibrationId?: string) {
  const known = knownBefore(report, lab, calibrationId);
  if (!report.pinnedOnset && !known.calibration && !known.check)
    return model === "bounded"
      ? "the fault could have begun at any earlier time"
      : "the error was present in every earlier reading";
  const start = report.pinnedOnset
    ? `the pinned onset, ${date(report.pinnedOnset)}`
    : "the last good check";
  return {
    step: `the fault appeared all at once, right after ${start}`,
    linear: `the fault built up steadily from ${start}`,
    bounded: `the fault could have begun at any time after ${start}`,
  }[model];
}

/**
 * What indeterminate means for these results. A result can also be
 * indeterminate because Unknown timing cannot clear it, and under that policy
 * timing is always part of the answer.
 */
export function indeterminateMeaning(results: readonly MeasurementResult[], policy: Model) {
  return policy !== "bounded" && results.every((row) =>
    row.overall !== "indeterminate" || row.models[policy].verdict === "indeterminate",
  )
    ? "too close to the limit to call."
    : "the corrected value is too close to the limit, or the answer depends on when the fault began.";
}

/** "A", "A and B", "A, B and C". */
export function list(items: string[]) {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * The engine's `flagged`: a result that needs review. The engine module
 * imports node:crypto, so the browser bundle carries this copy; a test proves
 * the two agree.
 */
export function needsReview(row: MeasurementResult) {
  return (
    row.overall === "now fails" ||
    row.overall === "indeterminate" ||
    (row.overall === "not accepted at release" && Boolean(row.madeWorse))
  );
}

/** "A", "A and B", "A, B and C". */
function listNames(values: readonly string[]) {
  return values.length < 2
    ? (values[0] ?? "")
    : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;
}

/** Who enters or leaves the shipped-customer review list, from a before/after pair of engine lists. */
export function reviewChange(change: { saved: readonly string[]; proposed: readonly string[] }) {
  const before = change.saved;
  const after = change.proposed;
  const entering = after.filter((name) => !before.includes(name));
  const leaving = before.filter((name) => !after.includes(name));
  const staying = after.filter((name) => !entering.includes(name));
  const changes: string[] = [];
  if (entering.length > 0)
    changes.push(
      `${listNames(entering)} ${entering.length === 1 ? "enters" : "enter"} review`,
    );
  if (leaving.length > 0)
    changes.push(
      `${listNames(leaving)} ${leaving.length === 1 ? "leaves" : "leave"} review`,
    );
  const opening =
    changes.length > 0
      ? `${changes.join(". ")}.`
      : "No customer enters or leaves review.";
  const stayingText =
    staying.length > 0
      ? `${listNames(staying)} ${staying.length === 1 ? "stays" : "stay"} in review.`
      : "";
  return {
    changed: changes.length > 0,
    line: stayingText ? `${opening} ${stayingText}` : opening,
  };
}

/** What the saved-policy look-back means for customers and lots, in one sentence group. */
export function consequence(report: LookBackReport) {
  const review = report.results.filter(needsReview);
  if (review.length === 0) return "No result needs review under the saved policy.";
  const lots = (names: string[]) =>
    `${names.length === 1 ? "lot" : "lots"} ${list(names)}`;
  return [
    `${review.length} ${review.length === 1 ? "result needs" : "results need"} review.`,
    report.customers.length > 0 &&
      `Shipped to ${list(report.customers.map((group) => `${group.customer} (${lots(group.lots)})`))}.`,
    report.held.length > 0 &&
      `Not shipped: ${list(
        report.held.map((lot) => {
          const count = review.filter((row) => row.lot === lot && !row.shipped).length;
          return `lot ${lot}, ${count} ${count === 1 ? "result" : "results"}`;
        }),
      )}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * How the drift models read the results, beside the saved-policy headline.
 * Reads MeasurementResult.models (and the release record for robust
 * failures) only; the saved-policy overall verdicts stay as the engine set
 * them, so the line holds under every saved policy.
 */
export function modelAgreement(report: LookBackReport) {
  const summary = summariseAgreement(report.results);
  if (summary.results === 0) return "No result to compare across drift models.";
  const { failures, robustFailures, boundedOnFailures: bounded } = summary;
  const unanimous =
    robustFailures + summary.unanimousConform + summary.unanimousIndeterminate;
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const unknown = ONSETS.bounded;
  const cleared =
    bounded.conforms > 0
      ? `; under ${unknown} ${count(bounded.conforms, "conforms", "conform")} and would be cleared.`
      : `, and no saved model clears ${
          failures === 1 ? "it" : failures === 2 ? "either" : "any of them"
        }: under ${unknown} ${
          failures === 1
            ? bounded.indeterminate === 1
              ? "it is indeterminate, not conforming."
              : "it fails, not conforming."
            : `${
                bounded.fails === 0
                  ? `${failures === 2 ? "both" : `all ${failures}`} are indeterminate`
                  : bounded.indeterminate === 0
                    ? `${failures === 2 ? "both" : `all ${failures}`} fail`
                    : `${bounded.indeterminate} ${bounded.indeterminate === 1 ? "is" : "are"} indeterminate and ${count(bounded.fails, "fails", "fail")}`
              }, none conforms.`
        }`;
  const robust =
    robustFailures > 0
      ? `${count(robustFailures, "fails", "fail")} under every model${
          summary.robustNotAccepted === robustFailures
            ? " (not accepted at release)"
            : summary.robustNotAccepted > 0
              ? ` (${summary.robustNotAccepted} not accepted at release)`
              : ""
        }`
      : "";
  const groups = summary.failingUnder.map(
    (group) =>
      `${count(group.count, "fails", "fail")} only under ${list(group.models.map((model) => ONSETS[model]))}`,
  );
  const largest = summary.largest;
  const under = (verdict: Verdict, phrase: string) => {
    const models = MODELS.filter((model) => largest?.verdicts[model] === verdict);
    return models.length > 0
      ? [`${phrase} under ${list(models.map((model) => ONSETS[model]))}`]
      : [];
  };
  return [
    failures > 0 &&
      `${count(failures, "result fails", "results fail")} under at least one drift model${cleared}`,
    failures > 0 &&
      (groups.length > 0
        ? `Whether ${failures === 1 ? "it fails" : "they fail"} outright depends on when the drift began: ${[
            ...groups,
            ...(robust ? [robust] : []),
          ].join("; ")}.`
        : `${robust}.`),
    `All three models agree on ${unanimous} of ${count(summary.results, "result", "results")}.`,
    largest &&
      `Most onset-sensitive result: ${largest.measurementId} in lot ${largest.lot} (${
        largest.shipped
          ? largest.customer ? `shipped to ${largest.customer}` : "shipped"
          : "not shipped"
      }), which ${list([
        ...under("fails", "fails"),
        ...under("conforms", "conforms"),
        ...under("indeterminate", "is indeterminate"),
      ])}.`,
  ]
    .filter(Boolean)
    .join(" ");
}
