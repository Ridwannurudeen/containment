import type { LookBackReport, MeasurementResult, Model } from "../../../shared/engine.ts";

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
  return Number.isNaN(parsed.getTime()) ? "Invalid Date" : dateFormat.format(parsed);
};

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

const customerNames = (value: string) =>
  value === "None" ? [] : value.split(", ").filter(Boolean);

/** "A", "A and B", "A, B and C". */
function listNames(values: string[]) {
  return values.length < 2
    ? (values[0] ?? "")
    : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;
}

/** Who enters or leaves the shipped-customer review list, from a before/after pair of engine lists. */
export function reviewChange(row: { saved: string; proposed: string }) {
  const before = customerNames(row.saved);
  const after = customerNames(row.proposed);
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
