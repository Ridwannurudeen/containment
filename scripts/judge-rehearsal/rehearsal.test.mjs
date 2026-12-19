// Offline unit tests for the pure parts of the judge rehearsal.
// Run with: node --test scripts/judge-rehearsal/rehearsal.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  EXPECTATIONS,
  HASHES,
  STEPS,
  buildSummary,
  checkBaselinePanel,
  checkCorrectedPanel,
  checkCorrectionPreview,
  classifyRefusal,
  compareExpectations,
  customerLetters,
  extractRefusalMessage,
  formatCounts,
  looksLikeErrorMessage,
  maskHost,
  parseConsequence,
  parseEvidenceHash,
  parseImpactWithdrawals,
  parseJiraStatus,
  parseLabHeaderCounts,
  parseLotsTable,
  parsePreviewCounts,
  parsePreviewHash,
  parsePreviewLabel,
  parseReferenceRows,
  parseSetupRail,
  parseVerdictCounts,
  redactHost,
  renderSummaryMarkdown,
  siteFromUrl,
  stepStatus,
  sumLotMeasurements,
} from "./lib.mjs";

const BASELINE_CONSEQUENCE =
  "16 results need review. Shipped to Fictional Customer B (lot GP-26Q2), Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 7 results.";
const CORRECTED_CONSEQUENCE =
  "16 results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 8 results.";
const LOT_ROWS = [
  ["GP-26Q1", "Not recorded as shipped", "5", "still conforms"],
  ["GP-26Q2", "Fictional Customer B", "12", "now fails"],
  ["GP-26Q3", "Fictional Customer C", "30", "now fails"],
  ["GP-26Q4", "Not recorded as shipped", "18", "now fails"],
];
const PREVIEW_TABLE = {
  "Still conforms": { saved: "49", proposed: "49" },
  "Now fails": { saved: "8", proposed: "8" },
  Indeterminate: { saved: "8", proposed: "8" },
  "Measurements needing review": { saved: "16", proposed: "16" },
  "Shipped customers needing review": {
    saved: "Fictional Customer B, Fictional Customer C",
    proposed: "Fictional Customer C",
  },
  "GP-26Q1 flagged (shipped)": { saved: "0", proposed: "0" },
  "GP-26Q2 flagged (shipped)": { saved: "1", proposed: "0" },
  "GP-26Q3 flagged (shipped)": { saved: "8", proposed: "8" },
  "GP-26Q4 flagged (unshipped)": { saved: "7", proposed: "8" },
};
const WITHDRAWAL_TEXT = [
  "Impact assessment record: REF-100G",
  "Counts under Step change (step)",
  "Withdrawn customer drafts",
  "Fictional Customer B \u00b7 GP-26Q2 \u00b7 LAB-12",
  "Original Lab revision",
  "rev-original-1",
  "Original look-back hash",
  HASHES.baseline,
  "Superseding Lab revision",
  "rev-superseding-2",
  "Superseding look-back hash",
  HASHES.correctedExport,
  "Assumptions",
  "Some assumption",
].join("\n");

test("maskHost reveals only a masked first label and never the rest of the host", () => {
  const masked = maskHost("https://acme-test.example/jira/software/projects/GP?x=1");
  assert.equal(masked, "ac*******");
  assert.ok(!masked.includes("atlassian"));
  assert.ok(!masked.includes("acme-test"));
  assert.equal(maskHost("acme-test.example"), "ac*******");
  assert.equal(maskHost("ab.example.com"), "****");
  assert.equal(maskHost("a.example.com"), "****");
  assert.equal(maskHost("Example-Site.example"), "ex**********");
  assert.equal(maskHost(""), "(no host)");
  assert.equal(maskHost(null), "(no host)");
});

test("redactHost removes the raw host from error text and keeps the masked label", () => {
  const raw = "page.goto: net::ERR_CONNECTION_REFUSED at https://acme-test.example/browse/GP-1";
  const clean = redactHost(raw, "acme-test.example");
  assert.ok(!clean.toLowerCase().includes("acme-test.example"));
  assert.ok(!clean.includes("atlassian.net"));
  assert.ok(clean.includes("ac*******"));
  assert.equal(redactHost("no host here", "acme-test.example"), "no host here");
});

test("siteFromUrl validates the site URL and returns masked parts", () => {
  const site = siteFromUrl("https://acme-test.example/");
  assert.deepEqual(site, {
    origin: "https://acme-test.example",
    host: "acme-test.example",
    maskedHost: "ac*******",
  });
  assert.throws(() => siteFromUrl("not a url"), /REHEARSAL_SITE/);
  assert.throws(() => siteFromUrl("ftp://example.com"), /http or https/);
});

test("classifyRefusal separates validator refusals, permission errors and timeouts", () => {
  const validator =
    "Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person.";
  const validatorFallback =
    "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.";
  const validatorDetail =
    "Release is refused for lot GP-26Q4 on the current evidence. The hold or approval is for older evidence.";
  assert.equal(classifyRefusal(validator), "validator");
  assert.equal(classifyRefusal(validatorFallback), "validator");
  assert.equal(classifyRefusal(validatorDetail), "validator");
  assert.equal(classifyRefusal("You do not have permission to transition this issue."), "permission");
  assert.equal(classifyRefusal("403 Forbidden"), "permission");
  assert.equal(classifyRefusal("Access denied"), "permission");
  assert.equal(classifyRefusal("The request timed out."), "timeout");
  assert.equal(classifyRefusal("Gateway Timeout"), "timeout");
  assert.equal(classifyRefusal("net::ERR_CONNECTION_RESET"), "timeout");
  assert.equal(classifyRefusal("Something went wrong."), "other");
  assert.equal(classifyRefusal(""), "none");
  assert.equal(classifyRefusal(undefined), "none");
  assert.ok(looksLikeErrorMessage("Something went wrong."));
  assert.ok(!looksLikeErrorMessage("Done"));
});

test("extractRefusalMessage prefers a validator line over permission and timeout lines", () => {
  const text = [
    "Issue updated",
    "Permission denied",
    "Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person.",
    "Request timed out",
  ].join("\n");
  const found = extractRefusalMessage(text);
  assert.equal(found.classification, "validator");
  assert.match(found.message, /^Release requirements are outstanding/);
  assert.deepEqual(extractRefusalMessage("Issue updated\nEverything is fine"), {
    classification: "none",
    message: "",
  });
});

test("parseVerdictCounts reads the saved-policy verdict tallies", () => {
  const counts = parseVerdictCounts(
    "Saved policy, Step change:\n49 still conforms\n8 now fails\n8 indeterminate",
  );
  assert.equal(counts.stillConforms, 49);
  assert.equal(counts.nowFails, 8);
  assert.equal(counts.indeterminate, 8);
  const preview = parseVerdictCounts(
    "54 still conforms, 4 now fails, 7 indeterminate, 0 not made worse, 0 not accepted at release. Policy: Step change.",
  );
  assert.equal(preview.stillConforms, 54);
  assert.equal(preview.nowFails, 4);
  assert.equal(preview.indeterminate, 7);
  assert.equal(preview.notMadeWorse, 0);
  assert.equal(preview.notAcceptedAtRelease, 0);
  assert.deepEqual(parsePreviewCounts("54 still conforms, 4 now fails, 7 indeterminate"), {
    stillConforms: 54,
    nowFails: 4,
    indeterminate: 7,
  });
});

test("parseConsequence reads the review count, shipped customers and unshipped lots", () => {
  const baseline = parseConsequence(BASELINE_CONSEQUENCE);
  assert.equal(baseline.requireReview, 16);
  assert.deepEqual(baseline.shippedLetters, ["B", "C"]);
  assert.deepEqual(
    baseline.shipped.map((entry) => entry.customer),
    ["Fictional Customer B", "Fictional Customer C"],
  );
  assert.deepEqual(baseline.shipped[0].lots, ["GP-26Q2"]);
  assert.deepEqual(baseline.unshipped, [{ lot: "GP-26Q4", results: 7 }]);

  const corrected = parseConsequence(CORRECTED_CONSEQUENCE);
  assert.equal(corrected.requireReview, 16);
  assert.deepEqual(corrected.shippedLetters, ["C"]);
  assert.deepEqual(corrected.unshipped, [{ lot: "GP-26Q4", results: 8 }]);

  const singular = parseConsequence(
    "1 result needs review. Shipped to Acme Ltd (lot GP-26Q9).",
  );
  assert.equal(singular.requireReview, 1);
  assert.deepEqual(singular.shippedLetters, ["Ltd"]);
});

test("parseLotsTable and sumLotMeasurements read the Lots and customers rows", () => {
  const lots = parseLotsTable(LOT_ROWS);
  assert.equal(lots.length, 4);
  assert.equal(lots[1].lot, "GP-26Q2");
  assert.equal(lots[1].measurements, 12);
  assert.equal(sumLotMeasurements(lots), 65);
  assert.equal(sumLotMeasurements([]), 0);
});

test("parseLabHeaderCounts reads the Lab header line", () => {
  assert.deepEqual(
    parseLabHeaderCounts("4 instruments \u00b7 9 calibrations \u00b7 71 measurements"),
    { instruments: 4, calibrations: 9, measurements: 71 },
  );
  assert.deepEqual(parseLabHeaderCounts("no numbers here"), {
    instruments: null,
    calibrations: null,
    measurements: null,
  });
});

test("parseReferenceRows and parseSetupRail read Configure output", () => {
  assert.deepEqual(
    parseReferenceRows(
      "Reference arithmetic: passed\n71 of 71 reference rows match. This build's engine recomputed the fictional mass-v3 sample.",
    ),
    { matched: 71, total: 71 },
  );
  assert.deepEqual(parseReferenceRows("70 of 71 reference rows match."), { matched: 70, total: 71 });
  assert.equal(parseReferenceRows("no reference count here"), null);
  assert.deepEqual(parseSetupRail([" Done ", "Done", "In progress", "Stopped"]), [
    "Done",
    "Done",
    "In progress",
    "Stopped",
  ]);
});

test("hash, status and preview parsers read the visible lines", () => {
  assert.equal(
    parseEvidenceHash(`Evidence hash: ${HASHES.baseline}`),
    HASHES.baseline,
  );
  assert.equal(parseEvidenceHash("no hash"), null);
  assert.equal(
    parsePreviewHash(`Preview evidence hash: ${HASHES.july14Preview}`),
    HASHES.july14Preview,
  );
  assert.equal(parseJiraStatus("Jira status To Do. Hold recorded."), "To Do");
  assert.equal(parseJiraStatus("Jira status Done. No hold is visible in this view."), "Done");
  assert.equal(parseJiraStatus("Nothing here"), null);
  assert.deepEqual(parsePreviewLabel("Requiring review: 16 to 11. Timeline and arithmetic: preview, not saved."), {
    before: 16,
    after: 11,
  });
  assert.equal(parsePreviewLabel("No preview"), null);
});

test("parseImpactWithdrawals reads both revisions and both look-back hashes", () => {
  const entries = parseImpactWithdrawals(WITHDRAWAL_TEXT);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].customer, "Fictional Customer B");
  assert.equal(entries[0].lotId, "GP-26Q2");
  assert.equal(entries[0].issueKey, "LAB-12");
  assert.equal(entries[0].originalRevision, "rev-original-1");
  assert.equal(entries[0].originalHash, HASHES.baseline);
  assert.equal(entries[0].supersedingRevision, "rev-superseding-2");
  assert.equal(entries[0].supersedingHash, HASHES.correctedExport);
  assert.deepEqual(parseImpactWithdrawals("Impact assessment record\nAssumptions"), []);
});

test("customerLetters reads names and lists", () => {
  assert.deepEqual(customerLetters("Fictional Customer B, Fictional Customer C"), ["B", "C"]);
  assert.deepEqual(customerLetters("Fictional Customer C"), ["C"]);
  assert.deepEqual(customerLetters("None"), []);
  assert.deepEqual(customerLetters(""), []);
  assert.deepEqual(customerLetters(["Fictional Customer A"]), ["A"]);
});

test("checkBaselinePanel passes the expected baseline and fails wrong counts", () => {
  const good = checkBaselinePanel({
    verdicts: { stillConforms: 49, nowFails: 8, indeterminate: 8 },
    consequence: parseConsequence(BASELINE_CONSEQUENCE),
    lots: parseLotsTable(LOT_ROWS),
    evidenceHash: HASHES.baseline,
  });
  assert.ok(good.every((check) => check.pass));
  assert.deepEqual(good.map((check) => check.id), [
    "baseline_totals",
    "baseline_customers",
    "baseline_hash",
  ]);
  const bad = checkBaselinePanel({
    verdicts: { stillConforms: 49, nowFails: 7, indeterminate: 8 },
    consequence: parseConsequence(CORRECTED_CONSEQUENCE),
    lots: parseLotsTable(LOT_ROWS),
    evidenceHash: "0".repeat(64),
  });
  assert.ok(bad.every((check) => !check.pass));
});

test("checkCorrectionPreview passes the expected swap table and catches a wrong customer line", () => {
  const good = checkCorrectionPreview(PREVIEW_TABLE);
  assert.equal(good.pass, true);
  const wrong = structuredClone(PREVIEW_TABLE);
  wrong["Shipped customers needing review"].proposed = "Fictional Customer B, Fictional Customer C";
  const bad = checkCorrectionPreview(wrong);
  assert.equal(bad.pass, false);
  assert.equal(bad.observed.shippedCustomers.proposed.includes("B"), true);
  const wrongLot = structuredClone(PREVIEW_TABLE);
  wrongLot["GP-26Q4 flagged (unshipped)"].proposed = "7";
  assert.equal(checkCorrectionPreview(wrongLot).pass, false);
});

test("checkCorrectedPanel passes the expected corrected evidence and fails stale lists or hashes", () => {
  const good = checkCorrectedPanel({
    verdicts: { stillConforms: 49, nowFails: 8, indeterminate: 8 },
    consequence: parseConsequence(CORRECTED_CONSEQUENCE),
    lots: parseLotsTable(LOT_ROWS),
    evidenceHash: HASHES.correctedExport,
  });
  assert.ok(good.every((check) => check.pass));
  const bad = checkCorrectedPanel({
    verdicts: { stillConforms: 49, nowFails: 8, indeterminate: 8 },
    consequence: parseConsequence(BASELINE_CONSEQUENCE),
    lots: parseLotsTable(LOT_ROWS),
    evidenceHash: HASHES.baseline,
  });
  assert.equal(bad.find((check) => check.id === "correction_saved_totals").pass, true);
  assert.equal(bad.find((check) => check.id === "correction_saved_customers").pass, false);
  assert.equal(bad.find((check) => check.id === "correction_saved_hash").pass, false);
});

function passingSteps() {
  const checksFor = (step) => {
    const ids = new Set(EXPECTATIONS.filter((expectation) => expectation.step === step).flatMap((expectation) => expectation.checks));
    return [...ids].map((id) => ({ id, pass: true, required: true, expected: "expected", observed: "observed" }));
  };
  // Steps 1, 3, 4, 5, 6 and 7 carry the expected-outcome checks. Step 2 adds its own.
  return STEPS.map((meta) => ({
    ...meta,
    elapsedMs: 1000 * meta.step,
    screenshot: `0${meta.step}-step.png`,
    jiraStatus: "To Do",
    evidenceHash: null,
    checks: [
      ...checksFor(meta.step),
      ...(meta.step === 2 ? [{ id: "baseline_totals", pass: true, required: true, expected: "e", observed: "o" }] : []),
      ...(meta.step === 2 ? [{ id: "optional_extra", pass: false, required: false, expected: "e", observed: "o" }] : []),
    ],
    notes: [],
    refusals: [],
  }));
}

test("stepStatus requires every required check and treats optional checks as warnings", () => {
  assert.equal(stepStatus({ checks: [{ id: "a", pass: true, required: true }] }), "PASS");
  assert.equal(stepStatus({ checks: [{ id: "a", pass: true }, { id: "b", pass: false, required: false }] }), "PASS");
  assert.equal(stepStatus({ checks: [{ id: "a", pass: true }, { id: "b", pass: false }] }), "FAIL");
  assert.equal(stepStatus({ checks: [] }), "FAIL");
  assert.equal(stepStatus({ checks: [{ id: "a", pass: true }], error: "boom" }), "FAIL");
});

test("compareExpectations maps checks to the expected outcomes", () => {
  const steps = passingSteps();
  const expectations = compareExpectations(steps);
  assert.equal(expectations.length, EXPECTATIONS.length);
  assert.ok(expectations.every((expectation) => expectation.pass));
  steps[3].checks.find((check) => check.id === "correction_preview").pass = false;
  const failed = compareExpectations(steps).find((expectation) => expectation.id === "two_reading_correction");
  assert.equal(failed.pass, false);
  assert.equal(failed.parts.find((part) => part.id === "correction_preview").pass, false);
  const missing = compareExpectations([{ step: 1, checks: [] }]);
  assert.ok(missing.every((expectation) => !expectation.pass));
});

test("buildSummary passes only when all seven steps and every expectation pass", () => {
  const summary = buildSummary({
    candidateCommit: "abc123",
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:01:00.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: passingSteps(),
    playwright: "playwright-core",
  });
  assert.equal(summary.outcome, "PASS");
  assert.equal(summary.candidateCommit, "abc123");
  assert.equal(summary.elapsedMs, 60000);
  assert.equal(summary.steps.length, 7);
  assert.ok(summary.steps.every((step) => step.status === "PASS"));

  const broken = passingSteps();
  broken[5].checks.find((check) => check.id === "release_succeeds").pass = false;
  const failed = buildSummary({ candidateCommit: "abc123", startedAt: null, finishedAt: null, siteMasked: "ac*******", releaseStatus: "Done", steps: broken });
  assert.equal(failed.outcome, "FAIL");
  assert.equal(failed.steps[5].status, "FAIL");
  assert.equal(failed.expectations.find((expectation) => expectation.id === "release_succeeds").pass, false);
  assert.equal(failed.expectations.find((expectation) => expectation.id === "renewed_approval").pass, true);
});

test("buildSummary pads missing steps and respects fatal errors", () => {
  const summary = buildSummary({
    candidateCommit: "abc123",
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:00:10.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: passingSteps().slice(0, 2),
    fatalError: "selector not found",
  });
  assert.equal(summary.outcome, "FAIL");
  assert.equal(summary.fatalError, "selector not found");
  assert.equal(summary.steps.length, 7);
  assert.equal(summary.steps[2].status, "FAIL");
  assert.equal(summary.steps[2].error, "Step not run.");
  const clean = buildSummary({
    candidateCommit: "abc123",
    startedAt: null,
    finishedAt: null,
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: passingSteps().slice(0, 2),
  });
  assert.equal(clean.outcome, "FAIL");
});

test("renderSummaryMarkdown shows PASS/FAIL per step and expectation, and no em or en dashes", () => {
  const summary = buildSummary({
    candidateCommit: "deadbeef",
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:01:00.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: passingSteps(),
  });
  summary.refusals.push({ step: 3, classification: "validator", message: "Release requirements are outstanding.", outcome: "refused", statusAfter: "To Do" });
  const markdown = renderSummaryMarkdown(summary);
  assert.match(markdown, /^# As-Found judge rehearsal summary/);
  assert.match(markdown, /Outcome: \*\*PASS\*\*/);
  assert.match(markdown, /Candidate commit: `deadbeef`/);
  assert.match(markdown, /\| 1 \| Configure \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 7 \| Preview 14 July \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 1 \| \*\*PASS\*\* \| setup_rail: PASS observed/);
  assert.match(markdown, /Step 3: \*\*validator\*\* - Release requirements are outstanding\./);
  assert.ok(!markdown.includes("atlassian.net"));
  assert.ok(!markdown.includes("\u2014"));
  assert.ok(!markdown.includes("\u2013"));
  const failed = structuredClone(summary);
  failed.steps[2].status = "FAIL";
  failed.steps[2].error = "Release was not refused";
  failed.outcome = "FAIL";
  const failedMarkdown = renderSummaryMarkdown(failed);
  assert.match(failedMarkdown, /Outcome: \*\*FAIL\*\*/);
  assert.match(failedMarkdown, /\| 3 \| Approve the original hold \| \*\*FAIL\*\*/);
  assert.match(failedMarkdown, /Error: Release was not refused/);
});

test("selectors map is well formed and carries the labels read from source", async () => {
  const { selectors, routes } = await import("./selectors.mjs");
  const valid = (matcher) =>
    matcher &&
    typeof matcher === "object" &&
    ((typeof matcher.role === "string" && (matcher.name === undefined || typeof matcher.name === "string" || matcher.name instanceof RegExp)) ||
      typeof matcher.css === "string" ||
      typeof matcher.text === "string");
  for (const [group, entries] of Object.entries(selectors)) {
    for (const [key, value] of Object.entries(entries)) {
      const matchers = typeof value === "function" ? value("Done") : Array.isArray(value) ? value : [value];
      assert.ok(matchers.length > 0, `${group}.${key} is empty`);
      for (const matcher of matchers) assert.ok(valid(matcher), `${group}.${key} has an invalid matcher`);
    }
  }
  assert.equal(selectors.admin.prepareButton.name, "Prepare hero walkthrough");
  assert.equal(selectors.admin.checkWorkflowButton.name, "Check release workflow");
  assert.equal(selectors.panel.draftNoticeQ2Button.name, "Draft notice for lot GP-26Q2");
  assert.equal(selectors.panel.reviewContainmentLink.name, "Review containment");
  assert.equal(selectors.panel.clearPreviewButton.name, "Clear preview");
  assert.equal(selectors.lab.loadCorrectedExportButton.name, "Load corrected export");
  assert.equal(selectors.lab.previewImportButton.name, "Preview import");
  assert.equal(selectors.lab.returnToFailedCalibration.name, "Return to failed calibration");
  assert.ok(selectors.jira.transitionTarget("Done").some((matcher) => matcher.role === "button" && matcher.name === "Done"));
  assert.equal(typeof routes.configurePath, "string");
});

test("formatCounts summarises the counts recorded at each step", () => {
  const text = formatCounts({
    verdicts: { stillConforms: 49, nowFails: 8, indeterminate: 8 },
    inScope: 65,
    requireReview: 16,
    shippedCustomers: ["B", "C"],
    unshipped: [{ lot: "GP-26Q4", results: 7 }],
  });
  assert.equal(text, "49/8/8; in scope 65; review 16; shipped B, C; unshipped GP-26Q4:7");
  assert.equal(formatCounts({ referenceRows: { matched: 71, total: 71 } }), "reference 71/71");
  assert.equal(formatCounts({ preview: { before: 16, after: 11 } }), "preview review 16 to 11");
  assert.equal(formatCounts(null), "");
});
