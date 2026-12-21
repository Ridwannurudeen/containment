import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { flagged, lookBack, type Lab } from "../../shared/engine.ts";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../../shared/sample-lab.ts";

const root = new URL("../../../../", import.meta.url);
const script = fileURLToPath(new URL("scripts/impact-measure.mjs", root));
const documentPath = fileURLToPath(new URL("docs/validation/impact-measure.md", root));
const generate = fileURLToPath(new URL("docs/validation/reference/generate.mjs", root));

function runNode(file: string, args: string[]): string {
  return execFileSync(process.execPath, [file, ...args], {
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
}

interface Arithmetic {
  correctedValues: number;
  uncertainties: number;
  bandComparisons: number;
  total: number;
}

interface ImpactMeasurement {
  sample: string;
  baseline: {
    items: { key: string; label: string; count: number }[];
    itemsTotal: number;
    jiraWorkItems: number;
    recordedMeasurements: number;
    inScopeReadings: number;
    outOfScopeReadings: number;
    stillConforms: number;
    nowFails: number;
    indeterminate: number;
    flaggedReadings: number;
    readingsTracedToLot: number;
    flaggedByLot: Record<string, number>;
    flaggedLotsTraced: number;
    shippedCustomers: string[];
    heldLots: string[];
    arithmetic: Arithmetic;
  };
  correction: {
    exportRowsCompared: number;
    changedExportRows: { id: string; from: number; to: number }[];
    changedReadings: number;
    readingsReevaluated: number;
    readingsTracedToLot: number;
    lotsTraced: number;
    arithmetic: Arithmetic;
    approvalsToReverify: number;
    evidenceHashChanged: boolean;
    customersBefore: string[];
    customersAfter: string[];
    removedCustomers: string[];
    addedCustomers: string[];
    flaggedByLotBefore: Record<string, number>;
    flaggedByLotAfter: Record<string, number>;
    verdictsChanged: { id: string; before: string; after: string }[];
    fromScratch: { readingsReevaluated: number; arithmeticTotal: number };
  };
  census: {
    eligibleExchanges: number;
    readingsChangedPerExchange: number;
    manualReevaluations: number;
    fromScratchReevaluations: number;
    fromScratchRows: number;
    readingsTracedToLot: number;
    lotsTracedToCustomer: number;
    arithmetic: Arithmetic;
    fromScratchArithmeticTotal: number;
    exchangesChangingShippedCustomers: number;
    exchangesChangingFlaggedReadings: number;
    exchangesChangingFlaggedIdsSameCustomers: number;
    exchangesWithSameFlaggedDifferentVerdicts: number;
    exchangesWithSameIndividualVerdicts: number;
    exchangesChangingAnyVerdict: number;
    lotCounts: Record<string, number>;
  };
  app: {
    panelOpens: number;
    sqlStatements: number;
    jiraRequests: number;
    appJiraRequests: number;
    userJiraRequests: number;
    mappedAuthorizationReads: number;
    panelIssueReads: number;
    wallTime: string;
  };
}

interface CsvRow {
  id: string;
  instrumentId: string;
  at: string;
  value: number;
  lot: string;
}

interface ReferenceRow {
  id: string;
  instrument: string;
  at: string;
  value: number;
  lot: string;
  customer: string;
  shipped: boolean;
  inScope: boolean;
  verdict: string;
}

interface ReferenceReport {
  rows: ReferenceRow[];
  counts: Record<string, number>;
  flagged: string[];
  shippedCustomers: string[];
}

interface ReferencePackage {
  results: {
    baseline: ReferenceReport;
    corrected: ReferenceReport;
    [name: string]: ReferenceReport;
  };
}

interface CensusPair {
  left: string;
  right: string;
  lots: string;
  bothInScope: boolean;
  crossLot: boolean;
  sameTotals: boolean;
  reviewChanged: boolean;
  customersChanged: boolean;
  verdictsChanged: boolean;
  category: string;
  report: ReferenceReport;
}

const reference = JSON.parse(runNode(generate, ["--json"])) as ReferencePackage;
const census = JSON.parse(runNode(generate, ["--census"])) as CensusPair[];
const rawMeasurement = runNode(script, ["--json"]);
const measurement = JSON.parse(rawMeasurement) as ImpactMeasurement;

function readCsv(name: string): CsvRow[] {
  const file = fileURLToPath(new URL(`docs/validation/${name}`, root));
  const [header, ...lines] = readFileSync(file, "utf8").trim().split(/\r?\n/);
  assert.equal(header, "id,instrumentId,at,value,lot");
  return lines.map((line) => {
    const [id, instrumentId, at, value, lot] = line.split(",");
    return { id, instrumentId, at, value: Number(value), lot };
  });
}

/** Scope by walking the fixture's own calibration records, without the engine. */
function inScopeFromFixture(lab: Lab, failureInstrument: string, failureAt: string): string[] {
  const resets = lab.calibrations.filter((c) => c.result === "pass" || c.standardId !== undefined);
  const lastReset = (instrumentId: string, at: string) =>
    resets
      .filter((c) => c.instrumentId === instrumentId && Date.parse(c.at) < Date.parse(at))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))
      .at(-1);
  const rootReset = lastReset(failureInstrument, failureAt);
  const ids: string[] = [];
  for (const row of lab.measurements) {
    let reset = lastReset(row.instrumentId, row.at);
    const seen = new Set<string>();
    let rootUse: string | undefined;
    while (reset && !seen.has(reset.id)) {
      seen.add(reset.id);
      if (!reset.standardId) break;
      if (reset.standardId === failureInstrument) {
        rootUse = reset.at;
        break;
      }
      reset = lastReset(reset.standardId, reset.at);
    }
    if (!rootUse) continue;
    const use = Date.parse(rootUse);
    if ((!rootReset || use > Date.parse(rootReset.at)) && use <= Date.parse(failureAt)) ids.push(row.id);
  }
  return ids.sort();
}

function flaggedByLotOf(rows: { lot: string; flagged: boolean }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) if (row.flagged) counts[row.lot] = (counts[row.lot] ?? 0) + 1;
  return counts;
}

test("the impact measurement script reports the baseline manual route recomputed from the fixture and the engine", () => {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const engine = lookBack(lab, sample.failure, "step");

  const inScopeIds = inScopeFromFixture(lab, sample.failure.instrumentId, sample.failure.at);
  const lotIds = [...new Set(lab.measurements.map((row) => row.lot))];
  const customerNames = [...new Set(lab.measurements.map((row) => row.customer))];
  const calibrations = lab.calibrations.length +
    (lab.calibrations.some((row) => row.id === sample.failureId) ? 0 : 1);

  assert.equal(lab.measurements.length, 71);
  assert.equal(lab.instruments.length, 6);
  assert.equal(calibrations, 8);
  assert.equal(lab.checks?.length, 5);
  assert.equal(lotIds.length, 4);
  assert.equal(customerNames.length, 3);
  assert.equal(inScopeIds.length, 65);
  assert.equal(lab.measurements.length - inScopeIds.length, 6);

  // The independent reference calculator uses its own transcription and agrees with the engine on the fixture.
  assert.equal(reference.results.baseline.rows.length, lab.measurements.length);
  assert.equal(reference.results.baseline.rows.filter((row) => row.inScope).length, inScopeIds.length);
  assert.equal(reference.results.baseline.counts["out of scope"], 6);
  const engineFlagged = engine.results.filter(flagged);
  assert.deepEqual(
    engineFlagged.map((row) => row.measurementId).sort(),
    reference.results.baseline.flagged,
  );
  assert.deepEqual(
    Object.fromEntries(reference.results.baseline.rows.map((row) => [row.id, row.inScope])),
    Object.fromEntries(lab.measurements.map((row) => [row.id, inScopeIds.includes(row.id)])),
  );

  const stillConforms = reference.results.baseline.rows.filter((row) => row.verdict === "conform").length;
  const nowFails = reference.results.baseline.rows.filter((row) => row.verdict === "fail").length;
  const indeterminate = reference.results.baseline.rows.filter((row) => row.verdict === "indeterminate").length;
  assert.equal(stillConforms, engine.counts["still conforms"]);
  assert.equal(nowFails, engine.counts["now fails"]);
  assert.equal(indeterminate, engine.counts.indeterminate);

  let correctedValues = 0;
  let uncertainties = 0;
  let bandComparisons = 0;
  for (const row of engine.results) {
    const bounded = row.models.bounded.corrected;
    const step = row.models.step.corrected;
    const endpoints = bounded[0] === bounded[1] ? 1 : 2;
    assert.equal(endpoints, 2, `${row.measurementId} keeps two Bounded endpoints`);
    assert.ok(
      Math.abs(step[0] - bounded[0]) < 1e-9 || Math.abs(step[0] - bounded[1]) < 1e-9,
      `${row.measurementId} Step corrected value is a Bounded endpoint`,
    );
    correctedValues += endpoints;
    uncertainties += 1;
    bandComparisons += flagged(row) ? 4 : 2;
  }
  const expectedArithmetic: Arithmetic = {
    correctedValues,
    uncertainties,
    bandComparisons,
    total: correctedValues + uncertainties + bandComparisons,
  };

  const expectedFlaggedByLot = flaggedByLotOf(
    engineFlagged.map((row) => ({ lot: row.lot, flagged: true })),
  );
  const shippedCustomers = [
    ...new Set(engineFlagged.filter((row) => row.shipped).map((row) => row.customer)),
  ].sort();
  const heldLots = [
    ...new Set(engineFlagged.filter((row) => !row.shipped).map((row) => row.lot)),
  ].sort();

  const baseline = measurement.baseline;
  const items = Object.fromEntries(baseline.items.map((entry) => [entry.key, entry.count]));
  assert.deepEqual(items, {
    instruments: lab.instruments.length,
    calibrations,
    lots: lotIds.length,
    measurements: lab.measurements.length,
    interimChecks: lab.checks?.length,
    customers: customerNames.length,
  });
  assert.equal(baseline.jiraWorkItems, lab.instruments.length + calibrations + lotIds.length);
  assert.equal(
    baseline.itemsTotal,
    baseline.jiraWorkItems + lab.measurements.length + (lab.checks?.length ?? 0) + customerNames.length,
  );
  assert.equal(baseline.recordedMeasurements, lab.measurements.length);
  assert.equal(baseline.inScopeReadings, inScopeIds.length);
  assert.equal(baseline.outOfScopeReadings, 6);
  assert.equal(baseline.stillConforms, stillConforms);
  assert.equal(baseline.nowFails, nowFails);
  assert.equal(baseline.indeterminate, indeterminate);
  assert.equal(baseline.flaggedReadings, engineFlagged.length);
  assert.equal(baseline.readingsTracedToLot, engine.results.length);
  assert.deepEqual(baseline.flaggedByLot, expectedFlaggedByLot);
  assert.equal(baseline.flaggedLotsTraced, Object.keys(expectedFlaggedByLot).length);
  assert.deepEqual(baseline.shippedCustomers, shippedCustomers);
  assert.deepEqual(baseline.heldLots, heldLots);
  assert.deepEqual(baseline.arithmetic, expectedArithmetic);
});

test("the impact measurement script reports the canonical correction manual route recomputed from the exports", () => {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const baseline = lookBack(lab, sample.failure, "step");

  const original = readCsv("original-export.csv");
  const corrected = readCsv("corrected-export.csv");
  assert.equal(original.length, lab.measurements.length);
  assert.equal(corrected.length, original.length);
  for (let index = 0; index < original.length; index++) {
    assert.equal(corrected[index].id, original[index].id);
    assert.equal(corrected[index].instrumentId, original[index].instrumentId);
    assert.equal(corrected[index].at, original[index].at);
    assert.equal(corrected[index].lot, original[index].lot);
  }
  const changedRows = original
    .map((row, index) => ({ id: row.id, from: row.value, to: corrected[index].value }))
    .filter((row) => row.from !== row.to);
  assert.deepEqual(
    changedRows.map((row) => [row.id, row.to]),
    MASS_V3_CORRECTIONS.map(([id, value]) => [id, value]),
  );

  const changedValues = new Map(changedRows.map((row) => [row.id, row.to]));
  const correctedLab: Lab = {
    ...lab,
    measurements: lab.measurements.map((row) => ({
      ...row,
      value: changedValues.get(row.id) ?? row.value,
    })),
  };
  const after = lookBack(correctedLab, sample.failure, "step");

  // The independent reference calculator agrees on the changed verdicts and the shipped customer list.
  const referenceVerdictChanges = reference.results.baseline.rows
    .map((row, index) => ({ id: row.id, before: row.verdict, after: reference.results.corrected.rows[index].verdict }))
    .filter((row) => row.before !== row.after);
  assert.equal(referenceVerdictChanges.length, 2);
  const engineVerdictChanges = after.results
    .map((row) => {
      const before = baseline.results.find((entry) => entry.measurementId === row.measurementId)!;
      return { id: row.measurementId, before: before.overall, after: row.overall };
    })
    .filter((row) => row.before !== row.after);
  assert.deepEqual(
    engineVerdictChanges.map((row) => row.id).sort(),
    referenceVerdictChanges.map((row) => row.id).sort(),
  );
  assert.deepEqual(
    after.customers.map((group) => group.customer).sort(),
    reference.results.corrected.shippedCustomers,
  );
  assert.deepEqual(
    baseline.customers.map((group) => group.customer).sort(),
    reference.results.baseline.shippedCustomers,
  );

  const baselineById = new Map(baseline.results.map((row) => [row.measurementId, row]));
  const changedReadings = after.results.filter(
    (row) => baselineById.get(row.measurementId)!.value !== row.value,
  );
  assert.equal(changedReadings.length, 2);
  let correctedValues = 0;
  let uncertainties = 0;
  let bandComparisons = 0;
  for (const row of changedReadings) {
    const bounded = row.models.bounded.corrected;
    correctedValues += bounded[0] === bounded[1] ? 1 : 2;
    uncertainties += 1;
    bandComparisons += flagged(row) ? 4 : 2;
  }
  const expectedArithmetic: Arithmetic = {
    correctedValues,
    uncertainties,
    bandComparisons,
    total: correctedValues + uncertainties + bandComparisons,
  };

  const affectedLots = [...new Set(changedReadings.map((row) => row.lot))].sort();
  assert.equal(affectedLots.length, 2);
  const flaggedCounts = (rows: typeof baseline.results) => {
    const counts: Record<string, number> = Object.fromEntries(rows.map((row) => [row.lot, 0]));
    for (const row of rows) if (flagged(row)) counts[row.lot] += 1;
    return counts;
  };
  const beforeByLot = flaggedCounts(baseline.results);
  const afterByLot = flaggedCounts(after.results);
  const customersBefore = baseline.customers.map((group) => group.customer).sort();
  const customersAfter = after.customers.map((group) => group.customer).sort();

  const correction = measurement.correction;
  assert.equal(correction.exportRowsCompared, original.length);
  assert.deepEqual(
    correction.changedExportRows.map((row) => [row.id, row.from, row.to]),
    changedRows.map((row) => [row.id, row.from, row.to]),
  );
  assert.equal(correction.changedReadings, changedRows.length);
  assert.equal(correction.readingsReevaluated, changedReadings.length);
  assert.equal(correction.readingsTracedToLot, changedReadings.length);
  assert.equal(correction.lotsTraced, affectedLots.length);
  assert.deepEqual(correction.arithmetic, expectedArithmetic);
  assert.equal(correction.approvalsToReverify, baseline.held.length);
  assert.equal(baseline.held.length, 1);
  assert.equal(correction.evidenceHashChanged, baseline.hash !== after.hash);
  assert.equal(baseline.hash !== after.hash, true);
  assert.deepEqual(correction.customersBefore, customersBefore);
  assert.deepEqual(correction.customersAfter, customersAfter);
  assert.deepEqual(correction.removedCustomers, customersBefore.filter((name) => !customersAfter.includes(name)));
  assert.deepEqual(correction.removedCustomers, ["Fictional Customer B"]);
  assert.deepEqual(correction.addedCustomers, customersAfter.filter((name) => !customersBefore.includes(name)));
  assert.deepEqual(correction.flaggedByLotBefore, beforeByLot);
  assert.deepEqual(correction.flaggedByLotAfter, afterByLot);
  assert.deepEqual(
    correction.verdictsChanged.map((row) => [row.id, row.before, row.after]).sort(),
    engineVerdictChanges.map((row) => [row.id, row.before, row.after]).sort(),
  );
  assert.equal(correction.fromScratch.readingsReevaluated, baseline.results.length);
  assert.equal(correction.fromScratch.arithmeticTotal, measurement.baseline.arithmetic.total);
});

test("the impact measurement script reports the 151-exchange census manual route recomputed from the fixture", () => {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const inScope = new Set(inScopeFromFixture(lab, sample.failure.instrumentId, sample.failure.at));
  const balanceRows = lab.measurements.filter(
    (row) => row.instrumentId === "BAL-01" && inScope.has(row.id),
  );
  const lotCounts: Record<string, number> = {};
  for (const row of balanceRows) lotCounts[row.lot] = (lotCounts[row.lot] ?? 0) + 1;
  const lotNames = Object.keys(lotCounts).sort();
  let eligibleExchanges = 0;
  for (let i = 0; i < lotNames.length; i++) {
    for (let j = i + 1; j < lotNames.length; j++) {
      eligibleExchanges += lotCounts[lotNames[i]] * lotCounts[lotNames[j]];
    }
  }
  assert.equal(eligibleExchanges, 151);
  assert.equal(census.length, eligibleExchanges);
  assert.deepEqual(
    census.map((pair) => [pair.left, pair.right].sort().join("/")).sort(),
    balanceRows
      .flatMap((left, index) =>
        balanceRows
          .slice(index + 1)
          .filter((right) => right.lot !== left.lot)
          .map((right) => [left.id, right.id].sort().join("/")),
      )
      .sort(),
  );

  // Each exchange moves two recorded values, so two readings per exchange need re-evaluation.
  const manualReevaluations = census.length * 2;
  let correctedValues = 0;
  let uncertainties = 0;
  let bandComparisons = 0;
  let evaluated = 0;
  for (const pair of census) {
    for (const id of [pair.left, pair.right]) {
      const row = pair.report.rows.find((entry) => entry.id === id);
      assert.ok(row, `${pair.left}/${pair.right} keeps ${id}`);
      const isFlagged = row.verdict === "fail" || row.verdict === "indeterminate";
      evaluated += 1;
      correctedValues += 2;
      uncertainties += 1;
      bandComparisons += isFlagged ? 4 : 2;
    }
  }
  assert.equal(evaluated, manualReevaluations);
  const expectedArithmetic: Arithmetic = {
    correctedValues,
    uncertainties,
    bandComparisons,
    total: correctedValues + uncertainties + bandComparisons,
  };

  const baselineRows = new Map(reference.results.baseline.rows.map((row) => [row.id, row.verdict]));
  const verdictChanges = census.filter((pair) => pair.verdictsChanged).length;
  assert.equal(verdictChanges, census.filter((pair) => pair.report.rows.some((row) => baselineRows.get(row.id) !== row.verdict)).length);

  const result = measurement.census;
  assert.equal(result.eligibleExchanges, eligibleExchanges);
  assert.equal(result.readingsChangedPerExchange, 2);
  assert.equal(result.manualReevaluations, manualReevaluations);
  assert.equal(result.fromScratchReevaluations, eligibleExchanges * inScope.size);
  assert.equal(result.fromScratchRows, eligibleExchanges * lab.measurements.length);
  assert.equal(result.readingsTracedToLot, manualReevaluations);
  assert.equal(result.lotsTracedToCustomer, manualReevaluations);
  assert.deepEqual(result.arithmetic, expectedArithmetic);
  assert.equal(result.fromScratchArithmeticTotal, eligibleExchanges * measurement.baseline.arithmetic.total);
  assert.equal(result.exchangesChangingShippedCustomers, census.filter((pair) => pair.customersChanged).length);
  assert.equal(result.exchangesChangingShippedCustomers, 16);
  assert.equal(result.exchangesChangingFlaggedReadings, census.filter((pair) => pair.reviewChanged).length);
  assert.equal(result.exchangesChangingFlaggedReadings, 52);
  assert.equal(result.exchangesChangingFlaggedIdsSameCustomers, census.filter((pair) => !pair.customersChanged && pair.reviewChanged).length);
  assert.equal(result.exchangesWithSameFlaggedDifferentVerdicts, census.filter((pair) => !pair.reviewChanged && pair.verdictsChanged).length);
  assert.equal(result.exchangesWithSameIndividualVerdicts, census.filter((pair) => !pair.reviewChanged && !pair.verdictsChanged).length);
  assert.equal(result.exchangesChangingAnyVerdict, verdictChanges);
  assert.deepEqual(result.lotCounts, lotCounts);
});

test("the impact measurement script reports the app side counts pinned by the existing count tests", () => {
  const source = readFileSync(new URL("forge/test/error-surface.test.ts", root), "utf8");
  const title = /test\("one cold production-configured panelSnapshot stays pinned to (\d+) SQL and (\d+) Jira calls"/.exec(source);
  assert.ok(title, "count test title");
  const countSource = source.slice(title.index);
  const block = /assert\.deepEqual\(w\.counts\(\), \{\s*sql: (\d+),\s*ddl: (\d+),\s*jira: (\d+),\s*appJira: (\d+),\s*userJira: (\d+),\s*\}\);/.exec(countSource);
  assert.ok(block, "pinned count block");
  const issueReads = /assert\.equal\(issueReads\.length, (\d+)\);/.exec(countSource);
  assert.ok(issueReads, "panel issue reads");
  const sqlStatements = Number(block[1]);
  const ddl = Number(block[2]);
  const jiraRequests = Number(block[3]);
  const appJiraRequests = Number(block[4]);
  const userJiraRequests = Number(block[5]);
  assert.equal(ddl, 0);
  assert.equal(Number(title[1]), sqlStatements);
  assert.equal(Number(title[2]), jiraRequests);
  assert.equal(appJiraRequests + userJiraRequests, jiraRequests);

  const waveHeading = 'test("mapped authorization reads start the panel issue first, then batches of six and four"';
  const waveIndex = source.indexOf(waveHeading);
  assert.ok(waveIndex >= 0, "read wave test title");
  const mapped = /assert\.equal\(mappedIds\.length, (\d+)\);/.exec(source.slice(waveIndex));
  assert.ok(mapped, "mapped authorization reads");

  assert.deepEqual(measurement.app, {
    panelOpens: 1,
    sqlStatements,
    appJiraRequests,
    userJiraRequests,
    jiraRequests,
    mappedAuthorizationReads: Number(mapped[1]),
    panelIssueReads: Number(issueReads[1]),
    wallTime: "live first open measured separately",
  });
});

test("the generated impact measure document is current, uses the required wording and has no long dashes", () => {
  const output = runNode(script, ["--check"]);
  assert.match(output, /Verified docs\/validation\/impact-measure\.md/);
  const document = readFileSync(documentPath, "utf8");
  assert.ok(document.includes("on the fictional sample, the manual route requires"));
  assert.ok(document.includes("live first open measured separately"));
  assert.doesNotMatch(document, /[\u2013\u2014]/);
  assert.match(document, /scripts\/impact-measure\.mjs --write/);
  assert.match(document, /scripts\/impact-measure\.mjs --check/);
});

test("the impact measurement is deterministic", () => {
  const second = runNode(script, ["--json"]);
  assert.equal(second, rawMeasurement);
  assert.deepEqual(JSON.parse(second), measurement);
});
