// Every selector the judge rehearsal uses, in one place so the owner can adjust it quickly.
//
// A matcher is one of:
//   { role: "button" | "link" | "heading" | "tab" | "combobox" | "textbox" | "dialog" | ..., name: string | RegExp, exact?: boolean }
//   { css: "css selector" }
//   { text: "visible text", exact?: boolean }
// A value may be a single matcher or an array of alternatives tried in order.
// App entries are taken from the source files named in the comments (file:line at a6dde56 (codex/m2-m3)).
// Jira chrome entries at the bottom depend on the site. Module titles come from forge/manifest.yml.

export const selectors = {
  admin: {
    // Configure page, forge/static/index.html and forge/static/admin.ts.
    root: { css: "#admin" }, // index.html:11
    idle: { css: '#admin[aria-busy="false"]' },
    pageHeading: { role: "heading", name: "Lab settings", exact: true, level: 1 }, // index.html:12
    projectSelect: { role: "combobox", name: "Software space", exact: true }, // index.html:48
    issueTypeSelect: { role: "combobox", name: "Work-item type", exact: true }, // index.html:54
    linkTypeSelect: { role: "combobox", name: "Work-item link type", exact: true }, // index.html:60
    policySelect: { role: "combobox", name: "Saved policy", exact: true }, // index.html:66
    writeBackSelect: { role: "combobox", name: "Summary comment", exact: true }, // index.html:150
    releaseStatusInput: { role: "textbox", name: "Release status", exact: true }, // index.html:74
    statusLine: { css: "#status" }, // index.html:17-19, role=status
    problem: { css: "#problem" }, // index.html:13
    errorText: { css: "#error" }, // index.html:14, role=alert
    retryButton: { role: "button", name: /^Retry$|^Reload$/ }, // index.html:15, admin.ts:649
    checkWorkflowButton: { role: "button", name: "Check release workflow", exact: true }, // index.html:174
    installGateButton: { role: "button", name: "Install release gate", exact: true },
    manualWorkflowSummary: { text: "Manual workflow setup", exact: true },
    massOnlyControls: { css: "#preview-investigation, #prepare-walkthrough, #setup-rail-help, #setup-rail, #start-here-guide, #verify-gate, #gate-verification-help" },
    prepareButton: { role: "button", name: "Run guided setup", exact: true }, // index.html:162-170
    setupRailStates: { css: "#setup-rail .rail-state" }, // index.html:175-186, admin.ts:141
    selfTestButton: { role: "button", name: "Self-test", exact: true }, // index.html:314
    selfTestResults: { css: "#self-test-results" }, // index.html:315-321
    selfTestItems: { css: "#self-test-results > li" }, // admin.ts:973-979
    optionalResults: { css: "#optional-results" }, // index.html:322-330
    optionalItems: { css: "#optional-results > li" }, // admin.ts:989-995
    gateProtection: { css: "#gate-protection" }, // admin.ts:109-112, role=status
    sampleState: { css: "#sample-state" }, // index.html:191
    sampleSelect: { role: "combobox", name: "Sample", exact: true },
    createSampleButton: { role: "button", name: "Create sample lab", exact: true },
    resetSampleSummary: { css: "#reset-panel > summary" },
    resetConfirmation: { role: "textbox", name: "Type RESET to confirm", exact: true },
    resetSampleButton: { role: "button", name: "Reset sample lab", exact: true },
    openFailedCalibration: { role: "button", name: /^Open failed calibration / }, // admin.ts:297
    openInvestigation: { role: "button", name: "Open investigation", exact: true }, // index.html:199-201
    saveButton: { role: "button", name: "Save settings", exact: true }, // index.html:161
  },

  panel: {
    // Look-back issue panel and lot panel, forge/ui/src/Panel.tsx, App.tsx, WhatIf.tsx, Challenge.tsx, Impact.tsx.
    notebookRoot: { css: "main.notebook" }, // App.tsx:1199
    lookBackHeading: { role: "heading", name: "Look-back: REF-100G", exact: true, level: 1 }, // Panel.tsx:1115
    header: { css: "header.failure-heading" }, // Panel.tsx:1114
    verdictCounts: { css: "header.failure-heading p.verdict-counts" }, // Panel.tsx:1131-1146
    consequence: { css: "header.failure-heading p.consequence" }, // Panel.tsx:1116
    lotsTable: { css: "section[aria-labelledby='containment'] table.lots-table" }, // Panel.tsx:1075, 1240-1245
    lotsTableRows: { css: "section[aria-labelledby='containment'] table.lots-table tbody tr" }, // Panel.tsx:1255-1298
    lotsQ2Row: { css: "table.lots-table tbody tr[data-lot-id='GP-26Q2']" }, // Panel.tsx:1263 (row key and data-lot-id)
    reviewContainmentLink: { role: "link", name: "Review containment", exact: true }, // App.tsx:1219
    impactRecordLink: { role: "link", name: "Impact record", exact: true }, // App.tsx:1225
    editLabButton: { role: "button", name: "Edit lab", exact: true }, // App.tsx:1210
    refreshButton: { role: "button", name: "Refresh", exact: true }, // App.tsx:1238
    // Failed calibration containment actions (Panel.tsx disposition, lines 1754-1858).
    lotLink: { role: "button", name: "Open lot GP-26Q4", exact: true }, // Panel.tsx:1268 (lot cell button aria-label)
    holdLotButton: { role: "button", name: "Hold lot GP-26Q4", exact: true }, // Panel.tsx:1794 (aria-label)
    repairHoldLotButton: { role: "button", name: "Repair hold on lot GP-26Q4", exact: true }, // Panel.tsx:1794 (aria-label when held)
    draftNoticeQ2Button: { role: "button", name: "Draft notice for lot GP-26Q2", exact: true }, // Panel.tsx:1805 (aria-label)
    approveReleaseLotButton: { role: "button", name: "Approve release for lot GP-26Q4", exact: true }, // Panel.tsx:1817 (aria-label)
    openDraftButton: { role: "button", name: /^Open draft / }, // Panel.tsx:1842
    openObsoleteDraftButton: { role: "button", name: /^Open obsolete draft / }, // Panel.tsx:1407
    withdrawDraftButton: { role: "button", name: /^Withdraw draft / }, // Panel.tsx:1421
    openWithdrawnDraftButton: { role: "button", name: /^Open withdrawn draft / }, // Panel.tsx:1437
    dispositionGate: { css: "td[data-label='Disposition'] p.gate" }, // Panel.tsx:1763-1766
    dispositionState: { css: "td[data-label='Disposition']" }, // Panel.tsx:1295, 1754-1858
    // Evidence and assumptions disclosure.
    evidenceAssumptionsDetails: { role: "group", name: "Evidence and assumptions" }, // Panel.tsx:1323-1331
    evidenceAssumptionsSummary: { text: "Evidence and assumptions", exact: true }, // Panel.tsx:1324
    evidenceHash: { css: "details.assumptions p.hash" }, // Panel.tsx:1330
    // Stored evidence (Panel.tsx:873-956).
    storedEvidenceSection: { css: "section.stored-evidence" }, // Panel.tsx:873-877
    storedEvidenceRuns: { css: "section.stored-evidence details > summary" }, // Panel.tsx:895-901
    // Test yourself challenge (Challenge.tsx:674-686): <section className="challenge"><details>.
    challengeDetails: { css: "section.challenge > details" }, // Challenge.tsx:674-676
    challengeSummary: { css: "section.challenge > details > summary" }, // Challenge.tsx:677
    challengeCards: { css: "section.challenge > details article.challenge-card" }, // Challenge.tsx:691-695, 782-786, 857-861
    challengeAnswer: { css: "section.challenge > details .challenge-answer" }, // Challenge.tsx:522
    resetChallengeButton: { role: "button", name: "Reset challenge", exact: true }, // Challenge.tsx:686
    revealAnswerButton: { role: "button", name: /^Reveal answer:/ }, // Challenge.tsx:738, 817, 897 (aria-label)
    // Impact assessment record (Impact.tsx:308-424, 429-649).
    impactRecordSection: { css: "section.impact-record" }, // Impact.tsx:308-424
    impactShowRecordSummary: { text: "Show the record", exact: true }, // Impact.tsx:393
    impactDocument: { css: "article.impact-document" }, // Impact.tsx:395
    // Linked onset candidates (Panel.tsx:307-401).
    onsetEvents: { css: ".onset-events" }, // Panel.tsx:307
    onsetCandidateList: { css: ".onset-events ol.candidate-list" }, // Panel.tsx:363
    onsetCandidateItems: { css: ".onset-events ol.candidate-list > li" }, // Panel.tsx:365
    onsetMarkers: { css: ".onset-events .timeline-track button.candidate-marker" }, // Panel.tsx:339-352
    onsetPreviewLabel: { css: "p.preview-label" }, // Panel.tsx:1171-1176
    // What-if preview (WhatIf.tsx:557-562, 739-816).
    clearPreviewButton: { role: "button", name: "Clear preview", exact: true }, // WhatIf.tsx:560
    previewSummary: { css: ".preview-summary" }, // WhatIf.tsx:739
    previewHash: { css: ".preview-summary details p.hash" }, // WhatIf.tsx:812-816
    // Lot panel (Panel.tsx:1471-1685).
    lotHeading: { role: "heading", name: "Lot GP-26Q4", exact: true, level: 1 }, // Panel.tsx:1504
    lotHeader: { css: "header.failure-heading" }, // Panel.tsx:1503-1542
    lotConsequence: { css: "header.failure-heading p.consequence" }, // Panel.tsx:1512-1521 ("Jira status X.")
    lotGate: { css: "header.failure-heading p.gate" }, // Panel.tsx:1526-1531
    lotSources: { css: "section[aria-label^='Source calibration ']" }, // Panel.tsx:1550-1555
    sourceText: { css: "section[aria-label^='Source calibration '] > p" }, // Panel.tsx:1558-1579
    sourceRepairHoldButton: { role: "button", name: /^Repair hold for .+ on lot GP-26Q4$/ }, // Panel.tsx:1606 (aria-label)
    sourceHoldButton: { role: "button", name: /^Hold for .+ on lot GP-26Q4$/ }, // Panel.tsx:1606 (aria-label)
    sourceApproveReleaseButton: { role: "button", name: /^Approve release for .+ on lot GP-26Q4$/ }, // Panel.tsx:1618 (aria-label)
    sourceSignReason: { css: "section[aria-label^='Source calibration '] p.gate-reason" }, // Panel.tsx:1633-1636
    openSourceCalibrationButton: { role: "button", name: /^Open source calibration / }, // Panel.tsx:1586
  },

  preview: {
    // Configure preview section, forge/static/index.html:20-43 and forge/static/admin.ts:1088-1336.
    investigationButton: { role: "button", name: "Preview the investigation", exact: true }, // index.html:28-34
    correctionButton: { role: "button", name: "Preview the correction", exact: true }, // index.html:35-41
    report: { css: "#preview-report" }, // index.html:43, admin.ts:1312
    notice: { css: "#preview-notice" }, // admin.ts:1160
    heading: { css: "#preview-heading" }, // admin.ts:1165
    figures: { css: "#preview-figures" }, // admin.ts:1198
    consequence: { css: "#preview-consequence" }, // admin.ts:1220
    correctionTable: { css: "#preview-correction-table" }, // admin.ts:1095
    correctionSummary: { css: "#preview-correction-summary" }, // admin.ts:1137
    correctionSummaryItems: { css: "#preview-correction-summary li" }, // admin.ts:1140-1145
    evidence: { css: "#preview-evidence" }, // admin.ts:1280
    // Custom correction preview from lane feat-pick (commit 93183c0, pending merge). Behind REHEARSAL_CUSTOM_PREVIEW.
    exchangeDetails: { css: "details.preview-exchange" }, // feature template in index.html
    exchangeSummary: { text: "Choose two readings", exact: true }, // feature template summary
    firstReadingSelect: { role: "combobox", name: "First reading", exact: true }, // feature label for preview-first-reading
    secondReadingSelect: { role: "combobox", name: "Second reading", exact: true }, // feature label for preview-second-reading
    recalculateExchangeButton: { role: "button", name: "Recalculate exchange", exact: true }, // feature template button
    useCanonicalExampleButton: { role: "button", name: "Use canonical example", exact: true }, // feature template button
    exchangeStatus: { css: "details.preview-exchange [role='status']" },
    exchangeAlert: { css: "details.preview-exchange [role='alert']" },
  },

  lab: {
    // Lab project page (mode "lab"), forge/ui/src/Lab.tsx, App.tsx, Amendment.tsx.
    heading: { role: "heading", name: "Lab", exact: true, level: 1 }, // Lab.tsx:114
    headerCounts: { css: "header p.muted" }, // Lab.tsx:124-130
    tabs: { role: "tab", name: "CSV import", exact: true }, // Lab.tsx:24, 470-485
    openFailedCalibrationButton: { role: "button", name: /^Open / }, // Lab.tsx:403-410
    csvContents: { role: "textbox", name: "CSV contents", exact: true }, // Lab.tsx:911-925
    loadCorrectedExportButton: { role: "button", name: "Load corrected export", exact: true }, // Lab.tsx:939
    previewImportButton: { role: "button", name: "Preview import", exact: true }, // Lab.tsx:948
    importButton: { role: "button", name: /^Import \d+ measurements?$/ }, // Lab.tsx:1007
    importPreview: { css: ".import-preview" }, // Lab.tsx:972-1009
    importPreviewHeading: { css: ".import-preview h3" }, // Lab.tsx:973-979
    amendmentTable: { css: ".import-preview table.amendment-table" }, // Amendment.tsx:267, 441-444
    returnToFailedCalibration: { role: "button", name: "Return to failed calibration", exact: true }, // App.tsx:1349
    statusLine: { css: ".notebook-feedback p.status" }, // App.tsx:1265, 1300-1308, role=status
    problemAlert: { css: ".notebook-feedback [role='alert'], .notebook-feedback .problem" }, // App.tsx:1265-1286
  },

  jira: {
    // Jira chrome. Adjust to your site's Jira if a step cannot find these.
    // The status opener: tried in order, then currentStatusButton(status) with the status read from the lot panel.
    // Verify live at Install Test 1: none of these could be checked offline.
    statusButton: [
      { role: "button", name: /^Status:/ },
      { role: "button", name: /^Change status/ },
      { role: "button", name: /^Transition/ },
      { css: "[data-testid='issue-field-status'] button" },
      { css: "[data-testid='status-field'] button" },
      { css: "button[data-testid='issue-status']" },
      { css: "button[data-testid*='issue-field-status']" },
      { css: "button[data-testid*='status-button']" },
    ],
    // Fallback opener named by the current status: exact first, then any button whose name starts with it
    // (for example "To Do" followed by an icon label). Verify live at Install Test 1.
    currentStatusButton: (status) => [
      { role: "button", name: status, exact: true },
      { role: "button", name: new RegExp(`^${status.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i") },
    ],
    transitionTarget: (status) => [
      { role: "button", name: status, exact: true },
      { role: "menuitem", name: status, exact: true },
      { role: "option", name: status, exact: true },
      { role: "radio", name: status, exact: true },
      { text: status, exact: true },
    ],
    dialog: [
      { role: "dialog" },
      { css: "[data-testid='issue-transition-dialog']" },
      { css: "[role='dialog']" },
    ],
    // Searched only inside the transition dialog found with `dialog` above.
    confirmTransition: (status) => [
      { role: "button", name: /^Transition$/i },
      { role: "button", name: /^Confirm$/i },
      { role: "button", name: /^Move$/i },
      { role: "button", name: new RegExp(`^${status.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) },
      { role: "button", name: /^Update$/i },
      { css: "[data-testid='issue-transition-submit-button']" },
      { css: "button[type='submit']" },
    ],
    // Used when the failed calibration panel frame is absent (forge/manifest.yml:132-133).
    revealCalibrationPanel: [
      { role: "button", name: "Look-back", exact: true },
      { role: "tab", name: "Look-back", exact: true },
      { role: "button", name: /^Open Look-back/ },
    ],
    // Used when the lot panel frame is absent (forge/manifest.yml:162-164).
    revealLotContext: [
      { role: "button", name: /^Containment/ },
      { role: "button", name: "Containment", exact: true },
      { role: "tab", name: /^Containment/ },
      { role: "link", name: /^Containment/ },
    ],
  },
};

export const routes = {
  // Optional: paste the path of the app's Configure page if you prefer not to set REHEARSAL_CONFIGURE_URL.
  // Example: the URL Jira shows after Manage apps > Containment > Configure (Jira Settings, Apps, Manage apps).
  configurePath: "",
};

export default selectors;
