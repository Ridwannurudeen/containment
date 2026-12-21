import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
import { reviewScope } from "../ui/src/review-scope.ts";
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

interface ReviewScopeCounts {
  measurements: number;
  lots: number;
  shippedCustomers: number;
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
  decisionSummary: { headline: string; renew: string };
  reviewScope: {
    baseline: { blanket: ReviewScopeCounts; evidenceDirected: ReviewScopeCounts };
    correctedExport: { blanket: ReviewScopeCounts; evidenceDirected: ReviewScopeCounts };
  };
  rovoEval: { questions: number };
  releaseCopy: {
    step4Preview: string;
    emptyLabHeading: string;
    emptyLabHeader: string;
    emptyLabGuidance: string;
  };
  sources: Record<string, string[]>;
  scan: { include: string[]; exclude: string[]; optional: string[]; otherCases: string[] };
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
    // Values, not only ids: the facts, the numbers.md CSV and the sample constants agree.
    assert.deepEqual(canonical.correctedMg, Object.fromEntries(MASS_V3_CORRECTIONS));
    assert.deepEqual(Object.fromEntries(parsed.map((row) => [row.id, row.value])), canonical.correctedMg);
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
    assert.deepEqual(amendment.correctedMg, Object.fromEntries(MASS_V3_ONSET_CORRECTIONS));
    assert.deepEqual(Object.fromEntries(parsed.map((row) => [row.id, row.value])), amendment.correctedMg);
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

  test("decision summary, review scope and Rovo evaluation facts match the merged source", () => {
    const deltaSource = readRepo("forge/ui/src/DecisionDelta.tsx");
    const deltaTest = readRepo("forge/ui/test/decision-delta.test.tsx");
    assert.ok(deltaSource.includes("approval no longer covers the corrected evidence"));
    assert.ok(deltaSource.includes("still for older evidence: renew the hold and approval before release"));
    assert.ok(deltaTest.includes(JSON.stringify(facts.decisionSummary.headline)));
    assert.ok(facts.decisionSummary.renew.includes("renew the hold and approval before release"));

    const counts = (value: ReviewScopeCounts): ReviewScopeCounts => ({
      measurements: value.measurements,
      lots: value.lots,
      shippedCustomers: value.shippedCustomers,
    });
    assert.deepEqual(facts.reviewScope, {
      baseline: {
        blanket: counts(reviewScope(baseline).blanket),
        evidenceDirected: counts(reviewScope(baseline).evidenceDirected),
      },
      correctedExport: {
        blanket: counts(reviewScope(corrected).blanket),
        evidenceDirected: counts(reviewScope(corrected).evidenceDirected),
      },
    });
    assert.deepEqual(facts.reviewScope.baseline.blanket, { measurements: 65, lots: 4, shippedCustomers: 3 });
    assert.deepEqual(facts.reviewScope.baseline.evidenceDirected, { measurements: 16, lots: 3, shippedCustomers: 2 });
    assert.deepEqual(facts.reviewScope.correctedExport.evidenceDirected, { measurements: 16, lots: 2, shippedCustomers: 1 });

    const evalSource = readRepo("forge/test/rovo-eval.test.ts");
    const start = evalSource.indexOf("const QUESTIONS: JudgeQuestion[] = [");
    const end = evalSource.indexOf("\n];\n", start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const count = evalSource.slice(start, end).match(/\bid: "Q\d{2}"/g)?.length ?? 0;
    assert.equal(facts.rovoEval.questions, count);
    assert.equal(facts.rovoEval.questions, 34);
  });

  test("release copy matches the merged source and every synced judge document", () => {
    const copy = facts.releaseCopy;
    assert.equal(
      copy.step4Preview,
      "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.",
    );
    const amendSource = readRepo("forge/ui/src/Amendment.tsx");
    assert.ok(amendSource.includes("function unchangedTotals"));
    assert.ok(amendSource.includes("? `Verdict totals are unchanged: ${counts}; ${review.proposed}"));
    assert.ok(amendSource.includes("rises from ${row.saved} to ${row.proposed}."));
    assert.ok(readRepo("forge/ui/test/amend.test.tsx").includes(JSON.stringify(copy.step4Preview)));

    const labSource = readRepo("forge/ui/src/Lab.tsx");
    assert.ok(labSource.includes(JSON.stringify(copy.emptyLabGuidance)));
    assert.ok(labSource.includes(`<h2>${copy.emptyLabHeading}</h2>`));
    assert.ok(readRepo("forge/ui/src/App.tsx").includes(JSON.stringify(copy.emptyLabHeader)));
    assert.ok(readRepo("forge/ui/test/case-import.test.tsx").includes(JSON.stringify(copy.emptyLabGuidance)));

    for (const file of [
      "docs/release/judge-guide.md",
      "docs/release/judge-guide-final.md",
      "docs/release/demo-script.md",
      "docs/release/shot-list.md",
      "docs/release/devpost-draft.md",
    ]) {
      assert.ok(readRepo(file).includes(copy.step4Preview), `${file} quotes the built step-4 sentence`);
    }
    for (const file of ["docs/release/judge-guide.md", "docs/release/judge-guide-final.md"]) {
      const text = readRepo(file);
      assert.ok(text.includes(copy.emptyLabHeading), `${file} names the empty Lab message`);
      assert.ok(text.includes(`\`${copy.emptyLabGuidance}\``), `${file} quotes the empty Lab guidance verbatim in backticks`);
      assert.ok(text.includes("open **Import case** on the Lab page"), `${file} points Import case at the Lab page`);
      assert.ok(text.includes('has no status named "Done"'), `${file} names the missing release status message`);
      assert.ok(text.includes("Statuses in this workflow (Done-category first):"), `${file} names the status-list lead`);
      assert.ok(text.includes(copy.step4Preview), `${file} quotes the step-4 sentence`);
    }
  });

  test("the README carries the complete structure and canonical truths and the proposal records its application", () => {
    const file = "README.md";
    const text = readRepo(file);
    const lines = text.split(/\r?\n/);
    assert.equal(lines[0], "# Containment");
    assert.ok(text.startsWith("# Containment\n"), "the README carries the Containment title");
    assert.equal(text.includes("````markdown"), false, "the applied README carries no proposal fence");
    for (const heading of [
      "# Containment",
      "## The problem: a corrected calibration after a lot was approved",
      "## How it works",
      "## Judge quickstart",
      "## Evidence",
      "## Permissions and scopes",
      "## Privacy, terms and support",
      "## Repository layout",
      "## Verify a checkout",
      "## Pending live proof",
      "## License",
    ]) {
      const found = heading === "# Containment"
        ? text.startsWith(`${heading}\n`)
        : text.includes(`\n${heading}\n`);
      assert.ok(found, `the README carries heading: ${heading}`);
    }
    for (const truth of [
      "302 of 302 runs completed",
      "305 sequences",
      "2,627 tests in 28 suites",
      "`docs/release/judge-guide-final.md`",
      "pending live proof",
    ]) {
      assert.ok(text.includes(truth), `the README carries: ${truth}`);
    }
    const staticCount =
      "Counted on 20 December 2026 at commit `0cb23f1`, the static `test()` and `it()` call count under `forge/test` and `forge/ui/test` is 1,748 across the 79 default files (1,244 backend plus 504 UI calls); the separate lifecycle file adds one call, 1,749 across 80 files.";
    assert.ok(text.includes(staticCount), "the README pins the static test call count to commit 0cb23f1");
    const corrected = facts.scenarios.correctedExport;
    assert.deepEqual(corrected.customersLeavingReview, ["B"]);
    assert.deepEqual(corrected.shippedCustomers, ["C"]);
    assert.ok(
      text.includes(
        `Fictional Customer ${corrected.customersLeavingReview[0]} leaves the review list, and Fictional Customer ${corrected.shippedCustomers[0]} stays in review.`,
      ),
      "the README states the corrected customer consequence from the facts file",
    );
    const lotChange = facts.amendments.canonical.reviewByLotChange ?? {};
    assert.deepEqual(lotChange["GP-26Q2"], { from: 1, to: 0 });
    assert.deepEqual(lotChange["GP-26Q4"], { from: 7, to: 8 });
    assert.ok(
      text.includes(
        `Lot GP-26Q2 goes from ${lotChange["GP-26Q2"].from} to ${lotChange["GP-26Q2"].to} results requiring review, and held lot GP-26Q4 goes from ${lotChange["GP-26Q4"].from} to ${lotChange["GP-26Q4"].to}.`,
      ),
      "the README states the corrected lot consequences from the facts file",
    );
    assert.ok(
      text.includes("Open **Look-back** on the failed Calibration for the report:"),
      "the README directs readers to Look-back on the failed calibration",
    );
    assert.equal(text.includes("Only the failed Calibration has a Look-back panel"), false, "the README carries no Look-back panel exclusivity claim");
    assert.equal(text.includes("](scripts/verify-site.md)"), false, "the README does not point at the retired site guide");
    assert.equal(text.includes("stop the shipment"), false, "the README uses the block the release wording");
    assert.equal(text.includes("who must be told"), false, "the README does not claim mandatory contact");
    assert.equal(/[\u2013\u2014]/.test(text), false, "the README has no em or en dashes");
    const checked = checkJson(["--files", file, "--draft"]);
    assert.equal(checked.status, 0);
    assert.deepEqual(
      checked.report.findings.filter((finding) => finding.severity === "error"),
      [],
    );
    const proposal = readRepo("docs/release/readme-proposed-changes.md");
    assert.equal(proposal.split(/\r?\n/)[0], "# Applied README");
    assert.match(proposal, /README\.md` at commit `[0-9a-f]{7,40}`/, "the proposal records where the README was applied");
    assert.equal(proposal.includes("````"), false, "the proposal no longer duplicates the README block");
    assert.equal(proposal.includes("## How it works"), false, "the proposal no longer repeats README sections");
  });

  test("every ledger citation names a symbol inside its cited range", () => {
    const ledger = readRepo("docs/release/claims-ledger.md");
    assert.equal(
      /<!-- repin-review:start/.test(ledger),
      false,
      "the ledger records pins needing review; hand-check them, then run node scripts/repin-ledger.mjs",
    );
    const pins = JSON.parse(readRepo("docs/release/claims-ledger.pins.json")) as {
      pin: string;
      hashes: Record<string, string>;
    };
    const pinHeader = /^Pins verified at commit `([0-9a-f]{7,40})`\.$/m.exec(ledger);
    assert.ok(pinHeader, "the ledger carries its pin header");
    assert.equal(pins.pin, pinHeader[1], "the pin hash file matches the ledger header");
    const seenPins = new Set<string>();
    const repoRoot = path.resolve(fileURLToPath(root));
    const citation = /([-A-Za-z0-9_./\\:]+\.(?:ts|tsx|mjs|js|json|md|yml|html|log|txt)):(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*)/;
    const named = /^(.+?), ([-A-Za-z0-9_./\\:]+\.(?:ts|tsx|mjs|js|json|md|yml|html|log|txt)):(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*)$/;
    const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const symbol = (name: string) => new RegExp(`(?<![A-Za-z0-9_])${escape(name)}(?![A-Za-z0-9_])`);
    let count = 0;
    const assertRepoPath = (where: string, token: string, citedPath: string) => {
      assert.equal(
        /^(?:[A-Za-z]:)?[\\/]/.test(citedPath),
        false,
        `${where} must reject an absolute path: ${token}`,
      );
      assert.equal(
        citedPath.split(/[\\/]/).includes(".."),
        false,
        `${where} must reject a parent path outside the repository: ${token}`,
      );
      assert.equal(
        /^(?:codex-runs|research)(?:[\\/]|$)/.test(citedPath),
        false,
        `${where} must stay inside the repository: ${token}`,
      );
      const resolvedPath = path.resolve(repoRoot, citedPath);
      assert.ok(
        resolvedPath.startsWith(repoRoot + path.sep),
        `${where} must resolve inside the repository root: ${token}`,
      );
    };
    for (const [index, line] of ledger.split(/\r?\n/).entries()) {
      for (const span of line.matchAll(/`([^`\n]+)`/g)) {
        const token = span[1];
        const found = citation.exec(token);
        if (!found) {
          const barePathLike =
            !/\s/.test(token) &&
            (/^(?:\.\.[\\/]|[A-Za-z]:[\\/]|(?:codex-runs|research)[\\/])/.test(token) ||
              /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(token) ||
              (/[\\/]/.test(token) && /\.[A-Za-z0-9]{1,6}$/.test(token)));
          if (barePathLike) {
            assertRepoPath(`ledger line ${index + 1} bare path`, token, token);
          }
          continue;
        }
        const parsed = named.exec(token);
        assert.ok(
          parsed,
          `ledger line ${index + 1} citation must carry a name before the file and line: ${token}`,
        );
        const [, name, citedPath, ranges] = parsed;
        assert.ok(name.trim().length > 0, `ledger line ${index + 1} citation has an empty name: ${token}`);
        assertRepoPath(`ledger line ${index + 1} citation`, token, citedPath);
        count += 1;
        const content = readRepo(citedPath);
        const symbolPattern = symbol(name);
        assert.ok(
          symbolPattern.test(content),
          `ledger line ${index + 1} names ${JSON.stringify(name)}, missing from ${citedPath}`,
        );
        const fileLines = content.split(/\r?\n/);
        for (const part of ranges.split(",")) {
          const [first, last] = part.trim().split("-").map(Number);
          assert.ok(first >= 1 && (last ?? first) <= fileLines.length, `ledger line ${index + 1} cites a line inside ${citedPath}: ${part}`);
        }
        const nameLines = fileLines.flatMap((text, at) => (symbolPattern.test(text) ? [at + 1] : []));
        const cited = ranges.split(",").flatMap((part) => {
          const [first, last] = part.trim().split("-").map(Number);
          return Array.from({ length: (last ?? first) - first + 1 }, (_, offset) => first + offset);
        });
        assert.ok(
          cited.some((at) => nameLines.includes(at)),
          `ledger line ${index + 1} cites ${JSON.stringify(name)} inside ${citedPath}:${ranges}; commit, then run node scripts/repin-ledger.mjs`,
        );
        const canonicalRanges = ranges.split(",").map((part) => part.trim()).join(",");
        const pinKey = `${name}|${citedPath}|${canonicalRanges}`;
        const pinnedText = ranges
          .split(",")
          .map((part) => {
            const [first, last] = part.trim().split("-").map(Number);
            return fileLines.slice(first - 1, last ?? first).join("\n");
          })
          .join("\u0000");
        const digest = createHash("sha256").update(pinnedText).digest("hex");
        seenPins.add(pinKey);
        assert.equal(
          pins.hashes[pinKey],
          digest,
          `ledger line ${index + 1} pinned text drifted for ${JSON.stringify(name)} at ${citedPath}:${ranges}; commit, then run node scripts/repin-ledger.mjs`,
        );
      }
    }
    assert.ok(count > 500, `the ledger carries numbered citations (${count})`);
    assert.deepEqual(
      [...seenPins].sort(),
      Object.keys(pins.hashes).sort(),
      "the pin hash file lists exactly the ledger citations",
    );
    for (const file of [
      "docs/release/readme-proposed-changes.md",
      "docs/release/demo-script.md",
      "docs/release/claims-ledger.md",
    ]) {
      const text = readRepo(file);
      for (const [pattern, label] of [
        [/[A-Za-z]:[\\/]/, "an absolute path"],
        [/(?:^|[^A-Za-z0-9_-])\.\.[\\/](?!(?:bench-bridge|validation)(?![A-Za-z0-9_.-]))/, "a parent path outside the repository"],
        [/(?:^|[^A-Za-z0-9_-])(?:codex-runs|research)(?:[\\/]|$)/, "an out-of-repository path"],
        [/(?:^|[^A-Za-z0-9_-])~[\\/]/, "a home-relative path"],
        [/(?:^|[^A-Za-z0-9_-])[\\/](?:home|Users|tmp|var|etc)(?:[\\/]|$)/, "an absolute path"],
      ] as const) {
        const match = pattern.exec(text);
        assert.equal(
          match,
          null,
          `${file} must reject ${label}: ${match?.[0] ?? ""}`,
        );
      }
    }
  });

  test("scripts/repin-ledger.mjs re-pins a synthetic shifted file and keeps a rewritten line flagged", () => {
    tempRepo((directory) => {
      const git = (...args: string[]) => gitWithTestConfig(directory, ...args);
      mkdirSync(path.join(directory, "docs/release"), { recursive: true });
      mkdirSync(path.join(directory, "src"), { recursive: true });
      const source = path.join(directory, "src/sample.ts");
      writeFileSync(
        source,
        [
          'export const header = "header";',
          'export const alpha = "alpha marker";',
          "export const one = 1;",
          'export const gamma = "gamma marker";',
          'export const beta = "beta marker";',
          "export const footer = 1;",
          "",
        ].join("\n"),
      );
      git("init", "-q");
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "base");
      const base = git("rev-parse", "--short", "HEAD");
      const ledgerPath = path.join(directory, "docs/release/claims-ledger.md");
      writeFileSync(
        ledgerPath,
        [
          "# Claims ledger",
          "",
          `Pins verified at commit \`${base}\`.`,
          "",
          "`alpha marker, src/sample.ts:2`",
          "`gamma marker, src/sample.ts:4`",
          "`beta marker, src/sample.ts:5`",
          "",
        ].join("\n"),
      );
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "ledger");
      writeFileSync(
        source,
        [
          'export const extraOne = "extra one";',
          'export const extraTwo = "extra two";',
          'export const header = "header";',
          'export const alpha = "alpha marker";',
          "export const one = 1;",
          '  export const gamma = "gamma marker";',
          'export const beta = "beta marker rewritten";',
          "export const footer = 1;",
          "",
        ].join("\n"),
      );
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "shift, re-indent and rewrite");
      const target = git("rev-parse", "--short", "HEAD");
      const script = fileURLToPath(new URL("scripts/repin-ledger.mjs", root));
      const run = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(run.status, 1, `repin-ledger must stop on an unresolved review part: ${run.stdout}${run.stderr}`);
      assert.match(
        run.stdout,
        /REVIEW src\/sample\.ts:5 "beta marker"/,
        "the rewritten line is flagged for review",
      );
      const updated = readFileSync(ledgerPath, "utf8");
      assert.ok(updated.includes(`Pins verified at commit \`${base}\`.`), "the pin header does not advance past an unresolved review part");
      assert.ok(updated.includes("`alpha marker, src/sample.ts:4`"), "the shifted line is re-pinned through the hunk");
      assert.ok(updated.includes("`gamma marker, src/sample.ts:6`"), "the re-indented line is re-pinned through the whitespace-ignoring diff");
      assert.ok(updated.includes("`beta marker, src/sample.ts:5`"), "the unresolved part keeps its old line and stays flagged");
      assert.ok(updated.includes(`<!-- repin-review:start target=${target} -->`));
      assert.ok(updated.includes('- src/sample.ts:5 "beta marker" (cited line was edited; check by hand)'), "the ledger records the review part");
      const checkPending = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(checkPending.status, 1, "the check fails while a review part remains");
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "partial re-pin");
      const finalHead = git("rev-parse", "--short", "HEAD");
      const rerun = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(rerun.status, 1, `the recorded review flag survives the next run: ${rerun.stdout}${rerun.stderr}`);
      assert.match(rerun.stdout, /REVIEW src\/sample\.ts:5 "beta marker"/);
      const afterRerun = readFileSync(ledgerPath, "utf8");
      assert.ok(afterRerun.includes(`Pins verified at commit \`${base}\`.`), "the second run still does not advance the header");
      assert.ok(afterRerun.includes("`alpha marker, src/sample.ts:4`"), "the second run does not shift the pin again");
      assert.ok(afterRerun.includes("`gamma marker, src/sample.ts:6`"), "the second run keeps the re-indented pin");
      const handFixed = afterRerun
        .replace("`beta marker, src/sample.ts:5`", "`beta marker, src/sample.ts:7`")
        .replace('- src/sample.ts:5 "beta marker" (cited line was edited; check by hand)\n', "");
      writeFileSync(ledgerPath, handFixed);
      const finish = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(finish.status, 0, `repin-ledger finalize failed: ${finish.stdout}${finish.stderr}`);
      const finalLedger = readFileSync(ledgerPath, "utf8");
      assert.ok(finalLedger.includes(`Pins verified at commit \`${finalHead}\`.`), "the pin header follows the target commit once review is clear");
      assert.equal(/<!-- repin-review:start/.test(finalLedger), false, "the review block is removed once review is clear");
      assert.ok(finalLedger.includes("`beta marker, src/sample.ts:7`"), "the hand-fixed pin stays");
      const pins = JSON.parse(readFileSync(path.join(directory, "docs/release/claims-ledger.pins.json"), "utf8")) as {
        pin: string;
        hashes: Record<string, string>;
      };
      assert.equal(pins.pin, finalHead);
      assert.equal(Object.keys(pins.hashes).length, 3);
      const check = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(check.status, 0, `repin-ledger --check failed: ${check.stdout}${check.stderr}`);
    });
  });

  test("scripts/repin-ledger.mjs refuses a dirty tree and an unfinished merge", () => {
    tempRepo((directory) => {
      const git = (...args: string[]) => gitWithTestConfig(directory, ...args);
      mkdirSync(path.join(directory, "docs/release"), { recursive: true });
      mkdirSync(path.join(directory, "src"), { recursive: true });
      const source = path.join(directory, "src/sample.ts");
      const original = [
        'export const header = "header";',
        'export const alpha = "alpha marker";',
        "",
      ].join("\n");
      writeFileSync(source, original);
      git("init", "-q");
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "base");
      const base = git("rev-parse", "--short", "HEAD");
      const ledgerPath = path.join(directory, "docs/release/claims-ledger.md");
      const ledger = [
        "# Claims ledger",
        "",
        `Pins verified at commit \`${base}\`.`,
        "",
        "`alpha marker, src/sample.ts:2`",
        "",
      ].join("\n");
      writeFileSync(ledgerPath, ledger);
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "ledger");
      const script = fileURLToPath(new URL("scripts/repin-ledger.mjs", root));
      writeFileSync(source, `${original}export const dirty = 1;\n`);
      const dirtyRun = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(dirtyRun.status, 2, "a dirty tree exits 2");
      assert.match(dirtyRun.stderr, /commit first, then run/);
      assert.equal(readFileSync(ledgerPath, "utf8"), ledger, "the ledger is not written on a dirty tree");
      writeFileSync(source, original);
      writeFileSync(path.join(directory, ".git/MERGE_HEAD"), `${git("rev-parse", "HEAD")}\n`);
      const mergeRun = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(mergeRun.status, 2, "an unfinished merge exits 2");
      assert.match(mergeRun.stderr, /merge/i);
      assert.match(mergeRun.stderr, /commit first, then run/);
      assert.equal(readFileSync(ledgerPath, "utf8"), ledger, "the ledger is not written during a merge");
      rmSync(path.join(directory, ".git/MERGE_HEAD"));
      writeFileSync(path.join(directory, "untracked.txt"), "not tracked\n");
      const cleanRun = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(cleanRun.status, 0, `an untracked file does not block the run: ${cleanRun.stdout}${cleanRun.stderr}`);
    });
  });

  test("scripts/repin-ledger.mjs --check flags drift on a range pin while the name stays inside the range", () => {
    tempRepo((directory) => {
      const git = (...args: string[]) => gitWithTestConfig(directory, ...args);
      mkdirSync(path.join(directory, "docs/release"), { recursive: true });
      mkdirSync(path.join(directory, "src"), { recursive: true });
      const source = path.join(directory, "src/sample.ts");
      const body = [
        'export const header = "header";',
        "export const pad = 0;",
        "export const gap = 0;",
        "export async function revertRelease() {",
        "  const one = 1;",
        "  const two = 2;",
        "  const three = 3;",
        "  const four = 4;",
        "  const five = 5;",
        "  const six = 6;",
        "  const seven = 7;",
        "  const eight = 8;",
        "  const nine = 9;",
        "  return 1;",
        "}",
        "export const footer = 1;",
        "",
      ];
      writeFileSync(source, body.join("\n"));
      git("init", "-q");
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "base");
      const base = git("rev-parse", "--short", "HEAD");
      const ledgerPath = path.join(directory, "docs/release/claims-ledger.md");
      writeFileSync(
        ledgerPath,
        [
          "# Claims ledger",
          "",
          `Pins verified at commit \`${base}\`.`,
          "",
          "`revertRelease, src/sample.ts:4-14`",
          "",
        ].join("\n"),
      );
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "ledger");
      const script = fileURLToPath(new URL("scripts/repin-ledger.mjs", root));
      const seed = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(seed.status, 0, `seeding the pin hashes failed: ${seed.stdout}${seed.stderr}`);
      const shifted = [
        ...body.slice(0, 3),
        ...Array.from({ length: 10 }, (_, index) => `  // shift probe ${index}`),
        ...body.slice(3),
      ];
      writeFileSync(source, shifted.join("\n"));
      const shiftedLines = readFileSync(source, "utf8").split(/\r?\n/);
      const nameLine = shiftedLines.findIndex((line) => line.includes("function revertRelease")) + 1;
      assert.equal(nameLine, 14, "the function name is still inside the cited range 4-14");
      const check = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(check.status, 1, `a range pin whose text drifted must fail the check: ${check.stdout}${check.stderr}`);
      assert.match(check.stdout, /revertRelease/);
      assert.match(check.stdout, /drift|pinned text/i);
      assert.match(check.stdout, /run node scripts\/repin-ledger\.mjs/);
    });
  });

  test("scripts/repin-ledger.mjs keeps a hand-added citation written at HEAD line numbers", () => {
    tempRepo((directory) => {
      const git = (...args: string[]) => gitWithTestConfig(directory, ...args);
      mkdirSync(path.join(directory, "docs/release"), { recursive: true });
      mkdirSync(path.join(directory, "src"), { recursive: true });
      const source = path.join(directory, "src/sample.ts");
      const body = [
        'export const header = "header";',
        "export function beacon() {",
        ...Array.from({ length: 27 }, (_, index) => `  const pad${index} = ${index};`),
        "  return beacon;",
        "}",
      ];
      writeFileSync(source, `${body.join("\n")}\n`);
      git("init", "-q");
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "base source");
      const base = git("rev-parse", "--short", "HEAD");
      const ledgerPath = path.join(directory, "docs/release/claims-ledger.md");
      writeFileSync(
        ledgerPath,
        [
          "# Claims ledger",
          "",
          `Pins verified at commit \`${base}\`.`,
          "",
          "`header, src/sample.ts:1`",
          "",
        ].join("\n"),
      );
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "ledger");
      const script = fileURLToPath(new URL("scripts/repin-ledger.mjs", root));
      const seed = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(seed.status, 0, `seeding the pin hashes failed: ${seed.stdout}${seed.stderr}`);
      git("add", "-A");
      git("commit", "-q", "-m", "seed pins");
      const shifted = [
        body[0],
        ...Array.from({ length: 5 }, (_, index) => `// shift probe ${index}`),
        ...body.slice(1),
      ];
      writeFileSync(source, `${shifted.join("\n")}\n`);
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "insert lines above the cited range");
      const withHandAdded = readFileSync(ledgerPath, "utf8").replace(
        "`header, src/sample.ts:1`",
        "`header, src/sample.ts:1`\n`beacon, src/sample.ts:7-35`",
      );
      writeFileSync(ledgerPath, withHandAdded);
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "hand-add a citation at HEAD line numbers");
      const target = git("rev-parse", "--short", "HEAD");
      const run = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(run.status, 0, `repin-ledger failed: ${run.stdout}${run.stderr}`);
      assert.match(run.stdout, /0 shifted/);
      assert.match(run.stdout, /0 review/);
      const updated = readFileSync(ledgerPath, "utf8");
      assert.ok(updated.includes("`beacon, src/sample.ts:7-35`"), "the hand-added citation keeps its HEAD line numbers");
      assert.equal(updated.includes("12-40"), false, "the hand-added citation is not diff-mapped a second time");
      assert.ok(updated.includes(`Pins verified at commit \`${target}\`.`), "the header advances because the pins changed");
      const check = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(check.status, 0, `repin-ledger --check failed: ${check.stdout}${check.stderr}`);
    });
  });

  test("scripts/repin-ledger.mjs keeps queueReleaseGuard pinned when a review block is deleted whole", () => {
    tempRepo((directory) => {
      const git = (...args: string[]) => gitWithTestConfig(directory, ...args);
      mkdirSync(path.join(directory, "docs/release"), { recursive: true });
      mkdirSync(path.join(directory, "src"), { recursive: true });
      const source = path.join(directory, "src/sample.ts");
      const body = [
        'export const header = "header";',
        "// pad 1",
        "// pad 2",
        "// pad 3",
        "export async function queueReleaseGuard() {",
        "  const first = 1;",
        "  const second = 2;",
        "  const third = 3;",
        "  const fourth = 4;",
        "  const fifth = 5;",
        "  const sixth = 6;",
        "  const seventh = 7;",
        "  const eighth = 8;",
        "  const ninth = 9;",
        "  return queueReleaseGuard;",
        "}",
        'export const loose = "loose marker";',
        "export const footer = 1;",
      ];
      writeFileSync(source, body.join("\n"));
      git("init", "-q");
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "base source");
      const base = git("rev-parse", "--short", "HEAD");
      const ledgerPath = path.join(directory, "docs/release/claims-ledger.md");
      writeFileSync(
        ledgerPath,
        [
          "# Claims ledger",
          "",
          `Pins verified at commit \`${base}\`.`,
          "",
          "`queueReleaseGuard, src/sample.ts:5-15`",
          "`loose marker, src/sample.ts:17`",
          "",
        ].join("\n"),
      );
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "ledger");
      const script = fileURLToPath(new URL("scripts/repin-ledger.mjs", root));
      const seed = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(seed.status, 0, `seeding the pin hashes failed: ${seed.stdout}${seed.stderr}`);
      git("add", "-A");
      git("commit", "-q", "-m", "seed pins");
      const changed = body.map((line, index) =>
        index === 16 ? 'export const loose = "loose marker rewritten";' : line,
      );
      const shifted = [
        changed[0],
        ...Array.from({ length: 5 }, (_, index) => `// shift probe ${index}`),
        ...changed.slice(1),
      ];
      writeFileSync(source, shifted.join("\n"));
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "shift the guard and rewrite the loose line");
      const partialRun = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(partialRun.status, 1, `the rewritten line needs review: ${partialRun.stdout}${partialRun.stderr}`);
      assert.match(partialRun.stdout, /REVIEW src\/sample\.ts:17 "loose marker"/);
      const partial = readFileSync(ledgerPath, "utf8");
      assert.ok(partial.includes("`queueReleaseGuard, src/sample.ts:10-20`"), "the first run shifts the guard once");
      assert.ok(partial.includes("<!-- repin-review:start target="));
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "commit the partial re-pin");
      const fixed = partial
        .replace(/<!-- repin-review:start[\s\S]*?<!-- repin-review:end -->\r?\n?/, "")
        .replace("`loose marker, src/sample.ts:17`", "`loose marker, src/sample.ts:22`");
      writeFileSync(ledgerPath, fixed);
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "fix the loose citation and delete the whole review block");
      const target = git("rev-parse", "--short", "HEAD");
      const secondRun = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(secondRun.status, 0, `repin-ledger failed: ${secondRun.stdout}${secondRun.stderr}`);
      assert.match(secondRun.stdout, /0 shifted/);
      assert.match(secondRun.stdout, /0 review/);
      const finalLedger = readFileSync(ledgerPath, "utf8");
      assert.ok(finalLedger.includes("`queueReleaseGuard, src/sample.ts:10-20`"), "the guard is not shifted a second time");
      assert.equal(finalLedger.includes("15-25"), false, "the guard is not mis-pinned by a second diff map");
      assert.ok(finalLedger.includes("`loose marker, src/sample.ts:22`"), "the hand-fixed citation stays at its HEAD line");
      assert.ok(finalLedger.includes(`Pins verified at commit \`${target}\`.`), "the header advances to HEAD");
      const check = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(check.status, 0, `repin-ledger --check failed: ${check.stdout}${check.stderr}`);
    });
  });

  test("scripts/repin-ledger.mjs flags a changed pinned text inside a cited range for review", () => {
    tempRepo((directory) => {
      const git = (...args: string[]) => gitWithTestConfig(directory, ...args);
      mkdirSync(path.join(directory, "docs/release"), { recursive: true });
      mkdirSync(path.join(directory, "src"), { recursive: true });
      const source = path.join(directory, "src/sample.ts");
      const body = [
        'export const header = "header";',
        "export const pad = 0;",
        "export const gap = 0;",
        "export async function revertRelease() {",
        "  const one = 1;",
        "  const two = 2;",
        "  const three = 3;",
        "  const four = 4;",
        "  const five = 5;",
        "  const six = 6;",
        "  const seven = 7;",
        "  const eight = 8;",
        "  const nine = 9;",
        "  return 1;",
        "}",
        "export const footer = 1;",
        "",
      ];
      writeFileSync(source, body.join("\n"));
      git("init", "-q");
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "base source");
      const base = git("rev-parse", "--short", "HEAD");
      const ledgerPath = path.join(directory, "docs/release/claims-ledger.md");
      const pinsPath = path.join(directory, "docs/release/claims-ledger.pins.json");
      writeFileSync(
        ledgerPath,
        [
          "# Claims ledger",
          "",
          `Pins verified at commit \`${base}\`.`,
          "",
          "`revertRelease, src/sample.ts:4-14`",
          "",
        ].join("\n"),
      );
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "ledger");
      const script = fileURLToPath(new URL("scripts/repin-ledger.mjs", root));
      const seed = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(seed.status, 0, `seeding the pin hashes failed: ${seed.stdout}${seed.stderr}`);
      git("add", "-A");
      git("commit", "-q", "-m", "seed pins");
      const seededLedger = readFileSync(ledgerPath, "utf8");
      const headerBefore = /^Pins verified at commit `([0-9a-f]{7,40})`\.$/m.exec(seededLedger)?.[1];
      assert.ok(headerBefore, "the seeded ledger carries its pin header");
      const key = "revertRelease|src/sample.ts|4-14";
      const oldHash = JSON.parse(readFileSync(pinsPath, "utf8")).hashes[key] as string;
      assert.ok(oldHash, "the seeded pins carry the range hash");
      const edited = [...body];
      edited[8] = "  const five = 55;";
      writeFileSync(source, edited.join("\n"));
      git("add", "src/sample.ts");
      git("commit", "-q", "-m", "edit an interior line of the cited range");
      const driftHead = git("rev-parse", "--short", "HEAD");
      const beforeCheck = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(beforeCheck.status, 1, "the check is red after the pinned text changed");
      const run = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(run.status, 1, `repin-ledger must stop on a changed pinned text: ${run.stdout}${run.stderr}`);
      assert.match(run.stdout, /REVIEW src\/sample\.ts:4-14 "revertRelease"/);
      assert.match(run.stdout, /pinned text changed/);
      const pending = readFileSync(ledgerPath, "utf8");
      assert.ok(pending.includes(`<!-- repin-review:start target=${driftHead} -->`));
      assert.ok(pending.includes('- src/sample.ts:4-14 "revertRelease" (pinned text changed; check by hand)'));
      assert.ok(pending.includes(`Pins verified at commit \`${headerBefore}\`.`), "the header does not advance while review is pending");
      const pendingPins = JSON.parse(readFileSync(pinsPath, "utf8"));
      assert.equal(pendingPins.pin, headerBefore);
      assert.equal(pendingPins.hashes[key], oldHash, "the old hash is not silently replaced");
      const checkPending = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(checkPending.status, 1, "the check stays red while the changed text is pending review");
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "record the review block");
      const checkCommitted = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(checkCommitted.status, 1, "the committed review block keeps the check red");
      const rerun = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(rerun.status, 1);
      assert.match(rerun.stdout, /REVIEW src\/sample\.ts:4-14 "revertRelease"/);
      const resolved = readFileSync(ledgerPath, "utf8").replace(
        '- src/sample.ts:4-14 "revertRelease" (pinned text changed; check by hand)\n',
        "",
      );
      writeFileSync(ledgerPath, resolved);
      git("add", "docs/release/claims-ledger.md");
      git("commit", "-q", "-m", "resolve the changed text review");
      const finalHead = git("rev-parse", "--short", "HEAD");
      const finish = spawnSync(process.execPath, [script, "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(finish.status, 0, `repin-ledger finalize failed: ${finish.stdout}${finish.stderr}`);
      const finalLedger = readFileSync(ledgerPath, "utf8");
      assert.equal(/<!-- repin-review:start/.test(finalLedger), false, "the review block is removed once resolved");
      assert.ok(finalLedger.includes(`Pins verified at commit \`${finalHead}\`.`));
      const finalPins = JSON.parse(readFileSync(pinsPath, "utf8"));
      assert.equal(finalPins.pin, finalHead);
      const editedDigest = createHash("sha256")
        .update(edited.slice(3, 14).join("\n"))
        .digest("hex");
      assert.equal(finalPins.hashes[key], editedDigest, "the resolved hash records the edited range");
      const finalCheck = spawnSync(process.execPath, [script, "--check", "--root", directory], {
        encoding: "utf8",
      });
      assert.equal(finalCheck.status, 0, `repin-ledger --check failed: ${finalCheck.stdout}${finalCheck.stderr}`);
    });
  });

  test("the README scope table and ledger scopes match the manifest", () => {
    const manifestLines = readRepo("forge/manifest.yml").split(/\r?\n/);
    const scopesAt = manifestLines.findIndex((line) => /^  scopes:\s*$/.test(line));
    assert.notEqual(scopesAt, -1, "forge/manifest.yml declares permissions.scopes");
    const scopes: string[] = [];
    for (const line of manifestLines.slice(scopesAt + 1)) {
      const match = /^    - ([a-z0-9:-]+)\s*$/.exec(line);
      if (!match) break;
      scopes.push(match[1]);
    }
    assert.ok(scopes.length > 0, "forge/manifest.yml lists at least one scope");
    const readmeLines = readRepo("README.md").split(/\r?\n/);
    const headingAt = readmeLines.findIndex((line) => line === "### Manifest scopes");
    assert.notEqual(headingAt, -1, "the README carries the Manifest scopes table");
    const tableScopes: string[] = [];
    for (const line of readmeLines.slice(headingAt + 1)) {
      if (!line.startsWith("|")) {
        if (tableScopes.length > 0) break;
        continue;
      }
      if (line.startsWith("| ---") || line.startsWith("| Scope ")) continue;
      const firstCell = line.split("|")[1] ?? "";
      for (const scope of firstCell.matchAll(/`([^`]+)`/g)) tableScopes.push(scope[1]);
    }
    assert.deepEqual(
      [...tableScopes].sort(),
      [...scopes].sort(),
      "the README Manifest scopes table lists exactly the scopes in forge/manifest.yml",
    );
    const ledger = readRepo("docs/release/claims-ledger.md");
    const words = [
      "Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
      "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen",
      "Eighteen", "Nineteen", "Twenty",
    ];
    assert.ok(
      ledger.includes(`${words[scopes.length]} declared scopes`),
      `the ledger declares ${words[scopes.length]} scopes from forge/manifest.yml`,
    );
    const scopeRows = ledger.split(/\r?\n/).filter((line) => line.startsWith("| Scope uses:"));
    for (const scope of scopes) {
      assert.ok(
        scopeRows.some((row) => row.includes(`\`${scope}\``) || row.includes(`${scope}, forge/manifest.yml:`)),
        `the ledger scope-use rows cover ${scope}`,
      );
    }
    const readme = readRepo("README.md");
    assert.ok(
      readme.includes("Creating a fresh software space from Configure on the judged build."),
      "the README lists fresh space creation under pending live proof",
    );
  });

  test("the README and ledger qualify release protection without absolute wording", () => {
    const files = [
      "README.md",
      "docs/release/claims-ledger.md",
    ];
    const consequence = /\b(release[ds]?|releasing|done|refus(?:e|ed|es|al|ing))\b/i;
    for (const file of files) {
      for (const [index, line] of readRepo(file).split(/\r?\n/).entries()) {
        const prose = line
          .replace(/`[^`]*`/g, " ")
          .replace(/\btests? "[^"]*"/g, " ");
        for (const match of prose.matchAll(/\b(never|unconditional(?:ly)?)\b/gi)) {
          const at = match.index ?? 0;
          const window = prose.slice(Math.max(0, at - 90), at + match[0].length + 90);
          assert.equal(
            consequence.test(window),
            false,
            `${file}:${index + 1} pairs "${match[0]}" with release, Done or refuse wording: ${line.trim().slice(0, 140)}`,
          );
        }
      }
    }
    const readme = readRepo("README.md");
    const ledger = readRepo("docs/release/claims-ledger.md");
    assert.ok(
      readme.includes("in that window a concurrent correction can still let the lot enter Done."),
      "the README keeps the qualified window sentence in the release gate description",
    );
    assert.ok(
      readme.includes("a correction saved while a transition is in progress can still let the lot enter Done"),
      "the README keeps the qualified window sentence in the problem section",
    );
    assert.ok(
      ledger.includes("can still let the lot enter Done"),
      "the ledger keeps the qualified release-protection window",
    );
  });

  test("the README census numbers are derived from the census data", () => {
    const censusText = readRepo("docs/validation/reference/swap-census.md");
    const censusLines = censusText.split(/\r?\n/);
    const summary = new Map<string, number>();
    for (const line of censusLines) {
      const cells = line.split("|").map((cell) => cell.trim());
      if (cells.length === 4 && /^\d+$/.test(cells[2])) {
        summary.set(cells[1], Number(cells[2]));
      }
    }
    const headerAt = censusLines.findIndex((line) => line.startsWith("| Exchange |"));
    assert.notEqual(headerAt, -1, "the census detail table has its header");
    const detailCounts = new Map<string, number>();
    let detailRows = 0;
    for (const line of censusLines.slice(headerAt + 2)) {
      if (!line.startsWith("|")) break;
      const cells = line.split("|").map((cell) => cell.trim());
      const consequence = cells[cells.length - 2];
      detailCounts.set(consequence, (detailCounts.get(consequence) ?? 0) + 1);
      detailRows += 1;
    }
    const labels = {
      sameIndividual: "Same individual verdicts",
      sameFlagged: "Same flagged IDs, different verdicts",
      differentFlagged: "Different flagged IDs, same customers",
      differentShipped: "Different shipped customers",
    } as const;
    for (const label of Object.values(labels)) {
      const count = summary.get(label);
      assert.equal(typeof count, "number", `census summary has ${label}`);
      assert.equal(detailCounts.get(label), count, `census detail rows match ${label}`);
    }
    const total = summary.get("Total");
    assert.equal(typeof total, "number", "census summary has Total");
    assert.equal(detailRows, total, "census detail row count matches the total");
    const sameIndividual = summary.get(labels.sameIndividual)!;
    const sameFlagged = summary.get(labels.sameFlagged)!;
    const differentFlagged = summary.get(labels.differentFlagged)!;
    const differentShipped = summary.get(labels.differentShipped)!;
    const flagged = differentFlagged + differentShipped;
    assert.equal(sameIndividual + sameFlagged + differentFlagged + differentShipped, total);
    const ones = [
      "Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
      "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
      "Seventeen", "Eighteen", "Nineteen",
    ];
    const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
    const spelled = (value: number): string =>
      value < 20
        ? ones[value]
        : `${tens[Math.floor(value / 10)]}${value % 10 ? `-${ones[value % 10].toLowerCase()}` : ""}`;
    const readme = readRepo("README.md");
    const ledger = readRepo("docs/release/claims-ledger.md");
    assert.ok(readme.includes(`${total} eligible cross-lot exchanges`), "README 151 comes from the census total");
    for (const [label, count] of [
      [labels.sameIndividual, sameIndividual],
      [labels.sameFlagged, sameFlagged],
      [labels.differentFlagged, differentFlagged],
      [labels.differentShipped, differentShipped],
      ["Total", total],
    ] as const) {
      assert.ok(readme.includes(`| ${label} | ${count} |`), `README census row matches ${label}`);
    }
    const shippedSentence = `${spelled(differentShipped)} change which shipped customers need review.`;
    const censusSentence = [
      `${sameIndividual} exchanges keep the same individual verdicts.`,
      `${sameFlagged} keep the same flagged IDs with different verdicts.`,
      `${differentFlagged} change which flagged IDs require review while shipped customers stay the same.`,
      shippedSentence,
      `In total, ${flagged} exchanges (${differentFlagged} + ${differentShipped}) change which measurements require review, and all ${total} keep the totals of 49 / 8 / 8.`,
    ].join(" ");
    assert.ok(readme.includes(censusSentence), "the README census sentence matches the census data");
    assert.ok(ledger.includes(shippedSentence), "the ledger uses the exact census sentence");
  });

  test("judge-guide-final is marker-free and its owner checklist maps every dropped marker to a checklist row", () => {
    const final = readRepo("docs/release/judge-guide-final.md");
    assert.equal(final.includes("["), false, "the judge copy has no bracket markers");
    assert.equal(final.includes("]"), false, "the judge copy has no bracket markers");
    assert.equal(final.includes("Markers dropped"), false, "the judge copy carries no owner table");
    assert.equal(final.includes("developer console"), false, "the judge copy carries no owner-only rename note");
    assert.equal(final.includes("path below"), false, "the judge copy has no same-line path pointer");
    const published = checkJson(["--files", "docs/release/judge-guide-final.md", "--publish"]);
    assert.equal(published.status, 0);
    assert.deepEqual(published.report.findings, []);

    const checklist = readRepo("docs/release/checklist.md");
    const numbered = new Set([...checklist.matchAll(/^(\d+)\. \[ \]/gm)].map((match) => Number(match[1])));
    const ownerChecklist = readRepo("docs/release/judge-guide-final-owner-checklist.md");
    assert.ok(
      ownerChecklist.startsWith("# Owner checklist (not for judges)\n"),
      "the owner checklist carries its heading",
    );
    const sectionAt = ownerChecklist.indexOf("## Markers dropped from the working copy");
    assert.notEqual(sectionAt, -1);
    const rows = ownerChecklist
      .slice(sectionAt)
      .split("\n")
      .filter((line) => /^\| .+\| \d/.test(line) && !line.startsWith("| ---"));
    assert.ok(rows.length >= 8, "the dropped-marker table lists each marker");
    const rowsNamingVerifyLive = rows.filter((row) => row.includes("VERIFY LIVE")).length;
    for (const row of rows) {
      const cells = row.split("|").map((cell) => cell.trim());
      const numbers = cells[3]?.match(/\d+/g)?.map(Number) ?? [];
      assert.ok(numbers.length > 0, `dropped-marker row has a checklist row: ${row}`);
      for (const number of numbers) assert.ok(numbered.has(number), `checklist row ${number} exists`);
    }

    const guide = readRepo("docs/release/judge-guide.md");
    const appendixAt = guide.indexOf("## Appendix: detailed walkthrough (unchanged)");
    assert.notEqual(appendixAt, -1);
    const head = guide.slice(0, appendixAt);
    const markerLines = head.split("\n").filter((line) => line.includes("[VERIFY LIVE"));
    assert.equal(rowsNamingVerifyLive, markerLines.length, "every VERIFY LIVE marker in the working copy is listed");
    for (const line of markerLines) {
      const markers = [...line.matchAll(/checklist row (\d+)/g)].map((match) => Number(match[1]));
      assert.ok(markers.length > 0, `marker line carries a checklist row: ${line.slice(0, 80)}`);
      for (const marker of markers) assert.ok(numbered.has(marker), `checklist row ${marker} exists`);
    }
  });

  test("judge docs quote the exact unconfirmed and recovery messages from the source", () => {
    const final = readRepo("docs/release/judge-guide-final.md");
    const owner = readRepo("docs/release/judge-guide-final-owner-checklist.md");
    const draft = readRepo("docs/release/devpost-draft.md");
    const app = readRepo("forge/ui/src/App.tsx");
    const admin = readRepo("forge/static/admin.ts");
    const source = `${app}\n${readRepo("forge/ui/src/platform-reply.ts")}\n${admin}`;
    const unconfirmed = "Forge did not confirm this action. Refresh to see whether it finished before trying again.";
    const measurement = "Measurement save could not be confirmed. Check the current lab before importing again.";
    const readBackLookBack = "The change was saved, but the refreshed look-back could not be read. Refresh before relying on this lot.";
    const readBackLot = "The change was saved, but the refreshed lot could not be read. Refresh before relying on this lot.";
    const holdAgain = "Refresh to check the lot. Try Hold again if needed.";
    const refreshBefore = "Refresh to check the lot before trying again.";
    const refreshThisLot = "Refresh this lot before trying again.";
    const savedLookBack = "Saved. The Look-back tab shows the updated evidence.";
    const savedLot = "Saved. The refreshed lot shows the current state of this source.";
    const evidenceChanged = "The evidence changed. Review the refreshed lot.";
    const holdRecorded = "Hold recorded for this source. Release needs second-person approval.";
    const approvalRecorded = "Second-person approval recorded for this source. Release needs current approval of every outstanding cause.";
    const drafted = "Customer notice drafted for human review and sending.";
    const withdrawn = "Customer notice withdrawn. The Jira draft and its edits are preserved.";
    const messages = [
      unconfirmed,
      measurement,
      "Measurements saved, still reconciling. Refresh to see the current lab evidence.",
      "The current lab contains the imported readings.",
      "The current readings differ from the import. Check again or use the current readings.",
      "The refreshed lab has not caught up or the original readings were restored. Check again or use the current readings.",
      "Measurements were saved. The refreshed lab now contains different readings. Review the current evidence.",
      "The current readings differ from the import. Review the current evidence before making another edit.",
      readBackLookBack,
      readBackLot,
      holdAgain,
      refreshBefore,
      refreshThisLot,
      savedLookBack,
      savedLot,
      evidenceChanged,
      holdRecorded,
      approvalRecorded,
      drafted,
      withdrawn,
      "Stale hold cleared. Another cause still holds this lot.",
      "Stale hold cleared. No hold remains on this lot.",
      "The onset proposal could not be confirmed. Review the current onset before continuing.",
    ];
    for (const message of messages) {
      assert.ok(source.includes(message), `source still carries the message: ${message}`);
      assert.ok(final.includes(`\`${message}\``), `judge-guide-final quotes the message in backticks: ${message}`);
    }
    const savedCorrection = "Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.";
    assert.ok(app.includes("`Saved. ${delta} Return to the failed calibration to review the correction.`"));
    assert.ok(readRepo("forge/ui/test/components.test.tsx").includes(JSON.stringify(savedCorrection)));
    assert.ok(final.includes(`\`${savedCorrection}\``), "judge-guide-final quotes the saved correction status");
    assert.ok(owner.includes(`\`${savedCorrection}\``), "owner checklist quotes the saved correction status");
    assert.equal(draft.includes(savedCorrection), false, "devpost draft keeps the saved correction status out of the narrative");
    const recoveryPointer = "Exact confirmation messages, automatic rereads and retry rules are documented in the judge guide, under \"If something goes wrong\" and \"Save confirmations and recovery\" in [judge-guide-final.md](judge-guide-final.md), together with [the troubleshooting table](judge-guide.md).";
    assert.ok(draft.includes(recoveryPointer), "devpost draft links to the recovery wording in judge-guide-final.md and judge-guide.md");
    assert.ok(final.includes("## If something goes wrong"), "judge-guide-final carries the troubleshooting section the devpost links to");
    assert.ok(final.includes("### Save confirmations and recovery"), "judge-guide-final carries the Save confirmations and recovery section the devpost links to");
    for (const message of [
      unconfirmed,
      readBackLookBack,
      readBackLot,
      holdAgain,
      refreshBefore,
      refreshThisLot,
      savedLookBack,
      savedLot,
      evidenceChanged,
      holdRecorded,
      approvalRecorded,
    ]) {
      assert.ok(owner.includes(`\`${message}\``), `owner checklist quotes the message in backticks: ${message}`);
    }
    for (const message of [
      unconfirmed,
      measurement,
      readBackLookBack,
      readBackLot,
      holdAgain,
      refreshBefore,
      refreshThisLot,
      savedLookBack,
      savedLot,
      evidenceChanged,
      holdRecorded,
      approvalRecorded,
      drafted,
    ]) {
      assert.equal(draft.includes(`\`${message}\``), false, `devpost draft keeps recovery retry detail out of the narrative: ${message}`);
    }
    assert.ok(draft.includes(`\`${withdrawn}\``), "devpost draft still quotes the withdrawal confirmation used by the walkthrough");
    for (const [label, file] of [
      ["Refresh Look-back", app],
      ["Retry", app],
      ["Reload", admin],
      ["Check saved measurements", app],
      ["Use current readings", app],
    ] as const) {
      assert.ok(file.includes(label), `source still carries the button label: ${label}`);
      assert.ok(final.includes(`**${label}**`), `judge-guide-final names the button: ${label}`);
    }
    assert.ok(final.includes("## Save confirmations and recovery"));
    assert.ok(final.includes("unchanged or numerically equal values still read `Saved.` and keep the revision"));
    assert.ok(final.includes("confirmation follows the latest accepted authorized refresh, not the reply alone"));
    assert.ok(final.includes("confirm only when that latest refresh shows the same lot and revision"));
    assert.ok(final.includes("with **Reload**, which rereads settings without repeating the action"));
    for (const [name, text] of [["judge guide", final], ["owner checklist", owner], ["devpost draft", draft]] as const)
      assert.equal(/residual risk/i.test(text), false, `${name} carries no residual-risk note`);
  });

  test("judge guide routes the lot, correction preview, prerequisites and challenges to source labels", () => {
    const final = readRepo("docs/release/judge-guide-final.md");
    const owner = readRepo("docs/release/judge-guide-final-owner-checklist.md");
    const recording = readRepo("docs/release/recording-sequence.md");
    const demo = readRepo("docs/release/demo-script.md");
    const shots = readRepo("docs/release/shot-list.md");
    const readme = readRepo("README.md");
    const manifest = readRepo("forge/manifest.yml");
    const panel = readRepo("forge/ui/src/Panel.tsx");
    const index = readRepo("forge/static/index.html");
    const admin = readRepo("forge/static/admin.ts");
    const amendment = readRepo("forge/ui/src/Amendment.tsx");
    const caseImport = readRepo("forge/ui/src/CaseImport.tsx");
    const correctionNotice = "Preview only: fictional sample data computed in memory. The correction is applied in memory only; nothing is saved, held or released in Jira.";
    const noConsequence = "No consequence: the totals, lot counts and shipped customers needing review are unchanged.";
    for (const label of [
      "**Containment** panel marked **Lot**",
      "`Lot GP-26Q4`",
      "**Open source calibration <KEY>**",
      "**Preview the correction**",
      "**Open failed calibration <KEY>**",
      "**Compare all three outcomes side by side**",
      "**Preview 03 ↔ 20**",
      "**Load pressure example**",
      "**Preview case**",
      "**Administer Jira**",
      "isolated Jira software space",
      "regular non-subtask work-item type with no additional required create fields",
      "fictional sample technician",
      "**Approve the original evidence and leave GP-26Q4 unreleased. Do not select Done yet. Return to the failed calibration and import the correction.**",
      "Publish the workflow, then rerun **Run guided setup** to record the release status IDs and verify the held sample lot.",
      correctionNotice,
      noConsequence,
      "Harbor Components (SEAL-2605-A)",
    ]) {
      assert.ok(final.includes(label), `judge-guide-final pins source wording: ${label}`);
    }
    assert.ok(owner.includes("**Preview the correction**"));
    assert.ok(owner.includes("**Containment** panel marked **Lot**"));
    assert.ok(recording.includes("**Open source calibration <KEY>**"));
    assert.ok(demo.includes("**Open source calibration <KEY>**"));
    assert.ok(shots.includes("**Open source calibration <KEY>**"));
    assert.ok(readme.includes("**Containment** panel marked **Lot**"));
    for (const text of [final, owner, recording, demo, shots, readme]) {
      assert.equal(/lot's \*\*Look-back\*\*|\*\*Look-back\*\* panel source block|own Look-back|Lot \*\*Look-back\*\*/.test(text), false);
    }
    assert.ok(manifest.includes("key: asfound-lot-context"));
    assert.ok(manifest.includes("label: Lot"));
    assert.ok(manifest.includes("value: calibration"));
    assert.ok(panel.includes("<h1>Lot {lot.lotId}</h1>"));
    assert.ok(panel.includes("Open source calibration {entry.issueKey}"));
    assert.ok(index.includes("Preview the correction"));
    assert.ok(admin.includes("Open failed calibration ${state.failure.key}"));
    assert.ok(admin.includes(correctionNotice));
    assert.ok(amendment.includes("Compare all three outcomes side by side"));
    assert.ok(amendment.includes("Preview 03 ↔ {suffix}"));
    assert.ok(amendment.includes(noConsequence));
    assert.ok(caseImport.includes("Load pressure example"));
    assert.ok(caseImport.includes("Preview case"));

    // Fix 1: manual workflow recovery, setup permissions, scroll direction, preselected sample and keyed labels.
    for (const text of [
      "Create a fresh blank team-managed software project first",
      "The person running setup needs **Administer Jira**, Browse in the selected space, access to all mapped sample items and Transition on GP-26Q4 for the chosen release transition.",
      "The picker is disabled until settings exist and already shows **Mass chain v3 (recommended)**; click **Run guided setup** directly, with no separate **Save settings** step.",
      "In **Look-back**, choose **Review containment** in the Investigation toolbar; it scrolls to **Lots and customers**.",
      "then **Withdraw draft <KEY>** on GP-26Q2 (draft key from step 5)",
      "Publish the workflow, then rerun **Run guided setup** to record the release status IDs and verify the held sample lot. Then run **Self-test**.",
    ])
      assert.ok(final.includes(text), `judge-guide-final carries Fix 1 wording: ${text}`);
    assert.equal((final.match(/pending live check/g) ?? []).length, 1, "judge-guide-final keeps one pending live check note");
    assert.equal(final.includes("choose **Review containment** > **Draft notice**"), false);
    assert.equal(final.includes("choose **Withdraw draft** on GP-26Q2"), false);
    assert.equal(final.includes("Choose **Step change**, **Post as the app** under **Summary comment**, **Mass chain v3 (recommended)** in the **Sample** picker"), false);
    // The Fix 1 wording checks are relocated to the current guide wording shared by both the final guide and the complete applied README.
    for (const text of [
      "Create a fresh blank team-managed software project first",
      "The person running setup needs **Administer Jira**, Browse in the selected space, access to all mapped sample items and Transition on GP-26Q4 for the chosen release transition.",
      "Publish the workflow, then rerun **Run guided setup** to record the release status IDs and verify the held sample lot. Then run **Self-test**.",
    ]) {
      assert.ok(final.includes(text), `judge-guide-final carries the current guide wording: ${text}`);
      assert.ok(readme.includes(text), `README carries the current guide wording: ${text}`);
    }
    // The manual setup path is troubleshooting in the guide; the recorded-ID fallback is a conditional route in the README.
    assert.ok(
      final.includes("use **Manual workflow setup** to add **Containment release gate** under validators on every transition into each configured release status"),
      "judge-guide-final carries the manual workflow setup path",
    );
    assert.ok(
      readme.includes("If the release gate is missing from a transition, a Jira administrator adds **Containment release gate** with **Manual workflow setup**."),
      "README carries the manual workflow setup path",
    );
    assert.ok(
      readme.includes("If the IDs are already recorded, run **Verify on held sample lot** instead."),
      "README carries the recorded-ID fallback condition",
    );
    assert.ok(recording.includes("click **Review containment** in the Investigation toolbar; it scrolls to **Lots and customers**"));
    const app = readRepo("forge/ui/src/App.tsx");
    assert.ok(app.includes("Review containment"), "App source carries the Review containment toolbar control");
    assert.ok(demo.includes("Choose **Review containment** in the Investigation toolbar (an in-panel link, `forge/ui/src/App.tsx`); it scrolls to **Lots and customers**"), "demo script carries the toolbar instruction without a line-number citation");
    assert.equal(/`forge\/ui\/src\/App\.tsx:\d+`/.test(demo), false, "demo script does not pin the toolbar instruction to a shifting source line number");
  });

  test("judge docs assign the recovery messages to the branches that show them", () => {
    const final = readRepo("docs/release/judge-guide-final.md");
    const owner = readRepo("docs/release/judge-guide-final-owner-checklist.md");
    const draft = readRepo("docs/release/devpost-draft.md");
    const app = readRepo("forge/ui/src/App.tsx");
    const admin = readRepo("forge/static/admin.ts");
    const platformReply = readRepo("forge/ui/src/platform-reply.ts");
    const containment = readRepo("forge/src/containment.ts");
    const components = readRepo("forge/ui/test/components.test.tsx");
    const firstLoad = readRepo("forge/ui/test/first-load.test.tsx");

    // DP-04: Configure reads use the read sentence and Retry; only unconfirmed writes offer Reload.
    assert.ok(platformReply.includes("^(?:bootstrap|projectDetails|preflightWorkflow|selfTest|storedEvidence|whatIf|onsetCandidates|preview|listCases|openCase)"));
    assert.ok(platformReply.includes("return new PlatformReplyError(read ? PLATFORM_READ_ERROR : PLATFORM_WRITE_ERROR);"));
    assert.ok(admin.includes('request("bootstrap")'));
    assert.ok(admin.includes('request("selfTest")'));
    assert.ok(admin.includes('retry.textContent = reloadOnly ? "Reload" : "Retry";'));
    assert.ok(admin.includes("(error instanceof PlatformReplyError && error.message === PLATFORM_WRITE_ERROR));"));
    assert.ok(final.includes("a rejected, missing, malformed or mismatched write reply shows the unconfirmed sentence with **Reload**, which rereads settings without repeating the action"));
    assert.ok(final.includes("a rejected, missing or malformed read such as the page load, the workflow check or **Self-test** shows `Forge did not return a reply. This can happen on the first open after install or an update.` with **Retry**."));
    assert.ok(final.includes("a rejected, missing or malformed read such as the page load, the workflow check or **Self-test** shows this sentence with **Retry**"));
    assert.equal(final.includes("On Configure, a rejected, malformed or non-matching reply shows `Forge did not confirm"), false);
    for (const removed of [
      "a rejected, missing or malformed Configure read such as the page load, the workflow check or **Self-test** shows the read sentence",
      "a rejected, missing or malformed Configure read such as the page load or **Self-test** shows `Forge did not return a reply. This can happen on the first open after install or an update.` with **Retry**",
      "On Configure, an unconfirmed write shows the write sentence with **Reload**",
    ]) {
      assert.equal(draft.includes(removed), false, `devpost draft keeps the Configure recovery wording in the judge guide: ${removed}`);
    }
    assert.ok(owner.includes("On Configure, a rejected, missing or malformed read such as the page load or **Self-test** shows `Forge did not return a reply. This can happen on the first open after install or an update.` with **Retry**; an unconfirmed write shows the write sentence with **Reload**."));

    // DP-05: only a valid pending approval reply continues; an unconfirmed write is never retried automatically.
    assert.ok(app.includes("result = await client.request(action, { ...input, revision: data.revision });"));
    assert.ok(app.includes("} while (result.pending);"));
    assert.ok(containment.includes('return phase === "complete" ? {} : { pending: true };'));
    assert.ok(components.includes('test("onset approval resumes pending stages before confirming the refreshed saved onset"'));
    assert.ok(components.includes("assert.equal(calls.length, 3);"));
    assert.equal(/writes or other actions are never retried/.test(final), false);
    assert.equal(/writes or other actions are never retried/.test(draft), false);
    assert.equal(/its own message, writes are never retried/.test(draft), false);
    assert.equal(/and a write is never repeated/.test(final), false);
    assert.equal(/the write is never repeated/.test(draft), false);
    assert.ok(final.includes("an unconfirmed write or other action is never retried automatically"));
    assert.ok(final.includes("One save continues on purpose: in the optional saved-onset exercise, a valid pending approval reply makes the panel send the same approval request again, with the same action and input, until the reply is no longer pending"));
    assert.ok(final.includes("a valid pending approval reply continues as above, not as a retry of an unconfirmed write."));
    for (const removed of [
      "an unconfirmed write is never retried automatically",
      "In the optional saved-onset exercise, a valid pending approval reply makes the panel send the same approval request again, with the same action and input, until the reply is no longer pending.",
      "(a valid pending approval reply in the optional saved-onset exercise is sent again as a continuation)",
    ]) {
      assert.equal(draft.includes(removed), false, `devpost draft keeps the retry rule in the judge guide: ${removed}`);
    }

    // DP-01, DP-08, DP-09: immediate and terminal failed reads on the calibration and lot panels.
    assert.ok(app.includes("if (next || pendingInvalidation.current) return;"));
    assert.ok(app.includes("if (retryTimer.current === undefined)"));
    assert.match(app, /withdrawing\s*\?\s*PLATFORM_WRITE_ERROR\s*:\s*"The change was saved, but the refreshed look-back could not be read/);
    assert.match(app, /clearing\s*\?\s*PLATFORM_WRITE_ERROR\s*:\s*"The change was saved, but the refreshed lot could not be read/);
    assert.match(app, /if \(mode === "panel"\) \{\s*clearContainment\(\);\s*setStatus\(undefined\);\s*if \(!pendingInvalidation\.current\) lotWrite\.current\?\.confirm\?\.\(\);/);
    assert.ok(app.includes('? "Updating evidence…"'));
    assert.match(app, /setStatus\(\{ message: !cleared \? PLATFORM_WRITE_ERROR : nextLot\.held/);
    assert.ok(firstLoad.includes('test("RC-01: clearing a hold or withdrawing a notice requires matching readback"'));
    assert.ok(final.includes("If Forge confirms a write but the next read fails with no automatic retry or pending refresh"));
    assert.ok(final.includes("On the failed calibration's **Look-back**, **Withdraw draft** shows the unconfirmed sentence instead after an immediate failed read."));
    assert.ok(final.includes("If an automatic retry starts, the status reads `Updating evidence…` while it retries and no saved warning appears."));
    assert.ok(final.includes("If retries end without a reading, **Look-back** clears its status and leaves the read error alert"));
    assert.ok(final.includes("In the lot panel, **Clear stale hold** shows it instead after an immediate failed read and after retries end without a reading, while **Hold**, **Repair hold** and **Approve release** restore the saved lot warning alongside the read error alert after the final failed read as after an immediate one."));
    assert.ok(final.includes("which offers **Retry**; a later manual **Retry** rereads evidence without replaying the write."));
    assert.ok(final.includes("If an automatic retry starts, the status reads `Updating evidence…` while it retries and no saved warning appears."));
    assert.ok(final.includes("If retries end without a reading, **Look-back** clears its status and leaves the read error alert, and the lot panel restores the saved lot warning (or the unconfirmed sentence for **Clear stale hold**) alongside the read error alert, which offers **Retry**"));
    for (const removed of [
      "on the Look-back panel **Withdraw draft** shows the unconfirmed sentence instead after an immediate failed read, and in the lot panel **Clear stale hold** shows it instead after an immediate failed read and after retries end without a reading.",
      "If the retries end without a reading, the Look-back panel clears its status and leaves the read error alert, while the lot panel restores the saved lot warning (or the unconfirmed sentence for **Clear stale hold**) alongside the read error alert, which offers **Retry**; a later manual **Retry** rereads the evidence without replaying the write.",
      "with no automatic retry or pending refresh scheduled",
    ]) {
      assert.equal(draft.includes(removed), false, `devpost draft keeps the failed-read recovery wording in the judge guide: ${removed}`);
    }
    assert.ok(owner.includes("no automatic retry or pending refresh scheduled"));
    assert.ok(owner.includes("on the Look-back panel **Withdraw draft** shows `Forge did not confirm this action. Refresh to see whether it finished before trying again.` instead after an immediate failed read, and in the lot panel **Clear stale hold** shows it instead after an immediate failed read and after retries end without a reading."));
    assert.ok(owner.includes("If the retries end without a reading, the failed calibration's Look-back clears its status and leaves the read error alert; the lot panel restores the saved lot warning (or the unconfirmed sentence for **Clear stale hold**) alongside the read error alert, which offers **Retry**; a later manual **Retry** rereads the evidence without replaying the write."));
    assert.equal(final.includes("if the retries end without a reading, the panel status is cleared and the read error alert stays on screen."), false);
    assert.equal(final.includes("A withdrawal whose refreshed row cannot be read shows the unconfirmed sentence instead."), false);
    assert.equal(owner.includes("or **Reload** on Configure;"), false);

    // DP-02: a failed action request shows the alert and its button; a successful read with a mismatched result sets status only.
    assert.ok(app.includes("const containmentFeedback = unresolved && (unresolved.error || error)"));
    assert.ok(app.includes("} Refresh this lot before trying again.`,"));
    assert.ok(final.includes("If the latest refresh contradicts the receipt at the original revision, only the status reads `Forge did not confirm this action. Refresh to see whether it finished before trying again.`; no alert, recovery prompt or **Retry** button appears, and toolbar **Refresh** rereads the panel."));
    assert.ok(final.includes("a failed action shows a row alert with its message"));
    assert.ok(final.includes("When the latest authorized refresh shows a different or missing result at the original revision, the status alone shows the unconfirmed sentence and **Refresh** rereads; a same-lot refresh at a different revision shows `The evidence changed. Review the refreshed lot.` as the status only."));
    assert.equal(final.includes("Refresh with the button shown to see whether it finished before trying again."), false);
    assert.equal(draft.includes("When the action request succeeds but the latest authorized refresh shows a different or missing result at the original revision, only the status line shows the unconfirmed sentence, with no alert, recovery prompt or Retry button; **Refresh** rereads the panel."), false, "devpost draft keeps the mismatched-refresh recovery wording in the judge guide");
    assert.ok(owner.includes("When an action request succeeds but the latest refresh shows a different or missing result at the original revision, such as a withdrawal missing from the refreshed row or the same lot at the original revision with missing or mismatched hold evidence, only the status line reads the unconfirmed sentence, with no alert, recovery prompt or Retry button; **Refresh** rereads the panel."));

    // DP-06: lot confirmation follows the latest accepted authorized read; superseded or discarded reads supply no confirmation.
    assert.ok(app.includes("const sequence = ++requestId.current;"));
    assert.ok(app.includes("if (!active.current || sequence !== requestId.current) return;"));
    assert.ok(app.includes("if (!pendingInvalidation.current) lotWrite.current?.confirm?.(next as PanelData);"));
    assert.ok(app.includes("if (!pendingInvalidation.current) lotWrite.current?.confirm?.();"));
    assert.ok(app.includes("lotWrite.current = undefined;"));
    const lotContext = readRepo("forge/ui/test/lot-context.test.tsx");
    assert.ok(lotContext.includes('["failed", "exhausted", "delayed", "invalidated", "replaced", "replaced acknowledgment", "changed evidence", "contradicted"]'));
    assert.ok(lotContext.includes('assert.ok(view.getByText(recovery === "changed evidence" ? lotEvidenceChanged'));
    assert.ok(final.includes("In the lot panel, confirmation follows the latest accepted authorized refresh, not the reply alone: a superseded or discarded read gives none; a delayed matching read, a retry-started read or a live update confirms if still latest."));
    assert.ok(owner.includes("In the lot panel, confirmation follows the latest accepted authorized refresh, not the reply alone: a read that a newer read has superseded, or that is discarded when the panel is replaced, supplies no confirmation, while a delayed matching read, a read started by an automatic retry or a live update can confirm if it is still the latest accepted refresh."));
    assert.ok(owner.includes("The confirmed status shows only when that latest refresh shows the expected hold or approval state at the same lot and revision with the same source evidence hash (or, for **Clear stale hold**, shows the source no longer held)."));
    assert.ok(owner.includes("If the latest refresh contradicts the receipt at the original revision, the status only reads `Forge did not confirm this action. Refresh to see whether it finished before trying again.`, with no alert, recovery prompt or Retry button; **Refresh** rereads the panel."));

    // DP-07: a same-lot read at a different revision takes its own status branch.
    assert.ok(app.includes('if (sameLot && nextLot.revision && nextLot.revision !== lot.revision) {'));
    assert.ok(app.includes('setStatus({ message: "The evidence changed. Review the refreshed lot." });'));
    assert.ok(final.includes("A different revision of the same lot reads `The evidence changed. Review the refreshed lot.`; review the refreshed lot."));
    assert.ok(final.includes("a same-lot refresh at a different revision shows `The evidence changed. Review the refreshed lot.` as the status only"));
    assert.ok(final.includes("A different revision of the same lot reads `The evidence changed. Review the refreshed lot.`; review the refreshed lot."));
    assert.ok(final.includes("a same-lot refresh at a different revision shows `The evidence changed. Review the refreshed lot.` as the status only"));
    assert.equal(draft.includes("If the same lot comes back with a different revision, only the status line reads `The evidence changed. Review the refreshed lot.`; review the refreshed lot."), false, "devpost draft keeps the different-revision recovery wording in the judge guide");
    assert.ok(owner.includes("If the same lot comes back with a different revision, the status reads `The evidence changed. Review the refreshed lot.`; review the refreshed lot."));
    assert.ok(owner.includes("If a same-lot refresh comes back with a different revision, only the status line instead reads `The evidence changed. Review the refreshed lot.`; review the refreshed lot."));

    // DP-08: Updating evidence shows during backoff, the lot panel restores its saved warning after the final failed read, and manual Retry only rereads.
    assert.ok(lotContext.includes('const warning = clear ? PLATFORM_WRITE_ERROR : lotReadFailed;'));
    assert.ok(lotContext.includes('assert.ok(!view.queryByText(warning));'));
    assert.ok(lotContext.includes('assert.ok(view.getByText(warning));'));
    assert.ok(lotContext.includes('assert.ok(view.getByText(failure.message));'));
    assert.ok(lotContext.includes('expected.push("panelSnapshot");'));
    assert.ok(lotContext.includes('fireEvent.click(view.getByRole("button", { name: "Retry" }));'));

    // DP-10: the read error alert also offers Retry without the action failure suffix; no exclusivity claim remains.
    assert.ok(app.includes("{error && !containmentFeedback && ("));
    assert.ok(app.includes('void load({ explicitRefresh: true });'));
    assert.ok(final.includes("**Retry** appears in that failed-action alert and in the read error alert when the action succeeded but the lot read failed; that alert shows the read error without the action suffix."));
    assert.ok(final.includes("A successful read with contradictory evidence has no such alert."));
    assert.equal(final.includes("**Refresh Look-back** and **Retry** appear only in those alerts for failed requests"), false);

    // DP-03: mismatched submitted readings belong to the measurement warning; reconciling distinguishes unchanged and changed revisions.
    assert.match(app, /\(!savedMeasurements\.acknowledged \|\|\s*next\.revision === savedMeasurements\.previousRevision\)/);
    const genericRow = final.split("\n").find((line) => line.startsWith("| `Forge did not confirm this action.") && line.includes("Nothing was confirmed"));
    assert.ok(genericRow, "the generic unconfirmed message has its own table row");
    assert.equal(/submitted readings/.test(genericRow), false, "the generic row does not assign mismatched submitted readings to the generic sentence");
    assert.equal(/measurement import/i.test(genericRow), false, "the generic row does not assign measurement imports to the generic sentence");
    assert.ok(final.includes("at an unchanged revision without them the alert reads `The refreshed lab has not caught up or the original readings were restored. Check again or use the current readings.` with **Check saved measurements** and **Use current readings**"));
    assert.ok(final.includes("at a new revision with different readings reconciliation ends, the status alone reads `Measurements were saved. The refreshed lab now contains different readings. Review the current evidence.`, the buttons disappear, and you review the current evidence first."));
    assert.ok(final.includes("Wait for the reread; use **Check saved measurements** or **Use current readings** before another edit, or review the current evidence first if different readings appear at a new revision."));
    assert.equal(final.includes("If the readings do not appear, use **Check saved measurements** or **Use current readings** before another edit."), false);
    assert.equal(final.includes("the lab then rereads by itself and shows `The refreshed lab has not caught up"), false);
    assert.ok(owner.includes("at an unchanged revision with the readings still absent, the alert `The refreshed lab has not caught up or the original readings were restored. Check again or use the current readings.` with **Check saved measurements** and **Use current readings**; at a new revision with different readings, reconciliation ends with the status `Measurements were saved. The refreshed lab now contains different readings. Review the current evidence.` and no recovery buttons."));
  });

  test("every cited source file contains the recorded fact; citation line drift is reported, not failed", (t) => {
    const drift: string[] = [];
    for (const [key, sources] of Object.entries(facts.sources)) {
      const tokens = SOURCE_TOKENS[key];
      assert.ok(tokens, `SOURCE_TOKENS covers ${key}`);
      assert.equal(tokens.length, sources.length, `${key} token count matches source count`);
      for (const [index, source] of sources.entries()) {
        assert.match(source, /^[^:]+:\d+$/, `${key} source format`);
        const separator = source.lastIndexOf(":");
        const file = source.slice(0, separator);
        const recorded = Number(source.slice(separator + 1));
        const lines = readRepo(file).split(/\r?\n/);
        const expected = Array.isArray(tokens[index]) ? tokens[index] : [tokens[index]];
        const matches = lines.flatMap((line, at) =>
          expected.every((token) => line.includes(token)) ? [at + 1] : [],
        );
        assert.ok(
          matches.length > 0,
          `${key}: ${file} should contain ${JSON.stringify(expected)}`,
        );
        const found = matches.reduce((best, line) =>
          Math.abs(line - recorded) < Math.abs(best - recorded) ? line : best,
        );
        if (found !== recorded) {
          drift.push(`${key}: recorded ${file}:${recorded}, found ${file}:${found}`);
        }
      }
    }
    if (drift.length > 0) t.diagnostic(`citation drift: ${drift.join("; ")}`);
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
  "decisionSummary.headline": [
    ["approval no longer covers the corrected evidence"],
    ["16 readings still need review. But Fictional Customer B leaves review"],
  ],
  "decisionSummary.renew": [
    ["still for older evidence: renew the hold and approval before release"],
  ],
  "reviewScope.baseline": [
    "const SCOPE_BLANKET =",
    "const SCOPE_BASELINE =",
  ],
  "reviewScope.correctedExport": ["const SCOPE_CORRECTED ="],
  "rovoEval.questions": ["const QUESTIONS: JudgeQuestion[] = ["],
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
  summary: { files: number; errors: number; warnings: number; findings: number; suppressed: number };
  findings: Finding[];
  suppressed: Array<{ file: string; line: number; rule: string; reason: string }>;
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

const REGRESSION_LINES = [
  "| Bonus | Qualifying text (rules) | What the app has today | Supported now? |",
  "| --- | --- | --- | --- |",
  "| Best Agents | `rovo:agent`, `rovo:agentConnector`, or reusable `rovo:skill` and `rovo:action` modules other agents can invoke as tools [R1] | `rovo:agent`, `rovo:skill` and four actions [1][2] | Modules present; live invocation `[VERIFY LIVE]` |",
  "",
  "### Do not claim",
  "",
  "- That the app writes data into the graph or ships a Teamwork Graph connector.",
  "",
  "The film opens on the answer before the question makes sense: Jira refusing to release lot GP-26Q4. Then it rewinds. The viewer watches a draft notice go to Customer B and a second person approve GP-26Q4. A corrected export swaps two readings. The totals stay at 49, 8 and 8. The consequences move: Customer B leaves review, GP-26Q4 gains a flagged reading, and its approval no longer covers the evidence. That is why Jira stopped it. Then the way back: withdraw, re-hold, approve, release.",
  "",
  "- **Clicks.** Punch in on \"Saved policy, Step change:\" and the three counts (`forge/ui/src/Panel.tsx:1077-1088`; \"Step change\" at `forge/ui/src/lookback.ts:4`). Scroll to **Traceability chain** (`forge/ui/src/Panel.tsx:160`); hold on REF-100G \"65 measurements\" (`:150`). Scroll to **Lots and customers** (`forge/ui/src/Panel.tsx:1179`). Choose **Review containment** (an in-panel link, `forge/ui/src/App.tsx:862`). On GP-26Q2 choose **Draft notice** (`forge/ui/src/Panel.tsx:1733`). Cut to the new Jira work item `Draft customer notice: GP-26Q2` (`forge/src/jira.ts:1058`). Leave it unsent.",
  "",
  "- **Clicks.** Back on the failed calibration, choose **Edit lab** (`forge/ui/src/App.tsx:857`). Open the **CSV import** tab (`forge/ui/src/Lab.tsx:24`). Choose **Load corrected export** (`forge/ui/src/Lab.tsx:926`), then **Preview import** (`:935`). The heading reads \"2 measurements ready to import\" (template at `forge/ui/src/Lab.tsx:962`). Hold on **Saved evidence vs Proposed evidence** (`forge/ui/src/Amendment.tsx:353`): GP-BAL01-03 100034 to 100015 mg, GP-BAL01-20 100015 to 100034 mg, IDs, times and lots unchanged. Choose **Import 2 measurements** (template `Import {preview.length} measurements` at `forge/ui/src/Lab.tsx:994`). Choose **Return to failed calibration** (`forge/ui/src/App.tsx:971`).",
  "",
  "| S09 | 0:40 (f1200) | 10.0 | R2 | Punch-in 1.33x on \"Saved policy, Step change:\" and the counts; cut to Traceability chain, REF-100G node | Hold, then one scroll | \"49 still conforms\", \"8 now fails\", \"8 indeterminate\"; \"65 measurements\" | Soft tick f+1 when the chain node lands |",
  "| S17 | 1:36 (f2880) | 6.0 | R9 | CSV import controls | **Load corrected export**, **Preview import** | \"2 measurements ready to import\" | Click f+1 |",
  "",
  "[DEPENDS: impact-baseline merged] In the fictional sample, a blanket review would cover 65 measurements across 4 lots and 3 shipped customers. The evidence-directed review covers 16 results in 3 lots and 2 shipped customers. After the two-reading correction the 16 stays 16, but the lots fall to 2 and the shipped customers to 1. The app says plainly that this counts review work only and does not show that anything outside the review is unaffected. [OWNER: cite the merged impact view and review-scope source at the final head; do not turn this into time or money.]",
  "",
  "7. **Not a validation or accreditation claim.** The results do not show software validation, regulatory acceptance, ISO/IEC 17025 accreditation or fitness for any real laboratory.",
  "> In a pre-registered practitioner challenge on fictional data, [N] practitioners each worked two two-reading corrections, one with Containment and one without. Swap 1 (Customer B leaves the review list): with Containment, [a] correct, [b] wrong, [c] undecidable, times [list]; without, [d] correct, [e] wrong, [f] undecidable, times [list]. Swap 2 (one flagged reading moves into the held lot): with Containment, [g] correct, [h] wrong, [i] undecidable, times [list]; without, [j] correct, [k] wrong, [l] undecidable, times [list]. Small convenience sample on synthetic data; not a statistical study, validation or accreditation claim. Full protocol and every session: [link to the results file].",
  "Not allowed: \"X% more accurate\", \"X times faster\", any average or median time, any claim beyond the sessions run, and any wording implying accreditation, regulatory acceptance or general industry results.",
  "",
  "| Exchange | First reading (mg) | Second reading (mg) | Conform / fail / indeterminate | Flagged by lot | Flagged IDs | Shipped customers needing review | Consequence |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
  "| GP-BAL01-01 ↔ GP-BAL01-04 | 99973 → 100052.9784 (conform) | 99986 → 100065.9888 (conform) | 49 / 8 / 8 | 0 / 1 / 8 / 7 | GP-BAL01-03, GP-BAL01-08, GP-BAL01-11, GP-BAL01-14, GP-BAL01-18, GP-BAL03-03, GP-BAL03-05, GP-BAL03-08, GP-BAL03-12, GP-DOSE01-01, GP-DOSE01-03, GP-DOSE01-04, GP-DOSE01-06, GP-DOSE01-07, GP-DOSE01-09, GP-DOSE01-11 | Fictional Customer B, Fictional Customer C | Same individual verdicts |",
  "",
  "| D5 | New hero frame | none | The merged **Decision summary** in \"What the correction changed\" | It prints the film's thesis in the app's own words: \"16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.\" (`forge/ui/src/DecisionDelta.tsx:102`, `:133`, `:221`). Use it as the thumbnail. |",
];

/** The 1-based number of the first line of `text` that contains `needle`, found by content so merges that move lines do not break it. */
function lineOf(text: string, needle: string): number {
  const index = text.split(/\r?\n/).findIndex((line) => line.includes(needle));
  assert.notEqual(index, -1, `a line contains ${JSON.stringify(needle)}`);
  return index + 1;
}

/** Replace `needle` on the one line that holds it; returns the corrupted text and that line's number. */
function corrupt(
  text: string,
  needle: string,
  replacement: string,
): { text: string; line: number } {
  const line = lineOf(text, needle);
  const lines = text.split(/\r?\n/);
  lines[line - 1] = lines[line - 1].replace(needle, replacement);
  return { text: lines.join("\n"), line };
}

function noFinding(
  report: CheckerReport,
  file: string,
  line: number,
  rule: string,
) {
  const match = report.findings.find(
    (finding) =>
      finding.file === file && finding.line === line && finding.rule === rule,
  );
  assert.equal(
    match,
    undefined,
    `unexpected ${file}:${line} [${rule}] ${match?.message}`,
  );
}

function tempRepo(run: (root: string) => void): void {
  const directory = mkdtempSync(path.join(tmpdir(), "asfound-submission-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function gitWithTestConfig(directory: string, ...args: string[]): string {
  const result = spawnSync(
    "git",
    [
      "-C",
      directory,
      "-c",
      "core.hooksPath=",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.name=Repin Test",
      "-c",
      "user.email=repin-test@example.invalid",
      ...args,
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function copyDoc(
  directory: string,
  relative: string,
  contents?: string,
): string {
  const destination = path.join(directory, relative);
  mkdirSync(path.dirname(destination), { recursive: true });
  if (contents === undefined)
    copyFileSync(new URL(relative, root), destination);
  else writeFileSync(destination, contents, "utf8");
  return destination;
}

const readRepo = (relative: string) =>
  readFileSync(new URL(relative, root), "utf8");

describe("check-submission.mjs on corrupted temp copies", () => {
  test("reports a wrong sample figure at its file and line without touching the copy", () => {
    tempRepo((directory) => {
      const corrupted = corrupt(
        readRepo("docs/numbers.md"),
        "| 71 | 71 |",
        "| 72 | 71 |",
      );
      const destination = copyDoc(directory, "docs/numbers.md", corrupted.text);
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
        line: corrupted.line,
        rule: "stale-figure",
        severity: "error",
      });
      assert.equal(
        readFileSync(destination, "utf8"),
        corrupted.text,
        "checker must not modify scanned files",
      );
    });

    for (const [needle, replacement] of [
      ["and 16 needing review", "and 17 needing review"],
      ["GP-BAL01-03 becomes 100015 mg", "GP-BAL01-03 becomes 100034 mg"],
    ]) {
      tempRepo((directory) => {
        const corrupted = corrupt(
          readRepo("docs/release/judge-guide.md"),
          needle,
          replacement,
        );
        copyDoc(directory, "docs/release/judge-guide.md", corrupted.text);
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
          line: corrupted.line,
          rule: "stale-figure",
          severity: "error",
        });
      });
    }
  });

  test("reports wrong customer and lot changes at their file and line", () => {
    for (const replacement of [
      "Customer B stays on the review list",
      "Customer C leaves the review list",
    ]) {
      tempRepo((directory) => {
        const corrupted = corrupt(
          readRepo("docs/numbers.md"),
          "Customer B leaves the review list",
          replacement,
        );
        copyDoc(directory, "docs/numbers.md", corrupted.text);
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
          line: corrupted.line,
          rule: "wrong-customer-change",
          severity: "error",
        });
      });
    }

    for (const [file, needle, replacement] of [
      ["docs/release/checklist.md", "Q4 review 7→8", "Q4 review 7→7"],
      [
        "docs/release/judge-guide.md",
        "moves from GP-26Q3 to GP-26Q4",
        "moves from GP-26Q4 to GP-26Q3",
      ],
    ]) {
      tempRepo((directory) => {
        const corrupted = corrupt(readRepo(file), needle, replacement);
        copyDoc(directory, file, corrupted.text);
        const { status, report } = checkJson([
          "--root",
          directory,
          "--files",
          file,
          "--draft",
        ]);
        assert.equal(status, 1);
        findFinding(report, {
          file,
          line: corrupted.line,
          rule: "wrong-lot-change",
          severity: "error",
        });
      });
    }
  });

  test("reports a retired remote-agent or VPS claim at its file and line", () => {
    tempRepo((directory) => {
      const fixture = [
        "# Old README fixture",
        "",
        "## Deploy the service on the VPS",
        "",
        "The agent speaks A2A 1.0 JSON-RPC to asfound-remote.",
        "",
        "The sample gives 52 still conform, 3 now fail and 2 indeterminate.",
        "",
      ].join("\n");
      copyDoc(directory, "README.md", fixture);
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "README.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, {
        file: "README.md",
        line: lineOf(fixture, "## Deploy the service on the VPS"),
        rule: "retired-claim",
        severity: "error",
      });
      findFinding(report, {
        file: "README.md",
        line: lineOf(fixture, "speaks A2A 1.0 JSON-RPC"),
        rule: "retired-claim",
        severity: "error",
      });
      const stale = findFinding(report, {
        file: "README.md",
        line: lineOf(fixture, "52 still conform"),
        rule: "stale-figure",
        severity: "error",
      });
      // One finding per line and rule: the triple and the obsolete-figure message share it.
      assert.match(stale.message, /52\/3\/2/);
      assert.match(stale.message, /obsolete mass-v2/);
      assert.equal(
        report.findings.filter(
          (finding) =>
            finding.line === stale.line && finding.rule === "stale-figure",
        ).length,
        1,
      );
    });
  });

  test("catches round 2 missed errors: slash totals, explicit Customer B claims, review 16 to 12, replacement-column claims and (rules) headers", () => {
    tempRepo((directory) => {
      const devpost = readRepo("docs/release/devpost-draft.md");
      const devpostCases: Array<[string, string, string]> = [
        ["Totals stay 49 / 8 / 8", "Totals stay 49 / 7 / 9", "stale-figure"],
        ["Customer B leaves the review list", "Customer B remains on the review list", "wrong-customer-change"],
        ["Customer B leaves the review list", "Customer B is still on the review list", "wrong-customer-change"],
        ["Customer B leaves the review list", "Customer B keeps needing review", "wrong-customer-change"],
        ["Customer B leaves the review list", "Customer B does not leave the review list", "wrong-customer-change"],
        ["Customer B leaves the review list", "Both B and C remain on the review list after the swap", "wrong-customer-change"],
        ["review falls from 16 to 11", "review falls from 16 to 12", "stale-figure"],
      ];
      for (const [needle, replacement, rule] of devpostCases) {
        const corrupted = corrupt(devpost, needle, replacement);
        copyDoc(directory, "docs/release/devpost-draft.md", corrupted.text);
        const { status, report } = checkJson([
          "--root",
          directory,
          "--files",
          "docs/release/devpost-draft.md",
          "--draft",
        ]);
        assert.equal(status, 1, replacement);
        findFinding(report, {
          file: "docs/release/devpost-draft.md",
          line: corrupted.line,
          rule,
          severity: "error",
        });
      }
      const seeded = [
        ["The exported result was 49 / 7 / 9.", "stale-figure"],
        ["The look-back shows 49 / 7 / 9.", "stale-figure"],
        ["The 14 July onset lowers review from 16 to 12.", "stale-figure"],
        ["Review goes 16 → 12.", "stale-figure"],
        ["Only 12 results still need review after 14 July.", "stale-figure"],
      ] as const;
      const good = [
        "The exported result was 49 / 8 / 8.",
        "The 14 July preview shows 16 to 11.",
        "Review goes 16 → 11.",
        "Customer B leaves the review list and Customer C remains.",
      ];
      copyDoc(
        directory,
        "docs/seed.md",
        `${seeded.map(([line]) => line).join("\n")}\n${good.join("\n")}\n`,
      );
      const seeds = checkJson([
        "--root",
        directory,
        "--files",
        "docs/seed.md",
        "--draft",
      ]);
      assert.equal(seeds.status, 1);
      for (const [index, [, rule]] of seeded.entries()) {
        findFinding(seeds.report, {
          file: "docs/seed.md",
          line: index + 1,
          rule,
          severity: "error",
        });
      }
      for (const [index, line] of good.entries()) {
        assert.deepEqual(
          seeds.report.findings.filter(
            (finding) => finding.line === seeded.length + index + 1,
          ),
          [],
          line,
        );
      }
    });
  });

  test("only the exact Qualifying text (rules) header quotes a column", () => {
    tempRepo((directory) => {
      copyDoc(
        directory,
        "docs/release/rules-probe.md",
        [
          "| Claim (rules) | Note |",
          "| --- | --- |",
          "| Jira enforcement was verified live on a production Jira site; Containment is GDPR compliant. | ok |",
        ].join("\n") + "\n",
      );
      const { status, report } = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/rules-probe.md",
        "--draft",
      ]);
      assert.equal(status, 1);
      findFinding(report, {
        file: "docs/release/rules-probe.md",
        line: 3,
        rule: "enforcement-claim",
        severity: "error",
      });
      findFinding(report, {
        file: "docs/release/rules-probe.md",
        line: 3,
        rule: "compliance-claim",
        severity: "error",
      });
      assert.deepEqual(report.suppressed, []);
    });
  });

  test("the README text is checked for figures, tool counts and claims", () => {
    const file = "README.md";
    const text = readRepo(file);
    const manifest = readRepo("forge/manifest.yml");
    const manifestLines = manifest.split(/\r?\n/);
    const actionAt = manifestLines.findIndex((line) => line === "  action:");
    const validatorAt = manifestLines.findIndex((line) => line === "  jira:workflowValidator:");
    assert.ok(actionAt !== -1 && validatorAt > actionAt, "the manifest declares the action section before the validator module");
    const actionLines = manifestLines.slice(actionAt, validatorAt);
    const manifestActions = actionLines.flatMap((line) => {
      const match = /^    - key: ([a-z_]+)$/.exec(line);
      return match ? [match[1]] : [];
    });
    const verbs = actionLines.flatMap((line) => {
      const match = /^      actionVerb: (\w+)$/.exec(line);
      return match ? [match[1]] : [];
    });
    assert.deepEqual(manifestActions, [
      "check_fit_for_use",
      "run_lookback",
      "list_suspect_results",
      "explain_verdict",
    ]);
    assert.deepEqual(verbs, ["GET", "GET", "GET", "GET"]);
    const actionWords = ["zero", "one", "two", "three", "four", "five", "six"];
    const proposalToolCountMatchesManifest = (proposal: string) => {
      const toolLines = proposal
        .split(/\r?\n/)
        .filter((line) => line.includes("read-only `GET` tools:"));
      if (toolLines.length !== 1) return false;
      const match =
        /The native Rovo agent \*\*Containment look-back\*\* and the Atlassian MCP server expose (zero|one|two|three|four|five|six) read-only `GET` tools: (.+?)\./.exec(
          toolLines[0],
        );
      if (!match) return false;
      const named = [...match[2].matchAll(/`([a-z_]+)`/g)].map((entry) => entry[1]);
      return (
        match[1] === actionWords[manifestActions.length] &&
        named.length === manifestActions.length &&
        named.every((name, index) => name === manifestActions[index])
      );
    };
    assert.equal(
      proposalToolCountMatchesManifest(text),
      true,
      "the README's four read-only GET tools match the manifest GET actions",
    );
    const wrongTools = corrupt(
      text,
      "expose four read-only `GET` tools",
      "expose three read-only `GET` tools",
    );
    assert.equal(
      proposalToolCountMatchesManifest(wrongTools.text),
      false,
      "a three-tool README fails the manifest tool-count check",
    );
    tempRepo((directory) => {
      const wrongFigure = corrupt(
        text,
        "49 still conform, 8 now fail and 8 indeterminate, with 16 results requiring review.",
        "49 still conform, 7 now fail and 9 indeterminate, with 16 results requiring review.",
      );
      copyDoc(directory, file, wrongFigure.text);
      const figure = checkJson(["--root", directory, "--files", file, "--draft"]);
      assert.equal(figure.status, 1);
      findFinding(figure.report, {
        file,
        line: wrongFigure.line,
        rule: "stale-figure",
        severity: "error",
      });
      assert.ok(
        !figure.report.suppressed.some(
          (entry) => entry.line === wrongFigure.line && entry.rule === "stale-figure",
        ),
        "the README text is not suppressed",
      );

      const wrongCustomer = corrupt(
        text,
        "Customer B leaves review and Customer C stays in review.",
        "Customer B stays in review and Customer C leaves in review.",
      );
      copyDoc(directory, file, wrongCustomer.text);
      const customer = checkJson(["--root", directory, "--files", file, "--draft"]);
      assert.equal(customer.status, 1);
      findFinding(customer.report, {
        file,
        line: wrongCustomer.line,
        rule: "wrong-customer-change",
        severity: "error",
      });

      const wrongLot = corrupt(
        text,
        "held lot GP-26Q4 goes from 7 to 8",
        "held lot GP-26Q4 goes from 7 to 9",
      );
      copyDoc(directory, file, wrongLot.text);
      const lot = checkJson(["--root", directory, "--files", file, "--draft"]);
      assert.equal(lot.status, 1);
      findFinding(lot.report, {
        file,
        line: wrongLot.line,
        rule: "wrong-lot-change",
        severity: "error",
      });

      const tools =
        "The native Rovo agent **Containment look-back** and the Atlassian MCP server expose four read-only `GET` tools: `check_fit_for_use`, `run_lookback`, `list_suspect_results` and `explain_verdict`.";
      const wrongClaim = corrupt(
        text,
        tools,
        `${tools} The tools are GDPR compliant and the release gate is live-verified.`,
      );
      copyDoc(directory, file, wrongClaim.text);
      const claim = checkJson(["--root", directory, "--files", file, "--draft"]);
      assert.equal(claim.status, 1);
      findFinding(claim.report, {
        file,
        line: wrongClaim.line,
        rule: "compliance-claim",
        severity: "error",
      });
      findFinding(claim.report, {
        file,
        line: wrongClaim.line,
        rule: "enforcement-claim",
        severity: "error",
      });
    });
  });

  test("reports an em dash at its file and line", () => {
    tempRepo((directory) => {
      const corrupted = corrupt(
        readRepo("docs/numbers.md"),
        "unchanged. Customer",
        "unchanged \u2014 Customer",
      );
      const destination = copyDoc(directory, "docs/numbers.md", corrupted.text);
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
        line: corrupted.line,
        rule: "em-dash",
        severity: "error",
      });
      assert.equal(report.findings.length, 1);
      assert.equal(readFileSync(destination, "utf8"), corrupted.text);
    });
  });

  test("treats placeholders as warnings in draft mode and errors in publish mode", () => {
    const guide = readRepo("docs/release/judge-guide.md");
    const timeLine = lineOf(guide, "[TIME AFTER INSTALL TEST]");
    const ownerLine = lineOf(guide, "[OWNER: public URLs]");
    const draftLine = lineOf(guide, "draft for owner review");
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
        draft.report.findings.every(
          (finding) => finding.severity === "warning",
        ),
        true,
      );
      const placeholder = findFinding(draft.report, {
        file: "docs/release/judge-guide.md",
        line: timeLine,
        rule: "placeholder",
        severity: "warning",
      });
      assert.ok(placeholder.message.includes("[TIME AFTER INSTALL TEST]"));
      assert.ok(placeholder.message.includes("[VERIFY LIVE]"));
      findFinding(draft.report, {
        file: "docs/release/judge-guide.md",
        line: ownerLine,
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
        publish.report.findings.every(
          (finding) => finding.severity === "error",
        ),
        true,
      );
      findFinding(publish.report, {
        file: "docs/release/judge-guide.md",
        line: timeLine,
        rule: "placeholder",
        severity: "error",
      });
      findFinding(publish.report, {
        file: "docs/release/judge-guide.md",
        line: ownerLine,
        rule: "placeholder",
        severity: "error",
      });
      findFinding(publish.report, {
        file: "docs/release/judge-guide.md",
        line: draftLine,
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
      const destination = copyDoc(
        directory,
        "notes.md",
        `${cleanLines.join("\n")}\n`,
      );
      const draft = checkJson([
        "--root",
        directory,
        "--files",
        "notes.md",
        "--draft",
      ]);
      assert.equal(draft.status, 0);
      assert.deepEqual(draft.report.findings, []);
      const publish = checkJson([
        "--root",
        directory,
        "--files",
        "notes.md",
        "--publish",
      ]);
      assert.equal(publish.status, 0);
      assert.deepEqual(publish.report.findings, []);

      const pendingLine = cleanLines.length + 1;
      writeFileSync(
        destination,
        `${cleanLines.join("\n")}\n[VERIFY LIVE]\n`,
        "utf8",
      );
      const pendingDraft = checkJson([
        "--root",
        directory,
        "--files",
        "notes.md",
        "--draft",
      ]);
      assert.equal(pendingDraft.status, 0);
      findFinding(pendingDraft.report, {
        file: "notes.md",
        line: pendingLine,
        rule: "placeholder",
        severity: "warning",
      });
      const pendingPublish = checkJson([
        "--root",
        directory,
        "--files",
        "notes.md",
        "--publish",
      ]);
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
      copyDoc(
        directory,
        "devpost.md",
        "# Devpost draft\nA claim with an \u2014 em dash.\n",
      );
      copyDoc(
        directory,
        "docs/demo-script.md",
        "# Demo script\nSecond \u2014 em dash.\n",
      );
      const { status, report } = checkJson(["--root", directory, "--draft"]);
      assert.deepEqual(report.files, ["devpost.md", "docs/demo-script.md"]);
      assert.equal(status, 1);
      findFinding(report, {
        file: "devpost.md",
        line: 2,
        rule: "em-dash",
        severity: "error",
      });
      findFinding(report, {
        file: "docs/demo-script.md",
        line: 2,
        rule: "em-dash",
        severity: "error",
      });
    });
  });

  test("real false positives from review stay clean: quoted rule text, UI strings, blanket scope, lot breakdowns, negations", () => {
    // Verbatim lines from the Devpost, bonus write-up, demo-script and shot-list drafts and from docs/validation.
    const lines = REGRESSION_LINES;
    tempRepo((directory) => {
      copyDoc(
        directory,
        "docs/release/regressions.md",
        `${lines.join("\n")}\n`,
      );
      const draft = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/regressions.md",
        "--draft",
      ]);
      assert.equal(
        draft.status,
        0,
        draft.report.findings
          .map(
            (finding) => `${finding.line} [${finding.rule}] ${finding.message}`,
          )
          .join("\n"),
      );
      assert.deepEqual(
        draft.report.findings.filter(
          (finding) => finding.rule !== "placeholder",
        ),
        [],
      );
      // The rules quote is suppressed, not lost: --json says where and why.
      const quotedRow =
        lines.findIndex((line) => line.includes("`rovo:agentConnector`")) + 1;
      assert.deepEqual(
        draft.report.suppressed
          .filter((entry) => entry.line === quotedRow)
          .map((entry) => [entry.rule, entry.reason]),
        [["retired-claim", 'quoted column "Qualifying text (rules)"']],
      );
      // The app-claim cells on the same row are still checked.
      const claimed = [...lines];
      claimed[quotedRow - 1] = claimed[quotedRow - 1].replace(
        "`rovo:skill` and four actions",
        "`rovo:skill`, four actions and an A2A connector",
      );
      writeFileSync(
        path.join(directory, "docs/release/regressions.md"),
        `${claimed.join("\n")}\n`,
        "utf8",
      );
      const rowClaim = checkJson([
        "--root",
        directory,
        "--files",
        "docs/release/regressions.md",
        "--draft",
      ]);
      findFinding(rowClaim.report, {
        file: "docs/release/regressions.md",
        line: quotedRow,
        rule: "retired-claim",
        severity: "error",
      });
    });
  });

  test("the quoted marker suppresses a separate historical statements-to-replace fixture, and removing it restores the errors", () => {
    const file = "docs/release/historical-statements-fixture.md";
    const marker = "<!-- submission-truth: quoted -->";
    const rows = [
      "| `README.md:5,7` | Assignment, @mention and workflow invocation with automatic posting, the connector/endpoint/remote declaration and remote service as a release component. | Native Rovo supplies four read-only actions. |",
      "| `README.md:70` | Old sample values, 52/3/2 totals, customer names and lot 2292. | The recommended v3 baseline is 49/8/8 with shipped B and C and unshipped GP-26Q4. |",
      "| `scripts/verify-site.md:43,45,47` | Default `Released`, a manual first hold on lot 2292, and assigned-task fitness, bench and remote comment behavior. | Configure starts at `Done`. |",
    ];
    const fixture = [
      "# Historical statements to replace (test fixture)",
      "",
      `| File and lines | Statement to replace ${marker} | Native replacement |`,
      "| --- | --- | --- |",
      ...rows,
      "",
    ].join("\n");
    const fixtureLine = (row: string) => rows.indexOf(row) + 5;
    tempRepo((directory) => {
      copyDoc(directory, file, fixture);
      const marked = checkJson(["--root", directory, "--files", file, "--draft"]);
      assert.equal(marked.status, 0);
      assert.deepEqual(
        marked.report.findings.filter(
          (finding) => finding.severity === "error",
        ),
        [],
      );
      for (const row of rows) {
        assert.ok(
          marked.report.suppressed.some((entry) => entry.line === fixtureLine(row)),
          `${file}:${fixtureLine(row)} is suppressed`,
        );
      }
      assert.ok(
        marked.report.suppressed.every(
          (entry) => entry.reason === 'quoted column "Statement to replace"',
        ),
      );

      copyDoc(directory, file, fixture.replace(` ${marker}`, ""));
      const unmarked = checkJson(["--root", directory, "--files", file, "--draft"]);
      assert.equal(unmarked.status, 1);
      assert.deepEqual(unmarked.report.suppressed, []);
      findFinding(unmarked.report, {
        file,
        line: fixtureLine(rows[0]),
        rule: "retired-claim",
        severity: "error",
      });
      findFinding(unmarked.report, {
        file,
        line: fixtureLine(rows[1]),
        rule: "stale-figure",
        severity: "error",
      });
      findFinding(unmarked.report, {
        file,
        line: fixtureLine(rows[2]),
        rule: "stale-figure",
        severity: "error",
      });
    });
  });

  test("detects the review's missed errors: clause-scoped retirement, new retired claims, mass-v2 rows, Jira itself enforces, new placeholders", () => {
    const cases: Array<[string, string | null, string[]?]> = [
      [
        "Assign it a work item or @mention it, and it posts the result on the work item.",
        "retired-claim",
      ],
      [
        "The parser is deterministic, with no LLM, so every number comes from what the person wrote.",
        "retired-claim",
      ],
      [
        "Each Jira site (`cloudId`) gets its own lab, seeded with a sample lab on first use.",
        "retired-claim",
      ],
      [
        "In Configure, save the existing release destination (default **Released**), then install the gate.",
        "retired-claim",
      ],
      [
        "Re-attach without a system token. SubscribeToTask must receive recovered evidence through completion.",
        "retired-claim",
      ],
      [
        "There is no schema migration. Start from a fresh `DB_FILE` (move the old one aside): otherwise stored look-backs no longer replay.",
        "retired-claim",
      ],
      ["cd remote && npm ci", "retired-claim"],
      [
        "Expect 23 links and 63 SQL measurement rows associated with Lot issue ids.",
        "stale-figure",
      ],
      ["The fictional sample has 72 measurements.", "stale-figure"],
      [
        "A blanket review would cover four shipped customers.",
        "wrong-customer-change",
      ],
      [
        "Containment turns context into a release decision that Jira itself enforces.",
        "enforcement-claim",
      ],
      [
        "The Containment gate refuses the release.",
        "enforcement-claim",
      ],
      [
        "Containment turns context into a release decision that Jira itself enforces. [VERIFY LIVE]",
        null,
        ["enforcement-claim"],
      ],
      [
        "[DEPENDS: swap-atlas merged] Every exchange can be browsed in Lab.",
        "placeholder",
      ],
      [
        "In the challenge, [N] practitioners each worked [a] corrections, times [list].",
        "placeholder",
      ],
      ["The app is SOC 2 compliant.", "compliance-claim"],
      [
        "The rules [R1] and source [7] apply; see the [experiment](../swap-experiment.md).",
        null,
        ["placeholder"],
      ],
      ["- [x] Done item.", null, ["placeholder"]],
      ["Index `rows[i]` and arr[N] in code are not template slots.", null, ["placeholder"]],
      ["On a twin installation, confirm an id in `ALLOWED_APP_IDS` works.", "retired-claim"],
      [
        "Former removed assignment invocation: @mention and A2A are retired.",
        null,
        ["retired-claim"],
      ],
      [
        "Expect 71 SQL measurement rows; a SHA-256 hash is a 64-character hash.",
        null,
        ["stale-figure"],
      ],
      [
        "Containment sends measurement data to an external analytics service for scoring.",
        "privacy-claim",
      ],
      [
        "The manifest declares external egress to api.example.com.",
        "privacy-claim",
      ],
      [
        "Data leaves Atlassian: the app calls a third-party API to parse failures.",
        "privacy-claim",
      ],
      ["Containment is Runs on Atlassian.", "privacy-claim"],
      ["The app qualifies for the Runs on Atlassian badge.", "privacy-claim"],
      ["The parser uses GPT-5 to read free text.", "privacy-claim"],
      ["Built with Claude and OpenAI Codex.", "privacy-claim"],
      ["An LLM drafts each customer notice.", "privacy-claim"],
      ["Powered by Gemini, with DeepSeek for summaries.", "privacy-claim"],
      ["Containment meets GDPR requirements.", "privacy-claim"],
      ["The app runs with no LLM.", null, ["privacy-claim"]],
      ["An earlier version used an external service.", null, ["privacy-claim"]],
      [
        "The connector, external endpoint, remote origin and the system-token scopes are removed.",
        null,
        ["privacy-claim", "retired-claim"],
      ],
      ["It has no external egress.", null, ["privacy-claim"]],
    ];
    tempRepo((directory) => {
      copyDoc(
        directory,
        "notes.md",
        `${cases.map(([line]) => line).join("\n")}\n`,
      );
      const { report } = checkJson([
        "--root",
        directory,
        "--files",
        "notes.md",
        "--publish",
      ]);
      for (const [index, [, rule, absent]] of cases.entries()) {
        if (rule)
          findFinding(report, {
            file: "notes.md",
            line: index + 1,
            rule,
            severity: "error",
          });
        for (const missing of absent ?? [])
          noFinding(report, "notes.md", index + 1, missing);
      }
    });
  });

  test("sample figures apply to every scanned document except listed other cases; other claims apply everywhere", () => {
    const caseLines = [
      "A fictional valve actuator case has 2 lots, 10 measurements and 2 deviation records.",
      "The torque report gives 1 still conforms, 1 now fails, 1 indeterminate.",
      "It runs on the VPS.",
    ];
    tempRepo((directory) => {
      copyDoc(directory, "case.md", `${caseLines.join("\n")}\n`);
      const other = checkJson(["--root", directory, "--files", "case.md", "--draft"]);
      findFinding(other.report, { file: "case.md", line: 1, rule: "stale-figure", severity: "error" });
      findFinding(other.report, { file: "case.md", line: 2, rule: "stale-figure", severity: "error" });
      findFinding(other.report, { file: "case.md", line: 3, rule: "retired-claim", severity: "error" });

      // A short launch post without any sample identifier is still checked as a sample claim.
      copyDoc(
        directory,
        "post.md",
        "In the fictional run, 48 still conform, 9 now fail and 8 are indeterminate. Review falls from 16 to 12 after the onset, across 70 measurements.\n",
      );
      const post = checkJson(["--root", directory, "--files", "post.md", "--draft"]);
      assert.equal(post.status, 1);
      findFinding(post.report, { file: "post.md", line: 1, rule: "stale-figure", severity: "error" });

      // The imported compound case is the listed other case and stays clean.
      assert.deepEqual(facts.scan.otherCases, ["docs/validation/compound-case.md"]);
      copyDoc(directory, "docs/validation/compound-case.md");
      const compound = checkJson([
        "--root",
        directory,
        "--files",
        "docs/validation/compound-case.md",
        "--draft",
      ]);
      assert.equal(compound.status, 0);
      assert.deepEqual(compound.report.findings, []);
    });
  });

  test("refuses paths outside --root, under remote/, inside .git or node_modules and .env files without reading them", () => {
    const secret = "DUMMY-SCRATCH-VALUE-NEVER-PRINTED";
    const denied = [
      ".env",
      ".env.local",
      "docs/.env.md",
      "remote/deploy/notes.md",
      "remote/logs/today.md",
      "forge/remote/notes.md",
      "node_modules/pkg/README.md",
      ".git/notes.md",
    ];
    tempRepo((directory) => {
      const repo = path.join(directory, "repo");
      copyDoc(repo, "docs/numbers.md");
      for (const relative of denied) copyDoc(repo, relative, `# ${secret}\n`);
      const outside = copyDoc(directory, "outside.md", `# ${secret}\n`);
      const outsideFacts = copyDoc(directory, "outside-facts.json", `{"secret": ${secret}}\n`);
      const badFacts = copyDoc(repo, "docs/bad-facts.json", `{"a": ${secret}}\n`);
      const wrongShapeFacts = copyDoc(repo, "docs/wrong-facts.json", `{"a": 1}\n`);
      // Junctions need no elevation on Windows; one as --root and one under it both resolve into remote/.
      const linkType = process.platform === "win32" ? "junction" : "dir";
      symlinkSync(path.join(repo, "remote", "deploy"), path.join(directory, "root-link"), linkType);
      symlinkSync(path.join(repo, "remote", "deploy"), path.join(repo, "docs-link"), linkType);
      const refusedRuns = [
        ["--root", path.join(directory, "root-link"), "--files", "notes.md"],
        ["--root", repo, "--files", "docs-link/notes.md"],
        ...[...denied, "../outside.md", outside, "docs/../../outside.md"].map(
          (file) => ["--root", repo, "--files", file],
        ),
        ["--root", repo, "--files", "docs/numbers.md,remote/logs/today.md"],
        ["--root", path.join(repo, "remote"), "--files", "deploy/notes.md"],
        ["--root", path.join(repo, "remote", "logs"), "--files", "today.md"],
        [
          "--root",
          path.join(repo, "node_modules", "pkg"),
          "--files",
          "README.md",
        ],
        ["--root", path.join(repo, ".git"), "--files", "notes.md"],
        [
          "--root",
          repo,
          "--files",
          "docs/numbers.md",
          "--facts",
          path.join(repo, ".env"),
        ],
        [
          "--root",
          repo,
          "--files",
          "docs/numbers.md",
          "--facts",
          path.join(repo, "remote", "deploy", "notes.md"),
        ],
      ];
      for (const args of refusedRuns) {
        const result = runChecker([...args, "--json"]);
        assert.equal(result.status, 2, args.join(" "));
        assert.equal(result.stdout, "", args.join(" "));
        assert.match(result.stderr, /Refused/, args.join(" "));
        assert.ok(
          !result.stderr.includes(secret),
          `${args.join(" ")} must not print file contents`,
        );
      }
      // --facts outside both --root and the repository is refused and never read.
      const outsideFactsRun = runChecker([
        "--root",
        repo,
        "--files",
        "docs/numbers.md",
        "--facts",
        outsideFacts,
        "--json",
      ]);
      assert.equal(outsideFactsRun.status, 2);
      assert.equal(outsideFactsRun.stdout, "");
      assert.match(outsideFactsRun.stderr, /Refused --facts path, never read/);
      assert.ok(!outsideFactsRun.stderr.includes(secret));
      assert.ok(!outsideFactsRun.stderr.includes(secret.slice(0, 10)));

      // An unreadable facts file inside --root reports only the failure reason, never its contents.
      const badFactsRun = runChecker([
        "--root",
        repo,
        "--files",
        "docs/numbers.md",
        "--facts",
        badFacts,
        "--json",
      ]);
      assert.equal(badFactsRun.status, 2);
      assert.equal(badFactsRun.stdout, "");
      assert.match(badFactsRun.stderr, /not valid JSON/);
      assert.ok(!badFactsRun.stderr.includes(secret));
      assert.ok(!badFactsRun.stderr.includes(secret.slice(0, 10)));

      // Valid JSON of the wrong shape exits 2 with a usage message instead of a stack trace.
      const wrongShapeRun = runChecker([
        "--root",
        repo,
        "--files",
        "docs/numbers.md",
        "--facts",
        wrongShapeFacts,
        "--json",
      ]);
      assert.equal(wrongShapeRun.status, 2);
      assert.equal(wrongShapeRun.stdout, "");
      assert.match(wrongShapeRun.stderr, /missing required sections/);
      assert.doesNotMatch(wrongShapeRun.stderr, /TypeError|at .*check-submission/);

      // The default scan skips a .env file that matches docs/*.md.
      const scan = checkJson(["--root", repo]);
      assert.deepEqual(scan.report.files, ["docs/numbers.md"]);
      assert.equal(scan.status, 0);
    });
  });

  test("fails a draft or publish run over zero files with exit code 2, documented in help", () => {
    tempRepo((directory) => {
      for (const mode of ["--publish", "--draft"]) {
        const result = runChecker(["--root", directory, mode]);
        assert.equal(result.status, 2, mode);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /No file to check/);
      }
    });
    const help = runChecker(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^\s+2\s+usage error/m);
    assert.match(help.stdout, /no file to check/);
    assert.match(help.stdout, /submission-truth: quoted/);
  });

  test("scans validation docs and new judge docs, but no listed lane note", () => {
    const laneNotes = facts.scan.exclude.filter(
      (pattern) => !pattern.includes("*"),
    );
    tempRepo((directory) => {
      const judgeDocs = [
        "docs/rovo-guide.md",
        "docs/validation/README.md",
        "docs/validation/reference/swap-census.md",
        "docs/walkthrough.md",
      ];
      const excludedPatternNotes = [
        "docs/w1-note.md",
        "docs/w2-note.md",
        "docs/w3-note.md",
        "docs/w4-note.md",
        "docs/w5-note.md",
        "docs/w6-note.md",
        "docs/w7-cold-open.md",
        "docs/w8-note.md",
        "docs/w9-note.md",
      ];
      const scannedNames = [
        "docs/w99-future-note.md",
        "docs/workflow-guide.md",
        "docs/what-judges-see.md",
      ];
      for (const relative of [...judgeDocs, ...laneNotes, ...excludedPatternNotes, ...scannedNames])
        copyDoc(directory, relative, "# Note\n");
      const { status, report } = checkJson(["--root", directory]);
      assert.equal(status, 0);
      assert.deepEqual(report.files, [...judgeDocs, ...scannedNames].sort());
    });
  });

  test("scans the real repository in draft mode with zero errors", () => {
    const { status, report } = checkJson(["--draft"]);
    assert.equal(status, 0, "the real repository scan exits 0");
    assert.equal(report.summary.errors, 0, "the real repository scan reports zero errors");
    for (const file of [
      "README.md",
      "docs/release/judge-guide.md",
      "docs/numbers.md",
      "scripts/verify-site.md",
      "docs/validation/swap-experiment.md",
      "docs/validation/reference/swap-census.md",
    ]) {
      assert.ok(report.files.includes(file), file);
    }
    for (const pattern of facts.scan.exclude.filter(
      (entry) => !entry.includes("*"),
    )) {
      assert.ok(!report.files.includes(pattern), `${pattern} is a lane note`);
    }
    assert.ok(!report.files.includes("docs/w7-cold-open.md"), "lane notes are excluded by pattern");
    assert.equal(report.summary.findings, report.findings.length);
    assert.equal(report.summary.suppressed, report.suppressed.length);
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
    assert.deepEqual(
      report.findings
        .filter((finding) => finding.severity === "error")
        .map(
          (finding) => `${finding.file}:${finding.line} [${finding.rule}] ${finding.message}`,
        ),
      [],
    );
  });

  test("release drafts carry no [DEPENDS] marker and every live marker maps to a numbered checklist row", () => {
    const checklist = readRepo("docs/release/checklist.md");
    const numbered = new Set(
      [...checklist.matchAll(/^(\d+)\. \[ \]/gm)].map((match) => Number(match[1])),
    );
    assert.equal(numbered.size, 28);
    const files = [
      "docs/release/judge-guide.md",
      "docs/release/judge-guide-final.md",
      "docs/release/devpost-draft.md",
      "docs/release/bonus-writeups.md",
      "docs/release/demo-script.md",
      "docs/release/shot-list.md",
    ];
    for (const file of files) {
      const text = readRepo(file);
      assert.equal(text.includes("[DEPENDS"), false, `${file} has a [DEPENDS] marker`);
      assert.equal(text.includes("\u2014"), false, `${file} has an em dash`);
      assert.equal(text.includes("\u2013"), false, `${file} has an en dash`);
    }
    const guide = readRepo("docs/release/judge-guide.md");
    const appendixAt = guide.indexOf("## Appendix: detailed walkthrough (unchanged)");
    assert.notEqual(appendixAt, -1);
    const head = guide.slice(0, appendixAt);
    const appendix = guide.slice(appendixAt);
    const markerLines = (text: string) =>
      text.split("\n").filter((line) => line.includes("[VERIFY LIVE"));
    for (const line of markerLines(head)) {
      const rows = [...line.matchAll(/checklist row (\d+)/g)].map((match) => Number(match[1]));
      assert.ok(rows.length > 0, `judge-guide marker without a checklist row: ${line.slice(0, 120)}`);
      for (const row of rows) assert.ok(numbered.has(row), `checklist row ${row}`);
    }
    const mapSection = head.slice(head.indexOf("## Live-check map for the appendix"));
    const mapRows = mapSection
      .split("\n")
      .filter((line) => /^\| .+ \| [\d, ]+ \|$/.test(line) && !line.startsWith("| ---"));
    assert.equal(mapRows.length, markerLines(appendix).length);
    for (const row of mapRows) {
      const numbers = (row.split("|")[2] ?? "").match(/\d+/g)?.map(Number) ?? [];
      assert.ok(numbers.length > 0, `appendix map row without a checklist row: ${row}`);
      for (const number of numbers) assert.ok(numbered.has(number), `checklist row ${number}`);
    }
    for (const file of files.filter((entry) => entry !== "docs/release/judge-guide.md")) {
      for (const line of markerLines(readRepo(file))) {
        const rows = [...line.matchAll(/checklist row (\d+)/g)].map((match) => Number(match[1]));
        assert.ok(rows.length > 0, `${file} marker without a checklist row: ${line.slice(0, 120)}`);
        for (const row of rows) assert.ok(numbered.has(row), `${file}: checklist row ${row}`);
      }
    }
  });
});
