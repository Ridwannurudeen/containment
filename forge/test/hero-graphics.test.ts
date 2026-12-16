import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const repoRoot = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const generatorPath = resolve(repoRoot, "docs/validation/reference/generate-graphics.mjs");
const censusJsonPath = resolve(repoRoot, "docs/validation/hero-ledger-census.json");
const heroLedgerSvgPath = resolve(repoRoot, "docs/validation/hero-ledger.svg");
const swapCensusSvgPath = resolve(repoRoot, "docs/validation/swap-census.svg");

const BANNED_CLAIMS = [
  /\bcompliant\b/i,
  /\bcertified\b/i,
  /\bfirst\b/i,
  /\bonly\b/i,
  /\bvalidated\b/i,
  /\bfda-approved\b/i,
  /\bfda-ready\b/i,
  /\bguarantee\b/i,
];

function assertNoBannedClaims(text: string, label: string): void {
  for (const pattern of BANNED_CLAIMS) {
    assert.equal(
      pattern.test(text),
      false,
      `${label} must not contain banned claim matching ${pattern}`,
    );
  }
}

function assertValidSvg(svg: string, label: string): void {
  const trimmed = svg.trim();
  assert.match(trimmed, /^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, `${label}: missing root <svg> with xmlns`);
  assert.match(trimmed, /<\/svg>$/, `${label}: missing closing </svg>`);
  const viewBoxMatch = trimmed.match(/\bviewBox="0 0 (\d+) (\d+)"/);
  assert.ok(viewBoxMatch, `${label}: missing numeric viewBox`);
  const width = Number(viewBoxMatch[1]);
  const height = Number(viewBoxMatch[2]);
  assert.ok(width >= 800 && height >= 500, `${label}: viewBox ${width}x${height} too small for 1080p/square`);

  const tags: string[] = [];
  const tagRegex = /<\/?([a-zA-Z][\w:-]*)(?:\s[^<>]*?)?\s*(\/?)>/g;
  for (const match of trimmed.matchAll(tagRegex)) {
    const [full, name, selfClosing] = match;
    if (full.startsWith("</")) {
      const open = tags.pop();
      assert.equal(open, name, `${label}: mismatched closing tag </${name}> (expected </${open}>)`);
    } else if (!selfClosing) {
      tags.push(name);
    }
  }
  assert.equal(tags.length, 0, `${label}: unclosed SVG tags: ${tags.join(", ")}`);
}

interface CensusData {
  failureId: string;
  amendment: [string, string];
  ledger: {
    baseline: {
      counts: Record<string, number>;
      inScope: number;
      total: number;
      byLot: Record<string, number>;
      shippedCustomers: string[];
    };
    corrected: {
      counts: Record<string, number>;
      inScope: number;
      total: number;
      byLot: Record<string, number>;
      shippedCustomers: string[];
    };
  };
  census: {
    total: number;
    totalsPreserved: number;
    caption: string;
    byCategory: Array<{ category: string; count: number }>;
  };
}

function validateHeroGraphics(
  census: CensusData,
  heroLedgerSvg: string,
  swapCensusSvg: string,
): void {
  assert.deepEqual(census.amendment, ["GP-BAL01-03", "GP-BAL01-20"]);
  for (const side of [census.ledger.baseline, census.ledger.corrected]) {
    assert.equal(side.counts.conform, 49);
    assert.equal(side.counts.fail, 8);
    assert.equal(side.counts.indeterminate, 8);
    assert.equal(side.counts["out of scope"], 6);
    assert.equal(side.inScope, 65);
    assert.equal(side.total, 71);
  }
  assert.equal(census.ledger.baseline.byLot["GP-26Q2"], 1);
  assert.equal(census.ledger.corrected.byLot["GP-26Q2"], 0);
  assert.equal(census.ledger.baseline.byLot["GP-26Q4"], 7);
  assert.equal(census.ledger.corrected.byLot["GP-26Q4"], 8);
  assert.deepEqual(census.ledger.baseline.shippedCustomers, [
    "Fictional Customer B",
    "Fictional Customer C",
  ]);
  assert.deepEqual(census.ledger.corrected.shippedCustomers, [
    "Fictional Customer C",
  ]);

  assert.equal(census.census.total, 151);
  assert.equal(census.census.totalsPreserved, 151);
  assert.equal(
    census.census.caption,
    "Swaps cannot move totals; 16 of 151 change who must be told",
  );
  assert.deepEqual(census.census.byCategory, [
    { category: "Same individual verdicts", count: 97 },
    { category: "Same flagged IDs, different verdicts", count: 2 },
    { category: "Different flagged IDs, same customers", count: 36 },
    { category: "Different shipped customers", count: 16 },
  ]);

  assertValidSvg(heroLedgerSvg, "hero-ledger.svg");
  assertValidSvg(swapCensusSvg, "swap-census.svg");
  assertNoBannedClaims(JSON.stringify(census), "hero-ledger-census.json");
  assertNoBannedClaims(heroLedgerSvg, "hero-ledger.svg");
  assertNoBannedClaims(swapCensusSvg, "swap-census.svg");

  for (const token of [
    "49",
    "8",
    "GP-BAL01-03",
    "GP-BAL01-20",
    "GP-26Q2",
    "1 → 0",
    "GP-26Q4",
    "7 → 8",
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer C",
  ]) {
    assert.ok(heroLedgerSvg.includes(token), `hero-ledger.svg missing required token: ${token}`);
  }

  for (const token of [
    "151",
    "97",
    "2",
    "36",
    "16",
    "Swaps cannot move totals; 16 of 151 change who must be told",
  ]) {
    assert.ok(swapCensusSvg.includes(token), `swap-census.svg missing required token: ${token}`);
  }
}

test("generate-graphics.mjs --check exits 0 and emitted artifacts match engine figures without banned claims", () => {
  const output = execFileSync(process.execPath, [generatorPath, "--check"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.match(output, /Verified/i);

  const census = JSON.parse(readFileSync(censusJsonPath, "utf8")) as CensusData;
  const heroLedgerSvg = readFileSync(heroLedgerSvgPath, "utf8");
  const swapCensusSvg = readFileSync(swapCensusSvgPath, "utf8");

  validateHeroGraphics(census, heroLedgerSvg, swapCensusSvg);
});

test("hero-graphics validation fails if any emitted figure, SVG structure, or banned-claim guard is altered", () => {
  const census = JSON.parse(readFileSync(censusJsonPath, "utf8")) as CensusData;
  const heroLedgerSvg = readFileSync(heroLedgerSvgPath, "utf8");
  const swapCensusSvg = readFileSync(swapCensusSvgPath, "utf8");

  const mutatedCounts = structuredClone(census);
  mutatedCounts.ledger.corrected.counts.conform = 50;
  assert.throws(() => validateHeroGraphics(mutatedCounts, heroLedgerSvg, swapCensusSvg));

  const mutatedQ4 = structuredClone(census);
  mutatedQ4.ledger.corrected.byLot["GP-26Q4"] = 7;
  assert.throws(() => validateHeroGraphics(mutatedQ4, heroLedgerSvg, swapCensusSvg));

  const mutatedCustomers = structuredClone(census);
  mutatedCustomers.ledger.corrected.shippedCustomers = ["Fictional Customer B", "Fictional Customer C"];
  assert.throws(() => validateHeroGraphics(mutatedCustomers, heroLedgerSvg, swapCensusSvg));

  const mutatedCensus = structuredClone(census);
  mutatedCensus.census.byCategory[0].count = 96;
  assert.throws(() => validateHeroGraphics(mutatedCensus, heroLedgerSvg, swapCensusSvg));

  assert.throws(() =>
    validateHeroGraphics(census, heroLedgerSvg.replaceAll("7 → 8", "7 → 7"), swapCensusSvg),
  );
  assert.throws(() =>
    validateHeroGraphics(census, heroLedgerSvg, swapCensusSvg.replaceAll("151", "150")),
  );
  assert.throws(() =>
    validateHeroGraphics(census, `${heroLedgerSvg.replace("</svg>", "<text>certified</text></svg>")}`, swapCensusSvg),
  );
  assert.throws(() =>
    validateHeroGraphics(census, heroLedgerSvg, swapCensusSvg.replace("</svg>", "")),
  );
});
