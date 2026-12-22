// Offline unit tests for the pure parts of the judge rehearsal.
// Run with: node --test scripts/judge-rehearsal/rehearsal.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { issuePage } from "./offline.mjs";
import {
  compactItems,
  createStepContext,
  openAdminFrame,
  readConfig,
  step1OpenConfigure,
  step10ReapproveRelease,
  step2Preview,
  step3GuidedSetup,
  step4OpenLookBack,
  step5DraftNotice,
  step6FirstRefusal,
  step7ApproveOriginal,
  step8ImportCorrection,
  step9StaleRefusalWithdraw,
} from "./rehearse.mjs";
import {
  EXPECTATIONS,
  HASHES,
  STEPS,
  VALIDATOR_ERROR,
  VALIDATOR_REFUSAL,
  VALIDATOR_REFUSAL_REASONS,
  activeExpectations,
  buildSummary,
  checkBaselinePanel,
  checkCorrectedPanel,
  checkCorrectionPreview,
  checkCorrectionPreviewPanel,
  checkCustomCorrectionPreview,
  checkInvestigationPreview,
  classifyRefusal,
  compareExpectations,
  customerLetters,
  decideTransition,
  extractRefusalMessage,
  formatCounts,
  formatMilliseconds,
  hasVerdictCounts,
  july14PreviewPass,
  looksLikeErrorMessage,
  maskHost,
  normalizePreviewLabel,
  parseConsequence,
  parseEvidenceHash,
  parseImpactWithdrawals,
  parseJiraStatus,
  parseLabHeaderCounts,
  parseLotsTable,
  parseMeasurementTotal,
  parsePreviewComparison,
  parsePreviewCounts,
  parsePreviewExchangeHashes,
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
  timingMarks,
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

// Strings below are copied from the app source at the refshort commit.
// forge/src/containment.ts (RELEASE_APPROVAL_REQUIRED, the generic validator errorMessage).
const VALIDATOR_SENTENCE =
  "Release requirements are not verified for this lot. Check the lot panel, then use Hold, Repair hold or Approve release as shown.";
// forge/src/containment.ts (refusalWithReference, the setup probe's opening sentence).
const SETUP_CHECK_SENTENCE = "Release requirements are not verified for this lot.";
// forge/src/index.ts (the validator's catch path).
const VALIDATOR_CRASH =
  "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.";
// forge/ui/src/Panel.tsx:1526-1531 (the lot panel gate line, both branches).
const PANEL_GATE_LINES = ["Release requirements are outstanding.", "The current evidence satisfies the release requirements."];
// forge/src/containment.ts:1801-1806 (the approval comment posted on the lot).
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
  // The setup probe's refusal is its opening plus " Verification reference <ref>." (containment.ts).
  assert.equal(classifyRefusal(`${SETUP_CHECK_SENTENCE} Verification reference 4f2a-91c.`), "validator-setup-check");
  assert.equal(classifyRefusal(`Error: ${SETUP_CHECK_SENTENCE} Verification reference 4f2a-91c.`), "validator-setup-check");
  assert.equal(classifyRefusal(`${SETUP_CHECK_SENTENCE} Verification reference 4f2a-91c. Retry later.`), "other");
  assert.equal(classifyRefusal(`${VALIDATOR_SENTENCE} Verification reference 4f2a-91c.`), "other");
  assert.equal(classifyRefusal(SETUP_CHECK_SENTENCE), "other");
  assert.equal(classifyRefusal(`Error: ${VALIDATOR_SENTENCE}`), "validator");
  assert.equal(classifyRefusal(`  ${VALIDATOR_SENTENCE.replace(/ /g, "  ")}  `), "validator");
  assert.equal(classifyRefusal(`${VALIDATOR_SENTENCE} Retry later.`), "other");
  assert.equal(VALIDATOR_REFUSAL_REASONS.length, 6);
  for (const reason of VALIDATOR_REFUSAL_REASONS) {
    assert.equal(classifyRefusal(reason), "validator", reason);
    assert.equal(classifyRefusal(`Error: ${reason}`), "validator", reason);
    assert.equal(classifyRefusal(`${reason} Retry later.`), "other", reason);
    assert.ok(reason.length <= 140, `${reason.length}: ${reason}`);
  }
  assert.equal(classifyRefusal(VALIDATOR_CRASH), "validator-error");
  for (const line of PANEL_GATE_LINES) assert.equal(classifyRefusal(line), "other", line);
  assert.equal(classifyRefusal(APPROVAL_COMMENT), "other");
  for (const line of ROVO_AND_MODULE_LINES) assert.equal(classifyRefusal(line), "other", line);
});

test("VALIDATOR_REFUSAL_REASONS matches the native refusal messages in containment.ts", async () => {
  const source = await readFile(new URL("../../forge/src/containment.ts", import.meta.url), "utf8");
  for (const reason of VALIDATOR_REFUSAL_REASONS) {
    assert.ok(source.includes(`"${reason}"`), `containment.ts is missing the quoted literal: ${reason}`);
  }
  const start = source.indexOf("export const NATIVE_RELEASE_REFUSAL_MESSAGES = {");
  assert.ok(start >= 0, "NATIVE_RELEASE_REFUSAL_MESSAGES is declared");
  const end = source.indexOf("} as const;", start);
  assert.ok(end > start, "NATIVE_RELEASE_REFUSAL_MESSAGES is closed");
  const map = source.slice(start, end);
  const keys = [...map.matchAll(/^\s*"([a-z-]+)":/gm)].map((match) => match[1]);
  assert.ok(keys.includes("unverifiable"), "the map includes unverifiable");
  assert.equal(
    VALIDATOR_REFUSAL_REASONS.length,
    keys.filter((key) => key !== "unverifiable").length,
    "every fixed reason has one mapped context",
  );
  for (const [key, constant] of [
    ["awaiting-approval", "AWAITING_APPROVAL_REFUSAL"],
    ["approval-stale", "STALE_APPROVAL_REFUSAL"],
    ["human-hold", "HUMAN_HOLD_REFUSAL"],
    ["other-source", "OTHER_SOURCE_REFUSAL"],
    ["hold-marker", "HOLD_MARKER_REFUSAL"],
    ["source-cleared", "SOURCE_CLEARED_REFUSAL"],
    ["unverifiable", "RELEASE_APPROVAL_REQUIRED"],
  ]) {
    assert.ok(map.includes(`"${key}": ${constant},`), `${key} maps directly to ${constant}`);
  }
  const base = /export const RELEASE_APPROVAL_REQUIRED =\s*"([^"]+)"/.exec(source)?.[1];
  assert.equal(base, VALIDATOR_SENTENCE, "the generic refusal matches containment.ts");
  assert.ok(VALIDATOR_SENTENCE.length <= 140, `${VALIDATOR_SENTENCE.length}: generic refusal`);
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
  const setupCheck = `${SETUP_CHECK_SENTENCE} Verification reference 4f2a-91c.`;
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
  // forge/static/admin.ts:1001-1005.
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
    measurements: 71,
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
    measurements: 71,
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

const INVESTIGATION_PREVIEW_FIXTURE = {
  notice: "Preview only: fictional sample data computed in memory. It is not held in Jira and does not enforce release.",
  heading: "Look-back: REF-100G",
  figures: "71 measurements, 65 in scope, 16 requiring review. Step change policy (sample default): 49 still conforms, 8 now fails, 8 indeterminate.",
  consequenceText: BASELINE_CONSEQUENCE,
  evidenceHash: HASHES.baseline,
};
const CORRECTION_NOTICE =
  "Preview only: fictional sample data computed in memory. The correction is applied in memory only; nothing is saved, held or released in Jira.";
const CORRECTION_SUMMARY = [
  "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review.",
  "Fictional Customer B leaves review. Fictional Customer C stays in review.",
  "GP-26Q2 loses a failure: now fails 1 → 0, requiring review 1 → 0.",
  "GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8.",
];
const PREVIEW_CORRECTION_ROWS = [
  ["Still conforms", "49", "49"],
  ["Now fails", "8", "8"],
  ["Indeterminate", "8", "8"],
  ["In scope", "65", "65"],
  ["Requiring review", "16", "16"],
  ["Shipped customers needing review (changed)", "Fictional Customer B, Fictional Customer C", "Fictional Customer C"],
  ["GP-26Q2 now fails (changed)", "1", "0"],
  ["GP-26Q2 requiring review (shipped) (changed)", "1", "0"],
  ["GP-26Q3 now fails", "5", "5"],
  ["GP-26Q3 requiring review (shipped)", "8", "8"],
  ["GP-26Q4 now fails (changed)", "2", "3"],
  ["GP-26Q4 requiring review (unshipped) (changed)", "7", "8"],
  ["Evidence hash (changed)", HASHES.baseline, HASHES.correctedExport],
];
const PREVIEW_EVIDENCE = `Evidence hash before the exchange: ${HASHES.baseline}\nEvidence hash after the exchange: ${HASHES.correctedExport}`;

test("checkInvestigationPreview passes the in-memory baseline preview and fails a wrong figure or hash", () => {
  const good = checkInvestigationPreview(INVESTIGATION_PREVIEW_FIXTURE);
  assert.equal(good.pass, true);
  assert.equal(good.observed.counts.stillConforms, 49);
  assert.equal(good.observed.consequence.shippedLetters.join(","), "B,C");
  assert.equal(checkInvestigationPreview({ ...INVESTIGATION_PREVIEW_FIXTURE, notice: "Preview only" }).pass, false);
  assert.equal(checkInvestigationPreview({ ...INVESTIGATION_PREVIEW_FIXTURE, figures: INVESTIGATION_PREVIEW_FIXTURE.figures.replace("65 in scope", "64 in scope") }).pass, false);
  assert.equal(checkInvestigationPreview({ ...INVESTIGATION_PREVIEW_FIXTURE, figures: INVESTIGATION_PREVIEW_FIXTURE.figures.replace("8 now fails", "7 now fails") }).pass, false);
  assert.equal(checkInvestigationPreview({ ...INVESTIGATION_PREVIEW_FIXTURE, heading: "Look-back: REF-PRT" }).pass, false);
  assert.equal(checkInvestigationPreview({ ...INVESTIGATION_PREVIEW_FIXTURE, evidenceHash: HASHES.correctedExport }).pass, false);
  assert.equal(checkInvestigationPreview({ ...INVESTIGATION_PREVIEW_FIXTURE, consequenceText: CORRECTED_CONSEQUENCE }).pass, false);
});

test("parsePreviewComparison strips changed and unchanged markers and reads both preview hashes", () => {
  const table = parsePreviewComparison(PREVIEW_CORRECTION_ROWS);
  assert.equal(normalizePreviewLabel("Shipped customers needing review (unchanged)"), "Shipped customers needing review");
  assert.equal(normalizePreviewLabel("GP-26Q2 requiring review (shipped) (changed)"), "GP-26Q2 requiring review (shipped)");
  assert.equal(table["GP-26Q4 now fails"].before, "2");
  assert.equal(table["GP-26Q4 now fails"].after, "3");
  assert.equal(table["GP-26Q4 now fails"].changed, true);
  assert.deepEqual(parsePreviewExchangeHashes(PREVIEW_EVIDENCE), { before: HASHES.baseline, after: HASHES.correctedExport });
  assert.deepEqual(parsePreviewExchangeHashes("no hashes"), { before: null, after: null });
});

test("checkCorrectionPreviewPanel passes the canonical 03 to 20 result and fails changed rows, summary or hashes", () => {
  const fixture = { notice: CORRECTION_NOTICE, rows: PREVIEW_CORRECTION_ROWS, summary: CORRECTION_SUMMARY, evidenceText: PREVIEW_EVIDENCE };
  const good = checkCorrectionPreviewPanel(fixture);
  assert.equal(good.pass, true);
  assert.equal(checkCorrectionPreviewPanel({ ...fixture, notice: "Preview only" }).pass, false);
  const wrongCustomer = structuredClone(PREVIEW_CORRECTION_ROWS);
  wrongCustomer[5][2] = "Fictional Customer B, Fictional Customer C";
  assert.equal(checkCorrectionPreviewPanel({ ...fixture, rows: wrongCustomer }).pass, false);
  const wrongLot = structuredClone(PREVIEW_CORRECTION_ROWS);
  wrongLot[10][2] = "2";
  assert.equal(checkCorrectionPreviewPanel({ ...fixture, rows: wrongLot }).pass, false);
  assert.equal(checkCorrectionPreviewPanel({ ...fixture, rows: PREVIEW_CORRECTION_ROWS.filter((row) => !row[0].startsWith("Now fails")) }).pass, false);
  assert.equal(checkCorrectionPreviewPanel({ ...fixture, summary: CORRECTION_SUMMARY.slice(0, 2) }).pass, false);
  assert.equal(checkCorrectionPreviewPanel({ ...fixture, evidenceText: `Evidence hash before the exchange: ${HASHES.baseline}\nEvidence hash after the exchange: ${HASHES.baseline}` }).pass, false);
});

const CUSTOM_CONTROL_ROWS = [
  ["Still conforms", "49", "49"],
  ["Now fails", "8", "8"],
  ["Indeterminate", "8", "8"],
  ["In scope", "65", "65"],
  ["Requiring review", "16", "16"],
  ["Shipped customers needing review (unchanged)", "Fictional Customer B, Fictional Customer C", "Fictional Customer B, Fictional Customer C"],
  ["GP-26Q2 now fails", "1", "1"],
  ["GP-26Q2 requiring review (shipped)", "1", "1"],
  ["GP-26Q4 now fails", "2", "2"],
  ["GP-26Q4 requiring review (unshipped)", "7", "7"],
];
const CUSTOM_CONTROL_SUMMARY = [
  CORRECTION_SUMMARY[0],
  "No customer enters or leaves review. Fictional Customer B and Fictional Customer C stay in review.",
  "Lot failure and review counts are unchanged.",
];
const CUSTOM_CHANGED_ROWS = [
  ["Still conforms", "49", "49"],
  ["Now fails", "8", "8"],
  ["Indeterminate", "8", "8"],
  ["In scope", "65", "65"],
  ["Requiring review", "16", "16"],
  ["Shipped customers needing review (changed)", "Fictional Customer B, Fictional Customer C", "Fictional Customer C"],
  ["GP-26Q2 now fails (changed)", "1", "0"],
  ["GP-26Q2 requiring review (shipped) (changed)", "1", "0"],
  ["GP-26Q4 now fails (changed)", "2", "3"],
  ["GP-26Q4 requiring review (unshipped) (changed)", "7", "8"],
];
const CUSTOM_CONTROL_EVIDENCE = `Evidence hash before the exchange: ${HASHES.baseline}\nEvidence hash after the exchange: ${"a".repeat(64)}`;
const CUSTOM_CHANGED_EVIDENCE = `Evidence hash before the exchange: ${HASHES.baseline}\nEvidence hash after the exchange: ${"b".repeat(64)}`;

function customPreviewFixture() {
  return structuredClone({
    control: {
      caption: "Before and after the fictional exchange GP-BAL01-03 ↔ GP-BAL01-18",
      rows: CUSTOM_CONTROL_ROWS,
      summary: CUSTOM_CONTROL_SUMMARY,
      evidenceText: CUSTOM_CONTROL_EVIDENCE,
    },
    changed: {
      caption: "Before and after the fictional exchange GP-BAL01-03 ↔ GP-BAL01-17",
      rows: CUSTOM_CHANGED_ROWS,
      summary: CORRECTION_SUMMARY,
      evidenceText: CUSTOM_CHANGED_EVIDENCE,
    },
    restored: {
      caption: "Before and after the fictional exchange GP-BAL01-03 ↔ GP-BAL01-20",
      feedback: "Default example restored.",
      rows: PREVIEW_CORRECTION_ROWS,
      summary: CORRECTION_SUMMARY,
      evidenceText: PREVIEW_EVIDENCE,
    },
  });
}

test("checkCustomCorrectionPreview passes the control, changed and canonical restore sequence", () => {
  const good = checkCustomCorrectionPreview(customPreviewFixture());
  assert.equal(good.pass, true);
  assert.equal(good.observed.controlPass, true);
  assert.equal(good.observed.changedPass, true);
  assert.equal(good.observed.restoredOk, true);

  const wrongControl = customPreviewFixture();
  wrongControl.control.rows[5][2] = "Fictional Customer C";
  assert.equal(checkCustomCorrectionPreview(wrongControl).pass, false);
  assert.equal(checkCustomCorrectionPreview(wrongControl).observed.controlPass, false);

  const constantControl = customPreviewFixture();
  constantControl.control.summary = [CORRECTION_SUMMARY[0], "No customer enters or leaves review.", "Lot failure and review counts are unchanged."];
  assert.equal(checkCustomCorrectionPreview(constantControl).pass, false);

  const wrongChanged = customPreviewFixture();
  wrongChanged.changed.rows[8][2] = "2";
  assert.equal(checkCustomCorrectionPreview(wrongChanged).pass, false);
  assert.equal(checkCustomCorrectionPreview(wrongChanged).observed.controlPass, true);

  const wrongRestore = customPreviewFixture();
  wrongRestore.restored.feedback = "";
  assert.equal(checkCustomCorrectionPreview(wrongRestore).pass, false);
  const wrongCaption = customPreviewFixture();
  wrongCaption.changed.caption = "Before and after the fictional exchange GP-BAL01-03 ↔ GP-BAL01-20";
  assert.equal(checkCustomCorrectionPreview(wrongCaption).pass, false);
});

test("timingMarks and formatMilliseconds report link to verdict and link to first refusal", () => {
  const marks = timingMarks({ linkOpenedAt: 1000, firstVerdictAt: 13500, firstRefusalAt: 41000 });
  assert.deepEqual(marks, {
    linkOpenedAt: 1000,
    firstVerdictAt: 13500,
    firstRefusalAt: 41000,
    linkToVerdictMs: 12500,
    linkToFirstRefusalMs: 40000,
  });
  assert.equal(formatMilliseconds(12500), "12.5 s");
  assert.equal(formatMilliseconds(0), "0.0 s");
  assert.equal(formatMilliseconds(null), "n/a");
  assert.equal(formatMilliseconds(undefined), "n/a");
  const partial = timingMarks({ linkOpenedAt: 1000, firstVerdictAt: 500, firstRefusalAt: null });
  assert.equal(partial.linkToVerdictMs, null);
  assert.equal(partial.linkToFirstRefusalMs, null);
  assert.equal(timingMarks(null).linkToVerdictMs, null);
  assert.equal(timingMarks({ firstVerdictAt: 2000 }).linkToVerdictMs, null);
});

test("readConfig enables the custom correction preview only with REHEARSAL_CUSTOM_PREVIEW", () => {
  const baseEnv = {
    REHEARSAL_PROFILE_DIR: "C:\\rehearsal-profile",
    REHEARSAL_SITE: "https://acme-test.example",
    REHEARSAL_CONFIGURE_URL: "https://acme-test.example/configure",
  };
  const base = readConfig(baseEnv);
  assert.equal(base.customPreview, false);
  assert.equal(base.july14Preview, false);
  assert.equal(base.releaseStatus, "Done");
  assert.equal(base.site.host, "acme-test.example");
  for (const value of ["1", "true", "yes", "on", "TRUE"]) {
    assert.equal(readConfig({ ...baseEnv, REHEARSAL_CUSTOM_PREVIEW: value }).customPreview, true, value);
    assert.equal(readConfig({ ...baseEnv, REHEARSAL_JULY14_PREVIEW: value }).july14Preview, true, value);
  }
  for (const value of ["", "0", "false", "no", "custom"]) {
    assert.equal(readConfig({ ...baseEnv, REHEARSAL_CUSTOM_PREVIEW: value }).customPreview, false, value);
    assert.equal(readConfig({ ...baseEnv, REHEARSAL_JULY14_PREVIEW: value }).july14Preview, false, value);
  }
  assert.throws(() => readConfig({}), /REHEARSAL_PROFILE_DIR/);
});

test("preview selectors carry the exact guide and custom-preview labels", async () => {
  const { selectors } = await import("./selectors.mjs");
  assert.equal(selectors.preview.investigationButton.name, "Preview the investigation");
  assert.equal(selectors.preview.correctionButton.name, "Preview the correction");
  assert.equal(selectors.preview.exchangeSummary.text, "Choose two readings");
  assert.equal(selectors.preview.firstReadingSelect.name, "First reading");
  assert.equal(selectors.preview.secondReadingSelect.name, "Second reading");
  assert.equal(selectors.preview.recalculateExchangeButton.name, "Recalculate exchange");
  assert.equal(selectors.preview.useCanonicalExampleButton.name, "Use default example");
  const html = await readFile(new URL("../../forge/static/index.html", import.meta.url), "utf8");
  assert.ok(html.includes("Preview the investigation"));
  assert.ok(html.includes("Preview the correction"));
  assert.ok(html.includes('<div id="preview-report" hidden></div>'));
  if (html.includes("preview-exchange-template")) {
    for (const label of ["Choose two readings", "First reading", "Second reading", "Recalculate exchange", "Use default example"]) {
      assert.ok(html.includes(label), `index.html is missing ${label}`);
    }
  }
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

function passingSteps(options = {}) {
  const { customPreview = false, july14Preview = false } = options;
  const checksFor = (step) => {
    const ids = new Set(
      activeExpectations({ customPreview, july14Preview })
        .filter((expectation) => expectation.step === step)
        .flatMap((expectation) => expectation.checks),
    );
    return [...ids].map((id) => ({ id, pass: true, required: true, expected: "expected", observed: "observed" }));
  };
  return STEPS.map((meta) => ({
    ...meta,
    elapsedMs: 1000 * meta.step,
    screenshot: `0${meta.step}-step.png`,
    jiraStatus: "To Do",
    evidenceHash: null,
    checks: [
      ...checksFor(meta.step),
      ...(meta.step === 5 ? [{ id: "test_yourself_optional", pass: false, required: false, expected: "e", observed: "o" }] : []),
      ...(meta.step === 9 ? [{ id: "withdrawn_label", pass: false, required: false, expected: "e", observed: "o" }] : []),
    ],
    notes: [],
    refusals: [],
  }));
}

function quickstartHeadings(guide) {
  const quickstart = guide.slice(guide.indexOf("## Quickstart"), guide.indexOf("## If something goes wrong"));
  return quickstart
    .split(/\r?\n/)
    .map((line) => line.match(/^(\d+)\.\s+\*\*(.+?)\*\*/))
    .filter(Boolean)
    .map((match) => ({ step: Number(match[1]), title: match[2].replace(/\.$/, "").trim() }));
}

test("STEPS titles match the numbered Quickstart guide headings in order and the reported titles", async () => {
  assert.deepEqual(STEPS.map((step) => step.step), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(STEPS.map((step) => step.id), [
    "open-configure",
    "preview",
    "guided-setup",
    "open-look-back",
    "draft-notice",
    "first-refusal",
    "approve-original",
    "import-correction",
    "stale-refusal-withdraw",
    "reapprove-release",
  ]);
  const guide = await readFile(new URL("../../docs/release/judge-guide-final.md", import.meta.url), "utf8");
  const headings = quickstartHeadings(guide);
  assert.equal(headings.length, 10, "Quickstart must have ten numbered bold headings");
  assert.deepEqual(headings.map((heading) => heading.step), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(STEPS.map((step) => step.title), headings.map((heading) => heading.title));
  assert.deepEqual(headings.map((heading) => heading.title), [
    "Install and open Configure",
    "Preview",
    "Run guided setup",
    "Open failed calibration",
    "Draft the notice",
    "See the first refusal",
    "Approve the original evidence",
    "Import the correction",
    "See the stale refusal and withdraw the draft",
    "Re-hold, approve and release",
  ]);
  const summary = buildSummary({
    candidateCommit: "abc123",
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:01:00.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: passingSteps(),
  });
  assert.deepEqual(summary.steps.map((step) => step.title), headings.map((heading) => heading.title));
  const markdown = renderSummaryMarkdown(summary);
  for (const heading of headings) {
    assert.ok(markdown.includes(`| ${heading.step} | ${heading.title} | **PASS** |`), `summary.md is missing step ${heading.step} ${heading.title}`);
  }
});

test("activeExpectations gates the custom correction preview and July 14 exercise on their flags", () => {
  const unflagged = activeExpectations();
  assert.equal(unflagged.length, EXPECTATIONS.length - 2);
  assert.ok(!unflagged.some((expectation) => expectation.id === "custom_correction_preview"));
  assert.ok(!unflagged.some((expectation) => expectation.id === "preview_july_14"));
  const custom = activeExpectations({ customPreview: true });
  assert.equal(custom.length, EXPECTATIONS.length - 1);
  assert.ok(custom.some((expectation) => expectation.id === "custom_correction_preview"));
  assert.ok(!custom.some((expectation) => expectation.id === "preview_july_14"));
  const july = activeExpectations({ july14Preview: true });
  assert.equal(july.length, EXPECTATIONS.length - 1);
  assert.ok(july.some((expectation) => expectation.id === "preview_july_14"));
  assert.ok(!july.some((expectation) => expectation.id === "custom_correction_preview"));
  const both = activeExpectations({ customPreview: true, july14Preview: true });
  assert.equal(both.length, EXPECTATIONS.length);
  for (const id of [
    "configure_open",
    "guide_previews",
    "custom_correction_preview",
    "setup_ready",
    "baseline_look_back",
    "draft_notice",
    "initial_release_refused",
    "original_approval",
    "two_reading_correction",
    "stale_release_refused",
    "draft_withdrawn",
    "post_withdrawal_refused",
    "renewed_approval",
    "release_succeeds",
    "preview_july_14",
  ]) {
    assert.ok(both.some((expectation) => expectation.id === id), `missing expectation ${id}`);
  }
  assert.ok(EXPECTATIONS.find((expectation) => expectation.id === "initial_release_refused").checks.includes("first_refusal_status_unchanged"));
  assert.ok(EXPECTATIONS.find((expectation) => expectation.id === "post_withdrawal_refused").checks.includes("post_withdrawal_status_unchanged"));
  assert.ok(EXPECTATIONS.find((expectation) => expectation.id === "renewed_approval").checks.includes("renewed_approval_status_unchanged"));
});

test("stepStatus requires every required check and treats optional checks as warnings", () => {
  assert.equal(stepStatus({ checks: [{ id: "a", pass: true, required: true }] }), "PASS");
  assert.equal(stepStatus({ checks: [{ id: "a", pass: true }, { id: "b", pass: false, required: false }] }), "PASS");
  assert.equal(stepStatus({ checks: [{ id: "a", pass: true }, { id: "b", pass: false }] }), "FAIL");
  assert.equal(stepStatus({ checks: [] }), "FAIL");
  assert.equal(stepStatus({ checks: [{ id: "a", pass: true }], error: "boom" }), "FAIL");
});

test("compareExpectations maps checks to the expected outcomes and gates the custom preview", () => {
  const steps = passingSteps();
  const expectations = compareExpectations(steps);
  assert.equal(expectations.length, EXPECTATIONS.length - 2);
  assert.ok(expectations.every((expectation) => expectation.pass));
  assert.ok(!expectations.some((expectation) => expectation.id === "custom_correction_preview"));
  assert.ok(!expectations.some((expectation) => expectation.id === "preview_july_14"));
  steps[7].checks.find((check) => check.id === "correction_preview").pass = false;
  const failed = compareExpectations(steps).find((expectation) => expectation.id === "two_reading_correction");
  assert.equal(failed.pass, false);
  assert.equal(failed.parts.find((part) => part.id === "correction_preview").pass, false);
  const missing = compareExpectations([{ step: 1, checks: [] }]);
  assert.ok(missing.every((expectation) => !expectation.pass));
  const flagged = passingSteps({ customPreview: true });
  flagged[1].checks.find((check) => check.id === "custom_correction_preview").pass = false;
  const withFlag = compareExpectations(flagged, { customPreview: true });
  assert.equal(withFlag.length, EXPECTATIONS.length - 1);
  assert.equal(withFlag.find((expectation) => expectation.id === "custom_correction_preview").pass, false);
  assert.equal(withFlag.find((expectation) => expectation.id === "guide_previews").pass, true);
  const julySteps = passingSteps({ july14Preview: true });
  julySteps[9].checks.find((check) => check.id === "clear_preview").pass = false;
  const withJuly = compareExpectations(julySteps, { july14Preview: true });
  assert.equal(withJuly.length, EXPECTATIONS.length - 1);
  assert.equal(withJuly.find((expectation) => expectation.id === "preview_july_14").pass, false);
  assert.equal(withJuly.find((expectation) => expectation.id === "release_succeeds").pass, true);
});

test("buildSummary passes only when all ten steps and every active expectation pass", () => {
  const timing = { linkOpenedAt: 1000, firstVerdictAt: 13400, firstRefusalAt: 26000 };
  const summary = buildSummary({
    candidateCommit: "abc123",
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:01:00.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: passingSteps(),
    playwright: "playwright-core",
    timing,
  });
  assert.equal(summary.outcome, "PASS");
  assert.equal(summary.candidateCommit, "abc123");
  assert.equal(summary.elapsedMs, 60000);
  assert.equal(summary.steps.length, 10);
  assert.ok(summary.steps.every((step) => step.status === "PASS"));
  assert.equal(summary.timing.linkToVerdictMs, 12400);
  assert.equal(summary.timing.linkToFirstRefusalMs, 25000);
  assert.equal(summary.customPreview, false);

  const broken = passingSteps();
  broken[9].checks.find((check) => check.id === "release_succeeds").pass = false;
  const failed = buildSummary({ candidateCommit: "abc123", startedAt: null, finishedAt: null, siteMasked: "ac*******", releaseStatus: "Done", steps: broken });
  assert.equal(failed.outcome, "FAIL");
  assert.equal(failed.steps[9].status, "FAIL");
  assert.equal(failed.expectations.find((expectation) => expectation.id === "release_succeeds").pass, false);
  assert.equal(failed.expectations.find((expectation) => expectation.id === "renewed_approval").pass, true);

  const withCustom = passingSteps({ customPreview: true });
  withCustom[1].checks.find((check) => check.id === "custom_correction_preview").pass = false;
  const flagged = buildSummary({ candidateCommit: "abc123", startedAt: null, finishedAt: null, siteMasked: "ac*******", releaseStatus: "Done", steps: withCustom, customPreview: true });
  assert.equal(flagged.outcome, "FAIL");
  assert.equal(flagged.customPreview, true);
  assert.equal(flagged.expectations.find((expectation) => expectation.id === "custom_correction_preview").pass, false);
  const unflagged = buildSummary({ candidateCommit: "abc123", startedAt: null, finishedAt: null, siteMasked: "ac*******", releaseStatus: "Done", steps: passingSteps({ customPreview: true }), customPreview: true });
  assert.equal(unflagged.outcome, "PASS");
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
  assert.equal(summary.steps.length, 10);
  assert.equal(summary.steps[2].status, "FAIL");
  assert.equal(summary.steps[2].error, "Step not run.");
  assert.equal(summary.timing, null);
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

test("renderSummaryMarkdown shows PASS/FAIL per step, timing marks and expectations, and no em or en dashes", () => {
  const summary = buildSummary({
    candidateCommit: "deadbeef",
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:01:00.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: passingSteps(),
    timing: { linkOpenedAt: 1000, firstVerdictAt: 13400, firstRefusalAt: 26000 },
  });
  summary.refusals.push({ step: 6, classification: "validator", message: "Release requirements are outstanding.", outcome: "refused", statusAfter: "To Do" });
  const markdown = renderSummaryMarkdown(summary);
  assert.match(markdown, /^# Containment judge rehearsal summary/);
  assert.match(markdown, /Outcome: \*\*PASS\*\*/);
  assert.match(markdown, /Candidate commit: `deadbeef`/);
  assert.match(markdown, /Link to verdict: 12\.4 s/);
  assert.match(markdown, /Link to first refusal: 25\.0 s/);
  assert.match(markdown, /\| 1 \| Install and open Configure \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 2 \| Preview \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 3 \| Run guided setup \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 4 \| Open failed calibration \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 5 \| Draft the notice \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 6 \| See the first refusal \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 10 \| Re-hold, approve and release \| \*\*PASS\*\* \|/);
  assert.match(markdown, /\| 1 \| \*\*PASS\*\* \| configure_open: PASS observed/);
  assert.match(markdown, /Step 6: \*\*validator\*\* - Release requirements are outstanding\./);
  assert.ok(!markdown.includes("atlassian.net"));
  assert.ok(!markdown.includes("\u2014"));
  assert.ok(!markdown.includes("\u2013"));
  const failed = structuredClone(summary);
  failed.steps[1].status = "FAIL";
  failed.steps[1].error = "Preview did not render";
  failed.outcome = "FAIL";
  const failedMarkdown = renderSummaryMarkdown(failed);
  assert.match(failedMarkdown, /Outcome: \*\*FAIL\*\*/);
  assert.match(failedMarkdown, /\| 2 \| Preview \| \*\*FAIL\*\*/);
  assert.match(failedMarkdown, /Error: Preview did not render/);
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
  assert.equal(selectors.panel.lotsQ2Row.css, "table.lots-table tbody tr[data-lot-id='GP-26Q2']");
  assert.equal(selectors.admin.checkWorkflowButton.name, "Check release workflow");
  assert.equal(selectors.panel.draftNoticeQ2Button.name, "Draft notice for lot GP-26Q2");
  assert.equal(selectors.panel.reviewContainmentLink.name, "Review containment");
  assert.equal(selectors.panel.clearPreviewButton.name, "Clear preview");
  assert.equal(selectors.lab.loadCorrectedExportButton.name, "Load corrected export");
  assert.equal(selectors.lab.previewImportButton.name, "Preview import");
  assert.equal(selectors.lab.returnToFailedCalibration.name, "Return to failed calibration");
  assert.ok(selectors.jira.transitionTarget("Done").some((matcher) => matcher.role === "button" && matcher.name === "Done"));
  // Test yourself markup at a6dde56 (forge/ui/src/Challenge.tsx:674-676).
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

test("simulated Jira work items expose only their manifest reveal controls", async () => {
  const { selectors } = await import("./selectors.mjs");
  const require = createRequire(new URL("../../forge/package.json", import.meta.url));
  const { JSDOM } = require("jsdom");
  const { queryByRole } = require("@testing-library/dom");
  const lookback = selectors.jira.revealCalibrationPanel[0];
  const containment = selectors.jira.revealLotContext[0];
  for (const [kind, label] of [
    ["calibration", "Look-back"],
    ["lot", "Containment Lot"],
    ["instrument", "Containment Instrument"],
    [undefined, null],
  ]) {
    const issue = { key: "OPS-1", fields: { status: { name: "To Do" } }, _props: new Map([["asfound", { kind }]]) };
    const { window } = new JSDOM(issuePage(issue));
    try {
      const { body } = window.document;
      const revealLookback = queryByRole(body, lookback.role, { name: lookback.name, exact: lookback.exact });
      assert.equal(Boolean(revealLookback), kind === "calibration", `Look-back must be absent on ${kind ?? "unmapped"} issues`);
      const revealContainment = queryByRole(body, containment.role, { name: containment.name });
      assert.equal(Boolean(revealContainment), kind === "lot" || kind === "instrument");
      assert.equal((revealLookback ?? revealContainment)?.textContent ?? null, label);
      assert.equal(body.querySelectorAll("iframe[hidden]").length, label === null ? 0 : 1);
    } finally {
      window.close();
    }
  }
});

const sourceFiles = {
  html: "forge/static/index.html",
  admin: "forge/static/admin.ts",
  database: "forge/src/database.ts",
  app: "forge/ui/src/App.tsx",
  panel: "forge/ui/src/Panel.tsx",
  lab: "forge/ui/src/Lab.tsx",
  challenge: "forge/ui/src/Challenge.tsx",
  impact: "forge/ui/src/Impact.tsx",
  whatIf: "forge/ui/src/WhatIf.tsx",
  main: "forge/ui/src/main.tsx",
  setup: "forge/src/setup.ts",
  containment: "forge/src/containment.ts",
  jira: "forge/src/jira.ts",
  sample: "shared/sample-lab.ts",
  engine: "shared/engine.ts",
  manifest: "forge/manifest.yml",
};

test("rehearsal selectors and app-text regexes match their source", async (t) => {
  const { selectors } = await import("./selectors.mjs");
  const root = new URL("../../", import.meta.url);
  const sources = Object.fromEntries(await Promise.all(
    Object.entries(sourceFiles).map(async ([key, file]) => {
      const source = await readFile(new URL(file, root), "utf8");
      return [key, `\n${source.split(/\r?\n/).map((line) => line.trim()).join("\n")}\n`];
    }),
  ));
  const require = createRequire(new URL("forge/package.json", root));
  const ts = require("typescript");

  const checkSource = (context, file, ...lines) => {
    for (const line of lines) {
      assert.ok(sources[file].includes(`\n${line}\n`), `${context}: ${sourceFiles[file]} is missing ${line}`);
    }
  };
  const revealAnswers = [
    "Reveal answer: move the onset to 14 July",
    "Reveal answer: swap the two readings",
    "Reveal answer: who leaves the review list",
  ];

  // Rows carry a rendered label and, when needed, the source line that produces it.
  const cases = {
    admin: [
      ["pageHeading", "html", "Lab settings", "<h1>Lab settings</h1>"],
      ["projectSelect", "html", "Software space", '<label for="project">Software space</label>'],
      ["issueTypeSelect", "html", "Work-item type", '<label for="issue-type">Work-item type</label>'],
      ["linkTypeSelect", "html", "Work-item link type", '<label for="link-type">Work-item link type</label>'],
      ["policySelect", "html", "Saved policy", '<label for="policy">Saved policy</label>'],
      ["writeBackSelect", "html", "Summary comment", '<label for="write-back">Summary comment</label>'],
      ["releaseStatusInput", "html", "Release status", '<label for="release-status">Release status</label>'],
      ["retryButton", "html", "Retry", '<button id="retry" type="button">Retry</button>'],
      ["retryButton", "admin", "Reload", 'retry.textContent = reloadOnly ? "Reload" : "Retry";'],
      ["checkWorkflowButton", "html", "Check release workflow", '<button id="check-workflow" type="button">Check release workflow</button>'],
      ["installGateButton", "html", "Install release gate", '<button id="install-gate" type="button" disabled>\nInstall release gate\n</button>'],
      ["manualWorkflowSummary", "html", "Manual workflow setup", "<summary>Manual workflow setup</summary>"],
      ["prepareButton", "html", "Run guided setup"],
      ["selfTestButton", "html", "Self-test", '<button id="self-test" type="button" disabled>Self-test</button>'],
      ["openFailedCalibration", "admin", "Open failed calibration LAB-1", 'openFailure.textContent = `Open failed calibration ${state.failure.key}`;'],
      ["openInvestigation", "html", "Open investigation"],
      ["saveButton", "html", "Save settings", '<button id="save" type="submit">Save settings</button>'],
      ["sampleSelect", "html", "Sample", '<label for="sample-choice">Sample</label>'],
      ["createSampleButton", "html", "Create sample lab", '<button id="create" type="button" disabled>Create sample lab</button>'],
      ["resetConfirmation", "html", "Type RESET to confirm", '<label for="confirmation">Type RESET to confirm</label>'],
      ["resetSampleButton", "html", "Reset sample lab", '<button id="reset" class="danger" type="button" disabled>\nReset sample lab\n</button>'],
    ],
    panel: [
      ["lookBackHeading", "panel", "Look-back: REF-100G", "<Heading>Look-back: {report.failure.instrumentId}</Heading>"],
      ["reviewContainmentLink", "panel", "Review containment"],
      ["impactRecordLink", "app", "Impact record"],
      ["editLabButton", "app", "Edit lab"],
      ["refreshButton", "app", "Refresh", '{dirty ? "Discard edits and refresh" : "Refresh"}'],
      ["lotLink", "panel", "Open lot GP-26Q4", 'aria-label={`Open lot ${lot.lot}`}'],
      ["holdLotButton", "panel", "Hold lot GP-26Q4", 'aria-label={`${state?.held ? "Repair hold on" : "Hold"} lot ${lotId}`}'],
      ["repairHoldLotButton", "panel", "Repair hold on lot GP-26Q4", 'aria-label={`${state?.held ? "Repair hold on" : "Hold"} lot ${lotId}`}'],
      ["draftNoticeQ2Button", "panel", "Draft notice for lot GP-26Q2", 'aria-label={`Draft notice for lot ${lotId}`}'],
      ["approveReleaseLotButton", "panel", "Approve release for lot GP-26Q4", 'aria-label={`Approve release for lot ${lotId}`}'],
      ["openDraftButton", "panel", "Open draft LAB-12", "Open draft {state.noticeIssueKey}"],
      ["openObsoleteDraftButton", "panel", "Open obsolete draft LAB-12", "Open obsolete draft {obsoleteNotice.issueKey}"],
      ["withdrawDraftButton", "panel", "Withdraw draft LAB-12", '{obsoleteNotice.resumeRevision ? "Resume withdrawal for" : "Withdraw draft"} {obsoleteNotice.issueKey}'],
      ["openWithdrawnDraftButton", "panel", "Open withdrawn draft LAB-12", "Open withdrawn draft {issueKey}"],
      ["evidenceAssumptionsDetails", "panel", "Evidence and assumptions", "<summary>Evidence and assumptions</summary>"],
      ["evidenceAssumptionsSummary", "panel", "Evidence and assumptions", "<summary>Evidence and assumptions</summary>"],
      ["resetChallengeButton", "challenge", "Reset challenge"],
      ...revealAnswers.map((label) => ["revealAnswerButton", "challenge", label, `: "${label}"`]),
      ["impactShowRecordSummary", "impact", "Show the record", "<summary ref={summary}>Show the record</summary>"],
      ["clearPreviewButton", "whatIf", "Clear preview"],
      ["lotHeading", "panel", "Lot GP-26Q4", "<h1>Lot {lot.lotId}</h1>"],
      ["sourceRepairHoldButton", "panel", "Repair hold for CAL-1 on lot GP-26Q4", 'aria-label={`${entry.heldSource ? "Repair hold" : "Hold"} for ${entry.calibrationId} on lot ${lot.lotId}`}'],
      ["sourceHoldButton", "panel", "Hold for CAL-1 on lot GP-26Q4", 'aria-label={`${entry.heldSource ? "Repair hold" : "Hold"} for ${entry.calibrationId} on lot ${lot.lotId}`}'],
      ["sourceApproveReleaseButton", "panel", "Approve release for CAL-1 on lot GP-26Q4", 'aria-label={`Approve release for ${entry.calibrationId} on lot ${lot.lotId}`}'],
      ["openSourceCalibrationButton", "panel", "Open source calibration LAB-1", "Open source calibration {entry.issueKey}"],
    ],
    lab: [
      ["heading", "lab", "Lab", "<h1 ref={heading} tabIndex={-1}>Lab</h1>"],
      ["tabs", "lab", "CSV import", '["csv", "CSV import"],'],
      ["openFailedCalibrationButton", "lab", "Open LAB-1", "Open {failure.issueKey ?? failure.id}"],
      ["csvContents", "lab", "CSV contents"],
      ["loadCorrectedExportButton", "lab", "Load corrected export"],
      ["previewImportButton", "lab", "Preview import"],
      ["importButton", "lab", "Import 2 measurements", "Import {preview.length} measurements"],
      ["returnToFailedCalibration", "app", "Return to failed calibration"],
    ],
  };
  checkSource("guided setup button", "html", 'id="prepare-walkthrough"\ndata-mass hidden\nclass="primary"\ntype="button"\naria-describedby="setup-rail-help"\n>\nRun guided setup\n</button>');
  const checkMatcher = (context, value, label) => {
    if (value instanceof RegExp) assert.match(label, value, context);
    else assert.equal(value, label, context);
  };
  for (const [group, rows] of Object.entries(cases)) {
    const textMatchers = Object.entries(selectors[group]).flatMap(([key, value]) => {
      const matchers = Array.isArray(value) ? value : [value];
      return matchers.flatMap((matcher) => [matcher.name, matcher.text]
        .filter((text) => text !== undefined)
        .map((text) => [key, text]));
    });
    assert.deepEqual([...new Set(rows.map(([key]) => key))].sort(), textMatchers.map(([key]) => key).sort(), `${group} source coverage`);
    for (const [key, value] of textMatchers) {
      const context = `${group}.${key}`;
      for (const [, file, label, line = label] of rows.filter(([rowKey]) => rowKey === key)) {
        checkSource(context, file, line);
        checkMatcher(context, value, label);
      }
    }
  }
  // These Jira controls display app-owned module titles.
  checkSource("Jira calibration panel", "manifest", "- key: asfound-lookback\ntitle: Look-back");
  for (const matcher of selectors.jira.revealCalibrationPanel.filter(({ exact }) => exact)) {
    checkMatcher("Jira calibration panel", matcher.name, "Look-back");
  }
  checkSource("Jira lot context", "manifest", "- key: asfound-lot-context\ntitle: Containment\nlabel: Containment");
  for (const matcher of selectors.jira.revealLotContext) {
    checkMatcher("Jira lot context", matcher.name, "Containment");
  }

  const runner = ts.createSourceFile("rehearse.mjs", await readFile(new URL("./rehearse.mjs", import.meta.url), "utf8"), ts.ScriptTarget.Latest);
  // Login belongs to Jira. The other patterns only split, normalize or format.
  const nonAppPatterns = new Set([/^(Log in|Sign in)/i, /\s+/g, /\s+/, /\r?\n/, /[:.]/g, /\\/g].map(String));
  const runnerPatterns = new Map();
  function collectPatterns(node) {
    if (ts.isRegularExpressionLiteral(node) && !nonAppPatterns.has(node.text)) {
      runnerPatterns.set(node.text, runner.getLineAndCharacterOfPosition(node.getStart(runner)).line + 1);
    }
    ts.forEachChild(node, collectPatterns);
  }
  collectPatterns(runner);
  const coveredPatterns = new Set();
  const checkPattern = (pattern, file, label, ...lines) => {
    const literal = String(pattern);
    assert.ok(runnerPatterns.has(literal), `rehearse.mjs is missing ${literal}`);
    coveredPatterns.add(literal);
    const context = `rehearse.mjs:${runnerPatterns.get(literal)} ${literal}`;
    checkSource(context, file, ...lines);
    assert.match(label, pattern, context);
  };

  const failedPanel = /No failed calibration on this item|The Jira context could not be loaded|Saved assessment unavailable/i;
  for (const [file, label] of [
    ["panel", "No failed calibration on this item"],
    ["main", "The Jira context could not be loaded"],
    ["panel", "Saved assessment unavailable"],
  ]) checkPattern(failedPanel, file, label, `<h1>${label}</h1>`);

  checkPattern(/^Loading lab settings/i, "html", "Loading lab settings…", "Loading lab settings…");
  const progress = sources.database.match(/\nconst base =\nremaining > 0\n\? `([^`]+)`\n: "([^"]+)";\n/);
  const cooldown = sources.database.match(/\nretryAfterSeconds !== undefined\n\? `([^`]+)`\n: base,/);
  const countdown = sources.admin.match(/\nstatus\.textContent = `(\${label}[^`]+)`;\n/);
  assert.ok(progress && cooldown && countdown, "Configure storage status templates are present in database.ts and admin.ts");
  const bareProgress = [
    progress[1].replace("${Math.max(0, total - remaining)}", "3").replace("${total}", "5"),
    progress[2],
  ];
  const renderCountdown = (label) => countdown[1].replace("${label}", label).replace("${remaining}", "30");
  const storageStatuses = [
    ...bareProgress.map((base) => renderCountdown(cooldown[1].replace("${base}", base).replace("${retryAfterSeconds}", "30"))),
    ...bareProgress,
    renderCountdown("Waiting for storage."),
  ];
  const readyStatus = "Guided setup ready";
  await t.test("Configure keeps polling through storage setup until fields enable", async () => {
    let poll = 0;
    const locators = {
      "#admin #settings-form": { count: async () => 1 },
      "#problem": { evaluate: async (read) => read({ hidden: true }) },
      "#settings-fields": { evaluate: async (read) => read({ disabled: poll < storageStatuses.length }) },
      "#status": { innerText: async () => storageStatuses[Math.min(poll, storageStatuses.length - 1)] },
    };
    const admin = { locator: (selector) => locators[selector] };
    const page = {
      frames: () => [admin],
      waitForTimeout: async () => { poll += 1; },
    };
    assert.equal(await openAdminFrame(page, { timeouts: { load: 1000, configureLoad: 1000 } }), admin);
    assert.equal(poll, storageStatuses.length, "Configure returned before the fields became enabled");
  });
  const storagePending = /(?:^|\s)Retrying in \d+ s…$|^(?:Preparing lab storage for first use:|Finishing lab storage setup\.)/i;
  for (const status of storageStatuses) checkPattern(storagePending, "admin", status);
  assert.doesNotMatch(readyStatus, storagePending);
  checkPattern(/^Checking the release workflow/i, "admin", "Checking the release workflow…", 'status.textContent = "Checking the release workflow…";');
  checkPattern(/^Stopped/, "admin", "Stopped: setup problem", '? `Stopped: ${error.message}`', ': "Stopped";');
  checkPattern(/Guided setup ready/i, "admin", "Guided setup ready. Open the failed calibration to begin.", 'status.textContent = "Guided setup ready. Open the failed calibration to begin.";');
  checkSource("guided setup evidence", "admin", 'railStates[3].textContent = "Done";', '? "Investigation ready. Core setup self-test passed."');
  checkPattern(/^Checking lab setup/i, "admin", "Checking lab setup…", '}, "Checking lab setup…");');
  checkPattern(/^Workflow protection/i, "setup", "Workflow protection", 'name: "Workflow protection",\nok: Boolean(verified),');
  checkPattern(/Workflow protection verified/i, "setup", "Workflow protection verified in Jira", '? `Workflow protection verified in Jira on ${receipt.checkedAt}. The validator refused "${receipt.transition}" (Jira transition ID ${receipt.transitionId}) and the fictional lot stayed "${receipt.status}". Validator coverage inspected separately on all ${inspected.transitionCount} configured release transitions.`');
  checkPattern(/Workflow protection:\s*ready/i, "admin", "Workflow protection: ready", 'name.textContent = `${check.name}: ${check.checked === false ? "not checked" : check.inconclusive ? "not confirmed" : check.ok ? "ready" : "needs attention"}`;');
  checkPattern(/^Open failed calibration\s+/i, "admin", "Open failed calibration LAB-1", 'openFailure.textContent = `Open failed calibration ${state.failure.key}`;');

  const draftCustomer = 'const REDACTED_CUSTOMER = "[held in protected Forge SQL: review in Look-back]";';
  checkPattern(/DRAFT CUSTOMER NOTICE/i, "containment", "DRAFT CUSTOMER NOTICE: human review and sending required.", '"DRAFT CUSTOMER NOTICE: human review and sending required.",');
  checkPattern(/held in protected Forge SQL/i, "containment", "[held in protected Forge SQL: review in Look-back]", draftCustomer, '`Customer: ${REDACTED_CUSTOMER}. Lot: ${lot.lot}.`,');
  checkPattern(/GP-26Q2/, "sample", "GP-26Q2", 'lot: `GP-26Q${quarter}`,');
  checkPattern(/Fictional Customer B/i, "sample", "Fictional Customer B", '"Fictional Customer B",');
  assert.doesNotMatch(draftCustomer, /Fictional Customer B/i);
  checkPattern(/asfound-notice-withdrawn/i, "jira", "asfound-notice-withdrawn", 'update: { labels: [{ add: "asfound-notice-withdrawn" }] },');
  for (const label of revealAnswers) checkPattern(/^Reveal answer:/, "challenge", label, `: "${label}"`);

  checkPattern(/(\d+)\s+readings? require review/i, "panel", "7 readings require review under the saved policy", ': `${entry.readings.length} readings require review under the saved policy, ${ONSETS[data.settings.policy]}.`}</p>');
  const currentApproval = /Second-person approval is current|Current approval covers this source/i;
  const currentHeader = "Second-person approval is current for the held source calibration.";
  checkPattern(currentApproval, "panel", currentHeader, `"${currentHeader}",`);
  checkPattern(currentApproval, "panel", "Current approval covers this source.", 'current: "Current approval covers this source.",');
  checkPattern(/approval/i, "panel", currentHeader, `"${currentHeader}",`);
  checkPattern(/^Import 2 measurements$/i, "lab", "Import 2 measurements", "Import {preview.length} measurements");
  checkPattern(/^Saved\./, "app", "Saved. The correction moved two readings. Return to the failed calibration to review the correction.", '? `Saved. ${delta} Return to the failed calibration to review the correction.`');
  checkPattern(/^Saved\./, "app", "Saved. Open the Look-back tab to see the updated evidence.", ': "Saved. Open the Look-back tab to see the updated evidence.";');
  checkPattern(/current lab contains the imported readings/i, "app", "The current lab contains the imported readings.", ': "The current lab contains the imported readings.",');
  const staleHold = /older evidence|needs repair|Repair hold/i;
  checkPattern(staleHold, "panel", "Review this source again. Its hold or approval is for older evidence.", 'stale: "Review this source again. Its hold or approval is for older evidence.",');
  checkPattern(staleHold, "panel", "Jira hold marker needs repair.", '? "Jira hold marker needs repair."');
  checkPattern(staleHold, "panel", "Repair hold", '{entry.heldSource ? "Repair hold" : "Hold"}');
  checkPattern(/^Open withdrawn draft /, "panel", "Open withdrawn draft LAB-12", "Open withdrawn draft {issueKey}");
  checkPattern(/Withdrawn customer drafts/i, "impact", "Withdrawn customer drafts", "<h3>Withdrawn customer drafts</h3>");
  checkPattern(/Superseding look-back hash/i, "impact", "Superseding look-back hash", "<dt>Superseding look-back hash</dt>");
  checkPattern(/Computing the record evidence hash/i, "impact", "Computing the record evidence hash…", "Computing the record evidence hash…");
  const needsApproval = /needs approval from a different person|awaiting second-person approval|A different person needs to approve/i;
  checkPattern(needsApproval, "panel", "The hold needs approval from a different person.", 'awaiting: "The hold needs approval from a different person.",');
  checkPattern(needsApproval, "panel", "Held · awaiting second-person approval", ': "Held · awaiting second-person approval"}');
  checkPattern(needsApproval, "panel", "A different person needs to approve this source.", 'awaiting: "A different person needs to approve this source.",');
  checkPattern(/Approve release/i, "panel", "Approve release", 'if (!busy && entry.maySign) onLotAction!("signRelease", entry.issueId);\n}}\n>\nApprove release\n</button>');
  const releaseReady = /satisfies the release requirements|Approval applies to this evidence only/i;
  checkPattern(releaseReady, "panel", "The current evidence satisfies the release requirements.", ': "The current evidence satisfies the release requirements."}');
  checkPattern(releaseReady, "panel", "Approval applies to this evidence only.", 'approved: "Approval applies to this evidence only.",');
  checkPattern(/Direct Jira link/, "panel", "Direct Jira link", 'if (candidate.source === "jira-link") return "Direct Jira link";');
  const assetTag = /Fixed-asset audit|asset label|asset tag/i;
  const assetSummary = '"Fixed-asset audit: an adhesive asset label was applied to REF-100G.",';
  checkPattern(assetTag, "sample", "Fixed-asset audit", assetSummary);
  checkPattern(assetTag, "sample", "asset label", assetSummary);
  checkPattern(assetTag, "sample", "asset tag", 'kind: "asset tag",');
  checkSource("onset candidate rendering", "panel", ": {candidate.summary}", "{candidate.dateSource} · {onsetSourceLabel(candidate)}");
  for (const context of ["same parent", "two links away", "linked"]) {
    const label = `Teamwork Graph: ${context}`;
    checkPattern(/Teamwork Graph/i, "panel", label, `return "${label}";`);
  }
  checkPattern(/still conforms/i, "engine", "54 still conforms", '"still conforms": 0,');
  checkSource("preview verdict rendering", "whatIf", ".map(([verdict, count]) => `${count} ${verdict}`)");

  assert.deepEqual(
    [...runnerPatterns].filter(([literal]) => !coveredPatterns.has(literal)),
    [],
    "Every app-text regular expression in rehearse.mjs needs a source case",
  );
});

test("judge rehearsal opens Advanced settings before using controls inside it", async () => {
  const { selectors } = await import("./selectors.mjs");
  const root = new URL("../../", import.meta.url);
  const require = createRequire(new URL("forge/package.json", root));
  const { JSDOM } = require("jsdom");
  const html = await readFile(new URL("forge/static/index.html", root), "utf8");
  const { document } = new JSDOM(html).window;
  const advanced = document.querySelector("#advanced-settings");
  assert.ok(advanced, "index.html has #advanced-settings");
  const labels = new Map(
    [...advanced.querySelectorAll("label[for]")].map((label) => [label.textContent.replace(/\s+/g, " ").trim(), label.getAttribute("for")]),
  );
  const controls = new Map([...advanced.querySelectorAll("select, textarea, input")].map((control) => [control.id, control]));
  const hiddenKeys = Object.entries(selectors.admin).flatMap(([key, value]) => {
    const matchers = Array.isArray(value) ? value : [value];
    const inside = matchers.some((matcher) => {
      if (matcher.role && typeof matcher.name === "string") {
        const id = labels.get(matcher.name);
        return id !== undefined && controls.has(id);
      }
      return false;
    });
    return inside ? [key] : [];
  });
  assert.ok(hiddenKeys.includes("policySelect"), "selectors.admin.policySelect is inside #advanced-settings");
  assert.ok(hiddenKeys.includes("writeBackSelect"), "selectors.admin.writeBackSelect is inside #advanced-settings");
  for (const [file, opener] of [
    ["scripts/judge-rehearsal/offline.mjs", 'await admin({ css: "#advanced-settings" }).evaluate((details) => { details.open = true; });'],
    ["scripts/judge-rehearsal/rehearse.mjs", 'await q(admin, { css: "#advanced-settings" }).evaluate((details) => { details.open = true; });'],
  ]) {
    const lines = (await readFile(new URL(file, root), "utf8")).split(/\r?\n/);
    const openLine = lines.findIndex((line) => line.trim() === opener);
    assert.ok(openLine >= 0, `${file} opens #advanced-settings with open = true`);
    for (const key of hiddenKeys) {
      const useLines = lines.flatMap((line, index) => (line.includes(`selectors.admin.${key}`) ? [index] : []));
      assert.ok(useLines.length > 0, `${file} uses ${key}`);
      for (const useLine of useLines) {
        assert.ok(
          openLine < useLine,
          `${file}:${useLine + 1} uses ${key} inside #advanced-settings before the open step at line ${openLine + 1}`,
        );
      }
    }
  }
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

// ---------------------------------------------------------------------------
// Offline step orchestration against a stub UI (no browser, no host)

function baselineLookback(overrides = {}) {
  return {
    verdictText: "71 measurements, 65 in scope. Saved policy, Step change: 49 still conforms 8 now fails 8 indeterminate.",
    consequenceText: BASELINE_CONSEQUENCE,
    verdicts: { stillConforms: 49, nowFails: 8, indeterminate: 8 },
    consequence: parseConsequence(BASELINE_CONSEQUENCE),
    lots: parseLotsTable(LOT_ROWS),
    inScope: 65,
    measurements: 71,
    verdictObservedAt: 1500,
    ...overrides,
  };
}

function correctedLookback(overrides = {}) {
  return baselineLookback({
    consequenceText: CORRECTED_CONSEQUENCE,
    consequence: parseConsequence(CORRECTED_CONSEQUENCE),
    ...overrides,
  });
}

function validatorRefusal(overrides = {}) {
  return {
    outcome: "refused",
    classification: "validator",
    message: VALIDATOR_REFUSAL,
    signals: [{ classification: "validator", message: VALIDATOR_REFUSAL }],
    statusAfter: "To Do",
    dialogSeen: false,
    point: "test",
    observedAt: 3000,
    ...overrides,
  };
}

function releasedAttempt(overrides = {}) {
  return {
    outcome: "released",
    classification: "none",
    message: null,
    signals: [],
    statusAfter: "Done",
    dialogSeen: false,
    point: "test",
    observedAt: null,
    ...overrides,
  };
}

function stubUi() {
  const events = [];
  const data = {
    withdrawClicks: 0,
    lookBack: baselineLookback({ verdictObservedAt: 1500 }),
    lookBackHash: HASHES.baseline,
    calibrationPanel: {
      counts: baselineLookback({ verdictObservedAt: 1500 }),
      evidence: { hash: HASHES.baseline, stored: ["Stored run 1"], assumptions: "" },
    },
    lotBefore: {
      status: "To Do",
      consequenceText: "Jira status To Do. Hold recorded.",
      headerText: "Lot GP-26Q4 Held by the fictional sample technician.",
      sourceTexts: ["7 readings require review under the saved policy. Review this source again. Its hold or approval is for older evidence."],
      allText: "Lot GP-26Q4. Held by the fictional sample technician. Review this source again. Its hold or approval is for older evidence.",
    },
    refusals: [validatorRefusal(), validatorRefusal(), validatorRefusal(), releasedAttempt()],
    renewalBefore: {
      status: "To Do",
      consequenceText: "Jira status To Do. Hold recorded.",
      headerText: "Lot GP-26Q4",
      sourceTexts: [],
      allText: "Lot GP-26Q4. Its hold or approval is for older evidence.",
    },
    renewed: {
      status: "To Do",
      consequenceText: "Jira status To Do. No hold is visible in this view.",
      headerText: "Lot GP-26Q4 Second-person approval is current for the held source calibration.",
      sourceTexts: ["Second-person approval is current for the held source calibration. Approval applies to this evidence only."],
      allText: "Second-person approval is current for the held source calibration. Approval applies to this evidence only. The current evidence satisfies the release requirements.",
    },
    onsetCandidates: [
      {
        index: 0,
        datetime: "2026-07-14T09:00:00.000Z",
        text: "2026-07-14 Direct Jira link Fixed-asset audit: an adhesive asset label was applied to REF-100G.",
        openLabel: "Open context EV-0714-LABEL",
      },
    ],
    previewObservation: {
      labelText: "Requiring review: 16 to 11. Timeline and arithmetic: preview, not saved.",
      summaryText: "54 still conforms, 4 now fails, 7 indeterminate. Saved policy, Step change.",
      hashText: `Preview evidence hash: ${HASHES.july14Preview}`,
      markerLabel: "14 July",
    },
    cleared: {
      afterClear: baselineLookback(),
      savedHash: HASHES.correctedExport,
      withdrawnVisible: true,
      withdrawnLabel: "Open withdrawn draft LAB-12",
      finalLot: { status: "Done", consequenceText: "Jira status Done. No hold is visible in this view.", headerText: "Lot GP-26Q4", sourceTexts: [], allText: "Jira status Done." },
    },
    impactText: WITHDRAWAL_TEXT,
    withdrawLabel: "Withdraw draft LAB-12",
    obsoleteLabel: "Open obsolete draft LAB-12",
  };
  const ui = {
    screenshot: async (s, ctx, label) => {
      events.push(`screenshot:${label}`);
    },
    openConfigure: async () => {
      events.push("openConfigure");
      return { heading: "Lab settings", problemHidden: true, fieldsEnabled: true };
    },
    previewInvestigation: async () => {
      events.push("previewInvestigation");
      return { ...INVESTIGATION_PREVIEW_FIXTURE };
    },
    previewCorrection: async () => {
      events.push("previewCorrection");
      return {
        notice: CORRECTION_NOTICE,
        rows: PREVIEW_CORRECTION_ROWS,
        summary: CORRECTION_SUMMARY.map((line) => `  ${line}\n`),
        evidenceText: PREVIEW_EVIDENCE,
        caption: "Before and after the fictional exchange GP-BAL01-03 \u2194 GP-BAL01-20",
      };
    },
    exerciseCustomPreview: async () => {
      events.push("exerciseCustomPreview");
      const fixture = customPreviewFixture();
      const pad = (entry) => ({ ...entry, summary: entry.summary.map((line) => ` ${line}\n`) });
      return { control: pad(fixture.control), changed: pad(fixture.changed), restored: pad(fixture.restored) };
    },
    runGuidedSetup: async () => {
      events.push("runGuidedSetup");
      return {
        chosenSettings: { project: "Lab", issueType: "Task", linkType: "Relates", policy: "Step change", writeBack: "Post as the app", releaseStatus: "Done" },
        workflowCheck: { ok: true, message: "The release workflow is valid and reaches Done." },
        rail: { done: true, stopped: false, states: ["Done", "Done", "Done", "Done"], status: "Guided setup ready. Open the failed calibration to begin.", problem: "" },
        focusAfterReady: "open-failed",
      };
    },
    runSelfTest: async () => {
      events.push("runSelfTest");
      return {
        statusText: "Investigation ready. Core setup self-test passed.",
        problem: "",
        coreItems: [
          "  Reference arithmetic: passed\n71 of 71 reference rows match. This build's engine recomputed the fictional mass-v3 sample and reproduced every row of the frozen reference workbook in docs/validation: scope, saved Step verdict, Step-corrected value and Bounded range.  ",
          "Coverage check: passed All ten readings were checked.",
        ],
        optionalItems: [
          " Workflow protection: ready\nWorkflow protection verified in Jira on 2026-12-19. The validator refused the sample transition and the lot stayed To Do. Validator coverage inspected separately on all transitions. ",
          "Teamwork Graph: not checked\nGraph access is not checked here.",
        ],
        gateProtection: "Workflow protection verified in Jira on 2026-12-19.",
        openFailureLabel: "Open failed calibration CAL-REF100G-FAILED",
      };
    },
    openLookBack: async () => {
      events.push("openLookBack");
      return { counts: data.lookBack, evidence: { hash: data.lookBackHash, stored: ["Stored run 1"], assumptions: "" } };
    },
    draftNotice: async () => {
      events.push("draftNotice");
      return {
        openDraftLabel: "Open draft LAB-12",
        draftText: "DRAFT CUSTOMER NOTICE: human review and sending required.\nCustomer: [held in protected Forge SQL: review in Look-back]. Lot: GP-26Q2.\nThis is a draft notice for human review.",
      };
    },
    exerciseTestYourself: async () => {
      events.push("exerciseTestYourself");
      return { exercised: true, answers: [] };
    },
    readCalibrationPanel: async () => {
      events.push("readCalibrationPanel");
      return { counts: data.calibrationPanel.counts, evidence: data.calibrationPanel.evidence };
    },
    openLotAndAttemptRelease: async (s, ctx, options) => {
      events.push(`openLotAndAttemptRelease:${options.point}`);
      const refusal = data.refusals.shift() ?? validatorRefusal();
      return { before: data.lotBefore, refusal: { ...refusal, point: options.point } };
    },
    attemptRelease: async (s, ctx, options) => {
      events.push(`attemptRelease:${options.point}`);
      const refusal = data.refusals.shift() ?? validatorRefusal();
      return { ...refusal, point: options.point };
    },
    approveOriginalRelease: async () => {
      events.push("approveOriginalRelease");
      return {
        before: data.lotBefore,
        approved: {
          status: "To Do",
          consequenceText: "Jira status To Do. Hold recorded.",
          headerText: "Lot GP-26Q4\nSecond-person approval is current for the held source calibration.",
          sourceTexts: ["Second-person approval is current for the held source calibration.", "Approval applies to this evidence only."],
          allText: "Second-person approval is current for the held source calibration. Approval applies to this evidence only.",
        },
      };
    },
    openLabForCorrection: async () => {
      events.push("openLabForCorrection");
      return { headerText: "4 instruments \u00b7 9 calibrations \u00b7 71 measurements" };
    },
    loadCorrectedExport: async () => {
      events.push("loadCorrectedExport");
      return "id,value\nGP-BAL01-03,100015\nGP-BAL01-20,100034";
    },
    previewCorrectionImport: async () => {
      events.push("previewCorrectionImport");
      return {
        heading: "Import preview",
        bodyRows: Object.entries(PREVIEW_TABLE).map(([label, row]) => [label, row.saved, row.proposed]),
      };
    },
    importCorrection: async () => {
      events.push("importCorrection");
      return {
        importLabel: "Import 2 measurements",
        saved: {
          status: "Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.",
        },
      };
    },
    returnToCorrectedLookBack: async () => {
      events.push("returnToCorrectedLookBack");
      data.calibrationPanel = {
        counts: correctedLookback(),
        evidence: { hash: HASHES.correctedExport, stored: ["Stored run 2"], assumptions: "" },
      };
      return { after: data.calibrationPanel.counts, afterHash: HASHES.correctedExport };
    },
    openCalibrationFromLot: async () => {
      events.push("openCalibrationFromLot");
    },
    inspectWithdrawalTarget: async () => {
      events.push("inspectWithdrawalTarget");
      return {
        obsoleteLabel: data.obsoleteLabel,
        draftText: "DRAFT CUSTOMER NOTICE: human review and sending required. Customer: [held in protected Forge SQL: review in Look-back]. Lot: GP-26Q2.",
        withdrawLabel: data.withdrawLabel,
      };
    },
    withdrawDraft: async (s, ctx, expectedKey) => {
      events.push(`withdrawDraft:${expectedKey}`);
      data.withdrawClicks += 1;
      const withdrawKey = data.withdrawLabel.split(/\s+/).pop();
      return {
        withdrawLabel: data.withdrawLabel,
        withdrawKey,
        withdrawnLabel: "Open withdrawn draft LAB-12",
        withdrawnKey: "LAB-12",
        afterWithdrawText: "DRAFT CUSTOMER NOTICE: human review and sending required. Customer: [held in protected Forge SQL: review in Look-back]. Lot: GP-26Q2. Labels: asfound-notice-withdrawn",
      };
    },
    readImpactRecord: async () => {
      events.push("readImpactRecord");
      return data.impactText;
    },
    readCurrentLotPanel: async () => {
      events.push("readCurrentLotPanel");
      return data.renewalBefore;
    },
    repairHold: async () => {
      events.push("repairHold");
      return { ok: true };
    },
    renewApproval: async () => {
      events.push("renewApproval");
      return { renewed: data.renewed };
    },
    openSourceAfterRelease: async () => {
      events.push("openSourceAfterRelease");
    },
    listOnsetCandidates: async () => {
      events.push("listOnsetCandidates");
      return data.onsetCandidates.map((item) => ({ ...item }));
    },
    clickOnsetMarker: async (s, ctx, candidate) => {
      events.push(`clickOnsetMarker:${candidate.index}`);
      return data.previewObservation;
    },
    clearPreview: async () => {
      events.push("clearPreview");
      return data.cleared;
    },
  };
  return { ui, data, events };
}

function makeStepState(ui, configOverrides = {}) {
  const lines = [];
  const log = (message) => {
    lines.push(String(message));
  };
  log.lines = () => lines.join("\n");
  log.scrub = (value) => String(value ?? "");
  const clock = { t: 1000 };
  const baseConfig = readConfig({
    REHEARSAL_PROFILE_DIR: "C:\\rehearsal-profile",
    REHEARSAL_SITE: "https://acme-test.example",
    REHEARSAL_CONFIGURE_URL: "https://acme-test.example/configure",
  });
  const config = { ...baseConfig, ...configOverrides };
  const state = {
    config,
    log,
    outDir: "out",
    ui,
    timing: { linkOpenedAt: null, firstVerdictAt: null, firstRefusalAt: null },
    calibrationKey: null,
    calibrationUrl: "https://acme-test.example/failed",
    lotUrl: null,
    draftKey: null,
    lastStatus: null,
    measurements: null,
    now: () => clock.t,
  };
  return { state, clock, lines };
}

async function runStep(state, number, fn) {
  const ctx = createStepContext(state, number);
  await fn(state, ctx);
  const record = ctx.toJSON();
  record.elapsedMs = 1000 * number;
  return { ctx, record };
}

function checkById(ctx, id) {
  const check = ctx.checks.find((item) => item.id === id);
  assert.ok(check, `missing check ${id}`);
  return check;
}

const STEP_FUNCTIONS = [
  [1, step1OpenConfigure],
  [2, step2Preview],
  [3, step3GuidedSetup],
  [4, step4OpenLookBack],
  [5, step5DraftNotice],
  [6, step6FirstRefusal],
  [7, step7ApproveOriginal],
  [8, step8ImportCorrection],
  [9, step9StaleRefusalWithdraw],
  [10, step10ReapproveRelease],
];

async function runAllSteps(configOverrides = {}, tuneStub = () => {}) {
  const stub = stubUi();
  tuneStub(stub);
  const { state, clock } = makeStepState(stub.ui, configOverrides);
  const steps = [];
  const ctxs = [];
  for (const [number, fn] of STEP_FUNCTIONS) {
    const { ctx, record } = await runStep(state, number, fn);
    ctxs.push(ctx);
    steps.push(record);
  }
  return { stub, state, clock, steps, ctxs };
}

test("all ten step bodies run against a stub UI and record ordered events and observations", async () => {
  const { stub, state, steps, ctxs } = await runAllSteps();
  assert.equal(steps.length, 10);
  assert.ok(steps.every((step) => step.status === "PASS"), steps.filter((step) => step.status !== "PASS").map((step) => `${step.step}: ${step.error ?? "failed check"}`).join("; "));
  assert.equal(state.calibrationKey, "CAL-REF100G-FAILED");
  assert.equal(state.draftKey, "LAB-12");
  assert.equal(state.timing.linkOpenedAt, 1000);
  assert.equal(state.timing.firstVerdictAt, 1500);
  assert.equal(state.timing.firstRefusalAt, 3000);
  assert.equal(stub.data.withdrawClicks, 1);

  // Explicit property mappings in every status observation (the five former standalone statusAfter shorthands).
  assert.equal(checkById(ctxs[5], "initial_release_refused").observed.statusAfter, "To Do");
  assert.equal(checkById(ctxs[5], "first_refusal_status_unchanged").observed.statusAfter, "To Do");
  assert.equal(checkById(ctxs[8], "stale_release_refused").observed.statusAfter, "To Do");
  assert.equal(checkById(ctxs[8], "stale_refusal_status_unchanged").observed.statusAfter, "To Do");
  assert.equal(checkById(ctxs[8], "post_withdrawal_release_refused").observed.statusAfter, "To Do");
  assert.equal(checkById(ctxs[8], "post_withdrawal_status_unchanged").observed.statusAfter, "To Do");
  assert.equal(checkById(ctxs[9], "renewed_approval_status_unchanged").observed.statusAfter, "To Do");
  assert.equal(checkById(ctxs[9], "release_succeeds").observed.statusBefore, "To Do");
  assert.equal(checkById(ctxs[9], "release_succeeds").observed.statusAfter, "Done");

  const observationEvents = stub.events.filter((name) => !name.startsWith("screenshot:"));
  const fromStep6 = observationEvents.slice(observationEvents.indexOf("readCalibrationPanel"));
  assert.deepEqual(fromStep6, [
    "readCalibrationPanel",
    "openLotAndAttemptRelease:first release attempt (before approval)",
    "approveOriginalRelease",
    "openLabForCorrection",
    "loadCorrectedExport",
    "previewCorrectionImport",
    "importCorrection",
    "returnToCorrectedLookBack",
    "readCalibrationPanel",
    "openLotAndAttemptRelease:release attempt on the stale approval",
    "openCalibrationFromLot",
    "inspectWithdrawalTarget",
    "withdrawDraft:LAB-12",
    "readImpactRecord",
    "openLotAndAttemptRelease:release attempt after draft withdrawal",
    "readCurrentLotPanel",
    "repairHold",
    "renewApproval",
    "attemptRelease:release attempt after renewed approval",
  ]);

  const summary = buildSummary({
    candidateCommit: "abc123",
    startedAt: "2026-12-20T10:00:00.000Z",
    finishedAt: "2026-12-20T10:01:00.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps,
    timing: state.timing,
    customPreview: false,
    july14Preview: false,
  });
  assert.equal(summary.outcome, "PASS");
  assert.equal(summary.timing.linkToVerdictMs, 500);
  assert.equal(summary.timing.linkToFirstRefusalMs, 2000);
  assert.ok(summary.expectations.every((expectation) => expectation.pass));
  assert.ok(!summary.expectations.some((expectation) => expectation.id === "preview_july_14"));
});

test("step 2 maps every raw preview item with a unary callback and gates the custom preview on its flag", async () => {
  assert.deepEqual(compactItems([" a  b ", "", "  c\n"]), ["a b", "c"]);
  assert.deepEqual(compactItems(["first long sentence that must stay whole", "second long sentence that must stay whole"]), [
    "first long sentence that must stay whole",
    "second long sentence that must stay whole",
  ]);

  const unflagged = stubUi();
  const unflaggedState = makeStepState(unflagged.ui).state;
  const withoutFlag = await runStep(unflaggedState, 2, step2Preview);
  assert.deepEqual(withoutFlag.ctx.checks.map((check) => check.id), ["preview_investigation", "preview_correction"]);
  assert.ok(withoutFlag.ctx.checks.every((check) => check.pass));
  assert.ok(checkById(withoutFlag.ctx, "preview_correction").observed.summary.includes("GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8."));
  assert.ok(!unflagged.events.includes("exerciseCustomPreview"));

  const flagged = stubUi();
  const flaggedState = makeStepState(flagged.ui, { customPreview: true }).state;
  const withFlag = await runStep(flaggedState, 2, step2Preview);
  assert.deepEqual(withFlag.ctx.checks.map((check) => check.id), ["preview_investigation", "preview_correction", "custom_correction_preview"]);
  assert.ok(withFlag.ctx.checks.every((check) => check.pass));
  const custom = checkById(withFlag.ctx, "custom_correction_preview");
  assert.equal(custom.observed.controlPass, true);
  assert.equal(custom.observed.changedPass, true);
  assert.equal(custom.observed.restoredOk, true);
  assert.ok(flagged.events.includes("exerciseCustomPreview"));
});

test("Self-test reader keeps 71 of 71 and workflow protection from raw item arrays", async () => {
  const stub = stubUi();
  const state = makeStepState(stub.ui).state;
  const { ctx } = await runStep(state, 3, step3GuidedSetup);
  const selfTest = checkById(ctx, "self_test");
  assert.equal(selfTest.pass, true);
  assert.deepEqual(selfTest.observed.reference, { matched: 71, total: 71 });
  assert.ok(selfTest.observed.coreChecks[0].includes("71 of 71 reference rows match"));
  const workflow = checkById(ctx, "workflow_protection");
  assert.equal(workflow.pass, true);
  assert.ok(workflow.observed.workflowLine.includes("Workflow protection: ready"));
  assert.ok(workflow.observed.workflowLine.includes("Workflow protection verified"));
  assert.equal(state.calibrationKey, "CAL-REF100G-FAILED");
});

test("step 4 checks the 71 measurements and records the verdict time only for valid counts", async () => {
  assert.equal(parseMeasurementTotal("71 measurements, 65 in scope."), 71);
  assert.equal(parseMeasurementTotal("70 measurements, 65 in scope."), 70);
  assert.equal(parseMeasurementTotal("no count here"), null);
  assert.equal(hasVerdictCounts({ stillConforms: 49, nowFails: 8, indeterminate: 8 }), true);
  assert.equal(hasVerdictCounts({}), false);
  assert.equal(hasVerdictCounts(null), false);

  const wrong70 = stubUi();
  wrong70.data.lookBack = baselineLookback({ measurements: 70, verdictObservedAt: 1500 });
  const state70 = makeStepState(wrong70.ui).state;
  state70.timing.linkOpenedAt = 1000;
  const run70 = await runStep(state70, 4, step4OpenLookBack);
  assert.equal(checkById(run70.ctx, "baseline_totals").pass, false);
  assert.equal(checkById(run70.ctx, "baseline_totals").observed.measurements, 70);
  assert.equal(checkById(run70.ctx, "baseline_customers").pass, true);
  assert.equal(checkById(run70.ctx, "baseline_hash").pass, true);

  const empty = stubUi();
  empty.data.lookBack = baselineLookback({ verdicts: {}, measurements: null, consequenceText: "", consequence: parseConsequence(""), lots: [], inScope: 0, verdictObservedAt: 1500 });
  empty.data.lookBackHash = "0".repeat(64);
  const emptyState = makeStepState(empty.ui).state;
  const runEmpty = await runStep(emptyState, 4, step4OpenLookBack);
  assert.equal(runEmpty.ctx.checks.every((check) => check.pass === false), true);
  assert.equal(emptyState.timing.firstVerdictAt, null);

  const delayed = stubUi();
  delayed.data.lookBack = baselineLookback({ verdictObservedAt: 1500 });
  const delayedState = makeStepState(delayed.ui).state;
  delayedState.timing.linkOpenedAt = 1000;
  const originalOpenLookBack = delayed.ui.openLookBack;
  delayed.ui.openLookBack = async (stepState) => {
    const out = await originalOpenLookBack(stepState);
    delayedState.now = () => 9000;
    return out;
  };
  const runDelayed = await runStep(delayedState, 4, step4OpenLookBack);
  assert.equal(delayedState.timing.firstVerdictAt, 1500);
  assert.equal(timingMarks(delayedState.timing).linkToVerdictMs, 500);
  assert.equal(checkById(runDelayed.ctx, "baseline_totals").pass, true);
});

test("step 9 refuses a mismatched withdrawal key before clicking and requires the step 5 key in the Impact record", async () => {
  const mismatch = stubUi();
  mismatch.data.withdrawLabel = "Withdraw draft LAB-99";
  const mismatchState = makeStepState(mismatch.ui).state;
  mismatchState.draftKey = "LAB-12";
  await assert.rejects(() => runStep(mismatchState, 9, step9StaleRefusalWithdraw), /Refusing to withdraw draft LAB-99/);
  assert.equal(mismatch.data.withdrawClicks, 0);
  assert.ok(mismatch.events.includes("inspectWithdrawalTarget"));
  assert.ok(!mismatch.events.some((name) => name.startsWith("withdrawDraft")));
  assert.ok(!mismatch.events.some((name) => name.startsWith("openLotAndAttemptRelease:release attempt after")));

  const wrongImpact = stubUi();
  wrongImpact.data.impactText = WITHDRAWAL_TEXT.replace("GP-26Q2 \u00b7 LAB-12", "GP-26Q2 \u00b7 LAB-99");
  const impactState = makeStepState(wrongImpact.ui).state;
  impactState.draftKey = "LAB-12";
  const impactRun = await runStep(impactState, 9, step9StaleRefusalWithdraw);
  assert.equal(wrongImpact.data.withdrawClicks, 1);
  const impact = checkById(impactRun.ctx, "impact_record");
  assert.equal(impact.pass, false);
  assert.deepEqual(impact.observed, { withdrawalsFound: 1 });
  assert.equal(impactRun.ctx.revision, null);
});

test("step 6 rejects missing attempts and changed or unreadable status, and step 10 rejects a failed final transition", async () => {
  const missing = stubUi();
  missing.data.refusals = [validatorRefusal({ outcome: "unobserved", classification: "none", message: "No refusal message or status change appeared within 6 s.", signals: [] })];
  const missingState = makeStepState(missing.ui).state;
  const missingRun = await runStep(missingState, 6, step6FirstRefusal);
  assert.equal(checkById(missingRun.ctx, "initial_release_refused").pass, false);
  assert.equal(checkById(missingRun.ctx, "first_refusal_status_unchanged").pass, true);
  assert.equal(missingState.timing.firstRefusalAt, null);

  const changed = stubUi();
  changed.data.refusals = [validatorRefusal({ statusAfter: "Done" })];
  const changedState = makeStepState(changed.ui).state;
  const changedRun = await runStep(changedState, 6, step6FirstRefusal);
  assert.equal(checkById(changedRun.ctx, "initial_release_refused").pass, false);
  assert.equal(checkById(changedRun.ctx, "first_refusal_status_unchanged").pass, false);
  assert.equal(checkById(changedRun.ctx, "initial_release_refused").observed.statusAfter, "Done");
  assert.equal(changedState.timing.firstRefusalAt, null);

  const unreadable = stubUi();
  unreadable.data.refusals = [validatorRefusal({ statusAfter: null })];
  const unreadableState = makeStepState(unreadable.ui).state;
  const unreadableRun = await runStep(unreadableState, 6, step6FirstRefusal);
  assert.equal(checkById(unreadableRun.ctx, "initial_release_refused").pass, false);
  assert.equal(checkById(unreadableRun.ctx, "first_refusal_status_unchanged").pass, false);
  assert.equal(checkById(unreadableRun.ctx, "initial_release_refused").observed.statusAfter, null);
  assert.equal(unreadableState.timing.firstRefusalAt, null);

  const failedFinal = stubUi();
  failedFinal.data.refusals = [validatorRefusal({ statusAfter: "To Do" })];
  const failedState = makeStepState(failedFinal.ui).state;
  const failedRun = await runStep(failedState, 10, step10ReapproveRelease);
  assert.equal(checkById(failedRun.ctx, "renewed_approval").pass, true);
  assert.equal(checkById(failedRun.ctx, "renewed_approval_status_unchanged").pass, true);
  assert.equal(checkById(failedRun.ctx, "release_succeeds").pass, false);
  assert.equal(checkById(failedRun.ctx, "release_succeeds").observed.statusAfter, "To Do");

  const noStatusChange = stubUi();
  noStatusChange.data.refusals = [releasedAttempt({ statusAfter: "To Do" })];
  const noChangeState = makeStepState(noStatusChange.ui).state;
  const noChangeRun = await runStep(noChangeState, 10, step10ReapproveRelease);
  assert.equal(checkById(noChangeRun.ctx, "release_succeeds").pass, false);

  const moved = stubUi();
  moved.data.renewed = { ...moved.data.renewed, status: "Done" };
  const movedState = makeStepState(moved.ui).state;
  await assert.rejects(() => runStep(movedState, 10, step10ReapproveRelease), /Renewed approval left the lot status changed/);
  assert.ok(!moved.events.some((name) => name.startsWith("attemptRelease")));
});

test("timing marks keep the first observed validator message time and ignore invalid refusals", async () => {
  const valid = stubUi();
  valid.data.refusals = [validatorRefusal({ observedAt: 2000 })];
  const validState = makeStepState(valid.ui).state;
  validState.timing.linkOpenedAt = 1000;
  const originalAttempt = valid.ui.openLotAndAttemptRelease;
  valid.ui.openLotAndAttemptRelease = async (stepState, ctx, options) => {
    const out = await originalAttempt(stepState, ctx, options);
    // Simulate the 1500 ms veto wait, screenshot and status reloads after the message appeared.
    validState.now = () => 12000;
    return out;
  };
  await runStep(validState, 6, step6FirstRefusal);
  assert.equal(validState.timing.firstRefusalAt, 2000);
  assert.equal(timingMarks(validState.timing).linkToFirstRefusalMs, 1000);

  const invalid = stubUi();
  invalid.data.refusals = [validatorRefusal({ classification: "validator-error", outcome: "refused", observedAt: 2000 })];
  const invalidState = makeStepState(invalid.ui).state;
  invalidState.timing.linkOpenedAt = 1000;
  const originalInvalidAttempt = invalid.ui.openLotAndAttemptRelease;
  invalid.ui.openLotAndAttemptRelease = async (stepState, ctx, options) => {
    const out = await originalInvalidAttempt(stepState, ctx, options);
    invalidState.now = () => 12000;
    return out;
  };
  const invalidRun = await runStep(invalidState, 6, step6FirstRefusal);
  assert.equal(checkById(invalidRun.ctx, "initial_release_refused").pass, false);
  assert.equal(invalidState.timing.firstRefusalAt, null);
});

test("custom preview restored check rejects a stale 03 to 17 hash, missing rows or a wrong summary", () => {
  const good = customPreviewFixture();
  const passed = checkCustomCorrectionPreview(good);
  assert.equal(passed.pass, true);
  assert.equal(passed.observed.restored.totals, true);
  assert.equal(passed.observed.restored.customers, true);
  assert.equal(passed.observed.restored.lots, true);
  assert.equal(passed.observed.restored.summaryPass, true);
  assert.equal(passed.observed.restored.hashPass, true);

  const stale = customPreviewFixture();
  stale.restored.evidenceText = `Evidence hash before the exchange: ${HASHES.baseline}\nEvidence hash after the exchange: ${"b".repeat(64)}`;
  const staleResult = checkCustomCorrectionPreview(stale);
  assert.equal(staleResult.pass, false);
  assert.equal(staleResult.observed.restoredOk, false);
  assert.equal(staleResult.observed.restored.hashPass, false);
  assert.equal(staleResult.observed.restored.totals, true);

  const missingRows = customPreviewFixture();
  missingRows.restored.rows = PREVIEW_CORRECTION_ROWS.filter((row) => !row[0].startsWith("GP-26Q4"));
  const missingResult = checkCustomCorrectionPreview(missingRows);
  assert.equal(missingResult.pass, false);
  assert.equal(missingResult.observed.restoredOk, false);
  assert.equal(missingResult.observed.restored.lots, false);
  assert.equal(missingResult.observed.restored.hashPass, true);

  const emptyRows = customPreviewFixture();
  emptyRows.restored.rows = [];
  assert.equal(checkCustomCorrectionPreview(emptyRows).pass, false);

  const wrongSummary = customPreviewFixture();
  wrongSummary.restored.summary = CORRECTION_SUMMARY.slice(0, 2);
  const summaryResult = checkCustomCorrectionPreview(wrongSummary);
  assert.equal(summaryResult.pass, false);
  assert.equal(summaryResult.observed.restored.summaryPass, false);
  assert.equal(summaryResult.observed.restored.hashPass, true);
});

test("optional July 14 exercise is gated off by default and cannot fail a successful release", async () => {
  const withoutJuly = await runAllSteps({}, (stub) => {
    stub.data.onsetCandidates = [];
    const originalClick = stub.ui.clickOnsetMarker;
    stub.ui.clickOnsetMarker = async (...args) => {
      await originalClick(...args);
      throw new Error("July marker must not be opened when the flag is off");
    };
  });
  const summary = buildSummary({
    candidateCommit: "abc123",
    startedAt: "2026-12-20T10:00:00.000Z",
    finishedAt: "2026-12-20T10:01:00.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: withoutJuly.steps,
    timing: withoutJuly.state.timing,
    july14Preview: false,
  });
  assert.equal(summary.outcome, "PASS");
  assert.equal(checkById(withoutJuly.ctxs[9], "release_succeeds").pass, true);
  assert.ok(!withoutJuly.stub.events.includes("openSourceAfterRelease"));
  assert.ok(!withoutJuly.stub.events.includes("listOnsetCandidates"));
  assert.ok(!withoutJuly.ctxs[9].checks.some((check) => check.id === "preview_july_14" || check.id === "clear_preview"));
  assert.ok(!summary.expectations.some((expectation) => expectation.id === "preview_july_14"));

  const withJuly = await runAllSteps({ july14Preview: true });
  const julySummary = buildSummary({
    candidateCommit: "abc123",
    startedAt: "2026-12-20T10:00:00.000Z",
    finishedAt: "2026-12-20T10:01:00.000Z",
    siteMasked: "ac*******",
    releaseStatus: "Done",
    steps: withJuly.steps,
    timing: withJuly.state.timing,
    july14Preview: true,
  });
  assert.equal(julySummary.outcome, "PASS");
  assert.equal(checkById(withJuly.ctxs[9], "preview_july_14").pass, true);
  assert.equal(checkById(withJuly.ctxs[9], "clear_preview").pass, true);
  assert.ok(julySummary.expectations.find((expectation) => expectation.id === "preview_july_14").pass);
  assert.ok(withJuly.stub.events.includes("openSourceAfterRelease"));
  assert.ok(withJuly.stub.events.includes("listOnsetCandidates"));
  assert.ok(withJuly.stub.events.includes("clickOnsetMarker:0"));
  assert.ok(withJuly.stub.events.includes("clearPreview"));

  const flaggedNoMarker = stubUi();
  flaggedNoMarker.data.onsetCandidates = [];
  const flaggedState = makeStepState(flaggedNoMarker.ui, { july14Preview: true }).state;
  await assert.rejects(() => runStep(flaggedState, 10, step10ReapproveRelease), /No Linked onset candidates entry dated/);
  assert.ok(!flaggedNoMarker.events.includes("clickOnsetMarker:0"));
});
