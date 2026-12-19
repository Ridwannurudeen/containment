import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { flagged, type LookBackReport } from "../../shared/engine.ts";
import { SAMPLE_V3_ONSET_AMENDMENT, SAMPLES } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import type { OnsetCalibration } from "../src/records.ts";
import { orderForCalculation, sampleRecords } from "../src/service.ts";
import { parseMeasurementCsv } from "../ui/src/csv.ts";

const doc = readFileSync(
  new URL("../../../../docs/numbers.md", import.meta.url),
  "utf8",
);
const sample = SAMPLES["mass-v3"];
const records = sampleRecords(sample);
const failure = records.find((record) => record.data.id === sample.failureId);
assert.ok(failure?.kind === "calibration");
const event = sample.events.find((entry) => entry.kind === "asset tag");
assert.ok(event);
const policy = "step";
/** The failed calibration as a second person's approval leaves it: the July ticket's date saved. */
const savedFailure: OnsetCalibration = {
  ...failure.data,
  savedOnset: {
    date: event.at,
    issueId: "10001",
    issueKey: "FICTIONAL-1",
    proposedBy: "fictional-proposer",
    approvedBy: "fictional-approver",
  },
};
const LOTS = ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"];
const short = (customer: string) => customer.replace("Fictional Customer ", "");

/** The table under `heading`: first cell to the remaining cells. */
function table(heading: string, headers: string[]): Map<string, string[]> {
  const start = doc.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `docs/numbers.md has no "## ${heading}"`);
  const end = doc.indexOf("\n## ", start + 1);
  const [header, , ...rows] = doc
    .slice(start, end === -1 ? undefined : end)
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim().replaceAll("*", "")),
    );
  assert.deepEqual(header, headers, `${heading} column headings`);
  const values = new Map(rows.map(([label, ...cells]) => [label, cells]));
  assert.equal(values.size, rows.length, `${heading} has duplicate row labels`);
  return values;
}

/** The exact export under `heading`, read from the document's csv block. */
function exportUnder(heading: string): string {
  const start = doc.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `docs/numbers.md has no "## ${heading}"`);
  const match = /```csv\n([\s\S]*?)```/.exec(doc.slice(start));
  assert.ok(match, `docs/numbers.md has no csv block under "${heading}"`);
  return match[1].trim();
}
const correctedExport = () => exportUnder("Corrected export");

function figures(report: LookBackReport, measurements: number): string[] {
  const rows = report.results.filter(flagged);
  return [
    measurements,
    report.results.length,
    report.counts["still conforms"],
    report.counts["now fails"],
    report.counts.indeterminate,
    report.counts["not made worse"] + report.counts["not accepted at release"],
    rows.length,
    ...LOTS.map((lot) => rows.filter((row) => row.lot === lot).length),
    report.customers.map((entry) => short(entry.customer)).join(", ") || "none",
    report.held.join(", ") || "none",
  ].map(String);
}

const LABELS = [
  "Measurements",
  "In scope",
  "Still conform",
  "Now fail",
  "Indeterminate",
  "Other verdicts",
  "Require review",
  ...LOTS.map((lot) => `${lot} requiring review`),
  "Shipped customers requiring review",
  "Unshipped lots requiring review",
];

function corrected(csv = correctedExport()) {
  const lab = sample.lab();
  const rows = parseMeasurementCsv(csv, records);
  for (const row of rows) {
    const index = lab.measurements.findIndex((entry) => entry.id === row.id);
    assert.notEqual(index, -1, `${row.id} amends an existing measurement`);
    lab.measurements[index] = row;
  }
  return { lab, rows };
}

describe("authoritative mass-v3 numbers", () => {
  test("the documented inputs match the seeded calibration and preview event", () => {
    assert.deepEqual(
      [...table("Assessment inputs", ["Input", "Value"])],
      [
        ["Failed standard", [failure.data.instrumentId]],
        ["Failed calibration (UTC)", [failure.data.at]],
        ["As-found error (mg)", [String(failure.data.asFound)]],
        ["Policy", ["Step"]],
        ["Asset-tag event", [event.id]],
        ["Preview onset (UTC)", [event.at]],
        ["Saved onset (UTC)", [event.at]],
      ],
    );
    assert.equal(event.id, "EV-0714-TAG");
    assert.equal(event.at, "2026-07-14T09:00:00.000Z");
    assert.equal(event.instrumentId, failure.data.instrumentId);
  });

  test("every figure in the table is recomputed from the engine", () => {
    const baseLab = sample.lab();
    const amended = corrected().lab;
    const saved = corrected(exportUnder("Saved-onset amendment")).lab;
    const columns = [
      figures(
        reportForCalibration(baseLab, failure.data, policy),
        baseLab.measurements.length,
      ),
      figures(
        reportForCalibration(baseLab, failure.data, policy, {
          pinnedOnset: event.at,
        }),
        baseLab.measurements.length,
      ),
      figures(
        reportForCalibration(amended, failure.data, policy),
        amended.measurements.length,
      ),
      // The saved onset reaches the report through the calibration, not an option.
      figures(
        reportForCalibration(baseLab, savedFailure, policy),
        baseLab.measurements.length,
      ),
      figures(
        reportForCalibration(saved, savedFailure, policy),
        saved.measurements.length,
      ),
    ];
    const rows = table("Results", [
      "Figure",
      "Baseline",
      "July 14 preview",
      "Corrected export",
      "July 14 saved",
      "Saved, amended export",
    ]);
    assert.deepEqual([...rows.keys()], LABELS);
    LABELS.forEach((label, index) =>
      assert.deepEqual(
        rows.get(label),
        columns.map((column) => column[index]),
        label,
      ),
    );
  });

  test("the lot table matches the sample's customers and shipments", () => {
    const lots = table("Lots", ["Lot", "Customer", "Shipment"]);
    assert.deepEqual([...lots.keys()], LOTS);
    const measurements = sample.lab().measurements;
    assert.deepEqual([...new Set(measurements.map((row) => row.lot))].sort(), LOTS);
    for (const lot of LOTS) {
      for (const row of measurements.filter((entry) => entry.lot === lot))
        assert.deepEqual(lots.get(lot), [
          short(row.customer!),
          row.shipped ? "shipped" : "unshipped",
        ]);
    }
  });

  test("the raw fixture evidence hashes match the versioned reports", () => {
    const baseLab = sample.lab();
    const reports = new Map([
      ["Baseline", reportForCalibration(baseLab, failure.data, policy)],
      [
        "July 14 preview",
        reportForCalibration(baseLab, failure.data, policy, {
          pinnedOnset: event.at,
        }),
      ],
      [
        "Corrected export",
        reportForCalibration(corrected().lab, failure.data, policy),
      ],
    ]);
    const hashes = table(
      "Raw fixture evidence hashes",
      ["Scenario", "Earlier hash", "Version 2 hash"],
    );
    assert.deepEqual([...hashes.keys()], [...reports.keys()]);
    for (const [scenario, report] of reports) {
      const [earlier, current] = hashes.get(scenario)!;
      assert.match(earlier, /^`[a-f0-9]{64}`$/);
      assert.notEqual(earlier, current);
      assert.equal(current, `\`${report.hash}\``);
      assert.equal(report.calculationSemanticsVersion, 2);
    }
  });

  test("the corrected export swaps the recorded values of GP-BAL01-03 and GP-BAL01-20 only", () => {
    const original = sample.lab().measurements;
    const { lab, rows } = corrected();
    assert.deepEqual(
      rows.map((row) => row.id),
      ["GP-BAL01-03", "GP-BAL01-20"],
    );
    const [first, second] = rows.map(
      (row) => original.find((entry) => entry.id === row.id)!,
    );
    assert.deepEqual(
      rows.map((row) => row.value),
      [second.value, first.value],
    );
    const before = table("Corrected export", [
      "Measurement",
      "At",
      "Lot",
      "Recorded (mg)",
      "Corrected (mg)",
    ]);
    assert.deepEqual([...before.keys()], ["GP-BAL01-03", "GP-BAL01-20"]);
    for (const [index, row] of rows.entries()) {
      const was = [first, second][index];
      assert.deepEqual(before.get(row.id), [
        was.at,
        was.lot,
        String(was.value),
        String(row.value),
      ]);
      assert.deepEqual(row, { ...was, value: row.value });
    }
    assert.equal(
      lab.measurements.filter(
        (row, index) => JSON.stringify(row) !== JSON.stringify(original[index]),
      ).length,
      2,
    );
  });

  test("the extra Teamwork Graph clue leaves every hero figure and evidence hash unchanged", () => {
    const clues = sample.events.filter((entry) => entry.linkedTo !== undefined);
    assert.equal(clues.length, 1);
    const clue = clues[0];
    assert.equal(clue.at, event.at);
    assert.equal(clue.linkedTo, event.id);
    assert.equal(event.linkedTo, undefined);
    const baseLab = sample.lab();
    orderForCalculation(baseLab);
    const base = reportForCalibration(baseLab, failure.data, policy);
    const preview = reportForCalibration(baseLab, failure.data, policy, {
      pinnedOnset: event.at,
    });
    const amendedLab = corrected().lab;
    orderForCalculation(amendedLab);
    const correctedReport = reportForCalibration(amendedLab, failure.data, policy);
    assert.equal(
      base.hash,
      "054dcd29d3942b943cd35800f0279d401660c7f912d99b9e31b2516afb0e521f",
    );
    assert.equal(
      preview.hash,
      "8660c075fa2dd9f738fd32fc09bc3417660786f9f5fde520caa7d02f92736856",
    );
    assert.equal(
      correctedReport.hash,
      "5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72",
    );
    assert.deepEqual(figures(base, baseLab.measurements.length), [
      "71",
      "65",
      "49",
      "8",
      "8",
      "0",
      "16",
      "0",
      "1",
      "8",
      "7",
      "B, C",
      "GP-26Q4",
    ]);
    assert.deepEqual(figures(preview, baseLab.measurements.length), [
      "71",
      "65",
      "54",
      "4",
      "7",
      "0",
      "11",
      "0",
      "0",
      "5",
      "6",
      "C",
      "GP-26Q4",
    ]);
  });
});

describe("saved-onset amendment pair", () => {
  test("the documented export exchanges the values of the sample pair, both after the saved onset", () => {
    const original = sample.lab().measurements;
    const { lab, rows } = corrected(exportUnder("Saved-onset amendment"));
    assert.deepEqual(rows.map((row) => row.id), [...SAMPLE_V3_ONSET_AMENDMENT]);
    const [first, second] = rows.map((row) => original.find((entry) => entry.id === row.id)!);
    assert.deepEqual(rows.map((row) => row.value), [second.value, first.value]);
    for (const row of [first, second]) assert.ok(row.at > event.at, row.id);
    assert.notEqual(first.lot, second.lot);
    const exported = table("Saved-onset amendment", [
      "Measurement",
      "At",
      "Lot",
      "Recorded (mg)",
      "Amended (mg)",
    ]);
    assert.deepEqual([...exported.keys()], rows.map((row) => row.id));
    for (const [index, row] of rows.entries())
      assert.deepEqual(exported.get(row.id), [
        [first, second][index].at,
        [first, second][index].lot,
        String([first, second][index].value),
        String(row.value),
      ]);
    assert.equal(
      lab.measurements.filter((row, index) => JSON.stringify(row) !== JSON.stringify(original[index])).length,
      2,
    );
  });

  test("under the saved onset the pair keeps the totals and moves a flagged result into the held lot", () => {
    const base = reportForCalibration(sample.lab(), savedFailure, policy);
    const swapped = reportForCalibration(
      corrected(exportUnder("Saved-onset amendment")).lab,
      savedFailure,
      policy,
    );
    assert.deepEqual(swapped.counts, base.counts);
    const flaggedIds = (report: LookBackReport) =>
      report.results.filter(flagged).map((row) => row.measurementId).sort();
    assert.notDeepEqual(flaggedIds(swapped), flaggedIds(base));
    assert.deepEqual(
      flaggedIds(swapped).filter((id) => !flaggedIds(base).includes(id)),
      ["GP-BAL03-06"],
    );
    assert.deepEqual(
      flaggedIds(base).filter((id) => !flaggedIds(swapped).includes(id)),
      ["GP-BAL03-03"],
    );
  });

  test("the earlier BAL-01 pair changes nothing once the onset is saved, which is why a new pair exists", () => {
    const base = reportForCalibration(sample.lab(), savedFailure, policy);
    const swapped = reportForCalibration(corrected().lab, savedFailure, policy);
    assert.deepEqual(swapped.counts, base.counts);
    assert.deepEqual(
      swapped.results.filter(flagged).map((row) => row.measurementId).sort(),
      base.results.filter(flagged).map((row) => row.measurementId).sort(),
    );
  });
});

describe("Start here and judge-guide.md figures", () => {
  const normalizeText = (text: string) => text.replace(/\s+/g, " ");
  const startHere = normalizeText(
    readFileSync(new URL("../../../../forge/static/index.html", import.meta.url), "utf8"),
  );
  const judgeGuide = normalizeText(
    readFileSync(new URL("../../../../docs/release/judge-guide.md", import.meta.url), "utf8"),
  );

  test("Start here in forge/static/index.html matches engine-computed mass-v3 figures", () => {
    const baseLab = sample.lab();
    const base = reportForCalibration(baseLab, failure.data, policy);
    const amended = reportForCalibration(corrected().lab, failure.data, policy);
    const preview = reportForCalibration(baseLab, failure.data, policy, {
      pinnedOnset: event.at,
    });
    const baseFlagged = base.results.filter(flagged);
    const amendedFlagged = amended.results.filter(flagged);
    const previewFlagged = preview.results.filter(flagged);

    assert.match(
      startHere,
      new RegExp(
        `Of ${baseLab.measurements.length} measurements, ${base.results.length} are in scope\\. ` +
          `Step shows ${base.counts["still conforms"]} conforming, ${base.counts["now fails"]} failing and ${base.counts.indeterminate} indeterminate, ` +
          `with ${baseFlagged.length} needing review and customers ${base.customers.map((c) => short(c.customer)).join(" and ")} listed\\.`,
      ),
    );
    assert.match(startHere, /Draft notice for GP-26Q2/);
    assert.match(startHere, /GP-26Q4 is held by the fictional sample technician/);
    assert.match(startHere, /GP-BAL01-03 and GP-BAL01-20/);
    assert.match(startHere, /Import 2 measurements/);
    assert.match(
      startHere,
      new RegExp(
        `Totals stay at ${amended.counts["still conforms"]} conforming, ${amended.counts["now fails"]} failing and ${amended.counts.indeterminate} indeterminate\\. ` +
          `GP-26Q2 remains in the investigation\\. Customer B leaves review, Customer ${amended.customers.map((c) => short(c.customer)).join(", ")} remains, ` +
          `and GP-26Q4 gains a failure, going from ${baseFlagged.filter((r) => r.lot === "GP-26Q4").length} to ${amendedFlagged.filter((r) => r.lot === "GP-26Q4").length} results needing review\\.`,
      ),
    );
    assert.match(
      startHere,
      new RegExp(
        `Review falls from ${baseFlagged.length} to ${previewFlagged.length}, ` +
          `with ${preview.counts["still conforms"]} conforming, ${preview.counts["now fails"]} failing and ${preview.counts.indeterminate} indeterminate\\.`,
      ),
    );
  });

  test("docs/release/judge-guide.md matches engine-computed mass-v3 figures and exchange presets", () => {
    const baseLab = sample.lab();
    const base = reportForCalibration(baseLab, failure.data, policy);
    const amended = reportForCalibration(corrected().lab, failure.data, policy);
    const preview = reportForCalibration(baseLab, failure.data, policy, {
      pinnedOnset: event.at,
    });
    const saved = reportForCalibration(baseLab, savedFailure, policy);
    const savedAmended = reportForCalibration(
      corrected(exportUnder("Saved-onset amendment")).lab,
      savedFailure,
      policy,
    );
    const baseFlagged = base.results.filter(flagged);
    const amendedFlagged = amended.results.filter(flagged);
    const previewFlagged = preview.results.filter(flagged);
    const savedFlagged = saved.results.filter(flagged);

    assert.match(
      judgeGuide,
      new RegExp(`${baseLab.measurements.length} of ${baseLab.measurements.length} engine reference rows match`),
    );
    assert.match(
      judgeGuide,
      new RegExp(
        `Step shows ${baseLab.measurements.length} measurements, ${base.results.length} in scope, ` +
          `with ${base.counts["still conforms"]} conforming, ${base.counts["now fails"]} failing and ${base.counts.indeterminate} indeterminate\\. ` +
          `There are ${baseFlagged.length} results needing review and two shipped customers on the review list, ${base.customers.map((c) => short(c.customer)).join(" and ")}\\.`,
      ),
    );

    const bal0103 = baseLab.measurements.find((m) => m.id === "GP-BAL01-03")!;
    const bal0120 = baseLab.measurements.find((m) => m.id === "GP-BAL01-20")!;
    assert.match(
      judgeGuide,
      new RegExp(`GP-BAL01-03 becomes ${bal0120.value} mg and GP-BAL01-20 becomes ${bal0103.value} mg\\.`),
    );
    assert.match(
      judgeGuide,
      new RegExp(
        `keeps the totals at ${amended.counts["still conforms"]} conforming, ${amended.counts["now fails"]} failing and ${amended.counts.indeterminate} indeterminate\\.`,
      ),
    );
    assert.match(
      judgeGuide,
      new RegExp(
        `Its review count goes from ${baseFlagged.filter((r) => r.lot === "GP-26Q2").length} to ${amendedFlagged.filter((r) => r.lot === "GP-26Q2").length}, ` +
          `so B leaves the customer review list and ${amended.customers.map((c) => short(c.customer)).join(", ")} remains\\. ` +
          `GP-26Q4 gains a failure and goes from ${baseFlagged.filter((r) => r.lot === "GP-26Q4").length} to ${amendedFlagged.filter((r) => r.lot === "GP-26Q4").length} results needing review\\. ` +
          `The total requiring review remains ${amendedFlagged.length}\\.`,
      ),
    );
    assert.match(judgeGuide, new RegExp(event.at.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(
      judgeGuide,
      new RegExp(
        `review falls from ${baseFlagged.length} to ${previewFlagged.length}, ` +
          `with ${preview.counts["still conforms"]} conforming, ${preview.counts["now fails"]} failing and ${preview.counts.indeterminate} indeterminate\\.`,
      ),
    );
    assert.match(
      judgeGuide,
      new RegExp(`returns to view with ${baseFlagged.length} needing review`),
    );

    // Optional exchange presets for GP-BAL01-03
    for (const [partnerSuffix, expectedVerdict] of [
      ["18", "fails"],
      ["14", "indeterminate"],
      ["20", "conforms"],
    ] as const) {
      const swapLab = sample.lab();
      const idxA = swapLab.measurements.findIndex((m) => m.id === "GP-BAL01-03");
      const idxB = swapLab.measurements.findIndex((m) => m.id === `GP-BAL01-${partnerSuffix}`);
      const valA = swapLab.measurements[idxA].value;
      swapLab.measurements[idxA] = { ...swapLab.measurements[idxA], value: swapLab.measurements[idxB].value };
      swapLab.measurements[idxB] = { ...swapLab.measurements[idxB], value: valA };
      const swapReport = reportForCalibration(swapLab, failure.data, policy);
      const verdict = swapReport.results.find((r) => r.measurementId === "GP-BAL01-03")?.models[policy].verdict;
      assert.equal(verdict, expectedVerdict, `GP-BAL01-03 <-> GP-BAL01-${partnerSuffix}`);
    }
    assert.match(judgeGuide, /Exchange with 18 to see Fail, with 14 to see Indeterminate and with 20 to see Conform\./);

    // Separate saved-onset exercise
    assert.match(
      judgeGuide,
      new RegExp(`saved assessment shows ${savedFlagged.length} results needing review`),
    );
    assert.match(judgeGuide, /GP-BAL03-03 and GP-BAL03-06/);
    assert.match(
      judgeGuide,
      new RegExp(`total stays ${savedAmended.results.filter(flagged).length} and one flagged result moves from GP-26Q3 to GP-26Q4`),
    );
    assert.equal(
      savedAmended.results.filter(flagged).filter((r) => r.lot === "GP-26Q3").length,
      savedFlagged.filter((r) => r.lot === "GP-26Q3").length - 1,
    );
    assert.equal(
      savedAmended.results.filter(flagged).filter((r) => r.lot === "GP-26Q4").length,
      savedFlagged.filter((r) => r.lot === "GP-26Q4").length + 1,
    );
  });
});
