// Offline unit tests for the pure parts of the judge rehearsal.
// Run with: node --test scripts/judge-rehearsal/rehearsal.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  EXPECTATIONS,
  HASHES,
  STEPS,
  VALIDATOR_ERROR,
  VALIDATOR_REFUSAL,
  buildSummary,
  checkBaselinePanel,
  checkCorrectedPanel,
  checkCorrectionPreview,
  classifyRefusal,
  compareExpectations,
  customerLetters,
  decideTransition,
  extractRefusalMessage,
  formatCounts,
  july14PreviewPass,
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
  redactDeep,
  redactHost,
  refusalCheckPasses,
  renderSummaryMarkdown,
  sameStatus,
  selfTestPassed,
  siteFromUrl,
  statusUnchanged,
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

test("redactDeep removes the raw host from every string in a summary, including nested observations", () => {
  const summary = {
    outcome: "FAIL",
    elapsedMs: 1200,
    fatalError: null,
    steps: [
      {
        step: 3,
        refusal: { classification: "other", message: "Could not reach https://ACME-TEST.example/browse/LAB-1" },
        checks: [{ id: "initial_release_refused", pass: false, observed: { message: "acme-test.example said no", lines: ["see acme-test.example/x"] } }],
      },
    ],
  };
  const clean = redactDeep(summary, "acme-test.example");
  assert.ok(!JSON.stringify(clean).toLowerCase().includes("acme-test.example"));
  assert.equal(clean.steps[0].refusal.message, "Could not reach https://ac*******/browse/LAB-1");
  assert.equal(clean.steps[0].checks[0].observed.lines[0], "see ac*******/x");
  assert.equal(clean.steps[0].checks[0].pass, false);
  assert.equal(clean.elapsedMs, 1200);
  assert.equal(clean.fatalError, null);
  assert.ok(summary.steps[0].refusal.message.includes("ACME-TEST.example"));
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

// Strings below are copied verbatim from the app source at codex/m2-m3 (9ce17ca).
// forge/src/containment.ts:69-70 (RELEASE_APPROVAL_REQUIRED, the validator errorMessage, index.ts:1409).
const VALIDATOR_SENTENCE =
  "Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person.";
// forge/src/index.ts:1411-1417 (the validator's catch path).
const VALIDATOR_CRASH =
  "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.";
// forge/ui/src/Panel.tsx:1501-1505 (the lot panel gate line, both branches).
const PANEL_GATE_LINES = ["Release requirements are outstanding.", "The current evidence satisfies the release requirements."];
// forge/src/containment.ts:1781-1785 (the approval comment posted on the lot), composed as the app composes it.
const APPROVAL_COMMENT =
  "Second-person approval recorded for lot GP-26Q4. Computed evidence; disposition by a qualified person. Hold 2." +
  " This approval covers this source only. Release requires current approval of every outstanding cause." +
  " The hold was placed by a fictional sample technician on sample data. This approval is part of the sample walkthrough, not a real quality decision.";
// forge/src/actions.ts:1440, 1484, 1537 (Rovo action summaries) and forge/manifest.yml:125 (the validator module name).
const ROVO_AND_MODULE_LINES = [
  "Release is refused for lot GP-26Q4: it is flagged by LAB-1 and no hold is recorded. A hold must be placed under source calibration LAB-1, then a different person must approve the current evidence before release.",
  "Release is refused for lot GP-26Q4 on the current evidence. The hold is for older evidence. A different person must approve the current evidence under source calibration LAB-1 before release. Who may approve: anyone but the holder.",
  "The recorded second-person approval matches the current evidence (report hash abc, Lab revision 7). No Containment approval step is outstanding; the Containment release gate and Jira's other workflow rules still decide the release transition to Done.",
  "Containment release gate",
];

test("classifyRefusal accepts only the validator's exact errorMessage as a validator refusal, and the setup probe form as its own class", () => {
  assert.equal(VALIDATOR_REFUSAL, VALIDATOR_SENTENCE);
  assert.equal(VALIDATOR_ERROR, VALIDATOR_CRASH);
  assert.equal(classifyRefusal(VALIDATOR_SENTENCE), "validator");
  // The " Verification reference <ref>." suffix is the setup probe's refusal (containment.ts:274-275), not proof of the gate.
  assert.equal(classifyRefusal(`${VALIDATOR_SENTENCE} Verification reference 4f2a-91c.`), "validator-setup-check");
  assert.equal(classifyRefusal(`Error: ${VALIDATOR_SENTENCE} Verification reference 4f2a-91c.`), "validator-setup-check");
  assert.equal(classifyRefusal(`${VALIDATOR_SENTENCE} Verification reference 4f2a-91c. Retry later.`), "other");
  assert.equal(classifyRefusal(`Error: ${VALIDATOR_SENTENCE}`), "validator");
  assert.equal(classifyRefusal(`  ${VALIDATOR_SENTENCE.replace(/ /g, "  ")}  `), "validator");
  assert.equal(classifyRefusal(`${VALIDATOR_SENTENCE} Retry later.`), "other");
  assert.equal(classifyRefusal(VALIDATOR_CRASH), "validator-error");
  for (const line of PANEL_GATE_LINES) assert.equal(classifyRefusal(line), "other", line);
  assert.equal(classifyRefusal(APPROVAL_COMMENT), "other");
  for (const line of ROVO_AND_MODULE_LINES) assert.equal(classifyRefusal(line), "other", line);
});

test("classifyRefusal allows only a short Jira prefix before the gate sentence", () => {
  assert.equal(classifyRefusal(`Error: ${VALIDATOR_SENTENCE}`), "validator");
  assert.equal(classifyRefusal(`Transition failed. ${VALIDATOR_SENTENCE}`), "validator");
  assert.equal(classifyRefusal(`${"x".repeat(80)}: ${VALIDATOR_SENTENCE}`), "validator");
  assert.equal(classifyRefusal(`${"x".repeat(81)}: ${VALIDATOR_SENTENCE}`), "other");
  assert.equal(classifyRefusal(`Rovo: the gate reported ${VALIDATOR_SENTENCE}`), "other");
  assert.equal(classifyRefusal(`X commented: the gate said ${VALIDATOR_SENTENCE}`), "other");
  assert.equal(classifyRefusal(`${VALIDATOR_SENTENCE} ${VALIDATOR_SENTENCE}`), "other");
});

test("a one-line permission, timeout, forbidden or crash prefix is never a validator refusal and never passes", () => {
  const gate = VALIDATOR_SENTENCE;
  const cases = [
    [`You don't have permission to transition this work item. ${gate}`, "permission", "refused"],
    [`The request timed out. ${gate}`, "timeout", "refused"],
    [`403 Forbidden ${gate}`, "permission", "refused"],
    [`${VALIDATOR_CRASH} ${gate}`, "other", "unobserved"],
  ];
  for (const [line, expected, outcome] of cases) {
    assert.equal(classifyRefusal(line), expected, line);
    const attempt = decideTransition({ newLines: [line], statusAfter: "To Do", releaseStatus: "Done", waitedSeconds: 6 });
    assert.equal(attempt.outcome, outcome, line);
    assert.notEqual(attempt.classification, "validator", line);
    assert.equal(refusalCheckPasses(attempt, "To Do", "To Do", "Done"), false, line);
  }
});

test("the setup probe refusal form never passes even beside a clean validator refusal", () => {
  const setupCheck = `${VALIDATOR_SENTENCE} Verification reference 4f2a-91c.`;
  const alone = decideTransition({ newLines: [setupCheck], statusAfter: "To Do", releaseStatus: "Done", waitedSeconds: 6 });
  assert.equal(alone.outcome, "refused");
  assert.equal(alone.classification, "validator-setup-check");
  assert.equal(refusalCheckPasses(alone, "To Do", "To Do", "Done"), false);
  const beside = decideTransition({ newLines: [VALIDATOR_SENTENCE, setupCheck], statusAfter: "To Do", releaseStatus: "Done", waitedSeconds: 6 });
  assert.equal(beside.classification, "validator-setup-check");
  assert.equal(refusalCheckPasses(beside, "To Do", "To Do", "Done"), false);
  assert.equal(refusalCheckPasses(decideTransition({ newLines: [VALIDATOR_SENTENCE], statusAfter: "To Do", releaseStatus: "Done", waitedSeconds: 6 }), "To Do", "To Do", "Done"), true);
});

test("classifyRefusal separates permission errors and timeouts and ignores issue keys", () => {
  assert.equal(classifyRefusal("You do not have permission to transition this issue."), "permission");
  assert.equal(classifyRefusal("403 Forbidden"), "permission");
  assert.equal(classifyRefusal("Access denied"), "permission");
  assert.equal(classifyRefusal("The request timed out."), "timeout");
  assert.equal(classifyRefusal("Gateway Timeout"), "timeout");
  assert.equal(classifyRefusal("net::ERR_CONNECTION_RESET"), "timeout");
  assert.equal(classifyRefusal("LAB-403 Draft customer notice"), "other");
  assert.equal(classifyRefusal("LAB-504"), "other");
  assert.equal(classifyRefusal("Something went wrong."), "other");
  assert.equal(classifyRefusal(""), "none");
  assert.equal(classifyRefusal(undefined), "none");
  assert.ok(looksLikeErrorMessage("Something went wrong."));
  assert.ok(!looksLikeErrorMessage("Done"));
});

test("extractRefusalMessage never reports a validator refusal while a crash, permission or timeout line is present", () => {
  const alone = extractRefusalMessage(["Issue updated", VALIDATOR_SENTENCE].join("\n"));
  assert.equal(alone.classification, "validator");
  assert.equal(alone.message, VALIDATOR_SENTENCE);
  assert.equal(alone.signals.length, 1);
  const withPermission = extractRefusalMessage([VALIDATOR_SENTENCE, "Permission denied"].join("\n"));
  assert.equal(withPermission.classification, "permission");
  assert.equal(withPermission.signals.length, 2);
  assert.equal(extractRefusalMessage([VALIDATOR_SENTENCE, "Request timed out"].join("\n")).classification, "timeout");
  assert.equal(extractRefusalMessage([VALIDATOR_SENTENCE, VALIDATOR_CRASH].join("\n")).classification, "validator-error");
  const appText = extractRefusalMessage([...PANEL_GATE_LINES, APPROVAL_COMMENT, ...ROVO_AND_MODULE_LINES].join("\n"));
  assert.deepEqual(appText, { classification: "none", message: "", signals: [] });
});

test("statusUnchanged needs two real equal reads that are not the release status", () => {
  assert.equal(sameStatus("To Do", " to do "), true);
  assert.equal(sameStatus(null, null), false);
  assert.equal(sameStatus("", ""), false);
  assert.equal(statusUnchanged("To Do", "To Do", "Done"), true);
  assert.equal(statusUnchanged(null, null, "Done"), false);
  assert.equal(statusUnchanged("To Do", null, "Done"), false);
  assert.equal(statusUnchanged("To Do", "Done", "Done"), false);
  assert.equal(statusUnchanged("Done", "Done", "Done"), false);
});

test("decideTransition reads the status before treating new lines as a refusal", () => {
  const released = decideTransition({ newLines: [APPROVAL_COMMENT, "Release requirements are outstanding."], statusAfter: "Done", releaseStatus: "Done", waitedSeconds: 6 });
  assert.equal(released.outcome, "released");
  const releasedDespiteSentence = decideTransition({ newLines: [VALIDATOR_SENTENCE], statusAfter: "done", releaseStatus: "Done", waitedSeconds: 6 });
  assert.equal(releasedDespiteSentence.outcome, "released");
  const refused = decideTransition({ newLines: ["Issue updated", VALIDATOR_SENTENCE], statusAfter: "To Do", releaseStatus: "Done", waitedSeconds: 6 });
  assert.equal(refused.outcome, "refused");
  assert.equal(refused.classification, "validator");
  const appOnly = decideTransition({ newLines: [APPROVAL_COMMENT, ...PANEL_GATE_LINES], statusAfter: "To Do", releaseStatus: "Done", waitedSeconds: 6 });
  assert.equal(appOnly.outcome, "unobserved");
  assert.equal(appOnly.classification, "none");
  assert.match(appOnly.message, /within 6 s/);
  const otherError = decideTransition({ newLines: ["Something went wrong."], statusAfter: "To Do", releaseStatus: "Done", waitedSeconds: 6 });
  assert.deepEqual([otherError.outcome, otherError.classification], ["unobserved", "other"]);
});

test("refusalCheckPasses passes only a validator refusal alone with the status proven unchanged", () => {
  const attempt = (newLines, statusAfter) => decideTransition({ newLines, statusAfter, releaseStatus: "Done", waitedSeconds: 6 });
  assert.equal(refusalCheckPasses(attempt([VALIDATOR_SENTENCE], "To Do"), "To Do", "To Do", "Done"), true);
  assert.equal(refusalCheckPasses(attempt([VALIDATOR_SENTENCE], null), null, null, "Done"), false);
  assert.equal(refusalCheckPasses(attempt([VALIDATOR_CRASH], "To Do"), "To Do", "To Do", "Done"), false);
  assert.equal(refusalCheckPasses(attempt([VALIDATOR_SENTENCE, "Permission denied"], "To Do"), "To Do", "To Do", "Done"), false);
  assert.equal(refusalCheckPasses(attempt([VALIDATOR_SENTENCE, "Request timed out"], "To Do"), "To Do", "To Do", "Done"), false);
  assert.equal(refusalCheckPasses(attempt(["Release requirements are outstanding."], "To Do"), "To Do", "To Do", "Done"), false);
  assert.equal(refusalCheckPasses(attempt([APPROVAL_COMMENT], "To Do"), "To Do", "To Do", "Done"), false);
  assert.equal(refusalCheckPasses(attempt(ROVO_AND_MODULE_LINES, "To Do"), "To Do", "To Do", "Done"), false);
  assert.equal(refusalCheckPasses(attempt([VALIDATOR_SENTENCE], "Done"), "To Do", "Done", "Done"), false);
});

test("selfTestPassed accepts only the sample-ready Self-test message", () => {
  const reference = { matched: 71, total: 71 };
  // forge/static/admin.ts:998-1002.
  assert.equal(selfTestPassed({ statusText: "Investigation ready. Core setup self-test passed.", reference, problem: "" }), true);
  assert.equal(selfTestPassed({ statusText: "Core setup self-test passed. Finish Create sample lab, then run Self-test again.", reference, problem: "" }), false);
  assert.equal(selfTestPassed({ statusText: "Setup needs attention. Follow the fixes below, then run Self-test again.", reference, problem: "" }), false);
  assert.equal(selfTestPassed({ statusText: "Investigation ready. Core setup self-test passed.", reference: { matched: 70, total: 71 }, problem: "" }), false);
  assert.equal(selfTestPassed({ statusText: "Investigation ready. Core setup self-test passed.", reference: null, problem: "" }), false);
  assert.equal(selfTestPassed({ statusText: "Investigation ready. Core setup self-test passed.", reference, problem: "Broken" }), false);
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

test("july14PreviewPass requires the asset-tag marker, review 16 to 11 and 54 / 4 / 7", () => {
  const good = {
    isAssetTag: true,
    label: { before: 16, after: 11 },
    counts: { stillConforms: 54, nowFails: 4, indeterminate: 7 },
  };
  assert.equal(july14PreviewPass(good), true);
  assert.equal(july14PreviewPass({ ...good, isAssetTag: false }), false);
  assert.equal(july14PreviewPass({ ...good, isAssetTag: undefined }), false);
  for (const [field, value] of [["before", 15], ["after", 12], ["before", 17], ["after", 10]]) {
    assert.equal(july14PreviewPass({ ...good, label: { ...good.label, [field]: value } }), false, `${field} ${value}`);
  }
  for (const field of ["stillConforms", "nowFails", "indeterminate"]) {
    assert.equal(july14PreviewPass({ ...good, counts: { ...good.counts, [field]: good.counts[field] + 1 } }), false, field);
    assert.equal(july14PreviewPass({ ...good, counts: { ...good.counts, [field]: undefined } }), false, field);
  }
  assert.equal(july14PreviewPass({ ...good, label: undefined }), false);
  assert.equal(july14PreviewPass({ ...good, counts: undefined }), false);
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
  assert.match(markdown, /^# Containment judge rehearsal summary/);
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
  assert.equal(selectors.admin.prepareButton.name, "Run guided setup");
  assert.equal(selectors.panel.lotLink.name, "Open lot GP-26Q4");
  assert.equal(selectors.admin.checkWorkflowButton.name, "Check release workflow");
  assert.equal(selectors.panel.draftNoticeQ2Button.name, "Draft notice for lot GP-26Q2");
  assert.equal(selectors.panel.reviewContainmentLink.name, "Review containment");
  assert.equal(selectors.panel.clearPreviewButton.name, "Clear preview");
  assert.equal(selectors.lab.loadCorrectedExportButton.name, "Load corrected export");
  assert.equal(selectors.lab.previewImportButton.name, "Preview import");
  assert.equal(selectors.lab.returnToFailedCalibration.name, "Return to failed calibration");
  assert.ok(selectors.jira.transitionTarget("Done").some((matcher) => matcher.role === "button" && matcher.name === "Done"));
  // Test yourself markup at codex/m2-m3: <section className="challenge"><details> (forge/ui/src/Challenge.tsx:678-679).
  assert.equal(selectors.panel.challengeDetails.css, "section.challenge > details");
  assert.ok(selectors.panel.challengeCards.css.startsWith("section.challenge > details "));
  const opener = selectors.jira.currentStatusButton("To Do");
  assert.equal(opener[0].name, "To Do");
  assert.equal(opener[0].exact, true);
  assert.ok(opener[1].name.test("To Do, change status"));
  assert.ok(!opener[1].name.test("Not To Do"));
  assert.ok(selectors.jira.currentStatusButton("In (QA).").every((matcher) => matcher.role === "button"));
  assert.equal(typeof routes.configurePath, "string");
});

test("selectors and ready wording match the real admin and panel UI strings", async () => {
  const html = await readFile(new URL("../../forge/static/index.html", import.meta.url), "utf8");
  const admin = await readFile(new URL("../../forge/static/admin.ts", import.meta.url), "utf8");
  const panel = await readFile(new URL("../../forge/ui/src/Panel.tsx", import.meta.url), "utf8");
  assert.match(html, /<button\s+id="prepare-walkthrough"[^>]*>\s*Run guided setup\s*<\/button>/);
  assert.ok(admin.includes('status.textContent = "Guided setup ready. Open the failed calibration to begin.";'));
  assert.ok(panel.includes("aria-label={`Open lot ${lot.lot}`}"));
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
