import type { LookBackReport, MeasurementResult, Model } from "../../../shared/engine.ts";

export const ONSETS: Record<Model, string> = {
  step: "Step change",
  linear: "Gradual",
  bounded: "Unknown timing",
};

/** Numbers as the Lab Panel shows them; shared with the Configure preview. */
export const number = (value: number) =>
  value.toLocaleString("en-GB", { maximumSignificantDigits: 12 });

/** Reading dates as the Lab Panel shows them; shared with the Configure preview. */
export const date = (value: string) =>
  new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/** "A", "A and B", "A, B and C". */
function list(items: string[]) {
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
