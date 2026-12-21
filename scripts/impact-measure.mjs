#!/usr/bin/env node
// Measures two things on the fictional mass-v3 sample: how far the failed
// calibration narrows the review scope, and how many cross-object Jira hops
// one release decision ties together. Every count is derived from the fixture,
// the engine, the published CSV exports and the pinned call counts in the
// existing count test.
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
    approvalsStale: baseline.held.length,
    evidenceHashChanged: baseline.hash !== corrected.hash,
  };

  // Cross-object hops for one release decision on the held lot.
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
  const measurements = lab.measurements.length;
  const lots = baselineScope.totalLots;
  const secondPersonApproval = baseline.held.length;
  const noticeDrafts = baseline.customers.reduce((sum, group) => sum + group.lots.length, 0);
  const noticeDraftsAfter = corrected.customers.reduce((sum, group) => sum + group.lots.length, 0);
  const chainRecords = chainInstruments.length + chainCalibrations.length;
  const totalObjects =
    failedCalibration + chainRecords + measurements + lots + secondPersonApproval + noticeDrafts;
  const totalAfterCorrection =
    failedCalibration + chainRecords + measurements + lots + corrected.held.length + noticeDraftsAfter;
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
    totalObjects,
    afterCorrection: {
      noticeDrafts: noticeDraftsAfter,
      totalObjects: totalAfterCorrection,
    },
  };

  return {
    sample: "mass-v3",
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
  const text = `
# Manual route and app route: measured work on the fictional mass-v3 sample

Generated by \`node scripts/impact-measure.mjs --write\`; verify with \`node scripts/impact-measure.mjs --check\`.
The script reads the fictional mass-v3 fixture in \`${SL}\`, the engine in \`${EN}\`, the published CSV exports \`docs/validation/original-export.csv\` and \`docs/validation/corrected-export.csv\`, and the pinned call counts in \`${ES}\`. Every count below is computed from those inputs, not estimated. No time or money claim is made here.

## Review-scope narrowing on the original sample

| Count | Value | How it is derived |
| --- | ---: | --- |
| Measurement rows recorded | ${b.recordedMeasurements} | \`lab.measurements.length\` = 6 + 19 + 23 + 12 + 11 rows from the five series starting at \`${preAt}\`, \`${bal02At}\`, \`${bal01At}\`, \`${bal03At}\` and \`${doseAt}\` (\`${rowsAt}\`); stored against the lot work item at \`${putMeasurementsAt}\` |
| Readings in scope | ${b.inScopeReadings} | in-scope results returned by the engine (\`${resultsAt}\`), out of ${b.recordedMeasurements} recorded; ${b.outOfScopeReadings} rows are outside the REF-100G window because their calibration path starts at REF-B (\`${scopeAt}\`) |
| Results needing review | ${b.flaggedReadings} | ${b.nowFails} now fails + ${b.indeterminate} indeterminate = ${b.flaggedReadings} flagged readings (\`${flaggedAt}\`); ${b.stillConforms} still conform |
| Lots with results needing review | ${b.flaggedLotCount} of ${b.totalLots} | ${flaggedLotsText}; 4 lot records GP-26Q1 to GP-26Q4 assigned by \`gravimetricLot\` (\`${lotsAt}\`), counted at \`${aggregateAt}\` |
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
| Recorded approvals to re-verify against the new evidence | ${c.approvalsStale} | the recorded approval on held lot GP-26Q4 was bound to the earlier evidence hash; the corrected export changes the look-back hash (\`${hashAt}\`), the approval check compares the approved hash with the current report hash (\`${matchAt}\` and \`${identityAt}\`), and a current approval requires a different signer (\`${approvalAt}\` and \`${approvalRuleAt}\`); this recorded approval is now stale |

Plain English: for the canonical correction the manual route compares ${c.exportRowsCompared} export rows with the recorded values and re-evaluates ${c.changedReadings} changed readings (${changedText}). The ${c.flaggedReadings} results needing review stay unchanged (${c.stillConforms} still conform, ${c.nowFails} now fails, ${c.indeterminate} indeterminate), but they now span ${c.flaggedLotCount} of the ${c.totalLots} lots instead of ${b.flaggedLotCount}: Fictional Customer B leaves the shipped review list and Fictional Customer C remains, so ${c.shippedCustomers.length} shipped customer needs review. The ${c.approvalsStale} recorded approval on GP-26Q4 no longer matches the new evidence hash and is stale.

## Cross-object Jira hops for one release decision

One release decision on the held lot GP-26Q4 has to tie together the objects in the table below. The app binds them to the release transition through the evidence hash: the engine hashes the lab input and the report body (\`${hashAt}\`); the recorded hold and approval carry that hash and the lab revision (\`${matchAt}\`, \`${identityAt}\` and \`${holdMatchAt}\`); and the release validator refuses the configured transition unless the hold still matches the current report hash (\`${releaseAt}\` and \`${releaseHashAt}\`). A spreadsheet row cannot bind to a Jira workflow transition.

| Object | Count | Where it lives and how it is derived |
| --- | ---: | --- |
| Failed calibration | ${h.failedCalibration} | the failed calibration \`CAL-REF100G-NOV-FAILED\` added by \`sampleRecords\` (\`${failedWorkItemAt}\`); the fixture holds 7 passing calibrations (\`${calibrationsAt}\`) and the failed one is the eighth record |
| Instrument chain | ${h.chainRecords} | every instrument and passing calibration link on a traceability path from REF-100G (${h.chainInstruments} instruments + ${h.chainCalibrations} calibration links) |
| - Chain instruments | ${h.chainInstruments} | REF-100G, BAL-01, BAL-02, BAL-03 and DOSE-01 on the exposure paths; REF-B is outside the chain (\`${instrumentsAt}\`) |
| - Chain calibration links | ${h.chainCalibrations} | CAL-BAL01-0608, CAL-BAL02-MAR, CAL-BAL03-AUG and CAL-DOSE01-SEP, the passing calibrations against REF-100G that open each in-scope path (\`${calibrationsAt}\`) |
| Measurement rows | ${h.measurements} | \`lab.measurements.length\`, ${h.measurementsInScope} in scope; stored in Forge SQL against the lot work item (\`${putMeasurementsAt}\`) |
| Lot records | ${h.lots} | GP-26Q1, GP-26Q2, GP-26Q3 and GP-26Q4 (\`${lotsAt}\`) |
| Second-person approval | ${h.secondPersonApproval} | the recorded approval on held lot GP-26Q4 for the failed calibration source; a current approval needs a different signer (\`${approvalAt}\` and \`${approvalRuleAt}\`) |
| Notice drafts | ${h.noticeDrafts} | one draft per shipped lot needing review: GP-26Q2 for Fictional Customer B and GP-26Q3 for Fictional Customer C (\`${noticeAt}\` and \`${shippedAt}\`) |
| Objects tied together, total | ${h.totalObjects} | ${h.failedCalibration} + ${h.chainInstruments} + ${h.chainCalibrations} + ${h.measurements} + ${h.lots} + ${h.secondPersonApproval} + ${h.noticeDrafts} |
| Objects tied together after the canonical correction | ${h.afterCorrection.totalObjects} | notice drafts fall from ${h.noticeDrafts} to ${h.afterCorrection.noticeDrafts} (GP-26Q3 for Fictional Customer C); the ${h.secondPersonApproval} recorded approval on GP-26Q4 is stale and needs re-approval; the other counts are unchanged |

Plain English: for one release decision on GP-26Q4 the manual route ties together ${h.totalObjects} objects: ${h.failedCalibration} failed calibration, ${h.chainRecords} instrument-chain records (${h.chainInstruments} instruments and ${h.chainCalibrations} passing calibration links), ${h.measurements} measurement rows, ${h.lots} lot records, ${h.secondPersonApproval} recorded second-person approval and ${h.noticeDrafts} notice drafts (one for each shipped lot needing review). After the canonical correction the same decision ties together ${h.afterCorrection.totalObjects} objects because only ${h.afterCorrection.noticeDrafts} notice draft is needed (GP-26Q3 for Fictional Customer C), while the ${h.secondPersonApproval} recorded approval on GP-26Q4 is stale. The app binds them to the release transition through the evidence hash, so Jira refuses the transition when the evidence changes; a spreadsheet has no such binding to the workflow transition.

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

## Builder spreadsheet benchmark (n=1), screen-recorded

This is a template for one disclosed builder run, labelled builder spreadsheet benchmark (n=1), screen-recorded. It is not a user study, not a practitioner timing and not an independent measurement. It times one task: detecting that the recorded second-person approval on GP-26Q4 is stale after the canonical correction, across Jira and the CSV. It does not time calculator speed. The run has not been recorded in this document. Leave every timing field blank until the screen recording exists; then record what the recording shows and nothing more. Make no claim of minutes or money saved from it.

### Materials

- The fictional mass-v3 sample in the Jira site: the failed calibration \`CAL-REF100G-NOV-FAILED\`, the 5 chain instruments, the 4 passing chain calibration links, the 4 lot records, the measurements, the recorded approval on GP-26Q4 and the notice drafts.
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

- These counts cover the fictional mass-v3 sample under the saved Step policy and the guard-band rule in \`${EN}\`. They are offline counts from the fixture, engine, exports and count test, not a live Jira measurement.
- A reading needs review when the engine flags it: its overall verdict is now fails or indeterminate (\`${flaggedAt}\`). Lots with results needing review counts the lots holding at least one flagged reading out of the 4 recorded lots.
- The instrument chain starts at the failed standard REF-100G and includes every instrument and passing calibration link on the engine exposure paths; REF-B is outside the chain because no in-scope reading depends on it.
- Notice drafts counts one draft per shipped lot needing review, the unit the app creates as a draft customer notice work item (\`${noticeAt}\`), not the number of drafts a particular run happened to create.
- The second-person approval count is ${h.secondPersonApproval}: the single recorded approval on the held lot GP-26Q4 for the failed calibration source; after the canonical correction it is stale and must be renewed by a different person.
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
