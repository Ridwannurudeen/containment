#!/usr/bin/env node
// Counts two things on the fictional mass-v3 sample: how far the failed
// calibration narrows the review scope, and the cross-object hops for one
// look-back on the failed calibration, through to the GP-26Q4 release. Every
// count is derived from the fixture, the engine, the published CSV exports and
// the pinned call counts in the existing count test. The manual route rows are
// a counting model of the records a reviewer must consult, not an observation
// or timing of anyone doing the work.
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

/** The review scope the engine returns for one lab state. */
function reviewScope(report, lab) {
  const flaggedRows = report.results.filter(flagged);
  const flaggedLots = [...new Set(flaggedRows.map((row) => row.lot))].sort();
  const allLots = [...new Set(lab.measurements.map((row) => row.lot))].sort();
  const flaggedByLot = Object.fromEntries(allLots.map((lot) => [lot, 0]));
  for (const row of flaggedRows) flaggedByLot[row.lot] += 1;
  const shippedCustomers = [
    ...new Set(flaggedRows.filter((row) => row.shipped).map((row) => row.customer)),
  ].sort();
  const heldLots = [
    ...new Set(flaggedRows.filter((row) => !row.shipped).map((row) => row.lot)),
  ].sort();
  return {
    recordedMeasurements: lab.measurements.length,
    inScopeReadings: report.results.length,
    outOfScopeReadings: lab.measurements.length - report.results.length,
    stillConforms: report.counts["still conforms"],
    nowFails: report.counts["now fails"],
    indeterminate: report.counts.indeterminate,
    flaggedReadings: flaggedRows.length,
    flaggedByLot,
    flaggedLots,
    flaggedLotCount: flaggedLots.length,
    totalLots: allLots.length,
    shippedCustomers,
    heldLots,
  };
}

export function measureImpact() {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const failure = sample.failure;
  const baseline = lookBack(lab, failure, "step");
  const baselineScope = reviewScope(baseline, lab);

  // Canonical correction: the published corrected export against the original.
  const originalExport = readExport("original-export.csv");
  const correctedExport = readExport("corrected-export.csv");
  if (originalExport.length !== lab.measurements.length || correctedExport.length !== lab.measurements.length)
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
  const correctedScope = reviewScope(corrected, correctedLab);
  const evidenceHashChanged = baseline.hash !== corrected.hash;
  const correction = {
    exportRowsCompared: originalExport.length,
    changedExportRows,
    changedReadings: changedExportRows.length,
    stillConforms: correctedScope.stillConforms,
    nowFails: correctedScope.nowFails,
    indeterminate: correctedScope.indeterminate,
    flaggedReadings: correctedScope.flaggedReadings,
    flaggedByLot: correctedScope.flaggedByLot,
    flaggedLots: correctedScope.flaggedLots,
    flaggedLotCount: correctedScope.flaggedLotCount,
    totalLots: correctedScope.totalLots,
    shippedCustomers: correctedScope.shippedCustomers,
    removedCustomers: baselineScope.shippedCustomers.filter(
      (name) => !correctedScope.shippedCustomers.includes(name),
    ),
    heldLots: correctedScope.heldLots,
    approvalsStale: evidenceHashChanged ? baseline.held.length : 0,
    evidenceHashChanged,
  };

  // Measurement rows grouped by their series id prefix, in fixture order.
  const seriesCounts = new Map();
  for (const row of lab.measurements) {
    const prefix = row.id.replace(/-\d+$/, "");
    seriesCounts.set(prefix, (seriesCounts.get(prefix) ?? 0) + 1);
  }
  const series = [...seriesCounts.entries()].map(([prefix, count]) => ({ prefix, count }));
  const passingCalibrations = lab.calibrations.filter((row) => row.result === "pass").length;

  // Cross-object hops for one look-back on the failed calibration, through to the GP-26Q4 release.
  const chainInstruments = [...new Set(baseline.exposures.flatMap((entry) => entry.path))].sort();
  const chainCalibrations = [
    ...new Set(
      baseline.exposures
        .map((entry) => entry.calibrationId)
        .filter((id) => id !== undefined),
    ),
  ].sort();
  const failedCalibration =
    lab.calibrations.some((row) => row.id === sample.failureId) ? 0 : 1;
  const calibrationRecords = lab.calibrations.length + failedCalibration;
  const measurements = lab.measurements.length;
  const lots = baselineScope.totalLots;
  const secondPersonApproval = baseline.held.length;
  const noticeDrafts = baseline.customers.reduce((sum, group) => sum + group.lots.length, 0);
  // After the correction, C's draft stays and B's draft must still be withdrawn.
  const noticeDraftsToKeep = corrected.customers.reduce((sum, group) => sum + group.lots.length, 0);
  const correctedCustomerNames = new Set(corrected.customers.map((group) => group.customer));
  const noticeDraftsToWithdraw = baseline.customers
    .filter((group) => !correctedCustomerNames.has(group.customer))
    .reduce((sum, group) => sum + group.lots.length, 0);
  const noticeDraftsAfter = noticeDraftsToKeep + noticeDraftsToWithdraw;
  const chainRecords = chainInstruments.length + chainCalibrations.length;
  // Jira work items: failed calibration, chain instruments, lots and notice drafts.
  const jiraWorkItems = failedCalibration + chainInstruments.length + lots + noticeDrafts;
  const jiraWorkItemsAfter =
    failedCalibration + chainInstruments.length + lots + noticeDraftsAfter;
  const hops = {
    failedCalibration,
    chainInstruments: chainInstruments.length,
    chainCalibrations: chainCalibrations.length,
    chainRecords,
    measurements,
    measurementsInScope: baselineScope.inScopeReadings,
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
  };

  return {
    sample: "mass-v3",
    series,
    calibrations: { passing: passingCalibrations, records: calibrationRecords },
    baseline: baselineScope,
    correction,
    hops,
    app: measureApp(),
  };
}

function docMarkdown(m) {
  const SL = "shared/sample-lab.ts";
  const EN = "shared/engine.ts";
  const SV = "forge/src/service.ts";
  const ES = "forge/test/error-surface.test.ts";
  const CT = "forge/src/containment.ts";
  const JR = "forge/src/jira.ts";
  const v3 = "export function sampleLabV3(): Lab {";

  const fixture = ref(SL, v3);
  const instrumentsAt = ref(SL, "instruments: [", v3);
  const calibrationsAt = ref(SL, "calibrations: [", v3);
  const rowsAt = ref(SL, "measurements: [", v3);
  const preAt = ref(SL, '"GP-BAL01-PRE"', v3);
  const bal02At = ref(SL, '"GP-BAL02"', v3);
  const bal01At = ref(SL, '"GP-BAL01",', v3);
  const bal03At = ref(SL, '"GP-BAL03"', v3);
  const doseAt = ref(SL, '"GP-DOSE01"', v3);
  const lotsAt = ref(SL, "const gravimetricLot");
  const correctionsAt = ref(SL, "export const MASS_V3_CORRECTIONS");
  const recordsAt = ref(SV, "export function sampleRecords(");
  const failedWorkItemAt = ref(SV, "id: sample.failureId,");
  const putMeasurementsAt = ref(SV, "this.db.putMeasurements(", "const stored = new Set(");
  const noticeAt = ref(JR, "Draft customer notice:");
  const lookBackAt = ref(EN, "export function lookBack(");
  const scopeAt = ref(EN, "const found = lab.measurements.filter(");
  const resultsAt = ref(EN, "const results = [...hits.values()]");
  const aggregateAt = ref(EN, "for (const r of results) {");
  const flaggedLoopAt = ref(EN, "if (!flagged(r)) continue;");
  const shippedAt = ref(EN, "if (r.shipped) {");
  const heldAt = ref(EN, "else held.add(r.lot);");
  const flaggedAt = ref(EN, "export function flagged(r: MeasurementResult): boolean {");
  const hashAt = ref(EN, ".update(canonical({ lab, input: body }))");
  const matchAt = ref(CT, "function matchesEvidence(");
  const identityAt = ref(CT, "identity.hash === snapshot.report?.hash &&");
  const holdMatchAt = ref(CT, "export function matchesHoldEvidence(");
  const releaseAt = ref(CT, "private async releaseAllowed(");
  const releaseHashAt = ref(CT, "if (!matchesHoldEvidence(hold, hold.calibrationIssueId, snapshot)) {");
  const approvalAt = ref(CT, "export function holdApprovalRecorded(");
  const approvalRuleAt = ref(CT, "return hold.ready && !!hold.signer && hold.signer !== hold.by;");

  const b = m.baseline;
  const c = m.correction;
  const h = m.hops;
  const app = m.app;
  const appLines = appSources();
  const appSource = (key) => `${appLines.file}:${appLines[key]}`;
  const flaggedLotsText = Object.entries(b.flaggedByLot)
    .filter(([, count]) => count > 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([lot, count]) => `${lot} (${count})`)
    .join(", ");
  const afterFlaggedLotsText = Object.entries(c.flaggedByLot)
    .filter(([, count]) => count > 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([lot, count]) => `${lot} (${count})`)
    .join(", ");
  const changedText = c.changedExportRows
    .map((row) => `\`${row.id}\` (${row.from} mg to ${row.to} mg)`)
    .join(" and ");
  const beforeQ4 = b.flaggedByLot["GP-26Q4"];
  const afterQ4 = c.flaggedByLot["GP-26Q4"];
  const beforeQ2 = b.flaggedByLot["GP-26Q2"];
  const afterQ2 = c.flaggedByLot["GP-26Q2"];
  const seriesCountsText = m.series.map((entry) => entry.count).join(" + ");
  const lotNames = Object.keys(b.flaggedByLot).sort();
  const lotListText = lotNames.length <= 1
    ? lotNames.join("")
    : `${lotNames.slice(0, -1).join(", ")} and ${lotNames[lotNames.length - 1]}`;
  const text = `
# Manual route and app route: counted work on the fictional mass-v3 sample

Generated by \`node scripts/impact-measure.mjs --write\`; verify with \`node scripts/impact-measure.mjs --check\`.
The script reads the fictional mass-v3 fixture in \`${SL}\`, the engine in \`${EN}\`, the published CSV exports \`docs/validation/original-export.csv\` and \`docs/validation/corrected-export.csv\`, and the pinned call counts in \`${ES}\`. Every count below is computed from those inputs. The manual route rows are a counting model of the records a reviewer must consult, not an observation or timing of anyone doing the work. No time or money claim is made here.

## Review-scope narrowing on the original sample

| Count | Value | How it is derived |
| --- | ---: | --- |
| Measurement rows recorded | ${b.recordedMeasurements} | \`lab.measurements.length\` = ${seriesCountsText} rows from the ${m.series.length} series starting at \`${preAt}\`, \`${bal02At}\`, \`${bal01At}\`, \`${bal03At}\` and \`${doseAt}\` (\`${rowsAt}\`); stored against the lot work item at \`${putMeasurementsAt}\` |
| Readings in scope | ${b.inScopeReadings} | in-scope results returned by the engine (\`${resultsAt}\`), out of ${b.recordedMeasurements} recorded; ${b.outOfScopeReadings} rows are outside the REF-100G window because their calibration path starts at REF-B (\`${scopeAt}\`) |
| Results needing review | ${b.flaggedReadings} | ${b.nowFails} now fails + ${b.indeterminate} indeterminate = ${b.flaggedReadings} flagged readings (\`${flaggedAt}\`); ${b.stillConforms} still conform |
| Lots with results needing review | ${b.flaggedLotCount} of ${b.totalLots} | ${flaggedLotsText}; ${b.totalLots} lot records ${lotListText} assigned by \`gravimetricLot\` (\`${lotsAt}\`), counted at \`${aggregateAt}\` |
| Shipped customers requiring review | ${b.shippedCustomers.length} | ${b.shippedCustomers.join(" and ")} (\`${flaggedLoopAt}\` and \`${shippedAt}\`) |
| Unshipped lot requiring review | ${b.heldLots.length} | ${b.heldLots.join(", ")} (\`${heldAt}\`) |

Plain English: on the fictional sample, the manual route narrows ${b.recordedMeasurements} recorded measurement rows to ${b.inScopeReadings} in scope and ${b.flaggedReadings} results needing review (${b.nowFails} now fails and ${b.indeterminate} indeterminate), across ${b.flaggedLotCount} of the ${b.totalLots} lots and ${b.shippedCustomers.length} shipped customers (${b.shippedCustomers.join(" and ")}), with ${b.heldLots.join(", ")} held and GP-26Q1 clear of review.

## Review-scope narrowing after the canonical correction (GP-BAL01-03 and GP-BAL01-20 exchanged)

The corrected export \`docs/validation/corrected-export.csv\` keeps every identity and changes two recorded values.

| Count | Value | How it is derived |
| --- | ---: | --- |
| Corrected export rows compared with the recorded values | ${c.exportRowsCompared} | all data rows of both exports matched by id; ${c.changedExportRows.length} rows differ in value only |
| Readings with a changed recorded value | ${c.changedReadings} | ${changedText} (\`${correctionsAt}\`) |
| Results needing review | ${c.flaggedReadings} | unchanged: ${c.nowFails} now fails + ${c.indeterminate} indeterminate = ${c.flaggedReadings} (\`${flaggedAt}\`); ${c.stillConforms} still conform. The engine swaps the two changed verdicts: GP-BAL01-03 moves from now fails to still conforms and GP-BAL01-20 moves from still conforms to now fails (\`${resultsAt}\`) |
| Lots with results needing review | ${c.flaggedLotCount} of ${c.totalLots} | ${afterFlaggedLotsText}; GP-26Q2 falls from ${beforeQ2} to ${afterQ2} flagged readings and GP-26Q4 rises from ${beforeQ4} to ${afterQ4} (\`${aggregateAt}\` and \`${flaggedAt}\`) |
| Shipped customers requiring review | ${c.shippedCustomers.length} | ${c.shippedCustomers.join(", ")} remains; ${c.removedCustomers.join(", ")} leaves the review list (\`${shippedAt}\`) |
| Second-person approvals to re-verify against the new evidence | ${c.approvalsStale} | one required per held lot; the corrected export changes the look-back hash (\`${hashAt}\`), the approval match compares the approved hash with the current report hash (\`${matchAt}\` and \`${identityAt}\`), and a current approval requires a different signer (\`${approvalAt}\` and \`${approvalRuleAt}\`), so the approval required on held lot GP-26Q4 is now stale |

Plain English: for the canonical correction the manual route compares ${c.exportRowsCompared} export rows with the recorded values and re-evaluates ${c.changedReadings} changed readings (${changedText}). The ${c.flaggedReadings} results needing review stay unchanged (${c.stillConforms} still conform, ${c.nowFails} now fails, ${c.indeterminate} indeterminate), but they now span ${c.flaggedLotCount} of the ${c.totalLots} lots instead of ${b.flaggedLotCount}: Fictional Customer B leaves the shipped review list and Fictional Customer C remains, so ${c.shippedCustomers.length} shipped customer needs review. The ${c.approvalsStale} second-person approval to re-verify on GP-26Q4 no longer matches the new evidence hash and is stale.

## Cross-object hops for one look-back on the failed calibration, through to the GP-26Q4 release

One look-back on the failed calibration, through to the GP-26Q4 release, has to tie together the Jira work items and the other records below. The app binds them to the GP-26Q4 release transition through the evidence hash: the engine hashes the lab input and the report body (\`${hashAt}\`); the recorded hold and approval carry that hash and the lab revision (\`${matchAt}\`, \`${identityAt}\` and \`${holdMatchAt}\`); and the Containment release gate validator, installed on the configured release transitions, is designed to refuse release when the approval no longer matches the current evidence hash (\`${releaseAt}\` and \`${releaseHashAt}\`; offline tests; live refusal recorded on staging 19 Dec; judged build pending). A spreadsheet row cannot bind to a Jira workflow transition.

### Jira work items

| Object | Count | Where it lives and how it is derived |
| --- | ---: | --- |
| Failed calibration | ${h.failedCalibration} | the failed calibration \`CAL-REF100G-NOV-FAILED\` added by \`sampleRecords\` (\`${failedWorkItemAt}\`); the fixture holds ${m.calibrations.passing} passing calibrations (\`${calibrationsAt}\`) and the failed record brings the calibration records to ${m.calibrations.records} |
| Chain instruments | ${h.chainInstruments} | REF-100G, BAL-01, BAL-02, BAL-03 and DOSE-01 on the exposure paths; REF-B is outside the chain (\`${instrumentsAt}\`) |
| Lot records | ${h.lots} | ${lotListText} (\`${lotsAt}\`) |
| Notice drafts | ${h.noticeDrafts} | one draft per shipped lot needing review: GP-26Q2 for Fictional Customer B and GP-26Q3 for Fictional Customer C (\`${noticeAt}\` and \`${shippedAt}\`) |
| Jira work items, total | ${h.jiraWorkItems} | ${h.failedCalibration} + ${h.chainInstruments} + ${h.lots} + ${h.noticeDrafts} |
| Jira work items after the canonical correction | ${h.afterCorrection.jiraWorkItems} | notice drafts stay at ${h.afterCorrection.noticeDrafts}: Fictional Customer C's draft stays and Fictional Customer B's draft must be withdrawn; the other counts are unchanged |

### Also bound by the evidence hash

| Record | Count | Where it lives and how it is derived |
| --- | ---: | --- |
| Chain calibration links | ${h.chainCalibrations} | app storage; CAL-BAL01-0608, CAL-BAL02-MAR, CAL-BAL03-AUG and CAL-DOSE01-SEP, the passing calibrations against REF-100G that open each in-scope path (\`${calibrationsAt}\`) |
| Second-person approval required on held lot GP-26Q4 (one per held lot; recorded in the demo flow) | ${h.secondPersonApproval} | app hold record; a current approval needs a different signer (\`${approvalAt}\` and \`${approvalRuleAt}\`) |
| Measurement rows | ${h.measurements} | Forge SQL, ${h.measurementsInScope} in scope; \`lab.measurements.length\` stored against the lot work item (\`${putMeasurementsAt}\`) |

Plain English: for one look-back on the failed calibration, through to the GP-26Q4 release, the manual route has to consult ${h.jiraWorkItems} Jira work items: ${h.failedCalibration} failed calibration, ${h.chainInstruments} chain instruments, ${h.lots} lot records and ${h.noticeDrafts} notice drafts (one for each shipped lot needing review). Also bound by the evidence hash are ${h.chainCalibrations} chain calibration links in app storage, ${h.secondPersonApproval} second-person approval required on held lot GP-26Q4 (one per held lot; recorded in the demo flow) and ${h.measurements} measurement rows in Forge SQL, ${h.measurementsInScope} in scope. After the canonical correction the Jira work items stay at ${h.afterCorrection.jiraWorkItems}: Fictional Customer B's draft must be withdrawn and Fictional Customer C's draft stays, so ${h.afterCorrection.noticeDrafts} notice drafts remain, while the second-person approval required on GP-26Q4 is stale. The app binds them to the GP-26Q4 release transition through the evidence hash: the Containment release gate validator, installed on the configured release transitions, is designed to refuse release when the approval no longer matches the current evidence hash (offline tests; live refusal recorded on staging 19 Dec; judged build pending); a spreadsheet has no such binding to the workflow transition.

## App side

| Count | Value | How it is derived |
| --- | ---: | --- |
| Look-back panel opens | ${app.panelOpens} | one \`panelSnapshot\` request for the failed calibration panel (\`${appSource("countTest")}\`) |
| SQL statements | ${app.sqlStatements} | pinned by the count test (\`${appSource("countsBlock")}\` and \`${appSource("countTest")}\`) |
| Jira requests, total | ${app.jiraRequests} | pinned by the same count test (\`${appSource("countsBlock")}\`) |
| of which: as the app | ${app.appJiraRequests} | pinned by the same count test |
| of which: as the user | ${app.userJiraRequests} | pinned by the same count test |
| Mapped authorization issue reads | ${app.mappedAuthorizationReads} | the panel issue first, then waves of 6 and 4 (\`${appSource("mappedReads")}\` and \`${appSource("readWaveTest")}\`) |
| Panel issue reads | ${app.panelIssueReads} | pinned by the count test (\`${appSource("issueReads")}\`) |
| Live first open wall time | ${app.wallTime} | not filled in here |

Plain English: on the app side, one open of the Look-back panel runs one \`panelSnapshot\` with ${app.sqlStatements} SQL statements and ${app.jiraRequests} Jira requests (${app.appJiraRequests} as the app and ${app.userJiraRequests} as the user), including ${app.mappedAuthorizationReads} mapped authorization issue reads and ${app.panelIssueReads} panel issue reads. The live first open wall time is measured separately and is left unfilled here.

## Builder spreadsheet benchmark (n=1), screen-recorded

This is a template for one disclosed builder run, labelled builder spreadsheet benchmark (n=1), screen-recorded. It is not a user study, not a practitioner timing and not an independent measurement. It times one task: detecting that the recorded second-person approval on GP-26Q4 is stale after the canonical correction, across Jira and the CSV. It does not time calculator speed. The run has not been recorded in this document. Leave every timing field blank until the screen recording exists; then record what the recording shows and nothing more. Make no claim of minutes or money saved from it.

### Materials

- The fictional mass-v3 sample in the Jira site: the failed calibration \`CAL-REF100G-NOV-FAILED\`, the ${h.chainInstruments} chain instruments, the ${h.chainCalibrations} passing chain calibration links, the ${h.lots} lot records, the ${h.measurements} measurement rows, the second-person approval required on GP-26Q4 and the ${h.noticeDrafts} notice drafts.
- \`docs/validation/original-export.csv\` and \`docs/validation/corrected-export.csv\`.
- A spreadsheet workbook holding the original export and its formulas.
- A screen recording with visible timestamps that shows the whole task in one take.
- Do not use the Look-back panel, the reference calculator or the oracle workbook during the timed run.

### Task steps

1. Start the recording on the failed calibration work item in Jira with the original export open in the spreadsheet.
2. Locate lot GP-26Q4 and its recorded second-person approval in Jira and note the evidence it was approved against.
3. Compare \`docs/validation/corrected-export.csv\` with the spreadsheet copy of the original export and find the changed rows (GP-BAL01-03 and GP-BAL01-20).
4. Update the two changed rows in the spreadsheet and trace them to their lots and customer shipments.
5. Decide whether the recorded approval on GP-26Q4 still covers the current evidence, and write down the finding: the approval is stale and which shipped customer leaves review.
6. Stop the recording when the finding is written. The timed task is detecting the stale approval across Jira and the CSV, not calculator speed.

### Run record

- Date (ISO 8601):
- Builder (role, disclosed as builder):
- Run label: builder spreadsheet benchmark (n=1), screen-recorded
- Recording reference:
- Sample and policy: fictional mass-v3, saved Step policy
- Spreadsheet tool and version:
- Materials used:
- Errors found while working the task:
- Task completed (found that the recorded approval on GP-26Q4 is stale and named the shipped customer that leaves review): yes or no, with notes

### Timing sheet

Copy this sheet and leave every blank cell empty until the recording is reviewed.

| Phase | Work | Start | Stop | Elapsed | Notes |
| --- | --- | --- | --- | --- | --- |
| B1 | Open the failed calibration and locate the recorded approval on GP-26Q4 in Jira | | | | |
| B2 | Compare the corrected CSV export with the spreadsheet and find the two changed rows | | | | |
| B3 | Update the two changed rows and trace their lots and customer shipments | | | | |
| B4 | Detect and write the stale approval finding on GP-26Q4 | | | | |
| Total | Start at B1 start, stop after B4 | | | | |

Reporting rule: report the elapsed time exactly as the screen recording shows it, labelled "builder spreadsheet benchmark (n=1), screen-recorded", with the run record above. Keep the app wall time row as \`${WALL_TIME}\` until a live open is timed, and make no claim of minutes or money saved from this sheet.

## Counting rules and limits

- These counts cover the fictional mass-v3 sample under the saved Step policy and the guard-band rule in \`${EN}\`. They are offline counts from the fixture, engine, exports and count test, not a live Jira measurement. The manual route rows are a counting model of the records a reviewer must consult, not an observation or timing of anyone doing the work.
- A reading needs review when the engine flags it: its overall verdict is now fails or indeterminate (\`${flaggedAt}\`). Lots with results needing review counts the lots holding at least one flagged reading out of the ${b.totalLots} recorded lots.
- The instrument chain starts at the failed standard REF-100G and includes every instrument and passing calibration link on the engine exposure paths; REF-B is outside the chain because no in-scope reading depends on it. The ${h.chainInstruments} chain instruments are Jira work items. The ${h.chainCalibrations} passing chain calibration links sit in app storage and are reported separately.
- Jira work items counts the failed calibration, the chain instruments, the lot records and the notice drafts. The chain calibration links (app storage), the second-person approval (app hold record) and the measurement rows (Forge SQL) are reported separately under also bound by the evidence hash.
- Notice drafts counts one draft per shipped lot needing review, the unit the app creates as a draft customer notice work item (\`${noticeAt}\`), not the number of drafts a particular run happened to create. After the canonical correction it stays at ${h.afterCorrection.noticeDrafts}: Fictional Customer C's draft stays (${h.afterCorrection.noticeDraftsToKeep}) and Fictional Customer B's draft must be withdrawn (${h.afterCorrection.noticeDraftsToWithdraw}).
- The second-person approval count is the held-lot count: ${h.secondPersonApproval} required approval, one per held lot, for held lot GP-26Q4. The demo flow records it; after the canonical correction it is stale and must be renewed by a different person.
- The app side counts come from the existing offline count tests and are offline implementation counts; the live first open wall time is measured separately and is not reported here.
- The builder spreadsheet benchmark is a template only: one disclosed builder run (n=1), screen-recorded, with the timing fields left blank. No minutes or money saved are claimed.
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
  console.log("  --json   print the counted values as JSON (default)");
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
