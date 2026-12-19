import assert from "node:assert/strict";
import { test } from "node:test";
import { decimalSumText } from "../../shared/decimal.ts";
import {
  flagged,
  type LookBackReport,
  type MeasurementResult,
} from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { draftNoticeText } from "../src/containment.ts";
import { jiraEvidenceAssumptions, reportForCalibration } from "../src/core.ts";
import { JIRA_COMMENT_LIMIT } from "../src/evidence-comment.ts";
import { commentBody } from "../src/jira.ts";

const LINK = "/browse/LAB-FAIL";

function massV3(): LookBackReport {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const calibration = {
    id: sample.failureId,
    instrumentId: sample.failure.instrumentId,
    at: sample.failure.at,
    asFound: sample.failure.asFound,
    asFoundU: sample.failure.asFoundU,
    k: sample.failure.k,
    link: sample.failureLink,
    result: "fail" as const,
    adjusted: false,
  };
  lab.calibrations.push(calibration);
  return reportForCalibration(lab, calibration, "step");
}

const report = massV3();

const rowsOf = (target: LookBackReport, lotId: string) =>
  target.results.filter((row) => row.lot === lotId);

const header = (lotId: string) => [
  "DRAFT CUSTOMER NOTICE — human review and sending required.",
  "Computed evidence; disposition by a qualified person.",
  `Customer: [held in protected Forge SQL — review in Look-back]. Lot: ${lotId}.`,
];

const noticeSize = (text: string) =>
  JSON.stringify(commentBody(text)).length;

const promptLine =
  "Investigation brief: calibration of REF-100G failed at 2026-11-18T09:00:00.000Z; the as-found deviation was 80 (U 0.1, k 2). Measurements in this lot exposed to it were reassessed on the current evidence.";
const establishLine =
  "Before deciding disposition, establish whether the failed calibration's error reached each measurement needing attention, how each corrected result compares with its acceptance limits, and which affected measurements were shipped. A qualified person decides disposition.";
const shortenedNote =
  "Note: the investigation brief was shortened to fit Jira's size limit.";

/** The arithmetic section as draftNoticeText emitted it before the brief was added. */
function legacyArithmeticTail(
  target: LookBackReport,
  lotId: string,
  evidenceLink: string,
): string[] {
  const lot = target.lots.find((entry) => entry.lot === lotId)!;
  return [
    `Policy: ${target.policy}. Lot verdict: ${lot.verdict}. Measurements: ${lot.measurements}.`,
    `Failed reference or instrument: ${target.failure.instrumentId}. Failure at ${target.failure.at}. As-found ${target.failure.asFound}, U ${target.failure.asFoundU}, k ${target.failure.k ?? 2}.`,
    ...rowsOf(target, lotId).map((row) => {
      const model = row.models[target.policy];
      const approximate = model.arithmetic === "approximate" ? "≈" : "";
      const corrected = approximate
        ? model.corrected.map(String)
        : [
            decimalSumText(row.value, -model.bias[1]),
            decimalSumText(row.value, -model.bias[0]),
          ];
      return `${row.measurementId}: ${row.value} ${row.unit}; limits [${row.lower}, ${row.upper}]; original U ${row.U}, k ${row.k}; rule ${row.decisionRule.kind}${row.decisionRule.kind === "guarded" ? `, guard band ${row.decisionRule.guardBand}` : ""}; correction ${approximate}[${-model.bias[1]}, ${-model.bias[0]}]; corrected ${approximate}[${corrected.join(", ")}]; U′ [${model.U.join(", ")}]; interval [${model.interval.join(", ")}]; ${model.verdict}; ${row.overall}.`;
    }),
    ...jiraEvidenceAssumptions(target),
    `Evidence: ${evidenceLink}. Look-back ${target.hash}.`,
    "Review the evidence and agree disposition before sending this draft to the customer.",
  ];
}

const policyIndex = (lines: string[]) =>
  lines.findIndex((line) => line.startsWith("Policy: "));

const briefLines = (text: string) => {
  const lines = text.split("\n");
  return lines.slice(3, policyIndex(lines));
};

test("the GP-26Q2 draft brief explains the single flagged result above unchanged arithmetic", () => {
  assert.deepEqual(
    rowsOf(report, "GP-26Q2")
      .filter(flagged)
      .map(({ measurementId, overall, shipped }) => [
        measurementId,
        overall,
        shipped,
      ]),
    [["GP-BAL01-03", "now fails", true]],
  );
  const text = draftNoticeText(report, "GP-26Q2", LINK);
  const lines = text.split("\n");
  const expectedBrief = [
    promptLine,
    "Measurements needing attention in this lot: 1 of 9 (now fails: 1; indeterminate: 0).",
    "GP-BAL01-03 now fails.",
    "Shipment status of the measurements needing attention: 1 recorded as shipped, 0 recorded as not shipped.",
    establishLine,
  ];
  assert.deepEqual(lines.slice(0, 3), header("GP-26Q2"));
  assert.deepEqual(lines.slice(3, policyIndex(lines)), expectedBrief);
  assert.equal(policyIndex(lines), 8);
  assert.deepEqual(
    lines.slice(policyIndex(lines)),
    legacyArithmeticTail(report, "GP-26Q2", LINK),
  );
  const brief = expectedBrief.join("\n");
  assert(!brief.includes("\u2014") && !brief.includes("\u2013"));
  assert(!/recall|unsafe/i.test(brief));
});

test("mixed fail and indeterminate measurements and unshipped lots are reported accurately", () => {
  const q3 = draftNoticeText(report, "GP-26Q3", LINK);
  assert.deepEqual(briefLines(q3), [
    promptLine,
    "Measurements needing attention in this lot: 8 of 29 (now fails: 5; indeterminate: 3).",
    "GP-BAL01-08, GP-BAL01-11, GP-BAL03-03, GP-DOSE01-03, GP-BAL03-05 now fail; GP-DOSE01-01, GP-BAL01-14, GP-DOSE01-04 remain indeterminate.",
    "Shipment status of the measurements needing attention: 8 recorded as shipped, 0 recorded as not shipped.",
    establishLine,
  ]);
  assert(report.held.includes("GP-26Q4"));
  const q4 = draftNoticeText(report, "GP-26Q4", LINK);
  assert.deepEqual(briefLines(q4), [
    promptLine,
    "Measurements needing attention in this lot: 7 of 24 (now fails: 2; indeterminate: 5).",
    "GP-BAL01-18, GP-BAL03-08 now fail; GP-DOSE01-06, GP-DOSE01-07, GP-DOSE01-09, GP-DOSE01-11, GP-BAL03-12 remain indeterminate.",
    "Shipment status of the measurements needing attention: 0 recorded as shipped, 7 recorded as not shipped.",
    establishLine,
  ]);
  for (const lot of report.lots) {
    const lines = draftNoticeText(report, lot.lot, LINK).split("\n");
    assert.deepEqual(
      lines.slice(policyIndex(lines)),
      legacyArithmeticTail(report, lot.lot, LINK),
    );
  }
});

test("already-rejected measurements made worse count as needing attention and shipment is counted per flagged row", () => {
  const altered = structuredClone(report);
  const rows = rowsOf(altered, "GP-26Q2");
  const byId = (id: string) =>
    rows.find(({ measurementId }) => measurementId === id)!;
  byId("GP-BAL02-05").overall = "not accepted at release";
  byId("GP-BAL02-05").madeWorse = true;
  byId("GP-BAL02-06").overall = "indeterminate";
  byId("GP-BAL02-06").shipped = false;
  byId("GP-BAL02-07").overall = "not accepted at release";
  byId("GP-BAL02-07").madeWorse = false;
  const text = draftNoticeText(altered, "GP-26Q2", LINK);
  assert.deepEqual(briefLines(text).slice(0, 4), [
    promptLine,
    "Measurements needing attention in this lot: 3 of 9 (now fails: 1; indeterminate: 1; already not accepted at release and made worse: 1).",
    "GP-BAL01-03 now fails; GP-BAL02-06 remains indeterminate; GP-BAL02-05 was already not accepted at release and the fault made the result worse.",
    "Shipment status of the measurements needing attention: 2 recorded as shipped, 1 recorded as not shipped.",
  ]);
  const q1 = draftNoticeText(report, "GP-26Q1", LINK);
  assert.deepEqual(briefLines(q1), [
    promptLine,
    "Measurements needing attention in this lot: 0 of 3; no measurement now fails or remains indeterminate.",
    establishLine,
  ]);
});

test("the third line keeps the redacted identity contract in every draft and no customer name appears", () => {
  const customers = new Set([
    ...report.customers.map(({ customer }) => customer),
    ...report.results.flatMap(({ customer }) => (customer ? [customer] : [])),
  ]);
  assert(customers.size >= 2);
  for (const lot of report.lots) {
    const text = draftNoticeText(report, lot.lot, LINK);
    const lines = text.split("\n");
    const identity = `Customer: [held in protected Forge SQL — review in Look-back]. Lot: ${lot.lot}.`;
    assert.equal(lines[2], identity);
    assert.equal(text.split("\n", 3)[2], identity);
    const body = commentBody(text);
    assert.equal(body.content[2].content[0].text, identity);
    for (const customer of customers) assert(!text.includes(customer));
    assert(!text.includes("Fictional Customer"));
    assert.deepEqual(lines.slice(0, 3), header(lot.lot));
  }
});

test("oversized drafts fit Jira's limit by shortening the brief first and then later evidence lines", () => {
  const longId = `${"Z".repeat(20_000)}-03`;
  const long = structuredClone(report);
  rowsOf(long, "GP-26Q2").find(
    ({ measurementId }) => measurementId === "GP-BAL01-03",
  )!.measurementId = longId;
  const shortened = draftNoticeText(long, "GP-26Q2", LINK);
  assert.ok(noticeSize(shortened) <= JIRA_COMMENT_LIMIT);
  const lines = shortened.split("\n");
  assert.deepEqual(lines.slice(0, 3), header("GP-26Q2"));
  assert.deepEqual(lines.slice(3, policyIndex(lines)), [
    promptLine,
    "Measurements needing attention in this lot: 1 of 9 (now fails: 1; indeterminate: 0).",
    "Measurement IDs and arithmetic are in the evidence lines below.",
    "Shipment status of the measurements needing attention: 1 recorded as shipped, 0 recorded as not shipped.",
    establishLine,
    shortenedNote,
  ]);
  assert.deepEqual(
    lines.slice(policyIndex(lines)),
    legacyArithmeticTail(long, "GP-26Q2", LINK),
  );

  const big = structuredClone(report);
  const originals = rowsOf(big, "GP-26Q2");
  const extras: MeasurementResult[] = [];
  for (let index = 0; index < 160; index++) {
    const row = structuredClone(originals[index % originals.length]);
    row.measurementId = `EXTRA-${String(index).padStart(3, "0")}`;
    row.overall = index % 3 === 0 ? "now fails" : "indeterminate";
    row.shipped = index % 2 === 0;
    extras.push(row);
  }
  big.results.push(...extras);
  big.lots.find(({ lot }) => lot === "GP-26Q2")!.measurements += extras.length;
  const clipped = draftNoticeText(big, "GP-26Q2", LINK);
  assert.ok(noticeSize(clipped) <= JIRA_COMMENT_LIMIT);
  const clippedLines = clipped.split("\n");
  assert.deepEqual(clippedLines.slice(0, 3), header("GP-26Q2"));
  assert(!clipped.includes("Investigation brief:"));
  assert.equal(
    clippedLines[3],
    "Policy: step. Lot verdict: now fails. Measurements: 169.",
  );
  assert.match(
    clippedLines.at(-3)!,
    /^Draft shortened to fit Jira's size limit: \d+ later evidence lines were omitted\.$/,
  );
  assert.equal(clippedLines.at(-2), `Evidence: ${LINK}. Look-back ${report.hash}.`);
  assert.equal(
    clippedLines.at(-1),
    "Review the evidence and agree disposition before sending this draft to the customer.",
  );
  const keptRows = clippedLines.filter((line) =>
    /^(?:GP-|EXTRA-)\S+: /.test(line),
  );
  assert.ok(
    keptRows.length > 0 &&
      keptRows.length < originals.length + extras.length,
  );
});
