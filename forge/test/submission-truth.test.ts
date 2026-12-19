import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { flagged, type LookBackReport } from "../../shared/engine.ts";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  MASS_V3_ONSET_CORRECTIONS,
  SAMPLE_V3_ONSET_AMENDMENT,
  SAMPLES,
} from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import type { OnsetCalibration } from "../src/records.ts";
import { sampleRecords } from "../src/service.ts";
import { parseMeasurementCsv } from "../ui/src/csv.ts";

interface VerdictCounts {
  stillConform: number;
  nowFail: number;
  indeterminate: number;
}

interface ScenarioFacts {
  verdicts: VerdictCounts;
  requireReview: number;
  reviewByLot: Record<string, number>;
  shippedCustomers: string[];
  customersLeavingReview?: string[];
  unshippedLots: string[];
  movedFlaggedFrom?: string;
  movedFlaggedTo?: string;
  flaggedIdsChanged?: number;
}

interface AmendmentFacts {
  pair: string[];
  correctedMg: Record<string, number>;
  lots: Record<string, string>;
  at: Record<string, string>;
  keepsVerdictTotals?: boolean;
  customerLeavesReview?: string;
  customerRemains?: string;
  reviewByLotChange?: Record<string, { from: number; to: number }>;
  preservesEveryVerdict?: boolean;
  flaggedIdsChanged?: number;
  movedFlaggedFrom?: string;
  movedFlaggedTo?: string;
}

interface Facts {
  schemaVersion: number;
  sample: {
    id: string;
    policy: string;
    measurements: number;
    inScope: number;
    failedStandard: string;
    failedCalibrationAt: string;
    asFoundErrorMg: number;
    assetTagEvent: string;
    julyOnset: string;
  };
  lots: Record<string, { customer: string; shipped: boolean }>;
  customers: Record<string, string>;
  scenarios: Record<
    "baseline" | "correctedExport" | "julyPreview" | "julySaved" | "savedAmendedExport",
    ScenarioFacts
  >;
  amendments: {
    canonical: AmendmentFacts;
    savedOnsetFirstPair: AmendmentFacts;
    savedOnsetAmendment: AmendmentFacts;
  };
  julyOnset: {
    eventId: string;
    date: string;
    reviewBefore: number;
    reviewAfter: number;
    customerLeavesReview: string;
    customerRemains: string;
  };
  census: {
    instrument: string;
    inScopeReadings: number;
    inScopeReadingsByLot: Record<string, number>;
    crossLotExchanges: number;
    totalsPreserved: number;
    flaggedIdsChanged: number;
    shippedCustomersChanged: number;
    categories: {
      sameIndividualVerdicts: number;
      sameFlaggedIdsDifferentVerdicts: number;
      differentFlaggedIdsSameCustomers: number;
      differentShippedCustomers: number;
    };
  };
  evidenceHashes: {
    savedLabVersion2: Record<"baseline" | "julyPreview" | "correctedExport", string>;
    rawFixture: Record<
      "baseline" | "julyPreview" | "correctedExport",
      { earlier: string; version2: string }
    >;
  };
  sources: Record<string, string[]>;
  scan: { include: string[]; exclude: string[]; optional: string[] };
}

const root = new URL("../../../../", import.meta.url);
const facts = JSON.parse(
  readFileSync(new URL("scripts/submission-facts.json", root), "utf8"),
) as Facts;
const checker = fileURLToPath(new URL("scripts/check-submission.mjs", root));
const doc = readFileSync(new URL("docs/numbers.md", root), "utf8");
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

function labWith(csv: string) {
  const lab = sample.lab();
  for (const row of parseMeasurementCsv(csv, records)) {
    const index = lab.measurements.findIndex((entry) => entry.id === row.id);
    assert.notEqual(index, -1, `${row.id} amends an existing measurement`);
    lab.measurements[index] = row;
  }
  return lab;
}

function flaggedIds(report: LookBackReport): string[] {
  return report.results
    .filter(flagged)
    .map((row) => row.measurementId)
    .sort();
}

function derive(report: LookBackReport) {
  const rows = report.results.filter(flagged);
  return {
    verdicts: {
      stillConform: report.counts["still conforms"],
      nowFail: report.counts["now fails"],
      indeterminate: report.counts.indeterminate,
    },
    requireReview: rows.length,
    reviewByLot: Object.fromEntries(
      LOTS.map((lot) => [lot, rows.filter((row) => row.lot === lot).length]),
    ),
    shippedCustomers: report.customers.map((entry) => short(entry.customer)).sort(),
    unshippedLots: [...report.held].sort(),
  };
}

function leavingCustomers(before: LookBackReport, after: LookBackReport): string[] {
  const remaining = new Set(derive(after).shippedCustomers);
  return derive(before)
    .shippedCustomers.filter((customer) => !remaining.has(customer))
    .sort();
}

function assertNoOtherVerdicts(report: LookBackReport) {
  assert.equal(report.counts["not made worse"], 0);
  assert.equal(report.counts["not accepted at release"], 0);
}

describe("submission-truth facts match the engine and sample", () => {
  const baselineLab = sample.lab();
  const baseline = reportForCalibration(baselineLab, failure.data, policy);
  const correctedLab = labWith(exportUnder("Corrected export"));
  const corrected = reportForCalibration(correctedLab, failure.data, policy);

  test("sample identity, baseline and canonical BAL-01 correction match the facts file", () => {
    assertNoOtherVerdicts(baseline);
    assertNoOtherVerdicts(corrected);
    assert.deepEqual(facts.sample, {
      id: "mass-v3",
      policy,
      measurements: baselineLab.measurements.length,
      inScope: baseline.results.length,
      failedStandard: failure.data.instrumentId,
      failedCalibrationAt: failure.data.at,
      asFoundErrorMg: failure.data.asFound,
      assetTagEvent: event.id,
      julyOnset: event.at,
    });
    assert.equal(facts.sample.measurements, 71);
    assert.equal(facts.sample.inScope, 65);

    assert.deepEqual(facts.scenarios.baseline, derive(baseline));
    assert.deepEqual(facts.scenarios.correctedExport, {
      ...derive(corrected),
      customersLeavingReview: leavingCustomers(baseline, corrected),
    });
    assert.deepEqual(facts.scenarios.baseline.verdicts, {
      stillConform: 49,
      nowFail: 8,
      indeterminate: 8,
    });
    assert.equal(facts.scenarios.baseline.requireReview, 16);
    assert.deepEqual(facts.scenarios.baseline.shippedCustomers, ["B", "C"]);
    assert.deepEqual(facts.scenarios.correctedExport.verdicts, {
      stillConform: 49,
      nowFail: 8,
      indeterminate: 8,
    });
    assert.deepEqual(facts.scenarios.correctedExport.customersLeavingReview, ["B"]);
    assert.deepEqual(facts.scenarios.correctedExport.shippedCustomers, ["C"]);
    assert.deepEqual(facts.scenarios.correctedExport.reviewByLot, {
      "GP-26Q1": 0,
      "GP-26Q2": 0,
      "GP-26Q3": 8,
      "GP-26Q4": 8,
    });

    for (const lot of LOTS) {
      const rows = baselineLab.measurements.filter((row) => row.lot === lot);
      assert.ok(rows.length > 0, lot);
      assert.deepEqual(facts.lots[lot], {
        customer: short(rows[0].customer ?? ""),
        shipped: rows[0].shipped,
      });
    }
    assert.deepEqual(facts.customers, {
      B: "Fictional Customer B",
      C: "Fictional Customer C",
    });

    const canonical = facts.amendments.canonical;
    const parsed = parseMeasurementCsv(exportUnder("Corrected export"), records);
    assert.deepEqual(canonical.pair, parsed.map((row) => row.id));
    assert.deepEqual(canonical.pair, MASS_V3_CORRECTIONS.map(([id]) => id));
    assert.deepEqual(canonical.pair, ["GP-BAL01-03", "GP-BAL01-20"]);
    for (const id of canonical.pair) {
      const original = baselineLab.measurements.find((row) => row.id === id);
      const amended = correctedLab.measurements.find((row) => row.id === id);
      assert.ok(original && amended);
      assert.equal(canonical.lots[id], original.lot);
      assert.equal(canonical.at[id], original.at);
      assert.equal(canonical.correctedMg[id], amended.value);
      assert.deepEqual(amended, { ...original, value: amended.value });
    }
    assert.deepEqual(canonical.correctedMg, {
      "GP-BAL01-03": 100015,
      "GP-BAL01-20": 100034,
    });
    assert.equal(canonical.keepsVerdictTotals, true);
    assert.deepEqual(baseline.counts, corrected.counts);
    assert.equal(canonical.customerLeavesReview, leavingCustomers(baseline, corrected)[0]);
    assert.equal(canonical.customerRemains, derive(corrected).shippedCustomers[0]);
    assert.deepEqual(canonical.reviewByLotChange, {
      "GP-26Q2": {
        from: derive(baseline).reviewByLot["GP-26Q2"],
        to: derive(corrected).reviewByLot["GP-26Q2"],
      },
      "GP-26Q4": {
        from: derive(baseline).reviewByLot["GP-26Q4"],
        to: derive(corrected).reviewByLot["GP-26Q4"],
      },
    });
  });

  test("14 July preview and saved onset both lower review from 16 to 11", () => {
    assert.equal(event.id, "EV-0714-TAG");
    assert.equal(event.at, "2026-07-14T09:00:00.000Z");
    assert.equal(event.at, MASS_V3_JULY_ONSET);
    const preview = reportForCalibration(baselineLab, failure.data, policy, {
      pinnedOnset: event.at,
    });
    const saved = reportForCalibration(baselineLab, savedFailure, policy);
    for (const report of [preview, saved]) {
      assertNoOtherVerdicts(report);
      assert.deepEqual(report.counts, preview.counts);
      assert.deepEqual(derive(report), derive(preview));
    }
    assert.deepEqual(facts.scenarios.julyPreview, {
      ...derive(preview),
      customersLeavingReview: leavingCustomers(baseline, preview),
    });
    assert.deepEqual(facts.scenarios.julySaved, {
      ...derive(saved),
      customersLeavingReview: leavingCustomers(baseline, saved),
    });
    assert.deepEqual(facts.julyOnset, {
      eventId: event.id,
      date: event.at,
      reviewBefore: derive(baseline).requireReview,
      reviewAfter: derive(preview).requireReview,
      customerLeavesReview: leavingCustomers(baseline, preview)[0],
      customerRemains: derive(preview).shippedCustomers[0],
    });
    assert.deepEqual([facts.julyOnset.reviewBefore, facts.julyOnset.reviewAfter], [16, 11]);
    assert.deepEqual(facts.scenarios.julyPreview.verdicts, {
      stillConform: 54,
      nowFail: 4,
      indeterminate: 7,
    });
    assert.deepEqual(facts.scenarios.julyPreview.reviewByLot, {
      "GP-26Q1": 0,
      "GP-26Q2": 0,
      "GP-26Q3": 5,
      "GP-26Q4": 6,
    });
  });

  test("saved-onset amendment and its first pair match the engine", () => {
    const saved = reportForCalibration(baselineLab, savedFailure, policy);
    const firstPair = reportForCalibration(correctedLab, savedFailure, policy);
    const amendedLab = labWith(exportUnder("Saved-onset amendment"));
    const amended = reportForCalibration(amendedLab, savedFailure, policy);
    for (const report of [firstPair, amended]) assertNoOtherVerdicts(report);

    // The BAL-01 pair preserves every verdict once the onset is saved.
    assert.deepEqual(firstPair.counts, saved.counts);
    assert.deepEqual(flaggedIds(firstPair), flaggedIds(saved));
    assert.equal(
      firstPair.results.every(
        (row, index) =>
          row.models.step.verdict === saved.results[index].models.step.verdict &&
          row.overall === saved.results[index].overall,
      ),
      true,
    );
    const firstPairFacts = facts.amendments.savedOnsetFirstPair;
    assert.deepEqual(firstPairFacts.pair, ["GP-BAL01-03", "GP-BAL01-20"]);
    assert.equal(
      firstPairFacts.preservesEveryVerdict,
      firstPair.results.every(
        (row, index) =>
          row.models.step.verdict === saved.results[index].models.step.verdict &&
          row.overall === saved.results[index].overall,
      ),
    );
    const firstPairChanged = flaggedIds(firstPair).filter((id) => !flaggedIds(saved).includes(id));
    const firstPairRemoved = flaggedIds(saved).filter((id) => !flaggedIds(firstPair).includes(id));
    assert.equal(firstPairFacts.flaggedIdsChanged, firstPairChanged.length + firstPairRemoved.length);
    assert.equal(firstPairFacts.flaggedIdsChanged, 0);

    // The saved-onset amendment preserves the totals and moves one flagged result.
    const before = new Set(flaggedIds(saved));
    const after = new Set(flaggedIds(amended));
    const removed = flaggedIds(saved).filter((id) => !after.has(id));
    const added = flaggedIds(amended).filter((id) => !before.has(id));
    assert.deepEqual(removed, ["GP-BAL03-03"]);
    assert.deepEqual(added, ["GP-BAL03-06"]);
    const lotOf = (id: string) => {
      const row = baselineLab.measurements.find((entry) => entry.id === id);
      assert.ok(row, id);
      return row.lot;
    };
    assert.deepEqual(facts.scenarios.savedAmendedExport, {
      ...derive(amended),
      movedFlaggedFrom: lotOf(removed[0]),
      movedFlaggedTo: lotOf(added[0]),
      flaggedIdsChanged: removed.length + added.length,
    });
    assert.deepEqual(amended.counts, saved.counts);
    assert.deepEqual(derive(amended).verdicts, {
      stillConform: 54,
      nowFail: 4,
      indeterminate: 7,
    });
    assert.deepEqual(derive(amended).reviewByLot, {
      "GP-26Q1": 0,
      "GP-26Q2": 0,
      "GP-26Q3": 4,
      "GP-26Q4": 7,
    });
    assert.equal(derive(amended).requireReview, 11);
    assert.equal(facts.scenarios.savedAmendedExport.flaggedIdsChanged, 2);

    const amendment = facts.amendments.savedOnsetAmendment;
    const parsed = parseMeasurementCsv(exportUnder("Saved-onset amendment"), records);
    assert.deepEqual(amendment.pair, parsed.map((row) => row.id));
    assert.deepEqual(amendment.pair, SAMPLE_V3_ONSET_AMENDMENT);
    assert.deepEqual(amendment.pair, MASS_V3_ONSET_CORRECTIONS.map(([id]) => id));
    assert.deepEqual(amendment.pair, ["GP-BAL03-03", "GP-BAL03-06"]);
    for (const id of amendment.pair) {
      const original = baselineLab.measurements.find((row) => row.id === id);
      const changed = amendedLab.measurements.find((row) => row.id === id);
      assert.ok(original && changed);
      assert.ok(original.at > event.at, `${id} was recorded after the saved onset`);
      assert.equal(amendment.lots[id], original.lot);
      assert.equal(amendment.at[id], original.at);
      assert.equal(amendment.correctedMg[id], changed.value);
      assert.deepEqual(changed, { ...original, value: changed.value });
    }
    assert.notEqual(amendment.lots["GP-BAL03-03"], amendment.lots["GP-BAL03-06"]);
    assert.equal(amendment.keepsVerdictTotals, true);
    assert.equal(amendment.movedFlaggedFrom, lotOf(removed[0]));
    assert.equal(amendment.movedFlaggedTo, lotOf(added[0]));
    assert.equal(amendment.flaggedIdsChanged, removed.length + added.length);
  });

  test("census matches the engine enumeration of every in-scope cross-lot BAL-01 exchange", () => {
    const balanceRows = baseline.results.filter((row) => row.instrumentId === "BAL-01");
    const byLot = Object.fromEntries(
      LOTS.filter((lot) => balanceRows.some((row) => row.lot === lot)).map((lot) => [
        lot,
        balanceRows.filter((row) => row.lot === lot).length,
      ]),
    );
    assert.equal(balanceRows.length, 23);
    assert.deepEqual(byLot, {
      "GP-26Q2": 3,
      "GP-26Q3": 13,
      "GP-26Q4": 7,
    });

    const baseIds = flaggedIds(baseline).join();
    const baseCustomers = baseline.customers
      .map((entry) => entry.customer)
      .sort()
      .join("|");
    const counts = { pairs: 0, preserved: 0, flaggedChanged: 0, customersChanged: 0 };
    const categories = {
      sameIndividualVerdicts: 0,
      sameFlaggedIdsDifferentVerdicts: 0,
      differentFlaggedIdsSameCustomers: 0,
      differentShippedCustomers: 0,
    };
    const countKeys = Object.keys(baseline.counts) as Array<keyof LookBackReport["counts"]>;
    for (const [leftIndex, left] of balanceRows.entries()) {
      for (const right of balanceRows.slice(leftIndex + 1)) {
        if (left.lot === right.lot) continue;
        counts.pairs++;
        const lab = sample.lab();
        const leftIndexInLab = lab.measurements.findIndex((row) => row.id === left.measurementId);
        const rightIndexInLab = lab.measurements.findIndex((row) => row.id === right.measurementId);
        assert.notEqual(leftIndexInLab, -1);
        assert.notEqual(rightIndexInLab, -1);
        const leftValue = lab.measurements[leftIndexInLab].value;
        lab.measurements[leftIndexInLab] = {
          ...lab.measurements[leftIndexInLab],
          value: lab.measurements[rightIndexInLab].value,
        };
        lab.measurements[rightIndexInLab] = {
          ...lab.measurements[rightIndexInLab],
          value: leftValue,
        };
        const report = reportForCalibration(lab, failure.data, policy);
        if (!countKeys.every((key) => baseline.counts[key] === report.counts[key])) continue;
        counts.preserved++;
        const ids = flaggedIds(report);
        const sameIds = ids.join() === baseIds;
        const customers = report.customers
          .map((entry) => entry.customer)
          .sort()
          .join("|");
        const sameCustomers = customers === baseCustomers;
        if (!sameIds) counts.flaggedChanged++;
        if (!sameCustomers) counts.customersChanged++;
        const verdictsChanged = report.results.some(
          (row, index) => row.models.step.verdict !== baseline.results[index].models.step.verdict,
        );
        if (!sameCustomers) categories.differentShippedCustomers++;
        else if (!sameIds) categories.differentFlaggedIdsSameCustomers++;
        else if (verdictsChanged) categories.sameFlaggedIdsDifferentVerdicts++;
        else categories.sameIndividualVerdicts++;
      }
    }
    assert.deepEqual(counts, { pairs: 151, preserved: 151, flaggedChanged: 52, customersChanged: 16 });
    assert.deepEqual(facts.census, {
      instrument: "BAL-01",
      inScopeReadings: balanceRows.length,
      inScopeReadingsByLot: byLot,
      crossLotExchanges: counts.pairs,
      totalsPreserved: counts.preserved,
      flaggedIdsChanged: counts.flaggedChanged,
      shippedCustomersChanged: counts.customersChanged,
      categories,
    });
    assert.deepEqual(categories, {
      sameIndividualVerdicts: 97,
      sameFlaggedIdsDifferentVerdicts: 2,
      differentFlaggedIdsSameCustomers: 36,
      differentShippedCustomers: 16,
    });
  });

  test("evidence hashes match docs/numbers.md and the raw-fixture reports", () => {
    const savedLabTable = table("Evidence hashes after the calculation upgrade", [
      "Scenario",
      "Version 2 hash",
    ]);
    const rawTable = table("Raw fixture evidence hashes", [
      "Scenario",
      "Earlier hash",
      "Version 2 hash",
    ]);
    const unquote = (value: string) => value.replaceAll("`", "");
    const rows: Array<["baseline" | "julyPreview" | "correctedExport", string]> = [
      ["baseline", "Baseline"],
      ["julyPreview", "July 14 preview"],
      ["correctedExport", "Corrected export"],
    ];
    const reports = {
      baseline,
      julyPreview: reportForCalibration(baselineLab, failure.data, policy, {
        pinnedOnset: event.at,
      }),
      correctedExport: corrected,
    };
    const allHashes = new Set<string>();
    for (const [key, label] of rows) {
      const savedHash = unquote(savedLabTable.get(label)![0]);
      assert.match(savedHash, /^[a-f0-9]{64}$/);
      assert.equal(facts.evidenceHashes.savedLabVersion2[key], savedHash);

      const [earlierCell, version2Cell] = rawTable.get(label)!;
      const earlier = unquote(earlierCell);
      const version2 = unquote(version2Cell);
      assert.match(earlier, /^[a-f0-9]{64}$/);
      assert.match(version2, /^[a-f0-9]{64}$/);
      assert.notEqual(earlier, version2);
      assert.equal(reports[key].calculationSemanticsVersion, 2);
      assert.equal(version2, reports[key].hash);
      assert.deepEqual(facts.evidenceHashes.rawFixture[key], { earlier, version2 });
      allHashes.add(savedHash);
      allHashes.add(earlier);
      allHashes.add(version2);
    }
    assert.equal(allHashes.size, 9);
  });

  test("every cited source file:line exists and contains the recorded fact", () => {
    const readLine = (source: string) => {
      const separator = source.lastIndexOf(":");
      const file = source.slice(0, separator);
      const lineNumber = Number(source.slice(separator + 1));
      assert.ok(Number.isInteger(lineNumber) && lineNumber > 0, source);
      const lines = readFileSync(new URL(file, root), "utf8").split(/\r?\n/);
      assert.ok(lineNumber <= lines.length, `${source} is past the end of ${file}`);
      return lines[lineNumber - 1];
    };
    for (const [key, sources] of Object.entries(facts.sources)) {
      const tokens = SOURCE_TOKENS[key];
      assert.ok(tokens, `SOURCE_TOKENS covers ${key}`);
      assert.equal(tokens.length, sources.length, `${key} token count matches source count`);
      for (const [index, source] of sources.entries()) {
        assert.match(source, /^[^:]+:\d+$/, `${key} source format`);
        const line = readLine(source);
        const expected = Array.isArray(tokens[index]) ? tokens[index] : [tokens[index]];
        for (const token of expected) {
          assert.ok(
            line.includes(token),
            `${key}: ${source} should contain ${JSON.stringify(token)}; got ${line.slice(0, 160)}`,
          );
        }
      }
    }
    assert.deepEqual(Object.keys(SOURCE_TOKENS).sort(), Object.keys(facts.sources).sort());
  });
});

const SOURCE_TOKENS: Record<string, Array<string | string[]>> = {
  "sample.id": ["`mass-v3`"],
  "sample.policy": ["| Policy | Step |"],
  "sample.measurements": ["| Measurements | 71 |"],
  "sample.inScope": ["| In scope | 65 |"],
  "sample.failedStandard": ["| Failed standard | REF-100G |"],
  "sample.failedCalibrationAt": ["2026-11-18T09:00:00.000Z"],
  "sample.asFoundErrorMg": ["| As-found error (mg) | 80 |"],
  "sample.assetTagEvent": ["EV-0714-TAG"],
  "sample.julyOnset": ["2026-07-14T09:00:00.000Z", "2026-07-14T09:00:00.000Z"],
  lots: [
    "| GP-26Q1 | A | shipped |",
    "| GP-26Q2 | B | shipped |",
    "| GP-26Q3 | C | shipped |",
    "| GP-26Q4 | A | unshipped |",
  ],
  customers: [["Fictional Customer B", "Fictional Customer C"]],
  "scenarios.baseline.verdicts": [
    "| Still conform | 49 |",
    "| Now fail | 8 |",
    "| Indeterminate | 8 |",
  ],
  "scenarios.baseline.requireReview": ["| Require review | 16 |"],
  "scenarios.baseline.reviewByLot": [
    "| GP-26Q1 requiring review | 0 |",
    "| GP-26Q2 requiring review | **1** |",
    "| GP-26Q3 requiring review | 8 |",
    "| GP-26Q4 requiring review | **7** |",
  ],
  "scenarios.baseline.shippedCustomers": ["| **B, C** |"],
  "scenarios.baseline.unshippedLots": ["| Unshipped lots requiring review | GP-26Q4 |"],
  "scenarios.correctedExport.verdicts": [
    "| Still conform | 49 | 54 | 49 |",
    "| Now fail | 8 | 4 | 8 |",
    "| Indeterminate | 8 | 7 | 8 |",
  ],
  "scenarios.correctedExport.requireReview": ["| Require review | 16 | 11 | 16 |"],
  "scenarios.correctedExport.reviewByLot": [
    "| GP-26Q1 requiring review | 0 | 0 | 0 |",
    "| GP-26Q2 requiring review | **1** | 0 | **0** |",
    "| GP-26Q3 requiring review | 8 | 5 | 8 |",
    "| GP-26Q4 requiring review | **7** | 6 | **8** |",
  ],
  "scenarios.correctedExport.shippedCustomers": ["| **B, C** | C | **C** |"],
  "scenarios.correctedExport.customersLeavingReview": ["Customer B leaves the review list"],
  "scenarios.correctedExport.unshippedLots": ["| Unshipped lots requiring review | GP-26Q4 |"],
  "scenarios.julyPreview.verdicts": [
    "| Still conform | 49 | 54 |",
    "| Now fail | 8 | 4 |",
    "| Indeterminate | 8 | 7 |",
  ],
  "scenarios.julyPreview.requireReview": ["| Require review | 16 | 11 |"],
  "scenarios.julyPreview.reviewByLot": [
    "| GP-26Q1 requiring review | 0 | 0 |",
    "| GP-26Q2 requiring review | **1** | 0 |",
    "| GP-26Q3 requiring review | 8 | 5 |",
    "| GP-26Q4 requiring review | **7** | 6 |",
  ],
  "scenarios.julyPreview.shippedCustomers": ["| **B, C** | C |"],
  "scenarios.julyPreview.customersLeavingReview": ["| **B, C** | C |"],
  "scenarios.julyPreview.unshippedLots": ["| Unshipped lots requiring review | GP-26Q4 |"],
  "scenarios.julySaved.verdicts": [
    "| Still conform | 49 | 54 | 49 | 54 |",
    "| Now fail | 8 | 4 | 8 | 4 |",
    "| Indeterminate | 8 | 7 | 8 | 7 |",
  ],
  "scenarios.julySaved.requireReview": ["| Require review | 16 | 11 | 16 | 11 |"],
  "scenarios.julySaved.reviewByLot": [
    "| GP-26Q1 requiring review | 0 | 0 | 0 | 0 |",
    "| GP-26Q2 requiring review | **1** | 0 | **0** | 0 |",
    "| GP-26Q3 requiring review | 8 | 5 | 8 | 5 |",
    "| GP-26Q4 requiring review | **7** | 6 | **8** | 6 |",
  ],
  "scenarios.julySaved.shippedCustomers": ["| **B, C** | C | **C** | C |"],
  "scenarios.julySaved.customersLeavingReview": ["customer B leaves the list"],
  "scenarios.julySaved.unshippedLots": ["| Unshipped lots requiring review | GP-26Q4 |"],
  "scenarios.savedAmendedExport.verdicts": [
    "| Still conform | 49 | 54 | 49 | 54 | 54 |",
    "| Now fail | 8 | 4 | 8 | 4 | 4 |",
    "| Indeterminate | 8 | 7 | 8 | 7 | 7 |",
  ],
  "scenarios.savedAmendedExport.requireReview": ["| Require review | 16 | 11 | 16 | 11 | 11 |"],
  "scenarios.savedAmendedExport.reviewByLot": [
    "| GP-26Q1 requiring review | 0 | 0 | 0 | 0 | 0 |",
    "| GP-26Q2 requiring review | **1** | 0 | **0** | 0 | 0 |",
    "| GP-26Q3 requiring review | 8 | 5 | 8 | 5 | **4** |",
    "| GP-26Q4 requiring review | **7** | 6 | **8** | 6 | **7** |",
  ],
  "scenarios.savedAmendedExport.shippedCustomers": ["| **B, C** | C | **C** | C | C |"],
  "scenarios.savedAmendedExport.unshippedLots": ["| Unshipped lots requiring review | GP-26Q4 |"],
  "scenarios.savedAmendedExport.movedFlaggedFrom": ["GP-26Q3"],
  "scenarios.savedAmendedExport.movedFlaggedTo": ["GP-26Q4"],
  "scenarios.savedAmendedExport.flaggedIdsChanged": ["| 2 |", "flagged result moves"],
  "amendments.canonical.pair": ["GP-BAL01-03", "GP-BAL01-20"],
  "amendments.canonical.correctedMg": ["100015", "100034"],
  "amendments.canonical.lots": ["GP-26Q2", "GP-26Q4"],
  "amendments.canonical.at": ["2026-06-25T09:00:00.000Z", "2026-10-22T09:00:00.000Z"],
  "amendments.canonical.keepsVerdictTotals": [
    "leaves the verdict totals unchanged",
    "additional GP-26Q4 measurement requires review",
  ],
  "amendments.canonical.customerLeavesReview": ["Customer B leaves the review list"],
  "amendments.canonical.customerRemains": ["| **B, C** | C | **C** |"],
  "amendments.canonical.reviewByLotChange": [
    "additional GP-26Q4 measurement requires review",
    "change from 1 to 0 and 7 to 8",
  ],
  "amendments.savedOnsetFirstPair.pair": [["GP-BAL01-03", "GP-BAL01-20"]],
  "amendments.savedOnsetFirstPair.preservesEveryVerdict": ["preserves every verdict"],
  "amendments.savedOnsetFirstPair.flaggedIdsChanged": ["| 0 |"],
  "amendments.savedOnsetAmendment.pair": ["GP-BAL03-03", "GP-BAL03-06"],
  "amendments.savedOnsetAmendment.correctedMg": ["99964", "100055"],
  "amendments.savedOnsetAmendment.lots": ["GP-26Q3", "GP-26Q4"],
  "amendments.savedOnsetAmendment.at": ["2026-09-15T09:00:00.000Z", "2026-10-06T09:00:00.000Z"],
  "amendments.savedOnsetAmendment.keepsVerdictTotals": ["Verdict totals stay 54, 4 and 7"],
  "amendments.savedOnsetAmendment.movedFlaggedFrom": ["GP-26Q3"],
  "amendments.savedOnsetAmendment.movedFlaggedTo": ["GP-26Q4"],
  "amendments.savedOnsetAmendment.flaggedIdsChanged": ["| 2 |", "flagged result moves"],
  "julyOnset.eventId": ["EV-0714-TAG"],
  "julyOnset.date": ["2026-07-14T09:00:00.000Z", "2026-07-14T09:00:00.000Z"],
  "julyOnset.reviewBefore": ["Review falls from 16 to"],
  "julyOnset.reviewAfter": ["11 and customer B leaves the list"],
  "julyOnset.customerLeavesReview": ["customer B leaves the list"],
  "julyOnset.customerRemains": ["| **B, C** | C | **C** |"],
  "census.inScopeReadings": ["23 BAL-01 readings"],
  "census.inScopeReadingsByLot": [
    ["Q2 contributes 3 readings", "Q3 contributes 13", "Q4 contributes 7"],
  ],
  "census.crossLotExchanges": ["151 pairs", "| All | **151** |"],
  "census.totalsPreserved": ["151 pairs preserving", "| All | **151** | **151** |"],
  "census.flaggedIdsChanged": ["52 changing", "**52**"],
  "census.shippedCustomersChanged": ["16 changing", "**16**"],
  "census.categories.sameIndividualVerdicts": ["| Same individual verdicts | 97 |"],
  "census.categories.sameFlaggedIdsDifferentVerdicts": [
    "| Same flagged IDs, different verdicts | 2 |",
  ],
  "census.categories.differentFlaggedIdsSameCustomers": [
    "| Different flagged IDs, same customers | 36 |",
  ],
  "census.categories.differentShippedCustomers": ["| Different shipped customers | 16 |"],
  "evidenceHashes.savedLabVersion2.baseline": ["054dcd29d3942b943cd35800f0279d401660c7f912d99b9e31b2516afb0e521f"],
  "evidenceHashes.savedLabVersion2.julyPreview": ["8660c075fa2dd9f738fd32fc09bc3417660786f9f5fde520caa7d02f92736856"],
  "evidenceHashes.savedLabVersion2.correctedExport": ["5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72"],
  "evidenceHashes.rawFixture.baseline": [[
    "bb99cc31b589e882cc1baa526ed5f8c41ac8b9aa800957123067a8e91052ee21",
    "d0ad6f47c2c4a6474efcaa93ecb956bdfb7b595d9788b5ae5560c0c88353efa8",
  ]],
  "evidenceHashes.rawFixture.julyPreview": [[
    "6be6523ff84d2fb197f7bca466a8db08b33cc5f33ce0af13cf2d687ee8454bfb",
    "65613ffb78eb618d97cba0d9878b9a4d707b92db4564831219ef32357005b959",
  ]],
  "evidenceHashes.rawFixture.correctedExport": [[
    "179bac82af1f4611b3ed3a47fb896d3b2d778437a86c9fc6412e11f4fc0f22ea",
    "f1fd3e6a17685daf3a52f65862be31ecca9640dc4a8c8daed85b15b928f47d98",
  ]],
};

interface Finding {
  file: string;
  line: number;
  severity: "error" | "warning";
  rule: string;
  message: string;
}

interface CheckerReport {
  mode: "draft" | "publish";
  files: string[];
  summary: { files: number; errors: number; warnings: number; findings: number };
  findings: Finding[];
}

function runChecker(args: string[]) {
  return spawnSync(process.execPath, [checker, ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function checkJson(args: string[]): { status: number | null; report: CheckerReport } {
  const result = runChecker([...args, "--json"]);
  assert.equal(result.error, undefined, `checker failed to start: ${result.error?.message}`);
  const report = JSON.parse(result.stdout) as CheckerReport;
  return { status: result.status, report };
}

function findFinding(
  report: CheckerReport,
  expected: { file: string; line: number; rule: string; severity?: "error" | "warning" },
): Finding {
  const match = report.findings.find(
    (finding) =>
      finding.file === expected.file &&
      finding.line === expected.line &&
      finding.rule === expected.rule &&
      (expected.severity === undefined || finding.severity === expected.severity),
  );
  assert.ok(
    match,
    `expected ${expected.file}:${expected.line} [${expected.rule}] ${expected.severity ?? ""}; got:\n${report.findings
      .map((finding) => `${finding.file}:${finding.line} ${finding.severity} [${finding.rule}] ${finding.message}`)
      .join("\n")}`,
  );
  return match;
}

function editLine(text: string, lineNumber: number, edit: (line: string) => string): string {
  const lines = text.split(/\r?\n/);
  const original = lines[lineNumber - 1];
  assert.ok(original !== undefined, `line ${lineNumber} exists`);
  const changed = edit(original);
  assert.notEqual(changed, original, `line ${lineNumber} edit must change the line`);
  lines[lineNumber - 1] = changed;
  return lines.join("\n");
}

function tempRepo(run: (root: string) => void): void {
  const directory = mkdtempSync(path.join(tmpdir(), "asfound-submission-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function copyDoc(directory: string, relative: string, contents?: string): string {
  const destination = path.join(directory, relative);
  mkdirSync(path.dirname(destination), { recursive: true });
  if (contents === undefined) copyFileSync(new URL(relative, root), destination);
  else writeFileSync(destination, contents, "utf8");
  return destination;
}

describe("check-submission.mjs on corrupted temp copies", () => {
  test("reports a wrong sample figure at its file and line without touching the copy", () => {
    tempRepo((directory) => {
      const original = readFileSync(new URL("docs/numbers.md", root), "utf8");
      const corrupted = editLine(original, 33, (line) => line.replace("| 71 | 71 |", "| 72 | 71 |"));
      const destination = copyDoc(directory, "docs/numbers.md", corrupted);
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "docs/numbers.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, { file: "docs/numbers.md", line: 33, rule: "stale-figure", severity: "error" });
      assert.equal(readFileSync(destination, "utf8"), corrupted, "checker must not modify scanned files");
    });

    tempRepo((directory) => {
      const original = readFileSync(new URL("docs/release/judge-guide.md", root), "utf8");
      const corrupted = editLine(original, 15, (line) =>
        line.replace("16 needing review", "17 needing review"),
      );
      copyDoc(directory, "docs/release/judge-guide.md", corrupted);
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/judge-guide.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, {
        file: "docs/release/judge-guide.md",
        line: 15,
        rule: "stale-figure",
        severity: "error",
      });
    });

    tempRepo((directory) => {
      const original = readFileSync(new URL("docs/release/judge-guide.md", root), "utf8");
      const corrupted = editLine(original, 18, (line) =>
        line.replace("GP-BAL01-03 becomes 100015 mg", "GP-BAL01-03 becomes 100034 mg"),
      );
      copyDoc(directory, "docs/release/judge-guide.md", corrupted);
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/judge-guide.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, {
        file: "docs/release/judge-guide.md",
        line: 18,
        rule: "stale-figure",
        severity: "error",
      });
    });
  });

  test("reports wrong customer and lot changes at their file and line", () => {
    for (const replacement of [
      "Customer B stays on the review list",
      "Customer C leaves the review list",
    ]) {
      tempRepo((directory) => {
        const original = readFileSync(new URL("docs/numbers.md", root), "utf8");
        const corrupted = editLine(original, 47, (line) =>
          line.replace("Customer B leaves the review list", replacement),
        );
        copyDoc(directory, "docs/numbers.md", corrupted);
        const { status, report } = checkJson([
          "--root",
          directory,
          "--files",
          "docs/numbers.md",
          "--draft",
        ]);
        assert.equal(status, 1);
        findFinding(report, {
          file: "docs/numbers.md",
          line: 47,
          rule: "wrong-customer-change",
          severity: "error",
        });
      });
    }

    tempRepo((directory) => {
      const original = readFileSync(new URL("docs/release/checklist.md", root), "utf8");
      const corrupted = editLine(original, 82, (line) =>
        line.replace("Q4 review 7→8", "Q4 review 7→7"),
      );
      copyDoc(directory, "docs/release/checklist.md", corrupted);
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/checklist.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, {
        file: "docs/release/checklist.md",
        line: 82,
        rule: "wrong-lot-change",
        severity: "error",
      });
    });

    tempRepo((directory) => {
      const original = readFileSync(new URL("docs/release/judge-guide.md", root), "utf8");
      const corrupted = editLine(original, 37, (line) =>
        line.replace(
          "moves from GP-26Q3 to GP-26Q4",
          "moves from GP-26Q4 to GP-26Q3",
        ),
      );
      copyDoc(directory, "docs/release/judge-guide.md", corrupted);
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/judge-guide.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, {
        file: "docs/release/judge-guide.md",
        line: 37,
        rule: "wrong-lot-change",
        severity: "error",
      });
    });
  });

  test("reports a retired remote-agent or VPS claim at its file and line", () => {
    tempRepo((directory) => {
      copyDoc(directory, "README.md");
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "README.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, { file: "README.md", line: 74, rule: "retired-claim", severity: "error" });
      findFinding(report, { file: "README.md", line: 7, rule: "retired-claim", severity: "error" });
      findFinding(report, { file: "README.md", line: 70, rule: "stale-figure", severity: "error" });
    });
  });

  test("reports an em dash at its file and line", () => {
    tempRepo((directory) => {
      const original = readFileSync(new URL("docs/numbers.md", root), "utf8");
      const corrupted = editLine(original, 47, (line) =>
        line.replace("unchanged. Customer", "unchanged \u2014 Customer"),
      );
      const destination = copyDoc(directory, "docs/numbers.md", corrupted);
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "docs/numbers.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, { file: "docs/numbers.md", line: 47, rule: "em-dash", severity: "error" });
      assert.equal(report.findings.length, 1);
      assert.equal(readFileSync(destination, "utf8"), corrupted);
    });
  });

  test("treats placeholders as warnings in draft mode and errors in publish mode", () => {
    tempRepo((directory) => {
      copyDoc(directory, "docs/release/judge-guide.md");
      const draft = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/judge-guide.md",
        "--draft",
      ]);
      assert.equal(draft.status, 0);
      assert.ok(draft.report.findings.length > 0);
      assert.equal(
        draft.report.findings.every((finding) => finding.severity === "warning"),
        true,
      );
      const placeholder = findFinding(draft.report, {
        file: "docs/release/judge-guide.md",
        line: 15,
        rule: "placeholder",
        severity: "warning",
      });
      assert.ok(placeholder.message.includes("[TIME AFTER INSTALL TEST]"));
      assert.ok(placeholder.message.includes("[VERIFY LIVE]"));
      findFinding(draft.report, {
        file: "docs/release/judge-guide.md",
        line: 11,
        rule: "placeholder",
        severity: "warning",
      });

      const publish = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/judge-guide.md",
        "--publish",
      ]);
      assert.equal(publish.status, 1);
      assert.equal(
        publish.report.findings.every((finding) => finding.severity === "error"),
        true,
      );
      findFinding(publish.report, {
        file: "docs/release/judge-guide.md",
        line: 15,
        rule: "placeholder",
        severity: "error",
      });
      findFinding(publish.report, {
        file: "docs/release/judge-guide.md",
        line: 11,
        rule: "placeholder",
        severity: "error",
      });
      findFinding(publish.report, {
        file: "docs/release/judge-guide.md",
        line: 1,
        rule: "draft-status",
        severity: "error",
      });
    });
  });

  test("clean canonical text passes both modes, and pending live markers fail only at publish", () => {
    const cleanLines = [
      "# Statement",
      "",
      "The fictional mass-v3 sample has 71 measurements, 65 in scope, 49 conforming, 8 failing and 8 indeterminate, with 16 needing review.",
      "Shipped customers B and C require review. The corrected export swaps GP-BAL01-03 and GP-BAL01-20: GP-BAL01-03 becomes 100015 mg and GP-BAL01-20 becomes 100034 mg.",
      "Customer B leaves the review list, Customer C stays, and the totals remain 49 conforming, 8 failing and 8 indeterminate.",
      "GP-26Q2 moves from 1 to 0 and GP-26Q4 goes from 7 to 8.",
      "The 14 July preview lowers review from 16 to 11, with 54 conforming, 4 failing and 7 indeterminate.",
      "Under the saved onset, one flagged result moves from GP-26Q3 into GP-26Q4. GP-BAL03-03 becomes 99964 mg and GP-BAL03-06 becomes 100055 mg.",
      "Cross-lot BAL-01 exchanges: 151 pairs, with 52 changing flagged IDs and 16 changing shipped customers.",
      "The evidence hashes are 054dcd29d3942b943cd35800f0279d401660c7f912d99b9e31b2516afb0e521f and d0ad6f47c2c4a6474efcaa93ecb956bdfb7b595d9788b5ae5560c0c88353efa8.",
    ];
    tempRepo((directory) => {
      const destination = copyDoc(directory, "notes.md", `${cleanLines.join("\n")}\n`);
      const draft = checkJson(["--root", directory, "--files", "notes.md", "--draft"]);
      assert.equal(draft.status, 0);
      assert.deepEqual(draft.report.findings, []);
      const publish = checkJson(["--root", directory, "--files", "notes.md", "--publish"]);
      assert.equal(publish.status, 0);
      assert.deepEqual(publish.report.findings, []);

      const pendingLine = cleanLines.length + 1;
      writeFileSync(destination, `${cleanLines.join("\n")}\n[VERIFY LIVE]\n`, "utf8");
      const pendingDraft = checkJson(["--root", directory, "--files", "notes.md", "--draft"]);
      assert.equal(pendingDraft.status, 0);
      findFinding(pendingDraft.report, {
        file: "notes.md",
        line: pendingLine,
        rule: "placeholder",
        severity: "warning",
      });
      const pendingPublish = checkJson(["--root", directory, "--files", "notes.md", "--publish"]);
      assert.equal(pendingPublish.status, 1);
      findFinding(pendingPublish.report, {
        file: "notes.md",
        line: pendingLine,
        rule: "placeholder",
        severity: "error",
      });
    });
  });

  test("discovers optional devpost and demo drafts when present", () => {
    tempRepo((directory) => {
      copyDoc(directory, "devpost.md", "# Devpost draft\nA claim with an \u2014 em dash.\n");
      copyDoc(directory, "docs/demo-script.md", "# Demo script\nSecond \u2014 em dash.\n");
      const { status, report } = checkJson(["--root", directory, "--draft"]);
      assert.deepEqual(report.files, ["devpost.md", "docs/demo-script.md"]);
      assert.equal(status, 1);
      findFinding(report, { file: "devpost.md", line: 2, rule: "em-dash", severity: "error" });
      findFinding(report, {
        file: "docs/demo-script.md",
        line: 2,
        rule: "em-dash",
        severity: "error",
      });
    });
  });

  test("scans the real repository in draft mode and records findings without failing on them", () => {
    const { status, report } = checkJson(["--draft"]);
    assert.ok(status === 0 || status === 1, `unexpected checker exit ${status}`);
    assert.ok(report.files.includes("README.md"));
    assert.ok(report.files.includes("docs/release/judge-guide.md"));
    assert.ok(report.files.includes("docs/numbers.md"));
    assert.ok(report.files.includes("scripts/verify-site.md"));
    assert.equal(report.summary.findings, report.findings.length);
    assert.equal(
      report.summary.errors + report.summary.warnings,
      report.findings.length,
    );
    for (const finding of report.findings) {
      assert.ok(finding.file.length > 0);
      assert.ok(Number.isInteger(finding.line) && finding.line > 0);
      assert.ok(finding.rule.length > 0);
      assert.ok(finding.message.length > 0);
      assert.ok(finding.severity === "error" || finding.severity === "warning");
    }
  });
});
