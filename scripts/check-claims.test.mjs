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
    ["a", "docs/release/devpost-draft.md", "and 16 change which shipped customers need review", "and 17 change which shipped customers need review", "number/count"],
    ["a2", "docs/release/devpost-draft.md", "and 300 randomized local recovery sequences", "and 302 randomized local recovery sequences", "number/count"],
    ["a3", "docs/release/devpost-draft.md", "150 human holders were refused", "151 human holders were refused", "number/count"],
    ["b", "docs/release/judge-guide-final.md", "Choose **Preview the investigation**, then", "Choose **Preview the inquiry**, then", "button label"],
    ["b2", "docs/release/judge-guide-final.md", "opening the **Lab settings** page", "opening the **Lab dashboard** page", "button label"],
    ["c", "forge/ui/src/Panel.tsx", "<p>Held by the fictional sample technician.</p>", "<p>Held by a sample holder.</p>", "quoted string"],
    ["c2", "forge/ui/src/Panel.tsx", '? "Release requirements are outstanding."', '? "Release is blocked."', "quoted string"],
    ["d", "docs/release/judge-guide-final.md", "`Look-back: REF-100G`, 71 measurements", "`Look-back: REF-100G`, 72 measurements", "number/count"],
    ["d2", "docs/release/bonus-writeups.md", "Hero figures unchanged: 71, 65,", "Hero figures unchanged: 72, 65,", "number/count"],
    ["d3", "docs/release/devpost-draft.md", "full 71-row export", "full 72-row export", "number/count"],
    ["e", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. Containment emails the drafted customer notice to the affected customer automatically.", "unsupported-claim"],
    ["e2", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. The release gate lets any Jira user release a held lot without a second-person approval.", "unsupported-claim"],
    ["f", "docs/release/devpost-draft.md", "under **What the correction changed**", "under **What the fix altered**", "button label"],
    ["g", "docs/release/devpost-draft.md", "across four lots and three shipped customers", "across four lots and two shipped customers", "number/count"],
    ["i", "docs/release/devpost-draft.md", "and is not a regulatory certification.", "and is a regulatory certification.", "required-sentence"],
    ["j", "docs/release/judge-guide-final.md", "choose **Approve release**", "choose **Preview and auto-release**", "button label"],
    ["k1", "docs/release/key-claims.md", "completed 302 of 302 runs", "completed 300 of 302 runs", "key-claims"],
    ["k2", "docs/release/key-claims.md", "holds 34 judge questions", "holds 35 judge questions", "key-claims"],
    ["k3", "docs/release/key-claims.md", "the warm panel load took about 5 seconds", "the warm panel load took about 4 seconds", "key-claims"],
    ["k4", "docs/release/key-claims.md", "With a QA approver group set, only a group member can approve release from the lot panel. |", "With a QA approver group set, any Jira user can approve release from the lot panel. |", "key-claims"],
    ["k5", "docs/release/key-claims.md", "| test: seeded interruption and recovery sequences keep release safety invariants |", "| test: the slow-load line appears after 8 s with no data and disappears when data arrives |", "key-claims"],
    ["t1", "forge/test/containment.test.ts", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release proceeds\", async", "key-claims"],
    ["t2", "forge/test/containment.test.ts", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async", "test.skip(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async", "key-claims"],
    ["t3", "forge/test/containment.test.ts", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", { skip: true }, async", "key-claims"],
    ["x1", "docs/release/bonus-writeups.md", "puts 34 judge-style questions", "puts 35 judge-style questions", "number/count"],
    ["x2", "docs/release/judge-guide-final.md", "It seeds 25 temperature readings", "It seeds 26 temperature readings", "number/count"],
    ["x3", "docs/release/judge-guide.md", "16 change which shipped", "17 change which shipped", "number/count"],
    ["x4", "docs/release/judge-guide.md", "restores 49 / 8 / 8 and 16", "restores 49 / 8 / 8 and 17", "number/count"],
    ["x5", "docs/release/bonus-writeups.md", "22 work items including", "23 work items including", "number/count"],
    ["x6", "docs/release/devpost-draft.md", "lines 29 and 43, then swapping", "lines 29 and 44, then swapping", "number/count"],
    ["x7", "docs/release/devpost-draft.md", "| 03 ↔ 17 | Totals stay 49 / 8 / 8;", "| 03 ↔ 17 | Totals stay 54 / 4 / 7;", "number/count"],
    ["x8", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. Containment automatically sends the customer notice to the affected customer.", "unsupported-claim"],
    ["x9", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. Any Jira user can release a held lot on their own.", "unsupported-claim"],
    ["x10", "docs/validation/live-receipts.md", "| 5 s |", "| 6 s |", "number/count"],
    ["x11", "docs/release/judge-guide.md", "staging candidate 7, 19 Dec 2026; measured on staging", "staging candidate 8, 19 Dec 2026; measured on staging", "number/count"],
    ["x12", "docs/release/readme-proposed-changes.md", "measured on staging candidate 2, 19 Dec 2026, the walkthrough", "measured on staging candidate 3, 19 Dec 2026, the walkthrough", "number/count"],
    ["x13", "docs/validation/live-receipts.md", "| R7-warm-panel-load | candidate 7 |", "| R7-warm-panel-load | candidate 8 |", "key-claims"],
    ["x15", "docs/release/judge-guide.md", "The Self-test row is not an access diagnosis", "The Self-test row is an access diagnosis", "unsupported-claim"],
    ["x16", "docs/release/readme-proposed-changes.md", "handler row is not a chat check.", "handler row is a chat check.", "unsupported-claim"],
    ["s1", "forge/test/recovery-fuzz.test.ts", "const SEQUENCE_COUNT = 300;", "const SEQUENCE_COUNT = 301;", "number/count"],
    ["s2", "forge/ui/src/App.tsx", "const PANEL_RETRY_DELAYS = [2000, 4000, 8000] as const;", "const PANEL_RETRY_DELAYS = [2000, 5000, 8000] as const;", "number/count"],
    ["s3", "docs/validation/swap-lifecycle.md", "| Human holders refused self-approval on non-preset exchanges | 150 |", "| Human holders refused self-approval on non-preset exchanges | 149 |", "lifecycle-evidence"],
    ["s5", "forge/test/error-surface.test.ts", "    sql: 56,", "    sql: 57,", "number/count"],
    ["s7", "forge/ui/src/graph.ts", "export const GRAPH_ITEMS = 200;", "export const GRAPH_ITEMS = 100;", "number/count"],
  ];
  for (const [id, file, from, to, expectedKind] of mutations) {
    const original = read(file);
    assert.equal(original.split(from).length - 1, 1, `mutation ${id} target text occurs once in ${file}`);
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

test("readme lane wording shapes do not create false reds", () => {
  const readme = [
    "# Proposed README for Containment",
    "",
    "Items that still need a receipt are marked \"pending live proof\" and described under \"How it works\".",
    "",
    "`cd forge && npm test` and `cd bench-rehearsal && npm test` stay inline.",
    "",
    "97 exchanges keep the same individual verdicts. In total, 52 exchanges (36 + 16) change which measurements require review, and all 151 keep the totals of 49 / 8 / 8.",
    "",
    "The lifecycle recorded 302 of 302 runs completed; B withdrawals were accepted in 16 of 151 runs and refused in 135 of 151 runs in each action order, or 32 accepted and 270 refused across the 302 runs. The other 150 exchange pairs need a second person.",
    "",
    "Inline `UNLICENSED` and `Transition` are not UI claims.",
  ].join("\n");
  const result = verifyAll({ overlays: new Map([["docs/release/readme-proposed-changes.md", readme]]) });
  assert.deepEqual(
    result.violations,
    [],
    result.violations.map((violation) => `${violation.source}:${violation.line}: ${violation.kind}: ${violation.claim ?? ""} ${violation.message}`).join("\n"),
  );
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
  assert.ok(guide.includes("uses 56 SQL statements and 30 Jira requests (15 as the app, 15 as the user)"));
  assert.ok(guide.includes("`Teamwork Graph: two links away`; the line above the candidates reads"));
  assert.equal(guide.includes("; The line above"), false);

  const readme = read("docs/release/readme-proposed-changes.md");
  assert.ok(readme.includes("Allow time for the four steps; measured on staging candidate 2, 19 Dec 2026, the walkthrough took about two minutes to the step 4 stop on an older build, which failed at step 4 before the refusal was fixed; time the current flow in Install Test 2."));
  assert.ok(readme.includes("Keep the 56 SQL statement and 30 Jira request comparison (15 as the app, 15 as the user)"));
  assert.equal(readme.includes("not separately timed"), false);

  const checklist = read("docs/release/judge-guide-final-owner-checklist.md");
  assert.ok(checklist.includes("Keep the 56 SQL statement and 30 Jira request count (15 as the app, 15 as the user)"));

  const receipts = read("docs/validation/live-receipts.md");
  assert.match(receipts, /R1-first-open-retry \| candidate 1 \| 19 Dec 2026 \|[^|]*\| 2 min \|/);
  assert.match(receipts, /R2-walkthrough-step4 \| candidate 2 \| 19 Dec 2026 \|[^|]*\| 2 min \|/);
  assert.match(receipts, /R7-warm-panel-load \| candidate 7 \| 19 Dec 2026 \|[^|]*\| 5 s \|/);
});
