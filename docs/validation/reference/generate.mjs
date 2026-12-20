import { readFileSync, writeFileSync } from "node:fs";
import { balanceSwaps, exchangeCensus, scenarios, thermalScenarios } from "./calculate.mjs";
import { adjustments, amendment, failure, lots, observations, onset, onsetAmendment, thermal } from "./sample.mjs";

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

const fixed = (number, digits) => number.toFixed(digits);
const trimmed = (number, digits) => number.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");

function thermalMarkdown(results) {
  const { baseline, deviationPinned } = results;
  const columns = [baseline, deviationPinned];
  const tally = (label, pick) => `| ${label} | ${columns.map(pick).join(" | ")} |`;
  const otherVerdicts = (report) =>
    report.counts["not made worse"] + report.counts["not accepted at release"];
  return [
    "# Frozen thermal reference answers",
    "",
    "These are the independent reference figures for the fictional thermal sample,",
    "\"Sterilisation temperature chain (fictional)\". Both runs use Step. The second run assumes",
    "the 2 September deviation on REF-PRT as a hypothetical fault onset in a read-only preview.",
    "The probes are in degrees Celsius and adjust against REF-PRT by offset links, so the",
    "reference adds the parent error without load scaling. Inputs are transcribed in",
    "[reference/sample.mjs](reference/sample.mjs) and the sample is described in",
    "[docs/numbers.md](../numbers.md). Verify with",
    "`node docs/validation/reference/generate.mjs --check-thermal`.",
    "",
    "| Figure | Saved Step | September 2 preview |",
    "| --- | ---: | ---: |",
    tally("Recorded readings", ({ rows }) => rows.length),
    tally("In the look-back", ({ rows }) => rows.filter(({ inScope }) => inScope).length),
    ...["conform", "fail", "indeterminate", "out of scope"].map((verdict) =>
      tally(verdict, ({ counts }) => counts[verdict])),
    tally("Other verdicts", otherVerdicts),
    tally("Require review", ({ flagged }) => flagged.length),
    ...thermal.lots.map(({ lot }) => tally(`${lot} requiring review`, ({ byLot }) => byLot[lot])),
    tally("Shipped customers requiring review", ({ shippedCustomers }) =>
      shippedCustomers.map((customer) => customer.replace("Fictional Customer ", "")).join(", ") || "none"),
    tally("Unshipped lots requiring review", ({ rows, flagged }) =>
      [...new Set(rows.filter((row) => !row.shipped && flagged.includes(row.id)).map((row) => row.lot))]
        .join(", ") || "none"),
    "",
    "The four flagged readings are AC2-02, AC2-03, AC2-05 and AC2-08. The first two are in lot",
    "ST-2608, AC2-05 is in lot ST-2609 and AC2-08 is in the unshipped lot ST-2610. With the",
    "2 September deviation pinned, the August probe calibration reads against the July ice point",
    "instead of the October failure and every reading conforms. Lot ST-2610 is the unshipped lot",
    "in both runs.",
    "",
    "| Measurement | Instrument | At (UTC) | Recorded (degrees Celsius) | Saved Step | Step corrected | Step expanded U | September 2 preview | Lot |",
    "| --- | --- | --- | ---: | --- | ---: | ---: | --- | --- |",
    ...baseline.rows.map((row, index) => {
      const pinned = deviationPinned.rows[index];
      return `| ${row.id} | ${row.instrument} | ${row.at} | ${row.value} | ${row.verdict} | ${trimmed(row.stepCorrected, 6)} | ${fixed(row.stepU, 9)} | ${pinned.verdict} | ${row.lot} |`;
    }),
    "",
  ].join("\n");
}

function thermalCsv(results) {
  return csv([
    "id", "instrument", "timestamp", "value_c", "lot", "shipped", "customer",
    "lower_limit_c", "upper_limit_c", "expanded_uncertainty_c", "k", "guard_band_c",
    "probe_calibration", "root_observations", "step_bias_c", "step_corrected_c",
    "step_expanded_uncertainty_c", "bounded_low_c", "bounded_high_c", "verdict",
    "step_model_verdict", "bounded_model_verdict", "deviation_preview_verdict",
    "deviation_preview_corrected_c",
  ], results.baseline.rows.map((row, index) => {
    const pinned = results.deviationPinned.rows[index];
    return [
      row.id, row.instrument, row.at, row.value, row.lot, row.shipped, row.customer,
      row.lower, row.upper, row.U, row.k, row.guard, row.calibrationIds.join(" / "),
      row.rootObservations.join(" / "), fixed(row.stepBias, 9), fixed(row.stepCorrected, 9),
      fixed(row.stepU, 9), fixed(row.boundedLow, 9), fixed(row.boundedHigh, 9),
      row.verdict, row.stepVerdict, row.boundedVerdict, pinned.verdict,
      fixed(pinned.stepCorrected, 9),
    ];
  }));
}

const [, , mode = "--check"] = process.argv;
switch (mode) {
  case "--json":
    console.log(JSON.stringify({ results, failure, onset, onsetAmendment, observations, adjustments }));
    break;
  case "--thermal-json":
    console.log(JSON.stringify({
      results: thermalScenarios(), failure: thermal.failure, deviation: thermal.deviation,
      history: thermal.history, probes: thermal.probes, lots: thermal.lots,
    }));
    break;
  case "--check-thermal":
  case "--write-thermal": {
    const results = thermalScenarios();
    const artifacts = {
      "expected-thermal.md": thermalMarkdown(results),
      "thermal-reference.csv": thermalCsv(results),
    };
    for (const [file, contents] of Object.entries(artifacts)) {
      const path = new URL(`../${file}`, import.meta.url);
      if (mode === "--write-thermal") writeFileSync(path, contents, "utf8");
      else if (readFileSync(path, "utf8") !== contents) throw new Error(`${file} differs from the reference calculation`);
    }
    console.log(`${mode === "--write-thermal" ? "Wrote" : "Verified"} ${Object.keys(artifacts).length} thermal reference artifacts`);
    break;
  }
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
    throw new Error("Use --check, --write, --json, --swaps, --census, --check-census, --write-census, --thermal-json, --check-thermal or --write-thermal");
}
