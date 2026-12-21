// Offline tests for the release claim-to-evidence checker.
// Run with: node --test scripts/check-claims.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SOURCE_DOCS,
  deriveFixtureFacts,
  extractClaims,
  findUiEvidence,
  templateEvidence,
  verifyLedger,
} from "./check-claims.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.resolve(repositoryRoot, relativePath), "utf8");
const sources = SOURCE_DOCS.map((source) => ({
  ...source,
  text: read(source.path),
}));
const claims = extractClaims();
const facts = deriveFixtureFacts();

// Labels that are not literals in forge/static or forge/ui/src because Jira,
// the manifest, shared sample names or setup check names supply them. Each
// entry is checked against its defining line.
const HOST_OR_SERVER_LABELS = new Map([
  ["Get started", { file: "forge/manifest.yml", contains: "useAsGetStarted: true" }],
  ["Containment", { file: "forge/manifest.yml", contains: "title: Containment" }],
  ["Look-back", { file: "forge/manifest.yml", contains: "title: Look-back" }],
  ["Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
  ["Lot", { file: "forge/manifest.yml", contains: "label: Lot" }],
  ["Containment look-back", { file: "forge/manifest.yml", contains: "name: Containment look-back" }],
  ["Containment → Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
  ["Apps → Sites → your site → Connected apps → Containment", { file: "forge/manifest.yml", contains: "rovo:mcp:" }],
  ["Sterilisation temperature chain (fictional)", {
    file: "shared/sample-names.ts",
    contains: 'export const THERMAL_SAMPLE_NAME = "Sterilisation temperature chain (fictional)";',
  }],
  ["App permissions", { file: "forge/src/setup.ts", contains: '"App permissions",' }],
  ["Issue links", { file: "forge/src/setup.ts", contains: '"Issue links",' }],
  ["Property write", { file: "forge/src/setup.ts", contains: '"Property write",' }],
  ["Rovo/MCP handlers", { file: "forge/src/setup.ts", contains: 'name: "Rovo/MCP handlers"' }],
]);

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function forEachMatch(pattern, callback) {
  for (const source of sources) {
    pattern.lastIndex = 0;
    for (const match of source.text.matchAll(pattern)) {
      callback({ source, match, line: lineOf(source.text, match.index) });
    }
  }
}

function assertFigure(match, expected, context) {
  assert.equal(Number(match[1]), expected, context);
}

test("fixture-derived census and baseline figures are the claimed tuple", () => {
  assert.deepEqual(
    [
      facts.census.exchanges,
      facts.census.flaggedChanged,
      facts.census.customersChanged,
      facts.sample.measurements,
      facts.sample.inScope,
      facts.sample.stillConform,
      facts.sample.nowFail,
      facts.sample.indeterminate,
    ],
    [151, 52, 16, 71, 65, 49, 8, 8],
  );
  assert.equal(facts.census.differentFlaggedIdsSameCustomers, 36);
  assert.equal(facts.census.differentShippedCustomers, 16);
  assert.equal(
    facts.census.differentFlaggedIdsSameCustomers + facts.census.differentShippedCustomers,
    facts.census.flaggedChanged,
    "52 = 36 + 16",
  );
  assert.equal(facts.sample.requireReview, 16);
  assert.equal(facts.census.categories["Same individual verdicts"], 97);
  assert.equal(facts.census.categories["Same flagged IDs, different verdicts"], 2);
});

test("documented census figures match the fixture-derived census", () => {
  forEachMatch(/\b(?:Of|of|All|all|those|Those)\s+(\d+)\s+exchanges?\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.exchanges, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+exchanges?\s+(?:preserve|keep|made)\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.exchanges, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)-exchange\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.exchanges, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+of\s+(\d+)\s+exchanges?\b/g, ({ source, match, line }) => {
    assert.equal(Number(match[1]), facts.census.customersChanged, `${source.label}:${line}`);
    assert.equal(Number(match[2]), facts.census.exchanges, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+keep\s+every\s+(?:individual\s+)?verdict\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.categories["Same individual verdicts"], `${source.label}:${line}`);
  });
  forEachMatch(/\bAll\s+(\d+)\s+keep\s+the\s+totals\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.exchanges, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+change\s+which\s+readings?\s+are\s+flagged\b/g, ({ source, match, line }) => {
    const after = source.text.slice(match.index, match.index + 90);
    const expected = /but keep the same shipped customers/i.test(after)
      ? facts.census.differentFlaggedIdsSameCustomers
      : facts.census.flaggedChanged;
    assertFigure(match, expected, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+change\s+flagged\s+readings\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.flaggedChanged, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+change\s+(?:which\s+shipped\s+customers(?:\s+need\s+review)?|the\s+shipped\s+customer\s+list)\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.customersChanged, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+change\s+verdicts\s+with\s+the\s+same\s+flagged\s+identities\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.categories["Same flagged IDs, different verdicts"], `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+(?:are\s+)?included\s+in\s+the\s+(\d+)\b/g, ({ source, match, line }) => {
    assert.equal(Number(match[1]), facts.census.customersChanged, `${source.label}:${line}`);
    assert.equal(Number(match[2]), facts.census.flaggedChanged, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+that\s+change\s+which\s+readings?\s+are\s+flagged\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.census.flaggedChanged, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\b/g, ({ source, match, line }) => {
    const context = source.text.slice(Math.max(0, match.index - 45), match.index + match[0].length + 45);
    if (/Old sample values|README\.md:70-72/.test(context)) return;
    const figures = [Number(match[1]), Number(match[2]), Number(match[3])];
    const allowed = [
      [facts.sample.stillConform, facts.sample.nowFail, facts.sample.indeterminate],
      [facts.julyPreview.stillConform, facts.julyPreview.nowFail, facts.julyPreview.indeterminate],
      [facts.census.exchanges, facts.census.flaggedChanged, facts.census.customersChanged],
    ];
    assert.ok(
      allowed.some((expected) => expected.every((value, index) => value === figures[index])),
      `${source.label}:${line}: unexpected figure triple ${figures.join(" / ")}`,
    );
  });
});

test("documented mass-v3 baseline figures match the fixture", () => {
  forEachMatch(/\b(\d+)\s+measurements?\b/g, ({ source, match, line }) => {
    const before = source.text.slice(Math.max(0, match.index - 25), match.index);
    const after = source.text.slice(match.index, match.index + 55);
    if (/\*{0,2}Import\s*$|ready to import/i.test(before) || /^\d+\s+measurements\s+(?:\*{0,2}ready|ready to import)/i.test(after)) return;
    const expected = /^\d+\s+measurements\s+in\s+scope\b/i.test(after)
      ? facts.sample.inScope
      : facts.sample.measurements;
    assertFigure(match, expected, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+in\s+scope\b/g, ({ source, match, line }) => {
    assertFigure(match, facts.sample.inScope, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+of\s+(\d+)\s+(?:engine\s+)?reference\s+rows\b/g, ({ source, match, line }) => {
    assert.equal(Number(match[1]), facts.sample.measurements, `${source.label}:${line}`);
    assert.equal(Number(match[2]), facts.sample.measurements, `${source.label}:${line}`);
  });
  forEachMatch(/\b(\d+)\s+(?:still\s+)?conform(?:s|ing)?\b/g, ({ source, match, line }) => {
    const after = source.text.slice(match.index, match.index + 70);
    const expected = /4\s+(?:failing|now fail).*?(?:7\s+indeterminate|none indeterminate)/is.test(after)
      ? (/none indeterminate/i.test(after) ? facts.thermal.stillConform : facts.julyPreview.stillConform)
      : facts.sample.stillConform;
    assertFigure(match, expected, `${source.label}:${line} ${match[0]}`);
  });
  forEachMatch(/\b(\d+)\s+(?:now\s+)?fail(?:s|ing)?\b/g, ({ source, match, line }) => {
    const after = source.text.slice(match.index, match.index + 70);
    const before = source.text.slice(Math.max(0, match.index - 35), match.index);
    const expected = /none indeterminate/i.test(after)
      ? facts.thermal.nowFail
      : /(?:54\s+conform|7\s+indeterminate)/i.test(after) || /54\s+conforming[^.]*$/i.test(before)
        ? facts.julyPreview.nowFail
        : facts.sample.nowFail;
    assertFigure(match, expected, `${source.label}:${line} ${match[0]}`);
  });
  forEachMatch(/\b(\d+)\s+indeterminate\b/g, ({ source, match, line }) => {
    const around = source.text.slice(Math.max(0, match.index - 35), match.index + 55);
    const expected = /54\s+conform|4\s+(?:failing|now fail)/i.test(around)
      ? facts.julyPreview.indeterminate
      : facts.sample.indeterminate;
    assertFigure(match, expected, `${source.label}:${line} ${match[0]}`);
  });
  forEachMatch(/\b(\d+)\s+(?:results?\s+|measurements?\s+|readings?\s+)?(?:still\s+)?(?:need(?:s|ing)?|requir(?:e|es|ing))\s+review\b/gi, ({ source, match, line }) => {
    const beforeRaw = source.text.slice(Math.max(0, match.index - 160), match.index);
    const sentenceStart = Math.max(
      beforeRaw.lastIndexOf(". "),
      beforeRaw.lastIndexOf(".\n"),
      beforeRaw.lastIndexOf("? "),
      beforeRaw.lastIndexOf("! "),
    );
    const before = sentenceStart >= 0 ? beforeRaw.slice(sentenceStart + 2) : beforeRaw;
    const afterRaw = source.text.slice(match.index, match.index + match[0].length + 120);
    const sentenceEnd = afterRaw.search(/[.!?]\s/);
    const after = sentenceEnd >= 0 ? afterRaw.slice(0, sentenceEnd + 1) : afterRaw;
    const around = before + after;
    if (/\b(?:GP-26Q[1-4]|ST-26\d\d)\b/.test(before)) return;
    const expected = /21\s+still\s+conform|4\s+now\s+fail|REF-PRT|thermal/i.test(around)
      ? facts.thermal.requireReview
      : /14\s+July|July|54\s+conform|4\s+failing|7\s+indeterminate/i.test(around)
        ? facts.julyPreview.requireReview
        : facts.sample.requireReview;
    assertFigure(match, expected, `${source.label}:${line} ${match[0]}`);
  });
});

test("film copy spelled numbers use word boundaries and match the fixture", () => {
  const copy = sources.find((source) => source.label === "film-kit/copy.json");
  assert.ok(copy, "film copy is present");
  const cues = JSON.parse(copy.text).srt.cues.map((cue) => cue.lines.join(" "));
  const values = new Map([
    ["two", 2], ["four", 4], ["eight", 8], ["eleven", 11], ["sixteen", 16],
    ["forty-nine", 49], ["fifty-two", 52], ["sixty-five", 65],
  ]);
  const wordPattern = ["two", "four", "eight", "eleven", "sixteen", "forty-nine", "fifty-two", "sixty-five"]
    .sort((left, right) => right.length - left.length)
    .join("|");
  const boundary = String.fromCharCode(92) + "b";
  const parseWordsOnly = (text) => [
    ...text.matchAll(new RegExp(`${boundary}(?:${wordPattern})${boundary}`, "gi")),
  ].map((match) => values.get(match[0].toLowerCase()));
  const parseNumbers = (text) => [
    ...text.matchAll(new RegExp(boundary + "(?:[0-9]+|" + wordPattern + ")" + boundary, "gi")),
  ].map((match) => /^\d+$/.test(match[0]) ? Number(match[0]) : values.get(match[0].toLowerCase()));
  assert.equal(/\beight\b/.test("eighteen"), false, "word matching respects word boundaries");
  assert.equal(/\b16\b/.test("160"), false, "number matching respects word boundaries");
  const heroIndex = cues.findIndex((cue) => /measurements are in scope/i.test(cue));
  assert.ok(heroIndex >= 0, "hero measurement cue exists");
  const hero = [cues[heroIndex], cues[heroIndex + 1]].join(" ");
  assert.deepEqual(parseWordsOnly(hero), [
    facts.sample.inScope,
    facts.sample.stillConform,
    facts.sample.nowFail,
    facts.sample.indeterminate,
  ]);
  const totals = cues.find((cue) => /Same totals:/i.test(cue));
  assert.ok(totals, "same totals cue exists");
  assert.deepEqual(parseWordsOnly(totals), [
    facts.sample.stillConform,
    facts.sample.nowFail,
    facts.sample.indeterminate,
  ]);
  const preview = cues.find((cue) => /review drops from/i.test(cue));
  assert.ok(preview, "July preview cue exists");
  assert.deepEqual(parseWordsOnly(preview), [facts.sample.requireReview, facts.julyPreview.requireReview]);
  const census = cues.find((cue) => /change which shipped customers need review/i.test(cue));
  assert.ok(census, "census cue exists");
  assert.deepEqual(parseNumbers(census), [facts.census.customersChanged, facts.census.exchanges]);
});

test("quoted UI strings and button labels are present in forge/static or forge/ui/src", () => {
  const labels = claims.filter((claim) => claim.kind === "quoted UI string" || claim.kind === "button label");
  assert.ok(labels.length > 0, "release documents contain UI labels");
  for (const claim of labels) {
    if (findUiEvidence(claim.claim).length > 0) continue;
    const host = HOST_OR_SERVER_LABELS.get(claim.claim);
    assert.ok(
      host,
      `${claim.source}:${claim.line}: ${JSON.stringify(claim.claim)} is absent from forge/static and forge/ui/src`,
    );
    assert.ok(
      read(host.file).includes(host.contains),
      `${claim.source}:${claim.line}: ${JSON.stringify(claim.claim)} is missing ${host.contains} in ${host.file}`,
    );
  }
  assert.equal(
    findUiEvidence("Not a real Containment label 92731").length,
    0,
    "an unknown UI label does not resolve",
  );
});

test("template-built UI labels follow the rehearsal test template pattern", () => {
  const panel = read("forge/ui/src/Panel.tsx");
  assert.match(panel, /<Heading>Look-back: \{report\.failure\.instrumentId\}<\/Heading>/);
  assert.ok(
    findUiEvidence("Look-back: REF-100G").some((location) => location.startsWith("forge/ui/src/Panel.tsx:")),
    "Look-back heading template matches the rendered heading",
  );
  assert.match(panel, /Jira status \{lot\.status\}\./);
  assert.ok(
    findUiEvidence("Jira status Done.").some((location) => location.startsWith("forge/ui/src/Panel.tsx:")),
    "Jira status template matches the rendered status",
  );
  const admin = read("forge/static/admin.ts");
  assert.ok(
    admin.includes('`${check.name}: ${check.ok ? "passed" : "needs attention"}`'),
    "Self-test result template is present",
  );
  assert.ok(
    findUiEvidence("Reference arithmetic: passed").some((location) => location.startsWith("forge/static/admin.ts:")),
    "Self-test result template matches Reference arithmetic: passed",
  );
  const lab = read("forge/ui/src/Lab.tsx");
  assert.match(lab, /Import \{preview\.length\} measurements/);
  assert.ok(
    templateEvidence("Import 2 measurements").some((location) => location.startsWith("forge/ui/src/Lab.tsx:")),
    "Import measurements template matches the rendered button",
  );
});

test("generated claims-evidence ledger is current", () => {
  const result = verifyLedger();
  assert.equal(
    result.stale,
    false,
    "docs/release/claims-evidence.md is stale; run node scripts/check-claims.mjs --write",
  );
  assert.ok(result.claims.length > 0, "the ledger contains claims");
  assert.equal(
    result.unproven.length,
    0,
    `unproven claims remain: ${result.unproven.map((claim) => `${claim.source}:${claim.line}`).join(", ")}`,
  );
});
