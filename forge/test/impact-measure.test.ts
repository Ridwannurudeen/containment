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

interface ImpactMeasurement {
  sample: string;
  series: { prefix: string; count: number }[];
  calibrations: { passing: number; records: number };
  baseline: {
    recordedMeasurements: number;
    inScopeReadings: number;
    outOfScopeReadings: number;
    stillConforms: number;
    nowFails: number;
    indeterminate: number;
    flaggedReadings: number;
    flaggedByLot: Record<string, number>;
    flaggedLots: string[];
    flaggedLotCount: number;
    totalLots: number;
    shippedCustomers: string[];
    heldLots: string[];
  };
  correction: {
    exportRowsCompared: number;
    changedExportRows: { id: string; from: number; to: number }[];
    changedReadings: number;
    stillConforms: number;
    nowFails: number;
    indeterminate: number;
    flaggedReadings: number;
    flaggedByLot: Record<string, number>;
    flaggedLots: string[];
    flaggedLotCount: number;
    totalLots: number;
    shippedCustomers: string[];
    removedCustomers: string[];
    heldLots: string[];
    approvalsStale: number;
    evidenceHashChanged: boolean;
  };
  hops: {
    failedCalibration: number;
    chainInstruments: number;
    chainCalibrations: number;
    chainRecords: number;
    measurements: number;
    measurementsInScope: number;
    lots: number;
    secondPersonApproval: number;
    noticeDrafts: number;
    jiraWorkItems: number;
    afterCorrection: {
      noticeDrafts: number;
      noticeDraftsToKeep: number;
      noticeDraftsToWithdraw: number;
      jiraWorkItems: number;
    };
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

const reference = JSON.parse(runNode(generate, ["--json"])) as ReferencePackage;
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

test("the impact measurement script reports the baseline review-scope narrowing recomputed from the fixture and the engine", () => {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const engine = lookBack(lab, sample.failure, "step");

  const inScopeIds = inScopeFromFixture(lab, sample.failure.instrumentId, sample.failure.at);
  const allLots = [...new Set(lab.measurements.map((row) => row.lot))].sort();

  assert.equal(lab.measurements.length, 71);
  assert.equal(inScopeIds.length, 65);
  assert.equal(lab.measurements.length - inScopeIds.length, 6);
  assert.equal(allLots.length, 4);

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
  assert.equal(stillConforms, 49);
  assert.equal(nowFails, 8);
  assert.equal(indeterminate, 8);
  assert.equal(engineFlagged.length, 16);

  const flaggedLots = [...new Set(engineFlagged.map((row) => row.lot))].sort();
  const expectedFlaggedByLot: Record<string, number> = Object.fromEntries(allLots.map((lot) => [lot, 0]));
  for (const row of engineFlagged) expectedFlaggedByLot[row.lot] += 1;
  assert.deepEqual(expectedFlaggedByLot, {
    "GP-26Q1": 0,
    "GP-26Q2": 1,
    "GP-26Q3": 8,
    "GP-26Q4": 7,
  });
  const shippedCustomers = [
    ...new Set(engineFlagged.filter((row) => row.shipped).map((row) => row.customer)),
  ].sort();
  const heldLots = [
    ...new Set(engineFlagged.filter((row) => !row.shipped).map((row) => row.lot)),
  ].sort();
  assert.deepEqual(flaggedLots, ["GP-26Q2", "GP-26Q3", "GP-26Q4"]);
  assert.deepEqual(shippedCustomers, ["Fictional Customer B", "Fictional Customer C"]);
  assert.deepEqual(heldLots, ["GP-26Q4"]);

  assert.deepEqual(measurement.baseline, {
    recordedMeasurements: lab.measurements.length,
    inScopeReadings: inScopeIds.length,
    outOfScopeReadings: lab.measurements.length - inScopeIds.length,
    stillConforms,
    nowFails,
    indeterminate,
    flaggedReadings: engineFlagged.length,
    flaggedByLot: expectedFlaggedByLot,
    flaggedLots,
    flaggedLotCount: flaggedLots.length,
    totalLots: allLots.length,
    shippedCustomers,
    heldLots,
  });
});

test("the impact measurement script reports the review-scope narrowing after the canonical correction recomputed from the exports", () => {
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
  assert.equal(changedRows.length, 2);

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

  const allLots = [...new Set(lab.measurements.map((row) => row.lot))].sort();
  const afterFlagged = after.results.filter(flagged);
  assert.equal(afterFlagged.length, 16);
  assert.equal(after.counts["still conforms"], 49);
  assert.equal(after.counts["now fails"], 8);
  assert.equal(after.counts.indeterminate, 8);
  const afterFlaggedLots = [...new Set(afterFlagged.map((row) => row.lot))].sort();
  const expectedAfterFlaggedByLot: Record<string, number> = Object.fromEntries(allLots.map((lot) => [lot, 0]));
  for (const row of afterFlagged) expectedAfterFlaggedByLot[row.lot] += 1;
  assert.deepEqual(expectedAfterFlaggedByLot, {
    "GP-26Q1": 0,
    "GP-26Q2": 0,
    "GP-26Q3": 8,
    "GP-26Q4": 8,
  });
  assert.deepEqual(afterFlaggedLots, ["GP-26Q3", "GP-26Q4"]);
  const afterShippedCustomers = [
    ...new Set(afterFlagged.filter((row) => row.shipped).map((row) => row.customer)),
  ].sort();
  assert.deepEqual(afterShippedCustomers, ["Fictional Customer C"]);
  const beforeShippedCustomers = [
    ...new Set(baseline.results.filter(flagged).filter((row) => row.shipped).map((row) => row.customer!)),
  ].sort();
  const removedCustomers = beforeShippedCustomers.filter((name) => !afterShippedCustomers.includes(name));
  assert.deepEqual(removedCustomers, ["Fictional Customer B"]);
  const afterHeldLots = [
    ...new Set(afterFlagged.filter((row) => !row.shipped).map((row) => row.lot)),
  ].sort();
  assert.deepEqual(afterHeldLots, ["GP-26Q4"]);

  assert.deepEqual(measurement.correction, {
    exportRowsCompared: original.length,
    changedExportRows: changedRows,
    changedReadings: changedRows.length,
    stillConforms: after.counts["still conforms"],
    nowFails: after.counts["now fails"],
    indeterminate: after.counts.indeterminate,
    flaggedReadings: afterFlagged.length,
    flaggedByLot: expectedAfterFlaggedByLot,
    flaggedLots: afterFlaggedLots,
    flaggedLotCount: afterFlaggedLots.length,
    totalLots: allLots.length,
    shippedCustomers: afterShippedCustomers,
    removedCustomers,
    heldLots: afterHeldLots,
    approvalsStale: baseline.hash !== after.hash ? baseline.held.length : 0,
    evidenceHashChanged: baseline.hash !== after.hash,
  });
  assert.equal(measurement.correction.approvalsStale, 1);
  assert.equal(measurement.correction.evidenceHashChanged, true);
});

test("the impact measurement script reports the cross-object hops for one look-back through to the GP-26Q4 release recomputed from the fixture and the engine", () => {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const engine = lookBack(lab, sample.failure, "step");

  const correctionValues = new Map(
    MASS_V3_CORRECTIONS.map(([id, value]) => [id, value]),
  );
  const after = lookBack(
    {
      ...lab,
      measurements: lab.measurements.map((row) => ({
        ...row,
        value: correctionValues.get(row.id) ?? row.value,
      })),
    },
    sample.failure,
    "step",
  );

  // One failed calibration: the fixture records only passing calibrations, and Setup adds the failed record.
  const recordedFailures = lab.calibrations.filter((row) => row.result === "fail").length;
  const failedCalibration = recordedFailures === 0 && !lab.calibrations.some((row) => row.id === sample.failureId) ? 1 : 0;
  assert.equal(failedCalibration, 1);
  const seriesMap = new Map<string, number>();
  for (const row of lab.measurements) {
    const prefix = row.id.replace(/-\d+$/, "");
    seriesMap.set(prefix, (seriesMap.get(prefix) ?? 0) + 1);
  }
  const series = [...seriesMap.entries()].map(([prefix, count]) => ({ prefix, count }));
  assert.deepEqual(series.map((entry) => entry.count), [6, 19, 23, 12, 11]);
  const passingCalibrations = lab.calibrations.filter((row) => row.result === "pass").length;
  const calibrationRecords = lab.calibrations.length + failedCalibration;
  assert.equal(passingCalibrations, 7);
  assert.equal(calibrationRecords, 8);

  // The instrument chain is every instrument on a traceability path from the failed standard.
  const chainInstruments = [...new Set(engine.exposures.flatMap((entry) => entry.path))].sort();
  assert.deepEqual(chainInstruments, ["BAL-01", "BAL-02", "BAL-03", "DOSE-01", "REF-100G"]);
  assert.equal(lab.instruments.length, 6);
  assert.equal(chainInstruments.includes("REF-B"), false);
  const chainCalibrations = [
    ...new Set(
      engine.exposures
        .map((entry) => entry.calibrationId)
        .filter((id): id is string => id !== undefined),
    ),
  ].sort();
  assert.deepEqual(chainCalibrations, [
    "CAL-BAL01-0608",
    "CAL-BAL02-MAR",
    "CAL-BAL03-AUG",
    "CAL-DOSE01-SEP",
  ]);
  for (const id of chainCalibrations) {
    const row = lab.calibrations.find((entry) => entry.id === id);
    assert.ok(row, `${id} is a fixture calibration`);
    assert.equal(row.result, "pass");
  }

  const measurements = lab.measurements.length;
  const inScope = inScopeFromFixture(lab, sample.failure.instrumentId, sample.failure.at).length;
  const lots = [...new Set(lab.measurements.map((row) => row.lot))].length;
  // The sample holds one lot (GP-26Q4) and needs one second-person approval (one per held lot; recorded in the demo flow).
  assert.deepEqual(engine.held, ["GP-26Q4"]);
  const secondPersonApproval = engine.held.length;
  // One notice draft per shipped lot needing review.
  const noticeDrafts = engine.customers.reduce((sum, group) => sum + group.lots.length, 0);
  assert.equal(noticeDrafts, 2);
  // After the correction Fictional Customer C's draft stays and Fictional Customer B's draft must be withdrawn.
  const noticeDraftsToKeep = after.customers.reduce((sum, group) => sum + group.lots.length, 0);
  const removedCustomerNames = new Set(
    engine.customers
      .map((group) => group.customer)
      .filter((name) => !after.customers.some((group) => group.customer === name)),
  );
  const noticeDraftsToWithdraw = engine.customers
    .filter((group) => removedCustomerNames.has(group.customer))
    .reduce((sum, group) => sum + group.lots.length, 0);
  const noticeDraftsAfter = noticeDraftsToKeep + noticeDraftsToWithdraw;
  assert.equal(noticeDraftsToKeep, 1);
  assert.equal(noticeDraftsToWithdraw, 1);
  assert.equal(noticeDraftsAfter, 2);

  const chainRecords = chainInstruments.length + chainCalibrations.length;
  // Jira work items are the failed calibration, the chain instruments, the lots and the notice drafts.
  const jiraWorkItems = failedCalibration + chainInstruments.length + lots + noticeDrafts;
  assert.equal(chainRecords, 9);
  assert.equal(jiraWorkItems, 12);
  const jiraWorkItemsAfter = failedCalibration + chainInstruments.length + lots + noticeDraftsAfter;
  assert.equal(jiraWorkItemsAfter, 12);
  assert.equal(measurements, 71);
  assert.equal(inScope, 65);

  assert.deepEqual(measurement.series, series);
  assert.deepEqual(measurement.calibrations, {
    passing: passingCalibrations,
    records: calibrationRecords,
  });
  assert.deepEqual(measurement.hops, {
    failedCalibration,
    chainInstruments: chainInstruments.length,
    chainCalibrations: chainCalibrations.length,
    chainRecords,
    measurements,
    measurementsInScope: inScope,
    lots,
    secondPersonApproval,
    noticeDrafts,
    jiraWorkItems,
    afterCorrection: {
      noticeDrafts: noticeDraftsAfter,
      noticeDraftsToKeep,
      noticeDraftsToWithdraw,
      jiraWorkItems: jiraWorkItemsAfter,
    },
  });
  assert.equal("totalObjects" in measurement.hops, false);
  assert.equal("totalObjects" in measurement.hops.afterCorrection, false);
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

test("the generated impact measure document is current, keeps only the trusted counts and uses the disclosed benchmark template", () => {
  const output = runNode(script, ["--check"]);
  assert.match(output, /Verified docs\/validation\/impact-measure\.md/);
  const document = readFileSync(documentPath, "utf8");
  assert.ok(document.includes("counted work"));
  assert.ok(document.includes("The manual route rows are a counting model of the records a reviewer must consult, not an observation or timing of anyone doing the work."));
  assert.ok(document.includes("on the fictional sample, the manual route narrows"));
  assert.ok(document.includes("live first open measured separately"));
  assert.ok(document.includes("Cross-object hops for one look-back on the failed calibration, through to the GP-26Q4 release"));
  assert.ok(document.includes("binds them to the GP-26Q4 release transition through the evidence hash"));
  assert.ok(document.includes("designed to refuse release when the approval no longer matches the current evidence hash"));
  assert.ok(document.includes("Also bound by the evidence hash"));
  assert.ok(document.includes("Fictional Customer B's draft must be withdrawn"));
  assert.ok(document.includes("runs one `panelSnapshot` with"));
  assert.ok(document.includes("builder spreadsheet benchmark (n=1), screen-recorded"));
  assert.ok(document.includes("detecting the stale approval"));
  assert.doesNotMatch(document, /\b88\b|\b87\b/);
  assert.doesNotMatch(document, /(?:objects?|records?) across Jira\b/);
  assert.doesNotMatch(document, /measured work/i);
  assert.doesNotMatch(document, /not estimated/i);
  assert.doesNotMatch(document, /returns? the same answer/i);
  assert.doesNotMatch(document, /only \d+ notice draft is needed/i);
  assert.doesNotMatch(document, /Jira refuses the transition/i);
  assert.doesNotMatch(document, /\| - /);
  assert.doesNotMatch(document, /[\u2013\u2014]/);
  assert.doesNotMatch(document, /arithmetic operation/i);
  assert.doesNotMatch(document, /manual reading re-evaluations/i);
  assert.doesNotMatch(document, /151-exchange|151 exchanges/i);
  assert.doesNotMatch(document, /time it yourself/i);
  assert.doesNotMatch(document, /per-reading/i);
  assert.match(document, /scripts\/impact-measure\.mjs --write/);
  assert.match(document, /scripts\/impact-measure\.mjs --check/);
  // Timing fields stay blank.
  const timingRows = document.split(/\r?\n/).filter((line) => /^\| (B\d|Total) \|/.test(line));
  assert.ok(timingRows.length >= 4, "benchmark timing sheet rows");
  for (const row of timingRows) {
    const cells = row.split("|").slice(1, -1).map((cell) => cell.trim());
    assert.equal(cells[2], "", `Start stays blank in ${row}`);
    assert.equal(cells[3], "", `Stop stays blank in ${row}`);
    assert.equal(cells[4], "", `Elapsed stays blank in ${row}`);
  }
  assert.equal("census" in measurement, false);
  assert.equal("arithmetic" in measurement.baseline, false);
  assert.equal("arithmetic" in measurement.correction, false);
});

test("the impact measurement is deterministic", () => {
  const second = runNode(script, ["--json"]);
  assert.equal(second, rawMeasurement);
  assert.deepEqual(JSON.parse(second), measurement);
});
