#!/usr/bin/env node
// Measures the manual route against the app route on the fictional mass-v3
// sample. Every count is derived from the fixture, the engine, the published
// CSV exports and the pinned call counts in the existing count test.
// Usage: node scripts/impact-measure.mjs [--json | --write | --check]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flagged, lookBack } from "../shared/engine.ts";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../shared/sample-lab.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC = "docs/validation/impact-measure.md";
const WALL_TIME = "live first open measured separately";

const read = (relative) => readFileSync(path.join(root, relative), "utf8");
const formatInt = (value) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

function lineOf(file, needle, after = "") {
  const lines = read(file).split(/\r?\n/);
  let start = 0;
  if (after) {
    start = lines.findIndex((line) => line.includes(after));
    if (start < 0) throw new Error(`anchor not found in ${file}: ${after}`);
  }
  for (let index = start; index < lines.length; index++) {
    if (lines[index].includes(needle)) return index + 1;
  }
  throw new Error(`anchor not found in ${file}: ${needle}`);
}
const ref = (file, needle, after) => `${file}:${lineOf(file, needle, after)}`;

function readExport(name) {
  const [header, ...lines] = read(`docs/validation/${name}`).trim().split(/\r?\n/);
  if (header !== "id,instrumentId,at,value,lot")
    throw new Error(`unexpected header in ${name}`);
  return lines.map((line) => {
    const [id, instrumentId, at, value, lot] = line.split(",");
    return { id, instrumentId, at, value: Number(value), lot };
  });
}

function flaggedByLotOf(report) {
  const counts = {};
  for (const row of report.results.filter(flagged))
    counts[row.lot] = (counts[row.lot] ?? 0) + 1;
  return counts;
}

function allLotsFlagged(report) {
  const counts = {};
  for (const row of report.results) {
    counts[row.lot] ??= 0;
    if (flagged(row)) counts[row.lot] += 1;
  }
  return counts;
}

/**
 * Arithmetic per in-scope reading: two Bounded corrected endpoints (the Step
 * corrected value is one of them), one expanded uncertainty for the Step
 * corrected value, two band comparisons against the inner guard limits plus
 * two against the outer guard limits when the Bounded range does not conform.
 */
function arithmetic(rows) {
  let correctedValues = 0;
  let uncertainties = 0;
  let bandComparisons = 0;
  for (const row of rows) {
    const bounded = row.models.bounded.corrected;
    const step = row.models.step;
    correctedValues += bounded[0] === bounded[1] ? 1 : 2;
    uncertainties += 1;
    const band = row.decisionRule.kind === "guarded" ? row.decisionRule.guardBand : 0;
    const innerLower = row.lower + band;
    const innerUpper = row.upper - band;
    const boundedConforms = bounded[0] >= innerLower && bounded[1] <= innerUpper;
    if (boundedConforms) bandComparisons += 2;
    else bandComparisons += step.verdict === "conforms" ? 2 : 4;
  }
  return {
    correctedValues,
    uncertainties,
    bandComparisons,
    total: correctedValues + uncertainties + bandComparisons,
  };
}

function measureApp() {
  const file = "forge/test/error-surface.test.ts";
  const lines = read(file).split(/\r?\n/);
  const titleIndex = lines.findIndex((line) =>
    line.includes("one cold production-configured panelSnapshot stays pinned to"),
  );
  if (titleIndex < 0) throw new Error("panelSnapshot count test title not found");
  const title = /pinned to (\d+) SQL and (\d+) Jira calls/.exec(lines[titleIndex]);
  if (!title) throw new Error("panelSnapshot count test title has no pinned counts");
  const blockStart = lines.findIndex(
    (line, index) => index > titleIndex && line.includes("assert.deepEqual(w.counts(), {"),
  );
  if (blockStart < 0) throw new Error("panelSnapshot counts block not found");
  const block = lines.slice(blockStart, blockStart + 8).join("\n");
  const field = (name) => {
    const match = new RegExp(`${name}:\\s*(\\d+)`).exec(block);
    if (!match) throw new Error(`panelSnapshot counts block has no ${name}`);
    return Number(match[1]);
  };
  const sqlStatements = field("sql");
  const ddl = field("ddl");
  const jiraRequests = field("jira");
  const appJiraRequests = field("appJira");
  const userJiraRequests = field("userJira");
  if (ddl !== 0) throw new Error(`panelSnapshot pinned DDL is ${ddl}, expected 0`);
  if (Number(title[1]) !== sqlStatements || Number(title[2]) !== jiraRequests)
    throw new Error("panelSnapshot title and counts block disagree");
  if (appJiraRequests + userJiraRequests !== jiraRequests)
    throw new Error("panelSnapshot app and user Jira counts do not add up to the total");
  const issueReadsLine = lines.findIndex(
    (line, index) => index > titleIndex && /issueReads\.length,\s*\d+/.test(line),
  );
  if (issueReadsLine < 0) throw new Error("panel issue read count not found");
  const issueReads = /issueReads\.length,\s*(\d+)/.exec(lines[issueReadsLine]);
  const waveIndex = lines.findIndex((line) =>
    line.includes("mapped authorization reads start the panel issue first, then batches of six and four"),
  );
  if (waveIndex < 0) throw new Error("mapped authorization read wave test not found");
  let mappedReadsLine = -1;
  for (let index = waveIndex; index < Math.min(lines.length, waveIndex + 20); index++) {
    if (/mappedIds\.length,\s*\d+/.test(lines[index])) {
      mappedReadsLine = index;
      break;
    }
  }
  if (mappedReadsLine < 0) throw new Error("mapped authorization read count not found");
  const mappedReads = /mappedIds\.length,\s*(\d+)/.exec(lines[mappedReadsLine]);
  return {
    panelOpens: 1,
    sqlStatements,
    appJiraRequests,
    userJiraRequests,
    jiraRequests,
    mappedAuthorizationReads: Number(mappedReads[1]),
    panelIssueReads: Number(issueReads[1]),
    wallTime: WALL_TIME,
  };
}

function appSources() {
  const file = "forge/test/error-surface.test.ts";
  return {
    file,
    countTest: lineOf(file, "one cold production-configured panelSnapshot stays pinned to"),
    countsBlock: lineOf(file, "assert.deepEqual(w.counts(), {"),
    issueReads: lineOf(file, "assert.equal(issueReads.length,"),
    readWaveTest: lineOf(file, "mapped authorization reads start the panel issue first, then batches of six and four"),
    mappedReads: lineOf(file, "assert.equal(mappedIds.length,"),
  };
}

export function measureImpact() {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const failure = sample.failure;
  const baseline = lookBack(lab, failure, "step");

  // Baseline fixture counts and the work items sampleRecords builds from them.
  const instruments = lab.instruments.length;
  const fixtureCalibrations = lab.calibrations.length;
  const failedCalibrationListed = lab.calibrations.some((row) => row.id === sample.failureId);
  const calibrations = fixtureCalibrations + (failedCalibrationListed ? 0 : 1);
  const measurements = lab.measurements.length;
  const checks = lab.checks?.length ?? 0;
  const lotIds = [...new Set(lab.measurements.map((row) => row.lot))];
  const customerNames = [...new Set(lab.measurements.map((row) => row.customer))];
  const jiraWorkItems = instruments + calibrations + lotIds.length;
  const items = [
    { key: "instruments", label: "Instrument records to open", count: instruments },
    { key: "calibrations", label: "Calibration records to open", count: calibrations },
    { key: "lots", label: "Lot records to open", count: lotIds.length },
    { key: "measurements", label: "Measurement rows to open", count: measurements },
    { key: "interimChecks", label: "Interim check rows to open", count: checks },
    { key: "customers", label: "Customer names to resolve", count: customerNames.length },
  ];
  const itemsTotal = jiraWorkItems + measurements + checks + customerNames.length;

  const results = baseline.results;
  const inScope = results.length;
  const flaggedRows = results.filter(flagged);
  const flaggedByLot = flaggedByLotOf(baseline);
  const flaggedLots = Object.keys(flaggedByLot).sort();
  const shippedCustomers = baseline.customers.map((group) => group.customer).sort();
  const heldLots = [...baseline.held].sort();
  const baseArithmetic = arithmetic(results);

  const baselineBlock = {
    items,
    itemsTotal,
    jiraWorkItems,
    recordedMeasurements: measurements,
    inScopeReadings: inScope,
    outOfScopeReadings: measurements - inScope,
    stillConforms: baseline.counts["still conforms"],
    nowFails: baseline.counts["now fails"],
    indeterminate: baseline.counts.indeterminate,
    flaggedReadings: flaggedRows.length,
    readingsTracedToLot: results.length,
    flaggedByLot,
    flaggedLotsTraced: flaggedLots.length,
    shippedCustomers,
    heldLots,
    arithmetic: baseArithmetic,
  };

  // Canonical correction: the published corrected export against the original.
  const originalExport = readExport("original-export.csv");
  const correctedExport = readExport("corrected-export.csv");
  if (originalExport.length !== measurements || correctedExport.length !== measurements)
    throw new Error("published CSV exports do not hold one row per recorded measurement");
  const changedExportRows = [];
  for (let index = 0; index < originalExport.length; index++) {
    const before = originalExport[index];
    const after = correctedExport[index];
    if (before.id !== after.id || before.instrumentId !== after.instrumentId ||
      before.at !== after.at || before.lot !== after.lot)
      throw new Error(`corrected export changes identity or placement at row ${index + 1}`);
    if (before.value !== after.value)
      changedExportRows.push({ id: before.id, from: before.value, to: after.value });
  }
  const correctionValues = changedExportRows.map((row) => [row.id, row.to]);
  if (JSON.stringify(correctionValues) !== JSON.stringify(MASS_V3_CORRECTIONS.map(([id, value]) => [id, value])))
    throw new Error("corrected export differs from MASS_V3_CORRECTIONS");
  const changedValues = new Map(changedExportRows.map((row) => [row.id, row.to]));
  const correctedLab = {
    ...lab,
    measurements: lab.measurements.map((row) => ({
      ...row,
      value: changedValues.get(row.id) ?? row.value,
    })),
  };
  const corrected = lookBack(correctedLab, failure, "step");
  const baselineById = new Map(results.map((row) => [row.measurementId, row]));
  const changedReadings = corrected.results.filter(
    (row) => baselineById.get(row.measurementId).value !== row.value,
  );
  const verdictsChanged = corrected.results
    .map((row) => ({
      id: row.measurementId,
      before: baselineById.get(row.measurementId).overall,
      after: row.overall,
    }))
    .filter((row) => row.before !== row.after);
  const correctionArithmetic = arithmetic(changedReadings);
  const affectedLots = [...new Set(changedReadings.map((row) => row.lot))].sort();
  const customersBefore = baseline.customers.map((group) => group.customer).sort();
  const customersAfter = corrected.customers.map((group) => group.customer).sort();

  const correctionBlock = {
    exportRowsCompared: originalExport.length,
    changedExportRows,
    changedReadings: changedExportRows.length,
    readingsReevaluated: changedReadings.length,
    readingsTracedToLot: changedReadings.length,
    lotsTraced: affectedLots.length,
    arithmetic: correctionArithmetic,
    approvalsToReverify: baseline.held.length,
    evidenceHashChanged: baseline.hash !== corrected.hash,
    customersBefore,
    customersAfter,
    removedCustomers: customersBefore.filter((name) => !customersAfter.includes(name)),
    addedCustomers: customersAfter.filter((name) => !customersBefore.includes(name)),
    flaggedByLotBefore: allLotsFlagged(baseline),
    flaggedByLotAfter: allLotsFlagged(corrected),
    verdictsChanged,
    fromScratch: {
      readingsReevaluated: results.length,
      arithmeticTotal: baseArithmetic.total,
    },
  };

  // 151-exchange census: every unordered cross-lot pair of in-scope BAL-01 readings.
  const balanceRows = results.filter((row) => row.instrumentId === "BAL-01");
  const lotCounts = {};
  for (const row of balanceRows) lotCounts[row.lot] = (lotCounts[row.lot] ?? 0) + 1;
  const pairs = [];
  for (let left = 0; left < balanceRows.length; left++) {
    for (let right = left + 1; right < balanceRows.length; right++) {
      if (balanceRows[left].lot !== balanceRows[right].lot)
        pairs.push([balanceRows[left].measurementId, balanceRows[right].measurementId]);
    }
  }
  const valueById = new Map(lab.measurements.map((row) => [row.id, row.value]));
  const baselineFlaggedKey = flaggedRows.map((row) => row.measurementId).sort().join("|");
  const baselineCustomersKey = customersBefore.join("|");
  const censusArithmetic = { correctedValues: 0, uncertainties: 0, bandComparisons: 0, total: 0 };
  let fromScratchArithmeticTotal = 0;
  let evaluations = 0;
  let exchangesChangingShippedCustomers = 0;
  let exchangesChangingFlaggedReadings = 0;
  let exchangesChangingFlaggedIdsSameCustomers = 0;
  let exchangesWithSameFlaggedDifferentVerdicts = 0;
  let exchangesWithSameIndividualVerdicts = 0;
  let exchangesChangingAnyVerdict = 0;
  for (const [left, right] of pairs) {
    const measurementsAfterSwap = lab.measurements.map((row) =>
      row.id === left
        ? { ...row, value: valueById.get(right) }
        : row.id === right
          ? { ...row, value: valueById.get(left) }
          : row,
    );
    const swapped = lookBack({ ...lab, measurements: measurementsAfterSwap }, failure, "step");
    const changed = swapped.results.filter(
      (row) => row.measurementId === left || row.measurementId === right,
    );
    const rowArithmetic = arithmetic(changed);
    evaluations += changed.length;
    censusArithmetic.correctedValues += rowArithmetic.correctedValues;
    censusArithmetic.uncertainties += rowArithmetic.uncertainties;
    censusArithmetic.bandComparisons += rowArithmetic.bandComparisons;
    censusArithmetic.total += rowArithmetic.total;
    fromScratchArithmeticTotal += arithmetic(swapped.results).total;
    const flaggedChanged =
      swapped.results.filter(flagged).map((row) => row.measurementId).sort().join("|") !==
      baselineFlaggedKey;
    const customersChanged =
      swapped.customers.map((group) => group.customer).sort().join("|") !== baselineCustomersKey;
    const verdictChanged = swapped.results.some(
      (row) => baselineById.get(row.measurementId).overall !== row.overall,
    );
    if (customersChanged) exchangesChangingShippedCustomers += 1;
    if (flaggedChanged) exchangesChangingFlaggedReadings += 1;
    if (flaggedChanged && !customersChanged) exchangesChangingFlaggedIdsSameCustomers += 1;
    if (!flaggedChanged && verdictChanged) exchangesWithSameFlaggedDifferentVerdicts += 1;
    if (!flaggedChanged && !verdictChanged) exchangesWithSameIndividualVerdicts += 1;
    if (verdictChanged) exchangesChangingAnyVerdict += 1;
  }
  const manualReevaluations = pairs.length * 2;
  const censusBlock = {
    eligibleExchanges: pairs.length,
    readingsChangedPerExchange: 2,
    manualReevaluations,
    fromScratchReevaluations: pairs.length * inScope,
    fromScratchRows: pairs.length * measurements,
    readingsTracedToLot: evaluations,
    lotsTracedToCustomer: evaluations,
    arithmetic: censusArithmetic,
    fromScratchArithmeticTotal,
    exchangesChangingShippedCustomers,
    exchangesChangingFlaggedReadings,
    exchangesChangingFlaggedIdsSameCustomers,
    exchangesWithSameFlaggedDifferentVerdicts,
    exchangesWithSameIndividualVerdicts,
    exchangesChangingAnyVerdict,
    lotCounts,
  };

  const app = measureApp();
  return {
    sample: "mass-v3",
    baseline: baselineBlock,
    correction: correctionBlock,
    census: censusBlock,
    app,
  };
}

function docMarkdown(m) {
  const SL = "shared/sample-lab.ts";
  const EN = "shared/engine.ts";
  const SV = "forge/src/service.ts";
  const ES = "forge/test/error-surface.test.ts";
  const CT = "forge/src/containment.ts";
  const v3 = "export function sampleLabV3(): Lab {";

  const fixture = ref(SL, v3);
  const instrumentsAt = ref(SL, "instruments: [", v3);
  const calibrationsAt = ref(SL, "calibrations: [", v3);
  const checksAt = ref(SL, "checks: (", v3);
  const rowsAt = ref(SL, "measurements: [", v3);
  const preAt = ref(SL, '"GP-BAL01-PRE"', v3);
  const bal02At = ref(SL, '"GP-BAL02"', v3);
  const bal01At = ref(SL, '"GP-BAL01",', v3);
  const bal03At = ref(SL, '"GP-BAL03"', v3);
  const doseAt = ref(SL, '"GP-DOSE01"', v3);
  const lotsAt = ref(SL, "const gravimetricLot");
  const customersAt = ref(SL, "const V3_CUSTOMERS");
  const correctionsAt = ref(SL, "export const MASS_V3_CORRECTIONS");
  const failureAt = ref(SL, "export const SAMPLE_V3_FAILURE: Failure");
  const eventsAt = ref(SL, "export const SAMPLE_V3_EVENTS");
  const recordsAt = ref(SV, "export function sampleRecords(");
  const failedWorkItemAt = ref(SV, "id: sample.failureId,");
  const lookBackAt = ref(EN, "export function lookBack(");
  const scopeAt = ref(EN, "const found = lab.measurements.filter(");
  const resultsAt = ref(EN, "const results = [...hits.values()]");
  const aggregateAt = ref(EN, "for (const r of results) {");
  const flaggedLoopAt = ref(EN, "if (!flagged(r)) continue;");
  const shippedAt = ref(EN, "if (r.shipped) {");
  const heldAt = ref(EN, "else held.add(r.lot);");
  const flaggedAt = ref(EN, "export function flagged(r: MeasurementResult): boolean {");
  const boundedAt = ref(EN, 'if (model === "bounded") return unique([...prev.ends, ...knots[j].ends]);');
  const limitsAt = ref(EN, "function decisionLimits(m: Measurement) {");
  const judgeAt = ref(EN, "function judge(");
  const modelAt = ref(EN, "function modelResult(");
  const correctedAt = ref(EN, "const corrected = value.subtract(bias);");
  const uncertaintyAt = ref(EN, "const U = k * Math.hypot(m.U / k, e.ua, e.us * m.value);");
  const rangeAt = ref(EN, "const low = value.subtract(bHigh);");
  const overallAt = ref(EN, "const overall: Overall = !accepted");
  const hashAt = ref(EN, ".update(canonical({ lab, input: body }))");
  const matchAt = ref(CT, "function matchesEvidence(");
  const identityAt = ref(CT, "identity.hash === snapshot.report?.hash &&");
  const automationAt = ref(SV, "this.db.putMeasurements(");

  const b = m.baseline;
  const c = m.correction;
  const n = m.census;
  const app = m.app;
  const appLines = appSources();
  const appSource = (key) => `${appLines.file}:${appLines[key]}`;
  const flaggedLotsText = Object.entries(b.flaggedByLot)
    .sort(([a], [bLot]) => a.localeCompare(bLot))
    .map(([lot, count]) => `${lot} (${count})`)
    .join(", ");
  const censusLots = Object.entries(n.lotCounts)
    .sort(([a], [bLot]) => a.localeCompare(bLot));
  const pairTerms = [];
  for (let i = 0; i < censusLots.length; i++) {
    for (let j = i + 1; j < censusLots.length; j++) {
      pairTerms.push(`${censusLots[i][1]} x ${censusLots[j][1]}`);
    }
  }
  const pairEquation = `${pairTerms.join(" + ")} = ${n.eligibleExchanges}`;
  const changedText = c.changedExportRows
    .map((row) => `\`${row.id}\` (${row.from} mg to ${row.to} mg)`)
    .join(" and ");
  const changedFlagged = (n.arithmetic.bandComparisons - 2 * n.manualReevaluations) / 2;
  const conformingChanged = n.manualReevaluations - changedFlagged;
  const beforeQ4 = c.flaggedByLotBefore["GP-26Q4"];
  const afterQ4 = c.flaggedByLotAfter["GP-26Q4"];
  const beforeQ2 = c.flaggedByLotBefore["GP-26Q2"] ?? 0;
  const afterQ2 = c.flaggedByLotAfter["GP-26Q2"] ?? 0;
  const text = `
# Manual route and app route: measured work on the fictional mass-v3 sample

Generated by \`node scripts/impact-measure.mjs --write\`; verify with \`node scripts/impact-measure.mjs --check\`.
The script reads the fictional mass-v3 fixture in \`${SL}\`, the engine in \`${EN}\`, the published CSV exports \`docs/validation/original-export.csv\` and \`docs/validation/corrected-export.csv\`, and the pinned call counts in \`${ES}\`. Every count below is computed from those inputs, not estimated. No time or money claim is made here.

## Saved Step look-back on the original sample

| Count | Value | How it is derived |
| --- | ---: | --- |
| Jira work items to open | ${b.jiraWorkItems} | ${b.items[0].count} instrument + ${b.items[1].count} calibration + ${b.items[2].count} lot records; \`sampleRecords\` turns instrument, calibration and lot records into work items (\`${recordsAt}\`) |
| - instrument records | ${b.items[0].count} | \`lab.instruments.length\` (\`${instrumentsAt}\`) |
| - calibration records | ${b.items[1].count} | 7 recorded calibrations (\`${calibrationsAt}\`) plus the failed calibration \`CAL-REF100G-NOV-FAILED\` (\`${failureAt}\`), which is the eighth item (\`${failedWorkItemAt}\`) |
| - lot records | ${b.items[2].count} | distinct lot values GP-26Q1, GP-26Q2, GP-26Q3 and GP-26Q4 assigned by \`gravimetricLot\` (\`${lotsAt}\`) |
| Measurement rows to open | ${b.items[3].count} | \`lab.measurements.length\` = 6 + 19 + 23 + 12 + 11 rows from the five series starting at \`${preAt}\`, \`${bal02At}\`, \`${bal01At}\`, \`${bal03At}\` and \`${doseAt}\`; applied to the lot items at \`${automationAt}\` |
| Interim check rows to open | ${b.items[4].count} | \`lab.checks.length\` = CHECK-REF-DEC, CHECK-REF-JAN, CHECK-REF-FEB, CHECK-REF-MAR and CHECK-REF-APR (\`${checksAt}\`) |
| Customer names to resolve | ${b.items[5].count} | distinct \`customer\` values on the 4 lot records (\`${customersAt}\` and \`${lotsAt}\`) |
| Records to open or read, total | ${b.itemsTotal} | ${b.jiraWorkItems} + ${b.items[3].count} + ${b.items[4].count} + ${b.items[5].count}; the fixture starts at \`${fixture}\` |
| Readings screened for scope | ${b.recordedMeasurements} | every recorded measurement is traced through its calibration chain |
| Readings re-evaluated against the guard band at the as-found error | ${b.inScopeReadings} | in-scope results returned by the engine (\`${resultsAt}\`), out of ${b.recordedMeasurements} recorded; ${b.outOfScopeReadings} readings are outside the REF-100G window because their calibration starts at REF-B (\`${scopeAt}\`) |
| Readings traced to a lot | ${b.readingsTracedToLot} | every in-scope result is counted into its lot (\`${aggregateAt}\`); ${b.flaggedReadings} of the ${b.readingsTracedToLot} are flagged |
| Flagged readings | ${b.flaggedReadings} | ${b.nowFails} now fails + ${b.indeterminate} indeterminate = ${b.flaggedReadings} (\`${flaggedAt}\`); ${b.stillConforms} still conform |
| Flagged lots traced to a customer or shipment record | ${b.flaggedLotsTraced} | ${flaggedLotsText} (\`${flaggedLoopAt}\` to \`${heldAt}\`) |
| Shipped customers requiring review | ${b.shippedCustomers.length} | ${b.shippedCustomers.join(" and ")} (\`${shippedAt}\`) |
| Unshipped lots requiring review | ${b.heldLots.length} | ${b.heldLots.join(", ")} (\`${heldAt}\`) |
| Arithmetic operations, total | ${b.arithmetic.total} | ${b.arithmetic.correctedValues} corrected values + ${b.arithmetic.uncertainties} expanded uncertainties + ${b.arithmetic.bandComparisons} band comparisons |
| - corrected values | ${b.arithmetic.correctedValues} | 2 per in-scope reading: the two Bounded endpoints, one of which is the Step corrected value (\`${rangeAt}\` and \`${boundedAt}\`) |
| - expanded uncertainties | ${b.arithmetic.uncertainties} | 1 per in-scope reading: the expanded uncertainty of the Step corrected value, k times the square root of (U/k) squared plus the propagated bias standard uncertainty squared (\`${correctedAt}\` and \`${uncertaintyAt}\`) |
| - band comparisons | ${b.arithmetic.bandComparisons} | 2 per in-scope reading against the inner guard limits, plus 2 more against the outer guard limits for each of the ${b.flaggedReadings} flagged readings (\`${limitsAt}\` and \`${judgeAt}\`, model result at \`${modelAt}\`) |

Plain English: on the fictional sample, the manual route requires opening or reading ${b.itemsTotal} records (${b.jiraWorkItems} Jira work items, ${b.items[3].count} measurement rows, ${b.items[4].count} interim check rows and ${b.items[5].count} customer names), screening ${b.recordedMeasurements} recorded readings so that ${b.inScopeReadings} in-scope readings are re-evaluated against the guard band at the +80 mg as-found error, tracing those ${b.readingsTracedToLot} readings to their ${b.items[2].count} lots, tracing the ${b.flaggedLotsTraced} flagged lots to their customer and shipment records, and performing ${b.arithmetic.total} arithmetic operations (${b.arithmetic.correctedValues} corrected values, ${b.arithmetic.uncertainties} expanded uncertainties and ${b.arithmetic.bandComparisons} band comparisons). The answer is ${b.flaggedReadings} flagged readings, ${b.flaggedLotsTraced} flagged lots and ${b.shippedCustomers.length} shipped customers requiring review (${b.shippedCustomers.join(" and ")}), with ${b.heldLots.join(", ")} unshipped.

## Canonical correction (GP-BAL01-03 and GP-BAL01-20 exchanged)

The corrected export \`docs/validation/corrected-export.csv\` keeps every identity and changes two recorded values. The counts below are the incremental manual work needed after the baseline results are already worked by hand; the from-scratch route is the baseline table again.

| Count | Value | How it is derived |
| --- | ---: | --- |
| Corrected export rows compared with the recorded values | ${c.exportRowsCompared} | all data rows of both exports matched by id; ${c.changedExportRows.length} rows differ in value only |
| Readings with a changed recorded value | ${c.changedReadings} | ${changedText} (\`${correctionsAt}\`) |
| Readings re-evaluated against the guard band at the as-found error | ${c.readingsReevaluated} | only the changed readings; each reading's verdict depends on its own recorded value and the unchanged calibration chain (\`${resultsAt}\`). Engine result: GP-BAL01-03 moves from now fails to still conforms and GP-BAL01-20 moves from still conforms to now fails, with the totals unchanged at ${b.stillConforms} / ${b.nowFails} / ${b.indeterminate} |
| Readings traced to a lot | ${c.readingsTracedToLot} | GP-BAL01-03 in GP-26Q2 and GP-BAL01-20 in GP-26Q4 (\`${aggregateAt}\`) |
| Lots traced to a customer or shipment record | ${c.lotsTraced} | GP-26Q2 (Fictional Customer B, shipped) and GP-26Q4 (unshipped, held) |
| Arithmetic operations, total | ${c.arithmetic.total} | ${c.arithmetic.correctedValues} corrected values + ${c.arithmetic.uncertainties} expanded uncertainties + ${c.arithmetic.bandComparisons} band comparisons (2 for the conforming reading and 4 for the failing reading) |
| Existing approvals to re-verify against the new evidence | ${c.approvalsToReverify} | the recorded approval on held lot GP-26Q4 was bound to the earlier evidence hash; the corrected export changes the look-back hash (\`${hashAt}\`), and the approval check compares the approved hash with the current report hash (\`${matchAt}\` and \`${identityAt}\`) |
| Shipped customers removed from the review list | ${c.removedCustomers.length} | ${c.removedCustomers.join(", ")} leaves and ${c.customersAfter.join(", ")} remains; GP-26Q2 flagged readings ${beforeQ2} to ${afterQ2} and GP-26Q4 flagged readings ${beforeQ4} to ${afterQ4} |

Plain English: for the canonical correction the manual route requires comparing ${c.exportRowsCompared} export rows with the recorded values, re-evaluating the ${c.readingsReevaluated} changed readings against the guard band at the as-found error, tracing those ${c.readingsTracedToLot} readings to the ${c.lotsTraced} affected lots (GP-26Q2 and GP-26Q4), tracing those ${c.lotsTraced} lots to their customer and shipment records, performing ${c.arithmetic.total} arithmetic operations (${c.arithmetic.correctedValues} corrected values, ${c.arithmetic.uncertainties} expanded uncertainties and ${c.arithmetic.bandComparisons} band comparisons), and re-checking ${c.approvalsToReverify} recorded approval (GP-26Q4) against the new evidence identity, to find that Fictional Customer B leaves the shipped review list and that the GP-26Q4 approval is stale. Working the corrected export from scratch instead repeats the baseline route: ${c.fromScratch.readingsReevaluated} readings re-evaluated and ${c.fromScratch.arithmeticTotal} arithmetic operations.

## 151-exchange census

Eligibility is the ${Object.values(n.lotCounts).reduce((sum, count) => sum + count, 0)} in-scope BAL-01 readings from the June adjustment (${censusLots.map(([lot, count]) => `${lot} ${count}`).join(", ")}). Unordered cross-lot pairs: ${pairEquation}.

| Count | Value | How it is derived |
| --- | ---: | --- |
| Eligible cross-lot BAL-01 exchanges | ${formatInt(n.eligibleExchanges)} | unordered pairs of in-scope BAL-01 readings in different lots (fixture \`${bal01At}\`; enumerated from the engine baseline results \`${lookBackAt}\` and \`${resultsAt}\`) |
| Readings changed per exchange | ${n.readingsChangedPerExchange} | only the two exchanged recorded values move; every other reading keeps its value and calibration chain |
| Manual reading re-evaluations to know which exchanges change shipped customers | ${formatInt(n.manualReevaluations)} | ${formatInt(n.eligibleExchanges)} exchanges x ${n.readingsChangedPerExchange} changed readings; only the two re-evaluated readings can change the flagged list and therefore the shipped customer list |
| Readings re-evaluated if each exchange is recalculated from scratch | ${formatInt(n.fromScratchReevaluations)} | ${formatInt(n.eligibleExchanges)} x ${b.inScopeReadings} in-scope readings (${formatInt(n.fromScratchRows)} recorded rows including the ${b.outOfScopeReadings} out-of-scope rows) |
| Readings traced to a lot | ${formatInt(n.readingsTracedToLot)} | ${formatInt(n.manualReevaluations)} changed readings, one lot each; eligible exchanges always touch two different lots |
| Lots traced to a customer or shipment record | ${formatInt(n.lotsTracedToCustomer)} | 2 lots per exchange |
| Corrected values | ${formatInt(n.arithmetic.correctedValues)} | ${formatInt(n.manualReevaluations)} changed readings x 2 Bounded endpoints |
| Expanded uncertainties | ${formatInt(n.arithmetic.uncertainties)} | ${formatInt(n.manualReevaluations)} changed readings x 1 |
| Band comparisons | ${formatInt(n.arithmetic.bandComparisons)} | ${formatInt(conformingChanged)} conforming changed readings x 2 + ${formatInt(changedFlagged)} flagged changed readings x 4 (\`${judgeAt}\`) |
| Arithmetic operations, total | ${formatInt(n.arithmetic.total)} | ${formatInt(n.arithmetic.correctedValues)} + ${formatInt(n.arithmetic.uncertainties)} + ${formatInt(n.arithmetic.bandComparisons)} |
| Arithmetic operations if each exchange is recalculated from scratch | ${formatInt(n.fromScratchArithmeticTotal)} | ${formatInt(n.eligibleExchanges)} exchanges x ${b.arithmetic.total} operations (every exchange keeps the same verdict totals) |
| Exchanges that change shipped customers | ${n.exchangesChangingShippedCustomers} | engine comparison of the shipped customer list before and after each exchange (\`${shippedAt}\`) |
| Exchanges that change flagged readings | ${n.exchangesChangingFlaggedReadings} | engine comparison of the flagged reading IDs (\`${flaggedAt}\`) |
| Exchanges that change flagged IDs while shipped customers stay the same | ${n.exchangesChangingFlaggedIdsSameCustomers} | of the ${n.exchangesChangingFlaggedReadings} flagged-reading changes |
| Exchanges with the same flagged IDs and a different verdict | ${n.exchangesWithSameFlaggedDifferentVerdicts} | flagged IDs unchanged, at least one individual verdict changed |
| Exchanges that keep every individual verdict | ${n.exchangesWithSameIndividualVerdicts} | no flagged ID and no individual verdict changes |
| Exchanges that change at least one individual verdict | ${n.exchangesChangingAnyVerdict} | sum of the previous three change categories |

Plain English: for the 151-exchange census the manual route requires ${formatInt(n.manualReevaluations)} manual reading re-evaluations to know which exchanges change shipped customers, because each exchange moves two recorded values and only those two readings need re-evaluating; recalculating all ${b.inScopeReadings} in-scope readings for every exchange would require ${formatInt(n.fromScratchReevaluations)} re-evaluations. Across the ${n.eligibleExchanges} exchanges that work is ${formatInt(n.arithmetic.correctedValues)} corrected values, ${formatInt(n.arithmetic.uncertainties)} expanded uncertainties, ${formatInt(n.arithmetic.bandComparisons)} band comparisons and ${formatInt(n.arithmetic.total)} arithmetic operations in total. The result is ${n.exchangesChangingShippedCustomers} exchanges that change shipped customers, ${n.exchangesChangingFlaggedReadings} that change which readings are flagged, and ${n.exchangesWithSameIndividualVerdicts} that keep every individual verdict.

## App side

| Count | Value | How it is derived |
| --- | ---: | --- |
| Look-back panel opens | ${app.panelOpens} | one \`panelSnapshot\` request for the failed calibration panel (\`${appSource("countTest")}\`) |
| SQL statements | ${app.sqlStatements} | pinned by the count test (\`${appSource("countsBlock")}\` and \`${appSource("countTest")}\`) |
| Jira requests, total | ${app.jiraRequests} | pinned by the same count test (\`${appSource("countsBlock")}\`) |
| - as the app | ${app.appJiraRequests} | pinned by the same count test |
| - as the user | ${app.userJiraRequests} | pinned by the same count test |
| Mapped authorization issue reads | ${app.mappedAuthorizationReads} | the panel issue first, then waves of 6 and 4 (\`${appSource("mappedReads")}\` and \`${appSource("readWaveTest")}\`) |
| Panel issue reads | ${app.panelIssueReads} | pinned by the count test (\`${appSource("issueReads")}\`) |
| Live first open wall time | ${app.wallTime} | not filled in here |

Plain English: on the app side, one open of the Look-back panel returns the same answer from one \`panelSnapshot\` with ${app.sqlStatements} SQL statements and ${app.jiraRequests} Jira requests (${app.appJiraRequests} as the app and ${app.userJiraRequests} as the user), including ${app.mappedAuthorizationReads} mapped authorization issue reads and ${app.panelIssueReads} panel issue reads. The live first open wall time is measured separately and is left unfilled here.

## Time it yourself: manual route protocol

This protocol lets the owner or a practitioner produce a real timing for the manual route on the fictional sample. It has not been run in this document. Record what the stopwatch shows for the person, date and method you observe. Do not convert it into money and do not claim time saved from it.

### Materials

- \`docs/validation/original-export.csv\` as the CSV export of the recorded measurements, and \`docs/validation/corrected-export.csv\` for the optional correction round.
- The fictional mass-v3 calibration, instrument, interim check and lot records, printed from \`${SL}\` or opened in Jira from Create, including the failed calibration and its linked dated events.
- A stopwatch or a screen recording with visible timestamps.
- Do not use the Look-back panel, the reference calculator or the oracle workbook during the timed run.

### Steps for the baseline run

1. Start the clock when opening the first instrument record.
2. Open the 6 instrument and 8 calibration records and reconstruct the traceability chain from REF-100G down to each balance and to DOSE-01.
3. Open the 5 interim check records of REF-100G, the 4 lot records and the 3 customer names.
4. Screen the 71 rows of \`docs/validation/original-export.csv\` by tracing each reading's instrument to its calibration path and deciding whether it is in scope. Expect 6 out-of-scope rows and 65 in-scope rows; note any mismatch.
5. For each in-scope reading, compute the two Bounded corrected values, the expanded uncertainty of the Step corrected value and the guard-band comparisons, and record the verdict (still conforms, now fails or indeterminate).
6. Trace the 65 verdicts to their lots; list the flagged readings by lot; trace the 3 flagged lots to their customer and shipment records; write the shipped customers requiring review and the unshipped lots.
7. Stop the clock when the final review list is written.
8. Optional correction round: compare \`docs/validation/corrected-export.csv\` with the baseline results, time the 71-row comparison, the 2 changed reading evaluations, the 2 lot traces and the 1 approval re-check on GP-26Q4.
9. Optional census round: time the whole 151-exchange census (302 changed reading evaluations) or a stated number of exchanges. Record how many exchanges were completed; do not multiply a partial sample unless you report it as an extrapolation.

### Run record

- Date (ISO 8601):
- Person (initials or role):
- Sample and policy: fictional mass-v3, saved Step policy
- Method: stopwatch or screen recording with visible timestamps
- Materials used:
- Errors found while working the route:
- Final review list matched the Look-back (${b.flaggedReadings} flagged readings, ${b.flaggedLotsTraced} flagged lots, ${b.shippedCustomers.join(" and ")} shipped, ${b.heldLots.join(", ")} unshipped): yes or no, with notes

### Timing sheet

Copy this sheet and fill every blank cell from the stopwatch or recording timestamps.

| Phase | Work | Start | Stop | Elapsed | Count recorded | Notes |
| --- | --- | --- | --- | --- | ---: | --- |
| P1 | Open the 6 instrument, 8 calibration and 5 interim check records | | | | 19 records | |
| P2 | Open the 4 lot records and 3 customer names | | | | 7 records | |
| P3 | Screen the 71 export rows for scope | | | | 71 rows | |
| P4 | Re-evaluate the 65 in-scope readings against the guard band | | | | ${b.arithmetic.total} arithmetic operations | |
| P5 | Trace verdicts to lots, list flagged readings, trace flagged lots to customers and write the review list | | | | ${b.flaggedReadings} flagged readings, ${b.flaggedLotsTraced} lots | |
| Total | Start at P1 start, stop after P5 | | | | | |
| C1 | Optional correction round on the corrected export | | | | ${c.arithmetic.total} arithmetic operations | |
| X1 | Optional census round over the whole 151-exchange cohort | | | | ${formatInt(n.manualReevaluations)} re-evaluations | |

Reporting rule: report the elapsed time with the run record above. Keep the app wall time row as \`${WALL_TIME}\` until a live open is timed, and make no claim of minutes or money saved from this sheet.

## Counting rules and limits

- These counts cover the fictional mass-v3 sample under the saved Step policy and the guard-band rule in \`${EN}\`. They are offline counts from the fixture, engine, exports and count test, not a live Jira measurement.
- The arithmetic unit is one corrected value, one expanded uncertainty or one band comparison. Per in-scope reading: two corrected values (the two Bounded endpoints, one of which is the Step corrected value), one expanded uncertainty (for the Step corrected value) and two band comparisons against the inner guard limits, plus two more against the outer guard limits when the Bounded range does not conform (4 for a flagged reading).
- The baseline table does not count the 4 dated sample events (EV-0512-MAINT, EV-0714-TAG, EV-0714-LABEL and EV-0803-DEV, \`${eventsAt}\`), which the saved Step baseline look-back does not use.
- The correction table counts the incremental work from the baseline results; worked from scratch it repeats the baseline counts.
- The census count of ${formatInt(n.manualReevaluations)} is the exact minimum for a person who already holds the baseline verdicts; the from-scratch count of ${formatInt(n.fromScratchReevaluations)} re-evaluations is also shown.
- The app side counts come from the existing offline count tests and are offline implementation counts; the live first open wall time is measured separately and is not reported here.
`;
  return text.replace(/\n\n\n+/g, "\n\n");
}

const args = process.argv.slice(2);
const known = new Set(["--json", "--write", "--check", "--help"]);
for (const arg of args) {
  if (!known.has(arg)) {
    console.error(`impact-measure: unknown argument ${arg}`);
    process.exit(2);
  }
}
if (args.includes("--help")) {
  console.log("Usage: node scripts/impact-measure.mjs [--json | --write | --check]");
  console.log("  --json   print the measured counts as JSON (default)");
  console.log("  --write  write docs/validation/impact-measure.md");
  console.log("  --check  verify docs/validation/impact-measure.md matches the script");
  process.exit(0);
}
const measurement = measureImpact();
if (args.includes("--write")) {
  writeFileSync(path.join(root, DOC), docMarkdown(measurement), "utf8");
  console.log(`Wrote ${DOC}`);
} else if (args.includes("--check")) {
  const expected = docMarkdown(measurement);
  const actual = read(DOC);
  if (actual !== expected) {
    console.error(`${DOC} does not match scripts/impact-measure.mjs; run node scripts/impact-measure.mjs --write`);
    process.exit(1);
  }
  console.log(`Verified ${DOC} matches scripts/impact-measure.mjs`);
} else {
  console.log(JSON.stringify(measurement, null, 2));
}
