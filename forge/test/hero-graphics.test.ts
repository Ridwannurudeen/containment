import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { flagged } from "../../shared/engine.ts";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import { sampleRecords } from "../src/service.ts";

const repoRoot = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const generatorPath = resolve(repoRoot, "docs/validation/reference/generate-graphics.mjs");
const censusJsonPath = resolve(repoRoot, "docs/validation/hero-ledger-census.json");
const heroLedgerSvgPath = resolve(repoRoot, "docs/validation/hero-ledger.svg");
const heroLedgerSquareSvgPath = resolve(repoRoot, "docs/validation/hero-ledger-1080.svg");
const swapCensusSvgPath = resolve(repoRoot, "docs/validation/swap-census.svg");
const swapCensusSquareSvgPath = resolve(repoRoot, "docs/validation/swap-census-1080.svg");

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

function assertValidSvg(
  svg: string,
  label: string,
  expectedDimensions?: [number, number],
): void {
  const trimmed = svg.trim();
  assert.match(
    trimmed,
    /^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/,
    `${label}: missing root <svg> with xmlns`,
  );
  assert.match(trimmed, /<\/svg>$/, `${label}: missing closing </svg>`);
  const viewBoxMatch = trimmed.match(/\bviewBox="0 0 (\d+) (\d+)"/);
  assert.ok(viewBoxMatch, `${label}: missing numeric viewBox`);
  const width = Number(viewBoxMatch[1]);
  const height = Number(viewBoxMatch[2]);
  assert.ok(width >= 800 && height >= 500, `${label}: viewBox ${width}x${height} too small`);
  if (expectedDimensions) {
    assert.deepEqual(
      [width, height],
      expectedDimensions,
      `${label}: expected viewBox ${expectedDimensions[0]}x${expectedDimensions[1]}, got ${width}x${height}`,
    );
  }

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

interface ParsedTextNode {
  attrs: string;
  fontSize: number;
  text: string;
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll(">", ">")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function extractTextNodes(svg: string): ParsedTextNode[] {
  const nodes: ParsedTextNode[] = [];
  const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  for (const match of svg.matchAll(textRegex)) {
    const [, attrs, rawBody] = match;
    const sizeMatch = attrs.match(/\bfont-size="(\d+(?:\.\d+)?)"/);
    const fontSize = sizeMatch ? Number(sizeMatch[1]) : 0;
    const stripped = rawBody.replace(/<tspan\b[^>]*>/g, " ").replace(/<\/tspan>/g, " ");
    const text = decodeXmlEntities(stripped).replace(/\s+/g, " ").trim();
    nodes.push({ attrs, fontSize, text });
  }
  return nodes;
}

function assertMinTextSize(svg: string, minPx: number, label: string): void {
  const nodes = extractTextNodes(svg);
  assert.ok(nodes.length > 0, `${label}: expected <text> nodes`);
  for (const node of nodes) {
    assert.ok(
      node.fontSize >= minPx,
      `${label}: <text> "${node.text}" has font-size ${node.fontSize} < ${minPx}`,
    );
  }
}

function assertVerdictBadgesAligned(svg: string, label: string): void {
  const badgeRegex =
    /<rect\b([^>]*)\/>\s*<text\b[^>]*>(CONFORM|FAIL|INDETERMINATE)<\/text>/g;
  const rightEdges: number[] = [];
  for (const match of svg.matchAll(badgeRegex)) {
    const attrs = match[1];
    const xMatch = attrs.match(/\bx="(\d+(?:\.\d+)?)"/);
    const wMatch = attrs.match(/\bwidth="(\d+(?:\.\d+)?)"/);
    assert.ok(xMatch && wMatch, `${label}: verdict badge missing x or width`);
    rightEdges.push(Number(xMatch[1]) + Number(wMatch[1]));
  }
  assert.equal(rightEdges.length, 4, `${label}: expected 4 verdict badges (2 BEFORE, 2 AFTER)`);
  assert.equal(
    rightEdges[0],
    rightEdges[1],
    `${label}: BEFORE badges misaligned (${rightEdges[0]} vs ${rightEdges[1]})`,
  );
  assert.equal(
    rightEdges[2],
    rightEdges[3],
    `${label}: AFTER badges misaligned (${rightEdges[2]} vs ${rightEdges[3]})`,
  );
}

interface LotPairingRow {
  pairing: string;
  eligible: number;
  totalsPreserved: number;
  flaggedIdsChanged: number;
  shippedCustomersChanged: number;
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
    deltas: {
      totalsChanged: boolean;
      byLot: Record<string, number>;
      customersRemoved: string[];
      customersAdded: string[];
    };
  };
  census: {
    total: number;
    totalsPreserved: number;
    flaggedIdsChanged: number;
    shippedCustomersChanged: number;
    caption: string;
    shippedCustomerChange: {
      removed: string[];
      added: string[];
    };
    byCategory: Array<{ category: string; count: number }>;
    byLotPairing: LotPairingRow[];
  };
}

interface EngineExpected {
  conform: number;
  fail: number;
  indeterminate: number;
  outOfScope: number;
  inScope: number;
  totalMeasurements: number;
  baseByLot: Record<string, number>;
  corrByLot: Record<string, number>;
  baseCustomers: string[];
  corrCustomers: string[];
  removedCustomers: string[];
  addedCustomers: string[];
  censusTotal: number;
  totalsPreserved: number;
  flaggedIdsChanged: number;
  shippedCustomersChanged: number;
  byCategory: Array<{ category: string; count: number }>;
  byLotPairing: LotPairingRow[];
  caption: string;
  customerStaysLabel: string;
  customerClearedLabel: string;
}

function shortCustomerList(customers: string[]): string {
  return customers.map((c) => c.replace(/^Fictional Customer\s+/, "")).join(", ");
}

function formatCustomerDelta(removed: string[], added: string[]): string {
  if (removed.length > 0 && added.length === 0) return `${removed.join(", ")} cleared`;
  if (added.length > 0 && removed.length === 0) return `${added.join(", ")} added`;
  if (removed.length > 0 && added.length > 0) {
    return `-${removed.join(", ")} / +${added.join(", ")}`;
  }
  return "Customer review unchanged";
}

function computeEngineExpected(): EngineExpected {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const records = sampleRecords(sample);
  const calibration = records.find((row) => row.kind === "calibration" && row.data.id === sample.failureId);
  assert.ok(calibration?.kind === "calibration");

  const baselineReport = reportForCalibration(lab, calibration.data, "step");
  const correctionMap = new Map(MASS_V3_CORRECTIONS);
  const correctedMeasurements = lab.measurements.map((row) =>
    correctionMap.has(row.id) ? { ...row, value: correctionMap.get(row.id)! } : row,
  );
  const correctedReport = reportForCalibration({ ...lab, measurements: correctedMeasurements }, calibration.data, "step");

  const lots = ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"];
  const lotCounts = (report: ReturnType<typeof reportForCalibration>) =>
    Object.fromEntries(
      lots.map((lot) => [lot, report.results.filter((row) => row.lot === lot && flagged(row)).length]),
    );

  const conform = baselineReport.counts["still conforms"];
  const fail = baselineReport.counts["now fails"];
  const indeterminate = baselineReport.counts.indeterminate;
  const inScope = baselineReport.results.length;
  const totalMeasurements = lab.measurements.length;
  const outOfScope = totalMeasurements - inScope;

  const baseCustomers = baselineReport.customers.map((c) => c.customer).sort();
  const corrCustomers = correctedReport.customers.map((c) => c.customer).sort();
  const removedCustomers = baseCustomers.filter((c) => !corrCustomers.includes(c));
  const addedCustomers = corrCustomers.filter((c) => !baseCustomers.includes(c));

  const baseFlagged = baselineReport.results.filter(flagged).map((r) => r.measurementId).sort();
  const baseVerdictById = new Map(baselineReport.results.map((r) => [r.measurementId, r.overall]));
  const bal01InScope = baselineReport.results.filter((r) => r.instrumentId === "BAL-01");

  const categoryCounts = new Map<string, number>([
    ["Same individual verdicts", 0],
    ["Same flagged IDs, different verdicts", 0],
    ["Different flagged IDs, same customers", 0],
    ["Different shipped customers", 0],
  ]);
  const pairingSpecs: Array<[string, string]> = [
    ["GP-26Q2 / GP-26Q3", "Q2 ↔ Q3"],
    ["GP-26Q2 / GP-26Q4", "Q2 ↔ Q4"],
    ["GP-26Q3 / GP-26Q4", "Q3 ↔ Q4"],
  ];
  const pairingMap = new Map<string, LotPairingRow>(
    pairingSpecs.map(([key, label]) => [
      key,
      { pairing: label, eligible: 0, totalsPreserved: 0, flaggedIdsChanged: 0, shippedCustomersChanged: 0 },
    ]),
  );

  let censusTotal = 0;
  let totalsPreserved = 0;
  let flaggedIdsChanged = 0;
  let shippedCustomersChanged = 0;

  for (let i = 0; i < bal01InScope.length; i++) {
    for (let j = i + 1; j < bal01InScope.length; j++) {
      const left = bal01InScope[i];
      const right = bal01InScope[j];
      if (left.lot === right.lot) continue;

      censusTotal++;
      const swappedMeasurements = lab.measurements.map((row) =>
        row.id === left.measurementId
          ? { ...row, value: right.value }
          : row.id === right.measurementId
            ? { ...row, value: left.value }
            : row,
      );
      const report = reportForCalibration({ ...lab, measurements: swappedMeasurements }, calibration.data, "step");
      const sameTotals =
        report.counts["still conforms"] === conform &&
        report.counts["now fails"] === fail &&
        report.counts.indeterminate === indeterminate;
      const swappedFlagged = report.results.filter(flagged).map((r) => r.measurementId).sort();
      const reviewChanged = swappedFlagged.join() !== baseFlagged.join();
      const swappedCustomers = report.customers.map((c) => c.customer).sort();
      const customersChanged = swappedCustomers.join() !== baseCustomers.join();
      const verdictsChanged = report.results.some((r) => r.overall !== baseVerdictById.get(r.measurementId));

      if (sameTotals) totalsPreserved++;
      if (reviewChanged) flaggedIdsChanged++;
      if (customersChanged) shippedCustomersChanged++;

      const category = customersChanged
        ? "Different shipped customers"
        : reviewChanged
          ? "Different flagged IDs, same customers"
          : verdictsChanged
            ? "Same flagged IDs, different verdicts"
            : "Same individual verdicts";
      categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);

      const pairingKey = [left.lot, right.lot].sort().join(" / ");
      const row = pairingMap.get(pairingKey);
      assert.ok(row, `Unexpected BAL-01 pairing ${pairingKey}`);
      row.eligible++;
      if (sameTotals) row.totalsPreserved++;
      if (reviewChanged) row.flaggedIdsChanged++;
      if (customersChanged) row.shippedCustomersChanged++;
    }
  }

  return {
    conform,
    fail,
    indeterminate,
    outOfScope,
    inScope,
    totalMeasurements,
    baseByLot: lotCounts(baselineReport),
    corrByLot: lotCounts(correctedReport),
    baseCustomers,
    corrCustomers,
    removedCustomers,
    addedCustomers,
    censusTotal,
    totalsPreserved,
    flaggedIdsChanged,
    shippedCustomersChanged,
    byCategory: [...categoryCounts.entries()].map(([category, count]) => ({ category, count })),
    byLotPairing: pairingSpecs.map(([key]) => pairingMap.get(key)!),
    caption: `Swapping two readings under the same correction cannot move the totals; ${shippedCustomersChanged} of these ${censusTotal} swaps change which shipped customers need review`,
    customerStaysLabel: `Customer list stays ${shortCustomerList(baseCustomers)}`,
    customerClearedLabel: formatCustomerDelta(removedCustomers, addedCustomers),
  };
}

function validateHeroGraphics(
  expected: EngineExpected,
  census: CensusData,
  heroLedgerSvg: string,
  heroLedgerSquareSvg: string,
  swapCensusSvg: string,
  swapCensusSquareSvg: string,
): void {
  assert.deepEqual(census.amendment, ["GP-BAL01-03", "GP-BAL01-20"]);
  for (const side of [census.ledger.baseline, census.ledger.corrected]) {
    assert.equal(side.counts.conform, expected.conform);
    assert.equal(side.counts.fail, expected.fail);
    assert.equal(side.counts.indeterminate, expected.indeterminate);
    assert.equal(side.counts["out of scope"], expected.outOfScope);
    assert.equal(side.inScope, expected.inScope);
    assert.equal(side.total, expected.totalMeasurements);
  }
  assert.deepEqual(census.ledger.baseline.byLot, expected.baseByLot);
  assert.deepEqual(census.ledger.corrected.byLot, expected.corrByLot);
  assert.deepEqual(census.ledger.baseline.shippedCustomers, expected.baseCustomers);
  assert.deepEqual(census.ledger.corrected.shippedCustomers, expected.corrCustomers);
  assert.deepEqual(census.ledger.deltas.customersRemoved, expected.removedCustomers);
  assert.deepEqual(census.ledger.deltas.customersAdded, expected.addedCustomers);

  assert.equal(census.census.total, expected.censusTotal);
  assert.equal(census.census.totalsPreserved, expected.totalsPreserved);
  assert.equal(census.census.flaggedIdsChanged, expected.flaggedIdsChanged);
  assert.equal(census.census.shippedCustomersChanged, expected.shippedCustomersChanged);
  assert.equal(census.census.caption, expected.caption);
  assert.deepEqual(census.census.shippedCustomerChange, {
    removed: expected.removedCustomers,
    added: expected.addedCustomers,
  });
  assert.deepEqual(census.census.byCategory, expected.byCategory);
  assert.deepEqual(census.census.byLotPairing, expected.byLotPairing);

  assertValidSvg(heroLedgerSvg, "hero-ledger.svg", [1200, 760]);
  assertValidSvg(heroLedgerSquareSvg, "hero-ledger-1080.svg", [1080, 1080]);
  assertValidSvg(swapCensusSvg, "swap-census.svg", [1200, 760]);
  assertValidSvg(swapCensusSquareSvg, "swap-census-1080.svg", [1080, 1080]);

  assertMinTextSize(heroLedgerSquareSvg, 14, "hero-ledger-1080.svg");
  assertMinTextSize(swapCensusSquareSvg, 14, "swap-census-1080.svg");

  assertNoBannedClaims(JSON.stringify(census), "hero-ledger-census.json");
  assertNoBannedClaims(heroLedgerSvg, "hero-ledger.svg");
  assertNoBannedClaims(heroLedgerSquareSvg, "hero-ledger-1080.svg");
  assertNoBannedClaims(swapCensusSvg, "swap-census.svg");
  assertNoBannedClaims(swapCensusSquareSvg, "swap-census-1080.svg");

  const totalsStr = `${expected.conform} / ${expected.fail} / ${expected.indeterminate}`;
  const q2Shift = `${expected.baseByLot["GP-26Q2"]} → ${expected.corrByLot["GP-26Q2"]}`;
  const q4Shift = `${expected.baseByLot["GP-26Q4"]} → ${expected.corrByLot["GP-26Q4"]}`;
  const q2Delta = expected.corrByLot["GP-26Q2"] - expected.baseByLot["GP-26Q2"];
  const q4Delta = expected.corrByLot["GP-26Q4"] - expected.baseByLot["GP-26Q4"];

  for (const [label, svg] of [
    ["hero-ledger.svg", heroLedgerSvg],
    ["hero-ledger-1080.svg", heroLedgerSquareSvg],
  ] as const) {
    assertVerdictBadgesAligned(svg, label);
    const texts = extractTextNodes(svg).map((n) => n.text);
    const joined = texts.join("\n");
    for (const exactNode of [
      `Totals stay ${totalsStr} — customer notification changes`,
      totalsStr,
      `${expected.conform} conform · ${expected.fail} fail · ${expected.indeterminate} indeterminate`,
      `GP-26Q2: ${q2Shift}`,
      `GP-26Q4: ${q4Shift}`,
      expected.baseCustomers.join(", "),
      `→ ${expected.corrCustomers.join(", ")}`,
      `${q2Shift} (${q2Delta})`,
      `${q4Shift} (+${q4Delta})`,
      expected.customerClearedLabel,
    ]) {
      assert.ok(texts.includes(exactNode), `${label} missing exact <text> node: ${exactNode}`);
    }
    for (const substring of [
      `${expected.inScope} in scope, ${expected.outOfScope} out of scope`,
      `(${expected.totalMeasurements} measurements)`,
      "GP-BAL01-03 (GP-26Q2)",
      "GP-BAL01-20 (GP-26Q4)",
    ]) {
      assert.ok(joined.includes(substring), `${label} missing labelled phrase: ${substring}`);
    }
  }

  for (const [label, svg] of [
    ["swap-census.svg", swapCensusSvg],
    ["swap-census-1080.svg", swapCensusSquareSvg],
  ] as const) {
    const texts = extractTextNodes(svg).map((n) => n.text);
    const joined = texts.join("\n");

    for (const exactNode of [
      `${expected.censusTotal} cross-lot value exchanges preserve ${totalsStr}`,
      expected.caption,
      expected.customerStaysLabel,
      expected.customerClearedLabel,
      ...expected.byCategory.map((c) => String(c.count)),
      ...expected.byCategory.map((c) => `${((c.count / expected.censusTotal) * 100).toFixed(1)}%`),
    ]) {
      assert.ok(texts.includes(exactNode), `${label} missing exact <text> node: ${exactNode}`);
    }

    for (const substring of [
      `${expected.totalsPreserved} of ${expected.censusTotal} in-scope BAL-01 pairs`,
      `${expected.flaggedIdsChanged} alter flagged IDs`,
      `${expected.shippedCustomersChanged} change customer review`,
      `(${expected.totalMeasurements} measurements)`,
    ]) {
      assert.ok(joined.includes(substring), `${label} missing labelled phrase: ${substring}`);
    }

    const expectedRows: LotPairingRow[] = [
      ...expected.byLotPairing,
      {
        pairing: "All cross-lot pairs",
        eligible: expected.censusTotal,
        totalsPreserved: expected.totalsPreserved,
        flaggedIdsChanged: expected.flaggedIdsChanged,
        shippedCustomersChanged: expected.shippedCustomersChanged,
      },
    ];
    for (const row of expectedRows) {
      const idx = texts.indexOf(row.pairing);
      assert.ok(idx >= 0, `${label} missing lot-pairing row ${row.pairing}`);
      assert.deepEqual(
        texts.slice(idx, idx + 5),
        [
          row.pairing,
          String(row.eligible),
          String(row.totalsPreserved),
          String(row.flaggedIdsChanged),
          String(row.shippedCustomersChanged),
        ],
        `${label} row ${row.pairing} cells do not match engine values`,
      );
    }
  }
}

test("generate-graphics.mjs --check exits 0 and emitted artifacts match engine-derived figures without banned claims", () => {
  const expected = computeEngineExpected();

  assert.equal(expected.conform, 49);
  assert.equal(expected.fail, 8);
  assert.equal(expected.indeterminate, 8);
  assert.equal(expected.outOfScope, 6);
  assert.equal(expected.inScope, 65);
  assert.equal(expected.totalMeasurements, 71);
  assert.equal(expected.censusTotal, 151);
  assert.equal(expected.flaggedIdsChanged, 52);
  assert.equal(expected.shippedCustomersChanged, 16);
  assert.deepEqual(
    expected.byLotPairing.map((r) => [r.pairing, r.eligible, r.flaggedIdsChanged, r.shippedCustomersChanged]),
    [
      ["Q2 ↔ Q3", 39, 16, 10],
      ["Q2 ↔ Q4", 21, 8, 6],
      ["Q3 ↔ Q4", 91, 28, 0],
    ],
  );

  const output = execFileSync(process.execPath, [generatorPath, "--check"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.match(output, /Verified/i);

  const census = JSON.parse(readFileSync(censusJsonPath, "utf8")) as CensusData;
  const heroLedgerSvg = readFileSync(heroLedgerSvgPath, "utf8");
  const heroLedgerSquareSvg = readFileSync(heroLedgerSquareSvgPath, "utf8");
  const swapCensusSvg = readFileSync(swapCensusSvgPath, "utf8");
  const swapCensusSquareSvg = readFileSync(swapCensusSquareSvgPath, "utf8");

  validateHeroGraphics(
    expected,
    census,
    heroLedgerSvg,
    heroLedgerSquareSvg,
    swapCensusSvg,
    swapCensusSquareSvg,
  );
});

test("hero-graphics validation fails if any emitted figure, SVG layout invariant, or banned-claim guard is altered", () => {
  const expected = computeEngineExpected();
  const census = JSON.parse(readFileSync(censusJsonPath, "utf8")) as CensusData;
  const heroLedgerSvg = readFileSync(heroLedgerSvgPath, "utf8");
  const heroLedgerSquareSvg = readFileSync(heroLedgerSquareSvgPath, "utf8");
  const swapCensusSvg = readFileSync(swapCensusSvgPath, "utf8");
  const swapCensusSquareSvg = readFileSync(swapCensusSquareSvgPath, "utf8");

  const mutatedCounts = structuredClone(census);
  mutatedCounts.ledger.corrected.counts.conform = 50;
  assert.throws(() =>
    validateHeroGraphics(expected, mutatedCounts, heroLedgerSvg, heroLedgerSquareSvg, swapCensusSvg, swapCensusSquareSvg),
  );

  const mutatedFlaggedIds = structuredClone(census);
  mutatedFlaggedIds.census.flaggedIdsChanged = 51;
  assert.throws(() =>
    validateHeroGraphics(expected, mutatedFlaggedIds, heroLedgerSvg, heroLedgerSquareSvg, swapCensusSvg, swapCensusSquareSvg),
  );

  const mutatedPairing = structuredClone(census);
  mutatedPairing.census.byLotPairing[2].eligible = 90;
  assert.throws(() =>
    validateHeroGraphics(expected, mutatedPairing, heroLedgerSvg, heroLedgerSquareSvg, swapCensusSvg, swapCensusSquareSvg),
  );

  const mutatedCustomers = structuredClone(census);
  mutatedCustomers.ledger.corrected.shippedCustomers = ["Fictional Customer B", "Fictional Customer C"];
  assert.throws(() =>
    validateHeroGraphics(expected, mutatedCustomers, heroLedgerSvg, heroLedgerSquareSvg, swapCensusSvg, swapCensusSquareSvg),
  );

  assert.throws(() =>
    validateHeroGraphics(
      expected,
      census,
      heroLedgerSvg.replaceAll("7 → 8", "7 → 7"),
      heroLedgerSquareSvg,
      swapCensusSvg,
      swapCensusSquareSvg,
    ),
  );
  assert.throws(() =>
    validateHeroGraphics(
      expected,
      census,
      heroLedgerSvg,
      heroLedgerSquareSvg,
      swapCensusSvg.replace("49 / 8 / 8", "49 / 8 / 9"),
      swapCensusSquareSvg,
    ),
  );
  assert.throws(() =>
    validateHeroGraphics(
      expected,
      census,
      heroLedgerSvg,
      heroLedgerSquareSvg,
      swapCensusSvg.replace("52 alter flagged IDs", "51 alter flagged IDs"),
      swapCensusSquareSvg,
    ),
  );
  assert.throws(() =>
    validateHeroGraphics(
      expected,
      census,
      heroLedgerSvg,
      heroLedgerSquareSvg,
      swapCensusSvg.replace(">91<", ">90<"),
      swapCensusSquareSvg,
    ),
  );
  assert.throws(() =>
    validateHeroGraphics(
      expected,
      census,
      heroLedgerSvg,
      heroLedgerSquareSvg,
      swapCensusSvg.replace(
        "16 of these 151 swaps change which shipped customers need review",
        "Swaps cannot move totals; 16 of 151 change customers",
      ),
      swapCensusSquareSvg,
    ),
  );
  assert.throws(() =>
    validateHeroGraphics(
      expected,
      census,
      heroLedgerSvg,
      heroLedgerSquareSvg.replace('font-size="14"', 'font-size="12"'),
      swapCensusSvg,
      swapCensusSquareSvg,
    ),
  );
  assert.throws(() =>
    validateHeroGraphics(
      expected,
      census,
      `${heroLedgerSvg.replace("</svg>", "<text>certified</text></svg>")}`,
      heroLedgerSquareSvg,
      swapCensusSvg,
      swapCensusSquareSvg,
    ),
  );
  assert.throws(() =>
    validateHeroGraphics(
      expected,
      census,
      heroLedgerSvg,
      heroLedgerSquareSvg,
      swapCensusSvg.replace("</svg>", ""),
      swapCensusSquareSvg,
    ),
  );
});
