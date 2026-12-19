import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Measurement } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { compareAmendment } from "../src/amend.ts";
import type { MappedRecord } from "../src/database.ts";
import {
  sampleRecords,
  snapshotRevision,
  type LabSnapshot,
} from "../src/service.ts";
import census from "../ui/src/swap-census.json" with { type: "json" };

interface ReferencePair {
  left: string;
  right: string;
  lots: string;
  bothInScope: boolean;
  crossLot: boolean;
  sameTotals: boolean;
  reviewChanged: boolean;
  customersChanged: boolean;
  removedCustomers: string[];
  addedCustomers: string[];
  verdictsChanged: boolean;
  category: string;
  removedFlagged: string[];
  addedFlagged: string[];
}

const directory = new URL("../../../../docs/validation/", import.meta.url);
const generate = fileURLToPath(new URL("reference/generate.mjs", directory));
const reference: ReferencePair[] = JSON.parse(
  execFileSync(process.execPath, [generate, "--census"], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  }),
);
const pairs = census.pairs;

test("the swap atlas census matches the reference script pair for pair", () => {
  assert.equal(
    census.generatedFrom,
    "docs/validation/reference/generate.mjs --census",
  );
  assert.equal(pairs.length, reference.length);
  assert.deepEqual(
    pairs,
    reference.map((pair) => ({
      left: pair.left,
      right: pair.right,
      lots: pair.lots,
      category: pair.category,
      verdictsChanged: pair.verdictsChanged,
      reviewChanged: pair.reviewChanged,
      customersChanged: pair.customersChanged,
    })),
  );
  for (const pair of reference)
    assert.ok(
      pair.bothInScope && pair.crossLot && pair.sameTotals,
      `${pair.left} ↔ ${pair.right}`,
    );
});

test("the swap atlas totals are 151 cross-lot in-scope BAL-01 exchanges, 52 flagged-reading changes and 16 shipped-customer changes", () => {
  const totals = (
    list: { reviewChanged: boolean; customersChanged: boolean }[],
  ) => [
    list.length,
    list.filter((pair) => pair.reviewChanged).length,
    list.filter((pair) => pair.customersChanged).length,
  ];
  assert.deepEqual(totals(pairs), [151, 52, 16]);
  assert.deepEqual(totals(reference), totals(pairs));
  assert.equal(
    pairs.filter((pair) => pair.customersChanged && !pair.reviewChanged).length,
    0,
  );
  const controls = pairs.filter(
    (pair) =>
      !pair.verdictsChanged && !pair.reviewChanged && !pair.customersChanged,
  );
  assert.equal(controls.length, 97);
  assert.ok(
    controls.some(
      (pair) => pair.left === "GP-BAL01-01" && pair.right === "GP-BAL01-17",
    ),
    "the documented negative control is in the no-change group",
  );
  const categories: Record<string, number> = {};
  for (const pair of pairs)
    categories[pair.category] = (categories[pair.category] ?? 0) + 1;
  assert.deepEqual(categories, {
    "Same individual verdicts": 97,
    "Same flagged IDs, different verdicts": 2,
    "Different flagged IDs, same customers": 36,
    "Different shipped customers": 16,
  });
});

/** The original mass-v3 notebook, as readSnapshot returns it. */
function v3Snapshot(): LabSnapshot {
  const V3 = SAMPLES["mass-v3"];
  const records: MappedRecord[] = sampleRecords(V3).map((record, index) => ({
    record,
    ready: true,
    issueId: String(20000 + index),
    issueKey: `LAB-${index + 1}`,
  }));
  const base = V3.lab();
  const byTime = (a: Measurement, b: Measurement) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const value = {
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step" as const,
      writeBack: "system" as const,
      recordsMode: "jira" as const,
    },
    records,
    lab: {
      instruments: records.flatMap(({ record }) =>
        record.kind === "instrument" ? [record.data] : [],
      ),
      calibrations: records.flatMap(({ record }) =>
        record.kind === "calibration" ? [record.data] : [],
      ),
      measurements: [...base.measurements].sort(byTime),
      checks: base.checks,
    },
    failures: [
      {
        id: V3.failureId,
        issueId: records.find((entry) => entry.record.data.id === V3.failureId)!
          .issueId!,
      },
    ],
  };
  return { ...value, revision: snapshotRevision(value) };
}

test("every swap atlas label matches the engine exchange preview on the original sample", () => {
  const snapshot = v3Snapshot();
  const failureId = SAMPLES["mass-v3"].failureId;
  for (const pair of pairs) {
    const name = `${pair.left} ↔ ${pair.right}`;
    const comparison = compareAmendment(
      snapshot,
      [pair.left, pair.right],
      new Map(),
      undefined,
      "exchange",
    );
    const failure = comparison.failures.find(
      (entry) => entry.failureId === failureId,
    );
    assert.ok(failure && "rows" in failure, name);
    assert.ok(failure.review !== undefined, name);
    assert.equal(failure.consequence, pair.verdictsChanged, `${name} verdicts`);
    assert.equal(
      failure.review.saved.join() !== failure.review.proposed.join(),
      pair.reviewChanged,
      `${name} flagged readings`,
    );
    const customers = failure.rows.find(
      (row) => row.label === "Shipped customers needing review",
    );
    assert.ok(customers !== undefined, name);
    assert.equal(customers.changed, pair.customersChanged, `${name} customers`);
    assert.equal(
      customers.saved !== customers.proposed,
      pair.customersChanged,
      `${name} customer lists`,
    );
  }
});
