import type {
  DecisionRule,
  LookBackReport,
  MeasurementResult,
  Model,
} from "../../shared/engine.ts";
import { flagged, NO_CUSTOMER } from "../../shared/engine.ts";

const MODELS: Model[] = ["step", "linear", "bounded"];

function signed(value: number, digits: number): string {
  const fixed = value.toFixed(digits);
  return value > 0 ? `+${fixed}` : fixed;
}

function range([lo, hi]: [number, number], digits: number): string {
  return lo === hi
    ? lo.toFixed(digits)
    : `${lo.toFixed(digits)}..${hi.toFixed(digits)}`;
}

/** One-line counts from the computed report. */
export function summaryLine(report: LookBackReport): string {
  const { counts } = report;
  const extra = [
    counts["not made worse"]
      ? `, ${counts["not made worse"]} not made worse`
      : "",
    counts["not accepted at release"]
      ? `, ${counts["not accepted at release"]} not accepted at release`
      : "",
  ].join("");
  return `${report.failure.instrumentId} look-back: ${counts["still conforms"]} still conform, ${counts["now fails"]} now fail, ${counts.indeterminate} indeterminate${extra}.`;
}

export function shippedLine(report: LookBackReport): string {
  const parts = report.customers.map(
    (c) =>
      `${c.customer} (lot${c.lots.length > 1 ? "s" : ""} ${c.lots.join(", ")})`,
  );
  const shipped = parts.length
    ? `Shipped lots needing review: ${parts.join("; ")}.`
    : "No shipped lot is affected.";
  const held = report.held.length
    ? ` Unshipped lot${report.held.length > 1 ? "s" : ""} to hold: ${report.held.join(", ")}.`
    : "";
  return shipped + held;
}

function ruleText(rule: DecisionRule): string {
  return rule.kind === "simple"
    ? "simple (guard band 0)"
    : `guarded (fixed guard band ${rule.guardBand})`;
}

function resultLine(r: MeasurementResult): string {
  const models = MODELS.map((m) => {
    const x = r.models[m];
    return `${m}: bias ${range(x.bias, 4)} ${r.unit}, corrected ${range(x.corrected, 4)}, interval [${x.interval[0].toFixed(3)}, ${x.interval[1].toFixed(3)}] -> ${x.verdict}`;
  }).join("; ");
  const who = `${r.customer ?? NO_CUSTOMER}, ${r.shipped ? "shipped" : "not shipped"}`;
  const paths = r.paths.map((path) => path.join(" -> ")).join(" | ");
  return `${r.measurementId} on ${r.instrumentId} (${paths}), lot ${r.lot} (${who}), ${r.at.slice(0, 10)}: value ${r.value.toFixed(4)} ${r.unit}, limits ${r.lower.toFixed(4)}..${r.upper.toFixed(4)}, U ${r.U.toFixed(4)} (k=${r.k}), rule ${ruleText(r.decisionRule)}. ${models}. Overall: ${r.overall.toUpperCase()}.`;
}

/** Plain-text evidence: every assumption, window and non-conforming row, with the arithmetic. */
export function evidence(report: LookBackReport, unit: string): string {
  const { failure } = report;
  const review = report.results.filter(flagged);
  const atRelease = report.results.filter(
    (r) => r.overall === "not accepted at release" && !r.madeWorse,
  );
  const notMadeWorse = report.results.filter(
    (r) => r.overall === "not made worse",
  );
  const load =
    failure.point !== undefined
      ? `, at load ${failure.point.toFixed(4)} ${unit}`
      : "";
  const lines = [
    "computed evidence; disposition by a qualified person",
    `failure: ${failure.instrumentId} as-found ${signed(failure.asFound, 4)} ${unit} ± ${failure.asFoundU.toFixed(4)} ${unit} (k = ${failure.k ?? 2}), recorded ${failure.at} (${failure.dateSource})${load}`,
    `policy model for "now fails": ${report.policy}`,
    `report hash (sha256 of lab and result): ${report.hash}`,
    "",
    "assumptions:",
    ...report.assumptions.map((a) => `- ${a}`),
    "",
    "affected instruments:",
    ...report.exposures.map(
      (e) =>
        `- ${e.path.join(" -> ")}: ${e.note} (${e.measurements} measurements)`,
    ),
    "",
    "recorded release rules (reused unchanged; legacy assumption described above):",
    ...report.results.map(
      (r) =>
        `- ${r.measurementId}: ${ruleText(r.decisionRule)} ${r.unit}; U=${r.U}, k=${r.k}; originally ${r.originallyConforming ? "accepted" : "not accepted"}`,
    ),
    "",
    "interim checks (coverage intervals, not recalibrations):",
    ...report.controlCharts.flatMap((c) =>
      c.points.map(
        (p) =>
          `- ${p.id} on ${c.instrumentId}, ${p.at}: error ${p.value} ± ${p.U} ${c.unit}, k=${p.k ?? 2}; control limits ${p.lower}..${p.upper}`,
      ),
    ),
    "",
    "lots:",
    ...report.lots.map(
      (l) => `- ${l.lot}: ${l.verdict} (${l.measurements} measurements)`,
    ),
    "",
    `measurements that need review (${review.length} of ${report.results.length}):`,
    ...review.map((r) => `- ${resultLine(r)}`),
  ];
  if (atRelease.length) {
    lines.push(
      "",
      `not accepted at release, not made worse by this failure (${atRelease.length}):`,
      ...atRelease.map((r) => `- ${resultLine(r)}`),
    );
  }
  if (notMadeWorse.length) {
    lines.push(
      "",
      `not made worse (${notMadeWorse.length}):`,
      ...notMadeWorse.map((r) => `- ${resultLine(r)}`),
    );
  }
  return lines.join("\n");
}
