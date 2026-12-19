// Every selector the judge rehearsal uses, in one place so the owner can adjust it quickly.
//
// A matcher is one of:
//   { role: "button" | "link" | "heading" | "tab" | "combobox" | "textbox" | "dialog" | ..., name: string | RegExp, exact?: boolean }
//   { css: "css selector" }
//   { text: "visible text", exact?: boolean }
// A value may be a single matcher or an array of alternatives tried in order.
// App entries are taken from the source files named in the comments (file:line at commit 8736ee2).
// Jira chrome entries at the bottom are NOT from this repository: adjust them to your Jira site if needed.

export const selectors = {
  admin: {
    // Configure page, forge/static/index.html and forge/static/admin.ts.
    root: { css: "#admin" }, // index.html:11
    pageHeading: { role: "heading", name: "Lab settings", exact: true, level: 1 }, // index.html:12
    projectSelect: { role: "combobox", name: "Software space", exact: true }, // index.html:41-44
    issueTypeSelect: { role: "combobox", name: "Work-item type", exact: true }, // index.html:47-50
    linkTypeSelect: { role: "combobox", name: "Work-item link type", exact: true }, // index.html:53-56
    policySelect: { role: "combobox", name: "Saved policy", exact: true }, // index.html:59-64
    writeBackSelect: { role: "combobox", name: "Summary comment", exact: true }, // index.html:143-147
    releaseStatusInput: { role: "textbox", name: "Release status", exact: true }, // index.html:67-74
    statusLine: { css: "#status" }, // index.html:17-19, role=status
    problem: { css: "#problem" }, // index.html:13
    errorText: { css: "#error" }, // index.html:14, role=alert
    retryButton: { role: "button", name: /^Retry$|^Reload$/ }, // admin.ts:121, 639
    checkWorkflowButton: { role: "button", name: "Check release workflow", exact: true }, // admin.ts:132-137
    prepareButton: { role: "button", name: "Prepare hero walkthrough", exact: true }, // index.html:156-161
    setupRailStates: { css: "#setup-rail .rail-state" }, // index.html:167-178, admin.ts:139
    selfTestButton: { role: "button", name: "Self-test", exact: true }, // index.html:302
    selfTestResults: { css: "#self-test-results" }, // index.html:303-309
    selfTestItems: { css: "#self-test-results > li" },
    optionalResults: { css: "#optional-results" }, // index.html:310-318
    optionalItems: { css: "#optional-results > li" },
    gateProtection: { css: "#gate-protection" }, // admin.ts:108-112, role=status
    sampleState: { css: "#sample-state" }, // index.html:183
    openFailedCalibration: { role: "button", name: /^Open failed calibration / }, // admin.ts:291-293
    openInvestigation: { role: "button", name: "Open investigation", exact: true }, // index.html:191-193
    saveButton: { role: "button", name: "Save settings", exact: true }, // index.html:154
  },

  panel: {
    // Look-back issue panel and lot panel, forge/ui/src/Panel.tsx, App.tsx, WhatIf.tsx, Challenge.tsx, Impact.tsx.
    notebookRoot: { css: "main.notebook" }, // App.tsx:846
    lookBackHeading: { role: "heading", name: "Look-back: REF-100G", exact: true, level: 1 }, // Panel.tsx:1068
    header: { css: "header.failure-heading" }, // Panel.tsx:1067
    verdictCounts: { css: "header.failure-heading p.verdict-counts" }, // Panel.tsx:1076-1088
    consequence: { css: "header.failure-heading p.consequence" }, // Panel.tsx:1069
    lotsTable: { css: "section[aria-labelledby='containment'] table.lots-table" }, // Panel.tsx:1028, 1177-1182
    lotsTableRows: { css: "section[aria-labelledby='containment'] table.lots-table tbody tr" }, // Panel.tsx:1192-1236
    reviewContainmentLink: { role: "link", name: "Review containment", exact: true }, // App.tsx:862
    impactRecordLink: { role: "link", name: "Impact record", exact: true }, // App.tsx:863
    editLabButton: { role: "button", name: "Edit lab", exact: true }, // App.tsx:851-858
    refreshButton: { role: "button", name: "Refresh", exact: true }, // App.tsx:866-876
    // Failed calibration containment actions (Panel.tsx disposition, lines 1712-1778).
    lotLink: { role: "button", name: "GP-26Q4", exact: true }, // Panel.tsx:1202-1208 (lot cell button)
    holdLotButton: { role: "button", name: "Hold lot GP-26Q4", exact: true }, // Panel.tsx:1715 (aria-label)
    repairHoldLotButton: { role: "button", name: "Repair hold on lot GP-26Q4", exact: true }, // Panel.tsx:1715 (aria-label when held)
    draftNoticeQ2Button: { role: "button", name: "Draft notice for lot GP-26Q2", exact: true }, // Panel.tsx:1726 (aria-label)
    approveReleaseLotButton: { role: "button", name: "Approve release for lot GP-26Q4", exact: true }, // Panel.tsx:1738 (aria-label)
    openDraftButton: { role: "button", name: /^Open draft / }, // Panel.tsx:1756-1764
    openObsoleteDraftButton: { role: "button", name: /^Open obsolete draft / }, // Panel.tsx:1336-1343
    withdrawDraftButton: { role: "button", name: /^Withdraw draft / }, // Panel.tsx:1348-1357
    openWithdrawnDraftButton: { role: "button", name: /^Open withdrawn draft / }, // Panel.tsx:1364-1374
    dispositionGate: { css: "td[data-label='Disposition'] p.gate" }, // Panel.tsx:1684-1688
    dispositionState: { css: "td[data-label='Disposition']" }, // Panel.tsx:1683-1777
    // Evidence and assumptions disclosure.
    evidenceAssumptionsDetails: { role: "group", name: "Evidence and assumptions" }, // Panel.tsx:1258-1266
    evidenceAssumptionsSummary: { text: "Evidence and assumptions", exact: true }, // Panel.tsx:1259
    evidenceHash: { css: "details.assumptions p.hash" }, // Panel.tsx:1265
    // Stored evidence (Panel.tsx:825-913).
    storedEvidenceSection: { css: "section.stored-evidence" }, // Panel.tsx:825-829
    storedEvidenceRuns: { css: "section.stored-evidence details > summary" }, // Panel.tsx:847-853
    // Test yourself challenge (Challenge.tsx:677-696).
    challengeDetails: { css: "details.challenge" }, // Challenge.tsx:678-682
    challengeSummary: { css: "details.challenge > summary" }, // Challenge.tsx:683-685
    challengeCards: { css: "details.challenge article.challenge-card" }, // Challenge.tsx:699-703, 792, 867
    challengeAnswer: { css: "details.challenge .challenge-answer" }, // Challenge.tsx:526
    resetChallengeButton: { role: "button", name: "Reset challenge", exact: true }, // Challenge.tsx:693-695
    revealAnswerButton: { role: "button", name: /^Reveal answer:/ }, // Challenge.tsx:740-747, 819-826, 900-907 (aria-label)
    // Impact assessment record (Impact.tsx:238-353, 358-577).
    impactRecordSection: { css: "section.impact-record" }, // Impact.tsx:238-252
    impactShowRecordSummary: { text: "Show the record", exact: true }, // Impact.tsx:322
    impactDocument: { css: "article.impact-document" }, // Impact.tsx:324
    // Linked onset candidates (Panel.tsx:272-353).
    onsetEvents: { css: ".onset-events" }, // Panel.tsx:273
    onsetCandidateList: { css: ".onset-events ol.candidate-list" }, // Panel.tsx:314
    onsetCandidateItems: { css: ".onset-events ol.candidate-list > li" }, // Panel.tsx:315
    onsetMarkers: { css: ".onset-events .timeline-track button.candidate-marker" }, // Panel.tsx:292-312
    onsetPreviewLabel: { css: "p.preview-label" }, // Panel.tsx:1112-1119
    // What-if preview (WhatIf.tsx:487-509, 685-765).
    clearPreviewButton: { role: "button", name: "Clear preview", exact: true }, // WhatIf.tsx:505-509
    previewSummary: { css: ".preview-summary" }, // WhatIf.tsx:686
    previewHash: { css: ".preview-summary details p.hash" }, // WhatIf.tsx:760-762
    // Lot panel (Panel.tsx:1406-1617).
    lotHeading: { role: "heading", name: "Lot GP-26Q4", exact: true, level: 1 }, // Panel.tsx:1439
    lotHeader: { css: "header.failure-heading" }, // Panel.tsx:1438-1477
    lotConsequence: { css: "header.failure-heading p.consequence" }, // Panel.tsx:1447-1456 ("Jira status X.")
    lotGate: { css: "header.failure-heading p.gate" }, // Panel.tsx:1461-1467
    lotSources: { css: "section[aria-label^='Source calibration ']" }, // Panel.tsx:1484-1488
    sourceText: { css: "section[aria-label^='Source calibration '] > p" }, // Panel.tsx:1490-1512
    sourceRepairHoldButton: { role: "button", name: /^Repair hold for .+ on lot GP-26Q4$/ }, // Panel.tsx:1537-1546 (aria-label)
    sourceHoldButton: { role: "button", name: /^Hold for .+ on lot GP-26Q4$/ }, // Panel.tsx:1537-1546 (aria-label)
    sourceApproveReleaseButton: { role: "button", name: /^Approve release for .+ on lot GP-26Q4$/ }, // Panel.tsx:1549-1561 (aria-label)
    sourceSignReason: { css: "section[aria-label^='Source calibration '] p.gate-reason" }, // Panel.tsx:1566-1570
    openSourceCalibrationButton: { role: "button", name: /^Open source calibration / }, // Panel.tsx:1513-1520
    // Walkthrough banner (Walkthrough.tsx:181-213), read-only observation.
    walkthroughRegion: { role: "region", name: "Hero walkthrough", exact: true }, // Walkthrough.tsx:182
  },

  lab: {
    // Lab project page (mode "lab"), forge/ui/src/Lab.tsx, App.tsx, Amendment.tsx.
    heading: { role: "heading", name: "Lab", exact: true, level: 1 }, // Lab.tsx:105-106
    headerCounts: { css: "header p.muted" }, // Lab.tsx:115-121
    tabs: { role: "tab", name: "CSV import", exact: true }, // Lab.tsx:21-25, 463-479
    openFailedCalibrationButton: { role: "button", name: /^Open / }, // Lab.tsx:396-403
    csvContents: { role: "textbox", name: "CSV contents", exact: true }, // Lab.tsx:898-912
    loadCorrectedExportButton: { role: "button", name: "Load corrected export", exact: true }, // Lab.tsx:914-928
    previewImportButton: { role: "button", name: "Preview import", exact: true }, // Lab.tsx:929-936
    importButton: { role: "button", name: /^Import \d+ measurements?$/ }, // Lab.tsx:979-995
    importPreview: { css: ".import-preview" }, // Lab.tsx:958-997
    importPreviewHeading: { css: ".import-preview h3" }, // Lab.tsx:960-966
    amendmentTable: { css: ".import-preview table.amendment-table" }, // Amendment.tsx:215-236, 352
    returnToFailedCalibration: { role: "button", name: "Return to failed calibration", exact: true }, // App.tsx:962-973
    statusLine: { css: ".notebook-feedback p.status" }, // App.tsx:922-930, role=status
    problemAlert: { css: ".notebook-feedback [role='alert'], .notebook-feedback .problem" }, // App.tsx:897-906
  },

  jira: {
    // Jira chrome. Not taken from this repository's source; adjust to your site's Jira if a step cannot find these.
    // The status opener: tried in order. The current status text from the lot panel is appended as an extra candidate.
    statusButton: [
      { role: "button", name: /^Status:/ },
      { role: "button", name: /^Change status/ },
      { role: "button", name: /^Transition/ },
      { css: "[data-testid='issue-field-status'] button" },
      { css: "[data-testid='status-field'] button" },
      { css: "button[data-testid='issue-status']" },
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
    confirmTransition: (status) => [
      { role: "button", name: /^Transition$/i },
      { role: "button", name: /^Confirm$/i },
      { role: "button", name: /^Move$/i },
      { role: "button", name: new RegExp(`^${status.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) },
      { role: "button", name: /^Update$/i },
      { css: "[data-testid='issue-transition-submit-button']" },
      { css: "button[type='submit']" },
    ],
    // Tried only if the Look-back panel frame does not appear by itself on the failed calibration issue.
    revealCalibrationPanel: [
      { role: "button", name: "Look-back", exact: true },
      { role: "tab", name: "Look-back", exact: true },
      { role: "button", name: /^Open Look-back/ },
    ],
    // Tried only if the lot panel frame does not appear by itself on the lot issue (the As-Found context lozenge).
    revealLotContext: [
      { role: "button", name: /^As-Found/ },
      { role: "button", name: "As-Found", exact: true },
      { role: "tab", name: /^As-Found/ },
      { role: "link", name: /^As-Found/ },
    ],
  },
};

export const routes = {
  // Optional: paste the path of the app's Configure page if you prefer not to set REHEARSAL_CONFIGURE_URL.
  // Example: the URL Jira shows after Manage apps > As-Found > Configure (Jira Settings, Apps, Manage apps).
  configurePath: "",
};

export default selectors;
