import { readFileSync, writeFileSync } from "node:fs";
import { balanceSwaps, exchangeCensus, scenarios } from "./calculate.mjs";
import { adjustments, amendment, failure, lots, observations, onset, onsetAmendment } from "./sample.mjs";

const results = scenarios();

function expectedMarkdown() {
  const { baseline, july, corrected, onsetAmended, onsetFirstPair } = results;
  const columns = [baseline, july, corrected, onsetAmended];
  const tally = (label, pick, shown = columns) => `| ${label} | ${shown.map(pick).join(" | ")} |`;
  return [
    "# Frozen mass-v3 reference answers",
    "",
    "The first three runs were computed from the transcribed inputs and published rules and frozen in",
    "`cc89553` before the application comparison. The saved-onset amendment was added in `231fe30`.",
    "All four runs use Step. The July 14 run assumes a hypothetical onset, and the corrected run starts",
    "again from the unpinned policy with two values exchanged. The last run saves the July 14 onset (the",
    "date of a linked ticket, approved by a second person) and then exchanges the values of two weighings",
    "taken after it. See the [recheck guide](README.md) for the arithmetic and the",
    "[failure, observations and adjustments](reference/sample.mjs) for the inputs.",
    "",
    "| Figure | Saved Step | July 14 preview | Corrected export | July 14 saved, amended export |",
    "| --- | ---: | ---: | ---: | ---: |",
    tally("Recorded measurements", ({ rows }) => rows.length),
    tally("In scope", ({ rows }) => rows.filter(({ inScope }) => inScope).length),
    ...Object.keys(baseline.counts).map((verdict) => tally(verdict, ({ counts }) => counts[verdict])),
    tally("Require review", ({ flagged }) => flagged.length),
    ...lots.map(({ lot }) => tally(lot, ({ byLot }) => byLot[lot])),
    tally("Shipped customers requiring review", ({ shippedCustomers }) => shippedCustomers.join(", ")),
    tally("Unshipped lots requiring review", ({ byLot }) =>
      lots.filter(({ lot, shipped }) => !shipped && byLot[lot] > 0).map(({ lot }) => lot).join(", ")),
    "",
    "The six out-of-scope readings were taken after the REF-B adjustment and before the June",
    "REF-100G adjustment. They have no verdict within this look-back.",
    "",
    `With the July 14 onset saved, the first exchange (${amendment.join(" and ")}) preserves every verdict.`,
    "Every in-scope BAL-01 reading conforms because the June adjustment came before the label.",
    `The saved-onset run exchanges ${onsetAmendment.join(" and ")}, two BAL-03 weighings after the label`,
    "in different lots. This keeps the totals and moves one flagged result from lot GP-26Q3 into",
    "the held lot GP-26Q4.",
    "",
    "| Figure | July 14 saved, first exchange | July 14 saved, amended export |",
    "| --- | ---: | ---: |",
    ...Object.keys(baseline.counts).map((verdict) =>
      tally(verdict, ({ counts }) => counts[verdict], [onsetFirstPair, onsetAmended])),
    tally("Require review", ({ flagged }) => flagged.length, [onsetFirstPair, onsetAmended]),
    ...lots.map(({ lot }) => tally(lot, ({ byLot }) => byLot[lot], [onsetFirstPair, onsetAmended])),
    tally("Flagged IDs that differ from the July 14 saved onset", ({ flagged }) =>
      flagged.filter((id) => !july.flagged.includes(id)).length +
      july.flagged.filter((id) => !flagged.includes(id)).length, [onsetFirstPair, onsetAmended]),
    "",
    "| Measurement | In scope | Saved Step | July 14 preview | Corrected export | Corrected export value (mg) | July 14 saved, amended export | Amended value (mg) |",
    "| --- | --- | --- | --- | --- | ---: | --- | ---: |",
    ...baseline.rows.map((row, i) =>
      `| ${row.id} | ${row.inScope ? "yes" : "no"} | ${row.verdict} | ${july.rows[i].verdict} | ${corrected.rows[i].verdict} | ${corrected.rows[i].value} | ${onsetAmended.rows[i].verdict} | ${onsetAmended.rows[i].value} |`),
    "",
  ].join("\n");
}

function csv(header, rows) {
  const field = (value) => {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [header, ...rows].map((row) => row.map(field).join(",")).join("\n") + "\n";
}

function exportCsv({ rows }) {
  return csv(["id", "instrumentId", "at", "value", "lot"],
    rows.map(({ id, instrument, at, value, lot }) => [id, instrument, at, value, lot]));
}

function workbookCsv() {
  const round = (number) => number?.toFixed(9);
  return csv([
    "id", "instrument", "timestamp", "value_mg", "lot", "shipped", "customer",
    "lower_limit_mg", "upper_limit_mg", "expanded_uncertainty_mg", "k", "guard_band_mg",
    "verdict", "reason", "calibrations_child_first", "root_use_at", "step_observation", "bounded_earlier_observation",
    "step_bias_mg", "step_corrected_mg", "step_expanded_uncertainty_mg", "bounded_low_mg", "bounded_high_mg",
    "july_verdict", "corrected_value_mg", "corrected_verdict", "step_span_uncertainty_mg",
    "july_step_additive_uncertainty_mg", "july_step_span_uncertainty_mg",
    "corrected_step_additive_uncertainty_mg", "corrected_step_span_uncertainty_mg",
    "onset_amended_value_mg", "onset_amended_verdict",
  ], results.baseline.rows.map((row, i) => [
    row.id, row.instrument, row.at, row.value, row.lot, row.shipped, row.customer,
    row.lower, row.upper, row.U, row.k, row.guard, row.verdict, row.reason,
    row.calibrationIds.join(" / "), row.rootUseAt, row.stepObservation, row.earlierObservation,
    round(row.stepBias), round(row.stepCorrected), round(row.stepU), round(row.boundedLow), round(row.boundedHigh),
    results.july.rows[i].verdict, results.corrected.rows[i].value, results.corrected.rows[i].verdict,
    round(row.stepSpanU), round(results.july.rows[i].stepU), round(results.july.rows[i].stepSpanU),
    round(results.corrected.rows[i].stepU), round(results.corrected.rows[i].stepSpanU),
    results.onsetAmended.rows[i].value, results.onsetAmended.rows[i].verdict,
  ]));
}

function censusMarkdown(pairs) {
  const categories = [
    "Same individual verdicts", "Same flagged IDs, different verdicts",
    "Different flagged IDs, same customers", "Different shipped customers",
  ];
  const reading = (row) => `${row.value} → ${row.stepCorrected.toFixed(7).replace(/0+$/, "").replace(/\.$/, "")} (${row.verdict})`;
  return [
    "# All 151 BAL-01 cross-lot exchanges",
    "",
    "Generated by `node docs/validation/reference/generate.mjs --write-census`.",
    "Verify with `node docs/validation/reference/generate.mjs --check-census`.",
    "The independent calculator starts every exchange from the original fictional mass-v3 inputs",
    "and the unpinned Step policy. Each trial exchanges only the two recorded values.",
    "The [experiment](../swap-experiment.md) defines eligibility and the application comparison.",
    "",
    "| Consequence | Exchanges |",
    "| --- | ---: |",
    ...categories.map((category) => `| ${category} | ${pairs.filter((pair) => pair.category === category).length} |`),
    `| Total | ${pairs.length} |`,
    "",
    "Every row retains 49 conforming, 8 failing, 8 indeterminate and 6 out-of-scope readings.",
    "Reading cells show the exchanged recorded value, the Step corrected mass in mg and its verdict.",
    "Lot counts are flagged readings for Q1 / Q2 / Q3 / Q4. The customer and flagged-ID cells contain",
    "the complete resulting sets. All eligible pairs have different recorded values, so each changes",
    "evidence identity. The application preview evaluates any existing approval against that identity.",
    "",
    "| Exchange | First reading (mg) | Second reading (mg) | Conform / fail / indeterminate | Flagged by lot | Flagged IDs | Shipped customers needing review | Consequence |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...pairs.map(({ left, right, report, category }) => {
      const first = report.rows.find((row) => row.id === left);
      const second = report.rows.find((row) => row.id === right);
      return `| ${left} ↔ ${right} | ${reading(first)} | ${reading(second)} | ${report.counts.conform} / ${report.counts.fail} / ${report.counts.indeterminate} | ${lots.map(({ lot }) => report.byLot[lot]).join(" / ")} | ${report.flagged.join(", ")} | ${report.shippedCustomers.join(", ") || "None"} | ${category} |`;
    }),
    "",
  ].join("\n");
}

const [, , mode = "--check"] = process.argv;
switch (mode) {
  case "--json":
    console.log(JSON.stringify({ results, failure, onset, onsetAmendment, observations, adjustments }));
    break;
  case "--swaps":
    console.log(JSON.stringify(balanceSwaps(), null, 2));
    break;
  case "--census":
    console.log(JSON.stringify(exchangeCensus()));
    break;
  case "--check-census":
  case "--write-census": {
    const pairs = exchangeCensus();
    const contents = censusMarkdown(pairs);
    const path = new URL("swap-census.md", import.meta.url);
    if (mode === "--write-census") writeFileSync(path, contents, "utf8");
    else if (readFileSync(path, "utf8") !== contents) throw new Error("swap-census.md differs from the reference calculation");
    console.log(`${mode === "--write-census" ? "Wrote" : "Verified"} ${pairs.length}-exchange census`);
    break;
  }
  case "--check":
  case "--write": {
    const artifacts = {
      "expected-v3.md": expectedMarkdown(),
      "v3-reference.csv": workbookCsv(),
      "original-export.csv": exportCsv(results.baseline),
      "corrected-export.csv": exportCsv(results.corrected),
      "onset-amended-export.csv": exportCsv(results.onsetAmended),
    };
    for (const [file, contents] of Object.entries(artifacts)) {
      const path = new URL(`../${file}`, import.meta.url);
      if (mode === "--write") writeFileSync(path, contents, "utf8");
      else if (readFileSync(path, "utf8") !== contents) throw new Error(`${file} differs from the reference calculation`);
    }
    console.log(`${mode === "--write" ? "Wrote" : "Verified"} ${Object.keys(artifacts).length} reference artifacts`);
    break;
  }
  default:
    throw new Error("Use --check, --write, --json, --swaps, --census, --check-census or --write-census");
}
