// Offline tests for the release claim-to-evidence checker.
// Run with: node --test scripts/check-claims.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LEDGER_PATH,
  deriveFixtureFacts,
  findUiEvidence,
  verifyAll,
} from "./check-claims.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.resolve(repositoryRoot, relativePath), "utf8");

test("fixture-derived census and baseline figures are the claimed tuple", () => {
  const facts = deriveFixtureFacts();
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
  assert.equal(facts.census.categories["Same individual verdicts"], 97);
  assert.equal(facts.census.differentFlaggedIdsSameCustomers, 36);
  assert.equal(facts.census.differentShippedCustomers, 16);
  assert.equal(
    facts.census.differentFlaggedIdsSameCustomers + facts.census.differentShippedCustomers,
    facts.census.flaggedChanged,
    "52 = 36 + 16",
  );
  assert.equal(facts.census.categories["Same flagged IDs, different verdicts"], 2);
  assert.equal(facts.sample.requireReview, 16);
  assert.equal(facts.julyPreview.requireReview, 11);
  assert.deepEqual(
    [facts.thermal.records, facts.thermal.measurements, facts.thermal.stillConform, facts.thermal.nowFail, facts.thermal.requireReview],
    [13, 25, 21, 4, 4],
  );
  assert.equal(facts.thermal.pinnedReview, 0);
  assert.equal(facts.sample.reviewScope.blanket.shippedCustomers, 3);
  assert.equal(facts.corrected.reviewScope.evidenceDirected.shippedCustomers, 1);
});

test("release documents, key claims table and staging receipts verify at this head", () => {
  const result = verifyAll();
  assert.deepEqual(
    result.violations,
    [],
    result.violations.map((violation) => `${violation.source}: ${violation.kind}: ${violation.claim ?? ""} ${violation.message}`).join("\n"),
  );
  assert.equal(result.ok, true);
  assert.ok(result.counts.numbers > 300, "numbers are compared with runtime values");
  assert.equal(result.counts.numbers, result.counts.numberTokens, "every extracted number has a value comparison rule");
  assert.ok(result.counts.buttonLabels > 500, "labels are checked against exact UI literals");
  assert.ok(result.counts.keyClaims >= 20 && result.counts.keyClaims <= 30, "curated key claims table has about 20 rows");
  assert.equal(result.counts.tests, 22, "key claims name existing test titles");
  assert.equal(result.counts.receipts, 3, "live receipts are named in the key claims table");
  assert.equal(result.proven.some((claim) => claim.kind === "behaviour claim"), false, "no keyword behaviour proof is reported");
  assert.equal(existsSync(path.resolve(repositoryRoot, LEDGER_PATH)), false, "generated claims ledger is removed");
});

test("key claims table rejects a missing test title, a wrong number and an unmeasured staging phrase", () => {
  const source = read("docs/release/key-claims.md");
  const missingTitle = verifyAll({
    overlays: new Map([["docs/release/key-claims.md", source.replace("test: every figure in the table is recomputed from the engine", "test: no such test title exists")]]),
  });
  assert.equal(missingTitle.ok, false);
  assert.ok(missingTitle.violations.some((violation) => /named test title not found/.test(violation.message)));

  const wrongNumber = verifyAll({
    overlays: new Map([["docs/release/key-claims.md", source.replace("The mass-v3 sample has 71 measurements", "The mass-v3 sample has 72 measurements")]]),
  });
  assert.equal(wrongNumber.ok, false);
  assert.ok(wrongNumber.violations.some((violation) => /do not match runtime values/.test(violation.message)));

  const noStagingPhrase = verifyAll({
    overlays: new Map([["docs/release/key-claims.md", source.replace("Measured on staging candidate 7, 19 Dec 2026, the warm panel load took about 5 seconds after Jira rendered.", "The warm panel load took about 5 seconds after Jira rendered.")]]),
  });
  assert.equal(noStagingPhrase.ok, false);
  assert.ok(noStagingPhrase.violations.some((violation) => /Measured on staging/.test(violation.message)));
});

test("UI labels require exact literals and full rendered template forms", () => {
  assert.ok(findUiEvidence("Preview the investigation").some((proof) => proof.startsWith("UI literal in ")));
  assert.ok(findUiEvidence("Approve release").length > 0);
  assert.ok(findUiEvidence("Lab settings").length > 0);
  assert.deepEqual(findUiEvidence("Preview the inquiry"), []);
  assert.deepEqual(findUiEvidence("Preview and auto-release"), []);
  assert.deepEqual(findUiEvidence("Lab dashboard"), []);
  assert.deepEqual(findUiEvidence("Not a real Containment label 92731"), []);

  assert.ok(findUiEvidence("Look-back: REF-100G").length > 0, "full rendered look-back heading");
  assert.ok(findUiEvidence("Look-back: REF-PRT").length > 0, "full rendered thermal look-back heading");
  assert.deepEqual(findUiEvidence("Look-back: REF-100X"), [], "unrendered placeholder value does not match");
  assert.ok(findUiEvidence("Preview 03 ↔ 20").length > 0, "full rendered preview label");
  assert.deepEqual(findUiEvidence("Preview 03 ↔ 99"), [], "unknown suffix does not match");
  assert.ok(findUiEvidence("Open failed calibration <KEY>").length > 0, "documented rendered template form");
  assert.deepEqual(findUiEvidence("Open failed calibration anything"), []);
});

test("every review mutation stays red without a write escape", () => {
  const mutations = [
    ["a", "docs/release/devpost-draft.md", "16 change which shipped customers need review", "17 change which shipped customers need review", "number/count"],
    ["a2", "docs/release/devpost-draft.md", "300 randomized local recovery sequences", "302 randomized local recovery sequences", "number/count"],
    ["a3", "docs/release/devpost-draft.md", "150 human holders", "151 human holders", "number/count"],
    ["b", "docs/release/judge-guide-final.md", "**Preview the investigation**", "**Preview the inquiry**", "button label"],
    ["b2", "docs/release/judge-guide-final.md", "**Lab settings**", "**Lab dashboard**", "button label"],
    ["c", "forge/ui/src/Panel.tsx", "<p>Held by the fictional sample technician.</p>", "", "quoted string"],
    ["c2", "forge/ui/src/Panel.tsx", '"Release requirements are outstanding."', '"Release is blocked."', "quoted string"],
    ["d", "docs/release/judge-guide-final.md", "71 measurements", "72 measurements", "number/count"],
    ["d2", "docs/release/bonus-writeups.md", "Hero figures unchanged: 71", "Hero figures unchanged: 72", "number/count"],
    ["d3", "docs/release/devpost-draft.md", "full 71-row export", "full 72-row export", "number/count"],
    ["e", "docs/release/devpost-draft.md", "In the fictional investigation, a reference weight was 80 mg high.", "In the fictional investigation, a reference weight was 80 mg high. Containment emails the drafted customer notice to the affected customer automatically.", "unsupported-claim"],
    ["e2", "docs/release/devpost-draft.md", "In the fictional investigation, a reference weight was 80 mg high.", "In the fictional investigation, a reference weight was 80 mg high. The release gate lets any Jira user release a held lot without a second-person approval.", "unsupported-claim"],
    ["f", "docs/release/devpost-draft.md", "**What the correction changed**", "**What the fix altered**", "button label"],
    ["g", "docs/release/devpost-draft.md", "across four lots and three shipped customers", "across four lots and two shipped customers", "number/count"],
    ["i", "docs/release/devpost-draft.md", "is not a regulatory certification", "is a regulatory certification", "required-sentence"],
    ["j", "docs/release/judge-guide-final.md", "**Approve release**", "**Preview and auto-release**", "button label"],
  ];
  for (const [id, file, from, to, expectedKind] of mutations) {
    const original = read(file);
    assert.ok(original.includes(from), `mutation ${id} target text exists in ${file}`);
    const mutated = original.replace(from, to);
    assert.notEqual(mutated, original, `mutation ${id} changes ${file}`);
    const result = verifyAll({ overlays: new Map([[file, mutated]]) });
    assert.equal(result.ok, false, `mutation ${id} must stay red`);
    assert.ok(
      result.violations.some((violation) => violation.kind === expectedKind),
      `mutation ${id} reports ${expectedKind}: ${result.violations.map((violation) => violation.kind).join(", ")}`,
    );
  }
});

test("missing film-kit is skipped with a notice instead of crashing", () => {
  const result = verifyAll({ missing: new Set(["../film-kit/copy.json"]) });
  assert.equal(result.ok, true, result.violations.map((violation) => violation.message).join("\n"));
  assert.equal(result.violations.length, 0);
  assert.ok(result.notices.some((notice) => /film-kit\/copy\.json is not present; film copy checks skipped/.test(notice)));
  assert.ok(result.notices.some((notice) => /film-kit not present/.test(notice)));
});

test("--write is rejected and no generated ledger is written", () => {
  const cli = path.resolve(repositoryRoot, "scripts/check-claims.mjs");
  const result = spawnSync(process.execPath, [cli, "--write"], { cwd: repositoryRoot, encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--write was removed/);
  assert.equal(existsSync(path.resolve(repositoryRoot, LEDGER_PATH)), false);
  const clean = spawnSync(process.execPath, [cli], { cwd: repositoryRoot, encoding: "utf8" });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /violations: 0/);
});

test("receipted live facts are restored, measured on staging, and smooth wording is in place", () => {
  const guide = read("docs/release/judge-guide.md");
  assert.ok(guide.includes("The trigger lease fix was verified on staging candidate 7, 19 Dec 2026; measured on staging, the warm panel load took about 5 seconds after Jira rendered."));
  assert.ok(guide.includes("Before this self-healing was added, first open needed several clicks of Retry over about two minutes, measured on staging candidate 1, 19 Dec 2026."));
  assert.ok(guide.includes("`Teamwork Graph: two links away`; the line above the candidates reads"));
  assert.equal(guide.includes("; The line above"), false);

  const readme = read("docs/release/readme-proposed-changes.md");
  assert.ok(readme.includes("Allow time for the four steps; measured on staging candidate 2, 19 Dec 2026, the walkthrough took about two minutes to the step 4 stop."));
  assert.equal(readme.includes("not separately timed"), false);

  const receipts = read("docs/validation/live-receipts.md");
  assert.match(receipts, /R1-first-open-retry \| candidate 1 \| 19 Dec 2026 \|[^|]*\| 2 min \|/);
  assert.match(receipts, /R2-walkthrough-step4 \| candidate 2 \| 19 Dec 2026 \|[^|]*\| 2 min \|/);
  assert.match(receipts, /R7-warm-panel-load \| candidate 7 \| 19 Dec 2026 \|[^|]*\| 5 s \|/);
});
