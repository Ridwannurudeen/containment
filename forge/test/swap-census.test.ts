import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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
      sameTotals: pair.sameTotals,
      verdictsChanged: pair.verdictsChanged,
      reviewChanged: pair.reviewChanged,
      customersChanged: pair.customersChanged,
      removedFlagged: pair.removedFlagged,
      addedFlagged: pair.addedFlagged,
      removedCustomers: pair.removedCustomers,
      addedCustomers: pair.addedCustomers,
    })),
  );
  for (const pair of reference)
    assert.ok(
      pair.bothInScope && pair.crossLot && pair.sameTotals,
      `${pair.left} ↔ ${pair.right}`,
    );
});

test("the swap atlas totals are 151 total-preserving exchanges, 52 flagged-reading changes and 16 shipped-customer changes", () => {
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
