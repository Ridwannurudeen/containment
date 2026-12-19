import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decimalSumText } from "../../shared/decimal.ts";
import {
  flagged,
  type Lab,
  type LookBackReport,
  type MeasurementResult,
} from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { convert } from "../../shared/units.ts";
import { parseCase, type CaseDocument } from "../src/case-import.ts";
import {
  ContainmentService,
  draftNoticeText,
  type ContainmentRecord,
} from "../src/containment.ts";
import { jiraEvidenceAssumptions, reportForCalibration } from "../src/core.ts";
import type { MappedRecord } from "../src/database.ts";
import { JIRA_COMMENT_LIMIT } from "../src/evidence-comment.ts";
import {
  commentBody,
  Jira,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { parseRecord, type LabRecord } from "../src/records.ts";
import type { PanelSnapshot } from "../src/service.ts";

const LINK = "/browse/LAB-FAIL";
const UNIT = "mg";

function massV3(): LookBackReport {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  assert.equal(
    lab.instruments.find(({ id }) => id === sample.failure.instrumentId)!.unit,
    UNIT,
  );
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
  "Investigation brief: calibration of REF-100G failed at 2026-11-18T09:00:00.000Z; the as-found deviation was 80 mg (U 0.1 mg, k 2). Measurements in this lot exposed to it were reassessed on the current evidence.";
const establishLine =
  "Before deciding disposition, establish whether the failed calibration's error reached each measurement needing attention, how each corrected result compares with its acceptance limits, and which affected measurements were shipped. A qualified person decides disposition.";
const shortenedNote =
  "Note: the investigation brief was shortened to fit Jira's size limit.";

/** The arithmetic section as draftNoticeText emitted it before the brief was added, with the failed item's unit now on the failure line. */
function legacyArithmeticTail(
  target: LookBackReport,
  lotId: string,
  evidenceLink: string,
): string[] {
  const lot = target.lots.find((entry) => entry.lot === lotId)!;
  return [
    `Policy: ${target.policy}. Lot verdict: ${lot.verdict}. Measurements: ${lot.measurements}.`,
    `Failed reference or instrument: ${target.failure.instrumentId}. Failure at ${target.failure.at}. As-found ${target.failure.asFound} ${UNIT}, U ${target.failure.asFoundU} ${UNIT}, k ${target.failure.k ?? 2}.`,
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
  const text = draftNoticeText(report, "GP-26Q2", LINK, UNIT);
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
  const q3 = draftNoticeText(report, "GP-26Q3", LINK, UNIT);
  assert.deepEqual(briefLines(q3), [
    promptLine,
    "Measurements needing attention in this lot: 8 of 29 (now fails: 5; indeterminate: 3).",
    "GP-BAL01-08, GP-BAL01-11, GP-BAL03-03, GP-DOSE01-03, GP-BAL03-05 now fail; GP-DOSE01-01, GP-BAL01-14, GP-DOSE01-04 are now indeterminate.",
    "Shipment status of the measurements needing attention: 8 recorded as shipped, 0 recorded as not shipped.",
    establishLine,
  ]);
  assert(report.held.includes("GP-26Q4"));
  const q4 = draftNoticeText(report, "GP-26Q4", LINK, UNIT);
  assert.deepEqual(briefLines(q4), [
    promptLine,
    "Measurements needing attention in this lot: 7 of 24 (now fails: 2; indeterminate: 5).",
    "GP-BAL01-18, GP-BAL03-08 now fail; GP-DOSE01-06, GP-DOSE01-07, GP-DOSE01-09, GP-DOSE01-11, GP-BAL03-12 are now indeterminate.",
    "Shipment status of the measurements needing attention: 0 recorded as shipped, 7 recorded as not shipped.",
    establishLine,
  ]);
  for (const lot of report.lots) {
    const lines = draftNoticeText(report, lot.lot, LINK, UNIT).split("\n");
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
  const text = draftNoticeText(altered, "GP-26Q2", LINK, UNIT);
  assert.deepEqual(briefLines(text).slice(0, 4), [
    promptLine,
    "Measurements needing attention in this lot: 3 of 9 (now fails: 1; indeterminate: 1; already not accepted at release and made worse: 1).",
    "GP-BAL01-03 now fails; GP-BAL02-06 is now indeterminate; GP-BAL02-05 was already not accepted at release and the fault made the result worse.",
    "Shipment status of the measurements needing attention: 2 recorded as shipped, 1 recorded as not shipped.",
  ]);
  const q1 = draftNoticeText(report, "GP-26Q1", LINK, UNIT);
  assert.deepEqual(briefLines(q1), [
    promptLine,
    "Measurements needing attention in this lot: 0 of 3; no measurement now fails or is now indeterminate.",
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
    const text = draftNoticeText(report, lot.lot, LINK, UNIT);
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
  const shortened = draftNoticeText(long, "GP-26Q2", LINK, UNIT);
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
  const clipped = draftNoticeText(big, "GP-26Q2", LINK, UNIT);
  assert.ok(noticeSize(clipped) <= JIRA_COMMENT_LIMIT);
  const clippedLines = clipped.split("\n");
  assert.deepEqual(clippedLines.slice(0, 3), header("GP-26Q2"));
  const brief = briefLines(clipped);
  assert.equal(brief[0], promptLine);
  assert.equal(
    brief[1],
    "Measurements needing attention in this lot: 161 of 169 (now fails: 55; indeterminate: 106).",
  );
  const flaggedExtras = (overall: string) =>
    extras.filter((row) => row.overall === overall).map(({ measurementId }) => measurementId);
  assert.equal(
    brief[2],
    `GP-BAL01-03, ${flaggedExtras("now fails").join(", ")} now fail; ${flaggedExtras("indeterminate").join(", ")} are now indeterminate.`,
  );
  assert.equal(brief.at(-1), establishLine);
  assert.equal(
    clippedLines[policyIndex(clippedLines)],
    "Policy: step. Lot verdict: now fails. Measurements: 169.",
  );
  assert.equal(
    clippedLines[policyIndex(clippedLines) + 1],
    "Failed reference or instrument: REF-100G. Failure at 2026-11-18T09:00:00.000Z. As-found 80 mg, U 0.1 mg, k 2.",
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


/** GP-26Q2 with `count` copies of a conforming row inserted before its only failing row. */
function paddedQ2(count: number): LookBackReport {
  const padded = structuredClone(report);
  const failing = padded.results.findIndex(
    ({ measurementId }) => measurementId === "GP-BAL01-03",
  );
  const conforming = padded.results.find(
    ({ measurementId }) => measurementId === "GP-BAL02-04",
  )!;
  const extras = Array.from({ length: count }, (_, index) => ({
    ...structuredClone(conforming),
    measurementId: `GP-PAD-${String(index).padStart(3, "0")}`,
  }));
  padded.results.splice(failing, 0, ...extras);
  padded.lots.find(({ lot }) => lot === "GP-26Q2")!.measurements += count;
  return padded;
}

test("a lot too large for Jira still names its failing measurement when the row is past the evidence cut", () => {
  const padded = paddedQ2(120);
  const rows = rowsOf(padded, "GP-26Q2");
  assert.equal(rows.length, 129);
  assert.deepEqual(
    rows.filter(flagged).map(({ measurementId }) => measurementId),
    ["GP-BAL01-03"],
  );
  assert.equal(rows.at(-1)!.measurementId, "GP-BAL01-03");
  // Without trimming the arithmetic alone exceeds the limit.
  const untrimmed = [
    ...header("GP-26Q2"),
    ...legacyArithmeticTail(padded, "GP-26Q2", LINK),
  ].join("\n");
  assert.ok(noticeSize(untrimmed) > JIRA_COMMENT_LIMIT);

  const text = draftNoticeText(padded, "GP-26Q2", LINK, UNIT);
  assert.ok(noticeSize(text) <= JIRA_COMMENT_LIMIT);
  const lines = text.split("\n");
  assert.deepEqual(lines.slice(0, 3), header("GP-26Q2"));
  assert.equal(
    lines[2],
    "Customer: [held in protected Forge SQL — review in Look-back]. Lot: GP-26Q2.",
  );
  assert.deepEqual(briefLines(text), [
    promptLine,
    "Measurements needing attention in this lot: 1 of 129 (now fails: 1; indeterminate: 0).",
    "GP-BAL01-03 now fails.",
    "Shipment status of the measurements needing attention: 1 recorded as shipped, 0 recorded as not shipped.",
    establishLine,
  ]);
  const tail = legacyArithmeticTail(padded, "GP-26Q2", LINK);
  assert.deepEqual(
    lines.slice(policyIndex(lines), policyIndex(lines) + 2),
    tail.slice(0, 2),
  );
  assert(!lines.some((line) => line.startsWith("GP-BAL01-03:")));
  assert.match(
    lines.at(-3)!,
    /^Draft shortened to fit Jira's size limit: \d+ later evidence lines were omitted\.$/,
  );
  assert.deepEqual(lines.slice(-2), tail.slice(-2));
  const kept = lines.slice(policyIndex(lines) + 2, -3);
  assert.ok(kept.length > 0);
  assert.deepEqual(kept, tail.slice(2, 2 + kept.length));
});

test("when even the list of flagged IDs is too long, the draft names as many as fit, failures first, and counts the rest", () => {
  const many = structuredClone(report);
  const template = rowsOf(many, "GP-26Q2").find(
    ({ measurementId }) => measurementId === "GP-BAL01-03",
  )!;
  const extras = Array.from({ length: 400 }, (_, index) => ({
    ...structuredClone(template),
    measurementId: `GP-LONG-${String(index).padStart(3, "0")}-${"X".repeat(90)}`,
    overall: index < 350 ? ("now fails" as const) : ("indeterminate" as const),
  }));
  many.results.push(...extras);
  many.lots.find(({ lot }) => lot === "GP-26Q2")!.measurements += extras.length;
  const attention = rowsOf(many, "GP-26Q2").filter(flagged);
  assert.equal(attention.length, 401);
  // The full ID list alone is larger than Jira allows.
  assert.ok(
    attention.map(({ measurementId }) => measurementId).join(", ").length >
      JIRA_COMMENT_LIMIT,
  );

  const text = draftNoticeText(many, "GP-26Q2", LINK, UNIT);
  assert.ok(noticeSize(text) <= JIRA_COMMENT_LIMIT);
  const lines = text.split("\n");
  assert.deepEqual(lines.slice(0, 3), header("GP-26Q2"));
  const brief = briefLines(text);
  assert.equal(brief.length, 3);
  assert.equal(
    brief[0],
    "Measurements needing attention in this lot: 401 of 409 (now fails: 351; indeterminate: 50).",
  );
  assert.equal(brief[2], shortenedNote);
  const match = /^GP-BAL01-03, (.+) now fail; (\d+) more measurements need attention and are listed in Look-back\.$/.exec(
    brief[1],
  );
  assert.ok(match, brief[1]);
  const listed = ["GP-BAL01-03", ...match[1].split(", ")];
  assert.deepEqual(
    listed,
    [template.measurementId, ...extras.map(({ measurementId }) => measurementId)].slice(0, listed.length),
  );
  assert.ok(listed.length > 1 && listed.length < 351);
  assert.equal(listed.length + Number(match[2]), 401);
  assert(!text.includes(extras.at(-1)!.measurementId));
  assert.equal(
    lines[policyIndex(lines)],
    "Policy: step. Lot verdict: now fails. Measurements: 409.",
  );
  assert.match(
    lines.at(-3)!,
    /^Draft shortened to fit Jira's size limit: \d+ later evidence lines were omitted\.$/,
  );
  assert.equal(lines.at(-1), "Review the evidence and agree disposition before sending this draft to the customer.");
});


const TORQUE_URL = new URL(
  "../../../../forge/test/fixtures/cases/torque.json",
  import.meta.url,
);
const NOTICE_SITE = "fictional-site";
const NOTICE_HOLDER = "fictional-holding-person";

/** The imported torque case with its failed reference standard rewritten in kNm. */
function torqueCaseKNm(): CaseDocument {
  const document = parseCase(readFileSync(TORQUE_URL, "utf8"));
  const reference = document.instruments.find(
    ({ id }) => id === "TRQ-REFERENCE-100",
  )!;
  assert.equal(reference.unit, "Nm");
  const nominal = reference.nominal;
  assert.equal(nominal, 100);
  assert.ok(nominal !== undefined);
  const knm = (value: number) => convert(value, "Nm", "kNm")!;
  reference.unit = "kNm";
  reference.nominal = knm(nominal);
  for (const calibration of document.calibrations) {
    if (calibration.instrumentId === reference.id) {
      calibration.unit = "kNm";
      calibration.asFound = knm(calibration.asFound);
      calibration.asFoundU = knm(calibration.asFoundU);
      if (calibration.asLeft !== undefined)
        calibration.asLeft = knm(calibration.asLeft);
      if (calibration.asLeftU !== undefined)
        calibration.asLeftU = knm(calibration.asLeftU);
    }
    if (calibration.standardId === reference.id) {
      const point = calibration.point;
      assert.ok(point !== undefined);
      calibration.point = knm(point);
    }
  }
  return document;
}

/** The case's lab with case-file units removed as the engine takes them. */
function labFromCase(document: CaseDocument): Lab {
  const lots = document.lots.map((lot) => ({
    ...lot,
    instrumentIds: lot.specifications.map(({ instrumentId }) => instrumentId),
    specifications: lot.specifications.map(
      ({ unit: _unit, ...specification }) => specification,
    ),
  }));
  const byLot = new Map(lots.map((lot) => [lot.id, lot]));
  return {
    instruments: document.instruments,
    calibrations: document.calibrations.map(
      ({ unit: _unit, ...calibration }) => calibration,
    ),
    measurements: document.measurements.map(({ unit: _unit, ...row }) => {
      const lot = byLot.get(row.lot)!;
      const specification = lot.specifications.find(
        ({ instrumentId }) => instrumentId === row.instrumentId,
      )!;
      return {
        ...row,
        ...specification,
        customer: lot.customer,
        shipped: lot.shipped,
      };
    }),
  };
}

function nativeRecords(lab: Lab): MappedRecord[] {
  const records: LabRecord[] = [
    ...lab.instruments.map(
      (data): LabRecord => ({
        version: 1,
        kind: "instrument",
        sample: true,
        data,
      }),
    ),
    ...lab.calibrations.map(
      (data): LabRecord => ({
        version: 1,
        kind: "calibration",
        sample: true,
        data,
      }),
    ),
    ...[...new Set(lab.measurements.map(({ lot }) => lot))].map(
      (lotId): LabRecord => {
        const rows = lab.measurements.filter((row) => row.lot === lotId);
        const instrumentIds = [
          ...new Set(rows.map(({ instrumentId }) => instrumentId)),
        ];
        return {
          version: 1,
          kind: "lot",
          sample: true,
          data: {
            id: lotId,
            customer: rows[0].customer!,
            shipped: rows[0].shipped ?? false,
            instrumentIds,
            specifications: instrumentIds.map((instrumentId) => {
              const row = rows.find(
                (entry) => entry.instrumentId === instrumentId,
              )!;
              return {
                instrumentId,
                lower: row.lower,
                upper: row.upper,
                U: row.U,
                k: row.k ?? 2,
                decisionRule: row.decisionRule,
              };
            }),
          },
        };
      },
    ),
  ];
  return records.map((record, index) => ({
    record: parseRecord(record),
    issueId: String(20000 + index),
    issueKey: `LAB-${index}`,
    ready: true,
  }));
}

function torqueNotice() {
  const lab = labFromCase(torqueCaseKNm());
  const records = nativeRecords(lab);
  const failure = lab.calibrations.find(({ result }) => result === "fail")!;
  const failureRecord = records.find(
    ({ record }) => record.kind === "calibration" && record.data.id === failure.id,
  )!;
  const lotId = "BOLT-2608-C";
  const report = reportForCalibration(lab, failure, "step");
  const settings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10002",
    policy: "step" as const,
    writeBack: "system" as const,
    recordsMode: "jira" as const,
  };
  const panel: PanelSnapshot = {
    revision: "b".repeat(64),
    settings,
    lab,
    records,
    failures: [
      {
        id: failure.id,
        issueId: failureRecord.issueId!,
        issueKey: failureRecord.issueKey,
      },
    ],
    report,
    reports: { step: report, linear: report, bounded: report },
    lots: records.flatMap((entry) =>
      entry.record.kind === "lot"
        ? [
            {
              id: entry.record.data.id,
              issueId: entry.issueId,
              issueKey: entry.issueKey,
            },
          ]
        : [],
    ),
  };
  const issues = new Map<string, JiraIssue>(
    records.map((entry) => [
      entry.issueId!,
      {
        id: entry.issueId!,
        key: entry.issueKey!,
        fields: {
          project: { id: settings.projectId },
          status: { name: "To Do" },
          labels: [SAMPLE_LABEL],
          issuelinks: [],
        },
        properties: { asfound: entry.record },
      },
    ]),
  );
  const states = new Map<string, ContainmentRecord>();
  const leases = new Set<string>();
  const db = {
    async getSettings() {
      return panel.settings;
    },
    async getSampleOperation() {
      return undefined;
    },
    async isResetting() {
      return false;
    },
    async listRecords() {
      return records;
    },
    async getContainment(_site: string, issueId: string) {
      return structuredClone(states.get(issueId));
    },
    async putContainment(_site: string, state: ContainmentRecord) {
      states.set(state.lotIssueId, structuredClone(state));
    },
    async acquireLease(_site: string, name: string, _owner: string) {
      if (leases.has(name)) return false;
      leases.add(name);
      return true;
    },
    async releaseLease(_site: string, name: string, _owner: string) {
      leases.delete(name);
    },
    async queueReleaseGuard(
      _site: string,
      _guard: { issueId: string; changeId: string; from: string },
    ) {},
    async listReleaseGuards() {
      return [];
    },
    async completeReleaseGuard(
      _site: string,
      _issueId: string,
      _changeId: string,
    ) {},
  };
  let creates = 0;
  const transport: JiraTransport = async (path, options) => {
    const body: unknown = options.body ? JSON.parse(options.body) : undefined;
    const response = (value: unknown, status = 200) => ({
      status,
      ok: status < 400,
      text: async () => (value === undefined ? "" : JSON.stringify(value)),
    });
    if (path === "/rest/api/3/search/jql") return response({ issues: [] });
    if (path === "/rest/api/3/issue" && options.method === "POST") {
      creates++;
      const created = body as {
        fields: {
          project: { id: string };
          issuetype: { id: string };
          summary: string;
          description: unknown;
          labels: string[];
        };
        properties: { key: string; value: unknown }[];
      };
      const issue: JiraIssue = {
        id: String(40000 + creates),
        key: `LAB-N${creates}`,
        fields: {
          project: created.fields.project,
          status: { name: "To Do" },
          labels: created.fields.labels,
          description: created.fields.description,
          summary: created.fields.summary,
          issuelinks: [],
        },
        properties: Object.fromEntries(
          created.properties.map((property) => [property.key, property.value]),
        ),
      };
      issues.set(issue.id, issue);
      return response({ id: issue.id, key: issue.key }, 201);
    }
    if (path === "/rest/api/3/issueLink") {
      const link = body as {
        inwardIssue: { id: string };
        outwardIssue: { id: string };
        type: { id: string };
      };
      issues
        .get(link.inwardIssue.id)!
        .fields.issuelinks.push({ type: link.type, outwardIssue: link.outwardIssue });
      return response(undefined, 204);
    }
    const match = /^\/rest\/api\/3\/issue\/(\d+)/.exec(path);
    assert(match, `Unexpected mock ${path}`);
    const issue = issues.get(match[1]);
    assert(issue, `Missing mock issue ${match[1]}`);
    return response(issue);
  };
  const service = new ContainmentService(db, new Jira(transport), {
    async panelUnderLease() {
      return structuredClone(panel);
    },
  });
  return { service, panel, failureRecord, lotId, report, states };
}

test("draftNotice takes the failed reference's unit from the failed item, not the measurements", async () => {
  const { service, panel, failureRecord, lotId, report, states } = torqueNotice();
  assert.equal(
    panel.lab.instruments.find(({ id }) => id === report.failure.instrumentId)!.unit,
    "kNm",
  );
  assert.equal(report.results[0].unit, "Nm");
  const viewed = await service.draftNotice(
    NOTICE_SITE,
    failureRecord.issueId!,
    lotId,
    report.hash,
    NOTICE_HOLDER,
    undefined,
    panel.revision,
  );
  assert.ok(viewed.noticeIssueId);
  const notice = [...states.values()][0]!.notice!;
  const lines = notice.text.split("\n");
  assert.deepEqual(lines.slice(0, 3), header(lotId));
  assert.deepEqual(lines.slice(3, policyIndex(lines)), [
    "Investigation brief: calibration of TRQ-REFERENCE-100 failed at 2026-11-09T08:00:00.000Z; the as-found deviation was 0.002 kNm (U 0.00002 kNm, k 2). Measurements in this lot exposed to it were reassessed on the current evidence.",
    "Measurements needing attention in this lot: 1 of 1 (now fails: 1; indeterminate: 0).",
    "TRQ-READ-001 now fails.",
    "Shipment status of the measurements needing attention: 1 recorded as shipped, 0 recorded as not shipped.",
    establishLine,
  ]);
  assert.equal(
    lines[policyIndex(lines) + 1],
    "Failed reference or instrument: TRQ-REFERENCE-100. Failure at 2026-11-09T08:00:00.000Z. As-found 0.002 kNm, U 0.00002 kNm, k 2.",
  );
  assert.match(
    lines.find((line) => line.startsWith("TRQ-READ-001:"))!,
    /^TRQ-READ-001: 50 Nm; limits \[48, 50\.5\];/,
  );
});
