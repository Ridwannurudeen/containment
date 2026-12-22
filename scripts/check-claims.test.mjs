// Offline tests for the release claim-to-evidence checker.
// Run with: node --test scripts/check-claims.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LEDGER_PATH,
  RECEIPT_BUILD,
  deriveFixtureFacts,
  findUiEvidence,
  verifyAll,
} from "./check-claims.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.resolve(repositoryRoot, relativePath), "utf8");

// Frozen copies of the two judge-facing documents keep the mutation and
// planned-edit suite stable while the live documents are reworded freely.
// They are applied through overlays, so the live docs still go through the
// number, label, quote, key-claim phrase, deny-list and lifecycle checks.
const FROZEN_DOCS = new Set(["docs/release/devpost-draft.md", "docs/release/judge-guide-final.md"]);
const frozenFixture = (file) => `scripts/fixtures/${path.basename(file)}`;
const readSource = (file) => (FROZEN_DOCS.has(file) ? read(frozenFixture(file)) : read(file));

function verifyWithDiskMutation(file, mutated) {
  const full = path.resolve(repositoryRoot, file);
  const original = readFileSync(full, "utf8");
  try {
    writeFileSync(full, mutated);
    return verifyAll();
  } finally {
    writeFileSync(full, original);
  }
}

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
  assert.ok(result.counts.buttonLabels > 450, "labels are checked against exact UI literals");
  assert.ok(result.counts.keyClaims >= 20 && result.counts.keyClaims <= 30, "curated key claims table has about 20 rows");
  assert.equal(result.counts.tests, 23, "key claims name existing test titles");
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
    ["d3", "docs/release/devpost-draft.md", "full 71-row export", "full 72-row export", "number/count"],
    ["e", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. Containment emails the drafted customer notice to the affected customer automatically.", "guarded-sentence"],
    ["e2", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. The release gate lets any Jira user release a held lot without a second-person approval.", "guarded-sentence"],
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
    ["x2", "docs/release/judge-guide-final.md", "It seeds 25 temperature readings", "It seeds 26 temperature readings", "number/count"],
    ["x3", "docs/release/judge-guide.md", "16 change which shipped", "17 change which shipped", "number/count"],
    ["x4", "docs/release/judge-guide.md", "restores 49 / 8 / 8 and 16", "restores 49 / 8 / 8 and 17", "number/count"],
    ["x6", "docs/release/devpost-draft.md", "lines 29 and 43, then swapping", "lines 29 and 44, then swapping", "number/count"],
    ["x7", "docs/release/devpost-draft.md", "| 03 ↔ 17 | Totals stay 49 / 8 / 8;", "| 03 ↔ 17 | Totals stay 54 / 4 / 7;", "number/count"],
    ["x8", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. Containment automatically sends the customer notice to the affected customer.", "guarded-sentence"],
    ["x9", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. Any Jira user can release a held lot on their own.", "guarded-sentence"],
    ["x10", "docs/validation/live-receipts.md", "| 5 s |", "| 6 s |", "number/count"],
    ["x11", "docs/release/judge-guide.md", "staging candidate 7, 19 Dec 2026; measured on staging", "staging candidate 8, 19 Dec 2026; measured on staging", "number/count"],
    ["x13", "docs/validation/live-receipts.md", "| R7-warm-panel-load | candidate 7 |", "| R7-warm-panel-load | candidate 8 |", "key-claims"],
    ["x15", "docs/release/judge-guide.md", "The Self-test row is not an access diagnosis", "The Self-test row is an access diagnosis", "guarded-sentence"],
    ["imp1", "docs/validation/impact-measure.md", "| Jira work items, total | 12 | 1 + 5 + 4 + 2 |", "| Jira work items, total | 13 | 1 + 5 + 4 + 2 |", "number/count"],
    ["imp2", "docs/validation/impact-measure.md", "has to consult 12 Jira work items", "has to consult 13 Jira work items", "number/count"],
    ["imp3", "docs/validation/impact-measure.md", "| Measurement rows | 71 | Forge SQL, 65 in scope;", "| Measurement rows | 72 | Forge SQL, 65 in scope;", "number/count"],
    ["imp4", "docs/validation/impact-measure.md", "| Measurement rows | 71 | Forge SQL, 65 in scope;", "| Measurement rows | 71 | Forge SQL, 66 in scope;", "number/count"],
    ["imp5", "docs/validation/impact-measure.md", "the failed record brings the calibration records to 8", "the failed record brings the calibration records to 9", "number/count"],
    ["s1", "forge/test/recovery-fuzz-seed.ts", "export const SEQUENCE_COUNT = 300;", "export const SEQUENCE_COUNT = 301;", "number/count"],
    ["s2", "forge/ui/src/App.tsx", "const PANEL_RETRY_DELAYS = [2000, 4000, 8000] as const;", "const PANEL_RETRY_DELAYS = [2000, 5000, 8000] as const;", "number/count"],
    ["s3", "docs/validation/swap-lifecycle.md", "| Human holders refused self-approval on non-preset exchanges | 150 |", "| Human holders refused self-approval on non-preset exchanges | 149 |", "lifecycle-evidence"],
    ["s5", "forge/test/error-surface.test.ts", "  assert.deepEqual(w.counts(), {\n    sql: 35,", "  assert.deepEqual(w.counts(), {\n    sql: 34,", "number/count"],
    ["n1", "docs/release/devpost-draft.md", "It compares the two readings without saving anything or requiring workflow configuration.", "It compares the two readings without saving anything or requiring workflow configuration. Containment emails the drafted customer notice to the affected customer automatically.", "guarded-sentence"],
    ["n2", "docs/release/judge-guide-final.md", "both run in memory before setup.", "both run in memory before setup. Any Jira user can then release a held lot on their own.", "guarded-sentence"],
    ["n3", "docs/release/devpost-draft.md", "so agreement with the engine shows internal consistency, not independent validation.", "so agreement with the engine is independent validation.", "guarded-sentence"],
    ["n5", "docs/validation/swap-experiment.md", "**151 pairs preserving the verdict totals, 52 changing", "**153 pairs preserving the verdict totals, 54 changing", "number/count"],
    ["n15", "docs/release/judge-guide-final.md", "`Look-back: REF-100G`, 71 measurements", "`Look-back: REF-100G`, seventy-two measurements", "number/count"],
    ["n16", "docs/release/judge-guide.md", "## If you see X, do Y", "## If you see X, do something", "guarded-sentence"],
    ["n16r", "docs/release/scope-and-limits.md", "it is not a live Jira result.", "it is a live Jira result.", "guarded-sentence"],
    ["n16e", "docs/release/evidence.md", "it is not a live Jira result.", "it is a live Jira result.", "guarded-sentence"],
    ["n6", "forge/test/containment.test.ts", "  assert.equal(view.approved, true);\n  assert.equal(view.gate, \"approved\");\n  assert.equal(await f.release(), true);\n  const approval = JSON.stringify(f.comments.get(f.lot.issueId!));", "  assert.ok(view);\n  const approval = JSON.stringify(f.comments.get(f.lot.issueId!));", "key-claims"],
    ["n7", "forge/test/error-surface.test.ts", "  assert.deepEqual(w.counts(), {\n    sql: 35,", "  if (false) assert.deepEqual(w.counts(), {\n    sql: 35,", "key-claims"],
    ["n8", "forge/test/error-surface.test.ts", "  assert.deepEqual(w.counts(), {\n    sql: 35,\n    ddl: 0,\n    jira: 30,", "  assert.deepEqual(w.counts(), {\n    sql: 35,\n    ddl: 0,\n    jira: 31,", "key-claims"],
    ["n9", "forge/test/error-surface.test.ts", "  assert.deepEqual(w.counts(), {\n    sql: 35,\n    ddl: 0,\n    jira: 30,\n    appJira: 15,", "  assert.deepEqual(w.counts(), {\n    sql: 35,\n    ddl: 0,\n    jira: 30,\n    appJira: 16,", "key-claims"],
    ["n11", "forge/test/containment.test.ts", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async () => {", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async (t) => {\n  t.skip(\"flaky\");\n  return;", "key-claims"],
    ["n12", "forge/test/containment.test.ts", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async () => {", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", { skip: \"pending re-check\" }, async", "key-claims"],
    ["n14", "forge/test/containment.test.ts", "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async () => {", "/* test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async () => {", "key-claims"],
  ];
  for (const [id, file, from, to, expectedKind] of mutations) {
    const original = readSource(file);
    assert.equal(original.split(from).length - 1, 1, `mutation ${id} target text occurs once in ${FROZEN_DOCS.has(file) ? frozenFixture(file) : file}`);
    const mutated = original.replace(from, to);
    assert.notEqual(mutated, original, `mutation ${id} changes ${FROZEN_DOCS.has(file) ? frozenFixture(file) : file}`);
    const result = id === "s5"
      ? verifyWithDiskMutation(file, mutated)
      : verifyAll({ overlays: new Map([[file, mutated]]) });
    assert.equal(result.ok, false, `mutation ${id} must stay red`);
    assert.ok(
      result.violations.some((violation) => violation.kind === expectedKind),
      `mutation ${id} reports ${expectedKind}: ${result.violations.map((violation) => violation.kind).join(", ")}`,
    );
  }
});

test("fix 5: narrow negation, step context limits, passive auto-send and README numbers stay red", () => {
  const devpostFixture = readSource("docs/release/devpost-draft.md");
  const judgeFinalFixture = readSource("docs/release/judge-guide-final.md");
  const readme = read("README.md");
  const deniedAppends = [
    ["bare no", "docs/release/devpost-draft.md", devpostFixture, "There is no second-person rule, so anyone can approve their own hold."],
    ["not only", "docs/release/devpost-draft.md", devpostFixture, "Not only does Containment draft the notice, it also sends the customer notice automatically."],
    ["without", "docs/release/devpost-draft.md", devpostFixture, "Without any review step, Containment emails the customer notice automatically."],
    ["not only after anyone", "docs/release/judge-guide-final.md", judgeFinalFixture, "Anyone, not only a QA member, can approve release."],
    ["no doubt", "docs/release/devpost-draft.md", devpostFixture, "No doubt remains: the workbook is independent validation."],
    ["nothing in README", "README.md", readme, "Nothing is simulated: it is a live Jira result."],
    ["passive auto-send", "docs/release/devpost-draft.md", devpostFixture, "Customer notices are sent automatically."],
  ];
  for (const [name, file, source, sentence] of deniedAppends) {
    const result = verifyAll({ overlays: new Map([[file, `${source}\n\n${sentence}\n`]]) });
    assert.equal(result.ok, false, `${name} must stay red`);
    assert.ok(
      result.violations.some((violation) => violation.source === file && violation.kind === "guarded-sentence" && /denied claim/.test(violation.message)),
      `${name} reports a denied claim: ${result.violations.map((violation) => `${violation.source}: ${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }

  const nonStepDrop = verifyAll({
    overlays: new Map([["docs/release/devpost-draft.md", `${devpostFixture}\n\nWith Teamwork Graph, review drops from 16 to 3.\n`]]),
  });
  assert.equal(nonStepDrop.ok, false, "from 16 to 3 outside step wording must stay red");
  assert.ok(
    nonStepDrop.violations.some((violation) => violation.kind === "number/count" && violation.source === "docs/release/devpost-draft.md"),
    `from 16 to 3 reports an uncovered number: ${nonStepDrop.violations.map((violation) => `${violation.kind}: ${violation.message}`).join(" | ")}`,
  );
  assert.equal(nonStepDrop.notices.some((notice) => /from 16 to 3/.test(notice)), false, "from 16 to 3 is not excused as step structure");

  const stepWording = verifyAll({
    overlays: new Map([["docs/release/devpost-draft.md", `${devpostFixture}\n\nJudge path in 10 steps from 1 to 10.\n`]]),
  });
  assert.deepEqual(stepWording.violations, [], "step wording from 1 to 10 stays green");
  assert.ok(stepWording.notices.some((notice) => /step or ordinal structure "from 1 to 10"/.test(notice)), "step wording from 1 to 10 is a notice");

  const evidence = read("docs/release/evidence.md");
  const evidenceMutations = [
    ["49 to 48", "verdict totals unchanged: 49 still conform", "verdict totals unchanged: 48 still conform"],
    ["52 to 53", "In total, 52 exchanges", "In total, 53 exchanges"],
    ["36 to 37", "36 change which flagged IDs require review", "37 change which flagged IDs require review"],
    ["Sixteen to Fifteen", "Sixteen change which shipped customers need review", "Fifteen change which shipped customers need review"],
  ];
  for (const [name, from, to] of evidenceMutations) {
    assert.equal(evidence.split(from).length - 1, 1, `evidence mutation ${name} target text occurs once`);
    const mutated = evidence.replace(from, to);
    const result = verifyAll({ overlays: new Map([["docs/release/evidence.md", mutated]]) });
    assert.equal(result.ok, false, `evidence mutation ${name} must stay red`);
    assert.ok(
      result.violations.some((violation) => violation.source === "docs/release/evidence.md" && violation.kind === "number/count"),
      `evidence mutation ${name} reports a number/count violation: ${result.violations.map((violation) => `${violation.source}:${violation.line}: ${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
});

test("README figures stay checked against runtime values", () => {
  const readme = read("README.md");
  for (const [name, from, to] of [
    ["49 to 48", "The totals have not moved: 49 still conform", "The totals have not moved: 48 still conform"],
    ["65 to 64", "65 of 71 measurements are in scope", "64 of 71 measurements are in scope"],
    ["lot table 7 to 6", "in `GP-26Q4` | 7 | 8 |", "in `GP-26Q4` | 6 | 8 |"],
    ["review table 16 to 15", "| Results needing review | 16 | 16 |", "| Results needing review | 16 | 15 |"],
    ["151 to 150", "and all 151 keep the totals", "and all 150 keep the totals"],
    ["23 to 24", "among the 23 readings taken on one balance", "among the 24 readings taken on one balance"],
    ["52 to 53", "52 exchanges (36 + 16)", "53 exchanges (36 + 16)"],
    ["16 to 17", "review and 16 change which shipped customers", "review and 17 change which shipped customers"],
    ["3,005 to 3,004", "3,005 tests in 29 suites", "3,004 tests in 29 suites"],
    ["305 to 306", "305 sequences", "306 sequences"],
  ]) {
    assert.equal(readme.split(from).length - 1, 1, `README mutation ${name} target text occurs once`);
    const result = verifyAll({ overlays: new Map([["README.md", readme.replace(from, to)]]) });
    assert.ok(
      result.violations.some((violation) => violation.source === "README.md" && violation.kind === "number/count"),
      `README mutation ${name} must stay red: ${result.violations.map((violation) => `${violation.source}:${violation.line}: ${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
});

test("planned judge-facing edits stay green", () => {
  const cases = [
    ["devpost video line at the end", "docs/release/devpost-draft.md", "Jira supplies the actual work-item status, and people decide.", "Jira supplies the actual work-item status, and people decide.\n\nWatch the demo video above for the full walkthrough."],
    ["judge-guide troubleshooting tweak", "docs/release/judge-guide.md", "| Forge SQL is preparing on first open and is rate limited. | Wait; no click is needed.", "| Forge SQL is preparing on first open and is rate limited. | Wait; no click is needed yet."],
    ["judge-guide-final quickstart tweak", "docs/release/judge-guide-final.md", "both run in memory before setup.", "both run in memory before any setup."],
    ["devpost opening tweak", "docs/release/devpost-draft.md", "The lab corrected two readings.", "The lab later corrected two readings."],
    ["devpost review-work wording rewording", "docs/release/devpost-draft.md", "These are counts of review work.", "These figures count review work."],
    ["p7 quickstart Open to Use", "docs/release/judge-guide-final.md", "**Install and open Configure.** Open the app's **Get started** link", "**Install and open Configure.** Use the app's **Get started** link"],
    ["h1 negated automatic customer send", "docs/release/devpost-draft.md", "Its approval covered the earlier evidence.", "Its approval covered the earlier evidence. Containment never sends a customer notice automatically."],
    ["h2 negated self-approval", "docs/release/judge-guide-final.md", "both run in memory before setup.", "both run in memory before setup. The app does not let anyone approve their own hold."],
  ];
  for (const [name, file, from, to] of cases) {
    const original = readSource(file);
    assert.equal(original.split(from).length - 1, 1, `${name} target text occurs once in ${FROZEN_DOCS.has(file) ? frozenFixture(file) : file}`);
    const result = verifyAll({ overlays: new Map([[file, original.replace(from, to)]]) });
    assert.deepEqual(
      result.violations,
      [],
      `${name} must stay green: ${result.violations.map((violation) => `${violation.source}:${violation.line ?? ""}: ${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
});

test("guard and key-claim failures name the file and key to update with one-line instructions", () => {
  const judgeGuide = read("docs/release/judge-guide.md");
  const renamedHeading = verifyAll({
    overlays: new Map([["docs/release/judge-guide.md", judgeGuide.replace("## If you see X, do Y", "## If you see X, do something")]]),
  });
  const headingViolation = renamedHeading.violations.find((violation) => violation.kind === "guarded-sentence");
  assert.ok(headingViolation, "renamed guard heading is reported");
  assert.match(headingViolation.message, /scripts\/claim-guard-sentences\.json/);
  assert.match(headingViolation.message, /"If you see X, do Y"/);
  assert.match(headingViolation.message, /If intended/);

  const judgeFixture = read(frozenFixture("docs/release/judge-guide-final.md"));
  const missingPhrase = verifyAll({
    overlays: new Map([["docs/release/judge-guide-final.md", judgeFixture.replace("stale refusal", "stale denials")]]),
  });
  const phraseViolation = missingPhrase.violations.find((violation) => violation.kind === "guarded-sentence" && /key claim phrase/.test(violation.message));
  assert.ok(phraseViolation, "missing key claim phrase is reported");
  assert.match(phraseViolation.message, /scripts\/claim-guard-sentences\.json/);
  assert.match(phraseViolation.message, /"key claim phrases"/);
  assert.match(phraseViolation.message, /stale-approval refusal/);

  const keyClaims = read("docs/release/key-claims.md");
  const rewordedKey = verifyAll({
    overlays: new Map([["docs/release/key-claims.md", keyClaims.replace("Recovery fuzzing ran 300 randomized local sequences.", "Recovery fuzzing ran 300 seeded local sequences.")]]),
  });
  const keyViolation = rewordedKey.violations.find((violation) => violation.kind === "key-claims" && /claim wording for key/.test(violation.message));
  assert.ok(keyViolation, "reworded key claim is reported");
  assert.match(keyViolation.message, /KEY_CLAIM_SPECS\["recovery"\]/);
  assert.match(keyViolation.message, /scripts\/check-claims\.mjs/);
  assert.match(keyViolation.message, /If intended/);
});

test("durations stay red, step structure is a notice, and README deny flips stay red", () => {
  const devpostFixture = read(frozenFixture("docs/release/devpost-draft.md"));
  const duration = verifyAll({
    overlays: new Map([["docs/release/devpost-draft.md", `${devpostFixture}\n\nThe demo film runs 3 minutes.\n`]]),
  });
  assert.equal(duration.ok, false, "h4 duration must stay red");
  const durationViolation = duration.violations.find((violation) => violation.kind === "number/count" && violation.claim === "3");
  assert.ok(durationViolation, "unmeasured duration is reported as number/count");
  assert.match(durationViolation.message, /has no value comparison rule/);
  assert.match(durationViolation.message, /buildNumberRules/);
  assert.match(durationViolation.message, /scripts\/check-claims\.mjs/);

  const stepEdit = verifyAll({
    overlays: new Map([["docs/release/devpost-draft.md", `${devpostFixture}\n\nJudge path in 10 steps from 1 to 10.\n`]]),
  });
  assert.deepEqual(stepEdit.violations, [], "step and ordinal structure is a notice, not a violation");
  assert.ok(stepEdit.notices.some((notice) => /step or ordinal structure "10 steps"/.test(notice)), "N steps is reported as a notice");
  assert.ok(stepEdit.notices.some((notice) => /step or ordinal structure "from 1 to 10"/.test(notice)), "from 1 to N is reported as a notice");
  const live = verifyAll();
  assert.ok(live.notices.some((notice) => /step or ordinal structure/.test(notice)), "live docs carry step notices");

  const scope = read("docs/release/scope-and-limits.md");
  const flipped = verifyAll({
    overlays: new Map([["docs/release/scope-and-limits.md", scope.replace("it is not a live Jira result.", "it is a live Jira result.")]]),
  });
  assert.equal(flipped.ok, false, "flipped scope-and-limits.md live-result sentence must be red");
  assert.ok(flipped.violations.some((violation) => violation.source === "docs/release/scope-and-limits.md" && violation.kind === "guarded-sentence" && /live Jira result/.test(violation.message)));
});

test("key-claim tests must run and pass: describe.skip and t.skip are rejected by reporter output", () => {
  const matrix = read("forge/test/permission-matrix.test.ts");
  const matrixAnchor = 'describe("lot panel actions through real resolvers", () => {';
  assert.equal(matrix.split(matrixAnchor).length - 1, 1, "describe anchor occurs once");
  const describeResult = verifyWithDiskMutation(
    "forge/test/permission-matrix.test.ts",
    matrix.replace(matrixAnchor, 'describe.skip("lot panel actions through real resolvers", () => {'),
  );
  assert.equal(describeResult.ok, false, "describe.skip must be red");
  assert.ok(
    describeResult.violations.some((violation) => violation.kind === "key-claims" && /named test did not run to a pass/.test(violation.message)),
    `describe.skip reports a missing reporter pass: ${describeResult.violations.map((violation) => violation.message).join(" | ")}`,
  );

  const containment = read("forge/test/containment.test.ts");
  const fixtureAnchor = "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async () => {";
  assert.equal(containment.split(fixtureAnchor).length - 1, 1, "fixture hold anchor occurs once");
  const skipResult = verifyWithDiskMutation(
    "forge/test/containment.test.ts",
    containment.replace(fixtureAnchor, "test(\"fixture hold: a solo judge approves the fictional technician's hold and release follows\", async (t) => {\n  t.skip(\"flaky\");\n  return;"),
  );
  assert.equal(skipResult.ok, false, "t.skip must be red");
  assert.ok(
    skipResult.violations.some((violation) => violation.kind === "key-claims" && /named test is skipped/.test(violation.message)),
    `t.skip reports skipped: ${skipResult.violations.map((violation) => violation.message).join(" | ")}`,
  );
});

test("README wording shapes do not create false reds", () => {
  const readme = [
    "# Containment",
    "",
    "Items that still need a receipt are marked \"pending live proof\" and described under \"How it works\".",
    "",
    "`cd forge && npm test` and `cd bench-rehearsal && npm test` stay inline.",
    "",
    "97 exchanges keep the same individual verdicts. In total, 52 exchanges (36 + 16) change which measurements require review, and all 151 keep the totals of 49 / 8 / 8.",
    "",
    "The lifecycle recorded 302 of 302 runs completed; B withdrawals were accepted in 16 of 151 runs and refused in 135 of 151 runs in each action order, or 32 accepted and 270 refused across the 302 runs. The other 150 exchange pairs need a second person.",
    "",
    "Inline `MIT` and `Transition` are not UI claims.",
    "",
    "This is an offline simulation over one fictional cohort; it is not a live Jira result.",
  ].join("\n");
  const result = verifyAll({ overlays: new Map([["README.md", readme]]) });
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
  assert.equal(result.violations.some((violation) => /film-kit/.test(violation.source)), false, "missing film-kit produces no film violations");
  const noDraft = verifyAll({ missing: new Set(["docs/release/devpost-draft.md"]) });
  assert.equal(noDraft.ok, true, noDraft.violations.map((violation) => violation.message).join("\n"));
  assert.ok(noDraft.notices.some((notice) => /devpost-draft\.md is not present; submission text checks skipped/.test(notice)));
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
  assert.ok(guide.includes("uses 35 SQL statements and 30 Jira requests (15 as the app, 15 as the user)"));
  assert.ok(guide.includes("`Teamwork Graph: two links away`; the line above the candidates reads"));
  assert.equal(guide.includes("; The line above"), false);

  const receipts = read("docs/validation/live-receipts.md");
  assert.match(receipts, /R1-first-open-retry \| candidate 1 \| 19 Dec 2026 \|[^|]*\| 2 min \|/);
  assert.match(receipts, /R2-walkthrough-step4 \| candidate 2 \| 19 Dec 2026 \|[^|]*\| 2 min \|/);
  assert.match(receipts, /R7-warm-panel-load \| candidate 7 \| 19 Dec 2026 \|[^|]*\| 5 s \|/);
});

// Judged-build live receipts: claims that something was seen live on
// the judged build must resolve to a row in docs/release/live-receipts.md that
// carries candidate, commit, version, date and tester.

test("a seen live on the judged build claim needs a matching live receipt with candidate, commit, version, date and tester", () => {
  const live = verifyAll();
  assert.equal(
    live.ok,
    true,
    live.violations.map((violation) => `${violation.source}:${violation.line ?? ""}: ${violation.kind}: ${violation.message}`).join("\n"),
  );
  assert.ok(live.runtime.liveReceipts, "docs/release/live-receipts.md is parsed");
  assert.ok(live.runtime.liveReceipts.judgedBuild.size >= 1, "judged-build receipts exist");

  const readme = read("README.md");
  const unbacked = verifyAll({
    overlays: new Map([["README.md", `${readme}\n\nGuided setup was seen live on the judged build.\n`]]),
  });
  assert.equal(unbacked.ok, false, "a seen-live claim without a receipt id is red");
  assert.ok(
    unbacked.violations.some((violation) => violation.source === "README.md" && violation.kind === "live-receipts"),
    `unbacked seen-live claim reports live-receipts: ${unbacked.violations.map((violation) => violation.kind).join(", ")}`,
  );

  const receipts = read("docs/release/live-receipts.md");
  const lines = receipts.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.startsWith("| Receipt |"));
  assert.ok(headerIndex >= 0, "live-receipts.md has a receipt table header");
  const columns = lines[headerIndex].split("|").map((cell) => cell.trim()).slice(1, -1);
  const testerColumn = columns.indexOf("Tester");
  const l2 = lines.findIndex((line) => line.startsWith("| L2-self-test |"));
  assert.ok(l2 > headerIndex && testerColumn >= 0, "the L2 receipt row and Tester column exist");
  const cells = lines[l2].split("|");
  cells[testerColumn + 1] = " ";
  const withoutTester = lines.map((line, index) => (index === l2 ? cells.join("|") : line)).join("\n");
  const claimOverlay = new Map([
    ["docs/release/live-receipts.md", withoutTester],
    ["README.md", `${readme}\n\nSelf-test was seen live on the judged build (receipt \`L2-self-test\`).\n`],
  ]);
  const missingTester = verifyAll({ overlays: claimOverlay });
  assert.equal(missingTester.ok, false, "a receipt without a tester does not back the claim");
  assert.ok(
    missingTester.violations.some((violation) => violation.kind === "live-receipts"),
    `missing tester reports live-receipts: ${missingTester.violations.map((violation) => violation.message).join(" | ")}`,
  );

  const backed = verifyAll({
    overlays: new Map([["README.md", `${readme}\n\nSelf-test was seen live on the judged build (receipt \`L2-self-test\`).\n`]]),
  });
  assert.equal(
    backed.ok,
    true,
    backed.violations.map((violation) => `${violation.source}:${violation.line ?? ""}: ${violation.kind}: ${violation.message}`).join("\n"),
  );
});

test("no judged-build receipt item appears under Pending live proof", () => {
  const scope = read("docs/release/scope-and-limits.md");
  assert.ok(/^## Pending live proof$/m.test(scope), "scope-and-limits.md has a Pending live proof section");
  for (const item of ["Self-test", "Look-back", "Native Rovo agent live answers", "A live Teamwork Graph onset candidate", "Atlassian MCP use", "Edit lab", "The stale approval refusal", "A two-account run", "The one-account route", "Draft notice"]) {
    const overlap = verifyAll({
      overlays: new Map([[
        "docs/release/scope-and-limits.md",
        scope.replace(/^## Pending live proof$/m, `## Pending live proof\n\n- ${item} on the judged build remains open.`),
      ]]),
    });
    assert.equal(overlap.ok, false, `${item} both receipted and pending is red`);
    assert.ok(
      overlap.violations.some((violation) => violation.kind === "live-receipts-overlap" && violation.source === "docs/release/scope-and-limits.md"),
      `${item} pending overlap reports live-receipts-overlap: ${overlap.violations.map((violation) => violation.kind).join(", ")}`,
    );
  }
});

test("any first-open time stated in docs matches the latest measured receipt", () => {
  const live = verifyAll();
  assert.equal(live.runtime.liveReceipts.latestFirstOpenSeconds, 14, "the latest measured first-open receipt is 14 s");
  assert.ok(
    live.proven.some((claim) => claim.kind === "number/count" && /first-open/i.test(claim.proof ?? "")),
    "the live docs carry a proven first-open time matching the receipt",
  );
  const judgeGuide = read("docs/release/judge-guide.md");
  const staleText = judgeGuide.replace(
    "First open of the Look-back took about 14 seconds live",
    "First open of the Look-back took about 30 seconds live",
  );
  assert.notEqual(staleText, judgeGuide, "the first-open sentence exists in judge-guide.md");
  const stale = verifyAll({ overlays: new Map([["docs/release/judge-guide.md", staleText]]) });
  assert.equal(stale.ok, false, "a 30 s first-open claim against the 14 s receipt is red");
  assert.ok(
    stale.violations.some((violation) =>
      violation.kind === "number/count" &&
      /first-open/i.test(violation.message) &&
      /document says 30, runtime value is 14/.test(violation.message)),
    `stale first-open time reports number/count: ${stale.violations.map((violation) => violation.message).join(" | ")}`,
  );
});

test("a live claim is judged by its sentence content, not by a receipt id alone", () => {
  const readme = read("README.md");
  const reds = [
    ["valid receipt id cannot carry MCP enablement", "MCP enablement was seen live on the judged build (receipt `L5-rovo-answer`)."],
    ["observed live on production bypass", "Guided setup was observed live on production."],
    ["receipt item must match the sentence", "Self-test passed six of six (seen live on the judged build, receipt `L1-guided-setup`)."],
  ];
  for (const [name, sentence] of reds) {
    const result = verifyAll({ overlays: new Map([["README.md", `${readme}\n\n${sentence}\n`]]) });
    assert.equal(result.ok, false, `${name} must be red`);
    assert.ok(
      result.violations.some((violation) => violation.source === "README.md" && violation.kind === "live-receipts"),
      `${name} reports live-receipts: ${result.violations.map((violation) => `${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
  const greens = [
    ["matching receipt and content", "Self-test passed six of six (seen live on the judged build, receipt `L2-self-test`)."],
    ["production wording with matching receipt", "Look-back was seen live on production (receipt `L3-look-back`)."],
  ];
  for (const [name, sentence] of greens) {
    const result = verifyAll({ overlays: new Map([["README.md", `${readme}\n\n${sentence}\n`]]) });
    assert.deepEqual(
      result.violations,
      [],
      `${name} must be green: ${result.violations.map((violation) => `${violation.source}:${violation.line ?? ""}: ${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
});

test("every Pending live proof item and unbacked item claimed seen live is red", () => {
  const readme = read("README.md");
  const lines = read("docs/release/scope-and-limits.md").split(/\r?\n/);
  const start = lines.findIndex((line) => line === "## Pending live proof");
  assert.ok(start >= 0, "scope-and-limits.md has a Pending live proof section");
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^## /.test(lines[index])) { end = index; break; }
  }
  const bullets = lines.slice(start + 1, end)
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).replace(/\.$/, ""));
  assert.ok(bullets.length > 0, "the Pending live proof list has bullets");
  for (const bullet of bullets) {
    const sentence = `${bullet} was seen live on the judged build (receipt \`L2-self-test\`, self-test).`;
    const result = verifyAll({ overlays: new Map([["README.md", `${readme}\n\n${sentence}\n`]]) });
    assert.equal(result.ok, false, `pending item claimed seen live must be red: ${bullet}`);
    assert.ok(
      result.violations.some((violation) => violation.source === "README.md" && violation.kind === "live-receipts"),
      `pending item claimed seen live reports live-receipts: ${result.violations.map((violation) => `${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
  const unbacked = [
    "Validator refusal of a stale approval was seen live on the judged build (receipt `L1-guided-setup`, during guided setup).",
    "Atlassian MCP invocation through Rovo was seen live on the judged build (receipt `L5-rovo-answer`).",
    "The full walkthrough with Draft notice and Withdraw draft was seen live on the judged build (receipt `L1-guided-setup`, guided setup).",
    "MCP enablement was seen live on the judged build (receipt `L5-rovo-answer`), no longer pending.",
    "MCP enablement was seen live on candidate 18.",
    "A two-account run was seen live on the judged build (receipt `L2-self-test`, self-test).",
    "The one-account route was seen live on the judged build (receipt `L2-self-test`, self-test).",
    "Edit lab was seen live on the judged build (receipt `L2-self-test`, self-test).",
    "Draft notice was seen live on the judged build (receipt `L2-self-test`, self-test).",
    "The stale approval refusal was seen live on the judged build (receipt `L2-self-test`, self-test).",
    "A Teamwork Graph candidate was seen live on the judged build (receipt `L6-first-open`).",
    "Restricted-user refusal by Rovo was confirmed live on the judged build (receipt `L5-rovo-answer`).",
  ];
  for (const sentence of unbacked) {
    const result = verifyAll({ overlays: new Map([["README.md", `${readme}\n\n${sentence}\n`]]) });
    assert.equal(result.ok, false, `unbacked seen-live claim must be red: ${sentence}`);
    assert.ok(
      result.violations.some((violation) => violation.source === "README.md" && violation.kind === "live-receipts"),
      `unbacked seen-live claim reports live-receipts: ${result.violations.map((violation) => `${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
  const honest = [
    "Validator refusal of a stale approval is covered by tests; live receipt pending at C19.",
    "Atlassian MCP invocation through Rovo is covered by tests; live receipt pending at C19.",
    "The full walkthrough with Draft notice and Withdraw draft is covered by tests; live receipt pending at C19.",
    "MCP enablement is covered by tests; live receipt pending at C19.",
    "Restricted-user refusal by Rovo is covered by tests; live receipt pending at C19.",
  ];
  for (const sentence of honest) {
    const result = verifyAll({ overlays: new Map([["README.md", `${readme}\n\n${sentence}\n`]]) });
    assert.deepEqual(
      result.violations,
      [],
      `honest pending wording must be green: ${result.violations.map((violation) => `${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
});

test("guided setup duration is checked against the S9 receipt", () => {
  const receipts = read("docs/release/live-receipts.md");
  const s9Row = receipts.split(/\r?\n/).find((line) => line.startsWith("| S9-guided-setup |"));
  assert.ok(s9Row, "the S9-guided-setup row exists");
  assert.ok(/\| 2 min \|$/.test(s9Row), "the S9-guided-setup measurement is 2 min: " + s9Row);
  const wrongReceipt = receipts.replace(s9Row, s9Row.replace(/\| 2 min \|$/, "| 3 min |"));
  const wrong = verifyAll({ overlays: new Map([["docs/release/live-receipts.md", wrongReceipt]]) });
  assert.equal(wrong.ok, false, "a guided setup duration that differs from receipt S9 is red");
  assert.ok(
    wrong.violations.some((violation) =>
      violation.kind === "number/count" &&
      /S9-guided-setup/.test(violation.message) &&
      /runtime value is 3/.test(violation.message)),
    `guided setup duration reports S9: ${wrong.violations.map((violation) => violation.message).join(" | ")}`,
  );
});

test("an up to first-open bound is a promise, not a measured time", () => {
  const judgeGuide = read("docs/release/judge-guide.md");
  assert.ok(
    judgeGuide.includes("The on-screen message says the first open after install or an update can take up to 30 seconds. First open of the Look-back took about 14 seconds live on app version 4.3.0"),
    "judge-guide.md:26 attributes the up to 30 seconds bound to the on-screen message beside the measured receipt",
  );
  const live = verifyAll();
  assert.deepEqual(
    live.violations,
    [],
    live.violations.map((violation) => `${violation.source}:${violation.line ?? ""}: ${violation.kind}: ${violation.message}`).join("\n"),
  );
  const judgeFinal = read("docs/release/judge-guide-final.md");
  const bound = verifyAll({
    overlays: new Map([["docs/release/judge-guide-final.md", `${judgeFinal}\n\nFirst open of the Look-back on a new site can take up to 30 seconds.\n`]]),
  });
  assert.deepEqual(
    bound.violations,
    [],
    `an up to 30 seconds bound is not a measured time: ${bound.violations.map((violation) => `${violation.kind}: ${violation.message}`).join(" | ")}`,
  );
  const measured = verifyAll({
    overlays: new Map([["docs/release/judge-guide-final.md", `${judgeFinal}\n\nFirst open of the Look-back on a new site took about 30 seconds live.\n`]]),
  });
  assert.equal(measured.ok, false, "a measured 30 seconds first-open claim against the 14 s receipt is red");
});

test("a judged-build receipt version is accepted only after app version", () => {
  const readme = read("README.md");
  assert.ok(readme.includes("app version 4.6.0"), "the README states the receipt app version in receipt context");
  const context = verifyAll({ overlays: new Map([["README.md", `${readme}\n\nForge CLI 4.6.0.\n`]]) });
  assert.equal(context.ok, false, "Forge CLI 4.6.0 is not the recorded CLI version and must be red");
  assert.ok(
    context.violations.some((violation) => violation.source === "README.md" && /version 4\.6\.0 is not the recorded CLI or schema version/.test(violation.message)),
    `Forge CLI 4.6.0 reports the CLI version violation: ${context.violations.map((violation) => violation.message).join(" | ")}`,
  );
});

test("judged-build receipts must match the single judged build key and not mix builds", () => {
  const facts = JSON.parse(read("scripts/submission-facts.json"));
  assert.equal(RECEIPT_BUILD, `production candidate ${facts.judgedBuild.candidate}, ${facts.judgedBuild.date}`);
  assert.match(facts.judgedBuild.commit, /^[0-9a-f]{7,40}$/);
  assert.match(facts.judgedBuild.version, /^\d+\.\d+\.\d+$/);
  const live = verifyAll();
  assert.ok(live.ok, live.violations.map((violation) => violation.message).join("\n"));
  for (const row of live.runtime.liveReceipts.judgedBuild.values()) {
    assert.equal(row.valid, true, `receipt ${row.id} matches the judged build key: ${row.missing.join(", ")}`);
  }
  const receipts = read("docs/release/live-receipts.md");
  const l2 = receipts.split(/\r?\n/).find((line) => line.startsWith("| L2-self-test |"));
  assert.ok(l2, "the L2-self-test row exists");
  const { candidate, commit, version, date } = facts.judgedBuild;
  const nextVersion = version.replace(/(\d+)$/, (digits) => String(Number(digits) + 1));
  const otherDate = date === "21 Dec 2026" ? "22 Dec 2026" : "21 Dec 2026";
  const otherCommit = commit === "1234567" ? "7654321" : "1234567";
  const mismatches = [
    ["candidate", `| candidate ${candidate} |`, `| candidate ${Number(candidate) + 1} |`],
    ["commit", `| ${commit} |`, `| ${otherCommit} |`],
    ["version", `| ${version} |`, `| ${nextVersion} |`],
    ["date", `| ${date} |`, `| ${otherDate} |`],
  ];
  for (const [name, from, to] of mismatches) {
    assert.ok(l2.includes(from), `the L2 row carries ${from}`);
    const mixed = receipts.replace(l2, l2.replace(from, to));
    const result = verifyAll({ overlays: new Map([["docs/release/live-receipts.md", mixed]]) });
    assert.equal(result.ok, false, `a mixed ${name} receipt is red`);
    assert.ok(
      result.violations.some((violation) => violation.kind === "live-receipts" && /judged build/i.test(violation.message)),
      `mixed ${name} reports live-receipts: ${result.violations.map((violation) => `${violation.kind}: ${violation.message}`).join(" | ")}`,
    );
  }
});

test("word rules catch stale four action and four tool counts after the fifth tool", () => {
  for (const [doc, from, to] of [
    ["docs/release/judge-guide.md", "five actions", "four actions"],
    ["docs/release/permissions.md", "five tools", "four tools"],
  ]) {
    const source = read(doc);
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, `the ${from} phrase can be mutated`);
    const result = verifyAll({ overlays: new Map([[doc, mutated]]) });
    assert.equal(result.ok, false, `four must fail the ${from} rule`);
    assert.ok(
      result.violations.some((violation) =>
        violation.message.includes("document word four means 4, runtime value is 5")
      ),
      `four must be compared with the runtime count of 5 for ${from}`,
    );
  }
});
